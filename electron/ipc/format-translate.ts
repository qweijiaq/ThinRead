


import {  ipcMain } from 'electron'

import { escapeHtml } from '../../shared/escape-html.js'

import { logErrorEvent } from '../logger.js'
import { 
  getBookStyle,
  getBookSummary,
  getBookTranslationInfo,
  getChapter,
  getChapters,
  saveBookStyle,
  saveChapterFormat,
  saveChapterTranslation,
  saveLabArtifact,
  // 成书质量元数据与译文台账（`electron/db-content.ts`）。
  chapterTranslationIsComplete,
  recordChapterTranslationOutcome,
  upsertBackgroundTask,
  updateBackgroundTask } from '../db.js'























import { 
  patchAiJob,
  publishAiJob,
  type JobSender } from '../ai/jobs.js'




import { formatChapter as formatChapterWithAI, FORMAT_PROMPT_VERSION } from '../ai/format.js'
import { translateChapter } from '../ai/translate.js'
import { runBookTranslation, selectTranslatableChapters } from '../book-translate.js'






import { traceAsync } from '../ai/trace.js'





import { getActiveSettings } from '../settings.js'



import { htmlToText } from '../html.js'




import type {
  AiJobCancelTarget,
  BookFormatDoneEvent,
  BookFormatProgress,
  BookTranslationDoneEvent,
  BookTranslationProgress,
  FormatChapterOptions,
  FormatResult } from '../../shared/types.js'


















import { 
  aiJobCancelArgs,
  bookFormatArgs,
  bookIdArgs,
  bookTranslateArgs,
  chapterFormatArgs,
  chapterIdArgs } from '../../shared/ipc-schemas.js'






























import { parseIpc } from '../ipc/parse.js'
/**
 * `LabRequest.tool` 是 `LabToolId` 联合类型，但 `shared/types.ts` 没有为它维护可派生
 * `z.enum` 的常量数组；边界 schema 只约束类型与长度，未注册的 tool 由 `runLab`/`labChat`
 * 的注册表查找回「这个工作台任务暂不支持」拒掉，这里只做类型归一。
 */
let activeFormat: AbortController | null = null
let activeFormatBookId: string | null = null
const activeChapterFormats = new Map<string, AbortController>()
const activeTranslations = new Map<string, AbortController>()
const activeBookTranslations = new Map<string, AbortController>()

/** 取消进行中的格式化任务。 */
export function cancelFormats(target?: AiJobCancelTarget, sender?: JobSender | null): void {
  for (const [chapterId, controller] of activeChapterFormats) {
    if (target?.chapterId && chapterId !== target.chapterId) continue
    if (target?.bookId) {
      try {
        if (getChapter(chapterId).bookId !== target.bookId) continue
      } catch {
        continue
      }
    }
    controller.abort()
    activeChapterFormats.delete(chapterId)
    patchAiJob(sender ?? null, `ai-format:${chapterId}`, {
      status: 'cancelled',
      detail: '已取消',
      error: undefined })
  }
  if (!target?.chapterId && (!target?.bookId || activeFormatBookId === target.bookId)) {
    activeFormat?.abort()
    activeFormat = null
    activeFormatBookId = null
  }
}

/** 取消翻译任务。 */
export function cancelTranslations(target?: AiJobCancelTarget, sender?: JobSender | null): void {
  // 全书翻译独占一本书；按书取消时连同它内部的章节任务一起停掉。
  if (!target?.chapterId) {
    for (const [bookId, controller] of activeBookTranslations) {
      if (target?.bookId && bookId !== target.bookId) continue
      controller.abort()
      activeBookTranslations.delete(bookId)
    }
  }
  for (const [chapterId, controller] of activeTranslations) {
    if (target?.chapterId && chapterId !== target.chapterId) continue
    if (target?.bookId) {
      try {
        if (getChapter(chapterId).bookId !== target.bookId) continue
      } catch {
        // 章节已经不存在时也取消。
      }
    }
    controller.abort()
    activeTranslations.delete(chapterId)
    patchAiJob(sender ?? null, `ai-translate:${chapterId}`, {
      status: 'cancelled',
      detail: '已取消翻译',
      error: undefined })
  }
}

/** 格式化来源HTML。 */
function formatSourceHtml(chapter: ReturnType<typeof getChapter>): string {
  // 图片理解已经写进 formatted_html 时，以它作为排版源，避免再次排版把说明丢掉。
  if (chapter.formattedHtml?.includes('image-understanding')) return chapter.formattedHtml
  return (
    chapter.html ??
    chapter.text
      .split(/\n{2 }/)
      .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
      .join('')
  )
}
/** 格式化章节到数据库。 */
async function formatChapterToDb(
  chapterId: string,
  instruction: string | undefined,
  signal: AbortSignal,
  options: FormatChapterOptions,
  rememberChapterHtml: (chapterId: string) => void,
): Promise<FormatResult> {
  const chapter = getChapter(chapterId)
  const style = getBookStyle(chapter.bookId)
  const config = getActiveSettings()
  const sourceHtml = formatSourceHtml(chapter)
  const sourceText = sourceHtml.includes('image-understanding') ? htmlToText(sourceHtml) : chapter.text
  const result = await traceAsync(
    { step: 'format-chapter', scope: chapterId, model: config.model, promptVersion: FORMAT_PROMPT_VERSION },
    () =>
      formatChapterWithAI({
        chapterTitle: chapter.title,
        html: sourceHtml,
        originalText: sourceText,
        currentHtml: chapter.formattedHtml,
        currentRemoved: chapter.removed,
        instruction,
        style,
        skipReferences: options.skipReferences === true,
        config,
        signal }),
  )
  if (signal?.aborted) throw new Error('排版已取消')
  rememberChapterHtml(chapterId)
  const chars = saveChapterFormat(chapterId, result.html, result.removed)
  const savedStyle = saveBookStyle(chapter.bookId, result.style)
  saveLabArtifact({
    tool: 'chapter-format',
    scope: `chapter:${chapterId}`,
    title: `${chapter.title} · AI 排版`,
    kind: 'format',
    bookId: chapter.bookId,
    chapterId,
    content: JSON.stringify({ html: result.html, removed: result.removed, style: savedStyle, note: result.note }),
    meta: JSON.stringify({ bookId: chapter.bookId, chapterId, chapterTitle: chapter.title }) })
  return {
    chapterId,
    html: result.html,
    removed: result.removed,
    style: savedStyle,
    note: result.note,
    chars }
}

/** 注册格式排版与翻译相关的 IPC 处理器。 */
export function registerFormatTranslateIpc(ctx: { notifyPreviousTaskCancelled: (sender: any) => void; rememberChapterHtml: (chapterId: string) => void }): void {
  const { notifyPreviousTaskCancelled } = ctx
  const rememberChapterHtml = ctx.rememberChapterHtml
  ipcMain.handle('chapters:format', async (event, rawChapterId: unknown, rawInstruction: unknown, rawOptions: unknown) => {
    const [chapterId, instruction, options] = parseIpc('chapters:format', chapterFormatArgs, [
      rawChapterId,
      rawInstruction,
      rawOptions,
    ])
    const previous = activeChapterFormats.get(chapterId)
    if (previous) {
      notifyPreviousTaskCancelled(event.sender)
      previous.abort()
    }
    const chapter = getChapter(chapterId)
    const controller = new AbortController()
    activeChapterFormats.set(chapterId, controller)
    const sender = event.sender
    const jobId = `ai-format:${chapterId}`
    const baseDetail = options?.skipReferences ? '正在排版（忽略参考文献）' : '正在排版'
    publishAiJob(sender, {
      id: jobId,
      kind: 'format',
      chapterId,
      bookId: chapter.bookId,
      title: chapter.title,
      status: 'running',
      detail: baseDetail,
      done: 0,
      total: 1,
      ...(options ? { formatOptions: options } : {}),
      updatedAt: new Date().toISOString() })
    const startedAt = Date.now()
    const heartbeat = setInterval(() => {
      const seconds = Math.round((Date.now() - startedAt) / 1000)
      patchAiJob(sender, jobId, { detail: `${baseDetail} · 已用 ${seconds} 秒` })
    }, 15_000)
    try {
      const result = await formatChapterToDb(chapterId, instruction, controller.signal, options ?? {}, rememberChapterHtml)
      const current = activeChapterFormats.get(chapterId) === controller
      if (current) {
        if (!sender.isDestroyed()) sender.send('chapter:formatted', result)
        patchAiJob(sender, jobId, {
          status: 'done',
          detail: `完成 · ${result.chars.toLocaleString()} 字`,
          done: 1,
          total: 1 })
      }
      return result
    } catch (error) {
      const current = activeChapterFormats.get(chapterId) === controller
      const aborted = controller.signal.aborted
      const message = aborted
        ? '排版已取消'
        : error instanceof Error
          ? error.message
          : String(error)
      if (current) {
        patchAiJob(sender, jobId, {
          status: aborted ? 'cancelled' : 'error',
          detail: message,
          error: aborted ? undefined : message })
      }
      throw error
    } finally {
      clearInterval(heartbeat)
      if (activeChapterFormats.get(chapterId) === controller) activeChapterFormats.delete(chapterId)
    }
  })
  ipcMain.handle('chapters:format-book', (event, rawBookId: unknown, rawOptions: unknown) => {
    const [bookId, options] = parseIpc('chapters:format-book', bookFormatArgs, [rawBookId, rawOptions])
    if (activeFormat) notifyPreviousTaskCancelled(event.sender)
    activeFormat?.abort()
    activeFormat = null
    activeFormatBookId = null
    const book = getBookSummary(bookId)
    if (!book) throw new Error('找不到这本书。')
    const visible = getChapters(bookId).filter((chapter) => !chapter.hidden)
    const onlyMissing = options?.onlyMissing === true
    const allowed = Array.isArray(options?.chapterIds) ? new Set(options.chapterIds) : null
    const scope = allowed ? visible.filter((chapter) => allowed.has(chapter.id)) : visible
    const targets = onlyMissing
      ? scope.filter((chapter) => {
          try {
            return !getChapter(chapter.id).formattedHtml
          } catch {
            return false
          }
        })
      : scope
    // 整本排版接管目标章节：取消这些章节单独跑的排版，避免同一章并发写入。
    for (const chapter of targets) {
      const running = activeChapterFormats.get(chapter.id)
      if (!running) continue
      running.abort()
      activeChapterFormats.delete(chapter.id)
      patchAiJob(event.sender, `ai-format:${chapter.id}`, { status: 'cancelled', detail: '已并入整本排版' })
    }
    let skipped = scope.length - targets.length
    const controller = new AbortController()
    activeFormat = controller
    activeFormatBookId = bookId
    const sender = event.sender
    /** 向发起方发送排版进度事件。 */
    const send = (channel: string, payload: unknown): void => {
      if (!sender.isDestroyed()) sender.send(channel, payload)
    }
    void (async () => {
      const taskId = `format:${bookId}`
      let formatted = 0
      const failed: BookFormatDoneEvent['failed'] = []
      const startedAt = Date.now()
      let currentIndex = 0
      let currentId = ''
      let currentTitle = ''
      let heartbeat: ReturnType<typeof setInterval> | null = null
      try {
        upsertBackgroundTask({
          id: taskId,
          kind: 'format',
          bookId,
          targets: targets.map((chapter) => ({ id: chapter.id, title: chapter.title })),
          status: 'running' })
        heartbeat = setInterval(() => {
          if (controller.signal.aborted || !currentTitle) return
          const seconds = Math.round((Date.now() - startedAt) / 1000)
          send('book:format:progress', {
            bookId,
            chapterId: currentId,
            title: currentTitle,
            index: currentIndex,
            total: targets.length,
            status: 'start',
            done: Math.max(0, currentIndex - 1),
            message: `正在排版 · 已用 ${seconds} 秒` } satisfies BookFormatProgress)
        }, 15_000)
        for (let index = 0; index < targets.length; index++) {
          if (controller.signal.aborted) break
          const meta = targets[index]!
          currentIndex = index + 1
          currentId = meta.id
          currentTitle = meta.title
          send('book:format:progress', {
            bookId,
            chapterId: meta.id,
            title: meta.title,
            index: index + 1,
            total: targets.length,
            status: 'start',
            done: index,
            message: '正在排版' } satisfies BookFormatProgress)
          try {
            const chapter = getChapter(meta.id)
            if (chapter.text.trim().length < 80) {
              skipped++
              currentTitle = ''
              send('book:format:progress', {
                bookId,
                chapterId: meta.id,
                title: meta.title,
                index: index + 1,
                total: targets.length,
                status: 'skipped',
                done: index + 1,
                message: '正文太短，已跳过' } satisfies BookFormatProgress)
              updateBackgroundTask(taskId, { done: index + 1, failures: failed })
              continue
            }
            const result = await formatChapterToDb(meta.id, undefined, controller.signal, {
              skipReferences: options?.skipReferences === true }, rememberChapterHtml)
            formatted++
            currentTitle = ''
            send('chapter:formatted', result)
            send('book:format:progress', {
              bookId,
              chapterId: meta.id,
              title: meta.title,
              index: index + 1,
              total: targets.length,
              status: 'done',
              done: index + 1 } satisfies BookFormatProgress)
            updateBackgroundTask(taskId, { done: index + 1, failures: failed })
          } catch (error) {
            currentTitle = ''
            if (controller.signal.aborted) break
            const message = error instanceof Error ? error.message : String(error)
            failed.push({ chapterId: meta.id, title: meta.title, message })
            send('book:format:progress', {
              bookId,
              chapterId: meta.id,
              title: meta.title,
              index: index + 1,
              total: targets.length,
              status: 'error',
              done: index + 1,
              message } satisfies BookFormatProgress)
            updateBackgroundTask(taskId, { done: index + 1, failures: failed })
          }
        }
        // 被新的整本排版接管时，旧任务不要再覆盖新任务的进度。
        const superseded = activeFormat !== null && activeFormat !== controller
        if (!superseded) {
          updateBackgroundTask(taskId, {
            status: controller.signal.aborted ? 'paused' : failed.length > 0 ? 'error' : 'done',
            done: formatted + skipped + failed.length,
            failures: failed })
          send('book:format:done', {
            bookId,
            formatted,
            skipped,
            failed,
            cancelled: controller.signal.aborted } satisfies BookFormatDoneEvent)
        }
      } catch (error) {
        // 兜底：任何位置抛错都要发最终事件并复位占用，否则界面会一直转圈、槽位一直被占。
        logErrorEvent('chapters:format-book', error instanceof Error ? error.message : String(error))
        const message = error instanceof Error ? error.message : String(error)
        try {
          updateBackgroundTask(taskId, { status: 'error', failures: [...failed, { chapterId: currentId, title: currentTitle || '整本排版', message }] })
        } catch {
          // 任务表写入失败不影响下面的收尾事件。
        }
        send('book:format:done', {
          bookId,
          formatted,
          skipped,
          failed,
          cancelled: controller.signal.aborted } satisfies BookFormatDoneEvent)
      } finally {
        if (heartbeat) clearInterval(heartbeat)
        if (activeFormat === controller) {
          activeFormat = null
          activeFormatBookId = null
        }
      }
    })()
  })
  ipcMain.handle('chapters:format-cancel', (event, rawTarget: AiJobCancelTarget | undefined = undefined) => {
    const [target] = parseIpc('chapters:format-cancel', aiJobCancelArgs, [rawTarget])
    cancelFormats(target, event.sender)
  })
  ipcMain.handle('chapters:translate', (event, rawChapterId: unknown, rawOptions?: unknown) => {
    const [chapterId] = parseIpc('chapters:translate', chapterIdArgs, [rawChapterId])
    const force = Boolean(
      rawOptions && typeof rawOptions === 'object' && (rawOptions as { force?: unknown }).force === true,
    )
    const chapter = getChapter(chapterId)
    const book = getBookSummary(chapter.bookId)
    if (!book) throw new Error('找不到章节所属的书。')
    if (activeBookTranslations.has(chapter.bookId)) {
      throw new Error('全书翻译正在进行，请等它完成后再重试单章。')
    }
    if (!getBookTranslationInfo(chapter.bookId).foreign) {
      throw new Error('这本书看起来主要是中文，不需要翻译。')
    }
    // 有失败段的章节不算「已翻译」：直接回缓存等于把那几段外语永久留在译文里，
    // 用户再怎么点也拿不到完整中文。没有台账记录的旧译文仍按原逻辑跳过，不重复付费。
    const alreadyTranslated = Boolean(chapter.translatedHtml?.trim() || chapter.translatedText?.trim())
    if (!force && alreadyTranslated && chapterTranslationIsComplete(chapterId)) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('chapter:translated', {
          chapterId,
          text: chapter.translatedText ?? '',
          html: chapter.translatedHtml ?? '',
          translatedAt: chapter.translatedAt ?? new Date().toISOString() })
      }
      return
    }
    const previous = activeTranslations.get(chapterId)
    previous?.abort()
    const controller = new AbortController()
    activeTranslations.set(chapterId, controller)
    const sender = event.sender
    /** 向发起方发送翻译进度事件。 */
    const send = (channel: string, payload: unknown): void => {
      if (!sender.isDestroyed()) sender.send(channel, payload)
    }
    const jobId = `ai-translate:${chapterId}`
    publishAiJob(sender, {
      id: jobId,
      kind: 'translate',
      chapterId,
      bookId: chapter.bookId,
      title: chapter.title,
      status: 'running',
      detail: '准备翻译',
      done: 0,
      total: 0,
      updatedAt: new Date().toISOString() })
    void (async () => {
      try {
        const result = await translateChapter({
          bookTitle: book.title,
          chapterTitle: chapter.title,
          html: chapter.formattedHtml ?? chapter.html ?? '',
          text: chapter.text,
          config: getActiveSettings('notes'),
          signal: controller.signal,
          /** 处理进度更新事件。 */
          onProgress: (done, total) => {
            if (activeTranslations.get(chapterId) !== controller) return
            send('chapter:translation:progress', { chapterId, done, total, message: `翻译 ${done}/${total}` })
            patchAiJob(sender, jobId, {
              detail: `翻译 ${done}/${total}`,
              done,
              total: Math.max(1, total) })
          } })
        if (controller.signal.aborted || activeTranslations.get(chapterId) !== controller) return
        const { translatedAt } = saveChapterTranslation(chapterId, result.html, result.text)
        // 单章翻译也要记失败段数：全书「只补未完成章节」的判断依据是这份台账，
        // 漏记的话这一章会被当成已经翻好，失败的那几段永远留成原文。
        recordChapterTranslationOutcome({
          chapterId,
          bookId: chapter.bookId,
          failedUnits: result.failedUnits,
          totalUnits: result.totalUnits })
        send('chapter:translated', {
          chapterId,
          text: result.text,
          html: result.html,
          translatedAt })
        patchAiJob(sender, jobId, {
          status: 'done',
          detail: `完成 · ${result.text.length.toLocaleString()} 字`,
          done: 1,
          total: 1 })
      } catch (error) {
        if (activeTranslations.get(chapterId) !== controller) return
        const aborted = controller.signal.aborted
        const message = aborted
          ? '翻译已取消'
          : error instanceof Error
            ? error.message
            : String(error)
        send('chapter:translation:error', { chapterId, message })
        patchAiJob(sender, jobId, {
          status: aborted ? 'cancelled' : 'error',
          detail: message,
          error: aborted ? undefined : message })
      } finally {
        if (activeTranslations.get(chapterId) === controller) activeTranslations.delete(chapterId)
      }
    })()
  })
  ipcMain.handle('chapters:translate-cancel', (event, rawTarget: AiJobCancelTarget | undefined = undefined) => {
    const [target] = parseIpc('chapters:translate-cancel', aiJobCancelArgs, [rawTarget])
    cancelTranslations(target, event.sender)
  })
  ipcMain.handle('books:translation-info', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:translation-info', bookIdArgs, [rawBookId])
    return getBookTranslationInfo(bookId)
  })
  ipcMain.handle('books:translate', (event, rawBookId: unknown, rawOptions?: unknown) => {
    const [bookId, options] = parseIpc('books:translate', bookTranslateArgs, [rawBookId, rawOptions])
    const book = getBookSummary(bookId)
    if (!book) throw new Error('找不到这本书。')
    const info = getBookTranslationInfo(bookId)
    if (!info.foreign) throw new Error('这本书看起来主要是中文，不需要翻译。')
    const previous = activeBookTranslations.get(bookId)
    previous?.abort()
    const controller = new AbortController()
    activeBookTranslations.set(bookId, controller)
    const sender = event.sender
    /** 向发起方发送整书翻译进度事件。 */
    const send = (channel: string, payload: unknown): void => {
      if (!sender.isDestroyed()) sender.send(channel, payload)
    }
    const taskId = `translate:${bookId}`
    const targets = selectTranslatableChapters(bookId, options ?? undefined).map((chapter) => ({
      id: chapter.id,
      title: chapter.title }))
    if (targets.length === 0) {
      activeBookTranslations.delete(bookId)
      throw new Error('没有可翻译的章节。')
    }
    upsertBackgroundTask({
      id: taskId,
      kind: 'translate',
      bookId,
      targets,
      status: 'running',
      done: 0,
      meta: { translateOptions: options ?? {} } })
    send('book:translation:progress', {
      bookId,
      title: book.title,
      done: 0,
      total: targets.length,
      translated: info.translated,
      message: '准备翻译' } satisfies BookTranslationProgress)
    void (async () => {
      try {
        const result = await runBookTranslation({
          bookId,
          options: options ?? undefined,
          signal: controller.signal,
          /** 处理进度更新事件。 */
          onProgress: (progress) => {
            if (activeBookTranslations.get(bookId) !== controller) return
            updateBackgroundTask(taskId, { status: 'running', done: progress.done })
            send('book:translation:progress', {
              bookId,
              title: book.title,
              done: progress.done,
              total: progress.total,
              translated: progress.translated,
              message: progress.message ?? progress.title } satisfies BookTranslationProgress)
          },
          /** 响应章节译文回调。 */
          onChapterTranslated: (chapter) => {
            if (activeBookTranslations.get(bookId) !== controller) return
            send('chapter:translated', chapter)
          } })
        if (activeBookTranslations.get(bookId) !== controller) return
        updateBackgroundTask(taskId, {
          status: result.cancelled ? 'paused' : result.failed.length > 0 ? 'error' : 'done',
          done: result.translated + result.skipped + result.failed.length,
          failures: result.failed })
        send('book:translation:done', {
          bookId,
          translated: result.translated,
          skipped: result.skipped,
          failed: result.failed,
          cancelled: result.cancelled } satisfies BookTranslationDoneEvent)
      } catch (error) {
        if (activeBookTranslations.get(bookId) !== controller) return
        const aborted = controller.signal.aborted
        const message = aborted
          ? '翻译已取消'
          : error instanceof Error
            ? error.message
            : String(error)
        updateBackgroundTask(taskId, { status: aborted ? 'paused' : 'error' })
        send('book:translation:done', {
          bookId,
          translated: 0,
          skipped: 0,
          failed: [],
          cancelled: aborted,
          ...(aborted ? {} : { error: message }) } satisfies BookTranslationDoneEvent)
      } finally {
        if (activeBookTranslations.get(bookId) === controller) activeBookTranslations.delete(bookId)
      }
    })()
  })
}
