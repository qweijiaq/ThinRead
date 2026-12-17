import { useEffect, useState } from 'react'

import type { LibraryNote } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'

/**
 * 每日回顾条目：按本地日历日确定性地从全部笔记里挑一条，
 * 不随筛选与分页变化；首页与笔记库共用同一份逻辑。
 */
export function useDailyReviewNote(refreshKey?: unknown): LibraryNote | null {
  const [review, setReview] = useState<LibraryNote | null>(null)
  useEffect(() => {
    let active = true
    /** 加载相关数据。 */
    async function load(): Promise<void> {
      const { total: count } = await bridge.listLibraryNotesPage({ sort: 'created', limit: 1, offset: 0 })
      if (!count || !active) {
        if (active) setReview(null)
        return
      }
      const now = new Date()
      const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000
      const result = await bridge.listLibraryNotesPage({ sort: 'created', limit: 1, offset: day % count })
      if (active) setReview(result.items[0] ?? null)
    }
    void load().catch(() => {
      if (active) setReview(null)
    })
    return () => {
      active = false
    }
  }, [refreshKey])
  return review
}
