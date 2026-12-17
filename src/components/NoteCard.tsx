import { Button, Field, TextArea } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { memo, useEffect, useMemo, useRef, useState, type JSX } from 'react'

import type { Note, NoteKind, NotePatch } from '../../shared/types.js'
import { NOTE_COLOR_META, NOTE_KIND_META, normalizeNoteKind, type NoteColorMeta } from '../../shared/notes.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { relativeDateTime } from './locale-date.js'
import { Select } from './Select.js'
import { TagList } from './TagList.js'
import { TextDiffDialog } from './TextDiffDialog.js'
import { titleRepeatsContent } from '../lib/note-display.js'
import { Icon, type IconName } from './icons.js'
import { Markdown } from './Markdown.js'
import { SentenceCheck } from './SentenceCheck.js'

/**
 * 模块级常量里**不要**调 `t()`：`t()` 在 import 时刻求值，译文会被永久固化，
 * `setLocale()` 切换语言不会重算（英文启动后再切回中文，标签会一直停在英文）。
 * 这里只存中文原文，翻译统一发生在渲染处：`t(KIND_LABEL[note.kind])`。
 */
export const KIND_LABEL: Record<NoteKind, string> = Object.fromEntries(
  (Object.keys(NOTE_KIND_META) as NoteKind[]).map((kind) => [kind, NOTE_KIND_META[kind].label]),
) as Record<NoteKind, string>

/** NoteKind → 图标名。与 KIND_LABEL 同源，翻译仍在渲染处做。 */
const KIND_ICON: Record<NoteKind, IconName> = {
  condensed: 'kindCondensed',
  summary: 'kindSummary',
  claim: 'kindClaim',
  point: 'kindPoint',
  question: 'kindQuestion',
  highlight: 'kindHighlight',
  thought: 'kindThought',
}

const DIVERGENCE_LABEL = {
  boundary: '边界',
  crossbook: '跨书',
  transfer: '触类',
} as const

interface NoteCardProps {
  note: Note
  backlinks: Note[]
  allNotes: Note[]
  focusKey: number
  expanding: boolean
  onUpdate(id: string, patch: NotePatch): Promise<void>
  onDelete(id: string): Promise<void>
  onShare?(note: Note): void
  onExpand(id: string): void
  onJumpQuote(quote: string): void
  onOpenNote(note: Note): void
  onWikiLink(title: string): void
  hideTitle?: boolean
  sentenceCheck?: boolean
  evidenceNotes?: Note[]
  demo?: boolean
}

/**
 * 四色标签的唯一定义表（#236）：色值与中文标签放在一起。
 * 原来 `colorHex` / `colorLabel` 各是一条 `red ? … : yellow ? … : green ? … : blue` 的链，
 * 两张链子必须手动保持一致，加一种颜色/改一个色值要同时改两处。
 * `label` 存中文原文、渲染处 `t()`——模块顶层调 `t()` 会把译文固化在 import 时刻。
 */
/** 兜底到蓝色：`color` 的联合类型只是编译期承诺，库里可能存着别的值。 */
function noteColor(color: NonNullable<Note['color']>): NoteColorMeta {
  return NOTE_COLOR_META[color] ?? NOTE_COLOR_META.blue
}

/**
 * 取色面板里的固定四色顺序（#a11y / #236）。
 * 原来两处 `<div className="note-color-picker">` 各自把 hex 值再抄了一遍字面量，
 * 改色值时三处（NOTE_COLORS + 两个内联数组）要同步、极易漏——现在只留 `NOTE_COLORS` 一份定义。
 */
const COLOR_ORDER: NonNullable<Note['color']>[] = ['red', 'yellow', 'green', 'blue']

/** 返回笔记颜色对应的十六进制色值。 */
function colorHex(color: NonNullable<Note['color']>): string {
  return noteColor(color).hex
}

/** 返回笔记颜色对应的本地化名称。 */
function colorLabel(color: NonNullable<Note['color']>): string {
  return t(noteColor(color).label)
}

/** 从正文首行提取笔记标题。 */
function titleFromContent(content: string): string {
  const first = content
    .replace(/^[#>\-\s]+/, '')
    .split('\n')[0]
    ?.trim()
  return first ? first.slice(0, 26) : t('未命名笔记')
}

/** 解析标签。 */
function parseTags(value: string): string[] {
  const seen = new Set<string>()
  for (const raw of value.split(/[,，]/)) {
    const tag = raw.trim().replace(/^#/, '').slice(0, 24)
    if (tag) seen.add(tag)
  }
  return [...seen].slice(0, 8)
}

/** 渲染笔记卡片组件。 */
function NoteCardImpl({
  note,
  backlinks,
  allNotes,
  focusKey,
  expanding,
  onUpdate,
  onDelete,
  onShare,
  onExpand,
  onJumpQuote,
  onOpenNote,
  onWikiLink,
  hideTitle = false,
  sentenceCheck = false,
  evidenceNotes,
  demo = false,
}: NoteCardProps): JSX.Element {
  useLocale()
  // 相对时间 + 完整时间各一份：列表里只显示「5 分钟前」，精确时刻挂 title（准则 #12）。
  const time = relativeDateTime(note.updatedAt)
  const [editing, setEditing] = useState(note.author === 'user' && note.content.trim() === '')
  const [draftTitle, setDraftTitle] = useState(note.title)
  const [draftContent, setDraftContent] = useState(note.content)
  const [draftTags, setDraftTags] = useState(note.tags.join('，'))
  // 编辑期间的颜色也是草稿的一部分：点取色器不再立即落盘，否则「取消」只回滚标题/正文/标签，
  // 颜色却已经被写进库里，编辑模式的语义会前后不一致（#100）。
  const [draftColor, setDraftColor] = useState(note.color)
  const [autoSaved, setAutoSaved] = useState(false)
  const busyRef = useRef(false)
  const closeAfterRef = useRef(false)
  const pendingRef = useRef(false)
  const latestPatchRef = useRef<NotePatch | null>(null)
  const onUpdateRef = useRef(onUpdate)
  // note.* 每次提交后同步一份 ref：防抖计时（#98）与「是否脏」的判断都读它，
  // 这样 note 的引用变化不会参与定时器依赖，自动保存不会被上游刷新无限推迟。
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到 effect 里同步。
  useEffect(() => {
    onUpdateRef.current = onUpdate
  })
  const noteRef = useRef(note)
  useEffect(() => {
    noteRef.current = note
  })
  // 所有写库都排进这条 Promise 链：防抖保存、完成/取消、卸载兜底互不并发，
  // FIFO 顺序也保证「旧 patch 后到覆盖新内容」不会发生（#97）。
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve())
  // 同一个 focusKey 只自动进入编辑一次（#96）。
  const autoEditFocusRef = useRef<number | null>(null)
  const initialRef = useRef({ title: note.title, content: note.content, tags: note.tags, color: note.color })
  const [previewOpen, setPreviewOpen] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [selection, setSelection] = useState({ start: 0, end: 0, text: '' })
  const [sectionRewrite, setSectionRewrite] = useState<{
    start: number
    end: number
    before: string
    after: string
  } | null>(null)
  const [rewriting, setRewriting] = useState(false)
  const rootRef = useRef<HTMLElement>(null)
  const repeatsTitle = titleRepeatsContent(note)
  // 链接候选只在编辑时用到；memo 化后按 allNotes 缓存，避免每次父组件渲染都filter 一遍。
  const linkCandidates = useMemo(() => allNotes.filter((candidate) => candidate.id !== note.id), [allNotes, note.id])

  // 滚动 + 高亮只依赖 focusKey：之前把 note.content 放进依赖，自动保存回写一次就会
  // smooth scroll 并重新 flash，正在输入时视图会跳、输入被打断（#96）。
  useEffect(() => {
    if (focusKey === 0) return
    rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    rootRef.current?.classList.add('flash')
    const timer = window.setTimeout(() => rootRef.current?.classList.remove('flash'), 1400)
    return () => window.clearTimeout(timer)
  }, [focusKey])

  // 空正文的用户笔记被定位时顺便进入编辑态；同一个 focusKey 只做一次，
  // 否则 note.content 一变就会重跑 beginEdit()，把用户此刻的标题/标签输入基线重置掉。
  useEffect(() => {
    if (focusKey === 0 || autoEditFocusRef.current === focusKey) return
    autoEditFocusRef.current = focusKey
    if (note.author === 'user' && note.content.trim() === '') beginEdit()
  }, [focusKey, note.author, note.content])

  /** 计算笔记保存时应使用的标题（区分用户是否改过）。 */
  function computedTitle(): string {
    // 读最新 note（ref），定时器回调里才不会拿调度那一刻的旧标题做「未改动」判断。
    const titleUnchanged = draftTitle.trim() === noteRef.current.title.trim()
    return titleUnchanged && repeatsTitle
      ? titleFromContent(draftContent)
      : draftTitle.trim() && draftTitle.trim() !== t('未命名笔记')
        ? draftTitle.trim()
        : titleFromContent(draftContent)
  }

  /** 汇总当前编辑内容生成待提交补丁。 */
  function currentPatch(): NotePatch {
    return {
      title: computedTitle(),
      content: draftContent,
      tags: parseTags(draftTags),
      color: draftColor ?? null,
    }
  }

  /** 「是否与落库值不同」用 ref 里最新的 note 算，不受 effect 依赖影响。 */
  function isDirty(): boolean {
    const patch = currentPatch()
    const current = noteRef.current
    return (
      patch.title !== current.title ||
      patch.content !== current.content ||
      patch.tags!.join('\u0000') !== current.tags.join('\u0000') ||
      (draftColor ?? null) !== (current.color ?? null)
    )
  }

  /**
   * 唯一写库入口：所有写入按 FIFO 排进同一条 Promise 链。
   * 链条本身吞掉失败（否则一次 reject 会让后续写入全部跳过），调用方拿到的 `run` 仍是原样的拒绝。
   */
  function enqueueWrite(noteId: string, patch: NotePatch): Promise<void> {
    const run = writeQueueRef.current.then(() => onUpdateRef.current(noteId, patch))
    writeQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** 开始编辑。 */
  function beginEdit(): void {
    const current = noteRef.current
    initialRef.current = { title: current.title, content: current.content, tags: current.tags, color: current.color }
    setDraftTitle(current.title)
    setDraftContent(current.content)
    setDraftTags(current.tags.join('，'))
    setDraftColor(current.color)
    setPreviewOpen(false)
    setSaveError(null)
    setAutoSaved(false)
    setEditing(true)
  }

  /** 持久化数据。 */
  async function persist(close: boolean): Promise<void> {
    if (busyRef.current) {
      // 忙时不能直接丢弃：记下 pending，这次保存结束后立刻把新输入再存一遍。
      pendingRef.current = true
      if (close) closeAfterRef.current = true
      return
    }
    busyRef.current = true
    closeAfterRef.current = close
    setSaving(true)
    setSaveError(null)
    let ok = true
    try {
      await enqueueWrite(note.id, currentPatch())
    } catch (error) {
      ok = false
      closeAfterRef.current = false
      // 保存失败不能悄悄把编辑框关掉，用户会以为已经存上了。
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      busyRef.current = false
      setSaving(false)
      const pending = pendingRef.current
      const shouldClose = closeAfterRef.current
      pendingRef.current = false
      closeAfterRef.current = false
      if (ok) setAutoSaved(true)
      if (ok && shouldClose && !pending) {
        setEditing(false)
        setPreviewOpen(false)
        setAutoSaved(false)
      }
      if (ok && pending) void persist(shouldClose)
    }
  }

  // 记录当前未保存的草稿；切换章节/卸载时用它做最后一次落盘，避免防抖窗口里的输入丢失。
  // 依赖收窄成草稿本身：原先没有依赖数组，每次渲染都要重算一遍 isDirty()/currentPatch()。
  useEffect(() => {
    const dirty = editing && isDirty() && Boolean(draftContent.trim() || draftTitle.trim())
    latestPatchRef.current = dirty ? currentPatch() : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, draftTitle, draftContent, draftTags, draftColor, note])

  useEffect(
    () => () => {
      const patch = latestPatchRef.current
      if (!patch) return
      latestPatchRef.current = null
      // 兜底写入也走同一条 FIFO 链：若此刻还有一次防抖保存在飞，它会排在其后，
      // 不会出现两次 onUpdate 并发、旧 patch 后到覆盖新内容（#97）。
      // 卸载路径没有 UI 可以提示，失败只能是尽力而为。
      void enqueueWrite(note.id, patch).catch(() => undefined)
    },
    [note.id],
  )

  useEffect(() => {
    if (!editing) return
    // 只在草稿变化时重排计时器。note.* 不参与依赖（上游刷新比 1200ms 快时，自动保存会
    // 永远排不到触发，用户看到「一直在编辑、始终没保存」），是否脏在触发时用 noteRef 现算（#98）。
    const timer = window.setTimeout(() => {
      if (!draftContent.trim() && !draftTitle.trim()) return
      if (!isDirty()) return
      void persist(false)
    }, 1200)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, draftTitle, draftContent, draftTags, draftColor])

  /** 退出编辑并丢弃未保存草稿。 */
  async function cancel(): Promise<void> {
    const initial = initialRef.current
    const startedEmpty = !initial.content.trim() && !initial.title.trim()
    if (startedEmpty && note.author === 'user') {
      // 先断开卸载兜底保存，否则会把刚「取消」的草稿写回这条已被删除的笔记。
      latestPatchRef.current = null
      pendingRef.current = false
      setEditing(false)
      setPreviewOpen(false)
      void onDelete(note.id).catch((error: unknown) => {
        setSaveError(error instanceof Error ? error.message : String(error))
      })
      return
    }
    const patch = currentPatch()
    const changed =
      patch.title !== initial.title ||
      patch.content !== initial.content ||
      patch.tags!.join('\u0000') !== initial.tags.join('\u0000') ||
      (patch.color ?? null) !== (initial.color ?? null)
    // 取消就是把草稿丢弃，别再让卸载兜底把它写回去。
    latestPatchRef.current = null
    pendingRef.current = false
    setEditing(false)
    setPreviewOpen(false)
    setAutoSaved(false)
    setDraftTitle(initial.title)
    setDraftContent(initial.content)
    setDraftTags(initial.tags.join('，'))
    setDraftColor(initial.color)
    if (changed) {
      try {
        await enqueueWrite(note.id, {
          title: initial.title,
          content: initial.content,
          tags: initial.tags,
          color: initial.color ?? null,
        })
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : String(error))
      }
    }
  }

  /** 调用模型重写当前选中的文本。 */
  async function rewriteSelection(): Promise<void> {
    if (selection.text.trim().length < 20) {
      setSaveError(t('先选中一段文字再重写。'))
      return
    }
    setRewriting(true)
    setSaveError(null)
    try {
      const rewritten = await bridge.rewriteComposeSection({
        bookId: note.bookId,
        fullText: draftContent,
        start: selection.start,
        end: selection.end,
      })
      if (rewritten.demo && rewritten.text.trim() === selection.text.trim()) {
        // 演示模式的改写结果是固定示例，和原文相同时直接返回会让用户以为按钮坏了（除了闪一下
        // 没有任何反馈）。这里必须给一句话说明，并顺带指出怎么才能拿到真实改写。
        setSaveError(t('演示内容没有产生有效改写，配置真实模型后再试。'))
        return
      }
      setSectionRewrite({
        start: selection.start,
        end: selection.end,
        before: draftContent.slice(selection.start, selection.end),
        after: rewritten.text,
      })
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setRewriting(false)
    }
  }

  /** 应用区块重写。 */
  function applySectionRewrite(): void {
    if (!sectionRewrite) return
    // 区间是发起改写那一刻的快照；对比对话框停留期间正文可能被继续输入/回写/二次改写过，
    // 直接按旧偏移切片会把正文拼成一段损坏的文本（本地数据损坏类风险），先校验再拼。
    if (draftContent.slice(sectionRewrite.start, sectionRewrite.end) !== sectionRewrite.before) {
      setSaveError(t('正文已变动，请重新选择要重写的段落。'))
      setSectionRewrite(null)
      return
    }
    setDraftContent(
      `${draftContent.slice(0, sectionRewrite.start)}${sectionRewrite.after}${draftContent.slice(sectionRewrite.end)}`,
    )
    setSectionRewrite(null)
    setSelection({ start: 0, end: 0, text: '' })
  }

  /** 插入链接。 */
  function insertLink(title: string): void {
    if (!title) return
    setDraftContent((current) => `${current}${current && !current.endsWith('\n') ? '\n' : ''}[[${title}]]`)
  }

  /** 插入Mermaid。 */
  function insertMermaid(): void {
    const template = '```mermaid\nflowchart LR\n  A[观点] --> B[依据]\n  B --> C[结论]\n```\n'
    setDraftContent((current) => `${current}${current && !current.endsWith('\n') ? '\n' : ''}${template}`)
    setPreviewOpen(true)
  }

  /**
   * 取色：编辑期间只改草稿（与 title/content/tags 一起由 persist 提交，取消时一并回滚），
   * 非编辑态才立即落库。落库失败要看得见——否则界面显示新颜色、库里还是旧的（#100）。
   */
  function pickColor(color: Note['color']): void {
    if (editing) {
      setDraftColor(color)
      setColorOpen(false)
      return
    }
    setSaveError(null)
    void enqueueWrite(note.id, { color }).catch((error: unknown) => {
      setSaveError(error instanceof Error ? error.message : String(error))
    })
    setColorOpen(false)
  }

  const activeColor = editing ? draftColor : note.color

  return (
    <>
      <article
        className={`note-card kind-${note.kind}`}
        ref={rootRef}
        style={activeColor ? { borderLeftColor: colorHex(activeColor) } : undefined}
      >
      <div className="note-head">
        <span className={`kind-badge kind-${note.kind}`}>
          <Icon name={KIND_ICON[normalizeNoteKind(note.kind)] ?? 'kindPoint'} size={14} />
          {t(KIND_LABEL[normalizeNoteKind(note.kind)])}
        </span>
        {activeColor ? (
          <span
            className="note-color-dot"
            data-tip={t('笔记颜色')}
            style={{ background: colorHex(activeColor) }}
          />
        ) : null}
        <span className={`author-badge ${note.author}`}>
          {note.author === 'ai' ? (note.edited ? `AI · ${t('已改')}` : 'AI') : t('我')}
        </span>
        {note.importance != null && note.importance >= 4 ? (
          <span className="importance-badge">{t('核心')}</span>
        ) : null}
        <span className="note-time" data-tip={time.full}>
          {time.label || note.updatedAt}
        </span>
        <div className="note-actions">
          {editing ? (
            <>
              <Button type="button" className="text-button" onClick={() => void persist(true)} disabled={saving}>
                {saving ? t('保存中…') : t('完成')}
              </Button>
              <Button type="button" className="text-button muted" onClick={() => void cancel()}>
                {t('取消')}
              </Button>
            </>
          ) : (
            <>
              {onShare ? (
                <Button
                  type="button"
                  className="text-button"
                  onClick={() => onShare(note)}
                  disabled={demo}
                  title={demo ? t('演示结果不能分享为真实内容') : undefined}
                >
                  {t('分享')}
                </Button>
              ) : null}
              <Button
                type="button"
                className="text-button"
                aria-expanded={colorOpen}
                onClick={() => setColorOpen((value) => !value)}
              >
                {t('颜色')}
              </Button>
              <Button type="button" className="text-button" onClick={beginEdit}>
                {t('编辑')}
              </Button>
              <Button
                type="button"
                className="text-button danger"
                onClick={() => {
                  void confirmDialog({
                    title: t('删除笔记'),
                    message: t('删除这条笔记？删除后可以在提示条里撤销，或在「笔记回收站」里找回。'),
                    confirmLabel: t('删除'),
                    danger: true,
                  }).then((confirmed) => {
                    if (!confirmed) return
                    void onDelete(note.id).catch((error: unknown) => {
                      setSaveError(error instanceof Error ? error.message : String(error))
                    })
                  })
                }}
              >
                {t('删除')}
              </Button>
            </>
          )}
        </div>
      </div>

      {note.section ? <div className="note-section">{note.section}</div> : null}

      {/* 保存/取色/删除的失败统一挂在这里（不再只在编辑态里可见）。 */}
      {saveError ? (
        <div className="inline-error" role="alert">
          {t('保存失败')}：{saveError}
        </div>
      ) : null}

      {colorOpen && !editing ? (
        <div className="note-color-picker" aria-label={t('笔记颜色')}>
          {COLOR_ORDER.map((color) => (
            <Button
              key={color}
              type="button"
              className={note.color === color ? 'active' : ''}
              aria-label={colorLabel(color)}
              title={colorLabel(color)}
              style={{ background: colorHex(color) }}
              onClick={() => pickColor(color)}
            />
          ))}
          <Button type="button" className="note-color-clear" onClick={() => pickColor(null)}>
            {t('清除颜色')}
          </Button>
        </div>
      ) : null}

      {editing ? (
        <div className="note-editor">
          <Field
            className="note-title-input"
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
            placeholder={t('笔记标题')}
          />
          <Field
            className="note-tags-input"
            value={draftTags}
            onChange={(event) => setDraftTags(event.target.value)}
            placeholder={t('标签，用逗号分隔（最多 8 个）')}
            aria-label={t('标签')}
          />
          <div className="note-color-picker" aria-label={t('笔记颜色')}>
            {COLOR_ORDER.map((color) => (
              <Button
                key={color}
                type="button"
                className={activeColor === color ? 'active' : ''}
                aria-label={colorLabel(color)}
                title={colorLabel(color)}
                style={{ background: colorHex(color) }}
                onClick={() => pickColor(color)}
              />
            ))}
            <Button type="button" className="note-color-clear" onClick={() => pickColor(null)}>
              {t('清除颜色')}
            </Button>
          </div>
          <TextArea
            className="note-textarea"
            value={draftContent}
            onChange={(event) => setDraftContent(event.target.value)}
            onSelect={(event) => {
              const target = event.currentTarget
              const start = target.selectionStart ?? 0
              const end = target.selectionEnd ?? 0
              setSelection({ start, end, text: target.value.slice(start, end) })
            }}
            placeholder={t('写下你的想法，或用 [[另一条笔记的标题]] 建立联系…')}
            rows={5}
            autoFocus={note.content.trim() === ''}
          />
          <div className="note-editor-tools">
            <Button type="button" className="text-button" onClick={insertMermaid}>
              {t('插入 Mermaid')}
            </Button>
            {selection.text.trim().length >= 20 ? (
              <Button type="button" className="text-button" onClick={() => void rewriteSelection()} disabled={rewriting}>
                {rewriting ? t('正在重写…') : t('重写选中')}
              </Button>
            ) : null}
            <Button type="button" className="text-button" onClick={() => setPreviewOpen((value) => !value)}>
              {previewOpen ? t('隐藏预览') : t('预览 Markdown')}
            </Button>
            <span className="note-save-hint" role="status">
              {saving ? t('正在保存…') : autoSaved ? t('已自动保存') : ''}
            </span>
            {linkCandidates.length > 0 ? (
              <Select
                className="link-select"
                value=""
                onChange={(value) => {
                  if (value) insertLink(value)
                }}
                placeholder={t('插入笔记链接…')}
                ariaLabel={t('插入笔记链接')}
                options={linkCandidates.map((candidate) => ({ value: candidate.title, label: candidate.title }))}
              />
            ) : null}
          </div>
          {previewOpen ? (
            <div className="note-editor-preview" aria-label={t('笔记预览')}>
              <Markdown text={draftContent} onWikiLink={onWikiLink} />
            </div>
          ) : null}
        </div>
      ) : (
        <>
          {hideTitle || repeatsTitle ? null : <h3 className="note-title">{note.title}</h3>}
          {note.content.trim() ? (
            <div className={repeatsTitle ? 'note-statement' : undefined}>
              {sentenceCheck && note.kind === 'condensed' ? (
                <SentenceCheck
                  content={note.content}
                  evidenceNotes={evidenceNotes ?? allNotes}
                  onJumpQuote={onJumpQuote}
                />
              ) : (
                <Markdown text={note.content} onWikiLink={onWikiLink} />
              )}
            </div>
          ) : (
            <p className="note-empty">{t('（空笔记，点“编辑”补充）')}</p>
          )}
        </>
      )}

      {note.role ? (
        <div className="note-role">
          <span>{t('在文中的作用')}</span> · {note.role}
        </div>
      ) : null}

      {note.quote ? (
        <Button type="button" className="note-quote" onClick={() => onJumpQuote(note.quote!)} title={t('回到原文')}>
          <span className="quote-label">{note.kind === 'point' || note.kind === 'claim' ? t('原文依据') : t('原文')}</span>
          <span className="quote-text">“{note.quote}”</span>
          {note.author === 'ai' ? (
            <span className={`verify-chip ${demo ? 'warn' : note.quoteVerified ? 'ok' : 'warn'}`}>
              {demo
                ? t('演示样例')
                : note.quoteVerified
                  ? t('已核对')
                  : note.kind === 'point' || note.kind === 'claim'
                    ? t('位置/概述')
                    : t('未核对')}
            </span>
          ) : null}
        </Button>
      ) : null}

      <TagList tags={note.tags} maxVisible={4} className="tag-row" />

      {note.divergences.length > 0 ? (
        <div className="note-divergences">
          <div className="divergence-title">
            {t('AI 延伸')}<span>{t('非作者原文')}</span>
          </div>
          {note.divergences.map((divergence, index) => (
            <p key={`${divergence.type}-${index}`} className={`divergence type-${divergence.type}`}>
              <strong>{t(DIVERGENCE_LABEL[divergence.type])}</strong>
              <span>{divergence.text}</span>
            </p>
          ))}
        </div>
      ) : note.author === 'ai' && (note.kind === 'point' || note.kind === 'claim') ? (
        <Button
          type="button"
          className="expansion-trigger"
          onClick={() => onExpand(note.id)}
          disabled={expanding}
        >
          {expanding ? t('正在延伸…') : t('延伸此笔记')}
        </Button>
      ) : null}

      {backlinks.length > 0 ? (
        <div className="backlinks">
          <span className="backlinks-label">{t('被引用')}</span>
          {backlinks.map((linked) => (
            <Button key={linked.id} type="button" className="backlink" onClick={() => onOpenNote(linked)}>
              {linked.title}
            </Button>
          ))}
        </div>
      ) : null}
    </article>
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
    </>
  )
}

export const NoteCard = memo(NoteCardImpl)
