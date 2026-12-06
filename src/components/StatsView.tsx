import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type { AiUsageSummary, BookSummary, NoteQualitySummary } from '../../shared/types.js'
import { sharePalette, type ShareTheme } from '../lib/share-card.js'
import { messageOf } from '../lib/errors.js'
import { usePublications } from '../hooks/usePublications.js'
import { platformDistribution } from '../lib/publish-tracking.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Select } from './Select.js'
import { XhsCarouselDialog } from './XhsCarouselDialog.js'
import { defaultMeasureContext, planYearReportCarousel, type XhsCarouselPlan } from '../lib/xhs-carousel.js'
import { buildYearReport, extractSummaryLine, type YearReportInput } from '../lib/year-report.js'
import {
  getReadingMonth,
  getReadingSummary,
  getReadingYear,
  getReadingHeatmap,
  nextStreakMilestone,
  readingCsv,
  STREAK_MILESTONES,
} from '../lib/reading-stats.js'

function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} ${t('分钟')}`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} ${t('小时')} ${rest} ${t('分')}` : `${hours} ${t('小时')}`
}

function formatCost(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return `¥${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`
}

/**
 * token 数来自 `bridge.getAiUsage`（IPC → DB），字段缺失时会拿到 `undefined`/`NaN`：
 * `Math.round(NaN)` 仍是 `NaN`，`toLocaleString()` 会把它渲染成字面量 “NaN”（#72）。
 * 口径与同文件的 `formatCost` 一致：非有限值直接显示占位符。
 */
function formatTokens(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return Math.max(0, Math.round(value)).toLocaleString()
}

/**
 * 热力图时间范围（#73）。
 *
 * 原先写成 `[[90, t('90 天')], …]` 这样的混合元组数组，TS 推断成 `(string | number)[][]`，
 * 取值时不得不写 `days as number` 断言 —— 元素顺序被调换也发现不了。用具名对象后
 * `days` 天然是 number，断言可以删掉。`label` 存中文原文、渲染处才 `t()`：在模块作用域调用
 * `t()` 会把 import 那一刻的语言固化，运行期切语言后按钮文案不再变化。
 */
const HEATMAP_RANGES: ReadonlyArray<{ days: number; label: string }> = [
  { days: 90, label: '90 天' },
  { days: 180, label: '半年' },
  { days: 365, label: '一年' },
]

/**
 * 热力图分级阈值的**唯一**定义（#261）：读满 5 分钟 / 15 分钟 / 30 分钟各升一级，
 * 与 `level-0…level-4` 五个样式档位一一对应。原来是 JSX 里四层嵌套三元 + 三个裸数字，
 * 调阈值要进渲染代码里找；现在阈值有了名字，legend 的 `[0,1,2,3,4]` 也由 `HEAT_LEVELS` 派生。
 */
const HEAT_THRESHOLDS = [300, 900, 1800] as const
const HEAT_LEVELS = [0, 1, 2, 3, 4] as const

/**
 * AI 一句话年度总结的 token 预算估算（与小红书覆盖检查同一套粗算口径）：
 * lab `annual-report` 在主进程取全库最近 300 条笔记、`notesDigest` 截到 2.4 万字符，按 0.7 token/字估。
 */
const AI_SUMMARY_INPUT_TOKENS = 18_000
const AI_SUMMARY_OUTPUT_TOKENS = 2_000

function heatLevel(seconds: number): number {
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
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  const chars = [...text]
  const ellipsis = '…'
  let end = chars.length
  while (end > 0 && ctx.measureText(`${chars.slice(0, end).join('')}${ellipsis}`).width > maxWidth) end--
  if (end === 0) return ellipsis
  return `${chars.slice(0, end).join('').trimEnd()}${ellipsis}`
}

function drawStatsImage(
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
  ctx.fillText(`🔥 ${t('连续阅读')} ${summary.currentStreak} ${t('天')} · ${t('最长')} ${summary.longestStreak} ${t('天')}`, 80, 570)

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
const BADGE_FIRST_Y = 320
/** 最后一枚徽章的中心线允许到达的高度：再往下会压到页脚（y=1120）上方的留白。 */
const BADGE_LAST_Y = 780
const BADGE_MAX_STEP = 230

function badgeStep(count: number): number {
  if (count <= 1) return 0
  return Math.min(BADGE_MAX_STEP, (BADGE_LAST_Y - BADGE_FIRST_Y) / (count - 1))
}

function drawBadgeImage(summary: ReturnType<typeof getReadingSummary>, theme: ShareTheme): string {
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
    ctx.fillStyle = unlocked ? palette.sheet : palette.muted
    ctx.font = '64px "Songti SC", serif'
    ctx.fillText(unlocked ? '★' : '☆', 450, y + 24)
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
type ImageBusy = 'month' | 'year' | 'compare' | 'badge'

/** 「已复制」提示的存活时间。 */
const COPIED_MS = 1600

interface StatsViewProps {
  books: BookSummary[]
  onBack(): void
  onOpenWeeklyReview?(): void
  onOpenWeeklyReviews?(): void
  onSaveWeeklyReview?(markdown: string): Promise<void>
}

export function StatsView({ books, onBack, onOpenWeeklyReview, onOpenWeeklyReviews, onSaveWeeklyReview }: StatsViewProps): JSX.Element {
  useLocale()
  const [offset, setOffset] = useState(0)
  const [heatmapDays, setHeatmapDays] = useState(365)
  const [yearOffset, setYearOffset] = useState(0)
  // 年度报告入口状态：年份默认今年；AI 总结开关默认关（开着会在生成前明示成本）。
  const [reportYear, setReportYear] = useState(() => new Date().getFullYear())
  const [withAiSummary, setWithAiSummary] = useState(false)
  const [reportBusy, setReportBusy] = useState<'reading' | 'ai' | null>(null)
  const [reportPlan, setReportPlan] = useState<XhsCarouselPlan | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [imageBusy, setImageBusy] = useState<ImageBusy | null>(null)
  const [savingReview, setSavingReview] = useState(false)
  const [badgeTheme, setBadgeTheme] = useState<ShareTheme>(() => {
    try {
      return localStorage.getItem('reading-notes-badge-theme') === 'ink' ? 'ink' : 'paper'
    } catch {
      return 'paper'
    }
  })
  const [notice, setNotice] = useState<string | null>(null)
  const [aiUsage, setAiUsage] = useState<AiUsageSummary | null>(null)
  const [noteQuality, setNoteQuality] = useState<NoteQualitySummary | null>(null)
  const [qualityError, setQualityError] = useState<string | null>(null)
  /**
   * 产出：发表台账（全量）+ 已采纳草稿数。
   *
   * `usePublications` 一次拉全库台账，`platformDistribution` 在前端聚合，
   * 不新增统计通道——台账本机规模小，聚合口径又能跟内容库共用同一份行数据。
   * 已采纳草稿数走 `listContentPage` 的 `total`（服务端计数），不取回整页条目。
   */
  const ledger = usePublications()
  const [adoptedCount, setAdoptedCount] = useState<number | null>(null)
  /**
   * 失效刷新计数（#156）。统计来自三处会变的来源：本机 localStorage 里的阅读记录、
   * 主进程的 AI 用量表、笔记表。原来 `summary`/`heatmap`/`month`/`year` 全部 `useMemo(..., [])`、
   * 两条 IPC 也只在挂载时拉一次，于是「存为本周复盘笔记」之后笔记总数还是旧值，
   * 同步合并写进来的阅读记录也永远不会出现在图表里。这个计数进所有派生量的依赖，
   * `refreshStats()` 只负责让它 +1（保存成功后自动调一次，页面右上角也留了手动入口）。
   */
  const [statsTick, setStatsTick] = useState(0)
  const copiedTimerRef = useRef<number | null>(null)
  const summary = useMemo(() => getReadingSummary(), [statsTick])
  const heatmap = useMemo(() => getReadingHeatmap(heatmapDays), [heatmapDays, statsTick])
  const month = useMemo(() => getReadingMonth(offset), [offset, statsTick])
  const year = useMemo(() => getReadingYear(yearOffset), [yearOffset, statsTick])
  const previousYear = useMemo(() => getReadingYear(yearOffset - 1), [yearOffset, statsTick])
  const titleOf = useMemo(() => {
    const map = new Map(books.map((book) => [book.id, book.title]))
    return (bookId: string) => map.get(bookId) ?? t('已移除的书')
  }, [books])

  /**
   * 年份下拉的候选：轻量来源（书目时间、发表台账、本机阅读统计逐年回扫 10 年）取并集，
   * 挂载时不再为「列年份」拉全库笔记；点生成后 `buildYearReport` 才是权威口径。
   */
  const reportYears = useMemo(() => {
    const years = new Set<number>([new Date().getFullYear()])
    const pushYear = (value: string | null | undefined): void => {
      const parsed = Number((value ?? '').slice(0, 4))
      if (Number.isInteger(parsed) && parsed >= 1970) years.add(parsed)
    }
    for (const book of books) pushYear(book.lastOpenedAt ?? book.createdAt)
    for (const item of ledger.publications) pushYear(item.publishedAt)
    for (let scan = 0; scan >= -10; scan--) {
      const scanned = getReadingYear(scan)
      if (scan === 0 || scanned.seconds > 0) years.add(scanned.year)
    }
    return [...years].sort((left, right) => right - left)
  }, [books, ledger.publications, statsTick])

  useEffect(() => {
    let cancelled = false
    setQualityError(null)
    void bridge
      .getAiUsage(30)
      .then((usage) => {
        if (!cancelled) setAiUsage(usage)
      })
      .catch((error: unknown) => {
        // 失败与「今天确实没有用量」必须能区分开：这里同时清掉数据并留下可读的错误。
        if (cancelled) return
        setAiUsage(null)
        setQualityError(`${t('读取 AI 用量失败：')}${messageOf(error)}`)
      })
    void bridge
      .getNoteQuality()
      .then((quality) => {
        if (!cancelled) setNoteQuality(quality)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setNoteQuality(null)
        setQualityError(`${t('读取笔记质量失败：')}${messageOf(error)}`)
      })
    void bridge
      .listContentPage({ status: 'adopted', limit: 1 })
      .then((page) => {
        if (!cancelled) setAdoptedCount(page.total)
      })
      .catch(() => {
        // 产出区块的另一半（发表次数）来自 ledger，这里失败只让「已采纳」显示成占位符，
        // 不抢 `qualityError` 的坑：那个文案挂在 AI 用量/笔记质量两处，混用会指错原因。
        if (!cancelled) setAdoptedCount(null)
      })
    return () => {
      cancelled = true
    }
  }, [statsTick])

  // 「已复制」提示的计时器：句柄进 ref，连续点击先清再排，卸载时清掉，避免对已卸载组件 setState。
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  function refreshStats(): void {
    setStatsTick((value) => value + 1)
  }

  function flashCopied(): void {
    setCopied(true)
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      setCopied(false)
    }, COPIED_MS)
  }

  /**
   * 月图 / 年图 / 对比图 / 分享徽章共用一条导出链路：忙槽位、错误文案、保存提示只有一份实现，
   * 徽章不再借用 `imageBusy === 'month'`（那样生成徽章时「导出月图」会显示成「正在生成图片…」）。
   */
  async function runImageExport(busy: ImageBusy, fileName: string, render: () => string): Promise<void> {
    setImageBusy(busy)
    setNotice(null)
    try {
      const dataUrl = render()
      if (!dataUrl) throw new Error(t('无法生成统计图片。'))
      const result = await bridge.saveImage(dataUrl, fileName)
      if (result.saved) setNotice(`${t('已保存到')} ${result.path}`)
    } catch (error) {
      setNotice(messageOf(error))
    } finally {
      setImageBusy(null)
    }
  }

  async function exportImage(mode: 'month' | 'year' | 'compare'): Promise<void> {
    const name =
      mode === 'compare'
        ? `reading-stats-compare-${year.year}.png`
        : mode === 'year'
          ? `reading-stats-${year.year}.png`
          : `reading-stats-${month.label}.png`
    await runImageExport(mode, name, () => drawStatsImage(summary, month, year, previousYear, titleOf, mode))
  }

  /**
   * 年度报告（v0.3）。数据组装全程本地：书目（props 里已有）、全库笔记、按天阅读秒数
   * （`getReadingStats`）、发表台账（`ledger`）、活跃内容创建时间；「AI 一句话年度总结」
   * 是默认关闭的可选项，走既有 lab 工具通道 `runLab('annual-report')`，发起前明示成本。
   */
  async function collectDraftCreatedAts(): Promise<string[]> {
    const createdAts: string[] = []
    let offset = 0
    // `status='active'` 与内容库默认视图同口径（排除归档/删除）；封顶 2 000 条，
    // 再多样本年份的「产出草稿」也只影响这一个数字，不值得把渲染线程挂住。
    for (;;) {
      const page = await bridge.listContentPage({ status: 'active', limit: 200, offset })
      createdAts.push(...page.items.map((item) => item.createdAt))
      offset += page.items.length
      if (page.items.length === 0 || offset >= Math.min(page.total, 2000)) break
    }
    return createdAts
  }

  /** 确认后生成一句话总结；失败或用户取消返回 null，报告本体照常生成。 */
  async function generateAiSummaryLine(): Promise<string | null> {
    const settings = await bridge.getSettings().catch(() => null)
    const price = settings ? settings.aiPricing[settings.notesModel || settings.model] : null
    const costHint = price
      ? `，${t('估算约')} ¥${(
          (AI_SUMMARY_INPUT_TOKENS / 1_000_000) * price.inputPerMTokens +
          (AI_SUMMARY_OUTPUT_TOKENS / 1_000_000) * price.outputPerMTokens
        ).toFixed(3)}`
      : ''
    const confirmed = await confirmDialog({
      title: t('AI 一句话年度总结'),
      message: `${t('这会调用工作台模型生成一次年度总结：按全库最近 300 条笔记取样，预计输入约')} ${AI_SUMMARY_INPUT_TOKENS.toLocaleString()} token，${t('输出约')} ${AI_SUMMARY_OUTPUT_TOKENS.toLocaleString()} token${costHint}。${t('实际费用以你在设置里填写/配置的价格为准；继续？')}`,
      confirmLabel: t('生成总结'),
    })
    if (!confirmed) return null
    setReportBusy('ai')
    try {
      const labReport = await bridge.runLab({ tool: 'annual-report' })
      return extractSummaryLine(labReport.markdown)
    } catch (error) {
      setNotice(`${t('AI 年度总结生成失败：')}${messageOf(error)}${t('报告将不带 AI 总结。')}`)
      return null
    }
  }

  async function generateYearReport(): Promise<void> {
    if (reportBusy !== null) return
    setReportBusy('reading')
    setNotice(null)
    try {
      const [readingStats, libraryNotes, publications] = await Promise.all([
        bridge.getReadingStats(),
        bridge.listLibraryNotes({ limit: 4000 }),
        ledger.publications.length > 0 ? Promise.resolve(ledger.publications) : bridge.listPublications(),
      ])
      const draftCreatedAts = await collectDraftCreatedAts().catch(() => [] as string[])
      let aiSummary: string | null = null
      if (withAiSummary) {
        aiSummary = await generateAiSummaryLine()
        setReportBusy('reading')
      }
      const input: YearReportInput = {
        books,
        notes: libraryNotes,
        readingDays: readingStats.days,
        publications,
        contentCreatedAts: draftCreatedAts,
        aiSummary,
      }
      const report = buildYearReport(input, reportYear)
      if (!report.hasData) {
        setNotice(`${reportYear} ${t('年还没有可进报告的阅读数据。')}`)
        return
      }
      let brand = ''
      try {
        brand = localStorage.getItem('reading-notes-share-brand') ?? ''
      } catch {
        // 忽略存储失败。
      }
      const plan = planYearReportCarousel(report, { brand, measure: defaultMeasureContext() })
      setReportPlan(plan)
      setReportOpen(true)
    } catch (error) {
      setNotice(messageOf(error))
    } finally {
      setReportBusy(null)
    }
  }

  function weeklyMarkdown(): string {
    const activeDays = summary.days.slice(-7).filter((day) => day.seconds > 0).length
    const lines = [
      `# ${t('本周复盘')} · ${summary.days[summary.days.length - 1]?.date ?? ''}`,
      '',
      `- ${t('本周阅读')}：${duration(summary.weekSeconds)}`,
      `- ${t('读了')} ${activeDays} ${t('天')}`,
      `- ${t('连续阅读')}：${summary.currentStreak} ${t('天')}`,
    ]
    for (const book of summary.books.slice(0, 5)) {
      lines.push(`- ${titleOf(book.bookId)}：${duration(book.seconds)}`)
    }
    return lines.join('\n')
  }

  const maxDay = Math.max(1, ...month.days.map((day) => day.seconds))
  const maxBook = Math.max(1, ...summary.books.map((book) => book.seconds))
  const maxYearMonth = Math.max(1, ...year.months.map((item) => item.seconds))
  // 年度对比图的两组柱子共用同一根基线，最大值只需算一次。
  // 原先写在 `year.months.map` 的循环体里，12 次迭代每次都重新遍历 24 个月（#198）。
  const maxCompareMonth = Math.max(
    1,
    ...year.months.map((item) => item.seconds),
    ...previousYear.months.map((item) => item.seconds),
  )
  const cards = [
    { label: t('今日'), value: summary.todaySeconds },
    { label: t('本周'), value: summary.weekSeconds },
    { label: month.label, value: month.seconds },
    { label: t('累计'), value: summary.totalSeconds },
  ]
  /** 发表按平台的分布（「其他」按自填名分开计），产出区块用它。 */
  const distribution = platformDistribution(ledger.publications)

  return (
    <main className="stats-view">
      <div className="stats-view-head fade-up">
        <button type="button" className="text-button muted" onClick={onBack}>
          ← {t('返回')}
        </button>
        <div className="stats-view-title-row">
          <h1>{t('阅读统计')}</h1>
          <div className="stats-view-actions">
            <button
              type="button"
              className="text-button"
              onClick={() => {
                // IPC 剪贴板写入会 reject（主进程剪贴板不可用、平台限制），必须给用户一条可读的失败提示。
                void (async () => {
                  setNotice(null)
                  try {
                    await bridge.copyText(readingCsv(month))
                    flashCopied()
                  } catch (error) {
                    setCopied(false)
                    setNotice(`${t('复制失败：')}${messageOf(error)}`)
                  }
                })()
              }}
            >
              {copied ? t('已复制') : t('复制 CSV')}
            </button>
            <button type="button" className="text-button" onClick={refreshStats}>
              {t('刷新')}
            </button>
            <button
              type="button"
              className="text-button"
              disabled={imageBusy !== null}
              onClick={() => void exportImage('month')}
            >
              {imageBusy === 'month' ? t('正在生成图片…') : t('导出月图')}
            </button>
            <button
              type="button"
              className="text-button"
              disabled={imageBusy !== null}
              onClick={() => void exportImage('year')}
            >
              {imageBusy === 'year' ? t('正在生成图片…') : t('导出年图')}
            </button>
            <button
              type="button"
              className="text-button"
              disabled={imageBusy !== null}
              onClick={() => void exportImage('compare')}
            >
              {imageBusy === 'compare' ? t('正在生成图片…') : t('导出对比图')}
            </button>
          </div>
        </div>
        <p>{t('看看时间花在了哪些书和哪些日子上。')}</p>
        {/* 首屏就说明「为什么现在全是 0」：原来这句埋在页面最底部，新用户看不到，只看到一排空数据。 */}
        {summary.totalSeconds === 0 ? (
          <p className="field-hint stats-firstrun-hint">{t('阅读满 15 秒后才会开始记录；读几页再回来就能看到数据。')}</p>
        ) : null}
        {/* 空态=教程：一次都没读过时，整页数字全 0，光解释「为什么是 0」不够，
            还要告诉人怎么让这些数字长出来。有数据后整块消失。 */}
        {summary.totalSeconds === 0 ? (
          <div className="stats-firstrun howto">
            <p className="howto-lead">{t('读起来，这些数字自己会长：')}</p>
            <ol className="howto-steps">
              <li className="howto-step">
                <span className="howto-step-index" aria-hidden="true">1</span>
                <span className="howto-step-body">
                  <strong>{t('打开一本书')}</strong>
                  <span>{t('书架里接着上次的地方读，或从头开始。')}</span>
                </span>
              </li>
              <li className="howto-arrow" aria-hidden="true">→</li>
              <li className="howto-step">
                <span className="howto-step-index" aria-hidden="true">2</span>
                <span className="howto-step-body">
                  <strong>{t('停在同一页看几眼')}</strong>
                  <span>{t('每 15 秒记一次，连续 2 分钟不动会暂停计时。')}</span>
                </span>
              </li>
              <li className="howto-arrow" aria-hidden="true">→</li>
              <li className="howto-step">
                <span className="howto-step-index" aria-hidden="true">3</span>
                <span className="howto-step-body">
                  <strong>{t('回来看看花了多久')}</strong>
                  <span>{t('热力图、连续天数和按书统计都会跟着更新。')}</span>
                </span>
              </li>
            </ol>
            <div className="howto-actions">
              <button type="button" className="primary-button" onClick={onBack}>
                {t('去读书')}
              </button>
            </div>
          </div>
        ) : null}
        {summary.currentStreak > 0 ? (
          <p className="stats-streak">
            🔥 {t('连续阅读')} {summary.currentStreak} {t('天')}
            {(() => {
              const next = nextStreakMilestone(summary.currentStreak)
              return next ? ` · ${t('距离')} ${next.next} ${t('天还差')} ${next.remaining} ${t('天')}` : ''
            })()}
            {' · '}
            {t('最长')} {summary.longestStreak} {t('天')}
          </p>
        ) : null}
      </div>

      <div className="stats-grid fade-up" style={{ animationDelay: '45ms' }}>
        {cards.map((card) => (
          <div key={card.label} className="stats-card">
            <span>{card.label}</span>
            <strong>{duration(card.value)}</strong>
          </div>
        ))}
      </div>

      <section className="stats-section reading-heatmap fade-up" style={{ animationDelay: '90ms' }}>
        <div className="stats-section-head">
          <h2>{t('阅读热力图')}</h2>
          <div className="heatmap-range">
            {HEATMAP_RANGES.map((range) => (
              <button
                key={range.days}
                type="button"
                className={heatmapDays === range.days ? 'active' : ''}
                onClick={() => setHeatmapDays(range.days)}
              >
                {t(range.label)}
              </button>
            ))}
          </div>
        </div>
        <div
          className="heatmap-grid"
          role="img"
          aria-label={`${t('最近')} ${heatmapDays} ${t('天阅读热力图')}`}
        >
          {heatmap.map((day) => {
            const level = heatLevel(day.seconds)
            return <span key={day.date} className={`heatmap-cell level-${level}`} title={`${day.date} · ${duration(day.seconds)}`} />
          })}
        </div>
        <div className="heatmap-legend">
          <span>{t('少')}</span>
          {HEAT_LEVELS.map((level) => <span key={level} className={`heatmap-cell level-${level}`} />)}
          <span>{t('多')}</span>
        </div>
      </section>

      <section className="stats-section">
        <div className="stats-month-head">
          <h3>{t('里程碑')}</h3>
          {summary.longestStreak >= 7 ? (
            <div className="stats-badge-actions">
              <div className="segmented compact">
                <button
                  type="button"
                  className={badgeTheme === 'paper' ? 'active' : ''}
                  onClick={() => {
                    setBadgeTheme('paper')
                    try {
                      localStorage.setItem('reading-notes-badge-theme', 'paper')
                    } catch {
                      // 忽略。
                    }
                  }}
                >
                  {t('纸')}
                </button>
                <button
                  type="button"
                  className={badgeTheme === 'ink' ? 'active' : ''}
                  onClick={() => {
                    setBadgeTheme('ink')
                    try {
                      localStorage.setItem('reading-notes-badge-theme', 'ink')
                    } catch {
                      // 忽略。
                    }
                  }}
                >
                  {t('墨')}
                </button>
              </div>
              <button
                type="button"
                className="text-button"
                disabled={imageBusy !== null}
                onClick={() => {
                  void runImageExport('badge', 'reading-milestones.png', () => drawBadgeImage(summary, badgeTheme))
                }}
              >
                {imageBusy === 'badge' ? t('正在生成图片…') : t('分享徽章')}
              </button>
            </div>
          ) : null}
        </div>
        <div className="stats-badges">
          {STREAK_MILESTONES.map((value) => {
            const unlocked = summary.longestStreak >= value
            return (
              <div key={value} className={`stats-badge${unlocked ? ' is-unlocked' : ''}`}>
                <span className="stats-badge-icon">{unlocked ? '★' : '☆'}</span>
                <strong>{value} {t('天')}</strong>
                <small>{unlocked ? t('已达成') : t('未解锁')}</small>
              </div>
            )
          })}
        </div>
      </section>

      <section className="stats-section stats-weekly">
        <h3>{t('本周复盘')}</h3>
        <p>
          {t('本周阅读')} {duration(summary.weekSeconds)} · {t('读了')}{' '}
          {summary.days.slice(-7).filter((day) => day.seconds > 0).length} {t('天')}
        </p>
        <div className="stats-weekly-actions">
          {onOpenWeeklyReview ? (
            <button type="button" className="ghost-button small" onClick={onOpenWeeklyReview}>
              {t('去工作台做本周复盘')}
            </button>
          ) : null}
          {onOpenWeeklyReviews ? (
            <button type="button" className="ghost-button small" onClick={onOpenWeeklyReviews}>
              {t('查看历次周复盘')}
            </button>
          ) : null}
          {onSaveWeeklyReview ? (
            <button
              type="button"
              className="ghost-button small"
              disabled={savingReview}
              onClick={() => {
                void (async () => {
                  setSavingReview(true)
                  setNotice(null)
                  try {
                    await onSaveWeeklyReview(weeklyMarkdown())
                    setNotice(t('已存为笔记。'))
                    // 新笔记落库后「笔记质量」的总数/通过率都变了：这里主动失效一次（#156）。
                    refreshStats()
                  } catch (error) {
                    setNotice(messageOf(error))
                  } finally {
                    setSavingReview(false)
                  }
                })()
              }}
            >
              {savingReview ? t('保存中…') : t('存为本周复盘笔记')}
            </button>
          ) : null}
        </div>
        <p className="muted stats-weekly-hint">
          {t('「去工作台」会调用模型生成复盘报告；「存为本周复盘」只保存本地阅读统计，不调用模型。')}
        </p>
      </section>

      <section className="stats-section fade-up" style={{ animationDelay: '135ms' }}>
        <div className="stats-month-head">
          <h3>{t('月度')}</h3>
          <div className="stats-month-nav">
            <button type="button" className="text-button" onClick={() => setOffset((value) => value - 1)}>
              ‹ {t('上个月')}
            </button>
            <strong>{month.label}</strong>
            <button
              type="button"
              className="text-button"
              onClick={() => setOffset((value) => Math.min(0, value + 1))}
              disabled={offset >= 0}
            >
              {t('下个月')} ›
            </button>
          </div>
        </div>
        <div className="stats-month-days">
          {month.days.map((day) => (
            <div key={day.date} className="stats-month-day" title={`${day.date} · ${duration(day.seconds)}`}>
              <div className="stats-month-track">
                <span style={{ height: `${Math.max(2, (day.seconds / maxDay) * 100)}%` }} />
              </div>
              <small>{Number(day.date.slice(8))}</small>
            </div>
          ))}
        </div>
        <p className="field-hint">{month.label} · {duration(month.seconds)}</p>
      </section>

      <section className="stats-section fade-up" style={{ animationDelay: '180ms' }}>
        <div className="stats-month-head">
          <h3>{t('年度')}</h3>
          <div className="stats-month-nav">
            <button type="button" className="text-button" onClick={() => setYearOffset((value) => value - 1)}>
              ‹ {t('上一年')}
            </button>
            <strong>{year.year}</strong>
            <button
              type="button"
              className="text-button"
              onClick={() => setYearOffset((value) => Math.min(0, value + 1))}
              disabled={yearOffset >= 0}
            >
              {t('下一年')} ›
            </button>
          </div>
        </div>
        <div className="stats-year-months">
          {year.months.map((item) => (
            <div key={item.month} className="stats-year-month" title={`${item.month} · ${duration(item.seconds)}`}>
              <div className="stats-month-track">
                <span style={{ height: `${Math.max(2, (item.seconds / maxYearMonth) * 100)}%` }} />
              </div>
              <small>{Number(item.month.slice(5))}</small>
            </div>
          ))}
        </div>
        <p className="field-hint">{year.year} · {duration(year.seconds)}</p>
      </section>

      <section className="stats-section fade-up" style={{ animationDelay: '225ms' }}>
        <h3>{t('年度对比')}</h3>
        <div className="stats-compare">
          <div className="stats-compare-item">
            <span>{year.year}</span>
            <strong>{duration(year.seconds)}</strong>
            <small>{year.activeDays} {t('天')}</small>
          </div>
          <div className="stats-compare-delta">
            {previousYear.seconds > 0
              ? `${year.seconds >= previousYear.seconds ? '+' : ''}${Math.round(((year.seconds - previousYear.seconds) / previousYear.seconds) * 100)}%`
              : t('无上年数据')}
          </div>
          <div className="stats-compare-item">
            <span>{previousYear.year}</span>
            <strong>{duration(previousYear.seconds)}</strong>
            <small>{previousYear.activeDays} {t('天')}</small>
          </div>
        </div>
        <div className="stats-compare-chart">
          {year.months.map((item, index) => {
            const previous = previousYear.months[index]?.seconds ?? 0
            return (
              <div key={item.month} className="stats-compare-month">
                <div className="stats-compare-bars">
                  <span
                    className="current"
                    style={{ height: `${Math.max(2, (item.seconds / maxCompareMonth) * 100)}%` }}
                  />
                  <span
                    className="previous"
                    style={{ height: `${Math.max(2, (previous / maxCompareMonth) * 100)}%` }}
                  />
                </div>
                <small>{index + 1}</small>
              </div>
            )
          })}
        </div>
        <div className="stats-compare-legend">
          <span className="current" /> {year.year}
          <span className="previous" /> {previousYear.year}
        </div>
      </section>

      <section className="stats-section fade-up" style={{ animationDelay: '270ms' }}>
        <h3>{t('按书统计')}</h3>
        {summary.books.length === 0 ? (
          <>
            <p className="muted">{t('还没有阅读记录。')}</p>
            <p className="field-hint">
              {t('打开一本书开始阅读，停留时长会自动累计到这里。')}{' '}
              <button type="button" className="text-button" onClick={onBack}>
                {t('去读书')}
              </button>
            </p>
          </>
        ) : (
          <div className="stats-books">
            {summary.books.slice(0, 10).map((book) => (
              <div key={book.bookId} className="stats-book">
                <span className="stats-book-title">{titleOf(book.bookId)}</span>
                <div className="stats-book-track">
                  <span style={{ width: `${Math.max(2, (book.seconds / maxBook) * 100)}%` }} />
                </div>
                <span className="stats-book-time">{duration(book.seconds)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="stats-section">
        <h3>{t('产出')}</h3>
        {ledger.error ? (
          <div className="inline-error" role="alert">
            {ledger.error}
            <button type="button" className="text-button" onClick={ledger.refresh}>
              {t('重试')}
            </button>
          </div>
        ) : adoptedCount === null && ledger.publications.length === 0 ? (
          <>
            <p className="muted">{t('还没有可统计的产出。')}</p>
            <p className="field-hint">{t('让 AI 生成内容并采用，再在内容库里记下它发到了哪个平台，这里就会汇总。')}</p>
          </>
        ) : (
          <>
            <div className="stats-cards">
              <div className="stats-card">
                <span>{t('已采纳草稿')}</span>
                <strong>{adoptedCount === null ? '—' : adoptedCount.toLocaleString()}</strong>
              </div>
              <div className="stats-card">
                <span>{t('发表总次数')}</span>
                <strong>{ledger.publications.length.toLocaleString()}</strong>
              </div>
              <div className="stats-card">
                <span>{t('发表过的内容')}</span>
                <strong>{new Set(ledger.publications.map((item) => item.contentId)).size.toLocaleString()}</strong>
              </div>
              <div className="stats-card">
                <span>{t('涉及平台')}</span>
                <strong>{distribution.length.toLocaleString()}</strong>
              </div>
            </div>
            {distribution.length > 0 ? (
              <div className="stats-usage-list">
                <span className="stats-usage-label">{t('按平台')}</span>
                {distribution.slice(0, 8).map((item) => (
                  <div key={`${item.platform}:${item.platformCustom ?? ''}`} className="stats-usage-row">
                    <span>
                      <span className="pub-badge" aria-hidden="true">
                        {item.short}
                      </span>
                      {t(item.label)}
                    </span>
                    <span>
                      {item.count.toLocaleString()} {t('次发表')}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="field-hint">{t('还没有发表记录：导出之后在弹窗里记一笔，或在内容库里点「记一笔」。')}</p>
            )}
          </>
        )}
      </section>

      <section className="stats-section stats-year-report fade-up" style={{ animationDelay: '315ms' }}>
        <div className="stats-section-head">
          <h3>{t('年度报告')}</h3>
        </div>
        <p>
          {t('把今年的书、时间、卡片、产出和金句排成 6–9 张小红书图文；数据全部来自本机，默认不调用模型。')}
        </p>
        <div className="year-report-controls">
          <Select
            ariaLabel={t('选择年份')}
            value={String(reportYear)}
            onChange={(value) => {
              const parsed = Number(value)
              if (Number.isInteger(parsed)) setReportYear(parsed)
            }}
            options={reportYears.map((value) => ({ value: String(value), label: String(value) }))}
          />
          <label className="year-report-ai-toggle">
            <input
              type="checkbox"
              checked={withAiSummary}
              onChange={(event) => setWithAiSummary(event.target.checked)}
            />
            {t('AI 一句话年度总结')}
          </label>
          <button
            type="button"
            className="primary-button small"
            disabled={reportBusy !== null}
            onClick={() => void generateYearReport()}
          >
            {reportBusy === 'ai'
              ? t('AI 总结生成中…')
              : reportBusy === 'reading'
                ? t('正在汇总年度报告…')
                : `${t('生成')} ${reportYear} ${t('年度报告')}`}
          </button>
        </div>
        <p className="field-hint">
          {withAiSummary
            ? t('AI 总结会调用工作台模型并产生费用（发起前会再确认一次）；关闭时整个报告全程不调用模型。')
            : t('可选打开「AI 一句话年度总结」：那一步会调用模型并明示估算费用。')}
        </p>
      </section>

      <section className="stats-section">
        <h3>{t('笔记质量')}</h3>
        {noteQuality && noteQuality.total > 0 ? (
          <>
            <div className="stats-cards">
              <div className="stats-card">
                <span>{t('笔记总数')}</span>
                <strong>{noteQuality.total.toLocaleString()}</strong>
              </div>
              <div className="stats-card">
                <span>{t('AI 生成')}</span>
                <strong>{noteQuality.ai.toLocaleString()}</strong>
              </div>
              <div className="stats-card">
                <span>{t('引用核对通过率')}</span>
                <strong>{Math.round(noteQuality.verifiedRate * 100)}%</strong>
              </div>
              <div className="stats-card">
                <span>{t('人工修改')}</span>
                <strong>{noteQuality.edited.toLocaleString()}</strong>
              </div>
            </div>
            <p className="field-hint">
              {t('核对通过率只统计带原文依据的笔记：')}
              {noteQuality.verified.toLocaleString()} / {noteQuality.quoted.toLocaleString()}
              {t(' 条能在原文里逐字找到。')}
            </p>
          </>
        ) : qualityError ? null : (
          <>
            <p className="muted">{t('还没有笔记。')}</p>
            <p className="field-hint">{t('阅读时选中正文记下想法，或在「本章笔记」点「读薄这一章」自动生成卡片，都会汇总在这里。')}</p>
          </>
        )}
      </section>

      <section className="stats-section">
        <h3>{t('AI 用量')}</h3>
        {aiUsage && aiUsage.totalCalls > 0 ? (
          <>
            <div className="stats-cards">
              <div className="stats-card">
                <span>{t('近 30 天调用')}</span>
                <strong>{aiUsage.totalCalls.toLocaleString()}</strong>
              </div>
              <div className="stats-card">
                <span>{t('输入 / 输出')}</span>
                <strong>
                  {formatTokens(aiUsage.totalInputTokens)} / {formatTokens(aiUsage.totalOutputTokens)}
                </strong>
              </div>
              <div className="stats-card">
                <span>{t('估算费用')}</span>
                {/* 未知计价不能显示成 ¥0：那是「没配价格」，不是「没花钱」。 */}
                <strong>
                  {aiUsage.totalUnpricedCalls > 0 && aiUsage.totalCost <= 0 ? t('未知计价') : formatCost(aiUsage.totalCost)}
                </strong>
              </div>
              <div className="stats-card">
                <span>{t('缓存命中')}</span>
                <strong>
                  {aiUsage.totalCacheHits.toLocaleString()} {t('次')} · {formatTokens(aiUsage.totalCacheTokens)}
                </strong>
              </div>
            </div>
            <p className="field-hint">
              {t('费用按设置里的模型价格估算；没填价格时只显示 token。总失败')}{' '}
              {aiUsage.totalFailed.toLocaleString()} {t('次。')}
              {aiUsage.totalCacheSavings > 0 ? ` ${t('缓存约省')} ${formatCost(aiUsage.totalCacheSavings)}。` : ''}
            </p>
            {aiUsage.models.length > 0 ? (
              <div className="stats-usage-list">
                <span className="stats-usage-label">{t('按模型')}</span>
                {aiUsage.models.slice(0, 6).map((item) => (
                  <div key={item.model} className="stats-usage-row">
                    <span>{item.model}</span>
                    <span>
                      {item.calls.toLocaleString()} {t('次')} · {formatTokens(item.inputTokens)} /{' '}
                      {formatTokens(item.outputTokens)} ·{' '}
                      {item.unpriced && item.cost <= 0 ? t('未知计价') : formatCost(item.cost)}
                      {item.cacheHits > 0 ? ` · ${t('缓存')} ${item.cacheHits.toLocaleString()} ${t('次')}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            {aiUsage.steps.length > 0 ? (
              <div className="stats-usage-list">
                <span className="stats-usage-label">{t('按任务')}</span>
                {aiUsage.steps.slice(0, 8).map((item) => (
                  <div key={item.step} className="stats-usage-row">
                    <span>{item.step}</span>
                    <span>
                      {item.calls.toLocaleString()} {t('次')} · {formatTokens(item.inputTokens)} /{' '}
                      {formatTokens(item.outputTokens)} · {formatCost(item.cost)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : qualityError ? null : (
          <>
            <p className="muted">{t('还没有 AI 调用记录。')}</p>
            <p className="field-hint">{t('在「本章笔记」点「读薄这一章」、在「成书」里整理整本，调用量与费用会记录在这里。')}</p>
          </>
        )}
      </section>

      {notice ? <p className="field-hint" role="status">{notice}</p> : null}
      {qualityError ? (
        <div className="inline-error" role="alert">
          <p>{qualityError}</p>
          <button type="button" className="text-button" onClick={refreshStats}>
            {t('重试')}
          </button>
        </div>
      ) : null}
      {summary.totalSeconds === 0 ? <p className="field-hint">{t('读几页之后，这里会按天和按书汇总。')}</p> : null}

      {reportOpen && reportPlan ? (
        <XhsCarouselDialog
          fixedPlan={reportPlan}
          headingOverride={`${reportYear} ${t('年度读书报告')}`}
          filePrefix={`${t('页边-')}${reportYear}-`}
          exportFolderName={`${reportYear} ${t('年度读书报告')}`}
          onClose={() => setReportOpen(false)}
        />
      ) : null}
    </main>
  )
}
