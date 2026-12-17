import { LoadingStatus } from './Skeleton.js'
import { Button, Field } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { MiniMapDot } from './MiniMapDot.js'
import { bridge } from '../lib/bridge.js'
import {  useCallback, useEffect, useMemo, useRef, useState, type JSX, type MouseEvent as ReactMouseEvent } from 'react'

import { countUnit, t, useLocale } from '../lib/i18n.js'
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  useEdgesState,
  useNodesState,

  type OnSelectionChangeParams,
  type ReactFlowInstance } from '@xyflow/react'






import '@xyflow/react/dist/style.css'
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation } from 'd3-force'


import type {
  BookSummary,
  KnowledgeMapData,
  KnowledgeMapNode,
  LibraryNote } from '../../shared/types.js'



import { exportFlowImage, graphImageFilename } from '../lib/flow-image.js'
import { knowledgeMapToMermaid, mermaidFence } from '../lib/mermaid-graph.js'
import { noteDisplayTitle } from '../lib/note-display.js'
import { Checkbox } from './Checkbox.js'
import { EmptyState } from './EmptyState.js'
import { LabRelationGraph } from './LabRelationGraph.js'
import { KnowledgeMapDetail } from './KnowledgeMapDetail.js'
import { Select } from './Select.js'

interface KnowledgeMapProps {
  initialQuery?: string
  books: BookSummary[]
  onBack(): void
  onOpenNote(node: KnowledgeMapNode): void
  onOpenBook(bookId: string): void
}

import {
  DETAIL_NOTE_LIMIT,
  DETAIL_NOTE_SHOWN,
  EDGE_KIND_LABEL,
  MAP_POSITIONS_KEY,
  MINIMAP_HEIGHT,
  MINIMAP_WIDTH,
  NODE_TYPES,
  NOTICE_MS,
  ONLY_VISIBLE_NODES,
  SAVE_NOTICE_MS,
  SIMULATION_MAX_TICKS,
  buildDetailFilter,
  jitter,
  minimapColor,
  minimapStroke,
  nextPaint,
  readMapPositions } from './knowledge-map-helpers.js'
import type { SimNode, SimLink, MapFlowNode, MapFlowEdge } from './knowledge-map-helpers.js'




/** 渲染知识地图组件。 */
export function KnowledgeMap({ initialQuery = '', books, onBack, onOpenNote, onOpenBook }: KnowledgeMapProps): JSX.Element {
  useLocale()
  const [mode, setMode] = useState<'map' | 'relation'>('map')
  const [relationBookId, setRelationBookId] = useState(
    books.find((book) => book.chapterCount > 0)?.id ?? '',
  )
  const [data, setData] = useState<KnowledgeMapData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState(initialQuery)
  const [bookFilter, setBookFilter] = useState('')
  const [crossOnly, setCrossOnly] = useState(false)
  const [hovered, setHovered] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [layoutKey, setLayoutKey] = useState(0)
  const [detailNotes, setDetailNotes] = useState<LibraryNote[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [mapNotice, setMapNotice] = useState<string | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const [imageBusy, setImageBusy] = useState(false)
  const [nodes, setNodes, onNodesChange] = useNodesState<MapFlowNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<MapFlowEdge>([])
  const flowRef = useRef<ReactFlowInstance<MapFlowNode, MapFlowEdge> | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const centerByIdRef = useRef<Map<string, { x: number; y: number }>>(new Map())

  /**
   * 所有 `mapNotice` 的唯一写入口：先清掉上一个定时器再排新的。
   * 旧写法每处都直接 `setMapNotice(...) + setTimeout(...)`，连点导出会叠加多个定时器，
   * 先注册的旧定时器会把刚出现的新提示提前冲掉；组件卸载后也仍会对已卸载组件 setState。
   */
  function showNotice(text: string, ms: number): void {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    setMapNotice(text)
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null
      setMapNotice(null)
    }, ms)
  }

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
  }, [])

  /** 加载相关数据。 */
  async function load(): Promise<void> {
    setLoading(true)
    setError(null)
    try {
      setData(await bridge.getKnowledgeMap())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  useEffect(() => {
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
      setSelected(null)
      setSelectedEdgeId(null)
      setHovered(null)
      // 同时清掉 React Flow 内部选中态，避免方向键继续移动旧的选中节点
      setNodes((current) =>
        current.some((node) => node.selected) ? current.map((node) => (node.selected ? { ...node, selected: false } : node)) : current,
      )
      setEdges((current) =>
        current.some((edge) => edge.selected) ? current.map((edge) => (edge.selected ? { ...edge, selected: false } : edge)) : current,
      )
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setEdges, setNodes])

  const nodeById = useMemo(() => new Map((data?.nodes ?? []).map((node) => [node.id, node])), [data])
  const selectedNode = useMemo(() => (selected ? nodeById.get(selected) ?? null : null), [selected, nodeById])
  const hoveredNode = useMemo(() => (hovered ? nodeById.get(hovered) ?? null : null), [hovered, nodeById])
  const conceptBooks = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const edge of data?.edges ?? []) {
      if (edge.kind !== 'book') continue
      const source = nodeById.get(edge.source)
      const target = nodeById.get(edge.target)
      const concept = source?.type === 'concept' ? source : target?.type === 'concept' ? target : null
      const book = source?.type === 'book' ? source : target?.type === 'book' ? target : null
      if (!concept || !book) continue
      if (!map.has(concept.id)) map.set(concept.id, new Set())
      map.get(concept.id)!.add(book.bookId)
    }
    return map
  }, [data, nodeById])
  const focusId = hovered ?? selected
  const neighbours = useMemo(() => {
    const set = new Set<string>()
    if (!data || !focusId) return set
    for (const edge of data.edges) {
      if (edge.source === focusId) set.add(edge.target)
      if (edge.target === focusId) set.add(edge.source)
    }
    return set
  }, [data, focusId])
  const connected = useMemo(() => {
    if (!data || !selectedNode) return []
    const ids = new Set<string>()
    for (const edge of data.edges) {
      if (edge.source === selectedNode.id) ids.add(edge.target)
      if (edge.target === selectedNode.id) ids.add(edge.source)
    }
    return [...ids].map((id) => nodeById.get(id)).filter((node): node is KnowledgeMapNode => Boolean(node))
  }, [data, selectedNode, nodeById])

  const matches = useCallback(
    (node: KnowledgeMapNode): boolean => {
      const term = query.trim().toLowerCase()
      if (!term) return true
      return `${node.label} ${node.bookTitle} ${node.tags.join(' ')}`.toLowerCase().includes(term)
    },
    [query],
  )
  const dimmed = useCallback(
    (node: KnowledgeMapNode): boolean => {
      if (focusId) return !(node.id === focusId || neighbours.has(node.id))
      /**
       * 三个维度是**叠加**关系，不能写成互斥的 early-return。
       * 旧写法先 `if (bookFilter) return …`、再 `if (crossOnly) return …`、最后才判 query，
       * 于是选中某本书或勾上「只看跨书概念」之后，搜索词的匹配着色被整段跳过（搜索框看起来
       * 失效）。这里把每个维度算成布尔值再统一取并集。
       */
      const failsBook = bookFilter
        ? node.type === 'book'
          ? node.bookId !== bookFilter
          : !conceptBooks.get(node.id)?.has(bookFilter)
        : false
      const failsCross = crossOnly && node.type === 'concept' && (conceptBooks.get(node.id)?.size ?? 0) < 2
      const failsQuery = query.trim() !== '' && !matches(node)
      return failsBook || failsCross || failsQuery
    },
    [bookFilter, conceptBooks, crossOnly, focusId, matches, neighbours, query],
  )
  const edgeDimmed = useCallback(
    (sourceId: string, targetId: string): boolean => {
      const active = Boolean(focusId && (sourceId === focusId || targetId === focusId))
      if (focusId) return !active
      const source = nodeById.get(sourceId)
      const target = nodeById.get(targetId)
      if (bookFilter) {
        const relevant = [source, target].some((node) =>
          node?.type === 'book' ? node.bookId === bookFilter : node?.type === 'concept' ? conceptBooks.get(node.id)?.has(bookFilter) : false,
        )
        if (!relevant) return true
      }
      if (crossOnly) {
        const concepts = [source, target].filter((node): node is KnowledgeMapNode => node?.type === 'concept')
        if (concepts.length > 0 && !concepts.some((node) => (conceptBooks.get(node.id)?.size ?? 0) > 1)) return true
      }
      return false
    },
    [bookFilter, conceptBooks, crossOnly, focusId, nodeById],
  )

  // d3-force 只负责计算初始/重排坐标，交互交给 React Flow 的视口与拖拽
  useEffect(() => {
    if (!data) return
    const dataNodes = new Map(data.nodes.map((node) => [node.id, node]))
    const bookNodes = data.nodes
      .filter((node) => node.type === 'book')
      .sort((a, b) => a.bookId.localeCompare(b.bookId))
    const bookPositions = new Map<string, { x: number; y: number }>()
    bookNodes.forEach((node, index) => {
      const angle = (Math.PI * 2 * index) / Math.max(1, bookNodes.length) - Math.PI / 2
      bookPositions.set(node.bookId, {
        x: 600 + Math.cos(angle) * Math.min(300, 140 + bookNodes.length * 26),
        y: 380 + Math.sin(angle) * Math.min(220, 100 + bookNodes.length * 22),
      })
    })
    const conceptBookPositions = new Map<string, Array<{ x: number; y: number }>>()
    for (const edge of data.edges) {
      if (edge.kind !== 'book') continue
      const source = dataNodes.get(edge.source)
      const target = dataNodes.get(edge.target)
      const concept = source?.type === 'concept' ? source : target?.type === 'concept' ? target : null
      const book = source?.type === 'book' ? source : target?.type === 'book' ? target : null
      if (!concept || !book) continue
      const position = bookPositions.get(book.bookId)
      if (!position) continue
      if (!conceptBookPositions.has(concept.id)) conceptBookPositions.set(concept.id, [])
      conceptBookPositions.get(concept.id)!.push(position)
    }

    const simNodes: SimNode[] = data.nodes.map((node) => {
      if (node.type === 'book') {
        const position = bookPositions.get(node.bookId) ?? { x: 600, y: 380 }
        return {
          ...node,
          radius: Math.min(34, 20 + (node.noteCount ?? 0) * 0.5),
          x: position.x,
          y: position.y,
        }
      }
      const positions = conceptBookPositions.get(node.id) ?? []
      const base =
        positions.length > 0
          ? {
              x: positions.reduce((sum, point) => sum + point.x, 0) / positions.length,
              y: positions.reduce((sum, point) => sum + point.y, 0) / positions.length,
            }
          : { x: 600, y: 380 }
      return {
        ...node,
        radius: Math.min(26, 8 + node.weight * 0.8),
        x: base.x + jitter(node.id, layoutKey, 1) * 120,
        y: base.y + jitter(node.id, layoutKey, 2) * 90,
      }
    })
    const simLinks: SimLink[] = data.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      kind: edge.kind,
      weight: edge.weight,
      cross: edge.cross,
    }))
    const simulation = forceSimulation<SimNode>(simNodes)
      .stop()
      .force(
        'link',
        forceLink<SimNode, SimLink>(simLinks)
          .id((node) => node.id)
          .distance((link) => (link.kind === 'book' ? 115 : 165))
          .strength((link) => (link.kind === 'book' ? 0.5 : 0.16)),
      )
      .force('charge', forceManyBody<SimNode>().strength((node) => (node.type === 'book' ? -760 : -150)))
      .force('center', forceCenter(600, 380))
      .force('collide', forceCollide<SimNode>().radius((node) => node.radius + 6))
      .alpha(1)
      .alphaDecay(0.035)
    // 同步 tick 是主线程上的阻塞开销，次数按「布局质量已经不再改善」定（见 SIMULATION_MAX_TICKS）。
    for (let tick = 0; tick < SIMULATION_MAX_TICKS; tick++) simulation.tick()

    const centers = new Map<string, { x: number; y: number }>()
    const savedPositions = readMapPositions()
    const flowNodes: MapFlowNode[] = simNodes.map((simNode) => {
      const original = dataNodes.get(simNode.id) ?? simNode
      const size = (simNode.radius + 8) * 2
      const saved = savedPositions[simNode.id]
      const x = saved?.x ?? simNode.x ?? 600
      const y = saved?.y ?? simNode.y ?? 380
      centers.set(simNode.id, { x, y })
      return {
        id: simNode.id,
        type: original.type === 'book' ? 'book' : 'concept',
        position: { x, y },
        origin: [0.5, 0.5],
        width: size,
        height: size,
        ariaLabel: original.label,
        ariaRole: 'button',
        data: {
          node: original,
          radius: simNode.radius,
          cross: original.type === 'concept' && (conceptBooks.get(original.id)?.size ?? 0) > 1,
          dim: false,
          match: false,
          neighbour: false,
          selected: false,
        },
      }
    })
    const flowEdges: MapFlowEdge[] = data.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      type: 'straight',
      interactionWidth: 12,
      className: `map-edge ${edge.kind}${edge.cross ? ' cross' : ''}`,
      data: { kind: edge.kind, cross: edge.cross },
    }))
    centerByIdRef.current = centers
    setNodes(flowNodes)
    setEdges(flowEdges)

    const frame = requestAnimationFrame(() => {
      void flowRef.current?.fitView({ padding: 0.34, maxZoom: 1.4, duration: 0 })
    })
    return () => cancelAnimationFrame(frame)
  }, [conceptBooks, data, layoutKey, setEdges, setNodes])

  // 选中 / 悬停 / 过滤只更新节点 data，不动 position，保证拖拽位置不被重置
  useEffect(() => {
    setNodes((current) => {
      let changed = false
      const next = current.map((flowNode) => {
        const node = flowNode.data.node
        const dim = dimmed(node)
        const match = Boolean(query.trim()) && matches(node)
        const neighbour = Boolean(selected && selected !== node.id && neighbours.has(node.id))
        const isSelected = node.id === selected
        if (
          flowNode.data.dim === dim &&
          flowNode.data.match === match &&
          flowNode.data.neighbour === neighbour &&
          flowNode.data.selected === isSelected
        ) {
          return flowNode
        }
        changed = true
        return { ...flowNode, data: { ...flowNode.data, dim, match, neighbour, selected: isSelected } }
      })
      return changed ? next : current
    })
  }, [data, dimmed, layoutKey, matches, neighbours, query, selected, setNodes])

  useEffect(() => {
    setEdges((current) => {
      let changed = false
      const next = current.map((edge) => {
        const active = Boolean(focusId && (edge.source === focusId || edge.target === focusId))
        const dim = edgeDimmed(edge.source, edge.target)
        const picked = edge.id === selectedEdgeId
        const className = `map-edge ${edge.data?.kind ?? 'semantic'}${edge.data?.cross ? ' cross' : ''}${active ? ' is-active' : ''}${dim ? ' is-dim' : ''}${picked ? ' is-picked' : ''}`
        if (edge.className === className) return edge
        changed = true
        return { ...edge, className }
      })
      return changed ? next : current
    })
  }, [data, edgeDimmed, focusId, layoutKey, selectedEdgeId, setEdges])

  useEffect(() => {
    if (!selectedNode) {
      setDetailNotes([])
      setDetailError(null)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    const filter = buildDetailFilter(selectedNode)
    void bridge
      .listLibraryNotes(filter)
      .then((notes) => {
        if (!cancelled) setDetailNotes(notes)
      })
      .catch((err: unknown) => {
        if (!cancelled) setDetailError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedNode?.id, selectedNode?.type, selectedNode?.label, selectedNode?.bookId])

  const bookOptions = useMemo(() => data?.nodes.filter((node) => node.type === 'book') ?? [], [data])
  const relationBooks = useMemo(() => books.filter((book) => book.chapterCount > 0), [books])

  useEffect(() => {
    if (relationBooks.length === 0) return
    if (!relationBooks.some((book) => book.id === relationBookId)) {
      setRelationBookId(relationBooks[0]!.id)
    }
  }, [relationBookId, relationBooks])

  const selectedRelationBook = relationBooks.find((book) => book.id === relationBookId) ?? null
  const conceptCount = data?.nodes.filter((node) => node.type === 'concept').length ?? 0
  const crossConceptCount = [...conceptBooks.values()].filter((entry) => entry.size > 1).length
  /**
   * `bookFilter` 与 `relationBookId` 一样需要事后校正：书籍被删除或重新导入后 `bookId` 会变，
   * 旧 id 留在筛选里会让 `dimmed` 把所有节点判为不相关——整张图变灰，用户看不出原因。
   */
  useEffect(() => {
    if (!bookFilter) return
    if (!bookOptions.some((book) => book.bookId === bookFilter)) setBookFilter('')
  }, [bookFilter, bookOptions])
  const selectedEdge = useMemo(
    () => (selectedEdgeId ? data?.edges.find((edge) => edge.id === selectedEdgeId) ?? null : null),
    [data, selectedEdgeId],
  )
  const selectedEdgeSource = selectedEdge ? nodeById.get(selectedEdge.source) ?? null : null
  const selectedEdgeTarget = selectedEdge ? nodeById.get(selectedEdge.target) ?? null : null

  const handleInit = useCallback((instance: ReactFlowInstance<MapFlowNode, MapFlowEdge>) => {
    flowRef.current = instance
    // 从人物关系切回地图时 React Flow 会重新挂载，补一次 fitView 恢复全图
    if (instance.getNodes().length > 0) {
      requestAnimationFrame(() => {
        void instance.fitView({ padding: 0.34, maxZoom: 1.4, duration: 0 })
      })
    }
  }, [])

  const handleSelectionChange = useCallback(
    ({ nodes: selectedNodes, edges: selectedEdges }: OnSelectionChangeParams<MapFlowNode, MapFlowEdge>) => {
      const nodeId = selectedNodes[0]?.id ?? null
      setSelected(nodeId)
      setSelectedEdgeId(nodeId ? null : selectedEdges[0]?.id ?? null)
    },
    [],
  )

  const handleNodeDoubleClick = useCallback(
    (_event: ReactMouseEvent, node: MapFlowNode) => {
      if (node.data.node.type === 'book') onOpenBook(node.data.node.bookId)
    },
    [onOpenBook],
  )

  const handleNodeMouseEnter = useCallback((_event: ReactMouseEvent, node: MapFlowNode) => {
    setHovered(node.id)
  }, [])

  const handleNodeMouseLeave = useCallback(() => {
    setHovered(null)
  }, [])

  const handleNodeDragStop = useCallback(() => {
    const current = flowRef.current?.getNodes() ?? []
    const positions = Object.fromEntries(current.map((node) => [node.id, node.position]))
    try {
      localStorage.setItem(MAP_POSITIONS_KEY, JSON.stringify(positions))
    } catch {
      // 布局持久化失败不影响本次拖拽。
    }
  }, [])

  /** 聚焦首个匹配。 */
  function focusFirstMatch(): void {
    if (!data) return
    // 空搜索框回车也要拦住：`matches()` 对空 query 恒为 true，会「随机」选中并聚焦第一个
    // 节点，跟用户意图无关。
    if (!query.trim()) return
    const found = data.nodes.find((node) => matches(node))
    if (!found) {
      // 找不到时原本静默 return，用户不知道回车有没有生效。
      showNotice(t('没有匹配的节点'), NOTICE_MS)
      return
    }
    setSelected(found.id)
    setSelectedEdgeId(null)
    requestAnimationFrame(() => focusNode(found.id))
  }

  /** 复制Mermaid。 */
  async function copyMermaid(): Promise<void> {
    if (!data) return
    const text = mermaidFence(knowledgeMapToMermaid(data))
    try {
      await bridge.copyText(text)
      showNotice(t('Mermaid 已复制'), NOTICE_MS)
      return
    } catch {
      // 主进程剪贴板不可用：退到浏览器剪贴板，再退到 execCommand。
    }
    try {
      await navigator.clipboard.writeText(text)
      showNotice(t('Mermaid 已复制'), NOTICE_MS)
      return
    } catch {
      // 两条路径都不通，走最后一条降级路径。
    }
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    /**
     * `document.execCommand('copy')` 已废弃，返回值是唯一能判断成败的凭据（在 Electron 里
     * 也可能返回 false）。旧代码忽略返回值并无条件提示「Mermaid 已复制」，用户会以为复制成功
     * 而剪贴板其实是空的——复制失败必须如实说出来。
     */
    let copied = false
    try {
      copied = document.execCommand('copy')
    } catch {
      copied = false
    } finally {
      area.remove()
    }
    showNotice(copied ? t('Mermaid 已复制') : t('Mermaid 复制失败'), NOTICE_MS)
  }

  /** 导出图片。 */
  async function exportImage(): Promise<void> {
    if (imageBusy || !data) return
    setImageBusy(true)
    setError(null)
    try {
      // 大图开着 `onlyRenderVisibleElements` 时，画布外节点根本不在 DOM 里，
      // html-to-image 克隆出来就是一张缺节点的图。`imageBusy` 同时是「关掉虚拟化」的开关，
      // 这里必须先等 React 把那一版提交上去再抓（否则抓到的还是上一帧的 DOM）。
      if (nodes.length > ONLY_VISIBLE_NODES) await nextPaint()
      const result = await exportFlowImage({
        root: stageRef.current,
        nodes: flowRef.current?.getNodes() ?? [],
        filename: graphImageFilename(t('知识地图')),
      })
      if (result.saved) {
        showNotice(`${t('已保存到')} ${result.path ?? t('图片')}`, SAVE_NOTICE_MS)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setImageBusy(false)
    }
  }

  /** 缩放按。 */
  function zoomBy(factor: number): void {
    const flow = flowRef.current
    if (!flow) return
    if (factor >= 1) void flow.zoomIn({ duration: 160 })
    else void flow.zoomOut({ duration: 160 })
  }

  /** 适配图谱。 */
  function fitGraph(): void {
    void flowRef.current?.fitView({ padding: 0.34, maxZoom: 1.4, duration: 240 })
  }

  /** 聚焦节点。 */
  function focusNode(id: string): void {
    const flow = flowRef.current
    const position = flow?.getNode(id)?.position ?? centerByIdRef.current.get(id)
    if (!position) return
    void flow?.setCenter(position.x, position.y, { zoom: 1.7, duration: 320 })
  }

  /** 打开书库笔记。 */
  function openLibraryNote(note: LibraryNote): void {
    onOpenNote({
      id: `note:${note.id}`,
      type: 'note',
      label: noteDisplayTitle(note),
      bookId: note.bookId,
      bookTitle: note.bookTitle,
      chapterId: note.chapterId,
      chapterTitle: note.chapterTitle,
      noteId: note.id,
      kind: note.kind,
      weight: note.importance ?? 2,
      tags: note.tags,
      noteCount: null,
      preview: note.content.slice(0, 180),
    })
  }

  const conceptLinks = selectedNode?.type === 'concept' ? connected.filter((node) => node.type === 'concept') : []
  const conceptBooksList = selectedNode?.type === 'concept' ? connected.filter((node) => node.type === 'book') : []
  const bookConcepts = selectedNode?.type === 'book' ? connected.filter((node) => node.type === 'concept') : []
  const detailBookGroups = useMemo(() => {
    const groups = new Map<string, { bookId: string; title: string; count: number; latest: string }>()
    for (const note of detailNotes) {
      const row = groups.get(note.bookId)
      if (row) {
        row.count += 1
        if (note.updatedAt > row.latest) row.latest = note.updatedAt
      } else {
        groups.set(note.bookId, {
          bookId: note.bookId,
          title: note.bookTitle,
          count: 1,
          latest: note.updatedAt,
        })
      }
    }
    return [...groups.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
  }, [detailNotes])
  /** 详情笔记列表是否只拿到了样本（顶到上限就说明后面还有）。 */
  const detailSampled = detailNotes.length >= DETAIL_NOTE_LIMIT
  /** 该节点在全量聚合里的真实笔记数（不是样本数）。 */
  const detailTotalNotes = selectedNode?.noteCount ?? null
  /** 已列出的条数之后还剩多少条，按全量计数算（样本长度会低估）。 */
  const detailShown = Math.min(detailNotes.length, DETAIL_NOTE_SHOWN)
  const detailRemaining = Math.max(0, (detailTotalNotes ?? detailNotes.length) - detailShown)
  const detailRange = useMemo(() => {
    if (detailNotes.length === 0) return null
    const dates = detailNotes.map((note) => note.updatedAt).filter(Boolean).sort()
    return dates.length > 0 ? { first: dates[0]!, latest: dates[dates.length - 1]! } : null
  }, [detailNotes])

  return (
    <main className="map-view">
      <div className="map-header">
        <div>
          <h1>{mode === 'map' ? t('知识地图') : t('人物关系')}</h1>
          <p>
            {mode === 'map' ? (
              <>
                {/* 英文里 1 个概念/1 本书要换单数形，所以统一走 `countUnit`（与 Library / NotesLibrary 一致）。 */}
                {conceptCount} {countUnit(conceptCount, t('个概念'), t('个概念一'))} · {bookOptions.length}{' '}
                {countUnit(bookOptions.length, t('本书'), t('本书一'))} · {crossConceptCount}{' '}
                {countUnit(crossConceptCount, t('个跨书概念'), t('个跨书概念一'))} · {data?.displayedNotes ?? 0}{' '}
                {countUnit(data?.displayedNotes ?? 0, t('条带标签笔记'), t('条带标签笔记一'))}
                {data && data.untaggedNotes > 0 ? ` · ${data.untaggedNotes} ${t('条未归类')}` : ''}
                {data && data.totalNotes > data.displayedNotes + data.untaggedNotes
                  ? `${t('（共')} ${data.totalNotes} ${t('条）')}`
                  : ''}
                <span className="map-usage">· {t('点击节点查看详情 · 双击打开书 · 拖拽节点或框选')}</span>
              </>
            ) : (
              <>
                {relationBooks.length} {t('本书')} · {t('按人物、组织和事件抽取关系')}
                <span className="map-usage">· {t('选择一本书后生成关系图')}</span>
              </>
            )}
          </p>
        </div>
        <div className="map-actions">
          <div className="map-mode-switch" role="tablist" aria-label={t('地图模式')}>
            <Button
              type="button"
              role="tab"
              aria-selected={mode === 'map'}
              className={mode === 'map' ? 'active' : ''}
              onClick={() => setMode('map')}
            >
              {t('知识地图')}
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={mode === 'relation'}
              className={mode === 'relation' ? 'active' : ''}
              onClick={() => setMode('relation')}
            >
              {t('人物关系')}
            </Button>
          </div>
          <Button type="button" className="ghost-button" onClick={onBack}>
            {t('返回')}
          </Button>
          {mode === 'map' ? (
            <Button
              type="button"
              className="ghost-button"
              onClick={() => {
                try {
                  localStorage.removeItem(MAP_POSITIONS_KEY)
                } catch {
                  // 忽略存储失败。
                }
                setLayoutKey((value) => value + 1)
              }}
            >
              {t('重新布局')}
            </Button>
          ) : null}
        </div>
      </div>

      {mode === 'relation' ? (
        <div className="map-relation">
          <div className="map-relation-toolbar">
            <span>{t('选择一本书')}</span>
            <Select
              value={relationBookId}
              onChange={setRelationBookId}
              ariaLabel={t('选择关系图书')}
              options={relationBooks.map((book) => ({ value: book.id, label: `${book.title}${book.author ? ` · ${book.author}` : ''}` }))}
            />
          </div>
          {selectedRelationBook ? (
            <LabRelationGraph bookId={selectedRelationBook.id} bookTitle={selectedRelationBook.title} />
          ) : (
            <EmptyState className="map-empty" hint={t('书架里还没有书。先导入一本书，再来抽取人物关系。')} />
          )}
        </div>
      ) : (
        <>
      <div className="map-toolbar">
        <Field
          className="map-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              focusFirstMatch()
            }
          }}
          placeholder={t('搜索概念或书名，回车定位…')}
          aria-label={t('搜索概念或书名')}
        />
        <Select
          className="filter-select"
          value={bookFilter}
          onChange={setBookFilter}
          ariaLabel={t('按书筛选')}
          options={[
            { value: '', label: t('全部书') },
            ...bookOptions.map((book) => ({ value: book.bookId, label: book.label })),
          ]}
        />
        <Checkbox className="map-toggle" checked={crossOnly} onChange={setCrossOnly} label={t('只看跨书概念')} />
        <div className="map-zoom">
          <Button type="button" onClick={() => zoomBy(1.2)} aria-label={t('放大')}>
            ＋
          </Button>
          <Button type="button" onClick={() => zoomBy(0.83)} aria-label={t('缩小')}>
            －
          </Button>
          <Button type="button" onClick={fitGraph} aria-label={t('重置视图')}>
            {t('全图')}
          </Button>
          <Button type="button" onClick={() => void copyMermaid()} aria-label={t('复制 Mermaid 图')}>
            {t('复制 Mermaid')}
          </Button>
          <Button type="button" onClick={() => void exportImage()} disabled={imageBusy} aria-label={t('导出地图图片')}>
            {imageBusy ? t('导出中…') : t('导出图片')}
          </Button>
        </div>
        {mapNotice ? <span className="map-copy-notice" role="status">{mapNotice}</span> : null}
      </div>

      {error ? <div className="inline-error map-error">{error}</div> : null}
      {data && conceptCount === 0 ? (
        <p className="map-hint">{t('还没有带标签的笔记，概念图暂时为空；你仍然可以在笔记库里浏览全部笔记。')}</p>
      ) : null}

      <div className="map-stage" ref={stageRef}>
        {loading && !data ? (
          <LoadingStatus label={t('正在整理知识地图…')} />
        ) : null}
        {!loading && data && data.nodes.length === 0 ? (
          <EmptyState className="map-empty" hint={t('还没有带标签的笔记。先去读一章生成卡片，地图会从概念里长出来。')} />
        ) : null}
        {data && data.nodes.length > 0 ? (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onInit={handleInit}
            onSelectionChange={handleSelectionChange}
            onNodeDoubleClick={handleNodeDoubleClick}
            onNodeMouseEnter={handleNodeMouseEnter}
            onNodeMouseLeave={handleNodeMouseLeave}
            onNodeDragStop={handleNodeDragStop}
            onPaneClick={() => {
              setSelected(null)
              setSelectedEdgeId(null)
            }}
            nodesConnectable={false}
            edgesReconnectable={false}
            // 只在大图上虚拟化，且导出期间强制关闭：屏幕外节点不在 DOM 里时，
            // 导出脚本（flow-image 克隆 `.react-flow__viewport`）会拿到一张缺内容的图。
            onlyRenderVisibleElements={nodes.length > ONLY_VISIBLE_NODES && !imageBusy}
            zoomOnDoubleClick={false}
            multiSelectionKeyCode={null}
            // nodes/edges 是从 data 派生的一次性状态，没有「重新生成」的触发路径；
            // 默认 Backspace/Delete 会真删掉选中节点与相连边，误按一次只能靠「重新布局」恢复。
            deleteKeyCode={null}
            minZoom={0.3}
            maxZoom={3}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--line)" />
            <MiniMap
              position="top-left"
              pannable
              zoomable
              style={{ width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT }}
              bgColor="var(--paper-2)"
              maskColor="var(--minimap-mask)"
              nodeColor={minimapColor}
              nodeStrokeColor={minimapStroke}
              nodeStrokeWidth={2}
              nodeComponent={MiniMapDot}
              ariaLabel={t('知识地图缩略图')}
            />
          </ReactFlow>
        ) : null}

        <div className="map-legend">
          <span>
            <i className="legend-book" /> {t('书')}
          </span>
          <span>
            <i className="legend-concept" /> {t('概念')}
          </span>
          <span>
            <i className="legend-cross" /> {t('跨书概念')}
          </span>
          <span>
            <i className="legend-tag" /> {t('概念共现')}
          </span>
        </div>

        {hoveredNode && hovered !== selected ? (
          <div className="map-tooltip">
            <span className="map-tooltip-source">
              {hoveredNode.type === 'book'
                ? `${hoveredNode.noteCount ?? 0} ${countUnit(hoveredNode.noteCount ?? 0, t('条笔记'), t('条笔记一'))}`
                : `${hoveredNode.noteCount ?? 0} ${countUnit(hoveredNode.noteCount ?? 0, t('条笔记'), t('条笔记一'))} · ${
                    conceptBooks.get(hoveredNode.id)?.size ?? 0
                  } ${countUnit(conceptBooks.get(hoveredNode.id)?.size ?? 0, t('本书'), t('本书一'))}`}
            </span>
            <strong>{hoveredNode.label}</strong>
            <span className="map-tooltip-open">{t('点击查看详情')}</span>
          </div>
        ) : null}

        {selectedEdge ? (
          <div className="map-edge-detail" role="status">
            <span className="map-edge-detail-kind">{t(EDGE_KIND_LABEL[selectedEdge.kind])}</span>
            <span className="map-edge-detail-path">
              {selectedEdgeSource?.label ?? selectedEdge.source} → {selectedEdgeTarget?.label ?? selectedEdge.target}
            </span>
            <Button
              type="button"
              className="icon-button"
              onClick={() => setSelectedEdgeId(null)}
              aria-label={t('关闭关系详情')}
            >
              <CloseIcon />
            </Button>
          </div>
        ) : null}

        {selectedNode ? (
          <KnowledgeMapDetail
            selectedNode={selectedNode}
            conceptBooks={conceptBooks}
            conceptBooksList={conceptBooksList}
            conceptLinks={conceptLinks}
            bookConcepts={bookConcepts}
            detailBookGroups={detailBookGroups}
            detailSampled={detailSampled}
            detailRange={detailRange}
            detailNotes={detailNotes}
            detailLoading={detailLoading}
            detailError={detailError}
            detailRemaining={detailRemaining}
            onClose={() => setSelected(null)}
            onSelectNode={(id) => {
              setSelected(id)
              focusNode(id)
            }}
            onFocus={focusNode}
            onOpenBook={onOpenBook}
            onOpenNote={openLibraryNote}
          />
        ) : null}
      </div>
        </>
      )}
    </main>
  )
}
