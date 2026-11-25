import { spawn } from 'node:child_process'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { electronEnv } from './electron-env.mjs'

const KILL_TIMEOUT_MS = 5000
const VITE_PORT = 5173
const VITE_READY_TIMEOUT_MS = 60_000
/** 单次探活的超时：5173 上若有进程接受连接却不响应，没有超时会把整个重试循环挂死。 */
const VITE_PROBE_TIMEOUT_MS = 1000
/** Vite 注入进 HTML 的 HMR 客户端入口，用来确认对面确实是本项目的 dev server。 */
const VITE_MARKER = '/@vite/client'

// 脚本目录按自身位置推导，不再依赖 cwd：在仓库子目录里执行
// `node ../scripts/dev.mjs` 时相对路径全是 ENOENT，Electron 的 '.' 也会指向错误的目录。
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.join(scriptDir, '..')

const children = new Set()
let shuttingDown = false

function killGroup(child, signal) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  // pnpm exec vite / electron 会再派生真正的进程，只有对「进程组」发信号才不会留下
  // 占着 5173 的 vite 和未关闭的 Electron 窗口。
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

async function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  const live = [...children]
  for (const child of live) killGroup(child, 'SIGTERM')
  await Promise.race([
    Promise.all(
      live.map(
        (child) =>
          new Promise((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) resolve()
            else child.once('exit', resolve)
          }),
      ),
    ),
    delay(KILL_TIMEOUT_MS),
  ])
  for (const child of children) killGroup(child, 'SIGKILL')
  process.exit(code)
}

process.on('SIGINT', () => void shutdown(0))
process.on('SIGTERM', () => void shutdown(0))

/**
 * 等子进程结束，并同时监听 `'error'`。
 * spawn 失败（路径不存在、没有执行权限、pnpm 不在 PATH）时 Node 只 emit `'error'`、
 * 不会 emit `'exit'`，只等 `'exit'` 的 Promise 会永远挂住——表现为「dev 一条输出都没有地卡死」。
 */
function waitForExit(child, label) {
  return new Promise((resolve) => {
    child.on('error', (error) => {
      console.error(`[dev] 无法启动${label}子进程`, error)
      resolve(1)
    })
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  })
}

const build = spawn(process.execPath, [path.join(scriptDir, 'build-electron.mjs')], {
  cwd: repoRoot,
  stdio: 'inherit',
})
const buildCode = await waitForExit(build, '主进程构建')
if (buildCode !== 0) process.exit(buildCode ?? 1)

const vite = spawn('pnpm', ['exec', 'vite', '--port', String(VITE_PORT), '--strictPort'], {
  cwd: repoRoot,
  stdio: 'inherit',
  detached: true,
})
children.add(vite)
/** Vite 提前退出/无法启动时的原因；轮询探测到它就立刻报错，而不是白等到超时。 */
let viteFailure = ''
vite.on('error', (error) => {
  viteFailure = `无法启动 Vite 子进程：${error instanceof Error ? error.message : String(error)}`
})
vite.on('exit', (code, signal) => {
  children.delete(vite)
  viteFailure = signal ? `Vite 被信号 ${signal} 终止` : `Vite 退出码 ${code ?? '未知'}`
})

/**
 * 探测 dev server 是否真的就绪。
 * 只看 `response.ok` 会假阳性：5173 上跑着**别的**服务时同样返回 200，
 * 随后启动的 Electron 会连到一个错误的 dev server 上。
 * 正文无论如何都要读掉（等价于消费 body），否则长循环里每轮泄漏一个 socket。
 */
async function probeVite() {
  const response = await fetch(`http://localhost:${VITE_PORT}`, {
    signal: AbortSignal.timeout(VITE_PROBE_TIMEOUT_MS),
  })
  const body = await response.text()
  return response.ok && body.includes(VITE_MARKER)
}

let ready = false
const deadline = Date.now() + VITE_READY_TIMEOUT_MS
while (Date.now() < deadline) {
  if (viteFailure) {
    console.error(`Vite 没有起来（${viteFailure}）。端口 ${VITE_PORT} 是否已被占用？`)
    await shutdown(1)
  }
  try {
    if (await probeVite()) {
      ready = true
      break
    }
  } catch {
    // 服务还没起来，或还在首次编译。
  }
  await delay(300)
}
if (!ready) {
  console.error(
    `Vite 开发服务器没有在 ${VITE_READY_TIMEOUT_MS / 1000}s 内就绪（端口 ${VITE_PORT}）：` +
      `请确认 5173 上是本项目的 dev server（响应里应包含 ${VITE_MARKER}）。`,
  )
  await shutdown(1)
}

const electron = spawn('pnpm', ['exec', 'electron', '.'], {
  cwd: repoRoot,
  stdio: 'inherit',
  detached: true,
  env: electronEnv({ VITE_DEV_SERVER_URL: `http://localhost:${VITE_PORT}` }),
})
children.add(electron)
electron.on('exit', (code) => {
  children.delete(electron)
  void shutdown(code ?? 0)
})
