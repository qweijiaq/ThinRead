import { Button } from './Controls.js'
import { Checkbox } from './Checkbox.js'
import { Icon } from './icons.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type JSX } from 'react'

import type {
  BookTranslationInfo,
  BookTranslationProgress,
  ChapterContent,
  ReaderMark,
  ReaderMarkStyle,
  ReaderStyle,
  RelatedNote,
} from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { enhanceCodeBlocks, handleCodeAssistClick, handleCodeBlockClick } from '../lib/enhance-code-blocks.js'
import { enhanceImages, handleImageCopyClick, handleImageUnderstandClick } from '../lib/enhance-images.js'
import { getAutoNext, getDailyGoal, setAutoNext as setAutoNextPreference, subscribePreferences } from '../lib/preferences.js'
import { addReadingSeconds, getReadingSummary } from '../lib/reading-stats.js'
import { focusSentenceAt, unwrapSentences, wrapSentences } from '../lib/sentence-focus.js'
import { CitationDialog } from './CitationDialog.js'
import { confirmDialog } from './ConfirmDialog.js'
import { CodeReviewDialog } from './CodeReviewDialog.js'
import { EchoDialog } from './EchoDialog.js'
import { GenerationPreflight } from './GenerationPreflight.js'
import { ListenPanel, type ListenPodcastContext, type ListenPodcastEpisode } from './ListenPanel.js'
import { PdfOriginalView } from './PdfOriginalView.js'
import { ReadingSummaryDialog } from './ReadingSummaryDialog.js'
import { TextDiffDialog } from './TextDiffDialog.js'
import { saveLabArtifact } from '../lib/lab-artifacts.js'
import { bookPodcastEstimate, groupPodcastEpisodes, useBookPodcast } from '../hooks/useBookPodcast.js'

/**
 * 章节深链的唯一写点，格式与解析端（shared/deep-link.ts 的 parseDeepLink）成对维护：
 * thinread://book/<bookId>/chapter/<chapterId>。路径段必须编码——id 里一旦出现
 * `/`、`#`、`?` 或非 ASCII 字符，不编码就会静默生成指向错误目标的链接。
 * （正式构造函数应落在 shared 层；本轮边界不含 shared/，先在组件内收敛。）
 */
function chapterDeepLink(bookId: string, chapterId: string): string {
  return `thinread://book/${encodeURIComponent(bookId)}/chapter/${encodeURIComponent(chapterId)}`
}

/**
 * 选词浮栏的定位常量（#58）：浮栏最多 9 个按钮，实际宽度约 400~470px。
 * `TOOLBAR_HALF_WIDTH` 是「中心点到浮栏边缘」的最大预留，`TOOLBAR_EDGE_PADDING`
 * 保证再窄的窗口也不会贴边，`TOOLBAR_TOP_PADDING` 是视口顶部的安全距离。
 */
const TOOLBAR_HALF_WIDTH = 260
const TOOLBAR_EDGE_PADDING = 8
const TOOLBAR_TOP_PADDING = 60

/**
 * 译文 HTML 的纯文本字数（#56）。
 * 主进程的 `chapter.chars` 就是 `htmlToText(html).length`，即去掉 script/style 后的
 * textContent 长度；渲染进程没有 cheerio，用 DOMParser 取同一口径的近似值，
 * 差异只落在「约 N 字 / 预计 N 分钟」这种估算上。
 */
function htmlCharCount(html: string): number {
  try {
    const doc = new DOMParser().parseFromString(`<div id="__count">${html}</div>`, 'text/html')
    const root = doc.getElementById('__count')
    if (!root) return html.replace(/<[^>]*>/g, '').length
    root.querySelectorAll('script, style').forEach((node) => node.remove())
    return (root.textContent ?? '').replace(/\s+/g, ' ').trim().length
  } catch {
    return html.replace(/<[^>]*>/g, '').length
  }
}

interface ReaderProps {
  chapter: ChapterContent | null
  loading: boolean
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
  onCreateMark(style: ReaderMarkStyle, text: string): void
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
import { ReaderSelectionToolbar } from './ReaderSelectionToolbar.js'

function stripDuplicateTitle(html: string, title: string): string {
  try {
    const doc = new DOMParser().parseFromString(`<div id="__root">${html}</div>`, 'text/html')
    const root = doc.getElementById('__root')
    if (!root) return html
    const normalizedTitle = title.replace(/\s+/g, ' ').trim()
    const isTitleText = (text: string): boolean => text.replace(/\s+/g, ' ').trim() === normalizedTitle

    const dropLeadingTitleText = (): void => {
      for (let index = 0; index < 4; index++) {
        const node = root.firstChild
        if (!node || node.nodeType !== Node.TEXT_NODE) return
        const text = node.textContent ?? ''
        if (text.trim() && !isTitleText(text)) return
        node.remove()
      }
    }

    dropLeadingTitleText()
    const first = root.firstElementChild
    if (
      first &&
      (/^H[1-6]$/.test(first.tagName) || first.tagName === 'P') &&
      isTitleText(first.textContent ?? '')
    ) {
      first.remove()
    }
    dropLeadingTitleText()
    return root.innerHTML
  } catch {
    return html
  }
}

interface TextPoint {
  node: Text
  offset: number
}

/**
 * 一章正文的「去空白归一化文本 + 每个字符对应的 DOM 位置」。
 *
 * 建索引是一次 O(章节字符数) 的 TreeWalker 遍历；把索引和查找拆开，是为了让
 * 「一章几十条标注」的场景只遍历一次 DOM（见下方 marks effect），而不是每条标注一遍。
 */
interface QuoteIndex {
  normalized: string
  points: TextPoint[]
}

function buildQuoteIndex(root: HTMLElement): QuoteIndex {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const points: TextPoint[] = []
  const chunks: string[] = []
  let node = walker.nextNode()
  while (node) {
    const text = node.textContent ?? ''
    for (let index = 0; index < text.length; index++) {
      const char = text[index]!
      if (/\s/.test(char)) continue
      points.push({ node: node as Text, offset: index })
      chunks.push(char.toLowerCase())
    }
    node = walker.nextNode()
  }
  // 逐字符 `+=` 在长章节里会产生大量中间字符串；先收集再一次性 join。
  return { normalized: chunks.join(''), points }
}

function findQuoteInIndex(index: QuoteIndex, quote: string): Range | null {
  const needle = quote.replace(/\s+/g, '').toLowerCase().slice(0, 40)
  if (needle.length < 4) return null
  const at = index.normalized.indexOf(needle)
  if (at < 0) return null
  const start = index.points[at]
  const end = index.points[at + needle.length - 1]
  if (!start || !end) return null
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset + 1)
  return range
}

/** 单次查找（跳转定位等一次性场景）：建索引的开销无法摊薄，直接走一遍。 */
function findQuoteRange(root: HTMLElement, quote: string): Range | null {
  return findQuoteInIndex(buildQuoteIndex(root), quote)
}

type MoreMenuIcon = 'pdf' | 'echo' | 'summary' | 'copy' | 'link' | 'cite' | 'focus' | 'rename' | 'translate' | 'split'

function MoreMenuGlyph({ kind }: { kind: MoreMenuIcon }): JSX.Element {
  const paths: Record<MoreMenuIcon, JSX.Element> = {
    pdf: (
      <>
        <path d="M5 2.75h6.5L15 6.25v11H5z" />
        <path d="M11.5 2.75v3.5H15" />
        <path d="M7.5 10h5M7.5 13h5" />
      </>
    ),
    echo: (
      <>
        <path d="M4 8c2-2.5 3 2.5 5 0s3 2.5 5 0 2 2.5 2 2.5" />
        <path d="M4 13c2-2.5 3 2.5 5 0s3 2.5 5 0 2 2.5 2 2.5" />
      </>
    ),
    summary: (
      <>
        <path d="M5 3h10v14H5z" />
        <path d="M8 7h4M8 10h4M8 13h2" />
      </>
    ),
    copy: (
      <>
        <rect x="7" y="7" width="8" height="9" rx="1.5" />
        <path d="M12 7V4.5A1.5 1.5 0 0 0 10.5 3H5.5A1.5 1.5 0 0 0 4 4.5v8A1.5 1.5 0 0 0 5.5 14H7" />
      </>
    ),
    link: (
      <>
        <path d="M8 12l4-4" />
        <path d="M7 14H6a3 3 0 0 1 0-6h2" />
        <path d="M13 6h1a3 3 0 0 1 0 6h-2" />
      </>
    ),
    cite: (
      <>
        <path d="M5 8h4v5H5zM11 8h4v5h-4z" />
        <path d="M7 8V6.5A1.5 1.5 0 0 1 8.5 5M13 8V6.5A1.5 1.5 0 0 1 14.5 5" />
      </>
    ),
    focus: (
      <>
        <circle cx="10" cy="10" r="5.5" />
        <circle cx="10" cy="10" r="1.5" />
        <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2" />
      </>
    ),
    rename: (
      <>
        <path d="M4 16l1-4 8-8 3 3-8 8z" />
        <path d="M11.5 5.5l3 3" />
      </>
    ),
    translate: (
      <>
        <circle cx="10" cy="10" r="7" />
        <path d="M3 10h14" />
        <path d="M10 3c2 2.5 3 4.8 3 7s-1 4.5-3 7c-2-2.5-3-4.8-3-7s1-4.5 3-7z" />
      </>
    ),
    split: (
      <>
        <path d="M4 5h12M4 10h12M4 15h12" />
        <path d="M10 2.5v15" />
      </>
    ),
  }
  return (
    <svg
      viewBox="0 0 20 20"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[kind]}
    </svg>
  )
}

export function Reader({
  chapter,
  loading,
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
  const [toolbar, setToolbar] = useState<{ x: number; y: number } | null>(null)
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
  function closeListenMenu(): void {
    if (listenMenuRef.current) listenMenuRef.current.open = false
    setListenMenuOpen(false)
  }

  useEffect(() => {
    if (!listenMenuOpen) return
    function onPointerDown(event: PointerEvent): void {
      if (!listenMenuRef.current?.contains(event.target as Node)) closeListenMenu()
    }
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
    function onPointerDown(event: PointerEvent): void {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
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
    function onKey(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'ArrowLeft' || event.key === 'k' || event.key === 'K') {
        event.preventDefault()
        onPrevChapter?.()
      } else if (event.key === 'ArrowRight' || event.key === 'j' || event.key === 'J') {
        event.preventDefault()
        onNextChapter?.()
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
  }, [focusMode, helpOpen, onNextChapter, onPrevChapter, onToggleFocus])
  const html = useMemo(() => {
    const source = localHtml ?? chapter?.formattedHtml ?? chapter?.html
    return source ? stripDuplicateTitle(source, chapter?.title ?? '') : null
  }, [localHtml, chapter?.formattedHtml, chapter?.html, chapter?.title])

  const imageCount = useMemo(() => (html?.match(/<img\b/gi) ?? []).length, [html])

  async function understandImages(single?: string): Promise<void> {
    const root = containerRef.current
    if (!root || !chapter || understandingRef.current) return
    const ownerId = chapter.id
    const all = [...root.querySelectorAll('img')]
      .filter((img) => img.dataset.imageUnderstood !== '1')
      .map((img) => img.currentSrc || img.src)
      .filter(Boolean)
    const targets = single ? [single] : [...new Set(all)]
    if (targets.length === 0) {
      const message = t('这一章没有需要理解的图片')
      setImageStatus(message)
      setImageStatusError(false)
      onNotify?.({ kind: 'info', text: message })
      return
    }
    understandingRef.current = true
    setUnderstandingImages(true)
    setImageStatusError(false)
    let understood = 0
    let usedModel = ''
    try {
      for (let index = 0; index < targets.length; index++) {
        // 用户已经切走这一章：剩下的图片不再发送，免得白花模型额度。
        if (chapterIdRef.current !== ownerId) break
        setImageStatus(
          targets.length > 1
            ? `${t('理解图片中')} ${index + 1}/${targets.length}`
            : t('理解图片中…'),
        )
        const result = await bridge.understandChapterImage(ownerId, targets[index]!)
        applyChapterHtml(ownerId, result.html)
        usedModel = result.model || usedModel
        understood += result.understood
      }
      const message = `${t('已理解')} ${understood} ${t('张图片')}${usedModel ? ` · ${usedModel}` : ''}`
      setImageStatus(message)
      if (understood > 0) onNotify?.({ kind: 'info', text: message })
      window.setTimeout(() => setImageStatus(null), 2200)
    } catch (error) {
      const message = messageOf(error)
      setImageStatus(message)
      setImageStatusError(true)
      onNotify?.({ kind: 'error', text: message })
    } finally {
      understandingRef.current = false
      setUnderstandingImages(false)
    }
  }

  /**
   * 复制整章正文（#221）。
   *
   * `bridge.copyText` 返回 Promise（主进程写剪贴板会失败：剪贴板不可用、平台限制、
   * IPC 通道异常）。原来只有 `.then()`，失败时既没有提示、还留下一条 unhandled rejection，
   * 按钮文案也仍然显示「复制全文」——用户会以为已经复制成功。
   */
  async function copyFullText(): Promise<void> {
    if (!chapter) return
    try {
      await bridge.copyText(`${chapter.title}\n\n${chapter.text}`)
      setFullCopied(true)
      window.setTimeout(() => setFullCopied(false), 1600)
    } catch (error) {
      onNotify?.({ kind: 'error', text: `${t('复制失败：')}${messageOf(error)}` })
    }
  }

  /**
   * 复制章节深链（#221 同源）。
   *
   * 原来是 `void bridge.copyText(...)` 之后**无条件** `setLinkCopied(true)`：复制根本没成功
   * （甚至没 await 完）就先把菜单项改成「已复制链接」，属于假报成功。这里改成 await + catch。
   */
  async function copyDeepLink(): Promise<void> {
    if (!chapter) return
    try {
      await bridge.copyText(chapterDeepLink(chapter.bookId, chapter.id))
      setLinkCopied(true)
      window.setTimeout(() => setLinkCopied(false), 1600)
    } catch (error) {
      onNotify?.({ kind: 'error', text: `${t('复制失败：')}${messageOf(error)}` })
    }
  }

  async function runCodeAssist(input: { action: 'review' | 'explain' | 'fix'; code: string; language: string }): Promise<void> {
    if (!chapter || codeAssistRef.current) return
    const ownerId = chapter.id
    codeAssistRef.current = true
    if (input.action === 'review') {
      setCodeReview({
        open: true,
        loading: true,
        code: input.code,
        language: input.language,
        review: '',
        error: null,
        model: '',
      })
      try {
        const result = await bridge.codeAssist(ownerId, input.code, 'review', input.language)
        // 换章之后这份评审属于上一章的代码，直接收起对话框，别让它挂在新章节上。
        if (chapterIdRef.current !== ownerId) {
          setCodeReview(null)
          return
        }
        setCodeReview((current) =>
          current
            ? { ...current, loading: false, review: result.text, model: result.model ?? '' }
            : current,
        )
      } catch (error) {
        const message = messageOf(error)
        setCodeReview((current) =>
          chapterIdRef.current === ownerId && current ? { ...current, loading: false, error: message } : current,
        )
      } finally {
        codeAssistRef.current = false
      }
      return
    }

    if (input.action === 'fix') {
      try {
        const result = await bridge.codeAssist(ownerId, input.code, 'fix', input.language)
        if (chapterIdRef.current !== ownerId) {
          onNotify?.({ kind: 'info', text: t('章节已切换，这次代码修复的结果没有应用。') })
          return
        }
        if (result.text.trim() === input.code.trim()) {
          onNotify?.({ kind: 'info', text: t('代码没有需要修复的地方') })
        } else {
          setPendingFix({ code: input.code, fixed: result.text, model: result.model ?? '' })
        }
      } catch (error) {
        onNotify?.({ kind: 'error', text: messageOf(error) })
      } finally {
        codeAssistRef.current = false
      }
      return
    }

    try {
      const result = await bridge.codeAssist(ownerId, input.code, 'explain', input.language)
      if (chapterIdRef.current !== ownerId) {
        onNotify?.({ kind: 'info', text: t('章节已切换，这次代码理解的结果没有写入当前正文。') })
        return
      }
      // 讲代码期间换了章节：结果不再属于当前正文，丢掉。
      applyChapterHtml(ownerId, result.html)
      onNotify?.({
        kind: 'info',
        text: `${t('已理解代码')}${result.model ? ` · ${result.model}` : ''}`,
      })
    } catch (error) {
      onNotify?.({ kind: 'error', text: messageOf(error) })
    } finally {
      codeAssistRef.current = false
    }
  }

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
      return quote.includes(selected) || selected.includes(quote)
    })
  }, [marks, selection])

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
    const enhance = (): void => {
      enhanceCodeBlocks(root)
      enhanceImages(root)
    }
    enhance()
    const observer = new MutationObserver(enhance)
    observer.observe(root, { childList: true, subtree: true })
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
    const onClick = (event: MouseEvent): void => {
      if (focusSentenceAt(event, root)) event.stopPropagation()
    }
    root.addEventListener('click', onClick, true)
    return () => {
      root.removeEventListener('click', onClick, true)
      unwrapSentences(root)
    }
  }, [chapter?.id, locale, sentenceFocus, showTranslation, editing])

  useEffect(() => {
    const root = containerRef.current
    if (!root || !chapter || loading) return
    let cancelled = false
    restoringRef.current = true
    root.scrollTop = 0
    // 已经解析出来的位置比例。兜底恢复必须按它判断，而不是 `positionTarget?.ratio`：
    // 从 `getReadingPosition` 读历史位置是更常见的路径，那时 positionTarget 为空，
    // 原来的条件恒为 false，兜底永远不执行（#125）。
    let resolvedRatio = -1
    const apply = async (): Promise<void> => {
      let ratio = 0
      if (positionTarget && positionTarget.chapterId === chapter.id) ratio = positionTarget.ratio
      else {
        const position = await bridge.getReadingPosition(chapter.id).catch(() => null)
        ratio = position?.scrollRatio ?? 0
      }
      if (cancelled) return
      resolvedRatio = ratio
      const max = Math.max(0, root.scrollHeight - root.clientHeight)
      root.scrollTop = Math.max(0, Math.min(max, ratio * max))
      paintProgress(ratio)
    }
    const timer = window.setTimeout(() => {
      void apply().finally(() => {
        window.setTimeout(() => {
          if (!cancelled) restoringRef.current = false
        }, 90)
      })
    }, 60)
    // 图片/字体可能稍后才撑开高度，再兜底恢复一次（按已解析出的比例判断）。
    const lateTimer = window.setTimeout(() => {
      if (!cancelled && resolvedRatio > 0) void apply()
    }, 700)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.clearTimeout(lateTimer)
    }
  }, [chapter?.id, loading, positionTarget?.chapterId, positionTarget?.key, positionTarget?.ratio])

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

  function paintProgress(ratio: number): void {
    if (progressFillRef.current) {
      progressFillRef.current.style.width = `${Math.round(ratio * 100)}%`
    }
    // 进度条通过 DOM 直接更新；只有接近底部/离开底部时才触发整章重渲染，
    // 避免长章节滚动时每秒十次协调整棵正文树。
    const wasNearEnd = readProgress >= 0.995
    const isNearEnd = ratio >= 0.995
    if (wasNearEnd !== isNearEnd) setReadProgress(ratio)
  }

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
      const key = mark.quote
      let range: Range | null
      if (cache.has(key)) {
        // 多条标注共用同一段引文时只查一次；`Range` 会被 Highlight 持有，
        // 不同样式的 Highlight 不能共享同一个实例，命中缓存后再克隆一份。
        const cached = cache.get(key) ?? null
        range = cached ? cached.cloneRange() : null
      } else if (!index) {
        range = null
      } else {
        range = findQuoteInIndex(index, key)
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
    if (progressFillRef.current) progressFillRef.current.style.width = '0%'
    setReadProgress(0)
    setCountdown(null)
    autoNextSuppressed.current = false
  }, [chapter?.id])

  useEffect(() => {
    if (!autoNext || !onNextChapter || chapterIndex == null || chapterTotal == null) return
    if (chapterIndex + 1 >= chapterTotal || readProgress < 0.995) return
    if (autoNextSuppressed.current || countdown !== null) return
    setCountdown(3)
  }, [autoNext, chapterIndex, chapterTotal, countdown, onNextChapter, readProgress])

  useEffect(() => {
    if (countdown === null) return
    if (countdown <= 0) {
      setCountdown(null)
      onNextChapter?.()
      return
    }
    const timer = window.setTimeout(() => setCountdown((value) => (value == null ? null : value - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [countdown, onNextChapter])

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
  async function exitEditing(): Promise<void> {
    const snapshot = editSnapshotRef.current
    const current = contentRef.current ? serializableBody() : null
    if (!snapshot || current === null || current === snapshot) {
      setEditing(false)
      return
    }
    const discard = await confirmDialog({
      title: t('放弃正文修改？'),
      message: t('正文有未保存的修改，放弃后这些修改会丢失。确定放弃并退出编辑吗？'),
      confirmLabel: t('放弃修改'),
      cancelLabel: t('继续编辑'),
      danger: true,
    })
    if (discard) setEditing(false)
  }

  // 进入编辑后立刻记录 DOM 快照（此时编辑器刚挂载、还没有用户改动）；退出/换章时清空。
  useEffect(() => {
    if (!editing) return
    editSnapshotRef.current = contentRef.current ? serializableBody() : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, chapter?.id])

  useEffect(() => {
    if (!editing) return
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

  async function loadPodcastEpisodes(): Promise<ListenPodcastEpisode[]> {
    const artifacts = await bridge.listLabArtifacts('podcast', 60)
    return groupPodcastEpisodes(artifacts)
  }

  /** 无读薄稿时的引导复用听读空态的口径：先说清缺什么，再让用户决定是否继续。 */
  async function requestChapterPodcast(): Promise<void> {
    const snapshot = chapter
    if (!snapshot || podcastBusy) return
    setPodcastError(null)
    try {
      const settings = await bridge.getSettings()
      if (settings.demo) {
        void runChapterPodcast()
        return
      }
      const notes = await bridge.listNotes(snapshot.bookId, snapshot.id)
      const hasCondensed = notes.some((note) => note.kind === 'condensed')
      if (!hasCondensed) {
        const proceed = await confirmDialog({
          title: t('本章还没有读薄稿'),
          message: t('双人播客会更依赖原文本身，建议先「读薄」这一章再生成。仍要现在生成播客脚本？'),
          confirmLabel: t('继续生成'),
        })
        if (!proceed) return
      }
      const model = settings.labModel || settings.model
      setPodcastPreflight({
        chars: snapshot.text.length,
        model,
        provider: settings.provider,
        mode: settings.generationMode,
        pricing: settings.aiPricing?.[model] ?? null,
      })
    } catch (err) {
      setPodcastError(messageOf(err))
    }
  }

  async function runChapterPodcast(): Promise<void> {
    const snapshot = chapter
    if (!snapshot) return
    setPodcastBusy(true)
    setPodcastError(null)
    try {
      const report = await bridge.runLab({ tool: 'podcast', chapterId: snapshot.id, bookIds: [snapshot.bookId] })
      const meta = {
        request: { tool: 'podcast' as const, chapterId: snapshot.id, bookIds: [snapshot.bookId] },
        bookId: snapshot.bookId,
        chapterId: snapshot.id,
        label: snapshot.title,
      }
      let savedId: string | null = null
      let savedMeta: string | null = null
      try {
        const saved = await saveLabArtifact('podcast', report.title, report.markdown, meta, `chapter:${snapshot.id}`)
        savedId = saved.id
        savedMeta = saved.meta
      } catch (err) {
        setPodcastError(`${t('播客脚本已生成，但写入历史失败（切走后会丢失）：')}${messageOf(err)}`)
      }
      if (chapterIdRef.current !== snapshot.id) {
        onNotify?.({ kind: 'info', text: `${t('双人播客已生成')} · ${snapshot.title}` })
        return
      }
      const context: ListenPodcastContext = {
        chapterId: snapshot.id,
        artifactId: savedId,
        scope: `chapter:${snapshot.id}`,
        meta: savedMeta ?? JSON.stringify(meta),
        run: null,
      }
      let episodes: ListenPodcastEpisode[] = []
      try {
        episodes = await loadPodcastEpisodes()
      } catch {
        // 选集刷新失败不影响本章播放。
      }
      setPodcastPanel({
        title: `${t('双人播客')} · ${bookTitle}`,
        text: report.markdown,
        context,
        episodes: episodes.length > 1 ? episodes : undefined,
      })
    } catch (err) {
      if (chapterIdRef.current === snapshot.id) setPodcastError(messageOf(err))
      else onNotify?.({ kind: 'error', text: messageOf(err) })
    } finally {
      setPodcastBusy(false)
    }
  }

  async function openBookPodcastDialog(): Promise<void> {
    const snapshot = chapter
    if (!snapshot) return
    setPodcastError(null)
    try {
      const [settings, opened] = await Promise.all([bridge.getSettings(), bridge.openBook(snapshot.bookId)])
      const visible = opened.chapters.filter((item) => !item.hidden)
      if (visible.length === 0) {
        setPodcastError(t('这本书没有可生成播客的章节。'))
        return
      }
      const model = settings.labModel || settings.model
      const estimate = bookPodcastEstimate({
        chapterCount: visible.length,
        totalChars: visible.reduce((sum, item) => sum + (Number.isFinite(item.chars) ? item.chars : 0), 0),
        pricing: settings.aiPricing?.[model] ?? null,
      })
      setBookDialog({
        chapters: visible.length,
        tokens: `~${estimate.tokens.toLocaleString()} tokens`,
        cost:
          estimate.cost === null
            ? t('未填写价格，无法估算')
            : estimate.cost === 0
              ? t('本地模型，不产生 token 费用')
              : estimate.cost < 0.01
                ? '< ¥0.01'
                : `≈ ¥${estimate.cost.toFixed(2)}`,
      })
    } catch (err) {
      setPodcastError(messageOf(err))
    }
  }

  async function startBookPodcast(mode: 'script' | 'script-audio'): Promise<void> {
    const snapshot = chapter
    if (!snapshot) return
    setBookDialogBusy(true)
    setBookDialog(null)
    await bookPodcast.start(snapshot.bookId, mode, false)
    setBookDialogBusy(false)
    onNotify?.({ kind: 'info', text: t('整本书播客已开始，进度见右下角任务中心；取消只停止后续章节。') })
  }

  /** 整本队列完成后刷新选集：run 信息（导出整本 MP3 用）挂到每一集上。 */
  async function applyBookRunDone(event: { runId: string; mode: 'script' | 'script-audio' }): Promise<void> {
    try {
      const run = { runId: event.runId, mode: event.mode }
      const episodes = (await loadPodcastEpisodes()).map((item) => ({ ...item, run }))
      if (episodes.length === 0) return
      setPodcastPanel((current) => {
        const matched = episodes.find((item) => item.chapterId === current?.context.chapterId) ?? episodes[0]!
        return {
          title: `${t('双人播客')} · ${bookTitle}`,
          text: matched.text,
          context: {
            chapterId: matched.chapterId,
            artifactId: matched.artifactId,
            scope: `chapter:${matched.chapterId}`,
            meta: matched.meta ?? null,
            run,
          },
          episodes: episodes.length > 1 ? episodes : undefined,
        }
      })
    } catch (err) {
      onNotify?.({ kind: 'error', text: `${t('选集刷新失败：')}${messageOf(err)}` })
    }
  }

  /** 段级重做/编辑保存后刷新选集（保留 run 归属）。 */
  async function refreshPanelEpisodes(): Promise<void> {
    try {
      const episodes = await loadPodcastEpisodes()
      setPodcastPanel((current) => {
        if (!current) return current
        const run = current.episodes?.[0]?.run ?? null
        const mapped = run ? episodes.map((item) => ({ ...item, run })) : episodes
        return { ...current, episodes: mapped.length > 1 ? mapped : undefined }
      })
    } catch {
      // 静默：下次打开面板会重新读。
    }
  }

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
    setToolbar({
      x: Math.min(Math.max(center, halfWidth), Math.max(halfWidth, window.innerWidth - halfWidth)),
      y: Math.max(TOOLBAR_TOP_PADDING, rect.top - 10),
    })
  }

  return (
    <section className="reader-wrap">
      {focusMode ? (
        <Button type="button" className="focus-exit" onClick={onToggleFocus} aria-label={t('退出专注')} title={t('退出专注')}>
          <CloseIcon />
        </Button>
      ) : null}
      {helpOpen ? (
        <div className="reader-help-backdrop" onMouseDown={() => setHelpOpen(false)}>
          <div
            className="reader-help"
            role="dialog"
            aria-modal="true"
            aria-label={t('阅读快捷键')}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="reader-help-head">
              <strong>{t('阅读快捷键')}</strong>
              <Button type="button" className="icon-button" onClick={() => setHelpOpen(false)} aria-label={t('关闭')}>
                <CloseIcon />
              </Button>
            </div>
            <dl>
              <div><dt>⌘K / Ctrl+K</dt><dd>{t('打开 / 关闭搜索')}</dd></div>
              <div><dt>← / →</dt><dd>{t('上一章 / 下一章')}</dd></div>
              <div><dt>j / k</dt><dd>{t('下一章 / 上一章')}</dd></div>
              <div><dt>f</dt><dd>{t('进入 / 退出专注')}</dd></div>
              <div><dt>b</dt><dd>{t('在当前位置加书签')}</dd></div>
              <div><dt>g / G</dt><dd>{t('跳到章首 / 章尾')}</dd></div>
              <div><dt>Esc</dt><dd>{t('关闭弹层或退出专注')}</dd></div>
              <div><dt>?</dt><dd>{t('显示 / 隐藏本帮助')}</dd></div>
            </dl>
          </div>
        </div>
      ) : null}
      {countdown !== null ? (
        <div className="auto-next-toast" role="status" aria-live="polite">
          <span>{countdown} {t('秒后进入下一章')}</span>
          <Button
            type="button"
            className="text-button"
            onClick={() => {
              autoNextSuppressed.current = true
              setCountdown(null)
            }}
          >
            {t('取消')}
          </Button>
        </div>
      ) : null}
      {celebration ? (
        <div className="goal-toast" role="status" aria-live="polite">
          {celebration}
        </div>
      ) : null}
      <div className="reader-progress" aria-hidden="true">
        {/* 宽度由滚动时的 DOM 直接更新，React 不再在每次重渲染时覆盖它。 */}
        <span ref={progressFillRef} style={{ width: '0%' }} />
      </div>
      <div
        className={`reader${sentenceFocus ? ' is-sentence-focus' : ''}`}
        ref={containerRef}
        onMouseUp={handleMouseUp}
        onScroll={handleReaderScroll}
      >
        {loading || !chapter ? (
          <div className="reader-skeleton" role="status" aria-busy="true" style={{ maxWidth: `${style.maxWidth}px` }}>
            <span className="sr-only">{t('正在加载…')}</span>
            <div className="skeleton-line skeleton-chapter-kicker" />
            <div className="skeleton-chapter-title" />
            <div className="skeleton-chapter-meta">
              <span />
              <span />
              <span />
            </div>
            <div className="skeleton-chapter-rule" />
            <div className="skeleton-line skeleton-para" />
            <div className="skeleton-line skeleton-para" />
            <div className="skeleton-line skeleton-para skeleton-para-short" />
            <div className="skeleton-chapter-subhead" />
            <div className="skeleton-line skeleton-para" />
            <div className="skeleton-line skeleton-para" />
            <div className="skeleton-line skeleton-para skeleton-para-short" />
          </div>
        ) : (
          <article className="fade-up" style={{ maxWidth: `${style.maxWidth}px` }}>
            {/* fade-up：章节内容经 skeleton 重挂载时入场一次（6px/320ms out-expo），
                只是视觉收口，不参与滚动恢复与进度计算的逻辑。 */}
            <header className="chapter-head">
              <div className="chapter-kicker">
                {chapter.partTitle && !chapter.isPart ? (
                  <span className="chapter-part">{chapter.partTitle}</span>
                ) : null}
                {chapter.partTitle && !chapter.isPart ? ' · ' : null}
                {chapter.isPart ? `${t('篇首')} · ` : null}
                {t('约')} {displayChars.toLocaleString()} {t('字')}
                {chapterIndex != null && chapterTotal != null && chapterTotal > 0
                  ? ` · ${chapterIndex + 1} / ${chapterTotal} ${t('章')}`
                  : ''}
                {` · ${t('预计')} ${Math.max(1, Math.round(displayChars / 400))} ${t('分钟')}`}
              </div>
              <h1>{chapter.title}</h1>
              <div className="chapter-head-actions">
                {onToggleFocus ? (
                  <Button type="button" className="ghost-button small" onClick={onToggleFocus} title={t('专注阅读')}>
                    <Icon name={focusMode ? 'eyeOff' : 'eye'} size={14} />
                    {focusMode ? t('退出专注') : t('专注')}
                  </Button>
                ) : null}
                {onAdjustStyle ? (
                  <span className="reader-font-controls">
                    <Button
                      type="button"
                      className="ghost-button small"
                      title={t('减小字号')}
                      onClick={() => onAdjustStyle({ fontSize: Math.max(13, style.fontSize - 1) })}
                    >
                      A−
                    </Button>
                    <Button
                      type="button"
                      className="ghost-button small"
                      title={t('增大字号')}
                      onClick={() => onAdjustStyle({ fontSize: Math.min(28, style.fontSize + 1) })}
                    >
                      A+
                    </Button>
                  </span>
                ) : null}
                {/* 「听读」与「播客」原先并排两个按钮，名字近、区别看不见。合成一个「听」下拉：
                    听读=逐句朗读原文，播客=双人对话脚本。用原生 details，两项始终在 DOM 里
                    （只是收起时不可见），入口可达性、快捷键遍历都不变。 */}
                <details
                  className="reader-listen-menu"
                  ref={listenMenuRef}
                  onToggle={(event) => setListenMenuOpen(event.currentTarget.open)}
                >
                  <summary className="ghost-button small">
                    <Icon name="listen" size={14} />
                    {t('听')}
                  </summary>
                  <div className="reader-listen-items" role="menu" aria-label={t('听')}>
                    <Button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        closeListenMenu()
                        onListen()
                      }}
                    >
                      <strong>{t('听读')}</strong>
                      <span>{t('逐句朗读原文')}</span>
                    </Button>
                    <Button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        closeListenMenu()
                        void requestChapterPodcast()
                      }}
                      disabled={podcastBusy || bookPodcast.running}
                      title={t('按本章生成双人播客脚本，生成后直接进听读面板播放')}
                    >
                      <strong>{podcastBusy ? t('生成中…') : t('播客')}</strong>
                      <span>{t('双人对话脚本')}</span>
                    </Button>
                  </div>
                </details>
                <Button type="button" className="ghost-button small" onClick={bookmarkHere}>
                  <Icon name="bookmark" size={14} />
                  {t('书签')}
                </Button>
                <Button type="button" className="ghost-button small" onClick={onOpenXhs}>
                  {t('小红书')}
                </Button>

                {bookForeign ? (
                  <Button
                    type="button"
                    className={`ghost-button small${showTranslation && translatedHtml ? ' is-active' : ''}`}
                    onClick={() => {
                      if (hasTranslation && !translatedHtml) onRetranslateTranslation()
                      else toggleTranslationView()
                    }}
                    disabled={(translationBusy || bookTranslationRunning) && !translatedHtml}
                    title={
                      hasTranslation && !translatedHtml
                        ? t('用新格式重新翻译，保留标题和表格')
                        : hasTranslation
                          ? showTranslation
                            ? t('切回原文')
                            : t('查看 AI 译文')
                          : t('把这章原文翻译成简体中文')
                    }
                  >
                    {translationBusy && !translatedHtml
                      ? translationProgress
                        ? `${t('翻译中')} ${translationProgress.done}/${translationProgress.total}`
                        : t('翻译中…')
                      : !hasTranslation
                        ? t('翻译')
                        : !translatedHtml
                          ? t('重新翻译')
                          : showTranslation
                            ? t('原文')
                            : t('译文')}
                  </Button>
                ) : null}

                {html ? (
                  editing ? (
                    <>
                      <Button
                        type="button"
                        className="primary-button small"
                        onClick={() => void saveBody()}
                        disabled={savingBody}
                      >
                        {savingBody ? t('保存中…') : t('保存正文')}
                      </Button>
                      <Button
                        type="button"
                        className="ghost-button small"
                        onClick={() => void exitEditing()}
                        disabled={savingBody}
                      >
                        {t('取消')}
                      </Button>
                    </>
                  ) : null
                ) : null}
                {imageStatus ? (
                  <span className={`reader-image-status${imageStatusError ? ' is-error' : ''}`} data-tip={imageStatus}>{imageStatus}</span>
                ) : null}

                <div className="reader-more" ref={moreRef}>
                  <Button
                    type="button"
                    className={`ghost-button small${moreOpen ? ' is-active' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={moreOpen}
                    onClick={() => setMoreOpen((value) => !value)}
                  >
                    {t('更多')}
                  </Button>
                  {moreOpen ? (
                    <div className="reader-more-menu" role="menu" aria-label={t('更多操作')}>
                      {pdfBookId ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreOpen(false)
                            setPdfOpen(true)
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="pdf" /></span>
                          <span>{t('原版 PDF')}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreOpen(false)
                          onOpenFormat()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="summary" /></span>
                        <span>{t('排版')}</span>
                      </Button>
                      {/* 「编辑正文」进「更多」：正文编辑是低频动作，占着头部一行反而挤压高频项。 */}
                      {html && !editing ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreOpen(false)
                            setEditing(true)
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="rename" /></span>
                          <span>{t('编辑正文')}</span>
                        </Button>
                      ) : null}
                      {/* 「理解图片」原来在章节头常驻，只有含图章节才出现，却占掉了高频首行的位置；
                          挪进「更多」后仍按同样的条件渲染。 */}
                      {!editing && imageCount > 0 ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreOpen(false)
                            void understandImages()
                          }}
                          disabled={understandingImages}
                          title={t('理解本章图片，并把说明插入正文')}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="focus" /></span>
                          <span>{understandingImages ? t('理解图片中…') : t('理解图片')}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreOpen(false)
                          setEchoOpen(true)
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="echo" /></span>
                        <span>{t('相关笔记')}{echoes.length > 0 ? ` · ${echoes.length}` : ''}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreOpen(false)
                          void openBookPodcastDialog()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="echo" /></span>
                        <span>{t('整本书播客化')}</span>
                      </Button>
                      {bookForeign ? (
                        <Button
                          type="button"
                          role="menuitem"
                          disabled={bookTranslationRunning}
                          onClick={() => {
                            setMoreOpen(false)
                            onTranslateBook()
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="translate" /></span>
                          <span>
                            {bookTranslationRunning
                              ? bookTranslationProgress
                                ? `${t('翻译全书中')} ${bookTranslationProgress.done}/${bookTranslationProgress.total}`
                                : t('翻译全书中…')
                              : bookTranslation && bookTranslation.translated < bookTranslation.total
                                ? `${t('翻译全书')}${
                                    bookTranslation.translated > 0
                                      ? ` · ${t('剩余')} ${bookTranslation.total - bookTranslation.translated} ${t('章')}`
                                      : ''
                                  }`
                                : t('重新翻译全书')}
                          </span>
                        </Button>
                      ) : null}
                      {bookForeign && hasTranslation ? (
                        <Button
                          type="button"
                          role="menuitem"
                          disabled={translationBusy}
                          onClick={() => {
                            setMoreOpen(false)
                            onRetranslateTranslation()
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="translate" /></span>
                          <span>{t('重新翻译')}</span>
                        </Button>
                      ) : null}
                      {onSaveSummary && chapter ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreOpen(false)
                            setSummaryMinutes(Math.max(1, Math.round(sessionSecondsRef.current / 60)))
                            setSummaryOpen(true)
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="summary" /></span>
                          <span>{t('阅读小结')}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreOpen(false)
                          void copyFullText()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="copy" /></span>
                        <span>{fullCopied ? t('已复制') : t('复制全文')}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreOpen(false)
                          void copyDeepLink()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="link" /></span>
                        <span>{linkCopied ? t('已复制链接') : t('复制深链')}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreOpen(false)
                          setCitationOpen(true)
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="cite" /></span>
                        <span>{t('导出引用')}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        aria-pressed={sentenceFocus}
                        onClick={() => {
                          setMoreOpen(false)
                          setSentenceFocus((value) => !value)
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="focus" /></span>
                        <span>{sentenceFocus ? t('退出逐句') : t('逐句专注')}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreOpen(false)
                          onRenameChapter()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="rename" /></span>
                        <span>{t('改名')}</span>
                      </Button>
                      {onReparseBook ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreOpen(false)
                            onReparseBook()
                          }}
                          title={t('章节切分不对时用：按新的规则重新拆分全书章节，笔记会尽量归位')}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="split" /></span>
                          <span>{t('重新拆分章节')}</span>
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </header>
            {bookPodcast.running ? (
              <div className="inline-notice reader-podcast-status" role="status">
                {t('整本书播客进行中')} {bookPodcast.done}/{bookPodcast.total}
                {bookPodcast.currentTitle ? ` · ${bookPodcast.currentTitle}` : ''}
                <Button type="button" className="text-button" onClick={() => void bookPodcast.cancel()}>
                  {t('取消')}
                </Button>
              </div>
            ) : null}
            {podcastError ? (
              <div className="inline-error reader-podcast-status" role="alert">
                {podcastError}
                <Button type="button" className="text-button" onClick={() => setPodcastError(null)}>
                  {t('关闭')}
                </Button>
              </div>
            ) : null}
            {showTranslation && (translatedHtml || translatedText) ? (
              translatedHtml ? (
                <div
                  className="chapter-html translated-text"
                  style={contentStyle}
                  dangerouslySetInnerHTML={{ __html: translatedHtml }}
                />
              ) : (
                <div className="chapter-plain translated-text" style={contentStyle}>
                  {(translatedText ?? '').split(/\n{2,}/).map((paragraph, index) => (
                    <p key={index}>{paragraph}</p>
                  ))}
                </div>
              )
            ) : html ? (
              <div
                key={editing ? 'editing' : 'viewing'}
                ref={contentRef}
                className={`chapter-html${editing ? ' is-editing' : ''}`}
                style={contentStyle}
                contentEditable={editing}
                suppressContentEditableWarning
                spellCheck={false}
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <div className="chapter-plain" style={contentStyle}>
                {chapter.text.split(/\n{2,}/).map((paragraph, index) => {
                  const marker = paragraph.match(/^\[第 (\d+) 页\]\n?/)
                  if (marker) {
                    return (
                      <div key={index}>
                        <div className="page-marker">{t('第')} {marker[1]} {t('页')}</div>
                        <p>{paragraph.slice(marker[0].length)}</p>
                      </div>
                    )
                  }
                  return <p key={index}>{paragraph}</p>
                })}
              </div>
            )}
            <div className="chapter-end">
              {onNextChapter && chapterIndex != null && chapterTotal != null && chapterIndex + 1 < chapterTotal ? (
                <Button type="button" className="primary-button" onClick={onNextChapter}>
                  {t('下一章')}
                </Button>
              ) : (
                <span className="muted">{t('已经是最后一章')}</span>
              )}
              {onNextChapter && chapterIndex != null && chapterTotal != null && chapterIndex + 1 < chapterTotal ? (
                <Checkbox className="auto-next-toggle" checked={autoNext} onChange={(next) => toggleAutoNext(next)} label={t('读到底自动进入下一章')} />
              ) : null}
            </div>
          </article>
        )}
      </div>
      {toolbar && selection ? (
        <ReaderSelectionToolbar
          x={toolbar.x}
          y={toolbar.y}
          selection={selection}
          selectedMarkIds={selectedMarks.map((mark) => mark.id)}
          onCreateMark={onCreateMark}
          onClearMarks={onClearMarks}
          onExplore={onExplore}
          onAsk={onAsk}
          onExcerpt={onExcerpt}
          onMarginNote={onMarginNote}
          onShareQuote={onShareQuote}
          onListenSelection={onListenSelection}
          onDismiss={() => {
            setSelection('')
            setToolbar(null)
          }}
          onNotify={celebrate}
        />
      ) : null}
      {pendingFix ? (
        <TextDiffDialog
          title={t('代码修复对比')}
          before={pendingFix.code}
          after={pendingFix.fixed}
          applyLabel={t('应用修复')}
          onApply={() => {
            const pending = pendingFix
            setPendingFix(null)
            void (async () => {
              if (!chapter) return
              try {
                const result = await bridge.applyCodeFix(chapter.id, pending.code, pending.fixed)
                applyChapterHtml(chapter.id, result.html)
                onNotify?.({
                  kind: 'info',
                  text: result.changed
                    ? `${t('已修复代码')}${pending.model ? ` · ${pending.model}` : ''}`
                    : t('代码没有需要修复的地方'),
                })
              } catch (error) {
                onNotify?.({ kind: 'error', text: messageOf(error) })
              }
            })()
          }}
          onClose={() => setPendingFix(null)}
        />
      ) : null}
      <CodeReviewDialog
        open={Boolean(codeReview?.open)}
        loading={codeReview?.loading ?? false}
        code={codeReview?.code ?? ''}
        language={codeReview?.language ?? ''}
        review={codeReview?.review ?? ''}
        error={codeReview?.error ?? null}
        model={codeReview?.model ?? ''}
        onClose={() => setCodeReview(null)}
      />

      {citationOpen ? (
        <CitationDialog
          open={citationOpen}
          title={bookTitle}
          author={bookAuthor}
          onClose={() => setCitationOpen(false)}
        />
      ) : null}
      {summaryOpen && chapter && onSaveSummary ? (
        <ReadingSummaryDialog
          chapterId={chapter.id}
          bookTitle={bookTitle}
          chapterTitle={chapter.title}
          minutes={summaryMinutes}
          onSave={onSaveSummary}
          onClose={() => setSummaryOpen(false)}
        />
      ) : null}
      {pdfOpen && pdfBookId ? (
        <PdfOriginalView
          bookId={pdfBookId}
          chapterId={chapter?.id ?? null}
          title={pdfBookTitle ?? bookTitle}
          initialPage={pdfPage}
          onClose={() => setPdfOpen(false)}
        />
      ) : null}
      {echoOpen && chapter ? (
        <EchoDialog
          bookTitle={bookTitle}
          chapterTitle={chapter.title}
          excerpt={excerpt}
          echoes={echoes}
          onOpen={(echo) => {
            setEchoOpen(false)
            onOpenEcho(echo)
          }}
          onClose={() => setEchoOpen(false)}
        />
      ) : null}

      {podcastPreflight && chapter ? (
        <GenerationPreflight
          open
          title={`${bookTitle} · ${chapter.title}`}
          chars={podcastPreflight.chars}
          model={podcastPreflight.model}
          provider={podcastPreflight.provider}
          mode={podcastPreflight.mode}
          images={0}
          pricing={podcastPreflight.pricing ?? undefined}
          onConfirm={() => {
            setPodcastPreflight(null)
            void runChapterPodcast()
          }}
          onCancel={() => setPodcastPreflight(null)}
          onOpenSettings={() => {
            setPodcastPreflight(null)
            onNotify?.({ kind: 'info', text: t('请在右上角设置里检查模型与价格。') })
          }}
        />
      ) : null}

      {bookDialog ? (
        <div className="modal-backdrop" onMouseDown={() => setBookDialog(null)}>
          <div
            className="modal podcast-book-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t('整本书播客化')}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <h2>{t('整本书播客化')}</h2>
                <p className="modal-subtitle">{bookTitle}</p>
              </div>
              <Button type="button" className="icon-button" onClick={() => setBookDialog(null)} aria-label={t('关闭')}>
                <CloseIcon />
              </Button>
            </div>
            <p>{t('将按章节排队生成双人播客脚本：已有脚本的章节直接复用，单集失败会记录并继续后面的章节；取消只停止后续章节，已完成集保留。')}</p>
            <p className="podcast-book-estimate">
              {t('共')} {bookDialog.chapters} {t('章')} · {t('预计 token')} {bookDialog.tokens} · {t('预计费用')} {bookDialog.cost}
            </p>
            <p className="field-hint">
              {t('「脚本 + 合成 MP3」需要千问 TTS Key：合成在后台逐集进行，完成后可在播客面板导出整本或单集。')}
            </p>
            <div className="modal-footer">
              <div className="modal-footer-actions">
                <Button type="button" className="ghost-button small" disabled={bookDialogBusy} onClick={() => void startBookPodcast('script')}>
                  {t('仅生成脚本')}
                </Button>
                <Button type="button" className="primary-button small" disabled={bookDialogBusy} onClick={() => void startBookPodcast('script-audio')}>
                  {t('脚本 + 合成 MP3')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {podcastPanel ? (
        <ListenPanel
          key={`${podcastPanel.context.chapterId}:${podcastPanel.context.run?.runId ?? 'single'}`}
          title={podcastPanel.title}
          text={podcastPanel.text}
          scope={podcastPanel.context.chapterId}
          contentId={podcastPanel.context.artifactId}
          podcast={podcastPanel.context}
          episodes={podcastPanel.episodes}
          onPodcastChanged={() => void refreshPanelEpisodes()}
          onPodcastWholeBook={() => void openBookPodcastDialog()}
          onClose={() => setPodcastPanel(null)}
        />
      ) : null}
    </section>
  )
}
