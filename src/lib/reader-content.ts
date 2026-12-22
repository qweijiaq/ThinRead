/**
 * 章节深链的唯一写点，格式与解析端（shared/deep-link.ts 的 parseDeepLink）成对维护：
 * thinread://book/<bookId>/chapter/<chapterId>。路径段必须编码——id 里一旦出现
 * `/`、`#`、`?` 或非 ASCII 字符，不编码就会静默生成指向错误目标的链接。
 * （正式构造函数应落在 shared 层；本轮边界不含 shared/，先在组件内收敛。）
 */
export function chapterDeepLink(bookId: string, chapterId: string): string {
  return `thinread://book/${encodeURIComponent(bookId)}/chapter/${encodeURIComponent(chapterId)}`
}

/**
 * 选词浮栏的定位常量（#58）：浮栏最多 9 个按钮，实际宽度约 400~470px。
 * `TOOLBAR_HALF_WIDTH` 是「中心点到浮栏边缘」的最大预留，`TOOLBAR_EDGE_PADDING`
 * 保证再窄的窗口也不会贴边，`TOOLBAR_TOP_PADDING` 是视口顶部的安全距离。
 */
export const TOOLBAR_HALF_WIDTH = 260
export const TOOLBAR_EDGE_PADDING = 8
export const TOOLBAR_TOP_PADDING = 60

/**
 * 译文 HTML 的纯文本字数（#56）。
 * 主进程的 `chapter.chars` 就是 `htmlToText(html).length`，即去掉 script/style 后的
 * textContent 长度；渲染进程没有 cheerio，用 DOMParser 取同一口径的近似值，
 * 差异只落在「约 N 字 / 预计 N 分钟」这种估算上。
 */
export function htmlCharCount(html: string): number {
  try {
    const doc = new DOMParser().parseFromString(`<div id="__count">${html}</div>`, 'text/html')
    const root = doc.getElementById('__count')
    if (!root) return html.replace(/<[^>]*>/g, '').length
    root.querySelectorAll('script, style').forEach((node) => node.remove())
    return (root.textContent ?? '').replace(/\s+/g, ' ').trim().length
  } catch {
    return html.replace(/<[^>]*>/g, '').length
  }
}


/** 去除重复项标题。 */
export function stripDuplicateTitle(html: string, title: string): string {
  const normalizedTitle = title.replace(/\s+/g, ' ').trim()
  if (!normalizedTitle) return html
  /** 判断标题文本。 */
  const isTitleText = (text: string): boolean => text.replace(/\s+/g, ' ').trim() === normalizedTitle
  // 快速预检：绝大多数章节首元素既不是标题也不是开头文字节点，解析整章 DOM 只为确认「不用改」
  // 是长章节打开时最贵的一步。只有在真的有可能删掉标题时才走 DOMParser。
  const trimmed = html.trimStart()
  if (!trimmed) return html
  if (trimmed.startsWith('<')) {
    if (!trimmed.startsWith('<') || (trimmed[1] && /[a-zA-Z]/.test(trimmed[1]))) {
      const match = /^<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>([\s\S]*?)<\/\1>/.exec(trimmed)
      if (!match) return html
      const tag = match[1]!.toUpperCase()
      if (!/^H[1-6]$/.test(tag) && tag !== 'P') return html
      if (!isTitleText(match[2]!.replace(/<[^>]*>/g, ''))) return html
    }
  } else {
    const firstTag = trimmed.indexOf('<')
    const leading = firstTag < 0 ? trimmed : trimmed.slice(0, firstTag)
    if (!isTitleText(leading)) return html
  }
  try {
    const doc = new DOMParser().parseFromString(`<div id="__root">${html}</div>`, 'text/html')
    const root = doc.getElementById('__root')
    if (!root) return html

    /** 放置开头标题文本。 */
    const dropLeadingTitleText = (): void => {
      for (let index = 0; index < 4; index++) {
        const node = root.firstChild
        if (!node || node.nodeType !== Node.TEXT_NODE) return
        const text = node.textContent ?? ''
        if (text.trim() && !isTitleText(text)) return
        node.remove()
      }
    }

    dropLeadingTitleText()
    const first = root.firstElementChild
    if (
      first &&
      (/^H[1-6]$/.test(first.tagName) || first.tagName === 'P') &&
      isTitleText(first.textContent ?? '')
    ) {
      first.remove()
    }
    dropLeadingTitleText()
    return root.innerHTML
  } catch {
    return html
  }
}

export interface TextPoint {
  node: Text
  offset: number
}

/**
 * 一章正文的「去空白归一化文本 + 每个字符对应的 DOM 位置」。
 *
 * 建索引是一次 O(章节字符数) 的 TreeWalker 遍历；把索引和查找拆开，是为了让
 * 「一章几十条标注」的场景只遍历一次 DOM（见下方 marks effect），而不是每条标注一遍。
 */
export interface QuoteIndex {
  normalized: string
  points: TextPoint[]
}

/** 构建引用索引。 */
export function buildQuoteIndex(root: HTMLElement): QuoteIndex {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const points: TextPoint[] = []
  const chunks: string[] = []
  let node = walker.nextNode()
  while (node) {
    const text = node.textContent ?? ''
    for (let index = 0; index < text.length; index++) {
      const char = text[index]!
      if (/\s/.test(char)) continue
      points.push({ node: node as Text, offset: index })
      chunks.push(char.toLowerCase())
    }
    node = walker.nextNode()
  }
  // 逐字符 `+=` 在长章节里会产生大量中间字符串；先收集再一次性 join。
  return { normalized: chunks.join(''), points }
}

/** 有位置时先核对原文。旧标记或正文变化时按完整引文查找。 */
export function quoteBounds(normalized: string, quote: string, startOffset?: number): [number, number] | null {
  const needle = quote.replace(/\s+/g, '').toLowerCase()
  if (!needle) return null
  const at = startOffset != null && normalized.startsWith(needle, startOffset)
    ? startOffset
    : normalized.indexOf(needle)
  return at < 0 ? null : [at, at + needle.length]
}

export function findQuoteInIndex(index: QuoteIndex, quote: string, startOffset?: number): Range | null {
  const bounds = quoteBounds(index.normalized, quote, startOffset)
  if (!bounds) return null
  const start = index.points[bounds[0]]
  const end = index.points[bounds[1] - 1]
  if (!start || !end) return null
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset + 1)
  return range
}

/** 单次查找（跳转定位等一次性场景）：建索引的开销无法摊薄，直接走一遍。 */
export function findQuoteRange(root: HTMLElement, quote: string): Range | null {
  const prefix = quote.replace(/\s+/g, '').slice(0, 40)
  return prefix.length < 4 ? null : findQuoteInIndex(buildQuoteIndex(root), prefix)
}

