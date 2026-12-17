import { bridge } from '../lib/bridge.js'
import { t } from '../lib/i18n.js'
import { LAB_TOOLS } from './lab-tools.js'
import type { LabArtifact, LabRequest, LabToolId } from '../../shared/types.js'

export interface LabArtifactMeta {
  request?: LabRequest
  bookId?: string
  page?: number
  sourceKey?: string
  label?: string
}

/** 加载实验台产物。 */
export async function loadLabArtifact(tool: string, scope = 'latest'): Promise<LabArtifact | null> {
  return bridge.getLabArtifact(tool, scope)
}

/** 列出实验台产物。 */
export async function listLabArtifacts(tool: string): Promise<LabArtifact[]> {
  return bridge.listLabArtifacts(tool, 40)
}

/**
 * 保存产物的失败。序列化失败（`meta` 里有循环引用/BigInt）与 IPC 失败都会归一成这个类型，
 * 原始错误留在 `cause` 上：调用点大多是 fire-and-forget（`void saveLabArtifact(...).catch(…)`），
 * 有了可区分的领域错误，上层至少能在需要时把「AI 生成内容没存下来」提示给用户。
 */
export class LabArtifactSaveError extends Error {
  constructor(cause: unknown) {
    super(t('保存失败，请稍后重试。'), { cause })
    this.name = 'LabArtifactSaveError'
  }
}

/** 保存实验台产物。 */
export async function saveLabArtifact(
  tool: string,
  title: string,
  content: string,
  meta: LabArtifactMeta,
  scope = 'latest',
): Promise<LabArtifact> {
  // `JSON.stringify(meta)` 是同步抛错点：`meta` 里会带 `request` 这类外部对象，一旦夹带
  // 循环引用 / BigInt 就抛 `Converting circular structure to JSON`，原实现让它原样冒泡成
  // 英文 TypeError；主进程的 IPC 失败（tool 为空、content 非字符串）同样是技术文案。
  let metaJson: string
  try {
    metaJson = JSON.stringify(meta)
  } catch (error) {
    throw new LabArtifactSaveError(error)
  }
  try {
    return await bridge.saveLabArtifact({ tool, scope, title, content, meta: metaJson })
  } catch (error) {
    throw new LabArtifactSaveError(error)
  }
}

/** 判断记录。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const LAB_TOOL_IDS = new Set<string>(LAB_TOOLS.map((tool) => tool.id))

/** 逐字段收窄 `request`：`tool` 必须是现存工具 id，其余字段按类型挑，非法就整条丢弃。 */
function parseLabRequest(value: unknown): LabRequest | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.tool !== 'string' || !LAB_TOOL_IDS.has(value.tool)) return undefined
  const request: LabRequest = { tool: value.tool as LabToolId }
  if (Array.isArray(value.bookIds)) {
    request.bookIds = value.bookIds.filter((id): id is string => typeof id === 'string')
  }
  if (typeof value.chapterId === 'string') request.chapterId = value.chapterId
  if (typeof value.question === 'string') request.question = value.question
  if (typeof value.text === 'string') request.text = value.text
  return request
}

/**
 * 旧记录（旧 schema / 手工修库 / 同步合并）里的 meta 是不可信 JSON：以前只判「是非数组对象」
 * 就 `as LabArtifactMeta` 交给上层，`page` 是字符串会算出 NaN 页码、`request` 是数组/null
 * 会带着非法结构再次发起 IPC。这里逐字段收窄后再返回。
 */
export function parseArtifactMeta(artifact: LabArtifact | null): LabArtifactMeta {
  if (!artifact?.meta) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(artifact.meta)
  } catch {
    return {}
  }
  if (!isRecord(parsed)) return {}
  const meta: LabArtifactMeta = {}
  const request = parseLabRequest(parsed.request)
  if (request) meta.request = request
  if (typeof parsed.bookId === 'string' && parsed.bookId.trim()) meta.bookId = parsed.bookId
  // 页码口径与 `LabPdfPage` 一致：有限、≥ 1、取整。历史字符串形式的页码一并救回来。
  const page = typeof parsed.page === 'string' && /^\d+$/.test(parsed.page.trim()) ? Number(parsed.page) : parsed.page
  if (typeof page === 'number' && Number.isFinite(page) && page >= 1) meta.page = Math.floor(page)
  if (typeof parsed.sourceKey === 'string' && parsed.sourceKey.trim()) meta.sourceKey = parsed.sourceKey
  if (typeof parsed.label === 'string' && parsed.label.trim()) meta.label = parsed.label
  return meta
}
