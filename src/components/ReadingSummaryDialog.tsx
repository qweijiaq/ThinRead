import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState, type JSX } from 'react'

import type { SessionSummary } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Markdown } from './Markdown.js'

/**
 * 只认「本地主动取消」。原来的 `/abort|cancel/i.test(message)` 会把超时、配额、服务端取消
 * 这类真实故障一起静默丢掉：`summary` 为空、`error` 为空、`loading` 已结束，用户对着一片空白
 * 既不知道失败也不知道要重试（#134）。主进程用 AbortController 中止，抛出的就是 AbortError，
 * 经 IPC 转上来文案形如 `Error invoking remote method ...: AbortError: This operation was aborted`，
 * 按这两个明确形态判定，其余一律走错误分支。
 */
function isCancellation(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return true
  const message = err instanceof Error ? err.message : String(err)
  return /AbortError\b|operation was aborted/i.test(message)
}

/**
 * `bridge.cancelSessionSummary()` 在主进程里是无差别 `activeSummary?.abort()`（不带任何请求标识），
 * 「本实例卸载」并不等于「可以取消」：关掉马上重开、或另一个小结实例正在生成时，取消会顺带打断
 * 别人的任务。这里只在「本次请求仍在途」且「进程内已经没有其它存活实例」时才真的取消。
 * 彻底的做法是让取消接口带上 token（`shared/types.ts` / `electron/ipc.ts`，不在本线边界）。
 */
let liveSummaryDialogs = 0

/** 「已复制」徽标的停留时长（#61）。 */
const COPIED_FEEDBACK_MS = 1600

interface ReadingSummaryDialogProps {
  chapterId: string
  bookTitle: string
  chapterTitle: string
  minutes: number
  onSave(title: string, markdown: string): Promise<void>
  onClose(): void
}

export function ReadingSummaryDialog({
  chapterId,
  bookTitle,
  chapterTitle,
  minutes,
  onSave,
  onClose,
}: ReadingSummaryDialogProps): JSX.Element {
  const dialogRef = useDialogFocus<HTMLDivElement>(true, () => void requestClose(), 'button')
  const overlayClose = useOverlayClose(() => void requestClose())
  const [summary, setSummary] = useState<SessionSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)
  // 本次小节是否真的有请求在途：没有在途请求时不应该（也轮不到）调用全局取消。
  const pendingRef = useRef(false)
  const closingRef = useRef(false)
  // 记录已经为哪一组参数发起过生成：父组件换章节/改分钟数时要重新生成，
  // 不能用「只跑一次」的布尔守卫，否则界面既没有小结也没有错误。
  const loadedKeyRef = useRef<string | null>(null)
  const cancelTimerRef = useRef<number | null>(null)
  // 「已复制」反馈的复位定时器（#61）：原来 id 既没存也没清，组件卸载后照样 setState，
  // 连点两次复制时旧定时器还会提前把新的一次徽标重置掉。
  const copiedTimerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = null
    },
    [],
  )

  // 计数 effect 必须排在取消 effect 之前：卸载时它先跑，取消回调读到的是「已减一」的计数。
  useEffect(() => {
    liveSummaryDialogs++
    return () => {
      liveSummaryDialogs--
    }
  }, [])

  const load = useCallback(async () => {
    const token = ++requestRef.current
    setLoading(true)
    setError(null)
    setSaved(false)
    // 重新生成时必须先把上一份小结从界面上撤下来：`loading` 期间旧内容还挂在正文区，
    // 新一次生成失败时用户很容易把旧小结当成新结果，直接点「存为笔记」存错（见 #62）。
    setSummary(null)
    pendingRef.current = true
    try {
      const next = await bridge.generateSessionSummary({ chapterId, minutes })
      if (token !== requestRef.current) return
      setSummary(next)
    } catch (err) {
      if (token !== requestRef.current) return
      // 重新生成会中止上一请求；旧请求的取消错误不应盖住新结果。
      if (isCancellation(err)) return
      setError(messageOf(err))
    } finally {
      if (token === requestRef.current) {
        pendingRef.current = false
        setLoading(false)
      }
    }
  }, [chapterId, minutes])

  useEffect(() => {
    if (cancelTimerRef.current !== null) {
      window.clearTimeout(cancelTimerRef.current)
      cancelTimerRef.current = null
    }
    const key = `${chapterId}:${minutes}`
    // StrictMode 会执行一次“卸载再挂载”：key 没变就不重复请求（上面的清除已撤销取消）。
    if (loadedKeyRef.current !== key) {
      loadedKeyRef.current = key
      void load()
    }
    return () => {
      // 0ms 计时器用来区分「StrictMode 卸载再挂载」与「真的关掉了」：重挂载会先清掉这个定时器。
      // 但时序判断本身不可靠，所以回调里再按语义复核：只有本实例确有在途请求、且进程内已无
      // 其它存活实例时才真的取消，避免把别人的生成任务一起 abort（#135）。
      cancelTimerRef.current = window.setTimeout(() => {
        cancelTimerRef.current = null
        if (liveSummaryDialogs > 0) return
        if (!pendingRef.current) return
        void bridge.cancelSessionSummary()
      }, 0)
    }
  }, [chapterId, minutes, load])

  /**
   * 关闭统一入口：已经生成但还没存成笔记的小结是用户可见的成果（还花了模型额度），
   * 直接关掉就整体丢失。这里按未保存状态二次确认，遮罩/Esc/×/「关闭」四处共用，
   * 遮罩也从 `onMouseDown` 改成 `onClick`（误触按下、从遮罩起手拖拽都不再关窗）（#136）。
   */
  async function requestClose(): Promise<void> {
    if (closingRef.current || saving) return
    if (!summary || saved) {
      onClose()
      return
    }
    closingRef.current = true
    try {
      const confirmed = await confirmDialog({
        title: t('关闭阅读小结？'),
        message: t('这份小结还没存成笔记，关闭后需要重新生成。'),
        confirmLabel: t('关闭'),
        cancelLabel: t('继续编辑'),
        danger: true,
      })
      if (confirmed) onClose()
    } finally {
      closingRef.current = false
    }
  }

  async function save(): Promise<void> {
    if (!summary || saving || saved) return
    setSaving(true)
    setError(null)
    try {
      await onSave(summary.title, summary.markdown)
      setSaved(true)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  async function copy(): Promise<void> {
    if (!summary) return
    try {
      await bridge.copyText(summary.markdown)
      setCopied(true)
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null
        setCopied(false)
      }, COPIED_FEEDBACK_MS)
    } catch (err) {
      setError(messageOf(err))
    }
  }

  return (
    // 统一走 `useOverlayClose`：只认主按钮、按下与松开都在遮罩自身上的点击，关闭走 `requestClose()`
    // （未保存的小结要二次确认，#136）。
    <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="modal reading-summary-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('阅读小结')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('阅读小结')}</h2>
            <p className="modal-subtitle">
              {bookTitle} · {chapterTitle} · {t('约')} {minutes} {t('分钟')}
            </p>
          </div>
          <Button
            type="button"
            className="icon-button"
            onClick={() => void requestClose()}
            disabled={saving}
            aria-label={t('关闭')}
          >
            <CloseIcon />
          </Button>
        </div>

        <p className="reading-summary-hint">
          {t('把这次阅读里读到的、没想通的、下一步要做的留下。')}
        </p>

        {loading ? <p className="lab-empty">{t('正在整理这次阅读…')}</p> : null}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {summary ? (
          <div className="reading-summary-body">
            <Markdown text={summary.markdown} />
          </div>
        ) : null}

        <div className="modal-footer">
          <span className="modal-meta">{t('小结会保存为当前章节的一条笔记，不会修改正文。')}</span>
          <div className="modal-footer-actions">
            <Button type="button" className="text-button" onClick={() => void copy()} disabled={!summary}>
              {copied ? t('已复制') : t('复制全文')}
            </Button>
            <Button type="button" className="ghost-button" onClick={() => void load()} disabled={loading}>
              {loading ? t('正在生成…') : t('重新生成')}
            </Button>
            <Button type="button" className="ghost-button" onClick={() => void requestClose()} disabled={saving}>
              {t('关闭')}
            </Button>
            <Button
              type="button"
              className="primary-button"
              onClick={() => void save()}
              disabled={!summary || saving || saved}
            >
              {saved ? t('已保存') : saving ? t('保存中…') : t('存为笔记')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
