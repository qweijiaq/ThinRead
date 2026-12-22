import { LoadingStatus } from './Skeleton.js'
import { Button } from './Controls.js'
import { Checkbox } from './Checkbox.js'
import { Icon } from './icons.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { Suspense, type CSSProperties, type JSX } from 'react'




















import { ReaderMoreMenuPanel } from './ReaderMoreMenuPanel.js'
import { t } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'











import { ReaderSelectionToolbar } from './ReaderSelectionToolbar.js'
/** 渲染阅读器视图组件。 */
export function ReaderView({ vm }: { vm: Record<string, any> }): JSX.Element {
  const { CitationDialog, CodeReviewDialog, EchoDialog, GenerationPreflight, ListenPanel, PdfOriginalView, ReadingSummaryDialog, TextDiffDialog, applyChapterHtml, autoNext, autoNextSuppressed, bookAuthor, bookDialog, bookDialogBusy, bookDialogRef, bookForeign, bookOverlayClose, bookPodcast, bookTitle, bookTranslation, bookTranslationProgress, bookTranslationRunning, bookmarkHere, celebrate, celebration, chapter, chapterIndex, chapterTotal, citationOpen, closeBookDialog, closeListenMenu, codeReview, containerRef, contentRef, contentStyle, copyDeepLink, copyFullText, countdown, displayChars, echoOpen, echoes, editing, excerpt, exitEditing, focusMode, fullCopied, handleMouseUp, handleReaderScroll, hasTranslation, helpDialogRef, helpOpen, helpOverlayClose, html, imageCount, imageStatus, imageStatusError, linkCopied, listenMenuRef, loading, moreOpen, moreRef, navigateChapter, onAdjustStyle, onAsk, onClearMarks, onCreateMark, onExcerpt, onExplore, onListen, onListenSelection, onMarginNote, onNextChapter, onNotify, onOpenEcho, onOpenFormat, onOpenXhs, onRenameChapter, onReparseBook, onRetranslateTranslation, onSaveSummary, onShareQuote, onToggleFocus, onTranslateBook, openBookPodcastDialog, pdfBookId, pdfBookTitle, pdfOpen, pdfPage, pendingFix, plainBlocks, podcastBusy, podcastError, podcastPanel, podcastPreflight, progressFillRef, refreshPanelEpisodes, requestChapterPodcast, runChapterPodcast, saveBody, savingBody, selectedMarks, selection, sentenceFocus, sessionSecondsRef, setCitationOpen, setCodeReview, setCountdown, setEchoOpen, setEditing, setHelpOpen, setListenMenuOpen, setMoreOpen, setPdfOpen, setPendingFix, setPodcastError, setPodcastPanel, setPodcastPreflight, setSelection, setSentenceFocus, setSummaryMinutes, setSummaryOpen, setToolbar, showTranslation, startBookPodcast, style, summaryMinutes, summaryOpen, toggleAutoNext, toggleTranslationView, toolbar, translatedBlocks, translatedHtml, translatedText, translationBusy, translationProgress, understandImages, understandingImages } = vm
  return (
    <section className="reader-wrap">
      {focusMode ? (
        <Button type="button" className="focus-exit" onClick={onToggleFocus} aria-label={t('退出专注')} title={t('退出专注')}>
          <CloseIcon />
        </Button>
      ) : null}
      {helpOpen ? (
        <div className="reader-help-backdrop" {...helpOverlayClose}>
          <div
            ref={helpDialogRef}
            className="reader-help"
            role="dialog"
            aria-modal="true"
            aria-label={t('阅读快捷键')}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="reader-help-head">
              <strong>{t('阅读快捷键')}</strong>
              <Button type="button" className="icon-button" onClick={() => setHelpOpen(false)} aria-label={t('关闭')}>
                <CloseIcon />
              </Button>
            </div>
            <dl>
              <div><dt>⌘K / Ctrl+K</dt><dd>{t('打开 / 关闭搜索')}</dd></div>
              <div><dt>← / →</dt><dd>{t('上一章 / 下一章')}</dd></div>
              <div><dt>j / k</dt><dd>{t('下一章 / 上一章')}</dd></div>
              <div><dt>f</dt><dd>{t('进入 / 退出专注')}</dd></div>
              <div><dt>b</dt><dd>{t('在当前位置加书签')}</dd></div>
              <div><dt>g / G</dt><dd>{t('跳到章首 / 章尾')}</dd></div>
              <div><dt>Esc</dt><dd>{t('关闭弹层或退出专注')}</dd></div>
              <div><dt>?</dt><dd>{t('显示 / 隐藏本帮助')}</dd></div>
            </dl>
          </div>
        </div>
      ) : null}
      {countdown !== null ? (
        <div
          className="auto-next-toast"
          role="status"
          aria-live="polite"
          style={{ '--countdown-ratio': countdown / 3 } as CSSProperties}
        >
          <span>{countdown} {t('秒后进入下一章')}</span>
          <Button
            type="button"
            className="text-button"
            onClick={() => {
              autoNextSuppressed.current = true
              setCountdown(null)
            }}
          >
            {t('取消')}
          </Button>
        </div>
      ) : null}
      {celebration ? (
        <div className="goal-toast" role="status" aria-live="polite">
          {celebration}
        </div>
      ) : null}
      {loading && chapter && <LoadingStatus />}
      <div className="reader-progress" aria-hidden="true">
        {/* 缩放比例由滚动时的 DOM 直接更新，React 不再在每次重渲染时覆盖它。 */}
        <span ref={progressFillRef} style={{ transform: 'scaleX(0)' }} />
      </div>
      <div
        className={`reader${sentenceFocus ? ' is-sentence-focus' : ''}`}
        ref={containerRef}
        onMouseUp={handleMouseUp}
        aria-busy={loading}
        onScroll={handleReaderScroll}
      >
        {!chapter ? (
          <div className="reader-skeleton" aria-busy={loading}>
            {loading ? <LoadingStatus /> : <p>{t('选择一章开始')}</p>}
          </div>
        ) : (
          <article inert={loading} style={{ maxWidth: style.maxWidth }}>
            <header className="chapter-head">
              <div className="chapter-kicker" key={`kicker:${chapter.id}`}>
                {chapter.partTitle && !chapter.isPart ? (
                  <span className="chapter-part">{chapter.partTitle}</span>
                ) : null}
                {chapter.partTitle && !chapter.isPart ? ' · ' : null}
                {chapter.isPart ? `${t('篇首')} · ` : null}
                {t('约')} {displayChars.toLocaleString()} {t('字')}
                {chapterIndex != null && chapterTotal != null && chapterTotal > 0
                  ? ` · ${chapterIndex + 1} / ${chapterTotal} ${t('章')}`
                  : ''}
                {` · ${t('预计')} ${Math.max(1, Math.round(displayChars / 400))} ${t('分钟')}`}
              </div>
              <h1 key={chapter.id}>{chapter.title}</h1>
              <div className="chapter-head-actions">
                {onToggleFocus ? (
                  <Button type="button" className="ghost-button small" onClick={onToggleFocus} title={t('专注阅读')}>
                    <Icon name={focusMode ? 'eyeOff' : 'eye'} size={14} />
                    {focusMode ? t('退出专注') : t('专注')}
                  </Button>
                ) : null}
                {onAdjustStyle ? (
                  <span className="reader-font-controls">
                    <Button
                      type="button"
                      className="ghost-button small"
                      title={t('减小字号')}
                      disabled={style.fontSize <= 14}
                      onClick={() => onAdjustStyle({ fontSize: Math.max(14, style.fontSize - 1) })}
                    >
                      A−
                    </Button>
                    <Button
                      type="button"
                      className="ghost-button small"
                      title={t('增大字号')}
                      disabled={style.fontSize >= 24}
                      onClick={() => onAdjustStyle({ fontSize: Math.min(24, style.fontSize + 1) })}
                    >
                      A+
                    </Button>
                  </span>
                ) : null}
                {/* 「听读」与「播客」原先并排两个按钮，名字近、区别看不见。合成一个「听」下拉：
                    听读=逐句朗读原文，播客=双人对话脚本。用原生 details，两项始终在 DOM 里
                    （只是收起时不可见），入口可达性、快捷键遍历都不变。 */}
                <details
                  className="reader-listen-menu"
                  ref={listenMenuRef}
                  onToggle={(event) => setListenMenuOpen(event.currentTarget.open)}
                >
                  <summary className="ghost-button small">
                    <Icon name="listen" size={14} />
                    {t('听')}
                  </summary>
                  <div className="reader-listen-items" role="menu" aria-label={t('听')}>
                    <Button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        closeListenMenu()
                        onListen()
                      }}
                    >
                      <strong>{t('听读')}</strong>
                      <span>{t('逐句朗读原文')}</span>
                    </Button>
                    <Button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        closeListenMenu()
                        void requestChapterPodcast()
                      }}
                      disabled={podcastBusy || bookPodcast.running}
                      title={t('按本章生成双人播客脚本，生成后直接进听读面板播放')}
                    >
                      <strong>{podcastBusy ? t('生成中…') : t('播客')}</strong>
                      <span>{t('双人对话脚本')}</span>
                    </Button>
                  </div>
                </details>
                <Button type="button" className="ghost-button small" onClick={bookmarkHere}>
                  <Icon name="bookmark" size={14} />
                  {t('书签')}
                </Button>
                <Button type="button" className="ghost-button small" onClick={onOpenXhs}>
                  {t('小红书')}
                </Button>

                {bookForeign ? (
                  <Button
                    type="button"
                    className={`ghost-button small${showTranslation && translatedHtml ? ' is-active' : ''}`}
                    onClick={() => {
                      if (hasTranslation && !translatedHtml) onRetranslateTranslation()
                      else toggleTranslationView()
                    }}
                    disabled={(translationBusy || bookTranslationRunning) && !translatedHtml}
                    title={
                      hasTranslation && !translatedHtml
                        ? t('用新格式重新翻译，保留标题和表格')
                        : hasTranslation
                          ? showTranslation
                            ? t('切回原文')
                            : t('查看 AI 译文')
                          : t('把这章原文翻译成简体中文')
                    }
                  >
                    {translationBusy && !translatedHtml
                      ? translationProgress
                        ? `${t('翻译中')} ${translationProgress.done}/${translationProgress.total}`
                        : t('翻译中…')
                      : !hasTranslation
                        ? t('翻译')
                        : !translatedHtml
                          ? t('重新翻译')
                          : showTranslation
                            ? t('原文')
                            : t('译文')}
                  </Button>
                ) : null}

                {html ? (
                  editing ? (
                    <>
                      <Button
                        type="button"
                        className="primary-button small"
                        onClick={() => void saveBody()}
                        disabled={savingBody}
                      >
                        {savingBody ? t('保存中…') : t('保存正文')}
                      </Button>
                      <Button
                        type="button"
                        className="ghost-button small"
                        onClick={() => void exitEditing()}
                        disabled={savingBody}
                      >
                        {t('取消')}
                      </Button>
                    </>
                  ) : null
                ) : null}
                {imageStatus ? (
                  <span className={`reader-image-status${imageStatusError ? ' is-error' : ''}`} data-tip={imageStatus}>{imageStatus}</span>
                ) : null}

                <div className="reader-more" ref={moreRef}>
                  <Button
                    type="button"
                    className={`ghost-button small${moreOpen ? ' is-active' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={moreOpen}
                    onClick={() => setMoreOpen((value: any) => !value)}
                  >
                    {t('更多')}
                  </Button>
                  {moreOpen ? (
                    <ReaderMoreMenuPanel
                      onClose={() => setMoreOpen(false)}
                      pdfBookId={pdfBookId}
                      onOpenPdf={() => setPdfOpen(true)}
                      onOpenFormat={onOpenFormat}
                      canEdit={Boolean(html && !editing)}
                      onEdit={() => setEditing(true)}
                      imageCount={imageCount}
                      understandingImages={understandingImages}
                      onUnderstandImages={() => void understandImages()}
                      echoesCount={echoes.length}
                      onOpenEcho={() => setEchoOpen(true)}
                      onOpenBookPodcast={() => void openBookPodcastDialog()}
                      bookForeign={bookForeign}
                      bookTranslationRunning={bookTranslationRunning}
                      bookTranslation={bookTranslation}
                      bookTranslationProgress={bookTranslationProgress}
                      onTranslateBook={onTranslateBook}
                      hasTranslation={hasTranslation}
                      translationBusy={translationBusy}
                      onRetranslateTranslation={onRetranslateTranslation}
                      hasSummary={Boolean(onSaveSummary && chapter)}
                      onOpenSummary={() => {
                        setSummaryMinutes(Math.max(1, Math.round(sessionSecondsRef.current / 60)))
                        setSummaryOpen(true)
                      }}
                      onCopyFullText={() => void copyFullText()}
                      fullCopied={fullCopied}
                      onCopyDeepLink={() => void copyDeepLink()}
                      linkCopied={linkCopied}
                      onOpenCitation={() => setCitationOpen(true)}
                      sentenceFocus={sentenceFocus}
                      onToggleSentenceFocus={() => setSentenceFocus((value: any) => !value)}
                      onRenameChapter={onRenameChapter}
                      onReparseBook={onReparseBook}
                    />

                  ) : null}
                </div>
              </div>
            </header>
            {bookPodcast.running ? (
              <div className="inline-notice reader-podcast-status" role="status">
                {t('整本书播客进行中')} {bookPodcast.done}/{bookPodcast.total}
                {bookPodcast.currentTitle ? ` · ${bookPodcast.currentTitle}` : ''}
                <Button type="button" className="text-button" onClick={() => void bookPodcast.cancel()}>
                  {t('取消')}
                </Button>
              </div>
            ) : null}
            {podcastError ? (
              <div className="inline-error reader-podcast-status" role="alert">
                {podcastError}
                <Button type="button" className="text-button" onClick={() => setPodcastError(null)}>
                  {t('关闭')}
                </Button>
              </div>
            ) : null}
            {showTranslation && (translatedHtml || translatedText) ? (
              translatedHtml ? (
                <div
                  className="chapter-html translated-text"
                  style={contentStyle}
                  dangerouslySetInnerHTML={{ __html: translatedHtml }}
                />
              ) : (
                <div className="chapter-plain translated-text" style={contentStyle}>
                  {translatedBlocks.map((paragraph: any, index: any) => (
                    <p key={index}>{paragraph}</p>
                  ))}
                </div>
              )
            ) : html ? (
              <div
                key={editing ? 'editing' : 'viewing'}
                ref={contentRef}
                className={`chapter-html${editing ? ' is-editing' : ''}`}
                style={contentStyle}
                contentEditable={editing}
                suppressContentEditableWarning
                spellCheck={false}
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <div className="chapter-plain" style={contentStyle}>
                {plainBlocks.map((block: any, index: any) => {
                  if (block.page !== null) {
                    return (
                      <div key={index}>
                        <div className="page-marker">{t('第')} {block.page} {t('页')}</div>
                        <p>{block.text}</p>
                      </div>
                    )
                  }
                  return <p key={index}>{block.text}</p>
                })}
              </div>
            )}
            <div className="chapter-end">
              {onNextChapter && chapterIndex != null && chapterTotal != null && chapterIndex + 1 < chapterTotal ? (
                <Button type="button" className="primary-button" onClick={() => void navigateChapter(onNextChapter)}>
                  {t('下一章')}
                </Button>
              ) : (
                <span className="muted">{t('已经是最后一章')}</span>
              )}
              {onNextChapter && chapterIndex != null && chapterTotal != null && chapterIndex + 1 < chapterTotal ? (
                <Checkbox className="auto-next-toggle" checked={autoNext} onChange={(next) => toggleAutoNext(next)} label={t('读到底自动进入下一章')} />
              ) : null}
            </div>
          </article>
        )}
      </div>
      {toolbar && selection ? (
        <ReaderSelectionToolbar
          x={toolbar.x}
          y={toolbar.y}
          selection={selection}
          selectedMarkIds={selectedMarks.map((mark: any) => mark.id)}
          onCreateMark={(style, text) => onCreateMark(style, text, toolbar.startOffset)}
          onClearMarks={onClearMarks}
          onExplore={onExplore}
          onAsk={onAsk}
          onExcerpt={onExcerpt}
          onMarginNote={onMarginNote}
          onShareQuote={onShareQuote}
          onListenSelection={onListenSelection}
          onDismiss={() => {
            setSelection('')
            setToolbar(null)
          }}
          onNotify={celebrate}
        />
      ) : null}
      <Suspense fallback={null}>
      {pendingFix ? (
        <TextDiffDialog
          title={t('代码修复对比')}
          before={pendingFix.code}
          after={pendingFix.fixed}
          applyLabel={t('应用修复')}
          onApply={() => {
            const pending = pendingFix
            setPendingFix(null)
            void (async () => {
              if (!chapter) return
              try {
                const result = await bridge.applyCodeFix(chapter.id, pending.code, pending.fixed)
                applyChapterHtml(chapter.id, result.html)
                onNotify?.({
                  kind: 'info',
                  text: result.changed
                    ? `${t('已修复代码')}${pending.model ? ` · ${pending.model}` : ''}`
                    : t('代码没有需要修复的地方'),
                })
              } catch (error) {
                onNotify?.({ kind: 'error', text: messageOf(error) })
              }
            })()
          }}
          onClose={() => setPendingFix(null)}
        />
      ) : null}
      <CodeReviewDialog
        open={Boolean(codeReview?.open)}
        loading={codeReview?.loading ?? false}
        code={codeReview?.code ?? ''}
        language={codeReview?.language ?? ''}
        review={codeReview?.review ?? ''}
        error={codeReview?.error ?? null}
        model={codeReview?.model ?? ''}
        onClose={() => setCodeReview(null)}
      />

      {citationOpen ? (
        <CitationDialog
          open={citationOpen}
          title={bookTitle}
          author={bookAuthor}
          onClose={() => setCitationOpen(false)}
        />
      ) : null}
      {summaryOpen && chapter && onSaveSummary ? (
        <ReadingSummaryDialog
          chapterId={chapter.id}
          bookTitle={bookTitle}
          chapterTitle={chapter.title}
          minutes={summaryMinutes}
          onSave={onSaveSummary}
          onClose={() => setSummaryOpen(false)}
        />
      ) : null}
      {pdfOpen && pdfBookId ? (
        <PdfOriginalView
          bookId={pdfBookId}
          chapterId={chapter?.id ?? null}
          title={pdfBookTitle ?? bookTitle}
          initialPage={pdfPage}
          onClose={() => setPdfOpen(false)}
        />
      ) : null}
      {echoOpen && chapter ? (
        <EchoDialog
          bookTitle={bookTitle}
          chapterTitle={chapter.title}
          excerpt={excerpt}
          echoes={echoes}
          onOpen={(echo: any) => {
            setEchoOpen(false)
            onOpenEcho(echo)
          }}
          onClose={() => setEchoOpen(false)}
        />
      ) : null}

      {podcastPreflight && chapter ? (
        <GenerationPreflight
          open
          title={`${bookTitle} · ${chapter.title}`}
          chars={podcastPreflight.chars}
          model={podcastPreflight.model}
          provider={podcastPreflight.provider}
          mode={podcastPreflight.mode}
          images={0}
          pricing={podcastPreflight.pricing ?? undefined}
          onConfirm={() => {
            setPodcastPreflight(null)
            void runChapterPodcast()
          }}
          onCancel={() => setPodcastPreflight(null)}
          onOpenSettings={() => {
            setPodcastPreflight(null)
            onNotify?.({ kind: 'info', text: t('请在右上角设置里检查模型与价格。') })
          }}
        />
      ) : null}

      {bookDialog ? (
        <div className="modal-backdrop" {...bookOverlayClose}>
          <div
            ref={bookDialogRef}
            className="modal podcast-book-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t('整本书播客化')}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <h2>{t('整本书播客化')}</h2>
                <p className="modal-subtitle">{bookTitle}</p>
              </div>
              <Button type="button" className="icon-button" onClick={closeBookDialog} aria-label={t('关闭')}>
                <CloseIcon />
              </Button>
            </div>
            <p>{t('将按章节排队生成双人播客脚本：已有脚本的章节直接复用，单集失败会记录并继续后面的章节；取消只停止后续章节，已完成集保留。')}</p>
            <p className="podcast-book-estimate">
              {t('共')} {bookDialog.chapters} {t('章')} · {t('预计 token')} {bookDialog.tokens} · {t('预计费用')} {bookDialog.cost}
            </p>
            <p className="field-hint">
              {t('「脚本 + 合成 MP3」需要千问 TTS Key：合成在后台逐集进行，完成后可在播客面板导出整本或单集。')}
            </p>
            <div className="modal-footer">
              <div className="modal-footer-actions">
                <Button type="button" className="ghost-button small" disabled={bookDialogBusy} onClick={() => void startBookPodcast('script')}>
                  {t('仅生成脚本')}
                </Button>
                <Button type="button" className="primary-button small" disabled={bookDialogBusy} onClick={() => void startBookPodcast('script-audio')}>
                  {t('脚本 + 合成 MP3')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {podcastPanel ? (
        <ListenPanel
          key={`${podcastPanel.context.chapterId}:${podcastPanel.context.run?.runId ?? 'single'}`}
          title={podcastPanel.title}
          text={podcastPanel.text}
          scope={podcastPanel.context.chapterId}
          contentId={podcastPanel.context.artifactId}
          podcast={podcastPanel.context}
          episodes={podcastPanel.episodes}
          onPodcastChanged={() => void refreshPanelEpisodes()}
          onPodcastWholeBook={() => void openBookPodcastDialog()}
          onClose={() => setPodcastPanel(null)}
        />
      ) : null}
      </Suspense>
    </section>
  )
}
