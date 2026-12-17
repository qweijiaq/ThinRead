import { registerLibraryContentNotesIpc } from './library-content-notes.js'

import path from 'node:path'

import { app, ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'

import { logErrorEvent } from '../logger.js'
import { getActiveSettings, isDemoMode } from '../settings.js'
import { isMissingApiKey } from '../ai/provider.js'
import {  semanticSearchNotes, warmSemanticIndex } from '../semantic.js'
import { traceAsync } from '../ai/trace.js'

import { 
  getBookSummary,
  getChapter,
  getChapters,
  getContent,
  getNote,
  listContent,
  listLibraryNotes,
  listLibraryNotesPage,
  getLibraryNoteAudit,
  listLibraryTags,
  listNotes,
  listRelatedNotes,
  mergeNotes,
  mergeNoteTags,
  saveLabArtifact,
  // 成书质量元数据与译文台账（`electron/db-content.ts`）。
  saveNoteDivergences,
  saveNoteReport,
  listBackgroundTasks,
  upsertBackgroundTask,
  updateBackgroundTask } from '../db.js'






















import { searchLibrary } from '../search.js'
import type { SearchResult } from '../../shared/types.js'
import { optimizeShareCopy } from '../ai/share-copy.js'
import { auditXhsCoverage } from '../ai/xhs-coverage.js'
import { publishAiJob } from '../ai/jobs.js'
import {
  analyzePdfPage,
  checkQuizAnswer,
  generateRelationGraph,
  findDuplicateNotes,
  generateQuiz,
  labChat,
  marginNote,
  runLab,
  suggestConceptMerges,
} from '../ai/lab.js'
import { expandPoint, generateChapterNotes } from '../ai/notes.js'
import { askChapter, evaluateExplanation } from '../ai/tutor.js'
import { generateSessionSummary } from '../ai/session-summary.js'
import { buildKnowledgeMap } from '../knowledge-map.js'

import { searchIndexAsync } from '../search-index.js'
import type {
  AiJobCancelTarget,
  BookGenerationDoneEvent,
  BookGenerationProgress,
  LabRequest,
  LabToolId,
} from '../../shared/types.js'
import {
  aiJobCancelArgs,
  bookGenerateArgs,
  bookIdArgs,
  labChatStreamArgs,
  labMarginNoteArgs,
  labMergeNotesArgs,
  labMergeTagsArgs,
  labPdfPageArgs,
  labQuizArgs,
  labQuizCheckArgs,
  labRunArgs,
  libraryFilterArgs,
  libraryTagsArgs,
  notesCompareArgs,
  noteIdArgs,
  notesGenerateArgs,
  readerSummaryArgs,
  searchArgs,
  shareCopyArgs,
  tutorAskStreamArgs,
  tutorEvaluateArgs,
  tutorEvaluateStreamArgs,
  xhsCoverageArgs } from '../../shared/ipc-schemas.js'



















import { parseIpc } from './parse.js'

const COVERAGE_PAGE_CHAPTERS = 120

/** 作为实验台请求返回。 */
function asLabRequest(request: Omit<LabRequest, 'tool'> & { tool: string }): LabRequest {
  return { ...request, tool: request.tool as LabToolId }
}

/** 注册书库实验台笔记IPC。 */
export function registerLibraryLabNotesIpc(ctx: {
  getWindow: () => BrowserWindow | null
  dataDir: string
  autoBackup: (label: string) => Promise<unknown>
  beginLabSignal: (...args: any[]) => any
  tutorContextFor: (...args: any[]) => any
  notifyPreviousTaskCancelled: (sender: any) => void
  getActiveLab: () => AbortController | null
  setActiveLab: (controller: AbortController | null) => void
  createDeltaThrottle: (...args: any[]) => any
  beginNotesRun: (...args: any[]) => any
  generateChapterToDb: (...args: any[]) => any
  patchAiJob: (...args: any[]) => any
  tutorRequests: any
  getActiveSummary: () => AbortController | null
  setActiveSummary: (controller: AbortController | null) => void
  getActiveCompare: () => AbortController | null
  setActiveCompare: (controller: AbortController | null) => void
  cancelNotesRuns: (...args: any[]) => void
}): void {
  const { getWindow, autoBackup, beginLabSignal, beginNotesRun, generateChapterToDb, patchAiJob, tutorRequests, cancelNotesRuns, tutorContextFor, createDeltaThrottle, notifyPreviousTaskCancelled } = ctx
  ipcMain.handle('tasks:list', () => listBackgroundTasks())

  // 搜索框每敲一个字都会打进来：同 term 的在途请求合并，结果再做 2 秒短缓存，
  // 避免 LIKE 回退扫描随击键重复执行。
  const searchInFlight = new Map<string, Promise<SearchResult[]>>()
  const searchCache = new Map<string, { at: number; value: SearchResult[] }>()
  ipcMain.handle('library:search', async (_event, rawQuery: unknown) => {
    const [query] = parseIpc('library:search', searchArgs, [rawQuery])
    const term = query.replace(/\s+/g, ' ').trim()
    if (!term) return []
    const cached = searchCache.get(term)
    if (cached && Date.now() - cached.at < 2_000) return cached.value
    const running = searchInFlight.get(term)
    if (running) return running
    const request = (async (): Promise<SearchResult[]> => {
      try {
        return (await searchIndexAsync(term)) ?? searchLibrary(term)
      } finally {
        searchInFlight.delete(term)
      }
    })()
    searchInFlight.set(term, request)
    const value = await request
    if (searchCache.size > 32) searchCache.clear()
    searchCache.set(term, { at: Date.now(), value })
    return value
  })

  ipcMain.handle('library:search-semantic', async (_event, rawQuery: unknown) => {
    const [query] = parseIpc('library:search-semantic', searchArgs, [rawQuery])
    if (query.trim().length < 4) return []
    const semantic = await semanticSearchNotes(query, 12).catch(() => null)
    return (semantic ?? []).map((note) => ({
      type: 'note' as const,
      id: note.id,
      bookId: note.bookId,
      bookTitle: note.bookTitle,
      chapterId: note.chapterId,
      chapterTitle: note.chapterTitle,
      title: note.title,
      snippet: note.content.replace(/\s+/g, ' ').trim().slice(0, 180),
      updatedAt: null,
      source: 'semantic' as const,
      score: note.score,
    }))
  })

  ipcMain.handle('library:notes', (_event, rawFilter: unknown) => {
    const [filter] = parseIpc('library:notes', libraryFilterArgs, [rawFilter])
    return listLibraryNotes(filter ?? {})
  })

  ipcMain.handle('library:notes-page', (_event, rawFilter: unknown) => {
    const [filter] = parseIpc('library:notes-page', libraryFilterArgs, [rawFilter])
    return listLibraryNotesPage(filter ?? {})
  })

  ipcMain.handle('library:notes-audit', (_event, rawFilter: unknown) => {
    const [filter] = parseIpc('library:notes-audit', libraryFilterArgs, [rawFilter])
    return getLibraryNoteAudit(filter ?? {})
  })

  ipcMain.handle('library:tags', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('library:tags', libraryTagsArgs, [rawBookId])
    return listLibraryTags(bookId ?? null)
  })

  ipcMain.handle('tutor:evaluate', async (_event, rawChapterId: unknown, rawExplanation: unknown) => {
    const [chapterId, explanation] = parseIpc('tutor:evaluate', tutorEvaluateArgs, [rawChapterId, rawExplanation])
    const config = getActiveSettings()
    return traceAsync(
      { step: 'tutor-feynman', scope: chapterId, model: config.model, promptVersion: 'tutor-v1' },
      () =>
        evaluateExplanation({
          config,
          demo: isDemoMode(),
          context: tutorContextFor(chapterId),
          explanation,
        }),
    )
  })

  ipcMain.handle(
    'tutor:ask-stream',
    async (
      event,
      rawChapterId: unknown,
      rawQuestion: unknown,
      rawHistory: unknown,
      rawMode: unknown,
      rawRequestId: unknown,
    ) => {
      const [chapterId, question, history, mode, requestId] = parseIpc(
        'tutor:ask-stream',
        tutorAskStreamArgs,
        [rawChapterId, rawQuestion, rawHistory, rawMode, rawRequestId],
      )
      /** 流式发送导师提问的增量文本。 */
      const send = (text: string): void => {
        if (!event.sender.isDestroyed()) event.sender.send('tutor:ask-delta', { id: requestId, text })
      }
      const config = getActiveSettings()
      // 同一章只保留最后一次追问：切章/重新生成会把上一轮真正停掉，而不是继续跑完计费。
      const slotKey = `${event.sender.id}:${chapterId}:ask`
      const signal = tutorRequests.begin(slotKey)
      const delta = createDeltaThrottle(send)
      try {
        return await traceAsync(
          { step: 'tutor-ask', scope: chapterId, model: config.model, promptVersion: 'tutor-v1' },
          () =>
            askChapter(
              {
                config,
                demo: isDemoMode(),
                context: tutorContextFor(chapterId),
                question,
                history,
                mode,
                signal,
              },
              (text) => delta.push(text),
            ),
        )
      } finally {
        delta.finish()
        tutorRequests.finish(slotKey, signal)
      }
    },
  )

  ipcMain.handle('tutor:evaluate-stream', async (event, rawChapterId: unknown, rawExplanation: unknown, rawRequestId: unknown) => {
    const [chapterId, explanation, requestId] = parseIpc('tutor:evaluate-stream', tutorEvaluateStreamArgs, [
      rawChapterId,
      rawExplanation,
      rawRequestId,
    ])
    /** 流式发送费曼复述的增量文本。 */
    const send = (text: string): void => {
      if (!event.sender.isDestroyed()) event.sender.send('tutor:feynman-delta', { id: requestId, text })
    }
    const config = getActiveSettings()
    const slotKey = `${event.sender.id}:${chapterId}:feynman`
    const signal = tutorRequests.begin(slotKey)
    const delta = createDeltaThrottle(send)
    try {
      return await traceAsync(
        { step: 'tutor-feynman', scope: chapterId, model: config.model, promptVersion: 'tutor-v1' },
        () =>
          evaluateExplanation(
            {
              config,
              demo: isDemoMode(),
              context: tutorContextFor(chapterId),
              explanation,
              signal,
            },
            (text) => delta.push(text),
          ),
      )
    } finally {
      delta.finish()
      tutorRequests.finish(slotKey, signal)
    }
  })

  ipcMain.handle('reader:summary', async (_event, rawInput: unknown) => {
    const [input] = parseIpc('reader:summary', readerSummaryArgs, [rawInput])
    const chapter = getChapter(input.chapterId)
    const book = getBookSummary(chapter.bookId)
    if (!book) throw new Error('找不到章节所属的书。')
    const minutes = Math.max(1, Math.min(24 * 60, Math.round(Number(input.minutes) || 1)))
    const config = getActiveSettings('notes')
    ctx.getActiveSummary()?.abort()
    const controller = new AbortController()
    ctx.setActiveSummary(controller)
    try {
      return await traceAsync(
        { step: 'reader-summary', scope: chapter.id, model: config.model, promptVersion: 'reader-summary-v2' },
        () =>
          generateSessionSummary({
            config,
            demo: isDemoMode(),
            bookTitle: book.title,
            chapterTitle: chapter.title,
            chapterText: chapter.text,
            notes: listNotes(chapter.bookId, chapter.id).slice(0, 24),
            minutes,
            signal: controller.signal,
          }),
      )
    } finally {
      if (ctx.getActiveSummary() === controller) ctx.setActiveSummary(null)
    }
  })

  ipcMain.handle('reader:summary-cancel', () => {
    ctx.getActiveSummary()?.abort()
    ctx.setActiveSummary(null)
  })

  ipcMain.handle('map:get', () => {
    const map = buildKnowledgeMap()
    if (!map.semanticReady && map.displayedNotes > 0) warmSemanticIndex()
    return map
  })

  ipcMain.handle('lab:run', async (event, rawRequest: unknown) => {
    const [request] = parseIpc('lab:run', labRunArgs, [rawRequest])
    const config = getActiveSettings('lab')
    return traceAsync(
      { step: `lab-run:${request.tool}`, model: config.model, promptVersion: 'lab-v1' },
      () => runLab({ config, demo: isDemoMode(), request: asLabRequest(request), signal: beginLabSignal(event.sender) }),
    )
  })

  ipcMain.handle('lab:chat-stream', async (event, rawRequest: unknown, rawHistory: unknown, rawRequestId: unknown) => {
    const [request, history, requestId] = parseIpc('lab:chat-stream', labChatStreamArgs, [
      rawRequest,
      rawHistory,
      rawRequestId,
    ])
    const config = getActiveSettings('lab')
    /** 流式发送实验台对话的增量文本。 */
    const send = (text: string): void => {
      if (!event.sender.isDestroyed()) event.sender.send('lab:chat-delta', { id: requestId, text })
    }
    const delta = createDeltaThrottle(send)
    try {
      return await traceAsync(
        { step: `lab-chat:${request.tool}`, model: config.model, promptVersion: 'lab-chat-v1' },
        () =>
          labChat(
            {
              config,
              demo: isDemoMode(),
              request: asLabRequest(request),
              history,
              signal: beginLabSignal(event.sender),
            },
            (text) => delta.push(text),
          ),
      )
    } finally {
      delta.finish()
    }
  })

  ipcMain.handle('lab:margin-note', async (event, rawChapterId: unknown, rawQuote: unknown) => {
    const [chapterId, quote] = parseIpc('lab:margin-note', labMarginNoteArgs, [rawChapterId, rawQuote])
    const config = getActiveSettings('lab')
    return traceAsync(
      { step: 'lab-margin-note', scope: chapterId, model: config.model, promptVersion: 'lab-v1' },
      () => marginNote({ config, demo: isDemoMode(), chapterId, quote, signal: beginLabSignal(event.sender) }),
    )
  })

  ipcMain.handle('lab:quiz', async (event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('lab:quiz', labQuizArgs, [rawChapterId])
    const config = getActiveSettings('lab')
    return traceAsync(
      { step: 'lab-quiz', scope: chapterId, model: config.model, promptVersion: 'lab-quiz-v1' },
      () => generateQuiz({ config, demo: isDemoMode(), chapterId, signal: beginLabSignal(event.sender) }),
    )
  })

  ipcMain.handle('lab:quiz-check', async (event, rawChapterId: unknown, rawQuestion: unknown, rawAnswer: unknown) => {
    const [chapterId, question, answer] = parseIpc('lab:quiz-check', labQuizCheckArgs, [
      rawChapterId,
      rawQuestion,
      rawAnswer,
    ])
    const config = getActiveSettings('lab')
    return traceAsync(
      { step: 'lab-quiz-check', scope: chapterId, model: config.model, promptVersion: 'lab-quiz-v1' },
      () =>
        checkQuizAnswer({
          config,
          demo: isDemoMode(),
          chapterId,
          question,
          answer,
          signal: beginLabSignal(event.sender),
        }),
    )
  })

  ipcMain.handle('lab:concept-merges', async (event) => {
    const config = getActiveSettings('lab')
    return traceAsync(
      { step: 'lab-concept-merges', model: config.model, promptVersion: 'lab-v1' },
      () => suggestConceptMerges({ config, demo: isDemoMode(), signal: beginLabSignal(event.sender) }),
    )
  })

  ipcMain.handle('lab:merge-tags', async (_event, rawTags: unknown, rawCanonical: unknown) => {
    const [tags, canonical] = parseIpc('lab:merge-tags', labMergeTagsArgs, [rawTags, rawCanonical])
    await autoBackup('合并概念标签前')
    return mergeNoteTags(tags, canonical)
  })

  ipcMain.handle('lab:duplicates', () => findDuplicateNotes())

  ipcMain.handle('lab:merge-notes', async (_event, rawKeepId: unknown, rawMergeId: unknown) => {
    const [keepId, mergeId] = parseIpc('lab:merge-notes', labMergeNotesArgs, [rawKeepId, rawMergeId])
    await autoBackup('合并卡片前')
    return mergeNotes(keepId, mergeId)
  })

  ipcMain.handle('lab:relation-graph', async (event, rawBookId: unknown) => {
    const [bookId] = parseIpc('lab:relation-graph', bookIdArgs, [rawBookId])
    const config = getActiveSettings('lab')
    const graph = await traceAsync(
      { step: 'lab-relation-graph', scope: bookId, model: config.model, promptVersion: 'relation-v2' },
      () =>
        generateRelationGraph({
          config,
          demo: isDemoMode(),
          bookId,
          signal: beginLabSignal(event.sender),
          /** 处理进度更新事件。 */
          onProgress: (stage) => {
            if (!event.sender.isDestroyed()) event.sender.send('relation:progress', { stage })
          },
        }),
    )
    saveLabArtifact({
      tool: 'relation-graph',
      scope: `book:${bookId}`,
      title: graph.title,
      content: JSON.stringify(graph),
      kind: 'graph',
      bookId,
      meta: JSON.stringify({ bookId, genre: graph.genre }),
    })
    return graph
  })

  ipcMain.handle('lab:pdf-page', async (event, rawBookId: unknown, rawPage: unknown) => {
    const [bookId, page] = parseIpc('lab:pdf-page', labPdfPageArgs, [rawBookId, rawPage])
    const config = getActiveSettings('lab')
    return traceAsync(
      { step: 'lab-pdf-page', scope: `${bookId}:${page}`, model: config.model, promptVersion: 'lab-v1' },
      () => analyzePdfPage({ config, demo: isDemoMode(), bookId, page, signal: beginLabSignal(event.sender) }),
    )
  })

  ipcMain.handle('lab:cancel', () => {
    ctx.getActiveLab()?.abort()
    ctx.setActiveLab(null)
  })

  ipcMain.handle('share:optimize-copy', async (_event, rawInput: unknown) => {
    const [input] = parseIpc('share:optimize-copy', shareCopyArgs, [rawInput])
    return optimizeShareCopy({
      config: getActiveSettings('notes'),
      demo: isDemoMode(),
      title: input.title?.slice(0, 120) ?? '',
      body: input.body.slice(0, 20_000),
      kind: input.kind?.slice(0, 20),
    })
  })

  ipcMain.handle('xhs:coverage', async (event, rawInput: unknown) => {
    const [input] = parseIpc('xhs:coverage', xhsCoverageArgs, [rawInput])
    const book = getBookSummary(input.bookId)
    if (!book) throw new Error('找不到这本书。')
    // Wave B 分页：不再「只取前 120 章」硬砍全书。`cursor` 是页首章节在全书中的下标
    // （渲染层透传依赖 `shared/ipc-schemas.ts` 给 `xhsCoverageArgs` 补 `cursor` 字段，
    // 该文件由其它代理维护；这里对未透传的情况按 0 处理，行为与旧版第一页一致）。
    const start = Math.max(0, Math.floor(Number((input as { cursor?: unknown }).cursor ?? 0) || 0))
    const visible = input.chapterId ? null : getChapters(input.bookId).filter((chapter) => !chapter.hidden)
    let chapters: { id: string; title: string; text: string }[]
    let pageEnd = start
    if (input.chapterId) {
      chapters = [getChapter(input.chapterId)]
      pageEnd = start + 1
    } else {
      // 只取本页窗口内的章节正文（每页 ≤120 次查询），不把上千章正文读进内存。
      const page = (visible ?? []).slice(start, start + COVERAGE_PAGE_CHAPTERS)
      chapters = page.map((chapter) => {
        const full = getChapter(chapter.id)
        return { id: full.id, title: full.title, text: full.text }
      })
      pageEnd = start + page.length
    }
    const audit = await auditXhsCoverage({
      config: getActiveSettings('notes'),
      demo: isDemoMode(),
      bookTitle: book.title,
      chapters: chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        text: chapter.text,
      })),
      cards: input.cards,
      cursor: start,
      // 原来这里没有 signal：模型卡住时用户只能干等 120s 超时。用户重新发起检查或
      // 关掉任务时，上一次请求应该立刻停下。
      signal: beginLabSignal(event.sender),
    })
    // 审计模块的游标只看到这里送进来的页；页读完了但全书还有下一章时，把游标顺延到页尾。
    const continued =
      visible && audit.cursor === null && pageEnd < visible.length
        ? { ...audit, cursor: pageEnd, note: `${audit.note}本书共 ${visible.length} 章正文，本次检查到第 ${pageEnd} 章，可继续检查后面的 ${visible.length - pageEnd} 章。` }
        : audit
    return continued
  })

  registerLibraryContentNotesIpc({ getWindow })
  ipcMain.handle('notes:generate', (event, rawChapterId: unknown, rawOptions: unknown) => {
    const [chapterId, options] = parseIpc('notes:generate', notesGenerateArgs, [rawChapterId, rawOptions])
    const chapter = getChapter(chapterId)
    const book = getBookSummary(chapter.bookId)
    if (!book) throw new Error('找不到章节所属的书')

    const run = beginNotesRun(event, chapterId, `chapter:${chapterId}`, chapter.bookId)
    const jobId = `ai-notes:${chapterId}`
    publishAiJob(run.sender, {
      id: jobId,
      kind: 'notes',
      chapterId,
      bookId: chapter.bookId,
      title: chapter.title,
      status: 'running',
      detail: '准备中',
      done: 0,
      total: 0,
      updatedAt: new Date().toISOString(),
    })
    let lastDetail = '准备中'
    const startedAt = Date.now()
    const heartbeat = setInterval(() => {
      if (!run.isCurrent()) return
      const seconds = Math.round((Date.now() - startedAt) / 1000)
      patchAiJob(run.sender, jobId, { detail: `${lastDetail} · 已用 ${seconds} 秒` })
    }, 15_000)

    void (async () => {
      try {
        const result = await generateChapterToDb(
          chapterId,
          run.settings,
          run.controller.signal,
          (partial: any) => {
            if (!run.isCurrent()) return
            run.send('generation:partial', { chapterId, partial })
            const progress = partial.progress
            if (!progress) return
            const detail =
              progress.phase === 'condense'
                ? `读薄 ${progress.done}/${progress.total}`
                : progress.phase === 'cards'
                  ? `提炼知识点 · ${progress.cards} 张`
                  : `扩展 ${progress.done}/${progress.total}`
            lastDetail = detail
            patchAiJob(run.sender, jobId, {
              detail,
              done: progress.done,
              total: Math.max(1, progress.total),
              partial,
            })
          },
          { fresh: options?.fresh === true },
        )
        if (run.controller.signal.aborted || !run.isCurrent()) return
        const cards = result.notes.filter((note: any) => note.kind === 'point').length
        run.send('generation:done', { chapterId, notes: result.notes, report: result.report })
        patchAiJob(run.sender, jobId, {
          status: 'done',
          detail: `完成 · ${cards} 张知识点`,
          done: 1,
          total: 1,
          partial: undefined,
        })
      } catch (error) {
        if (!run.isCurrent()) return
        const aborted = run.controller.signal.aborted
        const message = aborted
          ? '生成已取消'
          : error instanceof Error
            ? error.message
            : String(error)
        run.send('generation:error', { chapterId, message })
        patchAiJob(run.sender, jobId, {
          status: aborted ? 'cancelled' : 'error',
          detail: message,
          error: aborted ? undefined : message,
        })
      } finally {
        clearInterval(heartbeat)
        run.release()
      }
    })()
  })

  ipcMain.handle('notes:generate-book', (event, rawBookId: unknown, rawOptions: unknown) => {
    const [bookId, options] = parseIpc('notes:generate-book', bookGenerateArgs, [rawBookId, rawOptions])
    const book = getBookSummary(bookId)
    if (!book) throw new Error('找不到这本书')

    const visible = getChapters(bookId).filter((chapter) => !chapter.hidden)
    const onlyMissing = options?.onlyMissing !== false
    const existing = new Set(
      listNotes(bookId)
        .filter((note) => note.kind === 'condensed' && note.chapterId && note.content.trim())
        .map((note) => note.chapterId as string),
    )
    const allowed = Array.isArray(options?.chapterIds) ? new Set(options.chapterIds) : null
    const scope = allowed ? visible.filter((chapter) => allowed.has(chapter.id)) : visible
    const targets = scope.filter((chapter) => !onlyMissing || !existing.has(chapter.id))
    const skippedByOption = scope.length - targets.length

    const run = beginNotesRun(event, '', `book:${bookId}`, bookId)
    const { settings, controller, send } = run
    let heartbeat: ReturnType<typeof setInterval> | null = null

    void (async () => {
      const taskId = `notes:${bookId}`
      upsertBackgroundTask({
        id: taskId,
        kind: 'notes',
        bookId,
        targets: targets.map((chapter) => ({ id: chapter.id, title: chapter.title })),
        status: 'running',
      })
      let generated = 0
      let skipped = 0
      const failed: BookGenerationDoneEvent['failed'] = []
      const startedAt = Date.now()
      let currentIndex = 0
      let currentId = ''
      let currentTitle = ''
      let currentDetail = ''
      // 长章节生成耗时较久，定时补发进度心跳，避免界面看起来卡住。
      heartbeat = setInterval(() => {
        if (controller.signal.aborted || !currentTitle) return
        const seconds = Math.round((Date.now() - startedAt) / 1000)
        send('book:generation:progress', {
          bookId,
          chapterId: currentId,
          title: currentTitle,
          index: currentIndex,
          total: targets.length,
          status: 'start',
          done: Math.max(0, currentIndex - 1),
          message: `${currentDetail || '正在生成'} · 已用 ${seconds} 秒`,
        } satisfies BookGenerationProgress)
      }, 15_000)
      // 逐章生成；单章失败只记录并继续，用户取消时立即中断后续章节。
      for (let index = 0; index < targets.length; index++) {
        if (controller.signal.aborted) break
        const meta = targets[index]!
        currentIndex = index + 1
        currentId = meta.id
        currentTitle = meta.title
        currentDetail = '正在生成'
        send('book:generation:progress', {
          bookId,
          chapterId: meta.id,
          title: meta.title,
          index: index + 1,
          total: targets.length,
          status: 'start',
          done: index,
          message: currentDetail,
        } satisfies BookGenerationProgress)
        try {
          const content = getChapter(meta.id)
          if (content.text.trim().length < 80) {
            skipped++
            currentTitle = ''
            currentDetail = '正文太短，已跳过'
            send('book:generation:progress', {
              bookId,
              chapterId: meta.id,
              title: meta.title,
              index: index + 1,
              total: targets.length,
              status: 'skipped',
              done: index + 1,
              message: '正文太短，已跳过',
            } satisfies BookGenerationProgress)
            updateBackgroundTask(taskId, { done: index + 1, failures: failed })
            continue
          }
          // 把单章内部的阶段进度同步为整体进度，供界面显示当前阶段。
          const result = await generateChapterToDb(
            meta.id,
            settings,
            controller.signal,
            (partial: any) => {
              send('generation:partial', { chapterId: meta.id, partial })
              const progress = partial.progress
              if (!progress) return
              currentDetail =
                progress.phase === 'condense'
                  ? `读薄 ${progress.done}/${progress.total} 小节`
                  : progress.phase === 'cards'
                    ? `提炼知识点 · ${progress.cards} 张卡片`
                    : `扩展 ${progress.done}/${progress.total} 张卡片`
              send('book:generation:progress', {
                bookId,
                chapterId: meta.id,
                title: meta.title,
                index: index + 1,
                total: targets.length,
                status: 'start',
                done: index,
                message: currentDetail,
              } satisfies BookGenerationProgress)
            },
            { fresh: options?.onlyMissing === false },
          )
          generated++
          currentTitle = ''
          send('generation:done', { chapterId: meta.id, notes: result.notes, report: result.report })
          send('book:generation:progress', {
            bookId,
            chapterId: meta.id,
            title: meta.title,
            index: index + 1,
            total: targets.length,
            status: 'done',
            done: index + 1,
            notes: result.notes.length,
          } satisfies BookGenerationProgress)
          updateBackgroundTask(taskId, { done: index + 1, failures: failed })
        } catch (error) {
          currentTitle = ''
          if (controller.signal.aborted) {
            send('generation:error', { chapterId: meta.id, message: '生成已取消' })
            break
          }
          const message = error instanceof Error ? error.message : String(error)
          failed.push({ chapterId: meta.id, title: meta.title, message })
          send('generation:error', { chapterId: meta.id, message })
          send('book:generation:progress', {
            bookId,
            chapterId: meta.id,
            title: meta.title,
            index: index + 1,
            total: targets.length,
            status: 'error',
            done: index + 1,
            message,
          } satisfies BookGenerationProgress)
          updateBackgroundTask(taskId, { done: index + 1, failures: failed })
        }
      }
      // 只有仍是当前任务时才广播最终结果，避免旧任务覆盖新任务。
      if (!run.isSuperseded()) {
        updateBackgroundTask(taskId, {
          status: controller.signal.aborted ? 'paused' : failed.length > 0 ? 'error' : 'done',
          done: generated + skipped + failed.length,
          failures: failed,
        })
        send('book:generation:done', {
          bookId,
          generated,
          skipped,
          existing: skippedByOption,
          failed,
          cancelled: controller.signal.aborted,
        } satisfies BookGenerationDoneEvent)
      }
    })()
      .catch((error: unknown) => {
        // 任务初始化或收尾失败时也要给出最终事件，避免界面一直转圈。
        logErrorEvent('notes:generate-book', error instanceof Error ? error.message : String(error))
        send('book:generation:done', {
          bookId,
          generated: 0,
          skipped: 0,
          existing: 0,
          failed: [{ chapterId: '', title: book.title, message: error instanceof Error ? error.message : String(error) }],
          cancelled: false,
        } satisfies BookGenerationDoneEvent)
      })
      .finally(() => {
        if (heartbeat) clearInterval(heartbeat)
        run.release()
      })
  })

  ipcMain.handle('notes:cancel', (event, rawTarget: AiJobCancelTarget | undefined = undefined) => {
    const [target] = parseIpc('notes:cancel', aiJobCancelArgs, [rawTarget])
    cancelNotesRuns(target, event.sender)
  })

  ipcMain.handle('notes:compare', async (event, rawInput: unknown) => {
    const [input] = parseIpc('notes:compare', notesCompareArgs, [rawInput])
    if (isDemoMode()) throw new Error('演示模式不支持模型对比，请先配置真实模型。')
    const model = input.model.trim()
    if (!model) throw new Error('请填写对比模型 ID。')
    const chapter = getChapter(input.chapterId)
    const book = getBookSummary(chapter.bookId)
    if (!book) throw new Error('找不到章节所属的书。')
    const base = listContent({ tool: 'chapter-notes', chapterId: chapter.id, limit: 1 })[0]
    if (!base) throw new Error('这一章还没有生成过笔记，先生成一版再对比。')
    const config = { ...getActiveSettings('notes'), model }
    if (isMissingApiKey(config)) throw new Error('对比模型还没有配置 API Key。')
    if (ctx.getActiveCompare()) notifyPreviousTaskCancelled(event.sender)
    ctx.getActiveCompare()?.abort()
    const controller = new AbortController()
    ctx.setActiveCompare(controller)
    try {
      const result = await traceAsync(
        { step: 'notes-compare', scope: chapter.id, model, promptVersion: 'notes-compare-v1' },
        () =>
          generateChapterNotes(
            {
              bookTitle: book.title,
              chapterTitle: chapter.title,
              chapterText: chapter.text,
              chapterHtml: chapter.formattedHtml ?? chapter.html ?? '',
              config,
              genre: book.genre,
              mode: config.generationMode,
              visionMode: config.visionMode,
              lookupRelatedNotes: (concepts: string[]) =>
                listRelatedNotes(chapter.bookId, concepts, 4).map((item) => ({
                  bookTitle: item.bookTitle,
                  chapterTitle: item.chapterTitle ?? '',
                  title: item.title,
                  content: item.content.slice(0, 300),
                })),
              demo: false,
              cacheDir: path.join(app.getPath('userData'), 'notes-cache'),
              fresh: true,
            },
            () => undefined,
            controller.signal,
          ),
      )
      const artifact = saveLabArtifact({
        tool: 'chapter-notes',
        scope: `chapter:${chapter.id}`,
        title: `${book.title} · ${chapter.title} · 对比 ${model}`,
        kind: 'notes',
        bookId: chapter.bookId,
        chapterId: chapter.id,
        content: JSON.stringify({ notes: result.notes, report: result.report }),
        meta: JSON.stringify({ bookId: chapter.bookId, chapterId: chapter.id, chapterTitle: chapter.title, model }),
      })
      const compare = getContent(artifact.id)
      if (!compare) throw new Error('对比结果保存失败。')
      return { base, compare }
    } finally {
      if (ctx.getActiveCompare() === controller) ctx.setActiveCompare(null)
    }
  })

  ipcMain.handle('notes:expand', async (_event, rawNoteId: unknown) => {
    const [noteId] = parseIpc('notes:expand', noteIdArgs, [rawNoteId])
    const note = getNote(noteId)
    const chapter = note.chapterId ? getChapter(note.chapterId) : null
    const book = chapter ? getBookSummary(chapter.bookId) : null
    const hadDivergences = note.divergences.length > 0
    const relatedNotes = listRelatedNotes(note.bookId, note.tags, 4).map((item) => ({
      bookTitle: item.bookTitle,
      chapterTitle: item.chapterTitle ?? '',
      title: item.title,
      content: item.content.slice(0, 300),
    }))
    const divergences = await expandPoint({
      bookTitle: book?.title ?? '',
      chapterTitle: chapter?.title ?? '',
      point: note.content,
      quote: note.quote ?? '',
      section: note.section ?? '',
      config: getActiveSettings('notes'),
      relatedNotes,
    })
    saveNoteDivergences(noteId, divergences)
    if (!hadDivergences && divergences.length > 0 && chapter?.noteReport) {
      saveNoteReport(chapter.id, {
        ...chapter.noteReport,
        divergences: chapter.noteReport.divergences + divergences.length,
      })
    }
    return getNote(noteId)
  })

}
