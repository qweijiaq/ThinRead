export interface LayoutBox {
  x: number
  y: number
  width: number
  height: number
}

interface LayoutPoint {
  x: number
  y: number
}

/**
 * 共线判定的容差，单位是**像素**。
 * `orientation` 是叉积（量纲 px²），力导向布局吐出来的坐标几乎不可能让它恰好等于 0，
 * 所以原来那四个 `o === 0` 分支、以及 `onSegment` 里的 0.001 容差，实际都是死代码：
 * 真正需要识别的「共线重叠 / T 型贴合」交叉被漏掉，评分偏低就会选到更差的布局。
 */
const COLLINEAR_EPS = 0.5

function orientation(a: LayoutPoint, b: LayoutPoint, c: LayoutPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

function distance(from: LayoutPoint, to: LayoutPoint): number {
  return Math.hypot(to.x - from.x, to.y - from.y)
}

/** 点 c 到直线 ab 的垂直距离；a、b 重合时退化成点距。 */
function distanceToLine(a: LayoutPoint, b: LayoutPoint, c: LayoutPoint): number {
  const base = distance(a, b)
  if (base === 0) return distance(a, c)
  return Math.abs(orientation(a, b, c)) / base
}

function isFinitePoint(point: LayoutPoint | undefined): point is LayoutPoint {
  return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y)
}

function onSegment(a: LayoutPoint, b: LayoutPoint, c: LayoutPoint): boolean {
  return (
    Math.min(a.x, b.x) - COLLINEAR_EPS <= c.x &&
    c.x <= Math.max(a.x, b.x) + COLLINEAR_EPS &&
    Math.min(a.y, b.y) - COLLINEAR_EPS <= c.y &&
    c.y <= Math.max(a.y, b.y) + COLLINEAR_EPS
  )
}

/** 点 c 相对直线 ab 的位置：1 一侧，-1 另一侧，0 共线（按像素容差）。 */
function side(a: LayoutPoint, b: LayoutPoint, c: LayoutPoint): -1 | 0 | 1 {
  if (distanceToLine(a, b, c) <= COLLINEAR_EPS) return 0
  return orientation(a, b, c) > 0 ? 1 : -1
}

/** 判断两条线段是否真正相交；共享端点的边不算交叉（由调用方过滤）。 */
export function segmentsCross(a: LayoutPoint, b: LayoutPoint, c: LayoutPoint, d: LayoutPoint): boolean {
  const s1 = side(a, b, c)
  const s2 = side(a, b, d)
  const s3 = side(c, d, a)
  const s4 = side(c, d, b)
  if (s1 === 0 && onSegment(a, b, c)) return true
  if (s2 === 0 && onSegment(a, b, d)) return true
  if (s3 === 0 && onSegment(c, d, a)) return true
  if (s4 === 0 && onSegment(c, d, b)) return true
  // 有点落在对方**直线**上却落在线段之外（T 型的延长臂），不算相交。
  // 原实现的 `(o1 > 0) !== (o2 > 0)` 把 0 归到负侧，会把这种情形误判成交叉。
  if (s1 === 0 || s2 === 0 || s3 === 0 || s4 === 0) return false
  return s1 !== s2 && s3 !== s4
}

/** 标签字号与内边距，与 `LabRelationGraph` 的 EDGE_LABEL_STYLE 对齐。 */
const LABEL_FONT_SIZE = 10
const LABEL_PADDING = 14
const LABEL_WIDTH_MAX = 180
/** 全角字符（CJK、假名、谚文、全角标点）的码点区间，按 1em 估宽。 */
const FULL_WIDTH = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/

/**
 * 按字符宽度估算像素宽：CJK 全角 ≈ 1em，拉丁 ≈ 0.55em。
 * 用 `label.length * 11`（UTF-16 码元）会把中文标签低估（实际更宽 → 文本溢出、
 * `countOverlaps` 漏算真实重叠，评分反而偏向拥挤布局），把 emoji 算成两个字符。
 */
function labelPixelWidth(label: string): number {
  let em = 0
  for (const char of label) em += FULL_WIDTH.test(char) ? 1 : 0.55
  return em * LABEL_FONT_SIZE
}

/** 标签允许换行；宽度上限 180，避免一个长头衔把整张图撑开。 */
export function relationLabelWidth(label: string, circleSize: number): number {
  // 先夹上限再与圆径取 max：原实现是 `Math.min(180, Math.max(circleSize, …))`，
  // `circleSize > 180` 时返回的宽度反而小于圆自身，节点盒比圆还窄。
  return Math.ceil(Math.max(circleSize, Math.min(LABEL_WIDTH_MAX, labelPixelWidth(label) + LABEL_PADDING)))
}

export function countCrossings(
  points: Map<string, { x: number; y: number }>,
  edges: Array<{ source: string; target: string }>,
): number {
  let crossings = 0
  for (let index = 0; index < edges.length; index++) {
    const left = edges[index]!
    const a = points.get(left.source)
    const b = points.get(left.target)
    // `?? 600` 只能挡住 null/undefined，拦不住力导向仿真产出的 NaN：坐标一旦是 NaN，
    // 下面所有比较都为 false，交叉数被静默算成 0，这一轮会拿到「虚假最优分」被选成最终布局。
    if (!isFinitePoint(a) || !isFinitePoint(b)) continue
    for (let other = index + 1; other < edges.length; other++) {
      const right = edges[other]!
      if (
        left.source === right.source ||
        left.source === right.target ||
        left.target === right.source ||
        left.target === right.target
      ) {
        continue
      }
      const c = points.get(right.source)
      const d = points.get(right.target)
      if (!isFinitePoint(c) || !isFinitePoint(d)) continue
      if (segmentsCross(a, b, c, d)) crossings++
    }
  }
  return crossings
}

export function countOverlaps(boxes: LayoutBox[]): number {
  let overlaps = 0
  for (let index = 0; index < boxes.length; index++) {
    const left = boxes[index]!
    for (let other = index + 1; other < boxes.length; other++) {
      const right = boxes[other]!
      if (
        left.x < right.x + right.width &&
        left.x + left.width > right.x &&
        left.y < right.y + right.height &&
        left.y + left.height > right.y
      ) {
        overlaps++
      }
    }
  }
  return overlaps
}
