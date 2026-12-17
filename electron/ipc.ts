import { dialog } from './desktop-dialog.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import type { IpcMainInvokeEvent, OpenDialogOptions } from 'electron'

import { createBackup } from './backup.js'

import { 
  createOcrJob,
  getOcrJob,
  listOcrJobs,
  updateOcrJob,
  deleteBackgroundTask,
  getBookSummary,
  getChapter,
  getChapters,
  getContent,
  listBooks,
  listContentByScope,
  listNotes,
  listRelatedNotes,
  replaceAiNotes,
  resetChapterFormat,
  saveLabArtifact,
  // 成书质量元数据与译文台账（`electron/db-content.ts`）。
  composeCompareScope,
  saveNoteReport } from './db.js'

















import {
  dismissAiJob,
  getAiJob,
  listAiJobs,
  patchAiJob,
  publishAiJob,
  setAiJobBroadcaster,
  type JobSender } from './ai/jobs.js'



import { composeBook, composeCardsWithQuotes } from './ai/book-compose.js'
import { rewriteComposeSection } from './ai/section-rewrite.js'
import { generateChapterNotes } from './ai/notes.js'
import { isMissingApiKey } from './ai/provider.js'

import { createRequestSlot } from './ai/tutor.js'
import { traceAsync } from './ai/trace.js'
import { priceOf } from './ai/usage.js'
import { getPdfPageCount } from './parsers/pdf.js'
import { parsePageSelection, VISION_BATCH_SIZE } from './parsers/pdf-vision.js'
import {  importBookFile, importHighlightEntries, importHighlightsFile, importScannedPdf, importTextBook, importUrlBook } from './import.js'
import { configureSemantic } from './semantic.js'
import { getActiveSettings, getAiPricing, getReadwiseToken, isDemoMode } from './settings.js'
import { fetchReadwiseEntries } from './readwise.js'
import { parseWechatReadingNotes } from './parsers/wechat-reading.js'
import { getDoclingStatus } from './parsers/docling.js'





import type {
  AiJobCancelTarget,
  AiJobSnapshot,
  BookComposeProgress,
  BookComposeResult,
  BookSummary,
  GeneratePartial,
  HighlightImportResult,
  ImportBookOptions,
  Note,
  NoteReport,
  OcrDoneEvent,
  OcrErrorEvent,
  OcrImportOptions,
  OcrImportStarted,
  TestResult } from '../shared/types.js'









import type { TutorContext } from './ai/tutor.js'
import {
  aiBookJobsArgs,
  aiJobCancelArgs,
  aiJobIdArgs,
  aiJobStateArgs,
  bookComposeCompareArgs,
  bookComposeArgs,
  chapterIdArgs,
  composeRewriteSectionArgs,
  importBookOptionsArgs,
  importDroppedBookArgs,
  importUrlArgs,
  highlightImportOptionsArgs,
  idArgs,
  ocrImportOptionsArgs,
  readwiseTestArgs,
  textImportArgs } from '../shared/ipc-schemas.js'














import { registerExtrasIpc } from './ipc/extras.js'
import { registerAppFilesIpc, audioStageDir } from './ipc/app-files.js'
import { registerBackupIpc } from './ipc/backup-system.js'
import { registerLibraryLabNotesIpc } from './ipc/library-lab-notes.js'
import { registerAppSystemIpc } from './ipc/app-system.js'
import { registerBookManagementIpc } from './ipc/book-management.js'
import { cancelFormats, cancelTranslations, registerFormatTranslateIpc } from './ipc/format-translate.js'
import { registerBookBasicIpc, rememberChapterHtml } from './ipc/book-basic.js'
import { parseIpc } from './ipc/parse.js'
/**
 * `LabRequest.tool` 是 `LabToolId` 联合类型，但 `shared/types.ts` 没有为它维护可派生
 * `z.enum` 的常量数组；边界 schema 只约束类型与长度，未注册的 tool 由 `runLab`/`labChat`
 * 的注册表查找回「这个工作台任务暂不支持」拒掉，这里只做类型归一。
 */
type ReadwiseProbe = { status: number } | { error: string }
/** 探测 Readwise 接口连通性与令牌有效性。 */
async function probeReadwise(url: string, token: string, scheme: string): Promise<ReadwiseProbe> {
  try {
    const response = await fetch(url, {
      headers: { Authorization: `${scheme} ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000) })
    return { status: response.status }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
/** 生成 Readwise 探测结果的可读标签。 */
function probeLabel(probe: ReadwiseProbe): string {
  return 'status' in probe ? `HTTP ${probe.status}` : probe.error
}
/** 判断探测结果是否属于成功状态码。 */
function probeSucceeded(probe: ReadwiseProbe, statuses: number[]): boolean {
  return 'status' in probe && statuses.includes(probe.status)
}
interface ActiveNotesRun {
  key: string
  chapterId: string
  bookId: string
  controller: AbortController
}
/**
 * 整书覆盖度检查单页读入的章节数。`auditXhsCoverage` 内部只有 3.6 万字的 prompt 预算，
 * 上千章的书一次全读进内存没有任何收益。Wave B 起这不是「硬砍」：审计结果带
 * `cursor/totalChapters`，调用方按页续查即可覆盖全书（渲染层透传 `cursor` 需要
 * `shared/ipc-schemas.ts` 给 `xhsCoverageArgs` 加 `cursor: xhsCoverageCursorSchema.optional()`，
 * 该文件由其它代理维护；主进程这里缺省按 0 处理，透传一旦落地即端到端可用）。
 */
const activeComposes = new Map<string, AbortController>()
let activeOcr: { controller: AbortController; fileName: string; jobId: string } | null = null
let activeLab: AbortController | null = null
let activeSummary: AbortController | null = null
let activeSection: AbortController | null = null
let activeCompare: AbortController | null = null
let activeComposeCompare: AbortController | null = null
/**
 * 追问/费曼评测的取消槽，按 `senderId:chapterId:kind` 收敛：
 * 同一章重发时把上一轮真正停掉（与上面那批单例 controller 不同，这里按章节并发）。
 */
const tutorRequests = createRequestSlot()
const notesRuns = new Map<string, ActiveNotesRun>()
/** 通知上一个任务已取消。 */
function notifyPreviousTaskCancelled(sender: JobSender): void {
  try {
    if (!sender.isDestroyed()) sender.send('app:notice', { kind: 'info', text: '已取消上一个 AI 任务。' })
  } catch {
    // 窗口已关闭时忽略。
  }
}
/** 取消笔记运行记录。 */
function cancelNotesRuns(target?: AiJobCancelTarget, sender?: JobSender | null): void {
  for (const [key, run] of notesRuns) {
    if (target?.chapterId && run.chapterId !== target.chapterId) continue
    if (target?.bookId && run.bookId !== target.bookId) continue
    run.controller.abort()
    notesRuns.delete(key)
    if (run.chapterId) {
      patchAiJob(sender ?? null, `ai-notes:${run.chapterId}`, {
        status: 'cancelled',
        detail: '已取消',
        error: undefined })
    }
  }
}
/** 取消成书运行记录。 */
function cancelComposeRuns(target?: AiJobCancelTarget, sender?: JobSender | null): void {
  for (const [bookId, controller] of activeComposes) {
    if (target?.bookId && bookId !== target.bookId) continue
    controller.abort()
    activeComposes.delete(bookId)
    patchAiJob(sender ?? null, `ai-compose:${bookId}`, {
      status: 'cancelled',
      detail: '已取消合并',
      error: undefined })
  }
}
/** 取消全部AI作业。 */
export function cancelAllAiJobs(): void {
  cancelNotesRuns()
  cancelFormats()
  cancelTranslations()
  cancelComposeRuns()
  activeLab?.abort()
  activeLab = null
  activeSummary?.abort()
  activeSummary = null
  activeSection?.abort()
  activeSection = null
  activeCompare?.abort()
  activeCompare = null
  activeComposeCompare?.abort()
  activeComposeCompare = null
  // 恢复备份会换掉 SQLite 文件和 books/ 目录：还在跑的 OCR / 导入必须停，
  // 否则它们的 updateOcrJob / 写书都会落到恢复后的新库或已换走的目录上。
  activeOcr?.controller.abort()
  activeOcr = null
  activeImport?.abort()
  activeImport = null
}
interface NotesRun {
  settings: ReturnType<typeof getActiveSettings>
  controller: AbortController
  sender: JobSender
  send(channel: string, payload: unknown): void
  release(): void
  isCurrent(): boolean
  /** 同一 runKey 已被更新的任务替换（不是用户取消）。 */
  isSuperseded(): boolean
}
/** 单章生成和整本生成共用：按 runKey 隔离，切章不会取消别的章节。 */
function beginNotesRun(
  event: IpcMainInvokeEvent,
  chapterId: string,
  runKey = chapterId ? `chapter:${chapterId}` : 'book',
  bookId = '',
): NotesRun {
  const existing = notesRuns.get(runKey)
  if (existing) {
    notifyPreviousTaskCancelled(event.sender)
    existing.controller.abort()
    notesRuns.delete(runKey)
  }
  const settings = getActiveSettings('notes')
  if (settings.provider !== 'demo' && isMissingApiKey(settings)) {
    throw new Error('还没有配置 API Key。请打开右上角设置，选择模型并填入 Key。')
  }
  const controller = new AbortController()
  notesRuns.set(runKey, { key: runKey, chapterId, bookId, controller })
  const sender = event.sender
  return {
    settings,
    controller,
    sender,
    /** 向发起方发送指定 IPC 事件。 */
    send(channel, payload) {
      if (!sender.isDestroyed()) sender.send(channel, payload)
    },
    /** 释放已完成的笔记生成运行槽位。 */
    release() {
      if (notesRuns.get(runKey)?.controller === controller) notesRuns.delete(runKey)
    },
    /** 判断当前。 */
    isCurrent() {
      return notesRuns.get(runKey)?.controller === controller
    },
    /** 判断被替代。 */
    isSuperseded() {
      const current = notesRuns.get(runKey)
      return Boolean(current && current.controller !== controller)
    } }
}
/** 创建增量节流。 */
function createDeltaThrottle(
  send: (text: string) => void,
  intervalMs = 50,
): { push: (text: string) => void; finish: () => void } {
  let lastSent = 0
  let pending: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  /** 立即发送待处理的增量文本。 */
  const flush = (): void => {
    timer = null
    if (pending === null) return
    const text = pending
    pending = null
    lastSent = Date.now()
    send(text)
  }
  return {
    /** 按节流间隔推送增量文本。 */
    push(text: string): void {
      const now = Date.now()
      if (now - lastSent >= intervalMs && timer === null) {
        lastSent = now
        send(text)
        return
      }
      pending = text
      if (timer === null) timer = setTimeout(flush, Math.max(0, intervalMs - (now - lastSent)))
    },
    /** 清除增量节流的定时器与待发文本。 */
    finish(): void {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      pending = null
    } }
}
/** 开始实验台信号。 */
function beginLabSignal(sender: {
  isDestroyed(): boolean
  send(channel: string, payload: unknown): void
}): AbortSignal {
  if (activeLab) notifyPreviousTaskCancelled(sender)
  activeLab?.abort()
  activeLab = new AbortController()
  return activeLab.signal
}
/** 生成章节到数据库。 */
async function generateChapterToDb(
  chapterId: string,
  settings: ReturnType<typeof getActiveSettings>,
  signal: AbortSignal,
  onPartial: (partial: GeneratePartial) => void,
  options?: { fresh?: boolean },
): Promise<{ notes: Note[]; report: NoteReport }> {
  const chapter = getChapter(chapterId)
  const book = getBookSummary(chapter.bookId)
  if (!book) throw new Error('找不到章节所属的书')
  const result = await generateChapterNotes(
    {
      bookTitle: book.title,
      chapterTitle: chapter.title,
      chapterText: chapter.text,
      chapterHtml: chapter.formattedHtml ?? chapter.html ?? '',
      config: settings,
      genre: book.genre,
      mode: settings.generationMode,
      notesLanguage: settings.notesLanguage,
      visionMode: settings.visionMode,
      lookupRelatedNotes: (concepts: string[]) =>
        listRelatedNotes(chapter.bookId, concepts, 4).map((item) => ({
          bookTitle: item.bookTitle,
          chapterTitle: item.chapterTitle ?? '',
          title: item.title,
          content: item.content.slice(0, 300) })),
      demo: settings.provider === 'demo',
      cacheDir: path.join(app.getPath('userData'), 'notes-cache'),
      fresh: options?.fresh === true },
    onPartial,
    signal,
  )
  if (signal.aborted) throw new Error('生成已取消')
  const notes = replaceAiNotes(chapterId, result.notes)
  saveNoteReport(chapterId, result.report)
  // 每次生成留一份可恢复的快照；内容库和管理页从这里读取历史。
  saveLabArtifact({
    tool: 'chapter-notes',
    scope: `chapter:${chapterId}`,
    title: `${book.title} · ${chapter.title} · 笔记`,
    kind: 'notes',
    bookId: chapter.bookId,
    chapterId,
    content: JSON.stringify({ notes: result.notes, report: result.report }),
    meta: JSON.stringify({ bookId: chapter.bookId, chapterId, chapterTitle: chapter.title }) })
  return { notes, report: result.report }
}
/** 汇总指定章节的导师问答上下文。 */
function tutorContextFor(chapterId: string): TutorContext {
  const chapter = getChapter(chapterId)
  const book = getBookSummary(chapter.bookId)
  const notes = listNotes(chapter.bookId, chapterId)
  return {
    bookTitle: book?.title ?? '',
    chapterTitle: chapter.title,
    chapterText: chapter.text,
    condensed: notes.find((note) => note.kind === 'condensed')?.content ?? '',
    cards: notes
      .filter((note) => note.kind === 'point' || note.kind === 'claim')
      .map((note) => ({
        title: note.title,
        content: note.content,
        role: note.role,
        quote: note.quote })) }
}
let activeImport: AbortController | null = null
/**
 * 进行中的长写入（整本导入 / 重新解析）：abort 只能挡住下一批，
 * 已排队的分批事务要等它落完，退出前靠这个集合做短超时排空。
 */
const pendingWrites = new Set<Promise<unknown>>()
/** 追踪正在进行的异步写入任务。 */
function trackedWrite<T>(task: () => Promise<T>): Promise<T> {
  const promise = task()
  pendingWrites.add(promise)
  void promise.catch(() => undefined).then(() => pendingWrites.delete(promise))
  return promise
}
/** 退出前调用：取消在途 AI/导入任务，并最多等 timeoutMs 让已开始的写入落完。 */
export async function drainBeforeQuit(timeoutMs = 4_000): Promise<void> {
  cancelAllAiJobs()
  if (pendingWrites.size === 0) return
  await Promise.race([
    Promise.allSettled([...pendingWrites]),
    new Promise((resolve) => setTimeout(resolve, timeoutMs).unref()),
  ])
}
/** 注册IPC。 */
export function registerIpc(getWindow: () => BrowserWindow | null, dataDir: string): void {
  // 音频暂存目录是随进程的一次性状态：上一次运行留下的残片（导出中断、崩溃、强退）启动即清空。
  void fs.rm(audioStageDir(), { recursive: true, force: true }).catch(() => undefined)
  configureSemantic(dataDir, () => {
    getWindow()?.webContents.send('semantic:ready')
  })
  // 任务快照是主进程全局状态：除单播给发起窗口外，再广播给所有存活窗口，
  // 否则「取消」由另一个窗口触发时，正在显示进度的窗口会一直停在「进行中」。
  setAiJobBroadcaster((job) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue
      window.webContents.send('ai:job:update', job)
    }
  })
  /** 执行自动备份并忽略备份失败。 */
  async function autoBackup(label: string): Promise<void> {
    try {
      createBackup(dataDir, 'auto', label)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`操作前自动备份失败，已取消本次操作：${detail}`)
    }
  }
  /** 启动OCR导入。 */
  function startOcrImport(
    sender: { isDestroyed(): boolean; send(channel: string, payload: unknown): void },
    filePath: string,
    range: OcrImportOptions,
    existing?: ReturnType<typeof getOcrJob>,
  ): OcrImportStarted {
    activeOcr?.controller.abort()
    const controller = new AbortController()
    const fileName = existing?.fileName ?? path.basename(filePath)
    const job =
      existing ??
      createOcrJob({
        fileName,
        filePath,
        startPage: Math.max(1, Math.floor(range.startPage ?? 1)),
        endPage: Math.max(0, Math.floor(range.endPage ?? 0)) })
    activeOcr = { controller, fileName, jobId: job.id }
    updateOcrJob(job.id, { status: 'running' })
    /** 向发起方发送指定 IPC 事件。 */
    const send = (channel: string, payload: unknown): void => {
      if (!sender.isDestroyed()) sender.send(channel, payload)
    }
    const startedAt = Date.now()
    void (async () => {
      try {
        const book = await importScannedPdf(
          filePath,
          dataDir,
          (progress) => {
            updateOcrJob(job.id, { status: 'running', current: progress.current, total: progress.total })
            send('ocr:progress', progress)
          },
          controller.signal,
          { startPage: job.startPage, endPage: job.endPage },
        )
        if (controller.signal.aborted) return
        updateOcrJob(job.id, { status: 'done' })
        send('ocr:done', { book, durationMs: Date.now() - startedAt } satisfies OcrDoneEvent)
      } catch (error) {
        const cancelled = controller.signal.aborted
        updateOcrJob(job.id, { status: cancelled ? 'cancelled' : 'error' })
        send('ocr:error', {
          message: cancelled ? 'OCR 已取消' : error instanceof Error ? error.message : String(error),
          cancelled } satisfies OcrErrorEvent)
      } finally {
        if (activeOcr?.controller === controller) activeOcr = null
      }
    })()
    return { started: true, fileName, jobId: job.id }
  }
  ipcMain.handle('books:list', () => listBooks())
  ipcMain.handle('books:import-cancel', () => {
    activeImport?.abort()
  })
  /**
   * 选好文件之后的导入流程：视觉解析前的页数/费用确认 + 真正的解析。
   * 「从对话框选」和「从窗口拖进来」两条入口共用，避免确认逻辑只改到其中一条。
   */
  async function importFromPath(
    filePath: string,
    importOptions: ImportBookOptions | null | undefined,
    event: IpcMainInvokeEvent,
  ): Promise<BookSummary | null> {
    const win = getWindow()
    // 视觉解析前先告诉用户页数和大致费用，避免一上来跑掉大量 token。
    if (importOptions?.visionPdf === true) {
      try {
        const buffer = await fs.readFile(filePath)
        const total = await getPdfPageCount(buffer)
        const pages = parsePageSelection(importOptions.visionPdfPages, total)
        const settings = getActiveSettings('notes')
        const pricing = getAiPricing()
        const price = priceOf(pricing, settings.model, settings.provider)
        const cost = price
          ? (pages.length * (2_000 * price.inputPerMTokens + 1_200 * price.outputPerMTokens)) / 1_000_000
          : null
        const remaining = Math.max(0, total - pages.length)
        const batches = Math.ceil(pages.length / VISION_BATCH_SIZE)
        const detail = [
          `将视觉解析 ${pages.length} 页（这本 PDF 共 ${total} 页）。`,
          batches > 1 ? `会自动分成 ${batches} 批完成，进度仍显示在同一个任务里。` : '',
          remaining > 0
            ? `其余 ${remaining} 页不在本次范围内，不会写入这本书。`
            : '',
          pages.length > 300 ? '页数较多，预计耗时较长；建议先用小范围确认效果。' : '',
          cost === null ? '当前模型没有配置价格，实际费用取决于服务商。' : `按当前模型价格粗估约 ¥${cost.toFixed(2)}，实际以服务商账单为准。`,
          '页面结果会缓存，重复解析同一页不会再次消耗 token。',
        ]
          .filter(Boolean)
          .join('\n')
        const options = {
          type: 'question' as const,
          title: '开始视觉解析',
          message: '这会使用视觉模型逐页识别 PDF。',
          detail,
          buttons: ['开始解析', '取消'],
          defaultId: 0,
          cancelId: 1,
          noLink: true }
        const confirm = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).catch(() => ({response: 1}))
        if (confirm.response !== 0) return null
      } catch (error) {
        // 预估失败不阻塞导入；真正的解析器会给出更明确的错误。
        if (error instanceof Error && /页码范围|最多/.test(error.message)) throw error
      }
    }
    const controller = new AbortController()
    activeImport = controller
    try {
      return await trackedWrite(() =>
        importBookFile(
          filePath,
          dataDir,
          {
            skipReferences: importOptions?.skipReferences === true,
            deepPdf: importOptions?.deepPdf === true,
            visionPdf: importOptions?.visionPdf === true,
            visionPdfMaintainFormat: importOptions?.visionPdfMaintainFormat === true,
            visionPdfPages: importOptions?.visionPdfPages,
            visionPdfStructure: importOptions?.visionPdfStructure !== false },
          (progress) => {
            if (!event.sender.isDestroyed()) event.sender.send('docling:progress', progress)
          },
          controller.signal,
        ),
      )
    } finally {
      if (activeImport === controller) activeImport = null
    }
  }
  ipcMain.handle('books:import', async (event, rawOptions: ImportBookOptions | undefined = undefined) => {
    const [importOptions] = parseIpc('books:import', importBookOptionsArgs, [rawOptions])
    const win = getWindow()
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: '导入电子书',
          properties: ['openFile'],
          filters: [{ name: '电子书', extensions: ['epub', 'pdf', 'mobi', 'azw3', 'docx', 'html', 'htm', 'md', 'markdown', 'txt'] }] })
      : await dialog.showOpenDialog({
          title: '导入电子书',
          properties: ['openFile'],
          filters: [{ name: '电子书', extensions: ['epub', 'pdf', 'mobi', 'azw3', 'docx', 'html', 'htm', 'md', 'markdown', 'txt'] }] })
    if (result.canceled || result.filePaths.length === 0) return null
    return importFromPath(result.filePaths[0]!, importOptions, event)
  })
  /** 拖进窗口的电子书：路径由 preload 解析（渲染层无法伪造任意路径）。 */
  ipcMain.handle('books:import-dropped', async (event, rawInput: unknown) => {
    const [input] = parseIpc('books:import-dropped', importDroppedBookArgs, [rawInput])
    return importFromPath(input.path, input, event)
  })
  ipcMain.handle('docling:status', () => getDoclingStatus(dataDir))
  ipcMain.handle('books:import-text', async (_event, rawInput: unknown) => {
    const [input] = parseIpc('books:import-text', textImportArgs, [rawInput])
    return importTextBook(input, dataDir)
  })
  ipcMain.handle('books:import-url', async (_event, rawUrl: unknown, rawOptions: unknown) => {
    const [url, importOptions] = parseIpc('books:import-url', importUrlArgs, [rawUrl, rawOptions])
    return importUrlBook(url, dataDir, {
      skipReferences: importOptions?.skipReferences === true })
  })
  ipcMain.handle('books:import-highlights', async (_event, rawOptions: unknown): Promise<HighlightImportResult | null> => {
    const [importOptions] = parseIpc('books:import-highlights', highlightImportOptionsArgs, [rawOptions])
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '导入划线',
      properties: ['openFile'],
      filters: [{ name: 'Readwise / Kindle', extensions: ['csv', 'txt'] }] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return importHighlightsFile(result.filePaths[0]!, dataDir, { mergeExisting: importOptions?.mergeExisting === true })
  })
  ipcMain.handle('books:import-wechat-highlights', async (_event, rawOptions: unknown): Promise<HighlightImportResult | null> => {
    const [importOptions] = parseIpc('books:import-wechat-highlights', highlightImportOptionsArgs, [rawOptions])
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '导入微信读书笔记',
      properties: ['openFile'],
      filters: [{ name: '微信读书笔记', extensions: ['txt', 'md', 'markdown', 'html', 'htm'] }] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    const text = await fs.readFile(result.filePaths[0]!, 'utf8')
    const entries = parseWechatReadingNotes(text)
    if (entries.length === 0) {
      throw new Error('没有从文件里读出微信读书划线。请确认文件是微信读书笔记，或把复制的笔记内容保存为 .txt 后重试。')
    }
    return importHighlightEntries(entries, dataDir, { mergeExisting: importOptions?.mergeExisting === true })
  })
  ipcMain.handle('books:import-ocr', async (event, rawRange: OcrImportOptions | undefined = undefined): Promise<OcrImportStarted | null> => {
    const [range] = parseIpc('books:import-ocr', ocrImportOptionsArgs, [rawRange])
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '导入扫描版 PDF',
      properties: ['openFile'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return startOcrImport(event.sender, result.filePaths[0]!, range ?? {})
  })
  ipcMain.handle('books:import-ocr-cancel', () => {
    activeOcr?.controller.abort()
  })
  ipcMain.handle('readwise:test', async (_event, rawToken: unknown): Promise<TestResult> => {
    const [inputToken] = parseIpc('readwise:test', readwiseTestArgs, [rawToken])
    const token = inputToken?.trim() ? inputToken.trim() : getReadwiseToken()
    if (!token) return { ok: false, message: '还没有配置 Readwise API Token。' }
    const classic: string[] = []
    let classicScheme = ''
    for (const scheme of ['Token', 'Bearer']) {
      const probe = await probeReadwise('https://readwise.io/api/v2/auth/', token, scheme)
      classic.push(`${scheme}: ${probeLabel(probe)}`)
      if (probeSucceeded(probe, [200, 204])) {
        classicScheme = scheme
        break
      }
    }
    const reader = await probeReadwise('https://readwise.io/api/v3/list/?limit=1', token, 'Token')
    const readerOk = probeSucceeded(reader, [200])
    if (classicScheme && readerOk) {
      return { ok: true, message: `Readwise 连接成功：常规划线和 Reader 接口都可用（${classicScheme}）。` }
    }
    if (classicScheme) {
      return {
        ok: true,
        message: `Readwise 连接成功：常规划线可用（${classicScheme}），Reader 接口不可用（${probeLabel(reader)}）。` }
    }
    if (readerOk) {
      return {
        ok: true,
        message: `Readwise 连接成功：Reader 接口可用，常规划线接口不可用（${classic.join('；')}）。` }
    }
    return {
      ok: false,
      message: `Readwise 连接失败：常规划线（${classic.join('；')}），Reader（${probeLabel(reader)}）。` }
  })
  ipcMain.handle('readwise:sync', async (): Promise<HighlightImportResult> => {
    const token = getReadwiseToken()
    if (!token) throw new Error('还没有配置 Readwise API Token。请先在设置里填写。')
    const entries = await fetchReadwiseEntries(token)
    if (entries.length === 0) {
      throw new Error('Readwise 账号没有返回任何划线。请确认 Token 有权限访问 Readwise 划线和 Reader 文档，或改用 Readwise 的 CSV 导出后手动导入。')
    }
    return importHighlightEntries(entries, dataDir, { mergeExisting: true })
  })
  ipcMain.handle('ocr:jobs', () => listOcrJobs())
  ipcMain.handle('ocr:resume', (event, rawId: unknown): OcrImportStarted | null => {
    const [id] = parseIpc('ocr:resume', idArgs, [rawId])
    const job = getOcrJob(id)
    if (!job) return null
    return startOcrImport(event.sender, job.filePath, { startPage: job.startPage, endPage: job.endPage }, job)
  })
  registerBookBasicIpc()

  ipcMain.handle('ai:jobs-list', () => listAiJobs())
  ipcMain.handle('ai:job-state', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('ai:job-state', aiJobStateArgs, [rawChapterId])
    return {
      notes: getAiJob(`ai-notes:${chapterId}`) ?? null,
      format: getAiJob(`ai-format:${chapterId}`) ?? null,
      translate: getAiJob(`ai-translate:${chapterId}`) ?? null }
  })
  ipcMain.handle('ai:book-jobs', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('ai:book-jobs', aiBookJobsArgs, [rawBookId])
    return { compose: getAiJob(`ai-compose:${bookId}`) ?? null }
  })
  ipcMain.handle('ai:job-dismiss', (_event, rawId: unknown) => {
    const [id] = parseIpc('ai:job-dismiss', aiJobIdArgs, [rawId])
    if (!dismissAiJob(id)) return
    deleteBackgroundTask(id)
  })
  ipcMain.handle('chapters:reset-format', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:reset-format', chapterIdArgs, [rawChapterId])
    rememberChapterHtml(chapterId)
    return resetChapterFormat(chapterId)
  })
  registerBookManagementIpc({
    dataDir,
    cancelNotesRuns,
    cancelFormats,
    cancelTranslations,
    cancelComposeRuns,
    autoBackup,
    trackedWrite,
    getActiveImport: () => activeImport,
    /** 设置当前活动的导入控制器。 */
    setActiveImport: (controller) => { activeImport = controller },
  })

  registerAppSystemIpc({ dataDir })
  registerFormatTranslateIpc({ notifyPreviousTaskCancelled, rememberChapterHtml })
  ipcMain.handle(
    'book:compose',
    async (event, rawBookId: unknown, rawOptions: unknown): Promise<BookComposeResult> => {
      const [bookId, options] = parseIpc('book:compose', bookComposeArgs, [rawBookId, rawOptions])
      const previous = activeComposes.get(bookId)
      if (previous) {
        notifyPreviousTaskCancelled(event.sender)
        previous.abort()
      }
      const book = getBookSummary(bookId)
      if (!book) throw new Error('找不到这本书')
      const settings = getActiveSettings('compose')
      const notes = listNotes(bookId)
      const chapters = getChapters(bookId).filter((chapter) => !chapter.hidden)
      const sources = chapters.flatMap((chapter) => {
        const condensed = notes.find((note) => note.chapterId === chapter.id && note.kind === 'condensed')
        if (!condensed || !condensed.content.trim()) return []
        // Wave B：卡片携带「已校验的原文引用」（旧口径只有 title，模型拿不到可引用原话，
        // 成稿引文回查也没有对照物）。
        const cards = composeCardsWithQuotes(
          notes.filter((note) => note.chapterId === chapter.id && (note.kind === 'point' || note.kind === 'claim')),
        )
        // 篇/部标题要一起给：只有 `chapter.title` 时模型看不出「第 3 章属于第二部」，
        // 分部结构的书于是被压平成一条流水账。
        return [{ title: chapter.title, partTitle: chapter.partTitle ?? '', content: condensed.content.trim(), cards }]
      })
      if (sources.length === 0) throw new Error('这本书还没有读薄稿。先在「成书」里给章节生成笔记。')
      const controller = new AbortController()
      activeComposes.set(bookId, controller)
      const sender = event.sender
      /** 向发起方发送指定 IPC 事件。 */
      const send = (channel: string, payload: unknown): void => {
        if (!sender.isDestroyed()) sender.send(channel, payload)
      }
      const jobId = `ai-compose:${bookId}`
      /** 更新成书作业快照并广播状态。 */
      const publish = (patch: Partial<AiJobSnapshot>): void => {
        if (activeComposes.get(bookId) !== controller) return
        patchAiJob(sender, jobId, patch)
      }
      publishAiJob(sender, {
        id: jobId,
        kind: 'compose',
        chapterId: '',
        bookId,
        title: book.title,
        status: 'running',
        detail: '正在收齐读薄稿',
        done: 0,
        total: 0,
        composeOptions: {
          length: options?.length === 'full' ? 'full' : 'tight',
          voice: options?.voice === 'sharp' ? 'sharp' : options?.voice === 'personal' ? 'personal' : 'calm' },
        updatedAt: new Date().toISOString() })
      // 模型一次请求可能跑一两分钟；心跳让界面知道任务还在推进，而不是卡死。
      let lastProgress: BookComposeProgress | null = null
      const startedAt = Date.now()
      const heartbeat = setInterval(() => {
        if (activeComposes.get(bookId) !== controller || !lastProgress) return
        const seconds = Math.round((Date.now() - startedAt) / 1000)
        const progress: BookComposeProgress = {
          ...lastProgress,
          message: `${lastProgress.message} · 已用 ${seconds} 秒` }
        send('book:compose:progress', progress)
        publish({ detail: progress.message, composeProgress: progress })
      }, 15_000)
      try {
        const result = await traceAsync(
          {
            step: 'book-compose',
            scope: bookId,
            model: settings.model,
            promptVersion: settings.generationMode === 'deep' ? 'compose-v6-deep' : 'compose-v6' },
          () =>
            composeBook({
              bookTitle: book.title,
              author: book.author,
              sources,
              options: {
                length: options?.length === 'full' ? 'full' : 'tight',
                voice: options?.voice === 'sharp' ? 'sharp' : options?.voice === 'personal' ? 'personal' : 'calm' },
              genre: book.genre,
              mode: settings.generationMode,
              config: settings,
              demo: settings.provider === 'demo',
              signal: controller.signal,
              cacheDir: path.join(app.getPath('userData'), 'notes-cache'),
              /** 处理进度更新事件。 */
              onProgress: (progress) => {
                lastProgress = progress
                send('book:compose:progress', progress)
                publish({
                  detail: progress.message,
                  done: progress.done,
                  total: progress.total,
                  composeProgress: progress })
              } }),
        )
        saveLabArtifact({
          tool: 'book-compose',
          scope: `book:${bookId}`,
          title: result.title,
          content: JSON.stringify(result) })
        publish({
          status: 'done',
          // 降级原因带进任务详情：切走再回来、或在任务中心里看这次合并时，
          // 用户能看到「有成稿，但某几组章节是原样回退的」，而不是一个干巴巴的「完成」。
          detail: result.degraded
            ? `完成 · ${result.outputChars.toLocaleString()} 字（${result.degradedReason ?? '部分内容已回退'}）`
            : `完成 · ${result.outputChars.toLocaleString()} 字`,
          done: 1,
          total: 1,
          composeProgress: undefined })
        return result
      } catch (error) {
        const aborted = controller.signal.aborted
        const message = aborted
          ? '已取消合并'
          : error instanceof Error
            ? error.message
            : String(error)
        publish({
          status: aborted ? 'cancelled' : 'error',
          detail: message,
          error: aborted ? undefined : message,
          composeProgress: undefined })
        throw error
      } finally {
        clearInterval(heartbeat)
        if (activeComposes.get(bookId) === controller) activeComposes.delete(bookId)
      }
    },
  )
  ipcMain.handle('book:compose-cancel', (event, rawTarget: AiJobCancelTarget | undefined = undefined) => {
    const [target] = parseIpc('book:compose-cancel', aiJobCancelArgs, [rawTarget])
    cancelComposeRuns(target, event.sender)
  })
  ipcMain.handle('book:compose-compare', async (event, rawInput: unknown) => {
    const [input] = parseIpc('book:compose-compare', bookComposeCompareArgs, [rawInput])
    if (isDemoMode()) throw new Error('演示模式不支持模型对比，请先配置真实模型。')
    const model = input.model.trim()
    if (!model) throw new Error('请填写对比模型 ID。')
    const book = getBookSummary(input.bookId)
    if (!book) throw new Error('找不到这本书。')
    // 当前稿必须按 `book:<id>` 精确取：模型对比稿现在写在 `compare:book:<id>`，
    // 但历史上（本修复之前）它和成稿同 scope，`listContent` 按 tool+bookId 取最新可能拿到对比稿，
    // 于是「拿对比稿当基准去对比另一个模型」。这里只认成稿 scope，历史脏数据不猜也不动。
    const base = listContentByScope('book-compose', `book:${book.id}`, 1)[0]
    if (!base) throw new Error('这本书还没有成稿，先生成一版再对比。')
    const settings = { ...getActiveSettings('compose'), model }
    if (isMissingApiKey(settings)) throw new Error('对比模型还没有配置 API Key。')
    const notes = listNotes(book.id)
    const chapters = getChapters(book.id).filter((chapter) => !chapter.hidden)
    const sources = chapters.flatMap((chapter) => {
      const condensed = notes.find((note) => note.chapterId === chapter.id && note.kind === 'condensed')
      if (!condensed || !condensed.content.trim()) return []
      // 同 `book:compose`：卡片带已校验引文（Wave B）。
      const cards = composeCardsWithQuotes(
        notes.filter((note) => note.chapterId === chapter.id && (note.kind === 'point' || note.kind === 'claim')),
      )
      return [{ title: chapter.title, partTitle: chapter.partTitle ?? '', content: condensed.content.trim(), cards }]
    })
    if (sources.length === 0) throw new Error('这本书还没有读薄稿。先给章节生成笔记。')
    if (activeComposeCompare) notifyPreviousTaskCancelled(event.sender)
    activeComposeCompare?.abort()
    const controller = new AbortController()
    activeComposeCompare = controller
    try {
      const result = await traceAsync(
        {
          step: 'book-compose-compare',
          scope: book.id,
          model,
          promptVersion: settings.generationMode === 'deep' ? 'compose-v5-deep' : 'compose-v5' },
        () =>
          composeBook({
            bookTitle: book.title,
            author: book.author,
            sources,
            options: {
              length: input.options?.length === 'full' ? 'full' : 'tight',
              voice:
                input.options?.voice === 'sharp'
                  ? 'sharp'
                  : input.options?.voice === 'personal'
                    ? 'personal'
                    : 'calm' },
            genre: book.genre,
            mode: settings.generationMode,
            config: settings,
            demo: false,
            signal: controller.signal,
            cacheDir: path.join(app.getPath('userData'), 'notes-cache'),
            onProgress: () => undefined }),
      )
      // 对比稿写独立 scope：`getLabArtifact('book-compose', 'book:<id>')` 取的是「该作用域最新一条」，
      // 与成稿同 scope 时，一次模型对比会把界面上的当前稿换成另一个模型的产物。
      const artifact = saveLabArtifact({
        tool: 'book-compose',
        scope: composeCompareScope(book.id),
        title: `${result.title} · 对比 ${model}`,
        content: JSON.stringify(result),
        meta: JSON.stringify({ bookId: book.id, model, compare: true }) })
      const compare = getContent(artifact.id)
      if (!compare) throw new Error('对比结果保存失败。')
      return { base, compare }
    } finally {
      if (activeComposeCompare === controller) activeComposeCompare = null
    }
  })
  ipcMain.handle('compose:rewrite-section', async (event, rawInput: unknown) => {
    const [input] = parseIpc('compose:rewrite-section', composeRewriteSectionArgs, [rawInput])
    const fullText = input.fullText.slice(0, 200_000)
    const start = Math.max(0, Math.min(fullText.length, input.start))
    const end = Math.max(start, Math.min(fullText.length, input.end))
    if (end <= start) throw new Error('先选中要重写的文字。')
    const book = getBookSummary(input.bookId)
    if (!book) throw new Error('找不到这本书。')
    const config = getActiveSettings('compose')
    if (activeSection) notifyPreviousTaskCancelled(event.sender)
    activeSection?.abort()
    const controller = new AbortController()
    activeSection = controller
    try {
      return await traceAsync(
        { step: 'compose-section-rewrite', scope: input.bookId, model: config.model, promptVersion: 'section-rewrite-v1' },
        () =>
          rewriteComposeSection({
            config,
            demo: isDemoMode(),
            bookTitle: book.title,
            fullText,
            start,
            end,
            signal: controller.signal }),
      )
    } finally {
      if (activeSection === controller) activeSection = null
    }
  })
  registerLibraryLabNotesIpc({
    getWindow,
    dataDir,
    autoBackup,
    beginLabSignal,
    tutorContextFor,
    createDeltaThrottle,
    notifyPreviousTaskCancelled,
    getActiveLab: () => activeLab,
    /** 设置活动实验台。 */
    setActiveLab: (controller) => { activeLab = controller },
    beginNotesRun,
    generateChapterToDb,
    patchAiJob,
    tutorRequests,
    getActiveSummary: () => activeSummary,
    /** 设置活动摘要。 */
    setActiveSummary: (controller) => { activeSummary = controller },
    getActiveCompare: () => activeCompare,
    /** 设置活动比较。 */
    setActiveCompare: (controller) => { activeCompare = controller },
    cancelNotesRuns })
  registerBackupIpc({ getWindow, dataDir, cancelAllAiJobs, autoBackup })
  registerAppFilesIpc({ getWindow })
  registerExtrasIpc({ getWindow, dataDir, cancelAllAiJobs })
}
