import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { closeDatabase, getDatabase, setDatabase, withTransaction } from './database.js'
import { artifactSource, contentAsMarkdown, contentKindForTool, getContent } from './db-content.js'
import { getBookStyle, getChapter, listBooks, saveBookStyle, saveChapterFormat } from './db-books.js'
import { createNote, encodeNoteVector, getNote, listChapterNotes, listNotes, parseNoteReport, replaceAiNotes, resetEmbeddingVectorCache, saveNoteReport } from './db-notes.js'
import { migrateWeeklyReviewNotes } from './db-reading.js'
import { CONTENT_KINDS } from '../shared/types.js'
import { markInterruptedBackgroundTasksPaused, pruneBackgroundTasks } from './tasks.js'
export { closeDatabase }
export { getDataHealth } from './db-health.js'
export * from './db-books.js'
export * from './db-content.js'
export * from './db-notes.js'
export * from './db-reading.js'
export * from './tasks.js'

import type { ContentApplyAction, ContentApplyResult, GeneratedNote } from '../shared/types.js'

import { formatArtifactSchema, notesArtifactSchema } from '../shared/schemas.js'


/** 初始化数据库连接与表结构并执行迁移。 */
export function initDatabase(dataDir: string): void {
  fs.mkdirSync(dataDir, { recursive: true })
  // 先关旧连接再开新的：否则切换数据目录 / 恢复备份时会同时持有两个 DatabaseSync
  // （旧句柄 + 它的 -wal/-shm 文件句柄），旧连接上未 checkpoint 的写入也可能被悄悄丢掉。
  closeDatabase()
  const conn = new DatabaseSync(path.join(dataDir, 'reading-notes.db'))
  setDatabase(conn)
  try {
    conn.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;

    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL,
      file_path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_opened_at TEXT,
      current_chapter_id TEXT,
      style_json TEXT
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      html TEXT,
      chars INTEGER NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'content',
      reason TEXT,
      classified_by TEXT,
      part_title TEXT,
      part_index INTEGER,
      is_part INTEGER NOT NULL DEFAULT 0,
      formatted_html TEXT,
      format_removed TEXT,
      format_updated_at TEXT,
      note_report TEXT,
      translated_text TEXT,
      translated_html TEXT,
      translated_at TEXT,
      UNIQUE(book_id, idx)
    );

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      quote TEXT,
      quote_verified INTEGER NOT NULL DEFAULT 0,
      author TEXT NOT NULL,
      edited INTEGER NOT NULL DEFAULT 0,
      tags TEXT NOT NULL DEFAULT '[]',
      section TEXT,
      importance INTEGER,
      role TEXT,
      expansion TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notes_book ON notes(book_id);
    CREATE INDEX IF NOT EXISTS idx_notes_chapter ON notes(chapter_id);

    CREATE TABLE IF NOT EXISTS note_embeddings (
      note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      /* 向量存 Float32Array 小端 BLOB（见 db-notes.ts 的 encodeNoteVector）；
         旧库存的是 TEXT JSON，由 user_version=11 迁移转换。 */
      vector BLOB NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ocr_jobs (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      start_page INTEGER NOT NULL DEFAULT 1,
      end_page INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'running',
      current INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ocr_jobs_updated ON ocr_jobs(updated_at DESC);

    CREATE TABLE IF NOT EXISTS reading_positions (
      chapter_id TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      scroll_ratio REAL NOT NULL DEFAULT 0,
      scroll_top REAL NOT NULL DEFAULT 0,
      page INTEGER,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reading_positions_book ON reading_positions(book_id);

    CREATE TABLE IF NOT EXISTS reading_stats_days (
      day TEXT PRIMARY KEY,
      seconds INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS reading_stats_books (
      book_id TEXT PRIMARY KEY,
      seconds INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS reading_stats_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS weekly_reviews (
      id TEXT PRIMARY KEY,
      week TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reading_plans (
      book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
      plan TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bookmarks (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
      scroll_ratio REAL NOT NULL DEFAULT 0,
      scroll_top REAL NOT NULL DEFAULT 0,
      page INTEGER,
      label TEXT NOT NULL,
      quote TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bookmarks_chapter ON bookmarks(chapter_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS pdf_annotations (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      page INTEGER NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'yellow',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pdf_annotations_book_page ON pdf_annotations(book_id, page, created_at);

    CREATE TABLE IF NOT EXISTS note_trash (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      book_id TEXT,
      chapter_id TEXT,
      deleted_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chapter_trash (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      deleted_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chapter_trash_book ON chapter_trash(book_id, deleted_at DESC);

    CREATE TABLE IF NOT EXISTS background_tasks (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      book_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      failures TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reader_marks (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
      quote TEXT NOT NULL,
      style TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reader_marks_chapter ON reader_marks(chapter_id, created_at);

    CREATE TABLE IF NOT EXISTS lab_artifacts (
      tool TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'latest',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      meta TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tool, scope)
    );

    CREATE TABLE IF NOT EXISTS lab_artifact_versions (
      id TEXT PRIMARY KEY,
      tool TEXT NOT NULL,
      scope TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      meta TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lab_artifact_versions_tool ON lab_artifact_versions(tool, created_at DESC);

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
    // 向量缓存绑定「读出它的那个数据库世代」：换库/恢复备份后必须先清空，
    // 否则旧库的 embedding 会在新库的语义检索里冒出来。
    resetEmbeddingVectorCache()
    runMigrations(conn)
    migrateWeeklyReviewNotes()
    markInterruptedBackgroundTasksPaused()
    pruneBackgroundTasks()
    // 撤销快照是进程内状态，绑在「写出它的那个数据库世代」上：恢复备份 / 切换数据目录后
    // 旧 token 不能还有效，否则撤销会把上一个库的 HTML 或笔记写进刚恢复的库。
    resetContentUndo()
  } catch (error) {
    // 初始化中途失败（库损坏、磁盘满、迁移报错）时不能把半成品连接留在全局状态里：
    // 否则 getDatabase() 会拿到一个表结构残缺的句柄继续跑，main.ts 的 recoverCorruptDatabase
    // 也会因为连接未关而 rename 不动损坏的库文件。关掉再抛，让调用方从干净状态重试。
    closeDatabase()
    throw error
  }
}

export const SCHEMA_VERSION = 13

interface SchemaMigration {
  version: number
  run(conn: DatabaseSync): void
}

/** 旧库（user_version=0）一次性补齐当前 schema；以后每次结构变化追加新版本。 */
const MIGRATIONS: SchemaMigration[] = [
  {
    version: 1,
    /** 执行第 1 版数据库结构迁移。 */
    run(conn) {
      migrateBooks(conn)
      migrateChapters(conn)
      migrateNotes(conn)
      migrateLabArtifacts(conn)
      migrateLabArtifactMetadata(conn)
      backfillChapterNoteSnapshots(conn)
    },
  },
  {
    version: 2,
    /** 执行第 2 版数据库结构迁移。 */
    run(conn) {
      conn.exec(`
        CREATE TABLE IF NOT EXISTS chapter_trash (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL,
          payload TEXT NOT NULL,
          deleted_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chapter_trash_book ON chapter_trash(book_id, deleted_at DESC);
      `)
    },
  },
  {
    version: 3,
    /** 执行第 3 版数据库结构迁移。 */
    run(conn) {
      conn.exec(`
        CREATE TABLE IF NOT EXISTS background_tasks (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          book_id TEXT NOT NULL,
          payload TEXT NOT NULL,
          status TEXT NOT NULL,
          done INTEGER NOT NULL DEFAULT 0,
          total INTEGER NOT NULL DEFAULT 0,
          failures TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `)
    },
  },
  {
    version: 4,
    // 补上列表页、回收站清理和任务查询真正用到的索引。
    run(conn) {
      conn.exec(`
        CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_notes_book_updated ON notes(book_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_notes_chapter_created ON notes(chapter_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_note_trash_deleted ON note_trash(deleted_at);
        CREATE INDEX IF NOT EXISTS idx_chapter_trash_deleted ON chapter_trash(deleted_at);
        CREATE INDEX IF NOT EXISTS idx_tasks_status_updated ON background_tasks(status, updated_at);
      `)
    },
  },
  {
    version: 5,
    // 整章 AI 译文，用于在原文和译文之间切换。
    run(conn) {
      const columns = new Set(
        (conn.prepare('PRAGMA table_info(chapters)').all() as unknown as Array<{ name: string }>).map((row) => row.name),
      )
      if (!columns.has('translated_text')) conn.exec('ALTER TABLE chapters ADD COLUMN translated_text TEXT')
      if (!columns.has('translated_html')) conn.exec('ALTER TABLE chapters ADD COLUMN translated_html TEXT')
      if (!columns.has('translated_at')) conn.exec('ALTER TABLE chapters ADD COLUMN translated_at TEXT')
    },
  },
  {
    version: 6,
    // 翻译保留 HTML 结构，避免标题和表格在纯文本回退时丢失。
    run(conn) {
      const columns = new Set(
        (conn.prepare('PRAGMA table_info(chapters)').all() as unknown as Array<{ name: string }>).map((row) => row.name),
      )
      if (!columns.has('translated_html')) conn.exec('ALTER TABLE chapters ADD COLUMN translated_html TEXT')
    },
  },
  {
    version: 7,
    // 书籍级回收站：删除整本书时保留 30 天，避免只能回滚整库备份。
    run(conn) {
      conn.exec(`
        CREATE TABLE IF NOT EXISTS book_trash (
          id TEXT PRIMARY KEY,
          payload TEXT NOT NULL,
          file_dir TEXT NOT NULL,
          deleted_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_book_trash_deleted ON book_trash(deleted_at);
      `)
    },
  },
  {
    version: 8,
    // 书架状态：待读 / 在读 / 读完 / 归档。
    run(conn) {
      const columns = new Set(
        (conn.prepare('PRAGMA table_info(books)').all() as unknown as Array<{ name: string }>).map((row) => row.name),
      )
      if (!columns.has('shelf_status')) {
        conn.exec("ALTER TABLE books ADD COLUMN shelf_status TEXT NOT NULL DEFAULT 'reading'")
      }
    },
  },
  {
    version: 9,
    // PDF 原版页面标注。
    run(conn) {
      conn.exec(`
        CREATE TABLE IF NOT EXISTS pdf_annotations (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          page INTEGER NOT NULL,
          x REAL NOT NULL,
          y REAL NOT NULL,
          width REAL NOT NULL,
          height REAL NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT 'yellow',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pdf_annotations_book_page ON pdf_annotations(book_id, page, created_at);
      `)
    },
  },
  {
    version: 10,
    // 笔记颜色标签。注意：新库的 `CREATE TABLE notes` 里并没有 color 列（只有
    // section/importance/role/expansion），补列同样依赖这条 ALTER，注释不能写成「新库已有」。
    // 与其他迁移同一口径：table_info 预检缺列才 ALTER，不靠 catch 错误文本判重。
    run(conn) {
      const columns = new Set(
        (conn.prepare('PRAGMA table_info(notes)').all() as unknown as Array<{ name: string }>).map((row) => row.name),
      )
      if (!columns.has('color')) conn.exec('ALTER TABLE notes ADD COLUMN color TEXT')
    },
  },
  {
    version: 11,
    // 向量列从 TEXT JSON 转成 Float32Array 小端 BLOB（读侧两种形态都兼容）。
    // 预检式：只挑 typeof(vector) = 'text' 且形如 JSON 数组的行；转完该行变 'blob'，
    // 重跑不会再选中 → 幂等。坏行（非法 JSON / 非数值数组）原样留成 TEXT，
    // 交给读路径的 markCorruptRow 上报，不在迁移里静默丢数据。
    // SQLite 动态类型：列声明的 TEXT/BLOB 不影响另一种存储类的读写，无需 ALTER TABLE。
    run(conn) {
      const rows = conn
        .prepare(
          `SELECT note_id, vector FROM note_embeddings WHERE typeof(vector) = 'text' AND TRIM(vector) LIKE '[%'`,
        )
        .all() as unknown as Array<{ note_id: string; vector: string }>
      for (const row of rows) {
        let parsed: unknown
        try {
          parsed = JSON.parse(row.vector) as unknown
        } catch {
          continue
        }
        if (!Array.isArray(parsed) || !parsed.every((value) => typeof value === 'number')) continue
        conn
          .prepare('UPDATE note_embeddings SET vector = ? WHERE note_id = ?')
          .run(encodeNoteVector(parsed as number[]), row.note_id)
      }
    },
  },
  {
    version: 12,
    // 发表追踪（台账级）：一份生成内容（内容库里的 `lab_artifact_versions` 行，UI 上叫「内容」）
    // 发到了哪些平台，加上内容自己的连载序号与目标日期。
    //
    // 可重入口径与前面的迁移一致：建表/建索引走 IF NOT EXISTS，补列先 PRAGMA table_info 预检，
    // 靠 catch 错误文本判重会在下一次换 SQLite 版本的措辞时静默失效。
    // `content_id` 外键带 CASCADE：彻底删除一份内容时台账跟着走（回收站里的内容行还在，
    // 台账也留着，恢复后徽标不会凭空丢失）；而 `books`/`chapters` 的级联会间接删掉内容行，
    // 于是也删掉台账，不会留下指向已不存在内容的孤儿记录。
    run(conn) {
      conn.exec(`
        CREATE TABLE IF NOT EXISTS publications (
          id TEXT PRIMARY KEY,
          content_id TEXT NOT NULL REFERENCES lab_artifact_versions(id) ON DELETE CASCADE,
          platform TEXT NOT NULL,
          platform_custom TEXT,
          url TEXT,
          published_at TEXT NOT NULL,
          note TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_publications_content ON publications(content_id);
      `)
      const columns = new Set(
        (conn.prepare('PRAGMA table_info(lab_artifact_versions)').all() as unknown as Array<{ name: string }>).map(
          (row) => row.name,
        ),
      )
      if (!columns.has('series_no')) conn.exec('ALTER TABLE lab_artifact_versions ADD COLUMN series_no INTEGER')
      if (!columns.has('series_date')) conn.exec('ALTER TABLE lab_artifact_versions ADD COLUMN series_date TEXT')
    },
  },
  {
    version: 13,
    run(conn) {
      const columns = conn.prepare('PRAGMA table_info(reader_marks)').all()
      if (!columns.some(row => row.name === 'start_offset')) {
        conn.exec('ALTER TABLE reader_marks ADD COLUMN start_offset INTEGER')
      }
    },
  },
]

/** 读取结构版本。 */
function readSchemaVersion(conn: DatabaseSync): number {
  const row = conn.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
  return Number(row?.user_version ?? 0)
}

/** 获取结构版本。 */
export function getSchemaVersion(): number {
  return readSchemaVersion(database())
}

/** 运行迁移。 */
function runMigrations(conn: DatabaseSync): void {
  let current = readSchemaVersion(conn)
  for (const migration of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
    if (migration.version <= current) continue
    withTransaction(() => {
      migration.run(conn)
      conn.exec(`PRAGMA user_version = ${migration.version}`)
      current = migration.version
    })
  }
}

/** 迁移笔记。 */
function migrateNotes(conn: DatabaseSync): void {
  const columns = new Set(
    (conn.prepare('PRAGMA table_info(notes)').all() as unknown as Array<{ name: string }>).map((row) => row.name),
  )
  const additions: Array<[string, string]> = [
    ['section', 'TEXT'],
    ['importance', 'INTEGER'],
    ['role', 'TEXT'],
    ['color', 'TEXT'],
    ['expansion', 'TEXT'],
  ]
  for (const [name, ddl] of additions) {
    if (!columns.has(name)) conn.exec(`ALTER TABLE notes ADD COLUMN ${name} ${ddl}`)
  }
}

/** 迁移实验台产物。 */
function migrateLabArtifacts(conn: DatabaseSync): void {
  conn
    .prepare(
      `INSERT OR IGNORE INTO lab_artifact_versions (id, tool, scope, title, content, meta, created_at)
       SELECT 'legacy:' || tool || ':' || scope, tool, scope, title, content, meta, updated_at
       FROM lab_artifacts`,
    )
    .run()
}

/** 迁移实验台产物元数据。 */
function migrateLabArtifactMetadata(conn: DatabaseSync): void {
  const columns = new Set(
    (conn.prepare('PRAGMA table_info(lab_artifact_versions)').all() as unknown as Array<{ name: string }>).map(
      (row) => row.name,
    ),
  )
  const additions: Array<[string, string]> = [
    ['kind', 'TEXT'],
    ['book_id', 'TEXT'],
    ['chapter_id', 'TEXT'],
    ['favorite', 'INTEGER NOT NULL DEFAULT 0'],
    ['status', "TEXT NOT NULL DEFAULT 'draft'"],
    ['updated_at', 'TEXT'],
    ['deleted_at', 'TEXT'],
    ['applied_note_id', 'TEXT'],
    ['current_at', 'TEXT'],
  ]
  for (const [name, ddl] of additions) {
    if (!columns.has(name)) conn.exec(`ALTER TABLE lab_artifact_versions ADD COLUMN ${name} ${ddl}`)
  }
  conn.exec("UPDATE lab_artifact_versions SET kind = tool WHERE kind IS NULL OR kind = ''")
  // 原来是把整张表 (id, tool, kind) 取出来逐行判断、逐行 prepare+run：历史 tool 名
  // （chapter-notes、book-compose…）几乎都不等于合法 kind，实际效果是每行都被写两次，
  // 启动路径的事务里对整表做 N 次语句编译。改成按 tool 去重后每种 tool 一条 UPDATE，
  // 语句数只与 tool 种类有关，与行数无关。
  const kindPlaceholders = CONTENT_KINDS.map(() => '?').join(', ')
  const staleTools = conn
    .prepare(
      `SELECT DISTINCT tool FROM lab_artifact_versions WHERE kind IS NULL OR kind NOT IN (${kindPlaceholders})`,
    )
    .all(...CONTENT_KINDS) as unknown as Array<{ tool: string | null }>
  const updateKindByTool = conn.prepare('UPDATE lab_artifact_versions SET kind = ? WHERE tool IS ?')
  for (const row of staleTools) {
    updateKindByTool.run(contentKindForTool(String(row.tool ?? '')), row.tool ?? null)
  }
  conn.exec("UPDATE lab_artifact_versions SET updated_at = created_at WHERE updated_at IS NULL OR updated_at = ''")
  conn.exec(
    'CREATE INDEX IF NOT EXISTS idx_lab_artifact_versions_content ON lab_artifact_versions(status, updated_at DESC)',
  )
  conn.exec(
    'CREATE INDEX IF NOT EXISTS idx_lab_artifact_versions_scope ON lab_artifact_versions(tool, scope, updated_at DESC)',
  )
  backfillArtifactSources(conn)
}

/** 为缺少笔记快照的章节回填快照数据。 */
function backfillChapterNoteSnapshots(conn: DatabaseSync): void {
  const chapters = conn
    .prepare(
      `SELECT DISTINCT n.book_id, n.chapter_id, c.title AS chapter_title, b.title AS book_title, c.note_report
       FROM notes n
       JOIN chapters c ON c.id = n.chapter_id
       JOIN books b ON b.id = n.book_id
       WHERE n.author = 'ai' AND n.chapter_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM lab_artifact_versions a
           WHERE a.tool = 'chapter-notes' AND a.chapter_id = n.chapter_id
         )`,
    )
    .all() as unknown as Array<{
    book_id: string
    chapter_id: string
    chapter_title: string
    book_title: string
    note_report: string | null
  }>
  if (chapters.length === 0) return
  const insert = conn.prepare(
    `INSERT INTO lab_artifact_versions
       (id, tool, scope, title, content, meta, created_at, kind, book_id, chapter_id, favorite, status, updated_at, applied_note_id)
     VALUES (?, 'chapter-notes', ?, ?, ?, ?, ?, 'notes', ?, ?, 0, 'draft', ?, NULL)`,
  )
  const now = new Date().toISOString()
  for (const row of chapters) {
    const notes = listNotes(row.book_id, row.chapter_id).filter((note) => note.author === 'ai')
    if (notes.length === 0) continue
    const report = parseNoteReport(row.note_report)
    insert.run(
      crypto.randomUUID(),
      `chapter:${row.chapter_id}`,
      `${row.book_title} · ${row.chapter_title} · 笔记`,
      JSON.stringify({ notes, report }),
      JSON.stringify({ bookId: row.book_id, chapterId: row.chapter_id, chapterTitle: row.chapter_title }),
      now,
      row.book_id,
      row.chapter_id,
      now,
    )
  }
}

/** 为缺少来源信息的产物回填书籍与章节来源。 */
function backfillArtifactSources(conn: DatabaseSync): void {
  const rows = conn
    .prepare(
      "SELECT id, scope, tool, meta FROM lab_artifact_versions WHERE book_id IS NULL OR chapter_id IS NULL",
    )
    .all() as unknown as Array<{ id: string; scope: string; tool: string; meta: string | null }>
  if (rows.length === 0) return
  const update = conn.prepare(
    'UPDATE lab_artifact_versions SET book_id = COALESCE(?, book_id), chapter_id = COALESCE(?, chapter_id), kind = COALESCE(kind, ?) WHERE id = ?',
  )
  for (const row of rows) {
    const source = artifactSource(row.tool, row.scope, row.meta)
    update.run(source.bookId, source.chapterId, contentKindForTool(row.tool), row.id)
  }
}

/** 迁移书籍。 */
function migrateBooks(conn: DatabaseSync): void {
  const columns = new Set(
    (conn.prepare('PRAGMA table_info(books)').all() as unknown as Array<{ name: string }>).map((row) => row.name),
  )
  if (!columns.has('style_json')) conn.exec('ALTER TABLE books ADD COLUMN style_json TEXT')
  if (!columns.has('shelf_status')) conn.exec("ALTER TABLE books ADD COLUMN shelf_status TEXT NOT NULL DEFAULT 'reading'")
  if (!columns.has('genre')) conn.exec("ALTER TABLE books ADD COLUMN genre TEXT NOT NULL DEFAULT 'auto'")
  if (!columns.has('cover_path')) conn.exec('ALTER TABLE books ADD COLUMN cover_path TEXT')
}

/** 旧版本的数据库没有章节标记字段，启动时补列。 */
function migrateChapters(conn: DatabaseSync): void {
  const columns = new Set(
    (conn.prepare('PRAGMA table_info(chapters)').all() as unknown as Array<{ name: string }>).map((row) => row.name),
  )
  const additions: Array<[string, string]> = [
    ['hidden', 'INTEGER NOT NULL DEFAULT 0'],
    ['kind', "TEXT NOT NULL DEFAULT 'content'"],
    ['reason', 'TEXT'],
    ['classified_by', 'TEXT'],
    ['part_title', 'TEXT'],
    ['part_index', 'INTEGER'],
    ['is_part', 'INTEGER NOT NULL DEFAULT 0'],
    ['formatted_html', 'TEXT'],
    ['format_removed', 'TEXT'],
    ['format_updated_at', 'TEXT'],
    ['note_report', 'TEXT'],
    ['translated_text', 'TEXT'],
    ['translated_html', 'TEXT'],
    ['translated_at', 'TEXT'],
  ]
  for (const [name, ddl] of additions) {
    if (!columns.has(name)) conn.exec(`ALTER TABLE chapters ADD COLUMN ${name} ${ddl}`)
  }
}

const database = getDatabase

/** 供拆出去的领域模块（PDF 标注、快照合并）复用同一个连接。 */
export function getDb(): DatabaseSync {
  return database()
}

/**
 * 用 SQLite 自己的 VACUUM INTO 做一致性快照，避免直接复制 WAL 中的半写状态。
 *
 * 先 VACUUM 到临时文件再原子替换：VACUUM 失败（磁盘满、锁冲突）时，上一份可用备份还在。
 * 目标目录由调用方决定（备份目录 / os.tmpdir()），这里只拒绝明显非法的路径。
 */
export function backupDatabaseTo(filePath: string): void {
  const target = path.resolve(filePath)
  if (path.dirname(target) === target) throw new Error('备份路径无效。')
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) throw new Error('备份路径指向一个目录。')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const staging = `${target}.staging-${process.pid}-${crypto.randomUUID()}`
  try {
    // 路径走参数绑定，不拼进 SQL 文本：省掉转义逻辑，也避免路径里的引号导致语法错误。
    database().prepare('VACUUM INTO ?').run(staging)
    try {
      fs.renameSync(staging, target)
    } catch {
      // Windows 上 rename 不能覆盖已存在的文件。
      fs.rmSync(target, { force: true })
      fs.renameSync(staging, target)
    }
  } catch (error) {
    fs.rmSync(staging, { force: true })
    throw error
  }
}

const contentUndoStack = new Map<string, { kind: 'format' | 'notes'; chapterId: string; bookId: string | null; content: string }>()

/** 记录一次可撤销的内容操作并限制历史长度。 */
function rememberContentUndo(entry: { kind: 'format' | 'notes'; chapterId: string; bookId: string | null; content: string }): string {
  const token = crypto.randomUUID()
  contentUndoStack.set(token, entry)
  while (contentUndoStack.size > 20) {
    const oldest = contentUndoStack.keys().next().value
    if (typeof oldest !== 'string') break
    contentUndoStack.delete(oldest)
  }
  return token
}

/** 清空撤销栈：换库（initDatabase）时必须调用，否则旧 token 会把上一个库的内容写进新库。 */
function resetContentUndo(): void {
  contentUndoStack.clear()
}

/**
 * 用 SAVEPOINT 把一组多步写操作变成原子的。
 * 不能直接 `BEGIN IMMEDIATE`：`replaceAiNotes` 内部已经开了事务，嵌套 BEGIN 会直接报错；
 * SAVEPOINT 可以嵌套，且失败时只回滚这一组，不会把调用方的事务一起掀掉。
 */
function inContentSavepoint<T>(_name: string, fn: () => T): T {
  return withTransaction(fn)
}

/** 快照字符串损坏时给出业务错误，而不是把原始英文 SyntaxError 抛给 UI。 */
function parseUndoSnapshot(content: string): unknown {
  try {
    return JSON.parse(content)
  } catch {
    throw new Error('撤销快照已损坏。')
  }
}

/** 撤销最近一次“应用到章节”；只保留当前进程内最近 20 次。 */
export function undoContentApply(token: string): ContentApplyResult {
  const entry = contentUndoStack.get(token)
  if (!entry) throw new Error('这次应用已经无法撤销。')
  // token 只在整组写操作成功后才消费：中途失败（章节已被删除等）时用户还能重试，
  // 原写法先 delete 再执行，一次失败这条快照就永久消失。
  if (entry.kind === 'format') {
    const parsed = formatArtifactSchema.safeParse(parseUndoSnapshot(entry.content))
    if (!parsed.success) throw new Error('撤销快照已损坏。')
    inContentSavepoint('content_undo', () => {
      saveChapterFormat(entry.chapterId, parsed.data.html, parsed.data.removed)
      if (parsed.data.style && entry.bookId) saveBookStyle(entry.bookId, parsed.data.style)
    })
    contentUndoStack.delete(token)
    return { appliedTo: 'chapter', chapterId: entry.chapterId, message: '已撤销上次排版应用。' }
  }
  const parsed = notesArtifactSchema.safeParse(parseUndoSnapshot(entry.content))
  if (!parsed.success) throw new Error('撤销快照已损坏。')
  const generated: GeneratedNote[] = parsed.data.notes.map((note) => ({
    kind: note.kind,
    title: note.title,
    content: note.content,
    quote: note.quote,
    quoteVerified: note.quoteVerified,
    tags: note.tags,
    section: note.section,
    importance: note.importance,
    role: note.role,
    divergences: note.divergences,
  }))
  inContentSavepoint('content_undo', () => {
    replaceAiNotes(entry.chapterId, generated)
    if (parsed.data.report) saveNoteReport(entry.chapterId, parsed.data.report)
  })
  contentUndoStack.delete(token)
  return { appliedTo: 'chapter', chapterId: entry.chapterId, message: '已撤销上次笔记恢复。' }
}

/** 应用内容。 */
export function applyContent(id: string, action: ContentApplyAction): ContentApplyResult {
  const item = getContent(id)
  if (!item || item.status === 'deleted') throw new Error('这份生成内容已经删除。')

  if (action === 'current') {
    database()
      .prepare("UPDATE lab_artifact_versions SET current_at = ?, status = 'adopted', updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), new Date().toISOString(), id)
    return { appliedTo: 'current', message: '已设为当前内容。' }
  }

  if (action === 'source') {
    const chapterId = item.chapterId
    if (!chapterId) throw new Error('这份内容没有关联章节。')
    if (item.kind === 'format') {
      const parsed = formatArtifactSchema.safeParse(parseUndoSnapshot(item.content))
      if (!parsed.success) throw new Error('这份排版的格式异常，无法应用。')
      const chapter = getChapter(chapterId)
      const currentHtml = chapter.formattedHtml ?? chapter.html ?? ''
      const undoToken = currentHtml.trim()
        ? rememberContentUndo({
            kind: 'format',
            chapterId,
            bookId: item.bookId,
            content: JSON.stringify({
              html: currentHtml,
              removed: chapter.removed,
              style: item.bookId ? getBookStyle(item.bookId) : undefined,
            }),
          })
        : undefined
      // 「章节正文 → 书籍样式 → artifact 状态」三步必须同生共死：
      // 中途失败会留下「正文已改写但 artifact 未标记 adopted」或「样式写了、正文没写」的不一致状态，
      // 而 undo token 已经入栈，调用方也拿不到返回值去提示用户回滚。
      inContentSavepoint('content_apply', () => {
        saveChapterFormat(chapterId, parsed.data.html, parsed.data.removed)
        if (parsed.data.style && item.bookId) saveBookStyle(item.bookId, parsed.data.style)
        database()
          .prepare("UPDATE lab_artifact_versions SET status = 'adopted', updated_at = ? WHERE id = ?")
          .run(new Date().toISOString(), id)
      })
      return { appliedTo: 'chapter', chapterId, message: '排版已应用到章节。', undoToken }
    }
    if (item.kind === 'notes') {
      const parsed = notesArtifactSchema.safeParse(parseUndoSnapshot(item.content))
      if (!parsed.success) throw new Error('这份记录的格式异常，无法恢复笔记。')
      // 快照必须按章节取：replaceAiNotes 是按 chapter 删的，按 bookId 取会漏掉能撤销的旧笔记。
      const existing = listChapterNotes(chapterId).filter((note) => note.author === 'ai' && !note.edited)
      const chapter = getChapter(chapterId)
      const undoToken = existing.length > 0
        ? rememberContentUndo({
            kind: 'notes',
            chapterId,
            bookId: item.bookId,
            content: JSON.stringify({ notes: existing, report: chapter.noteReport }),
          })
        : undefined
      const generated: GeneratedNote[] = parsed.data.notes.map((note) => ({
        kind: note.kind,
        title: note.title,
        content: note.content,
        quote: note.quote,
        quoteVerified: note.quoteVerified,
        tags: note.tags,
        section: note.section,
        importance: note.importance,
        role: note.role,
        divergences: note.divergences,
      }))
      // 笔记分支同理：replaceAiNotes 内部自带事务，用 SAVEPOINT 才能把
      // 「换笔记 → 写报告 → 标记 adopted」三步合成一次原子操作。
      inContentSavepoint('content_apply', () => {
        replaceAiNotes(chapterId, generated)
        if (parsed.data.report) saveNoteReport(chapterId, parsed.data.report)
        database()
          .prepare("UPDATE lab_artifact_versions SET status = 'adopted', updated_at = ? WHERE id = ?")
          .run(new Date().toISOString(), id)
      })
      return { appliedTo: 'chapter', chapterId, message: '这组笔记已恢复到章节。', undoToken }
    }
    throw new Error('这份内容不能直接应用到来源章节。')
  }

  if (action === 'note') {
    if (item.appliedNoteId) {
      try {
        const existing = getNote(item.appliedNoteId)
        return { appliedTo: 'note', noteId: existing.id, message: '这份内容已经存为笔记。' }
      } catch {
        // 原笔记已删除，重新存一份。
      }
    }
    const bookId = item.bookId ?? (listBooks()[0]?.id ?? null)
    if (!bookId) throw new Error('还没有可以存放笔记的书。')
    const note = createNote({
      bookId,
      chapterId: item.chapterId,
      kind: 'summary',
      title: item.title,
      content: contentAsMarkdown(item),
    })
    database()
      .prepare("UPDATE lab_artifact_versions SET status = 'adopted', applied_note_id = ?, updated_at = ? WHERE id = ?")
      .run(note.id, new Date().toISOString(), id)
    return { appliedTo: 'note', noteId: note.id, message: '已存为笔记。' }
  }

  return { appliedTo: 'none', message: '没有执行任何操作。' }
}
