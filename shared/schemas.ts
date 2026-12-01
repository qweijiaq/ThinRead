import { z } from 'zod'

import type {
  FeynmanResult,
  GeneratedNote,
  LabChatAnswer,
  LabDuplicatePair,
  LabMergeGroup,
  LabQuiz,
  Note,
  NoteReport,
  ReaderStyle,
  RelationGraph,
  RelationNodeKind,
  RelationRole,
  RemovedPart,
} from './types.js'
/**
 * 枚举的取值清单统一来自 `types.ts`：那几个数组是运行时唯一来源，联合类型由它们派生。
 * 以前这里各自手抄一份 `as const satisfies readonly X[]`——`satisfies` 只保证「元素合法」，
 * 不保证「覆盖全部成员」，新增成员时本文件的 schema 会安静地拒绝合法数据
 * （`noteSchema` 被 `electron/db.ts` 的撤销路径用来校验 artifact，被拒绝就等于无法恢复）。
 */
import { DIVERGENCE_TYPES, NOTE_KINDS, RELATION_EDGE_KINDS, RELATION_NODE_KINDS, RELATION_ROLES } from './types.js'

export const noteKindSchema = z.enum(NOTE_KINDS)
export const noteDivergenceSchema = z.object({
  type: z.enum(DIVERGENCE_TYPES),
  text: z.string().trim().min(1),
})

const generatedNoteShape = {
  kind: noteKindSchema,
  title: z.string().trim().min(1),
  content: z.string().trim().min(1),
  quote: z.string().nullable(),
  quoteVerified: z.boolean(),
  tags: z.array(z.string()),
  section: z.string().nullable().optional(),
  importance: z.number().int().min(1).max(5).nullable().optional(),
  role: z.string().nullable().optional(),
  divergences: z.array(noteDivergenceSchema).optional(),
}

export const generatedNoteSchema = z.object(generatedNoteShape) satisfies z.ZodType<GeneratedNote>
export const generatedNoteListSchema = z.array(generatedNoteSchema).min(1)

/** 数据库读出的完整笔记；kind/author 这类枚举在损坏的旧数据里也会被拒绝。 */
export const noteSchema = z.object({
  id: z.string().min(1),
  bookId: z.string().min(1),
  chapterId: z.string().nullable(),
  kind: noteKindSchema,
  title: z.string().trim().min(1),
  content: z.string(),
  quote: z.string().nullable(),
  quoteVerified: z.boolean(),
  author: z.enum(['ai', 'user']),
  edited: z.boolean(),
  tags: z.array(z.string()),
  color: z.enum(['red', 'yellow', 'green', 'blue']).nullable().optional(),
  section: z.string().nullable(),
  importance: z.number().int().min(1).max(5).nullable(),
  role: z.string().nullable(),
  divergences: z.array(noteDivergenceSchema),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
}) satisfies z.ZodType<Note>

export const relationNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  kind: z.enum(RELATION_NODE_KINDS) satisfies z.ZodType<RelationNodeKind>,
  role: z.enum(RELATION_ROLES) satisfies z.ZodType<RelationRole>,
  importance: z.number().int().min(1).max(5),
  identity: z.string(),
  rank: z.string(),
  affiliation: z.string(),
  aliases: z.array(z.string()),
  realWorld: z.boolean(),
  encyclopedia: z.string(),
  description: z.string(),
  chapters: z.array(z.string()).optional(),
})

export const relationEdgeSchema = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
  label: z.string().min(1),
  reverseLabel: z.string().min(1),
  kind: z.enum(RELATION_EDGE_KINDS),
  description: z.string(),
  chapters: z.array(z.string()).optional(),
})

export const relationGraphSchema = z.object({
  title: z.string().min(1),
  genre: z.string(),
  summary: z.string(),
  plot: z.string(),
  nodes: z.array(relationNodeSchema).min(1),
  edges: z.array(relationEdgeSchema),
}) satisfies z.ZodType<RelationGraph>

export const labQuizSchema = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().trim().min(1),
        kind: z.string(),
        answer: z.string().trim().min(1),
        source: z.string(),
      }),
    )
    .min(1),
}) satisfies z.ZodType<LabQuiz>

export const tagListSchema = z.array(z.string())

/** 模型输出的是引文字符串；verified 由本地对照正文后补齐。 */
export const chatOutputSchema = z.object({
  answer: z.string().trim().min(1),
  citations: z.array(z.string()),
})

export const feynmanResultSchema = z.object({
  feedback: z.string(),
  covered: z.array(z.string()),
  missing: z.array(z.string()),
  misconceptions: z.array(z.string()),
}) satisfies z.ZodType<FeynmanResult>

export const labChatAnswerSchema = z.object({
  answer: z.string().trim().min(1),
}) satisfies z.ZodType<LabChatAnswer>

export const chatTurnsSchema = z.object({
  turns: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() })),
})

/**
 * 主题清单必须与 `ReaderStyle['theme']` 完全一致：新增主题却忘了补这里，
 * 或这里多写了一个类型里没有的主题，都会在编译期报错（satisfies 双向校验）。
 * 之前这里漏了 `night`，导致夜间主题的排版结果在应用/撤销时被 schema 拒绝。
 */
const READER_THEME_FLAGS = {
  paper: true,
  plain: true,
  warm: true,
  folio: true,
  night: true,
} satisfies Record<ReaderStyle['theme'], true>

export const READER_THEMES = Object.keys(READER_THEME_FLAGS) as [
  ReaderStyle['theme'],
  ...ReaderStyle['theme'][],
]

/**
 * 排版数值必须给区间：`z.number()` 在 zod 3 里照样接受负数、0 与 `Infinity`。
 * 这个 schema 不只校验 UI 偏好——它嵌在 `formatArtifactSchema.style` 里，而主进程会把
 * 解析出的 style 直接 `saveBookStyle` 落库，AI 返回或损坏的历史 artifact 一旦写入，
 * 这本书的阅读样式会永久不可读且难以自愈。区间比 UI 滑杆（字号 15–22、行距 1.5–2.4、
 * 段距 0.4–1.8，阅读器 +/- 允许 13–28）更宽松，不会误拒正常值。
 */
export const readerStyleSchema = z.object({
  fontFamily: z.enum(['serif', 'sans']),
  fontSize: z.number().min(10).max(40),
  lineHeight: z.number().min(1).max(4),
  paragraphSpacing: z.number().min(0).max(4),
  letterSpacing: z.number().min(0).max(2),
  fontWeight: z.number().min(300).max(600),
  indent: z.boolean(),
  theme: z.enum(READER_THEMES),
  maxWidth: z.number().min(520).max(980),
}) satisfies z.ZodType<ReaderStyle>

export const removedPartSchema = z.object({
  reason: z.string(),
  text: z.string(),
  verified: z.boolean(),
}) satisfies z.ZodType<RemovedPart>

/**
 * notes 端附加到 `NoteReport` 的元数据（Wave B）。`shared/types.ts` 的 `NoteReport`
 * 由其它代理维护、暂未声明这些字段；schema 显式声明后，DB 往返与撤销恢复不再剥离，
 * 主进程侧的读写断言（`electron/ai/notes.ts` 的 `NoteReportExtras`）与此保持同形。
 */
export interface NoteReportExtras {
  /** 读薄失败、句级截断回退的分块数。 */
  fallbackChunks?: number
  /** 审计补遗（B1.8）：拼好的补遗段落 + 结构化条目。 */
  auditSupplement?: { text: string; points: Array<{ section: string; point: string }> }
  /** 尾部超出回查前缀后已按窗补审。 */
  auditSupplemented?: boolean
  /** 尾部补审消耗的窗口数（费用预估按窗计入）。 */
  auditTailWindows?: number
}

export const noteReportSchema = z.object({
  originalChars: z.number(),
  condensedChars: z.number(),
  ratio: z.number(),
  sections: z.number(),
  cards: z.number(),
  divergences: z.number(),
  fidelityMissing: z.number(),
  omitted: z.number(),
  omittedItems: z.array(z.object({ text: z.string(), reason: z.string() })).optional(),
  durationMs: z.number(),
  mode: z.enum(['fast', 'standard', 'deep']).optional(),
  usage: z
    .object({ inputTokens: z.number(), outputTokens: z.number(), totalTokens: z.number() })
    .optional(),
  promptVersion: z.string().optional(),
  images: z.number().optional(),
  visionUsed: z.boolean().optional(),
  // `NoteReport` 里还有这两项：`z.object()` 默认剥离未知键，而 `satisfies z.ZodType<NoteReport>`
  // 对「缺少可选字段」不报错，漏写就会在 safeParse 后静默丢掉缓存命中与省下的 token 统计
  // （撤销笔记恢复会用剥离后的 report 覆盖 saveNoteReport）。
  cached: z.boolean().optional(),
  cachedTokens: z.number().optional(),
  // 覆盖审计的截断元数据同理：漏写会让缓存读回的 report 失去「尾部未审计」标记，
  // 消费方分不清「查过没漏」和「没查到尾部」。
  auditCoveredChars: z.number().optional(),
  auditTruncated: z.boolean().optional(),
  // Wave B（B1.8 遗留协调项）：notes 端随 report 持久化的补遗/回退/补审元数据。
  // `shared/types.ts` 的 `NoteReport` 由其它代理维护、暂未声明这些字段，
  // 这里以交叉类型显式放行（见 `NoteReportExtras`），漏写则 DB/缓存往返会把它们剥掉。
  fallbackChunks: z.number().int().nonnegative().optional(),
  auditSupplement: z
    .object({
      text: z.string(),
      points: z.array(z.object({ section: z.string(), point: z.string() })),
    })
    .optional(),
  auditSupplemented: z.boolean().optional(),
  auditTailWindows: z.number().int().nonnegative().optional(),
  degraded: z
    .array(
      z.object({
        stage: z.enum([
          'condense',
          'audit-fidelity',
          'audit-details',
          'extract-cards',
          'refilter-cards',
          'expand-cards',
        ]),
        failed: z.number(),
        total: z.number().optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
  model: z.string(),
  createdAt: z.string(),
}) satisfies z.ZodType<NoteReport & NoteReportExtras>

export const formatArtifactSchema = z.object({
  html: z.string().trim().min(1),
  removed: z.array(removedPartSchema),
  style: readerStyleSchema.optional(),
  note: z.string().optional(),
})

/**
 * 内容库里「这组笔记」的快照。
 *
 * 写入方有两种：历史回填写的是完整 Note，AI 生成后应用写的是还没落库的 GeneratedNote。
 * 校验按生成结果的形状来做（完整 Note 是它的超集），否则 AI 生成的内容永远过不了校验。
 */
export const notesArtifactSchema = z.object({
  notes: z.array(generatedNoteSchema).min(1),
  report: noteReportSchema.nullable().optional(),
})

export const feynmanArtifactSchema = z.object({
  explanation: z.string(),
  result: feynmanResultSchema,
})

export const composeArtifactSchema = z.object({ markdown: z.string() })
export const pdfPageArtifactSchema = z.object({ result: z.object({ markdown: z.string() }) })

/**
 * Wave B（Lab 截断标志落库）：`runLab` 产出的 `truncated/auditedChars` 经 artifact meta
 * 存盘，重开历史时由 `src/components/LabReport.tsx` 用本函数读回并展示。
 * `lab-artifacts.ts` 的 meta 收窄不在本轮改动域内，组件直接解析 `artifact.meta`
 * 后走这里归一化；非法片段整段视为无审计信息。
 */
export const labAuditMetaSchema = z.object({
  truncated: z.boolean().optional(),
  auditedChars: z.number().int().nonnegative().optional(),
})
export type LabAuditMeta = z.infer<typeof labAuditMetaSchema>

/** 从 artifact meta JSON（或已解析对象）里取审计截断标记；没有/非法返回 null。 */
export function parseLabAuditMeta(raw: string | Record<string, unknown> | null | undefined): LabAuditMeta | null {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.truncated !== true && record.truncated !== false) return null
  const parsed = labAuditMetaSchema.safeParse({
    truncated: record.truncated,
    ...(typeof record.auditedChars === 'number' && Number.isFinite(record.auditedChars)
      ? { auditedChars: Math.max(0, Math.floor(record.auditedChars)) }
      : {}),
  })
  return parsed.success ? parsed.data : null
}

/**
 * Wave B（xhs 覆盖审计游标化）：`auditXhsCoverage` 返回结构在
 * `shared/types.ts` 的 `XhsCoverageAudit` 之外附加的分页字段。续查入参 `cursor`
 * 需要 `shared/ipc-schemas.ts` 的 `xhsCoverageArgs` 增加
 * `cursor: z.number().int().min(0).optional()` 才能从渲染层透传（该文件由其它代理维护），
 * 主进程侧已按「缺省 = 0」实现，透传落地即端到端可用。
 */
export interface XhsCoverageAuditExtras {
  /** 本次实际送进模型的章节正文字符数。 */
  auditedChars: number
  /** 下一批应从不在这个下标的章节继续；null 表示全部审计完成。 */
  cursor: number | null
  /** 本次调用方交给审计的章节总数（整本书的总章数由 note 文案补充）。 */
  totalChapters: number
}

/** 续查游标的校验形状：供 ipc-schemas 侧引用，避免各处手写不一致。 */
export const xhsCoverageCursorSchema = z.number().int().min(0)

export const labMergeGroupsSchema = z.array(
  z.object({
    canonical: z.string(),
    tags: z.array(z.string()),
    reason: z.string(),
    noteCount: z.number(),
  }),
) satisfies z.ZodType<LabMergeGroup[]>

export const labDuplicatePairsSchema = z.array(
  z.object({
    keepId: z.string(),
    keepTitle: z.string(),
    keepBookTitle: z.string(),
    keepChapterId: z.string().nullable(),
    keepChapterTitle: z.string().nullable(),
    keepPreview: z.string(),
    mergeId: z.string(),
    mergeTitle: z.string(),
    mergeBookTitle: z.string(),
    mergeChapterId: z.string().nullable(),
    mergeChapterTitle: z.string().nullable(),
    mergePreview: z.string(),
    score: z.number(),
  }),
) satisfies z.ZodType<LabDuplicatePair[]>

