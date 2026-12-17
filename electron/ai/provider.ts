import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel } from 'ai'

import type { ProviderId } from '../../shared/types.js'
import { clientRequestHeaders } from './client-identity.js'

export interface ModelConfig {
  provider: ProviderId
  baseUrl: string
  model: string
  apiKey: string | null
}

/**
 * 本机部署、不需要 API Key 的服务商。
 *
 * 这行判断原本在 book-compose / format / notes / translate / ipc … 十几处各抄一份，
 * 新增本地后端（或改成按 localhost 判定）时必然漏改一处，本地模式就会被误判成
 * 「还没有配置 API Key」。统一收在这两个函数里。
 */
const LOCAL_PROVIDERS = new Set<string>(['ollama', 'lmstudio'])

/** 判断本地服务商。 */
export function isLocalProvider(provider: string): boolean {
  return LOCAL_PROVIDERS.has(provider)
}

/** 「没填 Key 又不是本地服务商」= 未配置；任何需要真实模型的入口都该用它判断。 */
export function isMissingApiKey(config: { provider: string; apiKey?: string | null }): boolean {
  return !config.apiKey && !isLocalProvider(config.provider)
}

/**
 * DeepSeek V4 默认开启思考模式，会把输出预算花在 reasoning 上，导致 JSON 被截断、
 * 单章生成从几十秒变成十几分钟。读薄/卡片这类结构化任务显式关闭思考。
 * 只对 DeepSeek 模型生效；其他模型保持服务商默认。
 */
export function nonThinkingProviderOptions(
  config: ModelConfig,
): Record<string, { thinking: { type: 'disabled' } }> | undefined {
  if (!/deepseek/i.test(config.model)) return undefined
  if (config.provider !== 'deepseek' && config.provider !== 'opencode' && config.provider !== 'opencode-go') {
    return undefined
  }
  // key 必须与 createOpenAICompatible 的 name 一致（都是 provider id），否则 AI SDK 会直接丢掉这段配置。
  return { [config.provider]: { thinking: { type: 'disabled' } } }
}

const MODEL_CACHE_MAX = 32
const modelCache = new Map<string, LanguageModel>()

/** 创建语言模型。 */
export function createLanguageModel(config: ModelConfig): LanguageModel {
  if (!config.model.trim()) throw new Error('还没有填写模型名称。')
  if (config.provider === 'demo') throw new Error('演示模式不调用真实模型。')

  const cacheKey = `${config.provider}\u0000${config.baseUrl.trim()}\u0000${config.apiKey ?? ''}\u0000${config.model}`
  const cached = modelCache.get(cacheKey)
  if (cached) return cached

  const headers = clientRequestHeaders(config.provider)
  let model: LanguageModel

  if (config.provider === 'anthropic') {
    // Anthropic 没有本地部署，Key 必填：留空时 SDK 会在请求阶段抛英文技术错误。
    if (!config.apiKey) throw new Error('还没有配置 API Key。')
    const provider = createAnthropic({
      apiKey: config.apiKey,
      headers,
      ...(config.baseUrl.trim() ? { baseURL: config.baseUrl.trim() } : {}),
    })
    model = provider(config.model)
  } else {
    if (!config.baseUrl.trim()) throw new Error('还没有填写 Base URL。')
    if (isMissingApiKey(config)) throw new Error('还没有配置 API Key。')

    const provider = createOpenAICompatible({
      name: config.provider,
      baseURL: config.baseUrl.trim(),
      // `?? 'local'` 只挡 null/undefined：本地服务商（ollama/lmstudio）允许不填 Key，
      // 用户在设置里清空输入框后 apiKey 是空串，会透传成 `Authorization: Bearer ` 这种畸形头，
      // 开了鉴权的本地网关会直接 401。空串一律走兜底值。
      apiKey: config.apiKey || 'local',
      headers,
      includeUsage: true,
    })
    model = provider(config.model)
  }

  if (modelCache.size >= MODEL_CACHE_MAX) modelCache.clear()
  modelCache.set(cacheKey, model)
  return model
}
