import fs from 'node:fs'
import path from 'node:path'

import { env, pipeline } from '@huggingface/transformers'
import type { FeatureExtractionPipeline } from '@huggingface/transformers'

import {
  getEmbeddingRevision,
  listNotesForEmbedding,
  listSemanticCandidates,
  listSemanticCandidatesAll,
  saveNoteEmbedding,
} from './db.js'
import type { NoteKind, RelatedNote } from '../shared/types.js'

// 量化后的 BGE-small-zh 约 23MB；首次使用会从镜像下载并缓存到 userData/models。
const MODEL = 'Xenova/bge-small-zh-v1.5'
// 0.55 太松，几乎只要同一主题就会连上；提高门槛并要求与最高分接近。
const MIN_SCORE = 0.62
const RELATIVE_GAP = 0.1
const BATCH_SIZE = 8
const RETRY_DELAY = 5 * 60 * 1000

let cacheDir: string | null = null
let extractor: FeatureExtractionPipeline | null = null
let loading: Promise<FeatureExtractionPipeline> | null = null
let warming: Promise<void> | null = null
let onReady: (() => void) | null = null
let lastFailure = 0
let announced = false

// 搜索框会连续输入；同一查询在短时间内重复命中缓存，不再重复做 embedding。
const RESULT_CACHE_TTL_MS = 60_000
const RESULT_CACHE_MAX = 40
const resultCache = new Map<string, { at: number; result: RelatedNote[] }>()

/** 读取语义搜索的结果缓存。 */
function cachedResult(key: string): RelatedNote[] | null {
  const entry = resultCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.at > RESULT_CACHE_TTL_MS) {
    resultCache.delete(key)
    return null
  }
  return entry.result
}

/** 写入语义搜索结果缓存并清理过期项。 */
function rememberResult(key: string, result: RelatedNote[]): void {
  resultCache.set(key, { at: Date.now(), result })
  while (resultCache.size > RESULT_CACHE_MAX) {
    const oldest = resultCache.keys().next().value
    if (typeof oldest !== 'string') break
    resultCache.delete(oldest)
  }
}

/** 配置语义模型的缓存目录与回调。 */
export function configureSemantic(dataDir: string, ready: () => void): void {
  cacheDir = path.join(dataDir, 'models')
  env.cacheDir = cacheDir
  env.allowLocalModels = true
  const host = process.env.HF_ENDPOINT?.trim() || 'https://hf-mirror.com/'
  env.remoteHost = host.endsWith('/') ? host : `${host}/`
  onReady = ready
  const timer = setTimeout(() => {
    if (hasModel() && listNotesForEmbedding(MODEL).length > 0) void warm()
  }, 3000)
  timer.unref()
}

/**
 * 返回语义相关的其他书笔记；模型尚未就绪时返回 null，调用方回退到标签匹配。
 * 模型未下载时不阻塞请求：后台下载并建索引，完成后通过 onReady 通知界面重查。
 */
export async function semanticRelatedNotes(
  bookId: string,
  queryText: string,
  limit = 6,
  options: { excludeKinds?: NoteKind[] } = {},
): Promise<RelatedNote[] | null> {
  const query = queryText.replace(/\s+/g, ' ').trim()
  if (query.length < 4) {
    debug('skip: query too short')
    return null
  }
  const excludeKinds = [...new Set(options.excludeKinds ?? [])].sort()
  const cacheKey = `${bookId}\n${query}\n${limit}\n${excludeKinds.join(',')}`
  const cached = cachedResult(cacheKey)
  if (cached) {
    debug('cache hit')
    return cached
  }
  const revisionBefore = getEmbeddingRevision()
  const candidates = listSemanticCandidates(bookId, { excludeKinds })
  debug('start', { bookId, queryLength: query.length, candidates: candidates.length, model: hasModel(), warming: Boolean(warming) })
  if (candidates.length === 0) return []

  if (!hasModel()) {
    void warm()
    debug('model missing, fallback while warming')
    return null
  }
  if (lastFailure > 0 && Date.now() - lastFailure < RETRY_DELAY) {
    debug('recent failure, fallback')
    return null
  }

  try {
    await warm()
    // 候选只在 warm() 真的补建过向量（修订号变化）时重读一次；向量本身走 db-notes 的常驻缓存，
    // 稳态下同一次查询不再全库读两遍 notes。
    const ready = (getEmbeddingRevision() === revisionBefore ? candidates : listSemanticCandidates(bookId, { excludeKinds })).filter(
      (note) => note.vector && note.vector.length > 0 && note.model === MODEL,
    )
    debug('ready', { indexed: ready.length })
    if (ready.length === 0) return null
    const [vector] = await embed([query.slice(0, 1200)])
    if (!vector) return null

    const ranked = ready
      .map((note) => ({
        id: note.id,
        bookId: note.bookId,
        bookTitle: note.bookTitle,
        chapterId: note.chapterId,
        chapterTitle: note.chapterTitle,
        title: note.title,
        content: note.content,
        tags: note.tags,
        score: Math.max(0, Math.min(1, dot(vector, note.vector ?? []))),
      }))
      .filter((note) => note.score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score)
    const topScore = ranked[0]?.score ?? 0
    const cutoff = Math.max(MIN_SCORE, topScore - RELATIVE_GAP)
    const scored = ranked.filter((note) => note.score >= cutoff).slice(0, limit)
    debug('matched', scored.map((note) => `${note.title}:${note.score.toFixed(3)}`))
    rememberResult(cacheKey, scored)
    return scored
  } catch (error) {
    lastFailure = Date.now()
    debug('error', error instanceof Error ? error.message : error)
    console.warn('[semantic] 语义索引不可用，已回退到标签匹配', error instanceof Error ? error.message : error)
    return null
  }
}

/** 全局搜索的语义召回：返回跨书笔记，供关键词结果做补充。 */
export async function semanticSearchNotes(queryText: string, limit = 8): Promise<RelatedNote[] | null> {
  const query = queryText.replace(/\s+/g, ' ').trim()
  if (query.length < 4) return null
  const cacheKey = `search\n${query}\n${limit}`
  const cached = cachedResult(cacheKey)
  if (cached) return cached

  const revisionBefore = getEmbeddingRevision()
  const candidates = listSemanticCandidatesAll()
  if (candidates.length === 0) return null
  if (!hasModel()) {
    void warm()
    return null
  }
  if (lastFailure > 0 && Date.now() - lastFailure < RETRY_DELAY) return null

  try {
    await warm()
    // 与 semanticRelatedNotes 同一口径：warm 没动过向量就直接复用首次读取的结果。
    const ready = (getEmbeddingRevision() === revisionBefore ? candidates : listSemanticCandidatesAll()).filter(
      (note) => note.vector && note.vector.length > 0 && note.model === MODEL,
    )
    if (ready.length === 0) return null
    const [vector] = await embed([query.slice(0, 1200)])
    if (!vector) return null
    const ranked = ready
      .map((note) => ({
        id: note.id,
        bookId: note.bookId,
        bookTitle: note.bookTitle,
        chapterId: note.chapterId,
        chapterTitle: note.chapterTitle,
        title: note.title,
        content: note.content,
        tags: note.tags,
        score: Math.max(0, Math.min(1, dot(vector, note.vector ?? []))),
      }))
      .filter((note) => note.score >= 0.56)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
    rememberResult(cacheKey, ranked)
    return ranked
  } catch (error) {
    lastFailure = Date.now()
    debug('search error', error instanceof Error ? error.message : error)
    return null
  }
}

/** 在启用调试环境变量时输出语义模块日志。 */
function debug(...args: unknown[]): void {
  if (process.env.DEBUG_SEMANTIC) console.log('[semantic]', ...args)
}

let modelPresent = false

/** 判断模型。 */
function hasModel(): boolean {
  if (!cacheDir) return false
  if (modelPresent) return true
  const dir = path.join(cacheDir, MODEL, 'onnx')
  try {
    modelPresent = fs.readdirSync(dir).some((file) => file.endsWith('.onnx'))
    return modelPresent
  } catch {
    return false
  }
}

/** 加载提取器。 */
async function loadExtractor(): Promise<FeatureExtractionPipeline> {
  if (extractor) return extractor
  if (!loading) {
    loading = pipeline('feature-extraction', MODEL, { dtype: 'q8' }) as unknown as Promise<FeatureExtractionPipeline>
  }
  try {
    extractor = await loading
    return extractor
  } catch (error) {
    loading = null
    throw error
  }
}

/** 调用本地模型批量生成文本嵌入向量。 */
async function embed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return []
  const model = await loadExtractor()
  const output = await model(texts, { pooling: 'mean', normalize: true })
  return output.tolist() as number[][]
}

/** 把尚未建立索引的笔记补齐；多个入口共用同一个后台任务。 */
export function warmSemanticIndex(): void {
  void warm()
}

/** 预热语义嵌入模型并避免并发重复加载。 */
function warm(): Promise<void> {
  if (warming) return warming
  if (lastFailure > 0 && Date.now() - lastFailure < RETRY_DELAY) return Promise.resolve()
  warming = (async () => {
    const pending = listNotesForEmbedding(MODEL)
    if (pending.length === 0) {
      if (hasModel()) await loadExtractor()
    } else {
      for (let index = 0; index < pending.length; index += BATCH_SIZE) {
        const batch = pending.slice(index, index + BATCH_SIZE)
        const vectors = await embed(batch.map(noteText))
        batch.forEach((note, offset) => {
          const vector = vectors[offset]
          if (vector && vector.length > 0) saveNoteEmbedding(note.id, MODEL, vector)
        })
      }
    }
    if (!announced) {
      announced = true
      onReady?.()
    }
    resultCache.clear()
  })()
    .catch((error: unknown) => {
      lastFailure = Date.now()
      console.warn('[semantic] 索引构建失败，稍后重试', error instanceof Error ? error.message : error)
    })
    .finally(() => {
      warming = null
    })
  return warming
}

/** 拼接笔记标题、标签与正文作为嵌入文本。 */
function noteText(note: { title: string; content: string; tags: string[] }): string {
  const tags = note.tags.join(' ')
  return `${note.title}\n${tags}\n${note.content}`.slice(0, 1200)
}

/** 计算两个向量的点积相似度。 */
function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let sum = 0
  for (let index = 0; index < a.length; index++) sum += a[index]! * b[index]!
  return sum
}
