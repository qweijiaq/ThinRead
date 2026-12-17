import { t } from './i18n.js'

/**
 * 「生成前给个量级」的 token 系数与费用估算的**唯一出处**。
 *
 * 原来这套系数写在 `GenerationPreflight.tsx` 里，`useBookPodcast` 为了整本播客预检又
 * 抄了一份（带注释说明「同源，改动需两边同步」）。现在预检弹窗、聊天/出题/分享文案的
 * 确认、成书页的 ¥ 预估都从这里取，避免同一本书在不同入口报出互相矛盾的金额。
 *
 * 数字本身仍是估算，宁可高估：中文正文按 1 字 ≈ 1.35 token（含标点与短词切分），
 * 每次请求另有约 1.8k token 的固定 prompt，单张图片按 900 token 计，输出取输入的 0.6 倍。
 */
export const TOKEN_PER_CHAR = 1.35
export const PROMPT_TOKEN_OVERHEAD = 1_800
export const IMAGE_TOKEN_COST = 900
export const OUTPUT_TOKEN_RATIO = 0.6

export interface TokenEstimate {
  inputTokens: number
  outputTokens: number
}

/** 单次请求的 token 量级估算（与 `GenerationPreflight` 原实现逐字一致）。 */
export function estimateTokens(chars: number, images = 0): TokenEstimate {
  const safeChars = Number.isFinite(chars) ? Math.max(0, chars) : 0
  const safeImages = Number.isFinite(images) ? Math.max(0, images) : 0
  return {
    inputTokens: Math.ceil(safeChars * TOKEN_PER_CHAR + PROMPT_TOKEN_OVERHEAD + safeImages * IMAGE_TOKEN_COST),
    outputTokens: Math.ceil(Math.max(1, safeChars) * OUTPUT_TOKEN_RATIO),
  }
}

export type CostEstimate =
  | { kind: 'unknown' }
  | { kind: 'free' }
  | { kind: 'partial' }
  | { kind: 'amount'; value: number }

export type PricingLike = { inputPerMTokens: number; outputPerMTokens: number }

/**
 * 费用估算必须区分四种情况，之前用 `input > 0 || output > 0` 把它们混成了一个：
 * ① 没配价格；② 两侧都是 0（本地推理，本来就不产生 token 费用）；③ 只填了一侧
 * （另一侧被当成 0，金额会明显低于实际）；④ 两侧都有。
 */
export function estimateCost(
  pricing: PricingLike | null | undefined,
  inputTokens: number,
  outputTokens: number,
): CostEstimate {
  if (!pricing) return { kind: 'unknown' }
  const input = pricing.inputPerMTokens
  const output = pricing.outputPerMTokens
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return { kind: 'unknown' }
  if (input === 0 && output === 0) return { kind: 'free' }
  if (input <= 0 || output <= 0) return { kind: 'partial' }
  const tokensIn = Number.isFinite(inputTokens) ? Math.max(0, inputTokens) : 0
  const tokensOut = Number.isFinite(outputTokens) ? Math.max(0, outputTokens) : 0
  const value = (tokensIn * input + tokensOut * output) / 1_000_000
  return Number.isFinite(value) ? { kind: 'amount', value } : { kind: 'unknown' }
}

/** 回执用：按真实 usage 估价（口径与 `GenerationPreflight` 的单价表一致）。 */
export function usageCost(
  usage: { inputTokens?: number; outputTokens?: number } | null | undefined,
  pricing: PricingLike | null | undefined,
): CostEstimate {
  if (!usage) return { kind: 'unknown' }
  return estimateCost(pricing, usage.inputTokens ?? 0, usage.outputTokens ?? 0)
}

/** `¥0.37`：金额本身，不带「约」。无法估价时返回 null，由调用方决定怎么说明。 */
export function costAmountText(cost: CostEstimate): string | null {
  if (cost.kind !== 'amount') return null
  return `¥${cost.value.toFixed(2)}`
}

/** 预检弹窗里的费用文案（含「约」/本地免费/缺价格三类说明）。 */
export function costLabel(cost: CostEstimate): string {
  switch (cost.kind) {
    case 'free':
      return t('本地模型，不产生 token 费用')
    case 'partial':
      return t('价格未填全，无法估算')
    case 'unknown':
      return t('未填写价格，无法估算')
    default:
      return cost.value < 0.01 ? '< ¥0.01' : `${t('约 ¥')}${cost.value.toFixed(2)}`
  }
}

export interface CostRange {
  low: number
  high: number
}

/**
 * 多次请求的量级区间：输入侧按「总字符 / 请求数 + 固定 prompt」估，
 * 输出侧的字数比例给 0.4–0.8 的带宽（成书合并的改写幅度因书而异）。
 * 无法估价（未填价格 / 本地模型 / 只填一侧）时返回 null，不猜金额。
 */
export function estimateRequestCostRange(input: {
  requests: number
  chars: number
  pricing?: PricingLike | null
}): CostRange | null {
  const requests = Math.max(1, Math.floor(Number(input.requests) || 1))
  const chars = Number.isFinite(input.chars) ? Math.max(0, input.chars) : 0
  const pricing = input.pricing
  if (!pricing) return null
  const inputPrice = pricing.inputPerMTokens
  const outputPrice = pricing.outputPerMTokens
  if (!Number.isFinite(inputPrice) || !Number.isFinite(outputPrice)) return null
  if (inputPrice <= 0 || outputPrice <= 0) return null
  const charsPerRequest = chars / requests
  const inputTokens = charsPerRequest * TOKEN_PER_CHAR + PROMPT_TOKEN_OVERHEAD
  /** 估算单次请求的输入与输出 token 成本。 */
  const perRequest = (outputRatio: number): number =>
    (inputTokens * inputPrice + charsPerRequest * outputRatio * outputPrice) / 1_000_000
  const low = perRequest(0.4) * requests
  const high = perRequest(0.8) * requests
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null
  return { low, high }
}

/** `约 ¥0.12–0.31`；两端都小到分以下时收敛成 `< ¥0.01`。 */
export function costRangeLabel(range: CostRange | null): string | null {
  if (!range) return null
  if (range.high < 0.01) return '< ¥0.01'
  return `${t('约 ¥')}${range.low.toFixed(2)}–${range.high.toFixed(2)}`
}

/** 用量汇总里本项目关心的子集（`AiUsageSummary` 结构兼容，测试里可以直接喂字面量）。 */
export interface UsageSummaryLike {
  steps: Array<{ step: string; calls: number; cost: number; tokens: number }>
  /** 命中不了价目的调用次数：这些调用的 cost 是「未知计价」，不是 ¥0。 */
  totalUnpricedCalls?: number
}

export interface StepUsage {
  calls: number
  tokens: number
  cost: number
}

/**
 * 按 step 前缀取用量。`lab-chat:<tool>` / `lab-quiz` 都是 trace 里的 step 名，
 * 一次会话可能跨多个 step（出题 + 批改），所以允许传前缀列表。
 */
export function collectStepUsage(summary: UsageSummaryLike | null, prefixes: string[]): StepUsage {
  const total: StepUsage = { calls: 0, tokens: 0, cost: 0 }
  if (!summary) return total
  for (const row of summary.steps) {
    if (!prefixes.some((prefix) => row.step === prefix || row.step.startsWith(`${prefix}:`))) continue
    total.calls += Number.isFinite(row.calls) ? row.calls : 0
    total.tokens += Number.isFinite(row.tokens) ? row.tokens : 0
    total.cost += Number.isFinite(row.cost) ? row.cost : 0
  }
  return total
}

/**
 * 两次用量快照的差 = 「这段时间里跑掉的调用」。
 *
 * `getAiUsage(days)` 只能给窗口汇总，没有按会话的账单；用它做前后差是本地优先应用里
 * 唯一可行的近似（同一时间窗内别的任务也会混进来，所以文案写「本次会话」而不是精确账单）。
 * 计数变小时（跨零点、trace 被轮转）按 0 处理，不给出负数。
 */
export function diffStepUsage(before: StepUsage, after: StepUsage): StepUsage {
  return {
    calls: Math.max(0, after.calls - before.calls),
    tokens: Math.max(0, after.tokens - before.tokens),
    cost: Math.max(0, after.cost - before.cost),
  }
}

/**
 * 花费回执：`本次花费 ¥0.42（3 次调用）`。
 * 没有可计费调用时返回 null（不显示「¥0.00」这种看着像免费账单的假数字）；
 * 有调用但金额未知时明说「未知计价」——那和「花了 0 元」是两回事。
 */
export function receiptText(usage: StepUsage, pricingConfigured = true): string | null {
  if (usage.calls <= 0) return null
  const calls = t('{n} 次调用').replace('{n}', String(usage.calls))
  if (!pricingConfigured || usage.cost <= 0) {
    return `${t('本次花费')} ${t('未知计价')}（${calls}）`
  }
  return `${t('本次花费')} ¥${usage.cost.toFixed(2)}（${calls}）`
}

