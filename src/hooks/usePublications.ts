import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { ContentSeries, Publication, PublicationDraft, PublicationPatch } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { reportRendererError } from '../lib/report-error.js'

/**
 * 发表台账（发表追踪）的渲染层状态。
 *
 * 一次拉全库台账 + 全库连载设定，而不是「每条内容各查一次」：内容库列表一页就有 30 条，
 * 逐条查询会在翻页/筛选时打出 30 个 IPC 往返，而这两张表本机规模本来就小（有主进程侧的 LIMIT 兜底）。
 * 派生出来的 `byContent` / `bySeries` 用 Map 缓存，列表渲染时是 O(1) 查表。
 *
 * 组件卸载或 StrictMode 的「挂载—卸载—重挂载」用 `aliveRef` + `requestRef` 双重保护：
 * 旧一轮的回调不能给已经卸载的组件 setState，也不能把新一轮刷新掉的数据盖回去。
 */
export interface PublicationsState {
  loading: boolean
  error: string | null
  publications: Publication[]
  series: ContentSeries[]
  byContent: Map<string, Publication[]>
  seriesByContent: Map<string, ContentSeries>
  refresh(): void
  /** 记录一次发表；返回新记录，调用方拿它的 id 做「撤销」。 */
  record(draft: PublicationDraft): Promise<Publication | null>
  editPublication(id: string, patch: PublicationPatch): Promise<Publication | null>
  removePublication(id: string): Promise<boolean>
  setSeries(contentId: string, seriesNo: number | null, seriesDate: string | null): Promise<ContentSeries | null>
}

/** 封装发表相关的状态与副作用。 */
export function usePublications(enabled = true): PublicationsState {
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState<string | null>(null)
  const [publications, setPublications] = useState<Publication[]>([])
  const [series, setSeries] = useState<ContentSeries[]>([])
  const [tick, setTick] = useState(0)
  const aliveRef = useRef(true)
  /** 刷新序号：并发刷新时只接受最新一轮的结果，旧请求回来不能盖掉新数据。 */
  const requestRef = useRef(0)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    const request = ++requestRef.current
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const [nextPublications, nextSeries] = await Promise.all([
          bridge.listPublications(),
          bridge.listContentSeries(),
        ])
        if (cancelled || request !== requestRef.current || !aliveRef.current) return
        setPublications(nextPublications)
        setSeries(nextSeries)
        setError(null)
      } catch (err) {
        if (cancelled || request !== requestRef.current || !aliveRef.current) return
        // 台账读失败要看得见：徽标全空会被当成「还没发表过」，那是会误导决策的静默失败。
        setPublications([])
        setSeries([])
        setError(messageOf(err))
      } finally {
        if (!cancelled && request === requestRef.current && aliveRef.current) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, tick])

  const refresh = useCallback(() => setTick((value) => value + 1), [])

  const byContent = useMemo(() => {
    const map = new Map<string, Publication[]>()
    for (const item of publications) {
      const list = map.get(item.contentId)
      if (list) list.push(item)
      else map.set(item.contentId, [item])
    }
    return map
  }, [publications])

  const seriesByContent = useMemo(() => {
    const map = new Map<string, ContentSeries>()
    for (const item of series) map.set(item.contentId, item)
    return map
  }, [series])

  const record = useCallback(async (draft: PublicationDraft): Promise<Publication | null> => {
    try {
      const created = await bridge.createPublication(draft)
      if (!aliveRef.current) return created
      setPublications((current) =>
        current.some((item) => item.id === created.id) ? current : [created, ...current],
      )
      setError(null)
      return created
    } catch (err) {
      if (aliveRef.current) setError(messageOf(err))
      return null
    }
  }, [])

  const editPublication = useCallback(
    async (id: string, patch: PublicationPatch): Promise<Publication | null> => {
      try {
        const next = await bridge.updatePublication(id, patch)
        if (!aliveRef.current) return next
        setPublications((current) => current.map((item) => (item.id === id ? next : item)))
        setError(null)
        return next
      } catch (err) {
        if (aliveRef.current) setError(messageOf(err))
        return null
      }
    },
    [],
  )

  const removePublication = useCallback(async (id: string): Promise<boolean> => {
    try {
      await bridge.deletePublication(id)
      if (aliveRef.current) {
        setPublications((current) => current.filter((item) => item.id !== id))
        setError(null)
      }
      return true
    } catch (err) {
      if (aliveRef.current) setError(messageOf(err))
      return false
    }
  }, [])

  const setSeriesFor = useCallback(
    async (contentId: string, seriesNo: number | null, seriesDate: string | null): Promise<ContentSeries | null> => {
      try {
        const next = await bridge.setContentSeries(contentId, seriesNo, seriesDate)
        if (!aliveRef.current) return next
        setSeries((current) => {
          const rest = current.filter((item) => item.contentId !== contentId)
          // 全空 = 取消连载：不写回列表，否则这条内容会继续显示「连载」徽标。
          if (next.seriesNo === null && next.seriesDate === null) return rest
          return rest.some((item) => item.contentId === next.contentId)
            ? rest.map((item) => (item.contentId === next.contentId ? next : item))
            : [...rest, next]
        })
        setError(null)
        return next
      } catch (err) {
        if (aliveRef.current) setError(messageOf(err))
        return null
      }
    },
    [],
  )

  return {
    loading,
    error,
    publications,
    series,
    byContent,
    seriesByContent,
    refresh,
    record,
    editPublication,
    removePublication,
    setSeries: setSeriesFor,
  }
}

/**
 * 把「刚导出的一份东西」对应到内容库里的某条内容，供导出流程挂发表记录区使用。
 *
 * 导出面板手里只有书名 / 章节 id / 标题，没有内容 id；这里按「章节 → 书」的顺序找最近一条内容，
 * 找不到就返回 null（调用方据此不显示记录区，而不是凭空造一条台账）。
 */
export async function resolvePublicationAnchor(input: {
  chapterId?: string | null
  bookId?: string | null
}): Promise<string | null> {
  try {
    if (input.chapterId) {
      const rows = await bridge.listContent({ chapterId: input.chapterId, limit: 1 })
      if (rows[0]) return rows[0].id
    }
    if (input.bookId) {
      const rows = await bridge.listContent({ bookId: input.bookId, kind: 'compose', limit: 1 })
      if (rows[0]) return rows[0].id
    }
    return null
  } catch (error) {
    // 锚点解析失败只是「这次没有地方记台账」，不该让导出流程报错，但也不能静默吞掉。
    reportRendererError('publish-anchor', error instanceof Error ? error : new Error(String(error)))
    return null
  }
}
