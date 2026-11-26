import type { JSX } from 'react'

import type { ReaderMarkStyle } from '../../shared/types.js'
import { t } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'

interface ReaderSelectionToolbarProps {
  x: number
  y: number
  selection: string
  selectedMarkIds: string[]
  onCreateMark(style: ReaderMarkStyle, text: string): void
  onClearMarks(ids: string[]): void
  onAsk(text: string): void
  onMarginNote(text: string): void
  onShareQuote(text: string): void
  onListenSelection(text: string): void
  onDismiss(): void
  /** 复制等的成功/失败提示交给 Reader 弹出（工具条本身马上就会关掉）。 */
  onNotify(message: string): void
}

/** 选中正文后浮出的操作条；只负责展示和转发，状态仍由 Reader 持有。 */
export function ReaderSelectionToolbar({
  x,
  y,
  selection,
  selectedMarkIds,
  onCreateMark,
  onClearMarks,
  onAsk,
  onMarginNote,
  onShareQuote,
  onListenSelection,
  onDismiss,
  onNotify,
}: ReaderSelectionToolbarProps): JSX.Element {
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
   * 这里只描述动作本身，`close()` 由下面的渲染统一调用；条件动作（清除高亮）
   * 通过展开运算拼进数组，顺序与改前的 DOM 顺序一致。
   */
  const actions: { key: string; label: string; title?: string; run(): void }[] = [
    { key: 'highlight', label: t('高亮'), run: () => onCreateMark('highlight', selection) },
    { key: 'underline', label: t('划线'), run: () => onCreateMark('underline', selection) },
    {
      key: 'strikethrough',
      label: t('删除'),
      title: t('给选中文字加删除线'),
      run: () => onCreateMark('strikethrough', selection),
    },
    ...(selectedMarkIds.length > 0
      ? [{ key: 'clear', label: t('清除'), run: () => onClearMarks(selectedMarkIds) }]
      : []),
    { key: 'ask', label: t('问 AI'), run: () => onAsk(selection) },
    { key: 'margin-note', label: t('AI 批注'), run: () => onMarginNote(selection) },
    { key: 'share', label: t('分享'), run: () => onShareQuote(selection) },
    { key: 'listen', label: t('朗读'), run: () => onListenSelection(selection) },
    // 复制是唯一异步的动作：`copySelection()` 自己负责 await 与成功/失败提示，
    // 这里的 close() 仍然先执行（清选区、收工具条），不会等剪贴板写完。
    { key: 'copy', label: t('复制'), run: () => void copySelection() },
  ]

  return (
    <div className="selection-toolbar" role="toolbar" aria-label={t('选中文本操作')} style={{ left: x, top: y }}>
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          title={action.title}
          onClick={() => {
            action.run()
            close()
          }}
        >
          {action.label}
        </button>
      ))}
    </div>
  )
}
