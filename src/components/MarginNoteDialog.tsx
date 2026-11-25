import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import { useDialogFocus } from '../lib/useDialogFocus.js'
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

export function MarginNoteDialog({ chapter, quote, onSave, onClose }: MarginNoteDialogProps): JSX.Element {
  const [result, setResult] = useState<LabReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose, 'button')
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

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
    // 换引用/换章节时把结果态一起复位：只清 loading/error 会让上一段引用的批注继续渲染，
    // 「存为笔记」就会把旧引用的批注存到新引用名下；已保存/已复制的标记残留还会让新批注存不下来。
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
        if (!cancelled) setError(messageOf(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [chapter.id, quote])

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
    <div className="modal-backdrop" onMouseDown={onClose}>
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
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            ×
          </button>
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
            <button
              type="button"
              className="text-button"
              onClick={() => void copyText()}
              disabled={!result}
            >
              {copied ? t('已复制') : t('复制全文')}
            </button>
            <button type="button" className="ghost-button" onClick={onClose}>
              {t('关闭')}
            </button>
            <button type="button" className="primary-button" onClick={() => void save()} disabled={!result || saving || saved}>
              {saved ? t('已保存') : saving ? t('保存中…') : t('存为笔记')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
