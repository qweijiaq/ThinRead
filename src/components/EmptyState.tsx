import type { HTMLAttributes, JSX, ReactNode } from 'react'

import { EmptyIllustration } from './EmptyIllustration.js'
import type { Scene } from './empty-illustrations.js'

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  scene?: Scene
  title?: ReactNode
  hint?: ReactNode
  size?: number
}

/**
 * 空态的统一骨架：插画 + 标题 + 说明 + 动作。
 * 传入的 className 负责各宿主原有的定位与留白（这些规则是按类名写的，与标签类型无关），
 * 内部排布一律由 `.empty-state` 负责，所以调用方不需要再关心文字与插画怎么对齐。
 */
export function EmptyState({ scene, title, hint, size, className, children, ...rest }: EmptyStateProps): JSX.Element {
  return (
    <div {...rest} className={className ? `empty-state ${className}` : 'empty-state'}>
      {scene ? <EmptyIllustration scene={scene} size={size} /> : null}
      {title ? <p className="empty-state-title">{title}</p> : null}
      {hint ? <p className="empty-state-hint">{hint}</p> : null}
      {children}
    </div>
  )
}
