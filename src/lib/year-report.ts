import type { BookSummary, LibraryNote, Publication } from '../../shared/types.js'
import { t } from './i18n.js'

/**
 * 年度读书报告的数据组装（v0.3）。
 *
 * 纯函数：不碰 bridge、不碰 localStorage、不调模型。调用方（StatsView）用既有通道把原始
 * 数据取回来塞进 `YearReportInput`，这里只负责「按年切片 + 聚合 + 排卡片」。
 *
 * 「读完」口径（现场结论，见 `isFinishedBook`）：本仓库的阅读统计（reading-stats.ts）只有
 * 时长没有完成度；应用里唯一的「读完」真值来源是书架状态 `shelfStatus === 'finished'`
 * （书架筛选/状态下拉都认它），`progress >= 1`（章节位置读到最后一章）作为补强信号一并计入。
 * 归属年份用 `lastOpenedAt ?? createdAt`（BookSummary 没有「读完日期」字段，这是最接近的时间戳）。
 */

/** 同一次输入必然得到同一份金句抽样：种子固定，不做「每次打开都换一批」的伪惊喜。 */
export const YEAR_REPORT_SEED = 0x5eed1a7e

/** 封面 / 结尾之外最多几张内容卡；加头尾即整套 6–9 张的上限。 */
const MAX_CONTENT_SLIDES = 7
/** 一张卡正文最多几行：再多在 1080×1440 的版式里会溢出到续页，把总页数顶破 9。 */
const MAX_SLIDE_LINES = 8
/** 书单卡最多列几本，超出折叠成「等 N 本」。 */
const MAX_BOOK_LINES = 6
/** 金句卡最多抽几条。 */
const MAX_QUOTE_SAMPLES = 3
/** 概念榜取前几名。 */
const TOP_CONCEPTS = 5

export type YearReportSlideKind = 'cover' | 'books' | 'time' | 'knowledge' | 'output' | 'quotes' | 'ai' | 'closing'

export interface YearReportSlide {
  id: string
  kind: YearReportSlideKind
  /** 卡片标题（封面即整套标题）。 */
  heading: string
  /** 正文行；渲染层按行拼段，最多 `MAX_SLIDE_LINES` 行。 */
  lines: string[]
  /** 标签胶囊（概念榜用），其余卡为空。 */
  tags: string[]
  /** 原文批注一句（金句卡 / 结尾卡），其余为 null。 */
  quote: string | null
}

export interface YearReportConcept {
  tag: string
  count: number
  /** 这个概念出现在几本不同的书里；>= 2 即计入跨书回声。 */
  bookCount: number
}

export interface YearReportStats {
  year: number
  /** 今年读完的书（口径见文件头注释）。 */
  finishedBooks: BookSummary[]
  /** 今年留过笔记、但没标记读完的书，按今年卡片数降序。 */
  activeBooks: Array<{ book: BookSummary; cards: number }>
  totalSeconds: number
  activeDays: number
  bestDay: { date: string; seconds: number } | null
  bestMonth: { month: string; seconds: number } | null
  cardsCreated: number
  notesCreated: number
  draftsCreated: number
  publicationsCount: number
  publishedContents: number
  topConcepts: YearReportConcept[]
  quoteSamples: Array<{ text: string; bookTitle: string }>
  /** 跨书回声数：同一个概念标签今年出现在至少 2 本不同的书里。 */
  echoCount: number
}

export interface YearReportInput {
  /** `bridge.listBooks()` 的全量书目。 */
  books: BookSummary[]
  /** `bridge.listLibraryNotes()` 的全量笔记（含 bookTitle），本函数内部按年过滤。 */
  notes: LibraryNote[]
  /** `bridge.getReadingStats()` 的按天秒数，键为 `YYYY-MM-DD`。 */
  readingDays: Record<string, number>
  /** `bridge.listPublications()` 的全量发表台账。 */
  publications: Publication[]
  /** `bridge.listContentPage()` 活跃内容的创建时间（ISO 字符串），用于数今年产出了几篇草稿。 */
  contentCreatedAts: string[]
  /** 可选「AI 一句话年度总结」（lab 工具通道产出）；缺省或空白即不渲染该卡。 */
  aiSummary?: string | null
}

export interface YearReport {
  year: number
  stats: YearReportStats
  /** 封面 + 内容卡 + 结尾，按渲染顺序；缺数据的区块不在其中（降级为不渲染该卡）。 */
  slides: YearReportSlide[]
  warnings: string[]
  /** 除封面/结尾外没有任何可渲染内容时为 false，调用方据此提示而不是打开空轮播。 */
  hasData: boolean
}

/** ISO 时间串取年份：`slice(0, 4)` 而不是 `new Date(...)`，避免本地时区把跨年样本挪进邻年。 */
function isoYear(value: string | null | undefined): string | null {
  if (!value) return null
  const match = /^\d{4}/.exec(value)
  return match ? match[0] : null
}

/** `YYYY-MM-DD` 键取年份；非法键返回 null。 */
function dayYear(key: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key.slice(0, 4) : null
}

/** 将阅读秒数格式化为年度报告时长文案。 */
function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return `${minutes} ${t('分钟')}`
  if (minutes < 60) return `${minutes} ${t('分钟')}`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} ${t('小时')} ${rest} ${t('分')}` : `${hours} ${t('小时')}`
}

/** mulberry32：短小、确定、够均匀，抽样不需要密码学质量。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let x = Math.imul(state ^ (state >>> 15), 1 | state)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

/** 固定种子的确定性洗牌 + 取前 N；候选先按 id 排序，输入数组顺序不影响结果。 */
function sampleDeterministic<T>(items: T[], count: number, idOf: (item: T) => string): T[] {
  if (items.length <= count) return [...items].sort((a, b) => (idOf(a) < idOf(b) ? -1 : 1)).slice(0, count)
  const sorted = [...items].sort((a, b) => (idOf(a) < idOf(b) ? -1 : 1))
  const rng = mulberry32(YEAR_REPORT_SEED)
  for (let index = sorted.length - 1; index > 0; index--) {
    const swap = Math.floor(rng() * (index + 1))
    const keep = sorted[index]!
    sorted[index] = sorted[swap]!
    sorted[swap] = keep
  }
  return sorted.slice(0, count)
}

/** 过滤空行并截断为指定行数。 */
function clipLines(lines: string[]): string[] {
  return lines.filter((line) => line.trim()).slice(0, MAX_SLIDE_LINES)
}

/** 一句话摘要（AI 总结用）：去掉 Markdown 结构后取第一句，限长防撑爆卡片。 */
export function extractSummaryLine(markdown: string, maxChars = 96): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+.*$/gm, ' ')
    .replace(/[*_>`#]/g, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return ''
  const sentence = plain.match(/^.{6,}?[。！？!?；;]/u)?.[0] ?? plain
  const trimmed = sentence.trim().replace(/[；;]$/, '')
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1)}…` : trimmed
}

/** 「读完」口径：书架状态为读完，或章节进度读到最后一章（progress >= 1）。 */
export function isFinishedBook(book: BookSummary): boolean {
  return book.shelfStatus === 'finished' || book.progress >= 1
}

/**
 * 今年有数据的年份集合（含当前年，方便「还没有数据也能生成本年」的入口不缺席）。
 * 纯函数：输入与 `buildYearReport` 相同，供 StatsView 的年份下拉使用。
 */
export function yearsWithData(input: Pick<YearReportInput, 'books' | 'notes' | 'readingDays' | 'publications' | 'contentCreatedAts'>): number[] {
  const years = new Set<string>([String(new Date().getFullYear())])
  for (const book of input.books) {
    const year = isoYear(book.lastOpenedAt) ?? isoYear(book.createdAt)
    if (year) years.add(year)
  }
  for (const note of input.notes) {
    const year = isoYear(note.createdAt)
    if (year) years.add(year)
  }
  for (const key of Object.keys(input.readingDays ?? {})) {
    const year = dayYear(key)
    if (year) years.add(year)
  }
  for (const item of input.publications) {
    const year = isoYear(item.publishedAt)
    if (year) years.add(year)
  }
  for (const value of input.contentCreatedAts) {
    const year = isoYear(value)
    if (year) years.add(year)
  }
  return [...years]
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
    .sort((left, right) => right - left)
}

/** 组装某一年度报告；同输入必同输出（金句抽样走固定种子的伪随机）。 */
export function buildYearReport(input: YearReportInput, year: number): YearReport {
  const warnings: string[] = []
  const validYear = Number.isInteger(year) && year >= 1970 && year <= 9999
  if (!validYear) warnings.push(t('年份无效，年度报告没有内容。'))
  const yearStr = validYear ? String(year) : ''

  /** 判断日期字符串是否属于目标年份。 */
  const inYear = (value: string | null | undefined): boolean => Boolean(value) && (value as string).startsWith(`${yearStr}-`)
  /** 判断 ISO 日期字符串是否属于目标年份。 */
  const yearOfIso = (value: string | null | undefined): boolean => isoYear(value) === yearStr && yearStr !== ''

  // —— 书：读完 / 今年翻过 ——
  const finishedBooks = validYear
    ? input.books.filter(
        (book) => isFinishedBook(book) && (yearOfIso(book.lastOpenedAt) || (book.lastOpenedAt === null && yearOfIso(book.createdAt))),
      )
    : []
  const yearlyNotes = validYear ? input.notes.filter((note) => yearOfIso(note.createdAt)) : []
  const cardsByBook = new Map<string, number>()
  for (const note of yearlyNotes) {
    if (note.kind !== 'point' && note.kind !== 'claim') continue
    cardsByBook.set(note.bookId, (cardsByBook.get(note.bookId) ?? 0) + 1)
  }
  const finishedIds = new Set(finishedBooks.map((book) => book.id))
  const activeBooks = input.books
    .filter((book) => !finishedIds.has(book.id) && (cardsByBook.get(book.id) ?? 0) > 0)
    .map((book) => ({ book, cards: cardsByBook.get(book.id) ?? 0 }))
    .sort((left, right) => right.cards - left.cards || (left.book.title < right.book.title ? -1 : 1))

  // —— 时长：按天键归年 ——
  let totalSeconds = 0
  let activeDays = 0
  let bestDay: { date: string; seconds: number } | null = null
  const monthBuckets = new Map<string, number>()
  for (const [key, seconds] of Object.entries(validYear ? input.readingDays : {})) {
    if (dayYear(key) !== yearStr) continue
    const value = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
    if (value <= 0) continue
    totalSeconds += value
    activeDays += 1
    if (!bestDay || value > bestDay.seconds || (value === bestDay.seconds && key < bestDay.date)) {
      bestDay = { date: key, seconds: value }
    }
    const month = key.slice(0, 7)
    monthBuckets.set(month, (monthBuckets.get(month) ?? 0) + value)
  }
  let bestMonth: { month: string; seconds: number } | null = null
  for (const [month, seconds] of [...monthBuckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (!bestMonth || seconds > bestMonth.seconds) bestMonth = { month, seconds }
  }

  // —— 知识：卡片数、概念榜、跨书回声 ——
  const cardNotes = yearlyNotes.filter((note) => note.kind === 'point' || note.kind === 'claim')
  const conceptMap = new Map<string, { count: number; books: Set<string> }>()
  for (const note of cardNotes) {
    for (const tag of note.tags) {
      const key = tag.trim()
      if (!key) continue
      const entry = conceptMap.get(key) ?? { count: 0, books: new Set<string>() }
      entry.count += 1
      entry.books.add(note.bookId || note.bookTitle)
      conceptMap.set(key, entry)
    }
  }
  const topConcepts: YearReportConcept[] = [...conceptMap.entries()]
    .map(([tag, entry]) => ({ tag, count: entry.count, bookCount: entry.books.size }))
    .sort((left, right) => right.count - left.count || (left.tag < right.tag ? -1 : 1))
    .slice(0, TOP_CONCEPTS)
  let echoCount = 0
  for (const entry of conceptMap.values()) if (entry.books.size >= 2) echoCount += 1

  // —— 金句：quote_verified 抽样，固定种子伪随机 ——
  const quoteNotes = yearlyNotes.filter((note) => note.quoteVerified && note.quote && note.quote.trim())
  const quoteSamples = sampleDeterministic(quoteNotes, MAX_QUOTE_SAMPLES, (note) => note.id).map((note) => ({
    text: note.quote!.replace(/\s+/g, ' ').trim(),
    bookTitle: note.bookTitle,
  }))

  // —— 产出：内容草稿 + 发表台账 ——
  const draftsCreated = validYear ? input.contentCreatedAts.filter((value) => inYear(value)).length : 0
  const yearlyPublications = validYear ? input.publications.filter((item) => inYear(item.publishedAt)) : []
  const publicationsCount = yearlyPublications.length
  const publishedContents = new Set(yearlyPublications.map((item) => item.contentId)).size

  const stats: YearReportStats = {
    year,
    finishedBooks,
    activeBooks,
    totalSeconds,
    activeDays,
    bestDay,
    bestMonth,
    cardsCreated: cardNotes.length,
    notesCreated: yearlyNotes.length,
    draftsCreated,
    publicationsCount,
    publishedContents,
    topConcepts,
    quoteSamples,
    echoCount,
  }

  // —— 排卡：缺数据的区块直接跳过该卡 ——
  const contentSlides: YearReportSlide[] = []
  if (finishedBooks.length > 0 || activeBooks.length > 0) {
    const lines: string[] = []
    if (finishedBooks.length > 0) {
      for (const book of finishedBooks.slice(0, MAX_BOOK_LINES)) {
        lines.push(`《${book.title}》${book.author ? ` · ${book.author}` : ''}`)
      }
      if (finishedBooks.length > MAX_BOOK_LINES) {
        lines.push(`${t('共')}${finishedBooks.length}${t(' 本读完')}`)
      }
    }
    if (activeBooks.length > 0) {
      const shown = activeBooks.slice(0, finishedBooks.length > 0 ? 3 : MAX_BOOK_LINES)
      const names = shown.map((item) => `《${item.book.title}》`).join('、')
      const more = activeBooks.length - shown.length
      lines.push(`${t('今年还翻过')}${names}${more > 0 ? `${t(' 等 ')}${more}${t(' 本')}` : ''}`)
    }
    contentSlides.push({
      id: 'slide:books',
      kind: 'books',
      heading: finishedBooks.length > 0 ? t('今年读完的书') : t('今年在读的书'),
      lines: clipLines(lines),
      tags: [],
      quote: null,
    })
  }
  if (stats.totalSeconds > 0) {
    const lines = [
      `${t('全年阅读')} ${duration(stats.totalSeconds)} · ${stats.activeDays} ${t('天')}`,
      stats.bestDay ? `${t('最勤的一天')} ${stats.bestDay.date.slice(5)}${t('，读了')}${duration(stats.bestDay.seconds)}` : '',
      stats.bestMonth ? `${stats.bestMonth.month.slice(5)} ${t('月最投入')} ${duration(stats.bestMonth.seconds)}` : '',
    ]
    contentSlides.push({
      id: 'slide:time',
      kind: 'time',
      heading: `${duration(stats.totalSeconds)}`,
      lines: clipLines(lines),
      tags: [],
      quote: null,
    })
  }
  if (stats.cardsCreated > 0 || topConcepts.length > 0) {
    const lines = [
      `${t('新建了')}${stats.cardsCreated}${t(' 条知识卡片')}${stats.notesCreated !== stats.cardsCreated ? ` · ${stats.notesCreated} ${t('条笔记')}` : ''}`,
      stats.echoCount > 0 ? `${stats.echoCount} ${t('个概念在不同书里互相回响')}` : '',
    ]
    contentSlides.push({
      id: 'slide:knowledge',
      kind: 'knowledge',
      heading: t('知识沉淀'),
      lines: clipLines(lines),
      tags: topConcepts.map((item) => `${item.tag}×${item.count}`),
      quote: null,
    })
  }
  if (stats.draftsCreated > 0 || stats.publicationsCount > 0) {
    const lines = [
      `${t('产出')}${stats.draftsCreated} ${t('篇内容草稿')}`,
      stats.publicationsCount > 0
        ? `${stats.publicationsCount} ${t('次发表')}${stats.publishedContents > 1 ? ` · ${stats.publishedContents} ${t('个作品')}` : ''}`
        : t('还没有发表记录'),
    ]
    contentSlides.push({
      id: 'slide:output',
      kind: 'output',
      heading: t('产出与发表'),
      lines: clipLines(lines),
      tags: [],
      quote: null,
    })
  }
  if (quoteSamples.length > 0) {
    contentSlides.push({
      id: 'slide:quotes',
      kind: 'quotes',
      heading: t('这一年划下的金句'),
      lines: clipLines(quoteSamples.slice(1).map((item) => `“${item.text}” ——《${item.bookTitle}》`)),
      tags: [],
      quote: quoteSamples[0] ? `“${quoteSamples[0].text}”` : null,
    })
  }
  const aiSummary = (input.aiSummary ?? '').trim()
  if (aiSummary) {
    contentSlides.push({
      id: 'slide:ai',
      kind: 'ai',
      heading: t('AI 年度总结'),
      lines: clipLines([aiSummary]),
      tags: [],
      quote: null,
    })
  }
  if (contentSlides.length > MAX_CONTENT_SLIDES) {
    warnings.push(`${t('内容卡超过 ')}${MAX_CONTENT_SLIDES}${t(' 张，只保留了前面的。')}`)
    contentSlides.length = MAX_CONTENT_SLIDES
  }

  const touched = finishedBooks.length + activeBooks.length
  const cover: YearReportSlide = {
    id: 'slide:cover',
    kind: 'cover',
    heading: `${year} ${t('年度读书报告')}`,
    lines: clipLines([
      touched > 0 ? `${t('来自')}${touched}${t(' 本书')}` : t('页边 · 阅读这一年'),
      stats.totalSeconds > 0 ? `${duration(stats.totalSeconds)} · ${stats.activeDays} ${t('天')}` : '',
      stats.cardsCreated > 0 ? `${stats.cardsCreated} ${t('条划重点')}` : '',
    ]),
    tags: [],
    quote: null,
  }
  const closing: YearReportSlide = {
    id: 'slide:closing',
    kind: 'closing',
    heading: t('明年，继续在页边读。'),
    lines: clipLines([
      finishedBooks.length > 0
        ? `${t('今年读完')}${finishedBooks.length}${t(' 本')}${t('，最想看下一本的是你。')}`
        : t('读完的下划线，明年补上。'),
    ]),
    tags: [],
    quote: quoteSamples.length > 0 ? `“${quoteSamples[0]!.text}”` : null,
  }

  const slides = [cover, ...contentSlides, closing]
  return { year, stats, slides, warnings, hasData: contentSlides.length > 0 }
}
