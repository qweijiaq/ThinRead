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
    } finally {
      close()
    }
  }

  return (
    <div className="selection-toolbar" role="toolbar" aria-label={t('选中文本操作')} style={{ left: x, top: y }}>
      <button
        type="button"
        onClick={() => {
          onCreateMark('highlight', selection)
          close()
        }}
      >
        {t('高亮')}
      </button>
      <button
        type="button"
        onClick={() => {
          onCreateMark('underline', selection)
          close()
        }}
      >
        {t('划线')}
      </button>
      <button
        type="button"
        title={t('给选中文字加删除线')}
        onClick={() => {
          onCreateMark('strikethrough', selection)
          close()
        }}
      >
        {t('删除')}
      </button>
      {selectedMarkIds.length > 0 ? (
        <button
          type="button"
          onClick={() => {
            onClearMarks(selectedMarkIds)
            close()
          }}
        >
          {t('清除')}
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => {
          onAsk(selection)
          close()
        }}
      >
        {t('问 AI')}
      </button>
      <button
        type="button"
        onClick={() => {
          onMarginNote(selection)
          close()
        }}
      >
        {t('AI 批注')}
      </button>
      <button
        type="button"
        onClick={() => {
          onShareQuote(selection)
          close()
        }}
      >
        {t('分享')}
      </button>
      <button
        type="button"
        onClick={() => {
          onListenSelection(selection)
          close()
        }}
      >
        {t('朗读')}
      </button>
      <button
        type="button"
        onClick={() => void copySelection()}
      >
        {t('复制')}
      </button>
    </div>
  )
}
