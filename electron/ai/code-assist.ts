import { createHash } from 'node:crypto'

import * as cheerio from 'cheerio'

import type { CodeAssistResult } from '../../shared/types.js'
import type { ModelConfig } from './provider.js'
import { createLanguageModel, nonThinkingProviderOptions } from './provider.js'
import { tracedGenerateText } from './trace.js'

export type CodeAssistMode = 'review' | 'explain' | 'fix'

/** 主进程内部改正文的两个入口只产出 IPC 结果的一个子集（mode/chars/model 由 IPC 层补齐）。 */
type CodeBlockEditResult = Pick<CodeAssistResult, 'text' | 'html' | 'understood' | 'skipped' | 'changed'>

/** 规范化代码。 */
function normalizeCode(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim()
}

/** 去除代码空白以便比较。 */
function compactCode(value: string): string {
  return normalizeCode(value).replace(/\s+/g, '')
}

/** 为规范化代码生成缓存键。 */
function codeKey(code: string): string {
  return createHash('sha256').update(normalizeCode(code)).digest('hex').slice(0, 16)
}

const MARK_TRUNCATED = '（输出达到长度上限，结论可能不完整；建议缩短代码或分段检查。）'

/** 清理模型文本。 */
function cleanModelText(value: string, limit = 8_000): string {
  const text = value
    // 语言标记不限于 markdown/md：只认这两个会把 ```json / ```text 的语言名留成正文首行。
    .replace(/^```[a-z0-9+#.-]*\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()
  // 静默截断会让用户在句子中间断开却没有任何提示（调用方只在 finishReason === 'length' 时加标记，
  // 而服务商偶尔会把被截断的输出报成 'stop'）。
  return text.length > limit ? `${text.slice(0, limit)}\n\n${MARK_TRUNCATED}` : text
}

/** 截断标记只加一次：`cleanModelText` 在本地裁剪时已经加过。 */
function withTruncationMark(text: string, finishReason: string | undefined): string {
  if (finishReason !== 'length' || text.endsWith(MARK_TRUNCATED)) return text
  return `${text}\n\n${MARK_TRUNCATED}`
}

/**
 * 只在没有语言提示、且内容有强烈 Python 特征时才按 Python 处理：
 * 单看行首 `import`/`class` 会把 Java/Kotlin/TS/Go 误判成 Python，
 * 模型随后用 `#` 注释正文就会产出语法非法的代码。
 */
const PYTHON_CONTENT_HINT = /^\s*(?:def\s+\w+\s*\([^)]*\)\s*:|print\s*\()/m

/** 按语言选择代码注释标记。 */
function commentMarker(language: string, code: string): string {
  const hint = language.toLowerCase()
  if (/python|\bpy\b/.test(hint)) return '#'
  if (/sql/.test(hint)) return '--'
  if (/html|xml/.test(hint)) return '<!-- -->'
  if (/shell|bash|zsh|sh\b/.test(hint)) return '#'
  if (!hint.trim() && PYTHON_CONTENT_HINT.test(code)) return '#'
  return '//'
}

/** 从模型输出文本中截取 JSON 对象字符串。 */
function codeFromJson(text: string): string {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return ''
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { code?: unknown }
    if (typeof parsed.code === 'string' && parsed.code.trim()) return parsed.code.replace(/\r\n?/g, '\n')
  } catch {
    // 不是 JSON，继续按代码处理。
  }
  return ''
}

/** 兜底的自由文本（既不是 JSON 也没有围栏）是否还像代码，用来挡掉模型的解释性散文。 */
function looksLikeCode(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  const cjk = (trimmed.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length
  if (cjk / trimmed.length > 0.4) return false
  return /[;{}()=<>]|->|=>/m.test(trimmed)
}

/** 从模型响应中提取修复后的代码。 */
function extractFixedCode(value: string): { code: string; matched: 'json' | 'fence' | 'raw' } {
  const raw = value.replace(/\r\n?/g, '\n').trim()
  if (!raw) return { code: '', matched: 'raw' }

  const direct = codeFromJson(raw)
  if (direct.trim()) return { code: direct, matched: 'json' }

  const blocks = [...raw.matchAll(/```[^\n]*\n?([\s\S]*?)```/g)]
    .map((match) => match[1])
    .sort((a, b) => b.length - a.length)
  for (const block of blocks) {
    const fromJson = codeFromJson(block)
    const code = fromJson.trim() ? fromJson : block
    if (code.trim()) return { code: code.replace(/\s+$/, ''), matched: fromJson.trim() ? 'json' : 'fence' }
  }

  return {
    code: raw
      .replace(/^(?:修复后的代码|修复后|修复结果|代码如下)\s*[：:]\s*/i, '')
      .replace(/^```(?:[a-z0-9+#.-]+)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim(),
    matched: 'raw',
  }
}

/** 解析修复后的代码。 */
export function parseFixedCode(value: string): string {
  return extractFixedCode(value).code
}

/** `$('#id')` 的选择集类型；不同 cheerio 版本导出的 Element 别名不一样，用推导更稳。 */
type Selection = ReturnType<cheerio.CheerioAPI>

/** 与 `chapters:code-assist` 外层 AbortSignal.timeout(120_000) 对齐的整次修复预算。 */
const CODE_FIX_TOTAL_BUDGET_MS = 120_000
/** 单请求上限；仍受剩余预算约束。 */
const CODE_FIX_REQUEST_TIMEOUT_MS = 120_000
/** 剩余预算低于这个值就别再发请求了（发了也来不及返回）。 */
const CODE_FIX_MIN_RETRY_MS = 15_000

/** 请求代码。 */
async function askCode(args: {
  config: ModelConfig
  demo: boolean
  mode: CodeAssistMode
  code: string
  language: string
  chapterTitle: string
  bookTitle: string
  signal?: AbortSignal
}): Promise<string> {
  if (args.demo) throw new Error('演示模式不支持代码检查，请先配置真实模型。')
  if (!args.code.trim()) throw new Error('这段代码是空的。')
  if (args.code.length > 24_000) throw new Error('这段代码太长，暂时只支持 2.4 万字符以内的代码块。')
  const model = createLanguageModel(args.config)
  const providerOptions = nonThinkingProviderOptions(args.config)
  const common = [
    `书名《${args.bookTitle}》，章节「${args.chapterTitle}」。`,
    args.language ? `代码语言：${args.language}` : '',
    '代码：',
    args.code,
  ]
    .filter(Boolean)
    .join('\n\n')

  if (args.mode === 'fix') {
    const marker = commentMarker(args.language, args.code)
    const budget = Math.min(10_000, Math.max(4_000, Math.ceil(args.code.length * 1.6) + 1_200))
    // 调用方给的是「整次修复」的时间预算（`chapters:code-assist` 传 AbortSignal.timeout(120s)），
    // 而这里最多发两次请求。每次都用剩余时间：否则第一次跑满 120s 时，重试会在发出的瞬间被
    // 外层 abort，用户只看到无意义的超时，第一次的 token 也白花了。
    const deadline = Date.now() + CODE_FIX_TOTAL_BUDGET_MS
    /** 计算距离请求截止时间的剩余毫秒数。 */
    const remaining = (): number => deadline - Date.now()
    /** 以剩余时间预算发起一次代码修复模型请求。 */
    const run = async (maxOutputTokens: number, strict = false) => {
      const timeoutMs = Math.min(CODE_FIX_REQUEST_TIMEOUT_MS, remaining())
      if (timeoutMs < CODE_FIX_MIN_RETRY_MS) {
        throw new Error('这次修复超时了（总预算已用完），请缩短这段代码或换一个更快的模型。')
      }
      return tracedGenerateText(
        {
          step: 'code-fix',
          scope: args.chapterTitle,
          provider: args.config.provider,
          model: args.config.model,
          promptVersion: 'code-fix-v2',
          timeoutMs,
        },
        {
          model,
          system:
            '你是谨慎的代码修复助手。只修能确定的错误，不重构，不改变代码意图，不添加无关功能。直接给出修复结果，不要复述推理过程。',
          prompt: [
            common,
            '请修复这段代码里的语法错误、拼写错误、错误符号、括号/引号不匹配、明显缺字符或多字符、缩进混乱。',
            '如果代码块里混入了正文、旁注或说明文字，不要删除它们，用该语言的注释符把它们注释掉（HTML/XML 这类要成对写完整，不要只写半个）；本段优先使用 ' + marker + '。',
            '保持原有代码结构和语言，不要改写成另一种写法，不要输出解释、分析或修改说明。',
            '只输出修复后的完整代码，放在一个三反引号代码块里；代码块前后不要写任何文字。',
            strict
              ? '上一次没有返回可解析的代码。这一次请直接输出一个三反引号代码块，块内只放完整代码，不要解释、不要思考过程。'
              : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
          temperature: 0.05,
          maxOutputTokens,
          ...(providerOptions ? { providerOptions } : {}),
          maxRetries: 1,
          abortSignal: args.signal,
        },
      )
    }

    let response = await run(budget)
    // 只有真的拿到 JSON / 围栏代码、或兜底文本仍像代码时才接受；纯散文不能覆盖用户正文。
    const usable = (result: ReturnType<typeof extractFixedCode>): boolean =>
      Boolean(result.code.trim()) && (result.matched !== 'raw' || looksLikeCode(result.code))
    let parsed = extractFixedCode(response.text)
    if (!usable(parsed)) {
      // 有的模型会把预算花在思考上，finishReason 仍可能是 stop；空结果时强制再要一次。
      if (remaining() < CODE_FIX_MIN_RETRY_MS) {
        throw new Error('模型没有返回修复后的代码，且本次修复的时间预算已用完。请重试或换一个模型。')
      }
      const retryBudget =
        response.finishReason === 'length'
          ? Math.min(16_000, budget * 2)
          : Math.min(12_000, budget + 2_000)
      response = await run(retryBudget, true)
      parsed = extractFixedCode(response.text)
    }
    if (!usable(parsed)) {
      throw new Error(
        response.finishReason === 'length'
          ? '修复结果被截断，没能拿到完整代码。请缩短这段代码或换一个模型重试。'
          : '模型没有返回修复后的代码，请重试或换一个模型。',
      )
    }
    const fixed = parsed.code
    if (fixed.length < args.code.length * 0.4 || fixed.length > args.code.length * 2.5 + 300) {
      throw new Error('修复结果长度异常，已保留原代码。')
    }
    return fixed
  }

  if (args.mode === 'review') {
    const response = await tracedGenerateText(
      {
        step: 'code-review',
        scope: args.chapterTitle,
        provider: args.config.provider,
        model: args.config.model,
        promptVersion: 'code-review-v1',
        timeoutMs: 120_000,
      },
      {
        model,
        system:
          '你是严谨的代码审阅助手。只根据给出的代码判断，不猜测作者意图，不编造不存在的代码。',
        prompt: [
          common,
          '请检查这段代码是否符合代码规范，以及是否存在错字、错误符号、括号/引号不匹配、明显缺字符或多字符、缩进混乱等问题。',
          '输出简体中文，按严重程度列出能确定的问题；每条写清楚“问题 + 位置/片段 + 建议怎么改”。',
          '如果只发现风格问题，单独标成“风格建议”；如果没有发现明显问题，直接说“未发现明显错误”，不要硬凑问题。',
          '不要重写整段代码，不要输出与检查无关的客套话。',
        ].join('\n\n'),
        temperature: 0.1,
        maxOutputTokens: Math.min(4_000, Math.max(2_000, Math.ceil(args.code.length / 2))),
        ...(providerOptions ? { providerOptions } : {}),
        maxRetries: 1,
        abortSignal: args.signal,
      },
    )
    const review = cleanModelText(response.text)
    return withTruncationMark(review, response.finishReason)
  }

  const response = await tracedGenerateText(
    {
      step: 'code-explain',
      scope: args.chapterTitle,
      provider: args.config.provider,
      model: args.config.model,
      promptVersion: 'code-explain-v1',
      timeoutMs: 120_000,
    },
    {
      model,
      system: '你是读书笔记应用的代码理解助手，负责把书里的示例代码解释成可以直接阅读的正文。',
      prompt: [
        common,
        '请用简体中文写 2–6 句，说明这段代码大致做什么、输入和输出是什么、关键步骤或设计意图是什么。',
        '不要逐行翻译，不要复述变量名，不要编造代码里没有的行为；如果是示例片段，可以指出它依赖的上下文。',
        '直接输出正文，不要标题、Markdown 列表或“这段代码”这类套话。',
      ].join('\n\n'),
      temperature: 0.2,
      maxOutputTokens: 1_600,
      ...(providerOptions ? { providerOptions } : {}),
      maxRetries: 1,
      abortSignal: args.signal,
    },
  )
  const explanation = cleanModelText(response.text)
  return withTruncationMark(explanation, response.finishReason)
}

type CodeAssistArgs = Omit<Parameters<typeof askCode>[0], 'mode'>

/** 请求模型评审代码。 */
export async function reviewCode(args: CodeAssistArgs): Promise<string> {
  return askCode({ ...args, mode: 'review' })
}

/** 请求模型讲解代码。 */
export async function explainCode(args: CodeAssistArgs): Promise<string> {
  return askCode({ ...args, mode: 'explain' })
}

/** 请求模型修复代码。 */
export async function fixCode(args: CodeAssistArgs): Promise<string> {
  return askCode({ ...args, mode: 'fix' })
}

/**
 * 定位用户选中的那个 `<pre>`。
 *
 * 先按 `normalizeCode` 精确匹配（缩进/空白归一后仍保留行结构），匹配不到再退到
 * `compactCode`（去掉全部空白）。只按 compact 匹配时，「缩进混乱」这种最常见的
 * 修复场景会命中和原代码并不相同、只是去掉空白后相同的别的代码块。
 */
function locateCodeBlock($: cheerio.CheerioAPI, root: Selection, code: string): Selection {
  const exact = normalizeCode(code)
  const needle = compactCode(code)
  const byText = root.find('pre').filter((_, element) => normalizeCode($(element).text()) === exact)
  if (byText.length === 1) return byText
  const byCompact = root.find('pre').filter((_, element) => compactCode($(element).text()) === needle)
  if (byCompact.length === 1) return byCompact
  const candidates = byText.length > 1 ? byText : byCompact
  if (candidates.length > 1) {
    throw new Error('定位到多个相同的代码块，无法确定该改哪一个。请先给这段代码补一点上下文后再试。')
  }
  const loose = root.find('pre').filter((_, element) => $(element).text().includes(code.trim()))
  if (loose.length > 1) {
    throw new Error('定位到多个包含这段代码的代码块，无法确定该改哪一个。请缩短选中范围后再试。')
  }
  if (loose.length === 0) throw new Error('找不到这段代码，可能已经被重新排版。')
  return loose
}

/** 用修复后的代码替换对应 pre，并移除已经过期的代码理解。 */
export function replaceCodeBlock(source: string, code: string, fixedCode: string): CodeBlockEditResult {
  const $ = cheerio.load(`<div id="__code_fix_root">${source}</div>`)
  const root = $('#__code_fix_root')
  const target = locateCodeBlock($, root as Selection, code)
  const changed = normalizeCode(target.text()) !== normalizeCode(fixedCode)
  if (changed) {
    const codeElement = target.find('code').first()
    if (codeElement.length > 0) codeElement.text(fixedCode)
    else target.text(fixedCode)
    target.removeAttr('data-code-understood')
    // 旧理解块不一定紧邻：中间插过别的兄弟节点时 `next()` 删不掉，会留下重复说明。
    // 按 key 精确删，再清掉后面同类的残留块。
    root.find(`.code-understanding[data-code-understanding="${codeKey(code)}"]`).remove()
    target.nextAll('.code-understanding').remove()
  }
  return { text: fixedCode, html: root.html() ?? source, changed }
}

/** 把代码理解插到对应 pre 后面；已经理解过的代码块会跳过。 */
export function insertCodeUnderstanding(
  source: string,
  code: string,
  text: string,
): CodeBlockEditResult {
  const $ = cheerio.load(`<div id="__code_understanding_root">${source}</div>`)
  const root = $('#__code_understanding_root')
  // 与 replaceCodeBlock 共用定位逻辑，避免同一段代码在两个入口被认成不同的块。
  const target = locateCodeBlock($, root as Selection, code)
  if (target.attr('data-code-understood') === '1') {
    return { text, understood: 0, skipped: 1 }
  }
  const block = $('<aside class="code-understanding"></aside>')
  block.attr('data-code-understanding', codeKey(code))
  block.append($('<div class="code-understanding-label"></div>').text('代码理解'))
  for (const paragraph of text.split(/\n{2,}/).map((item) => item.trim()).filter(Boolean)) {
    block.append($('<p></p>').text(paragraph))
  }
  target.attr('data-code-understood', '1')
  target.after(block)
  return { text, html: root.html() ?? source, understood: 1, skipped: 0 }
}
