import { getDatabase } from './database.js'
import { logWarn } from './logger.js'

/**
 * 读时降级计数：既要在日志里看得见规模，也要能扛过重启。
 * 只存在内存时，用户重启后再导出诊断包会看到 `corruptRows: 0`，
 * 恰好把真实的库损坏掩盖掉，所以累计值写进 meta 表。
 */
const META_KEY = 'data_health.corrupt_rows'

/** 首次触发、上量、上量一个数量级各打一条；之后每 100 次补一条，避免刷屏也不至于完全静默。 */
const LOG_THRESHOLDS = new Set([1, 10, 100])
const LOG_EVERY = 100
/** 非日志阈值的中间值也定期落盘：崩溃时最多丢这么多次计数。 */
const FLUSH_EVERY = 20

const corruptRowCounts = new Map<string, number>()
let loadedFromDisk = false

/** 把 meta 里的历史累计值并进内存（只做一次，读失败下次再试）。 */
function ensureLoaded(): void {
  if (loadedFromDisk) return
  try {
    const row = getDatabase().prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as
      | { value: string }
      | undefined
    loadedFromDisk = true
    if (!row?.value) return
    const parsed = JSON.parse(row.value) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    for (const [scope, value] of Object.entries(parsed as Record<string, unknown>)) {
      const count = Math.floor(Number(value))
      if (!Number.isFinite(count) || count <= 0) continue
      // 本进程可能已经先记了几条：以磁盘累计为基线上加。
      corruptRowCounts.set(scope, (corruptRowCounts.get(scope) ?? 0) + count)
    }
  } catch {
    // 数据库尚未初始化 / meta 读失败：内存计数仍然有效，下次再尝试读取历史。
  }
}

function persist(): void {
  try {
    getDatabase()
      .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      .run(META_KEY, JSON.stringify(Object.fromEntries(corruptRowCounts)))
  } catch {
    // 落盘失败不影响读路径：内存计数仍在，诊断包本次会话里照样能看到。
  }
}

/** 读时降级不是错误，但需要可度量；诊断包会带上这里的计数。 */
export function markCorruptRow(scope: string): void {
  ensureLoaded()
  const key = typeof scope === 'string' && scope.trim() ? scope.trim() : 'unknown'
  const next = (corruptRowCounts.get(key) ?? 0) + 1
  corruptRowCounts.set(key, next)
  if (LOG_THRESHOLDS.has(next)) {
    logWarn('db:corrupt-row', '读取到损坏数据，已降级', { scope: key, count: next })
    persist()
  } else if (next % LOG_EVERY === 0) {
    logWarn('db:corrupt-row', '损坏数据持续增加', { scope: key, count: next })
    persist()
  } else if (next % FLUSH_EVERY === 0) {
    persist()
  }
}

export function getDataHealth(): { corruptRows: number; corruptSamples: Record<string, number> } {
  ensureLoaded()
  return {
    corruptRows: [...corruptRowCounts.values()].reduce((sum, value) => sum + value, 0),
    corruptSamples: Object.fromEntries(corruptRowCounts),
  }
}
