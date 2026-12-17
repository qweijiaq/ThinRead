import type { LabToolId } from '../../shared/types.js'

/**
 * 产物/对话的归属范围。
 * - `chapter`：结果只对某一章成立（换章必须重算）
 * - `books`：结果取决于参与了哪几本书
 * - `library`：全库级结论（跨书汇总、周期性复盘等），与当前打开的书无关
 */
export type LabScopeKind = 'chapter' | 'books' | 'library'

/**
 * 每个工具的作用域必须显式列出，报告与对话共用同一份粒度。
 *
 * 以前这里是 `if (...) return ...; return 'all'`：新增工具若忘了声明就会静默落到全局
 * scope，直接复用别的书/章节生成的报告（用户看到错误内容且极难排查）。改成
 * `Record<LabToolId, ...>` 后，只要 `LabToolId` 新增成员而这里漏了，编译期就会报错，
 * 兜底不再是「放开到全局」。
 *
 * 报告侧与对话侧**曾经是两张表**（`REPORT_SCOPE` / `CHAT_SCOPE`），担心同一工具在两边需要
 * 不同粒度。实测 19 个工具在两个维度上逐条相同，两张表只会让「改一张忘另一张」变成新的
 * 漂移源——同一个工具的报告缓存键与会话历史键一旦不同粒度，Chat 与 Report 就共享不了上下文
 * （换一本书后旧对话仍留在 `library` 级）。这里收敛成一张表；将来真需要区分时，
 * 再按 `{ report, chat }` 显式拆开并说明理由，而不是留两份逐字重复的副本。
 */
const TOOL_SCOPE: Record<LabToolId, LabScopeKind> = {
  'margin-note': 'chapter',
  'adaptive-quiz': 'chapter',
  'argument-map': 'chapter',
  'chapter-annotations': 'chapter',
  'fact-check': 'chapter',
  podcast: 'chapter',
  'devils-advocate': 'chapter',
  'book-club': 'chapter',
  'cross-book-synthesis': 'books',
  'reading-path': 'books',
  'author-roundtable': 'books',
  'library-research': 'library',
  'weekly-review': 'library',
  'annual-report': 'library',
  'view-timeline': 'library',
  'knowledge-gaps': 'library',
  'concept-merge': 'library',
  'card-dedupe': 'library',
  'pdf-page': 'library',
}

/** 生成实验数据作用域键。 */
function scopeKey(kind: LabScopeKind, bookIds: string[], chapterId: string): string {
  // 未选章必须走显式哨兵 `chapter:none`，而不是裸 `chapter:` 前缀：旧写法下所有「没选章节」
  // 的历史产物都落在同一个 `chapter:` 键上互相串数据（处理记录 #101）。
  // 读侧 `src/components/LabReport.tsx` 的 `attribution()` 已同步：`none` 与旧数据遗留的
  // 空串都归一化成「无章节」（chapterId 取空），旧 artifact 的归属行为不变。
  if (kind === 'chapter') {
    return `chapter:${chapterId || 'none'}`
  }
  if (kind === 'books') {
    // 去重 + 排序：`['a','a','b']` 与 `['b','a']` 必须落到同一个 scope，否则同一组书会被拆成
    // 多条缓存与历史记录（`LabRequest.bookIds` 顺序由用户勾选顺序决定，本身不稳定）。
    const ids = [...new Set(bookIds.map((id) => id.trim()).filter(Boolean))].sort()
    // 空集合走单独分支并固定成 `books:`：`LabReport.attribution()` 会把它解析成「没有指定书」
    // 再回落当前选择；这里显式返回而不是拼 `books:${''}`，让这条约定只有一处定义。
    if (ids.length === 0) return 'books:'
    return `books:${ids.join(',')}`
  }
  return 'library'
}

/** 生成实验报告作用域键。 */
export function labReportScope(
  tool: LabToolId,
  bookIds: string[],
  _bookId: string,
  chapterId: string,
  _question: string,
): string {
  return scopeKey(TOOL_SCOPE[tool], bookIds, chapterId)
}

/** 生成实验对话作用域键。 */
export function labChatScope(tool: LabToolId, bookIds: string[], chapterId: string): string {
  return scopeKey(TOOL_SCOPE[tool], bookIds, chapterId)
}
