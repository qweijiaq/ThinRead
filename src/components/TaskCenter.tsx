import { bridge } from '../lib/bridge.js'
import { useEffect, useState, type JSX } from 'react'

import type { AiUsageSummary, BookComposeOptions, FormatChapterOptions } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { t, useLocale } from '../lib/i18n.js'

export interface TaskFailure {
  chapterId: string
  title: string
  message: string
}

export interface TaskRetry {
  kind: 'notes' | 'format' | 'compose' | 'translate'
  bookId: string
  chapterIds: string[]
  /** 单章任务重试时使用；整本任务为空。 */
  chapterId?: string
  /** 成稿任务继续时使用。 */
  composeOptions?: BookComposeOptions
  /** 单章排版继续时使用。 */
  formatOptions?: FormatChapterOptions
}

export interface BackgroundTask {
  id: string
  kind: 'notes' | 'format' | 'compose' | 'translate' | 'import' | 'podcast'
  title: string
  detail: string
  done: number
  total: number
  status: 'running' | 'paused' | 'done' | 'error' | 'cancelled'
  bookId?: string
  chapterId?: string
  failures?: TaskFailure[]
  retry?: TaskRetry
}

interface TaskCenterProps {
  tasks: BackgroundTask[]
  onCancel(task: BackgroundTask): void
  onRetry(task: BackgroundTask): void
  onDismiss(id: string): void
  onOpenStats?(): void
}

/** `getAiUsage(days)` 的「今日」窗口：1 天。 */
const USAGE_WINDOW_DAYS = 1

/**
 * 用量数字来自主进程 IPC，历史记录/旧版本可能缺字段：`toFixed`/`toLocaleString` 遇到
 * `undefined` 会抛错，把整个面板（连同正在跑的任务进度）炸掉，所以入口统一做有限数兜底。
 */
function toFinite(value: number): number {
  return Number.isFinite(value) ? value : 0
}

function formatTokens(value: number): string {
  const tokens = toFinite(value)
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`
  return String(tokens)
}

function formatCost(value: number): string {
  return `¥${toFinite(value).toFixed(2)}`
}

/**
 * 只存中文原文（i18n key），**不要**在模块作用域调 `t()`：`t()` 读的是模块级 locale，
 * import 那一刻求值会把当时的语言永久固化，运行期切语言后 `useLocale()` 只重渲染、不会重算常量，
 * 渲染处的 `t(STATUS_LABEL[...])` 也会退化成「翻译已翻译的字符串」。
 */
const STATUS_LABEL: Record<BackgroundTask['status'], string> = {
  running: '进行中',
  paused: '已暂停',
  done: '已完成',
  error: '有失败',
  cancelled: '已取消',
}

/** 未知状态（旧版本存档/手工改过的 localStorage）的兜底文案。 */
const STATUS_FALLBACK = '已结束'

/**
 * 「任务是否已结束」的唯一判据（#245）。
 *
 * 上方的角标计数用白名单（`done | error | cancelled`），而「清除已结束」按钮原来用黑名单
 * （`status !== 'running' && status !== 'paused'`）挑任务——两者只是**碰巧**等价：`BackgroundTask['status']`
 * 一旦多出一个未结束状态（例如 `pending`），按钮就会把仍在跑的任务一并 dismiss，
 * 还会连带触发父组件的 `bridge.dismissAiJob`（丢任务存档）。
 * 写成穷举的 `Record` 后，新增状态必须在这里显式表态，漏写直接编译报错。
 */
const STATUS_FINISHED: Record<BackgroundTask['status'], boolean> = {
  running: false,
  paused: false,
  done: true,
  error: true,
  cancelled: true,
}

function isFinished(status: BackgroundTask['status']): boolean {
  return STATUS_FINISHED[status] ?? false
}

/** 进度条的最小可见宽度（%）：1/300 这种极低进度也要能看出「在跑」。 */
const MIN_PROGRESS_PERCENT = 4

/**
 * 进度百分比限幅（#75）。
 *
 * `percent` 是 `done / total` 算出来的，上游统计异常时（重试把总数改小、`done` 被累加过头、
 * 旧存档里字段为 NaN）会得到 >100 的值，`width: 130%` 会直接突破 `.progress-track` 造成溢出。
 */
function clampProgressPercent(percent: number): number {
  if (!Number.isFinite(percent)) return MIN_PROGRESS_PERCENT
  return Math.min(100, Math.max(MIN_PROGRESS_PERCENT, percent))
}

export function TaskCenter({ tasks, onCancel, onRetry, onDismiss, onOpenStats }: TaskCenterProps): JSX.Element | null {
  useLocale()
  const [open, setOpen] = useState(false)
  const [usage, setUsage] = useState<AiUsageSummary | null>(null)
  const [usageError, setUsageError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      // 面板关掉就把用量清掉：原来 re-open 会先闪一下上次的旧数字再被覆盖。
      setUsage(null)
      setUsageError(null)
      return
    }
    let cancelled = false
    setUsageError(null)
    void bridge
      .getAiUsage(USAGE_WINDOW_DAYS)
      .then((next) => {
        if (!cancelled) setUsage(next)
      })
      .catch((error: unknown) => {
        // 静默吞掉会让人分不清「今天没有用量」和「读取失败」，这里明确报出来。
        if (cancelled) return
        setUsage(null)
        setUsageError(`${t('读取今日用量失败：')}${messageOf(error)}`)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  if (tasks.length === 0) return null
  const runningTasks = tasks.filter((task) => task.status === 'running')
  const finishedTasks = tasks.filter((task) => isFinished(task.status))
  const running = runningTasks.length
  const finished = finishedTasks.length

  /**
   * 整本书播客任务是主进程队列（`podcast:book-cancel`），任务中心自己就能取消，
   * 不经过宿主的 `onCancel`（宿主按 kind 分发的取消逻辑没有这个新类型）。
   */
  function cancelTask(task: BackgroundTask): void {
    if (task.kind === 'podcast') {
      void bridge.cancelBookPodcast(task.id).catch(() => undefined)
      return
    }
    onCancel(task)
  }

  /** 「清除已结束」：角标计数与真正被清掉的任务必须是同一个列表，否则会多清。 */
  function dismissFinished(): void {
    finishedTasks.forEach((task) => onDismiss(task.id))
  }

  return (
    <div className={`task-center${open ? ' is-open' : ''}`} aria-live="polite">
      <button
        type="button"
        className="task-center-toggle"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className={`task-dot${running > 0 ? ' is-running' : ''}`} />
        {t('任务')}
        {running > 0 ? ` · ${running} ${t('进行中')}` : finished > 0 ? ` · ${finished} ${t('已结束')}` : ''}
      </button>
      {open ? (
        <div className="task-center-panel fade-up">
          <div className="task-center-head">
            <strong>{t('后台任务')}</strong>
            {finished > 0 ? (
              <button
                type="button"
                className="text-button muted"
                onClick={dismissFinished}
              >
                {t('清除已结束')}
              </button>
            ) : null}
          </div>
          {usage ? (
            <div className="task-usage">
              <div>
                <span>{t('今日 AI 用量')}</span>
                <strong>
                  {formatTokens(usage.totalTokens)} tokens ·{' '}
                  {/* 没配价格的调用估出 ¥0；这里显示「未知计价」而不是让用户误以为免费。 */}
                  {usage.totalUnpricedCalls > 0 && usage.totalCost <= 0 ? t('未知计价') : formatCost(usage.totalCost)}
                </strong>
              </div>
              {onOpenStats ? (
                <button type="button" className="text-button" onClick={onOpenStats}>
                  {t('查看统计')}
                </button>
              ) : null}
            </div>
          ) : null}
          {usageError ? (
            <p className="field-hint" role="alert">
              {usageError}
            </p>
          ) : null}
          {tasks.map((task) => {
            const percent = task.total > 0 ? Math.round((task.done / task.total) * 100) : 0
            return (
              <div key={task.id} className={`task-row status-${task.status}`}>
                <div className="task-row-head">
                  <span>{task.title}</span>
                  <em>{t(STATUS_LABEL[task.status] ?? STATUS_FALLBACK)}</em>
                </div>
                {task.detail ? <p>{task.detail}</p> : null}
                {task.failures && task.failures.length > 0 ? (
                  <ul className="task-failures">
                    {/* key 用「章节 + 下标」（#74）：`failures` 是按章节累积的，重试后同一章节
                        再次失败会被追加入列表，单用 `chapterId` 会产生重复 key，React 复用错行、
                        移除时留下渲染残留。 */}
                    {task.failures.map((failure, index) => (
                      <li key={`${failure.chapterId}-${index}`}>
                        <strong>{failure.title}</strong>
                        <span>{failure.message}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {task.status === 'running' && task.total > 0 ? (
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${clampProgressPercent(percent)}%` }} />
                  </div>
                ) : null}
                <div className="task-row-actions">
                  {task.total > 0 ? (
                    <span>
                      {task.done}/{task.total}
                    </span>
                  ) : <span />}
                  {task.status === 'running' ? (
                    <button type="button" className="text-button muted" onClick={() => cancelTask(task)}>
                      {task.kind === 'import' || task.kind === 'compose' || task.kind === 'podcast' || task.chapterId ? t('取消') : t('暂停')}
                    </button>
                  ) : (
                    <span className="task-row-buttons">
                      {/* retry 来自 localStorage 里 `JSON.parse` 出来的对象（useTasks 只做了 `item is
                          BackgroundTask` 断言，没校验嵌套字段），旧记录可能是 retry 在、chapterIds 不在：
                          直接 `.length` 会抛错把整个面板炸掉，所以先判数组。 */}
                      {task.retry &&
                      (task.retry.kind === 'compose' ||
                        (Array.isArray(task.retry.chapterIds) && task.retry.chapterIds.length > 0)) &&
                      (task.status === 'error' || task.status === 'paused') ? (
                        <button type="button" className="text-button" onClick={() => onRetry(task)}>
                          {task.status === 'paused'
                            ? t('继续')
                            : task.retry.kind === 'compose'
                              ? t('重新成稿')
                              : t('重试失败章节')}
                        </button>
                      ) : null}
                      <button type="button" className="text-button muted" onClick={() => onDismiss(task.id)}>
                        {t('移除')}
                      </button>
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
