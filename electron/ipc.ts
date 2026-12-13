import { dialog } from './desktop-dialog.js'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { app, BrowserWindow, ClipboardItem, Notification, clipboard, ipcMain, nativeImage, shell } from 'electron'
import type { IpcMainInvokeEvent, OpenDialogOptions } from 'electron'

import { backupsDir, createBackup, deleteBackup, exportBackup, importBackupArchive, listBackups, restoreBackup } from './backup.js'
import { buildDiagnosticsArchive } from './diagnostics.js'
import { logErrorEvent, logWarn } from './logger.js'
import { reloadWindowSoon } from './window-reload.js'
import { bookStorageDir } from './safe-path.js'

import {
  applyChapterFlags,
  applyContent,
  undoContentApply,
  createChapterMark,
  createNote,
  createOcrJob,
  getOcrJob,
  listOcrJobs,
  updateOcrJob,
  deleteChapterMark,
  deleteContent,
  purgeContent,
  purgeDeletedContent,
  deleteChapters,
  listTrashedChapters,
  restoreTrashedChapter,
  purgeTrashedChapter,
  emptyChapterTrash,
  trashNote,
  restoreTrashedNote,
  listTrashedNotes,
  purgeTrashedNote,
  emptyNoteTrash,
  getReadingPosition,
  saveReadingPosition,
  saveReadingPage,
  getReadingPlan,
  listReadingPlans,
  saveReadingPlan,
  deleteReadingPlan,
  getReadingStatsRecord,
  mergeReadingStatsRecord,
  recordReadingStats,
  saveWeeklyReview,
  listWeeklyReviews,
  listBookmarks,
  createBookmark,
  deleteBookmark,
  deleteBook as deleteBookRow,
  snapshotBookForTrash,
  saveBookTrash,
  listTrashedBooks,
  restoreTrashedBook,
  purgeTrashedBook,
  emptyBookTrash,
  deleteBackgroundTask,
  getBookCover,
  getBookRecord,
  updateBookCover,
  getBookStyle,
  getBookSummary,
  getBookTranslationInfo,
  mergeBooks,
  splitBook,
  getChapter,
  getChapters,
  getChapterTexts,
  getContent,
  listContentVersions,
  getLabArtifact,
  getNote,
  listLabArtifacts,
  listBooks,
  listChapterMarks,
  listContent,
  listContentByScope,
  listContentPage,
  listLibraryNotes,
  listLibraryNotesPage,
  getLibraryNoteAudit,
  listLibraryTags,
  listNotes,
  listRelatedNotes,
  mergeNotes,
  mergeNoteTags,
  replaceAiNotes,
  replaceBookChaptersAsync,
  resetChapterFormat,
  renameBook,
  renameChapter,
  renamePart,
  saveBookStyle,
  saveChapterFormat,
  saveChapterContent,
  saveChapterTranslation,
  saveLabArtifact,
  // 成书质量元数据与译文台账（`electron/db-content.ts`）。
  chapterTranslationIsComplete,
  composeCompareScope,
  recordChapterTranslationOutcome,
  setBookGenre,
  setContentFavorite,
  setContentStatus,
  updateLabArtifact,
  saveNoteDivergences,
  saveNoteReport,
  setProgress,
  updateNote,
  listBackgroundTasks,
  upsertBackgroundTask,
  updateBackgroundTask,
} from './db.js'
import { searchLibrary } from './search.js'
import type { SearchResult } from '../shared/types.js'
import {
  dismissAiJob,
  getAiJob,
  listAiJobs,
  patchAiJob,
  publishAiJob,
  setAiJobBroadcaster,
  type JobSender,
} from './ai/jobs.js'
import { classifyChapters } from './ai/classify.js'
import { listProviderModels } from './ai/models.js'
import { optimizeShareCopy } from './ai/share-copy.js'
import { auditXhsCoverage } from './ai/xhs-coverage.js'
import { formatChapter as formatChapterWithAI, FORMAT_PROMPT_VERSION } from './ai/format.js'
import { translateChapter } from './ai/translate.js'
import { runBookTranslation, selectTranslatableChapters } from './book-translate.js'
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
} from './ai/lab.js'
import { composeBook, composeCardsWithQuotes } from './ai/book-compose.js'
import { rewriteComposeSection } from './ai/section-rewrite.js'
import { expandPoint, generateChapterNotes } from './ai/notes.js'
import { createLanguageModel, isMissingApiKey } from './ai/provider.js'
import type { ModelConfig } from './ai/provider.js'
import { askChapter, createRequestSlot, evaluateExplanation } from './ai/tutor.js'
import { generateSessionSummary } from './ai/session-summary.js'
import { traceAsync, tracedGenerateText } from './ai/trace.js'
import { priceOf } from './ai/usage.js'
import { getPdfPageCount } from './parsers/pdf.js'
import { parsePageSelection, VISION_BATCH_SIZE } from './parsers/pdf-vision.js'
import { classifyImportedChapters, importBookFile, importHighlightEntries, importHighlightsFile, importScannedPdf, importTextBook, importUrlBook, reparseBookFile } from './import.js'
import { renderHtmlToPdf } from './pdf.js'
import { buildKnowledgeMap } from './knowledge-map.js'
import { configureSemantic, semanticRelatedNotes, semanticSearchNotes, warmSemanticIndex } from './semantic.js'
import { getActiveSettings, getAiPricing, getProviderApiKey, getReadwiseToken, getSettingsRecovery, getSettingsView, getUiPreferences, getAppLockEnabled, isDemoMode, saveSettings, saveUiPreferences, setAppLockPasscode, verifyAppLockPasscode } from './settings.js'
import { fetchReadwiseEntries } from './readwise.js'
import { parseWechatReadingNotes } from './parsers/wechat-reading.js'
import { getDoclingStatus } from './parsers/docling.js'
import { htmlToText, sanitizeChapterHtml, stripEditorArtifacts } from './html.js'
import { understandImageInChapter } from './image-understanding.js'
import { resolveVisionModel } from './ai/vision-model.js'
import { isVisionError } from './ai/note-images.js'
import { explainCode, fixCode, insertCodeUnderstanding, replaceCodeBlock, reviewCode } from './ai/code-assist.js'
import { getTtsStatus, synthesizeTts } from './tts.js'
import { exportNotesMarkdown } from './note-export.js'
import { searchIndexAsync, searchIndexIds } from './search-index.js'
import type {
  AiJobCancelTarget,
  AiJobSnapshot,
  BookComposeProgress,
  BookComposeResult,
  BookFormatDoneEvent,
  BookFormatProgress,
  BookSummary,
  BookTranslationDoneEvent,
  BookTranslationProgress,
  FormatChapterOptions,
  FormatResult,
  BookGenerationDoneEvent,
  BookGenerationProgress,
  GeneratePartial,
  HighlightImportResult,
  ImportBookOptions,
  LabRequest,
  LabToolId,
  LocalModelDetection,
  Note,
  NoteReport,
  OcrDoneEvent,
  OcrErrorEvent,
  OcrImportOptions,
  OcrImportStarted,
  SaveFileResult,
  SaveImagesResult,
  TestResult,
  ReadingBookmark,
} from '../shared/types.js'
import type { TutorContext } from './ai/tutor.js'
import {
  aiBookJobsArgs,
  aiJobCancelArgs,
  aiJobIdArgs,
  aiJobStateArgs,
  aiModelListArgs,
  appLockArgs,
  backupIdArgs,
  bookmarkDraftArgs,
  bookChapterArgs,
  bookComposeCompareArgs,
  bookComposeArgs,
  booksGenreArgs,
  bookFormatArgs,
  bookGenerateArgs,
  bookIdArgs,
  bookTranslateArgs,
  bookReparseArgs,
  chapterFlagsArgs,
  chapterFormatArgs,
  chapterIdArgs,
  chapterIdsArgs,
  composeRewriteSectionArgs,
  contentApplyArgs,
  contentFavoriteArgs,
  contentFilterArgs,
  contentStatusArgs,
  contentUndoArgs,
  contentVersionsArgs,
  copyImageArgs,
  copyTextArgs,
  importBookOptionsArgs,
  importDroppedBookArgs,
  importUrlArgs,
  highlightImportOptionsArgs,
  idArgs,
  labArtifactGetArgs,
  labArtifactListArgs,
  labArtifactArgs,
  labArtifactUpdateArgs,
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
  markCreateArgs,
  mergeBooksArgs,
  notesCompareArgs,
  notesListArgs,
  notesRelatedArgs,
  noteDraftArgs,
  noteIdArgs,
  chapterUnderstandImageArgs,
  chapterApplyCodeFixArgs,
  chapterCodeAssistArgs,
  chapterSaveContentArgs,
  notePatchArgs,
  notesGenerateArgs,
  notifyArgs,
  ocrImportOptionsArgs,
  openReleaseArgs,
  partsRenameArgs,
  preferencesSaveArgs,
  readerStyleArgs,
  readerSummaryArgs,
  readingPageSaveArgs,
  readingPlanSaveArgs,
  readingPositionArgs,
  readingStatsMergeArgs,
  readingStatsRecordArgs,
  readwiseTestArgs,
  rendererErrorReportArgs,
  booksRenameArgs,
  renameChapterArgs,
  saveAudioArgs,
  saveBinaryArgs,
  saveImageArgs,
  saveImagesArgs,
  saveTextArgs,
  saveTextFileArgs,
  searchArgs,
  settingsPatchArgs,
  shareCopyArgs,
  splitBookArgs,
  stageAudioChunkArgs,
  MAX_STAGED_AUDIO_BYTES,
  textImportArgs,
  ttsSynthesizeArgs,
  tutorAskStreamArgs,
  tutorEvaluateArgs,
  tutorEvaluateStreamArgs,
  verifyLockArgs,
  weeklySaveArgs,
  xhsCoverageArgs,
} from '../shared/ipc-schemas.js'

import { registerExtrasIpc } from './ipc/extras.js'
import { parseIpc } from './ipc/parse.js'

/**
 * 整章音频导出的暂存通道（app:stage-audio-chunk → app:save-audio）。
 *
 * 渲染层把 WAV/MP3 编码结果按 ≤2MB 的 Buffer 分片直接追加进临时目录，`combineAudioSegments`
 * 返回 `staged:<token>:<ext>` 引用；保存时这里认引用、弹既有保存对话框、从暂存目录 copyFile。
 * 整章音频不再做 base64 往返（45 分钟章节曾是 GB 级峰值内存的主因）。
 * token 锁死 UUIDv4 形态：暂存文件名由它拼出，不给路径穿越留口子。
 */
const AUDIO_STAGED_REF = /^staged:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(wav|mp3)$/

function audioStageDir(): string {
  return path.join(app.getPath('temp'), 'thinread-audio-stages')
}

function audioStagePath(token: string, ext: string): string {
  return path.join(audioStageDir(), `${token}.${ext}`)
}

function parseStagedAudioRef(value: string): { token: string; ext: 'wav' | 'mp3' } | null {
  const match = AUDIO_STAGED_REF.exec(value)
  return match ? { token: match[1]!, ext: match[2] as 'wav' | 'mp3' } : null
}

/**
 * `LabRequest.tool` 是 `LabToolId` 联合类型，但 `shared/types.ts` 没有为它维护可派生
 * `z.enum` 的常量数组；边界 schema 只约束类型与长度，未注册的 tool 由 `runLab`/`labChat`
 * 的注册表查找回「这个工作台任务暂不支持」拒掉，这里只做类型归一。
 */
function asLabRequest(request: Omit<LabRequest, 'tool'> & { tool: string }): LabRequest {
  return { ...request, tool: request.tool as LabToolId }
}

type ReadwiseProbe = { status: number } | { error: string }

async function probeReadwise(url: string, token: string, scheme: string): Promise<ReadwiseProbe> {
  try {
    const response = await fetch(url, {
      headers: { Authorization: `${scheme} ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
    return { status: response.status }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

function probeLabel(probe: ReadwiseProbe): string {
  return 'status' in probe ? `HTTP ${probe.status}` : probe.error
}

function probeSucceeded(probe: ReadwiseProbe, statuses: number[]): boolean {
  return 'status' in probe && statuses.includes(probe.status)
}

/**
 * 「测试连接」失败时给用户看的那句话。
 *
 * 原来直接返回 `error.message`，SDK / fetch 抛上来的多是英文技术串（`fetch failed`、
 * `getaddrinfo ENOTFOUND api.xxx.com`、`401 Unauthorized`），渲染层再原样 toast 出来，
 * 中文用户既读不懂也不知道下一步做什么。这里按「网络层 → 鉴权 → 限流 → 服务端」的顺序
 * 映射成中文可行动文案；认不出的保留原文并加「连接失败：」前缀，至少说明是连通性环节。
 *
 * 只服务 settings:test 这一处返回结构，其它 handler 的错误文案各自整形（OPDS 走
 * `describeFetchFailure`，渲染层走 `src/lib/errors.ts` 的 `messageOf`）。
 */
function describeTestFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const probe = raw.replace(/\s+/g, ' ').trim()
  if (!probe) return '连接失败：没有拿到错误信息。请检查 Base URL 与网络后重试。'
  if (/ECONNREFUSED/i.test(probe)) {
    return '连接被拒绝：服务端没有在这个地址/端口上监听。请检查 Base URL 是否正确、本地模型服务是否已启动。'
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(probe)) {
    return '域名解析失败：找不到这个 Base URL 的主机。请检查地址拼写和 DNS/代理设置。'
  }
  if (/ECONNRESET|EHOSTUNREACH|ENETUNREACH|ECONNABORTED/i.test(probe)) {
    return '连接中断：网络不稳定或被代理拦截。请检查网络与代理后重试。'
  }
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|timeout|timed out/i.test(probe)) {
    return '连接超时：25 秒内没有收到响应。请检查网络、代理和 Base URL，或换一个更快的模型。'
  }
  if (/\b401\b|unauthorized|authentication|invalid.*(?:api.?key|token)/i.test(probe)) {
    return 'Key 无效或已过期（401）。请在设置里重新粘贴 API Key，并确认它属于选中的服务商。'
  }
  if (/\b403\b|forbidden|permission/i.test(probe)) {
    return '没有访问权限（403）。请确认这个 Key 有该模型的调用权限，或换一个有权限的模型。'
  }
  if (/\b429\b|rate.?limit|too many requests/i.test(probe)) {
    return '请求过于频繁（429）。服务商限流了，稍等一会儿再试。'
  }
  if (/(?:status|statuscode|code|http|response)[^\d]{0,12}5\d\d\b|internal server error|bad gateway|service unavailable/i.test(probe)) {
    return '服务商暂时不可用（5xx）。请稍后重试，或换一个模型/服务商。'
  }
  const trimmed = probe.length > 180 ? `${probe.slice(0, 180)}…` : probe
  return `连接失败：${trimmed}`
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
const COVERAGE_PAGE_CHAPTERS = 120

const activeComposes = new Map<string, AbortController>()
let activeFormat: AbortController | null = null
let activeFormatBookId: string | null = null
const activeChapterFormats = new Map<string, AbortController>()
const activeTranslations = new Map<string, AbortController>()
const activeBookTranslations = new Map<string, AbortController>()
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

function notifyPreviousTaskCancelled(sender: JobSender): void {
  try {
    if (!sender.isDestroyed()) sender.send('app:notice', { kind: 'info', text: '已取消上一个 AI 任务。' })
  } catch {
    // 窗口已关闭时忽略。
  }
}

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
        error: undefined,
      })
    }
  }
}

function cancelFormats(target?: AiJobCancelTarget, sender?: JobSender | null): void {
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
      error: undefined,
    })
  }
  if (!target?.chapterId && (!target?.bookId || activeFormatBookId === target.bookId)) {
    activeFormat?.abort()
    activeFormat = null
    activeFormatBookId = null
  }
}

function cancelComposeRuns(target?: AiJobCancelTarget, sender?: JobSender | null): void {
  for (const [bookId, controller] of activeComposes) {
    if (target?.bookId && bookId !== target.bookId) continue
    controller.abort()
    activeComposes.delete(bookId)
    patchAiJob(sender ?? null, `ai-compose:${bookId}`, {
      status: 'cancelled',
      detail: '已取消合并',
      error: undefined,
    })
  }
}

function cancelTranslations(target?: AiJobCancelTarget, sender?: JobSender | null): void {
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
      error: undefined,
    })
  }
}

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
    send(channel, payload) {
      if (!sender.isDestroyed()) sender.send(channel, payload)
    },
    release() {
      if (notesRuns.get(runKey)?.controller === controller) notesRuns.delete(runKey)
    },
    isCurrent() {
      return notesRuns.get(runKey)?.controller === controller
    },
    isSuperseded() {
      const current = notesRuns.get(runKey)
      return Boolean(current && current.controller !== controller)
    },
  }
}

function beginLabSignal(sender: {
  isDestroyed(): boolean
  send(channel: string, payload: unknown): void
}): AbortSignal {
  if (activeLab) notifyPreviousTaskCancelled(sender)
  activeLab?.abort()
  activeLab = new AbortController()
  return activeLab.signal
}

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
          content: item.content.slice(0, 300),
        })),
      demo: settings.provider === 'demo',
      cacheDir: path.join(app.getPath('userData'), 'notes-cache'),
      fresh: options?.fresh === true,
    },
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
    meta: JSON.stringify({ bookId: chapter.bookId, chapterId, chapterTitle: chapter.title }),
  })
  return { notes, report: result.report }
}

function formatSourceHtml(chapter: ReturnType<typeof getChapter>): string {
  const escapeHtml = (value: string): string =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  // 图片理解已经写进 formatted_html 时，以它作为排版源，避免再次排版把说明丢掉。
  if (chapter.formattedHtml?.includes('image-understanding')) return chapter.formattedHtml
  return (
    chapter.html ??
    chapter.text
      .split(/\n{2,}/)
      .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
      .join('')
  )
}

async function formatChapterToDb(
  chapterId: string,
  instruction: string | undefined,
  signal?: AbortSignal,
  options: FormatChapterOptions = {},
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
        signal,
      }),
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
    meta: JSON.stringify({ bookId: chapter.bookId, chapterId, chapterTitle: chapter.title }),
  })
  return {
    chapterId,
    html: result.html,
    removed: result.removed,
    style: savedStyle,
    note: result.note,
    chars,
  }
}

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
        quote: note.quote,
      })),
  }
}

let activeImport: AbortController | null = null
/**
 * 进行中的长写入（整本导入 / 重新解析）：abort 只能挡住下一批，
 * 已排队的分批事务要等它落完，退出前靠这个集合做短超时排空。
 */
const pendingWrites = new Set<Promise<unknown>>()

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

/** 正文保存/还原前的上一版 HTML，用于一次「撤销」；不跨重启保存。 */
const chapterHtmlUndo = new Map<string, { html: string; chars: number }>()

/** 记录当前显示层 HTML，供保存/还原后的一次撤销使用。 */
function rememberChapterHtml(chapterId: string): void {
  try {
    const current = getChapter(chapterId)
    const html = current.formattedHtml ?? current.html
    if (!html) return
    chapterHtmlUndo.set(chapterId, { html, chars: current.chars })
    while (chapterHtmlUndo.size > 20) {
      const oldest = chapterHtmlUndo.keys().next().value
      if (typeof oldest !== 'string') break
      chapterHtmlUndo.delete(oldest)
    }
  } catch {
    // 章节不存在时不记录，保存会正常抛错。
  }
}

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

  async function autoBackup(label: string): Promise<void> {
    try {
      createBackup(dataDir, 'auto', label)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`操作前自动备份失败，已取消本次操作：${detail}`)
    }
  }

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
        endPage: Math.max(0, Math.floor(range.endPage ?? 0)),
      })
    activeOcr = { controller, fileName, jobId: job.id }
    updateOcrJob(job.id, { status: 'running' })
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
          cancelled,
        } satisfies OcrErrorEvent)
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
          noLink: true,
        }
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
            visionPdfStructure: importOptions?.visionPdfStructure !== false,
          },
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
          filters: [{ name: '电子书', extensions: ['epub', 'pdf', 'mobi', 'azw3', 'docx', 'html', 'htm', 'md', 'markdown', 'txt'] }],
        })
      : await dialog.showOpenDialog({
          title: '导入电子书',
          properties: ['openFile'],
          filters: [{ name: '电子书', extensions: ['epub', 'pdf', 'mobi', 'azw3', 'docx', 'html', 'htm', 'md', 'markdown', 'txt'] }],
        })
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
      skipReferences: importOptions?.skipReferences === true,
    })
  })

  ipcMain.handle('books:import-highlights', async (_event, rawOptions: unknown): Promise<HighlightImportResult | null> => {
    const [importOptions] = parseIpc('books:import-highlights', highlightImportOptionsArgs, [rawOptions])
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '导入划线',
      properties: ['openFile'],
      filters: [{ name: 'Readwise / Kindle', extensions: ['csv', 'txt'] }],
    }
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
      filters: [{ name: '微信读书笔记', extensions: ['txt', 'md', 'markdown', 'html', 'htm'] }],
    }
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
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    }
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
        message: `Readwise 连接成功：常规划线可用（${classicScheme}），Reader 接口不可用（${probeLabel(reader)}）。`,
      }
    }
    if (readerOk) {
      return {
        ok: true,
        message: `Readwise 连接成功：Reader 接口可用，常规划线接口不可用（${classic.join('；')}）。`,
      }
    }
    return {
      ok: false,
      message: `Readwise 连接失败：常规划线（${classic.join('；')}），Reader（${probeLabel(reader)}）。`,
    }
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

  ipcMain.handle('books:open', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:open', bookIdArgs, [rawBookId])
    const book = getBookSummary(bookId)
    if (!book) throw new Error('找不到这本书')
    return { book, chapters: getChapters(bookId), style: getBookStyle(bookId) }
  })

  ipcMain.handle('reading-plan:get', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('reading-plan:get', bookIdArgs, [rawBookId])
    return getReadingPlan(bookId)
  })

  ipcMain.handle('reading-plan:list', () => listReadingPlans())

  ipcMain.handle('reading-plan:save', (_event, rawInput: unknown) => {
    const [input] = parseIpc('reading-plan:save', readingPlanSaveArgs, [rawInput])
    return saveReadingPlan(input)
  })

  ipcMain.handle('reading-plan:delete', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('reading-plan:delete', bookIdArgs, [rawBookId])
    deleteReadingPlan(bookId)
  })

  ipcMain.handle('books:rename', (_event, rawBookId: unknown, rawTitle: unknown, rawAuthor: unknown) => {
    const [bookId, title, author] = parseIpc('books:rename', booksRenameArgs, [rawBookId, rawTitle, rawAuthor])
    return renameBook(bookId, title, author ?? undefined)
  })

  ipcMain.handle('books:genre', (_event, rawBookId: unknown, rawGenre: unknown) => {
    const [bookId, genre] = parseIpc('books:genre', booksGenreArgs, [rawBookId, rawGenre])
    return setBookGenre(bookId, genre)
  })

  ipcMain.handle('chapters:rename', (_event, rawChapterId: unknown, rawTitle: unknown) => {
    const [chapterId, title] = parseIpc('chapters:rename', renameChapterArgs, [rawChapterId, rawTitle])
    renameChapter(chapterId, title)
  })

  ipcMain.handle('parts:rename', (_event, rawBookId: unknown, rawPartIndex: unknown, rawTitle: unknown) => {
    const [bookId, partIndex, title] = parseIpc('parts:rename', partsRenameArgs, [rawBookId, rawPartIndex, rawTitle])
    renamePart(bookId, partIndex, title)
  })

  ipcMain.handle('books:save-style', (_event, rawBookId: unknown, rawStyle: unknown) => {
    const [bookId, style] = parseIpc('books:save-style', readerStyleArgs, [rawBookId, rawStyle])
    return saveBookStyle(bookId, style)
  })

  ipcMain.handle('chapters:understand-image', async (_event, rawChapterId: unknown, rawImageSrc: unknown) => {
    const [chapterId, imageSrc] = parseIpc('chapters:understand-image', chapterUnderstandImageArgs, [
      rawChapterId,
      rawImageSrc,
    ])
    const chapter = getChapter(chapterId)
    const book = getBookSummary(chapter.bookId)
    const settings = getActiveSettings('notes')
    if (settings.provider === 'demo') throw new Error('演示模式不支持图片理解，请先在设置里配置真实视觉模型。')

    const run = async (
      config: ModelConfig,
      model: string,
      provider: ModelConfig['provider'],
      fallback: boolean,
    ) => {
      const result = await traceAsync(
        {
          step: 'image-understanding',
          scope: chapterId,
          model,
          promptVersion: 'image-understanding-v1',
        },
        () =>
          understandImageInChapter({
            chapterId,
            imageSrc,
            config,
            demo: false,
            bookTitle: book?.title ?? '',
            signal: AbortSignal.timeout(120_000),
          }),
      )
      const chars = saveChapterFormat(chapterId, result.html, chapter.removed)
      return { ...result, chars, model, provider, fallback }
    }

    try {
      // 先直接尝试当前模型：有些模型（例如 DeepSeek 的某些版本）不在常见视觉名单里，
      // 但实际能接收图片；只有明确是图片能力错误时才回退到其他服务商。
      return await run(settings, settings.model, settings.provider, false)
    } catch (error) {
      if (!isVisionError(error)) throw error
      const vision = await resolveVisionModel({ provider: settings.provider, model: settings.model })
      return await run(vision.config, vision.model, vision.provider, true)
    }
  })

  ipcMain.handle('chapters:save-content', async (_event, rawChapterId: unknown, rawHtml: unknown) => {
    const [chapterId, html] = parseIpc('chapters:save-content', chapterSaveContentArgs, [
      rawChapterId,
      rawHtml,
    ])
    const clean = sanitizeChapterHtml(stripEditorArtifacts(html))
    if (!htmlToText(clean).trim()) throw new Error('正文不能为空。')
    rememberChapterHtml(chapterId)
    const chars = saveChapterContent(chapterId, clean)
    return { html: clean, chars }
  })

  ipcMain.handle('chapters:undo-content', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:undo-content', chapterIdArgs, [rawChapterId])
    const previous = chapterHtmlUndo.get(chapterId)
    if (!previous) throw new Error('没有可撤销的正文修改。')
    chapterHtmlUndo.delete(chapterId)
    const chars = saveChapterContent(chapterId, previous.html)
    return { html: previous.html, chars }
  })

  ipcMain.handle('chapters:apply-code-fix', async (_event, rawChapterId: unknown, rawCode: unknown, rawFixed: unknown) => {
    const [chapterId, code, fixed] = parseIpc('chapters:apply-code-fix', chapterApplyCodeFixArgs, [
      rawChapterId,
      rawCode,
      rawFixed,
    ])
    const chapter = getChapter(chapterId)
    const source = chapter.formattedHtml ?? chapter.html ?? ''
    if (!source.trim()) throw new Error('这一章没有可理解的代码。')
    const replaced = replaceCodeBlock(source, code, fixed)
    if (!replaced.changed || !replaced.html) return { changed: false }
    const chars = saveChapterFormat(chapterId, replaced.html, chapter.removed)
    return { changed: true, html: replaced.html, chars }
  })

  ipcMain.handle('chapters:code-assist', async (_event, rawChapterId: unknown, rawCode: unknown, rawMode: unknown, rawLanguage: unknown) => {
    const [chapterId, code, mode, language] = parseIpc('chapters:code-assist', chapterCodeAssistArgs, [
      rawChapterId,
      rawCode,
      rawMode,
      rawLanguage,
    ])
    const chapter = getChapter(chapterId)
    const book = getBookSummary(chapter.bookId)
    const settings = getActiveSettings('notes')
    if (settings.provider === 'demo') throw new Error('演示模式不支持代码检查，请先配置真实模型。')
    const common = {
      config: settings,
      demo: false,
      code,
      language: language ?? '',
      chapterTitle: chapter.title,
      bookTitle: book?.title ?? '',
      signal: AbortSignal.timeout(120_000),
    }
    if (mode === 'review') {
      const text = await traceAsync(
        { step: 'code-review', scope: chapterId, model: settings.model, promptVersion: 'code-review-v1' },
        () => reviewCode(common),
      )
      return { mode, text, model: settings.model }
    }
    const source = chapter.formattedHtml ?? chapter.html ?? ''
    if (!source.trim()) throw new Error('这一章没有可理解的代码。')
    if (mode === 'fix') {
      const fixed = await traceAsync(
        { step: 'code-fix', scope: chapterId, model: settings.model, promptVersion: 'code-fix-v2' },
        () => fixCode(common),
      )
      return { mode, text: fixed, model: settings.model }
    }
    const text = await traceAsync(
      { step: 'code-explain', scope: chapterId, model: settings.model, promptVersion: 'code-explain-v1' },
      () => explainCode(common),
    )
    const inserted = insertCodeUnderstanding(source, code, text)
    const chars = inserted.html ? saveChapterFormat(chapterId, inserted.html, chapter.removed) : undefined
    return {
      mode,
      text,
      html: inserted.html,
      chars,
      understood: inserted.understood,
      skipped: inserted.skipped,
      model: settings.model,
    }
  })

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
      updatedAt: new Date().toISOString(),
    })
    const startedAt = Date.now()
    const heartbeat = setInterval(() => {
      const seconds = Math.round((Date.now() - startedAt) / 1000)
      patchAiJob(sender, jobId, { detail: `${baseDetail} · 已用 ${seconds} 秒` })
    }, 15_000)
    try {
      const result = await formatChapterToDb(chapterId, instruction, controller.signal, options ?? undefined)
      const current = activeChapterFormats.get(chapterId) === controller
      if (current) {
        if (!sender.isDestroyed()) sender.send('chapter:formatted', result)
        patchAiJob(sender, jobId, {
          status: 'done',
          detail: `完成 · ${result.chars.toLocaleString()} 字`,
          done: 1,
          total: 1,
        })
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
          error: aborted ? undefined : message,
        })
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
          status: 'running',
        })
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
            message: `正在排版 · 已用 ${seconds} 秒`,
          } satisfies BookFormatProgress)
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
            message: '正在排版',
          } satisfies BookFormatProgress)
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
                message: '正文太短，已跳过',
              } satisfies BookFormatProgress)
              updateBackgroundTask(taskId, { done: index + 1, failures: failed })
              continue
            }
            const result = await formatChapterToDb(meta.id, undefined, controller.signal, {
              skipReferences: options?.skipReferences === true,
            })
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
              done: index + 1,
            } satisfies BookFormatProgress)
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
              message,
            } satisfies BookFormatProgress)
            updateBackgroundTask(taskId, { done: index + 1, failures: failed })
          }
        }
        // 被新的整本排版接管时，旧任务不要再覆盖新任务的进度。
        const superseded = activeFormat !== null && activeFormat !== controller
        if (!superseded) {
          updateBackgroundTask(taskId, {
            status: controller.signal.aborted ? 'paused' : failed.length > 0 ? 'error' : 'done',
            done: formatted + skipped + failed.length,
            failures: failed,
          })
          send('book:format:done', {
            bookId,
            formatted,
            skipped,
            failed,
            cancelled: controller.signal.aborted,
          } satisfies BookFormatDoneEvent)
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
          cancelled: controller.signal.aborted,
        } satisfies BookFormatDoneEvent)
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
          translatedAt: chapter.translatedAt ?? new Date().toISOString(),
        })
      }
      return
    }

    const previous = activeTranslations.get(chapterId)
    previous?.abort()
    const controller = new AbortController()
    activeTranslations.set(chapterId, controller)
    const sender = event.sender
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
      updatedAt: new Date().toISOString(),
    })

    void (async () => {
      try {
        const result = await translateChapter({
          bookTitle: book.title,
          chapterTitle: chapter.title,
          html: chapter.formattedHtml ?? chapter.html ?? '',
          text: chapter.text,
          config: getActiveSettings('notes'),
          signal: controller.signal,
          onProgress: (done, total) => {
            if (activeTranslations.get(chapterId) !== controller) return
            send('chapter:translation:progress', { chapterId, done, total, message: `翻译 ${done}/${total}` })
            patchAiJob(sender, jobId, {
              detail: `翻译 ${done}/${total}`,
              done,
              total: Math.max(1, total),
            })
          },
        })
        if (controller.signal.aborted || activeTranslations.get(chapterId) !== controller) return
        const { translatedAt } = saveChapterTranslation(chapterId, result.html, result.text)
        // 单章翻译也要记失败段数：全书「只补未完成章节」的判断依据是这份台账，
        // 漏记的话这一章会被当成已经翻好，失败的那几段永远留成原文。
        recordChapterTranslationOutcome({
          chapterId,
          bookId: chapter.bookId,
          failedUnits: result.failedUnits,
          totalUnits: result.totalUnits,
        })
        send('chapter:translated', {
          chapterId,
          text: result.text,
          html: result.html,
          translatedAt,
        })
        patchAiJob(sender, jobId, {
          status: 'done',
          detail: `完成 · ${result.text.length.toLocaleString()} 字`,
          done: 1,
          total: 1,
        })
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
          error: aborted ? undefined : message,
        })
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
    const send = (channel: string, payload: unknown): void => {
      if (!sender.isDestroyed()) sender.send(channel, payload)
    }
    const taskId = `translate:${bookId}`
    const targets = selectTranslatableChapters(bookId, options ?? undefined).map((chapter) => ({
      id: chapter.id,
      title: chapter.title,
    }))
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
      meta: { translateOptions: options ?? {} },
    })
    send('book:translation:progress', {
      bookId,
      title: book.title,
      done: 0,
      total: targets.length,
      translated: info.translated,
      message: '准备翻译',
    } satisfies BookTranslationProgress)

    void (async () => {
      try {
        const result = await runBookTranslation({
          bookId,
          options: options ?? undefined,
          signal: controller.signal,
          onProgress: (progress) => {
            if (activeBookTranslations.get(bookId) !== controller) return
            updateBackgroundTask(taskId, { status: 'running', done: progress.done })
            send('book:translation:progress', {
              bookId,
              title: book.title,
              done: progress.done,
              total: progress.total,
              translated: progress.translated,
              message: progress.message ?? progress.title,
            } satisfies BookTranslationProgress)
          },
          onChapterTranslated: (chapter) => {
            if (activeBookTranslations.get(bookId) !== controller) return
            send('chapter:translated', chapter)
          },
        })
        if (activeBookTranslations.get(bookId) !== controller) return
        updateBackgroundTask(taskId, {
          status: result.cancelled ? 'paused' : result.failed.length > 0 ? 'error' : 'done',
          done: result.translated + result.skipped + result.failed.length,
          failures: result.failed,
        })
        send('book:translation:done', {
          bookId,
          translated: result.translated,
          skipped: result.skipped,
          failed: result.failed,
          cancelled: result.cancelled,
        } satisfies BookTranslationDoneEvent)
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
          ...(aborted ? {} : { error: message }),
        } satisfies BookTranslationDoneEvent)
      } finally {
        if (activeBookTranslations.get(bookId) === controller) activeBookTranslations.delete(bookId)
      }
    })()
  })

  ipcMain.handle('ai:jobs-list', () => listAiJobs())

  ipcMain.handle('ai:job-state', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('ai:job-state', aiJobStateArgs, [rawChapterId])
    return {
      notes: getAiJob(`ai-notes:${chapterId}`) ?? null,
      format: getAiJob(`ai-format:${chapterId}`) ?? null,
      translate: getAiJob(`ai-translate:${chapterId}`) ?? null,
    }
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

  ipcMain.handle('books:reparse', async (event, rawBookId: unknown, rawOptions: unknown) => {
    const [bookId, options] = parseIpc('books:reparse', bookReparseArgs, [rawBookId, rawOptions])
    cancelNotesRuns({ bookId }, event.sender)
    cancelFormats({ bookId }, event.sender)
    cancelTranslations({ bookId }, event.sender)
    cancelComposeRuns({ bookId }, event.sender)
    const record = getBookRecord(bookId)
    if (!record) throw new Error('找不到这本书')
    await autoBackup(`重新解析《${record.title}》前`)
    // `activeImport` 是单槽位：直接覆盖会让先前启动的导入失去唯一引用，
    // `books:import-cancel` 再也终止不了它，而且新解析会和旧导入并发写同一批章节。
    activeImport?.abort()
    const controller = new AbortController()
    activeImport = controller
    try {
      const parsed = await reparseBookFile(
        record,
        dataDir,
        {
          skipReferences: options?.skipReferences === true,
          deepPdf: options?.deepPdf === true,
        },
        (progress) => {
          if (!event.sender.isDestroyed()) event.sender.send('docling:progress', { ...progress, bookId })
        },
        controller.signal,
      )
      const chapters = classifyImportedChapters(parsed.chapters)
      return await trackedWrite(() =>
        replaceBookChaptersAsync(bookId, { title: parsed.title, author: parsed.author, chapters }),
      )
    } finally {
      if (activeImport === controller) activeImport = null
    }
  })

  ipcMain.handle('books:merge', async (_event, rawIds: unknown, rawTitle: unknown, rawAuthor: unknown) => {
    const [bookIds, title, author] = parseIpc('books:merge', mergeBooksArgs, [rawIds, rawTitle, rawAuthor])
    const ids = [...new Set(bookIds)]
    const target = getBookSummary(ids[0]!)
    if (!target) throw new Error('找不到要合并的第一本书。')
    await autoBackup(`合并 ${ids.length} 本书前`)
    const targetDir = path.join(dataDir, 'books', target.id)
    await fs.mkdir(targetDir, { recursive: true })
    // 先校验所有要删除的目录，避免合并成功后才发现某个 id 非法、留下半套数据。
    const removableDirs = ids.slice(1).map((id) => bookStorageDir(dataDir, id))
    const mergedPath = path.join(targetDir, 'source-merged.txt')
    // 逐章写盘：合并上限是 100 本书，先拼成一个大字符串再 writeFile 会同时占住
    // 「整本书库的正文副本 + 一次写的编码缓冲」两份内存，上千章的书库下很容易出现卡顿。
    const handle = await fs.open(mergedPath, 'w')
    try {
      let first = true
      for (const id of ids) {
        for (const chapter of getChapterTexts(id, { includeHidden: true })) {
          await handle.write(`${first ? '' : '\n\n'}# ${chapter.title}\n\n${chapter.text}`)
          first = false
        }
      }
    } catch (error) {
      await handle.close().catch(() => undefined)
      await fs.rm(mergedPath, { force: true })
      throw error
    }
    await handle.close()
    try {
      const merged = mergeBooks(ids, title ?? '', author ?? '', mergedPath)
      await Promise.all(removableDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })))
      return merged
    } catch (error) {
      await fs.rm(mergedPath, { force: true })
      throw error
    }
  })

  ipcMain.handle('books:split', async (_event, rawBookId: unknown, rawChapterId: unknown, rawTitle: unknown) => {
    const [bookId, fromChapterId, title] = parseIpc('books:split', splitBookArgs, [
      rawBookId,
      rawChapterId,
      rawTitle,
    ])
    const book = getBookSummary(bookId)
    if (!book) throw new Error('找不到这本书。')
    const chapters = getChapters(bookId)
    const splitIndex = chapters.findIndex((chapter) => chapter.id === fromChapterId)
    if (splitIndex <= 0 || splitIndex >= chapters.length) throw new Error('拆分点两侧都必须有章节。')
    await autoBackup(`拆分《${book.title}》前`)
    const newBookId = crypto.randomUUID()
    const bookDir = path.join(dataDir, 'books', newBookId)
    await fs.mkdir(bookDir, { recursive: true })
    const movedText = chapters
      .slice(splitIndex)
      .map((chapter) => `# ${chapter.title}\n\n${getChapter(chapter.id).text}`)
      .join('\n\n')
    const storedPath = path.join(bookDir, 'source.txt')
    await fs.writeFile(storedPath, movedText, 'utf8')
    const originalDir = path.join(dataDir, 'books', bookId)
    await fs.mkdir(originalDir, { recursive: true })
    const prefixPath = path.join(originalDir, 'source-split.txt')
    const prefixText = chapters
      .slice(0, splitIndex)
      .map((chapter) => `# ${chapter.title}\n\n${getChapter(chapter.id).text}`)
      .join('\n\n')
    await fs.writeFile(prefixPath, prefixText, 'utf8')
    try {
      return splitBook(bookId, fromChapterId, title ?? '', storedPath, newBookId, prefixPath)
    } catch (error) {
      await fs.rm(bookDir, { recursive: true, force: true })
      throw error
    }
  })

  ipcMain.handle('books:delete', async (event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:delete', bookIdArgs, [rawBookId])
    cancelNotesRuns({ bookId }, event.sender)
    cancelFormats({ bookId }, event.sender)
    cancelTranslations({ bookId }, event.sender)
    // 成书任务也要停：否则这本书被删掉后 `composeBook` 仍会跑完并
    // `saveLabArtifact({ tool: 'book-compose', scope: 'book:<已删除的 bookId>' })`，
    // 留下孤儿内容行，还继续烧 token。
    cancelComposeRuns({ bookId }, event.sender)
    const record = getBookRecord(bookId)
    if (record) await autoBackup(`删除《${record.title}》前`)
    const payload = snapshotBookForTrash(bookId)
    if (!payload) throw new Error('这本书不存在。')
    const bookDir = bookStorageDir(dataDir, bookId)
    const trashDir = path.join(dataDir, 'trash', 'books', bookId)
    await fs.mkdir(path.dirname(trashDir), { recursive: true })
    await fs.rm(trashDir, { recursive: true, force: true }).catch(() => undefined)
    let moved = false
    try {
      await fs.rename(bookDir, trashDir)
      moved = true
    } catch {
      // 原始目录已经不存在时仍然保留数据库快照。
    }
    try {
      saveBookTrash(bookId, payload, path.relative(dataDir, trashDir))
      deleteBookRow(bookId)
    } catch (error) {
      if (moved) await fs.rename(trashDir, bookDir).catch(() => undefined)
      throw error
    }
  })

  ipcMain.handle('books:trash-list', () => listTrashedBooks())

  ipcMain.handle('books:trash-restore', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:trash-restore', bookIdArgs, [rawBookId])
    const book = restoreTrashedBook(bookId)
    if (!book) throw new Error('回收站里没有这本书，或原书已经存在。')
    const trashDir = path.join(dataDir, 'trash', 'books', bookId)
    const bookDir = bookStorageDir(dataDir, bookId)
    const relativeTrash = path.relative(dataDir, trashDir)
    try {
      await fs.mkdir(path.dirname(bookDir), { recursive: true })
      await fs.rename(trashDir, bookDir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EXDEV') {
        // 跨卷（数据目录在另一个挂载点）：rename 一定失败，用复制 + 删除完成移动，
        // 否则书「恢复成功」但文件永远搬不回来。
        try {
          await fs.cp(trashDir, bookDir, { recursive: true })
          await fs.rm(trashDir, { recursive: true, force: true })
        } catch (copyError) {
          await rollbackTrashRestore(bookId, relativeTrash, book, copyError)
        }
      } else if (code === 'ENOENT') {
        // 源文件可能已被清理；数据库行仍能恢复阅读和笔记，但要留痕。
        logWarn('trash', '恢复书籍时回收站目录不存在，只恢复了数据库记录', { relative: relativeTrash })
      } else {
        await rollbackTrashRestore(bookId, relativeTrash, book, error)
      }
    }
    return book
  })

  /**
   * 回收站目录搬不回去时把数据库记录放回回收站：
   * `restoreTrashedBook()` 已经把记录从回收站移回正式表，若不回滚，
   * `trash/books/<id>` 会变成没有任何记录指向的孤儿目录（`trash-purge`/`trash-empty`
   * 都依赖数据库记录，永远清不到它），而用户看到的是一本打不开的书。
   */
  const rollbackTrashRestore = async (
    bookId: string,
    relativeTrash: string,
    book: { title: string },
    cause: unknown,
  ): Promise<never> => {
    const message = cause instanceof Error ? cause.message : String(cause)
    logWarn('trash', '恢复书籍失败，已放回回收站', { relative: relativeTrash, error: message })
    try {
      const payload = snapshotBookForTrash(bookId)
      if (payload) {
        saveBookTrash(bookId, payload, relativeTrash)
        deleteBookRow(bookId)
      }
    } catch (rollbackError) {
      logWarn('trash', '回滚回收站记录失败', {
        relative: relativeTrash,
        error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      })
    }
    throw new Error(`恢复《${book.title}》失败：无法移动书文件（${message}），这本书已保留在回收站。`)
  }

  /**
   * 按**路径片段**判断，而不是硬编码 `'trash/books/'`：写入时用的是
   * `path.relative(dataDir, trashDir)`，在 Windows 上得到 `trash\books\<id>`，
   * 原写法 `startsWith('trash/books/')` 恒为 false 并静默 return ——
   * `books:trash-purge` / `books:trash-empty` 只删数据库行，回收站里的书文件永远残留。
   */
  const removeTrashDir = async (relative: string): Promise<void> => {
    const segments = relative.split(/[\\/]+/).filter(Boolean)
    if (segments.length < 3 || segments[0] !== 'trash' || segments[1] !== 'books') {
      logWarn('trash', '跳过不是回收站书籍目录的清理请求', { relative })
      return
    }
    const target = path.resolve(dataDir, ...segments)
    const root = path.resolve(dataDir, 'trash', 'books')
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      logWarn('trash', '回收站清理路径越界，已跳过', { relative })
      return
    }
    await fs.rm(target, { recursive: true, force: true })
  }

  ipcMain.handle('books:trash-purge', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:trash-purge', bookIdArgs, [rawBookId])
    const relative = purgeTrashedBook(bookId)
    if (relative) await removeTrashDir(relative)
  })

  ipcMain.handle('books:trash-empty', async () => {
    const dirs = emptyBookTrash()
    await Promise.all(dirs.map((relative) => removeTrashDir(relative)))
  })

  ipcMain.handle('chapters:get', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:get', chapterIdArgs, [rawChapterId])
    return getChapter(chapterId)
  })

  ipcMain.handle('books:progress', (_event, rawBookId: unknown, rawChapterId: unknown) => {
    const [bookId, chapterId] = parseIpc('books:progress', bookChapterArgs, [rawBookId, rawChapterId])
    setProgress(bookId, chapterId)
  })

  ipcMain.handle('reading:position-get', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('reading:position-get', chapterIdArgs, [rawChapterId])
    return getReadingPosition(chapterId)
  })

  ipcMain.handle('reading:position-save', (_event, rawInput: unknown) => {
    // 原来只做 String()/Number() 转换：渲染层传 `{}` 会写成 `bookId: "undefined"`，
    // 传 NaN 会原样落库并让这条阅读位置永久不可恢复，且不会有任何提示。
    const [input] = parseIpc('reading:position-save', readingPositionArgs, [rawInput])
    saveReadingPosition(input)
  })

  ipcMain.handle('reading:page-save', (_event, rawChapterId: unknown, rawBookId: unknown, rawPage: unknown) => {
    const [chapterId, bookId, page] = parseIpc('reading:page-save', readingPageSaveArgs, [
      rawChapterId,
      rawBookId,
      rawPage,
    ])
    saveReadingPage(chapterId, bookId, page)
  })

  ipcMain.handle('reading:stats-get', () => getReadingStatsRecord())

  ipcMain.handle('reading:stats-merge', (_event, raw: unknown) => {
    const [stats] = parseIpc('reading:stats-merge', readingStatsMergeArgs, [raw])
    return mergeReadingStatsRecord(stats)
  })

  ipcMain.handle('reading:stats-record', (_event, rawDay: unknown, rawSeconds: unknown, rawBookId: unknown) => {
    const [day, seconds, bookId] = parseIpc('reading:stats-record', readingStatsRecordArgs, [
      rawDay,
      rawSeconds,
      rawBookId,
    ])
    recordReadingStats(day, seconds, bookId ?? null)
  })

  ipcMain.handle('settings:detect-local', async (): Promise<LocalModelDetection> => {
    const [ollama, lmstudio] = await Promise.all([
      listProviderModels({ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' }),
      listProviderModels({ provider: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1' }),
    ])
    return { ollama: ollama.models, lmstudio: lmstudio.models }
  })

  ipcMain.handle('preferences:get', () => getUiPreferences())

  ipcMain.handle('preferences:save', (_event, rawPatch: unknown) => {
    const [patch] = parseIpc('preferences:save', preferencesSaveArgs, [rawPatch])
    return saveUiPreferences(patch)
  })

  ipcMain.handle('weekly:save', (_event, rawInput: unknown) => {
    const [input] = parseIpc('weekly:save', weeklySaveArgs, [rawInput])
    return saveWeeklyReview(input)
  })

  ipcMain.handle('weekly:list', () => listWeeklyReviews())

  ipcMain.handle('bookmarks:list', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('bookmarks:list', bookIdArgs, [rawBookId])
    return listBookmarks(bookId)
  })

  ipcMain.handle('bookmarks:create', (_event, rawInput: unknown) => {
    const [input] = parseIpc('bookmarks:create', bookmarkDraftArgs, [rawInput])
    return createBookmark({
      bookId: input.bookId,
      chapterId: input.chapterId,
      scrollRatio: input.scrollRatio,
      scrollTop: input.scrollTop,
      page: input.page ?? null,
      label: input.label?.trim() || '书签',
      quote: input.quote ?? null,
    }) satisfies ReadingBookmark
  })

  ipcMain.handle('bookmarks:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('bookmarks:delete', idArgs, [rawId])
    deleteBookmark(id)
  })

  ipcMain.handle('books:file', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:file', bookIdArgs, [rawBookId])
    const record = getBookRecord(bookId)
    if (!record || (record.format !== 'pdf' && record.format !== 'pdf-ocr')) {
      throw new Error('这本书没有可查看的原始 PDF。')
    }
    return new Uint8Array(await fs.readFile(record.filePath))
  })

  ipcMain.handle('tts:status', () => getTtsStatus())

  ipcMain.handle('tts:synthesize', async (_event, rawRequest: unknown) => {
    const [request] = parseIpc('tts:synthesize', ttsSynthesizeArgs, [rawRequest])
    return synthesizeTts(request)
  })

  ipcMain.handle('books:cover', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:cover', bookIdArgs, [rawBookId])
    const stored = getBookCover(bookId)
    if (stored) return stored
    const record = getBookRecord(bookId)
    if (!record || record.format !== 'epub') return null
    try {
      const { parseEpub } = await import('./parsers/epub.js')
      const parsed = parseEpub(await fs.readFile(record.filePath), record.filePath)
      if (!parsed.cover) return null
      const coverPath = path.join(path.dirname(record.filePath), `cover${parsed.cover.extension}`)
      await fs.writeFile(coverPath, parsed.cover.data)
      updateBookCover(bookId, coverPath)
      return getBookCover(bookId)
    } catch {
      return null
    }
  })

  ipcMain.handle('chapters:classify', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('chapters:classify', bookIdArgs, [rawBookId])
    const chapters = getChapters(bookId).map((chapter) => ({
      id: chapter.id,
      idx: chapter.idx,
      title: chapter.title,
      text: getChapter(chapter.id).text,
    }))
    return classifyChapters(chapters, getActiveSettings())
  })

  ipcMain.handle('chapters:flags', (_event, rawFlags: unknown) => {
    const [flags] = parseIpc('chapters:flags', chapterFlagsArgs, [rawFlags])
    applyChapterFlags(flags)
  })

  ipcMain.handle('chapters:delete', async (event, rawChapterIds: unknown) => {
    const [chapterIds] = parseIpc('chapters:delete', chapterIdsArgs, [rawChapterIds])
    for (const chapterId of chapterIds) {
      cancelNotesRuns({ chapterId }, event.sender)
      cancelFormats({ chapterId }, event.sender)
      cancelTranslations({ chapterId }, event.sender)
    }
    await autoBackup(`删除 ${chapterIds.length} 个章节前`)
    deleteChapters(chapterIds)
  })

  ipcMain.handle('chapters:trash-list', () => listTrashedChapters())

  ipcMain.handle('chapters:trash-restore', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:trash-restore', chapterIdArgs, [rawChapterId])
    return restoreTrashedChapter(chapterId)
  })

  ipcMain.handle('chapters:trash-purge', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:trash-purge', chapterIdArgs, [rawChapterId])
    purgeTrashedChapter(chapterId)
  })

  ipcMain.handle('chapters:trash-empty', () => emptyChapterTrash())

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
      const send = (text: string): void => {
        if (!event.sender.isDestroyed()) event.sender.send('tutor:ask-delta', { id: requestId, text })
      }
      const config = getActiveSettings()
      // 同一章只保留最后一次追问：切章/重新生成会把上一轮真正停掉，而不是继续跑完计费。
      const slotKey = `${event.sender.id}:${chapterId}:ask`
      const signal = tutorRequests.begin(slotKey)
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
              send,
            ),
        )
      } finally {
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
    const send = (text: string): void => {
      if (!event.sender.isDestroyed()) event.sender.send('tutor:feynman-delta', { id: requestId, text })
    }
    const config = getActiveSettings()
    const slotKey = `${event.sender.id}:${chapterId}:feynman`
    const signal = tutorRequests.begin(slotKey)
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
            send,
          ),
      )
    } finally {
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
    activeSummary?.abort()
    const controller = new AbortController()
    activeSummary = controller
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
      if (activeSummary === controller) activeSummary = null
    }
  })

  ipcMain.handle('reader:summary-cancel', () => {
    activeSummary?.abort()
    activeSummary = null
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
    const send = (text: string): void => {
      if (!event.sender.isDestroyed()) event.sender.send('lab:chat-delta', { id: requestId, text })
    }
    return traceAsync(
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
          send,
        ),
    )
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
    activeLab?.abort()
    activeLab = null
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

  ipcMain.handle('lab:artifact-get', (_event, rawTool: unknown, rawScope: unknown) => {
    const [tool, scope] = parseIpc('lab:artifact-get', labArtifactGetArgs, [rawTool, rawScope])
    return getLabArtifact(tool, scope ?? 'latest')
  })

  ipcMain.handle('lab:artifact-list', (_event, rawTool: unknown, rawLimit: unknown) => {
    const [tool, limit] = parseIpc('lab:artifact-list', labArtifactListArgs, [rawTool, rawLimit])
    return listLabArtifacts(tool, limit ?? 30)
  })

  ipcMain.handle('lab:artifact-save', (_event, rawInput: unknown) => {
    const [input] = parseIpc('lab:artifact-save', labArtifactArgs, [rawInput])
    return saveLabArtifact(input)
  })

  ipcMain.handle('lab:artifact-update', (_event, rawId: unknown, rawPatch: unknown) => {
    // 与 lab:artifact-save 走同一条校验路径：patch 是渲染进程构造的，长度/类型必须在这里挡住。
    const [id, patch] = parseIpc('lab:artifact-update', labArtifactUpdateArgs, [rawId, rawPatch])
    return updateLabArtifact(id, patch)
  })

  ipcMain.handle('content:list', (_event, rawFilter: unknown) => {
    const [filter] = parseIpc('content:list', contentFilterArgs, [rawFilter])
    return listContent(filter ?? {})
  })

  ipcMain.handle('content:list-page', async (_event, rawFilter: unknown) => {
    const [parsedFilter] = parseIpc('content:list-page', contentFilterArgs, [rawFilter])
    const safe = parsedFilter ?? {}
    const query = safe.query?.trim()
    if (query) {
      const ids = await searchIndexIds(query, 'content')
      if (ids !== null) return listContentPage({ ...safe, query: undefined, ids })
    }
    return listContentPage(safe)
  })

  ipcMain.handle('content:get', (_event, rawId: unknown) => {
    const [id] = parseIpc('content:get', idArgs, [rawId])
    return getContent(id)
  })

  ipcMain.handle('content:versions', (_event, rawTool: unknown, rawScope: unknown) => {
    const [tool, scope] = parseIpc('content:versions', contentVersionsArgs, [rawTool, rawScope])
    return listContentVersions(tool, scope)
  })

  ipcMain.handle('content:favorite', (_event, rawId: unknown, rawFavorite: unknown) => {
    const [id, favorite] = parseIpc('content:favorite', contentFavoriteArgs, [rawId, rawFavorite])
    return setContentFavorite(id, favorite)
  })

  ipcMain.handle('content:status', (_event, rawId: unknown, rawStatus: unknown) => {
    const [id, status] = parseIpc('content:status', contentStatusArgs, [rawId, rawStatus])
    return setContentStatus(id, status)
  })

  ipcMain.handle('content:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('content:delete', idArgs, [rawId])
    deleteContent(id)
  })

  ipcMain.handle('content:apply', (_event, rawId: unknown, rawAction: unknown) => {
    const [id, action] = parseIpc('content:apply', contentApplyArgs, [rawId, rawAction])
    return applyContent(id, action)
  })

  ipcMain.handle('content:purge', (_event, rawId: unknown) => {
    const [id] = parseIpc('content:purge', idArgs, [rawId])
    purgeContent(id)
  })

  ipcMain.handle('content:purge-all', () => purgeDeletedContent())

  ipcMain.handle('content:undo', (_event, rawToken: unknown) => {
    const [token] = parseIpc('content:undo', contentUndoArgs, [rawToken])
    return undoContentApply(token)
  })

  ipcMain.handle('marks:list', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('marks:list', chapterIdArgs, [rawChapterId])
    return listChapterMarks(chapterId)
  })

  ipcMain.handle('marks:create', (_event, rawInput: unknown) => {
    const [input] = parseIpc('marks:create', markCreateArgs, [rawInput])
    return createChapterMark(input)
  })

  ipcMain.handle('marks:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('marks:delete', idArgs, [rawId])
    deleteChapterMark(id)
  })

  ipcMain.handle('notes:list', (_event, rawBookId: unknown, rawChapterId: unknown) => {
    const [bookId, chapterId] = parseIpc('notes:list', notesListArgs, [rawBookId, rawChapterId])
    return listNotes(bookId, chapterId ?? null)
  })

  ipcMain.handle('notes:export-markdown', async (_event, rawFilter: unknown) => {
    const [filter] = parseIpc('notes:export-markdown', libraryFilterArgs, [rawFilter])
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '导出笔记为 Markdown',
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) {
      return { saved: false, path: null, count: 0, canceled: true }
    }
    return exportNotesMarkdown(result.filePaths[0]!, filter ?? {})
  })

  ipcMain.handle('notes:related', async (_event, rawBookId: unknown, rawTags: unknown, rawQueryText: unknown) => {
    const [bookId, tags, queryText] = parseIpc('notes:related', notesRelatedArgs, [rawBookId, rawTags, rawQueryText])
    try {
      const query = queryText ?? ''
      // 回声只参考知识点/用户笔记；读薄稿和章节小结不是独立知识点。
      const semantic = await semanticRelatedNotes(bookId, query, 6, {
        excludeKinds: ['condensed', 'summary', 'question'],
      })
      if (semantic && semantic.length > 0) return semantic
      return listRelatedNotes(bookId, tags, 6, {
        excludeKinds: ['summary'],
      })
    } catch (error) {
      console.warn('[notes:related] 查询相关笔记失败', error instanceof Error ? error.message : error)
      return []
    }
  })

  ipcMain.handle('notes:create', (_event, rawDraft: unknown) => {
    const [draft] = parseIpc('notes:create', noteDraftArgs, [rawDraft])
    return createNote(draft)
  })

  ipcMain.handle('notes:update', (_event, rawNoteId: unknown, rawPatch: unknown) => {
    const [noteId, patch] = parseIpc('notes:update', notePatchArgs, [rawNoteId, rawPatch])
    return updateNote(noteId, patch)
  })

  ipcMain.handle('notes:delete', (_event, rawNoteId: unknown) => {
    const [noteId] = parseIpc('notes:delete', noteIdArgs, [rawNoteId])
    return trashNote(noteId)
  })

  ipcMain.handle('notes:restore', (_event, rawNoteId: unknown) => {
    const [noteId] = parseIpc('notes:restore', noteIdArgs, [rawNoteId])
    return restoreTrashedNote(noteId)
  })

  ipcMain.handle('notes:trash-list', () => listTrashedNotes())

  ipcMain.handle('notes:trash-purge', (_event, rawNoteId: unknown) => {
    const [noteId] = parseIpc('notes:trash-purge', noteIdArgs, [rawNoteId])
    purgeTrashedNote(noteId)
  })

  ipcMain.handle('notes:trash-empty', () => emptyNoteTrash())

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
          (partial) => {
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
        const cards = result.notes.filter((note) => note.kind === 'point').length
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
          const result = await generateChapterToDb(
            meta.id,
            settings,
            controller.signal,
            (partial) => {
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
    if (activeCompare) notifyPreviousTaskCancelled(event.sender)
    activeCompare?.abort()
    const controller = new AbortController()
    activeCompare = controller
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
      if (activeCompare === controller) activeCompare = null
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

  ipcMain.handle('backup:create', () => createBackup(dataDir, 'manual'))

  ipcMain.handle('backup:list', () => listBackups(dataDir))

  ipcMain.handle('backup:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('backup:delete', backupIdArgs, [rawId])
    deleteBackup(dataDir, id)
  })

  ipcMain.handle('backup:export', async (_event, rawId: unknown): Promise<SaveFileResult> => {
    const [id] = parseIpc('backup:export', backupIdArgs, [rawId])
    const info = listBackups(dataDir).find((item) => item.id === id)
    if (!info) throw new Error('找不到这个备份。')
    const win = getWindow()
    const options = {
      title: '导出备份',
      defaultPath: `ThinRead-backup-${info.createdAt.slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const destination = result.filePath.toLowerCase().endsWith('.zip') ? result.filePath : `${result.filePath}.zip`
    exportBackup(dataDir, id, destination)
    return { saved: true, path: destination }
  })

  ipcMain.handle('backup:export-library', async (): Promise<SaveFileResult> => {
    // 先弹保存对话框、拿到目标路径再创建备份：`createBackup` 是同步 IO（复制数据库、
    // 扫描书文件、zipSync），放在对话框之前既会卡住窗口等一个可能被取消的操作，
    // 又会在用户取消后永久留下一次 `manual` 备份（手动备份不会被自动回收）。
    const win = getWindow()
    const options = {
      title: '导出整库',
      defaultPath: `ThinRead-library-${new Date().toISOString().slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const destination = result.filePath.toLowerCase().endsWith('.zip') ? result.filePath : `${result.filePath}.zip`
    const info = createBackup(dataDir, 'manual', '整库导出')
    try {
      exportBackup(dataDir, info.id, destination)
    } catch (error) {
      // 导出失败就不要把这次临时快照留在备份列表里。
      await deleteBackup(dataDir, info.id)
      throw error
    }
    return { saved: true, path: destination }
  })

  ipcMain.handle('backup:import-library', async (): Promise<SaveFileResult> => {
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '导入整库',
      properties: ['openFile'],
      filters: [{ name: '页边整库包', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return { saved: false, path: null }
    cancelAllAiJobs()
    const info = importBackupArchive(dataDir, result.filePaths[0]!)
    restoreBackup(dataDir, info.id, { safetyBackup: true })
    const window = getWindow()
    reloadWindowSoon(window)
    return { saved: true, path: result.filePaths[0]! }
  })

  ipcMain.handle('backup:open-dir', async () => {
    const dir = backupsDir(dataDir)
    await fs.mkdir(dir, { recursive: true })
    await shell.openPath(dir)
  })

  ipcMain.handle('app:export-diagnostics', async (): Promise<SaveFileResult> => {
    const win = getWindow()
    const options = {
      title: '导出诊断包',
      defaultPath: `ThinRead-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const destination = result.filePath.toLowerCase().endsWith('.zip') ? result.filePath : `${result.filePath}.zip`
    const archive = buildDiagnosticsArchive(dataDir)
    await fs.writeFile(destination, Buffer.from(archive))
    return { saved: true, path: destination }
  })

  ipcMain.handle('app:log-renderer-error', (_event, rawReport: unknown) => {
    const [report] = parseIpc('app:log-renderer-error', rendererErrorReportArgs, [rawReport])
    const scope = report.scope.trim().slice(0, 60) || 'app'
    logErrorEvent(`renderer:${scope}`, report.message, {
      ...(report.stack ? { stack: report.stack.slice(0, 6000) } : {}),
      ...(report.componentStack ? { componentStack: report.componentStack.slice(0, 4000) } : {}),
      ...(report.url ? { url: report.url.slice(0, 300) } : {}),
    })
  })

  ipcMain.handle('backup:restore', async (_event, rawId: unknown) => {
    const [id] = parseIpc('backup:restore', backupIdArgs, [rawId])
    cancelAllAiJobs()
    // 先手动备份一次就够了：`restoreBackup` 的 `safetyBackup` 会在内部再创建一份完全相同的
    // 快照（复制数据库 + 扫描书文件 + zipSync 都是主进程同步 IO）。两份快照之间还夹着恢复动作，
    // 用户也分不清哪个才是「恢复前」的状态。这里显式备份能带上更清楚的 label，因此不再传 safetyBackup。
    await autoBackup('恢复备份前')
    restoreBackup(dataDir, id)
    const window = getWindow()
    reloadWindowSoon(window)
  })

  ipcMain.handle('settings:get', () => getSettingsView())

  ipcMain.handle('settings:save', (_event, rawPatch: unknown) => {
    const [patch] = parseIpc('settings:save', settingsPatchArgs, [rawPatch])
    return saveSettings(patch)
  })

  ipcMain.handle('app:set-lock', (_event, rawPasscode: unknown) => {
    const [passcode] = parseIpc('app:set-lock', appLockArgs, [rawPasscode])
    return setAppLockPasscode(passcode ?? null)
  })

  ipcMain.handle('app:verify-lock', (_event, rawPasscode: unknown) => {
    const [passcode] = parseIpc('app:verify-lock', verifyLockArgs, [rawPasscode])
    return verifyAppLockPasscode(passcode)
  })

  ipcMain.handle('settings:test', async (): Promise<TestResult> => {
    const settings = getActiveSettings()
    if (settings.provider === 'demo') {
      return { ok: true, message: '演示模式工作正常。配置真实模型后可校验引用与生成质量。' }
    }
    try {
      const model = createLanguageModel(settings)
      const result = await tracedGenerateText(
        {
          step: 'settings-test',
          provider: settings.provider,
          model: settings.model,
          promptVersion: 'settings-test-v1',
        },
        {
          model,
          prompt: '只回复四个字：连接成功',
          maxOutputTokens: 20,
          abortSignal: AbortSignal.timeout(25_000),
        },
      )
      return { ok: true, message: `连接成功：${result.text.trim().slice(0, 40) || '模型已响应'}` }
    } catch (error) {
      return { ok: false, message: describeTestFailure(error) }
    }
  })

  ipcMain.handle('ai:list-models', async (_event, rawInput: unknown) => {
    const [input] = parseIpc('ai:list-models', aiModelListArgs, [rawInput])
    const provider = input?.provider ?? getActiveSettings().provider
    const apiKey = input?.apiKey?.trim() || getProviderApiKey(provider)
    return listProviderModels({
      provider,
      baseUrl: input?.baseUrl,
      apiKey: apiKey ?? undefined,
    })
  })

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir,
    // 只判断 provider，避免启动时为了读 demo 标志去解密全部 Key。
    demo: isDemoMode(),
    lockEnabled: getAppLockEnabled(),
    settingsCorruptBackupPath: getSettingsRecovery().corruptBackupPath,
  }))

  ipcMain.handle('app:check-update', async () => {
    const current = app.getVersion()
    const fallback = 'https://github.com/qweijiaq/ThinRead/releases'
    try {
      const response = await fetch('https://api.github.com/repos/qweijiaq/ThinRead/releases/latest', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ThinRead' },
        signal: AbortSignal.timeout(12_000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const release = (await response.json()) as { tag_name?: unknown; html_url?: unknown }
      const raw = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/i, '') : ''
      const numbers = (value: string): number[] => value.split(/[^\d]+/).filter(Boolean).slice(0, 3).map(Number)
      const left = numbers(raw)
      const right = numbers(current)
      let hasUpdate = false
      for (let index = 0; index < 3; index += 1) {
        const a = left[index] ?? 0
        const b = right[index] ?? 0
        if (a !== b) {
          hasUpdate = a > b
          break
        }
      }
      return {
        current,
        latest: raw || null,
        hasUpdate: Boolean(raw) && hasUpdate,
        url: typeof release.html_url === 'string' ? release.html_url : fallback,
      }
    } catch (error) {
      return {
        current,
        latest: null,
        hasUpdate: false,
        url: fallback,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  })

  ipcMain.handle('app:open-release', async (_event, rawUrl: unknown) => {
    const [target] = parseIpc('app:open-release', openReleaseArgs, [rawUrl])
    if (!/^https:\/\/github\.com\/qweijiaq\/ThinRead(\/|$)/i.test(target)) {
      throw new Error('更新地址无效。')
    }
    await shell.openExternal(target)
  })

  ipcMain.handle('app:open-data', async () => {
    await shell.openPath(dataDir)
  })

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
      const send = (channel: string, payload: unknown): void => {
        if (!sender.isDestroyed()) sender.send(channel, payload)
      }
      const jobId = `ai-compose:${bookId}`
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
          voice: options?.voice === 'sharp' ? 'sharp' : options?.voice === 'personal' ? 'personal' : 'calm',
        },
        updatedAt: new Date().toISOString(),
      })
      // 模型一次请求可能跑一两分钟；心跳让界面知道任务还在推进，而不是卡死。
      let lastProgress: BookComposeProgress | null = null
      const startedAt = Date.now()
      const heartbeat = setInterval(() => {
        if (activeComposes.get(bookId) !== controller || !lastProgress) return
        const seconds = Math.round((Date.now() - startedAt) / 1000)
        const progress: BookComposeProgress = {
          ...lastProgress,
          message: `${lastProgress.message} · 已用 ${seconds} 秒`,
        }
        send('book:compose:progress', progress)
        publish({ detail: progress.message, composeProgress: progress })
      }, 15_000)
      try {
        const result = await traceAsync(
          {
            step: 'book-compose',
            scope: bookId,
            model: settings.model,
            promptVersion: settings.generationMode === 'deep' ? 'compose-v6-deep' : 'compose-v6',
          },
          () =>
            composeBook({
              bookTitle: book.title,
              author: book.author,
              sources,
              options: {
                length: options?.length === 'full' ? 'full' : 'tight',
                voice: options?.voice === 'sharp' ? 'sharp' : options?.voice === 'personal' ? 'personal' : 'calm',
              },
              genre: book.genre,
              mode: settings.generationMode,
              config: settings,
              demo: settings.provider === 'demo',
              signal: controller.signal,
              cacheDir: path.join(app.getPath('userData'), 'notes-cache'),
              onProgress: (progress) => {
                lastProgress = progress
                send('book:compose:progress', progress)
                publish({
                  detail: progress.message,
                  done: progress.done,
                  total: progress.total,
                  composeProgress: progress,
                })
              },
            }),
        )
        saveLabArtifact({
          tool: 'book-compose',
          scope: `book:${bookId}`,
          title: result.title,
          content: JSON.stringify(result),
        })
        publish({
          status: 'done',
          // 降级原因带进任务详情：切走再回来、或在任务中心里看这次合并时，
          // 用户能看到「有成稿，但某几组章节是原样回退的」，而不是一个干巴巴的「完成」。
          detail: result.degraded
            ? `完成 · ${result.outputChars.toLocaleString()} 字（${result.degradedReason ?? '部分内容已回退'}）`
            : `完成 · ${result.outputChars.toLocaleString()} 字`,
          done: 1,
          total: 1,
          composeProgress: undefined,
        })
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
          composeProgress: undefined,
        })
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
          promptVersion: settings.generationMode === 'deep' ? 'compose-v5-deep' : 'compose-v5',
        },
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
                    : 'calm',
            },
            genre: book.genre,
            mode: settings.generationMode,
            config: settings,
            demo: false,
            signal: controller.signal,
            cacheDir: path.join(app.getPath('userData'), 'notes-cache'),
            onProgress: () => undefined,
          }),
      )
      // 对比稿写独立 scope：`getLabArtifact('book-compose', 'book:<id>')` 取的是「该作用域最新一条」，
      // 与成稿同 scope 时，一次模型对比会把界面上的当前稿换成另一个模型的产物。
      const artifact = saveLabArtifact({
        tool: 'book-compose',
        scope: composeCompareScope(book.id),
        title: `${result.title} · 对比 ${model}`,
        content: JSON.stringify(result),
        meta: JSON.stringify({ bookId: book.id, model, compare: true }),
      })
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
            signal: controller.signal,
          }),
      )
    } finally {
      if (activeSection === controller) activeSection = null
    }
  })

  ipcMain.handle('compose:rewrite-section-cancel', () => {
    activeSection?.abort()
    activeSection = null
  })

  ipcMain.handle('app:notify', (_event, rawTitle: unknown, rawBody: unknown) => {
    const [title, body] = parseIpc('app:notify', notifyArgs, [rawTitle, rawBody])
    if (!Notification.isSupported()) return
    new Notification({ title: title.slice(0, 80), body: body.slice(0, 240) }).show()
  })

  ipcMain.handle('app:copy-text', (_event, rawText: unknown) => {
    const [text] = parseIpc('app:copy-text', copyTextArgs, [rawText])
    clipboard.writeText(text)
  })

  ipcMain.handle(
    'app:save-text-file',
    async (_event, rawName: unknown, rawContent: unknown, rawExtension: unknown): Promise<SaveFileResult> => {
      const [defaultName, content, extension] = parseIpc('app:save-text-file', saveTextFileArgs, [
        rawName,
        rawContent,
        rawExtension,
      ])
      const win = getWindow()
      const filter =
        extension === 'bib'
          ? { name: 'BibTeX', extensions: ['bib'] }
          : extension === 'ris'
            ? { name: 'RIS', extensions: ['ris'] }
            : { name: '文本', extensions: ['txt'] }
      const suggested = path.basename(
        typeof defaultName === 'string' && defaultName.trim() ? defaultName : `citation.${extension}`,
      )
      const withExtension = suggested.toLowerCase().endsWith(`.${extension}`)
        ? suggested
        : `${suggested}.${extension}`
      const options = {
        title: '导出引用',
        defaultPath: withExtension,
        filters: [filter],
      }
      const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return { saved: false, path: null }
      const filePath = result.filePath.toLowerCase().endsWith(`.${extension}`)
        ? result.filePath
        : `${result.filePath}.${extension}`
      await fs.writeFile(filePath, content, 'utf8')
      return { saved: true, path: filePath }
    },
  )

  ipcMain.handle('app:save-markdown', async (_event, rawName: unknown, rawContent: unknown): Promise<SaveFileResult> => {
    const [defaultName, content] = parseIpc('app:save-markdown', saveTextArgs, [rawName, rawContent])
    const win = getWindow()
    const suggested = path.basename(typeof defaultName === 'string' && defaultName.trim() ? defaultName : 'reading-note.md')
    const options = {
      title: '导出读薄稿',
      defaultPath: suggested.endsWith('.md') ? suggested : `${suggested}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.md' ? result.filePath : `${result.filePath}.md`
    await fs.writeFile(filePath, content, 'utf8')
    return { saved: true, path: filePath }
  })

  ipcMain.handle('app:save-image', async (_event, rawDataUrl: unknown, rawDefaultName: unknown): Promise<SaveFileResult> => {
    const [dataUrl, defaultName] = parseIpc('app:save-image', saveImageArgs, [rawDataUrl, rawDefaultName])
    if (!dataUrl.startsWith('data:image/png;base64,')) {
      throw new Error('图片数据无效。')
    }
    const win = getWindow()
    const suggested = path.basename(defaultName?.trim() ? defaultName : 'reading-card.png')
    const options = {
      title: '保存分享卡',
      defaultPath: suggested.endsWith('.png') ? suggested : `${suggested}.png`,
      filters: [{ name: 'PNG', extensions: ['png'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.png' ? result.filePath : `${result.filePath}.png`
    await fs.writeFile(filePath, Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64'))
    return { saved: true, path: filePath }
  })
  ipcMain.handle('app:stage-audio-chunk', async (_event, token: unknown, ext: unknown, chunk: unknown): Promise<void> => {
    const [safeToken, safeExt, bytes] = parseIpc('app:stage-audio-chunk', stageAudioChunkArgs, [token, ext, chunk])
    const dir = audioStageDir()
    await fs.mkdir(dir, { recursive: true })
    const file = audioStagePath(safeToken, safeExt)
    // 总量熔断：失控的渲染层不能靠无限分片把临时盘写满。
    try {
      const stat = await fs.stat(file)
      if (stat.size + bytes.byteLength > MAX_STAGED_AUDIO_BYTES) throw new Error('音频数据无效。')
    } catch (error) {
      if (error instanceof Error && error.message === '音频数据无效。') throw error
      // ENOENT = 首片，正常继续。
    }
    await fs.appendFile(file, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  })
  ipcMain.handle('app:save-audio', async (_event, rawPayload: unknown, rawDefaultName: unknown): Promise<SaveFileResult> => {
    const [payload, defaultName] = parseIpc('app:save-audio', saveAudioArgs, [rawPayload, rawDefaultName])
    if (!payload.trim()) throw new Error('音频数据无效。')
    // 新链路是 `staged:<token>:<ext>` 引用：字节已分片暂存，这里只选路径并拷贝；
    // 旧式整段 base64 字符串仍然兼容（非分段的调用方），行为与报错文案保持不变。
    const staged = parseStagedAudioRef(payload)
    let legacyBuffer: Buffer | null = null
    if (staged) {
      let size = 0
      try {
        size = (await fs.stat(audioStagePath(staged.token, staged.ext))).size
      } catch {
        throw new Error('音频数据无效。')
      }
      if (size === 0) throw new Error('音频数据为空。')
    } else {
      legacyBuffer = Buffer.from(payload, 'base64')
      if (legacyBuffer.length === 0) throw new Error('音频数据为空。')
    }
    const win = getWindow()
    const suggested = path.basename(defaultName.trim() ? defaultName : 'reading-audio.wav')
    const wantsMp3 = suggested.toLowerCase().endsWith('.mp3')
    const extension = wantsMp3 ? 'mp3' : 'wav'
    const options = {
      title: '保存整章音频',
      defaultPath: suggested.toLowerCase().endsWith(`.${extension}`) ? suggested : `${suggested}.${extension}`,
      filters: wantsMp3 ? [{ name: 'MP3', extensions: ['mp3'] }] : [{ name: 'WAV', extensions: ['wav'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath =
      path.extname(result.filePath).toLowerCase() === `.${extension}` ? result.filePath : `${result.filePath}.${extension}`
    if (staged) {
      await fs.copyFile(audioStagePath(staged.token, staged.ext), filePath)
    } else {
      await fs.writeFile(filePath, legacyBuffer!)
    }
    return { saved: true, path: filePath }
  })

  ipcMain.handle(
    'app:save-images',
    async (_event, rawImages: unknown, rawDefaultDirName: unknown): Promise<SaveImagesResult> => {
      const [images, defaultDirName] = parseIpc('app:save-images', saveImagesArgs, [
        rawImages,
        rawDefaultDirName,
      ])
      const validated = images.map((item, index) => {
        const dataUrl = item.dataUrl
        if (!dataUrl.startsWith('data:image/png;base64,')) {
          throw new Error('图片数据无效。')
        }
        const raw = item.name?.trim() ? path.basename(item.name.trim()) : `page-${index + 1}.png`
        const safe = raw.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
        return {
          dataUrl,
          name: safe.toLowerCase().endsWith('.png') ? safe : `${safe || `page-${index + 1}`}.png`,
        }
      })
      const win = getWindow()
      const options: OpenDialogOptions = {
        title: '选择小红书图文的保存文件夹',
        properties: ['openDirectory', 'createDirectory'],
      }
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) return { saved: false, path: null, count: 0 }
      const folder = defaultDirName ?? ''
        .replace(/[\\/:*?"<>|#%{}]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40)
      // `.` 不在上面的黑名单里：目录名是 `..` 时 join 会跑到用户所选目录的父级。
      const safeFolder = /^\.+$/.test(folder) ? '' : folder
      const root = path.resolve(result.filePaths[0]!)
      const dir = path.resolve(root, safeFolder || '页边-小红书')
      if (!dir.startsWith(`${root}${path.sep}`)) throw new Error('保存目录名无效。')
      await fs.mkdir(dir, { recursive: true })
      for (const item of validated) {
        await fs.writeFile(path.join(dir, item.name), Buffer.from(item.dataUrl.slice('data:image/png;base64,'.length), 'base64'))
      }
      return { saved: true, path: dir, count: validated.length }
    },
  )

  ipcMain.handle('app:copy-image', async (_event, rawDataUrl: unknown) => {
    const [dataUrl] = parseIpc('app:copy-image', copyImageArgs, [rawDataUrl])
    let image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) {
      // nativeImage 对 SVG/部分 WebP 支持不稳定，用 canvas 先栅格化再写入剪贴板。
      try {
        const match = /^data:image\/[a-z0-9.+-]+;base64,([\s\S]+)$/i.exec(dataUrl)
        if (!match) throw new Error('unsupported image data')
        const { createCanvas, loadImage } = await import('@napi-rs/canvas')
        const source = await loadImage(Buffer.from(match[1]!, 'base64'))
        const canvas = createCanvas(source.width, source.height)
        const context = canvas.getContext('2d')
        context.drawImage(source, 0, 0)
        image = nativeImage.createFromBuffer(canvas.toBuffer('image/png'))
      } catch {
        image = nativeImage.createEmpty()
      }
    }
    if (image.isEmpty()) throw new Error('图片格式不支持复制。')
    const png = image.toPNG()
    await clipboard.write([
      new ClipboardItem({
        'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }),
      }),
    ])
  })

  ipcMain.handle('app:save-binary', async (_event, rawDefaultName: unknown, rawBase64: unknown): Promise<SaveFileResult> => {
    const [defaultName, base64] = parseIpc('app:save-binary', saveBinaryArgs, [rawDefaultName, rawBase64])
    if (!base64.trim()) throw new Error('导出内容无效。')
    const buffer = Buffer.from(base64, 'base64')
    if (buffer.length === 0) throw new Error('导出内容为空。')
    const win = getWindow()
    const suggested = path.basename(defaultName.trim() ? defaultName : 'reading-notes.zip')
    const options = {
      title: '导出发布包',
      defaultPath: suggested.toLowerCase().endsWith('.zip') ? suggested : `${suggested}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.zip' ? result.filePath : `${result.filePath}.zip`
    await fs.writeFile(filePath, buffer)
    return { saved: true, path: filePath }
  })

  ipcMain.handle('app:save-html', async (_event, rawName: unknown, rawContent: unknown): Promise<SaveFileResult> => {
    const [defaultName, content] = parseIpc('app:save-html', saveTextArgs, [rawName, rawContent])
    const win = getWindow()
    const suggested = path.basename(typeof defaultName === 'string' && defaultName.trim() ? defaultName : 'reading-note.html')
    const options = {
      title: '导出博客分享页',
      defaultPath: suggested.toLowerCase().endsWith('.html') ? suggested : `${suggested}.html`,
      filters: [{ name: 'HTML', extensions: ['html'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.html' ? result.filePath : `${result.filePath}.html`
    await fs.writeFile(filePath, content, 'utf8')
    return { saved: true, path: filePath }
  })

  ipcMain.handle('app:save-pdf', async (_event, rawName: unknown, rawHtml: unknown): Promise<SaveFileResult> => {
    const [defaultName, html] = parseIpc('app:save-pdf', saveTextArgs, [rawName, rawHtml])
    if (!html.trim()) throw new Error('导出内容无效。')
    const win = getWindow()
    const suggested = path.basename(typeof defaultName === 'string' && defaultName.trim() ? defaultName : 'reading-note.pdf')
    const options = {
      title: '导出排版 PDF',
      defaultPath: suggested.toLowerCase().endsWith('.pdf') ? suggested : `${suggested}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.pdf' ? result.filePath : `${result.filePath}.pdf`
    await fs.writeFile(filePath, await renderHtmlToPdf(html))
    return { saved: true, path: filePath }
  })


  registerExtrasIpc({ getWindow, dataDir, cancelAllAiJobs })
}
