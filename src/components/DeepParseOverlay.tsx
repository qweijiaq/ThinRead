import { useEffect, useRef, useState, type JSX } from 'react'

import type { DoclingProgressEvent } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'

interface DeepParseOverlayProps {
  open: boolean
  title: string
  startedAt: number
  progress: DoclingProgressEvent | null
  /** 取消是异步 IPC；返回 Promise 时组件才能在失败后回滚「正在取消…」。 */
  onCancel?(): void | Promise<void>
}

/** 主进程既没 reject 也没结束任务时的兜底时长：到了就把按钮恢复，避免阻塞式弹窗彻底卡死。 */
const CANCEL_WATCHDOG_MS = 15_000

function phaseLabel(progress: DoclingProgressEvent | null): string {
  if (!progress) return t('正在准备 Docling…')
  if (progress.phase === 'pages') {
    if (progress.total && progress.total > 0) {
      return `${t('正在分析版面')} ${progress.done ?? 0} / ${progress.total} ${t('页')}`
    }
    return t('正在分析版面')
  }
  switch (progress.phase) {
    case 'initialize':
      return t('正在加载版面模型…')
    case 'build':
      return t('正在识别段落、表格和图表…')
    case 'assemble':
      return t('正在组装章节…')
    case 'enrich':
      return t('正在处理图表和表格…')
    case 'done':
      return t('正在写入书籍…')
    default:
      return t('正在解析…')
  }
}

function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function DeepParseOverlay({ open, title, startedAt, progress, onCancel }: DeepParseOverlayProps): JSX.Element | null {
  const [now, setNow] = useState(Date.now())
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const watchdogRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) {
      setNow(Date.now())
      return
    }
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [open])

  /**
   * 取消态必须能复位：`startedAt` 变化说明换了一个新任务（连续对两本书发起深度解析，
   * 中间 `deepParse` 没被置 null 时 `open` 仍然是 true），上一轮的 `cancelling=true` 不能残留。
   */
  useEffect(() => {
    setCancelling(false)
    setCancelError(null)
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current)
      watchdogRef.current = null
    }
  }, [open, startedAt])

  useEffect(
    () => () => {
      if (watchdogRef.current !== null) window.clearTimeout(watchdogRef.current)
    },
    [],
  )

  async function requestCancel(): Promise<void> {
    if (cancelling || !onCancel) return
    setCancelling(true)
    setCancelError(null)
    if (watchdogRef.current !== null) window.clearTimeout(watchdogRef.current)
    watchdogRef.current = window.setTimeout(() => {
      watchdogRef.current = null
      // 任务可能还在跑，但按钮不能永远不可点：恢复后用户可以再点一次。
      setCancelling(false)
      setCancelError(t('取消没有在预期时间内生效，可以再试一次。'))
    }, CANCEL_WATCHDOG_MS)
    try {
      await onCancel()
    } catch (err) {
      // 之前 onCancel 的 reject 直接变成未捕获拒绝，按钮永远停在「正在取消…」，
      // 用户既不能重试也不能关闭这个阻塞式弹窗。
      setCancelling(false)
      setCancelError(`${t('取消解析失败')}：${messageOf(err)}`)
    } finally {
      if (watchdogRef.current !== null) {
        window.clearTimeout(watchdogRef.current)
        watchdogRef.current = null
      }
    }
  }

  if (!open) return null

  const percent =
    progress?.phase === 'pages' && progress.total && progress.total > 0
      ? Math.min(100, Math.round(((progress.done ?? 0) / progress.total) * 100))
      : null

  return (
    <div className="modal-backdrop deep-parse-backdrop">
      <div className="modal deep-parse-modal" role="dialog" aria-modal="true" aria-label={t('正在深度解析 PDF')}>
        <div className="deep-parse-head">
          <div>
            <h2>{t('正在深度解析 PDF')}</h2>
            <p className="modal-subtitle">{title}</p>
          </div>
          <span className="deep-parse-time">{elapsedLabel(now - startedAt)}</span>
        </div>
        <p className="deep-parse-phase">{phaseLabel(progress)}</p>
        <div className={`deep-parse-bar${percent === null ? ' is-indeterminate' : ''}`}>
          <span style={percent === null ? undefined : { width: `${percent}%` }} />
        </div>
        <p className="deep-parse-hint">
          {t('Docling 会重新分析版面、表格和图表。一本几百页的书通常需要 1–3 分钟，请不要关闭应用。')}
        </p>
        {onCancel ? (
          <div className="deep-parse-actions">
            {cancelError ? <span className="field-hint">{cancelError}</span> : null}
            <button type="button" className="ghost-button" disabled={cancelling} onClick={() => void requestCancel()}>
              {cancelling ? t('正在取消…') : t('取消解析')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
