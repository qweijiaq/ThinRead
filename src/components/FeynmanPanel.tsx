import { Button, TextArea } from './Controls.js'
import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { messageOf } from '../lib/errors.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { ChapterContent, FeynmanResult } from '../../shared/types.js'
import { onContentCurrent } from '../lib/content-events.js'
import { Markdown } from './Markdown.js'

interface FeynmanPanelProps {
  chapter: ChapterContent | null
  bookTitle: string
  hasNotes: boolean
  onSave(text: string): Promise<void>
}

/** 存档里的 result 可能是旧格式或残缺对象，渲染前必须收窄，否则 result.covered.length 会直接抛错。 */
function toFeynmanResult(value: unknown): FeynmanResult | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Partial<FeynmanResult>
  if (typeof source.feedback !== 'string') return null
  /** 将费曼讲解结果归一化为字符串数组。 */
  const list = (input: unknown): string[] =>
    Array.isArray(input) ? input.filter((item): item is string => typeof item === 'string') : []
  return {
    feedback: source.feedback,
    covered: list(source.covered),
    missing: list(source.missing),
    misconceptions: list(source.misconceptions),
  }
}

/** 渲染费曼面板组件。 */
export function FeynmanPanel({ chapter, bookTitle, hasNotes, onSave }: FeynmanPanelProps): JSX.Element {
  const [explanation, setExplanation] = useState('')
  const [result, setResult] = useState<FeynmanResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [streamingFeedback, setStreamingFeedback] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  const [hydrated, setHydrated] = useState(false)
  const [artifactId, setArtifactId] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const chapterRef = useRef<string | null>(chapter?.id ?? null)
  const editedRef = useRef(false)
  /** 「已复制」回退定时器：不持有句柄的话，切章/卸载后仍会 setState。 */
  const copyTimerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    chapterRef.current = chapter?.id ?? null
    editedRef.current = false
    setExplanation('')
    setResult(null)
    setError(null)
    setSaved(false)
    setHydrated(false)
    // 换章后必须丢掉上一章的 artifact id：否则 hydration 拿不到存档时会用旧 id 覆盖上一章的记录。
    setArtifactId(null)
    setBusy(false)
    setStreamingFeedback('')
    if (!chapter) return
    let cancelled = false
    void bridge.getLabArtifact('feynman', chapter.id).then((artifact) => {
      if (cancelled) return
      if (artifact) {
        try {
          const parsed = JSON.parse(artifact.content) as { explanation?: unknown; result?: unknown }
          // 用户可能在读取期间已经开始输入，此时不要用存档覆盖草稿。
          if (typeof parsed.explanation === 'string' && !editedRef.current) setExplanation(parsed.explanation)
          const stored = toFeynmanResult(parsed.result)
          if (stored) setResult(stored)
          setArtifactId(artifact.id)
        } catch {
          // 旧格式无法解析时按“本章没有存档”处理，避免沿用上一章的 id。
          setArtifactId(null)
        }
      }
      setHydrated(true)
    }).catch((err: unknown) => {
      if (cancelled) return
      setArtifactId(null)
      setError(`${t('加载已保存的内容失败')}：${err instanceof Error ? err.message : String(err)}`)
      setHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [chapter?.id, refreshTick])

  useEffect(
    () =>
      onContentCurrent((detail) => {
        if (detail.tool === 'feynman' && detail.scope === chapter?.id) setRefreshTick((value) => value + 1)
      }),
    [chapter?.id],
  )

  useEffect(() => {
    if (!hydrated || !chapter) return
    /**
     * 空内容不落库（#211）：只看 `hydrated` 的话，用户一个字都没写、本章也还没有存档时，
     * 350ms 后照样 `saveLabArtifact` 一条 `{"explanation":"","result":null}`，
     * 浏览过的每一章都会在内容库里堆一个空条目（而且 `getLabArtifact` 后续会优先读到它）。
     * 已经有 artifact 时仍然要写：「清空」按钮的语义是更新本章那条记录，不能留下旧内容。
     */
    if (!explanation.trim() && !result && !artifactId) return
    const timer = window.setTimeout(() => {
      const content = JSON.stringify({ explanation, result })
      const task = artifactId
        ? bridge.updateLabArtifact(artifactId, { title: t('讲给我听'), content })
        : bridge
            .saveLabArtifact({
              tool: 'feynman',
              scope: chapter.id,
              title: t('讲给我听'),
              content,
              kind: 'chat',
            })
            .then((saved) => {
              setArtifactId(saved.id)
              return saved
            })
      void task.catch((err: unknown) => {
        // 自动保存是这里唯一的持久化路径：`catch(() => undefined)` 让写库失败（磁盘满、
        // IPC 异常、主进程重启）完全无感知，用户会以为讲稿已经存下了。
        setError(`${t('保存失败：')}${messageOf(err)}`)
      })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [hydrated, artifactId, chapter?.id, explanation, result])

  /** 提交用户解释并请求费曼理解度评估。 */
  async function evaluate(): Promise<void> {
    if (!chapter || busy) return
    const chapterId = chapter.id
    setError(null)
    setSaved(false)
    setBusy(true)
    setStreamingFeedback('')
    try {
      const next = await bridge.evaluateExplanationStream(chapterId, explanation, (text) => {
        if (chapterRef.current === chapterId) setStreamingFeedback(text)
      })
      if (chapterRef.current === chapterId) {
        // 每次评估留一版，旧结果可以在内容库里切回。
        const saved = await bridge
          .saveLabArtifact({
            tool: 'feynman',
            scope: chapterId,
            title: t('讲给我听'),
            content: JSON.stringify({ explanation, result: next }),
            kind: 'chat',
          })
          .catch(() => null)
        if (chapterRef.current === chapterId) {
          if (saved) setArtifactId(saved.id)
          setResult(next)
        }
      }
    } catch (err) {
      if (chapterRef.current === chapterId) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (chapterRef.current === chapterId) setStreamingFeedback('')
      setBusy(false)
    }
  }

  /** 保存当前数据。 */
  async function save(): Promise<void> {
    if (!result) return
    const content = [
      t('我的解释：'),
      explanation.trim(),
      '',
      `${t('反馈：')}${result.feedback}`,
      result.covered.length ? `${t('已覆盖：')}${result.covered.join('；')}` : '',
      result.missing.length ? `${t('还缺：')}${result.missing.join('；')}` : '',
      result.misconceptions.length ? `${t('理解偏差：')}${result.misconceptions.join('；')}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    try {
      await onSave(content)
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const totalPoints = result ? result.covered.length + result.missing.length : 0
  const coverage = result && totalPoints > 0 ? Math.round((result.covered.length / totalPoints) * 100) : null

  return (
    <div className="feynman-panel">
      <div className="feynman-head">
        <div>
          <h2>{t('讲给我听')}</h2>
          <p>{bookTitle ? `${bookTitle} · ` : ''}{chapter?.title ?? t('选择一章开始')}</p>
        </div>
        <Button
          type="button"
          className="ghost-button small"
          onClick={() => {
            // 保留 artifactId：清空应该更新本章那条记录，而不是再新建一条空记录留下孤儿。
            editedRef.current = false
            setExplanation('')
            setResult(null)
            setSaved(false)
          }}
          disabled={busy}
        >
          {t('清空')}
        </Button>
      </div>
      <p className="feynman-hint">
        {t('不看笔记，用自己的话把这一章讲清楚。讲完会对照读薄稿和卡片，指出讲对、漏掉和理解偏的地方。')}
      </p>
      {!hasNotes ? <p className="feynman-warning">{t('这一章还没有读薄稿。先生成笔记，检查会更准确；也可以先凭记忆试一次。')}</p> : null}

      <TextArea
        className="feynman-input"
        value={explanation}
        onChange={(event) => {
          editedRef.current = true
          setExplanation(event.target.value)
        }}
        placeholder={t('例如：这一章主要讲了三件事……')}
        rows={7}
        disabled={!chapter || busy}
      />
      <div className="feynman-actions">
        <span className="muted">{explanation.trim().length} {t('字')}</span>
        <Button
          type="button"
          className="primary-button small"
          onClick={() => void evaluate()}
          disabled={!chapter || busy || explanation.trim().length < 12}
        >
          {busy ? t('正在对照…') : t('检查我的理解')}
        </Button>
      </div>

      {error ? <div className="inline-error" role="alert">{error}</div> : null}

      {busy && streamingFeedback ? (
        <div className="feynman-result feynman-streaming">
          <div className="lab-markdown">
            <Markdown text={streamingFeedback} />
          </div>
        </div>
      ) : null}

      {result ? (
        <div className="feynman-result">
          <div className="feynman-score">
            <div>
              <span>{t('覆盖度')}</span>
              <strong>{coverage == null ? '—' : `${coverage}%`}</strong>
            </div>
            <div className="feynman-meter">
              <span style={{ width: `${coverage ?? 0}%` }} />
            </div>
          </div>
          <p className="feynman-feedback">{result.feedback}</p>
          {result.covered.length > 0 ? (
            <section className="feynman-group covered">
              <h3>{t('讲到了')}</h3>
              <ul>
                {result.covered.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ) : null}
          {result.missing.length > 0 ? (
            <section className="feynman-group missing">
              <h3>{t('还缺')}</h3>
              <ul>
                {result.missing.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ) : null}
          {result.misconceptions.length > 0 ? (
            <section className="feynman-group wrong">
              <h3>{t('需要纠正')}</h3>
              <ul>
                {result.misconceptions.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ) : null}
          <div className="feynman-result-actions">
            <Button
              type="button"
              className="text-button"
              onClick={() => {
                const text = [
                  `# ${chapter?.title ?? ''} · ${t('费曼检查')}`,
                  '',
                  result.feedback,
                  '',
                  result.covered.length > 0 ? `## ${t('讲到了')}\n${result.covered.map((item) => `- ${item}`).join('\n')}` : '',
                  result.missing.length > 0 ? `## ${t('还缺')}\n${result.missing.map((item) => `- ${item}`).join('\n')}` : '',
                  result.misconceptions.length > 0
                    ? `## ${t('需要纠正')}\n${result.misconceptions.map((item) => `- ${item}`).join('\n')}`
                    : '',
                ]
                  .filter((part) => part !== '')
                  .join('\n')
                void bridge
                  .copyText(text)
                  .then(() => {
                    setCopied(true)
                    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
                    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600)
                  })
                  // 剪贴板写入可能因为权限/焦点被拒：不 catch 就是 unhandled rejection，
                  // 而用户点了按钮只看到毫无反应。
                  .catch((err: unknown) => setError(`${t('复制失败：')}${messageOf(err)}`))
              }}
            >
              {copied ? t('已复制') : t('复制全文')}
            </Button>
            <Button type="button" className="ghost-button small" onClick={() => setResult(null)}>
              {t('再讲一次')}
            </Button>
            <Button type="button" className="primary-button small" onClick={() => void save()} disabled={saved}>
              {saved ? t('已存为笔记') : t('存为笔记')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
