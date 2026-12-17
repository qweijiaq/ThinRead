import type { JSX } from 'react'

import { EMPTY_ILLUSTRATIONS, type Scene, type Shape } from './empty-illustrations.js'

/** 渲染形状。 */
function renderShape(shape: Shape, index: number): JSX.Element {
  const Tag = shape.tag
  return <Tag key={index} {...shape.attrs} />
}

export interface EmptyIllustrationProps {
  scene: Scene
  size?: number
}

/** 渲染空插图组件。 */
export function EmptyIllustration({ scene, size = 96 }: EmptyIllustrationProps): JSX.Element {
  return (
    <svg
      className="empty-illustration"
      width={size}
      height={size}
      viewBox="0 0 96 96"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {EMPTY_ILLUSTRATIONS[scene].map(renderShape)}
    </svg>
  )
}
