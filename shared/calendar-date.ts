/**
 * 本地日历日 `YYYY-MM-DD`。
 *
 * 主进程的 AI 用量统计（`electron/ai/usage.ts`）与渲染层的发布台账（`src/lib/publish-tracking.ts`）
 * 必须按同一套本地日期口径分桶，所以算法只保留这一份。
 */
export function calendarStamp(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}
