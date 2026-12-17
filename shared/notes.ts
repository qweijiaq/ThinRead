import type { NoteColor, NoteKind } from './types.js'
import { NOTE_KINDS } from './types.js'

export type NoteKindGroup = 'digest' | 'insight' | 'mark'

export interface NoteKindMeta {
  kind: NoteKind
  /** 中文原文，渲染处用 t() 翻译；模块加载时不求值译文。 */
  label: string
  group: NoteKindGroup
  /** 新建/导入时缺失颜色时的默认色。 */
  defaultColor: NoteColor | null
}

/**
 * 笔记类型的唯一元数据表：标签、分组、默认颜色都以这里为准。
 * 之前 NoteCard / NotesLibrary / NoteTrashDialog / db-notes 各抄一份标签与兜底逻辑，
 * 新增类型或统一文案时要同步改四处，漏一处就出现同一类型两个名字。
 */
export const NOTE_KIND_META: Record<NoteKind, NoteKindMeta> = {
  condensed: { kind: 'condensed', label: '读薄稿', group: 'digest', defaultColor: null },
  summary: { kind: 'summary', label: '摘要', group: 'digest', defaultColor: null },
  claim: { kind: 'claim', label: '论点', group: 'insight', defaultColor: null },
  point: { kind: 'point', label: '知识点', group: 'insight', defaultColor: null },
  question: { kind: 'question', label: '问题', group: 'insight', defaultColor: null },
  thought: { kind: 'thought', label: '想法', group: 'insight', defaultColor: null },
  highlight: { kind: 'highlight', label: '高亮', group: 'mark', defaultColor: 'yellow' },
}

/** 笔记库筛选/新建面板里展示的类型顺序。 */
export const NOTE_KIND_ORDER: readonly NoteKind[] = [
  'point',
  'claim',
  'summary',
  'question',
  'thought',
  'highlight',
  'condensed',
]

const KIND_FALLBACK: NoteKind = 'point'

/** 判断笔记类型。 */
export function isNoteKind(value: unknown): value is NoteKind {
  return typeof value === 'string' && (NOTE_KINDS as readonly string[]).includes(value)
}

/** 旧库或异常写入可能留下未知 kind；统一收敛到 point，而不是把脏值带进渲染层。 */
export function normalizeNoteKind(value: unknown): NoteKind {
  return isNoteKind(value) ? value : KIND_FALLBACK
}

/** 返回笔记类型的元数据定义。 */
export function noteKindMeta(kind: unknown): NoteKindMeta {
  return NOTE_KIND_META[normalizeNoteKind(kind)]
}

/** 返回笔记类型的展示标签。 */
export function noteKindLabel(kind: unknown): string {
  return noteKindMeta(kind).label
}

export interface NoteColorMeta {
  color: NoteColor
  /** CSS 变量名；供内联 style 使用。 */
  hex: string
  label: string
}

export const NOTE_COLOR_META: Record<NoteColor, NoteColorMeta> = {
  red: { color: 'red', hex: 'var(--note-tag-red)', label: '红' },
  yellow: { color: 'yellow', hex: 'var(--note-tag-yellow)', label: '黄' },
  green: { color: 'green', hex: 'var(--note-tag-green)', label: '绿' },
  blue: { color: 'blue', hex: 'var(--note-tag-blue)', label: '蓝' },
}

/** 规范化笔记颜色。 */
export function normalizeNoteColor(value: unknown): NoteColor | null {
  return value === 'red' || value === 'yellow' || value === 'green' || value === 'blue' ? value : null
}

/** 规范化笔记作者。 */
export function normalizeNoteAuthor(value: unknown): 'ai' | 'user' {
  return value === 'user' ? 'user' : 'ai'
}

/**
 * 标题缺失时的推导口径：摘要用固定标题，问题加前缀，其余取正文首行并截断。
 * AI 写入与用户手记共用同一条规则，避免两处推导出的标题长度/前缀不一致。
 */
export function deriveNoteTitle(kind: NoteKind, content: string): string {
  const firstLine = content
    .replace(/^[#>\-\s]+/, '')
    .split('\n')[0]
    ?.trim()
  const head = (firstLine || content.trim()).slice(0, kind === 'point' || kind === 'claim' ? 60 : 26)
  if (kind === 'summary') return '本章摘要'
  if (kind === 'question') return head ? `问题 · ${head}` : '阅读问题'
  return head || '未命名笔记'
}

/** 标签 JSON 的容错解析：非数组/非字符串项丢弃，和数据库读取口径保持一致。 */
export function parseNoteTags(raw: unknown): { tags: string[]; corrupt: boolean } {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw) as unknown
    } catch {
      return { tags: [], corrupt: true }
    }
  }
  if (!Array.isArray(parsed)) return { tags: [], corrupt: raw != null }
  return { tags: parsed.filter((tag): tag is string => typeof tag === 'string'), corrupt: false }
}
