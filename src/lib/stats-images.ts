import { t } from './i18n.js'
import { sharePalette, type ShareTheme } from './share-card.js'
import {
  getReadingMonth,
  getReadingSummary,
  getReadingYear,
  STREAK_MILESTONES,
} from './reading-stats.js'

/** 将阅读秒数格式化为时长文案。 */
export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} ${t('分钟')}`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} ${t('小时')} ${rest} ${t('分')}` : `${hours} ${t('小时')}`
}

/**
 * 热力图时间范围（#73）。
 *
 * 原先写成 `[[90, t('90 天')], …]` 这样的混合元组数组，TS 推断成 `(string | number)[][]`，
 * 取值时不得不写 `days as number` 断言 —— 元素顺序被调换也发现不了。用具名对象后
 * `days` 天然是 number，断言可以删掉。`label` 存中文原文、渲染处才 `t()`：在模块作用域调用
 * `t()` 会把 import 那一刻的语言固化，运行期切语言后按钮文案不再变化。
 */
export const HEATMAP_RANGES: ReadonlyArray<{ days: number; label: string }> = [
  { days: 90, label: '90 天' },
  { days: 180, label: '半年' },
  { days: 365, label: '一年' },
]

/**
 * 热力图分级阈值的**唯一**定义（#261）：读满 5 分钟 / 15 分钟 / 30 分钟各升一级，
 * 与 `level-0…level-4` 五个样式档位一一对应。原来是 JSX 里四层嵌套三元 + 三个裸数字，
 * 调阈值要进渲染代码里找；现在阈值有了名字，legend 的 `[0,1,2,3,4]` 也由 `HEAT_LEVELS` 派生。
 */
export const HEAT_THRESHOLDS = [300, 900, 1800] as const
export const HEAT_LEVELS = [0, 1, 2, 3, 4] as const

/**
 * AI 一句话年度总结的 token 预算估算（与小红书覆盖检查同一套粗算口径）：
 * lab `annual-report` 在主进程取全库最近 300 条笔记、`notesDigest` 截到 2.4 万字符，按 0.7 token/字估。
 */
export const AI_SUMMARY_INPUT_TOKENS = 18_000
export const AI_SUMMARY_OUTPUT_TOKENS = 2_000

/** 计算热力图色阶等级。 */
export function heatLevel(seconds: number): number {
  if (seconds <= 0) return 0
  let level = 1
  for (const threshold of HEAT_THRESHOLDS) {
    if (seconds >= threshold) level += 1
  }
  return level
}

/**
 * 按实际字形宽度截断（#155）。原来按「18 个字符」估算，但进度条从 x=360 起、留给标题的宽度
 * 只有 280px，22px 宋体下 18 个中文字符宽约 396px，导出图片里书名会压到进度条和数值上。
 * 用 `measureText` 逐字回退，中英混排/全角标点都不会算错；用码点切分避免劈开代理对。
 */
export function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  const chars = [...text]
  const ellipsis = '…'
  let end = chars.length
  while (end > 0 && ctx.measureText(`${chars.slice(0, end).join('')}${ellipsis}`).width > maxWidth) end--
  if (end === 0) return ellipsis
  return `${chars.slice(0, end).join('').trimEnd()}${ellipsis}`
}

/** 绘制统计图片。 */
export function drawStatsImage(
  summary: ReturnType<typeof getReadingSummary>,
  month: ReturnType<typeof getReadingMonth>,
  year: ReturnType<typeof getReadingYear>,
  previousYear: ReturnType<typeof getReadingYear>,
  titleOf: (bookId: string) => string,
  mode: 'month' | 'year' | 'compare',
): string {
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1440
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  ctx.fillStyle = '#f7f3ec'
  ctx.fillRect(0, 0, 1080, 1440)
  ctx.fillStyle = '#2a2521'
  ctx.font = '500 44px "Songti SC", "Noto Serif CJK SC", serif'
  ctx.fillText(t('阅读统计'), 80, 110)
  ctx.fillStyle = '#8a8078'
  ctx.font = '22px "Songti SC", serif'
  ctx.fillText(
    mode === 'compare' ? `${year.year} vs ${previousYear.year}` : mode === 'year' ? String(year.year) : month.label,
    80,
    150,
  )

  const cards = [
    { label: t('今日'), value: summary.todaySeconds },
    { label: t('本周'), value: summary.weekSeconds },
    { label: month.label, value: month.seconds },
    { label: t('累计'), value: summary.totalSeconds },
  ]
  cards.forEach((card, index) => {
    const x = 80 + (index % 2) * 480
    const y = 200 + Math.floor(index / 2) * 160
    ctx.fillStyle = '#fffdf8'
    ctx.strokeStyle = '#e5ddd0'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.roundRect(x, y, 440, 130, 18)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#8a8078'
    ctx.font = '22px "Songti SC", serif'
    ctx.fillText(card.label, x + 28, y + 44)
    ctx.fillStyle = '#2a2521'
    ctx.font = '500 34px "Songti SC", serif'
    ctx.fillText(duration(card.value), x + 28, y + 92)
  })

  ctx.fillStyle = '#2a2521'
  ctx.font = '26px "Songti SC", serif'
  ctx.fillText(`${t('连续阅读')} ${summary.currentStreak} ${t('天')} · ${t('最长')} ${summary.longestStreak} ${t('天')}`, 80, 570)

  const baseY = 880
  if (mode === 'compare') {
    const max = Math.max(
      1,
      ...year.months.map((item) => item.seconds),
      ...previousYear.months.map((item) => item.seconds),
    )
    const slot = 920 / 12
    year.months.forEach((item, index) => {
      const previous = previousYear.months[index]?.seconds ?? 0
      const x = 80 + index * slot
      const height = Math.max(3, (item.seconds / max) * 220)
      const previousHeight = Math.max(3, (previous / max) * 220)
      ctx.fillStyle = '#b06a3b'
      ctx.beginPath()
      ctx.roundRect(x, baseY - height, 22, height, 5)
      ctx.fill()
      ctx.fillStyle = '#cbbba5'
      ctx.beginPath()
      ctx.roundRect(x + 26, baseY - previousHeight, 22, previousHeight, 5)
      ctx.fill()
      ctx.fillStyle = '#8a8078'
      ctx.font = '15px "Songti SC", serif'
      ctx.fillText(String(index + 1), x, baseY + 26)
    })
    ctx.fillStyle = '#8a8078'
    ctx.font = '18px "Songti SC", serif'
    ctx.fillText(`${duration(year.seconds)} / ${duration(previousYear.seconds)}`, 80, baseY + 58)
  } else {
    const bars =
      mode === 'year'
        ? year.months.map((item) => ({ key: String(Number(item.month.slice(5))), seconds: item.seconds }))
        : month.days.map((day) => ({ key: String(Number(day.date.slice(8))), seconds: day.seconds }))
    const maxBar = Math.max(1, ...bars.map((bar) => bar.seconds))
    const slot = 920 / bars.length
    const barWidth = Math.min(mode === 'year' ? 44 : 26, slot - 6)
    bars.forEach((bar, index) => {
      const x = 80 + index * slot
      const height = Math.max(4, (bar.seconds / maxBar) * 220)
      ctx.fillStyle = index === bars.length - 1 ? '#b06a3b' : '#c9a58b'
      ctx.beginPath()
      ctx.roundRect(x, baseY - height, barWidth, height, 6)
      ctx.fill()
    })
    ctx.fillStyle = '#8a8078'
    ctx.font = '18px "Songti SC", serif'
    const total = mode === 'year' ? year.seconds : month.seconds
    const label = mode === 'year' ? String(year.year) : month.label
    ctx.fillText(`${label} · ${duration(total)}`, 80, baseY + 42)
    const step = mode === 'year' ? 1 : 5
    for (let index = 0; index < bars.length; index += step) {
      ctx.fillText(bars[index]!.key, 80 + index * slot, baseY + 76)
    }
  }

  ctx.fillStyle = '#2a2521'
  ctx.font = '500 28px "Songti SC", serif'
  ctx.fillText(t('按书统计'), 80, 1030)
  const maxBook = Math.max(1, ...summary.books.map((book) => book.seconds))
  summary.books.slice(0, 6).forEach((book, index) => {
    const y = 1080 + index * 52
    ctx.fillStyle = '#2a2521'
    ctx.font = '22px "Songti SC", serif'
    // 标题列宽度 = 进度条起点 360 - 左内边距 80 = 280px（#155）。
    ctx.fillText(fitText(ctx, titleOf(book.bookId), 280), 80, y)
    ctx.fillStyle = '#e5ddd0'
    ctx.fillRect(360, y - 16, 420, 10)
    ctx.fillStyle = '#b06a3b'
    ctx.fillRect(360, y - 16, Math.max(4, (book.seconds / maxBook) * 420), 10)
    ctx.fillStyle = '#8a8078'
    ctx.font = '20px "Songti SC", serif'
    ctx.fillText(duration(book.seconds), 820, y)
  })

  ctx.fillStyle = '#8a8078'
  ctx.font = '18px "Songti SC", serif'
  const footer = `${new Date().toLocaleDateString()} · ${t('今日阅读')} ${duration(summary.todaySeconds)}`
  ctx.fillText(footer, 80, 1400)
  return canvas.toDataURL('image/png')
}

/**
 * 徽章图的纵向排版（#244）。里程碑列表只认 `STREAK_MILESTONES`（与页面上的里程碑区块同一个
 * 真值来源），所以这里不能再硬编码「恰好 3 项、间距 230」：项数变化时按可用高度重新分配，
 * 但样式取值不超过原来的 230（3 项时结果与改前逐像素相同，多出来的里程碑也不会溢出画布）。
 */
export const BADGE_FIRST_Y = 320
/** 最后一枚徽章的中心线允许到达的高度：再往下会压到页脚（y=1120）上方的留白。 */
const BADGE_LAST_Y = 780
const BADGE_MAX_STEP = 230

/** 计算连续阅读徽章等级。 */
export function badgeStep(count: number): number {
  if (count <= 1) return 0
  return Math.min(BADGE_MAX_STEP, (BADGE_LAST_Y - BADGE_FIRST_Y) / (count - 1))
}

/** 绘制徽标图片。 */
export function drawBadgeImage(summary: ReturnType<typeof getReadingSummary>, theme: ShareTheme): string {
  const canvas = document.createElement('canvas')
  canvas.width = 900
  canvas.height = 1200
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  const palette = sharePalette(theme)
  const badgeSpacing = badgeStep(STREAK_MILESTONES.length)
  ctx.fillStyle = palette.background
  ctx.fillRect(0, 0, 900, 1200)
  ctx.fillStyle = palette.sheet
  ctx.beginPath()
  ctx.roundRect(48, 48, 804, 1104, 32)
  ctx.fill()
  ctx.fillStyle = palette.ink
  ctx.font = '500 42px "Songti SC", serif'
  ctx.textAlign = 'center'
  ctx.fillText(t('阅读里程碑'), 450, 170)
  ctx.fillStyle = palette.muted
  ctx.font = '22px "Songti SC", serif'
  ctx.fillText(`${t('连续阅读')} ${summary.currentStreak} ${t('天')} · ${t('最长')} ${summary.longestStreak} ${t('天')}`, 450, 220)

  ;STREAK_MILESTONES.forEach((value, index) => {
    const unlocked = summary.longestStreak >= value
    const y = BADGE_FIRST_Y + index * badgeSpacing
    ctx.beginPath()
    ctx.arc(450, y, 82, 0, Math.PI * 2)
    ctx.fillStyle = unlocked ? palette.accent : palette.line
    ctx.fill()
    ctx.strokeStyle = unlocked ? palette.sheet : palette.muted
    ctx.lineWidth = 8
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    if (unlocked) {
      ctx.moveTo(416, y + 2)
      ctx.lineTo(440, y + 26)
      ctx.lineTo(486, y - 24)
    } else {
      ctx.moveTo(430, y)
      ctx.lineTo(470, y)
    }
    ctx.stroke()
    ctx.fillStyle = unlocked ? palette.ink : palette.muted
    ctx.font = '500 32px "Songti SC", serif'
    ctx.fillText(`${value} ${t('天')}`, 450, y + 140)
    ctx.fillStyle = palette.muted
    ctx.font = '20px "Songti SC", serif'
    ctx.fillText(unlocked ? t('已达成') : t('未解锁'), 450, y + 174)
  })

  ctx.fillStyle = palette.muted
  ctx.font = '18px "Songti SC", serif'
  ctx.fillText(`${t('页边')} · ${new Date().toLocaleDateString()}`, 450, 1120)
  return canvas.toDataURL('image/png')
}

/** 图片导出目前占用的互斥槽位；"badge" 与月/年/对比图共用一套「正在生成图片…」禁用态。 */
