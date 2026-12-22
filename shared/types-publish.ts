import type { DeepLinkTarget } from './deep-link.js'
import type { AiModelListInput, AiModelListResult, ChapterContentSaveResult, CodeAssistResult, CompressedIllustration, DoclingProgressEvent, DoclingStatus, HighlightImportOptions, HighlightImportResult, IllustrationCandidate, ImageUnderstandingResult, ImportBookOptions, LocalModelDetection, MergeSnapshotResult, NotesExportResult, OcrDoneEvent, OcrErrorEvent, OcrImportOptions, OcrImportStarted, OcrJob, OcrProgress, OpdsAuth, OpdsEntry, OpdsPage, PdfAnnotation, PdfAnnotationColor, ReadingPositionInput, ReadingPositionRecord, ReadingStatsData, SaveFileResult, SaveImagesResult, SyncMergePolicy, SyncSnapshot, SyncStatus, TestResult, TextImportInput, UiPreferences, WebDavConfigInput, WebDavConfigView, WebDavInspection } from './types-sync.js'
import type { AppNotice, BackgroundTaskRecord, AiUsageSummary, BookGenre, BookShelfStatus, BookSummary, ChapterContent, ChapterFlag, ChapterMeta, ChatAnswer, ChatMode, ChatTurn, ClassifyResult, CompareComposeInput, CompareComposeResult, CompareNotesInput, CompareNotesResult, ComposeSectionRewriteInput, ComposeSectionRewriteResult, ContentApplyAction, ContentApplyResult, ContentFilter, ContentItem, ContentKind, ContentStatus, FeynmanResult, FormatChapterOptions, FormatResult, KnowledgeMapData, LabAnswerCheck, LabArtifact, LabChatAnswer, LabDuplicatePair, LabMergeGroup, LabQuiz, LabReport, LabRequest, LibraryFilter, LibraryNote, LibraryNoteAudit, Note, NoteDraft, NotePatch, NoteQualitySummary, NoteReport, PageResult, PodcastBookDoneEvent, PodcastBookProgressEvent, ReaderMark, ReaderMarkStyle, ReaderStyle, ReadingPlanInput, ReadingPlanRecord, RelatedNote, RelationGraph, RendererErrorReport, SessionSummary, SessionSummaryInput, SettingsPatch, SettingsView, TagCount, TokenUsage, TrashedBook, TrashedChapter, TrashedNote, WeeklyReviewRecord } from './types.js'
export const PUBLISH_PLATFORMS = [
  'wechat',
  'zhihu',
  'xiaohongshu',
  'jike',
  'douban',
  'bilibili',
  'blog',
  'newsletter',
  'xiaoyuzhou',
  'apple-podcast',
  'ximalaya',
  'other',
] as const

export type PublishPlatform = (typeof PUBLISH_PLATFORMS)[number]

/**
 * 平台显示名。存的是**中文原文**（i18n key），渲染处再 `t()`：
 * 模块顶层调 `t()` 会把 import 那一刻的语言固化（`check:i18n-scope` 会拦）。
 */
export const PUBLISH_PLATFORM_LABELS: Record<PublishPlatform, string> = {
  wechat: '公众号',
  zhihu: '知乎',
  xiaohongshu: '小红书',
  jike: '即刻',
  douban: '豆瓣',
  bilibili: 'B站',
  blog: '博客',
  newsletter: 'Newsletter',
  xiaoyuzhou: '小宇宙',
  'apple-podcast': '苹果播客',
  ximalaya: '喜马拉雅',
  other: '其他',
}

/** 列表徽标用的单字缩写；「其他」在徽标位置显示自填名，取不到时回退这里。 */
export const PUBLISH_PLATFORM_SHORTS: Record<PublishPlatform, string> = {
  wechat: '微',
  zhihu: '知',
  xiaohongshu: '红',
  jike: '刻',
  douban: '瓣',
  bilibili: 'B',
  blog: '博',
  newsletter: 'N',
  xiaoyuzhou: '宇',
  'apple-podcast': '播',
  ximalaya: '喜',
  other: '他',
}

/** 播客系平台：音频导出后的记录区默认预选这些，用户不必在一堆图文平台里找。 */
export const PODCAST_PUBLISH_PLATFORMS: readonly PublishPlatform[] = [
  'xiaoyuzhou',
  'apple-podcast',
  'ximalaya',
]

/** 一条发表台账：一份内容在某个平台的一次发布。删除即硬删，不进回收站。 */
export interface Publication {
  id: string
  contentId: string
  platform: PublishPlatform
  /** `platform === 'other'` 时的自填平台名，其余为 null。 */
  platformCustom: string | null
  url: string | null
  /** 发表日期，`YYYY-MM-DD`（本地日历日，不带时分秒）。 */
  publishedAt: string
  note: string | null
  createdAt: string
  updatedAt: string
}

export interface PublicationDraft {
  contentId: string
  platform: PublishPlatform
  platformCustom?: string | null
  url?: string | null
  publishedAt: string
  note?: string | null
}

export interface PublicationPatch {
  platform?: PublishPlatform
  platformCustom?: string | null
  url?: string | null
  publishedAt?: string
  note?: string | null
}

/** 内容的连载设定（`lab_artifact_versions` 上的 series_no / series_date）。 */
export interface ContentSeries {
  contentId: string
  seriesNo: number | null
  seriesDate: string | null
}

export interface ReadingBookmark {
  id: string
  bookId: string
  chapterId: string
  chapterTitle: string
  scrollRatio: number
  scrollTop: number
  page: number | null
  label: string
  quote: string | null
  createdAt: string
}

export interface ReadingBookmarkDraft {
  bookId: string
  chapterId: string
  scrollRatio: number
  scrollTop: number
  page?: number | null
  label: string
  quote?: string | null
}

export interface XhsCoverageMissing {
  id: string
  chapterId: string | null
  chapterTitle: string | null
  point: string
  evidence: string
}

export interface XhsCoverageAudit {
  missing: XhsCoverageMissing[]
  checkedChapters: number
  note: string
}

export interface XhsCoverageRequest {
  bookId: string
  chapterId?: string | null
  cards: Array<{ title: string; content: string; chapterTitle: string | null }>
}

/**
 * XHS 覆盖检查的限额单一来源：主进程（electron/ai/xhs-coverage.ts）按它截断，
 * 渲染层（XhsCarouselDialog）只照它估 token 与费用，两侧必须引用同一处。
 */
export const XHS_AUDIT_LIMITS = {
  maxChapterChars: 10_000,
  maxTotalChars: 36_000,
  maxCardsChars: 12_000,
  maxMissingItems: 20,
  maxPointChars: 120,
  maxEvidenceChars: 160,
} as const

export type BackupKind = 'auto' | 'manual'

export interface BackupInfo {
  id: string
  kind: BackupKind
  label: string
  createdAt: string
  bytes: number
}

export type SearchResultType = 'book' | 'chapter' | 'note' | 'content'

export interface SearchResult {
  type: SearchResultType
  id: string
  bookId: string
  bookTitle: string
  chapterId: string | null
  chapterTitle: string | null
  title: string
  snippet: string
  updatedAt: string | null
  /** 语义检索追加的笔记结果。 */
  source?: 'keyword' | 'semantic'
  score?: number
}

export interface TtsVoice {
  id: string
  label: string
  language: string
  gender?: 'female' | 'male' | 'unknown'
}

export interface TtsStatus {
  qwen: {
    configured: boolean
    baseUrl: string
    model: string
    voiceA: string
    voiceB: string
    voiceEn: string
    pricePerK: number
    voices: TtsVoice[]
  }
  system: {
    available: boolean
    voices: TtsVoice[]
  }
}

export interface TtsSynthesisRequest {
  text: string
  voice: string
}

export interface TtsAudio {
  mime: string
  base64: string
}

export interface GenerationProgress {
  phase: 'condense' | 'cards' | 'expand'
  done: number
  total: number
  cards: number
}

export interface GeneratePartial {
  summary?: string
  claims?: Array<{ claim?: string; quote?: string }>
  questions?: string[]
  concepts?: string[]
  progress?: GenerationProgress
}

export interface GenerationPartialEvent {
  chapterId: string
  partial: GeneratePartial
}

export interface GenerationDoneEvent {
  chapterId: string
  notes: Note[]
  report: NoteReport | null
}

export interface GenerationErrorEvent {
  chapterId: string
  message: string
}

export type AiJobKind = 'notes' | 'format' | 'compose' | 'translate'
export type AiJobStatus = 'running' | 'done' | 'error' | 'cancelled'

/** 单章 AI 任务快照：切章或切视图后用它重新接上进行中的任务。 */
export interface AiJobSnapshot {
  id: string
  kind: AiJobKind
  chapterId: string
  bookId: string
  title: string
  status: AiJobStatus
  detail: string
  done: number
  total: number
  error?: string
  partial?: GeneratePartial
  composeProgress?: BookComposeProgress
  /** 成稿任务的生成选项，应用重启后继续时复用。 */
  composeOptions?: BookComposeOptions
  /** 单章排版选项，应用重启后继续时复用。 */
  formatOptions?: FormatChapterOptions
  updatedAt: string
}

export interface ChapterAiJobs {
  notes: AiJobSnapshot | null
  format: AiJobSnapshot | null
  translate: AiJobSnapshot | null
}

export interface BookAiJobs {
  compose: AiJobSnapshot | null
}

export interface AiJobCancelTarget {
  chapterId?: string
  bookId?: string
}

export interface BookTranslationInfo {
  /** 整本书是否以外文为主；只有 true 时界面才显示翻译入口。 */
  foreign: boolean
  language: string
  ratio: number
  total: number
  translated: number
}

export interface BookTranslationOptions {
  /** 忽略已有译文，全部重新翻译。 */
  force?: boolean
  /** 只处理还没有译文的章节。 */
  onlyMissing?: boolean
  /** 只处理这些章节；用于任务中心重试失败章节。 */
  chapterIds?: string[]
}

export interface BookTranslationProgress {
  bookId: string
  title: string
  done: number
  total: number
  translated: number
  message?: string
}

export interface BookTranslationDoneEvent {
  bookId: string
  translated: number
  skipped: number
  failed: Array<{ chapterId: string; title: string; message: string }>
  cancelled: boolean
  error?: string
}

export interface ChapterTranslationProgress {
  chapterId: string
  done: number
  total: number
  message?: string
}

export interface ChapterTranslatedEvent {
  chapterId: string
  text: string
  html: string
  translatedAt: string
}

export interface ChapterTranslationErrorEvent {
  chapterId: string
  message: string
}

export interface BookFormatOptions extends FormatChapterOptions {
  /** 只处理还没有 AI 排版结果的章节；默认 false。 */
  onlyMissing?: boolean
  /** 只重试这些章节；不传表示全部可见章节。 */
  chapterIds?: string[]
}

export interface BookFormatProgress {
  bookId: string
  chapterId: string
  title: string
  index: number
  total: number
  status: 'start' | 'done' | 'error' | 'skipped'
  done: number
  message?: string
}

export interface BookFormatDoneEvent {
  bookId: string
  formatted: number
  skipped: number
  failed: Array<{ chapterId: string; title: string; message: string }>
  cancelled: boolean
}

export interface BookGenerationOptions {
  /** 只补还没有读薄稿的章节；默认 true。 */
  onlyMissing?: boolean
  /** 只重试这些章节；不传表示全部可见章节。 */
  chapterIds?: string[]
}

export interface BookGenerationChapter {
  chapterId: string
  title: string
  index: number
  total: number
  status: 'start' | 'done' | 'error' | 'skipped'
  message?: string
  notes?: number
}

export interface BookGenerationProgress extends BookGenerationChapter {
  bookId: string
  done: number
}

export interface BookGenerationDoneEvent {
  bookId: string
  generated: number
  skipped: number
  existing: number
  failed: Array<{ chapterId: string; title: string; message: string }>
  cancelled: boolean
}

export type BookComposeLength = 'tight' | 'full'
export type BookComposeVoice = 'calm' | 'personal' | 'sharp'

export interface BookComposeOptions {
  length: BookComposeLength
  voice: BookComposeVoice
}

export interface BookComposeProgress {
  stage: 'collect' | 'rewrite' | 'polish' | 'assemble'
  done: number
  total: number
  message: string
}

export interface BookComposeResult {
  title: string
  markdown: string
  sourceChapters: number
  sourceChars: number
  outputChars: number
  durationMs: number
  usage?: TokenUsage
  promptVersion?: string
  model: string
  createdAt: string
  options: BookComposeOptions
}

export interface AppInfo {
  version: string
  dataDir: string
  demo: boolean
  lockEnabled: boolean
  /** 上次启动发现 settings.json 损坏时的备份路径；正常为 null。 */
  settingsCorruptBackupPath: string | null
}

export interface UpdateCheckResult {
  current: string
  latest: string | null
  hasUpdate: boolean
  url: string
  error?: string
}

export interface ShareCopyInput {
  title: string
  body: string
  kind?: string
}

export interface ShareCopyResult {
  title: string
  points: string[]
  note?: string
}

export interface GenerateNotesOptions {
  /** 忽略缓存，强制重新调用模型。 */
  fresh?: boolean
}

export interface ReadingApi {
  listBooks(): Promise<BookSummary[]>
  importBook(options?: ImportBookOptions): Promise<BookSummary | null>
  /**
   * 拖进窗口的电子书：`file` 是 DataTransfer 里的 `File`，路径由 preload 用
   * `webUtils.getPathForFile` 解析（Electron 32+ 已移除 `File.path`），渲染层拿不到路径。
   */
  importDroppedBook(file: File, options?: ImportBookOptions): Promise<BookSummary | null>
  listOpds(url: string, auth?: OpdsAuth): Promise<OpdsPage>
  importOpdsBook(entry: OpdsEntry, auth?: OpdsAuth): Promise<BookSummary>
  cancelBookImport(): Promise<void>
  getDoclingStatus(): Promise<DoclingStatus>
  understandChapterImage(chapterId: string, imageSrc: string): Promise<ImageUnderstandingResult>
  codeAssist(chapterId: string, code: string, mode: 'review' | 'explain' | 'fix', language?: string): Promise<CodeAssistResult>
  applyCodeFix(chapterId: string, code: string, fixed: string): Promise<{ changed: boolean; html?: string; chars?: number }>
  saveChapterContent(chapterId: string, html: string): Promise<ChapterContentSaveResult>
  undoChapterContent(chapterId: string): Promise<ChapterContentSaveResult>
  onDoclingProgress(cb: (event: DoclingProgressEvent) => void): () => void
  importText(input: TextImportInput): Promise<BookSummary>
  importUrl(url: string, options?: ImportBookOptions): Promise<BookSummary>
  importScannedPdf(options?: OcrImportOptions): Promise<OcrImportStarted | null>
  listAiModels(input?: AiModelListInput): Promise<AiModelListResult>
  cancelOcrImport(): Promise<void>
  listOcrJobs(): Promise<OcrJob[]>
  resumeOcrJob(id: string): Promise<OcrImportStarted | null>
  syncReadwise(): Promise<HighlightImportResult>
  testReadwise(token?: string): Promise<TestResult>
  importHighlights(options?: HighlightImportOptions): Promise<HighlightImportResult | null>
  importWechatHighlights(options?: HighlightImportOptions): Promise<HighlightImportResult | null>
  openBook(bookId: string): Promise<{ book: BookSummary; chapters: ChapterMeta[]; style: ReaderStyle }>
  getReadingPlan(bookId: string): Promise<ReadingPlanRecord | null>
  listReadingPlans(): Promise<ReadingPlanRecord[]>
  saveReadingPlan(input: ReadingPlanInput): Promise<ReadingPlanRecord>
  deleteReadingPlan(bookId: string): Promise<void>
  renameBook(bookId: string, title: string, author?: string): Promise<BookSummary>
  setBookShelfStatus(bookId: string, status: BookShelfStatus): Promise<BookSummary>
  setBookGenre(bookId: string, genre: BookGenre): Promise<BookSummary>
  renameChapter(chapterId: string, title: string): Promise<void>
  renamePart(bookId: string, partIndex: number, title: string): Promise<void>
  reparseBook(bookId: string, options?: ImportBookOptions): Promise<BookSummary>
  mergeBooks(bookIds: string[], title: string, author: string): Promise<BookSummary>
  splitBook(bookId: string, fromChapterId: string, title: string): Promise<BookSummary>
  deleteBook(bookId: string): Promise<void>
  listTrashedBooks(): Promise<TrashedBook[]>
  restoreTrashedBook(bookId: string): Promise<BookSummary | null>
  purgeTrashedBook(bookId: string): Promise<void>
  emptyBookTrash(): Promise<void>
  formatChapter(chapterId: string, instruction?: string, options?: FormatChapterOptions): Promise<FormatResult>
  formatBook(bookId: string, options?: BookFormatOptions): Promise<void>
  cancelFormat(target?: AiJobCancelTarget): Promise<void>
  translateChapter(chapterId: string, options?: { force?: boolean }): Promise<void>
  translateBook(bookId: string, options?: BookTranslationOptions): Promise<void>
  getBookTranslationInfo(bookId: string): Promise<BookTranslationInfo>
  cancelTranslation(target?: AiJobCancelTarget): Promise<void>
  listAiJobs(): Promise<AiJobSnapshot[]>
  getChapterAiJobs(chapterId: string): Promise<ChapterAiJobs>
  getBookAiJobs(bookId: string): Promise<BookAiJobs>
  dismissAiJob(id: string): Promise<void>
  onAiJobUpdate(cb: (event: AiJobSnapshot) => void): () => void
  resetChapterFormat(chapterId: string): Promise<number>
  saveStyle(bookId: string, style: ReaderStyle): Promise<ReaderStyle>
  getChapter(chapterId: string): Promise<ChapterContent>
  setProgress(bookId: string, chapterId: string): Promise<void>
  getBookCover(bookId: string): Promise<string | null>
  listChapterMarks(chapterId: string): Promise<ReaderMark[]>
  createChapterMark(input: { chapterId: string; quote: string; style: ReaderMarkStyle; startOffset?: number }): Promise<ReaderMark>
  deleteChapterMark(id: string): Promise<void>
  classifyChapters(bookId: string): Promise<ClassifyResult>
  applyChapterFlags(flags: ChapterFlag[]): Promise<void>
  deleteChapters(chapterIds: string[]): Promise<void>
  listTrashedChapters(): Promise<TrashedChapter[]>
  restoreTrashedChapter(chapterId: string): Promise<ChapterContent | null>
  purgeTrashedChapter(chapterId: string): Promise<void>
  emptyChapterTrash(): Promise<number>
  listBackgroundTasks(): Promise<BackgroundTaskRecord[]>
  onDeepLink(listener: (target: DeepLinkTarget) => void): () => void
  onRelationGraphProgress(listener: (stage: 'nodes' | 'edges') => void): () => void
  listNotes(bookId: string, chapterId?: string | null): Promise<Note[]>
  listRelatedNotes(bookId: string, tags: string[], queryText?: string): Promise<RelatedNote[]>
  listLibraryNotes(filter?: LibraryFilter): Promise<LibraryNote[]>
  exportNotesMarkdown(filter?: LibraryFilter): Promise<NotesExportResult>
  listLibraryNotesPage(filter?: LibraryFilter): Promise<PageResult<LibraryNote>>
  getLibraryNoteAudit(filter?: LibraryFilter): Promise<LibraryNoteAudit>
  listLibraryTags(bookId?: string | null): Promise<TagCount[]>
  askChapterStream(
    chapterId: string,
    question: string,
    history: ChatTurn[],
    mode: ChatMode,
    onDelta: (text: string) => void,
  ): Promise<ChatAnswer>
  evaluateExplanation(chapterId: string, explanation: string): Promise<FeynmanResult>
  generateSessionSummary(input: SessionSummaryInput): Promise<SessionSummary>
  cancelSessionSummary(): Promise<void>
  evaluateExplanationStream(
    chapterId: string,
    explanation: string,
    onDelta: (text: string) => void,
  ): Promise<FeynmanResult>
  getKnowledgeMap(): Promise<KnowledgeMapData>
  runLab(request: LabRequest): Promise<LabReport>
  labChatStream(
    request: LabRequest,
    history: ChatTurn[],
    onDelta: (text: string) => void,
  ): Promise<LabChatAnswer>
  marginNote(chapterId: string, quote: string): Promise<LabReport>
  generateQuiz(chapterId: string): Promise<LabQuiz>
  checkQuizAnswer(chapterId: string, question: string, answer: string): Promise<LabAnswerCheck>
  suggestConceptMerges(): Promise<LabMergeGroup[]>
  mergeNoteTags(tags: string[], canonical: string): Promise<number>
  findDuplicateNotes(): Promise<LabDuplicatePair[]>
  mergeNotes(keepId: string, mergeId: string): Promise<Note>
  /** 播客升级（v0.3）：整本书播客化任务。`mode='script-audio'` 时每章脚本完成后在后台合成整集 MP3。 */
  startBookPodcast(input: {
    bookId: string
    mode?: 'script' | 'script-audio'
    refresh?: boolean
  }): Promise<{ runId: string; total: number }>
  cancelBookPodcast(runId: string): Promise<{ ok: boolean }>
  /** `target='book'` 打包整本；否则按章节 id 导出单集。弹保存对话框，取消时 saved=false。 */
  exportBookPodcastAudio(input: { runId: string; target: string }): Promise<{ saved: boolean; path: string | null }>
  /** 段级重做：只重写播客稿中的一个说话轮次，返回归一化的单行（`A：…`/`B：…`）。 */
  regeneratePodcastSegment(input: {
    chapterId: string
    speaker: 'A' | 'B'
    current: string
    before: string[]
    after: string[]
  }): Promise<string>
  saveImage(dataUrl: string, defaultName: string): Promise<SaveFileResult>
  saveImages(images: Array<{ dataUrl: string; name: string }>, defaultDirName: string): Promise<SaveImagesResult>
  /** 分享页插图：列出本书可内联的图片（带缩略图，按章节顺序）。 */
  listBookIllustrations(bookId: string): Promise<IllustrationCandidate[]>
  /** 分享页插图：把选中的图片引用压缩成可内联的 data URL（长边降采样 + WebP/PNG 启发式）。 */
  compressImages(ids: string[], maxSide?: number | null, quality?: number | null): Promise<CompressedIllustration[]>
  saveAudio(base64: string, defaultName: string): Promise<SaveFileResult>
  /**
   * 整章音频导出的分段 Buffer 直写：渲染层把编码结果按 ≤2MB 分片追加到主进程暂存文件
   * （IPC 结构化克隆传二进制，不再做整章 base64 往返——大书导出时那是 GB 级的字符串拷贝）。
   * 写完后把 `staged:<token>:<ext>` 作为载荷交给 saveAudio，主进程从暂存目录直接拷贝。
   */
  stageAudioChunk(token: string, ext: 'wav' | 'mp3', chunk: Uint8Array): Promise<void>
  getReadingPosition(chapterId: string): Promise<ReadingPositionRecord | null>
  saveReadingPosition(input: ReadingPositionInput): Promise<void>
  saveReadingPage(chapterId: string, bookId: string, page: number): Promise<void>
  getReadingStats(): Promise<ReadingStatsData>
  mergeReadingStats(data: ReadingStatsData): Promise<ReadingStatsData>
  recordReading(day: string, seconds: number, bookId?: string | null): Promise<void>
  getUiPreferences(): Promise<UiPreferences>
  saveUiPreferences(patch: { autoNext?: boolean; dailyGoal?: number }): Promise<UiPreferences>
  saveWeeklyReview(input: { week: string; title: string; content: string }): Promise<WeeklyReviewRecord>
  listWeeklyReviews(): Promise<WeeklyReviewRecord[]>
  listBookmarks(bookId: string): Promise<ReadingBookmark[]>
  createBookmark(input: ReadingBookmarkDraft): Promise<ReadingBookmark>
  deleteBookmark(id: string): Promise<void>
  restoreNote(noteId: string): Promise<Note | null>
  listTrashedNotes(): Promise<TrashedNote[]>
  purgeTrashedNote(noteId: string): Promise<void>
  emptyNoteTrash(): Promise<number>
  auditXhsCoverage(input: XhsCoverageRequest): Promise<XhsCoverageAudit>
  cancelLab(): Promise<void>
  analyzePdfPage(bookId: string, page: number): Promise<LabReport>
  generateRelationGraph(bookId: string): Promise<RelationGraph>
  getLabArtifact(tool: string, scope?: string): Promise<LabArtifact | null>
  listLabArtifacts(tool: string, limit?: number): Promise<LabArtifact[]>
  saveLabArtifact(input: {
    tool: string
    scope: string
    title: string
    content: string
    meta?: string | null
    kind?: ContentKind
    bookId?: string | null
    chapterId?: string | null
  }): Promise<LabArtifact>
  updateLabArtifact(
    id: string,
    patch: { title?: string; content?: string; meta?: string | null },
  ): Promise<LabArtifact>
  listContent(filter?: ContentFilter): Promise<ContentItem[]>
  listContentPage(filter?: ContentFilter): Promise<PageResult<ContentItem>>
  getContent(id: string): Promise<ContentItem | null>
  getContentVersions(tool: string, scope: string): Promise<ContentItem[]>
  setContentFavorite(id: string, favorite: boolean): Promise<ContentItem>
  setContentStatus(id: string, status: ContentStatus): Promise<ContentItem>
  deleteContent(id: string): Promise<void>
  purgeContent(id: string): Promise<void>
  purgeDeletedContent(): Promise<number>
  applyContent(id: string, action: ContentApplyAction): Promise<ContentApplyResult>
  undoContentApply(token: string): Promise<ContentApplyResult>
  createNote(draft: NoteDraft): Promise<Note>
  updateNote(id: string, patch: NotePatch): Promise<Note>
  deleteNote(id: string): Promise<void>
  generateNotes(chapterId: string, options?: GenerateNotesOptions): Promise<void>
  generateBookNotes(bookId: string, options?: BookGenerationOptions): Promise<void>
  cancelGeneration(target?: AiJobCancelTarget): Promise<void>
  composeBook(bookId: string, options: BookComposeOptions): Promise<BookComposeResult>
  cancelBookCompose(target?: AiJobCancelTarget): Promise<void>
  rewriteComposeSection(input: ComposeSectionRewriteInput): Promise<ComposeSectionRewriteResult>
  compareChapterNotes(input: CompareNotesInput): Promise<CompareNotesResult>
  compareBookCompose(input: CompareComposeInput): Promise<CompareComposeResult>
  saveHtml(defaultName: string, content: string): Promise<SaveFileResult>
  savePdf(defaultName: string, html: string): Promise<SaveFileResult>
  saveBinary(defaultName: string, base64: string): Promise<SaveFileResult>
  copyImage(dataUrl: string): Promise<void>
  notifyDesktop(title: string, body: string): Promise<void>
  expandNote(noteId: string): Promise<Note>
  getSettings(): Promise<SettingsView>
  saveSettings(patch: SettingsPatch): Promise<SettingsView>
  setAppLock(passcode: string | null): Promise<boolean>
  verifyAppLock(passcode: string): Promise<boolean>
  testConnection(): Promise<TestResult>
  getAppInfo(): Promise<AppInfo>
  checkUpdate(): Promise<UpdateCheckResult>
  openRelease(url: string): Promise<void>
  getAiUsage(days?: number): Promise<AiUsageSummary>
  listPdfAnnotations(bookId: string, page: number): Promise<PdfAnnotation[]>
  listPdfAnnotationsForBook(bookId: string): Promise<PdfAnnotation[]>
  savePdfAnnotation(input: {
    bookId: string
    page: number
    x: number
    y: number
    width: number
    height: number
    note?: string
    color?: PdfAnnotationColor
  }): Promise<PdfAnnotation>
  updatePdfAnnotation(id: string, patch: { note?: string; color?: PdfAnnotationColor }): Promise<PdfAnnotation>
  deletePdfAnnotation(id: string): Promise<void>
  /**
   * 发表台账（台账级发表追踪）。删除是硬删：发表记录只是一次「发到了哪里」的事实登记，
   * 进回收站会让「已发表」徽标在回收站里继续闪烁，所以 `deletePublication` 不可撤销。
   */
  listPublications(contentId?: string | null): Promise<Publication[]>
  listPublicationsForBook(bookId: string): Promise<Publication[]>
  createPublication(input: PublicationDraft): Promise<Publication>
  updatePublication(id: string, patch: PublicationPatch): Promise<Publication>
  deletePublication(id: string): Promise<void>
  /** 全部连载设定（只返回设过序号或目标日期的内容），供内容库徽标与逾期判定使用。 */
  listContentSeries(): Promise<ContentSeries[]>
  setContentSeries(
    contentId: string,
    seriesNo: number | null,
    seriesDate: string | null,
  ): Promise<ContentSeries>
  getNoteQuality(): Promise<NoteQualitySummary>
  getSyncStatus(): Promise<SyncStatus>
  getWebDavConfig(): Promise<WebDavConfigView>
  saveWebDavConfig(input: WebDavConfigInput): Promise<WebDavConfigView>
  testWebDav(): Promise<{ ok: boolean; message: string }>
  pushWebDavSnapshot(passphrase?: string): Promise<SyncSnapshot>
  pushWebDavNotesSnapshot(passphrase?: string): Promise<SyncSnapshot>
  listWebDavSnapshots(): Promise<SyncSnapshot[]>
  pullWebDavSnapshot(name: string, passphrase?: string): Promise<{ ok: boolean }>
  mergeWebDavSnapshot(name: string, passphrase?: string, policy?: SyncMergePolicy): Promise<MergeSnapshotResult>
  inspectWebDavSnapshot(name: string, passphrase?: string): Promise<WebDavInspection>
  deleteWebDavSnapshot(name: string): Promise<void>
  chooseSyncFolder(): Promise<SyncStatus>
  pushSyncSnapshot(passphrase?: string): Promise<SyncSnapshot>
  pullSyncSnapshot(name: string, passphrase?: string): Promise<{ ok: boolean }>
  mergeSyncSnapshot(name: string, passphrase?: string, policy?: SyncMergePolicy): Promise<MergeSnapshotResult>
  deleteSyncSnapshot(name: string): Promise<SyncStatus>
  openSyncFolder(): Promise<void>
  openDataDir(): Promise<void>
  createBackup(): Promise<BackupInfo>
  listBackups(): Promise<BackupInfo[]>
  restoreBackup(id: string): Promise<void>
  deleteBackup(id: string): Promise<void>
  openBackupsDir(): Promise<void>
  exportBackup(id: string): Promise<SaveFileResult>
  exportLibrary(): Promise<SaveFileResult>
  importLibrary(): Promise<SaveFileResult>
  exportDiagnostics(): Promise<SaveFileResult>
  logRendererError(report: RendererErrorReport): Promise<void>
  copyText(text: string): Promise<void>
  saveTextFile(defaultName: string, content: string, extension: 'bib' | 'ris' | 'txt'): Promise<SaveFileResult>
  optimizeShareCopy(input: ShareCopyInput): Promise<ShareCopyResult>
  saveMarkdown(defaultName: string, content: string): Promise<SaveFileResult>
  readBookFile(bookId: string): Promise<Uint8Array>
  getTtsStatus(): Promise<TtsStatus>
  synthesizeTts(request: TtsSynthesisRequest): Promise<TtsAudio>
  detectLocalModels(): Promise<LocalModelDetection>
  search(query: string): Promise<SearchResult[]>
  searchSemantic(query: string): Promise<SearchResult[]>
  onGenerationPartial(cb: (event: GenerationPartialEvent) => void): () => void
  onGenerationDone(cb: (event: GenerationDoneEvent) => void): () => void
  onGenerationError(cb: (event: GenerationErrorEvent) => void): () => void
  onBookGenerationProgress(cb: (event: BookGenerationProgress) => void): () => void
  onBookGenerationDone(cb: (event: BookGenerationDoneEvent) => void): () => void
  onOcrProgress(cb: (event: OcrProgress) => void): () => void
  onOcrDone(cb: (event: OcrDoneEvent) => void): () => void
  onOcrError(cb: (event: OcrErrorEvent) => void): () => void
  onBookFormatProgress(cb: (event: BookFormatProgress) => void): () => void
  onBookFormatDone(cb: (event: BookFormatDoneEvent) => void): () => void
  onChapterFormatted(cb: (event: FormatResult) => void): () => void
  onChapterTranslationProgress(cb: (event: ChapterTranslationProgress) => void): () => void
  onChapterTranslated(cb: (event: ChapterTranslatedEvent) => void): () => void
  onChapterTranslationError(cb: (event: ChapterTranslationErrorEvent) => void): () => void
  onBookTranslationProgress(cb: (event: BookTranslationProgress) => void): () => void
  onBookTranslationDone(cb: (event: BookTranslationDoneEvent) => void): () => void
  onBookComposeProgress(cb: (event: BookComposeProgress) => void): () => void
  onBookPodcastProgress(cb: (event: PodcastBookProgressEvent) => void): () => void
  onBookPodcastDone(cb: (event: PodcastBookDoneEvent) => void): () => void
  onSemanticReady(cb: () => void): () => void
  onAppNotice(cb: (notice: AppNotice) => void): () => void
}
