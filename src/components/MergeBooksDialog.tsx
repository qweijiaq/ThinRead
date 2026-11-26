import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { t, useLocale } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'

import type { BookSummary } from '../../shared/types.js'
import { Checkbox } from './Checkbox.js'

/**
 * 超过这个秒数就认为合并「跑得比预期久」：`bridge.mergeBooks` 在主进程里要先 autoBackup、
 * 拼全书文本再写盘，大书几十秒是正常量级，但它没有任何超时/取消机制，所以到了这个点必须
 * 给用户一条退路（先关掉对话框、后台继续），否则只能重启窗口，而且无法确认合并是否完成。
 */
const MERGE_SLOW_SECONDS = 30

interface MergeBooksDialogProps {
  open: boolean
  books: BookSummary[]
  onClose(): void
  onMerged(book: BookSummary): void
}

export function MergeBooksDialog({ open, books, onClose, onMerged }: MergeBooksDialogProps): JSX.Element | null {
  useLocale()
  // 用数组而不是 Set 记录勾选：界面文案承诺「并入第一本选中的书」，目标书必须按**勾选顺序**决定，
  // 而不是书架列表的顺序（否则用户想保留的书可能反被移走章节、从书架删除并 rm 掉目录）。
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [title, setTitle] = useState('')
  const [author, setAuthor] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [elapsed, setElapsed] = useState(0)
  /**
   * 二次确认（#220）。合并是不可逆的破坏性操作：其余书的章节/笔记被搬走、书架条目删除、
   * 磁盘目录还会被递归 `fs.rm`，而原来点一下「合并书籍」就立刻执行。这里改成两步：
   * 第一次点击把按钮改为「确认合并 N 本书并移除其余 N-1 本」，再点一次才真的开始。
   * 勾选变化时复位，避免上一次的「已确认」状态被复用到另一组书上。
   */
  const [armed, setArmed] = useState(false)
  const mergeLockRef = useRef(false)
  const startedAtRef = useRef<number | null>(null)
  const aliveRef = useRef(true)

  useEffect(
    () => () => {
      aliveRef.current = false
    },
    [],
  )

  useEffect(() => {
    if (!open) return
    // 刻意**不**复位 `busy`：那是「主进程确实还有一次合并在跑」的事实，关掉再打开不能让人
    // 以为可以再发一次（同一本书会被合并两遍）。它由 merge() 的 finally 收尾。
    setSelectedIds([])
    setTitle('')
    setAuthor('')
    setError(null)
    setArmed(false)
  }, [open])

  const selected = useMemo(() => new Set(selectedIds), [selectedIds])
  const chosen = useMemo(
    () => selectedIds.flatMap((id) => books.filter((book) => book.id === id)),
    [books, selectedIds],
  )
  const targetId = chosen[0]?.id ?? null

  /** busy 期间每秒刷新已等待时长（用起始时间戳算，不受渲染耗时影响）。 */
  useEffect(() => {
    if (!busy) {
      setElapsed(0)
      return
    }
    const started = startedAtRef.current ?? Date.now()
    setElapsed(Math.floor((Date.now() - started) / 1000))
    const timer = window.setInterval(() => {
      if (aliveRef.current) setElapsed(Math.floor((Date.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  const longRunning = busy && elapsed >= MERGE_SLOW_SECONDS
  // 平时合并中不给关（避免「以为取消了、其实还在跑」），但跑超时后必须放行：
  // 结果由 onMerged 异步回传，父组件照样会刷新书架。
  const canClose = !busy || longRunning

  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => { if (canClose) onClose() }, 'input')
  if (!open) return null

  async function merge(): Promise<void> {
    if (chosen.length < 2 || busy || mergeLockRef.current) return
    // 同步锁：`setBusy(true)` 要等下一次渲染才生效，同帧连点两次会发出两次合并。
    mergeLockRef.current = true
    startedAtRef.current = Date.now()
    setBusy(true)
    setError(null)
    try {
      const merged = await bridge.mergeBooks(
        chosen.map((book) => book.id),
        title.trim() || chosen[0]!.title,
        author.trim() || chosen[0]!.author,
      )
      if (aliveRef.current) onMerged(merged)
    } catch (err) {
      if (aliveRef.current) setError(`${t('合并失败：')}${messageOf(err)}`)
    } finally {
      mergeLockRef.current = false
      startedAtRef.current = null
      if (aliveRef.current) setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={() => canClose && onClose()}>
      <div
        ref={dialogRef}
        className="merge-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('合并书籍')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="import-head">
          <div>
            <h2>{t('合并书籍')}</h2>
            <p>{t('把多本书的章节和笔记按顺序并入第一本选中的书。')}</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} disabled={!canClose} aria-label={t('关闭')}>
            ×
          </button>
        </div>

        <div className="merge-list">
          {books.map((book) => (
            <div key={book.id} className={`merge-row${selected.has(book.id) ? ' is-selected' : ''}`}>
              <Checkbox
                checked={selected.has(book.id)}
                onChange={(checked) => {
                  // 换了这组书，上一次的「确认合并」不再适用，必须重新确认。
                  setArmed(false)
                  setSelectedIds((current) =>
                    checked
                      ? // 追加到末尾：勾选顺序即合并顺序，第一本被勾选的就是目标书。
                        current.includes(book.id) ? current : [...current, book.id]
                      : current.filter((id) => id !== book.id),
                  )
                }}
                ariaLabel={`${t('选择')}《${book.title}》`}
              />
              <div className="merge-row-main">
                <strong>{book.title}</strong>
                <span>{book.author || t('未知作者')} · {book.chapterCount} {t('节')} · {(book.totalChars / 10000).toFixed(1)} {t('万字')}</span>
              </div>
              {book.id === targetId ? (
                <span
                  // 明确标出「并入目标」：合并会把其它书的章节/笔记搬进来、并从书架删除，
                  // 用户必须能一眼看出哪本会被保留（`src/styles/` 不在本线改动边界，故用内联样式）。
                  style={{
                    marginLeft: 'auto',
                    padding: '2px 6px',
                    border: '1px solid var(--line)',
                    borderRadius: 999,
                    background: 'var(--white)',
                    color: 'var(--accent)',
                    fontSize: 10,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {t('并入目标')}
                </span>
              ) : null}
            </div>
          ))}
        </div>

        <div className="merge-fields">
          <label className="import-field">
            {t('合并后的书名')}
            {/* 用 `||` 而不是 `??`：导入数据缺标题时 `chosen[0].title` 是空串（不是 undefined），
                `??` 会把它当有效值，placeholder 变空、说明文案永远不显示，用户不知道实际会用什么
                标题合并。下一个字段（作者）本来就是 `||`，两处口径现在一致。 */}
            <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={chosen[0]?.title || t('默认使用第一本书的书名')} />
          </label>
          <label className="import-field">
            {t('作者')}
            <input value={author} onChange={(event) => setAuthor(event.target.value)} placeholder={chosen[0]?.author || t('可选')} />
          </label>
        </div>
        <p className="import-hint">{t('合并会移动章节和笔记，其他选中的书会从书架移除；原文件不再单独保留。')}</p>
        {longRunning ? (
          <p className="import-hint" role="status">
            {t('合并仍在进行；大书可能要几十秒，完成后结果会自动刷新。')} {t('已等待')} {elapsed} {t('秒')}
          </p>
        ) : null}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <div className="merge-actions">
          <span className="muted">{t('已选')} {chosen.length} {t('本')}</span>
          {longRunning ? (
            <button type="button" className="ghost-button" onClick={onClose}>
              {t('先关闭，合并会在后台继续')}
            </button>
          ) : null}
          <button
            type="button"
            className={`primary-button${armed ? ' is-danger' : ''}`}
            onClick={() => {
              // 两步确认：第一次点击只「上膛」，不执行合并（会递归删磁盘目录，不可撤销）。
              if (!armed) {
                setArmed(true)
                return
              }
              void merge()
            }}
            disabled={busy || chosen.length < 2}
          >
            {busy ? t('正在合并…') : armed ? t('确认合并，源书的目录会被删除') : t('合并书籍')}
          </button>
        </div>
      </div>
    </div>
  )
}
