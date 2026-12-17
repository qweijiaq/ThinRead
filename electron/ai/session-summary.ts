import type { Note, SessionSummary } from '../../shared/types.js'

import { stripMarkdownFence } from './model-output.js'
import { createLanguageModel, isMissingApiKey, nonThinkingProviderOptions, type ModelConfig } from './provider.js'
import { tracedGenerateText } from './trace.js'

interface SessionSummaryArgs {
  config: ModelConfig
  demo: boolean
  bookTitle: string
  chapterTitle: string
  chapterText: string
  notes: Note[]
  minutes: number
  signal?: AbortSignal
}

/** 生成演示模式的会话小结。 */
function demoSummary(args: SessionSummaryArgs): SessionSummary {
  return {
    title: `阅读小结 · ${args.chapterTitle}`,
    markdown: [
      '## 本次读到',
      `- 你在《${args.bookTitle}》的「${args.chapterTitle}」读了约 ${args.minutes} 分钟。`,
      '- 演示模式只展示小结格式，不会调用模型。',
      '',
      '## 还存着的疑问',
      '- 这一章最核心的判断是什么？',
      '- 它和我已有的经验有没有冲突？',
      '',
      '## 下一步',
      '- 用自己的话写一条摘要，或配置真实模型后重新生成。',
    ].join('\n'),
  }
}

/** 整份小结（含可能的一次重试）的总墙钟预算，与 trace 的单次超时区分开。 */
const SUMMARY_BUDGET_MS = 120_000
/** 剩余预算低于这个值就不值得再整包重发一次：几乎肯定来不及拿到完整输出。 */
const MIN_RETRY_BUDGET_MS = 20_000
const TRUNCATED_NOTICE = '> 模型输出上限把这份小结截断了，可以点「重新生成」再试一次。'

/** 输入预算：正文与笔记都按这个口径裁剪，成本核算和 prompt 长度才说得清。 */
const INPUT_CHAR_BUDGET = 14_000
const MAX_NOTES = 24
const NOTE_CONTENT_CHARS = 180
/** 900 token 会把三节小结截断，所以首轮就给足；仍被截断再用更大的上限重试一次。 */
const MAX_OUTPUT_TOKENS_FIRST = 2_400
const MAX_OUTPUT_TOKENS_RETRY = 4_000
/** 正文被截断时明确告知模型，避免它顺着半个句子「补写」出原文没有的内容。 */
const INPUT_TRUNCATED_NOTICE = '\n\n（以上正文按长度截断，后面的内容没有提供。）'

/**
 * 按码点截断：`String.prototype.slice` 按 UTF-16 码元切，边界正好落在 emoji 或
 * CJK 扩展汉字的代理对中间时会留下孤立代理项（序列化进请求体可能报错或丢字）。
 * 只有在切口前一格是高位代理时才退一格，因此长度预算仍按码元精确控制。
 */
export function truncateAtCodePoint(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  let cut = maxChars
  const previous = text.charCodeAt(cut - 1)
  if (previous >= 0xd800 && previous <= 0xdbff) cut -= 1
  return text.slice(0, cut)
}

/** 根据当前章节和本次阅读时长生成一份可保存的阅读小结。 */
export async function generateSessionSummary(args: SessionSummaryArgs): Promise<SessionSummary> {
  if (args.demo) return demoSummary(args)
  if (isMissingApiKey(args.config)) {
    throw new Error('还没有配置 API Key，无法生成阅读小结。')
  }
  const clipped = truncateAtCodePoint(args.chapterText, INPUT_CHAR_BUDGET)
  if (!clipped.trim()) throw new Error('这一章没有可总结的正文。')
  const text = clipped.length < args.chapterText.length ? `${clipped}${INPUT_TRUNCATED_NOTICE}` : clipped
  const notes = args.notes
    .slice(0, MAX_NOTES)
    .map((note) => `- ${note.title}：${truncateAtCodePoint(note.content, NOTE_CONTENT_CHARS)}`)
    .join('\n')

  const prompt = [
    '请写一份简短的本次阅读小结，严格使用以下结构：',
    '## 本次读到',
    '2–4 条，具体的观点或信息，不要复述目录。',
    '## 还存着的疑问',
    '1–3 条，指出还没想通、值得继续查的地方。',
    '## 下一步',
    '1–3 条，可以马上做的动作，例如回看某段、写一条自己的判断、找另一本书对照。',
    '',
    `书名：${args.bookTitle}`,
    `章节：${args.chapterTitle}`,
    `本次阅读约：${args.minutes} 分钟`,
    '',
    `已有笔记：\n${notes || '（暂无）'}`,
    '',
    `章节正文：\n${text}`,
  ].join('\n')

  const providerOptions = nonThinkingProviderOptions(args.config)
  /** 调用模型生成会话摘要。 */
  const run = (maxOutputTokens: number, timeoutMs: number) =>
    tracedGenerateText(
      {
        step: 'reader-summary',
        provider: args.config.provider,
        model: args.config.model,
        promptVersion: 'reader-summary-v2',
        timeoutMs,
      },
      {
        model: createLanguageModel(args.config),
        system:
          '你是中文读书笔记助手。只根据用户提供的章节和已有笔记写阅读小结，不编造原文引用，不写空泛口号。输出 Markdown，不要输出 JSON 或代码块。',
        prompt,
        temperature: 0.3,
        maxOutputTokens,
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal: args.signal,
      },
    )

  // 首轮就用 MAX_OUTPUT_TOKENS_FIRST，若仍被截断再重试一次更大的上限。
  // 但重试要把整章正文 + 笔记整包重发（输入 token 直接翻倍），而 trace 的预算护栏只按单次调用算，
  // 120s 的单次超时叠加后最坏墙钟是 240s（渲染层只能一直转圈）。所以重试必须同时满足
  // 「没被取消」和「总预算还够」，否则把第一次的结果当兜底返回并标注可能被截断。
  const startedAt = Date.now()
  let result = await run(MAX_OUTPUT_TOKENS_FIRST, SUMMARY_BUDGET_MS)
  if (result.finishReason === 'length') {
    const remaining = SUMMARY_BUDGET_MS - (Date.now() - startedAt)
    if (args.signal?.aborted || remaining < MIN_RETRY_BUDGET_MS) {
      const truncated = stripMarkdownFence(result.text)
      if (!truncated) throw new Error('模型没有返回阅读小结。')
      return {
        title: `阅读小结 · ${args.chapterTitle}`,
        markdown: `${truncated}\n\n${TRUNCATED_NOTICE}`,
      }
    }
    result = await run(MAX_OUTPUT_TOKENS_RETRY, Math.min(SUMMARY_BUDGET_MS, remaining))
    if (result.finishReason === 'length') {
      throw new Error('阅读小结被截断，请重试或换一个模型。')
    }
  }
  // 整份小结被包进 ```markdown 时，存成笔记后会被渲染成一个大代码块，入库前先剥掉。
  const markdown = stripMarkdownFence(result.text)
  if (!markdown) throw new Error('模型没有返回阅读小结。')
  return { title: `阅读小结 · ${args.chapterTitle}`, markdown }
}
