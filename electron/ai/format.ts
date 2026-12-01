import * as cheerio from 'cheerio'
import path from 'node:path'

import type { ReaderStyle, RemovedPart } from '../../shared/types.js'
import { cleanFormatHtml, htmlToText, normalizeForMatch, restoreDataImages, sanitizeChapterHtml, extractDataImages } from '../html.js'
import { normalizeReaderStyle } from '../reader-style.js'
import { stripReferenceSectionsFromHtml } from '../references.js'
import { createLanguageModel, isMissingApiKey, nonThinkingProviderOptions } from './provider.js'
import type { ModelConfig } from './provider.js'
import { tracedGenerateText } from './trace.js'
import { FORMAT_SEGMENT_DIR, hashSegmentCacheKey, readSegmentCache, writeSegmentCache } from './notes-cache.js'

const MAX_CHAPTER_TEXT_CHARS = 160_000
const MAX_CONTEXT_CHARS = 4_000
const SEGMENT_CHARS = 14_000
const SEGMENT_CONCURRENCY = 2
const FORMAT_TIMEOUT_MS = 180_000

/**
 * 排版 prompt 的版本号：进入段级缓存 key，也写进 trace meta。
 * 规则一变（例如 v4 增补表格/公式/脚注保留规则），旧段缓存自然整体失效，
 * 不需要额外做逐条比对；TTL 与读薄链路共用 `NOTES_CACHE_TTL_MS`（14 天）。
 */
export const FORMAT_PROMPT_VERSION = 'format-v4'

export interface FormatArgs {
  chapterTitle: string
  html: string
  originalText: string
  currentHtml: string | null
  currentRemoved: RemovedPart[]
  instruction?: string
  style: ReaderStyle
  skipReferences?: boolean
  config: ModelConfig
  signal?: AbortSignal
  /** 段级缓存根目录（一般传 `<userData>/notes-cache`）。不传时在主进程里自动回退到该目录。 */
  cacheDir?: string
  /** 显式绕过段级缓存（强制全部段重新付费排版）。 */
  noCache?: boolean
}

export interface FormatOutput {
  html: string
  removed: RemovedPart[]
  style: ReaderStyle
  note: string
  /** 完整性校验未通过、已回退原文的段下标（段级拒绝，不拖累其它段）。 */
  rejectedSegments?: number[]
  /** 直接复用段级缓存、没有再次调用模型的段数。 */
  cachedSegments?: number
  /** 调用失败（超时/JSON 不合法等）而回退原文的段数。 */
  failedSegments?: number
}

interface FormatPayload {
  html: string
  removed: Array<{ reason: string; text: string }>
  style?: Partial<ReaderStyle>
  note: string
}

interface SegmentOutcome extends FormatOutput {
  /** 完整性校验问题；空数组 = 通过。拒绝粒度是段：坏段回退原文，好段保留。 */
  issues: string[]
}

/** 段级缓存条目：存模型返回的原始 payload（未还原图片占位、未二次清洗），读取时用当前规则重新 finalize。 */
interface FormatSegmentCachePayload {
  html: string
  removed: Array<{ reason: string; text: string }>
  style?: Partial<ReaderStyle>
  note: string
}

let resolvedMainCacheDir: string | null | undefined
/**
 * 排版入口在 Electron 主进程里运行时，ipc 侧尚未（本波不动 ipc.ts）传 cacheDir，
 * 这里惰性回退到与读薄一致的 `<userData>/notes-cache`，让段级缓存即刻生效；
 * 在纯 node（测试/e2e 脚本）里 import 'electron' 拿不到 app，静默降级为无缓存。
 */
async function resolveFormatCacheDir(args: FormatArgs): Promise<string | null> {
  if (args.noCache) return null
  if (args.cacheDir) return args.cacheDir
  if (resolvedMainCacheDir !== undefined) return resolvedMainCacheDir
  try {
    const electron = (await import('electron')) as unknown as {
      app?: { getPath?: (name: string) => string }
    }
    const userData = electron?.app?.getPath?.('userData')
    resolvedMainCacheDir = userData ? path.join(userData, 'notes-cache') : null
  } catch {
    resolvedMainCacheDir = null
  }
  return resolvedMainCacheDir
}

/** 段缓存 key：章 + 段文本哈希 + provider/baseUrl/model + promptVersion + 本次指令。 */
export function formatSegmentCacheKey(
  parts: Pick<FormatArgs, 'chapterTitle' | 'instruction'> & { config: ModelConfig },
  segmentText: string,
): string {
  return hashSegmentCacheKey([
    FORMAT_PROMPT_VERSION,
    parts.config.provider,
    parts.config.baseUrl ?? '',
    parts.config.model,
    parts.chapterTitle,
    parts.instruction?.trim() ?? '',
    segmentText.replace(/\r\n/g, '\n').trim(),
  ])
}

/** 把模型 payload 走完净化-还原-校验，得到可采信的段结果。缓存命中与新结果共用同一条 finalize 路径。 */
function finalizeSegmentPayload(
  payload: FormatSegmentCachePayload,
  args: FormatArgs,
  segmentOriginalText: string,
  images: Map<string, string>,
): SegmentOutcome | null {
  const sanitized = sanitizeChapterHtml(payload.html)
  if (!sanitized.trim()) return null
  const withImages = cleanFormatHtml(restoreDataImages(sanitized, images))
  const removed = verifyRemovals(payload.removed, args.originalText)
  const issues = integrityIssues(segmentOriginalText, withImages, removed, payload.removed.map((item) => item.text))
  return {
    html: withImages,
    removed,
    style: normalizeReaderStyle({ ...args.style, ...(payload.style ?? {}) }),
    note: payload.note.trim() || '已整理这一章。',
    issues,
  }
}

export async function formatChapter(args: FormatArgs): Promise<FormatOutput> {
  if (args.config.provider === 'demo') {
    throw new Error('演示模式不支持 AI 排版，请先在设置里配置真实模型。')
  }
  if (isMissingApiKey(args.config)) {
    throw new Error('还没有配置 API Key，无法使用 AI 排版。')
  }
  if (!args.html) throw new Error('这一章没有可排版的正文。')

  const referenceStrip = args.skipReferences
    ? stripReferenceSectionsFromHtml(args.html)
    : { html: args.html, removed: [] as Array<{ text: string; reason: string }> }
  const cleanedHtml = cleanFormatHtml(referenceStrip.html)
  const prepared = extractDataImages(cleanedHtml)
  const cleanedText = htmlToText(prepared.html)
  if (args.skipReferences && !cleanedText.trim()) {
    throw new Error('这一章除了参考文献/注释/索引，没有可排版的正文。')
  }
  // 分段依据是正文长度，不是 HTML 标签长度；含大量标记的章节不应被误判为超长。
  const limitText = args.skipReferences ? cleanedText : htmlToText(prepared.html)
  if (limitText.length > MAX_CHAPTER_TEXT_CHARS) {
    throw new Error('这一章正文超过 16 万字，暂时无法整体排版。可以先在「整理」里拆分章节，或换一章再试。')
  }
  const effectiveArgs: FormatArgs = args.skipReferences
    ? { ...args, originalText: cleanedText, currentHtml: null, currentRemoved: [] }
    : { ...args, originalText: cleanedText }
  const segments = splitFormatHtml(prepared.html, SEGMENT_CHARS)
  const model = createLanguageModel(args.config)
  const cacheDir = await resolveFormatCacheDir(args)

  const outputs = await runPool(segments.length, SEGMENT_CONCURRENCY, async (index) => {
    const segment = segments[index]!
    const segmentText = htmlToText(segment)
    const cacheKey = cacheDir ? formatSegmentCacheKey(args, segmentText) : null
    if (cacheDir && cacheKey) {
      // 段级缓存命中：跳过付费调用。用「当前」完整性规则重新采信——规则收紧后
      // 旧的坏结果不会因命中缓存而复活，而是当未命中重排（并覆盖旧条目）。
      const hit = await readSegmentCache(cacheDir, FORMAT_SEGMENT_DIR, cacheKey)
      if (hit) {
        const outcome = finalizeSegmentPayload(
          hit.payload as FormatSegmentCachePayload,
          effectiveArgs,
          segmentText,
          prepared.images,
        )
        if (outcome && outcome.issues.length === 0) return { ...outcome, cached: true }
      }
    }
    try {
      const payload = await requestSegmentPayload(model, effectiveArgs, segment, segments.length === 1)
      const outcome = payload ? finalizeSegmentPayload(payload, effectiveArgs, segmentText, prepared.images) : null
      if (!outcome) {
        if (segments.length === 1) throw new Error('AI 返回了空内容，已保留原文。')
        console.warn('[format] 段落排版失败，保留原文', `段 ${index + 1} 净化后为空`)
        return null
      }
      if (outcome.issues.length === 0 && cacheDir && cacheKey) {
        // 只缓存通过完整性校验的段；被拒绝的段下次仍会重排（自修复）。
        await writeSegmentCache(cacheDir, FORMAT_SEGMENT_DIR, cacheKey, payload).catch(() => undefined)
      }
      return { ...outcome, cached: false }
    } catch (error) {
      // 用户取消不是「段落排版失败」：直接上抛，别继续排剩下的段，也别把取消记成失败日志。
      if (args.signal?.aborted) throw error
      // 单段超时或结构不合法时保留原文，其他段仍可完成。
      if (segments.length === 1) throw error
      console.warn('[format] 段落排版失败，保留原文', error instanceof Error ? error.message : error)
      return null
    }
  })

  const used: Array<{ html: string; removed: RemovedPart[]; style: ReaderStyle; note: string }> = []
  const rejected: number[] = []
  const cachedIndexes: number[] = []
  const html = outputs
    .map((item, index) => {
      const segment = segments[index] ?? ''
      if (item && item.issues.length > 0) {
        // 单段章节没有「保住好段」可言，直接沿用整章错误信息，保持旧的报错语义。
        if (segments.length === 1) throw new Error(item.issues[0])
        rejected.push(index)
        console.warn(`[format] 段 ${index + 1} 未通过完整性校验，保留原文`, item.issues[0])
        return restoreDataImages(segment, prepared.images)
      }
      if (!item) {
        if (segments.length === 1) throw new Error('AI 排版没有返回可用结果，请稍后重试。')
        return restoreDataImages(segment, prepared.images)
      }
      if (item.cached) cachedIndexes.push(index)
      used.push(item)
      return item.html
    })
    .join('\n')
  if (used.length === 0) {
    // 全段被完整性校验拒绝时，带着第一段的拒绝原因出来，而不是笼统的「没有可用结果」。
    const firstIssue = outputs.flatMap((item) => item?.issues ?? [])[0]
    throw new Error(firstIssue ?? 'AI 排版没有返回可用结果，请稍后重试。')
  }
  const referenceRemoved: RemovedPart[] = referenceStrip.removed
    .slice(0, 20)
    .map((item) => ({ reason: item.reason, text: item.text, verified: true }))
  const removed = [...referenceRemoved, ...used.flatMap((item) => item.removed)]
  const style = used.find((item) => item.style)?.style ?? args.style
  const failed = outputs.filter((item) => item === null).length
  const baseNote = used.map((item) => item.note).filter(Boolean).join(' ').slice(0, 600) || '已整理这一章。'
  const referenceNote =
    referenceRemoved.length > 0 ? `已忽略 ${referenceRemoved.length} 处参考文献/注释/索引。` : ''
  const statusNotes: string[] = []
  if (failed > 0) statusNotes.push(`有 ${failed} 段没有完成，已保留原文`)
  if (rejected.length > 0) statusNotes.push(`有 ${rejected.length} 段未通过完整性校验，已保留原文`)
  if (cachedIndexes.length > 0) statusNotes.push(`有 ${cachedIndexes.length} 段复用缓存结果`)
  const statusNote = statusNotes.length > 0 ? `${baseNote} ${statusNotes.join('，')}。` : baseNote
  const note = [statusNote, referenceNote].filter(Boolean).join(' ')

  return {
    html,
    removed,
    style: normalizeReaderStyle({ ...args.style, ...style }),
    note,
    rejectedSegments: rejected.length > 0 ? rejected : undefined,
    cachedSegments: cachedIndexes.length > 0 ? cachedIndexes.length : undefined,
    failedSegments: failed > 0 ? failed : undefined,
  }
}

function formatSignal(parent?: AbortSignal, timeoutMs: number = FORMAT_TIMEOUT_MS): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1_000, Math.floor(timeoutMs)))
  const anySignal = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any
  return parent && anySignal ? anySignal([parent, timeout]) : timeout
}

async function requestSegmentPayload(
  model: ReturnType<typeof createLanguageModel>,
  args: FormatArgs,
  preparedHtml: string,
  includeContext: boolean,
): Promise<FormatSegmentCachePayload | null> {
  const prompt = buildPrompt(args, preparedHtml, includeContext)
  // 输出基本等于输入 HTML，按段落长度给一个宽松上限，避免异常长输出。
  const maxOutputTokens = Math.min(48_000, Math.max(6_000, Math.ceil(preparedHtml.length * 1.3)))
  // FORMAT_TIMEOUT_MS 是「这一段排版」的总预算，两次调用（首次 + JSON 解析重试）共用，
  // 否则实际耗时可以是它的两倍并且叠加 provider 重试。
  const deadline = Date.now() + FORMAT_TIMEOUT_MS
  const remaining = (): number => Math.max(1_000, deadline - Date.now())
  const meta = {
    step: 'format-chapter',
    provider: args.config.provider,
    model: args.config.model,
    promptVersion: FORMAT_PROMPT_VERSION,
    timeoutMs: FORMAT_TIMEOUT_MS,
  }
  // 不依赖 provider 的 structured output：DeepSeek 等 OpenAI-compatible 模型
  // 在 note/removed 长度等细节上经常超出 schema，直接从文本 JSON 归一化更稳定。
  const providerOptions = nonThinkingProviderOptions(args.config)
  const response = await tracedGenerateText(meta, {
    model,
    prompt,
    temperature: 0.15,
    maxOutputTokens,
    ...(providerOptions ? { providerOptions } : {}),
    maxRetries: 1,
    abortSignal: formatSignal(args.signal, remaining()),
  })
  let payload = parseFormatPayload(response.text)
  if (!payload) {
    const retry = await tracedGenerateText(
      { ...meta, step: 'format-chapter-retry' },
      {
        model,
        prompt: `${prompt}\n\n上一次输出没有通过 JSON 解析。请只输出一个合法 JSON 对象，html、removed、style、note 都必须符合要求，不要输出解释或 Markdown 代码块。`,
        temperature: 0.1,
        maxOutputTokens,
        ...(providerOptions ? { providerOptions } : {}),
        maxRetries: 1,
        abortSignal: formatSignal(args.signal, remaining()),
      },
    )
    payload = parseFormatPayload(retry.text)
  }
  if (!payload) throw new Error('AI 排版返回的 JSON 不完整，已保留原文。')
  return {
    html: payload.html,
    removed: payload.removed,
    style: payload.style,
    note: payload.note,
  }
}

function parseJsonObject(text: string): unknown | null {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const attempts = [trimmed]
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) attempts.push(trimmed.slice(start, end + 1))
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt) as unknown
    } catch {
      // 继续尝试去掉代码块后的 JSON。
    }
  }
  return null
}

function normalizeFormatPayload(value: unknown): FormatPayload | null {
  if (!value || typeof value !== 'object') return null
  const object = value as Record<string, unknown>
  const html = typeof object.html === 'string' ? object.html : ''
  if (!html.trim()) return null
  const removed = Array.isArray(object.removed)
    ? object.removed
        .map((item) => {
          if (typeof item === 'string') return { reason: '无关内容', text: item }
          if (!item || typeof item !== 'object') return null
          const row = item as Record<string, unknown>
          const text = typeof row.text === 'string' ? row.text : ''
          if (!text.trim()) return null
          return {
            reason: typeof row.reason === 'string' ? row.reason.slice(0, 80) : '无关内容',
            text: text.slice(0, 400),
          }
        })
        .filter((item): item is { reason: string; text: string } => Boolean(item))
        .slice(0, 50)
    : []
  const style =
    object.style && typeof object.style === 'object' && !Array.isArray(object.style)
      ? (object.style as Record<string, unknown>)
      : null
  const normalizedStyle: Partial<ReaderStyle> = {}
  if (style) {
    if (style.fontFamily === 'serif' || style.fontFamily === 'sans') normalizedStyle.fontFamily = style.fontFamily
    if (typeof style.fontSize === 'number') normalizedStyle.fontSize = Math.min(24, Math.max(14, style.fontSize))
    if (typeof style.lineHeight === 'number') normalizedStyle.lineHeight = Math.min(2.6, Math.max(1.4, style.lineHeight))
    if (typeof style.paragraphSpacing === 'number') {
      normalizedStyle.paragraphSpacing = Math.min(2, Math.max(0.2, style.paragraphSpacing))
    }
    if (typeof style.indent === 'boolean') normalizedStyle.indent = style.indent
  }
  const note = typeof object.note === 'string' ? object.note.slice(0, 300) : ''
  return { html, removed, style: Object.keys(normalizedStyle).length > 0 ? normalizedStyle : undefined, note }
}

export function parseFormatPayload(text: string): FormatPayload | null {
  return normalizeFormatPayload(parseJsonObject(text))
}

function splitFormatHtml(html: string, maxChars: number, depth = 0): string[] {
  const $ = cheerio.load(`<div id="__format_root">${html}</div>`)
  const root = $('#__format_root')
  const children = root.contents().toArray()
  if (children.length === 0) return [html]
  if (children.length === 1 && depth < 3) {
    const only = children[0]!
    const inner = $(only).html()
    if (inner && htmlToText(inner).length > maxChars) {
      return splitFormatHtml(inner, maxChars, depth + 1)
    }
  }
  const chunks: string[] = []
  let current: string[] = []
  let size = 0
  const flush = (): void => {
    if (current.length === 0) return
    chunks.push(current.join(''))
    current = []
    size = 0
  }
  for (const child of children) {
    const node = $.html(child)
    const length = htmlToText(node).length || node.length
    if (current.length > 0 && size + length > maxChars) flush()
    current.push(node)
    size += length
  }
  flush()
  return chunks.length > 0 ? chunks : [html]
}

async function runPool<T>(total: number, concurrency: number, worker: (index: number) => Promise<T>): Promise<T[]> {
  const results = new Array<T>(total)
  let next = 0
  const run = async (): Promise<void> => {
    while (true) {
      const index = next++
      if (index >= total) return
      results[index] = await worker(index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, run))
  return results
}

function buildPrompt(args: FormatArgs, preparedHtml: string, includeContext: boolean): string {
  const parts: string[] = [
    `你在为读书笔记应用整理一本书的正文排版。本章「${args.chapterTitle}」。`,
    `当前阅读样式（可调整）：${JSON.stringify(args.style)}`,
    '',
    '原文 HTML：',
    preparedHtml,
  ]

  if (includeContext && args.currentHtml) {
    const $ = cheerio.load(args.currentHtml)
    $('img').remove()
    const context = ($('body').html() ?? '').slice(0, MAX_CONTEXT_CHARS)
    if (context.trim()) {
      parts.push('', '当前已经排版过的版本（只作参考，可以在此基础上调整）：', context)
    }
  }

  if (includeContext && args.currentRemoved.length > 0) {
    parts.push('', `当前已经移除的内容：${JSON.stringify(args.currentRemoved.map((item) => item.text))}`)
  }

  if (args.instruction?.trim()) {
    parts.push('', `用户这次的指令：${args.instruction.trim()}`)
  }

  parts.push(
    '',
    '规则：',
    '1. 保留全部正文文字，不改写、不总结、不补充；只调整语义标签，并删除真正的无关内容。',
    '2. 用 h2/h3 表示标题，p 表示段落，blockquote 表示引用，ul/ol/li 表示列表；只有真正的代码、命令或配置才用 pre/code，说明文字、输出日志、旁注不要放进代码块。',
    '3. 删除广告、公众号/书单推广、页脚页码、水印、重复标题、乱码、空的图片占位、只含项目符号/装饰线/页码的段落，以及与正文无关的推荐。',
    '4. 每删除一处正文，必须在 removed 中给出逐字原文片段和原因；不要删除正文。',
    '5. 原文里的 <img data-img-id="n"> 是图片占位，保留时原样输出，不要改 id，也不要新增图片。小于 80px、只有图标/logo/装饰线/空白占位、或 alt 明确是装饰的图片要删除，并在 removed 中说明；真正的图表要保留。',
    '6. 图片和图注使用 <figure><img data-img-id="n" alt="…"><figcaption>图1-4 …</figcaption></figure>；需要居中的段落用 class="center" 或 class="caption"，不要输出 style 属性。没有图片的 figure、只有 Figure 编号没有内容的空图注要删除。',
    '7. PDF 导入常把项目符号 ¡、•、■、◆ 当成正文。属于列表的，转成 ul/li 并去掉符号；孤立符号、只有几个标点的段落直接删除。',
    '8. <aside class="image-understanding"> 和 <aside class="code-understanding"> 是已经生成的图片/代码说明，必须原样保留，不要删除或改写。',
    '9. 如果用户给了指令，按指令调整结构或 style，但不要为了满足指令删正文。',
    '10. 表格（table/thead/tbody/tr/td/th）保持原有行列结构与合并（colspan/rowspan），不要拆成纯文本段落；公式（math/MathML、sup/sub 上下标）原样保留，不要改写成近似文字；脚注/尾注标记（如 sup 编号）留在原位置，对应注释文字保留在脚注区或文末列表，不要合并进正文段落、也不要删除。',
    '11. 只返回一个 JSON 对象，字段为 html、removed、style、note。style 可选，字段：fontFamily(serif|sans)、fontSize(14-24)、lineHeight(1.4-2.6)、paragraphSpacing(0.2-2)、indent(boolean)。不要输出 Markdown 代码块或额外解释。',
  )

  return parts.join('\n')
}

/**
 * 判定「这段删除已经在清单里说明」所需的最短归一化长度。
 * 太低（原来 4）时模型只要塞几条「参考」「1998年」这类到处出现的短片段，
 * 就能让大量被悄悄删掉的段落通过完整性校验。
 */
const MIN_REMOVED_SNIPPET_CHARS = 12

function verifyRemovals(
  removed: Array<{ reason: string; text: string }>,
  originalText: string,
): RemovedPart[] {
  const original = normalizeForMatch(originalText)
  const seen = new Set<string>()
  const result: RemovedPart[] = []

  for (const item of removed) {
    const text = item.text.trim()
    if (!text) continue
    const normalized = normalizeForMatch(text)
    if (normalized.length < MIN_REMOVED_SNIPPET_CHARS || seen.has(normalized)) continue
    seen.add(normalized)
    result.push({
      reason: item.reason.trim() || '无关内容',
      text,
      verified: original.includes(normalized),
    })
  }

  return result
}

/** 允许的最大「缩水」：归一化后新文本 < expected×0.82 判定为删改过多。 */
const INTEGRITY_MIN_RETENTION_RATIO = 0.82
/** 允许的最大「膨胀」：新文本 > 原文×1.15+40 字判定为夹带原文之外的内容。 */
const INTEGRITY_MAX_GROWTH_RATIO = 1.15
const INTEGRITY_GROWTH_SLACK_CHARS = 40
/** ≥20 字（归一化后）算「长段落」，走逐段缺失检查；介于短段下限与 20 的走清单校验。 */
const INTEGRITY_PARAGRAPH_MIN_CHARS = 20
/** 短段进入清单校验的下限：过滤掉归一化后只剩标点/空白的行，避免噪声触发拒绝。 */
const INTEGRITY_SHORT_PARAGRAPH_MIN_CHARS = 3
/** 长段落缺失拒绝阈值：>3 段且 >10%（判定方向与旧实现一致，仅提为常量）。 */
const INTEGRITY_MISSING_MIN_COUNT = 3
const INTEGRITY_MISSING_MAX_RATIO = 0.1
/**
 * 短段缺失拒绝阈值：旧实现把 <20 字的段落完全跳过，模型可以无声删掉一串短段落。
 * 现在短段进入「清单校验」：未在 removed/declared 里说明即计为缺失，
 * 超过 3 段且占比 >25% 拒绝该段（比长段阈值宽松，压低误杀率；方向仍是拒绝）。
 */
const INTEGRITY_SHORT_MISSING_MIN_COUNT = 3
const INTEGRITY_SHORT_MISSING_MAX_RATIO = 0.25
/** 拒绝原因里最多列出的缺失短段 id 个数，避免超长消息。 */
const INTEGRITY_SHORT_MISSING_REPORT = 20

/**
 * 完整性校验（段级）：返回问题列表而不是抛异常，空数组 = 通过。
 * 调用方决定拒绝粒度——排版装配阶段按段拒绝并回退原文；单段章节仍表现为整章错误。
 *
 * `declaredSnippets` 是模型 removed 清单里「未经 verifyRemovals 过滤」的原始片段：
 * 短于 `MIN_REMOVED_SNIPPET_CHARS` 的删除说明会被清单过滤掉，
 * 但短段校验仍要认它们，否则合法删除短噪声会被误判成「悄悄删正文」。
 */
export function integrityIssues(
  originalText: string,
  newHtml: string,
  removed: RemovedPart[],
  declaredSnippets: string[] = [],
): string[] {
  const issues: string[] = []
  const original = normalizeForMatch(originalText)
  const updated = normalizeForMatch(htmlToText(newHtml))
  const verifiedRemoved = removed
    .filter((item) => item.verified)
    .map((item) => normalizeForMatch(item.text))

  const removedLength = verifiedRemoved.reduce((sum, text) => sum + text.length, 0)
  const expected = Math.max(0, original.length - Math.min(removedLength, original.length))

  if (updated.length < expected * INTEGRITY_MIN_RETENTION_RATIO) {
    issues.push('AI 删除或改写了过多正文，这次结果没有应用，原文保持不变。')
  }
  if (updated.length > original.length * INTEGRITY_MAX_GROWTH_RATIO + INTEGRITY_GROWTH_SLACK_CHARS) {
    issues.push('AI 增加了原文之外的内容，这次结果没有应用，原文保持不变。')
  }

  // 按任意换行切分：`htmlToText` 只在块级元素后 append 单个 `\n`，
  // 用 `\n{2,}` 会把整章切成一个巨型「段落」，段落级缺失检查就永远不会触发。
  const normalizedParagraphs = originalText.split(/\n+/).map((paragraph) => normalizeForMatch(paragraph))
  const coveredBy = (paragraph: string, snippets: string[]): boolean =>
    snippets.some((snippet) => paragraph.includes(snippet) || snippet.includes(paragraph))

  const longParagraphs = normalizedParagraphs.filter(
    (paragraph) => paragraph.length >= INTEGRITY_PARAGRAPH_MIN_CHARS,
  )
  const missingLong = longParagraphs.filter(
    (paragraph) => !updated.includes(paragraph) && !coveredBy(paragraph, verifiedRemoved),
  )
  if (
    longParagraphs.length > 0 &&
    missingLong.length > INTEGRITY_MISSING_MIN_COUNT &&
    missingLong.length / longParagraphs.length > INTEGRITY_MISSING_MAX_RATIO
  ) {
    issues.push('AI 漏掉了部分正文（或没有在移除清单里说明），这次结果没有应用。')
  }

  // 短段清单校验（补 <20 字段落的盲区）：短段没有足够字符做可靠的「仍在文中」匹配，
  // 但只要它既不在新文本、也没被清单（含未过滤的 declared 原始片段）说明，就计数并拒绝该段。
  const declared = declaredSnippets.map((snippet) => normalizeForMatch(snippet)).filter((snippet) => snippet.length > 0)
  const shortTotal = normalizedParagraphs.filter(
    (paragraph) =>
      paragraph.length >= INTEGRITY_SHORT_PARAGRAPH_MIN_CHARS && paragraph.length < INTEGRITY_PARAGRAPH_MIN_CHARS,
  ).length
  const shortIds: number[] = []
  if (shortTotal > 0) {
    let shortIndex = 0
    for (const paragraph of normalizedParagraphs) {
      if (
        paragraph.length < INTEGRITY_SHORT_PARAGRAPH_MIN_CHARS ||
        paragraph.length >= INTEGRITY_PARAGRAPH_MIN_CHARS
      ) {
        continue
      }
      shortIndex += 1
      const covered =
        updated.includes(paragraph) ||
        coveredBy(paragraph, verifiedRemoved) ||
        coveredBy(paragraph, declared)
      if (!covered) shortIds.push(shortIndex)
    }
    if (
      shortIds.length > INTEGRITY_SHORT_MISSING_MIN_COUNT &&
      shortIds.length / shortTotal > INTEGRITY_SHORT_MISSING_MAX_RATIO
    ) {
      issues.push(
        `AI 删除了未在移除清单里说明的短段落（共 ${shortIds.length} 处，段内短段序号：${shortIds
          .slice(0, INTEGRITY_SHORT_MISSING_REPORT)
          .join(', ')}），这次结果没有应用。`,
      )
    }
  }
  return issues
}
