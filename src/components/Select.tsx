import { Button, Field } from './Controls.js'
import { Icon } from './icons.js'
import { t } from '../lib/i18n.js'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

interface SelectProps {
  value: string
  options: SelectOption[]
  onChange(value: string): void
  placeholder?: string
  className?: string
  disabled?: boolean
  ariaLabel?: string
  /** 选项很多时（例如模型列表）在弹层顶部显示搜索框。 */
  searchable?: boolean
  /** 搜索框占位文案。原来写死「搜索模型…」，语言/主题这类通用场景会显示错文案（#144）。 */
  searchPlaceholder?: string
}

interface PopoverPosition {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

/** 渲染选择组件。 */
export function Select({
  value,
  options,
  onChange,
  placeholder = t('请选择'),
  className = '',
  disabled = false,
  ariaLabel,
  searchable = false,
  searchPlaceholder = t('搜索选项…'),
}: SelectProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState<PopoverPosition | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [activeIndex, setActiveIndex] = useState(0)
  /** 选项的稳定 id：aria-activedescendant 必须能指向真实存在的节点。 */
  const listId = useId()
  /** 生成下拉选项的 DOM id。 */
  const optionId = (index: number): string => `${listId}-option-${index}`
  const openedAtRef = useRef(0)
  /** 打开那一刻要聚焦的选项下标；只在弹层刚出现时用一次。 */
  const initialFocusIndexRef = useRef(0)
  const needle = query.trim().toLowerCase()
  const filteredOptions =
    searchable && needle
      ? options.filter(
          (option) =>
            option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
        )
      : options
  const selected = options.find((option) => option.value === value)

  /** 打开菜单。 */
  function openMenu(): void {
    if (disabled) return
    openedAtRef.current = Date.now()
    // 初始高亮必须按**未过滤**的选项表算下标：`filteredOptions` 用的是本次渲染的旧 query，
    // 而 `setQuery('')` 要到下一帧才生效，上一次搜索过（`choose()` 没有重置 query）再打开时
    // 会拿过滤后列表的下标去索引完整列表，高亮/焦点落到错误的选项上（#142）。
    const selectedIndex = options.findIndex((option) => option.value === value)
    const initialIndex = selectedIndex >= 0 ? selectedIndex : 0
    initialFocusIndexRef.current = initialIndex
    setActiveIndex(initialIndex)
    setQuery('')
    setOpen(true)
  }

  /** 选择目标项。 */
  function choose(option: SelectOption): void {
    if (option.disabled) return
    onChange(option.value)
    setOpen(false)
    // 关闭时一并丢掉搜索词：否则下次打开会先按上一次的搜索词渲染一帧过滤列表（#142）。
    setQuery('')
    window.requestAnimationFrame(() => triggerRef.current?.focus())
  }

  /**
   * 统一的关闭语义（#65）：Escape 原本在 document、搜索框、每个选项三处各写一遍
   * `setOpen(false)` + 把焦点还回触发器，漏掉一处就会变成「某个入口关不掉」或「关掉后丢焦点」。
   * `focusTrigger` 只在键盘关闭时为 true：鼠标点到别处关弹层时抢焦点，会把焦点从用户刚点的
   * 控件上拿走。
   */
  const closeMenu = useCallback((focusTrigger = false): void => {
    setOpen(false)
    if (focusTrigger) triggerRef.current?.focus()
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const width = Math.min(Math.max(rect.width, 190), Math.max(190, window.innerWidth - 16))
    const maxHeight = Math.min(360, Math.max(160, window.innerHeight - 24))
    const idealHeight = Math.min(filteredOptions.length * 38 + (searchable ? 46 : 10), maxHeight)
    const below = window.innerHeight - rect.bottom - 8
    const above = rect.top - 8
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    if (below < idealHeight && above > below) {
      setPosition({ left, width, bottom: window.innerHeight - rect.top + 4, maxHeight: Math.min(maxHeight, above) })
    } else {
      setPosition({ left, width, top: rect.bottom + 4, maxHeight: Math.min(maxHeight, below) })
    }
  }, [open, filteredOptions.length, searchable])

  // 只在弹层打开的那一刻初始化焦点。若把 activeIndex 放进依赖，
  // 键盘/鼠标移动选中项都会重跑本 effect，把焦点从列表项抢回搜索框（模型列表键盘不可用）。
  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => {
      if (searchable) searchRef.current?.focus()
      else optionRefs.current[initialFocusIndexRef.current]?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open, searchable])

  useEffect(() => {
    if (!open) return
    // 调用方在弹层打开期间把 `disabled` 置 true（模型列表加载完、权限切换后禁用该 Select）时
    // 必须立刻收起：弹层走 portal 挂在 body 上，触发器上的 `disabled` 拦不住它，选项仍可点、
    // `onChange` 照旧触发（#65）。
    if (disabled) {
      closeMenu()
      return
    }
    /** 处理指针按下事件。 */
    function onPointerDown(event: PointerEvent): void {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') closeMenu(true)
    }
    /** 处理滚动事件。 */
    function onScroll(event: Event): void {
      if (popoverRef.current?.contains(event.target as Node)) return
      // 打开瞬间聚焦选项可能让滚动容器自动滚动；这一段不算用户滚动，否则弹层会刚开就关。
      if (Date.now() - openedAtRef.current < 250) return
      setOpen(false)
    }
    /** 处理窗口尺寸变化事件。 */
    function onResize(): void {
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, disabled, closeMenu])

  /** 移动活动。 */
  function moveActive(delta: number): void {
    if (filteredOptions.length === 0) return
    let next = activeIndex
    for (let step = 0; step < filteredOptions.length; step++) {
      next = (next + delta + filteredOptions.length) % filteredOptions.length
      if (filteredOptions[next]?.disabled) continue
      // 找到第一个可用项才落状态：原来循环走完会把下标留在一个 disabled 项上，而
      // `<button disabled>` 无法聚焦，`focus()` 变成 no-op —— 焦点没动、`is-active` 样式却
      // 跳走了，上下键看起来「卡死」（#143）。
      setActiveIndex(next)
      optionRefs.current[next]?.focus()
      return
    }
  }

  return (
    <div className={`ui-select ${className}`}>
      <Button
        ref={triggerRef}
        type="button"
        className="ui-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            openMenu()
          } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            open ? setOpen(false) : openMenu()
          }
        }}
      >
        <span className={`ui-select-value${selected ? '' : ' is-placeholder'}`}>{selected?.label ?? placeholder}</span>
        <span className="ui-select-chevron" aria-hidden="true">
          <svg viewBox="0 0 16 10" focusable="false">
            <path d="M2 2.5 8 8l6-5.5" />
          </svg>
        </span>
      </Button>

      {open && position
        ? createPortal(
            <div
              ref={popoverRef}
              className="ui-select-popover"
              // 弹层里除了选项还有搜索框和空态提示，直接标 listbox 会违反「listbox 的子元素只能是 option」，
              // 屏幕阅读器会漏读或读错；语义放到下面只包裹选项的那一层。
              role="presentation"
              style={{
                left: position.left,
                width: position.width,
                top: position.top,
                bottom: position.bottom,
                maxHeight: position.maxHeight,
              }}
            >
              {searchable ? (
                <div className="ui-select-search">
                  <Field
                    ref={searchRef}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value)
                      setActiveIndex(0)
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return
                      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        event.preventDefault()
                        // 焦点与 activeIndex 一起移动，否则高亮项和实际焦点会对不上。
                        // ArrowUp 原来完全没处理：从搜索框往上走应当落到最后一项（#144）。
                        // 没有匹配项时不动 activeIndex（ArrowUp 会算出 -1，`aria-activedescendant`
                        // 就会指向一个不存在的 id）。
                        if (filteredOptions.length === 0) return
                        const nextIndex = event.key === 'ArrowUp' ? filteredOptions.length - 1 : 0
                        setActiveIndex(nextIndex)
                        optionRefs.current[nextIndex]?.focus()
                      } else if (event.key === 'Enter') {
                        // 去掉非空断言：局部变量判空后交给 `choose()`，索引越界不会变成运行时类型谎报。
                        const active = filteredOptions[activeIndex]
                        if (!active) return
                        event.preventDefault()
                        choose(active)
                      } else if ((event.key === 'Home' || event.key === 'End') && (event.metaKey || event.ctrlKey)) {
                        // 只接「⌘/Ctrl + Home/End」：裸 Home/End 在输入框里属于光标移动，
                        // 抢过来会破坏正常的文字编辑（#144）。
                        event.preventDefault()
                        if (filteredOptions.length === 0) return
                        const index = event.key === 'Home' ? 0 : filteredOptions.length - 1
                        setActiveIndex(index)
                        optionRefs.current[index]?.focus()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        closeMenu(true)
                      }
                    }}
                    placeholder={searchPlaceholder}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </div>
              ) : null}
              {filteredOptions.length === 0 ? <p className="ui-select-empty">{t('没有匹配的选项')}</p> : null}
              {filteredOptions.length > 0 ? (
                <div
                  className="ui-select-list"
                  role="listbox"
                  aria-label={ariaLabel}
                  // 搜索框获得焦点时高亮项不会跟着获得 DOM 焦点，靠 aria-activedescendant 让辅助技术看到活动项。
                  aria-activedescendant={optionId(activeIndex)}
                >
                  {filteredOptions.map((option, index) => (
                    <Button
                      key={`${option.value}-${index}`}
                      id={optionId(index)}
                      ref={(node) => {
                        optionRefs.current[index] = node
                      }}
                      type="button"
                      role="option"
                      aria-selected={option.value === value}
                      className={`ui-select-option${option.value === value ? ' is-selected' : ''}${index === activeIndex ? ' is-active' : ''}`}
                      disabled={option.disabled}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => choose(option)}
                      onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return
                        if (event.key === 'ArrowDown') {
                          event.preventDefault()
                          moveActive(1)
                        } else if (event.key === 'ArrowUp') {
                          event.preventDefault()
                          moveActive(-1)
                        } else if (event.key === 'Home') {
                          event.preventDefault()
                          setActiveIndex(0)
                          optionRefs.current[0]?.focus()
                        } else if (event.key === 'End') {
                          event.preventDefault()
                          setActiveIndex(filteredOptions.length - 1)
                          optionRefs.current[filteredOptions.length - 1]?.focus()
                        } else if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          choose(option)
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          closeMenu(true)
                        }
                      }}
                    >
                      <span>{option.label}</span>
                      {option.value === value ? <span className="ui-select-check"><Icon name="check" size={14} /></span> : null}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
