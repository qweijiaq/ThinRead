import * as cheerio from 'cheerio'

import type { NewChapter } from '../db.js'
import { htmlToText, sanitizeChapterHtml } from '../html.js'

/**
 * 语义明确的参考文献类标题：可以带后缀（“参考文献（第 3 版）”“Further Reading 与书目”）。
 */
const STRONG_REFERENCE_HEADING = String.raw`(?:参考文献|参考书目|引用文献|文献目录|延伸阅读|推荐阅读|进一步阅读|Bibliography|References|Further\s+Reading)`

/**
 * 高频歧义词：`Note:`、`Index of Subjects`、`注释：本节数据来源于…` 都是正文句子，
 * 所以只有「整行就是这个标题（可带括号说明/尾冒号）」时才算参考文献区。
 */
const WEAK_REFERENCE_HEADING = String.raw`(?:书目|注释|索引|尾注|脚注|Reference|Notes?|Endnotes?|Footnotes?|Index)`

const WEAK_REFERENCE_SUFFIX = String.raw`(?:\s*[（(][^）)]{0,12}[）)])?\s*[：:]?`

/** 允许“注释与参考文献”“Notes and References”这类合并标题。 */
const COMBINED_REFERENCE = String.raw`(?:${WEAK_REFERENCE_HEADING}|${STRONG_REFERENCE_HEADING})\s*(?:[与和及、]|and)\s*(?:${WEAK_REFERENCE_HEADING}|${STRONG_REFERENCE_HEADING})`

/** 强标题可以带说明后缀：“参考文献（第 3 版）”“References and Notes”。 */
const STRONG_REFERENCE_SUFFIX = String.raw`(?:$|[与和及、\s：:（(].*)`

const HEADING_PATTERN = new RegExp(
  String.raw`^(?:#{1,4}\s+.+|第\s*[0-9一二三四五六七八九十百千零两]+\s*[章回卷部篇节](?:\s+.*)?|[上下中]篇(?:\s+.*)?|序言|序|前言|引言|后记|尾声|结语|附录(?:\s+.*)?|${STRONG_REFERENCE_HEADING}${STRONG_REFERENCE_SUFFIX}|${WEAK_REFERENCE_HEADING}${WEAK_REFERENCE_SUFFIX}|${COMBINED_REFERENCE}${WEAK_REFERENCE_SUFFIX}|Chapter\s+[0-9ivxlcdm]+(?:\s+.*)?|Part\s+[0-9ivxlcdm]+(?:\s+.*)?)$`,
  'i',
)

const REFERENCE_HEADING_PATTERN = new RegExp(
  String.raw`^(?:${STRONG_REFERENCE_HEADING}${STRONG_REFERENCE_SUFFIX}|${WEAK_REFERENCE_HEADING}${WEAK_REFERENCE_SUFFIX}|${COMBINED_REFERENCE}${WEAK_REFERENCE_SUFFIX})$`,
  'i',
)

export interface ChapterSplitOptions {
  /** 跳过参考文献、注释、索引和延伸阅读；用于导入和重新解析。 */
  skipReferences?: boolean
}

/** 判断参考文献标题。 */
export function isReferenceHeading(text: string): boolean {
  return REFERENCE_HEADING_PATTERN.test(text.replace(/^#{1,4}\s+/, '').replace(/\s+/g, ' ').trim())
}

/** 判断标题。 */
export function isHeading(line: string): boolean {
  const text = line.trim()
  return text.length >= 2 && text.length <= 90 && HEADING_PATTERN.test(text)
}

/** 清理标题。 */
export function cleanHeading(line: string): string {
  return line.trim().replace(/^#{1,4}\s+/, '').trim()
}

/** 把纯文本按 Markdown/章节标题切成可阅读的章节；没有标题时保留为一章。 */
export function splitTextIntoChapters(
  text: string,
  fallbackTitle: string,
  options: ChapterSplitOptions = {},
): NewChapter[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const chapters: NewChapter[] = []
  let title = fallbackTitle.trim() || '未命名'
  let body: string[] = []
  let skippingReferences = false
  let skippedChars = 0

  /** 将当前行收尾为一个章节并校验长度。 */
  const flush = (): void => {
    const content = body.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    // 中间短段会并入下一章，末尾没有下一章可接收，必须保留。
    if (!content) return
    chapters.push({ title, text: content, html: null })
  }

  for (const line of lines) {
    const heading = isHeading(line)
    if (heading && skippingReferences) {
      // 下一个标题出现时结束参考文献区；标题本身仍按正常章节处理。
      skippingReferences = false
    }
    if (heading && options.skipReferences && isReferenceHeading(cleanHeading(line))) {
      // 不 flush：参考文献通常夹在正文中间或章末，删掉它不应把同一章切成两章。
      skippingReferences = true
      continue
    }
    if (skippingReferences) {
      skippedChars += line.trim().length
      continue
    }
    if (heading) {
      const nextTitle = cleanHeading(line)
      if (body.join('\n').trim().length >= 20) {
        flush()
        body = []
        title = nextTitle
      } else if (nextTitle) {
        // 不足 20 字的内容不能独立成章，但也不能丢：留在 body 里成为下一章的前导段落。
        // 诗集、短文、章末短引言在旧实现（body = []）里会被无声吞掉，且只有整本 0 章时才有兜底。
        title = nextTitle
      }
      continue
    }
    body.push(line)
  }
  flush()

  if (skippedChars > 0) {
    // 跳过参考文献区会静默删内容；留一条可回溯的日志，误判时能从日志里找到线索。
    console.warn(`[text-book] 按「跳过参考文献」丢掉了约 ${skippedChars} 字正文（${String(fallbackTitle)}）。`)
  }

  if (chapters.length === 0) {
    const content = text.trim()
    if (content) chapters.push({ title: fallbackTitle.trim() || '正文', text: content, html: null })
  }
  return chapters
}

/** 渲染文本节点集合为章节 HTML。 */
function sectionHtml($: cheerio.CheerioAPI, nodes: unknown[]): { html: string; text: string } {
  const container = $('<div></div>')
  for (const node of nodes) container.append($(node as never).clone())
  const html = container.html() ?? ''
  return { html: sanitizeChapterHtml(html), text: htmlToText(html) }
}

/** 从 HTML 标签名解析标题级别。 */
function headingLevel(tag: string): number | null {
  const match = /^h([1-6])$/.exec(tag)
  return match ? Number(match[1]) : null
}

/** 规范化标题。 */
function normalizeTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * 从网页/HTML 正文中切章，同时保留每章的图片和结构。
 *
 * 打印页/整书页经常把所有章节包在一个 section 或 div 里，旧的「只看顶层标题」
 * 会整本变成一章；这里递归遍历，按出现次数最多的最高标题层级切章。
 */
export function chaptersFromHtml(
  html: string,
  fallbackTitle: string,
  options: ChapterSplitOptions = {},
): NewChapter[] {
  const $ = cheerio.load(`<div id="__reading-content">${html}</div>`)
  // 不能用 `$('#__reading-content')` 取回包裹容器：导入的网页/EPUB 正文本身也可能带同名 id，
  // CSS 选择器会把两个节点都选中，`contents()` / `html()` 于是跨容器取内容（章节错乱甚至串书）。
  // 包裹用的 div 是 body 的唯一子节点，直接取它即可。
  const root = $('body').children().first()
  // `root` 是 Cheerio 包装对象（类数组），而 `node.parent` 是 domhandler 的原始节点，
  // 两者永远不相等 —— 上面循环的终止条件形同虚设。这里存下真实节点用来比较。
  const rootNode = root.get(0)
  root.find('script, style, noscript, svg, canvas, form, iframe').remove()

  const headingNodes = root.find('h1, h2, h3, h4').toArray()
  const headingInfo = headingNodes
    .map((node) => {
      const level = headingLevel(String((node as { tagName?: string }).tagName ?? '').toLowerCase())
      const text = $(node).text().replace(/\s+/g, ' ').trim()
      return level === null ? null : { node, level, text }
    })
    .filter((item): item is { node: (typeof headingNodes)[number]; level: number; text: string } => Boolean(item))
    .filter((item) => item.text.length >= 2 && item.text.length <= 120)

  const fallback = fallbackTitle.trim() || '未命名'
  const fallbackKey = normalizeTitle(fallback)
  // 按「次数最多优先、层级更高优先」挑切章层级。
  // 旧实现是「从 h1 起第一个出现 ≥2 次的层级」，一本书只有 2 个 h1（书名 + 篇名）却有 30 个 h2 时
  // 会错在 h1 切，把整本切成两章；同时旧实现只看 h1–h3，以 h4 为章标题的页面会退化成 1 章。
  let splitLevel: number | null = null
  let splitCount = 0
  for (const level of [1, 2, 3, 4]) {
    const count = headingInfo.filter(
      (item) =>
        item.level === level &&
        normalizeTitle(item.text) !== fallbackKey &&
        !(options.skipReferences && isReferenceHeading(item.text)),
    ).length
    // 严格大于：次数相同时保留更外层（层级更高）的标题。
    if (count >= 2 && count > splitCount) {
      splitCount = count
      splitLevel = level
    }
  }

  // 记录所有包含标题的容器，遍历时只下钻这些容器，保留普通段落/列表的 HTML 结构。
  const containers = new Set<unknown>()
  for (const item of headingInfo) {
    let parent = (item.node as { parent?: unknown }).parent
    while (parent && parent !== rootNode) {
      containers.add(parent)
      parent = (parent as { parent?: unknown }).parent
    }
  }

  const chapters: NewChapter[] = []
  let title = fallback
  let nodes: unknown[] = []
  let skippingUntil: number | null = null
  let skippedChars = 0

  /** 将当前节点收尾为一个 HTML 章节。 */
  const flush = (): void => {
    if (nodes.length === 0) return
    const section = sectionHtml($, nodes)
    const hasImage = /<img\b/i.test(section.html)
    if (section.text.trim().length >= 20 || hasImage) {
      chapters.push({ title, text: section.text, html: section.html })
    }
    nodes = []
  }

  /** 遍历 HTML 节点树并拆分为独立章节。 */
  const walk = (node: unknown): void => {
    const tag = String((node as { tagName?: string }).tagName ?? '').toLowerCase()
    const level = headingLevel(tag)
    if (level !== null) {
      const heading = $(node as never).text().replace(/\s+/g, ' ').trim()
      if (skippingUntil !== null) {
        // 仍在参考文献区：只有同级或更高级标题才能结束跳过。
        if (level > skippingUntil) return
        skippingUntil = null
      }
      if (options.skipReferences && isReferenceHeading(heading)) {
        // 不 flush：参考文献前后的内容仍属于同一章，删掉中间段即可。
        skippingUntil = level
        return
      }
      if (splitLevel !== null && level === splitLevel) {
        if (heading.length > 0 && heading.length <= 120 && normalizeTitle(heading) !== fallbackKey) {
          flush()
          title = heading
          return
        }
      }
      nodes.push(node)
      return
    }
    if (skippingUntil !== null) {
      // 跳过期间仍要下钻容器，才能找到结束参考文献区的下一个同级标题。
      if (containers.has(node)) {
        for (const child of (node as { children?: unknown[] }).children ?? []) walk(child)
      } else {
        skippedChars += $(node as never).text().trim().length
      }
      return
    }
    if (containers.has(node)) {
      for (const child of (node as { children?: unknown[] }).children ?? []) walk(child)
      return
    }
    nodes.push(node)
  }

  for (const node of root.contents().toArray()) walk(node)
  flush()

  if (skippedChars > 0) {
    // 误判参考文献标题会静默删正文；留一条可回溯的日志便于排查。
    console.warn(`[text-book] 按「跳过参考文献」丢掉了约 ${skippedChars} 字正文（${fallback}）。`)
  }

  if (chapters.length === 0) {
    const text = htmlToText(root.html() ?? '')
    if (text.trim().length >= 20) {
      chapters.push({ title: fallback, text, html: sanitizeChapterHtml(root.html() ?? '') })
    }
  }
  return chapters
}
