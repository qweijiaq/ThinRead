




import type { 
  ChapterContent,
  TrashedChapter } from '../shared/types.js'
















import {  withTransaction } from './database.js'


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

import { getDatabase } from './database.js'
import type { DatabaseSync } from 'node:sqlite'
import { getChapter } from './db-books.js'
import type { ChapterRow, ChapterMarkRow, ChapterBookmarkRow, ChapterPositionRow, ChapterTrashPayload, NoteRow } from './db-books.js'
const database = getDatabase

/** 移入回收站章节。 */
export function trashChapters(chapterIds: string[]): number {
  const conn = database()
  const books = new Set<string>()
  let count = 0
  // 章节、笔记、划线、书签与阅读进度要么一起恢复，要么全部回滚。
  withTransaction(() => {
    for (const chapterId of [...new Set(chapterIds)].filter(Boolean)) {
      const chapter = conn.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId) as unknown as
        | ChapterRow
        | undefined
      if (!chapter) continue
      const notes = conn.prepare('SELECT * FROM notes WHERE chapter_id = ?').all(chapterId) as unknown as NoteRow[]
      const marks = conn
        .prepare('SELECT * FROM reader_marks WHERE chapter_id = ?')
        .all(chapterId) as unknown as ChapterMarkRow[]
      const bookmarks = conn
        .prepare('SELECT * FROM bookmarks WHERE chapter_id = ?')
        .all(chapterId) as unknown as ChapterBookmarkRow[]
      const position = conn
        .prepare('SELECT * FROM reading_positions WHERE chapter_id = ?')
        .get(chapterId) as unknown as ChapterPositionRow | undefined
      const payload: ChapterTrashPayload = {
        chapter,
        notes,
        marks,
        bookmarks,
        position: position ?? null,
      }
      conn
        .prepare('INSERT OR REPLACE INTO chapter_trash (id, book_id, payload, deleted_at) VALUES (?, ?, ?, ?)')
        .run(chapterId, chapter.book_id, JSON.stringify(payload), new Date().toISOString())
      // notes 的外键是 ON DELETE SET NULL；不显式删除的话，删章后笔记会留成 chapter_id 为空的孤儿，
      // 30 天后回收站 payload 被清理，就再也挂不回任何章节了。恢复时会从 payload 重新插入。
      conn.prepare('DELETE FROM notes WHERE chapter_id = ?').run(chapterId)
      conn.prepare('DELETE FROM chapters WHERE id = ?').run(chapterId)
      books.add(chapter.book_id)
      count++
    }
    for (const bookId of books) ensureCurrentChapter(conn, bookId)
  })
  return count
}

/** 兼容旧调用名；删除章节现在进入回收站，不再直接落盘。 */
export function deleteChapters(chapterIds: string[]): void {
  trashChapters(chapterIds)
}

export const CHAPTER_TRASH_RETENTION_DAYS = 30

/** 列出回收站章节。 */
export function listTrashedChapters(): TrashedChapter[] {
  const rows = database()
    .prepare(
      `SELECT t.id, t.payload, t.deleted_at, b.title AS book_title
       FROM chapter_trash t
       LEFT JOIN books b ON b.id = t.book_id
       ORDER BY t.deleted_at DESC`,
    )
    .all() as unknown as Array<{ id: string; payload: string; deleted_at: string; book_title: string | null }>
  return rows.map((row) => {
    let payload: ChapterTrashPayload | null = null
    try {
      payload = JSON.parse(row.payload) as ChapterTrashPayload
    } catch {
      // 损坏的回收站数据仍然展示，用户可以彻底删除。
    }
    return {
      id: row.id,
      title: payload?.chapter?.title || '已删除的章节',
      bookId: payload?.chapter?.book_id ?? '',
      bookTitle: row.book_title?.trim() || '原书已删除',
      noteCount: Array.isArray(payload?.notes) ? payload.notes.length : 0,
      deletedAt: row.deleted_at,
    }
  })
}

/**
 * 旧版本删章时只把 chapters 行删掉，notes.chapter_id 被置空，笔记成了孤儿。
 * 回收站 payload 里有这些笔记的 id；永久删除章节时顺手清理掉仍然挂着 NULL 的那些。
 */
function purgeOrphanedNotes(payloads: string[]): number {
  const ids: string[] = []
  for (const raw of payloads) {
    try {
      const payload = JSON.parse(raw) as { notes?: Array<{ id?: unknown }> }
      for (const note of payload.notes ?? []) {
        if (typeof note.id === 'string') ids.push(note.id)
      }
    } catch {
      // 坏 payload 不影响其他章节的清理。
    }
  }
  if (ids.length === 0) return 0
  const conn = database()
  let removed = 0
  for (let index = 0; index < ids.length; index += 400) {
    const chunk = ids.slice(index, index + 400)
    const placeholders = chunk.map(() => '?').join(',')
    const result = conn
      .prepare(`DELETE FROM notes WHERE chapter_id IS NULL AND id IN (${placeholders})`)
      .run(...chunk)
    removed += Number(result.changes ?? 0)
  }
  return removed
}

/** 清理章节回收站。 */
export function pruneChapterTrash(days = CHAPTER_TRASH_RETENTION_DAYS): number {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  const conn = database()
  const rows = conn
    .prepare('SELECT payload FROM chapter_trash WHERE deleted_at < ?')
    .all(cutoff) as unknown as Array<{ payload: string }>
  return withTransaction(() => {
    purgeOrphanedNotes(rows.map((row) => row.payload))
    const result = conn.prepare('DELETE FROM chapter_trash WHERE deleted_at < ?').run(cutoff)
    return Number(result.changes ?? 0)
  })
}

/** 清除回收站章节。 */
export function purgeTrashedChapter(chapterId: string): void {
  const conn = database()
  const row = conn.prepare('SELECT payload FROM chapter_trash WHERE id = ?').get(chapterId) as
    | { payload: string }
    | undefined
  withTransaction(() => {
    if (row) purgeOrphanedNotes([row.payload])
    conn.prepare('DELETE FROM chapter_trash WHERE id = ?').run(chapterId)
  })
}

/** 清空章节回收站及其关联数据。 */
export function emptyChapterTrash(): number {
  const conn = database()
  const rows = conn.prepare('SELECT payload FROM chapter_trash').all() as unknown as Array<{ payload: string }>
  return withTransaction(() => {
    purgeOrphanedNotes(rows.map((row) => row.payload))
    const result = conn.prepare('DELETE FROM chapter_trash').run()
    return Number(result.changes ?? 0)
  })
}


/** 恢复回收站章节。 */
export function restoreTrashedChapter(chapterId: string): ChapterContent | null {
  const row = database().prepare('SELECT payload, book_id FROM chapter_trash WHERE id = ?').get(chapterId) as
    | { payload: string; book_id: string }
    | undefined
  if (!row) return null
  let payload: ChapterTrashPayload
  try {
    payload = JSON.parse(row.payload) as ChapterTrashPayload
  } catch {
    return null
  }
  const chapter = payload.chapter
  if (!chapter || !row.book_id) return null
  const book = database().prepare('SELECT 1 FROM books WHERE id = ?').get(row.book_id)
  if (!book) return null
  const conn = database()
  withTransaction(() => {
    const existing = conn
      .prepare('SELECT 1 FROM chapters WHERE book_id = ? AND idx = ?')
      .get(row.book_id, chapter.idx)
    // 原位置已被新章节占用时追加到末尾，避免覆盖现有目录顺序。
    const nextIdx = existing
      ? Number(
          (conn.prepare('SELECT COALESCE(MAX(idx), -1) AS max_idx FROM chapters WHERE book_id = ?').get(row.book_id) as {
            max_idx: number
          }).max_idx,
        ) + 1
      : chapter.idx
    conn
      .prepare(
        `INSERT OR REPLACE INTO chapters
         (id, book_id, idx, title, text, html, chars, hidden, kind, reason, classified_by, part_title, part_index, is_part, formatted_html, format_removed, format_updated_at, note_report)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        chapter.id,
        row.book_id,
        nextIdx,
        chapter.title,
        chapter.text,
        chapter.html,
        chapter.chars,
        chapter.hidden,
        chapter.kind,
        chapter.reason,
        chapter.classified_by,
        chapter.part_title,
        chapter.part_index,
        chapter.is_part,
        chapter.formatted_html,
        chapter.format_removed,
        chapter.format_updated_at,
        chapter.note_report,
      )
    for (const note of payload.notes ?? []) {
      conn
        .prepare(
          `INSERT OR REPLACE INTO notes
           (id, book_id, chapter_id, kind, title, content, quote, quote_verified, author, edited, tags, section, importance, role, expansion, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          note.id,
          row.book_id,
          chapter.id,
          note.kind,
          note.title,
          note.content,
          note.quote,
          note.quote_verified,
          note.author,
          note.edited,
          note.tags,
          note.section,
          note.importance,
          note.role,
          note.expansion,
          note.created_at,
          note.updated_at,
        )
    }
    for (const mark of payload.marks ?? []) {
      conn
        .prepare('INSERT OR REPLACE INTO reader_marks (id, book_id, chapter_id, quote, style, created_at, start_offset) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(mark.id, row.book_id, chapter.id, mark.quote, mark.style, mark.created_at, mark.start_offset ?? null)
    }
    for (const bookmark of payload.bookmarks ?? []) {
      conn
        .prepare(
          `INSERT OR REPLACE INTO bookmarks
           (id, book_id, chapter_id, scroll_ratio, scroll_top, page, label, quote, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          bookmark.id,
          row.book_id,
          chapter.id,
          bookmark.scroll_ratio,
          bookmark.scroll_top,
          bookmark.page,
          bookmark.label,
          bookmark.quote,
          bookmark.created_at,
        )
    }
    if (payload.position) {
      conn
        .prepare(
          `INSERT OR REPLACE INTO reading_positions
           (chapter_id, book_id, scroll_ratio, scroll_top, page, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          chapter.id,
          row.book_id,
          payload.position.scroll_ratio,
          payload.position.scroll_top,
          payload.position.page,
          payload.position.updated_at,
        )
    }
    conn.prepare('DELETE FROM chapter_trash WHERE id = ?').run(chapterId)
    ensureCurrentChapter(conn, row.book_id)
  })
  return getChapter(chapterId)
}

/** 当前章节被隐藏或删除时，把阅读进度挪到第一个可见章节。 */

export function ensureCurrentChapter(conn: DatabaseSync, bookId: string): void {
  const book = conn.prepare('SELECT current_chapter_id FROM books WHERE id = ?').get(bookId) as
    | { current_chapter_id: string | null }
    | undefined
  const current = book?.current_chapter_id ?? null
  if (current) {
    // 必须带 book_id：有效性检查少了归属条件时，`current_chapter_id` 指向别书章节
    // （见 setProgress 的归属校验）且该章节未隐藏就会直接 return，错误进度被永久保留。
    const valid = conn
      .prepare('SELECT id FROM chapters WHERE id = ? AND book_id = ? AND hidden = 0')
      .get(current, bookId)
    if (valid) return
  }
  const next = conn
    .prepare('SELECT id FROM chapters WHERE book_id = ? AND hidden = 0 ORDER BY idx LIMIT 1')
    .get(bookId) as { id: string } | undefined
  conn.prepare('UPDATE books SET current_chapter_id = ? WHERE id = ?').run(next?.id ?? null, bookId)
}
