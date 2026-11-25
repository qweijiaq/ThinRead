import { useMemo, useRef, useState, type JSX } from 'react'

import manual from '../assets/user-manual.md?raw'
import { t, useLocale } from '../lib/i18n.js'
import { Markdown, headingSlug } from './Markdown.js'

interface ManualViewProps {
  onBack(): void
}

function tocFrom(markdown: string): string[] {
  return [...markdown.matchAll(/^##\s+(.+)$/gm)]
    .map((match) => match[1]!.trim())
    .filter((title) => title !== '目录')
}

/**
 * 搜索用的归一化：大小写、全半角、（英文）词间空格都不该影响命中。
 * placeholder 写的是「例如：API Key」，用户敲 `api key` / `APIKEY` 都该搜到。
 */
function normalizeKeyword(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

export function ManualView({ onBack }: ManualViewProps): JSX.Element {
  useLocale()
  const contentRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [jumpMiss, setJumpMiss] = useState<string | null>(null)
  const headings = useMemo(() => tocFrom(manual), [])
  const keyword = normalizeKeyword(query)
  const visible = useMemo(
    () => (keyword ? headings.filter((heading) => normalizeKeyword(heading).includes(keyword)) : headings),
    [headings, keyword],
  )

  function jump(heading: string): void {
    const target = headingSlug(heading)
    const nodes = contentRef.current?.querySelectorAll('h2')
    if (!nodes) return
    for (const node of nodes) {
      // 目录来自 Markdown 原文、节点是渲染后的文本，两边都过 `headingSlug` 再比：
      // 标题里出现 `**加粗**`、行内代码、连续空格时也不会静默匹配失败。
      if (node.id === target || headingSlug(node.textContent ?? '') === target) {
        node.scrollIntoView({ behavior: 'smooth', block: 'start' })
        setJumpMiss(null)
        return
      }
    }
    // 找不到不再「点了毫无反应」：给出可见反馈，并退回内容区顶部。
    setJumpMiss(heading)
    contentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <main className="manual-view">
      <header className="manual-header">
        <button type="button" className="ghost-button small" onClick={onBack}>
          ← {t('返回')}
        </button>
        <div className="manual-heading">
          <span className="manual-kicker">THINREAD / FIELD MANUAL</span>
          <h1>{t('用户手册')}</h1>
          <p>{t('从导入一本书到生成分享卡，按步骤查功能；API Key 申请和边界说明也在里面。')}</p>
        </div>
        <span className="manual-version">v1.0 · 2026-11</span>
      </header>

      <div className="manual-layout">
        <aside className="manual-toc" aria-label={t('手册目录')}>
          <label className="manual-search">
            <span>{t('搜索章节')}</span>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('例如：API Key')} />
          </label>
          <nav>
            {visible.map((heading, index) => {
              // 序号取标题自带的编号：过滤后列表下标会与正文编号对不上
              // （搜「API Key」只剩第 4 节，却显示成 01，用户按编号翻正文会找不到）。
              const number = /^(\d+)\./.exec(heading)?.[1] ?? String(index + 1)
              return (
                <button key={heading} type="button" onClick={() => jump(heading)}>
                  <span>{number.padStart(2, '0')}</span>
                  {heading.replace(/^\d+\.\s*/, '')}
                </button>
              )
            })}
            {visible.length === 0 ? <p className="manual-empty">{t('没有匹配的章节')}</p> : null}
            {jumpMiss ? (
              <p className="manual-empty" role="status">
                {t('没有定位到这一节，已回到内容顶部：')}{jumpMiss}
              </p>
            ) : null}
          </nav>
        </aside>

        <div className="manual-content" ref={contentRef}>
          <Markdown text={manual} />
        </div>
      </div>
    </main>
  )
}
