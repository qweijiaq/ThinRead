import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { GeneratedNote, NoteReport } from '../../shared/types.js'
import { generatedNoteListSchema } from '../../shared/schemas.js'
import type { Chunk, CondenseOutput, GenerateArgs, GenerateResult } from './notes.js'

export const NOTES_PROMPT_VERSION = 'notes-v8'

const NOTES_CACHE_VERSION = 1
const NOTES_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000
/** 缓存目录名只在这里定义：写入与读取各抄一份字符串时，很容易「写一个目录、读另一个目录」。 */
const NOTES_DIR = 'notes'
const NOTES_CHECKPOINT_DIR = 'notes-checkpoint'

/**
 * `Date.parse` 对缺失/非法时间戳返回 NaN，而 `NaN > TTL` 恒为 false，
 * 会让损坏条目变成「永不过期」被无限期命中。非法时间戳一律视为失效。
 */
function isFresh(createdAt: unknown): boolean {
  if (typeof createdAt !== 'string') return false
  const created = Date.parse(createdAt)
  if (!Number.isFinite(created)) return false
  return Date.now() - created <= NOTES_CACHE_TTL_MS
}

/**
 * 临时文件名只用 `process.pid` 区分是不够的：同一进程内同一章并发生成两次
 * （用户重复点击、批量任务与前台任务重叠）会写同一个临时文件，交错出半截 JSON，
 * 先完成的一方 rename 后另一方 rename 抛 ENOENT 并被静默吞掉，表现为「缓存写了没生效」。
 */
async function writeAtomically(file: string, data: string): Promise<void> {
  const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await writeFile(temp, data, 'utf8')
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

/**
 * 「写一个 JSON 缓存文件」只有这一个入口：目录创建、原子写入、失败静默的语义
 * 在 `notes` 与 `notes-checkpoint` 两处都必须完全一致。
 */
async function writeAtomicJson(dir: string, file: string, payload: unknown): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeAtomically(file, JSON.stringify(payload))
}

interface NotesCacheEntry {
  version: number
  createdAt: string
  notes: GeneratedNote[]
  report: NoteReport
}

export function notesCacheKey(args: GenerateArgs): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        prompt: NOTES_PROMPT_VERSION,
        provider: args.config.provider,
        baseUrl: args.config.baseUrl,
        model: args.config.model,
        mode: args.mode ?? 'standard',
        genre: args.genre ?? null,
        notesLanguage: args.notesLanguage ?? 'zh',
        visionMode: args.visionMode ?? 'auto',
        imageSignature: args.imageSignature ?? '',
        book: args.bookTitle,
        chapter: args.chapterTitle,
        // 只有正文参与缓存 key：排版 HTML、相关笔记变化不应让整章重新生成。
        text: args.chapterText.replace(/\r\n/g, '\n').trim(),
      }),
    )
    .digest('hex')
}

export async function readNotesCache(args: GenerateArgs, signal: AbortSignal): Promise<GenerateResult | null> {
  if (!args.cacheDir || args.demo || args.fresh || signal.aborted) return null
  try {
    const file = path.join(args.cacheDir, NOTES_DIR, `${notesCacheKey(args)}.json`)
    const entry = JSON.parse(await readFile(file, 'utf8')) as NotesCacheEntry
    if (entry.version !== NOTES_CACHE_VERSION) return null
    if (!isFresh(entry.createdAt)) return null
    // report 只做真值判断会让字符串/数组被 `{...}` 展开成畸形对象（`{0:'x',…}`），
    // 下游 cached.report.cards/.model 全是 undefined。这里要求它是普通对象。
    if (!Array.isArray(entry.notes)) return null
    if (!entry.report || typeof entry.report !== 'object' || Array.isArray(entry.report)) return null
    const notes = generatedNoteListSchema.safeParse(entry.notes)
    if (!notes.success) return null
    return {
      notes: notes.data,
      report: {
        ...entry.report,
        cached: true,
        cachedTokens: entry.report.usage?.totalTokens ?? 0,
        durationMs: 0,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        createdAt: new Date().toISOString(),
      },
    }
  } catch {
    return null
  }
}

export async function writeNotesCache(args: GenerateArgs, result: GenerateResult): Promise<void> {
  if (!args.cacheDir || args.demo) return
  try {
    const dir = path.join(args.cacheDir, NOTES_DIR)
    const entry: NotesCacheEntry = {
      version: NOTES_CACHE_VERSION,
      createdAt: new Date().toISOString(),
      notes: result.notes,
      report: result.report,
    }
    // 只写读得回来的字段：卡片正文曾随缓存一起落盘，但 `readNotesCache` 从不还原它们，
    // 等于每章缓存里都塞着一份没人消费的死数据（`report.cards` 只是计数）。
    await writeAtomicJson(dir, path.join(dir, `${notesCacheKey(args)}.json`), entry)
  } catch {
    // 缓存写入失败不影响生成结果。
  }
}

/**
 * 读薄中间结果检查点：某几个小节失败时，下次只重跑失败的块，
 * 不把已经成功读薄的 18/22 个块全部重来。
 */
const NOTES_CHECKPOINT_VERSION = 1

interface NotesCheckpointChunk {
  compressed: string
  omitted: Array<{ text: string; reason: string }>
}

interface NotesCheckpointEntry {
  version: number
  createdAt: string
  chunks: Record<string, NotesCheckpointChunk>
}

export function chunkCacheKey(chunk: Chunk): string {
  const images = chunk.images.map((image) => image.signature).join(',')
  return createHash('sha256').update(`${chunk.title}\n${images}\n${chunk.text}`).digest('hex')
}

export async function readNotesCheckpoint(args: GenerateArgs): Promise<Map<string, CondenseOutput>> {
  const result = new Map<string, CondenseOutput>()
  if (!args.cacheDir || args.demo || args.fresh) return result
  try {
    const file = path.join(args.cacheDir, NOTES_CHECKPOINT_DIR, `${notesCacheKey(args)}.json`)
    const entry = JSON.parse(await readFile(file, 'utf8')) as NotesCheckpointEntry
    if (entry.version !== NOTES_CHECKPOINT_VERSION) return result
    if (!isFresh(entry.createdAt)) return result
    for (const [key, value] of Object.entries(entry.chunks ?? {})) {
      if (typeof value?.compressed !== 'string' || !value.compressed.trim()) continue
      result.set(key, {
        compressed: value.compressed,
        omitted: Array.isArray(value.omitted) ? value.omitted : [],
      })
    }
  } catch {
    // 检查点不存在或损坏时从零开始。
  }
  return result
}

export async function writeNotesCheckpoint(
  args: GenerateArgs,
  chunks: Map<string, CondenseOutput>,
): Promise<void> {
  if (!args.cacheDir || args.demo) return
  try {
    const dir = path.join(args.cacheDir, NOTES_CHECKPOINT_DIR)
    const entry: NotesCheckpointEntry = {
      version: NOTES_CHECKPOINT_VERSION,
      createdAt: new Date().toISOString(),
      chunks: Object.fromEntries(
        [...chunks.entries()].map(([key, value]) => [
          key,
          { compressed: value.compressed, omitted: value.omitted },
        ]),
      ),
    }
    await writeAtomicJson(dir, path.join(dir, `${notesCacheKey(args)}.json`), entry)
  } catch {
    // 检查点失败不影响本次生成。
  }
}


/**
 * 把「每次变更都全量写盘」合并成「最多一次在飞 + 写完后补一次」。
 *
 * 检查点每成功一个分块就 `persistCheckpoint()` 一次，而每次都要把整个 checkpoint
 * 序列化 + 原子 rename；长章几十个分块、内容还在变长，总写量是 O(n²)（几十次
 * 几十~几百 KB 的写 + 结尾还要排队等排空）。写合并后，同一波并发进度只落 2 次盘。
 *
 * `flush()` 等的是「最终状态已经落盘」：补写循环走完才 resolve。
 */
export function createCoalescedWriter(write: () => Promise<void>): {
  request: () => void
  flush: () => Promise<void>
} {
  let writing: Promise<void> | null = null
  let pending = false
  const drain = async (): Promise<void> => {
    try {
      // 补写循环：写入期间来的请求只置 pending，由这里一次性补掉。
      while (pending) {
        pending = false
        await write()
      }
    } catch {
      // 写盘失败不影响本次生成（与原来的 `.catch(() => undefined)` 同口径）。
    } finally {
      writing = null
    }
  }
  return {
    request: (): void => {
      pending = true
      if (!writing) writing = drain()
    },
    flush: async (): Promise<void> => {
      // 没有在飞的写入时，drain 会立刻把 pending 落完再返回。
      if (!writing && pending) writing = drain()
      await writing
    },
  }
}

/**
 * 启动时清理过期的读薄缓存和检查点，避免 userData 长期膨胀。
 *
 * `*.tmp` 也要一起扫：`writeAtomically` 的临时文件在写入中途崩溃/被 kill 时会留下来，
 * 只筛 `*.json` 的话这些残片永远删不掉——正好长成本函数想避免的那种膨胀。
 * 残片没有「过期」概念（它本来就不是有效条目），只要 mtime 早于 `TMP_TTL_MS` 就清。
 */
const PRUNE_TMP_TTL_MS = 60 * 60 * 1000

export async function pruneNotesCache(
  cacheDir: string,
  maxAgeMs = NOTES_CACHE_TTL_MS,
): Promise<number> {
  let removed = 0
  for (const folder of [NOTES_DIR, NOTES_CHECKPOINT_DIR]) {
    const dir = path.join(cacheDir, folder)
    let names: string[] = []
    try {
      names = (await readdir(dir)).filter((name) => /\.(?:json|tmp)$/i.test(name))
    } catch {
      continue
    }
    const rows = await Promise.all(
      names.map(async (name) => {
        const file = path.join(dir, name)
        // 残片用更短的 TTL：它可能是「刚刚正在写」的那一个。
        const ttl = name.toLowerCase().endsWith('.tmp') ? Math.min(maxAgeMs, PRUNE_TMP_TTL_MS) : maxAgeMs
        try {
          return { file, mtime: (await stat(file)).mtimeMs, ttl }
        } catch {
          return null
        }
      }),
    )
    for (const row of rows) {
      if (!row || Date.now() - row.mtime <= row.ttl) continue
      // 只有真的删掉了才计数：原来 unlink 失败也 +1，返回值虚高，调用方无法判断真实释放量。
      try {
        await unlink(row.file)
        removed += 1
      } catch {
        // 已被别的进程删掉、或权限不足：跳过，不计数。
      }
    }
  }
  return removed
}
