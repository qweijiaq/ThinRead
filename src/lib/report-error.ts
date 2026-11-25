import { bridge } from '../lib/bridge.js'
import type { RendererErrorReport } from '../../shared/types.js'

/** `cause` 链最多展开几层：`e.cause = e` 这种自引用会无限递归。 */
const MAX_CAUSE_DEPTH = 3

/**
 * 把任意抛出值变成可读文本。
 * AI provider / IPC 失败经常 reject 一个普通对象，`String({})` 得到 `[object Object]`，
 * 写进日志后完全无法定位；而本项目大量用 `new Error('…', { cause })` 包装底层错误，
 * 只上报外层文案同样会丢掉根因，所以 cause 一并拼进来。
 */
function describeValue(value: unknown, depth = 0): string {
  if (value instanceof Error) {
    const base = value.message || value.name
    const cause: unknown = (value as { cause?: unknown }).cause
    if (cause === undefined || depth >= MAX_CAUSE_DEPTH) return base
    return `${base} ← ${describeValue(cause, depth + 1)}`
  }
  if (typeof value === 'string') return value
  if (value === null || typeof value !== 'object') return String(value)
  try {
    const json = JSON.stringify(value)
    // `JSON.stringify(function)` / 循环引用（抛错）都拿不到有用信息时退回类型标签。
    return json && json !== '{}' ? json : Object.prototype.toString.call(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

/**
 * 把渲染层的崩溃和未捕获异常送到主进程日志。
 * 只写本地文件，不联网；上报本身失败时静默，避免在错误处理里再次抛错。
 */
export function reportRendererError(
  scope: string,
  error: unknown,
  extra?: { componentStack?: string | null },
): void {
  const message = describeValue(error)
  const report: RendererErrorReport = {
    scope,
    message: message.slice(0, 2000),
    stack: error instanceof Error ? (error.stack ?? null) : null,
    componentStack: extra?.componentStack ?? null,
    url: typeof window === 'undefined' ? null : window.location.href,
  }
  try {
    // 直接按共享契约调用：`logRendererError` 在 `ReadingApi` 上是必需方法，不需要匿名结构化
    // 断言（那个 `| undefined` 分支与 `api?.` 在类型上永远不命中，还会绕过共享类型——
    // 主进程/preload 改签名时本文件不会报编译错误，只会在运行时静默丢日志）。
    // `void` 只丢弃 Promise，并不捕获 rejection：handler 抛错、channel 未注册（旧 preload）、
    // 窗口已销毁时都会 reject，而 rejection 会触发 main.tsx 的 unhandledrejection 监听，
    // 那个监听又调用本函数 → 错误上报回环，瞬间刷爆本地日志。
    void bridge.logRendererError(report).catch(() => undefined)
  } catch {
    // 忽略：不能在错误上报里再制造一个错误（同步抛错，如 bridge Proxy 取不到 window.api）。
  }
}
