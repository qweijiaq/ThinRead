import type { JSX, ReactNode } from 'react'

interface IconProps {
  size?: number
}

/**
 * 两个内联图标共用的 `<svg>` 外壳（#230）：`className`、`viewBox`、`fill="none"`、
 * `aria-hidden` 逐字相同，各写一份时改一处很容易漏另一处。
 * 图标自身只有 path，颜色统一走 `currentColor`，跟着按钮文字的色走。
 */
function Glyph({ size = 13, children }: IconProps & { children: ReactNode }): JSX.Element {
  return (
    <svg className="od-icon-inline" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {children}
    </svg>
  )
}

export function SparkleIcon({ size = 13 }: IconProps): JSX.Element {
  return (
    <Glyph size={size}>
      <path
        d="M6.6 2.2 7.7 5.3 10.8 6.4 7.7 7.5 6.6 10.6 5.5 7.5 2.4 6.4 5.5 5.3 6.6 2.2Z"
        fill="currentColor"
      />
      <path d="M12 9.2l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6.6-1.7Z" fill="currentColor" opacity=".55" />
    </Glyph>
  )
}

export function ChevronIcon({ direction = 'right', size = 14 }: IconProps & { direction?: 'left' | 'right' }): JSX.Element {
  return (
    <Glyph size={size}>
      <path
        d={direction === 'left' ? 'M9.8 4 6 8l3.8 4' : 'M6.2 4 10 8l-3.8 4'}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Glyph>
  )
}
