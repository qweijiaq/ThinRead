import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { ChapterContent, ReaderStyle, RemovedPart } from '../../shared/types.js'
import type { FormatMessage } from '../components/FormatPanel.js'
import { confirmDialog } from '../components/ConfirmDialog.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'
import { isFreshJobError } from '../lib/task-status.js'
import type { ToastState } from './useToast.js'

interface FormatPanelOptions {
  chapterId: string | null
  setChapter(updater: (current: ChapterContent | null) => ChapterContent | null): void
  setStyle(style: ReaderStyle): void
  notify?(toast: ToastState): void
}

export interface FormatPanelState {
  busy: boolean
  error: string | null
  note: string | null
  messages: FormatMessage[]
  formatCurrentChapter(instruction?: string, options?: { skipReferences?: boolean }): Promise<void>
  resetChapterFormat(): Promise<void>
  /** 切换章节时重置面板；后台排版继续执行，回来后再接上。 */
  resetFormatState(): void
}

/** 单章 AI 排版：请求、结果写回章节、切章后重新接上后台任务。 */
export function useFormatPanel(options: FormatPanelOptions): FormatPanelState {
  const { chapterId, setChapter, setStyle, notify } = options
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [messages, setMessages] = useState<FormatMessage[]>([])
  const tokenRef = useRef(0)
  // 「还原原文」会推进 epoch；之后到达的旧 `chapter:formatted` 事件必须丢弃，
  // 否则会把已经还原掉的 AI 排版结果重新写回正文并弹出“已完成排版”。
  const resetEpochRef = useRef(0)
  // 最近一次发起的排版任务属于哪一章、哪个 epoch；切章不清空（切回来还要接上结果）。
  const pendingFormatRef = useRef<{ chapterId: string; epoch: number } | null>(null)
  // 当前章节「已移除内容」的镜像：还原原文后点撤销要把它恢复回去。
  // `undoChapterContent` 只回 html/chars，如果这里写死 `[]`，渲染层与 SQLite 就分叉了，
  // UI 上的「已移除内容」会凭空消失，后续基于 `removed` 的写回还会覆盖真实数据。
  const removedRef = useRef<RemovedPart[]>([])
  // 发起这一轮排版之前的 removed：`chapter:formatted` 事件到达时要恢复它。
  // 用「发起时快照」而不是「事件到达时的镜像」，结果就不依赖事件与 invoke 的先后顺序。
  const removedBeforeFormatRef = useRef<RemovedPart[] | null>(null)
  // 对话框可能开着很久：`await confirmDialog` 之后要能用最新章节校验上下文。
  const chapterIdRef = useRef(chapterId)
  const [attachKey, setAttachKey] = useState(0)

  useEffect(() => {
    chapterIdRef.current = chapterId
    // 换章后镜像必须重置：上一章排版的 removed 不能带到这一章。
    removedRef.current = []
  }, [chapterId])

  const resetFormatState = useCallback(() => {
    // 只清空面板；主进程里的排版任务继续跑。
    tokenRef.current += 1
    setBusy(false)
    setError(null)
    setNote(null)
    setMessages([])
    setAttachKey((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!chapterId) return
    let cancelled = false
    void bridge
      .getChapterAiJobs(chapterId)
      .then((jobs) => {
        if (cancelled) return
        const job = jobs.format
        if (!job) {
          setBusy(false)
          return
        }
        if (job.status === 'running') {
          setBusy(true)
          setNote(job.detail)
          setError(null)
          return
        }
        setBusy(false)
        setError(null)
        if (job.status === 'done') {
          // 主进程 done 的 detail 是「完成 · N 字」：切章回来要能看到这一轮的结果摘要
          // （撤销入口随提示给出），而不是只能重新跑一遍排版。
          setNote(job.detail)
          return
        }
        if (job.status === 'error' && job.error && isFreshJobError(job.updatedAt)) {
          setError(job.error)
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        // 接不上后台任务是个能让用户困惑的状态（面板空白、按钮可用），至少要能看到原因。
        setBusy(false)
        setError(messageOf(err))
      })
    return () => {
      cancelled = true
    }
  }, [chapterId, attachKey])

  /**
   * 「撤销」提示：排版结果和「还原原文」两处共用。
   * `removed` 是要写回章节的「已移除内容」列表（撤销前的值），提示文案由调用方给。
   */
  const offerUndo = useCallback(
    (id: string, notice: { doneText: string; undoneText: string; removed: RemovedPart[] }) => {
      notify?.({
        kind: 'info',
        text: notice.doneText,
        action: {
          label: t('撤销'),
          onClick: () => {
            void bridge
              .undoChapterContent(id)
              .then((undone) => {
                setChapter((current) =>
                  current && current.id === id
                    ? { ...current, formattedHtml: undone.html, removed: notice.removed, chars: undone.chars }
                    : current,
                )
                notify?.({ kind: 'info', text: notice.undoneText })
              })
              .catch((err: unknown) => notify?.({ kind: 'error', text: messageOf(err) }))
          },
        },
      })
    },
    [notify, setChapter],
  )

  useEffect(() => {
    const off = bridge.onChapterFormatted((event) => {
      if (event.chapterId !== chapterId) return
      // 还原原文之后到达的旧排版事件：丢弃，避免静默撤销用户的「还原原文」。
      const pending = pendingFormatRef.current
      if (pending && pending.chapterId === event.chapterId && pending.epoch !== resetEpochRef.current) return
      // 这一轮排版之前的 removed 才是撤销后该恢复的值；先取再覆盖。
      const previousRemoved = removedBeforeFormatRef.current ?? []
      removedBeforeFormatRef.current = null
      removedRef.current = event.removed
      setBusy(false)
      setNote(event.note)
      setError(null)
      setChapter((current) =>
        current && current.id === event.chapterId
          ? { ...current, formattedHtml: event.html, removed: event.removed, chars: event.chars }
          : current,
      )
      setStyle(event.style)
      offerUndo(event.chapterId, {
        doneText: t('已完成排版'),
        undoneText: t('已撤销排版。'),
        removed: previousRemoved,
      })
    })
    return off
  }, [chapterId, offerUndo, setChapter, setStyle])

  const formatCurrentChapter = useCallback(
    async (instruction?: string, options?: { skipReferences?: boolean }) => {
      if (!chapterId) return
      const token = ++tokenRef.current
      pendingFormatRef.current = { chapterId, epoch: resetEpochRef.current }
      // 快照「这一轮之前的 removed」，供撤销提示恢复（见 removedBeforeFormatRef 注释）。
      removedBeforeFormatRef.current = removedRef.current
      setBusy(true)
      setError(null)
      setNote(null)
      if (instruction?.trim()) {
        setMessages((previous) => [...previous, { role: 'user', text: instruction.trim() }])
      }
      try {
        const result = await bridge.formatChapter(chapterId, instruction, options)
        if (token !== tokenRef.current) return
        // 事件可能因为章已切走被丢弃，这里兜底同步镜像（撤销提示用的是发起时快照，不受顺序影响）。
        removedRef.current = result.removed
        setChapter((current) =>
          current && current.id === chapterId
            ? { ...current, formattedHtml: result.html, removed: result.removed, chars: result.chars }
            : current,
        )
        setStyle(result.style)
        setNote(result.note)
        if (instruction?.trim()) {
          setMessages((previous) => [...previous, { role: 'ai', text: result.note }])
        }
      } catch (err) {
        if (token !== tokenRef.current) return
        setError(messageOf(err))
      } finally {
        if (token === tokenRef.current) setBusy(false)
      }
    },
    [chapterId, setChapter, setStyle],
  )

  const resetChapterFormat = useCallback(async () => {
    if (!chapterId) return
    const confirmed = await confirmDialog({
      title: t('还原原文'),
      message: t('会丢弃当前 AI 排版和手工修改过的正文，恢复导入时的原文。继续？'),
      confirmLabel: t('还原原文'),
      danger: true,
    })
    if (!confirmed) return
    // 对话框开着的时候用户可能已经切章（父组件随后还会调 resetFormatState）。
    // 继续用闭包里的旧 chapterId 还原，会出现「当前章节毫无变化，另一章正文却被还原」的误导行为。
    if (chapterIdRef.current !== chapterId) return
    // 记住这一轮排版留下的 removed：撤销「还原原文」时要原样恢复，而不是写死空数组。
    const removedBeforeReset = removedRef.current
    tokenRef.current += 1
    // 让还在飞的排版任务作废：主进程里的任务也会被取消，
    // 否则它稍后完成时会把 AI 排版结果重新写回刚还原的正文（并弹出“已完成排版”）。
    resetEpochRef.current += 1
    pendingFormatRef.current = null
    removedRef.current = []
    setBusy(false)
    setError(null)
    setNote(null)
    setMessages([])
    try {
      await bridge.cancelFormat({ chapterId }).catch(() => undefined)
      const chars = await bridge.resetChapterFormat(chapterId)
      setChapter((current) =>
        current && current.id === chapterId ? { ...current, formattedHtml: null, removed: [], chars } : current,
      )
      offerUndo(chapterId, {
        doneText: t('已还原原文'),
        undoneText: t('已撤销还原。'),
        removed: removedBeforeReset,
      })
    } catch (err) {
      setError(messageOf(err))
    }
  }, [chapterId, offerUndo, setChapter])

  return { busy, error, note, messages, formatCurrentChapter, resetChapterFormat, resetFormatState }
}
