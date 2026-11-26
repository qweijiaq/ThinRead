import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef } from 'react'

import type {
  BookSummary,
  ChapterContent,
  ChapterMeta,
  KnowledgeMapNode,
  LibraryNote,
  RelatedNote,
  SearchResult,
} from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'

import type { ToastState } from './useToast.js'
import type { MainView } from './useViews.js'

interface NavigationOptions {
  book: BookSummary | null
  chapter: ChapterContent | null
  chapters: ChapterMeta[]
  /** 返回 false 表示打开失败（已由 useBookshelf 提示过）。 */
  openBook(bookId: string): Promise<boolean | void>
  openBookAt(bookId: string, chapterId?: string | null): Promise<ChapterMeta | null>
  /** 返回 false 表示章节加载失败（已由 useBookshelf 提示过）。 */
  openChapter(bookId: string, meta: ChapterMeta, chapterList: ChapterMeta[]): Promise<boolean | void>
  setPendingNoteId: React.Dispatch<React.SetStateAction<string | null>>
  setFocusNote: React.Dispatch<React.SetStateAction<{ id: string; key: number } | null>>
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
  setMainView: React.Dispatch<React.SetStateAction<MainView>>
  setContentFocusId: React.Dispatch<React.SetStateAction<string | null>>
  setScrollTarget: React.Dispatch<React.SetStateAction<{ quote: string; key: number } | null>>
  notify(toast: ToastState): void
}

export interface NavigationActions {
  openRelatedNote(related: RelatedNote): Promise<void>
  openSearchResult(result: SearchResult): Promise<void>
  openLibraryNote(note: LibraryNote): Promise<void>
  openMapNote(node: KnowledgeMapNode): Promise<void>
  openMapBook(bookId: string): Promise<void>
}

/**
 * 从搜索、笔记库、知识地图、页边回声和深链跳到具体书/章节/笔记。
 *
 * 两条约束：
 * 1. 对外接口是 `Promise<void>`，调用方（组件）基本不会 catch，所以内部必须自己兜住异常并提示；
 * 2. 动作可被连续触发（快速点搜索结果、深链与手动导航同时发生），中间步骤都是异步 IPC，
 *    用递增序号保证只有最新一次调用可以落 state。
 */
export function useNavigation(options: NavigationOptions): NavigationActions {
  const {
    book,
    chapter,
    chapters,
    openBook,
    openBookAt,
    openChapter,
    setPendingNoteId,
    setFocusNote,
    setSearchOpen,
    setMainView,
    setContentFocusId,
    setScrollTarget,
    notify,
  } = options

  const requestSeq = useRef(0)
  /**
   * 强制重触发的 key 用自增计数，不用 `Date.now()`。
   *
   * 消费方（`Reader` / 笔记面板）把它放在 `useEffect` 依赖里比较变化：同一毫秒内连续定位
   * 同一个目标（双击、重复深链、Cmd+R 后再点同一条）会拿到相同的 `Date.now()`，依赖比较不到
   * 变化，聚焦/滚动静默失效。计数器单调递增，永远不会撞。
   */
  const navKeyRef = useRef(0)
  const nextNavKey = useCallback((): number => {
    navKeyRef.current += 1
    return navKeyRef.current
  }, [])

  /** 统一兜异常：导航失败不能让用户「点了没反应」，也不能变成 unhandled rejection。 */
  const runSafely = useCallback(
    (task: () => Promise<void>): Promise<void> => {
      return (async () => {
        try {
          await task()
        } catch (err) {
          notify({ kind: 'error', text: messageOf(err) })
        }
      })()
    },
    [notify],
  )

  const openRelatedNote = useCallback(
    (related: RelatedNote) =>
      runSafely(async () => {
        if (!book) return
        const seq = ++requestSeq.current
        if (related.bookId === book.id) {
          if (related.chapterId && related.chapterId !== chapter?.id) {
            const meta = chapters.find((item) => item.id === related.chapterId)
            if (!meta) {
              notify({ kind: 'error', text: t('目标章节已经不存在了，可能被隐藏或删除。') })
              return
            }
            const opened = await openChapter(book.id, meta, chapters)
            if (seq !== requestSeq.current || opened === false) return
            setPendingNoteId(related.id)
            return
          }
          setFocusNote({ id: related.id, key: nextNavKey() })
          return
        }
        const target = await openBookAt(related.bookId, related.chapterId)
        if (seq !== requestSeq.current) return
        if (!target) {
          // 打开失败已经由 useBookshelf 提示过；这里不再留下悬挂的 pendingNoteId，
          // 否则它会在之后某次打开章节时被意外消费，跳到一条不相干的笔记上。
          return
        }
        setPendingNoteId(related.id)
      }),
    [book, chapter?.id, chapters, nextNavKey, notify, openBookAt, openChapter, runSafely, setFocusNote, setPendingNoteId],
  )

  const openSearchResult = useCallback(
    (result: SearchResult) =>
      runSafely(async () => {
        const seq = ++requestSeq.current
        setSearchOpen(false)
        if (result.type === 'content') {
          setContentFocusId(result.id)
          setMainView('content')
          return
        }
        setMainView('reader')
        if (result.type === 'book') {
          await openBook(result.bookId)
          return
        }
        if (book?.id === result.bookId) {
          const meta = chapters.find((item) => item.id === result.chapterId)
          if (!meta) {
            // 章节列表还没加载完、或该章已被移入回收站：不能假装跳成功。
            notify({ kind: 'error', text: t('目标章节已经不存在了，可能被隐藏或删除。') })
            return
          }
          const opened = await openChapter(book.id, meta, chapters)
          if (seq !== requestSeq.current || opened === false) return
          if (result.type === 'note') setPendingNoteId(result.id)
          return
        }
        const target = await openBookAt(result.bookId, result.chapterId)
        if (seq !== requestSeq.current) return
        if (result.type === 'note' && target) setPendingNoteId(result.id)
      }),
    [
      book,
      chapters,
      notify,
      openBook,
      openBookAt,
      openChapter,
      runSafely,
      setContentFocusId,
      setMainView,
      setPendingNoteId,
      setSearchOpen,
    ],
  )

  const openLibraryNote = useCallback(
    (note: LibraryNote) =>
      openSearchResult({
        type: 'note',
        id: note.id,
        bookId: note.bookId,
        bookTitle: note.bookTitle,
        chapterId: note.chapterId,
        chapterTitle: note.chapterTitle,
        title: note.title,
        snippet: '',
        updatedAt: note.updatedAt,
      }),
    [openSearchResult],
  )

  const openMapNote = useCallback(
    (node: KnowledgeMapNode) =>
      runSafely(async () => {
        if (!node.noteId) return
        setMainView('reader')
        await openSearchResult({
          type: 'note',
          id: node.noteId,
          bookId: node.bookId,
          bookTitle: node.bookTitle,
          chapterId: node.chapterId,
          chapterTitle: node.chapterTitle,
          title: node.label,
          snippet: '',
          updatedAt: '',
        })
      }),
    [openSearchResult, runSafely, setMainView],
  )

  const openMapBook = useCallback(
    (bookId: string) =>
      runSafely(async () => {
        setMainView('reader')
        await openBook(bookId)
      }),
    [openBook, runSafely, setMainView],
  )

  // 深链监听只订阅一次：`openSearchResult` 依赖 book/chapters，每次切章都会换引用，
  // 之前把 effect 挂在它上面会在「卸载旧监听 → 注册新监听」的间隙丢掉 `app:deep-link`
  // 事件（macOS 点外链正是低频但要求可靠送达的场景）。最新动作放 ref 里读。
  const latest = useRef({ openBook, openSearchResult, setMainView, setScrollTarget, notify, nextNavKey })
  useEffect(() => {
    latest.current = { openBook, openSearchResult, setMainView, setScrollTarget, notify, nextNavKey }
  }, [nextNavKey, notify, openBook, openSearchResult, setMainView, setScrollTarget])

  useEffect(() => {
    const unsubscribe = bridge.onDeepLink((target) => {
      void (async () => {
        const actions = latest.current
        try {
          actions.setMainView('reader')
          if (target.chapterId) {
            await actions.openSearchResult({
              type: 'chapter',
              id: target.chapterId,
              bookId: target.bookId,
              bookTitle: '',
              chapterId: target.chapterId,
              chapterTitle: null,
              title: '',
              snippet: '',
              updatedAt: null,
            })
          } else {
            await actions.openBook(target.bookId)
          }
          if (target.quote) actions.setScrollTarget({ quote: target.quote, key: actions.nextNavKey() })
        } catch (err) {
          actions.notify({ kind: 'error', text: messageOf(err) })
        }
      })()
    })
    return () => {
      unsubscribe()
    }
  }, [])

  return { openRelatedNote, openSearchResult, openLibraryNote, openMapNote, openMapBook }
}
