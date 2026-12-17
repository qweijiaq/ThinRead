import { t } from '../lib/i18n.js'
import type { ChapterMeta, Note } from '../../shared/types.js'

import { titleRepeatsContent } from './note-display.js'
import type { YearReport, YearReportSlide } from './year-report.js'

import type { ShareTheme } from './share-visual.js'
import {
  BODY_LINE_HEIGHT,
  BODY_SIZE,
  CARD_STACK_GAP,
  CARD_TEXT_WIDTH,
  HEADING_SIZE,
  MAX_ANNOTATION_PARTS,
  STACK_HEIGHT,
  flatten,
  wrapLines,
  SANS,
  stackCardHeight,
  cardScore,
  hookScore,
} from './xhs-carousel-draw.js'
export { renderXhsPage, xhsPageFilename } from './xhs-carousel-draw.js'

export type XhsScope = 'chapter' | 'book'
export type XhsTheme = ShareTheme

export interface XhsCarouselCard {
  id: string
  number: number
  heading: string
  body: string
  quote: string | null
  role: string | null
  tags: string[]
  chapterId: string | null
  chapterTitle: string | null
  bookTitle: string
}

export interface XhsCarouselPart {
  cardId: string
  number: number
  headingLines: string[]
  bodyLines: string[]
  tags: string[]
  quote: string
  role: string
  continuation: boolean
}

export interface XhsCarouselPage {
  kind: 'cover' | 'content' | 'closing'
  chapterTitle: string | null
  parts: XhsCarouselPart[]
}

/**
 * 封面/结尾的文案覆盖，供年度报告这类「不是一本书」的整套图复用同一版式。
 * 全部可选；缺省时 `drawCover` / `drawClosing` 走原来的读书笔记文案，逐像素不变。
 */
export interface XhsCarouselOverlay {
  /** 封面标题上方的小字（替代「整本书的读书笔记」）。 */
  kicker?: string
  /** 封面标题下的说明行（替代 `《书名》· 作者`）。 */
  meta?: string
  /** 封面底部大数字行（替代 `N 条划重点`）。 */
  stat?: string
  /** 结尾大标题（替代「先收藏，再慢慢读。」）。 */
  closingHeading?: string
  /** 结尾行动号召（替代「哪一句最戳你？评论区聊聊。」）。 */
  closingCta?: string
}

export interface XhsCarouselPlan {
  scope: XhsScope
  title: string
  subtitle: string
  bookTitle: string
  author: string
  cards: XhsCarouselCard[]
  pages: XhsCarouselPage[]
  chapterTitles: string[]
  brand: string
  totalCards: number
  coveredCards: number
  warnings: string[]
  /** 见 `XhsCarouselOverlay`；读书笔记链路不带（undefined 即原文案）。 */
  overlay?: XhsCarouselOverlay
}

export interface MeasureContext {
  font: string
  measureText(text: string): { width: number }
}

interface PlanInput {
  scope: XhsScope
  bookTitle: string
  author: string
  chapterId?: string | null
  chapterTitle?: string | null
  brand?: string
  chapters: ChapterMeta[]
  notes: Note[]
  title?: string
  concise?: boolean
  measure: MeasureContext
}

/** 将正文压缩为限定长度的摘要。 */
function summarizeBody(text: string, maxChars = 120): string {
  const flat = flatten(text)
  if (flat.length <= maxChars) return flat
  const sentences = flat
    .split(/(?<=[。！？!?])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 10)
  if (sentences.length === 0) return `${flat.slice(0, maxChars - 1)}…`
  const scored = sentences.map((sentence, index) => ({
    sentence,
    index,
    score: (/(不是|而是|真正|关键|方法|本质|应该|所以|只有|意味着)/.test(sentence) ? 2 : 0) + sentence.length / 60,
  }))
  const picked = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index)
    .map((item) => item.sentence)
    .join('')
  return picked.length > maxChars ? `${picked.slice(0, maxChars - 1)}…` : picked
}

/** 拆分导语。 */
function splitLead(content: string): { heading: string; body: string } {
  const text = flatten(content)
  if (!text) return { heading: '', body: '' }
  const sentence = text.match(/^.{12,82}?[。！？!?；;]/u)?.[0]
  if (sentence) {
    return { heading: sentence.trim(), body: text.slice(sentence.length).trim() }
  }
  if (text.length <= 82) return { heading: text, body: '' }
  return { heading: text.slice(0, 74).trim(), body: text.slice(74).trim() }
}

/** 小红书卡片标题要短；把过长标题的后半句放回正文。 */
function cutHeading(text: string, max = 28): { display: string; rest: string } {
  const colonParts = text.split(/[：:]/)
  if (colonParts.length > 1 && colonParts[0]!.length >= 8 && /[、,，]/.test(colonParts.slice(1).join('：'))) {
    return { display: colonParts[0]!.trim(), rest: colonParts.slice(1).join('：').trim() }
  }
  if (text.length <= max) return { display: text, rest: '' }
  const candidates = [
    text.split(/[：:]/)[0],
    text.split(/[，,]/)[0],
    text.split(/[；;]/)[0],
    text.split(/[、]/)[0],
  ]
  for (const candidate of candidates) {
    const value = candidate?.trim() ?? ''
    if (value.length >= 8 && value.length <= max) {
      const rest = text.slice(value.length).replace(/^[，,：:；;、\s]+/, '').trim()
      return { display: value, rest }
    }
  }
  let cut = text.slice(0, max - 1).trim()
  const lastSpace = cut.lastIndexOf(' ')
  if (lastSpace > max * 0.5) cut = cut.slice(0, lastSpace)
  return { display: `${cut}…`, rest: text.slice(cut.length).replace(/^[，,：:；;、\s]+/, '').trim() }
}

/** 规范化卡片。 */
function normalizeCard(note: Note, number: number, bookTitle: string, chapterTitle: string | null): XhsCarouselCard | null {
  const content = flatten(
    note.content
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/`([^`]+)`/g, '$1'),
  )
  if (!content) return null
  const title = flatten(note.title)
  let heading = title
  let body = ''
  if (!title || titleRepeatsContent(note)) {
    const split = splitLead(content)
    heading = split.heading
    body = split.body
  } else {
    body = content
  }
  const shortHeading = flatten(heading) || content.slice(0, 48)
  const cut = cutHeading(shortHeading, 28)
  if (cut.rest) body = [cut.rest, body].filter(Boolean).join(' ')
  if (body && body.length > 120) body = summarizeBody(body, 120)
  return {
    id: note.id,
    number,
    heading: cut.display,
    body,
    quote: note.quote ? flatten(note.quote) : null,
    role: note.role ? flatten(note.role) : null,
    tags: note.tags.slice(0, 4),
    chapterId: note.chapterId,
    chapterTitle,
    bookTitle,
  }
}

/**
 * 分章归组。
 *
 * `input.chapterId` 在这里**不做过滤**，只是被用来统计「混进了别的章节的卡片」：单章模式下
 * 调用方传的是 `[...当前章笔记, ...用户手动补充的笔记]`，补充笔记允许来自其他章节
 * （`XhsCarouselDialog` 的 supplements 就是这么用的），硬过滤会把用户主动加进来的卡片丢掉。
 * 所以 `chapterId` 的语义是「本次单章排版的主章节」，真正的按章取数由调用方的查询保证；
 * 万一调用方改成传整本书的笔记，这里会返回 `foreign` 计数，上层给出可见警告，
 * 不会再静默把别的章节的卡片混进单章输出。
 */
function contentGroups(input: PlanInput): {
  groups: Array<{ chapterTitle: string | null; notes: Note[] }>
  foreign: number
} {
  const visible = input.chapters.filter((chapter) => !chapter.hidden).sort((left, right) => left.idx - right.idx)
  const order = new Map(visible.map((chapter, index) => [chapter.id, index]))
  const titles = new Map(visible.map((chapter) => [chapter.id, chapter.title]))
  const knowledge = input.notes.filter(
    (note) => (note.kind === 'point' || note.kind === 'claim') && note.content.trim(),
  )
  const unique = new Map<string, Note>()
  for (const note of knowledge) {
    if (!unique.has(note.id)) unique.set(note.id, note)
  }
  const notes = [...unique.values()]
  if (input.scope === 'chapter') {
    const foreign = input.chapterId
      ? notes.filter((note) => note.chapterId !== null && note.chapterId !== input.chapterId).length
      : 0
    return { groups: [{ chapterTitle: input.chapterTitle ?? null, notes }], foreign }
  }
  const groups = new Map<string | null, Note[]>()
  for (const note of notes) {
    // 章节被隐藏（不在 `order` 里）的笔记整条跳过；没有章节（null / 空串）的归入「未分章」。
    // 原来这里是个 `a ? b : c ? null : null` 的嵌套三元：两个分支都返回 null，属于恒等死代码，
    // 而「章节存在但不可见」这一情况下一行的 `continue` 已经处理掉了，永远读不到。
    if (note.chapterId && !order.has(note.chapterId)) continue
    const key = note.chapterId || null
    const bucket = groups.get(key) ?? []
    bucket.push(note)
    groups.set(key, bucket)
  }
  return {
    groups: [...groups.entries()]
      .sort(([left], [right]) => {
        if (left === null) return 1
        if (right === null) return -1
        return (order.get(left) ?? 0) - (order.get(right) ?? 0)
      })
      .map(([chapterId, items]) => ({
        chapterTitle: chapterId ? titles.get(chapterId) ?? null : t('未分章'),
        notes: items,
      })),
    foreign: 0,
  }
}

/**
 * 一张卡片在内容页上的真实占用高度（含圆角内边距）。装箱（`packCards`）与绘制
 * （`drawStack`）**必须**共用这一份实现。
 *
 * 原来是两套模型，装箱一路少算：标题后间距按 8（绘制 20）、标签按 44（绘制 40）、
 * 卡片间隙按 44（绘制 24），而且完全没算上下各 26 的内边距——每张卡片少算 60px 以上。
 * 一页排 3~4 张时绘制总高会明显超过 `STACK_HEIGHT`，而
 * `y = top + Math.max(0, (bottom - top - totalHeight) / 2)` 只保证不为负、不会反向
 * 压缩内容，圆角卡片于是压到分页点（y=1332）甚至画布外（1440）。
 */
interface WrappedCard {
  headingLines: string[]
  bodyLines: string[]
}

/**
 * 一张卡的换行结果。**与 `perPage` 无关**：`buildPages` 为了把单章压进 18 页会连着试十几个
 * `perPage`，同一张卡每次都重跑一遍 `wrapLines`——而 Canvas 的 `measureText` 是这条路径上最贵的调用
 * （几百条知识点的书会放大到七万多次）。缓存由调用方持有，同一次排版里每张卡只测量一次。
 */
function wrappedLines(
  cache: Map<string, WrappedCard>,
  measure: MeasureContext,
  card: XhsCarouselCard,
): WrappedCard {
  const cached = cache.get(card.id)
  if (cached) return cached
  const lines: WrappedCard = {
    headingLines: wrapLines(measure, card.heading, CARD_TEXT_WIDTH, HEADING_SIZE, SANS, '700'),
    bodyLines: card.body ? wrapLines(measure, card.body, CARD_TEXT_WIDTH, BODY_SIZE, SANS, '400') : [],
  }
  cache.set(card.id, lines)
  return lines
}

/** 将卡片按分页规则打包为轮播页面。 */
function packCards(
  cards: XhsCarouselCard[],
  chapterTitle: string | null,
  measure: MeasureContext,
  perPage: number,
  cache: Map<string, WrappedCard>,
): XhsCarouselPage[] {
  const pages: XhsCarouselPage[] = []
  let current: XhsCarouselPart[] = []
  let used = 0
  /** 将当前累积内容收尾为一张轮播卡片。 */
  const flush = (): void => {
    if (current.length === 0) return
    pages.push({ kind: 'content', chapterTitle, parts: current })
    current = []
    used = 0
  }

  for (const card of cards) {
    if (current.length >= perPage) flush()
    const { headingLines, bodyLines } = wrappedLines(cache, measure, card)
    let cursor = 0
    let first = true
    while (first || cursor < bodyLines.length) {
      const gap = current.length > 0 ? CARD_STACK_GAP : 0
      const available = STACK_HEIGHT - used - gap
      // 批注只在「本页最终不超过 2 张」时才画。装箱时按「这一张加进去后不超过 2 张」
      // 预留：宁可多留一点空隙（本页最终有 3 张时不画批注），也不要少留导致溢出。
      const allowAnnotation = current.length + 1 <= MAX_ANNOTATION_PARTS
      /** 构造轮播页面中的单个卡片片段。 */
      const part = (bodyChunk: string[]): XhsCarouselPart => ({
        cardId: card.id,
        number: card.number,
        headingLines: first ? headingLines : [],
        bodyLines: bodyChunk,
        tags: first ? card.tags : [],
        quote: first ? card.quote ?? '' : '',
        role: first ? card.role ?? '' : '',
        continuation: !first,
      })
      // 先按行高粗算上限，再用**绘制用的同一个高度函数**逐行收紧。
      let maxBody = Math.min(bodyLines.length - cursor, Math.floor(available / BODY_LINE_HEIGHT))
      while (maxBody > 0 && stackCardHeight(part(bodyLines.slice(cursor, cursor + maxBody)), allowAnnotation) > available) {
        maxBody -= 1
      }
      if (bodyLines.length - cursor > 0 && maxBody <= 0) {
        if (current.length > 0) {
          flush()
          continue
        }
        maxBody = 1
      }
      if (current.length > 0 && maxBody < 2 && bodyLines.length - cursor >= 2) {
        flush()
        continue
      }
      const chunk = bodyLines.slice(cursor, cursor + maxBody)
      const full = part(chunk)
      current.push(full)
      used += gap + stackCardHeight(full, allowAnnotation)
      cursor += chunk.length
      first = false
      if (cursor < bodyLines.length || current.length >= perPage) flush()
    }
  }
  flush()
  return pages
}

/**
 * 精选模式：不从第一张开始按顺序截断，而是挑出更像“观点”的卡片，
 * 优先对比句、数字、问句和有标签的卡片，再按原顺序排成一条叙事线。
 */
function pickStoryCards(cards: XhsCarouselCard[], limit = 7): XhsCarouselCard[] {
  if (cards.length <= limit) return cards
  return cards
    .map((card, index) => ({ card, index, score: cardScore(card) }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, limit)
    .sort((left, right) => left.index - right.index)
    .map((entry) => entry.card)
}

/** 截断钩子文案到指定长度。 */
function clipHook(text: string, maxLength = 24): string {
  const plain = text.replace(/\s+/g, ' ').trim()
  if (plain.length <= maxLength) return plain
  const clauses = plain.split(/[，,；;]/)
  let result = ''
  for (const clause of clauses) {
    const next = result ? `${result}，${clause}` : clause
    if (next.length > maxLength) break
    result = next
  }
  if (result) return result
  return `${plain.slice(0, maxLength - 1)}…`
}

/** 从卡片中挑选封面钩子文案。 */
function coverHook(cards: XhsCarouselCard[]): string {
  if (cards.length === 0) return ''
  // `hookScore` 每算一次要跑一串正则：先给每张卡打一次分（顺带满足 `hookScore >= 3` 的门槛），
  // 再按分数排序，比较器里不再反复评分。`Array#sort` 稳定，同分顺序与逐次评分时一致。
  const ranked = cards
    .map((card) => ({ card, score: hookScore(card) }))
    .filter(
      ({ card, score }) =>
        score >= 3 && /不是|而是|与其|不如|真正|关键|本质|意味着|为什么|[？?！!]/.test(card.heading),
    )
    .sort((left, right) => right.score - left.score)
  const chosen = ranked[0]?.card
  if (!chosen) return ''
  let text = flatten(chosen.heading)
    .replace(/^第[一二三四五六七八九十百]+[章节篇][：:、\s]*/, '')
    .trim()
  const clause = text.split(/[：:]/)[0]?.trim()
  if (clause && clause.length >= 8) text = clause
  const dash = text.split(/——|—/)[0]?.trim()
  if (dash && dash.length >= 8) text = dash
  return clipHook(text).replace(/[。.]$/, '')
}

/** 根据内容生成小红书轮播整体方案。 */
export function planXhsCarousel(input: PlanInput): XhsCarouselPlan {
  const { groups, foreign: foreignNotes } = contentGroups(input)
  const cards: XhsCarouselCard[] = []
  for (const group of groups) {
    for (const note of group.notes) {
      const card = normalizeCard(note, cards.length + 1, input.bookTitle, group.chapterTitle)
      if (card) cards.push(card)
    }
  }
  const selectedCards = input.concise ? pickStoryCards(cards, 7) : cards
  // 「哪张卡属于哪一章」与 `perPage` 无关：只分组一次，组内笔记 id 先做成 `Set`，
  // 不再对每个 `perPage` 重跑一遍「组数 × 卡数 × 组内笔记数」的三重线性查找。
  const chapterCards = groups.map((group) => {
    const ids = new Set(group.notes.map((note) => note.id))
    return { chapterTitle: group.chapterTitle, cards: selectedCards.filter((card) => ids.has(card.id)) }
  })
  // 换行结果同样与 `perPage` 无关，整次排版共用一份缓存（见 `wrappedLines`）。
  const wrapped = new Map<string, WrappedCard>()
  // 小红书单篇最多 18 张；先按这个上限估算每页几张，保证字号还能看清。
  const buildPages = (perPage: number): XhsCarouselPage[] =>
    chapterCards.flatMap((group) =>
      packCards(group.cards, group.chapterTitle, input.measure, perPage, wrapped),
    )
  // 单章是发一篇小红书，必须 <= 18 张；全书可以拆成多篇，不压缩。
  let perPage = input.scope === 'book' ? 2 : Math.max(2, Math.ceil(selectedCards.length / 16))
  let contentPages = buildPages(perPage)
  if (input.scope === 'chapter') {
    while (contentPages.length > 16 && perPage < 20) {
      perPage += 1
      contentPages = buildPages(perPage)
    }
  }
  const singleCardPages = contentPages.flatMap((page) =>
    page.parts.map((part) => ({ ...page, parts: [part] })),
  )
  let effectivePages = singleCardPages.length + 2 <= 18 ? singleCardPages : contentPages
  if (input.scope === 'chapter' && effectivePages.length > 16) {
    effectivePages = effectivePages.slice(0, 16)
  }
  const chapterTitles = [...new Set(selectedCards.map((card) => card.chapterTitle).filter(Boolean))] as string[]
  const fallbackTitle =
    input.scope === 'chapter'
      ? coverHook(selectedCards) ||
        (selectedCards.length > 0
          ? `${t('这一章，我划了 ')}${selectedCards.length}${t(' 句重点')}`
          : input.chapterTitle || input.bookTitle)
      : input.bookTitle
  const title = input.title?.trim() || fallbackTitle
  const subtitle =
    input.scope === 'chapter'
      ? `${input.bookTitle}${input.author ? ` · ${input.author}` : ''}`
      : `${input.author || t('未署名')} · ${chapterTitles.length}${t(' 节')}`
  const pages: XhsCarouselPage[] = [
    { kind: 'cover', chapterTitle: null, parts: [] },
    ...effectivePages,
    { kind: 'closing', chapterTitle: null, parts: [] },
  ]
  const covered = new Set(effectivePages.flatMap((page) => page.parts.map((part) => part.cardId))).size
  const warnings: string[] = []
  if (selectedCards.length === 0) warnings.push(t('还没有核心观点卡片。'))
  if (pages.length > 18) warnings.push(`${t('共 ')}${pages.length}${t(' 页，小红书单篇最多 18 张，建议按章节生成或分多篇发布。')}`)
  if (selectedCards.length > 60) warnings.push(t('知识点较多，整套图会很长，建议按章节拆分。'))
  if (covered !== selectedCards.length) warnings.push(`${t('有 ')}${selectedCards.length - covered}${t(' 个知识点没有排进页面。')}`)
  if (foreignNotes > 0) {
    // 单句 + 占位符：拆成「有 」+ 数字 + 「 张卡片…」三段翻译在英文下语序无法表达。
    warnings.push(
      t('有 {n} 张卡片来自其他章节（单章排版通常只包含当前章）。').replace('{n}', String(foreignNotes)),
    )
  }

  return {
    scope: input.scope,
    title,
    subtitle,
    bookTitle: input.bookTitle,
    author: input.author,
    cards: selectedCards,
    pages,
    chapterTitles,
    brand: input.brand?.trim() ?? '',
    totalCards: selectedCards.length,
    coveredCards: covered,
    warnings,
  }
}

/** 创建默认的 Canvas 文本测量上下文。 */
export function defaultMeasureContext(): CanvasRenderingContext2D {
  if (typeof document === 'undefined') throw new Error(t('当前环境没有可用的 Canvas。'))
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(t('无法创建画布。'))
  return ctx
}

/** 年度报告一张内容卡在排版上的上限（封面 + 结尾之外）。 */
const YEAR_REPORT_MAX_PAGES = 9

/**
 * 年度报告复用小红书轮播管线出整套 1080×1440 卡：封面 / 内容卡各一页 / 结尾。
 *
 * 与 `planXhsCarousel` 的区别只在「卡片来源」：笔记卡要先做标题切分与摘要压缩，年度报告卡
 * 的标题和正文行在 `buildYearReport` 里已经按版式预算裁剪好，这里直接进同一套
 * `packCards` 装箱与 `renderXhsPage` 绘制，导出链路（保存/复制/发布）与轮播完全一致。
 * `overlay` 把封面/结尾的「读书笔记专属文案」换成年度报告文案，版式不动。
 */
export function planYearReportCarousel(report: YearReport, input: { brand?: string; measure: MeasureContext }): XhsCarouselPlan {
  const cover = report.slides.find((slide) => slide.kind === 'cover')
  const closing = report.slides.find((slide) => slide.kind === 'closing')
  const contentSlides = report.slides.filter((slide) => slide.kind !== 'cover' && slide.kind !== 'closing')
  const yearLabel = `${report.year} ${t('年度报告')}`
  const cards: XhsCarouselCard[] = contentSlides.map((slide, index) => cardFromSlide(slide, index + 1, yearLabel))
  const cache = new Map<string, WrappedCard>()
  // 每卡独占一页（perPage=1）：一张卡 = 一个统计区块，不把两块拼一页，
  // 6–9 张的目标页数由 `buildYearReport` 的卡数上限保证。
  const contentPages = cards.flatMap((card) => packCards([card], null, input.measure, 1, cache))
  const pages: XhsCarouselPage[] = [
    { kind: 'cover', chapterTitle: null, parts: [] },
    ...contentPages,
    { kind: 'closing', chapterTitle: null, parts: [] },
  ]
  const overlay: XhsCarouselOverlay = {
    kicker: cover?.lines[0] ?? '',
    meta: cover?.lines.slice(1).join(' · ') ?? '',
    stat: cover?.lines[2] ?? `${report.stats.cardsCreated}${t(' 条划重点')}`,
    closingHeading: closing?.heading ?? t('先收藏，再慢慢读。'),
    closingCta: closing?.lines[0] ?? t('哪一句最戳你？评论区聊聊。'),
  }
  const warnings: string[] = []
  if (cards.length === 0) warnings.push(t('这一年还没有可进报告的数据。'))
  if (pages.length > YEAR_REPORT_MAX_PAGES) {
    warnings.push(
      `${t('共 ')}${pages.length}${t(' 页，超出年度报告 ')}${YEAR_REPORT_MAX_PAGES}${t(' 张上限，长卡片被自动续页；建议精简正文行数。')}`,
    )
  }
  const covered = new Set(contentPages.flatMap((page) => page.parts.map((part) => part.cardId))).size
  return {
    scope: 'book',
    title: cover?.heading ?? yearLabel,
    subtitle: overlay.kicker ?? '',
    bookTitle: `${report.year}`,
    author: t('页边'),
    cards,
    pages,
    chapterTitles: [],
    brand: input.brand?.trim() ?? '',
    totalCards: cards.length,
    coveredCards: covered,
    warnings,
    overlay,
  }
}

/** 年度报告卡 → 轮播卡：标题/正文已是最终文案，只做空白归一与兜底。 */
function cardFromSlide(slide: YearReportSlide, number: number, bookTitle: string): XhsCarouselCard {
  const body = flatten(slide.lines.join(' '))
  const heading = flatten(slide.heading) || body.slice(0, 28)
  return {
    id: slide.id,
    number,
    heading: heading.length > 28 ? `${heading.slice(0, 27)}…` : heading,
    body,
    quote: slide.quote ? flatten(slide.quote) : null,
    role: slide.kind === 'ai' ? t('AI 生成') : null,
    tags: slide.tags.slice(0, 4),
    chapterId: null,
    chapterTitle: null,
    bookTitle,
  }
}
