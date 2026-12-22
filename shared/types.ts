
export * from './types-sync.js'

export type BookFormat = 'epub' | 'pdf' | 'pdf-ocr' | 'mobi' | 'url' | 'text'

/**
 * 书架状态：待读 / 在读 / 读完 / 归档。
 * 数组是唯一来源，联合类型由它派生：`shared/ipc-schemas.ts` 直接 `z.enum(BOOK_SHELF_STATUSES)`，
 * 不会再出现「新增状态时 schema 没同步 → 主进程用『参数无效』拒绝合法操作」。
 */
export const BOOK_SHELF_STATUSES = ['inbox', 'reading', 'finished', 'archived'] as const

export type BookShelfStatus = (typeof BOOK_SHELF_STATUSES)[number]

/** 书籍体裁只作为生成提示，不限制任何功能。 */
export type BookGenre =
  | 'auto'
  | 'nonfiction'
  | 'history'
  | 'historical-fiction'
  | 'fiction'
  | 'detective'
  | 'biography'
  | 'myth'
  | 'other'

export type GenerationMode = 'fast' | 'standard' | 'deep'

/** 外文书籍的读薄/知识点输出语言；默认简体中文。 */
export type NotesLanguage = 'zh' | 'source'

/** 读薄/卡片是否把章节图片作为多模态输入。 */
export type VisionMode = 'auto' | 'always' | 'off'

/**
 * 笔记类型。数组是唯一来源，`NoteKind` 由它派生，`shared/schemas.ts` 与
 * `shared/ipc-schemas.ts` 的 `z.enum` 都读它——此前手抄了三份，新增一种 kind 时
 * 漏改任何一处都会让合法数据在 IPC / artifact 反序列化时被静默拒绝。
 */
export const NOTE_KINDS = ['condensed', 'summary', 'claim', 'point', 'question', 'thought', 'highlight'] as const

export type NoteKind = (typeof NOTE_KINDS)[number]

export type NoteColor = 'red' | 'yellow' | 'green' | 'blue'

export type NoteAuthor = 'ai' | 'user'

/** 分歧类型；同上，数组为唯一来源。 */
export const DIVERGENCE_TYPES = ['boundary', 'crossbook', 'transfer'] as const

export type DivergenceType = (typeof DIVERGENCE_TYPES)[number]

export interface NoteDivergence {
  type: DivergenceType
  text: string
}

export type ChapterKind = 'content' | 'front' | 'nav' | 'cover' | 'copyright' | 'ad' | 'index' | 'unknown'

export type ChapterFlagSource = 'heuristic' | 'ai' | 'user'

export interface BookSummary {
  id: string
  title: string
  author: string
  format: BookFormat
  genre: BookGenre
  hasCover: boolean
  chapterCount: number
  hiddenChapterCount: number
  noteCount: number
  /** 可见章节的总字数。 */
  totalChars: number
  /** 已读章节的累计字数。 */
  readChars: number
  createdAt: string
  lastOpenedAt: string | null
  currentChapterId: string | null
  currentChapterIdx: number
  progress: number
  shelfStatus: BookShelfStatus
}

export interface ChapterMeta {
  id: string
  idx: number
  title: string
  chars: number
  hidden: boolean
  kind: ChapterKind
  reason: string | null
  classifiedBy: ChapterFlagSource | null
  /** 属于哪一篇/部；没有分篇的书写 null。 */
  partTitle: string | null
  partIndex: number | null
  /** 这一节本身就是篇首页（有导语内容时可以打开阅读）。 */
  isPart: boolean
}

export interface ChapterContent extends ChapterMeta {
  bookId: string
  html: string | null
  text: string
  /** AI 排版后的 HTML；为空时显示原始 html。 */
  formattedHtml: string | null
  /** AI 排版时移除的内容，逐条展示给用户。 */
  removed: RemovedPart[]
  /** 上一次笔记生成的覆盖报告。 */
  noteReport: NoteReport | null
  /** AI 翻译后的正文纯文本，用于兼容旧数据和纯文本回退。 */
  translatedText: string | null
  /** AI 翻译后的 HTML，保留标题、表格和段落结构。 */
  translatedHtml: string | null
  translatedAt: string | null
}

/**
 * 阅读主题的唯一来源：类型、localStorage 校验、主题选择器都从这里派生。
 *
 * 以前 `useReaderStyle.loadStoredTheme` 里写的是 `stored === 'paper' || …` 的硬编码白名单、
 * 而 `stored` 的类型是 `string`，TypeScript 完全不检查这些字面量是否仍属于
 * `ReaderStyle['theme']`：新增主题时忘了同步那一行，用户存的合法主题会被判成非法并回落默认值，
 * 表现为「重启后主题被重置」。改成 `as const` 数组 + 派生类型后，漏同步会直接在编译期暴露。
 */
export const READER_THEMES = ['paper', 'plain', 'warm', 'folio', 'night'] as const

export type ReaderTheme = (typeof READER_THEMES)[number]

export interface ReaderStyle {
  fontFamily: 'serif' | 'sans'
  fontSize: number
  lineHeight: number
  paragraphSpacing: number
  letterSpacing: number
  fontWeight: number
  indent: boolean
  theme: ReaderTheme
  /** 正文版心最大宽度（px）。 */
  maxWidth: number
}

export const DEFAULT_READER_STYLE: ReaderStyle = {
  fontFamily: 'sans',
  fontSize: 17,
  lineHeight: 1.95,
  paragraphSpacing: 0.9,
  letterSpacing: 0.3,
  fontWeight: 400,
  indent: false,
  theme: 'folio',
  maxWidth: 640,
}

export interface RemovedPart {
  reason: string
  text: string
  verified: boolean
}

export interface FormatChapterOptions {
  /** 在 AI 排版前先在本地移除参考文献、注释、索引和延伸阅读。 */
  skipReferences?: boolean
}

export interface FormatResult {
  chapterId: string
  html: string
  removed: RemovedPart[]
  style: ReaderStyle
  note: string
  /** 排版后正文的实际字符数，用于同步章节字数与书架进度。 */
  chars: number
}

export interface Note {
  id: string
  bookId: string
  chapterId: string | null
  kind: NoteKind
  title: string
  content: string
  quote: string | null
  quoteVerified: boolean
  author: NoteAuthor
  edited: boolean
  tags: string[]
  color?: NoteColor | null
  section: string | null
  importance: number | null
  /** 这张卡片在全文中的作用：支撑什么结论。 */
  role: string | null
  /** AI 延伸，最多 3 条，类型为边界/跨书/触类。 */
  divergences: NoteDivergence[]
  createdAt: string
  updatedAt: string
}

/** 写入数据库前的 AI 笔记；id、作者和时间由存储层补齐。 */
export interface GeneratedNote {
  kind: NoteKind
  title: string
  content: string
  quote: string | null
  quoteVerified: boolean
  tags: string[]
  section?: string | null
  importance?: number | null
  role?: string | null
  divergences?: NoteDivergence[]
}

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export type GenerationStage =
  | 'condense'
  | 'audit-fidelity'
  | 'audit-details'
  | 'extract-cards'
  | 'refilter-cards'
  | 'expand-cards'

/** 生成过程中失败的步骤；有内容说明这次结果是降级的，不能当成完整结果。 */
export interface DegradedStep {
  stage: GenerationStage
  failed: number
  total?: number
  message?: string
}

export interface NoteReport {
  originalChars: number
  condensedChars: number
  /** 原文长度 / 读薄稿长度，例如 3.7 表示约 1/3.7。 */
  ratio: number
  sections: number
  cards: number
  divergences: number
  fidelityMissing: number
  omitted: number
  /** 未采纳的原文片段，只用于报告，不进入读薄稿正文。 */
  omittedItems?: Array<{ text: string; reason: string }>
  /** 本次生成耗时（毫秒）。 */
  durationMs: number
  /** 使用的生成档位；旧报告没有这一项。 */
  mode?: GenerationMode
  /** 本次生成累计的模型 token；旧报告可能没有。 */
  usage?: TokenUsage
  promptVersion?: string
  /** 本次送入模型的图片数量。 */
  images?: number
  /** 是否真的把图片作为视觉输入发送。 */
  visionUsed?: boolean
  /**
   * 断言回查实际覆盖的章节前缀长度（字符）。README 声明的限制：超长章节的尾部不在回查范围内；
   * `auditTruncated` 标记尾部未审计，供结果消费方（数据层先行，UI 后续取数）区分「查过没漏」和「没查到尾部」。
   */
  auditCoveredChars?: number
  auditTruncated?: boolean
  /** 本次直接复用了内容哈希缓存，没有调用模型。 */
  cached?: boolean
  /** 缓存命中时省下的 token。 */
  cachedTokens?: number
  /** 失败的生成步骤；空表示完整生成。 */
  degraded?: DegradedStep[]
  model: string
  createdAt: string
}

/** 渲染层崩溃/未捕获异常上报；只用于写本地日志，不联网。 */
export interface RendererErrorReport {
  scope: string
  message: string
  stack?: string | null
  componentStack?: string | null
  url?: string | null
}

export interface RelatedNote {
  id: string
  bookId: string
  bookTitle: string
  chapterId: string | null
  chapterTitle: string | null
  title: string
  content: string
  tags: string[]
  score: number
}

export type ReaderMarkStyle = 'highlight' | 'underline' | 'strikethrough'

export interface ReaderMark {
  id: string
  bookId: string
  chapterId: string
  quote: string
  style: ReaderMarkStyle
  /** 去空白后的章节内 UTF-16 偏移。旧标记没有位置。 */
  startOffset?: number
  createdAt: string
}

export interface LibraryNote extends Note {
  bookTitle: string
  chapterTitle: string | null
}

export interface TrashedNote {
  id: string
  title: string
  kind: NoteKind
  preview: string
  bookTitle: string
  chapterTitle: string | null
  deletedAt: string
}

export interface TrashedBook {
  id: string
  title: string
  author: string
  format: BookFormat
  chapterCount: number
  noteCount: number
  deletedAt: string
}

export interface TrashedChapter {
  id: string
  title: string
  bookId: string
  bookTitle: string
  noteCount: number
  deletedAt: string
}

export interface BackgroundTaskTarget {
  id: string
  title: string
}

/**
 * 后台任务的**全部**状态（含不可恢复的 `done`/`cancelled`），与 `NOTE_KINDS` 同样是
 * 数组即唯一来源：主进程任务表（`BackgroundTaskRecord['status']`）、渲染层任务中心、
 * 重启恢复映射都从这里派生。此前联合类型被手抄三份（本文件、`TaskCenter.tsx`、
 * `src/lib/task-status.ts`），新增状态时漏改哪一处都只会静默失效——例如恢复映射缺键，
 * 重启后仍在跑的任务就既不显示也无法取消。
 */
export const TASK_STATUSES = ['running', 'paused', 'done', 'error', 'cancelled'] as const

export type TaskStatus = (typeof TASK_STATUSES)[number]

export interface BackgroundTaskRecord {
  id: string
  kind: 'notes' | 'format' | 'compose' | 'translate'
  bookId: string
  targets: BackgroundTaskTarget[]
  status: TaskStatus
  done: number
  total: number
  failures: Array<{ chapterId: string; title: string; message: string }>
  /** 任务附加参数，例如成稿的篇幅/语气选项；旧任务可能没有。 */
  meta?: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export type NoteAuditFilter = 'unverified' | 'noQuote' | 'edited'

export interface LibraryFilter {
  bookId?: string | null
  tag?: string | null
  /** 只看没有任何标签的笔记。 */
  untagged?: boolean
  kind?: NoteKind | null
  query?: string
  audit?: NoteAuditFilter | null
  /** 只导出/筛选指定笔记；空数组表示没有结果。 */
  ids?: string[]
  limit?: number
  offset?: number
  /** 笔记库排序：默认最近更新。 */
  sort?: 'updated' | 'created' | 'title' | 'book'
}

export interface LibraryNoteAudit {
  notes: number
  ai: number
  edited: number
  verified: number
  unverified: number
  noQuote: number
  chapterTotal: number
  chapterWithNotes: number
  chapterWithCondensed: number
}

export interface PageResult<T> {
  items: T[]
  total: number
}

export interface TagCount {
  tag: string
  count: number
}

export type ChatMode = 'answer' | 'socratic'

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatCitation {
  quote: string
  verified: boolean
}

export interface ChatAnswer {
  answer: string
  citations: ChatCitation[]
}

export interface FeynmanResult {
  feedback: string
  covered: string[]
  missing: string[]
  misconceptions: string[]
}

export interface SessionSummary {
  title: string
  markdown: string
}

export interface SessionSummaryInput {
  chapterId: string
  minutes: number
}

export interface WeeklyReviewRecord {
  id: string
  week: string
  title: string
  content: string
  createdAt: string
  updatedAt: string
}

export interface ReadingPlanDay {
  date: string
  chapterIds: string[]
  chars: number
}

export interface ReadingPlanRecord {
  bookId: string
  startDate: string
  dailyMinutes: number
  days: ReadingPlanDay[]
  done: string[]
  createdAt: string
  updatedAt: string
}

export interface ReadingPlanInput {
  bookId: string
  startDate: string
  dailyMinutes: number
  days: ReadingPlanDay[]
  done: string[]
}

export interface AppNotice {
  kind: 'info' | 'error'
  text: string
}

export type CitationStyle = 'apa' | 'bibtex' | 'ris'

export interface CitationMeta {
  title: string
  author: string
  year: string
  publisher: string
  url: string
  doi: string
}

/** 模型价格（人民币 / 百万 token）；由用户填写，不内置会过期的价目表。 */

export * from './types-insights.js'
