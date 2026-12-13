import { Button, Field } from './Controls.js'
import { BookActions } from './BookActions.js'
import type { ShelfSection } from './TopBar.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type JSX } from 'react'
import type { BookFormat, BookShelfStatus, BookSummary, ReadingPlanRecord } from '../../shared/types.js'
import { bookGenreLabel } from '../lib/genres.js'
import { countUnit, getLocale, t, useLocale } from '../lib/i18n.js'
import { getDailyGoal, subscribePreferences } from '../lib/preferences.js'
import { readingPlanDateKey, readingPlanMinutes } from '../lib/reading-plan.js'
import { getReadingSummary, readingMinutes } from '../lib/reading-stats.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Icon, type IconName } from './icons.js'
import { EmptyState } from './EmptyState.js'
import { PageLandscape } from './PageLandscape.js'
import { NextStepBar } from './NextStepBar.js'
import { Select } from './Select.js'
import { SkeletonBlock } from './Skeleton.js'

/** BookFormat → 图标名。放在模块顶层是安全的：这里不涉及文案翻译。 */
const FORMAT_ICON: Record<BookFormat, IconName> = {
  epub: 'formatEpub',
  pdf: 'formatPdf',
  'pdf-ocr': 'formatPdfOcr',
  mobi: 'formatMobi',
  url: 'formatUrl',
  text: 'formatText',
}

/**
 * 状态筛选 chip 的取值与中文源文（渲染时再 `t()`）。
 * 单独提出来是为了让「筛选结果为空」的提示能说出是哪个分类没有书，
 * 而不必在 JSX 里把同一张表再抄一遍。
 */
const SHELF_FILTERS: ReadonlyArray<{ value: 'all' | BookShelfStatus; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'inbox', label: '待读' },
  { value: 'reading', label: '在读' },
  { value: 'finished', label: '读完' },
  // 卡片内的状态下拉可以选「已归档」，这里必须给出对应 chip：
  // 否则归档书只能靠「全部」翻找，而「全部」计数含归档书、各状态计数之和却不含，
  // 用户会以为有书丢了。
  { value: 'archived', label: '已归档' },
]

interface LibraryProps {
  section?: ShelfSection
  onShowAll?(): void
  onSample?(): Promise<void>
  onText?(): void
  books: BookSummary[]
  returnBook?: string
  loading?: boolean
  importing: boolean
  onOpen(bookId: string): void
  onImport(): void
  onOpenTrash(): void
  onDelete(bookId: string): void
  onRename(book: BookSummary): void
  onCompose(bookId: string): void
  onPlan(book: BookSummary): void
  onShelfStatus(bookId: string, status: BookShelfStatus): void
  onOpenPlan(bookId: string, chapterId: string): void
  planVersion: number
  onMerge(): void
  onSettings(): void
  onStats(): void
  demo: boolean
}

function formatWords(value: number): string {
  if (getLocale() === 'en') {
    return value >= 10000 ? `${(value / 1000).toFixed(1)}k chars` : `${value.toLocaleString()} chars`
  }
  if (value >= 10000) {
    const wan = value / 10000
    return `${wan >= 100 ? Math.round(wan) : wan.toFixed(1)}${t(' 万字')}`
  }
  return `${value.toLocaleString()}${t(' 字')}`
}

const SHELF_LAYOUT_KEY = 'thinread:shelf-compact'

function initialCompactLayout(): boolean {
  try {
    return sessionStorage.getItem(SHELF_LAYOUT_KEY) === 'true'
  } catch {
    return false
  }
}

type LibrarySort = 'recent' | 'title' | 'progress' | 'chars'

/** 卡片整块可点，但点在可交互后代上时必须让位（不依赖子元素各自 stopPropagation）。 */
const INTERACTIVE_SELECTOR =
  'button, a[href], input, select, textarea, label, [role="button"], [role="listbox"], [role="option"], [role="combobox"], [role="menuitem"], [role="link"], [contenteditable="true"]'

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_SELECTOR) !== null
}

/** 封面按可视区域加载：书多时不再一次性把所有 base64 封面读进渲染层。 */
function BookCover({ book }: { book: BookSummary }): JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  const frameRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!book.hasCover || src) return
    const element = frameRef.current
    if (!element) return
    let cancelled = false
    const load = (): void => {
      void bridge
        .getBookCover(book.id)
        .then((value) => {
          if (!cancelled && value) setSrc(value)
        })
        .catch(() => undefined)
    }
    if (!('IntersectionObserver' in window)) {
      // 降级路径也要交出 cleanup：否则组件在 IPC 回来之前被卸载（切筛选/删书）时，
      // `cancelled` 永远是 false，回调仍会对已卸载组件 `setSrc`。
      load()
      return () => {
        cancelled = true
      }
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect()
          load()
        }
      },
      { rootMargin: '240px' },
    )
    observer.observe(element)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [book.id, book.hasCover, src])

  // Distinguish books of the same format without changing colors on sort.
  const edition = Array.from(book.title).reduce((n, ch) => (n * 31 + ch.codePointAt(0)!) % 7, 0)
  return (
    <div data-edition={edition} ref={frameRef} className={`book-cover-frame ${book.format}${src ? ' has-cover' : ''}`}>
      {src ? (
        <img src={src} alt={`${book.title} ${t('封面')}`} loading="lazy" decoding="async" />
      ) : (
        <div className="book-cover-placeholder">
          <span>{book.title.slice(0, 14)}</span>
          <em>{book.author || t('页边')}</em>
        </div>
      )}
    </div>
  )
}

export function Library({ returnBook, section = 'home', onSample, onText, onShowAll, books, loading = false, importing, onOpen, onImport, onOpenTrash, onDelete, onRename, onCompose, onPlan, onShelfStatus, onOpenPlan, planVersion, onMerge, onSettings, onStats, demo }: LibraryProps): JSX.Element {
  useLocale()
  useEffect(() => {
    if (!returnBook || loading) return
    const frame = requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>('.book-card[data-book="' + CSS.escape(returnBook) + '"]')
      card?.scrollIntoView({block: 'nearest'})
      card?.querySelector<HTMLButtonElement>('.book-title-button')?.focus({preventScroll:true})
    })
    return () => cancelAnimationFrame(frame)
  }, [returnBook, loading])
  const [sampling, setSampling] = useState(false)
  const [favorites, saveFavorites] = useState<string[]>(() => {
    try {
      const ids: unknown = JSON.parse(localStorage.getItem('thinread:favorites') ?? '[]')
      return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
    } catch { return [] }
  })
  const [storageError, setStorageError] = useState(false)
  function toggleFavorite(id: string): void {
    const next = favorites.includes(id) ? favorites.filter(key => key !== id) : [...favorites, id]
    try {
      localStorage.setItem('thinread:favorites', JSON.stringify(next))
      saveFavorites(next)
      setStorageError(false)
    } catch { setStorageError(true) }
  }
  const [query, setQuery] = useState('')
  const [compact, setCompact] = useState(initialCompactLayout)
  const [sort, setSort] = useState<LibrarySort>('recent')
  const [shelfFilter, setShelfFilter] = useState<'all' | BookShelfStatus>('all')
  const continueBook = useMemo(() => {
    return (
      books
        .filter((book) => book.currentChapterId && book.progress < 1)
        .sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))[0] ?? null
    )
  }, [books])
  /**
   * 阅读统计。
   *
   * `getReadingSummary()` 不是纯读取：它 `load()` 解析 localStorage、遍历 RECENT_DAYS、
   * `Object.entries` 全量 reduce 出本月时长、再算 streak 并对所有书的明细排序。而这里
   * **只用到 `todaySeconds` / `weekSeconds` / `currentStreak` 三个字段**。
   * 直接写在渲染体里意味着搜索框每敲一个字符（`query` 是本组件 state）都重算一遍全量统计。
   * 依赖只留 `books`：本组件只在书架视图挂载（进阅读器即卸载重挂），书架刷新（`books` 换引用）
   * 时重算一次，阅读时长本身在书架可见期间不会变化。
   */
  const reading = useMemo(() => getReadingSummary(), [books])
  const goalMinutes = useSyncExternalStore(subscribePreferences, getDailyGoal, getDailyGoal)
  /**
   * 「刚读完的那本书」：书架是用户离开阅读器后第一眼看到的地方，读完还没成书时
   * 在这里给一次「写成文章」的提示——否则读者读完就停在书架上，不知道还能往下走。
   *
   * 只取**最近一次打开**的读完书（`lastOpenedAt` 最大），不是所有读完的书：
   * 书架上常年躺着三五本读完的书，逐本提示会变成一列横幅。已归档的不算（用户明确收起了它）。
   */
  const finishedBook = useMemo(() => {
    return (
      books
        .filter((book) => book.shelfStatus === 'finished' && book.chapterCount > 0)
        .sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))[0] ?? null
    )
  }, [books])
  const [plans, setPlans] = useState<ReadingPlanRecord[]>([])
  useEffect(() => {
    let cancelled = false
    void bridge
      .listReadingPlans()
      .then((items) => {
        if (!cancelled) setPlans(Array.isArray(items) ? items : [])
      })
      .catch(() => {
        if (!cancelled) setPlans([])
      })
    return () => {
      cancelled = true
    }
    // 只跟 `planVersion`：`listReadingPlans()` 的结果与 `books` 无关，把 `books` 放进来会让
    // 父组件每次刷新书架（新数组引用）都重新发一次 IPC 并整个替换 `plans`。书籍增删由
    // `todayPlans` 里的 `bookMap` 兜底（查不到就跳过），不需要重拉计划表。
  }, [planVersion])

  /**
   * 「今天」必须自己会往前走。
   *
   * 桌面端是常驻应用：跨过午夜后 `books`/`plans` 都不会变，把 `readingPlanDateKey()` 放在
   * `todayPlans` 的 `useMemo` 里会一直按昨天的 dateKey 计算——「今日阅读计划」显示的是
   * 前一天的内容，`find(item => item.date === today)` 也永远命不中当天。这里每分钟对一次日期键，
   * 只有真的翻天才换新值（同日不触发渲染）。
   */
  const [todayKey, setTodayKey] = useState(() => readingPlanDateKey())
  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = readingPlanDateKey()
      setTodayKey((current) => (current === next ? current : next))
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const todayPlans = useMemo(() => {
    const today = todayKey
    const bookMap = new Map(books.map((book) => [book.id, book]))
    const items: Array<{
      plan: ReadingPlanRecord
      book: BookSummary
      chapterIds: string[]
      firstChapterId: string
      chars: number
      total: number
      done: number
    }> = []
    for (const plan of plans) {
      const book = bookMap.get(plan.bookId)
      if (!book) continue
      const done = new Set(plan.done)
      const total = plan.days.reduce((sum, day) => sum + day.chapterIds.length, 0)
      if (total === 0) continue
      const day =
        plan.days.find((item) => item.date === today && item.chapterIds.some((id) => !done.has(id))) ??
        plan.days.find((item) => item.chapterIds.some((id) => !done.has(id)))
      if (!day) continue
      const remaining = day.chapterIds.filter((id) => !done.has(id))
      items.push({
        plan,
        book,
        chapterIds: remaining,
        firstChapterId: remaining[0] ?? day.chapterIds[0]!,
        // 节数用的是「今天还剩的章节」，字数也必须同源：`day.chars` 是当天全部章节的字数，
        // 读到当天后半段时会渲染出「2 节 · 约 40 分钟」这种自相矛盾的估算。
        // 按剩余章节占比折算（各章字数不等，只能是估算，文案里本来就有「约」）。
        chars: Math.round((day.chars * remaining.length) / Math.max(1, day.chapterIds.length)),
        total,
        done: plan.done.length,
      })
      if (items.length >= 3) break
    }
    return items
  }, [books, plans, todayKey])

  /**
   * 头部汇总与状态 chip 计数一次算完。
   *
   * 原来这些数字散在 JSX 里：`books.reduce(totalChars)`、`books.reduce(noteCount)`（同一行里
   * 算了两遍）、每个 chip 各 `books.filter(...).length` 一遍——书多时一次渲染十几遍全量遍历，
   * 而 `query` 每敲一个字符都会触发渲染。放进一个 memo 后「全部」与各状态计数也天然一致。
   */
  const sectionBooks = useMemo(() => {
    if (section !== 'favorites') return books
    const ids = new Set(favorites)
    return books.filter(book => ids.has(book.id))
  }, [section, books, favorites])
  const shelfTotals = useMemo(() => {
    let totalChars = 0
    let noteCount = 0
    const counts: Record<'all' | BookShelfStatus, number> = { all: sectionBooks.length, inbox: 0, reading: 0, finished: 0, archived: 0 }
    for (const book of sectionBooks) {
      totalChars += book.totalChars
      noteCount += book.noteCount
      counts[book.shelfStatus] += 1
    }
    return { totalChars, noteCount, counts }
  }, [sectionBooks])

  const visibleBooks = useMemo(() => {
    const term = query.trim().toLowerCase()
    const shelfBooks = sectionBooks.filter(book => shelfFilter === 'all' || book.shelfStatus === shelfFilter)
    const filtered = term
      ? shelfBooks.filter((book) => `${book.title} ${book.author}`.toLowerCase().includes(term))
      : shelfBooks
    // SQLite 返回的顺序已经按最近打开时间排序，这里只重排用户明确选择的维度。
    return [...filtered].sort((a, b) => {
      if (sort === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      if (sort === 'progress') return b.progress - a.progress || b.readChars - a.readChars
      if (sort === 'chars') return b.totalChars - a.totalChars
      return 0
    })
  }, [sectionBooks, query, sort, shelfFilter])

  const resume = continueBook ?? books.find(b => b.shelfStatus !== 'archived' && b.progress < 1)
  if (loading) {
    return (
      <main className="library library-loading" role="status" aria-busy="true">
        <span className="sr-only">{t('正在加载…')}</span>
        <div className="library-head">
          <div>
            <SkeletonBlock className="sk-title" />
            <SkeletonBlock className="sk-sub" />
          </div>
          <div className="library-head-actions">
            <SkeletonBlock className="sk-pill" />
            <SkeletonBlock className="sk-button" />
          </div>
        </div>
        <div className="library-toolbar">
          <SkeletonBlock className="sk-input" />
          <SkeletonBlock className="sk-select" />
        </div>
        <div className="library-shelf-filter">
          {Array.from({ length: 5 }).map((_, index) => (
            <SkeletonBlock key={index} className="sk-chip" />
          ))}
        </div>
        <div className="book-grid">
          {Array.from({ length: 6 }).map((_, index) => (
            <article key={index} className="book-card sk-book-card" aria-hidden="true">
              <div className="book-spine sk-spine" />
              <div className="book-body">
                <SkeletonBlock className="sk-w-75 sk-book-title" />
                <SkeletonBlock className="sk-w-40" />
                <SkeletonBlock className="sk-w-85" />
                <SkeletonBlock className="sk-w-60" />
                <SkeletonBlock className="sk-bar" />
              </div>
            </article>
          ))}
        </div>
      </main>
    )
  }

  if (books.length === 0) {
    return (
      <main className="welcome">
        <section className="welcome-intro">
          <PageLandscape />
          <h1>{t('把一本书读成自己的')}</h1>
          <p className="welcome-lead">{t('边读边记，随时回到原文。书和笔记保存在本机。')}</p>
          <div className="welcome-actions">
            <Button type="button" className="primary-button large" onClick={onImport} disabled={importing}>
              {importing ? t('正在解析…') : t('导入一本书')}
            </Button>
            {onSample && <Button type="button" className="ghost-button large" disabled={sampling || importing}
              onClick={async () => { setSampling(true); try { await onSample() } finally { setSampling(false) } }}>
              {t('体验示例书')}
            </Button>}
            {onText && <Button type="button" className="ghost-button large" disabled={importing} onClick={onText}>{t('粘贴文本')}</Button>}
          </div>
          <div className="welcome-links">
            <Button type="button" className="text-button" onClick={onSettings}>
              {demo ? t('配置真实模型') : t('模型设置')}
            </Button>
          </div>
          <Button type="button" className="text-button muted welcome-trash-link" onClick={onOpenTrash}>
            {t('最近删除')}
          </Button>
        </section>
        {/* 空态=教程：一句话说清路径，再用 1-2-3 步和箭头把「从导入到发出去」串起来。
            以前是三块并列说明，读起来像功能清单，不像一条可走的路径。 */}
        <p className="howto-lead">{t('三步就能把一本书变成自己的文章：')}</p>
        <ol className="howto-steps">
          <li className="howto-step">
            <span className="howto-step-index" aria-hidden="true">1</span>
            <span className="howto-step-body">
              <strong>{t('导入一本书')}</strong>
              <span>{t('拖入 EPUB、PDF 或纯文本，自动拆好章节；书和笔记都留在本机。')}</span>
            </span>
          </li>
          <li className="howto-step">
            <span className="howto-step-index" aria-hidden="true">2</span>
            <span className="howto-step-body">
              <strong>{t('读薄得到草稿和卡片')}</strong>
              <span>{t('点「读薄这一章」，AI 把正文压成带原文引用的草稿，并提炼成一张张卡片。')}</span>
            </span>
          </li>
          <li className="howto-step">
            <span className="howto-step-index" aria-hidden="true">3</span>
            <span className="howto-step-body">
              <strong>{t('成书写成文章、做分享图')}</strong>
              <span>{t('把章节和卡片整理成整本书稿，也能一键导出分享卡和小红书图文。')}</span>
            </span>
          </li>
        </ol>
        <div className="howto-actions">
          {/* 主按钮不在这里重复：上面 hero 区的「导入一本书」就是这页唯一的主行动。
              重复两个同文案的主按钮，用户会停下来想「这两个有区别吗」。 */}
          <span className="field-hint">{t('先导入，剩下的每一步都会在对应页面上提示你。')}</span>
        </div>
        {/* 高级用法降级成小字：`[[笔记标题]]` 互链不是新手要理解的概念，但不写又会让人找不到入口。 */}
        <p className="welcome-footnote">
          {t('进阶：笔记之间可以用 [[笔记标题]] 互相引用，会自动出现反向链接和相关笔记。')}
        </p>
      </main>
    )
  }

  return (
    <main className="library">
      {storageError && <p role="alert">{t('无法保存收藏')}</p>}
      {section === 'home' && resume && (
        <section className="resume-book">
          <PageLandscape />
          <BookCover key={resume.id} book={resume} />
          <div>
            <h2>{resume.title}</h2>
            <p>{resume.author || t('未知作者')} · {resume.currentChapterIdx >= 0 ? t('第')+' '+(resume.currentChapterIdx+1)+' '+t('章') : t('从头开始')} · {Math.round(resume.progress*100)}%</p>
            <Button type="button" className="primary-button" onClick={() => onOpen(resume.id)}>
              {resume.currentChapterId ? t('继续阅读') : t('开始阅读')} <Icon name="caretRight" size={14} />
            </Button>
          </div>
        </section>
      )}
      <div className="library-head shelf-title">
        <div>
          <h1>{section === 'favorites' ? t('收藏') : t('书架')}</h1>
          <p>
            {sectionBooks.length} {countUnit(sectionBooks.length, t('本书'), t('本书一'))} · {formatWords(shelfTotals.totalChars)} ·{' '}
            {shelfTotals.noteCount} {countUnit(shelfTotals.noteCount, t('条笔记'), t('条笔记一'))}
            {reading.todaySeconds >= 60 || goalMinutes > 0
              ? ` · ${t('今日阅读')} ${readingMinutes(reading.todaySeconds)}${goalMinutes > 0 ? ` / ${goalMinutes}` : ''} ${t('分钟')}`
              : ''}
            {reading.weekSeconds >= 60 ? ` · ${t('本周阅读')} ${readingMinutes(reading.weekSeconds)} ${t('分钟')}` : ''}
            {reading.currentStreak >= 2 ? ` · ${t('连续阅读')} ${reading.currentStreak} ${t('天')}` : ''}
          </p>
        </div>
        <div className="library-head-actions">
          <Button type="button" className="primary-button" onClick={onImport} disabled={importing}>
            <Icon name="plus" />
            {importing ? t('正在解析…') : t('导入新书')}
          </Button>
          <Button type="button" className="text-button muted" onClick={onStats}>
            <Icon name="stats" />
            {t('阅读统计')}
          </Button>
          {books.length >= 2 ? (
            <Button type="button" className="text-button muted" onClick={onMerge}>
              <Icon name="merge" />
              {t('合并书籍')}
            </Button>
          ) : null}
          <Button type="button" className="text-button muted" onClick={onOpenTrash}>
            <Icon name="trash" />
            {t('最近删除')}
          </Button>
        </div>
      </div>
      {/* 读完的书在书架上也给一次「下一步」：读完就停在这里是最常见的流失点。
          白名单只留本页能兑现的两个动作（跳成书页 / 继续读）。 */}
      {section === 'home' && finishedBook ? (
        <NextStepBar
          bookId={finishedBook.id}
          input={{ chapterCount: finishedBook.chapterCount, finished: true }}
          allow={['compose', 'open-reader', 'open-library']}
          onAction={(action) => {
            if (action === 'compose') onCompose(finishedBook.id)
            else if (action === 'open-reader') onOpen(finishedBook.id)
          }}
        />
      ) : null}
      {section !== 'favorites' && todayPlans.length > 0 ? (
        <section className="library-plan" aria-label={t('今日阅读计划')}>
          <div className="library-plan-head">
            <strong>{t('今日阅读计划')}</strong>
            <span>{t('按计划继续，读一点也算进度')}</span>
          </div>
          <div className="library-plan-list">
            {todayPlans.map((item) => (
              <div key={item.plan.bookId} className="library-plan-item">
                <div>
                  <strong>{item.book.title}</strong>
                  <span>
                    {item.chapterIds.length} {t('节')} · {t('约')} {readingPlanMinutes(item.chars)} {t('分钟')} ·{' '}
                    {t('已完成')} {item.done} / {item.total}
                  </span>
                </div>
                <Button
                  type="button"
                  className="ghost-button small"
                  onClick={() => onOpenPlan(item.book.id, item.firstChapterId)}
                >
                  {t('继续')} <Icon name="caretRight" size={14} />
                </Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {demo && <span className="demo-caption">{t('当前是演示模式，生成结果是示例内容。')} <Button type="button" className="text-button" onClick={onSettings}>{t('配置真实模型')}</Button></span>}
      <div className="shelf-controls">
        <div className="library-shelf-filter" role="group" aria-label={t('按阅读状态筛选')}>
          {SHELF_FILTERS.map(({ value, label }) => (
            <Button
              key={value}
              type="button"
              className={`filter-chip${shelfFilter === value ? ' is-active' : ''}`}
              aria-pressed={shelfFilter === value}
              onClick={() => setShelfFilter(value)}
            >
              {t(label)}
              <span className="filter-chip-count">{shelfTotals.counts[value]}</span>
            </Button>
          ))}
        </div>
        <div className="library-toolbar">
          <label className="shelf-search">
            <Icon name="search" />
            <Field
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('搜索书名或作者…')}
              aria-label={t('搜索书架')}
            />
          </label>
          <Select
            value={sort}
            onChange={(value) => setSort(value as LibrarySort)}
            ariaLabel={t('书架排序')}
            options={[
              { value: 'recent', label: t('最近阅读') },
              { value: 'title', label: t('书名') },
              { value: 'progress', label: t('阅读进度') },
              { value: 'chars', label: t('总字数') },
            ]}
          />
          <Button
            type="button"
            className="icon-button shelf-density"
            aria-label={t('紧凑列表')}
            title={compact ? t('封面书架') : t('紧凑列表')}
            aria-pressed={compact}
            onClick={() => {
              setCompact(!compact)
              try {
                sessionStorage.setItem(SHELF_LAYOUT_KEY, String(!compact))
              } catch {
                // Storage may be disabled. Keep the current view usable.
              }
            }}
          >
            <Icon name={compact ? 'grid' : 'list'} size={18} />
          </Button>
          {query && <span role="status">{visibleBooks.length} {t('本')}</span>}
        </div>
      </div>
      <div className={`book-grid${compact ? ' is-compact' : ''}`}>
        {visibleBooks.map((book, index) => (
          // 卡片根节点是普通容器，不再是 `role="button"`：button 是叶子角色，
          // 里面嵌着状态下拉和 4 个操作按钮时，读屏只会朗读外层按钮、内部操作全部不可发现，
          // 且内部控件获得焦点后按空格/回车还可能触发外层卡片的默认行为。
          // 键盘/读屏路径改由标题上的真实按钮承担；整卡点击只作为鼠标侧的便利入口。
          // 入场动效对全部卡片生效：错峰步进与封顶都由 297-motion.css 的 token 决定
          // （每项 40ms、总延迟封顶 240ms），长列表的尾巴不会比前 6 张多等。
          <article
            key={book.id}
            className="book-card fade-up"
            data-book={book.id}
            onContextMenu={e => {
              e.preventDefault()
              const trigger = e.currentTarget.querySelector<HTMLButtonElement>('.book-options')
              trigger?.focus({preventScroll:true})
              trigger?.click()
            }}
            style={{ '--stagger-index': index } as CSSProperties}
            onClick={(event) => {
              // 只处理「点在卡片空白处」：点击来自任何可交互后代时不动。
              // 这样新增子控件不必依赖自己 stopPropagation 也不会误触发打开书籍。
              if (event.target !== event.currentTarget && isInteractiveTarget(event.target)) return
              onOpen(book.id)
            }}
          >
            <BookCover book={book} />
            <div className="book-body">
              <div className="book-heading">
                <h3>
                  <Button
                    type="button"
                    className="book-title-button"
                    title={book.title}
                    // 外观兜底移入 240-bookshelf.css 的 `.book-title-button`（继承字号字色、
                    // 去按钮底、左对齐），hover 变色挂在父级 h3 上以避开按钮UA样式。
                    onClick={() => onOpen(book.id)}
                  >
                    {book.title}
                  </Button>
                </h3>
              </div>
              <p className="book-author">{book.author || t('未知作者')}</p>
              {favorites.includes(book.id) && <span className="saved-heart"><Icon name="heart" label={t('收藏')} /></span>}
              <div
                className="progress-track"
                role="progressbar"
                aria-label={`${book.title} ${t('的阅读进度')}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(book.progress * 100)}
              >
                <div className="progress-fill" style={{ width: `${Math.round(book.progress * 100)}%` }} />
              </div>
              <div className="book-actions">
                <span>
                  {book.progress > 0
                    ? `${t('已读')} ${Math.round(book.progress * 100)}% · ${formatWords(book.readChars)}`
                    : t('尚未开始')}
                </span>
                <BookActions title={book.title} favorite={favorites.includes(book.id)} onFavorite={() => toggleFavorite(book.id)}>
                <div className="book-status-row">
                  <Select
                    className="book-status-select"
                    value={book.shelfStatus}
                    onChange={(value) => onShelfStatus(book.id, value as BookShelfStatus)}
                    ariaLabel={`${book.title} ${t('阅读状态')}`}
                    options={[
                      { value: 'inbox', label: t('待读') },
                      { value: 'reading', label: t('在读') },
                      { value: 'finished', label: t('读完') },
                      { value: 'archived', label: t('已归档') },
                    ]}
                  />
                </div>
              <div className="book-meta">
                <span>{formatWords(book.totalChars)}</span>
                <span>{book.chapterCount} {countUnit(book.chapterCount, t('节'), t('节一'))}</span>
                {book.hiddenChapterCount > 0 ? <span>{t('已隐藏')} {book.hiddenChapterCount}</span> : null}
                <span>{book.noteCount} {countUnit(book.noteCount, t('条笔记'), t('条笔记一'))}</span>
                <span className="book-format">
                  <Icon name={FORMAT_ICON[book.format] ?? 'formatText'} size={14} />
                  {book.format.toUpperCase()}
                </span>
                {/* 没设置体裁时不显示标签：「自动判断」是系统内部的默认值，
                    读者看到它只会以为分类出了错。真要改体裁在书籍详情里改。 */}
                {book.genre && book.genre !== 'auto' ? <span>{bookGenreLabel(book.genre)}</span> : null}
              </div>
                <span className="book-action-buttons">
                  <Button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      onPlan(book)
                    }}
                  >
                    {t('计划')}
                  </Button>
                  <Button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      onCompose(book.id)
                    }}
                  >
                    {t('成书')}
                  </Button>
                  <Button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      onRename(book)
                    }}
                  >
                    {t('改名')}
                  </Button>
                  <Button
                    type="button"
                    className="text-button danger"
                    onClick={() => {
                      void confirmDialog({
                        title: t('移除书籍'),
                        message: `${t('从书架移除')}《${book.title}》${t('？书、章节和笔记会一起进入书籍回收站，30 天内可以恢复。')}`,
                        confirmLabel: t('移除'),
                        danger: true,
                      }).then((confirmed) => {
                        if (confirmed) onDelete(book.id)
                      })
                    }}
                  >
                    {t('移除')}
                  </Button>
                </span>
                </BookActions>
              </div>
            </div>
          </article>
        ))}
        {visibleBooks.length === 0 ? (
          <EmptyState
            className="library-filter-empty"
            scene="shelf"
            hint={
              section === 'favorites' && !query && shelfFilter === 'all' ? t('在书籍菜单中收藏一本书，它就会出现在这里。') : query.trim()
                ? `${t('没有匹配')}「${query.trim()}」${t('的书。')}`
                : `「${t(SHELF_FILTERS.find((item) => item.value === shelfFilter)?.label ?? '全部')}」${t('分类下还没有书。')}`
            }
          >
            <Button
              type="button"
              className="ghost-button small"
              onClick={() => {
                if (section === 'favorites') onShowAll?.()
                setQuery('')
                setShelfFilter('all')
              }}
            >
              {t('查看全部书籍')}
            </Button>
          </EmptyState>
        ) : null}
      </div>
    </main>
  )
}
