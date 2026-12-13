import { Button, Field, TextArea } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'

import { messageOf } from '../lib/errors.js'
import { t, useLocale } from '../lib/i18n.js'
import { collectStepUsage, diffStepUsage, receiptText, type StepUsage } from '../lib/ai-cost.js'
import { requestOpenSettings } from '../lib/app-events.js'
import { PROVIDER_PRESETS } from '../../shared/types.js'
import type { SettingsView } from '../../shared/types.js'
import { Checkbox } from './Checkbox.js'
import { GenerationPreflight } from './GenerationPreflight.js'

import {
  renderShareCard,
  shareFilename,
  shareText,
  type ShareBook,
  type ShareCardInput,
  type ShareNote,
  type ShareRatio,
  type ShareTemplate,
  type ShareTheme,
} from '../lib/share-card.js'

interface ShareDialogProps {
  note?: ShareNote | null
  book?: ShareBook | null
  notes?: ShareNote[] | null
  initialTemplate?: ShareTemplate
  onClose(): void
}

// 只存中文原文，不在模块级调 `t()`：`t()` 读 i18n.ts 的模块级 `locale`，模块 import 时求值
// 一次就固化，运行期切语言后（`useLocale()` 只重渲染）模板名与提示语仍停在启动时那种语言，
// 同一块 UI 会出现中英混杂（#150）。渲染处的 `t(option.label)` / `t(TEMPLATE_HINT[...])` 是唯一一次翻译。
const TEMPLATE_OPTIONS: Array<{ value: ShareTemplate; label: string }> = [
  { value: 'quote', label: '金句卡' },
  { value: 'knowledge', label: '知识卡' },
  { value: 'condensed', label: '读薄卡' },
  { value: 'book', label: '整本书' },
  { value: 'deck', label: '长图' },
  { value: 'badge', label: '里程碑' },
]

const TEMPLATE_HINT: Record<ShareTemplate, string> = {
  quote: '把一句原文放大，适合摘录和转发。',
  knowledge: '一句话主张 + 简短解释，适合知识点。',
  condensed: '一段读薄稿，适合分享一章的完整意思。',
  book: '书名 + 关键卡片，适合读完一本书后发总结。',
  deck: '把多张笔记排成一张长图，适合一次分享一组摘录。',
  badge: '把连续阅读和 7/30/100 天徽章做成一张分享卡。',
}

function preferredTemplate(note: ShareNote): ShareTemplate {
  if (note.quote?.trim()) return 'quote'
  if (note.kind === 'condensed') return 'condensed'
  return 'knowledge'
}

/**
 * 分享对象的默认模板（#241）：`useState` 初值与「object 变了重新灌草稿」的 effect
 * 原来各写一遍同一串嵌套三元（`initialTemplate ?? (note ? … : (notes?.length ?? 0) > 1 ? 'deck' : 'book')`），
 * 两处一旦不同步，就会出现「初次打开是长图、切换对象后变整本书」的诡异跳变。
 * 这里用顺序 return 表达三条规则：显式指定 > 单条笔记按内容挑 > 多条笔记排长图。
 */
function defaultTemplate(
  note: ShareNote | null | undefined,
  notes: ShareNote[] | null | undefined,
  initialTemplate: ShareTemplate | undefined,
): ShareTemplate {
  if (initialTemplate) return initialTemplate
  if (note) return preferredTemplate(note)
  return (notes?.length ?? 0) > 1 ? 'deck' : 'book'
}

/** 标题的默认值，同样被初值与 effect 共用；语义与原来的 `note?.title ?? book?.title ?? …` 完全一致。 */
function defaultTitle(
  note: ShareNote | null | undefined,
  book: ShareBook | null | undefined,
  notes: ShareNote[] | null | undefined,
): string {
  const given = note?.title ?? book?.title
  if (given !== undefined) return given
  return (notes?.length ?? 0) > 0 ? t('读书摘录') : ''
}

function quoteFallback(note: ShareNote): string {
  const text = note.quote?.trim() || note.content.trim()
  return text.length > 260 ? `${text.slice(0, 260).replace(/[，。；、,.;:]?$/, '')}…` : text
}

/**
 * 模板专属字段表单的入参：只有当前草稿的只读值与三个 setter，模块级纯函数可以直接复用。
 * `body` 的写入必须走 `onBody`（= 组件内的 `onBodyChange`），因为它还要清掉 AI 优化出的
 * `points`；原来 book 分支与默认分支各写一遍这个双写逻辑，漏一处就会「手改正文后仍按旧要点导出」。
 */
interface TemplateFields {
  title: string
  body: string
  quote: string
  /** deck 模板要显示的笔记条数。 */
  deckCount: number
  onTitle(value: string): void
  onBody(value: string): void
  onQuote(value: string): void
}

/** 标题 + 正文：knowledge / condensed / badge 三个模板的字段完全相同。 */
function titleAndBodyFields({ title, body, onTitle, onBody }: TemplateFields): JSX.Element {
  return (
    <>
      <label className="share-field">
        {t('标题')}
        <TextArea value={title} onChange={(event) => onTitle(event.target.value)} rows={2} />
      </label>
      <label className="share-field">
        {t('正文')}
        <TextArea value={body} onChange={(event) => onBody(event.target.value)} rows={7} />
      </label>
    </>
  )
}

/**
 * 模板 → 字段表单（#243）。原来是 `deck ? … : book ? … : quote ? … : …` 四段嵌套三元，
 * 每加一个模板都要往链子中间插一段；换成 `Record<ShareTemplate, …>` 后，新增模板漏写会直接
 * 编译报错（Record 的键必须齐全），而不是安静地落到「默认分支」。
 */
const TEMPLATE_FIELDS: Record<ShareTemplate, (fields: TemplateFields) => JSX.Element> = {
  deck: ({ title, deckCount, onTitle }) => (
    <>
      <label className="share-field">
        {t('摘录集标题')}
        <Field value={title} onChange={(event) => onTitle(event.target.value)} />
      </label>
      <p className="share-hint">
        {t('已选')} {deckCount} {t('张笔记，会排成一张长图；最多显示 12 张。')}
      </p>
    </>
  ),
  book: ({ title, body, onTitle, onBody }) => (
    <>
      <label className="share-field">
        {t('书名')}
        <Field value={title} onChange={(event) => onTitle(event.target.value)} />
      </label>
      <label className="share-field">
        {t('结尾一句')}
        <TextArea
          value={body}
          onChange={(event) => onBody(event.target.value)}
          rows={3}
          placeholder={t('可选：读完这本书后最想留下的一句话。')}
        />
      </label>
    </>
  ),
  quote: ({ title, quote, onTitle, onQuote }) => (
    <>
      <label className="share-field">
        {t('摘录')}
        <TextArea value={quote} onChange={(event) => onQuote(event.target.value)} rows={6} />
      </label>
      <label className="share-field">
        {t('卡片署名')}
        <Field value={title} onChange={(event) => onTitle(event.target.value)} placeholder={t('这张卡在说什么')} />
      </label>
    </>
  ),
  knowledge: titleAndBodyFields,
  condensed: titleAndBodyFields,
  badge: titleAndBodyFields,
}

/**
 * 分享偏好用的 localStorage key（#242）。`theme` / `ratio` / `brand` 三个 key 在读写两侧
 * 各写一遍字面量：拼错一个字符不会报错，只会表现为「设置过但下次打开又变回默认」，
 * 所以收成常量，读写共用同一份。
 */
const THEME_KEY = 'reading-notes-share-theme'
const RATIO_KEY = 'reading-notes-share-ratio'
const BRAND_KEY = 'reading-notes-share-brand'

function readPreference<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const stored = localStorage.getItem(key)
    if (stored && (allowed as readonly string[]).includes(stored)) return stored as T
  } catch {
    // localStorage 不可用时用默认值。
  }
  return fallback
}

export function ShareDialog({ note, book, notes, initialTemplate, onClose }: ShareDialogProps): JSX.Element {
  useLocale()
  const [template, setTemplate] = useState<ShareTemplate>(() => defaultTemplate(note, notes, initialTemplate))
  const [theme, setTheme] = useState<ShareTheme>(() =>
    readPreference<ShareTheme>(THEME_KEY, ['paper', 'ink', 'sage'], 'ink'),
  )
  const [ratio, setRatio] = useState<ShareRatio>(() =>
    readPreference<'portrait' | 'square'>(RATIO_KEY, ['portrait', 'square'], 'portrait'),
  )
  const [brand, setBrand] = useState(() => {
    try {
      return localStorage.getItem(BRAND_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [title, setTitle] = useState(() => defaultTitle(note, book, notes))
  const [body, setBody] = useState(note?.content ?? '')
  const [quote, setQuote] = useState(note ? quoteFallback(note) : '')
  const [source, setSource] = useState(
    note
      ? `${note.bookTitle}${note.chapterTitle ? ` · ${note.chapterTitle}` : ''}`
      : book?.author ?? ((notes?.length ?? 0) > 0 ? t('我的读书摘录') : ''),
  )
  const [tags, setTags] = useState<string[]>(note?.tags ?? [])
  const [hideSource, setHideSource] = useState(false)
  const [hideTags, setHideTags] = useState(false)
  /**
   * 预览图存的是 `URL.createObjectURL(blob)`，不是 `canvas.toDataURL` 的 base64（#197）：
   * deck 模板最多 12 条笔记的长图，base64 可达数 MB，每敲一个字符（防抖 80ms 后）都要
   * 同步 PNG 编码 + 写入 state + 整棵弹窗重渲染。改成异步 `toBlob` 后编码不占主线程，
   * 旧 URL 在被替换/卸载时 revoke，内存也不再随编辑次数增长。
   *
   * `previewStale` 表示「当前展示的图不对应当前编辑内容」：重排过程中为 true，
   * 期间导出的按钮必须禁用，否则用户会把上一版图片当成这一版导出去。
   */
  const [preview, setPreview] = useState('')
  const [previewStale, setPreviewStale] = useState(true)
  const previewUrlRef = useRef('')
  const [points, setPoints] = useState<string[] | null>(null)
  const [optimizing, setOptimizing] = useState(false)
  const [busy, setBusy] = useState<'copy' | 'save' | 'text' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** AI 优化前的快照：模型输出会整体覆盖标题/正文，必须留一份可撤销的原值（#151）。 */
  const [optimizeUndo, setOptimizeUndo] = useState<{ title: string; body: string; points: string[] | null } | null>(null)
  /** AI 优化文案的付费确认与花费回执（优化只发一次请求，但同样是花钱的动作）。 */
  const [preflightOpen, setPreflightOpen] = useState(false)
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [settingsTick, setSettingsTick] = useState(0)
  const [receipt, setReceipt] = useState<string | null>(null)
  const optimizeBaselineRef = useRef<StepUsage | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  // 在途 AI 优化的令牌与存活标记：换分享对象 / 关闭弹窗后，迟到的结果不能再写回。
  const optimizeTokenRef = useRef(0)
  const aliveRef = useRef(true)

  /**
   * 草稿归属：只有「分享对象真的换了」才重新灌入默认文案。
   * 依赖里放 notes?.length / book?.title 会在用户手敲期间（后台又生成或删了一张卡、书本元数据刷新）
   * 无条件覆盖标题/正文/金句/出处/标签，属于渲染层丢编辑，这里一并修掉。
   */
  const draftSubjectKey = [
    note?.id ?? '',
    note ? '' : book?.title ?? '',
    initialTemplate ?? '',
    (notes?.length ?? 0) > 1 ? 'many' : (notes?.length ?? 0) > 0 ? 'one' : 'none',
  ].join('|')
  const draftBaselineRef = useRef<{ key: string; signature: string } | null>(null)

  useEffect(() => {
    const current = JSON.stringify([title, body, quote, source, tags])
    const baseline = draftBaselineRef.current
    // 同一个分享对象下用户改过草稿：保留用户的文字；换对象时必须重新灌入。
    if (baseline && baseline.key === draftSubjectKey && current !== baseline.signature) return
    const nextTemplate = defaultTemplate(note, notes, initialTemplate)
    const nextTitle = defaultTitle(note, book, notes)
    const nextBody = note?.content ?? ''
    const nextQuote = note ? quoteFallback(note) : ''
    const nextSource = note
      ? `${note.bookTitle}${note.chapterTitle ? ` · ${note.chapterTitle}` : ''}`
      : book?.author ?? ((notes?.length ?? 0) > 0 ? t('我的读书摘录') : '')
    const nextTags = note?.tags ?? []
    setTemplate(nextTemplate)
    setTitle(nextTitle)
    setBody(nextBody)
    setQuote(nextQuote)
    setSource(nextSource)
    setTags(nextTags)
    setPoints(null)
    setNotice(null)
    setError(null)
    // 换对象后上一份 AI 优化的撤销快照也不该挂在新对象上。
    setOptimizeUndo(null)
    optimizeTokenRef.current++
    // 换对象后上一份「隐藏出处/标签」和旧预览都不该残留。
    setHideSource(false)
    setHideTags(false)
    // 换了分享对象，上一份预览立刻作废：旧图不能继续展示，object URL 也一并释放。
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = ''
    }
    setPreview('')
    setPreviewStale(true)
    draftBaselineRef.current = {
      key: draftSubjectKey,
      signature: JSON.stringify([nextTitle, nextBody, nextQuote, nextSource, nextTags]),
    }
  }, [draftSubjectKey])

  /**
   * 预检弹窗需要模型名、服务商与单价：打开分享弹窗时取一次设置，退出里「打开模型设置」
   * 之后（`settingsTick`）再取一次。取不到时按「未配置价格」处理，确认弹窗仍然弹出。
   */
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
  }, [settingsTick])

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      // 卸载后迟到的模型结果不能再写回组件状态（#151）。
      optimizeTokenRef.current++
      // 未卸载的那条 object URL 也要释放，否则每次开关弹窗都漏一张长图。
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current)
        previewUrlRef.current = ''
      }
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, theme)
      localStorage.setItem(RATIO_KEY, ratio)
      localStorage.setItem(BRAND_KEY, brand)
    } catch {
      // 忽略存储失败。
    }
  }, [theme, ratio, brand])

  const templateOptions = useMemo(
    () =>
      TEMPLATE_OPTIONS.filter((option) => {
        if (option.value === 'book') return Boolean(book)
        if (option.value === 'deck') return (notes?.length ?? 0) > 1
        return Boolean(note)
      }),
    [book, note, notes],
  )

  const input: ShareCardInput = useMemo(
    () => ({
      template,
      theme,
      ratio,
      title,
      body,
      quote,
      source,
      tags,
      hideSource,
      hideTags,
      book: book ?? null,
      deck: notes ?? null,
      points,
      brand,
    }),
    [template, theme, ratio, title, body, quote, source, tags, hideSource, hideTags, book, notes, points, brand],
  )

  useEffect(() => {
    let cancelled = false
    // 一进重排就先标记 stale：在拿到新图之前，「复制图片 / 保存 PNG」不可用（#197）。
    setPreviewStale(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          await document.fonts.ready
          if (cancelled) return
          const canvas = canvasRef.current
          if (!canvas) return
          renderShareCard(canvas, input)
          const blob = await new Promise<Blob | null>((resolve) => {
            canvas.toBlob((value) => resolve(value), 'image/png')
          })
          if (cancelled) return
          if (!blob) {
            setError(t('预览图生成失败，请重试。'))
            return
          }
          const url = URL.createObjectURL(blob)
          // 替换前 revoke 掉上一条 object URL，否则编辑过程中每版预览都留在内存里。
          if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
          previewUrlRef.current = url
          setPreview(url)
          setPreviewStale(false)
        } catch (err) {
          if (!cancelled) setError(messageOf(err))
        }
      })()
    }, 80)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [input])

  /**
   * 导出时才取 data URL：`bridge.copyImage` / `saveImage` 只接受 data URL，
   * 而预览期已经不再常驻一份数 MB 的 base64。canvas 里就是当前预览那份像素，
   * 点击时同步编码一次即可（不再随输入重复编码）。
   */
  function previewDataUrl(): string | null {
    const canvas = canvasRef.current
    if (!canvas) return null
    try {
      return canvas.toDataURL('image/png')
    } catch {
      return null
    }
  }

  async function copyImage(): Promise<void> {
    if (!preview || previewStale || busy) return
    const dataUrl = previewDataUrl()
    if (!dataUrl) {
      setError(t('预览图生成失败，请重试。'))
      return
    }
    setBusy('copy')
    setError(null)
    try {
      await bridge.copyImage(dataUrl)
      setNotice(t('图片已复制，可以直接粘贴到聊天窗口或编辑器。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function saveImage(): Promise<void> {
    if (!preview || previewStale || busy) return
    const dataUrl = previewDataUrl()
    if (!dataUrl) {
      setError(t('预览图生成失败，请重试。'))
      return
    }
    setBusy('save')
    setError(null)
    try {
      const result = await bridge.saveImage(dataUrl, shareFilename(input))
      if (result.saved) setNotice(`${t('已保存到')} ${result.path}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  /**
   * AI 优化文案（#151）：模型输出会整体覆盖用户手写的标题/正文，所以
   * ① 覆盖前留 `optimizeUndo` 快照并给「撤销」入口；② 用令牌 + 存活标记守住在途请求，
   * 期间换了分享对象或关了弹窗，迟到的结果直接丢弃（原来会把上一份草稿的文案写到新对象上）。
   */
  async function optimizeCopy(): Promise<void> {
    if (optimizing || !body.trim()) return
    const token = ++optimizeTokenRef.current
    const snapshot = { title, body, points }
    setOptimizing(true)
    setError(null)
    setNotice(null)
    try {
      const result = await bridge.optimizeShareCopy({ title, body, kind: template })
      if (!aliveRef.current || token !== optimizeTokenRef.current) return
      setOptimizeUndo(snapshot)
      setTitle(result.title)
      setBody(result.points.join('\n'))
      setPoints(result.points)
      setNotice(result.note ?? t('文案已优化，可继续手动修改。'))
      void refreshReceipt()
    } catch (err) {
      if (token === optimizeTokenRef.current) setError(messageOf(err))
    } finally {
      if (token === optimizeTokenRef.current) setOptimizing(false)
    }
  }

  /** 花费回执：`share-copy` 的增量调用数与金额（读不到用量就不显示，不臆造）。 */
  async function refreshReceipt(): Promise<void> {
    // 基线未落时不出回执：`?? 0` 会把「今天全部 share-copy 用量」算成这一次的优化花费。
    const baseline = optimizeBaselineRef.current
    if (!baseline) return
    try {
      const summary = await bridge.getAiUsage(1)
      const after = collectStepUsage(summary, ['share-copy'])
      const delta = diffStepUsage(baseline, after)
      const text = receiptText(delta, summary.totalUnpricedCalls === 0 || delta.cost > 0)
      if (text) setReceipt(text)
    } catch {
      // 用量读不到 = 没有数据，不弹错误。
    }
  }

  /**
   * 点「AI 优化文案」的统一入口：先记用量基线再弹付费确认。
   * 演示模式下 `optimizeShareCopy` 走本地规则、不调用模型，因此直接执行。
   */
  function requestOptimize(): void {
    if (optimizing || !body.trim()) return
    if (settings?.demo) {
      void optimizeCopy()
      return
    }
    void bridge
      .getAiUsage(1)
      .then((summary) => {
        optimizeBaselineRef.current = collectStepUsage(summary, ['share-copy'])
      })
      .catch(() => undefined)
      .finally(() => setPreflightOpen(true))
  }

  function undoOptimize(): void {
    if (!optimizeUndo) return
    setTitle(optimizeUndo.title)
    setBody(optimizeUndo.body)
    setPoints(optimizeUndo.points)
    setOptimizeUndo(null)
    setNotice(t('已撤销 AI 优化。'))
  }

  /**
   * 手改正文必须同时清掉 AI 优化出的 `points`（#243）：两者是同一份文案的两种表示，
   * 留着旧要点会让「复制文字 / 导出」用回模型给的分点。
   */
  function onBodyChange(value: string): void {
    setBody(value)
    setPoints(null)
  }

  async function copyText(): Promise<void> {
    if (busy) return
    setBusy('text')
    setError(null)
    try {
      await bridge.copyText(shareText(input))
      setNotice(t('文字和出处已复制。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose, 'button')
  const overlayClose = useOverlayClose(onClose)
  return (
    <div className="modal-backdrop share-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="share-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('分享卡片')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="share-head">
          <div>
            <h2>{t('做一张分享卡')}</h2>
            <p>{t(TEMPLATE_HINT[template])}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className="share-layout">
          <div className="share-preview-pane">
            <div className={`share-preview-frame ratio-${ratio}${template === 'deck' ? ' is-deck' : ''}`}>
              {preview ? <img src={preview} alt={t('分享卡预览')} /> : <span className="muted">{t('正在排版…')}</span>}
            </div>
            <div className="share-preview-actions">
              <Button
                type="button"
                className="primary-button small"
                onClick={() => void copyImage()}
                disabled={!preview || previewStale || busy !== null}
              >
                {busy === 'copy' ? t('复制中…') : t('复制图片')}
              </Button>
              <Button
                type="button"
                className="ghost-button small"
                onClick={() => void saveImage()}
                disabled={!preview || previewStale || busy !== null}
              >
                {busy === 'save' ? t('保存中…') : t('保存 PNG')}
              </Button>
              <Button type="button" className="ghost-button small" onClick={() => void copyText()} disabled={busy !== null}>
                {busy === 'text' ? t('复制中…') : t('复制文字')}
              </Button>
            </div>
            {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}
            {receipt ? (
              <p className="field-hint" role="status" aria-live="polite">
                {receipt}
              </p>
            ) : null}
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
          </div>

          <div className="share-controls">
          {template !== 'quote' && template !== 'badge' && template !== 'deck' ? (
            <div className="share-optimize">
              <Button
                type="button"
                className="ghost-button small"
                disabled={optimizing || !body.trim()}
                onClick={requestOptimize}
              >
                {optimizing ? t('优化中…') : t('AI 优化文案')}
              </Button>
              {optimizeUndo ? (
                <Button type="button" className="text-button small" onClick={undoOptimize} disabled={optimizing}>
                  {t('撤销')}
                </Button>
              ) : null}
              <span className="field-hint">{t('用当前模型改写成 3 条更适合分享的要点。')}</span>
            </div>
          ) : null}

            <div className="share-control-group">
              <span className="share-control-label">{t('模板')}</span>
              <div className="share-segmented">
                {templateOptions.map((option) => (
                  <Button
                    key={option.value}
                    type="button"
                    className={template === option.value ? 'active' : ''}
                    onClick={() => setTemplate(option.value)}
                  >
                    {t(option.label)}
                  </Button>
                ))}
              </div>
            </div>

            <div className="share-control-row">
              <div className="share-control-group">
                <span className="share-control-label">{t('主题')}</span>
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
              {template === 'deck' ? null : (
                <div className="share-control-group">
                  <span className="share-control-label">{t('比例')}</span>
                  <div className="share-segmented compact">
                    <Button type="button" className={ratio === 'portrait' ? 'active' : ''} onClick={() => setRatio('portrait')}>
                      3:4
                    </Button>
                    <Button type="button" className={ratio === 'square' ? 'active' : ''} onClick={() => setRatio('square')}>
                      1:1
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {TEMPLATE_FIELDS[template]({
              title,
              body,
              quote,
              deckCount: notes?.length ?? 0,
              onTitle: setTitle,
              onBody: onBodyChange,
              onQuote: setQuote,
            })}

            <label className="share-field">
              {t('出处')}
              <Field value={source} onChange={(event) => setSource(event.target.value)} placeholder={t('书名 · 章节')} />
            </label>
            <label className="share-field">
              {t('署名 / 品牌（可选）')}
              <Field value={brand} onChange={(event) => setBrand(event.target.value)} placeholder={t('例如 @你的名字')} />
            </label>

            <div className="share-toggles">
              <Checkbox checked={hideSource} onChange={setHideSource} label={t('隐藏出处')} />
              {template === 'book' || template === 'deck' ? null : (
                <Checkbox checked={hideTags} onChange={setHideTags} label={t('隐藏标签')} />
              )}
              {note && note.tags.length > 0 ? <span className="muted">{tags.slice(0, 4).join(' · ')}</span> : null}
            </div>
            <p className="share-hint">{t('文字会按卡片大小自动缩排；太长时保留开头，导出前可以再改。')}</p>
          </div>
        </div>
        <canvas ref={canvasRef} className="share-canvas" aria-hidden="true" />
      </div>
      {/* 预检遮罩是 `.share-backdrop`（z-index: var(--z-compose) = 80）的子节点：
          遮罩自身的 `--z-modal`（50）只在**这一层**堆叠上下文内比较，
          而兄弟 `.share-modal` 是 z-index auto，所以它稳定盖在分享弹窗之上。 */}
      <GenerationPreflight
        open={preflightOpen}
        heading={t('用 AI 改写这段文案？')}
        title={t('会用当前模型把正文改写成 1 个标题和 3 条要点，覆盖当前草稿（可撤销）。')}
        chars={body.length}
        model={settings?.notesModel || settings?.model || t('未配置模型')}
        provider={
          settings
            ? PROVIDER_PRESETS.find((item) => item.id === settings.provider)?.label ?? settings.provider
            : ''
        }
        pricing={
          settings?.notesModel || settings?.model
            ? settings.aiPricing[settings.notesModel || settings.model]
            : undefined
        }
        showDontAsk={false}
        notice={<p>{t('会发送当前标题与正文给模型服务商；书和笔记本身仍保存在本机。')}</p>}
        confirmLabel={t('开始优化')}
        onConfirm={() => {
          setPreflightOpen(false)
          void optimizeCopy()
        }}
        onCancel={() => setPreflightOpen(false)}
        onOpenSettings={() => {
          setPreflightOpen(false)
          setSettingsTick((value) => value + 1)
          requestOpenSettings({ focus: 'models' })
        }}
      />
    </div>
  )
}
