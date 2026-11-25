import type { LabToolId } from '../../shared/types.js'

/**
 * 产物/对话的归属范围。
 * - `chapter`：结果只对某一章成立（换章必须重算）
 * - `books`：结果取决于参与了哪几本书
 * - `library`：全库级结论（跨书汇总、周期性复盘等），与当前打开的书无关
 */
export type LabScopeKind = 'chapter' | 'books' | 'library'

/**
 * 每个工具的作用域必须显式列出。以前这里是 `if (...) return ...; return 'all'`：
 * 新增工具若忘了声明就会静默落到全局 scope，直接复用别的书/章节生成的报告
 * （用户看到错误内容且极难排查）。改成 `Record<LabToolId, ...>` 后，只要 `LabToolId`
 * 新增成员而这里漏了，编译期就会报错，兜底不再是「放开到全局」。
 */
const REPORT_SCOPE: Record<LabToolId, LabScopeKind> = {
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

const CHAT_SCOPE: Record<LabToolId, LabScopeKind> = {
  'author-roundtable': 'books',
  'devils-advocate': 'chapter',
  'book-club': 'chapter',
  'library-research': 'library',
  'weekly-review': 'library',
  'annual-report': 'library',
  'view-timeline': 'library',
  'knowledge-gaps': 'library',
  'concept-merge': 'library',
  'card-dedupe': 'library',
  'pdf-page': 'library',
  'margin-note': 'chapter',
  'adaptive-quiz': 'chapter',
  'argument-map': 'chapter',
  'chapter-annotations': 'chapter',
  'fact-check': 'chapter',
  podcast: 'chapter',
  'cross-book-synthesis': 'books',
  'reading-path': 'books',
}

function scopeKey(kind: LabScopeKind, bookIds: string[], chapterId: string): string {
  // `chapterId` 为空（`LabReport` / `LabChat` 用 `request.chapterId ?? ''` 传进来）时仍然是
  // `chapter:`，会与「任何同样没选章节」的历史产物串键。要换成显式哨兵（如 `chapter:none`）
  // 必须同时改 `src/components/LabReport.tsx` 的 `attribution()`：它按 `chapter:` 前缀字面
  // 截取 id 并交给 `onSave`，单独加哨兵会把 `none` 写成真实章节 id。见处理记录 #101。
  if (kind === 'chapter') {
    if (chapterId) return `chapter:${chapterId}`
    return 'chapter:'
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

export function labReportScope(
  tool: LabToolId,
  bookIds: string[],
  _bookId: string,
  chapterId: string,
  _question: string,
): string {
  return scopeKey(REPORT_SCOPE[tool], bookIds, chapterId)
}

export function labChatScope(tool: LabToolId, bookIds: string[], chapterId: string): string {
  return scopeKey(CHAT_SCOPE[tool], bookIds, chapterId)
}
