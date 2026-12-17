import { Button } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import { detectCodeLanguage, shouldCollapseCode } from '../lib/code-language.js'
import { highlightCode } from '../lib/highlight.js'
import { t, useLocale } from '../lib/i18n.js'

interface CodeBlockProps {
  code: string
  className?: string | null
}

/** Markdown 代码块：语言标签、折叠、复制；样式与正文 HTML 里的代码块共用。 */
export function CodeBlock({ code, className }: CodeBlockProps): JSX.Element {
  // 必须显式订阅语言变化：父级 Markdown 是 memo 的，切语言时 props 不变，
  // 不订阅就永远不会重渲染，英文界面里「展开 / 复制」会停在中文。
  useLocale()
  const source = code.replace(/\n$/, '')
  const language = detectCodeLanguage(source, className)
  const collapsible = shouldCollapseCode(source)
  const [collapsed, setCollapsed] = useState(() => collapsible)
  const [copied, setCopied] = useState(false)
  const [highlighted, setHighlighted] = useState('')
  const resetTimer = useRef<number | null>(null)

  useEffect(() => {
    setCollapsed(collapsible)
  }, [collapsible, source])

  useEffect(
    () => () => {
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current)
    },
    [],
  )

  useEffect(() => {
    let cancelled = false
    setHighlighted('')
    void highlightCode(source, language)
      .then((result) => {
        if (!cancelled) setHighlighted(result.html)
      })
      // `highlightCode` 内部走动态 `import('highlight.js/...')`：分片加载失败（离线、构建产物
      // 缺失、chunk 出错）时这个 Promise 会 reject。只挂 `.then` 会变成 unhandled rejection，
      // 被全局错误上报/ErrorBoundary 收成噪音日志；这里明确降级成纯文本（`highlighted` 保持空串，
      // 渲染分支直接输出 `<code>{source}</code>`）。
      .catch(() => {
        if (!cancelled) setHighlighted('')
      })
    return () => {
      cancelled = true
    }
  }, [language, source])

  /** 复制内容。 */
  async function copy(): Promise<void> {
    try {
      const copyText = bridge?.copyText
      if (!copyText) return
      await copyText(source)
      setCopied(true)
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current)
      resetTimer.current = window.setTimeout(() => setCopied(false), 1_400)
    } catch {
      // 复制失败不打断阅读。
    }
  }

  return (
    <div className={`code-block${collapsed ? ' is-collapsed' : ''}`} data-language={language ?? undefined}>
      <div className="code-block-head">
        {language ? <span className="code-block-lang">{language}</span> : <span />}
        <span className="code-block-actions">
          {collapsible ? (
            <Button
              type="button"
              className="code-block-action"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? t('展开') : t('收起')}
            </Button>
          ) : null}
          <Button type="button" className="code-block-action" onClick={() => void copy()}>
            {copied ? t('已复制') : t('复制')}
          </Button>
        </span>
      </div>
      <div className="code-block-body">
        <pre>
          {highlighted ? (
            <code
              className={`hljs ${className ?? ''}`.trim()}
              dangerouslySetInnerHTML={{ __html: highlighted }}
            />
          ) : (
            <code className={className ?? undefined}>{source}</code>
          )}
        </pre>
      </div>
    </div>
  )
}
