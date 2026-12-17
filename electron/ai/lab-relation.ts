





















export {
  DUPLICATE_CARD_KINDS,
  DUPLICATE_SCAN_MAX,
  DUPLICATE_SCAN_PAGE,
  MIN_DUPLICATE_LEXICAL,
  MIN_DUPLICATE_SEMANTIC,
  STRONG_DUPLICATE_LEXICAL,
  bigramCounts,
  findDuplicateNotes,
  groupDuplicateCandidates,
  lexicalOverlap,
  normalizeComparable,
  prepareCard,
} from './lab-duplicates.js'
export type {
  PreparedCard,
} from './lab-duplicates.js'
import type { 
  RelationEdge,
  RelationGraph,
  RelationNode,
  RelationNodeKind } from '../../shared/types.js'


























export { runBookPodcastQueue, podcastSegments } from './lab-podcast.js'
export type { PodcastQueueDeps, PodcastQueueEpisodeInput, PodcastQueueEpisodeResult, PodcastQueueEvent, PodcastQueueOutcome, PodcastSegment } from './lab-podcast.js'
import { normalizeForMatch } from '../html.js'









/** 规范化字符串列表。 */
export function normalizeStringList(value: unknown, max = 8): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))].slice(0, max)
  }
  if (typeof value === 'string') {
    return [...new Set(value.split(/[、,，;；]/).map((item) => item.trim()).filter(Boolean))].slice(0, max)
  }
  return []
}

/** 合并模型把同一个人/地点写成多个节点的情况；只合并同类型节点。 */
export function mergeRelationAliases(graph: RelationGraph): RelationGraph {
  const parent = new Map<string, string>()
  /** 并查集查找元素根节点。 */
  const find = (id: string): string => {
    let current = id
    while (parent.get(current) && parent.get(current) !== current) current = parent.get(current)!
    parent.set(id, current)
    return current
  }
  /** 合并两个并查集集合。 */
  const union = (a: string, b: string): void => {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) parent.set(rootB, rootA)
  }
  for (const node of graph.nodes) parent.set(node.id, node.id)
  const owners = new Map<string, string>()
  for (const node of graph.nodes) {
    for (const value of [node.label, ...node.aliases]) {
      const key = normalizeForMatch(value)
      if (!key) continue
      const scoped = `${node.kind}:${key}`
      const existing = owners.get(scoped)
      if (existing && existing !== node.id) union(existing, node.id)
      else owners.set(scoped, node.id)
    }
  }
  const groups = new Map<string, RelationNode[]>()
  for (const node of graph.nodes) {
    const root = find(node.id)
    const list = groups.get(root) ?? []
    list.push(node)
    groups.set(root, list)
  }
  const remap = new Map<string, string>()
  const nodes: RelationNode[] = []
  for (const list of groups.values()) {
    const primary = [...list].sort(
      (a, b) => b.importance - a.importance || a.label.length - b.label.length,
    )[0]!
    const aliases = new Set<string>()
    const chapters = new Set<string>()
    for (const node of list) {
      remap.set(node.id, primary.id)
      aliases.add(node.label)
      node.aliases.forEach((alias) => aliases.add(alias))
      node.chapters?.forEach((chapter) => chapters.add(chapter))
    }
    aliases.delete(primary.label)
    nodes.push({
      ...primary,
      aliases: [...aliases].filter(Boolean).slice(0, 16),
      chapters: [...chapters].slice(0, 16),
      importance: Math.max(...list.map((node) => node.importance)),
      identity: list.map((node) => node.identity).find(Boolean) ?? '',
      rank: list.map((node) => node.rank).find(Boolean) ?? '',
      affiliation: list.map((node) => node.affiliation).find(Boolean) ?? '',
      encyclopedia: [...list].sort((a, b) => b.encyclopedia.length - a.encyclopedia.length)[0]?.encyclopedia ?? '',
      description: [...list].sort((a, b) => b.description.length - a.description.length)[0]?.description ?? '',
      realWorld: list.some((node) => node.realWorld),
    })
  }
  const edges: RelationEdge[] = []
  const seen = new Set<string>()
  for (const edge of graph.edges) {
    const source = remap.get(edge.source) ?? edge.source
    const target = remap.get(edge.target) ?? edge.target
    if (source === target) continue
    const key = `${source}\u0000${target}\u0000${edge.label}`
    if (seen.has(key)) continue
    seen.add(key)
    edges.push({ ...edge, source, target })
  }
  return { ...graph, nodes, edges }
}

/** 规范化关系图谱。 */
export function normalizeRelationGraph(raw: unknown, bookTitle: string): RelationGraph {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : []
  const rawEdges = Array.isArray(obj.edges) ? obj.edges : []
  const nodes: RelationNode[] = []
  const byLabel = new Map<string, string>()
  const validNodeKinds: RelationNodeKind[] = ['person', 'organization', 'place', 'event', 'concept']
  const validRoles = new Set(['detective', 'killer', 'victim', 'witness', 'suspect', 'protagonist', 'supporting', 'other'])
  for (const value of rawNodes.slice(0, 100)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const item = value as Record<string, unknown>
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (!label) continue
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `n${nodes.length + 1}`
    if (nodes.some((node) => node.id === id)) continue
    const kind = validNodeKinds.includes(item.kind as RelationNodeKind) ? (item.kind as RelationNodeKind) : 'concept'
    // 地点、事件和概念不承担「凶手/被害人」这类叙事角色；角色只属于人物。
    const role: RelationNode['role'] =
      kind === 'person' && validRoles.has(String(item.role)) ? (item.role as RelationNode['role']) : 'other'
    const importanceValue = Number(item.importance ?? 3)
    nodes.push({
      id,
      label: label.slice(0, 120),
      kind,
      role,
      importance: Number.isFinite(importanceValue) ? Math.min(5, Math.max(1, Math.round(importanceValue))) : 3,
      identity: typeof item.identity === 'string' ? item.identity.trim().slice(0, 80) : '',
      rank: typeof item.rank === 'string' ? item.rank.trim().slice(0, 80) : '',
      affiliation: typeof item.affiliation === 'string' ? item.affiliation.trim().slice(0, 100) : '',
      aliases: Array.isArray(item.aliases)
        ? item.aliases.filter((alias): alias is string => typeof alias === 'string').map((alias) => alias.trim()).filter(Boolean).slice(0, 12)
        : [],
      realWorld: item.realWorld === true,
      encyclopedia: typeof item.encyclopedia === 'string' ? item.encyclopedia.trim().slice(0, 600) : '',
      description: typeof item.description === 'string' ? item.description.trim().slice(0, 300) : '',
      chapters: normalizeStringList(item.chapters ?? item.chapterRefs ?? item.sources, 16),
    })
    byLabel.set(label, id)
  }
  const ids = new Set(nodes.map((node) => node.id))
  const validEdgeKinds = new Set(['family', 'ally', 'rival', 'suspect', 'motive', 'clue', 'event', 'other'])
  const edges: RelationEdge[] = []
  for (const value of rawEdges.slice(0, 240)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const item = value as Record<string, unknown>
    const rawSource = typeof item.source === 'string' ? item.source.trim() : ''
    const rawTarget = typeof item.target === 'string' ? item.target.trim() : ''
    const source = ids.has(rawSource) ? rawSource : byLabel.get(rawSource)
    const target = ids.has(rawTarget) ? rawTarget : byLabel.get(rawTarget)
    if (!source || !target || source === target) continue
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 30) : '关系'
    const reverseLabel =
      typeof item.reverseLabel === 'string' && item.reverseLabel.trim()
        ? item.reverseLabel.trim().slice(0, 30)
        : label
    edges.push({
      source,
      target,
      label,
      reverseLabel,
      kind: validEdgeKinds.has(String(item.kind)) ? (item.kind as RelationEdge['kind']) : 'other',
      description: typeof item.description === 'string' ? item.description.trim().slice(0, 240) : '',
      chapters: normalizeStringList(item.chapters ?? item.chapterRefs ?? item.sources, 16),
    })
  }
  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : `${bookTitle} · 人物关系图`,
    genre: typeof obj.genre === 'string' ? obj.genre.trim().slice(0, 30) : '未判断',
    summary: typeof obj.summary === 'string' ? obj.summary.trim().slice(0, 600) : '',
    plot: typeof obj.plot === 'string' ? obj.plot.trim().slice(0, 1600) : '',
    nodes,
    edges,
  }
}

