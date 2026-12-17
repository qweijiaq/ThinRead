import type { JSX } from 'react'

export type MoreMenuIcon = 'pdf' | 'echo' | 'summary' | 'copy' | 'link' | 'cite' | 'focus' | 'rename' | 'translate' | 'split'

/** 渲染更多菜单图标组件。 */
export function MoreMenuGlyph({ kind }: { kind: MoreMenuIcon }): JSX.Element {
  const paths: Record<MoreMenuIcon, JSX.Element> = {
    pdf: (
      <>
        <path d="M5 2.75h6.5L15 6.25v11H5z" />
        <path d="M11.5 2.75v3.5H15" />
        <path d="M7.5 10h5M7.5 13h5" />
      </>
    ),
    echo: (
      <>
        <path d="M4 8c2-2.5 3 2.5 5 0s3 2.5 5 0 2 2.5 2 2.5" />
        <path d="M4 13c2-2.5 3 2.5 5 0s3 2.5 5 0 2 2.5 2 2.5" />
      </>
    ),
    summary: (
      <>
        <path d="M5 3h10v14H5z" />
        <path d="M8 7h4M8 10h4M8 13h2" />
      </>
    ),
    copy: (
      <>
        <rect x="7" y="7" width="8" height="9" rx="1.5" />
        <path d="M12 7V4.5A1.5 1.5 0 0 0 10.5 3H5.5A1.5 1.5 0 0 0 4 4.5v8A1.5 1.5 0 0 0 5.5 14H7" />
      </>
    ),
    link: (
      <>
        <path d="M8 12l4-4" />
        <path d="M7 14H6a3 3 0 0 1 0-6h2" />
        <path d="M13 6h1a3 3 0 0 1 0 6h-2" />
      </>
    ),
    cite: (
      <>
        <path d="M5 8h4v5H5zM11 8h4v5h-4z" />
        <path d="M7 8V6.5A1.5 1.5 0 0 1 8.5 5M13 8V6.5A1.5 1.5 0 0 1 14.5 5" />
      </>
    ),
    focus: (
      <>
        <circle cx="10" cy="10" r="5.5" />
        <circle cx="10" cy="10" r="1.5" />
        <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2" />
      </>
    ),
    rename: (
      <>
        <path d="M4 16l1-4 8-8 3 3-8 8z" />
        <path d="M11.5 5.5l3 3" />
      </>
    ),
    translate: (
      <>
        <circle cx="10" cy="10" r="7" />
        <path d="M3 10h14" />
        <path d="M10 3c2 2.5 3 4.8 3 7s-1 4.5-3 7c-2-2.5-3-4.8-3-7s1-4.5 3-7z" />
      </>
    ),
    split: (
      <>
        <path d="M4 5h12M4 10h12M4 15h12" />
        <path d="M10 2.5v15" />
      </>
    ),
  }
  return (
    <svg
      viewBox="0 0 20 20"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[kind]}
    </svg>
  )
}

