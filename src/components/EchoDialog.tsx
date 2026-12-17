import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import type { JSX } from 'react'
import { t, useLocale } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import type { RelatedNote } from '../../shared/types.js'
import { Markdown } from './Markdown.js'

interface EchoDialogProps {
  bookTitle: string
  chapterTitle: string
  excerpt: string
  echoes: RelatedNote[]
  onOpen(echo: RelatedNote): void
  onClose(): void
}

/** 卡片摘要的长度上限：截断与省略号必须用同一个口径，见 `echoSnippet`。 */
const ECHO_SNIPPET_LIMIT = 180

/**
 * 摘要按「归一化空白后的字符数」截断，并且按码位切：
 * 之前用原始 `content.length` 判断是否加省略号，含换行/缩进的导入卡片会出现「没截断却带 …」，
 * 而 `slice` 按 UTF-16 单元切会把 emoji 等代理对切成半个字符。
 */
function echoSnippet(content: string | null | undefined): { text: string; truncated: boolean } {
  const flat = (content ?? '').replace(/\s+/g, ' ').trim()
  const chars = Array.from(flat)
  if (chars.length <= ECHO_SNIPPET_LIMIT) return { text: flat, truncated: false }
  return { text: chars.slice(0, ECHO_SNIPPET_LIMIT).join(''), truncated: true }
}

/** 渲染回声对话框组件。 */
export function EchoDialog({ bookTitle, chapterTitle, excerpt, echoes, onOpen, onClose }: EchoDialogProps): JSX.Element {
  useLocale()
  // Esc 只交给 useDialogFocus：它在捕获阶段处理 Escape，并且会判「只有栈顶 [aria-modal] 才响应」
  // 「有 .ui-select-popover 时先关弹层」。之前额外挂在 window 冒泡阶段的监听绕过了这些判断，
  // 只要这个弹窗还挂着，上层 ConfirmDialog / ImportDialog 的 Esc 都会连带把它关掉。
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose, 'button')
  const overlayClose = useOverlayClose(onClose)
  return (
    <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="echo-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('相关笔记')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="echo-head">
          <div>
            <h2>{t('相关笔记')}</h2>
            <p>{t('这一章和你其他书里的笔记，靠语义相似度找到的连接。')}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className="echo-grid">
          <section className="echo-current">
            <div className="echo-label">{t('这一章')}</div>
            <h3>{chapterTitle}</h3>
            <p className="echo-source">{bookTitle}</p>
            <div className="echo-excerpt">
              {excerpt.trim() ? <Markdown text={excerpt} /> : <p className="muted">{t('这一章还没有知识点卡片。')}</p>}
            </div>
          </section>

          <section className="echo-side">
            <div className="echo-label">{t('其他书里的相关笔记')} · {echoes.length}</div>
            <div className="echo-list">
              {echoes.length === 0 ? (
                <div className="echo-empty">
                  <p>{t('暂时没有找到足够相关的知识点。')}</p>
                  <p className="muted">{t('相关笔记只参考其他书里的知识点卡片；相似度不够的弱关联不会显示。')}</p>
                </div>
              ) : (
                echoes.map((echo) => {
                  const body = echoSnippet(echo.content)
                  return (
                    <Button key={echo.id} type="button" className="echo-card" onClick={() => onOpen(echo)}>
                      <span className="echo-card-source">
                        {echo.bookTitle}
                        {echo.chapterTitle ? ` · ${echo.chapterTitle}` : ''}
                      </span>
                      <span className="echo-card-title">{echo.title}</span>
                      <span className="echo-card-body">
                        {body.text}
                        {body.truncated ? '…' : ''}
                      </span>
                      <span className="echo-card-open">{t('打开这一章')}</span>
                    </Button>
                  )
                })
              )}
            </div>
          </section>
        </div>

        <p className="echo-foot">{t('相关笔记只来自你本机的知识点和笔记；相似度由本地语义索引或概念标签计算。')}</p>
      </div>
    </div>
  )
}
