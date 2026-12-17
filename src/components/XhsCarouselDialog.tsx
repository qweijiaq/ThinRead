import { LoadingStatus } from './Skeleton.js'
import { Button, Field } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'

import { XHS_AUDIT_LIMITS } from '../../shared/types.js'
import type { ChapterMeta, Note, XhsCoverageAudit } from '../../shared/types.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Select } from './Select.js'
import {
  planXhsCarousel,
  renderXhsPage,
  xhsPageFilename,
  type XhsCarouselPlan,
  type XhsScope,
  type XhsTheme,
} from '../lib/xhs-carousel.js'

/** 释放一批预览图的对象 URL。重建、清空、卸载都要走它，避免长图 base64/blob 常驻。 */
function revokeUrls(urls: readonly string[]): void {
  for (const url of urls) URL.revokeObjectURL(url)
}

/**
 * 覆盖检查的规模口径（#248）：限额的唯一来源是 `shared/types.ts` 的 `XHS_AUDIT_LIMITS`，
 * 主进程（`electron/ai/xhs-coverage.ts`）按它截断，这里只是照它估 token 与费用，两侧共用同一处常量。
 */
const XHS_AUDIT_MAX_CHAPTER_CHARS = XHS_AUDIT_LIMITS.maxChapterChars
const XHS_AUDIT_MAX_TOTAL_CHARS = XHS_AUDIT_LIMITS.maxTotalChars
/** 卡片正文进 prompt 的上限（与主进程一致）。 */
const XHS_AUDIT_MAX_CARD_CHARS = XHS_AUDIT_LIMITS.maxCardsChars
/** 覆盖检查的输出预算：与主进程 `electron/ai/xhs-coverage.ts` 的 `maxOutputTokens` 一致（4,000）。 */
const XHS_AUDIT_OUTPUT_TOKENS = 4_000
/** 字符 → token 的粗估系数（中英混排取 0.7 token/字）。 */
const CHARS_PER_TOKEN_RATIO = 0.7

/**
 * AI 起标题时送进模型的上下文（#78）：最多取前 14 条笔记、拼起来截到 9000 字符。
 * 这是提示词预算，不是排版参数 —— 多于此只会挤掉后面章节的内容、抬高单价。
 */
const TITLE_CONTEXT_MAX_NOTES = 14
const TITLE_CONTEXT_MAX_CHARS = 9_000

/** 只在导出/复制的那一刻把 blob 转成 data URL（`bridge.saveImage/copyImage` 只接受 data URL）。 */
async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('blob read failed'))
    reader.readAsDataURL(blob)
  })
}

interface XhsCarouselDialogProps {
  bookId?: string
  bookTitle?: string
  author?: string
  chapters?: ChapterMeta[]
  chapterId?: string | null
  chapterTitle?: string | null
  initialScope?: XhsScope
  onClose(): void
  /**
   * 外部排好的整套页面（年度报告走 `planYearReportCarousel`）。给了它就不再读笔记、不再本地排版：
   * 「内容 / 检查」区块隐藏，预览与保存/复制链路复用同一套实现。
   */
  fixedPlan?: XhsCarouselPlan | null
  /** 固定 plan 模式的弹窗标题（默认仍是「这一章/整本书的小红书图文」口径）。 */
  headingOverride?: string
  /** 导出文件名前缀（年度报告带年份）；缺省仍为「页边-」。 */
  filePrefix?: string
  /** 「保存全部」的默认目录名；缺省为 `{plan.title} - 小红书`。 */
  exportFolderName?: string
}

/** 渲染小红书轮播对话框组件。 */
export function XhsCarouselDialog({
  bookId = '',
  bookTitle = '',
  author = '',
  chapters = [],
  chapterId,
  initialScope = 'chapter',
  onClose,
  fixedPlan = null,
  headingOverride,
  filePrefix,
  exportFolderName,
}: XhsCarouselDialogProps): JSX.Element {
  useLocale()
  const chapterOptions = useMemo(
    () => chapters.filter((chapter) => !chapter.hidden && chapter.chars > 0),
    [chapters],
  )
  const [scope, setScope] = useState<XhsScope>(initialScope)
  const [selectedChapterId, setSelectedChapterId] = useState(
    chapterId ?? chapterOptions.find((chapter) => chapter.kind === 'content')?.id ?? chapterOptions[0]?.id ?? null,
  )
  const selectedChapter = useMemo(
    () => chapterOptions.find((chapter) => chapter.id === selectedChapterId) ?? null,
    [chapterOptions, selectedChapterId],
  )
  const [concise, setConcise] = useState(false)
  const [notes, setNotes] = useState<Note[]>([])
  const [loading, setLoading] = useState(true)
  /** 只表示「读不到笔记」这类数据错误：它是排版的前置条件，只有它会清空 plan/previews。 */
  const [error, setError] = useState<string | null>(null)
  /** 保存/复制/检查/渲染这类动作失败：不能连坐清掉已经排好的预览。 */
  const [actionError, setActionError] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [titleTouched, setTitleTouched] = useState(false)
  const [titleBusy, setTitleBusy] = useState(false)
  const [theme, setTheme] = useState<XhsTheme>('ink')
  const [brand, setBrand] = useState(() => {
    try {
      return localStorage.getItem('reading-notes-share-brand') ?? ''
    } catch {
      return ''
    }
  })
  const [plan, setPlan] = useState<XhsCarouselPlan | null>(null)
  /**
   * 预览图是 `URL.createObjectURL(blob)`，不再是整页尺寸（1080×1440）的 PNG dataURL（#201）。
   *
   * 原来每页都把 base64 常驻在 state 里，几十页就是数十 MB 字符串，切主题重建时旧数组只是被
   * 覆盖、不会被释放；下方的 `xhs-thumbs` 又把这些全尺寸 dataURL 再塞进一批 `<img>`。
   * 现在：大图与缩略图共用同一个对象 URL（同一资源只解码一次），重建/清空/卸载时统一 revoke，
   * 原始 blob 留在 `pageBlobsRef` 里供导出时按需转 data URL。
   */
  const [previews, setPreviews] = useState<string[]>([])
  const previewUrlsRef = useRef<string[]>([])
  const pageBlobsRef = useRef<Blob[]>([])
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState<'save-all' | 'save-one' | 'copy' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [audit, setAudit] = useState<XhsCoverageAudit | null>(null)
  const [auditBusy, setAuditBusy] = useState(false)
  const [supplements, setSupplements] = useState<Note[]>([])
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose, 'button')
  const overlayClose = useOverlayClose(onClose)

  /** 换一套预览图：先释放上一批对象 URL，再把新的 url/blob 记到 ref 与 state 里。 */
  function replacePreviews(urls: string[], blobs: Blob[]): void {
    revokeUrls(previewUrlsRef.current)
    previewUrlsRef.current = urls
    pageBlobsRef.current = blobs
    setPreviews(urls)
  }

  // 关闭弹窗时释放最后一批预览图：几十张长图的对象 URL 不 revoke 会一直占着内存。
  useEffect(
    () => () => {
      revokeUrls(previewUrlsRef.current)
      previewUrlsRef.current = []
      pageBlobsRef.current = []
    },
    [],
  )

  useEffect(() => {
    // 固定 plan（年度报告等外部排版）模式：不读笔记、不清外部塞进来的 plan/previews，
    // 只把 `loading` 落下来让预览链路开跑。
    if (fixedPlan) {
      setLoading(false)
      setError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    setActionError(null)
    setNotes([])
    setPlan(null)
    replacePreviews([], [])
    // 换范围/换章节才算换了一套内容：页码归零，改标题/署名时不再跳回第 1 页。
    setIndex(0)
    setNotice(null)
    setAudit(null)
    setSupplements([])
    setTitle('')
    setTitleTouched(false)
    // `scope === 'chapter'` 但章节不可用（`chapterOptions` 被 hidden / 0 字过滤空，或外部传入的
    // `chapterId` 不在可选项里）时不能退回 `listNotes(bookId)` 全书笔记：`planXhsCarousel` 仍会收到
    // `scope: 'chapter'` + `chapterTitle: null`，排出来的是整本书的卡片却挂着「这一章」的标题。
    // 这里直接停住并要求用户选章（或切到「整本书」），不静默降级成全书内容。
    if (scope === 'chapter' && !selectedChapter) {
      setLoading(false)
      setError(
        chapterOptions.length === 0
          ? t('这本书还没有可排版的章节，请改用整本书。')
          : t('请选择要排版的章节。'),
      )
      return () => {
        cancelled = true
      }
    }
    const request = scope === 'chapter' && selectedChapterId
      ? bridge.listNotes(bookId, selectedChapterId)
      : bridge.listNotes(bookId)
    request
      .then((items) => {
        if (cancelled) return
        setNotes(items)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // 依赖只留「内容身份」：`bookTitle` 与 `selectedChapter?.title` 在 effect 体内根本没用过，
    // 却会在章节改名 / 书名状态变化时把 `title`、`titleTouched`、`notice`、`audit`、`supplements`、
    // `plan`、`previews` 全部重置（用户手写的封面标题和刚加入的补漏卡被静默丢弃）。
    // `chapterOptions` 是 `chapters` 的 memo，用来判断「这一章」是否真的可排版（见上面的守卫）。
  }, [bookId, chapterOptions, scope, selectedChapterId, fixedPlan])

  /**
   * 封面标题 / 署名做 320ms 防抖后再提交给排版：布局 effect 一旦重跑就会整册重新
   * `renderXhsPage` + `toDataURL`（长书几十页），每敲一个字符都全量重算会把主线程占死。
   * 输入框本身仍然是即时回显的。
   */
  const [planTitle, setPlanTitle] = useState('')
  const [planBrand, setPlanBrand] = useState(brand)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPlanTitle(titleTouched ? title : '')
      setPlanBrand(brand)
    }, 320)
    return () => window.clearTimeout(timer)
  }, [title, titleTouched, brand])

  useEffect(() => {
    // 固定 plan：直接采用外部排好的整套页面，不再从笔记本地排版。
    if (fixedPlan) {
      setPlan(fixedPlan)
      return
    }
    if (loading || error || notes.length === 0) {
      setPlan(null)
      return
    }
    const canvas = canvasRef.current
    if (!canvas) return
    try {
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error(t('无法创建画布。'))
      const next = planXhsCarousel({
        scope,
        bookTitle,
        author,
        chapterId: selectedChapterId,
        chapterTitle: selectedChapter?.title ?? null,
        chapters,
        notes: [...notes, ...supplements],
        brand: planBrand,
        concise,
        title: planTitle,
        measure: ctx,
      })
      setPlan(next)
      // 自动补的标题只填输入框，不回灌排版（planTitle 仍为空），避免首屏白跑第二遍全量渲染。
      if (!titleTouched && !title && next.title) setTitle(next.title)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }, [author, bookTitle, chapters, concise, error, loading, notes, planBrand, planTitle, scope, selectedChapter?.title, selectedChapterId, supplements, fixedPlan])

  useEffect(() => {
    if (!plan || plan.totalCards === 0 || plan.pages.length === 0) {
      replacePreviews([], [])
      return
    }
    let cancelled = false
    void (async () => {
      await document.fonts.ready
      if (cancelled) return
      const canvas = canvasRef.current
      if (!canvas) return
      const urls: string[] = []
      const blobs: Blob[] = []
      let committed = false
      try {
        for (let pageIndex = 0; pageIndex < plan.pages.length; pageIndex++) {
          if (cancelled) return
          renderXhsPage(canvas, plan, pageIndex, theme)
          const blob = await new Promise<Blob | null>((resolve) => {
            canvas.toBlob((value) => resolve(value), 'image/png')
          })
          if (cancelled) return
          if (!blob) throw new Error(t('预览图生成失败，请重试。'))
          urls.push(URL.createObjectURL(blob))
          blobs.push(blob)
          // 长书可能有几十页；分帧渲染，避免一次占满主线程。
          if (pageIndex % 2 === 0) await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)))
        }
        if (cancelled) return
        committed = true
        replacePreviews(urls, blobs)
        setIndex((current) => Math.min(current, Math.max(0, urls.length - 1)))
      } catch (err) {
        if (!cancelled) setActionError(err instanceof Error ? err.message : String(err))
      } finally {
        // 半途取消/失败时，已经建出来的对象 URL 必须立刻释放，否则每次换主题都漏一批长图。
        if (!committed) revokeUrls(urls)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [plan, theme])

  const currentPreview = previews[index] ?? ''
  const coverage = useMemo(() => {
    if (!plan) return null
    return { total: plan.totalCards, covered: plan.coveredCards, pages: plan.pages.length }
  }, [plan])

  /** 切换作用域。 */
  function switchScope(next: XhsScope): void {
    if (next === scope) return
    setScope(next)
    setTitle('')
    setTitleTouched(false)
  }

  /** 请求模型为当前内容生成小红书标题建议。 */
  async function suggestTitle(): Promise<void> {
    if (titleBusy || loading) return
    setTitleBusy(true)
    setNotice(null)
    try {
      const source = notes
        .slice(0, TITLE_CONTEXT_MAX_NOTES)
        .map((note) => `${note.title}\n${note.content}`)
        .join('\n\n')
        .slice(0, TITLE_CONTEXT_MAX_CHARS)
      const result = await bridge.optimizeShareCopy({
        title: plan?.title || bookTitle,
        body: source,
        kind: 'xhs',
      })
      if (result.title) {
        setTitle(result.title)
        setTitleTouched(true)
        setNotice(result.note ?? null)
      }
    } catch (err) {
      // 起标题失败走错误通道（#78）：写进 `notice` 会被渲染成 `inline-notice`（`aria-live="polite"`
      // 的 status），与同文件其它失败路径（`setActionError` → `inline-error` + `role="alert"`）不一致，
      // 读屏也不会当成错误播报。用 `actionError` 而不是 `error`：后者是「读不到笔记」的前置错误，
      // 会连坐清空已经排好的 previews。
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setTitleBusy(false)
    }
  }

  /** 运行覆盖率审计。 */
  async function runCoverageAudit(): Promise<void> {
    if (!plan || plan.cards.length === 0 || auditBusy) return
    const scopeChapters =
      scope === 'chapter'
        ? chapterOptions.filter((chapter) => chapter.id === selectedChapterId)
        : chapterOptions
    const chapterChars = Math.min(
      XHS_AUDIT_MAX_TOTAL_CHARS,
      scopeChapters.reduce((sum, chapter) => sum + Math.min(XHS_AUDIT_MAX_CHAPTER_CHARS, chapter.chars), 0),
    )
    // Wave B：审计输入是笔记原文（排版截断只用于图片展示）。按主进程预算估算卡片字符：
    // 单卡 ≤1600 字，超过单批 12k 预算自动分批（最多 4 批），章节正文每批重复计入输入。
    const byNoteId = new Map<string, Note>()
    for (const note of [...notes, ...supplements]) byNoteId.set(note.id, note)
    const auditCards = plan.cards.map((card) => {
      const source = byNoteId.get(card.id)
      const content = source
        ? `${source.title}\n${source.content}`.trim()
        : `${card.heading}${card.body ? `\n${card.body}` : ''}`.trim()
      return {
        title: source?.title.trim() || card.heading,
        content,
        chapterTitle: card.chapterTitle,
      }
    })
    const cardChars = auditCards.reduce(
      (sum, card) => sum + Math.min(1_600, card.content.length + card.title.length) + 16,
      0,
    )
    const cardBatches = Math.min(4, Math.max(1, Math.ceil(cardChars / XHS_AUDIT_MAX_CARD_CHARS)))
    const inputTokens = Math.ceil(
      (chapterChars * cardBatches + Math.min(XHS_AUDIT_MAX_CARD_CHARS * cardBatches, cardChars)) *
        CHARS_PER_TOKEN_RATIO,
    )
    const outputTokens = XHS_AUDIT_OUTPUT_TOKENS * cardBatches
    const settings = await bridge.getSettings().catch(() => null)
    const price = settings ? settings.aiPricing[settings.notesModel || settings.model] : null
    const costHint = price
      ? `，${t('估算约')} ¥${(
          (inputTokens / 1_000_000) * price.inputPerMTokens +
          (outputTokens / 1_000_000) * price.outputPerMTokens
        ).toFixed(3)}`
      : ''
    const confirmed = await confirmDialog({
      title: t('AI 覆盖检查'),
      message: `${t('本次会检查')} ${scopeChapters.length || 1} ${
        cardBatches > 1
          ? t('章；卡片较长，将分 {n} 次模型请求检查（章节正文每批重复计费）；预计输入约').replace(
              '{n}',
              String(cardBatches),
            )
          : t('章，发起 1 次模型请求；预计输入约')
      } ${inputTokens.toLocaleString()} token，${t('输出约')} ${outputTokens.toLocaleString()} token${costHint}。${t('实际费用以你在设置里填写/配置的价格为准；继续？')}`,
      confirmLabel: t('开始检查'),
    })
    if (!confirmed) return
    setAuditBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      const result = await bridge.auditXhsCoverage({
        bookId,
        chapterId: scope === 'chapter' ? selectedChapterId ?? null : null,
        cards: auditCards,
      })
      setAudit(result)
      setNotice(result.note)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setAuditBusy(false)
    }
  }

  /** 添加缺失项到计划。 */
  function addMissingToPlan(): void {
    if (!audit) return
    const now = new Date().toISOString()
    const additions: Note[] = audit.missing.map((item) => ({
      id: item.id,
      bookId,
      chapterId: item.chapterId ?? (scope === 'chapter' ? selectedChapterId ?? null : null),
      kind: 'point',
      title: item.point.slice(0, 60),
      content: item.point,
      quote: item.evidence || null,
      quoteVerified: false,
      author: 'ai',
      edited: false,
      tags: [t('覆盖补漏')],
      section: null,
      importance: 3,
      role: t('AI 覆盖检查补漏'),
      divergences: [],
      createdAt: now,
      updatedAt: now,
    }))
    setSupplements((current) => {
      const ids = new Set(current.map((note) => note.id))
      return [...current, ...additions.filter((note) => !ids.has(note.id))]
    })
    setNotice(`${t('已把')} ${additions.length} ${t('条补漏加入图文，重新生成预览即可看到。')}`)
  }

  /** 保存全部。 */
  async function saveAll(): Promise<void> {
    if (!plan || plan.totalCards === 0 || previews.length === 0 || busy) return
    setBusy('save-all')
    setActionError(null)
    setNotice(null)
    try {
      // 只在保存这一刻才把 blob 转 data URL（主进程接口只收 data URL）；原先这份 base64
      // 是常驻在 state 里的，现在退化成保存期间的一次性峰值。
      const images = await Promise.all(
        pageBlobsRef.current.map(async (blob, pageIndex) => ({
          dataUrl: await blobToDataUrl(blob),
          name: xhsPageFilename(plan, pageIndex, filePrefix),
        })),
      )
      const result = await bridge.saveImages(images, exportFolderName ?? `${plan.title}${t(' - 小红书')}`)
      if (!result.saved) {
        // 用户在系统目录选择框里取消：主进程返回 `saved: false`，原来这里什么都不做，
        // 界面静默、用户以为已经保存（#79）。
        setNotice(t('已取消保存。'))
      } else if (result.count < images.length) {
        // `count` 是真正写出去的张数：部分失败时不能按成功文案报（#79）。
        setNotice(`${t('已保存')} ${result.count}/${images.length} ${t('张，其余保存失败，请重试。')}`)
      } else if (result.path) {
        setNotice(`${t('已保存')} ${result.count} ${t('张到')} ${result.path}`)
      } else {
        setNotice(`${t('已保存')} ${result.count} ${t('张，请在下载目录查看。')}`)
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  /** 保存当前。 */
  async function saveCurrent(): Promise<void> {
    const blob = pageBlobsRef.current[index]
    if (!plan || !blob || busy) return
    setBusy('save-one')
    setActionError(null)
    setNotice(null)
    try {
      const result = await bridge.saveImage(await blobToDataUrl(blob), xhsPageFilename(plan, index, filePrefix))
      if (result.saved) setNotice(`${t('已保存到')} ${result.path}`)
      else setNotice(t('已取消保存。'))
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  /** 复制当前。 */
  async function copyCurrent(): Promise<void> {
    const blob = pageBlobsRef.current[index]
    if (!blob || busy) return
    setBusy('copy')
    setActionError(null)
    setNotice(null)
    try {
      await bridge.copyImage(await blobToDataUrl(blob))
      setNotice(`${t('第')} ${index + 1} ${t('张已复制。')}`)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const modalTitle =
    headingOverride ??
    (plan?.scope === 'book' || (scope === 'book' && !plan) ? t('整本书的小红书图文') : t('这一章的小红书图文'))
  const emptyHint =
    scope === 'chapter'
      ? t('先在这一章的笔记面板生成读薄稿和核心卡片，再来做图文。')
      : t('先给至少一章生成读薄稿和核心卡片，再来做整本图文。')

  return (
    <div className="modal-backdrop xhs-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="xhs-modal"
        role="dialog"
        aria-modal="true"
        aria-label={modalTitle}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="xhs-head">
          <div>
            <p className="xhs-kicker">{fixedPlan ? 'YEAR REPORT / 3:4' : 'XHS CAROUSEL / 3:4'}</p>
            <h2>{modalTitle}</h2>
            <p>
              {fixedPlan
                ? `${t('年度报告')} · ${fixedPlan.pages.length} ${t('页')}`
                : loading
                  ? t('正在读取知识点…')
                  : coverage
                    ? concise && coverage.covered < coverage.total
                      ? `${t('精选')} ${coverage.covered} / ${coverage.total} ${t('个知识点')} · ${coverage.pages} ${t('页')}`
                      : `${t('全部')} ${coverage.total} ${t('个知识点')} · ${coverage.pages} ${t('页')}`
                    : t('还没有可排的知识点')}
            </p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className="xhs-layout">
          <div className="xhs-preview-pane">
            {loading ? (
              <div className="xhs-preview-frame" aria-busy="true">
                <LoadingStatus label={t('正在整理知识点…')} />
              </div>
            ) : error ? (
              <div className="xhs-empty error-text">{error}</div>
            ) : !plan || plan.totalCards === 0 || plan.pages.length === 0 ? (
              <div className="xhs-empty">
                <strong>{t('还没有核心观点')}</strong>
                <span>{emptyHint}</span>
                {actionError ? <span className="error-text" role="alert">{actionError}</span> : null}
              </div>
            ) : (
              <>
                <div className="xhs-preview-frame">
                  {currentPreview ? <img src={currentPreview} alt={`${t('小红书图文第')} ${index + 1} ${t('页')}`} /> : <span>{t('正在排版…')}</span>}
                </div>
                <div className="xhs-pager">
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => setIndex((current) => Math.max(0, current - 1))}
                    disabled={busy !== null || index === 0}
                  >
                    {t('上一张')}
                  </Button>
                  <span>
                    {String(index + 1).padStart(2, '0')} / {String(previews.length).padStart(2, '0')}
                  </span>
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => setIndex((current) => Math.min(previews.length - 1, current + 1))}
                    disabled={busy !== null || index >= previews.length - 1}
                  >
                    {t('下一张')}
                  </Button>
                </div>
                <div className="xhs-preview-actions">
                  <Button
                    type="button"
                    className="primary-button small"
                    onClick={() => void copyCurrent()}
                    disabled={busy !== null || !currentPreview}
                  >
                    {busy === 'copy' ? t('复制中…') : t('复制当前页')}
                  </Button>
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void saveCurrent()}
                    disabled={busy !== null || !currentPreview}
                  >
                    {busy === 'save-one' ? t('保存中…') : t('保存当前页')}
                  </Button>
                </div>
                {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}
                {actionError ? <div className="inline-error" role="alert">{actionError}</div> : null}
                <div className="xhs-thumbs" aria-label={t('小红书图文页')}>
                  {previews.map((url, pageIndex) => (
                    <Button
                      key={pageIndex}
                      type="button"
                      className={`xhs-thumb${pageIndex === index ? ' active' : ''}`}
                      onClick={() => setIndex(pageIndex)}
                      aria-label={`${t('第')} ${pageIndex + 1} ${t('页')}`}
                    >
                      <img src={url} alt="" />
                      <span>{String(pageIndex + 1).padStart(2, '0')}</span>
                    </Button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="xhs-controls">
            <section className="xhs-section">
              <h3>{t('内容')}</h3>
            {fixedPlan ? (
              <p className="share-hint">{t('报告卡片来自本机年度阅读数据：切主题、改署名后直接导出。')}</p>
            ) : (
            <>
            {chapterOptions.length > 0 ? (
              <div className="xhs-control-group">
                <span className="xhs-control-label">{t('范围')}</span>
                <div className="share-segmented">
                  <Button
                    type="button"
                    className={scope === 'chapter' ? 'active' : ''}
                    onClick={() => switchScope('chapter')}
                  >
                    {t('这一章')}
                  </Button>
                  <Button
                    type="button"
                    className={scope === 'book' ? 'active' : ''}
                    onClick={() => switchScope('book')}
                  >
                    {t('整本书')}
                  </Button>
                </div>
                {scope === 'chapter' ? (
                  <Select
                    className="xhs-chapter-select"
                    value={selectedChapterId ?? ''}
                    onChange={(value) => {
                      setSelectedChapterId(value)
                      setTitle('')
                      setTitleTouched(false)
                      if (scope !== 'chapter') setScope('chapter')
                    }}
                    ariaLabel={t('选择章节')}
                    options={chapterOptions.map((chapter) => ({ value: chapter.id, label: chapter.title }))}
                  />
                ) : null}
              </div>
            ) : null}

            <div className="xhs-control-group">
              <span className="xhs-control-label">{t('篇幅')}</span>
              <div className="share-segmented">
                <Button type="button" className={!concise ? 'active' : ''} onClick={() => setConcise(false)}>
                  {t('全部知识点')}
                </Button>
                <Button type="button" className={concise ? 'active' : ''} onClick={() => setConcise(true)}>
                  {t('精选 7 条')}
                </Button>
              </div>
              <p className="share-hint">
                {t('精选会挑出更适合作为观点的卡片，排成一条叙事线；完整版会排进全部知识点。')}
              </p>
            </div>

            <div className="share-field">
              <div className="share-field-head">
                <span>{t('封面标题')}</span>
                <Button
                  type="button"
                  className="text-button"
                  onClick={() => void suggestTitle()}
                  disabled={titleBusy || loading || notes.length === 0}
                >
                  {titleBusy ? t('起标题中…') : t('AI 起标题')}
                </Button>
              </div>
              <Field
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value)
                  setTitleTouched(true)
                }}
                placeholder={bookTitle}
              />
            </div>
            </>
            )}
            </section>

            <section className="xhs-section">
              <h3>{t('样式')}</h3>
            <label className="share-field">
              {t('署名 / 品牌（可选）')}
              <Field
                value={brand}
                onChange={(event) => {
                  setBrand(event.target.value)
                  try {
                    localStorage.setItem('reading-notes-share-brand', event.target.value)
                  } catch {
                    // 忽略存储失败。
                  }
                }}
                placeholder={t('例如 @你的名字')}
              />
            </label>

            <div className="xhs-control-group">
              <span className="xhs-control-label">{t('主题')}</span>
              <div className="share-segmented compact">
                <Button type="button" className={theme === 'paper' ? 'active' : ''} onClick={() => setTheme('paper')}>
                  {t('纸')}
                </Button>
                <Button type="button" className={theme === 'ink' ? 'active' : ''} onClick={() => setTheme('ink')}>
                  {t('墨')}
                </Button>
                <Button type="button" className={theme === 'sage' ? 'active' : ''} onClick={() => setTheme('sage')}>
                  {t('苔绿')}
                </Button>
              </div>
            </div>

            </section>

            <section className="xhs-section">
              <h3>{fixedPlan ? t('提示') : t('检查')}</h3>
            {!fixedPlan && coverage ? (
              <div className={`xhs-coverage${coverage.total > 0 && coverage.covered === coverage.total ? ' complete' : ''}`}>
                <strong>{coverage.covered} / {coverage.total}</strong>
                <span>{t('知识点已覆盖')}</span>
              </div>
            ) : null}

            {plan?.warnings.length ? (
              <div className="xhs-warnings">
                {plan.warnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </div>
            ) : null}

            {fixedPlan ? null : (
            <div className="xhs-audit">
              <div className="xhs-audit-head">
                <strong>{t('原书覆盖检查')}</strong>
                <Button
                  type="button"
                  className="ghost-button small"
                  onClick={() => void runCoverageAudit()}
                  disabled={auditBusy || !plan || plan.cards.length === 0}
                >
                  {auditBusy ? t('检查中…') : t('用 AI 检查漏点')}
                </Button>
              </div>
              <p className="share-hint">
                {t('覆盖报告只统计已有卡片。AI 检查按每章前 1 万字符、全书最多 3.6 万字符抽取原文找漏点；补漏卡只用于本次图文，不写入笔记。')}
              </p>
              {audit ? (
                <div className="xhs-audit-result">
                  <span>
                    {audit.checkedChapters} {t('节')} · {audit.missing.length} {t('个疑似漏点')}
                  </span>
                  {audit.missing.slice(0, 8).map((item) => (
                    <div key={item.id} className="xhs-audit-item">
                      <em>{item.chapterTitle ?? t('未分章')}</em>
                      <span>{item.point}</span>
                    </div>
                  ))}
                  {audit.missing.length > 0 ? (
                    <Button type="button" className="text-button" onClick={addMissingToPlan}>
                      {t('把')} {audit.missing.length} {t('条补漏加入本次图文')}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
            )}

            <p className="share-hint">
              {fixedPlan
                ? t('年度报告共 6–9 张：封面、数据卡、金句与结尾，每张只出现一次。')
                : t('每一张卡片只出现一次；长卡片会自动续页，不截断正文。整本书会按章节顺序编排。')}
            </p>

            </section>

            <div className="xhs-save-bar">
            <Button
              type="button"
              className="primary-button"
              onClick={() => void saveAll()}
              disabled={busy !== null || !plan || plan.totalCards === 0 || previews.length === 0}
            >
              {busy === 'save-all' ? t('保存中…') : `${t('保存全部')} ${previews.length || 0} ${t('张 PNG')}`}
            </Button>
            </div>
            {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}
          </div>
        </div>

        <canvas ref={canvasRef} className="share-canvas" aria-hidden="true" />
      </div>
    </div>
  )
}
