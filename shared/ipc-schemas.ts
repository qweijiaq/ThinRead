import { z } from 'zod'

import { BOOK_SHELF_STATUSES, NOTE_KINDS, PDF_ANNOTATION_COLORS } from './types.js'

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
