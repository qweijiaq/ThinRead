/**
 * 模型请求的重试判定与退避。
 *
 * 之前的重试是固定间隔，遇到 429 / 5xx 时容易和别的任务一起撞在同一个时间点。
 * 这里统一成带抖动的指数退避，并且只对「可能恢复」的错误重试：
 * 认证失败、参数错误重试多少次都没用，只会放大账单。
 */

/** 沿 status/cause/response 链最多看几层；防循环、防超深对象。 */
const MAX_STATUS_DEPTH = 4
/** 消息里形如 `HTTP 429`、`status: 503`、`statusCode=502` 的状态码。 */
const STATUS_IN_MESSAGE = /(?:HTTP|status(?:Code)?)\D{0,4}([1-5]\d{2})/i

function statusFromRecord(record: unknown): number | null {
  if (!record || typeof record !== 'object') return null
  const row = record as { status?: unknown; statusCode?: unknown; response?: unknown }
  const direct = Number(row.status ?? row.statusCode)
  if (Number.isFinite(direct) && direct >= 100 && direct <= 599) return Math.floor(direct)
  return null
}

/**
 * 取 HTTP 状态码。AI SDK / undici 常把真实状态放在 `cause` 或 `response.status` 上，
 * 只看顶层字段会把 429/5xx 误判成不可重试。
 */
function statusOf(error: unknown): number | null {
  let current: unknown = error
  for (let depth = 0; depth < MAX_STATUS_DEPTH; depth += 1) {
    if (!current || typeof current !== 'object') return null
    const direct = statusFromRecord(current)
    if (direct !== null) return direct
    const row = current as { cause?: unknown; response?: unknown }
    const nested = statusFromRecord(row.response)
    if (nested !== null) return nested
    current = row.cause
  }
  return null
}

/** 4xx 里只有限流/超时类值得重试；5xx 一律可重试。null 表示无法判定。 */
function retryableStatus(status: number): boolean | null {
  if (status === 408 || status === 409 || status === 425 || status === 429) return true
  if (status >= 500 && status <= 599) return true
  if (status >= 400 && status < 500) return false
  return null
}

export function isRetryableError(error: unknown): boolean {
  const record = error as { code?: unknown; name?: unknown } | null
  const status = statusOf(error) ?? Number(STATUS_IN_MESSAGE.exec(error instanceof Error ? error.message : String(error ?? ''))?.[1] ?? NaN)
  if (Number.isFinite(status) && status > 0) {
    const verdict = retryableStatus(status)
    if (verdict !== null) return verdict
  }

  const message = error instanceof Error ? error.message : String(error ?? '')
  const code = typeof record?.code === 'string' ? record.code : ''
  const name = typeof record?.name === 'string' ? record.name : ''
  const haystack = `${message} ${code} ${name}`

  if (/rate.?limit|too many requests|overloaded|server error|service unavailable|bad gateway|gateway timeout/i.test(haystack)) {
    return true
  }
  if (/ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|socket hang up|fetch failed|network error/i.test(haystack)) {
    return true
  }
  if (/超时|timed?\s*out|timeout/i.test(haystack)) return true
  return false
}

/** 指数退避 + 抖动；上限 15 秒，避免长任务在深夜排长队。 */
export function backoffDelay(attempt: number, baseMs = 800, capMs = 15_000): number {
  const safeAttempt = Math.max(0, Math.floor(Number(attempt) || 0))
  const exponential = Math.min(capMs, baseMs * 2 ** safeAttempt)
  return Math.min(capMs, Math.round(exponential * (0.6 + Math.random() * 0.8)))
}

/**
 * 可中断的等待：用户取消后不必等满一次退避（最长 15 秒）才收敛。
 * 不传 signal 时行为与普通 setTimeout 一致。
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const delay = Math.max(0, Math.floor(ms))
  if (!signal) return new Promise((resolve) => setTimeout(resolve, delay))
  if (signal.aborted) return Promise.reject(new Error('请求已取消'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delay)
    function onAbort(): void {
      clearTimeout(timer)
      reject(new Error('请求已取消'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export interface RetryOptions {
  attempts?: number
  baseMs?: number
  capMs?: number
  signal?: AbortSignal
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void
}

/** 重试次数硬上限：`Math.floor(Infinity) === Infinity`，不钳制会变成无限重试循环。 */
const MAX_ATTEMPTS = 6
const DEFAULT_ATTEMPTS = 3

function normalizeAttempts(attempts: number | undefined): number {
  const value = Math.floor(Number(attempts ?? DEFAULT_ATTEMPTS))
  if (!Number.isFinite(value) || value < 1) return 1
  return Math.min(MAX_ATTEMPTS, value)
}

/** 只对可恢复错误重试；取消信号优先于重试。 */
export async function retryWithBackoff<T>(run: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = normalizeAttempts(options.attempts)
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (options.signal?.aborted) throw new Error('请求已取消')
    try {
      return await run()
    } catch (error) {
      lastError = error
      if (attempt >= attempts - 1 || !isRetryableError(error)) throw error
      const delay = backoffDelay(attempt, options.baseMs, options.capMs)
      options.onRetry?.(attempt + 1, error, delay)
      await sleep(delay, options.signal)
    }
  }
  throw lastError
}
