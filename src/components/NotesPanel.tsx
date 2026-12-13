import { Button } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { ChapterContent, GeneratePartial, GenerationMode, Note, NoteColor, NoteDraft, NotePatch, NoteReport, ReaderMark, RelatedNote } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { requestOpenSettings } from '../lib/app-events.js'
import { messageOf } from '../lib/errors.js'
import { buildChapterMarkdown, markdownFilename, todayStamp } from '../lib/export.js'
import { backlinksFor, buildNoteIndex } from '../lib/note-index.js'
import { relatedNotes, snippet } from '../lib/links.js'
import { contentToMarkdown } from '../lib/content-view.js'
import { CompareModelDialog } from './CompareModelDialog.js'
import { EmptyState } from './EmptyState.js'
import { confirmDialog } from './ConfirmDialog.js'
import { GlossaryTip } from './GlossaryTip.js'
import { SparkleIcon } from './Icon.js'
import { NextStepBar } from './NextStepBar.js'
import { NoteCard } from './NoteCard.js'
import { SkeletonBlock } from './Skeleton.js'
import { TextDiffDialog } from './TextDiffDialog.js'

interface NotesPanelProps {
  chapter: ChapterContent | null
  bookTitle: string
  author: string
  notes: Note[]
  allNotes: Note[]
  chapterTitles: Record<string, string>
  generating: boolean
  loading?: boolean
  partial: GeneratePartial | null
  error: string | null
  report: NoteReport | null
  generationMode: GenerationMode
  modelLabel?: string
  demo?: boolean
  coreMode?: boolean
  marks: ReaderMark[]
  crossBookNotes: RelatedNote[]
  focusNoteId: string | null
  focusKey: number
  expandingNoteId: string | null
  onGenerate(fresh?: boolean): void
  onCancel(): void
  onCreate(draft: NoteDraft): Promise<Note>
  onUpdate(id: string, patch: NotePatch): Promise<void>
  onDelete(id: string): Promise<void>
  onExpand(id: string): void
  onJumpQuote(quote: string): void
  onOpenNote(note: Note): void
  onOpenRelated(note: RelatedNote): void
  onListen(text: string): void
  onShare(note: Note): void
  onDeleteMark(id: string): void
  onRevealMark(quote: string): void
  compareModels?: string[]
}

/** 「已复制 / 已导出」成功态在按钮上停留的时长。 */
const EXPORT_FLASH_MS = 1800

/**
 * 只存中文原文：模块级 `t()` 会在 import 时刻把译文固化（切语言不重算），
 * 渲染处再 `t()` 一次就变成拿英文串当中文 key 查表。翻译统一发生在使用点。
 */
const STAGE_LABEL: Record<string, string> = {
  condense: '读薄',
  'audit-fidelity': '保真回查',
  'audit-details': '细节回查',
  'extract-cards': '卡片提炼',
  'refilter-cards': '卡片筛选',
  'expand-cards': '卡片延伸',
}

function degradedSummary(report: NoteReport): string {
  return (report.degraded ?? [])
    .map((step) => {
      // `STAGE_LABEL` 存中文原文，这里只翻一次。
      const label = t(STAGE_LABEL[step.stage] ?? step.stage)
      const detail = step.total && step.total > 1 ? `${label} ${step.failed}/${step.total}` : label
      // `DegradedStep.message` 是失败原因：不带出来的话，用户只看到「保真回查」这种阶段名，
      // 无法判断是不是可重试（超时 vs. 内容超长 vs. 鉴权）。有就拼在阶段名后面。
      const reason = step.message?.trim()
      return reason ? `${detail}（${reason}）` : detail
    })
    .join(' · ')
}

function StreamingCard({ partial, onCancel }: { partial: GeneratePartial | null; onCancel(): void }): JSX.Element {
  useLocale()
  const progress = partial?.progress
  const phaseLabel =
    progress?.phase === 'condense'
      ? t('正在把这一章读薄')
      : progress?.phase === 'cards'
        ? t('正在提炼核心卡片')
        : progress?.phase === 'expand'
          ? t('正在生成发散')
          : t('AI 正在读这一章')
  const progressDetail = progress
    ? progress.phase === 'condense'
      ? `${progress.done}/${progress.total} ${t('节 · 保留全部观点做压缩')}`
      : progress.phase === 'cards'
        ? `${t('已提炼')} ${progress.cards} ${t('张核心卡片')}`
        : `${progress.done}/${progress.total} ${t('张卡片 · 共')} ${progress.cards} ${t('张')}`
    : null
  return (
    <div className="streaming-card">
      <div className="streaming-head">
        <span className="spinner" />
        <span>{phaseLabel}…</span>
        <Button type="button" className="text-button muted" onClick={onCancel}>
          {t('取消')}
        </Button>
      </div>
      {progress ? (
        <div className="streaming-progress">
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
            />
          </div>
          <p>{progressDetail}</p>
        </div>
      ) : (
        <p className="streaming-hint">{t('正在拆解本章的论证结构…')}</p>
      )}
      {partial?.summary ? <p className="streaming-summary">{partial.summary}</p> : null}
      {partial?.claims && partial.claims.length > 0 ? (
        <ul className="streaming-claims">
          {/* key 由内容派生（不是纯下标）：claims 是 IPC 增量推送、后续 patch 会覆盖文本，
              纯下标的 key 会让 React 按位置复用节点，出现「上一句还在显示」的串内容。 */}
          {partial.claims.map((claim, index) => (
            <li key={`${index}-${claim.claim ?? ''}-${claim.quote ?? ''}`}>
              {claim.claim ? <strong>{claim.claim}</strong> : <span className="streaming-hint">…</span>}
              {claim.quote ? <em>“{claim.quote}”</em> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {partial?.questions && partial.questions.length > 0 ? (
        <ul className="streaming-questions">
          {partial.questions.map((question, index) => (
            <li key={`${index}-${question}`}>{question}</li>
          ))}
        </ul>
      ) : null}
      {partial?.concepts && partial.concepts.length > 0 ? (
        <div className="tag-row">
          {partial.concepts.map((concept, index) => (
            <span key={`${concept}-${index}`} className="tag">
              {concept}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function NotesPanelImpl({
  chapter,
  bookTitle,
  author,
  notes,
  allNotes,
  chapterTitles,
  generating,
  loading = false,
  partial,
  error,
  report,
  generationMode,
  modelLabel = '',
  demo = false,
  coreMode = false,
  marks,
  crossBookNotes,
  focusNoteId,
  focusKey,
  expandingNoteId,
  onGenerate,
  onCancel,
  onCreate,
  onUpdate,
  onDelete,
  onExpand,
  onJumpQuote,
  onOpenNote,
  onOpenRelated,
  onListen,
  onShare,
  onDeleteMark,
  onRevealMark,
  compareModels = [],
}: NotesPanelProps): JSX.Element {
  // 本组件是 memo 导出的：没有 useLocale() 订阅 locale 时，设置里切 zh/en 只会让订阅了
  // useSyncExternalStore 的组件重渲染，这里的 `t(...)` 文案会一直停在旧语言（#108）。
  useLocale()
  // 单次扫描建索引；卡片渲染只做 Map 查找，不再对每条笔记做一次 allNotes.filter/includes。
  const noteIndex = useMemo(() => buildNoteIndex(allNotes), [allNotes])
  const openWikiLink = useCallback(
    (title: string) => {
      const target = allNotes.find((candidate) => candidate.title === title)
      if (target) onOpenNote(target)
    },
    [allNotes, onOpenNote],
  )
  const { condensedNote, summaryNotes, pointNotes, questionNotes, mineNotes } = useMemo(() => {
    return {
      condensedNote: notes.find((note) => note.kind === 'condensed') ?? null,
      summaryNotes: notes.filter((note) => note.kind === 'summary'),
      pointNotes: notes.filter((note) => note.kind === 'point' || note.kind === 'claim'),
      questionNotes: notes.filter((note) => note.kind === 'question'),
      mineNotes: notes.filter((note) => note.kind === 'highlight' || note.kind === 'thought'),
    }
  }, [notes])
  const [verifyOnly, setVerifyOnly] = useState(false)
  const [sentenceCheck, setSentenceCheck] = useState(false)
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [panelTab, setPanelTab] = useState<'draft' | 'cards' | 'audit'>('draft')
  const [colorFilter, setColorFilter] = useState<NoteColor | 'all'>('all')
  const [colorBusy, setColorBusy] = useState(false)
  const [colorProgress, setColorProgress] = useState({ done: 0, total: 0 })
  const [colorStatus, setColorStatus] = useState<string | null>(null)
  /** 批量配色的 run 令牌：切章/卸载时自增，让在途循环失效（#109）。 */
  const colorRunRef = useRef(0)
  const byColor = (list: Note[]): Note[] =>
    colorFilter === 'all' ? list : list.filter((note) => note.color === colorFilter)
  const colorLabel = (color: NoteColor): string =>
    color === 'red' ? t('红') : color === 'yellow' ? t('黄') : color === 'green' ? t('绿') : t('蓝')
  const colorForKind: Record<Note['kind'], NoteColor> = {
    summary: 'red',
    point: 'blue',
    claim: 'blue',
    question: 'yellow',
    highlight: 'green',
    thought: 'green',
    condensed: 'red',
  }
  async function colorByKind(): Promise<void> {
    if (colorBusy) return
    const pending = notes.filter((note) => !note.color)
    if (pending.length === 0) {
      setColorStatus(t('所有卡片都已有颜色。'))
      return
    }
    // 每次点击开一个 run：切章/卸载会让旧 run 失效，跨越多次 await 的循环不会继续写上一章的
    // 笔记，也不会把「配色中 x/y」的进度显示到新章节上（#109）。
    const runId = colorRunRef.current + 1
    colorRunRef.current = runId
    const stale = (): boolean => colorRunRef.current !== runId
    setColorBusy(true)
    setColorStatus(null)
    setColorProgress({ done: 0, total: pending.length })
    let done = 0
    let failed = 0
    try {
      for (let start = 0; start < pending.length; start += 6) {
        if (stale()) return
        const chunk = pending.slice(start, start + 6)
        // 逐条结算：某一条失败不该中断整批，否则用户既不知道实际改了多少、也无法只重试剩下的。
        const results = await Promise.allSettled(
          chunk.map((note) => onUpdate(note.id, { color: colorForKind[note.kind] })),
        )
        if (stale()) return
        for (const result of results) {
          if (result.status === 'fulfilled') done += 1
          else failed += 1
        }
        setColorProgress({ done, total: pending.length })
      }
      setColorStatus(
        failed === 0
          ? `${t('已为')} ${done} ${t('张卡片配色。')}`
          : `${t('已为')} ${done} ${t('张卡片配色，')} ${failed} ${t('张失败，可以再试一次。')}`,
      )
    } finally {
      // 旧 run 已经失效时不要回写状态：那个位置可能已经是新章节（或组件已卸载）。
      if (!stale()) setColorBusy(false)
    }
  }
  const { evidenceNotes, evidenceWithQuote, evidenceVerified, evidenceUnverified, evidenceMissing } = useMemo(() => {
    const notesWithQuote = pointNotes.filter((note) => note.author === 'ai')
    const withQuote = notesWithQuote.filter((note) => note.quote?.trim())
    return {
      evidenceNotes: notesWithQuote,
      evidenceWithQuote: withQuote,
      evidenceVerified: withQuote.filter((note) => note.quoteVerified),
      evidenceUnverified: withQuote.filter((note) => !note.quoteVerified),
      evidenceMissing: notesWithQuote.filter((note) => !note.quote?.trim()),
    }
  }, [pointNotes])
  const pointNotesForDisplay = useMemo(
    () =>
      verifyOnly
        ? pointNotes.filter((note) => note.author === 'ai' && note.quote?.trim() && !note.quoteVerified)
        : pointNotes,
    [pointNotes, verifyOnly],
  )
  const related = useMemo(
    () => relatedNotes(chapter?.id ?? null, notes, allNotes),
    [chapter?.id, notes, allNotes],
  )
  const [includeCards, setIncludeCards] = useState(false)
  const [exportState, setExportState] = useState<'idle' | 'copied' | 'saved'>('idle')
  const [exportError, setExportError] = useState<string | null>(null)
  // 「更多操作」下拉（附卡片 / 逐句核对 / 对比原文 / 分享 / 朗读）：低频动作收进去，
  // 读薄稿标题行只留高频的三项（#5）。
  const [toolsOpen, setToolsOpen] = useState(false)
  const toolsRef = useRef<HTMLDivElement | null>(null)
  // 「已复制 / 已导出」的复位计时器：句柄只留一个，切章与卸载都要清（#111）。
  const exportTimerRef = useRef<number | null>(null)
  const [addError, setAddError] = useState<string | null>(null)
  const [compareOpen, setCompareOpen] = useState(false)
  const [compareBusy, setCompareBusy] = useState(false)
  const [compareError, setCompareError] = useState<string | null>(null)
  const [compareDiff, setCompareDiff] = useState<{ before: string; after: string } | null>(null)

  // 切章要把**所有**视图态复位。只清 4 项时，A 章开着的「只看待核对」或某个颜色筛选会让
  // B 章的核心观点/摘要/问题/我的笔记整块变空，而 colorStatus 已被清空、界面上没有任何
  // 「筛选生效中」的提示（颜色按钮的 active 态只在 cards tab 可见），用户很容易判定
  // 「这一章的笔记被清空了」；残留的 compareDiff 还会把旧的模型对比弹窗挂到新章节上（#110）。
  useEffect(() => {
    // 在途的批量配色作废（循环每轮开头检查），不会继续写上一章的笔记。
    colorRunRef.current += 1
    // 上一章的成功态提示连带它的计时器一起作废，否则 1.8s 后会把新章的提示提前清掉。
    if (exportTimerRef.current !== null) {
      window.clearTimeout(exportTimerRef.current)
      exportTimerRef.current = null
    }
    setExportState('idle')
    setExportError(null)
    setSentenceCheck(false)
    setColorStatus(null)
    setColorBusy(false)
    setColorProgress({ done: 0, total: 0 })
    setVerifyOnly(false)
    setColorFilter('all')
    setIncludeCards(false)
    setPanelTab('draft')
    setCompareOpen(false)
    setCompareDiff(null)
    setCompareError(null)
    setToolsOpen(false)
    return () => {
      // 卸载同样让在途 run 失效。
      colorRunRef.current += 1
      // 卸载后不再对已卸载组件写 state（#111）。
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current)
        exportTimerRef.current = null
      }
    }
  }, [chapter?.id])

  // 「更多操作」菜单：点外面或按 Esc 收起（与顶栏「更多」同一套做法）。
  useEffect(() => {
    if (!toolsOpen) return
    function onPointerDown(event: PointerEvent): void {
      if (!toolsRef.current?.contains(event.target as Node)) setToolsOpen(false)
    }
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') setToolsOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [toolsOpen])

  function markdown(): string {
    if (!condensedNote) return ''
    return buildChapterMarkdown({
      bookTitle,
      author,
      chapterTitle: chapter?.title ?? '',
      date: todayStamp(),
      condensed: condensedNote,
      cards: pointNotes,
      includeCards,
    })
  }

  /**
   * 唯一的成功态闪烁入口：先清旧计时器再排新的，1.8s 内连点「复制全文 / 导出 .md」
   * 不会出现「后一次的成功态被前一次的计时器提前打回 idle」的闪烁（#111）。
   */
  function flashExportState(state: 'copied' | 'saved'): void {
    if (exportTimerRef.current !== null) window.clearTimeout(exportTimerRef.current)
    setExportState(state)
    exportTimerRef.current = window.setTimeout(() => {
      exportTimerRef.current = null
      setExportState('idle')
    }, EXPORT_FLASH_MS)
  }

  async function copyDraft(): Promise<void> {
    if (!condensedNote) return
    setExportError(null)
    try {
      await bridge.copyText(markdown())
      flashExportState('copied')
    } catch (err) {
      setExportError(messageOf(err))
    }
  }

  async function exportDraft(): Promise<void> {
    if (!condensedNote) return
    setExportError(null)
    try {
      const result = await bridge.saveMarkdown(
        markdownFilename(bookTitle, chapter?.title ?? ''),
        markdown(),
      )
      if (result.saved) flashExportState('saved')
    } catch (err) {
      setExportError(messageOf(err))
    }
  }

  function renderCard(note: Note, hideTitle = false): JSX.Element {
    return (
      <NoteCard
        key={note.id}
        note={note}
        hideTitle={hideTitle}
        backlinks={backlinksFor(noteIndex, note)}
        allNotes={allNotes}
        focusKey={focusNoteId === note.id ? focusKey : 0}
        expanding={expandingNoteId === note.id}
        onUpdate={onUpdate}
        onDelete={onDelete}
        onShare={onShare}
        onExpand={onExpand}
        onJumpQuote={onJumpQuote}
        onOpenNote={onOpenNote}
        onWikiLink={openWikiLink}
        sentenceCheck={sentenceCheck}
        evidenceNotes={pointNotes}
        demo={demo}
      />
    )
  }

  function renderGroup(label: string, group: Note[]): JSX.Element | null {
    if (group.length === 0) return null
    return (
      <section className="note-group">
        <div className="note-group-head">
          <span>{label}</span>
          <span className="muted">{group.length}</span>
        </div>
        {group.map((note) => renderCard(note))}
      </section>
    )
  }

  async function compareWithModel(model: string): Promise<void> {
    if (!chapter) return
    setCompareBusy(true)
    setCompareError(null)
    try {
      const result = await bridge.compareChapterNotes({ chapterId: chapter.id, model })
      setCompareOpen(false)
      setCompareDiff({
        before: contentToMarkdown(result.base),
        after: contentToMarkdown(result.compare),
      })
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : String(err))
    } finally {
      setCompareBusy(false)
    }
  }

  async function addNote(): Promise<void> {
    if (!chapter) return
    setAddError(null)
    try {
      await onCreate({
        bookId: chapter.bookId,
        chapterId: chapter.id,
        kind: 'thought',
        content: '',
      })
    } catch (err) {
      // 写库失败必须让用户看到，否则点了「自己写一条」毫无反应像是已经创建了。
      setAddError(`${t('新建笔记失败')}：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * 有稿时的「重新读薄」。
   *
   * 生成入口原来只在无稿时渲染，有稿后想换一版只能等缓存命中碰运气。这里先显式确认
   * 「会重新调用模型并产生费用」，再走 `onGenerate(true)`（既有的 force 路径）。
   * 生成前预检（GenerationPreflight）由 App 负责，不在这里重复计费提示。
   */
  async function rerunCondense(): Promise<void> {
    if (generating) return
    const ok = await confirmDialog({
      title: t('重新读薄这一章？'),
      message: t('会再次调用模型重新读这一章并生成卡片，可能产生费用；当前读薄稿会被新结果覆盖。'),
      confirmLabel: t('重新读薄'),
    })
    if (ok) onGenerate(true)
  }

  return (
    <div className="notes-panel" data-active-tab={panelTab}>
      <div className="notes-head">
        <div>
          <h2>
            {t('本章笔记')}
            {/* 已有笔记时两段机制说明都收起来，只留这个术语解释入口（#5）。 */}
            {notes.length > 0 ? <GlossaryTip term="读薄" /> : null}
          </h2>
          <p>{chapter ? chapter.title : t('选择一章开始')}</p>
        </div>
        {generating ? (
          <Button type="button" className="ghost-button small" onClick={onCancel}>
            {t('取消生成')}
          </Button>
        ) : null}
      </div>

      {/* 机制说明只在空态给：读完一章后每次打开都再读一遍「AI 会把这一章重写成…」，
          换来的是读薄稿被挤出首屏（#5）。 */}
      {notes.length === 0 ? (
        <>
          <p className="condense-hint">
            {t('AI 会把这一章重写成可直接发博客的读薄稿：保留断言，删掉铺垫，写成连贯行文；压缩幅度由内容密度决定。')}
            {/* 术语解释挂在「读薄」旁边：新手最先卡住的就是这个词，位置固定且常驻。 */}
            <GlossaryTip term="读薄" />
          </p>
          {modelLabel ? (
            <p className="condense-hint">
              {t('将使用')} <strong>{modelLabel}</strong> · {generationMode === 'fast' ? t('快速') : generationMode === 'deep' ? t('精读') : t('标准')}
              {coreMode ? ` · ${t('推荐路径')}：${t('读')} → ${t('读薄')} → ${t('卡片')} → ${t('成书')}` : ''}
            </p>
          ) : null}
        </>
      ) : null}
      {demo ? (
        <div className="demo-note-banner" role="status">
          <strong>{t('演示模式')}</strong>
          <span>{t('这里用示例结果展示效果；配置真实模型后会按你的书重新生成。')}</span>
          {/* 想从演示转成真实模型时，入口必须就在他正看着的地方（书架横幅已有同样按钮）。 */}
          <Button type="button" className="ghost-button small" onClick={() => requestOpenSettings({ focus: 'models' })}>
            {t('配置真实模型')}
          </Button>
        </div>
      ) : null}

      {/*
        「下一步」横条：**读薄完成后**才出现——无稿时下面已经有空态引导（读薄这一章），
        再叠一条一模一样的建议只会让侧栏更挤。阶段判定的输入只填这一章能自己回答的项：
        成书与发表台账属于成书页/书架，这里按「已完成」传，否则会摆出本面板兑现不了的按钮。
      */}
      {condensedNote ? (
        <NextStepBar
          bookId={chapter?.bookId ?? ''}
          input={{
            chapterCount: 1,
            hasCondensed: true,
            hasCards: pointNotes.length > 0,
            hasCompose: true,
            hasPublication: true,
          }}
          allow={['condense', 'open-cards']}
          onAction={(action) => {
            // 只接本面板已有的动作：重新读薄走既有 force 路径，看卡片切既有 tab。
            if (action === 'condense') void rerunCondense()
            else if (action === 'open-cards') setPanelTab('cards')
          }}
        />
      ) : null}

      {notes.length > 0 ? (
        <nav className="notes-jump" aria-label={t('跳到')}>
          <Button
            type="button"
            className={panelTab === 'draft' ? 'is-active' : ''}
            aria-pressed={panelTab === 'draft'}
            onClick={() => setPanelTab('draft')}
          >
            {t('草稿')}
          </Button>
          <Button
            type="button"
            className={panelTab === 'cards' ? 'is-active' : ''}
            aria-pressed={panelTab === 'cards'}
            onClick={() => setPanelTab('cards')}
          >
            {t('卡片')}
          </Button>
          <Button
            type="button"
            className={panelTab === 'audit' ? 'is-active' : ''}
            aria-pressed={panelTab === 'audit'}
            onClick={() => setPanelTab('audit')}
          >
            {t('核对')}
          </Button>
        </nav>
      ) : null}

      {chapter && compareModels.length > 0 ? (
        <div className="notes-compare-line">
          <Button type="button" className="text-button" onClick={() => setCompareOpen(true)}>
            {t('模型对比')}
          </Button>
          <span>{t('用另一个模型重跑本章，先不覆盖当前笔记。')}</span>
        </div>
      ) : null}

      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {addError ? <div className="inline-error" role="alert">{addError}</div> : null}

      {generating ? <StreamingCard partial={partial} onCancel={onCancel} /> : null}

      {loading && !generating && notes.length === 0 ? (
        <div className="notes-loading" role="status" aria-busy="true">
          <span className="sr-only">{t('正在加载…')}</span>
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="sk-note-card" aria-hidden="true">
              <SkeletonBlock className="sk-w-30" />
              <SkeletonBlock className="sk-w-80 sk-note-title" />
              <SkeletonBlock className="sk-w-100" />
              <SkeletonBlock className="sk-w-85" />
              <SkeletonBlock className="sk-w-55" />
            </div>
          ))}
        </div>
      ) : null}

      {report && report.originalChars > 0 && report.degraded && report.degraded.length > 0 ? (
        <div className="degraded-banner" role="alert">
          <strong>{t('这次生成不完整')}</strong>
          <span>
            {degradedSummary(report)} {t('失败。已完成的小节会保留，再次生成只重试失败步骤，不会整章从头跑。')}
          </span>
          <Button type="button" className="ghost-button small" onClick={() => onGenerate()} disabled={generating}>
            {t('重试失败步骤')}
          </Button>
        </div>
      ) : null}

      {report && report.originalChars > 0 ? (
        <details className="condense-card condense-details">
          <summary className="condense-head">
            <span>{t('读薄')}</span>
            <span>
              {report.originalChars.toLocaleString()} → {report.condensedChars.toLocaleString()} {t('字')} ·{' '}
              {report.ratio > 0 ? `1/${report.ratio.toFixed(1)}` : '—'}
            </span>
            <span className="condense-details-toggle">{t('详情')}</span>
          </summary>
          <div
            className="condense-ratio-bar"
            data-tip={`${t('读薄稿约为原文的')} ${Math.round((report.condensedChars / Math.max(1, report.originalChars)) * 100)}%`}
          >
            <span
              style={{
                width: `${Math.max(3, Math.min(100, (report.condensedChars / Math.max(1, report.originalChars)) * 100))}%`,
              }}
            />
          </div>
          <div className="condense-meta">
            {report.sections} {t('节')} · {report.cards} {t('张核心卡片')} · {report.divergences} {t('条延伸')}
            {report.images ? ` · ${t('图片')} ${report.images} ${t('张')}${report.visionUsed ? t('（视觉）') : t('（仅图注）')}` : ''}
            {report.fidelityMissing > 0 ? ` · ${t('审计补遗')} ${report.fidelityMissing} ${t('条')}` : ''}
            {report.omitted > 0 ? ` · ${t('未采纳')} ${report.omitted} ${t('处')}` : ''}
            {report.durationMs > 0
              ? ` · ${t('用时')} ${report.durationMs < 10000 ? (report.durationMs / 1000).toFixed(1) : Math.round(report.durationMs / 1000)}s`
              : ''}
            {report.mode === 'fast' ? ` · ${t('快速')}` : report.mode === 'deep' ? ` · ${t('精读')}` : report.mode === 'standard' ? ` · ${t('标准')}` : ''}
            {report.cached
              ? ` · ${t('缓存命中')}${report.cachedTokens ? ` · ${t('省')} ${report.cachedTokens.toLocaleString()} tokens` : ''}`
              : report.usage?.totalTokens
                ? ` · ${report.usage.totalTokens.toLocaleString()} tokens`
                : ''}
          </div>
          {report.cached ? (
            <div className="condense-cached">
              <span>{t('这次直接复用了同一章、同一模型的上次结果。')}</span>
              <Button type="button" className="text-button" onClick={() => onGenerate(true)}>
                {t('强制重新生成')}
              </Button>
            </div>
          ) : null}
          {report.omittedItems && report.omittedItems.length > 0 ? (
            <details className="omitted-details">
              <summary>{t('查看未采纳的')} {report.omittedItems.length} {t('处原文')}</summary>
              <ul>
                {report.omittedItems.map((item, index) => (
                  <li key={`${index}-${item.text}`}>
                    <span>{item.text}</span>
                    {item.reason ? <em>{item.reason}</em> : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </details>
      ) : null}

      {!generating && !loading && notes.length === 0 ? (
        <EmptyState
          className="notes-empty notes-tab-section"
          data-tab="draft"
          scene="notes"
          title={t('这一章还没有读薄稿')}
          hint={t('AI 会先把这一章重写成可发博客的读薄稿（保留断言、写成连贯行文，压缩幅度由内容密度决定），再从稿子里按「不知道它是否影响全文理解」的标准提炼核心卡片，最后做最多 3 条延伸。')}
        >
          <p className="field-hint">
            {t('当前档位')}：{generationMode === 'fast' ? t('快速（跳过回查和延伸）') : generationMode === 'deep' ? t('精读（额外细节回查）') : t('标准')}{t('，可在右上角设置里调整。')}
          </p>
          <div className="notes-empty-actions">
            <Button type="button" className="primary-button" onClick={() => onGenerate()}>
              <><SparkleIcon /> {t('读薄这一章')}</>
            </Button>
            <Button type="button" className="ghost-button" onClick={() => void addNote()}>
              {t('自己写一条')}
            </Button>
          </div>
        </EmptyState>
      ) : null}

      {condensedNote ? (
        <section className="condensed-section notes-tab-section" data-tab="draft">
          <div className="note-group-head condensed-head">
            <span className="condensed-title">{t('读薄稿')}</span>
            {report && report.ratio > 0 ? (
              <span className="condensed-ratio">
                {t('约 1/')}
                {report.ratio.toFixed(1)}
              </span>
            ) : null}
            <Button type="button" className="text-button condensed-export" onClick={() => void exportDraft()}>
              {exportState === 'saved' ? t('已导出') : t('导出 .md')}
            </Button>
            <Button type="button" className="text-button" onClick={() => void copyDraft()}>
              {exportState === 'copied' ? t('已复制') : t('复制全文')}
            </Button>
            {/* 读薄原来只能跑一次：生成按钮只在「无稿」时出现，有稿后只有命中缓存才给「强制重新生成」。
                这里常驻一个入口，走既有 force 逻辑（fresh=true），并先确认「会重新调用模型、产生费用」。 */}
            <Button
              type="button"
              className="text-button condensed-rerun"
              onClick={() => void rerunCondense()}
              disabled={generating}
              title={t('重新读薄这一章：会再次调用模型并产生费用')}
            >
              {generating ? t('生成中…') : t('重新读薄')}
            </Button>
            {/* 低频动作（附卡片 / 逐句核对 / 对比原文 / 分享 / 朗读）收进这里，
                标题行只留导出、复制、重新读薄三项（#5）。 */}
            <div className="reader-more condensed-more" ref={toolsRef}>
              <Button
                type="button"
                className={`ghost-button small${toolsOpen ? ' is-active' : ''}`}
                aria-haspopup="menu"
                aria-expanded={toolsOpen}
                onClick={() => setToolsOpen((value) => !value)}
              >
                {t('更多操作')}
              </Button>
              {toolsOpen ? (
                <div className="reader-more-menu" role="menu" aria-label={t('更多操作')}>
                  <Button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={includeCards}
                    onClick={() => setIncludeCards((value) => !value)}
                  >
                    <span>{t('导出时附卡片')}</span>
                  </Button>
                  {/* 之前两个分支都是空串（`text-button${cond ? '' : ''}`）：开/关只有文案变化，
                      与 aria-pressed 的状态不一致。补上 is-active + 内联选中样式（#112）。 */}
                  <Button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={sentenceCheck}
                    onClick={() => setSentenceCheck((value) => !value)}
                  >
                    <span>{sentenceCheck ? t('显示全文') : t('逐句核对')}</span>
                  </Button>
                  <Button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={compareOriginal}
                    onClick={() => setCompareOriginal((value) => !value)}
                  >
                    <span>{compareOriginal ? t('收起对照') : t('对比原文')}</span>
                  </Button>
                  <Button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false)
                      onShare(condensedNote)
                    }}
                    disabled={demo}
                    title={demo ? t('演示结果不能分享为真实内容') : undefined}
                  >
                    <span>{t('分享')}</span>
                  </Button>
                  <Button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false)
                      onListen(condensedNote.content)
                    }}
                  >
                    <span>{t('朗读')}</span>
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
          {exportError ? <div className="inline-error" role="alert">{exportError}</div> : null}
          {compareOriginal ? (
            <div className="draft-compare">
              <div>
                <span>{t('原文')}</span>
                <p>{chapter?.text ?? ''}</p>
              </div>
              <div>
                <span>{t('读薄后')}</span>
                <p>{condensedNote.content.replace(/^#{1,4}\s+/gm, '')}</p>
              </div>
            </div>
          ) : null}
          {renderCard(condensedNote, true)}
        </section>
      ) : null}

      {marks.length > 0 ? (
        <section className="reader-marks-section notes-tab-section" data-tab="draft">
          <div className="note-group-head">
            <span>{t('划词标记')}</span>
            <span className="muted">{marks.length}</span>
          </div>
          <div className="reader-mark-list">
            {marks.map((mark) => (
              <div key={mark.id} className="reader-mark-row">
                <span className={`reader-mark-style style-${mark.style}`}>
                  {mark.style === 'highlight' ? t('高亮') : mark.style === 'underline' ? t('划线') : t('删除线')}
                </span>
                <Button type="button" className="reader-mark-quote" onClick={() => onRevealMark(mark.quote)}>
                  {mark.quote}
                </Button>
                <Button type="button" className="text-button muted" onClick={() => onDeleteMark(mark.id)}>
                  {t('移除')}
                </Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <div className="notes-color-filter notes-tab-section" data-tab="cards" aria-label={t('按颜色筛选笔记')}>
        <Button type="button" className={colorFilter === 'all' ? 'active' : ''} onClick={() => setColorFilter('all')}>
          {t('全部')}
        </Button>
        {([
          ['red', 'var(--note-tag-red)'],
          ['yellow', 'var(--note-tag-yellow)'],
          ['green', 'var(--note-tag-green)'],
          ['blue', 'var(--note-tag-blue)'],
        ] as const).map(([color, hex]) => (
          <Button
            key={color}
            type="button"
            className={colorFilter === color ? 'active' : ''}
            aria-label={colorLabel(color)}
            onClick={() => setColorFilter(colorFilter === color ? 'all' : color)}
          >
            <span style={{ background: hex }} />
          </Button>
        ))}
        <Button
          type="button"
          className="notes-color-auto"
          title={t('只给未标色的卡片按类型自动配色')}
          disabled={colorBusy}
          aria-busy={colorBusy}
          onClick={() => void colorByKind()}
        >
          {colorBusy
            ? `${t('配色中')} ${colorProgress.done}/${colorProgress.total}`
            : t('按类型配色')}
        </Button>
      </div>
      {colorStatus ? (
        <p className="notes-color-status" role="status">
          {colorStatus}
        </p>
      ) : null}
      <div className="notes-tab-section" data-tab="cards">{renderGroup(t('摘要'), byColor(summaryNotes))}</div>
      {evidenceNotes.length > 0 ? (
        <section className="evidence-summary" id="notes-audit" aria-label={t('原文依据核查')}>
          <div>
            <strong>{t('依据核查')}</strong>
            <span>
              {evidenceVerified.length}/{evidenceWithQuote.length} {t('已核对')} · {evidenceUnverified.length} {t('待核对')} · {evidenceMissing.length} {t('无依据')}
            </span>
          </div>
          <Button type="button" className="text-button" aria-pressed={verifyOnly} onClick={() => { setVerifyOnly((value) => !value); setPanelTab('audit') }}>
            {verifyOnly ? t('显示全部卡片') : t('只看待核对')}
          </Button>
        </section>
      ) : null}
      <div className="notes-tab-section" data-tab="cards audit">{renderGroup(t('核心观点'), byColor(pointNotesForDisplay))}</div>
      {verifyOnly && pointNotesForDisplay.length === 0 ? <p className="note-empty">{t('这张章节没有待核对的知识点。')}</p> : null}
      <div className="notes-tab-section" data-tab="cards">{renderGroup(t('问题'), byColor(questionNotes))}</div>
      <div className="notes-tab-section" data-tab="cards">{renderGroup(t('我的笔记'), byColor(mineNotes))}</div>

      {!generating && notes.length > 0 ? (
        <Button type="button" className="add-note-button notes-tab-section" data-tab="cards" onClick={() => void addNote()}>
          {t('＋ 添加一条自己的笔记')}
        </Button>
      ) : null}

      {related.length > 0 ? (
        <section className="related-section notes-tab-section" data-tab="draft">
          <div className="note-group-head">
            <span>{t('这本书里的相关笔记')}</span>
            <span className="muted">{related.length}</span>
          </div>
          {related.map((note) => (
            <Button key={note.id} type="button" className="related-card" onClick={() => onOpenNote(note)}>
              <span className="related-chapter">{note.chapterId ? (chapterTitles[note.chapterId] ?? t('其他章节')) : t('其他章节')}</span>
              <span className="related-title">{note.title}</span>
              <span className="related-snippet">{snippet(note.content)}</span>
              {note.tags.length > 0 ? (
                <span className="tag-row">
                  {note.tags.slice(0, 3).map((tag) => (
                    <span key={tag} className="tag">
                      {tag}
                    </span>
                  ))}
                </span>
              ) : null}
            </Button>
          ))}
        </section>
      ) : null}

      {crossBookNotes.length > 0 ? (
        <section className="related-section crossbook-section">
          <div className="note-group-head">
            <span>{t('其他书里的相关笔记')}</span>
            <span className="muted">{crossBookNotes.length}</span>
          </div>
          {crossBookNotes.map((note) => (
            <Button key={note.id} type="button" className="related-card" onClick={() => onOpenRelated(note)}>
              <span className="related-chapter">
                {note.bookTitle}
                {note.chapterTitle ? ` · ${note.chapterTitle}` : ''}
              </span>
              <span className="related-title">{note.title}</span>
              <span className="related-snippet">{snippet(note.content)}</span>
            </Button>
          ))}
        </section>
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
    </div>
  )
}

export const NotesPanel = memo(NotesPanelImpl)
