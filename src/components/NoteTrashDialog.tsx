import { bridge } from '../lib/bridge.js'
import { useEffect, useState, type JSX } from 'react'

import type { TrashedNote } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { shortDateTime } from './locale-date.js'
import { SkeletonRows } from './Skeleton.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { confirmDialog } from './ConfirmDialog.js'

interface NoteTrashDialogProps {
  open: boolean
  onClose(): void
  onChanged(): void
}

/** 只存中文原文：模块级 `t()` 会把译文固化在 import 时刻，渲染处 `t(KIND_LABEL[...])` 翻一次即可。 */
const KIND_LABEL: Record<TrashedNote['kind'], string> = {
  condensed: '读薄稿',
  summary: '摘要',
  claim: '论点',
  point: '知识点',
  question: '问题',
  thought: '想法',
  highlight: '划线',
}

export function NoteTrashDialog({ open, onClose, onChanged }: NoteTrashDialogProps): JSX.Element | null {
  useLocale()
  const [notes, setNotes] = useState<TrashedNote[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  /** 加载失败后的重试计数：变一次就重跑下面的拉取 effect。 */
  const [reloadKey, setReloadKey] = useState(0)
  // 恢复/彻底删除进行中不允许 Esc 关掉（`useDialogFocus` 每次渲染刷新 closeRef，读到的是最新 busy）。
  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => { if (!busy) onClose() }, 'button')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    // 拉取前先清空：第二次打开时组件只是 `return null`、state 不会销毁，
    // 旧列表会和骨架屏一起渲染，行上的恢复/彻底删除按钮也都能点（#101）。
    setNotes([])
    void bridge
      .listTrashedNotes()
      .then((items) => {
        if (!cancelled) setNotes(items)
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
  }, [open, reloadKey])

  if (!open) return null

  async function restore(item: TrashedNote): Promise<void> {
    if (busy) return
    setBusy(item.id)
    setError(null)
    try {
      const note = await bridge.restoreNote(item.id)
      if (!note) throw new Error(t('原书或章节已经不存在，无法恢复这条笔记。'))
      setNotes((current) => current.filter((entry) => entry.id !== item.id))
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function purge(item: TrashedNote): Promise<void> {
    if (busy) return
    // 先占住 busy 再等确认：`ConfirmHost` 只用单一 `pending` 存请求，确认框开着的时候
    // 行按钮/关闭按钮/遮罩都还是可交互的，此时若有第二个 `confirmDialog()` 进来，
    // 前一个 Promise 就被顶掉且永不 settle —— 这里的 `await` 会永久挂起，
    // `busy` 也不会再被释放（整个回收站锁死）。确认被取消时由 finally 放开。
    setBusy(item.id)
    try {
      const confirmed = await confirmDialog({
        title: t('彻底删除'),
        message: `${t('彻底删除')}「${item.title}」${t('？删除后无法恢复。')}`,
        confirmLabel: t('彻底删除'),
        danger: true,
      })
      if (!confirmed) return
      setError(null)
      await bridge.purgeTrashedNote(item.id)
      setNotes((current) => current.filter((entry) => entry.id !== item.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function empty(): Promise<void> {
    if (busy || notes.length === 0) return
    setBusy('empty')
    try {
      const confirmed = await confirmDialog({
        title: t('清空回收站'),
        message: `${t('彻底删除')} ${notes.length} ${t('条笔记？删除后无法恢复。')}`,
        confirmLabel: t('清空'),
        danger: true,
      })
      if (!confirmed) return
      setError(null)
      await bridge.emptyNoteTrash()
      setNotes([])
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={() => !busy && onClose()}>
      <div
        ref={dialogRef}
        className="modal trash-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('最近删除的笔记')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('最近删除')}</h2>
            <p className="trash-hint">{t('删除的笔记保留 30 天，之后会自动清理。')}</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} disabled={Boolean(busy)} aria-label={t('关闭')}>
            ×
          </button>
        </div>

        {error ? (
          <div className="inline-error" role="alert">
            {error}{' '}
            <button type="button" className="text-button" onClick={() => setReloadKey((value) => value + 1)}>
              {t('重试')}
            </button>
          </div>
        ) : null}
        {loading ? (
          <div className="trash-loading" role="status" aria-busy="true">
            <span className="sr-only">{t('正在加载…')}</span>
            <SkeletonRows rows={3} />
          </div>
        ) : null}
        {/* 空态必须同时排除 error：拉取失败时 `notes` 也是空数组，两个提示同屏会让人
            以为回收站真的被清空了（数据可能还在）。失败时只留错误 + 重试。 */}
        {!loading && !error && notes.length === 0 ? <p className="trash-empty">{t('回收站是空的。')}</p> : null}

        {/* loading 期间只留骨架屏：即便有残留数据也不渲染旧行。 */}
        {!loading && notes.length > 0 ? (
          <div className="trash-list">
            {notes.map((item) => (
              <article key={item.id} className="trash-row">
                <div className="trash-row-main">
                  <div className="trash-row-head">
                    <span className="kind-badge">{t(KIND_LABEL[item.kind])}</span>
                    <strong>{item.title}</strong>
                  </div>
                  <p className="trash-row-meta">
                    {item.bookTitle}
                    {item.chapterTitle ? ` · ${item.chapterTitle}` : ''} · {t('删除于')} {shortDateTime(item.deletedAt)}
                  </p>
                  {item.preview ? <p className="trash-row-preview">{item.preview}</p> : null}
                </div>
                <div className="trash-row-actions">
                  <button type="button" className="text-button" onClick={() => void restore(item)} disabled={Boolean(busy)}>
                    {busy === item.id ? t('处理中…') : t('恢复')}
                  </button>
                  <button type="button" className="text-button muted" onClick={() => void purge(item)} disabled={Boolean(busy)}>
                    {t('彻底删除')}
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : null}

        <div className="trash-foot">
          <span className="muted">{!loading && notes.length > 0 ? `${notes.length} ${t('条笔记')}` : ''}</span>
          <button
            type="button"
            className="ghost-button small"
            onClick={() => void empty()}
            disabled={loading || notes.length === 0 || Boolean(busy)}
          >
            {busy === 'empty' ? t('清理中…') : t('清空回收站')}
          </button>
        </div>
      </div>
    </div>
  )
}
