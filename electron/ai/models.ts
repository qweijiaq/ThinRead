import { PROVIDER_PRESETS } from '../../shared/types.js'
import type { AiModelListInput, AiModelListResult, ProviderId } from '../../shared/types.js'
import { clientRequestHeaders } from './client-identity.js'
import { isMissingApiKey } from './provider.js'

/** 修剪基础。 */
function trimBase(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

/**
 * Anthropic 官方端点。
 *
 * 设置页刻意把 `PROVIDER_PRESETS` 里 anthropic 的 `baseUrl` 留空（留空 = 用官方端点，
 * `createAnthropic` 在缺省时用的也是这个地址），所以这里不能从 preset 推导；
 * 「读模型列表」是本模块唯一需要具体地址的地方，收敛成这一个常量即可。
 */
const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com'

/** 根据服务商拼接模型 API 端点。 */
function endpointFor(provider: ProviderId, baseUrl: string): string {
  const base = trimBase(baseUrl)
  if (provider === 'anthropic') {
    const root = base || ANTHROPIC_DEFAULT_BASE_URL
    return /\/v1$/i.test(root) ? `${root}/models` : `${root}/v1/models`
  }
  return `${base}/models`
}

/**
 * fetch 默认跟随 3xx，而 undici 在跨源重定向时只剥离 Authorization、不剥离 x-api-key，
 * Anthropic 的密钥会被原样转发到用户不可控的主机。这里先把端点校验成 http/https，
 * 调用处再显式 `redirect: 'manual'` 拒绝跟随。
 */
function endpointUrl(provider: ProviderId, baseUrl: string): string {
  const endpoint = endpointFor(provider, baseUrl)
  let parsed: URL
  try {
    parsed = new URL(endpoint)
  } catch {
    throw new Error(`Base URL 无效：${endpoint}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Base URL 只支持 http / https：${endpoint}`)
  }
  return parsed.toString()
}

/** Node fetch 的常见网络错误码 → 中文原因；用户看不到 ENOTFOUND 才算可读。 */
const NETWORK_ERROR_HINTS: Record<string, string> = {
  ENOTFOUND: '域名解析失败，请检查 Base URL',
  EAI_AGAIN: 'DNS 暂时不可用，请检查网络',
  ECONNREFUSED: '连接被拒绝，本地服务商请确认服务已启动',
  ECONNRESET: '连接被重置',
  ETIMEDOUT: '连接超时',
  EHOSTUNREACH: '主机不可达',
  CERT_HAS_EXPIRED: 'HTTPS 证书已过期',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'HTTPS 证书是自签名的，系统不信任',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'HTTPS 证书链无法验证',
}

/**
 * `fetch` 失败时抛的是 `TypeError: fetch failed`，真实原因（DNS / 拒绝连接 / TLS）
 * 藏在 `error.cause` 里；abort 触发的错误也没有「超时」字样。统一转成可读中文。
 */
function describeFetchError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  if (error.name === 'TimeoutError' || error.name === 'AbortError' || /abort|timeout/i.test(error.message)) {
    return '请求超时（15 秒）'
  }
  const cause = error.cause as { code?: unknown } | undefined
  const code = typeof cause?.code === 'string' ? cause.code : ''
  if (code) {
    const hint = NETWORK_ERROR_HINTS[code] ?? (cause instanceof Error ? cause.message : '')
    return hint ? `${code} — ${hint}` : code
  }
  if (error.cause instanceof Error && error.cause.message) return error.cause.message
  return error.message
}

/**
 * 响应体读取上限。
 *
 * `response.text()` 会先把整个响应体缓冲进内存才轮到我们 `slice(0, 160)`：正常的
 * `/models` 响应只有几十 KB，但异常端点（或被网关/代理换成了别的东西）可能是几十 MB，
 * 这份缓冲全落在主进程里。这里改成流式读取 + 硬上限，超限立刻 cancel 掉连接。
 */
const MAX_MODELS_BODY_BYTES = 1024 * 1024
const MAX_ERROR_DETAIL_BYTES = 4 * 1024
/**
 * 列表上限。上游返回上千条模型时，真正有用的是「能选到目标模型」，
 * 而整份列表要经 IPC 结构化克隆到渲染进程再渲染成下拉框。
 */
const MAX_MODELS_LISTED = 500

/** 读取正文带上限。 */
async function readBodyCapped(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const decoder = new TextDecoder()
  if (!response.body) {
    const text = await response.text().catch(() => '')
    return { text: text.slice(0, maxBytes), truncated: text.length > maxBytes }
  }
  const reader = response.body.getReader()
  const chunks: string[] = []
  let total = 0
  let truncated = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const room = maxBytes - total
      if (value.byteLength > room) {
        chunks.push(decoder.decode(value.subarray(0, room), { stream: true }))
        total = maxBytes
        truncated = true
        await reader.cancel().catch(() => undefined)
        break
      }
      chunks.push(decoder.decode(value, { stream: true }))
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  chunks.push(decoder.decode())
  return { text: chunks.join(''), truncated }
}

/** 从模型列表响应中提取可用模型 ID。 */
function extractModels(payload: unknown): string[] {
  if (Array.isArray(payload)) {
    return payload
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object') {
          const row = item as Record<string, unknown>
          return typeof row.id === 'string' ? row.id : typeof row.name === 'string' ? row.name : ''
        }
        return ''
      })
      .filter(Boolean)
  }
  if (payload && typeof payload === 'object') {
    const object = payload as Record<string, unknown>
    for (const key of ['data', 'models', 'items']) {
      if (Array.isArray(object[key])) return extractModels(object[key])
    }
  }
  return []
}

/** 从服务商的 /models 端点读取可用模型；失败时返回可读错误，不抛异常。 */
export async function listProviderModels(input: AiModelListInput): Promise<AiModelListResult> {
  const provider = input.provider ?? 'demo'
  const preset = PROVIDER_PRESETS.find((item) => item.id === provider)
  if (provider === 'demo') return { models: [], error: '演示模式没有模型列表。' }
  // 未知/已下线的 provider 单独报错：说成「演示模式」会把排障带到错误方向。
  if (!preset) return { models: [], error: `未知的服务商：${String(provider)}。` }

  const baseUrl = trimBase(input.baseUrl ?? '') || trimBase(preset.baseUrl ?? '')
  // Anthropic 允许留空（endpointFor 会兜底到官方端点），其它服务商必须填。
  if (!baseUrl && provider !== 'anthropic') return { models: [], error: '还没有填写 Base URL。' }

  const apiKey = input.apiKey?.trim() || ''
  // 与 `provider.ts:isMissingApiKey` 同口径的前置校验：Key 为空时直接给出可操作提示，
  // 而不是发一次注定 401 的请求、再把上游原始英文 body 拼进错误文案。
  if (isMissingApiKey({ provider, apiKey })) {
    return { models: [], error: '还没有配置 API Key。' }
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...clientRequestHeaders(provider),
  }
  if (provider === 'anthropic') {
    if (apiKey) headers['x-api-key'] = apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`
  }

  try {
    const response = await fetch(endpointUrl(provider, baseUrl), {
      headers,
      signal: AbortSignal.timeout(15_000),
      redirect: 'manual',
    })
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return {
        models: [],
        error: '服务端返回了重定向，已拒绝跟随（避免把密钥发给第三方主机）。请直接填写最终可用的 Base URL。',
      }
    }
    if (!response.ok) {
      // 错误详情只用于提示，读 4KB 就够（原实现会把整个响应体读进内存再截 160 字符）。
      const detail = (await readBodyCapped(response, MAX_ERROR_DETAIL_BYTES)).text.replace(/\s+/g, ' ').slice(0, 160)
      return {
        models: [],
        error: `读取模型列表失败：HTTP ${response.status}${detail ? ` ${detail}` : ''}`,
      }
    }
    // 不能 `response.json().catch(() => null)`：网关/代理返回 200 + HTML 登录页时会被当成
    // 「空列表」，用户看不出真实原因（不是合法 JSON）。解析失败与列表为空要分开报。
    const raw = await readBodyCapped(response, MAX_MODELS_BODY_BYTES).catch(() => ({ text: '', truncated: false }))
    if (raw.truncated) {
      return {
        models: [],
        error: `模型列表响应超过 ${Math.round(MAX_MODELS_BODY_BYTES / 1024)}KB，已停止读取。请确认 Base URL 指向的是模型接口。`,
      }
    }
    let payload: unknown
    try {
      payload = JSON.parse(raw.text) as unknown
    } catch {
      return {
        models: [],
        error: '服务返回的不是合法的模型列表 JSON（可能被网关代理或登录页拦截），请检查 Base URL 与 API Key。',
      }
    }
    const all = [...new Set(extractModels(payload).map((id) => id.trim()).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'en'),
    )
    if (all.length === 0) return { models: [], error: '服务返回了空的模型列表。' }
    return all.length > MAX_MODELS_LISTED
      ? { models: all.slice(0, MAX_MODELS_LISTED), error: `共 ${all.length} 个模型，只列出前 ${MAX_MODELS_LISTED} 个。` }
      : { models: all }
  } catch (error) {
    return {
      models: [],
      error: `读取模型列表失败：${describeFetchError(error)}`,
    }
  }
}
