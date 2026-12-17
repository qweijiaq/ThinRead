



import {  type JSX,  } from 'react'


import { 
  Handle,
  Position,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes } from '@xyflow/react'







import '@xyflow/react/dist/style.css'
import { 
  type SimulationLinkDatum,
  type SimulationNodeDatum } from 'd3-force'







import type { RelationEdge, RelationGraph, RelationNode, RelationNodeKind } from '../../shared/types.js'


import {  relationLabelWidth } from '../lib/relation-layout.js'


export interface SimNode extends RelationNode, SimulationNodeDatum {
  radius: number
  width: number
  height: number
  circleSize: number
}

export interface SimLink extends SimulationLinkDatum<SimNode> {
  edge: RelationEdge
}

export type RelationNodeData = {
  node: RelationNode
  radius: number
  width: number
  height: number
  circleSize: number
  /** 同时连接两种以上类型的节点（例如人物同时连着组织和事件）。 */
  cross: boolean
  dim: boolean
  neighbour: boolean
  selected: boolean
}

export type RelationFlowNode = Node<RelationNodeData, RelationNodeKind>

export type RelationEdgeData = {
  edge: RelationEdge
}

export type RelationFlowEdge = Edge<RelationEdgeData>

/**
 * 力导向布局的预算。
 *
 * 原来是固定的 7 次尝试 × 280 tick，**并且**每次都跟着跑一遍 `countCrossings`（O(E²)）与
 * `countOverlaps`（O(N²)）打分——全部同步跑在 useEffect 里。几十个节点的书就要几十万次
 * 线段相交判断，主线程直接冻住数秒（期间不能滚动、不能点任何按钮），而 `graph`/`layoutKey`
 * 每变一次都要再来一遍。
 *
 * 按规模给预算：小图保持原来的质量（7×280，布局更舒展），中大图减少尝试次数与 tick 数——
 * 多试几次的收益本身也就递减（边际改善在拥挤图上基本看不出来），换来的是不用卡住界面。
 */
export function layoutBudget(nodeCount: number, edgeCount: number): { attempts: number; ticks: number } {
  const size = nodeCount + edgeCount
  if (size > 400) return { attempts: 2, ticks: 120 }
  if (size > 160) return { attempts: 3, ticks: 180 }
  return { attempts: 7, ticks: 280 }
}

export const NODE_RADIUS: Record<RelationNode['kind'], number> = {
  person: 28,
  organization: 24,
  place: 21,
  event: 22,
  concept: 20,
}

// 这几张表只存中文原文 key，渲染时再 t()：模块加载时求值会固定在首次语言上。
export const ROLE_LABEL: Record<RelationNode['role'], string> = {
  detective: '侦探',
  killer: '凶手',
  victim: '被害人',
  witness: '关键证人',
  suspect: '嫌疑人',
  protagonist: '主角',
  supporting: '配角',
  other: '其他',
}

export const NODE_LABEL: Record<RelationNode['kind'], string> = {
  person: '人物',
  organization: '组织',
  place: '地点',
  event: '事件',
  concept: '概念',
}

export const EDGE_KIND_LABEL: Record<RelationEdge['kind'], string> = {
  family: '亲缘',
  ally: '盟友',
  rival: '敌对',
  suspect: '嫌疑',
  motive: '动机',
  clue: '线索',
  event: '事件牵连',
  other: '其他',
}

/** 作为文本返回。 */
export function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 作为文本列表返回。 */
export function asTextList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.map(asText).filter(Boolean) : undefined
}

export const NODE_KINDS: RelationNode['kind'][] = ['person', 'organization', 'place', 'event', 'concept']
export const NODE_ROLES: RelationNode['role'][] = [
  'detective',
  'killer',
  'victim',
  'witness',
  'suspect',
  'protagonist',
  'supporting',
  'other',
]
export const EDGE_KINDS: RelationEdge['kind'][] = ['family', 'ally', 'rival', 'suspect', 'motive', 'clue', 'event', 'other']

/**
 * 校验从 SQLite 读出的关系图。
 *
 * `JSON.parse(...) as RelationGraph` 只是编译期断言，只校验 `nodes` 是不够的：下游大量直接用
 * `graph.edges.filter(...)` / `graph.edges.length` / `graph.edges.map(...)`（布局 effect、
 * relation-meta、exportGraph、selectedRelations），旧格式或 AI 输出缺 `edges`/`title` 会让
 * 渲染期抛 TypeError 整块白屏。这里补齐默认值、丢弃非法节点，并过滤掉 source/target 指向
 * 不存在节点的悬空边（它们会污染布局与统计）。
 */
export function normalizeGraph(raw: unknown, fallbackTitle: string): RelationGraph | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const rawNodes = Array.isArray(row.nodes) ? row.nodes : []
  const nodes: RelationNode[] = []
  const ids = new Set<string>()
  for (const item of rawNodes as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const node = item as Record<string, unknown>
    const id = asText(node.id)
    const label = asText(node.label)
    if (!id || !label || ids.has(id)) continue
    ids.add(id)
    nodes.push({
      id,
      label,
      kind: NODE_KINDS.includes(node.kind as RelationNode['kind']) ? (node.kind as RelationNode['kind']) : 'concept',
      role: NODE_ROLES.includes(node.role as RelationNode['role']) ? (node.role as RelationNode['role']) : 'other',
      importance: typeof node.importance === 'number' && Number.isFinite(node.importance) ? node.importance : 2,
      identity: asText(node.identity),
      rank: asText(node.rank),
      affiliation: asText(node.affiliation),
      aliases: asTextList(node.aliases) ?? [],
      realWorld: node.realWorld === true,
      encyclopedia: asText(node.encyclopedia),
      description: asText(node.description),
      chapters: asTextList(node.chapters),
    })
  }
  if (nodes.length === 0) return null
  const rawEdges = Array.isArray(row.edges) ? row.edges : []
  const edges: RelationEdge[] = []
  for (const item of rawEdges as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const edge = item as Record<string, unknown>
    const source = asText(edge.source)
    const target = asText(edge.target)
    if (!ids.has(source) || !ids.has(target) || source === target) continue
    edges.push({
      source,
      target,
      label: asText(edge.label),
      reverseLabel: asText(edge.reverseLabel),
      kind: EDGE_KINDS.includes(edge.kind as RelationEdge['kind']) ? (edge.kind as RelationEdge['kind']) : 'other',
      description: asText(edge.description),
      chapters: asTextList(edge.chapters),
    })
  }
  return {
    title: asText(row.title) || fallbackTitle,
    genre: asText(row.genre),
    summary: asText(row.summary),
    plot: asText(row.plot),
    nodes,
    edges,
  }
}

export const MINIMAP_WIDTH = 148
export const MINIMAP_HEIGHT = 104

export const EDGE_LABEL_STYLE = {
  fill: 'var(--muted)',
  fontSize: 10,
  fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
}

export const EDGE_LABEL_BG_STYLE = { fill: 'var(--paper-2)', fillOpacity: 0.92 }

/** 按节点类型和角色计算关系图节点半径。 */
export function radiusFor(node: RelationNode): number {
  const base = NODE_RADIUS[node.kind] ?? 20
  const roleBonus =
    node.kind === 'person' && (node.role === 'detective' || node.role === 'killer')
      ? 8
      : node.kind === 'person' && (node.role === 'victim' || node.role === 'witness')
        ? 5
        : 0
  return base + roleBonus + (node.kind === 'person' && node.importance >= 4 ? 2 : 0)
}

/** 生成关系图边的稳定唯一 ID。 */
export function relationEdgeId(edge: RelationEdge, index: number): string {
  return `${edge.source}:${edge.target}:${edge.label}:${index}`
}

/** 计算节点包围盒尺寸与位置。 */
export function nodeBox(node: RelationNode): { width: number; height: number; circleSize: number } {
  const radius = radiusFor(node)
  const circleSize = (radius + 8) * 2
  return {
    circleSize,
    width: relationLabelWidth(node.label, circleSize),
    height: circleSize + 46,
  }
}

/** 渲染关系节点视图组件。 */
export function RelationNodeView({ data }: NodeProps): JSX.Element {
  const { node, radius, width, height, circleSize, cross, dim, neighbour, selected } = data as RelationNodeData
  const center = circleSize / 2
  const className = [
    'relation-node',
    `kind-${node.kind}`,
    `role-${node.role}`,
    cross ? 'is-cross' : '',
    dim ? 'is-dim' : '',
    neighbour ? 'is-neighbour' : '',
    selected ? 'is-selected' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={className} style={{ width, height, position: 'relative' }}>
      <Handle type="target" position={Position.Left} style={{ top: center }} />
      <Handle type="source" position={Position.Right} style={{ top: center }} />
      <div style={{ width: circleSize, height: circleSize, margin: '0 auto' }}>
        <svg
          className="relation-node-svg"
          width={circleSize}
          height={circleSize}
          viewBox={`0 0 ${circleSize} ${circleSize}`}
          aria-hidden="true"
        >
          <title>{node.description || node.label}</title>
          {cross ? <circle className="relation-node-cross-ring" cx={center} cy={center} r={radius + 4} /> : null}
          <circle className="relation-node-dot" cx={center} cy={center} r={radius} />
        </svg>
      </div>
      <div className="relation-node-caption">{node.label}</div>
    </div>
  )
}

export const NODE_TYPES: NodeTypes = {
  person: RelationNodeView,
  organization: RelationNodeView,
  place: RelationNodeView,
  event: RelationNodeView,
  concept: RelationNodeView,
}

/** 返回关系图节点在小地图中的填充颜色。 */
export function minimapColor(node: Node): string {
  const kind = (node as RelationFlowNode).data?.node?.kind
  switch (kind) {
    case 'person':
      return 'var(--accent)'
    case 'organization':
      return 'var(--ai)'
    case 'event':
      return 'var(--warn)'
    case 'place':
      return 'var(--line-strong)'
    default:
      return 'var(--paper-3)'
  }
}

/** 返回小地图节点的描边颜色。 */
export function minimapStroke(): string {
  return 'var(--paper-2)'
}

