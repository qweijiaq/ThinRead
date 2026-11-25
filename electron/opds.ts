import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import * as cheerio from 'cheerio'

import type { BookSummary, OpdsAuth, OpdsEntry, OpdsPage } from '../shared/types.js'
import { importBookFile } from './import.js'

const MAX_ENTRIES = 100
const MAX_BYTES = 250 * 1024 * 1024

function assertHttp(url: string): URL {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http / https 的 OPDS 地址。')
  }
  return parsed
}

function formatOf(type: string, href: string): 'EPUB' | 'PDF' | '其他' {
  const value = `${type} ${href}`.toLowerCase()
  if (value.includes('epub')) return 'EPUB'
  if (value.includes('pdf')) return 'PDF'
  return '其他'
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

function authHeader(target: URL, auth?: OpdsAuth): Record<string, string> {
  if (!auth?.username && !auth?.password) return {}
  if (!allowsCredentialInClear(target)) {
    throw new Error(
      '这个 OPDS 地址是未加密的 http：附带账号口令会以明文在链路上传输。请改用 https 地址，或先去填写里删掉账号口令再试。',
    )
  }
  return { Authorization: `Basic ${Buffer.from(`${auth.username ?? ''}:${auth.password ?? ''}`).toString('base64')}` }
}

function oversizeMessage(): string {
  return `这个文件超过 ${Math.floor(MAX_BYTES / (1024 * 1024))}MB，暂不导入。`
}

/**
 * 下载时按块累加字节数，超限立刻取消。
 * `content-length` 是服务端自报的（可能缺失、为 0 或非数字），不能只靠它；也不能先 arrayBuffer()
 * 把整个响应读进内存再判断——异常服务端可以轻松把主进程撑爆。
 */
async function readBodyWithLimit(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength > MAX_BYTES) throw new Error(oversizeMessage())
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
      if (total > MAX_BYTES) throw new Error(oversizeMessage())
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)))
}

/** 读取一个 OPDS 1.x / Atom 目录，返回当前页条目和下一页链接。 */
export async function listOpds(url: string, auth?: OpdsAuth): Promise<OpdsPage> {
  const base = assertHttp(url)
  const response = await fetch(base, {
    headers: { Accept: 'application/atom+xml, application/xml, text/xml', ...authHeader(base, auth) },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`读取 OPDS 失败：HTTP ${response.status}`)
  const xml = await response.text()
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
    const target = new URL(href, base).toString()
    const type = link ? $(link).attr('type') ?? '' : ''
    const format = formatOf(type, href)
    if (format === '其他') return
    // 记下来源站点：下载时只有同源请求才带 Basic 凭证，避免把账号密码发给第三方镜像。
    entries.push({ title, author, format, url: target, origin: base.origin })
  })
  const nextHref = $('link[rel="next"]').first().attr('href')
  let searchTemplate: string | null = null
  const searchHref = $('link[rel="search"]').first().attr('href')
  if (searchHref) {
    try {
      const searchUrl = new URL(searchHref, base)
      const description = await fetch(searchUrl, {
        headers: { Accept: 'application/opensearchdescription+xml, application/xml', ...authHeader(searchUrl, auth) },
        signal: AbortSignal.timeout(15_000),
      })
      if (description.ok) {
        const descriptionXml = await description.text()
        const descriptionDoc = cheerio.load(descriptionXml, { xmlMode: true })
        const template = descriptionDoc('Url').first().attr('template')
        if (template) searchTemplate = new URL(template, searchUrl).toString()
      }
    } catch {
      // 搜索描述读取失败时仍然可以浏览目录。
    }
  }
  return {
    entries,
    next: nextHref ? new URL(nextHref, base).toString() : null,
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
  const type = response.headers.get('content-type') ?? ''
  const extension = /pdf/i.test(type) || /\.pdf(\?|$)/i.test(url.pathname) ? '.pdf' : '.epub'
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'thinread-opds-'))
  const file = path.join(dir, `opds-${Date.now()}${extension}`)
  try {
    await fs.writeFile(file, buffer)
    return await importBookFile(file, dataDir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
