import type {
  BookComposeOptions,
  BookComposeResult,
  BookGenerationProgress,
  LabArtifact,
} from '../../shared/types.js'

/** 成稿选项的默认值：解析旧数据或非法值时统一回落到这里。 */
const DEFAULT_COMPOSE_OPTIONS: BookComposeOptions = { length: 'tight', voice: 'calm' }

/**
 * 从反序列化数据里读计数字段：只接受有限的非负数字。
 * `Number(x) || 0` 会把 `true`/`[12]` 隐式转换放进来，也会让负数与 `Infinity` 直接流到 UI
 * 并随 `saveArticle` 回写数据库。`fallback` 用于字段缺失（例如 outputChars 用正文长度兜底），
 * 但**真实的 0 会被保留**，不再被 `||` 替换掉。
 */
function finiteCount(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback
  return Math.floor(value)
}

/**
 * `Partial<BookComposeResult>` 只是编译期断言，历史版本或损坏数据里的 `{}`、
 * `{ length: 'normal', voice: null }` 都能绕过 `??` 默认值。这里逐字段做枚举校验，
 * 非法值回落到 DEFAULT_COMPOSE_OPTIONS。
 */
function normalizeComposeOptions(value: unknown): BookComposeOptions {
  const raw =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { length?: unknown; voice?: unknown })
      : {}
  const length =
    raw.length === 'full' ? 'full' : raw.length === 'tight' ? 'tight' : DEFAULT_COMPOSE_OPTIONS.length
  const voice =
    raw.voice === 'personal'
      ? 'personal'
      : raw.voice === 'sharp'
        ? 'sharp'
        : raw.voice === 'calm'
          ? 'calm'
          : DEFAULT_COMPOSE_OPTIONS.voice
  return { length, voice }
}

export interface GenerationView {
  running: boolean
  done: number
  total: number
  title: string
  status: BookGenerationProgress['status'] | null
  message: string
}

export const EMPTY_GENERATION: GenerationView = {
  running: false,
  done: 0,
  total: 0,
  title: '',
  status: null,
  message: '',
}

export function parseComposeArtifact(artifact: LabArtifact | null): BookComposeResult | null {
  if (!artifact) return null
  let parsed: unknown = null
  let structured = false
  try {
    parsed = JSON.parse(artifact.content)
    structured = Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed)
  } catch {
    // 旧版本只存了 Markdown 正文，解析失败即视为纯文本。
    structured = false
  }
  if (structured) {
    const record = parsed as Partial<BookComposeResult>
    if (typeof record.markdown === 'string' && record.markdown.trim()) {
      return {
        title: typeof record.title === 'string' ? record.title : artifact.title,
        markdown: record.markdown,
        sourceChapters: finiteCount(record.sourceChapters, 0),
        sourceChars: finiteCount(record.sourceChars, 0),
        outputChars: finiteCount(record.outputChars, record.markdown.length),
        durationMs: finiteCount(record.durationMs, 0),
        usage: record.usage,
        promptVersion: typeof record.promptVersion === 'string' ? record.promptVersion : undefined,
        model: typeof record.model === 'string' ? record.model : '',
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : artifact.createdAt,
        options: normalizeComposeOptions(record.options),
      }
    }
    // 结构化数据但缺少正文（写入中断、字段被裁剪）：返回 null 让界面走「该版本无正文」，
    // 绝不能把 JSON 原文当 Markdown 交给编辑器 —— 用户点保存就会把它写成新的正文版本。
    return null
  }
  return {
    title: artifact.title,
    markdown: artifact.content,
    sourceChapters: 0,
    sourceChars: 0,
    outputChars: artifact.content.length,
    durationMs: 0,
    model: '',
    createdAt: artifact.createdAt,
    options: { ...DEFAULT_COMPOSE_OPTIONS },
  }
}

export function versionLabel(artifact: LabArtifact): string {
  const date = new Date(artifact.createdAt)
  const stamp = Number.isNaN(date.getTime())
    ? artifact.createdAt
    : `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return `${stamp} · ${artifact.title}`
}

