/**
 * 轻量检索：不建索引，直接从当前章节里挑出和问题最相关的段落。
 * 目的是替代「每轮都把整章重发一遍」，而不是做完整的语义检索。
 */
export function queryTerms(query: string): string[] {
  const normalized = query.toLowerCase().replace(/[^\p{Script=Han}a-z0-9]+/gu, ' ').trim()
  const terms = new Set<string>()
  for (const word of normalized.split(/\s+/)) {
    if (/^[a-z0-9]{2,}$/.test(word)) terms.add(word)
  }
  const han = normalized.replace(/[^\p{Script=Han}]/gu, '')
  for (let index = 0; index < han.length - 1; index++) terms.add(han.slice(index, index + 2))
  return [...terms].filter((term) => !/^(的是|了|和|与|在|这|那|一个|我们|可以|什么|怎么)$/.test(term))
}

/** 拉丁/数字词要求整词命中：`ai` 不该命中 said/main/email，`14` 不该命中 2014。 */
const ASCII_TERM = /^[a-z0-9]+$/
const WORD_CHAR = /[a-z0-9]/

export function scoreText(text: string, terms: string[]): number {
  if (terms.length === 0) return 0
  const lower = text.toLowerCase()
  let score = 0
  for (const term of terms) {
    const bounded = ASCII_TERM.test(term)
    let from = 0
    while (true) {
      const index = lower.indexOf(term, from)
      if (index < 0) break
      from = index + term.length
      if (!bounded) {
        score += 1
        continue
      }
      const before = index > 0 ? lower[index - 1]! : ''
      const after = lower[index + term.length] ?? ''
      if ((before && WORD_CHAR.test(before)) || (after && WORD_CHAR.test(after))) continue
      score += 1
    }
  }
  return score
}

/** 段落之间的连接符也占预算：不计入时返回值会比调用方给的 budget 长出 2×(n-1) 个字符。 */
const PASSAGE_SEPARATOR = '\n\n'
/** 填到这个比例就停手，剩下的零头留给「前后各带一段」和分隔符。 */
const FILL_RATIO = 0.9

/** 从长文本里挑出和查询最相关的段落，保持原文顺序；没有命中时退回开头。 */
export function retrievePassages(text: string, query: string, budget: number): string {
  // 预算是外部传进来的数字，必须规整成有限非负整数：`NaN` 会让下面所有比较恒为 false，
  // 于是把整章原文一次性塞进 prompt（token 成本失控）；负数则会让「装不下」判断错乱。
  const limit = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : 0
  if (limit === 0) return ''
  const paragraphs = text
    .split(/\n{2,}|(?<=[。！？!?])\s+/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length >= 12)
  if (paragraphs.length === 0) return text.slice(0, limit)
  const terms = queryTerms(query)
  const scored = paragraphs.map((paragraph, index) => ({
    paragraph,
    index,
    score: scoreText(paragraph, terms),
  }))
  // 全零命中等于是「没有可用于排序的信号」：直接退回章节开头，而不是随便挑一两段。
  if (scored.every((row) => row.score === 0)) return text.slice(0, limit)
  const picked = new Set<number>()
  let used = 0
  /** 追加一段后的总长度：段落本身 + 与已有段落之间的连接符。 */
  const costOf = (length: number): number => length + (picked.size > 0 ? PASSAGE_SEPARATOR.length : 0)
  for (const row of [...scored].sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (row.score === 0 && picked.size > 0) break
    const cost = costOf(row.paragraph.length)
    if (used + cost > limit) continue
    picked.add(row.index)
    used += cost
    if (used >= limit * FILL_RATIO) break
  }
  if (picked.size === 0) return text.slice(0, limit)
  // 命中段落前后各带一段，避免抽出的句子失去上下文。
  for (const index of [...picked]) {
    for (const neighbor of [index - 1, index + 1]) {
      if (neighbor < 0 || neighbor >= paragraphs.length || picked.has(neighbor)) continue
      const cost = costOf(paragraphs[neighbor]!.length)
      if (used + cost > limit) continue
      picked.add(neighbor)
      used += cost
    }
  }
  return [...picked]
    .sort((a, b) => a - b)
    .map((index) => paragraphs[index])
    .join(PASSAGE_SEPARATOR)
}
