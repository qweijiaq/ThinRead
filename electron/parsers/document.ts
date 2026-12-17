import * as cheerio from 'cheerio'
import { unzipSync } from 'fflate'

import type { NewChapter } from '../db.js'
import { chaptersFromHtml, splitTextIntoChapters, type ChapterSplitOptions } from './text-book.js'

export interface ParsedDocument {
  title: string
  author: string
  chapters: NewChapter[]
}

/**
 * XML 文本节点的转义集合是封闭的：五个预定义实体 + 数字实体（`&#nn;` / `&#xhh;`）。
 * 原来每调用一次都要 `cheerio.load` 建一整棵 DOM，而 `parseDocx` 对**每个 `<w:t>` run** 都会调用
 * （一本 500 页的书常有几万个 run），主进程的解析时间大半花在实例化解析器上。
 *
 * `nbsp` 不是 XML 预定义实体，但 docx 里偶有出现；历史上 cheerio 会把它解成 \u00a0，
 * 随后被 `paragraphText` 归一成空格，这里保持同一行为。
 */
const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
}
const XML_ENTITY = /&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/g

/** 解码XML。 */
function decodeXml(value: string): string {
  if (!value.includes('&')) return value
  return value.replace(XML_ENTITY, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole
      return String.fromCodePoint(code)
    }
    return XML_ENTITIES[body] ?? XML_ENTITIES[body.toLowerCase()] ?? whole
  })
}

/** 字段名只有固定的几个，正则编译一次即可复用（没有 /g，不存在 lastIndex 状态）。 */
const CORE_FIELD_PATTERNS = new Map<string, RegExp>()

/** 获取解析文档元数据字段的正则。 */
function coreFieldPattern(tag: string): RegExp {
  const cached = CORE_FIELD_PATTERNS.get(tag)
  if (cached) return cached
  const pattern = new RegExp(`<(?:dc:)?${tag}[^>]*>([\\s\\S]*?)</(?:dc:)?${tag}>`, 'i')
  CORE_FIELD_PATTERNS.set(tag, pattern)
  return pattern
}

/** 读取 XML 中指定元数据字段的值。 */
function coreField(xml: string, tag: string): string {
  const match = xml.match(coreFieldPattern(tag))
  return match ? decodeXml(match[1]!.trim()) : ''
}

/**
 * 只认真正的章标题样式：`Heading 1`…`Heading 6`、`Heading1`、`标题 1`。
 * 原来的 `/heading|title|标题|题目/i` 会把 `Subtitle` / `副标题` / `TOCTitle` / `Title Page`
 * 也算成标题，书名页的副标题、题记就会被切成独立「章节」。
 */
const HEADING_STYLE = /^(?:heading|标题)\s*([1-6])?$/i

/** 从 Word 样式名解析标题级别。 */
function headingLevel(style: string): number {
  const match = HEADING_STYLE.exec(style.trim())
  if (!match) return 0
  // 无编号的 `Heading` / `标题` 视为一级标题。
  return match[1] ? Number(match[1]) : 1
}

/**
 * 段落内除 `<w:t>` 之外的排版标记：制表位、软换行、不换行连字符、软连字符。
 * 原来只抓 `<w:t>` 再直接 join('')，同一段落里的多个 run 会被粘成一串（诗歌、韵文、
 * 带制表位的姓名/表格类文本），属于对导入正文的静默篡改。
 */
const PARAGRAPH_TOKEN =
  /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*?(?:\/>|>[\s\S]*?<\/w:tab>)|<w:(?:br|cr)\b[^>]*?(?:\/>|>[\s\S]*?<\/w:(?:br|cr)>)|<w:noBreakHyphen\b[^>]*?(?:\/>|>[\s\S]*?<\/w:noBreakHyphen>)|<w:softHyphen\b[^>]*?(?:\/>|>[\s\S]*?<\/w:softHyphen)>/g

/** 提取段落 XML 中的纯文本内容。 */
function paragraphText(raw: string): string {
  const parts: string[] = []
  for (const match of raw.matchAll(PARAGRAPH_TOKEN)) {
    const token = match[0]
    if (match[1] !== undefined) {
      parts.push(decodeXml(match[1]))
    } else if (/^<w:tab\b/i.test(token)) {
      parts.push('\t')
    } else if (/^<w:(?:br|cr)\b/i.test(token)) {
      parts.push('\n')
    } else if (/^<w:noBreakHyphen\b/i.test(token)) {
      parts.push('-')
    }
    // 软连字符（w:softHyphen）是排版提示，不产生字符。
  }
  return parts.join('').replace(/\u00a0/g, ' ').trim()
}

/** Word 的目录域（TOC field）会以普通段落残留成正文；整段跳过。 */
const TOC_INSTRUCTION = /<w:instrText[^>]*>\s*TOC\b|<w:fldSimple\b[^>]*w:instr="\s*TOC\b/i
const FIELD_END = /<w:fldChar[^>]*w:fldCharType="end"/i

/** 只用到这两个条目；其余（尤其 `word/media/` 里的原图）解压只会占内存。 */
const DOCX_WANTED_ENTRIES = new Set(['word/document.xml', 'docProps/core.xml'])
/** 单条解压上限：正常 document.xml 只有几 MB，超过这个量级只可能是构造出来的 zip bomb。 */
const DOCX_MAX_ENTRY_BYTES = 64 * 1024 * 1024

/** 从 DOCX 的 WordprocessingML 中抽取段落；标题样式转成 Markdown 标题。 */
export function parseDocx(buffer: Buffer, sourceName: string, options: ChapterSplitOptions = {}): ParsedDocument {
  let files: Record<string, Uint8Array>
  try {
    // 只解压需要的条目，并按声明的解压尺寸挡掉压缩炸弹。
    files = unzipSync(new Uint8Array(buffer), {
      filter: (file) => DOCX_WANTED_ENTRIES.has(file.name) && file.originalSize <= DOCX_MAX_ENTRY_BYTES,
    })
  } catch (error) {
    // fflate 抛的是 "unexpected signature" 这类英文底层信息，统一换成可读提示。
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`DOCX 解压失败，文件可能已损坏或不是真正的 DOCX（${detail}）。`)
  }
  const documentXml = files['word/document.xml']
  if (!documentXml) throw new Error('DOCX 文件缺少正文，可能已损坏。')
  const xml = new TextDecoder('utf-8').decode(documentXml)
  const core = files['docProps/core.xml']
    ? new TextDecoder('utf-8').decode(files['docProps/core.xml'])
    : ''

  const blocks: string[] = []
  let inTocField = false
  for (const raw of xml.split(/<\/w:p>/)) {
    // 目录域的内容是页码罗列，不是正文；域的 begin/instrText/end 可能分在多个段落里。
    if (TOC_INSTRUCTION.test(raw)) inTocField = true
    if (inTocField) {
      if (FIELD_END.test(raw)) inTocField = false
      continue
    }
    const style = raw.match(/<w:pStyle[^>]*w:val="([^"]+)"/)?.[1] ?? ''
    const text = paragraphText(raw)
    if (!text) continue
    const level = headingLevel(style)
    // 按 Heading1~Heading6 的真实层级映射，`chaptersFromHtml` / `HEADING_PATTERN` 才能区分卷/章/节；
    // 超过 4 级的样式退成 4 个 `#`（HEADING_PATTERN 只认 #{1,4}，多写的 `#` 会残留在正文里）。
    blocks.push(level > 0 ? `${'#'.repeat(Math.min(level, 4))} ${text}` : text)
  }

  const body = blocks.join('\n\n').trim()
  if (!body) throw new Error('没有从 DOCX 中读出正文。')
  const fallback = sourceName.replace(/\.docx$/i, '')
  const title = coreField(core, 'title') || fallback
  const author = coreField(core, 'creator')
  return { title, author, chapters: splitTextIntoChapters(body, title, options) }
}

/** 解析HTML文档。 */
export function parseHtmlDocument(
  html: string,
  sourceName: string,
  options: ChapterSplitOptions = {},
): ParsedDocument {
  const $ = cheerio.load(html)
  const title =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').first().text().replace(/\s+/g, ' ').trim() ||
    $('h1').first().text().replace(/\s+/g, ' ').trim() ||
    sourceName.replace(/\.html?$/i, '')
  const author =
    $('meta[name="author"]').attr('content')?.trim() ||
    $('[rel="author"]').first().text().replace(/\s+/g, ' ').trim()
  const chapters = chaptersFromHtml($('body').html() ?? html, title, options)
  if (chapters.length === 0) throw new Error('没有从 HTML 中读出正文。')
  return { title, author, chapters }
}

/** 解析Markdown文档。 */
export function parseMarkdownDocument(
  text: string,
  sourceName: string,
  options: ChapterSplitOptions = {},
): ParsedDocument {
  const clean = text.replace(/\r\n?/g, '\n').replace(/^﻿/, '')
  if (clean.trim().length < 20) throw new Error('文件正文太短，无法导入。')
  const firstHeading = clean.match(/^#\s+(.+)$/m)?.[1]?.trim()
  const title = firstHeading || sourceName.replace(/\.(?:md|markdown|txt)$/i, '')
  const author = clean.match(/^(?:作者|Author)[:：]\s*(.+)$/im)?.[1]?.trim() ?? ''
  const chapters = splitTextIntoChapters(clean, title, options)
  if (chapters.length === 0) throw new Error('没有从文件中读出可阅读的章节。')
  return { title, author, chapters }
}
