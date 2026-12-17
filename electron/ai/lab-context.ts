





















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





export {
  mergeRelationAliases,
  normalizeRelationGraph,
  normalizeStringList,
} from './lab-relation.js'
import type {
  BookSummary,
  ChatTurn,
  LabRequest,
  Note } from '../../shared/types.js'












import { 
  getBookSummary,
  getChapter,
  getChapters,
  listBooks,
  listLibraryNotes,
  listNotes } from '../db.js'







export { runBookPodcastQueue, podcastSegments } from './lab-podcast.js'
export type { PodcastQueueDeps, PodcastQueueEpisodeInput, PodcastQueueEpisodeResult, PodcastQueueEvent, PodcastQueueOutcome, PodcastSegment } from './lab-podcast.js'

import { buildKnowledgeMap } from '../knowledge-map.js'

import { retrievePassages } from './context.js'






export interface LabContext {
  label: string
  text: string
  bookTitle: string
  chapterTitle: string
  /** 上下文是否被 24k 预算截断；随结果返回，消费方不必反推实现细节。 */
  truncated?: boolean
  /** 实际进入模型的字符数。 */
  auditedChars?: number
}

/** 将对话历史压缩为模型上下文摘要。 */
export function chatHistoryDigest(history: ChatTurn[]): string[] {
  if (history.length === 0) return []
  // `slice(0, -6)` 是「除最后 6 条外的全部」，正好 6 轮时会让同一批对话既进摘要又原文发送。
  const recent = history.slice(-6)
  const older = history.slice(0, Math.max(0, history.length - recent.length))
  const lines: string[] = []
  if (older.length > 0) {
    lines.push(
      `更早对话摘要：${older
        .map((turn) => `${turn.role === 'user' ? '读者' : '助手'}：${turn.content.replace(/\s+/g, ' ').slice(0, 90)}`)
        .join(' | ')}`,
    )
  }
  for (const turn of recent) {
    lines.push(`${turn.role === 'user' ? '读者' : '助手'}：${turn.content.slice(0, 800)}`)
  }
  return lines
}

/** 构建上下文。 */
export function buildContext(request: LabRequest): LabContext {
  if (request.chapterId) return buildChapterContext(request.chapterId, request.question)
  if (request.bookIds && request.bookIds.length > 0) {
    const books = request.bookIds
      .map((id) => getBookSummary(id))
      .filter((book): book is BookSummary => Boolean(book))
    const digest = books.map((book) => bookDigest(book)).join('\n\n---\n\n')
    const text = digest.slice(0, 24_000)
    return {
      label: books.map((book) => `《${book.title}》`).join('、'),
      text,
      bookTitle: '',
      chapterTitle: '',
      truncated: digest.length > text.length,
      auditedChars: text.length,
    }
  }
  if (request.tool === 'knowledge-gaps') {
    const map = buildKnowledgeMap()
    const concepts = map.nodes.filter((node) => node.type === 'concept')
    const books = map.nodes.filter((node) => node.type === 'book')
    const edges = map.edges.filter((edge) => edge.kind === 'tag')
    return {
      label: '全库概念图',
      bookTitle: '',
      chapterTitle: '',
      text: [
        `概念：${concepts.map((node) => `${node.label}(${node.noteCount})`).join('、')}`,
        `书：${books.map((node) => node.label).join('、')}`,
        `关系：${edges.map((edge) => `${edge.source}↔${edge.target}`).join('、')}`,
      ].join('\n'),
    }
  }
  if (request.tool === 'weekly-review') {
    const notes = listLibraryNotes({ limit: 120 })
    const recent = notes.filter((note) => Date.now() - new Date(note.updatedAt).getTime() <= 7 * 24 * 60 * 60 * 1000).slice(0, 40)
    const chosen = recent.length > 0 ? recent : notes.slice(0, 40)
    const activeBooks = new Set(chosen.map((note) => note.bookTitle))
    return {
      label: '最近一周',
      bookTitle: '',
      chapterTitle: '',
      text: `最近一周：${chosen.length} 条笔记，来自 ${activeBooks.size} 本书。\n\n${notesDigest(chosen)}`,
    }
  }
  if (request.tool === 'annual-report') {
    const notes = listLibraryNotes({ limit: 300 })
    const books = listBooks()
    const tags = [...new Set(notes.flatMap((note) => note.tags))].slice(0, 40)
    return {
      label: '年度阅读',
      bookTitle: '',
      chapterTitle: '',
      text: `书：${books.map((book) => `《${book.title}》`).join('、')}\n笔记：${notes.length} 条；反复出现的概念：${tags.join('、') || '暂无'}。\n\n${notesDigest(notes)}`,
    }
  }
  let notes = request.question?.trim()
    ? listLibraryNotes({ query: request.question.trim(), limit: 50 })
    : listLibraryNotes({ limit: 120 })
  if (notes.length === 0) notes = listLibraryNotes({ limit: 120 })
  return {
    label: '全库笔记',
    bookTitle: '',
    chapterTitle: '',
    text: `${listBooks().map((book) => `《${book.title}》`).join('、')}\n\n${notesDigest(notes)}`,
  }
}

/** 构建章节上下文。 */
export function buildChapterContext(chapterId: string, query?: string): LabContext {
  const chapter = getChapter(chapterId)
  const book = getBookSummary(chapter.bookId)
  const notes = listNotes(chapter.bookId, chapterId)
  const condensed = notes.find((note) => note.kind === 'condensed')?.content ?? ''
  const cards = notes
    .filter((note) => note.kind === 'point' || note.kind === 'claim')
    .map((note) => `- [${note.kind}] ${note.title}：${note.content}${note.role ? `（作用：${note.role}）` : ''}`)
    .join('\n')
  const rawBudget = condensed ? 4_000 : 10_000
  const excerpt = query?.trim()
    ? retrievePassages(chapter.text, query, rawBudget)
    : chapter.text.slice(0, rawBudget)
  return {
    label: `《${book?.title ?? ''}》· ${chapter.title}`,
    bookTitle: book?.title ?? '',
    chapterTitle: chapter.title,
    text: [
      `书名《${book?.title ?? ''}》，章节「${chapter.title}」。`,
      // 读薄稿和卡片已经覆盖章节要点时，原文只留作引文定位。
      `章节原文（相关节选）：\n${excerpt}`,
      condensed ? `读薄稿：\n${condensed.slice(0, 5_000)}` : '',
      cards ? `核心卡片：\n${cards.slice(0, 6_000)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 20_000),
  }
}

/** 调用方通常刚查过书目信息：复用传入的 summary，避免对同一 id 再查一次。 */
export function bookDigest(book: BookSummary): string {
  const bookId = book.id
  // 隐藏章节（封面、目录、版权页、广告）不参与综述：与 relationContext 等其它上下文的过滤口径一致，
  // 否则模型会把「目录」「版权页」当成正文结构来引用。
  const chapters = getChapters(bookId).filter((chapter) => !chapter.hidden)
  const notes = listNotes(bookId)
  return [
    `书名《${book.title}》，作者 ${book.author || '未知'}。`,
    `章节：${chapters.map((chapter) => chapter.title).join('；')}`,
    notesDigest(notes).slice(0, 16_000),
  ].join('\n\n')
}

/** 将笔记列表压缩为模型上下文摘要。 */
export function notesDigest(notes: Note[]): string {
  return notes
    .slice(0, 100)
    .map((note) => {
      const content = note.kind === 'condensed' ? note.content.slice(0, 2_000) : note.content.slice(0, 700)
      return `[${note.kind}] ${note.title}（${note.tags.join('/') || '无标签'}）\n${content}`
    })
    .join('\n\n')
    .slice(0, 24_000)
}

/** 返回实验工具报告标题。 */
export function reportTitle(tool: LabRequest['tool']): string {
  const titles: Partial<Record<LabRequest['tool'], string>> = {
    'cross-book-synthesis': '跨书综述',
    'argument-map': '论证地图',
    'weekly-review': '本周阅读复盘',
    'reading-path': '阅读路径',
    'view-timeline': '观点演变',
    'knowledge-gaps': '知识缺口',
    podcast: '双人播客脚本',
    'chapter-annotations': '章节边注',
    'fact-check': '事实核查',
    'annual-report': '年度阅读报告',
  }
  return titles[tool] ?? 'AI 工作台'
}

/** 生成演示模式的实验报告。 */
export function demoReport(request: LabRequest, context: LabContext): string {
  const q = request.question?.trim() || '这次阅读'
  if (request.tool === 'podcast') {
    return [
      'A：欢迎来到页边。今天我们不背结论，只把这一章里最难的一点聊清楚。',
      'B：好。我先给判断：真正稀缺的不是意志力，而是及时发现注意力已经漂走的那个动作。',
      'A：这句话听起来和常见的自律叙事不太一样。为什么环境比决心更重要？',
      'B：因为每一次抵抗诱惑都要消耗注意力。把手机移出视线，等于把一次选择提前做完了。',
      `A：那它的边界在哪里？是不是所有问题都能靠环境设计解决？`,
      'B：不是。环境能减少摩擦，但不能替你决定要做什么。方向仍然要由人自己选。',
      `A：所以读者今天能带走的一句话是什么？`,
      'B：先把环境改到不需要反复下决心，再把决心留给真正重要的选择。',
    ].join('\n\n')
  }
  return [
    `## ${reportTitle(request.tool)}`,
    `演示模式生成，基于 ${context.label}。`,
    '',
    `### 核心结论`,
    `围绕「${q}」，正式模型会综合读薄稿、卡片和原文，给出带引用的判断。`,
    '',
    '### 可以继续追问',
    '- 哪些观点互相支持？',
    '- 哪些地方存在冲突或边界？',
    '- 下一步最值得读什么？',
  ].join('\n')
}



