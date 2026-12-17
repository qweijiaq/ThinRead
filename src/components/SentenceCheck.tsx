import { Button } from './Controls.js'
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

/** 规范化输入数据。 */
function normalize(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
}

/** 将文本拆分为二元字符集合用于相似度计算。 */
function bigrams(value: string): Set<string> {
  const chars = [...value]
  const result = new Set<string>()
  for (let index = 0; index < chars.length - 1; index++) {
    result.add(`${chars[index]}${chars[index + 1]}`)
  }
  return result
}

/**
 * 归一化 + bigram 集合的预处理结果。
 *
 * 逐句核对是「句子数 × 卡片数」的两两比对：本章几十张卡片的 quote/content/title 在每一句上
 * 都会被重新 `normalize`（带 `\p{P}\p{S}` 的正则）并重建两个 bigram `Set`，上百句 × 上百卡
 * 就是上万次 Set 构建，全部同步在主线程。预处理一次、比对时只做集合求交后，成本降为
 * O(卡片数 + 句子数) 次归一化。
 */
interface PreparedText {
  norm: string
  /** 归一化后的字符数，避免每次比对都 `[...norm].length` 展开一遍。 */
  chars: number
  bigrams: Set<string>
}

/** 预处理文本并生成归一化内容与字符集合。 */
function prepare(value: string): PreparedText {
  const norm = normalize(value)
  return { norm, chars: [...norm].length, bigrams: bigrams(norm) }
}

/** 使用 Dice 系数计算两段文本相似度。 */
function diceScore(a: PreparedText, b: PreparedText): number {
  if (!a.norm || !b.norm) return 0
  const shorterLength = Math.min(a.chars, b.chars)
  if (shorterLength >= MIN_CONTAINMENT_LENGTH && (a.norm.includes(b.norm) || b.norm.includes(a.norm))) return 1
  const first = a.bigrams
  const second = b.bigrams
  if (first.size === 0 || second.size === 0) return 0
  const small = Math.min(first.size, second.size)
  const large = Math.max(first.size, second.size)
  // 长度剪枝：Dice 的上界就是 2×min/(min+max)。上界都过不了阈值时结果只会是「不命中」，
  // 直接返回 0 与逐 bigram 求交后再比阈值等价，省掉长文本上的整轮集合遍历。
  if ((2 * small) / (small + large) < MATCH_THRESHOLD) return 0
  let overlap = 0
  for (const item of first) if (second.has(item)) overlap++
  return (2 * overlap) / (first.size + second.size)
}

/** 一张卡片预处理后的三个打分文本；没有原文摘录的卡片提前被过滤掉。 */
interface PreparedNote {
  note: Note
  quote: string
  quoteText: PreparedText
  contentText: PreparedText
  titleText: PreparedText
}

/** 批量预处理笔记以备证据匹配。 */
function prepareNotes(notes: Note[]): PreparedNote[] {
  const prepared: PreparedNote[] = []
  for (const note of notes) {
    const quote = note.quote?.trim()
    // 没有原文摘录的卡片不参与打分：它给不出「回到原文」的位置。
    if (!quote) continue
    prepared.push({
      note,
      quote,
      quoteText: prepare(quote),
      contentText: prepare(note.content),
      titleText: prepare(note.title),
    })
  }
  return prepared
}

/** 为待检查句子挑选最匹配的笔记证据。 */
function bestEvidence(sentence: PreparedText, notes: PreparedNote[]): EvidenceMatch | null {
  let best: EvidenceMatch | null = null
  for (const entry of notes) {
    const quoteScore = diceScore(sentence, entry.quoteText)
    const contentScore = diceScore(sentence, entry.contentText) * CONTENT_WEIGHT
    const titleScore = diceScore(sentence, entry.titleText) * TITLE_WEIGHT
    const score = Math.max(quoteScore, contentScore, titleScore)
    if (score < MATCH_THRESHOLD) continue
    if (best && score <= best.score) continue
    best = {
      note: entry.note,
      score,
      viaQuote: quoteScore >= MATCH_THRESHOLD && quoteScore >= contentScore && quoteScore >= titleScore,
    }
  }
  return best
}

/** 围栏代码块的起止行（``` 或 ~~~，允许缩进与语言标记）。 */
const FENCE_PATTERN = /^\s*(?:```|~~~)/
/** 列表项前缀：`- `、`* `、`+ `、`1. `、`1) `。 */
const LIST_MARKER_PATTERN = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/
/** 引用前缀（`> `，支持 `>>` 逐层叠加）。 */
const QUOTE_MARKER_PATTERN = /^\s*(?:>\s*)+/
/** 表格行（含表头分隔行）：`| a | b |`。 */
const TABLE_ROW_PATTERN = /^\s*\|.*\|\s*$/
/** 分隔线 / 空结构行（`---`、`***`、`___`），没有可核对的语义。 */
const THEMATIC_BREAK_PATTERN = /^\s*(?:[-*_]\s*){3,}$/
/** ATX 标题。 */
const HEADING_PATTERN = /^#{1,6}\s+/

/**
 * 去掉行内的 Markdown 标记（#66）。
 *
 * 原来只剥了行首的 `#`：`**重点**`、`` `code` ``、`[文字](链接)` 会连同标记符号一起出现在
 * 「逐句核对」里，既让读者看到源码，又把 `*`/`` ` `` 带进与原文摘录的相似度计算（分句按中英文
 * 标点切，标记符号本身也会影响切分）。刻意不处理 `_斜体_`：笔记里 `snake_case` 的下划线比
 * 下划线斜体常见得多，开了反而会把标识符吃掉。
 */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .trim()
}

/**
 * 把读薄稿切成「句子 + 标题」两类行。
 *
 * 结构行先被归一化：围栏代码块整块跳过（里面的每一行都不是句子，缩进和符号还会拉低相似度），
 * 表格行与分隔线同样跳过，列表项/引用只去掉标记而保留内容（#66）。
 */
function splitSentences(content: string): Array<{ text: string; heading: boolean }> {
  const rows: Array<{ text: string; heading: boolean }> = []
  let inFence = false
  for (const rawLine of content.split(/\n/)) {
    if (FENCE_PATTERN.test(rawLine)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (TABLE_ROW_PATTERN.test(rawLine) || THEMATIC_BREAK_PATTERN.test(rawLine)) continue
    const trimmed = rawLine.replace(QUOTE_MARKER_PATTERN, '').trim()
    if (!trimmed) continue
    const heading = HEADING_PATTERN.test(trimmed)
    const text = stripInlineMarkdown(
      heading ? trimmed.replace(HEADING_PATTERN, '') : trimmed.replace(LIST_MARKER_PATTERN, ''),
    )
    if (!text) continue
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

/** 去除空白并截断引用为短片段。 */
function quoteSnippet(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > 64 ? `${flat.slice(0, 64)}…` : flat
}

/**
 * 读薄稿逐句核对：用本章已有卡片的原文依据做近似匹配。
 * 这是辅助阅读，不是判定器；未匹配只代表需要人工看一眼。
 */
export function SentenceCheck({ content, evidenceNotes, onJumpQuote }: SentenceCheckProps): JSX.Element {
  // 统计（checked/matched）也放进同一个 memo：原先每次渲染都会把整份 rows 再 filter 两遍，
  // 而这个面板的父组件（NoteCard）在阅读时高频重渲染。
  const { rows, checkedCount, matchedCount } = useMemo(() => {
    const preparedNotes = prepareNotes(evidenceNotes)
    const built = splitSentences(content).map<SentenceRow>((item) => ({
      ...item,
      match: item.heading ? null : bestEvidence(prepare(item.text), preparedNotes),
    }))
    const checkedRows = built.filter((row) => !row.heading)
    return {
      rows: built,
      checkedCount: checkedRows.length,
      // 只统计真正的原文依据：标题/正文相近的只算「可能相关」，混进分子会让这个面板夸大支撑度。
      matchedCount: checkedRows.filter((row) => row.match?.viaQuote).length,
    }
  }, [content, evidenceNotes])

  return (
    <div className="sentence-check">
      <div className="sentence-check-summary">
        <span>{t('逐句核对')}</span>
        <span className="muted">{t('已找到依据')} {matchedCount}/{checkedCount} {t('句')}</span>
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
              <Button
                type="button"
                className="sentence-check-evidence"
                onClick={() => onJumpQuote(quote)}
                title={t('回到原文')}
              >
                <span>{match.note.title}</span>
                <em>“{quoteSnippet(quote)}”</em>
              </Button>
            ) : match ? (
              <span className="sentence-check-evidence muted">{match.note.title}</span>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
