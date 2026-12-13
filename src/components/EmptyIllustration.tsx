import type { CSSProperties, JSX } from 'react'

import { EMPTY_ILLUSTRATIONS, type Scene, type Shape } from './empty-illustrations.js'

const ACCENT_STYLE: CSSProperties = { stroke: 'var(--accent)' }

function renderShape(shape: Shape, index: number): JSX.Element {
  const Tag = shape.tag
  return <Tag key={index} {...shape.attrs} style={shape.accent ? ACCENT_STYLE : undefined} />
}

export interface EmptyIllustrationProps {
  scene: Scene
  size?: number
}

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
