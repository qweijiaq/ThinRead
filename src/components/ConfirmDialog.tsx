import { Button } from './Controls.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'

import { t, useLocale } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { Checkbox } from './Checkbox.js'

export interface ConfirmRequest {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  checkboxLabel?: string
  checkboxDefault?: boolean
  secondCheckboxLabel?: string
  secondCheckboxDefault?: boolean
}

interface PendingConfirm {
  request: ConfirmRequest
  resolve(value: boolean): void
  optionResolve?: (value: { confirmed: boolean; checked: boolean; secondChecked: boolean }) => void
}

let showConfirm: ((request: ConfirmRequest, resolve: (value: boolean) => void) => void) | null = null
let showOptionConfirm:
  | ((request: ConfirmRequest, resolve: (value: { confirmed: boolean; checked: boolean; secondChecked: boolean }) => void) => void)
  | null = null

/** 确认对话框。 */
export function confirmDialog(request: ConfirmRequest): Promise<boolean> {
  return new Promise((resolve) => {
    if (!showConfirm) {
      console.warn('[confirm] ConfirmHost 尚未挂载')
      resolve(false)
      return
    }
    showConfirm(request, resolve)
  })
}

/** 带一个可勾选选项的确认框，用于「重新解析时忽略参考文献」这类操作。 */
export function confirmOptionDialog(
  request: ConfirmRequest & { checkboxLabel: string },
): Promise<{ confirmed: boolean; checked: boolean; secondChecked: boolean }> {
  return new Promise((resolve) => {
    if (!showOptionConfirm) {
      console.warn('[confirm] ConfirmHost 尚未挂载')
      resolve({ confirmed: false, checked: request.checkboxDefault === true, secondChecked: request.secondCheckboxDefault === true })
      return
    }
    showOptionConfirm(request, resolve)
  })
}

/** 渲染确认容器组件。 */
export function ConfirmHost(): JSX.Element | null {
  useLocale()
  const [pending, setPending] = useState<PendingConfirm | null>(null)
  const [checked, setChecked] = useState(false)
  const [secondChecked, setSecondChecked] = useState(false)
  /**
   * 勾选值同时存在 ref 里：`finish` 不只有 JSX 上的 `onClick` 一条调用路径——Esc 走
   * `useDialogFocus` 的 `closeRef`，遮罩走 `mousedown`，两者都可能拿到早一帧的闭包。
   * 直接读 state 会把用户刚勾上的值当成初始值传回调用方（「忽略参考文献」被静默取消）。
   */
  const checkedRef = useRef(false)
  const secondCheckedRef = useRef(false)
  const confirmRef = useRef<HTMLButtonElement | null>(null)
  const pendingRef = useRef<PendingConfirm | null>(null)
  const dialogRef = useDialogFocus<HTMLDivElement>(Boolean(pending), () => finish(false), 'button.primary-button')

  /** 设置勾选值。 */
  function setCheckedValue(next: boolean): void {
    checkedRef.current = next
    setChecked(next)
  }

  /** 设置第二勾选值。 */
  function setSecondCheckedValue(next: boolean): void {
    secondCheckedRef.current = next
    setSecondChecked(next)
  }

  useEffect(() => {
    // 新的确认请求会顶掉旧的：先用 false 结束上一个 Promise，否则它的 await 永远挂起。
    function open(request: ConfirmRequest, resolve: (value: boolean) => void, optionResolve?: PendingConfirm['optionResolve']): void {
      const previous = pendingRef.current
      if (previous) {
        if (previous.optionResolve) previous.optionResolve({ confirmed: false, checked: false, secondChecked: false })
        else previous.resolve(false)
      }
      const next: PendingConfirm = optionResolve
        ? { request, resolve: () => undefined, optionResolve }
        : { request, resolve }
      // 两个入口都按请求里的默认值初始化。之前只有 `confirmOptionDialog` 会重置，
      // 而 `confirmDialog` 同样能带 checkboxLabel，于是上一个弹窗勾过的状态会泄漏到下一个。
      checkedRef.current = request.checkboxDefault === true
      secondCheckedRef.current = request.secondCheckboxDefault === true
      setChecked(request.checkboxDefault === true)
      setSecondChecked(request.secondCheckboxDefault === true)
      pendingRef.current = next
      setPending(next)
    }
    showConfirm = (request, resolve) => open(request, resolve)
    showOptionConfirm = (request, resolve) => open(request, () => undefined, resolve)
    return () => {
      showConfirm = null
      showOptionConfirm = null
      pendingRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!pending) return
    // Esc 只由 `useDialogFocus` 负责（它在 document 的**捕获阶段**处理 Escape，命中时
    // `preventDefault()` + `stopPropagation()`，并通过 `closeRef` 调到下面的 `finish(false)`）。
    // 这里原来还挂了一个冒泡阶段的 keydown，同一件事有两处实现：平时被捕获阶段的
    // `stopPropagation()` 挡住，只在 `useDialogFocus` 提前 return 的分支（本对话框不是
    // `[aria-modal]` 栈顶、`root` 尚未挂载、对话框里有展开的 Select 弹层）才生效——
    // 而那些分支恰恰是「Esc 应该先关弹层/别的窗口」的场景，此时再关确认框就是误关。
    // 收敛到 `useDialogFocus`：Esc 的语义（谁在最上层就关谁）与焦点陷阱同一处定义，
    // 不再依赖两个监听器的注册顺序。
    const frame = window.requestAnimationFrame(() => confirmRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [pending])

  /** 结束确认框并回传用户选择。 */
  function finish(value: boolean): void {
    const current = pendingRef.current
    pendingRef.current = null
    if (current?.optionResolve) {
      current.optionResolve({ confirmed: value, checked: checkedRef.current, secondChecked: secondCheckedRef.current })
    } else {
      current?.resolve(value)
    }
    setPending(null)
  }

  if (!pending) return null
  const request = pending.request
  // 遮罩关闭只认主键：`mousedown` 对左/中/右键都会派发，在遮罩上右键或中键会把确认框
  // 直接关掉（等于替用户点了「取消」），破坏性操作的勾选值也会一起丢掉。
  return createPortal(
    <div
      className="modal-backdrop confirm-backdrop"
      onMouseDown={(event) => {
        if (event.button === 0) finish(false)
      }}
    >
      <div
        ref={dialogRef}
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="confirm-title">{t(request.title ?? t('确认操作'))}</h2>
        <p id="confirm-message">{request.message}</p>
        {request.checkboxLabel ? (
          <div className="confirm-option">
            <Checkbox checked={checked} onChange={setCheckedValue} label={t(request.checkboxLabel)} />
          </div>
        ) : null}
        {request.secondCheckboxLabel ? (
          <div className="confirm-option">
            <Checkbox
              checked={secondChecked}
              onChange={setSecondCheckedValue}
              label={t(request.secondCheckboxLabel)}
            />
          </div>
        ) : null}
        <div className="confirm-actions">
          <Button type="button" className="ghost-button" onClick={() => finish(false)}>
            {t(request.cancelLabel ?? t('取消'))}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            className={`primary-button${request.danger ? ' is-danger' : ''}`}
            onClick={() => finish(true)}
          >
            {t(request.confirmLabel ?? t('确定'))}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
