import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * 本对话框内部「有一个 Select 弹层正开着」的判据。
 *
 * 弹层本身是 `createPortal` 到 `document.body` 的（`src/components/Select.tsx`），
 * 从 DOM 结构上认不出归属；但它的触发器留在对话框里，并且带 `aria-haspopup="listbox"`
 * 与 `aria-expanded`。用这个 ARIA 约定而不是全局 `document.querySelector('.ui-select-popover')`：
 * 后者只要文档任何位置有弹层就会吞掉本对话框的 Esc（包括属于别的/背景对话框的弹层），
 * 用户于是按 Esc 关不掉窗口；同时把业务 class 名硬编码在通用 lib 里，改名即静默失效。
 */
const OPEN_LISTBOX_TRIGGER = '[aria-haspopup="listbox"][aria-expanded="true"]'

/** 弹层自身仍作为兜底判据：焦点落在弹层里时，Esc 一定属于这个弹层。 */
const SELECT_POPOVER = '.ui-select-popover'

/**
 * 元素是否真的可见（可聚焦）。
 *
 * `offsetParent !== null` 不是可靠的可见性判据，两头都会错：
 * 1. `position: fixed` 的元素（即使完全可见）`offsetParent` 恒为 `null`，会被误剔除出焦点环；
 * 2. `visibility: hidden` / `opacity: 0` 的元素仍有布局盒，`offsetParent` 非 null，会被当成
 *    可聚焦项，Tab 停在看不见的控件上。
 *
 * `checkVisibility()`（Chromium 105+，本项目跑在 Electron 里）一次覆盖这两种情况；
 * 老环境退回「有布局盒且未被 visibility 隐藏」的等效判断。不校验 `opacityProperty`：
 * 淡入动画（0 → 1）期间会把元素判为不可聚焦，焦点环当场消失。
 */
function isVisibleElement(element: HTMLElement): boolean {
  const withCheck = element as HTMLElement & {
    checkVisibility?: (options?: { visibilityProperty?: boolean }) => boolean
  }
  if (typeof withCheck.checkVisibility === 'function') {
    return withCheck.checkVisibility({ visibilityProperty: true })
  }
  return element.getClientRects().length > 0 && window.getComputedStyle(element).visibility !== 'hidden'
}

function hasOpenSelectPopover(root: HTMLElement): boolean {
  if (root.querySelector(OPEN_LISTBOX_TRIGGER)) return true
  const active = document.activeElement
  if (!active) return false
  return [...document.querySelectorAll<HTMLElement>(SELECT_POPOVER)].some((popover) => popover.contains(active))
}

/** 模态框的焦点圈定、Esc 关闭和关闭后焦点归还。 */
export function useDialogFocus<T extends HTMLElement>(
  open: boolean,
  onClose: () => void,
  initialSelector?: string,
): RefObject<T | null> {
  const rootRef = useRef<T | null>(null)
  const closeRef = useRef(onClose)
  const initialRef = useRef(initialSelector)

  // ref 的同步放在 effect 里而不是渲染函数体：渲染期直接写 ref 属于渲染副作用，并发渲染下
  // 本次 render 可能被丢弃/重放，`closeRef` 会留下未提交版本的值，Esc 就可能调到错误的
  // `onClose`——对话框场景里那往往是「放弃编辑」的分支。
  useEffect(() => {
    closeRef.current = onClose
    initialRef.current = initialSelector
  })

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const timer = window.setTimeout(() => {
      // root 在 30ms 后再读一次：`open` 变 true 的那一帧节点可能还没挂载。
      const root = rootRef.current
      if (!root) return
      const target =
        (initialRef.current ? root.querySelector<HTMLElement>(initialRef.current) : null) ??
        root.querySelector<HTMLElement>('[data-autofocus]') ??
        root.querySelector<HTMLElement>(FOCUSABLE)
      target?.focus()
    }, 30)

    function focusable(root: HTMLElement): HTMLElement[] {
      return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isVisibleElement)
    }

    function onKey(event: KeyboardEvent): void {
      // 节点一律在事件发生时才读 `rootRef.current`：effect 建立时快照的 root 有两个坑——
      // `open` 变 true 时节点尚未挂载（陷阱整段静默失效），以及 open 期间节点被重建
      // （key 变化 / 外层条件包裹切换）后旧节点已脱离文档，`contains()` 恒为 false。
      const root = rootRef.current
      if (!root) return
      const dialogs = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')]
      if (dialogs[dialogs.length - 1] !== root) return
      if (event.key === 'Escape') {
        // Select 的弹层挂在 body 上；Esc 应先关弹层，而不是整个对话框。
        if (hasOpenSelectPopover(root)) return
        event.preventDefault()
        event.stopPropagation()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      // 焦点跑到对话框外（autofocus 静默失败、用户点了遮罩、其它组件抢走焦点）时不能摆烂：
      // 原来的提前 return 让下面的 `!root.contains(activeElement)` 分支成了死代码，
      // Tab 会继续在背景页面上漫游，焦点陷阱等于没开。
      const list = focusable(root)
      if (list.length === 0) {
        event.preventDefault()
        return
      }
      const first = list[0]!
      const last = list[list.length - 1]!
      const active = document.activeElement
      const inside = active !== null && root.contains(active)
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault()
          last.focus()
        }
      } else if (!inside || active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKey, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKey, true)
      // 关闭/卸载时不能无条件把焦点还给 `previous`：本对话框之上常常还叠着别的 modal
      // （ConfirmDialog、Select 弹层等，不少调用方还是 `open=true` 常驻）。判据与 `onKey`
      // 保持同一套约定——`[aria-modal]` 在 DOM 里越靠后越顶层：
      // · 本对话框不是栈顶（上面还有别的 modal）→ 不抢；
      // · 焦点已经落在别的 modal 里 → 不抢。
      // 反过来，本对话框就是栈顶（例如 ConfirmDialog 关掉、下面那个对话框还在）时照旧归还，
      // 否则焦点会掉到 body 上。
      const own = rootRef.current
      const modals = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter(
        (dialog) => dialog.isConnected,
      )
      const ownIndex = own ? modals.indexOf(own) : -1
      const stackedAbove = ownIndex >= 0 && ownIndex < modals.length - 1
      const active = document.activeElement
      const focusElsewhere = modals.some((dialog) => dialog !== own && dialog.contains(active))
      if (!stackedAbove && !focusElsewhere && previous?.isConnected) previous.focus()
    }
  }, [open])

  return rootRef
}
