/**
 * ISO 周标签，例如 2026-W45。按本地日期计算。
 *
 * 计算前必须先校验日期有效性：调用方的日期大量来自 SQLite 文本列与
 * EPUB / Readwise / Kindle 导入元数据（`electron/db-reading.ts` 已显式做过
 * `Number.isNaN(date.getTime())` 保护，说明脏日期确实会出现）。传进来的若是
 * `new Date('不是日期')`，`getFullYear()` 得到 `NaN` → `Date.UTC(...)` 是 Invalid Date
 * → `getUTCDay() || 7` 把 `NaN` 兜成 7 → 静默返回 `'NaN-WNaN'`；这个值一旦写进
 * `weekly_reviews.week` 就是一个孤立分桶，用户那一周的复盘等于丢失。传 `null`/`undefined`
 * 之外的非法值时，`date.getFullYear` 甚至会直接抛 `TypeError`，错误信息完全看不出上下文。
 *
 * 所以这里显式抛出带上下文的错误，而不是把非法值继续传播到持久化层——要不要「回退到今天」
 * 是业务决定，留给调用方而不是格式化函数偷偷决定。两个既有调用点（`App.tsx:939`、
 * `useNoteActions.ts:141`）都不传参数、走默认的「现在」，行为不变。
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
