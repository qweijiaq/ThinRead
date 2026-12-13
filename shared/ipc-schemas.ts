import { z } from 'zod'

import { BOOK_SHELF_STATUSES, NOTE_KINDS, PDF_ANNOTATION_COLORS, PUBLISH_PLATFORMS, READER_THEMES } from './types.js'

/**
 * IPC 边界校验。渲染层是可被攻破的，主进程不能假设参数形状正确。
 * 只覆盖会拼路径、写库或接收大段文本的通道；其余通道沿用现有的轻量检查。
 *
 * 枚举取值一律从 `shared/types.ts` 的常量数组派生（不在本文件重抄一遍）：手抄的联合一旦
 * 与类型漂移，表现是主进程用「参数无效」拒绝合法操作（切书架状态、保存标注直接报错），
 * 而且没有任何编译期提示。
 *
 * **可选对象参数一律用 `.nullish()`（不用 `.optional()`）**：渲染层把重试队列 / 持久化状态里
 * 的 `options ?? null` 直接透传是很自然的写法，而 `z.object(...).optional()` 会拒绝 `null`，
 * 通道表现为「参数无效」而不是「按默认值执行」——跨进程契约里最难定位的一类失败。
 * 主进程侧对应地用 `options?.field` 取值。
 */

export const idSchema = z.string().uuid('需要合法的 UUID')
export const noteKindSchema = z.enum(NOTE_KINDS)
export const contentKindSchema = z.enum([
  'report',
  'chat',
  'quiz',
  'notes',
  'format',
  'compose',
  'suggestion',
  'pdf',
  'graph',
  'other',
])

const MAX_TITLE = 300
const MAX_AUTHOR = 200
const MAX_NOTE_CONTENT = 200_000
const MAX_IMPORT_TEXT = 10_000_000
const MAX_ARTIFACT_CONTENT = 5_000_000
const MAX_SAVE_CONTENT = 20_000_000

export const idArgs = z.tuple([idSchema])

export const bookIdArgs = z.tuple([idSchema])

export const pdfAnnotationsArgs = z.tuple([idSchema, z.number().int().min(1).max(200_000)])

const pdfAnnotationColor = z.enum(PDF_ANNOTATION_COLORS)

export const pdfAnnotationSaveArgs = z.tuple([
  z.object({
    bookId: idSchema,
    page: z.number().int().min(1).max(200_000),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0).max(1),
    height: z.number().min(0).max(1),
    note: z.string().max(10_000).optional(),
    color: pdfAnnotationColor.optional(),
  }),
])

export const pdfAnnotationUpdateArgs = z.tuple([
  idSchema,
  z.object({
    note: z.string().max(10_000).optional(),
    color: pdfAnnotationColor.optional(),
  }),
])

export const bookShelfStatusArgs = z.tuple([idSchema, z.enum(BOOK_SHELF_STATUSES)])

export const chapterIdArgs = z.tuple([idSchema])

/**
 * 阅读位置在滚动时高频写库（渲染层去抖 350ms）：缺字段原来会被 `String(undefined)`
 * 写成 `"undefined"`，`NaN` 会原样进 SQLite，那条阅读位置之后再也恢复不了。
 * 边界上按 `saveReadingPosition` 的实际契约收敛取值（比例钳在 0–1，页码为正整数）。
 */
export const readingPositionArgs = z.tuple([
  z.object({
    bookId: idSchema,
    chapterId: idSchema,
    scrollRatio: z.number().finite().min(0).max(1),
    scrollTop: z.number().finite().min(0),
    page: z.number().int().min(1).max(200_000).nullish(),
  }),
])

export const chapterIdsArgs = z.tuple([
  z.array(idSchema).min(1, '至少选择一章').max(2_000, '一次最多处理 2000 章'),
])

export const chapterFormatArgs = z.tuple([
  idSchema,
  z.string().max(4_000).optional(),
  z.object({ skipReferences: z.boolean().optional(), deepPdf: z.boolean().optional() }).nullish(),
])

export const bookFormatArgs = z.tuple([
  idSchema,
  z
    .object({
      onlyMissing: z.boolean().optional(),
      chapterIds: z.array(idSchema).min(1, '至少选择一章').max(2_000, '一次最多处理 2000 章').optional(),
      skipReferences: z.boolean().optional(),
    })
    .nullish(),
])

export const notesGenerateArgs = z.tuple([
  idSchema,
  z.object({ fresh: z.boolean().optional() }).nullish(),
])

export const bookGenerateArgs = z.tuple([
  idSchema,
  z
    .object({
      onlyMissing: z.boolean().optional(),
      chapterIds: z.array(idSchema).min(1, '至少选择一章').max(2_000, '一次最多处理 2000 章').optional(),
    })
    .nullish(),
])

export const bookTranslateArgs = z.tuple([
  idSchema,
  z
    .object({
      force: z.boolean().optional(),
      onlyMissing: z.boolean().optional(),
      chapterIds: z.array(idSchema).min(1, '至少选择一章').max(2_000, '一次最多处理 2000 章').optional(),
    })
    .nullish(),
])

export const bookComposeArgs = z.tuple([
  idSchema,
  z
    .object({
      length: z.enum(['tight', 'full']).optional(),
      voice: z.enum(['calm', 'personal', 'sharp']).optional(),
    })
    .nullish(),
])

export const noteIdArgs = z.tuple([idSchema])

/**
 * 图片理解会把 `imageSrc` 原样塞进付费视觉模型的请求体，所以边界上就要求它是
 * 本地图片 data URL：MIME 白名单 + base64 字符集，而不是任意 8MB 文本。
 * 与 `electron/image-understanding.ts` 的 `dataUrlParts()` 保持同一形态。
 */
const IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[A-Za-z0-9+/\r\n]+={0,2}$/i

export const chapterUnderstandImageArgs = z.tuple([
  idSchema,
  z.string().max(8_000_000, '图片过大，无法发送给视觉模型').regex(IMAGE_DATA_URL, '需要 data:image/...;base64 的本地图片'),
])

export const chapterApplyCodeFixArgs = z.tuple([
  idSchema,
  z.string().min(1).max(30_000),
  z.string().min(1).max(60_000),
])

export const chapterCodeAssistArgs = z.tuple([
  idSchema,
  z.string().min(1).max(30_000),
  z.enum(['review', 'explain', 'fix']),
  z.string().max(40).optional(),
])

export const chapterSaveContentArgs = z.tuple([idSchema, z.string().min(1).max(5_000_000)])

export const bookReparseArgs = z.tuple([
  idSchema,
  z.object({ skipReferences: z.boolean().optional(), deepPdf: z.boolean().optional() }).nullish(),
])

export const mergeBooksArgs = z.tuple([
  z.array(idSchema).min(2, '至少选择两本书').max(100, '一次最多合并 100 本书'),
  z.string().max(MAX_TITLE).optional(),
  z.string().max(MAX_AUTHOR).optional(),
])

export const splitBookArgs = z.tuple([idSchema, idSchema, z.string().max(MAX_TITLE).optional()])

export const textImportArgs = z.tuple([
  z.object({
    title: z.string().max(MAX_TITLE).optional(),
    author: z.string().max(MAX_AUTHOR).optional(),
    text: z.string().max(MAX_IMPORT_TEXT, '正文超过 1000 万字上限'),
  }),
])

export const noteDraftArgs = z.tuple([
  z.object({
    bookId: idSchema,
    chapterId: idSchema.nullish(),
    kind: noteKindSchema,
    title: z.string().max(MAX_TITLE).optional(),
    content: z.string().max(MAX_NOTE_CONTENT, '笔记超过 20 万字上限'),
    quote: z.string().max(20_000).nullish(),
    tags: z.array(z.string().max(80)).max(50).optional(),
  }),
])

export const notePatchArgs = z.tuple([
  idSchema,
  z.object({
    title: z.string().max(MAX_TITLE).optional(),
    content: z.string().max(MAX_NOTE_CONTENT, '笔记超过 20 万字上限').optional(),
    quote: z.string().max(20_000).nullish(),
    tags: z.array(z.string().max(80)).max(50).optional(),
    kind: noteKindSchema.optional(),
  }),
])

export const labArtifactArgs = z.tuple([
  z.object({
    tool: z.string().min(1).max(80),
    scope: z.string().min(1).max(200),
    title: z.string().max(MAX_TITLE),
    content: z.string().max(MAX_ARTIFACT_CONTENT, '生成内容超过 500 万字上限'),
    meta: z.string().max(MAX_ARTIFACT_CONTENT).nullish(),
    kind: contentKindSchema.optional(),
    bookId: idSchema.nullish(),
    chapterId: idSchema.nullish(),
  }),
])

/** `lab:artifact-update` 只允许改标题/正文/元数据，长度上限与 save 保持一致。 */
export const labArtifactUpdateArgs = z.tuple([
  idSchema,
  z.object({
    title: z.string().max(MAX_TITLE).optional(),
    content: z.string().max(MAX_ARTIFACT_CONTENT, '生成内容超过 500 万字上限').optional(),
    meta: z.string().max(MAX_ARTIFACT_CONTENT).nullish(),
  }),
])

/**
 * 建议文件名：会原样进入 `dialog.showSaveDialog` 的 `defaultPath`。
 *
 * 各个 handler 目前各自用 `path.basename()` 兜底，但那是每个通道都要记得写一遍的约定：
 * 以后新增通道漏掉，用户输入就会直接拼进路径。边界上先净化一次，schema 层就是唯一入口：
 * 1. 路径分隔符（`/`、`\`）换空格——`path.basename()` 只认当前平台的写法，`..\\` 在
 *    POSIX 上不是分隔符，靠它兜不住；
 * 2. 控制字符（含 `\u0000`、`\n`）换空格：NUL 会让 `showSaveDialog` / `fs.writeFile`
 *    直接抛 `ERR_INVALID_ARG_VALUE`，用户只看到「导出失败」；
 * 3. 折叠空白并 trim，净化后为空则拒绝——空串原本靠 handler 的默认名兜底，现在显式化为
 *    边界报错（渲染层所有调用点都传非空名，不会命中）。
 */
const suggestedFileNameSchema = z
  .string()
  .max(MAX_TITLE)
  .transform((value) => value.replace(/[\u0000-\u001f\u007f\\/]/g, ' ').replace(/\s+/g, ' ').trim())
  .refine((value) => value.length > 0, '文件名不能为空')

export const saveTextArgs = z.tuple([
  suggestedFileNameSchema,
  z.string().max(MAX_SAVE_CONTENT, '导出内容超过 2000 万字上限'),
])

export const saveTextFileArgs = z.tuple([
  suggestedFileNameSchema,
  z.string().max(MAX_SAVE_CONTENT, '导出内容超过 2000 万字上限'),
  z.enum(['bib', 'ris', 'txt']),
])

/**
 * 整章音频导出的分段 Buffer 直写（`app:stage-audio-chunk`）：渲染层把编码结果按分片追加进
 * 主进程暂存文件，保存时 `app:save-audio` 认 `staged:<token>:<ext>` 引用并从暂存目录拷贝——
 * 取代整章音频的 base64 往返（大书导出时是 GB 级字符串拷贝）。上限与
 * `src/lib/audio-export.ts` 的分片大小保持一致，超大分片说明调用方没走分段路径。
 */
export const MAX_AUDIO_STAGE_CHUNK = 2_000_000
/** 暂存文件名由 token 拼出，必须锁死为渲染层 crypto.randomUUID() 的 UUIDv4 形态，杜绝路径穿越。 */
export const audioStageTokenSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
export const audioStageExtSchema = z.enum(['wav', 'mp3'])
/** 单个暂存音频的总量上限：45 分钟 24kHz 单声道 WAV ≈ 130MB，留足余量但仍拒绝失控写入。 */
export const MAX_STAGED_AUDIO_BYTES = 500_000_000
export const stageAudioChunkArgs = z.tuple([
  audioStageTokenSchema,
  audioStageExtSchema,
  z
    .instanceof(Uint8Array)
    .refine((chunk) => chunk.byteLength > 0 && chunk.byteLength <= MAX_AUDIO_STAGE_CHUNK, '音频分片无效'),
])

/** 与服务商预设保持一致；枚举外的 provider 会让后续所有 AI 调用带着坏配置执行。 */
export const providerIdSchema = z.enum([
  'demo',
  'anthropic',
  'openai',
  'deepseek',
  'zhipu',
  'moonshot',
  'alibaba',
  'openrouter',
  'opencode',
  'opencode-go',
  'opendesign',
  'ollama',
  'lmstudio',
])

const MAX_BASE_URL = 2_000
const MAX_MODEL_NAME = 200
const MAX_SECRET = 10_000
const MAX_VOICE_NAME = 200
/** 与 `sync.ts` 的快照加密口令上限对齐，避免各处硬编码不同的魔法数字。 */
export const MAX_SYNC_PASSPHRASE = 200

const modelPriceSchema = z.object({
  inputPerMTokens: z.number().min(0).max(1_000_000),
  outputPerMTokens: z.number().min(0).max(1_000_000),
})

/**
 * `settings:save` 的入参。缺失/类型不符的必填字段会让主进程里的 `patch.baseUrl.trim()`
 * 直接抛 TypeError，所以边界上先收敛类型；多余字段由 zod 丢弃。
 */
export const settingsPatchArgs = z.tuple([
  z.object({
    provider: providerIdSchema,
    baseUrl: z.string().max(MAX_BASE_URL),
    model: z.string().max(MAX_MODEL_NAME),
    apiKey: z.string().max(MAX_SECRET).optional(),
    generationMode: z.enum(['fast', 'standard', 'deep']).optional(),
    notesLanguage: z.enum(['zh', 'source']).optional(),
    visionMode: z.enum(['auto', 'always', 'off']).optional(),
    notesModel: z.string().max(MAX_MODEL_NAME).optional(),
    composeModel: z.string().max(MAX_MODEL_NAME).optional(),
    labModel: z.string().max(MAX_MODEL_NAME).optional(),
    aiPricing: z.record(modelPriceSchema).optional(),
    aiBudgetEnabled: z.boolean().optional(),
    aiBudgetMonthlyCny: z.number().min(0).max(10_000_000).optional(),
    readwiseToken: z.string().max(MAX_SECRET).optional(),
    qwenTtsBaseUrl: z.string().max(MAX_BASE_URL).optional(),
    qwenTtsModel: z.string().max(MAX_MODEL_NAME).optional(),
    qwenTtsVoiceA: z.string().max(MAX_VOICE_NAME).optional(),
    qwenTtsVoiceB: z.string().max(MAX_VOICE_NAME).optional(),
    qwenTtsVoiceEn: z.string().max(MAX_VOICE_NAME).optional(),
    qwenTtsPricePerK: z.number().min(0).max(1_000_000).optional(),
    qwenTtsVoices: z.array(z.string().max(MAX_VOICE_NAME)).max(200).optional(),
    qwenTtsKey: z.string().max(MAX_SECRET).optional(),
  }),
])

const httpUrlSchema = z
  .string()
  .min(1)
  .max(MAX_BASE_URL)
  .refine((value) => /^https?:\/\//i.test(value.trim()), '只支持 http / https 地址')

export const opdsAuthArgs = z
  .object({
    username: z.string().max(200).optional(),
    password: z.string().max(MAX_SECRET).optional(),
  })
  .optional()

export const opdsListArgs = z.tuple([httpUrlSchema.nullish(), opdsAuthArgs])

export const opdsEntryArgs = z.tuple([
  z.object({
    title: z.string().max(MAX_TITLE),
    author: z.string().max(MAX_AUTHOR),
    // '其他' 的条目在 listOpds 里已被过滤，能传到导入的只有这两种。
    format: z.enum(['EPUB', 'PDF']),
    url: httpUrlSchema,
    origin: z.string().max(MAX_BASE_URL).optional(),
  }),
  opdsAuthArgs,
])

export const webdavSaveArgs = z.tuple([
  z.object({
    url: httpUrlSchema,
    username: z.string().max(200),
    password: z.string().max(MAX_SECRET).optional(),
    remotePath: z.string().max(1_000).optional(),
    autoPushDaily: z.boolean().optional(),
    checkOnStartup: z.boolean().optional(),
  }),
])

/** WebDAV 系列通道的口令：非字符串一律拒绝，避免「以为加密、实际推了明文」。 */
export const syncPassphraseArgs = z.tuple([z.string().max(MAX_SYNC_PASSPHRASE).optional()])

/**
 * ---------------------------------------------------------------------------
 * 第二阶段清偿（审计项 J）：把 baseline 里剩余的 114 个存量通道全部收进显式 schema。
 * ---------------------------------------------------------------------------
 *
 * 通用约定（与文件前半段一致）：
 *   - 字符串一律有上限；数组一律有 max items；嵌套对象逐字段约束；
 *   - 目标 TS 类型里「不允许 null 的可选字段」（如 `query?: string`）用
 *     `optionalText()/optionalInt()/optionalBool()`：`.nullish()` 先把渲染层透传的
 *     `null` 归一化掉（跨进程契约里 null/undefined 常混用），再 transform 回
 *     `T | undefined`，parse 结果才能直接喂给既有函数签名；
 *   - 类型本身允许 null 的字段保持 `.nullish()`，让 handler 用 `x ?? 默认值` 取值。
 */

const MAX_SEARCH_QUERY = 1_000
const MAX_SESSION_QUESTION = 20_000
const MAX_CHAT_TURN_CONTENT = 200_000
const MAX_CHAT_HISTORY_TURNS = 50
const MAX_REQUEST_ID = 80
const MAX_CLIPBOARD_TEXT = 5_000_000
/** 图片 data URL / 二进制 base64 的边界上限：分享卡与导出包都是本机生成，20MB 已远超正常值。 */
const MAX_BINARY_PAYLOAD = 200_000_000
/** 文件名建议值（进 `showSaveDialog.defaultPath` 前还会走 suggestedFileNameSchema 净化或 basename）。 */
const MAX_FILE_NAME = 300
/** 快照文件名：`sync.ts` 自己会 `path.basename` + 前后缀校验，这里先收敛长度和空值。 */
const snapshotNameSchema = z.string().min(1).max(300)
const requestIdSchema = z.string().min(1).max(MAX_REQUEST_ID)
const toolNameSchema = z.string().min(1).max(80)
const scopeNameSchema = z.string().min(1).max(200)

const optionalText = (max: number) =>
  z.string().max(max).nullish().transform((value) => value ?? undefined)
const optionalInt = (min: number, max: number) =>
  z.number().int().min(min).max(max).nullish().transform((value) => value ?? undefined)
const optionalBool = () => z.boolean().nullish().transform((value) => value ?? undefined)

/** 会话历史：渲染层拼装的 user/assistant 轮次，逐轮限长并限制轮数，防无界 prompt 注入。 */
export const chatTurnsSchema = z
  .array(
    z.object({
      role: z.enum(['user', 'assistant']),
      content: z.string().max(MAX_CHAT_TURN_CONTENT),
    }),
  )
  .max(MAX_CHAT_HISTORY_TURNS, '会话历史过长')

// —— 应用杂项（剪贴板 / 通知 / 锁屏 / 导出）——

export const copyTextArgs = z.tuple([z.string().max(MAX_CLIPBOARD_TEXT, '复制内容过大')])
/** 剪贴板图片：与 `app:copy-image` 的既有前缀检查同形，超长 data URL 直接拒绝。 */
export const copyImageArgs = z.tuple([
  z
    .string()
    .min(1)
    .max(MAX_BINARY_PAYLOAD)
    .regex(/^data:image\//i, '图片数据无效。'),
])
export const notifyArgs = z.tuple([z.string().max(500), z.string().max(5000)])
/** 更新地址：handler 仍按 GitHub releases 白名单正则复核，这里先收敛类型与长度。 */
export const openReleaseArgs = z.tuple([z.string().min(1).max(2_048)])
/** 渲染层崩溃上报：字段上限与 handler 里的 slice 预算一致，防止日志被撑爆。 */
export const rendererErrorReportArgs = z.tuple([
  z.object({
    scope: z.string().max(200),
    message: z.string().max(4_000),
    stack: z.string().max(8_000).nullish(),
    componentStack: z.string().max(8_000).nullish(),
    url: z.string().max(1_000).nullish(),
  }),
])
/** 应用锁口令：`null` 是合法值（关闭锁屏），类型收敛到 `string | null` 即可。 */
export const appLockArgs = z.tuple([z.string().max(MAX_SYNC_PASSPHRASE).nullish()])
export const verifyLockArgs = z.tuple([z.string().max(MAX_SYNC_PASSPHRASE)])
export const saveImageArgs = z.tuple([
  z.string().min(1).max(MAX_BINARY_PAYLOAD, '图片数据无效。'),
  z.string().max(MAX_FILE_NAME).nullish(),
])
export const saveBinaryArgs = z.tuple([
  z.string().max(MAX_FILE_NAME),
  z.string().min(1).max(MAX_BINARY_PAYLOAD, '导出内容无效。'),
])
/** 整章音频：新链路传 `staged:<token>:<ext>` 短引用；旧式整段 base64 仍兼容但要有限。 */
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
