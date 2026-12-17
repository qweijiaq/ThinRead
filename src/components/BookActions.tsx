import { Button } from './Controls.js'
import { useState, type JSX, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { t } from '../lib/i18n.js'
import { Icon } from './icons.js'

/** 渲染书籍操作组件。 */
export function BookActions({title, children, favorite, onFavorite}: {
  title: string; children: ReactNode; favorite: boolean; onFavorite(): void
}): JSX.Element {
  const [anchor, set] = useState<{x: number; y: number} | null>(null)
  const panel = useDialogFocus<HTMLDivElement>(!!anchor, () => set(null), '.book-action-buttons button')
  return <>
    <Button type="button" className="book-options" aria-haspopup="dialog" aria-expanded={!!anchor}
      aria-label={title+' · '+t('更多')} onClick={e => {
        const rect = e.currentTarget.getBoundingClientRect()
        set({x:rect.right, y: rect.bottom})
      }}><Icon name="more" size={18} /></Button>
    {anchor && createPortal(
      <div className="book-layer" onClick={e => {
        e.stopPropagation()
        if (e.target === e.currentTarget || (e.target as Element).closest('.book-action-buttons button')) set(null)
      }} onContextMenu={e => { e.preventDefault(); e.stopPropagation(); set(null) }}>
        <div ref={panel} role="dialog" aria-modal="true" aria-label={title}
          className="book-pop" style={{left:Math.max(12, Math.min(innerWidth-300,anchor.x-272)),top:Math.max(12, Math.min(innerHeight-380,anchor.y+5))}}
          onKeyDown={e => {
            if (!['ArrowDown','ArrowUp'].includes(e.key) || (e.target as Element).closest('.ui-select, .ui-select-popover')) return
            e.preventDefault()
            const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
            buttons[(buttons.indexOf(e.target as HTMLButtonElement)+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus()
          }}>
          <strong>{title}</strong>
          <Button type="button" className="favorite" aria-pressed={favorite} onClick={() => { set(null); onFavorite() }}>
            <Icon name="heart" />{favorite ? t('取消收藏') : t('收藏')}
          </Button>
          {children}
        </div>
      </div>, document.body)}
  </>
}
