
import type { DatabaseSync } from 'node:sqlite'

import type { 
  NoteKind } from '../shared/types.js'






















import { markCorruptRow } from './db-health.js'


export interface NoteForEmbedding {
  id: string
  title: string
  content: string
  tags: string[]
}

export interface SemanticNote {
  id: string
  bookId: string
  bookTitle: string
  chapterId: string | null
  chapterTitle: string | null
  title: string
  content: string
  tags: string[]
  vector: Float32Array | null
  model: string | null
}

/** 列出用于生成嵌入的笔记记录。 */
export function listNotesForEmbedding(model: string): NoteForEmbedding[] {
  const rows = database()
    .prepare(
      `SELECT n.id, n.title, n.content, n.tags
       FROM notes n
       LEFT JOIN note_embeddings e ON e.note_id = n.id
       WHERE e.note_id IS NULL OR e.model != ?
       ORDER BY n.updated_at`,
    )
    .all(model) as unknown as Array<{ id: string; title: string; content: string; tags: string }>
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    content: row.content,
    tags: parseTags(row.tags),
  }))
}

/**
 * 向量以 Float32Array 小端 BLOB 存进 note_embeddings.vector（user_version=11 迁移负责把旧的
 * TEXT JSON 行一次性转换；读侧两种形态都兼容）。检索前整表只解析一遍并常驻在这里，
 * 不再每次查询对全库逐行 JSON.parse。
 * 失效对账用 MAX(updated_at) 位点 + 行数：所有写入都经本模块（updated_at 为 UTC ISO，
 * 字典序即时序）；外部整批读写（书回收站恢复、快照合并）会改变行数或位点，
 * 行数对不上时退回全量重建。
 */
interface CachedVector {
  model: string
  vector: Float32Array | null
}
import { getDatabase } from './database.js'
const database = getDatabase

const embeddingVectorCache = new Map<string, CachedVector>()
let embeddingCacheWatermark = ''
let embeddingCacheLoaded = false
let embeddingRevision = 0

/** 每次 embedding 行新增/更新/删除都自增：semantic.ts 用它判断 warm 期间是否需要重读候选。 */
export function getEmbeddingRevision(): number {
  return embeddingRevision
}

/** 换库（initDatabase）时必须清空：缓存绑定的是上一个数据库世代。 */
export function resetEmbeddingVectorCache(): void {
  embeddingVectorCache.clear()
  embeddingCacheWatermark = ''
  embeddingCacheLoaded = false
  embeddingRevision += 1
}

/** 清除指定笔记的嵌入向量缓存并更新版本号。 */
export function invalidateNoteEmbedding(noteId: string): void {
  if (embeddingVectorCache.delete(noteId)) embeddingRevision += 1
}

/** 删除 note_embeddings 行的统一入口：写库 + 同步缓存/修订号，避免缓存里留下孤儿向量。 */
export function deleteNoteEmbeddingRow(conn: DatabaseSync, noteId: string): void {
  conn.prepare('DELETE FROM note_embeddings WHERE note_id = ?').run(noteId)
  if (embeddingVectorCache.delete(noteId)) embeddingRevision += 1
}

/** number[] → Float32Array 小端字节（Buffer，可直接绑定为 SQLite BLOB）。逐元素 setFloat32，不依赖宿主字节序。 */
export function encodeNoteVector(values: readonly number[]): Buffer {
  const out = Buffer.alloc(values.length * 4)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  for (let index = 0; index < values.length; index++) view.setFloat32(index * 4, values[index] ?? 0, true)
  return out
}

/** BLOB → Float32Array。先整体拷贝再读：sqlite 返回的 Buffer 不保证 4 字节对齐，不能直接换视图。 */
export function decodeNoteVector(raw: Uint8Array): Float32Array | null {
  if (raw.byteLength === 0 || raw.byteLength % 4 !== 0) return null
  const bytes = new Uint8Array(raw.byteLength)
  bytes.set(raw)
  const view = new DataView(bytes.buffer)
  const out = new Float32Array(bytes.byteLength / 4)
  for (let index = 0; index < out.length; index++) out[index] = view.getFloat32(index * 4, true)
  return out
}

/** 迁移与读路径共用：非法输入返回 null，并保持既有的 note.embedding 损坏上报口径。 */
function textJsonToFloat32(raw: string | null): Float32Array | null {
  const parsed = parseVector(raw)
  return parsed ? Float32Array.from(parsed) : null
}

/** 转换为缓存向量。 */
function toCachedVector(row: { note_id: string; model: string; vector: unknown }): CachedVector {
  const raw = row.vector
  if (raw instanceof Uint8Array) {
    const vector = decodeNoteVector(raw)
    if (!vector) markCorruptRow('note.embedding')
    return { model: row.model, vector }
  }
  // 迁移未跑到的旧行仍是 TEXT JSON。
  return { model: row.model, vector: textJsonToFloat32(typeof raw === 'string' ? raw : null) }
}

/** 确保嵌入向量缓存。 */
export function ensureEmbeddingVectorCache(): void {
  const conn = database()
  const head = conn
    .prepare('SELECT MAX(updated_at) AS watermark, COUNT(*) AS total FROM note_embeddings')
    .get() as unknown as { watermark: string | null; total: number } | undefined
  const watermark = String(head?.watermark ?? '')
  const total = Number(head?.total ?? 0)
  if (embeddingCacheLoaded && watermark === embeddingCacheWatermark && embeddingVectorCache.size === total) return
  const select = 'SELECT note_id, model, vector FROM note_embeddings'
  // 增量只在「位点确实前移」时可信：新增/更新行必然带更大的 updated_at。
  // 位点没动却行数对不上（写事务回滚把提前删除的缓存条目又还给库了、外部整批写入等）
  // 或行数多于库（外部删了行）时，一律全量重建，避免把不一致永久固化。
  const incremental =
    embeddingCacheLoaded && watermark !== embeddingCacheWatermark && embeddingVectorCache.size <= total
  if (incremental) {
    const rows = conn
      .prepare(`${select} WHERE updated_at > ?`)
      .all(watermark) as unknown as Array<{ note_id: string; model: string; vector: unknown }>
    for (const row of rows) embeddingVectorCache.set(row.note_id, toCachedVector(row))
  } else {
    const rows = conn.prepare(select).all() as unknown as Array<{ note_id: string; model: string; vector: unknown }>
    embeddingVectorCache.clear()
    for (const row of rows) embeddingVectorCache.set(row.note_id, toCachedVector(row))
    embeddingCacheLoaded = true
  }
  embeddingCacheWatermark = watermark
}

/** 读取指定笔记的缓存嵌入向量。 */
export function cachedVector(noteId: string): Float32Array | null {
  return embeddingVectorCache.get(noteId)?.vector ?? null
}

/** 将语义搜索结果行转换为带向量的结果列表。 */
function mapSemanticRows(
  rows: Array<{
    id: string
    book_id: string
    book_title: string
    chapter_id: string | null
    chapter_title: string | null
    title: string
    content: string
    tags: string
    model: string | null
  }>,
): SemanticNote[] {
  ensureEmbeddingVectorCache()
  return rows.map((row) => ({
    id: row.id,
    bookId: row.book_id,
    bookTitle: row.book_title,
    chapterId: row.chapter_id,
    chapterTitle: row.chapter_title,
    title: row.title,
    content: row.content,
    tags: parseTags(row.tags),
    vector: cachedVector(row.id),
    model: row.model,
  }))
}

/** 列出语义候选。 */
export function listSemanticCandidates(
  bookId: string,
  options: { excludeKinds?: NoteKind[] } = {},
): SemanticNote[] {
  const excluded = [...new Set(options.excludeKinds ?? [])]
  const kindFilter = excluded.length > 0 ? `AND n.kind NOT IN (${excluded.map(() => '?').join(', ')})` : ''
  const rows = database()
    .prepare(
      `SELECT n.id, n.book_id, b.title AS book_title, n.chapter_id, c.title AS chapter_title,
              n.title, n.content, n.tags, e.model
       FROM notes n
       JOIN books b ON b.id = n.book_id
       LEFT JOIN chapters c ON c.id = n.chapter_id
       LEFT JOIN note_embeddings e ON e.note_id = n.id
       WHERE n.book_id != ?
         ${kindFilter}
         AND TRIM(n.content) != ''`,
    )
    .all(bookId, ...excluded) as unknown as Parameters<typeof mapSemanticRows>[0]
  return mapSemanticRows(rows)
}

/** 全局语义搜索用：不排除当前书，检索所有带向量的笔记。 */
export function listSemanticCandidatesAll(options: { excludeKinds?: NoteKind[] } = {}): SemanticNote[] {
  const excluded = [...new Set(options.excludeKinds ?? [])]
  const kindFilter = excluded.length > 0 ? `AND n.kind NOT IN (${excluded.map(() => '?').join(', ')})` : ''
  const rows = database()
    .prepare(
      `SELECT n.id, n.book_id, b.title AS book_title, n.chapter_id, c.title AS chapter_title,
              n.title, n.content, n.tags, e.model
       FROM notes n
       JOIN books b ON b.id = n.book_id
       LEFT JOIN chapters c ON c.id = n.chapter_id
       LEFT JOIN note_embeddings e ON e.note_id = n.id
       WHERE TRIM(n.content) != ''
         ${kindFilter}`,
    )
    .all(...excluded) as unknown as Parameters<typeof mapSemanticRows>[0]
  return mapSemanticRows(rows)
}

/** 保存笔记嵌入。 */
export function saveNoteEmbedding(noteId: string, model: string, vector: number[]): void {
  const blob = encodeNoteVector(vector)
  database()
    .prepare(
      `INSERT INTO note_embeddings (note_id, model, dim, vector, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(note_id) DO UPDATE SET
         model = excluded.model,
         dim = excluded.dim,
         vector = excluded.vector,
         updated_at = excluded.updated_at`,
    )
    .run(noteId, model, vector.length, blob, new Date().toISOString())
  // 写穿透缓存：warm() 一批接一批地补建索引时，检索不必再回表整批重读。
  embeddingVectorCache.set(noteId, { model, vector: decodeNoteVector(blob) })
  embeddingRevision += 1
}

/** 解析标签。 */
export function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) return parsed.filter((tag): tag is string => typeof tag === 'string')
    markCorruptRow('note.tags')
  } catch {
    markCorruptRow('note.tags')
  }
  return []
}

/** 解析向量。 */
export function parseVector(raw: string | null): number[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed) && parsed.every((value) => typeof value === 'number')) {
      return parsed as number[]
    }
    markCorruptRow('note.embedding')
  } catch {
    markCorruptRow('note.embedding')
  }
  return null
}

