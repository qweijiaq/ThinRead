/**
 * ISO 周标签的渲染层入口。
 *
 * 实现已下沉到 `shared/iso-week.ts`：主进程 `electron/db-reading.ts` 的 `isoWeekKey()`
 * 原本是逐行等价的一份副本，而 `weekly_reviews.week` 这个键由两侧共同生成，算法一漂移就会
 * 把同一自然周拆成两条记录（详见 shared 文件顶部的契约说明）。
 *
 * 这里只做 re-export，让既有调用点（`App.tsx`、`useNoteActions.ts`）与
 * `tests/week.test.ts` 的导入路径保持不变；调用点迁移到 shared 后本文件可整体删除。
 */
export { isoWeekLabel } from '../../shared/iso-week.js'
