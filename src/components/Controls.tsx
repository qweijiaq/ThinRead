import { createPortal } from 'react-dom'
import { useEffect, useRef, useState, type KeyboardEvent, type ComponentPropsWithRef, type JSX } from 'react'
import { Icon } from './icons.js'
import { t } from '../lib/i18n.js'

// Only the semantic editing surface is delegated to Chromium (IME, selection, undo and AT).
export function Field({className = '', ...props}: ComponentPropsWithRef<'input'>): JSX.Element {
  return <input className={`field-control ${className}`} {...props} />
}
/** 渲染文本区域组件。 */
export function TextArea({className = '', ...props}: ComponentPropsWithRef<'textarea'>): JSX.Element {
  return <textarea className={`field-control ${className}`} {...props} />
}
/** 渲染按钮组件。 */
export function Button({type = 'button', title, ...props}: ComponentPropsWithRef<'button'>): JSX.Element {
  return <button type={type} data-control="button" data-tip={title} aria-description={title} {...props} />
}

/** 渲染音频播放器组件。 */
export function AudioPlayer({src}: {src: string}): JSX.Element {
  const ref = useRef<HTMLAudioElement>(null)
  const [playing, play] = useState(false)
  const [time, seek] = useState(0)
  const [duration, length] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [volume, adjust] = useState(1)
  const [error, fail] = useState(false)
  /** 将秒数格式化为 mm:ss 时间文本。 */
  const clock = (s: number) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0')
  return (
    <div className="custom-player">
      <audio ref={ref} src={src} preload="metadata" onPlay={() => play(true)} onPause={() => play(false)}
        onError={() => fail(true)} onTimeUpdate={e => seek(e.currentTarget.currentTime)}
        onDurationChange={e => length(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)} />
      <Button aria-label={playing ? t('暂停') : t('播放')} disabled={error}
        onClick={() => playing ? ref.current?.pause() : void ref.current?.play().catch(() => fail(true))}>
        <Icon name={playing ? 'pause' : 'play'} />
      </Button>
      {error ? <span role="alert">{t('播放失败')}</span> : <>
        <span>{clock(time)} / {clock(duration)}</span>
        <Field type="range" min={0} max={duration} step={.1} value={time} disabled={!duration}
          aria-label={t('播放进度')} onChange={e => { if (ref.current) ref.current.currentTime = Number(e.target.value) }} />
        <Button aria-label={t('播放速度') + ' ' + speed + '×'} onClick={() => {
          const next = speed >= 2 ? .75 : speed + .25
          if (ref.current) ref.current.playbackRate = next
          setSpeed(next)
        }}>{speed}×</Button>
        <Icon name="listen" />
        <Field type="range" min={0} max={1} step={.01} value={volume} aria-label={t('音量')}
          onChange={e => { if (ref.current) ref.current.volume = Number(e.target.value); adjust(Number(e.target.value)) }} />
      </>}
    </div>
  )
}

/** 处理下拉菜单的方向键、回车与 Escape 导航。 */
export function menuKeyDown(e: KeyboardEvent<HTMLElement>): void {
  if (e.nativeEvent.isComposing) return
  const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape']
  if (!keys.includes(e.key)) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'Escape') {
    const trigger = e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[aria-haspopup=menu]')
    trigger?.click()
    trigger?.focus()
    return
  }
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)')]
  const current = items.indexOf(e.target as HTMLButtonElement)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : current + (e.key === 'ArrowDown' ? 1 : -1)
  items[(next + items.length) % items.length]?.focus()
}

/** 渲染提示容器组件。 */
export function TooltipHost(): JSX.Element | null {
  const [tip, show] = useState<{text:string; x:number; y:number; above:boolean} | null>(null)
  useEffect(() => {
    let timer: number | undefined
    /** 隐藏界面。 */
    function hide(): void {
      window.clearTimeout(timer)
      show(null)
    }
    /** 隐藏提示并在鼠标离开可交互区域时结束悬浮状态。 */
    function enter(e: Event): void {
      hide()
      const el = e.target instanceof Element && e.target.closest<HTMLElement>('[data-tip]')
      if (!el || !el.dataset.tip || (el.dataset.tip === el.innerText?.trim() && el.scrollWidth <= el.clientWidth)) return
      timer = window.setTimeout(() => {
        if (!el.isConnected || !el.dataset.tip) return
        const box = el.getBoundingClientRect()
        const above = box.top > innerHeight / 2
        show({text:el.dataset.tip, above, x:Math.max(160, Math.min(innerWidth-160, box.left+box.width/2)), y:above ? box.top-8 : box.bottom+8})
      }, 480)
    }
    const end = ['pointerout','focusout','pointerdown','keydown','scroll']
    for (const key of end) document.addEventListener(key, hide, true)
    document.addEventListener('pointerover', enter, true)
    document.addEventListener('focusin', enter, true)
    return () => {
      window.clearTimeout(timer)
      for (const key of end) document.removeEventListener(key, hide, true)
      document.removeEventListener('pointerover', enter, true)
      document.removeEventListener('focusin', enter, true)
    }
  }, [])
  return tip && createPortal(<div className="studio-tip" role="tooltip"
    style={{left:tip.x,top:tip.y,transform:tip.above?'translate(-50%,-100%)':'translateX(-50%)'}}>{tip.text}</div>, document.body)
}
