import { z } from 'zod'

export const idSchema = z.string().uuid('需要合法的 UUID')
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

export const MAX_TITLE = 300
export const MAX_AUTHOR = 200
export const MAX_NOTE_CONTENT = 200_000
export const MAX_IMPORT_TEXT = 10_000_000
export const MAX_ARTIFACT_CONTENT = 5_000_000
export const MAX_SAVE_CONTENT = 20_000_000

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

export const MAX_BASE_URL = 2_000
export const MAX_MODEL_NAME = 200
export const MAX_SECRET = 10_000
export const MAX_VOICE_NAME = 200
/** 与 `sync.ts` 的快照加密口令上限对齐，避免各处硬编码不同的魔法数字。 */
export const MAX_SYNC_PASSPHRASE = 200

export const httpUrlSchema = z
  .string()
  .min(1)
  .max(MAX_BASE_URL)
  .refine((value) => /^https?:\/\//i.test(value.trim()), '只支持 http / https 地址')

export const MAX_SEARCH_QUERY = 1_000
export const MAX_SESSION_QUESTION = 20_000
export const MAX_CHAT_TURN_CONTENT = 200_000
export const MAX_CHAT_HISTORY_TURNS = 50
export const MAX_REQUEST_ID = 80
export const MAX_CLIPBOARD_TEXT = 5_000_000
/** 图片 data URL / 二进制 base64 的边界上限：分享卡与导出包都是本机生成，20MB 已远超正常值。 */
export const MAX_BINARY_PAYLOAD = 200_000_000
/** 文件名建议值（进 `showSaveDialog.defaultPath` 前还会走 suggestedFileNameSchema 净化或 basename）。 */
export const MAX_FILE_NAME = 300
/** 快照文件名：`sync.ts` 自己会 `path.basename` + 前后缀校验，这里先收敛长度和空值。 */
export const snapshotNameSchema = z.string().min(1).max(300)
export const requestIdSchema = z.string().min(1).max(MAX_REQUEST_ID)
export const toolNameSchema = z.string().min(1).max(80)
export const scopeNameSchema = z.string().min(1).max(200)

/** 创建可选文本的 IPC 校验 schema。 */
export const optionalText = (max: number) =>
  z.string().max(max).nullish().transform((value) => value ?? undefined)
/** 创建可选整数的 IPC 校验 schema。 */
export const optionalInt = (min: number, max: number) =>
  z.number().int().min(min).max(max).nullish().transform((value) => value ?? undefined)
/** 创建可选布尔的 IPC 校验 schema。 */
export const optionalBool = () => z.boolean().nullish().transform((value) => value ?? undefined)

/** 会话历史：渲染层拼装的 user/assistant 轮次，逐轮限长并限制轮数，防无界 prompt 注入。 */
export const chatTurnsSchema = z
  .array(
    z.object({
      role: z.enum(['user', 'assistant']),
      content: z.string().max(MAX_CHAT_TURN_CONTENT),
    }),
  )
  .max(MAX_CHAT_HISTORY_TURNS, '会话历史过长')

