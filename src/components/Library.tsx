import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type JSX } from 'react'
import type { BookShelfStatus, BookSummary, ReadingPlanRecord } from '../../shared/types.js'
import { bookGenreLabel } from '../lib/genres.js'
import { countUnit, getLocale, t, useLocale } from '../lib/i18n.js'
import { getDailyGoal, subscribePreferences } from '../lib/preferences.js'
import { readingPlanDateKey, readingPlanMinutes } from '../lib/reading-plan.js'
import { getReadingSummary, readingMinutes } from '../lib/reading-stats.js'
import { confirmDialog } from './ConfirmDialog.js'
import { NextStepBar } from './NextStepBar.js'
import { Select } from './Select.js'
import { SkeletonBlock } from './Skeleton.js'

interface LibraryProps {
  books: BookSummary[]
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

  return (
    <div ref={frameRef} className={`book-cover-frame ${book.format}`}>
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

export function Library({ books, loading = false, importing, onOpen, onImport, onOpenTrash, onDelete, onRename, onCompose, onPlan, onShelfStatus, onOpenPlan, planVersion, onMerge, onSettings, onStats, demo }: LibraryProps): JSX.Element {
  useLocale()
  const [query, setQuery] = useState('')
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
  const shelfTotals = useMemo(() => {
    let totalChars = 0
    let noteCount = 0
    const counts: Record<'all' | BookShelfStatus, number> = { all: books.length, inbox: 0, reading: 0, finished: 0, archived: 0 }
    for (const book of books) {
      totalChars += book.totalChars
      noteCount += book.noteCount
      counts[book.shelfStatus] += 1
    }
    return { totalChars, noteCount, counts }
  }, [books])

  const visibleBooks = useMemo(() => {
    const term = query.trim().toLowerCase()
    const shelfBooks = shelfFilter === 'all' ? books : books.filter((book) => book.shelfStatus === shelfFilter)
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
  }, [books, query, sort, shelfFilter])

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
        <div className="welcome-mark">{t('页边')}</div>
        <h1>{t('把一本书读成自己的')}</h1>
        <p className="welcome-lead">
          {t(
            'AI 先替你读一遍，生成带原文引用的笔记草稿；你边读边改、补充、把想法连起来。 书和笔记都在本地。当前默认是演示模式，不需要 API Key；要使用真实模型，点下方「配置模型」。',
          )}
        </p>
        <div className="welcome-actions">
          <button type="button" className="primary-button large" onClick={onImport} disabled={importing}>
            {importing ? t('正在解析…') : t('导入一本书')}
          </button>
          <button type="button" className="ghost-button large" onClick={onSettings}>
            {demo ? t('配置真实模型') : t('模型设置')}
          </button>
        </div>
        <button type="button" className="text-button muted welcome-trash-link" onClick={onOpenTrash}>
          {t('最近删除')}
        </button>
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
          <li className="howto-arrow" aria-hidden="true">→</li>
          <li className="howto-step">
            <span className="howto-step-index" aria-hidden="true">2</span>
            <span className="howto-step-body">
              <strong>{t('读薄得到草稿和卡片')}</strong>
              <span>{t('点「读薄这一章」，AI 把正文压成带原文引用的草稿，并提炼成一张张卡片。')}</span>
            </span>
          </li>
          <li className="howto-arrow" aria-hidden="true">→</li>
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
      {demo ? (
        <div className="library-demo-banner">
          <span>{t('当前是演示模式，生成结果是示例内容。')}</span>
          <button type="button" className="text-button" onClick={onSettings}>
            {t('配置真实模型')}
          </button>
        </div>
      ) : null}
      <div className="library-head">
        <div>
          <h1>{t('书架')}</h1>
          <p>
            {books.length} {countUnit(books.length, t('本书'), t('本书一'))} · {formatWords(shelfTotals.totalChars)} ·{' '}
            {shelfTotals.noteCount} {countUnit(shelfTotals.noteCount, t('条笔记'), t('条笔记一'))}
            {reading.todaySeconds >= 60 || goalMinutes > 0
              ? ` · ${t('今日阅读')} ${readingMinutes(reading.todaySeconds)}${goalMinutes > 0 ? ` / ${goalMinutes}` : ''} ${t('分钟')}`
              : ''}
            {reading.weekSeconds >= 60 ? ` · ${t('本周阅读')} ${readingMinutes(reading.weekSeconds)} ${t('分钟')}` : ''}
            {reading.currentStreak >= 2 ? ` · ${t('连续阅读')} ${reading.currentStreak} ${t('天')}` : ''}
          </p>
        </div>
        <div className="library-head-actions">
          <button type="button" className="text-button muted" onClick={onStats}>
            {t('阅读统计')}
          </button>
          {books.length >= 2 ? (
            <button type="button" className="ghost-button" onClick={onMerge}>
              {t('合并书籍')}
            </button>
          ) : null}
          <button type="button" className="text-button muted" onClick={onOpenTrash}>
            {t('最近删除')}
          </button>
          <button type="button" className="primary-button" onClick={onImport} disabled={importing}>
            {importing ? t('正在解析…') : t('导入新书')}
          </button>
        </div>
      </div>
      <div className="library-toolbar">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('搜索书名或作者…')}
          aria-label={t('搜索书架')}
        />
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
        <span>{visibleBooks.length} {t('本')}</span>
      </div>
      <div className="library-shelf-filter" role="group" aria-label={t('按阅读状态筛选')}>
        {([
          ['all', t('全部')],
          ['inbox', t('待读')],
          ['reading', t('在读')],
          ['finished', t('读完')],
          // 卡片内的状态下拉可以选「已归档」，这里必须给出对应 chip：
          // 否则归档书只能靠「全部」翻找，而「全部」计数含归档书、各状态计数之和却不含，
          // 用户会以为有书丢了。
          ['archived', t('已归档')],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`filter-chip${shelfFilter === value ? ' is-active' : ''}`}
            aria-pressed={shelfFilter === value}
            onClick={() => setShelfFilter(value)}
          >
            {label}
            <span className="filter-chip-count">{shelfTotals.counts[value]}</span>
          </button>
        ))}
      </div>
      {continueBook ? (
        <section className="library-continue" aria-label={t('继续阅读')}>
          <div className="library-continue-main">
            <span className="library-continue-kicker">{t('继续阅读')}</span>
            <strong>{continueBook.title}</strong>
            <span>
              {continueBook.currentChapterIdx >= 0
                ? `${t('第')} ${continueBook.currentChapterIdx + 1} ${t('章')}`
                : t('从头开始')}
              {' · '}
              {t('已读')} {Math.round(continueBook.progress * 100)}%
            </span>
          </div>
          <button type="button" className="primary-button small" onClick={() => onOpen(continueBook.id)}>
            {t('继续')}
          </button>
        </section>
      ) : null}
      {/* 读完的书在书架上也给一次「下一步」：读完就停在这里是最常见的流失点。
          白名单只留本页能兑现的两个动作（跳成书页 / 继续读）。 */}
      {finishedBook ? (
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
      {todayPlans.length > 0 ? (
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
                <button
                  type="button"
                  className="ghost-button small"
                  onClick={() => onOpenPlan(item.book.id, item.firstChapterId)}
                >
                  {t('继续')}
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <div className="book-grid">
        {visibleBooks.map((book, index) => (
          // 卡片根节点是普通容器，不再是 `role="button"`：button 是叶子角色，
          // 里面嵌着状态下拉和 4 个操作按钮时，读屏只会朗读外层按钮、内部操作全部不可发现，
          // 且内部控件获得焦点后按空格/回车还可能触发外层卡片的默认行为。
          // 键盘/读屏路径改由标题上的真实按钮承担；整卡点击只作为鼠标侧的便利入口。
          // 入场动效只给首屏前 8 张（45ms 步进，总时长压在 ~700ms 内；reduced-motion 由
          // 010 的全局兜底关停），更靠后的卡片不参与错峰、直接可见。
          <article
            key={book.id}
            className={index < 8 ? 'book-card fade-up' : 'book-card'}
            style={index < 8 ? { animationDelay: `${index * 45}ms` } : undefined}
            onClick={(event) => {
              // 只处理「点在卡片空白处」：点击来自任何可交互后代时不动。
              // 这样新增子控件不必依赖自己 stopPropagation 也不会误触发打开书籍。
              if (event.target !== event.currentTarget && isInteractiveTarget(event.target)) return
              onOpen(book.id)
            }}
          >
            <BookCover book={book} />
            <div className="book-body">
              <h3>
                <button
                  type="button"
                  className="book-title-button"
                  // 外观兜底移入 240-bookshelf.css 的 `.book-title-button`（继承字号字色、
                  // 去按钮底、左对齐），hover 变色挂在父级 h3 上以避开按钮UA样式。
                  onClick={() => onOpen(book.id)}
                >
                  {book.title}
                </button>
              </h3>
              <p className="book-author">{book.author || t('未知作者')}</p>
              <div className="book-status-row">
                <span className="book-status-label">{t('状态')}</span>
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
                <span>{book.format.toUpperCase()}</span>
                <span>{t(bookGenreLabel(book.genre))}</span>
              </div>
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
                <span className="book-action-buttons">
                  <button
                    type="button"
                    className="text-button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onPlan(book)
                    }}
                  >
                    {t('计划')}
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onCompose(book.id)
                    }}
                  >
                    {t('成书')}
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onRename(book)
                    }}
                  >
                    {t('改名')}
                  </button>
                  <button
                    type="button"
                    className="text-button danger"
                    onClick={(event) => {
                      event.stopPropagation()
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
                  </button>
                </span>
              </div>
            </div>
          </article>
        ))}
        {visibleBooks.length === 0 ? (
          <p className="library-filter-empty">{t('没有匹配')}「{query.trim()}」{t('的书。')}</p>
        ) : null}
      </div>
    </main>
  )
}
