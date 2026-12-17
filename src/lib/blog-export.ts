import * as cheerio from 'cheerio'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { Markdown } from '../components/Markdown.js'
import { escapeHtml } from './escape-html.js'
import { safeFileBase } from './export.js'
import { getLocale, t } from './i18n.js'
import { renderMermaidInHtml } from './mermaid-html.js'

export interface BookBlogArgs {
  bookTitle: string
  author: string
  markdown: string
  date: string
  description?: string
  /** 发布包内用 cover.png；单独导出时可以直接传 data URL。 */
  coverSrc?: string
}

/** 发布页封面 data URL 的上限：超过这个体积说明调用方传错了东西，宁可不放封面。 */
const MAX_COVER_SRC_LENGTH = 8_000_000

const COVER_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/\r\n]+={0,2}$/i
const COVER_HTTP_URL = /^https?:\/\/[^\s"'<>]+$/i
/** 发布包内的相对路径（`cover.png`、`assets/cover.png`）：不含协议、不以 `/` 或 `..` 开头。 */
const COVER_RELATIVE_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/

/**
 * `coverSrc` 会原样进入 `<img src>`、`og:image` 与 JSON-LD 的 `image`，
 * 只允许三种形态：本地 data URL（内联导出）、http(s) 绝对地址、发布包内相对路径。
 * `javascript:` / `file:` / 任意协议一律丢弃封面，而不是把它拼进公开页面。
 */
export function sanitizeCoverSrc(value: string | undefined): string {
  const src = value?.trim() ?? ''
  if (!src || src.length > MAX_COVER_SRC_LENGTH) return ''
  if (COVER_DATA_URL.test(src)) return src
  if (COVER_HTTP_URL.test(src)) return src
  if (COVER_RELATIVE_PATH.test(src)) return src
  return ''
}

/**
 * `date` 会进入 JSON-LD 的 `datePublished`（要求 ISO 8601）和页面元信息，
 * 只接受 `YYYY-MM-DD`（可带时间片段），其余视为无效、整段不展示。
 */
export function sanitizePublishDate(value: string): string {
  const text = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ][\d:.+-]+Z?)?$/.test(text)) return ''
  return Number.isNaN(Date.parse(text)) ? '' : text
}

/**
 * 摘要按码点截断，并对英文回退到词边界。
 * `slice(0, length)` 按 UTF-16 码元切：截断点落在代理对中间（emoji、生僻字）时会留下孤立代理项，
 * `og:description` / JSON-LD 里显示成乱码方块；英文单词也会被拦腰切断。
 */
function truncateDescription(text: string, length: number): string {
  const chars = Array.from(text)
  if (chars.length <= length) return text
  const head = chars.slice(0, length).join('')
  if (/[A-Za-z0-9]$/.test(head)) {
    // 只在这个词不是唯一内容时才回退，避免整段被砍成空串。
    const lastSpace = head.lastIndexOf(' ')
    if (lastSpace > length * 0.6) return head.slice(0, lastSpace).trimEnd()
  }
  // 截断后仍要去掉尾巴空格：SMB/共享目录里以空格结尾的字段会被下游拒绝。
  return head.trimEnd()
}

/** 从 Markdown 中提取博客摘要。 */
export function bookDescription(markdown: string, length = 150): string {
  const text = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // 原始 HTML（`<div>`、`<br>`）与脚注引用（`[^1]`）也要剥掉：它们会以 `&lt;div`、
    // `[^1]` 的形式原样进入 `og:description` 与 JSON-LD。
    .replace(/\[\^[^\]]*\]/g, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    // 表格：分隔行整行丢掉，其余去掉竖线，避免摘要里出现 `| 时间 | 内容 |`。
    .replace(/^[\s|:-]*\|[\s|:-]*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/[>*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return truncateDescription(text, length)
}

/** 为博客正文标题添加锚点并收集目录。 */
function withAnchors(body: string): { article: string; toc: Array<{ id: string; text: string; level: number }> } {
  const $ = cheerio.load(body, null, false)
  const toc: Array<{ id: string; text: string; level: number }> = []
  $('h2, h3').each((index, element) => {
    const node = $(element)
    const id = `section-${index + 1}`
    const text = node.text().replace(/\s+/g, ' ').trim()
    if (!text) return
    node.attr('id', id)
    toc.push({ id, text, level: Number(node.prop('tagName')?.slice(1)) || 2 })
  })
  // 导出页是纯静态 HTML（没有 <script>），应用内的交互态在这里全是死链接：
  // · wiki 链接是 <button class="wiki-link">，点击毫无反应、本页也没有对应样式，降级为纯文本；
  // · `#` 锚点依赖 JS scrollIntoView，这里去掉 href 让它不再跳到不存在的 id。
  $('button.wiki-link').each((_index, element) => {
    $(element).replaceWith($(element).text())
  })
  $('a[href^="#"]').each((_index, element) => {
    $(element).removeAttr('href')
  })
  return { article: $.html(), toc }
}

/**
 * 生成一个不依赖外部资源的博客分享页，直接把文件丢到静态托管就能看。
 * Mermaid 图表在导出前渲染成内联 SVG；单个图表失败时保留原始代码块。
 */
export async function buildBookBlogHtml(args: BookBlogArgs): Promise<string> {
  const rendered = withAnchors(renderToStaticMarkup(createElement(Markdown, { text: args.markdown })))
  const body = await renderMermaidInHtml(rendered.article)
  const title = escapeHtml(args.bookTitle)
  const author = escapeHtml(args.author || '')
  // 原文与转义版分开：meta 属性需要 HTML 转义，JSON-LD 里再转义会出现 `&amp;` 这类双重
  // 实体码（抓取方拿到的摘要带实体），且与同对象里未转义的 headline/author 策略不一致。
  const rawDescription = args.description?.trim() || bookDescription(args.markdown)
  const description = escapeHtml(rawDescription)
  const readingMinutes = Math.max(1, Math.round(args.markdown.replace(/\s+/g, '').length / 420))
  const date = sanitizePublishDate(args.date)
  const coverSrc = sanitizeCoverSrc(args.coverSrc)
  const coverHtml = coverSrc
    ? `<figure class="publish-cover"><img src="${escapeHtml(coverSrc)}" alt="${title} ${escapeHtml(t('封面'))}" /></figure>`
    : ''
  const coverMeta = coverSrc && !coverSrc.startsWith('data:')
    ? `<meta property="og:image" content="${escapeHtml(coverSrc)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">`
    : ''
  const toc = rendered.toc.length >= 2
    ? `<nav class="toc" aria-label="${escapeHtml(t('本文目录'))}">
    <strong>${escapeHtml(t('本文目录'))}</strong>
    <ol>${rendered.toc.map((item) => `<li class="toc-level-${item.level}"><a href="#${item.id}">${escapeHtml(item.text)}</a></li>`).join('')}</ol>
  </nav>`
    : ''
  const articleLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: args.bookTitle,
    description: rawDescription,
    author: args.author ? { '@type': 'Person', name: args.author } : undefined,
    ...(date ? { datePublished: date } : {}),
    inLanguage: getLocale() === 'en' ? 'en' : 'zh-CN',
    publisher: { '@type': 'Organization', name: t('页边 ThinRead') },
    ...(coverSrc && !coverSrc.startsWith('data:') ? { image: coverSrc } : {}),
  }).replace(/</g, '\u003c')
  return `<!doctype html>
<html lang="${getLocale() === 'en' ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${description}">
<meta name="author" content="${author}">
<meta property="og:type" content="article">
<meta property="og:title" content="${title} · ${escapeHtml(t('读书笔记'))}">
<meta property="og:description" content="${description}">
<meta property="og:site_name" content="${escapeHtml(t('页边 ThinRead'))}">${coverMeta}
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${title} · ${escapeHtml(t('读书笔记'))}">
<meta name="twitter:description" content="${description}">
<script type="application/ld+json">${articleLd}</script>
<title>${title} · ${escapeHtml(t('读书笔记'))}</title>
<style>
:root {
  --paper: #f7f3ea;
  --sheet: #fffdf8;
  --ink: #2b2720;
  --ink-soft: #4b443a;
  --muted: #847967;
  --line: #e4dccd;
  --accent: #a84a2b;
}
* { box-sizing: border-box; }
html { background: var(--paper); }
body {
  margin: 0;
  overflow-x: hidden;
  color: var(--ink);
  background:
    radial-gradient(circle at 20% 0%, rgba(168, 74, 43, 0.05), transparent 32rem),
    var(--paper);
  font-family: "Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif;
  font-size: 18px;
  line-height: 1.95;
  text-rendering: optimizeLegibility;
}
.page {
  width: min(760px, calc(100% - 40px));
  margin: 0 auto;
  padding: 72px 0 96px;
}
.cover {
  padding-bottom: 34px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 46px;
}
.kicker {
  color: var(--accent);
  font-family: "PingFang SC", "Noto Sans CJK SC", sans-serif;
  font-size: 12px;
  letter-spacing: 0.18em;
}
.cover h1 {
  margin: 16px 0 10px;
  font-size: clamp(34px, 6vw, 54px);
  line-height: 1.28;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.cover .meta {
  color: var(--muted);
  font-family: "PingFang SC", "Noto Sans CJK SC", sans-serif;
  font-size: 13px;
}
article {
  background: var(--sheet);
  border: 1px solid var(--line);
  border-radius: 18px;
  padding: clamp(26px, 5vw, 64px);
  box-shadow: 0 24px 70px rgba(43, 39, 32, 0.07);
}
article h1 { display: none; }
article h2 {
  margin: 2.2em 0 0.8em;
  padding-top: 0.2em;
  font-size: 1.6em;
  line-height: 1.35;
  font-weight: 600;
}
article h3 {
  margin: 1.8em 0 0.6em;
  font-size: 1.22em;
  line-height: 1.4;
  font-weight: 600;
}
article p { margin: 0 0 1.05em; }
article strong { font-weight: 700; }
article em { color: var(--accent); font-style: normal; }
article blockquote {
  margin: 1.5em 0;
  padding: 0.5em 0 0.5em 1.3em;
  border-left: 3px solid var(--accent);
  color: var(--ink-soft);
  font-size: 1.08em;
}
article blockquote p:last-child { margin-bottom: 0; }
article ul, article ol { margin: 0 0 1.1em; padding-left: 1.4em; }
article li { margin: 0.35em 0; }
article li::marker { color: var(--accent); }
article a { color: var(--accent); text-underline-offset: 3px; }
article code {
  padding: 0.12em 0.35em;
  border-radius: 5px;
  background: #f1eadc;
  font-family: "SFMono-Regular", ui-monospace, monospace;
  font-size: 0.86em;
}
article pre {
  margin: 1.4em 0;
  overflow-x: auto;
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #f7f5ef;
  color: #2f2b25;
  white-space: pre;
  overflow-wrap: normal;
  scrollbar-width: thin;
}
article pre code { padding: 0; background: none; color: inherit; }
@media (prefers-color-scheme: dark) {
  article pre {
    border-color: #3a352d;
    background: #1d1b18;
    color: #e7e0d2;
  }
}
article .mermaid-diagram {
  margin: 1.4em 0;
  padding: 16px;
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--sheet);
}
article .mermaid-diagram svg {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0 auto;
}
article table {
  width: 100%;
  max-width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  margin: 1.4em 0;
  font-size: 0.92em;
}
article th,
article td {
  padding: 7px 9px;
  border: 1px solid var(--line);
  text-align: left;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.toc {
  margin: 0 0 28px;
  padding: 20px 24px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: rgba(255, 253, 248, 0.7);
  font-family: "PingFang SC", "Noto Sans CJK SC", sans-serif;
}
.toc strong { display: block; margin-bottom: 10px; font-size: 13px; letter-spacing: 0.04em; }
.toc ol { margin: 0; padding-left: 1.3em; }
.toc li { margin: 0.34em 0; font-size: 13px; }
.toc li.toc-level-3 { margin-left: 1.1em; color: var(--muted); }
.toc a { color: var(--ink-soft); text-decoration: none; }
.toc a:hover { color: var(--accent); }
article h2, article h3 { scroll-margin-top: 24px; }
.publish-cover {
  margin: 0 0 34px;
}
.publish-cover img {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid var(--line);
  border-radius: 16px;
  box-shadow: 0 20px 56px rgba(43, 39, 32, 0.12);
}
article img { max-width: 100%; height: auto; }
article a { overflow-wrap: anywhere; }
article hr { margin: 2.6em 0; border: 0; border-top: 1px solid var(--line); }
footer {
  margin-top: 40px;
  color: var(--muted);
  font-family: "PingFang SC", "Noto Sans CJK SC", sans-serif;
  font-size: 12px;
  text-align: center;
}
@media (max-width: 560px) {
  body { font-size: 17px; line-height: 1.9; }
  .page { width: calc(100% - 24px); padding-top: 36px; }
  article { padding: 24px 20px; border-radius: 12px; }
}
@media print {
  html, body { background: #fff; }
  .page { width: auto; padding: 0; }
  article { border: 0; box-shadow: none; padding: 0; }
  .cover { margin-bottom: 28px; }
  article .mermaid-diagram { overflow: visible; border: 0; padding: 0; }
}
</style>
</head>
<body>
<div class="page">
  ${coverHtml}
  <header class="cover">
    <div class="kicker">${escapeHtml(t('页边 · 读书笔记'))}</div>
    <h1>${title}</h1>
    <div class="meta">${author ? `${author} · ` : ''}${date ? `${escapeHtml(date)} · ` : ''}${escapeHtml(t('约'))} ${readingMinutes} ${escapeHtml(t('分钟'))}</div>
  </header>
  ${toc}
  <article>${body}</article>
  <footer>${escapeHtml(t('由页边 ThinRead 整理 · 书和笔记都留在本机'))}</footer>
</div>
</body>
</html>
`
}

/** 生成整本书 HTML 导出文件名。 */
export function bookHtmlFilename(bookTitle: string): string {
  return `${safeFileBase(`${bookTitle} ${t('读书笔记')}`)}.html`
}

/** 生成整本书 PDF 导出文件名。 */
export function bookPdfFilename(bookTitle: string): string {
  return bookHtmlFilename(bookTitle).replace(/\.html$/i, '.pdf')
}
