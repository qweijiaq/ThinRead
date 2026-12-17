import { Button, Field, TextArea } from './Controls.js'
import { CloseIcon } from './Icon.js'
import type { OpdsEntry as InputOpdsEntry } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useState, type JSX } from 'react'
import { t, useLocale } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { middleTruncate } from '../lib/text-format.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'

import type { BookSummary, DoclingProgressEvent, DoclingStatus, HighlightImportResult, OcrJob } from '../../shared/types.js'
import { Checkbox } from './Checkbox.js'
import { confirmDialog } from './ConfirmDialog.js'
import { pagesProgressLabel } from './DeepParseOverlay.js'
import { Icon } from './icons.js'

interface ImportDialogProps {
  initialMode?: ImportMode
  open: boolean
  onClose(): void
  onFileImport(options?: { skipReferences?: boolean; deepPdf?: boolean; visionPdf?: boolean; visionPdfMaintainFormat?: boolean; visionPdfPages?: string; visionPdfStructure?: boolean }): Promise<BookSummary | null>
  onImported(book: BookSummary): void
  onHighlightsImported(result: HighlightImportResult): void
  onOcrStarted(fileName: string): void
}

type ImportMode = 'file' | 'text' | 'url' | 'highlights' | 'opds'

/**
 * OPDS 目录跨页（甚至同一页里）重复给出同一条 acquisition 链接很常见。
 * 列表按 `key={entry.url}` 渲染，重复项会撞 key：React 复用错行，`opdsBusy === entry.url`
 * 的「导入中…」状态就会串到别的行上。所有写入 `opdsEntries` 的路径都先过这里。
 */
function uniqueOpdsEntries(entries: InputOpdsEntry[]): InputOpdsEntry[] {
  const seen = new Set<string>()
  const unique: InputOpdsEntry[] = []
  for (const entry of entries) {
    if (seen.has(entry.url)) continue
    seen.add(entry.url)
    unique.push(entry)
  }
  return unique
}

/** 留空返回 null，非法输入返回 undefined（调用方需要区分这两者）。 */
function parsePageInput(value: string): number | null | undefined {
  const text = value.trim()
  if (!text) return null
  if (!/^\d+$/.test(text)) return undefined
  const page = Number(text)
  return Number.isInteger(page) && page >= 1 ? page : undefined
}

/** 渲染导入对话框组件。 */
export function ImportDialog({
  initialMode = 'file',
  open,
  onClose,
  onFileImport,
  onImported,
  onHighlightsImported,
  onOcrStarted,
}: ImportDialogProps): JSX.Element | null {
  useLocale()
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent)
  const [mode, setMode] = useState<ImportMode>('file')
  const [title, setTitle] = useState('')
  const [author, setAuthor] = useState('')
  const [text, setText] = useState('')
  const [url, setUrl] = useState('')
  const [ocrStart, setOcrStart] = useState('')
  const [ocrEnd, setOcrEnd] = useState('')
  const [mergeHighlights, setMergeHighlights] = useState(false)
  const [skipReferences, setSkipReferences] = useState(false)
  const [deepPdf, setDeepPdf] = useState(false)
  const [visionPdf, setVisionPdf] = useState(false)
  const [visionMaintain, setVisionMaintain] = useState(false)
  const [visionPages, setVisionPages] = useState('')
  const [visionStructure, setVisionStructure] = useState(true)
  const [opdsUrl, setOpdsUrl] = useState('')
  const [opdsEntries, setOpdsEntries] = useState<InputOpdsEntry[]>([])
  const [opdsNext, setOpdsNext] = useState<string | null>(null)
  const [opdsSearchTemplate, setOpdsSearchTemplate] = useState<string | null>(null)
  const [opdsQuery, setOpdsQuery] = useState('')
  const [opdsUser, setOpdsUser] = useState('')
  const [opdsPass, setOpdsPass] = useState('')
  const [opdsBusy, setOpdsBusy] = useState<string | null>(null)
  const [doclingStatus, setDoclingStatus] = useState<DoclingStatus | null>(null)
  const [doclingProgress, setDoclingProgress] = useState<DoclingProgressEvent | null>(null)
  const [ocrJobs, setOcrJobs] = useState<OcrJob[]>([])
  const [busy, setBusy] = useState(false)
  const [dropActive, setDropActive] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setDoclingStatus(null)
    void bridge
      .getDoclingStatus()
      .then((status) => {
        if (!cancelled) setDoclingStatus(status)
      })
      .catch(() => {
        if (!cancelled) setDoclingStatus({ available: false, error: t('无法检测 Docling。') })
      })
    return () => {
      cancelled = true
    }
  }, [open, initialMode])

  useEffect(() => {
    if (!open) return
    return bridge.onDoclingProgress((event) => setDoclingProgress(event))
  }, [open, initialMode])

  /**
   * 每次打开都回到默认值：这个对话框**不记忆**任何跨次状态。
   * 只重置一部分字段（旧实现只清表单、把 deepPdf/visionPdf 与整份 OPDS 状态留着）会同时
   * 产生三类问题：OPDS 列表/分页链接指向上一次的地址（可能导错书）、opdsPass 明文密码在
   * 关闭后仍驻留 renderer 内存、doclingProgress 在下次打开时闪现旧进度。
   * 解析选项也一并复位（而不是当偏好保留），是为了避免「上次勾了忽略参考文献、这次忘了
   * 取消」这种静默丢内容的情况——代价只是连续导入多本同参数 PDF 时要重新勾选。
   */
  useEffect(() => {
    if (!open) return
    setMode(initialMode)
    setTitle('')
    setAuthor('')
    setText('')
    setUrl('')
    setOcrStart('')
    setOcrEnd('')
    setMergeHighlights(false)
    setSkipReferences(false)
    setDeepPdf(false)
    setVisionPdf(false)
    setVisionMaintain(false)
    setVisionPages('')
    setVisionStructure(true)
    setOpdsUrl('')
    setOpdsEntries([])
    setOpdsNext(null)
    setOpdsSearchTemplate(null)
    setOpdsQuery('')
    setOpdsUser('')
    setOpdsPass('')
    // opdsBusy / busy 故意不重置：它们是「真有一条链路在跑」的事实，关掉对话框再打开
    // 不能让界面以为可以再发一次导入；由各自 Promise 的 finally 收尾。
    setDoclingProgress(null)
    setOcrJobs([])
    setError(null)
    void bridge.listOcrJobs().then(setOcrJobs).catch(() => setOcrJobs([]))
  }, [open, initialMode])

  // Esc 只由 useDialogFocus 处理（捕获阶段 + 只认栈顶 + 下拉弹层优先）。
  // 旧实现在 document 冒泡阶段另注册了一份，绕过了那些保护：下拉展开时按 Esc 会把整个
  // 导入对话框关掉、已填表单被丢弃；它依赖 busy，还会在每次 busy 变化时重挂监听。
  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => { if (!busy) onClose() }, 'button')
  const overlayClose = useOverlayClose(() => { if (!busy) onClose() })
  /**
   * 所有互斥入口共用一个「有导入在进行」判定。
   * `busy`（文件/文本/网页/划线/OCR）与 `opdsBusy`（OPDS 浏览/搜索/导入）原本互不感知，
   * 两条链路可以同时跑，而取消按钮调的是全局 `bridge.cancelBookImport()`，会取消掉另一条
   * 链路上正在进行的导入。注意每条链路的 finally 只清自己的标志，`importing` 因此不会提前变回 false。
   */
  const importing = busy || opdsBusy !== null
  if (!open) return null

  /** 选择文件。 */
  async function chooseFile(): Promise<void> {
    if (importing) return
    setBusy(true)
    setError(null)
    setDoclingProgress(null)
    try {
      const book = await onFileImport({
        skipReferences,
        deepPdf: deepPdf && doclingStatus?.available === true,
        visionPdf,
        visionPdfMaintainFormat: visionMaintain && visionPdf,
        visionPdfPages: visionPages.trim() || undefined,
        visionPdfStructure: visionStructure,
      })
      if (book) onImported(book)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
      setDoclingProgress(null)
    }
  }

  /** 拖进投放区的电子书：路径由 preload 解析，这里只把 `File` 交给 bridge。 */
  async function importDropped(file: File): Promise<void> {
    if (importing) return
    setBusy(true)
    setError(null)
    setDoclingProgress(null)
    try {
      const book = await bridge.importDroppedBook(file, {
        skipReferences,
        deepPdf: deepPdf && doclingStatus?.available === true,
        visionPdf,
        visionPdfMaintainFormat: visionMaintain && visionPdf,
        visionPdfPages: visionPages.trim() || undefined,
        visionPdfStructure: visionStructure,
      })
      if (book) onImported(book)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
      setDoclingProgress(null)
    }
  }

  /** 选择扫描PDF。 */
  async function chooseScannedPdf(): Promise<void> {
    if (importing) return
    // null = 留空，undefined = 非法输入；不能用 `startPage && ...` 判断，0/NaN 都是 falsy。
    const startPage = parsePageInput(ocrStart)
    const endPage = parsePageInput(ocrEnd)
    if (
      startPage === undefined ||
      endPage === undefined ||
      (startPage != null && endPage != null && startPage > endPage)
    ) {
      setError(t('页码范围无效：请填写 1 以上的整数页码，且起始页不能大于结束页。'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await bridge.importScannedPdf(
        startPage != null || endPage != null
          ? {
              ...(startPage != null ? { startPage } : {}),
              ...(endPage != null ? { endPage } : {}),
            }
          : undefined,
      )
      if (result?.started) {
        onOcrStarted(result.fileName)
        onClose()
      }
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  /** 同步Readwise。 */
  async function syncReadwise(): Promise<void> {
    if (importing) return
    setBusy(true)
    setError(null)
    try {
      const result = await bridge.syncReadwise()
      onHighlightsImported(result)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  /** 恢复OCR。 */
  async function resumeOcr(job: OcrJob): Promise<void> {
    if (importing) return
    setBusy(true)
    setError(null)
    try {
      const result = await bridge.resumeOcrJob(job.id)
      if (result?.started) {
        onOcrStarted(result.fileName)
        onClose()
      }
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  /** 选择高亮。 */
  async function chooseHighlights(): Promise<void> {
    if (importing) return
    setBusy(true)
    setError(null)
    try {
      const result = await bridge.importHighlights({ mergeExisting: mergeHighlights })
      if (result) onHighlightsImported(result)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  /** 选择微信高亮。 */
  async function chooseWechatHighlights(): Promise<void> {
    if (importing) return
    setBusy(true)
    setError(null)
    try {
      const result = await bridge.importWechatHighlights({ mergeExisting: mergeHighlights })
      if (result) onHighlightsImported(result)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  /** 查询 OPDS 目录并处理浏览状态与错误。 */
  async function browseOpds(): Promise<void> {
    if (!opdsUrl.trim() || importing) return
    setOpdsBusy('list')
    setError(null)
    try {
      const page = await bridge.listOpds(opdsUrl.trim(), { username: opdsUser, password: opdsPass })
      setOpdsEntries(uniqueOpdsEntries(page.entries))
      setOpdsNext(page.next)
      setOpdsSearchTemplate(page.searchTemplate)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setOpdsBusy(null)
    }
  }

  /** 搜索OPDS。 */
  async function searchOpds(): Promise<void> {
    if (!opdsSearchTemplate || !opdsQuery.trim() || importing) return
    setOpdsBusy('search')
    setError(null)
    try {
      const term = opdsQuery.trim()
      const url = opdsSearchTemplate
        .replace(/\{([^}]+)\}/g, (_match, raw: string) => {
          const key = raw.replace(/\?$/, '')
          return key === 'searchTerms' ? encodeURIComponent(term) : ''
        })
        .replace(/[?&][^?&=]+=(?=&|$)/g, '')
        .replace(/[?&]+$/g, '')
        .replace(/\?&/g, '?')
        .replace(/&&+/g, '&')
      const page = await bridge.listOpds(url, { username: opdsUser, password: opdsPass })
      setOpdsEntries(uniqueOpdsEntries(page.entries))
      setOpdsNext(page.next)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setOpdsBusy(null)
    }
  }

  /**
   * 取消深度/视觉解析。
   * 不能直接 `void bridge.cancelBookImport()`：IPC reject 时既会产生未处理的 Promise rejection，
   * 用户也看不到任何反馈——界面仍停在「正在解析…」，他会以为已经取消了。
   * `cancelBookImport` 是全局通道：一次取消会终止所有在途导入，所以动手前先确认，
   * 并把「会取消全部在途导入」写进文案（#3 收尾）。
   */
  async function cancelDeepParse(): Promise<void> {
    setError(null)
    const confirmed = await confirmDialog({
      title: t('确定取消解析吗？'),
      message: t('取消会终止全部正在进行的导入与解析（包括其他入口发起的），本次已解析的内容不会保留。'),
      confirmLabel: t('取消解析'),
      cancelLabel: t('先不取消'),
      danger: true,
    })
    if (!confirmed) return
    try {
      await bridge.cancelBookImport()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  /** 加载更多OPDS。 */
  async function loadMoreOpds(): Promise<void> {
    if (!opdsNext || importing) return
    setOpdsBusy('more')
    setError(null)
    try {
      const page = await bridge.listOpds(opdsNext, { username: opdsUser, password: opdsPass })
      setOpdsEntries((current) => {
        const appended = uniqueOpdsEntries([...current, ...page.entries])
        // 整页都是重复项时直接返回原数组，省掉一次无意义的列表重渲染。
        return appended.length === current.length ? current : appended
      })
      setOpdsNext(page.next)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setOpdsBusy(null)
    }
  }

  /** 导入OPDS。 */
  async function importOpds(entry: InputOpdsEntry): Promise<void> {
    if (importing) return
    setOpdsBusy(entry.url)
    setError(null)
    try {
      const book = await bridge.importOpdsBook(entry, { username: opdsUser, password: opdsPass })
      onImported(book)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setOpdsBusy(null)
    }
  }

  /** 导入文本。 */
  async function importText(): Promise<void> {
    if (!text.trim() || importing) return
    setBusy(true)
    setError(null)
    try {
      const book = await bridge.importText({
        title: title.trim(),
        author: author.trim(),
        text,
        skipReferences,
      })
      onImported(book)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  /** 导入URL。 */
  async function importUrl(): Promise<void> {
    if (!url.trim() || importing) return
    setBusy(true)
    setError(null)
    try {
      const book = await bridge.importUrl(url.trim(), { skipReferences })
      onImported(book)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 「上次未完成的 OCR 任务」只查一次。
   * 旧写法在渲染体里连写 5 次 `ocrJobs.find(job => job.status !== 'done')!`：条件与使用点
   * 分离，任何一次改动都可能让非空断言落空（列表在 render 之间被 `listOcrJobs` 换掉）。
   * 状态判据保持「不是 done」：`running`（本进程在跑）/`interrupted`（上次退出时被标记）
   * 固然可续，`error`/`cancelled` 的任务同样能从起始页重跑（`ocr:resume` 不看状态，
   * 直接用 job 的页码范围重开），把它们排掉等于砍掉一条恢复入口。
   */
  const pendingOcrJob = ocrJobs.find((job) => job.status !== 'done') ?? null

  /**
   * 「忽略参考文献」是文件 / 文本 / 网页三种导入共用的轻量开关。
   * 放在各页签的主行动下面：首屏最上面只留主行动（投放区 / 表单），这条不跟它抢焦点。
   */
  const skipReferencesOption = (
    <div className="import-option import-option-inline">
      <Checkbox
        checked={skipReferences}
        onChange={setSkipReferences}
        label={t('忽略参考文献 / 注释 / 索引')}
      />
      <span className="field-hint">{t('跳过书末的参考文献、注释、索引和延伸阅读。')}</span>
    </div>
  )

  return (
    <div className="modal-backdrop import-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="import-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('导入书籍')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="import-head">
          <div>
            <h2>{t('导入一本书')}</h2>
            <p>{t('从电子书、粘贴的文字或网页开始读。')}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className="import-tabs" role="tablist">
          <Button type="button" role="tab" aria-selected={mode === 'file'} className={mode === 'file' ? 'active' : ''} onClick={() => setMode('file')} disabled={busy}>
            {t('电子书文件')}
          </Button>
          <Button type="button" role="tab" aria-selected={mode === 'text'} className={mode === 'text' ? 'active' : ''} onClick={() => setMode('text')} disabled={busy}>
            {t('粘贴文本')}
          </Button>
          <Button type="button" role="tab" aria-selected={mode === 'url'} className={mode === 'url' ? 'active' : ''} onClick={() => setMode('url')} disabled={busy}>
            {t('网页链接')}
          </Button>
          <Button type="button" role="tab" aria-selected={mode === 'highlights'} className={mode === 'highlights' ? 'active' : ''} onClick={() => setMode('highlights')} disabled={busy}>
            {t('划线 / 标注')}
          </Button>
          <Button type="button" role="tab" aria-selected={mode === 'opds'} className={mode === 'opds' ? 'active' : ''} onClick={() => setMode('opds')} disabled={busy}>
            {t('OPDS 书库')}
          </Button>
        </div>

        {/*
          普通导入区排在最前：深度解析 / 视觉解析需要本机装 Python + Docling、或消耗较多 token，
          把「pip install docling」这类终端命令放在第一屏，会让只想导入一本 EPUB 的人当场放弃。
          扫描版 OCR 的页码范围也一并收进默认折叠的 details（#3）：首屏只留投放区。
        */}
        {mode === 'file' ? (
          <section className="import-pane">
            <div
              className={`import-dropzone${dropActive ? ' is-active' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={t('选择电子书文件')}
              aria-disabled={importing || undefined}
              onClick={() => void chooseFile()}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                void chooseFile()
              }}
              onDragOver={(event) => {
                event.preventDefault()
                if (!importing) setDropActive(true)
              }}
              onDragLeave={(event) => {
                // 在子元素之间移动时也会冒泡 dragleave；只有真的离开投放区才撤掉高亮。
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
                setDropActive(false)
              }}
              onDrop={(event) => {
                event.preventDefault()
                setDropActive(false)
                const file = event.dataTransfer.files[0]
                if (file) void importDropped(file)
              }}
            >
              <Icon name="import" size={20} />
              <strong>{busy ? t('正在解析…') : t('点击选择电子书，或把文件拖到这里')}</strong>
              <span className="field-hint">EPUB · PDF · MOBI · AZW3 · DOCX · Markdown · TXT</span>
            </div>
            {skipReferencesOption}
            {pendingOcrJob ? (
              <div className="ocr-resume">
                <span data-tip={pendingOcrJob.fileName}>
                  {t('上次 OCR 未完成')}：{middleTruncate(pendingOcrJob.fileName, 36)}
                  {pendingOcrJob.total > 0 ? ` · ${pendingOcrJob.current}/${pendingOcrJob.total}` : ''}
                </span>
                <Button
                  type="button"
                  className="ghost-button small"
                  onClick={() => void resumeOcr(pendingOcrJob)}
                  disabled={importing}
                >
                  {t('继续')}
                </Button>
              </div>
            ) : null}

            {/*
              增强解析默认折叠：默认展开时，「未检测到 Docling。需要 Python 3.10+，并在终端运行
              pip install docling」会占掉首屏，用户会以为必须先装环境才能导入。折叠标题只留
              「扫描版 / 复杂 PDF 增强（可选）」，展开后安装说明与进度、取消入口与原来一致。
              进度与取消放在 details 外面：正在解析时若用户把 details 收起来，仍能看到进度并取消。
            */}
            <details className="import-option">
              <summary style={{ cursor: 'pointer' }}>{t('扫描版 / 复杂 PDF 增强（可选）')}</summary>
              <div>
                <div className="import-field-row">
                  <label className="import-field">
                    {t('扫描版起始页')}
                    <Field
                      className="short-number"
                      type="number"
                      min={1}
                      value={ocrStart}
                      onChange={(event) => setOcrStart(event.target.value)}
                      placeholder={t('留空为第 1 页')}
                    />
                  </label>
                  <label className="import-field">
                    {t('结束页')}
                    <Field
                      className="short-number"
                      type="number"
                      min={1}
                      value={ocrEnd}
                      onChange={(event) => setOcrEnd(event.target.value)}
                      placeholder={t('留空为最后一页')}
                    />
                  </label>
                </div>
                <div className="import-actions">
                  <Button
                    type="button"
                    className="ghost-button"
                    onClick={() => void chooseScannedPdf()}
                    disabled={importing || !isMac}
                    title={isMac ? t('页码范围只对扫描版 OCR 生效，留空表示整本；单次最多 300 页') : t('扫描版 OCR 目前只支持 macOS')}
                  >
                    {t('扫描版 PDF（OCR）')}{isMac ? '' : ` · ${t('仅 macOS')}`}
                  </Button>
                </div>
                <p className="field-hint">{t('页码范围只对扫描版 OCR 生效，留空表示整本；单次最多 300 页。')}</p>
                <Checkbox
                  checked={deepPdf && doclingStatus?.available === true}
                  onChange={(value) => {
                    setDeepPdf(value)
                    if (value) setVisionPdf(false)
                  }}
                  disabled={doclingStatus !== null && !doclingStatus.available}
                  label={t('PDF 深度解析（Docling，较慢）')}
                />
                <p className="field-hint">
                  {doclingStatus === null
                    ? t('正在检测 Docling…')
                    : doclingStatus.available
                      ? `${t('仅对 PDF 生效。版面和图片更完整，但一本几百页的书可能需要几分钟。')}${doclingStatus.version ? ` · v${doclingStatus.version}` : ''}`
                      : t('未检测到 Docling。需要 Python 3.10+，并在终端运行 pip install docling。')}
                </p>
                <Checkbox
                  checked={visionPdf}
                  onChange={(value) => {
                    setVisionPdf(value)
                    if (value) setDeepPdf(false)
                  }}
                  label={t('PDF 逐页识图解析（适合扫描版、表格与公式，较慢）')}
                />
                <p className="field-hint">
                  {t('用当前笔记模型把每一页渲染成图片再转成 Markdown，适合扫描版、教材和图表/表格多的 PDF。每批 120 页，超过会自动分批；会消耗较多 token。')}
                </p>
                {visionPdf ? (
                  <div className="import-option">
                    <label className="import-field">
                      {t('视觉解析页码范围')}
                      <Field
                        value={visionPages}
                        onChange={(event) => setVisionPages(event.target.value)}
                        placeholder={t('例如 1-20,25；留空解析全书')}
                      />
                    </label>
                    <p className="field-hint">
                      {t('每批 120 页；超过 120 页会自动分批，进度仍显示在同一次导入里。先用小范围试一页，确认效果再扩大。')}
                    </p>
                    <Checkbox
                      checked={visionStructure}
                      onChange={setVisionStructure}
                      label={t('生成表格与公式索引')}
                    />
                    <Checkbox
                      checked={visionMaintain}
                      onChange={setVisionMaintain}
                      label={t('保持跨页表格 / 代码块连续（串行，较慢）')}
                    />
                    <p className="field-hint">
                      {t('开启后逐页解析，并把上一页末尾传给下一页，适合跨页表格和长代码；速度会明显变慢。')}
                    </p>
                  </div>
                ) : null}
              </div>
            </details>
            <p className="import-foot">{t('普通 PDF 会优先读取文字层；扫描版请展开上面的增强选项用 OCR 入口（仅 macOS，最多 300 页）。选完文件后会转到右下角任务中心，导入过程中可以离开这个页面或取消。Markdown / HTML / DOCX 会保留标题层级并切成章节；DRM 加密的电子书无法导入，DOCX 目前只保留文字。')}</p>
            {busy && (deepPdf || visionPdf) && (deepPdf ? doclingStatus?.available === true : true) ? (
              <p className="field-hint">
                {doclingProgress?.phase === 'pages' && doclingProgress.total
                  ? pagesProgressLabel(doclingProgress, visionPdf)
                  : doclingProgress?.phase === 'build'
                    ? t('正在识别段落、表格和图表…')
                    : doclingProgress?.phase === 'assemble'
                      ? t('正在组装章节…')
                      : doclingProgress?.phase === 'enrich'
                        ? t('正在处理图表和表格…')
                        : t('正在解析…')}
              </p>
            ) : null}
            {busy && (deepPdf || visionPdf) ? (
              <Button
                type="button"
                className="text-button danger"
                onClick={() => void cancelDeepParse()}
              >
                {visionPdf ? t('取消视觉解析') : t('取消深度解析')}
              </Button>
            ) : null}
          </section>
        ) : mode === 'text' ? (
          <section className="import-pane">
            <div className="import-field-row">
              <label className="import-field">
                {t('标题')}
                <Field value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t('不填则使用「未命名文本」')} />
              </label>
              <label className="import-field">
                {t('作者')}
                <Field value={author} onChange={(event) => setAuthor(event.target.value)} placeholder={t('可选')} />
              </label>
            </div>
            <label className="import-field">
              {t('正文')}
              <TextArea value={text} onChange={(event) => setText(event.target.value)} rows={12} placeholder={t('粘贴文章、读书笔记或整本书的文字…')} />
            </label>
            <div className="import-actions">
              <span className="muted">{text.trim().length.toLocaleString()} {t('字')}</span>
              <Button type="button" className="primary-button" onClick={() => void importText()} disabled={importing || text.trim().length < 20}>
                {busy ? t('正在整理…') : t('导入文本')}
              </Button>
            </div>
            {skipReferencesOption}
          </section>
        ) : mode === 'highlights' ? (
          <section className="import-pane">
            <p className="import-hint">
              {t('支持 Readwise 的 CSV 导出、Kindle 的 My Clippings.txt，以及微信读书复制的笔记文本或 HTML 导出。每本书会建立一本独立书籍，每条划线保存为可编辑的高亮笔记。')}
            </p>
            <Checkbox
              checked={mergeHighlights}
              onChange={setMergeHighlights}
              label={t('合并到同名书（书名和作者都匹配时追加划线）')}
            />
            <div className="import-actions">
              <Button type="button" className="primary-button" onClick={() => void chooseHighlights()} disabled={importing}>
                {busy ? t('正在整理划线…') : t('选择划线文件')}
              </Button>
              <Button type="button" className="ghost-button" onClick={() => void chooseWechatHighlights()} disabled={importing}>
                {t('导入微信读书笔记')}
              </Button>
              <Button type="button" className="ghost-button" onClick={() => void syncReadwise()} disabled={importing}>
                {t('同步 Readwise')}
              </Button>
            </div>
            <p className="import-foot">
              {t('微信读书：在 App 的笔记页复制笔记，或导出为 .txt / .md / .html 后选择文件；支持书名、作者、章节标题和「想法 / 笔记」。Readwise 请选择 readwise.csv 或先在设置里配置 Token 后直接同步；Kindle 请选择 My Clippings.txt。重复划线会自动去重；不勾选合并时会为每本书建立新书。')}
            </p>
          </section>
        ) : mode === 'opds' ? (
          <section className="import-pane">
            <p className="import-hint">{t('连接 Calibre / 局域网在线书库：填一个公开的 OPDS 目录地址，列出 EPUB / PDF 后可以直接导入。')}</p>
            <label className="import-field">
              {t('OPDS 地址')}
              <Field value={opdsUrl} onChange={(event) => setOpdsUrl(event.target.value)} placeholder="https://example.com/opds" />
            </label>
            {opdsSearchTemplate ? (
              <div className="import-actions">
                <Field
                  value={opdsQuery}
                  onChange={(event) => setOpdsQuery(event.target.value)}
                  placeholder={t('在书库中搜索')}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void searchOpds()
                  }}
                />
                <Button type="button" className="ghost-button" onClick={() => void searchOpds()} disabled={importing || !opdsQuery.trim()}>
                  {opdsBusy === 'search' ? t('搜索中…') : t('搜索')}
                </Button>
                {opdsQuery ? (
                  <Button
                    type="button"
                    className="text-button muted"
                    onClick={() => {
                      setOpdsQuery('')
                      void browseOpds()
                    }}
                    disabled={importing}
                  >
                    {t('清除')}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <div className="opds-auth">
              <Field value={opdsUser} onChange={(event) => setOpdsUser(event.target.value)} placeholder={t('用户名（可选）')} />
              <Field
                type="password"
                value={opdsPass}
                onChange={(event) => setOpdsPass(event.target.value)}
                placeholder={t('密码（可选）')}
                autoComplete="current-password"
              />
            </div>
            <div className="import-actions">
              <Button type="button" className="primary-button" onClick={() => void browseOpds()} disabled={importing || !opdsUrl.trim()}>
                {opdsBusy === 'list' ? t('正在读取…') : t('浏览书库')}
              </Button>
            </div>
            {opdsEntries.length > 0 ? (
              <div className="opds-list">
                {opdsEntries.map((entry) => (
                  <div key={entry.url} className="opds-row">
                    <div>
                      <strong>{entry.title}</strong>
                      <span>{entry.author || t('未知作者')} · {entry.format}</span>
                    </div>
                    <Button type="button" className="text-button" onClick={() => void importOpds(entry)} disabled={importing}>
                      {opdsBusy === entry.url ? t('导入中…') : t('导入')}
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
            {opdsNext ? (
              <div className="import-actions">
                <Button type="button" className="ghost-button" onClick={() => void loadMoreOpds()} disabled={importing}>
                  {opdsBusy === 'more' ? t('正在读取…') : t('加载更多')}
                </Button>
              </div>
            ) : null}
          </section>
        ) : (
          <section className="import-pane">
            <label className="import-field">
              {t('网页地址')}
              <Field value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/article" autoFocus />
            </label>
            <p className="import-hint">{t('会抓取网页正文，去掉导航和广告，并把正文图片下载到本地；失败的图片会跳过。也可以直接导入本地 HTML 文件。')}</p>
            <div className="import-actions">
              <span className="muted">{t('只支持公开的 http / https 页面')}</span>
              <Button type="button" className="primary-button" onClick={() => void importUrl()} disabled={importing || !url.trim()}>
                {busy ? t('正在抓取…') : t('抓取并导入')}
              </Button>
            </div>
            {skipReferencesOption}
          </section>
        )}

        {error ? <div className="inline-error" role="alert">{error}</div> : null}
      </div>
    </div>
  )
}
