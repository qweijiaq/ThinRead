import { Button } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import type { TrashedChapter } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { EmptyState } from './EmptyState.js'
import { DialogShell } from './DialogShell.js'
import { shortDateTime } from './locale-date.js'

interface ChapterTrashDialogProps {
  open: boolean
  onClose(): void
  onChanged(): void
}

/** 渲染章节回收站对话框组件。 */
export function ChapterTrashDialog({ open, onClose, onChanged }: ChapterTrashDialogProps): JSX.Element | null {
  // t() 与日期格式都不订阅语言变化：不调 useLocale() 的话，对话框开着切语言不会重渲染。
  useLocale()
  const [chapters, setChapters] = useState<TrashedChapter[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  /**
   * 同步互斥锁。`busy` 是 state：`await confirmDialog()` 期间还停在 null，
   * 同一帧里点两行（或连点两次）都会通过检查；而 finally 里无条件清锁，
   * 先完成的那个会把进行中的第二个操作提前解锁，可能重复删除。
   */
  const busyRef = useRef<string | null>(null)
  // 恢复/删除/清空进行中不许关掉（DialogShell 把守卫统一到 Esc、遮罩、× 三处）。
  function requestClose(): void {
    if (!busy) onClose()
  }

  /** 防止重复提交的互斥锁，成功占用返回 true。 */
  function lock(id: string): boolean {
    if (busyRef.current) return false
    busyRef.current = id
    setBusy(id)
    return true
  }

  /** 只有锁还属于本次操作时才释放，别把后来者的锁清掉。 */
  function unlock(id: string): void {
    if (busyRef.current !== id) return
    busyRef.current = null
    setBusy((current) => (current === id ? null : current))
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void bridge
      .listTrashedChapters()
      .then((items) => {
        if (!cancelled) setChapters(items)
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

  /** 还原已删除的章节。 */
  async function restore(item: TrashedChapter): Promise<void> {
    if (!lock(item.id)) return
    setError(null)
    try {
      const chapter = await bridge.restoreTrashedChapter(item.id)
      if (!chapter) throw new Error(t('原书已经不存在，无法恢复这个章节。'))
      setChapters((current) => current.filter((entry) => entry.id !== item.id))
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      unlock(item.id)
    }
  }

  /** 彻底删除选中的已删除章节。 */
  async function purge(item: TrashedChapter): Promise<void> {
    // 确认框出现前就上锁：否则等待确认期间其它行仍然可点，能并发发起第二个操作。
    if (!lock(item.id)) return
    try {
      const confirmed = await confirmDialog({
        title: t('彻底删除章节'),
        message: `${t('彻底删除')}「${item.title}」${t('及其')} ${item.noteCount} ${t('条笔记？删除后无法恢复。')}`,
        confirmLabel: t('彻底删除'),
        danger: true,
      })
      if (!confirmed) return
      setError(null)
      await bridge.purgeTrashedChapter(item.id)
      setChapters((current) => current.filter((entry) => entry.id !== item.id))
      // 主进程会级联清掉这一章的笔记/书签/标记；不通知父组件的话，
      // 书架卡片和章节列表里的计数会一直停在删除前的数字。
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      unlock(item.id)
    }
  }

  /** 清空回收站中的全部章节。 */
  async function empty(): Promise<void> {
    if (chapters.length === 0) return
    const snapshot = chapters.map((item) => item.id).sort().join(',')
    if (!lock('empty')) return
    try {
      const confirmed = await confirmDialog({
        title: t('清空章节回收站'),
        message: `${t('彻底删除')} ${chapters.length} ${t('个章节及其笔记？删除后无法恢复。')}`,
        confirmLabel: t('清空'),
        danger: true,
      })
      if (!confirmed) return
      setError(null)
      // 确认框停留期间列表可能已经变化（别处恢复了/删了），先核对快照再整表清空。
      const latest = await bridge.listTrashedChapters()
      if (latest.map((item) => item.id).sort().join(',') !== snapshot) {
        setChapters(latest)
        setError(t('回收站内容刚刚发生了变化，已刷新列表，请重新确认后再清空。'))
        return
      }
      await bridge.emptyChapterTrash()
      setChapters([])
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      unlock('empty')
    }
  }

  return (
    <DialogShell
      open={open}
      onClose={requestClose}
      ariaLabel={t('最近删除的章节')}
      title={t('章节回收站')}
      subtitle={t('删除的章节、笔记、书签和标记会保留 30 天。')}
      subtitleClassName="trash-hint"
      modalClassName="modal trash-modal"
      error={error}
      skeleton={loading ? <p className="trash-empty">{t('正在加载…')}</p> : null}
      closeDisabled={Boolean(busy)}
      initialFocusSelector="button"
    >
      {!loading && chapters.length === 0 ? <EmptyState className="trash-empty" hint={t('回收站是空的。')} /> : null}

      {/* 列表只在加载完成后渲染：重新打开对话框时 `chapters` 里还是上一轮的数据，
          不过滤的话「正在加载…」/错误提示会和过期章节行同屏，点这些行会对已被别处
          恢复或彻底删除的 id 发起 IPC 调用。 */}
      {!loading && chapters.length > 0 ? (
        <div className="trash-list">
          {chapters.map((item) => (
            <article key={item.id} className="trash-row">
              <div className="trash-row-main">
                <div className="trash-row-head">
                  <strong>{item.title}</strong>
                </div>
                <p className="trash-row-meta">
                  {item.bookTitle} · {item.noteCount} {t('条笔记')} · {t('删除于')} {shortDateTime(item.deletedAt)}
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
        {/* 底部计数与「清空」同样不能读上一轮的 `chapters`：加载期间显示过期数量会让用户按错。 */}
        <span className="muted">{!loading && chapters.length > 0 ? `${chapters.length} ${t('个章节')}` : ''}</span>
        <Button
          type="button"
          className="ghost-button small"
          onClick={() => void empty()}
          disabled={loading || chapters.length === 0 || Boolean(busy)}
        >
          {busy === 'empty' ? t('清理中…') : t('清空回收站')}
        </Button>
      </div>
    </DialogShell>
  )
}
