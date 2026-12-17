import type { NewChapter } from '../db.js'

export interface PdfPageText {
  /** 1-based page number. */
  page: number
  text: string
}

export interface PdfChapterStart {
  page: number
  title: string
  depth?: number
}

const IGNORED_OUTLINE =
  /^(封面|书名|书名页|版权|扉页|目录|contents|table\s*of\s*contents|index|索引)$/i

const HEADING_PATTERN =
  /^(?:(?:chapter|part|book|section)\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|第\s*[0-9一二三四五六七八九十百千零两]+\s*[章回卷部篇节]|(?:preface|foreword|introduction|prologue|epilogue|conclusion|afterword|appendix|acknowledg(?:e)?ments?|references?)\b)/i

const CONTENTS_PATTERN = /^(?:contents|table\s*of\s*contents|目\s*录)$/i

/**
 * 书签前那几页正文合成出来的章节标题。
 * 必须与「书签里真的有一条叫前言」区分开：原来靠 `title === '前言'` 字符串比较识别合成章节，
 * 于是真实书签标题恰好是「前言」且位于第一条时，会被错误地追加「（第 1–N 页）」后缀。
 */
const FRONT_MATTER_TITLE = '前言'

/** 生成章节时的中间结构：`synthetic` 标记这一条不是书签里的真实条目。 */
interface PlannedChapter extends PdfChapterStart {
  synthetic?: boolean
}

/** 清理标题。 */
function cleanTitle(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/^[\s·•\-–—]+|[\s·•\-–—]+$/g, '').trim()
}

/** 正文是否有意义。两处（书签 / 分页）原本各抄一份同样的判断，抽出来避免口径漂移。 */
function isMeaningfulText(text: string, minChars: number): boolean {
  return text.replace(/\s/g, '').length >= minChars
}

/** 拼接指定页码范围各页文本。 */
function pageRangeText(textByPage: Map<number, string>, start: number, end: number): string {
  const parts: string[] = []
  for (let page = start; page <= end; page++) {
    const text = textByPage.get(page)
    if (text !== undefined) parts.push(`[第 ${page} 页]\n${text}`)
  }
  return parts.join('\n\n').trim()
}

/** 从 PDF 书签生成章节；书签页重复时保留最早出现的那一条。 */
export function buildOutlineChapters(
  pages: PdfPageText[],
  outline: PdfChapterStart[],
  pageCount: number,
  minChars = 20,
  includeFrontMatter = true,
): NewChapter[] {
  const entries: PdfChapterStart[] = []
  const seenPages = new Set<number>()
  for (const entry of outline) {
    const title = cleanTitle(entry.title)
    if (!title || IGNORED_OUTLINE.test(title)) continue
    if (!Number.isFinite(entry.page) || entry.page < 1 || entry.page > pageCount) continue
    // 先 floor 再去重：3.4 和 3.7 会被写回成同一页，用原始浮点去重会放进两条，
    // 后面第二章节算出 end = page - 1 < start.page 被静默丢弃。
    const page = Math.floor(entry.page)
    if (seenPages.has(page)) continue
    seenPages.add(page)
    entries.push({ page, title, ...(entry.depth !== undefined ? { depth: entry.depth } : {}) })
  }
  entries.sort((a, b) => a.page - b.page || (a.depth ?? 0) - (b.depth ?? 0))
  if (entries.length === 0) return []

  // 页文本只索引一次：原来每个章节都对整个 `pages` 数组 filter 一遍，复杂度是
  // O(章节数 × 页数)。书签动辄数百条、页数也常在数百到上限之间，导入大 PDF 时退化成
  // 几十万次线性扫描（`pdf-vision.ts` 还会连着调用两次本函数）。页区间互不重叠且有序，
  // 按页码取 Map 后总工作量和页数同阶。
  const textByPage = new Map<number, string>()
  for (const page of pages) textByPage.set(page.page, page.text)

  const starts: PlannedChapter[] = []
  if (includeFrontMatter && entries[0]!.page > 1) {
    const frontText = pageRangeText(textByPage, 1, entries[0]!.page - 1)
    if (isMeaningfulText(frontText, minChars)) {
      starts.push({ page: 1, title: FRONT_MATTER_TITLE, synthetic: true })
    }
  }
  starts.push(...entries)

  const chapters: NewChapter[] = []
  // 过短的片段不再直接丢弃，而是攒到 pending 里并入下一章（末尾则并回上一章）。
  // 原实现 `continue` 掉，那些页的正文就从整本书里彻底消失了：用户看不到、也不会进入
  // 后续的 AI 改写与检索索引——本地优先的阅读器里这属于静默的数据缺失。
  let pending = ''
  for (let index = 0; index < starts.length; index++) {
    const start = starts[index]!
    const end = index + 1 < starts.length ? starts[index + 1]!.page - 1 : pageCount
    if (end < start.page) continue
    const rangeText = pageRangeText(textByPage, start.page, end)
    const text = pending && rangeText ? `${pending}\n\n${rangeText}` : pending || rangeText
    if (!isMeaningfulText(text, minChars)) {
      pending = text
      continue
    }
    pending = ''
    const title = start.synthetic ? `${start.title}（第 ${start.page}–${end} 页）` : start.title
    chapters.push({ title, text, html: null })
  }
  if (pending && chapters.length > 0) {
    const previous = chapters[chapters.length - 1]!
    previous.text = `${previous.text}\n\n${pending}`.trim()
  }
  return chapters
}

/**
 * 没有书签时，用页面开头的 Chapter / Part / 第 N 章 识别章节。
 * 只接受页面顶部附近、足够短的标题；目录页和反复出现的页眉会被跳过。
 */
export function detectPdfChapterStarts(pages: PdfPageText[]): PdfChapterStart[] {
  const candidates: PdfChapterStart[] = []
  for (const page of pages) {
    const lines = page.text
      .split('\n')
      .map((line) => cleanTitle(line))
      .filter(Boolean)
    const head = lines.slice(0, 12)
    if (head.some((line) => CONTENTS_PATTERN.test(line))) continue
    const headingMatches = head.filter((line) => HEADING_PATTERN.test(line))
    // 目录页通常会在同一页列出多个章节标题。
    if (headingMatches.length >= 3) continue
    const heading = head.find((line) => HEADING_PATTERN.test(line))
    if (!heading) continue
    if (heading.length > 120 || /[。.!?]$/.test(heading)) continue
    candidates.push({ page: page.page, title: heading })
  }
  if (candidates.length < 2) return []

  // 页眉也会出现 "Chapter 1"，如果同一个标题在大量页面重复，就不是章节起点。
  const titleCounts = new Map<string, number>()
  for (const item of candidates) titleCounts.set(item.title, (titleCounts.get(item.title) ?? 0) + 1)
  const repeatedLimit = Math.max(2, Math.floor(pages.length * 0.3))
  const filtered = candidates.filter((item) => (titleCounts.get(item.title) ?? 0) <= repeatedLimit)
  if (filtered.length < 2) return []

  const seen = new Set<number>()
  return filtered
    .filter((item) => {
      if (seen.has(item.page)) return false
      seen.add(item.page)
      return true
    })
    .sort((a, b) => a.page - b.page)
}

/** 没有书签也没有可识别标题时的兜底：按固定页数分组。 */
export function buildPagedChapters(
  pages: PdfPageText[],
  pagesPerChapter = 10,
  minChars = 20,
): NewChapter[] {
  const chapters: NewChapter[] = []
  const size = Math.max(1, Math.floor(pagesPerChapter))
  let buffer: PdfPageText[] = []
  for (let start = 0; start < pages.length; start += size) {
    buffer.push(...pages.slice(start, start + size))
    const text = buffer.map((page) => `[第 ${page.page} 页]\n${page.text}`).join('\n\n').trim()
    // 与书签路径同一口径：太短的一组先攒着，和下一组合并后再判断，而不是直接扔掉。
    if (!isMeaningfulText(text, minChars)) continue
    const first = buffer[0]!.page
    const last = buffer[buffer.length - 1]!.page
    const title = first === last ? `第 ${first} 页` : `第 ${first}–${last} 页`
    chapters.push({ title, text, html: null })
    buffer = []
  }
  // 末尾剩下的页：并回上一章；整本都没有「有意义」的文本时也保留这一章，
  // 总之不让正文凭空消失（这里是解析 PDF 的最后一道兜底）。
  if (buffer.length > 0) {
    const tail = buffer.map((page) => `[第 ${page.page} 页]\n${page.text}`).join('\n\n').trim()
    const previous = chapters[chapters.length - 1]
    if (previous) {
      previous.text = `${previous.text}\n\n${tail}`.trim()
    } else {
      const first = buffer[0]!.page
      const last = buffer[buffer.length - 1]!.page
      chapters.push({ title: first === last ? `第 ${first} 页` : `第 ${first}–${last} 页`, text: tail, html: null })
    }
  }
  return chapters
}
