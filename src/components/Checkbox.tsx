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
   * 点击时是否阻止冒泡，默认 `true`。
   * 默认值是为了「整行可点击 + 行内复选框」的组合（如 OrganizeDialog 的章节行）：
   * 不阻断的话行点击和复选框点击会在同一帧里各 toggle 一次，等于没点。
   * 代价是会连带挡住挂在 document/root 上的冒泡阶段监听器（如 Reader 的全文点击），
   * 所以放进这类容器时调用方需要显式传 `false`。
   */
  stopPropagation?: boolean
}

export function Checkbox({
  checked,
  onChange,
  label,
  disabled = false,
  className = '',
  ariaLabel,
  stopPropagation = true,
}: CheckboxProps): JSX.Element {
  const mixed = checked === 'mixed'
  const on = checked === true
  // 两者都没传时按钮完全没有可访问名（读屏只会念「复选框 未选中」）；
  // 两者都传时 aria-label 会盖掉可见文本，读屏听不到屏幕上写的字 —— 都提示出来。
  if (!label && !ariaLabel) {
    console.warn('[checkbox] 缺少 label/ariaLabel，读屏无法识别这个复选框')
  } else if (label && ariaLabel && label !== ariaLabel) {
    console.warn(`[checkbox] aria-label「${ariaLabel}」会覆盖可见文本「${label}」`)
  }
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={mixed ? 'mixed' : on}
      aria-label={ariaLabel}
      className={`ui-checkbox${on ? ' is-on' : ''}${mixed ? ' is-mixed' : ''} ${className}`.trim()}
      disabled={disabled}
      onClick={(event) => {
        if (stopPropagation) event.stopPropagation()
        // 半选态点击按惯例变成「全选」，而不是继续保持半选。
        onChange(!on)
      }}
    >
      <span className="ui-checkbox-box" aria-hidden="true">
        {mixed ? '−' : on ? '✓' : ''}
      </span>
      {label ? <span className="ui-checkbox-label">{label}</span> : null}
    </button>
  )
}
