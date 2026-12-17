import * as cheerio from 'cheerio'

import type { NewChapter } from '../db.js'
import { htmlToText } from '../html.js'
import { chaptersFromHtml, splitTextIntoChapters, type ChapterSplitOptions } from './text-book.js'
import { decodeWithCharset } from './text-encoding.js'

const MAX_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = 25_000
const MAX_IMAGES = 20
const MAX_IMAGE_BYTES = 3 * 1024 * 1024
const MAX_IMAGE_TOTAL = 12 * 1024 * 1024

/** 解析 IPv4 地址为数值段。 */
function parseIpv4(host: string): number[] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const bytes: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value > 255) return null
    bytes.push(value)
  }
  return bytes
}

/** 把 IPv6 字面量展开成 8 个 16 位分组；含点分 IPv4 尾巴的映射地址也支持。 */
function parseIpv6(raw: string): number[] | null {
  let text = raw.trim().toLowerCase()
  const ipv4Tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(text)
  if (ipv4Tail) {
    const v4 = parseIpv4(ipv4Tail[1]!)
    if (!v4) return null
    const high = ((v4[0]! << 8) | v4[1]!).toString(16)
    const low = ((v4[2]! << 8) | v4[3]!).toString(16)
    text = `${text.slice(0, ipv4Tail.index)}${high}:${low}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - head.length - tail.length
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail]
  if (groups.length !== 8) return null
  const words: number[] = []
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null
    words.push(parseInt(group, 16))
  }
  return words
}

/** 判断 IPv4 地址是否属于私有网段。 */
function isPrivateIpv4(bytes: number[]): boolean {
  const [a, b] = bytes
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b! >= 16 && b! <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b! >= 64 && b! <= 127) return true
  return false
}

/** 判断 IPv6 地址是否属于私有网段。 */
function isPrivateIpv6(words: number[]): boolean {
  const leadingZero = words.slice(0, 7).every((word) => word === 0)
  // ::1 回环、:: 未指定
  if (leadingZero && (words[7] === 0 || words[7] === 1)) return true
  // IPv4 映射 / 兼容地址：::ffff:a.b.c.d、::a.b.c.d
  if (words.slice(0, 5).every((word) => word === 0) && (words[5] === 0 || words[5] === 0xffff)) {
    return isPrivateIpv4([words[6]! >> 8, words[6]! & 0xff, words[7]! >> 8, words[7]! & 0xff])
  }
  if ((words[0]! & 0xfe00) === 0xfc00) return true // fc00::/7 唯一本地地址
  if ((words[0]! & 0xffc0) === 0xfe80) return true // fe80::/10 链路本地
  if ((words[0]! & 0xff00) === 0xff00) return true // ff00::/8 组播
  return false
}

/** 校验 URL 可抓取且不指向私有地址。 */
function assertFetchableUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error('网址格式不正确，请填写完整的 http:// 或 https:// 地址。')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http:// 或 https:// 网页。')
  }
  // URL.hostname 对 IPv6 字面量带方括号（[::1]），必须去掉才能逐段比对。
  const host = url.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '')
  const ipv6 = host.includes(':') ? parseIpv6(host) : null
  const ipv4 = ipv6 ? null : parseIpv4(host)
  const privateHost =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    (ipv6 ? isPrivateIpv6(ipv6) : false) ||
    (ipv4 ? isPrivateIpv4(ipv4) : false)
  if (privateHost) throw new Error('出于安全考虑，不能导入本机或局域网地址。')
  return url
}

const MAX_REDIRECTS = 5

/**
 * 手动跟随重定向，每一跳都重新校验目标地址。
 * `redirect: 'follow'` 由网络层直接跟走，公网页面 302 到 127.0.0.1 / 169.254.169.254 会绕过上面的校验。
 */
async function fetchWithoutPrivateRedirect(url: URL, init: RequestInit): Promise<Response> {
  let target = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(target, { ...init, redirect: 'manual' })
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => undefined)
      target = assertFetchableUrl(new URL(location, target).toString())
      continue
    }
    assertFetchableUrl(response.url || target.toString())
    return response
  }
  throw new Error('网页跳转次数过多，已停止抓取。')
}

/**
 * 从 `Content-Type` 或 HTML 头部 `<meta charset>` 里取字符集。
 * 中文小说站/旧站大量用 GBK/GB2312/Big5，一律按 UTF-8 解会得到整本乱码且没有任何提示。
 */
function sniffCharset(contentType: string, head: Uint8Array): string {
  const declared = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]
  if (declared) return declared
  // 头部按 latin1 读：这一步只为找出 ASCII 的 meta 标签，不需要正确解码正文。
  const text = new TextDecoder('latin1').decode(head)
  return /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(text)?.[1] ?? ''
}

/**
 * 按字节上限流式读取响应体：`response.text()` 会先把整个响应缓冲进内存，
 * 恶意/异常服务器不报 content-length 时能把主进程内存打满。超限立刻 cancel。
 */
async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  /** 构造网页内容超限错误。 */
  const tooLarge = (): Error => new Error('网页内容超过 8MB，暂不导入。')
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > maxBytes) throw tooLarge()
    return bytes
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw tooLarge()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

/** 尝试多个选择器读取网页 meta 内容。 */
function metaContent($: cheerio.CheerioAPI, selectors: string[]): string {
  for (const selector of selectors) {
    const value = $(selector).first().attr('content')?.trim()
    if (value) return value
  }
  return ''
}

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])
/** 懒加载属性即使不参与渲染，也可能被渲染层再次拿去发外链请求，必须一并清掉。 */
const LAZY_IMAGE_ATTRS = ['srcset', 'data-src', 'data-original', 'data-lazy-src', 'data-actualsrc', 'data-url', 'loading']

/**
 * 把正文里的远程图片下载成 data URL，避免 Reader 的 CSP 拦截外链。
 * 单张和总量都有限制；失败的图片直接移除，不留坏图。
 */
export async function inlineRemoteImages(html: string, baseUrl: string): Promise<string> {
  const $ = cheerio.load(`<div id="__content">${html}</div>`)
  const root = $('#__content')
  const found = root.find('img').toArray()
  // 超出配额的图片不会进入下载队列：留着原始远程 src，在 Reader 的 CSP 下必然渲染成坏图，
  // 所以按「失败的图片直接移除」的同一口径删掉，而不是留在正文里。
  for (const extra of found.slice(MAX_IMAGES)) $(extra).remove()
  const images = found.slice(0, MAX_IMAGES)
  let totalBytes = 0
  let next = 0

  /** 并发工作循环：内联网页中的远程图片。 */
  const worker = async (): Promise<void> => {
    while (true) {
      const index = next++
      if (index >= images.length) return
      const node = $(images[index]!)
      const source = node.attr('src')?.trim() ?? ''
      for (const attr of LAZY_IMAGE_ATTRS) node.removeAttr(attr)
      if (!source || source.startsWith('data:')) {
        if (!source) node.remove()
        continue
      }
      const width = Number(node.attr('width') ?? 0)
      const height = Number(node.attr('height') ?? 0)
      if ((width > 0 && width <= 2) || (height > 0 && height <= 2)) {
        node.remove()
        continue
      }
      try {
        const target = assertFetchableUrl(new URL(source, baseUrl).toString())
        const response = await fetchWithoutPrivateRedirect(target, {
          signal: AbortSignal.timeout(15_000),
          headers: { Accept: 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/*;q=0.8' },
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
        if (!ALLOWED_IMAGE_TYPES.has(type)) throw new Error('unsupported image')
        const declared = Number(response.headers.get('content-length') ?? 0)
        if (declared > MAX_IMAGE_BYTES) throw new Error('image too large')
        const bytes = Buffer.from(await response.arrayBuffer())
        if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES || totalBytes + bytes.length > MAX_IMAGE_TOTAL) {
          throw new Error('image too large')
        }
        totalBytes += bytes.length
        node.attr('src', `data:${type};base64,${bytes.toString('base64')}`)
        node.removeAttr('loading')
      } catch {
        node.remove()
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, images.length) }, worker))
  return root.html() ?? ''
}

/** 抓取网页正文，去掉导航、广告和脚本，并把正文图片内联到本地。 */
export async function parseUrl(
  rawUrl: string,
  options: ChapterSplitOptions = {},
): Promise<{ title: string; author: string; chapters: NewChapter[]; html: string }> {
  const url = assertFetchableUrl(rawUrl)
  const response = await fetchWithoutPrivateRedirect(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
    },
  }).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`网页抓取失败：${detail}`)
  })
  if (!response.ok) throw new Error(`网页抓取失败：HTTP ${response.status}`)
  const contentType = response.headers.get('content-type') ?? ''
  if (!/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)) {
    throw new Error('这个地址不是网页文本，暂不支持这种内容类型。')
  }
  const contentLength = Number(response.headers.get('content-length') ?? 0)
  if (contentLength > MAX_BYTES) throw new Error('网页内容超过 8MB，暂不导入。')
  const bytes = await readBodyWithLimit(response, MAX_BYTES)
  // `html.length` 是 UTF-16 码元数，拿它比「8MB 字节」既挡不住单字符 3 字节的中文页面，
  // 也对多字节内容形同放宽；现在字节数在上一步按真实 byteLength 校验。
  const html = decodeWithCharset(bytes, sniffCharset(contentType, bytes.subarray(0, 4_096)))

  const $ = cheerio.load(html)
  // 除脚本/样式外，把常见「内容替换型」容器也一起删掉：object/embed/frame 会把正文换成外部页面，
  // template 里的内容会被二次渲染。属性级净化由入库前的 sanitizeChapterHtml 负责（import.ts）。
  $(
    'script, style, noscript, svg, canvas, iframe, object, embed, template, frame, frameset, applet, base, form, nav, header, footer, aside',
  ).remove()
  const title =
    metaContent($, ['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
    $('title').first().text().replace(/\s+/g, ' ').trim() ||
    $('h1').first().text().replace(/\s+/g, ' ').trim() ||
    url.hostname
  const author =
    metaContent($, [
      'meta[name="author"]',
      'meta[property="article:author"]',
      'meta[name="twitter:creator"]',
      '[rel="author"]',
    ]) || $('[rel="author"]').first().text().replace(/\s+/g, ' ').trim()
  const candidates = ['article', 'main', '[role="main"]', '.article-content', '.post-content', '.entry-content', '.markdown-body', '#content', '.content']
  let contentHtml = ''
  let bestLength = 0
  for (const selector of candidates) {
    $(selector).each((_, element) => {
      const text = $(element).text().replace(/\s+/g, ' ').trim()
      if (text.length > bestLength) {
        bestLength = text.length
        contentHtml = $(element).html() ?? ''
      }
    })
  }
  if (!contentHtml) contentHtml = $('body').html() ?? ''
  if (!/text\/plain/i.test(contentType)) contentHtml = await inlineRemoteImages(contentHtml, url.toString())
  const chapters = /text\/plain/i.test(contentType)
    ? splitTextIntoChapters(htmlToText(html), title, options)
    : chaptersFromHtml(contentHtml, title, options)
  if (chapters.length === 0) throw new Error('没有从这个网页提取到可读正文。')
  return { title, author, chapters, html: contentHtml }
}
