import { Output } from 'ai'

import type { ChatAnswer, ChatCitation, ChatMode, ChatTurn, FeynmanResult } from '../../shared/types.js'
import { chatOutputSchema, feynmanResultSchema } from '../../shared/schemas.js'
import { normalizeForMatch } from '../html.js'
import type { ModelConfig } from './provider.js'
import { createLanguageModel } from './provider.js'
import { queryTerms, retrievePassages, scoreText } from './context.js'
import { tracedGenerateText, tracedStreamText } from './trace.js'

const TUTOR_PROMPT_VERSION = 'tutor-v2'
const MAX_ANSWER_TOKENS = 1_200
const ANSWER_DEADLINE_MS = 90_000
// 归一化（去空白/标点）后的最短引用长度：太短的片段总能命中，算不上「原文依据」。
const MIN_VERIFIED_QUOTE_CHARS = 10

/**
 * 只有「服务商不支持结构化输出」才值得再发一次普通请求。
 * 限流、断网、Key 失效、超时都不算，重发只会让费用和等待时间翻倍。
 */
function isStructuredStreamUnsupported(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return (
    /(?:does not|doesn't|not) support[^.]{0,40}(?:structured|json[ _]?schema|response[ _]?format|output)/i.test(message) ||
    /(?:structured output|json[ _]?schema|response[ _]?format)[^.]{0,40}(?:not supported|unsupported|invalid)/i.test(message)
  )
}

/**
 * 把「外部取消」与「内部超时」合成一个 signal：任一触发都停。
 *
 * 旧实现只给 SDK 一个内部 `AbortSignal.timeout(90_000)`，调用方（IPC 层）传不进自己的
 * AbortSignal：用户在 ChatPanel 里点「重新生成」或切换章节后，被顶掉的请求仍会跑完，
 * 持续向主进程计费，还继续往已经失效的 requestId 上发 delta。
 */
function requestSignal(signal: AbortSignal | undefined, budgetMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(budgetMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

/**
 * 「同一作用域只保留最后一次请求」的取消槽：`begin()` 会中止上一个同 key 的请求。
 * key 由调用方决定（IPC 层用 `senderId:chapterId:kind`），这样换章/重发都能收敛到一次在飞。
 */
export function createRequestSlot(): {
  begin: (key: string) => AbortSignal
  finish: (key: string, signal: AbortSignal) => void
} {
  const active = new Map<string, AbortController>()
  return {
    begin: (key: string): AbortSignal => {
      active.get(key)?.abort()
      const controller = new AbortController()
      active.set(key, controller)
      return controller.signal
    },
    finish: (key: string, signal: AbortSignal): void => {
      // 只清理自己那一条：后来者可能已经用新 controller 覆盖了同一个 key。
      if (active.get(key)?.signal === signal) active.delete(key)
    },
  }
}

export interface TutorContext {
  bookTitle: string
  chapterTitle: string
  chapterText: string
  condensed: string
  cards: Array<{ title: string; content: string; role: string | null; quote: string | null }>
}

const ANSWER_SYSTEM = [
  '你是「页边」里的读书助手。你只根据用户当前这一章的内容回答，不引入章节之外的知识。',
  '回答要直接、具体，控制在 250 字以内。',
  '每条回答必须给出 1–3 条逐字原文依据；找不到依据时明确说「本章没有直接依据」，citations 留空。',
  '如果问题涉及本章之外的内容，先说明本章未涉及，再说明能回答的范围。',
  '只输出 JSON：{"answer":"回答","citations":["原文引用"]}。不要输出 Markdown 代码块。',
].join('\n')

const SOCRATIC_SYSTEM = [
  '你是「页边」里的苏格拉底式阅读教练。你只围绕用户当前这一章提问，不替用户下结论。',
  '先简短回应用户刚才的说法，再提出一个更具体、可回答的问题；一次只问一个问题。',
  '如果用户答对了，追问边界、反例或与别的观点的冲突；如果答偏了，用一个提示把他带回原文。',
  '可以给 1–2 条相关原文作为提示，但不要直接把完整答案讲完。',
  '只输出 JSON：{"answer":"你的回应和问题","citations":["原文引用"]}。不要输出 Markdown 代码块。',
].join('\n')

const FEYNMAN_SYSTEM = [
  '你是「页边」里的阅读教练，正在检查读者是否真正理解了一章。',
  '请对照读薄稿和核心卡片，判断读者的解释：讲到了什么、漏掉了什么、哪里有理解偏差。',
  '反馈要具体、直接、不空泛；先肯定讲对的地方，再指出最值得补的一点。',
  '只输出 JSON：{"feedback":"120 字以内的反馈","covered":["讲到的关键点"],"missing":["漏掉的重要点"],"misconceptions":["理解偏差，没有就空数组"]}。',
  '不要输出 Markdown 代码块或额外解释。',
].join('\n')

export async function askChapter(
  args: {
    config: ModelConfig
    demo: boolean
    context: TutorContext
    question: string
    history: ChatTurn[]
    mode: ChatMode
    /** 调用方的取消信号；与内部超时同时生效（任一触发都中止）。 */
    signal?: AbortSignal
  },
  onDelta?: (text: string) => void,
): Promise<ChatAnswer> {
  const question = args.question.trim()
  if (!question) throw new Error('先写一个想问的问题。')
  if (args.demo) {
    const answer = demoAnswer(args.context, question, args.mode)
    onDelta?.(answer.answer)
    return answer
  }

  const model = createLanguageModel(args.config)
  const history = conversationDigest(args.history)
  const prompt = [
    contextBlock(args.context, question),
    history.length > 0 ? `对话记录：\n${history.join('\n')}` : '',
    `读者的问题：${question}`,
    args.mode === 'socratic'
      ? '请按苏格拉底式教练的方式回应，先确认读者的理解，再提出一个具体问题。'
      : '请直接回答读者的问题。',
  ]
    .filter(Boolean)
    .join('\n\n')
  const traceMeta = {
    step: 'tutor-ask',
    provider: args.config.provider,
    model: args.config.model,
    promptVersion: TUTOR_PROMPT_VERSION,
  }

  // 流式与回退共用同一个超时预算。
  let remainingMs = ANSWER_DEADLINE_MS

  if (onDelta) {
    let emitted = false
    const startedAt = Date.now()
    try {
      return await tracedStreamText(
        traceMeta,
        {
          model,
          system: args.mode === 'socratic' ? SOCRATIC_SYSTEM : ANSWER_SYSTEM,
          prompt,
          temperature: args.mode === 'socratic' ? 0.7 : 0.3,
          maxOutputTokens: MAX_ANSWER_TOKENS,
          maxRetries: 1,
          abortSignal: requestSignal(args.signal, remainingMs),
          output: Output.object({ schema: chatOutputSchema }),
        },
        async (stream) => {
          let last = ''
          for await (const partial of stream.partialOutputStream) {
            const text = typeof partial?.answer === 'string' ? partial.answer : ''
            if (text && text !== last) {
              last = text
              emitted = true
              onDelta(text)
            }
          }
          const final = await stream.output
          return {
            result: {
              answer: final.answer.trim(),
              citations: normalizeCitations(final.citations, args.context.chapterText),
            } satisfies ChatAnswer,
            usage: await stream.usage,
          }
        },
        () => !emitted,
      )
    } catch (error) {
      // 某些 OpenAI-compatible 服务不支持结构化流式输出；尚未产生增量时才回退到普通请求。
      if (emitted || !isStructuredStreamUnsupported(error)) throw error
      remainingMs = Math.max(15_000, ANSWER_DEADLINE_MS - (Date.now() - startedAt))
    }
  }

  const response = await tracedGenerateText(traceMeta, {
    model,
    system: args.mode === 'socratic' ? SOCRATIC_SYSTEM : ANSWER_SYSTEM,
    prompt,
    temperature: args.mode === 'socratic' ? 0.7 : 0.3,
    maxOutputTokens: MAX_ANSWER_TOKENS,
    maxRetries: 1,
    abortSignal: requestSignal(args.signal, remainingMs),
  })
  const parsed = parseJsonObject(response.text)
  // 解析失败时不能把 `{"answer": …}` 这类协议内容原样塞进聊天窗：协议文本对读者没有意义。
  // 与费曼评测（evaluateExplanation）保持同一套容错策略——形似 JSON 就直接提示重试。
  if (!parsed && /^\s*[{[]/.test(response.text)) throw new Error('模型返回的回答无法解析，请重试。')
  const answer =
    parsed && typeof parsed.answer === 'string' && parsed.answer.trim()
      ? parsed.answer.trim()
      : response.text.trim()
  const citations = normalizeCitations(parsed?.citations, args.context.chapterText)
  return { answer, citations }
}

export async function evaluateExplanation(
  args: {
    config: ModelConfig
    demo: boolean
    context: TutorContext
    explanation: string
    /** 调用方的取消信号；与内部超时同时生效（任一触发都中止）。 */
    signal?: AbortSignal
  },
  onDelta?: (text: string) => void,
): Promise<FeynmanResult> {
  const explanation = args.explanation.trim()
  if (explanation.length < 12) throw new Error('再写长一点：用两三句话讲清楚这一章。')
  if (args.demo) {
    const result = demoFeynman(args.context, explanation)
    onDelta?.(result.feedback)
    return result
  }

  const model = createLanguageModel(args.config)
  const prompt = [
    contextBlock(args.context, explanation.slice(0, 4_000)),
    `读者的解释：\n${explanation.slice(0, 4_000)}`,
    '请检查这段解释。',
  ].join('\n\n')
  const traceMeta = {
    step: 'tutor-feynman',
    provider: args.config.provider,
    model: args.config.model,
    promptVersion: TUTOR_PROMPT_VERSION,
  }

  // 流式与回退共用同一个超时预算。
  let remainingMs = ANSWER_DEADLINE_MS

  if (onDelta) {
    let emitted = false
    const startedAt = Date.now()
    try {
      return await tracedStreamText(
        traceMeta,
        {
          model,
          system: FEYNMAN_SYSTEM,
          prompt,
          temperature: 0.2,
          maxOutputTokens: MAX_ANSWER_TOKENS,
          maxRetries: 1,
          abortSignal: requestSignal(args.signal, remainingMs),
          output: Output.object({ schema: feynmanResultSchema }),
        },
        async (stream) => {
          let last = ''
          for await (const partial of stream.partialOutputStream) {
            const text = typeof partial?.feedback === 'string' ? partial.feedback : ''
            if (text && text !== last) {
              last = text
              emitted = true
              onDelta(text)
            }
          }
          const output = await stream.output
          // 与非流式分支走同一套归一化：schema 只声明 string[]，空串/超长列表要在这里收。
          return { result: normalizeFeynman(output), usage: await stream.usage }
        },
        () => !emitted,
      )
    } catch (error) {
      if (emitted || !isStructuredStreamUnsupported(error)) throw error
      remainingMs = Math.max(15_000, ANSWER_DEADLINE_MS - (Date.now() - startedAt))
    }
  }

  const response = await tracedGenerateText(traceMeta, {
    model,
    system: FEYNMAN_SYSTEM,
    prompt,
    temperature: 0.2,
    maxOutputTokens: MAX_ANSWER_TOKENS,
    maxRetries: 1,
    abortSignal: requestSignal(args.signal, remainingMs),
  })
  const parsed = parseJsonObject(response.text)
  if (!parsed) throw new Error('模型返回的理解检查无法解析，请重试。')
  return normalizeFeynman(parsed)
}

/** 流式与非流式两条路径共用的结果归一化，避免同一份 FeynmanResult 两种口径。 */
function normalizeFeynman(raw: unknown): FeynmanResult {
  const parsed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    feedback: typeof parsed.feedback === 'string' ? parsed.feedback.trim() : '',
    covered: stringList(parsed.covered),
    missing: stringList(parsed.missing),
    misconceptions: stringList(parsed.misconceptions),
  }
}

function contextBlock(context: TutorContext, query: string): string {
  // 卡片和原文都按问题检索，避免多轮对话每次都重送整章。
  const cards = relevantCards(context.cards, query, 12)
    .map((card) => `- ${card.title}：${card.content}${card.role ? `（作用：${card.role}）` : ''}`)
    .join('\n')
  const rawLimit = context.condensed ? 4_000 : 9_000
  const excerpt = retrievePassages(context.chapterText, query, rawLimit)
  return [
    `书名《${context.bookTitle}》，当前章节「${context.chapterTitle}」。`,
    context.condensed ? `读薄稿：\n${context.condensed.slice(0, 5_000)}` : '',
    cards ? `核心卡片：\n${cards}` : '',
    excerpt ? `章节原文（与问题相关的节选）：\n${excerpt}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 「更早对话摘要」整段的总字符预算；只截单条挡不住条目数线性增长。 */
const OLDER_DIGEST_MAX_CHARS = 1_200

/** 多轮只保留最近 4 条消息原文，更早的压成一段有长度上限的摘要，避免上下文随对话线性增长。 */
function conversationDigest(history: ChatTurn[]): string[] {
  if (history.length === 0) return []
  // 4 条消息 ≈ 2 轮对话（一问一答）：注释以前写「4 轮」，与 slice(-4) 的实际语义不符。
  const recent = history.slice(-4)
  const older = history.slice(0, -4)
  const lines: string[] = []
  if (older.length > 0) {
    // 每条截到 90 字只挡住了单条，条目数仍随历史线性增长（100 条更早消息 ≈ 9500 字符），
    // 与「避免上下文线性增长」的目的矛盾。这里再按总预算从最近的往前取，
    // 取不下的部分明确标出条数，而不是无声吞掉。
    const parts: string[] = []
    let used = 0
    for (let index = older.length - 1; index >= 0; index--) {
      const turn = older[index]!
      const piece = `${turn.role === 'user' ? '读者' : '助手'}：${turn.content.replace(/\s+/g, ' ').slice(0, 90)}`
      if (used + piece.length > OLDER_DIGEST_MAX_CHARS) break
      parts.unshift(piece)
      used += piece.length + 3
    }
    const omitted = older.length - parts.length
    lines.push(
      `更早对话摘要${omitted > 0 ? `（更早的 ${omitted} 条已略）` : ''}：${parts.join(' | ')}`,
    )
  }
  for (const turn of recent) {
    lines.push(`${turn.role === 'user' ? '读者' : '助手'}：${turn.content.slice(0, 900)}`)
  }
  return lines
}

function relevantCards(
  cards: TutorContext['cards'],
  query: string,
  limit: number,
): TutorContext['cards'] {
  const terms = queryTerms(query)
  return cards
    .map((card) => ({
      card,
      score: scoreText(`${card.title} ${card.content} ${card.role ?? ''}`, terms),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((row) => row.card)
}

function normalizeCitations(raw: unknown, chapterText: string): ChatCitation[] {
  if (!Array.isArray(raw)) return []
  const chapter = normalizeForMatch(chapterText)
  const seen = new Set<string>()
  const citations: ChatCitation[] = []
  for (const item of raw) {
    const quote = typeof item === 'string' ? item.trim() : ''
    if (!quote) continue
    // 去重键与「是否命中原文」用同一份归一化结果：大小写、全半角引号、标点差异
    // 不该把同一条引用算成两条，也不该挤占 3 条上限。
    const key = normalizeForMatch(quote)
    // 归一化后太短的片段几乎必然在正文里命中，会把幻觉引用标成 verified。
    if (key.length < MIN_VERIFIED_QUOTE_CHARS || seen.has(key)) continue
    seen.add(key)
    citations.push({ quote, verified: chapter.includes(key) })
    if (citations.length >= 3) break
  }
  return citations
}

function stringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8)
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim()
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }
}

function demoAnswer(context: TutorContext, question: string, mode: ChatMode): ChatAnswer {
  const sentence =
    context.chapterText
      .split(/(?<=[。！？!?])/)
      .map((item) => item.trim())
      .find((item) => item.length >= 8) ?? context.chapterTitle
  // 演示模式也走同一套核对口径：拿不到正文句子时会回退成章节标题，
  // 标题通常不在正文里，硬写 `verified: true` 等于给读者一条并不存在的「已核实原文依据」。
  // 判定条件与 normalizeCitations 完全一致（归一化后命中正文且长度达标）。
  const quoteKey = normalizeForMatch(sentence)
  const verified = quoteKey.length >= MIN_VERIFIED_QUOTE_CHARS && normalizeForMatch(context.chapterText).includes(quoteKey)
  if (mode === 'socratic') {
    return {
      answer: `演示模式：如果作者坐在这里，他可能会先反问你——关于「${question.slice(0, 18)}」，这一章最想让你记住的断言是什么？先试着用自己的话回答，我再顺着你的答案追问。`,
      citations: [{ quote: sentence, verified }],
    }
  }
  const summary = context.condensed
    ? context.condensed.replace(/^#+\s*/gm, '').replace(/[-*]\s*/g, '').replace(/\s+/g, ' ').slice(0, 180)
    : sentence
  return {
    answer: `演示模式：${summary}${summary.length >= 180 ? '…' : ''}`,
    citations: [{ quote: sentence, verified }],
  }
}

function demoFeynman(context: TutorContext, explanation: string): FeynmanResult {
  const covered = context.cards.slice(0, 2).map((card) => card.title)
  return {
    feedback:
      explanation.length > 60
        ? '演示模式：你讲出了章节的主线。正式模型会逐条对照读薄稿，指出漏掉的前提和偏差。'
        : '演示模式：解释还比较短。试着补上「作者为什么这样认为」和「这个结论在什么条件下失效」。',
    covered,
    missing: context.cards.slice(2, 4).map((card) => card.title),
    misconceptions: [],
  }
}
