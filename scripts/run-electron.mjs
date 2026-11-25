import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'

import { electronEnv } from './electron-env.mjs'

/**
 * `scripts/eval-real.mjs` 与 `scripts/test-e2e-real.mjs` 的公共执行部分。
 *
 * 两个脚本原先各自抄了一份「spawn + 信号转发 + 超时 kill + 退出码收敛」，
 * 差别只有启动 flag、日志前缀和超时数值。这类复制会让后续修复（Windows 路径、
 * 信号转发、退出码语义）只改一处漏另一处，而两者都会启动真实 Electron 并消耗
 * 真实模型额度，行为必须一致。这里收成一份，脚本只保留自己的前置校验与参数。
 */

/** 超时 / 被信号杀掉的独立退出码，避免和「测试不通过」的 1 混在一起。 */
export const TIMEOUT_EXIT_CODE = 124
/** SIGTERM 之后留给子进程自行退出的时间，超时就 SIGKILL。 */
const KILL_GRACE_MS = 5_000

/**
 * `import electronPath from 'electron'` 在安装损坏时可能拿到空值/不存在的路径，
 * 那样 spawn 抛出的错误与真实原因无关。启动前显式校验并给出可执行的提示。
 * @returns {boolean} 可用返回 true（不可用时已经打印原因）。
 */
export function assertElectronPath(electronPath, tag) {
  if (typeof electronPath !== 'string' || electronPath.trim() === '') {
    console.error(`[${tag}] 解析不到 Electron 可执行文件（得到 ${JSON.stringify(electronPath)}）。`)
    console.error(`[${tag}] 请先执行 pnpm install（electron 的 postinstall 会下载二进制）。`)
    return false
  }
  if (!fs.existsSync(electronPath)) {
    console.error(`[${tag}] Electron 可执行文件不存在：${electronPath}`)
    console.error(`[${tag}] 请先执行 pnpm install（electron 的 postinstall 会下载二进制）。`)
    return false
  }
  return true
}

/**
 * 读超时预算：环境变量可覆盖，非法值回退默认并提示（而不是静默用一个 NaN 超时）。
 */
export function resolveTimeout(tag, envName, fallback) {
  const raw = (process.env[envName] || '').trim()
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(`[${tag}] 忽略非法的 ${envName}=${raw}，改用默认 ${fallback}ms`)
    return fallback
  }
  return Math.floor(parsed)
}

/**
 * 启动 Electron 跑一次 `--<flag>` 模式，等它退出并返回进程退出码。
 *
 * @param {object} options
 * @param {string} options.tag            日志前缀（eval-real / e2e-real）
 * @param {string} options.electronPath   Electron 可执行文件
 * @param {string} options.dataDir        传给 `--data-dir=` 的目录
 * @param {string[]} options.flags        额外启动参数（如 `--e2e-real`）
 * @param {number} options.timeoutMs      外层超时预算
 * @param {string} options.timeoutEnv     超时环境变量名（用于提示文案）
 * @param {() => void} [options.onTimeout] 超时那一刻的额外输出（如保留现场提示）
 * @returns {Promise<number>} 退出码
 */
export async function runElectron({ tag, electronPath, dataDir, flags, timeoutMs, timeoutEnv, onTimeout }) {
  const child = spawn(electronPath, ['.', `--data-dir=${dataDir}`, ...flags], {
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
        console.error(`[${tag}] 发送 ${signal} 失败`, error)
      }
    }
  }

  // CI 取消 / pnpm 包装层发 SIGTERM 时只退出本脚本，Electron 主进程和它的 Helper
  // 子进程会变成孤儿继续跑真实模型（一直烧 token）。必须把信号转发下去。
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      console.error(`[${tag}] 收到 ${signal}，转发给 Electron 子进程`)
      killChild('SIGTERM')
      setTimeout(() => killChild('SIGKILL'), KILL_GRACE_MS).unref()
    })
  }

  const timer = setTimeout(() => {
    timedOut = true
    console.error(`[${tag}] 超时（${timeoutMs}ms，可用 ${timeoutEnv} 调整）`)
    killChild('SIGKILL')
    // 子进程卡在不可中断状态时 `exit` 永远不会触发，Promise 就永不 resolve、
    // 脚本无限挂起。兜底几秒后自己退出，让 CI 拿到确定结果。
    setTimeout(() => {
      console.error(`[${tag}] 超时后子进程仍未退出，强制结束`)
      if (onTimeout) onTimeout()
      process.exit(TIMEOUT_EXIT_CODE)
    }, KILL_GRACE_MS).unref()
  }, timeoutMs)

  const code = await new Promise((resolve) => {
    child.on('error', (error) => {
      console.error(`[${tag}] 启动失败`, error)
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
      // 被信号杀死时 code 是 null：按 128+signo 报出去，别和「测试不通过」的 1 混为一谈。
      const signalNumber = signal ? os.constants.signals[signal] : undefined
      console.error(`[${tag}] Electron 子进程被信号 ${signal || '未知'} 终止`)
      resolve(signalNumber ? 128 + signalNumber : 1)
    })
  })
  clearTimeout(timer)
  return code
}
