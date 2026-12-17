import { bridge } from '../lib/bridge.js'
import { useCallback, useRef, useState, type MutableRefObject } from 'react'

import { DEFAULT_READER_STYLE, type BookSummary,
  ChapterContent,
  ChapterMeta,
  ReaderMark,
  ReaderStyle,
} from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'
import { SAMPLE_BOOK } from '../lib/sample-book.js'
import { withMigratedTypography } from './useReaderStyle.js'

import type { ToastState } from './useToast.js'

/**
 * 打开书/章节需要触达的其他领域动作。用 ref 传入，避免 useBookshelf 依赖
 * generation / format / notes 三个 hook 的初始化顺序，也避免回调变化导致重渲染。
 */
export interface BookshelfActions {
  appTheme: ReaderStyle['theme']
  refreshNotes(bookId: string, chapterId: string | null): Promise<void>
  resetNotes(): void
  resetChapterView(): void
  resetBookView(): void
  setStyle(style: ReaderStyle): void
  refreshBookmarks(bookId: string): void
  notify(toast: ToastState): void
}

export interface Bookshelf {
  books: BookSummary[]
  setBooks: React.Dispatch<React.SetStateAction<BookSummary[]>>
  book: BookSummary | null
  setBook: React.Dispatch<React.SetStateAction<BookSummary | null>>
  chapters: ChapterMeta[]
  setChapters: React.Dispatch<React.SetStateAction<ChapterMeta[]>>
  chapter: ChapterContent | null
  setChapter: React.Dispatch<React.SetStateAction<ChapterContent | null>>
  readerMarks: ReaderMark[]
  setReaderMarks: React.Dispatch<React.SetStateAction<ReaderMark[]>>
  takeChapterPosition(chapterId: string): number | undefined
  loadingChapter: boolean
  setLoadingChapter: React.Dispatch<React.SetStateAction<boolean>>
  updateBook(bookId: string, patch: Partial<BookSummary>): void
  clearBook(): void
  /** 打开一本书；返回是否真的打开了（false 表示失败并已提示过，或被更新的一次打开取代）。 */
  openBook(bookId: string): Promise<boolean>
  /** 打开一本书并尽量定位到指定章节；返回实际打开的章节（没有可用章节时为 null）。 */
  openBookAt(bookId: string, chapterId?: string | null): Promise<ChapterMeta | null>
  /** 打开章节；返回 false 表示加载失败（已提示过）或被更新的一次导航取代。 */
  openChapter(bookId: string, meta: ChapterMeta, chapterList: ChapterMeta[]): Promise<boolean>
  refreshBook(bookId: string): Promise<void>
  deleteBook(bookId: string): Promise<void>
}

/** 当前打开的书、目录、章节正文、阅读标记和书架列表。 */
export function useBookshelf(actions: MutableRefObject<BookshelfActions>): Bookshelf {
  const [books, setBooks] = useState<BookSummary[]>([])
  const [book, setBook] = useState<BookSummary | null>(null)
  const [chapters, setChapters] = useState<ChapterMeta[]>([])
  const [chapter, setChapter] = useState<ChapterContent | null>(null)
  const [readerMarks, setReaderMarks] = useState<ReaderMark[]>([])
  const [loadingChapter, setLoadingChapter] = useState(false)
  // 切章请求序号：快速连点目录时先发出的请求可能后返回，
  // 只有最新一次请求可以写章节内容、阅读标记和进度，否则旧章节会覆盖新章节。
  const chapterSeq = useRef(0)
  // Only a fresh navigation can use the prefetched position. Remounts after
  // visiting another view must read the more recent saved position.
  const entry = useRef<{ chapterId: string; ratio: number } | null>(null)
  const takeChapterPosition = useCallback((chapterId: string) => {
    if (entry.current?.chapterId !== chapterId) return
    const { ratio } = entry.current
    entry.current = null
    return ratio
  }, [])
  // 切书请求序号：与 chapterSeq 分开——`openChapter` 也会被书内导航调用，不能替切书作废请求。
  // 快速连开两本书时先发出的 `openBook` 可能后返回，旧书的 book/chapters/style/书签
  // 不能盖掉新书的（同文件 openChapter 的同款问题，#3）。
  const openBookSeq = useRef(0)

  const updateBook = useCallback((bookId: string, patch: Partial<BookSummary>) => {
    setBook((current) => (current && current.id === bookId ? { ...current, ...patch } : current))
    setBooks((current) => current.map((item) => (item.id === bookId ? { ...item, ...patch } : item)))
  }, [])

  const clearBook = useCallback(() => {
    // 离开阅读器时作废还在飞的切章/切书请求，否则它们回来后会把章节写回已清空的状态。
    chapterSeq.current += 1
    openBookSeq.current += 1
    setLoadingChapter(false)
    setBook(null)
    setChapters([])
    setChapter(null)
    setReaderMarks([])
  }, [])

  const openChapter = useCallback(
    async (bookId: string, meta: ChapterMeta, chapterList: ChapterMeta[]): Promise<boolean> => {
      const helpers = actions.current
      const seq = ++chapterSeq.current
      helpers.resetChapterView()
      setLoadingChapter(true)
      setReaderMarks([])
      try {
        const [content, marks, saved] = await Promise.all([
          bridge.getChapter(meta.id),
          bridge.listChapterMarks(meta.id),
          bridge.getReadingPosition(meta.id).catch(() => null),
        ])
        if (seq !== chapterSeq.current) return false
        // 笔记列表和阅读进度互不依赖，并行取，章节切换少一次等待。
        //
        // `refreshNotes` 内部自己吞异常（只上报，见 useNoteStore），所以这里唯一会 reject 的
        // 是 `setProgress`。它失败时正文和标记其实已经读取成功：不能让异常落进下面的 catch
        // 被报成「打开章节失败」，也不能因此跳过本地的 currentChapterId / progress 更新
        // （那会让侧栏位置停在上一章）。单独提示，然后继续。
        await Promise.all([
          helpers.refreshNotes(bookId, meta.id),
          bridge.setProgress(bookId, meta.id).catch((err: unknown) => {
            helpers.notify({ kind: 'error', text: `${t('阅读进度保存失败')}：${messageOf(err)}` })
          }),
        ])
        if (seq !== chapterSeq.current) return false
        // Commit body and marks together when the chapter is ready. While waiting,
        // the old page remains visible and inert, with its scroll height intact.
        entry.current = { chapterId: meta.id, ratio: saved?.scrollRatio ?? 0 }
        setChapter(content)
        setReaderMarks(marks)
        const visible = chapterList.filter((item) => !item.hidden)
        const position = visible.findIndex((item) => item.id === meta.id)
        // 章节可能被隐藏（从书签/笔记跳转、整理面板里打开），此时 position 为 -1。
        // 这时不能把 progress 按 0 写回书状态：`setProgress` 已经持久化了真实位置，
        // 本地 BookSummary 的进度一归零，后续同步和书架展示都会以它为准备显示成从头读。
        const progress = position >= 0 && visible.length > 0 ? (position + 1) / visible.length : undefined
        updateBook(bookId, {
          currentChapterId: meta.id,
          currentChapterIdx: meta.idx,
          ...(progress === undefined ? {} : { progress }),
        })
        return true
      } catch (err) {
        // 失败要回给调用方（书签/笔记定位不能继续往下走，否则会把目标位置推给没打开的章节）。
        if (seq !== chapterSeq.current) return false
        helpers.notify({ kind: 'error', text: messageOf(err) })
        return false
      } finally {
        // 早期的请求不能替最新的那次关掉 loading。
        if (seq === chapterSeq.current) setLoadingChapter(false)
      }
    },
    [actions, updateBook],
  )

  const openBookCore = useCallback(
    async (bookId: string, chapterId?: string | null): Promise<{ ok: boolean; target: ChapterMeta | null }> => {
      const seq = ++openBookSeq.current
      try {
        const opened = await bridge.openBook(bookId)
        // 期间又发起了新的打开/离开阅读器：旧书的响应不能再写 state（#3）。
        if (seq !== openBookSeq.current) return { ok: false, target: null }
        const helpers = actions.current
        setBook(opened.book)
        setChapter(previous => previous?.bookId === opened.book.id ? previous : null)
        setChapters(opened.chapters)
        helpers.refreshBookmarks(opened.book.id)
        helpers.setStyle({ ...DEFAULT_READER_STYLE, ...withMigratedTypography(opened.style), theme: helpers.appTheme })
        helpers.resetBookView()
        if (opened.chapters.length > 0 && opened.chapters.every((item) => item.classifiedBy === null)) {
          // 「没整理过目录」只对真有整理价值的书提示：内置示例书只有两章纯正文，
          // 短且全是正文的小书同理——刚点开就被告知「没整理过目录」会让人以为导入坏了。
          const shortPlainBook =
            opened.chapters.length <= 3 && opened.chapters.every((item) => item.kind === 'content')
          if (opened.book.title !== SAMPLE_BOOK.title && !shortPlainBook) {
            helpers.notify({
              kind: 'info',
              text: t('这本书还没有整理过目录。点左侧「整理」可以识别目录、版权页、广告等无关页面。'),
            })
          }
        }
        const visible = opened.chapters.filter((item) => !item.hidden)
        const target =
          (chapterId ? visible.find((item) => item.id === chapterId) : undefined) ??
          visible.find((item) => item.id === opened.book.currentChapterId) ??
          visible.find((item) => item.kind === 'content') ??
          visible[0] ??
          null
        if (!target) {
          // 与 clearBook 一致：章节没了，上一本书/章节的划线也要一起清掉，
          // 否则侧栏会留着指向不存在章节的高亮，继续编辑/导出会作用在错位上下文。
          setChapter(null)
          setReaderMarks([])
          helpers.resetNotes()
          helpers.notify({ kind: 'info', text: t('这本书的章节都被隐藏了，打开「整理」可以恢复。') })
          return { ok: true, target: null }
        }
        await openChapter(opened.book.id, target, opened.chapters)
        return { ok: true, target }
      } catch (err) {
        // 已被更新的打开请求取代时不再报错提示。
        if (seq === openBookSeq.current) actions.current.notify({ kind: 'error', text: messageOf(err) })
        return { ok: false, target: null }
      }
    },
    [actions, openChapter],
  )

  const openBookAt = useCallback(
    async (bookId: string, chapterId?: string | null): Promise<ChapterMeta | null> =>
      (await openBookCore(bookId, chapterId)).target,
    [openBookCore],
  )

  const openBook = useCallback(
    async (bookId: string): Promise<boolean> => (await openBookCore(bookId)).ok,
    [openBookCore],
  )

  const refreshBook = useCallback(
    async (bookId: string) => {
      const helpers = actions.current
      try {
        const opened = await bridge.openBook(bookId)
        setBook(opened.book)
        setChapters(opened.chapters)
        helpers.refreshBookmarks(bookId)
        setBooks((current) => current.map((item) => (item.id === bookId ? opened.book : item)))
        const visible = opened.chapters.filter((item) => !item.hidden)
        const currentIdx = chapter?.idx ?? -1
        const target =
          visible.find((item) => item.id === chapter?.id) ??
          visible.find((item) => item.idx >= currentIdx && item.kind === 'content') ??
          visible.find((item) => item.idx >= currentIdx) ??
          [...visible].reverse().find((item) => item.kind === 'content') ??
          visible[visible.length - 1] ??
          null
        if (!target) {
          setChapter(null)
          setReaderMarks([])
          helpers.resetNotes()
          return
        }
        if (target.id !== chapter?.id) {
          await openChapter(bookId, target, opened.chapters)
        } else {
          // 章节没变：`refreshBook` 的典型触发路径（应用整理标记、删除章节、回收站恢复）
          // 可能已经改动了这一章的标记。只刷新笔记会让面板继续显示已删除的划线，直到下次切章。
          const seq = chapterSeq.current
          const [marks] = await Promise.all([
            bridge.listChapterMarks(target.id),
            helpers.refreshNotes(bookId, target.id),
          ])
          // 期间用户可能已经切章：旧章节的标记不能盖掉新的。
          if (seq === chapterSeq.current) setReaderMarks(marks)
        }
      } catch (err) {
        // 回收站恢复、整理应用等调用方大多丢弃返回值，这里必须自己提示，
        // 否则 openBook 失败只会变成一个 unhandled rejection，用户看不到任何反馈。
        helpers.notify({ kind: 'error', text: messageOf(err) })
      }
    },
    // 依赖整个 `chapter`：函数体里读了 `chapter?.idx`，只声明 `chapter?.id` 时，
    // AI 排版/翻译回写导致 idx 变化而 id 不变，闭包里的 idx 就是过期值，
    // 会把阅读位置挑到错误的章节上。
    [actions, chapter, openChapter],
  )

  const deleteBook = useCallback(
    async (bookId: string) => {
      const helpers = actions.current
      try {
        await bridge.deleteBook(bookId)
        setBooks((current) => current.filter((item) => item.id !== bookId))
        if (book?.id === bookId) {
          clearBook()
          helpers.resetNotes()
          // 删除当前打开的书要清理完整：`clearBook` 只管本 hook 自己的状态，
          // 生成/排版面板（resetChapterView）、整理视图与目录视图状态（resetBookView）
          // 和书签面板否则都还挂着这本书的上下文。书签用 `refreshBookmarks` 触发重查
          // （书签行已随书级联删除，重查结果就是空列表），与 openBookCore 的路径对称。
          helpers.resetChapterView()
          helpers.resetBookView()
          helpers.refreshBookmarks(bookId)
        }
        helpers.notify({ kind: 'info', text: t('已移入书籍回收站，30 天内可在书架「最近删除」恢复。') })
      } catch (err) {
        helpers.notify({ kind: 'error', text: messageOf(err) })
      }
    },
    [actions, book?.id, clearBook],
  )

  return {
    books,
    setBooks,
    book,
    setBook,
    chapters,
    setChapters,
    chapter,
    setChapter,
    readerMarks,
    setReaderMarks,
    loadingChapter,
    takeChapterPosition,
    setLoadingChapter,
    updateBook,
    clearBook,
    openBook,
    openBookAt,
    openChapter,
    refreshBook,
    deleteBook,
  }
}
