import { bridge } from '../lib/bridge.js'
import { reportRendererError } from './report-error.js'
const STORAGE_KEY = 'reading-notes-reading-stats'
/** 缓存损坏时先把原始字符串备份到这里，等数据库快照修好缓存后再靠它人工排查。 */
const BACKUP_KEY = `${STORAGE_KEY}-bak`
const RECENT_DAYS = 14

interface StoredStats {
  total: number
  days: Record<string, number>
  books: Record<string, number>
}

interface LoadResult {
  stats: StoredStats
  /** 缓存存在但解析/结构非法：此时不能把它当成「空数据」覆盖写。 */
  corrupted: boolean
  raw: string | null
}

/** 返回空的阅读统计数据。 */
function emptyStats(): StoredStats {
  return { total: 0, days: {}, books: {} }
}

/** 统计里所有日期键都必须是 `YYYY-MM-DD`（本文件自己写、主进程也按这个形态存）。 */
const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/** `YYYY-MM` 月键。日期键、月度/年度统计的键拼写只有这一处，避免三处各写一遍 padStart 漂移。 */
function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

/** 生成阅读统计的日期键。 */
function dateKey(date: Date): string {
  return `${monthKey(date.getFullYear(), date.getMonth() + 1)}-${String(date.getDate()).padStart(2, '0')}`
}

/** 选择天。 */
function pickDays(value: unknown): Record<string, number> {
  const days: Record<string, number> = {}
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, seconds] of Object.entries(value)) {
      // 非日期键（旧版本/手工改过的缓存）既进不了热力图也进不了月/年统计，
      // 留着只会让 `longestStreak` 多算一天，所以读取时就丢掉。
      if (!DAY_KEY_PATTERN.test(key)) continue
      if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) days[key] = seconds
    }
  }
  return days
}

/** 选择书籍。 */
function pickBooks(value: unknown): Record<string, number> {
  const books: Record<string, number> = {}
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, seconds] of Object.entries(value)) {
      if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) books[key] = seconds
    }
  }
  return books
}

/**
 * 解析结果缓存，按**原始字符串**命中失效。
 *
 * `load()` 每次都是一份完整 `JSON.parse` + 逐字段校验，而 `StatsView` 一次渲染就要调
 * `getReadingSummary` / `getReadingHeatmap` / `getReadingMonth` / `getReadingYear`×2，
 * 也就是同一份缓存被解析 5 遍，years/days 越多越慢，而且发生在渲染路径上。
 * 所以按 `localStorage.getItem` 取到的字符串做键：内容一变（本进程写、别的标签页写）就失效，
 * 比的是字符串而不是 `JSON.parse` 的结果，代价小一个量级；写路径（`save`）成功后同步刷新。
 */
let cachedRaw: string | null = null
let cachedStats: StoredStats | null = null

/**
 * 读取本地缓存，并区分「没有数据」和「数据坏了」。
 * 坏数据仍然按空统计展示（只读展示不受影响），但写路径必须看 `corrupted` 决定是否跳过覆盖。
 */
function readStored(): LoadResult {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(STORAGE_KEY)
  } catch {
    return { stats: emptyStats(), corrupted: false, raw: null }
  }
  if (cachedStats !== null && raw === cachedRaw) return { stats: cachedStats, corrupted: false, raw }
  if (raw === null || !raw.trim()) return { stats: emptyStats(), corrupted: false, raw }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { stats: emptyStats(), corrupted: true, raw }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { stats: emptyStats(), corrupted: true, raw }
  }
  const record = parsed as Record<string, unknown>
  const corrupted =
    (record.total !== undefined && typeof record.total !== 'number') ||
    (record.days !== undefined && (!record.days || typeof record.days !== 'object' || Array.isArray(record.days))) ||
    (record.books !== undefined && (!record.books || typeof record.books !== 'object' || Array.isArray(record.books)))
  const stats: StoredStats = {
    total: typeof record.total === 'number' && record.total > 0 ? record.total : 0,
    days: pickDays(record.days),
    books: pickBooks(record.books),
  }
  // 坏数据不进缓存：它只用于展示 + 备份，写路径必须每次都看到 `corrupted`。
  if (!corrupted) {
    cachedRaw = raw
    cachedStats = stats
  }
  return { stats, corrupted, raw }
}

/** 加载相关数据。 */
function load(): StoredStats {
  return readStored().stats
}

/** 覆盖写本地缓存前，如果发现原内容是坏的，先留一份备份，避免修好之前就把它彻底冲掉。 */
function backupCorrupted(result: LoadResult): void {
  if (!result.corrupted || result.raw === null) return
  try {
    localStorage.setItem(BACKUP_KEY, result.raw)
  } catch {
    // 备份失败不阻塞主流程；数据库快照仍然是权威数据源。
  }
}

/** 保存当前数据。 */
function save(stats: StoredStats): void {
  try {
    const raw = JSON.stringify(stats)
    localStorage.setItem(STORAGE_KEY, raw)
    // 写成功后同步缓存键：下一次 `readStored()` 直接命中，不必把自己刚写的 JSON 再解析回来。
    cachedRaw = raw
    cachedStats = stats
  } catch {
    // 本地统计只是辅助信息，写入失败不影响阅读。但必须作废缓存：`addReadingSeconds` 是就地
    // 累加缓存的，写失败时内存里已经带着「没落盘的那一笔」，不清掉会把它当成已保存的值继续读。
    cachedRaw = null
    cachedStats = null
  }
}

/** 合并统计。 */
function mergeStats(left: StoredStats, right: Partial<StoredStats>): StoredStats {
  const days: Record<string, number> = { ...left.days }
  for (const [key, value] of Object.entries(right.days ?? {})) {
    const seconds = Math.floor(Number(value))
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !Number.isFinite(seconds) || seconds <= 0) continue
    days[key] = Math.max(days[key] ?? 0, seconds)
  }
  const books: Record<string, number> = { ...left.books }
  for (const [key, value] of Object.entries(right.books ?? {})) {
    const seconds = Math.floor(Number(value))
    if (!key || !Number.isFinite(seconds) || seconds <= 0) continue
    books[key] = Math.max(books[key] ?? 0, seconds)
  }
  const summed = Object.values(days).reduce((sum, value) => sum + value, 0)
  return {
    total: Math.max(left.total, Math.floor(Number(right.total) || 0), summed),
    days,
    books,
  }
}

/** 应用启动时同步统计：数据库为空时用本机缓存做首次迁移；否则以数据库为准，保证备份恢复可回滚。 */
export async function hydrateReadingStats(): Promise<void> {
  if (typeof window === 'undefined') return
  try {
    // `bridge` 是 Proxy（src/lib/bridge.ts）：属性读取本身就会在 `window.api` 未注入时
    // 抛 `渲染层桥接不可用: bridge.getReadingStats`。守卫放在 try 外，`App.tsx:548` 的
    // 并发调用就会拿到一个 rejected promise（注释说的「失败不阻塞启动」落空）。
    const getStats = bridge?.getReadingStats
    if (typeof getStats !== 'function') return
    // 同上，先取引用；旧 preload 缺这个 channel 时退化成「只写本地合并结果」而不是整体失败。
    const mergeRemote = bridge?.mergeReadingStats
    const stored = readStored()
    // 缓存坏了就先留档，再让数据库快照把它冲掉；否则这段原始内容会彻底消失。
    backupCorrupted(stored)
    const remote = await getStats()
    const hasRemote =
      remote.total > 0 || Object.keys(remote.days).length > 0 || Object.keys(remote.books).length > 0
    if (!hasRemote) {
      // 数据库也没有数据：坏缓存里仍可用的部分（mergeStats 会逐条校验）作为迁移源，
      // 原始串已在上面备份，所以这次覆盖不会丢内容。
      //
      // 合并基准必须重新读一次缓存：`stored` 是 `await getStats()` **之前**的快照，而 IPC 往返
      // 期间 Reader 的 15s 计时完全可能已经 `addReadingSeconds()` 写入新增量；用旧快照
      // `save()` 会把这段时长从缓存里抹掉（对应的 recordReading 若也失败就是永久丢失）。
      const merged = mergeStats(load(), remote)
      // 主进程返回的是权威合并结果，以前被直接丢弃、只写了本地算出来的那份：缓存与数据库
      // 归一化后的口径（四舍五入、按天取大、非法条目剔除）可能不一致，下次启动又会「跳变」。
      const authoritative = typeof mergeRemote === 'function' ? await mergeRemote(merged) : merged
      save(authoritative)
      return
    }
    save({
      total: Math.max(0, Math.floor(Number(remote.total) || 0)),
      days: { ...remote.days },
      books: { ...remote.books },
    })
  } catch {
    // 统计同步失败不阻塞启动；下一次阅读会继续写入本地缓存。
  }
}

/** 同一个会话里只报第一次写入失败：窗口销毁 / preload 失败会让每次 tick 都失败，逐条上报会把日志刷爆。 */
let recordFailureReported = false

/**
 * 把一段阅读时长交给主进程。
 * `bridge` 是 Proxy：属性读取本身就可能抛（`window.api` 未注入、窗口已销毁），而调用方
 * `Reader.tsx` 在 15 秒计时器回调里调用本函数，异常冒出去会让阅读主流程报错——与
 * 「统计失败不影响阅读」的设计目标冲突，所以整段兜住。
 * 失败也不再彻底静默：数据库是启动时的权威数据源，静默丢掉的一笔会在下次启动被覆盖掉。
 */
function pushReading(key: string, seconds: number, bookId: string | null): void {
  try {
    const record = bridge?.recordReading
    if (typeof record !== 'function') return
    void record(key, seconds, bookId).catch((error: unknown) => {
      if (recordFailureReported) return
      recordFailureReported = true
      reportRendererError('reading-stats.record', error)
    })
  } catch (error) {
    if (recordFailureReported) return
    recordFailureReported = true
    reportRendererError('reading-stats.record', error)
  }
}

/** 累加阅读秒数；日期按本地时区归档。数据会同时写 localStorage 缓存和主进程数据库。 */
export function addReadingSeconds(seconds: number, bookId?: string | null): void {
  if (!Number.isFinite(seconds) || seconds <= 0) return
  const stored = readStored()
  const date = new Date()
  const key = dateKey(date)
  if (stored.corrupted) {
    // 缓存内容已损坏：只把这一笔交给数据库（权威数据源），不覆盖写本地缓存。
    // 否则「只有这一条增量」的对象会把历史 total/days/books 整体冲掉且无法恢复。
    backupCorrupted(stored)
    if (typeof window !== 'undefined') pushReading(key, seconds, bookId ?? null)
    return
  }
  const stats = stored.stats
  stats.total += seconds
  stats.days[key] = (stats.days[key] ?? 0) + seconds
  if (bookId) stats.books[bookId] = (stats.books[bookId] ?? 0) + seconds
  save(stats)
  if (typeof window !== 'undefined') pushReading(key, seconds, bookId ?? null)
}

/** 将日期键平移指定天数。 */
function shiftKey(key: string, delta: number): string {
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0
  const match = DAY_KEY_PATTERN.exec(key.trim())
  const base = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null
  // 回读校验：`2026-02-30` 会被 `Date` 自动进位成 3 月 2 日，按非法键处理。
  const valid =
    base !== null && base.getMonth() === Number(match![2]) - 1 && base.getDate() === Number(match![3])
  // 非法键回退到「今天 + step」。**不能**原样返回 key：`computeStreaks` 的
  // `while ((days[cursor] ?? 0) > 0)` 会在 shiftKey 变成恒等函数时原地打转。
  // 原实现用 `year!` 掩盖了 NaN，`new Date(NaN, 0, 1)` 是 Invalid Date，
  // dateKey 于是返回 'NaN-NaN-NaN'，连续天数被静默算错且毫无痕迹。
  const date = valid ? base : new Date()
  date.setDate(date.getDate() + step)
  return dateKey(date)
}

/** 计算连续天数。 */
function computeStreaks(days: Record<string, number>): { current: number; longest: number } {
  const today = dateKey(new Date())
  let cursor = (days[today] ?? 0) > 0 ? today : shiftKey(today, -1)
  let current = 0
  while ((days[cursor] ?? 0) > 0) {
    current++
    cursor = shiftKey(cursor, -1)
  }

  let longest = 0
  let run = 0
  let previous = ''
  for (const key of Object.keys(days).sort()) {
    if ((days[key] ?? 0) <= 0) continue
    run = previous && shiftKey(previous, 1) === key ? run + 1 : 1
    longest = Math.max(longest, run)
    previous = key
  }
  return { current, longest }
}

export interface ReadingDay {
  date: string
  seconds: number
}

export interface ReadingBook {
  bookId: string
  seconds: number
}

export interface ReadingSummary {
  todaySeconds: number
  weekSeconds: number
  monthSeconds: number
  totalSeconds: number
  currentStreak: number
  longestStreak: number
  days: ReadingDay[]
  books: ReadingBook[]
}

/** 今日、最近 7 天、本月、累计，以及最近 14 天和按书的明细。 */
export function getReadingSummary(): ReadingSummary {
  const stats = load()
  const today = new Date()
  const todayKey = dateKey(today)
  const monthPrefix = monthKey(today.getFullYear(), today.getMonth() + 1)
  let week = 0
  const days: ReadingDay[] = []
  for (let offset = RECENT_DAYS - 1; offset >= 0; offset--) {
    const date = new Date(today)
    date.setDate(date.getDate() - offset)
    const key = dateKey(date)
    const seconds = stats.days[key] ?? 0
    days.push({ date: key, seconds })
    if (offset < 7) week += seconds
  }
  const month = Object.entries(stats.days).reduce(
    (sum, [key, seconds]) => (key.startsWith(monthPrefix) ? sum + seconds : sum),
    0,
  )
  const streaks = computeStreaks(stats.days)
  const books = Object.entries(stats.books)
    .map(([bookId, seconds]) => ({ bookId, seconds }))
    .sort((a, b) => b.seconds - a.seconds)
  return {
    todaySeconds: stats.days[todayKey] ?? 0,
    weekSeconds: week,
    monthSeconds: month,
    totalSeconds: stats.total,
    currentStreak: streaks.current,
    longestStreak: streaks.longest,
    days,
    books,
  }
}

/** 最近 N 天的每日阅读量，补齐没有阅读的日子，用于热力图。 */
export function getReadingHeatmap(days = 365): ReadingDay[] {
  const stats = load()
  const today = new Date()
  const result: ReadingDay[] = []
  for (let offset = days - 1; offset >= 0; offset--) {
    const date = new Date(today)
    date.setDate(date.getDate() - offset)
    const key = dateKey(date)
    result.push({ date: key, seconds: stats.days[key] ?? 0 })
  }
  return result
}

export interface ReadingMonth {
  label: string
  seconds: number
  days: ReadingDay[]
}

/** 某个月的每日阅读量；offset=0 表示本月，-1 表示上个月。 */
export function getReadingMonth(offset = 0): ReadingMonth {
  const stats = load()
  const base = new Date()
  base.setDate(1)
  base.setMonth(base.getMonth() + offset)
  const year = base.getFullYear()
  const month = base.getMonth()
  const count = new Date(year, month + 1, 0).getDate()
  const label = monthKey(year, month + 1)
  const days: ReadingDay[] = []
  let seconds = 0
  for (let day = 1; day <= count; day++) {
    const key = `${label}-${String(day).padStart(2, '0')}`
    const value = stats.days[key] ?? 0
    seconds += value
    days.push({ date: key, seconds: value })
  }
  return { label, seconds, days }
}

export interface ReadingYear {
  year: number
  seconds: number
  activeDays: number
  bestMonth: { month: string; seconds: number } | null
  months: Array<{ month: string; seconds: number }>
}

/** 某一年的每月阅读量；offset=0 表示今年，-1 表示去年。 */
export function getReadingYear(offset = 0): ReadingYear {
  const stats = load()
  const year = new Date().getFullYear() + offset
  // 单次遍历同时完成「按月归桶」和 `activeDays`：原来是 12 次 `Object.entries(stats.days)`
  // （每次都重建一份 N 条的临时数组，O(12×N)），之后又为 activeDays 第三次遍历同一份数据。
  const buckets = new Array<number>(12).fill(0)
  let activeDays = 0
  const prefix = `${year}-`
  for (const [key, seconds] of Object.entries(stats.days)) {
    if (!key.startsWith(prefix)) continue
    const month = Number(key.slice(prefix.length, prefix.length + 2))
    // 键形态由 `pickDays` 的 `DAY_KEY_PATTERN` 保证；月份越界时按「哪个月都不是」丢掉，
    // 与原实现的逐月前缀匹配保持一致（`2026-13` 永远不会命中原有的任何一个月）。
    if (month >= 1 && month <= 12) buckets[month - 1]! += seconds
    if (seconds > 0) activeDays++
  }
  const months = buckets.map((seconds, index) => ({ month: monthKey(year, index + 1), seconds }))
  const bestMonth =
    months.reduce<{ month: string; seconds: number } | null>(
      (best, item) => (item.seconds > 0 && (!best || item.seconds > best.seconds) ? item : best),
      null,
    )
  return {
    year,
    seconds: months.reduce((sum, month) => sum + month.seconds, 0),
    activeDays,
    bestMonth,
    months,
  }
}

/** 把秒数变成分钟；不足一分钟按 0 处理。 */
export function readingMinutes(seconds: number): number {
  return Math.floor(seconds / 60)
}

/** 把某个月的每日阅读量导出成 CSV。 */
export function readingCsv(month: ReadingMonth): string {
  return ['date,seconds', ...month.days.map((day) => `${day.date},${day.seconds}`)].join('\n')
}

export const STREAK_MILESTONES = [7, 30, 100] as const

/** 下一个连续阅读里程碑；已经达到 100 天时返回 null。 */
export function nextStreakMilestone(current: number): { next: number; remaining: number } | null {
  const next = STREAK_MILESTONES.find((value) => current < value)
  return next ? { next, remaining: next - current } : null
}

/** 已解锁的连续阅读里程碑。 */
export function unlockedMilestones(longest: number): number[] {
  return STREAK_MILESTONES.filter((value) => longest >= value)
}
