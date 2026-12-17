
import fs from 'node:fs'
import path from 'node:path'


import type { 
  BookSummary } from '../shared/types.js'















import { pruneArtifactVersions } from './db-content.js'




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


export * from './db-chapter-trash.js'

import { getDatabase } from './database.js'
import { getBookSummary } from './db-books.js'
const database = getDatabase

const bookCoverCache = new Map<string, { mtimeMs: number; size: number; dataUrl: string }>()

/** 更新书籍封面。 */
export function updateBookCover(bookId: string, coverPath: string): void {
  database().prepare('UPDATE books SET cover_path = ? WHERE id = ?').run(coverPath, bookId)
  bookCoverCache.delete(bookId)
}

/** 获取书籍封面。 */
export function getBookCover(bookId: string): string | null {
  const row = database().prepare('SELECT cover_path FROM books WHERE id = ?').get(bookId) as
    | { cover_path: string | null }
    | undefined
  if (!row?.cover_path) return null
  const extension = path.extname(row.cover_path).toLowerCase()
  const mime =
    extension === '.png' ? 'image/png'
      : extension === '.gif' ? 'image/gif'
        : extension === '.webp' ? 'image/webp'
          : extension === '.svg' ? 'image/svg+xml'
            : 'image/jpeg'
  try {
    const stat = fs.statSync(row.cover_path)
    const cached = bookCoverCache.get(bookId)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.dataUrl
    const dataUrl = `data:${mime};base64,${fs.readFileSync(row.cover_path).toString('base64')}`
    bookCoverCache.set(bookId, { mtimeMs: stat.mtimeMs, size: stat.size, dataUrl })
    while (bookCoverCache.size > 80) {
      const oldest = bookCoverCache.keys().next().value
      if (typeof oldest !== 'string') break
      bookCoverCache.delete(oldest)
    }
    return dataUrl
  } catch {
    bookCoverCache.delete(bookId)
    return null
  }
}

/** 重命名书籍。 */
export function renameBook(bookId: string, title: string, author?: string): BookSummary {
  const clean = cleanTitle(title, '书名')
  const nextAuthor = author === undefined ? null : author.replace(/\s+/g, ' ').trim()
  if (nextAuthor !== null && nextAuthor.length > 200) throw new Error('作者不能超过 200 个字。')
  const result = database()
    .prepare('UPDATE books SET title = ?, author = COALESCE(?, author) WHERE id = ?')
    .run(clean, nextAuthor, bookId)
  if (Number(result.changes) === 0) throw new Error('这本书不存在。')
  const updated = getBookSummary(bookId)
  if (!updated) throw new Error('这本书不存在。')
  return updated
}

/** 重命名章节。 */
export function renameChapter(chapterId: string, title: string): void {
  const clean = cleanTitle(title, '章节名')
  const result = database().prepare('UPDATE chapters SET title = ? WHERE id = ?').run(clean, chapterId)
  if (Number(result.changes) === 0) throw new Error('这一章不存在。')
}

/** 重命名分节。 */
export function renamePart(bookId: string, partIndex: number, title: string): void {
  const clean = cleanTitle(title, '分篇名')
  if (!Number.isFinite(partIndex)) throw new Error('分篇无效。')
  const result = database()
    .prepare('UPDATE chapters SET part_title = ? WHERE book_id = ? AND part_index = ?')
    .run(clean, bookId, partIndex)
  if (Number(result.changes) === 0) throw new Error('这个分篇不存在。')
}

/** 清理标题。 */
export function cleanTitle(value: string, label: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) throw new Error(`${label}不能为空。`)
  if (text.length > 200) throw new Error(`${label}不能超过 200 个字。`)
  return text
}

/** 执行 SQLite 查询优化。 */
export function optimizeDatabase(): void {
  try {
    database().exec('PRAGMA optimize')
    database().exec('PRAGMA wal_checkpoint(TRUNCATE)')
    pruneArtifactVersions()
  } catch {
    // 维护失败不影响启动；下次启动会再次尝试。
  }
}

