import type { JSX } from 'react'

import { Button } from './Controls.js'
import { MoreMenuGlyph } from './ReaderMoreMenu.js'
import { t } from '../lib/i18n.js'
import type { BookTranslationInfo, BookTranslationProgress } from '../../shared/types.js'

interface ReaderMoreMenuPanelProps {
  onClose(): void
  pdfBookId: string | null | undefined
  onOpenPdf(): void
  onOpenFormat(): void
  canEdit: boolean
  onEdit(): void
  imageCount: number
  understandingImages: boolean
  onUnderstandImages(): void
  echoesCount: number
  onOpenEcho(): void
  onOpenBookPodcast(): void
  bookForeign: boolean
  bookTranslationRunning: boolean
  bookTranslation: BookTranslationInfo | null | undefined
  bookTranslationProgress: BookTranslationProgress | null | undefined
  onTranslateBook(): void
  hasTranslation: boolean
  translationBusy: boolean
  onRetranslateTranslation(): void
  hasSummary: boolean
  onOpenSummary(): void
  onCopyFullText(): void
  fullCopied: boolean
  onCopyDeepLink(): void
  linkCopied: boolean
  onOpenCitation(): void
  sentenceFocus: boolean
  onToggleSentenceFocus(): void
  onRenameChapter(): void
  onReparseBook?: () => void
}

/** 渲染阅读器更多菜单面板组件。 */
export function ReaderMoreMenuPanel(props: ReaderMoreMenuPanelProps): JSX.Element {
  const {
    onClose, pdfBookId, onOpenPdf, onOpenFormat, canEdit, onEdit, imageCount, understandingImages,
    onUnderstandImages, echoesCount, onOpenEcho, onOpenBookPodcast, bookForeign, bookTranslationRunning,
    bookTranslation, bookTranslationProgress, onTranslateBook, hasTranslation, translationBusy,
    onRetranslateTranslation, hasSummary, onOpenSummary, onCopyFullText, fullCopied, onCopyDeepLink,
    linkCopied, onOpenCitation, sentenceFocus, onToggleSentenceFocus, onRenameChapter, onReparseBook,
  } = props
  return (
                    <div className="reader-more-menu" role="menu" aria-label={t('更多操作')}>
                      {pdfBookId ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onClose()
                            onOpenPdf()
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="pdf" /></span>
                          <span>{t('原版 PDF')}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onClose()
                          onOpenFormat()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="summary" /></span>
                        <span>{t('排版')}</span>
                      </Button>
                      {/* 「编辑正文」进「更多」：正文编辑是低频动作，占着头部一行反而挤压高频项。 */}
                      {canEdit ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onClose()
                            onEdit()
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="rename" /></span>
                          <span>{t('编辑正文')}</span>
                        </Button>
                      ) : null}
                      {/* 「理解图片」原来在章节头常驻，只有含图章节才出现，却占掉了高频首行的位置；
                          挪进「更多」后仍按同样的条件渲染。 */}
                      {imageCount > 0 ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onClose()
                            onUnderstandImages()
                          }}
                          disabled={understandingImages}
                          title={t('理解本章图片，并把说明插入正文')}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="focus" /></span>
                          <span>{understandingImages ? t('理解图片中…') : t('理解图片')}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onClose()
                          onOpenEcho()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="echo" /></span>
                        <span>{t('相关笔记')}{echoesCount > 0 ? ` · ${echoesCount}` : ''}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onClose()
                          onOpenBookPodcast()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="echo" /></span>
                        <span>{t('整本书播客化')}</span>
                      </Button>
                      {bookForeign ? (
                        <Button
                          type="button"
                          role="menuitem"
                          disabled={bookTranslationRunning}
                          onClick={() => {
                            onClose()
                            onTranslateBook()
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="translate" /></span>
                          <span>
                            {bookTranslationRunning
                              ? bookTranslationProgress
                                ? `${t('翻译全书中')} ${bookTranslationProgress.done}/${bookTranslationProgress.total}`
                                : t('翻译全书中…')
                              : bookTranslation && bookTranslation.translated < bookTranslation.total
                                ? `${t('翻译全书')}${
                                    bookTranslation.translated > 0
                                      ? ` · ${t('剩余')} ${bookTranslation.total - bookTranslation.translated} ${t('章')}`
                                      : ''
                                  }`
                                : t('重新翻译全书')}
                          </span>
                        </Button>
                      ) : null}
                      {bookForeign && hasTranslation ? (
                        <Button
                          type="button"
                          role="menuitem"
                          disabled={translationBusy}
                          onClick={() => {
                            onClose()
                            onRetranslateTranslation()
                          }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="translate" /></span>
                          <span>{t('重新翻译')}</span>
                        </Button>
                      ) : null}
                      {hasSummary ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                              onClose()
                              onOpenSummary()
                            }}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="summary" /></span>
                          <span>{t('阅读小结')}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onClose()
                          onCopyFullText()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="copy" /></span>
                        <span>{fullCopied ? t('已复制') : t('复制全文')}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onClose()
                          onCopyDeepLink()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="link" /></span>
                        <span>{linkCopied ? t('已复制链接') : t('复制深链')}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onClose()
                          onOpenCitation()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="cite" /></span>
                        <span>{t('导出引用')}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        aria-pressed={sentenceFocus}
                        onClick={() => {
                          onClose()
                          onToggleSentenceFocus()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="focus" /></span>
                        <span>{sentenceFocus ? t('退出逐句') : t('逐句专注')}</span>
                      </Button>
                      <Button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onClose()
                          onRenameChapter()
                        }}
                      >
                        <span className="reader-more-icon"><MoreMenuGlyph kind="rename" /></span>
                        <span>{t('改名')}</span>
                      </Button>
                      {onReparseBook ? (
                        <Button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onClose()
                            onReparseBook()
                          }}
                          title={t('章节切分不对时用：按新的规则重新拆分全书章节，笔记会尽量归位')}
                        >
                          <span className="reader-more-icon"><MoreMenuGlyph kind="split" /></span>
                          <span>{t('重新拆分章节')}</span>
                        </Button>
                      ) : null}
                    </div>
  )
}
