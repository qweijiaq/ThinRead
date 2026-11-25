import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import electronPath from 'electron'

import { packageDataDir } from './electron-env.mjs'
import { assertElectronPath, resolveTimeout, runElectron } from './run-electron.mjs'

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

if (!assertElectronPath(electronPath, 'e2e-real')) {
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
const timeoutMs = resolveTimeout('e2e-real', 'THINREAD_E2E_TIMEOUT_MS', DEFAULT_TIMEOUT_MS)

const code = await runElectron({
  tag: 'e2e-real',
  electronPath,
  dataDir,
  flags: ['--e2e-real'],
  timeoutMs,
  timeoutEnv: 'THINREAD_E2E_TIMEOUT_MS',
  onTimeout: () => {
    if (cleanup) console.error(`[e2e-real] 数据目录保留在：${dataDir}`)
  },
})

if (code === 0 && cleanup) cleanup()
if (code !== 0 && cleanup) console.error(`[e2e-real] 失败时保留数据目录便于排查：${dataDir}`)
process.exit(code)
