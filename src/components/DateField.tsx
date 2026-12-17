import { useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { getLocale, t } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { Icon } from './icons.js'
import { Button } from './Controls.js'

/** 将日期格式化为 YYYY-MM-DD 本地日期字符串。 */
function iso(day: Date): string {
  return [day.getFullYear(), day.getMonth()+1, day.getDate()].map(n => String(n).padStart(2,'0')).join('-')
}
/** 渲染日期字段组件。 */
export function DateField({value, onChange, label, className = ''}: {
  value: string; onChange(value: string): void; label: string; className?: string
}): JSX.Element {
  const [open, show] = useState(false)
  const [cursor, move] = useState(new Date())
  const ref = useDialogFocus<HTMLDivElement>(open, () => show(false), '[tabindex="0"]')
  const year = cursor.getFullYear()
  const month = cursor.getMonth()
  const start = new Date(year,month,1).getDay()
  const locale = getLocale() === 'en' ? 'en-US' : 'zh-CN'
  /** 选择目标项。 */
  function choose(day: string): void { onChange(day); show(false) }
  /** 将日期光标平移指定天数并通知父组件。 */
  function shift(days: number): void {
    move(new Date(year, month, cursor.getDate()+days))
    requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus())
  }
  return <>
    <Button className={`date-trigger ${className}`} aria-expanded={open} aria-haspopup="dialog"
      aria-label={label+' '+value} onClick={() => {
        const initial = new Date(value+'T12:00:00')
        move(Number.isFinite(initial.getTime()) ? initial : new Date())
        show(true)
      }}><Icon name="calendar" />{value || label}</Button>
    {open && createPortal(
      <div className="calendar-layer" onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) show(false) }}>
        <div className="calendar-sheet" role="dialog" aria-modal="true" aria-label={label} ref={ref}>
          <header>
            <Button aria-label={t('上个月')} onClick={() => move(new Date(year,month-1,1))}><Icon name="caretRight" /></Button>
            <strong aria-live="polite">{cursor.toLocaleDateString(locale,{year:'numeric',month:'long'})}</strong>
            <Button aria-label={t('下个月')} onClick={() => move(new Date(year,month+1,1))}><Icon name="caretRight" /></Button>
          </header>
          <div className="calendar-days" onKeyDown={e => {
            const delta = {ArrowUp:-7, ArrowDown:7, ArrowLeft:-1, ArrowRight:1}[e.key]
            if (delta) { e.preventDefault(); shift(delta) }
          }}>
            {Array.from({length:7}, (_,i) => <span key={i}>{new Date(2023,0,i+1).toLocaleDateString(locale,{weekday:'short'})}</span>)}
            {Array.from({length:new Date(year,month+1,0).getDate()},(_,i) => {
              const date = iso(new Date(year,month,i+1))
              return <Button key={date} style={i ? undefined : {gridColumnStart:start+1}}
                tabIndex={i+1 === cursor.getDate() ? 0 : -1} aria-pressed={date===value} aria-label={date}
                onClick={() => choose(date)}>{i+1}</Button>
            })}
          </div>
          <footer>
            <Button onClick={() => choose('')}>{t('清除')}</Button>
            <Button onClick={() => choose(iso(new Date()))}>{t('今天')}</Button>
            <Button onClick={() => show(false)}>{t('取消')}</Button>
          </footer>
        </div>
      </div>, document.body)}
  </>
}
