import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import { TASK_STATUSES as TASK_STATUS_VALUES } from '../../shared/types.js'
import type { AiJobSnapshot, BackgroundTaskRecord, BookComposeOptions, FormatChapterOptions } from '../../shared/types.js'
import { t } from '../lib/i18n.js'
import { optionalCount } from '../lib/counts.js'
import { requestOpenTaskCenter } from '../lib/app-events.js'
import { reportRendererError } from '../lib/report-error.js'
import { shouldRestoreTask } from '../lib/task-status.js'
import type { BackgroundTask, TaskFailure, TaskRetry } from '../components/TaskCenter.js'

import type { ToastState } from './useToast.js'

const TASKS_KEY = 'reading-notes-background-tasks'
/** 任务中心最多同时展示几条任务（`slice(0, TASK_LIMIT)` 与落盘共用同一个口径）。 */
const TASK_LIMIT = 6
/** 失败摘要里最多列出几个章节名，其余用「等」收尾。 */
const FAILURE_SUMMARY_LIMIT = 3
/** 任务列表写 localStorage 的防抖时长。 */
const PERSIST_DEBOUNCE_MS = 300

/** 汇总失败任务标题并生成简短的失败说明。 */
function failureSummary(failures: TaskFailure[]): string {
  const titles = failures.slice(0, FAILURE_SUMMARY_LIMIT).map((failure) => `「${failure.title}」`)
  return `${t('失败')} ${failures.length} ${t('节：')}${titles.join('、')}${failures.length > titles.length ? ` ${t('等')}` : ''}`
}

/**
 * 单章任务标题前缀与整本任务标题的唯一来源。
 *
 * 存的是中文原文（i18n key），**不要**在模块作用域调 `t()`：`t()` 读的是模块级 locale，
 * import 那一刻求值会把当时的语言永久固化。`compose` 只有单章形态（成稿标题直接拼书名）。
 */
const SINGLE_CHAPTER_PREFIX: Record<BackgroundTaskRecord['kind'], string> = {
  notes: '读薄',
  format: '排版',
  compose: '成稿',
  translate: '翻译',
}

/**
 * 整本任务的标题。
 *
 * `translate` 必须是「整本翻译」：`onBookTranslationProgress` 用的是这个文案，同一个任务 id
 * （`translate:${bookId}`）如果在两条路径下标题不同，一次 `refreshDurableTasks()` 之后
 * 标题就会突变。
 */
const BULK_TITLE: Record<BackgroundTaskRecord['kind'], string> = {
  notes: '整本生成',
  format: '整本 AI 排版',
  compose: '成稿',
  translate: '整本翻译',
}

/** 成稿语气：白名单集中一处，`normalizeComposeOptions` 与 `composeOptionsOf` 共用。 */
function normalizeVoice(value: unknown): BookComposeOptions['voice'] {
  if (value === 'sharp') return 'sharp'
  if (value === 'personal') return 'personal'
  return 'calm'
}

/** 成稿篇幅：只认 `'full'`，其余（含脏值）按紧凑处理。 */
function normalizeLength(value: unknown): BookComposeOptions['length'] {
  return value === 'full' ? 'full' : 'tight'
}

/**
 * 后台任务收尾时的三种结局。整本生成 / 翻译 / 排版三个 done 监听器共用，
 * 用来替代原来那三层嵌套三元（`cancelled ? … : failed ? … : …`）。
 */
type BulkOutcome = 'cancelled' | 'failed' | 'done'

/** 根据取消与失败情况判断批量任务结果。 */
function bulkOutcome(cancelled: boolean, failedCount: number, error?: string | null): BulkOutcome {
  if (cancelled) return 'cancelled'
  if (failedCount > 0 || error) return 'failed'
  return 'done'
}

/** 将批量任务结果映射为界面状态。 */
function bulkStatusOf(outcome: BulkOutcome): BackgroundTask['status'] {
  switch (outcome) {
    case 'cancelled':
      return 'cancelled'
    case 'failed':
      return 'error'
    case 'done':
      return 'done'
  }
}

/**
 * 桌面通知正文。
 * `hasFatalError` 指整本级别的致命错误（目前只有整本翻译有），与「某些章节失败」分开表述：
 * 原来整本翻译在 `failed.length > 0` 时任务状态已经是 error，桌面通知却说「已完成」。
 */
function bulkNotifyBody(outcome: BulkOutcome, hasFatalError: boolean): string {
  switch (outcome) {
    case 'cancelled':
      return t('已取消')
    case 'failed':
      return hasFatalError ? t('失败') : t('有章节失败')
    case 'done':
      return t('已完成')
  }
}

/**
 * 整本任务完成时的任务中心补丁。三个 done 监听器原来各自拼一遍
 * 「状态三元 + done 求和 + 跳过 N 节 + failures/retry」，改文案要改三处。
 *
 * `verb` 是成功分支的动作名（`新生成` / `完成`），传中文 key 而不是译文，
 * 由 `t()` 在渲染时求值。
 */
function bulkDonePatch(spec: {
  prefix: 'notes' | 'translate' | 'format'
  kind: TaskRetry['kind']
  bookId: string
  outcome: BulkOutcome
  /** 本次成功的章节数（不同事件字段名不同：generated / translated / formatted）。 */
  completed: number
  skipped: number
  failed: TaskFailure[]
  /** 致命错误文案（整本翻译才有）；非空时 detail 直接用它。 */
  error?: string | null
  verb: string
}): { id: string; update: Partial<BackgroundTask> } {
  const failureCount = spec.failed.length
  const skippedPart = spec.skipped > 0 ? ` · ${t('跳过')} ${spec.skipped} ${t('节')}` : ''
  const failedPart = failureCount > 0 ? ` · ${failureSummary(spec.failed)}` : ''
  let detail: string
  if (spec.outcome === 'cancelled') detail = t('已取消')
  else if (spec.error) detail = spec.error
  else detail = `${t(spec.verb)} ${spec.completed} ${t('节')}${skippedPart}${failedPart}`
  return {
    id: `${spec.prefix}:${spec.bookId}`,
    update: {
      status: bulkStatusOf(spec.outcome),
      done: spec.completed + spec.skipped + failureCount,
      detail,
      failures: spec.failed,
      retry:
        failureCount > 0
          ? { kind: spec.kind, bookId: spec.bookId, chapterIds: spec.failed.map((failure) => failure.chapterId) }
          : undefined,
    },
  }
}

/** 整本任务进行中的详情行：`第三章 · 正在生成第 2/5 张卡片`。 */
function bulkProgressDetail(title: string | undefined, message: string | undefined): string {
  if (!title) return t('正在准备')
  return message ? `${title} · ${message}` : title
}

/** 任务中心里的整本任务：进度事件与恢复路径共用同一个形状。 */
function bulkRunningTask(spec: {
  id: string
  kind: BackgroundTask['kind']
  title: string
  detail: string
  done: number
  total: number
}): BackgroundTask {
  return {
    id: spec.id,
    kind: spec.kind,
    title: spec.title,
    detail: spec.detail,
    done: spec.done,
    total: spec.total,
    status: 'running',
  }
}

const TASK_KINDS = new Set<BackgroundTask['kind']>(['notes', 'format', 'compose', 'translate', 'import', 'podcast'])
const RETRY_KINDS = new Set<TaskRetry['kind']>(['notes', 'format', 'compose', 'translate'])
/**
 * 状态白名单读 shared 的 `TASK_STATUSES`（数组即唯一来源），不再手抄一遍五个字面量。
 * 泛型仍写成 `BackgroundTask['status']`：任务中心那份联合类型一旦和 shared 分叉，
 * 这一行会直接编译报错，而不是让 localStorage 里的新状态被静默丢掉。
 */
const TASK_STATUSES = new Set<BackgroundTask['status']>(TASK_STATUS_VALUES)

/** 规范化失败。 */
function normalizeFailure(value: unknown): TaskFailure | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.chapterId !== 'string' || typeof raw.title !== 'string' || typeof raw.message !== 'string') {
    return null
  }
  return { chapterId: raw.chapterId, title: raw.title, message: raw.message }
}

/** 规范化成书选项。 */
function normalizeComposeOptions(value: unknown): BookComposeOptions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as { length?: unknown; voice?: unknown }
  return { length: normalizeLength(raw.length), voice: normalizeVoice(raw.voice) }
}

/** 规范化格式选项。 */
function normalizeFormatOptions(value: unknown): FormatChapterOptions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return { skipReferences: (value as { skipReferences?: unknown }).skipReferences === true }
}

/** 规范化重试。 */
function normalizeRetry(value: unknown): TaskRetry | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.kind !== 'string' || !RETRY_KINDS.has(raw.kind as TaskRetry['kind'])) return undefined
  if (typeof raw.bookId !== 'string' || !raw.bookId) return undefined
  const retry: TaskRetry = {
    kind: raw.kind as TaskRetry['kind'],
    bookId: raw.bookId,
    chapterIds: Array.isArray(raw.chapterIds)
      ? raw.chapterIds.filter((id): id is string => typeof id === 'string')
      : [],
  }
  if (typeof raw.chapterId === 'string') retry.chapterId = raw.chapterId
  if (retry.kind === 'compose') {
    const options = normalizeComposeOptions(raw.composeOptions)
    if (options) retry.composeOptions = options
  }
  if (retry.kind === 'format') {
    const options = normalizeFormatOptions(raw.formatOptions)
    if (options) retry.formatOptions = options
  }
  return retry
}

/**
 * localStorage 里的任务来自上一次会话，可能是旧版本结构或被手工篡改。
 * 这里逐字段校验并重建：数组、`{}`、缺 `title` 的对象都不再被当成 BackgroundTask
 * 丢给任务中心渲染，非法 `retry` 也不会带着坏参数去调 IPC。
 */
function normalizeTask(value: unknown): BackgroundTask | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.kind !== 'string' || !TASK_KINDS.has(raw.kind as BackgroundTask['kind'])) return null
  if (typeof raw.status !== 'string' || !TASK_STATUSES.has(raw.status as BackgroundTask['status'])) return null
  if (typeof raw.title !== 'string' || typeof raw.detail !== 'string') return null
  const done = optionalCount(raw.done)
  const total = optionalCount(raw.total)
  if (done === null || total === null) return null
  const task: BackgroundTask = {
    id: raw.id,
    kind: raw.kind as BackgroundTask['kind'],
    title: raw.title,
    detail: raw.detail,
    done,
    total,
    status: raw.status as BackgroundTask['status'],
  }
  if (typeof raw.bookId === 'string') task.bookId = raw.bookId
  if (typeof raw.chapterId === 'string') task.chapterId = raw.chapterId
  if (Array.isArray(raw.failures)) {
    const failures = raw.failures
      .map(normalizeFailure)
      .filter((failure): failure is TaskFailure => failure !== null)
    if (failures.length > 0) task.failures = failures
  }
  const retry = normalizeRetry(raw.retry)
  if (retry) task.retry = retry
  return task
}

/** 加载后台任务。 */
function loadBackgroundTasks(): BackgroundTask[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(TASKS_KEY) ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(normalizeTask)
      .filter((task): task is BackgroundTask => task !== null)
      .filter((task) => shouldRestoreTask(task.status))
      .slice(0, TASK_LIMIT)
  } catch {
    return []
  }
}

/** 从后台任务元数据中解析成书选项。 */
function composeOptionsOf(record: BackgroundTaskRecord): BookComposeOptions | undefined {
  const raw = record.meta?.composeOptions
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const value = raw as { length?: unknown; voice?: unknown }
  return { length: normalizeLength(value.length), voice: normalizeVoice(value.voice) }
}

/** 格式化选项的。 */
function formatOptionsOf(record: BackgroundTaskRecord): FormatChapterOptions | undefined {
  const raw = record.meta?.formatOptions
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  return { skipReferences: (raw as { skipReferences?: unknown }).skipReferences === true }
}

/** 单章 AI 任务在 background_tasks 里以 `ai-<kind>:<chapterId>` 落盘，且只有一个 target。 */
function singleChapterTarget(record: BackgroundTaskRecord): BackgroundTaskRecord['targets'][number] | undefined {
  const isSingleChapterJob =
    record.id.startsWith('ai-notes:') ||
    record.id.startsWith('ai-format:') ||
    record.id.startsWith('ai-translate:')
  return isSingleChapterJob && record.targets.length === 1 ? record.targets[0] : undefined
}

/** 恢复出来的任务标题：`读薄 · 第三章` / `整本生成` / `成稿 · 书名`。 */
function titleOf(record: BackgroundTaskRecord, chapterTarget: BackgroundTaskRecord['targets'][number] | undefined): string {
  // 成稿任务在 DB 里只有一个 target，且这个 target 是书本身，标题直接拼书名。
  if (record.kind === 'compose') return `${t(SINGLE_CHAPTER_PREFIX.compose)} · ${record.targets[0]?.title ?? ''}`
  if (chapterTarget) return `${t(SINGLE_CHAPTER_PREFIX[record.kind])} · ${chapterTarget.title}`
  return t(BULK_TITLE[record.kind])
}

/** 恢复出来的任务详情：暂停原因 / 失败章节数 / 完成进度。 */
function detailOf(
  record: BackgroundTaskRecord,
  chapterTarget: BackgroundTaskRecord['targets'][number] | undefined,
): string {
  const progress = `${record.done}/${record.total} ${t('节')}`
  if (record.status === 'paused') {
    if (record.kind === 'compose') return t('应用重启，任务已暂停；继续会重新生成成稿')
    return chapterTarget
      ? t('应用重启，任务已暂停；继续会重新处理这一章')
      : t('应用重启，任务已暂停；继续会跳过已完成章节')
  }
  if (record.status === 'error') return `${t('失败')} ${record.failures.length} ${t('节，可继续重试')}`
  if (record.status === 'done') return `${t('完成')} ${progress}`
  return `${t('已完成')} ${progress}`
}

/** 「继续」按钮要带的重试参数：暂停时重跑全部 target，失败时只重跑失败章节。 */
function retryOf(
  record: BackgroundTaskRecord,
  chapterTarget: BackgroundTaskRecord['targets'][number] | undefined,
): TaskRetry | undefined {
  if (record.kind === 'compose') {
    if (record.status !== 'paused' && record.status !== 'error') return undefined
    return { kind: 'compose', bookId: record.bookId, chapterIds: [], composeOptions: composeOptionsOf(record) }
  }
  const retryIds =
    record.status === 'paused'
      ? record.targets.map((target) => target.id)
      : record.failures.map((failure) => failure.chapterId)
  if (retryIds.length === 0) return undefined
  return {
    kind: record.kind,
    bookId: record.bookId,
    chapterIds: retryIds,
    ...(chapterTarget ? { chapterId: chapterTarget.id } : {}),
    ...(record.kind === 'format' && chapterTarget ? { formatOptions: formatOptionsOf(record) } : {}),
  }
}

/** 将后台任务记录转换为任务中心展示项。 */
function taskFromRecord(record: BackgroundTaskRecord): BackgroundTask {
  const chapterTarget = singleChapterTarget(record)
  return {
    id: record.id,
    kind: record.kind,
    title: titleOf(record, chapterTarget),
    detail: detailOf(record, chapterTarget),
    done: record.done,
    total: record.total,
    status: record.status,
    failures: record.failures,
    retry: retryOf(record, chapterTarget),
  }
}

/** 失败重试参数：成稿按整本重跑，其余按单章重跑（排版要带上排版选项）。 */
function retryFromAiJob(job: AiJobSnapshot): TaskRetry | undefined {
  if (job.status !== 'error' || !job.error) return undefined
  if (job.kind === 'compose') {
    return { kind: 'compose', bookId: job.bookId, chapterIds: [], composeOptions: job.composeOptions }
  }
  return {
    kind: job.kind,
    bookId: job.bookId,
    chapterIds: [job.chapterId],
    chapterId: job.chapterId,
    ...(job.kind === 'format' ? { formatOptions: job.formatOptions } : {}),
  }
}

/** 将 AI 作业快照转换为任务中心展示项。 */
function taskFromAiJob(job: AiJobSnapshot): BackgroundTask {
  // 单章 AI 任务的标题前缀与恢复路径共用 `SINGLE_CHAPTER_PREFIX`（两份手写映射很容易漂移）。
  const title = `${t(SINGLE_CHAPTER_PREFIX[job.kind])} · ${job.title}`
  const failed =
    job.status === 'error' && job.error
      ? // TaskFailure.title 会被任务中心渲染成粗体、并被 failureSummary 拼进「」，这里必须是
        // 章节名（job.title），用上面拼好的「读薄 · 第三章」会出现前缀重复。
        [{ chapterId: job.chapterId, title: job.title, message: job.error }]
      : undefined
  const retry = retryFromAiJob(job)
  return {
    id: job.id,
    kind: job.kind,
    title,
    detail: job.detail,
    done: job.done,
    total: job.total,
    status: job.status,
    bookId: job.bookId,
    chapterId: job.chapterId || undefined,
    failures: failed,
    retry,
  }
}

export interface TaskCenterState {
  tasks: BackgroundTask[]
  setTasks: React.Dispatch<React.SetStateAction<BackgroundTask[]>>
  refreshDurableTasks(): void
}

/**
 * 右下角任务中心：整本生成、整本排版、OCR 的进度、失败和重试信息，
 * 以及从主进程持久化任务表恢复上次未完成的任务。
 */
export function useTasks(options: {
  notify(toast: ToastState): void
  onBooksChanged(): void
  /** 当前页面是否已经能看到这个任务的结果；看不到时后台完成会发一条提示。 */
  isJobVisible?(job: AiJobSnapshot): boolean
}): TaskCenterState {
  const { notify, onBooksChanged } = options
  const [tasks, setTasks] = useState<BackgroundTask[]>(loadBackgroundTasks)
  const jobStatusRef = useRef(new Map<string, AiJobSnapshot['status']>())
  // 每个任务已知的最新 updatedAt（毫秒）。listAiJobs 是异步快照，可能晚于实时事件返回，
  // 用它做单调守卫，避免把已经 done/error 的任务重新写回 running 并永久卡在「进行中」。
  const jobUpdatedRef = useRef(new Map<string, number>())
  /** 任务列表读取失败提示是否已经弹过（避免重复刷新把同一条提示刷屏）。 */
  const refreshErrorShownRef = useRef(false)
  const visibilityRef = useRef(options.isJobVisible)
  // 写入放在 effect 里而不是渲染函数体：渲染期直接写 ref 属于渲染副作用，StrictMode 双调用
  // 与并发渲染下（本次 render 被丢弃/重放）ref 会留下没有提交的那一版 `isJobVisible`，
  // 之后到达的 AI 任务事件就会按错误的可见性判断要不要发「已完成」提示。
  // 不写依赖数组：每次提交后都同步一次，与原来的「每次渲染都赋值」语义一致；
  // 首帧的值由 `useRef` 的初值兜住，effect 之前不会有读者（监听器在后面的 effect 里才注册）。
  useEffect(() => {
    visibilityRef.current = options.isJobVisible
  })

  /** 记录 AI 任务快照的时间戳；返回 false 表示这份快照比已知状态更旧，应当丢弃。 */
  function acceptJobStamp(job: AiJobSnapshot): boolean {
    const stamp = Date.parse(job.updatedAt)
    if (Number.isNaN(stamp)) return true
    const known = jobUpdatedRef.current.get(job.id)
    if (known !== undefined && stamp <= known) return false
    jobUpdatedRef.current.set(job.id, stamp)
    return true
  }

  /**
   * 窗口是否在前台。集中一处判断 `document` 是否存在：
   * 三个 done 监听器原来直接写 `document.hasFocus()`，在没有 DOM 的环境（node 测试、
   * SSR 预渲染）会抛 `ReferenceError`，而 `desktopNotify` 自己却做了 `typeof` 守卫。
   */
  function isWindowFocused(): boolean {
    return typeof document !== 'undefined' && document.hasFocus()
  }

  /** 窗口未聚焦时发送桌面通知。 */
  function desktopNotify(title: string, body: string): void {
    if (isWindowFocused()) return
    void bridge.notifyDesktop(title, body).catch(() => undefined)
  }

  const mergeDurableTasks = useCallback((records: BackgroundTaskRecord[]) => {
    setTasks((current) => {
      const next = [...current]
      for (const record of records) {
        // 已完成/已取消的历史任务不恢复到任务中心，避免每次启动都看到旧任务。
        if (!shouldRestoreTask(record.status)) continue
        // 单章 AI 任务在 background_tasks 里以同一个 id（如 ai-notes:xxx）落盘，但只有 done
        // 0/1 的粗粒度进度；正在跑的时候不能用它覆盖实时进度/detail，否则会回退成「已完成 0/1 节」。
        if (jobStatusRef.current.get(record.id) === 'running') continue
        const task = taskFromRecord(record)
        const index = next.findIndex((item) => item.id === task.id)
        if (index >= 0) next[index] = task
        else next.unshift(task)
      }
      return next.slice(0, TASK_LIMIT)
    })
  }, [])

  /**
   * 任务表/任务快照读取失败时不再静默。
   *
   * 这两条刷新在启动、整本任务完成等路径上都会被调用：IPC 抛错时任务中心会一直停在过期
   * 状态，用户既看不到进度也不知道要重试。这里落一条可诊断日志，并弹一次提示；
   * 用 `refreshErrorShownRef` 去重，避免连续调用把提示刷屏，任何一次成功后复位。
   */
  const reportRefreshFailure = useCallback(
    (scope: string, err: unknown) => {
      reportRendererError(scope, err)
      if (refreshErrorShownRef.current) return
      refreshErrorShownRef.current = true
      notify({ kind: 'error', text: t('任务列表加载失败，请稍后重试。') })
    },
    [notify],
  )

  const refreshDurableTasks = useCallback(() => {
    void bridge
      .listBackgroundTasks()
      .then((records) => {
        refreshErrorShownRef.current = false
        mergeDurableTasks(records)
      })
      .catch((err: unknown) => reportRefreshFailure('tasks-refresh-bulk', err))
  }, [mergeDurableTasks, reportRefreshFailure])

  const mergeAiJobs = useCallback((jobs: AiJobSnapshot[]) => {
    setTasks((current) => {
      const next = [...current]
      for (const job of jobs) {
        // 快照比已知状态更旧 → 丢弃（实时事件已经推过更新的终态）。
        if (!acceptJobStamp(job)) continue
        jobStatusRef.current.set(job.id, job.status)
        if (job.status !== 'running' && job.status !== 'error') continue
        const task = taskFromAiJob(job)
        const index = next.findIndex((item) => item.id === task.id)
        if (index >= 0) next[index] = task
        else next.unshift(task)
      }
      return next.slice(0, TASK_LIMIT)
    })
  }, [])

  const refreshAiJobs = useCallback(() => {
    void bridge
      .listAiJobs()
      .then((jobs) => {
        refreshErrorShownRef.current = false
        mergeAiJobs(jobs)
      })
      .catch((err: unknown) => reportRefreshFailure('tasks-refresh-ai', err))
  }, [mergeAiJobs, reportRefreshFailure])

  useEffect(() => {
    refreshDurableTasks()
    refreshAiJobs()
  }, [refreshDurableTasks, refreshAiJobs])

  useEffect(() => {
    /** 将任务插入或替换到当前任务列表。 */
    function upsert(task: BackgroundTask): void {
      setTasks((current) => {
        const exists = current.some((item) => item.id === task.id)
        return exists ? current.map((item) => (item.id === task.id ? task : item)) : [task, ...current].slice(0, TASK_LIMIT)
      })
    }
    /** 按 ID 局部更新任务字段。 */
    function patch(id: string, update: Partial<BackgroundTask>): void {
      setTasks((current) => current.map((task) => (task.id === id ? { ...task, ...update } : task)))
    }

    const offAiJob = bridge.onAiJobUpdate((job) => {
      // 实时事件是权威源：先记下它的时间戳，之后到达的旧 listAiJobs 快照会被 acceptJobStamp 丢弃。
      const stamp = Date.parse(job.updatedAt)
      if (!Number.isNaN(stamp)) jobUpdatedRef.current.set(job.id, stamp)
      const previous = jobStatusRef.current.get(job.id)
      jobStatusRef.current.set(job.id, job.status)
      const task = taskFromAiJob(job)
      const hidden = !visibilityRef.current?.(job)
      if (previous === 'running' && job.status !== 'running' && hidden) {
        if (job.status === 'done') {
          notify({ kind: 'info', text: `${task.title} ${t('已完成')}。` })
          desktopNotify(task.title, t('已完成'))
        } else if (job.status === 'error') {
          // 失败提示带「查看任务」：错误摘要被截断/只在任务中心能看到重试入口时，
          // 用户不必自己回想右下角那个小角标在哪。
          notify({
            kind: 'error',
            text: `${task.title} ${t('失败')}：${job.error ?? ''}`,
            action: { label: t('查看任务'), onClick: requestOpenTaskCenter },
          })
          desktopNotify(task.title, `${t('失败')}：${job.error ?? ''}`)
        }
      }
      if (job.status === 'cancelled') {
        // 只有已经在任务中心里的任务才标记为取消，避免历史取消记录不断堆积。
        patch(job.id, { status: 'cancelled', detail: job.detail })
        return
      }
      upsert(task)
    })

    const offNotesProgress = bridge.onBookGenerationProgress((event) => {
      upsert(
        bulkRunningTask({
          id: `notes:${event.bookId}`,
          kind: 'notes',
          title: t('整本生成'),
          detail: bulkProgressDetail(event.title, event.message),
          done: event.done,
          total: event.total,
        }),
      )
    })
    const offNotesDone = bridge.onBookGenerationDone((event) => {
      const outcome = bulkOutcome(event.cancelled, event.failed.length)
      const done = bulkDonePatch({
        prefix: 'notes',
        kind: 'notes',
        bookId: event.bookId,
        outcome,
        completed: event.generated,
        skipped: event.skipped,
        failed: event.failed,
        verb: '新生成',
      })
      patch(done.id, done.update)
      desktopNotify(t('整本生成'), bulkNotifyBody(outcome, false))
      refreshDurableTasks()
    })
    const offTranslateProgress = bridge.onBookTranslationProgress((event) => {
      // 翻译的详情行形态不同（没有 message 时要显示「正在翻译 第三章」），单独拼。
      let detail = t('正在准备')
      if (event.message) detail = `${event.title} · ${event.message}`
      else if (event.title) detail = `${t('正在翻译')} ${event.title}`
      upsert(
        bulkRunningTask({
          id: `translate:${event.bookId}`,
          kind: 'translate',
          title: t('整本翻译'),
          detail,
          done: event.done,
          total: event.total,
        }),
      )
    })
    const offTranslateDone = bridge.onBookTranslationDone((event) => {
      const outcome = bulkOutcome(event.cancelled, event.failed.length, event.error)
      const done = bulkDonePatch({
        prefix: 'translate',
        kind: 'translate',
        bookId: event.bookId,
        outcome,
        completed: event.translated,
        skipped: event.skipped,
        failed: event.failed,
        error: event.error,
        verb: '完成',
      })
      patch(done.id, done.update)
      desktopNotify(t('整本翻译'), bulkNotifyBody(outcome, Boolean(event.error)))
      refreshDurableTasks()
    })
    const offFormatProgress = bridge.onBookFormatProgress((event) => {
      upsert(
        bulkRunningTask({
          id: `format:${event.bookId}`,
          kind: 'format',
          title: t('整本 AI 排版'),
          detail: bulkProgressDetail(event.title, event.message),
          done: event.done,
          total: event.total,
        }),
      )
    })
    const offFormatDone = bridge.onBookFormatDone((event) => {
      const outcome = bulkOutcome(event.cancelled, event.failed.length)
      const done = bulkDonePatch({
        prefix: 'format',
        kind: 'format',
        bookId: event.bookId,
        outcome,
        completed: event.formatted,
        skipped: event.skipped,
        failed: event.failed,
        verb: '完成',
      })
      patch(done.id, done.update)
      desktopNotify(t('整本 AI 排版'), bulkNotifyBody(outcome, false))
      refreshDurableTasks()
    })
    const offOcrProgress = bridge.onOcrProgress((event) => {
      upsert({
        id: 'ocr',
        kind: 'import',
        title: t('扫描版 PDF OCR'),
        detail: `${t('正在识别第')} ${event.page} ${t('页')}`,
        done: event.current,
        total: event.total,
        status: 'running',
      })
    })
    const offOcrDone = bridge.onOcrDone((event) => {
      setTasks((current) =>
        current.map((task) =>
          task.id === 'ocr'
            ? {
                ...task,
                status: 'done',
                done: task.total,
                detail: `${t('已导入')}《${event.book.title}》 · ${Math.round(event.durationMs / 1000)}s`,
              }
            : task,
        ),
      )
      notify({ kind: 'info', text: `${t('OCR 导入完成')}：《${event.book.title}》，${t('共')} ${event.book.chapterCount} ${t('节')}.` })
      onBooksChanged()
    })
    const offOcrError = bridge.onOcrError((event) => {
      patch('ocr', { status: event.cancelled ? 'cancelled' : 'error', detail: event.message })
      notify({ kind: event.cancelled ? 'info' : 'error', text: event.message })
    })
    // —— 整本书播客化（v0.3）：主进程队列的 progress/done 事件接进任务中心 ——
    // 任务 id 就是 runId：同一本书重复发起会各自成一行，互不覆盖（旧行由「清除已结束」回收）。
    const offPodcastProgress = bridge.onBookPodcastProgress((event) => {
      upsert(
        bulkRunningTask({
          id: event.runId,
          kind: 'podcast',
          title: t('整本书播客'),
          detail: bulkProgressDetail(event.chapterTitle, `${event.done}/${event.total}`),
          done: event.done,
          total: event.total,
        }),
      )
    })
    const offPodcastDone = bridge.onBookPodcastDone((event) => {
      const failedCount = event.failures.length
      patch(event.runId, {
        status: event.cancelled ? 'cancelled' : failedCount > 0 ? 'error' : 'done',
        done: event.done,
        total: event.total,
        bookId: event.bookId,
        detail: event.cancelled
          ? `${t('已取消')} · ${t('已完成集保留')}`
          : failedCount > 0
            ? `${t('已生成')} ${event.episodes.length} ${t('集')} · ${failureSummary(event.failures)}`
            : `${t('已完成')} ${event.episodes.length}/${event.total} ${t('集')}`,
        failures: event.failures,
      })
      desktopNotify(
        t('整本书播客'),
        event.cancelled ? t('已取消') : failedCount > 0 ? t('有章节失败') : t('已完成'),
      )
    })
    return () => {
      offAiJob()
      offNotesProgress()
      offNotesDone()
      offTranslateProgress()
      offTranslateDone()
      offFormatProgress()
      offFormatDone()
      offOcrProgress()
      offOcrDone()
      offOcrError()
      offPodcastProgress()
      offPodcastDone()
    }
  }, [refreshDurableTasks, notify, onBooksChanged])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(TASKS_KEY, JSON.stringify(tasks.slice(0, TASK_LIMIT)))
      } catch {
        // 本地任务历史只是辅助信息，存储失败不影响当前任务。
      }
    }, PERSIST_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [tasks])

  return { tasks, setTasks, refreshDurableTasks }
}
