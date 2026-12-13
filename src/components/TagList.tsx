import type { JSX } from 'react'

interface TagListProps {
  tags: string[]
  /** 单行最多显示几个标签；超出部分折叠成 `+N`。 */
  maxVisible?: number
  /** 宿主原有的定位类（间距、字号等）；单行约束由组件自带的 `tag-list` 负责。 */
  className?: string
  tagClassName?: string
}

/**
 * 单行标签条（准则 #13）：最多显示 `maxVisible` 个标签，其余折成 `+N` 徽章。
 *
 * 标签多时原来会自由换行把卡片撑高，双列卡片的底边就再也对不齐；这里锁成一行，
 * 被折叠的标签全量写进 `title`，鼠标悬停仍能看全。根节点用 `span`：
 * 笔记库的卡片根是 `<button>`，`div` 放进按钮是非法嵌套。
 */
export function TagList({ tags, maxVisible = 3, className = '', tagClassName = 'tag' }: TagListProps): JSX.Element | null {
  if (tags.length === 0) return null
  const visible = tags.slice(0, maxVisible)
  const hidden = tags.slice(maxVisible)
  return (
    <span className={className ? `tag-list ${className}` : 'tag-list'}>
      {visible.map((tag) => (
        <span key={tag} className={tagClassName}>
          {tag}
        </span>
      ))}
      {hidden.length > 0 ? (
        <span className={`${tagClassName} tag-more`} data-tip={hidden.join('、')}>
          +{hidden.length}
        </span>
      ) : null}
    </span>
  )
}
