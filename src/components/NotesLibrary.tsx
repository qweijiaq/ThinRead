import { Button, Field } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { BookSummary, LibraryNote, LibraryNoteAudit, NoteAuditFilter, NoteKind, TagCount } from '../../shared/types.js'
import { countUnit, t, useLocale } from '../lib/i18n.js'
import { snippet } from '../lib/links.js'
import { noteDisplayTitle, titleRepeatsContent } from '../lib/note-display.js'
import { NoteTrashDialog } from './NoteTrashDialog.js'
import { ChevronIcon } from './Icon.js'
import { relativeDateTime } from './locale-date.js'
import { Select } from './Select.js'
import { TagList } from './TagList.js'

interface NotesLibraryProps {
  onExplore?(term: string): void
  books: BookSummary[]
  onBack(): void
  onOpen(note: LibraryNote): void
  onShare(note: LibraryNote): void
  onShareDeck(notes: LibraryNote[]): void
}

const PAGE_SIZE = 30

/**
 * 一次最多勾选（并分享/导出）的笔记条数（#237）。
 * 原先 `12` 字面量在「上限判断 / 全选当前页的 slice / 按钮计数 / 两条提示文案」里各写一遍，
 * 文案里的 12 更是和逻辑脱钩：调了上限却忘记改文案，用户看到的规则就是错的。
 * 两处提示改成带 `{count}` 占位符的整句，数字只有这一个出处。
 */
const MAX_SELECTION = 12

/**
 * 筛选条件（尤其是逐字符输入的搜索词）到真正发 IPC 之间的去抖间隔。
 *
 * 列表请求一直有这个去抖，但上面的审计聚合（`getLibraryNoteAudit`：两次全表 `COUNT`/`SUM`
 * 加一次 `chapters LEFT JOIN notes`）原来是**每次按键立刻发一次**——搜索是「标题或内容」的
 * 包含匹配，聚合成本随笔记量线性涨，连续输入 10 个字符就是 10 次全量统计压在主进程与
 * SQLite 上。两处共用同一个常量，避免「列表延后 180ms、统计立刻发」的错位。
 */
const FILTER_DEBOUNCE_MS = 180

/**
 * 模块级常量里**不要**调 `t()`：`t()` 在 import 时刻求值，值会永久冻结在那一刻（以后再切
 * 语言不会重算），而渲染处又做一次 `t(...)`，等于把英文串当中文 key 再查一遍必然 miss。
 * 这里只存中文原文，翻译统一发生在渲染处（`useLocale()` 已订阅，切语言会重渲染）。
 */
const KIND_LABEL: Record<NoteKind, string> = {
  condensed: '读薄稿',
  summary: '摘要',
  claim: '论点',
  point: '知识点',
  question: '问题',
  thought: '想法',
  highlight: '划线',
}

const KIND_OPTIONS: Array<{ value: NoteKind | ''; label: string }> = [
  { value: '', label: '全部类型' },
  { value: 'point', label: '知识点' },
  { value: 'claim', label: '论点' },
  { value: 'summary', label: '摘要' },
  { value: 'question', label: '问题' },
  { value: 'thought', label: '想法' },
  { value: 'highlight', label: '划线' },
  { value: 'condensed', label: '读薄稿' },
]

export function NotesLibrary({ onExplore, books, onBack, onOpen, onShare, onShareDeck }: NotesLibraryProps): JSX.Element {
  useLocale()
  const [layout, setLayout] = useState<'cards' | 'timeline' | 'books'>('cards')
  const [advanced, setAdvanced] = useState(false)
  const [review, setReview] = useState<LibraryNote | null>(null)
  const [notes, setNotes] = useState<LibraryNote[]>([])
  const [tags, setTags] = useState<TagCount[]>([])
  const [audit, setAudit] = useState<LibraryNoteAudit | null>(null)
  const [auditFilter, setAuditFilter] = useState<NoteAuditFilter | ''>('')
  const [query, setQuery] = useState('')
  const [bookId, setBookId] = useState('')
  const [kind, setKind] = useState<NoteKind | ''>('')
  const [tag, setTag] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [page, setPage] = useState(0)
  const [total, setTotal] = useState(0)
  const [sort, setSort] = useState<'updated' | 'created' | 'title' | 'book'>('updated')
  const tagStripRef = useRef<HTMLDivElement | null>(null)
  const [tagScroll, setTagScroll] = useState({ left: false, right: false })
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [trashOpen, setTrashOpen] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  // 标签集合与计数同样跟着 `refreshTick` 走：回收站恢复/彻底删除后，笔记与审计数字会刷新，
  // 标签条若还停在旧值，用户能看到已失效的筛选项、计数也与「全部标签」下的结果不一致（#103）。
  useEffect(() => {
    void bridge
      .listLibraryTags(bookId || null)
      .then(setTags)
      .catch(() => setTags([]))
  }, [bookId, refreshTick])

  useEffect(() => {
    let cancelled = false
    // 与下面的列表请求共用同一个去抖：审计是两次全量 COUNT/SUM，按键级并发对它最贵。
    const timer = window.setTimeout(() => {
      void bridge
        .getLibraryNoteAudit({
          bookId: bookId || null,
          kind: kind || null,
          tag,
          query: query.trim() || undefined,
        })
        .then((result) => {
          if (!cancelled) setAudit(result)
        })
        .catch(() => {
          if (!cancelled) setAudit(null)
        })
    }, FILTER_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [bookId, kind, tag, query, refreshTick])

  useEffect(() => {
    setPage(0)
    setSelected(new Set())
  }, [bookId, kind, tag, query, auditFilter, sort])

  // 列表内容重载（翻页 / 回收站恢复或彻底删除后的 refreshTick）都要清空多选：
  // 否则 `selected` 里会残留已删除或不在当前列表的 id，「已选 N/上限」与实际条数不一致，
  // 分享按钮可点却直接 return，导出还会把看不见的 id 一并传给主进程（#104）。
  useEffect(() => {
    setSelected(new Set())
  }, [page, refreshTick])

  useEffect(() => {
    const element = tagStripRef.current
    if (!element) {
      setTagScroll({ left: false, right: false })
      return
    }
    const update = () => {
      setTagScroll({
        left: element.scrollLeft > 4,
        right: element.scrollLeft + element.clientWidth < element.scrollWidth - 4,
      })
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      element.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [tags, bookId])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => {
      void bridge
        .listLibraryNotesPage({
          bookId: bookId || null,
          kind: kind || null,
          tag,
          query: query.trim() || undefined,
          audit: auditFilter || null,
          sort,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        })
        .then((result) => {
          if (cancelled) return
          setNotes(result.items)
          setTotal(result.total)
          setError(null)
          const lastPage = Math.max(0, Math.ceil(result.total / PAGE_SIZE) - 1)
          if (page > lastPage) setPage(lastPage)
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, FILTER_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [bookId, kind, tag, query, page, auditFilter, sort, refreshTick])

  /**
   * `notice`/`error` 只描述「刚才那一次操作」：换筛选、翻页、进出多选之后它们就不再适用。
   * 原来这两个 state 只写不清，「已导出 /path」「没有可导出的笔记」会长期挂在界面上，
   * `role="status"`/`role="alert"` 还会让读屏反复播报，用户以为当前操作也失败了。
   * 列表拉取失败时下面的 effect 会重新写入 error，所以这里放宽地一起清掉。
   */
  useEffect(() => {
    setNotice(null)
    setError(null)
  }, [auditFilter, bookId, kind, page, query, selectMode, sort, tag])

  function toggleSelected(id: string): void {
    // 上限判断放在事件处理里，updater 保持纯函数：StrictMode/并发渲染会重放 updater，
    // 在里面调度 notice（还会漏 clearTimeout）会重复触发副作用（#105）。
    if (selected.has(id)) {
      setSelected((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
      return
    }
    if (selected.size >= MAX_SELECTION) {
      setNotice(t('一次最多选择 {count} 条笔记。').replace('{count}', String(MAX_SELECTION)))
      return
    }
    setSelected((current) => new Set(current).add(id))
  }

  function selectAllVisible(): void {
    const ids = notes.slice(0, MAX_SELECTION).map((note) => note.id)
    setSelected(new Set(ids))
    if (notes.length > MAX_SELECTION) {
      setNotice(
        t('已选当前页前 {count} 条；一次最多 {count} 条。').replaceAll('{count}', String(MAX_SELECTION)),
      )
    }
  }

  function scrollTags(direction: 1 | -1): void {
    tagStripRef.current?.scrollBy({ left: direction * 260, behavior: 'smooth' })
  }

  function exitSelectMode(): void {
    setSelectMode(false)
    setSelected(new Set())
  }

  function shareSelected(): void {
    const chosen = notes.filter((note) => selected.has(note.id))
    if (chosen.length < 2) return
    onShareDeck(chosen)
  }

  async function exportMarkdown(): Promise<void> {
    if (exporting) return
    if (selectMode && selected.size === 0) {
      // 校验提示走 notice（与 `toggleSelected`/`selectAllVisible` 的「一次最多 N 条」一致）：
      // 放到 `role="alert"` 的 error 通道里会读屏播报成「操作失败」，语义不对。
      setNotice(t('先选择要导出的笔记。'))
      return
    }
    setExporting(true)
    setError(null)
    setNotice(null)
    try {
      const result = await bridge.exportNotesMarkdown({
        bookId: bookId || null,
        kind: kind || null,
        tag,
        query: query.trim() || undefined,
        audit: auditFilter || null,
        ...(selectMode ? { ids: [...selected] } : {}),
      })
      if (result.canceled) return
      if (!result.saved || result.count === 0) {
        setNotice(t('没有可导出的笔记。'))
        return
      }
      setNotice(`${t('已导出')} ${result.count} ${t('条笔记到')} ${result.path}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setExporting(false)
    }
  }

  function clearFilters(): void {
    setQuery('')
    setBookId('')
    setKind('')
    setTag(null)
    setAuditFilter('')
  }

  function toggleAuditFilter(next: NoteAuditFilter): void {
    setAuditFilter((current) => (current === next ? '' : next))
  }

  // Deterministic for the local calendar day, independent of filtering and pagination.
  useEffect(() => {
    let active = true
    async function loadReview(): Promise<void> {
      const {total: count} = await bridge.listLibraryNotesPage({sort:'created', limit:1, offset:0})
      if (!count || !active) { if (active) setReview(null); return }
      const now = new Date()
      const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000
      const result = await bridge.listLibraryNotesPage({sort:'created', limit:1, offset:day % count})
      if (active) setReview(result.items[0] ?? null)
    }
    void loadReview().catch(() => { if (active) setReview(null) })
    return () => { active = false }
  }, [refreshTick])
  const hasFilters = Boolean(query.trim() || bookId || kind || tag || auditFilter)

  return (
    <main className="notes-library">
      <div className="notes-library-head">
        <div>
          <h1>{t('笔记库')}</h1>
          <p>
            {total} {countUnit(total, t('条笔记'), t('条笔记一'))} · {books.length} {countUnit(books.length, t('本书'), t('本书一'))}
          </p>
        </div>
        <div className="notes-library-actions">
          {selectMode ? (
            <>
              <Button type="button" className="ghost-button" onClick={exitSelectMode}>
                {t('取消多选')}
              </Button>
              <Button type="button" className="ghost-button" onClick={selectAllVisible} disabled={notes.length === 0}>
                {t('全选本页')}
              </Button>
              <Button
                type="button"
                className="primary-button"
                onClick={shareSelected}
                disabled={selected.size < 2}
              >
                {t('长图')} · {t('已选')} {selected.size}/{MAX_SELECTION}
              </Button>
              <Button
                type="button"
                className="ghost-button"
                onClick={() => void exportMarkdown()}
                disabled={exporting || selected.size === 0}
              >
                {exporting ? t('正在导出…') : t('导出选中')}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" className="ghost-button" onClick={() => setTrashOpen(true)}>
                {t('回收站')}
              </Button>
              <Button type="button" className="ghost-button" onClick={() => setSelectMode(true)}>
                {t('多选')}
              </Button>
              <Button
                type="button"
                className="ghost-button"
                onClick={() => void exportMarkdown()}
                disabled={exporting || total === 0}
              >
                {exporting ? t('正在导出…') : t('导出 Markdown')}
              </Button>
              <Button type="button" className="ghost-button" onClick={onBack}>
                {t('返回')}
              </Button>
            </>
          )}
        </div>
      </div>

      {review && !selectMode && !hasFilters && <section className="review-strip">
        <Button type="button" onClick={() => onOpen(review)}>
          <strong>{t('每日回顾')}</strong>
          <span>{snippet((review.quote || review.content || review.title).replace(/^#{1,6}\s+/, ''), 90)}</span>
          <small>{review.bookTitle}</small>
        </Button>
        {onExplore && <Button type="button" className="ghost-button" onClick={() => onExplore(review.tags[0] || review.title)}>{t('发现联系')}</Button>}
      </section>}
      <div className="notes-filters">
        <div className="notes-layout">
          {(['cards', 'timeline', 'books'] as const).map((mode,i) =>
            <Button key={mode} type="button" aria-pressed={layout===mode} onClick={() => {
              setLayout(mode)
              setSort(mode==='books' ? 'book' : mode==='timeline' ? 'created' : 'updated')
            }}>{[t('卡片墙'),t('时间流'),t('按书整理')][i]}</Button>)}
          <Button type="button" aria-expanded={advanced} onClick={() => setAdvanced(v => !v)}>
            {t('高级筛选')}{auditFilter ? ' · 1' : ''}
          </Button>
        </div>
      <div className="notes-toolbar">
        <Field
          className="notes-filter-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('筛选标题或内容…')}
          aria-label={t('筛选笔记')}
        />
        <Select
          className="filter-select"
          value={bookId}
          onChange={(value) => {
            setBookId(value)
            setTag(null)
          }}
          ariaLabel={t('按书筛选')}
          options={[{ value: '', label: t('全部书') }, ...books.map((book) => ({ value: book.id, label: book.title }))]}
        />
        <Select
          className="filter-select"
          value={kind}
          onChange={(value) => setKind(value as NoteKind | '')}
          ariaLabel={t('按类型筛选')}
          options={KIND_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))}
        />
        <Select
          className="filter-select"
          value={sort}
          onChange={(value) => { setLayout('cards'); setSort(value as 'updated' | 'created' | 'title' | 'book') }}
          ariaLabel={t('排序')}
          options={[
            { value: 'updated', label: t('最近更新') },
            { value: 'created', label: t('创建时间') },
            { value: 'title', label: t('按标题') },
            { value: 'book', label: t('按书名') },
          ]}
        />
      </div>

      {tags.length > 0 ? (
        <div className="tag-filter-wrap">
          <Button
            type="button"
            className="tag-scroll"
            onClick={() => scrollTags(-1)}
            disabled={!tagScroll.left}
            aria-label={t('向左滚动标签')}
          >
            <ChevronIcon direction="left" />
          </Button>
          <div className="tag-filter" ref={tagStripRef}>
            <Button type="button" className={tag === null ? 'is-active' : ''} onClick={() => setTag(null)}>
              {t('全部标签')}
            </Button>
            {tags.map((item) => (
              <Button
                key={item.tag}
                type="button"
                className={tag === item.tag ? 'is-active' : ''}
                onClick={() => setTag((current) => (current === item.tag ? null : item.tag))}
              >
                {item.tag}
                <span>{item.count}</span>
              </Button>
            ))}
          </div>
          <Button
            type="button"
            className="tag-scroll"
            onClick={() => scrollTags(1)}
            disabled={!tagScroll.right}
            aria-label={t('向右滚动标签')}
          >
            <ChevronIcon direction="right" />
          </Button>
        </div>
      ) : null}
      </div>

      {advanced && audit ? (
        <div className="notes-audit" role="group" aria-label={t('笔记审计')}>
          <span className="notes-audit-title">{t('笔记审计')}</span>
          <span>{audit.notes} {t('条笔记')}</span>
          <Button
            type="button"
            className={auditFilter === 'unverified' ? 'is-active' : ''}
            onClick={() => toggleAuditFilter('unverified')}
            disabled={audit.unverified === 0}
          >
            {t('待核对')} {audit.unverified}
          </Button>
          <Button
            type="button"
            className={auditFilter === 'noQuote' ? 'is-active' : ''}
            onClick={() => toggleAuditFilter('noQuote')}
            disabled={audit.noQuote === 0}
          >
            {t('无引用')} {audit.noQuote}
          </Button>
          <Button
            type="button"
            className={auditFilter === 'edited' ? 'is-active' : ''}
            onClick={() => toggleAuditFilter('edited')}
            disabled={audit.edited === 0}
          >
            {t('人工修改')} {audit.edited}
          </Button>
          <span className="notes-audit-coverage">
            {t('有笔记')} {audit.chapterWithNotes}/{audit.chapterTotal} {t('章')} · {t('读薄覆盖')} {audit.chapterWithCondensed}/{audit.chapterTotal} {t('章')}
          </span>
        </div>
      ) : null}

      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}

      <div className="notes-result-bar">
        <span>
          {loading
            ? t('正在筛选…')
            : `${t('第')} ${page + 1} / ${Math.max(1, Math.ceil(total / PAGE_SIZE))} ${t('页')} · ${t('共')} ${total} ${t('条')}`}
        </span>
        {hasFilters ? (
          <Button type="button" className="text-button muted" onClick={clearFilters}>
            {t('清除筛选')}
          </Button>
        ) : null}
      </div>

      {loading && notes.length === 0 ? (
        <div className="notes-library-list notes-skeleton" aria-hidden="true">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="skeleton-card">
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      ) : notes.length === 0 ? (
        hasFilters ? (
          <p className="notes-library-empty">
            {t('没有符合筛选条件的笔记。清除筛选，或换个关键词再看看。')}
          </p>
        ) : (
          // 空态=教程：无筛选（也就是这个人的笔记库真的还是空的）时给一条可走的路径，
          // 有筛选时只给「换个关键词」——那时候用户已经知道要什么，不该再讲一遍教程。
          <div className="notes-library-empty howto">
            <p className="howto-lead">{t('笔记是这样长出来的：')}</p>
            <ol className="howto-steps">
              <li className="howto-step">
                <span className="howto-step-index" aria-hidden="true">1</span>
                <span className="howto-step-body">
                  <strong>{t('先打开一本书')}</strong>
                  <span>{t('书架里挑一本，读到哪里都可以停下来。')}</span>
                </span>
              </li>
              <li className="howto-arrow" aria-hidden="true">→</li>
              <li className="howto-step">
                <span className="howto-step-index" aria-hidden="true">2</span>
                <span className="howto-step-body">
                  <strong>{t('选中文字记想法')}</strong>
                  <span>{t('划线或写一句自己的话，都是笔记。')}</span>
                </span>
              </li>
              <li className="howto-arrow" aria-hidden="true">→</li>
              <li className="howto-step">
                <span className="howto-step-index" aria-hidden="true">3</span>
                <span className="howto-step-body">
                  <strong>{t('让 AI 出读薄稿和卡片')}</strong>
                  <span>{t('在「本章笔记」点「读薄这一章」，卡片就进这里。')}</span>
                </span>
              </li>
            </ol>
            <div className="howto-actions">
              <Button type="button" className="primary-button" onClick={onBack}>
                {t('回书架挑一本')}
              </Button>
            </div>
          </div>
        )
      ) : (
        <>
        <div className={`notes-library-list layout-${layout}`}>
          {notes.map((note, index) => {
            const statement = titleRepeatsContent(note)
            const displayTitle = statement ? noteDisplayTitle(note) : note.title
            const updated = relativeDateTime(note.updatedAt)
            const group = (n: LibraryNote) => layout === 'books' ? n.bookTitle : new Date(n.createdAt).toLocaleDateString()
            const previous = notes[index-1]
            const heading = layout !== 'cards' && (!previous || group(previous) !== group(note))
            return (
              // 入场错峰只给首屏前 8 行（45ms 步进，同书架网格口径；reduced-motion 由
              // 010 全局兜底关停），动画挂在 wrap 上让「卡片+分享按钮」整体上浮。
              <div
                key={note.id}
                data-group={heading ? group(note) : undefined}
                className={`library-note-wrap${selectMode ? ' is-selecting' : ''}${index < 8 ? ' fade-up' : ''}`}
                style={index < 8 ? { animationDelay: `${index * 45}ms` } : undefined}
              >
                {selectMode ? (
                  <span className={`library-note-check${selected.has(note.id) ? ' is-on' : ''}`}>
                    {selected.has(note.id) ? '✓' : ''}
                  </span>
                ) : null}
                <Button
                  type="button"
                  className={`library-note kind-${note.kind}${selected.has(note.id) ? ' is-selected' : ''}`}
                  onClick={() => (selectMode ? toggleSelected(note.id) : onOpen(note))}
                >
                  <span className="library-note-top">
                    <span className={`kind-badge kind-${note.kind}`}>{t(KIND_LABEL[note.kind])}</span>
                    <span className={`library-note-title${statement ? ' is-statement' : ''}`} data-tip={displayTitle}>
                      {displayTitle}
                    </span>
                    <span className="library-note-date" data-tip={updated.full}>
                      {updated.label || note.updatedAt.slice(0, 10)}
                    </span>
                  </span>
                  <span className="library-note-meta">
                    {note.bookTitle}
                    {note.chapterTitle ? ` · ${note.chapterTitle}` : ''}
                  </span>
                  {statement ? null : <span className="library-note-snippet">{snippet(note.content, 160).replace(/^#{1,6}\s+/, '')}</span>}
                  {note.tags.length > 0 ? (
                    <TagList tags={note.tags} maxVisible={3} className="library-note-tags" />
                  ) : null}
                </Button>
                {selectMode ? null : (
                  <Button type="button" className="library-note-share" onClick={() => onShare(note)} title={t('分享这张卡片')}>
                    {t('分享')}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
        {Math.ceil(total / PAGE_SIZE) > 1 ? (
          <div className="library-pager">
            <Button type="button" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>
              {t('上一页')}
            </Button>
            <span>
              {page + 1} / {Math.ceil(total / PAGE_SIZE)}
            </span>
            <Button
              type="button"
              disabled={page + 1 >= Math.ceil(total / PAGE_SIZE)}
              onClick={() => setPage((current) => current + 1)}
            >
              {t('下一页')}
            </Button>
          </div>
        ) : null}
        </>
      )}
      <NoteTrashDialog
        open={trashOpen}
        onClose={() => setTrashOpen(false)}
        onChanged={() => setRefreshTick((value) => value + 1)}
      />
    </main>
  )
}
