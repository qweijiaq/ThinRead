import crypto from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { getDb } from './db.js'
import { logWarn } from './logger.js'

export interface MergeSnapshotResult {
  books: number
  chapters: number
  newBooks: string[]
  notes: number
  annotations: number
  bookmarks: number
  positions: number
  stats: number
  plans: number
  reviews: number
  skipped: number
  /** 分区级失败原因；某个分区失败不会中断其余分区，调用方可以据此提示用户。 */
  errors: string[]
}

function tableColumns(conn: DatabaseSync, table: string): Set<string> {
  try {
    return new Set(
      (conn.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map((row) => row.name),
    )
  } catch (error) {
    // schema 漂移不能静默吞掉，否则后面拼 SQL 会以更难懂的方式失败。
    logWarn('db-merge', `读取 ${table} 的列信息失败`, { error: error instanceof Error ? error.message : String(error) })
    return new Set()
  }
}

function hasTable(conn: DatabaseSync, table: string): boolean {
  try {
    const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    return Boolean(row)
  } catch (error) {
    logWarn('db-merge', `检查 ${table} 是否存在失败`, { error: error instanceof Error ? error.message : String(error) })
    return false
  }
}

/**
 * 快照列与本地列的交集；快照里缺的列交给数据库默认值处理，
 * 避免 `INSERT INTO t () VALUES ()` 这类非法 SQL 与 NOT NULL 违约。
 */
function pickCols(source: DatabaseSync, conn: DatabaseSync, table: string, candidates: string[]): string[] {
  const sourceCols = tableColumns(source, table)
  const localCols = tableColumns(conn, table)
  return candidates.filter((col) => sourceCols.has(col) && localCols.has(col))
}

/**
 * 书目录名只接受 UUID / 短横线下划线这类字符，`..`、`.`、路径分隔符一律拒绝。
 * 快照里的 id 会直接拼进 `path.join(booksRoot, id, …)`，放行就等于把路径穿越带进文件系统。
 */
function isSafeBookFolder(bookId: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(bookId)
}

/** NOT NULL 列在旧快照里缺失时的兜底值，避免整段分区因约束失败回滚。 */
const NOT_NULL_FALLBACKS: Record<string, string | number> = {
  title: '',
  content: '',
  label: '',
  note: '',
  color: 'yellow',
  page: 1,
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  scroll_ratio: 0,
  scroll_top: 0,
  created_at: '',
  updated_at: '',
}

function cellValue(row: Record<string, unknown>, col: string): string | number | null {
  const value = sqlValue(row[col])
  if (value !== null) return value
  const fallback = NOT_NULL_FALLBACKS[col]
  return fallback === undefined ? null : fallback
}

/**
 * 把另一份快照里的笔记、PDF 标注和书签合并进当前库。
 *
 * 只做「新增 + 较新覆盖」，不处理删除（快照里没有墓碑）。
 * 找不到对应书/章节的记录会被跳过，避免把笔记挂到不存在的书上。
 */
function sqlValue(value: unknown): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  return String(value)
}

export function mergeSnapshotDatabase(
  sourcePath: string,
  options: { booksRoot?: string } = {},
): MergeSnapshotResult {
  const source = new DatabaseSync(sourcePath, { readOnly: true })
  const conn = getDb()
  const result: MergeSnapshotResult = {
    books: 0,
    chapters: 0,
    newBooks: [],
    notes: 0,
    annotations: 0,
    bookmarks: 0,
    positions: 0,
    stats: 0,
    plans: 0,
    reviews: 0,
    skipped: 0,
    errors: [],
  }
  /** 单个分区失败只记录，不打断其他分区，也不丢掉已经合并的计数。 */
  const failPartition = (label: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error)
    result.errors.push(`${label}合并失败：${message}`)
    logWarn('db-merge', `${label}合并失败`, { error: message })
  }
  try {
    const books = new Set((conn.prepare('SELECT id FROM books').all() as unknown as Array<{ id: string }>).map((row) => row.id))
    const chapters = new Set(
      (conn.prepare('SELECT id FROM chapters').all() as unknown as Array<{ id: string }>).map((row) => row.id),
    )

    // 先导入快照里本地没有的书和章节；已有书不覆盖，避免把本地正文改掉。
    if (hasTable(source, 'books') && hasTable(source, 'chapters')) {
      const bookCols = pickCols(source, conn, 'books', [
        'id', 'title', 'author', 'format', 'file_path', 'created_at', 'last_opened_at',
        'current_chapter_id', 'style_json', 'genre', 'cover_path', 'shelf_status',
      ])
      const chapterCols = pickCols(source, conn, 'chapters', [
        'id', 'book_id', 'idx', 'title', 'text', 'html', 'chars', 'hidden', 'kind', 'reason',
        'classified_by', 'part_title', 'part_index', 'is_part', 'formatted_html', 'format_removed',
        'format_updated_at', 'note_report', 'translated_text', 'translated_html', 'translated_at',
      ])
      // 列交集为空时拼出来的是非法 SQL（INSERT INTO t () VALUES ()），直接跳过这一分区。
      if (bookCols.length && chapterCols.length) {
        const bookRows = source.prepare('SELECT * FROM books').all() as unknown as Array<Record<string, unknown>>
        const insertBook = conn.prepare(
          `INSERT INTO books (${bookCols.join(', ')}) VALUES (${bookCols.map(() => '?').join(', ')})`,
        )
        const chapterRows = source.prepare('SELECT * FROM chapters ORDER BY book_id, idx').all() as unknown as Array<
          Record<string, unknown>
        >
        const insertChapter = conn.prepare(
          `INSERT INTO chapters (${chapterCols.join(', ')}) VALUES (${chapterCols.map(() => '?').join(', ')})`,
        )
        conn.exec('BEGIN IMMEDIATE')
        try {
          for (const row of bookRows) {
            const bookId = String(row.id ?? '')
            if (!bookId || books.has(bookId)) continue
            // 快照是外部文件，id 可能是 `..` 或带分隔符：不挡住就会把 file_path 拼到 booksRoot 之外。
            if (!isSafeBookFolder(bookId)) {
              result.skipped += 1
              continue
            }
            const values = bookCols.map((col) => {
              if (col === 'file_path' && options.booksRoot) {
                const srcFilePath = String(row.file_path ?? '')
                return path.join(options.booksRoot, bookId, path.basename(srcFilePath || 'source'))
              }
              return sqlValue(row[col])
            })
            insertBook.run(...values)
            books.add(bookId)
            result.books += 1
            result.newBooks.push(bookId)
          }
          for (const row of chapterRows) {
            const bookId = String(row.book_id ?? '')
            if (!result.newBooks.includes(bookId)) continue
            const chapterId = String(row.id ?? '')
            if (!chapterId) continue
            insertChapter.run(...chapterCols.map((col) => sqlValue(row[col])))
            chapters.add(chapterId)
            result.chapters += 1
          }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('书籍与章节', error)
      }
      } else {
        logWarn('db-merge', '书籍/章节列结构无法对齐，跳过快照里的书籍导入')
      }
    }

    if (hasTable(source, 'notes') && hasTable(conn, 'notes')) {
      const cols = pickCols(source, conn, 'notes', [
        'id', 'book_id', 'chapter_id', 'kind', 'title', 'content', 'quote', 'quote_verified',
        'author', 'edited', 'tags', 'color', 'created_at', 'updated_at', 'section', 'importance', 'expansion', 'role',
      ])
      if (cols.length) {
        const rows = source.prepare('SELECT * FROM notes').all() as unknown as Array<Record<string, unknown>>
        const find = conn.prepare('SELECT updated_at FROM notes WHERE id = ?')
        const insert = conn.prepare(`INSERT INTO notes (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        const update = conn.prepare(
          `UPDATE notes SET ${cols.filter((col) => col !== 'id').map((col) => `${col} = ?`).join(', ')} WHERE id = ?`,
        )
        conn.exec('BEGIN IMMEDIATE')
        try {
          for (const row of rows) {
            const bookId = String(row.book_id ?? '')
            const chapterId = row.chapter_id == null ? null : String(row.chapter_id)
            if (!books.has(bookId) || (chapterId && !chapters.has(chapterId))) {
              result.skipped += 1
              continue
            }
            const existing = find.get(String(row.id)) as unknown as { updated_at?: string } | undefined
            const incoming = String(row.updated_at ?? '')
            if (!existing) {
              insert.run(...cols.map((col) => sqlValue(row[col])))
              result.notes += 1
            } else if (incoming > String(existing.updated_at ?? '')) {
              update.run(...cols.filter((col) => col !== 'id').map((col) => sqlValue(row[col])), String(row.id))
              result.notes += 1
            }
          }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('笔记', error)
      }
      } else {
        logWarn('db-merge', '笔记列结构无法对齐，跳过快照里的笔记合并')
        result.skipped += (source.prepare('SELECT COUNT(*) AS n FROM notes').get() as unknown as { n: number }).n
      }
    }

    if (hasTable(source, 'pdf_annotations') && hasTable(conn, 'pdf_annotations')) {
      // 旧版快照可能缺列：和本地 schema 取交集，NOT NULL 列用兜底值补齐，避免整段分区回滚。
      const cols = pickCols(source, conn, 'pdf_annotations', [
        'id', 'book_id', 'page', 'x', 'y', 'width', 'height', 'note', 'color', 'created_at', 'updated_at',
      ])
      if (cols.length) {
        const rows = source.prepare('SELECT * FROM pdf_annotations').all() as unknown as Array<Record<string, unknown>>
        const find = conn.prepare('SELECT updated_at FROM pdf_annotations WHERE id = ?')
        const insert = conn.prepare(
          `INSERT INTO pdf_annotations (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        )
        const update = conn.prepare(
          `UPDATE pdf_annotations SET ${cols.filter((col) => col !== 'id').map((col) => `${col} = ?`).join(', ')} WHERE id = ?`,
        )
        conn.exec('BEGIN IMMEDIATE')
        try {
          for (const row of rows) {
            if (!books.has(String(row.book_id ?? ''))) {
              result.skipped += 1
              continue
            }
            const existing = find.get(String(row.id)) as unknown as { updated_at?: string } | undefined
            if (!existing) {
              insert.run(...cols.map((col) => cellValue(row, col)))
              result.annotations += 1
            } else if (String(row.updated_at ?? '') > String(existing.updated_at ?? '')) {
              update.run(...cols.filter((col) => col !== 'id').map((col) => cellValue(row, col)), String(row.id))
              result.annotations += 1
            }
          }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('PDF 标注', error)
      }
      } else {
        logWarn('db-merge', 'PDF 标注列结构无法对齐，跳过快照里的标注合并')
      }
    }

    if (hasTable(source, 'reading_positions') && hasTable(conn, 'reading_positions')) {
      const rows = source.prepare('SELECT * FROM reading_positions').all() as unknown as Array<Record<string, unknown>>
      const find = conn.prepare('SELECT updated_at FROM reading_positions WHERE chapter_id = ?')
      const insert = conn.prepare(
        `INSERT INTO reading_positions (chapter_id, book_id, scroll_ratio, scroll_top, page, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      const update = conn.prepare(
        'UPDATE reading_positions SET book_id = ?, scroll_ratio = ?, scroll_top = ?, page = ?, updated_at = ? WHERE chapter_id = ?',
      )
      conn.exec('BEGIN IMMEDIATE')
      try {
        for (const row of rows) {
          const chapterId = String(row.chapter_id ?? '')
          const bookId = String(row.book_id ?? '')
          if (!books.has(bookId) || !chapters.has(chapterId)) {
            result.skipped += 1
            continue
          }
          const existing = find.get(chapterId) as unknown as { updated_at?: string } | undefined
          if (!existing) {
            insert.run(
              chapterId,
              bookId,
              cellValue(row, 'scroll_ratio'),
              cellValue(row, 'scroll_top'),
              sqlValue(row.page),
              cellValue(row, 'updated_at'),
            )
            result.positions += 1
          } else if (String(row.updated_at ?? '') > String(existing.updated_at ?? '')) {
            update.run(
              bookId,
              cellValue(row, 'scroll_ratio'),
              cellValue(row, 'scroll_top'),
              sqlValue(row.page),
              cellValue(row, 'updated_at'),
              chapterId,
            )
            result.positions += 1
          }
        }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('阅读位置', error)
      }
    }

    if (hasTable(source, 'bookmarks') && hasTable(conn, 'bookmarks')) {
      const cols = pickCols(source, conn, 'bookmarks', [
        'id', 'book_id', 'chapter_id', 'scroll_ratio', 'scroll_top', 'page', 'label', 'quote', 'created_at',
      ])
      if (cols.length) {
        const rows = source.prepare('SELECT * FROM bookmarks').all() as unknown as Array<Record<string, unknown>>
        const exists = conn.prepare('SELECT 1 FROM bookmarks WHERE id = ?')
        const insert = conn.prepare(
          `INSERT OR IGNORE INTO bookmarks (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        )
        conn.exec('BEGIN IMMEDIATE')
        try {
          for (const row of rows) {
            if (!books.has(String(row.book_id ?? '')) || !chapters.has(String(row.chapter_id ?? ''))) {
              result.skipped += 1
              continue
            }
            if (exists.get(String(row.id))) continue
            insert.run(...cols.map((col) => cellValue(row, col)))
            result.bookmarks += 1
          }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('书签', error)
      }
      } else {
        logWarn('db-merge', '书签列结构无法对齐，跳过快照里的书签合并')
      }
    }
    if (hasTable(source, 'reading_stats_days') && hasTable(conn, 'reading_stats_days')) {
      const rows = source.prepare('SELECT day, seconds FROM reading_stats_days').all() as unknown as Array<{
        day: string
        seconds: number
      }>
      const upsert = conn.prepare(
        `INSERT INTO reading_stats_days (day, seconds) VALUES (?, ?)
         ON CONFLICT(day) DO UPDATE SET seconds = MAX(reading_stats_days.seconds, excluded.seconds)`,
      )
      conn.exec('BEGIN IMMEDIATE')
      try {
        for (const row of rows) {
          upsert.run(row.day, Math.max(0, Math.floor(Number(row.seconds) || 0)))
          result.stats += 1
        }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('阅读统计', error)
      }
    }

    if (hasTable(source, 'reading_stats_books') && hasTable(conn, 'reading_stats_books')) {
      const rows = source.prepare('SELECT book_id, seconds FROM reading_stats_books').all() as unknown as Array<{
        book_id: string
        seconds: number
      }>
      const upsert = conn.prepare(
        `INSERT INTO reading_stats_books (book_id, seconds) VALUES (?, ?)
         ON CONFLICT(book_id) DO UPDATE SET seconds = MAX(reading_stats_books.seconds, excluded.seconds)`,
      )
      conn.exec('BEGIN IMMEDIATE')
      try {
        for (const row of rows) {
          if (!books.has(String(row.book_id))) {
            result.skipped += 1
            continue
          }
          upsert.run(row.book_id, Math.max(0, Math.floor(Number(row.seconds) || 0)))
          result.stats += 1
        }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('书籍阅读统计', error)
      }
    }

    if (hasTable(source, 'reading_plans') && hasTable(conn, 'reading_plans')) {
      const rows = source.prepare('SELECT * FROM reading_plans').all() as unknown as Array<Record<string, unknown>>
      const find = conn.prepare('SELECT updated_at FROM reading_plans WHERE book_id = ?')
      const upsert = conn.prepare(
        `INSERT INTO reading_plans (book_id, plan, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(book_id) DO UPDATE SET plan = excluded.plan, updated_at = excluded.updated_at`,
      )
      conn.exec('BEGIN IMMEDIATE')
      try {
        for (const row of rows) {
          const bookId = String(row.book_id ?? '')
          if (!books.has(bookId)) {
            result.skipped += 1
            continue
          }
          const existing = find.get(bookId) as unknown as { updated_at?: string } | undefined
          if (!existing || String(row.updated_at ?? '') > String(existing.updated_at ?? '')) {
            upsert.run(bookId, sqlValue(row.plan), sqlValue(row.created_at), sqlValue(row.updated_at))
            result.plans += 1
          }
        }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('阅读计划', error)
      }
    }

    if (hasTable(source, 'weekly_reviews') && hasTable(conn, 'weekly_reviews')) {
      const rows = source.prepare('SELECT * FROM weekly_reviews').all() as unknown as Array<Record<string, unknown>>
      const find = conn.prepare('SELECT updated_at FROM weekly_reviews WHERE week = ?')
      const findById = conn.prepare('SELECT week FROM weekly_reviews WHERE id = ?')
      const insert = conn.prepare(
        `INSERT INTO weekly_reviews (id, week, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      const update = conn.prepare(
        'UPDATE weekly_reviews SET title = ?, content = ?, updated_at = ? WHERE week = ?',
      )
      conn.exec('BEGIN IMMEDIATE')
      try {
        for (const row of rows) {
          const week = String(row.week ?? '')
          if (!week) {
            result.skipped += 1
            continue
          }
          const existing = find.get(week) as unknown as { updated_at?: string } | undefined
          if (!existing) {
            // id 是本地的主键、week 才是去重键：两台设备可能各自生成了相同 id 但不同周，
            // 直接照抄 id 会撞主键并让整个分区回滚，这里换一个新 id 保住这条周复盘。
            const incomingId = row.id == null ? crypto.randomUUID() : String(row.id)
            const idOwner = findById.get(incomingId) as unknown as { week?: string } | undefined
            const id = idOwner && idOwner.week !== week ? crypto.randomUUID() : incomingId
            insert.run(
              id,
              week,
              cellValue(row, 'title'),
              cellValue(row, 'content'),
              cellValue(row, 'created_at'),
              cellValue(row, 'updated_at'),
            )
            result.reviews += 1
          } else if (String(row.updated_at ?? '') > String(existing.updated_at ?? '')) {
            update.run(cellValue(row, 'title'), cellValue(row, 'content'), cellValue(row, 'updated_at'), week)
            result.reviews += 1
          }
        }
        conn.exec('COMMIT')
      } catch (error) {
        conn.exec('ROLLBACK')
        failPartition('周复盘', error)
      }
    }

  } finally {
    source.close()
  }
  return result
}
