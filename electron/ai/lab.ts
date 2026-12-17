import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'


















export {
  DUPLICATE_CARD_KINDS,
  DUPLICATE_SCAN_MAX,
  DUPLICATE_SCAN_PAGE,
  MIN_DUPLICATE_LEXICAL,
  MIN_DUPLICATE_SEMANTIC,
  STRONG_DUPLICATE_LEXICAL,
  bigramCounts,
  findDuplicateNotes,
  groupDuplicateCandidates,
  lexicalOverlap,
  normalizeComparable,
  prepareCard,
} from './lab-duplicates.js'
export type {
  PreparedCard,
} from './lab-duplicates.js'
import {
  mergeRelationAliases,
  normalizeRelationGraph } from './lab-relation.js'


export {
  mergeRelationAliases,
  normalizeRelationGraph,
  normalizeStringList,
} from './lab-relation.js'
import { 
  buildChapterContext,
  buildContext,
  chatHistoryDigest,
  demoReport,
  notesDigest,
  reportTitle } from './lab-context.js'


export {
  bookDigest,
  buildChapterContext,
  buildContext,
  chatHistoryDigest,
  demoReport,
  notesDigest,
  reportTitle,
} from './lab-context.js'
import type { 
  ChatTurn,
  LabAnswerCheck,
  LabChatAnswer,
  LabMergeGroup,
  LabQuiz,
  LabQuizQuestion,
  LabReport,
  LabRequest,
  RelationGraph } from '../../shared/types.js'







import {
  getBookRecord,
  getBookSummary,
  getChapterTexts,
  getChapters,
  listLibraryTags,
  listNotes } from '../db.js'





import { labQuizSchema, relationGraphSchema } from '../../shared/schemas.js'
import { PODCAST_SPEAKER_LINE } from './lab-podcast.js'
export { runBookPodcastQueue, podcastSegments } from './lab-podcast.js'
export type { PodcastQueueDeps, PodcastQueueEpisodeInput, PodcastQueueEpisodeResult, PodcastQueueEvent, PodcastQueueOutcome, PodcastSegment } from './lab-podcast.js'


import { candidateSnippets, extractCharacterCandidates } from './relation-candidates.js'

import { genreRule } from './genre.js'
import { parseJsonObject } from './json-parse.js'
import type { ModelConfig } from './provider.js'
import { createLanguageModel } from './provider.js'
import { tracedGenerateText, tracedStreamText } from './trace.js'

const LAB_PROMPT_VERSION = 'lab-v2'

const execFileAsync = promisify(execFile)


const REPORT_SYSTEM = [
  '你是「页边」的 AI 阅读研究员。',
  '只使用下面提供的书、章节和笔记作为事实来源；需要引用时写清《书名》和章节。',
  '不要编造原文。找不到依据时直接说明「本地库中没有找到依据」。',
  '输出可直接阅读的 Markdown，不要输出 JSON 代码块，除非任务明确要求 JSON。',
  '需要画图时使用 ```mermaid 代码块，节点文字保持短，边标签简洁；语法必须能被 Mermaid 解析。',
].join('\n')

const REPORT_INSTRUCTIONS: Partial<Record<LabRequest['tool'], string>> = {
  'cross-book-synthesis':
    '请围绕用户的问题，综合所选书的读薄稿和卡片，写一份带引用的跨书综述：先给结论，再写共同点、分歧、各自盲点，最后给一个综合判断。',
  'argument-map':
    '请把这一章拆成一棵论证树：主张 → 前提 → 证据 → 反例/边界。先输出一个 ```mermaid flowchart TD 代码块，节点用简短文字，边标签分别表示“支撑 / 反例 / 边界”；再在代码块下面用 Markdown 解释每个节点，并附一句原文依据；最后列出 2–3 个值得追问的问题。',
  'weekly-review':
    '请根据最近一周的笔记和概念，写一份安静的每周复盘：本周反复出现的主题、理解上的变化、3 个未解决的问题、下周最值得回看的内容。不要做排行榜。',
  'reading-path':
    '请根据用户的目标和书库内容，设计一条可执行的阅读路径：先输出一个 ```mermaid flowchart LR 代码块，按顺序表示站点和依赖；再用 Markdown 说明每站为什么读、读完后用什么问题检查自己，最后给一个阶段小结任务。',
  'view-timeline':
    '请围绕用户指定的概念，按时间整理笔记里的观点变化：早期理解、转折、现在的理解，并指出哪些书/章节推动了变化。先输出一个 ```mermaid timeline 代码块（时间点用简短标题），再用 Markdown 展开解释。',
  'knowledge-gaps':
    '请分析当前概念图：指出孤立概念、缺少桥接的主题、相互矛盾的观点，以及最值得补充的阅读方向。区分「书库内已有但没连起来」和「书库外可能需要补充」。',
  podcast: [
    '把这一章整理成一段 5 分钟的中文双人播客口播稿，不是文章摘要，也不要照搬书面段落。',
    'A 是主持人，负责开场、追问、串场和收尾；B 是读过这本书的嘉宾，负责用书中观点回答。A 不要替 B 回答，B 不要替 A 提问。',
    '只输出对话正文。每一行严格以「A：」或「B：」开头；不要标题、Markdown 标题、角色说明、括号动作、旁白或“主持人 A 说”这类提示。',
    '用自然的中文口语：短句、可以停顿、可以有轻微的语气词；把数字、缩写、外文术语改写成读出来能听懂的形式。',
    '结构：用一个具体问题开场；展开 3 个重点，每个重点先说结论再用书里的例子或原文支撑；中间有一个反例或边界；结尾落回读者能带走的一句话。',
    '只使用提供的章节、读薄稿和卡片；引用原文时融入对话，不要编造，也不要把每句话都写成引用。',
  ].join('\n'),
  'chapter-annotations':
    '请为这一章写 6–10 条页边注。每条包含：原文短引、这条注在解释什么、与前后文/其他书的联系。按段落顺序排列，避免每句都注。',
  'fact-check':
    '请核查这一章里的事实性主张和数据：列出主张、书中依据、本地库中的支持或反例、状态（有依据/库内冲突/需要外部核查）。不要假装查过互联网。',
  'annual-report':
    '请根据书库和笔记写一份年度阅读报告：读过的书、反复出现的概念、观点变化、最值得重读的章节、明年的阅读建议。用温和、具体的语气。',
}

const CHAT_SYSTEMS: Partial<Record<LabRequest['tool'], string>> = {
  'author-roundtable': [
    '你正在进行一场作者圆桌。',
    '如果有两本书，就分别以两位作者的口吻发言，用「《书名》作者」标注；只有一本书时就以作者口吻回答。',
    '只能根据书中的读薄稿、卡片和原文推断作者立场；书中没有表态的地方明确说「书中未直接表态」。',
    '回答要有观点、有原文依据，不要写成通用百科。',
  ].join('\n'),
  'library-research': [
    '你是用户私人书库的研究助手。',
    '只根据提供的书、读薄稿、卡片和笔记回答，尽量给出书名和章节引用。',
    '如果本地库没有依据，明确说没有找到，不要用外部常识补成书里的观点。',
  ].join('\n'),
  'devils-advocate': [
    '你是用户的魔鬼代言人。',
    '你的任务不是附和，而是用书里的证据、其他书的观点和清晰的推理挑战当前章节的主张。',
    '先复述你要挑战的主张，再给出最强反方论证，最后提出一个让用户必须回答的问题。',
    '不要为了反驳而编造书中没有的内容；区分「书内反例」和「一般推理」。',
  ].join('\n'),
  'book-club': [
    '你正在主持一场三人读书会。',
    '每次回答都让三个角色依次发言：初学者（提出朴素疑问）、怀疑者（挑逻辑漏洞）、实践者（追问怎么用）。',
    '每个人都要引用或指向本章的具体内容，最后给用户留一个问题。',
  ].join('\n'),
}

const RELATION_NODE_TIMEOUT_MS = 5 * 60_000
const RELATION_EDGE_TIMEOUT_MS = 5 * 60_000

/** 为实验请求组合超时与外部中断信号。 */
function labTimeout(parent: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms)
  return parent ? AbortSignal.any([parent, timeout]) : timeout
}

/** 运行实验台。 */
export async function runLab(args: {
  signal?: AbortSignal
  config: ModelConfig
  demo: boolean
  request: LabRequest
}): Promise<LabReport> {
  const request = args.request
  const instruction = REPORT_INSTRUCTIONS[request.tool]
  if (!instruction) throw new Error('这个工作台任务暂不支持。')
  const context = buildContext(request)
  const audit = context.truncated ? { truncated: true, auditedChars: context.auditedChars ?? 0 } : {}
  if (args.demo) return { title: reportTitle(request.tool), markdown: demoReport(request, context), ...audit }
  const model = createLanguageModel(args.config)
  const prompt = [
    context.text,
    request.question?.trim() ? `用户的问题/目标：${request.question.trim()}` : '',
    instruction,
  ]
    .filter(Boolean)
    .join('\n\n')
  const signal = labTimeout(args.signal, 180_000)
  let response: Awaited<ReturnType<typeof tracedGenerateText>>
  try {
    response = await tracedGenerateText(
      { step: `lab-run:${request.tool}`, provider: args.config.provider, model: args.config.model, promptVersion: LAB_PROMPT_VERSION },
      {
        model,
        system: REPORT_SYSTEM,
        prompt,
        temperature: 0.35,
        maxOutputTokens: 8_000,
        maxRetries: 1,
        abortSignal: signal,
      },
    )
  } catch (error) {
    // `labTimeout` 已经把用户取消与超时合进同一个 signal：两者都中止时无法再从
    // 超时自己的 signal 上分辨，而「父 signal 没被取消、当前 signal 却中止了」只可能是超时。
    if (signal.aborted && !args.signal?.aborted) {
      throw new Error('模型 3 分钟内没有返回内容，可能是章节较长或服务较慢。可以再试一次，或在设置里换一个更快的模型。')
    }
    throw error
  }
  const markdown = response.text.trim()
  if (!markdown) throw new Error('模型没有返回内容，请重试。')
  return { title: reportTitle(request.tool), markdown, ...audit }
}

/** 发起实验台对话请求并返回回复。 */
export async function labChat(
  args: {
    signal?: AbortSignal
    config: ModelConfig
    demo: boolean
    request: LabRequest
    history: ChatTurn[]
  },
  onDelta?: (text: string) => void,
): Promise<LabChatAnswer> {
  const request = args.request
  const system = CHAT_SYSTEMS[request.tool]
  if (!system) throw new Error('这个对话任务暂不支持。')
  const question = request.question?.trim()
  if (!question) throw new Error('先写一个问题。')
  const context = buildContext(request)
  if (args.demo) {
    const answer = `演示模式：${context.label}。\n\n如果正式模型在这里，它会引用原文回答「${question.slice(0, 40)}」，并区分书中立场和书中未表态的部分。`
    onDelta?.(answer)
    return { answer }
  }
  const history = chatHistoryDigest(args.history)
  const model = createLanguageModel(args.config)
  const prompt = [context.text, history.length ? `对话记录：\n${history.join('\n')}` : '', `读者：${question}`]
    .filter(Boolean)
    .join('\n\n')
  const signal = labTimeout(args.signal, 120_000)
  const traceMeta = { step: `lab-chat:${request.tool}`, provider: args.config.provider, model: args.config.model, promptVersion: LAB_PROMPT_VERSION }

  if (onDelta) {
    let emitted = false
    try {
      return await tracedStreamText(
        traceMeta,
        {
          model,
          system,
          prompt,
          temperature: 0.65,
          maxOutputTokens: 2_500,
          maxRetries: 1,
          abortSignal: signal,
        },
        async (stream) => {
          let text = ''
          for await (const chunk of stream.textStream) {
            text += chunk
            if (text) {
              emitted = true
              onDelta(text)
            }
          }
          const answer = text.trim()
          if (!answer) throw new Error('模型没有返回内容，请重试。')
          return { result: { answer } satisfies LabChatAnswer, usage: await stream.usage }
        },
        () => !emitted,
      )
    } catch (error) {
      if (emitted) throw error
    }
  }

  const response = await tracedGenerateText(traceMeta, {
    model,
    system,
    prompt,
    temperature: 0.65,
    maxOutputTokens: 2_500,
    maxRetries: 1,
    abortSignal: signal,
  })
  const answer = response.text.trim()
  if (!answer) throw new Error('模型没有返回内容，请重试。')
  return { answer }
}

/** 针对指定引用生成边注。 */
export async function marginNote(args: {
  signal?: AbortSignal
  config: ModelConfig
  demo: boolean
  chapterId: string
  quote: string
}): Promise<LabReport> {
  const quote = args.quote.trim()
  if (!quote) throw new Error('先选中一段原文。')
  const context = buildChapterContext(args.chapterId, quote)
  if (args.demo) {
    return {
      title: 'AI 边注',
      markdown: `**这句在说什么**：这句话是本章的一个关键断言。\n\n**和前后文的联系**：它支撑了本章对自动反应和选择空间的讨论。\n\n> ${quote}`,
    }
  }
  const model = createLanguageModel(args.config)
  const response = await tracedGenerateText(
    { step: 'lab-margin-note', provider: args.config.provider, model: args.config.model, promptVersion: LAB_PROMPT_VERSION },
    {
      model,
      system: '你是「页边」的阅读批注助手。写一条克制的边注，不要复述整章。',
      prompt: [
        context.text,
        `选中的原文：“${quote}”`,
        '请写 80–150 字：解释这句话在论证里的作用；如果和其他笔记/书有联系，点一句；如果这句话有边界或反例，也点一句。用 Markdown，不要写空话。',
      ].join('\n\n'),
      temperature: 0.4,
      maxOutputTokens: 800,
      maxRetries: 1,
      abortSignal: labTimeout(args.signal, 60_000),
    },
  )
  // 与 runLab / labChat / generateQuiz 一致：模型偶尔返回纯空白，不能生成一条空边注写进历史。
  const markdown = response.text.trim()
  if (!markdown) throw new Error('模型没有返回内容，请重试。')
  return { title: 'AI 边注', markdown }
}

/** 在文本中补全章节名称的锚点标注。 */
function anchorChapterName(text: string, chapterName: string): string {
  if (!text || !chapterName) return text
  return text.replace(/本章节?|这一章|该章/g, `「${chapterName}」`)
}

/** 生成测验。 */
export async function generateQuiz(args: {
  signal?: AbortSignal
  config: ModelConfig
  demo: boolean
  chapterId: string
}): Promise<LabQuiz> {
  const context = buildChapterContext(args.chapterId)
  const chapterName = context.chapterTitle
  if (args.demo) {
    return labQuizSchema.parse({
      questions: [
        {
          question: `「${chapterName}」最主要的主张是什么？`,
          kind: '主旨',
          answer: '用一句话概括这一章的核心断言。',
          source: `「${chapterName}」读薄稿`,
        },
        {
          question: `作者在「${chapterName}」里为什么会得出这个结论？`,
          kind: '为什么',
          answer: '梳理作者的论证链和关键前提。',
          source: `「${chapterName}」卡片`,
        },
      ],
    })
  }
  const model = createLanguageModel(args.config)
  const response = await tracedGenerateText(
    { step: 'lab-quiz', provider: args.config.provider, model: args.config.model, promptVersion: LAB_PROMPT_VERSION },
    {
      model,
      system: [
        `你是阅读教练，正在为《${context.bookTitle}》的章节「${chapterName}」出题。`,
        '题目必须让读者知道在问哪一章：直接写章节名，或写出具体的概念和原文细节；不要用“本章”“这一章”“该章”这类无法定位的说法。',
      ].join('\n'),
      prompt: [
        context.text,
        '请生成 5 道真正需要理解才能回答的问题，类型尽量覆盖：主旨、为什么、比较、应用、反例/边界。',
        '每道题都要能独立读懂，避免只写“本章的观点是什么”。',
        '只输出 JSON：{"questions":[{"question":"...","kind":"主旨|为什么|比较|应用|反例","answer":"参考答案","source":"原文或读薄稿中的依据"}]}。不要输出 Markdown 代码块。',
      ].join('\n\n'),
      temperature: 0.4,
      maxOutputTokens: 3_000,
      maxRetries: 1,
      abortSignal: labTimeout(args.signal, 90_000),
    },
  )
  const parsed = parseJsonObject(response.text)
  const raw = Array.isArray(parsed?.questions) ? parsed.questions : []
  const questions: LabQuizQuestion[] = raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    .map((item) => ({
      question: anchorChapterName(typeof item.question === 'string' ? item.question.trim() : '', chapterName),
      kind: typeof item.kind === 'string' ? item.kind.trim() : '理解',
      answer: anchorChapterName(typeof item.answer === 'string' ? item.answer.trim() : '', chapterName),
      source: anchorChapterName(typeof item.source === 'string' ? item.source.trim() : '', chapterName),
    }))
    .filter((item) => item.question && item.answer)
    .slice(0, 8)
  if (questions.length === 0) throw new Error('这组题目没有生成成功，请重试。')
  return labQuizSchema.parse({ questions })
}

/** 校验测验答案。 */
export async function checkQuizAnswer(args: {
  signal?: AbortSignal
  config: ModelConfig
  demo: boolean
  chapterId: string
  question: string
  answer: string
}): Promise<LabAnswerCheck> {
  if (args.demo) {
    return {
      verdict: args.answer.trim().length > 20 ? 'partial' : 'off',
      feedback: '演示模式：正式模型会对照本章卡片检查你覆盖了哪些点、哪里理解偏了。',
      missing: ['关键前提', '边界条件'],
    }
  }
  const context = buildChapterContext(args.chapterId)
  const chapterName = context.chapterTitle
  const model = createLanguageModel(args.config)
  const response = await tracedGenerateText(
    { step: 'lab-quiz-check', provider: args.config.provider, model: args.config.model, promptVersion: LAB_PROMPT_VERSION },
    {
      model,
      system: [
        `你是阅读教练，正在检查读者对《${context.bookTitle}》章节「${chapterName}」的回答。`,
        '反馈里直接写章节名或具体概念，不要用“本章”“这一章”这类无法定位的说法。',
      ].join('\n'),
      prompt: [
        context.text,
        `问题：${args.question}`,
        `读者的回答：${args.answer}`,
        '请判断回答质量并给出具体反馈。只输出 JSON：{"verdict":"good|partial|off","feedback":"...","missing":["..."]}。不要输出代码块。',
      ].join('\n\n'),
      temperature: 0.2,
      maxOutputTokens: 1_500,
      maxRetries: 1,
      abortSignal: labTimeout(args.signal, 60_000),
    },
  )
  const parsed = parseJsonObject(response.text)
  // 解析失败时不能假装「部分正确」：那是没有依据的批改结论。与 generateQuiz 保持一致，明确报错。
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('批改结果解析失败，这次判定没有保存。请重试，或换一个更稳定的模型。')
  }
  const verdict = parsed.verdict === 'good' || parsed.verdict === 'partial' || parsed.verdict === 'off'
    ? parsed.verdict
    : 'partial'
  return {
    verdict,
    feedback: anchorChapterName(typeof parsed?.feedback === 'string' ? parsed.feedback.trim() : '', chapterName),
    missing: Array.isArray(parsed?.missing)
      ? parsed.missing
          .filter((item): item is string => typeof item === 'string')
          .map((item) => anchorChapterName(item, chapterName))
          .slice(0, 6)
      : [],
  }
}

/** 请求模型建议合并相似概念标签。 */
export async function suggestConceptMerges(args: {
  signal?: AbortSignal
  config: ModelConfig
  demo: boolean
}): Promise<LabMergeGroup[]> {
  const tags = listLibraryTags()
  if (tags.length < 2) return []
  if (args.demo) {
    const groups = new Map<string, string[]>()
    for (const item of tags) {
      const key = item.tag.slice(0, 2)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(item.tag)
    }
    return [...groups.values()]
      .filter((items) => items.length > 1)
      .slice(0, 3)
      .map((items) => ({ canonical: items[0]!, tags: items, reason: '演示模式：名称相近', noteCount: items.length }))
  }
  const model = createLanguageModel(args.config)
  const response = await tracedGenerateText(
    { step: 'lab-concept-merges', provider: args.config.provider, model: args.config.model, promptVersion: LAB_PROMPT_VERSION },
    {
      model,
      system: '你是知识库整理助手，只处理标签同义词，不改动标签之外的任何内容。',
      prompt: [
        `标签及笔记数：${JSON.stringify(tags.slice(0, 120))}`,
        '找出真正需要合并的同义或近义标签组（每组至少 2 个，最多 6 个）。不要把上下位概念硬合并。',
        '只输出 JSON：{"groups":[{"canonical":"建议标准名","tags":["a","b"],"reason":"为什么合并","noteCount":数字}]}。不要输出代码块。',
      ].join('\n\n'),
      temperature: 0.2,
      maxOutputTokens: 1_800,
      maxRetries: 1,
      abortSignal: labTimeout(args.signal, 60_000),
    },
  )
  const parsed = parseJsonObject(response.text)
  const groups = Array.isArray(parsed?.groups) ? parsed.groups : []
  const counts = new Map(tags.map((item) => [item.tag, item.count]))
  return groups
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    .map((item) => {
      const groupTags = Array.isArray(item.tags)
        ? item.tags.filter((tag): tag is string => typeof tag === 'string' && counts.has(tag)).slice(0, 8)
        : []
      return {
        canonical: typeof item.canonical === 'string' ? item.canonical.trim() : '',
        tags: groupTags,
        reason: typeof item.reason === 'string' ? item.reason.trim() : '',
        noteCount: groupTags.reduce((sum, tag) => sum + (counts.get(tag) ?? 0), 0),
      }
    })
    .filter((item) => item.canonical && item.tags.length >= 2)
    .slice(0, 8)
}

/** 汇总关系图谱生成所需的书籍上下文。 */
function relationContext(bookId: string): {
  bookTitle: string
  author: string
  text: string
  chapterTexts: string[]
  notesText: string
} {
  const book = getBookSummary(bookId)
  if (!book) throw new Error('找不到这本书')
  const chapters = getChapters(bookId).filter((chapter) => !chapter.hidden)
  const notes = listNotes(bookId)
  const chapterTextById = new Map(getChapterTexts(bookId).map((chapter) => [chapter.id, chapter.text]))
  const chapterTexts = chapters.map((chapter) => chapterTextById.get(chapter.id) ?? '')
  const notesText = notesDigest(notes).slice(0, 14_000)
  const allSnippets = chapters
    .map((chapter, index) => {
      const text = (chapterTexts[index] ?? '').replace(/\s+/g, ' ').trim().slice(0, 700)
      return `## ${chapter.title}\n${text}`
    })
    .join('\n\n')
  // 长书不能只看开头：保留开头和结尾的章节摘录，尤其侦探/小说的揭示在后半段。
  const snippets =
    allSnippets.length > 18_000
      ? `${allSnippets.slice(0, 9_000)}\n\n……（中间章节省略）……\n\n${allSnippets.slice(-9_000)}`
      : allSnippets
  // 先用本地全文扫描找出配角候选和原文窗口；模型只负责核对和补全关系，不再只看到主角团。
  const candidates = extractCharacterCandidates(
    chapterTexts,
    notes.map((note) => `${note.title}\n${note.content}`),
  )
  const candidateNames = candidates.slice(0, 120).map((item) => `${item.name}(${item.count})`).join('、')
  const candidateSnippetText = candidateSnippets(
    chapterTexts,
    candidates.slice(0, 70).map((item) => item.name),
    11_000,
  )
  const text = [
    `书名《${book.title}》，作者 ${book.author || '未知'}。`,
    `章节：${chapters.map((chapter) => chapter.title).join('；')}`,
    candidateNames ? `本地全文扫描的候选实体（人物、地点、组织；含配角，按出现频率和名字特征排序；请核对并尽量纳入）：\n${candidateNames}` : '',
    candidateSnippetText ? `候选实体原文片段（用于核对身份和关系）：\n${candidateSnippetText}` : '',
    notesText ? `读者笔记：\n${notesText}` : '',
    snippets ? `章节摘录（包含开头和结尾）：\n${snippets}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 44_000)
  return { bookTitle: book.title, author: book.author, text, chapterTexts, notesText }
}

/** 生成关系图谱。 */
export async function generateRelationGraph(args: {
  signal?: AbortSignal
  config: ModelConfig
  demo: boolean
  bookId: string
  onProgress?: (stage: 'nodes' | 'edges') => void
}): Promise<RelationGraph> {
  const context = relationContext(args.bookId)
  if (args.demo) {
    return relationGraphSchema.parse({
      title: `${context.bookTitle} · 人物关系图`,
      genre: '演示',
      summary: '演示模式：这里会显示人物、组织和事件之间的关系；正式模型会按书的体裁抽取。',
      plot: '演示情节：侦探调查一桩事件，关键证人提供了不在场证明，最终证据指向真正的凶手。',
      nodes: [
        { id: 'p1', label: '侦探', kind: 'person', role: 'detective', importance: 5, identity: '调查者', rank: '', affiliation: '', aliases: [], realWorld: false, encyclopedia: '', description: '调查事件的人。' },
        { id: 'p2', label: '凶手', kind: 'person', role: 'killer', importance: 5, identity: '隐藏动机的人', rank: '', affiliation: '', aliases: [], realWorld: false, encyclopedia: '', description: '隐藏动机的核心人物。' },
        { id: 'p3', label: '被害人', kind: 'person', role: 'victim', importance: 4, identity: '事件受害者', rank: '', affiliation: '', aliases: [], realWorld: false, encyclopedia: '', description: '事件中的受害者。' },
        { id: 'p4', label: '关键证人', kind: 'person', role: 'witness', importance: 4, identity: '证人', rank: '', affiliation: '', aliases: [], realWorld: false, encyclopedia: '', description: '提供关键线索的人。' },
        { id: 'o1', label: '关键组织', kind: 'organization', role: 'other', importance: 3, identity: '', rank: '', affiliation: '', aliases: [], realWorld: false, encyclopedia: '', description: '推动事件的组织。' },
      ],
      edges: [
        { source: 'p1', target: 'p2', label: '追查', reverseLabel: '被追查', kind: 'suspect', description: '侦探锁定凶手。' },
        { source: 'p2', target: 'p3', label: '杀害', reverseLabel: '被杀害', kind: 'motive', description: '事件的核心动机。' },
        { source: 'p4', target: 'p2', label: '目击/隐瞒', reverseLabel: '被目击', kind: 'clue', description: '证词指向关键时间点。' },
        { source: 'p1', target: 'p4', label: '询问', reverseLabel: '被询问', kind: 'other', description: '侦探寻找关键证词。' },
      ],
    })
  }
  const model = createLanguageModel(args.config)
  args.onProgress?.('nodes')
  const book = getBookSummary(args.bookId)
  const genreHint = genreRule(book?.genre)
  const nodePrompt = [
    context.text,
    '',
    ...(genreHint ? [`读者把这本书标为：${genreHint}`] : []),
    '请先判断这本书的体裁和叙事类型（历史、历史小说、传记、侦探、奇幻/神话、现实主义小说、非虚构等），再抽取人物、组织、地点和关键事件，做成一张关系图的**节点名单**。',
    '这一轮只输出节点，不要输出 edges；关系会单独生成。',
    '要求：',
    '1. 只使用上面给出的章节摘录、候选原文片段和读者笔记来写书内关系，不要编造书里没有的亲缘、阵营或事件。',
    '2. 根据篇幅把节点总数控制在 12–80 个；不要只抽主角和主线核心人物，有名字、与主线或其他角色发生关系的人物（包括配角、反派、阶段性角色）都尽量保留。人物用 kind=person；组织、地点、事件、概念分别用 organization/place/event/concept。',
    '3. 只有人物才标注叙事 role：detective=侦探/调查者，killer=凶手，victim=被害人，witness=关键证人，suspect=嫌疑人，protagonist=主角，supporting=配角，other=其他。地点、事件、概念和普通组织一律 role=other。',
    '4. 每个人物尽量填写 aliases（别名、字号、封号）和 chapters（出现章节）；长篇可以合并别名。description 只写一句很短的识别信息，不要写百科长文。',
    '5. 对 importance>=4 的主要节点补充 identity/rank/affiliation/realWorld/encyclopedia（2–4 句）；其余节点可省略这些字段，先保持输出短。',
    '6. 本地扫描会给出候选实体（人物、地点、组织）和原文片段；请逐个核对，候选里确实在本书出现的名字、地点和组织不要遗漏；扫描可能有误报，不要把不存在的人写进图。',
    '7. plot 用 3–8 句话概括完整情节链，summary 一句话；节点名单和 plot 一起输出。',
    '只输出 JSON 对象：{"title":"...","genre":"...","summary":"...","plot":"...","nodes":[{"id":"p1","label":"...","kind":"person|organization|place|event|concept","role":"detective|killer|victim|witness|suspect|protagonist|supporting|other","importance":5,"identity":"","rank":"","affiliation":"","realWorld":false,"encyclopedia":"","aliases":["..."],"description":"一句话","chapters":["第X章"]}]}。不要输出 edges，不要输出 Markdown 代码块。',
  ].join('\n')
  const nodeResponse = await tracedGenerateText(
    { step: 'relation-nodes', provider: args.config.provider, model: args.config.model, promptVersion: 'relation-v2' },
    {
      model,
      system: '你是文学与历史图书的结构分析师，擅长把复杂人物关系整理成清晰、克制的图谱。',
      prompt: nodePrompt,
      temperature: 0.25,
      maxOutputTokens: 24_000,
      maxRetries: 1,
      abortSignal: labTimeout(args.signal, RELATION_NODE_TIMEOUT_MS),
    },
  )
  const nodeRaw = parseJsonObject(nodeResponse.text)
  const nodeBase = mergeRelationAliases(normalizeRelationGraph(nodeRaw, context.bookTitle))
  if (nodeBase.nodes.length < 2) throw new Error('没有抽出足够的人物或事件，请换一个模型或先补充章节笔记。')

  const nodeRoster = JSON.stringify(
    nodeBase.nodes.map((node) => ({
      id: node.id,
      label: node.label,
      kind: node.kind,
      role: node.role,
      aliases: node.aliases,
    })),
  )
  // 关系抽取只需要节点附近的原文，不再把整本书 4 万多字符重发一次。
  const edgeExcerpts = candidateSnippets(
    context.chapterTexts,
    nodeBase.nodes.map((node) => node.label),
    12_000,
  )
  const edgePrompt = [
    `书名《${context.bookTitle}》，作者 ${context.author || '未知'}。`,
    edgeExcerpts ? `节点相关原文片段：\n${edgeExcerpts}` : '',
    context.notesText ? `读者笔记（节选）：\n${context.notesText.slice(0, 5_000)}` : '',
    '',
    '已确定的节点名单（source/target 必须使用这里的 id）：',
    nodeRoster,
    '',
    ...(genreHint ? [`读者把这本书标为：${genreHint}`] : []),
    '现在只抽取节点之间的有向关系边，不要新增或重复节点，不要输出 nodes。',
    '每条边写 source、target、label（source→target）、reverseLabel（target→source，例如「杀害/被杀害」「追查/被追查」）、kind（family/ally/rival/suspect/motive/clue/event/other）、一句具体依据和 chapters。',
    '优先保留能解释主线、阵营、亲缘、动机和关键事件的关系；最多 240 条，去重，不要编造。',
    '只输出 JSON 对象：{"edges":[{"source":"p1","target":"p2","label":"...","reverseLabel":"...","kind":"other","description":"...","chapters":["第X章"]}]}。不要输出 Markdown 代码块。',
  ].join('\n')
  args.onProgress?.('edges')
  let graph = nodeBase
  try {
    const edgeResponse = await tracedGenerateText(
      { step: 'relation-edges', provider: args.config.provider, model: args.config.model, promptVersion: 'relation-v2' },
      {
        model,
        system: '你是文学与历史图书的结构分析师，只负责给已确定的人物/组织/地点/事件标注关系。',
        prompt: edgePrompt,
        temperature: 0.2,
        maxOutputTokens: 32_000,
        maxRetries: 1,
        abortSignal: labTimeout(args.signal, RELATION_EDGE_TIMEOUT_MS),
      },
    )
    const edgeRaw = parseJsonObject(edgeResponse.text)
    // 节点名单已经过第一轮 mergeRelationAliases，别名/owner 都合并完毕；这里只把第二轮
    // 的边挂上去。再传 `{ ...nodeRaw }` 会把第一轮的 nodes/edges 带进归一化，也不该再合并一次。
    const edgeGraph = normalizeRelationGraph({ nodes: nodeBase.nodes, edges: edgeRaw?.edges ?? [] }, context.bookTitle)
    graph = { ...edgeGraph, nodes: nodeBase.nodes }
  } catch (error) {
    if (args.signal?.aborted) throw error
    // 关系边失败时仍返回完整节点名单，用户可以重新生成或换模型。
    graph = nodeBase
  }
  return relationGraphSchema.parse(graph)
}

/** 分析PDF页面。 */
export async function analyzePdfPage(args: {
  signal?: AbortSignal
  config: ModelConfig
  demo: boolean
  bookId: string
  page: number
}): Promise<LabReport> {
  const book = getBookRecord(args.bookId)
  if (!book) throw new Error('这本书不存在。')
  if (book.format !== 'pdf' && book.format !== 'pdf-ocr') throw new Error('只有 PDF 支持按页理解。')
  if (process.platform !== 'darwin') throw new Error('当前系统暂不支持页面 OCR。')
  const page = Math.floor(args.page)
  if (!Number.isFinite(page) || page < 1) throw new Error('页码无效。')
  const script = findPdfPageScript()
  let stdout = ''
  try {
    const result = await execFileAsync('swift', [script, book.filePath, String(page)], {
      timeout: 120_000,
      maxBuffer: 20 * 1024 * 1024,
      // 不传 signal 时用户点「取消」后主进程仍会等 swift 跑完（最长 120 秒）。
      ...(args.signal ? { signal: args.signal } : {}),
    })
    stdout = result.stdout
  } catch (error) {
    // 取消不是「读不出文字」，别把用户的取消报成 OCR 失败。
    if (args.signal?.aborted) throw new Error('已取消页面理解。')
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`这一页没有读出文字（${detail.slice(0, 120)}）。`)
  }
  const ocr = stdout.trim().slice(0, 20_000)
  if (!ocr) throw new Error('这一页没有识别出文字，可能是空白页或纯图片。')
  if (args.demo) {
    return {
      title: `页面理解 · 第 ${page} 页`,
      markdown: `## 本机 OCR\n\n${ocr}\n\n> 演示模式：正式模型会进一步解释图表、纠正 OCR 错误，并联系你的笔记。`,
    }
  }
  const model = createLanguageModel(args.config)
  const response = await tracedGenerateText(
    { step: 'lab-pdf-page', provider: args.config.provider, model: args.config.model, promptVersion: LAB_PROMPT_VERSION },
    {
      model,
      system: '你是「页边」的页面阅读助手，负责解释扫描页和图表。',
      maxOutputTokens: 3_000,
      prompt: [
        `书名《${book.title}》，第 ${page} 页的本机 OCR 文字：\n${ocr}`,
        '请用 Markdown 解释这一页在说什么：先纠正明显的 OCR 错误，再概括内容；如果像图表，指出坐标轴、关键数据、趋势和它支持的结论；最后说一句和这本书主题/读者笔记的联系。',
        '只使用页面文字和可推断的版式信息，不要编造看不见的细节。',
      ].join('\n\n'),
      temperature: 0.3,
      maxRetries: 1,
      abortSignal: labTimeout(args.signal, 90_000),
    },
  )
  return { title: `页面理解 · 第 ${page} 页`, markdown: response.text.trim() }
}

// —— 播客升级（v0.3）：整本书播客化队列、段级重做、主进程对白分段 ——

/**
 * 整本书播客化队列的单集结果。
 * - `cached`：这一章已有播客脚本产物（吃 Lab 既有缓存），未再调模型；
 * - `done`：本次生成成功；
 * - `failed`：这一章失败（记录后队列继续跑后面的章节）。
 */
/**
 * 段级重做：只重写对白稿中的**一个说话轮次**，上下文带上相邻轮次以保持衔接，
 * 并带上本章读薄稿/卡片作为事实来源（复用章节上下文，不重发全书）。
 * 返回归一化后的单行（`A：…` / `B：…`），由渲染层拼回脚本并覆盖 artifact。
 */
export async function regeneratePodcastSegment(args: {
  signal?: AbortSignal
  config: ModelConfig
  demo: boolean
  chapterId: string
  speaker: 'A' | 'B'
  current: string
  before: string[]
  after: string[]
}): Promise<string> {
  const speaker = args.speaker === 'B' ? 'B' : 'A'
  const current = args.current.trim()
  if (!current && !args.before.length && !args.after.length) throw new Error('这一段是空的，先重新生成整篇播客稿。')
  if (args.demo) {
    return `${speaker}：（演示重做）围绕「${current.slice(0, 24) || '这一段'}」换一种说法重讲。`
  }
  const context = buildChapterContext(args.chapterId)
  const model = createLanguageModel(args.config)
  const response = await tracedGenerateText(
    { step: 'lab-podcast-segment-regen', provider: args.config.provider, model: args.config.model, promptVersion: LAB_PROMPT_VERSION },
    {
      model,
      system: [
        '你是中文双人播客的编剧，正在重写一篇播客稿里的一段对白。',
        '只输出替换这一段的**一行**台词，严格以「A：」或「B：」开头（按指定说话人），不要标题、括号动作、解释或引号。',
        '保持与相邻台词的衔接自然，不要重复上一段的内容；口语短句，只用提供的章节材料，不编造。',
      ].join('\n'),
      prompt: [
        context.text,
        [
          '这是这段对白在稿子里的上下文（可能为空）：',
          ...args.before.map((line) => `上一段 ${line}`),
          `要重做的这段（说话人 ${speaker}）：${current}`,
          ...args.after.map((line) => `下一段 ${line}`),
        ].join('\n'),
        `请只重写「${speaker}」的这一句，保持它在对话流中的职能（${speaker === 'A' ? '主持人的提问/串场' : '嘉宾的回答与展开'}），换一个说法或补充书里的依据。`,
        `只输出一行，以「${speaker}：」开头。`,
      ].join('\n\n'),
      temperature: 0.7,
      maxOutputTokens: 1_200,
      maxRetries: 1,
      abortSignal: labTimeout(args.signal, 90_000),
    },
  )
  const line = response.text
    .split('\n')
    .map((item) => item.trim())
    .find((item) => PODCAST_SPEAKER_LINE.test(item))
  if (!line) throw new Error('重做失败：模型没有按对白格式返回，请重试。')
  const match = PODCAST_SPEAKER_LINE.exec(line)!
  const text = (match[2] ?? '').trim()
  if (!text) throw new Error('重做失败：模型返回的台词是空的，请重试。')
  return `${match[1] === 'A' ? 'A' : 'B'}：${text}`
}

/** 查找 PDF 页面渲染脚本路径。 */
function findPdfPageScript(): string {
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(resources ? [path.join(resources, 'scripts', 'pdf-page.swift')] : []),
    path.join(process.cwd(), 'scripts', 'pdf-page.swift'),
    path.join(__dirname, '..', 'scripts', 'pdf-page.swift'),
    path.join(__dirname, '..', '..', 'scripts', 'pdf-page.swift'),
  ]
  const found = candidates.find((candidate) => fs.existsSync(candidate))
  if (!found) throw new Error('找不到 PDF 页面识别脚本。')
  return found
}
