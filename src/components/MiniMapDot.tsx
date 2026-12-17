import type { JSX } from 'react'
import type { MiniMapNodeProps } from '@xyflow/react'

/** 知识图谱与关系图共用的小地图节点圆点。 */
export function MiniMapDot({ x, y, width, height, color, strokeColor, strokeWidth }: MiniMapNodeProps): JSX.Element {
  return (
    <circle
      cx={x + width / 2}
      cy={y + height / 2}
      r={Math.max(3, Math.min(width, height) / 2)}
      style={{ fill: color, stroke: strokeColor, strokeWidth }}
    />
  )
}
