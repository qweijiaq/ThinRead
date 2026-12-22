import { z } from 'zod'
import { 
  MAX_AUTHOR,
  MAX_BASE_URL,
  MAX_BINARY_PAYLOAD,
  MAX_FILE_NAME,
  MAX_MODEL_NAME,
  MAX_NOTE_CONTENT,
  MAX_SEARCH_QUERY,
  MAX_SECRET,
  MAX_SESSION_QUESTION,
  MAX_SYNC_PASSPHRASE,
  MAX_TITLE,
  MAX_VOICE_NAME,
  chatTurnsSchema,
  contentKindSchema,
  httpUrlSchema,
  idSchema,
  optionalBool,
  optionalInt,
  optionalText,
  providerIdSchema,
  requestIdSchema,
  scopeNameSchema,
  snapshotNameSchema,
  toolNameSchema } from './ipc-schema-base.js'








import { noteKindSchema } from './schemas.js'
import { PUBLISH_PLATFORMS, READER_THEMES } from './types.js'
export const saveAudioArgs = z.tuple([
  z.string().min(1).max(MAX_BINARY_PAYLOAD, '音频数据无效。'),
  z.string().max(MAX_FILE_NAME),
])
export const saveImagesArgs = z.tuple([
  z
    .array(
      z.object({
        dataUrl: z.string().min(1).max(MAX_BINARY_PAYLOAD, '图片数据无效。'),
        name: optionalText(MAX_FILE_NAME),
      }),
    )
    .min(1, '图片列表无效。')
    .max(100, '一次最多保存 100 张图片。'),
  z.string().max(MAX_FILE_NAME).nullish(),
])

/**
 * 分享页插图：候选清单按书枚举（渲染层只有 bookId）。
 * `app:compress-images` 的入参是 `chapterId:sha256(src)[0:16]` 引用（见 `electron/image-compress.ts`），
 * 主进程按 id 回源查章节正文定位原图，渲染层不在 IPC 里往返搬运几 MB 的 data URL。
 * 批量上限同时约束单次压缩的最坏耗时（每张都要解码 + 降采样）。
 */
export const bookIllustrationsArgs = z.tuple([idSchema])
const illustrationRefSchema = z
  .string()
  .regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{16}$/, '图片引用无效。')
export const compressImagesArgs = z.tuple([
  z.array(illustrationRefSchema).min(1, '请至少选择一张图片。').max(60, '一次最多压缩 60 张图片。'),
  z.number().int().min(320).max(4096).nullish(),
  z.number().int().min(40).max(100).nullish(),
])

// —— AI 任务 / 模型 / 用量 ——

/** 任务 id 形如 `ai-notes:<uuid>` / `format:<uuid>`，不是裸 UUID，按字符串限长。 */
export const aiJobIdArgs = z.tuple([z.string().min(1).max(300)])
export const aiJobStateArgs = z.tuple([idSchema])
export const aiBookJobsArgs = z.tuple([idSchema])
/** 取消目标：chapterId/bookId 都是 UUID；渲染层不传时为 undefined（`null` 归一化掉，直接喂给 cancel* 函数）。 */
export const aiJobCancelArgs = z.tuple([
  z
    .object({
      chapterId: idSchema.optional(),
      bookId: idSchema.optional(),
    })
    .nullish()
    .transform((value) => value ?? undefined),
])
export const aiUsageArgs = z.tuple([optionalInt(1, 3_660)])
export const aiModelListArgs = z.tuple([
  z
    .object({
      provider: providerIdSchema.nullish().transform((value) => value ?? undefined),
      baseUrl: optionalText(MAX_BASE_URL),
      apiKey: optionalText(MAX_SECRET),
    })
    .nullish(),
])

// —— 书籍 / 章节 / 导入 ——

export const booksRenameArgs = z.tuple([
  idSchema,
  z.string().min(1).max(MAX_TITLE),
  z.string().max(MAX_AUTHOR).nullish(),
])
/** 与 `shared/types.ts` 的 `BookGenre` 联合保持一致（该类型没有导出常量数组）。 */
export const booksGenreArgs = z.tuple([
  idSchema,
  z.enum([
    'auto',
    'nonfiction',
    'history',
    'historical-fiction',
    'fiction',
    'detective',
    'biography',
    'myth',
    'other',
  ]),
])
export const bookChapterArgs = z.tuple([idSchema, idSchema])
export const renameChapterArgs = z.tuple([idSchema, z.string().min(1).max(MAX_TITLE)])
export const partsRenameArgs = z.tuple([
  idSchema,
  z.number().int().min(0).max(10_000),
  z.string().min(1).max(MAX_TITLE),
])
/** 阅读样式数值全部钳到可读区间：坏值会让正文不可读且永久落库。 */
export const readerStyleArgs = z.tuple([
  idSchema,
  z.object({
    fontFamily: z.enum(['serif', 'sans']),
    fontSize: z.number().finite().min(8).max(96),
    lineHeight: z.number().finite().min(1).max(4),
    paragraphSpacing: z.number().finite().min(0).max(10),
    letterSpacing: z.number().finite().min(-2).max(10),
    fontWeight: z.number().finite().min(100).max(900),
    indent: z.boolean(),
    theme: z.enum(READER_THEMES),
    maxWidth: z.number().finite().min(240).max(4_000),
  }),
])
/** 与 `ImportBookOptions`（shared/types.ts）逐字段对应；页码范围是 "1-20,25" 式短串。 */
const importBookOptionsObject = z.object({
  skipReferences: optionalBool(),
  deepPdf: optionalBool(),
  visionPdf: optionalBool(),
  visionPdfMaintainFormat: optionalBool(),
  visionPdfPages: optionalText(200),
  visionPdfStructure: optionalBool(),
})
export const importBookOptionsArgs = z.tuple([importBookOptionsObject.nullish()])
/**
 * 拖拽导入：路径由 preload 用 `webUtils.getPathForFile` 解析后传入，渲染层无法伪造
 * （它只能传自己真拿到手的 `File`）。
 */
export const importDroppedBookArgs = z.tuple([
  importBookOptionsObject.extend({ path: z.string().min(1).max(4_096) }),
])
export const importUrlArgs = z.tuple([
  httpUrlSchema,
  z
    .object({
      skipReferences: optionalBool(),
    })
    .nullish(),
])
export const highlightImportOptionsArgs = z.tuple([
  z.object({ mergeExisting: optionalBool() }).nullish(),
])
export const ocrImportOptionsArgs = z.tuple([
  z
    .object({
      startPage: optionalInt(1, 200_000),
      endPage: optionalInt(1, 200_000),
    })
    .nullish(),
])
export const readwiseTestArgs = z.tuple([z.string().max(MAX_SECRET).nullish()])
/** `chapters:flags` 的批量开关：条数钳到章数量级，kind/来源枚举与 types.ts 对齐。 */
export const chapterFlagsArgs = z.tuple([
  z
    .array(
      z.object({
        chapterId: idSchema,
        hidden: z.boolean(),
        kind: z
          .enum(['content', 'front', 'nav', 'cover', 'copyright', 'ad', 'index', 'unknown'])
          .nullish()
          .transform((value) => value ?? undefined),
        reason: z.string().max(500).nullish(),
        classifiedBy: z
          .enum(['heuristic', 'ai', 'user'])
          .nullish()
          .transform((value) => value ?? undefined),
      }),
    )
    .max(5_000, '一次最多处理 5000 章'),
])

// —— 阅读进度 / 计划 / 书签 / 标记 ——

export const readingPageSaveArgs = z.tuple([
  idSchema,
  idSchema,
  z.number().int().min(1).max(200_000),
])
/** 阅读统计合并：天数/书目数钳到合理规模，秒数按单日 24 小时封顶。 */
export const readingStatsMergeArgs = z.tuple([
  z
    .object({
      total: z.number().finite().min(0).max(1_000_000_000_000),
      days: z.record(z.string().max(40), z.number().finite().min(0).max(86_400)),
      books: z.record(z.string().max(200), z.number().finite().min(0).max(1_000_000_000)),
    })
    .superRefine((value, ctx) => {
      if (Object.keys(value.days).length > 5_000) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '统计天数过多' })
      }
      if (Object.keys(value.books).length > 5_000) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '统计书目过多' })
      }
    }),
])
export const readingStatsRecordArgs = z.tuple([
  z.string().min(1).max(40),
  z.number().finite().min(0).max(86_400),
  idSchema.nullish(),
])
export const readingPlanSaveArgs = z.tuple([
  z.object({
    bookId: idSchema,
    startDate: z.string().min(1).max(20),
    dailyMinutes: z.number().int().min(1).max(1_440),
    days: z
      .array(
        z.object({
          date: z.string().min(1).max(20),
          chapterIds: z.array(idSchema).max(2_000),
          chars: z.number().int().min(0).max(10_000_000),
        }),
      )
      .max(3_650, '计划天数过多'),
    done: z.array(z.string().max(60)).max(3_650),
  }),
])
export const weeklySaveArgs = z.tuple([
  z.object({
    week: z.string().min(1).max(40),
    title: z.string().max(MAX_TITLE),
    content: z.string().max(MAX_NOTE_CONTENT, '周复盘超过 20 万字上限'),
  }),
])
export const preferencesSaveArgs = z.tuple([
  z.object({
    autoNext: optionalBool(),
    dailyGoal: optionalInt(0, 100_000),
  }),
])
export const bookmarkDraftArgs = z.tuple([
  z.object({
    bookId: idSchema,
    chapterId: idSchema,
    scrollRatio: z.number().finite().min(0).max(1),
    scrollTop: z.number().finite().min(0),
    page: z.number().int().min(1).max(200_000).nullish(),
    label: optionalText(MAX_TITLE),
    quote: z.string().max(20_000).nullish(),
  }),
])
export const markCreateArgs = z.tuple([
  z.object({
    chapterId: idSchema,
    quote: z.string().min(1).max(50_000),
    style: z.enum(['highlight', 'underline', 'strikethrough']),
    startOffset: z.number().int().nonnegative().optional(),
  }),
])

// —— 搜索 / 笔记库 / 内容库 ——

export const searchArgs = z.tuple([z.string().max(MAX_SEARCH_QUERY, '搜索词过长')])
export const libraryTagsArgs = z.tuple([idSchema.nullish()])
/** 笔记库筛选器：与 `LibraryFilter`（shared/types.ts）同构，分页参数 clamp。 */
export const libraryFilterArgs = z.tuple([
  z
    .object({
      bookId: idSchema.nullish(),
      tag: z.string().max(80).nullish(),
      untagged: optionalBool(),
      kind: noteKindSchema.nullish(),
      query: optionalText(500),
      audit: z.enum(['unverified', 'noQuote', 'edited']).nullish(),
      ids: z.array(idSchema).max(10_000).nullish().transform((value) => value ?? undefined),
      limit: optionalInt(1, 10_000),
      offset: optionalInt(0, 1_000_000),
      sort: z
        .enum(['updated', 'created', 'title', 'book'])
        .nullish()
        .transform((value) => value ?? undefined),
    })
    .nullish(),
])
/** 内容库筛选器：ids 是主进程内部注入的搜索命中集（内容为 UUID，但按字符串限长即可）。 */
export const contentFilterArgs = z.tuple([
  z
    .object({
      query: optionalText(500),
      kind: contentKindSchema.nullish().transform((value) => value ?? undefined),
      tool: optionalText(80),
      bookId: idSchema.nullish().transform((value) => value ?? undefined),
      chapterId: idSchema.nullish().transform((value) => value ?? undefined),
      favorite: optionalBool(),
      status: z
        .enum(['active', 'draft', 'adopted', 'archived', 'deleted', 'all'])
        .nullish()
        .transform((value) => value ?? undefined),
      limit: optionalInt(1, 5_000),
      offset: optionalInt(0, 1_000_000),
      ids: z.array(z.string().max(200)).max(10_000).nullish().transform((value) => value ?? undefined),
    })
    .nullish(),
])
export const contentApplyArgs = z.tuple([idSchema, z.enum(['note', 'source', 'current'])])
export const contentFavoriteArgs = z.tuple([idSchema, z.boolean()])
export const contentStatusArgs = z.tuple([idSchema, z.enum(['draft', 'adopted', 'archived', 'deleted'])])
export const contentVersionsArgs = z.tuple([toolNameSchema, scopeNameSchema])
/** 撤销令牌是主进程发的 UUID，按字符串限长回传即可。 */
export const contentUndoArgs = z.tuple([z.string().min(1).max(200)])

// —— 发表追踪（台账） ——

/** 平台取值来自 `shared/types.ts` 的 `PUBLISH_PLATFORMS`，不在这里重抄一遍。 */
export const publishPlatformSchema = z.enum(PUBLISH_PLATFORMS)

const MAX_PUBLISH_NOTE = 500
const MAX_PUBLISH_URL = 2_048
const MAX_PUBLISH_PLATFORM_CUSTOM = 80

/**
 * 台账日期：`YYYY-MM-DD`，容忍带时间的 ISO 串（主进程再归一化成日历日）。
 *
 * 正则只挡形状，`2026-13-40` 这种形状合法但日历上不存在的值必须一起拒掉：
 * 它会原样写进 `published_at`，之后「逾期」判定和排序都按这个假日期算，徽标永远不正确。
 */
export const publishDateSchema = z
  .string()
  .min(8, '日期格式不正确')
  .max(40, '日期格式不正确')
  .regex(
    /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?)?$/,
    '日期格式不正确',
  )
  .refine((value) => !Number.isNaN(new Date(value).getTime()), '日期不存在于日历上')

/** 可空短文本：把渲染层透传的 `null`/空串统一成 `null`，主进程拿到的只有「有值」和「没值」两种。 */
const nullableText = (max: number, message: string) =>
  z
    .string()
    .max(max, message)
    .trim()
    .nullish()
    .transform((value) => (value && value.length > 0 ? value : null))

/**
 * 补丁用的可空短文本：`undefined` 必须原样留下（主进程据此「不改这个字段」），
 * `null` 与空串才表示清空。与 `nullableText` 的区别只在这一档：把两者混成一个 helper
 * 会让「只改备注」的请求顺手把链接清成 null。
 */
const patchableText = (max: number, message: string) =>
  z
    .string()
    .max(max, message)
    .trim()
    .nullish()
    .transform((value) => (value === undefined ? undefined : value && value.length > 0 ? value : null))

/** 只允许 http/https：不做网络请求，也不放行 `file:` / `javascript:` 这类会被渲染层当链接用的 scheme。 */
const publishUrlSchema = nullableText(MAX_PUBLISH_URL, '链接过长').refine(
  (value) => value === null || /^https?:\/\/\S+$/i.test(value),
  '只支持 http / https 链接',
)

const patchUrlSchema = patchableText(MAX_PUBLISH_URL, '链接过长').refine(
  (value) => value === undefined || value === null || /^https?:\/\/\S+$/i.test(value),
  '只支持 http / https 链接',
)

const publishPlatformCustomSchema = nullableText(MAX_PUBLISH_PLATFORM_CUSTOM, '平台名过长')
const publishNoteSchema = nullableText(MAX_PUBLISH_NOTE, '备注过长')

export const publicationsListArgs = z.tuple([idSchema.nullish()])

export const publicationsForBookArgs = z.tuple([idSchema])

export const publicationCreateArgs = z.tuple([
  z
    .object({
      contentId: idSchema,
      platform: publishPlatformSchema,
      platformCustom: publishPlatformCustomSchema,
      url: publishUrlSchema,
      publishedAt: publishDateSchema,
      note: publishNoteSchema,
    })
    .superRefine((value, ctx) => {
      if (value.platform === 'other' && !value.platformCustom) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '选「其他」时要填平台名' })
      }
    }),
])

/**
 * 更新补丁：缺省字段表示「不改」（主进程回填原值），`null` 表示清空。
 * 只有 patch 里出现 platform 时才复查「其他必须有自填名」——把记录改成非「其他」时
 * 不该因为原记录留着的自定义名而失败，改成「其他」时则必须一起给出名字。
 */
export const publicationUpdateArgs = z.tuple([
  idSchema,
  z
    .object({
      platform: publishPlatformSchema.optional(),
      platformCustom: patchableText(MAX_PUBLISH_PLATFORM_CUSTOM, '平台名过长').optional(),
      url: patchUrlSchema.optional(),
      publishedAt: publishDateSchema.optional(),
      note: patchableText(MAX_PUBLISH_NOTE, '备注过长').optional(),
    })
    .superRefine((value, ctx) => {
      if (value.platform === 'other' && !value.platformCustom) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '选「其他」时要填平台名' })
      }
    }),
])

export const contentSeriesSetArgs = z.tuple([
  idSchema,
  z
    .number()
    .int()
    .min(1, '连载序号至少是 1')
    .max(100_000, '连载序号过大')
    .nullish()
    .transform((value) => value ?? null),
  publishDateSchema.nullish().transform((value) => value ?? null),
])

export const notesListArgs = z.tuple([idSchema, idSchema.nullish()])
export const notesRelatedArgs = z.tuple([
  idSchema,
  z.array(z.string().max(80)).max(100),
  optionalText(MAX_SEARCH_QUERY),
])
export const notesCompareArgs = z.tuple([
  z.object({
    chapterId: idSchema,
    // 允许空串透传给 handler：那里给出「请填写对比模型 ID。」这类可操作文案。
    model: z.string().max(MAX_MODEL_NAME),
  }),
])

// —— 实验台 / 导师 / 成书 / 分享 ——

/** `LabRequest.tool` 是 LabToolId 联合；主进程按注册表分发，非法 tool 会在 runLab 里报错，这里只收敛类型与长度。 */
export const labRequestArgs = z.object({
  tool: z.string().min(1).max(60),
  bookIds: z.array(idSchema).max(50).nullish().transform((value) => value ?? undefined),
  chapterId: optionalText(200),
  question: optionalText(MAX_SESSION_QUESTION),
  text: optionalText(200_000),
})
export const labRunArgs = z.tuple([labRequestArgs])
export const labChatStreamArgs = z.tuple([labRequestArgs, chatTurnsSchema, requestIdSchema])
export const labMarginNoteArgs = z.tuple([idSchema, z.string().min(1).max(50_000)])
export const labQuizArgs = z.tuple([idSchema])
export const labQuizCheckArgs = z.tuple([
  idSchema,
  z.string().min(1).max(MAX_SESSION_QUESTION),
  z.string().max(MAX_SESSION_QUESTION),
])
export const labMergeTagsArgs = z.tuple([
  z.array(z.string().max(80)).min(1, '至少选择一个标签').max(200),
  z.string().min(1).max(80),
])
export const labMergeNotesArgs = z.tuple([idSchema, idSchema])
export const labArtifactGetArgs = z.tuple([toolNameSchema, z.string().max(200).optional()])
export const labArtifactListArgs = z.tuple([toolNameSchema, optionalInt(1, 500)])
export const labPdfPageArgs = z.tuple([idSchema, z.number().int().min(1).max(200_000)])

// —— 播客升级（v0.3）：整本书播客化 + 段级重做 ——

/** 对白轮次行（`A：…` / `B：…`）：段级重做只回传相邻轮次，单行长度与脚本一致收敛。 */
const podcastTurnLine = z.string().min(1).max(4_000)
export const podcastBookStartArgs = z.tuple([
  z.object({
    bookId: idSchema,
    mode: z.enum(['script', 'script-audio']).nullish().transform((value) => value ?? undefined),
    /** true 时忽略既有脚本缓存，逐章重新生成。 */
    refresh: z.boolean().nullish().transform((value) => value ?? undefined),
  }),
])
export const podcastBookRunIdArgs = z.tuple([z.string().min(1).max(80)])
export const podcastAudioExportArgs = z.tuple([
  z.object({
    runId: z.string().min(1).max(80),
    /** `'book'` 打包整本；其余为章节 id，导出该集。 */
    target: z.string().min(1).max(200),
  }),
])
export const podcastSegmentRegenArgs = z.tuple([
  z.object({
    chapterId: idSchema,
    speaker: z.enum(['A', 'B']),
    current: z.string().max(4_000),
    before: z.array(podcastTurnLine).max(6),
    after: z.array(podcastTurnLine).max(6),
  }),
])

export const tutorAskStreamArgs = z.tuple([
  idSchema,
  z.string().min(1, '问题不能为空').max(MAX_SESSION_QUESTION, '问题过长'),
  chatTurnsSchema,
  z.enum(['answer', 'socratic']),
  requestIdSchema,
])
export const tutorEvaluateArgs = z.tuple([idSchema, z.string().min(1).max(MAX_NOTE_CONTENT)])
export const tutorEvaluateStreamArgs = z.tuple([
  idSchema,
  z.string().min(1).max(MAX_NOTE_CONTENT),
  requestIdSchema,
])
export const readerSummaryArgs = z.tuple([
  z.object({
    chapterId: idSchema,
    // 不用 `.int()`：渲染层偶有浮点时长，handler 自己会 round + clamp。
    minutes: z.number().finite().min(0).max(1_440),
  }),
])
export const shareCopyArgs = z.tuple([
  z.object({
    title: optionalText(500),
    body: z.string().min(1).max(50_000),
    kind: optionalText(50),
  }),
])
export const xhsCoverageArgs = z.tuple([
  z.object({
    bookId: idSchema,
    chapterId: idSchema.nullish(),
    cards: z
      .array(
        z.object({
          title: z.string().max(MAX_TITLE),
          content: z.string().max(MAX_NOTE_CONTENT),
          // `XhsCoverageCard.chapterTitle` 要求 `string | null`，缺省归一化为 null。
          chapterTitle: z.string().max(MAX_TITLE).nullish().transform((value) => value ?? null),
        }),
      )
      .max(200, '一次最多检查 200 张卡片'),
  }),
])
export const bookComposeCompareArgs = z.tuple([
  z.object({
    bookId: idSchema,
    // 同 notesCompareArgs：空模型 ID 由 handler 给出可读提示。
    model: z.string().max(MAX_MODEL_NAME),
    options: z
      .object({
        length: z.enum(['tight', 'full']).optional(),
        voice: z.enum(['calm', 'personal', 'sharp']).optional(),
      })
      .nullish(),
  }),
])
/** fullText 由主进程再截到 20 万字；边界先给 2 倍余量，防失控字符串。 */
export const composeRewriteSectionArgs = z.tuple([
  z.object({
    bookId: idSchema,
    fullText: z.string().max(400_000),
    start: z.number().int().min(0).max(400_000),
    end: z.number().int().min(0).max(400_000),
  }),
])
export const ttsSynthesizeArgs = z.tuple([
  z.object({
    // 合成业务层自带 2000 字分段约束；边界只挡失控大段。
    text: z.string().min(1).max(100_000),
    // 空串是合法值：`tts.ts` 按 `voice || config.voiceA` 回落到默认音色。
    voice: z.string().max(MAX_VOICE_NAME),
  }),
])

// —— 备份 / 同步 ——

/** 备份 id 会拼进 `backups/` 路径：与 `backup.ts` 的 `archivePathFor` 正则保持一致。 */
export const backupIdArgs = z.tuple([
  z.string().regex(/^backup-[A-Za-z0-9-]+$/, '备份编号无效。'),
])
export const syncSnapshotNameArgs = z.tuple([snapshotNameSchema])
export const syncPushArgs = z.tuple([z.string().max(MAX_SYNC_PASSPHRASE).nullish()])
export const syncSnapshotArgs = z.tuple([
  snapshotNameSchema,
  z.string().max(MAX_SYNC_PASSPHRASE).nullish(),
])
const syncMergePolicySchema = z.enum(['newest', 'local', 'remote'])
export const syncMergeArgs = z.tuple([
  snapshotNameSchema,
  z.string().max(MAX_SYNC_PASSPHRASE).nullish(),
  syncMergePolicySchema.optional(),
])
