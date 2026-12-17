export interface HighlightEntry {
  title: string
  author: string
  text: string
  note: string
  /** 同一段划线在导出里重复出现、且各自带了不同备注时，后来条目的备注放这里（`note` 保留首次出现的值）。 */
  extraNotes?: string[]
  tags: string[]
  location: string
  url: string
}

/** 划线的全部备注（`note` + 合并来的 `extraNotes`），导入时拼进笔记正文。 */
export function noteBody(entry: HighlightEntry): string {
  return [entry.note, ...(entry.extraNotes ?? [])].filter(Boolean).join('\n\n')
}

export interface HighlightGroup {
  title: string
  author: string
  entries: HighlightEntry[]
}

/** 解析CSV。 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index++
        } else {
          quoted = false
        }
      } else if (char === '\r') {
        // 双引号字段里的 CRLF / CR 统一成 \n：否则备注里的控制字符会原样写进 SQLite 再显示到界面上。
        if (text[index + 1] === '\n') index++
        field += '\n'
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      // 经典 Mac / 部分老导出工具只用 \r 换行；只认 \n 会把整份 CSV 当成一行。
      if (char === '\r' && text[index + 1] === '\n') index++
      row.push(field)
      if (row.some((cell) => cell.trim())) rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }
  row.push(field)
  if (row.some((cell) => cell.trim())) rows.push(row)
  return rows
}

/** 规范化头部。 */
function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/^﻿/, '').replace(/\s+/g, ' ')
}

/** 安全读取 CSV 行中指定列的值。 */
function valueAt(row: string[], index: number): string {
  return index >= 0 ? (row[index] ?? '').trim() : ''
}

/** 拆分标签。 */
function splitTags(value: string): string[] {
  return [...new Set(value.split(/[,;，；]/).map((tag) => tag.trim()).filter(Boolean))]
}

/** 解析ReadwiseCSV。 */
function parseReadwiseCsv(text: string): HighlightEntry[] {
  const rows = parseCsv(text)
  if (rows.length < 2) return []
  const headers = rows[0]!.map(normalizeHeader)
  /** 查找 CSV 表头中首个匹配列名的索引。 */
  const indexOf = (...names: string[]): number => headers.findIndex((header) => names.includes(header))
  // 别名覆盖 Readwise 网页端导出的 "Highlighted text (original)" 与 "Start Location" 一类新表头。
  const titleIndex = indexOf('title', 'book title', 'book', '书名', '标题')
  const authorIndex = indexOf('author', 'book author', '作者')
  const highlightIndex = indexOf(
    'highlight',
    'text',
    'content',
    'highlighted text',
    'highlighted text (original)',
    '划线',
    '内容',
  )
  const noteIndex = indexOf('note', 'notes', 'note (original)', '备注', '笔记')
  const tagsIndex = indexOf('tags', 'tag', '标签')
  const locationIndex = indexOf('location', 'start location', 'page', '位置', '页码')
  const urlIndex = indexOf('url', 'source', 'highlight url', '链接')
  if (highlightIndex < 0 || titleIndex < 0) return []
  const entries: HighlightEntry[] = []
  for (const row of rows.slice(1)) {
    const title = valueAt(row, titleIndex)
    const highlight = valueAt(row, highlightIndex)
    if (!title || !highlight) continue
    entries.push({
      title,
      author: valueAt(row, authorIndex),
      text: highlight,
      note: valueAt(row, noteIndex),
      tags: splitTags(valueAt(row, tagsIndex)),
      location: valueAt(row, locationIndex),
      url: valueAt(row, urlIndex),
    })
  }
  return entries
}

/** 解析 Kindle 高亮摘录文件。 */
function parseKindle(text: string, fallbackTitle: string): HighlightEntry[] {
  const normalized = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  const blocks = normalized.split(/\n={5,}\n/).map((block) => block.trim()).filter(Boolean)
  const entries: HighlightEntry[] = []
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trim())
    if (lines.length < 2) continue
    const titleLine = lines[0] ?? ''
    // 元信息行永远在标题行之后：标题是「书名(作者)」，很容易命中 note/笔记/位置 这类关键词，
    // 一旦把标题当成元信息行，划线会被误判成「想法」、正文起点也会算错。所以从 lines[1] 开始找。
    const metaFrom = (pattern: RegExp): number => {
      const index = lines.findIndex((line, lineIndex) => lineIndex > 0 && pattern.test(line))
      return index
    }
    const metaIndex =
      (() => {
        const kind = metaFrom(/highlight|note|bookmark|划线|标注|笔记|书签/i)
        if (kind > 0) return kind
        const location = metaFrom(/位置|location|page|第\s*#?\d/i)
        return location > 0 ? location : 1
      })()
    const meta = lines[metaIndex] ?? ''
    // 前缀贪婪 + 作者只取最后一组括号：标题本身常带括号（`Sapiens (A Brief History…) (作者)`），
    // 惰性匹配会把中间的括号内容也算进作者，污染分组与去重 key。
    const titleMatch = titleLine.match(/^(.*)\s*\(([^()]*)\)\s*$/)
    const title = (titleMatch?.[1] ?? titleLine).trim() || fallbackTitle
    const author = titleMatch?.[2]?.trim() ?? ''
    const location = meta.match(/(?:位置|location|page|第)\s*#?\s*([0-9]+(?:[-–][0-9]+)?)/i)?.[1] ?? ''
    const bodyStart = Math.max(
      metaIndex + 1,
      lines.findIndex((line) => line === '') + 1,
      1,
    )
    const body = lines.slice(bodyStart).join('\n').trim()
    if (!body) continue
    const isNote = /note|笔记/i.test(meta) && !/highlight|划线/i.test(meta)
    entries.push({
      title,
      author,
      text: isNote ? '' : body,
      note: isNote ? body : '',
      tags: [],
      location,
      url: '',
    })
  }
  return entries
}

/**
 * 自动识别 Readwise CSV 和 Kindle My Clippings.txt。
 * 文件名后缀/表头特征只能给出「先试哪个」，选错时（My Clippings 被改名成 .csv、
 * 表头是没覆盖到的别名）不能直接返回空：主解析为空就换另一个解析器再试一次。
 */
export function parseHighlightsFile(text: string, filename: string): HighlightEntry[] {
  const clean = text.replace(/^﻿/, '')
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? ''
  const isCsv = /\.csv$/i.test(filename) || (firstLine.includes(',') && /highlight|title|author|book/i.test(firstLine))
  const fallbackTitle = filename.replace(/\.(?:txt|csv)$/i, '')
  const primary = isCsv ? parseReadwiseCsv(clean) : parseKindle(clean, fallbackTitle)
  const parsed = primary.length > 0 ? primary : isCsv ? parseKindle(clean, fallbackTitle) : parseReadwiseCsv(clean)
  return mergeDuplicates(parsed)
}

/** 同一本书同一段划线重复出现时，把后来条目的备注/标签/链接合并进已保留的那条，而不是整条丢掉。 */
function mergeDuplicates(entries: HighlightEntry[]): HighlightEntry[] {
  const seen = new Map<string, HighlightEntry>()
  for (const entry of entries) {
    if (!entry.text && !entry.note) continue
    const key = dedupeKey(entry)
    const existing = seen.get(key)
    if (!existing) {
      seen.set(key, { ...entry, tags: [...entry.tags] })
      continue
    }
    mergeNote(existing, entry.note)
    existing.tags = [...new Set([...existing.tags, ...entry.tags])]
    if (!existing.url) existing.url = entry.url
    if (!existing.location) existing.location = entry.location
    if (!existing.text) existing.text = entry.text
  }
  return [...seen.values()]
}

/**
 * 备注合并：首条为空就补上；首条已有备注且与后来者不同，就放进 `extraNotes` 而不是丢掉。
 * 直接覆盖或直接丢弃都会让用户在某次重新导出里编辑过的备注凭空消失。
 */
function mergeNote(target: HighlightEntry, incoming: string): void {
  if (!incoming) return
  if (!target.note) {
    target.note = incoming
    return
  }
  if (target.note === incoming || target.note.includes(incoming)) return
  const extras = target.extraNotes ?? (target.extraNotes = [])
  if (!extras.includes(incoming)) extras.push(incoming)
}

/**
 * 缺 location 的导出（部分工具不写位置列）里，同书同文的短划线可能对应不同备注，
 * 这时把 note 也算作 key，避免误合并。
 */
function dedupeKey(entry: HighlightEntry): string {
  const body = entry.text || entry.note
  const extra = entry.location ? '' : entry.note
  return [entry.title, entry.author, body, entry.location, extra].join('\u0000')
}

/** 分组高亮。 */
export function groupHighlights(entries: HighlightEntry[]): HighlightGroup[] {
  const groups = new Map<string, HighlightGroup>()
  for (const entry of entries) {
    const key = `${entry.title}\u0000${entry.author}`
    const group = groups.get(key) ?? { title: entry.title, author: entry.author, entries: [] }
    group.entries.push(entry)
    groups.set(key, group)
  }
  return [...groups.values()]
}
