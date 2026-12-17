import { Button, Field } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { t } from '../lib/i18n.js'
import { useEffect, useId, useRef, useState, type JSX } from 'react'
import { messageOf } from '../lib/errors.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { confirmDialog } from './ConfirmDialog.js'

interface RenameDialogProps {
  open: boolean
  title: string
  label: string
  value: string
  secondaryLabel?: string
  secondaryValue?: string
  onSave(value: string, secondary?: string): Promise<void>
  onClose(): void
}

/** 渲染重命名对话框组件。 */
export function RenameDialog({ open, title, label, value, secondaryLabel, secondaryValue, onSave, onClose }: RenameDialogProps): JSX.Element | null {
  const [draft, setDraft] = useState(value)
  const [secondaryDraft, setSecondaryDraft] = useState(secondaryValue ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  // `open` 变 false 后组件返回 null，但 `onSave` 的 Promise 仍在途：落定后不能再写状态、
  // 也不能二次 `onClose()`（父组件此刻可能已经换了新的 renameTarget）（#137）。
  const openRef = useRef(open)
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步。
  useEffect(() => {
    openRef.current = open
  })
  const closingRef = useRef(false)
  // `<label>` 必须和输入框真正关联（#64）：原来两者是兄弟节点且没有 htmlFor/id，
  // 点标签无法聚焦，读屏也读不到字段名，只能靠重复写一遍的 `aria-label` 兜底。
  const fieldId = useId()
  const secondaryFieldId = useId()

  /**
   * 只在 `open` 由 false 变 true 的那一次重置草稿（#63）。
   * 原来的依赖是 `[open, value, secondaryValue]`，props 引用一变就无条件覆盖 `draft`，
   * 等于把用户正在输入的内容静默丢弃（书名被同步/AI 改写回填时必现），`setSaving(false)`
   * 还会打断正在进行的保存。
   */
  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setDraft(value)
    setSecondaryDraft(secondaryValue ?? '')
    setError(null)
    setSaving(false)
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open, value, secondaryValue])

  const dialogRef = useDialogFocus<HTMLFormElement>(open, () => void requestClose(), 'input')
  const overlayClose = useOverlayClose(() => void requestClose())

  if (!open) return null

  /**
   * 关闭统一入口（Esc / 遮罩 / × / 取消四处共用）：有未保存的修改时先确认，
   * 并让 `saving` 期间的关闭操作失效——否则「我点了取消、书名还是被改了」（#138）。
   */
  async function requestClose(): Promise<void> {
    if (saving || closingRef.current) return
    const dirty = draft !== value || (secondaryLabel ? secondaryDraft !== (secondaryValue ?? '') : false)
    if (!dirty) {
      onClose()
      return
    }
    closingRef.current = true
    try {
      const confirmed = await confirmDialog({
        title: t('放弃修改？'),
        message: t('还有没保存的修改，关闭后会丢失。'),
        confirmLabel: t('放弃修改'),
        cancelLabel: t('继续编辑'),
        danger: true,
      })
      if (confirmed) onClose()
    } finally {
      closingRef.current = false
    }
  }

  /** 防止重复提交并保存新的名称。 */
  async function submit(): Promise<void> {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      // 组件自身做归一化：非空校验用的是 `trim()`，提交就该是同一个值；原来「校验按 trim、
      // 提交按原文」全靠调用方 `saveRename` 恰好也做了归一化，换个调用方就把首尾空格写库（#137）。
      const next = draft.replace(/\s+/g, ' ').trim()
      const nextSecondary = secondaryLabel ? secondaryDraft.replace(/\s+/g, ' ').trim() : undefined
      await onSave(next, nextSecondary)
      if (!openRef.current) return
      onClose()
    } catch (err) {
      if (!openRef.current) return
      setError(messageOf(err))
    } finally {
      // 关闭后写状态无意义（下次打开时 effect 会复位）；打开中才更新。
      if (openRef.current) setSaving(false)
    }
  }

  return (
    // 统一走 `useOverlayClose`：只认主按钮、按下与松开都在遮罩自身上的点击（#138）。
    <div className="modal-backdrop" {...overlayClose}>
      <form
        ref={dialogRef}
        className="modal rename-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div className="modal-head">
          <h2>{title}</h2>
          <Button
            type="button"
            className="icon-button"
            onClick={() => void requestClose()}
            disabled={saving}
            aria-label={t('关闭')}
          >
            <CloseIcon />
          </Button>
        </div>
        <div className="form-row">
          <label htmlFor={fieldId}>{label}</label>
          <Field
            ref={inputRef}
            id={fieldId}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                void requestClose()
              }
            }}
            maxLength={200}
          />
        </div>
        {secondaryLabel ? (
          <div className="form-row">
            <label htmlFor={secondaryFieldId}>{secondaryLabel}</label>
            <Field
              id={secondaryFieldId}
              value={secondaryDraft}
              onChange={(event) => setSecondaryDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  void requestClose()
                }
              }}
              maxLength={200}
              aria-label={secondaryLabel}
              placeholder={t('留空表示未知作者')}
            />
          </div>
        ) : null}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <div className="modal-footer">
          <span className="modal-meta">{t('最多 200 个字')}</span>
          <div className="modal-footer-actions">
            <Button type="button" className="ghost-button" onClick={() => void requestClose()} disabled={saving}>
              {t('取消')}
            </Button>
            <Button type="submit" className="primary-button" disabled={saving || !draft.trim()}>
              {saving ? t('保存中…') : t('保存')}
            </Button>
          </div>
        </div>
      </form>
    </div>
  )
}
