import { createHash } from 'node:crypto'

import type { VisionMode } from '../../shared/types.js'
import { decodeBase64 } from '../base64.js'
import { logWarn } from '../logger.js'
import { isLocalProvider } from './provider.js'
import type { ModelConfig } from './provider.js'

export interface NoteImage {
  id: string
  alt: string
  caption: string
  context: string
  dataUrl: string
  /** 压缩后的 base64（不含 data: 前缀），只有视觉模式才会填。 */
  data?: string
  mediaType?: string
  /** 原图内容哈希，用于缓存失效。 */
  signature: string
}

const MAX_IMAGES = 8
const MAX_IMAGE_DIMENSION = 1200
const MIN_IMAGE_DIMENSION = 80
const MIN_IMAGE_BYTES = 256
/**
 * 解码前先卡住体积：章节 HTML 里的 data: 图来自 EPUB/网页/微信读书等外部内容，
 * 一张几十 MB 的原图会在主进程里被完整解码成位图，串行 8 张足以把内存顶满。
 */
const MAX_INPUT_BYTES = 12 * 1024 * 1024
const MAX_OUTPUT_BYTES = 1_500_000
const MAX_TOTAL_IMAGE_BYTES = 6 * 1024 * 1024
/**
 * 英文关键字必须带词边界：无边界时 `cover` 会命中 `recover`/`discover`/`coverage`、
 * `icon` 命中 `iconic`，被标成装饰图后连图注都不会进 prompt（内容直接丢失）。
 */
const DECORATIVE_IMAGE =
  /\b(?:logo|icon|divider|spacer|bullet|tracking|pixel|cover|decorative)\b|二维码|qr\s*code|封面|装饰/i

/** 根据模型名做保守判断；不认识的模型走 auto 时不会发送图片，用户可切到「总是发送」。 */
export function supportsVision(config: ModelConfig): boolean {
  const model = config.model.toLowerCase()
  if (/llava|vision|qwen.*(vl|omni)|minicpm-v|pixtral|internvl|gemma-?3|llama.*vision/.test(model)) return true
  if (config.provider === 'anthropic') return /claude-(3|4|5|sonnet|opus|haiku)/.test(model)
  if (config.provider === 'openai') {
    // 补上 gpt-4.5 / gpt-4-vision-preview；推理模型的 o3/o4 加边界，避免子串误命中。
    return /gpt-(?:4o|4\.\d|4-(?:turbo-)?vision|5|6)|(?:^|[^a-z0-9])o[34](?:$|[^0-9])/.test(model)
  }
  if (config.provider === 'zhipu') return /glm.*(v|vision)/.test(model)
  if (config.provider === 'alibaba') return /qwen.*(vl|omni)/.test(model)
  if (config.provider === 'moonshot') return /vision|kimi.*(vl|vision)/.test(model)
  if (config.provider === 'openrouter') {
    return /vision|gpt-4o|gpt-5|gpt-6|claude|gemini|qwen.*vl|llava|pixtral|internvl/.test(model)
  }
  if (config.provider === 'opencode' || config.provider === 'opencode-go') {
    return /gpt-|claude|gemini|qwen.*vl|vision/.test(model)
  }
  if (config.provider === 'opendesign') {
    return /vision|gpt-|claude|gemini|qwen.*vl/.test(model)
  }
  if (isLocalProvider(config.provider)) {
    return /llava|vision|vl|omni|gemma-?3|minicpm-v/.test(model)
  }
  return false
}

/** 判断当前图片是否应交给视觉模型识别。 */
export function shouldUseVision(config: ModelConfig, mode: VisionMode | undefined): boolean {
  if (mode === 'off') return false
  if (mode === 'always') return true
  return supportsVision(config)
}

/**
 * 只认「明确说图片/多模态能力不支持」的说法。
 * 放宽到 image / media / unsupported 会把限流、413、网关错误也判成能力问题，
 * 于是静默切到别的模型重新生成，真实错误反被掩盖。
 */
const VISION_UNSUPPORTED_HINTS: RegExp[] = [
  /(?:does not|doesn't|not) (?:support|accept|allow)[^.]{0,30}(?:image|vision|multimodal)/i,
  /(?:image|vision|multimodal)[^.]{0,30}(?:is |are )?not (?:supported|allowed|enabled)/i,
  /unsupported (?:image|vision|multimodal)/i,
  /image_url is only supported by certain models/i,
  /invalid[ _-]?image/i,
  /unknown variant `?image_url`?/i,
]

/** 判断视觉错误。 */
export function isVisionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return VISION_UNSUPPORTED_HINTS.some((pattern) => pattern.test(message))
}

/** 计算图片 data URL 的短签名。 */
export function imageSignature(dataUrl: string): string {
  return createHash('sha256').update(dataUrl).digest('hex').slice(0, 16)
}

/** 判断装饰性图片。 */
export function isDecorativeImage(alt: string, caption: string): boolean {
  return DECORATIVE_IMAGE.test(`${alt} ${caption}`)
}

/**
 * MIME 之后允许带参数（`data:image/png;charset=utf-8;base64,...`），
 * 之前要求 `;base64,` 紧贴 MIME，带参数的图会被静默丢弃。
 */
const DATA_URL = /^data:(image\/[a-z0-9.+-]+)(?:;[^,;]*)*;base64,([\s\S]+)$/i

/** 解析图片 data URL 的媒体类型与数据。 */
function parseDataUrl(dataUrl: string): { mediaType: string; bytes: Buffer } | null {
  const match = DATA_URL.exec(dataUrl.trim())
  if (!match) return null
  // base64 每 4 个字符对应 3 字节；先按长度估算，超限的图连 Buffer 都不分配。
  const estimated = Math.floor((match[2]!.length * 3) / 4)
  if (estimated > MAX_INPUT_BYTES) return null
  const bytes = decodeBase64(match[2]!)
  if (!bytes) return null
  if (bytes.length < MIN_IMAGE_BYTES) return null
  if (bytes.length > MAX_INPUT_BYTES) return null
  return { mediaType: match[1]!.toLowerCase(), bytes }
}

type CanvasModule = typeof import('@napi-rs/canvas')
let canvasModule: Promise<CanvasModule> | null = null

/** 加载画布。 */
function loadCanvas(): Promise<CanvasModule> {
  if (!canvasModule) {
    canvasModule = import('@napi-rs/canvas')
      .then((module) => {
        const resolved = (module as CanvasModule & { default?: CanvasModule }).default
        return resolved ?? (module as CanvasModule)
      })
      .catch((error: unknown) => {
        // 首次加载失败（asar 内原生模块解包失败、权限抖动、ABI 不匹配）不能把
        // rejected promise 永久留在缓存里：否则整个进程生命周期内所有图片都会被静默丢弃。
        canvasModule = null
        console.warn(
          '[note-images] 加载 @napi-rs/canvas 失败，本次图片只保留图注：',
          error instanceof Error ? error.message : String(error),
        )
        throw error
      })
  }
  return canvasModule
}

const COMPRESSED_CACHE_MAX_ENTRIES = 24
const COMPRESSED_CACHE_MAX_CHARS = 12 * 1024 * 1024
const compressedCache = new Map<string, { data: string; mediaType: string }>()
let compressedCacheChars = 0

/** 读取已缓存的压缩图片。 */
function cachedCompressed(signature: string): { data: string; mediaType: string } | null {
  if (!signature) return null
  const hit = compressedCache.get(signature)
  if (!hit) return null
  compressedCache.delete(signature)
  compressedCache.set(signature, hit)
  return hit
}

/** 写入压缩图片缓存并限制容量。 */
function rememberCompressed(signature: string, value: { data: string; mediaType: string }): void {
  if (!signature) return
  const existing = compressedCache.get(signature)
  if (existing) {
    compressedCacheChars -= existing.data.length
    compressedCache.delete(signature)
  }
  const chars = value.data.length
  if (chars > COMPRESSED_CACHE_MAX_CHARS) return
  while (
    compressedCache.size >= COMPRESSED_CACHE_MAX_ENTRIES ||
    compressedCacheChars + chars > COMPRESSED_CACHE_MAX_CHARS
  ) {
    const oldest = compressedCache.keys().next().value
    if (typeof oldest !== 'string') break
    const removed = compressedCache.get(oldest)
    compressedCache.delete(oldest)
    if (removed) compressedCacheChars -= removed.data.length
  }
  compressedCache.set(signature, value)
  compressedCacheChars += chars
}

/** 压缩图片。 */
async function compressImage(
  dataUrl: string,
  signal: AbortSignal,
  imageId: string,
  signature = '',
): Promise<{ data: string; mediaType: string } | null> {
  if (signal.aborted) return null
  const cached = cachedCompressed(signature)
  if (cached) return cached
  const parsed = parseDataUrl(dataUrl)
  if (!parsed) return null
  try {
    if (signal.aborted) return null
    const { createCanvas, loadImage } = await loadCanvas()
    if (signal.aborted) return null
    const image = await loadImage(parsed.bytes)
    // 解码可能耗时数百毫秒，取消后不必再走一遍缩略图缩放 + JPEG 编码。
    if (signal.aborted) return null
    if (image.width < MIN_IMAGE_DIMENSION || image.height < MIN_IMAGE_DIMENSION) return null
    const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(image.width, image.height))
    const width = Math.max(1, Math.round(image.width * scale))
    const height = Math.max(1, Math.round(image.height * scale))
    const canvas = createCanvas(width, height)
    const context = canvas.getContext('2d')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    let output = canvas.toBuffer('image/jpeg', 82)
    if (output.length > MAX_OUTPUT_BYTES) output = canvas.toBuffer('image/jpeg', 68)
    if (output.length === 0 || output.length > MAX_OUTPUT_BYTES) return null
    const compressed = { data: output.toString('base64'), mediaType: 'image/jpeg' }
    rememberCompressed(signature, compressed)
    return compressed
  } catch (error) {
    // 空 catch 会把「原生模块缺失 / 解码失败 / 内存不足 / 画布 API 变更」全部吞掉，
    // 与上层 `next.dataUrl = ''` 叠加后，「故意不发的小图」和「链路坏了」在线上无法区分。
    // 只记 image id 与错误摘要，不记图片内容。
    logWarn('note-images', '图片处理失败，本次只保留图注', {
      imageId,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

/**
 * 同时进行的图片压缩数。
 *
 * 逐张串行时每张都要等原生模块加载 + 解码 + 编码，整章 8 张就是 8 段串行等待；
 * 但也不能把 8 张一次性全铺开：一张 4000×3000 的图解码后是几十 MB，
 * 上限 3 路既能吃掉大部分等待，又把瞬时位图内存钉在可控范围。
 */
const PARALLEL_IMAGE_JOBS = 3

/** 压缩章节图片；超出数量或无法处理的图片只保留图注/alt，不发给模型。 */
export async function prepareNoteImages(
  images: NoteImage[],
  config: ModelConfig,
  mode: VisionMode | undefined,
  signal: AbortSignal,
  max = MAX_IMAGES,
): Promise<NoteImage[]> {
  const useVision = shouldUseVision(config, mode)
  const result: NoteImage[] = images.map((image) => ({ ...image }))
  if (!useVision || max <= 0) {
    // raw data URL 不再需要，释放内存；signature 已经保留。
    for (const image of result) image.dataUrl = ''
    return result
  }

  // `max` 是**跨章节共享后剩下的配额**：调用方（notes.ts）按整章传同一个值，
  // 而 `used` 只统计本章真正压好的张数——压缩失败/太小/超预算的图不占配额，
  // 后面的图仍能补上，所以候选名单不能按 max 预切。
  const jobs: Array<Promise<{ data: string; mediaType: string } | null>> = []
  let started = 0
  /** 启动作业。 */
  const startJobs = (target: number): void => {
    while (jobs.length < target && started < result.length) {
      const image = result[started]!
      jobs.push(compressImage(image.dataUrl, signal, image.id, image.signature))
      started++
    }
  }
  startJobs(PARALLEL_IMAGE_JOBS)

  let used = 0
  let totalBytes = 0
  for (let index = 0; index < result.length; index++) {
    // 取消后不再等剩下的图片：已经发出去的压缩任务会自己看 signal 提前返回。
    if (signal.aborted) break
    // 配额已满就不再起新任务，后面的图保持「只有图注」，不再进模型。
    if (used >= max) break
    const job = jobs[index]
    if (!job) break
    const compressed = await job
    const next = result[index]!
    const bytes = compressed ? Math.floor((compressed.data.length * 3) / 4) : 0
    if (compressed && totalBytes + bytes <= MAX_TOTAL_IMAGE_BYTES) {
      next.data = compressed.data
      next.mediaType = compressed.mediaType
      totalBytes += bytes
      used++
      // 一张用完就补一张：始终维持 PARALLEL_IMAGE_JOBS 个在飞，最后一个图省不掉串行尾巴。
      startJobs(index + 1 + PARALLEL_IMAGE_JOBS)
    }
    next.dataUrl = ''
  }
  for (const image of result) image.dataUrl = ''
  return result
}

/** 构造图片理解结果的提示词片段。 */
export function imagePromptBlock(images: NoteImage[]): string {
  if (images.length === 0) return ''
  const lines = images.map((image, index) => {
    const parts = [`[图${index + 1}]`]
    if (image.caption) parts.push(`图注：${image.caption}`)
    if (image.alt && image.alt !== image.caption) parts.push(`alt：${image.alt}`)
    if (image.context) parts.push(`附近正文：${image.context.slice(-180)}`)
    return parts.join('；')
  })
  return ['本章相关图片（按出现顺序）：', ...lines].join('\n')
}
