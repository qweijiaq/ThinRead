import type { BookComposeOptions } from './types-sync.js'
import type {
  ChapterFlagSource,
  ChapterKind,
  GenerationMode,
  NoteColor,
  NoteKind,
  NotesLanguage,
  VisionMode,
} from './types.js'
export interface AiModelPrice {
  inputPerMTokens: number
  outputPerMTokens: number
}

export type AiModelPricing = Record<string, AiModelPrice>

/**
 * 模型 id 与价目键的归一化。历史上价目表用点号版本名（`claude-haiku-5.5`），
 * 而服务商真实模型 id 用连字符（`claude-haiku-5-5`，见 vision 候选与 opencode 预设），
 * 键名漂移会让费用静默按 0 计。价目表统一用连字符形态；这里保留点号→连字符的别名归一，
 * 让历史 trace / 用户手填的点号键仍能命中价格。
 */
/** 保留大小写的键名收敛：只把 claude 系历史上写成的点号版本名换成服务商真实用的连字符 id。 */
export function canonicalPricingKey(model: string): string {
  return model.trim().replace(/^(claude-(?:sonnet|opus|haiku)-\d)\.(\d+)/i, '$1-$2')
}

/** 规范化模型定价键值。 */
export function normalizeModelPricingKey(model: string): string {
  return canonicalPricingKey(model).toLowerCase()
}

/**
 * 内置参考价（人民币 / 百万 token），用于首次打开时就有费用估算。
 * 数据来自各厂商 2026-11-08 前后的公开价目页；美元按 1 USD ≈ 6.73 CNY 折算。
 * DeepSeek 取高峰时段缓存未命中价，实际空闲时段会便宜一半。
 * 价格会变，设置里可以随时改写；统计页只做估算，最终以账单为准。
 */
export const AI_PRICING_REFERENCE_DATE = '2026-11-08'

export const REFERENCE_AI_PRICING: AiModelPricing = {
  'deepseek-flash': { inputPerMTokens: 2, outputPerMTokens: 8 },
  'deepseek-v4-flash': { inputPerMTokens: 2, outputPerMTokens: 8 },
  'deepseek-v4.1-flash': { inputPerMTokens: 2, outputPerMTokens: 8 },
  'deepseek-v4.1-flash-1017': { inputPerMTokens: 2, outputPerMTokens: 8 },
  'deepseek-chat': { inputPerMTokens: 2, outputPerMTokens: 8 },
  'deepseek-reasoner': { inputPerMTokens: 2, outputPerMTokens: 8 },
  'deepseek-v4-pro': { inputPerMTokens: 9, outputPerMTokens: 27 },
  'glm-5.3': { inputPerMTokens: 8, outputPerMTokens: 28 },
  'glm-5.3-flash': { inputPerMTokens: 0.8, outputPerMTokens: 2.8 },
  'glm-5.2': { inputPerMTokens: 8, outputPerMTokens: 28 },
  'glm-4.6v': { inputPerMTokens: 1, outputPerMTokens: 3 },
  'claude-sonnet-5': { inputPerMTokens: 13.5, outputPerMTokens: 67.3 },
  'claude-sonnet-5-5': { inputPerMTokens: 13.5, outputPerMTokens: 67.3 },
  'claude-opus-5': { inputPerMTokens: 33.7, outputPerMTokens: 168.3 },
  'claude-opus-5-5': { inputPerMTokens: 26.9, outputPerMTokens: 134.6 },
  'claude-haiku-5': { inputPerMTokens: 0.7, outputPerMTokens: 3.4 },
  'claude-haiku-5-5': { inputPerMTokens: 0.7, outputPerMTokens: 3.4 },
  'gpt-5.6-sol': { inputPerMTokens: 26.9, outputPerMTokens: 134.6 },
  'gpt-6-sol': { inputPerMTokens: 13.5, outputPerMTokens: 67.3 },
  'gpt-6.1-sol': { inputPerMTokens: 13.5, outputPerMTokens: 67.3 },
  'gpt-6-luna': { inputPerMTokens: 0.7, outputPerMTokens: 3.4 },
  'gpt-4o-mini': { inputPerMTokens: 1, outputPerMTokens: 4 },
  'gpt-4o': { inputPerMTokens: 16.8, outputPerMTokens: 67.3 },
  'kimi-k3': { inputPerMTokens: 20, outputPerMTokens: 100 },
  'kimi-k3.1-pro': { inputPerMTokens: 13, outputPerMTokens: 68 },
  'kimi-k3.1-pro-highspeed': { inputPerMTokens: 26, outputPerMTokens: 136 },
  'moonshot-v1-128k': { inputPerMTokens: 13.5, outputPerMTokens: 33.7 },
  'qwen3.8-max': { inputPerMTokens: 12, outputPerMTokens: 36 },
  'qwen3.8-max-0902': { inputPerMTokens: 12, outputPerMTokens: 36 },
  'qwen3.7-max': { inputPerMTokens: 12, outputPerMTokens: 36 },
  'qwen3.7-plus': { inputPerMTokens: 2, outputPerMTokens: 8 },
  'qwen-plus': { inputPerMTokens: 0.8, outputPerMTokens: 2 },
  'qwen-max': { inputPerMTokens: 2.4, outputPerMTokens: 9.6 },
  'anthropic/claude-sonnet-5': { inputPerMTokens: 13.5, outputPerMTokens: 67.3 },
  'deepseek/deepseek-chat': { inputPerMTokens: 2, outputPerMTokens: 8 },
  'openai/gpt-4o': { inputPerMTokens: 16.8, outputPerMTokens: 67.3 },
  'qwen3.8-flash': { inputPerMTokens: 1, outputPerMTokens: 3.2 },
  'qwen3.6-plus': { inputPerMTokens: 3.4, outputPerMTokens: 20.2 },
  'claude-opus-4-6': { inputPerMTokens: 33.7, outputPerMTokens: 168.3 },
  'qwen3:8b': { inputPerMTokens: 0, outputPerMTokens: 0 },
}

export interface AiUsageDay {
  date: string
  calls: number
  failed: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cost: number
  cacheHits: number
  cacheTokens: number
  cacheSavings: number
}

export interface AiUsageRow {
  calls: number
  failed: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cost: number
  cacheHits: number
  cacheTokens: number
  cacheSavings: number
}

export interface NoteQualitySummary {
  total: number
  ai: number
  edited: number
  quoted: number
  verified: number
  verifiedRate: number
}

export interface AiUsageSummary {
  days: AiUsageDay[]
  models: Array<AiUsageRow & { model: string; unpriced: boolean }>
  steps: Array<AiUsageRow & { step: string }>
  totalCalls: number
  totalFailed: number
  totalTokens: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCost: number
  /** 命中不了任何价目的调用次数（订阅制不算）：这些调用的 cost 是「未知计价」，不是 ¥0。 */
  totalUnpricedCalls: number
  totalCacheHits: number
  totalCacheTokens: number
  totalCacheSavings: number
}

export interface ComposeSectionRewriteInput {
  bookId: string
  fullText: string
  start: number
  end: number
}

export interface ComposeSectionRewriteResult {
  text: string
  demo?: boolean
}

export interface CompareNotesInput {
  chapterId: string
  model: string
}

export interface CompareNotesResult {
  base: ContentItem
  compare: ContentItem
}

export interface CompareComposeInput {
  bookId: string
  model: string
  options?: BookComposeOptions
}

export interface CompareComposeResult {
  base: ContentItem
  compare: ContentItem
}

export type KnowledgeNodeType = 'book' | 'note' | 'concept'

export interface KnowledgeMapNode {
  id: string
  type: KnowledgeNodeType
  label: string
  bookId: string
  bookTitle: string
  chapterId: string | null
  chapterTitle: string | null
  noteId: string | null
  kind: NoteKind | null
  weight: number
  tags: string[]
  noteCount: number | null
  preview: string | null
}

export interface KnowledgeMapEdge {
  id: string
  source: string
  target: string
  kind: 'book' | 'semantic' | 'tag'
  weight: number
  cross: boolean
}

export interface KnowledgeMapData {
  nodes: KnowledgeMapNode[]
  edges: KnowledgeMapEdge[]
  semanticReady: boolean
  totalNotes: number
  displayedNotes: number
  untaggedNotes: number
}

export type LabToolId =
  | 'author-roundtable'
  | 'cross-book-synthesis'
  | 'argument-map'
  | 'margin-note'
  | 'weekly-review'
  | 'concept-merge'
  | 'library-research'
  | 'adaptive-quiz'
  | 'devils-advocate'
  | 'reading-path'
  | 'view-timeline'
  | 'knowledge-gaps'
  | 'podcast'
  | 'chapter-annotations'
  | 'card-dedupe'
  | 'book-club'
  | 'fact-check'
  | 'annual-report'
  | 'pdf-page'

export interface LabRequest {
  tool: LabToolId
  bookIds?: string[]
  chapterId?: string
  question?: string
  text?: string
}

export interface LabReport {
  title: string
  markdown: string
  /** 跨书上下文超过 24k 预算被截断时为 true。 */
  truncated?: boolean
  /** 截断后实际进入模型的字符数。 */
  auditedChars?: number
}

/** 播客升级（v0.3）：整本书播客化的单集产出（章节脚本 artifact + 可选已合成音频文件）。 */
export interface PodcastRunEpisode {
  chapterId: string
  title: string
  /** 'cached' 复用既有脚本；'done' 本次生成；'failed' 失败（记录后继续跑）。 */
  status: 'cached' | 'done' | 'failed'
  artifactId?: string
  audioPath?: string
  error?: string
}

export interface PodcastBookProgressEvent {
  runId: string
  bookId: string
  phase: 'episode-start' | 'cached' | 'done' | 'failed'
  chapterId: string
  chapterTitle: string
  done: number
  total: number
  error?: string
}

export interface PodcastBookDoneEvent {
  runId: string
  bookId: string
  mode: 'script' | 'script-audio'
  cancelled: boolean
  done: number
  total: number
  episodes: PodcastRunEpisode[]
  failures: Array<{ chapterId: string; title: string; message: string }>
}

/** 关系图节点类型；数组为唯一来源（`shared/schemas.ts` 的 `z.enum` 读它）。 */
export const RELATION_NODE_KINDS = ['person', 'organization', 'place', 'event', 'concept'] as const

export type RelationNodeKind = (typeof RELATION_NODE_KINDS)[number]

/** 叙事角色；数组为唯一来源。 */
export const RELATION_ROLES = [
  'detective',
  'killer',
  'victim',
  'witness',
  'suspect',
  'protagonist',
  'supporting',
  'other',
] as const

export type RelationRole = (typeof RELATION_ROLES)[number]

export interface RelationNode {
  id: string
  label: string
  kind: RelationNodeKind
  /** 叙事角色；只有人物才有 detective/killer/...，地点/事件使用 other。 */
  role: RelationRole
  importance: number
  /** 身份、职业或社会角色，例如「内阁首辅」「船长」。 */
  identity: string
  /** 官阶、职位、称号或神职。 */
  rank: string
  /** 阵营、国家、家族、组织或神话谱系。 */
  affiliation: string
  aliases: string[]
  /** 是否为真实人物/地点或神话人物。 */
  realWorld: boolean
  /** 模型提供的百科背景；不是书内原文，需要核对。 */
  encyclopedia: string
  description: string
  /** 书中出现这一节点的章节或页码，便于回查。 */
  chapters?: string[]
}

/** 关系边的类型；数组为唯一来源（`shared/schemas.ts` 的 `z.enum` 读它）。 */
export const RELATION_EDGE_KINDS = [
  'family',
  'ally',
  'rival',
  'suspect',
  'motive',
  'clue',
  'event',
  'other',
] as const

export type RelationEdgeKind = (typeof RELATION_EDGE_KINDS)[number]

export interface RelationEdge {
  source: string
  target: string
  /** source → target 的关系。 */
  label: string
  /** target → source 的关系，例如「被杀害」。 */
  reverseLabel: string
  kind: RelationEdgeKind
  description: string
  /** 这条关系出现的章节或页码。 */
  chapters?: string[]
}

export interface RelationGraph {
  title: string
  genre: string
  summary: string
  /** 更详细的情节摘要，侦探/历史书可以包含关键事件和揭示。 */
  plot: string
  nodes: RelationNode[]
  edges: RelationEdge[]
}

export interface LabChatAnswer {
  answer: string
}

export interface LabMergeGroup {
  canonical: string
  tags: string[]
  reason: string
  noteCount: number
}

export interface LabDuplicatePair {
  keepId: string
  keepTitle: string
  keepBookTitle: string
  keepChapterId: string | null
  keepChapterTitle: string | null
  keepPreview: string
  mergeId: string
  mergeTitle: string
  mergeBookTitle: string
  mergeChapterId: string | null
  mergeChapterTitle: string | null
  mergePreview: string
  score: number
}

export interface LabQuizQuestion {
  question: string
  kind: string
  answer: string
  source: string
}

export interface LabQuiz {
  questions: LabQuizQuestion[]
}

export interface LabAnswerCheck {
  verdict: 'good' | 'partial' | 'off'
  feedback: string
  missing: string[]
}

export interface LabArtifact {
  id: string
  tool: string
  scope: string
  title: string
  content: string
  meta: string | null
  createdAt: string
}

export type ContentKind = 'report' | 'chat' | 'quiz' | 'notes' | 'format' | 'compose' | 'suggestion' | 'pdf' | 'graph' | 'other'

/**
 * 合法 kind 的运行时列表，与上面的联合类型一一对应。
 * 数据库迁移（`electron/db.ts` 的 lab_artifact_versions 回填）需要这份清单做批量 UPDATE 的条件，
 * 以前在迁移里内联成字面量数组，与类型和 `contentKindForTool()` 三处硬编码，加一个 kind 就会漂移。
 */
export const CONTENT_KINDS: readonly ContentKind[] = [
  'report',
  'chat',
  'quiz',
  'notes',
  'format',
  'compose',
  'suggestion',
  'pdf',
  'graph',
  'other',
]

export type ContentStatus = 'draft' | 'adopted' | 'archived' | 'deleted'

export interface ContentItem extends LabArtifact {
  kind: ContentKind
  bookId: string | null
  chapterId: string | null
  bookTitle: string | null
  chapterTitle: string | null
  favorite: boolean
  status: ContentStatus
  updatedAt: string
  appliedNoteId: string | null
}

export interface ContentFilter {
  query?: string
  kind?: ContentKind
  tool?: string
  bookId?: string
  chapterId?: string
  favorite?: boolean
  status?: 'active' | ContentStatus | 'all'
  limit?: number
  offset?: number
  /** 全文索引给出的候选 id；只在主进程内部使用。 */
  ids?: string[]
}

export type ContentApplyAction = 'note' | 'source' | 'current'

export interface ContentApplyResult {
  appliedTo: 'note' | 'chapter' | 'current' | 'none'
  noteId?: string
  chapterId?: string
  undoToken?: string
  message: string
}

export interface NoteDraft {
  bookId: string
  chapterId?: string | null
  kind: NoteKind
  title?: string
  content: string
  quote?: string | null
  tags?: string[]
}

export interface NotePatch {
  title?: string
  content?: string
  quote?: string | null
  tags?: string[]
  color?: NoteColor | null
  kind?: NoteKind
}

export interface ChapterSuggestion {
  chapterId: string
  kind: ChapterKind
  reason: string
  confidence: number
  hidden: boolean
}

export interface ClassifyResult {
  suggestions: ChapterSuggestion[]
  mode: 'ai' | 'heuristic' | 'demo'
  error?: string
}

export interface ChapterFlag {
  chapterId: string
  hidden: boolean
  kind?: ChapterKind
  reason?: string | null
  classifiedBy?: ChapterFlagSource
}

export type ProviderId =
  | 'demo'
  | 'anthropic'
  | 'openai'
  | 'deepseek'
  | 'zhipu'
  | 'moonshot'
  | 'alibaba'
  | 'openrouter'
  | 'opencode'
  | 'opencode-go'
  | 'opendesign'
  | 'ollama'
  | 'lmstudio'

export interface ProviderPreset {
  id: ProviderId
  label: string
  baseUrl: string
  defaultModel: string
  suggestedModels?: string[]
  keyUrl: string
  hint: string
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'demo',
    label: '演示模式（无需 API Key）',
    baseUrl: '',
    defaultModel: 'demo',
    suggestedModels: ['demo'],
    keyUrl: '',
    hint: '用固定样例演示完整流程，生成的引用不可校验。',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    suggestedModels: ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'],
    keyUrl: 'https://platform.deepseek.com/api_keys',
    hint: '中文长文本性价比高。官方 OpenAI 端点是 api.deepseek.com；/v1 也可用。',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-5.3',
    suggestedModels: ['glm-5.3', 'glm-4.6v', 'glm-4-plus'],
    keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    hint: 'API Key 在 bigmodel.cn 的业务空间管理页创建。',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    baseUrl: '',
    defaultModel: 'claude-sonnet-5',
    suggestedModels: ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-5'],
    keyUrl: 'https://platform.claude.com/settings/keys',
    hint: '留空 Base URL 使用官方端点；Key 在 Claude 平台创建。',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5.6-sol',
    suggestedModels: ['gpt-5.6-sol', 'gpt-4o-mini', 'gpt-4o'],
    keyUrl: 'https://platform.openai.com/api-keys',
    hint: '也可以填任何 OpenAI 兼容网关；模型 ID 以控制台为准。',
  },
  {
    id: 'moonshot',
    label: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k3',
    suggestedModels: ['kimi-k3', 'kimi-k3.1-pro', 'moonshot-v1-128k'],
    keyUrl: 'https://platform.kimi.com/console/api-keys',
    hint: '控制台已迁移到 platform.kimi.com；API 仍是 api.moonshot.cn/v1。',
  },
  {
    id: 'alibaba',
    label: '阿里云百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3.8-max',
    suggestedModels: ['qwen3.8-max', 'qwen3.7-plus', 'qwen-max', 'qwen-plus'],
    keyUrl: 'https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key',
    hint: '北京地域兼容地址；新账号建议改用业务空间专属域名。',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-5',
    suggestedModels: ['anthropic/claude-sonnet-5', 'deepseek/deepseek-chat', 'openai/gpt-4o'],
    keyUrl: 'https://openrouter.ai/keys',
    hint: '一个 Key 访问多家模型；模型 ID 要带厂商前缀。',
  },
  {
    id: 'opencode',
    label: 'OpenCode Zen / Console',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    defaultModel: 'qwen3.8-flash',
    suggestedModels: ['qwen3.8-flash', 'gpt-6.1-sol', 'claude-opus-4-6', 'deepseek-v4.1-flash'],
    keyUrl: 'https://opencode.ai/auth',
    hint: 'OpenCode 的按量计费网关（Zen / Console）。模型很多，保存前可以在设置里刷新完整模型列表。',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    defaultModel: 'gpt-6-luna',
    suggestedModels: ['gpt-6-luna', 'grok-4.7', 'kimi-k3.1-pro', 'deepseek-v4.1-flash'],
    keyUrl: 'https://opencode.ai/console/go',
    hint: 'OpenCode Go 是订阅制；统计页只记录 token，不按每 token 估算费用。',
  },
  {
    id: 'opendesign',
    label: 'OpenDesign',
    baseUrl: 'https://amr-link.open-design.ai/v1',
    defaultModel: 'deepseek-v4-flash',
    suggestedModels: [
      'deepseek-v4-flash',
      'deepseek-v4.1-flash',
      'deepseek-v4-pro',
      'glm-5.3-flash',
      'kimi-k2.7-code',
      'claude-haiku-5-5',
      'gpt-6-luna',
    ],
    keyUrl: 'https://open-design.ai/cloud/dashboard',
    hint: 'OpenDesign Cloud API Key；和 OpenDesign 客户端共用套餐额度，模型以账户里的列表为准。',
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen3:8b',
    suggestedModels: ['qwen3:8b', 'llama3.1', 'llava'],
    keyUrl: '',
    hint: '本地推理，书和笔记都不出设备。',
  },
  {
    id: 'lmstudio',
    label: '本地 LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    suggestedModels: [],
    keyUrl: '',
    hint: 'LM Studio 的 OpenAI 兼容端点；本地推理，书和笔记都不出设备。',
  },
]

export interface SettingsView {
  provider: ProviderId
  baseUrl: string
  model: string
  apiKeyConfigured: boolean
  apiKeyHint: string
  /** 当前服务商 Key 的保存方式；plain 表示系统钥匙串不可用时的明文回退。 */
  apiKeyStorage: 'keychain' | 'plain' | 'none'
  demo: boolean
  generationMode: GenerationMode
  notesLanguage: NotesLanguage
  visionMode: VisionMode
  notesModel: string
  composeModel: string
  labModel: string
  aiPricing: AiModelPricing
  aiBudgetEnabled: boolean
  aiBudgetMonthlyCny: number
  syncFolder: string
  syncLastPushAt: string
  syncLastPullAt: string
  syncLastMergeAt: string
  readwiseConfigured: boolean
  keysNeedReentry: boolean
  appLockEnabled: boolean
  qwenTtsConfigured: boolean
  qwenTtsBaseUrl: string
  qwenTtsModel: string
  qwenTtsVoiceA: string
  qwenTtsVoiceB: string
  qwenTtsVoiceEn: string
  qwenTtsPricePerK: number
  qwenTtsVoices: string[]
}

export interface SettingsPatch {
  provider: ProviderId
  baseUrl: string
  model: string
  apiKey?: string
  generationMode?: GenerationMode
  notesLanguage?: NotesLanguage
  visionMode?: VisionMode
  notesModel?: string
  composeModel?: string
  labModel?: string
  aiPricing?: AiModelPricing
  aiBudgetEnabled?: boolean
  aiBudgetMonthlyCny?: number
  readwiseToken?: string
  qwenTtsBaseUrl?: string
  qwenTtsModel?: string
  qwenTtsVoiceA?: string
  qwenTtsVoiceB?: string
  qwenTtsVoiceEn?: string
  qwenTtsPricePerK?: number
  qwenTtsVoices?: string[]
  qwenTtsKey?: string
}

