import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { logWarn } from './logger.js'

let db: DatabaseSync | null = null

/** 获取数据库。 */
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
/**
 * 预处理语句缓存：同一连接上同一条 SQL 的 prepare 只做一次。
 * 热点路径（打开章节、列笔记、切章节保存进度）每次 IPC 都会 prepare 数条固定 SQL；
 * node:sqlite 的 prepare 会走 SQLite 词法/语法分析 + 字节码生成，缓存后这些开销全部省掉。
 * 动态 SQL 也会进缓存，因此设上限防止无限增长；超过上限时整体清空重新缓存。
 */
const STATEMENT_CACHE_LIMIT = 256
let statementCache: Map<string, StatementSync> | null = null

/** 设置数据库。 */
export function setDatabase(connection: DatabaseSync): void {
  if (db && db !== connection) closeDatabase()
  db = connection
  const cache = new Map<string, StatementSync>()
  statementCache = cache
  const originalPrepare = connection.prepare.bind(connection)
  connection.prepare = ((sql: string): StatementSync => {
    const cached = cache.get(sql)
    if (cached) return cached
    const statement = originalPrepare(sql)
    if (cache.size >= STATEMENT_CACHE_LIMIT) cache.clear()
    cache.set(sql, statement)
    return statement
  }) as DatabaseSync['prepare']
}

/** 关闭数据库。 */
export function closeDatabase(): void {
  const current = db
  // 先置空状态：close() 抛错（还有未 finalize 的语句等）时不能留下一个已失效的句柄。
  db = null
  // 缓存里持有 StatementSync 引用：先放开缓存，避免连接关闭后语句对象继续占着内存。
  statementCache?.clear()
  statementCache = null
  if (!current) return
  try {
    current.close()
  } catch (error) {
    // 关闭失败不该打断调用方的清理流程（例如 main.ts 里紧随其后的临时目录清理）。
    console.warn('[db] 关闭数据库失败', error instanceof Error ? error.message : error)
  }
}

let transactionDepth = 0
let savepointSeq = 0

/**
 * 可嵌套的事务入口：最外层用 BEGIN IMMEDIATE，内层自动降级为 SAVEPOINT。
 * 在已有事务里再执行 BEGIN 会让 SQLite 报
 * "cannot start a transaction within a transaction"。
 */
export function withTransaction<T>(fn: () => T): T {
  const conn = getDatabase()
  if (transactionDepth > 0) {
    const name = `sp_${++savepointSeq}`
    conn.exec(`SAVEPOINT ${name}`)
    transactionDepth += 1
    try {
      const result = fn()
      conn.exec(`RELEASE ${name}`)
      return result
    } catch (error) {
      try {
        conn.exec(`ROLLBACK TO ${name}`)
        conn.exec(`RELEASE ${name}`)
      } catch (rollbackError) {
        // 回滚失败不覆盖原始错误（与 runMigrations 口径一致）。
        logWarn('db', 'SAVEPOINT 回滚失败（事务可能已被 SQLite 回滚）。', {
          name,
          error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        })
      }
      throw error
    } finally {
      transactionDepth -= 1
    }
  }
  conn.exec('BEGIN IMMEDIATE')
  transactionDepth += 1
  try {
    const result = fn()
    conn.exec('COMMIT')
    return result
  } catch (error) {
    try {
      conn.exec('ROLLBACK')
    } catch (rollbackError) {
      // 同上：不让回滚失败掩盖真实错误。
      logWarn('db', '事务回滚失败（事务可能已被 SQLite 回滚）。', {
        error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      })
    }
    throw error
  } finally {
    transactionDepth -= 1
  }
}
