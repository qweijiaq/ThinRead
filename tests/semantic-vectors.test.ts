import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import {
  SCHEMA_VERSION,
  closeDatabase,
  createNote,
  decodeNoteVector,
  deleteNote,
  encodeNoteVector,
  getChapters,
  getEmbeddingRevision,
  getSchemaVersion,
  initDatabase,
  insertBook,
  listMapNotes,
  listSemanticCandidates,
  listSemanticCandidatesAll,
  saveNoteEmbedding,
} from '../electron/db.js'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

/** 读一份库文件里某条 embedding 的存储形态，用于断言迁移结果（独立连接，绕开进程内缓存）。 */
function embeddingStorage(dbFile: string, noteId: string): { storage: string; raw: unknown } {
  const conn = new DatabaseSync(dbFile)
  try {
    const row = conn
      .prepare("SELECT typeof(vector) AS storage, vector FROM note_embeddings WHERE note_id = ?")
      .get(noteId) as unknown as { storage: string; vector: unknown } | undefined
    return { storage: String(row?.storage ?? ''), raw: row?.vector }
  } finally {
    conn.close()
  }
}

test('migration turns TEXT JSON embedding vectors into little-endian Float32Array BLOBs, idempotently', () => {
  const dir = tempDir('reading-notes-vector-')
  const dbFile = path.join(dir, 'reading-notes.db')
  try {
    initDatabase(dir)
    const book = insertBook(
      { title: '向量迁移', author: '', format: 'text', filePath: path.join(dir, 'book.txt') },
      [{ title: '第一章', text: '第一章正文内容。', html: null }],
    )
    const chapter = getChapters(book.id)[0]!
    const note = createNote({
      bookId: book.id,
      chapterId: chapter.id,
      kind: 'point',
      title: '旧向量',
      content: '带 TEXT JSON 向量的笔记。',
      tags: [],
    })
    closeDatabase()

    // 模拟 user_version=10 时代写入的 TEXT JSON 向量（迁移跑完后不该再有这种行）。
    const legacy = new DatabaseSync(dbFile)
    legacy
      .prepare('INSERT INTO note_embeddings (note_id, model, dim, vector, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(note.id, 'legacy-model', 3, JSON.stringify([0.25, -0.5, 1]), '2025-01-01T00:00:00.000Z')
    legacy.exec('PRAGMA user_version = 10')
    legacy.close()

    initDatabase(dir)
    assert.equal(getSchemaVersion(), SCHEMA_VERSION)
    closeDatabase()
    const migrated = embeddingStorage(dbFile, note.id)
    assert.equal(migrated.storage, 'blob')
    const decoded = decodeNoteVector(migrated.raw as Uint8Array)
    assert.ok(decoded, 'BLOB 应能解回 Float32Array')
    assert.deepEqual(Array.from(decoded!), [0.25, -0.5, 1])

    // 幂等：再开一次库，行仍是同一份 BLOB，不会被二次「转换」弄坏。
    initDatabase(dir)
    closeDatabase()
    const again = embeddingStorage(dbFile, note.id)
    assert.equal(again.storage, 'blob')
    assert.deepEqual(Array.from(decodeNoteVector(again.raw as Uint8Array)!), [0.25, -0.5, 1])
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('saveNoteEmbedding writes BLOBs served through the resident vector cache', () => {
  const dir = tempDir('reading-notes-vector-cache-')
  try {
    initDatabase(dir)
    const source = insertBook(
      { title: '检索源', author: '', format: 'text', filePath: path.join(dir, 'source.txt') },
      [{ title: '第一章', text: '第一章正文内容。', html: null }],
    )
    const other = insertBook(
      { title: '当前书', author: '', format: 'text', filePath: path.join(dir, 'other.txt') },
      [{ title: '第一章', text: '第一章正文内容。', html: null }],
    )
    const chapter = getChapters(source.id)[0]!
    const note = createNote({
      bookId: source.id,
      chapterId: chapter.id,
      kind: 'point',
      title: '向量卡片',
      content: '这条卡片带 embedding。',
      tags: [],
    })

    const revisionBefore = getEmbeddingRevision()
    const vector = [0.5, -0.25, 0.125, 1]
    saveNoteEmbedding(note.id, 'test-model', vector)
    assert.ok(getEmbeddingRevision() > revisionBefore, '写入向量必须推进修订号')

    // 落库形态是 BLOB（独立连接读，绕开进程内缓存）。
    closeDatabase()
    assert.equal(embeddingStorage(path.join(dir, 'reading-notes.db'), note.id).storage, 'blob')
    initDatabase(dir)

    const candidates = listSemanticCandidates(other.id)
    const hit = candidates.find((candidate) => candidate.id === note.id)
    assert.ok(hit, '跨书候选应包含这条笔记')
    assert.equal(hit.model, 'test-model')
    assert.ok(hit.vector instanceof Float32Array, '候选向量应来自缓存里的 Float32Array')
    assert.deepEqual(Array.from(hit.vector!), Array.from(new Float32Array(vector)))

    // MapNote 走 IPC 回渲染层，仍是普通 number[] 数组。
    const mapped = listMapNotes(500).notes.find((item) => item.id === note.id)
    assert.ok(mapped)
    assert.deepEqual(mapped.vector, Array.from(new Float32Array(vector)))

    // 删除笔记后级联删了 embedding：缓存必须同步失效，不能再吐出旧向量。
    deleteNote(note.id)
    const afterDelete = listSemanticCandidatesAll().find((candidate) => candidate.id === note.id)
    assert.equal(afterDelete, undefined)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('vector cache still understands un-migrated TEXT JSON rows and garbage', () => {
  const dir = tempDir('reading-notes-vector-text-fallback-')
  const dbFile = path.join(dir, 'reading-notes.db')
  try {
    initDatabase(dir)
    const source = insertBook(
      { title: '旧格式', author: '', format: 'text', filePath: path.join(dir, 'old.txt') },
      [{ title: '第一章', text: '第一章正文内容。', html: null }],
    )
    const current = insertBook(
      { title: '对照书', author: '', format: 'text', filePath: path.join(dir, 'cur.txt') },
      [{ title: '第一章', text: '第一章正文内容。', html: null }],
    )
    const chapter = getChapters(source.id)[0]!
    const good = createNote({
      bookId: source.id,
      chapterId: chapter.id,
      kind: 'point',
      title: '文本向量',
      content: '向量还是 TEXT JSON（迁移未覆盖的旧行）。',
      tags: [],
    })
    const broken = createNote({
      bookId: source.id,
      chapterId: chapter.id,
      kind: 'point',
      title: '坏向量',
      content: '向量列是非法 JSON。',
      tags: [],
    })
    closeDatabase()

    const conn = new DatabaseSync(dbFile)
    conn
      .prepare('INSERT INTO note_embeddings (note_id, model, dim, vector, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(good.id, 'test-model', 2, JSON.stringify([0.75, -0.5]), '2025-02-01T00:00:00.000Z')
    conn
      .prepare('INSERT INTO note_embeddings (note_id, model, dim, vector, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(broken.id, 'test-model', 2, 'not-json', '2025-02-02T00:00:00.000Z')
    conn.close()

    initDatabase(dir)
    // 版本仍是当前 SCHEMA_VERSION（不会再触发迁移）：这两行模拟「外部工具/同步通道写进来的未转换旧形态」，
    // 验证读路径对 TEXT JSON 的兼容——good 解析成 Float32Array，broken 归 null 不炸检索。
    const verify = new DatabaseSync(dbFile)
    const stillText = verify
      .prepare("SELECT COUNT(*) AS n FROM note_embeddings WHERE typeof(vector) = 'text'")
      .get() as unknown as { n: number }
    assert.equal(Number(stillText.n), 2)
    verify.close()

    const candidates = listSemanticCandidates(current.id)
    const goodHit = candidates.find((candidate) => candidate.id === good.id)
    assert.ok(goodHit?.vector instanceof Float32Array, 'TEXT JSON 旧行应被解析成 Float32Array')
    assert.deepEqual(Array.from(goodHit!.vector!), Array.from(new Float32Array([0.75, -0.5])))
    const brokenHit = candidates.find((candidate) => candidate.id === broken.id)
    assert.equal(brokenHit?.vector, null, '非法向量按 null 处理，不能让整次检索抛错')
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('encodeNoteVector/decodeNoteVector round-trip is little-endian Float32', () => {
  const values = [0, 1, -1, 0.5, Math.PI, Number.MIN_VALUE, 1e30]
  const blob = encodeNoteVector(values)
  assert.equal(blob.length, values.length * 4)
  // 显式小端：0.5 的 IEEE754 表示是 00 00 00 3F，最低位字节在前。
  assert.deepEqual([...encodeNoteVector([0.5])], [0x00, 0x00, 0x00, 0x3f])
  const decoded = decodeNoteVector(blob)
  assert.ok(decoded)
  assert.deepEqual(
    Array.from(decoded!),
    Array.from(new Float32Array(values)),
  )
  assert.equal(decodeNoteVector(Buffer.alloc(3)), null, '长度不是 4 的倍数要判坏，不能读越界')
})
