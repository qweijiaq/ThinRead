import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type { SettingsView, TtsStatus } from '../../shared/types.js'
import { PODCAST_PUBLISH_PLATFORMS } from '../../shared/types.js'
import { combineAudioSegments } from '../lib/audio-export.js'
import { messageOf } from '../lib/errors.js'
import { saveLabArtifact } from '../lib/lab-artifacts.js'
import { resolvePublicationAnchor } from '../hooks/usePublications.js'
import { reportRendererError } from '../lib/report-error.js'
import { t, useLocale } from '../lib/i18n.js'
import { chooseTtsVoice, parseListenScript } from '../lib/listen-script.js'
import { estimateSpeechCost } from '../lib/tts-cost.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { confirmDialog } from './ConfirmDialog.js'
import { PublicationRecordPanel } from './PublishDialog.js'
import { Select } from './Select.js'

interface ListenPanelProps {
  title: string
  text: string
  scope?: string
  demo?: boolean
  /**
   * 发表台账挂靠的内容 id。不传时面板按 `scope`（整章朗读时就是章节 id）自行解析最近一条内容；
   * 解析不到就不显示「记录这次发表」区。
   */
  contentId?: string | null
  /**
   * 播客升级（v0.3）：播客稿上下文。给了才显示「编辑脚本」「重新生成此段」「整本书播客化」，
   * 编辑与段级重做都会把新脚本覆盖式存回同一 artifact scope（版本快照由既有
   * `lab_artifact_versions` 逐次 save 承担）。
   */
  podcast?: ListenPodcastContext | null
  /** 整本书播客化的选集列表（每集 = 一章的最新脚本）；多于一条时显示选集条与整本打包导出。 */
  episodes?: ListenPodcastEpisode[]
  /** 编辑保存 / 段级重做后通知宿主刷新选集与状态。 */
  onPodcastChanged?(): void
  /** 「整本书播客化」入口回调（由 Reader 提供确认弹窗与队列启动）。 */
  onPodcastWholeBook?(): void
  onSettingsChanged?(settings: SettingsView): void
  onClose(): void
}

export interface ListenPodcastContext {
  chapterId: string
  artifactId: string | null
  /** artifact scope（`chapter:<id>`），编辑后的脚本覆盖写回这里。 */
  scope: string
  /** 原 artifact 的 meta JSON；覆盖保存时透传，保留 request/label 归属。 */
  meta?: string | null
  /** 本次整本书播客运行（音频模式下给出整本/本集 MP3 导出）。 */
  run?: { runId: string; mode: 'script' | 'script-audio' } | null
}

export interface ListenPodcastEpisode {
  chapterId: string
  artifactId: string
  title: string
  text: string
  meta?: string | null
  run?: { runId: string; mode: 'script' | 'script-audio' } | null
}

const RESUME_PREFIX = 'reading-notes-listen-'
const RESUME_MAX_AGE = 30 * 24 * 60 * 60 * 1000

/**
 * 单句音频 Blob URL 的缓存上限（句）。
 *
 * 每合成一句就 `createObjectURL` 一个 Blob 并永久留在 `audioCache` 里，只在面板卸载时统一
 * revoke：播完/预读过的句子越多，整章驻留的音频字节就越多（几百段的章节是几十上百 MB）。
 * 保留当前句前后约一屏的量足够支撑「上一句/下一句」和预读，超出的按插入顺序淘汰并立即 revoke。
 */
const AUDIO_CACHE_LIMIT = 24

/**
 * 千问 TTS 的兜底音色与模型 ID（#235）。
 *
 * 真值在主进程 `electron/settings.ts` 的 `QWEN_TTS_DEFAULTS`，但渲染层不能 import 主进程模块
 * （`pnpm check:boundaries`）。这些 ID 原先在本文件里散落 5 处（两个 state 初值、两个显示名兜底、
 * 一个模型名兜底），改一处漏一处就会出现「下拉框显示龙安欢、实际请求用另一个音色」这类
 * 只有听出来才能发现的漂移，所以至少在本文件收成一份。
 */
const DEFAULT_VOICE_A = 'longanhuan_v3.1'
const DEFAULT_VOICE_B = 'xunanchuan_v3.1'
const DEFAULT_TTS_MODEL = 'qwen-audio-3.1-tts-flash'

/**
 * 整章音频导出时同时在飞的合成请求数。
 *
 * 逐段串行等待 `bridge.synthesizeTts` 时，几百段的章节总耗时 = 段数 × 单段往返（含主进程
 * 与千问的 HTTP 时间），用户要干等十几分钟。按 3 路并发后总耗时约降到 1/3（实测见修复日志：
 * 60 段 × 120ms 时延，串行 7.2s → 3 路 2.5s），结果仍按 `segmentIndex` 落位，段序不变。
 * 上限不敢再放大：千问 TTS 有 QPS 限制，一次开太多会撞 429，而失败的那一段除非整章重来，
 * 用户没有单独的「重试这一段」入口。取消语义不变——取消后不再发起新的合成请求。
 */
const FULL_AUDIO_CONCURRENCY = 3

/**
 * 听读与整章音频实际处理的正文上限（字符）。
 *
 * 原来这里是 `parseListenScript(text.slice(0, 50_000))` 里的裸魔数：超长章节的后半截被
 * 静默丢弃，面板上没有任何提示，用户会以为自己漏听、或以为整章导出少读是服务端的问题
 * （而这直接关系到按字符计费的可见性）。上限保留——分段数、逐句合成与费用都随长度线性
 * 增长——但必须具名，并让截断本身可见。
 *
 * 注意：下面的提示文案写死了「5 万字」，改动本常量时要一起改。
 */
const MAX_LISTEN_CHARS = 50_000

/**
 * 听读要用的正文与它是否被截断。
 *
 * 返回 `truncated` 而不是只返回字符串：截断是用户可见的状态（提示必须能出现），
 * 调用方不该再各自比较一次长度。
 */
export function listenSourceText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_LISTEN_CHARS) return { text, truncated: false }
  return { text: text.slice(0, MAX_LISTEN_CHARS), truncated: true }
}

function readResumeIndex(scope: string | undefined, total: number): number {
  if (!scope || total <= 0) return 0
  try {
    const raw = localStorage.getItem(`${RESUME_PREFIX}${scope}`)
    if (!raw) return 0
    const parsed = JSON.parse(raw) as { index?: number; total?: number; at?: number }
    if (parsed.total !== total) return 0
    if (!Number.isFinite(parsed.at) || Date.now() - Number(parsed.at) > RESUME_MAX_AGE) return 0
    const index = Math.floor(Number(parsed.index))
    return Number.isFinite(index) && index > 0 && index < total ? index : 0
  } catch {
    return 0
  }
}

function saveResumeIndex(scope: string | undefined, index: number, total: number): void {
  if (!scope || total <= 0) return
  try {
    localStorage.setItem(`${RESUME_PREFIX}${scope}`, JSON.stringify({ index, total, at: Date.now() }))
  } catch {
    // 本地续听位置写不进去不影响播放。
  }
}

function clearResumeIndex(scope: string | undefined): void {
  if (!scope) return
  try {
    localStorage.removeItem(`${RESUME_PREFIX}${scope}`)
  } catch {
    // 忽略。
  }
}

// —— 播客脚本编辑与段级重做的纯函数（导出供确定性测试） ——

/** 与 `listen-script` 的 SPEAKER_LINE 同形的行级判据：编辑器只需要「这是不是某人的台词行」。 */
const PODCAST_TURN_LINE = /^\s*(?:[-*]\s*)?(?:主持人\s*)?([AB])\s*(?:[（(][^）)]{0,20}[）)])?\s*[：:]\s*(.*)$/

export interface PodcastTurnRange {
  /** 轮次序号（连续同说话人的行合并为一轮，与段级重做的「这一段」口径一致）。 */
  index: number
  /** 覆盖的原始行区间 [start, end)，删除/替换时按它回写。 */
  start: number
  end: number
  speaker: 'A' | 'B'
  text: string
}

/** 按行把播客稿切成说话轮次（含行号），供「重新生成此段」定位替换范围。 */
export function podcastTurnRanges(script: string): PodcastTurnRange[] {
  const lines = script.replace(/\r\n?/g, '\n').split('\n')
  const turns: PodcastTurnRange[] = []
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ''
    const match = PODCAST_TURN_LINE.exec(line)
    if (!match) {
      // 折行接在上一轮末尾（与 `parseListenScript` 的续行口径一致：英文两侧才补空格）。
      const previous = turns[turns.length - 1]
      if (previous && line.trim()) {
        const rest = line.trim()
        previous.end = index + 1
        previous.text = previous.text
          ? /[A-Za-z0-9]$/.test(previous.text) && /^[A-Za-z0-9]/.test(rest)
            ? `${previous.text} ${rest}`
            : `${previous.text}${rest}`
          : rest
      }
      continue
    }
    const speaker: 'A' | 'B' = match[1] === 'A' ? 'A' : 'B'
    const body = (match[2] ?? '').trim()
    const previous = turns[turns.length - 1]
    const between = previous ? lines.slice(previous.end, index) : []
    const onlyBlankBetween = between.every((item) => !item.trim())
    if (previous && previous.speaker === speaker && onlyBlankBetween) {
      previous.end = index + 1
      previous.text = previous.text ? `${previous.text}${body}` : body
      continue
    }
    turns.push({ index: 0, start: index, end: index + 1, speaker, text: body })
  }
  return turns.map((turn, index) => ({ ...turn, index }))
}

/** 用新台词行替换该轮覆盖的原始行；只动这一轮，其余行原样保留。 */
export function splicePodcastTurn(script: string, range: PodcastTurnRange, newLine: string): string {
  const lines = script.replace(/\r\n?/g, '\n').split('\n')
  lines.splice(range.start, range.end - range.start, newLine)
  return lines.join('\n')
}

/**
 * 编辑脚本的行级提示：列出「会被解析丢弃」的行（标题、列表、括注、shownotes 等，
 * 与 `parseListenScript` 的 NON_DIALOGUE_LINE 同口径）。解析本身按既有容错继续，
 * 这里只做可见性提示，不阻止保存。
 */
const PODCAST_DROPPED_LINE =
  /^(?:#{1,6}\s|[-*_]{3,}$|\||>|[-*+]\s|\d+\.\s|[（(【\[]|本期|参考|嘉宾|时间轴|制作|剪辑|音乐|BGM|片头|片尾|开场|结束|完$|THE END|Shownotes|简介|标题|封面)/i

export function podcastScriptIssues(script: string, segmentsCount: number): string[] {
  const issues: string[] = []
  if (segmentsCount === 0) {
    issues.push(t('解析不出任何对白：每行请以「A：」或「B：」开头。'))
    return issues
  }
  const lines = script.replace(/\r\n?/g, '\n').split('\n')
  let speakerLines = 0
  for (const line of lines) {
    if (PODCAST_TURN_LINE.test(line)) speakerLines += 1
  }
  if (speakerLines === 0) issues.push(t('这一版没有 A/B 台词行，播放会退回单音色朗读。'))
  const dropped = lines.filter((line) => line.trim() && !PODCAST_TURN_LINE.test(line) && PODCAST_DROPPED_LINE.test(line.trim()))
  for (const line of dropped.slice(0, 5)) {
    issues.push(`${t('这些行没有 A/B 标记，不会朗读：')}${line.trim().slice(0, 30)}`)
  }
  return issues
}

/** 台账备注关联导出文件名：已有备注保留，追加「导出文件：x.mp3」，重复关联不叠加。 */
export function mergePublicationNote(existing: string | null | undefined, fileName: string): string {
  const stamp = `${t('导出文件')}：${fileName}`
  const trimmed = existing?.trim() ?? ''
  if (!trimmed) return stamp
  if (trimmed.includes(fileName)) return trimmed
  return `${trimmed}（${stamp}）`
}

export function ListenPanel({
  title,
  text,
  scope,
  demo = false,
  contentId = null,
  podcast = null,
  episodes,
  onPodcastChanged,
  onPodcastWholeBook,
  onSettingsChanged,
  onClose,
}: ListenPanelProps): JSX.Element {
  useLocale()
  // —— 播客升级（v0.3）：选集 / 脚本编辑 / 段级重做的状态 ——
  const [epIndex, setEpIndex] = useState(0)
  const episode = episodes && episodes.length > 0 ? (episodes[Math.min(epIndex, episodes.length - 1)] ?? null) : null
  const baseText = episode ? episode.text : text
  const podcastCtx: ListenPodcastContext | null = episode
    ? {
        chapterId: episode.chapterId,
        artifactId: episode.artifactId,
        scope: `chapter:${episode.chapterId}`,
        meta: episode.meta ?? null,
        run: episode.run ?? null,
      }
    : podcast
  // `podcastCtx` 每次渲染都可能是新对象（宿主常传内联字面量），需要重置时的快照走 ref，
  // 避免把它放进 effect 依赖后每次渲染都触发复位（切章会丢编辑草稿与续听位置）。
  const podcastCtxRef = useRef(podcastCtx)
  useEffect(() => {
    podcastCtxRef.current = podcastCtx
  })
  const [scriptOverride, setScriptOverride] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(podcastCtx?.artifactId ?? null)
  const [regenBusy, setRegenBusy] = useState<number | null>(null)
  const [savedFileName, setSavedFileName] = useState<string | null>(null)
  const [bookAudioBusy, setBookAudioBusy] = useState(false)
  // 换集 / 换内容时丢弃未保存的编辑与覆盖稿，并把台账锚点切到新集上。
  useEffect(() => {
    setScriptOverride(null)
    setEditing(false)
    setRegenBusy(null)
    setSavedFileName(null)
    setActiveArtifactId(podcastCtxRef.current?.artifactId ?? null)
  }, [baseText])
  // 截断状态由内容派生，不放 state：切章节时 `text` 变了它就自己跟着变，
  // 不会像 `notice` 那样被复位逻辑覆盖掉。
  const { text: spokenText, truncated } = useMemo(() => listenSourceText(scriptOverride ?? baseText), [scriptOverride, baseText])
  const segments = useMemo(() => parseListenScript(spokenText), [spokenText])
  const dialogue = segments.some((segment) => segment.speaker !== null)
  const activeTitle = episode ? episode.title : title
  const resumeScope = episode ? `chapter:${episode.chapterId}` : scope
  const initialResume = useMemo(() => readResumeIndex(resumeScope, segments.length), [resumeScope, segments.length])
  const [index, setIndex] = useState(initialResume)
  const [playing, setPlaying] = useState(false)
  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [prefetch, setPrefetch] = useState(() => {
    try {
      return localStorage.getItem('reading-notes-tts-prefetch') !== 'off'
    } catch {
      return true
    }
  })
  const [sleepMinutes, setSleepMinutes] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(
    initialResume > 0 ? t('已从上次位置继续') : null,
  )
  const [ttsStatus, setTtsStatus] = useState<TtsStatus | null>(null)
  const [voiceA, setVoiceA] = useState(DEFAULT_VOICE_A)
  const [voiceB, setVoiceB] = useState(DEFAULT_VOICE_B)
  const [voiceEn, setVoiceEn] = useState('')
  const [audioLoading, setAudioLoading] = useState(false)
  const [fullAudioUrl, setFullAudioUrl] = useState<string | null>(null)
  const [fullAudioBase64, setFullAudioBase64] = useState<string | null>(null)
  const [fullAudioMp3Base64, setFullAudioMp3Base64] = useState<string | null>(null)
  const [fullAudioDuration, setFullAudioDuration] = useState(0)
  const [gapSeconds, setGapSeconds] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [minimized, setMinimized] = useState(false)
  /**
   * 发表台账：`anchorId` 是这次音频对应的那份生成内容（没有就不显示记录区），
   * `audioSaved` 表示整章音频已经真的落到磁盘上——只有那一刻才出现记录区，
   * 生成完但没保存的状态下让用户登记「发表」会记下一件其实没发生的事。
   */
  const [anchorId, setAnchorId] = useState<string | null>(contentId)
  const [audioSaved, setAudioSaved] = useState(false)
  const exportCancelRef = useRef(false)
  const currentRef = useRef<HTMLButtonElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioCache = useRef(new Map<string, string>())
  const audioInFlight = useRef(new Map<string, Promise<string>>())

  /**
   * 把单句缓存裁到 `AUDIO_CACHE_LIMIT` 以内。
   * `Map` 按插入顺序迭代，所以从最老的开始淘汰；正在播放的那一条跳过——它还没播完时
   * revoke 会让 `<audio>` 后续的 seek/缓冲拿不到数据。
   */
  function trimAudioCache(): void {
    const cache = audioCache.current
    if (cache.size <= AUDIO_CACHE_LIMIT) return
    const playing = audioRef.current?.src ?? null
    for (const [key, url] of cache) {
      if (cache.size <= AUDIO_CACHE_LIMIT) break
      if (url === playing) continue
      cache.delete(key)
      URL.revokeObjectURL(url)
    }
  }
  const userPausedRef = useRef(false)
  const voiceSaveRef = useRef<Promise<unknown>>(Promise.resolve())

  function changeVoice(which: 'a' | 'b', value: string): void {
    const nextA = which === 'a' ? value : voiceA
    const nextB = which === 'b' ? value : voiceB
    if (which === 'a') setVoiceA(value)
    else setVoiceB(value)
    voiceSaveRef.current = voiceSaveRef.current
      .then(async () => {
        const current = await bridge.getSettings()
        const saved = await bridge.saveSettings({
          provider: current.provider,
          baseUrl: current.baseUrl,
          model: current.model,
          qwenTtsVoiceA: nextA,
          qwenTtsVoiceB: nextB,
        })
        onSettingsChanged?.(saved)
        setNotice(t('已保存为默认音色。'))
      })
      // 保存默认音色失败不能静默：否则用户以为已经存上，下次打开还是旧音色（#14）。
      .catch((err: unknown) => {
        reportRendererError('listen-save-voices', err)
        setNotice(t('默认音色保存失败，请重试。'))
      })
  }

  const remoteVoice = (segmentSpeaker: 'A' | 'B' | null, segmentText: string): string =>
    chooseTtsVoice({ speaker: segmentSpeaker, text: segmentText, voiceA, voiceB, voiceEn })

  /**
   * 这一句实际走哪个引擎。主进程按 voice id 决定用千问还是本机语音，
   * 所以用系统音色表反查：命中系统音色表就是本机合成，否则按千问算。
   */
  function engineLabel(segmentIndex: number): string {
    const segment = segments[segmentIndex]
    if (!segment) return t('语音合成')
    const voice = remoteVoice(segment.speaker, segment.text)
    const isSystem = (ttsStatus?.system.voices ?? []).some((item) => item.id === voice)
    return isSystem ? t('系统语音') : t('千问 TTS')
  }

  async function synthesizeSegment(segmentIndex: number): Promise<string> {
    const segment = segments[segmentIndex]
    if (!segment) throw new Error(t('找不到要合成的句子。'))
    if (!ttsStatus?.qwen.configured && !ttsStatus?.system.available) {
      throw new Error(t('还没有可用的语音合成：配置千问 TTS Key，或使用 macOS 内置语音。'))
    }
    const voice = remoteVoice(segment.speaker, segment.text)
    const key = `${voice}:${segment.text}`
    const cached = audioCache.current.get(key)
    if (cached) return cached
    const inFlight = audioInFlight.current.get(key)
    if (inFlight) return inFlight
    const promise = (async () => {
      const audio = await bridge.synthesizeTts({ text: segment.text, voice })
      const binary = atob(audio.base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      // Blob URL 比超长 data: URL 的媒体管线更稳，避免播到一半被浏览器挂起。
      const url = URL.createObjectURL(new Blob([bytes], { type: audio.mime }))
      audioCache.current.set(key, url)
      trimAudioCache()
      return url
    })()
    audioInFlight.current.set(key, promise)
    try {
      return await promise
    } finally {
      audioInFlight.current.delete(key)
    }
  }

  useEffect(() => {
    void bridge
      .getTtsStatus()
      .then((status) => {
        setTtsStatus(status)
        if (status.qwen.configured) {
          setVoiceA(status.qwen.voiceA)
          setVoiceB(status.qwen.voiceB)
          setVoiceEn(status.qwen.voiceEn)
        } else {
          const zh = status.system.voices.filter((voice) => voice.language.startsWith('zh'))
          const en = status.system.voices.filter((voice) => voice.language.startsWith('en'))
          const first = zh[0] ?? status.system.voices[0]
          const second = zh[1] ?? status.system.voices.find((voice) => voice.id !== first?.id)
          setVoiceA(first?.id ?? '')
          setVoiceB(second?.id ?? first?.id ?? '')
          setVoiceEn(en[0]?.id ?? '')
        }
      })
      // 语音状态读不到时音色下拉会是空的：落日志并提示，不要让用户对着空白发呆（#14）。
      .catch((err: unknown) => {
        reportRendererError('listen-tts-status', err)
        setNotice(t('读取语音合成状态失败，音色列表可能不完整。'))
      })
  }, [])

  useEffect(() => {
    exportCancelRef.current = true
    setFullAudioUrl((current) => {
      if (current) URL.revokeObjectURL(current)
      return null
    })
    setFullAudioBase64(null)
    setFullAudioMp3Base64(null)
    setFullAudioDuration(0)
    // 刚丢掉的音频不属于「已导出」了：记录区跟着一起收起来，否则会停在一份已经作废的导出上。
    setAudioSaved(false)
  }, [speed, voiceA, voiceB, voiceEn, gapSeconds])

  /** 台账锚点：播客稿覆盖保存后的最新版优先，其次调用方传的 id，再按 `scope`（整章朗读传的就是章节 id）找最近一条生成内容。 */
  useEffect(() => {
    if (activeArtifactId) {
      setAnchorId(activeArtifactId)
      return
    }
    if (contentId) {
      setAnchorId(contentId)
      return
    }
    const chapterId = resumeScope && /^[0-9a-f-]{36}$/i.test(resumeScope) ? resumeScope : null
    let cancelled = false
    void resolvePublicationAnchor({ chapterId }).then((id) => {
      if (!cancelled) setAnchorId(id)
    })
    return () => {
      cancelled = true
    }
  }, [contentId, resumeScope, activeArtifactId])

  /**
   * 内容 / scope 变化时复位播放位置。
   * 本组件在 App 里是常驻挂载（切章节只换 `text`/`scope`，不换组件），而 `initialResume`
   * 只用于首帧 `useState`：不复位的话新章节分段更少时 `index` 会越界——footer 显示 `5/3`、
   * 当前句为空、播放 effect 直接停播；`scope` 变了还会读到上一章的续听进度。
   * 必须排在下面 `saveResumeIndex` 的 effect 之前：本 effect 里的 `initialResume` 是渲染期
   * 就已算好的值（早于所有副作用），不会先被「旧 index 写到新 scope」污染。
   */
  useEffect(() => {
    setIndex(initialResume)
    setPlaying(false)
    setPaused(false)
    setAudioLoading(false)
    setError(null)
    userPausedRef.current = false
    setNotice(initialResume > 0 ? t('已从上次位置继续') : null)
    setAudioSaved(false)
  }, [initialResume, segments])

  useEffect(() => {
    // 写入前 clamp：换章节的那一帧 `index` 还是旧值，越界的续听位置没有意义。
    saveResumeIndex(resumeScope, Math.min(index, Math.max(0, segments.length - 1)), segments.length)
  }, [resumeScope, index, segments.length])

  useEffect(() => {
    if (!sleepMinutes) return
    const timer = window.setTimeout(() => {
      audioRef.current?.pause()
      setPlaying(false)
      setPaused(true)
      setSleepMinutes(0)
      setNotice(t('定时结束，已暂停播放。'))
    }, sleepMinutes * 60_000)
    return () => window.clearTimeout(timer)
  }, [sleepMinutes])

  useEffect(() => {
    currentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [index])

  useEffect(() => {
    if (!playing) return
    const segment = segments[index]
    if (!segment) {
      setPlaying(false)
      return
    }
    let cancelled = false
    let watchdog = 0
    setAudioLoading(true)
    setError(null)
    void (async () => {
      try {
        const url = await synthesizeSegment(index)
        if (cancelled) return
        // 预取下一句，减少句间停顿；可以关闭，避免未听先计费。
        if (prefetch && index + 1 < segments.length) {
          void synthesizeSegment(index + 1).catch(() => undefined)
        }
        const player = new Audio(url)
        player.preload = 'auto'
        player.playbackRate = speed
        audioRef.current = player
        let advanced = false
        const finishSegment = (): void => {
          if (cancelled || advanced) return
          advanced = true
          if (watchdog) window.clearInterval(watchdog)
          if (index + 1 < segments.length) setIndex(index + 1)
          else {
            clearResumeIndex(resumeScope)
            setSleepMinutes(0)
            setPlaying(false)
            setPaused(false)
            setAudioLoading(false)
          }
        }
        player.onended = finishSegment
        player.onerror = () => {
          if (cancelled) return
          setError(t('音频播放失败，可以点播放重试；如果一直失败，请在设置里换一个音色。'))
          setPlaying(false)
          setAudioLoading(false)
        }
        // 某些机器上媒体元素会在句尾不触发 ended；用时间进度做兜底。
        let lastTime = -1
        let lastProgressAt = Date.now()
        let retried = false
        watchdog = window.setInterval(() => {
          // `paused` 不能留在这一行 guard 里：留在里面时下面「被系统挂起后自动续播 / 超时提示」
          // 的分支永远不成立（恒为 false），整段兜底是死代码。
          if (cancelled || advanced) return
          // 句尾判定必须排在 paused 之前：`ended` 的媒体元素本身就是 paused，
          // 先走 paused 分支会对已经播完的句子再 `play()` 一次（从头重播）。
          if (player.ended || (Number.isFinite(player.duration) && player.duration > 0 && player.currentTime >= player.duration - 0.12)) {
            finishSegment()
            return
          }
          if (player.paused) {
            if (userPausedRef.current) {
              // 用户自己按的暂停：不干预，只把「最后有进展」的时间戳跟着走，
              // 免得恢复播放时拿着几分钟前的旧时间戳立刻判成卡住。
              lastProgressAt = Date.now()
              return
            }
            const stagnant = Date.now() - lastProgressAt
            if (stagnant > 2_000) void player.play().catch(() => undefined)
            if (stagnant > 8_000) {
              setError(t('音频被系统暂停了，可以点播放继续。'))
              setPlaying(false)
              setPaused(true)
            }
            return
          }
          if (player.currentTime > lastTime + 0.02) {
            lastTime = player.currentTime
            lastProgressAt = Date.now()
            retried = false
            return
          }
          if (Date.now() - lastProgressAt < 5_000) return
          if (!retried) {
            retried = true
            lastProgressAt = Date.now()
            void player.play().catch(() => undefined)
            return
          }
          setError(t('音频播放卡住了，已暂停；可以点播放继续。'))
          setPlaying(false)
          setPaused(true)
        }, 500)
        setAudioLoading(false)
        // 播放失败必须与合成失败分开报：自动播放策略、解码失败、媒体管线被系统打断
        // 都从 `play()` 抛错，一律归因成「千问 TTS 不可用」会把播放侧问题误导成配置问题
        // （只用系统语音的用户还会看到与自己无关的「千问」）。
        try {
          await player.play()
          setPaused(false)
        } catch (playErr) {
          if (cancelled) return
          setError(`${t('音频播放失败：')}${messageOf(playErr)}`)
          setPlaying(false)
          setAudioLoading(false)
          setPaused(true)
        }
      } catch (err) {
        if (cancelled) return
        setAudioLoading(false)
        setError(`${engineLabel(index)}${t(' 合成失败')}（${messageOf(err)}）`)
        setPlaying(false)
      }
    })()
    return () => {
      cancelled = true
      if (watchdog) window.clearInterval(watchdog)
      audioRef.current?.pause()
      audioRef.current = null
      userPausedRef.current = false
      setAudioLoading(false)
    }
  }, [playing, index, segments, speed, voiceA, voiceB, voiceEn, resumeScope, ttsStatus, prefetch])

  useEffect(
    () => () => {
      audioRef.current?.pause()
      audioRef.current = null
      for (const url of audioCache.current.values()) URL.revokeObjectURL(url)
      audioCache.current.clear()
      setFullAudioUrl((current) => {
        if (current) URL.revokeObjectURL(current)
        return null
      })
    },
    [],
  )

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        if (minimized) setMinimized(false)
        else onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [minimized, onClose])

  async function toggle(): Promise<void> {
    setError(null)
    if (audioLoading) {
      // 在线合成需要几秒；再次点击不应把正在生成的播放取消。
      return
    }
    // 系统语音也能播（synthesizeSegment 会回落到 macOS 内置语音），所以这里按「任一引擎可用」判断。
    if (!ttsStatus?.qwen.configured && !ttsStatus?.system.available) {
      setError(t('还没有可用的语音合成：配置千问 TTS Key，或使用 macOS 内置语音。'))
      return
    }
    if (!playing) {
      setPaused(false)
      setPlaying(true)
      return
    }
    if (paused) {
      userPausedRef.current = false
      void audioRef.current?.play()
      setPaused(false)
    } else {
      userPausedRef.current = true
      audioRef.current?.pause()
      setPaused(true)
    }
  }

  function jump(next: number): void {
    if (next < 0 || next >= segments.length) return
    if (next === index) {
      if (paused) {
        void audioRef.current?.play()
        setPaused(false)
      } else if (!playing) {
        setPlaying(true)
      }
      return
    }
    audioRef.current?.pause()
    audioRef.current = null
    userPausedRef.current = false
    setPaused(false)
    setIndex(next)
    setPlaying(true)
  }

  async function generateFullAudio(): Promise<void> {
    if (exporting) return
    // 整章音频导出走千问 TTS（按字符计费、可导出 mp3），系统语音只支持本地播放。
    if (!ttsStatus?.qwen.configured) {
      setError(t('千问 TTS 还没有配置，无法生成整章音频。'))
      return
    }
    const chars = segments.reduce((sum, segment) => sum + segment.text.length, 0)
    const pricePerK = Math.max(0, Number(ttsStatus?.qwen.pricePerK) || 0)
    const cost = estimateSpeechCost(chars, pricePerK)
    const estimate = cost === null ? '' : `，${t('按当前设置估算约')} ¥${cost.toFixed(2)}`
    const confirmed = await confirmDialog({
      title: t('生成整章音频'),
      message: `${t('将按')} ${segments.length} ${t('段')}、${t('共')} ${chars.toLocaleString()} ${t('字请求千问 TTS，按字符计费，可能产生费用；整章音频按原速导出')}${estimate}${t('。实际费用以百炼账单为准，继续？')}`,
      confirmLabel: t('继续生成'),
    })
    if (!confirmed) return
    setExporting(true)
    setExportProgress(0)
    setError(null)
    // 上一轮的「已取消」提示不能留到这一轮：新一轮正在生成时显示「已取消」会自相矛盾。
    setNotice(null)
    exportCancelRef.current = false
    audioRef.current?.pause()
    audioRef.current = null
    setPlaying(false)
    setPaused(false)
    try {
      // 按 `segmentIndex` 落位，顺序与串行版本逐段一致（合并音频依赖段序）。
      const parts = new Array<{ base64: string; mime: string }>(segments.length)
      const workers = Math.max(1, Math.min(FULL_AUDIO_CONCURRENCY, segments.length))
      let nextIndex = 0
      let finished = 0
      const worker = async (): Promise<void> => {
        for (;;) {
          const segmentIndex = nextIndex
          nextIndex += 1
          if (segmentIndex >= segments.length) return
          // 取消检查放在每次取段之前：取消后不再发起新的合成请求（一次计费请求发出去就退不掉）。
          if (exportCancelRef.current) throw new Error('cancelled')
          const segment = segments[segmentIndex]!
          const audio = await bridge.synthesizeTts({
            text: segment.text,
            voice: remoteVoice(segment.speaker, segment.text),
          })
          parts[segmentIndex] = { base64: audio.base64, mime: audio.mime }
          finished += 1
          // 进度按「已完成段数」推进：并发下完成的顺序与段序不同，用下标会让进度条回退。
          setExportProgress(finished)
        }
      }
      await Promise.all(Array.from({ length: workers }, worker))
      if (exportCancelRef.current) throw new Error('cancelled')
      const combined = await combineAudioSegments(parts, gapSeconds)
      // 合并完成就不再需要逐段的 base64：整章 WAV + MP3 已经在 `combined` 里，
      // 继续留着 `parts` 等于把同一章的音量再存一份（几百段时是几十 MB）。
      parts.length = 0
      const url = URL.createObjectURL(new Blob([combined.wav], { type: 'audio/wav' }))
      setFullAudioUrl((current) => {
        if (current) URL.revokeObjectURL(current)
        return url
      })
      setFullAudioBase64(combined.base64)
      setFullAudioMp3Base64(combined.mp3Base64)
      setFullAudioDuration(combined.duration)
    } catch (err) {
      if (err instanceof Error && err.message === 'cancelled') {
        // 取消原本被完全吞掉：进度条消失、什么提示都没有，用户分不清是「取消了」还是「出错了」。
        setNotice(t('已取消生成整章音频，已合成的部分不会保存。'))
      } else {
        const message = (err instanceof Error ? err.message : String(err))
          .replace(/^Error invoking remote method '[^']+':\s*/, '')
          .replace(/^Error:\s*/, '')
        setError(`${t('整章音频生成失败')}：${message}`)
      }
    } finally {
      setExporting(false)
    }
  }

  /**
   * 保存成功后立刻把对应的 base64 从 state 里放掉。
   *
   * 整章 WAV 的 base64 是原始字节的 1.33 倍（十分钟的单声道 44.1kHz 就有几十 MB），
   * 而它只在这一个按钮里被用到——文件已经落到磁盘上，继续驻留到关闭面板没有意义。
   * 两个保存按钮因此都以「base64 还在」为显示条件：清掉后按钮消失，不会留下一个点了没反应的空壳；
   * WAV 试听仍由 `fullAudioUrl`（Blob URL）提供。
   */
  async function saveFullAudio(): Promise<void> {
    if (!fullAudioBase64) return
    const fileName = `${t('页边')}-${activeTitle}-${t('整章')}.wav`
    try {
      const result = await bridge.saveAudio(fullAudioBase64, fileName)
      if (result.saved) {
        setError(null)
        setFullAudioBase64(null)
        setAudioSaved(true)
        setSavedFileName(result.path ?? fileName)
        setNotice(`${t('已导出')} ${result.path ?? fileName}`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function saveFullAudioMp3(): Promise<void> {
    if (!fullAudioMp3Base64) return
    const fileName = `${t('页边')}-${activeTitle}-${t('整章')}.mp3`
    try {
      const result = await bridge.saveAudio(fullAudioMp3Base64, fileName)
      if (result.saved) {
        setError(null)
        setFullAudioMp3Base64(null)
        setAudioSaved(true)
        setSavedFileName(result.path ?? fileName)
        setNotice(`${t('已导出')} ${result.path ?? fileName}`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  function cancelFullAudio(): void {
    exportCancelRef.current = true
  }

  /**
   * 台账联动（升级项四）：用户在面板里记一笔后，把刚才导出的文件名补写进该条备注。
   * 走既有 `publications:update`，不新增表；失败只提示，不影响已经写好的台账。
   */
  async function linkPublicationFile(publication: { id: string; note: string | null }): Promise<void> {
    const fileName = savedFileName
    if (!fileName) return
    const nextNote = mergePublicationNote(publication.note, fileName)
    if (nextNote === (publication.note ?? '').trim()) return
    try {
      await bridge.updatePublication(publication.id, { note: nextNote })
    } catch (err) {
      reportRendererError('listen-publication-note', err)
      setNotice(t('发表已记录，但导出文件名写入备注失败，可在内容库里手动补充。'))
    }
  }

  /**
   * 播客稿覆盖保存（升级项三）：走既有 `lab:artifact-save`，同 tool+scope 每次 save 追加一行，
   * `lab_artifact_versions` 天然就是版本快照（内容版本历史可回看），不做第二套存盘路径。
   */
  async function persistPodcastScript(next: string): Promise<boolean> {
    const ctx = podcastCtxRef.current
    if (!ctx) return false
    let metaObject: Record<string, unknown> = {}
    if (ctx.meta) {
      try {
        const parsed = JSON.parse(ctx.meta) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metaObject = parsed as Record<string, unknown>
      } catch {
        // 旧 meta 是坏 JSON：覆盖保存时重建最小 meta，而不是让编辑失败。
      }
    }
    const meta = {
      ...metaObject,
      request: metaObject.request ?? { tool: 'podcast' as const, chapterId: ctx.chapterId },
      chapterId: ctx.chapterId,
      label: typeof metaObject.label === 'string' && metaObject.label ? metaObject.label : activeTitle,
    }
    try {
      const saved = await saveLabArtifact('podcast', activeTitle, next, meta as unknown as Parameters<typeof saveLabArtifact>[3], ctx.scope)
      setScriptOverride(next)
      setActiveArtifactId(saved.id)
      onPodcastChanged?.()
      return true
    } catch (err) {
      reportRendererError('podcast-script-save', err)
      setError(`${t('脚本保存失败：')}${messageOf(err)}`)
      return false
    }
  }

  function startEditing(): void {
    setDraft(scriptOverride ?? baseText)
    setEditing(true)
    setError(null)
  }

  async function saveDraft(): Promise<void> {
    const parsedCount = parseListenScript(listenSourceText(draft).text).length
    if (parsedCount === 0) {
      setError(podcastScriptIssues(draft, 0)[0] ?? t('解析不出任何对白：每行请以「A：」或「B：」开头。'))
      return
    }
    if (await persistPodcastScript(draft)) {
      setEditing(false)
      setNotice(t('脚本已保存，旧版本保留在内容版本历史里。'))
    }
  }

  /** 段级重做（升级项三）：只重写这一个说话轮次，其余句子文本不变、单句缓存原样复用。 */
  async function regenerateTurn(segmentIndex: number): Promise<void> {
    const ctx = podcastCtxRef.current
    if (!ctx || regenBusy !== null) return
    const script = scriptOverride ?? baseText
    const turns = podcastTurnRanges(script)
    if (turns.length === 0) {
      setError(t('这份脚本不是 A/B 对白格式，无法按段重做；可以先编辑脚本。'))
      return
    }
    // 句 → 轮：按「连续同说话人」分组，再用组内首句在行级轮次里前缀定位（失败退回位置对齐）。
    let groupStart = segmentIndex
    while (groupStart > 0 && segments[groupStart - 1]?.speaker === segments[segmentIndex]?.speaker) groupStart -= 1
    let groupEnd = segmentIndex
    while (groupEnd + 1 < segments.length && segments[groupEnd + 1]?.speaker === segments[segmentIndex]?.speaker) groupEnd += 1
    let groupIndex = 0
    for (let i = 0; i < groupStart; i++) {
      if (i > 0 && segments[i]?.speaker !== segments[i - 1]?.speaker) groupIndex += 1
    }
    const groupText = segments.slice(groupStart, groupEnd + 1).map((item) => item.text).join('').replace(/\s+/g, '')
    const matched =
      turns.find((turn) => groupText && turn.text.replace(/\s+/g, '').startsWith(groupText.slice(0, 12))) ??
      turns[Math.min(groupIndex, turns.length - 1)]!
    const turnPosition = turns.indexOf(matched)
    setRegenBusy(turnPosition)
    setError(null)
    try {
      const before = turns.slice(Math.max(0, turnPosition - 3), turnPosition).map((turn) => `${turn.speaker}：${turn.text}`)
      const after = turns.slice(turnPosition + 1, turnPosition + 4).map((turn) => `${turn.speaker}：${turn.text}`)
      const line = await bridge.regeneratePodcastSegment({
        chapterId: ctx.chapterId,
        speaker: matched.speaker,
        current: matched.text,
        before,
        after,
      })
      const spliced = splicePodcastTurn(script, matched, line)
      const saved = await persistPodcastScript(spliced)
      if (saved) setNotice(t('这一段已重新生成；其余段音频复用缓存，播放到这一段会重新合成。'))
      else setError(t('重做结果没有保存成功，请重试。'))
    } catch (err) {
      setError(`${t('这段重做失败：')}${messageOf(err)}`)
    } finally {
      setRegenBusy(null)
    }
  }

  /**
   * 整本打包导出（升级项二）：把选集里每一章的脚本按段合成（逐句走主进程 TTS 缓存，
   * 听过的句子不再计费），拼成一个 MP3 一次性保存。并发与取消语义同「生成整章音频」。
   */
  async function generateBookPodcastAudio(): Promise<void> {
    if (!episodes || episodes.length < 2 || bookAudioBusy) return
    if (!qwenConfigured) {
      setError(t('千问 TTS 还没有配置，无法生成整本音频。'))
      return
    }
    const lists = episodes.map((item) => parseListenScript(listenSourceText(item.text).text))
    const flat = lists.flat()
    const chars = flat.reduce((sum, item) => sum + item.text.length, 0)
    const pricePerK = Math.max(0, Number(ttsStatus?.qwen.pricePerK) || 0)
    const cost = estimateSpeechCost(chars, pricePerK)
    const estimate = cost === null ? '' : `，${t('按当前设置估算约')} ¥${cost.toFixed(2)}`
    const confirmed = await confirmDialog({
      title: t('导出整本播客音频'),
      message: `${t('将按')} ${episodes.length} ${t('集')}、${t('共')} ${chars.toLocaleString()} ${t('字')}${t('请求千问 TTS 合成整本音频（已合成过的句子复用缓存不再计费）')}${estimate}${t('。实际费用以百炼账单为准，继续？')}`,
      confirmLabel: t('继续生成'),
    })
    if (!confirmed) return
    setBookAudioBusy(true)
    setExporting(true)
    setExportProgress(0)
    setError(null)
    setNotice(null)
    exportCancelRef.current = false
    let parts: Array<{ base64: string; mime: string } | undefined> = []
    try {
      parts = new Array(flat.length)
      let nextIndex = 0
      let finished = 0
      const worker = async (): Promise<void> => {
        for (;;) {
          if (exportCancelRef.current) throw new Error('cancelled')
          const globalIndex = nextIndex
          nextIndex += 1
          if (globalIndex >= flat.length) return
          // 反查该段属于哪一集（保持每集自己的上下文与音色分配）。
          let episodeIndex = 0
          let localIndex = globalIndex
          while (localIndex >= lists[episodeIndex]!.length) {
            localIndex -= lists[episodeIndex]!.length
            episodeIndex += 1
          }
          const segment = lists[episodeIndex]![localIndex]!
          const audio = await bridge.synthesizeTts({
            text: segment.text,
            voice: remoteVoice(segment.speaker, segment.text),
          })
          parts[globalIndex] = { base64: audio.base64, mime: audio.mime }
          finished += 1
          setExportProgress(finished)
        }
      }
      await Promise.all(Array.from({ length: Math.max(1, Math.min(FULL_AUDIO_CONCURRENCY, flat.length)) }, worker))
      if (exportCancelRef.current) throw new Error('cancelled')
      const combined = await combineAudioSegments(parts.filter(Boolean) as Parameters<typeof combineAudioSegments>[0], gapSeconds)
      const fileName = `${t('页边')}-${title}-${t('整本播客')}.mp3`
      const result = await bridge.saveAudio(combined.mp3Base64, fileName)
      if (result.saved) {
        setSavedFileName(result.path ?? fileName)
        setAudioSaved(true)
        setNotice(`${t('整本播客已导出')} · ${result.path ?? fileName}`)
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'cancelled') setNotice(t('已取消生成整本音频。'))
      else setError(`${t('整本音频导出失败')}：${messageOf(err)}`)
    } finally {
      parts.length = 0
      setBookAudioBusy(false)
      setExporting(false)
    }
  }

  /** 主进程队列（脚本+合成 MP3 模式）产出的整集音频导出：直接取队列文件保存到磁盘。 */
  async function exportRunAudio(target: 'book' | string): Promise<void> {
    const runId = podcastCtxRef.current?.run?.runId
    if (!runId) return
    try {
      const result = await bridge.exportBookPodcastAudio({ runId, target })
      if (result.saved) {
        setSavedFileName(result.path)
        setAudioSaved(true)
        setNotice(`${t('已导出')} ${result.path ?? ''}`)
      }
    } catch (err) {
      setError(`${t('导出失败：')}${messageOf(err)}`)
    }
  }

  const dialogRef = useDialogFocus<HTMLDivElement>(!minimized, onClose, 'button')
  // 遮罩误关统一走 useOverlayClose：只认主按钮、按下与松开都在遮罩自身的点击（#7 收尾）。
  const overlayClose = useOverlayClose(onClose)
  const qwenConfigured = Boolean(ttsStatus?.qwen.configured)
  const systemAvailable = Boolean(ttsStatus?.system.available)
  const configured = qwenConfigured || systemAvailable
  const model = qwenConfigured ? ttsStatus?.qwen.model || DEFAULT_TTS_MODEL : t('macOS 内置语音')
  const systemVoices = ttsStatus?.system.voices ?? []
  const aName = voiceA || ttsStatus?.qwen.voiceA || systemVoices[0]?.id || DEFAULT_VOICE_A
  const bName = voiceB || ttsStatus?.qwen.voiceB || systemVoices[1]?.id || DEFAULT_VOICE_B
  const voiceOptions = [
    ...(qwenConfigured ? ttsStatus?.qwen.voices ?? [] : systemVoices),
    ...(qwenConfigured ? systemVoices : ttsStatus?.qwen.voices ?? []),
  ].map((voice) => ({ value: voice.id, label: voice.label }))
  for (const id of [voiceA, voiceB]) {
    if (id && !voiceOptions.some((option) => option.value === id)) voiceOptions.push({ value: id, label: id })
  }

  if (minimized) {
    const segment = segments[index]
    return (
      <div className="listen-mini" role="region" aria-label={t('听读播放器')}>
        <div className="listen-mini-info">
          <span className="listen-mini-kicker">
            {t('听读')} · {index + 1}/{segments.length}
            {sleepMinutes > 0 ? ` · ${t('定时')} ${sleepMinutes} ${t('分钟')}` : ''}
          </span>
          <strong>{title}</strong>
          <span className={`listen-mini-sentence${error ? ' is-error' : ''}`}>
            {error || segment?.text || t('这一章没有可朗读的文字。')}
          </span>
        </div>
        <div className="listen-mini-actions">
          <button type="button" className="ghost-button small" onClick={() => jump(index - 1)} disabled={index === 0}>
            {t('上一句')}
          </button>
          <button
            type="button"
            className="primary-button small"
            onClick={() => void toggle()}
            disabled={!configured || segments.length === 0}
            title={configured ? undefined : t('还没有可用的语音合成：配置千问 TTS Key，或使用 macOS 内置语音。')}
          >
            {audioLoading ? t('生成中…') : !playing ? t('播放') : paused ? t('继续') : t('暂停')}
          </button>
          <button
            type="button"
            className="ghost-button small"
            onClick={() => jump(index + 1)}
            disabled={index >= segments.length - 1}
          >
            {t('下一句')}
          </button>
          <button type="button" className="ghost-button small" onClick={() => setMinimized(false)}>
            {t('展开')}
          </button>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="listen-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="listen-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('听读')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="listen-head">
          <div>
            <h2>{dialogue ? t('双人播客') : t('听读')}</h2>
            <p>{activeTitle}</p>
          </div>
          {podcastCtx && episodes && episodes.length > 1 ? (
            <div className="listen-episode-bar">
              <span>{t('选集')}</span>
              <Select
                className="listen-speed"
                value={String(Math.min(epIndex, episodes.length - 1))}
                onChange={(value) => setEpIndex(Number(value) || 0)}
                ariaLabel={t('选择播客集')}
                options={episodes.map((item, itemIndex) => ({ value: String(itemIndex), label: `${itemIndex + 1}. ${item.title}` }))}
              />
            </div>
          ) : null}
          <div className="listen-controls">
            <button type="button" className="ghost-button small" onClick={() => jump(index - 1)} disabled={index === 0}>
              {t('上一句')}
            </button>
            <button
              type="button"
              className="primary-button small"
              onClick={() => void toggle()}
              disabled={!configured || segments.length === 0}
              title={configured ? undefined : t('还没有可用的语音合成：配置千问 TTS Key，或使用 macOS 内置语音。')}
            >
              {audioLoading ? t('生成中…') : !playing ? t('播放') : paused ? t('继续') : t('暂停')}
            </button>
            <button
              type="button"
              className="ghost-button small"
              onClick={() => jump(index + 1)}
              disabled={index >= segments.length - 1}
            >
              {t('下一句')}
            </button>
            <Select
              className="listen-speed"
              value={String(speed)}
              onChange={(value) => setSpeed(Number(value))}
              ariaLabel={t('语速')}
              options={[
                { value: '0.8', label: '0.8×' },
                { value: '1', label: '1×' },
                { value: '1.2', label: '1.2×' },
                { value: '1.5', label: '1.5×' },
              ]}
            />
            <label className="listen-prefetch">
              <input
                type="checkbox"
                checked={prefetch}
                onChange={(event) => {
                  const next = event.target.checked
                  setPrefetch(next)
                  try {
                    localStorage.setItem('reading-notes-tts-prefetch', next ? 'on' : 'off')
                  } catch {
                    // 忽略。
                  }
                }}
              />
              {t('预取下一句')}
            </label>
            <span className="listen-timer">
              <span className="listen-timer-label">{t('定时')}</span>
              <Select
                className="listen-speed"
                value={String(sleepMinutes)}
                onChange={(value) => {
                  const next = Number(value)
                  setSleepMinutes(Number.isFinite(next) ? next : 0)
                  setNotice(next > 0 ? `${t('定时')} ${next} ${t('分钟')}` : null)
                }}
                ariaLabel={t('睡眠定时')}
                options={[
                  { value: '0', label: t('关闭') },
                  { value: '15', label: `15 ${t('分钟')}` },
                  { value: '30', label: `30 ${t('分钟')}` },
                  { value: '60', label: `60 ${t('分钟')}` },
                ]}
              />
            </span>
            <button type="button" className="icon-button" onClick={() => setMinimized(true)} aria-label={t('最小化')}>
              –
            </button>
            <button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
              <CloseIcon />
            </button>
          </div>
        </div>

        <div className="listen-engine-bar">
          <label>
            <span>{t('语音模型')}</span>
            <span className="listen-engine-name">{model}</span>
          </label>
          <label>
            <span>{t('A 音色')}</span>
            <Select
              className="listen-voice-select"
              value={voiceA}
              onChange={(value) => changeVoice('a', value)}
              ariaLabel={t('A 音色')}
              options={voiceOptions}
            />
          </label>
          <label>
            <span>{t('B 音色')}</span>
            <Select
              className="listen-voice-select"
              value={voiceB}
              onChange={(value) => changeVoice('b', value)}
              ariaLabel={t('B 音色')}
              options={voiceOptions}
            />
          </label>
          <span className="listen-engine-hint">
            {qwenConfigured
              ? t('千问 TTS · 阿里云百炼 · 按字符计费，文本会发送到该服务。')
              : systemAvailable
                ? t('使用 macOS 内置语音，完全在本机合成，不产生费用。')
                : demo
                  ? t('演示模式不包含语音合成；配置千问 TTS Key 后即可使用。')
                  : t('千问 TTS 还没有配置；请到右上角设置填写 Key，或先配置阿里云百炼主 Key。')}
          </span>
          <span className="listen-engine-hint">{t('更改 A/B 音色会保存为默认音色。')}</span>
        </div>

        <div className="listen-full-audio">
          <div className="listen-full-audio-head">
            <div>
              <strong>{t('整章音频')}</strong>
              <span>{t('一次生成并导出 WAV 或 MP3，适合播客或离线收听；播放速度只影响试听。')}</span>
            </div>
            <div className="listen-full-audio-actions">
              <label className="listen-gap-control">
                <span>{t('段落间隔')}</span>
                <Select
                  className="listen-gap"
                  value={String(gapSeconds)}
                  onChange={(value) => setGapSeconds(Number(value))}
                  ariaLabel={t('段落间隔')}
                  options={[
                    { value: '0', label: t('无间隔') },
                    { value: '0.5', label: `0.5 ${t('秒')}` },
                    { value: '1', label: `1 ${t('秒')}` },
                  ]}
                />
              </label>
              {exporting ? (
                <button type="button" className="ghost-button small" onClick={cancelFullAudio}>
                  {t('取消')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void generateFullAudio()}
                    disabled={segments.length === 0 || !configured || (bookAudioBusy ? true : exporting)}
                    title={!configured ? t('还没有可用的语音合成') : undefined}
                  >
                    {t('生成整章音频')}
                  </button>
                  {episodes && episodes.length > 1 && !exporting ? (
                    <button
                      type="button"
                      className="ghost-button small"
                      onClick={() => void generateBookPodcastAudio()}
                      disabled={bookAudioBusy || !qwenConfigured}
                    >
                      {bookAudioBusy ? t('生成中…') : t('整本打包导出')}
                    </button>
                  ) : null}
                  {podcastCtx?.run?.mode === 'script-audio' && !exporting && !bookAudioBusy ? (
                    <>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => void exportRunAudio(podcastCtx.chapterId)}
                      >
                        {t('导出本集 MP3')}
                      </button>
                      <button type="button" className="text-button" onClick={() => void exportRunAudio('book')}>
                        {t('导出整本 MP3')}
                      </button>
                    </>
                  ) : null}
                </>
              )}
              {fullAudioUrl && fullAudioBase64 ? (
                <button type="button" className="ghost-button small" onClick={() => void saveFullAudio()}>
                  {t('保存 WAV')}
                </button>
              ) : null}
              {fullAudioMp3Base64 ? (
                <button type="button" className="ghost-button small" onClick={() => void saveFullAudioMp3()}>
                  {t('保存 MP3')}
                </button>
              ) : null}
            </div>
          </div>
          {exporting ? (
            <div className="listen-full-audio-progress" role="status" aria-live="polite">
              <span>{t('正在生成')} {exportProgress} / {segments.length} {t('段')}</span>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${segments.length ? (exportProgress / segments.length) * 100 : 0}%` }} />
              </div>
            </div>
          ) : null}
          {fullAudioUrl ? (
            <audio className="listen-full-audio-player" controls src={fullAudioUrl} preload="metadata" />
          ) : null}
          {fullAudioDuration > 0 ? <span className="listen-full-audio-meta">{t('约')} {Math.ceil(fullAudioDuration / 60)} {t('分钟')}</span> : null}
          {audioSaved ? (
            <PublicationRecordPanel
              contentId={anchorId}
              itemTitle={activeTitle}
              preferredPlatforms={PODCAST_PUBLISH_PLATFORMS}
              onRecorded={(publication) => void linkPublicationFile(publication)}
            />
          ) : null}
        </div>

        {ttsStatus && !configured ? (
          <div className="listen-engine-setup">
            <strong>{t('千问 TTS 还没有配置')}</strong>
            <p>
              {t('请打开右上角设置，在「千问 TTS（阿里云百炼）」里填写 Key；如果主模型已经选了阿里云百炼，Key 留空即可复用。文本会发送到该服务，按字符计费。')}
            </p>
          </div>
        ) : null}

        {truncated ? (
          <div className="inline-notice" role="status">
            {t('这一章正文超过 5 万字，听读与整章音频只覆盖前 5 万字。')}
          </div>
        ) : null}
        {notice ? <div className="inline-notice" role="status">{notice}</div> : null}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}

        {podcastCtx ? (
          <div className="listen-podcast-actions">
            <button type="button" className="text-button" onClick={startEditing} disabled={editing}>
              {editing ? t('编辑中…') : t('编辑脚本')}
            </button>
            {onPodcastWholeBook ? (
              <button type="button" className="text-button" onClick={onPodcastWholeBook}>
                {t('整本书播客化')}
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="listen-body">
          {editing ? (
            <div className="listen-script-edit">
              <textarea
                className="listen-script-textarea"
                value={draft}
                rows={16}
                onChange={(event) => setDraft(event.target.value)}
                aria-label={t('编辑播客脚本')}
              />
              {podcastScriptIssues(draft, parseListenScript(listenSourceText(draft).text).length).map((issue) => (
                <p key={issue} className="listen-script-issue">
                  {issue}
                </p>
              ))}
              <div className="listen-script-edit-actions">
                <button type="button" className="primary-button small" onClick={() => void saveDraft()}>
                  {t('保存脚本')}
                </button>
                <button type="button" className="ghost-button small" onClick={() => setEditing(false)}>
                  {t('取消')}
                </button>
              </div>
            </div>
          ) : segments.length === 0 ? (
            <p className="listen-empty">{t('这一章没有可朗读的文字。')}</p>
          ) : (
            segments.map((segment, segmentIndex) => {
              const isTurnEnd =
                dialogue &&
                podcastCtx &&
                (segmentIndex === segments.length - 1 || segments[segmentIndex + 1]?.speaker !== segment.speaker)
              return (
                <div className={`listen-sentence-row${segmentIndex === index ? ' is-current' : ''}`} key={segmentIndex}>
                  <button
                    ref={segmentIndex === index ? currentRef : undefined}
                    type="button"
                    className={`listen-sentence${segmentIndex === index ? ' is-current' : ''}`}
                    onClick={() => jump(segmentIndex)}
                  >
                    {segment.speaker ? (
                      <span className={`listen-speaker speaker-${segment.speaker.toLowerCase()}`}>{segment.speaker}</span>
                    ) : null}
                    <span className="listen-sentence-text">{segment.text}</span>
                  </button>
                  {isTurnEnd ? (
                    <button
                      type="button"
                      className="listen-turn-regen text-button"
                      disabled={regenBusy !== null}
                      title={t('只重写这一段对白并重新合成这一段音频，其余段复用缓存')}
                      onClick={() => void regenerateTurn(segmentIndex)}
                    >
                      {regenBusy !== null ? t('重做中…') : t('重新生成此段')}
                    </button>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
        <p className="listen-foot">
          {`${t('千问 TTS')} · ${model} · A ${aName} · B ${bName}`}
          {' · '}{t('点击任意一句从这里开始')} · {index + 1}/{segments.length}
        </p>
      </div>
    </div>
  )
}
