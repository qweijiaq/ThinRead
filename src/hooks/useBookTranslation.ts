import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  BookTranslationInfo,
  BookTranslationOptions,
  BookTranslationProgress,
} from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'

import type { ToastState } from './useToast.js'

export interface BookTranslationState {
  info: BookTranslationInfo | null
  running: boolean
  progress: BookTranslationProgress | null
  refresh(): Promise<void>
  translateBook(options?: BookTranslationOptions): Promise<void>
}

/**
 * 整本翻译状态：只在书以外文为主时提供入口，进度和完成状态跟任务中心共用同一条主进程任务。
 */
export function useBookTranslation(
  bookId: string | null,
  notify: (toast: ToastState) => void,
): BookTranslationState {
  const [info, setInfo] = useState<BookTranslationInfo | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<BookTranslationProgress | null>(null)
  const bookIdRef = useRef(bookId)
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步。
  useEffect(() => {
    bookIdRef.current = bookId
  })

  const refresh = useCallback(async () => {
    if (!bookId) {
      setInfo(null)
      return
    }
    try {
      const next = await bridge.getBookTranslationInfo(bookId)
      if (bookIdRef.current === bookId) setInfo(next)
    } catch {
      // 翻译状态只影响入口显示；读取失败时保持上一次结果。
    }
  }, [bookId])

  /**
   * 切书 / 重新挂载时不能只把 `running` 清零：后台的整本翻译任务与这个 hook 的生命周期无关，
   * 清成 false 会让入口按钮解禁，用户再点一次会 abort 掉旧任务从头重跑（重复烧 AI 额度）；
   * 反过来，若 `book:translation:done` 因监听器注销而错过，界面上会永久卡在「翻译中」。
   * 因此这里用主进程的任务快照对账，而不是相信本地状态。
   */
  useEffect(() => {
    setInfo(null)
    setRunning(false)
    setProgress(null)
    void refresh()
    if (!bookId) return
    let cancelled = false
    void (async () => {
      try {
        const tasks = await bridge.listBackgroundTasks()
        if (cancelled || bookIdRef.current !== bookId) return
        const task = tasks.find(
          (item) => item.kind === 'translate' && item.bookId === bookId && item.status === 'running',
        )
        if (!task) return
        setRunning(true)
        setProgress({
          bookId,
          title: task.targets[0]?.title ?? '',
          done: task.done,
          total: task.total,
          translated: task.done,
        })
      } catch {
        // 任务列表读不到时保持「未运行」，用户仍可重新发起翻译。
      }
    })()
    return () => {
      cancelled = true
    }
  }, [bookId, refresh])

  useEffect(() => {
    if (!bookId) return
    const offProgress = bridge.onBookTranslationProgress((event) => {
      if (event.bookId !== bookId) return
      setRunning(true)
      setProgress(event)
      setInfo((current) => (current ? { ...current, translated: event.translated } : current))
    })
    const offDone = bridge.onBookTranslationDone((event) => {
      if (event.bookId !== bookId) return
      setRunning(false)
      setProgress(null)
      void refresh()
      if (event.error) {
        notify({ kind: 'error', text: event.error })
      } else if (!event.cancelled && Array.isArray(event.failed) && event.failed.length > 0) {
        // `failed` 在类型上是必填数组，但这是跨进程载荷：旧版本主进程或异常分支缺字段时，
        // 直接读 `.length` 会抛 TypeError，把「有章节失败」的提示连同后面的逻辑一起吞掉。
        notify({
          kind: 'error',
          text: `${t('全书翻译有')} ${event.failed.length} ${t('章失败，可在任务中心继续重试。')}`,
        })
      }
    })
    // 单章翻译或全书翻译完成一章后，都刷新入口上的「还可翻译 N 章」。
    const offChapter = bridge.onChapterTranslated(() => {
      void refresh()
    })
    return () => {
      offProgress()
      offDone()
      offChapter()
    }
  }, [bookId, notify, refresh])

  const translateBook = useCallback(
    async (options?: BookTranslationOptions) => {
      if (!bookId) return
      setRunning(true)
      setProgress(null)
      try {
        await bridge.translateBook(bookId, options)
      } catch (error) {
        setRunning(false)
        const message = messageOf(error)
        notify({ kind: 'error', text: message })
      }
    },
    [bookId, notify],
  )

  return { info, running, progress, refresh, translateBook }
}
