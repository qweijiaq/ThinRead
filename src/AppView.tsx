import { Button, TooltipHost } from './components/Controls.js'
import { CloseIcon } from './components/Icon.js'
import { ShortcutsHelp } from './components/ShortcutsHelp.js'
import type * as React from 'react'
import { bridge } from './lib/bridge.js'
import { Suspense, type JSX } from 'react'

















import { TOAST_ACTION_MS, TOAST_PLAIN_MS } from './hooks/useToast.js'
import { ChevronIcon } from './components/Icon.js'
import { t } from './lib/i18n.js'












import { PROVIDER_PRESETS } from '../shared/types.js'
import { ConfirmHost } from './components/ConfirmDialog.js'
import { AppLockScreen } from './components/AppLockScreen.js'
import { ChapterList } from './components/ChapterList.js'
import { LoadingStatus, PageLoading } from './components/Skeleton.js'
import { DeepParseOverlay } from './components/DeepParseOverlay.js'

import { TaskCenter } from './components/TaskCenter.js'
import { TopBar } from './components/TopBar.js'
import { messageOf } from './lib/errors.js'


import { isoWeekLabel } from './lib/week.js'
/** 渲染应用视图组件。 */
export function AppView(vm: Record<string, any>): JSX.Element {
  const { BookCompose, BookTrashDialog, ChapterTrashDialog, ChatPanel, ContentView, FeynmanPanel, FormatPanel, GenerationPreflight, ImportDialog, KnowledgeMap, LabView, Library, ListenPanel, ManualView, MarginNoteDialog, MergeBooksDialog, NotesLibrary, NotesPanel, OnboardingDialog, OrganizeDialog, Reader, ReadingPlanDialog, RenameDialog, SearchDialog, SettingsDialog, ShareDialog, SplitBookDialog, StatsView, WeeklyReviewsView, XhsCarouselDialog, allNotes, appInfo, appTheme, applyChapterFlags, applyReaderStyle, askAboutSelection, backgroundTasks, book, bookTranslation, bookTranslationProgress, bookTranslationRunning, bookTrashOpen, bookmarks, books, booksLoaded, cancelGeneration, changeAppTheme, chapter, chapterPosition, chapterTitles, chapterTrashOpen, chapters, chatSeed, classifyChaptersForBook, classifyError, classifyMode, classifying, clearReaderMarks, composeMountedBookId, contentFocusId, coreMode, createNote, createReaderBookmark, createReaderMark, crossBookNotes, deepParse, deleteBook, deleteChapterList, deleteReaderBookmark, deleteReaderMark, dismissOnboarding, echoExcerpt, error, expandNote, expandingNoteId, finishOnboarding, focusNote, formatBusy, formatCurrentChapter, formatError, formatMessages, formatNote, generate, generating, goNextChapter, goPrevChapter, handleComposeDirtyChange, handleHighlightsImported, handleImported, handleMerged, handleOcrStarted, handleSplit, hasTranslation, importFile, importOpen, importSampleBook, importing, jumpToQuote, labMounted, labTool, listen, listenChapter, listenSelection, loadingChapter, locked, mainView, manualReturn, mapQuery, marginQuote, mergeOpen, noteCounts, notes, onboardingOpen, openBook, openBookAt, openBookXhs, openBookmark, openChapter, openChapterXhs, openCompose, openLab, openLibraryNote, openManual, openMapBook, openMapNote, openNote, openOrganize, openRelatedNote, openSampleBook, openSearchResult, organizeOpen, partial, pendingGenerate, planBook, planVersion, positionTarget, preflightKey, railCollapsed, readerFocus, readerMarks, readerStyle, reading, refreshBook, refreshBooksQuietly, removeNote, renameTarget, reparseBook, requestGenerate, resetChapterFormat, retranslateChapter, returnBook, runSearchCommand, sampleBook, sampleBookId, saveLabReport, saveMarginNote, saveRename, saveTutorNote, scrollTarget, searchOpen, setBackgroundTasks, setBookTrashOpen, setBooks, setChapterTrashOpen, setContentFocusId, setCoreMode, setImportOpen, setLabTool, setListen, setMainView, setMapQuery, setMarginQuote, setMergeOpen, setOnboardingOpen, setOrganizeOpen, setPendingGenerate, setPlanBook, setPlanVersion, setRailCollapsed, setReaderFocus, setRenameTarget, setSearchOpen, setSettings, setSettingsFocusModels, setSettingsOpen, setShareTarget, setShortcutsOpen, setSidePanelCollapsed, setSideTab, setSideWidth, setSplitOpen, setTextImport, setToast, setXhsTarget, settings, settingsFocusModels, settingsOpen, shareCurrentBook, shareDeck, shareLibraryNote, shareNote, shareQuote, shareTarget, shelfSection, shortcutsOpen, showSection, showTranslation, sidePanelCollapsed, sideTab, sideWidth, splitOpen, startRenameBook, startRenameChapter, startRenamePart, startSideResize, suggestions, takeChapterPosition, textImport, toast, toggleReaderFocus, toggleTranslation, translateWholeBook, translating, translationProgress, unlockApp, updateNote, updateReaderStyle, visibleChapters, xhsTarget } = vm
  return (
    <div data-view={mainView} className={`app${reading ? readerFocus ? ' is-focus' : '' : ' has-rail'}${railCollapsed ? ' rail-collapsed' : ''}`}>
      <TopBar
        book={book}
        settings={settings}
        importing={importing}
        section={shelfSection}
        activeView={mainView}
        onSection={showSection}
        onLibrary={() => showSection('books')}
        collapsed={railCollapsed}
        onCollapse={() => setRailCollapsed((v: any) => !v)}
        onDeepRead={() => { setReaderFocus(false); setSidePanelCollapsed(false); setSideTab('notes') }}
        onStats={() => setMainView('stats')}
        onTrash={() => setBookTrashOpen(true)}
        onImport={() => setImportOpen(true)}
        onSettings={() => setSettingsOpen(true)}
        onSearch={() => setSearchOpen(true)}
        onNotes={() => setMainView('notes')}
        notesActive={mainView === 'notes'}
        onMap={() => { setMapQuery(''); setMainView('map') }}
        mapActive={mainView === 'map'}
        onLab={() => {
          setLabTool('library-research')
          openLab()
        }}
        labActive={mainView === 'lab'}
        onCompose={() => void openCompose(book?.id)}
        composeActive={mainView === 'compose'}
        onContent={() => {
          setContentFocusId(null)
          setMainView('content')
        }}
        contentActive={mainView === 'content'}
        onManual={openManual}
        onRenameBook={book ? () => startRenameBook(book) : undefined}
        coreMode={coreMode}
        onToggleCoreMode={setCoreMode}
        onboardingOpen={onboardingOpen}
      />

      <TaskCenter
        tasks={backgroundTasks}
        onRetry={(task) => {
          const retry = task.retry
          if (!retry) return
          setBackgroundTasks((current: any) =>
            current.map((item: any) =>
              item.id === task.id
                ? {
                    ...item,
                    status: 'running',
                    detail: retry.kind === 'compose' ? t('正在继续成稿') : t('正在重试失败章节'),
                    done: 0,
                    total: retry.kind === 'compose' ? 1 : retry.chapterIds.length,
                    failures: [],
                    retry: undefined,
                  }
                : item,
            ),
          )
          const resume = task.status === 'paused'
          const run =
            retry.kind === 'translate'
              ? retry.chapterId
                ? bridge.translateChapter(retry.chapterId)
                : bridge.translateBook(retry.bookId, { chapterIds: retry.chapterIds })
              : retry.kind === 'compose'
              ? bridge
                  .composeBook(retry.bookId, retry.composeOptions ?? { length: 'tight', voice: 'calm' })
                  .then(() => undefined)
              : retry.chapterId
                ? retry.kind === 'notes'
                  ? bridge.generateNotes(retry.chapterId)
                  : bridge.formatChapter(retry.chapterId, undefined, retry.formatOptions).then(() => undefined)
                : retry.kind === 'notes'
                  ? bridge.generateBookNotes(retry.bookId, { onlyMissing: resume, chapterIds: retry.chapterIds })
                  : bridge.formatBook(retry.bookId, { onlyMissing: resume, chapterIds: retry.chapterIds })
          void run.catch((err: unknown) => {
            const message = messageOf(err)
            setBackgroundTasks((current: any) =>
              current.map((item: any) =>
                item.id === task.id ? { ...item, status: 'error', detail: `${t('重试失败')}：${message}` } : item,
              ),
            )
            setToast({ kind: 'error', text: message })
          })
        }}
        onCancel={(task) => {
          const target = task.chapterId
            ? { chapterId: task.chapterId }
            : task.bookId
              ? { bookId: task.bookId }
              : undefined
          if (task.kind === 'notes') void bridge.cancelGeneration(target)
          else if (task.kind === 'format') void bridge.cancelFormat(target)
          else if (task.kind === 'compose') void bridge.cancelBookCompose(target)
          else if (task.kind === 'translate') void bridge.cancelTranslation(target)
          else void bridge.cancelOcrImport()
        }}
        onDismiss={(id) => {
          void bridge.dismissAiJob(id)
          setBackgroundTasks((current: any) => current.filter((task: any) => task.id !== id))
        }}
        onOpenStats={() => setMainView('stats')}
      />

      {toast ? (
        <div
          key={`${toast.kind}:${toast.text}`}
          className={`toast ${toast.kind}${toast.action ? ' has-action' : ''}`}
          role={toast.kind === 'error' ? 'alert' : 'status'}
          aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}
        >
          <span className="toast-text">{toast.text}</span>
          {toast.action ? (
            <Button
              type="button"
              className="toast-action"
              onClick={() => {
                toast.action?.onClick()
                setToast(null)
              }}
            >
              {toast.action.label}
            </Button>
          ) : null}
          <Button type="button" onClick={() => setToast(null)} aria-label={t('关闭提示')}>
            <CloseIcon />
          </Button>
          <span
            className="toast-progress"
            aria-hidden="true"
            style={{ animationDuration: `${toast.action ? TOAST_ACTION_MS : TOAST_PLAIN_MS}ms` }}
          />
        </div>
      ) : null}

      {mainView === 'manual' ? (
        <Suspense fallback={<PageLoading />}>
          <ManualView onBack={() => setMainView(manualReturn)} />
        </Suspense>
      ) : mainView === 'lab' ? null : mainView === 'weekly' ? (
        <Suspense fallback={<PageLoading />}>
          <WeeklyReviewsView onBack={() => setMainView('stats')} />
        </Suspense>
      ) : mainView === 'stats' ? (
        <Suspense fallback={<PageLoading />}>
          <StatsView
            books={books}
            onBack={() => setMainView('reader')}
            onOpenWeeklyReview={() => {
              setLabTool('weekly-review')
              openLab()
            }}
            onOpenWeeklyReviews={() => setMainView('weekly')}
            onSaveWeeklyReview={async (markdown: any) => {
              const week = isoWeekLabel()
              await bridge.saveWeeklyReview({
                week,
                title: `${t('每周复盘')} · ${week}`,
                content: markdown,
              })
              setToast({ kind: 'info', text: t('已存为本周复盘。') })
            }}
          />
        </Suspense>
      ) : mainView === 'notes' ? (
        <Suspense fallback={<PageLoading />}>
          <NotesLibrary
            onExplore={(term: any) => { setMapQuery(term); setMainView('map') }}
            books={books}
            onBack={() => setMainView('reader')}
            onOpen={(note: any) => void openLibraryNote(note)}
            onShare={shareLibraryNote}
            onShareDeck={shareDeck}
          />
        </Suspense>
      ) : mainView === 'map' ? (
        <Suspense fallback={<PageLoading />}>
          <KnowledgeMap
            initialQuery={mapQuery}
            books={books}
            onBack={() => setMainView('reader')}
            onOpenNote={(node: any) => void openMapNote(node)}
            onOpenBook={(bookId: any) => void openMapBook(bookId)}
          />
        </Suspense>
      ) : mainView === 'content' ? (
        <Suspense fallback={<PageLoading />}>
          <ContentView
            books={books}
            initialItemId={contentFocusId}
            onBack={() => setMainView('reader')}
            onOpenSource={(bookId: any, chapterId: any) => {
              setMainView('reader')
              void openSearchResult({
                type: chapterId ? 'chapter' : 'book',
                id: chapterId ?? bookId,
                bookId,
                bookTitle: '',
                chapterId,
                chapterTitle: null,
                title: '',
                snippet: '',
                updatedAt: null,
              })
            }}
            onAppliedSource={(bookId: any, chapterId: any) => {
              if (book?.id !== bookId) return
              const meta = chapters.find((item: any) => item.id === chapterId)
              if (meta) void openChapter(book.id, meta, chapters)
            }}
          />
        </Suspense>
      ) : mainView === 'compose' ? null : book ? (
        <div
          className={`workspace${sidePanelCollapsed ? ' is-side-collapsed' : ''}`}
          style={{ '--side-width': `${sideWidth}px` } as React.CSSProperties}
        >
          <ChapterList
            chapters={chapters}
            currentId={chapter?.id ?? null}
            noteCounts={noteCounts}
            progress={book.progress}
            onSelect={(meta) => void openChapter(book.id, meta, chapters)}
            onOrganize={openOrganize}
            onDelete={(meta) => void deleteChapterList([meta.id])}
            onRename={startRenameChapter}
            onRenamePart={startRenamePart}
            bookmarks={bookmarks}
            onOpenBookmark={(bookmark) => void openBookmark(bookmark)}
            onDeleteBookmark={(id) => void deleteReaderBookmark(id)}
          />
          <Suspense fallback={<PageLoading />}>
          <Reader
            takeChapterPosition={takeChapterPosition}
            chapter={chapter}
            loading={loadingChapter}
            style={readerStyle}
            bookTitle={book?.title ?? ''}
            bookAuthor={book?.author ?? ''}
            scrollTarget={scrollTarget}
            echoes={crossBookNotes}
            excerpt={echoExcerpt}
            translatedText={chapter?.translatedText ?? null}
            translatedHtml={chapter?.translatedHtml ?? null}
            hasTranslation={hasTranslation}
            showTranslation={showTranslation}
            translationBusy={translating}
            translationProgress={translationProgress}
            onToggleTranslation={toggleTranslation}
            onRetranslateTranslation={() => void retranslateChapter()}
            bookForeign={bookTranslation?.foreign ?? false}
            bookTranslation={bookTranslation}
            bookTranslationRunning={bookTranslationRunning}
            bookTranslationProgress={bookTranslationProgress}
            onTranslateBook={() => void translateWholeBook()}
            marks={readerMarks}
            onCreateMark={(style: any, text: any) => void createReaderMark(style, text)}
            onClearMarks={(ids: any) => void clearReaderMarks(ids)}
            onOpenFormat={() => setSideTab('format')}
            onOpenEcho={(echo: any) => void openRelatedNote(echo)}
            onListen={() => {
              if (chapter) setListen({ title: chapter.title, text: chapter.text, scope: chapter.id })
            }}
            onRenameChapter={() => {
              if (chapter) startRenameChapter(chapter)
            }}
            onExcerpt={(text: any) => {
              if (!book || !chapter) return
              void createNote({bookId:book.id, chapterId:chapter.id, kind:'highlight', quote:text, content:text})
                .then(() => setToast({kind:'info',text:t('摘录已保存')}))
                .catch((err: any) => setToast({kind:'error',text:messageOf(err)}))
            }}
            onMarginNote={(quote: any) => setMarginQuote(quote)}
            onAsk={(text: any, intent: any) => {
              setReaderFocus(false)
              setSidePanelCollapsed(false)
              askAboutSelection(text, intent)
            }}
            onExplore={(term: any) => { setMapQuery(term); setMainView('map') }}
            onShareQuote={shareQuote}
            onListenSelection={listenSelection}
            onOpenXhs={openChapterXhs}
            positionTarget={positionTarget}
            onCreateBookmark={(input: any) => void createReaderBookmark(input)}
            pdfBookId={book.format === 'pdf' || book.format === 'pdf-ocr' ? book.id : undefined}
            pdfBookTitle={book.title}
            chapterIndex={chapterPosition >= 0 ? chapterPosition : undefined}
            chapterTotal={visibleChapters.length}
            onPrevChapter={goPrevChapter}
            onNextChapter={goNextChapter}
            onAdjustStyle={applyReaderStyle}
            focusMode={readerFocus}
            onToggleFocus={toggleReaderFocus}
            onNotify={setToast}
            onReparseBook={() => void reparseBook()}
            onSaveSummary={
              chapter
                ? async (title: any, markdown: any) => {
                    await saveLabReport(title, markdown, chapter.bookId, chapter.id)
                  }
                : undefined
            }
          />
          </Suspense>
          {!sidePanelCollapsed ? (
            <div
              className="side-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label={t('调整笔记栏宽度')}
              tabIndex={0}
              onPointerDown={startSideResize}
              onDoubleClick={() => setSideWidth(500)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault()
                  const delta = event.key === 'ArrowLeft' ? 20 : -20
                  setSideWidth((current: any) => Math.min(720, Math.max(340, current + delta)))
                }
              }}
            />
          ) : null}
          {sidePanelCollapsed ? (
            <aside className="side-rail" aria-label={t('侧栏已收起')}>
              <Button type="button" onClick={() => { setSideTab('notes'); setSidePanelCollapsed(false) }}>
                {t('本章笔记')}
              </Button>
              <Button type="button" onClick={() => { setSideTab('chat'); setSidePanelCollapsed(false) }}>
                {t('问答')}
              </Button>
            </aside>
          ) : (
          <aside className="side-panel">
            <div className="side-tabs">
              <Button
                type="button"
                className={`side-tab${sideTab === 'notes' ? ' active' : ''}`}
                aria-pressed={sideTab === 'notes'}
                onClick={() => setSideTab('notes')}
              >
                {t('本章笔记')}
              </Button>
              <Button
                type="button"
                className={`side-tab${sideTab === 'chat' ? ' active' : ''}`}
                aria-pressed={sideTab === 'chat'}
                onClick={() => setSideTab('chat')}
              >
                {t('问答')}
              </Button>
              {!coreMode ? (
                <Button
                  type="button"
                  className={`side-tab${sideTab === 'feynman' ? ' active' : ''}`}
                  aria-pressed={sideTab === 'feynman'}
                  onClick={() => setSideTab('feynman')}
                >
                  {t('自测')}
                </Button>
              ) : null}
              <Button
                type="button"
                className={`side-tab${sideTab === 'format' ? ' active' : ''}`}
                aria-pressed={sideTab === 'format'}
                onClick={() => setSideTab('format')}
              >
                {t('排版')}
              </Button>
              <Button
                type="button"
                className="side-tab-collapse"
                onClick={() => setSidePanelCollapsed(true)}
                title={t('收起侧栏')}
                aria-label={t('收起侧栏')}
              >
                <ChevronIcon direction="right" />
              </Button>
            </div>
            <Suspense fallback={<LoadingStatus />}>
            {sideTab === 'notes' ? (
              <NotesPanel
                chapter={chapter}
                bookTitle={book?.title ?? ''}
                author={book?.author ?? ''}
                notes={notes}
                allNotes={allNotes}
                chapterTitles={chapterTitles}
                generating={generating}
                loading={loadingChapter}
                partial={partial}
                error={error}
                report={chapter?.noteReport ?? null}
                generationMode={settings?.generationMode ?? 'standard'}
                modelLabel={settings?.notesModel || settings?.model || ''}
                demo={settings?.demo ?? false}
                coreMode={coreMode}
                marks={readerMarks}
                crossBookNotes={crossBookNotes}
                onOpenRelated={openRelatedNote}
                focusNoteId={focusNote?.id ?? null}
                focusKey={focusNote?.key ?? 0}
                expandingNoteId={expandingNoteId}
                onGenerate={requestGenerate}
                onCancel={cancelGeneration}
                onCreate={createNote}
                onUpdate={updateNote}
                onDelete={removeNote}
                onExpand={expandNote}
                onJumpQuote={jumpToQuote}
                onOpenNote={openNote}
                onListen={listenChapter}
                onShare={shareNote}
                onDeleteMark={deleteReaderMark}
                onRevealMark={jumpToQuote}
                compareModels={
                  settings && settings.provider !== 'demo'
                    ? (PROVIDER_PRESETS.find((item) => item.id === settings.provider)?.suggestedModels ?? [])
                    : []
                }
              />
            ) : sideTab === 'chat' ? (
              <ChatPanel
                key={chapter?.id ?? 'no-chapter'}
                chapter={chapter}
                bookTitle={book?.title ?? ''}
                seed={chatSeed}
                onJumpQuote={jumpToQuote}
                onSave={(text: any) => saveTutorNote(`${t('问答')} · ${chapter?.title ?? ''}`, text)}
              />
            ) : sideTab === 'feynman' ? (
              <FeynmanPanel
                key={chapter?.id ?? 'no-chapter'}
                chapter={chapter}
                bookTitle={book?.title ?? ''}
                hasNotes={notes.some(
                  (note: any) => note.kind === 'condensed' || note.kind === 'point' || note.kind === 'claim',
                )}
                onSave={(text: any) => saveTutorNote(`${t('我的理解')} · ${chapter?.title ?? ''}`, text)}
              />
            ) : (
              <FormatPanel
                chapter={chapter}
                style={readerStyle}
                busy={formatBusy}
                error={formatError}
                note={formatNote}
                messages={formatMessages}
                demo={settings?.demo ?? false}
                onFormat={(instruction: any, options: any) => void formatCurrentChapter(instruction, options)}
                onReset={() => void resetChapterFormat()}
                onStyleChange={updateReaderStyle}
              />
            )}
            </Suspense>
          </aside>
          )}
        </div>
      ) : (
        <Suspense fallback={<PageLoading />}>
        <Library
          key={shelfSection}
          returnBook={returnBook}
          section={shelfSection}
          onShowAll={() => showSection('books')}
          onText={() => { setTextImport(true); setImportOpen(true) }}
          onSample={async () => {
            try {
              const id = await importSampleBook()
              if (id) await openSampleBook(id)
            } catch (error) { setToast({ kind: 'error', text: messageOf(error) }) }
          }}
          books={books}
          loading={!booksLoaded}
          importing={importing}
          onOpen={(bookId: any) => void openBook(bookId)}
          onImport={() => setImportOpen(true)}
          onOpenTrash={() => setBookTrashOpen(true)}
          onDelete={(bookId: any) => void deleteBook(bookId)}
          onRename={startRenameBook}
          onCompose={(bookId: any) => void openCompose(bookId)}
          onPlan={setPlanBook}
          onShelfStatus={(bookId: any, status: any) => {
            // 先乐观更新，点下去立刻看到变化；失败再回滚并提示。
            const previous = books.find((book: any) => book.id === bookId)?.shelfStatus
            setBooks((current: any) => current.map((book: any) => (book.id === bookId ? { ...book, shelfStatus: status } : book)))
            void bridge
              .setBookShelfStatus(bookId, status)
              .then((updated) => {
                setBooks((current: any) => current.map((book: any) => (book.id === updated.id ? updated : book)))
              })
              .catch((error) => {
                if (previous) {
                  setBooks((current: any) =>
                    current.map((book: any) => (book.id === bookId ? { ...book, shelfStatus: previous } : book)),
                  )
                }
                setToast({ kind: 'error', text: messageOf(error) })
              })
          }}
          onOpenPlan={(bookId: any, chapterId: any) => void openBookAt(bookId, chapterId)}
          onOpenReviewNote={(note: any) => void openLibraryNote(note)}
          planVersion={planVersion}
          onMerge={() => setMergeOpen(true)}
          onSettings={() => setSettingsOpen(true)}
          onStats={() => setMainView('stats')}
          demo={settings?.demo ?? false}
        />
        </Suspense>
      )}

      {composeMountedBookId && book && composeMountedBookId === book.id ? (
        <div className={`compose-shell${mainView === 'compose' ? ' is-active' : ''}`}>
          <Suspense fallback={<PageLoading />}>
            <BookCompose
              key={book.id}
              book={book}
              chapters={chapters}
              onBack={() => setMainView('reader')}
              onOpenChapter={(chapterId: any) => {
                const meta = chapters.find((item: any) => item.id === chapterId)
                setMainView('reader')
                if (meta) void openChapter(book.id, meta, chapters)
              }}
              onShareBook={() => void shareCurrentBook()}
              onOpenXhsBook={openBookXhs}
              onSplitBook={() => setSplitOpen(true)}
              onDirtyChange={handleComposeDirtyChange}
              compareModels={
                settings && settings.provider !== 'demo'
                  ? (PROVIDER_PRESETS.find((item) => item.id === settings.provider)?.suggestedModels ?? [])
                  : []
              }
            />
          </Suspense>
        </div>
      ) : null}

      {labMounted ? (
        <div className={`lab-shell${mainView === 'lab' ? ' is-active' : ''}`}>
          <Suspense fallback={<PageLoading />}>
            <LabView
              key={labTool}
              initialToolId={labTool}
              books={books}
              onBack={() => setMainView('reader')}
              onSaveReport={saveLabReport}
              onListen={(title: any, text: any) => setListen({ title, text })}
              demo={settings?.demo ?? false}
            />
          </Suspense>
        </div>
      ) : null}

      {onboardingOpen ? (
        <Suspense fallback={null}>
          <OnboardingDialog
            hasSample={Boolean(sampleBookId ?? sampleBook)}
            demo={settings?.demo ?? true}
            onImportSample={importSampleBook}
            onOpenSample={(bookId: any) => void openSampleBook(bookId)}
            onOpenImport={() => {
              finishOnboarding()
              setImportOpen(true)
            }}
            onOpenSettings={() => {
              finishOnboarding()
              setSettingsFocusModels(true)
              setSettingsOpen(true)
            }}
            onClose={finishOnboarding}
            onDismiss={dismissOnboarding}
          />
        </Suspense>
      ) : null}

      <Suspense fallback={null}>
      {settings ? (
        <SettingsDialog
          open={settingsOpen}
          focusModels={settingsFocusModels}
          settings={settings}
          appInfo={appInfo}
          theme={appTheme}
          onThemeChange={changeAppTheme}
          onOpenManual={openManual}
          onOpenOnboarding={() => {
            setSettingsOpen(false)
            setOnboardingOpen(true)
          }}
          coreMode={coreMode}
          onToggleCoreMode={setCoreMode}
          onClose={() => {
            setSettingsOpen(false)
            setSettingsFocusModels(false)
          }}
          onSaved={(saved: any, options: any) => {
            setSettings(saved)
            if (!options?.silent) {
              setToast({
                kind: 'info',
                text: saved.demo ? t('已切换到演示模式') : `${t('已保存设置')} · ${saved.model}`,
              })
            }
          }}
          onTestResult={(result: any) => {
            // 主进程已按网络/鉴权/限流分了中文文案；再过一遍 messageOf 是兜底：老版本主进程、
            // 或 SDK 仍抛英文原文时（`fetch failed`、`getaddrinfo ENOTFOUND …`），这里统一
            // 翻译成可行动的中文，并剥掉 `Error invoking remote method 'x':` 之类的前缀。
            setToast({ kind: result.ok ? 'info' : 'error', text: result.ok ? result.message : messageOf(result.message) })
          }}
        />
      ) : null}

      <SearchDialog
        open={searchOpen}
        hasBook={Boolean(book)}
        onClose={() => setSearchOpen(false)}
        onOpen={(result: any) => void openSearchResult(result)}
        onCommand={runSearchCommand}
      />

      <ShortcutsHelp open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} showReaderKeys={false} />

      {listen ? (
        <ListenPanel
          title={listen.title}
          text={listen.text}
          scope={listen.scope}
          demo={settings?.demo ?? false}
          onSettingsChanged={setSettings}
          onClose={() => setListen(null)}
        />
      ) : null}

      {marginQuote && chapter ? (
        <MarginNoteDialog
          chapter={chapter}
          quote={marginQuote}
          onSave={saveMarginNote}
          onClose={() => setMarginQuote(null)}
        />
      ) : null}

      {renameTarget ? (
        <RenameDialog
          open
          title={
            renameTarget.kind === 'book'
              ? t('编辑书籍信息')
              : renameTarget.kind === 'chapter'
                ? t('重命名章节')
                : t('重命名分篇')
          }
          label={renameTarget.kind === 'book' ? t('书名') : renameTarget.kind === 'chapter' ? t('章节名') : t('分篇名')}
          value={renameTarget.value}
          secondaryLabel={renameTarget.kind === 'book' ? t('作者') : undefined}
          secondaryValue={renameTarget.kind === 'book' ? renameTarget.author : undefined}
          onSave={saveRename}
          onClose={() => setRenameTarget(null)}
        />
      ) : null}

      {planBook ? (
        <Suspense fallback={null}>
          <ReadingPlanDialog
            book={planBook}
            onOpenChapter={(chapterId: any) => {
              const target = planBook
              setPlanBook(null)
              setPlanVersion((value: any) => value + 1)
              void openBookAt(target.id, chapterId)
            }}
            onClose={() => {
              setPlanBook(null)
              setPlanVersion((value: any) => value + 1)
            }}
          />
        </Suspense>
      ) : null}

      {shareTarget ? (
        <ShareDialog
          note={shareTarget.note ?? null}
          book={shareTarget.book ?? null}
          notes={shareTarget.notes ?? null}
          initialTemplate={shareTarget.initialTemplate}
          onClose={() => setShareTarget(null)}
        />
      ) : null}

      {xhsTarget && book ? (
        <Suspense fallback={null}>
          <XhsCarouselDialog
            bookId={book.id}
            bookTitle={book.title}
            author={book.author}
            chapters={chapters}
            chapterId={xhsTarget.chapterId ?? null}
            chapterTitle={xhsTarget.chapterId ? chapterTitles[xhsTarget.chapterId] ?? null : null}
            initialScope={xhsTarget.scope}
            onClose={() => setXhsTarget(null)}
          />
        </Suspense>
      ) : null}

      <OrganizeDialog
        open={organizeOpen}
        chapters={chapters}
        suggestions={suggestions}
        mode={classifyMode}
        error={classifyError}
        busy={classifying}
        onClose={() => setOrganizeOpen(false)}
        onClassify={() => void classifyChaptersForBook()}
        onApply={applyChapterFlags}
        onDelete={deleteChapterList}
        onOpenTrash={() => setChapterTrashOpen(true)}
      />

      <GenerationPreflight
        open={Boolean(pendingGenerate)}
        title={chapter?.title ?? ''}
        chars={chapter?.chars ?? 0}
        model={settings?.notesModel || settings?.model || t('未配置模型')}
        provider={
          PROVIDER_PRESETS.find((item) => item.id === settings?.provider)?.label ??
          settings?.provider ??
          ''
        }
        mode={settings?.generationMode ?? 'standard'}
        images={((chapter?.formattedHtml ?? chapter?.html ?? '').match(/<img\b/gi) ?? []).length}
        pricing={settings?.aiPricing[settings?.notesModel || settings?.model || '']}
        onConfirm={(dontAsk: any) => {
          if (dontAsk) {
            try {
              sessionStorage.setItem(preflightKey, '1')
            } catch {
              // 忽略存储失败。
            }
          }
          const fresh = pendingGenerate?.fresh ?? false
          setPendingGenerate(null)
          void generate(fresh)
        }}
        onCancel={() => setPendingGenerate(null)}
        onOpenSettings={() => {
          setPendingGenerate(null)
          setSettingsOpen(true)
        }}
      />

      <BookTrashDialog
        open={bookTrashOpen}
        onClose={() => setBookTrashOpen(false)}
        onChanged={refreshBooksQuietly}
      />

      <ChapterTrashDialog
        open={chapterTrashOpen}
        onClose={() => setChapterTrashOpen(false)}
        onChanged={() => {
          if (book) void refreshBook(book.id)
          refreshBooksQuietly()
        }}
      />

      <MergeBooksDialog
        open={mergeOpen}
        books={books}
        onClose={() => setMergeOpen(false)}
        onMerged={(merged: any) => void handleMerged(merged)}
      />

      <SplitBookDialog
        open={splitOpen}
        book={book}
        chapters={chapters}
        onClose={() => setSplitOpen(false)}
        onSplit={(newBook: any) => void handleSplit(newBook)}
      />

      <ImportDialog
        initialMode={textImport ? 'text' : 'file'}
        open={importOpen}
        onClose={() => { setTextImport(false); setImportOpen(false) }}
        onFileImport={importFile}
        onImported={(imported: any) => void handleImported(imported)}
        onHighlightsImported={(result: any) => void handleHighlightsImported(result)}
        onOcrStarted={handleOcrStarted}
      />

      </Suspense>

      <DeepParseOverlay
        open={Boolean(deepParse)}
        title={deepParse?.title ?? ''}
        startedAt={deepParse?.startedAt ?? Date.now()}
        progress={deepParse?.progress ?? null}
        onCancel={() => bridge.cancelBookImport()}
      />

      <ConfirmHost />
      <TooltipHost />
      {locked ? <AppLockScreen onUnlock={unlockApp} /> : null}
    </div>
  )
}
