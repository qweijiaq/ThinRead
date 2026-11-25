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

export function knowledgeMapToMermaid(data: KnowledgeMapData): string {
  const ids = new Map(data.nodes.map((node, index) => [node.id, nodeId(index)]))
  const lines = ['flowchart LR']
  data.nodes.forEach((node) => {
    const id = ids.get(node.id)!
    const label = escapeLabel(node.label)
    lines.push(`  ${id}["${label}"]:::${node.type}`)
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
  lines.push('  classDef book fill:#e7ebf4,stroke:#264f8a,color:#1b1a15')
  lines.push('  classDef concept fill:#fbf8ef,stroke:#d7d0c0,color:#1b1a15')
  return lines.join('\n')
}

const RELATION_CLASS: Record<RelationNodeKind, string> = {
  person: 'person',
  organization: 'organization',
  place: 'place',
  event: 'event',
  concept: 'concept',
}

export function relationGraphToMermaid(graph: RelationGraph): string {
  const ids = new Map(graph.nodes.map((node, index) => [node.id, nodeId(index)]))
  const lines = ['flowchart LR']
  graph.nodes.forEach((node) => {
    const id = ids.get(node.id)!
    const role = node.kind === 'person' && node.role !== 'other' ? ` · ${escapeLabel(node.role, 20)}` : ''
    lines.push(`  ${id}["${escapeLabel(node.label, 22)}<br/>${node.kind}${role}"]:::${RELATION_CLASS[node.kind]}`)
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
  lines.push('  classDef person fill:#f4e4db,stroke:#a84a2b,color:#1b1a15')
  lines.push('  classDef organization fill:#e4efe9,stroke:#3d6e5d,color:#1b1a15')
  lines.push('  classDef place fill:#e6e9f3,stroke:#2f4f9e,color:#1b1a15')
  lines.push('  classDef event fill:#f3ebdc,stroke:#a4772a,color:#1b1a15')
  lines.push('  classDef concept fill:#fbf8ef,stroke:#d7d0c0,color:#1b1a15')
  return lines.join('\n')
}

export function mermaidFence(code: string): string {
  return `\`\`\`mermaid\n${code.trim()}\n\`\`\``
}
