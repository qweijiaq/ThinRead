import { Button, Field } from './Controls.js'
import { DateField } from './DateField.js'
import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type {
  BookSummary,
  ContentApplyAction,
  ContentItem,
  ContentKind,
  ContentSeries,
  ContentStatus,
  Publication,
} from '../../shared/types.js'
import { notifyContentCurrent } from '../lib/content-events.js'
import { usePublications } from '../hooks/usePublications.js'
import { isSeriesOverdue, platformLabelOf, platformShortOf, publicationBadgeView } from '../lib/publish-tracking.js'
import { countUnit, t, useLocale, useT } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { GlossaryTip } from './GlossaryTip.js'
import { relativeDateTime } from './locale-date.js'
import { PublicationRecordPanel } from './PublishDialog.js'
import { Select } from './Select.js'
import { SkeletonBlock } from './Skeleton.js'
import { CONTENT_KIND_LABELS, contentSnippet, contentToMarkdown } from '../lib/content-view.js'
import { Markdown } from './Markdown.js'
import { VersionDiffDialog } from './VersionDiffDialog.js'

interface ContentViewProps {
  books: BookSummary[]
  initialItemId?: string | null
  onBack(): void
  onOpenSource(bookId: string, chapterId: string | null): void
  onAppliedSource?(bookId: string, chapterId: string): void
}

type StatusFilter = 'active' | ContentStatus | 'all'

/**
 * 这些表只存中文原文 key。模块级调用 `t()` 会把译文固化在 import 时刻，
 * 切语言不会重算；渲染处本来就会再 `t()` 一次，两处叠加只会制造英文界面显示中文原文的错位。
 */
const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'active', label: '使用中' },
  { value: 'adopted', label: '已采用' },
  { value: 'archived', label: '已归档' },
  { value: 'deleted', label: '回收站' },
  { value: 'all', label: '全部（含回收站）' },
]

const KIND_OPTIONS: Array<{ value: ContentKind | ''; label: string }> = [
  { value: '', label: '全部类型' },
  { value: 'report', label: '报告' },
  { value: 'chat', label: '对话' },
  { value: 'quiz', label: '出题' },
  { value: 'notes', label: '章节笔记' },
  { value: 'format', label: 'AI 排版' },
  { value: 'compose', label: '整本成稿' },
  { value: 'suggestion', label: '整理建议' },
  { value: 'pdf', label: 'PDF 页' },
  { value: 'graph', label: '人物关系图' },
]

const PAGE_SIZE = 30

/**
 * 总页数（至少 1）的唯一出处。
 * 原来 `Math.ceil(total / PAGE_SIZE)` 在本文件里写了 4 遍（分页判断、页码显示、下一页禁用、
 * 拉取结果的末页修正），改分页规则时漏掉一处就会出现「能翻到不存在的页」这类不一致。
 */
function pageCountOf(total: number): number {
  return Math.max(1, Math.ceil(total / PAGE_SIZE))
}

const STATUS_LABEL: Record<ContentStatus, string> = {
  draft: '草稿',
  adopted: '已采用',
  archived: '已归档',
  deleted: '已删除',
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 16).replace('T', ' ')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

interface ListFilters {
  query: string
  kind: ContentKind | ''
  bookId: string
  status: StatusFilter
  favoriteOnly: boolean
}

/**
 * 深链回来的条目是否仍然满足当前筛选（口径与主进程 `listContentPage` 一致：
 * `active` 指 status 不属于 archived/deleted；query 只做包含匹配的近似）。
 */
function matchesFilters(item: ContentItem, filters: ListFilters): boolean {
  if (filters.kind && item.kind !== filters.kind) return false
  if (filters.bookId && item.bookId !== filters.bookId) return false
  if (filters.favoriteOnly && !item.favorite) return false
  if (filters.status === 'active') {
    if (item.status === 'archived' || item.status === 'deleted') return false
  } else if (filters.status !== 'all' && item.status !== filters.status) {
    return false
  }
  const query = filters.query.trim().toLowerCase()
  if (query && !`${item.title}\n${item.content}`.toLowerCase().includes(query)) return false
  return true
}

function sourceLabel(item: ContentItem): string {
  if (item.bookTitle) {
    return `${item.bookTitle}${item.chapterTitle ? ` · ${item.chapterTitle}` : ''}`
  }
  return item.scope === 'library' || item.scope === 'all' || item.scope === 'latest' ? t('全库') : item.scope
}

/**
 * 列表行的发表状态徽标：平台缩写（多于一条时补一个计数）、连载序号、逾期提醒。
 *
 * 单独导出是为了能在 Storybook 里脱离 IPC 看形态（真实数据要跑整个应用）。
 * `title` 给完整信息：徽标本身只有一个字，读屏和悬停都得能说清「发在哪、几次、是否逾期」。
 */
export function PublicationBadges({
  publications,
  series,
}: {
  publications: readonly Publication[]
  series?: ContentSeries | null
}): JSX.Element | null {
  const translate = useT()
  const badge = publicationBadgeView(publications, translate)
  const overdue = isSeriesOverdue(series?.seriesDate, publications.length)
  if (!badge && !series?.seriesNo && !overdue) return null
  const tips: string[] = []
  if (badge) {
    tips.push(
      `${badge.labels.join(' · ')} · ${badge.count} ${translate('次发表')}`,
    )
  }
  if (series?.seriesNo) tips.push(`${translate('连载')} ${series.seriesNo}`)
  if (series?.seriesDate) {
    tips.push(overdue ? translate('连载目标日期已过，还没有发表记录') : `${translate('目标日期')} ${series.seriesDate}`)
  }
  return (
    <span className="pub-badges" data-tip={tips.join(' · ')}>
      {badge ? (
        <>
          {badge.shorts.map((short, index) => (
            <span key={`${short}-${index}`} className="pub-badge">
              {short}
            </span>
          ))}
          {badge.count > 1 ? <span className="pub-badge pub-badge-count">{badge.count}</span> : null}
        </>
      ) : null}
      {series?.seriesNo ? <span className="pub-badge pub-badge-series">{translate('连载')} {series.seriesNo}</span> : null}
      {overdue ? <span className="pub-badge pub-badge-overdue">{translate('逾期')}</span> : null}
    </span>
  )
}

export function ContentView({ books, initialItemId, onBack, onOpenSource, onAppliedSource }: ContentViewProps): JSX.Element {
  useLocale()
  const [items, setItems] = useState<ContentItem[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<ContentKind | ''>('')
  const [bookId, setBookId] = useState('')
  const [status, setStatus] = useState<StatusFilter>('active')
  const [favoriteOnly, setFavoriteOnly] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [listCollapsed, setListCollapsed] = useState(false)
  const [page, setPage] = useState(0)
  const [total, setTotal] = useState(0)
  const [undoToken, setUndoToken] = useState<string | null>(null)
  const [diffVersions, setDiffVersions] = useState<ContentItem[] | null>(null)
  /** 发表台账（含连载设定）：整页一次取全量，列表与详情共用同一份派生 Map。 */
  const ledger = usePublications()
  /** 连载小表单的输入；`seriesFormFor` 记住它属于哪条内容，切换选中项时重置。 */
  const [seriesNoInput, setSeriesNoInput] = useState('')
  const [seriesDateInput, setSeriesDateInput] = useState('')
  const [seriesFormFor, setSeriesFormFor] = useState('')
  const [seriesBusy, setSeriesBusy] = useState(false)
  /**
   * 「对比版本」的请求序号：只接受最新一次请求的结果。
   * 请求在飞的时候用户可以改选中条目，先发的旧请求后回来会把弹窗内容换成上一条的版本集。
   */
  const diffRequestRef = useRef(0)
  /** 深链补条目的 effect 只依赖 initialItemId，筛选值用 ref 取最新的，避免闭包读到旧的筛选项。 */
  const filtersRef = useRef<ListFilters>({ query, kind, bookId, status, favoriteOnly })
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步；
  // 声明在消费它的深链 effect 之前，同一批提交里先刷新再读取。
  useEffect(() => {
    filtersRef.current = { query, kind, bookId, status, favoriteOnly }
  })

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  )
  const selectedUpdated = selected ? relativeDateTime(selected.updatedAt) : null
  const pageCount = pageCountOf(total)
  /**
   * 预览正文的转换结果按选中项缓存。
   * `contentToMarkdown` 要把整篇 `content` 解析/拼接一遍（整本成稿这类几百 KB 的条目实测约
   * 0.5ms，并产出一份同长度的新字符串）：不缓存的话，输入搜索词、点收藏、`busy` 状态变化
   * 引起的每一次父组件重渲染都会重算一遍。
   */
  const previewText = useMemo(() => (selected ? contentToMarkdown(selected) : ''), [selected])

  useEffect(() => {
    setPage(0)
  }, [query, kind, bookId, status, favoriteOnly])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => {
      void bridge
        .listContentPage({
          query: query.trim() || undefined,
          kind: kind || undefined,
          bookId: bookId || undefined,
          favorite: favoriteOnly || undefined,
          status,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        })
        .then((result) => {
          if (cancelled) return
          setItems(result.items)
          setTotal(result.total)
          setError(null)
          const lastPage = pageCountOf(result.total) - 1
          if (page > lastPage) setPage(lastPage)
          setSelectedId((current) => {
            // initialItemId 指向的条目可能不在当前这一页（或被筛选排除），此时不要抢掉它的选中态。
            if (current && (current === initialItemId || result.items.some((item) => item.id === current))) return current
            if (initialItemId && result.items.some((item) => item.id === initialItemId)) return initialItemId
            return result.items[0]?.id ?? ''
          })
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 160)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, kind, bookId, status, favoriteOnly, initialItemId, refreshTick, page])

  useEffect(() => {
    if (!initialItemId) return
    let cancelled = false
    setSelectedId(initialItemId)
    void bridge
      .getContent(initialItemId)
      .then((item) => {
        // 取消保护：initialItemId 变了或组件卸载后，这条回落不能再往列表里塞东西。
        if (cancelled || !item) return
        // 只补「确实属于当前筛选」的条目：无条件 prepend 会让列表出现一行不该出现的记录，
        // 用户接着归档/删除它时 total 还会被多减 1。它若不在第一页，多出的那一行只是显示层
        // 的 31/30，分页总数仍以主进程的 total 为准。
        if (!matchesFilters(item, filtersRef.current)) return
        setItems((current) => (current.some((row) => row.id === item.id) ? current : [item, ...current]))
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(`${t('加载这条生成内容失败')}：${err instanceof Error ? err.message : String(err)}`)
      })
    return () => {
      cancelled = true
    }
  }, [initialItemId])

  const refresh = useCallback(() => setRefreshTick((value) => value + 1), [])

  /**
   * 连载小表单只在「选中项换了」时按台账里的值重置：
   * 用户正在填的时候被一次刷新盖掉，比少填一格更让人放弃这个功能。
   * `ledger.loading` 时不同步——首轮请求还没回来就把空值当成「这条没设过连载」记进 formFor，
   * 之后永远不再回填。
   */
  useEffect(() => {
    if (ledger.loading) return
    const id = selected?.id ?? ''
    if (!id || seriesFormFor === id) return
    const row = ledger.seriesByContent.get(id)
    setSeriesNoInput(row?.seriesNo != null ? String(row.seriesNo) : '')
    setSeriesDateInput(row?.seriesDate ?? '')
    setSeriesFormFor(id)
  }, [selected?.id, seriesFormFor, ledger.loading, ledger.seriesByContent])

  async function saveSeries(): Promise<void> {
    if (!selected || seriesBusy) return
    const rawNo = seriesNoInput.trim()
    const nextNo = rawNo ? Number(rawNo) : null
    if (nextNo !== null && (!Number.isInteger(nextNo) || nextNo < 1)) {
      setError(t('连载序号要是不小于 1 的整数。'))
      return
    }
    setError(null)
    setSeriesBusy(true)
    try {
      const next = await ledger.setSeries(selected.id, nextNo, seriesDateInput.trim() || null)
      if (next) {
        setNotice(next.seriesNo || next.seriesDate ? t('已保存连载设定。') : t('已取消连载。'))
      }
    } finally {
      setSeriesBusy(false)
    }
  }

  async function removePublication(record: Publication): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('删除发表记录'),
      message: t('发表记录不进回收站：删掉就找不回来了，需要的话得重新登记一次。继续删除这条？'),
      confirmLabel: t('删除'),
      danger: true,
    })
    if (!confirmed) return
    setError(null)
    if (await ledger.removePublication(record.id)) setNotice(t('已删除这条发表记录。'))
    else setError(ledger.error)
  }

  function replaceItem(next: ContentItem): void {
    setItems((current) => current.map((item) => (item.id === next.id ? next : item)))
  }

  async function toggleFavorite(item: ContentItem): Promise<void> {
    setBusy(`favorite:${item.id}`)
    setError(null)
    try {
      const next = await bridge.setContentFavorite(item.id, !item.favorite)
      replaceItem(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function changeStatus(item: ContentItem, nextStatus: ContentStatus): Promise<void> {
    setBusy(`status:${item.id}`)
    setError(null)
    try {
      const next = await bridge.setContentStatus(item.id, nextStatus)
      const stays =
        status === 'all' ||
        (status === 'active' ? nextStatus === 'draft' || nextStatus === 'adopted' : status === nextStatus)
      if (stays) replaceItem(next)
      else {
        setItems((current) => current.filter((row) => row.id !== item.id))
        setTotal((current) => Math.max(0, current - 1))
      }
      setNotice(nextStatus === 'archived' ? t('已归档。') : nextStatus === 'deleted' ? t('已放入回收站。') : t('已恢复。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function remove(item: ContentItem): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('删除生成内容'),
      message: `${t('删除')}「${item.title}」${t('？它会进入回收站，之后还可以恢复。')}`,
      confirmLabel: t('删除'),
      danger: true,
    })
    if (!confirmed) return
    await changeStatus(item, 'deleted')
  }

  async function purge(item: ContentItem): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('彻底删除'),
      message: `${t('彻底删除')}「${item.title}」${t('？这个操作不可撤销，内容会从本机数据库移除。')}`,
      confirmLabel: t('彻底删除'),
      danger: true,
    })
    if (!confirmed) return
    setBusy(`purge:${item.id}`)
    setError(null)
    setNotice(null)
    try {
      await bridge.purgeContent(item.id)
      setItems((current) => current.filter((row) => row.id !== item.id))
      setTotal((current) => Math.max(0, current - 1))
      setNotice(t('已彻底删除。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function purgeAll(): Promise<void> {
    setBusy('purge-all')
    setError(null)
    setNotice(null)
    try {
      // 主进程的清空是无条件的（全库 status='deleted'），确认数量必须来自真实统计，不能用当前筛选的 total。
      const scope = await bridge.listContentPage({ status: 'deleted', limit: 1 })
      const deletedTotal = scope.total
      if (deletedTotal === 0) {
        setNotice(t('回收站是空的。'))
        refresh()
        return
      }
      const confirmed = await confirmDialog({
        title: t('清空回收站'),
        message: `${t('会清空全库回收站（含其它书与筛选之外的内容），本次删除')} ${deletedTotal} ${t('条内容，无法恢复。继续？')}`,
        confirmLabel: t('清空回收站'),
        danger: true,
      })
      if (!confirmed) return
      const count = await bridge.purgeDeletedContent()
      setNotice(`${t('已彻底删除')} ${count} ${t('条内容。')}`)
      // 清空的是全库回收站，当前筛选下可能还剩别的条目，重新拉取而不是硬清空列表。
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function apply(item: ContentItem, action: ContentApplyAction): Promise<void> {
    if (action === 'source') {
      const label = item.kind === 'format' ? t('应用这次排版会覆盖当前章节的排版') : t('恢复这组笔记会替换本章未人工修改的 AI 笔记')
      const confirmed = await confirmDialog({
        title: t('应用生成内容'),
        message: `${label}${t('，确定继续？')}`,
        confirmLabel: t('应用'),
        danger: item.kind === 'format',
      })
      if (!confirmed) return
    }
    setBusy(`apply:${action}:${item.id}`)
    setError(null)
    setNotice(null)
    try {
      const result = await bridge.applyContent(item.id, action)
      setNotice(result.message)
      // 只有 source 应用会产生可撤销记录；其它操作拿不到 token，别把上一次的撤销入口清掉。
      if (action === 'source') setUndoToken(result.undoToken ?? null)
      if (action === 'current') notifyContentCurrent({ tool: item.tool, scope: item.scope })
      if (action === 'source' && result.chapterId && item.bookId) onAppliedSource?.(item.bookId, result.chapterId)
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function undoApply(): Promise<void> {
    if (!undoToken) return
    setBusy('undo')
    setError(null)
    setNotice(null)
    try {
      const result = await bridge.undoContentApply(undoToken)
      setUndoToken(null)
      setNotice(result.message)
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  /** 复制/导出/对比与其它动作共用同一个 `busy`：IPC 往返期间按钮禁用，避免连点。 */
  async function copy(item: ContentItem): Promise<void> {
    if (busy !== null) return
    setBusy(`copy:${item.id}`)
    setError(null)
    try {
      await bridge.copyText(contentToMarkdown(item))
      setNotice(t('内容已复制。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function exportItem(item: ContentItem): Promise<void> {
    // 系统保存面板是模态但非阻塞渲染进程的：连点会串行弹出多个面板、重复覆盖同一个文件。
    if (busy !== null) return
    setBusy(`export:${item.id}`)
    setError(null)
    try {
      const name = `${item.title}.md`.replace(/[\\/:*?"<>|#%{}]/g, ' ').replace(/\s+/g, ' ').trim()
      const saved = await bridge.saveMarkdown(name, contentToMarkdown(item))
      if (saved.saved) setNotice(`${t('已导出到')} ${saved.path}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  async function openVersionDiff(item: ContentItem): Promise<void> {
    if (busy !== null) return
    const request = ++diffRequestRef.current
    setBusy(`diff:${item.id}`)
    setError(null)
    setNotice(null)
    try {
      const versions = await bridge.getContentVersions(item.tool, item.scope)
      if (request !== diffRequestRef.current) return
      if (versions.filter((version) => version.id !== item.id).length === 0) {
        setNotice(t('没有其他版本可以对比。'))
        return
      }
      setDiffVersions(versions)
    } catch (err) {
      if (request === diffRequestRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (request === diffRequestRef.current) setBusy(null)
    }
  }

  const canApplySource = selected?.kind === 'format' || selected?.kind === 'notes'
  const canSetCurrent = selected?.kind === 'chat' || selected?.kind === 'quiz' || selected?.kind === 'compose'

  return (
    <main className="content-view">
      <div className="content-head">
        <div>
          <h1>{t('生成内容库')}</h1>
          <p>{t('所有 AI 生成的结果都在这里；可以收藏、归档、删除，或重新应用到章节和笔记。')}</p>
        </div>
        <Button type="button" className="ghost-button" onClick={onBack}>
          {t('返回')}
        </Button>
      </div>

      <div className="content-toolbar">
        <Field
          className="notes-filter-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('搜索标题或正文…')}
        />
        <Select
          className="filter-select"
          value={kind}
          onChange={(value) => setKind(value as ContentKind | '')}
          ariaLabel={t('内容类型')}
          options={KIND_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))}
        />
        <Select
          className="filter-select"
          value={bookId}
          onChange={setBookId}
          ariaLabel={t('按书筛选')}
          options={[{ value: '', label: t('全部书') }, ...books.map((book) => ({ value: book.id, label: book.title }))]}
        />
        <Select
          className="filter-select"
          value={status}
          onChange={(value) => setStatus(value as StatusFilter)}
          ariaLabel={t('内容状态')}
          options={STATUS_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))}
        />
        <Button
          type="button"
          className={`ghost-button small${favoriteOnly ? ' is-active' : ''}`}
          onClick={() => setFavoriteOnly((value) => !value)}
        >
          ★ {t('收藏')}
        </Button>
        <Button
          type="button"
          className="ghost-button small"
          onClick={() => setListCollapsed((value) => !value)}
          aria-pressed={listCollapsed}
        >
          {listCollapsed ? t('展开列表') : t('收起列表')}
        </Button>
        {status === 'deleted' && total > 0 ? (
          <Button
            type="button"
            className="text-button danger"
            onClick={() => void purgeAll()}
            disabled={busy !== null}
          >
            {busy === 'purge-all' ? t('清空中…') : t('清空回收站')}
          </Button>
        ) : null}
        <span className="content-count">{loading ? t('加载中…') : `${total} ${countUnit(total, t('条'), t('条一'))}`}</span>
      </div>

      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}

      <div className={`content-layout${listCollapsed ? ' is-list-collapsed' : ''}`}>
        <div className="content-list">
          {loading && items.length === 0 ? (
            <div className="content-loading" role="status" aria-busy="true">
              <span className="sr-only">{t('正在加载…')}</span>
              {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="content-row sk-content-row" aria-hidden="true">
                  <SkeletonBlock className="sk-w-25" />
                  <SkeletonBlock className="sk-w-70" />
                  <SkeletonBlock className="sk-w-90" />
                </div>
              ))}
            </div>
          ) : null}
          {!loading && items.length === 0 ? (
            <p className="content-empty">{t('还没有符合条件的生成内容。')}</p>
          ) : null}
          {items.map((item) => {
            const updated = relativeDateTime(item.updatedAt)
            return (
              <Button
                key={item.id}
                type="button"
                className={`content-row${selected?.id === item.id ? ' is-active' : ''}`}
                onClick={() => {
                  setSelectedId(item.id)
                  setNotice(null)
                  setError(null)
                }}
              >
                <span className="content-row-top">
                  <span className={`content-kind kind-${item.kind}`}>{t(CONTENT_KIND_LABELS[item.kind])}</span>
                  <span className="content-row-title">{item.title}</span>
                  {item.favorite ? <span className="content-star">★</span> : null}
                  <PublicationBadges
                    publications={ledger.byContent.get(item.id) ?? []}
                    series={ledger.seriesByContent.get(item.id)}
                  />
                </span>
                <span className="content-row-meta">
                  {sourceLabel(item)} ·{' '}
                  <span data-tip={updated.full}>{updated.label || formatDate(item.updatedAt)}</span> ·{' '}
                  {t(STATUS_LABEL[item.status])}
                </span>
                <span className="content-row-snippet">{contentSnippet(item)}</span>
              </Button>
            )
          })}
          {pageCount > 1 ? (
            <div className="content-pager">
              <Button type="button" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>
                {t('上一页')}
              </Button>
              <span>
                {page + 1} / {pageCount}
              </span>
              <Button
                type="button"
                disabled={page + 1 >= pageCount}
                onClick={() => setPage((current) => current + 1)}
              >
                {t('下一页')}
              </Button>
            </div>
          ) : null}
        </div>

        <section className="content-detail">
          {selected ? (
            <>
              <div className="content-detail-head">
                <div>
                  <span className={`content-kind kind-${selected.kind}`}>{t(CONTENT_KIND_LABELS[selected.kind])}</span>
                  <h2>{selected.title}</h2>
                  <p>
                    {sourceLabel(selected)} ·{' '}
                    <span data-tip={selectedUpdated?.full}>{selectedUpdated?.label || formatDate(selected.updatedAt)}</span> ·{' '}
                    {t(STATUS_LABEL[selected.status])}
                    {selected.appliedNoteId ? ` · ${t('已存为笔记')}` : ''}
                  </p>
                </div>
                <Button
                  type="button"
                  className={`icon-button content-favorite${selected.favorite ? ' is-on' : ''}`}
                  onClick={() => void toggleFavorite(selected)}
                  disabled={busy === `favorite:${selected.id}`}
                  title={selected.favorite ? t('取消收藏') : t('收藏')}
                  aria-label={selected.favorite ? t('取消收藏') : t('收藏')}
                >
                  {selected.favorite ? '★' : '☆'}
                </Button>
              </div>

              <div className="content-actions">
                <Button
                  type="button"
                  className="primary-button small"
                  onClick={() => void apply(selected, 'note')}
                  disabled={busy !== null || selected.status === 'deleted'}
                >
                  {busy === `apply:note:${selected.id}` ? t('保存中…') : t('存为笔记')}
                </Button>
                {canApplySource ? (
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void apply(selected, 'source')}
                    disabled={busy !== null || selected.status === 'deleted'}
                  >
                    {busy === `apply:source:${selected.id}` ? t('应用中…') : t('应用到章节')}
                  </Button>
                ) : null}
                {canSetCurrent ? (
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void apply(selected, 'current')}
                    disabled={busy !== null || selected.status === 'deleted'}
                  >
                    {busy === `apply:current:${selected.id}` ? t('设置中…') : t('设为当前')}
                  </Button>
                ) : null}
                {undoToken ? (
                  <Button type="button" className="ghost-button small" onClick={() => void undoApply()} disabled={busy !== null}>
                    {t('撤销上次应用')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  className="ghost-button small"
                  onClick={() => void copy(selected)}
                  disabled={busy !== null}
                >
                  {busy === `copy:${selected.id}` ? t('复制中…') : t('复制全文')}
                </Button>
                <Button
                  type="button"
                  className="ghost-button small"
                  onClick={() => void exportItem(selected)}
                  disabled={busy !== null}
                >
                  {busy === `export:${selected.id}` ? t('导出中…') : t('导出 .md')}
                </Button>
                <Button
                  type="button"
                  className="ghost-button small"
                  onClick={() => void openVersionDiff(selected)}
                  disabled={busy !== null}
                >
                  {busy === `diff:${selected.id}` ? t('读取中…') : t('对比版本')}
                </Button>
                {selected.bookId ? (
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => onOpenSource(selected.bookId!, selected.chapterId)}
                  >
                    {t('打开来源')}
                  </Button>
                ) : null}
                {selected.status === 'deleted' || selected.status === 'archived' ? (
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void changeStatus(selected, 'draft')}
                    disabled={busy !== null}
                  >
                    {t('恢复')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    className="text-button muted"
                    onClick={() => void changeStatus(selected, 'archived')}
                    disabled={busy !== null}
                  >
                    {t('归档')}
                  </Button>
                )}
                {selected.status !== 'deleted' ? (
                  <Button
                    type="button"
                    className="text-button danger"
                    onClick={() => void remove(selected)}
                    disabled={busy !== null}
                  >
                    {t('删除')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    className="text-button danger"
                    onClick={() => void purge(selected)}
                    disabled={busy !== null}
                  >
                    {busy === `purge:${selected.id}` ? t('删除中…') : t('彻底删除')}
                  </Button>
                )}
              </div>

              <div className="content-publish">
                <div className="content-publish-head">
                  <h3>
                    {t('发表台账')}
                    <GlossaryTip term="发表台账" />
                  </h3>
                  <span className="content-publish-count">
                    {(ledger.byContent.get(selected.id) ?? []).length === 0
                      ? t('还没有发表记录')
                      : `${(ledger.byContent.get(selected.id) ?? []).length} ${t('次发表')}`}
                  </span>
                </div>
                {ledger.error ? (
                  <div className="inline-error" role="alert">
                    {ledger.error}
                    <Button type="button" className="text-button" onClick={ledger.refresh}>
                      {t('重试')}
                    </Button>
                  </div>
                ) : null}
                {(ledger.byContent.get(selected.id) ?? []).map((record) => (
                  <div key={record.id} className="content-publish-row">
                    <span className="pub-badge" aria-hidden="true">
                      {platformShortOf(record.platform, record.platformCustom)}
                    </span>
                    <span className="content-publish-main" data-tip={record.url ?? undefined}>
                      <strong>{t(platformLabelOf(record.platform, record.platformCustom))}</strong>
                      <span>{record.publishedAt}</span>
                      {record.note ? <span className="muted">{record.note}</span> : null}
                      {record.url ? (
                        <a className="content-publish-link" href={record.url} target="_blank" rel="noreferrer">
                          {t('打开链接')}
                        </a>
                      ) : null}
                    </span>
                    <Button
                      type="button"
                      className="text-button danger"
                      onClick={() => void removePublication(record)}
                    >
                      {t('删除')}
                    </Button>
                  </div>
                ))}
                <PublicationRecordPanel
                  contentId={selected.id}
                  itemTitle={selected.title}
                  onRecorded={() => ledger.refresh()}
                  onRevoked={() => ledger.refresh()}
                />
                <div className="content-series">
                  <span className="content-series-label">{t('连载')}</span>
                  <Field
                    className="content-series-no"
                    value={seriesNoInput}
                    onChange={(event) => setSeriesNoInput(event.target.value)}
                    inputMode="numeric"
                    placeholder="1"
                    aria-label={t('连载序号')}
                  />
                  <DateField className="content-series-date" label={t('目标日期')} value={seriesDateInput} onChange={setSeriesDateInput} />
                  <Button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void saveSeries()}
                    disabled={seriesBusy}
                  >
                    {seriesBusy ? t('保存中…') : t('保存连载')}
                  </Button>
                </div>
              </div>

              <div className="content-preview">
                <Markdown text={previewText} />
              </div>
            </>
          ) : (
            <p className="content-empty">{t('从左侧选择一条生成内容查看。')}</p>
          )}
        </section>
      </div>
      {diffVersions && selected ? (
        <VersionDiffDialog
          current={selected}
          versions={diffVersions}
          onClose={() => setDiffVersions(null)}
        />
      ) : null}
    </main>
  )
}
