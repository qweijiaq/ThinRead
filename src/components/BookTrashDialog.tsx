import { Button } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useState, type JSX } from 'react'

import type { TrashedBook } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { EmptyState } from './EmptyState.js'
import { DialogShell } from './DialogShell.js'
import { shortDateTime } from './locale-date.js'
import { SkeletonRows } from './Skeleton.js'

interface BookTrashDialogProps {
  open: boolean
  onClose(): void
  onChanged(): void
}

export function BookTrashDialog({ open, onClose, onChanged }: BookTrashDialogProps): JSX.Element | null {
  // t() 是普通函数、不订阅语言变化：不调用 useLocale() 的话，对话框开着切语言不会重渲染。
  useLocale()
  const [books, setBooks] = useState<TrashedBook[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // Esc 与遮罩、关闭按钮保持一致：恢复/删除还在跑时不许关掉对话框，
  // 否则异步回调稍后 setState 打到已隐藏的组件上，失败提示会丢。守卫与 DialogShell 的
  // 焦点/Esc/遮罩三处共用同一个 `requestClose`。
  function requestClose(): void {
    if (!busy) onClose()
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    // 拉取期间先清空上一轮的列表：旧条目仍在渲染时，行内按钮不受 loading 限制，计数也是过期值。
    setBooks([])
    void bridge
      .listTrashedBooks()
      .then((items) => {
        if (!cancelled) setBooks(items)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  if (!open) return null

  async function restore(item: TrashedBook): Promise<void> {
    if (busy) return
    setBusy(item.id)
    setError(null)
    try {
      const book = await bridge.restoreTrashedBook(item.id)
      if (!book) throw new Error(t('这本书已经存在，无法恢复。'))
      setBooks((current) => current.filter((entry) => entry.id !== item.id))
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function purge(item: TrashedBook): Promise<void> {
    if (busy) return
    const confirmed = await confirmDialog({
      title: t('彻底删除书籍'),
      message: `${t('彻底删除')}《${item.title}》${t('及其')} ${item.chapterCount} ${t('节、')}${item.noteCount} ${t('条笔记？删除后无法恢复。')}`,
      confirmLabel: t('彻底删除'),
      danger: true,
    })
    if (!confirmed) return
    setBusy(item.id)
    setError(null)
    try {
      await bridge.purgeTrashedBook(item.id)
      setBooks((current) => current.filter((entry) => entry.id !== item.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function empty(): Promise<void> {
    if (busy || books.length === 0) return
    const snapshot = books
      .map((item) => item.id)
      .sort()
      .join(',')
    const confirmed = await confirmDialog({
      title: t('清空书籍回收站'),
      message: `${t('彻底删除')} ${books.length} ${t('本书及其章节、笔记？删除后无法恢复。')}`,
      confirmLabel: t('清空'),
      danger: true,
    })
    if (!confirmed) return
    setBusy('empty')
    setError(null)
    try {
      // emptyBookTrash 清的是整张表，先确认回收站内容与确认框里的数量仍然一致。
      const latest = await bridge.listTrashedBooks()
      if (latest.map((item) => item.id).sort().join(',') !== snapshot) {
        setBooks(latest)
        setError(t('回收站内容刚刚发生了变化，已刷新列表，请重新确认后再清空。'))
        return
      }
      await bridge.emptyBookTrash()
      setBooks([])
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <DialogShell
      open={open}
      onClose={requestClose}
      ariaLabel={t('最近删除的书籍')}
      title={t('书籍回收站')}
      subtitle={t('删除的书籍、章节和笔记会保留 30 天，恢复后文件和笔记一起回来。')}
      subtitleClassName="trash-hint"
      modalClassName="modal trash-modal"
      error={error}
      skeleton={
        loading ? (
          <div className="trash-loading" role="status" aria-busy="true">
            <span className="sr-only">{t('正在加载…')}</span>
            <SkeletonRows rows={3} />
          </div>
        ) : null
      }
      closeDisabled={Boolean(busy)}
      initialFocusSelector="button"
    >
      {!loading && books.length === 0 ? <EmptyState className="trash-empty" scene="trash" size={64} hint={t('回收站是空的。')} /> : null}

      {books.length > 0 ? (
        <div className="trash-list">
          {books.map((item) => (
            <article key={item.id} className="trash-row">
              <div className="trash-row-main">
                <div className="trash-row-head">
                  <strong>{item.title}</strong>
                  <span className="kind-badge">{item.format.toUpperCase()}</span>
                </div>
                <p className="trash-row-meta">
                  {item.author || t('未知作者')} · {item.chapterCount} {t('节')} · {item.noteCount} {t('条笔记')} · {t('删除于')} {shortDateTime(item.deletedAt)}
                </p>
              </div>
              <div className="trash-row-actions">
                <Button type="button" className="text-button" onClick={() => void restore(item)} disabled={Boolean(busy)}>
                  {busy === item.id ? t('处理中…') : t('恢复')}
                </Button>
                <Button type="button" className="text-button muted" onClick={() => void purge(item)} disabled={Boolean(busy)}>
                  {t('彻底删除')}
                </Button>
              </div>
            </article>
          ))}
        </div>
      ) : null}

      <div className="trash-foot">
        <span className="muted">{books.length > 0 ? `${books.length} ${t('本书')}` : ''}</span>
        <Button type="button" className="ghost-button small" onClick={() => void empty()} disabled={books.length === 0 || Boolean(busy)}>
          {busy === 'empty' ? t('清理中…') : t('清空回收站')}
        </Button>
      </div>
    </DialogShell>
  )
}
