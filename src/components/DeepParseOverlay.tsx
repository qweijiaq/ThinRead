import { Button } from './Controls.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import type { DoclingProgressEvent } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { confirmDialog } from './ConfirmDialog.js'

interface DeepParseOverlayProps {
  open: boolean
  title: string
  startedAt: number
  progress: DoclingProgressEvent | null
  /** 取消是异步 IPC；返回 Promise 时组件才能在失败后回滚「正在取消…」。 */
  onCancel?(): void | Promise<void>
}

/** 主进程既没 reject 也没结束任务时的兜底时长：到了就把按钮恢复，避免阻塞式弹窗彻底卡死。 */
const CANCEL_WATCHDOG_MS = 15_000

/**
 * Docling 页码进度文案（#208）。
 *
 * 整句 + `{done}` / `{total}` 占位符，**不要**把句子拆成「前缀 + 数字 + 页」三段再拼：
 * 英文（以及后续任何语言）的语序无法靠拼接还原，词典里也得为半句建 key。
 * 导出给 `ImportDialog` 复用——它原来复制了一份同样的拼接逻辑，两处极易不同步。
 */
export function pagesProgressLabel(progress: DoclingProgressEvent, vision = false): string {
  const template = vision ? t('正在视觉解析 {done} / {total} 页') : t('正在分析版面 {done} / {total} 页')
  return template.replace('{done}', String(progress.done ?? 0)).replace('{total}', String(progress.total ?? 0))
}

/** 根据 Docling 进度阶段生成展示文案。 */
function phaseLabel(progress: DoclingProgressEvent | null): string {
  if (!progress) return t('正在准备 Docling…')
  if (progress.phase === 'pages') {
    if (progress.total && progress.total > 0) return pagesProgressLabel(progress)
    return t('正在分析版面')
  }
  switch (progress.phase) {
    case 'initialize':
      return t('正在加载版面模型…')
    case 'build':
      return t('正在识别段落、表格和图表…')
    case 'assemble':
      return t('正在组装章节…')
    case 'enrich':
      return t('正在处理图表和表格…')
    case 'done':
      return t('正在写入书籍…')
    default:
      return t('正在解析…')
  }
}

/** 将已耗时毫秒格式化为易读文案。 */
function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/** 渲染深度解析浮层组件。 */
export function DeepParseOverlay({ open, title, startedAt, progress, onCancel }: DeepParseOverlayProps): JSX.Element | null {
  const [now, setNow] = useState(Date.now())
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const watchdogRef = useRef<number | null>(null)
  /**
   * 焦点圈定（#209）：这是阻塞式弹窗，键盘用户不该在被遮住的界面上漫游。
   * Esc 刻意做成空操作——取消要走按钮的 watchdog 流程（异步 IPC + 超时兜底），
   * 一次误按 Esc 不该让一次几分钟的解析静默中断。
   */
  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => undefined, 'button')

  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
    // `startedAt` 也要在依赖里：连续对两本书发起深度解析时 `open` 一直是 true、只有 `startedAt`
    // 变了，计时器必须重新对齐到新起点，否则首帧仍拿上一轮的 `now` 去算 elapsed。
  }, [open, startedAt])

  /**
   * 取消态必须能复位：`startedAt` 变化说明换了一个新任务（连续对两本书发起深度解析，
   * 中间 `deepParse` 没被置 null 时 `open` 仍然是 true），上一轮的 `cancelling=true` 不能残留。
   */
  useEffect(() => {
    setCancelling(false)
    setCancelError(null)
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current)
      watchdogRef.current = null
    }
  }, [open, startedAt])

  useEffect(
    () => () => {
      if (watchdogRef.current !== null) window.clearTimeout(watchdogRef.current)
    },
    [],
  )

  /** 确认后请求取消深度解析任务。 */
  async function requestCancel(): Promise<void> {
    if (cancelling || !onCancel) return
    // 取消走的是全局通道：会终止全部在途导入，不只本书。动手前先确认（#3 收尾）。
    const confirmed = await confirmDialog({
      title: t('确定取消解析吗？'),
      message: t('取消会终止全部正在进行的导入与解析（包括其他入口发起的），本次已解析的内容不会保留。'),
      confirmLabel: t('取消解析'),
      cancelLabel: t('先不取消'),
      danger: true,
    })
    if (!confirmed) return
    setCancelling(true)
    setCancelError(null)
    if (watchdogRef.current !== null) window.clearTimeout(watchdogRef.current)
    watchdogRef.current = window.setTimeout(() => {
      watchdogRef.current = null
      // 任务可能还在跑，但按钮不能永远不可点：恢复后用户可以再点一次。
      setCancelling(false)
      setCancelError(t('取消没有在预期时间内生效，可以再试一次。'))
    }, CANCEL_WATCHDOG_MS)
    try {
      await onCancel()
    } catch (err) {
      // 之前 onCancel 的 reject 直接变成未捕获拒绝，按钮永远停在「正在取消…」，
      // 用户既不能重试也不能关闭这个阻塞式弹窗。
      setCancelling(false)
      setCancelError(`${t('取消解析失败')}：${messageOf(err)}`)
    } finally {
      if (watchdogRef.current !== null) {
        window.clearTimeout(watchdogRef.current)
        watchdogRef.current = null
      }
    }
  }

  if (!open) return null

  // 上下限都要钳：只做 `Math.min(100, …)` 时，上游把 `done` 报成负数会得到 `width: -5%`
  // （非法值被浏览器丢弃，进度条整条空白，看起来像卡在起点）。
  const percent =
    progress?.phase === 'pages' && progress.total && progress.total > 0
      ? Math.min(100, Math.max(0, Math.round(((progress.done ?? 0) / progress.total) * 100)))
      : null

  return (
    <div className="modal-backdrop deep-parse-backdrop">
      <div
        ref={dialogRef}
        className="modal deep-parse-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title ? `${t('正在深度解析 PDF')} · ${title}` : t('正在深度解析 PDF')}
      >
        <div className="deep-parse-head">
          <div>
            <h2>{t('正在深度解析 PDF')}</h2>
            {/* 书名/文件名可能很长：`title` 让截断的视觉文案仍有完整提示，读屏也会念全。 */}
            <p className="modal-subtitle" data-tip={title}>{title}</p>
          </div>
          <span className="deep-parse-time">{elapsedLabel(now - startedAt)}</span>
        </div>
        {/* 阶段文案在任务运行中会静默变化：`aria-live` 让读屏用户听到进度推进。 */}
        <p className="deep-parse-phase" aria-live="polite">{phaseLabel(progress)}</p>
        <div
          className={`deep-parse-bar${percent === null ? ' is-indeterminate' : ''}`}
          role="progressbar"
          aria-label={t('解析进度')}
          aria-valuemin={0}
          aria-valuemax={100}
          // 不确定态（总数还没上报）刻意不给 `aria-valuenow`：读屏据此播报「不确定」，
          // 写 0 会被当成「卡在 0%」。
          aria-valuenow={percent ?? undefined}
          aria-valuetext={percent === null ? t('进度未知') : `${percent}%`}
        >
          <span style={percent === null ? undefined : { width: `${percent}%` }} />
        </div>
        <p className="deep-parse-hint">
          {t('Docling 会重新分析版面、表格和图表。一本几百页的书通常需要 1–3 分钟，请不要关闭应用。')}
        </p>
        {onCancel ? (
          <div className="deep-parse-actions">
            {cancelError ? <span className="field-hint">{cancelError}</span> : null}
            <Button type="button" className="ghost-button" disabled={cancelling} onClick={() => void requestCancel()}>
              {cancelling ? t('正在取消…') : t('取消解析')}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
