import { Button, menuKeyDown } from './Controls.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import type { ReaderMarkStyle } from '../../shared/types.js'
import { t } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { Icon, type IconName } from './icons.js'

interface ReaderSelectionToolbarProps {
  x: number
  y: number
  selection: string
  selectedMarkIds: string[]
  onCreateMark(style: ReaderMarkStyle, text: string): void
  onClearMarks(ids: string[]): void
  onAsk(text: string, intent?: string): void
  onExplore?(term: string): void
  onExcerpt?(text: string): void
  onMarginNote(text: string): void
  onShareQuote(text: string): void
  onListenSelection(text: string): void
  onDismiss(): void
  /** 复制等的成功/失败提示交给 Reader 弹出（工具条本身马上就会关掉）。 */
  onNotify(message: string): void
}

/** 主区最多 5 个动作：再多就会盖住正文，且用户自己也不会在浮条上找第 6 个按钮。 */
const PRIMARY_LIMIT = 5

/** 选中正文后浮出的操作条；只负责展示和转发，状态仍由 Reader 持有。 */
export function ReaderSelectionToolbar({
  x,
  y,
  selection,
  selectedMarkIds,
  onCreateMark,
  onClearMarks,
  onAsk,
  onExplore,
  onExcerpt,
  onMarginNote,
  onShareQuote,
  onListenSelection,
  onDismiss,
  onNotify,
}: ReaderSelectionToolbarProps): JSX.Element {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!moreOpen) return
    /** 处理指针按下事件。 */
    function onPointerDown(event: PointerEvent): void {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [moreOpen])

  /**
   * 统一的关闭语义：先清掉页面上的原生选区再 `onDismiss()`。
   * 原来「高亮/划线/删除/清除」走 `close()`，「问 AI / 分享 / 朗读 / 复制」只 `onDismiss()`，
   * 残留的选区会在下一次正文 `mouseup` 时被 `handleMouseUp()` 重新识别成有效选区，
   * 工具条又针对同一段旧文字浮出来（#128）。
   */
  function close(): void {
    window.getSelection()?.removeAllRanges()
    onDismiss()
  }

  /**
   * 复制选中文字。`navigator.clipboard` 在非安全上下文/权限受限时可能是 undefined
   * （同步 TypeError），写剪贴板还要求文档处于聚焦状态（reject 很常见）。原来的
   * `void navigator.clipboard.writeText(...)` 两者都会变成静默失败，用户只看到工具条关了（#129）。
   */
  async function copySelection(): Promise<void> {
    const text = `“${selection}”`
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error(t('当前环境不支持写入剪贴板。'))
      }
      await navigator.clipboard.writeText(text)
      onNotify(t('已复制选中文字。'))
    } catch (err) {
      onNotify(`${t('复制失败：')}${messageOf(err)}`)
    }
  }

  /**
   * 工具条的动作表（#238）：9 个按钮原本是逐字复制的「onClick → 执行动作 → close()」模板，
   * 加一个动作要改四五处，且是历史上有过的「有的动作不 close、选区残留」的根因。
   * 这里只描述动作本身，`close()` 由下面的渲染统一调用。
   *
   * `primary` 标记高频动作：前 5 个留在浮条上，其余进「更多」——9 个平铺时浮条能盖住两行正文，
   * 而「删除 / 清除 / 朗读」这类低频动作用户根本不会在一排 9 个里找。
   */
  const actions: { key: string; label: string; title?: string; icon: IconName; primary: boolean; run(): void }[] = [
    { key: 'highlight', label: t('高亮'), icon: 'highlight', primary: true, run: () => onCreateMark('highlight', selection) },
    { key: 'underline', label: t('划线'), icon: 'underline', primary: true, run: () => onCreateMark('underline', selection) },
    { key: 'ask', label: t('问 AI'), icon: 'ask', primary: true, run: () => onAsk(selection) },
    { key: 'margin-note', label: t('AI 批注'), icon: 'marginNote', primary: true, run: () => onMarginNote(selection) },
    { key: 'share', label: t('分享'), icon: 'share', primary: true, run: () => onShareQuote(selection) },
    {
      key: 'strikethrough',
      label: t('删除'),
      title: t('给选中文字加删除线'),
      icon: 'strikethrough',
      primary: false,
      run: () => onCreateMark('strikethrough', selection),
    },
    ...(selectedMarkIds.length > 0
      ? [
          {
            key: 'clear',
            label: t('清除'),
            icon: 'clear' as IconName,
            primary: false,
            run: () => onClearMarks(selectedMarkIds),
          },
        ]
      : []),
    ...(onExcerpt ? [{ key:'excerpt', label:t('保存摘录'), icon:'highlight' as const, primary:false, run:() => onExcerpt(selection) }] : []),
    { key: 'example', label: t('举例说明'), icon: 'kindPoint', primary: false, run: () => onAsk(selection, t('请结合原文举一个具体例子')) },
    { key: 'quiz', label: t('考考我'), icon: 'kindQuestion', primary: false, run: () => onAsk(selection, t('请根据这段话出一道题，等我作答后再讲解')) },
    ...(onExplore ? [{ key: 'explore', label: t('发现联系'), icon: 'map' as const, primary: false, run: () => onExplore(selection.trim().slice(0, 32)) }] : []),
    { key: 'listen', label: t('朗读'), icon: 'listen', primary: false, run: () => onListenSelection(selection) },
    // 复制是唯一异步的动作：`copySelection()` 自己负责 await 与成功/失败提示，
    // 这里的 close() 仍然先执行（清选区、收工具条），不会等剪贴板写完。
    { key: 'copy', label: t('复制'), icon: 'copy', primary: false, run: () => void copySelection() },
  ]
  const primary = actions.filter((action) => action.primary).slice(0, PRIMARY_LIMIT)
  const overflow = actions.filter((action) => !primary.includes(action))

  /** 执行选中的操作并关闭工具栏。 */
  function run(action: (typeof actions)[number]): void {
    setMoreOpen(false)
    action.run()
    close()
  }

  return (
    <div className="selection-toolbar" role="toolbar" aria-label={t('选中文本操作')} style={{ left: x, top: y }}>
      {primary.map((action) => (
        <Button key={action.key} type="button" title={action.title} onClick={() => run(action)}>
          <Icon name={action.icon} size={14} />
          {action.label}
        </Button>
      ))}
      {overflow.length > 0 ? (
        <div className="selection-more" ref={moreRef}>
          <Button
            type="button"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setMoreOpen(true)
                requestAnimationFrame(() => moreRef.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus())
              }
            }}
            title={t('更多操作')}
            onClick={() => setMoreOpen((value) => !value)}
          >
            <Icon name="more" size={14} />
            {t('更多')}
          </Button>
          {moreOpen ? (
            <div className="selection-more-items" role="menu"
              style={y > window.innerHeight / 2 ? {top:'auto', bottom:'calc(100% + 6px)'} : undefined}
              onKeyDown={menuKeyDown} aria-label={t('更多操作')}>
              {overflow.map((action) => (
                <Button key={action.key} type="button" role="menuitem" title={action.title} onClick={() => run(action)}>
                  <Icon name={action.icon} size={14} />
                  {action.label}
                </Button>
              ))}
              {/* 用户会在浮条上找「生成卡片」：这里直接说明它属于读薄流程，避免以为功能缺失。 */}
              <Button type="button" role="menuitem" disabled title={t('卡片随读薄自动生成')}>
                {t('卡片随读薄自动生成')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
