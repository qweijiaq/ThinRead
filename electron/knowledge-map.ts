import { listMapNotes } from './db.js'
import type { KnowledgeMapData, KnowledgeMapEdge, KnowledgeMapNode } from '../shared/types.js'

const MAX_NOTES = 300
const MAX_CONCEPTS = 60
const MAX_LINKS_PER_CONCEPT = 3
const MAX_EDGES = 600
const UNTAGGED_NODE_ID = 'concept:__untagged__'

interface ConceptAccumulator {
  key: string
  label: string
  noteCount: number
  /** 这本书对该概念贡献了多少条笔记：book→concept 的边权只该反映本书记载的强度。 */
  byBook: Map<string, number>
}

/**
 * 标签按小写 key 去重，保留首次出现的展示形式。
 * 概念节点本身用小写 key 建图，若这里按原始大小写去重，"AI" 与 "ai" 会各算一次，
 * 同一条笔记给同一个概念累加两次热度。
 */
function dedupeTags(raw: string[]): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const item of raw) {
    const tag = item.trim()
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
  }
  return tags
}

/**
 * 概念图：书是大节点，标签是概念节点。
 * 笔记不直接铺在图上，而是挂在概念下面，避免一屏几百个点。
 */
export function buildKnowledgeMap(): KnowledgeMapData {
  const { notes, total } = listMapNotes(MAX_NOTES)
  const nodes: KnowledgeMapNode[] = []
  const edges: KnowledgeMapEdge[] = []
  const edgeKeys = new Set<string>()
  const bookNodes = new Map<string, KnowledgeMapNode>()
  const concepts = new Map<string, ConceptAccumulator>()
  const noteTags = new Map<string, string[]>()
  const untaggedByBook = new Map<string, number>()
  let untaggedNotes = 0

  /** 添加边。 */
  function addEdge(source: string, target: string, kind: KnowledgeMapEdge['kind'], weight: number): void {
    // 节点 id 里带着用户自由输入的标签文本，标签本身可以含 `|`：
    // 用 `|` 拼 key 会让 `concept:a|b` + `concept:c` 与 `concept:a` + `concept:b|c` 撞成同一个 key，
    // 后一条边被当成重复静默丢弃。`\u0000` 不会出现在标签里。
    const pair = [source, target].sort()
    const key = pair.join('\u0000')
    if (edgeKeys.has(key)) return
    edgeKeys.add(key)
    edges.push({
      // id 保持可读：encodeURIComponent 会把 `|` 转义成 %7C，拼回去同样唯一。
      id: `edge:${pair.map((item) => encodeURIComponent(item)).join('|')}`,
      source,
      target,
      kind,
      weight: Math.round(weight * 100) / 100,
      cross: false,
    })
  }

  for (const note of notes) {
    let book = bookNodes.get(note.bookId)
    if (!book) {
      book = {
        id: `book:${note.bookId}`,
        type: 'book',
        label: note.bookTitle,
        bookId: note.bookId,
        bookTitle: note.bookTitle,
        chapterId: null,
        chapterTitle: null,
        noteId: null,
        kind: null,
        weight: 0,
        tags: [],
        noteCount: 0,
        preview: null,
      }
      bookNodes.set(note.bookId, book)
      nodes.push(book)
    }
    book.noteCount = (book.noteCount ?? 0) + 1

    const tags = dedupeTags(note.tags)
    noteTags.set(note.id, tags)
    if (tags.length === 0) {
      untaggedNotes += 1
      untaggedByBook.set(note.bookId, (untaggedByBook.get(note.bookId) ?? 0) + 1)
    }
    for (const tag of tags) {
      const key = tag.toLowerCase()
      let concept = concepts.get(key)
      if (!concept) {
        concept = { key, label: tag, noteCount: 0, byBook: new Map() }
        concepts.set(key, concept)
      }
      concept.noteCount += 1
      concept.byBook.set(note.bookId, (concept.byBook.get(note.bookId) ?? 0) + 1)
    }
  }

  const picked = [...concepts.values()]
    .sort((a, b) => b.noteCount - a.noteCount || a.label.localeCompare(b.label))
    .slice(0, MAX_CONCEPTS)
  const pickedKeys = new Set(picked.map((concept) => concept.key))
  const conceptNodes = new Map<string, KnowledgeMapNode>()

  for (const concept of picked) {
    const id = `concept:${concept.key}`
    const node: KnowledgeMapNode = {
      id,
      type: 'concept',
      label: concept.label,
      bookId: '',
      bookTitle: '',
      chapterId: null,
      chapterTitle: null,
      noteId: null,
      kind: null,
      weight: concept.noteCount,
      tags: [concept.label],
      noteCount: concept.noteCount,
      preview: null,
    }
    conceptNodes.set(concept.key, node)
    nodes.push(node)
    for (const [bookId, bookNoteCount] of concept.byBook) {
      const book = bookNodes.get(bookId)
      if (!book) continue
      addEdge(book.id, id, 'book', Math.min(3, 1 + bookNoteCount * 0.1))
    }
  }

  if (untaggedNotes > 0) {
    nodes.push({
      id: UNTAGGED_NODE_ID,
      type: 'concept',
      label: '未归类',
      bookId: '',
      bookTitle: '',
      chapterId: null,
      chapterTitle: null,
      noteId: null,
      kind: null,
      weight: untaggedNotes,
      tags: [],
      noteCount: untaggedNotes,
      preview: null,
    })
    for (const [bookId, count] of untaggedByBook) {
      const book = bookNodes.get(bookId)
      if (!book) continue
      addEdge(book.id, UNTAGGED_NODE_ID, 'book', Math.min(3, 1 + count * 0.1))
    }
  }

  const cooccurrence = new Map<string, { a: string; b: string; count: number }>()
  for (const note of notes) {
    const tags = (noteTags.get(note.id) ?? []).filter((tag) => pickedKeys.has(tag.toLowerCase()))
    for (let index = 0; index < tags.length; index++) {
      for (let other = index + 1; other < tags.length; other++) {
        const a = `concept:${tags[index]!.toLowerCase()}`
        const b = `concept:${tags[other]!.toLowerCase()}`
        if (a === b) continue
        const key = [a, b].sort().join('|')
        const entry = cooccurrence.get(key)
        if (entry) entry.count += 1
        else cooccurrence.set(key, { a, b, count: 1 })
      }
    }
  }

  const perConcept = new Map<string, Array<{ id: string; count: number }>>()
  for (const entry of cooccurrence.values()) {
    if (!perConcept.has(entry.a)) perConcept.set(entry.a, [])
    if (!perConcept.has(entry.b)) perConcept.set(entry.b, [])
    perConcept.get(entry.a)!.push({ id: entry.b, count: entry.count })
    perConcept.get(entry.b)!.push({ id: entry.a, count: entry.count })
  }
  for (const [conceptId, links] of perConcept) {
    for (const link of links.sort((a, b) => b.count - a.count).slice(0, MAX_LINKS_PER_CONCEPT)) {
      addEdge(conceptId, link.id, 'tag', Math.min(4, 0.6 + link.count * 0.6))
    }
  }

  for (const node of nodes) {
    if (node.type === 'book') node.weight = 2 + (node.noteCount ?? 0) * 0.6
    else node.weight = Math.min(16, 4 + (node.noteCount ?? 0) * 1.4)
  }

  // 按权重降序截断：边是按「书边 → tag 边」插入的，直接切前 600 条会把后插入的强共现边丢掉、
  // 留下弱边，图上出现孤立概念，且结果随笔记顺序变化。id 作次级排序键保证同一份数据输出稳定。
  const topEdges = [...edges]
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
    .slice(0, MAX_EDGES)

  // 语义索引是否就绪，按「图上这批笔记是否都已建好向量」判断。
  // 硬编码 true 会让 ipc 的 `if (!map.semanticReady && displayedNotes > 0) warmSemanticIndex()`
  // 永远不成立，索引补齐逻辑变成死代码。
  const semanticReady = notes.length > 0 && notes.every((note) => (note.vector?.length ?? 0) > 0)

  return {
    nodes,
    edges: topEdges,
    semanticReady,
    totalNotes: total,
    displayedNotes: notes.filter((note) => (noteTags.get(note.id) ?? []).length > 0).length,
    untaggedNotes,
  }
}
