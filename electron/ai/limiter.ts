import { logWarn } from '../logger.js'

export interface AiLimiter {
  /** 传 signal 时，排队中被取消的请求会立即退出队列，不会白占一个并发位。 */
  acquire(signal?: AbortSignal): Promise<() => void>
  active(): number
}

/** 非法入参（NaN、负数、非数字）退回的默认并发；与模块底部的默认值保持一致。 */
const DEFAULT_CONCURRENCY = 6
/** 并发上限：再大就等于不限流，仍会把服务商打爆。 */
const MAX_CONCURRENCY = 32

/**
 * `limit` 可能是 IPC 配置或 `Number(undefined)` 得来的值：
 * NaN 会让 `activeCount < max` 恒为 false（所有请求永久排队、AI 链路挂死），
 * Infinity 则等于完全不限流。两种都钳制到合理区间。
 */
function normalizeLimit(limit: number): number {
  const value = Math.floor(Number(limit))
  if (!Number.isFinite(value) || value < 1) return DEFAULT_CONCURRENCY
  return Math.min(MAX_CONCURRENCY, value)
}

/**
 * 所有非流式模型请求共用一个并发上限。
 * 读薄、排版、成稿、工作台可能同时跑；各自并发叠加会让服务商限流或超时。
 */
export function createLimiter(limit: number): AiLimiter {
  const max = normalizeLimit(limit)
  let activeCount = 0
  const waiters: Array<() => void> = []

  /** 构造释放。 */
  function makeRelease(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      activeCount = Math.max(0, activeCount - 1)
      const next = waiters.shift()
      if (next) next()
    }
  }

  return {
    active: () => activeCount,
    /** 按并发限制排队获取执行许可。 */
    acquire(signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject(new Error('请求已取消'))
      if (activeCount < max) {
        activeCount += 1
        return Promise.resolve(makeRelease())
      }
      return new Promise<() => void>((resolve, reject) => {
        /** 处理中断事件。 */
        const onAbort = (): void => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error('请求已取消'))
        }
        /** 执行等待队列中的下一个请求。 */
        const waiter = (): void => {
          signal?.removeEventListener('abort', onAbort)
          activeCount += 1
          resolve(makeRelease())
        }
        waiters.push(waiter)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
  }
}

const CONCURRENCY_ENV = 'THINREAD_AI_CONCURRENCY'

/** 环境变量是手填的：非法值退回默认，小数取整，超过上限按上限算；调整过就返回原因。 */
function concurrencyFromEnv(): { limit: number; adjusted: { configured: string; effective: number } | null } {
  const raw = process.env[CONCURRENCY_ENV]
  if (!raw?.trim()) return { limit: DEFAULT_CONCURRENCY, adjusted: null }
  const configured = Number(raw)
  const limit = normalizeLimit(configured)
  // `Number('')` / `Number('abc')` 都是 NaN，`'6.9'` 会被取整成 6：
  // 用户看不出实际生效值，运维排查时只能猜。这里把「填的值」和「生效的值」一起记下来。
  const adjusted = !Number.isFinite(configured) || configured !== limit
    ? { configured: raw, effective: limit }
    : null
  return { limit, adjusted }
}

const configuredConcurrency = concurrencyFromEnv()

/**
 * 模块求值早于 `initLogger()`，此时写日志会被丢掉，所以把这条提示留到第一次真正
 * 申请并发位时再写，且只写一次。
 */
let concurrencyNoted = false
/** 首次动态调整并发数时输出调试提示。 */
function noteConcurrencyAdjustment(): void {
  if (concurrencyNoted) return
  concurrencyNoted = true
  if (!configuredConcurrency.adjusted) return
  logWarn('ai', 'AI 并发配置已调整', {
    env: CONCURRENCY_ENV,
    configured: configuredConcurrency.adjusted.configured,
    effective: configuredConcurrency.adjusted.effective,
    max: MAX_CONCURRENCY,
  })
}

const innerLimiter = createLimiter(configuredConcurrency.limit)

export const aiLimiter: AiLimiter = {
  active: innerLimiter.active,
  /** 使用限流器获取执行许可。 */
  acquire(signal?: AbortSignal) {
    noteConcurrencyAdjustment()
    return innerLimiter.acquire(signal)
  },
}
