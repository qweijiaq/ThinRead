import type { TokenUsage } from '../../shared/types.js'

/** 把模型响应里的 usage 累加到调用方传入的令牌计数上；非对象或缺失时静默跳过。 */
export function recordUsage(target: TokenUsage | undefined, usage: unknown): void {
  if (!target || !usage || typeof usage !== 'object') return
  const value = usage as { inputTokens?: unknown; outputTokens?: unknown; totalTokens?: unknown }
  target.inputTokens += Number(value.inputTokens) || 0
  target.outputTokens += Number(value.outputTokens) || 0
  target.totalTokens += Number(value.totalTokens) || 0
}
