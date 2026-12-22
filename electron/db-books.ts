import crypto from 'node:crypto'


import { cleanTitle } from './db-book-meta.js'
import type { DatabaseSync } from 'node:sqlite'

import type {
  BookFormat,
  BookGenre,
  BookShelfStatus,
  BookSummary,
  BookTranslationInfo,
  ChapterContent,
  ChapterFlag,
  ChapterFlagSource,
  ChapterKind,
  ChapterMeta,
  ReaderStyle,
  RemovedPart } from '../shared/types.js'


import { detectBookLanguage } from './book-language.js'
import { htmlToText } from './html.js'

import { parseNoteReport } from './db-notes.js'
import { getDatabase, withTransaction } from './database.js'
import { normalizeReaderStyle, parseStyleJson } from './reader-style.js'

export {
  BOOK_TRASH_RETENTION_DAYS,
  deleteBook,
  emptyBookTrash,
  listTrashedBooks,
  pruneBookTrash,
  purgeTrashedBook,
  restoreTrashedBook,
  saveBookTrash,
  snapshotBookForTrash,
} from './db-book-trash.js'

import { ensureCurrentChapter } from './db-chapter-trash.js'
export * from './db-chapter-trash.js'
export * from './db-book-meta.js'

const database = getDatabase

/**
 * 大事务拆批：3000 章的书如果一次性写进单个同步事务，主进程事件循环会被整段占住
 * （窗口掉帧、IPC 排队）。按固定批大小分多个事务，异步路径在批次之间让出事件循环。
 * 首事务失败时删除半本书（外键级联清掉已插入章节），保持「失败不留半成品」的口径。
 */
const CHAPTER_WRITE_BATCH = 400

/** 批量向数据库插入新章节记录。 */
function chapterBatchInsert(
  conn: DatabaseSync,
  chapters: NewChapter[],
  bookId: string,
  from: number,
  to: number,
  onCreated?: (id: string, chapter: NewChapter, index: number) => void,
): void {
  const insert = conn.prepare(
    'INSERT INTO chapters (id, book_id, idx, title, text, html, chars, hidden, kind, reason, classified_by, part_title, part_index, is_part) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  for (let index = from; index < to; index++) {
    const chapter = chapters[index]!
    const id = crypto.randomUUID()
    insert.run(
      id,
      bookId,
      index,
      chapter.title,
      chapter.text,
      chapter.html,
      chapter.text.length,
      chapter.hidden ? 1 : 0,
      chapter.kind ?? 'content',
      chapter.reason ?? null,
      chapter.classifiedBy ?? null,
      chapter.partTitle ?? null,
      chapter.partIndex ?? null,
      chapter.isPart ? 1 : 0,
    )
    onCreated?.(id, chapter, index)
  }
}

/** 清理写入中断后残留的书籍记录。 */
function removeHalfWrittenBook(bookId: string): void {
  try {
    database().prepare('DELETE FROM books WHERE id = ?').run(bookId)
  } catch {
    // 清理失败不覆盖原始错误。
  }
}

/** 逐批写入的异步让出点：每批之间给事件循环一个处理窗口/输入的机会。 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/**
 * 整本写入的分批驱动：每批一个事务，`yield` 标记「可以让出事件循环」的点。
 * 同步消费者排空即可；异步导入在两次 `next()` 之间让出，主线程不再被 3000 章一口气占住。
 */
function* insertBookSteps(book: NewBook, chapters: NewChapter[], bookId: string): Generator<void, void, void> {
  const conn = database()
  const now = new Date().toISOString()
  let written = 0
  let bookRowInserted = false
  try {
    do {
      const to = Math.min(chapters.length, written + CHAPTER_WRITE_BATCH)
      const first = !bookRowInserted
      withTransaction(() => {
        if (first) {
          conn
            .prepare(
              "INSERT INTO books (id, title, author, format, file_path, cover_path, created_at, last_opened_at, shelf_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inbox')",
            )
            .run(bookId, book.title, book.author, book.format, book.filePath, book.coverPath ?? null, now, now)
        }
        chapterBatchInsert(conn, chapters, bookId, written, to)
      })
      bookRowInserted = true
      written = to
      if (written < chapters.length) yield
    } while (written < chapters.length)
  } catch (error) {
    if (bookRowInserted) removeHalfWrittenBook(bookId)
    throw error
  }
}

/** 完成已插入书籍。 */
function finishInsertedBook(bookId: string): BookSummary {
  const summary = getBookSummary(bookId)
  if (!summary) throw new Error('书籍写入失败')
  return summary
}

/** 分批写整本书，批次之间让出事件循环（导入路径用）。 */
export async function insertBookAsync(
  book: NewBook,
  chapters: NewChapter[],
  bookId: string = crypto.randomUUID(),
): Promise<BookSummary> {
  const steps = insertBookSteps(book, chapters, bookId)
  while (!steps.next().done) await yieldToEventLoop()
  return finishInsertedBook(bookId)
}

export interface NewBook {
  title: string
  author: string
  format: BookFormat
  filePath: string
  coverPath?: string | null
}

export interface BookRecord {
  id: string
  title: string
  author: string
  format: BookFormat
  filePath: string
}

export interface NewChapter {
  title: string
  text: string
  html: string | null
  hidden?: boolean
  kind?: ChapterKind
  reason?: string | null
  classifiedBy?: ChapterFlagSource | null
  partTitle?: string | null
  partIndex?: number | null
  isPart?: boolean
}

interface BookRow {
  id: string
  title: string
  author: string
  format: string
  genre: string
  cover_path: string | null
  file_path: string
  created_at: string
  last_opened_at: string | null
  current_chapter_id: string | null
  chapter_count: number
  hidden_chapter_count: number
  read_count: number | null
  note_count: number
  total_chars: number
  read_chars: number | null
  current_chapter_idx: number | null
  shelf_status?: string | null
}

export interface ChapterRow {
  id: string
  book_id: string
  idx: number
  title: string
  text: string
  html: string | null
  chars: number
  hidden: number
  kind: string
  reason: string | null
  classified_by: string | null
  part_title: string | null
  part_index: number | null
  is_part: number
  formatted_html: string | null
  format_removed: string | null
  format_updated_at: string | null
  note_report: string | null
  translated_text: string | null
  translated_html: string | null
  translated_at: string | null
}

export interface ChapterMarkRow {
  start_offset?: number | null
  id: string
  book_id: string
  chapter_id: string
  quote: string
  style: string
  created_at: string
}

export interface ChapterBookmarkRow {
  id: string
  book_id: string
  chapter_id: string
  scroll_ratio: number
  scroll_top: number
  page: number | null
  label: string
  quote: string | null
  created_at: string
}

export interface ChapterPositionRow {
  chapter_id: string
  book_id: string
  scroll_ratio: number
  scroll_top: number
  page: number | null
  updated_at: string
}

export interface ChapterTrashPayload {
  chapter: ChapterRow
  notes: NoteRow[]
  marks: ChapterMarkRow[]
  bookmarks: ChapterBookmarkRow[]
  position: ChapterPositionRow | null
}

export interface NoteRow {
  id: string
  book_id: string
  chapter_id: string | null
  kind: string
  title: string
  content: string
  quote: string | null
  quote_verified: number
  author: string
  edited: number
  tags: string
  section: string | null
  importance: number | null
  role: string | null
  color: string | null
  expansion: string | null
  created_at: string
  updated_at: string
}

/** 插入书籍。 */
export function insertBook(book: NewBook, chapters: NewChapter[], bookId: string = crypto.randomUUID()): BookSummary {
  // 与 insertBookAsync 同一套分批事务；同步调用方（备份恢复、冒烟测试）不让出事件循环。
  const steps = insertBookSteps(book, chapters, bookId)
  while (!steps.next().done) {
    /* 同步排空 */
  }
  return finishInsertedBook(bookId)
}

/** 合并书籍。 */
export function mergeBooks(
  bookIds: string[],
  title: string,
  author: string,
  mergedFilePath?: string,
): BookSummary {
  const ids = [...new Set(bookIds.filter(Boolean))]
  if (ids.length < 2) throw new Error('至少选择两本书才能合并。')
  const conn = database()
  const target = getBookSummary(ids[0]!)
  if (!target) throw new Error('找不到要合并的书。')
  const now = new Date().toISOString()
  withTransaction(() => {
    let nextIdx =
      (conn.prepare('SELECT COALESCE(MAX(idx), -1) AS max_idx FROM chapters WHERE book_id = ?').get(target.id) as { max_idx: number })
        .max_idx + 1
    // 语句都提出循环外：每本书、每章都重新 prepare 同一条 SQL，等于让 SQLite 反复编译。
    const chapterIdsOf = conn.prepare('SELECT id FROM chapters WHERE book_id = ? ORDER BY idx')
    const moveChapter = conn.prepare('UPDATE chapters SET book_id = ?, idx = ? WHERE id = ?')
    const moveNotesOfChapter = conn.prepare('UPDATE notes SET book_id = ? WHERE chapter_id = ?')
    const moveNotesOfBook = conn.prepare('UPDATE notes SET book_id = ? WHERE book_id = ?')
    const moveNoteTrash = conn.prepare('UPDATE note_trash SET book_id = ? WHERE book_id = ?')
    const moveChapterTrash = conn.prepare('UPDATE chapter_trash SET book_id = ? WHERE book_id = ?')
    // 这三张表按 book_id 级联删除，章节已搬到目标书，book_id 也要跟着改，否则 DELETE 会连带清掉划线/书签/阅读位置。
    const moveReaderMarks = conn.prepare('UPDATE reader_marks SET book_id = ? WHERE book_id = ?')
    const moveBookmarks = conn.prepare('UPDATE bookmarks SET book_id = ? WHERE book_id = ?')
    const moveReadingPositions = conn.prepare('UPDATE reading_positions SET book_id = ? WHERE book_id = ?')
    const deleteBook = conn.prepare('DELETE FROM books WHERE id = ?')
    // 存在性检查用 `SELECT 1`：getBookSummary 会在事务里跑整段聚合 CTE（全表扫 chapters + notes），
    // 每本源书一次，合并多本大书时开销被放大得很明显。
    const bookExists = conn.prepare('SELECT 1 AS found FROM books WHERE id = ?')
    for (const sourceId of ids.slice(1)) {
      if (!bookExists.get(sourceId)) continue
      const chapters = chapterIdsOf.all(sourceId) as unknown as Array<{ id: string }>
      for (const chapter of chapters) {
        moveChapter.run(target.id, nextIdx++, chapter.id)
        moveNotesOfChapter.run(target.id, chapter.id)
      }
      moveNotesOfBook.run(target.id, sourceId)
      moveNoteTrash.run(target.id, sourceId)
      moveChapterTrash.run(target.id, sourceId)
      moveReaderMarks.run(target.id, sourceId)
      moveBookmarks.run(target.id, sourceId)
      moveReadingPositions.run(target.id, sourceId)
      deleteBook.run(sourceId)
    }
    conn
      .prepare('UPDATE books SET title = ?, author = ?, last_opened_at = ? WHERE id = ?')
      .run(cleanTitle(title || target.title, '书名'), author.trim() || target.author, now, target.id)
    if (mergedFilePath) conn.prepare("UPDATE books SET file_path = ?, format = 'text' WHERE id = ?").run(mergedFilePath, target.id)
  })
  const merged = getBookSummary(target.id)
  if (!merged) throw new Error('合并失败。')
  return merged
}

/** 把从某一章开始的章节移到一本新书；原书保留前面的章节。 */
export function splitBook(
  bookId: string,
  fromChapterId: string,
  title: string,
  filePath: string,
  newBookId: string = crypto.randomUUID(),
  sourceFilePath?: string,
): BookSummary {
  const conn = database()
  const source = getBookSummary(bookId)
  if (!source) throw new Error('找不到这本书。')
  const chapters = getChapters(bookId)
  const splitIndex = chapters.findIndex((chapter) => chapter.id === fromChapterId)
  if (splitIndex <= 0 || splitIndex >= chapters.length) {
    throw new Error('请选择书中间的章节作为拆分点，拆分后两边都要有内容。')
  }
  const moved = chapters.slice(splitIndex)
  const now = new Date().toISOString()
  withTransaction(() => {
    conn
      .prepare(
        'INSERT INTO books (id, title, author, format, file_path, created_at, last_opened_at, current_chapter_id, style_json) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL)',
      )
      .run(newBookId, cleanTitle(title || `${source.title} · 下篇`, '书名'), source.author, 'text', filePath, now)
    moved.forEach((chapter, index) => {
      conn.prepare('UPDATE chapters SET book_id = ?, idx = ? WHERE id = ?').run(newBookId, index, chapter.id)
      conn.prepare('UPDATE notes SET book_id = ? WHERE chapter_id = ?').run(newBookId, chapter.id)
      conn.prepare('UPDATE note_trash SET book_id = ? WHERE chapter_id = ?').run(newBookId, chapter.id)
      conn.prepare('UPDATE chapter_trash SET book_id = ? WHERE id = ?').run(newBookId, chapter.id)
      // 划线/书签/阅读位置按 book_id 关联，章节搬走后不改就留在原书里（新书看不到，旧书挂错）。
      conn.prepare('UPDATE reader_marks SET book_id = ? WHERE chapter_id = ?').run(newBookId, chapter.id)
      conn.prepare('UPDATE bookmarks SET book_id = ? WHERE chapter_id = ?').run(newBookId, chapter.id)
      conn.prepare('UPDATE reading_positions SET book_id = ? WHERE chapter_id = ?').run(newBookId, chapter.id)
    })
    conn
      .prepare('UPDATE books SET current_chapter_id = NULL, last_opened_at = ? WHERE id = ?')
      .run(now, bookId)
    if (sourceFilePath) conn.prepare("UPDATE books SET file_path = ?, format = 'text' WHERE id = ?").run(sourceFilePath, bookId)
  })
  const split = getBookSummary(newBookId)
  if (!split) throw new Error('拆分失败。')
  return split
}

const BOOK_SELECT = `WITH chapter_stats AS (
    SELECT book_id,
      SUM(CASE WHEN hidden = 0 THEN 1 ELSE 0 END) AS chapter_count,
      SUM(CASE WHEN hidden = 1 THEN 1 ELSE 0 END) AS hidden_chapter_count,
      SUM(CASE WHEN hidden = 0 THEN chars ELSE 0 END) AS total_chars
    FROM chapters GROUP BY book_id
  ),
  note_stats AS (
    SELECT book_id, COUNT(*) AS note_count FROM notes GROUP BY book_id
  ),
  current_pos AS (
    SELECT b.id AS book_id, COALESCE(c.idx, -1) AS current_idx
    FROM books b LEFT JOIN chapters c ON c.id = b.current_chapter_id
  ),
  read_stats AS (
    SELECT c.book_id,
      SUM(CASE WHEN c.hidden = 0 AND c.idx <= cp.current_idx THEN 1 ELSE 0 END) AS read_count,
      SUM(CASE WHEN c.hidden = 0 AND c.idx <= cp.current_idx THEN c.chars ELSE 0 END) AS read_chars
    FROM chapters c JOIN current_pos cp ON cp.book_id = c.book_id
    GROUP BY c.book_id
  )
  SELECT b.*,
    COALESCE(cs.chapter_count, 0) AS chapter_count,
    COALESCE(cs.hidden_chapter_count, 0) AS hidden_chapter_count,
    COALESCE(rs.read_count, 0) AS read_count,
    COALESCE(ns.note_count, 0) AS note_count,
    COALESCE(cs.total_chars, 0) AS total_chars,
    COALESCE(rs.read_chars, 0) AS read_chars,
    cp.current_idx AS current_chapter_idx
  FROM books b
  LEFT JOIN chapter_stats cs ON cs.book_id = b.id
  LEFT JOIN note_stats ns ON ns.book_id = b.id
  LEFT JOIN current_pos cp ON cp.book_id = b.id
  LEFT JOIN read_stats rs ON rs.book_id = b.id`

/** 列出书籍。 */
export function listBooks(): BookSummary[] {
  const rows = database()
    .prepare(`${BOOK_SELECT} ORDER BY COALESCE(b.last_opened_at, b.created_at) DESC`)
    .all() as unknown as BookRow[]
  return rows.map(mapBook)
}

const SHELF_STATUSES = new Set(['inbox', 'reading', 'finished', 'archived'])

/** 设置书籍书架状态。 */
export function setBookShelfStatus(bookId: string, status: BookShelfStatus): BookSummary {
  if (!SHELF_STATUSES.has(status)) throw new Error('书架状态无效。')
  const result = database().prepare('UPDATE books SET shelf_status = ? WHERE id = ?').run(status, bookId)
  if (Number(result.changes) === 0) throw new Error('这本书不存在。')
  const updated = getBookSummary(bookId)
  if (!updated) throw new Error('这本书不存在。')
  return updated
}

/** 获取书籍摘要。 */
export function getBookSummary(bookId: string): BookSummary | null {
  const row = database().prepare(`${BOOK_SELECT} WHERE b.id = ?`).get(bookId) as unknown as
    | BookRow
    | undefined
  return row ? mapBook(row) : null
}

/** 判断整本书是否以可见正文中的外文为主，并统计已有译文的章节数。 */
export function getBookTranslationInfo(bookId: string): BookTranslationInfo {
  const rows = database()
    .prepare(
      `SELECT id, text, translated_html
       FROM chapters
       WHERE book_id = ?
         AND hidden = 0
         AND kind IN ('content', 'front', 'unknown')
       ORDER BY idx`,
    )
    .all(bookId) as unknown as Array<{
    id: string
    text: string
    translated_html: string | null
  }>
  const language = detectBookLanguage(rows.map((row) => row.text))
  return {
    foreign: language.foreign,
    language: language.language,
    ratio: language.ratio,
    total: rows.length,
    translated: rows.filter((row) => Boolean(row.translated_html?.trim())).length,
  }
}

/** 设置书籍题材。 */
export function setBookGenre(bookId: string, genre: BookGenre): BookSummary {
  const allowed = new Set<BookGenre>([
    'auto',
    'nonfiction',
    'history',
    'historical-fiction',
    'fiction',
    'detective',
    'biography',
    'myth',
    'other',
  ])
  if (!allowed.has(genre)) throw new Error('书籍类型无效。')
  const result = database().prepare('UPDATE books SET genre = ? WHERE id = ?').run(genre, bookId)
  if (Number(result.changes) === 0) throw new Error('这本书不存在。')
  const updated = getBookSummary(bookId)
  if (!updated) throw new Error('这本书不存在。')
  return updated
}

/** 将数据库书籍行转换为书籍摘要对象。 */
function mapBook(row: BookRow): BookSummary {
  const chapterCount = Number(row.chapter_count ?? 0)
  const readCount = Number(row.read_count ?? 0)
  const currentIdx = row.current_chapter_idx == null ? -1 : Number(row.current_chapter_idx)
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    format: row.format as BookFormat,
    genre: (row.genre as BookGenre) || 'auto',
    hasCover: Boolean(row.cover_path) || row.format === 'epub',
    chapterCount,
    hiddenChapterCount: Number(row.hidden_chapter_count ?? 0),
    noteCount: Number(row.note_count ?? 0),
    totalChars: Number(row.total_chars ?? 0),
    readChars: Number(row.read_chars ?? 0),
    createdAt: row.created_at,
    lastOpenedAt: row.last_opened_at,
    currentChapterId: row.current_chapter_id,
    currentChapterIdx: currentIdx,
    progress: chapterCount === 0 ? 0 : Math.min(1, readCount / chapterCount),
    shelfStatus: (row.shelf_status as BookShelfStatus) || 'reading',
  }
}

/** 设置进度。 */
export function setProgress(bookId: string, chapterId: string): void {
  const conn = database()
  // 归属校验：`books:progress` 把 renderer 传来的两个 id 原样透传到这里。若不校验，
  // 写入别的书的章节后 BOOK_SELECT 的 current_pos 会取到那本书的 idx，
  // 该书的 read_count / read_chars / progress 会被一起污染（进度显示 100% 或倒退）。
  const owned = conn.prepare('SELECT 1 AS ok FROM chapters WHERE id = ? AND book_id = ?').get(chapterId, bookId)
  if (!owned) {
    console.warn('[db] 忽略不属于该书的阅读进度', { bookId, chapterId })
    return
  }
  conn
    .prepare(
      "UPDATE books SET current_chapter_id = ?, last_opened_at = ?, shelf_status = CASE WHEN shelf_status = 'inbox' THEN 'reading' ELSE shelf_status END WHERE id = ?",
    )
    .run(chapterId, new Date().toISOString(), bookId)
}

interface CurrentChapterRow {
  book_id: string
  hidden: number
  kind: string
  reason: string | null
  classified_by: string | null
}

/** 应用章节标记。 */
export function applyChapterFlags(flags: ChapterFlag[]): void {
  const conn = database()
  const books = new Set<string>()
  withTransaction(() => {
    for (const flag of flags) {
      const row = conn
        .prepare('SELECT book_id, hidden, kind, reason, classified_by FROM chapters WHERE id = ?')
        .get(flag.chapterId) as unknown as CurrentChapterRow | undefined
      if (!row) continue
      books.add(row.book_id)
      conn
        .prepare('UPDATE chapters SET hidden = ?, kind = ?, reason = ?, classified_by = ? WHERE id = ?')
        .run(
          flag.hidden ? 1 : 0,
          flag.kind ?? row.kind,
          flag.reason === undefined ? row.reason : flag.reason,
          flag.classifiedBy ?? row.classified_by,
          flag.chapterId,
        )
    }
    for (const bookId of books) ensureCurrentChapter(conn, bookId)
  })
}


/** 将数据库章节行转换为章节元数据。 */
function mapChapterMeta(row: ChapterRow): ChapterMeta {
  return {
    id: row.id,
    idx: Number(row.idx),
    title: row.title,
    chars: Number(row.chars),
    hidden: Number(row.hidden) === 1,
    kind: (row.kind as ChapterKind) ?? 'content',
    reason: row.reason,
    classifiedBy: (row.classified_by as ChapterFlagSource | null) ?? null,
    partTitle: row.part_title,
    partIndex: row.part_index == null ? null : Number(row.part_index),
    isPart: Number(row.is_part) === 1,
  }
}

/** 获取章节。 */
export function getChapters(bookId: string): ChapterMeta[] {
  const rows = database()
    .prepare(
      'SELECT id, idx, title, chars, hidden, kind, reason, classified_by, part_title, part_index, is_part FROM chapters WHERE book_id = ? ORDER BY idx',
    )
    .all(bookId) as unknown as ChapterRow[]
  return rows.map(mapChapterMeta)
}

export interface ChapterText {
  id: string
  title: string
  text: string
}

/**
 * 批量取章节正文。`getChapters()` 只查元数据（不含 `text`），
 * 「先 getChapters() 再逐章 getChapter()」会退化成 N+1 次查询：
 * 合并书籍、整书覆盖度检查这类要遍历全书的场景一次就能取完。
 */
export function getChapterTexts(
  bookId: string,
  options: { includeHidden?: boolean; limit?: number } = {},
): ChapterText[] {
  const conditions = ['book_id = ?']
  if (options.includeHidden !== true) conditions.push('hidden = 0')
  const limit = Number.isFinite(options.limit) && (options.limit ?? 0) > 0 ? ` LIMIT ${Math.floor(options.limit!)}` : ''
  const rows = database()
    .prepare(`SELECT id, title, text FROM chapters WHERE ${conditions.join(' AND ')} ORDER BY idx${limit}`)
    .all(bookId) as unknown as Array<{ id: string; title: string; text: string | null }>
  return rows.map((row) => ({ id: row.id, title: row.title, text: row.text ?? '' }))
}

/**
 * 已经有 HTML 译文的章节 id。
 * `getChapters()` 只查元数据（不含 translated_html），「只处理还没有译文的章节」需要这份补充信息。
 */
export function listTranslatedChapterIds(bookId: string): Set<string> {
  const rows = database()
    .prepare(
      `SELECT id FROM chapters
       WHERE book_id = ? AND translated_html IS NOT NULL AND trim(translated_html) <> ''`,
    )
    .all(bookId) as unknown as Array<{ id: string }>
  return new Set(rows.map((row) => row.id))
}

/** 只读取关联了划线笔记的摘录，避免合并时加载整本书。 */
export function getHighlightBodies(bookId: string): string[] {
  const rows = database().prepare(`
    SELECT text FROM chapters WHERE book_id = ? AND title = '划线摘录'
      AND id IN (SELECT chapter_id FROM notes WHERE book_id = ? AND kind = 'highlight')
  `).all(bookId, bookId)
  return rows.map(row => String(row.text))
}

/** 获取章节。 */
export function getChapter(chapterId: string): ChapterContent {
  const row = database().prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId) as unknown as
    | ChapterRow
    | undefined
  if (!row) throw new Error('章节不存在')
  return {
    ...mapChapterMeta(row),
    bookId: row.book_id,
    text: row.text,
    html: row.html,
    formattedHtml: row.formatted_html,
    removed: parseRemoved(row.format_removed),
    noteReport: parseNoteReport(row.note_report),
    translatedText: row.translated_text,
    translatedHtml: row.translated_html,
    translatedAt: row.translated_at,
  }
}

/** 解析已移除。 */
function parseRemoved(raw: string | null): RemovedPart[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => ({
        reason: String(item.reason ?? '无关内容'),
        text: String(item.text ?? ''),
        verified: item.verified === true,
      }))
      .filter((item) => item.text.length > 0)
  } catch {
    return []
  }
}

/** 排版后同步更新 chars，书架总字数和阅读进度才会反映实际正文。 */
export function saveChapterFormat(chapterId: string, html: string, removed: RemovedPart[]): number {
  const chars = htmlToText(html).length
  database()
    .prepare('UPDATE chapters SET formatted_html = ?, format_removed = ?, format_updated_at = ?, chars = ? WHERE id = ?')
    .run(html, JSON.stringify(removed), new Date().toISOString(), chars, chapterId)
  return chars
}

/** 保存章节内容。 */
export function saveChapterContent(chapterId: string, html: string): number {
  const chars = htmlToText(html).length
  database()
    .prepare('UPDATE chapters SET formatted_html = ?, format_removed = NULL, format_updated_at = ?, chars = ? WHERE id = ?')
    .run(html, new Date().toISOString(), chars, chapterId)
  return chars
}

/** 保存章节翻译。 */
export function saveChapterTranslation(
  chapterId: string,
  html: string,
  text: string,
): { translatedAt: string } {
  const translatedAt = new Date().toISOString()
  database()
    .prepare('UPDATE chapters SET translated_text = ?, translated_html = ?, translated_at = ? WHERE id = ?')
    .run(text, html, translatedAt, chapterId)
  return { translatedAt }
}

/** 重置章节格式。 */
export function resetChapterFormat(chapterId: string): number {
  database()
    .prepare(
      'UPDATE chapters SET formatted_html = NULL, format_removed = NULL, format_updated_at = NULL, chars = LENGTH(text) WHERE id = ?',
    )
    .run(chapterId)
  const row = database().prepare('SELECT chars FROM chapters WHERE id = ?').get(chapterId) as { chars?: number } | undefined
  return Number(row?.chars ?? 0)
}

/** 获取书籍样式。 */
export function getBookStyle(bookId: string): ReaderStyle {
  const row = database().prepare('SELECT style_json FROM books WHERE id = ?').get(bookId) as
    | { style_json: string | null }
    | undefined
  if (!row) throw new Error('找不到这本书')
  return parseStyleJson(row.style_json)
}

/** 保存书籍样式。 */
export function saveBookStyle(bookId: string, style: unknown): ReaderStyle {
  const normalized = normalizeReaderStyle(style)
  database().prepare('UPDATE books SET style_json = ? WHERE id = ?').run(JSON.stringify(normalized), bookId)
  return normalized
}

/** 获取书籍记录。 */
export function getBookRecord(bookId: string): BookRecord | null {
  const row = database()
    .prepare('SELECT id, title, author, format, file_path FROM books WHERE id = ?')
    .get(bookId) as
    | { id: string; title: string; author: string; format: string; file_path: string }
    | undefined
  if (!row) return null
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    format: row.format as BookFormat,
    filePath: row.file_path,
  }
}

/** 用新的目录替换一本书的章节；旧笔记优先按引用原文、其次按章节标题重新归属。 */
function* replaceBookChapterSteps(
  bookId: string,
  parsed: { title: string; author: string; chapters: NewChapter[] },
): Generator<void, void, void> {
  const conn = database()
  const now = new Date().toISOString()
  const oldNotes = conn
    .prepare(
      `SELECT n.id, n.quote, c.title AS chapter_title
       FROM notes n LEFT JOIN chapters c ON c.id = n.chapter_id
       WHERE n.book_id = ?`,
    )
    .all(bookId) as unknown as Array<{ id: string; quote: string | null; chapter_title: string | null }>

  /** 规范化输入数据。 */
  const normalize = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[\s　]/g, '')
      .replace(/[“”"'‘’「」『』（）()【】\[\]…—–\-·、，,。.；;：:！!？?《》<>]/g, '')

  // delete FROM chapters 会按外键级联删掉划线/书签/阅读位置，重建后要靠这些快照按引用原文回挂。
  const oldMarks = conn
    .prepare(
      `SELECT m.id, m.quote, m.style, m.start_offset, m.created_at, c.title AS chapter_title
       FROM reader_marks m LEFT JOIN chapters c ON c.id = m.chapter_id
       WHERE m.book_id = ?`,
    )
    .all(bookId) as unknown as Array<{
    id: string
    quote: string
    style: string
    start_offset: number | null
    created_at: string
    chapter_title: string | null
  }>
  const oldBookmarks = conn
    .prepare(
      `SELECT b.id, b.quote, b.scroll_ratio, b.scroll_top, b.page, b.label, b.created_at, c.title AS chapter_title
       FROM bookmarks b LEFT JOIN chapters c ON c.id = b.chapter_id
       WHERE b.book_id = ?`,
    )
    .all(bookId) as unknown as Array<{
    id: string
    quote: string | null
    scroll_ratio: number
    scroll_top: number
    page: number | null
    label: string
    created_at: string
    chapter_title: string | null
  }>
  const oldPositions = conn
    .prepare(
      `SELECT p.scroll_ratio, p.scroll_top, p.page, p.updated_at, c.title AS chapter_title
       FROM reading_positions p LEFT JOIN chapters c ON c.id = p.chapter_id
       WHERE p.book_id = ?`,
    )
    .all(bookId) as unknown as Array<{
    scroll_ratio: number
    scroll_top: number
    page: number | null
    updated_at: string
    chapter_title: string | null
  }>

  const created: Array<{ id: string; title: string; text: string; hidden: boolean; kind: ChapterKind }> = []
  /**
   * 章节正文的归一化缓存。同一章会被「每条笔记 + 每条划线 + 每个书签 + 每个阅读位置」
   * 反复探测，每次都重跑 `normalize(chapter.text)`（toLowerCase + 两轮正则）就是
   * O(笔记数 × 章节数 × 章节长度) 的重复计算，且同步跑在主进程里。这里按章节 id 惰性缓存，
   * 一章最多归一化一次；惰性也保证只用得上的章节才产生副本。
   */
  const normalizedTexts = new Map<string, string>()
  /** 缓存并返回章节规范化后的正文。 */
  const normalizedText = (chapter: { id: string; text: string }): string => {
    const cached = normalizedTexts.get(chapter.id)
    if (cached !== undefined) return cached
    const value = normalize(chapter.text)
    normalizedTexts.set(chapter.id, value)
    return value
  }

  // 语句编译一次就够：原来每条笔记/划线/书签都在循环里重新 prepare 同一条 SQL。
  const setNoteChapter = conn.prepare('UPDATE notes SET chapter_id = ? WHERE id = ?')
  const insertMark = conn.prepare(
    'INSERT OR REPLACE INTO reader_marks (id, book_id, chapter_id, quote, style, created_at, start_offset) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  const insertBookmark = conn.prepare(
    `INSERT OR REPLACE INTO bookmarks
     (id, book_id, chapter_id, scroll_ratio, scroll_top, page, label, quote, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const insertPosition = conn.prepare(
    `INSERT OR REPLACE INTO reading_positions
     (chapter_id, book_id, scroll_ratio, scroll_top, page, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )

  /** 记录章节替换过程中新建的章节 ID。 */
  const trackCreated = (id: string, chapter: NewChapter): void => {
    created.push({
      id,
      title: chapter.title,
      text: chapter.text,
      hidden: chapter.hidden === true,
      kind: chapter.kind ?? 'content',
    })
  }

  // 第一批与「解绑旧归属 + 删除旧章节」同事务；后续每批一个事务，
  // 由驱动在批次之间让出事件循环（同步驱动只是连续排空）。
  withTransaction(() => {
    conn.prepare('UPDATE notes SET chapter_id = NULL WHERE book_id = ?').run(bookId)
    conn.prepare('DELETE FROM chapters WHERE book_id = ?').run(bookId)
    const to = Math.min(parsed.chapters.length, CHAPTER_WRITE_BATCH)
    chapterBatchInsert(conn, parsed.chapters, bookId, 0, to, (id, chapter) => trackCreated(id, chapter))
  })
  for (let from = CHAPTER_WRITE_BATCH; from < parsed.chapters.length; from += CHAPTER_WRITE_BATCH) {
    yield
    const to = Math.min(parsed.chapters.length, from + CHAPTER_WRITE_BATCH)
    withTransaction(() => {
      chapterBatchInsert(conn, parsed.chapters, bookId, from, to, (id, chapter) => trackCreated(id, chapter))
    })
  }
  yield

  withTransaction(() => {
    /** 引用原文优先、找不到再退回章节标题：笔记/划线/书签/阅读位置共用一套归属口径。 */
    const resolveChapter = (needleText: string | null, oldTitle: string | null): string | null => {
      if (needleText) {
        const needle = normalize(needleText).slice(0, 40)
        if (needle.length >= 6) {
          const hit = created.find((chapter) => normalizedText(chapter).includes(needle))?.id
          if (hit) return hit
        }
      }
      if (!oldTitle) return null
      return (
        created.find((chapter) => chapter.title === oldTitle)?.id ??
        created.find((chapter) => chapter.title.includes(oldTitle) || oldTitle.includes(chapter.title))?.id ??
        null
      )
    }

    for (const note of oldNotes) {
      setNoteChapter.run(resolveChapter(note.quote, note.chapter_title), note.id)
    }

    for (const mark of oldMarks) {
      const targetId = resolveChapter(mark.quote, mark.chapter_title)
      // 找不到对应位置就别硬挂到别的章上。
      if (!targetId) continue
      insertMark.run(mark.id, bookId, targetId, mark.quote, mark.style, mark.created_at, mark.start_offset ?? null)
    }
    for (const bookmark of oldBookmarks) {
      const targetId = resolveChapter(bookmark.quote, bookmark.chapter_title)
      if (!targetId) continue
      insertBookmark.run(
          bookmark.id,
          bookId,
          targetId,
          bookmark.scroll_ratio,
          bookmark.scroll_top,
          bookmark.page,
          bookmark.label,
          bookmark.quote,
          bookmark.created_at,
        )
    }
    for (const position of oldPositions) {
      const targetId = resolveChapter(null, position.chapter_title)
      if (!targetId) continue
      insertPosition.run(
        targetId,
        bookId,
        position.scroll_ratio,
        position.scroll_top,
        position.page,
        position.updated_at,
      )
    }

    const first =
      created.find((chapter) => !chapter.hidden && chapter.kind === 'content') ??
      created.find((chapter) => !chapter.hidden) ??
      null
    conn
      .prepare('UPDATE books SET title = ?, author = ?, current_chapter_id = ?, last_opened_at = ? WHERE id = ?')
      .run(parsed.title, parsed.author, first?.id ?? null, now, bookId)
  })
}

/** 完成替换后的书籍章节。 */
function finishReplacedBookChapters(bookId: string): BookSummary {
  const summary = getBookSummary(bookId)
  if (!summary) throw new Error('重新解析失败')
  return summary
}

/** 替换书籍章节。 */
export function replaceBookChapters(
  bookId: string,
  parsed: { title: string; author: string; chapters: NewChapter[] },
): BookSummary {
  const steps = replaceBookChapterSteps(bookId, parsed)
  while (!steps.next().done) {
    /* 同步排空 */
  }
  return finishReplacedBookChapters(bookId)
}

/** 重新解析热路径：章节分批提交，批次之间让出事件循环。 */
export async function replaceBookChaptersAsync(
  bookId: string,
  parsed: { title: string; author: string; chapters: NewChapter[] },
): Promise<BookSummary> {
  const steps = replaceBookChapterSteps(bookId, parsed)
  while (!steps.next().done) await yieldToEventLoop()
  return finishReplacedBookChapters(bookId)
}

/** 在已有书末尾追加一章，用于合并 Readwise/Kindle 划线。 */
export function appendChapter(bookId: string, chapter: NewChapter): string {
  const conn = database()
  const book = conn.prepare('SELECT id FROM books WHERE id = ?').get(bookId) as { id: string } | undefined
  if (!book) throw new Error('找不到这本书。')
  const id = crypto.randomUUID()
  // 取 MAX(idx) 与 INSERT 必须在同一个 BEGIN IMMEDIATE 里：chapters 有 UNIQUE(book_id, idx)，
  // 两条语句分开时，同一本书的并发追加（同步与手动合并同时触发）会抛 SQLITE_CONSTRAINT 中断导入。
  withTransaction(() => {
    const row = conn
      .prepare('SELECT COALESCE(MAX(idx), -1) AS max_idx FROM chapters WHERE book_id = ?')
      .get(bookId) as { max_idx: number }
    const nextIdx = Number(row.max_idx) + 1
    conn
      .prepare(
        'INSERT INTO chapters (id, book_id, idx, title, text, html, chars, hidden, kind, reason, classified_by, part_title, part_index, is_part) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, NULL, NULL, 0)',
      )
      .run(
        id,
        bookId,
        nextIdx,
        chapter.title,
        chapter.text,
        chapter.html,
        chapter.text.length,
        chapter.kind ?? 'content',
        chapter.classifiedBy ?? 'user',
      )
    conn.prepare('UPDATE books SET last_opened_at = ? WHERE id = ?').run(new Date().toISOString(), bookId)
  })
  return id
}

