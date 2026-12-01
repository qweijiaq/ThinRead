import fs from 'node:fs'
import path from 'node:path'

import type { BookGenre } from '../shared/types.js'
import { composeBook, composeCardsWithQuotes } from './ai/book-compose.js'
import { generateChapterNotes } from './ai/notes.js'
import { isMissingApiKey } from './ai/provider.js'
import { getChapter, getChapters, listBooks } from './db.js'
import { getActiveSettings } from './settings.js'
import {
  buildLongSampleChapter,
  buildMixedSampleChapter,
  computeComposeFidelityMetrics,
  computeNotesQualityMetrics,
  evalBaselinePath,
  fidelityViolations,
  notesViolations,
  readEvalMetrics,
  updateBaselineMetricsFile,
} from './eval-metrics.js'

interface EvalFixture {
  name: string
  title: string
  text: string
  html: string
  genre?: BookGenre
  /** 单 fixture 的 AbortSignal 上限；长篇样章（>40k 字）在真实模型下远超短章。 */
  timeoutMs?: number
}

const LONG_SAMPLE = buildLongSampleChapter()
const MIXED_SAMPLE = buildMixedSampleChapter()

const FIXTURES: EvalFixture[] = [
  {
    name: 'argument',
    title: '注意力的限制',
    genre: 'nonfiction',
    text: [
      '注意力不是无限的。每一次切换任务都会留下认知残留。',
      '许多人以为问题在意志力，其实是没有及时发现自己已经走神。',
      '把手机移出视线可以减少一次选择，但不能代替决定要做什么。',
      '真正可靠的方法不是禁止分心，而是缩短发现自己分心的时间。',
    ].join(''),
    html: '<h2>注意力的限制</h2><p>注意力不是无限的。每一次切换任务都会留下认知残留。</p><h2>环境设计</h2><p>把手机移出视线可以减少一次选择，但不能代替决定要做什么。</p><p>真正可靠的方法不是禁止分心，而是缩短发现自己分心的时间。</p>',
  },
  {
    name: 'narrative',
    title: '旧船厂',
    genre: 'detective',
    text: [
      '雾港的雨下了三天。林默在旧船厂的账本里发现一行被划掉的日期。',
      '周岚说那天没有船出海，但码头记录显示一艘小艇在凌晨离港。',
      '林默没有立刻拆穿她，而是去问守夜人。守夜人只记得那晚有人提着一盏坏掉的灯。',
    ].join(''),
    html: '<p>雾港的雨下了三天。林默在旧船厂的账本里发现一行被划掉的日期。</p><p>周岚说那天没有船出海，但码头记录显示一艘小艇在凌晨离港。</p><p>林默没有立刻拆穿她，而是去问守夜人。守夜人只记得那晚有人提着一盏坏掉的灯。</p>',
  },
  {
    name: 'short',
    title: '短章',
    text: '阅读不是收集结论。读者需要在原文里反复确认作者的前提，证据和主张对得上，卡片才值得保存。',
    html: '<p>阅读不是收集结论。读者需要在原文里反复确认作者的前提，证据和主张对得上，卡片才值得保存。</p>',
  },
]

export const EVAL_FIXTURES: EvalFixture[] = FIXTURES

/** B5 评测扩容（v0.3）：长篇嵌套论证（>40k 字）+ 中英混排各 1 个合成样章。 */
FIXTURES.push(
  {
    name: 'long-argument',
    title: LONG_SAMPLE.title,
    genre: LONG_SAMPLE.genre,
    text: LONG_SAMPLE.text,
    html: LONG_SAMPLE.html,
    timeoutMs: 420_000,
  },
  {
    name: 'mixed-zh-en',
    title: MIXED_SAMPLE.title,
    genre: MIXED_SAMPLE.genre,
    text: MIXED_SAMPLE.text,
    html: MIXED_SAMPLE.html,
    timeoutMs: 240_000,
  },
)

/** 真实模型固定样例评测；需要用户在设置里配置 API Key，会消耗 token。 */
export async function runRealEval(dataDir: string): Promise<void> {
  const settings = getActiveSettings('notes')
  if (settings.provider === 'demo' || isMissingApiKey(settings)) {
    throw new Error('SETUP REQUIRED：请先在设置里配置真实模型和 API Key。')
  }
  // B5：断言从「非空」升级为质量指标门槛，阈值取自 docs/ai-baseline.json 的 metrics（缺省用默认值）。
  const thresholds = readEvalMetrics().thresholds.notes
  const results: Array<Record<string, unknown>> = []
  const violations: string[] = []
  let failures = 0
  for (const fixture of FIXTURES) {
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    const startedAt = Date.now()
    // 单个 fixture 失败（网络/限流/超时/断言不满足）不能丢掉已经跑完的结果：
    // 逐条捕获后记进 results，循环结束再落盘，最后才汇总失败数。
    try {
      const result = await generateChapterNotes(
        {
          bookTitle: '固定评测',
          chapterTitle: fixture.title,
          chapterText: fixture.text,
          chapterHtml: fixture.html,
          genre: fixture.genre,
          config: {
            provider: settings.provider,
            baseUrl: settings.baseUrl,
            model: settings.model,
            apiKey: settings.apiKey,
          },
          demo: false,
          mode: 'fast',
          usage,
        },
        () => undefined,
        AbortSignal.timeout(fixture.timeoutMs ?? 180_000),
      )
      const condensed = result.notes.find((note) => note.kind === 'condensed')
      if (!condensed?.content.trim()) throw new Error(`${fixture.name}：没有生成读薄稿。`)
      const withQuote = result.notes.filter((note) => note.quote?.trim())
      const verified = withQuote.filter((note) => note.quoteVerified)
      // B5 质量指标：引文通过率 / 每千字卡片密度 / 清单化率 / fallback 率。
      const metrics = computeNotesQualityMetrics({
        notes: result.notes,
        report: result.report,
        inputChars: fixture.text.length,
      })
      violations.push(...notesViolations(fixture.name, metrics, thresholds))
      results.push({
        fixture: fixture.name,
        durationMs: Date.now() - startedAt,
        notes: result.notes.length,
        cards: result.report.cards,
        quotes: withQuote.length,
        verifiedQuotes: verified.length,
        metrics,
        usage,
        promptVersion: result.report.promptVersion,
        model: result.report.model,
      })
    } catch (error) {
      failures++
      const message = error instanceof Error ? error.message : String(error)
      results.push({
        fixture: fixture.name,
        durationMs: Date.now() - startedAt,
        usage,
        error: message,
      })
      console.log(`[eval-real] ${fixture.name} FAILED: ${message}`)
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const file = path.join(dataDir, `eval-real-${stamp}.json`)
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(
    file,
    `${JSON.stringify({ at: new Date().toISOString(), fixtures: FIXTURES.length, failures, violations, results }, null, 2)}\n`,
    'utf8',
  )
  console.log(`[eval-real] ${JSON.stringify({ file, fixtures: FIXTURES.length, failures, violations })}`)
  if (failures === FIXTURES.length) throw new Error(`全部 ${failures} 个 fixture 都失败，详细结果见 ${file}`)
  // B5 门槛：任一 fixture 的质量指标低于基线阈值即整轮失败（结果已落盘，便于对照）。
  if (violations.length > 0) {
    throw new Error(`质量指标低于基线门槛（${violations.length} 项）：\n  ${violations.join('\n  ')}\n详细结果见 ${file}`)
  }
}


/** 每章标准档最长 15 分钟，限制单次评测章数，避免一个参数就连续跑掉几小时和大量 token。 */
const MAX_EVAL_CHAPTERS = 20
const DEFAULT_EVAL_CHAPTERS = 5
/** 通过率低于这个值时整轮评测算失败（抛出错误让 CLI 以非零状态退出）。 */
const MIN_EVAL_PASS_RATE = 0.5

export interface RealBookEvalSummary {
  file: string
  book: string
  chapters: number
  failures: number
  passRate: number
  totalTokens: number
  totalMs: number
  /** B5：本轮跑了成书忠实度环节。 */
  fidelity?: boolean
  /** B5：成书忠实度指标低于基线阈值的条目（仅告警，不影响 passRate 门槛）。 */
  fidelityIssues?: string[]
}

/**
 * 章节数入参归一：`Number` 化后必须是 ≥1 的有限数，否则抛出明确的参数错误
 * （原实现 `Math.max(1, NaN)` 仍是 NaN，`slice(0, NaN)` 得空数组，
 * 最终报成「没有合适长度的可见章节。」，把参数问题伪装成数据问题）。
 */
function normalizeChapterLimit(limit: unknown): number {
  const value = typeof limit === 'string' ? Number(limit.trim()) : Number(limit)
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(`章节数参数无效：${String(limit)}（需要 1–${MAX_EVAL_CHAPTERS} 之间的数字）。`)
  }
  return Math.min(MAX_EVAL_CHAPTERS, Math.floor(value))
}

/** 用真实书稿跑 N 章标准档，输出质量/成本基线；只读数据库，不写笔记。 */
export async function runRealBookEval(
  limit: number = DEFAULT_EVAL_CHAPTERS,
  chapterFilter?: string,
  outputDir = path.join(process.cwd(), 'docs'),
): Promise<RealBookEvalSummary> {
  // 参数先校验：入参错误要在读数据库/花 token 之前就报出来。
  const chapterLimit = normalizeChapterLimit(limit)
  const settings = getActiveSettings('notes')
  if (settings.provider === 'demo' || isMissingApiKey(settings)) {
    throw new Error('SETUP REQUIRED：请先在设置里配置真实模型和 API Key。')
  }
  const book =
    listBooks().find((item) => item.chapterCount >= 5 && item.noteCount > 0) ??
    listBooks().find((item) => item.chapterCount >= 5)
  if (!book) throw new Error('书架里没有至少 5 章的书。')
  const chapters = getChapters(book.id)
    .filter((chapter) => !chapter.hidden && chapter.chars >= 4_000 && chapter.chars <= 16_000)
    .filter((chapter) => !chapterFilter || chapter.title.includes(chapterFilter))
    .sort((a, b) => a.idx - b.idx)
    .slice(0, chapterLimit)
  if (chapters.length === 0) throw new Error('没有合适长度的可见章节。')

  const config = {
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    model: settings.model,
    apiKey: settings.apiKey,
  }
  const results: Array<Record<string, unknown>> = []
  // B5 任务三：章节循环顺带收集成书素材（读薄稿 + 卡片），循环后跑一次 composeBook，
  // 把 quoteCheck 聚合成 4 项成书忠实度指标。`THINREAD_EVAL_COMPOSE=0` 跳过成书环节。
  const composeSources: Array<{ title: string; content: string; cards: string[] }> = []
  let failures = 0
  for (const [chapterIndex, meta] of chapters.entries()) {
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    const startedAt = Date.now()
    // 章节元数据先兜底，`getChapter()` 必须留在本条 try 内：它在行缺失/DB 异常时直接抛
    // 「章节不存在」，放在外面会中断整轮评测，已经跑完并花掉 token 的章节结果全部丢失。
    let chapterTitle = meta.title
    let chapterChars = meta.chars
    try {
      const chapter = getChapter(meta.id)
      chapterTitle = chapter.title
      chapterChars = chapter.text.length
      const result = await generateChapterNotes(
        {
          bookTitle: book.title,
          chapterTitle: chapter.title,
          chapterText: chapter.text,
          chapterHtml: chapter.formattedHtml ?? chapter.html ?? '',
          genre: book.genre,
          config,
          demo: false,
          mode: 'standard',
          usage,
          debugRaw: (step, text) => {
            // 目录不保证存在；文件名带上章节序号避免多章互相覆盖；调试落盘失败不能中断整轮评测。
            try {
              fs.mkdirSync(outputDir, { recursive: true })
              const safeStep = String(step).replace(/[^\w-]+/g, '_')
              fs.writeFileSync(path.join(outputDir, `raw-${chapterIndex + 1}-${safeStep}-${startedAt}.txt`), text, 'utf8')
            } catch (error) {
              console.warn('[eval-real] 写原始响应失败', error instanceof Error ? error.message : error)
            }
          },
        },
        () => undefined,
        AbortSignal.timeout(900_000),
      )
      const condensed = result.notes.find((note) => note.kind === 'condensed')
      if (!condensed?.content.trim()) throw new Error(`${chapter.title}：没有生成读薄稿。`)
      const cards = result.notes.filter((note) => note.kind === 'point' || note.kind === 'claim')
      const withQuote = cards.filter((note) => note.quote?.trim())
      const normalized = cards.map((note) => note.content.replace(/\s|[，。！？；：、,.!?;:]/g, ''))
      const duplicateCards = normalized.length - new Set(normalized).size
      // B5 任务三：成书素材 = 读薄稿正文 + 带已校验引文的卡片标题。
      const condensedNote = result.notes.find((note) => note.kind === 'condensed')
      if (condensedNote?.content.trim()) {
        composeSources.push({
          title: chapter.title,
          content: condensedNote.content,
          cards: composeCardsWithQuotes(result.notes),
        })
      }
      results.push({
        chapter: chapter.title,
        inputChars: chapter.text.length,
        durationMs: Date.now() - startedAt,
        tokens: usage,
        condensedChars: result.report.condensedChars,
        ratio: Number(result.report.ratio.toFixed(2)),
        cards: cards.length,
        withQuotes: withQuote.length,
        verifiedQuotes: withQuote.filter((note) => note.quoteVerified).length,
        duplicateCards,
        metrics: computeNotesQualityMetrics({
          notes: result.notes,
          report: result.report,
          inputChars: chapter.text.length,
        }),
        divergences: result.report.divergences,
        fidelityMissing: result.report.fidelityMissing,
        degraded: result.report.degraded?.length ?? 0,
        condensedPreview: condensed.content.slice(0, 240),
        cardPreviews: cards.slice(0, 5).map((note) => note.content.slice(0, 100)),
      })
      console.log(`[eval-book] ${chapter.title} done: ${cards.length} cards, ${usage.totalTokens} tokens`)
    } catch (error) {
      failures++
      results.push({
        chapter: chapterTitle,
        inputChars: chapterChars,
        durationMs: Date.now() - startedAt,
        tokens: usage,
        error: error instanceof Error ? error.message : String(error),
      })
      console.log(`[eval-book] ${chapterTitle} FAILED: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const totalTokens = results.reduce((sum, item) => sum + ((item.tokens as { totalTokens?: number }).totalTokens ?? 0), 0)
  const totalMs = results.reduce((sum, item) => sum + Number(item.durationMs), 0)
  const passRate = results.length > 0 ? (results.length - failures) / results.length : 0

  // ── B5 任务三：成书忠实度自动分（引文可核对率 / fallback 率 / 字数达标率 / 章节序保持度） ──
  const thresholds = readEvalMetrics().thresholds
  let fidelity: Record<string, unknown> | null = null
  const fidelityIssues: string[] = []
  if (process.env.THINREAD_EVAL_COMPOSE !== '0' && composeSources.length >= 2) {
    try {
      // 忠实度自动分只需一轮成稿：fast 档控制 token，可用 THINREAD_EVAL_COMPOSE_MODE 覆盖。
      const composeMode = (process.env.THINREAD_EVAL_COMPOSE_MODE || 'fast') as 'fast' | 'standard' | 'deep'
      const composed = await composeBook({
        bookTitle: `${book.title}（评测）`,
        author: book.author ?? '评测',
        sources: composeSources,
        options: { length: 'tight', voice: 'calm' },
        mode: composeMode,
        config,
        demo: false,
        signal: AbortSignal.timeout(600_000),
        onProgress: () => undefined,
      })
      const fidelityMetrics = computeComposeFidelityMetrics({
        outputChars: composed.outputChars,
        sourceChars: composed.sourceChars,
        sourceChapters: composed.sourceChapters,
        quoteCheck: composed.quoteCheck ?? null,
        degradedSteps: composed.degradedSteps ?? null,
        markdown: composed.markdown,
        chapterTitles: composeSources.map((source) => source.title),
        lengthOption: 'tight',
        mode: composeMode,
      })
      fidelity = fidelityMetrics as unknown as Record<string, unknown>
      fidelityIssues.push(
        ...fidelityViolations(`${book.title} 成书`, fidelityMetrics, thresholds.fidelity),
      )
    } catch (error) {
      // 成书环节失败不能毁掉章节基线：留痕后继续落盘。
      fidelity = { error: error instanceof Error ? error.message : String(error) }
      console.warn('[eval-book] 成书忠实度环节失败', error instanceof Error ? error.message : error)
    }
  }

  const notesRows = results
    .map((item) => item.metrics as ReturnType<typeof computeNotesQualityMetrics> | undefined)
    .filter((metrics): metrics is ReturnType<typeof computeNotesQualityMetrics> => Boolean(metrics))
  const notesSummary = {
    fixtures: notesRows.length,
    quoted: notesRows.reduce((sum, m) => sum + m.quoted, 0),
    verified: notesRows.reduce((sum, m) => sum + m.verified, 0),
    quotePassRate:
      notesRows.reduce((sum, m) => sum + m.quoted, 0) > 0
        ? notesRows.reduce((sum, m) => sum + m.verified, 0) / notesRows.reduce((sum, m) => sum + m.quoted, 0)
        : null,
    cardsPer1k: notesRows.length > 0 ? notesRows.reduce((sum, m) => sum + m.cardsPer1k, 0) / notesRows.length : 0,
    listyRate: notesRows.reduce((sum, m) => sum + m.listyCandidates, 0) > 0
        ? notesRows.reduce((sum, m) => sum + m.listy, 0) / notesRows.reduce((sum, m) => sum + m.listyCandidates, 0)
        : 0,
    fallbackRate: notesRows.reduce((sum, m) => sum + m.degradedTotal, 0) > 0
        ? notesRows.reduce((sum, m) => sum + m.degradedFailed, 0) / notesRows.reduce((sum, m) => sum + m.degradedTotal, 0)
        : 0,
  }

  const output = {
    at: new Date().toISOString(),
    provider: settings.provider,
    model: settings.model,
    mode: 'standard',
    book: { title: book.title, author: book.author },
    chapters: results.length,
    failures,
    passRate,
    totalTokens,
    totalMs,
    metrics: { notes: notesSummary, fidelity, fidelityIssues },
    results,
  }
  // 文件名带时间戳，不再每次覆盖上一次基线；过滤词全是非法字符时不再退化成 `recheck-.json`。
  const safeFilter = (chapterFilter ?? '').replace(/[^\w\u4e00-\u9fa5]/g, '')
  const baseName = chapterFilter ? `real-book-eval-recheck${safeFilter ? `-${safeFilter}` : ''}` : 'real-book-eval'
  const file = path.join(outputDir, `${baseName}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(output, null, 2)}\n`, 'utf8')
  // B5：把本轮观测写进 docs/ai-baseline.json 的 metrics.observed（旧字段原样保留）。
  const baselineFile = evalBaselinePath()
  const observedGroups: Record<string, Record<string, number | null | boolean>> = {
    'real-book': notesSummary as unknown as Record<string, number | null | boolean>,
  }
  if (fidelity && !('error' in fidelity)) {
    observedGroups['real-book-fidelity'] = fidelity as Record<string, number | null | boolean>
  }
  if (!updateBaselineMetricsFile(observedGroups, baselineFile)) {
    console.warn(`[eval-book] 基线文件写入失败（保留原文件）：${baselineFile}`)
  }
  const summary: RealBookEvalSummary = {
    file,
    book: book.title,
    chapters: results.length,
    failures,
    passRate,
    totalTokens,
    totalMs,
    ...(fidelity ? { fidelity: true } : {}),
    ...(fidelityIssues.length > 0 ? { fidelityIssues } : {}),
  }
  console.log(`[eval-book] ${JSON.stringify(summary)}`)
  // 原先全章失败也只是把 error 写进 JSON 后正常返回，调用方拿到「成功」、退出码仍是 0。
  if (passRate < MIN_EVAL_PASS_RATE) {
    throw new Error(
      `真实书稿评测通过率 ${(passRate * 100).toFixed(0)}%，低于 ${(MIN_EVAL_PASS_RATE * 100).toFixed(0)}%（${failures}/${results.length} 章失败），详细结果见 ${file}`,
    )
  }
  return summary
}
