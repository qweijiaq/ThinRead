export type ListenSpeaker = 'A' | 'B' | null

export interface ListenSegment {
  speaker: ListenSpeaker
  text: string
}

/**
 * 说话人行。**不能带 `i` 标志**：`[ABＡＢ]` 会因此也匹配小写 `a:`/`b:`，于是
 * Markdown 定义列表（`- a: 苹果`）、英文列举行都被当成对白——`hasSpeakerLabels` 被置真后
 * 整篇按对白处理，未标记的正文行全部被丢弃。脚本里的 A/B 标记本就大写。
 */
const SPEAKER_LINE = /^\s*(?:[-*]\s*)?(?:主持人\s*)?([ABＡＢ])\s*(?:[（(][^）)]{0,20}[）)])?\s*[：:]\s*(.*)$/

/**
 * 舞台说明：只吃掉「整段就是标记词」的括号内容。
 * 以前写成 `[（(]\s*(?:笑|…|A|B)[^）)]{0,20}[）)]`，`[^）)]{0,20}` 这截会把
 * `（Apple）`、`（AI 时代）`、`（笑容满面）`、`（音乐厅门口）` 整段抹掉，朗读时静默丢词。
 * 现在只匹配 `（笑）`、`（停顿）`、`[音乐]` 这类标记词独占括号的形式，括号必须成对。
 */
const STAGE_DIRECTION = /(?:[（(]\s*(?:笑|笑声|停顿|掌声|音乐|镜头|旁白|主持人)\s*[）)]|[\[【]\s*(?:笑|笑声|停顿|掌声|音乐|镜头|旁白|主持人)\s*[\]】])/gi

/** `（A）`/`[B]` 这种音色标记同样要求括号内只有标记本身。 */
const SPEAKER_ASIDE = /(?:[（(]\s*[ABＡＢ]\s*[）)]|[\[【]\s*[ABＡＢ]\s*[\]】])/gi

/** 规范化说话人。 */
function normalizeSpeaker(value: string): 'A' | 'B' {
  return value.toUpperCase() === 'Ａ' || value.toUpperCase() === 'A' ? 'A' : 'B'
}

/** 清理口语文本。 */
function cleanSpokenText(value: string): string {
  return value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    // 去掉「（第二章第一节）」「（《书名》第二章）」这类出处引用，不要把章节号读出来。
    .replace(/[（(][^（）()]{0,60}第[一二三四五六七八九十百零\d]+\s*[章节][^（）()]{0,40}[）)]/g, '')
    .replace(/[【\[][^【】\[\]]{0,60}第[一二三四五六七八九十百零\d]+\s*[章节][^【】\[\]]{0,40}[】\]]/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // 只去掉**成对**的 Markdown 强调标记，保留单个 `*`/`_`/`~`：以前一次性删掉所有
    // `*_`~` 会把 `20~30 分钟` 读成「2030 分钟」、把 `2*3` 和 `snake_case` 里的符号吞掉。
    // 单标记规则要求「前面是非单词字符」且「后面紧跟单词字符」之外的情况才算强调，
    // 因此 `2*3*4`、`snake_case_name` 不会被当成斜体。
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])/g, '$1$2')
    // 单下划线只处理 `_斜体_`（两侧必须是非单词字符），`snake_case`、`__init__` 一律保留：
    // 双下划线的 `__x__` 与 Python dunder 无法区分，宁可留标记也不吞掉代码标识符。
    .replace(/(^|[^\w_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\w_])/g, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(STAGE_DIRECTION, '')
    .replace(SPEAKER_ASIDE, '')
    .replace(/^[#>\s*\-+]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const NON_DIALOGUE_LINE =
  /^(?:#{1,6}\s|[-*_]{3,}$|\||>|[-*+]\s|\d+\.\s|[（(【\[]|本期|参考|嘉宾|时间轴|制作|剪辑|音乐|BGM|片头|片尾|开场|结束|完$|THE END|Shownotes|简介|标题|封面)/i

/** 判断续段。 */
function isContinuation(line: string): boolean {
  if (NON_DIALOGUE_LINE.test(line)) return false
  if (SPEAKER_LINE.test(line)) return false
  return true
}

/** 去掉行首/行尾的 Markdown 强调标记，避免 `**A：**` 被当成普通文章。 */
const ROLE_LINE = /^(?:主持人|主播|嘉宾|作者)\s*[ABＡＢ]?\s*[：:]\s*(.*)$/i
/** 角色说明的正文上限：再长就说明这是真实对白，不是「提问、推进」这种职能标签。 */
const ROLE_DESCRIPTION_MAX_CHARS = 12
/** 句末标点：出现了就不是职能标签。 */
const SENTENCE_END = /[。！？!?；;…]/

/**
 * 判断一行是否「可能是角色说明」。注意这只是候选：`主持人A：欢迎来到本期节目`
 * 同样很短、同样没有句末标点，单看这一行无法与 `主持人 A：提问、推进` 区分。
 */
function isRoleDescriptionCandidate(line: string): boolean {
  const match = ROLE_LINE.exec(line)
  if (!match) return false
  const text = (match[1] ?? '').replace(/[*_`\s]/g, '')
  if (!text || text.length > ROLE_DESCRIPTION_MAX_CHARS) return false
  return !SENTENCE_END.test(text)
}

/**
 * 只有「连续 ≥2 行」的短角色说明才当角色表整体跳过。
 * 以前 ROLE_LINE 无条件先于 SPEAKER_LINE 命中并 `continue`：
 * ①`SPEAKER_LINE` 里特意写的 `(?:主持人\s*)?` 分支永远走不到（死代码）；
 * ②形如 `主持人A：欢迎来到本期节目` 的真实对白被整行丢弃，而它又让
 *   `hasSpeakerLabels` 为真、命名说话人识别被关掉，成片内容静默消失。
 * 现在单行落回 SPEAKER_LINE 正常解析，只有成块的职能说明才丢。
 */
function roleDescriptionLines(lines: string[]): Set<number> {
  const result = new Set<number>()
  let run: number[] = []
  /** 将连续的角色行区间标记为角色描述。 */
  const flush = (): void => {
    if (run.length >= 2) for (const index of run) result.add(index)
    run = []
  }
  lines.forEach((rawLine, index) => {
    const line = cleanSpeakerLine(rawLine)
    if (!line) {
      flush()
      return
    }
    if (isRoleDescriptionCandidate(line)) run.push(index)
    else flush()
  })
  flush()
  return result
}

const NON_SPEAKER_NAMES = new Set([
  '本期', '参考', '嘉宾', '时间轴', '制作', '剪辑', '音乐', 'BGM', '片头', '片尾',
  '开场', '结束', '简介', '标题', '封面', '问题', '回答', '总结', '注意', '说明',
  '来源', '正文', '目录', '附录', '注释', '声明', '版权', 'THE END', 'Shownotes',
])

/** 英文元信息标签（`PS：`、`Note：`、`URL：`）不是说话人。 */
const ASCII_METADATA_NAMES = new Set([
  'ps', 'p', 'note', 'notes', 'tip', 'tips', 'example', 'source', 'url', 'link',
  'http', 'https', 'www', 'see', 'ref', 'warning', 'comment', 'answer', 'question',
  'summary', 'appendix', 'chapter', 'part', 'time', 'date',
])

const NAMED_LINE = /^([\u4e00-\u9fa5A-Za-z]{1,6})(?:[（(][^）)]{0,10}[）)])?\s*[：:]\s*(.*)$/

/**
 * 命名说话人识别。假阳性代价很高：凑够两个假名字就会让整篇走对白分支，
 * 纯正文行既匹配不到 `SPEAKER_LINE` 也不是续行，会被整篇丢弃。
 * 因此对 `PS：`/`Note：`/`https://…` 这类行显式设卡。
 */
function detectNamedSpeakers(lines: string[]): string[] {
  const counts = new Map<string, number>()
  for (const raw of lines) {
    const line = cleanSpeakerLine(raw)
    if (!line || /^#{1,6}\s/.test(line) || ROLE_LINE.test(line)) continue
    const match = NAMED_LINE.exec(line)
    if (!match) continue
    const name = match[1]!.trim()
    const body = (match[2] ?? '').trim()
    if (!name || /^[ABＡＢ]$/i.test(name) || NON_SPEAKER_NAMES.has(name)) continue
    if (/(本期|参考|说明|来源|版权|声明|时间轴|Shownotes)/i.test(name)) continue
    if (body.length < 2) continue
    // `https://example.com/a` 的正文以 `//` 开头，`www.example.com` 同理：这是链接不是对白。
    if (body.startsWith('//') || /^www\./i.test(body)) continue
    if (/^[A-Za-z]/.test(name)) {
      // 英文名要求首字母大写的单词形态：全小写/全大写缩写（`https`、`PS`）一律不算。
      if (!/^[A-Z][a-z]/.test(name)) continue
      if (ASCII_METADATA_NAMES.has(name.toLowerCase())) continue
    }
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const names = [...counts.entries()].filter(([, count]) => count >= 1).map(([name]) => name)
  return names.length >= 2 ? names.slice(0, 6) : []
}

/** 清理说话人行。 */
function cleanSpeakerLine(value: string): string {
  return value.trim().replace(/^[*_`]+/, '').replace(/[*_`]+$/, '').trim()
}

/**
 * 折行拼接：中文折行不留空格是对的，英文硬换行会拼成 `helloworld` 这类粘连词，
 * 因此只在「前一段以 ASCII 字母/数字结尾」且「后一段以 ASCII 字母/数字开头」时补空格。
 */
function joinContinuation(previous: string, next: string): string {
  if (!previous) return next
  return /[A-Za-z0-9]$/.test(previous) && /^[A-Za-z0-9]/.test(next)
    ? `${previous} ${next}`
    : `${previous}${next}`
}

/** 拆分句子。 */
function splitSentences(value: string): string[] {
  const parts = value
    .split(/(?<=[。！？!?；;])/)
    .map((item) => item.trim())
    .filter(Boolean)
  // 引号、括号等收尾符号本身不是一句话，并回上一句，避免读成单独的“””。
  for (let index = 1; index < parts.length; index++) {
    while (/^[”’」』】）)\]]/.test(parts[index]!)) {
      parts[index - 1] += parts[index]![0]
      parts[index] = parts[index]!.slice(1).trimStart()
      if (!parts[index]) {
        parts.splice(index, 1)
        index--
        break
      }
    }
  }
  return parts.filter(Boolean)
}

/**
 * 解析带 A/B 标记的对白或普通章节。A/B 只用于分配音色，
 * 不会进入朗读文本；章节文本则按句子切成单播音色。
 */
export function parseListenScript(source: string): ListenSegment[] {
  const lines = source
    .replace(/\r\n?/g, '\n')
    .replace(/\[第 \d+ 页\]/g, '')
    .split('\n')
  const hasSpeakerLabels = lines.some((line) => SPEAKER_LINE.test(cleanSpeakerLine(line)))
  const namedSpeakers = hasSpeakerLabels ? [] : detectNamedSpeakers(lines)
  const namedMap = new Map(namedSpeakers.map((name, index) => [name, index % 2 === 0 ? ('A' as const) : ('B' as const)]))

  if (!hasSpeakerLabels && namedMap.size === 0) {
    const text = cleanSpokenText(lines.join('\n'))
    return splitSentences(text).map((text) => ({ speaker: null, text }))
  }

  const roleLines = roleDescriptionLines(lines)
  const turns: Array<{ speaker: 'A' | 'B'; text: string }> = []
  let current: { speaker: 'A' | 'B'; text: string } | null = null
  for (const [index, rawLine] of lines.entries()) {
    const line = cleanSpeakerLine(rawLine)
    if (!line || /^#{1,6}\s/.test(line) || /^[-*_]{3,}$/.test(line)) continue
    // 「主持人 A：提问、推进」这类角色说明不是对白；单行的 `主持人A：…` 仍按对白解析。
    if (roleLines.has(index)) continue
    const match = SPEAKER_LINE.exec(line)
    const namedMatch = !match && namedMap.size > 0 ? NAMED_LINE.exec(line) : null
    const namedSpeaker = namedMatch ? namedMap.get(namedMatch[1]!.trim()) : undefined
    if (match || namedSpeaker) {
      const text = cleanSpokenText(match ? (match[2] ?? '') : (namedMatch?.[2] ?? ''))
      current = { speaker: match ? normalizeSpeaker(match[1] ?? 'A') : namedSpeaker!, text }
      turns.push(current)
      continue
    }
    // 只接受“上一句还没说完”的折行；其余一律视为标题、旁白、shownotes 或舞台说明，不朗读。
    // 注意 current.text 为空也要接住：`A：` 独占一行、正文在下一行是很常见的转写格式，
    // 以前会被判定成「不是续行」直接丢掉，整段对白静默消失。
    if (!current || !isContinuation(line)) continue
    const text = cleanSpokenText(line)
    if (!text) continue
    current.text = joinContinuation(current.text, text)
  }

  return turns.flatMap((turn) =>
    splitSentences(turn.text).map((text) => ({ speaker: turn.speaker, text })),
  )
}

/** 纯英文段落优先使用英文音色；其余按 A/B 角色分配，B 留空时复用 A。 */
export function chooseTtsVoice(options: {
  speaker: 'A' | 'B' | null
  text: string
  voiceA: string
  voiceB: string
  voiceEn: string
}): string {
  if (options.voiceEn && /[A-Za-z]/.test(options.text) && !/[一-鿿]/.test(options.text)) {
    return options.voiceEn
  }
  if (options.speaker === 'B') return options.voiceB || options.voiceA
  return options.voiceA || options.voiceB
}
