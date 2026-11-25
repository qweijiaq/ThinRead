import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

import { electronEnv } from './electron-env.mjs'

const KILL_TIMEOUT_MS = 5000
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

const build = spawn(process.execPath, ['scripts/build-electron.mjs'], { stdio: 'inherit' })
const buildCode = await new Promise((resolve) => build.on('exit', resolve))
if (buildCode !== 0) process.exit(buildCode ?? 1)

const vite = spawn('pnpm', ['exec', 'vite', '--port', '5173', '--strictPort'], {
  stdio: 'inherit',
  detached: true,
})
children.add(vite)
vite.on('exit', () => children.delete(vite))

let ready = false
for (let attempt = 0; attempt < 60; attempt++) {
  try {
    const response = await fetch('http://localhost:5173')
    if (response.ok) {
      ready = true
      break
    }
  } catch {
    // 服务还没起来。
  }
  await delay(300)
}
if (!ready) {
  console.error('Vite 开发服务器没有在预期时间内启动。')
  await shutdown(1)
}

const electron = spawn('pnpm', ['exec', 'electron', '.'], {
  stdio: 'inherit',
  detached: true,
  env: electronEnv({ VITE_DEV_SERVER_URL: 'http://localhost:5173' }),
})
children.add(electron)
electron.on('exit', (code) => {
  children.delete(electron)
  void shutdown(code ?? 0)
})
