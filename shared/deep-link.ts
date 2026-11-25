export interface DeepLinkTarget {
  bookId: string
  chapterId: string | null
  quote: string | null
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
  const bookId = decodeSegment(segments[0])
  if (!bookId) return null
  let chapterId = segments[1] === 'chapter' ? decodeSegment(segments[2]) : null
  if (!chapterId) chapterId = url.searchParams.get('chapter')
  const quote = url.searchParams.get('quote')
  return {
    bookId,
    chapterId: chapterId || null,
    quote: quote?.trim() || null,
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
