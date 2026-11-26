import type { Note } from '../../shared/types.js'
import { t } from './i18n.js'

/** 前缀判定门槛：太短的标题（`AI`、一两个字）会让 `startsWith` 恒真，误判成「标题重复」。 */
const MIN_PREFIX_MATCH = 4

/** 展示标题的长度上限：命中重复时标题由正文承担，不加限制会把整段正文渲染成标题。 */
const DISPLAY_TITLE_MAX = 120

/**
 * 截断标记的多种形态：本仓库既产 `……`（两个 U+2026，`electron/ai/lab.ts`），
 * 也会把 `…` 补在片段开头（搜索片段），AI 与导入数据里还常有 ASCII `...`。
 * 只匹配一个 U+2026 远远不够，标题与正文前缀就对不上。
 */
const ELLIPSIS_MARKS = /[…⋯]+|\.{3,}|。{3,}/g
/** 收尾/开头标点不影响「是不是同一段话」，比较前统一剥掉。 */
const EDGE_PUNCTUATION = /^[\s，,。．.、；;：:！!？?—–\-·]+|[\s，,。．.、；;：:！!？?—–\-·]+$/g

/**
 * `Note.title` / `Note.content` 在类型上标注为 `string`、数据库里也是 `NOT NULL`，但这些卡片文本
 * 还来自 EPUB / 网页 / 微信读书 / Readwise / Kindle 导入与 sync 合并结果（跨 IPC 的 JSON），
 * 运行时完全可能出现 `undefined` 或非字符串。`value.replace` 抛 TypeError 会让笔记库/知识地图
 * 整块渲染崩溃（白屏），所以这里做类型保护，非字符串一律当空串。
 */
function flatten(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

/** 比较用归一化：折叠空白、去掉省略号与首尾标点、忽略大小写。 */
function normalizeForCompare(value: string): string {
  return flatten(value).replace(ELLIPSIS_MARKS, '').replace(EDGE_PUNCTUATION, '').toLowerCase()
}

/**
 * AI 知识点卡片的标题是从正文截出来的，常见「标题 = 正文前缀」。
 * 这类标题既不全，也会和正文重复，展示时应让正文承担标题角色。
 */
export function titleRepeatsContent(note: Pick<Note, 'kind' | 'title' | 'content'>): boolean {
  if (note.kind !== 'point' && note.kind !== 'claim') return false
  const title = normalizeForCompare(note.title)
  const content = normalizeForCompare(note.content)
  if (!title) return true
  if (!content) return false
  // 只承认「正文以标题开头」（标题是正文的前缀）。反过来的「标题以正文开头」意味着
  // 正文才是更短的一侧，判定为重复会让展示标题退化成更短的那一段，导出时还会跳过正文。
  if (title.length < MIN_PREFIX_MATCH) return false
  return content.startsWith(title)
}

/**
 * 卡片/图谱/导出的展示标题。
 * - 命中「标题重复正文」时用正文，否则用标题；
 * - 两个分支都 flatten 成单行（多行标题会把标签/`### ` 结构撑坏）；
 * - 统一按 `maxLen` 截断并补省略号，调用方不需要各自再实现一遍；
 * - 标题与正文都为空时回落到本地化占位文案，避免出现空节点标签。
 */
export function noteDisplayTitle(
  note: Pick<Note, 'kind' | 'title' | 'content'>,
  maxLen = DISPLAY_TITLE_MAX,
): string {
  const source = titleRepeatsContent(note) ? flatten(note.content) : flatten(note.title)
  const text = source.trim()
  if (!text) return t('未命名')
  // 按码点截断：按 UTF-16 码元切会把 emoji / 生僻字切成孤立代理。
  const chars = Array.from(text)
  if (chars.length <= maxLen) return text
  return `${chars.slice(0, maxLen).join('').trimEnd()}…`
}
