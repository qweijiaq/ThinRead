import {
  AI_SUMMARY_INPUT_TOKENS,
  AI_SUMMARY_OUTPUT_TOKENS,
  HEATMAP_RANGES,
  HEAT_LEVELS,
  drawBadgeImage,
  drawStatsImage,
  duration,
  heatLevel,
} from '../lib/stats-images.js'

import { Button } from './Controls.js'
import { Icon } from './icons.js'
import { Checkbox } from './Checkbox.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type { AiUsageSummary, BookSummary, NoteQualitySummary } from '../../shared/types.js'
import type { ShareTheme } from '../lib/share-card.js'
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

/** 格式化成本。 */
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

/** 渲染统计视图组件。 */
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
    /** 推送年份。 */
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

  /** 刷新统计。 */
  function refreshStats(): void {
    setStatsTick((value) => value + 1)
  }

  /** 短暂显示“已复制”状态后自动复位。 */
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

  /** 导出图片。 */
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

  /** 生成年份报告。 */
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

  /** 生成最近一周阅读统计的 Markdown 摘要。 */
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
        <Button type="button" className="text-button muted" onClick={onBack}>
          ← {t('返回')}
        </Button>
        <div className="stats-view-title-row">
          <h1>{t('阅读统计')}</h1>
          <div className="stats-view-actions">
            <Button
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
            </Button>
            <Button type="button" className="text-button" onClick={refreshStats}>
              {t('刷新')}
            </Button>
            <Button
              type="button"
              className="text-button"
              disabled={imageBusy !== null}
              onClick={() => void exportImage('month')}
            >
              {imageBusy === 'month' ? t('正在生成图片…') : t('导出月图')}
            </Button>
            <Button
              type="button"
              className="text-button"
              disabled={imageBusy !== null}
              onClick={() => void exportImage('year')}
            >
              {imageBusy === 'year' ? t('正在生成图片…') : t('导出年图')}
            </Button>
            <Button
              type="button"
              className="text-button"
              disabled={imageBusy !== null}
              onClick={() => void exportImage('compare')}
            >
              {imageBusy === 'compare' ? t('正在生成图片…') : t('导出对比图')}
            </Button>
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
              <Button type="button" className="primary-button" onClick={onBack}>
                {t('去读书')}
              </Button>
            </div>
          </div>
        ) : null}
        {summary.currentStreak > 0 ? (
          <p className="stats-streak">
            {t('连续阅读')} {summary.currentStreak} {t('天')}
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
              <Button
                key={range.days}
                type="button"
                className={heatmapDays === range.days ? 'active' : ''}
                onClick={() => setHeatmapDays(range.days)}
              >
                {t(range.label)}
              </Button>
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
            return <span key={day.date} className={`heatmap-cell level-${level}`} data-tip={`${day.date} · ${duration(day.seconds)}`} />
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
                <Button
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
                </Button>
                <Button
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
                </Button>
              </div>
              <Button
                type="button"
                className="text-button"
                disabled={imageBusy !== null}
                onClick={() => {
                  void runImageExport('badge', 'reading-milestones.png', () => drawBadgeImage(summary, badgeTheme))
                }}
              >
                {imageBusy === 'badge' ? t('正在生成图片…') : t('分享徽章')}
              </Button>
            </div>
          ) : null}
        </div>
        <div className="stats-badges">
          {STREAK_MILESTONES.map((value) => {
            const unlocked = summary.longestStreak >= value
            return (
              <div key={value} className={`stats-badge${unlocked ? ' is-unlocked' : ''}`}>
                <span className="stats-badge-icon"><Icon name={unlocked ? 'check' : 'minus'} size={20} /></span>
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
            <Button type="button" className="ghost-button small" onClick={onOpenWeeklyReview}>
              {t('去工作台做本周复盘')}
            </Button>
          ) : null}
          {onOpenWeeklyReviews ? (
            <Button type="button" className="ghost-button small" onClick={onOpenWeeklyReviews}>
              {t('查看历次周复盘')}
            </Button>
          ) : null}
          {onSaveWeeklyReview ? (
            <Button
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
            </Button>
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
            <Button type="button" className="text-button" onClick={() => setOffset((value) => value - 1)}>
              ‹ {t('上个月')}
            </Button>
            <strong>{month.label}</strong>
            <Button
              type="button"
              className="text-button"
              onClick={() => setOffset((value) => Math.min(0, value + 1))}
              disabled={offset >= 0}
            >
              {t('下个月')} ›
            </Button>
          </div>
        </div>
        <div className="stats-month-days">
          {month.days.map((day) => (
            <div key={day.date} className="stats-month-day" data-tip={`${day.date} · ${duration(day.seconds)}`}>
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
            <Button type="button" className="text-button" onClick={() => setYearOffset((value) => value - 1)}>
              ‹ {t('上一年')}
            </Button>
            <strong>{year.year}</strong>
            <Button
              type="button"
              className="text-button"
              onClick={() => setYearOffset((value) => Math.min(0, value + 1))}
              disabled={yearOffset >= 0}
            >
              {t('下一年')} ›
            </Button>
          </div>
        </div>
        <div className="stats-year-months">
          {year.months.map((item) => (
            <div key={item.month} className="stats-year-month" data-tip={`${item.month} · ${duration(item.seconds)}`}>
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
              <Button type="button" className="text-button" onClick={onBack}>
                {t('去读书')}
              </Button>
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
            <Button type="button" className="text-button" onClick={ledger.refresh}>
              {t('重试')}
            </Button>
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
          <Checkbox className="year-report-ai-toggle" checked={withAiSummary} onChange={(next) => setWithAiSummary(next)} label={t('AI 一句话年度总结')} />
          <Button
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
          </Button>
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
          <Button type="button" className="text-button" onClick={refreshStats}>
            {t('重试')}
          </Button>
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
