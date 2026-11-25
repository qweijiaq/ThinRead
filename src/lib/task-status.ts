export type RestorableTaskStatus = 'running' | 'paused' | 'done' | 'error' | 'cancelled'

/**
 * AI 任务错误在界面上保留多久（切章 / 重新接上任务时回填错误的时间窗）。
 * 提取成常量而不是散落在各 hook 里的 `10 * 60 * 1000`：这是产品口径，不是实现细节。
 */
export const AI_JOB_ERROR_TTL_MS = 10 * 60 * 1000

/**
 * 任务的 `updatedAt` 是否落在错误保留窗口内。
 * `updatedAt` 由主进程/DB 提供，缺失或不是合法 ISO 串时 `Date.parse` 返回 `NaN`，
 * 而 `NaN < ttl` 恒为 false——那会把一条真实错误静默吞掉，用户永远看不到失败原因。
 * 所以解析失败时按「仍然展示」处理（宁可多显示一条旧错误，也不要假装成功）。
 */
export function isFreshJobError(updatedAt: string, ttlMs = AI_JOB_ERROR_TTL_MS): boolean {
  const time = Date.parse(updatedAt)
  if (Number.isNaN(time)) return true
  return Date.now() - time < ttlMs
}

/**
 * 应用启动时只恢复仍需关注的任务。
 * 完成/取消的任务在本次会话里可以保留，但重启后不应继续占着任务中心。
 */
export function shouldRestoreTask(status: RestorableTaskStatus): boolean {
  return status === 'running' || status === 'paused' || status === 'error'
}
