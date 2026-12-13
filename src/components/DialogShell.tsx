import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { type JSX, type ReactNode } from 'react'

import { t } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'

export type DialogSize = 'sm' | 'md' | 'lg'

export interface DialogShellProps {
  open: boolean
  /** 统一关闭入口：Esc、遮罩、右上角 × 三处共用。需要「进行中不许关」时由调用方在这里做守卫。 */
  onClose(): void
  /** 标题栏 `<h2>` 内容。 */
  title: ReactNode
  /**
   * 标题的可访问名（`aria-label`）。回收站类弹窗的可见标题（「书籍回收站」）与
   * `aria-label`（「最近删除的书籍」）本就不同，故与 `title` 分开传入；缺省时回落到 `title`。
   */
  ariaLabel?: string
  /** 标题下的一行说明；不传则不渲染。 */
  subtitle?: ReactNode
  /** 说明文字的类名：回收站用 `trash-hint`、引用弹窗用 `modal-subtitle`，缺省渲染无类名 `<p>`。 */
  subtitleClassName?: string
  /** 标题行容器类名，绝大多数弹窗为 `modal-head`。 */
  headClassName?: string
  /** 卡片容器类名，承载各弹窗原有宽度（如 `modal trash-modal`），迁移时按现值原样传入即可。 */
  modalClassName?: string
  /**
   * 没有专属宽度类的新弹窗用这个档位，走 070-dialogs.css 的 `--dialog-w-sm/md/lg` token。
   * 传了 `modalClassName` 自带宽度的弹窗（回收站、引用导出等）不需要它。
   */
  size?: DialogSize
  /** 遮罩类名，默认 `modal-backdrop`。 */
  backdropClassName?: string
  /** 遮罩上的 role，个别弹窗（引用导出）用 `presentation`。 */
  backdropRole?: 'presentation'
  /** ARIA role，默认 `dialog`。 */
  role?: 'dialog' | 'alertdialog'
  /** 顶部错误提示区（`inline-error`）内容；传了才渲染。 */
  error?: ReactNode
  /** 加载骨架区内容；传了才渲染，位置在错误条之后、children 之前。 */
  skeleton?: ReactNode
  /** 关闭按钮禁用态（进行中）。 */
  closeDisabled?: boolean
  /** 关闭按钮的可访问名，默认 `t('关闭')`，走 i18n。 */
  closeLabel?: string
  /** 初次聚焦选择器，回收站类传 `button`，带输入框的传 `input`。 */
  initialFocusSelector?: string
  children: ReactNode
}

/**
 * 通用弹窗外壳：`modal-backdrop → modal → modal-head(标题 + 副标题 + ×) → 错误条 → 骨架 → 内容`。
 *
 * 抽取代價此前逐字复制在 BookTrashDialog / ChapterTrashDialog / NoteTrashDialog（以及结构最接近的
 * 引用导出、相关笔记弹窗）里的同一段骨架：三层容器、× 按钮、`inline-error`、加载骨架的排列完全一致，
 * 之前任一处改宽度 / 改焦点逻辑都要手动同步，漏一处即漂移（审查记录里的重复外壳问题）。
 *
 * 统一了此前分散在 15+ 个弹窗里的三件事：
 * - 遮罩关闭走 `useOverlayClose`（只认左键、按下与松开都在遮罩自身才关，右键/中键不误关）；
 * - 焦点陷阱 / Esc / 关闭后归还焦点走 `useDialogFocus`；
 * - × 走内联 `CloseIcon`（不再用裸 `×` 字符）。
 *
 * 宽度不写死在这里：卡片类名由调用方通过 `modalClassName` 传入各自的既有 class（`trash-modal` /
 * `citation-modal` …），迁移保持像素零变化。新写的弹窗若没有专属宽度，可用 `size` 走
 * `--dialog-w-sm/md/lg` token（见 070-dialogs.css）。
 */
export function DialogShell({
  open,
  onClose,
  title,
  ariaLabel,
  subtitle,
  subtitleClassName,
  headClassName = 'modal-head',
  modalClassName = 'modal',
  size,
  backdropClassName = 'modal-backdrop',
  backdropRole,
  role = 'dialog',
  error,
  skeleton,
  closeDisabled = false,
  closeLabel,
  initialFocusSelector = 'button',
  children,
}: DialogShellProps): JSX.Element | null {
  const overlayClose = useOverlayClose(onClose)
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose, initialFocusSelector)

  if (!open) return null

  return (
    <div className={backdropClassName} role={backdropRole} {...overlayClose}>
      <div
        ref={dialogRef}
        className={size ? `${modalClassName} dialog-shell--${size}` : modalClassName}
        role={role}
        aria-modal="true"
        aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className={headClassName}>
          <div>
            <h2>{title}</h2>
            {subtitle ? <p className={subtitleClassName}>{subtitle}</p> : null}
          </div>
          <Button
            type="button"
            className="icon-button dialog-close"
            onClick={onClose}
            disabled={closeDisabled}
            aria-label={closeLabel ?? t('关闭')}
          >
            <CloseIcon />
          </Button>
        </div>

        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {skeleton ? skeleton : null}

        {children}
      </div>
    </div>
  )
}
