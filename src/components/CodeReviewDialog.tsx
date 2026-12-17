import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { Markdown } from './Markdown.js'

interface CodeReviewDialogProps {
  open: boolean
  loading: boolean
  code: string
  language: string
  review: string
  error: string | null
  model: string
  onClose(): void
}

/** 渲染代码评审对话框组件。 */
export function CodeReviewDialog({
  open,
  loading,
  code,
  language,
  review,
  error,
  model,
  onClose,
}: CodeReviewDialogProps): JSX.Element | null {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const resetTimer = useRef<number | null>(null)
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose, 'button')
  const overlayClose = useOverlayClose(onClose)

  // 计时器句柄必须自己收：关闭/卸载后再触发 setCopied 是对已卸载组件的写入，
  // 连续点复制时多个计时器还会互相提前复位。重新打开时也要清掉上一轮的「已复制」。
  useEffect(() => {
    setCopied(false)
    setCopyError(null)
    return () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current)
        resetTimer.current = null
      }
    }
  }, [open])

  if (!open) return null

  /** 复制评审。 */
  async function copyReview(): Promise<void> {
    if (!review) return
    try {
      await bridge.copyText(review)
      setCopyError(null)
      setCopied(true)
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current)
      resetTimer.current = window.setTimeout(() => {
        resetTimer.current = null
        setCopied(false)
      }, 1600)
    } catch (err) {
      // bridge.copyText 走 IPC：主进程剪贴板写失败时会 reject，之前是未捕获拒绝，
      // 界面既不显示「已复制」也不报错，等于点了没反应。
      setCopied(false)
      setCopyError(`${t('复制失败')}：${messageOf(err)}`)
    }
  }

  return (
    <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="modal code-review-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('代码检查')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('代码检查')}</h2>
            <p className="modal-subtitle">
              {language ? `${language.toUpperCase()} · ` : ''}
              {loading ? t('正在检查代码…') : model ? `${t('使用')} ${model}` : ''}
            </p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <details className="code-review-source">
          <summary>{t('查看这段代码')}</summary>
          <pre>
            <code>{code.slice(0, 12_000)}</code>
          </pre>
        </details>

        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {copyError ? <div className="inline-error" role="alert">{copyError}</div> : null}
        {loading ? (
          <div className="code-review-loading">
            <span className="code-review-spinner" aria-hidden="true" />
            <p>{t('正在检查语法、符号、拼写和缺漏字符，通常需要十几秒。')}</p>
          </div>
        ) : (
          <div className="code-review-body markdown">
            <Markdown text={review} />
          </div>
        )}

        <div className="modal-footer">
          <Button type="button" className="text-button" onClick={() => void copyReview()} disabled={!review || loading}>
            {copied ? t('已复制') : t('复制检查结果')}
          </Button>
          <div className="modal-footer-actions">
            <Button type="button" className="primary-button" onClick={onClose}>
              {t('关闭')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
