import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { useEffect, useMemo, useState, type JSX } from 'react'

import type { ChapterMeta } from '../../shared/types.js'
import type { BookmarkView } from '../lib/bookmarks.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Icon } from './icons.js'

interface ChapterListProps {
  chapters: ChapterMeta[]
  currentId: string | null
  noteCounts: Record<string, number>
  progress: number
  onSelect(chapter: ChapterMeta): void
  onOrganize(): void
  onDelete(chapter: ChapterMeta): void
  onRename(chapter: ChapterMeta): void
  onRenamePart(partIndex: number, title: string): void
  bookmarks: BookmarkView[]
  onOpenBookmark(bookmark: BookmarkView): void
  onDeleteBookmark(id: string): void
}

interface ChapterEntry {
  chapter: ChapterMeta
  number: number
}

type Block =
  | { type: 'chapter'; entry: ChapterEntry }
  | { type: 'group'; key: string; title: string; chapters: ChapterEntry[] }

/**
 * 侧栏书签区默认只列前几条：这里曾是无注释的魔法数 `slice(0, 8)`，而头部展示的是书签总数，
 * 看起来像书签丢了。现在抽成具名常量，并在列表末尾给出「显示全部书签」入口。
 */
const BOOKMARK_PREVIEW_LIMIT = 8

/** 为章节分节生成稳定的渲染键。 */
function partKey(chapter: ChapterMeta): string {
  return `${chapter.partIndex ?? 0}:${chapter.partTitle ?? ''}`
}

/** 构建块。 */
function buildBlocks(visible: ChapterMeta[]): Block[] {
  const blocks: Block[] = []
  /**
   * 按分篇 key 复用已建的分组。同一分篇的章节可能被「没有分篇」的章节隔开，
   * 或分篇改名后又回到同名：只比较「和上一个 block 是否同名」会生成两个 key 相同的分组，
   * `key={block.key}` 就成了重复 React key，折叠一个还会把另一段同名分篇一起折叠。
   */
  const groups = new Map<string, Extract<Block, { type: 'group' }>>()

  visible.forEach((chapter, index) => {
    const entry = { chapter, number: index + 1 }
    if (!chapter.partTitle) {
      blocks.push({ type: 'chapter', entry })
      return
    }
    const key = partKey(chapter)
    const existing = groups.get(key)
    if (existing) {
      existing.chapters.push(entry)
      return
    }
    const group: Extract<Block, { type: 'group' }> = { type: 'group', key, title: chapter.partTitle, chapters: [entry] }
    groups.set(key, group)
    blocks.push(group)
  })

  return blocks
}

/** 渲染章节列表组件。 */
export function ChapterList({
  chapters,
  currentId,
  noteCounts,
  progress,
  onSelect,
  onOrganize,
  onDelete,
  onRename,
  onRenamePart,
  bookmarks,
  onOpenBookmark,
  onDeleteBookmark,
}: ChapterListProps): JSX.Element {
  useLocale()
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [showAllBookmarks, setShowAllBookmarks] = useState(false)
  // `book.progress` 来自本地 SQLite/同步合并链路：NaN 会让 `width: NaN%` 被浏览器丢弃（进度条整条空白），
  // 越界值会画出超过轨道的色块。这里先钳到 [0, 100]，再交给样式。
  const progressPercent = Number.isFinite(progress) ? Math.min(100, Math.max(0, Math.round(progress * 100))) : 0
  const shownBookmarks = showAllBookmarks ? bookmarks : bookmarks.slice(0, BOOKMARK_PREVIEW_LIMIT)
  // `progress={book.progress}` 随阅读滚动持续变化，父组件的回调又都是内联箭头函数，
  // 所以侧栏每滚一下就重渲染一次。不缓存的话 `filter` + 全量分组（`buildBlocks`）会跟着重跑，
  // 千章级别的 EPUB/PDF 是明显的重复开销；`chapters` 引用不变时这两个结果也一定不变。
  const { visible, hiddenCount, blocks } = useMemo(() => {
    const shown = chapters.filter((chapter) => !chapter.hidden)
    return {
      visible: shown,
      hiddenCount: chapters.length - shown.length,
      blocks: buildBlocks(shown),
    }
  }, [chapters])
  /**
   * ChapterList 实例在切书时会被复用（父组件没有按书重挂载），而分篇 key 只有 `partIndex:partTitle`、
   * 不含书的标识，A 书的折叠状态会串到 B 书的同名分篇上。
   * 首章 id 在同一本书内稳定、换书必然变化，用它当书的前缀把折叠状态隔离开
   * （父组件还没把 bookId 透传下来，只能从 chapters 里取这个稳定的书级信号）。
   */
  const bookSignature = chapters[0]?.id ?? ''
  /** 将书籍标识与键拼接为当前列表内唯一的键。 */
  const scopedKey = (key: string): string => `${bookSignature}\u0000${key}`

  useEffect(() => {
    if (!currentId) return
    const currentChapter = chapters.find((chapter) => chapter.id === currentId)
    if (!currentChapter?.partTitle) return
    const key = scopedKey(partKey(currentChapter))
    setCollapsed((previous) => {
      if (!previous.has(key)) return previous
      const next = new Set(previous)
      next.delete(key)
      return next
    })
  }, [currentId, chapters, bookSignature])

  // 分篇改名或删除后旧 key 不能一直留在 Set 里（只增不减）：只保留当前这本书、当前分篇的 key。
  useEffect(() => {
    setCollapsed((previous) => {
      if (previous.size === 0) return previous
      const valid = new Set<string>()
      for (const chapter of chapters) {
        if (!chapter.hidden && chapter.partTitle) valid.add(scopedKey(partKey(chapter)))
      }
      const next = new Set([...previous].filter((key) => valid.has(key)))
      return next.size === previous.size ? previous : next
    })
  }, [chapters, bookSignature])

  /** 切换分节。 */
  function togglePart(key: string): void {
    const target = scopedKey(key)
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(target)) next.delete(target)
      else next.add(target)
      return next
    })
  }

  /** 渲染章节。 */
  function renderChapter(entry: ChapterEntry): JSX.Element {
    const { chapter, number } = entry
    const count = noteCounts[chapter.id] ?? 0
    const displayTitle = chapter.isPart ? t('篇首页') : chapter.title
    return (
      <div key={chapter.id} className={`chapter-row${chapter.id === currentId ? ' active' : ''}`}>
        <Button type="button" className="chapter-item" onClick={() => onSelect(chapter)} title={chapter.title}>
          <span className="chapter-index">{String(number).padStart(2, '0')}</span>
          <span className="chapter-title">{displayTitle}</span>
          {count > 0 ? <span className="chapter-count">{count}</span> : null}
        </Button>
        {chapter.isPart ? null : (
          <Button
            type="button"
            className="chapter-rename"
            title={t('重命名本章')}
            aria-label={`${t('重命名')} ${chapter.title}`}
            onClick={() => onRename(chapter)}
          >
            <Icon name="rename" size={14} />
          </Button>
        )}
        <Button
          type="button"
          className="chapter-delete"
          title={t('删除本章')}
          aria-label={`${t('删除')} ${chapter.title}`}
          onClick={() => {
            void confirmDialog({
              title: t('删除章节'),
              message: `${t('删除')}「${chapter.title}」${t('？这一章的笔记也会一并删除，且无法恢复。')}`,
              confirmLabel: t('删除'),
              danger: true,
            }).then((confirmed) => {
              if (confirmed) onDelete(chapter)
            })
          }}
        >
          <CloseIcon />
        </Button>
      </div>
    )
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <span>{t('目录')}</span>
        <Button type="button" className="text-button" onClick={onOrganize}>
          {t('整理')}
        </Button>
      </div>
      <div className="sidebar-meta">
        <span>{visible.length} {t('节')}</span>
        {hiddenCount > 0 ? <span>{t('已隐藏')} {hiddenCount} {t('节')}</span> : null}
      </div>
      <div className="progress-track sidebar-progress">
        <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
      </div>
      {bookmarks.length > 0 ? (
        <div className="sidebar-bookmarks">
          <div className="sidebar-bookmarks-head">
            <span>{t('书签')}</span>
            <span>{bookmarks.length}</span>
          </div>
          {shownBookmarks.map((bookmark) => (
            <div key={bookmark.id} className="sidebar-bookmark-row">
              <Button type="button" className="sidebar-bookmark" onClick={() => onOpenBookmark(bookmark)} title={bookmark.label}>
                <Icon name="bookmark" size={14} />
                <span>{bookmark.label}</span>
                <em>{Math.round(bookmark.scrollRatio * 100)}%</em>
              </Button>
              <Button
                type="button"
                className="chapter-delete"
                aria-label={`${t('删除书签')} ${bookmark.label}`}
                onClick={() => onDeleteBookmark(bookmark.id)}
              >
                <CloseIcon />
              </Button>
            </div>
          ))}
          {bookmarks.length > BOOKMARK_PREVIEW_LIMIT ? (
            <Button
              type="button"
              className="text-button"
              onClick={() => setShowAllBookmarks((current) => !current)}
              aria-expanded={showAllBookmarks}
            >
              {showAllBookmarks ? t('收起书签') : t('显示全部书签')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <nav className="chapter-list">
        {blocks.map((block) => {
          if (block.type === 'chapter') return renderChapter(block.entry)
          const isCollapsed = collapsed.has(scopedKey(block.key))
          // 取这一篇里第一个真正带 partIndex 的章节：只看首章的话，
          // 首章 partIndex 为 null 时分篇重命名按钮会点了没反应。
          const partIndex = block.chapters.find((entry) => entry.chapter.partIndex !== null)?.chapter.partIndex ?? null
          return (
            <div key={block.key} className="part-block">
              <div className="part-row">
                <Button type="button" className="part-header" title={block.title} aria-expanded={!isCollapsed} onClick={() => togglePart(block.key)}>
                  <span className={`part-caret${isCollapsed ? ' collapsed' : ''}`}>
                    <Icon name="caretDown" size={14} />
                  </span>
                  <span className="part-title">{block.title}</span>
                  <span className="part-count">{block.chapters.length}</span>
                </Button>
                {/* 没有 partIndex 的旧分篇无法通过 IPC 重命名，就不显示按钮，避免点了完全没反馈。 */}
                {partIndex === null ? null : (
                  <Button
                    type="button"
                    className="chapter-rename part-rename"
                    title={t('重命名分篇')}
                    aria-label={`${t('重命名 ')}${block.title}`}
                    onClick={() => onRenamePart(partIndex, block.title)}
                  >
                    <Icon name="rename" size={14} />
                  </Button>
                )}
              </div>
              {isCollapsed ? null : <div className="part-chapters">{block.chapters.map(renderChapter)}</div>}
            </div>
          )
        })}
      </nav>
      {hiddenCount > 0 ? (
        <Button type="button" className="hidden-chapters" onClick={onOrganize}>
          {t('已隐藏')} {hiddenCount} {t('节')} · {t('管理')}
        </Button>
      ) : null}
    </aside>
  )
}
