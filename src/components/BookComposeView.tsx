import { 
  composeOutputTarget } from '../lib/compose-estimate.js'






import { Button, TextArea } from './Controls.js'



import {  type JSX } from 'react'
import { countUnit, t } from '../lib/i18n.js'
import type { 
  BookComposeOptions,
  BookGenre,
  LabArtifact } from '../../shared/types.js'













import { CompareModelDialog } from './CompareModelDialog.js'
import { PublishDialog } from './PublishDialog.js'
import { Select } from './Select.js'
import { TextDiffDialog } from './TextDiffDialog.js'

import { versionLabel } from '../lib/book-compose.js'



import { BOOK_GENRE_OPTIONS, bookGenreLabel } from '../lib/genres.js'
import { GlossaryTip } from './GlossaryTip.js'
import { NextStepBar } from './NextStepBar.js'
import { Markdown } from './Markdown.js'
/** 渲染书籍成书视图组件。 */
export function BookComposeView({ vm }: { vm: Record<string, any> }): JSX.Element {
  const { applySectionRewrite, article, book, busyAction, cancelCompose, cancelFormat, cancelGeneration, cardsByChapter, changeGenre, chaptersCollapsed, closeShareMenu, compareBusy, compareDiff, compareError, compareModels, compareOpen, compareWithModel, compose, composeCostText, composeOptions, composeProgress, composeSpentText, composing, condensedByChapter, copyArticle, degradedNotice, dirty, editing, editor, error, exportHtml, exportMarkdown, exportPdf, formatBook, formatProgress, formatResult, formatting, generateBook, generateCostText, generatedChapters, generation, generationResult, genre, history, loadingNotes, mergeRequests, missing, notes, notice, onBack, onOpenChapter, onOpenXhsBook, onShareBook, onSplitBook, oneClick, original, pendingChars, progressPercent, publishOpen, restoreSelectedVersion, result, rewriteSelection, rewriting, saveArticle, sectionRewrite, selectVersion, selectedIsHistorical, selectedVersion, selection, setArticle, setChaptersCollapsed, setCompareDiff, setCompareOpen, setComposeOptions, setDirty, setEditing, setPublishOpen, setSectionRewrite, setSelection, setShareMenuOpen, setSourceId, setSourceMode, shareMenuOpen, shareMenuRef, source, sourceChars, sourceMode, totalCards, visible } = vm
  return (
    <main className="compose-view">
      <div className="compose-head fade-up">
        <div>
          <Button type="button" className="text-button muted" onClick={onBack}>
            {t('← 回到阅读')}
          </Button>
          <h1>{book.title}</h1>
          <p>
            {t(bookGenreLabel(genre))} · {visible.length} {countUnit(visible.length, t('节'), t('节一'))} · {t('已生成')} {generatedChapters} {countUnit(generatedChapters, t('节'), t('节一'))} · {totalCards} {countUnit(totalCards, t('张卡片'), t('张卡片一'))}
            {sourceChars > 0 ? ` · ${t('读薄稿')} ${sourceChars.toLocaleString()} ${t('字')}` : ''}
          </p>
        </div>
        <div className="compose-head-actions">
          <Button className="ghost-button small" aria-pressed={sourceMode} disabled={!source}
            onClick={() => {
              setChaptersCollapsed(false)
              if (!sourceMode && result) setEditing(true)
              setSourceMode((value: boolean) => !value)
            }}>{sourceMode ? t('章节管理') : t('对照写作')}</Button>
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => setChaptersCollapsed((value: boolean) => !value)}
            aria-pressed={chaptersCollapsed}
          >
            {chaptersCollapsed ? t('展开章节') : t('收起章节')}
          </Button>
          <Button type="button" className="ghost-button small" onClick={onSplitBook}>
            {t('拆分本书')}
          </Button>
          {/*
            「分享与导出」收拢入口：原来头部（分享这本书 / 小红书图文）与成稿结果区
            （发布包 / 分享卡 / 小红书图文）各有一套同义按钮，同一个动作能在两处点到、
            名字还不一样。现在只剩这一个 primary 入口，菜单里按动作列出四项；
            没有成稿时「发布包」置灰（它导出的就是右栏那份 markdown）。
          */}
          <div className="reader-more" ref={shareMenuRef}>
            <Button
              type="button"
              className="primary-button small"
              aria-haspopup="menu"
              aria-expanded={shareMenuOpen}
              onClick={() => setShareMenuOpen((value: boolean) => !value)}
            >
              {t('分享与导出')}
            </Button>
            {shareMenuOpen ? (
              <div className="reader-more-menu" role="menu" aria-label={t('分享与导出')}>
                <Button
                  type="button"
                  role="menuitem"
                  title={t('把书名和关键卡片做成一张图')}
                  onClick={() => {
                    closeShareMenu()
                    onShareBook()
                  }}
                >
                  <span className="reader-more-icon">〰</span>
                  <span>{t('分享卡')}</span>
                </Button>
                <Button
                  type="button"
                  role="menuitem"
                  title={t('整本书的多张竖版图文')}
                  onClick={() => {
                    closeShareMenu()
                    onOpenXhsBook()
                  }}
                >
                  <span className="reader-more-icon">▤</span>
                  <span>{t('小红书图文')}</span>
                </Button>
                <Button
                  type="button"
                  role="menuitem"
                  disabled={!result}
                  title={result ? t('index.html、封面与上传说明') : t('先合并出成稿，才能导出发布包')}
                  onClick={() => {
                    closeShareMenu()
                    setPublishOpen(true)
                  }}
                >
                  <span className="reader-more-icon">⤓</span>
                  <span>{t('发布包')}</span>
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}

      <div className={`compose-grid${chaptersCollapsed ? ' is-chapters-collapsed' : ''}`}>
        <section className="compose-chapters fade-up" style={{ animationDelay: '50ms' }}>
          {sourceMode && source ? <div className="compose-sources">
            <Select value={source.id} ariaLabel={t('章节')} options={visible.map((item: { id: string; title: string }) => ({ value: item.id, label: item.title }))}
              searchable={visible.length > 8} onChange={setSourceId} />
            <div key={source.id} className="source-text" tabIndex={0}>{original}</div>
            <h3>{t('本章笔记')}</h3>
            <div className="source-notes">
              {!notes.some((note: { chapterId: string }) => note.chapterId === source.id) && <p>{t('本章暂无笔记')}</p>}
              {notes.filter((note: { chapterId: string }) => note.chapterId === source.id).map((note: { id: string; chapterId: string; content?: string | null; quote?: string | null; title: string }) => {
                const text = note.content || note.quote || note.title
                return <div key={note.id}>
                  <p>{text.replace(/^#{1,6}\s+/, '')}</p>
                  {result && <Button className="text-button" disabled={!editing || composing || !!sectionRewrite}
                    onClick={() => {
                      const pos = editor.current?.selectionEnd ?? article.length
                      const quote = '\n\n' + text + '\n\n'
                      setArticle(article.slice(0, pos) + quote + article.slice(pos))
                      setDirty(true)
                      requestAnimationFrame(() => {
                        editor.current?.focus()
                        editor.current?.setSelectionRange(pos + quote.length, pos + quote.length)
                      })
                    }}>{t('插入文稿')}</Button>}
                </div>
              })}
            </div>
          </div> : <>
          <div className="compose-section-head">
            <div>
              <h2>{t('整本生成')}</h2>
              <p>{t('逐章读薄，保留人工修改；已有读薄稿的章节默认跳过。')}</p>
            </div>
            <span className="compose-stat">{generatedChapters}/{visible.length}</span>
          </div>

          <div className="compose-generate-actions">
            <Button
              type="button"
              className="primary-button"
              onClick={() => void generateBook(true)}
              disabled={generation.running || loadingNotes || missing === 0}
            >
              {generation.running ? t('生成中…') : missing > 0 ? `${t('生成未完成章节')} · ${missing}` : t('全部章节已生成')}
            </Button>
            <Button
              type="button"
              className="ghost-button"
              onClick={() => void generateBook(false)}
              disabled={generation.running || visible.length === 0}
            >
              {t('整本重新生成')}
            </Button>
            <Button
              type="button"
              className="ghost-button"
              onClick={() => void formatBook()}
              disabled={formatting || generation.running || visible.length === 0}
            >
              {formatting ? t('整本排版中…') : t('整本 AI 排版')}
            </Button>
          </div>

          {generation.running || generation.status ? (
            <div className="compose-progress-card">
              <div className="compose-progress-head">
                <span>
                  {generation.running ? t('正在生成') : t('上次生成')}
                  {generation.total > 0 ? ` · ${generation.done}/${generation.total}` : ''}
                </span>
                {generation.running ? (
                  <Button type="button" className="text-button muted" onClick={() => void cancelGeneration()}>
                    {t('取消')}
                  </Button>
                ) : null}
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
              </div>
              <p className="compose-progress-line">
                {generation.title ? `${generation.title}${generation.message ? ` · ${generation.message}` : ''}` : generation.message}
              </p>
              {generationResult && !generationResult.cancelled ? (
                <p className="compose-progress-line">
                  {t('新生成')} {generationResult.generated} {t('节')}
                  {generationResult.existing > 0 ? `${t('，已有读薄稿')} ${generationResult.existing} ${t('节')}` : ''}
                  {generationResult.skipped > 0 ? `${t('，跳过')} ${generationResult.skipped} ${t('节')}` : ''}
                  {generationResult.failed.length > 0 ? `${t('，失败')} ${generationResult.failed.length} ${t('节')}` : ''}
                </p>
              ) : null}
              {generationResult?.failed.length ? (
                <details className="compose-failures">
                  <summary>{t('查看失败章节')}</summary>
                  <ul>
                    {generationResult.failed.map((item: { chapterId: string; title: string; message: string }) => (
                      <li key={item.chapterId}>
                        <strong>{item.title}</strong>
                        <span>{item.message}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}

          {formatting || formatProgress || formatResult ? (
            <div className="compose-progress-card">
              <div className="compose-progress-head">
                <span>
                  {t('整本 AI 排版')}
                  {formatProgress && formatProgress.total > 0 ? ` · ${formatProgress.done}/${formatProgress.total}` : ''}
                </span>
                {formatting ? (
                  <Button type="button" className="text-button muted" onClick={() => void cancelFormat()}>
                    {t('取消')}
                  </Button>
                ) : null}
              </div>
              {formatProgress && formatProgress.total > 0 ? (
                <div className="progress-track">
                  <div
                    className="progress-fill"
                    style={{ width: `${Math.round((formatProgress.done / formatProgress.total) * 100)}%` }}
                  />
                </div>
              ) : null}
              <p className="compose-progress-line">
                {formatProgress?.title
                  ? `${formatProgress.title}${formatProgress.message ? ` · ${formatProgress.message}` : ''}`
                  : formatProgress?.message || t('正在排版章节')}
              </p>
              {formatResult && !formatResult.cancelled ? (
                <p className="compose-progress-line">
                  {t('完成')} {formatResult.formatted} {t('节，跳过')} {formatResult.skipped} {t('节')}
                  {formatResult.failed.length > 0 ? `${t('，失败')} ${formatResult.failed.length} ${t('节')}` : ''}
                </p>
              ) : null}
              {formatResult?.failed.length ? (
                <details className="compose-failures">
                  <summary>{t('查看排版失败章节')}</summary>
                  <ul>
                    {formatResult.failed.map((item: { chapterId: string; title: string; message: string }) => (
                      <li key={item.chapterId}>
                        <strong>{item.title}</strong>
                        <span>{item.message}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}

          <div className="compose-chapter-list">
            {loadingNotes ? <p className="muted">{t('正在读取笔记…')}</p> : null}
            {visible.map((chapter: { id: string; title: string; isPart?: boolean; partTitle?: string | null; chars: number }, index: number) => {
              const condensed = condensedByChapter.get(chapter.id)
              const cards = cardsByChapter.get(chapter.id)?.length ?? 0
              return (
                <Button
                  key={chapter.id}
                  type="button"
                  className={`compose-chapter-row${condensed ? ' is-ready' : ''}`}
                  onClick={() => onOpenChapter(chapter.id)}
                  title={condensed ? t('打开这一章') : t('打开这一章并生成笔记')}
                >
                  <span className="compose-chapter-index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="compose-chapter-main">
                    <span className="compose-chapter-title">{chapter.isPart ? `${chapter.title}${t('（篇首页）')}` : chapter.title}</span>
                    <span className="compose-chapter-meta">
                      {chapter.partTitle && !chapter.isPart ? `${chapter.partTitle} · ` : ''}
                      {chapter.chars.toLocaleString()} {t('字')}
                      {cards > 0 ? ` · ${cards} ${countUnit(cards, t('张卡片'), t('张卡片一'))}` : ''}
                      {condensed ? ` · ${t('读薄稿')} ${condensed.content.length.toLocaleString()} ${t('字')}` : ''}
                    </span>
                  </span>
                  <span className={`compose-chapter-state${condensed ? ' ready' : ''}`}>
                    {condensed ? t('已读薄') : t('待生成')}
                  </span>
                </Button>
              )
            })}
          </div>
          </>}
        </section>

        <section className="compose-article fade-up" style={{ animationDelay: '100ms' }}>
          <div className="compose-section-head">
            <div>
              <h2>{t('整本成稿')}<GlossaryTip term="成书" /></h2>
              <p>{t('把所有读薄稿合成一篇完整文章，统一语气、补过渡、去掉 AI 味。')}</p>
            </div>
            {history.length > 1 ? (
              <Select
                className="compose-history"
                value={selectedVersion}
                onChange={(value) => void selectVersion(value)}
                ariaLabel={t('成稿历史')}
                options={history.map((artifact: LabArtifact) => ({ value: artifact.id, label: versionLabel(artifact) }))}
              />
            ) : null}
          </div>

          <div className="compose-options">
            <label>
              {t('书籍类型')}
              <Select
                value={genre}
                onChange={(value) => void changeGenre(value as BookGenre)}
                disabled={composing}
                ariaLabel={t('书籍类型')}
                options={BOOK_GENRE_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))}
              />
            </label>
            <label>
              {t('篇幅')}
              <Select
                value={composeOptions.length}
                onChange={(value) =>
                  setComposeOptions((current: BookComposeOptions) => ({ ...current, length: value as BookComposeOptions['length'] }))
                }
                disabled={composing}
                ariaLabel={t('篇幅')}
                options={[
                  { value: 'tight', label: t('精炼版') },
                  { value: 'full', label: t('完整版') },
                ]}
              />
            </label>
            <label>
              {t('语气')}
              <Select
                value={composeOptions.voice}
                onChange={(value) =>
                  setComposeOptions((current: BookComposeOptions) => ({ ...current, voice: value as BookComposeOptions['voice'] }))
                }
                disabled={composing}
                ariaLabel={t('语气')}
                options={[
                  { value: 'calm', label: t('克制准确') },
                  { value: 'personal', label: t('读者视角') },
                  { value: 'sharp', label: t('有判断') },
                ]}
              />
            </label>
            <Button
              type="button"
              className="primary-button"
              onClick={() => void oneClick()}
              disabled={composing || generation.running || loadingNotes || generatedChapters + missing === 0}
              title={t('先补全未生成的章节，再自动合并成一篇')}
            >
              {t('生成整本书稿')}
            </Button>
            <Button
              type="button"
              className="ghost-button"
              onClick={() => void compose()}
              disabled={composing || generatedChapters === 0 || generation.running}
            >
              {composing ? t('正在合并…') : result ? t('重新合并全文') : t('只合并已有稿')}
            </Button>
          </div>

          {missing > 0 ? (
            <p className="compose-warning">
              {t('还有')} {missing} {t('节没有读薄稿；现在合并只会使用已生成的')} {generatedChapters} {t('节。')}
            </p>
          ) : null}
          {missing > 0 && generatedChapters > 0 ? (
            <p className="compose-resume">
              {t('已完成')} {generatedChapters} {t('节，还有')} {missing} {t('节未完成。已生成的笔记已经保存在本地，点「生成未完成章节」会从缺口继续，不会重跑已完成章节。')}
            </p>
          ) : null}
          <p className="compose-estimate">
            {t('预计')} {missing} {t('次章节生成')}
            {pendingChars > 0 ? ` ${t('（约')} ${pendingChars.toLocaleString()} ${t('字原文）')}` : ''}
            {generateCostText ? ` · ${t('章节生成预估')} ${generateCostText}` : ''} · {t('合并约')} {mergeRequests} {t('次请求')}
            {composeCostText ? ` · ${t('合并预估')} ${composeCostText}` : ''}。 {t('实际 token 和费用取决于模型；长书会按章节串行执行，期间可以取消。')}
          </p>
          {sourceChars > 0 ? (
            <p className="compose-target-hint">
              {t('当前读薄稿')} {sourceChars.toLocaleString()} {t('字')} ·{' '}
              {composeOptions.length === 'tight'
                ? `${t('精炼版目标约')} ${composeOutputTarget(sourceChars, 'tight').toLocaleString()} ${t('字')}`
                : `${t('完整版目标约')} ${composeOutputTarget(sourceChars, 'full').toLocaleString()} ${t('字')}`}
            </p>
          ) : null}

          {composing ? (
            <div className="compose-progress-card">
              <div className="compose-progress-head">
                <span>{composeProgress?.message ?? t('正在合并整本书')}</span>
                <Button type="button" className="text-button muted" onClick={() => void cancelCompose()}>
                  {t('取消')}
                </Button>
              </div>
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{
                    width: `${
                      composeProgress && composeProgress.total > 0
                        ? Math.round((composeProgress.done / composeProgress.total) * 100)
                        : 12
                    }%`,
                  }}
                />
              </div>
            </div>
          ) : null}

          {result ? (
            <div className="compose-result">
              {/* 成书完成后在这里接下一步：下一步该发出去还是再磨一版。 */}
              <NextStepBar
                bookId={book.id}
                input={{
                  chapterCount: visible.length,
                  hasCondensed: generatedChapters > 0,
                  hasCards: totalCards > 0,
                  hasCompose: true,
                  hasPublication: false,
                }}
                allow={['publish', 'compose', 'open-reader']}
                onAction={(action) => {
                  // 全部走本页现有路径：发布台账是既有弹窗，重合并是既有 compose()，
                  // 「回原文」就是本页左上角那条既有的「回到阅读」。
                  if (action === 'publish') setPublishOpen(true)
                  else if (action === 'compose') void compose(true)
                  else if (action === 'open-reader') onBack()
                }}
              />
              <div className="compose-result-head">
                <div>
                  <strong>{result.title}</strong>
                  <span>
                    {result.sourceChapters} {t('章 ·')} {result.sourceChars.toLocaleString()} → {result.outputChars.toLocaleString()} {t('字')}
                    {result.durationMs > 0 ? ` · ${Math.round(result.durationMs / 1000)}s` : ''}
                    {result.usage?.totalTokens ? ` · ${result.usage.totalTokens.toLocaleString()} tokens` : ''}
                    {/* 成稿的 token 已在 `result.usage` 里：顺手按同一单价表折成金额，不再只给 token 数。 */}
                    {composeSpentText ? ` · ${composeSpentText}` : ''}
                  </span>
                </div>
                <div className="compose-result-actions">
                  <Button
                    type="button"
                    className="text-button"
                    onClick={() => setEditing((value: boolean) => !value)}
                  >
                    {editing ? t('预览') : t('编辑')}
                  </Button>
                  {dirty ? (
                    <Button
                      type="button"
                      className="text-button"
                      onClick={() => void saveArticle()}
                      disabled={busyAction === 'save'}
                    >
                      {busyAction === 'save' ? t('保存中…') : t('保存修改')}
                    </Button>
                  ) : null}
                  {selectedIsHistorical ? (
                    <Button
                      type="button"
                      className="text-button"
                      onClick={() => void restoreSelectedVersion()}
                      disabled={busyAction === 'save'}
                    >
                      {busyAction === 'save' ? t('恢复中…') : t('恢复为当前')}
                    </Button>
                  ) : null}
                  {editing && selection.text.trim().length >= 20 ? (
                    <Button type="button" className="text-button" onClick={() => void rewriteSelection()} disabled={rewriting}>
                      {rewriting ? t('正在重写…') : t('重写选中')}
                    </Button>
                  ) : null}
                  {compareModels.length > 0 ? (
                    <Button type="button" className="text-button" onClick={() => setCompareOpen(true)}>
                      {t('模型对比')}
                    </Button>
                  ) : null}
                </div>
              </div>

              {degradedNotice ? (
                <p className="compose-warning" role="status">
                  {degradedNotice}
                </p>
              ) : null}

              {editing ? (
                <>
                  <TextArea
                    ref={editor}
                    className="compose-editor"
                    value={article}
                    onChange={(event) => {
                      setArticle(event.target.value)
                      setDirty(true)
                    }}
                    onSelect={(event) => {
                      const target = event.currentTarget
                      const start = target.selectionStart ?? 0
                      const end = target.selectionEnd ?? 0
                      setSelection({ start, end, text: target.value.slice(start, end) })
                    }}
                    spellCheck={false}
                  />
                  <p className="field-hint">
                    {t('选中一段文字后可以只重写这一段；确认前会先显示差异。')}
                  </p>
                </>
              ) : (
                <div className="compose-preview">
                  <Markdown text={article} />
                </div>
              )}

              <div className="compose-export-actions">
                <Button type="button" className="ghost-button small" onClick={() => void copyArticle()} disabled={busyAction === 'copy'}>
                  {busyAction === 'copy' ? t('已复制') : t('复制全文')}
                </Button>
                <Button
                  type="button"
                  className="ghost-button small"
                  onClick={() => void exportMarkdown()}
                  disabled={busyAction === 'markdown'}
                >
                  {busyAction === 'markdown' ? t('导出中…') : t('导出 .md')}
                </Button>
                <Button type="button" className="ghost-button small" onClick={() => void exportHtml()} disabled={busyAction === 'html'}>
                  {busyAction === 'html' ? t('导出中…') : t('导出博客分享页')}
                </Button>
                <Button type="button" className="ghost-button small" onClick={() => void exportPdf()} disabled={busyAction === 'pdf'}>
                  {busyAction === 'pdf' ? t('排版中…') : t('导出排版 PDF')}
                </Button>
                {/* 分享类入口统一收进头部那个「分享与导出」菜单，这里只留文件导出动作。 */}
              </div>
            </div>
          ) : (
            <div className="compose-empty">
              <p className="compose-empty-title">{t('还没有整本成稿')}</p>
              <p>
                {t('先把章节读薄，再合并。合并会把所有读薄稿按主题重排，补上导语和过渡，做一次去 AI 味的润色，输出一篇可以直接发博客的长文。')}
              </p>
            </div>
          )}
        </section>
      </div>

      {sectionRewrite ? (
        <TextDiffDialog
          title={t('按段重写对比')}
          before={sectionRewrite.before}
          after={sectionRewrite.after}
          applyLabel={t('应用改写')}
          onApply={applySectionRewrite}
          onClose={() => setSectionRewrite(null)}
        />
      ) : null}

      {compareOpen ? (
        <CompareModelDialog
          suggestions={compareModels}
          busy={compareBusy}
          error={compareError}
          onCompare={(model) => void compareWithModel(model)}
          onClose={() => {
            if (!compareBusy) setCompareOpen(false)
          }}
        />
      ) : null}
      {compareDiff ? (
        <TextDiffDialog
          title={t('模型对比')}
          before={compareDiff.before}
          after={compareDiff.after}
          onClose={() => setCompareDiff(null)}
        />
      ) : null}

      <PublishDialog
        open={publishOpen}
        book={book}
        title={result?.title ?? book.title}
        markdown={article}
        onClose={() => setPublishOpen(false)}
      />
    </main>
  )
}
