import { PROVIDER_PRESETS } from '../../shared/types.js'
import type { ModelConfig } from './provider.js'
import type { ProviderId } from '../../shared/types.js'
import { listProviderModels } from './models.js'
import { supportsVision } from './note-images.js'
import { logWarn } from '../logger.js'
import { getActiveSettings, getConfiguredProviders, getProviderApiKey } from '../settings.js'

/** 从便宜到贵的视觉模型候选；只使用服务商 /models 里实际存在的型号。 */
const VISION_CANDIDATES: Partial<Record<ProviderId, string[]>> = {
  alibaba: [
    'qwen3.5-omni-flash',
    'qwen3.8-omni-flash',
    'qwen3-vl-plus',
    'qwen3.5-omni-plus',
    'qwen-vl-plus',
    'qwen-vl-max',
    'qwen-vl-ocr',
  ],
  zhipu: ['glm-4.6v', 'glm-4v-flash', 'glm-4v-plus'],
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-5.6-sol', 'gpt-5'],
  anthropic: ['claude-haiku-5-5', 'claude-haiku-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-opus-5'],
  'opencode-go': ['gemini-4-argon', 'claude-haiku-5-5', 'claude-haiku-5', 'gpt-4o-mini', 'gpt-4o', 'gemini-2.5-flash'],
  opencode: ['gemini-4-argon', 'claude-haiku-5-5', 'claude-haiku-5', 'gpt-4o-mini', 'gpt-4o', 'gemini-2.5-flash'],
  openrouter: ['google/gemini-2.5-flash', 'openai/gpt-4o-mini', 'openai/gpt-4o', 'anthropic/claude-haiku-5'],
  opendesign: ['deepseek-v4-flash', 'claude-haiku-5-5', 'gpt-6-luna'],
  moonshot: ['moonshot-v1-8k-vision-preview', 'moonshot-v1-32k-vision-preview', 'kimi-latest'],
  ollama: ['qwen3-vl', 'qwen2.5vl', 'llava', 'minicpm-v', 'gemma3'],
  lmstudio: ['qwen3-vl', 'qwen2.5vl', 'llava', 'minicpm-v', 'gemma3'],
}

const PROVIDER_ORDER: ProviderId[] = [
  'alibaba',
  'zhipu',
  'openai',
  'anthropic',
  'opencode-go',
  'opencode',
  'opendesign',
  'openrouter',
  'moonshot',
  'ollama',
  'lmstudio',
]

export interface ResolvedVisionModel {
  config: ModelConfig
  provider: ProviderId
  model: string
  fallback: boolean
}

/** 获取服务商预设的 API 基础地址。 */
function presetBaseUrl(provider: ProviderId): string {
  return PROVIDER_PRESETS.find((item) => item.id === provider)?.baseUrl ?? ''
}

/**
 * `/models` 列表的短 TTL 缓存。补贴图/成稿会连续理解多张图片，每次都把所有服务商的
 * 模型列表重新拉一遍纯属浪费；失败结果（空列表）也缓存，本地服务没启动时不必每张图
 * 都走满 15 秒超时。
 */
const MODEL_LIST_TTL_MS = 60_000
const modelListCache = new Map<string, { at: number; models: string[]; error?: string }>()

/**
 * `listProviderModels` 不抛异常，而是把失败写进 `error` 字段（Key 无效、网络不通、服务端 5xx）。
 * 只把 `models` 传出去，调用方就只能看到「空列表」，于是「百炼 Key 填错」和「这个服务商
 * 确实没有视觉模型」在最终提示里长得一模一样。这里把 `error` 一并带出来，由调用方记录。
 */
async function cachedProviderModels(
  provider: ProviderId,
  baseUrl: string,
  apiKey: string,
): Promise<{ models: string[]; error?: string }> {
  const key = `${provider}|${baseUrl}|${apiKey ? 'keyed' : 'anon'}`
  const cached = modelListCache.get(key)
  if (cached && Date.now() - cached.at < MODEL_LIST_TTL_MS) {
    return { models: cached.models, ...(cached.error ? { error: cached.error } : {}) }
  }
  const listed = await listProviderModels({ provider, baseUrl, apiKey })
  if (modelListCache.size > 64) modelListCache.clear()
  modelListCache.set(key, {
    at: Date.now(),
    models: listed.models,
    ...(listed.error ? { error: listed.error } : {}),
  })
  return { models: listed.models, ...(listed.error ? { error: listed.error } : {}) }
}

/** 服务商模型名大小写不统一（`GPT-4o` / `gpt-4o` / `Qwen3-VL-Plus`），比较一律归一。 */
function sameModel(left: string | undefined, right: string | undefined): boolean {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return left.trim().toLowerCase() === right.trim().toLowerCase()
}

/**
 * 返回 `/models` 里**实际存在**的那个 id，而不是候选表里的小写字面量：
 * 把 `qwen3-vl-plus` 发给只认 `Qwen3-VL-Plus` 的 Chat Completions 会「找到模型却仍然报错」。
 */
function matchListedModel(available: string[], candidate: string): string | null {
  const needle = candidate.trim().toLowerCase()
  return available.find((model) => model.trim().toLowerCase() === needle) ?? null
}

/**
 * 优先用当前模型；不支持图片时，在已配置 Key 的服务商里找一个实际可用的视觉模型。
 * 候选按“便宜优先”排序，避免默认落到最贵的旗舰模型。
 */
export async function resolveVisionModel(exclude?: { provider: ProviderId; model: string }): Promise<ResolvedVisionModel> {
  const active = getActiveSettings('notes')
  const activeConfig: ModelConfig = {
    provider: active.provider,
    baseUrl: active.baseUrl,
    model: active.model,
    apiKey: active.apiKey,
  }
  if (
    active.provider !== 'demo' &&
    active.apiKey &&
    supportsVision(activeConfig) &&
    !(exclude?.provider === active.provider && sameModel(exclude.model, active.model))
  ) {
    return { config: activeConfig, provider: active.provider, model: active.model, fallback: false }
  }

  const configured = new Set(getConfiguredProviders())
  // 当前模型不是视觉模型时，不优先当前服务商；按候选价格从低到高找。
  const order = PROVIDER_ORDER.filter((provider) => configured.has(provider))

  const planned: Array<{ provider: ProviderId; baseUrl: string; apiKey: string; candidates: string[] }> = []
  for (const provider of order) {
    const candidates = VISION_CANDIDATES[provider] ?? []
    if (candidates.length === 0) continue
    const apiKey = getProviderApiKey(provider)
    if (!apiKey) continue
    const baseUrl = provider === active.provider ? active.baseUrl : presetBaseUrl(provider)
    if (!baseUrl) continue
    planned.push({ provider, baseUrl, apiKey, candidates })
  }

  // 串行 await 的最坏情况是 11 × 15s ≈ 165s 才报「没有找到可用的视觉模型」，
  // 而这段在 chapters:understand-image 的 IPC 调用链上，界面只能干等。
  // 各服务商的 /models 彼此独立，并发拉一遍后再按 order 的优先级挑选。
  const listedModels = await Promise.all(
    planned.map((entry) => cachedProviderModels(entry.provider, entry.baseUrl, entry.apiKey)),
  )

  // 拉不到列表 ≠ 这个服务商没有视觉模型。把每个服务商的失败原因记下来：
  // 有成功的就照常回退（失败的那几家只留日志），全部失败时把首个原因附进错误文案，
  // 否则「百炼 Key 填错」会被显示成「没有可用的视觉模型」，用户根本不知道该去改哪一项。
  const failures: string[] = []
  for (let index = 0; index < planned.length; index++) {
    const entry = planned[index]!
    const result = listedModels[index]
    if (result?.error) {
      logWarn('vision', '读取服务商模型列表失败', { provider: entry.provider, error: result.error })
      failures.push(`${entry.provider}：${result.error}`)
    }
  }

  for (let index = 0; index < planned.length; index++) {
    const entry = planned[index]!
    const models = listedModels[index]?.models ?? []
    if (models.length === 0) continue
    // 排除项也要大小写归一：排除的正是刚刚报「不支持图片」的那个模型，
    // 比对失败就等于白回退一次；命中的模型 id 以服务商返回的写法为准。
    const model = entry.candidates
      .filter((candidate) => !(exclude?.provider === entry.provider && sameModel(exclude.model, candidate)))
      .map((candidate) => matchListedModel(models, candidate))
      .find((matched): matched is string => Boolean(matched))
    if (!model) continue
    return {
      config: { provider: entry.provider, baseUrl: entry.baseUrl, model, apiKey: entry.apiKey },
      provider: entry.provider,
      model,
      fallback: true,
    }
  }

  throw new Error(
    `没有找到可用的视觉模型。请在设置里给至少一个支持图片的服务商配置 Key（例如百炼的 Qwen-VL、OpenAI 的 gpt-4o、Claude），或把「图片理解」改成“总是发送”。${
      failures.length > 0 ? `\n已检查的服务商里，${failures[0]}${failures.length > 1 ? `（另有 ${failures.length - 1} 个同样失败）` : ''}` : ''
    }`,
  )
}
