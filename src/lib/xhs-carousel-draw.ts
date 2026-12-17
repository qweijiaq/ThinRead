import { t } from '../lib/i18n.js'
import {
  SHARE_SANS,
  drawTracked,
  drawTrackedRight,
  segmentText,
} from './share-visual.js'
import type {
  MeasureContext,
  XhsCarouselCard,
  XhsCarouselPage,
  XhsCarouselPart,
  XhsCarouselPlan,
  XhsTheme,
} from './xhs-carousel.js'

export const PAGE_WIDTH = 1080
export const PAGE_HEIGHT = 1440
export const LEFT = 88
export const RIGHT = 88
export const CONTENT_WIDTH = PAGE_WIDTH - LEFT - RIGHT
export const CARD_TEXT_WIDTH = CONTENT_WIDTH - 134
/**
 * 内容页卡片堆叠区。必须与 `drawStack` 的 `top`/`bottom` 完全一致：
 * 装箱（`packCards`）与绘制用的是同一块画布空间，原来是 940 与 924 两个数，
 * 装箱能塞进去的内容绘制时已经压到分页点上了。
 */
export const STACK_TOP = 300
export const STACK_BOTTOM = PAGE_HEIGHT - 216
export const STACK_HEIGHT = STACK_BOTTOM - STACK_TOP
export const HEADING_SIZE = 42
export const HEADING_LINE_HEIGHT = 58
export const HEADING_GAP = 20
export const BODY_SIZE = 28
export const BODY_LINE_HEIGHT = 50
export const TAG_BLOCK_HEIGHT = 40
export const ANNOTATION_HEIGHT = 34
/** 一页里最多几张卡片时才会画「原文 / 作用」批注（`drawStack` 里同一个门槛）。 */
export const MAX_ANNOTATION_PARTS = 2
/** 卡片圆角内边距：上下各一份，装箱必须算进高度。 */
export const CARD_PADDING = 26
/** 同一页里两张卡片之间的间距（原装箱误用了 44）。 */
export const CARD_STACK_GAP = 24

export const SANS = SHARE_SANS

/** 压缩空白用于绘制文本。 */
export function flatten(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** 将文本切分为绘制分词片段。 */
function tokenize(text: string): string[] {
  return segmentText(text)
}

/** 按画布字体与宽度折行。 */
export function wrapLines(ctx: MeasureContext, text: string, width: number, size: number, family: string, weight: string): string[] {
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

/** 适配文本。 */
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

/** 返回小红书轮播的主题配色。 */
function paletteFor(theme: XhsTheme): XhsPalette {
  return XHS_PALETTES[theme]
}

/** 填充圆角矩形。 */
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

/** 绘制描边的圆角矩形。 */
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

/** 绘制贴纸。 */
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

/** 绘制顶部栏。 */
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

/** 绘制圆点。 */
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

/** 绘制书脊。 */
function drawSpine(ctx: CanvasRenderingContext2D, color: string): void {
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 16, PAGE_HEIGHT)
}

/** 绘制淡影。 */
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

/** 绘制标签胶囊标签。 */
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

/** 绘制页脚。 */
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

/** 绘制封面。 */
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

/** 绘制高亮行。 */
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

/** 适配单行。 */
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

/** 提取需要高亮显示的术语。 */
function highlightTerm(part: XhsCarouselPart): string {
  const text = joinText(part.bodyLines)
  const tag = part.tags.find((item) => item.length >= 3 && text.includes(item))
  if (tag) return tag
  const contrast = text.match(/而是([^，。！？；]{2,12})/)
  return contrast ? contrast[1]!.trim() : ''
}

/** 绘制特色。 */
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

/** 绘制堆叠。 */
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
  /** 计算堆叠页中单个卡片的高度。 */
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

/** 绘制内容。 */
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

/** 绘制结尾。 */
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

/** 渲染小红书页面。 */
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

/** 生成小红书轮播单页文件名。 */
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


// ─── 与装箱/绘制共用的评分与高度口径 ─────────────────────────────────────

export function stackCardHeight(part: XhsCarouselPart, allowAnnotation: boolean): number {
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

/** 一条卡片作为“观点”的强度，用于精选和结尾选句。 */
export function cardScore(card: XhsCarouselCard): number {
  const text = `${card.heading} ${card.body}`
  let value = 0
  if (/不是|而是|与其|不如|真正|关键|本质|意味着/.test(text)) value += 4
  if (/\d/.test(text)) value += 1
  if (/[？?]/.test(card.heading)) value += 2
  if (card.tags.length > 0) value += 1
  return value
}

/** 封面钩子：优先完整、短、口语的句子，避开技术名词罗列。 */
export function hookScore(card: XhsCarouselCard): number {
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

