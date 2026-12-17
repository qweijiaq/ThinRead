import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { BookSummary, ChapterContent, ChapterMeta, LibraryNote, Note } from '../../shared/types.js'
import { messageOf } from '../lib/errors.js'
import { noteDisplayTitle, titleRepeatsContent } from '../lib/note-display.js'
import type { ShareBook, ShareNote, ShareTemplate } from '../lib/share-card.js'
import type { XhsScope } from '../lib/xhs-carousel.js'

import type { ToastState } from './useToast.js'

/**
 * 「分享本书」卡片数量上限。与 `share-card.ts` 的 drawBook 对齐：那边最多绘制
 * `compact ? 2 : 3` 张，这里多生成第 4 张也永远不会被画出来。
 */
const MAX_BOOK_CARDS = 3
/** 卡片标题 / 正文的截断长度，与分享卡版式的字号、行高强相关，改动需同步预览。 */
const CARD_TITLE_LIMIT = 60
const CARD_BODY_LIMIT = 120
/** 知识卡组（deck 模板）最少条目数：只有一条时会排出一张空白长图，入口处兜底。 */
const MIN_DECK_NOTES = 2

/** `shareQuote` 的合成 id 序号（`crypto.randomUUID` 不可用时兜底，只保证会话内唯一）。 */
let syntheticNoteSeq = 0

/**
 * `shareQuote` 的临时笔记 id。
 *
 * 不能用 `Date.now()`：同一毫秒内连续触发（双击、脚本化调用）会撞出同一个 id，而
 * `ShareDialog` 的重置 effect 依赖 `note?.id`，撞车等于模板/主题等编辑状态不被重置。
 * 优先用 `crypto.randomUUID`（Electron 渲染层是安全上下文）；取不到时回退到递增序号。
 */
function newSyntheticNoteId(): string {
  syntheticNoteSeq += 1
  const uuid = typeof crypto === 'undefined' ? undefined : crypto.randomUUID?.()
  return uuid ? `quote:${uuid}` : `quote:${Date.now().toString(36)}-${syntheticNoteSeq}`
}

/** 压缩空白并裁剪文本用于分享展示。 */
function flatten(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * 生成单张知识点卡片。`titleRepeatsContent` 为真时标题已经被正文承担，
 * 此时优先取 role/quote 作副标题；两者都为空（手动卡片、AI 未填 role）时
 * 回退到正文并剥掉与标题重复的前缀，避免出现「只有标题、正文空白」的卡片。
 */
function buildBookCard(note: Note): { title: string; content: string } {
  const title = flatten(noteDisplayTitle(note)).slice(0, CARD_TITLE_LIMIT)
  const primary = titleRepeatsContent(note) ? (note.role ?? note.quote ?? '') : note.content
  let body = flatten(primary)
  if (!body) {
    const content = flatten(note.content)
    const head = flatten(title)
    body = head && content.startsWith(head) ? content.slice(head.length).trim() : content
  }
  return { title, content: body.slice(0, CARD_BODY_LIMIT) }
}

export interface ShareTarget {
  note?: ShareNote
  book?: ShareBook
  notes?: ShareNote[]
  initialTemplate?: ShareTemplate
}

export interface XhsTarget {
  scope: XhsScope
  chapterId?: string | null
}

interface ShareOptions {
  book: BookSummary | null
  chapter: ChapterContent | null
  chapters: ChapterMeta[]
  chapterTitles: Record<string, string>
  notify(toast: ToastState): void
}

export interface ShareState {
  shareTarget: ShareTarget | null
  setShareTarget: React.Dispatch<React.SetStateAction<ShareTarget | null>>
  xhsTarget: XhsTarget | null
  setXhsTarget: React.Dispatch<React.SetStateAction<XhsTarget | null>>
  shareNote(note: Note): void
  shareLibraryNote(note: LibraryNote): void
  shareDeck(notes: LibraryNote[]): void
  shareQuote(text: string): void
  shareCurrentBook(): Promise<void>
  openChapterXhs(): void
  openBookXhs(): void
}

/**
 * `ShareNote` 的字段映射只留这一份：书名/章节名从参数传入，因为「当前章笔记」的书名来自
 * `book`、章节名要在 `chapterTitles` 里查，而 `LibraryNote` 自带这两个字段。
 * 以前这里和 `shareNote` 里各写一遍同样的八个字段，`ShareNote` 增删字段时漏改一处就会出现
 * 卡片渲染不一致（例如新增 `role`/`importance` 只能生效一半）。
 */
function toShareNote(
  note: Pick<Note, 'kind' | 'title' | 'content' | 'quote' | 'tags'> & { id: string },
  bookTitle: string,
  chapterTitle: string | null,
): ShareNote {
  return {
    id: note.id,
    title: noteDisplayTitle(note),
    content: note.content,
    quote: note.quote,
    tags: note.tags,
    bookTitle,
    chapterTitle,
    kind: note.kind,
  }
}

/** 将书库笔记转换为分享卡片所需的笔记结构。 */
function libraryNoteToShareNote(note: LibraryNote): ShareNote {
  return toShareNote(note, note.bookTitle, note.chapterTitle)
}

/** 分享卡和小红书图文的入口：构造分享目标，不直接渲染图片。 */
export function useShare(options: ShareOptions): ShareState {
  const { book, chapter, chapters, chapterTitles, notify } = options
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null)
  const [xhsTarget, setXhsTarget] = useState<XhsTarget | null>(null)
  // shareCurrentBook 是唯一的异步入口：用递增序号丢弃「先发后返」的旧请求，
  // 并用当前书 id 兜住「等待期间切书」的情况，避免旧书的卡片盖掉新一次的交互结果。
  const shareSeqRef = useRef(0)
  const currentBookIdRef = useRef<string | null>(null)
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步。
  useEffect(() => {
    currentBookIdRef.current = book?.id ?? null
  })

  const shareNote = useCallback(
    (note: Note) => {
      if (!book) return
      // 书名一律取 `note` 自己的归属：`book` 只是「当前打开的书」，一旦这里被用于跨书笔记
      // （相关推荐、全库笔记列表），直接沿用 `book.title` 会把卡片标成错误的书名。
      // 明确报错而不是静默 return：没弹出卡片却什么都没提示，看起来像点击丢了。
      if (note.bookId !== book.id) {
        notify({ kind: 'error', text: t('这条笔记不属于当前打开的书，无法分享。') })
        return
      }
      const chapterTitle = note.chapterId ? (chapterTitles[note.chapterId] ?? null) : null
      setShareTarget({ note: toShareNote(note, book.title, chapterTitle) })
    },
    [book, chapterTitles, notify],
  )

  const shareLibraryNote = useCallback((note: LibraryNote) => {
    setShareTarget({ note: libraryNoteToShareNote(note) })
  }, [])

  const shareDeck = useCallback(
    (notes: LibraryNote[]) => {
      // 入口自校验，不只依赖 `NotesLibrary.shareSelected()` 里的 `chosen.length < 2`：
      // deck 模板在 `notes.length <= 1` 时本应被禁用，任何漏守卫的新调用方都会带着空数组
      // 强制 `initialTemplate: 'deck'`，最终排出一张空白长图。
      if (notes.length < MIN_DECK_NOTES) {
        notify({ kind: 'error', text: t('至少选择两条笔记才能生成长图。') })
        return
      }
      setShareTarget({
        notes: notes.map(libraryNoteToShareNote),
        initialTemplate: 'deck',
      })
    },
    [notify],
  )

  const shareQuote = useCallback(
    (text: string) => {
      if (!book || !chapter) return
      setShareTarget({
        note: {
          id: newSyntheticNoteId(),
          title: t('原文摘录'),
          content: text,
          quote: text,
          tags: [],
          bookTitle: book.title,
          chapterTitle: chapter.title,
          kind: 'highlight',
        },
      })
    },
    [book, chapter],
  )

  const shareCurrentBook = useCallback(async () => {
    if (!book) return
    const bookId = book.id
    const seq = shareSeqRef.current + 1
    shareSeqRef.current = seq
    // 只接受「仍然是最新一次请求」且「书没被切走」的结果。
    const stale = (): boolean => seq !== shareSeqRef.current || currentBookIdRef.current !== bookId
    try {
      const all = await bridge.listNotes(bookId)
      if (stale()) return
      const points = all.filter((note) => note.kind === 'point' || note.kind === 'claim')
      const fallback = all.filter(
        (note) => note.kind === 'summary' || note.kind === 'condensed' || note.kind === 'thought',
      )
      const source = points.length > 0 ? points : fallback
      const cards = source
        .slice(0, MAX_BOOK_CARDS)
        .map(buildBookCard)
        .filter((card) => card.content)
      setShareTarget({
        book: {
          title: book.title,
          author: book.author,
          chapterCount: chapters.filter((item) => !item.hidden).length,
          noteCount: all.length,
          // 真实知识点数量：sharing 图上的统计不能再用被截断的 cards.length（最多 3）。
          pointCount: source.length,
          cards,
        },
        initialTemplate: 'book',
      })
    } catch (err) {
      if (stale()) return
      notify({ kind: 'error', text: messageOf(err) })
    }
  }, [book, chapters, notify])

  const openChapterXhs = useCallback(() => {
    if (!book || !chapter) return
    setXhsTarget({ scope: 'chapter', chapterId: chapter.id })
  }, [book, chapter])

  const openBookXhs = useCallback(() => {
    if (!book) return
    setXhsTarget({ scope: 'book' })
  }, [book])

  return {
    shareTarget,
    setShareTarget,
    xhsTarget,
    setXhsTarget,
    shareNote,
    shareLibraryNote,
    shareDeck,
    shareQuote,
    shareCurrentBook,
    openChapterXhs,
    openBookXhs,
  }
}
