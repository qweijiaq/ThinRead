import { Button, Field } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { t, useLocale } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'

import type { BookSummary, ChapterMeta } from '../../shared/types.js'
import { Select } from './Select.js'

interface SplitBookDialogProps {
  open: boolean
  book: BookSummary | null
  chapters: ChapterMeta[]
  onClose(): void
  onSplit(book: BookSummary): void
}

/** 渲染拆分书籍对话框组件。 */
export function SplitBookDialog({ open, book, chapters, onClose, onSplit }: SplitBookDialogProps): JSX.Element | null {
  useLocale()
  const options = useMemo(() => {
    // 与侧边目录同口径（#70）：隐藏章节（封面/目录/广告/版权页）不参与拆分。原来直接
    // `chapters.slice(1)`，隐藏章节会混进下拉、占据编号，用户按目录里的「02」去选会落到
    // 另一章上，甚至能拆出一本只有封面的书。
    const selectable = chapters.filter((chapter) => !chapter.hidden)
    // 序号按**可见位置**算，和 `ChapterList`（`visible.forEach((chapter, index) => index + 1)`）
    // 完全一致；不能用 `chapter.idx`，那是库里的全量序号，会把隐藏章节也算进去。
    // 拆分点必须在书中间（主进程按全量章节校验 `splitIndex > 0`），所以只排除全书第一段：
    // 第一段是隐藏的封面时，可见的第一章仍然是合法拆分点。
    const firstChapterId = chapters[0]?.id
    return selectable.flatMap((chapter, index) =>
      chapter.id === firstChapterId
        ? []
        : [{ value: chapter.id, label: `${String(index + 1).padStart(2, '0')} · ${chapter.title}` }],
    )
  }, [chapters])
  const [fromChapterId, setFromChapterId] = useState('')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /**
   * 只在「打开那一刻 / 换了书」初始化一次。`options` 是 `useMemo` 结果，`chapters` 引用一变就是
   * 新对象；原来把它放进依赖，对话框开着时只要章节列表被刷新（保存笔记、隐藏/恢复章节、
   * `refreshBook` 等），就会把用户已选的拆分章节和**手改过的新书书名**一起重置回默认值（#153）。
   */
  const initKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!open || !book) {
      if (!open) initKeyRef.current = null
      return
    }
    if (initKeyRef.current === book.id) return
    initKeyRef.current = book.id
    setFromChapterId(options[0]?.value ?? '')
    setTitle(`${book.title} · ${t('下篇')}`)
    setError(null)
    // `options` 故意不进依赖：它只需要在打开那一刻的当前值（见上面的说明）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, book?.id])

  // 列表刷新后只做「修正失效值」：已选章节被删/被并走时回落到第一个可选项，不动书名与其它输入。
  useEffect(() => {
    if (!open || options.length === 0) return
    setFromChapterId((current) =>
      options.some((option) => option.value === current) ? current : options[0]?.value ?? '',
    )
  }, [open, options])

  // 初始聚焦选择器必须是自绘 Select 的触发按钮：本组件没有原生 `<select>`，
  // 原来的 `'select'` 永远命中不到，会退回到 `[data-autofocus]` → 头部的「关闭 ×」，
  // 键盘用户直接回车等于关掉对话框（#154）。
  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => { if (!busy) onClose() }, '.ui-select-trigger')
  const overlayClose = useOverlayClose(() => { if (!busy) onClose() })
  if (!open || !book) return null

  /** 拆分数据。 */
  async function split(): Promise<void> {
    if (!book || !fromChapterId || busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await bridge.splitBook(book.id, fromChapterId, title.trim() || `${book.title} · ${t('下篇')}`)
      onSplit(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="split-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('拆分书籍')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="import-head">
          <div>
            <h2>{t('拆分书籍')}</h2>
            <p>{t('从选中的章节开始，把后面的章节和笔记移到一本新书。')}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>
        {options.length === 0 ? (
          <p className="import-hint">{t('这本书只有一章，暂时无法拆分。')}</p>
        ) : (
          <>
            <label className="import-field">
              {t('新书从哪一章开始')}
              <Select
                value={fromChapterId}
                onChange={setFromChapterId}
                options={options}
                ariaLabel={t('拆分位置')}
                disabled={busy}
              />
            </label>
            <label className="import-field">
              {t('新书书名')}
              {/* 提交期间禁用（#71）：请求参数在点击「拆分成两本」那一刻就取好了，
                  还能继续改书名只会被静默丢弃，却让人以为改后生效。 */}
              <Field value={title} onChange={(event) => setTitle(event.target.value)} disabled={busy} />
            </label>
            <p className="import-hint">{t('原书保留前面的章节；两本书共用同一份章节和笔记数据，之后可以分别改名。')}</p>
            <div className="merge-actions">
              <span className="muted">{t('原书')}：{book.title}</span>
              <Button type="button" className="primary-button" onClick={() => void split()} disabled={busy || !fromChapterId}>
                {busy ? t('正在拆分…') : t('拆分成两本')}
              </Button>
            </div>
          </>
        )}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
      </div>
    </div>
  )
}
