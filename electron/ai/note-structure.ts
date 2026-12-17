
import type { ModelMessage } from 'ai'


import type {
  BookGenre,
  GeneratedNote,
  GenerationMode,
  GenerationStage,
  NoteDivergence,
  NoteReport,
  NotesLanguage,
  TokenUsage,
  VisionMode } from '../../shared/types.js'




import {  type NoteReportExtras } from '../../shared/schemas.js'
export type { NoteReportExtras }






import { isRetryableError } from './retry.js'
import type { ModelConfig } from './provider.js'
import {
  imagePromptBlock,
  type NoteImage } from './note-images.js'





import { NOTES_SYSTEM, condensePrompt, detectSourceLanguage, languageDirective, looksLikeList } from './notes-prompts.js'
export { detectSourceLanguage, languageDirective, looksLikeList, condensePrompt }
import {
  chunkCacheKey,
  notesCacheKey,
  NOTES_PROMPT_VERSION,
  readNotesCache,
  readNotesCheckpoint,
  writeNotesCache,
  writeNotesCheckpoint } from './notes-cache.js'


export {
  chunkCacheKey,
  notesCacheKey,
  NOTES_PROMPT_VERSION,
  readNotesCache,
  readNotesCheckpoint,
  writeNotesCache,
  writeNotesCheckpoint,
}

import {
  isRecord,
  pickField,
  textOfValue,
  splitRawSentences,
  stripBullet,
  cleanPoint,
  listOfValues,
 } from './note-text.js'















export { bestEvidence, cleanPoint, findSupportingSentence, verifyQuote } from './note-text.js'


export const MAX_CHAPTER_CHARS = 60_000
export const MAX_SECTION_CHARS = 6_000
export const MAX_OMITTED = 30
export const CONCURRENCY = 4
export const MAX_DIVERGENCES = 3
/**
 * 提炼卡片时随读薄稿一起提供的原文前缀长度。超长章节尾部不在窗口里，
 * 由 recoverMissingEvidence 对「缺证据/校验失败」的卡片按窗补查（审计项三）。
 */
export const EVIDENCE_SOURCE_CHARS = 12_000
/** 提炼输入的单次窗口：读薄稿超过它时自动分段多次提炼（审计项一），不再静默截断。 */
export const CARD_INPUT_CHARS = 26_000
/** 证据补窗的最多窗口数：只为尾部窗口补一次，控制 token 成本（审计项三）。 */
export const EVIDENCE_RECOVERY_MAX_WINDOWS = 6
/** 读薄彻底失败回退时保留的句子比例，与 condenseChunk 的目标压缩率一致（审计项四）。 */
export const FALLBACK_KEEP_RATIO = 0.55

/**
 * 把「固定说明 + 章节原文」做成可缓存前缀：
 * - Anthropic 显式标 cache_control；
 * - OpenAI-compatible 端点会按相同前缀自动命中缓存；
 * - 不启用缓存时退回单条 prompt，避免 Anthropic 只写不读还多付 25%。
 */
export function imageParts(images: NoteImage[] | undefined, args: GenerateArgs) {
  if (args.visionDisabled) return []
  return (images ?? [])
    .filter((image) => Boolean(image.data && image.mediaType))
    .map((image) => ({
      type: 'image' as const,
      image: image.data!,
      mediaType: image.mediaType!,
    }))
}

/** 构造章节笔记请求的上下文前缀。 */
export function chapterRequest(
  args: GenerateArgs,
  task: string,
  cache: boolean,
  contextChars: number,
): { prompt: string } | { system: string; messages: ModelMessage[] } {
  const context = [
    `书名《${args.bookTitle}》，本章「${args.chapterTitle}」。`,
    ...(args.chapterImages && args.chapterImages.length > 0
      ? [imagePromptBlock(args.chapterImages)]
      : []),
    '原文片段：',
    args.chapterText.slice(0, contextChars),
  ].join('\n')
  const images = imageParts(args.chapterImages, args)
  if (!cache) {
    if (images.length === 0) return { prompt: [NOTES_SYSTEM, context, task].join('\n\n') }
    return {
      system: NOTES_SYSTEM,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: [context, task].join('\n\n') }, ...images],
        },
      ] as ModelMessage[],
    }
  }
  return {
    system: NOTES_SYSTEM,
    messages: [
      {
        role: 'user',
        content: images.length > 0 ? [{ type: 'text', text: context }, ...images] : context,
        providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
      },
      { role: 'user', content: task },
    ] as ModelMessage[],
  }
}

/** 为请求组合外部中断与超时信号。 */
export function requestTimeout(parent: AbortSignal, ms: number): AbortSignal {
  const anySignal = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any
  return anySignal ? anySignal([parent, AbortSignal.timeout(ms)]) : parent
}

/** 失败步骤的统一退避重试见 retryWithBackoff；超时不再原样重试（直接拆块）。 */

export function isTimeoutError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /超时|timed?\s*out|timeout|aborted due to timeout/i.test(message)
}

/**
 * 各手写循环统一走 retryWithBackoff：传输类错误由 isRetryableError 判定，
 * 「模型输出不合格」这类质量错误不在传输判定范围内，用标记显式声明值得再来一次。
 */
export function markQualityRetry(error: Error): Error {
  ;(error as Error & { qualityRetry?: boolean }).qualityRetry = true
  return error
}

/** 判断错误是否属于可重试或质量回退错误。 */
export function retryableOrQualityFailure(error: unknown): boolean {
  if ((error as (Error & { qualityRetry?: boolean }) | null)?.qualityRetry === true) return true
  return isRetryableError(error)
}

/** 拆分段落。 */
export function splitParagraphs(text: string): string[] {
  const groups: string[] = []
  let current: string[] = []
  let inFence = false
  /** 将当前累积行收尾为一个段落。 */
  const flush = (): void => {
    const paragraph = current.join('\n').trim()
    if (paragraph) groups.push(paragraph)
    current = []
  }
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence
    if (!inFence && line.trim() === '') flush()
    else current.push(line)
  }
  flush()
  return groups
}


/** 将过长正文切分为多个抽取分段。 */
export function extractionSegments(text: string, limit = CARD_INPUT_CHARS): string[] {
  if (text.length <= limit) return [text]
  const segments: string[] = []
  const queue: string[] = [text]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (current.length <= limit) {
      segments.push(current)
      continue
    }
    const halves = splitTextForRetry(current)
    if (!halves) {
      segments.push(current.slice(0, limit))
      continue
    }
    queue.push(halves[0], halves[1])
  }
  return segments
}

/**
 * 块级读薄彻底失败时的最终回退（审计项四）：
 * 旧实现直接把整块原文当读薄稿（compressed = chunk.text），会让
 * compressionRatio 虚高、0.72 审计门槛误判跳过，用户看到的“读薄稿”其实是原文。
 * 现在改为句级截断：保留前 FALLBACK_KEEP_RATIO 的句子并加省略号标记，
 * 该段字符数在比率计算里剔除（report.fallbackChunks 记录回退块数）。
 */
export function sentenceTruncatedFallback(text: string): string {
  const sentences = splitRawSentences(text)
  if (sentences.length === 0) return '……'
  const keep = Math.max(1, Math.ceil(sentences.length * FALLBACK_KEEP_RATIO))
  const kept = sentences.slice(0, keep).join(' ').trim()
  return sentences.length > keep ? `${kept}……` : kept
}

/**
 * 证据补窗（审计项三）：章节原文超过 EVIDENCE_SOURCE_CHARS 时，
 * 尾部按窗切给补查请求；优先对齐段落边界，窗口数量封顶控制成本。
 * 前 windowChars 个字符不在返回结果里——提炼阶段已经供给了它们。
 */
export function evidenceWindows(
  text: string,
  windowChars = EVIDENCE_SOURCE_CHARS,
  maxWindows = EVIDENCE_RECOVERY_MAX_WINDOWS,
): string[] {
  if (text.length <= windowChars) return []
  const windows: string[] = []
  let at = windowChars
  while (at < text.length && windows.length < maxWindows) {
    let end = Math.min(text.length, at + windowChars)
    if (end < text.length) {
      const cut = text.lastIndexOf('\n\n', end)
      if (cut > at + Math.floor(windowChars / 2)) end = cut
    }
    const part = text.slice(at, end).trim()
    if (part.length >= 200) windows.push(part)
    at = end
  }
  return windows
}

/** 把失败的大块按段落拆成两半，避免一个超长请求反复失败拖垮整章。 */
export function splitTextForRetry(text: string): [string, string] | null {
  const paragraphs = splitParagraphs(text)
  if (paragraphs.length < 2) return null
  const total = text.length
  let acc = 0
  let splitAt = 0
  let best = Number.POSITIVE_INFINITY
  for (let index = 0; index < paragraphs.length - 1; index++) {
    acc += paragraphs[index]!.length + 2
    const distance = Math.abs(acc - total / 2)
    if (distance < best) {
      best = distance
      splitAt = index
    }
  }
  const first = paragraphs.slice(0, splitAt + 1).join('\n\n').trim()
  const second = paragraphs.slice(splitAt + 1).join('\n\n').trim()
  if (first.length < 80 || second.length < 80) return null
  return [first, second]
}

/** 拆分分块用于重试。 */
export function splitChunkForRetry(chunk: Chunk): [Chunk, Chunk] | null {
  const halves = splitTextForRetry(chunk.text)
  return halves
    ? [
        { ...chunk, text: halves[0] },
        { ...chunk, text: halves[1] },
      ]
    : null
}


export interface Section {
  index: number
  title: string
  text: string
  images: NoteImage[]
}

export interface Chunk {
  sectionIndex: number
  title: string
  text: string
  images: NoteImage[]
}

export interface Omitted {
  text: string
  reason: string
}

export interface CondenseOutput {
  compressed: string
  omitted: Omitted[]
}

export interface Card {
  point: string
  role: string
  evidence: string
  evidenceVerified: boolean
  section: string
  concepts: string[]
  importance: number
  divergences: NoteDivergence[]
}

export interface AuditMissing {
  section: string
  point: string
}

export interface RelatedContext {
  bookTitle: string
  chapterTitle: string
  title: string
  content: string
}

export interface GenerateArgs {
  bookTitle: string
  chapterTitle: string
  chapterText: string
  chapterHtml: string
  config: ModelConfig
  demo: boolean
  genre?: BookGenre
  mode?: GenerationMode
  /** 外文书籍的输出语言；默认简体中文。 */
  notesLanguage?: NotesLanguage
  /** 图片理解模式；默认 auto。 */
  visionMode?: VisionMode
  /** 章节 HTML 里图片内容的签名，用于缓存失效。 */
  imageSignature?: string
  /** 本次准备的章节图片；由 generateChapterNotesInner 填充。 */
  chapterImages?: NoteImage[]
  /** 视觉输入失败后自动降级，避免整章重新生成。 */
  visionDisabled?: boolean
  usage?: TokenUsage
  lookupRelatedNotes?: (concepts: string[]) => RelatedContext[]
  /** 仅评测用：拿到模型原始响应，便于定位解析失败。 */
  debugRaw?: (step: string, text: string) => void
  /** 笔记缓存目录；不传则不缓存。 */
  cacheDir?: string
  /** 忽略缓存，强制重新调用模型。 */
  fresh?: boolean
  /**
   * 内部使用：某个生成步骤失败时记录，让降级结果和完整结果可区分。
   * 不参与持久化，由 generateChapterNotesInner 注入。
   */
  onStageError?: (stage: GenerationStage, error: unknown, total?: number, failed?: number) => void
}

export interface GenerateResult {
  notes: GeneratedNote[]
  report: NoteReport
  /**
   * B1.8（协调点）：审计补充不再拼进「本章读薄稿」正文。
   * 读薄稿 note.content 只含真正的压缩正文；补遗文字从这里取。
   * 同一形状也随 `report.auditSupplement` 返回（缓存命中与落库路径可带回）。
   * 无补遗时为 undefined。
   */
  auditSupplement?: AuditSupplement
}

/**
 * 审计补遗的独立返回字段（B1.8）。数据形状（供 compose 端对接）：
 * - text：与此前内联进正文的段落逐字一致（`此外，回查原文时还有几点值得补充：…。`），
 *   compose/format 端如需保留旧展示效果，直接把它作为独立段落追加在读薄稿正文之后；
 * - points：结构化的补遗条目（去重、最多 12 条，与 report.fidelityMissing 同源），
 *   希望重新组织措辞时用它而不是 text。
 * Wave B 起 `shared/schemas.ts` 的 noteReportSchema 与 `electron/db-notes.ts` 的
 * parseNoteReport 已声明该字段，经 DB 往返（notesArtifact 恢复 / 报告读回）不再被剥掉。
 */
export interface AuditSupplement {
  text: string
  points: Array<{ section: string; point: string }>
}

/** 从压缩稿回退构造基础笔记卡片。 */
export function fallbackCards(compressed: string): Card[] {
  const blocks = compressed.split(/\n(?=## )/)
  const cards: Card[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const heading = lines[0]?.replace(/^##\s*/, '').trim() ?? ''
    const body = lines.slice(1).join(' ').trim()
    const first = (body.split(/(?<=[。！？!?])/)[0] ?? body).trim()
    const point = cleanPoint(first)
    if (!point) continue
    cards.push({
      point: point.slice(0, 120),
      role: '',
      evidence: '',
      evidenceVerified: false,
      section: heading,
      concepts: [],
      importance: 3,
      divergences: [],
    })
    if (cards.length >= 5) break
  }
  return cards
}

/** 规范化审计。 */
export function normalizeAudit(raw: unknown): AuditMissing[] {
  // 既接受完整响应对象（{"missing":[...]}），也接受裸数组：
  // extract 路径传的是 object?.missing 数组，旧实现里 isRecord(数组)=false，
  // 任务二找回的缺失项永远被丢掉（静默归零的又一处）。
  const obj = isRecord(raw) ? raw : {}
  const list = Array.isArray(raw)
    ? raw
    : listOfValues(pickField(obj, ['missing', 'gaps', '遗漏', '补遗']))
  return list
    .map((item): AuditMissing | null => {
      if (typeof item === 'string') {
        const point = stripBullet(item)
        return point ? { section: '', point } : null
      }
      if (!isRecord(item)) return null
      const point = textOfValue(pickField(item, ['point', 'claim', 'content', 'text', '观点']))
      if (!point) return null
      return {
        section: textOfValue(pickField(item, ['section', 'chapter', '小节'])),
        point,
      }
    })
    .filter((item): item is AuditMissing => Boolean(item))
}
