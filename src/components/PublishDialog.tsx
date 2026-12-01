import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import { t, useLocale } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'

import type { BookSummary } from '../../shared/types.js'
import type { PublishCoverStyle } from '../lib/publish-cover.js'
import { todayStamp } from '../lib/export.js'
import { Checkbox } from './Checkbox.js'
import { Select } from './Select.js'

interface PublishDialogProps {
  open: boolean
  book: BookSummary
  title: string
  markdown: string
  onClose(): void
}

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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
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

export function PublishDialog({ open, book, title, markdown, onClose }: PublishDialogProps): JSX.Element | null {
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
    }
    prevOpenRef.current = open
  }, [open, title, markdown, book.title])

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
  if (!open) return null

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
      })
      const saved = await bridge.saveBinary(pkg.fileName, bytesToBase64(pkg.archive))
      // `SaveFileResult.path` 是可空的（`{ saved: boolean; path: string | null }`）：
      // 只看 `saved` 会拼出「发布包已导出到 null」；用户在保存面板里取消时则什么都不说，
      // 界面停在被按钮闪一下的状态（见 #55）。
      if (!saved.saved) {
        setNotice(t('已取消导出'))
      } else if (saved.path) {
        setNotice(`${t('发布包已导出到')} ${saved.path}`)
      } else {
        setNotice(t('发布包已导出，请在下载目录查看。'))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={() => !busy && onClose()}>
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
          <button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label={t('关闭')}>
            <CloseIcon />
          </button>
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
              <input value={displayTitle} onChange={(event) => setDisplayTitle(event.target.value)} />
            </label>
            <label className="import-field">
              {t('摘要')}
              <textarea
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
            <div className="publish-actions">
              <button type="button" className="ghost-button" onClick={onClose} disabled={busy}>
                {t('关闭')}
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => void exportPackage()}
                disabled={busy || !markdown.trim() || !coverReady}
              >
                {busy ? t('正在打包…') : t('导出发布包')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
