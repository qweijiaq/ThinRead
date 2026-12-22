import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { BookSummary, ChapterContent, ChapterMeta, Note, ReaderMarkStyle } from '../../shared/types.js'
import type { BookmarkDraft, BookmarkView } from '../lib/bookmarks.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'

import type { ToastState } from './useToast.js'

type SideTab = 'notes' | 'chat' | 'feynman' | 'format'

interface ReaderSessionOptions {
  book: BookSummary | null
  chapter: ChapterContent | null
  chapters: ChapterMeta[]
  notes: Note[]
  setReaderMarks: React.Dispatch<React.SetStateAction<import('../../shared/types.js').ReaderMark[]>>
  /** 返回 false 表示章节加载失败（已由 useBookshelf 提示过）。 */
  openChapter(bookId: string, meta: ChapterMeta, chapterList: ChapterMeta[]): Promise<boolean | void>
  notify(toast: ToastState): void
}

export interface ReaderSessionState {
  bookmarks: BookmarkView[]
  setBookmarks: React.Dispatch<React.SetStateAction<BookmarkView[]>>
  positionTarget: { chapterId: string; ratio: number; key: number } | null
  setPositionTarget: React.Dispatch<React.SetStateAction<{ chapterId: string; ratio: number; key: number } | null>>
  listen: { title: string; text: string; scope?: string } | null
  setListen: React.Dispatch<React.SetStateAction<{ title: string; text: string; scope?: string } | null>>
  marginQuote: string | null
  setMarginQuote: React.Dispatch<React.SetStateAction<string | null>>
  focusNote: { id: string; key: number } | null
  setFocusNote: React.Dispatch<React.SetStateAction<{ id: string; key: number } | null>>
  pendingNoteId: string | null
  setPendingNoteId: React.Dispatch<React.SetStateAction<string | null>>
  scrollTarget: { quote: string; key: number } | null
  setScrollTarget: React.Dispatch<React.SetStateAction<{ quote: string; key: number } | null>>
  sideTab: SideTab
  setSideTab: React.Dispatch<React.SetStateAction<SideTab>>
  chatSeed: { text: string; key: number; intent?: string } | null
  setChatSeed: React.Dispatch<React.SetStateAction<{ text: string; key: number; intent?: string } | null>>
  refreshBookmarks(bookId: string): Promise<void>
  createReaderMark(style: ReaderMarkStyle, text: string): Promise<void>
  clearReaderMarks(ids: string[]): Promise<void>
  deleteReaderMark(id: string): void
  askAboutSelection(text: string, intent?: string): void
  listenSelection(text: string): void
  listenChapter(text: string): void
  jumpToQuote(quote: string): void
  openNote(note: Note): Promise<void>
  createReaderBookmark(draft: BookmarkDraft): Promise<void>
  deleteReaderBookmark(id: string): Promise<void>
  openBookmark(bookmark: BookmarkView): Promise<void>
}

/** 阅读现场：书签、划线、选中间 AI、朗读、原文定位和笔记聚焦。 */
export function useReaderSession(options: ReaderSessionOptions): ReaderSessionState {
  const { book, chapter, chapters, notes, setReaderMarks, openChapter, notify } = options
  const [bookmarks, setBookmarks] = useState<BookmarkView[]>([])
  const [positionTarget, setPositionTarget] = useState<{ chapterId: string; ratio: number; key: number } | null>(null)
  const [listen, setListen] = useState<{ title: string; text: string; scope?: string } | null>(null)
  const [marginQuote, setMarginQuote] = useState<string | null>(null)
  const [focusNote, setFocusNote] = useState<{ id: string; key: number } | null>(null)
  const [pendingNoteId, setPendingNoteId] = useState<string | null>(null)
  const [scrollTarget, setScrollTarget] = useState<{ quote: string; key: number } | null>(null)
  const [sideTab, setSideTab] = useState<SideTab>('notes')
  const [chatSeed, setChatSeed] = useState<{ text: string; key: number; intent?: string } | null>(null)

  /**
   * `pendingNoteId` 上下文：记下它是「在哪个书/章节下」被发起的。
   *
   * `pendingNoteId` 只在命中时才会被消费。目标笔记被删除、属于另一本书或章节加载失败时，
   * 它会长期残留，等之后某次 notes 变化（切章刷新的典型场景）突然触发一次用户没预期的
   * 「幽灵聚焦」。书/章节一变，目标就不可能再出现在当前上下文里，直接丢弃。
   *
   * 合法的跨章跳转不受影响：`openChapter` 内部的 `setChapter` / `refreshNotes` 与随后的
   * `setPendingNoteId` 在同一批更新里，消费 effect（声明在前）会先在这一批渲染里命中并清空。
   */
  const pendingContext = useRef<{ noteId: string; bookId: string | null; chapterId: string | null } | null>(null)

  useEffect(() => {
    if (!pendingNoteId) {
      pendingContext.current = null
      return
    }
    if (pendingContext.current?.noteId !== pendingNoteId) {
      pendingContext.current = { noteId: pendingNoteId, bookId: book?.id ?? null, chapterId: chapter?.id ?? null }
      return
    }
    if (pendingContext.current.bookId === (book?.id ?? null) && pendingContext.current.chapterId === (chapter?.id ?? null)) {
      return
    }
    pendingContext.current = null
    setPendingNoteId(null)
  }, [book?.id, chapter?.id, pendingNoteId, setPendingNoteId])

  // 书签查询的请求序号：快速切书时先发起的查询可能后返回，旧书签不能覆盖新书签。
  const bookmarkSeq = useRef(0)
  // 当前书 id 的快照（effect 里同步，不在渲染期写 ref）：书签回填时校验 IPC 返回的
  // 到底属于哪本书，旧书迟到的响应不能写进当前书的书签列表（#5）。
  const currentBookIdRef = useRef<string | null>(null)
  useEffect(() => {
    currentBookIdRef.current = book?.id ?? null
  })
  // 当前章节 id 的快照：划线创建结果按它判断是否仍属于正在看的章节（#4）。
  const currentChapterIdRef = useRef<string | null>(null)
  useEffect(() => {
    currentChapterIdRef.current = chapter?.id ?? null
  })
  // 强制重触发的 key 用自增计数而不是 Date.now()：同一毫秒内连续触发会撞值，
  // 消费方按依赖比较不到变化，聚焦/滚动静默失效（与 useNavigation 的 navKeyRef 同款）。
  const bumpKeyRef = useRef(0)
  const nextKey = useCallback((): number => {
    bumpKeyRef.current += 1
    return bumpKeyRef.current
  }, [])

  useEffect(() => {
    if (!pendingNoteId) return
    if (!notes.some((note) => note.id === pendingNoteId)) return
    setFocusNote({ id: pendingNoteId, key: nextKey() })
    setPendingNoteId(null)
  }, [notes, nextKey, pendingNoteId, setFocusNote, setPendingNoteId])

  const refreshBookmarks = useCallback(
    async (bookId: string) => {
      const seq = ++bookmarkSeq.current
      try {
        const next = await bridge.listBookmarks(bookId)
        if (seq !== bookmarkSeq.current) return
        // seq 只保证「最新一次请求落盘」；若期间用户已切到另一本书（本请求是为旧书发起的），
        // 同样要丢弃——旧书的书签不能写进当前书（#5）。
        if (currentBookIdRef.current !== bookId) return
        setBookmarks(next)
      } catch (err) {
        if (seq !== bookmarkSeq.current) return
        if (currentBookIdRef.current !== bookId) return
        // 不能像以前那样 `setBookmarks([])`：读取失败却把列表清空，看起来就是「书签丢了」。
        // 保留上一次结果，同时把失败原因告诉用户（与同文件其它 catch 分支一致）。
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [notify],
  )

  const createReaderMark = useCallback(
    async (style: ReaderMarkStyle, text: string, startOffset?: number) => {
      if (!chapter) return
      const ownerChapterId = chapter.id
      try {
        const mark = await bridge.createChapterMark({ chapterId: ownerChapterId, quote: text, style, startOffset })
        // await 期间用户可能已切章：A 章的划线只写进后端（已发生，不回滚），
        // 本地列表按发起时的章节 id 校验，不匹配就丢弃，避免出现在 B 章视图里（#4）。
        if (currentChapterIdRef.current !== ownerChapterId) return
        setReaderMarks((current) => [...current, mark])
      } catch (err) {
        if (currentChapterIdRef.current !== ownerChapterId) return
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [chapter, notify, setReaderMarks],
  )

  const clearReaderMarks = useCallback(
    async (ids: string[]) => {
      // 逐条删除不是原子操作：用 allSettled 区分成败，
      // 只把真正删掉的那些从本地状态移除，否则会留下“点了删不掉”的幽灵划线。
      const results = await Promise.allSettled(ids.map((id) => bridge.deleteChapterMark(id)))
      const deleted = ids.filter((_, index) => results[index]?.status === 'fulfilled')
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (deleted.length > 0) {
        setReaderMarks((current) => current.filter((mark) => !deleted.includes(mark.id)))
      }
      if (failed) {
        notify({
          kind: 'error',
          text: deleted.length > 0 ? t('部分划线没删掉，请重试。') : messageOf(failed.reason),
        })
      }
    },
    [notify, setReaderMarks],
  )

  const deleteReaderMark = useCallback(
    (id: string) => {
      void clearReaderMarks([id])
    },
    [clearReaderMarks],
  )

  const askAboutSelection = useCallback((text: string, intent?: string) => {
    setChatSeed({ text, intent, key: nextKey() })
    setSideTab('chat')
  }, [nextKey])

  const listenSelection = useCallback((text: string) => {
    setListen({
      title: `${t('朗读')} · ${t('选中文本')}`,
      text,
    })
  }, [])

  const listenChapter = useCallback(
    (text: string) =>
      setListen({
        title: `${t('朗读')} · ${chapter?.title ?? ''}`,
        text,
        // `scope` 是 ListenPanel 存续读位置的 localStorage 键：不传就等于这一章永远从头播，
        // 而 App 里另一处整章朗读传了 `scope: chapter.id`，两个入口行为要一致。
        ...(chapter?.id ? { scope: chapter.id } : {}),
      }),
    [chapter?.id, chapter?.title],
  )

  const jumpToQuote = useCallback((quote: string) => {
    setScrollTarget({ quote, key: nextKey() })
  }, [nextKey])

  const openNote = useCallback(
    async (note: Note) => {
      if (!book) return
      if (note.chapterId && note.chapterId !== chapter?.id) {
        const meta = chapters.find((item) => item.id === note.chapterId)
        if (!meta) {
          notify({ kind: 'error', text: t('目标章节已经不存在了，可能被隐藏或删除。') })
          return
        }
        const opened = await openChapter(book.id, meta, chapters)
        // `openChapter` 失败时只弹 toast、不再抛错，这里必须自己判成功，
        // 否则 pendingNoteId 会挂到一个根本没打开的章节上（effect 永远命中不到，长期残留）。
        if (opened === false) return
        setPendingNoteId(note.id)
        return
      }
      setFocusNote({ id: note.id, key: nextKey() })
    },
    [book, chapter?.id, chapters, nextKey, notify, openChapter, setFocusNote, setPendingNoteId],
  )

  const createReaderBookmark = useCallback(
    async (draft: BookmarkDraft) => {
      try {
        await bridge.createBookmark(draft)
        if (book) await refreshBookmarks(book.id)
        notify({ kind: 'info', text: t('已添加书签。') })
      } catch (err) {
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [book, notify, refreshBookmarks],
  )

  const deleteReaderBookmark = useCallback(
    async (id: string) => {
      try {
        await bridge.deleteBookmark(id)
        if (book) await refreshBookmarks(book.id)
      } catch (err) {
        notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [book, notify, refreshBookmarks],
  )

  const openBookmark = useCallback(
    async (bookmark: BookmarkView) => {
      if (!book) return
      const meta = chapters.find((item) => item.id === bookmark.chapterId)
      if (!meta) {
        notify({ kind: 'error', text: t('这个书签对应的章节已经不存在。') })
        return
      }
      const opened = await openChapter(book.id, meta, chapters)
      // 章节没打开就不要下发定位目标：位置型操作被静默错位，用户会当成阅读进度丢失。
      if (opened === false) return
      setPositionTarget({ chapterId: bookmark.chapterId, ratio: bookmark.scrollRatio, key: nextKey() })
    },
    [book, chapters, nextKey, notify, openChapter],
  )

  return {
    bookmarks,
    setBookmarks,
    positionTarget,
    setPositionTarget,
    listen,
    setListen,
    marginQuote,
    setMarginQuote,
    focusNote,
    setFocusNote,
    pendingNoteId,
    setPendingNoteId,
    scrollTarget,
    setScrollTarget,
    sideTab,
    setSideTab,
    chatSeed,
    setChatSeed,
    refreshBookmarks,
    createReaderMark,
    clearReaderMarks,
    deleteReaderMark,
    askAboutSelection,
    listenSelection,
    listenChapter,
    jumpToQuote,
    openNote,
    createReaderBookmark,
    deleteReaderBookmark,
    openBookmark,
  }
}
