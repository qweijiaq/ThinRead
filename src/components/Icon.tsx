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

/** 渲染闪光图标组件。 */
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

/** 渲染箭头图标组件。 */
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

/**
 * 关闭 / 移除图标，取代散落在约 35 个 `.icon-button` 里的裸 `×` 字符（#a11y）。
 *
 * 为什么不用 `×` 文本：
 * 1. `×`（U+00D7 乘号）在不同字体下基线、粗细、尺寸都不一样，且和正文里的「1200 × 630」
 *    这类乘号无法从源码区分；改成内联 SVG 后按钮外观只受 `--text-*` / `color` 控制，跨平台稳定。
 * 2. 读屏会把可聚焦按钮里的 `×` 念成 "multiplication sign"，语义为「关闭」时并不合适——
 *    所以 SVG 一律 `aria-hidden`，可访问名交由按钮自身的 `aria-label`（走 i18n）提供。
 *
 * 尺寸默认 15px，落在旧 `×` 字形在 `.icon-button`（`font-size: 16px`、`inline-grid` 居中）里的
 * 视觉重量附近；`.icon-button` 已是网格居中，SVG 无需额外对齐。
 */
export function CloseIcon({ size = 15 }: IconProps): JSX.Element {
  return (
    <svg
      className="od-icon-inline od-icon-close"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4 4l8 8M12 4l-8 8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}
