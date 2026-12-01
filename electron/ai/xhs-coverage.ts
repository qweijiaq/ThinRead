import { createHash } from 'node:crypto'

import type { XhsCoverageAudit } from '../../shared/types.js'
import { XHS_AUDIT_LIMITS } from '../../shared/types.js'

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

const XHS_COVERAGE_PROMPT_VERSION = 'xhs-coverage-v2'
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

function cleanJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text
  const start = fenced.indexOf('{')
  const end = fenced.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(fenced.slice(start, end + 1)) as unknown
  } catch {
    return null
  }
}

/** 用当前阅读模型检查「原章正文」和已有卡片之间是否有明显漏点。 */
export async function auditXhsCoverage(args: {
  config: ModelConfig
  demo: boolean
  bookTitle: string
  chapters: XhsCoverageChapter[]
  cards: XhsCoverageCard[]
  /** 用户取消（重新发起/关闭任务）时立刻中断，不必等满 120s 超时。 */
  signal?: AbortSignal
}): Promise<XhsCoverageAudit> {
  if (args.demo) {
    return { missing: [], checkedChapters: args.chapters.length, note: '演示模式不会调用模型做覆盖检查。' }
  }
  if (isMissingApiKey(args.config)) {
    throw new Error('还没有配置 API Key，无法检查原书覆盖。')
  }
  if (args.cards.length === 0) return { missing: [], checkedChapters: 0, note: '还没有核心卡片。' }

  // 显式循环，才说得清哪些章没被检查：纯空白章节不该先扣额度，尾部章节也不该被截成几十字还计为「已检查」。
  let budget = MAX_TOTAL_CHARS
  const chapters: XhsCoverageChapter[] = []
  let skippedChapters = 0
  let truncatedChapters = 0
  for (const chapter of args.chapters) {
    if (!chapter.text.trim()) continue
    if (budget <= 0) {
      skippedChapters += 1
      continue
    }
    const text = chapter.text.slice(0, Math.min(MAX_CHAPTER_CHARS, budget))
    if (!text.trim()) {
      skippedChapters += 1
      continue
    }
    if (text.length < chapter.text.length) truncatedChapters += 1
    budget -= text.length
    chapters.push({ ...chapter, text })
  }
  const budgetNote = [
    skippedChapters > 0 ? `为控制成本，后 ${skippedChapters} 章没有纳入本次检查。` : '',
    truncatedChapters > 0 ? `其中 ${truncatedChapters} 章只检查了开头部分。` : '',
  ]
    .filter(Boolean)
    .join('')

  const cardLines = args.cards
    .map((card, index) => `${index + 1}. [${card.chapterTitle ?? '未分章'}] ${card.title}：${card.content}`)
    .join('\n')
    .slice(0, MAX_CARDS_CHARS)
  const chapterText = chapters
    .map((chapter) => `## ${chapter.title}\n${chapter.text}`)
    .join('\n\n')
  const model = createLanguageModel(args.config)
  let result: Awaited<ReturnType<typeof tracedGenerateText>>
  try {
    result = await tracedGenerateText(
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
          '已有卡片：',
          cardLines,
          '',
          '章节正文：',
          chapterText,
          '',
          '请输出 JSON：',
          '{"missing":[{"chapterTitle":"章节名","point":"一句具体的漏点","evidence":"正文中的短引用"}]}',
          `没有明显漏点时返回 {"missing":[]}。最多列出 ${MAX_MISSING_ITEMS} 条；每条 point 不超过 ${MAX_POINT_CHARS} 字，evidence 不超过 ${MAX_EVIDENCE_CHARS} 字。`,
        ].join('\n'),
        maxOutputTokens: 4_000,
        maxRetries: 1,
        abortSignal: args.signal
          ? AbortSignal.any([args.signal, AbortSignal.timeout(COVERAGE_TIMEOUT_MS)])
          : AbortSignal.timeout(COVERAGE_TIMEOUT_MS),
      },
    )
  } catch (error) {
    // 429/401/超时/预算拦截都会从这里冒出来；直接透传会把英文技术原文糊到对话框里。
    throw new Error(`覆盖检查失败：${readableError(error)}`)
  }
  const parsed = cleanJson(result.text)
  const parsedMissing = parsed && typeof parsed === 'object' ? (parsed as { missing?: unknown }).missing : undefined
  if (!Array.isArray(parsedMissing)) {
    // 解析失败不等于「没有漏点」：不能把模型的散文/截断 JSON 当成假阴性结论。
    return {
      missing: [],
      checkedChapters: chapters.length,
      note: `模型返回的内容无法解析，请重试。${budgetNote}${result.text.trim().slice(0, 80)}`,
    }
  }
  const rawMissing = parsedMissing as unknown[]
  const missing = rawMissing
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
      // id 只由内容派生：重复检查同一条漏点时要能被渲染端识别成同一条，而不是多出一张重复卡片。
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
    .slice(0, MAX_MISSING_ITEMS)
  return {
    missing,
    checkedChapters: chapters.length,
    note:
      (missing.length > 0
        ? `模型发现 ${missing.length} 个可能的漏点；已按章节列在下方，建议人工核对。`
        : '模型没有发现明显漏点；这仍是辅助检查，不等于形式化证明。') + budgetNote,
  }
}
