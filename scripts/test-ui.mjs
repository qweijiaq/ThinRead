import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import electronPath from 'electron'

import { electronEnv } from './electron-env.mjs'

const root = process.cwd()
/** 超时可用环境变量覆盖：CI 机器快慢差异大，硬编码 120s 容易出现「本地过、CI 挂」。 */
const DEFAULT_TIMEOUT_MS = 120_000
/** SIGTERM 之后等这么久再 SIGKILL，给 Electron 关窗口/释放文件的机会。 */
const KILL_GRACE_MS = 5_000
/** 超时/被信号杀掉的独立退出码，不和「断言失败」的 1 混在一起。 */
const TIMEOUT_EXIT_CODE = 124

function resolveTimeout(envName) {
  const raw = (process.env[envName] || '').trim()
  if (!raw) return DEFAULT_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(`[ui-smoke] 忽略非法的 ${envName}=${raw}，改用默认 ${DEFAULT_TIMEOUT_MS}ms`)
    return DEFAULT_TIMEOUT_MS
  }
  return Math.floor(parsed)
}

// 前置校验必须全部排在 mkdtempSync 之前。原来 dataDir 先建、axe-core 检查后跑，
// 缺依赖时 process.exit(1) 直接跳过文件末尾的清理，系统临时目录里一路残留 reading-notes-ui-*。
const entry = path.join(root, 'dist', 'index.html')
if (!fs.existsSync(entry)) {
  console.error('找不到 dist/index.html，请先运行 pnpm build。')
  process.exit(1)
}
const axePath = path.join(root, 'node_modules', 'axe-core', 'axe.min.js')
if (!fs.existsSync(axePath)) {
  console.error('找不到 axe-core，请先运行 pnpm install。')
  process.exit(1)
}
const smokePath = path.join(root, 'tests', 'ui-smoke.js')
if (!fs.existsSync(smokePath)) {
  // 原来直接 fs.readFileSync：文件缺失时裸 ENOENT 堆栈退出，既没有可操作提示，
  // 也会连带泄漏已经建好的 dataDir。
  console.error(`缺少 ${path.relative(root, smokePath)}，请检查测试文件是否被误删。`)
  process.exit(1)
}

const timeoutMs = resolveTimeout('THINREAD_UI_TIMEOUT_MS')
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-ui-'))
const execFile = path.join(dataDir, 'ui-smoke-with-axe.js')

const args = ['.', `--data-dir=${dataDir}`, '--seed-demo', `--exec-file=${execFile}`, '--dump-dom']
if (process.platform === 'linux') args.push('--no-sandbox')

/** @type {import('node:child_process').ChildProcess | null} */
let child = null

/** 子进程在独立进程组里，kill(-pid) 才会带上 GPU/renderer/zygote，不留占着锁的残进程。 */
function killTree(signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {
      // 进程已经退出。
    }
  }
}

// 信号处理要在 spawn 之前注册：Ctrl-C 时只杀父进程会让 Electron 变孤儿继续跑，
// dataDir 也永远不会被清理。
let interrupted = false
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    interrupted = true
    console.error(`[ui-smoke] 收到 ${signal}，结束 Electron 进程组`)
    killTree('SIGTERM')
    setTimeout(() => killTree('SIGKILL'), KILL_GRACE_MS).unref()
  })
}

function runSmoke() {
  return new Promise((resolve) => {
    child = spawn(electronPath, args, {
      cwd: root,
      stdio: 'inherit',
      detached: true,
      env: electronEnv({ THINREAD_HEADLESS: '1' }),
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      console.error(`[ui-smoke] 超时（${timeoutMs}ms，可用 THINREAD_UI_TIMEOUT_MS 调整），结束 Electron 进程组`)
      killTree('SIGTERM')
      // 只 kill 不 resolve 会永久挂起：主进程卡在不可中断状态时 'close' 永远不会派发。
      // SIGKILL 之后直接给自己一个确定结果。
      setTimeout(() => {
        killTree('SIGKILL')
        resolve(TIMEOUT_EXIT_CODE)
      }, KILL_GRACE_MS).unref()
    }, timeoutMs)

    child.on('error', (error) => {
      clearTimeout(timer)
      console.error('[ui-smoke] 启动失败', error)
      resolve(1)
    })
    // 'close' 而不是 'exit'：exit 只表示主进程结束，stdio 与派生进程可能还在写 dataDir。
    child.on('close', (exitCode, signal) => {
      clearTimeout(timer)
      if (exitCode !== null) {
        resolve(exitCode)
        return
      }
      if (timedOut || interrupted) {
        resolve(TIMEOUT_EXIT_CODE)
        return
      }
      console.error(`[ui-smoke] Electron 被信号 ${signal || '未知'} 终止`)
      resolve(1)
    })
  })
}

let code = 0
try {
  fs.writeFileSync(
    execFile,
    `${fs.readFileSync(axePath, 'utf8')}\n;\n${fs.readFileSync(smokePath, 'utf8')}`,
    'utf8',
  )
  code = await runSmoke()
} catch (error) {
  console.error('[ui-smoke] 未预期的异常', error)
  code = 1
} finally {
  if (code === 0) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch (error) {
      // 清理失败不能掩盖真实结果，但要报出来（否则临时目录会悄悄堆积）。
      console.warn(`[ui-smoke] 清理临时目录失败：${dataDir}`, error)
    }
  } else {
    console.error(`[ui-smoke] 失败现场已保留：${dataDir}`)
  }
}

if (code === 0) console.log('[ui-smoke] PASSED')
else console.error(`[ui-smoke] FAILED (exit ${code})`)
process.exit(code)
