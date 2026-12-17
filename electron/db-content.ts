import crypto from 'node:crypto'

import type {
  ContentFilter,
  ContentItem,
  ContentKind,
  ContentStatus,
  LabArtifact,
  PageResult,
} from '../shared/types.js'
import { getDatabase } from './database.js'

const database = getDatabase

export const DELETED_CONTENT_RETENTION_DAYS = 30

/** 内容库的“已删除”是回收站；超过保留期后清理，已归档内容不受影响。 */
export function pruneDeletedContent(days = DELETED_CONTENT_RETENTION_DAYS): number {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  const result = database()
    .prepare("DELETE FROM lab_artifact_versions WHERE status = 'deleted' AND COALESCE(updated_at, created_at) < ?")
    .run(cutoff)
  return Number(result.changes ?? 0)
}

const ARTIFACT_VERSIONS_PER_SCOPE = 30
let artifactInsertCount = 0

/**
 * 每个工具 + 范围只保留最近 N 份生成快照。
 * 收藏、当前版本和回收站里的内容不参与清理，避免内容库无限膨胀。
 */
export function pruneArtifactVersions(keepPerScope = ARTIFACT_VERSIONS_PER_SCOPE): number {
  const keep = Math.max(5, Math.floor(Number(keepPerScope) || 0))
  try {
    const result = database()
      .prepare(
        `DELETE FROM lab_artifact_versions
         WHERE id IN (
           SELECT id FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY tool, scope
                      ORDER BY COALESCE(updated_at, created_at) DESC
                    ) AS rn
             FROM lab_artifact_versions
             WHERE status NOT IN ('deleted', 'adopted')
               AND applied_note_id IS NULL
               AND favorite = 0
               AND current_at IS NULL
           )
           WHERE rn > ?
         )`,
      )
      .run(keep)
    return Number(result.changes) || 0
  } catch {
    // 清理失败不影响生成结果写入。
    return 0
  }
}

const CHAT_TOOL_IDS = new Set([
  'author-roundtable',
  'library-research',
  'devils-advocate',
  'book-club',
  'chapter-chat',
  'feynman',
])
const REPORT_TOOL_IDS = new Set([
  'cross-book-synthesis',
  'weekly-review',
  'reading-path',
  'annual-report',
  'argument-map',
  'chapter-annotations',
  'margin-note',
  'view-timeline',
  'knowledge-gaps',
  'fact-check',
  'podcast',
])

/** 将实验工具映射为内容类型。 */
export function contentKindForTool(tool: string): ContentKind {
  if (tool === 'book-compose') return 'compose'
  if (tool === 'chapter-notes') return 'notes'
  if (tool === 'chapter-format') return 'format'
  if (tool === 'adaptive-quiz') return 'quiz'
  if (tool === 'lab-dedupe' || tool === 'lab-merge') return 'suggestion'
  if (tool === 'lab-pdf-page') return 'pdf'
  if (tool === 'relation-graph') return 'graph'
  if (CHAT_TOOL_IDS.has(tool)) return 'chat'
  if (REPORT_TOOL_IDS.has(tool)) return 'report'
  return 'other'
}

/** 解析元数据对象。 */
function parseMetaObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 从产物元数据解析来源书籍与章节。 */
export function artifactSource(
  tool: string,
  scope: string,
  meta: string | null,
): { bookId: string | null; chapterId: string | null } {
  const parsed = parseMetaObject(meta)
  let chapterId = typeof parsed.chapterId === 'string' && parsed.chapterId ? parsed.chapterId : null
  let bookId = typeof parsed.bookId === 'string' && parsed.bookId ? parsed.bookId : null
  const chapterMatch = scope.match(/^chapter:(.+)$/)
  if (!chapterId && chapterMatch) chapterId = chapterMatch[1]!
  if (chapterId) {
    const row = database().prepare('SELECT book_id FROM chapters WHERE id = ?').get(chapterId) as
      | { book_id: string }
      | undefined
    // chapters 表里查不到这个 id：扔回一个悬空的 chapter_id 只会让内容库的
    // `LEFT JOIN chapters` 匹配不到、丢掉书名/章节名，所以直接丢弃这个无效引用。
    if (row) bookId = bookId ?? row.book_id
    else chapterId = null
  }
  if (!bookId && scope) {
    // 章节问答 / 出题 / 费曼的 scope 直接就是章节 id。
    const chapterRow = database().prepare('SELECT id, book_id FROM chapters WHERE id = ?').get(scope) as
      | { id: string; book_id: string }
      | undefined
    if (chapterRow) {
      chapterId = chapterRow.id
      bookId = chapterRow.book_id
    }
  }
  if (!bookId) {
    const bookMatch = scope.match(/^book:(.+)$/)
    const booksMatch = scope.match(/^books:(.+)$/)
    const pdfMatch = scope.match(/^pdf:([^:]+):/)
    if (bookMatch) bookId = bookMatch[1]!
    else if (booksMatch) bookId = booksMatch[1]!.split(',')[0]!.trim() || null
    else if (pdfMatch) bookId = pdfMatch[1]!
  }
  if (tool === 'book-compose' && !bookId) {
    const bookMatch = scope.match(/^book:(.+)$/)
    if (bookMatch) bookId = bookMatch[1]!
  }
  return { bookId, chapterId }
}

/**
 * 明确可以「跨作用域取最新」的工具：结果本身就是全局的（去重/合并建议），
 * 或者渲染层会按 payload 里的 {bookId, page} 再核一遍归属（LabPdfPage 用无 scope 查询恢复上次看的页）。
 * 其余工具带 'latest'/空 scope 查询时只读旧版全局记录，绝不扫别的书/章节的产物。
 */
const GLOBAL_LATEST_TOOLS = new Set(['lab-dedupe', 'lab-merge', 'lab-pdf-page'])

/** 旧版全局作用域，以及新版里同样表示「全局」的作用域名：只有这些才回退到旧数据。 */
const GLOBAL_FALLBACK_SCOPES = new Set(['latest', 'library'])

/** 获取实验台产物。 */
export function getLabArtifact(tool: string, scope = 'latest'): LabArtifact | null {
  const conn = database()
  const cleanScope = typeof scope === 'string' ? scope.trim() || 'latest' : 'latest'
  // 「全局最新」= 跨作用域取该工具最新一条。只有本来就是全局的工具才允许这样读：
  // 按书/章节定作用域的工具（book-compose / relation-graph / 章节问答 / 出题 / 费曼…）
  // 用默认参数查询时会拿到别的书、别的章节的生成结果，上层很难察觉。
  const wantsGlobalLatest = cleanScope === 'latest' && GLOBAL_LATEST_TOOLS.has(tool)
  let row = (wantsGlobalLatest
    ? conn
        .prepare(
          "SELECT * FROM lab_artifact_versions WHERE tool = ? AND status != 'deleted' ORDER BY COALESCE(current_at, created_at) DESC LIMIT 1",
        )
        .get(tool)
    : conn
        .prepare(
          "SELECT * FROM lab_artifact_versions WHERE tool = ? AND scope = ? AND status != 'deleted' ORDER BY COALESCE(current_at, created_at) DESC LIMIT 1",
        )
        .get(tool, cleanScope)) as LabArtifactRow | undefined
  // 兼容旧版本只保存 latest 的结果：**只对全局作用域**回退。
  // 按书/章节定作用域时绝不回退——否则「这本书还没有成稿」会显示成另一本书的成稿。
  if (!row && cleanScope !== 'latest' && GLOBAL_FALLBACK_SCOPES.has(cleanScope)) {
    row = conn
      .prepare(
        "SELECT * FROM lab_artifact_versions WHERE tool = ? AND scope = 'latest' AND status != 'deleted' ORDER BY COALESCE(current_at, created_at) DESC LIMIT 1",
      )
      .get(tool) as LabArtifactRow | undefined
  }
  return row ? mapLabArtifact(row) : null
}

/** 根据 ID 获取实验台产物版本。 */
export function getLabArtifactById(id: string): LabArtifact | null {
  const row = database().prepare('SELECT * FROM lab_artifact_versions WHERE id = ?').get(id) as
    | LabArtifactRow
    | undefined
  return row ? mapLabArtifact(row) : null
}

interface LabArtifactRow {
  id: string
  tool: string
  scope: string
  title: string
  content: string
  meta: string | null
  created_at: string
  kind: string | null
  book_id: string | null
  chapter_id: string | null
  favorite: number | null
  status: string | null
  updated_at: string | null
  deleted_at: string | null
  applied_note_id: string | null
  current_at: string | null
}

interface ContentRow extends LabArtifactRow {
  book_title: string | null
  chapter_title: string | null
}

/** 列出实验台产物。 */
export function listLabArtifacts(tool: string, limit = 30, scope?: string): LabArtifact[] {
  const cleanScope = typeof scope === 'string' ? scope.trim() : ''
  // 之前只能按 tool 全局取前 N 条，再由渲染层过滤 `scope === book:<id>`：
  // 书架上有几十本书、每本几个版本时，本书的版本会被别的书挤光，历史下拉直接空掉。
  // 带 scope 时在 SQL 侧先过滤再 limit，取到的才是「这本书的最近 N 版」。
  const rowLimit = Math.min(Math.max(limit, 1), 100)
  const rows = cleanScope
    ? (database()
        .prepare(
          "SELECT * FROM lab_artifact_versions WHERE tool = ? AND scope = ? AND status != 'deleted' ORDER BY COALESCE(current_at, created_at) DESC LIMIT ?",
        )
        .all(tool, cleanScope, rowLimit) as unknown as LabArtifactRow[])
    : (database()
        .prepare(
          "SELECT * FROM lab_artifact_versions WHERE tool = ? AND status != 'deleted' ORDER BY COALESCE(current_at, created_at) DESC LIMIT ?",
        )
        .all(tool, rowLimit) as unknown as LabArtifactRow[])
  return rows.map(mapLabArtifact)
}

/**
 * 成书「模型对比」稿的作用域。
 *
 * 对比稿和成稿共用 `tool='book-compose'`，如果也写进 `book:<id>`，
 * `getLabArtifact('book-compose', 'book:<id>')` 取的是「最新一条」，对比稿于是变成界面上的当前稿：
 * 用户只是点了一下「模型对比」，成稿就被换成了另一个模型的产物。
 * 放在独立 scope 里，两条时间线互不覆盖，对比稿也仍然留在内容库可查。
 * 前缀用 `compare:` 而不是给 `book:` 加后缀，避免 `artifactSource` 的 `^book:(.+)$`
 * 把 `<id>:compare` 当成书名解析。
 */
export function composeCompareScope(bookId: string): string {
  return `compare:book:${bookId}`
}

/** 按 tool + 精确 scope 取内容库记录：成稿的「当前稿」要排除对比稿，只能按 scope 取。 */
export function listContentByScope(tool: string, scope: string, limit = 10): ContentItem[] {
  if (!tool || !scope) return []
  const rows = database()
    .prepare(
      `${contentSelect()}
       WHERE a.tool = ? AND a.scope = ? AND a.status != 'deleted'
       ORDER BY COALESCE(NULLIF(a.updated_at, ''), a.created_at) DESC, a.created_at DESC
       LIMIT ?`,
    )
    .all(tool, scope, Math.min(Math.max(Number(limit) || 1, 1), 100)) as unknown as ContentRow[]
  return rows.map(mapContentItem)
}

/**
 * 章节翻译的「完整性台账」。
 *
 * 单段翻译失败会回退成原文并照常落库，`chapters.translated_html` 于是只说明「有译文」，
 * 看不出「有 3 段其实是外语」。`chapters` 表没有可用的 meta 列，而 `electron/db-books.ts`
 * 在本轮改动边界之外，所以台账写进 `lab_artifact_versions`：
 * `tool='chapter-translation'`、`scope='chapter:<id>'`、`status='archived'`，
 * 默认的内容库视图（`status='active'`）看不到它，标题也不带章节名，免得混进全局搜索结果。
 * 旧的译文没有台账记录，读取时一律按「没有失败段」处理：不去猜历史数据，只保证新写入正确。
 */
const TRANSLATION_LEDGER_TOOL = 'chapter-translation'
const TRANSLATION_LEDGER_TITLE = '译文完整性记录'

export interface TranslationOutcome {
  failedUnits: number
  totalUnits: number
}

/** 解析翻译元数据。 */
function parseTranslationMeta(raw: string | null): TranslationOutcome | null {
  const parsed = parseMetaObject(raw)
  const failed = Number(parsed.failedUnits)
  const total = Number(parsed.totalUnits)
  if (!Number.isFinite(failed) || failed < 0) return null
  return { failedUnits: Math.floor(failed), totalUnits: Number.isFinite(total) && total >= 0 ? Math.floor(total) : 0 }
}

/** 记一次章节翻译的失败段数；同一章只保留最新一条（重译成功后会把失败数清零）。 */
export function recordChapterTranslationOutcome(input: {
  chapterId: string
  bookId?: string | null
  failedUnits: number
  totalUnits: number
}): void {
  const chapterId = typeof input.chapterId === 'string' ? input.chapterId.trim() : ''
  if (!chapterId) return
  const outcome: TranslationOutcome = {
    failedUnits: Math.max(0, Math.floor(Number(input.failedUnits) || 0)),
    totalUnits: Math.max(0, Math.floor(Number(input.totalUnits) || 0)),
  }
  const scope = `chapter:${chapterId}`
  const bookId = typeof input.bookId === 'string' && input.bookId.trim() ? input.bookId.trim() : null
  const meta = JSON.stringify({ chapterId, bookId, ...outcome })
  const now = new Date().toISOString()
  try {
    const updated = database()
      .prepare('UPDATE lab_artifact_versions SET meta = ?, updated_at = ? WHERE tool = ? AND scope = ?')
      .run(meta, now, TRANSLATION_LEDGER_TOOL, scope)
    if (Number(updated.changes) > 0) return
    const source = artifactSource(TRANSLATION_LEDGER_TOOL, scope, meta)
    database()
      .prepare(
        `INSERT INTO lab_artifact_versions
           (id, tool, scope, title, content, meta, created_at, kind, book_id, chapter_id, favorite, status, updated_at, applied_note_id)
         VALUES (?, ?, ?, ?, '', ?, ?, 'other', ?, ?, 0, 'archived', ?, NULL)`,
      )
      .run(
        crypto.randomUUID(),
        TRANSLATION_LEDGER_TOOL,
        scope,
        TRANSLATION_LEDGER_TITLE,
        meta,
        now,
        bookId ?? source.bookId,
        source.chapterId ?? chapterId,
        now,
      )
  } catch {
    // 台账只是质量记录，写失败不能影响已经落库的译文。
  }
}

/** 获取章节翻译的最终状态结果。 */
export function getChapterTranslationOutcome(chapterId: string): TranslationOutcome | null {
  const cleanId = typeof chapterId === 'string' ? chapterId.trim() : ''
  if (!cleanId) return null
  const row = database()
    .prepare(
      `SELECT meta FROM lab_artifact_versions
       WHERE tool = ? AND scope = ? AND status != 'deleted'
       ORDER BY COALESCE(NULLIF(updated_at, ''), created_at) DESC LIMIT 1`,
    )
    .get(TRANSLATION_LEDGER_TOOL, `chapter:${cleanId}`) as unknown as { meta: string | null } | undefined
  return parseTranslationMeta(row?.meta ?? null)
}

/** 有译文但仍有失败段的章节：`onlyMissing` 要把它们当成「没做完」重新排队。 */
export function listChaptersWithFailedTranslation(bookId: string): Set<string> {
  const cleanId = typeof bookId === 'string' ? bookId.trim() : ''
  if (!cleanId) return new Set()
  const rows = database()
    .prepare(
      `SELECT scope, meta FROM lab_artifact_versions
       WHERE tool = ? AND book_id = ? AND status != 'deleted'`,
    )
    .all(TRANSLATION_LEDGER_TOOL, cleanId) as unknown as Array<{ scope: string; meta: string | null }>
  const failed = new Set<string>()
  for (const row of rows) {
    const outcome = parseTranslationMeta(row.meta)
    if (!outcome || outcome.failedUnits <= 0) continue
    const chapterId = row.scope.match(/^chapter:(.+)$/)?.[1]
    if (chapterId) failed.add(chapterId)
  }
  return failed
}

/** 这一章的译文是否已经完整（没有台账记录按完整处理，不去猜历史数据）。 */
export function chapterTranslationIsComplete(chapterId: string): boolean {
  const outcome = getChapterTranslationOutcome(chapterId)
  return !outcome || outcome.failedUnits <= 0
}

/** 保存实验台产物。 */
export function saveLabArtifact(input: {
  tool: string
  scope: string
  title: string
  content: string
  meta?: string | null
  kind?: ContentKind
  bookId?: string | null
  chapterId?: string | null
}): LabArtifact {
  const tool = input.tool.trim()
  const scope = input.scope.trim() || 'latest'
  const title = input.title.trim() || 'AI 结果'
  if (!tool) throw new Error('工具无效。')
  if (typeof input.content !== 'string') throw new Error('生成内容无效。')
  const source = artifactSource(tool, scope, input.meta ?? null)
  const kind = input.kind ?? contentKindForTool(tool)
  const bookId = input.bookId !== undefined ? input.bookId : source.bookId
  const chapterId = input.chapterId !== undefined ? input.chapterId : source.chapterId
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  database()
    .prepare(
      `INSERT INTO lab_artifact_versions
         (id, tool, scope, title, content, meta, created_at, kind, book_id, chapter_id, favorite, status, updated_at, applied_note_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft', ?, NULL)`,
    )
    .run(id, tool, scope, title, input.content, input.meta ?? null, now, kind, bookId, chapterId, now)
  artifactInsertCount += 1
  if (artifactInsertCount % 20 === 0) pruneArtifactVersions()
  return {
    id,
    tool,
    scope,
    title,
    content: input.content,
    meta: input.meta ?? null,
    createdAt: now,
  }
}

/** 更新实验台产物。 */
export function updateLabArtifact(
  id: string,
  patch: { title?: string; content?: string; meta?: string | null },
): LabArtifact {
  const current = getLabArtifactById(id)
  if (!current) throw new Error('找不到这份生成内容。')
  const title = patch.title?.trim() || current.title
  const content = typeof patch.content === 'string' ? patch.content : current.content
  const meta = patch.meta !== undefined ? patch.meta : current.meta
  database()
    .prepare('UPDATE lab_artifact_versions SET title = ?, content = ?, meta = ?, updated_at = ? WHERE id = ?')
    .run(title, content, meta, new Date().toISOString(), id)
  const updated = getLabArtifactById(id)
  if (!updated) throw new Error('更新生成内容失败。')
  return updated
}

/** 将数据库产物行转换为实验产物对象。 */
function mapLabArtifact(row: LabArtifactRow): LabArtifact {
  return {
    id: row.id,
    tool: row.tool,
    scope: row.scope,
    title: row.title,
    content: row.content,
    meta: row.meta,
    createdAt: row.created_at,
  }
}

/** 将数据库行转换为内容条目对象。 */
function mapContentItem(row: ContentRow): ContentItem {
  return {
    ...mapLabArtifact(row),
    kind: (row.kind || contentKindForTool(row.tool)) as ContentKind,
    bookId: row.book_id,
    chapterId: row.chapter_id,
    bookTitle: row.book_title,
    chapterTitle: row.chapter_title,
    favorite: Number(row.favorite ?? 0) === 1,
    status: (row.status || 'draft') as ContentStatus,
    updatedAt: row.updated_at || row.created_at,
    appliedNoteId: row.applied_note_id,
  }
}

/** 返回内容条目的联表查询语句。 */
function contentSelect(): string {
  return `SELECT a.*, b.title AS book_title, c.title AS chapter_title
          FROM lab_artifact_versions a
          LEFT JOIN chapters c ON c.id = a.chapter_id
          LEFT JOIN books b ON b.id = COALESCE(a.book_id, c.book_id)`
}

/** 列出内容页面。 */
export function listContentPage(filter: ContentFilter = {}): PageResult<ContentItem> {
  const where: string[] = []
  const params: Array<string | number | null> = []
  const status = filter.status ?? 'active'
  if (status === 'active') where.push("a.status NOT IN ('archived', 'deleted')")
  else if (status !== 'all') {
    where.push('a.status = ?')
    params.push(status)
  }
  if (filter.favorite) where.push('a.favorite = 1')
  if (filter.kind) {
    where.push('a.kind = ?')
    params.push(filter.kind)
  }
  if (filter.tool) {
    where.push('a.tool = ?')
    params.push(filter.tool)
  }
  if (filter.bookId) {
    where.push('COALESCE(a.book_id, c.book_id) = ?')
    params.push(filter.bookId)
  }
  if (filter.chapterId) {
    where.push('a.chapter_id = ?')
    params.push(filter.chapterId)
  }
  if (filter.ids) {
    if (filter.ids.length === 0) return { items: [], total: 0 }
    where.push(`a.id IN (${filter.ids.map(() => '?').join(',')})`)
    params.push(...filter.ids)
  }
  if (filter.query?.trim()) {
    const escaped = filter.query.trim().replace(/[\\%_]/g, (char) => `\\${char}`)
    const like = `%${escaped}%`
    where.push("(a.title LIKE ? ESCAPE '\\' OR a.content LIKE ? ESCAPE '\\')")
    params.push(like, like)
  }
  const limit = Math.min(Math.max(filter.limit ?? 30, 1), 300)
  const offset = Math.max(filter.offset ?? 0, 0)
  const from = `FROM lab_artifact_versions a
    LEFT JOIN chapters c ON c.id = a.chapter_id
    LEFT JOIN books b ON b.id = COALESCE(a.book_id, c.book_id)
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`
  const total = Number(
    (database().prepare(`SELECT COUNT(*) AS total ${from}`).get(...params) as { total: number } | undefined)?.total ?? 0,
  )
  const rows = database()
    .prepare(
      // 排序口径与本文件其余查询统一：`updated_at` 允许为 NULL/空串（旧数据、未经迁移补齐的行），
      // SQLite 在 DESC 下会把 NULL 排到最后，那些内容会永远沉底、翻页也翻不到。
      `SELECT a.*, b.title AS book_title, c.title AS chapter_title ${from}
       ORDER BY COALESCE(NULLIF(a.updated_at, ''), a.created_at) DESC, a.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as unknown as ContentRow[]
  return { items: rows.map(mapContentItem), total }
}

/** 列出内容。 */
export function listContent(filter: ContentFilter = {}): ContentItem[] {
  return listContentPage({ ...filter, limit: filter.limit ?? 100 }).items
}



/** 获取内容。 */
export function getContent(id: string): ContentItem | null {
  const row = database().prepare(`${contentSelect()} WHERE a.id = ?`).get(id) as ContentRow | undefined
  return row ? mapContentItem(row) : null
}

/** 同一工具 + 同一作用域的历史版本，用于内容库的版本对比。 */
export function listContentVersions(tool: string, scope: string): ContentItem[] {
  if (!tool || !scope) return []
  const rows = database()
    .prepare(
      `${contentSelect()}
       WHERE a.tool = ? AND a.scope = ? AND a.status != 'deleted'
       ORDER BY COALESCE(NULLIF(a.updated_at, ''), a.created_at) DESC, a.created_at DESC
       LIMIT 100`,
    )
    .all(tool, scope) as unknown as ContentRow[]
  return rows.map(mapContentItem)
}

/** 设置内容收藏。 */
export function setContentFavorite(id: string, favorite: boolean): ContentItem {
  database().prepare('UPDATE lab_artifact_versions SET favorite = ? WHERE id = ?').run(favorite ? 1 : 0, id)
  const item = getContent(id)
  if (!item) throw new Error('找不到这份生成内容。')
  return item
}

/** 设置内容状态。 */
export function setContentStatus(id: string, status: ContentStatus): ContentItem {
  if (status !== 'draft' && status !== 'adopted' && status !== 'archived' && status !== 'deleted') {
    throw new Error('内容状态无效。')
  }
  database()
    .prepare('UPDATE lab_artifact_versions SET status = ?, deleted_at = ?, updated_at = ? WHERE id = ?')
    .run(status, status === 'deleted' ? new Date().toISOString() : null, new Date().toISOString(), id)
  const item = getContent(id)
  if (!item) throw new Error('找不到这份生成内容。')
  return item
}

/** 删除内容。 */
export function deleteContent(id: string): void {
  setContentStatus(id, 'deleted')
}

/** 清除内容。 */
export function purgeContent(id: string): void {
  const item = getContent(id)
  if (!item || item.status !== 'deleted') throw new Error('只有回收站里的内容可以彻底删除。')
  database().prepare('DELETE FROM lab_artifact_versions WHERE id = ?').run(id)
}

/** 清除已删除内容。 */
export function purgeDeletedContent(): number {
  const result = database().prepare("DELETE FROM lab_artifact_versions WHERE status = 'deleted'").run()
  return Number(result.changes) || 0
}

/** 将已存内容转换为 Markdown 文本。 */
export function contentAsMarkdown(item: ContentItem): string {
  if (item.kind === 'chat') {
    try {
      const parsed = JSON.parse(item.content) as { turns?: Array<{ role?: string; content?: string }> }
      if (Array.isArray(parsed.turns)) {
        return parsed.turns
          .map((turn) => `**${turn.role === 'user' ? '我' : '助手'}**：${turn.content ?? ''}`)
          .join('\n\n')
      }
    } catch {
      // 旧格式。
    }
  }
  if (item.kind === 'quiz') {
    try {
      const parsed = JSON.parse(item.content) as {
        quiz?: { questions?: Array<Record<string, unknown>> }
        questions?: Array<Record<string, unknown>>
      }
      const questions = parsed.quiz?.questions ?? parsed.questions
      if (Array.isArray(questions)) {
        return questions
          .map((question, index) => {
            const title = typeof question.question === 'string' ? question.question : ''
            const answer = typeof question.answer === 'string' ? question.answer : ''
            const source = typeof question.source === 'string' ? question.source : ''
            return `${index + 1}. **${title}**\n\n参考答案：${answer}${source ? `\n\n依据：${source}` : ''}`
          })
          .join('\n\n')
      }
    } catch {
      // 旧格式。
    }
  }
  if (item.kind === 'notes') {
    try {
      const parsed = JSON.parse(item.content) as { notes?: Array<Record<string, unknown>> }
      if (Array.isArray(parsed.notes)) {
        return parsed.notes
          .filter((note) => typeof note.content === 'string' && note.content.trim())
          .map((note) => {
            const title = typeof note.title === 'string' ? note.title : ''
            return `${title ? `### ${title}\n\n` : ''}${note.content as string}`
          })
          .join('\n\n')
      }
    } catch {
      // 旧格式。
    }
  }
  if (item.kind === 'graph') {
    try {
      const parsed = JSON.parse(item.content) as {
        title?: string
        genre?: string
        summary?: string
        plot?: string
        nodes?: Array<{ label?: string; kind?: string; role?: string; importance?: number; identity?: string; rank?: string; affiliation?: string; aliases?: string[]; realWorld?: boolean; encyclopedia?: string; description?: string }>
        edges?: Array<{ source?: string; target?: string; label?: string; description?: string }>
      }
      if (Array.isArray(parsed.nodes)) {
        return [
          parsed.title ? `# ${parsed.title}` : '',
          parsed.genre ? `体裁：${parsed.genre}` : '',
          parsed.summary ?? '',
          parsed.plot ?? '',
          '## 节点',
          ...parsed.nodes.map((node) => {
            const facts = [node.identity, node.rank, node.affiliation].filter(Boolean).join(' / ')
            const wiki = node.encyclopedia ? `\n  百科：${node.encyclopedia}` : ''
            return `- ${node.label ?? '未命名'}（${node.kind ?? 'other'}${node.role ? ` · ${node.role}` : ''}${node.importance ? ` · 重要度 ${node.importance}` : ''}${facts ? ` · ${facts}` : ''}）：${node.description ?? ''}${wiki}`
          }),
          '## 关系',
          ...(parsed.edges ?? []).map((edge) => `- ${edge.source ?? ''} — ${edge.label ?? '关系'} — ${edge.target ?? ''}${edge.description ? `：${edge.description}` : ''}`),
        ]
          .filter(Boolean)
          .join('\n')
      }
    } catch {
      // 旧格式直接显示原文。
    }
  }
  if (item.kind === 'compose') {
    try {
      const parsed = JSON.parse(item.content) as { markdown?: string }
      if (typeof parsed.markdown === 'string') return parsed.markdown
    } catch {
      // 旧格式。
    }
  }
  if (item.kind === 'pdf') {
    try {
      const parsed = JSON.parse(item.content) as { result?: { markdown?: string } }
      if (typeof parsed.result?.markdown === 'string') return parsed.result.markdown
    } catch {
      // 旧格式。
    }
  }
  if (item.kind === 'format') {
    try {
      const parsed = JSON.parse(item.content) as { note?: string }
      if (typeof parsed.note === 'string' && parsed.note.trim()) return parsed.note
    } catch {
      // 旧格式。
    }
  }
  return item.content
}

