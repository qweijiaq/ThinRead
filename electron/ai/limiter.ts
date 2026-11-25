export interface AiLimiter {
  /** 传 signal 时，排队中被取消的请求会立即退出队列，不会白占一个并发位。 */
  acquire(signal?: AbortSignal): Promise<() => void>
  active(): number
}

/**
 * 所有非流式模型请求共用一个并发上限。
 * 读薄、排版、成稿、工作台可能同时跑；各自并发叠加会让服务商限流或超时。
 */
export function createLimiter(limit: number): AiLimiter {
  const max = Math.max(1, Math.floor(limit))
  let activeCount = 0
  const waiters: Array<() => void> = []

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
    acquire(signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject(new Error('请求已取消'))
      if (activeCount < max) {
        activeCount += 1
        return Promise.resolve(makeRelease())
      }
      return new Promise<() => void>((resolve, reject) => {
        const onAbort = (): void => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error('请求已取消'))
        }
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

const configured = Number(process.env.THINREAD_AI_CONCURRENCY)
export const aiLimiter = createLimiter(Number.isFinite(configured) && configured > 0 ? configured : 6)
