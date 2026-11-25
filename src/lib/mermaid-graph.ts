import { t } from './i18n.js'
import type { KnowledgeMapData, KnowledgeMapEdge, RelationGraph, RelationNodeKind } from '../../shared/types.js'

/**
 * Mermaid 标签里的字符会破坏导出结果，统一转义（单遍替换，避免把生成的实体再转一遍）：
 * - `"` 与 `|` 会破坏 `n0["…"]` 与 `-->|…|` 语法，直接换成空格；
 * - 反引号会让 `mermaidFence()` 的代码围栏提前闭合，截断后面的 Markdown；
 * - `<` / `>` 在本应用内（`securityLevel: 'strict'` + `htmlLabels: false`）是安全的，
 *   但导出的 .md 被贴进默认 `htmlLabels: true` 的第三方渲染器时会按 HTML 解析，
 *   所以改用 mermaid 的数字实体；`#` 本身必须先转义成 `#35;`，否则会拼出错误的实体。
 */
const LABEL_ESCAPES: Record<string, string> = {
  '"': ' ',
  '|': ' ',
  '`': ' ',
  '<': '#60;',
  '>': '#62;',
  '#': '#35;',
}

/** 标签被清空时的占位符：避免生成 `n0[""]:::book` 这种空标签节点。 */
const EMPTY_LABEL = '·'

function escapeLabel(value: string, max = 28): string {
  const text = value
    .replace(/["|`<>#]/g, (char) => LABEL_ESCAPES[char] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return EMPTY_LABEL
  // 按码点截断：按 UTF-16 码元切会把 emoji / 生僻字切成孤立代理，渲染为乱码。
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

function nodeId(index: number): string {
  return `n${index}`
}

function edgeLabel(kind: KnowledgeMapEdge['kind']): string {
  if (kind === 'book') return t('书')
  if (kind === 'tag') return t('标签')
  return t('语义')
}

/**
 * 图表配色集中在这里：`classDef` 与节点 `:::类名` 必须同名，两处各写一份很容易改漏
 * （知识地图原先只声明了 book/concept，`note` 节点会以默认主题渲染、跟其它节点不一致）。
 */
const CLASS_FILL = {
  book: '#e7ebf4',
  note: '#f2eee5',
  concept: '#fbf8ef',
  person: '#f4e4db',
  organization: '#e4efe9',
  place: '#e6e9f3',
  event: '#f3ebdc',
} as const

const CLASS_STROKE = {
  book: '#264f8a',
  note: '#a89a83',
  concept: '#d7d0c0',
  person: '#a84a2b',
  organization: '#3d6e5d',
  place: '#2f4f9e',
  event: '#a4772a',
} as const

const CLASS_TEXT = '#1b1a15'

function classDefLines(classes: Array<keyof typeof CLASS_FILL>): string[] {
  return classes.map(
    (name) => `  classDef ${name} fill:${CLASS_FILL[name]},stroke:${CLASS_STROKE[name]},color:${CLASS_TEXT}`,
  )
}

/** 节点类型只用于拼 `:::类名`；未知值（历史数据/AI 输出）回落到概念节点，避免 `:::undefined`。 */
function knowledgeClass(type: string): keyof typeof CLASS_FILL {
  return Object.hasOwn(CLASS_FILL, type) ? (type as keyof typeof CLASS_FILL) : 'concept'
}

export function knowledgeMapToMermaid(data: KnowledgeMapData): string {
  const ids = new Map(data.nodes.map((node, index) => [node.id, nodeId(index)]))
  const lines = ['flowchart LR']
  data.nodes.forEach((node) => {
    const id = ids.get(node.id)!
    const label = escapeLabel(node.label)
    lines.push(`  ${id}["${label}"]:::${knowledgeClass(node.type)}`)
  })
  const seen = new Set<string>()
  for (const edge of data.edges) {
    const source = ids.get(edge.source)
    const target = ids.get(edge.target)
    if (!source || !target) continue
    const key = `${source}:${target}:${edge.kind}`
    if (seen.has(key)) continue
    seen.add(key)
    lines.push(`  ${source} -->|${edgeLabel(edge.kind)}${edge.cross ? ` · ${t('跨书')}` : ''}| ${target}`)
  }
  lines.push(...classDefLines(['book', 'note', 'concept']))
  return lines.join('\n')
}

const RELATION_CLASS: Record<RelationNodeKind, keyof typeof CLASS_FILL> = {
  person: 'person',
  organization: 'organization',
  place: 'place',
  event: 'event',
  concept: 'concept',
}

/** 未知 `kind` 的兜底类名：`:::undefined` 不是合法 class 引用，节点会整块失去样式。 */
const FALLBACK_RELATION_CLASS: keyof typeof CLASS_FILL = 'concept'

function relationClass(kind: string): keyof typeof CLASS_FILL {
  return Object.hasOwn(RELATION_CLASS, kind)
    ? RELATION_CLASS[kind as RelationNodeKind]
    : FALLBACK_RELATION_CLASS
}

export function relationGraphToMermaid(graph: RelationGraph): string {
  const ids = new Map(graph.nodes.map((node, index) => [node.id, nodeId(index)]))
  const lines = ['flowchart LR']
  graph.nodes.forEach((node) => {
    const id = ids.get(node.id)!
    const role = node.kind === 'person' && node.role !== 'other' ? ` · ${escapeLabel(node.role, 20)}` : ''
    lines.push(`  ${id}["${escapeLabel(node.label, 22)}<br/>${node.kind}${role}"]:::${relationClass(node.kind)}`)
  })
  const seen = new Set<string>()
  for (const edge of graph.edges) {
    const source = ids.get(edge.source)
    const target = ids.get(edge.target)
    if (!source || !target) continue
    const key = `${source}:${target}:${edge.label}`
    if (seen.has(key)) continue
    seen.add(key)
    lines.push(`  ${source} -->|${escapeLabel(edge.label, 18)}| ${target}`)
  }
  lines.push(...classDefLines(['person', 'organization', 'place', 'event', 'concept']))
  return lines.join('\n')
}

export function mermaidFence(code: string): string {
  return `\`\`\`mermaid\n${code.trim()}\n\`\`\``
}
