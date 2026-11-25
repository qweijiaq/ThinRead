import { useMemo, type JSX } from 'react'

import type { Note } from '../../shared/types.js'
import { t } from '../lib/i18n.js'

interface SentenceCheckProps {
  content: string
  evidenceNotes: Note[]
  onJumpQuote(quote: string): void
}

interface EvidenceMatch {
  note: Note
  score: number
  /** true = 命中原文摘录（「有依据」）；false = 只是标题/正文相近，只能算「可能相关」（#146）。 */
  viaQuote: boolean
}

interface SentenceRow {
  text: string
  heading: boolean
  match: EvidenceMatch | null
}

/**
 * 匹配阈值与权重集中在这里，不再硬编码在循环里（#146）。
 * quote 是「原文依据」本身，权重 1；标题/正文相近只说明相关，权重压到 0.82 / 0.55，
 * 并且仅凭它们命中时不会升格成「有依据」——否则 0.55 × 0.62 ≈ 0.34 就能过阈值，
 * 而「标题相近」并不代表这句话被原文支撑。
 */
const MATCH_THRESHOLD = 0.34
const CONTENT_WEIGHT = 0.82
const TITLE_WEIGHT = 0.55
/**
 * 「包含即满分」的最小长度（#145）。normalize 会去掉空白与标点，像「引言」「AI」「小结」这种
 * 只剩 1~3 个字的卡片标题，任何包含它的句子都会被判成 1.0，再乘权重仍高于阈值，
 * 整章会被误标成「有依据」。过短时直接走 bigram 相似度。
 */
const MIN_CONTAINMENT_LENGTH = 4

function normalize(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
}

function bigrams(value: string): Set<string> {
  const chars = [...value]
  const result = new Set<string>()
  for (let index = 0; index < chars.length - 1; index++) {
    result.add(`${chars[index]}${chars[index + 1]}`)
  }
  return result
}

function similarity(left: string, right: string): number {
  const a = normalize(left)
  const b = normalize(right)
  if (!a || !b) return 0
  const shorterLength = Math.min([...a].length, [...b].length)
  if (shorterLength >= MIN_CONTAINMENT_LENGTH && (a.includes(b) || b.includes(a))) return 1
  const first = bigrams(a)
  const second = bigrams(b)
  if (first.size === 0 || second.size === 0) return 0
  let overlap = 0
  for (const item of first) if (second.has(item)) overlap++
  return (2 * overlap) / (first.size + second.size)
}

function bestEvidence(sentence: string, notes: Note[]): EvidenceMatch | null {
  let best: EvidenceMatch | null = null
  for (const note of notes) {
    const quote = note.quote?.trim()
    // 没有原文摘录的卡片不参与打分：它给不出「回到原文」的位置。
    if (!quote) continue
    const quoteScore = similarity(sentence, quote)
    const contentScore = similarity(sentence, note.content) * CONTENT_WEIGHT
    const titleScore = similarity(sentence, note.title) * TITLE_WEIGHT
    const score = Math.max(quoteScore, contentScore, titleScore)
    if (score < MATCH_THRESHOLD) continue
    if (best && score <= best.score) continue
    best = {
      note,
      score,
      viaQuote: quoteScore >= MATCH_THRESHOLD && quoteScore >= contentScore && quoteScore >= titleScore,
    }
  }
  return best
}

function splitSentences(content: string): Array<{ text: string; heading: boolean }> {
  const rows: Array<{ text: string; heading: boolean }> = []
  for (const line of content.split(/\n+/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const heading = /^#{1,6}\s+/.test(trimmed)
    const text = heading ? trimmed.replace(/^#{1,6}\s+/, '') : trimmed
    if (heading) {
      rows.push({ text, heading: true })
      continue
    }
    for (const part of text.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [text]) {
      const sentence = part.trim()
      if (sentence) rows.push({ text: sentence, heading: false })
    }
  }
  return rows
}

function quoteSnippet(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > 64 ? `${flat.slice(0, 64)}…` : flat
}

/**
 * 读薄稿逐句核对：用本章已有卡片的原文依据做近似匹配。
 * 这是辅助阅读，不是判定器；未匹配只代表需要人工看一眼。
 */
export function SentenceCheck({ content, evidenceNotes, onJumpQuote }: SentenceCheckProps): JSX.Element {
  const rows = useMemo<SentenceRow[]>(
    () =>
      splitSentences(content).map((item) => ({
        ...item,
        match: item.heading ? null : bestEvidence(item.text, evidenceNotes),
      })),
    [content, evidenceNotes],
  )
  const checked = rows.filter((row) => !row.heading)
  // 只统计真正的原文依据：标题/正文相近的只算「可能相关」，混进分子会让这个面板夸大支撑度。
  const matched = checked.filter((row) => row.match?.viaQuote).length

  return (
    <div className="sentence-check">
      <div className="sentence-check-summary">
        <span>{t('逐句核对')}</span>
        <span className="muted">{t('已找到依据')} {matched}/{checked.length} {t('句')}</span>
      </div>
      <p className="sentence-check-hint">
        {t('按本章已有卡片的原文依据做近似匹配；未匹配不等于没有依据，建议回到原文确认。')}
      </p>
      {rows.map((row, index) => {
        if (row.heading) {
          return (
            <h4 key={`h-${index}`} className="sentence-check-heading">
              {row.text}
            </h4>
          )
        }
        const match = row.match
        // 没有摘录就没有可跳转的位置：渲染成纯文本，不再给一个点了没反应的按钮和空的「」（#147）。
        const quote = match?.note.quote?.trim() ?? ''
        return (
          <div
            key={`s-${index}`}
            className={`sentence-check-row ${match ? (match.viaQuote ? 'is-evidence' : '') : 'is-pending'}`}
          >
            <p className="sentence-check-text">
              {row.text}
              <span className={`sentence-check-status ${match ? (match.viaQuote ? 'ok' : '') : 'warn'}`}>
                {match ? (match.viaQuote ? t('有依据') : t('可能相关')) : t('待核对')}
              </span>
            </p>
            {match && quote ? (
              <button
                type="button"
                className="sentence-check-evidence"
                onClick={() => onJumpQuote(quote)}
                title={t('回到原文')}
              >
                <span>{match.note.title}</span>
                <em>“{quoteSnippet(quote)}”</em>
              </button>
            ) : match ? (
              <span className="sentence-check-evidence muted">{match.note.title}</span>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
