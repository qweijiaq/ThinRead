import * as cheerio from 'cheerio'

import { htmlToText } from '../html.js'
import type { ModelConfig } from './provider.js'
import { createLanguageModel, nonThinkingProviderOptions } from './provider.js'
import { tracedGenerateText } from './trace.js'
import { detectSourceLanguage } from './notes-prompts.js'

const MAX_CHUNK_CHARS = 6_000
const MAX_BATCH_CHARS = 5_000
const MAX_BATCH_BLOCKS = 24
const REQUEST_TIMEOUT_MS = 120_000
/** 逐段兜底里连续失败到这么多段就熔断，别把不可重试的错误放大成几十次请求。 */
const MAX_CONSECUTIVE_FALLBACK_FAILURES = 3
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
}

interface BlockText {
  element: unknown
  text: string
  codes: string[]
}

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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderBlockText(text: string, codes: string[]): string {
  let html = escapeHtml(text)
  codes.forEach((code, index) => {
    html = html.replaceAll(`⟦C${index}⟧`, `<code>${escapeHtml(code)}</code>`)
  })
  return html
}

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

function collectBlocks(html: string) {
  const $ = cheerio.load(`<div id="__translate_root">${html}</div>`)
  const root = $('#__translate_root')
  const blocks: BlockText[] = []
  root.find(BLOCK_SELECTOR).each((_, element) => {
    const node = $(element)
    // 只处理叶子块，避免 li > p、td > p 重复翻译。
    if (node.find(BLOCK_SELECTOR).length > 0) return
    if (node.find('img, svg, pre').length > 0) return
    const codes: string[] = []
    const clone = node.clone()
    clone.find('code').each((index, code) => {
      codes.push($(code).text())
      $(code).replaceWith(`⟦C${index}⟧`)
    })
    const text = clone.text().replace(/\s+/g, ' ').trim()
    if (text.length < 2) return
    blocks.push({ element, text, codes })
  })
  return { $, root, blocks }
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

function batchUnits(units: TranslateUnit[]): number[][] {
  const batches: number[][] = []
  let current: number[] = []
  let size = 0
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

async function translateTexts(
  model: ReturnType<typeof createLanguageModel>,
  args: TranslateChapterArgs,
  texts: string[],
): Promise<string[]> {
  if (texts.length === 0) return []
  const totalChars = texts.reduce((sum, text) => sum + text.length, 0)
  const prompt = [
    `你在翻译《${args.bookTitle}》的章节「${args.chapterTitle}」。`,
    '下面是一个 JSON 字符串数组。每个元素是一段正文、标题或表格单元格。',
    '请把每个元素完整翻译成简体中文，并保持数组顺序和数量完全一致。',
    '要求：',
    '1. 逐元素翻译，不要合并、拆分、总结或增删内容。',
    '2. 保留段落内的 ⟦C0⟧、⟦C1⟧ 这类代码占位符，原样输出，不要翻译或删除。',
    '3. 专有名词首次出现时可以写成「中文（原文）」。',
    '4. 只输出 JSON 数组，不要代码块或解释。',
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
        promptVersion: 'translate-html-v1',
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
  if (/401|403|invalid api key|unauthorized|authentication/i.test(raw)) {
    return '模型服务鉴权失败，请检查 API Key 是否正确。'
  }
  if (/429|rate limit|quota/i.test(raw)) return '模型服务限流或额度不足，请稍后重试。'
  if (/timeout|timed out|超时|aborted due to timeout/i.test(raw)) {
    return '模型服务请求超时，请稍后重试。'
  }
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|Failed to parse URL|network/i.test(raw)) {
    return '无法连接模型服务，请检查网络与服务地址。'
  }
  return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw
}

async function translatePlainText(
  model: ReturnType<typeof createLanguageModel>,
  args: TranslateChapterArgs,
): Promise<TranslationResult> {
  const chunks = splitTranslationChunks(args.text.slice(0, 240_000))
  const translated: string[] = []
  let failed = 0
  let consecutiveFailures = 0
  let lastError: unknown = null
  for (let index = 0; index < chunks.length; index++) {
    if (args.signal.aborted) throw new Error('翻译已取消')
    const chunk = chunks[index]!
    try {
      const [text] = await translateTexts(model, args, [chunk])
      translated.push(text ?? chunk)
      consecutiveFailures = 0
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
  return { html, text: htmlToText(html) }
}

/** 翻译整章：保留标题、表格、列表和段落结构，只替换块内文字。 */
export async function translateChapter(args: TranslateChapterArgs): Promise<TranslationResult> {
  if (!args.text.trim()) throw new Error('这一章没有可翻译的正文。')
  if (!detectSourceLanguage(args.text).foreign) {
    throw new Error('这一章看起来已经是中文，不需要翻译。')
  }
  if (!args.config.apiKey && args.config.provider !== 'ollama' && args.config.provider !== 'lmstudio') {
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
  let done = 0
  for (const batch of batches) {
    if (args.signal.aborted) throw new Error('翻译已取消')
    const texts = batch.map((index) => units[index]!.text)
    let translated: string[]
    try {
      translated = await translateTexts(model, args, texts)
    } catch (error) {
      // 用户取消不能被兜底吞掉：否则最后一批会带着原文「成功」落库，
      // hasTranslation() 之后会跳过整章，用户再也拿不到完整译文。
      if (args.signal.aborted) throw new Error('翻译已取消')
      // 鉴权/额度这类不可重试失败：逐段兜底只会把同一个错误放大 24 倍，直接中断整章。
      if (isFatalAiError(error)) throw new Error(`整章翻译中止：${userFacingReason(error)}`)
      // 整批失败时逐段兜底，至少保住能翻译的部分和结构。
      translated = []
      let consecutiveFailures = 0
      for (const text of texts) {
        if (args.signal.aborted) throw new Error('翻译已取消')
        try {
          const [single] = await translateTexts(model, args, [text])
          translated.push(single ?? text)
          consecutiveFailures = 0
        } catch (error) {
          if (args.signal.aborted) throw new Error('翻译已取消')
          if (isFatalAiError(error)) throw new Error(`整章翻译中止：${userFacingReason(error)}`)
          // 连续多段都翻不出来时，多半不是单段运气问题：熔断比继续刷请求更省钱也更快给出原因。
          consecutiveFailures += 1
          if (consecutiveFailures >= MAX_CONSECUTIVE_FALLBACK_FAILURES) {
            throw new Error(`整章翻译中止：连续 ${consecutiveFailures} 段都失败（${userFacingReason(error)}）`)
          }
          translated.push(text)
        }
      }
    }
    batch.forEach((unitIndex, offset) => {
      const unit = units[unitIndex]!
      translatedParts[unit.blockIndex]!.push(translated[offset] ?? unit.text)
    })
    done += batch.length
    args.onProgress?.(done, units.length)
  }
  blocks.forEach((block, index) => {
    const parts = translatedParts[index]!
    const text = parts.length > 0 ? joinParts(parts) : block.text
    $(block.element as never).html(renderBlockText(text, block.codes))
  })

  const html = root.html() ?? ''
  return { html, text: htmlToText(html) }
}
