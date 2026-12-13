/**
 * 空状态插画的形状数据。纯数据、不含 JSX，测试才能直接 import 做几何护栏。
 *
 * 约定（由 tests/empty-illustrations.test.ts 锁定）：
 * - 画布 96×96，所有坐标落在 0..96；
 * - 只用绝对路径指令 M/L/C/H/V/Z（数字全是坐标，可直接与画布比对）；
 * - 每个场景至少 3 个形状，且恰好 1 个 accent 点缀。
 * 描边宽度、圆头圆角、颜色都交给 EmptyIllustration.tsx 统一设置，这里不重复。
 * 构图上把形状铺到 12..84 这一圈：留白太少会顶到宿主容器，留白太多则 96px 的插画在
 * 弹窗里显得只有指甲盖大。
 */
export interface Shape {
  tag: 'circle' | 'line' | 'path' | 'rect'
  attrs: Record<string, number | string>
  accent?: boolean
}

export type Scene = 'lab' | 'listen' | 'map' | 'notes' | 'search' | 'shelf' | 'trash'

export const EMPTY_ILLUSTRATIONS: Record<Scene, Shape[]> = {
  // 书架：几本立在搁板上的书，点缀落在最厚那本的书脊标签上。
  shelf: [
    { tag: 'rect', attrs: { x: 23, y: 30, width: 14, height: 50, rx: 2 } },
    { tag: 'rect', attrs: { x: 41, y: 18, width: 14, height: 62, rx: 2 } },
    { tag: 'rect', attrs: { x: 59, y: 38, width: 14, height: 42, rx: 2 } },
    { tag: 'line', attrs: { x1: 12, y1: 80, x2: 84, y2: 80 } },
    { tag: 'line', attrs: { x1: 45, y1: 28, x2: 51, y2: 28 }, accent: true },
  ],

  // 笔记：一张带标题行与正文行的卡片。
  notes: [
    { tag: 'rect', attrs: { x: 18, y: 12, width: 60, height: 72, rx: 6 } },
    { tag: 'line', attrs: { x1: 30, y1: 32, x2: 66, y2: 32 }, accent: true },
    { tag: 'line', attrs: { x1: 30, y1: 48, x2: 66, y2: 48 } },
    { tag: 'line', attrs: { x1: 30, y1: 64, x2: 52, y2: 64 } },
  ],

  // 搜索：放大镜，镜片里一道短横表示「没有命中」。
  search: [
    { tag: 'circle', attrs: { cx: 40, cy: 40, r: 24 } },
    { tag: 'line', attrs: { x1: 57, y1: 57, x2: 82, y2: 82 } },
    { tag: 'line', attrs: { x1: 30, y1: 40, x2: 50, y2: 40 }, accent: true },
  ],

  // 知识地图：三个节点连成一张网，其中一个是「还没长出来」的高亮节点。
  map: [
    { tag: 'circle', attrs: { cx: 24, cy: 28, r: 10 } },
    { tag: 'circle', attrs: { cx: 72, cy: 28, r: 10 }, accent: true },
    { tag: 'circle', attrs: { cx: 48, cy: 74, r: 10 } },
    { tag: 'line', attrs: { x1: 34, y1: 28, x2: 62, y2: 28 } },
    { tag: 'line', attrs: { x1: 28.6, y1: 36.9, x2: 43.4, y2: 65.1 } },
    { tag: 'line', attrs: { x1: 67.4, y1: 36.9, x2: 52.6, y2: 65.1 } },
  ],

  // 工作台：锥形瓶，瓶里的液面是点缀。
  lab: [
    { tag: 'path', attrs: { d: 'M42 14 L42 40 L18 76 L20 84 L76 84 L78 76 L54 40 L54 14' } },
    { tag: 'line', attrs: { x1: 36, y1: 14, x2: 60, y2: 14 } },
    { tag: 'line', attrs: { x1: 28, y1: 68, x2: 68, y2: 68 }, accent: true },
  ],

  // 听书：头戴耳机，两只耳罩之间一道波形。
  listen: [
    { tag: 'path', attrs: { d: 'M16 52 C16 28 30 14 48 14 C66 14 80 28 80 52' } },
    { tag: 'rect', attrs: { x: 10, y: 50, width: 16, height: 28, rx: 5 } },
    { tag: 'rect', attrs: { x: 70, y: 50, width: 16, height: 28, rx: 5 } },
    { tag: 'path', attrs: { d: 'M40 58 L40 70 M48 52 L48 76 M56 58 L56 70' }, accent: true },
  ],

  // 回收站：带提手的桶，盖子是点缀。
  trash: [
    { tag: 'line', attrs: { x1: 14, y1: 26, x2: 82, y2: 26 }, accent: true },
    { tag: 'path', attrs: { d: 'M38 26 L38 14 L58 14 L58 26' } },
    { tag: 'path', attrs: { d: 'M24 26 L30 84 L66 84 L72 26' } },
  ],
}
