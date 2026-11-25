export interface DeepLinkTarget {
  bookId: string
  chapterId: string | null
  quote: string | null
}

/**
 * 深链来自系统外部（浏览器地址栏、其他应用、启动参数），其中的 id 与 quote
 * 都是不可信输入：`decodeURIComponent` 可以把 `%00` 解成控制字符、把 `%2F` 解成 `/`，
 * quote 也不自带长度边界。这里与 `parseCaptureLink` 采用同一套截断标准，
 * 避免无上限的外部文本经 `app:deep-link` 进入 SQLite 与索引。
 */
const MAX_DEEP_LINK_ID_LENGTH = 200
const MAX_DEEP_LINK_QUOTE_LENGTH = 20_000

/** 去掉 C0 控制字符与 DEL：合法 id / 引文里不会出现，留着只会污染查询与展示。 */
function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, '')
}

/** id 校验：控制字符一律丢弃，超长视为非法（截断会指向不存在的书，宁可整条链接作废）。 */
function sanitizeId(value: string | null): string | null {
  if (!value) return null
  const text = stripControlChars(value).trim()
  return text && text.length <= MAX_DEEP_LINK_ID_LENGTH ? text : null
}

/** quote 只用于滚动定位，超长部分直接截断，不影响打开书籍。 */
function sanitizeQuote(value: string | null): string | null {
  if (!value) return null
  const text = stripControlChars(value).replace(/[ \t]+/g, ' ').trim()
  return text ? text.slice(0, MAX_DEEP_LINK_QUOTE_LENGTH) : null
}

/**
 * 外部链接里的路径段可能带非法百分号编码（如 `%zz`、`%E4%2`）。
 * `new URL` 不会拒绝这类地址，`decodeURIComponent` 却会抛 URIError，
 * 而调用方在 `open-url` / 启动参数里同步调用本模块，异常会让主进程直接退出。
 * 因此解码失败时返回 null，由调用方把整条链接当作无效链接丢弃。
 */
function decodeSegment(segment: string | undefined): string | null {
  if (!segment) return null
  try {
    return decodeURIComponent(segment) || null
  } catch {
    return null
  }
}

/**
 * 支持：
 * thinread://book/<bookId>/chapter/<chapterId>?quote=...
 * thinread://book/<bookId>?chapter=<chapterId>&quote=...
 */
export function parseDeepLink(raw: string): DeepLinkTarget | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'thinread:' || url.hostname !== 'book') return null
  const segments = url.pathname.split('/').filter(Boolean)
  const bookId = sanitizeId(decodeSegment(segments[0]))
  if (!bookId) return null
  const chapterId =
    sanitizeId(segments[1] === 'chapter' ? decodeSegment(segments[2]) : null) ??
    sanitizeId(url.searchParams.get('chapter'))
  return {
    bookId,
    chapterId,
    quote: sanitizeQuote(url.searchParams.get('quote')),
  }
}


export interface CaptureLinkTarget {
  url: string
  title: string
  selection: string | null
}

/**
 * 浏览器扩展使用：
 * thinread://capture?url=<页面地址>&title=<标题>&selection=<选中文字>
 */
export function parseCaptureLink(raw: string): CaptureLinkTarget | null {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  if (parsed.protocol !== 'thinread:' || parsed.hostname !== 'capture') return null
  const pageUrl = parsed.searchParams.get('url')?.trim() ?? ''
  if (!/^https?:\/\//i.test(pageUrl)) return null
  const title = (parsed.searchParams.get('title') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
  const selection = (parsed.searchParams.get('selection') ?? '').trim().slice(0, 20_000)
  return {
    url: pageUrl,
    title: title || pageUrl,
    selection: selection || null,
  }
}
