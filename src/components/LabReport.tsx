import { Button } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { LabReport as LabReportData, LabRequest, LabToolId } from '../../shared/types.js'
import { listLabArtifacts, loadLabArtifact, parseArtifactMeta, saveLabArtifact, type LabArtifactMeta } from '../lib/lab-artifacts.js'
import { labReportScope } from '../lib/lab-scope.js'
import { messageOf } from '../lib/errors.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Markdown } from './Markdown.js'
import { Select } from './Select.js'

/**
 * Wave B「Lab 截断标志落库」：`runLab` 返回的 `truncated/auditedChars`（上下文被预算
 * 截断的标记与实际送入字符数）此前在存盘时被丢掉，重开历史就看不出「这份结论只基于
 * 前半部分材料」。这两个字段随 artifact meta 一起落盘，读取时在这里归一化。
 * （`shared/schemas.ts` 有同口径的 `parseLabAuditMeta`；渲染层不引 zod，组件内保留这份
 * 轻量实现。）
 */
export function labAuditFieldsForMeta(
  next: { truncated?: boolean; auditedChars?: number },
): { truncated?: true; auditedChars?: number } {
  if (next.truncated !== true) return {}
  return {
    truncated: true,
    ...(typeof next.auditedChars === 'number' && Number.isFinite(next.auditedChars)
      ? { auditedChars: Math.max(0, Math.floor(next.auditedChars)) }
      : {}),
  }
}

/** 读取实验台审计元数据。 */
export function readLabAuditMeta(
  metaJson: string | null | undefined,
): { truncated?: boolean; auditedChars?: number } {
  if (!metaJson) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(metaJson)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const record = parsed as Record<string, unknown>
  return labAuditFieldsForMeta({
    truncated: record.truncated === true,
    auditedChars: typeof record.auditedChars === 'number' ? record.auditedChars : undefined,
  })
}

interface LabReportProps {
  tool: LabToolId
  bookIds: string[]
  bookId: string
  chapterId: string
  question: string
  sourceLabel: string
  onSave(title: string, markdown: string, bookId: string, chapterId: string): Promise<void>
  onListen?(title: string, text: string): void
  demo?: boolean
}

const QUESTION_TOOLS = new Set<LabToolId>(['cross-book-synthesis', 'reading-path', 'view-timeline', 'margin-note'])
const CHAPTER_TOOLS = new Set<LabToolId>([
  'argument-map',
  'chapter-annotations',
  'margin-note',
  'fact-check',
  'podcast',
  'adaptive-quiz',
  'devils-advocate',
  'book-club',
])
const BOOK_TOOLS = new Set<LabToolId>(['cross-book-synthesis', 'reading-path'])

/** 渲染实验台报告组件。 */
export function LabReport({
  tool,
  bookIds,
  bookId,
  chapterId,
  question,
  sourceLabel,
  onSave,
  onListen,
  demo = false,
}: LabReportProps): JSX.Element {
  useLocale()
  const [result, setResult] = useState<LabReportData | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [status, setStatus] = useState<'idle' | 'copied' | 'saved'>('idle')
  const [storedRequest, setStoredRequest] = useState<LabRequest | null>(null)
  /** 当前 `result` 来自哪个 artifact scope（`chapter:x` / `books:a,b` / `library`）。空串表示「刚生成、还没落库」。 */
  const [resultScope, setResultScope] = useState('')
  const [history, setHistory] = useState<Awaited<ReturnType<typeof listLabArtifacts>>>([])
  const [selectedId, setSelectedId] = useState('')
  const scopeKey = labReportScope(tool, bookIds, bookId, chapterId, question)
  const scopeKeyRef = useRef(scopeKey)
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步。
  useEffect(() => {
    scopeKeyRef.current = scopeKey
  })
  const runIdRef = useRef(0)
  const statusTimerRef = useRef<number | null>(null)

  /**
   * 「已复制 / 已存为笔记」的统一复位入口：先清掉上一个计时器再排新的。
   * 旧写法每次点击各排一个 `setTimeout` 且不保存句柄——先复制再保存时，复制的那个计时器
   * 会把刚到手的「已存为笔记」提前重置成 idle；卸载后还会对已卸载组件 setState。
   */
  function scheduleStatusReset(): void {
    if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current)
    statusTimerRef.current = window.setTimeout(() => {
      statusTimerRef.current = null
      setStatus('idle')
    }, 1600)
  }

  useEffect(() => () => {
    if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current)
  }, [])

  useEffect(() => {
    let cancelled = false
    setResult(null)
    setError(null)
    setNotice(null)
    setStatus('idle')
    setStoredRequest(null)
    setResultScope('')
    setSelectedId('')
    // scope 变了说明上一轮请求的结果已经不属于当前界面，先解掉 busy 让用户能重新发起。
    setBusy(false)
    // 两个 IPC 都必须带 catch：主进程侧（数据库锁、记录损坏等）抛错时，
    // 旧写法只有 `.then`，用户既看不到提示、历史下拉静默为空，还留下 unhandled rejection。
    void loadLabArtifact(tool, scopeKey)
      .then((artifact) => {
        if (cancelled || !artifact) return
        setResult({ title: artifact.title, markdown: artifact.content, ...readLabAuditMeta(artifact.meta) })
        setResultScope(artifact.scope)
        setSelectedId(artifact.id)
        const meta = parseArtifactMeta(artifact)
        if (meta.request) setStoredRequest(meta.request)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(`${t('读取已有结果失败：')}${messageOf(err)}`)
      })
    void listLabArtifacts(tool)
      .then((items) => {
        if (!cancelled) setHistory(items)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(`${t('读取历史结果失败：')}${messageOf(err)}`)
      })
    return () => {
      cancelled = true
    }
  }, [tool, scopeKey])

  const needsQuestion = QUESTION_TOOLS.has(tool)
  const needsChapter = CHAPTER_TOOLS.has(tool)
  const ready = (!needsQuestion || question.trim().length > 0) && (!needsChapter || chapterId.trim().length > 0)

  /** 启动一次实验台分析任务。 */
  async function run(requestOverride?: LabRequest): Promise<void> {
    if (busy) return
    if (!requestOverride && !ready) return
    const runScope = scopeKeyRef.current
    const runId = ++runIdRef.current
    /** 判断当前运行结果是否已过期。 */
    const stale = (): boolean => runId !== runIdRef.current || scopeKeyRef.current !== runScope
    if (!demo) {
      const settings = await bridge.getSettings().catch(() => null)
      const price = settings ? settings.aiPricing[settings.labModel || settings.model] : null
      // 估算金额按「1.8 万输入 + 6 千输出 token」的典型量级折算，只用于确认前的量级提示。
      const amount = price
        ? (
            (18_000 / 1_000_000) * price.inputPerMTokens +
            (6_000 / 1_000_000) * price.outputPerMTokens
          ).toFixed(3)
        : ''
      const confirmed = await confirmDialog({
        title: t('运行工作台任务'),
        // 整句 + 占位符，而不是「译文 + `，` + 金额 + `。` + 译文」的拼接（#232）：
        // 金额出不出现、出现的位置、前面用逗号还是空格、句号落在哪，全部由译文决定，
        // 否则英文下会拼出 `…one or two minutes,Estimated about ¥0.02.Actual cost…`。
        message: amount
          ? t(
              '本次会读取当前书/章节/笔记，发起 1 次模型请求；长书输入的上下文可能有 1–2.4 万字符，输出通常更长，可能持续一两分钟，本次请求估算约 ¥{amount}。实际费用以你设置的价格为准；继续？',
            ).replace('{amount}', amount)
          : t(
              '本次会读取当前书/章节/笔记，发起 1 次模型请求；长书输入的上下文可能有 1–2.4 万字符，输出通常更长，可能持续一两分钟。实际费用以你设置的价格为准；继续？',
            ),
        confirmLabel: t('开始生成'),
      })
      if (!confirmed) return
      if (stale()) return
    }
    const request = requestOverride ?? {
      tool,
      bookIds:
        !needsChapter && BOOK_TOOLS.has(tool)
          ? bookIds.length > 0
            ? bookIds
            : undefined
          : undefined,
      chapterId: needsChapter ? chapterId || undefined : undefined,
      question: question.trim() || undefined,
    }
    setBusy(true)
    setError(null)
    setStatus('idle')
    try {
      let next: LabReportData
      if (request.tool === 'margin-note') {
        next = await bridge.marginNote(request.chapterId ?? '', request.question ?? '')
      } else {
        next = await bridge.runLab(request)
      }
      if (stale()) return
      setResult(next)
      setResultScope('')
      setStoredRequest(request)
      const saveScope = requestOverride
        ? labReportScope(request.tool, request.bookIds ?? [], bookId, request.chapterId ?? '', request.question ?? '')
        : scopeKey
      // 自动落库是本组件唯一的保存路径，失败必须可见：旧写法 `.catch(() => undefined)`
      // 让写库失败时界面一切正常，切走 scope（result 被重置）后内容就彻底消失了。
      void saveLabArtifact(
        tool,
        next.title,
        next.markdown,
        // Wave B：截断标志随 meta 落库（`LabArtifactMeta` 由其它代理维护、未声明这两个
        // 键，运行时 JSON 原样带上；读取走 `readLabAuditMeta`）。
        { request, label: sourceLabel, ...labAuditFieldsForMeta(next) } as LabArtifactMeta,
        saveScope,
      )
        .then((saved) => {
          if (stale()) return
          setSelectedId(saved.id)
          setResultScope(saved.scope)
          return listLabArtifacts(tool).then((items) => {
            if (!stale()) setHistory(items)
          })
        })
        .catch((err: unknown) => {
          if (stale()) return
          setError(`${t('结果已生成，但写入历史失败（切走后会丢失）：')}${messageOf(err)}`)
        })
    } catch (err) {
      if (!stale()) setError(messageOf(err))
    } finally {
      if (runId === runIdRef.current) setBusy(false)
    }
  }

  /**
   * 当前 `result` 的真实归属。
   * `result` 可能来自历史下拉（`listLabArtifacts(tool)` 跨 scope 取最近 40 条），
   * 因此不能拿当前 props 的 `bookId`/`chapterId` 直接当归属——那会把别处的报告
   * 写成本章/本书的笔记。这里以 artifact 自己的 scope 为准，取不到才回落到当前选择。
   */
  function attribution(): { bookId: string; chapterId: string } {
    const fallbackBookId = bookId || bookIds[0] || ''
    if (resultScope.startsWith('chapter:')) {
      const id = resultScope.slice('chapter:'.length)
      // `none` 是 lab-scope 的「未选章」哨兵；旧数据的空串等价。两者都归一化成无章节，
      // 不能把 `none` 当真实章节 id 写进笔记（#101）。
      return { bookId: fallbackBookId, chapterId: id === 'none' ? '' : id }
    }
    if (resultScope.startsWith('books:')) {
      const ids = resultScope.slice('books:'.length).split(',').filter(Boolean)
      return { bookId: ids[0] ?? fallbackBookId, chapterId: '' }
    }
    return { bookId: fallbackBookId, chapterId: needsChapter ? chapterId : '' }
  }

  /** 复制内容。 */
  async function copy(): Promise<void> {
    if (!result) return
    try {
      await bridge.copyText(result.markdown)
      setStatus('copied')
      scheduleStatusReset()
    } catch (err) {
      setError(`${t('复制失败：')}${messageOf(err)}`)
    }
  }

  /** 保存当前数据。 */
  async function save(): Promise<void> {
    if (!result) return
    const target = attribution()
    const currentBookId = bookId || bookIds[0] || ''
    const currentChapterId = needsChapter ? chapterId : ''
    if (target.bookId !== currentBookId || target.chapterId !== currentChapterId) {
      setNotice(t('这份结果来自另一个书/章节，会按它生成时的归属保存。'))
    }
    try {
      await onSave(result.title, result.markdown, target.bookId, target.chapterId)
      setStatus('saved')
      scheduleStatusReset()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  /** 导出文件。 */
  async function exportFile(): Promise<void> {
    if (!result) return
    try {
      await bridge.saveMarkdown(`${result.title}.md`, result.markdown)
    } catch (err) {
      setError(messageOf(err))
    }
  }

  /** 重新生成实验报告或在缺少请求时引导用户重试。 */
  function regenerate(): void {
    if (busy) return
    if (!storedRequest && !ready) {
      setError(needsQuestion ? t('先填写主题或原文，再重新生成。') : t('先选择章节，再重新生成。'))
      return
    }
    void run(storedRequest ?? undefined)
  }

  return (
    <div className="lab-report">
      <div className={`lab-run-row${busy ? ' is-busy' : ''}`}>
        <span className="lab-run-hint">
          {busy
            ? t('正在生成，通常需要 1–2 分钟，长章节可能更久')
            : needsQuestion && !question.trim()
              ? t('先填写主题或原文')
              : needsChapter && !chapterId
                ? t('先选择章节')
                : t('准备好后运行')}
        </span>
        <Button type="button" className="primary-button small" onClick={() => void run()} disabled={!ready || busy}>
          {busy ? t('生成中…') : t('运行')}
        </Button>
        {busy ? (
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => {
              void bridge.cancelLab().catch((err: unknown) => setError(`${t('取消失败：')}${messageOf(err)}`))
            }}
          >
            {t('取消')}
          </Button>
        ) : null}
      </div>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {notice ? <div className="inline-notice" role="status" aria-live="polite">{notice}</div> : null}
      {result ? (
        <div className="lab-result">
          {history.length > 1 ? (
            <div className="lab-history">
              <span>{t('历史')}</span>
              <Select
                value={selectedId}
                onChange={(value) => {
                  const artifact = history.find((item) => item.id === value)
                  if (!artifact) return
                  setResult({ title: artifact.title, markdown: artifact.content, ...readLabAuditMeta(artifact.meta) })
                  setResultScope(artifact.scope)
                  setSelectedId(artifact.id)
                  setNotice(null)
                  setStatus('idle')
                  const meta = parseArtifactMeta(artifact)
                  setStoredRequest(meta.request ?? null)
                }}
                ariaLabel={t('历史生成结果')}
                options={history.map((artifact) => {
                  const meta = parseArtifactMeta(artifact)
                  return {
                    value: artifact.id,
                    label: `${(meta.label || artifact.scope).slice(0, 24)} · ${artifact.createdAt.slice(5, 16).replace('T', ' ')}`,
                  }
                })}
              />
            </div>
          ) : null}
          {/* Wave B：重开历史也能看到「这份结论只基于截断后的上下文」。 */}
          {result.truncated === true ? (
            <div className="inline-notice" role="status">
              {result.auditedChars
                ? t('上下文超出模型预算：本次仅送入前 {n} 字，结论可能未覆盖被截掉的部分。').replace('{n}', result.auditedChars.toLocaleString())
                : t('上下文超出模型预算：本次生成未读入全部内容，结论可能未覆盖被截掉的部分。')}
            </div>
          ) : null}
          <div className="lab-result-head">
            <h3>{result.title}</h3>
            <div className="lab-result-actions">
              {tool === 'podcast' && onListen ? (
                <Button type="button" className="text-button" onClick={() => onListen(result.title, result.markdown)}>
                  {t('播放播客')}
                </Button>
              ) : null}
              <Button type="button" className="text-button" onClick={() => void copy()}>
                {status === 'copied' ? t('已复制') : t('复制全文')}
              </Button>
              <Button type="button" className="text-button" onClick={() => void exportFile()}>
                {t('导出')}
              </Button>
              <Button type="button" className="text-button" onClick={regenerate} disabled={busy}>
                {busy ? t('生成中…') : t('重新生成')}
              </Button>
              <Button type="button" className="text-button" onClick={() => void save()}>
                {status === 'saved' ? t('已存为笔记') : t('存为笔记')}
              </Button>
            </div>
          </div>
          <div className="lab-markdown">
            <Markdown text={result.markdown} />
          </div>
        </div>
      ) : null}
    </div>
  )
}
