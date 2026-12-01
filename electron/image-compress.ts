import crypto from 'node:crypto'

import * as cheerio from 'cheerio'

import type { CompressedIllustration, IllustrationCandidate } from '../shared/types.js'
import { getDb } from './db.js'

/**
 * 分享页插图的图片管线：候选清单（从章节 HTML 收集 `<img>`）与压缩（长边降采样 + 格式启发式）。
 *
 * 数据源现状：EPUB/MOB/网页导入时图片被内联为 `data:` URL 存进 `chapters.html` /
 * `chapters.formatted_html`（`electron/parsers/epub.ts`、`html.ts` 的占位符机制都以此为前提），
 * 没有独立的图片资产表，所以候选清单只能从章节正文里扫出来。id 用
 * `chapterId:sha256(src)[0:16]`（与 `image-understanding.ts` 的 imageKey 同一口径），
 * 压缩时按 id 回源查章、定位原图，渲染层不需要往返搬运几 MB 的 data URL。
 */

/** 图片哈希与 `image-understanding.ts` 一致：sha256(src) 前 16 位十六进制。 */
const IMAGE_HASH_LENGTH = 16
/** 候选清单上限：一本几百张图的书记得下也压不动，取导入图片理解的量级再放宽。 */
const MAX_ILLUSTRATIONS = 120
/** 单张原图解码前的体积闸（与 note-images 的护栏同量级）：超过就跳过，不送进 canvas。 */
const MAX_INPUT_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_SIDE = 1600
const DEFAULT_QUALITY = 80
/** 动图/矢量图重编码会丢帧或失真，一律原样透传。 */
const PASSTHROUGH_MIME = new Set(['image/gif', 'image/svg+xml', 'image/avif'])
const DATA_URL = /^data:(image\/[a-z0-9.+-]+)(?:;[^,;]*)*;base64,([\s\S]+)$/i
const IMAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{16}$/

function imageHash(src: string): string {
  return crypto.createHash('sha256').update(src).digest('hex').slice(0, IMAGE_HASH_LENGTH)
}

export function illustrationId(chapterId: string, src: string): string {
  return `${chapterId}:${imageHash(src)}`
}

export function isIllustrationId(value: string): boolean {
  return IMAGE_ID.test(value)
}

function decodeBase64(input: string): Buffer | null {
  const compact = input.replace(/\s+/g, '')
  if (!compact || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null
  if (compact.length % 4 === 1) return null
  const bytes = Buffer.from(compact, 'base64')
  return bytes.length > 0 ? bytes : null
}

/** data URL → { mime, bytes }；不是合法图片 data URL 时返回 null。 */
export function parseImageDataUrl(dataUrl: string): { mime: string; bytes: Buffer } | null {
  const match = DATA_URL.exec(dataUrl.trim())
  if (!match) return null
  const bytes = decodeBase64(match[2]!)
  if (!bytes) return null
  return { mime: match[1]!.toLowerCase(), bytes }
}

/**
 * PNG 是否含透明通道：IHDR color type 4/6（灰度+Alpha、RGBA）或存在 tRNS 块（调色板透明）。
 * 只读头部块结构，不解码位图；非 PNG 输入直接返回 false。
 */
export function pngHasTransparency(buffer: Buffer): boolean {
  const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return false
  const colorType = buffer[25]!
  if (colorType === 4 || colorType === 6) return true
  // tRNS：从 IHDR 之后遍历块类型（前 8 字节签名 + 4 长度 + 4 类型后进入块体）。
  let offset = 8
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1')
    if (type === 'IEND') break
    if (type === 'tRNS') return true
    if (length > buffer.length) break
    offset += 12 + length
  }
  return false
}

/**
 * 画布上是否真的有透明像素：RGBA 画布即使 color type 6 也可能整幅 alpha=255
 * （截图/位图常见），那种「伪透明 PNG」按不透明处理走 WebP 才不亏体积。
 */
function canvasHasVisibleAlpha(
  context: import('@napi-rs/canvas').CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  const { data } = context.getImageData(0, 0, width, height)
  for (let offset = 3; offset < data.length; offset += 4) {
    if (data[offset]! < 255) return true
  }
  return false
}

export interface CompressOptions {
  maxSide?: number
  quality?: number
}

export interface CompressedImage {
  buffer: Buffer
  mime: string
  originalBytes: number
  compressedBytes: number
  width: number
  height: number
}

/**
 * 单张图压缩：长边降到 `maxSide`（只缩不放），格式按内容启发式——
 * 原格式 PNG 且像素里真的有半透明/透明（IHDR 有 alpha 通道，且画布上存在 alpha<255）→ 保持 PNG
 * （有损 WebP 会糊掉透明边缘，截图/图标类要清晰），其余（JPEG/无透明 PNG/WebP…）→ WebP q80；
 * gif/svg/avif 透传。同图重压：输出已 ≤ 原图且格式不变时直接返回原 buffer，保证幂等且不越压越亏。
 */
export async function compressImageBuffer(
  source: Buffer,
  sourceMime: string,
  options: CompressOptions = {},
): Promise<CompressedImage> {
  const mime = sourceMime.toLowerCase()
  const originalBytes = source.byteLength
  if (PASSTHROUGH_MIME.has(mime)) {
    return { buffer: source, mime, originalBytes, compressedBytes: originalBytes, width: 0, height: 0 }
  }
  const maxSide = Math.max(64, Math.round(options.maxSide ?? DEFAULT_MAX_SIDE))
  const quality = Math.min(100, Math.max(30, Math.round(options.quality ?? DEFAULT_QUALITY)))
  const { createCanvas, loadImage } = await import('@napi-rs/canvas')
  const image = await loadImage(source)
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  const canvas = createCanvas(width, height)
  const context = canvas.getContext('2d')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, width, height)
  const keepPng =
    mime === 'image/png' && pngHasTransparency(source) && canvasHasVisibleAlpha(context, width, height)
  if (keepPng) {
    const encoded = canvas.toBuffer('image/png')
    // 无缩放且重编码不省体积（已优化过的 PNG）时保留原字节，避免幂等被破坏。
    if (scale >= 1 && encoded.byteLength >= originalBytes) {
      return { buffer: source, mime, originalBytes, compressedBytes: originalBytes, width, height }
    }
    return { buffer: encoded, mime: 'image/png', originalBytes, compressedBytes: encoded.byteLength, width, height }
  }
  const encoded = canvas.toBuffer('image/webp', quality / 100)
  if (encoded.byteLength === 0) throw new Error('图片压缩失败，请重试。')
  return { buffer: encoded, mime: 'image/webp', originalBytes, compressedBytes: encoded.byteLength, width, height }
}

function toDataUrl(buffer: Buffer, mime: string): string {
  return `data:${mime};base64,${buffer.toString('base64')}`
}

/** 缩略图：长边 240 的 WebP，仅供选图弹窗预览。失败返回空串（弹窗回退到占位块）。 */
export async function makeThumbnail(source: Buffer): Promise<string> {
  try {
    const thumb = await compressImageBuffer(source, 'image/jpeg', { maxSide: 240, quality: 70 })
    return toDataUrl(thumb.buffer, thumb.mime)
  } catch {
    return ''
  }
}

interface ChapterRow {
  id: string
  title: string
  html: string | null
  formatted_html: string | null
}

/**
 * 从章节 HTML 收集内联 `<img>`（纯函数，供测试直接喂 fixture）。
 * 只认 `data:` 图片（离线自包含的前提）；按出现顺序去重；跳过超过体积闸的图。
 * figcaption 与 alt 一并带出，作为分享页插图说明。
 */
export function collectIllustrationsFromChapters(
  chapters: Array<{ id: string; title: string; html: string }>,
): Array<Omit<IllustrationCandidate, 'thumbDataUrl'>> {
  const seen = new Set<string>()
  const out: Array<Omit<IllustrationCandidate, 'thumbDataUrl'>> = []
  for (const chapter of chapters) {
    if (!chapter.html?.trim()) continue
    const $ = cheerio.load(`<div id="__illustrations_root">${chapter.html}</div>`)
    $('#__illustrations_root img').each((_index, element) => {
      if (out.length >= MAX_ILLUSTRATIONS) return false
      const node = $(element)
      const src = (node.attr('src') ?? '').trim()
      if (!src.startsWith('data:')) return undefined
      const parsed = parseImageDataUrl(src)
      if (!parsed || parsed.bytes.byteLength > MAX_INPUT_BYTES) return undefined
      // 跨章节去重按图片内容哈希（页眉页脚同一张图只列一次），id 记录首次出现的章节。
      const hash = imageHash(src)
      if (seen.has(hash)) return undefined
      seen.add(hash)
      const id = illustrationId(chapter.id, src)
      const caption = node.closest('figure').find('figcaption').first().text().replace(/\s+/g, ' ').trim()
      out.push({
        id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        alt: (node.attr('alt') ?? '').replace(/\s+/g, ' ').trim(),
        caption,
        mime: parsed.mime,
        originalBytes: parsed.bytes.byteLength,
      })
      return undefined
    })
  }
  return out
}

/** 列出某本书可供分享页内联的图片（带缩略图），按章节顺序。 */
export async function listBookIllustrations(bookId: string): Promise<IllustrationCandidate[]> {
  const rows = getDb()
    .prepare(
      `SELECT id, title, html, formatted_html FROM chapters
       WHERE book_id = ? AND hidden = 0 ORDER BY idx`,
    )
    .all(bookId) as unknown as ChapterRow[]
  const chapters = rows.map((row) => ({
    id: row.id,
    title: row.title,
    html: row.formatted_html ?? row.html ?? '',
  }))
  const candidates = collectIllustrationsFromChapters(chapters)
  const withThumbs: IllustrationCandidate[] = []
  for (const candidate of candidates) {
    let thumbDataUrl = ''
    try {
      const source = resolveIllustrationSource(candidate.id)
      if (source) thumbDataUrl = await makeThumbnail(source.bytes)
    } catch {
      thumbDataUrl = ''
    }
    withThumbs.push({ ...candidate, thumbDataUrl })
  }
  return withThumbs
}

/** 按 id 回源取原图字节（先查所在章节正文）。 */
function resolveIllustrationSource(id: string): { mime: string; bytes: Buffer } | null {
  const split = id.lastIndexOf(':')
  const chapterId = id.slice(0, split)
  const hash = id.slice(split + 1)
  const row = getDb()
    .prepare('SELECT html, formatted_html FROM chapters WHERE id = ?')
    .get(chapterId) as unknown as ChapterRow | undefined
  if (!row) return null
  const html = row.formatted_html ?? row.html ?? ''
  const $ = cheerio.load(`<div id="__illustration_source">${html}</div>`)
  const found = $('#__illustration_source img')
    .filter((_index, element) => {
      const src = ($(element).attr('src') ?? '').trim()
      return src.startsWith('data:') && imageHash(src) === hash
    })
    .first()
  if (found.length === 0) return null
  return parseImageDataUrl(found.attr('src') ?? '')
}

/**
 * 批量压缩选中的插图，返回可直接内联的 data URL。
 * 找不到的 id（章节被删/重排）按失败抛错：UI 拿到错误提示用户刷新选图，比静默少图好。
 */
export async function compressIllustrations(
  ids: string[],
  maxSide?: number,
  quality?: number,
): Promise<CompressedIllustration[]> {
  const results: CompressedIllustration[] = []
  for (const id of ids) {
    const source = resolveIllustrationSource(id)
    if (!source) throw new Error('找不到这张图片，可能章节已被删除或重新排版，请重新选图。')
    const compressed = await compressImageBuffer(source.bytes, source.mime, { maxSide, quality })
    results.push({
      id,
      dataUrl: toDataUrl(compressed.buffer, compressed.mime),
      mime: compressed.mime,
      originalBytes: compressed.originalBytes,
      compressedBytes: compressed.compressedBytes,
    })
  }
  return results
}
