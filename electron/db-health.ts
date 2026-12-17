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

/**
 * 允许出现的 scope 字面量。这里的键会直接进日志、诊断 JSON 和 meta 表：
 * 一旦有人把 noteId / bookId / URL / 文件路径拼进来，Map 会随数据无界增长、
 * 诊断包异常膨胀，`Object.fromEntries` 生成的普通对象还会出现 `__proto__`
 * 这类自有键。闭集联合类型 + 运行时白名单把这两件事一起挡在入口。
 */
export type CorruptScope = 'note.tags' | 'note.embedding' | 'note.fields' | 'note.divergences' | 'other'

const KNOWN_SCOPES = new Set<string>(['note.tags', 'note.embedding', 'note.fields', 'note.divergences'])

/**
 * 闭集就是上限：合法键只有 4 个，其余一律归并到 `'other'`，
 * 因此内存里的 distinct key 数恒 ≤ 5，不需要额外计数。
 * 白名单外的键（含磁盘上旧版本写入的、被外部改过的）都在这里被收敛掉。
 */
function sanitizeScope(value: unknown): CorruptScope {
  const key = typeof value === 'string' ? value.trim() : ''
  return KNOWN_SCOPES.has(key) ? (key as CorruptScope) : 'other'
}

const corruptRowCounts = new Map<CorruptScope, number>()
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
    for (const [rawScope, value] of Object.entries(parsed as Record<string, unknown>)) {
      const count = Math.floor(Number(value))
      if (!Number.isFinite(count) || count <= 0) continue
      // 磁盘上的键不一定是本进程写的（旧版本、被外部改过）：同样过一遍白名单。
      const scope = sanitizeScope(rawScope)
      // 本进程可能已经先记了几条：以磁盘累计为基线上加。
      corruptRowCounts.set(scope, (corruptRowCounts.get(scope) ?? 0) + count)
    }
  } catch {
    // 数据库尚未初始化 / meta 读失败：内存计数仍然有效，下次再尝试读取历史。
  }
}

/** 持久化数据。 */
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
export function markCorruptRow(scope: CorruptScope): void {
  ensureLoaded()
  const key = sanitizeScope(scope)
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

/** 汇总数据库健康检查信息。 */
export function getDataHealth(): { corruptRows: number; corruptSamples: Record<string, number> } {
  ensureLoaded()
  return {
    corruptRows: [...corruptRowCounts.values()].reduce((sum, value) => sum + value, 0),
    corruptSamples: Object.fromEntries(corruptRowCounts),
  }
}
