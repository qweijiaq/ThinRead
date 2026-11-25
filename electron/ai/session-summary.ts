import type { Note, SessionSummary } from '../../shared/types.js'

import { stripMarkdownFence } from './model-output.js'
import { createLanguageModel, nonThinkingProviderOptions, type ModelConfig } from './provider.js'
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

/** 根据当前章节和本次阅读时长生成一份可保存的阅读小结。 */
export async function generateSessionSummary(args: SessionSummaryArgs): Promise<SessionSummary> {
  if (args.demo) return demoSummary(args)
  if (!args.config.apiKey && args.config.provider !== 'ollama' && args.config.provider !== 'lmstudio') {
    throw new Error('还没有配置 API Key，无法生成阅读小结。')
  }
  const text = args.chapterText.slice(0, 14_000)
  if (!text.trim()) throw new Error('这一章没有可总结的正文。')
  const notes = args.notes
    .slice(0, 24)
    .map((note) => `- ${note.title}：${note.content.slice(0, 180)}`)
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

  // 900 token 会把三节小结截断；先给足空间，若仍被截断再重试一次更大的上限。
  // 但重试要把整章正文 + 笔记整包重发（输入 token 直接翻倍），而 trace 的预算护栏只按单次调用算，
  // 120s 的单次超时叠加后最坏墙钟是 240s（渲染层只能一直转圈）。所以重试必须同时满足
  // 「没被取消」和「总预算还够」，否则把第一次的结果当兜底返回并标注可能被截断。
  const startedAt = Date.now()
  let result = await run(2_400, SUMMARY_BUDGET_MS)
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
    result = await run(4_000, Math.min(SUMMARY_BUDGET_MS, remaining))
    if (result.finishReason === 'length') {
      throw new Error('阅读小结被截断，请重试或换一个模型。')
    }
  }
  // 整份小结被包进 ```markdown 时，存成笔记后会被渲染成一个大代码块，入库前先剥掉。
  const markdown = stripMarkdownFence(result.text)
  if (!markdown) throw new Error('模型没有返回阅读小结。')
  return { title: `阅读小结 · ${args.chapterTitle}`, markdown }
}
