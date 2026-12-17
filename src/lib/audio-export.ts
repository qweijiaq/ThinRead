import { bytesToBase64 } from './base64.js'
import { t } from './i18n.js'
import { Mp3Encoder } from '@breezystack/lamejs'

export interface AudioSegment {
  base64: string
  mime: string
}

const MAX_DURATION_SECONDS = 45 * 60
const TARGET_SAMPLE_RATE = 24_000

/** 将 base64 字符串解码为字节数组。 */
function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * 浮点采样 → 16-bit PCM 的唯一实现，WAV 与 MP3 共用。
 *
 * 限幅用 `[-1, 1]`，负半轴乘 `0x8000`、正半轴乘 `0x7fff`（Int16 的对称范围），
 * 并显式 `Math.round`。以前 `encodeWav` 依赖 `DataView.setInt16` 的「向零截断」、
 * `encodeMp3` 自己 `Math.round`，同一段音频导出成 WAV 与 MP3 的幅度存在系统性微小差异，
 * 后续任一侧加抖动/归一化都容易被漏改。
 */
function toPcm16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample))
  return Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff)
}

/** 16-bit PCM WAV；听读导出统一成单声道，文件体积可控。 */
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  /** 写入数据。 */
  const write = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index))
  }
  write(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  let offset = 44
  for (let index = 0; index < samples.length; index++) {
    view.setInt16(offset, toPcm16(samples[index] ?? 0), true)
    offset += 2
  }
  return buffer
}

/** 单声道 16-bit PCM 转 MP3；语音用 64kbps 足够，文件比 WAV 小很多。 */
export function encodeMp3(samples: Float32Array, sampleRate: number, bitRate = 64): Uint8Array {
  const encoder = new Mp3Encoder(1, sampleRate, bitRate)
  const blockSize = 1152
  const pcm = new Int16Array(blockSize)
  const chunks: Uint8Array[] = []
  for (let offset = 0; offset < samples.length; offset += blockSize) {
    const length = Math.min(blockSize, samples.length - offset)
    for (let index = 0; index < length; index++) {
      pcm[index] = toPcm16(samples[offset + index] ?? 0)
    }
    const buffer = encoder.encodeBuffer(length === blockSize ? pcm : pcm.subarray(0, length))
    if (buffer.length > 0) chunks.push(new Uint8Array(buffer))
  }
  const tail = encoder.flush()
  if (tail.length > 0) chunks.push(new Uint8Array(tail))
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const mp3 = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    mp3.set(chunk, offset)
    offset += chunk.length
  }
  return mp3
}

/** 分片大小与 shared/ipc-schemas.ts 的 MAX_AUDIO_STAGE_CHUNK 保持一致：超限会被主进程校验拒绝。 */
const STAGE_CHUNK_BYTES = 2_000_000

/**
 * 分段 Buffer 直写：把编码结果按分片追加进主进程暂存文件（IPC 结构化克隆传二进制），
 * 返回 `staged:<token>:<ext>` 引用交给 `app:save-audio` 直接拷贝。整章导出不再做
 * base64 往返——45 分钟章节会瞬时造出 3~4 份全长 UTF-16 字符串再加 IPC 复制与主进程解码，
 * 正是 GB 级峰值内存的来源。通道不可用（单测、浏览器预览页）时退回旧的 base64，
 * 调用方契约不变（base64/mp3Base64 字段始终是 `app:save-audio` 接受的载荷）。
 */
async function stageAudioBytes(bytes: Uint8Array, ext: 'wav' | 'mp3'): Promise<string> {
  const stage = typeof window !== 'undefined' ? window.api?.stageAudioChunk : undefined
  if (!stage) return bytesToBase64(bytes)
  const token = crypto.randomUUID()
  let chunkIndex = 0
  for (let offset = 0; offset < bytes.length; offset += STAGE_CHUNK_BYTES) {
    // 每片都是 subarray 视图，structured clone 只复制该片，不物化整章副本。
    await stage(token, ext, bytes.subarray(offset, offset + STAGE_CHUNK_BYTES))
    chunkIndex += 1
    // 每 4 片让出一次主线程：整章要发几十上百片，不让出会让导出界面假死。
    if (chunkIndex % 4 === 0) await new Promise((resolve) => window.setTimeout(resolve, 0))
  }
  return `staged:${token}:${ext}`
}

/** 将立体声音频混合为单声道。 */
function toMono(buffer: AudioBuffer): Float32Array<ArrayBuffer> {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0)
  const length = buffer.length
  const mono = new Float32Array(length)
  const scale = 1 / buffer.numberOfChannels
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel)
    for (let index = 0; index < length; index++) mono[index] += data[index]! * scale
  }
  return mono
}

/** 将单声道音频重采样到目标采样率。 */
async function resampleMono(
  mono: Float32Array<ArrayBuffer>,
  sourceRate: number,
  targetRate: number,
): Promise<Float32Array<ArrayBuffer>> {
  if (sourceRate === targetRate) return mono
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil((mono.length / sourceRate) * targetRate)), targetRate)
  const buffer = context.createBuffer(1, mono.length, sourceRate)
  // `copyToChannel` 按值拷贝，不会持有传入数组的引用；`mono` 又是 `toMono()` 刚建出来的、
  // 没有任何外部共享的数组（调用点就是 `resampleMono(toMono(decoded), ...)`）。所以这里原来
  // 那份「先 new 一个同尺寸 Float32Array 再 set」纯属多余：长章节每个分段都会多分配一份
  // 数 MB 的临时缓冲，还需要额外 memcpy。
  buffer.copyToChannel(mono, 0)
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)
  source.start()
  const rendered = await context.startRendering()
  return toMono(rendered)
}

/**
 * 把逐句音频解码后拼成一个可播放/可导出的整段 WAV。
 *
 * `base64` / `mp3Base64` 是可直接交给 `app:save-audio` 的载荷：Electron 环境走
 * `staged:<token>:<ext>` 引用（分段 Buffer 直写主进程暂存文件，零 base64），
 * 无桥接通道时退回整段 base64 的旧形态。`wav` 仍是完整的 ArrayBuffer，供渲染层
 * 就地生成 Blob 试听。
 */
export async function combineAudioSegments(
  segments: AudioSegment[],
  gapSeconds = 0,
  sampleRate = TARGET_SAMPLE_RATE,
): Promise<{ wav: ArrayBuffer; base64: string; mp3Base64: string; duration: number }> {
  if (segments.length === 0) throw new Error(t('没有可合并的音频。'))
  const AudioContextCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) throw new Error(t('当前系统不支持音频合并。'))
  const context = new AudioContextCtor()
  const parts: Float32Array[] = []
  let totalSamples = 0
  // 句间静音不单独分配数组：合并后的整段本来就是零填充，只需在拼接时跳过分隔采样数。
  const gapSamples = gapSeconds > 0 ? Math.round(gapSeconds * sampleRate) : 0
  try {
    for (const [index, segment] of segments.entries()) {
      // 逐段捕获：atob 遇到非法 base64、decodeAudioData 遇到损坏音频都会抛浏览器原生
      // 英文 DOMException，长章节里任何一段失败都会中断整次导出。这里补上段序号和 mime，
      // 用户能判断是哪一段坏了、重生成后再导出，而不是看到一句 "Unable to decode audio data"。
      let decoded: AudioBuffer
      try {
        const bytes = base64ToBytes(segment.base64)
        const arrayBuffer = new ArrayBuffer(bytes.byteLength)
        new Uint8Array(arrayBuffer).set(bytes)
        decoded = await context.decodeAudioData(arrayBuffer)
      } catch {
        throw new Error(
          `${t('音频片段解码失败')} (${index + 1}/${segments.length}${segment.mime ? `, ${segment.mime}` : ''})`,
        )
      }
      const mono = await resampleMono(toMono(decoded), decoded.sampleRate, sampleRate)
      parts.push(mono)
      totalSamples += mono.length + (index < segments.length - 1 ? gapSamples : 0)
      if (totalSamples / sampleRate > MAX_DURATION_SECONDS) {
        throw new Error(`${t('音频超过 ')}${MAX_DURATION_SECONDS / 60}${t(' 分钟，建议按章节分开导出。')}`)
      }
      if (index % 5 === 0) await new Promise((resolve) => window.setTimeout(resolve, 0))
    }
  } finally {
    // `AudioContext.close()` 返回 Promise：`void` 只丢掉返回值，rejection 仍会冒到
    // 全局 unhandledrejection（main.tsx 会把它当崩溃上报）。关闭失败最多泄漏一个上下文，
    // 不能让它盖掉上面真正抛出的解码失败 / 超时长错误。
    void context.close().catch(() => undefined)
  }
  const merged = new Float32Array(totalSamples)
  let offset = 0
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!
    merged.set(part, offset)
    offset += part.length + (index < parts.length - 1 ? gapSamples : 0)
  }
  const wav = encodeWav(merged, sampleRate)
  const mp3 = encodeMp3(merged, sampleRate)
  // 合并编码完成后立刻放下逐段 Float32（与 merged 等量的一份整章副本），再做分段暂存。
  parts.length = 0
  const base64 = await stageAudioBytes(new Uint8Array(wav), 'wav')
  const mp3Base64 = await stageAudioBytes(mp3, 'mp3')
  return {
    wav,
    base64,
    mp3Base64,
    duration: totalSamples / sampleRate,
  }
}
