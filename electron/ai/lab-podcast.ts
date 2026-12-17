export interface PodcastQueueEpisodeResult {
  chapterId: string
  title: string
  status: 'cached' | 'done' | 'failed'
  artifactId?: string
  audioPath?: string
  error?: string
}

export interface PodcastQueueEpisodeInput {
  chapterId: string
  title: string
}

export type PodcastQueueEvent =
  | { phase: 'episode-start'; chapterId: string; title: string; done: number; total: number }
  | { phase: PodcastQueueEpisodeResult['status']; chapterId: string; title: string; done: number; total: number; error?: string }

export interface PodcastQueueDeps {
  /** 这一章是否已有可复用的播客脚本（Lab artifact 缓存）；`refresh` 时由调用方返回 false。 */
  hasExisting(chapterId: string): boolean | Promise<boolean>
  /** 生成这一章的脚本（并合成音频，若开启）；抛错按单集失败处理，不中断队列。 */
  generate(chapterId: string, title: string): Promise<{ artifactId: string; audioPath?: string }>
  /** 每集开始前检查一次；true 表示用户已取消，剩余章节不再执行。 */
  isCancelled(): boolean
  onEvent?(event: PodcastQueueEvent): void
}

export interface PodcastQueueOutcome {
  cancelled: boolean
  results: PodcastQueueEpisodeResult[]
  failures: Array<{ chapterId: string; title: string; message: string }>
}

/**
 * 整本书播客化的任务队列状态机（纯编排，依赖全部注入，可脱离 IPC/DB 单测）。
 *
 * 语义约束（与产品口径一致）：
 * - 按章**串行**排队（复用 Lab 缓存与限流，不并发轰炸模型）；
 * - 逐章失败记录并续跑，不让一章错误废掉整本书；
 * - 取消 = 停止后续章节，已完成集保留（产物在 `generate` 里已落库，这里不回滚）。
 */
export async function runBookPodcastQueue(
  deps: PodcastQueueDeps,
  episodes: PodcastQueueEpisodeInput[],
): Promise<PodcastQueueOutcome> {
  const results: PodcastQueueEpisodeResult[] = []
  const failures: PodcastQueueOutcome['failures'] = []
  let cancelled = false
  let done = 0
  for (const episode of episodes) {
    if (deps.isCancelled()) {
      cancelled = true
      break
    }
    deps.onEvent?.({ phase: 'episode-start', chapterId: episode.chapterId, title: episode.title, done, total: episodes.length })
    try {
      if (await deps.hasExisting(episode.chapterId)) {
        done += 1
        results.push({ chapterId: episode.chapterId, title: episode.title, status: 'cached' })
        deps.onEvent?.({ phase: 'cached', chapterId: episode.chapterId, title: episode.title, done, total: episodes.length })
        continue
      }
      const out = await deps.generate(episode.chapterId, episode.title)
      done += 1
      results.push({ chapterId: episode.chapterId, title: episode.title, status: 'done', artifactId: out.artifactId, ...(out.audioPath ? { audioPath: out.audioPath } : {}) })
      deps.onEvent?.({ phase: 'done', chapterId: episode.chapterId, title: episode.title, done, total: episodes.length })
    } catch (error) {
      // 取消时抛出的中止不是「这一章失败」：停止队列，别把它记成 failure。
      if (deps.isCancelled()) {
        cancelled = true
        break
      }
      const message = error instanceof Error ? error.message : String(error)
      done += 1
      failures.push({ chapterId: episode.chapterId, title: episode.title, message })
      results.push({ chapterId: episode.chapterId, title: episode.title, status: 'failed', error: message })
      deps.onEvent?.({ phase: 'failed', chapterId: episode.chapterId, title: episode.title, done, total: episodes.length, error: message })
    }
  }
  return { cancelled, results, failures }
}

/** 主进程侧的对白分段：只服务音频合成与段级重做，口径与渲染层 `parseListenScript` 保持「A/B 行 + 折行拼接」。 */
export interface PodcastSegment {
  speaker: 'A' | 'B' | null
  text: string
}

export const PODCAST_SPEAKER_LINE = /^\s*(?:[-*]\s*)?(?:主持人\s*)?([AB])\s*(?:[（(][^）)]{0,20}[）)])?\s*[：:]\s*(.*)$/
const PODCAST_SENTENCE_SPLIT = /(?<=[。！？!?；;])/

/**
 * 把播客稿切成可合成的分段。模型输出的折行按续行并入上一段；
 * 非对白行（标题、shownotes、分隔线）不朗读——与渲染层解析的行为一致，
 * 但这里是主进程（音频合成发生在主进程），不能 import 渲染层的 `listen-script`（边界检查会拦）。
 */
export function podcastSegments(script: string): PodcastSegment[] {
  const turns: PodcastSegment[] = []
  let current: PodcastSegment | null = null
  for (const rawLine of script.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim().replace(/^[*_`#>]+/, '').replace(/[*_`]+$/, '').trim()
    // 非对白行：标题、分隔线、shownotes，以及 `（笑）`「[音乐]」这类整行舞台指示——
    // 与渲染层 `parseListenScript` 的 NON_DIALOGUE_LINE 同口径，不能当折行续句拼进台词。
    if (
      !line ||
      /^[-*_]{3,}$/.test(line) ||
      /^[#>|（(【\[]/.test(line) ||
      /^\d+[.、]\s/.test(line) ||
      /^(本期|参考|嘉宾|时间轴|制作|剪辑|音乐|BGM|片头|片尾|开场|结束|完$|THE END|Shownotes|简介|标题|封面)/i.test(line)
    ) {
      continue
    }
    const match = PODCAST_SPEAKER_LINE.exec(line)
    if (match) {
      current = { speaker: match[1] === 'A' ? 'A' : 'B', text: (match[2] ?? '').trim() }
      turns.push(current)
      continue
    }
    if (!current) continue
    const joiner = /[A-Za-z0-9]$/.test(current.text) && /^[A-Za-z0-9]/.test(line) ? ' ' : ''
    current.text = current.text ? `${current.text}${joiner}${line}` : line
  }
  const segments: PodcastSegment[] = []
  for (const turn of turns) {
    if (!turn.text) continue
    for (const sentence of splitForSpeech(turn.text)) {
      segments.push({ speaker: turn.speaker, text: sentence })
    }
  }
  return segments
}

/** 句级切分 + 超长硬切：`synthesizeTts` 单段上限 2000 字，超了要切开而不是整段抛错。 */
function splitForSpeech(text: string): string[] {
  const cleaned = text.replace(/^[#>\s*\-+]+/g, '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return []
  const parts = cleaned.split(PODCAST_SENTENCE_SPLIT).map((item) => item.trim()).filter(Boolean)
  const out: string[] = []
  for (const part of parts) {
    if (part.length <= 1_800) {
      out.push(part)
      continue
    }
    for (let offset = 0; offset < part.length; offset += 1_800) out.push(part.slice(offset, offset + 1_800))
  }
  return out
}

