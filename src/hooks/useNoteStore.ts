import { bridge } from '../lib/bridge.js'
import { useCallback, useRef, useState } from 'react'

import type { Note } from '../../shared/types.js'

export interface NoteStore {
  notes: Note[]
  allNotes: Note[]
  setNotes: React.Dispatch<React.SetStateAction<Note[]>>
  setAllNotes: React.Dispatch<React.SetStateAction<Note[]>>
  refreshNotes(bookId: string, chapterId: string | null): Promise<void>
  resetNotes(): void
  patchNote(updated: Note): void
}

/** 当前章节笔记 + 整本书笔记；生成/删除/恢复等流程共用这一份状态。 */
export function useNoteStore(): NoteStore {
  const [notes, setNotes] = useState<Note[]>([])
  const [allNotes, setAllNotes] = useState<Note[]>([])
  // 请求序号：快速切章时先发起的查询可能后返回，只有最新一次才允许写状态，
  // 否则旧章节的笔记会覆盖新章节（甚至覆盖刚生成的笔记）。
  const requestSeq = useRef(0)

  const refreshNotes = useCallback(async (bookId: string, chapterId: string | null) => {
    const seq = ++requestSeq.current
    const [chapterNotes, all] = await Promise.all([
      chapterId ? bridge.listNotes(bookId, chapterId) : Promise.resolve([]),
      bridge.listNotes(bookId),
    ])
    if (seq !== requestSeq.current) return
    setNotes(chapterNotes)
    setAllNotes(all)
  }, [])

  const resetNotes = useCallback(() => {
    // 清空时一并作废还在飞的查询，避免它回来后把笔记又写回空状态。
    requestSeq.current += 1
    setNotes([])
    setAllNotes([])
  }, [])

  /** 保存后只替换这一条，不再整本重新拉取。 */
  const patchNote = useCallback((updated: Note) => {
    setNotes((current) => current.map((note) => (note.id === updated.id ? updated : note)))
    setAllNotes((current) => current.map((note) => (note.id === updated.id ? updated : note)))
  }, [])

  return { notes, allNotes, setNotes, setAllNotes, refreshNotes, resetNotes, patchNote }
}
