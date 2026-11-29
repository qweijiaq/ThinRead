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

/**
 * 渲染失败日志里回显错误信息的长度上限。
 *
 * mermaid 的解析错误会把出错位置附近的**图表源码**拼进 message（`Parse error on line 2: …`），
 * 而图表源码来自用户正文：整段吐进日志等于把正文写进导出/调试日志。截断后再打。
 */
const FAILURE_LOG_LIMIT = 200

/** 把任意抛出物压成一行可读信息，供失败日志使用。 */
function describeFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const oneLine = raw.replace(/\s+/g, ' ').trim()
  return oneLine.length > FAILURE_LOG_LIMIT ? `${oneLine.slice(0, FAILURE_LOG_LIMIT)}…` : oneLine
}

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
  for (const [index, element] of blocks.entries()) {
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
    } catch (error) {
      // 仍然回退到代码块（导出不能因为一张图画不出来就整份失败），但不再静默：
      // 图表语法错误、运行环境没有 DOM、`renderSvg` 内部真实 TypeError 在这里都被吞成
      // 同一个「图表变成代码块」的结果，一条线索都不留时根本无法排查是哪种。
      console.warn(`[mermaid] 第 ${index + 1} 个图表渲染失败，已回退为代码块：${describeFailure(error)}`)
    }
  }
  return replaced ? $.html() : html
}
