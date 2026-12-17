import { t } from '../lib/i18n.js'
import { getReadingSummary } from './reading-stats.js'

import {
  SHARE_MONO,
  SHARE_SANS,
  SHARE_SERIF,
  drawAccentRule,
  drawHairline,
  drawMasthead,
  drawEmphasizedLines,
  findKeyPhrase,
  drawGhostNumber,
  drawTracked,
  drawTrackedRight,
  paintSharePage,
  segmentText,
  sharePalette as paletteFor,
  type SharePalette,
  type ShareTheme,
} from './share-visual.js'

export type { ShareTheme } from './share-visual.js'

export type ShareTemplate = 'quote' | 'knowledge' | 'condensed' | 'book' | 'deck' | 'badge'
export type ShareRatio = 'portrait' | 'square'


export interface ShareNote {
  id: string
  title: string
  content: string
  quote: string | null
  tags: string[]
  bookTitle: string
  chapterTitle: string | null
  kind: string
}

export interface ShareBook {
  title: string
  author: string
  chapterCount: number
  noteCount: number
  /**
   * 真实知识点数量。`cards` 受版式限制会被截断（最多 3 张），
   * 统计数字必须用它而不是 `cards.length`，否则分享图会把知识点数写成被截断后的值。
   */
  pointCount?: number
  cards: Array<{ title: string; content: string }>
}

export interface ShareCardInput {
  template: ShareTemplate
  theme: ShareTheme
  ratio: ShareRatio
  title: string
  body: string
  quote: string
  source: string
  tags: string[]
  hideSource: boolean
  hideTags: boolean
  book: ShareBook | null
  deck: ShareNote[] | null
  points?: string[] | null
  brand?: string
}

type Palette = SharePalette

/** 返回分享卡片的主题配色。 */
export function sharePalette(theme: ShareTheme): SharePalette {
  return paletteFor(theme)
}

const SERIF = SHARE_SERIF
const SANS = SHARE_SANS
const MONO = SHARE_MONO

/**
 * 文案必须**渲染时**求值：`t()` 读的是 i18n 模块里可变的 `locale`（src/lib/i18n.ts），
 * 顶层求值只会在模块首次 import 时算一次；用户运行时 `setLocale()` 切换语言后本模块
 * 不会被重新 import，卡片页眉的模板名会永远停在首次加载时的语言（英文界面仍显示中文）。
 */
const TEMPLATE_KICKER: Record<ShareTemplate, () => string> = {
  quote: () => t('QUOTE / 原文摘录'),
  knowledge: () => t('IDEA / 观点'),
  condensed: () => t('DIGEST / 改写'),
  book: () => t('BOOK / 整本书'),
  deck: () => t('EXCERPTS / 摘录集'),
  badge: () => t('MILESTONE / 里程碑'),
}

const MARGIN = 88
const HEADER_TOP = 64
/** 「读薄」版正文最多几条支持条目（主角之外）。 */
const MAX_REST_POINTS = 3
/** 画布底部留白：幽灵序号（height-176）、字数行（height-160）与页脚都要占位。 */
const CONTENT_BOTTOM_RESERVE = 260

/** 转换为纯文本文本。 */
function toPlainText(markdown: string): string {
  return markdown
    // 围栏语言标记不只是小写字母：```JSON、```c++、```objective-c 原来会留下语言名。
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[\w+#.-]*\n?/g, ''))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    // 强调标记必须**成对**且两侧非空白：原来的 `(\*|_)(.*?)\1` 会把单词里的下划线和
    // 独立的星号一并吃掉（`foo_bar_baz` → `foo_barbaz`、`2 * 3 * 4` → `2 3 4`），
    // 而这些输入全部来自用户笔记/原文，属于内容损坏。
    .replace(/(^|[^\w*])\*\*(?!\s)([^*]+?)(?<!\s)\*\*/g, '$1$2')
    .replace(/(^|[^\w_])__(?!\s)([^_]+?)(?<!\s)__/g, '$1$2')
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*/g, '$1$2')
    .replace(/(^|[^\w_])_(?!\s)([^_\n]+?)(?<!\s)_/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^-{3,}$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 从文本中提取指定数量的要点句。 */
export function keyPoints(text: string, limit: number): string[] {
  const plain = toPlainText(text)
  const sentences = plain
    .split(/(?<=[。！？!?])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.replace(/\s/g, '').length >= 12)
  if (sentences.length <= 1) return [plain]
  const scored = sentences.map((sentence, index) => ({
    sentence,
    index,
    score:
      (/(不是|而是|真正|关键|方法|本质|应该|所以|只有|意味着)/.test(sentence) ? 2 : 0) +
      Math.min(sentence.length / 60, 1),
  }))
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .sort((a, b) => a.index - b.index)
    .map((item) => item.sentence)
}

/** 将文本切分为分词片段。 */
function tokenize(text: string): string[] {
  return segmentText(text)
}

/** 去掉「读薄：」「知识点：」这类内部前缀，让标题像一篇文章的标题。 */
function cleanShareTitle(title: string): string {
  return toPlainText(title)
    .replace(/^(读薄稿?|改写稿?|知识点|摘要|整本书|读书笔记|笔记)[：:]\s*/, '')
    .trim()
}

/** 按画布宽度将文本自动换行。 */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  const tokens = tokenize(text.replace(/\s+/g, ' ').trim()).flatMap((token) =>
    ctx.measureText(token).width > maxWidth && token !== ' ' ? [...token] : [token],
  )
  for (const token of tokens) {
    if (token === ' ') {
      if (line && !line.endsWith(' ')) line += ' '
      continue
    }
    if (!line.trim() && lines.length > 0 && /^[，。！？；：、）》」』】…·,.;:!?)]$/.test(token)) {
      lines[lines.length - 1] += token
      continue
    }
    const next = line + token
    if (ctx.measureText(next).width > maxWidth && line.trim()) {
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
  return lines
}

interface FittedBlock {
  lines: string[]
  size: number
  lineHeight: number
  font: string
}

/** 适配块。 */
function fitBlock(
  ctx: CanvasRenderingContext2D,
  text: string,
  options: {
    width: number
    maxHeight: number
    maxSize: number
    minSize: number
    lineHeight: number
    family: string
    weight: string
  },
): FittedBlock {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  for (let size = options.maxSize; size >= options.minSize; size -= 2) {
    ctx.font = `${options.weight} ${size}px ${options.family}`
    const lines = wrapText(ctx, normalized, options.width)
    const lineHeight = Math.round(size * options.lineHeight)
    if (lines.length * lineHeight <= options.maxHeight) {
      const last = lines[lines.length - 1]?.trim() ?? ''
      if (lines.length > 1 && last.length <= 2 && size > options.minSize) continue
      return { lines, size, lineHeight, font: `${options.weight} ${size}px ${options.family}` }
    }
  }
  const size = options.minSize
  ctx.font = `${options.weight} ${size}px ${options.family}`
  const lineHeight = Math.round(size * options.lineHeight)
  const maxLines = Math.max(1, Math.floor(options.maxHeight / lineHeight))
  const lines = wrapText(ctx, normalized, options.width).slice(0, maxLines)
  if (lines.length === maxLines && lines.length > 0) {
    lines[maxLines - 1] = `${lines[maxLines - 1]!.replace(/[，。；、,.;:]?$/, '')}…`
  }
  return { lines, size, lineHeight, font: `${options.weight} ${size}px ${options.family}` }
}

/** 绘制行。 */
function drawLines(
  ctx: CanvasRenderingContext2D,
  block: FittedBlock,
  x: number,
  y: number,
  color: string,
): number {
  ctx.font = block.font
  ctx.fillStyle = color
  block.lines.forEach((line, index) => {
    ctx.fillText(line, x, y + index * block.lineHeight)
  })
  return block.lines.length * block.lineHeight
}

/** 绘制页脚。 */
function drawFooter(
  ctx: CanvasRenderingContext2D,
  input: ShareCardInput,
  palette: Palette,
  width: number,
  height: number,
  showSource = true,
): void {
  const left = MARGIN
  const right = width - MARGIN
  drawHairline(ctx, palette, left, right, height - 108)
  const source = showSource && !input.hideSource ? input.source.trim() : ''
  if (source) {
    const fitted = fitBlock(ctx, source, {
      width: Math.max(200, right - left - 180),
      maxHeight: 24,
      maxSize: 15,
      minSize: 13,
      lineHeight: 1.35,
      family: SANS,
      weight: '400',
    })
    ctx.fillStyle = palette.muted
    ctx.font = fitted.font
    ctx.fillText(fitted.lines[0] ?? '', left, height - 80)
  }
  const tags = input.hideTags ? [] : input.tags.slice(0, 4).filter(Boolean)
  if (tags.length > 0) {
    drawTracked(ctx, tags.join('   ·   '), left, height - 50, `500 10px ${SANS}`, palette.muted, 1.6)
  }
  const brand = input.brand?.trim() ?? ''
  if (brand) {
    drawTrackedRight(ctx, brand.slice(0, 40), right, height - 50, `500 10px ${SANS}`, palette.muted, 1.6)
  }
}

/** 绘制引用。 */
function drawQuote(
  ctx: CanvasRenderingContext2D,
  input: ShareCardInput,
  palette: Palette,
  width: number,
  height: number,
): void {
  const left = MARGIN
  const right = width - MARGIN
  const contentWidth = right - left
  const compact = height < 1200
  const quoteText = toPlainText(input.quote || input.body || input.title)
  const quoteBlock = fitBlock(ctx, quoteText, {
    width: contentWidth,
    maxHeight: compact ? 430 : 560,
    maxSize: compact ? 56 : 68,
    minSize: compact ? 34 : 40,
    lineHeight: 1.44,
    family: SERIF,
    weight: '500',
  })
  const titleText = input.title.trim() ? toPlainText(input.title) : ''
  const titleBlock = titleText
    ? fitBlock(ctx, titleText, {
        width: contentWidth,
        maxHeight: 60,
        maxSize: 20,
        minSize: 16,
        lineHeight: 1.45,
        family: SANS,
        weight: '500',
      })
    : null
  const sourceText = input.hideSource ? '' : input.source.trim()
  const sourceBlock = sourceText
    ? fitBlock(ctx, sourceText, {
        width: contentWidth,
        maxHeight: 48,
        maxSize: 15,
        minSize: 13,
        lineHeight: 1.45,
        family: SANS,
        weight: '400',
      })
    : null
  const quoteHeight = quoteBlock.lines.length * quoteBlock.lineHeight
  const titleHeight = titleBlock ? titleBlock.lines.length * titleBlock.lineHeight : 0
  const sourceHeight = sourceBlock ? sourceBlock.lines.length * sourceBlock.lineHeight : 0
  const attrHeight = titleHeight + sourceHeight + (titleHeight ? 8 : 0)
  const totalHeight = quoteHeight + (attrHeight ? 40 + attrHeight : 0)
  const contentTop = compact ? 150 : 160
  const contentBottom = height - 150
  const top = contentTop + Math.max(0, (contentBottom - contentTop - totalHeight) / 2)

  drawAccentRule(ctx, palette, left, top - 48, 34, 2)
  drawEmphasizedLines(
    ctx,
    quoteBlock.lines,
    left,
    top,
    quoteBlock.lineHeight,
    quoteBlock.font,
    findKeyPhrase(quoteText),
    palette,
    palette.ink,
  )

  if (attrHeight > 0) {
    let y = top + quoteHeight + 40
    drawHairline(ctx, palette, left, left + 56, y)
    y += 24
    if (titleBlock) {
      y += drawLines(ctx, titleBlock, left, y, palette.soft) + 8
    }
    if (sourceBlock) {
      drawLines(ctx, sourceBlock, left, y, palette.muted)
    }
  }
  drawFooter(ctx, input, palette, width, height, false)
}

/** 绘制知识。 */
function drawKnowledge(
  ctx: CanvasRenderingContext2D,
  input: ShareCardInput,
  palette: Palette,
  width: number,
  height: number,
): void {
  const left = MARGIN
  const right = width - MARGIN
  const contentWidth = right - left
  const compact = height < 1200
  const kicker = input.source.split(' · ')[0]?.trim()

  const titleBlock = fitBlock(ctx, cleanShareTitle(input.title || input.body), {
    width: contentWidth,
    maxHeight: compact ? 280 : 380,
    maxSize: compact ? 60 : 72,
    minSize: 36,
    lineHeight: 1.32,
    family: SERIF,
    weight: '500',
  })
  const hasBody = input.body.trim() && input.body.trim() !== input.title.trim()
  const titleHeight = titleBlock.lines.length * titleBlock.lineHeight
  const bodyBlock = hasBody
    ? fitBlock(ctx, toPlainText(input.body), {
        width: contentWidth - 30,
        maxHeight: Math.max(120, height - 330 - titleHeight - 77),
        maxSize: compact ? 30 : 34,
        minSize: 21,
        lineHeight: 1.85,
        family: SERIF,
        weight: '400',
      })
    : null
  const bodyHeight = bodyBlock ? bodyBlock.lines.length * bodyBlock.lineHeight : 0
  const totalHeight = titleHeight + 28 + 3 + 46 + bodyHeight
  const contentTop = compact ? 150 : 160
  const contentBottom = height - 154
  const top = contentTop + Math.max(0, (contentBottom - contentTop - totalHeight) / 2)

  if (kicker) {
    drawTracked(ctx, kicker, left, top - 38, `500 11px ${SANS}`, palette.muted, 1.8)
  }
  const titleUsed = drawLines(ctx, titleBlock, left, top, palette.ink)
  let y = top + titleUsed + 26
  drawAccentRule(ctx, palette, left, y, 40, 2)
  y += 40
  if (bodyBlock) {
    drawEmphasizedLines(
      ctx,
      bodyBlock.lines,
      left,
      y,
      bodyBlock.lineHeight,
      bodyBlock.font,
      findKeyPhrase(input.body),
      palette,
      palette.soft,
    )
  }
  drawFooter(ctx, input, palette, width, height)
}

type PointKind = 'contrast' | 'method' | 'question' | 'number' | 'idea'

/** 同 `TEMPLATE_KICKER`：模块顶层求值会让知识点标签在切换语言后不再更新。 */
const POINT_TAG: Record<PointKind, () => string> = {
  contrast: () => t('反常识'),
  method: () => t('方法'),
  question: () => t('问题'),
  number: () => t('数据'),
  idea: () => t('观点'),
}

/** 判断一个知识点属于哪种“说法”，用于给卡片加一点编辑层次。 */
function pointKind(text: string): PointKind {
  if (/不是[^。！？]{1,24}[，,]?\s*而是/.test(text)) return 'contrast'
  if (/(第[一二三四五六七八九十]+|首先|其次|然后|最后|步骤|做法|方法)/.test(text)) return 'method'
  if (/[？?]/.test(text)) return 'question'
  if (/\d/.test(text)) return 'number'
  return 'idea'
}

/** 计算要点句的展示权重分数。 */
function pointScore(text: string): number {
  let score = Math.min(text.length, 80) / 40
  if (pointKind(text) === 'contrast') score += 6
  if (/真正|关键|本质|意味着|核心|其实/.test(text)) score += 3
  if (/[？?]/.test(text)) score += 2
  if (/\d/.test(text)) score += 1
  return score
}

/** 绘制精简。 */
function drawCondensed(
  ctx: CanvasRenderingContext2D,
  input: ShareCardInput,
  palette: Palette,
  width: number,
  height: number,
): void {
  const left = MARGIN
  const right = width - MARGIN
  const contentWidth = right - left
  const compact = height < 1200
  // `source` 是「书名 · 章节」的拼接串。不含分隔符时（只写了书名，或用「 / 」「—」）
  // 整串就是出处，不能同时当成章节名：否则 `genericTitle && chapter` 会把整串出处
  // 当卡片标题，`bodyText.startsWith(chapter)` 还会把正文开头静默吃掉。
  const sourceParts = input.source
    .split(' · ')
    .map((part) => part.trim())
    .filter(Boolean)
  const kicker = sourceParts[0]
  const chapter = sourceParts.length > 1 ? sourceParts[sourceParts.length - 1] : undefined
  let bodyText = toPlainText(input.body)
  if (chapter && bodyText.startsWith(chapter)) bodyText = bodyText.slice(chapter.length).trim()
  const points = input.points && input.points.length > 0 ? input.points : keyPoints(bodyText, compact ? 3 : 4)
  const genericTitle = /读薄稿|摘录|知识点/.test(input.title)
  const displayTitle = genericTitle && chapter ? chapter : cleanShareTitle(input.title)

  if (kicker) {
    drawTracked(ctx, kicker, left, 174, `500 11px ${SANS}`, palette.muted, 1.8)
  }
  const titleBlock = fitBlock(ctx, toPlainText(displayTitle), {
    width: contentWidth,
    maxHeight: 210,
    maxSize: compact ? 42 : 50,
    minSize: 30,
    lineHeight: 1.28,
    family: SERIF,
    weight: '500',
  })
  const titleTop = compact ? 208 : 216
  const titleHeight = drawLines(ctx, titleBlock, left, titleTop, palette.ink)
  let y = titleTop + titleHeight + 24
  drawAccentRule(ctx, palette, left, y, 40, 2)
  y += 48

  const gap = compact ? 26 : 32
  // 不再把所有知识点平均罗列：先挑一条最像“观点”的做主角，其余降为支持层级。
  const heroIndex = points.reduce(
    (best, point, index) => (pointScore(point) > pointScore(points[best] ?? '') ? index : best),
    0,
  )
  const hero = points[heroIndex] ?? points[0] ?? ''
  // 上限统一为 3，与 `compact` 无关：紧凑版与非紧凑版的差别已经体现在上面
  // `keyPoints(bodyText, compact ? 3 : 4)` 的观点预算里（主角占一条，剩余最多 3 条）。
  // 原来的 `compact ? 3 : 3` 是死条件，读起来像「紧凑版少放一条」而实际没有。
  const rest = points.filter((_, index) => index !== heroIndex).slice(0, MAX_REST_POINTS)

  const heroTag = POINT_TAG[pointKind(hero)]()
  const heroBlock = fitBlock(ctx, hero, {
    width: contentWidth,
    maxHeight: compact ? 230 : 280,
    maxSize: compact ? 38 : points.length <= 4 ? 48 : 42,
    minSize: 24,
    lineHeight: 1.55,
    family: SERIF,
    weight: '500',
  })
  const restBlocks = rest.map((point) =>
    fitBlock(ctx, point, {
      width: contentWidth - 52,
      maxHeight: 132,
      maxSize: compact ? 22 : 24,
      minSize: 18,
      lineHeight: 1.7,
      family: SERIF,
      weight: '400',
    }),
  )
  const heroHeight = heroBlock.lines.length * heroBlock.lineHeight
  /** 计算精简文本块的绘制高度。 */
  const blockHeight = (block: { lines: string[]; lineHeight: number }): number =>
    Math.max(block.lines.length * block.lineHeight, 36)
  // 正文可用高度：下面留给幽灵序号（height-176）、字数行（height-160）和页脚。
  const available = height - CONTENT_BOTTOM_RESERVE - y
  /** 测量总计。 */
  const measureTotal = (): number =>
    26 + heroHeight + 34 +
    restBlocks.reduce((sum, block) => sum + blockHeight(block), 0) +
    Math.max(0, rest.length - 1) * gap
  // 溢出保护：条目块各自有 maxHeight，但 hero(≤280) + 3×132 + gap 的最坏情况会超过
  // square 画布的可用高度，原实现只把 `spread` 夹到 ≥0，超限时正文直接画到页脚/字数行之外
  // 被静默裁掉（封面同时也是 OG 图，用户看不到缺失）。这里从尾部丢条目，宁可少一条。
  while (rest.length > 0 && measureTotal() > available) {
    rest.pop()
    restBlocks.pop()
  }
  const rawTotal = measureTotal()
  // 观点少的时候把空白摊到条目之间，而不是全堆在底部。
  const extra = Math.max(0, available - rawTotal)
  const spread = Math.min(compact ? 52 : 76, extra / Math.max(1, rest.length + 1))
  const totalHeight = rawTotal + spread * (rest.length + 1)
  // `totalHeight ≤ available` 已由上面的裁剪保证，这里最多再下移 40px 也不会碰到页脚。
  const listTop = y + Math.min(40, Math.max(16, (available - totalHeight) / 3))

  let cursor = listTop
  drawTracked(ctx, heroTag, left, cursor, `500 10px ${SANS}`, palette.accent, 2)
  cursor += 24
  drawEmphasizedLines(
    ctx,
    heroBlock.lines,
    left,
    cursor,
    heroBlock.lineHeight,
    heroBlock.font,
    findKeyPhrase(hero),
    palette,
    palette.ink,
  )
  cursor += heroHeight + 20 + spread * 0.6
  drawAccentRule(ctx, palette, left, cursor, 40, 2)
  cursor += 34 + spread * 0.4

  rest.forEach((point, index) => {
    const block = restBlocks[index]!
    const kind = POINT_TAG[pointKind(point)]()
    ctx.fillStyle = palette.accent
    ctx.font = `500 20px ${SERIF}`
    ctx.fillText(String(index + 2).padStart(2, '0'), left, cursor + 2)
    drawTracked(ctx, kind, left + 44, cursor - 14, `500 9px ${SANS}`, palette.muted, 1.8)
    drawEmphasizedLines(
      ctx,
      block.lines,
      left + 44,
      cursor,
      block.lineHeight,
      block.font,
      findKeyPhrase(point),
      palette,
      palette.soft,
    )
    const used = block.lines.length * block.lineHeight
    cursor += Math.max(used, 36) + gap + spread
    if (index < rest.length - 1) {
      drawHairline(ctx, palette, left + 44, right, cursor - gap / 2)
    }
  })

  drawGhostNumber(ctx, String(points.length).padStart(2, '0'), right, height - 176, 260, palette.accent)

  const chars = bodyText.replace(/\s/g, '').length
  const minutes = Math.max(1, Math.round(chars / 400))
  drawTracked(
    ctx,
    `${chars.toLocaleString()}${t(' 字 · 约 ')}${minutes}${t(' 分钟')}`,
    left,
    height - 160,
    `400 13px ${MONO}`,
    palette.muted,
    1.2,
  )
  drawFooter(ctx, input, palette, width, height)
}

/** 绘制统计项。 */
function drawStat(
  ctx: CanvasRenderingContext2D,
  palette: Palette,
  x: number,
  y: number,
  value: string,
  label: string,
): void {
  ctx.fillStyle = palette.ink
  ctx.font = `600 42px ${SERIF}`
  ctx.fillText(value, x, y)
  drawTracked(ctx, label, x, y + 48, `500 10px ${SANS}`, palette.muted, 1.8)
}

/** 绘制书籍。 */
function drawBook(
  ctx: CanvasRenderingContext2D,
  input: ShareCardInput,
  palette: Palette,
  width: number,
  height: number,
): void {
  const left = MARGIN
  const right = width - MARGIN
  const contentWidth = right - left
  const compact = height < 1200
  const book = input.book

  const titleBlock = fitBlock(ctx, cleanShareTitle(input.title || book?.title || ''), {
    width: contentWidth,
    maxHeight: compact ? 190 : 230,
    maxSize: compact ? 62 : 74,
    minSize: 34,
    lineHeight: 1.25,
    family: SERIF,
    weight: '600',
  })
  const titleTop = 186
  let y = titleTop + drawLines(ctx, titleBlock, left, titleTop, palette.ink)

  const meta = [book?.author, book ? `${book.chapterCount}${t(' 节')}` : '', book ? `${book.noteCount}${t(' 条笔记')}` : '']
    .filter(Boolean)
    .join(' · ')
  if (meta) {
    ctx.fillStyle = palette.muted
    ctx.font = `400 16px ${SANS}`
    ctx.fillText(meta, left, y + 18)
  }
  y += 76

  const statY = y
  drawStat(ctx, palette, left, statY, String(book?.chapterCount ?? '—'), t('章节'))
  drawStat(ctx, palette, left + 190, statY, String(book?.noteCount ?? '—'), t('笔记'))
  drawStat(
    ctx,
    palette,
    left + 380,
    statY,
    // `cards` 同样跨 IPC 过来，缺字段时 `book?.cards.length` 会抛 TypeError 让整卡渲染失败；
    // 与下面 `(book?.cards ?? [])` 的兜底保持一致。
    String(book?.pointCount ?? book?.cards?.length ?? 0),
    t('知识点'),
  )
  y = statY + 92
  drawHairline(ctx, palette, left, right, y)
  y += 34

  const cards = (book?.cards ?? []).slice(0, compact ? 2 : 3)
  const blocks = cards.map((card) => {
    const title = fitBlock(ctx, toPlainText(card.title), {
      width: contentWidth - 58,
      maxHeight: 88,
      maxSize: 30,
      minSize: 20,
      lineHeight: 1.42,
      family: SERIF,
      weight: '600',
    })
    const body = fitBlock(ctx, toPlainText(card.content), {
      width: contentWidth - 58,
      maxHeight: compact ? 90 : 108,
      maxSize: 24,
      minSize: 18,
      lineHeight: 1.65,
      family: SERIF,
      weight: '400',
    })
    const height = Math.max(title.lines.length * title.lineHeight + 8 + body.lines.length * body.lineHeight, 76) + 24
    return { title, body, height, phrase: findKeyPhrase(card.content) }
  })
  const reserve = input.body.trim() ? 120 : 0
  const totalHeight = blocks.reduce((sum, block) => sum + block.height, 0)
  y += Math.max(0, (height - 200 - reserve - y - totalHeight) / 2)
  blocks.forEach((block, index) => {
    ctx.fillStyle = palette.accent
    ctx.font = `500 22px ${SERIF}`
    ctx.fillText(String(index + 1).padStart(2, '0'), left, y + 4)
    const used = drawLines(ctx, block.title, left + 52, y, palette.ink)
    drawEmphasizedLines(
      ctx,
      block.body.lines,
      left + 52,
      y + used + 8,
      block.body.lineHeight,
      block.body.font,
      block.phrase,
      palette,
      palette.soft,
    )
    y += block.height
    if (index < blocks.length - 1) drawHairline(ctx, palette, left + 52, right, y - 12)
  })

  drawGhostNumber(ctx, String(blocks.length).padStart(2, '0'), right, height - 170, 240, palette.accent)

  if (input.body.trim() && y < height - 240) {
    const tail = fitBlock(ctx, toPlainText(input.body), {
      width: contentWidth,
      maxHeight: 70,
      maxSize: 22,
      minSize: 18,
      lineHeight: 1.6,
      family: SERIF,
      weight: '400',
    })
    drawLines(ctx, tail, left, y + 6, palette.soft)
  }
  drawFooter(ctx, input, palette, width, height)
}

/** 从笔记中提取卡片组栏目的文本内容。 */
function deckSection(note: ShareNote): { title: string; body: string } {
  const title = toPlainText(note.title) || note.content.replace(/\s+/g, ' ').slice(0, 40)
  const body = toPlainText(note.quote?.trim() || note.content.trim())
  return { title, body }
}

/** 渲染卡片组。 */
function renderDeck(canvas: HTMLCanvasElement, input: ShareCardInput): void {
  const notes = (input.deck ?? []).slice(0, 12)
  const width = 1080
  const headerHeight = 260
  const sectionHeight = 260
  const height = headerHeight + notes.length * sectionHeight + 148
  const palette = paletteFor(input.theme)
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(t('无法创建画布。'))
  ctx.textBaseline = 'top'
  paintSharePage(ctx, width, height, palette, 32)

  const left = MARGIN
  const right = width - MARGIN
  const contentWidth = right - left
  drawMasthead(ctx, palette, left, right, HEADER_TOP, TEMPLATE_KICKER.deck())

  const headTitle = fitBlock(ctx, cleanShareTitle(input.title || t('读书摘录')), {
    width: contentWidth,
    maxHeight: 68,
    maxSize: 44,
    minSize: 34,
    lineHeight: 1.3,
    family: SERIF,
    weight: '600',
  })
  drawLines(ctx, headTitle, left, 130, palette.ink)
  if (!input.hideSource && input.source.trim()) {
    drawTracked(ctx, input.source, left, 214, `400 11px ${SANS}`, palette.muted, 1.4)
  }
  drawHairline(ctx, palette, left, right, 250)

  let y = headerHeight + 24
  notes.forEach((note, index) => {
    const section = deckSection(note)
    ctx.fillStyle = palette.accent
    ctx.font = `500 22px ${SERIF}`
    ctx.fillText(String(index + 1).padStart(2, '0'), left, y + 4)

    const title = fitBlock(ctx, section.title, {
      width: contentWidth - 58,
      maxHeight: 78,
      maxSize: 32,
      minSize: 22,
      lineHeight: 1.42,
      family: SERIF,
      weight: '600',
    })
    const used = drawLines(ctx, title, left + 52, y, palette.ink)
    const body = fitBlock(ctx, section.body, {
      width: contentWidth - 58,
      maxHeight: sectionHeight - used - 74,
      maxSize: 24,
      minSize: 18,
      lineHeight: 1.65,
      family: SERIF,
      weight: '400',
    })
    drawEmphasizedLines(
      ctx,
      body.lines,
      left + 52,
      y + used + 12,
      body.lineHeight,
      body.font,
      findKeyPhrase(section.body),
      palette,
      palette.soft,
    )

    // 页头出处按 hideSource 隐藏，逐条出处也必须一致：否则「隐藏出处」的摘录集
    // 每一段底下仍印着书名/章节名。
    if (!input.hideSource) {
      ctx.fillStyle = palette.muted
      ctx.font = `400 12px ${SANS}`
      ctx.fillText(
        note.chapterTitle ? `${note.bookTitle} · ${note.chapterTitle}` : note.bookTitle,
        left + 52,
        y + used + 12 + body.lines.length * body.lineHeight + 14,
      )
    }
    if (index < notes.length - 1) {
      drawHairline(ctx, palette, left, right, y + sectionHeight - 12)
    }
    y += sectionHeight
  })

  const brand = input.brand?.trim() || t('页边 THINREAD')
  drawHairline(ctx, palette, left, right, height - 140)
  ctx.fillStyle = palette.soft
  ctx.font = `400 12px ${SANS}`
  ctx.fillText(t('由页边 ThinRead 整理 · 书和笔记都留在本机'), left, height - 108)
  drawTrackedRight(ctx, brand.slice(0, 40), right, height - 78, `500 10px ${SANS}`, palette.muted, 1.6)
}

/** 绘制徽章。 */
function drawBadges(
  ctx: CanvasRenderingContext2D,
  palette: Palette,
  width: number,
  height: number,
): void {
  const summary = getReadingSummary()
  const left = MARGIN
  const right = width - MARGIN
  const compact = height < 1200

  drawTracked(ctx, t('CONTINUOUS READING / 连续阅读'), left, 184, `500 12px ${MONO}`, palette.accent, 2.2)

  ctx.fillStyle = palette.accent
  ctx.font = `700 ${compact ? 94 : 112}px ${SERIF}`
  ctx.fillText(String(summary.currentStreak), left, 226)
  const numberWidth = ctx.measureText(String(summary.currentStreak)).width
  drawTracked(ctx, t('天'), left + numberWidth + 16, 344, `500 18px ${MONO}`, palette.muted, 2)

  drawTracked(ctx, `${t('最长连续 ')}${summary.longestStreak}${t(' 天')}`, left, 420, `400 14px ${MONO}`, palette.muted, 1.4)
  drawHairline(ctx, palette, left, right, 470)

  const rows = [7, 30, 100]
  const gap = 14
  const boxWidth = (right - left - gap * 2) / 3
  const boxTop = compact ? 520 : 548
  const boxHeight = compact ? 180 : 220
  rows.forEach((value, index) => {
    const unlocked = summary.longestStreak >= value
    const x = left + index * (boxWidth + gap)
    ctx.fillStyle = unlocked ? palette.accentSoft : 'transparent'
    ctx.fillRect(x, boxTop, boxWidth, boxHeight)
    ctx.strokeStyle = unlocked ? palette.accent : palette.line
    ctx.lineWidth = unlocked ? 2 : 1
    ctx.strokeRect(x + 0.5, boxTop + 0.5, boxWidth - 1, boxHeight - 1)
    ctx.fillStyle = unlocked ? palette.accent : palette.muted
    ctx.font = `700 ${compact ? 44 : 52}px ${SERIF}`
    ctx.fillText(String(value), x + 22, boxTop + 24)
    drawTracked(ctx, 'DAYS', x + 24, boxTop + boxHeight - 64, `500 11px ${MONO}`, palette.muted, 2)
    drawTracked(
      ctx,
      unlocked ? t('已达成') : t('未解锁'),
      x + 24,
      boxTop + boxHeight - 38,
      `500 12px ${MONO}`,
      unlocked ? palette.accent : palette.muted,
      1.4,
    )
  })

  ctx.fillStyle = palette.muted
  ctx.font = `400 13px ${MONO}`
  ctx.fillText(`${t('页边 · ')}${new Date().toLocaleDateString()}`, left, height - 64)
}

/** 渲染分享卡片。 */
export function renderShareCard(canvas: HTMLCanvasElement, input: ShareCardInput): void {
  if (input.template === 'deck') {
    renderDeck(canvas, input)
    return
  }
  const width = 1080
  const height = input.ratio === 'square' ? 1080 : 1440
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(t('无法创建画布。'))
  const palette = paletteFor(input.theme)

  ctx.textBaseline = 'top'
  paintSharePage(ctx, width, height, palette, 32)
  drawMasthead(ctx, palette, MARGIN, width - MARGIN, HEADER_TOP, TEMPLATE_KICKER[input.template]())

  if (input.template === 'badge') drawBadges(ctx, palette, width, height)
  else if (input.template === 'quote') drawQuote(ctx, input, palette, width, height)
  else if (input.template === 'knowledge') drawKnowledge(ctx, input, palette, width, height)
  else if (input.template === 'condensed') drawCondensed(ctx, input, palette, width, height)
  else drawBook(ctx, input, palette, width, height)
}

/** 组装分享卡片的纯文本内容。 */
export function shareText(input: ShareCardInput): string {
  // 「隐藏出处」是复制通道与绘制通道共享的约束：卡片按 hideSource 省略出处，
  // 复制出的文字也必须一致，否则用户以为没带书名、粘贴出去却带着整串出处。
  const attribution = (source: string | null | undefined): string => {
    if (input.hideSource) return ''
    const text = typeof source === 'string' ? source.trim() : ''
    return text ? `—— ${text}` : ''
  }
  /** 过滤空值并清理分享文本片段。 */
  const parts = (...values: Array<string | null | undefined>): string[] =>
    values.map((value) => (typeof value === 'string' ? value.trim() : '')).filter(Boolean)

  if (input.template === 'deck') {
    return (input.deck ?? [])
      .map((note, index) => {
        const source = `${note.bookTitle}${note.chapterTitle ? ` · ${note.chapterTitle}` : ''}`
        return parts(`${index + 1}. ${note.title}`, note.quote?.trim() || note.content.trim(), attribution(source)).join(
          '\n',
        )
      })
      .join('\n\n')
  }
  if (input.template === 'badge') {
    const summary = getReadingSummary()
    return `${t('阅读里程碑\n连续阅读 ')} ${summary.currentStreak}${t(' 天 · 最长 ')}${summary.longestStreak}${t(' 天')}`
  }
  if (input.template === 'quote') {
    return parts(input.quote, attribution(input.source)).join('\n\n')
  }
  // 标签从不进纯文字导出（`tags` 只在页脚绘制），所以 `hideTags` 在这里无需分支。
  return parts(input.title, input.body, attribution(input.source)).join('\n\n')
}

/** 生成分享图片的导出文件名。 */
export function shareFilename(input: ShareCardInput): string {
  const base =
    input.template === 'book'
      ? input.book?.title ?? input.title
      : input.template === 'deck'
        ? `${input.title || t('摘录集')}-${input.deck?.length ?? 0}${t('张')}`
        : input.title || input.quote
  const clean = base.replace(/[\\/:*?"<>|#%{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 20)
  return `${t('页边-')}${clean || t('分享卡')}.png`
}
