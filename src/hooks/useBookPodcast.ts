import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { LabArtifact, PodcastBookDoneEvent, PodcastBookProgressEvent } from '../../shared/types.js'
import { parseArtifactMeta } from '../lib/lab-artifacts.js'
import { t } from '../lib/i18n.js'
import { reportRendererError } from '../lib/report-error.js'

/** 整本播客脚本的一集（章节 = 一集）。 */
export interface PodcastScriptEpisode {
  chapterId: string
  artifactId: string
  title: string
  text: string
  createdAt: string
}

/**
 * 从播客 artifact 列表整理出「每章最新一版」的整本书选集。
 *
 * artifact 的 `scope` 是 `chapter:<id>`（lab-scope 的 chapter 粒度），标题优先取
 * meta.label（生成时写入的章节名），退回 artifact.title。按 scope 去重保留最新一条，
 * 再按生成时间升序排列——章节顺序即生成顺序的近似，阅读器侧可用章节列表再校正。
 */
export function groupPodcastEpisodes(artifacts: LabArtifact[]): PodcastScriptEpisode[] {
  const latest = new Map<string, LabArtifact>()
  for (const artifact of artifacts) {
    if (!artifact.scope.startsWith('chapter:')) continue
    const chapterId = artifact.scope.slice('chapter:'.length)
    if (!chapterId || chapterId === 'none') continue
    const current = latest.get(chapterId)
    if (!current || artifact.createdAt > current.createdAt) latest.set(chapterId, artifact)
  }
  return [...latest.entries()]
    .map(([chapterId, artifact]) => ({
      chapterId,
      artifactId: artifact.id,
      title: parseArtifactMeta(artifact).label || artifact.title,
      text: artifact.content,
      createdAt: artifact.createdAt,
    }))
    .sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0))
}

/**
 * 整本播客化的确认弹窗预算数字。
 *
 * token 口径刻意与 `GenerationPreflight` 一致（1 字 ≈ 1.35 token、每请求约 1.8k 固定
 * prompt、输出取输入的 0.6 倍）：那边是单章预检，这里是「章数 × 单章均价档」，两处系数
 * 不同会让任务中心与预检弹窗对同一次生成给出互相矛盾的金额。`GenerationPreflight` 的
 * 常量未导出，这里带注释复刻并注明同源，改动需两边同步。
 */
const TOKEN_PER_CHAR = 1.35
const PROMPT_TOKEN_OVERHEAD = 1_800
const OUTPUT_TOKEN_RATIO = 0.6

export interface BookPodcastEstimate {
  tokens: number
  /** 无法估价（未填价格/本地模型/只填一侧）时为 null，UI 显示「无法估算」。 */
  cost: number | null
}

/** 估算整本书播客化的请求数量与成本。 */
export function bookPodcastEstimate(input: {
  chapterCount: number
  totalChars: number
  pricing?: { inputPerMTokens: number; outputPerMTokens: number } | null
}): BookPodcastEstimate {
  const chapters = Math.max(0, Math.floor(input.chapterCount))
  const charsPerChapter = chapters > 0 ? input.totalChars / chapters : 0
  const inputTokens = Math.ceil(charsPerChapter * TOKEN_PER_CHAR + PROMPT_TOKEN_OVERHEAD)
  const outputTokens = Math.ceil(Math.max(1, charsPerChapter) * OUTPUT_TOKEN_RATIO)
  const tokens = chapters * (inputTokens + outputTokens)
  const price = input.pricing
  if (!price) return { tokens, cost: null }
  const { inputPerMTokens, outputPerMTokens } = price
  if (
    !Number.isFinite(inputPerMTokens) ||
    !Number.isFinite(outputPerMTokens) ||
    inputPerMTokens <= 0 ||
    outputPerMTokens <= 0
  ) {
    // 全 0 视作本地/免费，其余缺侧不猜金额（与 preflight 的 partial/unknown 口径一致）。
    if (inputPerMTokens === 0 && outputPerMTokens === 0) return { tokens, cost: 0 }
    return { tokens, cost: null }
  }
  const perChapter = (inputTokens * inputPerMTokens + outputTokens * outputPerMTokens) / 1_000_000
  return { tokens, cost: chapters * perChapter }
}

export interface BookPodcastRunState {
  running: boolean
  runId: string | null
  done: number
  total: number
  currentTitle: string
  error: string | null
  lastDone: PodcastBookDoneEvent | null
}

/**
 * 整本书播客化的渲染层接线：启动/取消主进程队列、订阅进度事件、把 done 结果交还宿主。
 * 任务中心里的持久任务行由 `useTasks` 订阅同一组事件生成，这里只管发起方的按钮态。
 */
export function useBookPodcast(options: {
  notify?(toast: { kind: 'info' | 'error'; text: string }): void
  onDone?(event: PodcastBookDoneEvent): void
}): BookPodcastRunState & {
  start(bookId: string, mode: 'script' | 'script-audio', refresh?: boolean): Promise<boolean>
  cancel(): Promise<void>
} {
  const [state, setState] = useState<BookPodcastRunState>({
    running: false,
    runId: null,
    done: 0,
    total: 0,
    currentTitle: '',
    error: null,
    lastDone: null,
  })
  const doneHandlerRef = useRef(options.onDone)
  // 渲染期不写 ref：提交后再同步，避免并发渲染丢弃时留下未提交的回调。
  useEffect(() => {
    doneHandlerRef.current = options.onDone
  })

  useEffect(() => {
    const offProgress = bridge.onBookPodcastProgress((event: PodcastBookProgressEvent) => {
      setState((current) =>
        current.runId !== event.runId
          ? current
          : { ...current, running: true, done: event.done, total: event.total, currentTitle: event.chapterTitle },
      )
    })
    const offDone = bridge.onBookPodcastDone((event: PodcastBookDoneEvent) => {
      setState((current) => (current.runId !== event.runId ? current : { ...current, running: false, lastDone: event }))
      if (event.cancelled) options.notify?.({ kind: 'info', text: t('整本播客已取消，已完成的集保留。') })
      else if (event.failures.length > 0)
        options.notify?.({
          kind: 'error',
          text: t('整本播客已完成，但有 {n} 集失败。').replace('{n}', String(event.failures.length)),
        })
      else options.notify?.({ kind: 'info', text: `${t('整本播客已完成')} · ${event.episodes.length} ${t('集')}` })
      doneHandlerRef.current?.(event)
    })
    return () => {
      offProgress()
      offDone()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const start = useCallback(
    async (bookId: string, mode: 'script' | 'script-audio', refresh = false) => {
      setState((current) => ({ ...current, running: true, error: null, done: 0, total: 0, currentTitle: '' }))
      try {
        const started = await bridge.startBookPodcast({ bookId, mode, refresh })
        setState((current) => ({ ...current, runId: started.runId, total: started.total }))
        return true
      } catch (err) {
        reportRendererError('podcast-book-start', err)
        const message = err instanceof Error ? err.message : String(err)
        setState((current) => ({ ...current, running: false, error: message }))
        options.notify?.({ kind: 'error', text: message })
        return false
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [options.notify],
  )

  const cancel = useCallback(async () => {
    const runId = state.runId
    if (!runId) return
    try {
      await bridge.cancelBookPodcast(runId)
    } catch (err) {
      reportRendererError('podcast-book-cancel', err)
    }
  }, [state.runId])

  return { ...state, start, cancel }
}
