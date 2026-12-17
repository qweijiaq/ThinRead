import { createHash } from 'node:crypto'

import type { XhsCoverageAudit } from '../../shared/types.js'
import type { XhsCoverageAuditExtras } from '../../shared/schemas.js'
import { XHS_AUDIT_LIMITS } from '../../shared/types.js'

import { extractJson } from './json-parse.js'
import { createLanguageModel, isMissingApiKey, type ModelConfig } from './provider.js'
import { tracedGenerateText } from './trace.js'

export interface XhsCoverageChapter {
  id: string
  title: string
  text: string
}

export interface XhsCoverageCard {
  title: string
  content: string
  chapterTitle: string | null
}

/** 返回结构 = 现有 `XhsCoverageAudit` + Wave B 分页字段（`XhsCoverageAuditExtras`）。 */
export type XhsCoverageAuditResult = XhsCoverageAudit & XhsCoverageAuditExtras

/**
 * v3（Wave B）：卡片输入不再静默截到 12k——超出预算的卡片自动分批送检（每批复用同一批
 * 章节正文，最多 4 批封顶成本），漏点按内容哈希幂等合并；返回 auditedChars/cursor/
 * totalChapters，章节按游标分页续查，调用方不必再被 120 章硬砍。
 */
const XHS_COVERAGE_PROMPT_VERSION = 'xhs-coverage-v3'
// 覆盖检查是辅助，不是形式化证明：默认只取每章开头和整本书的有限篇幅，避免一次烧掉近十万字符。
// 限额的唯一来源在 `shared/types.ts` 的 `XHS_AUDIT_LIMITS`（渲染层费用估算引用同一处）。
const MAX_CHAPTER_CHARS = XHS_AUDIT_LIMITS.maxChapterChars
const MAX_TOTAL_CHARS = XHS_AUDIT_LIMITS.maxTotalChars
/** 卡片/漏点的篇幅与条数上限：prompt 文案直接插值引用，代码截断与提示词永远一致。 */
const MAX_CARDS_CHARS = XHS_AUDIT_LIMITS.maxCardsChars
const MAX_MISSING_ITEMS = XHS_AUDIT_LIMITS.maxMissingItems
const MAX_POINT_CHARS = XHS_AUDIT_LIMITS.maxPointChars
const MAX_EVIDENCE_CHARS = XHS_AUDIT_LIMITS.maxEvidenceChars
const COVERAGE_TIMEOUT_MS = 120_000
/** 单条卡片进 prompt 的正文上限：全文送检（#248 修复项 7），但一条超长笔记也要有界。 */
const MAX_CARD_CONTENT_CHARS = 1_600
/** 卡片分批的最多请求数：4 批已能覆盖 4×12k≈4.8 万字卡片，再多就该拆分检查范围而不是加钱。 */
const MAX_CARD_BATCHES = 4
/** 合并后保留的漏点上限：每批最多 20 条，总表封顶 60 条，超出部分在 note 里说明。 */
const MAX_MERGED_MISSING = 60

/**
 * provider/SDK 的英文错误（401、429、TimeoutError、`fetch failed`）会原样进对话框，
 * 这里收敛成一句可读中文；预算拦截这类已经是中文的业务错误保持原样。
 */
function readableError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '未知错误')
  if (/本月 AI 预算|已取消|还没有配置 API Key/.test(raw)) return raw
  if (/\b(?:401|403)\b|invalid api key|unauthorized|authentication/i.test(raw)) {
    return '模型服务鉴权失败，请检查 API Key 是否正确。'
  }
  if (/\b429\b|rate limit|quota/i.test(raw)) return '模型服务限流或额度不足，请稍后重试。'
  if (/timeout|timed out|aborted/i.test(raw)) return '模型服务请求超时，请稍后重试。'
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|Failed to parse URL|network/i.test(raw)) {
    return '无法连接模型服务，请检查网络与服务地址。'
  }
  return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw
}

/** 卡片按 prompt 预算分批：每批序列化后 ≤ MAX_CARDS_CHARS，最多 MAX_CARD_BATCHES 批。 */
export function splitCardBatches(
  cards: XhsCoverageCard[],
  budgetPerBatch = MAX_CARDS_CHARS,
  maxBatches = MAX_CARD_BATCHES,
): XhsCoverageCard[][] {
  const batches: XhsCoverageCard[][] = []
  let current: XhsCoverageCard[] = []
  let size = 0
  for (const card of cards) {
    const line = cardLine(card)
    if (current.length > 0 && size + line.length + 1 > budgetPerBatch) {
      if (batches.length >= maxBatches - 1) {
        // 批数已到封顶：剩余卡片并入最后一批（各自再受单卡上限约束），不再加请求。
        current.push(card)
        size += line.length + 1
        continue
      }
      batches.push(current)
      current = []
      size = 0
    }
    current.push(card)
    size += line.length + 1
  }
  if (current.length > 0 || batches.length === 0) batches.push(current)
  return batches
}

/** 将小红书覆盖卡片整理为单行文本。 */
function cardLine(card: XhsCoverageCard): string {
  const content = card.content.replace(/\s+/g, ' ').trim().slice(0, MAX_CARD_CONTENT_CHARS)
  return `[${card.chapterTitle ?? '未分章'}] ${card.title}：${content}`
}

/** 从模型返回里抽 missing 数组并归一、按内容哈希幂等去重（重复检查同一条漏点不会多卡）。 */
function normalizeMissing(raw: unknown, chapters: XhsCoverageChapter[]): XhsCoverageAudit['missing'] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const value = item as Record<string, unknown>
      const point = typeof value.point === 'string' ? value.point.replace(/\s+/g, ' ').trim() : ''
      if (!point) return null
      // 纯空白也要归一成 null：渲染端用 `chapterTitle ?? '未分章'` 兜底，空串会让兜底失效。
      const chapterTitle = typeof value.chapterTitle === 'string' && value.chapterTitle.trim()
        ? value.chapterTitle.trim()
        : null
      const chapter = chapters.find((entry) => entry.title === chapterTitle)
      // id 只由内容派生：重复检查/分批检查同一条漏点时能被渲染端识别成同一条，而不是多出一张重复卡。
      const id = `coverage:${createHash('sha256').update(`${chapterTitle ?? ''}|${point}`).digest('hex').slice(0, 12)}`
      return {
        id,
        // 标题匹配不上时返回 null，不要硬挂到第一章上（错章关联会串到按章展示和导出）。
        chapterId: chapter?.id ?? null,
        chapterTitle: chapter?.title ?? chapterTitle,
        point: point.slice(0, MAX_POINT_CHARS),
        evidence:
          typeof value.evidence === 'string'
            ? value.evidence.replace(/\s+/g, ' ').trim().slice(0, MAX_EVIDENCE_CHARS)
            : '',
      }
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
}

/** 用当前阅读模型检查「原章正文」和已有卡片之间是否有明显漏点。 */
export async function auditXhsCoverage(
  args: {
    config: ModelConfig
    demo: boolean
    bookTitle: string
    chapters: XhsCoverageChapter[]
    cards: XhsCoverageCard[]
    /** 用户取消（重新发起/关闭任务）时立刻中断，不必等满 120s 超时。 */
    signal?: AbortSignal
    /**
     * Wave B 续查游标（绝对章节下标）：调用方按页传章节，`cursor` 声明本页第一章在全书中的
     * 下标（缺省 0）。返回的 `cursor` 是下一个未审计章节的绝对下标，null 表示没有剩余。
     */
    cursor?: number
  },
): Promise<XhsCoverageAuditResult> {
  const startIndex = Math.max(0, Math.floor(args.cursor ?? 0))
  const totalChapters = startIndex + args.chapters.length
  if (args.demo) {
    return {
      missing: [],
      checkedChapters: args.chapters.length,
      note: '演示模式不会调用模型做覆盖检查。',
      auditedChars: 0,
      cursor: null,
      totalChapters,
    }
  }
  if (isMissingApiKey(args.config)) {
    throw new Error('还没有配置 API Key，无法检查原书覆盖。')
  }
  if (args.cards.length === 0) {
    return { missing: [], checkedChapters: 0, note: '还没有核心卡片。', auditedChars: 0, cursor: null, totalChapters }
  }

  // 显式循环，才说得清哪些章没被检查：纯空白章节不该先扣额度，尾部章节也不该被截成几十字还计为「已检查」。
  let budget = MAX_TOTAL_CHARS
  const chapters: XhsCoverageChapter[] = []
  let skippedChapters = 0
  let truncatedChapters = 0
  // 预算耗尽处的页内下标：这就是续查游标（绝对下标 = startIndex + 页内下标）。
  let firstSkippedIndex = -1
  for (const [pageOffset, chapter] of args.chapters.entries()) {
    if (!chapter.text.trim()) continue
    if (budget <= 0) {
      skippedChapters += 1
      if (firstSkippedIndex < 0) firstSkippedIndex = pageOffset
      continue
    }
    const text = chapter.text.slice(0, Math.min(MAX_CHAPTER_CHARS, budget))
    if (!text.trim()) {
      skippedChapters += 1
      if (firstSkippedIndex < 0) firstSkippedIndex = pageOffset
      continue
    }
    if (text.length < chapter.text.length) truncatedChapters += 1
    budget -= text.length
    chapters.push({ ...chapter, text })
  }
  const auditedChars = chapters.reduce((sum, chapter) => sum + chapter.text.length, 0)
  const cursor = firstSkippedIndex >= 0 ? startIndex + firstSkippedIndex : null
  const remaining = cursor === null ? 0 : totalChapters - cursor
  const budgetNote = [
    skippedChapters > 0 ? `为控制成本，后 ${skippedChapters} 章没有纳入本次检查。` : '',
    truncatedChapters > 0 ? `其中 ${truncatedChapters} 章只检查了开头部分。` : '',
    cursor !== null ? `还有 ${remaining} 章未检查，可带 cursor=${cursor} 从第 ${cursor + 1} 章续查。` : '',
  ]
    .filter(Boolean)
    .join('')

  // Wave B：卡片全文送检；超过单批预算时自动分批（≤4 批），漏点按内容哈希幂等合并。
  const cardBatches = splitCardBatches(args.cards)
  const cardNote =
    cardBatches.length > 1 ? `卡片较多，已分 ${cardBatches.length} 批检查（章节正文按批重复计费）。` : ''
  const chapterText = chapters
    .map((chapter) => `## ${chapter.title}\n${chapter.text}`)
    .join('\n\n')
  const model = createLanguageModel(args.config)
  const merged: XhsCoverageAudit['missing'] = []
  const seenIds = new Set<string>()
  let unparsableBatches = 0
  let sampleFailure = ''
  // 各批卡片互相独立：共享同一份章节正文并发送检，结果按批序合并保持确定性；
  // 任意一批失败时中止其余在飞请求，避免白计费。
  const poolAbort = new AbortController()
  const batchSignal = args.signal ? AbortSignal.any([args.signal, poolAbort.signal]) : poolAbort.signal
  const batchOutcomes = await Promise.all(
    cardBatches.map(async (batchCards, batchIndex) => {
      if (args.signal?.aborted) throw new Error('已取消')
      const cardLines = batchCards.map((card, index) => `${index + 1}. ${cardLine(card)}`).join('\n')
      const result = await callCoverageModel(model, args, {
        cardLines,
        chapterText,
        batchLabel: cardBatches.length > 1 ? `（卡片第 ${batchIndex + 1}/${cardBatches.length} 批）` : '',
        signal: batchSignal,
      }).catch((error: unknown) => {
        poolAbort.abort()
        // 429/401/超时/预算拦截都会从这里冒出来；直接透传会把英文技术原文糊到对话框里。
        throw new Error(`覆盖检查失败：${readableError(error)}`)
      })
      return result
    }),
  )
  for (const result of batchOutcomes) {
    const parsed = extractJson(result)
    if (!parsed || typeof parsed !== 'object') {
      // 解析失败不等于「没有漏点」：不能把模型的散文/截断 JSON 当成假阴性结论。
      unparsableBatches += 1
      sampleFailure = result.trim().slice(0, 80)
      continue
    }
    for (const item of normalizeMissing((parsed as { missing?: unknown }).missing, chapters)) {
      if (seenIds.has(item.id) || merged.length >= MAX_MERGED_MISSING) continue
      seenIds.add(item.id)
      merged.push(item)
    }
  }
  if (unparsableBatches > 0 && merged.length === 0) {
    return {
      missing: [],
      checkedChapters: chapters.length,
      note: `模型返回的内容无法解析，请重试。${budgetNote}${cardNote}${sampleFailure}`,
      auditedChars,
      cursor,
      totalChapters,
    }
  }
  return {
    missing: merged.slice(0, MAX_MERGED_MISSING),
    checkedChapters: chapters.length,
    note:
      (merged.length > 0
        ? `模型发现 ${merged.length} 个可能的漏点；已按章节列在下方，建议人工核对。`
        : '模型没有发现明显漏点；这仍是辅助检查，不等于形式化证明。') +
      (unparsableBatches > 0 ? `另有 ${unparsableBatches} 批卡片的结果无法解析，未计入。` : '') +
      budgetNote +
      cardNote,
    auditedChars,
    cursor,
    totalChapters,
  }
}

/** 单批覆盖检查请求；返回模型原文，解析与合并由调用方处理。 */
async function callCoverageModel(
  model: ReturnType<typeof createLanguageModel>,
  args: { config: ModelConfig; bookTitle: string },
  input: { cardLines: string; chapterText: string; batchLabel: string; signal?: AbortSignal },
): Promise<string> {
  const result = await tracedGenerateText(
    {
      step: 'xhs-coverage',
      provider: args.config.provider,
      model: args.config.model,
      promptVersion: XHS_COVERAGE_PROMPT_VERSION,
    },
    {
      model,
      system:
        '你是严谨的阅读编辑。只根据用户提供的章节正文和已有卡片，找出正文中存在、但卡片没有覆盖到的明确知识点。不要为了凑数制造观点，不要把例子、铺垫、重复表述当成新知识点。',
      prompt: [
        `书：${args.bookTitle}`,
        '',
        `已有卡片${input.batchLabel}：`,
        input.cardLines,
        '',
        '章节正文：',
        input.chapterText,
        '',
        '请输出 JSON：',
        '{"missing":[{"chapterTitle":"章节名","point":"一句具体的漏点","evidence":"正文中的短引用"}]}',
        `没有明显漏点时返回 {"missing":[]}。最多列出 ${MAX_MISSING_ITEMS} 条；每条 point 不超过 ${MAX_POINT_CHARS} 字，evidence 不超过 ${MAX_EVIDENCE_CHARS} 字。`,
      ].join('\n'),
      maxOutputTokens: 4_000,
      maxRetries: 1,
      abortSignal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(COVERAGE_TIMEOUT_MS)])
        : AbortSignal.timeout(COVERAGE_TIMEOUT_MS),
    },
  )
  return result.text
}
