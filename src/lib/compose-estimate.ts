import type { BookComposeOptions, LabArtifact } from '../../shared/types.js'

export const COMPOSE_BATCH_CHARS = 12_000
/** 输出目标比例：`tight` = 精炼版（55%），`full` = 完整版（82%）。 */
const COMPOSE_OUTPUT_RATIO: Record<BookComposeOptions['length'], number> = { tight: 0.55, full: 0.82 }
/** 与主进程 `outputTarget()` 的下限对齐：极短的书也至少给到 1500 字。 */
const COMPOSE_MIN_OUTPUT_CHARS = 1_500
/** 历史版本下拉一次取多少条（与 `listContent` 调用处一致，提出来免得两处漂移）。 */
export const COMPOSE_HISTORY_LIMIT = 40

/**
 * 成稿降级信息（`electron/ai/book-compose.ts` 的 `ComposeQuality`）。
 *
 * `BookComposeResult` 定义在 `shared/types.ts`（本轮改动边界之外），字段没有随主进程一起加，
 * 所以这里按结构从 IPC 返回值 / 落库 JSON 里读，而不是依赖类型。`src/lib/book-compose.ts`
 * 的 `parseComposeArtifact` 会把未知字段丢掉，因此历史版本要直接读 artifact 原文。
 */
export interface ComposeDegradation {
  degraded: boolean
  reason: string
}

/** 解析JSON记录。 */
function parseJsonRecord(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    // 旧版本存的是纯 Markdown，不是 JSON：按「没有降级信息」处理。
    return null
  }
}

/** 读取成书降级。 */
export function readComposeDegradation(source: unknown): ComposeDegradation {
  const record = typeof source === 'string' ? parseJsonRecord(source) : source
  if (!record || typeof record !== 'object' || Array.isArray(record)) return { degraded: false, reason: '' }
  const row = record as { degraded?: unknown; degradedReason?: unknown }
  if (row.degraded !== true) return { degraded: false, reason: '' }
  const reason = typeof row.degradedReason === 'string' ? row.degradedReason.trim() : ''
  return { degraded: true, reason }
}

/**
 * 历史版本下拉的取数：只认成稿 scope（`book:<id>`）。
 * 模型对比稿写在 `compare:book:<id>`，既不能当当前稿覆盖编辑器，也不该混进版本列表。
 */
export function selectComposeHistory(items: LabArtifact[], scope: string): LabArtifact[] {
  return items.filter((artifact) => artifact.scope === scope)
}

/** 降级提示文案：主进程没给出原因时也要说清楚「这份成稿有内容没被整理过」。 */
export function composeDegradedNotice(degradation: ComposeDegradation): string {
  if (!degradation.degraded) return ''
  return degradation.reason || '部分章节内容是原样回退的，没有经过改写'
}

/**
 * 合并请求次数估算。
 *
 * 口径对齐主进程 `splitBatches()`：章节按顺序装进上限为 `COMPOSE_BATCH_CHARS` 的批次，
 * 装不下就另起一批；单章本身超限时主进程会切段，这里按长度同样切分。最后再加一次
 * 汇总精修的请求。只是估算，不参与真正的请求构造。
 */
export function estimateComposeRequests(chapterChars: number[]): number {
  let batches = 0
  let size = 0
  for (const chars of chapterChars) {
    let remaining = Math.max(0, chars)
    do {
      const part = Math.min(remaining, COMPOSE_BATCH_CHARS)
      if (batches === 0 || size + part > COMPOSE_BATCH_CHARS) {
        batches += 1
        size = 0
      }
      size += part
      remaining -= part
    } while (remaining > 0)
  }
  return Math.max(1, batches + 1)
}

/** 输出字数目标（与主进程 `outputTarget()` 同一算法：比例 + 1_500 字下限）。 */
export function composeOutputTarget(sourceChars: number, length: BookComposeOptions['length']): number {
  return Math.max(COMPOSE_MIN_OUTPUT_CHARS, Math.round(sourceChars * COMPOSE_OUTPUT_RATIO[length]))
}

