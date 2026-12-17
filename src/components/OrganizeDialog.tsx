import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { useEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'

import { t, useLocale } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { formatCharCount } from '../lib/format-count.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { Checkbox } from './Checkbox.js'
import { confirmDialog } from './ConfirmDialog.js'
import type {
  ChapterFlag,
  ChapterKind,
  ChapterMeta,
  ChapterSuggestion,
  ClassifyResult,
} from '../../shared/types.js'

/**
 * 只存中文原文：本组件是 lazy 加载的，模块级 `t()` 会在**第一次打开对话框**那一刻
 * 把译文固化，之后 `useLocale()` 触发的重渲染也不会重算常量（en 加载后切回 zh 仍显示英文）。
 * 翻译统一发生在渲染处。注释同理适用于本文件其它常量。
 */
const KIND_LABEL: Record<ChapterKind, string> = {
  content: '正文',
  front: '前言/序',
  nav: '目录',
  cover: '封面',
  copyright: '版权页',
  ad: '广告',
  index: '索引',
  unknown: '无法识别',
}

/**
 * `chapter.kind` 来自 SQLite / 主进程，可能落在联合类型之外：查表拿 undefined 会把标签渲染成空。
 * 用 `hasOwnProperty` 而不是裸下标，避免 `constructor` / `toString` 这类键沿原型链取到函数（#120）。
 */
function kindLabel(kind: string | null | undefined): string {
  const label =
    kind && Object.prototype.hasOwnProperty.call(KIND_LABEL, kind)
      ? KIND_LABEL[kind as ChapterKind]
      : KIND_LABEL.unknown
  return t(label)
}

interface OrganizeDialogProps {
  open: boolean
  chapters: ChapterMeta[]
  suggestions: ChapterSuggestion[]
  mode: ClassifyResult['mode'] | null
  error: string | null
  busy: boolean
  onClose(): void
  onClassify(): void
  onApply(flags: ChapterFlag[]): Promise<void>
  onDelete(chapterIds: string[]): Promise<void>
  onOpenTrash(): void
}

/** 渲染整理对话框组件。 */
export function OrganizeDialog({
  open,
  chapters,
  suggestions,
  mode,
  error,
  busy,
  onClose,
  onClassify,
  onApply,
  onDelete,
  onOpenTrash,
}: OrganizeDialogProps): JSX.Element | null {
  useLocale()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [applying, setApplying] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  // 用户手动动过的章节（勾上或取消），自动并入建议时不再覆盖它们（#116）。
  const touchedRef = useRef(new Set<string>())
  // 上一次由建议自动加进去的章节，建议撤销时跟着撤回。
  const autoRef = useRef(new Set<string>())
  const wasOpenRef = useRef(false)
  const aliveRef = useRef(true)

  const suggestionById = useMemo(() => {
    const map = new Map<string, ChapterSuggestion>()
    for (const suggestion of suggestions) map.set(suggestion.chapterId, suggestion)
    return map
  }, [suggestions])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  // 「打开」那一刻用建议集合初始化；之后每次识别结果更新（点「识别无关章节」）只做合并：
  // 自动加上新判为隐藏的章节、撤回已不隐藏的自动项，用户手动勾过的一律不动。
  // 原来的写法依赖 `[open, suggestions]` 且直接 `setSelected(新集合)`，每点一次识别都会静默
  // 丢弃用户已经勾好的章节（#116）。
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    const hiddenIds = suggestions.filter((item) => item.hidden).map((item) => item.chapterId)
    if (!wasOpenRef.current) {
      wasOpenRef.current = true
      touchedRef.current = new Set()
      autoRef.current = new Set(hiddenIds)
      setSelected(new Set(hiddenIds))
      setApplying(false)
      setActionError(null)
      return
    }
    const previousAuto = autoRef.current
    autoRef.current = new Set(hiddenIds)
    setSelected((current) => {
      const next = new Set(current)
      for (const chapterId of previousAuto) {
        if (!hiddenIds.includes(chapterId) && !touchedRef.current.has(chapterId)) next.delete(chapterId)
      }
      for (const chapterId of hiddenIds) {
        if (!touchedRef.current.has(chapterId)) next.add(chapterId)
      }
      return next
    })
  }, [open, suggestions])

  const dialogRef = useDialogFocus<HTMLDivElement>(open, requestClose, 'button')

  if (!open) return null

  /** 关闭的统一入口：识别 / 应用 / 删除进行中不允许关闭，避免卸载后结果无处可看（#119）。 */
  function requestClose(): void {
    if (busy || applying) return
    onClose()
  }

  /** 响应背景鼠标按下回调。 */
  function onBackdropMouseDown(event: ReactMouseEvent<HTMLDivElement>): void {
    // 只认落在遮罩自身的左键（右键/中键不该关窗）。
    if (event.button !== 0 || event.target !== event.currentTarget) return
    requestClose()
  }

  const ordered = [...chapters].sort((a, b) => a.idx - b.idx)
  const allSelected = ordered.length > 0 && ordered.every((chapter) => selected.has(chapter.id))
  // 部分选中要能被读屏读出来：否则「全选」框在视觉和语义上都退化成「未选中」。
  const someSelected = !allSelected && ordered.some((chapter) => selected.has(chapter.id))

  /** 切换状态。 */
  function toggle(chapterId: string): void {
    touchedRef.current.add(chapterId)
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(chapterId)) next.delete(chapterId)
      else next.add(chapterId)
      return next
    })
  }

  /** 切换全部。 */
  function toggleAll(): void {
    for (const chapter of ordered) touchedRef.current.add(chapter.id)
    setSelected(allSelected ? new Set() : new Set(ordered.map((chapter) => chapter.id)))
  }

  /**
   * 整行 = 一个复选控件的键盘处理。
   *
   * 行本身承载 `role="checkbox"`（可聚焦、读屏可切换），行内的方框改成 `decorative` 展示态，
   * 避免「`role=button` 行里再嵌一个 `role=checkbox` 按钮」这种无效嵌套和重复 tab 位。
   * 空格键默认是滚动页面，这里 `preventDefault` 后当选中/取消用；`[role=checkbox]` 不响应 Enter
   * 的旧实现会让纯键盘用户卡住，故 Enter/Space 一并处理（原生 `<button>` 会吞掉落在行内的回车，
   * 不会双触发）。
   */
  function rowCheckboxKey(toggle: () => void) {
    return (event: ReactKeyboardEvent<HTMLDivElement>): void => {
      if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') {
        event.preventDefault()
        toggle()
      }
    }
  }

  /** 应用选中。 */
  async function applySelected(hidden: boolean): Promise<void> {
    if (selected.size === 0 || applying) return
    setApplying(true)
    setActionError(null)
    try {
      const flags: ChapterFlag[] = [...selected].map((chapterId) => {
        const suggestion = suggestionById.get(chapterId)
        return suggestion
          ? {
              chapterId,
              hidden,
              kind: suggestion.kind,
              reason: suggestion.reason,
              classifiedBy: mode === 'ai' ? 'ai' : 'heuristic',
            }
          : { chapterId, hidden, classifiedBy: 'user' }
      })
      await onApply(flags)
      // 只有成功才清空选择：失败时保留，用户可以直接重试（#117）。
      if (aliveRef.current) {
        touchedRef.current = new Set()
        autoRef.current = new Set()
        setSelected(new Set())
      }
    } catch (err) {
      // 调用处是 `void applySelected(...)`：这里不接住就会变成未处理的 rejection，用户看不到任何提示。
      if (aliveRef.current) setActionError(`${t('应用失败：')}${messageOf(err)}`)
    } finally {
      if (aliveRef.current) setApplying(false)
    }
  }

  /** 删除选中。 */
  async function deleteSelected(): Promise<void> {
    if (selected.size === 0) return
    const confirmed = await confirmDialog({
      title: t('删除章节'),
      message: `${t('删除选中的')} ${selected.size} ${t('节？这些章节的笔记也会一并删除，无法恢复。')}`,
      confirmLabel: t('删除'),
      danger: true,
    })
    if (!confirmed) return
    if (applying) return
    setApplying(true)
    setActionError(null)
    try {
      await onDelete([...selected])
      // 删除是破坏性操作：失败时保留选择，用户可以看清楚是哪几节没删掉再重试（#118）。
      if (aliveRef.current) {
        touchedRef.current = new Set()
        autoRef.current = new Set()
        setSelected(new Set())
      }
    } catch (err) {
      if (aliveRef.current) setActionError(`${t('删除失败：')}${messageOf(err)}`)
    } finally {
      if (aliveRef.current) setApplying(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onBackdropMouseDown}>
      <div
        ref={dialogRef}
        className="modal organize-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('整理目录')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('整理目录')}</h2>
            <p className="modal-subtitle">{t('识别目录、版权页、广告和乱码页；隐藏可恢复，删除会进入章节回收站。')}</p>
          </div>
          <Button
            type="button"
            className="icon-button"
            onClick={requestClose}
            disabled={busy || applying}
            aria-label={t('关闭')}
          >
            <CloseIcon />
          </Button>
        </div>

        <div className="organize-toolbar">
          <Button type="button" className="ghost-button" onClick={onClassify} disabled={busy || applying}>
            {busy ? t('识别中…') : t('识别无关章节')}
          </Button>
          <span className="organize-mode">
            {busy
              ? t('正在判断每一节的内容…')
              : mode === 'ai'
                ? t('已用 AI 判断，结果仅作建议')
                : mode === 'demo'
                  ? t('演示模式使用本地规则识别')
                  : mode === 'heuristic'
                    ? t('使用本地规则识别')
                    : t('尚未识别，可直接手动勾选')}
          </span>
        </div>

        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {actionError ? <div className="inline-error" role="alert">{actionError}</div> : null}

        <div className="organize-list">
          <div
            className="organize-row organize-row-head"
            role="checkbox"
            aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
            tabIndex={0}
            onClick={toggleAll}
            onKeyDown={rowCheckboxKey(toggleAll)}
          >
            <Checkbox
              checked={allSelected ? true : someSelected ? 'mixed' : false}
              onChange={toggleAll}
              ariaLabel={t('全选章节')}
              decorative
            />
            <span className="organize-title">{t('全部章节')}</span>
            <span className="organize-chars">{chapters.length} {t('节')}</span>
          </div>
          {ordered.map((chapter, index) => {
            const suggestion = suggestionById.get(chapter.id)
            const kind = suggestion?.kind ?? chapter.kind
            return (
              <div
                key={chapter.id}
                className={`organize-row${chapter.hidden ? ' is-hidden' : ''}`}
                role="checkbox"
                aria-checked={selected.has(chapter.id)}
                tabIndex={0}
                onClick={() => toggle(chapter.id)}
                onKeyDown={rowCheckboxKey(() => toggle(chapter.id))}
              >
                <Checkbox
                  checked={selected.has(chapter.id)}
                  onChange={() => toggle(chapter.id)}
                  ariaLabel={`${t('选择')} ${chapter.title}`}
                  decorative
                />
                <span className="organize-index">{String(index + 1).padStart(2, '0')}</span>
                <span className="organize-main">
                  <span className="organize-title">{chapter.title}</span>
                  <span className="organize-sub">
                    {chapter.isPart ? `${t('篇首')} · ` : chapter.partTitle ? `${chapter.partTitle} · ` : ''}
                    {formatCharCount(chapter.chars)}
                    {suggestion ? (
                      <>
                        {' · '}
                        {suggestion.reason || kindLabel(suggestion.kind)}
                        {' · '}
                        {Math.round(suggestion.confidence * 100)}%
                      </>
                    ) : null}
                  </span>
                </span>
                <span className={`kind-tag kind-${kind}`}>{kindLabel(kind)}</span>
                <span className={`organize-status${chapter.hidden ? ' hidden' : ''}`}>
                  {chapter.hidden ? t('已隐藏') : t('可见')}
                </span>
              </div>
            )
          })}
          {ordered.length === 0 ? <p className="organize-empty">{t('这本书没有可整理的章节。')}</p> : null}
        </div>

        <div className="organize-footer">
          <span className="muted">{t('已选')} {selected.size} {t('节')}</span>
          <div className="organize-actions">
            <Button
              type="button"
              className="text-button danger"
              onClick={() => void deleteSelected()}
              disabled={selected.size === 0 || applying}
            >
              {t('删除选中')}
            </Button>
            <Button
              type="button"
              className="ghost-button"
              onClick={() => void applySelected(false)}
              disabled={selected.size === 0 || applying}
            >
              {t('恢复选中')}
            </Button>
            <Button
              type="button"
              className="primary-button"
              onClick={() => void applySelected(true)}
              disabled={selected.size === 0 || applying}
            >
              {applying ? t('处理中…') : t('隐藏选中')}
            </Button>
            <Button
              type="button"
              className="text-button muted"
              onClick={onOpenTrash}
              disabled={busy || applying}
            >
              {t('章节回收站')}
            </Button>
            <Button
              type="button"
              className="text-button muted"
              onClick={requestClose}
              disabled={busy || applying}
            >
              {t('关闭')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
