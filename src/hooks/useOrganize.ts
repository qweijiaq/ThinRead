import { bridge } from '../lib/bridge.js'
import { useCallback, useRef, useState } from 'react'

import type { ChapterFlag, ChapterSuggestion, ClassifyResult } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'

import type { ToastState } from './useToast.js'

interface OrganizeOptions {
  bookId: string | null
  refreshBook(bookId: string): Promise<void>
  notify(toast: ToastState): void
}

export interface OrganizeState {
  organizeOpen: boolean
  setOrganizeOpen: React.Dispatch<React.SetStateAction<boolean>>
  chapterTrashOpen: boolean
  setChapterTrashOpen: React.Dispatch<React.SetStateAction<boolean>>
  suggestions: ChapterSuggestion[]
  classifyMode: ClassifyResult['mode'] | null
  classifyError: string | null
  classifying: boolean
  openOrganize(): void
  classifyChaptersForBook(): Promise<void>
  applyChapterFlags(flags: ChapterFlag[]): Promise<void>
  deleteChapterList(chapterIds: string[]): Promise<void>
  /** 切书时清掉上一本的分类结果和整理面板。 */
  resetOrganize(): void
}

/** 整理目录：AI/本地规则分类、应用隐藏/删除标记，以及章节回收站入口。 */
export function useOrganize(options: OrganizeOptions): OrganizeState {
  const { bookId, refreshBook, notify } = options
  const [organizeOpen, setOrganizeOpen] = useState(false)
  const [chapterTrashOpen, setChapterTrashOpen] = useState(false)
  const [suggestions, setSuggestions] = useState<ChapterSuggestion[]>([])
  const [classifyMode, setClassifyMode] = useState<ClassifyResult['mode'] | null>(null)
  const [classifyError, setClassifyError] = useState<string | null>(null)
  const [classifying, setClassifying] = useState(false)
  // 分类请求序号 + 重入标记：连点会重复花 AI 调用，切书后旧结果还会写回当前面板
  // （应用标记时 IPC 只按 chapterId 提交，等于把标记打到另一本书上）。
  const classifySeq = useRef(0)
  const classifyRunning = useRef(false)

  const resetOrganize = useCallback(() => {
    // 作废还在飞的分类请求，避免上一本的建议被写进当前面板。
    classifySeq.current += 1
    classifyRunning.current = false
    setOrganizeOpen(false)
    // 章节回收站弹窗也要关：`chapters:trash-list` 是不带 bookId 的全局列表，
    // 换书后停在旧弹窗里对「上一本书的章节」做还原/彻底删除非常容易误操作。
    setChapterTrashOpen(false)
    setSuggestions([])
    setClassifyMode(null)
    setClassifyError(null)
    setClassifying(false)
  }, [])

  const openOrganize = useCallback(() => setOrganizeOpen(true), [])

  const classifyChaptersForBook = useCallback(async () => {
    if (!bookId || classifyRunning.current) return
    const seq = ++classifySeq.current
    classifyRunning.current = true
    setClassifying(true)
    setClassifyError(null)
    try {
      const result = await bridge.classifyChapters(bookId)
      if (seq !== classifySeq.current) return
      setSuggestions(result.suggestions)
      setClassifyMode(result.mode)
      setClassifyError(result.error ?? null)
    } catch (err) {
      if (seq !== classifySeq.current) return
      // 失败时必须把上一轮的结果一起清掉：否则面板会同时显示「分类失败」和上一轮
      // （甚至可能是上一本书的）章节建议，用户点「应用」就会把过期标记写进当前书。
      setSuggestions([])
      setClassifyMode(null)
      setClassifyError(messageOf(err))
    } finally {
      if (seq === classifySeq.current) {
        classifyRunning.current = false
        setClassifying(false)
      }
    }
  }, [bookId])

  const applyChapterFlags = useCallback(
    async (flags: ChapterFlag[]) => {
      if (!bookId) return
      try {
        await bridge.applyChapterFlags(flags)
        await refreshBook(bookId)
      } catch (err) {
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [bookId, notify, refreshBook],
  )

  const deleteChapterList = useCallback(
    async (chapterIds: string[]) => {
      if (!bookId) return
      try {
        await bridge.deleteChapters(chapterIds)
        await refreshBook(bookId)
      } catch (err) {
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [bookId, notify, refreshBook],
  )

  return {
    organizeOpen,
    setOrganizeOpen,
    chapterTrashOpen,
    setChapterTrashOpen,
    suggestions,
    classifyMode,
    classifyError,
    classifying,
    openOrganize,
    classifyChaptersForBook,
    applyChapterFlags,
    deleteChapterList,
    resetOrganize,
  }
}
