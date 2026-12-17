import { Button } from './Controls.js'
import { Icon } from './icons.js'
import type { JSX, ReactNode } from 'react'

interface CheckboxProps {
  /** `'mixed'` 对应 `aria-checked="mixed"`，用于「全选」这类部分选中的半选态。 */
  checked: boolean | 'mixed'
  onChange(checked: boolean): void
  label?: ReactNode
  disabled?: boolean
  className?: string
  ariaLabel?: string
  /**
   * 纯展示模式：渲染成不可交互的视觉方框（`aria-hidden` 的 `<span>`），把可访问性与键盘
   * 操作交给外层承载 `role="checkbox"` 的行容器。用于「整行 = 一个复选控件」的场景
   * （OrganizeDialog 的章节行）——此时行本身是那个唯一的控件，方框只画勾的状态。
   * 避免在 `role="button"`/`role="checkbox"` 元素里再嵌一个可聚焦按钮（无效嵌套 + 重复 tab 位）。
   */
  decorative?: boolean
  /**
   * 点击时是否阻止冒泡，默认 `true`。
   * 默认值是为了「整行可点击 + 行内复选框」的组合（如 OrganizeDialog 的章节行）：
   * 不阻断的话行点击和复选框点击会在同一帧里各 toggle 一次，等于没点。
   * 代价是会连带挡住挂在 document/root 上的冒泡阶段监听器（如 Reader 的全文点击），
   * 所以放进这类容器时调用方需要显式传 `false`。
   */
  stopPropagation?: boolean
}

/** 渲染复选框组件。 */
export function Checkbox({
  checked,
  onChange,
  label,
  disabled = false,
  className = '',
  ariaLabel,
  decorative = false,
  stopPropagation = true,
}: CheckboxProps): JSX.Element {
  const mixed = checked === 'mixed'
  const on = checked === true
  // 两者都没传时按钮完全没有可访问名（读屏只会念「复选框 未选中」）；
  // 两者都传时 aria-label 会盖掉可见文本，读屏听不到屏幕上写的字 —— 都提示出来。
  // 装饰模式的可访问名由外层承载 `role="checkbox"` 的行容器负责，这里不重复校验。
  if (!decorative && !label && !ariaLabel) {
    console.warn('[checkbox] 缺少 label/ariaLabel，读屏无法识别这个复选框')
  } else if (!decorative && label && ariaLabel && label !== ariaLabel) {
    console.warn(`[checkbox] aria-label「${ariaLabel}」会覆盖可见文本「${label}」`)
  }
  const boxClass = `ui-checkbox${on ? ' is-on' : ''}${mixed ? ' is-mixed' : ''} ${className}`.trim()
  const box = (
    <span className="ui-checkbox-box" aria-hidden="true">
      {mixed || on ? <Icon name={mixed ? 'minus' : 'check'} size={14} /> : null}
    </span>
  )
  // 纯展示方框：类名、勾号、is-on/is-mixed 态与交互版逐字一致，故像素不变；只是换成
  // 非聚焦、aria-hidden 的 span，交互与语义交给外层行容器。
  if (decorative) {
    return (
      <span className={boxClass} aria-hidden="true">
        {box}
        {label ? <span className="ui-checkbox-label">{label}</span> : null}
      </span>
    )
  }
  return (
    <Button
      type="button"
      role="checkbox"
      aria-checked={mixed ? 'mixed' : on}
      aria-label={ariaLabel}
      className={boxClass}
      disabled={disabled}
      onClick={(event) => {
        if (stopPropagation) event.stopPropagation()
        // 半选态点击按惯例变成「全选」，而不是继续保持半选。
        onChange(!on)
      }}
    >
      {box}
      {label ? <span className="ui-checkbox-label">{label}</span> : null}
    </Button>
  )
}
