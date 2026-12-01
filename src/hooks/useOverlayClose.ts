import { useCallback, useRef, type MouseEvent } from 'react'

/**
 * 遮罩（modal-backdrop）点击关闭的统一判定。
 *
 * 原来各弹窗直接写 `onMouseDown={onClose}`：右键（上下文菜单）和中键（粘贴/新标签习惯动作）
 * 都会落在 `mousedown` 上把弹窗误关；带未保存内容的弹窗被误关就是静默丢数据（#114/#136/#138）。
 * 这里把判定收敛成一处，与 `OnboardingDialog` 的思路一致并进一步收紧：
 * - 只响应主按钮（`button === 0`），右键/中键不关；
 * - 用 `click` 而不是 `mousedown` 触发，且 `event.target` 必须就是遮罩本身——
 *   卡片内冒泡上来的点击不算；
 * - 在卡片内按下、拖到遮罩上松开（选词起手在卡片里）也不关：捕获阶段先记住按下点，
 *   `click` 只有「按下与松开都落在遮罩自身」才关闭。
 *
 * 用法：`<div className="modal-backdrop" {...useOverlayClose(onClose)}>`。卡片上的
 * `onMouseDown={(event) => event.stopPropagation()}` 可以保留，不影响本判定（捕获阶段先于它）。
 */
export function useOverlayClose(onClose: () => void): {
  onMouseDownCapture(event: MouseEvent<HTMLDivElement>): void
  onClick(event: MouseEvent<HTMLDivElement>): void
} {
  const downOnOverlayRef = useRef(false)
  return {
    onMouseDownCapture: useCallback((event: MouseEvent<HTMLDivElement>) => {
      downOnOverlayRef.current = event.button === 0 && event.target === event.currentTarget
    }, []),
    onClick: useCallback(
      (event: MouseEvent<HTMLDivElement>) => {
        const startedOnOverlay = downOnOverlayRef.current
        downOnOverlayRef.current = false
        if (!startedOnOverlay) return
        if (event.button !== 0) return
        if (event.target !== event.currentTarget) return
        onClose()
      },
      [onClose],
    ),
  }
}
