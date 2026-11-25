import { spawn } from 'node:child_process'
import os from 'node:os'

import electronPath from 'electron'

import { electronEnv, packageDataDir } from './electron-env.mjs'

const dataDir = (process.env.THINREAD_DATA_DIR || '').trim() || packageDataDir()

// electron/eval-real.ts 里每个 fixture 的 AbortSignal 上限是 180s，串行跑完还要加上
// Electron 启动与写报告的余量。原来固定 600s：慢网络下内部评测明明还能跑完，
// 外层就先把进程 SIGKILL 了，已完成的结果整段丢失。可按需用环境变量覆盖。
const PER_FIXTURE_TIMEOUT_MS = 180_000
const DEFAULT_TIMEOUT_MS = PER_FIXTURE_TIMEOUT_MS * 3 + 180_000
/** 超时/被信号杀掉的独立退出码，避免和「评测不通过」的 1 混在一起。 */
const TIMEOUT_EXIT_CODE = 124

function resolveTimeout() {
  const raw = (process.env.THINREAD_EVAL_TIMEOUT_MS || '').trim()
  if (!raw) return DEFAULT_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(`[eval-real] 忽略非法的 THINREAD_EVAL_TIMEOUT_MS=${raw}，改用默认 ${DEFAULT_TIMEOUT_MS}ms`)
    return DEFAULT_TIMEOUT_MS
  }
  return Math.floor(parsed)
}

const timeoutMs = resolveTimeout()

const child = spawn(electronPath, ['.', `--data-dir=${dataDir}`, '--eval-real'], {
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
      console.error(`[eval-real] 发送 ${signal} 失败`, error)
    }
  }
}

// CI 取消 / pnpm 包装层发 SIGTERM 时只退出本脚本，Electron 主进程和它的 Helper
// 子进程会变成孤儿继续跑真实模型（一直烧 token）。必须把信号转发下去。
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.error(`[eval-real] 收到 ${signal}，转发给 Electron 子进程`)
    killChild('SIGTERM')
    setTimeout(() => killChild('SIGKILL'), 5_000).unref()
  })
}

const timer = setTimeout(() => {
  timedOut = true
  console.error(`[eval-real] 超时（${timeoutMs}ms，可用 THINREAD_EVAL_TIMEOUT_MS 调整）`)
  killChild('SIGKILL')
  // 子进程卡在不可中断状态时 `exit` 永远不会触发，Promise 就永不 resolve、
  // 脚本无限挂起。兜底几秒后自己退出，让 CI 拿到确定结果。
  setTimeout(() => {
    console.error('[eval-real] 超时后子进程仍未退出，强制结束')
    process.exit(TIMEOUT_EXIT_CODE)
  }, 5_000).unref()
}, timeoutMs)

const code = await new Promise((resolve) => {
  child.on('error', (error) => {
    console.error('[eval-real] 启动失败', error)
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
    // 被信号杀死时 code 是 null：按 128+signo 报出去，别和「评测不通过」的 1 混为一谈。
    const signalNumber = signal ? os.constants.signals[signal] : undefined
    console.error(`[eval-real] Electron 子进程被信号 ${signal || '未知'} 终止`)
    resolve(signalNumber ? 128 + signalNumber : 1)
  })
})
clearTimeout(timer)
process.exit(code)
