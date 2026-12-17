import type { CSSProperties, JSX } from 'react'

const page = 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8m-8 4h6'
const list = 'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11'
const message = 'M8 19l-5 2 1-5A9 8 0 1 1 8 19Z'
const ring = 'M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 1 0 0-19Z'
const help = ring + 'M9 9a3 3 0 1 1 4 3l-1 1v1m0 3v.1'
const pen = 'M4 16L16 4q1-1 2 0l2 2q1 1 0 2L8 20l-5 1zM14 6l4 4'
const eye = 'M2 12Q12 -3 22 12Q12 27 2 12ZM12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6'
export const ICONS = {
  home: 'M3 10L12 3 21 10V21H14V14H10V21H3Z',
  rail: 'M3 4H21V20H3ZM9 4V20M15 9l-3 3 3 3',
  shelf: 'M4 4v16m5-15v15m4-16 6 16M2 21h20',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  list, plus: 'M4 12h16M12 4v16', stats: 'M4 19V9M11 19V4M18 19v-7',
  merge: 'M3 3h7v7H3zM14 14h7v7h-7zM14 6h4v4M6 14v4h4',
  trash: 'M3 6h18m-15 0 1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  content: page, compose: pen+'M12 21h9', notes: 'M4 3h16v13l-5 5H4ZM15 21v-5h5M8 8h8m-8 4h5',
  map: 'M9 3h6v5H9ZM2 16h6v5H2ZM16 16h6v5h-6ZM12 8v4m-7 4v-4h14v4',
  lab: 'M10 3Q10 12 2 13Q10 14 10 22Q11 14 19 13Q11 12 10 3ZM19 2v6m-3-3h6',
  more: 'M5 12h.5m6.25 0h.5m6.25 0h.5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
  import: 'M12 16V3M6 9l6-6 6 6M3 15v6h18v-6',
  settings: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4h4v4H7zM13 10h4v4h-4zM7 16h4v4H7z',
  help, highlight: 'M4 15L16 3l5 5L9 20ZM3 21h5M8 11l5 5',
  underline: 'M6 3v8a6 6 0 0 0 12 0V3M4 21h16',
  ask: message, marginNote: message+'M8 9h8M8 13h5', share: 'M9 15L20 4m-8 0h8v8M9 6H4v14h14v-5',
  strikethrough: 'M17 6Q14 2 9 4Q4 6 10 10M3 12h18M14 14Q20 18 15 20Q10 22 6 18',
  clear: 'M3 14L14 3l7 7-11 11ZM8 9l7 7m-5 5h11',
  listen: 'M3 9h4l5-5v16l-5-5H3ZM16 8q4 4 0 8M19 5q6 7 0 14',
  copy: 'M8 8h13v13H8zM4 16H3V3h13v1', rename: pen,
  caretDown: 'M5 9l7 7 7-7', caretRight: 'M9 5l7 7-7 7', bookmark: 'M5 3h14v18l-7-5-7 5Z',
  formatEpub: 'M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4Q16 3 12 6v15',
  formatPdf: page, formatPdfOcr: page, formatMobi: 'M5 3h14v18H5zM9 3v18M12 3v7l2-2 2 2V3',
  formatUrl: ring+'M3 12h18M12 3Q2 12 12 21Q22 12 12 3Z', formatText: page,
  kindCondensed: pen, kindSummary: list, kindClaim: 'M3 6h7v7l-5 5 2-5H3ZM14 6h7v7l-5 5 2-5h-4Z',
  kindPoint: 'M9 17c0-4-4-4-4-8a7 7 0 1 1 14 0c0 4-4 4-4 8ZM10 21h4',
  kindQuestion: help, kindHighlight: pen, kindThought: message,
  statusRunning: 'M21 12a9 9 0 1 1-9-9', statusDone: ring+'M7 12l3 3 7-7',
  statusWarn: 'M12 3L2 21H22ZM12 10v4m0 3v.1', statusError: ring+'M8 8l8 8m0-8-8 8',
  statusCancelled: ring+'M6 6l12 12', statusInfo: ring+'M12 7v.2m0 4v6',
  edit: pen, eye, eyeOff: eye+'M3 3l18 18', check: 'M4 12l5 5L20 6', minus: 'M5 12h14',
  play: 'M6 4l14 8-14 8Z', pause: 'M8 5v14m8-14v14', calendar: 'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4',
  heart: 'M12 21L4 13C-2 5 7 0 12 7C17 0 26 5 20 13Z',
}
export type IconName = keyof typeof ICONS
export type IconSize = 14 | 16 | 18 | 20
export interface IconProps { name: IconName; size?: IconSize; className?: string; label?: string }
/** 渲染图标组件。 */
export function Icon({name, size = 16, className = '', label}: IconProps): JSX.Element {
  return (
    <svg className={`od-icon ${className}`} viewBox="0 0 24 24" width={size} height={size}
      style={{ '--od-icon-size': `${size}px` } as CSSProperties}
      fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 3 : 1.65}
      strokeLinecap="round" strokeLinejoin="round" role={label ? 'img' : undefined}
      aria-hidden={label ? undefined : true} aria-label={label}>
      <path d={ICONS[name]} />
    </svg>
  )
}
