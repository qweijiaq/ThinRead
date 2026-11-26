import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { composeBook } from './ai/book-compose.js'
import { formatChapter } from './ai/format.js'
import { runLab } from './ai/lab.js'
import { generateChapterNotes } from './ai/notes.js'
import { notesCacheKey } from './ai/notes-cache.js'
import { deleteBook, getChapters, insertBook } from './db.js'
import { getActiveSettings } from './settings.js'
import { DEFAULT_READER_STYLE } from '../shared/types.js'

const CHAPTER_TEXT = [
  '专注不是把注意力锁死在一个点上，而是不断把走神的自己带回来。',
  '许多人以为自己缺乏意志力，其实缺的是回到任务上的动作。',
  '作者提出，真正可靠的方法不是禁止分心，而是缩短发现自己分心的时间。',
  '当你能更早觉察，就更容易在注意力漂走之前把它拉回来。',
  '环境设计比反复下决心更有效：把诱人的选项移出视线，减少一次选择需要消耗的注意力。',
  '这并不是否认意志的作用，而是把意志用在设计环境上，而不是用在每一次抵抗诱惑上。',
].join('')

/** 这些服务商在本机跑，不需要 API Key。 */
const LOCAL_PROVIDERS = new Set<string>(['ollama', 'lmstudio'])

const TASK_LABELS: Record<string, string> = { notes: '读薄', compose: '成稿', lab: '实验室' }

type RealModelTask = 'notes' | 'compose' | 'lab' | undefined

/**
 * 真实模型前置校验：必须在**花钱之前**把本函数会用到的每个任务都检查一遍。
 * 原实现只校验 notes，compose/lab/默认任务若还是 demo 或缺少 Key，会在 notes 已经把 token
 * 花完之后才中途失败（且 `composeBook` 只校验 apiKey，provider='demo' 时报错信息毫无意义）。
 */
function assertRealModelReady(task: RealModelTask) {
  const settings = getActiveSettings(task)
  const label = task ? (TASK_LABELS[task] ?? task) : '默认'
  if (settings.provider === 'demo') {
    throw new Error(`SETUP REQUIRED：${label}任务仍指向演示模型，请先在设置里选择真实模型。`)
  }
  if (!settings.model?.trim()) {
    throw new Error(`SETUP REQUIRED：${label}任务没有配置模型名。`)
  }
  if (!settings.apiKey && !LOCAL_PROVIDERS.has(settings.provider)) {
    throw new Error(`SETUP REQUIRED：${label}任务缺少 API Key，请先在设置里填写。`)
  }
  return settings
}

/** 需要真实 API Key 的端到端检查；由 --e2e-real 触发，不写用户数据库。 */
export async function runRealE2e(): Promise<void> {
  const notesSettings = assertRealModelReady('notes')
  const composeSettings = assertRealModelReady('compose')
  const labSettings = assertRealModelReady('lab')
  const notesConfig = {
    provider: notesSettings.provider,
    baseUrl: notesSettings.baseUrl,
    model: notesSettings.model,
    apiKey: notesSettings.apiKey,
  }
  const noteUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  const notes = await generateChapterNotes(
    {
      bookTitle: '真实模型 E2E',
      chapterTitle: '专注与环境',
      chapterText: CHAPTER_TEXT,
      chapterHtml: '',
      config: notesConfig,
      demo: false,
      mode: 'fast',
      usage: noteUsage,
    },
    () => undefined,
    AbortSignal.timeout(180_000),
  )
  if (notes.notes.length === 0) throw new Error('真实模型没有返回任何笔记。')

  const composeConfig = {
    provider: composeSettings.provider,
    baseUrl: composeSettings.baseUrl,
    model: composeSettings.model,
    apiKey: composeSettings.apiKey,
  }
  const composeUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  const condensed = notes.notes.filter((note) => note.kind === 'condensed').map((note) => note.content).join('\n')
  const source = condensed || notes.notes.map((note) => note.content).join('\n')
  const article = await composeBook({
    bookTitle: '真实模型 E2E',
    author: '',
    sources: [{ title: '专注与环境', content: source, cards: notes.notes.filter((note) => note.kind === 'point').map((note) => note.content) }],
    options: { length: 'tight', voice: 'calm' },
    mode: 'fast',
    usage: composeUsage,
    config: composeConfig,
    demo: false,
    signal: AbortSignal.timeout(180_000),
    onProgress: () => undefined,
  })
  if (!article.markdown.trim()) throw new Error('真实模型成稿为空。')

  // 这本书只用于跑真实模型链路，用完必须删掉：否则每次 --e2e-real 都会在用户书库里留一本幽灵书。
  const book = insertBook(
    { title: '真实模型 E2E', author: '', format: 'text', filePath: path.join(os.tmpdir(), 'thinread-e2e-real.txt') },
    [{ title: '专注与环境', text: CHAPTER_TEXT, html: null }],
  )
  try {
    const chapter = getChapters(book.id)[0]!
    const podcast = await runLab({
      config: {
        provider: labSettings.provider,
        baseUrl: labSettings.baseUrl,
        model: labSettings.model,
        apiKey: labSettings.apiKey,
      },
      demo: false,
      request: { tool: 'podcast', bookIds: [book.id], chapterId: chapter.id },
    })
    const aTurns = (podcast.markdown.match(/^A\s*[：:]/gm) ?? []).length
    const bTurns = (podcast.markdown.match(/^B\s*[：:]/gm) ?? []).length
    if (aTurns < 2 || bTurns < 2) throw new Error('真实模型播客脚本没有形成 A/B 对话。')

    const baseSettings = getActiveSettings()
    const formatted = await formatChapter({
      chapterTitle: '专注与环境',
      html: `<p>${CHAPTER_TEXT}</p>`,
      originalText: CHAPTER_TEXT,
      currentHtml: null,
      currentRemoved: [],
      style: DEFAULT_READER_STYLE,
      config: {
        provider: baseSettings.provider,
        baseUrl: baseSettings.baseUrl,
        model: baseSettings.model,
        apiKey: baseSettings.apiKey,
      },
      signal: AbortSignal.timeout(180_000),
    })
    if (!formatted.html.trim()) throw new Error('真实模型排版结果为空。')

    console.log(
      JSON.stringify(
        {
          provider: notesSettings.provider,
          notesModel: notesSettings.model,
          notes: notes.notes.length,
          noteTokens: noteUsage.totalTokens,
          composeModel: composeSettings.model,
          articleChars: article.markdown.length,
          composeTokens: composeUsage.totalTokens,
          podcastChars: podcast.markdown.length,
          podcastTurnsA: aTurns,
          podcastTurnsB: bTurns,
          formatChars: formatted.html.length,
          formatNote: formatted.note.slice(0, 80),
        },
        null,
        2,
      ),
    )
  } finally {
    try {
      deleteBook(book.id)
    } catch {
      // 清理失败不影响测试结论，但会在书架上留一本幽灵书。
    }
  }
}


/** 只跑「标准档 + 缓存」的真实模型检查；不写成稿/播客，成本最低。 */
export async function runRealNotesE2e(): Promise<void> {
  const settings = getActiveSettings('notes')
  if (settings.provider === 'demo' || (!settings.apiKey && settings.provider !== 'ollama' && settings.provider !== 'lmstudio')) {
    throw new Error('SETUP REQUIRED：请先在设置里配置真实模型和 API Key。')
  }
  const chapterText = [
    '专注不是把注意力锁死在一个点上，而是不断把走神的自己带回来。',
    '许多人以为自己缺乏意志力，其实缺的是回到任务上的动作。',
    '作者提出，真正可靠的方法不是禁止分心，而是缩短发现自己分心的时间。',
    '当你能更早觉察，就更容易在注意力漂走之前把它拉回来。',
    '环境设计比反复下决心更有效：把诱人的选项移出视线，减少一次选择需要消耗的注意力。',
    '这并不是否认意志的作用，而是把意志用在设计环境上，而不是用在每一次抵抗诱惑上。',
    '注意力像一束窄光，照到哪里，哪里才会变成行动。',
    '把手机放到另一个房间，比在桌边反复对自己说“不要看”更可靠。',
    '真正难的从来不是知道该做什么，而是在分心发生的瞬间发现自己已经分心。',
    '所以训练的重点不是延长专注，而是缩短回到任务的时间。',
    '每一次觉察都是一次微小的复位，复位越多，越不需要靠情绪推动自己。',
    '环境不是背景，它是一组提前做好的选择。',
    '把重要的东西放在伸手可及的地方，把诱人的东西放远一点，行为就会改变。',
    '意志力应该留给真正重要的取舍，而不是消耗在每天几十次的抵抗里。',
    '这就是为什么改变环境往往比发誓更有效。',
    '读一本书也是一样：先清掉会让你分心的入口，再决定要读哪一页。',
    '当选择变少，行动反而变快。',
    '不是所有分心都需要被消灭，有些只是提醒你该休息了。',
    '关键是能分辨哪一种分心是逃避，哪一种分心是身体在求救。',
    '把这个问题想清楚，专注就不再是一场苦役。',
  ].join('')
  const longer = `${chapterText}${chapterText}${chapterText}`
  const config = {
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    model: settings.model,
    apiKey: settings.apiKey,
  }
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinread-notes-cache-'))
  // 缓存目录里有模型原始输出，必须无条件删除：两次生成之间或之后的任一断言抛错都不能跳过清理。
  try {
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    // 两次调用必须落在**同一份**入参上（缓存 key 由它算出）。写成两份字面量时，任何一次字段
    // 漂移都会让第二次变成「另一章」，于是断言失败被伪装成缓存 bug。
    const args = {
      bookTitle: '真实模型标准档基线',
      chapterTitle: '专注与环境',
      chapterText: longer,
      chapterHtml: '',
      config,
      demo: false,
      mode: 'standard' as const,
      cacheDir,
    }
    const startedAt = Date.now()
    const first = await generateChapterNotes({ ...args, usage }, () => undefined, AbortSignal.timeout(300_000))
    const firstMs = Date.now() - startedAt
    // 第二次调用的全部前提是「第一次真的把缓存写到盘上了」。`writeNotesCache` 内部会静默吞掉
    // 写盘失败，一旦没落盘，第二次就不是命中缓存，而是把整章重新生成一遍：真花 token，
    // 还会被更短的超时打断，抛出底层 AbortError 而不是下面那句可读文案。先按同一个 key
    // 断言缓存文件确实存在，把「缓存没写下来」与「缓存 key 不匹配」分开暴露。
    const cacheFile = path.join(cacheDir, 'notes', `${notesCacheKey(args)}.json`)
    if (!fs.existsSync(cacheFile)) {
      throw new Error(
        `第一次生成没有写出缓存文件（${cacheFile}）：第二次调用会重新花一次真实 token，已中止。请检查缓存目录的权限与磁盘空间。`,
      )
    }
    const cachedStartedAt = Date.now()
    let second: Awaited<ReturnType<typeof generateChapterNotes>>
    try {
      // 命中缓存只需读一次 JSON，30 秒足够；真的发起了请求也要在 30 秒内失败并说清原因，
      // 而不是让底层超时把「缓存没命中」伪装成网络错误。
      second = await generateChapterNotes(args, () => undefined, AbortSignal.timeout(30_000))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`第二次生成本该命中缓存，却真的向模型发了请求（已中止）：${message}`)
    }
    const cachedMs = Date.now() - cachedStartedAt

    if (first.notes.length === 0) throw new Error('真实模型没有返回任何笔记。')
    if (first.report.degraded?.length) throw new Error(`真实模型生成出现降级：${JSON.stringify(first.report.degraded)}`)
    if (!second.report.cached) throw new Error('第二次生成没有命中内容哈希缓存。')
    if (second.report.usage?.totalTokens !== 0) throw new Error('缓存命中仍然消耗了 token。')
    if (second.notes.length !== first.notes.length) throw new Error('缓存结果与首次生成不一致。')

    console.log(
      JSON.stringify(
        {
          provider: settings.provider,
          model: settings.model,
          mode: first.report.mode,
          firstMs,
          tokens: usage,
          inputChars: longer.length,
          condensedChars: first.report.condensedChars,
          ratio: first.report.ratio,
          cards: first.report.cards,
          divergences: first.report.divergences,
          fidelityMissing: first.report.fidelityMissing,
          notes: first.notes.length,
          cached: second.report.cached,
          cachedTokens: second.report.cachedTokens,
          cachedMs,
        },
        null,
        2,
      ),
    )
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true })
  }
}
