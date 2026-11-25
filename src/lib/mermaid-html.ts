import * as cheerio from 'cheerio'

import { renderMermaidSvg } from './mermaid.js'

export type MermaidSvgRenderer = (source: string) => Promise<string>

/** 导出页里不该出现的标签：可执行脚本、HTML 内嵌容器、以及会加载外部资源的标签。 */
const DROPPED_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'frame',
  'frameset',
  'embed',
  'object',
  'link',
  'meta',
  'base',
  'form',
  'audio',
  'video',
])

/** 允许的链接目标：页内锚点、内嵌图片、http(s)。`javascript:` / `file:` 之类一律去掉。 */
const SAFE_URL = /^(?:#|data:image\/|https?:\/\/)/i

/** 内联样式里能加载外部或执行代码的写法（`@import`、`expression()`、`url(javascript:…)`）。 */
const UNSAFE_CSS = /@import|expression\s*\(|url\(\s*['"]?\s*(?:javascript|vbscript|data:text)/i

/**
 * 白名单清洗 `renderSvg` 的输出。
 *
 * `renderSvg` 是可注入参数，本函数不能假设它一定来自 `securityLevel: 'strict'` 的 mermaid：
 * 图表源码可能来自导入的网页正文，而这里的结果会被拼进自包含导出页（用户会直接在浏览器打开
 * 甚至丢到静态托管），等同于 innerHTML。清洗后仍然无法渲染的图表由调用方回退成代码块。
 */
export function sanitizeMermaidSvg(svg: string): string {
  // 片段模式（`false`）：不额外包 `<html><body>` 外壳，同时 parse5 会保留 SVG 的
  // camelCase 属性（`viewBox`、`preserveAspectRatio`），重新序列化不会破坏图形。
  const $ = cheerio.load(svg, null, false)
  $('*').each((_, element) => {
    const node = $(element)
    const tag = (element as { tagName?: string }).tagName?.toLowerCase() ?? ''
    if (DROPPED_SVG_TAGS.has(tag)) {
      node.remove()
      return
    }
    const attribs = (element as { attribs?: Record<string, string> }).attribs ?? {}
    for (const [name, raw] of Object.entries(attribs)) {
      const attribute = name.toLowerCase()
      if (attribute.startsWith('on')) {
        node.removeAttr(name)
        continue
      }
      if (attribute === 'href' || attribute === 'xlink:href' || attribute === 'src') {
        if (!SAFE_URL.test(String(raw).trim())) node.removeAttr(name)
      }
    }
    if (tag === 'style' && UNSAFE_CSS.test(node.text())) node.remove()
  })
  return ($.html() ?? '').trim()
}

/**
 * 把已经由 Markdown 渲染出的 HTML 中的 mermaid 代码块替换成内联 SVG。
 * 单个图表解析或渲染失败时保留原始代码块，导出页仍然可读。
 * 渲染结果不包含外部脚本或 CDN 资源，适合自包含 HTML。
 */
export async function renderMermaidInHtml(
  html: string,
  renderSvg: MermaidSvgRenderer = renderMermaidSvg,
): Promise<string> {
  if (!html.includes('language-mermaid')) return html
  const $ = cheerio.load(html, null, false)
  const blocks = $('pre > code.language-mermaid').toArray()
  let replaced = false
  for (const element of blocks) {
    const code = $(element)
    const pre = code.parent()
    // cheerio 里父节点可能是空集合，此时 replaceWith 是静默 no-op，别把 replaced 置真。
    if (pre.length === 0) continue
    try {
      const svg = sanitizeMermaidSvg(await renderSvg(code.text()))
      // 空结果或清洗后已不是 SVG：保留原代码块，不要用空 div 顶掉图表内容。
      if (!/<svg[\s>]/i.test(svg)) continue
      pre.replaceWith(`<div class="mermaid-diagram">${svg}</div>`)
      replaced = true
    } catch {
      // 语法错误或运行环境不支持 DOM 时回退到代码块。
    }
  }
  return replaced ? $.html() : html
}
