import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * AI 录制/回放：在网络层拦截 fetch，把请求体哈希成文件名存下响应。
 * 用来在没有 API Key、没有网络的 CI 里回放真实模型的输出。
 *
 * 录制文件包含完整提示词（也就是书的内容），默认不写进仓库；
 * 由 THINREAD_AI_RECORD_DIR / THINREAD_AI_REPLAY_DIR 显式指定目录。
 */

interface RecordedResponse {
  url: string
  status: number
  headers: Array<[string, string]>
  body: string
}

let originalFetch: typeof globalThis.fetch | null = null

/** 生成回放请求的唯一哈希键。 */
function requestKey(url: string, method: string, body: string): string {
  return crypto.createHash('sha256').update(`${method}\n${url}\n${body}`).digest('hex')
}

/** 读取正文。 */
function readBody(init: Parameters<typeof fetch>[1]): string {
  const body = init?.body
  if (body === undefined || body === null) return ''
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString('base64')
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('base64')
  // Request / Blob / ReadableStream 的 body 无法同步读取（可能已被 SDK 消费）。
  // 静默退化成空串会让不同请求折叠成同一个 key：录制的 fixture 互相覆盖，回放时拿到别的请求的输出。
  const kind = body && typeof body === 'object' ? (body.constructor?.name ?? typeof body) : typeof body
  throw new Error(`AI 录制/回放无法读取这种请求体（${kind}），请改用字符串或 Buffer 形式的 body。`)
}

/** 解析录制数据。 */
function parseRecorded(raw: string, file: string): RecordedResponse {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`AI 回放记录已损坏：${file}（${error instanceof Error ? error.message : String(error)}）`)
  }
  const row = (parsed ?? {}) as Partial<RecordedResponse>
  if (typeof row.body !== 'string' || typeof row.status !== 'number' || !Array.isArray(row.headers)) {
    throw new Error(`AI 回放记录格式不正确：${file}`)
  }
  const headers = row.headers.filter(
    (item): item is [string, string] =>
      Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string',
  )
  return { url: typeof row.url === 'string' ? row.url : '', status: row.status, headers, body: row.body }
}

/** 构造缺少回放记录的错误。 */
function missingRecordError(key: string, method: string, url: string): Error {
  return new Error(`没有找到 AI 回放记录：${key}（${method} ${url}）`)
}

/**
 * 录制时存的是已解码的文本，而原响应头里的 content-length/content-encoding 描述的是压缩后的字节，
 * 直接回放会被 SDK 二次解压或校验长度而截断。逐跳头对回放也没有意义。
 */
const UNSAFE_REPLAY_HEADER = /^(content-length|content-encoding|transfer-encoding|connection|keep-alive)$/i
/** `new Response` 不接受这些状态码（null body 状态 / 越界）。 */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304])

/** 解析回放配置中的 HTTP 状态码。 */
function replayStatus(status: number, file: string): number {
  const value = Math.floor(Number(status))
  if (!Number.isFinite(value) || value < 200 || value > 599 || NULL_BODY_STATUS.has(value)) {
    throw new Error(`AI 回放记录的状态码不可用：${String(status)}（${file}）`)
  }
  return value
}

/** 流式（SSE）响应：录制会把它整段缓冲，回放也还原不了增量时序。 */
function isStreamingResponse(response: Response): boolean {
  return (response.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')
}

/** 安装用于录制或回放的 fetch 包装。 */
export function installFetchReplay(options: { recordDir?: string; replayDir?: string }): void {
  if (!originalFetch) originalFetch = globalThis.fetch
  const base = originalFetch
  const replayDir = options.replayDir ? path.resolve(options.replayDir) : null
  const recordDir = options.recordDir ? path.resolve(options.recordDir) : null

  /** 拦截 fetch 请求并返回录制响应。 */
  const patched = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    // SDK 传入的 method 大小写不固定；统一成大写再参与哈希，否则录制/回放对不上同一个 key。
    const rawMethod = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
    const method = String(rawMethod ?? 'GET').toUpperCase()
    // 只有开了录制/回放才需要请求体；否则读不出来也不该影响真实请求。
    const body = replayDir || recordDir ? readBody(init) : ''
    const key = requestKey(url, method, body)

    if (replayDir) {
      const file = path.join(replayDir, `${key}.json`)
      let raw: string
      try {
        // fixture 里是整本书的提示词/响应，用异步读避免阻塞主进程事件循环。
        raw = await fs.promises.readFile(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') throw missingRecordError(key, method, url)
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(`读取 AI 回放记录失败：${file}（${detail}）`)
      }
      const recorded = parseRecorded(raw, file)
      return new Response(recorded.body, {
        status: replayStatus(recorded.status, file),
        headers: recorded.headers.filter(([name]) => !UNSAFE_REPLAY_HEADER.test(name)),
      })
    }

    const response = await base(input, init)
    if (recordDir && isStreamingResponse(response)) {
      // 流式响应（SSE）不能走 clone().text()：那会等整段生成结束才返回真实响应，
      // 首字节延迟变成「整段生成完成」，UI 长时间收不到 delta。而 SSE 帧也无法在回放时
      // 还原增量时序，所以记录模式明确跳过并留痕，而不是阻塞真实请求。
      console.warn('[ai-replay] 跳过流式响应录制（text/event-stream）', key)
    } else if (recordDir) {
      let temp: string | null = null
      try {
        const text = await response.clone().text()
        // fixture 里是完整提示词（也就是书的内容），只允许当前用户读写。
        fs.mkdirSync(recordDir, { recursive: true, mode: 0o700 })
        const recorded: RecordedResponse = {
          url,
          status: response.status,
          headers: [...response.headers.entries()],
          body: text,
        }
        const target = path.join(recordDir, `${key}.json`)
        // 先写唯一临时文件再 rename：进程被中断时不会留下半截 JSON 被当成有效 fixture。
        temp = `${target}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`
        fs.writeFileSync(temp, JSON.stringify(recorded), { encoding: 'utf8', mode: 0o600 })
        fs.renameSync(temp, target)
        temp = null
      } catch (error) {
        // 录制失败不能影响真实请求，但要留痕：否则只会表现为「fixture 缺失/不完整」。
        if (temp) {
          try {
            fs.unlinkSync(temp)
          } catch {
            // 临时文件可能已随 rename 消失。
          }
        }
        console.warn('[ai-replay] 录制失败', key, error instanceof Error ? error.message : String(error))
      }
    }
    return response
  }

  globalThis.fetch = patched as typeof globalThis.fetch
}

/** 仅测试用：恢复原始 fetch。 */
export function uninstallFetchReplay(): void {
  if (originalFetch) globalThis.fetch = originalFetch
  originalFetch = null
}
