import type { JSX } from 'react'

// Two fans of page edges share a horizon. Keep each fan in one path even on long shelves.
const lines = (count: number, draw: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => draw(i)).join(' ')

const far = lines(34, i =>
  `M0 ${163+i*2} C195 ${204-i*2} 220 ${14+i*5} 400 ${91+i*3} S560 ${75+i*5} 720 ${32+i*3}`)
const near = lines(42, i =>
  `M40 ${190+i} C280 ${145+i*3} 305 ${190-i*2} 500 ${102+i*3} S630 ${12+i*5} 720 ${55+i*4}`)

/** 渲染页面横版组件。 */
export function PageLandscape(): JSX.Element {
  return (
    <svg className="page-landscape" viewBox="0 0 700 190" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
      <circle cx="448" cy="61" r="32" fill="var(--sun)" />
      <g fill="none" stroke="currentColor">
        <path d={far} opacity=".42" strokeWidth=".85" />
        <path d={near} strokeWidth="1.15" />
      </g>
    </svg>
  )
}
