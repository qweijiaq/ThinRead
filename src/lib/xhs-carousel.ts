import { t } from '../lib/i18n.js'
import type { ChapterMeta, Note } from '../../shared/types.js'

import { titleRepeatsContent } from './note-display.js'
import type { YearReport, YearReportSlide } from './year-report.js'

import {
  SHARE_SANS,
  drawTracked,
  drawTrackedRight,
  segmentText,
  type ShareTheme,
} from './share-visual.js'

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

interface MeasureContext {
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

const PAGE_WIDTH = 1080
const PAGE_HEIGHT = 1440
const LEFT = 88
const RIGHT = 88
const CONTENT_WIDTH = PAGE_WIDTH - LEFT - RIGHT
const CARD_TEXT_WIDTH = CONTENT_WIDTH - 134
/**
 * 内容页卡片堆叠区。必须与 `drawStack` 的 `top`/`bottom` 完全一致：
 * 装箱（`packCards`）与绘制用的是同一块画布空间，原来是 940 与 924 两个数，
 * 装箱能塞进去的内容绘制时已经压到分页点上了。
 */
const STACK_TOP = 300
const STACK_BOTTOM = PAGE_HEIGHT - 216
const STACK_HEIGHT = STACK_BOTTOM - STACK_TOP
const HEADING_SIZE = 42
const HEADING_LINE_HEIGHT = 58
const HEADING_GAP = 20
const BODY_SIZE = 28
const BODY_LINE_HEIGHT = 50
const TAG_BLOCK_HEIGHT = 40
const ANNOTATION_HEIGHT = 34
/** 一页里最多几张卡片时才会画「原文 / 作用」批注（`drawStack` 里同一个门槛）。 */
const MAX_ANNOTATION_PARTS = 2
/** 卡片圆角内边距：上下各一份，装箱必须算进高度。 */
const CARD_PADDING = 26
/** 同一页里两张卡片之间的间距（原装箱误用了 44）。 */
const CARD_STACK_GAP = 24

const SANS = SHARE_SANS

function flatten(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function tokenize(text: string): string[] {
  return segmentText(text)
}

function wrapLines(ctx: MeasureContext, text: string, width: number, size: number, family: string, weight: string): string[] {
  ctx.font = `${weight} ${size}px ${family}`
  const lines: string[] = []
  let line = ''
  for (const token of tokenize(flatten(text)).flatMap((part) =>
    ctx.measureText(part).width > width && part !== ' ' ? [...part] : [part],
  )) {
    if (token === ' ') {
      if (line && !line.endsWith(' ')) line += ' '
      continue
    }
    if (!line.trim() && lines.length > 0 && /^[，。！？；：、）》」』】…·,.;:!?)]$/.test(token)) {
      lines[lines.length - 1] += token
      continue
    }
    const next = line + token
    if (ctx.measureText(next).width > width && line.trim()) {
      lines.push(line.trimEnd())
      line = token
    } else {
      line = next
    }
  }
  if (line.trim()) lines.push(line.trimEnd())
  // 兜底：把仍然落在行首的标点挪回上一行。
  for (let index = 1; index < lines.length; index++) {
    while (/^[，。！？；：、）》」』】…·,.;:!?)]/.test(lines[index]!)) {
      lines[index - 1] += lines[index]![0]
      lines[index] = lines[index]!.slice(1).trimStart()
      if (!lines[index]) {
        lines.splice(index, 1)
        index--
        break
      }
    }
  }
  return lines.filter((line) => line.length > 0)
}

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
function stackCardHeight(part: XhsCarouselPart, allowAnnotation: boolean): number {
  const heading = part.headingLines.length > 0 ? part.headingLines.length * HEADING_LINE_HEIGHT + HEADING_GAP : 0
  const annotation =
    allowAnnotation && (part.quote || part.role) && part.bodyLines.length <= 3 ? ANNOTATION_HEIGHT : 0
  return (
    heading +
    part.bodyLines.length * BODY_LINE_HEIGHT +
    (part.tags.length > 0 ? TAG_BLOCK_HEIGHT : 0) +
    annotation +
    CARD_PADDING * 2
  )
}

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

/** 一条卡片作为“观点”的强度，用于精选和结尾选句。 */
function cardScore(card: XhsCarouselCard): number {
  const text = `${card.heading} ${card.body}`
  let value = 0
  if (/不是|而是|与其|不如|真正|关键|本质|意味着/.test(text)) value += 4
  if (/\d/.test(text)) value += 1
  if (/[？?]/.test(card.heading)) value += 2
  if (card.tags.length > 0) value += 1
  return value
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

/** 封面钩子：优先完整、短、口语的句子，避开技术名词罗列。 */
function hookScore(card: XhsCarouselCard): number {
  const heading = flatten(card.heading)
  let score = cardScore(card)
  if (/[？?]$/.test(heading)) score += 5
  if (heading.length >= 12 && heading.length <= 26) score += 4
  else if (heading.length < 12) score -= 2
  else if (heading.length > 34) score -= 5
  if (/、/.test(heading)) score -= 4
  if ((heading.match(/[A-Za-z]{2,}/g) ?? []).length >= 2) score -= 4
  if (/cookie|localStorage|sessionStorage|URL|JWT|HTTP|API|GET|POST|PUT|PATCH|DELETE/i.test(heading)) score -= 3
  return score
}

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

export function defaultMeasureContext(): CanvasRenderingContext2D {
  if (typeof document === 'undefined') throw new Error(t('当前环境没有可用的 Canvas。'))
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(t('无法创建画布。'))
  return ctx
}

interface FittedText {
  lines: string[]
  size: number
  lineHeight: number
  font: string
  /**
   * 是否有内容因放不下被丢掉。调用方要么像 `drawContent` 那样改用 `fitOneLine` 自行加省略号，
   * 要么直接用 `lines`——最后一行已经补过 `…`，不会再出现「句子说到一半就没了」。
   */
  truncated: boolean
}

function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  maxHeight: number,
  maxSize: number,
  minSize: number,
  lineHeightRatio: number,
  family: string,
  weight: string,
): FittedText {
  for (let size = maxSize; size >= minSize; size -= 2) {
    const lines = wrapLines(ctx, text, width, size, family, weight)
    const lineHeight = Math.round(size * lineHeightRatio)
    if (lines.length * lineHeight <= maxHeight) {
      const last = lines[lines.length - 1]?.trim() ?? ''
      if (lines.length > 1 && last.length <= 2 && size > minSize) continue
      return { lines, size, lineHeight, font: `${weight} ${size}px ${family}`, truncated: false }
    }
  }
  const size = minSize
  const lineHeight = Math.round(size * lineHeightRatio)
  const lines = wrapLines(ctx, text, width, size, family, weight)
  const maxLines = Math.max(1, Math.floor(maxHeight / lineHeight))
  const kept = lines.slice(0, maxLines)
  const truncated = lines.length > maxLines
  if (truncated && kept.length > 0) {
    // 兜底分支原来直接把超出的行 `slice` 掉，既不补省略号也不告诉调用方——导出的图片里
    // 句子就停在半句。这里至少在最后一行末尾标出截断。
    const last = kept[kept.length - 1]!.replace(/[，。；：、,.;:\s]+$/, '')
    kept[kept.length - 1] = `${last}…`
  }
  return {
    lines: kept,
    size,
    lineHeight,
    font: `${weight} ${size}px ${family}`,
    truncated,
  }
}

interface XhsPalette {
  bg: string
  ink: string
  soft: string
  muted: string
  accent: string
  accentSoft: string
  highlight: string
  line: string
  dark: boolean
}

const XHS_PALETTES: Record<XhsTheme, XhsPalette> = {
  paper: {
    bg: '#fff5e9',
    ink: '#221a15',
    soft: '#4d423a',
    muted: '#8f8074',
    accent: '#ff3b30',
    accentSoft: 'rgba(255, 59, 48, 0.10)',
    highlight: '#ffd166',
    line: 'rgba(34, 26, 21, 0.14)',
    dark: false,
  },
  ink: {
    bg: '#141110',
    ink: '#fff7ea',
    soft: '#ddcfbe',
    muted: '#9c8f80',
    accent: '#ff5470',
    accentSoft: 'rgba(255, 84, 112, 0.16)',
    highlight: '#ffd166',
    line: 'rgba(255, 247, 234, 0.16)',
    dark: true,
  },
  sage: {
    bg: '#edf2e2',
    ink: '#1c2418',
    soft: '#46543c',
    muted: '#7d8a71',
    accent: '#e4572e',
    accentSoft: 'rgba(228, 87, 46, 0.10)',
    highlight: '#f2c14e',
    line: 'rgba(28, 36, 24, 0.14)',
    dark: false,
  },
}

/** 把按行拆开的文本拼回去；中文之间不补空格，英文单词之间保留空格。 */
function joinText(lines: string[]): string {
  return lines
    .join(' ')
    .replace(/\s+([，。！？；：、）》」』】…·])/g, '$1')
    .replace(/([（《「『【])\s+/g, '$1')
    .replace(/([\u3400-\u9fff])\s+([\u3400-\u9fff])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

function paletteFor(theme: XhsTheme): XhsPalette {
  return XHS_PALETTES[theme]
}

function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: string,
): void {
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + width, y, x + width, y + height, radius)
  ctx.arcTo(x + width, y + height, x, y + height, radius)
  ctx.arcTo(x, y + height, x, y, radius)
  ctx.arcTo(x, y, x + width, y, radius)
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
}

function strokeRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: string,
): void {
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + width, y, x + width, y + height, radius)
  ctx.arcTo(x + width, y + height, x, y + height, radius)
  ctx.arcTo(x, y + height, x, y, radius)
  ctx.arcTo(x, y, x + width, y, radius)
  ctx.closePath()
  ctx.strokeStyle = color
  ctx.lineWidth = 2
  ctx.stroke()
}

function drawSticker(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  centerY: number,
  bg: string,
  ink: string,
): void {
  ctx.save()
  ctx.translate(centerX, centerY)
  ctx.rotate(-0.07)
  ctx.font = `700 24px ${SANS}`
  const width = ctx.measureText(text).width + 54
  fillRoundRect(ctx, -width / 2, -30, width, 60, 30, bg)
  ctx.fillStyle = ink
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 0, 2)
  ctx.restore()
}

function drawTopBar(
  ctx: CanvasRenderingContext2D,
  leftText: string,
  rightText: string,
  color: string,
): void {
  drawTracked(ctx, leftText, LEFT, 62, `700 20px ${SANS}`, color, 2)
  drawTrackedRight(ctx, rightText, PAGE_WIDTH - RIGHT, 62, `700 20px ${SANS}`, color, 1.4)
}

/** 分页点：常规间距 14、最小 6（再密就看不清是一颗颗点了）、点宽 9。 */
const DOT_GAP = 14
const DOT_MIN_GAP = 6
const DOT_WIDTH = 9

function drawDots(
  ctx: CanvasRenderingContext2D,
  palette: XhsPalette,
  pageIndex: number,
  total: number,
  onColor = false,
): void {
  const width = DOT_WIDTH
  const y = PAGE_HEIGHT - 108
  // 间距原来是写死 14：`totalWidth = (total - 1) * 14 + 9`，页数超过 78 就比画布还宽，
  // 两端的点被直接裁到画布外（全书方案允许页数远超 18 张，一定会触发）。这里按可用宽度
  // 收紧间距；收到最小间距仍放不下（约 150 页以上）就退化成「当前页 / 总页数」文字。
  const gap = total > 1 ? Math.min(DOT_GAP, (CONTENT_WIDTH - width) / (total - 1)) : DOT_GAP
  if (gap < DOT_MIN_GAP) {
    ctx.save()
    ctx.fillStyle = onColor ? '#fff8ef' : palette.muted
    ctx.font = `600 22px ${SANS}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(`${pageIndex + 1} / ${total}`, PAGE_WIDTH / 2, y + 2.5)
    ctx.restore()
    return
  }
  const totalWidth = Math.max(0, total - 1) * gap + width
  let x = (PAGE_WIDTH - totalWidth) / 2
  for (let index = 0; index < total; index++) {
    const color = index <= pageIndex
      ? onColor
        ? '#fff8ef'
        : palette.accent
      : onColor
        ? 'rgba(255, 248, 239, 0.32)'
        : palette.line
    fillRoundRect(ctx, x, y, width, 5, 2.5, color)
    x += gap
  }
}

function drawSpine(ctx: CanvasRenderingContext2D, color: string): void {
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 16, PAGE_HEIGHT)
}

function drawGhost(ctx: CanvasRenderingContext2D, text: string, palette: XhsPalette): void {
  ctx.save()
  ctx.globalAlpha = palette.dark ? 0.045 : 0.04
  ctx.fillStyle = palette.accent
  ctx.font = `800 300px ${SANS}`
  ctx.textAlign = 'right'
  ctx.fillText(text, PAGE_WIDTH - RIGHT + 24, 318)
  ctx.restore()
  ctx.textAlign = 'left'
}

function drawTagPills(
  ctx: CanvasRenderingContext2D,
  tags: string[],
  x: number,
  y: number,
  palette: XhsPalette,
  maxWidth = CONTENT_WIDTH,
): void {
  let cursor = x
  for (const tag of tags.slice(0, 3)) {
    ctx.font = `600 17px ${SANS}`
    const width = ctx.measureText(tag).width + 30
    if (cursor + width > x + maxWidth) break
    fillRoundRect(ctx, cursor, y, width, 36, 18, palette.accentSoft)
    ctx.fillStyle = palette.accent
    ctx.textBaseline = 'middle'
    ctx.fillText(tag, cursor + 15, y + 19)
    ctx.textBaseline = 'top'
    cursor += width + 10
  }
}

function drawFooter(
  ctx: CanvasRenderingContext2D,
  palette: XhsPalette,
  brand = '',
  onColor = false,
): void {
  ctx.fillStyle = onColor ? 'rgba(255, 248, 239, 0.72)' : palette.muted
  ctx.font = `600 18px ${SANS}`
  ctx.fillText('页边 · ThinRead', LEFT, PAGE_HEIGHT - 58)
  if (brand.trim()) {
    ctx.textAlign = 'right'
    ctx.fillText(brand.trim().slice(0, 28), PAGE_WIDTH - RIGHT, PAGE_HEIGHT - 58)
    ctx.textAlign = 'left'
  }
}

function drawCover(ctx: CanvasRenderingContext2D, plan: XhsCarouselPlan, palette: XhsPalette, total: number): void {
  const ground = palette.dark ? '#171210' : palette.accent
  const ink = '#fff8ef'
  ctx.fillStyle = ground
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT)
  drawSpine(ctx, palette.highlight)

  ctx.save()
  ctx.globalAlpha = palette.dark ? 0.08 : 0.12
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.arc(PAGE_WIDTH - 70, PAGE_HEIGHT - 240, 360, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  drawTopBar(ctx, '页边 · 读书笔记', `${total}${t(' 页')}`, 'rgba(255, 248, 239, 0.78)')

  const chapterLine =
    plan.overlay?.kicker ??
    (plan.scope === 'chapter'
      ? plan.cards[0]?.chapterTitle ?? ''
      : t('整本书的读书笔记'))
  if (chapterLine && chapterLine !== plan.title) {
    ctx.globalAlpha = 0.82
    drawTracked(ctx, chapterLine, LEFT, 196, `600 23px ${SANS}`, ink, 1.4)
    ctx.globalAlpha = 1
  }

  const title = fitText(ctx, plan.title, CONTENT_WIDTH, 560, 106, 58, 1.14, SANS, '800')
  const titleTop = 252
  ctx.font = title.font
  title.lines.forEach((line, index) => {
    const tail = title.lines.length === 1 ? line.match(/^(.*?)(\d[\s\S]*)$/) : null
    if (tail) {
      ctx.fillStyle = ink
      ctx.fillText(tail[1]!, LEFT, titleTop)
      ctx.fillStyle = palette.highlight
      ctx.fillText(tail[2]!, LEFT + ctx.measureText(tail[1]!).width, titleTop)
      return
    }
    ctx.fillStyle =
      title.lines.length > 1 && index === title.lines.length - 1 ? palette.highlight : ink
    ctx.fillText(line, LEFT, titleTop + index * title.lineHeight)
  })
  const titleBottom = titleTop + title.lines.length * title.lineHeight

  ctx.fillStyle = palette.highlight
  ctx.fillRect(LEFT, titleBottom + 28, 190, 10)

  const meta = plan.overlay?.meta ?? `《${plan.bookTitle}》${plan.author ? ` · ${plan.author}` : ''}`
  ctx.globalAlpha = 0.86
  ctx.font = `500 27px ${SANS}`
  ctx.fillStyle = ink
  ctx.fillText(meta, LEFT, titleBottom + 66)
  ctx.globalAlpha = 1

  const noteSource = plan.cards
    .filter(
      (card) =>
        card.heading !== plan.title &&
        card.heading.length >= 10 &&
        card.heading.length <= 30 &&
        !/[A-Za-z0-9、；;]/.test(card.heading),
    )
    .sort((left, right) => hookScore(right) - hookScore(left))[0]
  const noteTop = titleBottom + 150
  if (noteSource && noteTop + 190 < PAGE_HEIGHT - 400) {
    const width = CONTENT_WIDTH - 120
    const height = 178
    const noteText = noteSource.heading.replace(/[；;，,。.\s]+$/, '')
    const note = fitText(ctx, noteText, width - 56, 92, 34, 24, 1.3, SANS, '700')
    ctx.save()
    ctx.translate(LEFT + width / 2, noteTop + height / 2)
    ctx.rotate(-0.025)
    fillRoundRect(ctx, -width / 2, -height / 2, width, height, 22, '#fff8ef')
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    drawTracked(ctx, t('P.S. 这句我划了线'), -width / 2 + 28, -height / 2 + 28, `700 18px ${SANS}`, ground, 1.8)
    ctx.fillStyle = '#221a15'
    ctx.font = note.font
    note.lines.forEach((line, index) => ctx.fillText(line, -width / 2 + 28, -height / 2 + 70 + index * note.lineHeight))
    ctx.restore()
  }

  drawSticker(ctx, t('建议收藏'), PAGE_WIDTH - RIGHT - 96, PAGE_HEIGHT - 470, ink, ground)

  fillRoundRect(ctx, LEFT, PAGE_HEIGHT - 360, CONTENT_WIDTH, 220, 28, 'rgba(255, 248, 239, 0.14)')
  strokeRoundRect(ctx, LEFT, PAGE_HEIGHT - 360, CONTENT_WIDTH, 220, 28, 'rgba(255, 248, 239, 0.22)')
  ctx.fillStyle = ink
  ctx.font = `800 52px ${SANS}`
  ctx.fillText(plan.overlay?.stat ?? `${plan.totalCards}${t(' 条划重点')}`, LEFT + 40, PAGE_HEIGHT - 300)
  ctx.globalAlpha = 0.78
  ctx.font = `500 25px ${SANS}`
  ctx.fillText(`${total}${t(' 页 · 向右滑 →')}`, LEFT + 40, PAGE_HEIGHT - 228)
  ctx.globalAlpha = 1

  drawDots(ctx, palette, 0, total, true)
  drawFooter(ctx, palette, plan.brand, true)
}

function drawHighlightedLines(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  x: number,
  y: number,
  size: number,
  lineHeight: number,
  font: string,
  phrase: string,
  palette: XhsPalette,
  color: string,
): void {
  ctx.font = font
  lines.forEach((line, index) => {
    const hit = phrase ? line.indexOf(phrase) : -1
    if (hit >= 0) {
      const prefix = line.slice(0, hit)
      ctx.save()
      ctx.globalAlpha = palette.dark ? 0.2 : 0.36
      ctx.fillStyle = palette.highlight
      ctx.fillRect(
        x + ctx.measureText(prefix).width - 3,
        y + index * lineHeight + size * 0.12,
        ctx.measureText(phrase).width + 6,
        size * 1.06,
      )
      ctx.restore()
    }
    ctx.fillStyle = color
    ctx.fillText(line, x, y + index * lineHeight)
  })
}

function fitOneLine(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  font: string,
): string {
  ctx.font = font
  if (ctx.measureText(text).width <= width) return text
  let end = text.length
  while (end > 0 && ctx.measureText(`${text.slice(0, end).trimEnd()}…`).width > width) end -= 1
  return `${text.slice(0, end).trimEnd()}…`
}

function highlightTerm(part: XhsCarouselPart): string {
  const text = joinText(part.bodyLines)
  const tag = part.tags.find((item) => item.length >= 3 && text.includes(item))
  if (tag) return tag
  const contrast = text.match(/而是([^，。！？；]{2,12})/)
  return contrast ? contrast[1]!.trim() : ''
}

function drawFeature(
  ctx: CanvasRenderingContext2D,
  page: XhsCarouselPage,
  palette: XhsPalette,
): void {
  const part = page.parts[0]!
  const top = 300
  const bottom = PAGE_HEIGHT - 216
  const padding = 40
  const chip = 74

  const headingText = joinText(part.headingLines)
  const bodyText = joinText(part.bodyLines)
  const heading = fitText(ctx, headingText, CONTENT_WIDTH - padding * 2, 300, 64, 40, 1.32, SANS, '800')
  const body = bodyText
    ? fitText(ctx, bodyText, CONTENT_WIDTH - padding * 2, 420, 38, 26, 1.68, SANS, '400')
    : null
  const headingHeight = heading.lines.length * heading.lineHeight
  const bodyHeight = body ? body.lines.length * body.lineHeight : 0
  const tagsHeight = part.tags.length > 0 ? 46 : 0
  const contentHeight = chip + 34 + headingHeight + 30 + bodyHeight + tagsHeight
  const cardHeight = Math.max(520, contentHeight + padding * 2)
  const cardTop = top + Math.max(0, (bottom - top - cardHeight) / 2)
  const surface = palette.dark ? 'rgba(255, 247, 234, 0.035)' : 'rgba(34, 26, 21, 0.035)'

  fillRoundRect(ctx, LEFT, cardTop, CONTENT_WIDTH, cardHeight, 28, surface)
  strokeRoundRect(ctx, LEFT, cardTop, CONTENT_WIDTH, cardHeight, 28, palette.line)

  let y = cardTop + padding
  fillRoundRect(ctx, LEFT + padding, y, chip, chip, 20, palette.accent)
  ctx.fillStyle = palette.dark ? '#1a1210' : '#fff8ef'
  ctx.font = `800 28px ${SANS}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(part.number).padStart(2, '0'), LEFT + padding + chip / 2, y + chip / 2 + 1)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  drawTracked(ctx, t('划重点'), LEFT + padding + chip + 24, y + 24, `700 22px ${SANS}`, palette.muted, 2)
  y += chip + 34

  ctx.fillStyle = palette.ink
  ctx.font = heading.font
  heading.lines.forEach((line, index) => ctx.fillText(line, LEFT + padding, y + index * heading.lineHeight))
  y += headingHeight + 30

  if (body) {
    drawHighlightedLines(
      ctx,
      body.lines,
      LEFT + padding,
      y,
      body.size,
      body.lineHeight,
      body.font,
      highlightTerm(part),
      palette,
      palette.soft,
    )
    y += bodyHeight
  }

  if (part.tags.length > 0) {
    drawTagPills(ctx, part.tags, LEFT + padding, y + 18, palette, CONTENT_WIDTH - padding * 2)
  }
}

function drawStack(
  ctx: CanvasRenderingContext2D,
  page: XhsCarouselPage,
  palette: XhsPalette,
): void {
  const parts = page.parts
  const top = STACK_TOP
  const bottom = STACK_BOTTOM
  const gap = CARD_STACK_GAP
  const padding = CARD_PADDING
  // 高度模型与 packCards 共用 `stackCardHeight`，不再各算一套。
  const allowAnnotation = parts.length <= MAX_ANNOTATION_PARTS
  const cardHeight = (part: XhsCarouselPart): number => stackCardHeight(part, allowAnnotation)
  const totalHeight =
    parts.reduce((sum, part) => sum + cardHeight(part), 0) + Math.max(0, parts.length - 1) * gap
  let y = top + Math.max(0, (bottom - top - totalHeight) / 2)
  const surface = palette.dark ? 'rgba(255, 247, 234, 0.035)' : 'rgba(34, 26, 21, 0.035)'

  parts.forEach((part) => {
    const height = cardHeight(part)
    fillRoundRect(ctx, LEFT, y, CONTENT_WIDTH, height, 24, surface)
    strokeRoundRect(ctx, LEFT, y, CONTENT_WIDTH, height, 24, palette.line)

    const chip = 58
    fillRoundRect(ctx, LEFT + padding, y + padding, chip, chip, 16, palette.accent)
    ctx.fillStyle = palette.dark ? '#1a1210' : '#fff8ef'
    ctx.font = `800 23px ${SANS}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(part.number).padStart(2, '0'), LEFT + padding + chip / 2, y + padding + chip / 2 + 1)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'

    const textX = LEFT + padding + chip + 24
    let cursor = y + padding
    if (part.headingLines.length > 0) {
      ctx.fillStyle = palette.ink
      ctx.font = `700 ${HEADING_SIZE}px ${SANS}`
      part.headingLines.forEach((line, lineIndex) => {
        ctx.fillText(line, textX, cursor + lineIndex * HEADING_LINE_HEIGHT)
      })
      cursor += part.headingLines.length * HEADING_LINE_HEIGHT + 18
    }
    if (part.bodyLines.length > 0) {
      drawHighlightedLines(
        ctx,
        part.bodyLines,
        textX,
        cursor,
        BODY_SIZE,
        BODY_LINE_HEIGHT,
        `400 ${BODY_SIZE}px ${SANS}`,
        highlightTerm(part),
        palette,
        palette.soft,
      )
      cursor += part.bodyLines.length * BODY_LINE_HEIGHT
    }
    if (allowAnnotation && part.bodyLines.length <= 3) {
      const label = part.role ? t('作用') : part.quote ? t('原文') : ''
      const annotation = part.role
        ? part.role
        : part.quote
          ? `“${part.quote.replace(/[。.]$/, '')}”`
          : ''
      if (annotation) {
        drawTracked(ctx, label, textX, cursor + 10, `700 14px ${SANS}`, palette.accent, 1.8)
        const line = fitOneLine(ctx, annotation, CARD_TEXT_WIDTH - 44, `400 19px ${SANS}`)
        ctx.fillStyle = palette.muted
        ctx.font = `400 19px ${SANS}`
        ctx.fillText(line, textX + 44, cursor + 8)
        cursor += 32
      }
    }
    if (part.tags.length > 0) {
      drawTagPills(ctx, part.tags, textX, cursor + 10, palette, CARD_TEXT_WIDTH)
    }
    y += height + gap
  })
}

function drawContent(
  ctx: CanvasRenderingContext2D,
  plan: XhsCarouselPlan,
  page: XhsCarouselPage,
  pageIndex: number,
  total: number,
  palette: XhsPalette,
): void {
  ctx.fillStyle = palette.bg
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT)
  drawSpine(ctx, palette.accent)
  drawGhost(ctx, String(page.parts[0]?.number ?? pageIndex + 1).padStart(2, '0'), palette)

  drawTopBar(
    ctx,
    '页边 · 读书笔记',
    `${String(pageIndex + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`,
    palette.muted,
  )

  const chapter = page.chapterTitle ?? plan.title
  const header = fitText(ctx, chapter, CONTENT_WIDTH - 60, 52, 34, 23, 1.22, SANS, '800')
  ctx.fillStyle = palette.accent
  ctx.fillRect(LEFT, 158, 8, 38)
  ctx.fillStyle = palette.ink
  // 页头只画一行（下面紧接《书名》），`fitText` 在最小字号下仍放不下时会丢掉后面的行；
  // 用同一字号再过一遍 `fitOneLine`：放不下就补 `…`，长章节名不再「说到一半就没了」。
  ctx.fillText(fitOneLine(ctx, chapter, CONTENT_WIDTH - 60, header.font), LEFT + 26, 156)
  ctx.fillStyle = palette.muted
  ctx.font = `600 18px ${SANS}`
  ctx.fillText(`《${plan.bookTitle}》`, LEFT + 26, 206)

  ctx.fillStyle = palette.line
  ctx.fillRect(LEFT, 252, CONTENT_WIDTH, 1)

  if (page.parts.length === 1) drawFeature(ctx, page, palette)
  else drawStack(ctx, page, palette)

  drawDots(ctx, palette, pageIndex, total)
  drawFooter(ctx, palette, plan.brand)
}

/** 结尾金句更看重“人话”和反差，而不是信息量。 */
function closingScore(card: XhsCarouselCard): number {
  let score = 0
  if (/不是|而是|真正|关键|本质|意味着|与其|不如/.test(card.heading)) score += 6
  if (/[？?]$/.test(card.heading)) score += 3
  if (card.heading.length >= 10 && card.heading.length <= 30) score += 2
  if (/\d/.test(card.heading)) score -= 2
  return score
}

function drawClosing(ctx: CanvasRenderingContext2D, plan: XhsCarouselPlan, palette: XhsPalette, total: number): void {
  const ground = palette.dark ? '#171210' : palette.accent
  const ink = '#fff8ef'
  ctx.fillStyle = ground
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT)
  drawSpine(ctx, palette.highlight)

  ctx.save()
  ctx.globalAlpha = palette.dark ? 0.08 : 0.12
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.arc(120, PAGE_HEIGHT - 220, 330, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  drawTopBar(ctx, '页边 · 读书笔记', `LAST / ${String(total).padStart(2, '0')}`, 'rgba(255, 248, 239, 0.78)')
  ctx.globalAlpha = 0.82
  drawTracked(ctx, t('LAST PAGE / 先收藏'), LEFT, 190, `700 22px ${SANS}`, ink, 2.2)
  ctx.globalAlpha = 1

  const title = fitText(ctx, plan.overlay?.closingHeading ?? t('先收藏，再慢慢读。'), CONTENT_WIDTH, 240, 82, 54, 1.16, SANS, '800')
  ctx.fillStyle = ink
  ctx.font = title.font
  title.lines.forEach((line, index) => ctx.fillText(line, LEFT, 240 + index * title.lineHeight))
  const titleBottom = 240 + title.lines.length * title.lineHeight

  ctx.fillStyle = palette.highlight
  ctx.fillRect(LEFT, titleBottom + 26, 170, 10)

  const takeaway =
    plan.cards
      .filter(
        (card) =>
          card.heading.length >= 8 &&
          card.heading.length <= 40 &&
          !/[A-Za-z]{2,}/.test(card.heading),
      )
      .sort((left, right) => closingScore(right) - closingScore(left))[0] ?? plan.cards[plan.cards.length - 1]
  let ctaTop = 858
  if (takeaway) {
    const quoteText = takeaway.heading.replace(/[。.]$/, '')
    const quote = fitText(ctx, quoteText, CONTENT_WIDTH - 72, 176, 42, 28, 1.42, SANS, '700')
    const cardHeight = 150 + quote.lines.length * quote.lineHeight
    fillRoundRect(ctx, LEFT, 520, CONTENT_WIDTH, cardHeight, 28, 'rgba(255, 248, 239, 0.14)')
    strokeRoundRect(ctx, LEFT, 520, CONTENT_WIDTH, cardHeight, 28, 'rgba(255, 248, 239, 0.22)')
    ctx.globalAlpha = 0.76
    drawTracked(ctx, t('最想留给你的一句'), LEFT + 36, 548, `700 19px ${SANS}`, ink, 2)
    ctx.globalAlpha = 1
    ctx.fillStyle = ink
    ctx.font = quote.font
    quote.lines.forEach((line, index) => ctx.fillText(line, LEFT + 36, 586 + index * quote.lineHeight))
    ctaTop = 520 + cardHeight + 56
  }

  ctx.fillStyle = ink
  ctx.font = `700 30px ${SANS}`
  ctx.fillText(plan.overlay?.closingCta ?? t('哪一句最戳你？评论区聊聊。'), LEFT, ctaTop)
  ctx.globalAlpha = 0.72
  ctx.font = `500 20px ${SANS}`
  ctx.fillText(
    plan.scope === 'chapter'
      ? `${plan.bookTitle}${takeaway?.chapterTitle ? ` · ${takeaway.chapterTitle}` : ''}`
      : `${plan.bookTitle} · ${plan.author || t('未署名')}`,
    LEFT,
    ctaTop + 50,
  )
  ctx.globalAlpha = 1

  drawDots(ctx, palette, total - 1, total, true)
  drawFooter(ctx, palette, plan.brand, true)
}

export function renderXhsPage(
  canvas: HTMLCanvasElement,
  plan: XhsCarouselPlan,
  pageIndex: number,
  theme: XhsTheme,
): void {
  canvas.width = PAGE_WIDTH
  canvas.height = PAGE_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(t('无法创建画布。'))
  ctx.textBaseline = 'top'
  const palette = paletteFor(theme)
  const page = plan.pages[pageIndex]
  if (!page) throw new Error(t('页面不存在。'))
  if (page.kind === 'cover') drawCover(ctx, plan, palette, plan.pages.length)
  else if (page.kind === 'closing') drawClosing(ctx, plan, palette, plan.pages.length)
  else drawContent(ctx, plan, page, pageIndex, plan.pages.length, palette)
}

export function xhsPageFilename(plan: XhsCarouselPlan, pageIndex: number, prefix?: string): string {
  const page = plan.pages[pageIndex]
  const number = String(pageIndex + 1).padStart(2, '0')
  const title = (page?.kind === 'cover' ? t('封面') : page?.kind === 'closing' ? t('结尾') : page?.chapterTitle ?? t('知识点'))
    .replace(/[\\/:*?"<>|#%{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16)
  return `${prefix ?? t('页边-')}${number}-${title || t('小红书')}.png`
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
