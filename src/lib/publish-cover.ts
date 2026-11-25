import { t } from './i18n.js'
export type PublishCoverStyle = 'paper' | 'ink' | 'minimal'

export interface PublishCoverInput {
  title: string
  author: string
  date: string
  description?: string
  style?: PublishCoverStyle
}

interface CoverPalette {
  background: [string, string, string]
  ink: string
  soft: string
  muted: string
  line: string
  accent: string
  grid: string
}

const PALETTES: Record<PublishCoverStyle, CoverPalette> = {
  paper: {
    background: ['#f6f0e4', '#f9f5ec', '#eee5d5'],
    ink: '#2b2720',
    soft: '#6d6253',
    muted: '#847967',
    line: '#d9cdba',
    accent: '#a84a2b',
    grid: 'rgba(168, 74, 43, 0.16)',
  },
  ink: {
    background: ['#0f1215', '#161b20', '#111417'],
    ink: '#f2eadb',
    soft: '#c7b9a7',
    muted: '#938878',
    line: '#343a40',
    accent: '#d68a62',
    grid: 'rgba(214, 138, 98, 0.12)',
  },
  minimal: {
    background: ['#fbfaf6', '#ffffff', '#f1f3f7'],
    ink: '#1e2329',
    soft: '#5f6670',
    muted: '#7b7a74',
    line: '#e2e4e8',
    accent: '#2f4f9e',
    grid: 'rgba(47, 79, 158, 0.10)',
  },
}

const SERIF = '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif'
const SANS = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'

const DEFAULT_COVER_STYLE: PublishCoverStyle = 'paper'

/**
 * `style` 常来自持久化数据（`metadata.json` 的 `coverStyle`、导入的笔记 JSON）或后续新增的枚举，
 * 只挡 `undefined` 不够：未知字符串会让 `palette` 为 undefined，下一行 `palette.background[0]`
 * 抛一个和业务无关的 TypeError，整个发布/导出流程失败。未知值一律回落默认调色板。
 */
function paletteFor(style: PublishCoverStyle | undefined): CoverPalette {
  return style && Object.hasOwn(PALETTES, style) ? PALETTES[style] : PALETTES[DEFAULT_COVER_STYLE]
}

/** 单个单词本身超宽（超长英文、没有空格的中文串）时才退化为逐字符折行。 */
function wrapChars(ctx: CanvasRenderingContext2D, word: string, maxWidth: number, lines: string[]): string {
  let line = ''
  for (const char of word) {
    const next = line + char
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line.trimEnd())
      line = char.trimStart()
    } else {
      line = next
    }
  }
  return line
}

/**
 * 断行：先按空格分词、整词放得下就整体追加。
 * 纯逐字符断行对 CJK 是对的，但会把拉丁单词从中间劈开（`Understanding` → `Understandi` / `ng`）——
 * 本产品会导入 Kindle / Readwise / 网页剪藏的英文书名与作者名，断词会直接影响可发布质量。
 */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    if (!word) continue
    const candidate = line ? `${line} ${word}` : word
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate
      continue
    }
    if (line) {
      lines.push(line.trimEnd())
      line = ''
    }
    line = wrapChars(ctx, word, maxWidth, lines)
  }
  if (line.trim()) lines.push(line.trimEnd())
  return lines
}

/** 标题字号/行距口径集中在这里：字号与行高公式各写一份，改一处很容易漏另一处。 */
const TITLE_SIZE_MAX = 88
const TITLE_SIZE_MIN = 46
const TITLE_SIZE_STEP = 4
const TITLE_LINE_RATIO = 1.32
const TITLE_MAX_LINES = 3

function titleLineHeight(size: number): number {
  return Math.round(size * TITLE_LINE_RATIO)
}

function fitTitle(
  ctx: CanvasRenderingContext2D,
  title: string,
  width: number,
  maxHeight: number,
): { lines: string[]; size: number; lineHeight: number } {
  for (let size = TITLE_SIZE_MAX; size >= TITLE_SIZE_MIN; size -= TITLE_SIZE_STEP) {
    ctx.font = `600 ${size}px ${SERIF}`
    const lines = wrap(ctx, title, width)
    const lineHeight = titleLineHeight(size)
    if (lines.length <= TITLE_MAX_LINES && lines.length * lineHeight <= maxHeight) {
      return { lines, size, lineHeight }
    }
  }
  // 兜底也必须真的按最小字号量一次（原实现直接进兜底，46 号/行高 61 都是硬编码猜测）。
  ctx.font = `600 ${TITLE_SIZE_MIN}px ${SERIF}`
  const all = wrap(ctx, title, width)
  const lineHeight = titleLineHeight(TITLE_SIZE_MIN)
  if (all.length <= TITLE_MAX_LINES && all.length * lineHeight <= maxHeight) {
    return { lines: all, size: TITLE_SIZE_MIN, lineHeight }
  }
  // 仍然放不下就截断，但补上省略号：以前 `slice(0, 3)` 静默丢字，封面（同时也是 OG 图）
  // 上是一句没有省略号的断句，用户无法察觉内容缺失。
  const lines = all.slice(0, TITLE_MAX_LINES)
  if (lines.length > 0) lines[lines.length - 1] = `${lines[lines.length - 1]}…`
  return { lines, size: TITLE_SIZE_MIN, lineHeight }
}

/**
 * 封面字段来自渲染层 IPC、SQLite 或第三方导入（Kindle / Readwise 经常缺作者），
 * 类型上的必填只是编译期约定；运行时 `undefined` 会让 `.trim()` / `.replace()` 抛
 * `TypeError: input.author.trim is not a function`，用户只看到「封面生成失败」。
 */
function coverText(value: string | null | undefined): string {
  return typeof value === 'string' ? value : ''
}

/** 生成 1200×630 的发布封面，也作为 Open Graph 图片使用。 */
export function renderPublishCover(input: PublishCoverInput): string {
  const canvas = document.createElement('canvas')
  canvas.width = 1200
  canvas.height = 630
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(t('无法创建封面画布。'))

  const palette = paletteFor(input.style)
  const background = ctx.createLinearGradient(0, 0, 1200, 630)
  background.addColorStop(0, palette.background[0])
  background.addColorStop(0.55, palette.background[1])
  background.addColorStop(1, palette.background[2])
  ctx.fillStyle = background
  ctx.fillRect(0, 0, 1200, 630)

  ctx.strokeStyle = palette.grid
  ctx.lineWidth = 1
  for (let y = 52; y < 630; y += 30) {
    ctx.beginPath()
    ctx.moveTo(72, y)
    ctx.lineTo(1128, y)
    ctx.stroke()
  }

  ctx.fillStyle = palette.accent
  ctx.fillRect(86, 74, 6, 132)

  ctx.fillStyle = palette.accent
  ctx.font = `600 18px ${SANS}`
  ctx.fillText(t('页边 · THINREAD'), 120, 92)
  ctx.fillStyle = palette.muted
  ctx.font = `400 15px ${SANS}`
  ctx.fillText(t('读书笔记'), 120, 116)

  const author = coverText(input.author).trim()
  const date = coverText(input.date).trim()
  const title = coverText(input.title).replace(/\s+/g, ' ').trim() || t('未命名读书笔记')
  const fitted = fitTitle(ctx, title, 900, 250)
  const titleTop = 174
  ctx.fillStyle = palette.ink
  ctx.font = `600 ${fitted.size}px ${SERIF}`
  fitted.lines.forEach((line, index) => {
    ctx.fillText(line, 120, titleTop + index * fitted.lineHeight)
  })

  const ruleY = titleTop + fitted.lines.length * fitted.lineHeight + 24
  ctx.strokeStyle = palette.line
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(120, ruleY)
  ctx.lineTo(1080, ruleY)
  ctx.stroke()

  const description = coverText(input.description).replace(/\s+/g, ' ').trim().slice(0, 72)
  if (description) {
    ctx.fillStyle = palette.soft
    ctx.font = `400 22px ${SERIF}`
    const descriptionLines = wrap(ctx, description, 960).slice(0, 2)
    descriptionLines.forEach((line, index) => {
      ctx.fillText(line, 120, ruleY + 42 + index * 31)
    })
  }

  ctx.fillStyle = palette.ink
  ctx.font = `600 20px ${SANS}`
  if (author) ctx.fillText(author, 120, 556)
  if (date) {
    ctx.fillStyle = palette.muted
    ctx.font = `400 17px ${SANS}`
    ctx.fillText(date, 120, 588)
  }

  ctx.fillStyle = palette.accent
  ctx.font = `500 16px ${SANS}`
  ctx.textAlign = 'right'
  ctx.fillText(t('把一本书读成自己的'), 1080, 574)
  ctx.textAlign = 'left'

  return canvas.toDataURL('image/png')
}

export function coverBase64(dataUrl: string): string {
  const index = dataUrl.indexOf(',')
  return index >= 0 ? dataUrl.slice(index + 1) : dataUrl
}
