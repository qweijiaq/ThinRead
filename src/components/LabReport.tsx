import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { LabReport as LabReportData, LabRequest, LabToolId } from '../../shared/types.js'
import { listLabArtifacts, loadLabArtifact, parseArtifactMeta, saveLabArtifact } from '../lib/lab-artifacts.js'
import { labReportScope } from '../lib/lab-scope.js'
import { t } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Markdown } from './Markdown.js'
import { Select } from './Select.js'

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
  const [result, setResult] = useState<LabReportData | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<'idle' | 'copied' | 'saved'>('idle')
  const [storedRequest, setStoredRequest] = useState<LabRequest | null>(null)
  const [history, setHistory] = useState<Awaited<ReturnType<typeof listLabArtifacts>>>([])
  const [selectedId, setSelectedId] = useState('')
  const scopeKey = labReportScope(tool, bookIds, bookId, chapterId, question)
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const runIdRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    setResult(null)
    setError(null)
    setStatus('idle')
    setStoredRequest(null)
    setSelectedId('')
    // scope 变了说明上一轮请求的结果已经不属于当前界面，先解掉 busy 让用户能重新发起。
    setBusy(false)
    void loadLabArtifact(tool, scopeKey).then((artifact) => {
      if (cancelled || !artifact) return
      setResult({ title: artifact.title, markdown: artifact.content })
      setSelectedId(artifact.id)
      const meta = parseArtifactMeta(artifact)
      if (meta.request) setStoredRequest(meta.request)
    })
    void listLabArtifacts(tool).then((items) => {
      if (!cancelled) setHistory(items)
    })
    return () => {
      cancelled = true
    }
  }, [tool, scopeKey])

  const needsQuestion = QUESTION_TOOLS.has(tool)
  const needsChapter = CHAPTER_TOOLS.has(tool)
  const ready = (!needsQuestion || question.trim().length > 0) && (!needsChapter || chapterId.trim().length > 0)

  async function run(requestOverride?: LabRequest): Promise<void> {
    if (busy) return
    if (!requestOverride && !ready) return
    const runScope = scopeKeyRef.current
    const runId = ++runIdRef.current
    const stale = (): boolean => runId !== runIdRef.current || scopeKeyRef.current !== runScope
    if (!demo) {
      const settings = await bridge.getSettings().catch(() => null)
      const price = settings ? settings.aiPricing[settings.labModel || settings.model] : null
      const costHint = price
        ? `，${t('估算约')} ¥${(
            (18_000 / 1_000_000) * price.inputPerMTokens +
            (6_000 / 1_000_000) * price.outputPerMTokens
          ).toFixed(3)}`
        : ''
      const confirmed = await confirmDialog({
        title: t('运行工作台任务'),
        message: `${t('本次会读取当前书/章节/笔记，发起 1 次模型请求；长书输入的上下文可能有 1–2.4 万字符，输出通常更长，可能持续一两分钟')}${costHint}。${t('实际费用以你设置的价格为准；继续？')}`,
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
      setStoredRequest(request)
      const saveScope = requestOverride
        ? labReportScope(request.tool, request.bookIds ?? [], bookId, request.chapterId ?? '', request.question ?? '')
        : scopeKey
      void saveLabArtifact(tool, next.title, next.markdown, { request, label: sourceLabel }, saveScope)
        .then((saved) => {
          setSelectedId(saved.id)
          return listLabArtifacts(tool)
        })
        .then(setHistory)
        .catch(() => undefined)
    } catch (err) {
      if (!stale()) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (runId === runIdRef.current) setBusy(false)
    }
  }

  async function copy(): Promise<void> {
    if (!result) return
    await bridge.copyText(result.markdown)
    setStatus('copied')
    window.setTimeout(() => setStatus('idle'), 1600)
  }

  async function save(): Promise<void> {
    if (!result) return
    try {
      await onSave(result.title, result.markdown, bookId || bookIds[0] || '', needsChapter ? chapterId : '')
      setStatus('saved')
      window.setTimeout(() => setStatus('idle'), 1600)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function exportFile(): Promise<void> {
    if (!result) return
    try {
      await bridge.saveMarkdown(`${result.title}.md`, result.markdown)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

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
      <div className="lab-run-row">
        <span className="lab-run-hint">
          {busy
            ? t('正在生成，通常需要 1–2 分钟，长章节可能更久')
            : needsQuestion && !question.trim()
              ? t('先填写主题或原文')
              : needsChapter && !chapterId
                ? t('先选择章节')
                : t('准备好后运行')}
        </span>
        <button type="button" className="primary-button small" onClick={() => void run()} disabled={!ready || busy}>
          {busy ? t('生成中…') : t('运行')}
        </button>
        {busy ? (
          <button type="button" className="ghost-button small" onClick={() => void bridge.cancelLab()}>
            {t('取消')}
          </button>
        ) : null}
      </div>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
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
                  setResult({ title: artifact.title, markdown: artifact.content })
                  setSelectedId(artifact.id)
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
          <div className="lab-result-head">
            <h3>{result.title}</h3>
            <div className="lab-result-actions">
              {tool === 'podcast' && onListen ? (
                <button type="button" className="text-button" onClick={() => onListen(result.title, result.markdown)}>
                  {t('播放播客')}
                </button>
              ) : null}
              <button type="button" className="text-button" onClick={() => void copy()}>
                {status === 'copied' ? t('已复制') : t('复制全文')}
              </button>
              <button type="button" className="text-button" onClick={() => void exportFile()}>
                {t('导出')}
              </button>
              <button type="button" className="text-button" onClick={regenerate} disabled={busy}>
                {busy ? t('生成中…') : t('重新生成')}
              </button>
              <button type="button" className="text-button" onClick={() => void save()}>
                {status === 'saved' ? t('已存为笔记') : t('存为笔记')}
              </button>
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
