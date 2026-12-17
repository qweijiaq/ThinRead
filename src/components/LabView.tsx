import { Button, TextArea } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useMemo, useState, type JSX } from 'react'
import type { BookSummary, ChapterMeta, LabToolId } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { LAB_TOOLS, labTool, type LabTool } from '../lib/lab-tools.js'
import { LabChat } from './LabChat.js'
import { EmptyState } from './EmptyState.js'
import { LabDuplicateCards } from './LabDuplicateCards.js'
import { LabMergeConcepts } from './LabMergeConcepts.js'
import { LabPdfPage } from './LabPdfPage.js'
import { LabQuiz } from './LabQuiz.js'
import { LabReport } from './LabReport.js'
import { IntentGuide } from './IntentGuide.js'
import { Select } from './Select.js'

/**
 * 每个 pane 顶部「来源」行的文案。
 *
 * 原来是五层嵌套三元（`chapter ? … : books === 'multi' ? … : books === 'single' ? …`），
 * 条件与结果交错在一起，改一个分支就要重读整段（#233）。拆成顺序 return 的分支：
 * 章节工具 → 多书 → 单书 → 时间线/批注 → 全库。
 */
function sourceLabelFor(input: {
  tool: LabTool
  chapters: ChapterMeta[]
  chapterId: string
  books: BookSummary[]
  bookId: string
  /** 多书工具已选中的书名（调用处已把空标题过滤掉）。 */
  selectedBooks: string[]
  question: string
}): string {
  const asked = input.question.trim()
  const tail = asked ? ` · ${asked.slice(0, 24)}` : ''
  if (input.tool.chapter) {
    const title = input.chapters.find((chapter) => chapter.id === input.chapterId)?.title ?? ''
    return `${title}${input.tool.id === 'margin-note' ? tail : ''}`
  }
  if (input.tool.books === 'multi') {
    return `${input.selectedBooks.length > 0 ? input.selectedBooks.join('、') : t('全库')}${tail}`
  }
  if (input.tool.books === 'single') return input.books.find((book) => book.id === input.bookId)?.title ?? ''
  if (input.tool.id === 'view-timeline' || input.tool.id === 'margin-note') return asked.slice(0, 32)
  return t('全库')
}

interface LabViewProps {
  books: BookSummary[]
  onBack(): void
  onSaveReport(title: string, markdown: string, bookId: string, chapterId: string): Promise<void>
  initialToolId?: LabToolId
  onListen?(title: string, text: string): void
  demo?: boolean
}

/** 渲染实验台视图组件。 */
export function LabView({ books, onBack, onSaveReport, initialToolId, onListen, demo = false }: LabViewProps): JSX.Element {
  useLocale()
  const [toolId, setToolId] = useState<LabToolId>(initialToolId ?? 'library-research')
  const [bookIds, setBookIds] = useState<string[]>([])
  const [bookId, setBookId] = useState(books.find((book) => book.chapterCount > 0)?.id ?? books[0]?.id ?? '')
  const [chapters, setChapters] = useState<ChapterMeta[]>([])
  const [chapterId, setChapterId] = useState('')
  const [questions, setQuestions] = useState<Record<string, string>>({})
  // 必须把初始工具算进 visited：pane 只有 id === toolId 时才可见，否则从「每周复盘」等入口进来会是空白。
  const [visited, setVisited] = useState<Set<LabToolId>>(
    () => new Set<LabToolId>([initialToolId ?? 'library-research']),
  )
  const [chapterError, setChapterError] = useState<string | null>(null)
  const [railCollapsed, setRailCollapsed] = useState(false)
  const tool = labTool(toolId) ?? LAB_TOOLS[0]!
  const question = questions[toolId] ?? ''
  /** 设置问题。 */
  function setQuestion(value: string): void {
    setQuestions((current) => ({ ...current, [toolId]: value }))
  }

  // 兜底：任何让 toolId 变化而没走点击路径的情况，也要把 pane 挂进 visited。
  useEffect(() => {
    setVisited((current) => (current.has(toolId) ? current : new Set(current).add(toolId)))
  }, [toolId])

  // 只做「失效校正」，不覆盖用户主动选择：`books` 首帧可能还是空的（数据在加载），
  // 或用户在 Lab 页里把当前书删了/导入了新书，`bookId` 会长期停在 '' 或一个不存在的 id 上，
  // 表现为单书工具的下拉框空着、章节永远拉不到，且界面没有任何提示。
  useEffect(() => {
    if (bookId && books.some((book) => book.id === bookId)) return
    const next = books.find((book) => book.chapterCount > 0)?.id ?? books[0]?.id ?? ''
    if (next !== bookId) setBookId(next)
  }, [books, bookId])

  useEffect(() => {
    if (!bookId) {
      setChapters([])
      setChapterId('')
      return
    }
    let cancelled = false
    // 立刻让旧书的章节状态失效：`openBook` 返回前的这段窗口里，各 pane 会拿着
    // 「新书 + 旧 chapterId」去装配 scope（`labReportScope` 直接返回 `chapter:${chapterId}`），
    // 报告来源与所选书不一致，`LabQuiz` 的 `key={chapterId}` 也不会重挂。
    setChapters([])
    setChapterId('')
    setChapterError(null)
    void bridge
      .openBook(bookId)
      .then((opened) => {
        if (cancelled) return
        const visible = opened.chapters.filter((chapter) => !chapter.hidden)
        setChapters(visible)
        setChapterId((current) => (visible.some((chapter) => chapter.id === current) ? current : visible[0]?.id ?? ''))
      })
      .catch((err: unknown) => {
        if (!cancelled) setChapterError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [bookId])

  const recommended = useMemo(() => LAB_TOOLS.filter((item) => item.recommended), [])
  const groups = useMemo(
    () => [...new Set(LAB_TOOLS.filter((item) => !item.recommended).map((item) => item.group))],
    [],
  )
  const selectedBook = books.find((book) => book.id === bookId) ?? null

  /** 切换书籍。 */
  function toggleBook(id: string): void {
    setBookIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]))
  }

  const needsChapter = tool.chapter
  const sourceHint =
    tool.books === 'multi'
      ? bookIds.length > 0
        ? `${t('已选')} ${bookIds.length} ${t('本书')}`
        : t('未选书时使用全库')
      : tool.books === 'single'
        ? selectedBook?.title ?? t('还没有书')
        : null

  /** 渲染工具按钮。 */
  function renderToolButton(item: LabTool): JSX.Element {
    return (
      <Button
        key={item.id}
        type="button"
        className={item.id === toolId ? 'is-active' : ''}
        onClick={() => selectTool(item.id)}
        title={t(item.description)}
      >
        {t(item.title)}
      </Button>
    )
  }

  /**
   * 选中工具（工具墙按钮与意图分流卡共用同一条路径）。
   *
   * 三件事必须同时做，漏一件就会出现「点了卡片但右侧还是旧工具」或「章节下拉空着」
   * 的问题：换工具、把 pane 挂进 visited（pane 只有 id === toolId 时才渲染）、
   * 给需要章节的工具预先选好当前书的第一个可见章节——用户点「听播客」是想立刻听，
   * 不该再被要求手动选一次章节。
   */
  function selectTool(id: LabToolId): void {
    setToolId(id)
    setVisited((current) => (current.has(id) ? current : new Set(current).add(id)))
    const definition = labTool(id)
    if (definition?.chapter && !chapterId && chapters.length > 0) setChapterId(chapters[0]!.id)
    // 作者圆桌是多书工具：没勾过书时用当前书兜底，否则点进去看到的是一排空选择。
    if (id === 'author-roundtable' && bookIds.length === 0 && books.length > 0) {
      setBookIds([bookId || books[0]!.id])
    }
  }

  return (
    <main className="lab-view">
      <header className="lab-header fade-up">
        <div>
          <h1>{t('AI 工作台')}</h1>
          <p>{t('研究、深读、练习和整理，四类任务共用同一份书与笔记。')}</p>
        </div>
        <div className="lab-header-actions">
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => setRailCollapsed((value) => !value)}
            aria-pressed={railCollapsed}
          >
            {railCollapsed ? t('展开工具') : t('收起工具')}
          </Button>
          <Button type="button" className="ghost-button" onClick={onBack}>
            {t('返回')}
          </Button>
        </div>
      </header>

      <div className={`lab-layout${railCollapsed ? ' is-rail-collapsed' : ''}`}>
        <nav className="lab-rail fade-up" style={{ animationDelay: '45ms' }}>
          {/* 意图分流卡放「常用」之上：先问「你想做什么」，再给 19 个工具名词。 */}
          <IntentGuide onSelect={selectTool} activeTool={toolId} />
          {recommended.length > 0 ? (
            <div className="lab-rail-group lab-rail-recommended">
              <span>{t('常用')}</span>
              {recommended.map(renderToolButton)}
            </div>
          ) : null}
          {groups.map((group) => (
            <div key={group} className="lab-rail-group">
              <span>{t(group)}</span>
              {LAB_TOOLS.filter((item) => !item.recommended && item.group === group).map(renderToolButton)}
            </div>
          ))}
        </nav>

        <section className="lab-main fade-up" style={{ animationDelay: '90ms' }}>
          <div className="lab-tool-head">
            <div>
              <h2>{t(tool.title)}</h2>
              <p>{t(tool.description)}</p>
            </div>
            <span className="lab-tool-group">{t(tool.group)}</span>
          </div>

          {tool.kind === 'chat' || tool.kind === 'report' || tool.kind === 'quiz' ? (
            <div className="lab-sources">
              {tool.books === 'multi' ? (
                <div className="lab-source-block">
                  <span className="lab-source-label">{t('选择书')} <em>{sourceHint}</em></span>
                  <div className="lab-book-chips">
                    {books.map((book) => (
                      <Button
                        key={book.id}
                        type="button"
                        className={bookIds.includes(book.id) ? 'is-active' : ''}
                        onClick={() => toggleBook(book.id)}
                      >
                        {book.title}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}

              {tool.books === 'single' ? (
                <label className="lab-source-block lab-inline-source">
                  <span className="lab-source-label">{t('书')}</span>
                  <Select
                    value={bookId}
                    onChange={setBookId}
                    ariaLabel={t('选择书')}
                    options={books.map((book) => ({ value: book.id, label: book.title }))}
                  />
                </label>
              ) : null}

              {needsChapter ? (
                <label className="lab-source-block lab-inline-source">
                  <span className="lab-source-label">{t('章节')}</span>
                  <Select
                    value={chapterId}
                    onChange={setChapterId}
                    ariaLabel={t('选择章节')}
                    options={chapters.map((chapter) => ({ value: chapter.id, label: chapter.title }))}
                  />
                </label>
              ) : null}

              {tool.kind === 'report' && tool.question ? (
                <label className="lab-source-block">
                  <span className="lab-source-label">{t(tool.questionLabel ?? t('输入'))}</span>
                  <TextArea
                    value={question}
                    onChange={(event) => setQuestion(event.target.value)}
                    placeholder={t(tool.questionPlaceholder ?? '')}
                    rows={tool.id === 'margin-note' ? 3 : 2}
                  />
                </label>
              ) : null}
              {chapterError ? <span className="lab-source-error">{chapterError}</span> : null}
            </div>
          ) : null}

          <div className="lab-panes">
            {[...visited].map((id) => {
              const item = labTool(id) ?? tool
              const paneQuestion = questions[id] ?? ''
              const selectedBooks = bookIds
                .map((chosen) => books.find((book) => book.id === chosen)?.title)
                .filter((title): title is string => Boolean(title))
              const sourceLabel = sourceLabelFor({
                tool: item,
                chapters,
                chapterId,
                books,
                bookId,
                selectedBooks,
                question: paneQuestion,
              })
              /**
               * 报告归属的兜底书：多书工具（跨书综述、阅读路径）用户选的是 `bookIds`，
               * 而 `bookId` 是单书下拉的状态（进页面时默认第一本有章节的书）——拿它兜底会把
               * 跨书报告写进一本与本次生成无关的书里。单书工具没有 `bookIds`，仍用 `bookId`。
               * 都不成立时传空串，由 `saveLabReport` 内部统一兜底（`book?.id || books[0]?.id`）。
               */
              const fallbackBookId = (item.books === 'multi' ? bookIds[0] : bookId) ?? ''
              return (
                <div key={id} className={`lab-tool-pane${id === toolId ? ' is-active' : ''}`}>
                  {item.kind === 'chat' ? (
                    <LabChat
                      tool={item.id}
                      bookIds={bookIds}
                      chapterId={chapterId}
                    />
                  ) : item.kind === 'report' ? (
                    <LabReport
                      tool={item.id}
                      bookIds={bookIds}
                      bookId={bookId}
                      chapterId={chapterId}
                      question={paneQuestion}
                      sourceLabel={sourceLabel}
                      onSave={(title, markdown, targetBookId, targetChapterId) =>
                        onSaveReport(title, markdown, targetBookId || fallbackBookId, targetChapterId)
                      }
                      onListen={onListen}
                      demo={demo}
                    />
                  ) : item.kind === 'pdf' ? (
                    <LabPdfPage books={books} />
                  ) : item.kind === 'quiz' ? (
                    chapterId ? (
                      <LabQuiz
                        key={chapterId}
                        chapterId={chapterId}
                        bookTitle={selectedBook?.title ?? ''}
                        chapterTitle={chapters.find((chapter) => chapter.id === chapterId)?.title ?? ''}
                      />
                    ) : (
                      <EmptyState className="lab-empty" hint={t('先选择一章，才能出题。')} />
                    )
                  ) : item.kind === 'merge' ? (
                    <LabMergeConcepts />
                  ) : item.kind === 'dedupe' ? (
                    <LabDuplicateCards />
                  ) : (
                    <p className="lab-empty">{t('这个工具已经停用。')}</p>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </main>
  )
}
