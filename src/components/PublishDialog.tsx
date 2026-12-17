import { Button, Field, TextArea } from './Controls.js'
import { DateField } from './DateField.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import {
  PUBLISH_PLATFORMS,
  type BookSummary,
  type CompressedIllustration,
  type IllustrationCandidate,
  type Publication,
  type PublishPlatform,
} from '../../shared/types.js'
import { resolvePublicationAnchor } from '../hooks/usePublications.js'
import { calendarStamp, platformLabelOf, platformShortOf } from '../lib/publish-tracking.js'
import { bytesToBase64 } from '../lib/base64.js'
import { messageOf } from '../lib/errors.js'
import { t, useLocale } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'

import type { PublishCoverStyle } from '../lib/publish-cover.js'
import type { PublishIllustrationInput } from '../lib/publish-package.js'
import type { ToastState } from '../hooks/useToast.js'
import { todayStamp } from '../lib/export.js'
import { Checkbox } from './Checkbox.js'
import { ImagePickerDialog } from './ImagePickerDialog.js'
import { Select } from './Select.js'
import { formatBytes } from './settingsFormat.js'

interface PublishDialogProps {
  open: boolean
  book: BookSummary
  title: string
  markdown: string
  /**
   * 发表台账挂靠的内容 id。不传时弹窗按「本书最近一份成稿」自行解析；
   * 两边都拿不到（这本书还没有内容库条目）时记录区不显示，而不是写一条指向不存在内容的台账。
   */
  contentId?: string | null
  /** 可选的全局提示条（App 的 `useToast`）；不传时撤销入口留在记录区内部。 */
  onNotify?(toast: ToastState): void
  onClose(): void
}

/**
 * 「记录这次发表」区：导出成功后出现，把这份内容发到了哪个平台登记进台账。
 *
 * PublishDialog 与 ListenPanel 共用同一个实现（导出的东西不同，台账形状一样）：
 * 平台 chips（选中「其他」出输入框）、链接、日期（默认今天）、一句备注。
 * 保存后给带「撤销」的提示——撤销就是硬删这条记录（台账不进回收站）。
 *
 * `contentId` 为空时整块不渲染：没有可挂靠的内容条目就没有台账，
 * 显示一个填完注定失败的表单比不显示更糟。
 */
export function PublicationRecordPanel({
  contentId,
  itemTitle,
  preferredPlatforms = PUBLISH_PLATFORMS,
  onNotify,
  onRecorded,
  onRevoked,
}: {
  contentId: string | null
  itemTitle: string
  /** 平台 chips 的默认选中项（听读面板传播客系，第一个即默认值）。 */
  preferredPlatforms?: readonly PublishPlatform[]
  onNotify?(toast: ToastState): void
  onRecorded?(publication: Publication): void
  /** 撤销成功后的通知：宿主（内容库列表）据此刷新徽标，否则会留着一条已经不存在的记录。 */
  onRevoked?(publicationId: string): void
}): JSX.Element | null {
  useLocale()
  const [platform, setPlatform] = useState<PublishPlatform>(preferredPlatforms[0] ?? 'other')
  const [platformCustom, setPlatformCustom] = useState('')
  const [url, setUrl] = useState('')
  const [publishedAt, setPublishedAt] = useState(() => calendarStamp())
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 刚记下的那条：撤销入口只在它还活着的时候给出（撤销后再点会误删下一条同名记录）。 */
  const [undoable, setUndoable] = useState<Publication | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // 换挂靠条目（同一个面板实例复用到别的内容上）时丢掉上一次没提交的输入，
  // 否则用户改个标题再点「记一笔」，登记到新书上的还是旧平台的链接。
  useEffect(() => {
    setPlatform(preferredPlatforms[0] ?? 'other')
    setPlatformCustom('')
    setUrl('')
    setNote('')
    setPublishedAt(calendarStamp())
    setError(null)
    setNotice(null)
    setUndoable(null)
  }, [contentId, preferredPlatforms])

  /** 返回发表平台或自定义平台的展示名称。 */
  const labelOf = (value: PublishPlatform, custom: string): string =>
    value === 'other' ? custom.trim() || '其他' : platformLabelOf(value)

  /** 撤销或替换待撤销的发表记录操作。 */
  async function undo(id: string): Promise<void> {
    // 先摘掉撤销入口再删：双击/重复点「撤销」时第二次点不该再发一次 DELETE
    // （那会删掉同一次会话里刚记下的另一条，或者把已删的当不存在报错）。
    setUndoable((current) => (current?.id === id ? null : current))
    try {
      await bridge.deletePublication(id)
      setNotice(t('已撤销这条发表记录。'))
      onRevoked?.(id)
    } catch (err) {
      setError(messageOf(err))
    }
  }

  /** 保存当前数据。 */
  async function save(): Promise<void> {
    if (!contentId || busy) return
    if (platform === 'other' && !platformCustom.trim()) {
      setError(t('选「其他」时要填平台名。'))
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const created = await bridge.createPublication({
        contentId,
        platform,
        platformCustom: platform === 'other' ? platformCustom.trim() : null,
        url: url.trim() || null,
        publishedAt,
        note: note.trim() || null,
      })
      setUndoable(created)
      setPlatformCustom('')
      setUrl('')
      setNote('')
      onRecorded?.(created)
      const text = `${t('已记录发表')}：${t(labelOf(created.platform, created.platformCustom ?? ''))}`
      const action = { label: t('撤销'), onClick: () => void undo(created.id) }
      if (onNotify) onNotify({ kind: 'info', text, action })
      else setNotice(text)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  if (!contentId) return null
  const needsCustom = platform === 'other'

  return (
    <div className="publish-record" role="group" aria-label={t('记录这次发表')}>
      <div className="publish-record-head">
        <strong>{t('记录这次发表')}</strong>
        <span className="publish-record-sub" data-tip={itemTitle}>
          {itemTitle}
        </span>
      </div>
      <div className="publish-record-chips">
        {PUBLISH_PLATFORMS.map((item) => (
          <Button
            key={item}
            type="button"
            className={`filter-chip publish-platform-chip${platform === item ? ' is-active' : ''}`}
            onClick={() => setPlatform(item)}
            aria-pressed={platform === item}
            title={t(platformLabelOf(item))}
          >
            <span aria-hidden="true">{platformShortOf(item)}</span>
            <span className="sr-only">{t(platformLabelOf(item))}</span>
          </Button>
        ))}
      </div>
      {needsCustom ? (
        <label className="import-field">
          {t('平台名')}
          <Field
            value={platformCustom}
            onChange={(event) => setPlatformCustom(event.target.value)}
            maxLength={80}
            placeholder={t('填一个说得清的名字')}
          />
        </label>
      ) : null}
      <div className="publish-record-fields">
        <label className="import-field">
          {t('链接')}
          <Field
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            maxLength={2048}
            placeholder="https://"
            inputMode="url"
          />
        </label>
        <label className="import-field">
          {t('发表日期')}
          <DateField value={publishedAt} onChange={setPublishedAt} label={t('发表日期')} />
        </label>
        <label className="import-field">
          {t('备注')}
          <Field
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={500}
            placeholder={t('一句话就好：哪一版、发到哪个号')}
          />
        </label>
      </div>
      <div className="publish-record-actions">
        <Button
          type="button"
          className="primary-button small"
          onClick={() => void save()}
          disabled={busy || !publishedAt || (needsCustom && !platformCustom.trim())}
        >
          {busy ? t('保存中…') : t('记一笔')}
        </Button>
        {notice ? (
          <span className="publish-record-feedback" role="status">
            {notice}
            {undoable ? (
              <Button type="button" className="text-button" onClick={() => void undo(undoable.id)}>
                {t('撤销')}
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  )
}

/** 从 Markdown 中提取纯文本摘要。 */
function summaryOf(markdown: string, length = 140): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[>*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, length)
}

/** 封面生成时的输入指纹：导出前用它判断预览图是否还属于当前内容。 */
function coverFingerprint(input: {
  title: string
  author: string
  date: string
  description: string
  style: PublishCoverStyle
}): string {
  return JSON.stringify(input)
}

/** 渲染发布对话框组件。 */
export function PublishDialog({
  open,
  book,
  title,
  markdown,
  contentId = null,
  onNotify,
  onClose,
}: PublishDialogProps): JSX.Element | null {
  useLocale()
  const [displayTitle, setDisplayTitle] = useState(title || book.title)
  const [description, setDescription] = useState('')
  const [includeCover, setIncludeCover] = useState(true)
  const [includeMarkdown, setIncludeMarkdown] = useState(true)
  const [coverStyle, setCoverStyle] = useState<PublishCoverStyle>('paper')
  const [cover, setCover] = useState('')
  const [coverFingerprints, setCoverFingerprints] = useState('')
  const [coverError, setCoverError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /**
   * 台账挂靠的内容条目：调用方给了就用，没给按「本书最近一份成稿」解析。
   * 解析放在弹窗内部，是为了不逼着每个入口都先查一遍内容库（`BookCompose` 里那条路径
   * 手上只有书和正文，没有 artifact id）。
   */
  const [anchorId, setAnchorId] = useState<string | null>(contentId)
  /** 这一轮是否真的导出成功（取消保存面板不算）——只有成功才出现记录区。 */
  const [exported, setExported] = useState(false)
  // —— 分享页插图（v0.3）——
  /** 选图弹窗的候选清单；null = 还没拉过（首次点开时经 IPC 扫描章节图片）。 */
  const [illustrationCandidates, setIllustrationCandidates] = useState<IllustrationCandidate[] | null>(null)
  const [illustrationsLoading, setIllustrationsLoading] = useState(false)
  const [illustrations, setIllustrations] = useState<IllustrationCandidate[]>([])
  /** id → 压缩结果（含 data URL）；选图弹窗与导出共用，避免重复压缩。 */
  const [compressedIllustrations, setCompressedIllustrations] = useState<Record<string, CompressedIllustration>>({})
  const [pickerOpen, setPickerOpen] = useState(false)
  const [illustrationBudgetMB, setIllustrationBudgetMB] = useState(3)
  // 导出日期是普通 state，只在「打开」时重新取样（见下面的 reset effect）。
  // 原来写的是 `useMemo(() => todayStamp(), [open])`：工厂函数根本没用 `open`，
  // 等于拿依赖数组当「变化时重算」用，既误导读者也是 exhaustive-deps 违规（见 #54）。
  const [date, setDate] = useState(() => todayStamp())
  // 当前输入对应的封面指纹。和 coverFingerprints（已生成那张图的指纹）不一致，
  // 说明用户刚改过标题/摘要/样式，或封面还没生成完：此时预览与导出都不可信。
  const currentCoverKey = coverFingerprint({
    title: displayTitle.trim() || book.title,
    author: book.author,
    date,
    description,
    style: coverStyle,
  })
  const coverReady = !includeCover || (cover !== '' && coverFingerprints === currentCoverKey)
  const coverStale = includeCover && !coverReady
  const coverReplacing = coverStale && cover !== ''

  // 只在「打开」这一刻重置。`title` / `markdown` / `book.title` 必须留在依赖里（关着的时候
  // 换了内容，下次打开要按新内容初始化），但它们在对话框**开着**时的变化（AI 改写回调、
  // 草稿自动保存、markdown 重新构建）绝不能再把用户手改的标题/摘要覆盖掉（#124）。
  const prevOpenRef = useRef(false)
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setDisplayTitle(title || book.title)
      setDescription(summaryOf(markdown, 140))
      // 跨零点长时间停在对话框里时，导出日期与封面上的日期要跟着变成当天。
      setDate(todayStamp())
      setIncludeCover(true)
      setIncludeMarkdown(true)
      setCoverStyle('paper')
      setError(null)
      setNotice(null)
      setCoverError('')
      // 上次导出异常中断会把 busy 留在 true，重开时按钮会一直显示「正在打包…」。
      setBusy(false)
      // 换书/换文章时必须丢掉上一份封面，否则会把它导出进当前发布包。
      setCover('')
      setCoverFingerprints('')
      // 上一次导出的「记录发表」区不能跟着新的文章留着：那会让用户把台账记到上一份内容上。
      setExported(false)
      // 插图选择属于上一份内容：换书/重开必须清空，候选清单下次打开重新扫描。
      setIllustrationCandidates(null)
      setIllustrations([])
      setCompressedIllustrations({})
      setPickerOpen(false)
      setIllustrationBudgetMB(3)
    }
    prevOpenRef.current = open
  }, [open, title, markdown, book.title])

  // 台账锚点：调用方传的 id 优先，否则找本书最近一份成稿。关掉时不清空——
  // 记录区在导出成功后才出现，用户在同一个弹窗里操作时锚点必须还认得。
  useEffect(() => {
    if (contentId) {
      setAnchorId(contentId)
      return
    }
    if (!open) return
    let cancelled = false
    void resolvePublicationAnchor({ bookId: book.id }).then((id) => {
      if (!cancelled) setAnchorId(id)
    })
    return () => {
      cancelled = true
    }
  }, [open, contentId, book.id])

  useEffect(() => {
    if (!open || !includeCover) return
    let cancelled = false
    const key = coverFingerprint({
      title: displayTitle.trim() || book.title,
      author: book.author,
      date,
      description,
      style: coverStyle,
    })
    const timer = window.setTimeout(() => {
      void import('../lib/publish-cover.js')
        .then(({ renderPublishCover }) => {
          const next = renderPublishCover({
            title: displayTitle.trim() || book.title,
            author: book.author,
            date,
            description,
            style: coverStyle,
          })
          if (!cancelled) {
            setCover(next)
            setCoverFingerprints(key)
            setCoverError('')
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          // 生成失败时不能留着旧封面：预览和导出都会用错图。
          setCover('')
          setCoverFingerprints('')
          setCoverError(err instanceof Error ? err.message : String(err))
        })
    }, 80)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, includeCover, displayTitle, description, book.title, book.author, date, coverStyle])

  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => { if (!busy) onClose() }, 'button')
  const overlayClose = useOverlayClose(() => { if (!busy) onClose() })
  if (!open) return null

  const illustrationBudgetBytes = illustrationBudgetMB * 1024 * 1024
  const illustrationTotal = illustrations.reduce(
    (sum, item) => sum + (compressedIllustrations[item.id]?.compressedBytes ?? 0),
    0,
  )
  const illustrationsOverBudget = illustrationTotal > illustrationBudgetBytes

  /** 打开插图选择器。 */
  function openIllustrationPicker(): void {
    setPickerOpen(true)
    if (illustrationCandidates) return
    setIllustrationsLoading(true)
    void bridge
      .listBookIllustrations(book.id)
      .then((list) => setIllustrationCandidates(list))
      .catch(() => setIllustrationCandidates([]))
      .finally(() => setIllustrationsLoading(false))
  }

  /** 确认插图。 */
  function confirmIllustrations(
    selected: IllustrationCandidate[],
    fresh: CompressedIllustration[],
  ): void {
    setIllustrations(selected)
    if (fresh.length > 0) {
      setCompressedIllustrations((current) => {
        const next = { ...current }
        for (const item of fresh) next[item.id] = item
        return next
      })
    }
    setPickerOpen(false)
  }

  /** 导出打包文件。 */
  async function exportPackage(): Promise<void> {
    if (!markdown.trim() || busy) return
    // 封面过期时不能导出：否则会把上一份（甚至上一本书）的封面打进发布包。
    if (!coverReady) {
      setError(coverReplacing ? t('封面正在按新的标题或摘要重新生成，完成前无法导出。') : t('封面还在生成中，请稍候再导出。'))
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      // 选中的插图里没压缩过的先补压（弹窗里勾选时压过一轮，这里兜住跳过弹窗直接导出的情况）。
      const cache = { ...compressedIllustrations }
      const missing = illustrations.filter((item) => !cache[item.id]).map((item) => item.id)
      if (missing.length > 0) {
        const results = await bridge.compressImages(missing)
        for (const item of results) cache[item.id] = item
        setCompressedIllustrations((current) => {
          const next = { ...current }
          for (const item of results) next[item.id] = item
          return next
        })
      }
      const illustrationPayload: PublishIllustrationInput[] = illustrations
        .filter((item) => cache[item.id])
        .map((item) => ({
          dataUrl: cache[item.id]!.dataUrl,
          alt: item.alt,
          caption: item.caption,
          chapterTitle: item.chapterTitle,
        }))
      if (illustrations.length > 0 && illustrationPayload.length < illustrations.length) {
        throw new Error(t('有图片压缩失败，请重新选图后再导出。'))
      }
      const { buildPublishPackage } = await import('../lib/publish-package.js')
      const pkg = await buildPublishPackage({
        bookTitle: book.title,
        author: book.author,
        title: displayTitle,
        markdown,
        description,
        date,
        coverDataUrl: cover,
        includeCover,
        includeMarkdown,
        coverStyle,
        illustrations: illustrationPayload.length > 0 ? illustrationPayload : undefined,
        illustrationBudgetBytes,
      })
      const saved = await bridge.saveBinary(pkg.fileName, bytesToBase64(pkg.archive))
      // `SaveFileResult.path` 是可空的（`{ saved: boolean; path: string | null }`）：
      // 只看 `saved` 会拼出「发布包已导出到 null」；用户在保存面板里取消时则什么都不说，
      // 界面停在被按钮闪一下的状态（见 #55）。
      if (!saved.saved) {
        setNotice(t('已取消导出'))
      } else if (saved.path) {
        setNotice(`${t('发布包已导出到')} ${saved.path}`)
        setExported(true)
      } else {
        setNotice(t('发布包已导出，请在下载目录查看。'))
        setExported(true)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="publish-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('导出发布包')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="import-head">
          <div>
            <h2>{t('发布这本书')}</h2>
            <p>{t('生成一个可以直接上传到静态托管的发布包。')}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className="publish-grid">
          <div className="publish-preview">
            {includeCover ? (
              cover ? (
                <img src={cover} alt={t('发布封面预览')} />
              ) : (
                <div className="publish-cover-empty">{coverError ? t('封面生成失败') : t('正在生成封面…')}</div>
              )
            ) : (
              <div className="publish-cover-empty">{t('不包含封面')}</div>
            )}
            <span>
              {includeCover
                ? coverReplacing
                  ? t('正在按新内容重绘封面…')
                  : t('封面 / OG 图 · 1200 × 630')
                : t('未选择封面')}
            </span>
          </div>

          <div className="publish-fields">
            <label className="import-field">
              {t('文章标题')}
              <Field value={displayTitle} onChange={(event) => setDisplayTitle(event.target.value)} />
            </label>
            <label className="import-field">
              {t('摘要')}
              <TextArea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
                placeholder={t('用于页面描述和社交分享')}
              />
            </label>
            <label className="import-field">
              {t('封面样式')}
              <Select
                value={coverStyle}
                onChange={(value) => setCoverStyle(value as PublishCoverStyle)}
                ariaLabel={t('封面样式')}
                options={[
                  { value: 'paper', label: t('纸色 · 页边') },
                  { value: 'ink', label: t('墨色 · 夜读') },
                  { value: 'minimal', label: t('极简 · 蓝') },
                ]}
              />
            </label>
            <div className="publish-checks">
              <Checkbox checked={includeCover} onChange={setIncludeCover} label={t('包含封面和 OG 图')} />
              <Checkbox checked={includeMarkdown} onChange={setIncludeMarkdown} label={t('附带 Markdown 原稿')} />
            </div>
            <div className="publish-illustrations-row">
              <Button type="button" className="ghost-button small" onClick={openIllustrationPicker} disabled={busy}>
                {illustrations.length > 0
                  ? `${t('选择插图')}（${illustrations.length}）`
                  : t('选择插图')}
              </Button>
              <label className="import-field publish-budget-field">
                {t('插图预算')}
                <Select
                  value={String(illustrationBudgetMB)}
                  onChange={(value) => setIllustrationBudgetMB(Number(value))}
                  ariaLabel={t('插图预算')}
                  options={[
                    { value: '1', label: '1 MB' },
                    { value: '3', label: '3 MB' },
                    { value: '5', label: '5 MB' },
                    { value: '10', label: '10 MB' },
                  ]}
                />
              </label>
            </div>
            <p className="field-hint">
              {illustrations.length === 0
                ? t('未选插图，分享页保持纯文字。')
                : t('已选 {count} 张 · {used} / {budget}')
                    .replace('{count}', String(illustrations.length))
                    .replace('{used}', formatBytes(illustrationTotal))
                    .replace('{budget}', formatBytes(illustrationBudgetBytes))}
            </p>
            {illustrationsOverBudget ? (
              <div className="inline-notice" role="status">
                {t('超出预算：导出会被阻止，请减少图片或调高预算。')}
              </div>
            ) : null}
            <p className="field-hint">
              {t('发布包包含 index.html、cover.png、metadata.json 和一份上传说明。静态页不依赖外部资源。')}
              {includeMarkdown ? ` ${t('附带 Markdown 原稿。')}` : ''}
            </p>
            {coverError ? <div className="inline-error" role="alert">{coverError}</div> : null}
            {coverReplacing && !coverError ? (
              <div className="inline-notice" role="status" aria-live="polite">
                {t('封面正在按新的标题或摘要重新生成，完成前无法导出。')}
              </div>
            ) : null}
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}
            {exported ? (
              <PublicationRecordPanel
                contentId={anchorId}
                itemTitle={displayTitle.trim() || book.title}
                onNotify={onNotify}
              />
            ) : null}
            <div className="publish-actions">
              <Button type="button" className="ghost-button" onClick={onClose} disabled={busy}>
                {t('关闭')}
              </Button>
              <Button
                type="button"
                className="primary-button"
                onClick={() => void exportPackage()}
                disabled={busy || !markdown.trim() || !coverReady}
              >
                {busy ? t('正在打包…') : t('导出发布包')}
              </Button>
            </div>
          </div>
        </div>
      </div>
      </div>
      <ImagePickerDialog
        open={pickerOpen}
        candidates={illustrationCandidates ?? []}
        loading={illustrationsLoading}
        initialSelected={illustrations}
        budgetBytes={illustrationBudgetBytes}
        compressedCache={compressedIllustrations}
        onConfirm={confirmIllustrations}
        onClose={() => setPickerOpen(false)}
      />
    </>
  )
}
