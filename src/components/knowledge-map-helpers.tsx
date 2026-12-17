




import { memo, type JSX,  } from 'react'
import type { SimulationLinkDatum, SimulationNodeDatum } from 'd3-force'

import { countUnit, useT } from '../lib/i18n.js'
import { 
  Handle,
  Position,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes } from '@xyflow/react'







import '@xyflow/react/dist/style.css'










import type { 
  KnowledgeMapEdge,
  KnowledgeMapNode,
  LibraryFilter } from '../../shared/types.js'

export interface SimNode extends KnowledgeMapNode, SimulationNodeDatum {
  radius: number
}

export const UNTAGGED_NODE_ID = 'concept:__untagged__'

export interface SimLink extends SimulationLinkDatum<SimNode> {
  id: string
  kind: KnowledgeMapEdge['kind']
  weight: number
  cross: boolean
}

export type MapNodeData = {
  node: KnowledgeMapNode
  radius: number
  cross: boolean
  dim: boolean
  match: boolean
  neighbour: boolean
  selected: boolean
}

export type MapFlowNode = Node<MapNodeData, 'book' | 'concept'>

export type MapEdgeData = {
  kind: KnowledgeMapEdge['kind']
  cross: boolean
}

export type MapFlowEdge = Edge<MapEdgeData>

/**
 * 只存中文原文 key，**不要**在模块顶层调用 `t()`：模块级常量在 import 时就求值，
 * 译文会被固化在那一刻，运行期切语言不会重算（组件里的 `useLocale()` 只能触发重渲染）。
 * 渲染处统一 `t(EDGE_KIND_LABEL[kind])` 翻一次。
 */













export const EDGE_KIND_LABEL: Record<KnowledgeMapEdge['kind'], string> = {
  book: '书 · 概念',
  semantic: '概念共现',
  tag: '标签共现',
}

/** 详情面板拉取笔记样本的条数上限（用于跨书分布 / 最近更新 / 笔记列表）。 */
export const DETAIL_NOTE_LIMIT = 60
/** 详情面板里直接列出的笔记条数。 */
export const DETAIL_NOTE_SHOWN = 10
/** `mapNotice` 的展示时长：普通提示与「已保存到 …」两档。 */
export const NOTICE_MS = 1800
export const SAVE_NOTICE_MS = 2400

/**
 * 详情面板的笔记查询条件。注意这是**样本**查询（`limit: DETAIL_NOTE_LIMIT`）：
 * 跨书分布 / 最近更新 / 「还有 N 条…」都基于它，而面板顶部的「N 本书 / N 条笔记」来自
 * 全量边聚合（`conceptBooks` / `node.noteCount`）。UI 上必须标出样本口径，否则两套数字
 * 会互相矛盾（例如「5 本书」但分组只有 3 本）。要彻底统一需要 `listLibraryNotes` 支持
 * 按 tag 聚合计数，属主进程契约变更。
 */
export function buildDetailFilter(node: KnowledgeMapNode): LibraryFilter {
  if (node.type === 'concept') {
    return node.id === UNTAGGED_NODE_ID ? { untagged: true, limit: DETAIL_NOTE_LIMIT } : { tag: node.label, limit: DETAIL_NOTE_LIMIT }
  }
  return { bookId: node.bookId, limit: DETAIL_NOTE_LIMIT }
}

export const MINIMAP_WIDTH = 148
export const MINIMAP_HEIGHT = 104

/**
 * 超过这个节点数才开启「只渲染视口内的节点/边」。
 *
 * 小图（默认书架几本书、几十个概念）整图渲染更稳：全在 DOM 里，屏幕外的节点不会在
 * 拖拽/缩放切换的瞬间闪一下空白。大图（跨书地图几百概念、上千条边）每帧挂载全部节点
 * 才是真正的瓶颈，此时视口外的节点「看不见但仍在渲染」的代价远超一次空白。
 */
export const ONLY_VISIBLE_NODES = 120

/** 等两帧：React 提交「关掉虚拟化」这一版 DOM 之后再让导出脚本抓画布。 */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })
}

/** 计算字符串的 FNV-1a 哈希值。 */
export function hashString(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/** 根据节点与种子生成稳定的随机抖动偏移。 */
export function jitter(id: string, seed: number, axis: number): number {
  return (hashString(`${id}:${seed}:${axis}`) % 2001) / 1000 - 1
}

/**
 * d3-force 的同步迭代次数上限。
 *
 * 这些 tick 全在渲染进程主线程上跑，节点越多越贵（实测 128 / 420 / 840 个节点的图，
 * 220 次迭代分别是 46ms / 195ms / 451ms，期间界面不掉帧才怪）。原先是写死的 220，
 * 且末尾还多一次 `simulation.stop()`——simulation 创建时就 `.stop()` 过，手动 `tick()`
 * 不会启动计时器，那次调用是空操作。
 *
 * 取 120 的依据是「再迭代下去布局已经不再改善」：同一组初始坐标下，120 次迭代出来的
 * 节点位置与 220 次相比，中心位移平均 4.8 / 9.1 / 15.4px（最大 11 / 23 / 33px，
 * 而整张图铺开在约 1200×900 的范围内，属于 1~2%），互相重叠的节点对数量两档都是 0
 * （collide 力早已把节点推开），最小中心距 44px → 42~44px。继续跑到 194 次才满足
 * d3 自己的收敛判据（`alpha <= alphaMin = 0.001`，`0.965^194 ≈ 0.001`），但那是给
 * 「每帧 tick 一次」的自动模式准备的，这里只关心最终位置，代价不值得。
 *
 * 注意别动 `alphaDecay`：把它调大（0.05 / 0.06）虽然把迭代数降到 135 / 112 次，
 * 但节点位移会跳到平均 185~548px —— 那才是真的换了一张图。要做成完全无阻塞只能
 * 把布局挪进 Web Worker，那需要改 `vite` 打包入口与「先画后补坐标」的异步流程。
 */
export const SIMULATION_MAX_TICKS = 120

/** 截断过长标签并追加省略号。 */
export function shortLabel(label: string): string {
  return label.length > 12 ? `${label.slice(0, 12)}…` : label
}

/**
 * 节点渲染件。
 *
 * 两个约束叠在一起，缺一个都会让「hover 时整图重渲染」回来：
 * 1. `memo`：节点 `data` 引用在置灰/高亮状态没变时被上面的 effect 原样保留，
 *    React Flow 因此可以跳过重渲染；几百个概念的大图上鼠标每扫过一个节点都要
 *    重走一遍 SVG 子树，不 memo 就是逐帧卡顿。
 * 2. 组件内部用 `useT()` 订阅语言：`memo` 之后父组件的 `useLocale()` 已经无法
 *    通过重渲染把新语言传下来，节点内的「条笔记」「跨书」会停在切换前的译文。
 *    `useT()` 自带订阅，切语言时这个 memo 组件自己会重渲染。
 */
export const MapNodeView = memo(function MapNodeView({ data }: NodeProps): JSX.Element {
  const t = useT()
  const { node, radius, cross, dim, match, neighbour, selected } = data as MapNodeData
  const size = (radius + 8) * 2
  const center = size / 2
  const isBook = node.type === 'book'
  const className = [
    'map-node',
    node.type,
    cross ? 'is-cross' : '',
    dim ? 'is-dim' : '',
    match ? 'is-match' : '',
    neighbour ? 'is-neighbour' : '',
    selected ? 'is-selected' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={className} style={{ width: size, height: size }}>
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />
      <svg className="map-node-svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="map-hit" cx={center} cy={center} r={radius + 8} />
        <circle className="map-node-dot" cx={center} cy={center} r={radius} />
        {isBook ? (
          <>
            <text className="map-book-label" x={center} y={center + radius + 16}>
              {node.label}
            </text>
            <text className="map-book-count" x={center} y={center + radius + 30}>
              {node.noteCount ?? 0} {countUnit(node.noteCount ?? 0, t('条笔记'), t('条笔记一'))}
            </text>
          </>
        ) : (
          <>
            <text className="map-concept-label" x={center} y={center - radius - 7}>
              {shortLabel(node.label)}
            </text>
            {cross ? (
              <text className="map-concept-cross" x={center} y={center + radius + 14}>
                {t('跨书')}
              </text>
            ) : null}
          </>
        )}
      </svg>
    </div>
  )
})

export const NODE_TYPES: NodeTypes = {
  book: MapNodeView,
  concept: MapNodeView,
}

/** 返回节点在小地图中的填充颜色。 */
export function minimapColor(node: Node): string {
  return (node as MapFlowNode).data?.node?.type === 'book' ? 'var(--accent-soft)' : 'var(--white)'
}

/** 返回节点在小地图中的描边颜色。 */
export function minimapStroke(node: Node): string {
  return (node as MapFlowNode).data?.node?.type === 'book' ? 'var(--accent)' : 'var(--accent-dark)'
}

export const MAP_POSITIONS_KEY = 'reading-notes-map-positions'

/** 读取地图位置。 */
export function readMapPositions(): Record<string, { x: number; y: number }> {
  try {
    const value = JSON.parse(localStorage.getItem(MAP_POSITIONS_KEY) ?? '{}') as unknown
    if (!value || typeof value !== 'object') return {}
    const positions: Record<string, { x: number; y: number }> = {}
    for (const [id, point] of Object.entries(value as Record<string, unknown>)) {
      if (!point || typeof point !== 'object') continue
      const x = Number((point as { x?: unknown }).x)
      const y = Number((point as { y?: unknown }).y)
      if (Number.isFinite(x) && Number.isFinite(y)) positions[id] = { x, y }
    }
    return positions
  } catch {
    return {}
  }
}

