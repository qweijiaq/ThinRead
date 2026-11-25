import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import electronPath from 'electron'

import { electronEnv } from './electron-env.mjs'

const root = process.cwd()
const fixture = path.join(root, 'samples', 'sample.pdf')
const smokeFile = path.join(root, 'tests', 'pdf-viewer-smoke.js')

/** 超时按环境变量可覆盖：CI 机器快慢差异大，硬编码 120s 容易出现「本地过、CI 挂」。 */
const DEFAULT_TIMEOUT_MS = 120_000

function resolveTimeout(envName) {
  const raw = (process.env[envName] || '').trim()
  if (!raw) return DEFAULT_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(`[ui-pdf] 忽略非法的 ${envName}=${raw}，改用默认 ${DEFAULT_TIMEOUT_MS}ms`)
    return DEFAULT_TIMEOUT_MS
  }
  return Math.floor(parsed)
}

// 前置校验必须排在 mkdtempSync 之前：原来目录先建、校验后跑，
// 校验失败走 process.exit(1) 时文件末尾的清理永远不执行，临时目录一路残留。
if (!fs.existsSync(path.join(root, 'dist', 'index.html')) || !fs.existsSync(fixture)) {
  console.error('缺少 dist 或 samples/sample.pdf，请先运行 pnpm build。')
  process.exit(1)
}
if (!fs.existsSync(smokeFile)) {
  console.error(`缺少 ${path.relative(root, smokeFile)}，请检查测试文件是否被误删。`)
  process.exit(1)
}

const timeoutMs = resolveTimeout('THINREAD_UI_PDF_TIMEOUT_MS')

// Chromium sandbox 在 Linux（CI 容器里以 root 跑、或内核未开 user namespace）会让 Electron
// 直接启动失败。scripts/test-ui.mjs 已经这么做了，这里两段启动（导入 + 查看器）都要一致，
// 否则同一个仓库里两个 UI 脚本在 Linux 上行为不同。
const sandboxArgs = process.platform === 'linux' ? ['--no-sandbox'] : []

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-ui-pdf-'))

/** 子进程在独立进程组里，kill(-pid) 才能带上 GPU/renderer/zygote，不留残进程。 */
function killTree(child, signal) {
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

/** 导入阶段的失败原因要能区分「进程没起来 / 被信号杀 / 超时 / 导入断言失败」。 */
function describeImportFailure(result) {
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      return `导入阶段超时（${timeoutMs}ms，可用 THINREAD_UI_PDF_TIMEOUT_MS 调整）`
    }
    return `无法启动 Electron 导入进程：${result.error.message}`
  }
  if (result.signal) {
    return `导入阶段的 Electron 被信号 ${result.signal} 终止（不是导入失败，常见原因是 OOM 或外层取消）`
  }
  return `导入失败（exit ${result.status ?? '未知'}）`
}

async function runViewer() {
  const child = spawn(
    electronPath,
    ['.', `--data-dir=${dataDir}`, `--exec-file=${smokeFile}`, '--dump-dom', ...sandboxArgs],
    { cwd: root, stdio: 'inherit', detached: true, env: electronEnv({ THINREAD_HEADLESS: '1' }) },
  )
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    console.error(`[ui-pdf] 超时（${timeoutMs}ms，可用 THINREAD_UI_PDF_TIMEOUT_MS 调整），结束 Electron 进程组`)
    killTree(child, 'SIGTERM')
    setTimeout(() => killTree(child, 'SIGKILL'), 5_000).unref()
  }, timeoutMs)
  const code = await new Promise((resolve) => {
    child.on('error', (error) => {
      console.error('[ui-pdf] 启动失败', error)
      resolve(1)
    })
    // 'close' 而不是 'exit'：exit 只表示主进程结束，stdio 与派生进程可能还在写 dataDir，
    // 这时立刻 rmSync 在 Windows 上会 EBUSY/EPERM。
    child.on('close', (exitCode, signal) => {
      if (exitCode !== null) {
        resolve(exitCode)
        return
      }
      if (timedOut) {
        resolve(124)
        return
      }
      console.error(`[ui-pdf] Electron 被信号 ${signal || '未知'} 终止`)
      resolve(1)
    })
  })
  clearTimeout(timer)
  return code
}

let code = 0
try {
  const imported = spawnSync(
    electronPath,
    ['.', `--data-dir=${dataDir}`, `--import=${fixture}`, '--store', ...sandboxArgs],
    {
      cwd: root,
      stdio: 'inherit',
      env: electronEnv({ THINREAD_HEADLESS: '1' }),
      // 导入链路会走 Swift 子进程等外部进程，卡住时没有超时整个任务会无限期挂起。
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    },
  )
  if (imported.status !== 0 || imported.error || imported.signal) {
    console.error(`[ui-pdf] ${describeImportFailure(imported)}`)
    // 保留导入进程自己的非零退出码（断言失败看得见原文），
    // 超时/被信号杀掉没有可用 code 时用 124 与「导入不通过」的 1 区分。
    if (imported.error?.code === 'ETIMEDOUT' || imported.signal) code = 124
    else code = imported.status && imported.status > 0 ? imported.status : 1
  } else {
    code = await runViewer()
  }
} catch (error) {
  console.error('[ui-pdf] 未预期的异常', error)
  code = 1
} finally {
  if (code === 0) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch (error) {
      // 清理失败不能掩盖真实结果，但要报出来（否则临时目录会悄悄堆积）。
      console.warn(`[ui-pdf] 清理临时目录失败：${dataDir}`, error)
    }
  } else {
    // 失败时保留 SQLite 现场，便于复现。
    console.error(`[ui-pdf] 失败现场已保留：${dataDir}`)
  }
}

if (code === 0) console.log('[ui-pdf] PASSED')
else console.error(`[ui-pdf] FAILED (exit ${code})`)
process.exit(code)
