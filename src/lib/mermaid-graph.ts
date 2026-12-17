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

/** 转义并截断 Mermaid 节点标签。 */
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

/** 生成 Mermaid 节点 ID。 */
function nodeId(index: number): string {
  return `n${index}`
}

/** 返回知识图谱边类型的展示标签。 */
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

/** 生成 Mermaid 类样式定义行。 */
function classDefLines(classes: Array<keyof typeof CLASS_FILL>): string[] {
  return classes.map(
    (name) => `  classDef ${name} fill:${CLASS_FILL[name]},stroke:${CLASS_STROKE[name]},color:${CLASS_TEXT}`,
  )
}

/** 节点类型只用于拼 `:::类名`；未知值（历史数据/AI 输出）回落到概念节点，避免 `:::undefined`。 */
function knowledgeClass(type: string): keyof typeof CLASS_FILL {
  return Object.hasOwn(CLASS_FILL, type) ? (type as keyof typeof CLASS_FILL) : 'concept'
}

/**
 * 节点 id → mermaid 节点名。**按去重后的顺序**生成下标：`node.id` 在数据层没有唯一性约束
 * （知识地图来自多表 JOIN、关系图来自 AI JSON），而按原数组下标生成时，重复 id 会让 Map
 * 只记住最后一个下标，前面的同 id 节点行变成没有任何连边的「孤儿重复节点」，所有边都指向最后一个。
 * 同名节点只输出首次出现的那一个。
 */
function nodeIdMap(nodes: ReadonlyArray<{ id: string }>): Map<string, string> {
  const ids = new Map<string, string>()
  for (const node of nodes) {
    if (ids.has(node.id)) continue
    ids.set(node.id, nodeId(ids.size))
  }
  return ids
}

/** 将知识地图数据转换为 Mermaid 流程图代码。 */
export function knowledgeMapToMermaid(data: KnowledgeMapData): string {
  const ids = nodeIdMap(data.nodes)
  const lines = ['flowchart LR']
  const emitted = new Set<string>()
  for (const node of data.nodes) {
    const id = ids.get(node.id)
    // 未命中的 id 说明节点已被去重跳过；不再用非空断言，避免生成 `nundefined[...]`。
    if (!id || emitted.has(id)) continue
    emitted.add(id)
    const label = escapeLabel(node.label)
    lines.push(`  ${id}["${label}"]:::${knowledgeClass(node.type)}`)
  }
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

/**
 * 关系图节点类型的展示名（#1）：此前 `node.kind` 的英文原词（person / organization / …）
 * 被直接拼进 mermaid 标签，中文界面里出现中英混排。存中文原文 key、渲染处 `t()`，
 * 未登记的 `kind`（历史数据 / AI 自由输出）回落原词，避免把未知类型误标成「概念」。
 */
const RELATION_KIND_LABEL: Record<RelationNodeKind, string> = {
  person: '人物',
  organization: '机构',
  place: '地点',
  event: '事件',
  concept: '概念',
}

/** 返回关系类型的本地化标签。 */
function relationKindLabel(kind: string): string {
  return Object.hasOwn(RELATION_KIND_LABEL, kind)
    ? t(RELATION_KIND_LABEL[kind as RelationNodeKind])
    : kind
}

/** 返回关系类型对应的样式类名。 */
function relationClass(kind: string): keyof typeof CLASS_FILL {
  return Object.hasOwn(RELATION_CLASS, kind)
    ? RELATION_CLASS[kind as RelationNodeKind]
    : FALLBACK_RELATION_CLASS
}

/** 将关系图谱转换为 Mermaid 流程图代码。 */
export function relationGraphToMermaid(graph: RelationGraph): string {
  const ids = nodeIdMap(graph.nodes)
  const lines = ['flowchart LR']
  const emitted = new Set<string>()
  for (const node of graph.nodes) {
    const id = ids.get(node.id)
    if (!id || emitted.has(id)) continue
    emitted.add(id)
    const role = node.kind === 'person' && node.role !== 'other' ? ` · ${escapeLabel(node.role, 20)}` : ''
    lines.push(`  ${id}["${escapeLabel(node.label, 22)}<br/>${escapeLabel(relationKindLabel(node.kind), 12)}${role}"]:::${relationClass(node.kind)}`)
  }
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

/** 用 Markdown 代码围栏包裹 Mermaid 源码。 */
export function mermaidFence(code: string): string {
  return `\`\`\`mermaid\n${code.trim()}\n\`\`\``
}
