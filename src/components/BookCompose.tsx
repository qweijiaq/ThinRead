import { BookComposeView } from './BookComposeView.js'
import {
  composeDegradedNotice,
  COMPOSE_HISTORY_LIMIT,
  estimateComposeRequests,
  readComposeDegradation,
  selectComposeHistory } from '../lib/compose-estimate.js'


export { composeDegradedNotice, readComposeDegradation, selectComposeHistory } from '../lib/compose-estimate.js'
export type { ComposeDegradation } from '../lib/compose-estimate.js'


import { isFreshJobError } from '../lib/task-status.js'
import { bridge } from '../lib/bridge.js'
import { isCancellationError } from '../lib/errors.js'
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'

import {  t, useLocale } from '../lib/i18n.js'
import type {
  AiJobSnapshot,
  BookComposeOptions,
  BookComposeProgress,
  BookComposeResult,
  BookFormatDoneEvent,
  BookFormatProgress,
  BookGenerationDoneEvent,
  BookGenre,
  BookSummary,
  ChapterMeta,
  LabArtifact,
  Note,
} from '../../shared/types.js'
import { onContentCurrent } from '../lib/content-events.js'
import { confirmDialog, confirmOptionDialog } from './ConfirmDialog.js'




import { contentToMarkdown } from '../lib/content-view.js'
import { EMPTY_GENERATION, parseComposeArtifact, type GenerationView } from '../lib/book-compose.js'
import { costAmountText, costRangeLabel, estimateRequestCostRange, usageCost } from '../lib/ai-cost.js'
import type { SettingsView } from '../../shared/types.js'
import { todayStamp } from '../lib/export.js'
import {  bookGenreLabel } from '../lib/genres.js'




/**
 * 成书合并的展示常量（#224）。
 *
 * **真源在 `electron/ai/book-compose.ts`**：`BATCH_CHARS = 12_000`、`outputTarget()` 的
 * 0.55 / 0.82 比例与 1_500 字下限、历史版本列表的上限。这里全部只用于界面上的「约 N 次请求 /
 * 约 N 字」预估，取值必须与主进程一致——原来批次上限写死成 `7000`（主进程早已是 12_000），
 * 界面把请求数高报了近一倍，用户按这个数字判断要不要合并，估多少都会白担心。
 * 理想做法是由主进程通过 shared 暴露这些参数，`shared/` 不在本轮改动边界内。
 */
interface BookComposeProps {
  book: BookSummary
  chapters: ChapterMeta[]
  onBack(): void
  onOpenChapter(chapterId: string): void
  onShareBook(): void
  onOpenXhsBook(): void
  onSplitBook(): void
  compareModels?: string[]
  onDirtyChange?(dirty: boolean): void
}

/** 渲染书籍成书组件。 */
export function BookCompose({
  book,
  chapters,
  onBack,
  onOpenChapter,
  onShareBook,
  onOpenXhsBook,
  onSplitBook,
  compareModels = [],
  onDirtyChange,
}: BookComposeProps): JSX.Element {
  useLocale()
  const visible = useMemo(() => chapters.filter((chapter) => !chapter.hidden), [chapters])

  const [sourceMode, setSourceMode] = useState(false)
  const [sourceId, setSourceId] = useState('')
  const source = visible.find(item => item.id === sourceId) ?? visible[0]
  const [original, setOriginal] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    setOriginal('')
    if (!sourceMode || !source) return
    let active = true
    void bridge.getChapter(source.id).then(chapter => {
      if (active) setOriginal(chapter.text)
    }).catch(err => { if (active) setError(String(err)) })
    return () => { active = false }
  }, [sourceMode, source])

  const [notes, setNotes] = useState<Note[]>([])
  const [loadingNotes, setLoadingNotes] = useState(true)
  const [notesTick, setNotesTick] = useState(0)
  const [composeTick, setComposeTick] = useState(0)
  const [generation, setGeneration] = useState<GenerationView>(EMPTY_GENERATION)
  const [generationResult, setGenerationResult] = useState<BookGenerationDoneEvent | null>(null)
  const [formatting, setFormatting] = useState(false)
  const [formatProgress, setFormatProgress] = useState<BookFormatProgress | null>(null)
  const [formatResult, setFormatResult] = useState<BookFormatDoneEvent | null>(null)
  const [composeOptions, setComposeOptions] = useState<BookComposeOptions>({ length: 'tight', voice: 'calm' })
  const [genre, setGenre] = useState<BookGenre>(book.genre ?? 'auto')
  const [composing, setComposing] = useState(false)
  const [composeProgress, setComposeProgress] = useState<BookComposeProgress | null>(null)
  const [result, setResult] = useState<BookComposeResult | null>(null)
  const [article, setArticle] = useState('')
  const [selection, setSelection] = useState({ start: 0, end: 0, text: '' })
  const [sectionRewrite, setSectionRewrite] = useState<{
    start: number
    end: number
    before: string
    after: string
  } | null>(null)
  const [rewriting, setRewriting] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [compareBusy, setCompareBusy] = useState(false)
  const [compareError, setCompareError] = useState<string | null>(null)
  const [compareDiff, setCompareDiff] = useState<{ before: string; after: string } | null>(null)
  const [history, setHistory] = useState<LabArtifact[]>([])
  const [selectedVersion, setSelectedVersion] = useState('')
  /** 当前展示的成稿是否有降级内容（批次回退、结尾兜底归位、终审失败）。 */
  const [degradedNotice, setDegradedNotice] = useState('')
  const latestVersionId = history[0]?.id ?? ''
  const selectedIsHistorical = Boolean(selectedVersion && latestVersionId && selectedVersion !== latestVersionId)
  const [editing, setEditing] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [busyAction, setBusyAction] = useState<'copy' | 'markdown' | 'html' | 'pdf' | 'save' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [chaptersCollapsed, setChaptersCollapsed] = useState(false)
  const [publishOpen, setPublishOpen] = useState(false)
  /** 设置里的单价表：成书页只用来把「约 N 次请求」换算成 ¥ 区间，不参与请求构造。 */
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [shareMenuOpen, setShareMenuOpen] = useState(false)
  const shareMenuRef = useRef<HTMLDivElement | null>(null)
  const autoComposeRef = useRef(false)
  const composeOptionsRef = useRef(composeOptions)
  const dirtyRef = useRef(false)
  const editingRef = useRef(false)
  /** 合并/整本生成的同步互斥：state 在同一渲染帧里读到的还是旧值，挡不住双击连点。 */
  const composeLockRef = useRef(false)
  const generateLockRef = useRef(false)
  const oneClickLockRef = useRef(false)
  /** 订阅回调只在 book.id 变化时重建，靠这个 ref 调用「最近一次渲染」的 compose，避免过期闭包。 */
  const composeRef = useRef<(force?: boolean) => Promise<void>>(async () => {})
  /** 自动合并的延时任务：卸载或换书时要在 cleanup 里清掉。 */
  const autoComposeTimerRef = useRef<number | null>(null)
  /** Cmd/Ctrl+S：保存当前修改为新版本，走最近一次渲染的闭包。 */
  const saveShortcutRef = useRef<() => void>(() => {})

  useEffect(() => {
    composeOptionsRef.current = composeOptions
  }, [composeOptions])

  useEffect(() => {
    saveShortcutRef.current = () => {
      if (dirty && busyAction === null) void saveArticle()
    }
  })

  useEffect(() => {
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        saveShortcutRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    dirtyRef.current = dirty
    editingRef.current = editing
  }, [dirty, editing])

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    return () => onDirtyChange?.(false)
  }, [onDirtyChange])

  useEffect(() => {
    setSelection({ start: 0, end: 0, text: '' })
  }, [editing])

  useEffect(() => {
    setGenre(book.genre ?? 'auto')
  }, [book.genre, book.id])

  const condensedByChapter = useMemo(() => {
    const map = new Map<string, Note>()
    for (const note of notes) {
      if (note.kind === 'condensed' && note.chapterId && note.content.trim()) map.set(note.chapterId, note)
    }
    return map
  }, [notes])

  const cardsByChapter = useMemo(() => {
    const map = new Map<string, Note[]>()
    for (const note of notes) {
      if ((note.kind === 'point' || note.kind === 'claim') && note.chapterId) {
        const list = map.get(note.chapterId) ?? []
        list.push(note)
        map.set(note.chapterId, list)
      }
    }
    return map
  }, [notes])

  const missing = visible.filter((chapter) => !condensedByChapter.has(chapter.id)).length
  const generatedChapters = visible.length - missing
  const totalCards = notes.filter((note) => note.kind === 'point' || note.kind === 'claim').length
  const sourceChars = [...condensedByChapter.values()].reduce((sum, note) => sum + note.content.length, 0)
  const pendingChapters = visible.filter((chapter) => !condensedByChapter.has(chapter.id))
  const pendingChars = pendingChapters.reduce((sum, chapter) => sum + chapter.chars, 0)
  const mergeRequests = estimateComposeRequests(
    visible.map((chapter) => condensedByChapter.get(chapter.id)?.content.length ?? 0),
  )
  /**
   * 成书合并的 ¥ 区间（#cost）：原来只报「约 N 次请求」，用户得自己去设置里翻单价再心算。
   * 口径与预检同源（`src/lib/ai-cost.ts`）：输入 = 各批次读薄稿字数 + 每请求 1.8k 固定 prompt，
   * 输出按输入的 0.4–0.8 倍给带宽（改写幅度因书而异）。没填单价 / 本地模型时返回 null，
   * 界面退回「无法估算」而不是给一个 ¥0。
   */
  /**
   * 已经跑完的那版成稿花了多少：`result.usage` 是主进程记的真实 token，单价取成书模型。
   * 没有 usage（旧版本存的成稿）或没填价格时返回 null，不显示「¥0」。
   */
  const composeUsageCost = result?.usage
    ? usageCost(result.usage, settings?.aiPricing?.[settings.composeModel || settings.model] ?? null)
    : null
  const composeSpentText = composeUsageCost ? costAmountText(composeUsageCost) : null
  const composeCostRange = estimateRequestCostRange({
    requests: mergeRequests,
    chars: sourceChars,
    pricing: settings?.aiPricing?.[settings.composeModel || settings.model] ?? null,
  })
  const composeCostText = costRangeLabel(composeCostRange)
  /** 同一口径再给「补生成未完成章节」的区间：`missing` 次请求，输入是这些章的原文。 */
  const generateCostText = costRangeLabel(
    estimateRequestCostRange({
      requests: missing,
      chars: pendingChars,
      pricing: settings?.aiPricing?.[settings.notesModel || settings.model] ?? null,
    }),
  )

  useEffect(() => {
    let cancelled = false
    setLoadingNotes(true)
    void bridge
      .listNotes(book.id)
      .then((items) => {
        if (!cancelled) setNotes(items)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoadingNotes(false)
      })
    return () => {
      cancelled = true
    }
  }, [book.id, notesTick])

  const loadCompose = useCallback(async (): Promise<void> => {
    const scope = `book:${book.id}`
    try {
      // 历史列表按书取（`content:list` 带 bookId，SQL 侧先过滤再 limit）。
      // 之前是 `listLabArtifacts('book-compose', 40)` 全局取 40 条再在前端过滤 scope：
      // 书架上几十本书各几个版本时，本书的版本会被别的书挤光，历史下拉直接空掉。
      const [latest, versions] = await Promise.all([
        bridge.getLabArtifact('book-compose', scope),
        bridge.listContent({ tool: 'book-compose', bookId: book.id, limit: COMPOSE_HISTORY_LIMIT }),
      ])
      // 模型对比稿写在 `compare:book:<id>`：与成稿分开，既不覆盖当前稿，也不进历史下拉。
      const scoped = selectComposeHistory(versions, scope)
      setHistory(scoped)
      const parsed = parseComposeArtifact(latest)
      setResult(parsed)
      setDegradedNotice(composeDegradedNotice(readComposeDegradation(latest?.content)))
      setSelectedVersion(latest?.id ?? scoped[0]?.id ?? '')
      if (dirtyRef.current || editingRef.current) {
        // 编辑器里有未保存的手改：只刷新历史与汇总，不用库里的版本覆盖草稿。
        setNotice(t('成稿已在后台更新，但编辑器里有未保存的修改，没有自动覆盖。'))
      } else {
        setArticle(parsed?.markdown ?? '')
        setDirty(false)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [book.id])

  useEffect(() => {
    void loadCompose()
  }, [loadCompose, composeTick])

  /** 单价表只读一次（成书页不涉及改设置）；失败时按「无法估算」处理，不影响其它功能。 */
  useEffect(() => {
    let cancelled = false
    void bridge
      .getSettings()
      .then((value) => {
        if (!cancelled) setSettings(value)
      })
      .catch(() => {
        if (!cancelled) setSettings(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 成书合并任务保存在主进程：切走再回来时重新接上进度或结果。
  useEffect(() => {
    let cancelled = false
    /** 将成书任务快照同步为界面状态。 */
    const apply = (job: AiJobSnapshot | null, announce: boolean): void => {
      if (!job) return
      if (job.status === 'running') {
        setComposing(true)
        setComposeProgress(
          job.composeProgress ?? {
            stage: 'rewrite',
            done: job.done,
            total: job.total,
            message: job.detail,
          },
        )
        return
      }
      setComposing(false)
      setComposeProgress(null)
      if (job.status === 'done') {
        if (announce) {
          setNotice(t('整本成稿已生成并保存。'))
          void loadCompose()
        }
        return
      }
      if (job.status === 'error' && job.error && isFreshJobError(job.updatedAt)) {
        setError(job.error)
      }
    }
    void bridge
      .getBookAiJobs(book.id)
      .then((jobs) => {
        if (!cancelled) apply(jobs.compose, false)
      })
      .catch(() => undefined)
    const off = bridge.onAiJobUpdate((job) => {
      if (job.kind !== 'compose' || job.bookId !== book.id) return
      apply(job, true)
    })
    return () => {
      cancelled = true
      off()
    }
  }, [book.id, loadCompose])

  // 整本生成/排版也可能在切走期间继续跑，回来后恢复进度卡片。
  useEffect(() => {
    let cancelled = false
    void bridge
      .listBackgroundTasks()
      .then((records) => {
        if (cancelled) return
        const running = records.filter((record) => record.bookId === book.id && record.status === 'running')
        const notesTask = running.find((record) => record.kind === 'notes')
        if (notesTask) {
          setGeneration({
            running: true,
            done: notesTask.done,
            total: notesTask.total,
            title: '',
            status: null,
            message: t('正在继续整本生成'),
          })
        }
        const formatTask = running.find((record) => record.kind === 'format')
        if (formatTask) {
          setFormatting(true)
          setFormatProgress({
            bookId: book.id,
            chapterId: '',
            title: '',
            index: formatTask.done,
            total: formatTask.total,
            status: 'start',
            done: formatTask.done,
            message: t('正在继续整本排版'),
          })
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [book.id])

  useEffect(
    () =>
      onContentCurrent((detail) => {
        if (detail.tool === 'book-compose' && detail.scope === `book:${book.id}`) setComposeTick((value) => value + 1)
      }),
    [book.id],
  )

  useEffect(() => {
    const offPartial = bridge.onGenerationPartial((event) => {
      const phase = event.partial.progress?.phase
      const label =
        phase === 'condense'
          ? t('正在把这一章读薄')
          : phase === 'cards'
            ? t('正在提炼核心卡片')
            : phase === 'expand'
              ? t('正在做有限延伸')
              : t('AI 正在读这一章')
      setGeneration((current) => (current.running ? { ...current, message: label } : current))
    })
    const offProgress = bridge.onBookGenerationProgress((event) => {
      if (event.bookId !== book.id) return
      setGeneration({
        running: true,
        done: event.done,
        total: event.total,
        title: event.title,
        status: event.status,
        message: event.message ?? '',
      })
      if (event.status === 'done' || event.status === 'skipped') setNotesTick((value) => value + 1)
    })
    const offDone = bridge.onBookGenerationDone((event) => {
      if (event.bookId !== book.id) return
      setGeneration((current) => ({ ...current, running: false }))
      setGenerationResult(event)
      setNotesTick((value) => value + 1)
      if (autoComposeRef.current) {
        autoComposeRef.current = false
        if (!event.cancelled && event.failed.length === 0) {
          if (autoComposeTimerRef.current !== null) window.clearTimeout(autoComposeTimerRef.current)
          autoComposeTimerRef.current = window.setTimeout(() => {
            autoComposeTimerRef.current = null
            void composeRef.current(true)
          }, 350)
        }
      }
    })
    const offCompose = bridge.onBookComposeProgress((event) => {
      setComposeProgress(event)
    })
    const offFormatProgress = bridge.onBookFormatProgress((event) => {
      if (event.bookId !== book.id) return
      setFormatting(true)
      setFormatResult(null)
      setFormatProgress(event)
    })
    const offFormatDone = bridge.onBookFormatDone((event) => {
      if (event.bookId !== book.id) return
      setFormatting(false)
      setFormatProgress(null)
      setFormatResult(event)
      if (!event.cancelled) setNotesTick((value) => value + 1)
    })
    return () => {
      offPartial()
      offProgress()
      offDone()
      offCompose()
      offFormatProgress()
      offFormatDone()
      // 卸载或换书后定时器不能再触发：否则会对已卸载的组件 setState，还会为上一本书发起合并 IPC。
      if (autoComposeTimerRef.current !== null) {
        window.clearTimeout(autoComposeTimerRef.current)
        autoComposeTimerRef.current = null
      }
      autoComposeRef.current = false
    }
  }, [book.id])

  useEffect(() => {
    composeRef.current = compose
  })

  /** 触发整本书 AI 排版。 */
  async function formatBook(): Promise<void> {
    const result = await confirmOptionDialog({
      title: t('整本 AI 排版'),
      message: t('会逐章用 AI 整理正文、清理广告和乱码，并覆盖已有 AI 排版结果；原文仍可随时还原。继续？'),
      confirmLabel: t('开始排版'),
      danger: false,
      checkboxLabel: t('忽略参考文献 / 注释 / 索引'),
      checkboxDefault: false,
    })
    if (!result.confirmed) return
    setError(null)
    setFormatResult(null)
    setFormatting(true)
    setFormatProgress({
      bookId: book.id,
      chapterId: '',
      title: '',
      index: 0,
      total: 0,
      status: 'start',
      done: 0,
      message: t('正在准备排版'),
    })
    try {
      await bridge.formatBook(book.id, { skipReferences: result.checked })
    } catch (err) {
      setFormatting(false)
      setFormatProgress(null)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * 取消请求本身失败时不要谎报「已取消」：主进程任务可能还在跑，
   * 因此只在 IPC 成功后才回置状态，失败则把原因摆到界面上。
   */
  async function cancelFormat(): Promise<void> {
    try {
      await bridge.cancelFormat({ bookId: book.id })
    } catch (err) {
      console.error('[book-compose] 取消排版失败', err)
      setError(t('取消排版失败，任务可能仍在运行；可以稍后再试。'))
      return
    }
    setFormatting(false)
    setFormatProgress(null)
  }

  /** 切换书籍题材并同步更新。 */
  async function changeGenre(next: BookGenre): Promise<void> {
    const previous = genre
    setGenre(next)
    try {
      await bridge.setBookGenre(book.id, next)
      setNotice(`${t('书籍类型已改为')}「${t(bookGenreLabel(next))}」${t('，之后生成的笔记、成稿和关系图会使用它。')}`)
    } catch (err) {
      setGenre(previous)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** 逐章生成整本书的笔记内容。 */
  async function generateBook(
    onlyMissing: boolean,
    options?: { skipConfirm?: boolean },
  ): Promise<boolean> {
    // 同一帧内连点两次时 `generation.running` 还是 false：用 ref 同步占锁，避免并发发起两次整本生成。
    if (generateLockRef.current) return false
    generateLockRef.current = true
    try {
      return await runGenerateBook(onlyMissing, options)
    } finally {
      generateLockRef.current = false
    }
  }

  /** 确认后启动整本书生成任务。 */
  async function runGenerateBook(
    onlyMissing: boolean,
    options?: { skipConfirm?: boolean },
  ): Promise<boolean> {
    const count = onlyMissing ? missing : visible.length
    if (!options?.skipConfirm) {
      const message = onlyMissing
        ? `${t('本次会为')} ${count} ${t('节生成读薄稿，预计')} ${count} ${t('次章节请求。读薄、回查、卡片和延伸都会消耗 token，长书可能持续十几分钟；建议先跑一章确认质量。')}`
        : `${t('本次会为')} ${count} ${t('节重新生成读薄稿，预计')} ${count} ${t('次章节请求，并替换所有未人工修改的 AI 笔记。读薄、回查、卡片和延伸都会消耗 token，长书可能持续十几分钟；建议先跑一章确认质量。')}`
      const confirmed = await confirmDialog({
        title: onlyMissing ? t('生成未完成章节') : t('整本重新生成'),
        message,
        confirmLabel: t('继续生成'),
        danger: !onlyMissing,
      })
      if (!confirmed) return false
    }
    setError(null)
    setGenerationResult(null)
    setGeneration({
      running: true,
      done: 0,
      total: onlyMissing ? missing : visible.length,
      title: '',
      status: null,
      message: onlyMissing ? t('正在准备生成未完成的章节') : t('正在准备重新生成整本书'),
    })
    try {
      await bridge.generateBookNotes(book.id, { onlyMissing })
    } catch (err) {
      autoComposeRef.current = false
      setGeneration((current) => ({ ...current, running: false }))
      setError(err instanceof Error ? err.message : String(err))
      return false
    }
    return true
  }

  /** 取消整本书生成任务。 */
  async function cancelGeneration(): Promise<void> {
    autoComposeRef.current = false
    try {
      await bridge.cancelGeneration({ bookId: book.id })
    } catch (err) {
      console.error('[book-compose] 取消整本生成失败', err)
      setError(t('取消失败，生成任务可能仍在运行；可以稍后再试。'))
      return
    }
    setGeneration((current) => ({ ...current, running: false }))
  }

  /** 将已生成的章节合成为整本书稿。 */
  async function compose(force = false): Promise<void> {
    // 双击「生成整本书稿」「重新合并全文」时，同一帧里 `composing` 读到的还是旧值 false，
    // 单靠 state 挡不住，会并发发起两次合并、token 费用直接翻倍。
    if (composeLockRef.current || (!force && generatedChapters === 0)) return
    composeLockRef.current = true
    setComposing(true)
    setError(null)
    setNotice(null)
    setComposeProgress({
      stage: 'collect',
      done: 0,
      total: 0,
      message: t('正在收齐读薄稿'),
    })
    try {
      const next = await bridge.composeBook(book.id, composeOptionsRef.current)
      setResult(next)
      setArticle(next.markdown)
      setDirty(false)
      // 降级必须在界面上露出来：批次改写失败会回退成读薄稿原文、终审失败会跳过润色，
      // 以前这些只体现在「文本长得不太一样」上，用户以为整本都润色过了。
      // 原因文案由主进程给出（与进度、错误提示同一口径），不再新增待翻译的字面量。
      const degradation = readComposeDegradation(next)
      setDegradedNotice(composeDegradedNotice(degradation))
      setNotice(
        degradation.degraded
          ? `${t('整本成稿已生成并保存。')}（${composeDegradedNotice(degradation)}）`
          : t('整本成稿已生成并保存。'),
      )
      await loadCompose()
    } catch (err) {
      if (isCancellationError(err)) setNotice(t('已取消合并。'))
      else setError(err instanceof Error ? err.message : String(err))
    } finally {
      composeLockRef.current = false
      setComposing(false)
      setComposeProgress(null)
    }
  }

  /** 取消整本成书任务。 */
  async function cancelCompose(): Promise<void> {
    try {
      await bridge.cancelBookCompose({ bookId: book.id })
    } catch (err) {
      console.error('[book-compose] 取消合并失败', err)
      setError(t('取消合并失败，任务可能仍在运行；可以稍后再试。'))
      return
    }
    composeLockRef.current = false
    setComposing(false)
    setComposeProgress(null)
  }

  /** 切换到指定版本的成书稿。 */
  async function selectVersion(id: string): Promise<void> {
    if (id === selectedVersion) return
    if (dirty) {
      const confirmed = await confirmDialog({
        title: t('切换到历史版本'),
        message: t('编辑器里有还没保存的修改，切换版本会丢掉这些修改。继续？'),
        confirmLabel: t('丢弃修改并切换'),
        danger: true,
      })
      // Select 是受控组件：不确认就不改 selectedVersion，下拉框会留在原版本上。
      if (!confirmed) return
    }
    const artifact = history.find((item) => item.id === id)
    if (!artifact) {
      setError(t('找不到这个历史版本，列表可能已经刷新，请重新选择。'))
      return
    }
    const parsed = parseComposeArtifact(artifact)
    setSelectedVersion(id)
    setResult(parsed)
    setDegradedNotice(composeDegradedNotice(readComposeDegradation(artifact.content)))
    setArticle(parsed?.markdown ?? '')
    setEditing(false)
    setDirty(false)
  }

  /**
   * 「把编辑器里的正文存成一条新的 book-compose 版本」的唯一实现：
   * `saveArticle`（保存手改）与 `restoreSelectedVersion`（把旧版本内容恢复成当前版本）
   * 除了提示文案之外完全同构，各写一份时两边很容易只改到一处。
   */
  async function persistArticleVersion(notice: string): Promise<void> {
    if (!result) return
    setBusyAction('save')
    setError(null)
    try {
      const next = { ...result, markdown: article, outputChars: article.length }
      await bridge.saveLabArtifact({
        tool: 'book-compose',
        scope: `book:${book.id}`,
        title: next.title,
        content: JSON.stringify(next),
      })
      setResult(next)
      setDirty(false)
      // `dirtyRef` 由 effect 在下一轮渲染同步，而下面的 `loadCompose()` 立刻就要读它：
      // 不先落盘的话，刚存完会被当成「编辑器里有未保存的修改」，正文与 dirty 都不复位。
      dirtyRef.current = false
      setNotice(notice)
      await loadCompose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyAction(null)
    }
  }

  /** 保存文章。 */
  async function saveArticle(): Promise<void> {
    await persistArticleVersion(t('修改已保存为新版本。'))
  }

  /** 调用模型重写当前选中的文本。 */
  async function rewriteSelection(): Promise<void> {
    const text = selection.text.trim()
    if (text.length < 20) {
      setNotice(t('先选中一段文字再重写。'))
      return
    }
    setRewriting(true)
    setError(null)
    setNotice(null)
    try {
      const rewritten = await bridge.rewriteComposeSection({
        bookId: book.id,
        fullText: article,
        start: selection.start,
        end: selection.end,
      })
      if (rewritten.demo && rewritten.text.trim() === selection.text.trim()) {
        setNotice(t('演示模式只预览流程，不会真正改写。'))
        return
      }
      setSectionRewrite({
        start: selection.start,
        end: selection.end,
        before: article.slice(selection.start, selection.end),
        after: rewritten.text,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRewriting(false)
    }
  }

  /** 应用区块重写。 */
  function applySectionRewrite(): void {
    if (!sectionRewrite) return
    const next = `${article.slice(0, sectionRewrite.start)}${sectionRewrite.after}${article.slice(sectionRewrite.end)}`
    setArticle(next)
    setDirty(true)
    setSectionRewrite(null)
    setSelection({ start: 0, end: 0, text: '' })
    setNotice(t('已应用按段改写；保存后会成为新版本。'))
  }

  /** 调用指定模型进行结果比较。 */
  async function compareWithModel(model: string): Promise<void> {
    setCompareBusy(true)
    setCompareError(null)
    try {
      const result = await bridge.compareBookCompose({
        bookId: book.id,
        model,
        options: composeOptions,
      })
      setCompareOpen(false)
      setCompareDiff({
        before: contentToMarkdown(result.base),
        after: contentToMarkdown(result.compare),
      })
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : String(err))
    } finally {
      setCompareBusy(false)
    }
  }

  /** 恢复选中版本。 */
  async function restoreSelectedVersion(): Promise<void> {
    if (!selectedIsHistorical) return
    await persistArticleVersion(t('已恢复为当前版本。'))
  }

  /** 复制文章。 */
  async function copyArticle(): Promise<void> {
    if (!article.trim()) return
    setBusyAction('copy')
    setError(null)
    try {
      await bridge.copyText(article)
      setNotice(t('整本笔记已复制，可以直接贴到博客编辑器。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyAction(null)
    }
  }

  /** 导出Markdown。 */
  async function exportMarkdown(): Promise<void> {
    if (!article.trim()) return
    setBusyAction('markdown')
    setError(null)
    try {
      // 扩展名留在 `t()` 外面：词条一旦被译成「.MD」「md」或带全角字符，导出的文件类型就错了；
      // 词典里也只有可翻译的文案，不会出现「句子 + 扩展名」这种无法校对的 key。
      const name = `${book.title}${t(' 整本读书笔记')}.md`.replace(/[\\/:*?"<>|#%{}]/g, ' ').replace(/\s+/g, ' ').trim()
      const saved = await bridge.saveMarkdown(name, article)
      if (saved.saved) setNotice(`${t('已导出到')} ${saved.path}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyAction(null)
    }
  }

  /** 构建分享HTML。 */
  async function buildShareHtml(): Promise<string> {
    const { bookDescription, buildBookBlogHtml } = await import('../lib/blog-export.js')
    const { renderPublishCover } = await import('../lib/publish-cover.js')
    const date = todayStamp()
    return buildBookBlogHtml({
      bookTitle: book.title,
      author: book.author,
      markdown: article,
      date,
      coverSrc: renderPublishCover({
        title: result?.title || book.title,
        author: book.author,
        date,
        description: bookDescription(article, 140),
      }),
    })
  }

  /** 导出HTML。 */
  async function exportHtml(): Promise<void> {
    if (!article.trim()) return
    setBusyAction('html')
    setError(null)
    try {
      const { bookHtmlFilename } = await import('../lib/blog-export.js')
      const html = await buildShareHtml()
      const saved = await bridge.saveHtml(bookHtmlFilename(book.title), html)
      if (saved.saved) setNotice(`${t('分享页已导出到')} ${saved.path}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyAction(null)
    }
  }

  /** 导出PDF。 */
  async function exportPdf(): Promise<void> {
    if (!article.trim()) return
    setBusyAction('pdf')
    setError(null)
    try {
      const { bookPdfFilename } = await import('../lib/blog-export.js')
      const html = await buildShareHtml()
      const saved = await bridge.savePdf(bookPdfFilename(book.title), html)
      if (saved.saved) setNotice(`${t('排版 PDF 已导出到')} ${saved.path}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyAction(null)
    }
  }

  /** 一键依次生成缺失章节并完成成书。 */
  async function oneClick(): Promise<void> {
    if (composeLockRef.current || generateLockRef.current || composing || generation.running || loadingNotes) return
    if (missing > 0) {
      // 确认框停留期间两个状态位都还是旧值，用 ref 占住，避免弹出两个确认框、跑两份生成。
      if (oneClickLockRef.current) return
      oneClickLockRef.current = true
      try {
        const confirmed = await confirmDialog({
          title: t('生成整本书稿'),
          message: `${t('本次会先补')} ${missing} ${t('节读薄稿，然后自动合并全文；章节生成和合并都会消耗 token，长书可能持续十几分钟。建议先跑一章确认质量。')}`,
          confirmLabel: t('继续生成'),
        })
        if (!confirmed) return
        autoComposeRef.current = true
        setNotice(`${t('正在先补')} ${missing} ${t('节读薄稿，完成后会自动合并全文。')}`)
        void generateBook(true, { skipConfirm: true })
      } finally {
        oneClickLockRef.current = false
      }
      return
    }
    void compose()
  }

  /**
   * 「分享与导出」菜单：沿用阅读区 `.reader-more` 的按钮 + 浮层写法（同一个浮层样式），
   * 菜单项点击后必须显式收起——弹了分享卡再回来时不该还留着一层菜单浮在页面上。
   */
  function closeShareMenu(): void {
    setShareMenuOpen(false)
  }

  useEffect(() => {
    if (!shareMenuOpen) return
    /** 处理指针按下事件。 */
    function onPointerDown(event: PointerEvent): void {
      const node = shareMenuRef.current
      if (!node) return
      if (event.target instanceof Node && node.contains(event.target)) return
      setShareMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [shareMenuOpen])

  const progressPercent = generation.total > 0 ? Math.round((generation.done / generation.total) * 100) : 0

  const viewProps = { applySectionRewrite, article, book, busyAction, cancelCompose, cancelFormat, cancelGeneration, cardsByChapter, changeGenre, chaptersCollapsed, closeShareMenu, compareBusy, compareDiff, compareError, compareModels, compareOpen, compareWithModel, compose, composeCostText, composeOptions, composeProgress, composeSpentText, composing, condensedByChapter, copyArticle, degradedNotice, dirty, editing, editor, error, exportHtml, exportMarkdown, exportPdf, formatBook, formatProgress, formatResult, formatting, generateBook, generateCostText, generatedChapters, generation, generationResult, genre, history, loadingNotes, mergeRequests, missing, notes, notice, onBack, onOpenChapter, onOpenXhsBook, onShareBook, onSplitBook, oneClick, original, pendingChars, progressPercent, publishOpen, restoreSelectedVersion, result, rewriteSelection, rewriting, saveArticle, sectionRewrite, selectVersion, selectedIsHistorical, selectedVersion, selection, setArticle, setChaptersCollapsed, setCompareDiff, setCompareOpen, setComposeOptions, setDirty, setEditing, setPublishOpen, setSectionRewrite, setSelection, setShareMenuOpen, setSourceId, setSourceMode, shareMenuOpen, shareMenuRef, source, sourceChars, sourceMode, totalCards, visible }
  return <BookComposeView vm={viewProps} />

}
