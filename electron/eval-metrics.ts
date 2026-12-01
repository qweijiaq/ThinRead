import fs from 'node:fs'
import path from 'node:path'

import { looksLikeList } from './ai/notes-prompts.js'

/**
 * B5 评测与回归（v0.3）：离线评测的质量指标、阈值基线与合成样章。
 *
 * 本文件刻意保持「纯函数 + node fs」——不 import electron / db / settings，
 * 这样 `electron/eval-real.ts`（真模型评测入口）与 `tests/`（CI 里零真实调用的
 * 离线 fixture + replay 评测）可以共用同一套指标实现，阈值不会两处漂移。
 *
 * 阈值与首轮观测写入 `docs/ai-baseline.json` 的 `metrics` 字段（旧字段原样保留）。
 */

// ─── 阈值与基线文件 ──────────────────────────────────────────────────────

export interface NotesThresholds {
  /** 卡片引文通过率：verified / quoted 不得低于此值。 */
  quotePassRateMin: number
  /** 每千字知识点卡片密度下限。 */
  cardsPer1kMin: number
  /** 每千字知识点卡片密度上限（防「卡片墙」）。 */
  cardsPer1kMax: number
  /** 清单化率：looksLikeList 命中的废稿占比上限。 */
  listyRateMax: number
  /** fallback 率：degraded 步骤（failed/total）占比上限。 */
  fallbackRateMax: number
}

export interface FormatThresholds {
  /** 段级完整性校验通过率下限。 */
  integrityPassRateMin: number
  /** 被完整性校验拒绝的段数上限。 */
  rejectedSegmentsMax: number
  /** 调用失败回退原文的段数上限。 */
  failedSegmentsMax: number
}

export interface TranslateThresholds {
  /** 成稿中残留的 `⟦Cn⟧` 类占位符个数上限（应为 0）。 */
  placeholderResidueMax: number
  /** 翻译失败回退原文的单元数上限。 */
  failedUnitsMax: number
}

export interface FidelityThresholds {
  /** 成书引文可核对率（quoteCheck.matched / checked）下限。 */
  quoteVerifiableRateMin: number
  /** 成书 fallback 率（降级环节 / 预期环节）上限。 */
  fallbackRateMax: number
  /** 字数达标率下限（成稿字数 / 预算目标）。 */
  lengthAttainmentMin: number
  /** 字数达标率上限（超写同样跑偏）。 */
  lengthAttainmentMax: number
  /** 章节序保持度下限（1 − 逆序率）。 */
  orderRetentionMin: number
}

export interface EvalThresholds {
  notes: NotesThresholds
  format: FormatThresholds
  translate: TranslateThresholds
  fidelity: FidelityThresholds
}

export interface EvalBaselineMetrics {
  version: number
  updatedAt?: string
  thresholds: EvalThresholds
  observed?: Record<string, Record<string, number | null | boolean>>
}

/**
 * 与 `electron/ai/book-compose.ts` 的 `BATCH_CHARS` 保持同步：
 * 那边改动时这里也要改（fallback 率的预期环节数按批次数估算）。不 import 是
 * 因为 eval-real 与测试都要求本模块零 electron 依赖。
 */
export const COMPOSE_BATCH_CHARS = 12_000

/** 首轮离线 replay 定基线前的兜底阈值；docs/ai-baseline.json 存在时以文件为准。 */
export function defaultEvalMetrics(): EvalBaselineMetrics {
  return {
    version: 1,
    thresholds: {
      notes: {
        quotePassRateMin: 0.9,
        cardsPer1kMin: 0.15,
        cardsPer1kMax: 8,
        listyRateMax: 0.15,
        fallbackRateMax: 0.2,
      },
      format: { integrityPassRateMin: 0.6, rejectedSegmentsMax: 1, failedSegmentsMax: 0 },
      translate: { placeholderResidueMax: 0, failedUnitsMax: 0 },
      fidelity: {
        quoteVerifiableRateMin: 0.5,
        fallbackRateMax: 0.5,
        lengthAttainmentMin: 0.5,
        lengthAttainmentMax: 1.6,
        orderRetentionMin: 0.9,
      },
    },
  }
}

const DEFAULT_BASELINE_REL = path.join('docs', 'ai-baseline.json')

/** 基线文件路径：`THINREAD_BASELINE_FILE` 覆盖，否则 `<cwd>/docs/ai-baseline.json`。 */
export function evalBaselinePath(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  const override = (env.THINREAD_BASELINE_FILE ?? '').trim()
  return override ? path.resolve(override) : path.join(cwd, DEFAULT_BASELINE_REL)
}

function mergeObject<T extends object>(fallback: T, patch: unknown): T {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return fallback
  const out = { ...fallback } as Record<string, unknown>
  const source = patch as Record<string, unknown>
  const base = fallback as Record<string, unknown>
  for (const key of Object.keys(fallback)) {
    const baseValue = base[key]
    const patchValue = source[key]
    if (typeof baseValue === 'object' && baseValue !== null && !Array.isArray(baseValue)) {
      out[key] = mergeObject(baseValue as object, patchValue)
    } else if (typeof patchValue === typeof baseValue && patchValue !== undefined) {
      out[key] = patchValue
    }
  }
  return out as T
}

/**
 * 读取基线 metrics；文件缺失、`metrics` 字段缺失（旧结构）或字段不全时，
 * 用默认值补齐——保证旧 `docs/ai-baseline.json` 原样可用（向后兼容）。
 */
export function readEvalMetrics(file = evalBaselinePath()): EvalBaselineMetrics {
  const fallback = defaultEvalMetrics()
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
  const metrics = (raw as { metrics?: Partial<EvalBaselineMetrics> } | null)?.metrics
  if (!metrics || typeof metrics !== 'object') return fallback
  return {
    version: typeof metrics.version === 'number' ? metrics.version : fallback.version,
    updatedAt: typeof metrics.updatedAt === 'string' ? metrics.updatedAt : undefined,
    thresholds: mergeObject(fallback.thresholds, metrics.thresholds),
    observed:
      metrics.observed && typeof metrics.observed === 'object'
        ? (metrics.observed as EvalBaselineMetrics['observed'])
        : undefined,
  }
}

/**
 * 把本轮观测写回基线文件的 `metrics.observed`（同名分组整体覆盖，其余字段原样保留）。
 * 文件不存在时以默认结构创建；解析失败时不覆盖（返回 false，调用方留痕）。
 */
export function updateBaselineMetricsFile(
  groups: Record<string, Record<string, number | null | boolean>>,
  file = evalBaselinePath(),
): boolean {
  let raw: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
      raw = parsed as Record<string, unknown>
    } catch {
      return false
    }
  }
  const fallback = defaultEvalMetrics()
  const existing = (raw.metrics ?? {}) as Partial<EvalBaselineMetrics>
  const observed = {
    ...fallback.observed,
    ...((existing.observed ?? {}) as EvalBaselineMetrics['observed']),
    ...groups,
  }
  raw.metrics = {
    version: typeof existing.version === 'number' ? existing.version : 1,
    updatedAt: new Date().toISOString(),
    thresholds: mergeObject(fallback.thresholds, existing.thresholds),
    observed,
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
  return true
}

// ─── 读薄链路质量指标（任务一 / 任务三共用） ──────────────────────────────

export interface QualityNoteLike {
  kind: string
  content: string
  quote?: string | null
  quoteVerified?: boolean
}

export interface QualityReportLike {
  degraded?: Array<{ stage: string; failed?: number; total?: number }> | null
  /** `NoteReportExtras.fallbackChunks`：读薄失败按句级截断回退的分块数。 */
  fallbackChunks?: number
}

export interface NotesQualityMetrics {
  cards: number
  quoted: number
  verified: number
  /** verified / quoted；没有带引文卡片时为 null（不参与门槛）。 */
  quotePassRate: number | null
  /** 每千字（输入正文）知识点卡片数。 */
  cardsPer1k: number
  /** 清单化候选（读薄稿 + 卡片正文）中被 looksLikeList 命中的占比。 */
  listyRate: number
  listyCandidates: number
  listy: number
  /** degraded 步骤的 failed/total 占比；无 degraded 时为 0。 */
  fallbackRate: number
  fallbackChunks: number
  degradedFailed: number
  degradedTotal: number
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

/** 从 generateChapterNotes 的结果计算质量指标（纯函数，真机评测与离线 replay 共用）。 */
export function computeNotesQualityMetrics(input: {
  notes: QualityNoteLike[]
  report: QualityReportLike
  inputChars: number
}): NotesQualityMetrics {
  const cards = input.notes.filter((note) => note.kind === 'point' || note.kind === 'claim')
  const withQuote = cards.filter((note) => (note.quote ?? '').trim().length > 0)
  const verified = withQuote.filter((note) => note.quoteVerified === true)
  const candidates: string[] = []
  const condensed = input.notes.find((note) => note.kind === 'condensed')
  if (condensed?.content.trim()) candidates.push(condensed.content)
  for (const card of cards) if (card.content.trim()) candidates.push(card.content)
  const listy = candidates.filter((text) => looksLikeList(text)).length
  const degraded = (input.report.degraded ?? []).filter(Boolean)
  const degradedFailed = degraded.reduce((sum, step) => sum + (step.failed ?? 1), 0)
  const degradedTotal = degraded.reduce((sum, step) => sum + Math.max(step.failed ?? 1, step.total ?? 0), 0)
  const fallbackChunks = Number(input.report.fallbackChunks ?? 0)
  return {
    cards: cards.length,
    quoted: withQuote.length,
    verified: verified.length,
    quotePassRate: withQuote.length > 0 ? round4(verified.length / withQuote.length) : null,
    cardsPer1k: input.inputChars > 0 ? round4(cards.length / (input.inputChars / 1000)) : 0,
    listyRate: candidates.length > 0 ? round4(listy / candidates.length) : 0,
    listyCandidates: candidates.length,
    listy,
    fallbackRate: degradedTotal > 0 ? round4(degradedFailed / degradedTotal) : 0,
    fallbackChunks,
    degradedFailed,
    degradedTotal,
  }
}

/** 指标对阈值的违规清单（空数组 = 通过）。 */
export function notesViolations(name: string, metrics: NotesQualityMetrics, t: NotesThresholds): string[] {
  const issues: string[] = []
  if (metrics.quoted === 0) issues.push(`${name}：没有任何带引文的卡片，引文通过率无法核验`)
  if (metrics.quotePassRate !== null && metrics.quotePassRate < t.quotePassRateMin) {
    issues.push(`${name}：引文通过率 ${(metrics.quotePassRate * 100).toFixed(1)}% 低于门槛 ${(t.quotePassRateMin * 100).toFixed(1)}%`)
  }
  if (metrics.cardsPer1k < t.cardsPer1kMin) {
    issues.push(`${name}：卡片密度 ${metrics.cardsPer1k}/千字 低于下限 ${t.cardsPer1kMin}/千字`)
  }
  if (metrics.cardsPer1k > t.cardsPer1kMax) {
    issues.push(`${name}：卡片密度 ${metrics.cardsPer1k}/千字 超过上限 ${t.cardsPer1kMax}/千字`)
  }
  if (metrics.listyRate > t.listyRateMax) {
    issues.push(`${name}：清单化率 ${(metrics.listyRate * 100).toFixed(1)}% 超过上限 ${(t.listyRateMax * 100).toFixed(1)}%`)
  }
  if (metrics.fallbackRate > t.fallbackRateMax) {
    issues.push(`${name}：fallback 率 ${(metrics.fallbackRate * 100).toFixed(1)}% 超过上限 ${(t.fallbackRateMax * 100).toFixed(1)}%`)
  }
  return issues
}

// ─── 成书忠实度自动分（任务三） ────────────────────────────────────────────

export interface ComposeFidelityInput {
  /** 成稿 markdown 长度（result.outputChars）。 */
  outputChars: number
  /** 素材总字数（result.sourceChars）。 */
  sourceChars: number
  sourceChapters: number
  /** Wave B 引文回查结果；缺字段（旧数据）时按 null 处理。 */
  quoteCheck?: { checked: number; matched: number; unmatched?: string[] } | null
  degradedSteps?: Array<{ stage: string; message?: string }> | null
  /** 成稿正文，用于章节序保持度。 */
  markdown?: string
  /** 素材章节标题（按原顺序），用于章节序保持度。 */
  chapterTitles?: string[]
  /** 字数预算口径，与 book-compose rewriteBatch 的 lengthRatio 对齐。 */
  lengthOption?: 'tight' | 'balanced' | string
  mode?: 'fast' | 'standard' | 'deep' | string
}

export interface ComposeFidelityMetrics {
  /** quoteCheck.matched / checked；成稿没有可核对引文时为 null。 */
  quoteVerifiableRate: number | null
  quoteChecked: number
  quoteMatched: number
  /** 降级环节数（不含 quote-check 留痕）/ 预期环节数。 */
  fallbackRate: number
  fallbackSteps: number
  expectedStages: number
  /** 成稿字数 / 预算目标。 */
  lengthAttainment: number
  /** 1 − 章节标题出现顺序的逆序率。 */
  orderRetention: number
  orderInversionRate: number
  chaptersLocated: number
}

/** 成书字数预算比例，与 `book-compose.ts` rewriteBatch 的 lengthRatio 同口径。 */
export function composeLengthRatio(
  mode: string | undefined,
  lengthOption: string | undefined,
): number {
  return mode === 'fast' ? 0.52 : lengthOption === 'tight' ? 0.68 : 0.9
}

/** 简单逆序率：序列中 i<j 且 seq[i]>seq[j] 的对数 / 总对数。 */
export function inversionRate(seq: number[]): number {
  if (seq.length < 2) return 0
  let inversions = 0
  for (let i = 0; i < seq.length; i++) {
    for (let j = i + 1; j < seq.length; j++) if (seq[i]! > seq[j]!) inversions += 1
  }
  const pairs = (seq.length * (seq.length - 1)) / 2
  return round4(inversions / pairs)
}

/** 章节标题在成稿 markdown 中的出现顺序 → 逆序率（按原章节序号排序后统计位置逆序）。 */
export function chapterOrderInversionRate(
  markdown: string,
  chapterTitles: string[],
): { inversionRate: number; located: number } {
  const found: Array<{ index: number; at: number }> = []
  chapterTitles.forEach((title, index) => {
    const trimmed = title.trim()
    if (!trimmed) return
    const at = markdown.indexOf(trimmed)
    if (at >= 0) found.push({ index, at })
  })
  found.sort((a, b) => a.at - b.at)
  return { inversionRate: inversionRate(found.map((item) => item.index)), located: found.length }
}

/** 把 checkComposeQuotes 结果 + 降级记录 + 预算字数聚合成 4 项成书忠实度指标。 */
export function computeComposeFidelityMetrics(input: ComposeFidelityInput): ComposeFidelityMetrics {
  const quoteCheck = input.quoteCheck ?? null
  const quoteVerifiableRate =
    quoteCheck && quoteCheck.checked > 0 ? round4(quoteCheck.matched / quoteCheck.checked) : null
  const batchCount = Math.max(1, Math.ceil(input.sourceChars / COMPOSE_BATCH_CHARS))
  // 预期环节：每批一次改写 + 一轮终审/补框（quote-check 是确定性留痕，不计入预算环节）。
  const expectedStages = batchCount + 1
  const fallbackSteps = (input.degradedSteps ?? []).filter(
    (step) => step && step.stage !== 'quote-check',
  ).length
  const ratio = composeLengthRatio(input.mode, input.lengthOption)
  const target = Math.max(batchCount * 1_000, Math.round(input.sourceChars * ratio))
  const order =
    input.markdown && input.chapterTitles && input.chapterTitles.length > 0
      ? chapterOrderInversionRate(input.markdown, input.chapterTitles)
      : { inversionRate: 0, located: 0 }
  return {
    quoteVerifiableRate,
    quoteChecked: quoteCheck?.checked ?? 0,
    quoteMatched: quoteCheck?.matched ?? 0,
    fallbackRate: round4(fallbackSteps / expectedStages),
    fallbackSteps,
    expectedStages,
    lengthAttainment: target > 0 ? round4(input.outputChars / target) : 0,
    orderRetention: round4(1 - order.inversionRate),
    orderInversionRate: order.inversionRate,
    chaptersLocated: order.located,
  }
}

export function fidelityViolations(
  name: string,
  metrics: ComposeFidelityMetrics,
  t: FidelityThresholds,
): string[] {
  const issues: string[] = []
  if (metrics.quoteVerifiableRate === null) {
    issues.push(`${name}：成稿没有可核对的引文（quoteCheck 缺失或 checked=0）`)
  } else if (metrics.quoteVerifiableRate < t.quoteVerifiableRateMin) {
    issues.push(
      `${name}：引文可核对率 ${(metrics.quoteVerifiableRate * 100).toFixed(1)}% 低于门槛 ${(t.quoteVerifiableRateMin * 100).toFixed(1)}%`,
    )
  }
  if (metrics.fallbackRate > t.fallbackRateMax) {
    issues.push(`${name}：fallback 率 ${(metrics.fallbackRate * 100).toFixed(1)}% 超过上限 ${(t.fallbackRateMax * 100).toFixed(1)}%`)
  }
  if (metrics.lengthAttainment < t.lengthAttainmentMin) {
    issues.push(`${name}：字数达标率 ${metrics.lengthAttainment} 低于下限 ${t.lengthAttainmentMin}`)
  }
  if (metrics.lengthAttainment > t.lengthAttainmentMax) {
    issues.push(`${name}：字数达标率 ${metrics.lengthAttainment} 超过上限 ${t.lengthAttainmentMax}`)
  }
  if (metrics.chaptersLocated >= 2 && metrics.orderRetention < t.orderRetentionMin) {
    issues.push(`${name}：章节序保持度 ${(metrics.orderRetention * 100).toFixed(1)}% 低于门槛 ${(t.orderRetentionMin * 100).toFixed(1)}%`)
  }
  return issues
}

// ─── 合成样章（任务一 fixture 扩容） ──────────────────────────────────────

export interface BuiltSampleChapter {
  title: string
  genre: 'nonfiction'
  text: string
  html: string
  /** 章节内逐字出现、可供卡片 evidence 回填的「可核对引文」句（按出现顺序）。 */
  markers: string[]
}

const LONG_CLAIM_SENTENCES = [
  '注意力的预算一旦超支，决定就会退回到最省能的选项。',
  '环境设计把一次决定变成长期默认，而不是每天重新抵抗。',
  '认知残留的真正代价不在切换瞬间，而在切换后的前十几分钟。',
  '反馈越即时的任务，越容易挤掉回报延迟但价值更高的事。',
  '记录本身不是反思，能被复查的记录才是。',
  '流程的价值在于把纠错成本从每次决定挪到一次性设计里。',
  '动机波动是常态，制度化的习惯才能跨过低谷期。',
  '把大目标拆成可核对的小步，本质是把判断延后到证据出现之后。',
  '选择疲劳可以通过预先承诺来缓解，而不是靠临场的自制力。',
  '信息的密度不等于理解的深度，收藏不能替代复述。',
  '休息的效果取决于切换的彻底程度，而非时长本身。',
  '复盘的关键不是记录发生了什么，而是找出可复用的因果假设。',
]

const LONG_SECTION_TITLES = [
  '预算与超支',
  '默认的塑造',
  '切换的余波',
  '即时与延迟',
  '可复查的记录',
  '一次性设计',
  '跨过低谷',
  '证据前移',
  '预先承诺',
  '密度与深度',
  '彻底的切换',
  '可复用的假设',
]

const LONG_FILLER_SENTENCES = [
  '这一节先给出现象层的观察：同一批人在不同环境下做出的选择差异，远比他们自述的理由更能预测后续行为，这提示我们把解释的重心从意图挪到结构。',
  '进一步的分解显示，成本并不均匀分布在任务生命周期里，而是集中在启动、换轨与收尾三个节点，其中换轨节点又因为隐性比较而最容易被低估。',
  '为排除反例，作者把乐观解释逐条压回去检验：如果归因于意志力，就无法解释同一意志水平在不同日程结构下的稳定差异。',
  '次级论证在此处嵌入一个边界条件：当外部结构本身剧烈变动时，默认策略的收益会被重组成本吃掉，此时更优解反而是降低承诺强度。',
  '与直觉相反的是，缩短发现自己偏离的时间，比增强抵抗偏离的力气更省能，因为前者只需要轻量提醒，后者却要求持续在线的自我监控。',
  '案例三补充了跨场景复现：在写作、会议与家务三类任务里，结构变量的解释力都超过了人格量表得分，尽管幅度不同。',
  '作者在脚注里承认测量口径的局限：自我报告的注意力状态与绩效指标只呈中等相关，因此结论应限定在相对排序而非绝对水平。',
  '把机制写成因果链：触发条件、资源占用、恢复窗口三者共同决定表现，缺一环则干预会退化为安慰剂。',
  '对照实验给出的量化结果并不惊天动地，却足够稳定：相对改善在两成上下，且随执行周数递增而扩大。',
  '这一段的落脚点是操作含义：与其规划更多，不如规划更少但把每个决定固定在低能耗的时间窗里。',
  '作者提醒读者区分两类失败——设计失败与执行失败，前者要改结构，后者才轮到改习惯，混用会开错药方。',
  '最后回到全书主线：自由不是选项数量，而是不被琐碎选项消耗的余量，这正是注意力预算论证的伦理出口。',
]

function longMarker(index: number): string {
  return `可核对引文${index + 1}：${LONG_CLAIM_SENTENCES[index % LONG_CLAIM_SENTENCES.length]}`
}

/**
 * 长篇样章（>40k 字、多论点嵌套）：8 部 × 4 节 = 32 节，每节一个「可核对引文」
 * 主张句 + 6 段次级论证（机制/反例/边界交替）；供 eval-real 扩容 fixture 与
 * 离线 replay 评测共用。
 */
export function buildLongSampleChapter(): BuiltSampleChapter {
  const sections = 32
  const markers: string[] = []
  const paragraphs: string[] = []
  const htmlParts: string[] = []
  for (let section = 0; section < sections; section++) {
    if (section % 4 === 0) {
      const partTitle = `第${Math.floor(section / 4) + 1}部分 论证层`
      paragraphs.push(partTitle)
      htmlParts.push(`<h2>${partTitle}</h2>`)
    }
    const marker = longMarker(section)
    markers.push(marker)
    const heading = `第${section + 1}节 ${LONG_SECTION_TITLES[section % LONG_SECTION_TITLES.length]}`
    const lead = `${heading}的论点是：${marker}围绕这一主张，本节依次给出机制、反例与边界条件。`
    const body = [0, 1, 2, 3, 4, 5, 6, 7].map(
      (offset) =>
        `${LONG_FILLER_SENTENCES[(section + offset * 5) % LONG_FILLER_SENTENCES.length]}` +
        `${LONG_FILLER_SENTENCES[(section * 7 + offset * 3 + 1) % LONG_FILLER_SENTENCES.length]}` +
        `就「${heading}」而言，该观察只在本节设定的边界内成立，越过边界就要重新论证，这一点在后面的例子评估里还会再用到。`,
    )
    paragraphs.push(heading, lead, ...body)
    htmlParts.push(`<h3>${heading}</h3>`, `<p>${lead}</p>`, ...body.map((item) => `<p>${item}</p>`))
  }
  return {
    title: '注意力的预算（长篇评测样章）',
    genre: 'nonfiction',
    text: paragraphs.join('\n\n'),
    html: htmlParts.join(''),
    markers,
  }
}

const MIXED_BLOCKS: Array<{ heading: string; paragraphs: Array<{ text: string; marker: string }> }> = [
  {
    heading: 'Limits and residue',
    paragraphs: [
      {
        text:
          'The budget of attention is finite, and this chapter argues that 每一次任务切换都会留下余波。 ' +
          'Researchers call it attention residue: 注意力并不跟着日历移动，而是被上一个任务拖住。 ' +
          'Attention residue is real, and the first ten minutes after a switch are the worst of them. ' +
          '这个结论在实验组与对照组里都稳定复现，因此可以作为全章的出发点。',
        marker: 'Attention residue is real, and the first ten minutes after a switch are the worst of them.',
      },
      {
        text:
          'What looks like laziness in a work log is often an unsettled switch. 表面上是拖延，实际上是结算没做完。 ' +
          'A short walk clears residue when it truly closes the previous task; 若只是换一块屏幕继续想旧事，休息就不发生。',
        marker: 'A short walk clears residue when it truly closes the previous task;',
      },
    ],
  },
  {
    heading: 'Designing the room',
    paragraphs: [
      {
        text:
          'Environment design beats willpower in the data, 但作者的结论更谨慎：结构改变默认，不替你决定。 ' +
          'Structuring the room changes the default, while deciding what to do remains the person’s own task. ' +
          '把手机移出视线只省掉一次消耗，不替代目标本身。',
        marker: 'Structuring the room changes the default, while deciding what to do remains the person’s own task.',
      },
      {
        text:
          'Remove the phone from sight and one decision disappears; 少一次拉锯，就多一段完整的注意。 ' +
          '作者提醒：环境不是意志力替身，而是决定成本的一次性预付，这一点在后文反复使用。',
        marker: 'Remove the phone from sight and one decision disappears;',
      },
    ],
  },
  {
    heading: 'Cards and quotes',
    paragraphs: [
      {
        text:
          'There is a practical corollary: 只读结论不核原文，卡片存下的就是书评人的摘要。 ' +
          'If you save a conclusion without checking it against the chapter text, you are storing a review, not a claim. ' +
          '证据和主张对得上，卡片才值得保存。',
        marker: 'If you save a conclusion without checking it against the chapter text, you are storing a review, not a claim.',
      },
      {
        text:
          'Deep work researchers emphasize scheduling blocks of concentration, 但被低估的是切换的爬坡成本。 ' +
          'What is underestimated is the ramp: 从聊天切回文稿的前几分钟，产出几乎为零却最容易被日程忽略。',
        marker: 'What is underestimated is the ramp:',
      },
    ],
  },
  {
    heading: 'Freedom as margin',
    paragraphs: [
      {
        text:
          'The author closes with a normative point: 自由不是选项的数量，而是不被琐碎选项消耗的余量。 ' +
          'Freedom is not the number of options, but the margin left unspent by trivial ones. ' +
          '这正是注意力预算论证的伦理出口。',
        marker: 'Freedom is not the number of options, but the margin left unspent by trivial ones.',
      },
      {
        text:
          'A well-designed default 把一次决定变成长期设置，and that is the whole argument in one sentence. ' +
          '好的默认设置让执行不再依赖当天的心情，这正是全书想要交付的操作含义。',
        marker: 'and that is the whole argument in one sentence.',
      },
    ],
  },
  {
    heading: 'Method and margin notes',
    paragraphs: [
      {
        text:
          'A note on method: 作者用边注记录走神的时刻，而不是事后凭印象补写日记。 ' +
          'Marginal notes keep the record inspectable, so later 复查能对上具体的句子而不是模糊的感受。 ' +
          'Defaults do not argue with you; 它们只是安静地把成本从每一天挪到布置的那一天。',
        marker: 'Marginal notes keep the record inspectable,',
      },
      {
        text:
          '这套做法的弱点也写得很直白：自报告样本只有作者自己，n=1 的观察只能提出假设，不能宣称效应量。 ' +
          'The honest limit is that a single-case record can only suggest a direction, 任何推广都要等对照实验来接手。',
        marker: 'The honest limit is that a single-case record can only suggest a direction,',
      },
    ],
  },
]

/** 中英混排样章（>2k 字）：语言检测应判「含外文」，markers 为逐字可核对的英文引文句。 */
export function buildMixedSampleChapter(): BuiltSampleChapter {
  const htmlParts: string[] = []
  const paragraphs: string[] = []
  const markers: string[] = []
  for (const [index, block] of MIXED_BLOCKS.entries()) {
    const heading = `${index + 1}. ${block.heading}`
    paragraphs.push(heading)
    htmlParts.push(`<h2>${heading}</h2>`)
    for (const item of block.paragraphs) {
      markers.push(item.marker)
      paragraphs.push(item.text)
      htmlParts.push(`<p>${item.text}</p>`)
    }
  }
  return {
    title: 'Attention and the Designed Room (中英混排评测样章)',
    genre: 'nonfiction',
    text: paragraphs.join('\n\n'),
    html: htmlParts.join(''),
    markers,
  }
}
