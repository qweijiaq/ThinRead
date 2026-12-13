import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type { BookSummary, ChapterMeta, ReadingPlanRecord } from '../../shared/types.js'
import { t, getLocale, useLocale } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { getDailyGoal } from '../lib/preferences.js'
import {
  buildReadingPlan,
  readingPlanDateKey,
  readingPlanDoneDays,
  readingPlanMinutes,
} from '../lib/reading-plan.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { Checkbox } from './Checkbox.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Select } from './Select.js'
import { SkeletonBlock } from './Skeleton.js'

interface ReadingPlanDialogProps {
  book: BookSummary
  onOpenChapter(chapterId: string): void
  onClose(): void
}

const MINUTE_OPTIONS = [15, 20, 30, 45, 60, 90]

function formatChars(value: number): string {
  if (getLocale() === 'en') {
    return value >= 10000 ? `${(value / 1000).toFixed(1)}k chars` : `${value.toLocaleString()} chars`
  }
  if (value >= 10000) {
    const wan = value / 10000
    return `${wan >= 100 ? Math.round(wan) : wan.toFixed(1)}${t(' 万字')}`
  }
  return `${value.toLocaleString()}${t(' 字')}`
}

function planDayLabel(index: number, date: string): string {
  const day = getLocale() === 'en' ? `Day ${index + 1}` : `${t('第 ')}${index + 1}${t(' 天')}`
  return date === readingPlanDateKey() ? `${day} · ${t('今天')}` : `${day} · ${date.slice(5).replace('-', '/')}`
}

function planDayMeta(count: number, chars: number): string {
  const minutes = readingPlanMinutes(chars)
  if (getLocale() === 'en') return `${count} ${count === 1 ? 'chapter' : 'chapters'} · ${minutes} min`
  return `${count} ${t('节')} · ${t('约')} ${minutes} ${t('分钟')}`
}

function planSummary(chars: number, days: number, doneDays: number): string {
  if (getLocale() === 'en') {
    return `${formatChars(chars)} · about ${days} ${days === 1 ? 'day' : 'days'} · ${doneDays} done`
  }
  return `${t('共')} ${formatChars(chars)} · ${t('约')} ${days} ${t('天')} · ${t('已完成')} ${doneDays} ${t('天')}`
}

function planInput(plan: ReadingPlanRecord): ReadingPlanRecord {
  return {
    bookId: plan.bookId,
    startDate: plan.startDate,
    dailyMinutes: plan.dailyMinutes,
    days: plan.days,
    done: plan.done,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  }
}

export function ReadingPlanDialog({ book, onOpenChapter, onClose }: ReadingPlanDialogProps): JSX.Element {
  useLocale()
  const [chapters, setChapters] = useState<ChapterMeta[] | null>(null)
  const [plan, setPlan] = useState<ReadingPlanRecord | null>(null)
  const [dailyMinutes, setDailyMinutes] = useState(30)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // `error` 只表示「计划根本没加载出来」（整块替换成错误页）；写入失败用 `saveError`，
  // 不能把已经生成好的计划整块换掉（#130）。
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  // 写操作的序号：连续勾选会并发多个 IPC，响应顺序没有保证，只有最新一次才允许覆盖本地状态。
  const writeSeqRef = useRef(0)
  // 加载失败后要能重试：`error` 只在重新挂载时清空，用户此前没有任何恢复入口，
  // 一次偶发的读取失败就让「阅读计划」永久不可用（#133）。
  const [loadTick, setLoadTick] = useState(0)
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose, 'button')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setSaveError(null)
    void (async () => {
      try {
        const [opened, saved] = await Promise.all([
          bridge.openBook(book.id),
          bridge.getReadingPlan(book.id),
        ])
        if (cancelled) return
        setChapters(opened.chapters)
        const minutes = saved?.dailyMinutes ?? (getDailyGoal() || 30)
        setDailyMinutes(minutes)
        if (saved) {
          setPlan(saved)
          return
        }
        const days = buildReadingPlan(opened.chapters, readingPlanDateKey(), minutes)
        const draft: ReadingPlanRecord = {
          bookId: book.id,
          startDate: readingPlanDateKey(),
          dailyMinutes: minutes,
          days,
          done: [],
          createdAt: '',
          updatedAt: '',
        }
        // draft 只放内存：原来「点开阅读计划」就会为还没有计划的书写一条 `reading_plans`
        // 记录（`createdAt: ''` 的草稿也照样落库），用户取消/关闭都撤不回来。第一次真正
        // 操作（改时长 / 勾选章节）时才由 `persist` 落库，那时主进程会写入正确的时间戳（#130）。
        setPlan(draft)
      } catch (err) {
        if (!cancelled) setError(`${t('加载失败：')}${messageOf(err)}`)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [book.id, loadTick])

  const chapterMap = useMemo(() => new Map((chapters ?? []).map((chapter) => [chapter.id, chapter])), [chapters])
  const done = useMemo(() => new Set(plan?.done ?? []), [plan?.done])
  // 「总章节」的口径是「本书非隐藏且有字数」的章节（`buildReadingPlan` 也按这个集合排期）；
  // 「已完成」必须取同一集合的交集：`plan.done` 是历史累积的章节 id，隐藏章/零字章/已被删除的章
  // 都可能留在里面，直接用 `done.size` 会出现「已完成 12 / 总章节 10」，`Math.min(100, …)` 只是
  // 把偏差盖住（见 #60）。
  const planChapterIds = useMemo(
    () =>
      (chapters ?? [])
        .filter((chapter) => !chapter.hidden && chapter.chars > 0)
        .map((chapter) => chapter.id),
    [chapters],
  )
  const totalChapters = planChapterIds.length
  const totalChars = plan?.days.reduce((sum, day) => sum + day.chars, 0) ?? 0
  const totalMinutes = readingPlanMinutes(totalChars)
  const doneChapters = useMemo(
    () => planChapterIds.reduce((sum, id) => (done.has(id) ? sum + 1 : sum), 0),
    [planChapterIds, done],
  )
  const doneDays = plan ? readingPlanDoneDays(plan.days, plan.done) : 0
  const progress = totalChapters > 0 ? Math.round((doneChapters / totalChapters) * 100) : 0
  const minuteOptions = [...new Set([...MINUTE_OPTIONS, dailyMinutes])]
    .sort((a, b) => a - b)
    .map((minutes) => ({ value: String(minutes), label: `${minutes} ${t('分钟')}` }))

  async function persist(next: ReadingPlanRecord): Promise<boolean> {
    const seq = ++writeSeqRef.current
    setSaving(true)
    setSaveError(null)
    try {
      const stored = await bridge.saveReadingPlan(planInput(next))
      // 旧请求晚到：主进程返回的是那一轮的整份快照，回填会把用户后来的勾选吞掉。
      if (seq === writeSeqRef.current) setPlan(stored)
      return true
    } catch (err) {
      // 写入失败只提示，不把已经算好的计划整块替成错误页。
      if (seq === writeSeqRef.current) setSaveError(`${t('保存失败：')}${messageOf(err)}`)
      return false
    } finally {
      if (seq === writeSeqRef.current) setSaving(false)
    }
  }

  function changeMinutes(value: string): void {
    const minutes = Number(value)
    if (!chapters || !plan || !Number.isFinite(minutes) || minutes <= 0 || minutes === dailyMinutes) return
    // 先算计划、校验通过后才改 UI 状态：原来先 `setDailyMinutes(minutes)` 再因 `days.length === 0`
    // 提前 return，下拉框停在新分钟数、`plan.dailyMinutes` 与库里都是旧值，「计划天数/预计用时」
    // 也不会变，用户以为改了其实没改（#131）。
    const days = buildReadingPlan(chapters, readingPlanDateKey(), minutes)
    if (days.length === 0) return
    const previousMinutes = dailyMinutes
    const kept = new Set(days.flatMap((day) => day.chapterIds))
    setDailyMinutes(minutes)
    void persist({
      ...plan,
      startDate: readingPlanDateKey(),
      dailyMinutes: minutes,
      days,
      // `days` 只收「未隐藏且字数 > 0」的章节，隐藏章/零字章不在这里。但它们此前可能已被标记为
      // 已读，只要还属于本书就不能被过滤掉——主进程只做「已知章节」过滤，不会把已读记录补回来，
      // 改一次时长就永久删掉阅读进度（#132）。
      done: plan.done.filter((id) => kept.has(id) || chapterMap.has(id)),
    }).then((ok) => {
      // 写入失败就把下拉框退回旧值，避免「界面已改、库里没改」。
      if (!ok) setDailyMinutes(previousMinutes)
    })
  }

  function toggleChapter(chapterId: string): void {
    if (!plan) return
    const wasDone = done.has(chapterId)
    const nextDone = wasDone
      ? plan.done.filter((id) => id !== chapterId)
      : [...plan.done, chapterId]
    setPlan({ ...plan, done: nextDone })
    void persist({ ...plan, done: nextDone }).then((ok) => {
      if (ok) return
      // 只撤销这一次勾选：整体回滚成 previous 会连带丢掉期间产生的其它修改。
      setPlan((current) => {
        if (!current) return current
        const rest = current.done.filter((id) => id !== chapterId)
        return { ...current, done: wasDone ? [...rest, chapterId] : rest }
      })
    })
  }

  async function clearPlan(): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('清除阅读计划'),
      message: `${t('清除')}《${book.title}》${t('的阅读计划？已读标记也会一起清除。')}`,
      confirmLabel: t('清除'),
      danger: true,
    })
    if (!confirmed) return
    try {
      await bridge.deleteReadingPlan(book.id)
      onClose()
    } catch (err) {
      // 清除失败同样不该把计划整块换成错误页。
      setSaveError(`${t('保存失败：')}${messageOf(err)}`)
    }
  }

  const overlayClose = useOverlayClose(onClose)
  return (
    <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="modal reading-plan-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('阅读计划')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('阅读计划')}</h2>
            <p className="muted">{book.title}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        {loading ? (
          <div className="dialog-skeleton" role="status" aria-busy="true">
            <span className="sr-only">{t('正在生成计划…')}</span>
            <div className="dialog-skeleton-row" aria-hidden="true">
              {Array.from({ length: 4 }).map((_, index) => (
                <SkeletonBlock key={index} className="sk-plan-stat" />
              ))}
            </div>
            {Array.from({ length: 3 }).map((_, index) => (
              <SkeletonBlock key={index} className="sk-plan-day" />
            ))}
          </div>
        ) : error ? (
          <div className="inline-error" role="alert">
            <span>{error}</span>
            <Button type="button" className="text-button" onClick={() => setLoadTick((tick) => tick + 1)}>
              {t('重试')}
            </Button>
          </div>
        ) : !plan || plan.days.length === 0 ? (
          <p className="content-empty">{t('这本书还没有可排入计划的章节。')}</p>
        ) : (
          <>
            <div className="reading-plan-summary">
              <div className="stats-cards">
                <div className="stats-card">
                  <span>{t('计划天数')}</span>
                  <strong>{plan.days.length}</strong>
                </div>
                <div className="stats-card">
                  <span>{t('总章节')}</span>
                  <strong>{totalChapters}</strong>
                </div>
                <div className="stats-card">
                  <span>{t('已完成')}</span>
                  <strong>{doneChapters}</strong>
                </div>
                <div className="stats-card">
                  <span>{t('预计用时')}</span>
                  <strong>{totalMinutes} {t('分钟')}</strong>
                </div>
              </div>
              <div className="reading-plan-controls">
                <label>
                  <span>{t('每天阅读')}</span>
                  <Select
                    value={String(dailyMinutes)}
                    onChange={changeMinutes}
                    ariaLabel={t('每天阅读分钟')}
                    options={minuteOptions}
                    // 写入进行中再改时长会和 `toggleChapter` 的写并发，谁后返回谁覆盖整份计划（#131）。
                    disabled={saving}
                  />
                </label>
                <span className="muted">{planSummary(totalChars, plan.days.length, doneDays)}</span>
              </div>
              <div
                className="progress-track"
                role="progressbar"
                aria-label={`${book.title} ${t('的阅读计划进度')}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
              >
                <div className="progress-fill" style={{ width: `${progress}%` }} />
              </div>
            </div>

            {saveError ? <div className="inline-error" role="alert">{saveError}</div> : null}

            <div className="reading-plan-days">
              {plan.days.map((day, index) => {
                const dayDone = day.chapterIds.length > 0 && day.chapterIds.every((id) => done.has(id))
                return (
                  <section key={`${day.date}-${index}`} className={`reading-plan-day${dayDone ? ' is-done' : ''}`}>
                    <div className="reading-plan-day-head">
                      <strong>{planDayLabel(index, day.date)}</strong>
                      <span>{planDayMeta(day.chapterIds.length, day.chars)}</span>
                    </div>
                    <ul>
                      {day.chapterIds.map((chapterId) => {
                        const chapter = chapterMap.get(chapterId)
                        if (!chapter) return null
                        return (
                          <li key={chapterId} className={done.has(chapterId) ? 'is-done' : ''}>
                            <Checkbox
                              checked={done.has(chapterId)}
                              onChange={() => toggleChapter(chapterId)}
                              ariaLabel={`${chapter.title} ${t('已读')}`}
                            />
                            <Button type="button" className="text-button" onClick={() => onOpenChapter(chapterId)}>
                              {chapter.title}
                            </Button>
                            <span className="muted">{formatChars(chapter.chars)}</span>
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )
              })}
            </div>
          </>
        )}

        <div className="modal-footer">
          <span className="modal-meta">{saving ? t('保存中…') : t('勾选章节即可记录进度')}</span>
          <div className="modal-footer-actions">
            <Button type="button" className="text-button danger" onClick={() => void clearPlan()} disabled={!plan || saving}>
              {t('清除计划')}
            </Button>
            <Button type="button" className="ghost-button" onClick={onClose}>
              {t('关闭')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
