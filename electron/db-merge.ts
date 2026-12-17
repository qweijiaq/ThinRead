import crypto from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { MergeSnapshotResult, MergeConflict, SyncMergePolicy } from '../shared/types.js'
import { getDb, resetEmbeddingVectorCache } from './db.js'
import { withTransaction } from './database.js'
import { logWarn } from './logger.js'

export type { MergeSnapshotResult }

/** 读取数据库表的列名集合。 */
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

/** 判断表格。 */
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

/**
 * 时间戳排序值（毫秒）。快照里的 `updated_at` 可能是带/不带毫秒的 ISO、本地时区
 * `2025-01-05 08:00` 形式，或干脆是 null / ''。
 * 字符串字典序比较隐含了「所有设备、所有版本都写同一种 UTC ISO」这个前提，
 * 一旦不成立就会「旧记录覆盖新记录」——用户笔记被静默改掉且无法回滚，是本项目最不能接受的丢失。
 * 解析不出来一律当最旧（0）：宁可保留本地，也不拿一条时间不明的数据去覆盖它。
 */
function timeRank(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value !== 'string') return 0
  const trimmed = value.trim()
  if (!trimmed) return 0
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 快照这一行是否比本地记录更新（时间相等视为不更新，与原先「新记录才覆盖」的口径一致）。 */
function isNewer(incoming: unknown, existing: unknown): boolean {
  return timeRank(incoming) > timeRank(existing)
}

const MAX_REPORTED_CONFLICTS = 20

/**
 * 决定一条两边都存在的记录怎么取舍。
 * 时间不同即为冲突；`newest` 取较新一方，`local` 始终保留本地，`remote` 采用快照。
 * 两边时间相同或都无法解析时不覆盖（保留本地），避免把时间不明的数据当新数据写回去。
 */
function resolveConflict(
  localUpdated: unknown,
  remoteUpdated: unknown,
  policy: SyncMergePolicy,
): { conflict: boolean; takeRemote: boolean } {
  const localRank = timeRank(localUpdated)
  const remoteRank = timeRank(remoteUpdated)
  if (localRank === 0 && remoteRank === 0) return { conflict: false, takeRemote: false }
  const conflict = localRank !== remoteRank
  if (!conflict) return { conflict: false, takeRemote: policy === 'remote' && remoteRank > 0 }
  if (policy === 'local') return { conflict, takeRemote: false }
  if (policy === 'remote') return { conflict, takeRemote: true }
  return { conflict, takeRemote: remoteRank > localRank }
}

/**
 * 按主键去重，同一 key 只保留时间最新的一行。
 * 快照可能来自别的版本/别的导出工具，同一 chapter_id 出现多行时会互相覆盖、让计数虚高；
 * 没有 key 的行没法去重，原样返回交给调用方按「跳过」处理。
 */
function dedupeNewestBy(
  rows: Array<Record<string, unknown>>,
  key: string,
): { rows: Array<Record<string, unknown>>; duplicates: number } {
  const newest = new Map<string, Record<string, unknown>>()
  let duplicates = 0
  for (const row of rows) {
    const id = String(row[key] ?? '').trim()
    if (!id) {
      newest.set(crypto.randomUUID(), row)
      continue
    }
    const kept = newest.get(id)
    if (!kept) {
      newest.set(id, row)
      continue
    }
    duplicates += 1
    if (isNewer(row.updated_at, kept.updated_at)) newest.set(id, row)
  }
  return { rows: [...newest.values()], duplicates }
}

/**
 * 快照里的阅读时长。`Math.floor(Number(x) || 0)` 会把 NaN / 负数静默归零，
 * 等于把对方记的时长当成 0 丢掉却还计一次「已合并」；这里返回 null 让调用方记成跳过。
 */
function mergeSeconds(value: unknown): number | null {
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) return null
  return Math.floor(seconds)
}

/** 将数据库单元格值转换为可比较的值。 */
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

/** 合并快照数据库。 */
export function mergeSnapshotDatabase(
  sourcePath: string,
  options: { booksRoot?: string; conflictPolicy?: SyncMergePolicy } = {},
): MergeSnapshotResult {
  const conflictPolicy = options.conflictPolicy ?? 'newest'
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
    conflictCount: 0,
    conflicts: [],
    errors: [],
  }
  /** 记录合并冲突并累加冲突总数。 */
  const recordConflict = (conflict: Omit<MergeConflict, 'resolution'>, takeRemote: boolean): void => {
    result.conflictCount += 1
    if (result.conflicts.length < MAX_REPORTED_CONFLICTS) {
      result.conflicts.push({ ...conflict, resolution: takeRemote ? 'remote' : 'local' })
    }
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
        // 只取交集列：`SELECT *` 会把用不到的列（大字段、后续版本新增列）一起物化成 JS 对象。
        const bookRows = source.prepare(`SELECT ${bookCols.join(', ')} FROM books`).all() as unknown as Array<
          Record<string, unknown>
        >
        const insertBook = conn.prepare(
          `INSERT INTO books (${bookCols.join(', ')}) VALUES (${bookCols.map(() => '?').join(', ')})`,
        )
        const insertChapter = conn.prepare(
          `INSERT INTO chapters (${chapterCols.join(', ')}) VALUES (${chapterCols.map(() => '?').join(', ')})`,
        )
        // 按书分批读：`SELECT * FROM chapters` 会把 text / html / formatted_html /
        // translated_text / translated_html 整库一次性物化成 JS 数组，几千章 × 上百 KB
        // 就是几百 MB 常驻内存 + 长时间阻塞主进程。逐本取只需容纳最大的那一本，
        // 而且只有新导入的书才需要章节（下面就是用 result.newBooks 驱动的）。
        const chapterRowsOf = source.prepare(
          `SELECT ${chapterCols.join(', ')} FROM chapters WHERE book_id = ? ORDER BY idx`,
        )
        try {
          withTransaction(() => {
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
            for (const bookId of result.newBooks) {
              const chapterRows = chapterRowsOf.all(bookId) as unknown as Array<Record<string, unknown>>
              for (const row of chapterRows) {
                const chapterId = String(row.id ?? '')
                if (!chapterId) continue
                insertChapter.run(...chapterCols.map((col) => sqlValue(row[col])))
                chapters.add(chapterId)
                result.chapters += 1
              }
            }
          })
        } catch (error) {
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
        const rows = source.prepare(`SELECT ${cols.join(', ')} FROM notes`).all() as unknown as Array<
          Record<string, unknown>
        >
        const find = conn.prepare('SELECT updated_at, title, book_id FROM notes WHERE id = ?')
        const insert = conn.prepare(`INSERT INTO notes (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        const update = conn.prepare(
          `UPDATE notes SET ${cols.filter((col) => col !== 'id').map((col) => `${col} = ?`).join(', ')} WHERE id = ?`,
        )
        try {
          withTransaction(() => {
            for (const row of rows) {
              const bookId = String(row.book_id ?? '')
              const chapterId = row.chapter_id == null ? null : String(row.chapter_id)
              if (!books.has(bookId) || (chapterId && !chapters.has(chapterId))) {
                result.skipped += 1
                continue
              }
              const existing = find.get(String(row.id)) as unknown as
                | { updated_at?: string; title?: string; book_id?: string }
                | undefined
              if (!existing) {
                insert.run(...cols.map((col) => sqlValue(row[col])))
                result.notes += 1
                continue
              }
              const decision = resolveConflict(existing.updated_at, row.updated_at, conflictPolicy)
              if (decision.conflict) {
                recordConflict(
                  {
                    entity: 'note',
                    id: String(row.id),
                    title: String(existing.title || row.title || '未命名笔记'),
                    bookId: String(existing.book_id || row.book_id || ''),
                    localUpdatedAt: String(existing.updated_at ?? ''),
                    remoteUpdatedAt: String(row.updated_at ?? ''),
                  },
                  decision.takeRemote,
                )
              }
              if (decision.takeRemote) {
                update.run(...cols.filter((col) => col !== 'id').map((col) => sqlValue(row[col])), String(row.id))
                result.notes += 1
              }
            }
          })
        } catch (error) {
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
        const rows = source.prepare(`SELECT ${cols.join(', ')} FROM pdf_annotations`).all() as unknown as Array<
          Record<string, unknown>
        >
        const find = conn.prepare('SELECT updated_at, note, page, book_id FROM pdf_annotations WHERE id = ?')
        const insert = conn.prepare(
          `INSERT INTO pdf_annotations (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        )
        const update = conn.prepare(
          `UPDATE pdf_annotations SET ${cols.filter((col) => col !== 'id').map((col) => `${col} = ?`).join(', ')} WHERE id = ?`,
        )
        try {
          withTransaction(() => {
            for (const row of rows) {
              if (!books.has(String(row.book_id ?? ''))) {
                result.skipped += 1
                continue
              }
              const existing = find.get(String(row.id)) as unknown as
                | { updated_at?: string; note?: string; page?: number; book_id?: string }
                | undefined
              if (!existing) {
                insert.run(...cols.map((col) => cellValue(row, col)))
                result.annotations += 1
                continue
              }
              const decision = resolveConflict(existing.updated_at, row.updated_at, conflictPolicy)
              if (decision.conflict) {
                const snippet = String(existing.note || row.note || '').trim()
                recordConflict(
                  {
                    entity: 'annotation',
                    id: String(row.id),
                    title: snippet ? snippet.slice(0, 40) : `第 ${String(existing.page ?? row.page ?? '?')} 页标注`,
                    bookId: String(existing.book_id || row.book_id || ''),
                    localUpdatedAt: String(existing.updated_at ?? ''),
                    remoteUpdatedAt: String(row.updated_at ?? ''),
                  },
                  decision.takeRemote,
                )
              }
              if (decision.takeRemote) {
                update.run(...cols.filter((col) => col !== 'id').map((col) => cellValue(row, col)), String(row.id))
                result.annotations += 1
              }
            }
          })
        } catch (error) {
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
      // 同一 chapter_id 在快照里出现多行时只保留最新一行（本表 chapter_id 是主键）。
      const deduped = dedupeNewestBy(rows, 'chapter_id')
      result.skipped += deduped.duplicates
      try {
        withTransaction(() => {
          for (const row of deduped.rows) {
            const chapterId = String(row.chapter_id ?? '').trim()
            const bookId = String(row.book_id ?? '').trim()
            if (!chapterId || !bookId || !books.has(bookId) || !chapters.has(chapterId)) {
              result.skipped += 1
              continue
            }
            // 逐行 try/catch：reading_positions 的 book_id/scroll_*/updated_at 都是 NOT NULL，
            // 快照里一条缺列就足以让整个分区回滚，把同批已合并的进度一起丢掉。
            try {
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
              } else if (isNewer(row.updated_at, existing.updated_at)) {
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
            } catch (error) {
              result.skipped += 1
              logWarn('db-merge', '阅读位置合并跳过一行', {
                error: error instanceof Error ? error.message : String(error),
              })
            }
          }
        })
      } catch (error) {
        failPartition('阅读位置', error)
      }
    }

    if (hasTable(source, 'bookmarks') && hasTable(conn, 'bookmarks')) {
      const cols = pickCols(source, conn, 'bookmarks', [
        'id', 'book_id', 'chapter_id', 'scroll_ratio', 'scroll_top', 'page', 'label', 'quote', 'created_at',
      ])
      if (cols.length) {
        const rows = source.prepare(`SELECT ${cols.join(', ')} FROM bookmarks`).all() as unknown as Array<
          Record<string, unknown>
        >
        const exists = conn.prepare('SELECT 1 FROM bookmarks WHERE id = ?')
        // 不能用 `INSERT OR IGNORE`：它连 NOT NULL / CHECK / 外键冲突一起忽略，
        // 被丢掉的书签既不计入 bookmarks 也不计入 skipped，用户完全感知不到同步少了数据。
        const insert = conn.prepare(
          `INSERT INTO bookmarks (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        )
        try {
          withTransaction(() => {
            for (const row of rows) {
              const id = String(row.id ?? '').trim()
              if (!id) {
                result.skipped += 1
                continue
              }
              if (!books.has(String(row.book_id ?? '')) || !chapters.has(String(row.chapter_id ?? ''))) {
                result.skipped += 1
                continue
              }
              // 已存在就是幂等合并，不算丢失。
              if (exists.get(id)) continue
              try {
                insert.run(...cols.map((col) => cellValue(row, col)))
                result.bookmarks += 1
              } catch (error) {
                result.skipped += 1
                logWarn('db-merge', '书签合并跳过一行', {
                  error: error instanceof Error ? error.message : String(error),
                })
              }
            }
          })
        } catch (error) {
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
      // DO UPDATE 带 WHERE：本地值更大时不再执行更新，`changes` 才能反映「真的并入了一行」。
      // 否则 MAX() 保留下来的旧值也会被计进 result.stats，返回给 UI 的合并统计是虚高的。
      const upsert = conn.prepare(
        `INSERT INTO reading_stats_days (day, seconds) VALUES (?, ?)
         ON CONFLICT(day) DO UPDATE SET seconds = excluded.seconds
         WHERE excluded.seconds > reading_stats_days.seconds`,
      )
      try {
        withTransaction(() => {
          for (const row of rows) {
            const seconds = mergeSeconds(row.seconds)
            if (seconds === null) {
              result.skipped += 1
              continue
            }
            if (Number(upsert.run(row.day, seconds).changes) === 0) {
              result.skipped += 1
              continue
            }
            result.stats += 1
          }
        })
      } catch (error) {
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
         ON CONFLICT(book_id) DO UPDATE SET seconds = excluded.seconds
         WHERE excluded.seconds > reading_stats_books.seconds`,
      )
      try {
        withTransaction(() => {
          for (const row of rows) {
            if (!books.has(String(row.book_id))) {
              result.skipped += 1
              continue
            }
            const seconds = mergeSeconds(row.seconds)
            if (seconds === null) {
              result.skipped += 1
              continue
            }
            if (Number(upsert.run(row.book_id, seconds).changes) === 0) {
              result.skipped += 1
              continue
            }
            result.stats += 1
          }
        })
      } catch (error) {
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
      try {
        withTransaction(() => {
          for (const row of rows) {
            const bookId = String(row.book_id ?? '')
            if (!books.has(bookId)) {
              result.skipped += 1
              continue
            }
            const existing = find.get(bookId) as unknown as { updated_at?: string } | undefined
            if (!existing || isNewer(row.updated_at, existing.updated_at)) {
              upsert.run(bookId, sqlValue(row.plan), sqlValue(row.created_at), sqlValue(row.updated_at))
              result.plans += 1
            }
          }
        })
      } catch (error) {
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
      try {
        withTransaction(() => {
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
            } else if (isNewer(row.updated_at, existing.updated_at)) {
              update.run(cellValue(row, 'title'), cellValue(row, 'content'), cellValue(row, 'updated_at'), week)
              result.reviews += 1
            }
          }
        })
      } catch (error) {
        failPartition('周复盘', error)
      }
    }

  } finally {
    source.close()
    // 快照可能带进了新的 note_embeddings 行（不经过 db-notes 的写路径），让向量缓存下次全量重建。
    resetEmbeddingVectorCache()
  }
  return result
}
