import fs from 'node:fs'
import path from 'node:path'

import { readTailText } from '../fs-tail.js'

import type { AiModelPrice, AiModelPricing, AiUsageRow, AiUsageSummary } from '../../shared/types.js'
import { normalizeModelPricingKey } from '../../shared/types.js'
import { calendarStamp } from '../../shared/calendar-date.js'

interface TraceLine {
  at?: string
  step?: string
  provider?: string
  model?: string
  totalTokens?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  aggregate?: boolean
  cached?: boolean
  cachedTokens?: number
  ok?: boolean
}

/**
 * token 计数来自 trace JSON（外部可控）：NaN/Infinity/负数一律归零，
 * 否则 `Infinity` 会经 `totalTokens += …` 冲进汇总并让费用估算失去意义。
 */
function countOf(value: unknown): number {
  const count = Number(value)
  if (!Number.isFinite(count) || count <= 0) return 0
  return Math.floor(count)
}

/** 价格字段同样只认有限数；非有限数按 0 处理，绝不把 NaN 扩散进汇总。 */
function finitePrice(value: unknown): number {
  const price = Number(value)
  return Number.isFinite(price) && price > 0 ? price : 0
}

/** 从追踪文件名中解析日期键。 */
function traceDateKey(name: string): string | null {
  const match = name.match(/^(\d{4})(\d{2})(\d{2})\.jsonl$/)
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null
}

/**
 * `entry.at` 可能是手工改过的日志、旧格式或写入异常的时间戳。
 * 解析失败要返回 null 而不是 `"NaN-NaN-NaN"`——后者不是 null，会让 `?? fileDay` 回退失效，
 * 还会因字符串比较把它判成「未来日期」而整行丢弃，token 与费用凭空消失。
 */
function entryDayKey(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const date = value instanceof Date ? value : new Date(value as string | number)
  if (Number.isNaN(date.getTime())) return null
  return calendarStamp(date)
}

/**
 * 单个 trace 文件的上限。异常膨胀（或被外部写坏）的日志不该把「读用量」变成内存峰值：
 * 超限只读尾部 `MAX_TRACE_FILE_BYTES`，残缺首行按行解析时自然被丢掉。
 */
const MAX_TRACE_FILE_BYTES = 8 * 1024 * 1024

/**
 * 按 (文件名, mtime, size) 缓存解析结果。预算护栏 `currentMonthCost()` 会在每次模型调用前
 * 走一遍汇总，没有缓存时每 10 秒就要把整月 jsonl 全部重读重解析一遍；有了缓存，
 * 只有真正被追加过的文件才会重新解析。条目上限只是防长跑进程无界增长。
 */
const MAX_PARSE_CACHE_FILES = 400
const parseCache = new Map<string, TraceLine[]>()

/** 解析跟踪行。 */
function parseTraceLines(file: string, name: string): TraceLine[] | null {
  let stat: fs.Stats
  try {
    stat = fs.statSync(file)
  } catch {
    return null
  }
  if (!stat.isFile()) return null
  const cacheKey = `${name}|${stat.mtimeMs}|${stat.size}`
  const cached = parseCache.get(cacheKey)
  if (cached) return cached
  let text = ''
  try {
    text =
      stat.size > MAX_TRACE_FILE_BYTES
        ? readTailText(file, MAX_TRACE_FILE_BYTES)
        : fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const lines: TraceLine[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      lines.push(JSON.parse(line) as TraceLine)
    } catch {
      // 半行写入（进程被杀）或手工编辑坏的行：跳过，不因为一行坏数据丢掉整个文件。
    }
  }
  if (parseCache.size >= MAX_PARSE_CACHE_FILES) parseCache.clear()
  parseCache.set(cacheKey, lines)
  return lines
}

/** 返回空的 AI 用量统计行。 */
function emptyRow(): AiUsageRow {
  return {
    calls: 0,
    failed: 0,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cost: 0,
    cacheHits: 0,
    cacheTokens: 0,
    cacheSavings: 0,
  }
}

/**
 * `model` 来自 trace JSON，属于外部可控字符串：`__proto__`/`toString` 这类键会命中原型链上的真值，
 * 被当成价格表返回后 `inputPerMTokens` 是 undefined，费用会变成 NaN 并污染汇总与排序。
 * 所以只接受价格表自有、且字段确实是数字的条目。
 */
function validPrice(price: unknown): AiModelPrice | null {
  if (!price || typeof price !== 'object') return null
  const row = price as Partial<AiModelPrice>
  if (typeof row.inputPerMTokens !== 'number' || typeof row.outputPerMTokens !== 'number') return null
  if (!Number.isFinite(row.inputPerMTokens) || !Number.isFinite(row.outputPerMTokens)) return null
  return { inputPerMTokens: row.inputPerMTokens, outputPerMTokens: row.outputPerMTokens }
}

/** 查找指定模型的价格配置。 */
export function priceOf(pricing: AiModelPricing, model: string, provider?: string): AiModelPrice | null {
  // OpenCode Go 是订阅制，不按 token 计费；只统计 token，不估算金额。
  if (provider === 'opencode-go' || provider === 'opendesign') return null
  if (Object.hasOwn(pricing, model)) {
    const direct = validPrice(pricing[model])
    if (direct) return direct
  }
  // 键名归一（点号/连字符别名 + 大小写）：历史 trace 与服务商 id 的差异不该让费用静默按 0。
  const wanted = normalizeModelPricingKey(model)
  const key = Object.keys(pricing).find((item) => normalizeModelPricingKey(item) === wanted)
  return key ? validPrice(pricing[key]) : null
}

/**
 * 费用是否「可估算」的三态：有价目、订阅制（不按 token 计）、未知计价。
 * 未知计价的调用不能显示成 ¥0——那是「没配价格」，不是「花了 0 元」。
 */
export type PriceLookupKind = 'priced' | 'subscription' | 'unknown'

/** 按服务商与模型查找价格条目。 */
export function lookupPrice(pricing: AiModelPricing, model: string, provider?: string): { kind: PriceLookupKind; price: AiModelPrice | null } {
  if (provider === 'opencode-go' || provider === 'opendesign') return { kind: 'subscription', price: null }
  const price = priceOf(pricing, model, provider)
  return price ? { kind: 'priced', price } : { kind: 'unknown', price: null }
}

// 提示词缓存的计价比例（相对输入价）：Anthropic 的 cache read 约 0.1x、cache write 约 1.25x。
// 缓存读取如果不打折，会按输入全价重复计费；月度预算护栏直接吃这个总额，会误伤用户。
const CACHE_READ_PRICE_RATIO = 0.1
const CACHE_WRITE_PRICE_RATIO = 1.25

/**
 * 价格按人民币 / 百万 token 填写；没有价格时返回 0，不猜测。
 * `cache.read` / `cache.write` 是 `inputTokens` 的子集，单独计价后从全价输入里剔除。
 */
export function estimateTokenCost(
  inputTokens: number,
  outputTokens: number,
  price: AiModelPrice | null,
  cache: { read?: number | undefined; write?: number | undefined } = {},
): number {
  if (!price) return 0
  const input = countOf(inputTokens)
  const output = countOf(outputTokens)
  const inputPrice = finitePrice(price.inputPerMTokens)
  const outputPrice = finitePrice(price.outputPerMTokens)
  const read = Math.min(input, countOf(cache.read))
  const write = Math.min(input - read, countOf(cache.write))
  const plainInput = Math.max(0, input - read - write)
  const cost =
    (plainInput / 1_000_000) * inputPrice +
    (read / 1_000_000) * inputPrice * CACHE_READ_PRICE_RATIO +
    (write / 1_000_000) * inputPrice * CACHE_WRITE_PRICE_RATIO +
    (output / 1_000_000) * outputPrice
  return Number.isFinite(cost) ? cost : 0
}

/**
 * 读取 ai-traces/*.jsonl 做本地用量汇总。只统计步骤、模型、token 和失败次数，
 * 不读取 prompt 或正文；文件不存在时返回空汇总。
 *
 * 汇总行（aggregate）不重复计入 token；缓存命中单独统计，不产生调用费用。
 */
export function readAiUsage(dataDir: string, days = 30, pricing: AiModelPricing = {}): AiUsageSummary {
  const span = Math.min(Math.max(Math.floor(Number(days) || 30), 1), 365)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const start = new Date(today)
  start.setDate(start.getDate() - span + 1)
  const startKey = calendarStamp(start)
  const todayKey = calendarStamp(today)
  const daysMap = new Map<string, AiUsageRow>()
  const models = new Map<string, AiUsageRow>()
  const steps = new Map<string, AiUsageRow>()
  /** 模型 → 是否所有可计费调用都命中不了价目（订阅制不算未知）。 */
  const modelPricing = new Map<string, { priced: boolean; unknown: boolean }>()
  const lookupCache = new Map<string, { kind: PriceLookupKind; price: AiModelPrice | null }>()
  /** 同一模型在日志里成百上千次出现时复用价格查找，避免反复线性扫描价目表键做归一化比较。 */
  const lookupFor = (model: string, provider?: string): { kind: PriceLookupKind; price: AiModelPrice | null } => {
    const key = `${provider ?? ''}\u0000${model}`
    let hit = lookupCache.get(key)
    if (!hit) {
      hit = lookupPrice(pricing, model, provider)
      lookupCache.set(key, hit)
    }
    return hit
  }
  /** 取或建汇总行：命中时直接改引用，不再多写一次 Map.set。 */
  const rowFor = <K,>(map: Map<K, AiUsageRow>, key: K): AiUsageRow => {
    let row = map.get(key)
    if (!row) {
      row = emptyRow()
      map.set(key, row)
    }
    return row
  }
  let totalCalls = 0
  let totalFailed = 0
  let totalTokens = 0
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalCost = 0
  let totalUnpricedCalls = 0
  let totalCacheHits = 0
  let totalCacheTokens = 0
  let totalCacheSavings = 0

  const dir = path.join(dataDir, 'ai-traces')
  let names: string[] = []
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl'))
  } catch {
    names = []
  }

  for (const name of names) {
    const fileDay = traceDateKey(name)
    if (fileDay && fileDay < startKey) continue
    const entries = parseTraceLines(path.join(dir, name), name)
    if (!entries) continue
    for (const entry of entries) {
      const day = entryDayKey(entry.at) ?? fileDay
      if (!day || day < startKey || day > todayKey) continue
      const model = entry.model?.trim() || '未知模型'
      const step = entry.step?.trim() || 'unknown'

      // 本地缓存命中：不产生调用，只记录省下的 token 和估算金额。
      if (entry.cached) {
        const cachedTokens = countOf(entry.cachedTokens)
        const price = lookupFor(model, entry.provider).price
        const savings = price ? (cachedTokens / 1_000_000) * price.inputPerMTokens : 0
        const dayRow = rowFor(daysMap, day)
        dayRow.cacheHits += 1
        dayRow.cacheTokens += cachedTokens
        dayRow.cacheSavings += savings
        const modelRow = rowFor(models, model)
        modelRow.cacheHits += 1
        modelRow.cacheTokens += cachedTokens
        modelRow.cacheSavings += savings
        const stepRow = rowFor(steps, step)
        stepRow.cacheHits += 1
        stepRow.cacheTokens += cachedTokens
        stepRow.cacheSavings += savings
        totalCacheHits += 1
        totalCacheTokens += cachedTokens
        totalCacheSavings += savings
        continue
      }

      // 汇总行只包含子步骤已经计过的 token（和调用次数），跳过以免双计；
      // 但顶层任务失败时只会写 aggregate 行（trace.ts 的 traceAsync），
      // 失败发生在模型调用之前（预算超限、参数校验、IO 异常）时没有任何非汇总行，
      // 所以这里的失败数必须算进去，否则用量页的失败数与失败率会明显偏低。
      if (entry.aggregate) {
        if (entry.ok === false) {
          rowFor(daysMap, day).failed += 1
          rowFor(models, model).failed += 1
          rowFor(steps, step).failed += 1
          totalFailed += 1
        }
        continue
      }

      const inputTokens = countOf(entry.inputTokens)
      const outputTokens = countOf(entry.outputTokens)
      const cacheReadTokens = countOf(entry.cacheReadTokens)
      const cacheWriteTokens = countOf(entry.cacheWriteTokens)
      const tokens = Math.max(0, countOf(entry.totalTokens) || inputTokens + outputTokens)
      const lookup = lookupFor(model, entry.provider)
      const price = lookup.price
      // 「未知计价」与订阅制分开统计：前者要提示用户补价目，后者本来就不按 token 计。
      const state = modelPricing.get(model) ?? { priced: false, unknown: false }
      if (lookup.kind === 'unknown') {
        state.unknown = true
        totalUnpricedCalls += 1
      } else {
        state.priced = true
      }
      modelPricing.set(model, state)
      // 提示词缓存是 inputTokens 的子集，按折扣价单独计价，不再重复收输入全价。
      const cost = estimateTokenCost(inputTokens, outputTokens, price, {
        read: cacheReadTokens,
        write: cacheWriteTokens,
      })
      const failed = entry.ok === false ? 1 : 0
      const dayRow = rowFor(daysMap, day)
      dayRow.calls += 1
      dayRow.failed += failed
      dayRow.tokens += tokens
      dayRow.inputTokens += inputTokens
      dayRow.outputTokens += outputTokens
      dayRow.cost += cost
      const modelRow = rowFor(models, model)
      modelRow.calls += 1
      modelRow.failed += failed
      modelRow.tokens += tokens
      modelRow.inputTokens += inputTokens
      modelRow.outputTokens += outputTokens
      modelRow.cost += cost
      const stepRow = rowFor(steps, step)
      stepRow.calls += 1
      stepRow.failed += failed
      stepRow.tokens += tokens
      stepRow.inputTokens += inputTokens
      stepRow.outputTokens += outputTokens
      stepRow.cost += cost
      totalCalls += 1
      totalFailed += failed
      totalTokens += tokens
      totalInputTokens += inputTokens
      totalOutputTokens += outputTokens
      totalCost += cost
    }
  }

  const daysOut: AiUsageSummary['days'] = []
  for (let offset = 0; offset < span; offset++) {
    const date = new Date(start)
    date.setDate(start.getDate() + offset)
    const key = calendarStamp(date)
    daysOut.push({ date: key, ...(daysMap.get(key) ?? emptyRow()) })
  }

  return {
    days: daysOut,
    models: [...models.entries()]
      .map(([model, row]) => ({
        model,
        ...row,
        unpriced: Boolean((modelPricing.get(model)?.unknown ?? false) && !(modelPricing.get(model)?.priced ?? false)),
      }))
      .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens || b.calls - a.calls)
      .slice(0, 12),
    steps: [...steps.entries()]
      .map(([step, row]) => ({ step, ...row }))
      .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens || b.calls - a.calls)
      .slice(0, 12),
    totalCalls,
    totalFailed,
    totalTokens,
    totalInputTokens,
    totalOutputTokens,
    totalCost,
    totalUnpricedCalls,
    totalCacheHits,
    totalCacheTokens,
    totalCacheSavings,
  }
}
