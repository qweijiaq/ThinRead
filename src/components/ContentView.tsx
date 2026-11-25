import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'

import type {
  BookSummary,
  ContentApplyAction,
  ContentItem,
  ContentKind,
  ContentStatus,
} from '../../shared/types.js'
import { notifyContentCurrent } from '../lib/content-events.js'
import { countUnit, t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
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

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'active', label: t('使用中') },
  { value: 'adopted', label: t('已采用') },
  { value: 'archived', label: t('已归档') },
  { value: 'deleted', label: t('回收站') },
  { value: 'all', label: t('全部（含回收站）') },
]

const KIND_OPTIONS: Array<{ value: ContentKind | ''; label: string }> = [
  { value: '', label: t('全部类型') },
  { value: 'report', label: t('报告') },
  { value: 'chat', label: t('对话') },
  { value: 'quiz', label: t('出题') },
  { value: 'notes', label: t('章节笔记') },
  { value: 'format', label: t('AI 排版') },
  { value: 'compose', label: t('整本成稿') },
  { value: 'suggestion', label: t('整理建议') },
  { value: 'pdf', label: t('PDF 页') },
  { value: 'graph', label: t('人物关系图') },
]

const PAGE_SIZE = 30

const STATUS_LABEL: Record<ContentStatus, string> = {
  draft: t('草稿'),
  adopted: t('已采用'),
  archived: t('已归档'),
  deleted: t('已删除'),
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 16).replace('T', ' ')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function sourceLabel(item: ContentItem): string {
  if (item.bookTitle) {
    return `${item.bookTitle}${item.chapterTitle ? ` · ${item.chapterTitle}` : ''}`
  }
  return item.scope === 'library' || item.scope === 'all' || item.scope === 'latest' ? t('全库') : item.scope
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

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  )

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
          const lastPage = Math.max(0, Math.ceil(result.total / PAGE_SIZE) - 1)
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
    setSelectedId(initialItemId)
    void bridge.getContent(initialItemId).then((item) => {
      if (!item) return
      setItems((current) => (current.some((row) => row.id === item.id) ? current : [item, ...current]))
    }).catch((err: unknown) => {
      setError(`${t('加载这条生成内容失败')}：${err instanceof Error ? err.message : String(err)}`)
    })
  }, [initialItemId])

  const refresh = useCallback(() => setRefreshTick((value) => value + 1), [])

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
      setUndoToken(action === 'source' ? result.undoToken ?? null : null)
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

  async function copy(item: ContentItem): Promise<void> {
    setError(null)
    try {
      await bridge.copyText(contentToMarkdown(item))
      setNotice(t('内容已复制。'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function exportItem(item: ContentItem): Promise<void> {
    setError(null)
    try {
      const name = `${item.title}.md`.replace(/[\\/:*?"<>|#%{}]/g, ' ').replace(/\s+/g, ' ').trim()
      const saved = await bridge.saveMarkdown(name, contentToMarkdown(item))
      if (saved.saved) setNotice(`${t('已导出到')} ${saved.path}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function openVersionDiff(item: ContentItem): Promise<void> {
    setError(null)
    setNotice(null)
    try {
      const versions = await bridge.getContentVersions(item.tool, item.scope)
      if (versions.filter((version) => version.id !== item.id).length === 0) {
        setNotice(t('没有其他版本可以对比。'))
        return
      }
      setDiffVersions(versions)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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
        <button type="button" className="ghost-button" onClick={onBack}>
          {t('返回')}
        </button>
      </div>

      <div className="content-toolbar">
        <input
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
        <button
          type="button"
          className={`ghost-button small${favoriteOnly ? ' is-active' : ''}`}
          onClick={() => setFavoriteOnly((value) => !value)}
        >
          ★ {t('收藏')}
        </button>
        <button
          type="button"
          className="ghost-button small"
          onClick={() => setListCollapsed((value) => !value)}
          aria-pressed={listCollapsed}
        >
          {listCollapsed ? t('展开列表') : t('收起列表')}
        </button>
        {status === 'deleted' && total > 0 ? (
          <button
            type="button"
            className="text-button danger"
            onClick={() => void purgeAll()}
            disabled={busy !== null}
          >
            {busy === 'purge-all' ? t('清空中…') : t('清空回收站')}
          </button>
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
          {items.map((item) => (
            <button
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
              </span>
              <span className="content-row-meta">
                {sourceLabel(item)} · {formatDate(item.updatedAt)} · {t(STATUS_LABEL[item.status])}
              </span>
              <span className="content-row-snippet">{contentSnippet(item)}</span>
            </button>
          ))}
          {Math.ceil(total / PAGE_SIZE) > 1 ? (
            <div className="content-pager">
              <button type="button" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>
                {t('上一页')}
              </button>
              <span>
                {page + 1} / {Math.ceil(total / PAGE_SIZE)}
              </span>
              <button
                type="button"
                disabled={page + 1 >= Math.ceil(total / PAGE_SIZE)}
                onClick={() => setPage((current) => current + 1)}
              >
                {t('下一页')}
              </button>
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
                    {sourceLabel(selected)} · {formatDate(selected.updatedAt)} · {t(STATUS_LABEL[selected.status])}
                    {selected.appliedNoteId ? ` · ${t('已存为笔记')}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  className={`icon-button content-favorite${selected.favorite ? ' is-on' : ''}`}
                  onClick={() => void toggleFavorite(selected)}
                  disabled={busy === `favorite:${selected.id}`}
                  title={selected.favorite ? t('取消收藏') : t('收藏')}
                  aria-label={selected.favorite ? t('取消收藏') : t('收藏')}
                >
                  {selected.favorite ? '★' : '☆'}
                </button>
              </div>

              <div className="content-actions">
                <button
                  type="button"
                  className="primary-button small"
                  onClick={() => void apply(selected, 'note')}
                  disabled={busy !== null || selected.status === 'deleted'}
                >
                  {busy === `apply:note:${selected.id}` ? t('保存中…') : t('存为笔记')}
                </button>
                {canApplySource ? (
                  <button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void apply(selected, 'source')}
                    disabled={busy !== null || selected.status === 'deleted'}
                  >
                    {busy === `apply:source:${selected.id}` ? t('应用中…') : t('应用到章节')}
                  </button>
                ) : null}
                {canSetCurrent ? (
                  <button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void apply(selected, 'current')}
                    disabled={busy !== null || selected.status === 'deleted'}
                  >
                    {busy === `apply:current:${selected.id}` ? t('设置中…') : t('设为当前')}
                  </button>
                ) : null}
                {undoToken ? (
                  <button type="button" className="ghost-button small" onClick={() => void undoApply()} disabled={busy !== null}>
                    {t('撤销上次应用')}
                  </button>
                ) : null}
                <button type="button" className="ghost-button small" onClick={() => void copy(selected)}>
                  {t('复制全文')}
                </button>
                <button type="button" className="ghost-button small" onClick={() => void exportItem(selected)}>
                  {t('导出 .md')}
                </button>
                <button type="button" className="ghost-button small" onClick={() => void openVersionDiff(selected)}>
                  {t('对比版本')}
                </button>
                {selected.bookId ? (
                  <button
                    type="button"
                    className="ghost-button small"
                    onClick={() => onOpenSource(selected.bookId!, selected.chapterId)}
                  >
                    {t('打开来源')}
                  </button>
                ) : null}
                {selected.status === 'deleted' || selected.status === 'archived' ? (
                  <button
                    type="button"
                    className="ghost-button small"
                    onClick={() => void changeStatus(selected, 'draft')}
                    disabled={busy !== null}
                  >
                    {t('恢复')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="text-button muted"
                    onClick={() => void changeStatus(selected, 'archived')}
                    disabled={busy !== null}
                  >
                    {t('归档')}
                  </button>
                )}
                {selected.status !== 'deleted' ? (
                  <button
                    type="button"
                    className="text-button danger"
                    onClick={() => void remove(selected)}
                    disabled={busy !== null}
                  >
                    {t('删除')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="text-button danger"
                    onClick={() => void purge(selected)}
                    disabled={busy !== null}
                  >
                    {busy === `purge:${selected.id}` ? t('删除中…') : t('彻底删除')}
                  </button>
                )}
              </div>

              <div className="content-preview">
                <Markdown text={contentToMarkdown(selected)} />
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
