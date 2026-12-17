import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { messageOf } from '../lib/errors.js'
import type { ChapterContent, LabReport } from '../../shared/types.js'
import { Markdown } from './Markdown.js'

/** 「已复制」提示的停留时长；与 CodeReviewDialog / LabReport 同一口径。 */
const COPIED_MS = 1600

interface MarginNoteDialogProps {
  chapter: ChapterContent
  quote: string
  onSave(markdown: string): Promise<void>
  onClose(): void
}

/** 渲染边注笔记对话框组件。 */
export function MarginNoteDialog({ chapter, quote, onSave, onClose }: MarginNoteDialogProps): JSX.Element {
  const [result, setResult] = useState<LabReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose, 'button')
  const overlayClose = useOverlayClose(onClose)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  /** 用户主动点了「取消」：用来把随后的 rejection 展示成中性提示，而不是一条红色错误。 */
  const cancelRequestedRef = useRef(false)

  /** 卸载/换引用时清掉「已复制」计时器，避免对已卸载组件（或已换掉的引用）写状态。 */
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    },
    [],
  )

  useEffect(() => {
    let cancelled = false
    /** 请求是否已经自己结束（成功/失败）。只有还在飞行中的才值得 cancelLab。 */
    let settled = false
    // 换引用/换章节时把结果态一起复位：只清 loading/error 会让上一段引用的批注继续渲染，
    // 「存为笔记」就会把旧引用的批注存到新引用名下；已保存/已复制的标记残留还会让新批注存不下来。
    cancelRequestedRef.current = false
    setLoading(true)
    setError(null)
    setResult(null)
    setSaved(false)
    setCopied(false)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
    void bridge
      .marginNote(chapter.id, quote)
      .then((value) => {
        if (!cancelled) setResult(value)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        // 自己点的「取消」不是失败，别用 role="alert" 甩一条红色原文。
        setError(cancelRequestedRef.current ? t('已取消批注生成。') : messageOf(err))
      })
      .finally(() => {
        settled = true
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      // 关掉弹窗/换引用时主进程侧的请求仍在跑：不 abort 会继续烧 token，而且它会一直占着
      // `activeLab` 这个全局唯一的槽位——用户随后在工作台发起任务时会被顶掉，看到来源不明的
      // 「已取消」。只在请求确实还在飞行时取消，已完成的那次不能去碰别人的任务。
      if (!settled) {
        void bridge.cancelLab().catch(() => undefined)
      }
    }
  }, [chapter.id, quote])

  /** 保存当前数据。 */
  async function save(): Promise<void> {
    if (!result) return
    setSaving(true)
    setError(null)
    try {
      await onSave(result.markdown)
      setSaved(true)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  /** 复制文本。 */
  async function copyText(): Promise<void> {
    if (!result) return
    setError(null)
    try {
      await bridge.copyText(result.markdown)
      setCopied(true)
      // 连续点击先清再排，不会被上一个计时器提前复位。
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopied(false)
      }, COPIED_MS)
    } catch (err) {
      setCopied(false)
      setError(t('复制失败：') + messageOf(err))
    }
  }

  return (
    <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="modal margin-note-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('AI 批注')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('AI 批注')}</h2>
            <p className="modal-subtitle">{chapter.title}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>
        <blockquote className="margin-note-quote">“{quote}”</blockquote>
        {loading ? <p className="lab-empty">{t('正在读上下文…')}</p> : null}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {result ? (
          <div className="margin-note-result">
            <Markdown text={result.markdown} />
          </div>
        ) : null}
        <div className="modal-footer">
          <span className="modal-meta">{t('批注会保存为一条带原文引用的笔记')}</span>
          <div className="modal-footer-actions">
            {loading ? (
              <Button
                type="button"
                className="text-button"
                onClick={() => {
                  // 先置标记再取消：取消后主进程的 reject 会走到 catch，
                  // 那里按这个标记把「取消」与「失败」区分开（不弹红色错误）。
                  cancelRequestedRef.current = true
                  setLoading(false)
                  void bridge.cancelLab().catch((err: unknown) => {
                    setError(messageOf(err))
                  })
                }}
              >
                {t('取消生成')}
              </Button>
            ) : null}
            <Button
              type="button"
              className="text-button"
              onClick={() => void copyText()}
              disabled={!result}
            >
              {copied ? t('已复制') : t('复制全文')}
            </Button>
            <Button type="button" className="ghost-button" onClick={onClose}>
              {t('关闭')}
            </Button>
            <Button type="button" className="primary-button" onClick={() => void save()} disabled={!result || saving || saved}>
              {saved ? t('已保存') : saving ? t('保存中…') : t('存为笔记')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
