import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { BookSummary, ChapterContent, Note, NoteDraft, NotePatch } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'
import { isoWeekLabel } from '../lib/week.js'

import type { ToastState } from './useToast.js'

interface NoteActionsOptions {
  book: BookSummary | null
  chapter: ChapterContent | null
  books: BookSummary[]
  marginQuote: string | null
  refreshNotes(bookId: string, chapterId: string | null): Promise<void>
  patchNote(note: Note): void
  setNotes: React.Dispatch<React.SetStateAction<Note[]>>
  setAllNotes: React.Dispatch<React.SetStateAction<Note[]>>
  setChapter: React.Dispatch<React.SetStateAction<ChapterContent | null>>
  setFocusNote: React.Dispatch<React.SetStateAction<{ id: string; key: number } | null>>
  notify(toast: ToastState): void
}

/** 保存工作台/章节报告时的显式意图；不传时按标题猜（只读，不覆盖已有复盘）。 */
export interface SaveReportOptions {
  kind?: 'note' | 'weekly-review'
  /** 补写往期复盘时显式指定 ISO 周次（例如 2026-W45）。 */
  week?: string
}

export interface NoteActions {
  expandingNoteId: string | null
  setExpandingNoteId: React.Dispatch<React.SetStateAction<string | null>>
  createNote(draft: NoteDraft): Promise<Note>
  saveTutorNote(title: string, content: string): Promise<void>
  saveLabReport(
    title: string,
    markdown: string,
    targetBookId: string,
    targetChapterId: string,
    options?: SaveReportOptions,
  ): Promise<void>
  saveMarginNote(markdown: string): Promise<void>
  updateNote(noteId: string, patch: NotePatch): Promise<void>
  removeNote(noteId: string): Promise<void>
  expandNote(noteId: string): Promise<void>
}

/** 笔记的创建、保存、删除撤销和「继续延伸」。 */
export function useNoteActions(options: NoteActionsOptions): NoteActions {
  const {
    book,
    chapter,
    books,
    marginQuote,
    refreshNotes,
    patchNote,
    setNotes,
    setAllNotes,
    setChapter,
    setFocusNote,
    notify,
  } = options
  const [expandingNoteId, setExpandingNoteId] = useState<string | null>(null)
  // 撤销回调可能比“翻章”晚很久才被点：用 ref 读当前书/章节，避免把旧章节的笔记写回新章节。
  const currentRef = useRef({ bookId: book?.id ?? null, chapterId: chapter?.id ?? null })
  useEffect(() => {
    currentRef.current = { bookId: book?.id ?? null, chapterId: chapter?.id ?? null }
  }, [book?.id, chapter?.id])
  // 强制重触发的聚焦 key 用自增计数而不是 Date.now()：同一毫秒内连续创建/定位笔记会撞值，
  // NoteCard 按依赖比较不到变化，自动进入编辑静默失效。
  const focusKeyRef = useRef(0)

  /**
   * 统一的写入失败处理：提示用户 + 保留原始错误继续抛出。
   * 这里不能吞掉异常——调用方需要知道保存失败（`NotesPanel.addNote` 之类并没有 try/catch，
   * 吞掉的话用户点了「保存」既没有成功也没有失败反馈，编辑内容还可能丢）。
   */
  const fail = useCallback(
    (err: unknown): never => {
      notify({ kind: 'error', text: messageOf(err) })
      throw err
    },
    [notify],
  )

  /** 笔记写进了**别的章节**时，只刷新整本书的列表：`notes` 属于当前章节，不能被目标章节覆盖。 */
  const refreshAllNotesOnly = useCallback(
    async (bookId: string) => {
      try {
        const all = await bridge.listNotes(bookId)
        // await 期间可能已经切书：此时这份数据属于上一本书，不能写进当前视图。
        if (currentRef.current.bookId !== bookId) return
        setAllNotes(all)
      } catch (err) {
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [notify, setAllNotes],
  )

  const createNote = useCallback(
    async (draft: NoteDraft): Promise<Note> => {
      const created = await bridge.createNote(draft).catch(fail)
      // 刷新要以 `draft` 为准：调用方可能提交的是别的书/章节（边注、跨书入口）。
      // 用当前 book/chapter 刷新会让这条新笔记不出现在任何列表里，用户以为「没保存上」。
      const now = currentRef.current
      if (now.bookId && now.bookId === draft.bookId) {
        if (!draft.chapterId || now.chapterId === draft.chapterId) {
          await refreshNotes(now.bookId, now.chapterId)
        } else {
          await refreshAllNotesOnly(now.bookId)
        }
      }
      setFocusNote({ id: created.id, key: ++focusKeyRef.current })
      return created
    },
    [fail, refreshAllNotesOnly, refreshNotes, setFocusNote],
  )

  const saveTutorNote = useCallback(
    async (title: string, content: string) => {
      if (!book || !chapter) throw new Error(t('先打开一章。'))
      await createNote({ bookId: book.id, chapterId: chapter.id, kind: 'thought', title, content })
    },
    [book, chapter, createNote],
  )

  const saveLabReport = useCallback(
    async (
      title: string,
      markdown: string,
      targetBookId: string,
      targetChapterId: string,
      options: SaveReportOptions = {},
    ) => {
      // 只有调用方显式声明 kind='weekly-review' 才算“我要更新周复盘”；
      // 标题里恰好含「每周复盘」的报告按普通笔记处理，避免 saveWeeklyReview 的
      // ON CONFLICT(week) DO UPDATE 静默覆盖本周已有复盘。
      const explicitWeekly = options.kind === 'weekly-review'
      const guessedWeekly =
        options.kind === undefined ? /每周复盘|Weekly review/i.test(title) : explicitWeekly
      const week = options.week?.trim() || isoWeekLabel()
      const ownerId = targetBookId || book?.id || books[0]?.id
      if (!ownerId && !guessedWeekly) throw new Error(t('还没有导入书。'))

      // 先落笔记（不会破坏任何已有数据），再考虑写周复盘，避免第二次写入失败留下半提交状态。
      if (ownerId) {
        await bridge
          .createNote({
            bookId: ownerId,
            chapterId: targetChapterId || null,
            kind: 'summary',
            title,
            content: markdown,
          })
          .catch(fail)
        // 「整本书的笔记」必须刷到：之前只要目标章节不是当前章节就整段跳过，
        // 结果这条笔记既不在 `notes`（当前章）也不在 `allNotes`（整本书），切到笔记库就看不到。
        if (book?.id === ownerId) {
          if (!targetChapterId || chapter?.id === targetChapterId) {
            await refreshNotes(ownerId, chapter?.id ?? null)
          } else {
            await refreshAllNotesOnly(ownerId)
          }
        }
      }
      if (!guessedWeekly) {
        notify({ kind: 'info', text: t('已存为笔记。') })
        return
      }
      if (!explicitWeekly) {
        // 按标题猜出来的周复盘不覆盖已有记录：本周已有复盘时只保留这次的笔记。
        const existing = await bridge.listWeeklyReviews().catch(() => [])
        if (existing.some((item) => item.week === week)) {
          notify({ kind: 'info', text: t('本周已有复盘，这次报告已存为笔记，没有覆盖原复盘。') })
          return
        }
      }
      await bridge.saveWeeklyReview({ week, title, content: markdown }).catch(fail)
      notify({ kind: 'info', text: t('已存为本周复盘。') })
    },
    [book, books, chapter?.id, fail, notify, refreshAllNotesOnly, refreshNotes],
  )

  const saveMarginNote = useCallback(
    async (markdown: string) => {
      if (!chapter || !marginQuote) throw new Error(t('先选中一段原文。'))
      await createNote({
        bookId: chapter.bookId,
        chapterId: chapter.id,
        kind: 'thought',
        title: `${t('AI 边注')} · ${marginQuote.slice(0, 16)}`,
        content: markdown,
        quote: marginQuote,
      })
      notify({ kind: 'info', text: t('边注已保存。') })
    },
    [chapter, createNote, marginQuote, notify],
  )

  const updateNote = useCallback(
    async (noteId: string, patch: NotePatch) => {
      // 只回填这一条笔记，避免每次保存都把整本书的笔记重新拉一遍并重建卡片。
      const updated = await bridge.updateNote(noteId, patch).catch(fail)
      patchNote(updated)
    },
    [fail, patchNote],
  )

  const removeNote = useCallback(
    async (noteId: string) => {
      await bridge.deleteNote(noteId).catch(fail)
      // 先在本地摘掉这一条：`book` 为 null（库/全局笔记入口删除）时下面不会刷新，
      // 列表里就会留下「删不掉的笔记」，再点一次还会重复弹撤销提示。
      setNotes((current) => current.filter((note) => note.id !== noteId))
      setAllNotes((current) => current.filter((note) => note.id !== noteId))
      // 用 ref 里的当前书/章节：await 期间用户可能已经切书，闭包里的旧值会把别的书的数据写进当前视图。
      const nowAtDelete = currentRef.current
      const deletedBookId = nowAtDelete.bookId
      if (nowAtDelete.bookId) await refreshNotes(nowAtDelete.bookId, nowAtDelete.chapterId)
      notify({
        kind: 'info',
        text: t('笔记已删除，可撤销。'),
        action: {
          label: t('撤销'),
          /** 处理点击事件。 */
          onClick: () => {
            void bridge
              .restoreNote(noteId)
              .then((restored) => {
                if (!restored) throw new Error(t('笔记所在的书或章节已经不存在，无法恢复。'))
                const now = currentRef.current
                if (now.bookId && now.bookId === deletedBookId) {
                  // 还停在同一本书：按当前章节重新取，绝不会把删除时那章的列表写回。
                  return refreshNotes(now.bookId, now.chapterId)
                }
                // 已经翻到别的书：只把恢复出来的这条插回本地列表，不覆盖当前章节。
                setAllNotes((current) =>
                  current.some((note) => note.id === restored.id) ? current : [restored, ...current],
                )
                return undefined
              })
              .then(() => notify({ kind: 'info', text: t('笔记已恢复。') }))
              .catch((err: unknown) => notify({ kind: 'error', text: messageOf(err) }))
          },
        },
      })
    },
    [fail, notify, refreshNotes, setAllNotes, setNotes],
  )

  const expandNote = useCallback(
    async (noteId: string) => {
      setExpandingNoteId(noteId)
      try {
        const updated = await bridge.expandNote(noteId)
        // 走 useNoteStore.patchNote：它是「按作用域更新一条笔记」的唯一实现（缺则补、跨章不进
        // 当前章节列表）。原来这里手抄了一遍 map，两边一旦不同步就会出现「延伸后当前章节列表
        // 里多了一条别的章节的笔记」。
        patchNote(updated)
        // 延伸可能跑在别的章节上。判定要用**这条笔记自己的** chapterId（返回值里有），
        // 之前用的是当前打开章节，跨章时会白打一次 IPC，还把计数刷到不相干的章节上。
        const ownerChapterId = updated.chapterId ?? null
        if (ownerChapterId && ownerChapterId === currentRef.current.chapterId) {
          const fresh = await bridge.getChapter(ownerChapterId).catch(() => null)
          if (fresh) {
            setChapter((current) =>
              current && current.id === ownerChapterId
                ? { ...current, noteReport: fresh.noteReport }
                : current,
            )
          }
        }
      } catch (err) {
        notify({ kind: 'error', text: messageOf(err) })
      } finally {
        setExpandingNoteId(null)
      }
    },
    [notify, patchNote, setChapter],
  )

  return {
    expandingNoteId,
    setExpandingNoteId,
    createNote,
    saveTutorNote,
    saveLabReport,
    saveMarginNote,
    updateNote,
    removeNote,
    expandNote,
  }
}
