import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import * as cheerio from 'cheerio'

import type { BookSummary, OpdsAuth, OpdsEntry, OpdsPage } from '../shared/types.js'
import { importBookFile } from './import.js'

const MAX_ENTRIES = 100
const MAX_BYTES = 250 * 1024 * 1024
/** 目录 XML 的上限：只有条目清单，正常远小于 1MB，留 8MB 足够宽松。 */
const MAX_CATALOG_BYTES = 8 * 1024 * 1024

/** 校验 OPDS 地址为合法的 HTTP(S) URL。 */
function assertHttp(url: string): URL {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http / https 的 OPDS 地址。')
  }
  return parsed
}

/** 格式化的。 */
function formatOf(type: string, href: string): 'EPUB' | 'PDF' | '其他' {
  const value = `${type} ${href}`.toLowerCase()
  if (value.includes('epub')) return 'EPUB'
  if (value.includes('pdf')) return 'PDF'
  return '其他'
}

/**
 * `new URL()` 遇到畸形 href（`urn:uuid:…`、`>`、带空格/控制字符的相对路径）会抛 TypeError。
 * 目录由服务端提供，单个脏条目不该让整页解析失败，所以统一包一层：解析不了就当作「没有这个链接」。
 */
function safeResolve(base: URL, href: string | undefined): string | null {
  if (!href || !href.trim()) return null
  try {
    const resolved = new URL(href.trim(), base)
    // `urn:` / `javascript:` / `data:` 这类链接解析得出来但下载不了，留着只会在下载阶段报错。
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
    return resolved.toString()
  } catch {
    return null
  }
}

/**
 * 下载地址经常长成 `/download?file=book.pdf` 或 `/get?id=123`，只看 pathname 判断不出来；
 * 目录阶段已经识别过一次格式（`entry.format`），这里做同一件事并复用它当兜底。
 */
const EBOOK_MIME_TO_EXTENSION: Record<string, '.epub' | '.pdf'> = {
  'application/epub+zip': '.epub',
  'application/epub': '.epub',
  'application/pdf': '.pdf',
  'application/x-pdf': '.pdf',
}
/** 明确不是电子书的类型：登录页/错误页/CAPTCHA 返回 200 + text/html 时不能硬当 EPUB 解析。 */
const NON_EBOOK_MIME = /^(?:text\/|image\/|audio\/|video\/|application\/(?:json|javascript|xhtml\+xml|xml)\b)/

/** 根据 MIME 与目录链接推断下载文件扩展名。 */
function extensionFor(type: string, target: URL, catalogFormat?: OpdsEntry['format']): '.epub' | '.pdf' {
  const mime = (type.split(';')[0] ?? '').trim().toLowerCase()
  const known = EBOOK_MIME_TO_EXTENSION[mime]
  if (known) return known
  if (mime && NON_EBOOK_MIME.test(mime)) {
    throw new Error(
      `这个 OPDS 链接返回的不是可导入的电子书（Content-Type：${mime}）。可能是需要登录、目录已失效或链接指向了网页，请回到目录页重试。`,
    )
  }
  // 服务端只给了 octet-stream / 空类型：退回 URL 的路径 + 查询串，再退回目录阶段识别出的格式。
  const hinted = formatOf('', `${target.pathname} ${target.search}`)
  if (hinted === 'PDF') return '.pdf'
  if (hinted === 'EPUB') return '.epub'
  if (catalogFormat === 'PDF') return '.pdf'
  return '.epub'
}

/**
 * Basic 头只是 base64，不是加密。https 上可以放心附加；本机/局域网的 http 服务
 * （Calibre、自建 OPDS）是常见用法，凭证不出用户自己的网络，也放行；
 * 公网 http 上附带账号口令等于明文送给中间人，直接拒绝并给出可操作的提示。
 */
function allowsCredentialInClear(target: URL): boolean {
  if (target.protocol === 'https:') return true
  const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || host.endsWith('.localhost')) return true
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true
  return false
}

/** 根据 OPDS 认证配置生成请求头。 */
function authHeader(target: URL, auth?: OpdsAuth): Record<string, string> {
  if (!auth?.username && !auth?.password) return {}
  if (!allowsCredentialInClear(target)) {
    throw new Error(
      '这个 OPDS 地址是未加密的 http：附带账号口令会以明文在链路上传输。请改用 https 地址，或先去填写里删掉账号口令再试。',
    )
  }
  return { Authorization: `Basic ${Buffer.from(`${auth.username ?? ''}:${auth.password ?? ''}`).toString('base64')}` }
}

/** 生成 OPDS 文件过大提示文案。 */
function oversizeMessage(): string {
  return `这个文件超过 ${Math.floor(MAX_BYTES / (1024 * 1024))}MB，暂不导入。`
}

/**
 * 下载时按块累加字节数，超限立刻取消。
 * `content-length` 是服务端自报的（可能缺失、为 0 或非数字），不能只靠它；也不能先 arrayBuffer()
 * 把整个响应读进内存再判断——异常服务端可以轻松把主进程撑爆。
 */
async function readBodyWithLimit(
  response: Response,
  maxBytes = MAX_BYTES,
  oversize: () => string = oversizeMessage,
): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) throw new Error(oversize())
    return buffer
  }
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) throw new Error(oversize())
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)))
}


/**
 * `fetch` 抛的 DNS/TLS/超时错误是英文技术串（`getaddrinfo ENOTFOUND`、`TimeoutError`），
 * 直接冒到对话框里用户分不清是地址错了还是网络断了。
 */
function describeFetchFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  if (/abort|timeout|timed out/i.test(raw)) return '连接 OPDS 服务超时，请检查地址或代理设置。'
  if (/ENOTFOUND|EAI_AGAIN/i.test(raw)) return '找不到这个 OPDS 地址，请检查域名或网络。'
  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH/i.test(raw)) return 'OPDS 服务拒绝连接，请检查端口与服务是否在运行。'
  if (/certificate|TLS|SSL/i.test(raw)) return 'OPDS 服务的 HTTPS 证书有问题，无法安全连接。'
  if (/fetch failed/i.test(raw)) return '无法连接 OPDS 服务，请检查网络与地址。'
  return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw || '未知错误'
}

/** 读取一个 OPDS 1.x / Atom 目录，返回当前页条目和下一页链接。 */
export async function listOpds(url: string, auth?: OpdsAuth): Promise<OpdsPage> {
  const base = assertHttp(url)
  const response = await fetch(base, {
    headers: { Accept: 'application/atom+xml, application/xml, text/xml', ...authHeader(base, auth) },
    signal: AbortSignal.timeout(30_000),
  }).catch((error: unknown) => {
    throw new Error(`读取 OPDS 失败：${describeFetchFailure(error)}`)
  })
  if (!response.ok) throw new Error(`读取 OPDS 失败：HTTP ${response.status}`)
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  // 需要登录的站点会返回 200 + HTML 登录页：原样交给 cheerio 只会得到「空目录」，
  // 用户看到的是「没有书」而不是「需要登录/地址不对」。
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
    throw new Error(
      `这个地址返回的是网页而不是 OPDS 目录（Content-Type：${contentType}）。可能是需要登录、地址填错，或服务端把目录页面当成了网页，请检查地址后重试。`,
    )
  }
  // 目录响应同样要有上限：异常服务端/超大目录会把整个响应读进主进程内存再交给 cheerio。
  const xml = (
    await readBodyWithLimit(
      response,
      MAX_CATALOG_BYTES,
      () => `这个 OPDS 目录返回的内容超过 ${Math.floor(MAX_CATALOG_BYTES / (1024 * 1024))}MB，无法解析。`,
    )
  ).toString('utf8')
  const $ = cheerio.load(xml, { xmlMode: true })
  const entries: OpdsEntry[] = []
  $('entry').each((_, element) => {
    if (entries.length >= MAX_ENTRIES) return
    const entry = $(element)
    const title = entry.find('title').first().text().trim()
    const author = entry.find('author > name').first().text().trim()
    const links = entry.find('link').toArray()
    const link =
      links.find((item) => /acquisition|open-access/.test($(item).attr('rel') ?? '')) ??
      links.find((item) => /epub|pdf/i.test($(item).attr('type') ?? '')) ??
      links.find((item) => /\.(epub|pdf)(\?|$)/i.test($(item).attr('href') ?? ''))
    const href = link ? $(link).attr('href') : ''
    if (!title || !href) return
    const target = safeResolve(base, href)
    if (!target) return
    const type = link ? $(link).attr('type') ?? '' : ''
    const format = formatOf(type, href)
    if (format === '其他') return
    // 记下来源站点：下载时只有同源请求才带 Basic 凭证，避免把账号密码发给第三方镜像。
    entries.push({ title, author, format, url: target, origin: base.origin })
  })
  const nextHref = $('link[rel="next"]').first().attr('href')
  let searchTemplate: string | null = null
  const searchHref = $('link[rel="search"]').first().attr('href')
  const searchUrl = safeResolve(base, searchHref)
  if (searchUrl) {
    try {
      const resolvedSearch = new URL(searchUrl)
      const description = await fetch(resolvedSearch, {
        headers: { Accept: 'application/opensearchdescription+xml, application/xml', ...authHeader(resolvedSearch, auth) },
        signal: AbortSignal.timeout(15_000),
      })
      if (description.ok) {
        const descriptionXml = await description.text()
        const descriptionDoc = cheerio.load(descriptionXml, { xmlMode: true })
        const template = descriptionDoc('Url').first().attr('template')
        if (template) searchTemplate = safeResolve(resolvedSearch, template)
      }
    } catch {
      // 搜索描述读取失败时仍然可以浏览目录。
    }
  }
  return {
    entries,
    // 翻页链接同样来自服务端：解析失败时视为「没有下一页」，已经解析出的条目不能因此整页丢掉。
    next: safeResolve(base, nextHref),
    searchTemplate,
  }
}

/** 下载 OPDS 条目并交给现有导入流程。 */
export async function importOpdsBook(entry: OpdsEntry, dataDir: string, auth?: OpdsAuth): Promise<BookSummary> {
  const url = assertHttp(entry.url)
  // 只有和目录同源的下载地址才附带凭证：OPDS 的 acquisition 链接经常指向第三方镜像/CDN。
  const sameOrigin = typeof entry.origin === 'string' && entry.origin !== '' && url.origin === entry.origin
  const response = await fetch(url, {
    headers: sameOrigin ? authHeader(url, auth) : {},
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BYTES) throw new Error(oversizeMessage())
  const buffer = await readBodyWithLimit(response)
  const extension = extensionFor(response.headers.get('content-type') ?? '', url, entry.format)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'thinread-opds-'))
  const file = path.join(dir, `opds-${Date.now()}${extension}`)
  try {
    await fs.writeFile(file, buffer)
    return await importBookFile(file, dataDir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
