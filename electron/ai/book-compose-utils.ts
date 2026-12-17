import { createHash, randomUUID } from 'node:crypto'
import { readFile, mkdir, rename, rm, writeFile, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

import type {
  BookComposeOptions,
  BookComposeProgress,
  BookComposeResult,
  BookGenre,
  GenerationMode,
  TokenUsage,
} from '../../shared/types.js'


import {  type ModelConfig } from './provider.js'


/**
 * `compose-v5` 的长文框架（`frameLongBook`）在模型没写对结尾分隔符时会把结尾整段丢掉，
 * 并把「丢过结尾」的结果写进缓存。修好之后必须让旧缓存全部作废，否则同一本书重跑
 * 还是命中那份缺结尾的旧结果，修复等于没生效。批次/终审的提示词也一起换代。
 *
 * `compose-v7`（Wave B「连贯性」）：多批次成稿新增「全书提纲+术语表」前置调用
 * （注入每批 prompt）与批后轻量对齐 pass（对齐输出长度异常时回退原批拼装）。
 * 提纲/批次/对齐的提示词换代，旧的按批缓存同样作废。
 */
export const COMPOSE_PROMPT_VERSION = 'compose-v7'
export const COMPOSE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000

/**
 * 长文框架（标题/导语/结尾）的分段标记：容忍空格、重复尖括号与全角尖括号。
 * 闭合位允许 `>`/`＞` 之间再夹尖括号（模型常写成 `>> >`、`> >`），否则整个结尾段落会因为
 * 匹配不上而落进 `tail=''`，成稿没有结尾且全程无提示。
 */
export const END_MARKER = /\s*[<＜]{2,}\s*END\s*(?:[>＞]\s*){2,}\s*/
/** 模型完全没写分隔符时，结尾按「最后几段」兜底归位。 */
export const TAIL_FALLBACK_LINES = 4
export const COMPOSE_CACHE_MAX_FILES = 200
/** 临时文件的存活上限：正常写入是毫秒级的，超过这个时间的 `*.tmp` 一定是进程被强杀留下的残片。 */
export const COMPOSE_CACHE_TMP_TTL_MS = 60 * 60 * 1000

export const BATCH_CHARS = 12_000
export const SINGLE_PASS_CHARS = 24_000
export const REQUEST_TIMEOUT_MS = 180_000
/** Wave B 全书对齐 pass 的输入上限：整稿超过它就不做对齐（对齐不值一次超大请求，静默跳过）。 */
export const ALIGN_MAX_CHARS = 60_000
/** 对齐 pass 的完整性护栏：输出长度必须落在草稿的 [0.85, 1.15] 区间，否则回退原批拼装。 */
export const ALIGN_SIZE_MIN = 0.85
export const ALIGN_SIZE_MAX = 1.15

/**
 * 重排口径（Wave B 统一）：单轮终审、分批改写、长文补框三处提示词共用同一段，
 * 避免「短书按主题重排、长书按原章节流水」的口径漂移。
 */
export const THEME_REORG_RULE =
  '重排口径（长短书一致）：正文按主题组织——同主题的小节合并、小标题改写成具体内容；' +
  '小节顺序以全书提纲建议的主题线为准，允许组内/节内重排，但不做跨全书的大搬运，也不要用「本章」「第一部分」这类位置词当标题。'

/** 大稿不再整篇重写终审：超过这个长度时只补标题/导语/结尾，保留已经整理好的章节正文。 */
export function finalEditorChars(mode: GenerationMode | undefined): number {
  return mode === 'deep' ? 60_000 : mode === 'fast' ? 24_000 : 40_000
}

/** 按生成模式返回成书并发批次数。 */
export function composeConcurrency(mode: GenerationMode | undefined): number {
  return mode === 'deep' ? 2 : mode === 'fast' ? 4 : 3
}

export interface ComposeSource {
  title: string
  content: string
  cards: string[]
  /**
   * 篇/部标题（`ChapterMeta.partTitle`）。之前成书只拿到 `chapter.title`，
   * 模型看不出「第 3 章属于「第二部」」，长篇的非虚构/小说稿于是会把部级结构压平。
   */
  partTitle?: string
}

/**
 * 成稿降级记录：生成「成功返回」但内容有损的环节。
 *
 * - `rewrite-batch`：某组章节的模型改写失败，已回退为读薄稿原文（整本仍能成稿，但这一段没被整理）。
 * - `frame-tail`：长文框架输出的结尾分隔符没写对，结尾按兜底规则归位（不靠它就不会整段丢失）。
 * - `final-polish`：终审/补写框架这一步失败，成稿直接使用分段整理稿（没有标题导语润色）。
 * - `align-pass`：Wave B 全书对齐 pass 失败或输出长度异常，已回退原批拼装（术语可能有轻微不一致）。
 * - `quote-check`：Wave B 引文回查发现成稿里的引号句对不上卡片引文/读薄稿（不调模型的确定性检查）。
 */
export interface ComposeDegradedStep {
  stage: 'rewrite-batch' | 'frame-tail' | 'final-polish' | 'align-pass' | 'quote-check'
  message: string
  titles?: string[]
}

/** 引文回查（Wave B）结果：成稿引号句对素材的命中情况。 */
export interface ComposeQuoteCheck {
  /** 成稿里扫出的候选引文数。 */
  checked: number
  /** 能在卡片引文/读薄稿里原样回查到的数量。 */
  matched: number
  /** 回查不到的引文样例（最多 8 条、每条截 80 字），供降级说明引用。 */
  unmatched: string[]
}

/**
 * 质量元数据。`BookComposeResult` 在 `shared/types.ts`（本轮改动边界之外，由其它代理维护），
 * 所以这里用交叉类型扩展：主进程返回值与落库 JSON 都带得上这些字段，
 * 渲染层按同名结构读取（`BookCompose.tsx` 的 `readComposeDegradation`）。
 */
export interface ComposeQuality {
  degraded?: boolean
  degradedReason?: string
  degradedSteps?: ComposeDegradedStep[]
  /** Wave B：成稿引文对原文的确定性回查结果（无引文时不挂此字段）。 */
  quoteCheck?: ComposeQuoteCheck
}

export type BookComposeQualityResult = BookComposeResult & ComposeQuality

export interface FrameOutput {
  head: string
  tail: string
  /** 分隔符是否真的匹配上了；false 表示结尾是按兜底规则猜出来的。 */
  markerFound: boolean
}

/**
 * 把长文框架输出切成「开头」与「结尾」。
 *
 * 旧实现是 `raw.split(END_MARKER)`：分隔符写法一变（`<<< END >> >`、`> >`、整段漏写）就只切出
 * 一段，`tail` 落成空串，模型按提示写好的「结尾 2–3 段」于是被拼在正文**之前**当成导语，
 * 成稿看起来正常却没有结尾。这里收紧分隔符匹配，匹配不上时再按「最后一个标题之前是正文之后」
 * 或「最后几行」兜底切出结尾，并把 `markerFound=false` 透出去记进降级元数据。
 */
export function splitFrameOutput(raw: string): FrameOutput {
  if (END_MARKER.test(raw)) {
    const [head = '', tail = ''] = raw.split(END_MARKER)
    return { head: head.trim(), tail: tail.trim(), markerFound: true }
  }
  const lines = raw.split('\n')
  // 分隔符丢掉后，模型多半会把结尾另起一个标题（`## 结尾`）；从它开始往后都算结尾。
  const heading = lines.findIndex((line, index) => index > 0 && /^#{1,6}\s/.test(line.trim()))
  const cut = heading > 0 ? heading : Math.max(0, lines.length - TAIL_FALLBACK_LINES)
  if (cut <= 0) return { head: raw.trim(), tail: '', markerFound: false }
  return {
    head: lines.slice(0, cut).join('\n').trim(),
    tail: lines.slice(cut).join('\n').trim(),
    markerFound: false,
  }
}

/**
 * 读薄稿正文里可能混着 notes 端「细节回查」追加的审计套话段落
 * （`electron/ai/notes.ts` 的 `buildAuditBlock`：「此外，回查原文时还有几点值得补充：…」，
 * 它被 `buildCondensedDoc` 直接拼在正文末尾）。这类段落是给回查面板看的，不该进成书正文，
 * 否则一次成书会把「回查补遗」当成书的内容写进博客稿。
 *
 * notes 端正在把审计内容拆成独立字段（本轮改动边界之外，形状未定），所以这里只做防御性剥离：
 * 拆完之后本函数自然变成空操作。只匹配段首的审计套话，正文中间提到「回查」的句子不动。
 */
export const AUDIT_LEAD = new RegExp(
  [
    // 「此外，回查原文时还有几点值得补充：」/「（对照原文回查后补充）：」
    '^(?:（|\\()?\\s*(?:此外|另外|同时|最后)?\\s*[,，]?\\s*(?:回查原文|原文回查|回查过原文|对照原文回查|回查原书)[^。！？!?\\n]{0,40}[:：]',
    // 旧版本或别的提示词留下的加粗/小标题形态：「**补遗**：」「## 回查补充」「值得补充：」
    // 结尾允许没有冒号（整段就一个「## 回查补充」小标题）。
    '^(?:#{1,6}\\s*)?[*_（(【]{0,3}\\s*(?:补遗|回查补遗|回查补充|回查备注|值得补充|原文补充|补充说明|待补充)\\s*[*_)）】]{0,3}\\s*(?:[:：]|$)',
  ].join('|'),
)

/** 去除审计脚手架。 */
export function stripAuditScaffold(text: string): string {
  if (!text) return text
  if (!/回查|补遗|值得补充|补充说明/.test(text)) return text
  const paragraphs = text.split(/\n{2,}/)
  const kept = paragraphs.filter((paragraph) => !AUDIT_LEAD.test(paragraph.trim()))
  if (kept.length === paragraphs.length) return text
  const next = kept.join('\n\n').trim()
  // 整章只剩审计段落时保持原样：成书要求正文非空，宁可留着套话也不要丢掉内容。
  return next || text
}

export interface ComposeArgs {
  bookTitle: string
  author: string
  sources: ComposeSource[]
  options: BookComposeOptions
  genre?: BookGenre
  mode?: GenerationMode
  usage?: TokenUsage
  config: ModelConfig
  demo: boolean
  signal: AbortSignal
  /** 成稿缓存目录；不传则不缓存。 */
  cacheDir?: string
  onProgress: (progress: BookComposeProgress) => void
}

export const DE_AI_RULES = [
  '这是一篇给真人读的博客长文，不是报告。',
  '禁止使用这些句式和词：首先/其次/再次/最后、综上所述、总的来说、值得注意的是、不难发现、在当今社会、让我们一起、本文旨在、深刻认识到、赋能、底层逻辑。',
  '不要每节末尾都做总结，不要连续三段用同样的句式，不要堆三连排比。',
  '句子长短交替，允许短句和具体细节；多用动词和名词，少用抽象形容词。',
  '不要把每段都写成“观点 + 解释 + 例子”的模板；该停就停。',
  '保留作者原话里的锋利判断和具体例子，不要把它们磨平。',
  '只使用给定材料，不补充书外事实，不编造引文。',
].join('\n')

export const VOICE_RULES: Record<BookComposeOptions['voice'], string> = {
  calm: '语气克制、准确，像一位编辑在讲清楚一本书，不煽动、不卖弄。',
  personal: '用第一人称读者视角，可以写“我读到这里才意识到”，但不要变成个人日记，重点仍是书。',
  sharp: '允许明确判断和不同意见，指出作者论证的强弱和边界，但要尊重原意。',
}

/**
 * 成稿选项来自渲染进程，可能是枚举外的值（甚至 `toString` 这类原型键）。
 * 取不到明确规则时退回 calm，避免提示词里出现「语气：undefined」。
 */
export function voiceRule(voice: unknown): string {
  const rule = typeof voice === 'string' && Object.hasOwn(VOICE_RULES, voice) ? VOICE_RULES[voice as BookComposeOptions['voice']] : undefined
  return rule ?? VOICE_RULES.calm
}

/** 为成书输入生成缓存键。 */
export function composeCacheKey(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/** 读取成书缓存。 */
export async function readComposeCache<T>(dir: string | undefined, key: string): Promise<T | null> {
  if (!dir) return null
  const file = path.join(dir, 'compose', `${key}.json`)
  try {
    const entry = JSON.parse(await readFile(file, 'utf8')) as { createdAt?: string; value?: unknown }
    // `Date.parse` 对损坏的 createdAt 返回 NaN，`NaN > TTL` 恒为 false，等于永不过期。
    const stamp = typeof entry.createdAt === 'string' ? Date.parse(entry.createdAt) : Number.NaN
    if (!Number.isFinite(stamp) || Date.now() - stamp > COMPOSE_CACHE_TTL_MS || !isUsableCacheValue(entry.value)) {
      // 过期/损坏的条目直接删掉，否则只能等文件数超限时的 mtime 清理，长期堆积。
      await rm(file, { force: true }).catch(() => undefined)
      return null
    }
    return entry.value as T
  } catch {
    return null
  }
}

/**
 * 缓存内容至少要有实际信息量：`{}`/空串被当成 T 返回后，下游会报「合并结果为空」这类误导性错误。
 * 注意批次正文的缓存值是**字符串**——只认对象会让每次重跑都全量重发批次请求（缓存形同虚设、重复计费）。
 */
export function isUsableCacheValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0
  return Boolean(value) && typeof value === 'object'
}

/** 写入成书缓存。 */
export async function writeComposeCache(dir: string | undefined, key: string, value: unknown): Promise<void> {
  if (!dir) return
  const folder = path.join(dir, 'compose')
  const file = path.join(folder, `${key}.json`)
  // 同进程内对同一 key 并发写会互相覆盖同一个临时文件名，加随机后缀区分。
  const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await mkdir(folder, { recursive: true })
    await writeFile(temp, JSON.stringify({ createdAt: new Date().toISOString(), value }), 'utf8')
    await rename(temp, file)
    void pruneComposeCache(folder)
  } catch {
    // 缓存失败不影响生成；但临时文件必须清掉，否则它不在 prune 的 `*.json` 过滤范围内，会永久堆积。
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

/** 清理成书缓存。 */
export async function pruneComposeCache(folder: string): Promise<void> {
  try {
    const all = await readdir(folder)
    // 进程被强杀时 `*.tmp` 会留在缓存目录里，而下面的名额统计只看 `*.json`，它们永远不会被回收。
    for (const name of all) {
      if (!name.endsWith('.tmp')) continue
      const tempFile = path.join(folder, name)
      try {
        // 只清理明显过期的（正常写入的临时文件存活时间以毫秒计）。
        if (Date.now() - (await stat(tempFile)).mtimeMs > COMPOSE_CACHE_TMP_TTL_MS) {
          await unlink(tempFile).catch(() => undefined)
        }
      } catch {
        // 并发写入时文件可能已消失。
      }
    }
    const names = all.filter((name) => name.endsWith('.json'))
    if (names.length <= COMPOSE_CACHE_MAX_FILES) return
    const rows = await Promise.all(
      names.map(async (name) => {
        const file = path.join(folder, name)
        try {
          return { file, mtime: (await stat(file)).mtimeMs }
        } catch {
          return { file, mtime: 0 }
        }
      }),
    )
    rows.sort((a, b) => a.mtime - b.mtime)
    for (const row of rows.slice(0, rows.length - COMPOSE_CACHE_MAX_FILES)) {
      await unlink(row.file).catch(() => undefined)
    }
  } catch {
    // 清理失败不影响生成。
  }
}

/** 按篇幅选项与源文本长度估算目标输出字符数。 */
export function outputTarget(sourceChars: number, length: BookComposeOptions['length']): number {
  const ratio = length === 'tight' ? 0.55 : 0.82
  return Math.max(1_500, Math.round(sourceChars * ratio))
}

/** 生成对应篇幅的提示词长度约束。 */
export function lengthRule(length: BookComposeOptions['length'], sourceChars: number): string {
  const target = outputTarget(sourceChars, length)
  return length === 'tight'
    ? `篇幅收紧：目标全文约 ${target.toLocaleString()} 字（约为输入读薄稿的 55%），最多不超过 ${Math.round(target * 1.1).toLocaleString()} 字。在不丢关键论点的前提下，删掉重复、解释性铺垫和过多例子。`
    : `篇幅完整：目标全文约 ${target.toLocaleString()} 字（约为输入读薄稿的 82%），保留主要论证、必要例子和限定条件，只合并重复。`
}

/** 清理区块。 */
export function cleanSection(raw: string): string {
  let text = raw.trim()
  text = text.replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/i, '').trim()
  text = text.replace(/^#\s+.*\n+/, '')
  return text.trim()
}

/** 清理文章。 */
export function cleanArticle(raw: string): string {
  let text = raw.trim()
  text = text.replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/i, '').trim()
  return text
}

/** 规范化文章。 */
export function normalizeArticle(markdown: string): string {
  return markdown
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/** 从成书 Markdown 首行提取标题。 */
export function extractTitle(markdown: string, bookTitle: string): string {
  const first = markdown.split('\n').find((line) => line.trim().startsWith('# '))
  const title = first?.replace(/^#\s+/, '').trim()
  return title || fallbackTitle(bookTitle)
}

/** 生成缺省书名标题。 */
export function fallbackTitle(bookTitle: string): string {
  return `《${bookTitle}》读书笔记：把一本书读成一条线`
}

/** 为一批来源构造回退用的 Markdown 分节。 */
export function fallbackSection(batch: ComposeSource[]): string {
  return batch.map((source) => `## ${source.title}\n\n${source.content.trim()}`).join('\n\n')
}

/** 生成演示模式下的整本成书结果。 */
export function demoCompose(
  args: ComposeArgs,
  sources: ComposeSource[],
  sourceChars: number,
  startedAt: number,
): BookComposeQualityResult {
  const title = fallbackTitle(args.bookTitle)
  const sections = sources
    .map((source) => {
      const body = source.content.trim().replace(/\n{3,}/g, '\n\n')
      return `## ${source.title}\n\n${body}`
    })
    .join('\n\n')
  const markdown = [
    `# ${title}`,
    `> 把《${args.bookTitle}》的每一章读薄，再拼回一条完整的线索`,
    `这是《${args.bookTitle}》的整本读薄稿。下面按章节保留作者的关键论点，去掉重复的铺垫，方便一口气读完。`,
    sections,
    '## 最后',
    '这本书的观点已经按章节连起来了。读第二遍时，可以回到任意一章，看它在整本书里支撑什么结论。',
  ].join('\n\n')
  args.onProgress({ stage: 'rewrite', done: sources.length, total: sources.length, message: '演示模式：直接整理读薄稿' })
  args.onProgress({ stage: 'polish', done: 1, total: 1, message: '演示模式：完成排版' })
  args.onProgress({ stage: 'assemble', done: 1, total: 1, message: '正在组装成稿' })
  return {
    title,
    markdown,
    sourceChapters: sources.length,
    sourceChars,
    outputChars: markdown.length,
    durationMs: Date.now() - startedAt,
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    promptVersion: 'compose-v4-demo',
    model: args.config.model,
    createdAt: new Date().toISOString(),
    options: args.options,
    degraded: false,
  }
}

/** 把外部取消和单次请求超时接到同一个 controller 上，避免请求无限挂住。 */
export function linkedController(parent: AbortSignal, timeoutMs: number): {
  signal: AbortSignal
  dispose(): void
} {
  const controller = new AbortController()
  /** 处理中断事件。 */
  const onAbort = (): void => controller.abort()
  if (parent.aborted) controller.abort()
  else parent.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return {
    signal: controller.signal,
    /** 清理定时器并解除父级中断监听。 */
    dispose() {
      clearTimeout(timer)
      parent.removeEventListener('abort', onAbort)
    },
  }
}
