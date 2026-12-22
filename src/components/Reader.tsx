import { createReaderPodcastActions } from './reader-podcast-actions.js'
import { createReaderTextActions } from './reader-text-actions.js'
import { ReaderView } from './ReaderView.js'





import { bridge } from '../lib/bridge.js'
import {  lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type JSX } from 'react'

import type {
  BookTranslationInfo,
  BookTranslationProgress,
  ChapterContent,
  ReaderMark,
  ReaderMarkStyle,
  ReaderStyle,
  RelatedNote,
} from '../../shared/types.js'
import {
  TOOLBAR_EDGE_PADDING,
  TOOLBAR_HALF_WIDTH,
  TOOLBAR_TOP_PADDING,
  buildQuoteIndex,
  findQuoteInIndex,
  findQuoteRange,
  htmlCharCount,
  stripDuplicateTitle } from '../lib/reader-content.js'



import { t, useLocale } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { enhanceCodeBlocks, handleCodeAssistClick, handleCodeBlockClick } from '../lib/enhance-code-blocks.js'
import { enhanceImages, handleImageCopyClick, handleImageUnderstandClick } from '../lib/enhance-images.js'
import { getAutoNext, getDailyGoal, setAutoNext as setAutoNextPreference, subscribePreferences } from '../lib/preferences.js'
import { addReadingSeconds, getReadingSummary } from '../lib/reading-stats.js'
import { focusSentenceAt, unwrapSentences, wrapSentences } from '../lib/sentence-focus.js'
import { confirmDialog } from './ConfirmDialog.js'
import type { ListenPodcastContext, ListenPodcastEpisode } from './ListenPanel.js'

import {  useBookPodcast } from '../hooks/useBookPodcast.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'

interface ReaderProps {
  chapter: ChapterContent | null
  loading: boolean
  takeChapterPosition(chapterId: string): number | undefined
  style: ReaderStyle
  bookTitle: string
  bookAuthor: string
  scrollTarget: { quote: string; key: number } | null
  echoes: RelatedNote[]
  excerpt: string
  translatedText: string | null
  translatedHtml: string | null
  hasTranslation: boolean
  showTranslation: boolean
  translationBusy: boolean
  translationProgress: { done: number; total: number } | null
  onToggleTranslation(): void
  onRetranslateTranslation(): void
  bookForeign: boolean
  bookTranslation: BookTranslationInfo | null
  bookTranslationRunning: boolean
  bookTranslationProgress: BookTranslationProgress | null
  onTranslateBook(): void
  marks: ReaderMark[]
  onCreateMark(style: ReaderMarkStyle, text: string, startOffset?: number): void
  onClearMarks(ids: string[]): void
  onOpenFormat(): void
  onOpenEcho(echo: RelatedNote): void
  onListen(): void
  onRenameChapter(): void
  onExcerpt?(text: string): void
  onMarginNote(text: string): void
  onAsk(text: string, intent?: string): void
  onExplore?(term: string): void
  onShareQuote(text: string): void
  onListenSelection(text: string): void
  onOpenXhs(): void
  positionTarget: { chapterId: string; ratio: number; key: number } | null
  onCreateBookmark(input: {
    bookId: string
    chapterId: string
    scrollRatio: number
    scrollTop: number
    label: string
    quote: string | null
  }): void
  pdfBookId?: string
  pdfBookTitle?: string
  chapterIndex?: number
  chapterTotal?: number
  onPrevChapter?(): void
  onNextChapter?(): void
  onAdjustStyle?(patch: Partial<ReaderStyle>): void
  focusMode?: boolean
  onToggleFocus?(): void
  onSaveSummary?(title: string, markdown: string): Promise<void>
  onNotify?(toast: { kind: 'error' | 'info'; text: string; action?: { label: string; onClick(): void } }): void
  /** 重新拆分全书章节；只在章节头「更多」里给，不占顶栏（见 plan/first-time-user-audit.md #6）。 */
  onReparseBook?(): void
}

/** 旧版本解析出的章节会把标题重复放进正文；渲染时去掉与章节标题相同的前导标题文本。 */


const CitationDialog = lazy(async () => ({ default: (await import('./CitationDialog.js')).CitationDialog }))
const CodeReviewDialog = lazy(async () => ({ default: (await import('./CodeReviewDialog.js')).CodeReviewDialog }))
const EchoDialog = lazy(async () => ({ default: (await import('./EchoDialog.js')).EchoDialog }))
const GenerationPreflight = lazy(async () => ({ default: (await import('./GenerationPreflight.js')).GenerationPreflight }))
const ListenPanel = lazy(async () => ({ default: (await import('./ListenPanel.js')).ListenPanel }))
const PdfOriginalView = lazy(async () => ({ default: (await import('./PdfOriginalView.js')).PdfOriginalView }))
const ReadingSummaryDialog = lazy(async () => ({ default: (await import('./ReadingSummaryDialog.js')).ReadingSummaryDialog }))
const TextDiffDialog = lazy(async () => ({ default: (await import('./TextDiffDialog.js')).TextDiffDialog }))

/** 渲染阅读器组件。 */
export function Reader({
  chapter,
  loading,
  takeChapterPosition,
  style,
  bookTitle,
  bookAuthor,
  scrollTarget,
  echoes,
  excerpt,
  translatedText,
  translatedHtml,
  hasTranslation,
  showTranslation,
  translationBusy,
  translationProgress,
  onToggleTranslation,
  onRetranslateTranslation,
  bookForeign,
  bookTranslation,
  bookTranslationRunning,
  bookTranslationProgress,
  onTranslateBook,
  marks,
  onCreateMark,
  onClearMarks,
  onOpenFormat,
  onOpenEcho,
  onListen,
  onRenameChapter,
  onExcerpt,
  onMarginNote,
  onAsk,
  onExplore,
  onShareQuote,
  onListenSelection,
  onOpenXhs,
  positionTarget,
  onCreateBookmark,
  pdfBookId,
  pdfBookTitle,
  chapterIndex,
  chapterTotal,
  onPrevChapter,
  onNextChapter,
  onAdjustStyle,
  focusMode = false,
  onToggleFocus,
  onSaveSummary,
  onNotify,
  onReparseBook,
}: ReaderProps): JSX.Element {
  const locale = useLocale()
  const containerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const positionTimerRef = useRef<number | null>(null)
  const progressTimerRef = useRef<number | null>(null)
  const latestProgressRef = useRef(0)
  const pendingRatioRef = useRef<number | null>(null)
  const restoringRef = useRef(false)
  const [selection, setSelection] = useState<string>('')
  const [toolbar, setToolbar] = useState<{ x: number; y: number; startOffset: number } | null>(null)
  const [echoOpen, setEchoOpen] = useState(false)
  const [pdfOpen, setPdfOpen] = useState(false)
  const [linkCopied, setLinkCopied] = useState(false)
  const [fullCopied, setFullCopied] = useState(false)
  const [readProgress, setReadProgress] = useState(0)
  const progressFillRef = useRef<HTMLSpanElement | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  const autoNext = useSyncExternalStore(subscribePreferences, getAutoNext, getAutoNext)
  const dailyGoal = useSyncExternalStore(subscribePreferences, getDailyGoal, getDailyGoal)
  const [celebration, setCelebration] = useState<string | null>(null)
  const celebrationTimerRef = useRef<number | null>(null)
  const [countdown, setCountdown] = useState<number | null>(null)
  const autoNextSuppressed = useRef(false)
  const bookmarkRef = useRef<() => void>(() => undefined)
  const lastActivityRef = useRef(Date.now())
  const sessionSecondsRef = useRef(0)
  const sessionBookRef = useRef<string | null>(null)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [citationOpen, setCitationOpen] = useState(false)
  const [sentenceFocus, setSentenceFocus] = useState(false)
  const [summaryMinutes, setSummaryMinutes] = useState(1)
  const [moreOpen, setMoreOpen] = useState(false)
  const [localHtml, setLocalHtml] = useState<string | null>(null)
  // —— 播客升级（v0.3）：本章双人播客入口（预检 → runLab → ListenPanel 播客视图）与整本书播客化 ——
  const [podcastBusy, setPodcastBusy] = useState(false)
  const [podcastError, setPodcastError] = useState<string | null>(null)
  const [podcastPreflight, setPodcastPreflight] = useState<{
    chars: number
    model: string
    provider: string
    mode: 'fast' | 'standard' | 'deep'
    pricing?: { inputPerMTokens: number; outputPerMTokens: number } | null
  } | null>(null)
  const [podcastPanel, setPodcastPanel] = useState<{
    title: string
    text: string
    context: ListenPodcastContext
    episodes?: ListenPodcastEpisode[]
  } | null>(null)
  const [bookDialog, setBookDialog] = useState<{ chapters: number; tokens: string; cost: string } | null>(null)
  const [bookDialogBusy, setBookDialogBusy] = useState(false)
  const helpDialogRef = useDialogFocus<HTMLDivElement>(helpOpen, () => setHelpOpen(false), 'button')
  const helpOverlayClose = useOverlayClose(() => setHelpOpen(false))
  /** 关闭书籍对话框。 */
  const closeBookDialog = (): void => {
    if (!bookDialogBusy) setBookDialog(null)
  }
  const bookDialogRef = useDialogFocus<HTMLDivElement>(Boolean(bookDialog), closeBookDialog, 'button')
  const bookOverlayClose = useOverlayClose(closeBookDialog)
  const bookPodcast = useBookPodcast({
    notify: (toast) => onNotify?.(toast),
    onDone: (event) => void applyBookRunDone(event),
  })
  /**
   * 识图、讲解代码、保存正文、撤销、应用修复都是长耗时异步任务，回来时用户可能已经切走章节。
   * 这里记录当前章节 id，只有结果仍属于当前章节时才允许写进 localHtml，
   * 否则会把上一章的正文渲染到新章节上（或撤销掉错误章节的修改）。
   */
  const chapterIdRef = useRef<string | null>(null)
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步。
  useEffect(() => {
    chapterIdRef.current = chapter?.id ?? null
  })
  /**
   * 进入编辑那一刻的正文快照：Esc /「取消」退出前与当前 DOM 比对，
   * 有改动就先确认再退出，避免 key 重挂载把未保存的编辑静默丢掉（#2）。
   */
  const editSnapshotRef = useRef<string | null>(null)
  /** 应用章节HTML。 */
  function applyChapterHtml(ownerId: string, next: string | null | undefined): void {
    if (!next || chapterIdRef.current !== ownerId) return
    setLocalHtml(next)
  }
  const [understandingImages, setUnderstandingImages] = useState(false)
  const [imageStatus, setImageStatus] = useState<string | null>(null)
  const [imageStatusError, setImageStatusError] = useState(false)
  const understandingRef = useRef(false)
  const codeAssistRef = useRef(false)
  const [editing, setEditing] = useState(false)
  const [savingBody, setSavingBody] = useState(false)
  const [pendingFix, setPendingFix] = useState<{ code: string; fixed: string; model: string } | null>(null)
  const [codeReview, setCodeReview] = useState<{
    open: boolean
    loading: boolean
    code: string
    language: string
    review: string
    error: string | null
    model: string
  } | null>(null)
  const moreRef = useRef<HTMLDivElement | null>(null)
  /**
   * 章节头「听」下拉用原生 details：浏览器不会在选中项、Esc 或点外部时自动收起，
   * 打开后菜单会一直浮在正文上（合并前是两个按钮，不存在这个问题）。
   * 这里补一个受控的关闭：记录 open 状态，点外部 / Esc / 选中某项都收起。
   */
  const listenMenuRef = useRef<HTMLDetailsElement | null>(null)
  const [listenMenuOpen, setListenMenuOpen] = useState(false)
  /** 关闭听读菜单。 */
  function closeListenMenu(): void {
    if (listenMenuRef.current) listenMenuRef.current.open = false
    setListenMenuOpen(false)
  }

  useEffect(() => {
    if (!listenMenuOpen) return
    /** 处理指针按下事件。 */
    function onPointerDown(event: PointerEvent): void {
      if (!listenMenuRef.current?.contains(event.target as Node)) closeListenMenu()
    }
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') closeListenMenu()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [listenMenuOpen])

  useEffect(() => {
    if (!moreOpen) return
    /** 处理指针按下事件。 */
    function onPointerDown(event: PointerEvent): void {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') setMoreOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreOpen])

  useEffect(() => {
    /** 记录最近阅读活动时间。 */
    const mark = (): void => {
      lastActivityRef.current = Date.now()
    }
    window.addEventListener('pointerdown', mark, { passive: true })
    window.addEventListener('keydown', mark)
    window.addEventListener('wheel', mark, { passive: true })
    window.addEventListener('touchstart', mark, { passive: true })
    window.addEventListener('scroll', mark, { passive: true, capture: true })
    return () => {
      window.removeEventListener('pointerdown', mark)
      window.removeEventListener('keydown', mark)
      window.removeEventListener('wheel', mark)
      window.removeEventListener('touchstart', mark)
      window.removeEventListener('scroll', mark, { capture: true })
    }
  }, [])

  useEffect(() => {
    if (!chapter?.bookId || sessionBookRef.current === chapter.bookId) return
    sessionBookRef.current = chapter.bookId
    sessionSecondsRef.current = 0
  }, [chapter?.bookId])

  useEffect(() => {
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return
      // 弹窗打开时不再响应阅读器快捷键：帮助/整本播客弹层之上按 j/k 不能偷偷翻页或加书签。
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        if (helpOpen && event.key === '?') {
          event.preventDefault()
          setHelpOpen(false)
        }
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'k' || event.key === 'K') {
        event.preventDefault()
        void navigateChapter(onPrevChapter)
      } else if (event.key === 'ArrowRight' || event.key === 'j' || event.key === 'J') {
        event.preventDefault()
        void navigateChapter(onNextChapter)
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault()
        onToggleFocus?.()
      } else if (event.key === 'b' || event.key === 'B') {
        event.preventDefault()
        bookmarkRef.current()
      } else if (event.key === '?') {
        event.preventDefault()
        setHelpOpen((value) => !value)
      } else if (event.key === 'g') {
        event.preventDefault()
        containerRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
      } else if (event.key === 'G') {
        event.preventDefault()
        const root = containerRef.current
        if (root) root.scrollTo({ top: root.scrollHeight, behavior: 'smooth' })
      } else if (event.key === 'Escape') {
        if (helpOpen) {
          event.preventDefault()
          setHelpOpen(false)
          return
        }
        if (focusMode) {
          event.preventDefault()
          onToggleFocus?.()
          return
        }
        setSelection('')
        setToolbar(null)
        setEchoOpen(false)
        setPdfOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bookDialog, editing, focusMode, helpOpen, onNextChapter, onPrevChapter, onToggleFocus])
  const html = useMemo(() => {
    const source = localHtml ?? chapter?.formattedHtml ?? chapter?.html
    return source ? stripDuplicateTitle(source, chapter?.title ?? '') : null
  }, [localHtml, chapter?.formattedHtml, chapter?.html, chapter?.title])

  const imageCount = useMemo(() => (html?.match(/<img\b/gi) ?? []).length, [html])

  // 纯文本章节的分段/页码标记只在章节正文变化时算一次；高亮、选区和侧栏状态变化引发的重渲染
  // 不再对整章文本反复 split + 正则扫描。
  const plainBlocks = useMemo(() => {
    if (!chapter?.text) return []
    return chapter.text.split(/\n{2,}/).map((paragraph) => {
      const marker = paragraph.match(/^\[第 (\d+) 页\]\n?/)
      return marker
        ? { page: marker[1] ?? '', text: paragraph.slice(marker[0].length) }
        : { page: null, text: paragraph }
    })
  }, [chapter?.text])

  const translatedBlocks = useMemo(
    () => (translatedText ?? '').split(/\n{2,}/),
    [translatedText],
  )

  const { understandImages, copyFullText, copyDeepLink, runCodeAssist } = createReaderTextActions({ applyChapterHtml, chapter, chapterIdRef, codeAssistRef, containerRef, onNotify, setCodeReview, setFullCopied, setImageStatus, setImageStatusError, setLinkCopied, setPendingFix, setUnderstandingImages, understandingRef })

  const pdfPage = useMemo(() => {
    const match = chapter?.text.match(/\[第 (\d+) 页\]/)
    return match ? Math.max(1, Number(match[1])) : 1
  }, [chapter?.text])

  const contentStyle: CSSProperties = {
    fontFamily:
      style.fontFamily === 'sans'
        ? '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
        : '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif',
    fontSize: `${style.fontSize}px`,
    lineHeight: style.lineHeight,
    letterSpacing: `${style.letterSpacing}px`,
    fontWeight: style.fontWeight,
    '--reader-indent': style.indent ? '2em' : '0',
    '--reader-paragraph-gap': `${style.paragraphSpacing}em`,
  } as CSSProperties

  // 译文和原文长度不同，切换视图时字数与预计时间要跟着当前显示的内容走。
  // 渲染用的是 `translatedHtml ?? translatedText`，所以字数必须按同一顺序取值：只看
  // `translatedText` 时，有格式化译文（`translatedHtml`）而纯文本为空的情况下会回落到
  // 原文 `chapter.chars`，头部字数/预计时间与正文对不上（见 #56）。
  const displayChars = useMemo(() => {
    if (!showTranslation) return chapter?.chars ?? 0
    if (translatedHtml) return htmlCharCount(translatedHtml)
    if (translatedText) return translatedText.replace(/\s+/g, ' ').trim().length
    return chapter?.chars ?? 0
  }, [showTranslation, translatedHtml, translatedText, chapter?.chars])

  const selectedMarks = useMemo(() => {
    const selected = selection.replace(/\s+/g, '')
    if (selected.length < 4) return []
    return marks.filter((mark) => {
      const quote = mark.quote.replace(/\s+/g, '')
      if (mark.startOffset != null && toolbar) {
        const delta = toolbar.startOffset - mark.startOffset
        return delta >= 0 ? quote.startsWith(selected, delta) : selected.startsWith(quote, -delta)
      }
      return quote.includes(selected) || selected.includes(quote)
    })
  }, [marks, selection, toolbar])

  useEffect(() => {
    setSelection('')
    setToolbar(null)
    setEchoOpen(false)
    setPdfOpen(false)
    closeListenMenu()
  }, [chapter?.id])

  useEffect(() => {
    setLocalHtml(null)
    setImageStatus(null)
    setImageStatusError(false)
    setEditing(false)
  }, [chapter?.id, chapter?.formattedHtml])

  // 正文 HTML 是原生节点；在 DOM 层补上代码块的语言标签、折叠和复制。
  useEffect(() => {
    const root = containerRef.current
    if (!root || editing) return
    /** 增强章节正文中的代码块与图片交互。 */
    const enhance = (): void => {
      enhanceCodeBlocks(root)
      enhanceImages(root)
    }
    enhance()
    const observer = new MutationObserver(enhance)
    observer.observe(root, { childList: true, subtree: true })
    /** 处理点击事件。 */
    const onClick = (event: MouseEvent): void => {
      const codeAssist = handleCodeAssistClick(event, root)
      if (codeAssist) {
        void runCodeAssist(codeAssist)
        return
      }
      if (handleCodeBlockClick(event, root)) return
      const imageSrc = handleImageUnderstandClick(event, root)
      if (imageSrc) {
        void understandImages(imageSrc)
        return
      }
      handleImageCopyClick(event, root)
    }
    root.addEventListener('click', onClick)
    return () => {
      observer.disconnect()
      root.removeEventListener('click', onClick)
    }
  }, [chapter?.id, locale, showTranslation, editing])

  // 逐句专注：把纯文本段落拆成句子，点击某句时只保留这一句。
  useEffect(() => {
    const root = containerRef.current
    if (!root || !sentenceFocus || editing) return
    wrapSentences(root)
    /** 处理点击事件。 */
    const onClick = (event: MouseEvent): void => {
      if (focusSentenceAt(event, root)) event.stopPropagation()
    }
    root.addEventListener('click', onClick, true)
    return () => {
      root.removeEventListener('click', onClick, true)
      unwrapSentences(root)
    }
  }, [chapter?.id, locale, sentenceFocus, showTranslation, editing])

  // Resolve the saved offset before revealing the page. A late image may resize
  // the article, but it must never pull a reader back after they have scrolled.
  useLayoutEffect(() => {
    const root = containerRef.current
    const article = root?.querySelector('article')
    if (!root || !article || !chapter || loading) return
    let cancelled = false
    let observer: ResizeObserver | undefined
    let appliedTop = 0
    let stopTimer: number | undefined
    let frame: number | undefined
    if (progressTimerRef.current !== null) {
      window.clearTimeout(progressTimerRef.current)
      progressTimerRef.current = null
    }
    /** 按已保存进度恢复阅读位置。 */
    const restore = (ratio: number): void => {
      if (cancelled) return
      /** 恢复滚动位置并在完成后解除恢复标记。 */
      const place = () => {
        restoringRef.current = true
        root.scrollTop = ratio * Math.max(0, root.scrollHeight - root.clientHeight)
        appliedTop = root.scrollTop
        paintProgress(ratio)
        if (frame !== undefined) cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => { restoringRef.current = false })
      }
      place()
      article.style.visibility = ''
      if (ratio <= 0 || !article.querySelector('img')) return
      const initialWidth = article.clientWidth
      observer = new ResizeObserver(() => {
        if (cancelled || article.clientWidth !== initialWidth || Math.abs(root.scrollTop - appliedTop) > 1) {
          observer?.disconnect()
          return
        }
        place()
      })
      observer.observe(article)
      stopTimer = window.setTimeout(() => observer?.disconnect(), 2000)
    }
    const saved = takeChapterPosition(chapter.id)
    if (positionTarget?.chapterId === chapter.id) {
      restore(positionTarget.ratio)
    } else if (saved !== undefined) {
      restore(saved)
    } else {
      article.style.visibility = 'hidden'
      void bridge.getReadingPosition(chapter.id).then(
        position => restore(position?.scrollRatio ?? 0),
        () => restore(0),
      )
    }
    return () => {
      cancelled = true
      restoringRef.current = false
      article.style.visibility = ''
      observer?.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
      window.clearTimeout(stopTimer)
    }
  }, [chapter?.id, loading, takeChapterPosition, positionTarget?.chapterId, positionTarget?.key, positionTarget?.ratio])

  /** 切换翻译视图。 */
  function toggleTranslationView(): void {
    const root = containerRef.current
    if (root) {
      const max = Math.max(0, root.scrollHeight - root.clientHeight)
      pendingRatioRef.current = max > 0 ? root.scrollTop / max : 0
    }
    onToggleTranslation()
  }

  useEffect(() => {
    const ratio = pendingRatioRef.current
    if (ratio === null) return
    pendingRatioRef.current = null
    const root = containerRef.current
    if (!root) return
    const frame = window.requestAnimationFrame(() => {
      const max = Math.max(0, root.scrollHeight - root.clientHeight)
      root.scrollTop = Math.max(0, Math.min(max, ratio * max))
    })
    return () => window.cancelAnimationFrame(frame)
  }, [showTranslation])

  /** 绘制进度。 */
  function paintProgress(ratio: number): void {
    if (progressFillRef.current) {
      progressFillRef.current.style.transform = `scaleX(${Math.max(0, Math.min(1, ratio))})`
    }
    // 进度条通过 DOM 直接更新；只有接近底部/离开底部时才触发整章重渲染，
    // 避免长章节滚动时每秒十次协调整棵正文树。
    const wasNearEnd = readProgress >= 0.995
    const isNearEnd = ratio >= 0.995
    if (wasNearEnd !== isNearEnd) setReadProgress(ratio)
  }

  /** 处理阅读器滚动。 */
  function handleReaderScroll(): void {
    setToolbar((current) => (current ? null : current))
    const root = containerRef.current
    if (!root || !chapter || loading || restoringRef.current) return
    if (positionTimerRef.current) window.clearTimeout(positionTimerRef.current)
    const max = Math.max(0, root.scrollHeight - root.clientHeight)
    const scrollTop = root.scrollTop
    const ratio = max > 0 ? scrollTop / max : 0
    // 滚动事件非常密集；进度条只需要约 10fps，避免整章反复重渲染。
    latestProgressRef.current = ratio
    if (progressTimerRef.current === null) {
      progressTimerRef.current = window.setTimeout(() => {
        progressTimerRef.current = null
        paintProgress(latestProgressRef.current)
      }, 100)
    }
    const bookId = chapter.bookId
    const chapterId = chapter.id
    positionTimerRef.current = window.setTimeout(() => {
      void bridge
        .saveReadingPosition({ bookId, chapterId, scrollRatio: ratio, scrollTop })
        .catch(() => undefined)
    }, 350)
  }

  /** 在当前阅读位置保存书签。 */
  function bookmarkHere(): void {
    const root = containerRef.current
    if (!root || !chapter) return
    const max = Math.max(0, root.scrollHeight - root.clientHeight)
    const ratio = max > 0 ? root.scrollTop / max : 0
    onCreateBookmark({
      bookId: chapter.bookId,
      chapterId: chapter.id,
      scrollRatio: ratio,
      scrollTop: root.scrollTop,
      label: `${chapter.title} · ${Math.round(ratio * 100)}%`,
      quote: selection.trim() || null,
    })
  }

  // 渲染期写 ref 属于渲染副作用：并发渲染下这次渲染可能被丢弃/重放，keydown 监听里的
  // `bookmarkRef.current()` 就会拿到被丢弃那次的闭包（过期的 selection/chapter），按 `b`
  // 会把书签建错位置。改在每次提交后同步（无依赖数组 = 每次 render 后都跑）（#126）。
  useEffect(() => {
    bookmarkRef.current = bookmarkHere
  })

  useEffect(() => () => {
    if (celebrationTimerRef.current !== null) window.clearTimeout(celebrationTimerRef.current)
  }, [])

  /** 展示庆祝提示并自动定时清除。 */
  function celebrate(message: string): void {
    setCelebration(message)
    if (celebrationTimerRef.current !== null) window.clearTimeout(celebrationTimerRef.current)
    celebrationTimerRef.current = window.setTimeout(() => setCelebration(null), 6000)
  }

  useEffect(() => {
    const streak = getReadingSummary().currentStreak
    const milestone = [100, 30, 7].find((value) => streak >= value)
    if (!milestone) return
    const flag = `reading-notes-streak-${milestone}`
    try {
      if (localStorage.getItem(flag)) return
      localStorage.setItem(flag, '1')
    } catch {
      // 存储不可用时只提示一次本次会话。
    }
    celebrate(`${t('连续阅读')} ${milestone} ${t('天')}`)
    // 这里特意不清理 `celebrationTimerRef`：它和「今日阅读目标达成」共用同一个 ref，
    // 换章时只 clear 定时器却不清 celebration，会让 goal-toast 永久挂在界面上（#127）。
    // 卸载场景已由上面的空依赖 effect 统一处理。
    // 只在打开章节时检查一次连续天数里程碑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapter?.id])

  useEffect(() => {
    if (!chapter) return
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastActivityRef.current > 120_000) return
      addReadingSeconds(15, chapter.bookId)
      sessionSecondsRef.current += 15
      if (dailyGoal <= 0) return
      const now = new Date()
      const dayKey = `reading-notes-goal-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      try {
        if (localStorage.getItem(dayKey)) return
      } catch {
        // 存储不可用时仍然可以在本次会话提示。
      }
      if (getReadingSummary().todaySeconds < dailyGoal * 60) return
      try {
        localStorage.setItem(dayKey, '1')
      } catch {
        // 忽略。
      }
      celebrate(`${t('今日阅读目标达成')} · ${dailyGoal} ${t('分钟')}`)
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [chapter?.id, dailyGoal])

  useEffect(
    () => () => {
      if (positionTimerRef.current) window.clearTimeout(positionTimerRef.current)
      if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    const root = containerRef.current
    const css = CSS as unknown as { highlights?: { delete(name: string): void; set(name: string, value: unknown): void } }
    const HighlightCtor = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    if (!root || !css.highlights || !HighlightCtor) return
    const names = ['reader-mark-highlight', 'reader-mark-underline', 'reader-mark-strikethrough']
    // `HighlightRegistry` 在规范里是 maplike（delete 不存在的名字返回 false），但实现间有差异，
    // 而这里首次进入时三个名字都还没注册；delete 一旦抛错，整个 effect 中断、标注高亮全失效
    // （见 #57）。注册前清理与卸载清理共用同一个函数，也顺手去掉重复代码。
    const unregister = (): void => {
      for (const name of names) {
        try {
          css.highlights!.delete(name)
        } catch {
          // 名字本来就不在 registry 里：忽略。
        }
      }
    }
    unregister()
    const groups = new Map<ReaderMarkStyle, Range[]>()
    // 索引建一次、查找复用：原先是每条标注都 TreeWalker 遍历整章 + 逐字符 push，
    // 复杂度 O(标注数 × 章节字符数)，几十条标注的长章节在该 effect 每次重跑时都会卡主线程。
    const index = marks.length > 0 ? buildQuoteIndex(root) : null
    const cache = new Map<string, Range | null>()
    for (const mark of marks) {
      const key = `${mark.startOffset ?? 'legacy'}:${mark.quote}`
      let range: Range | null
      if (cache.has(key)) {
        // 多条标注共用同一段引文时只查一次；`Range` 会被 Highlight 持有，
        // 不同样式的 Highlight 不能共享同一个实例，命中缓存后再克隆一份。
        const cached = cache.get(key) ?? null
        range = cached ? cached.cloneRange() : null
      } else if (!index) {
        range = null
      } else {
        range = findQuoteInIndex(index, mark.quote, mark.startOffset)
        cache.set(key, range)
      }
      if (!range) continue
      const list = groups.get(mark.style) ?? []
      list.push(range)
      groups.set(mark.style, list)
    }
    for (const [style, ranges] of groups) {
      if (ranges.length === 0) continue
      css.highlights.set(`reader-mark-${style}`, new HighlightCtor(...ranges))
    }
    return unregister
  }, [marks, html, chapter?.id, loading, sentenceFocus, showTranslation])

  useEffect(() => {
    if (progressFillRef.current) progressFillRef.current.style.transform = 'scaleX(0)'
    setReadProgress(0)
    setCountdown(null)
    autoNextSuppressed.current = false
  }, [chapter?.id])

  useEffect(() => {
    if (!autoNext || !onNextChapter || chapterIndex == null || chapterTotal == null) return
    if (editing || chapterIndex + 1 >= chapterTotal || readProgress < 0.995) return
    if (autoNextSuppressed.current || countdown !== null) return
    setCountdown(3)
  }, [autoNext, chapterIndex, chapterTotal, countdown, editing, onNextChapter, readProgress])

  useEffect(() => {
    if (countdown === null) return
    if (countdown <= 0) {
      setCountdown(null)
      if (!editing) onNextChapter?.()
      return
    }
    const timer = window.setTimeout(() => setCountdown((value) => (value == null ? null : value - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [countdown, editing, onNextChapter])

  /** 切换自动下一个。 */
  function toggleAutoNext(enabled: boolean): void {
    setAutoNextPreference(enabled)
    autoNextSuppressed.current = !enabled
    setCountdown(null)
    if (
      enabled &&
      onNextChapter &&
      chapterIndex != null &&
      chapterTotal != null &&
      chapterIndex + 1 < chapterTotal &&
      readProgress >= 0.995
    ) {
      setCountdown(3)
    }
  }

  useEffect(() => {
    if (!scrollTarget || !containerRef.current) return
    const range = findQuoteRange(containerRef.current, scrollTarget.quote)
    if (!range) return
    const element = range.startContainer.parentElement
    element?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const current = window.getSelection()
    current?.removeAllRanges()
    current?.addRange(range)
  }, [scrollTarget])

  /**
   * 保存正文前把 DOM 还原成「原始内容」：enhanceCodeBlocks / enhanceImages 注入的工具栏按钮、
   * 折叠头、图片操作条都是运行时 UI（文案还跟随当前语言），highlight.js 的 token span 也只是渲染产物。
   * 主进程的 stripEditorArtifacts 会兜底，但这里先剥干净：既不依赖主进程白名单，
   * 也不会把「检查/修复/理解/复制」这类按钮文案永久写进 SQLite。
   */
  function serializableBody(): string {
    const source = contentRef.current
    if (!source) return ''
    const clean = source.cloneNode(true) as HTMLElement
    for (const node of clean.querySelectorAll('.code-block-head, .reader-image-actions, button')) node.remove()
    for (const node of clean.querySelectorAll('.reader-image-wrap')) {
      const img = node.querySelector('img')
      if (img) node.replaceWith(img)
      else node.remove()
    }
    for (const node of clean.querySelectorAll('.code-block')) {
      const pre = node.querySelector('pre')
      if (pre) node.replaceWith(pre)
      else node.remove()
    }
    for (const node of clean.querySelectorAll('[data-highlighted]')) {
      const code = node as HTMLElement
      const text = code.textContent ?? ''
      code.textContent = text
      code.removeAttribute('data-highlighted')
      code.classList.remove('hljs')
    }
    return clean.innerHTML
  }

  /** 保存正文。 */
  async function saveBody(): Promise<void> {
    if (!chapter || !contentRef.current || savingBody) return
    const ownerId = chapter.id
    setSavingBody(true)
    try {
      // 只保存原始正文：编辑器 DOM 里含有 enhanceCodeBlocks/enhanceImages 注入的按钮、
      // 折叠头和图片说明（文案跟随当前语言），连同 innerHTML 一起存会把它们固化进 SQLite。
      const result = await bridge.saveChapterContent(ownerId, serializableBody())
      applyChapterHtml(ownerId, result.html)
      if (chapterIdRef.current === ownerId) setEditing(false)
      onNotify?.({
        kind: 'info',
        text: t('已保存正文'),
        action: {
          label: t('撤销'),
          /** 处理点击事件。 */
          onClick: () => {
            void bridge
              .undoChapterContent(ownerId)
              .then((undone) => {
                applyChapterHtml(ownerId, undone.html)
                onNotify?.({ kind: 'info', text: t('已撤销正文修改。') })
              })
              .catch((error: unknown) => {
                onNotify?.({ kind: 'error', text: messageOf(error) })
              })
          },
        },
      })
    } catch (error) {
      onNotify?.({ kind: 'error', text: messageOf(error) })
    } finally {
      setSavingBody(false)
    }
  }

  /**
   * 退出编辑的统一入口（Esc /「取消」共用，#2）：编辑正文挂在 contentEditable DOM 上，
   * 退出会因 key 切换重挂载、把未保存的改动静默丢掉。先与进入编辑时的快照比对，
   * 有改动就让用户在「放弃修改 / 继续编辑」之间确认，没改动直接退出。
   */
  async function confirmDiscardEditing(): Promise<boolean> {
    if (!editing) return true
    const snapshot = editSnapshotRef.current
    const current = contentRef.current ? serializableBody() : null
    if (!snapshot || current === null || current === snapshot) {
      setEditing(false)
      return true
    }
    const discard = await confirmDialog({
      title: t('放弃正文修改？'),
      message: t('正文有未保存的修改，放弃后这些修改会丢失。确定放弃并退出编辑吗？'),
      confirmLabel: t('放弃修改'),
      cancelLabel: t('继续编辑'),
      danger: true,
    })
    if (!discard) return false
    setEditing(false)
    return true
  }

  /** 退出编辑。 */
  async function exitEditing(): Promise<void> {
    await confirmDiscardEditing()
  }

  /** 切章前先处理编辑态草稿：有未保存修改时让用户确认，取消则留在当前章继续编辑。 */
  async function navigateChapter(move: (() => void) | undefined): Promise<void> {
    if (!move) return
    if (!(await confirmDiscardEditing())) return
    move()
  }

  // 进入编辑后立刻记录 DOM 快照（此时编辑器刚挂载、还没有用户改动）；退出/换章时清空。
  useEffect(() => {
    if (!editing) return
    editSnapshotRef.current = contentRef.current ? serializableBody() : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, chapter?.id])

  useEffect(() => {
    if (!editing) return
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveBody()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        void exitEditing()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [editing, savingBody, chapter?.id])

  // —— 播客升级（v0.3）：本章播客 + 整本书播客化（纯接线，队列与段级重做在主进程）——
  const { requestChapterPodcast, runChapterPodcast, openBookPodcastDialog, startBookPodcast, applyBookRunDone, refreshPanelEpisodes } = createReaderPodcastActions({ bookPodcast, bookTitle, chapter, chapterIdRef, onNotify, podcastBusy, setBookDialog, setBookDialogBusy, setPodcastBusy, setPodcastError, setPodcastPanel, setPodcastPreflight })
  /** 处理鼠标抬起。 */
  function handleMouseUp(): void {
    if (editing) return
    const current = window.getSelection()
    if (!current || current.isCollapsed) {
      setSelection('')
      setToolbar(null)
      return
    }
    const text = current.toString().replace(/\s+/g, ' ').trim()
    if (text.length < 4) {
      setSelection('')
      setToolbar(null)
      return
    }
    const range = current.getRangeAt(0)
    if (!containerRef.current?.contains(range.commonAncestorContainer)) return
    const rect = range.getBoundingClientRect()
    setSelection(text)
    // 浮栏是 `position: fixed` + `translate(-50%, -100%)`，`x` 是「中心点」。
    // 原来的 `Math.min(innerWidth - 500, Math.max(500, center))` 在窗口窄于 1000px 时
    // 上限比下限还小，会返回负数、把浮栏推出屏幕（分屏阅读必现）；这里先按
    // 「可用的最大半宽」收敛，再用 min/max 夹住中心点（见 #58）。
    const halfWidth = Math.min(TOOLBAR_HALF_WIDTH, Math.max(0, window.innerWidth / 2 - TOOLBAR_EDGE_PADDING))
    const center = rect.left + rect.width / 2
    const prefix = document.createRange()
    prefix.selectNodeContents(containerRef.current)
    prefix.setEnd(range.startContainer, range.startOffset)
    setToolbar({
      startOffset: prefix.toString().replace(/\s+/g, '').length,
      x: Math.min(Math.max(center, halfWidth), Math.max(halfWidth, window.innerWidth - halfWidth)),
      y: Math.max(TOOLBAR_TOP_PADDING, rect.top - 10),
    })
  }

  const viewProps = { CitationDialog, CodeReviewDialog, EchoDialog, GenerationPreflight, ListenPanel, PdfOriginalView, ReadingSummaryDialog, TextDiffDialog, applyChapterHtml, autoNext, autoNextSuppressed, bookAuthor, bookDialog, bookDialogBusy, bookDialogRef, bookForeign, bookOverlayClose, bookPodcast, bookTitle, bookTranslation, bookTranslationProgress, bookTranslationRunning, bookmarkHere, celebrate, celebration, chapter, chapterIndex, chapterTotal, citationOpen, closeBookDialog, closeListenMenu, codeReview, containerRef, contentRef, contentStyle, copyDeepLink, copyFullText, countdown, displayChars, echoOpen, echoes, editing, excerpt, exitEditing, focusMode, fullCopied, handleMouseUp, handleReaderScroll, hasTranslation, helpDialogRef, helpOpen, helpOverlayClose, html, imageCount, imageStatus, imageStatusError, linkCopied, listenMenuRef, loading, moreOpen, moreRef, navigateChapter, onAdjustStyle, onAsk, onClearMarks, onCreateMark, onExcerpt, onExplore, onListen, onListenSelection, onMarginNote, onNextChapter, onNotify, onOpenEcho, onOpenFormat, onOpenXhs, onRenameChapter, onReparseBook, onRetranslateTranslation, onSaveSummary, onShareQuote, onToggleFocus, onTranslateBook, openBookPodcastDialog, pdfBookId, pdfBookTitle, pdfOpen, pdfPage, pendingFix, plainBlocks, podcastBusy, podcastError, podcastPanel, podcastPreflight, progressFillRef, refreshPanelEpisodes, requestChapterPodcast, runChapterPodcast, saveBody, savingBody, selectedMarks, selection, sentenceFocus, sessionSecondsRef, setCitationOpen, setCodeReview, setCountdown, setEchoOpen, setEditing, setHelpOpen, setListenMenuOpen, setMoreOpen, setPdfOpen, setPendingFix, setPodcastError, setPodcastPanel, setPodcastPreflight, setSelection, setSentenceFocus, setSummaryMinutes, setSummaryOpen, setToolbar, showTranslation, startBookPodcast, style, summaryMinutes, summaryOpen, toggleAutoNext, toggleTranslationView, toolbar, translatedBlocks, translatedHtml, translatedText, translationBusy, translationProgress, understandImages, understandingImages }
  return <ReaderView vm={viewProps} />

}
