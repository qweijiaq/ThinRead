import { useEffect, useRef, useState, type JSX } from 'react'

import { t, useLocale } from '../lib/i18n.js'
import { renderShareCard, type ShareCardInput } from '../lib/share-card.js'

interface ShareCardPreviewProps {
  input: ShareCardInput
  width?: number
  className?: string
}

/**
 * 只依赖 renderShareCard 的纯展示组件：不经过 ShareDialog，也不需要 window.api。
 * 用于在 Storybook 里并列检查六种模板和 paper/ink/sage 三套配色。
 */
export function ShareCardPreview({ input, width = 320, className = '' }: ShareCardPreviewProps): JSX.Element {
  // `t()` 自己不订阅语言变化（#252）：不调 `useLocale()` 的话，无障碍名称会停在挂载时那种语言，
  // 而卡片像素本身已经按新语言重画（`renderShareCard` 内部走 `t()`）。
  useLocale()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState<string | null>(null)
  /**
   * 依赖收成「内容签名」而不是 `input` 对象引用（#202）。
   *
   * 调用方（story args / 父组件）几乎每次都传新的对象字面量，依赖对象引用会让下面的 effect
   * 随每次 render 重跑，而它一次要画两遍 1080×1440 的全量 canvas（首画 + 字体就绪后的补画），
   * 纯属重复栅格化。签名相同 = 画出来的像素相同，effect 不必重跑；effect 内部仍用最新的
   * `input`（签名变化时它一定是这次 render 的值）。
   */
  const signature = JSON.stringify(input)

  useEffect(() => {
    let cancelled = false
    function draw(): void {
      if (cancelled) return
      const canvas = canvasRef.current
      if (!canvas) return
      try {
        renderShareCard(canvas, input)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }
    draw()
    // 字体加载完再画一次（首画可能用的是回退字体）。`document.fonts` 在 jsdom / SSR 预渲染下是
    // undefined，原来直接在 try 之外取 `.ready`，会抛 `TypeError: Cannot read properties of undefined`，
    // 整个 story 崩掉且走不到 setError；`.then(draw)` 的 rejection 也没有人接。两处都补上。
    if (typeof document !== 'undefined' && document.fonts) {
      void document.fonts.ready.then(draw, () => undefined)
    }
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  return (
    <figure className={`share-card-preview ${className}`.trim()} style={{ margin: 0, width }}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`${t('分享卡预览：')}${input.title || input.quote}`}
        style={{
          display: 'block',
          width: '100%',
          height: 'auto',
          borderRadius: 18,
          boxShadow: '0 14px 34px rgba(35, 29, 20, 0.16)',
          background: 'var(--paper-3)',
        }}
      />
      {error ? (
        <figcaption style={{ marginTop: 8, color: 'var(--danger)', fontSize: 13 }} role="alert">
          {error}
        </figcaption>
      ) : null}
    </figure>
  )
}
