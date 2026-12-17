


import type { 
  NoteQualitySummary } from '../shared/types.js'



















import { getDatabase } from './database.js'



export * from './db-notes-semantic.js'

const database = getDatabase

/**
 * 「已核对」的唯一口径：quote 非空且 quote_verified = 1。
 * 质量面板与审计面板原来各写一份，历史脏数据（quote 为空但 quote_verified = 1）会让两个面板
 * 给出互相矛盾的数字，所以抽成一处共用。prefix 用于 `n.` 这类带表别名的查询。
 */
export function verifiedQuoteSql(prefix = ''): string {
  const quote = `${prefix}quote`
  return `${quote} IS NOT NULL AND TRIM(${quote}) != '' AND ${prefix}quote_verified = 1`
}

/** 获取笔记质量。 */
export function getNoteQuality(): NoteQualitySummary {
  const row = database()
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN author = 'ai' THEN 1 ELSE 0 END) AS ai,
              SUM(CASE WHEN edited = 1 THEN 1 ELSE 0 END) AS edited,
              SUM(CASE WHEN quote IS NOT NULL AND TRIM(quote) != '' THEN 1 ELSE 0 END) AS quoted,
              SUM(CASE WHEN ${verifiedQuoteSql()} THEN 1 ELSE 0 END) AS verified
       FROM notes`,
    )
    .get() as unknown as {
    total: number | null
    ai: number | null
    edited: number | null
    quoted: number | null
    verified: number | null
  }
  const total = Number(row.total ?? 0)
  const quoted = Number(row.quoted ?? 0)
  const verified = Number(row.verified ?? 0)
  return {
    total,
    ai: Number(row.ai ?? 0),
    edited: Number(row.edited ?? 0),
    quoted,
    verified,
    verifiedRate: quoted === 0 ? 0 : verified / quoted,
  }
}
