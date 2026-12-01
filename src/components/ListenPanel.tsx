import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type { SettingsView, TtsStatus } from '../../shared/types.js'
import { combineAudioSegments } from '../lib/audio-export.js'
import { messageOf } from '../lib/errors.js'
import { reportRendererError } from '../lib/report-error.js'
import { t, useLocale } from '../lib/i18n.js'
import { chooseTtsVoice, parseListenScript } from '../lib/listen-script.js'
import { estimateSpeechCost } from '../lib/tts-cost.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Select } from './Select.js'

interface ListenPanelProps {
  title: string
  text: string
  scope?: string
  demo?: boolean
  onSettingsChanged?(settings: SettingsView): void
  onClose(): void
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

export function ListenPanel({
  title,
  text,
  scope,
  demo = false,
  onSettingsChanged,
  onClose,
}: ListenPanelProps): JSX.Element {
  useLocale()
  // 截断状态由内容派生，不放 state：切章节时 `text` 变了它就自己跟着变，
  // 不会像 `notice` 那样被复位逻辑覆盖掉。
  const { text: spokenText, truncated } = useMemo(() => listenSourceText(text), [text])
  const segments = useMemo(() => parseListenScript(spokenText), [spokenText])
  const dialogue = segments.some((segment) => segment.speaker !== null)
  const initialResume = useMemo(() => readResumeIndex(scope, segments.length), [scope, segments.length])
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
  }, [speed, voiceA, voiceB, voiceEn, gapSeconds])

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
  }, [initialResume, segments])

  useEffect(() => {
    // 写入前 clamp：换章节的那一帧 `index` 还是旧值，越界的续听位置没有意义。
    saveResumeIndex(scope, Math.min(index, Math.max(0, segments.length - 1)), segments.length)
  }, [scope, index, segments.length])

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
            clearResumeIndex(scope)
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
  }, [playing, index, segments, speed, voiceA, voiceB, voiceEn, scope, ttsStatus, prefetch])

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
    try {
      const result = await bridge.saveAudio(fullAudioBase64, `${t('页边')}-${title}-${t('整章')}.wav`)
      if (result.saved) {
        setError(null)
        setFullAudioBase64(null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function saveFullAudioMp3(): Promise<void> {
    if (!fullAudioMp3Base64) return
    try {
      const result = await bridge.saveAudio(fullAudioMp3Base64, `${t('页边')}-${title}-${t('整章')}.mp3`)
      if (result.saved) {
        setError(null)
        setFullAudioMp3Base64(null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  function cancelFullAudio(): void {
    exportCancelRef.current = true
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
            <p>{title}</p>
          </div>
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
                <button
                  type="button"
                  className="ghost-button small"
                  onClick={() => void generateFullAudio()}
                  disabled={segments.length === 0 || !configured}
                  title={!configured ? t('还没有可用的语音合成') : undefined}
                >
                  {t('生成整章音频')}
                </button>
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

        <div className="listen-body">
          {segments.length === 0 ? (
            <p className="listen-empty">{t('这一章没有可朗读的文字。')}</p>
          ) : (
            segments.map((segment, segmentIndex) => (
              <button
                key={segmentIndex}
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
            ))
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
