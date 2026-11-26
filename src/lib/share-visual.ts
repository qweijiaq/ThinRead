import { t } from './i18n.js'
export type ShareTheme = 'paper' | 'ink' | 'sage'

export interface SharePalette {
  background: string
  sheet: string
  ink: string
  soft: string
  muted: string
  line: string
  accent: string
  accentSoft: string
  /**
   * 正文重点短语的标记色（`drawMarkerLine` 的下划线）。
   * 与 `accent` 分工不同、当前取值相同；不再保留 `markerSoft`——没有任何绘制路径消费它。
   */
  marker: string
  grid: string
  dark: boolean
}

export const SHARE_PALETTES: Record<ShareTheme, SharePalette> = {
  paper: {
    background: '#e7e1d5',
    sheet: '#fbf8f1',
    ink: '#1a1814',
    soft: '#4c463c',
    muted: '#8b8275',
    line: '#ded5c6',
    accent: '#a64b32',
    accentSoft: 'rgba(166, 75, 50, 0.08)',
    marker: '#a64b32',
    grid: 'transparent',
    dark: false,
  },
  ink: {
    background: '#0a0a09',
    sheet: '#111110',
    ink: '#f2ede2',
    soft: '#cfc7b8',
    muted: '#8e8779',
    line: '#26241f',
    accent: '#d8a45c',
    accentSoft: 'rgba(216, 164, 92, 0.12)',
    marker: '#d8a45c',
    grid: 'transparent',
    dark: true,
  },
  sage: {
    background: '#d9ddd2',
    sheet: '#f4f3ea',
    ink: '#1a1d18',
    soft: '#464c40',
    muted: '#7b8272',
    line: '#d2d6c6',
    accent: '#3c5b49',
    accentSoft: 'rgba(60, 91, 73, 0.08)',
    marker: '#3c5b49',
    grid: 'transparent',
    dark: false,
  },
}

export const SHARE_SERIF = '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif'
export const SHARE_SANS = '"Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", Arial, sans-serif'
export const SHARE_MONO = '"SF Mono", Menlo, "SFMono-Regular", Consolas, monospace'

export function sharePalette(theme: ShareTheme): SharePalette {
  return SHARE_PALETTES[theme] ?? SHARE_PALETTES.paper
}

type SegmenterLike = {
  segment(input: string): Iterable<{ segment: string }>
}

const SegmenterCtor = (
  Intl as unknown as {
    Segmenter?: new (locale?: string, options?: { granularity?: string }) => SegmenterLike
  }
).Segmenter
const wordSegmenter = SegmenterCtor ? new SegmenterCtor('zh', { granularity: 'word' }) : null

/**
 * 优先按中文词切分，避免“重要”被拆到两行；不支持 Intl.Segmenter 时退回逐字。
 */
export function segmentText(text: string): string[] {
  if (wordSegmenter) {
    try {
      return [...wordSegmenter.segment(text)].map((item) => item.segment)
    } catch {
      // 回退到正则。
    }
  }
  return text.match(/[㐀-鿿]|[^\s㐀-鿿]+|\s+/g) ?? []
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0xffffffff
  }
}

/** 很轻的纸张颗粒，只做质感，不抢文字。 */
export function drawPaperGrain(
  ctx: CanvasRenderingContext2D,
  palette: SharePalette,
  width: number,
  height: number,
  inset = 0,
): void {
  const left = inset + 8
  const top = inset + 8
  const areaWidth = Math.max(0, width - left * 2)
  const areaHeight = Math.max(0, height - top * 2)
  if (areaWidth <= 0 || areaHeight <= 0) return
  const count = Math.min(5200, Math.round((areaWidth * areaHeight) / 760))
  const random = seededRandom(0x1a2b3c4d)
  ctx.save()
  ctx.globalAlpha = 0.045
  ctx.fillStyle = palette.ink
  for (let index = 0; index < count; index++) {
    const x = left + random() * areaWidth
    const y = top + random() * areaHeight
    const size = random() > 0.82 ? 1.4 : 1
    ctx.fillRect(x, y, size, size)
  }
  ctx.restore()
}

/** 画一张纸：整版底色、纸面颗粒；不使用方格，避免像学习博主模板。 */
export function paintSharePage(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  palette: SharePalette,
  inset = 0,
): void {
  ctx.fillStyle = palette.sheet
  ctx.fillRect(0, 0, width, height)
  drawPaperGrain(ctx, palette, width, height, inset)
  if (inset > 0) {
    ctx.save()
    ctx.globalAlpha = palette.dark ? 0.28 : 0.36
    ctx.strokeStyle = palette.line
    ctx.lineWidth = 1
    const edge = inset + 18.5
    ctx.strokeRect(edge, edge, width - edge * 2, height - edge * 2)
    ctx.restore()
  }
}

/** 带字距的小标签；用于品牌、页码、模板名和章节 kicker。 */
export function drawTracked(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string,
  color: string,
  spacing = 1.6,
): number {
  ctx.save()
  ctx.font = font
  ctx.fillStyle = color
  ctx.textAlign = 'left'
  let cursor = x
  let count = 0
  for (const char of [...text]) {
    ctx.fillText(char, cursor, y)
    cursor += ctx.measureText(char).width + spacing
    count++
  }
  ctx.restore()
  // 返回「视觉宽度」：最后一个字符之后的尾随字距不计入。循环里每个字符都累加了一次
  // spacing，所以这里要减回来，否则返回值比实际画出来的宽一个 spacing，调用方拿它做
  // 拼接/右对齐换算时会恒定偏移。`drawTrackedRight` 用 `reduce(..., -spacing)` 表达的
  // 是同一个定义，两处必须一致。
  return count > 0 ? cursor - x - spacing : 0
}

export function drawTrackedRight(
  ctx: CanvasRenderingContext2D,
  text: string,
  right: number,
  y: number,
  font: string,
  color: string,
  spacing = 1.6,
): void {
  ctx.save()
  ctx.font = font
  const width = [...text].reduce((sum, char) => sum + ctx.measureText(char).width + spacing, -spacing)
  drawTracked(ctx, text, right - width, y, font, color, spacing)
  ctx.restore()
}

/** 页眉：品牌字标 + 可选标签；只用一条细线，不再用重规则线。 */
export function drawMasthead(
  ctx: CanvasRenderingContext2D,
  palette: SharePalette,
  left: number,
  right: number,
  top = 62,
  rightLabel?: string,
): void {
  drawTracked(ctx, t('页边 THINREAD'), left, top, `500 10px ${SHARE_SANS}`, palette.muted, 2.2)
  if (rightLabel) {
    drawTrackedRight(ctx, rightLabel, right, top, `500 10px ${SHARE_SANS}`, palette.muted, 2)
  }
  ctx.save()
  ctx.globalAlpha = 0.55
  ctx.strokeStyle = palette.line
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(left, top + 24)
  ctx.lineTo(right, top + 24)
  ctx.stroke()
  ctx.restore()
}

export function drawHairline(
  ctx: CanvasRenderingContext2D,
  palette: SharePalette,
  x1: number,
  x2: number,
  y: number,
  width = 1,
): void {
  ctx.save()
  ctx.strokeStyle = palette.line
  ctx.lineWidth = width
  ctx.beginPath()
  ctx.moveTo(x1, y)
  ctx.lineTo(x2, y)
  ctx.stroke()
  ctx.restore()
}

export function drawAccentRule(
  ctx: CanvasRenderingContext2D,
  palette: SharePalette,
  x: number,
  y: number,
  width = 40,
  height = 2,
): void {
  ctx.fillStyle = palette.accent
  ctx.fillRect(x, y, width, height)
}

export function drawCircle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
): void {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

/**
 * 重点短语只用一条细下划线，不再铺荧光色块。
 *
 * 用 `palette.marker` 而不是 `palette.accent`：三套主题里两者当前取同一个值（输出逐像素
 * 一致），但分工是「强调色给标题/装饰，标记色给正文高亮」——以前这个字段没有任何读取点，
 * 想给某个主题单独调浅高亮色时改 `marker` 完全不生效。
 */
export function drawMarkerLine(
  ctx: CanvasRenderingContext2D,
  palette: SharePalette,
  x: number,
  y: number,
  width: number,
  lineHeight: number,
): void {
  if (width <= 0) return
  ctx.save()
  ctx.globalAlpha = 0.75
  ctx.fillStyle = palette.marker
  // 下划线位置与厚度都从 `lineHeight` 推导，而不是写死的 `- 9` / `1.5`：
  // 紧凑版式（小字号、lineHeight < 9）时 `lineHeight - 9` 会变成负数或 0，下划线跑到文字
  // 基线上方甚至落进上一行。常规行高（>= 11px）下 `Math.max(2, lineHeight - 9)` 与原值
  // 完全相同，厚度也仍是 1.5px，输出逐像素不变。
  const offset = Math.max(2, lineHeight - 9)
  const thickness = Math.min(1.5, Math.max(1, lineHeight * 0.15))
  ctx.fillRect(x, y + offset, width, thickness)
  ctx.restore()
}

const KEY_PATTERNS: RegExp[] = [
  /不是[^，。！？；\n]{0,18}?[，,]?而是([^，。！？；\n]{2,18})/,
  /真正([^，。！？；\n]{2,16})/,
  /(?:关键|核心|本质)(?:是|在于)([^，。！？；\n]{2,16})/,
  /意味着([^，。！？；\n]{2,18})/,
  /转向([^，。！？；\n]{2,18})/,
  /“([^”]{2,18})”/,
]

/**
 * 把直双引号按出现顺序归一成弯引号。
 *
 * `KEY_PATTERNS` 里的引号规则只认 `“ … ”`，而从 Markdown / 微信读书 / Kindle clippings
 * 导入的笔记里 `"…"` 很常见（部分客户端导出时反过来把弯引号归一成了直引号），会整条漏掉
 * 这个优先级最高的提取规则。
 *
 * 单引号不做同样处理：英文撇号（`don't`、`John's`）与单引号无法从字符本身区分，成对归一
 * 会造出 `‘s John’` 这样的假短语，得不偿失。
 */
function normalizeQuotes(text: string): string {
  let open = true
  let out = ''
  for (const char of text) {
    if (char !== '"') {
      out += char
      continue
    }
    out += open ? '“' : '”'
    open = !open
  }
  return out
}

const KEY_WORDS = /(不是|而是|真正|关键|核心|本质|意味着|所以|只有|其实|方法|判断|标准)/

/**
 * 可高亮短语的最小长度（按码元）。
 * `findKeyPhrase` 明确允许返回 2 个字的短语（「自由」「方法」），`drawEmphasizedLines`
 * 的匹配下界必须与之共用同一个常量——原来是各自写死的 `>= 2` / `>= 3`，2 字短语
 * 会被静默跳过，表现为「高亮时有时无」。
 */
const MIN_EMPHASIS_LENGTH = 2

function trimPhrase(text: string, maxLength: number): string {
  const clean = text.replace(/^[\s，。；：、,.;:!?！？]+|[\s，。；：、,.;:!?！？]+$/g, '')
  if (clean.length <= maxLength) return clean
  const words = segmentText(clean)
  let out = ''
  for (const word of words) {
    if ((out + word).length > maxLength) break
    out += word
  }
  return out || clean.slice(0, maxLength)
}

/** 本地提取一个适合高亮的关键短语，不调用模型。 */
export function findKeyPhrase(text: string, maxLength = 14): string {
  const normalized = normalizeQuotes(text).replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  for (const pattern of KEY_PATTERNS) {
    const match = normalized.match(pattern)
    if (match?.[1]) {
      const phrase = trimPhrase(match[1], maxLength)
      if (phrase.length >= MIN_EMPHASIS_LENGTH) return phrase
    }
  }
  const clauses = normalized
    .split(/[，。；：！？\n]/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 4)
  if (clauses.length === 0) return ''
  const best = clauses
    .map((part) => ({
      part,
      score: (KEY_WORDS.test(part) ? 3 : 0) + Math.min(part.length / 20, 1.5),
    }))
    .sort((a, b) => b.score - a.score)[0]?.part
  return trimPhrase(best ?? '', Math.max(4, Math.min(maxLength, 12)))
}

/** 在已经排好行的文本里高亮短语；短语跨行时尽量高亮能匹配的前缀。 */
export function drawEmphasizedLines(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  x: number,
  y: number,
  lineHeight: number,
  font: string,
  phrase: string,
  palette: SharePalette,
  color: string,
): void {
  // 本文件其余绘制函数都成对 `save()/restore()`，这里原先直接改写 `ctx.font` 与
  // `ctx.fillStyle` 且不恢复：调用方在同一 ctx 上继续绘制时会继承错误的字体/填充色。
  // 同时把对齐方式写死成本函数的绘制约定（左对齐、top 基线），不再隐式依赖调用方遗留值。
  ctx.save()
  ctx.font = font
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  const key = phrase.trim()
  if (key) {
    for (const [index, line] of lines.entries()) {
      let matched = ''
      for (let length = Math.min(key.length, line.length); length >= MIN_EMPHASIS_LENGTH; length--) {
        if (line.includes(key.slice(0, length))) {
          matched = key.slice(0, length)
          break
        }
      }
      if (!matched) continue
      const start = line.indexOf(matched)
      if (start < 0) continue
      const before = line.slice(0, start)
      const width = ctx.measureText(matched).width
      const offset = ctx.measureText(before).width
      drawMarkerLine(ctx, palette, x + offset, y + index * lineHeight, width, lineHeight)
    }
  }
  ctx.fillStyle = color
  lines.forEach((line, index) => ctx.fillText(line, x, y + index * lineHeight))
  ctx.restore()
}


/** 超大的低对比数字，用来填补版面上的空白，不抢正文。 */
export function drawGhostNumber(
  ctx: CanvasRenderingContext2D,
  text: string,
  right: number,
  baseline: number,
  size: number,
  color: string,
  alpha = 0.055,
): void {
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = color
  ctx.font = `500 ${size}px ${SHARE_SERIF}`
  ctx.textAlign = 'right'
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(text, right, baseline)
  ctx.restore()
}
