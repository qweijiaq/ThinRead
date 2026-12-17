import { normalizeForMatch } from '../html.js'

/**
 * 按句切分原文（审计项五「句子边界连续匹配」与审计项四句级回退共用）。
 * - CJK 句末标点（。！？）后直接切；
 * - ASCII .!? 需要后随空白才切，避免拆碎「3.5」「e.g.」这类小写跟随；
 * - 段落边界（空行）与换行后紧跟句首标点处切开；段内软换行不算边界
 *   （归一化本就删空白，避免把排版换行误判成拼接点）。
 * 缩写句读（「Dr. Smith」）可能被误切成两句——调用方（verifyQuote）对此有注释说明权衡。
 * 注意：切分只消耗空白与换行，句末标点保留在句内，因此
 * `normalizeForMatch` 后逐句拼接仍等于整段归一化结果。
 */
export function splitRawSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？])(?=\S)|(?<=[。！？])\s+|(?<=[.!?])\s+|\n{2,}|\n(?=[。！？])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
}

/**
 * 读薄稿超过提炼窗口时按段自动切分（审计项一）。
 * 旧实现只在超时/解析失败后才拆半，正常请求下 `text.slice(0, 26_000)`
 * 会把 26k 之后的内容静默丢掉——后段卡片永远不存在，也不报错。
 * 现在超过窗口就递归拆段（复用 splitTextForRetry 的段落中点拆分），
 * 每段独立提炼后由调用方合并去重；确实拆不动的段才退回截断。
 */

// ─── 归一化与工具 ─────────────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 选择字段。 */
export function pickField(obj: Record<string, unknown>, names: string[]): unknown {
  const normalized = new Map<string, unknown>()
  for (const [key, value] of Object.entries(obj)) {
    normalized.set(key.toLowerCase().replace(/[_\s-]/g, ''), value)
  }
  for (const name of names) {
    const value = normalized.get(name.toLowerCase().replace(/[_\s-]/g, ''))
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

/** 从任意值安全提取非空文本。 */
export function textOfValue(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map(textOfValue).filter(Boolean).join('\n')
  if (isRecord(value)) {
    for (const key of ['text', 'content', 'value', 'point', 'claim', 'name', 'concept', 'term']) {
      const text = textOfValue(value[key])
      if (text) return text
    }
  }
  return ''
}

// 只剥「列表标记」本身，不无差别吞掉数字与点号：
// 「2008年，金融危机…」不能被裁成「年，…」，「3.1 系统动力学」也不能丢掉「3.1」。
// 标记 = 项目符号（- * •）、有序号（1. / 1) / 1、，要求后面跟空白），
// 或括号序号（(1) / （1），括号本身是标记，可不带空白）。
export const BULLET_MARKER = /^\s*(?:[-*•]+\s+|\d+[.)、]\s+|[（(]\d+[)）]\s*)/
export const BULLET_MARKER_COMPACT = /^\s*(?:[（(]\d+[)）]|\d+[)）])\s*/

/** 去除列表符号。 */
export function stripBullet(value: string): string {
  const marker = BULLET_MARKER.exec(value) ?? BULLET_MARKER_COMPACT.exec(value)
  return (marker ? value.slice(marker[0].length) : value).trim()
}

/** 清理要点。 */
export function cleanPoint(value: string): string {
  // 模型有时把整段列表塞进 point：跳过标题行，取第一条真正的主张。
  for (const line of value.split(/\n+/)) {
    if (/^#{1,6}\s/.test(line)) continue
    const cleaned = stripBullet(line).replace(/\*\*/g, '').trim()
    if (cleaned) return cleaned
  }
  return ''
}

/**
 * 章节句子索引：整章归一化正文 + 已切句并归一化的句子表。
 * 一次卡片归一化要跑几十次引文校验，每次重算都是「正则清洗整章 + 重新切句」，
 * 所以由调用方建一次、按引用传下去；`grams` 只给需要 bigram 的路径按需填充。
 */
export interface ChapterSentenceIndex {
  normalizedText: string
  sentences: Array<{ raw: string; normalized: string; grams: Set<string> | null }>
  /** 句子边界表（引文校验用，含短句）；首次用到才建。 */
  verify: VerifyBoundaries | null
}

/** 构建章节索引。 */
export function buildChapterIndex(chapterText: string): ChapterSentenceIndex {
  const sentences = chapterText
    .split(/(?<=[。！？!?])|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 8 && sentence.length <= 260)
    .map((raw) => ({ raw, normalized: normalizeForMatch(raw), grams: null as Set<string> | null }))
  return { normalizedText: normalizeForMatch(chapterText), sentences, verify: null }
}

/**
 * 归一化文本里的句子结束偏移表：ends[i] 是第 i 句（按 splitRawSentences 切分）
 * 在 normalizedText 中的结束位置。splitRawSentences 只消耗空白，句末标点保留在句内，
 * 所以逐句 normalizeForMatch 拼接与整段 normalizeForMatch 逐字符相等，偏移可以直接复用。
 */
export interface VerifyBoundaries {
  normalizedText: string
  ends: number[]
}

/** 构建校验边界。 */
export function buildVerifyBoundaries(chapterText: string): VerifyBoundaries {
  const ends: number[] = []
  let normalizedText = ''
  for (const sentence of splitRawSentences(chapterText)) {
    normalizedText += normalizeForMatch(sentence)
    ends.push(normalizedText.length)
  }
  return { normalizedText, ends }
}

/** 确保校验边界。 */
export function ensureVerifyBoundaries(index: ChapterSentenceIndex, chapterText: string): VerifyBoundaries {
  index.verify ??= buildVerifyBoundaries(chapterText)
  return index.verify
}

/** 取句子（或任意归一化文本）的去重二元字集合，按需构建并挂到索引上复用。 */
function gramsOf(value: string): Set<string> {
  const result = new Set<string>()
  for (let at = 0; at < value.length - 1; at++) result.add(value.slice(at, at + 2))
  return result
}

/** 确保句子索引里的二元字集合已构建，避免同一句在每张卡片校验时重复切片。 */
function ensureSentenceGrams(sentence: ChapterSentenceIndex['sentences'][number]): Set<string> {
  sentence.grams ??= gramsOf(sentence.normalized)
  return sentence.grams
}

/** ends 里第一个 > at 的下标，即偏移 at 落在哪一句；at 越界时返回 ends.length。 */
export function sentenceAt(ends: number[], at: number): number {
  let lo = 0
  let hi = ends.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ends[mid]! > at) hi = mid
    else lo = mid + 1
  }
  return lo
}

/** 找出原文里与模型引文最接近的整句；找不到就返回空，绝不保留改写过的“假引用”。 */
/** 当模型引文是改写时，用知识点本身去找原文里最接近的整句；找不到就不给引用。 */
export function findSupportingSentence(
  point: string,
  chapterText: string,
  index?: ChapterSentenceIndex,
): string {
  const needle = normalizeForMatch(point)
  if (needle.length < 8) return ''
  const grams = gramsOf(needle)
  if (grams.size === 0) return ''
  const { sentences } = index ?? buildChapterIndex(chapterText)
  let best = ''
  let bestScore = 0
  for (const sentence of sentences) {
    const hayGrams = ensureSentenceGrams(sentence)
    let hits = 0
    for (const gram of grams) if (hayGrams.has(gram)) hits++
    const score = hits / Math.sqrt(grams.size * Math.max(1, hayGrams.size))
    if (hits >= 4 && score > bestScore) {
      bestScore = score
      best = sentence.raw
    }
  }
  return bestScore >= 0.25 ? best : ''
}

/** 在章节正文中查找与引用最匹配的证据。 */
export function bestEvidence(quote: string, chapterText: string, index?: ChapterSentenceIndex): string {
  const trimmed = quote.trim().replace(/^[“”"'‘’「」『』]+|[“”"'‘’「」『』]+$/g, '').trim()
  if (!trimmed) return ''
  if (verifyQuote(trimmed, chapterText, index)) return trimmed
  const needle = normalizeForMatch(trimmed)
  if (needle.length < 6) return ''
  const { sentences } = index ?? buildChapterIndex(chapterText)
  const grams = gramsOf(needle)
  if (grams.size === 0) return ''
  let best = ''
  let bestScore = 0
  // 句子侧同样是二元字集合：每个 gram 查表 O(1)，不再对整句反复 includes。
  for (const sentence of sentences) {
    const hayGrams = ensureSentenceGrams(sentence)
    let hits = 0
    for (const gram of grams) if (hayGrams.has(gram)) hits++
    const score = hits / grams.size
    if (score > bestScore) {
      bestScore = score
      best = sentence.raw
    }
  }
  return bestScore >= 0.72 ? best : ''
}

/** 列出的值。 */
export function listOfValues(value: unknown): unknown[] {
  if (isRecord(value) && ('point' in value || 'claim' in value || 'content' in value || 'text' in value)) {
    return [value]
  }
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    return value
      .split(/\n|[；;]/)
      .map((item) => item.trim())
      .filter(Boolean)
  }
  if (isRecord(value)) return Object.values(value)
  return []
}

/** 将任意值安全转换为限定长度的字符串数组。 */
export function coerceStrings(value: unknown, limit: number): string[] {
  const result: string[] = []
  for (const item of listOfValues(value)) {
    const text = stripBullet(textOfValue(item))
    if (text) result.push(text)
    if (result.length >= limit) break
  }
  return result
}

/** 从文本中提取并解析 JSON 内容。 */
export function parseJsonFromText(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim()
  const candidates: string[] = []
  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(cleaned.slice(firstBrace, lastBrace + 1))
  const firstBracket = cleaned.indexOf('[')
  const lastBracket = cleaned.lastIndexOf(']')
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    candidates.push(cleaned.slice(firstBracket, lastBracket + 1))
  }
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown
    } catch {
      // 尝试下一个候选片段。
    }
  }
  throw new Error('模型返回的内容不是有效 JSON。')
}

/** 统计字符。 */
export function countChars(value: string): number {
  return value.replace(/\s+/g, ' ').trim().length
}

/** 引文最短门槛：归一化后 6 个字符是绝对下限（旧行为），语种相关下限见 meetsQuoteLengthFloor。 */
export const MIN_VERIFY_CHARS = 6
/** 中文（CJK 主）引文按归一化字数计。 */
export const MIN_VERIFY_CJK_CHARS = 12
/** 英文等按空格分词的引文按词数计。 */
export const MIN_VERIFY_LATIN_WORDS = 5

/**
 * 长度下限按文字系统分别计（审计项五之一）：
 * 6 个字符的碎片（「相当于再进化」）不足以证明模型真的抄了原文，
 * 中文要求 ≥12 字，按词分写的语言要求 ≥5 词。
 */
export function meetsQuoteLengthFloor(rawQuote: string, needle: string): boolean {
  const cjk = (needle.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length
  if (cjk * 2 >= needle.length || cjk >= 8) return needle.length >= MIN_VERIFY_CJK_CHARS
  const words = rawQuote.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []
  return words.length >= MIN_VERIFY_LATIN_WORDS
}

/** 引用必须能在本章正文里找到，找不到就不给“已校验”标记。 */
/**
 * 引文校验（审计项五：收紧为「句子边界连续匹配」）。
 *
 * 旧实现把全部标点空格删掉后做子串匹配，造成两类误判：
 * 1) 6 字碎片命中——一个碰巧出现的短碎片就被盖章「作者原话」；
 * 2) 跨句拼接——标点归一化后消失，「A 句中后段 + 相邻 B 句前段」这种
 *    原文中并不连续的缝合串照样命中。
 * 现在的规则：引文归一化后必须是本章归一化正文的连续命中（保持逐字可回查），
 * 且命中的落点要么完整落在单句内，要么跨句时至少一端对齐句子边界
 * （等于“从原文连续截取”，允许掐头或去尾，不允许中段两头都掐的拼接）；
 * 长度按文字系统设下限（中文 ≥12 字、分词语言 ≥5 词）。
 *
 * 向后兼容说明：本函数只作用于新生成的笔记；历史数据里已标 verified 的
 * 引文不会重算，UI 展示逻辑不变。副作用是含缩写的句读（「Dr. Smith」）
 * 可能被切成多句，两头都不对齐的连续引文会被误拒——误拒只丢「已验证」
 * 标记、不丢引用本身，相比误收假引用的误导性，这个取舍是可接受的。
 */
export function verifyQuote(quote: string, chapterText: string, index?: ChapterSentenceIndex): boolean {
  const trimmed = quote.trim()
  const needle = normalizeForMatch(trimmed)
  if (needle.length < MIN_VERIFY_CHARS) return false
  if (!meetsQuoteLengthFloor(trimmed, needle)) return false
  const { normalizedText, ends } = index
    ? ensureVerifyBoundaries(index, chapterText)
    : buildVerifyBoundaries(chapterText)
  if (normalizedText.length === 0 || ends.length === 0) return false
  let at = normalizedText.indexOf(needle)
  let probes = 0
  while (at !== -1 && probes < 32) {
    probes += 1
    const end = at + needle.length
    const startIndex = sentenceAt(ends, at)
    const endIndex = sentenceAt(ends, end - 1)
    if (startIndex === endIndex) return true
    const startsAligned = at === 0 || (startIndex > 0 && at === ends[startIndex - 1])
    const endsAligned = end === normalizedText.length || end === ends[endIndex]
    if (startsAligned || endsAligned) return true
    at = normalizedText.indexOf(needle, at + 1)
  }
  return false
}

export const STOPWORDS = new Set([
  '一个', '我们', '他们', '自己', '这个', '那个', '因为', '所以', '但是', '如果', '就是', '不是', '可以',
  '没有', '什么', '这样', '那样', '已经', '还是', '或者', '而且', '然后', '以及', '对于', '关于',
  '作者', '读者', '这一章', '本章', '最后', '许多', '并不', '而是', '真正',
])

/** 统计并提取文本中的高频关键词。 */
export function extractKeywords(text: string): string[] {
  const counts = new Map<string, number>()
  for (const match of text.matchAll(/[一-鿿]{2,4}/g)) {
    const word = match[0]
    if (STOPWORDS.has(word)) continue
    if (word.includes('章') || /^第.{1,3}[节页]/.test(word)) continue
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  const ranked = [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([word]) => word)
  return ranked.length > 0 ? ranked : ['演示模式']
}
