/**
 * 书签 / 阅读位置的视图类型。
 *
 * 这些结构**不在这里重新声明**：数据实际来自主进程 IPC（`bookmarks:create`、
 * `getReadingPosition` 等），`shared/types.ts` 里的 `ReadingBookmark` /
 * `ReadingBookmarkDraft` / `ReadingPositionRecord` 才是契约本身。
 * 此前是逐字段复制的副本，主进程改结构（新增字段、改名、改可选性）时渲染端不会有编译错误，
 * 只会在运行时拿到 `undefined`——例如 `bookmark.chapterTitle` 缺失直接渲染成空白。
 *
 * 保留这层别名只是为了让调用方继续按「视图」语义引用，改契约只需要改 shared/types.ts。
 */
export type {
  ReadingBookmark as BookmarkView,
  ReadingBookmarkDraft as BookmarkDraft,
  ReadingPositionRecord as ReadingPositionView,
} from '../../shared/types.js'
