import { bridge } from '../lib/bridge.js'
import type { RendererErrorReport } from '../../shared/types.js'

/**
 * 把渲染层的崩溃和未捕获异常送到主进程日志。
 * 只写本地文件，不联网；上报本身失败时静默，避免在错误处理里再次抛错。
 */
export function reportRendererError(
  scope: string,
  error: unknown,
  extra?: { componentStack?: string | null },
): void {
  const message = error instanceof Error ? error.message : String(error)
  const report: RendererErrorReport = {
    scope,
    message: message.slice(0, 2000),
    stack: error instanceof Error ? (error.stack ?? null) : null,
    componentStack: extra?.componentStack ?? null,
    url: typeof window === 'undefined' ? null : window.location.href,
  }
  try {
    const api = bridge as
      | { logRendererError?: (value: RendererErrorReport) => Promise<void> }
      | undefined
    // `void` 只丢弃 Promise，并不捕获 rejection：handler 抛错、channel 未注册（旧 preload）、
    // 窗口已销毁时都会 reject，而 rejection 会触发 main.tsx 的 unhandledrejection 监听，
    // 那个监听又调用本函数 → 错误上报回环，瞬间刷爆本地日志。
    void api?.logRendererError?.(report)?.catch?.(() => undefined)
  } catch {
    // 忽略：不能在错误上报里再制造一个错误（同步抛错，如 bridge Proxy 取不到 window.api）。
  }
}
