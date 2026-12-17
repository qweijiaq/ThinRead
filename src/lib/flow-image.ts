import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { getNodesBounds, getViewportForBounds, type Node } from '@xyflow/react'

import type { SaveFileResult } from '../../shared/types.js'

const MIN_LONG_SIDE = 1200
const MAX_LONG_SIDE = 2400
const GRAPH_PADDING = 140
const PIXEL_RATIO = 2
/** React Flow 的节点范围四周留白（比例，`getViewportForBounds` 的 padding 口径）。 */
const FLOW_PADDING = 0.06
/** 小图放大上限：超过 2 倍只是把几个节点糊满整张画布，没有信息增量。 */
const MAX_FLOW_ZOOM = 2

/** html-to-image 只复制 documentElement 上存在的属性，SVG 的 fill/stroke 必须显式带上。 */
const SVG_STYLE_PROPERTIES = [
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linecap',
  'stroke-linejoin',
  'paint-order',
  'stop-color',
  'stop-opacity',
  'text-anchor',
  'dominant-baseline',
  'shape-rendering',
  'pointer-events',
  'font-family',
  'font-size',
  'font-weight',
  'letter-spacing',
  'color',
  'opacity',
  'visibility',
]

/**
 * html-to-image 在 SVG 上不会可靠地带入 CSS 的 fill/stroke，克隆后会退回黑色。
 * 导出前把 SVG 的计算样式写成内联样式，导出结束再恢复。
 */
function inlineSvgStyles(root: HTMLElement): () => void {
  const elements = root.querySelectorAll<SVGElement>('svg, svg *')
  const previous: Array<{ element: SVGElement; style: string | null }> = []
  /** 恢复状态。 */
  const restore = (): void => {
    for (const item of previous) {
      if (item.style === null) item.element.removeAttribute('style')
      else item.element.setAttribute('style', item.style)
    }
    previous.length = 0
  }
  try {
    for (const element of elements) {
      const computed = getComputedStyle(element)
      // 只写真正取到值的属性。原来无脑拼 24 条 `name:`（大多数为空值），
      // `if (!declarations) continue` 又因为 `map().join(';')` 永远非空而属于恒假分支；
      // 一张大地图有上千个 SVG 子元素，克隆出来的内联样式因此膨胀几十 KB，
      // toPng 复制 DOM 时要逐条解析。
      const declarations: string[] = []
      for (const name of SVG_STYLE_PROPERTIES) {
        const value = computed.getPropertyValue(name).trim()
        if (value) declarations.push(`${name}:${value}`)
      }
      if (declarations.length === 0) continue
      const style = element.getAttribute('style')
      previous.push({ element, style })
      element.setAttribute('style', `${style ? `${style};` : ''}${declarations.join(';')}`)
    }
  } catch (error) {
    // 遍历中途抛错（节点已被卸载导致 getComputedStyle 异常、内存不足等）时，必须先把已写入的
    // 内联样式恢复再向上抛：否则实时画布的 fill/stroke 会被永久钉死在导出那一刻的计算值上，
    // 之后切主题 / 深浅色都不再生效。
    restore()
    throw error
  }
  return restore
}

/** 获取关系图导出所需的样式属性列表。 */
function styleProperties(): string[] {
  if (typeof document === 'undefined') return SVG_STYLE_PROPERTIES
  const base = Array.from(getComputedStyle(document.documentElement))
  return [...new Set([...base, ...SVG_STYLE_PROPERTIES])]
}

/** 读取当前主题的纸面背景色。 */
function paperBackground(): string {
  if (typeof document === 'undefined') return '#fbf8f1'
  return getComputedStyle(document.documentElement).getPropertyValue('--paper-2').trim() || '#fbf8f1'
}

/** 读取当前主题的连线颜色。 */
function lineColor(): string {
  if (typeof document === 'undefined') return '#d2c5af'
  return getComputedStyle(document.documentElement).getPropertyValue('--line').trim() || '#d2c5af'
}

/** React Flow 的 Dots 背景不在 viewport 里；导出时补一层同样的纸色点阵。 */
async function composePaperBackground(
  dataUrl: string,
  options: { zoom: number; offsetX: number; offsetY: number; pixelRatio: number },
): Promise<string> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image()
    element.onload = () => resolve(element)
    element.onerror = () => reject(new Error(t('导出图片解码失败。')))
    element.src = dataUrl
  })
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  // 拿不到 2d 上下文时不能静默返回原图（没有纸色、没有点阵，用户只会拿到一张背景缺失的 PNG）。
  // Chromium 在画布超过尺寸/内存上限时正是让 `getContext('2d')` 返回 null，也就是大图导出
  // 最可能触发的路径——这里必须报错，而不是降级成一张看起来「成功」的坏图。
  const context = canvas.getContext('2d')
  if (!context) throw new Error(t('导出图片失败：画布不可用。'))

  context.fillStyle = paperBackground()
  context.fillRect(0, 0, canvas.width, canvas.height)
  const step = 22 * options.zoom * options.pixelRatio
  const radius = Math.max(1, 0.9 * options.zoom * options.pixelRatio)
  const offsetX = (((options.offsetX * options.pixelRatio) % step) + step) % step
  const offsetY = (((options.offsetY * options.pixelRatio) % step) + step) % step
  drawDotPattern(context, canvas, step, radius, offsetX, offsetY, lineColor())
  context.globalAlpha = 1
  context.drawImage(image, 0, 0)
  return canvas.toDataURL('image/png')
}

/**
 * 把纸色点阵铺满整块画布。
 *
 * 原来是逐点 `beginPath + arc + fill`：画布最长约 4800×9600 设备像素，而
 * `step = 22 * zoom * pixelRatio`（zoom 取下限时不足 10px）意味着最坏情况约 550×1090 ≈ 60 万次
 * 绘制调用，全部同步跑在渲染进程主线程上，导出时会卡住界面数秒。
 *
 * 现在把「一个点」渲染进一块 step×step 的离屏 tile，再用 `createPattern` + 一次 `fillRect` 铺满。
 * pattern tile 只能是整数像素，而 step 常是小数（zoom×pixelRatio），所以 tile 按 `Math.round(step)`
 * 建、再用 `scale(step / size)` 把间距校正回精确的 step——否则每行每列都会累积偏移。
 *
 * 点在 tile 里必须按 3×3 画 9 份（位移 -size / 0 / +size）：一个落在格点上的圆被四周 4 块 tile
 * 各覆盖四分之一，而这 4 块 tile 里该圆的圆心分别是 (c,c)、(c-size,c)、(c,c-size)、(c-size,c-size)。
 * 只画 -size/0 两份会漏掉圆心在 +size 方向的那两块——表现为每个点都被切掉右下侧一角
 * （offset 恰好为 0 时整张图只剩 30% 的墨量）。
 */
function drawDotPattern(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  step: number,
  radius: number,
  offsetX: number,
  offsetY: number,
  color: string,
): void {
  if (!Number.isFinite(step) || step <= 0) return
  const size = Math.max(1, Math.round(step))
  const scale = step / size
  const tile = document.createElement('canvas')
  tile.width = size
  tile.height = size
  const tileContext = tile.getContext('2d')
  if (!tileContext) return
  tileContext.fillStyle = color
  const centerX = offsetX / scale
  const centerY = offsetY / scale
  const tileRadius = radius / scale
  // 见上方注释：-size / 0 / +size 三个方向都要画，缺任何一侧都会有像素丢失。
  for (const dx of [-size, 0, size]) {
    for (const dy of [-size, 0, size]) {
      tileContext.beginPath()
      tileContext.arc(centerX + dx, centerY + dy, tileRadius, 0, Math.PI * 2)
      tileContext.fill()
    }
  }
  const pattern = context.createPattern(tile, 'repeat')
  if (!pattern) return
  context.save()
  context.globalAlpha = 0.7
  context.fillStyle = pattern
  context.scale(scale, scale)
  context.fillRect(0, 0, canvas.width / scale + size, canvas.height / scale + size)
  context.restore()
}

/** 根据图形边界计算导出图片尺寸。 */
function imageSize(bounds: { width: number; height: number }): { width: number; height: number } {
  const longSide = Math.max(bounds.width, bounds.height) + GRAPH_PADDING * 2
  const aspect = Math.max(0.5, Math.min(3, bounds.width / Math.max(1, bounds.height)))
  const target = Math.round(Math.max(MIN_LONG_SIDE, Math.min(MAX_LONG_SIDE, longSide)))
  return aspect >= 1
    ? { width: target, height: Math.round(target / aspect) }
    : { width: Math.round(target * aspect), height: target }
}

/** 把 React Flow 的完整节点范围导出成 PNG，而不是只截当前视口。 */
export async function exportFlowImage(options: {
  root: HTMLElement | null
  nodes: Node[]
  filename: string
}): Promise<SaveFileResult> {
  if (!options.root) throw new Error(t('地图还没有准备好。'))
  if (options.nodes.length === 0) throw new Error(t('地图里还没有可以导出的节点。'))
  const viewport = options.root.querySelector<HTMLElement>('.react-flow__viewport')
  if (!viewport) throw new Error(t('找不到地图画布。'))

  const bounds = getNodesBounds(options.nodes)
  const { width, height } = imageSize(bounds)
  // 以前这里传 minZoom = 0.2：`getViewportForBounds` 会把 zoom 夹到下限，而画布长边已被
  // MAX_LONG_SIDE 截到 2400，节点范围很大时（长边 ≳ 2400 / 0.2 ≈ 12000px）zoom 不够小，
  // 超出画布的部分会被 toPng 静默裁掉——用户拿到的图缺内容却没有任何提示。
  // 下限改 0 后 zoom 精确取「刚好装下」的值：超大图整体偏小（PIXEL_RATIO=2 仍有 2 倍像素、
  // 内容完整），而不是输出一张残图；上界仍保留 2，避免小图被放到失真。
  const transform = getViewportForBounds(bounds, width, height, 0, MAX_FLOW_ZOOM, FLOW_PADDING)
  const { toPng } = await import('html-to-image')
  /** 恢复SVG样式。 */
  let restoreSvgStyles: () => void = () => {}
  let dataUrl: string
  try {
    // 放在 try 内：`inlineSvgStyles` 自己已做「出错先恢复」，这里再兜一层，保证无论哪一步抛错
    // 都会执行 finally 里的恢复（之前它在 try 之外，抛错后内联样式永远摘不掉）。
    restoreSvgStyles = inlineSvgStyles(viewport)
    dataUrl = await toPng(viewport, {
      cacheBust: true,
      includeStyleProperties: styleProperties(),
      width,
      height,
      pixelRatio: PIXEL_RATIO,
      style: {
        width: `${width}px`,
        height: `${height}px`,
        transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.zoom})`,
      },
    })
  } finally {
    restoreSvgStyles()
  }
  const image = await composePaperBackground(dataUrl, {
    zoom: transform.zoom,
    offsetX: transform.x,
    offsetY: transform.y,
    pixelRatio: PIXEL_RATIO,
  })
  return bridge.saveImage(image, options.filename)
}

/** 生成关系图图片文件名。 */
export function graphImageFilename(prefix: string): string {
  const now = new Date()
  /** 将数字补零为两位字符串。 */
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${prefix}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.png`
}
