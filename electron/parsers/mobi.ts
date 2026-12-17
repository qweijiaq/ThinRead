import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as cheerio from 'cheerio'

import type { NewChapter } from '../db.js'
import { htmlToText, sanitizeChapterHtml } from '../html.js'

interface MobiTocItemLike {
  label: string
  href: string
  children?: MobiTocItemLike[]
}

interface MobiBookLike {
  getMetadata(): { title?: string; author?: string[] }
  getSpine(): Array<{ id: string }>
  loadChapter(id: string): { html: string } | undefined
  getToc?(): MobiTocItemLike[]
  resolveHref?(href: string): { id: string; selector: string } | undefined
  getCoverImage?(): string
  destroy(): void
}

type MobiInitializer = (data: Uint8Array, resourceSaveDir: string) => Promise<MobiBookLike>

interface Attempt {
  format: 'mobi' | 'azw3'
  init: MobiInitializer
}

interface ParsedMobi {
  title: string
  author: string
  chapters: NewChapter[]
  cover?: { data: Uint8Array; mime: string; extension: string }
}

const COVER_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}
const MAX_COVER_BYTES = 8 * 1024 * 1024
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024
const MAX_INLINE_IMAGE_TOTAL = 12 * 1024 * 1024
const MAX_INLINE_IMAGES = 30

/** 将 MOBI 章节图片替换为内联资源。 */
async function inlineChapterImages(
  $: cheerio.CheerioAPI,
  resourceDir: string,
  budget: { used: number },
): Promise<void> {
  const allImages = $('img').toArray()
  const images = allImages.slice(0, MAX_INLINE_IMAGES)
  // 先把「超出内联限额」的那部分按**节点引用**删掉。
  // 原实现是在循环之后再查一遍 `$('img').slice(MAX_INLINE_IMAGES)`：循环里对前 30 个节点调
  // `node.remove()`（外链、越界路径、超限、读取失败都会删），删掉 k 个之后重新查询，原来的
  // 第 31 张整体前移到第 31-k 位，于是又漏进 k 张没被处理也没被删除的图。它们的 src 还是
  // `images/xxx.jpg` 这样的包内相对路径，而 `resourceDir` 在 parseWith 的 finally 里会被删掉，
  // 最终落进 SQLite 的就是坏图 + 压缩包内部路径。
  for (const element of allImages.slice(MAX_INLINE_IMAGES)) $(element).remove()
  for (const element of images) {
    const node = $(element)
    const source = node.attr('src')?.trim() ?? ''
    if (!source) {
      node.remove()
      continue
    }
    if (source.startsWith('data:')) continue
    if (/^[a-z]+:/i.test(source) && !source.startsWith('file://')) {
      node.remove()
      continue
    }
    let filePath: string
    try {
      filePath = source.startsWith('file://') ? fileURLToPath(source) : path.resolve(resourceDir, source)
    } catch {
      node.remove()
      continue
    }
    const resolvedDir = path.resolve(resourceDir)
    if (filePath !== resolvedDir && !filePath.startsWith(`${resolvedDir}${path.sep}`)) {
      node.remove()
      continue
    }
    const extension = path.extname(filePath).toLowerCase()
    const mime = COVER_MIME[extension]
    if (!mime || extension === '.svg') {
      node.remove()
      continue
    }
    try {
      // 图片长度由压缩包本身决定（不可信输入）：先 stat 判体积，超限就不读进内存。
      // 只靠 readFile 之后再看 `data.length`，一张声明为几百 MB 的假图片记录照样会被整段读入。
      const info = await fs.stat(filePath)
      if (!info.isFile()) {
        node.remove()
        continue
      }
      if (
        info.size === 0 ||
        info.size > MAX_INLINE_IMAGE_BYTES ||
        budget.used + info.size > MAX_INLINE_IMAGE_TOTAL
      ) {
        node.remove()
        continue
      }
      const data = await fs.readFile(filePath)
      // stat 与 readFile 之间文件仍可能变短/变长，读完再按实际长度复核一次。
      if (data.length === 0 || data.length > MAX_INLINE_IMAGE_BYTES || budget.used + data.length > MAX_INLINE_IMAGE_TOTAL) {
        node.remove()
        continue
      }
      budget.used += data.length
      node.attr('src', `data:${mime};base64,${data.toString('base64')}`)
    } catch {
      node.remove()
    }
  }
}

/** 修补KF8加载器。 */
function patchKf8Loader(book: MobiBookLike): void {
  const target = book as unknown as {
    replace?: (html: string) => { html: string; css: unknown[] }
  }
  const original = target.replace
  if (typeof original !== 'function') return
  target.replace = function (html: string) {
    try {
      return original.call(this, html)
    } catch {
      const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html
      return { html: body, css: [] }
    }
  }
}

/** 从章节 HTML 或正文中推断标题。 */
function chapterTitle(html: string, text: string, fallback: string): string {
  const $ = cheerio.load(html)
  const heading = $('h1, h2, h3').first().text().replace(/\s+/g, ' ').trim()
  if (heading && heading.length <= 80) return heading
  const firstLine = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length >= 2 && line.length <= 60)
  return firstLine || fallback
}

/** 解析带。 */
async function parseWith(
  buffer: Buffer,
  attempt: Attempt,
  fallbackTitle: string,
): Promise<ParsedMobi | null> {
  const resourceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reading-notes-mobi-'))
  let book: MobiBookLike | undefined
  try {
    book = await attempt.init(new Uint8Array(buffer), resourceDir)
    if (attempt.format === 'azw3') patchKf8Loader(book)
    const tocTitles = new Map<string, string>()
    /** 遍历目录。 */
    const visitToc = (items: MobiTocItemLike[] | undefined): void => {
      for (const item of items ?? []) {
        try {
          const resolved = book?.resolveHref?.(item.href)
          if (resolved?.id && !tocTitles.has(resolved.id)) tocTitles.set(resolved.id, item.label)
        } catch {
          // 坏掉的目录项不应该影响正文。
        }
        visitToc(item.children)
      }
    }
    visitToc(book.getToc?.())

    const chapters: NewChapter[] = []
    const imageBudget = { used: 0 }
    const spine = book.getSpine()
    // KF8/MOBI 的 spine 允许同一条记录被引用多次（书头重定向、分卷重复引用）。
    // 不去重就会把同一章重复写进数据库：目录里出现两条同名章，进度与笔记按 chapterId 定位时
    // 一半落在「看不见的那一份」上。
    const seenSpineIds = new Set<string>()
    for (const entry of spine) {
      if (seenSpineIds.has(entry.id)) continue
      seenSpineIds.add(entry.id)
      let loaded: { html: string } | undefined
      try {
        loaded = book.loadChapter(entry.id)
      } catch {
        continue
      }
      if (!loaded?.html) continue
      const $chapter = cheerio.load(loaded.html)
      // MOBI 图片是单独的 Kindle 资源记录；解析器已把它们写到临时目录，这里转成 data URL。
      await inlineChapterImages($chapter, resourceDir, imageBudget)
      const html = sanitizeChapterHtml($chapter('body').html() ?? $chapter.html())
      const text = htmlToText(html)
      if (text.replace(/\s/g, '').length < 20) continue
      chapters.push({
        title: chapterTitle(loaded.html, text, tocTitles.get(entry.id) ?? `第 ${chapters.length + 1} 节`),
        text,
        html,
      })
    }
    if (chapters.length === 0) return null
    const metadata = book.getMetadata()
    let cover: { data: Uint8Array; mime: string; extension: string } | undefined
    try {
      const coverPath = book.getCoverImage?.()
      if (coverPath) {
        const extension = path.extname(coverPath).toLowerCase()
        const mime = COVER_MIME[extension]
        // 同 inlineChapterImages：封面长度也由书本身决定，先 stat 判体积再决定读不读。
        const info = mime ? await fs.stat(coverPath) : null
        const data = info?.isFile() && info.size > 0 && info.size <= MAX_COVER_BYTES ? await fs.readFile(coverPath) : null
        if (mime && data && data.length > 0 && data.length <= MAX_COVER_BYTES) {
          cover = { data: new Uint8Array(data), mime, extension }
        }
      }
    } catch {
      // 封面缺失不应该影响正文导入。
    }
    return {
      title: metadata.title?.trim() || fallbackTitle,
      author: (metadata.author ?? []).map((author) => author.trim()).filter(Boolean).join(', '),
      chapters,
      cover,
    }
  } finally {
    // destroy 内部会释放解析器的底层缓冲区，坏书名/异常 KF8 记录都可能让它抛错。
    // 不兜住的话，后面的 fs.rm 根本不执行，os.tmpdir() 下会残留一整本书解出来的图片目录。
    try {
      book?.destroy()
    } catch {
      // 解析器自己已经坏了，这里再抛只会盖掉真正的解析错误。
    }
    await fs.rm(resourceDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** 解析MOBI。 */
export async function parseMobi(
  buffer: Buffer,
  sourceName: string,
): Promise<ParsedMobi> {
  const { initMobiFile, initKf8File } = await import('@lingo-reader/mobi-parser')
  const extension = path.extname(sourceName).toLowerCase()
  const mobile: Attempt = { format: 'mobi', init: initMobiFile as MobiInitializer }
  const kf8: Attempt = { format: 'azw3', init: initKf8File as MobiInitializer }
  const attempts = extension === '.azw3' ? [kf8, mobile] : [mobile, kf8]
  const fallbackTitle = path.basename(sourceName, extension) || '未命名'
  let best: ParsedMobi | null = null
  let bestChars = 0
  for (const attempt of attempts) {
    try {
      const result = await parseWith(buffer, attempt, fallbackTitle)
      const chars = result?.chapters.reduce((sum, chapter) => sum + chapter.text.length, 0) ?? 0
      if (result && chars > bestChars) {
        best = result
        bestChars = chars
      }
      // 正常书不会只有几十个字；文本足够多时不再尝试另一种容器。
      if (bestChars >= 1000) break
    } catch {
      // .mobi 容器可能实际是 KF8，换另一种解析器再试。
    }
  }
  if (!best) {
    throw new Error('这本 MOBI 无法读取，可能是 DRM 保护、损坏或暂不支持的版本。')
  }
  return best
}
