import { Button, Field } from './Controls.js'
import { useMemo, useRef, useState, type JSX } from 'react'

import manual from '../assets/user-manual.md?raw'
import { t, useLocale } from '../lib/i18n.js'
import { Markdown, headingSlug } from './Markdown.js'

/**
 * 手册页脚显示的版本与日期。
 *
 * 同步点：`package.json` 的 `version` 与 `src/assets/user-manual.md` 开头的
 * 「最后更新」。渲染层不做构建期注入（vite 只注入 import.meta.env，不读 package.json），
 * 所以这里写死；`tests/manual-version.test.ts` 会对照 package.json 与手册首行，漂移即红。
 */
const MANUAL_VERSION = 'v0.4.0 · 2026-12'

interface ManualViewProps {
  onBack(): void
}

/** 从手册 Markdown 中提取二级标题作为目录。 */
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

/**
 * 每章的正文（去掉 `##` 标题行），用于全文搜索。
 *
 * 原来搜索只比章节标题：用户记得「Key 在钥匙串还是 settings.json」这种正文里的句子，
 * 却搜不到任何结果。这里按 `## ` 切段，标题之后的文本归到该标题下，`includes` 扫一遍即可
 * （手册是单文件几万字符，一次 O(n·m) 与标题过滤同量级，不需要倒排索引）。
 */
function sectionsFrom(markdown: string): Array<{ heading: string; body: string }> {
  const parts = markdown.split(/^##\s+/m).slice(1)
  return parts.map((part) => {
    const newline = part.indexOf('\n')
    const heading = (newline >= 0 ? part.slice(0, newline) : part).trim()
    const body = newline >= 0 ? part.slice(newline + 1) : ''
    return { heading, body }
  })
}

/** 渲染手册视图组件。 */
export function ManualView({ onBack }: ManualViewProps): JSX.Element {
  useLocale()
  const contentRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [jumpMiss, setJumpMiss] = useState<string | null>(null)
  const headings = useMemo(() => tocFrom(manual), [])
  const sections = useMemo(() => sectionsFrom(manual), [])
  const keyword = normalizeKeyword(query)
  const visible = useMemo(() => {
    if (!keyword) return headings
    // 标题命中优先保留，其次才是正文命中（正文命中把所在章节一并列出）。
    const matched = new Set(
      sections
        .filter(
          (section) =>
            normalizeKeyword(section.heading).includes(keyword) || normalizeKeyword(section.body).includes(keyword),
        )
        .map((section) => section.heading),
    )
    return headings.filter((heading) => matched.has(heading) || normalizeKeyword(heading).includes(keyword))
  }, [headings, sections, keyword])

  /** 滚动到手册中指定标题对应的锚点。 */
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
        <Button type="button" className="ghost-button small" onClick={onBack}>
          ← {t('返回')}
        </Button>
        <div className="manual-heading">
          <span className="manual-kicker">THINREAD / FIELD MANUAL</span>
          <h1>{t('用户手册')}</h1>
          <p>{t('从导入一本书到生成分享卡，按步骤查功能；API Key 申请和边界说明也在里面。')}</p>
        </div>
        <span className="manual-version">{MANUAL_VERSION}</span>
      </header>

      <div className="manual-layout">
        <aside className="manual-toc" aria-label={t('手册目录')}>
          <label className="manual-search">
            <span>{t('搜索章节')}</span>
            <Field value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('例如：API Key')} />
          </label>
          <nav>
            {visible.map((heading, index) => {
              // 序号取标题自带的编号：过滤后列表下标会与正文编号对不上
              // （搜「API Key」只剩第 4 节，却显示成 01，用户按编号翻正文会找不到）。
              const number = /^(\d+)\./.exec(heading)?.[1] ?? String(index + 1)
              return (
                <Button key={heading} type="button" onClick={() => jump(heading)}>
                  <span>{number.padStart(2, '0')}</span>
                  {heading.replace(/^\d+\.\s*/, '')}
                </Button>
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
