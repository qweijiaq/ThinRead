




import type { 
  LabDuplicatePair } from '../../shared/types.js'















import { 
  listMapNotes } from '../db.js'












export { runBookPodcastQueue, podcastSegments } from './lab-podcast.js'
export type { PodcastQueueDeps, PodcastQueueEpisodeInput, PodcastQueueEpisodeResult, PodcastQueueEvent, PodcastQueueOutcome, PodcastSegment } from './lab-podcast.js'










export const DUPLICATE_CARD_KINDS = new Set(['point', 'claim'])
export const MIN_DUPLICATE_SEMANTIC = 0.9
export const MIN_DUPLICATE_LEXICAL = 0.45
export const STRONG_DUPLICATE_LEXICAL = 0.82

/** 规范化可比较文本。 */
export function normalizeComparable(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** 统计文本二元字符出现次数。 */
export function bigramCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (let index = 0; index < text.length - 1; index++) {
    const gram = text.slice(index, index + 2)
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  return counts
}

export interface PreparedCard {
  note: ReturnType<typeof listMapNotes>['notes'][number]
  text: string
  grams: Map<string, number>
}

/** 预处理笔记文本用于查重。 */
export function prepareCard(note: PreparedCard['note']): PreparedCard {
  const text = normalizeComparable(note.content || note.title)
  return { note, text, grams: bigramCounts(text) }
}

/** 语义只负责召回；真正是否重复要正文有足够重合，避免同主题卡片被误删。 */
export function lexicalOverlap(left: PreparedCard, right: PreparedCard, overlap?: number): number {
  if (!left.text || !right.text) return 0
  if (left.text === right.text) return 1
  const shorter = left.text.length <= right.text.length ? left.text : right.text
  const longer = left.text.length <= right.text.length ? right.text : left.text
  // 包含度按长度比例算：固定 0.9 会让「15 字相同前缀」和「整段重复」拿到同一个分数，
  // 却又在 Dice 上被长卡拖低，最终分数没有区分力。
  const containment = shorter.length >= 12 && longer.includes(shorter) ? shorter.length / longer.length : 0
  let shared = overlap
  if (shared === undefined) {
    const leftGrams = left.text.length <= right.text.length ? left.grams : right.grams
    const rightGrams = left.text.length <= right.text.length ? right.grams : left.grams
    shared = 0
    for (const [gram, count] of leftGrams) {
      const other = rightGrams.get(gram)
      if (other) shared += Math.min(count, other)
    }
  }
  const total = Math.max(0, left.text.length - 1) + Math.max(0, right.text.length - 1)
  const dice = total > 0 ? (2 * shared) / total : 0
  return Math.max(containment, dice)
}

/** 重复检测是两两比较，必须给扫描量一个上限；超限时在日志里明确说明只扫了一部分。 */
export const DUPLICATE_SCAN_PAGE = 500
export const DUPLICATE_SCAN_MAX = 5_000

/** 按「书 + 章节」分组：去重只在同一章节内发生，分组后不必再跨全库两两比较。 */
export function groupDuplicateCandidates(): PreparedCard[][] {
  const groups = new Map<string, PreparedCard[]>()
  let offset = 0
  let scanned = 0
  let total = 0
  while (offset < DUPLICATE_SCAN_MAX) {
    const page = listMapNotes(DUPLICATE_SCAN_PAGE, offset)
    total = page.total
    if (page.notes.length === 0) break
    for (const note of page.notes) {
      if (!DUPLICATE_CARD_KINDS.has(note.kind) || !note.chapterId) continue
      const key = `${note.bookId}\u0000${note.chapterId}`
      const bucket = groups.get(key)
      if (bucket) bucket.push(prepareCard(note))
      else groups.set(key, [prepareCard(note)])
    }
    scanned += page.notes.length
    offset += page.notes.length
    if (offset >= total) break
  }
  if (scanned < total) {
    console.warn(`[lab] 重复卡片检测只扫描了前 ${scanned}/${total} 条卡片，更早的卡片没有参与比较。`)
  }
  return [...groups.values()]
}

/** 基于文本相似度查找重复笔记对。 */
export function findDuplicateNotes(): LabDuplicatePair[] {
  const pairs: Array<{ keep: PreparedCard; merge: PreparedCard; score: number }> = []
  for (const candidates of groupDuplicateCandidates()) {
    const count = candidates.length
    if (count < 2) continue
    const postings = new Map<string, number[]>()
    const identical = new Map<string, number[]>()
    for (let index = 0; index < count; index++) {
      const card = candidates[index]!
      if (card.text) {
        const same = identical.get(card.text)
        if (same) same.push(index)
        else identical.set(card.text, [index])
      }
      for (const gram of card.grams.keys()) {
        const list = postings.get(gram)
        if (list) list.push(index)
        else postings.set(gram, [index])
      }
    }
    const overlaps = new Map<number, Map<number, number>>()
    for (let index = 0; index < count; index++) {
      const card = candidates[index]!
      for (const [gram, gramCount] of card.grams) {
        const list = postings.get(gram)
        if (!list || list.length < 2) continue
        for (const other of list) {
          if (other <= index) continue
          const right = candidates[other]!
          const paired = Math.min(gramCount, right.grams.get(gram) ?? 0)
          if (paired === 0) continue
          let row = overlaps.get(index)
          if (!row) {
            row = new Map()
            overlaps.set(index, row)
          }
          row.set(other, (row.get(other) ?? 0) + paired)
        }
      }
    }
    const pairKeys = new Set<number>()
    for (const [index, row] of overlaps) {
      for (const other of row.keys()) pairKeys.add(index * count + other)
    }
    for (const list of identical.values()) {
      if (list.length < 2) continue
      for (let a = 0; a < list.length; a++) {
        for (let b = a + 1; b < list.length; b++) {
          pairKeys.add(list[a]! * count + list[b]!)
        }
      }
    }
    for (const key of [...pairKeys].sort((a, b) => a - b)) {
      const index = Math.floor(key / count)
      const other = key % count
      const left = candidates[index]!
      const right = candidates[other]!
      const lexical = lexicalOverlap(left, right, overlaps.get(index)?.get(other) ?? 0)
      const semantic =
        left.note.vector && right.note.vector && left.note.vector.length === right.note.vector.length
          ? cosine(left.note.vector, right.note.vector)
          : 0
      if (
        lexical < STRONG_DUPLICATE_LEXICAL &&
        (semantic < MIN_DUPLICATE_SEMANTIC || lexical < MIN_DUPLICATE_LEXICAL)
      ) {
        continue
      }
      const score = Math.round((semantic > 0 ? (semantic + lexical) / 2 : lexical) * 100) / 100
      pairs.push({ keep: left, merge: right, score })
    }
  }
  return pairs
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map(({ keep, merge, score }) => ({
      keepId: keep.note.id,
      keepTitle: keep.note.title,
      keepBookTitle: keep.note.bookTitle,
      keepChapterId: keep.note.chapterId,
      keepChapterTitle: keep.note.chapterTitle,
      keepPreview: keep.note.preview,
      mergeId: merge.note.id,
      mergeTitle: merge.note.title,
      mergeBookTitle: merge.note.bookTitle,
      mergeChapterId: merge.note.chapterId,
      mergeChapterTitle: merge.note.chapterTitle,
      mergePreview: merge.note.preview,
      score,
    }))
}

/** 对话只保留最近 6 轮原文，更早的压成摘要，避免每轮重发整段历史。 */

export function cosine(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let index = 0; index < a.length; index++) {
    dot += a[index]! * b[index]!
    na += a[index]! * a[index]!
    nb += b[index]! * b[index]!
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb)
}
