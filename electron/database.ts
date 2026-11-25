import type { DatabaseSync } from 'node:sqlite'

let db: DatabaseSync | null = null

export function getDatabase(): DatabaseSync {
  if (!db) throw new Error('数据库尚未初始化')
  return db
}

export function setDatabase(connection: DatabaseSync | null): void {
  db = connection
}

export function closeDatabase(): void {
  const current = db
  // 先置空状态：close() 抛错（还有未 finalize 的语句等）时不能留下一个已失效的句柄。
  db = null
  if (!current) return
  try {
    current.close()
  } catch (error) {
    // 关闭失败不该打断调用方的清理流程（例如 main.ts 里紧随其后的临时目录清理）。
    console.warn('[db] 关闭数据库失败', error instanceof Error ? error.message : error)
  }
}
