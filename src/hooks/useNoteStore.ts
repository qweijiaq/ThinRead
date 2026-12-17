import { bridge } from '../lib/bridge.js'
import { useCallback, useRef, useState } from 'react'

import type { Note } from '../../shared/types.js'
import { reportRendererError } from '../lib/report-error.js'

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
  /**
   * `notes` 这一份数据当前属于哪一章。`patchNote` 要靠它判断「这条笔记该不该进 notes」——
   * `notes` 是「当前章节的笔记」，没有这份作用域信息就只能瞎猜。
   */
  const scopeRef = useRef<{ bookId: string | null; chapterId: string | null }>({
    bookId: null,
    chapterId: null,
  })

  /**
   * 重新拉取笔记。
   *
   * 这个 hook 的调用方并不统一（`useBookshelf.refreshBook`、`openChapter`、`useNoteActions`
   * 的各条写入路径），有的包了 try/catch、有的没有，所以失败不能往外抛——否则就是
   * unhandled rejection，用户看不到提示、界面还停在「章节换了但笔记还是上一章」。
   * 这里自己兜住：保留上一次成功的数据（读失败不代表笔记没了，清空反而像「笔记丢了」），
   * 并用 `reportRendererError` 落一条可诊断日志。
   */
  const refreshNotes = useCallback(async (bookId: string, chapterId: string | null) => {
    const seq = ++requestSeq.current
    try {
      const [chapterNotes, all] = await Promise.all([
        chapterId ? bridge.listNotes(bookId, chapterId) : Promise.resolve([]),
        bridge.listNotes(bookId),
      ])
      if (seq !== requestSeq.current) return
      scopeRef.current = { bookId, chapterId }
      setNotes(chapterNotes)
      setAllNotes(all)
    } catch (err) {
      if (seq !== requestSeq.current) return
      reportRendererError('notes-refresh', err)
    }
  }, [])

  const resetNotes = useCallback(() => {
    // 清空时一并作废还在飞的查询，避免它回来后把笔记又写回空状态。
    requestSeq.current += 1
    scopeRef.current = { bookId: null, chapterId: null }
    setNotes([])
    setAllNotes([])
  }, [])

  /**
   * 保存后只替换这一条，不再整本重新拉取。
   *
   * 两处修正：
   * 1) 列表里**找不到这条笔记时追加**，而不是静默丢弃。原来只做 `map`，新建笔记（
   *    `bridge.createNote` 成功但还没 `refreshNotes`）、撤销删除恢复的笔记都不在列表里，
   *    写回时就无声消失——用户以为「保存了但界面没变」；
   *    两侧用同一套 `upsert` 语义，不会再出现 `notes` 与 `allNotes` 分叉。
   * 2) `notes` 只收**当前章节**的笔记：超出当前章节的笔记只更新 `allNotes`
   *    （否则跨章保存会把别的章节的笔记插进当前章节列表）。
   */
  const patchNote = useCallback((updated: Note) => {
    /** 将更新后的笔记合并进列表，不存在时追加。 */
    const upsert = (current: Note[]): Note[] => {
      const index = current.findIndex((note) => note.id === updated.id)
      if (index === -1) return [updated, ...current]
      const next = current.slice()
      next[index] = updated
      return next
    }
    const scope = scopeRef.current
    setNotes((current) => (scope.chapterId && updated.chapterId !== scope.chapterId ? current : upsert(current)))
    setAllNotes(upsert)
  }, [])

  return { notes, allNotes, setNotes, setAllNotes, refreshNotes, resetNotes, patchNote }
}
