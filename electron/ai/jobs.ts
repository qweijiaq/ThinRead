import type { AiJobSnapshot } from '../../shared/types.js'
import { upsertBackgroundTask } from '../db.js'

export type JobSender = { isDestroyed(): boolean; send(channel: string, payload: unknown): void }

/** 单章/整章 AI 任务快照。切章、切视图后渲染层可以重新接上进行中的任务。 */
const aiJobs = new Map<string, AiJobSnapshot>()

function pruneAiJobs(): void {
  if (aiJobs.size <= 40) return
  const finished = [...aiJobs.values()]
    .filter((job) => job.status !== 'running')
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
  for (const job of finished.slice(0, aiJobs.size - 40)) aiJobs.delete(job.id)
}

/**
 * 落盘真实进度，而不是「done 状态就 1、否则 0」。
 * 成稿这类跑几十分钟的任务中途取消/崩溃后，续跑要能从第几章接着做；
 * 全部记成 0 会让重启后从头重新调用模型（既烧 token，也可能覆盖已经生成的内容）。
 */
function savedProgress(job: AiJobSnapshot): { done: number; total: number } {
  const total = Number.isFinite(job.total) && job.total > 0 ? Math.floor(job.total) : 1
  const done = Number.isFinite(job.done) ? Math.floor(job.done) : 0
  return { done: Math.max(0, Math.min(done, total)), total }
}

function persistAiJobState(job: AiJobSnapshot): void {
  if (!job.bookId) return
  const progress = savedProgress(job)
  const detail = job.detail ? { detail: job.detail } : {}
  if (job.kind === 'compose') {
    upsertBackgroundTask({
      id: job.id,
      kind: 'compose',
      bookId: job.bookId,
      targets: [{ id: job.bookId, title: job.title }],
      status: job.status,
      done: progress.done,
      total: progress.total,
      failures:
        job.status === 'error' && job.error
          ? [{ chapterId: '', title: job.title, message: job.error }]
          : [],
      meta: {
        ...detail,
        ...(job.composeOptions ? { composeOptions: job.composeOptions } : {}),
        ...(job.composeProgress ? { composeProgress: job.composeProgress } : {}),
      },
    })
    return
  }
  if (!job.chapterId) return
  upsertBackgroundTask({
    id: job.id,
    kind: job.kind,
    bookId: job.bookId,
    targets: [{ id: job.chapterId, title: job.title }],
    status: job.status,
    done: progress.done,
    total: progress.total,
    failures:
      job.status === 'error' && job.error
        ? [{ chapterId: job.chapterId, title: job.title, message: job.error }]
        : [],
    meta: {
      ...detail,
      ...(job.kind === 'format' && job.formatOptions ? { formatOptions: job.formatOptions } : {}),
    },
  })
}

/**
 * 任务快照的全局广播口。`aiJobs` 是主进程全局状态，只单播给发起任务的窗口时，
 * 另一个正在显示进度的窗口（多窗口场景，或取消按钮由别的窗口触发）永远收不到状态变化。
 * 由启动方注入（本模块不直接依赖 electron，便于测试）。
 */
let broadcastJob: ((job: AiJobSnapshot) => void) | null = null

export function setAiJobBroadcaster(broadcast: ((job: AiJobSnapshot) => void) | null): void {
  broadcastJob = broadcast
}

export function publishAiJob(sender: JobSender | null, job: AiJobSnapshot): void {
  const previous = aiJobs.get(job.id)
  aiJobs.set(job.id, job)
  // 只在开始或状态变化时写库；流式进度不频繁落盘。
  // 落盘失败不能传导给任务主流程（否则会被上层当成 AI 失败，或在后台 IIFE 里变成 unhandled rejection）。
  if (!previous || previous.status !== job.status) {
    try {
      persistAiJobState(job)
    } catch (error) {
      console.warn('[ai-job] 任务状态写入失败', error instanceof Error ? error.message : error)
    }
  }
  pruneAiJobs()
  try {
    if (sender && !sender.isDestroyed()) sender.send('ai:job:update', job)
  } catch {
    // 窗口已关闭时只保留内存快照。
  }
  try {
    broadcastJob?.(job)
  } catch (error) {
    // 广播失败同样不能影响任务主流程。
    console.warn('[ai-job] 广播任务状态失败', error instanceof Error ? error.message : error)
  }
}

export function patchAiJob(
  sender: JobSender | null,
  id: string,
  patch: Partial<Omit<AiJobSnapshot, 'id'>>,
): void {
  const current = aiJobs.get(id)
  if (!current) return
  // id 以快照为准：一旦被 patch 改写，map 的 key 与快照 id 就分叉——
  // `pruneAiJobs` 按 `job.id` 删除会删不到真实 key（条目永久泄漏），`getAiJob(job.id)` 也查不到。
  publishAiJob(sender, { ...current, ...patch, id: current.id, updatedAt: new Date().toISOString() })
}

export function getAiJob(id: string): AiJobSnapshot | undefined {
  return aiJobs.get(id)
}

export function listAiJobs(): AiJobSnapshot[] {
  return [...aiJobs.values()]
}

/** 返回 false 表示任务仍在运行，不能移除。 */
export function dismissAiJob(id: string): boolean {
  const job = aiJobs.get(id)
  if (job?.status === 'running') return false
  if (job) aiJobs.delete(id)
  return true
}
