import * as cheerio from 'cheerio'

import { escapeHtml } from '../../shared/escape-html.js'
import { htmlToText } from '../html.js'
import type { ModelConfig } from './provider.js'
import { createLanguageModel, isMissingApiKey, nonThinkingProviderOptions } from './provider.js'
import { tracedGenerateText } from './trace.js'
import { detectSourceLanguage } from './notes-prompts.js'

const MAX_CHUNK_CHARS = 6_000
const MAX_BATCH_CHARS = 5_000
const MAX_BATCH_BLOCKS = 24
const REQUEST_TIMEOUT_MS = 120_000
/** 逐段兜底里连续失败到这么多段就熔断，别把不可重试的错误放大成几十次请求。 */
const MAX_CONSECUTIVE_FALLBACK_FAILURES = 3
const MAX_BATCH_CONCURRENCY = 3
const BLOCK_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,td,th,dt,dd,caption'

export interface TranslateChapterArgs {
  bookTitle: string
  chapterTitle: string
  html: string
  text: string
  config: ModelConfig
  signal: AbortSignal
  onProgress?: (done: number, total: number) => void
}

export interface TranslationResult {
  html: string
  text: string
  /**
   * 回退成原文的翻译单元数。单段失败时本章仍然落库（不能让整本书卡在一句话上），
   * 但没有这个计数，`book-translate.ts` 就只知道「本章非空」，那几段外语于是永久沉默。
   */
  failedUnits: number
  /** 本次参与翻译的单元总数，配合 `failedUnits` 判断「1/40 段没译」还是「40/40 段没译」。 */
  totalUnits: number
}

interface BlockText {
  element: unknown
  text: string
  /** 原样回填的片段（行内代码、图片、代码块），用 `⟦Cn⟧` 占位。 */
  preserved: string[]
  /** 行内强调/链接的开合标签，用 `⟦On⟧文字⟦Xn⟧` 包住可译文字。 */
  marks: InlineMark[]
}

interface InlineMark {
  open: string
  close: string
}

/** 不可翻译的整块元素：插图、内嵌图形、代码块。 */
const PRESERVED_BLOCK_SELECTOR = 'img, svg, pre'
/** 可以「留壳译心」的行内元素：标签和属性原样保留，里面的文字交给模型翻译。 */
const INLINE_MARK_SELECTOR = 'em, strong, a'

/** 拆分长段落。 */
function splitLongParagraph(paragraph: string): string[] {
  if (paragraph.length <= MAX_CHUNK_CHARS) return [paragraph]
  const parts: string[] = []
  let rest = paragraph
  while (rest.length > MAX_CHUNK_CHARS) {
    const window = rest.slice(0, MAX_CHUNK_CHARS)
    const sentenceEnd = Math.max(
      window.lastIndexOf('. '),
      window.lastIndexOf('! '),
      window.lastIndexOf('? '),
      window.lastIndexOf('。'),
      window.lastIndexOf('！'),
      window.lastIndexOf('？'),
    )
    const cut = sentenceEnd > MAX_CHUNK_CHARS * 0.45 ? sentenceEnd + 1 : MAX_CHUNK_CHARS
    parts.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) parts.push(rest)
  return parts
}

/** 纯文本回退用：按段落切块，避免单次请求过大。 */
export function splitTranslationChunks(text: string): string[] {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
  const chunks: string[] = []
  let current: string[] = []
  let size = 0
  /** 将当前段落收尾为一个翻译分块。 */
  const flush = (): void => {
    if (current.length === 0) return
    chunks.push(current.join('\n\n'))
    current = []
    size = 0
  }
  for (const paragraph of paragraphs) {
    for (const part of splitLongParagraph(paragraph)) {
      if (current.length > 0 && size + part.length > MAX_CHUNK_CHARS) flush()
      current.push(part)
      size += part.length
    }
  }
  flush()
  return chunks
}

/** 占位符总清理：模型吞掉一半、或自己编一个 `⟦C9⟧` 时，不该让内部标记出现在译文里。 */
const PLACEHOLDER_TOKEN = /⟦\s*[COX]\s*\d+\s*⟧/g

/** 模型偶尔会把占位符写成带空格的 `⟦ C0 ⟧`：回填时一并容忍，否则图片会连壳一起丢。 */
function placeholderPattern(kind: 'C' | 'O' | 'X', index: number): RegExp {
  return new RegExp(`⟦\\s*${kind}\\s*${index}\\s*⟧`, 'g')
}

/** 渲染块文本。 */
function renderBlockText(text: string, preserved: string[], marks: InlineMark[]): string {
  let html = escapeHtml(text)
  preserved.forEach((fragment, index) => {
    html = html.replace(placeholderPattern('C', index), () => fragment)
  })
  marks.forEach((mark, index) => {
    const open = placeholderPattern('O', index)
    const close = placeholderPattern('X', index)
    const opens = (html.match(open) ?? []).length
    const closes = (html.match(close) ?? []).length
    if (opens > 0 && opens === closes) {
      html = html.replace(open, () => mark.open).replace(close, () => mark.close)
      return
    }
    // 模型把开合标记吞掉一个：宁可丢掉 `<em>` 外壳，也不要留一个没闭合的标签，
    // 未闭合的标签会把后续整段结构带坏（`<a>` 尤其危险）。
    html = html.replace(open, '').replace(close, '')
  })
  return html.replace(PLACEHOLDER_TOKEN, '')
}

/** 用元素自己的标签和属性重建开标签（属性值重新转义，避免原样拼回时破坏结构）。 */
function openTagOf(element: unknown): string | null {
  const node = element as { tagName?: string; attribs?: Record<string, string> }
  const tag = typeof node.tagName === 'string' ? node.tagName.toLowerCase() : ''
  if (!tag) return null
  const attrs = Object.entries(node.attribs ?? {})
    .map(([name, value]) => ` ${name}="${escapeHtml(String(value ?? ''))}"`)
    .join('')
  return `<${tag}${attrs}>`
}

/** 收集块。 */
function collectBlocks(html: string) {
  const $ = cheerio.load(`<div id="__translate_root">${html}</div>`)
  const root = $('#__translate_root')
  const blocks: BlockText[] = []
  root.find(BLOCK_SELECTOR).each((_, element) => {
    const node = $(element)
    // 只处理叶子块，避免 li > p、td > p 重复翻译。
    if (node.find(BLOCK_SELECTOR).length > 0) return
    const preserved: string[] = []
    const marks: InlineMark[] = []
    const clone = node.clone()
    // 旧实现在这里直接 `return`：段落里只要有一张图或一个代码块，整块就跳过翻译。
    // 结果是插图密集的章节「翻译完成」却整章是原文。改成抽成占位符，正文照常翻译再回填。
    clone.find(PRESERVED_BLOCK_SELECTOR).each((_index, inner) => {
      const target = $(inner)
      preserved.push(target.prop('outerHTML') ?? '')
      target.replaceWith(`⟦C${preserved.length - 1}⟧`)
    })
    clone.find('code').each((_index, inner) => {
      const target = $(inner)
      preserved.push(`<code>${escapeHtml(target.text())}</code>`)
      target.replaceWith(`⟦C${preserved.length - 1}⟧`)
    })
    // 反向遍历让最里层先变成占位符：`<a href="x"><em>y</em></a>` 于是记成
    // `⟦O1⟧⟦O0⟧y⟦X0⟧⟦X1⟧`，两层标签都还在。正向遍历会先把外层连同内容一起换成占位符。
    const inlines = clone.find(INLINE_MARK_SELECTOR).get().reverse()
    for (const inner of inlines) {
      const target = $(inner)
      if (!target.parent().length) continue // 已被祖先的替换挤出文档树。
      const open = openTagOf(inner)
      if (!open) continue
      const tag = open.slice(1, open.search(/[\s>]/))
      const innerText = target.text().trim()
      if (!innerText) {
        // 图片链接一类没有可译文字的壳：整块原样保留。
        preserved.push(`${open}${target.html() ?? ''}</${tag}>`)
        target.replaceWith(`⟦C${preserved.length - 1}⟧`)
        continue
      }
      marks.push({ open, close: `</${tag}>` })
      target.replaceWith(`⟦O${marks.length - 1}⟧${innerText}⟦X${marks.length - 1}⟧`)
    }
    const text = clone.text().replace(/\s+/g, ' ').trim()
    if (text.length < 2) return
    // 剥掉占位符后没有真正可译的文字（整块就一张图）：不送模型，原文结构留在页上。
    if (!text.replace(PLACEHOLDER_TOKEN, '').trim()) return
    blocks.push({ element, text, preserved, marks })
  })
  return { $, root, blocks }
}

/** 解析JSON数组。 */
function parseJsonArray(text: string): string[] | null {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const attempts = [trimmed]
  const start = trimmed.indexOf('[')
  const end = trimmed.lastIndexOf(']')
  if (start >= 0 && end > start) attempts.push(trimmed.slice(start, end + 1))
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt) as unknown
      if (!Array.isArray(parsed)) continue
      if (!parsed.every((item) => typeof item === 'string')) continue
      return parsed
    } catch {
      // 继续尝试去掉代码块后的 JSON 数组。
    }
  }
  return null
}

interface TranslateUnit {
  blockIndex: number
  text: string
}

/**
 * 把块摊平成「翻译单元」：超过 MAX_CHUNK_CHARS 的单块先按句读切开。
 * 否则一个 5 万字的长 `<p>` 会整块塞进一次请求，被 maxOutputTokens 截断 → JSON 解析失败
 * → 逐段兜底也失败 → 该段落静默保留原文，用户看到「翻译完成」却没译。
 */
function buildUnits(blocks: BlockText[]): TranslateUnit[] {
  const units: TranslateUnit[] = []
  blocks.forEach((block, blockIndex) => {
    for (const part of splitLongParagraph(block.text)) units.push({ blockIndex, text: part })
  })
  return units
}

/** 按字符上限将翻译单元分组。 */
function batchUnits(units: TranslateUnit[]): number[][] {
  const batches: number[][] = []
  let current: number[] = []
  let size = 0
  /** 将当前单元收尾为一个翻译批次。 */
  const flush = (): void => {
    if (current.length === 0) return
    batches.push(current)
    current = []
    size = 0
  }
  units.forEach((unit, index) => {
    if (
      current.length > 0 &&
      (current.length >= MAX_BATCH_BLOCKS || size + unit.text.length > MAX_BATCH_CHARS)
    ) {
      flush()
    }
    current.push(index)
    size += unit.text.length
  })
  flush()
  return batches
}

/** 拼回被切开的块：中文直接相接，拉丁字母/数字之间补一个空格，避免粘成 `wordanother`。 */
function joinParts(parts: string[]): string {
  let result = ''
  for (const part of parts) {
    if (!result) {
      result = part
      continue
    }
    const needsSpace = /[A-Za-z0-9]$/.test(result) && /^[A-Za-z0-9]/.test(part)
    result += needsSpace ? ` ${part}` : part
  }
  return result
}

/**
 * 章节内跨批次共享的术语表（v0.3 Wave B「批间术语表」）：
 * 首批翻译完成后抽 ~20 条「原文→译文」映射，随后续批次 prompt 附带，
 * 让同一专名在第 1 批和第 8 批里得到同一个译名。只存在于本次章节任务的
 * 内存里（批级循环内传递），不落库；抽取失败返回空表，翻译路径行为与旧版一致。
 */
export type GlossaryPairs = Array<[string, string]>

const MAX_GLOSSARY_TERMS = 20

/** 从首批「原文/译文」对照里抽术语映射；任何失败都归一成空表，不影响翻译。 */
async function extractGlossary(
  model: ReturnType<typeof createLanguageModel>,
  args: TranslateChapterArgs,
  sources: string[],
  targets: string[],
): Promise<GlossaryPairs> {
  const pairs = sources
    .map((source, index) => ({ source, target: targets[index] ?? '' }))
    .filter((item) => item.source.trim() && item.target.trim())
    .slice(0, 8)
  if (pairs.length === 0) return []
  const prompt = [
    `下面是《${args.bookTitle}》章节「${args.chapterTitle}」首批原文与译文的对照。`,
    '请从中抽取最多 20 条需要全书统一译名的专有名词与术语（人名、地名、机构、书名、概念术语）。',
    '要求：',
    '1. 每条是 [原文, 译文] 两个字符串；译文必须照抄下面译文里已用的形式，不要另起炉灶。',
    '2. 忽略 ⟦C0⟧、⟦O0⟧、⟦X0⟧ 这类占位符，不要把占位符或它们的残片写进任何一条。',
    '3. 普通词、能按字面自由翻译的词不要收；没有值得统一的术语就返回空数组。',
    '4. 只输出 JSON 数组，形如 [["Marlinspike","马林斯派克"]]，不要代码块或解释。',
    '',
    JSON.stringify(pairs),
  ].join('\n')
  try {
    const response = await tracedGenerateText(
      {
        step: 'chapter-translate-glossary',
        provider: args.config.provider,
        model: args.config.model,
        promptVersion: 'translate-html-v2',
        timeoutMs: REQUEST_TIMEOUT_MS,
      },
      {
        model,
        prompt,
        temperature: 0.1,
        maxOutputTokens: 1_200,
        ...(nonThinkingProviderOptions(args.config) ? { providerOptions: nonThinkingProviderOptions(args.config) } : {}),
        maxRetries: 0,
        abortSignal: args.signal,
      },
    )
    const parsed = parseGlossaryPairs(response.text)
    return parsed.slice(0, MAX_GLOSSARY_TERMS)
  } catch (error) {
    // 术语表是锦上添花：抽取失败绝不把整章翻译带崩，后续批次退回无术语表行为。
    if (args.signal.aborted) throw new Error('翻译已取消')
    return []
  }
}

/** 解析 `[["src","dst"],…]`；也容忍 `[{"source":…,"target":…}]` 的键值形态。 */
export function parseGlossaryPairs(text: string): GlossaryPairs {
  const parsed = parseJsonLoose(text)
  if (!Array.isArray(parsed)) return []
  const pairs: GlossaryPairs = []
  const seen = new Set<string>()
  for (const item of parsed) {
    let source = ''
    let target = ''
    if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') {
      source = item[0]
      target = item[1]
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>
      /** 从对象中按候选键依次取出字符串值。 */
      const pick = (...keys: string[]): string => {
        for (const key of keys) if (typeof record[key] === 'string') return (record[key] as string).trim()
        return ''
      }
      source = pick('source', 'term', 'src', '原文')
      target = pick('target', 'translation', 'dst', '译文')
    }
    source = source.trim()
    target = target.trim()
    // 模型把占位符吞出来或写出空映射时直接丢弃，绝不让内部标记回流进后续批次 prompt。
    if (!source || !target || source === target) continue
    if (PLACEHOLDER_TOKEN.test(source) || PLACEHOLDER_TOKEN.test(target)) continue
    if (seen.has(source.toLowerCase())) continue
    seen.add(source.toLowerCase())
    pairs.push([source.slice(0, 60), target.slice(0, 60)])
  }
  return pairs
}

/** 宽松 JSON：剥代码块围栏后取最外层数组。 */
function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const start = trimmed.indexOf('[')
  const end = trimmed.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(trimmed.slice(start, end + 1)) as unknown
  } catch {
    return null
  }
}

/** 构造术语表提示词片段。 */
function glossaryBlock(glossary: GlossaryPairs): string {
  if (glossary.length === 0) return ''
  const lines = glossary.map(([source, target]) => `${source}→${target}`).join('；')
  return `已确定的术语对照（后续批次必须沿用右列译名，不要另译）：${lines}。`
}

/** 批量请求模型翻译文本列表。 */
async function translateTexts(
  model: ReturnType<typeof createLanguageModel>,
  args: TranslateChapterArgs,
  texts: string[],
  glossary: GlossaryPairs = [],
): Promise<string[]> {
  if (texts.length === 0) return []
  const totalChars = texts.reduce((sum, text) => sum + text.length, 0)
  const glossaryRules = glossaryBlock(glossary)
  const prompt = [
    `你在翻译《${args.bookTitle}》的章节「${args.chapterTitle}」。`,
    '下面是一个 JSON 字符串数组。每个元素是一段正文、标题或表格单元格。',
    '请把每个元素完整翻译成简体中文，并保持数组顺序和数量完全一致。',
    '要求：',
    '1. 逐元素翻译，不要合并、拆分、总结或增删内容。',
    '2. 保留段落内的 ⟦C0⟧、⟦O0⟧、⟦X0⟧ 这类占位符：成对原样输出，不要翻译、删除、改写或移动它们的位置。',
    '3. 专有名词首次出现时可以写成「中文（原文）」。',
    '4. 只输出 JSON 数组，不要代码块或解释。',
    ...(glossaryRules ? [glossaryRules] : []),
    '',
    JSON.stringify(texts),
  ].join('\n')

  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt++) {
    if (args.signal.aborted) throw new Error('翻译已取消')
    const response = await tracedGenerateText(
      {
        step: 'chapter-translate',
        provider: args.config.provider,
        model: args.config.model,
        promptVersion: 'translate-html-v2',
        timeoutMs: REQUEST_TIMEOUT_MS,
      },
      {
        model,
        prompt:
          attempt === 0
            ? prompt
            : `${prompt}\n\n上一次没有返回合法的 JSON 数组。请严格返回 ${texts.length} 个字符串组成的 JSON 数组。`,
        temperature: 0.15,
        maxOutputTokens: Math.min(16_000, Math.max(2_000, Math.ceil(totalChars * 1.3))),
        ...(nonThinkingProviderOptions(args.config)
          ? { providerOptions: nonThinkingProviderOptions(args.config) }
          : {}),
        maxRetries: 1,
        abortSignal: args.signal,
      },
    )
    const parsed = parseJsonArray(response.text)
    if (parsed && parsed.length === texts.length) {
      // 空元素会把原文块清空并落库，用户拿不回原文；不合格就当本次尝试失败，走重试或逐段兜底。
      if (parsed.every((item) => item.trim().length > 0)) return parsed
      lastError = new Error('翻译返回的数组里有空元素')
      continue
    }
    lastError = new Error(
      parsed
        ? `翻译返回的 JSON 数组长度不一致（期望 ${texts.length}，实际 ${parsed.length}）`
        : '翻译没有返回合法的 JSON 数组',
    )
  }
  throw lastError instanceof Error ? lastError : new Error('翻译没有返回可用结果')
}

/**
 * 不可重试的失败：鉴权、权限、额度用尽，以及用户主动取消。
 * 这类错误在「逐段兜底」里重试没有意义——每一段都会以同样方式失败，
 * 一本小说上万段就是上万次注定失败的付费请求。识别出来后直接中断整章。
 */
function isFatalAiError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return true
  const raw = error instanceof Error ? error.message : String(error ?? '')
  return /401|403|invalid api key|invalid_api_key|unauthorized|authentication|permission|insufficient[_ ]?quota|quota exceeded|billing/i.test(
    raw,
  )
}

/** 把 provider/SDK 的英文技术错误收敛成用户能读的一句话（原文过长时截断保留线索）。 */
function userFacingReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '未知错误')
  if (/\b(?:401|403)\b|invalid api key|unauthorized|authentication/i.test(raw)) {
    return '模型服务鉴权失败，请检查 API Key 是否正确。'
  }
  if (/\b429\b|rate limit|quota/i.test(raw)) return '模型服务限流或额度不足，请稍后重试。'
  if (/timeout|timed out|超时|aborted due to timeout/i.test(raw)) {
    return '模型服务请求超时，请稍后重试。'
  }
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|Failed to parse URL|network/i.test(raw)) {
    return '无法连接模型服务，请检查网络与服务地址。'
  }
  return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw
}

/** 将纯文本分块并请求模型翻译，保留段落结构。 */
async function translatePlainText(
  model: ReturnType<typeof createLanguageModel>,
  args: TranslateChapterArgs,
): Promise<TranslationResult> {
  const chunks = splitTranslationChunks(args.text.slice(0, 240_000))
  const translated: string[] = []
  let failed = 0
  let consecutiveFailures = 0
  let lastError: unknown = null
  // 与 HTML 路径同口径：多块纯文本翻译也做批间术语表（首批翻完抽一次，随后续块附带）。
  let glossary: GlossaryPairs = []
  for (let index = 0; index < chunks.length; index++) {
    if (args.signal.aborted) throw new Error('翻译已取消')
    const chunk = chunks[index]!
    try {
      const [text] = await translateTexts(model, args, [chunk], glossary)
      // 模型返回空元素时也会退回原文：这一块同样算失败，否则章节「完成」了却少一块。
      if (!text || !text.trim()) failed += 1
      translated.push(text?.trim() ? text : chunk)
      consecutiveFailures = 0
      if (glossary.length === 0 && chunks.length > 1 && index === 0 && text?.trim()) {
        glossary = await extractGlossary(model, args, [chunk], [text])
      }
    } catch (error) {
      // 取消不能被当成「这块翻译失败」吞掉，否则半章会带着原文被当成成功落库。
      if (args.signal.aborted) throw new Error('翻译已取消')
      // 不可重试的失败没有「下一块会好」的可能，继续跑只是刷失败请求。
      if (isFatalAiError(error)) throw new Error(`整章翻译中止：${userFacingReason(error)}`)
      consecutiveFailures += 1
      if (consecutiveFailures >= MAX_CONSECUTIVE_FALLBACK_FAILURES) {
        throw new Error(`整章翻译中止：连续 ${consecutiveFailures} 块都失败（${userFacingReason(error)}）`)
      }
      // 与 HTML 路径口径一致：单块失败保留原文继续，别让整章白跑。
      failed += 1
      lastError = error
      translated.push(chunk)
    }
    args.onProgress?.(index + 1, chunks.length)
  }
  // 一块都没翻成时别再假装成功：给一条中文可读的失败原因。
  if (failed === chunks.length && chunks.length > 0) {
    throw new Error(`整章翻译失败：${userFacingReason(lastError)}`)
  }
  const html = translated
    .flatMap((chunk) => chunk.split(/\n{2,}/))
    .map((paragraph) => `<p>${escapeHtml(paragraph.trim())}</p>`)
    .join('')
  return { html, text: htmlToText(html), failedUnits: failed, totalUnits: chunks.length }
}

/** 执行一批翻译单元并校验返回数量，异常时回退。 */
async function translateBatch(
  model: ReturnType<typeof createLanguageModel>,
  args: TranslateChapterArgs,
  texts: string[],
  glossary: GlossaryPairs,
): Promise<{ translated: string[]; failed: number }> {
  try {
    const translated = await translateTexts(model, args, texts, glossary)
    return { translated, failed: 0 }
  } catch (error) {
    if (args.signal.aborted) throw new Error('翻译已取消')
    if (isFatalAiError(error)) throw new Error(`整章翻译中止：${userFacingReason(error)}`)
    const translated: string[] = []
    let failed = 0
    let consecutiveFailures = 0
    for (const text of texts) {
      if (args.signal.aborted) throw new Error('翻译已取消')
      try {
        const [single] = await translateTexts(model, args, [text], glossary)
        if (!single || !single.trim()) failed += 1
        translated.push(single?.trim() ? single : text)
        consecutiveFailures = 0
      } catch (innerError) {
        if (args.signal.aborted) throw new Error('翻译已取消')
        if (isFatalAiError(innerError)) throw new Error(`整章翻译中止：${userFacingReason(innerError)}`)
        consecutiveFailures += 1
        if (consecutiveFailures >= MAX_CONSECUTIVE_FALLBACK_FAILURES) {
          throw new Error(`整章翻译中止：连续 ${consecutiveFailures} 段都失败（${userFacingReason(innerError)}）`)
        }
        failed += 1
        translated.push(text)
      }
    }
    return { translated, failed }
  }
}

/** 翻译整章：保留标题、表格、列表和段落结构，只替换块内文字。 */
export async function translateChapter(args: TranslateChapterArgs): Promise<TranslationResult> {
  if (!args.text.trim()) throw new Error('这一章没有可翻译的正文。')
  if (!detectSourceLanguage(args.text).foreign) {
    throw new Error('这一章看起来已经是中文，不需要翻译。')
  }
  if (isMissingApiKey(args.config)) {
    throw new Error('还没有配置 API Key，无法翻译原文。')
  }

  const model = createLanguageModel(args.config)
  const sourceHtml = args.html.trim() || args.text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p)}</p>`).join('')
  const { $, root, blocks } = collectBlocks(sourceHtml)
  if (blocks.length === 0) return translatePlainText(model, args)

  const units = buildUnits(blocks)
  const batches = batchUnits(units)
  // 一个块可能被切成多个单元，译文按块归位后再拼回。
  const translatedParts: string[][] = blocks.map(() => [])
  // 回退成原文的单元数：章节照样落库、照样「翻译完成」，但这几段其实是外语。
  // 只有把它带出去，`book-translate.ts` 才可能在「只补未完成章节」时把这一章重新排队。
  let failedUnits = 0
  let done = 0
  // 首批译完后抽一次术语表，随后续批次附带（章节任务内存，不落库）。
  // 只抽一次：抽取失败就不再追加重试，否则每个批次都要多付一次注定徒劳的请求。
  let glossary: GlossaryPairs = []
  /** 应用批次。 */
  const applyBatch = (batch: number[], outcome: { translated: string[]; failed: number }): void => {
    failedUnits += outcome.failed
    batch.forEach((unitIndex, offset) => {
      const unit = units[unitIndex]!
      const value = outcome.translated[offset]
      if (value === undefined) failedUnits += 1
      translatedParts[unit.blockIndex]!.push(value?.trim() ? value : unit.text)
    })
    done += batch.length
    args.onProgress?.(done, units.length)
  }
  const firstBatch = batches[0]!
  const firstTexts = firstBatch.map((index) => units[index]!.text)
  const firstOutcome = await translateBatch(model, args, firstTexts, glossary)
  applyBatch(firstBatch, firstOutcome)
  const glossaryAttempted = batches.length > 1 && firstOutcome.translated.length > 0
  if (glossaryAttempted) {
    glossary = await extractGlossary(model, args, firstTexts, firstOutcome.translated)
  }
  const rest = batches.slice(1)
  if (rest.length > 0) {
    const poolAbort = new AbortController()
    const poolSignal = AbortSignal.any([args.signal, poolAbort.signal])
    const poolArgs: TranslateChapterArgs = { ...args, signal: poolSignal }
    let next = 0
    let firstError: unknown = null
    /** 并发工作循环：翻译章节分块并汇总结果。 */
    const worker = async (): Promise<void> => {
      while (true) {
        if (firstError) return
        if (poolSignal.aborted) throw new Error('翻译已取消')
        const index = next++
        if (index >= rest.length) return
        const batch = rest[index]!
        try {
          const texts = batch.map((unitIndex) => units[unitIndex]!.text)
          const outcome = await translateBatch(model, poolArgs, texts, glossary)
          if (firstError) return
          applyBatch(batch, outcome)
        } catch (error) {
          if (!firstError) firstError = error
          poolAbort.abort()
          return
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(MAX_BATCH_CONCURRENCY, rest.length) }, () => worker()),
    )
    if (firstError) throw firstError
  }
  blocks.forEach((block, index) => {
    const parts = translatedParts[index]!
    const text = parts.length > 0 ? joinParts(parts) : block.text
    if (parts.length === 0) failedUnits += 1
    $(block.element as never).html(renderBlockText(text, block.preserved, block.marks))
  })

  const html = root.html() ?? ''
  return { html, text: htmlToText(html), failedUnits, totalUnits: units.length }
}
