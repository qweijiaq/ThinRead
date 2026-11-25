/**
 * ISO 周标签，例如 `2026-W45`。按**本地日期**计算。
 *
 * 这个键同时由两侧生成：渲染层写周复盘（`src/lib/week.ts` → `App.tsx` / `useNoteActions.ts`），
 * 主进程做迁移与统计（`electron/db-reading.ts` 的 `isoWeekKey()`）。两侧只要有一处改了算法或
 * 时区语义（改成按 UTC 取年月日、修 53 周年的年份边界），同一个自然周就会写成
 * `2026-W45` 与 `2026-W44` 两个 key，周复盘被拆成两条记录、按周聚合的阅读统计凭空丢失。
 * 所以算法只保留这一份，main 与 renderer 共同引用。
 *
 * **契约**：入参是调用方的本地日期（`new Date()` 或 SQLite 里的本地时间文本）。先按**本地**
 * 年月日取值再放进 UTC 计算，因此结果只取决于「用户看到的是哪一天」，与运行机器的时区偏移
 * 无关。改动这一段之前请同时确认两侧调用点。
 *
 * 计算前必须先校验日期有效性：调用方的日期大量来自 SQLite 文本列与 EPUB / Readwise /
 * Kindle 导入元数据（`electron/db-reading.ts` 自己也在调用前做了 `Number.isNaN(date.getTime())`
 * 保护，说明脏日期确实会出现）。传进来的若是 `new Date('不是日期')`，`getFullYear()` 得到
 * `NaN` → `Date.UTC(...)` 是 Invalid Date → `getUTCDay() || 7` 把 `NaN` 兜成 7 → 静默返回
 * `'NaN-WNaN'`；这个值一旦写进 `weekly_reviews.week` 就是一个孤立分桶，用户那一周的复盘等于
 * 丢失。传 `null`/非 Date 值时，`date.getFullYear` 会直接抛无上下文的 `TypeError`。
 *
 * 所以这里显式抛出带上下文的错误，而不是把非法值继续传播到持久化层——要不要「回退到今天」
 * 是业务决定，留给调用方（主进程迁移路径就是这么做的），而不是格式化函数偷偷决定。
 */
export function isoWeekLabel(date: Date = new Date()): string {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new Error(`isoWeekLabel: 无法识别的日期 ${String(date)}`)
  }
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const day = target.getUTCDay() || 7
  target.setUTCDate(target.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}
