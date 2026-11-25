import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import electronPath from 'electron'

import { electronEnv, packageDataDir } from './electron-env.mjs'

// 正式实例的 userData 目录统一由 electron-env.mjs 推导（含 Windows 的 %APPDATA%
// 与 Linux 的 XDG_CONFIG_HOME），避免每个脚本各抄一份平台分支。
const prodDir = packageDataDir()
const sameDir = (left, right) => path.resolve(left) === path.resolve(right)

const explicitDir = (process.env.THINREAD_DATA_DIR || '').trim()
let dataDir
let cleanup = null

if (explicitDir) {
  if (sameDir(explicitDir, prodDir) && process.env.THINREAD_E2E_ALLOW_PROD !== '1') {
    // 传了 --data-dir 就会跳过单实例锁（见 electron/main.ts 的 isolatedRun），
    // 和正在运行的正式实例并发写同一份 userData 是本地数据损坏的典型来源。
    console.error(`[e2e-real] 拒绝在正式数据目录上运行：${prodDir}`)
    console.error('[e2e-real] 请改用隔离目录，或设置 THINREAD_E2E_ALLOW_PROD=1 明确接受这个风险。')
    process.exit(1)
  }
  dataDir = explicitDir
  console.log(`[e2e-real] 使用指定的数据目录：${dataDir}`)
} else {
  // 默认在临时目录里建副本：只复制 settings.json（这样能复用真实 API Key 配置），
  // 写入只落在临时目录，正式配置永远不被测试改写。
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinread-e2e-'))
  const settingsPath = path.join(prodDir, 'settings.json')
  if (fs.existsSync(settingsPath)) {
    fs.copyFileSync(settingsPath, path.join(dataDir, 'settings.json'))
    console.log('[e2e-real] 已复制 settings.json 到临时目录（正式配置只读）')
  }
  cleanup = () => fs.rmSync(dataDir, { recursive: true, force: true })
  console.log(`[e2e-real] 隔离数据目录：${dataDir}`)
}

// electron 安装异常时 `import electronPath from 'electron'` 可能拿到空字符串/不存在的路径，
// 那样 spawn 只会抛一个与真实原因无关的错误。启动前先显式校验并给出可执行的提示。
if (typeof electronPath !== 'string' || electronPath.trim() === '' || !fs.existsSync(electronPath)) {
  console.error(`[e2e-real] 找不到 Electron 可执行文件：${JSON.stringify(electronPath)}`)
  console.error('[e2e-real] 请先执行 pnpm install（electron 的 postinstall 会下载二进制）。')
  if (cleanup) cleanup()
  process.exit(1)
}

/**
 * 外层超时预算必须 ≥ 内部各阶段上限之和，否则「只是网络慢」的合法运行会被外层 SIGKILL 误判成失败。
 * 下面五个数值来自 electron/e2e-real.ts 里逐阶段串行的 `AbortSignal.timeout(...)`：
 * 读薄 / 成书 / 问答三个 AI 阶段各 180s，另有一个长阶段 300s、收尾校验 30s，合计 870s。
 * 原实现硬编码 420s（只有内部预算的一半），可用 THINREAD_E2E_TIMEOUT_MS 覆盖。
 */
const STAGE_TIMEOUTS_MS = [180_000, 180_000, 180_000, 300_000, 30_000]
/** 阶段上限之和 + 180s 余量（Electron 启动、写报告、临时目录清理）。 */
const DEFAULT_TIMEOUT_MS = STAGE_TIMEOUTS_MS.reduce((sum, value) => sum + value, 0) + 180_000
/** 超时/被信号杀掉的独立退出码，避免和「e2e 不通过」的 1 混在一起。 */
const TIMEOUT_EXIT_CODE = 124

function resolveTimeout() {
  const raw = (process.env.THINREAD_E2E_TIMEOUT_MS || '').trim()
  if (!raw) return DEFAULT_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(`[e2e-real] 忽略非法的 THINREAD_E2E_TIMEOUT_MS=${raw}，改用默认 ${DEFAULT_TIMEOUT_MS}ms`)
    return DEFAULT_TIMEOUT_MS
  }
  return Math.floor(parsed)
}

const timeoutMs = resolveTimeout()

const child = spawn(electronPath, ['.', `--data-dir=${dataDir}`, '--e2e-real'], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: electronEnv(),
})

let timedOut = false
const killChild = (signal) => {
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill(signal)
    } catch (error) {
      console.error(`[e2e-real] 发送 ${signal} 失败`, error)
    }
  }
}

// 本脚本跑的是**真实模型调用**：Ctrl+C / CI 取消时如果只退出父进程，Electron 主进程和 Helper
// 会变成孤儿继续跑下去，一边产生 API 费用，一边继续持有数据目录写入。必须把信号转发下去。
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.error(`[e2e-real] 收到 ${signal}，转发给 Electron 子进程`)
    killChild('SIGTERM')
    setTimeout(() => killChild('SIGKILL'), 5_000).unref()
  })
}

const timer = setTimeout(() => {
  timedOut = true
  console.error(`[e2e-real] 超时（${timeoutMs}ms，可用 THINREAD_E2E_TIMEOUT_MS 调整）`)
  killChild('SIGKILL')
  // 子进程卡在不可中断状态时 `exit` 永远不会触发，Promise 永不 resolve、脚本无限挂起。
  setTimeout(() => {
    console.error('[e2e-real] 超时后子进程仍未退出，强制结束')
    if (cleanup) console.error(`[e2e-real] 数据目录保留在：${dataDir}`)
    process.exit(TIMEOUT_EXIT_CODE)
  }, 5_000).unref()
}, timeoutMs)

const code = await new Promise((resolve) => {
  child.on('error', (error) => {
    console.error('[e2e-real] 启动失败', error)
    resolve(1)
  })
  child.on('exit', (exitCode, signal) => {
    if (exitCode !== null) {
      resolve(exitCode)
      return
    }
    if (timedOut) {
      resolve(TIMEOUT_EXIT_CODE)
      return
    }
    // 被信号杀死时 code 是 null：按 128+signo 报出去，别和「e2e 不通过」的 1 混为一谈。
    const signalNumber = signal ? os.constants.signals[signal] : undefined
    console.error(`[e2e-real] Electron 子进程被信号 ${signal || '未知'} 终止`)
    resolve(signalNumber ? 128 + signalNumber : 1)
  })
})
clearTimeout(timer)
if (code === 0 && cleanup) cleanup()
if (code !== 0 && cleanup) console.error(`[e2e-real] 失败时保留数据目录便于排查：${dataDir}`)
process.exit(code)
