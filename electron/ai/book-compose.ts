import { cleanSection, cleanArticle, normalizeArticle, extractTitle, fallbackTitle, fallbackSection, demoCompose, linkedController } from './book-compose-utils.js'
import {
  ALIGN_MAX_CHARS,
  ALIGN_SIZE_MAX,
  ALIGN_SIZE_MIN,
  BATCH_CHARS,
  COMPOSE_PROMPT_VERSION,
  DE_AI_RULES,
  REQUEST_TIMEOUT_MS,
  SINGLE_PASS_CHARS,
  THEME_REORG_RULE,
  composeCacheKey,
  composeConcurrency,
  finalEditorChars,
  lengthRule,
  outputTarget,
  readComposeCache,
  splitFrameOutput,
  stripAuditScaffold,
  voiceRule,
  writeComposeCache } from './book-compose-utils.js'










import type {
  BookComposeQualityResult,
  ComposeArgs,
  ComposeDegradedStep,
  ComposeQuality,
  ComposeQuoteCheck,
  ComposeSource } from './book-compose-utils.js'


export {
  ALIGN_MAX_CHARS,
  ALIGN_SIZE_MAX,
  ALIGN_SIZE_MIN,
  AUDIT_LEAD,
  BATCH_CHARS,
  COMPOSE_CACHE_MAX_FILES,
  COMPOSE_CACHE_TMP_TTL_MS,
  COMPOSE_CACHE_TTL_MS,
  COMPOSE_PROMPT_VERSION,
  DE_AI_RULES,
  END_MARKER,
  REQUEST_TIMEOUT_MS,
  SINGLE_PASS_CHARS,
  TAIL_FALLBACK_LINES,
  THEME_REORG_RULE,
  VOICE_RULES,
  composeCacheKey,
  composeConcurrency,
  finalEditorChars,
  isUsableCacheValue,
  lengthRule,
  outputTarget,
  pruneComposeCache,
  readComposeCache,
  splitFrameOutput,
  stripAuditScaffold,
  voiceRule,
  writeComposeCache,
} from './book-compose-utils.js'
export type {
  BookComposeQualityResult,
  ComposeArgs,
  ComposeDegradedStep,
  ComposeQuality,
  ComposeQuoteCheck,
  ComposeSource,
  FrameOutput,
} from './book-compose-utils.js'














import type { 
  TokenUsage } from '../../shared/types.js'






import { genreRule } from './genre.js'
import { recordUsage } from './token-usage.js'
import { createLanguageModel, isMissingApiKey, nonThinkingProviderOptions } from './provider.js'
import { tracedGenerateText } from './trace.js'

/**
 * `compose-v5` 的长文框架（`frameLongBook`）在模型没写对结尾分隔符时会把结尾整段丢掉，
 * 并把「丢过结尾」的结果写进缓存。修好之后必须让旧缓存全部作废，否则同一本书重跑
 * 还是命中那份缺结尾的旧结果，修复等于没生效。批次/终审的提示词也一起换代。
 *
 * `compose-v7`（Wave B「连贯性」）：多批次成稿新增「全书提纲+术语表」前置调用
 * （注入每批 prompt）与批后轻量对齐 pass（对齐输出长度异常时回退原批拼装）。
 * 提纲/批次/对齐的提示词换代，旧的按批缓存同样作废。
 */
export async function composeBook(args: ComposeArgs): Promise<BookComposeQualityResult> {
  const startedAt = Date.now()
  // 先剥掉读薄稿里混入的审计套话，再判断有没有正文：失败批次回退原文（`fallbackSection`）
  // 走的也是这份 `sources`，所以套话不会从兜底路径漏进成稿。
  const sources = args.sources
    .filter((source) => source.content.trim().length > 0)
    .map((source) => ({ ...source, content: stripAuditScaffold(source.content) }))
    .filter((source) => source.content.trim().length > 0)
  if (sources.length === 0) throw new Error('这本书还没有读薄稿。先给章节生成笔记，再来合并。')
  // 下游的 `finalEdit`/`frameLongBook` 会直接读 `args.sources`（提纲、缓存键、字数汇总），
  // 不把剥离后的版本回填进去，审计套话就会从「章节提纲」漏进成稿的导语里。
  args.sources = sources

  /** 顺序无关地收集降级环节，最后按批次序号排序，保证同一本书的提示文案稳定。 */
  const degradedBatches = new Map<number, ComposeDegradedStep>()
  const degradedSteps: ComposeDegradedStep[] = []

  const sourceChars = sources.reduce((sum, source) => sum + source.content.length, 0)
  args.onProgress({
    stage: 'collect',
    done: sources.length,
    total: sources.length,
    message: `收齐 ${sources.length} 章读薄稿，共 ${sourceChars.toLocaleString()} 字`,
  })

  if (args.demo) {
    const result = demoCompose(args, sources, sourceChars, startedAt)
    return result
  }
  if (isMissingApiKey(args.config)) {
    throw new Error('还没有配置 API Key，无法合并整本书。')
  }

  const model = createLanguageModel(args.config)
  const usage: TokenUsage = args.usage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  args.usage = usage
  let draft = ''
  const editorChars = finalEditorChars(args.mode)
  // 之前这里有个 `fastTrack`（mode === 'fast' && sourceChars <= editorChars）：快速档的
  // finalEditorChars 正好等于 SINGLE_PASS_CHARS，条件恒假，属于死逻辑，已删除。
  if (sourceChars <= SINGLE_PASS_CHARS) {
    // 小书不拆批：直接让终审在一次请求里完成合并和压缩，省掉多轮调用。
    draft = sourceDraft(sources)
    args.onProgress({
      stage: 'rewrite',
      done: 1,
      total: 1,
      message: '读薄稿规模适合单次终审，跳过分组改写',
    })
  } else {
    const batches = splitBatches(sources)
    // Wave B「统稿」第一步：一次轻量的全书提纲+术语表调用，注入每个批次的 prompt。
    args.onProgress({
      stage: 'rewrite',
      done: 0,
      total: batches.length,
      message: '正在拟定全书提纲与术语表',
    })
    const blueprint = await composeBlueprint(model, args)
    const sections: string[] = new Array(batches.length).fill('')
    const workers = Math.min(composeConcurrency(args.mode), batches.length)
    let nextBatch = 0
    let rewritten = 0
    args.onProgress({
      stage: 'rewrite',
      done: 0,
      total: batches.length,
      message: `正在整理 ${batches.length} 组章节（${workers} 组并发）`,
    })
    // 一个 worker 中止时，兄弟 worker 还在发请求（继续计费、继续上报进度）。
    // 这里用内部 controller 把失败扩散出去，让所有在飞请求同时停下。
    const poolAbort = new AbortController()
    const anySignal = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any
    const poolSignal = anySignal ? anySignal([args.signal, poolAbort.signal]) : args.signal
    const poolArgs: typeof args = { ...args, signal: poolSignal }
    /** 并发工作循环：领取批次并请求模型生成正文。 */
    const worker = async (): Promise<void> => {
      while (true) {
        const index = nextBatch++
        if (index >= batches.length) return
        if (poolSignal.aborted) throw new Error('合并已取消')
        const batch = batches[index]!
        try {
          sections[index] = await rewriteBatch(model, poolArgs, batch, blueprint)
        } catch (error) {
          // 取消（用户取消或兄弟 worker 失败）时不要退回原文，否则错误会被 fallback 吞掉。
          if (poolSignal.aborted) throw error
          // 单批失败时退回到原始读薄稿，保证整本还能成稿。
          // 回退必须留痕：否则成稿里混着没整理过的读薄稿片段，界面上却显示「生成成功」。
          sections[index] = fallbackSection(batch)
          degradedBatches.set(index, {
            stage: 'rewrite-batch',
            message: `第 ${index + 1} 组章节改写失败，已原样回退读薄稿`,
            titles: batch.map((source) => source.title),
          })
        }
        rewritten++
        args.onProgress({
          stage: 'rewrite',
          done: rewritten,
          total: batches.length,
          message: `正在整理第 ${rewritten}/${batches.length} 组章节`,
        })
      }
    }
    const settled = await Promise.allSettled(
      Array.from({ length: workers }, () =>
        worker().catch((error: unknown) => {
          poolAbort.abort()
          throw error
        }),
      ),
    )
    const failure = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected')
    if (failure) throw failure.reason
    draft = sections.filter(Boolean).join('\n\n').trim()
    // Wave B「统稿」第二步：批数 >1 时做一次轻量对齐 pass（术语/人称/时态），
    // 输出大幅缩涨则回退原批拼装并留痕；单批成稿没有跨批不一致问题，跳过。
    if (batches.length > 1 && draft) {
      args.onProgress({
        stage: 'rewrite',
        done: batches.length,
        total: batches.length,
        message: '正在做全书一致性对齐（术语/人称/时态）',
      })
      const aligned = await alignPass(model, poolArgs, draft)
      if (aligned.degraded) degradedSteps.push(aligned.degraded)
      draft = aligned.markdown
    }
  }
  if (!draft) throw new Error('没有可合并的正文，请重试或换一个模型。')

  const useFinalEditor = draft.length <= editorChars
  args.onProgress({
    stage: 'polish',
    done: 0,
    total: 1,
    message: useFinalEditor
      ? '正在终审全文、统一语气并补过渡'
      : '正文已整理好，正在补标题、导语和结尾',
  })
  let title = ''
  let markdown = ''
  const finalTarget = outputTarget(sourceChars, args.options.length)
  try {
    if (useFinalEditor) {
      const final = await finalEdit(model, args, draft, finalTarget)
      title = final.title
      markdown = final.markdown
    } else {
      const framed = await frameLongBook(model, args, draft)
      title = framed.title
      markdown = framed.markdown
      // 结尾分隔符没匹配上：结尾段落是按兜底规则归位的，读者看不出问题，但质量确实降了一档。
      if (framed.degraded) degradedSteps.push(framed.degraded)
    }
  } catch (error) {
    if (args.signal.aborted) throw error
    // 最后一次润色失败时仍然交付已整理好的分段稿，不把整次生成作废——但要留痕。
    title = fallbackTitle(args.bookTitle)
    markdown = `# ${title}\n\n${stripPromptPartLabels(draft)}`
    degradedSteps.push({
      stage: 'final-polish',
      message: useFinalEditor ? '终审润色失败，成稿直接使用分段整理稿' : '补写标题导语失败，成稿直接使用分段整理稿',
    })
  }

  args.onProgress({ stage: 'assemble', done: 1, total: 1, message: '正在组装成稿' })
  markdown = normalizeArticle(markdown)
  if (!markdown.trim()) throw new Error('合并结果为空，请重试或换一个模型。')

  for (const index of [...degradedBatches.keys()].sort((a, b) => a - b)) {
    const step = degradedBatches.get(index)
    if (step) degradedSteps.push(step)
  }
  // Wave B「成稿 evidence 回查」：扫成稿引号句，对照素材（读薄稿正文 + 卡片携带的
  // 已校验引文）做确定性核验——不调模型、不改正文，结果进 `quoteCheck` 元数据；
  // 有对不上的引文时同时留一条降级说明，让「引文可能非原文」在界面上可见。
  const quoteHaystacks = sources.flatMap((source) => [source.content, ...source.cards])
  const quoteCheck = checkComposeQuotes(markdown, quoteHaystacks)
  if (quoteCheck.checked > 0 && quoteCheck.unmatched.length > 0) {
    degradedSteps.push({
      stage: 'quote-check',
      message: `成稿有 ${quoteCheck.unmatched.length} 句引文在卡片原文与读薄稿里回查不到（共核验 ${quoteCheck.checked} 句）`,
    })
  }
  const quoteMeta: ComposeQuality = quoteCheck.checked > 0 ? { quoteCheck } : {}
  const quality: ComposeQuality =
    degradedSteps.length > 0
      ? { degraded: true, degradedReason: degradedSteps.map((step) => step.message).join('；'), degradedSteps, ...quoteMeta }
      : { degraded: false, ...quoteMeta }

  return {
    title,
    markdown,
    sourceChapters: sources.length,
    sourceChars,
    outputChars: markdown.length,
    durationMs: Date.now() - startedAt,
    usage: { ...usage },
    promptVersion: COMPOSE_PROMPT_VERSION,
    model: args.config.model,
    createdAt: new Date().toISOString(),
    options: args.options,
    ...quality,
  }
}

/** 提示词里给模型看的章节归属：`（属于「第二部」）`；输出用的标题不加。 */
function partLabel(source: ComposeSource): string {
  const part = typeof source.partTitle === 'string' ? source.partTitle.trim() : ''
  return part ? `（属于「${part}」）` : ''
}

/** 将成书来源拼装为带分节信息的提示词草稿。 */
function sourceDraft(sources: ComposeSource[]): string {
  return sources
    .map((source) => `## ${source.title}${partLabel(source)}\n\n${source.content.trim()}`)
    .join('\n\n')
}

/**
 * 单个章节超过一批的体积时按段落切开。
 * 旧实现只切「章节之间」，一个超长章节（PDF/微信读书导入的长章、读薄稿没生效的原始正文）
 * 会独占一个批次，把全文一次性塞进一次请求：token、费用与 `maxOutputTokens` 一起失控。
 */
function splitOversizedSource(source: ComposeSource): ComposeSource[] {
  if (source.content.length <= BATCH_CHARS) return [source]
  const parts: string[] = []
  let current = ''
  /** 将当前累积文本收尾为一批待处理片段。 */
  const flush = (): void => {
    if (current.trim()) parts.push(current)
    current = ''
  }
  for (const paragraph of source.content.split(/\n{2,}/)) {
    if (paragraph.length > BATCH_CHARS) {
      // 单段本身超长（没有分段结构的正文）：按硬长度切开，至少让每批有界。
      flush()
      for (let start = 0; start < paragraph.length; start += BATCH_CHARS) {
        parts.push(paragraph.slice(start, start + BATCH_CHARS))
      }
      continue
    }
    if (current.length > 0 && current.length + paragraph.length + 2 > BATCH_CHARS) flush()
    current = current.length > 0 ? `${current}\n\n${paragraph}` : paragraph
  }
  flush()
  if (parts.length <= 1) return [source]
  return parts.map((content, index) => ({
    title: index === 0 ? source.title : `${source.title}（续 ${index + 1}）`,
    content,
    // 分段后每段都要带上篇/部归属：否则「第二部」的续段在提示词里看起来像孤立章节。
    partTitle: source.partTitle,
    // 核心卡片只跟第一段走：每段都带上会让后面的分段为同一份卡片重复付费。
    cards: index === 0 ? source.cards : [],
  }))
}

/** 拆分批次。 */
function splitBatches(sources: ComposeSource[]): ComposeSource[][] {
  const batches: ComposeSource[][] = []
  let current: ComposeSource[] = []
  let size = 0
  for (const source of sources.flatMap(splitOversizedSource)) {
    if (current.length > 0 && size + source.content.length > BATCH_CHARS) {
      batches.push(current)
      current = []
      size = 0
    }
    current.push(source)
    size += source.content.length
  }
  if (current.length > 0) batches.push(current)
  return batches
}

/** 将批次内来源格式化为提示词文本块。 */
function sourceBlock(batch: ComposeSource[]): string {
  return batch
    .map((source) => {
      const cards = source.cards.length > 0 ? `\n核心卡片：${source.cards.join('；')}` : ''
      return `## 原章节：${source.title}${partLabel(source)}${cards}\n\n${source.content}`
    })
    .join('\n\n')
}

/**
 * Wave B「全书提纲 + 术语表」：多批次成稿在分批改写之前做一次轻量调用。
 * 输入只有各章标题与首段（每章 ≤120 字），输出 ≤1.8k token 的提纲与术语统一表，
 * 注入每个批次的 prompt——批次从此知道自己在整本书的位置，也共用同一套译名/称谓。
 * 提纲是增强件：失败返回空串，分批路径退回无提纲行为，绝不让成稿整体失败。
 */
async function composeBlueprint(
  model: ReturnType<typeof createLanguageModel>,
  args: ComposeArgs,
): Promise<string> {
  const outlineInput = args.sources
    .map((source) => {
      const part = typeof source.partTitle === 'string' && source.partTitle.trim() ? `${source.partTitle.trim()} / ` : ''
      const first = source.content.replace(/\s+/g, ' ').trim().slice(0, 120)
      return `- ${part}${source.title}：${first}`
    })
    .join('\n')
  const cacheKey = composeCacheKey({
    v: COMPOSE_PROMPT_VERSION,
    kind: 'blueprint',
    model: args.config.model,
    mode: args.mode ?? 'standard',
    book: args.bookTitle,
    genre: args.genre ?? null,
    options: args.options,
    outlineInput,
  })
  const cached = await readComposeCache<string>(args.cacheDir, cacheKey)
  if (cached) return cached
  const genreHint = genreRule(args.genre)
  const prompt = [
    `书名：《${args.bookTitle}》${args.author ? `，作者：${args.author}` : ''}`,
    ...(genreHint ? [genreHint] : []),
    `这本书的读薄稿将分批改写成一篇长文。下面是全部 ${args.sources.length} 章的标题与各章首段（截断）。`,
    '请给出：',
    '1. outline：全书主线提纲（≤400 字），说明各部分按什么主题顺序推进、每部分回答什么问题。',
    '2. terms：术语/专名/称谓统一表（≤20 条，每条一行，格式「常见写法→统一写法」；没有值得统一的就返回空数组）。',
    '只输出 JSON 对象：{"outline":"...","terms":["..."]}。不要输出 Markdown 代码块或解释。',
    '',
    outlineInput,
  ].join('\n')
  const providerOptions = nonThinkingProviderOptions(args.config)
  try {
    const controller = linkedController(args.signal, REQUEST_TIMEOUT_MS)
    let response: Awaited<ReturnType<typeof tracedGenerateText>>
    try {
      response = await tracedGenerateText(
        {
          step: 'compose-blueprint',
          provider: args.config.provider,
          model: args.config.model,
          promptVersion: COMPOSE_PROMPT_VERSION,
          timeoutMs: REQUEST_TIMEOUT_MS,
        },
        {
          model,
          system: '你是中文非虚构图书的资深策划编辑，擅长为长稿定主线、统一术语。',
          prompt,
          temperature: 0.3,
          maxOutputTokens: 1_800,
          maxRetries: 1,
          ...(providerOptions ? { providerOptions } : {}),
          abortSignal: controller.signal,
        },
      )
    } finally {
      controller.dispose()
    }
    recordUsage(args.usage, response.usage)
    const blueprint = formatBlueprint(response.text)
    if (blueprint) await writeComposeCache(args.cacheDir, cacheKey, blueprint)
    return blueprint
  } catch (error) {
    if (args.signal.aborted) throw error
    return ''
  }
}

/** 把提纲模型的 JSON 输出压成注入批次 prompt 的纯文本；解析失败返回空串。 */
export function formatBlueprint(raw: string): string {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return ''
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1))
  } catch {
    return ''
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return ''
  const record = parsed as Record<string, unknown>
  const outline = typeof record.outline === 'string' ? record.outline.replace(/\s+/g, ' ').trim().slice(0, 800) : ''
  const terms = Array.isArray(record.terms)
    ? record.terms.filter((term): term is string => typeof term === 'string' && term.trim().length > 0).slice(0, 20)
    : []
  const lines: string[] = []
  if (outline) lines.push(`全书提纲：${outline}`)
  if (terms.length > 0) lines.push(`术语统一表（各处写法必须一致）：${terms.join('；')}`)
  return lines.join('\n')
}

/**
 * Wave B「批后对齐 pass」：多批次拼装后的一次轻量全书一致性检查（术语、人称、时态、
 * 数字写法），要求模型只做最小改动。复用既有 integrity 思想：对齐输出若相对草稿
 * 大幅缩涨（×0.85 以下或 ×1.15 以上，说明模型在重写而不是对齐），整段回退原批拼装，
 * 并把这一环节记进降级元数据——读者拿到的仍是完整稿，只是少了跨批统一。
 */
async function alignPass(
  model: ReturnType<typeof createLanguageModel>,
  args: ComposeArgs,
  draft: string,
): Promise<{ markdown: string; degraded?: ComposeDegradedStep }> {
  /** 生成对齐失败后的回退草稿与降级说明。 */
  const rollback = (message: string): { markdown: string; degraded: ComposeDegradedStep } => ({
    markdown: draft,
    degraded: { stage: 'align-pass', message },
  })
  if (!draft.trim()) return { markdown: draft }
  if (draft.length > ALIGN_MAX_CHARS) return { markdown: draft }
  const cacheKey = composeCacheKey({
    v: COMPOSE_PROMPT_VERSION,
    kind: 'align',
    model: args.config.model,
    mode: args.mode ?? 'standard',
    book: args.bookTitle,
    draft,
  })
  const cached = await readComposeCache<{ markdown: string; rejected: boolean }>(args.cacheDir, cacheKey)
  if (cached) {
    return cached.rejected
      ? rollback('全书对齐 pass 此前输出长度异常，已沿用原批拼装稿')
      : { markdown: cached.markdown }
  }
  const prompt = [
    `书名：《${args.bookTitle}》`,
    '下面的正文由多组章节分别改写后拼成。请只做全书一致性对齐：',
    '1. 统一同一术语/专名/称谓的写法（以第一次出现的写法为准）；',
    '2. 统一人称与时态（叙述视角前后一致）；',
    '3. 修正批次衔接处明显断裂的过渡句。',
    '严禁：增删段落、调整小节顺序、改写论证、总结或扩写。改动幅度控制在“逐词替换”级别，长度应与原文基本一致。',
    '只输出对齐后的全文 Markdown，不要解释。',
    '',
    draft,
  ].join('\n')
  const providerOptions = nonThinkingProviderOptions(args.config)
  try {
    const controller = linkedController(args.signal, REQUEST_TIMEOUT_MS)
    let response: Awaited<ReturnType<typeof tracedGenerateText>>
    try {
      response = await tracedGenerateText(
        {
          step: 'compose-align',
          provider: args.config.provider,
          model: args.config.model,
          promptVersion: COMPOSE_PROMPT_VERSION,
          timeoutMs: REQUEST_TIMEOUT_MS,
        },
        {
          model,
          system: '你是中文图书的文字编辑，只做一致性校对，不改内容与结构。',
          prompt,
          temperature: 0.1,
          maxOutputTokens: Math.min(64_000, Math.max(2_000, Math.ceil(draft.length * 1.6))),
          maxRetries: 0,
          ...(providerOptions ? { providerOptions } : {}),
          abortSignal: controller.signal,
        },
      )
    } finally {
      controller.dispose()
    }
    recordUsage(args.usage, response.usage)
    const aligned = response.text.trim()
    const ratio = draft.length > 0 ? aligned.length / draft.length : 0
    if (!aligned || ratio < ALIGN_SIZE_MIN || ratio > ALIGN_SIZE_MAX) {
      // 对齐输出「大幅缩涨」＝模型在重写而非对齐，内容风险高于收益，回退并留痕。
      await writeComposeCache(args.cacheDir, cacheKey, { markdown: draft, rejected: true })
      return rollback(
        `全书对齐输出${aligned ? `长度异常（${Math.round(ratio * 100)}%）` : '为空'}，已回退原批拼装`,
      )
    }
    await writeComposeCache(args.cacheDir, cacheKey, { markdown: aligned, rejected: false })
    return { markdown: aligned }
  } catch (error) {
    if (args.signal.aborted) throw error
    return rollback('全书对齐 pass 请求失败，已沿用原批拼装稿')
  }
}

/**
 * 从成稿 Markdown 扫出引号句（确定性检查，不调模型）。
 * 引号形态覆盖中文弯引号/直角引号；太短的（<12 字）多半是强调而非引用，跳过。
 */
export function extractQuotedSentences(markdown: string): string[] {
  const quotes: string[] = []
  const seen = new Set<string>()
  for (const pattern of [/“([^”\n]{12,400})”/g, /「([^」\n]{12,400})」/g, /『([^』\n]{12,400})』/g]) {
    for (const match of markdown.matchAll(pattern)) {
      const value = match[1]?.replace(/\s+/g, ' ').trim()
      if (!value) continue
      const key = normalizeQuoteText(value)
      if (!key || seen.has(key)) continue
      seen.add(key)
      quotes.push(value)
    }
  }
  return quotes
}

/** 与 notes 端 `verifyQuote` 同款归一化（此处独立实现，避免把整个 notes 管线拖进 compose 模块）。 */
function normalizeQuoteText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s　]/g, '')
    .replace(/[“”"'‘’「」『』（）()【】\[\]…—–\-·、，,。.；;：:！!？?《》<>｜]/g, '')
}

/**
 * Wave B「成稿 evidence 复用」：成稿输出后把引号句拿回素材（卡片携带的已校验 quote
 * 与读薄稿正文）做尾部补审——模型无关的确定性检查。命中的计入 matched；对不上的
 * 作为 unmatched 样例进 `quoteCheck` 元数据与降级说明，不改动成稿正文。
 */
export function checkComposeQuotes(markdown: string, haystacks: string[]): ComposeQuoteCheck {
  const quotes = extractQuotedSentences(markdown)
  const hay = haystacks.map((text) => normalizeQuoteText(text)).filter(Boolean).join('\n')
  let checked = 0
  let matched = 0
  const unmatched: string[] = []
  for (const quote of quotes) {
    const needle = normalizeQuoteText(quote)
    if (needle.length < 10) continue
    checked += 1
    if (hay.includes(needle)) {
      matched += 1
      continue
    }
    if (unmatched.length < 8) unmatched.push(quote.slice(0, 80))
  }
  return { checked, matched, unmatched }
}

/**
 * 组装 `ComposeSource.cards` 时带上已校验引文（Wave B）：旧口径只传 title，
 * 模型既拿不到可引用的原话，成稿后的引文回查也就没有对照物。
 */
export interface ComposeCardNote {
  title: string
  content?: string
  quote: string | null
  quoteVerified: boolean
}

/** 将引用匹配的笔记卡片拼装为要点文本。 */
export function composeCardsWithQuotes(notes: ComposeCardNote[], limit = 12): string[] {
  const cards: string[] = []
  for (const note of notes) {
    const title = note.title.trim() || (note.content ?? '').trim().slice(0, 40)
    if (!title) continue
    const quote =
      note.quoteVerified && typeof note.quote === 'string'
        ? note.quote.replace(/\s+/g, ' ').trim().slice(0, 200)
        : ''
    cards.push(quote ? `${title}｜原文：${quote}` : title)
    if (cards.length >= limit) break
  }
  return cards
}

/**
 * 提示词专用的章节归属标记：终审失败、直接用整理稿交付时不该留在成书标题里。
 */
function stripPromptPartLabels(text: string): string {
  return text.replace(/（属于「[^」\n]*」）/g, '')
}

/** 重写批次。 */
async function rewriteBatch(
  model: ReturnType<typeof createLanguageModel>,
  args: ComposeArgs,
  batch: ComposeSource[],
  blueprint = '',
): Promise<string> {
  const batchChars = batch.reduce((sum, source) => sum + source.content.length, 0)
  const lengthRatio =
    args.mode === 'fast' ? 0.52 : args.options.length === 'tight' ? 0.68 : 0.9
  const target = Math.max(1_000, Math.round(batchChars * lengthRatio))
  const maxTarget = Math.round(target * 1.15)
  const genreHint = genreRule(args.genre)
  const cacheKey = composeCacheKey({
    v: COMPOSE_PROMPT_VERSION,
    kind: 'batch',
    model: args.config.model,
    mode: args.mode ?? 'standard',
    book: args.bookTitle,
    genre: args.genre ?? null,
    options: args.options,
    // 提纲参与缓存键：同一批正文配不同提纲属于不同提示词，不能互相顶缓存。
    blueprint,
    batch: batch.map((source) => ({
      title: source.title,
      partTitle: source.partTitle ?? null,
      content: source.content,
      cards: source.cards,
    })),
  })
  const cachedSection = await readComposeCache<string>(args.cacheDir, cacheKey)
  if (cachedSection) return cachedSection
  const basePrompt = [
    `书名：《${args.bookTitle}》${args.author ? `，作者：${args.author}` : ''}`,
    ...(genreHint ? [genreHint] : []),
    `这一组包含 ${batch.length} 章，读薄稿约 ${batchChars.toLocaleString()} 字。把下面的读薄稿整理成整本书正文中的一段。`,
    ...(blueprint
      ? ['', '全书统筹参考（各批共用，保证衔接与用词一致）：', blueprint]
      : []),
    '',
    sourceBlock(batch),
    '',
    '要求：',
    `1. 输出控制在约 ${target.toLocaleString()} 字，最多不超过 ${maxTarget.toLocaleString()} 字；合并重复，删掉解释性铺垫和过多例子。`,
    '2. 保留关键论点、定义、必要例子、条件和反例，不要把每句话都保留下来。',
    '3. 用 ## 或 ### 做小标题，小标题要具体，不要写“本章”“第一部分”。',
    '4. 补上章节之间的过渡，但不要写“接下来我们来看”。',
    '5. 不要输出书名大标题，也不要写导语；只输出这一段正文。',
    '6. 不要提“这一章”“作者认为”“书中指出”这类元话，除非确实需要区分作者立场。',
    `7. ${THEME_REORG_RULE}`,
    ...(blueprint ? ['8. 术语、专名与称谓严格遵循上面的术语统一表；提纲只定主线与位置，不要复述其它组的内容。'] : []),
    DE_AI_RULES,
  ].join('\n')

  const providerOptions = nonThinkingProviderOptions(args.config)
  let prompt = basePrompt
  for (let attempt = 0; attempt < 2; attempt++) {
    // 每次尝试各自一个超时预算。共用同一个 controller 时，第一次慢到接近 180 秒会让第二次
    // 请求拿到已经 abort 的 signal，立刻落进外层 catch ——「再压一轮」实际从未执行。
    const controller = linkedController(args.signal, REQUEST_TIMEOUT_MS)
    try {
      const response = await tracedGenerateText(
        {
          step: 'compose-batch',
          provider: args.config.provider,
          model: args.config.model,
          promptVersion: COMPOSE_PROMPT_VERSION,
          timeoutMs: REQUEST_TIMEOUT_MS,
        },
        {
          model,
          system: '你是中文非虚构图书的资深编辑，擅长把笔记整理成自然、有判断、能直接发布的博客长文。',
          prompt,
          temperature: 0.45,
          maxOutputTokens: Math.min(32_000, Math.max(1_200, Math.ceil(maxTarget * 2))),
          maxRetries: 1,
          ...(providerOptions ? { providerOptions } : {}),
          abortSignal: controller.signal,
        },
      )
      recordUsage(args.usage, response.usage)
      const section = cleanSection(response.text)
      if (section.length <= maxTarget || attempt === 1) {
        await writeComposeCache(args.cacheDir, cacheKey, section)
        return section
      }
      prompt = `${basePrompt}\n\n上一次输出了 ${section.length.toLocaleString()} 字，仍然太长。请再压一轮：保留全部关键判断和必要例子，删除重复、铺垫、解释性从句和次要案例，把正文控制在 ${target.toLocaleString()} 字以内。`
    } finally {
      controller.dispose()
    }
  }
  return ''
}


/** 对整本书稿执行最终编辑润色。 */
async function finalEdit(
  model: ReturnType<typeof createLanguageModel>,
  args: ComposeArgs,
  draft: string,
  targetChars: number,
): Promise<{ title: string; markdown: string }> {
  const sourceChars = args.sources.reduce((sum, source) => sum + source.content.length, 0)
  const genreHint = genreRule(args.genre)
  const cacheKey = composeCacheKey({
    v: COMPOSE_PROMPT_VERSION,
    kind: 'final',
    model: args.config.model,
    mode: args.mode ?? 'standard',
    book: args.bookTitle,
    author: args.author,
    genre: args.genre ?? null,
    options: args.options,
    targetChars,
    draft,
  })
  const cached = await readComposeCache<{ title: string; markdown: string }>(args.cacheDir, cacheKey)
  if (cached) return cached
  const prompt = [
    `书名：《${args.bookTitle}》${args.author ? `，作者：${args.author}` : ''}`,
    ...(genreHint ? [genreHint] : []),
    `成稿偏好：${lengthRule(args.options.length, sourceChars)}`,
    `语气：${voiceRule(args.options.voice)}`,
    '',
    '下面是已经按章节整理过的草稿。请做最后一轮编辑，把它变成一篇完整的、可以直接发博客的读书长文。',
    '',
    draft,
    '',
    '输出格式：',
    '- 第一行是一级标题：具体、有判断，可以带书名，但不要写成“《书名》读书笔记”这种流水账。',
    '- 第二行是一句引用式副标题（> 开头），不超过 40 字。',
    '- 然后 2–4 段导语，直接进入这本书要解决的问题，不要写“本文将”。',
    `- ${THEME_REORG_RULE}；保留关键论点，但删掉重复、解释性铺垫和过多例子，目标全文约 ${targetChars.toLocaleString()} 字，最多不超过 ${Math.round(targetChars * 1.1).toLocaleString()} 字。`,
    '- 结尾 2–3 段，落到一个具体判断或仍未解决的问题，不要空泛升华。',
    '- 只输出 Markdown，不要代码块，不要解释你的编辑过程。',
    DE_AI_RULES,
  ].join('\n')

  const controller = linkedController(args.signal, REQUEST_TIMEOUT_MS)
  const providerOptions = nonThinkingProviderOptions(args.config)
  try {
    const response = await tracedGenerateText(
      {
        step: 'compose-final',
        provider: args.config.provider,
        model: args.config.model,
        promptVersion: COMPOSE_PROMPT_VERSION,
        timeoutMs: REQUEST_TIMEOUT_MS,
      },
      {
        model,
        system: '你是这本书的终审编辑。你的工作是让文章像一个真正读过书的人写的，而不是模型生成的摘要。',
        prompt,
        temperature: 0.5,
        maxOutputTokens: Math.min(64_000, Math.max(1_500, Math.ceil(targetChars * 1.8))),
        maxRetries: 1,
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal: controller.signal,
      },
    )
    recordUsage(args.usage, response.usage)
    let markdown = cleanArticle(response.text)
    const title = extractTitle(markdown, args.bookTitle)
    if (!/^#\s+/m.test(markdown)) markdown = `# ${title}\n\n${markdown}`
    const result = { title, markdown }
    await writeComposeCache(args.cacheDir, cacheKey, result)
    return result
  } finally {
    controller.dispose()
  }
}

interface FramedBook {
  title: string
  markdown: string
  degraded?: ComposeDegradedStep
}

/** 缓存条目：`tailDegraded` 让「结尾是兜底归位的」这个结论随结果一起持久化。 */
interface CachedFrame {
  title: string
  markdown: string
  tailDegraded?: boolean
}

/** 返回长书分段收尾失败时的降级步骤信息。 */
function frameTailDegradedStep(): ComposeDegradedStep {
  return {
    stage: 'frame-tail',
    message: '长文结尾分隔符未识别，结尾段落按兜底规则归位（可能与正文的分段不完全对齐）',
  }
}

/** 为超长书稿构造分段框架提示词。 */
async function frameLongBook(
  model: ReturnType<typeof createLanguageModel>,
  args: ComposeArgs,
  draft: string,
): Promise<FramedBook> {
  const outline = args.sources
    .map((source) => {
      const part = typeof source.partTitle === 'string' && source.partTitle.trim() ? `${source.partTitle.trim()} / ` : ''
      return `- ${part}${source.title}：${source.content.replace(/\s+/g, ' ').slice(0, 160)}`
    })
    .join('\n')
  const genreHint = genreRule(args.genre)
  const cacheKey = composeCacheKey({
    v: COMPOSE_PROMPT_VERSION,
    kind: 'frame',
    model: args.config.model,
    mode: args.mode ?? 'standard',
    book: args.bookTitle,
    author: args.author,
    genre: args.genre ?? null,
    options: args.options,
    outline,
    draft,
  })
  const cached = await readComposeCache<CachedFrame>(args.cacheDir, cacheKey)
  if (cached) {
    return {
      title: cached.title,
      markdown: cached.markdown,
      // 缓存里带着「分隔符当时没匹配上」的结论：重开应用后同一份成稿仍标记为降级，
      // 不会因为读的是缓存就把有损结果当成完美稿。
      ...(cached.tailDegraded ? { degraded: frameTailDegradedStep() } : {}),
    }
  }
  const prompt = [
    `书名：《${args.bookTitle}》${args.author ? `，作者：${args.author}` : ''}`,
    ...(genreHint ? [genreHint] : []),
    '这本书的读薄稿很长，正文已经分章整理好。现在只需要写标题、副标题、导语和结尾。',
    '正文已按全书提纲完成主题重排（重排口径与分批改写、终审一致：按主题组织、不做跨全书大搬运）；导语按提纲主线介绍这本书，不要复述或再次调整正文顺序。',
    `成稿偏好：${lengthRule(args.options.length, args.sources.reduce((sum, source) => sum + source.content.length, 0))}`,
    `语气：${voiceRule(args.options.voice)}`,
    '',
    '章节提纲：',
    outline,
    '',
    '输出格式（严格遵守）：',
    '# 标题',
    '> 副标题',
    '导语 2–4 段',
    '<<<END>>>',
    '结尾 2–3 段',
    '',
    '不要复述章节内容，不要输出正文。',
    DE_AI_RULES,
  ].join('\n')

  const controller = linkedController(args.signal, REQUEST_TIMEOUT_MS)
  const providerOptions = nonThinkingProviderOptions(args.config)
  try {
    const response = await tracedGenerateText(
      {
        step: 'compose-frame',
        provider: args.config.provider,
        model: args.config.model,
        promptVersion: COMPOSE_PROMPT_VERSION,
        timeoutMs: REQUEST_TIMEOUT_MS,
      },
      {
        model,
        system: '你是这本书的终审编辑。你只为长文写开头和结尾，正文由章节编辑完成。',
        prompt,
        temperature: 0.5,
        maxOutputTokens: 6_000,
        maxRetries: 1,
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal: controller.signal,
      },
    )
    recordUsage(args.usage, response.usage)
    const raw = cleanArticle(response.text)
    // 模型常把分隔符写成 `<<< END >>>`、`<<END>>`、`>> >` 或整段漏写。
    // 旧实现直接 `raw.split(END_MARKER)`：切不开时 `tail=''`，模型按提示写好的结尾段落
    // 于是被当成导语拼在正文**之前**，成稿看起来正常却没有结尾，而且没有任何提示。
    const frame = splitFrameOutput(raw)
    const title = extractTitle(frame.head, args.bookTitle)
    const degraded = frame.markerFound ? undefined : frameTailDegradedStep()
    const result: CachedFrame = {
      title,
      markdown: `${frame.head}\n\n${draft}\n\n${frame.tail}`.trim(),
      tailDegraded: !frame.markerFound,
    }
    await writeComposeCache(args.cacheDir, cacheKey, result)
    return { title: result.title, markdown: result.markdown, degraded }
  } finally {
    controller.dispose()
  }
}
