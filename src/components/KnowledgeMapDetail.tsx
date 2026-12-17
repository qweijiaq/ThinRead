import type { JSX } from 'react'
import type { KnowledgeMapNode, LibraryNote } from '../../shared/types.js'
import { countUnit, t } from '../lib/i18n.js'
import { noteDisplayTitle } from '../lib/note-display.js'
import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'

export interface KnowledgeMapDetailProps {
  selectedNode: KnowledgeMapNode
  conceptBooks: Map<string, Set<string>>
  conceptBooksList: KnowledgeMapNode[]
  conceptLinks: KnowledgeMapNode[]
  bookConcepts: KnowledgeMapNode[]
  detailBookGroups: Array<{ bookId: string; title: string; count: number; latest: string }>
  detailSampled: boolean
  detailRange: { first: string; latest: string } | null
  detailNotes: LibraryNote[]
  detailLoading: boolean
  detailError: string | null
  detailRemaining: number
  onClose(): void
  onSelectNode(id: string): void
  onFocus(id: string): void
  onOpenBook(bookId: string): void
  onOpenNote(note: { bookId: string; chapterId?: string | null; id: string; kind: string; content: string; title?: string }): void
}

/** 渲染知识地图详情组件。 */
export function KnowledgeMapDetail(props: KnowledgeMapDetailProps): JSX.Element {
  const {
    selectedNode,
    conceptBooks,
    conceptBooksList,
    conceptLinks,
    bookConcepts,
    detailBookGroups,
    detailSampled,
    detailRange,
    detailNotes,
    detailLoading,
    detailError,
    detailRemaining,
    onClose,
    onSelectNode,
    onFocus,
    onOpenBook,
    onOpenNote,
  } = props
  return (
          <aside className="map-detail">
            <div className="map-detail-head">
              <span className="map-tooltip-source">
                {selectedNode.type === 'book'
                  ? `${t('书')} · ${selectedNode.noteCount ?? 0} ${countUnit(selectedNode.noteCount ?? 0, t('条笔记'), t('条笔记一'))}`
                  : `${t('概念')} · ${selectedNode.noteCount ?? 0} ${countUnit(selectedNode.noteCount ?? 0, t('条笔记'), t('条笔记一'))} · ${
                      conceptBooks.get(selectedNode.id)?.size ?? 0
                    } ${countUnit(conceptBooks.get(selectedNode.id)?.size ?? 0, t('本书'), t('本书一'))}`}
              </span>
              <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭详情')}>
                <CloseIcon />
              </Button>
            </div>
            <h3>{selectedNode.label}</h3>
            {selectedNode.type === 'concept' && conceptBooksList.length > 0 ? (
              <div className="map-detail-links">
                <span>{t('所属书')}</span>
                {conceptBooksList.map((node) => (
                  <Button
                    key={node.id}
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                  >
                    《{node.label}》
                  </Button>
                ))}
              </div>
            ) : null}
            {selectedNode.type === 'concept' && conceptLinks.length > 0 ? (
              <div className="map-detail-links">
                <span>{t('相关概念')}</span>
                {conceptLinks.slice(0, 8).map((node) => (
                  <Button
                    key={node.id}
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                  >
                    {node.label}
                  </Button>
                ))}
              </div>
            ) : null}
            {selectedNode.type === 'concept' && detailBookGroups.length > 0 ? (
              <div className="map-detail-books">
                <span className="map-detail-books-label">
                  {detailSampled ? `${t('跨书分布')}（${t('按最近')} ${60} ${t('条笔记统计')}）` : t('跨书分布')}
                </span>
                {detailBookGroups.slice(0, 6).map((group) => (
                  <Button key={group.bookId} type="button" onClick={() => onOpenBook(group.bookId)}>
                    <strong>《{group.title}》</strong>
                    <span>{group.count} {t('条')}</span>
                  </Button>
                ))}
                {detailRange ? (
                  <p className="muted">
                    {t('最近更新')} {detailRange.latest.slice(0, 10)}
                  </p>
                ) : null}
              </div>
            ) : null}
            {selectedNode.type === 'book' && bookConcepts.length > 0 ? (
              <div className="map-detail-links">
                <span>{t('这本书的概念')}</span>
                {bookConcepts.slice(0, 10).map((node) => (
                  <Button
                    key={node.id}
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                  >
                    {node.label}
                  </Button>
                ))}
              </div>
            ) : null}
            <div className="map-detail-notes">
              <span>{t('笔记')}</span>
              {detailLoading ? <p className="muted">{t('正在加载…')}</p> : null}
              {detailError ? <p className="inline-error" role="alert">{detailError}</p> : null}
              {!detailLoading && detailNotes.length === 0 ? <p className="muted">{t('没有可显示的笔记。')}</p> : null}
              {detailNotes.slice(0, 10).map((note) => (
                <Button key={note.id} type="button" className="map-detail-note" onClick={() => onOpenNote(note)}>
                  <strong>{noteDisplayTitle(note)}</strong>
                  <em>
                    {note.bookTitle}
                    {note.chapterTitle ? ` · ${note.chapterTitle}` : ''}
                  </em>
                </Button>
              ))}
              {detailRemaining > 0 ? (
                <p className="muted">
                  {t('还有')} {detailRemaining} {t('条…')}
                  {detailSampled ? `（${t('仅列出最近')} ${60} ${t('条')}）` : ''}
                </p>
              ) : null}
            </div>
            <div className="map-detail-actions">
              <Button type="button" className="ghost-button small" onClick={() => onFocus(selectedNode.id)}>
                {t('聚焦')}
              </Button>
              {selectedNode.type === 'book' ? (
                <Button type="button" className="primary-button small" onClick={() => onOpenBook(selectedNode.bookId)}>
                  {t('打开这本书')}
                </Button>
              ) : null}
            </div>
          </aside>
  )
}
