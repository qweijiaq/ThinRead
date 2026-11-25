import type { DatabaseSync } from 'node:sqlite'

let db: DatabaseSync | null = null

export function getDatabase(): DatabaseSync {
  if (!db) throw new Error('数据库尚未初始化')
  return db
}

/**
 * 接管一个已打开的连接。允许传 null 会绕过 closeDatabase() 直接丢句柄（不 close、不 checkpoint），
 * 所以签名只收一个真实连接；「清空连接」的语义统一由 closeDatabase() 负责。
 *
 * 替换前先关闭旧连接：initDatabase() 被重复调用时（恢复备份、切换数据目录、测试用例），
 * 前一个 DatabaseSync 既没 close 也没 finalize，WAL 里未 checkpoint 的写入会丢，句柄也会泄漏。
 */
export function setDatabase(connection: DatabaseSync): void {
  if (db && db !== connection) closeDatabase()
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
