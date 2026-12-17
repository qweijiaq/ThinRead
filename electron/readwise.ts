import { logWarn } from './logger.js'
import type { HighlightEntry } from './parsers/highlights.js'

interface ReadwiseHighlight {
  text?: unknown
  note?: unknown
  tags?: unknown
  location?: unknown
  highlighted_at?: unknown
}

interface ReadwiseBook {
  title?: unknown
  author?: unknown
  readable_title?: unknown
  highlights?: unknown
}

interface ReadwiseExport {
  results?: unknown
  nextPageCursor?: unknown
}

const V2_ENDPOINT = 'https://readwise.io/api/v2/export/'
const READER_LIST_ENDPOINT = 'https://readwise.io/api/v3/list/'
const MAX_PAGES = 20

/** 安全提取非空字符串值。 */
function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
}

/** 将 Readwise 书籍与摘录合并映射为高亮条目。 */
function mapBooks(books: ReadwiseBook[], entries: HighlightEntry[]): void {
  for (const book of books) {
    const title = stringValue(book.title) || stringValue(book.readable_title)
    if (!title) continue
    const author = stringValue(book.author)
    const highlights = Array.isArray(book.highlights) ? (book.highlights as ReadwiseHighlight[]) : []
    for (const highlight of highlights) {
      const text = stringValue(highlight.text)
      const note = stringValue(highlight.note)
      if (!text && !note) continue
      const tags = Array.isArray(highlight.tags)
        ? highlight.tags
            .map((tag) =>
              tag && typeof tag === 'object' && 'name' in tag
                ? stringValue((tag as { name?: unknown }).name)
                : stringValue(tag),
            )
            .filter(Boolean)
        : []
      entries.push({
        title,
        author,
        text,
        note,
        tags,
        location: stringValue(highlight.location),
        url: '',
      })
    }
  }
}

interface ReaderDocument {
  id?: unknown
  title?: unknown
  author?: unknown
  category?: unknown
  parent_id?: unknown
  notes?: unknown
  note?: unknown
  summary?: unknown
  html_content?: unknown
  source_url?: unknown
  url?: unknown
  tags?: unknown
}

interface ReaderList {
  results?: unknown
  nextPageCursor?: unknown
}

/** 规范化 Readwise Reader 标签列表。 */
function readerTags(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.values(value as Record<string, unknown>)
      : []
  return values
    .map((tag) => {
      if (typeof tag === 'string') return tag.trim()
      if (tag && typeof tag === 'object') {
        const item = tag as { name?: unknown; key?: unknown }
        return stringValue(item.name) || stringValue(item.key)
      }
      return ''
    })
    .filter(Boolean)
}

/**
 * Reader 的 `html_content`/`summary` 是排过版的正文，段落之间是 `<p>`/`<br>`。
 *
 * 旧实现先把 `<br>` 换成 `\n`，紧接着 `\s+ → ' '` 又把换行压回空格，
 * 于是第一次替换完全是死逻辑，段落边界（以及笔记里的分段）永远留不下来。
 * 现在按块级标签切行、只折叠行内空白，最后把 3 个以上连续换行压成 2 个。
 */
function plainText(value: unknown): string {
  return stringValue(value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|blockquote|li|ul|ol|h[1-6]|tr|table)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .split('\n')
    // 已经按行切开，这一层只会折叠行内空白（含 \r、制表符），换行本身留着。
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Reader 把划线和笔记作为 category=highlight/note 的文档返回，用 parent_id 关联原书。 */
export function mapReaderDocuments(documents: ReaderDocument[], entries: HighlightEntry[]): void {
  const byId = new Map<string, ReaderDocument>()
  for (const document of documents) {
    const id = stringValue(document.id)
    if (id) byId.set(id, document)
  }
  for (const document of documents) {
    const category = stringValue(document.category)
    if (category !== 'highlight' && category !== 'note') continue
    const parentId = stringValue(document.parent_id)
    const parent = parentId ? byId.get(parentId) : undefined
    const title =
      stringValue(parent?.title) ||
      stringValue(document.title) ||
      stringValue(document.source_url) ||
      stringValue(document.url) ||
      'Readwise Reader'
    const author = stringValue(parent?.author)
    const highlight = plainText(document.title)
    const note = plainText(document.notes) || plainText(document.note)
    const body = plainText(document.html_content) || plainText(document.summary)
    // Reader 的 highlight 文档正文就在 title 里，且通常没有 html_content/summary：
    // 高亮文本恰好等于书名（或 parent 未命中、title 回退成高亮文本）时，不能把它当成
    // “title 与高亮重复”丢掉，否则这条真实划线会整条消失。
    // 兜底顺序：正文没有内容时仍用高亮本身，宁可和书名重复，也不静默丢掉一条划线。
    const text = highlight && highlight !== title ? highlight : body || highlight
    if (!text && !note) continue
    entries.push({
      title,
      author,
      text,
      note,
      tags: readerTags(document.tags),
      location: '',
      url: stringValue(document.source_url) || stringValue(document.url),
    })
  }
}

/** 获取阅读器文档。 */
async function fetchReaderDocuments(token: string): Promise<ReaderDocument[]> {
  const documents: ReaderDocument[] = []
  const seenIds = new Set<string>()
  const seenCursors = new Set<string>()
  let cursor = ''
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ limit: '1000' })
    if (cursor) query.set('pageCursor', cursor)
    const payload = (await fetchJson(`${READER_LIST_ENDPOINT}?${query.toString()}`, token)) as ReaderList | unknown[]
    const results = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.results)
        ? (payload.results as ReaderDocument[])
        : []
    for (const document of results as ReaderDocument[]) {
      // 同一页被重复返回时（游标失效）不能让文档进结果两次：20 页 × 1000 条重复既浪费内存，也让计数虚高。
      const id = stringValue(document.id)
      if (id) {
        if (seenIds.has(id)) continue
        seenIds.add(id)
      }
      documents.push(document)
    }
    const next = Array.isArray(payload) ? '' : stringValue((payload as ReaderList).nextPageCursor)
    if (!next) break
    if (next === cursor || seenCursors.has(next)) {
      // 游标没有推进：服务端没认这个分页参数（或忽略了我们传的值），继续翻页只会反复拿到第一页。
      logWarn('readwise', 'Reader 接口的翻页游标没有推进，已停止翻页并保留已取到的条目', { page })
      break
    }
    seenCursors.add(next)
    cursor = next
  }
  return documents
}

/** 获取JSON。 */
async function fetchJson(url: string, token: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      Authorization: `Token ${token.trim()}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(60_000),
  }).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Readwise 同步失败：${detail}`)
  })
  if (!response.ok) {
    throw new Error(`Readwise 同步失败：HTTP ${response.status}（请检查 Token）`)
  }
  try {
    return await response.json()
  } catch {
    // 200 但 body 不是 JSON：网关错误页、限流页、登录页都可能这样返回。
    // 原来会把 `SyntaxError: Unexpected token '<'` 原样透给用户，看起来与 Token/网络毫无关系。
    throw new Error(`Readwise 同步失败：服务返回的不是合法 JSON（可能是网关错误页或限流页），请稍后重试。`)
  }
}

/** 获取经典条目。 */
async function fetchClassicEntries(token: string): Promise<HighlightEntry[]> {
  const entries: HighlightEntry[] = []
  let cursor = ''
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = cursor ? `${V2_ENDPOINT}?pageCursor=${encodeURIComponent(cursor)}` : V2_ENDPOINT
    const payload = (await fetchJson(url, token)) as ReadwiseExport
    const books = Array.isArray(payload.results) ? (payload.results as ReadwiseBook[]) : []
    mapBooks(books, entries)
    cursor = stringValue(payload.nextPageCursor)
    if (!cursor) break
  }
  return entries
}

/** 获取阅读器条目。 */
async function fetchReaderEntries(token: string): Promise<HighlightEntry[]> {
  const entries: HighlightEntry[] = []
  mapReaderDocuments(await fetchReaderDocuments(token), entries)
  return entries
}

/** 从错误对象中提取可读失败信息。 */
function failureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Readwise 同步失败：/, '')
}

/** 同一来源内的完全重复：位置/链接也算，两条位置不同的相同文本是两条真实划线。 */
function exactKey(entry: HighlightEntry): string {
  return [entry.title, entry.author, entry.text, entry.note, entry.location, entry.url].join('\u0000')
}

/**
 * 跨来源比对时只看「书名 + 正文 + 笔记」：v2 导出与 Reader 文档的 location 语义本来就不同，
 * 作者字段也常常只有一边有（Reader 的 parent 文档可能缺 author），放进 key 会让同一条划线重复导入。
 */
function contentKey(entry: HighlightEntry): string {
  return [entry.title, entry.text, entry.note].join('\u0000')
}

/** 可选字段（作者 / 位置 / 链接）只要有一边缺失就当作同一条，两边都有且不同才算两条。 */
function compatible(left: string, right: string): boolean {
  const a = left.trim()
  const b = right.trim()
  return a === b || a === '' || b === ''
}

/** 去除重复的高亮条目。 */
function dedupeEntries(entries: HighlightEntry[]): HighlightEntry[] {
  const seen = new Set<string>()
  const result: HighlightEntry[] = []
  for (const entry of entries) {
    const key = exactKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(entry)
  }
  return result
}

/**
 * 合并 v2 导出与 Reader 两条来源。
 *
 * 旧实现只按「书名 + 作者 + 正文 + 笔记」去重：同一本书里内容相同但位置不同的两条划线
 * （同一句格言出现在不同章节、或 text 为空而 note 相同的两条批注）会被合并成一条，静默丢数据。
 * 现在只有「位置相同或有一方没有位置」时才认为是同一条。
 */
function mergeHighlightSources(classic: HighlightEntry[], reader: HighlightEntry[]): HighlightEntry[] {
  const merged = dedupeEntries(classic)
  const byContent = new Map<string, HighlightEntry[]>()
  for (const entry of merged) {
    const key = contentKey(entry)
    const bucket = byContent.get(key)
    if (bucket) bucket.push(entry)
    else byContent.set(key, [entry])
  }
  /** 判断两条高亮是否指向同一来源位置。 */
  const sameEntry = (candidate: HighlightEntry, entry: HighlightEntry): boolean =>
    compatible(candidate.author, entry.author) &&
    compatible(candidate.location, entry.location) &&
    compatible(candidate.url, entry.url)
  for (const entry of dedupeEntries(reader)) {
    const key = contentKey(entry)
    const bucket = byContent.get(key)
    if (bucket?.some((candidate) => sameEntry(candidate, entry))) continue
    merged.push(entry)
    if (bucket) bucket.push(entry)
    else byContent.set(key, [entry])
  }
  return merged
}

/** v2 导出和 Reader v3 的权限相互独立：两者都尝试，任一可用就合并。 */
export async function fetchReadwiseEntries(token: string): Promise<HighlightEntry[]> {
  if (!token.trim()) throw new Error('还没有配置 Readwise API Token。')

  const [classic, reader] = await Promise.allSettled([fetchClassicEntries(token), fetchReaderEntries(token)])
  if (classic.status === 'rejected' && reader.status === 'rejected') {
    throw new Error(
      `Readwise 同步失败：常规划线和 Reader 接口都不可用（${failureMessage(classic.reason)}；${failureMessage(reader.reason)}）。请检查 Token 权限，或改用 Readwise CSV 导出后手动导入。`,
    )
  }

  return mergeHighlightSources(
    classic.status === 'fulfilled' ? classic.value : [],
    reader.status === 'fulfilled' ? reader.value : [],
  )
}
