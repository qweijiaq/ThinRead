import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useState } from 'react'

import type { ChapterContent } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { reportRendererError } from '../lib/report-error.js'

import type { ToastState } from './useToast.js'

/**
 * 「用户主动取消」的文案判定。
 *
 * 主进程在 aborted 分支下发的是中文 `翻译已取消`（electron/ipc.ts），provider 侧
 * 也可能是 `请求已中断`。原先的 `/abort|cancel/i` 完全匹配不到中文，用户点了取消
 * 反而会看到红色错误条；而它又会误吞「Cancelled by upstream」这类真实错误。
 * 这里只认「整条消息就是在说用户取消」，并要求英文形式是完整短句（可带 by user/client），
 * 从而不吞掉带上下文的真实错误。理想方案是让事件带结构化 `cancelled` 标记（需改 electron）。
 */
const USER_CANCELLED =
  /^\s*(?:翻译已取消|已取消|请求已中断|已中断|(?:request\s+)?(?:cancell?ed|aborted)(?:\s+by\s+(?:user|client))?)\s*[.。]?\s*$/i

interface TranslationOptions {
  chapter: ChapterContent | null
  setChapter(updater: (current: ChapterContent | null) => ChapterContent | null): void
  notify(toast: ToastState): void
}

export interface TranslationState {
  translating: boolean
  showTranslation: boolean
  progress: { done: number; total: number } | null
  error: string | null
  hasTranslation: boolean
  toggle(): void
  retranslate(): Promise<void>
  cancel(): Promise<void>
}

/** 单章 AI 翻译：后台任务、切章重连，以及在原文/译文之间切换。 */
export function useTranslation(options: TranslationOptions): TranslationState {
  const { chapter, setChapter, notify } = options
  const chapterId = chapter?.id ?? null
  const [translating, setTranslating] = useState(false)
  const [showTranslation, setShowTranslation] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setShowTranslation(false)
    setTranslating(false)
    setProgress(null)
    setError(null)
    if (!chapterId) return
    let cancelled = false
    void bridge
      .getChapterAiJobs(chapterId)
      .then((jobs) => {
        if (cancelled) return
        const job = jobs.translate
        if (job?.status === 'running') {
          setTranslating(true)
          setProgress(job.total > 0 ? { done: job.done, total: job.total } : null)
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        // 重连查询失败不能静默：切回一个正在后台翻译的章节时，面板既没有「翻译中」也没有
        // 任何错误提示，用户会以为「翻译凭空消失」。这里不写 `error`（一次读失败不等于翻译
        // 失败，后续进度事件会把面板接回来），只落一条可诊断日志。
        reportRendererError('translation-reconnect', err)
      })
    return () => {
      cancelled = true
    }
  }, [chapterId])

  useEffect(() => {
    if (!chapterId) return
    const offProgress = bridge.onChapterTranslationProgress((event) => {
      if (event.chapterId !== chapterId) return
      setTranslating(true)
      setError(null)
      setProgress({ done: event.done, total: event.total })
    })
    const offDone = bridge.onChapterTranslated((event) => {
      if (event.chapterId !== chapterId) return
      setTranslating(false)
      setProgress(null)
      setError(null)
      setShowTranslation(true)
      setChapter((current) =>
        current && current.id === event.chapterId
          ? {
              ...current,
              translatedText: event.text,
              // 以事件为准覆盖：`event.html || 旧值` 会把「新译文文本 + 旧译文 HTML」混在一起，
              // 而 Reader 优先渲染 translatedHtml，用户看到的仍是上一轮译文。
              translatedHtml: event.html.trim()
                ? event.html
                : event.text.trim()
                  ? '' // 只有纯文本译文：清掉旧 HTML，让 Reader 回退到 translatedText
                  : current.translatedHtml, // 本次没有译文内容，保留上一轮
              translatedAt: event.translatedAt,
            }
          : current,
      )
    })
    const offError = bridge.onChapterTranslationError((event) => {
      if (event.chapterId !== chapterId) return
      setTranslating(false)
      setProgress(null)
      const message = event.message
      if (USER_CANCELLED.test(message)) {
        // 用户主动取消不是错误：清掉可能残留的错误文案，不再弹红色提示。
        setError(null)
        return
      }
      setError(message)
      notify({ kind: 'error', text: message })
    })
    return () => {
      offProgress()
      offDone()
      offError()
    }
  }, [chapterId, notify, setChapter])

  // 取消翻译后主进程不会再发 chapter:translation:error，也不会再发进度事件；
  // 只靠上面两个回调的话 translating/progress 会永久卡在「翻译中」，这里按任务状态兜底。
  useEffect(() => {
    if (!chapterId) return
    const off = bridge.onAiJobUpdate((job) => {
      if (job.kind !== 'translate' || job.chapterId !== chapterId) return
      if (job.status === 'running') return
      setTranslating(false)
      setProgress(null)
    })
    return () => off()
  }, [chapterId])

  const hasTranslation = Boolean(chapter?.translatedHtml?.trim() || chapter?.translatedText?.trim())

  const translate = useCallback(
    async (force = false) => {
      if (!chapterId) return
      if (!force && (chapter?.translatedHtml?.trim() || chapter?.translatedText?.trim())) {
        setShowTranslation(true)
        return
      }
      setTranslating(true)
      setError(null)
      setProgress(null)
      try {
        await bridge.translateChapter(chapterId, force ? { force: true } : undefined)
      } catch (err) {
        setTranslating(false)
        setError(messageOf(err))
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [chapter?.translatedHtml, chapter?.translatedText, chapterId, notify],
  )

  const toggle = useCallback(() => {
    if (hasTranslation) setShowTranslation((value) => !value)
    else void translate()
  }, [hasTranslation, translate])

  const retranslate = useCallback(() => translate(true), [translate])

  const cancel = useCallback(async () => {
    if (!chapterId) return
    try {
      await bridge.cancelTranslation({ chapterId })
    } catch (err) {
      // 取消失败也要放开界面，否则用户再也点不了重试。
      notify({ kind: 'error', text: messageOf(err) })
    } finally {
      setTranslating(false)
      setProgress(null)
    }
  }, [chapterId, notify])

  return { translating, showTranslation, progress, error, hasTranslation, toggle, retranslate, cancel }
}
