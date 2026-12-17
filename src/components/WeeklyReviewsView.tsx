import { Button } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type { WeeklyReviewRecord } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { t, useLocale } from '../lib/i18n.js'
import { Select } from './Select.js'
import { Markdown } from './Markdown.js'

/** 「已复制」这个瞬时态保留的毫秒数。 */
const COPIED_MS = 1600

interface WeeklyReviewsViewProps {
  onBack(): void
}

/**
 * 一条周复盘归属的年份，全页面唯一判据：优先 ISO 周标签（`week`）的前 4 位，`week` 为空才回退 `updatedAt`。
 * `isoWeekLabel()` 是按 ISO 周编号归属的跨年标签（2023-12-31 保存的记录 `week === '2024-W01'`），
 * 所以 `week` 与 `updatedAt` 会落在不同年份；原来「年份下拉」只认 `week`、「筛选」却是
 * `week.startsWith(y) || updatedAt.startsWith(y)` 的 OR 语义，跨年那一周会同时出现在两个年份下，
 * 头部计数、列表内容和下拉选项三处自相矛盾。放模块作用域，避免每次渲染重建。
 */
function reviewYear(item: WeeklyReviewRecord): string {
  return item.week.slice(0, 4) || item.updatedAt.slice(0, 4)
}

/** 渲染每周回顾视图组件。 */
export function WeeklyReviewsView({ onBack }: WeeklyReviewsViewProps): JSX.Element {
  useLocale()
  const [items, setItems] = useState<WeeklyReviewRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [yearFilter, setYearFilter] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  /** 复制失败的提示：和列表加载失败分开，不能复用 `error`（那会把整页切成「加载失败 + 重新加载」）。 */
  const [copyError, setCopyError] = useState<string | null>(null)
  /** 「已复制」的计时器句柄：连续复制不同条目时先清掉上一个，卸载时也清掉。 */
  const copiedTimerRef = useRef<number | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void bridge
      .listWeeklyReviews()
      .then((list) => {
        if (!cancelled) setItems(list.slice(0, 200))
      })
      .catch((err: unknown) => {
        // 不能让失败退化成「还没有周复盘」：用户会以为数据丢了，再去统计页保存一份把旧复盘覆盖掉。
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [reloadTick])

  const years = useMemo(() => [...new Set(items.map(reviewYear))].sort().reverse(), [items])
  const filtered = useMemo(
    () => items.filter((item) => !yearFilter || reviewYear(item) === yearFilter),
    [items, yearFilter],
  )
  const heading = `${t('历次周复盘')} · ${filtered.length}`

  // 句柄存在 ref 里、卸载时清掉：原来是裸 `setTimeout`，组件卸载后仍会 setState，
  // 连续复制两条时前一次的计时器还会提前清掉后一条的「已复制」。
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    },
    [],
  )

  /** 复制评审。 */
  async function copyReview(item: WeeklyReviewRecord): Promise<void> {
    // 调用方是 `void copyReview(item)`：不接住 rejection 就是未处理的 Promise rejection，
    // 用户点了复制既没有「已复制」也没有任何提示（Storybook/测试里 `window.api` 缺失时同样如此）。
    try {
      await bridge.copyText(`${item.title}\n\n${item.content}`)
    } catch (err) {
      setCopyError(`${t('复制失败：')}${messageOf(err)}`)
      setCopiedId(null)
      return
    }
    setCopyError(null)
    setCopiedId(item.id)
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      setCopiedId(null)
    }, COPIED_MS)
  }

  return (
    <main className="weekly-view">
      <div className="stats-view-head">
        <Button type="button" className="text-button muted" onClick={onBack}>
          ← {t('返回')}
        </Button>
        <h1>{t('历次周复盘')}</h1>
        <p>{heading}</p>
      </div>

      {loading ? <p className="field-hint">{t('正在加载…')}</p> : null}
      {!loading && error ? (
        <div className="inline-error" role="alert">
          <p>{`${t('加载周复盘失败')}：${error}`}</p>
          <Button type="button" className="text-button" onClick={() => setReloadTick((value) => value + 1)}>
            {t('重新加载')}
          </Button>
        </div>
      ) : null}
      {!loading && !error && items.length === 0 ? (
        <p className="field-hint">{t('还没有周复盘。去统计页保存一份本周复盘吧。')}</p>
      ) : null}
      {copyError ? (
        <div className="inline-error" role="alert">
          {copyError}
        </div>
      ) : null}

      <div className="weekly-filters">
        <Select
          value={yearFilter}
          onChange={setYearFilter}
          ariaLabel={t('按年份筛选')}
          options={[{ value: '', label: t('全部年份') }, ...years.map((year) => ({ value: year, label: year }))]}
        />
      </div>

      <div className="weekly-list">
        {filtered.map((item) => {
          const expanded = expandedId === item.id
          return (
            <div key={item.id} className={`weekly-item${expanded ? ' is-open' : ''}`}>
              <Button
                type="button"
                className="weekly-item-head"
                aria-expanded={expanded}
                onClick={() => setExpandedId(expanded ? null : item.id)}
              >
                <span className="weekly-item-book">{item.week}</span>
                <strong>{item.title}</strong>
                <span className="weekly-item-snippet">{item.content.replace(/[#*\n]/g, ' ').slice(0, 100)}</span>
                <span className="weekly-item-time">{item.updatedAt.slice(0, 10)}</span>
              </Button>
              {expanded ? (
                <div className="weekly-item-body">
                  <div className="weekly-item-actions">
                    <Button type="button" className="text-button" onClick={() => void copyReview(item)}>
                      {copiedId === item.id ? t('已复制') : t('复制全文')}
                    </Button>
                  </div>
                  <Markdown text={item.content} />
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </main>
  )
}
