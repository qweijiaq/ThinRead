import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { BookSummary, ChapterContent, GeneratePartial, Note, ReaderStyle } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { reportRendererError } from '../lib/report-error.js'
import { isFreshJobError } from '../lib/task-status.js'

import type { ToastState } from './useToast.js'

export interface GenerationOptions {
  chapterId: string | null
  bookId: string | null
  setNotes(notes: Note[]): void
  setAllNotes(notes: Note[]): void
  setChapter(updater: (current: ChapterContent | null) => ChapterContent | null): void
  setBooks(updater: (current: BookSummary[]) => BookSummary[]): void
  applyStyle(style: Partial<ReaderStyle>): void
  notify(toast: ToastState): void
}

export interface GenerationState {
  generating: boolean
  setGenerating: React.Dispatch<React.SetStateAction<boolean>>
  partial: GeneratePartial | null
  setPartial: React.Dispatch<React.SetStateAction<GeneratePartial | null>>
  error: string | null
  setError: React.Dispatch<React.SetStateAction<string | null>>
  generate(fresh?: boolean): Promise<void>
  cancelGeneration(): Promise<void>
  /** 切章前调用：清空进度/错误；后台生成继续执行，回来后再接上。 */
  resetGeneration(): void
}

/** 当前章节的生成状态、订阅和取消。写入笔记/章节/书架的动作通过 options 回调交给 App。 */
export function useGeneration(options: GenerationOptions): GenerationState {
  const { chapterId, bookId, setNotes, setAllNotes, setChapter, setBooks, applyStyle, notify } = options
  const [generating, setGenerating] = useState(false)
  const [partial, setPartial] = useState<GeneratePartial | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attachKey, setAttachKey] = useState(0)

  /**
   * 「取消已发出、任务还没真正停下」的标记。
   *
   * `notes:cancel` 只是通知主进程 abort，provider 请求在真正停下之前仍会广播几条 partial；
   * 这些事件命中同一个 `chapterId` 后会把 `generating` 又置回 true、把进度条恢复，用户看到
   * 的是「取消后仍在生成」。取消时置位、`offPartial` 直接丢弃；发起新生成 / 收到终态 /
   * 重置 / 切章时复位。
   */
  const cancelRequestedRef = useRef(false)

  // 切章后旧的生成仍在后台跑，但新章节可以独立发起：同步护栏必须跟着章节走，
  // 否则 A 章那一轮还没 resolve 时 B 章的「生成」会被挡住。
  useEffect(() => {
    generatingRef.current = false
    cancelRequestedRef.current = false
  }, [chapterId])

  const resetGeneration = useCallback(() => {
    // 只重置当前界面状态；后台任务继续跑，切回章节时再重新接上。
    generatingRef.current = false
    cancelRequestedRef.current = false
    setGenerating(false)
    setPartial(null)
    setError(null)
    setAttachKey((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!chapterId) {
      // 关书 / 切到没有章节的视图：必须把上一章的进度、错误一起清掉，
      // 否则界面会挂着「生成中」的进度条，用户可能在错误上下文里点取消或重试。
      setGenerating(false)
      setPartial(null)
      setError(null)
      return
    }
    let cancelled = false
    void bridge
      .getChapterAiJobs(chapterId)
      .then((jobs) => {
        if (cancelled) return
        const job = jobs.notes
        if (!job) {
          setGenerating(false)
          setPartial(null)
          // 目标章节没有任务：上一章残留的错误文案不能继续显示在新章节上（状态串章）。
          setError(null)
          return
        }
        if (job.status === 'running') {
          setGenerating(true)
          setPartial(job.partial ?? null)
          setError(null)
          return
        }
        setGenerating(false)
        setPartial(null)
        // done / cancelled / interrupted 都要清掉旧错误，只有新鲜的 error 才回填。
        setError(job.status === 'error' && job.error && isFreshJobError(job.updatedAt) ? job.error : null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        // 接不上后台任务时不能装作「什么都没发生」：用户会以为任务丢了并重复触发生成。
        setGenerating(false)
        setPartial(null)
        setError(messageOf(err))
      })
    return () => {
      cancelled = true
    }
  }, [chapterId, attachKey])

  /**
   * 刷新整本书的笔记列表 + 书架上的笔记数。
   *
   * 单章 done 与整本 done 两处原本各抄了一遍同样的 `listNotes → setAllNotes → 改 noteCount`
   * （只有 bookId 来源不同），改错误处理时很容易漏改另一半。
   */
  const refreshBookNotes = useCallback(
    async (targetBookId: string) => {
      try {
        const items = await bridge.listNotes(targetBookId)
        setAllNotes(items)
        setBooks((current) =>
          current.map((item) => (item.id === targetBookId ? { ...item, noteCount: items.length } : item)),
        )
      } catch (err) {
        // 笔记数与整本列表是次要刷新：失败时落日志 + 提示，不再静默丢掉
        // （否则用户只看到「生成完成」，书架上的笔记数却是旧的）。
        reportRendererError('generation-notes-refresh', err)
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [notify, setAllNotes, setBooks],
  )

  useEffect(() => {
    const offPartial = bridge.onGenerationPartial((event) => {
      if (event.chapterId !== chapterId) return
      // 取消在途：主进程停下前补发的 partial 不能把界面重新点亮成「生成中」。
      if (cancelRequestedRef.current) return
      setGenerating(true)
      setPartial(event.partial)
      setError(null)
    })
    const offDone = bridge.onGenerationDone((event) => {
      if (event.chapterId === chapterId) {
        cancelRequestedRef.current = false
        setGenerating(false)
        setPartial(null)
        setNotes(event.notes)
        setChapter((current) =>
          current && current.id === event.chapterId ? { ...current, noteReport: event.report } : current,
        )
      }
      // 整本生成时每个章节的 done 事件都会刷新一次整本笔记列表与书架计数，这是有意的
      // 实时计数刷新（一次 `listNotes` 只是一条按 bookId 的索引查询），不是漏加守卫。
      if (bookId) void refreshBookNotes(bookId)
    })
    const offError = bridge.onGenerationError((event) => {
      if (event.chapterId !== chapterId) return
      cancelRequestedRef.current = false
      setGenerating(false)
      setPartial(null)
      setError(event.message)
    })
    const offFormatted = bridge.onChapterFormatted((event) => {
      if (event.chapterId !== chapterId) return
      setChapter((current) =>
        current && current.id === event.chapterId
          ? { ...current, formattedHtml: event.html, removed: event.removed, chars: event.chars }
          : current,
      )
      applyStyle(event.style)
    })
    const offBookDone = bridge.onBookGenerationDone((event) => {
      if (event.bookId !== bookId) return
      notify({
        kind: event.failed.length > 0 ? 'error' : 'info',
        // 整句 key + 占位符：原来把一句话拆成五段 `t()` 再拼，英文语序、量词和单复数都没法表达
        // （`。` 还被孤立在模板尾部，英文下会变成悬挂标点）。本项目的 `t()` 词典以中文原文为 key，
        // 拆段之后每段都失去上下文，只能逐个硬译。
        text: event.cancelled
          ? t('整本生成已取消。')
          : (event.failed.length > 0
              ? t('整本生成完成：新生成 {generated} 节，失败 {failed} 节。')
              : t('整本生成完成：新生成 {generated} 节。')
            )
              .replace('{generated}', String(event.generated))
              .replace('{failed}', String(event.failed.length)),
      })
      void refreshBookNotes(event.bookId)
    })
    return () => {
      offPartial()
      offDone()
      offError()
      offBookDone()
      offFormatted()
    }
  }, [chapterId, bookId, setNotes, setChapter, applyStyle, notify, refreshBookNotes])

  /**
   * 生成中的同步标记。
   *
   * `generating` 是渲染状态，点击时读到的可能还是上一帧的值；而 `notes:generate` 这个
   * IPC handler 要跑完整个生成才 resolve，所以双击/连点会让两次完整生成同时进行：主进程
   * 虽然用 `beginNotesRun` + `run.isCurrent()` 让旧 run 停写，但旧的 provider 请求**已经发出**，
   * 结果是重复计费 + 两份结果互相覆盖。App 侧的 preflight 弹窗和按钮 disabled 都只是调用方
   * 自觉，不能当唯一防线。用 ref 做同步护栏（不把 state 放进依赖，避免回调身份频繁变化）。
   */
  const generatingRef = useRef(false)

  const generate = useCallback(
    async (fresh = false) => {
      if (!chapterId) return
      if (generatingRef.current) {
        // 入口被占用不能静默返回：双击/连点时用户会以为「点了没反应」，
        // 明确提示这一章还在生成（#9）。
        notify({ kind: 'info', text: t('这一章正在生成中，请稍候。') })
        return
      }
      generatingRef.current = true
      // 新一轮开始：上一次取消的标记不能继续压着这一轮的 partial。
      cancelRequestedRef.current = false
      setError(null)
      setGenerating(true)
      setPartial(null)
      try {
        await bridge.generateNotes(chapterId, { fresh })
      } catch (err) {
        setGenerating(false)
        setPartial(null)
        setError(messageOf(err))
      } finally {
        generatingRef.current = false
      }
    },
    [chapterId, notify],
  )

  const cancelGeneration = useCallback(async () => {
    // 先置位再发 IPC：主进程开始 abort 到真正停下之间补发的 partial 都要被丢弃。
    cancelRequestedRef.current = true
    // 同步放开生成护栏：取消后界面立刻回到可再次发起的状态，
    // 否则 `generate()` 会被一个已经取消的轮次永久挡住（#9）。
    generatingRef.current = false
    try {
      if (chapterId) await bridge.cancelGeneration({ chapterId })
    } catch (err) {
      // 取消失败也要放开界面，否则用户会卡在“生成中”且再也点不了取消。
      // 同时撤掉「取消在途」标记：abort 没送到主进程，任务还在跑，后续 partial 必须照常显示。
      cancelRequestedRef.current = false
      setError(messageOf(err))
    } finally {
      setGenerating(false)
      setPartial(null)
    }
  }, [chapterId, setError, setGenerating, setPartial])

  return {
    generating,
    setGenerating,
    partial,
    setPartial,
    error,
    setError,
    generate,
    cancelGeneration,
    resetGeneration,
  }
}
