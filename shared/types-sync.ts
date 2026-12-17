
import type { 
  BookSummary,
  ProviderId } from './types.js'



































































export interface SyncSnapshot {
  name: string
  path: string
  createdAt: string
  size: number
  encrypted: boolean
  /** 只含数据库、不含书文件的轻量快照；只能合并，不能整库恢复。 */
  notesOnly?: boolean
}

export interface OpdsEntry {
  title: string
  author: string
  format: 'EPUB' | 'PDF'
  url: string
  /** 条目所在目录的 origin：下载时用来判断是否可以附带 Basic 凭证。 */
  origin?: string
}

export interface OpdsAuth {
  username?: string
  password?: string
}

export interface OpdsPage {
  entries: OpdsEntry[]
  next: string | null
  searchTemplate: string | null
}

export interface WebDavConfigView {
  url: string
  username: string
  remotePath: string
  hasPassword: boolean
  lastPushAt: string
  lastPullAt: string
  autoPushDaily: boolean
  checkOnStartup: boolean
}

export interface WebDavInspection {
  remote: { notes: number; annotations: number; bookmarks: number; positions: number }
  local: { notes: number; annotations: number; bookmarks: number; positions: number }
}

export interface WebDavConfigInput {
  url: string
  username: string
  password?: string
  remotePath?: string
  autoPushDaily?: boolean
  checkOnStartup?: boolean
}

export interface SyncStatus {
  folder: string
  lastPushAt: string
  lastPullAt: string
  lastMergeAt: string
  snapshots: SyncSnapshot[]
}

/** 合并快照时同一条记录两边都有且时间不同，按哪个版本为准。 */
export type SyncMergePolicy = 'newest' | 'local' | 'remote'

export interface MergeConflict {
  entity: 'note' | 'annotation'
  id: string
  title: string
  bookId: string
  localUpdatedAt: string
  remoteUpdatedAt: string
  /** 最终采用的版本：local 保留本地，remote 采用快照。 */
  resolution: 'local' | 'remote'
}

export interface MergeSnapshotResult {
  books: number
  chapters: number
  newBooks: string[]
  notes: number
  annotations: number
  bookmarks: number
  positions: number
  stats: number
  plans: number
  reviews: number
  skipped: number
  /** 两边都存在且时间不同的记录数（笔记 + PDF 标注），与合并策略无关。 */
  conflictCount: number
  /** 冲突明细（最多保留前 20 条），用于合并后向用户交代哪些记录发生了取舍。 */
  conflicts: MergeConflict[]
  /** 分区级失败原因；某个分区失败不会中断其余分区，调用方可以据此提示用户。 */
  errors: string[]
}

export interface LocalModelDetection {
  ollama: string[]
  lmstudio: string[]
}

export interface TestResult {
  ok: boolean
  message: string
}

export interface ImportBookOptions {
  /** 导入时跳过参考文献、注释、索引和延伸阅读。 */
  skipReferences?: boolean
  /** PDF 使用 Docling 深度解析；需要本机安装 Python + Docling。 */
  deepPdf?: boolean
  /** PDF 整页视觉解析（Zerox 式）；使用当前笔记模型把页面转成 Markdown。 */
  visionPdf?: boolean
  /** 视觉解析时把上一页末尾作为上下文，改善跨页表格/代码块连续性（串行，较慢）。 */
  visionPdfMaintainFormat?: boolean
  /** 视觉解析的页码范围，例如 "1-20,25"；留空表示全部（最多 120 页）。 */
  visionPdfPages?: string
  /** 解析后额外生成表格与公式索引。 */
  visionPdfStructure?: boolean
}

export interface DoclingStatus {
  available: boolean
  version?: string
  python?: string
  error?: string
}

export interface ChapterContentSaveResult {
  html: string | null
  chars: number
}

export interface CodeAssistResult {
  mode: 'review' | 'explain' | 'fix'
  text: string
  html?: string
  chars?: number
  understood?: number
  skipped?: number
  changed?: boolean
  model?: string
}

export interface ImageUnderstandingResult {
  html: string
  understood: number
  skipped: number
  chars: number
  model?: string
  provider?: string
  fallback?: boolean
}

export interface DoclingProgressEvent {
  bookId?: string
  phase: 'initialize' | 'build' | 'assemble' | 'enrich' | 'pages' | 'done'
  done?: number
  total?: number
}

export interface AiModelListInput {
  provider?: ProviderId
  baseUrl?: string
  /** 测试新 Key 时可以临时传入；留空则使用已保存的 Key。 */
  apiKey?: string
}

export interface AiModelListResult {
  models: string[]
  error?: string
}

export interface TextImportInput extends ImportBookOptions {
  title?: string
  author?: string
  text: string
}

export interface OcrImportOptions {
  startPage?: number
  endPage?: number
}

export interface OcrProgress {
  current: number
  total: number
  page: number
}

export interface OcrImportStarted {
  started: boolean
  fileName: string
  jobId?: string
}

export interface OcrJob {
  id: string
  fileName: string
  filePath: string
  startPage: number
  endPage: number
  status: 'running' | 'done' | 'error' | 'cancelled' | 'interrupted'
  current: number
  total: number
  createdAt: string
  updatedAt: string
}

export interface OcrDoneEvent {
  book: BookSummary
  durationMs: number
}

export interface OcrErrorEvent {
  message: string
  cancelled: boolean
}

export interface HighlightImportResult {
  books: BookSummary[]
  highlights: number
}

export interface HighlightImportOptions {
  mergeExisting?: boolean
}

export interface SaveFileResult {
  saved: boolean
  path: string | null
}

export interface NotesExportResult extends SaveFileResult {
  count: number
  canceled?: boolean
}

export interface SaveImagesResult {
  saved: boolean
  path: string | null
  count: number
}

/** 分享页插图候选：从章节 HTML 里收集的内联 `<img>`（`electron/image-compress.ts`）。 */
export interface IllustrationCandidate {
  /** `chapterId:sha256(src)[0:16]`，压缩通道按它回源定位原图。 */
  id: string
  chapterId: string
  chapterTitle: string
  alt: string
  caption: string
  mime: string
  originalBytes: number
  /** 选图弹窗用的缩略图（长边 ≤240 的 data URL）；生成失败时为空串。 */
  thumbDataUrl: string
}

/** `app:compress-images` 的返回：可直接内联进分享页的压缩图。 */
export interface CompressedIllustration {
  id: string
  dataUrl: string
  mime: string
  originalBytes: number
  compressedBytes: number
}

export interface ReadingPositionRecord {
  chapterId: string
  bookId: string
  scrollRatio: number
  scrollTop: number
  page: number | null
  updatedAt: string
}

export interface ReadingPositionInput {
  bookId: string
  chapterId: string
  scrollRatio: number
  scrollTop: number
  page?: number | null
}

export interface ReadingStatsData {
  total: number
  days: Record<string, number>
  books: Record<string, number>
}

export interface UiPreferences {
  autoNext: boolean
  dailyGoal: number
  /** 主进程是否已经保存过偏好；用于首次迁移和备份恢复时判断优先级。 */
  configured: boolean
}

/** PDF 标注颜色；数组为唯一来源（`shared/ipc-schemas.ts` 的 `z.enum` 读它）。 */
export const PDF_ANNOTATION_COLORS = ['yellow', 'green', 'blue'] as const

export type PdfAnnotationColor = (typeof PDF_ANNOTATION_COLORS)[number]

/** PDF 原版页面上的一块区域标注；坐标按页面宽高归一化到 0–1。 */
export interface PdfAnnotation {
  id: string
  bookId: string
  page: number
  x: number
  y: number
  width: number
  height: number
  note: string
  color: PdfAnnotationColor
  createdAt: string
  updatedAt: string
}

/**
 * 发表平台白名单（台账级发表追踪的唯一来源）。
 *
 * `shared/ipc-schemas.ts` 的 `z.enum` 与 UI 的平台 chips 都从这里派生：以前这类枚举
 * （`PDF_ANNOTATION_COLORS`、`BOOK_SHELF_STATUSES`）的经验是，一旦在 schema / 组件里各抄一份，
 * 加一个平台就会出现「主进程用『参数无效』拒绝合法操作」的漂移。
 */

export * from './types-publish.js'
