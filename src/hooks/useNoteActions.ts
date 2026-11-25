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

  const createNote = useCallback(
    async (draft: NoteDraft): Promise<Note> => {
      const created = await bridge.createNote(draft)
      if (book) await refreshNotes(book.id, chapter?.id ?? null)
      setFocusNote({ id: created.id, key: Date.now() })
      return created
    },
    [book, chapter?.id, refreshNotes, setFocusNote],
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
        await bridge.createNote({
          bookId: ownerId,
          chapterId: targetChapterId || null,
          kind: 'summary',
          title,
          content: markdown,
        })
        if (book?.id === ownerId && (!targetChapterId || chapter?.id === targetChapterId)) {
          await refreshNotes(ownerId, chapter?.id ?? null)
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
      await bridge.saveWeeklyReview({ week, title, content: markdown })
      notify({ kind: 'info', text: t('已存为本周复盘。') })
    },
    [book, books, chapter?.id, notify, refreshNotes],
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
      const updated = await bridge.updateNote(noteId, patch)
      patchNote(updated)
    },
    [patchNote],
  )

  const removeNote = useCallback(
    async (noteId: string) => {
      await bridge.deleteNote(noteId)
      if (book) await refreshNotes(book.id, chapter?.id ?? null)
      const deletedBookId = book?.id ?? null
      notify({
        kind: 'info',
        text: t('笔记已删除，可撤销。'),
        action: {
          label: t('撤销'),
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
    [book, chapter?.id, notify, refreshNotes, setAllNotes],
  )

  const expandNote = useCallback(
    async (noteId: string) => {
      const targetChapterId = chapter?.id ?? null
      setExpandingNoteId(noteId)
      try {
        const updated = await bridge.expandNote(noteId)
        setNotes((current) => current.map((note) => (note.id === noteId ? updated : note)))
        setAllNotes((current) => current.map((note) => (note.id === noteId ? updated : note)))
        // 延伸可能跑在别的章节上；只刷新这条笔记所属章节的报告，避免把计数加到当前章节上。
        if (targetChapterId) {
          const fresh = await bridge.getChapter(targetChapterId).catch(() => null)
          if (fresh) {
            setChapter((current) =>
              current && current.id === targetChapterId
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
    [chapter?.id, notify, setAllNotes, setChapter, setNotes],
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
