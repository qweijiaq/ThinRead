import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type { CitationMeta, CitationStyle } from '../../shared/types.js'
import { citationExtension, citationFilename, formatCitation } from '../lib/citation.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'
import { Select } from './Select.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'

interface CitationDialogProps {
  open: boolean
  title: string
  author: string
  onClose(): void
}

const STYLE_OPTIONS: Array<{ value: CitationStyle; label: string }> = [
  { value: 'apa', label: 'APA' },
  { value: 'bibtex', label: 'BibTeX' },
  { value: 'ris', label: 'RIS' },
]

export function CitationDialog({ open, title, author, onClose }: CitationDialogProps): JSX.Element | null {
  const [style, setStyle] = useState<CitationStyle>('apa')
  const [meta, setMeta] = useState<CitationMeta>({
    title,
    author,
    year: '',
    publisher: '',
    url: '',
    doi: '',
  })
  const [status, setStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** 只在 open 由 false→true 的那一刻重置，见下面 effect 的说明。 */
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setStyle('apa')
    setMeta({ title, author, year: '', publisher: '', url: '', doi: '' })
    setStatus(null)
    setBusy(false)
    // 依赖里的 title/author 只是为了在「刚打开」这一帧拿到最新 props。
    // 之前每次 props 变化都会整体重置：书籍元数据异步补全、切章、换选区都会把
    // 用户已经填好的年份/出版社/DOI 清空，而用户多半正在补齐 DOI 准备导出。
  }, [author, open, title])

  const preview = useMemo(() => formatCitation(style, meta), [meta, style])
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose, 'input')

  if (!open) return null

  function patch(key: keyof CitationMeta, value: string): void {
    setMeta((current) => ({ ...current, [key]: value }))
    setStatus(null)
  }

  async function copy(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await bridge.copyText(preview)
      setStatus(t('已复制引用'))
    } catch (error) {
      // IPC 抛上来的原始文案常带绝对路径、`EPERM`/`ENOENT` 这类英文错误码：既帮不上用户、
      // 又把本地文件系统结构亮在界面上。原始错误只进日志，界面给一句本地化整句。
      console.error('[citation] 复制引用失败', messageOf(error))
      setStatus(t('复制失败，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  async function exportFile(): Promise<void> {
    // 系统保存面板是模态但非阻塞渲染进程的：连点会串行弹出多个面板、重复覆盖同一个文件。
    if (busy) return
    setBusy(true)
    try {
      const result = await bridge.saveTextFile(
        citationFilename(style, meta),
        preview,
        citationExtension(style),
      )
      // 用户取消时主进程返回 { saved: false, path: null }：必须清掉上一次的提示，
      // 否则界面上残留「已复制引用 / 已导出到 …」，会被当成这次也成功了。
      setStatus(result.saved ? `${t('已导出到')} ${result.path ?? ''}` : t('已取消导出'))
    } catch (error) {
      // 保存失败的错误同样来自主进程（含真实路径），只进日志。
      console.error('[citation] 导出引用失败', messageOf(error))
      setStatus(t('导出失败，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        className="modal citation-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('导出引用')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('导出引用')}</h2>
            <p className="modal-subtitle">
              {t('补齐年份、出版社或 DOI 后，可复制 APA、BibTeX 或 RIS。')}
            </p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            ×
          </button>
        </div>

        <div className="citation-fields">
          <label>
            <span>{t('标题')}</span>
            <input value={meta.title} onChange={(event) => patch('title', event.target.value)} />
          </label>
          <label>
            <span>{t('作者')}</span>
            <input value={meta.author} onChange={(event) => patch('author', event.target.value)} />
          </label>
          <label>
            <span>{t('年份')}</span>
            <input
              value={meta.year}
              // 年份会被原样写进 BibTeX 的 `PY  - ` 与 RIS 的 `PY`：只设 `inputMode` 仍能输入任意
              // 字符串（甚至粘贴 1 万个字符），导出文件就不合法、`}` 和换行还会破坏 BibTeX 结构。
              // 这里只保留数字并限制长度，粘贴非法内容也不会落进去。
              onChange={(event) => patch('year', event.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="2024"
              inputMode="numeric"
              maxLength={4}
            />
          </label>
          <label>
            <span>{t('出版社 / 来源')}</span>
            <input
              value={meta.publisher}
              onChange={(event) => patch('publisher', event.target.value)}
              placeholder={t('可留空')}
            />
          </label>
          <label>
            <span>URL</span>
            <input value={meta.url} onChange={(event) => patch('url', event.target.value)} placeholder="https://…" />
          </label>
          <label>
            <span>DOI</span>
            <input value={meta.doi} onChange={(event) => patch('doi', event.target.value)} placeholder="10.…" />
          </label>
          <label className="citation-style">
            <span>{t('格式')}</span>
            <Select
              value={style}
              onChange={(value) => {
                setStyle(value as CitationStyle)
                setStatus(null)
              }}
              ariaLabel={t('引用格式')}
              options={STYLE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
            />
          </label>
        </div>

        <pre className="citation-preview">{preview}</pre>

        <div className="modal-footer">
          {/* 复制/导出的结果是异步写入的：没有 aria-live 时，读屏用户点完按钮得不到任何反馈。 */}
          <span className="citation-status" role="status" aria-live="polite">
            {status ?? t('信息只保存在本次导出里，不会写回书籍。')}
          </span>
          <div className="modal-footer-actions">
            <button type="button" className="ghost-button small" onClick={() => void copy()} disabled={busy}>
              {t('复制引用')}
            </button>
            <button type="button" className="primary-button small" onClick={() => void exportFile()} disabled={busy}>
              {busy ? t('处理中…') : t('导出文件')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
