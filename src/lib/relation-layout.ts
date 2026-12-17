export interface LayoutBox {
  x: number
  y: number
  width: number
  height: number
}

/** 平面坐标。布局模块里到处在用同一个形状，集中一份，调用方也能直接标注自己的点表。 */
export interface Point {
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

/** 计算三点叉积用于判断布局方向。 */
function orientation(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/** 计算两点间欧氏距离。 */
function distance(from: Point, to: Point): number {
  return Math.hypot(to.x - from.x, to.y - from.y)
}

/**
 * 点 c 到直线 ab 的垂直距离 ≤ `COLLINEAR_EPS` 时算共线，否则给出一侧（1 / -1）。
 *
 * 把「叉积」与「线段长度」分开：`segmentsCross` 里同一对 (a, b) 要对 c、d 各判一次，
 * 原来每次都要重新算一遍 `Math.hypot(a, b)` 和 `orientation`（叉积），等于白算一半。
 * `base` 由调用方复用，`distanceToLine` 那层间接调用也一并去掉（公式完全一致）。
 */
function sideOf(a: Point, b: Point, base: number, c: Point): -1 | 0 | 1 {
  const cross = orientation(a, b, c)
  const perpendicular = base === 0 ? distance(a, c) : Math.abs(cross) / base
  if (perpendicular <= COLLINEAR_EPS) return 0
  return cross > 0 ? 1 : -1
}

/** 判断有限要点。 */
function isFinitePoint(point: Point | undefined): point is Point {
  return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y)
}

/** 响应分段回调。 */
function onSegment(a: Point, b: Point, c: Point): boolean {
  return (
    Math.min(a.x, b.x) - COLLINEAR_EPS <= c.x &&
    c.x <= Math.max(a.x, b.x) + COLLINEAR_EPS &&
    Math.min(a.y, b.y) - COLLINEAR_EPS <= c.y &&
    c.y <= Math.max(a.y, b.y) + COLLINEAR_EPS
  )
}

/** 判断两条线段是否真正相交；共享端点的边不算交叉（由调用方过滤）。 */
export function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  // 两条线段的长度各算一次，四个方向判定复用（原来 4 次 side() 各算一遍 hypot + 叉积）。
  const abBase = distance(a, b)
  const cdBase = distance(c, d)
  const s1 = sideOf(a, b, abBase, c)
  const s2 = sideOf(a, b, abBase, d)
  const s3 = sideOf(c, d, cdBase, a)
  const s4 = sideOf(c, d, cdBase, b)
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

/** 一条边解析后的形态：两端坐标 + 包围盒 + 端点 id（用于「共享端点不算交叉」的过滤）。 */
interface EdgeSpan {
  source: string
  target: string
  a: Point
  b: Point
  /** AABB 按 `COLLINEAR_EPS` 外扩：共线容差内的「贴合」也算交叉，不能提前排除。 */
  minX: number
  maxX: number
  minY: number
  maxY: number
}

/**
 * 交叉数：`LabRelationGraph` 的每轮 attempt 都会调（并在 280 次 tick 之后），边数上百时是 O(E²)。
 *
 * 两处优化，都在「不改判定口径」的前提下：
 * 1) 端点坐标按边**预取一次**（原来内层循环每条边都要重新 `points.get` 两次）；
 * 2) 先做 AABB 相交粗筛再算 orientation——只有包围盒重叠的边才可能相交，绝大多数远隔的边对
 *    直接跳过，避免了 4 次叉积 + 距离计算。
 */
export function countCrossings(
  points: Map<string, Point>,
  edges: ReadonlyArray<{ source: string; target: string }>,
): number {
  const spans: EdgeSpan[] = []
  for (const edge of edges) {
    const a = points.get(edge.source)
    const b = points.get(edge.target)
    // `?? 600` 只能挡住 null/undefined，拦不住力导向仿真产出的 NaN：坐标一旦是 NaN，
    // 下面所有比较都为 false，交叉数被静默算成 0，这一轮会拿到「虚假最优分」被选成最终布局。
    if (!isFinitePoint(a) || !isFinitePoint(b)) continue
    spans.push({
      source: edge.source,
      target: edge.target,
      a,
      b,
      minX: Math.min(a.x, b.x) - COLLINEAR_EPS,
      maxX: Math.max(a.x, b.x) + COLLINEAR_EPS,
      minY: Math.min(a.y, b.y) - COLLINEAR_EPS,
      maxY: Math.max(a.y, b.y) + COLLINEAR_EPS,
    })
  }

  let crossings = 0
  for (let index = 0; index < spans.length; index++) {
    const left = spans[index]!
    for (let other = index + 1; other < spans.length; other++) {
      const right = spans[other]!
      if (
        left.source === right.source ||
        left.source === right.target ||
        left.target === right.source ||
        left.target === right.target
      ) {
        continue
      }
      // AABB 粗筛：任何一个轴分离就不可能相交。
      if (left.maxX < right.minX || right.maxX < left.minX) continue
      if (left.maxY < right.minY || right.maxY < left.minY) continue
      if (segmentsCross(left.a, left.b, right.a, right.b)) crossings++
    }
  }
  return crossings
}

/** 统计重叠。 */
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
