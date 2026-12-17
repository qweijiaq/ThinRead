import { AppView } from './AppView.js'



import type * as React from 'react'

import { bridge } from './lib/bridge.js'
import {  lazy, useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'

import { useBookshelf, type BookshelfActions } from './hooks/useBookshelf.js'
import { useCoreMode } from './hooks/useCoreMode.js'
import { useFormatPanel } from './hooks/useFormatPanel.js'
import { useTasks } from './hooks/useTasks.js'
import { useBookTranslation } from './hooks/useBookTranslation.js'
import { useTranslation } from './hooks/useTranslation.js'
import { useGeneration } from './hooks/useGeneration.js'
import { useImportFlow } from './hooks/useImportFlow.js'
import { useOrganize } from './hooks/useOrganize.js'
import { useNavigation } from './hooks/useNavigation.js'
import { useNoteActions } from './hooks/useNoteActions.js'
import { useNoteStore } from './hooks/useNoteStore.js'
import { useReaderSession } from './hooks/useReaderSession.js'
import { useReaderStyle } from './hooks/useReaderStyle.js'
import { useRename } from './hooks/useRename.js'
import { useViews, type MainView } from './hooks/useViews.js'
import { useShare } from './hooks/useShare.js'
import {  useToast } from './hooks/useToast.js'

import { t, useLocale } from './lib/i18n.js'
import { hydratePreferences } from './lib/preferences.js'
import { SAMPLE_BOOK } from './lib/sample-book.js'
import { hydrateReadingStats } from './lib/reading-stats.js'
import type {
  AppInfo,
  BookSummary,
  DoclingProgressEvent,
  LabToolId,
  ReaderStyle,
  RelatedNote,
  SettingsView,
} from '../shared/types.js'

import {  confirmDialog, confirmOptionDialog } from './components/ConfirmDialog.js'




import type { SearchCommandId } from './components/SearchDialog.js'

import {  type ShelfSection } from './components/TopBar.js'
import { messageOf } from './lib/errors.js'
import { onOpenSettings } from './lib/app-events.js'
import { reportRendererError } from './lib/report-error.js'


const BookCompose = lazy(async () => ({ default: (await import('./components/BookCompose.js')).BookCompose }))
const ContentView = lazy(async () => ({ default: (await import('./components/ContentView.js')).ContentView }))
const KnowledgeMap = lazy(async () => ({ default: (await import('./components/KnowledgeMap.js')).KnowledgeMap }))
const LabView = lazy(async () => ({ default: (await import('./components/LabView.js')).LabView }))
const NotesLibrary = lazy(async () => ({ default: (await import('./components/NotesLibrary.js')).NotesLibrary }))
/** 读取侧边栏折叠状态。 */
function loadSideCollapsed(): boolean {
  try {
    const stored = localStorage.getItem('reading-notes-side-collapsed')
    if (stored === '1' || stored === '0') return stored === '1'
  } catch {
    // localStorage 不可用时按窗口宽度决定。
  }
  return window.innerWidth <= 1150
}

/** 读取侧边栏宽度设置。 */
function loadSideWidth(): number {
  try {
    const stored = Number(localStorage.getItem('reading-notes-side-width'))
    if (Number.isFinite(stored) && stored >= 340 && stored <= 720) return stored
  } catch {
    // localStorage 不可用时用默认宽度。
  }
  return 500
}

const ReadingPlanDialog = lazy(async () => ({ default: (await import('./components/ReadingPlanDialog.js')).ReadingPlanDialog }))
const StatsView = lazy(async () => ({ default: (await import('./components/StatsView.js')).StatsView }))
const WeeklyReviewsView = lazy(async () => ({ default: (await import('./components/WeeklyReviewsView.js')).WeeklyReviewsView }))
const XhsCarouselDialog = lazy(async () => ({ default: (await import('./components/XhsCarouselDialog.js')).XhsCarouselDialog }))
const BookTrashDialog = lazy(async () => ({ default: (await import('./components/BookTrashDialog.js')).BookTrashDialog }))
const ChapterTrashDialog = lazy(async () => ({ default: (await import('./components/ChapterTrashDialog.js')).ChapterTrashDialog }))
const ImportDialog = lazy(async () => ({ default: (await import('./components/ImportDialog.js')).ImportDialog }))
const MarginNoteDialog = lazy(async () => ({ default: (await import('./components/MarginNoteDialog.js')).MarginNoteDialog }))
const MergeBooksDialog = lazy(async () => ({ default: (await import('./components/MergeBooksDialog.js')).MergeBooksDialog }))
const OrganizeDialog = lazy(async () => ({ default: (await import('./components/OrganizeDialog.js')).OrganizeDialog }))
const RenameDialog = lazy(async () => ({ default: (await import('./components/RenameDialog.js')).RenameDialog }))
const SearchDialog = lazy(async () => ({ default: (await import('./components/SearchDialog.js')).SearchDialog }))
const SettingsDialog = lazy(async () => ({ default: (await import('./components/SettingsDialog.js')).SettingsDialog }))
const ShareDialog = lazy(async () => ({ default: (await import('./components/ShareDialog.js')).ShareDialog }))
const SplitBookDialog = lazy(async () => ({ default: (await import('./components/SplitBookDialog.js')).SplitBookDialog }))
const ChatPanel = lazy(async () => ({ default: (await import('./components/ChatPanel.js')).ChatPanel }))
const FeynmanPanel = lazy(async () => ({ default: (await import('./components/FeynmanPanel.js')).FeynmanPanel }))
const FormatPanel = lazy(async () => ({ default: (await import('./components/FormatPanel.js')).FormatPanel }))
const ListenPanel = lazy(async () => ({ default: (await import('./components/ListenPanel.js')).ListenPanel }))
const NotesPanel = lazy(async () => ({ default: (await import('./components/NotesPanel.js')).NotesPanel }))
const OnboardingDialog = lazy(async () => ({ default: (await import('./components/OnboardingDialog.js')).OnboardingDialog }))
const ManualView = lazy(async () => ({ default: (await import('./components/ManualView.js')).ManualView }))
const GenerationPreflight = lazy(async () => ({ default: (await import('./components/GenerationPreflight.js')).GenerationPreflight }))
const Library = lazy(async () => ({ default: (await import('./components/Library.js')).Library }))
const Reader = lazy(async () => ({ default: (await import('./components/Reader.js')).Reader }))

/** 渲染应用组件。 */
export function App(): JSX.Element {
  useLocale()
  const shelfActions = useRef<BookshelfActions>({
    appTheme: 'folio',
    refreshNotes: async () => undefined,
    resetNotes: () => undefined,
    resetChapterView: () => undefined,
    resetBookView: () => undefined,
    setStyle: () => undefined,
    refreshBookmarks: () => undefined,
    notify: () => undefined,
  })
  const {
    books,
    setBooks,
    book,
    setBook,
    chapters,
    setChapters,
    chapter,
    setChapter,
    readerMarks,
    setReaderMarks,
    clearBook,
    loadingChapter,
    takeChapterPosition,
    openBook: openBookRaw,
    openBookAt: openBookAtRaw,
    openChapter,
    refreshBook,
    deleteBook,
  } = useBookshelf(shelfActions)
  // 成书编辑器的未保存草稿：切书/离开阅读前先确认，避免手改正文被静默丢弃。
  const composeDirtyRef = useRef(false)
  const composeMountedBookIdRef = useRef<string | null>(null)
  const handleComposeDirtyChange = useCallback((dirty: boolean) => {
    composeDirtyRef.current = dirty
  }, [])
  const confirmDiscardCompose = useCallback(async (): Promise<boolean> => {
    if (!composeDirtyRef.current) return true
    const discard = await confirmDialog({
      title: t('成书修改尚未保存'),
      message: t('成书编辑器里有还没保存的修改，离开会丢掉这些修改。继续？'),
      confirmLabel: t('丢弃修改并离开'),
      cancelLabel: t('继续编辑'),
      danger: true,
    })
    if (discard) composeDirtyRef.current = false
    return discard
  }, [])
  const openBook = useCallback(
    async (bookId: string): Promise<boolean> => {
      if (bookId !== composeMountedBookIdRef.current && !(await confirmDiscardCompose())) return false
      return openBookRaw(bookId)
    },
    [confirmDiscardCompose, openBookRaw],
  )
  const openBookAt = useCallback(
    async (bookId: string, chapterId?: string | null) => {
      if (bookId !== composeMountedBookIdRef.current && !(await confirmDiscardCompose())) return null
      return openBookAtRaw(bookId, chapterId)
    },
    [confirmDiscardCompose, openBookAtRaw],
  )
  const { appTheme, setAppTheme, readerStyle, setReaderStyle, updateReaderStyle } = useReaderStyle(book?.id ?? null)
  const [coreMode, setCoreMode] = useCoreMode()
  const { notes, allNotes, setNotes, setAllNotes, refreshNotes, resetNotes, patchNote } = useNoteStore()
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [planBook, setPlanBook] = useState<BookSummary | null>(null)
  const [planVersion, setPlanVersion] = useState(0)
  const [shelfSection, setShelfSection] = useState<ShelfSection>('home')
  const [returnBook, setReturnBook] = useState('')
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [textImport, setTextImport] = useState(false)
  const [mapQuery, setMapQuery] = useState('')
  const [booksLoaded, setBooksLoaded] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [bookTrashOpen, setBookTrashOpen] = useState(false)
  // 全局「?」快捷键帮助：任何视图都能打开（阅读器视图下由 App 统一持有，见 keydown effect）。
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [sidePanelCollapsed, setSidePanelCollapsed] = useState(loadSideCollapsed)
  const [sideWidth, setSideWidth] = useState(loadSideWidth)
  const [pendingGenerate, setPendingGenerate] = useState<{ fresh: boolean } | null>(null)
  const [deepParse, setDeepParse] = useState<{
    bookId: string
    title: string
    startedAt: number
    progress: DoclingProgressEvent | null
  } | null>(null)
  const [sampleBookId, setSampleBookId] = useState<string | null>(null)
  const sampleBook = useMemo(() => books.find((item) => item.title === SAMPLE_BOOK.title) ?? null, [books])
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [locked, setLocked] = useState(false)
  const [toast, setToast] = useToast()
  useEffect(() => {
    try {
      localStorage.setItem('reading-notes-side-collapsed', sidePanelCollapsed ? '1' : '0')
    } catch {
      // localStorage 不可用时只影响记忆。
    }
  }, [sidePanelCollapsed])

  useEffect(() => {
    try {
      localStorage.setItem('reading-notes-side-width', String(sideWidth))
    } catch {
      // localStorage 不可用时只影响记忆。
    }
  }, [sideWidth])

  const wideViewportRef = useRef(window.innerWidth > 1150)
  const autoCollapsedRef = useRef(false)

  useEffect(() => {
    /** 处理窗口尺寸变化事件。 */
    function onResize(): void {
      const wide = window.innerWidth > 1150
      if (wideViewportRef.current && !wide) {
        autoCollapsedRef.current = true
        setSidePanelCollapsed(true)
      } else if (!wideViewportRef.current && wide && autoCollapsedRef.current) {
        autoCollapsedRef.current = false
        setSidePanelCollapsed(false)
      }
      wideViewportRef.current = wide
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /** 开始拖拽调整侧边栏宽度。 */
  function startSideResize(event: React.PointerEvent<HTMLDivElement>): void {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = sideWidth
    /** 处理指针移动事件。 */
    function onMove(ev: PointerEvent): void {
      const next = Math.min(720, Math.max(340, startWidth - (ev.clientX - startX)))
      setSideWidth(next)
    }
    /** 处理指针抬起事件。 */
    function onUp(): void {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const applyReaderStyle = useCallback(
    (style: Partial<ReaderStyle>) => setReaderStyle((current) => ({ ...current, ...style })),
    [setReaderStyle],
  )
  const {
    generating,
    partial,
    error,
    generate,
    cancelGeneration,
    resetGeneration,
  } = useGeneration({
    chapterId: chapter?.id ?? null,
    bookId: book?.id ?? null,
    setNotes,
    setAllNotes,
    setChapter,
    setBooks,
    applyStyle: applyReaderStyle,
    notify: setToast,
  })
  const preflightKey = `reading-notes-preflight:${settings?.provider ?? 'demo'}:${
    settings?.notesModel || settings?.model || ''
  }:${settings?.generationMode ?? 'standard'}`
  const requestGenerate = useCallback(
    (fresh = false) => {
      if (!chapter) return
      if (settings?.demo) {
        void generate(fresh)
        return
      }
      try {
        if (sessionStorage.getItem(preflightKey) === '1') {
          void generate(fresh)
          return
        }
      } catch {
        // sessionStorage 不可用时仍然显示预检。
      }
      setPendingGenerate({ fresh })
    },
    [chapter, generate, preflightKey, settings?.demo],
  )

  const handleBooksChanged = useCallback(() => {
    void bridge
      .listBooks()
      .then(setBooks)
      // 书架事件触发的列表刷新失败：用户会一直看着旧列表且毫不知情，至少落日志（#14）。
      .catch((err: unknown) => {
        reportRendererError('books-list-refresh', err)
      })
  }, [setBooks])

  // 次要的书架列表刷新（后台排版/回收站变更）：失败至少落日志，不再静默丢掉（#14）。
  const refreshBooksQuietly = useCallback(() => {
    void bridge.listBooks().then(setBooks).catch((err: unknown) => {
      reportRendererError('books-list-refresh', err)
    })
  }, [setBooks])

  // 后台排版/读薄结束时同步书架总字数、已读字数和笔记数，避免切回书架看到旧数字。
  useEffect(() => {
    let timer: number | undefined
    /** 延迟合并刷新书籍列表，避免短时间内重复请求。 */
    const schedule = (): void => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(refreshBooksQuietly, 500)
    }
    const offFormatted = bridge.onChapterFormatted(schedule)
    const offGenerated = bridge.onGenerationDone(schedule)
    return () => {
      offFormatted()
      offGenerated()
      if (timer) window.clearTimeout(timer)
    }
  }, [refreshBooksQuietly])

  const finishOnboarding = useCallback(() => {
    try {
      localStorage.setItem('reading-notes-onboarding-done', '1')
    } catch {
      // 本地标记写入失败时，下次仍会显示引导。
    }
    setOnboardingOpen(false)
  }, [])

  /**
   * 「暂时收起」：只关掉本次，不落 done 标记。
   * Esc 用它 —— 引导只在「书架为空且未完成过」时出现，一旦关闭就被写标记、永久消失（新手体验 #1）。
   * × 与「跳过，先自己看看」仍走 `finishOnboarding`，那是用户看得见的主动放弃；
   * 键盘上的误按不该等价于放弃。
   */
  const dismissOnboarding = useCallback(() => setOnboardingOpen(false), [])

  // First launch starts in the interactive welcome view. The guide is still available in settings.

  const importSampleBook = useCallback(async (): Promise<string | null> => {
    const existing = books.find((item) => item.title === SAMPLE_BOOK.title)
    if (existing) {
      setSampleBookId(existing.id)
      return existing.id
    }
    const imported = await bridge.importText(SAMPLE_BOOK)
    setBooks((current) => [imported, ...current.filter((item) => item.id !== imported.id)])
    setSampleBookId(imported.id)
    return imported.id
  }, [books, setBooks])

  const backgroundViewRef = useRef<{ mainView: MainView; chapterId: string | null; bookId: string | null }>({
    mainView: 'reader',
    chapterId: null,
    bookId: null,
  })
  const { tasks: backgroundTasks, setTasks: setBackgroundTasks } = useTasks({
    notify: setToast,
    onBooksChanged: handleBooksChanged,
    /** 判断作业可见。 */
    isJobVisible: (job) => {
      const view = backgroundViewRef.current
      if (job.kind === 'compose') return view.mainView === 'compose' && view.bookId === job.bookId
      return view.mainView === 'reader' && view.chapterId === job.chapterId
    },
  })
  const {
    busy: formatBusy,
    error: formatError,
    note: formatNote,
    messages: formatMessages,
    formatCurrentChapter,
    resetChapterFormat,
    resetFormatState,
  } = useFormatPanel({
    chapterId: chapter?.id ?? null,
    setChapter,
    setStyle: setReaderStyle,
    notify: setToast,
  })
  const {
    translating,
    showTranslation,
    progress: translationProgress,
    hasTranslation,
    toggle: toggleTranslation,
    retranslate: retranslateChapter,
  } = useTranslation({ chapter, setChapter, notify: setToast })
  const {
    info: bookTranslation,
    running: bookTranslationRunning,
    progress: bookTranslationProgress,
    translateBook: translateWholeBook,
  } = useBookTranslation(book?.id ?? null, setToast)
  const {
    organizeOpen,
    setOrganizeOpen,
    chapterTrashOpen,
    setChapterTrashOpen,
    suggestions,
    classifyMode,
    classifyError,
    classifying,
    openOrganize,
    classifyChaptersForBook,
    applyChapterFlags,
    deleteChapterList,
    resetOrganize,
  } = useOrganize({ bookId: book?.id ?? null, refreshBook, notify: setToast })
  const {
    importing,
    importOpen,
    setImportOpen,
    mergeOpen,
    setMergeOpen,
    splitOpen,
    setSplitOpen,
    importFile,
    handleImported,
    handleOcrStarted,
    handleHighlightsImported,
    handleMerged,
    handleSplit,
  } = useImportFlow({
    bookId: book?.id ?? null,
    openBook,
    refreshBook,
    setBooks,
    setTasks: setBackgroundTasks,
    notify: setToast,
  })
  const {
    bookmarks,
    positionTarget,
    setPositionTarget,
    listen,
    setListen,
    marginQuote,
    setMarginQuote,
    focusNote,
    setFocusNote,
    setPendingNoteId,
    scrollTarget,
    setScrollTarget,
    sideTab,
    setSideTab,
    chatSeed,
    refreshBookmarks,
    createReaderMark,
    clearReaderMarks,
    deleteReaderMark,
    askAboutSelection,
    listenSelection,
    listenChapter,
    jumpToQuote,
    openNote,
    createReaderBookmark,
    deleteReaderBookmark,
    openBookmark,
  } = useReaderSession({
    book,
    chapter,
    chapters,
    notes,
    setReaderMarks,
    openChapter,
    notify: setToast,
  })

  useEffect(() => {
    if (!coreMode) return
    setSideTab((current) => (current === 'feynman' ? 'notes' : current))
  }, [coreMode, setSideTab])

  useEffect(() => {
    return bridge.onDoclingProgress((event) => {
      setDeepParse((current) => {
        if (!current) return current
        // 进度事件带 bookId 时按当前书过滤：后台另一本书的解析进度不能盖掉本书的展示。
        // payload 不带 bookId（旧事件）时保持原行为。
        if (event.bookId !== undefined && event.bookId !== current.bookId) return current
        return { ...current, progress: event }
      })
    })
  }, [])
  const { renameTarget, setRenameTarget, startRenameBook, startRenameChapter, startRenamePart, saveRename } =
    useRename({ bookId: book?.id ?? null, setBooks, setBook, setChapters, setChapter })
  const {
    settingsOpen,
    setSettingsOpen,
    searchOpen,
    setSearchOpen,
    mainView,
    setMainView,
    labMounted,
    composeMountedBookId,
    contentFocusId,
    setContentFocusId,
    openLab,
    openCompose,
    leaveReader: leaveReaderRaw,
  } = useViews({ bookId: book?.id ?? null, openBook, clearBook, resetGeneration, resetOrganize })
  useEffect(() => {
    composeMountedBookIdRef.current = composeMountedBookId
  }, [composeMountedBookId])
  const leaveReader = useCallback((): void => {
    void (async () => {
      if (!(await confirmDiscardCompose())) return
      leaveReaderRaw()
    })()
  }, [confirmDiscardCompose, leaveReaderRaw])
  // 写在后提交的 effect 里，而不是渲染函数体：渲染期写 ref 是渲染副作用，StrictMode
  // 双调用或并发渲染丢弃本次渲染时，ref 会留下没有提交的那一版视图状态，而
  // `isJobVisible` 用它判断「任务结果要不要弹提示」，判断错就会漏提示或误弹。
  // 不写依赖数组＝每次提交后同步一次，与原来「每次渲染都赋值」的语义一致；
  // 唯一读者 `isJobVisible` 只在 AI 任务事件回调里跑，事件最早也晚于本次提交的
  // effect 队列（同一 task 内同步执行，IPC 插不进来），首帧不会读到旧值。
  useEffect(() => {
    backgroundViewRef.current = {
      mainView,
      chapterId: chapter?.id ?? null,
      bookId: book?.id ?? null,
    }
  })
  const [manualReturn, setManualReturn] = useState<MainView>('reader')
  const [settingsFocusModels, setSettingsFocusModels] = useState(false)
  // 任务中心/工作台的「打开设置」按钮会发这个事件（见 lib/app-events）：深在组件树里的
  // 面板拿不到 setSettingsOpen，只能在这里订阅。focus === 'models' 时打开后滚动到模型区。
  useEffect(
    () =>
      onOpenSettings((detail) => {
        setSettingsFocusModels(detail.focus === 'models')
        setSettingsOpen(true)
      }),
    [setSettingsOpen],
  )
  const openSampleBook = useCallback(async (bookId?: string) => {
    const targetId = bookId ?? sampleBookId ?? sampleBook?.id
    if (!targetId) return
    // 打开失败时不能继续收尾：openBook 内部已 toast 错误，这里只要不再切视图、
    // 不 finishOnboarding，引导就留着，用户可以重试（#10）。
    const ok = await openBook(targetId)
    if (!ok) return
    setMainView('reader')
    finishOnboarding()
  }, [finishOnboarding, openBook, sampleBook, sampleBookId, setMainView])
  const openManual = useCallback(() => {
    setManualReturn(mainView === 'manual' ? 'reader' : mainView)
    setSettingsOpen(false)
    setMainView('manual')
  }, [mainView, setMainView, setSettingsOpen])
  const {
    expandingNoteId,
    setExpandingNoteId,
    createNote,
    saveTutorNote,
    saveLabReport,
    saveMarginNote,
    updateNote,
    removeNote,
    expandNote,
  } = useNoteActions({
    book,
    chapter,
    books,
    marginQuote,
    refreshNotes,
    patchNote,
    setNotes,
    setAllNotes,
    setChapter,
    setFocusNote,
    notify: setToast,
  })
  const { openRelatedNote, openSearchResult, openLibraryNote, openMapNote, openMapBook } = useNavigation({
    book,
    chapter,
    chapters,
    openBook,
    openBookAt,
    openChapter,
    setPendingNoteId,
    setFocusNote,
    setSearchOpen,
    setMainView,
    setContentFocusId,
    setScrollTarget,
    notify: setToast,
  })
  const [crossBookNotes, setCrossBookNotes] = useState<RelatedNote[]>([])
  const [readerFocus, setReaderFocus] = useState(false)
  const [labTool, setLabTool] = useState<LabToolId>('library-research')
  const [semanticTick, setSemanticTick] = useState(0)

  useEffect(() => {
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen((current) => !current)
        return
      }
      // 全局「?」快捷键帮助。阅读器视图有自己的帮助面板（`Reader` 里 ? → setHelpOpen），
      // 这里跳过它避免同时弹两个；其余视图（内容库 / 地图 / 笔记 / 工作台 / 统计 …）此前
      // 按 ? 完全没反应，现在统一到 App 级这同一个面板。
      if (event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]')) return
        if (shortcutsOpen) {
          event.preventDefault()
          setShortcutsOpen(false)
          return
        }
        if (mainView === 'reader') return
        // 别的弹窗（搜索、各对话框）开着时不抢 ?。
        if (document.querySelector('[aria-modal="true"]')) return
        event.preventDefault()
        setShortcutsOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mainView, shortcutsOpen])

  useEffect(() => bridge.onSemanticReady(() => setSemanticTick((value) => value + 1)), [])
  useEffect(() => bridge.onAppNotice((notice) => setToast(notice)), [])

  useEffect(() => {
    if (mainView !== 'reader' || !book) setReaderFocus(false)
  }, [book, mainView])

  const toggleReaderFocus = useCallback(() => setReaderFocus((value) => !value), [])

  const loadAppData = useCallback(async () => {
    // 四项互不依赖，放在同一个 Promise.all 里，少两次串行 IPC 往返。
    const [, , nextBooks, nextSettings] = await Promise.all([
      hydrateReadingStats(),
      hydratePreferences(),
      bridge.listBooks(),
      bridge.getSettings(),
    ])
    setBooks(nextBooks)
    setSettings(nextSettings)
    setBooksLoaded(true)
  }, [setBooks])

  useEffect(() => {
    void bridge
      .getAppInfo()
      .then((info) => {
        setAppInfo(info)
        if (info.settingsCorruptBackupPath) {
          setToast({
            kind: 'info',
            text: `${t('设置文件损坏，已恢复默认设置。原文件备份在')} ${info.settingsCorruptBackupPath}`,
          })
        }
        if (info.lockEnabled) {
          setLocked(true)
          setBooksLoaded(true)
          return
        }
        void loadAppData().catch((err: unknown) => {
          setToast({ kind: 'error', text: messageOf(err) })
          setBooksLoaded(true)
        })
      })
      .catch((err: unknown) => {
        setToast({ kind: 'error', text: messageOf(err) })
        void loadAppData().catch(() => setBooksLoaded(true))
      })
  }, [loadAppData, setToast])

  const unlockApp = useCallback(
    async (passcode: string): Promise<boolean> => {
      const ok = await bridge.verifyAppLock(passcode)
      if (!ok) return false
      await loadAppData()
      setLocked(false)
      return true
    },
    [loadAppData],
  )

  const resetChapterView = useCallback(() => {
    resetGeneration()
    resetFormatState()
    setExpandingNoteId(null)
    setPositionTarget(null)
    setReaderMarks([])
  }, [resetFormatState, resetGeneration, setPositionTarget, setReaderMarks])

  const resetBookView = useCallback(() => {
    resetOrganize()
  }, [resetOrganize])

  // 这些动作依赖 generation / format / notes / session，用 ref 交给 useBookshelf，避免 hook 初始化顺序耦合。
  // 同样写在提交后的 effect 里而不是渲染期：`useBookshelf` 没有任何 effect，`actions.current`
  // 只在它的 useCallback 内部被读（用户操作 / IPC 回来时才跑），首帧读不到旧值。
  useEffect(() => {
    shelfActions.current = {
      appTheme,
      refreshNotes,
      resetNotes,
      resetChapterView,
      resetBookView,
      setStyle: setReaderStyle,
      /** 刷新指定书籍的书签列表。 */
      refreshBookmarks: (bookId: string) => {
        void refreshBookmarks(bookId)
      },
      notify: setToast,
    }
  })

  const reparseBook = useCallback(async () => {
    if (!book) return
    const docling = book.format === 'pdf' ? await bridge.getDoclingStatus().catch(() => null) : null
    const result = await confirmOptionDialog({
      title: t('重新拆分章节'),
      message:
        t('重新拆分会用新的章节切分替换目录。已有笔记会先按原文引用、再按章节标题重新归属；匹配不上的笔记会保留，但不再显示在章节里。继续？'),
      confirmLabel: t('继续拆分'),
      danger: true,
      checkboxLabel: t('忽略参考文献 / 注释 / 索引'),
      checkboxDefault: false,
      ...(book.format === 'pdf' && docling?.available
        ? {
            secondCheckboxLabel: t('使用 Docling 深度解析（较慢，版面和图片更完整）'),
            secondCheckboxDefault: false,
          }
        : {}),
    })
    if (!result.confirmed) return
    const deep = result.secondChecked
    if (deep) {
      setDeepParse({ bookId: book.id, title: book.title, startedAt: Date.now(), progress: null })
    }
    try {
      const updated = await bridge.reparseBook(book.id, {
        skipReferences: result.checked,
        deepPdf: deep,
      })
      setBooks((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      await openBook(updated.id)
      setToast({
        kind: 'info',
        text: result.checked
          ? t('已重新拆分章节并忽略参考文献，笔记已尽量保留。')
          : t('已重新拆分章节，笔记已尽量保留。'),
      })
    } catch (err) {
      setToast({ kind: 'error', text: messageOf(err) })
    } finally {
      if (deep) setDeepParse(null)
    }
  }, [book, openBook])

  const changeAppTheme = useCallback((theme: ReaderStyle['theme']) => {
    setAppTheme(theme)
    setReaderStyle((current) => ({ ...current, theme }))
  }, [])

  const chapterTitles = useMemo(
    () => Object.fromEntries(chapters.map((item) => [item.id, item.title])) as Record<string, string>,
    [chapters],
  )
  const visibleChapters = useMemo(() => chapters.filter((item) => !item.hidden), [chapters])
  const chapterPosition = useMemo(
    () => visibleChapters.findIndex((item) => item.id === chapter?.id),
    [chapter?.id, visibleChapters],
  )
  const goToAdjacentChapter = useCallback(
    (offset: number) => {
      if (!book) return
      const next = visibleChapters[chapterPosition + offset]
      if (next) void openChapter(book.id, next, chapters)
    },
    [book, chapterPosition, chapters, openChapter, visibleChapters],
  )
  const goPrevChapter = useCallback(() => goToAdjacentChapter(-1), [goToAdjacentChapter])
  const goNextChapter = useCallback(() => goToAdjacentChapter(1), [goToAdjacentChapter])
  const {
    shareTarget,
    setShareTarget,
    xhsTarget,
    setXhsTarget,
    shareNote,
    shareLibraryNote,
    shareDeck,
    shareQuote,
    shareCurrentBook,
    openChapterXhs,
    openBookXhs,
  } = useShare({ book, chapter, chapters, chapterTitles, notify: setToast })

  const noteCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const note of allNotes) {
      if (note.chapterId) counts[note.chapterId] = (counts[note.chapterId] ?? 0) + 1
    }
    return counts
  }, [allNotes])

  const noteTags = useMemo(
    () =>
      Array.from(
        new Set(
          notes
            .filter((note) => note.kind !== 'condensed' && note.kind !== 'summary' && note.kind !== 'question')
            .flatMap((note) => note.tags),
        ),
      ).slice(0, 12),
    [notes],
  )

  const relatedQuery = useMemo(() => {
    const cards = notes
      .filter((note) => note.kind === 'point' || note.kind === 'claim')
      .map((note) => `${note.title}\n${note.content}`)
    // 读薄稿是整章改写，不是知识点；回声只用卡片作为查询依据。
    return cards.join('\n').slice(0, 1800)
  }, [notes])

  const echoExcerpt = useMemo(
    () =>
      notes
        .filter((note) => note.kind === 'point' || note.kind === 'claim')
        .map((note) => `**${note.title}**\n${note.content}`)
        .join('\n\n'),
    [notes],
  )

  useEffect(() => {
    if (!book || notes.length === 0) {
      setCrossBookNotes([])
      return
    }
    let cancelled = false
    void bridge
      .listRelatedNotes(book.id, noteTags, relatedQuery)
      .then((items) => {
        if (!cancelled) setCrossBookNotes(items)
      })
      .catch((err: unknown) => {
        // 跨书关联读不到时列表会显示为空：不留日志的话，与「真的没有关联笔记」无法区分（#14）。
        reportRendererError('related-notes-refresh', err)
        if (!cancelled) setCrossBookNotes([])
      })
    return () => {
      cancelled = true
    }
  }, [book?.id, noteTags, relatedQuery, semanticTick])

  /** 执行搜索面板中的命令。 */
  function runSearchCommand(action: SearchCommandId): void {
    switch (action) {
      case 'library':
        leaveReader()
        break
      case 'reader':
        setMainView('reader')
        break
      case 'notes':
        setMainView('notes')
        break
      case 'content':
        setContentFocusId(null)
        setMainView('content')
        break
      case 'compose':
        if (book) void openCompose(book.id)
        break
      case 'map':
        setMainView('map')
        break
      case 'lab':
        setLabTool('library-research')
        openLab()
        break
      case 'stats':
        setMainView('stats')
        break
      case 'weekly':
        setMainView('weekly')
        break
      case 'settings':
        setSettingsOpen(true)
        break
      case 'import':
        setImportOpen(true)
        break
      case 'manual':
        openManual()
        break
    }
  }

  const reading = mainView === 'reader' && Boolean(book)
  /** 切换到指定的书架分区。 */
  const showSection = (section: ShelfSection): void => {
    setReturnBook(reading && book ? book.id : '')
    setShelfSection(section)
    leaveReader()
  }
  const viewProps = { BookCompose, BookTrashDialog, ChapterTrashDialog, ChatPanel, ContentView, FeynmanPanel, FormatPanel, GenerationPreflight, ImportDialog, KnowledgeMap, LabView, Library, ListenPanel, ManualView, MarginNoteDialog, MergeBooksDialog, NotesLibrary, NotesPanel, OnboardingDialog, OrganizeDialog, Reader, ReadingPlanDialog, RenameDialog, SearchDialog, SettingsDialog, ShareDialog, SplitBookDialog, StatsView, WeeklyReviewsView, XhsCarouselDialog, allNotes, appInfo, appTheme, applyChapterFlags, applyReaderStyle, askAboutSelection, backgroundTasks, book, bookTranslation, bookTranslationProgress, bookTranslationRunning, bookTrashOpen, bookmarks, books, booksLoaded, cancelGeneration, changeAppTheme, chapter, chapterPosition, chapterTitles, chapterTrashOpen, chapters, chatSeed, classifyChaptersForBook, classifyError, classifyMode, classifying, clearReaderMarks, composeMountedBookId, contentFocusId, coreMode, createNote, createReaderBookmark, createReaderMark, crossBookNotes, deepParse, deleteBook, deleteChapterList, deleteReaderBookmark, deleteReaderMark, dismissOnboarding, echoExcerpt, error, expandNote, expandingNoteId, finishOnboarding, focusNote, formatBusy, formatCurrentChapter, formatError, formatMessages, formatNote, generate, generating, goNextChapter, goPrevChapter, handleComposeDirtyChange, handleHighlightsImported, handleImported, handleMerged, handleOcrStarted, handleSplit, hasTranslation, importFile, importOpen, importSampleBook, importing, jumpToQuote, labMounted, labTool, listen, listenChapter, listenSelection, loadingChapter, locked, mainView, manualReturn, mapQuery, marginQuote, mergeOpen, noteCounts, notes, onboardingOpen, openBook, openBookAt, openBookXhs, openBookmark, openChapter, openChapterXhs, openCompose, openLab, openLibraryNote, openManual, openMapBook, openMapNote, openNote, openOrganize, openRelatedNote, openSampleBook, openSearchResult, organizeOpen, partial, pendingGenerate, planBook, planVersion, positionTarget, preflightKey, railCollapsed, readerFocus, readerMarks, readerStyle, reading, refreshBook, refreshBooksQuietly, removeNote, renameTarget, reparseBook, requestGenerate, resetChapterFormat, retranslateChapter, returnBook, runSearchCommand, sampleBook, sampleBookId, saveLabReport, saveMarginNote, saveRename, saveTutorNote, scrollTarget, searchOpen, setBackgroundTasks, setBookTrashOpen, setBooks, setChapterTrashOpen, setContentFocusId, setCoreMode, setImportOpen, setLabTool, setListen, setMainView, setMapQuery, setMarginQuote, setMergeOpen, setOnboardingOpen, setOrganizeOpen, setPendingGenerate, setPlanBook, setPlanVersion, setRailCollapsed, setReaderFocus, setRenameTarget, setSearchOpen, setSettings, setSettingsFocusModels, setSettingsOpen, setShareTarget, setShortcutsOpen, setSidePanelCollapsed, setSideTab, setSideWidth, setSplitOpen, setTextImport, setToast, setXhsTarget, settings, settingsFocusModels, settingsOpen, shareCurrentBook, shareDeck, shareLibraryNote, shareNote, shareQuote, shareTarget, shelfSection, shortcutsOpen, showSection, showTranslation, sidePanelCollapsed, sideTab, sideWidth, splitOpen, startRenameBook, startRenameChapter, startRenamePart, startSideResize, suggestions, takeChapterPosition, textImport, toast, toggleReaderFocus, toggleTranslation, translateWholeBook, translating, translationProgress, unlockApp, updateNote, updateReaderStyle, visibleChapters, xhsTarget }
  return <AppView vm={viewProps} />

}
