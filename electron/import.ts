import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type {
  BookFormat,
  BookSummary,
  HighlightImportResult,
  ImportBookOptions,
  OcrImportOptions,
  OcrProgress,
  TextImportInput,
} from '../shared/types.js'
import { judgeChapter, shouldAutoHideChapter } from './ai/classify.js'
import { appendChapter, createNote, deleteBook as deleteBookRow, getBookSummary, getChapters, insertBook, listBooks } from './db.js'
import type { NewChapter } from './db.js'
import { sanitizeChapterHtml } from './html.js'
import { parseDocx, parseHtmlDocument, parseMarkdownDocument } from './parsers/document.js'
import { parseEpub } from './parsers/epub.js'
import { parseMobi } from './parsers/mobi.js'
import { parsePdf, readPdfOutlineFile } from './parsers/pdf.js'
import { parsePdfWithDocling, type DoclingProgress } from './parsers/docling.js'
import { parsePdfWithVision } from './parsers/pdf-vision.js'
import { extractPdfCover } from './parsers/pdf-cover.js'
import { parseScannedPdf } from './parsers/pdf-ocr.js'
import { getActiveSettings } from './settings.js'
import { groupHighlights, noteBody, parseHighlightsFile } from './parsers/highlights.js'
import type { HighlightEntry } from './parsers/highlights.js'
import { chaptersFromHtml, isReferenceHeading, splitTextIntoChapters } from './parsers/text-book.js'
import { stripReferencesFromChapters } from './references.js'
import { parseUrl } from './parsers/url.js'

/** GB18030 / UTF-8 都解不出来时，替换字符占比超过这个值就认为编码不可识别。 */
const MAX_REPLACEMENT_RATIO = 0.02

function hasPrefixBytes(buffer: Uint8Array, bytes: number[]): boolean {
  return buffer.length >= bytes.length && bytes.every((byte, index) => buffer[index] === byte)
}

/**
 * 无 BOM 的 UTF-16 判断：纯英文/数字的 UTF-16 文本一半字节是 0x00，
 * 且（LE 时）集中在奇数位。NUL 密度低于 20% 一律不当 UTF-16。
 */
function guessUtf16Endianness(buffer: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4_096))
  if (sample.length < 4) return null
  let evenZeros = 0
  let oddZeros = 0
  for (let index = 0; index < sample.length; index += 1) {
    if (sample[index] !== 0) continue
    if (index % 2 === 0) evenZeros += 1
    else oddZeros += 1
  }
  if (evenZeros + oddZeros < sample.length * 0.2) return null
  return oddZeros > evenZeros ? 'utf-16le' : 'utf-16be'
}

function replacementRatio(text: string): number {
  if (!text) return 0
  let count = 0
  for (const char of text) if (char === '\ufffd') count += 1
  return count / text.length
}

/**
 * 文本类文件（`.txt`/`.md`/`.html`、Kindle 的 My Clippings.txt 等）不能一律按 UTF-8 解码：
 * 中文 TXT 常见 GBK/GB18030，Windows Kindle 导出常见 UTF-16LE，两者按 UTF-8 解会得到乱码或
 * 一堆 `\u0000` 并静默入库（用户看到一本读不了的书，原编码信息也已丢失）。
 * 顺序：BOM → UTF-16 零字节启发 → 严格 UTF-8 → GB18030；仍不像文本则抛出可读错误，
 * 而不是把乱码写进 `source.txt` 与 SQLite。
 */
export function decodeText(buffer: Uint8Array): string {
  if (buffer.length === 0) return ''
  if (hasPrefixBytes(buffer, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(buffer.subarray(2))
  if (hasPrefixBytes(buffer, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(buffer.subarray(2))
  if (hasPrefixBytes(buffer, [0xef, 0xbb, 0xbf])) return new TextDecoder('utf-8').decode(buffer.subarray(3))
  const utf16 = guessUtf16Endianness(buffer)
  if (utf16) return new TextDecoder(utf16).decode(buffer)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    // 严格 UTF-8 解不出来：中文文本里最常见的是 GBK/GB18030。
  }
  const gb = new TextDecoder('gb18030').decode(buffer)
  if (replacementRatio(gb) > MAX_REPLACEMENT_RATIO) {
    throw new Error('这个文件的文字编码无法识别（已尝试 UTF-8 与 GB18030），请另存为 UTF-8 后再导入。')
  }
  return gb
}

/** 导入和重新解析共用：给章节打上来源标记，并自动隐藏高置信度的非正文页。 */
export function classifyImportedChapters(
  chapters: NewChapter[],
  options: { skipToc?: boolean } = {},
): NewChapter[] {
  const classified = chapters.map((chapter) => {
    const judgment = judgeChapter(chapter, options)
    return {
      ...chapter,
      hidden: shouldAutoHideChapter(judgment.kind, judgment.confidence),
      kind: judgment.kind,
      reason: judgment.reason || null,
      classifiedBy: 'heuristic' as const,
    }
  })

  // 规则再激进，也不能把整本书都藏起来。
  if (classified.length > 0 && classified.every((chapter) => chapter.hidden)) {
    const longest = classified.reduce((best, chapter) =>
      chapter.text.length > best.text.length ? chapter : best,
    )
    longest.hidden = false
  }
  return classified
}

const TEXT_DOCUMENT_EXTENSIONS = new Set(['.docx', '.html', '.htm', '.md', '.markdown', '.txt'])
const SUPPORTED_EXTENSIONS = new Set(['.epub', '.pdf', '.mobi', '.azw3', ...TEXT_DOCUMENT_EXTENSIONS])

function parsedDocumentText(parsed: { chapters: NewChapter[] }): string {
  return parsed.chapters.map((chapter) => `# ${chapter.title}\n\n${chapter.text}`).join('\n\n')
}

function withoutReferenceChapters(
  chapters: NewChapter[],
  options: ImportBookOptions,
): NewChapter[] {
  if (!options.skipReferences) return chapters
  const filtered = chapters.filter((chapter) => !isReferenceHeading(chapter.title))
  return filtered.length > 0 ? filtered : chapters
}

export async function importBookFile(
  sourcePath: string,
  dataDir: string,
  options: ImportBookOptions = {},
  onDoclingProgress?: (progress: DoclingProgress) => void,
  signal?: AbortSignal,
): Promise<BookSummary> {
  const extension = path.extname(sourcePath).toLowerCase()
  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    throw new Error('目前支持 EPUB、PDF、MOBI、AZW3、DOCX、HTML、Markdown 和 TXT。')
  }

  const buffer = await fs.readFile(sourcePath)
  const textDocument = TEXT_DOCUMENT_EXTENSIONS.has(extension)
  let parsed: { title: string; author: string; chapters: NewChapter[]; structured?: Array<{ page: number; kind: 'table' | 'formula'; text: string }> }
  let format: BookFormat = 'text'
  let storedBytes: Buffer | string = buffer

  if (extension === '.epub') {
    parsed = parseEpub(buffer, sourcePath)
    format = 'epub'
  } else if (extension === '.pdf') {
    if (options.visionPdf) {
      parsed = await parsePdfWithVision({
        buffer,
        sourcePath,
        config: getActiveSettings('notes'),
        maintainFormat: options.visionPdfMaintainFormat === true,
        pages: options.visionPdfPages,
        dataDir,
        extractStructure: options.visionPdfStructure !== false,
        signal,
        onProgress: (done, total) => onDoclingProgress?.({ phase: 'pages', done, total }),
      })
    } else if (options.deepPdf) {
      const info = await readPdfOutlineFile(sourcePath)
      parsed = await parsePdfWithDocling({
        sourcePath,
        dataDir,
        outline: info.outline,
        title: info.title,
        author: info.author,
        onProgress: onDoclingProgress,
        signal,
      })
    } else {
      const imageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'thinread-pdf-pages-'))
      try {
        parsed = await parsePdf(buffer, sourcePath, { imageDir })
      } finally {
        await fs.rm(imageDir, { recursive: true, force: true }).catch(() => undefined)
      }
    }
    format = 'pdf'
  } else if (extension === '.mobi' || extension === '.azw3') {
    parsed = await parseMobi(buffer, sourcePath)
    format = 'mobi'
  } else if (extension === '.docx') {
    parsed = parseDocx(buffer, path.basename(sourcePath), options)
    storedBytes = parsedDocumentText(parsed)
  } else if (extension === '.html' || extension === '.htm') {
    parsed = parseHtmlDocument(decodeText(buffer), path.basename(sourcePath), options)
    storedBytes = parsedDocumentText(parsed)
  } else {
    parsed = parseMarkdownDocument(decodeText(buffer), path.basename(sourcePath), options)
    storedBytes = parsedDocumentText(parsed)
  }
  if (options.skipReferences) parsed.chapters = stripReferencesFromChapters(parsed.chapters)
  parsed.chapters = withoutReferenceChapters(parsed.chapters, options)

  const bookId = crypto.randomUUID()
  const bookDir = path.join(dataDir, 'books', bookId)
  await fs.mkdir(bookDir, { recursive: true })
  const storedPath = path.join(bookDir, textDocument ? 'source.txt' : `source${extension}`)
  await fs.writeFile(storedPath, storedBytes)
  try {
    const book = await persistParsedBook(parsed, format, storedPath, bookId, dataDir)
    if (parsed.structured && parsed.structured.length > 0) {
      const chapters = getChapters(bookId)
      const chapter = chapters.find((item) => item.title === '表格与公式索引') ?? chapters[chapters.length - 1]
      if (chapter) {
        for (const block of parsed.structured.slice(0, 40)) {
          try {
            createNote({
              bookId,
              chapterId: chapter.id,
              kind: 'point',
              title: `${block.kind === 'table' ? '表格' : '公式'} · 第 ${block.page} 页`,
              content: block.text,
              tags: [block.kind === 'table' ? '表格' : '公式'],
            })
          } catch {
            // 单条结构化卡片失败不影响导入。
          }
        }
      }
    }
    return book
  } catch (error) {
    await rollbackImport(bookId, bookDir)
    throw error
  }
}

/**
 * 导入失败时的回滚：先删数据库记录（章节/笔记随外键级联清理），再删书本目录。
 * 只删文件会留下一条 file_path/cover_path 指向已删除目录的悬空书，用户看到的是永远打不开的坏书。
 */
async function rollbackImport(bookId: string, bookDir: string): Promise<void> {
  try {
    if (getBookSummary(bookId)) deleteBookRow(bookId)
  } catch (error) {
    console.warn('[import] 回滚书籍记录失败', error instanceof Error ? error.message : error)
  }
  await fs.rm(bookDir, { recursive: true, force: true }).catch(() => undefined)
}

/** 写入书籍记录；文件导入、文本导入和网页导入共用同一套存储布局。 */
async function persistParsedBook(
  parsed: {
    title: string
    author: string
    chapters: NewChapter[]
    cover?: { data: Uint8Array; extension: string }
  },
  format: BookFormat,
  storedPath: string,
  bookId: string,
  _dataDir: string,
  classifyOptions: { skipToc?: boolean } = {},
): Promise<BookSummary> {
  let coverPath: string | null = null
  const cover =
    parsed.cover ??
    (format === 'pdf' || format === 'pdf-ocr' ? await extractPdfCover(storedPath) : null)
  if (cover) {
    try {
      coverPath = path.join(path.dirname(storedPath), `cover${cover.extension}`)
      await fs.writeFile(coverPath, cover.data)
    } catch {
      coverPath = null
    }
  }
  return insertBook(
    {
      title: parsed.title.trim() || '未命名',
      author: parsed.author.trim(),
      format,
      filePath: storedPath,
      coverPath,
    },
    classifyImportedChapters(parsed.chapters, classifyOptions),
    bookId,
  )
}

export async function reparseBookFile(
  record: {
    format: BookFormat
    filePath: string
    title: string
    author: string
  },
  dataDir: string,
  options: ImportBookOptions = {},
  onDoclingProgress?: (progress: DoclingProgress) => void,
  signal?: AbortSignal,
): Promise<{ title: string; author: string; chapters: NewChapter[] }> {
  const finish = (parsed: { title: string; author: string; chapters: NewChapter[] }) => ({
    ...parsed,
    chapters: options.skipReferences
      ? withoutReferenceChapters(stripReferencesFromChapters(parsed.chapters), options)
      : parsed.chapters,
  })

  if (record.format === 'pdf-ocr') {
    const textPath = path.join(path.dirname(record.filePath), 'source-ocr.txt')
    let raw: Buffer
    try {
      raw = await fs.readFile(textPath)
    } catch {
      // 老版本导入的书、或被清理过的目录：不再把 ENOENT 原始英文堆栈透到界面上。
      throw new Error('找不到这本书的 OCR 文本（source-ocr.txt 已不存在），请重新导入这个扫描版 PDF。')
    }
    const text = decodeText(raw)
    if (!text.trim()) throw new Error('这本书的 OCR 文本是空的，请重新导入这个扫描版 PDF。')
    return finish({
      title: record.title,
      author: record.author,
      chapters: splitTextIntoChapters(text, record.title, { skipReferences: options.skipReferences === true }),
    })
  }
  const buffer = await fs.readFile(record.filePath)
  if (record.format === 'epub') return finish(parseEpub(buffer, record.filePath))
  if (record.format === 'pdf') {
    if (options.visionPdf) {
      return finish(
        await parsePdfWithVision({
          buffer,
          sourcePath: record.filePath,
          config: getActiveSettings('notes'),
          maintainFormat: options.visionPdfMaintainFormat === true,
          pages: options.visionPdfPages,
          dataDir,
          extractStructure: options.visionPdfStructure !== false,
          onProgress: (done, total) => onDoclingProgress?.({ phase: 'pages', done, total }),
          signal,
        }),
      )
    }
    if (options.deepPdf) {
      const info = await readPdfOutlineFile(record.filePath)
      return finish(
        await parsePdfWithDocling({
          sourcePath: record.filePath,
          dataDir,
          outline: info.outline,
          title: info.title,
          author: info.author,
          onProgress: onDoclingProgress,
          signal,
        }),
      )
    }
    const imageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'thinread-pdf-pages-'))
    try {
      return finish(await parsePdf(buffer, record.filePath, { imageDir }))
    } finally {
      await fs.rm(imageDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  if (record.format === 'mobi') return finish(await parseMobi(buffer, record.filePath))
  const text = decodeText(buffer)
  return finish({
    title: record.title,
    author: record.author,
    chapters:
      record.format === 'url'
        ? chaptersFromHtml(text, record.title, { skipReferences: options.skipReferences === true })
        : splitTextIntoChapters(text, record.title, { skipReferences: options.skipReferences === true }),
  })
}

export async function importHighlightEntries(
  entries: HighlightEntry[],
  dataDir: string,
  options: { mergeExisting?: boolean } = {},
): Promise<HighlightImportResult> {
  if (entries.length === 0) throw new Error('没有从文件里读出划线。')
  const groups = groupHighlights(entries)
  const books: BookSummary[] = []
  let highlights = 0
  const existingBooks = options.mergeExisting ? listBooks() : []
  const titleKey = (value: string): string =>
    value.toLowerCase().replace(/\s+/g, '').replace(/[“”"'‘’「」『』（）()【】\[\]…—–\-·、，,。.；;：:！!？?《》<>]/g, '')
  const findExisting = (title: string, author: string): BookSummary | null => {
    const wanted = titleKey(title)
    const candidates = existingBooks.filter((book) => titleKey(book.title) === wanted)
    if (candidates.length === 0) return null
    if (!author.trim()) {
      // 画线文件里没有作者信息时只在「同名候选唯一」时合并。
      // 多个同名候选（不同版本、同名他书）一律走新建：`candidates[0]` 取决于 listBooks() 的
      // 返回顺序，猜错会把用户的划线静默塞进另一本书。
      return candidates.length === 1 ? (candidates[0] ?? null) : null
    }
    const wantedAuthor = titleKey(author)
    return candidates.find((book) => titleKey(book.author) === wantedAuthor) ?? null
  }

  const addNotes = (bookId: string, chapterId: string | null, groupEntries: typeof entries): number => {
    let added = 0
    for (const entry of groupEntries) {
      // 同一段划线重复导出时合并出来的多条备注都要带上，不能只留第一条。
      const notes = noteBody(entry)
      const content = entry.text
        ? `${entry.text}${notes ? `\n\n笔记：${notes}` : ''}`
        : notes
      if (!content.trim()) continue
      createNote({
        bookId,
        chapterId,
        kind: 'highlight',
        title: (entry.text || notes).replace(/\s+/g, ' ').trim().slice(0, 56),
        content,
        quote: entry.text || null,
        tags: entry.tags,
      })
      added++
    }
    return added
  }

  const bodyFor = (group: (typeof groups)[number]): string =>
    group.entries
      .map((entry, index) => {
        const parts = [`## 划线 ${index + 1}`]
        if (entry.location) parts.push(`位置：${entry.location}`)
        const notes = noteBody(entry)
        parts.push(entry.text || notes)
        if (entry.text && notes) parts.push(`笔记：${notes}`)
        return parts.join('\n\n')
      })
      .join('\n\n')

  for (const group of groups) {
    const body = bodyFor(group)
    const existing = findExisting(group.title, group.author)
    if (existing) {
      try {
        const chapterId = appendChapter(existing.id, { title: '划线摘录', text: body, html: null })
        highlights += addNotes(existing.id, chapterId, group.entries)
        const summary = getBookSummary(existing.id)
        if (summary) books.push(summary)
      } catch (error) {
        throw error
      }
      continue
    }

    const bookId = crypto.randomUUID()
    const bookDir = path.join(dataDir, 'books', bookId)
    await fs.mkdir(bookDir, { recursive: true })
    const sourceText = `# ${group.title}\n\n${group.author ? `作者：${group.author}\n\n` : ''}${body}`
    const storedPath = path.join(bookDir, 'source-highlights.txt')
    await fs.writeFile(storedPath, sourceText, 'utf8')
    try {
      const book = insertBook(
        {
          title: group.title,
          author: group.author,
          format: 'text',
          filePath: storedPath,
        },
        [{ title: '划线摘录', text: body, html: null }],
        bookId,
      )
      const chapterId = getChapters(book.id)[0]?.id ?? null
      highlights += addNotes(book.id, chapterId, group.entries)
      const summary = getBookSummary(book.id)
      if (summary) books.push(summary)
      // existingBooks 是导入开始前的一次性快照：把刚建好的书补进去，
      // 同一批里标题/作者相同的后续 group 才会合并到这本书而不是再建一本同名的。
      if (summary && options.mergeExisting) existingBooks.push(summary)
    } catch (error) {
      await rollbackImport(bookId, bookDir)
      throw error
    }
  }
  return { books, highlights }
}

export async function importHighlightsFile(
  sourcePath: string,
  dataDir: string,
  options: { mergeExisting?: boolean } = {},
): Promise<HighlightImportResult> {
  // Kindle 的 My Clippings.txt 常见 UTF-8 BOM 与 UTF-16LE，Readwise CSV 也有 GBK 变体。
  const text = decodeText(await fs.readFile(sourcePath))
  const entries = parseHighlightsFile(text, path.basename(sourcePath))
  if (entries.length === 0) {
    throw new Error('没有从文件里读出划线。支持 Readwise CSV 和 Kindle 的 My Clippings.txt。')
  }
  return importHighlightEntries(entries, dataDir, options)
}

export async function importScannedPdf(
  sourcePath: string,
  dataDir: string,
  onProgress?: (progress: OcrProgress) => void,
  signal?: AbortSignal,
  options: OcrImportOptions = {},
): Promise<BookSummary> {
  const buffer = await fs.readFile(sourcePath)
  const parsed = await parseScannedPdf(sourcePath, onProgress, signal, options)
  const bookId = crypto.randomUUID()
  const bookDir = path.join(dataDir, 'books', bookId)
  await fs.mkdir(bookDir, { recursive: true })
  const storedPdf = path.join(bookDir, 'source.pdf')
  const storedText = path.join(bookDir, 'source-ocr.txt')
  await fs.writeFile(storedPdf, buffer)
  await fs.writeFile(storedText, parsed.sourceText, 'utf8')
  try {
    return await persistParsedBook(parsed, 'pdf-ocr', storedPdf, bookId, dataDir, { skipToc: true })
  } catch (error) {
    await rollbackImport(bookId, bookDir)
    throw error
  }
}

export async function importTextBook(input: TextImportInput, dataDir: string): Promise<BookSummary> {
  const text = input.text.replace(/\r\n?/g, '\n').trim()
  if (text.length < 20) throw new Error('至少输入一段可阅读的正文。')
  const title = input.title?.trim() || '未命名文本'
  const splitChapters = splitTextIntoChapters(text, title, { skipReferences: input.skipReferences === true })
  const chapters = withoutReferenceChapters(
    input.skipReferences ? stripReferencesFromChapters(splitChapters) : splitChapters,
    input,
  )
  if (chapters.length === 0) throw new Error('没有从文本中读出可阅读的章节。')
  const parsed = { title, author: input.author?.trim() ?? '', chapters }
  const bookId = crypto.randomUUID()
  const bookDir = path.join(dataDir, 'books', bookId)
  await fs.mkdir(bookDir, { recursive: true })
  const storedPath = path.join(bookDir, 'source.txt')
  await fs.writeFile(storedPath, text, 'utf8')
  try {
    return await persistParsedBook(parsed, 'text', storedPath, bookId, dataDir)
  } catch (error) {
    await rollbackImport(bookId, bookDir)
    throw error
  }
}

/**
 * 网页来源的正文一律在入库前过一遍白名单净化。
 *
 * 抓来的 HTML 会在 `Reader.tsx` 里用 `dangerouslySetInnerHTML` 渲染，而 `parseUrl` 只删标签、
 * 不动属性：`<div onclick=…>`、`<img onerror=…>`、`javascript:` 链接都可能原样进库。
 * 这里复用 epub/mobi/text-book 用的 `sanitizeChapterHtml`，保持 `title`/`text` 与
 * `data:` 图片（含 `data-img-id` 占位）不变。
 */
function sanitizeImportedChapters(chapters: NewChapter[]): NewChapter[] {
  return chapters.map((chapter) =>
    typeof chapter.html === 'string' && chapter.html.trim()
      ? { ...chapter, html: sanitizeChapterHtml(chapter.html) }
      : chapter,
  )
}

export async function importUrlBook(
  rawUrl: string,
  dataDir: string,
  options: ImportBookOptions = {},
): Promise<BookSummary> {
  const parsed = await parseUrl(rawUrl, { skipReferences: options.skipReferences === true })
  const bookId = crypto.randomUUID()
  const bookDir = path.join(dataDir, 'books', bookId)
  await fs.mkdir(bookDir, { recursive: true })
  const storedPath = path.join(bookDir, 'source.html')
  await fs.writeFile(storedPath, parsed.html, 'utf8')
  try {
    return await persistParsedBook(
      {
        title: parsed.title,
        author: parsed.author,
        chapters: sanitizeImportedChapters(
          withoutReferenceChapters(
            options.skipReferences ? stripReferencesFromChapters(parsed.chapters) : parsed.chapters,
            options,
          ),
        ),
      },
      'url',
      storedPath,
      bookId,
      dataDir,
    )
  } catch (error) {
    await rollbackImport(bookId, bookDir)
    throw error
  }
}
