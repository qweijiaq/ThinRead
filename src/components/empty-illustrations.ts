/**
 * 空状态插画的形状数据。纯数据、不含 JSX，测试才能直接 import 做几何护栏。
 *
 * 约定（由 tests/empty-illustrations.test.ts 锁定）：
 * - 画布 96×96，所有坐标落在 0..96；
 * - 只用绝对路径指令 M/L/C/H/V/Z（数字全是坐标，可直接与画布比对）；
 * - 每个场景至少 3 个形状；
 * - 只保留书架 / 笔记 / 搜索三个高频入口，其余空态回到文字表达，不再铺装饰插画。
 * 描边宽度、圆头圆角、颜色都交给 EmptyIllustration.tsx 统一设置（单色 currentColor）。
 */
export interface Shape {
  tag: 'circle' | 'line' | 'path' | 'rect'
  attrs: Record<string, number | string>
}

export type Scene = 'notes' | 'search' | 'shelf'

export const EMPTY_ILLUSTRATIONS: Record<Scene, Shape[]> = {
  // 书架：几本立在搁板上的书。
  shelf: [
    { tag: 'rect', attrs: { x: 23, y: 30, width: 14, height: 50, rx: 2 } },
    { tag: 'rect', attrs: { x: 41, y: 18, width: 14, height: 62, rx: 2 } },
    { tag: 'rect', attrs: { x: 59, y: 38, width: 14, height: 42, rx: 2 } },
    { tag: 'line', attrs: { x1: 12, y1: 80, x2: 84, y2: 80 } },
    { tag: 'line', attrs: { x1: 45, y1: 28, x2: 51, y2: 28 } },
  ],

  // 笔记：一张带标题行与正文行的卡片。
  notes: [
    { tag: 'rect', attrs: { x: 18, y: 12, width: 60, height: 72, rx: 6 } },
    { tag: 'line', attrs: { x1: 30, y1: 32, x2: 66, y2: 32 } },
    { tag: 'line', attrs: { x1: 30, y1: 48, x2: 66, y2: 48 } },
    { tag: 'line', attrs: { x1: 30, y1: 64, x2: 52, y2: 64 } },
  ],

  // 搜索：放大镜，镜片里一道短横表示「没有命中」。
  search: [
    { tag: 'circle', attrs: { cx: 40, cy: 40, r: 24 } },
    { tag: 'line', attrs: { x1: 57, y1: 57, x2: 82, y2: 82 } },
    { tag: 'line', attrs: { x1: 30, y1: 40, x2: 50, y2: 40 } },
  ],
}
