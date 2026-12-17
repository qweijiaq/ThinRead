import type { HighlightEntry } from './highlights.js'

const DEFAULT_TITLE = '微信读书笔记'

const TITLE_WITH_AUTHOR = /^《(.+?)》\s*(?:作者|author)\s*[:：]\s*(.+)$/i
const TITLE_BRACKETS = /^《(.+?)》$/
const TITLE_LINE = /^(?:书名|title)\s*[:：]\s*(.+)$/i
const AUTHOR_LINE = /^(?:作者|著者|author)\s*[:：]\s*(.+)$/i
// 微信读书的复制/导出既有「想法：…」也有「【想法】…」两种前缀写法。
// 只认冒号形式时，`【想法】这段是我的评论` 会被当成划线原文写进 text，
// 而 `【原文】句子` 会把 `【原文】` 留在正文里：text/note 字段直接错位。
const NOTE_LABELS = '想法|笔记|点评|评论|批注'
const HIGHLIGHT_LABELS = '原文|划线|摘录|高亮'
const NOTE_LINE = new RegExp(
  `^(?:【\\s*(?:${NOTE_LABELS})\\s*】|(?:${NOTE_LABELS}|note|thoughts?)\\s*[:：])\\s*(.*)$`,
  'i',
)
const HIGHLIGHT_PREFIX = new RegExp(
  `^(?:【\\s*(?:${HIGHLIGHT_LABELS})\\s*】|(?:${HIGHLIGHT_LABELS}|highlight|quote)\\s*[:：])\\s*`,
  'i',
)
const MD_HEADING = /^#{1,6}\s+(.+)$/
const MARKER_HEADING = /^[◆◇]\s*(.+)$/
const BRACKET_HEADING = /^【(.+?)】$/
const CN_CHAPTER = /^第\s*[一二三四五六七八九十百千零两0-9０-９]+\s*[章节回部卷篇]/
const CN_SECTION = /^[一二三四五六七八九十]+、/
const SPECIAL_HEADING = /^(?:序言?|自序|前言|引言|导言|后记|尾声|结语|附录|致谢|译后记)(?:\s*[:：].*)?$/
/**
 * 英文章节标题必须带「完整的数字 / 大写罗马数字 token」，且后面紧跟分隔或行尾。
 * 旧的 `[\divxlc]` 只要求关键词后首个字符命中，`Part in the beginning…`、`Section c is about…`
 * 这类普通划线会被整行当成章节标题，正文就此丢失。
 */
const EN_CHAPTER =
  /^(?:[Cc]hapter|[Pp]art|[Ss]ection)\s+(?:\d{1,4}|[IVXLCDM]{1,7})\b(?:\s|[:：.、·—–-]|$)/
const UI_LINE = /^(?:微信读书(?:笔记|摘录)?|导出时间|阅读时间|阅读时长|阅读进度|笔记数|书评数)/
/**
 * 只把「确实带年月日/时间结构」的整行当元信息。
 * 旧的 `^[\d\s年月日:：/\-.,，]+$` 会把任何纯数字/数字标点行（`2024`、`3.14`、表格里的数字行）
 * 一并 continue 掉：既不进 textLines 也不触发 flush，用户的划线就这样被无痕删除。
 */
const DATE_ONLY =
  /^(?:\d{4}\s*[-/.]\s*\d{1,2}(?:\s*[-/.]\s*\d{1,2})?|\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?)?|\d{1,2}\s*月\s*\d{1,2}\s*日|\d{1,2}:\d{2}(?::\d{2})?)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/
const HTML_HINT = /<(?:!doctype|html|body|head|p|div|span|h[1-6]|br|section|article|li|blockquote|table|tr|td)\b/i

const BLOCK_END =
  /<\/(?:p|div|section|article|blockquote|li|ul|ol|h[1-6]|tr|td|th|table|header|footer|main|figure|figcaption)\s*>/gi

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/** 解码代码要点。 */
function decodeCodePoint(value: number): string {
  // 越界值统一替换为 U+FFFD，而不是静默删字符：删掉会让文本悄悄变短，
  // 替换符至少能让人看出这里解码失败。
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return '\ufffd'
  // 孤立代理项写进 SQLite/JSON 会变成非法字符串。
  if (value >= 0xd800 && value <= 0xdfff) return '\ufffd'
  return String.fromCodePoint(value)
}

/**
 * 单次扫描解码 HTML 实体。
 *
 * 之前是一串 `replace` 链，`&amp;` 排在 `&lt;` 前面，导致 `&amp;lt;` 被二次解码成 `<`；
 * 而且解码发生在 `<[^>]+>` 剥离之后，`&lt;script&gt;` 会在结果里还原成真标签，
 * 写进库后再被渲染/导出就是存储型 XSS 的入口。合并成一次扫描后，解码结果不会再被当作实体，
 * 顺序问题也一并消失。
 */
function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      return decodeCodePoint(code)
    }
    const named = NAMED_ENTITIES[body.toLowerCase()]
    return named ?? match
  })
}

/** 去掉标签但保留块级边界，让 HTML 导出和纯文本导出走同一套解析。 */
export function stripHtmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<br\s*\/?>/gi, '\n')
      // HTML 的标题标签没有固定文案，转成微信读书常用的 ◆ 标记后仍能识别为章节。
      .replace(
        /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]\s*>/gi,
        (_match, content: string) => `\n◆ ${content.replace(/<[^>]+>/g, '').trim()}\n`,
      )
      .replace(BLOCK_END, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
}

/** 清理标题。 */
function cleanTitle(value: string): string {
  return value.trim().replace(/^《(.+)》$/, '$1').trim()
}

/** 规范化空白。 */
function normalizeSpace(value: string): string {
  return value.replace(/[\s　]+/g, ' ').trim()
}

/** 从 Markdown 行中提取标题文本。 */
function headingText(line: string): string {
  const hash = line.match(MD_HEADING)
  if (hash) return (hash[1] ?? '').trim()
  const marker = line.match(MARKER_HEADING)
  if (marker) return (marker[1] ?? '').trim()
  const bracket = line.match(BRACKET_HEADING)
  if (bracket) return (bracket[1] ?? '').trim()
  if (CN_CHAPTER.test(line) || CN_SECTION.test(line) || EN_CHAPTER.test(line) || SPECIAL_HEADING.test(line)) {
    return line
  }
  return ''
}

/**
 * 微信读书没有官方导出 API，这里兼容「复制笔记」和 HTML 导出两种常见文本形态。
 * 书名、作者是全书共用元信息；章节标题写入 location，方便导入后回溯。
 */
export function parseWechatReadingNotes(input: string, fallbackTitle = DEFAULT_TITLE): HighlightEntry[] {
  const source = HTML_HINT.test(input) ? stripHtmlToText(input) : input
  const lines = source.replace(/^\ufeff/, '').replace(/\u200b/g, '').replace(/\r\n?/g, '\n').split('\n')

  const entries: HighlightEntry[] = []
  let title = ''
  let author = ''
  let section = ''
  let textLines: string[] = []
  let noteLines: string[] = []
  let noteStarted = false
  let pendingBlank = false

  /** 将当前笔记行收尾为微信读书笔记条目。 */
  const flush = (): void => {
    const text = normalizeSpace(textLines.join(' '))
    const note = normalizeSpace(noteLines.join(' '))
    textLines = []
    noteLines = []
    noteStarted = false
    if (!text && !note) return
    entries.push({
      title: title || fallbackTitle,
      author,
      text,
      note,
      tags: [],
      location: section,
      url: '',
    })
  }

  for (const rawLine of lines) {
    const line = rawLine.trim().replace(/^>\s*/, '').trim()
    if (!line) {
      pendingBlank = true
      continue
    }
    if (UI_LINE.test(line) || DATE_ONLY.test(line)) continue

    const combined = line.match(TITLE_WITH_AUTHOR)
    if (combined) {
      flush()
      if (!title) title = cleanTitle(combined[1] ?? '')
      if (!author) author = (combined[2] ?? '').trim()
      continue
    }
    const bracketTitle = line.match(TITLE_BRACKETS)
    if (bracketTitle) {
      flush()
      if (!title) title = cleanTitle(bracketTitle[1] ?? '')
      continue
    }
    const explicitTitle = line.match(TITLE_LINE)
    if (explicitTitle) {
      flush()
      if (!title) title = cleanTitle(explicitTitle[1] ?? '')
      continue
    }
    const authorLine = line.match(AUTHOR_LINE)
    if (authorLine) {
      flush()
      if (!author) author = (authorLine[1] ?? '').trim()
      continue
    }

    const note = line.match(NOTE_LINE)
    if (note) {
      pendingBlank = false
      noteStarted = true
      const content = (note[1] ?? '').trim()
      if (content) noteLines.push(content)
      continue
    }

    const heading = headingText(line)
    if (heading) {
      flush()
      pendingBlank = false
      section = heading
      continue
    }

    // 「想法：」之后的续行（`<br>` 折行、纯文本多行）都算上一条笔记，
    // 直到遇到空行、章节标题或新的划线前缀「原文：」为止。
    // 只接管第一行的写法会把第二行当成新划线的原文，把一条多行笔记拆成两条。
    if (noteStarted && !pendingBlank && !HIGHLIGHT_PREFIX.test(line)) {
      noteLines.push(line)
      continue
    }
    if (pendingBlank) {
      flush()
      pendingBlank = false
    }
    if (noteStarted) flush()

    const text = line.replace(HIGHLIGHT_PREFIX, '').replace(/^[·•●○▸►▶■□▪]\s+/, '').trim()
    if (text) textLines.push(text)
  }
  flush()

  // 书名/作者可能出现在划线之后，统一回填到本书的所有条目。
  if (title) for (const entry of entries) entry.title = title
  if (author) for (const entry of entries) if (!entry.author) entry.author = author

  // 只折叠**连续**重复的条目（导出里同一个块被原样重复粘贴时才会出现）。
  // 全局去重会删掉合法的重复划线：同一句话在不同阅读轮次被划线，微信读书的「笔记数」里算两次，
  // 这里无声合并后导入条数就对不上了，用户也无从察觉。
  return entries.filter((entry, index) => {
    const previous = entries[index - 1]
    if (!previous) return true
    return !(
      previous.title === entry.title &&
      previous.author === entry.author &&
      previous.text === entry.text &&
      previous.note === entry.note &&
      previous.location === entry.location
    )
  })
}
