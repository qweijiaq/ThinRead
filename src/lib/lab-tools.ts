import type { LabToolId } from '../../shared/types.js'

export type LabToolKind = 'chat' | 'report' | 'quiz' | 'merge' | 'dedupe' | 'pdf'

export interface LabToolBase {
  id: LabToolId
  group: string
  title: string
  description: string
  /** 首屏「常用」分组；其余工具仍按研究/深读/学习/整理排列。 */
  recommended?: boolean
  /**
   * 书选择器形态。**必填**：消费端（`LabView` 的 `sourceHint` / `sourceLabel`）把
   * `undefined` 与 `'none'` 完全等价处理，新增工具时漏写不会有任何编译错误，
   * 只会静默丢掉书选择器。
   */
  books: 'none' | 'single' | 'multi'
}

/** 由工作台统一渲染「选书 / 选章 / 提问」输入区的工具。 */
interface LabToolWithInputs {
  kind: 'chat' | 'report' | 'quiz'
  chapter?: boolean
  question?: boolean
  questionLabel?: string
  questionPlaceholder?: string
}

/**
 * 由独立面板渲染的工具（概念合并 / 卡片去重 / 扫描页）。
 * 这些面板不读 `chapter` / `question`，所以收紧成 `never`：
 * 「pdf 却带 chapter:true」「dedupe 却带 question」这类无效组合在编译期就报错，
 * 而不是留一堆永远没人读的配置。
 */
interface LabToolStandalone {
  kind: 'merge' | 'dedupe' | 'pdf'
  chapter?: never
  question?: never
  questionLabel?: never
  questionPlaceholder?: never
}

export type LabTool = LabToolBase & (LabToolWithInputs | LabToolStandalone)

/**
 * 工作台只保留四类任务：研究、深读、学习、整理。
 * 分享已回到成书页，关系图取代了实体网络，语音和行动实验不再单独占入口。
 *
 * 用 `Record<LabToolId, LabTool>` 而不是数组：`LabToolId` 新增成员而这里漏登记时编译期直接
 * 报错。以前是数组，`labTool(id)` 返回 `undefined`，`LabView` 再用 `?? LAB_TOOLS[0]!` 静默
 * 兜底到第一个工具——用户点 A 工具看到的却是 B 工具的界面和上下文，极难排查。
 * 键的插入顺序就是侧栏顺序（`Object.values` 对字符串键保序），第一条仍是兜底工具。
 */
type LabToolDefinition = Omit<LabTool, 'id'>

/** 定义表：键就是 id，避免「键与 id 不一致」这种手写重复。 */
const LAB_TOOL_DEFINITIONS: Record<LabToolId, LabToolDefinition> = {
  'library-research': {
    group: '研究',
    recommended: true,
    title: '全库研究',
    description: '跨所有书和笔记提问，答案带书名与章节依据。',
    kind: 'chat',
    books: 'none',
  },
  'author-roundtable': {
    group: '研究',
    title: '作者圆桌',
    description: '让一位或两位作者回答你的质疑，或让两位作者互相回应。',
    kind: 'chat',
    books: 'multi',
    // 不设 `questionLabel`：`LabView` 只在 `kind === 'report' && tool.question` 时渲染提问框，
    // chat 分支走 `LabChat`（它自带「继续追问…」输入框），这里的文案永远不会出现在界面上。
  },
  'devils-advocate': {
    group: '研究',
    title: '魔鬼代言人',
    description: 'AI 站在反方挑战这一章，逼你把理解说清楚。',
    kind: 'chat',
    books: 'single',
    chapter: true,
  },
  'book-club': {
    group: '研究',
    title: '多角色读书会',
    description: '初学者、怀疑者和实践者围绕这一章轮流发言。',
    kind: 'chat',
    books: 'single',
    chapter: true,
  },
  'cross-book-synthesis': {
    group: '研究',
    recommended: true,
    title: '跨书综述',
    description: '选几本书和一个主题，生成带引用的共同点、分歧和盲点。',
    kind: 'report',
    books: 'multi',
    question: true,
    questionLabel: '综述主题',
    questionPlaceholder: '例如：这几本书如何理解习惯的形成？',
  },
  'reading-path': {
    group: '研究',
    title: '阅读路径',
    description: '给一个目标，从书库里排出一条按顺序阅读的路线。',
    kind: 'report',
    books: 'multi',
    question: true,
    questionLabel: '学习目标',
    questionPlaceholder: '例如：30 天理解习惯形成',
  },
  'weekly-review': {
    group: '研究',
    title: '每周复盘',
    description: '把最近一周的笔记整理成一份安静的复盘。',
    kind: 'report',
    books: 'none',
  },
  'annual-report': {
    group: '研究',
    title: '年度阅读报告',
    description: '回顾读过的书、反复出现的概念和观点变化。',
    kind: 'report',
    books: 'none',
  },
  'argument-map': {
    group: '深读',
    title: '论证地图',
    description: '把一章拆成主张、前提、证据和反例的层次树。',
    kind: 'report',
    books: 'single',
    chapter: true,
  },
  'chapter-annotations': {
    group: '深读',
    recommended: true,
    title: '全章批注',
    description: '为整章生成克制的批注，只解释真正有信息增量的地方。',
    kind: 'report',
    books: 'single',
    chapter: true,
  },
  'margin-note': {
    group: '深读',
    title: 'AI 批注',
    description: '粘贴一句原文，生成一条解释、呼应或反例的批注。',
    kind: 'report',
    books: 'single',
    chapter: true,
    question: true,
    questionLabel: '选中的原文',
    questionPlaceholder: '粘贴你想批注的一段原文…',
  },
  'view-timeline': {
    group: '深读',
    title: '观点演变',
    description: '围绕一个概念，看你从早期到现在的理解变化。',
    kind: 'report',
    books: 'none',
    question: true,
    questionLabel: '概念或关键词',
    questionPlaceholder: '例如：意志力',
  },
  'knowledge-gaps': {
    group: '深读',
    title: '知识缺口',
    description: '分析概念图里的孤立主题、冲突和下一步值得补的内容。',
    kind: 'report',
    books: 'none',
  },
  'fact-check': {
    group: '深读',
    title: '事实核查',
    description: '逐条核查本章的事实性主张，区分库内依据和需要外部核查。',
    kind: 'report',
    books: 'single',
    chapter: true,
  },
  'pdf-page': {
    group: '深读',
    title: '扫描页 / 图表理解',
    description: '渲染 PDF 某一页，用本机 OCR 读取文字，再解释图表、版式和关键数据。',
    kind: 'pdf',
    books: 'none',
  },
  'podcast': {
    group: '深读',
    recommended: true,
    title: '双人播客',
    description: '把章节变成一段主持人与作者视角的对谈脚本，可复制、导出或存为笔记。',
    kind: 'report',
    books: 'single',
    chapter: true,
  },
  'adaptive-quiz': {
    group: '学习',
    recommended: true,
    title: '自适应出题',
    description: '按当前章节生成主旨、为什么、比较、应用和反例题，并检查自由回答。',
    kind: 'quiz',
    books: 'single',
    chapter: true,
  },
  'concept-merge': {
    group: '整理',
    title: '概念合并',
    description: '找出重复或近义的标签，合并成一张更干净的概念表。',
    kind: 'merge',
    books: 'none',
  },
  'card-dedupe': {
    group: '整理',
    title: '卡片去重',
    // 文案必须和实现一致：`findDuplicateNotes()`（electron/ai/lab.ts）跨章直接跳过、
    // 且只扫最近 500 条笔记，`LabDuplicateCards` 的运行提示写的也是「只扫描同一章里的卡片」。
    // 原来写「同一本书里」会让用户以为这是全书去重，扫不到就以为是漏了。
    description: '找出同一章里高度相似的卡片，合并内容和证据（只扫描最近的卡片）。',
    kind: 'dedupe',
    books: 'none',
  },
}

const LAB_TOOL_BY_ID = Object.fromEntries(
  Object.entries(LAB_TOOL_DEFINITIONS).map(([id, definition]) => [id, { ...definition, id: id as LabToolId }]),
) as Record<LabToolId, LabTool>

export const LAB_TOOLS: LabTool[] = Object.values(LAB_TOOL_BY_ID)

/** 按 ID 查找实验工具定义。 */
export function labTool(id: LabToolId): LabTool {
  return LAB_TOOL_BY_ID[id]
}
