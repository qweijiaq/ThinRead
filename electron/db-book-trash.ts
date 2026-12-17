import type { DatabaseSync } from 'node:sqlite'

import type { BookFormat, BookSummary, TrashedBook } from '../shared/types.js'
import { getDatabase, withTransaction } from './database.js'
import { resetEmbeddingVectorCache } from './db-notes.js'
import { getBookSummary } from './db-books.js'

const database = getDatabase

/**
 * 删除前抓取整本书、章节、笔记以及随书级联删除的行，供书籍回收站恢复。
 * 划线 / 书签 / 阅读位置 / 笔记向量都是 `ON DELETE CASCADE`，不快照就等于永久丢失。
 */
export function snapshotBookForTrash(bookId: string): string | null {
  const conn = database()
  const book = conn.prepare('SELECT * FROM books WHERE id = ?').get(bookId) as
    | Record<string, unknown>
    | undefined
  if (!book) return null
  const chapters = conn.prepare('SELECT * FROM chapters WHERE book_id = ? ORDER BY idx').all(bookId)
  const notes = conn.prepare('SELECT * FROM notes WHERE book_id = ?').all(bookId)
  const marks = conn.prepare('SELECT * FROM reader_marks WHERE book_id = ?').all(bookId)
  const bookmarks = conn.prepare('SELECT * FROM bookmarks WHERE book_id = ?').all(bookId)
  const positions = conn.prepare('SELECT * FROM reading_positions WHERE book_id = ?').all(bookId)
  const embeddings = conn
    .prepare(
      'SELECT e.* FROM note_embeddings e JOIN notes n ON n.id = e.note_id WHERE n.book_id = ?',
    )
    .all(bookId)
  return JSON.stringify({ book, chapters, notes, marks, bookmarks, positions, embeddings })
}

/** 保存书籍回收站。 */
export function saveBookTrash(bookId: string, payload: string, fileDir: string): void {
  database()
    .prepare('INSERT OR REPLACE INTO book_trash (id, payload, file_dir, deleted_at) VALUES (?, ?, ?, ?)')
    .run(bookId, payload, fileDir, new Date().toISOString())
}

export const BOOK_TRASH_RETENTION_DAYS = 30

/** 列出回收站书籍。 */
export function listTrashedBooks(): TrashedBook[] {
  const rows = database()
    .prepare('SELECT id, payload, deleted_at FROM book_trash ORDER BY deleted_at DESC')
    .all() as unknown as Array<{ id: string; payload: string; deleted_at: string }>
  return rows.flatMap((row) => {
    try {
      const parsed = JSON.parse(row.payload) as {
        book?: Record<string, unknown>
        chapters?: unknown[]
        notes?: unknown[]
      }
      const book = parsed.book ?? {}
      return [
        {
          id: row.id,
          title: typeof book.title === 'string' ? book.title : '未命名',
          author: typeof book.author === 'string' ? book.author : '',
          format: (book.format as BookFormat) ?? 'text',
          chapterCount: Array.isArray(parsed.chapters) ? parsed.chapters.length : 0,
          noteCount: Array.isArray(parsed.notes) ? parsed.notes.length : 0,
          deletedAt: row.deleted_at,
        },
      ]
    } catch {
      return []
    }
  })
}

/**
 * 回收站恢复时会把 payload 里记录的字段原样写回；payload 是 JSON，理论上可被篡改出任意列名。
 * 列名做转义，表名走白名单——SQL 里唯一无法参数化的部分不能留成自由字符串。
 */
const TRASH_RESTORE_TABLES = new Set([
  'books',
  'chapters',
  'notes',
  'reader_marks',
  'bookmarks',
  'reading_positions',
  'note_embeddings',
])

/** 插入行。 */
function insertRow(conn: DatabaseSync, table: string, row: Record<string, unknown>): void {
  if (!TRASH_RESTORE_TABLES.has(table)) throw new Error(`回收站数据里有未知的表：${table}`)
  const keys = Object.keys(row)
  if (keys.length === 0) return
  const columns = keys.map((key) => `"${key.replace(/"/g, '""')}"`).join(', ')
  const placeholders = keys.map(() => '?').join(', ')
  conn.prepare(`INSERT INTO ${table} (${columns}) VALUES (${placeholders})`).run(
    ...keys.map((key) => row[key] as never),
  )
}

/**
 * 回收站 payload 里 note_embeddings.vector 的三种历史形态：BLOB 时代 JSON 序列化后的
 * `{type:'Buffer',data:[…]}`、直接拿到的 Uint8Array、以及旧库的 TEXT JSON 字符串。
 * 恢复前统一成可绑定的 Buffer/字符串，未识别的形态原样交给 SQLite。
 */
function normalizeEmbeddingRow(row: Record<string, unknown>): Record<string, unknown> {
  const vector = row.vector
  if (Buffer.isBuffer(vector)) return row
  if (vector instanceof Uint8Array) return { ...row, vector: Buffer.from(vector) }
  if (vector && typeof vector === 'object') {
    const maybe = vector as { type?: unknown; data?: unknown }
    if (maybe.type === 'Buffer' && Array.isArray(maybe.data)) {
      return { ...row, vector: Buffer.from(maybe.data.filter((value): value is number => typeof value === 'number')) }
    }
  }
  return row
}

/** 恢复回收站书籍。 */
export function restoreTrashedBook(bookId: string): BookSummary | null {
  const row = database()
    .prepare('SELECT payload FROM book_trash WHERE id = ?')
    .get(bookId) as { payload: string } | undefined
  if (!row) return null
  type RowList = Array<Record<string, unknown>>
  let payload: {
    book?: Record<string, unknown>
    chapters?: RowList
    notes?: RowList
    marks?: RowList
    bookmarks?: RowList
    positions?: RowList
    embeddings?: RowList
  }
  try {
    payload = JSON.parse(row.payload) as typeof payload
  } catch {
    return null
  }
  if (!payload.book || typeof payload.book !== 'object') return null
  const book = payload.book
  const conn = database()
  if (conn.prepare('SELECT 1 FROM books WHERE id = ?').get(bookId)) return null
  withTransaction(() => {
    insertRow(conn, 'books', book)
    for (const chapter of payload.chapters ?? []) insertRow(conn, 'chapters', chapter)
    for (const note of payload.notes ?? []) insertRow(conn, 'notes', note)
    // 旧版回收站 payload 没有这些表，缺字段时按空数组处理即可。
    for (const mark of payload.marks ?? []) insertRow(conn, 'reader_marks', mark)
    for (const bookmark of payload.bookmarks ?? []) insertRow(conn, 'bookmarks', bookmark)
    for (const position of payload.positions ?? []) insertRow(conn, 'reading_positions', position)
    for (const embedding of payload.embeddings ?? []) insertRow(conn, 'note_embeddings', normalizeEmbeddingRow(embedding))
    conn.prepare('DELETE FROM book_trash WHERE id = ?').run(bookId)
  })
  // 整批恢复了 embeddings 行（不走 db-notes 的逐行写路径），让向量缓存下次读取时全量重建。
  resetEmbeddingVectorCache()
  return getBookSummary(bookId)
}

/** 清除回收站书籍。 */
export function purgeTrashedBook(bookId: string): string | null {
  const row = database().prepare('SELECT file_dir FROM book_trash WHERE id = ?').get(bookId) as
    | { file_dir: string }
    | undefined
  database().prepare('DELETE FROM book_trash WHERE id = ?').run(bookId)
  return row?.file_dir ?? null
}

/** 清空书籍回收站及其残留文件。 */
export function emptyBookTrash(): string[] {
  const rows = database().prepare('SELECT file_dir FROM book_trash').all() as unknown as Array<{
    file_dir: string
  }>
  database().prepare('DELETE FROM book_trash').run()
  return rows.map((row) => row.file_dir)
}

/** 返回需要一起删除的书籍目录；调用方负责删除磁盘文件。 */
export function pruneBookTrash(days = BOOK_TRASH_RETENTION_DAYS): string[] {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  const rows = database()
    .prepare('SELECT file_dir FROM book_trash WHERE deleted_at < ?')
    .all(cutoff) as unknown as Array<{ file_dir: string }>
  database().prepare('DELETE FROM book_trash WHERE deleted_at < ?').run(cutoff)
  return rows.map((row) => row.file_dir)
}

/** 删除书籍。 */
export function deleteBook(bookId: string): string | null {
  const conn = database()
  const row = conn.prepare('SELECT file_path FROM books WHERE id = ?').get(bookId) as
    | { file_path: string }
    | undefined
  withTransaction(() => {
    conn.prepare('DELETE FROM note_trash WHERE book_id = ?').run(bookId)
    conn.prepare('DELETE FROM chapter_trash WHERE book_id = ?').run(bookId)
    conn.prepare('DELETE FROM books WHERE id = ?').run(bookId)
  })
  return row?.file_path ?? null
}

