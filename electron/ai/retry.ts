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

/** 从错误对象中解析 HTTP 状态码。 */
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

/** 判断错误是否允许自动重试。 */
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
 * 取消统一用 `AbortError` 语义：上层（BookCompose / LabPdfPage / ShareDialog…）靠
 * `error.name === 'AbortError'` 区分「用户取消」和「真实失败」，普通 Error 只能靠中文字符串匹配，
 * 文案一改就会把取消当成失败上报。
 */
function abortError(): Error {
  const error = new Error('请求已取消')
  error.name = 'AbortError'
  return error
}

/**
 * 可中断的等待：用户取消后不必等满一次退避（最长 15 秒）才收敛。
 * 不传 signal 时行为与普通 setTimeout 一致。
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const delay = Math.max(0, Math.floor(ms))
  if (!signal) return new Promise((resolve) => setTimeout(resolve, delay))
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delay)
    /** 处理中断事件。 */
    function onAbort(): void {
      clearTimeout(timer)
      reject(abortError())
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
  /**
   * 覆盖默认的 `isRetryableError` 判定。调用点需要「某些错误直接放弃」时用这里，
   * 而不是在 run 里抛一个伪装成不可重试的异常；返回 false 等同于终止重试链。
   */
  isRetryable?: (error: unknown) => boolean
}

/** 重试次数硬上限：`Math.floor(Infinity) === Infinity`，不钳制会变成无限重试循环。 */
export const MAX_RETRY_ATTEMPTS = 6
const DEFAULT_ATTEMPTS = 3

/**
 * `Retry-After` 的上限。配额窗口动辄要等 30–60 秒，比本地退避的 15 秒上限长得多；
 * 但不设上限就等于让主进程挂着一整段请求，所以单独给一个能覆盖常见配额窗口的硬上限。
 */
const RETRY_AFTER_CAP_MS = 60_000

/** `Retry-After` 可能是秒数、也可能是 HTTP 日期；解析不出来就当没有。 */
function parseRetryAfter(value: unknown, now = Date.now()): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null
    return Math.min(RETRY_AFTER_CAP_MS, Math.round(value * 1000))
  }
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.min(RETRY_AFTER_CAP_MS, Math.round(Number(text) * 1000))
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return null
  return Math.min(RETRY_AFTER_CAP_MS, Math.max(0, at - now))
}

/** `headers` 可能是 undici 的 Headers，也可能是普通对象。 */
function headerValue(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== 'object') return null
  const get = (headers as { get?: unknown }).get
  if (typeof get === 'function') {
    try {
      const value = (get as (key: string) => unknown).call(headers, name)
      if (typeof value === 'string') return value
    } catch {
      // 头部不可读（getter 抛错）时当作没有，不能让取头部把重试链打挂。
    }
  }
  const record = headers as Record<string, unknown>
  const direct = record[name] ?? record['Retry-After']
  return typeof direct === 'string' ? direct : null
}

/**
 * 取服务商给的重试等待时间。只看本地抖动退避时，429 的配额窗口（常见 30–60 秒）
 * 会比这里的 15 秒上限长得多：提前重试只会再吃一个 429，三次用尽后失败。
 */
function retryAfterMs(error: unknown, now = Date.now()): number | null {
  let current: unknown = error
  for (let depth = 0; depth < MAX_STATUS_DEPTH; depth += 1) {
    if (!current || typeof current !== 'object') return null
    const row = current as { retryAfter?: unknown; headers?: unknown; response?: unknown; cause?: unknown }
    const direct = parseRetryAfter(row.retryAfter, now)
    if (direct !== null) return direct
    const nested = row.response && typeof row.response === 'object' ? (row.response as { headers?: unknown }) : undefined
    for (const headers of [row.headers, nested?.headers]) {
      const parsed = parseRetryAfter(headerValue(headers, 'retry-after'), now)
      if (parsed !== null) return parsed
    }
    current = row.cause
  }
  return null
}

/** 规范化尝试次数。 */
function normalizeAttempts(attempts: number | undefined): number {
  const value = Math.floor(Number(attempts ?? DEFAULT_ATTEMPTS))
  if (!Number.isFinite(value) || value < 1) return 1
  return Math.min(MAX_RETRY_ATTEMPTS, value)
}

/** 只对可恢复错误重试；取消信号优先于重试。 */
export async function retryWithBackoff<T>(run: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = normalizeAttempts(options.attempts)
  const retryable = options.isRetryable ?? isRetryableError
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (options.signal?.aborted) throw abortError()
    try {
      return await run()
    } catch (error) {
      lastError = error
      if (attempt >= attempts - 1 || !retryable(error)) throw error
      const delay = retryAfterMs(error) ?? backoffDelay(attempt, options.baseMs, options.capMs)
      try {
        // 约定：onRetry 只做打点 / 进度推送，它抛错不能顶替原始错误终止整条重试链。
        options.onRetry?.(attempt + 1, error, delay)
      } catch {
        // 忽略回调自身的异常。
      }
      await sleep(delay, options.signal)
    }
  }
  throw lastError
}
