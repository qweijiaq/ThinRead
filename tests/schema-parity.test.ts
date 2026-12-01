import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { closeDatabase, initDatabase } from '../electron/db.js'

/**
 * schema parity：空库直接建最新 schema 得到的表/列集合，必须等于「v0 旧库逐版本迁移」后的集合。
 * 新库 CREATE TABLE 与 ALTER 迁移是两条独立演进的路径，没有这条护栏时加列只改了其中一条
 * 不会被任何测试发现，旧库升级后直接缺列。
 */
function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-parity-'))
}

function snapshot(dbFile: string): Record<string, string[]> {
  const conn = new DatabaseSync(dbFile)
  try {
    const tables = conn
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as unknown as Array<{ name: string }>
    const out: Record<string, string[]> = {}
    for (const { name } of tables) {
      out[name] = (conn.prepare(`PRAGMA table_info("${name}")`).all() as unknown as Array<{ name: string }>)
        .map((row) => row.name)
        .sort()
    }
    return out
  } finally {
    conn.close()
  }
}

/** 与 tests/migrations.test.ts 同一套 v0 旧库表结构（books/chapters/notes 三张裸表）。 */
function createLegacyDatabase(dbFile: string): void {
  const conn = new DatabaseSync(dbFile)
  conn.exec(`
    CREATE TABLE books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL,
      file_path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_opened_at TEXT,
      current_chapter_id TEXT
    );
    CREATE TABLE chapters (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      html TEXT,
      chars INTEGER NOT NULL
    );
    CREATE TABLE notes (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      chapter_id TEXT,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      quote TEXT,
      quote_verified INTEGER NOT NULL DEFAULT 0,
      author TEXT NOT NULL,
      edited INTEGER NOT NULL DEFAULT 0,
      tags TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    PRAGMA user_version = 0;
  `)
  conn.close()
}

test('fresh schema and version-by-version migrated schema match', () => {
  const freshDir = tempDir()
  const legacyDir = tempDir()
  try {
    initDatabase(freshDir)
    closeDatabase()

    createLegacyDatabase(path.join(legacyDir, 'reading-notes.db'))
    initDatabase(legacyDir)
    closeDatabase()

    const fresh = snapshot(path.join(freshDir, 'reading-notes.db'))
    const migrated = snapshot(path.join(legacyDir, 'reading-notes.db'))
    const report: string[] = []
    for (const table of new Set([...Object.keys(fresh), ...Object.keys(migrated)])) {
      const freshColumns = fresh[table] ?? []
      const migratedColumns = migrated[table] ?? []
      const freshOnly = freshColumns.filter((column) => !migratedColumns.includes(column))
      const migratedOnly = migratedColumns.filter((column) => !freshColumns.includes(column))
      if (freshOnly.length > 0 || migratedOnly.length > 0) {
        report.push(`${table}: 新库独有 ${JSON.stringify(freshOnly)}，迁移库独有 ${JSON.stringify(migratedOnly)}`)
      }
    }
    assert.deepEqual(report, [], `表/列集合漂移：\n${report.join('\n')}`)
  } finally {
    closeDatabase()
    fs.rmSync(freshDir, { recursive: true, force: true })
    fs.rmSync(legacyDir, { recursive: true, force: true })
  }
})
