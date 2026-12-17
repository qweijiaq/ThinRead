import { t } from './i18n.js'

export const RESUME_PREFIX = 'reading-notes-listen-'
const RESUME_MAX_AGE = 30 * 24 * 60 * 60 * 1000

/**
 * 单句音频 Blob URL 的缓存上限（句）。
 *
 * 每合成一句就 `createObjectURL` 一个 Blob 并永久留在 `audioCache` 里，只在面板卸载时统一
 * revoke：播完/预读过的句子越多，整章驻留的音频字节就越多（几百段的章节是几十上百 MB）。
 * 保留当前句前后约一屏的量足够支撑「上一句/下一句」和预读，超出的按插入顺序淘汰并立即 revoke。
 */
export const AUDIO_CACHE_LIMIT = 24

/**
 * 千问 TTS 的兜底音色与模型 ID（#235）。
 *
 * 真值在主进程 `electron/settings.ts` 的 `QWEN_TTS_DEFAULTS`，但渲染层不能 import 主进程模块
 * （`pnpm check:boundaries`）。这些 ID 原先在本文件里散落 5 处（两个 state 初值、两个显示名兜底、
 * 一个模型名兜底），改一处漏一处就会出现「下拉框显示龙安欢、实际请求用另一个音色」这类
 * 只有听出来才能发现的漂移，所以至少在本文件收成一份。
 */
export const DEFAULT_VOICE_A = 'longanhuan_v3.1'
export const DEFAULT_VOICE_B = 'xunanchuan_v3.1'
export const DEFAULT_TTS_MODEL = 'qwen-audio-3.1-tts-flash'

/**
 * 整章音频导出时同时在飞的合成请求数。
 *
 * 逐段串行等待 `bridge.synthesizeTts` 时，几百段的章节总耗时 = 段数 × 单段往返（含主进程
 * 与千问的 HTTP 时间），用户要干等十几分钟。按 3 路并发后总耗时约降到 1/3（实测见修复日志：
 * 60 段 × 120ms 时延，串行 7.2s → 3 路 2.5s），结果仍按 `segmentIndex` 落位，段序不变。
 * 上限不敢再放大：千问 TTS 有 QPS 限制，一次开太多会撞 429，而失败的那一段除非整章重来，
 * 用户没有单独的「重试这一段」入口。取消语义不变——取消后不再发起新的合成请求。
 */
export const FULL_AUDIO_CONCURRENCY = 3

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
export const MAX_LISTEN_CHARS = 50_000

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

/** 读取续播位置索引。 */
export function readResumeIndex(scope: string | undefined, total: number): number {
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

/** 保存续播位置索引。 */
export function saveResumeIndex(scope: string | undefined, index: number, total: number): void {
  if (!scope || total <= 0) return
  try {
    localStorage.setItem(`${RESUME_PREFIX}${scope}`, JSON.stringify({ index, total, at: Date.now() }))
  } catch {
    // 本地续听位置写不进去不影响播放。
  }
}

/** 清空续播位置索引。 */
export function clearResumeIndex(scope: string | undefined): void {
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

/** 校验播客脚本并返回问题列表。 */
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

