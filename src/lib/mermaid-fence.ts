export interface MermaidFence {
  /** 围栏内的 Mermaid 源码，已去掉首尾围栏。 */
  source: string
  /** 在原始 Markdown 里的起止位置，便于做原地替换。 */
  start: number
  end: number
}

interface Line {
  start: number
  /** 行内容结束位置，不含换行符。 */
  end: number
  text: string
}

/** 按行切分并保留每行的偏移，替换时需要精确的 start / end。 */
function splitLines(markdown: string): Line[] {
  const lines: Line[] = []
  let start = 0
  while (start <= markdown.length) {
    const newline = markdown.indexOf('\n', start)
    if (newline === -1) {
      lines.push({ start, end: markdown.length, text: markdown.slice(start) })
      break
    }
    const end = newline > start && markdown[newline - 1] === '\r' ? newline - 1 : newline
    lines.push({ start, end, text: markdown.slice(start, end) })
    start = newline + 1
  }
  return lines
}

/** 围栏行：最多三个空格缩进，至少三个 ` 或 ~，其后是 info string。 */
const FENCE_LINE = /^( {0,3})(`{3,}|~{3,})[ \t]*(.*)$/

interface OpenFence {
  char: string
  length: number
  /** 只有 info string 的语言是 mermaid 时才需要收集。 */
  mermaid: boolean
  /** 开启围栏所在行的起点（替换范围的 start）。 */
  start: number
  /** 开启围栏行内容的终点，正文从这里开始。 */
  contentStart: number
}

/**
 * 逐行扫描 Markdown，按 CommonMark 的围栏规则找出 mermaid 代码块。
 *
 * 旧实现用一个正则 + `\1` 反向引用来要求闭合围栏「同字符同长度」，于是 ` ``` ` 开头、
 * ` ```` ` 闭合这类写法会一路惰性匹配到后面某个恰好三个反引号的行，把中间的正文整段吞进
 * `source`，替换时等于删掉用户的段落。这里按行状态机处理，闭合围栏只需「同字符且长度 ≥ 开启
 * 围栏」，同时天然感知外层围栏（``` ````markdown ``` 里出现的 ```mermaid 不会被误提取）。
 */
export function extractMermaidFences(markdown: string): MermaidFence[] {
  const fences: MermaidFence[] = []
  let open: OpenFence | null = null
  for (const line of splitLines(markdown)) {
    const match = FENCE_LINE.exec(line.text)
    if (!open) {
      if (!match) continue
      const fence = match[2]!
      const info = match[3] ?? ''
      // 反引号围栏的 info string 里不允许再出现反引号（那是行内代码，不是围栏）。
      if (fence[0] === '`' && info.includes('`')) continue
      const language = info.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
      open = {
        char: fence[0]!,
        length: fence.length,
        mermaid: language === 'mermaid',
        start: line.start,
        contentStart: line.end,
      }
      continue
    }
    if (!match) continue
    const fence = match[2]!
    if (fence[0] !== open.char || fence.length < open.length) continue
    // 闭合围栏后面不能再有 info string。
    if ((match[3] ?? '').trim()) continue
    if (open.mermaid) {
      fences.push({
        source: markdown.slice(open.contentStart, line.start).replace(/^\r?\n/, ''),
        start: open.start,
        end: line.end,
      })
    }
    open = null
  }
  return fences
}

export function hasMermaidFence(markdown: string): boolean {
  return extractMermaidFences(markdown).length > 0
}

/** 按出现顺序替换每一段 Mermaid 围栏，其余内容原样保留。 */
export function replaceMermaidFences(
  markdown: string,
  replacer: (source: string, index: number) => string,
): string {
  const fences = extractMermaidFences(markdown)
  if (fences.length === 0) return markdown
  let output = ''
  let cursor = 0
  fences.forEach((fence, index) => {
    output += markdown.slice(cursor, fence.start)
    output += replacer(fence.source, index)
    cursor = fence.end
  })
  return output + markdown.slice(cursor)
}
