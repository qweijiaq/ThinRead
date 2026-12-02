import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { LabAnswerCheck, LabArtifact, LabQuiz as LabQuizData } from '../../shared/types.js'
import { onContentCurrent } from '../lib/content-events.js'
import { Select } from './Select.js'

interface LabQuizProps {
  chapterId: string
  bookTitle: string
  chapterTitle: string
}

/**
 * 只存中文原文 key，**不要**在模块顶层调用 `t()`：模块级常量在 import 时求值，
 * 译文会被固化在那一刻，运行期切中英文后批改标签仍显示旧语言。渲染处 `t(VERDICT_LABEL[...])`。
 */
const VERDICT_LABEL: Record<LabAnswerCheck['verdict'], string> = {
  good: '讲清楚了',
  partial: '还差一点',
  off: '需要重想',
}

/** 未知 verdict（旧格式 / AI 返回异常结构被持久化）的兜底标签。 */
const VERDICT_FALLBACK = '已批改'

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asVerdict(value: unknown): LabAnswerCheck['verdict'] {
  return value === 'good' || value === 'partial' || value === 'off' ? value : 'off'
}

function normalizeCheck(raw: unknown): LabAnswerCheck | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  return {
    verdict: asVerdict(row.verdict),
    feedback: asText(row.feedback),
    missing: Array.isArray(row.missing) ? row.missing.map(asText).filter(Boolean) : [],
  }
}

/**
 * `artifact.content` / `parsed.quiz` 来自本地 SQLite（可能是旧版本写入、被同步或手工改过），
 * `checks` 的原始结构还来自 AI 输出。类型断言只是编译期承诺，运行时什么都可能缺：
 * `quiz.questions` 不是数组会让渲染期 `quiz.questions.map` 直接抛错、整页白屏；
 * `check.missing` 缺失会让 `missing.length` 抛 TypeError；未知 verdict 会渲染成 `undefined`。
 * 这里一次性把三块都校验成可信结构，非法内容按「忽略旧格式」处理。
 */
function parseQuizContent(content: string): {
  quiz: LabQuizData | null
  answers: Record<number, string>
  checks: Record<number, LabAnswerCheck>
  revealed: Set<number>
} {
  const empty = { quiz: null, answers: {}, checks: {}, revealed: new Set<number>() }
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return empty
  }
  if (!parsed || typeof parsed !== 'object') return empty
  const row = parsed as Record<string, unknown>
  const answers: Record<number, string> = {}
  if (row.answers && typeof row.answers === 'object' && !Array.isArray(row.answers)) {
    for (const [key, value] of Object.entries(row.answers as Record<string, unknown>)) {
      const index = Number(key)
      if (Number.isInteger(index) && index >= 0 && typeof value === 'string') answers[index] = value
    }
  }
  const checks: Record<number, LabAnswerCheck> = {}
  if (row.checks && typeof row.checks === 'object' && !Array.isArray(row.checks)) {
    for (const [key, value] of Object.entries(row.checks as Record<string, unknown>)) {
      const index = Number(key)
      const check = normalizeCheck(value)
      if (Number.isInteger(index) && index >= 0 && check) checks[index] = check
    }
  }
  const revealed = new Set<number>(
    Array.isArray(row.revealed) ? row.revealed.filter((item): item is number => Number.isInteger(item)) : [],
  )
  const rawQuestions = (row.quiz as { questions?: unknown } | undefined)?.questions
  const quiz: LabQuizData | null = Array.isArray(rawQuestions)
    ? {
        questions: rawQuestions
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .map((item) => ({
            question: asText(item.question),
            kind: asText(item.kind),
            answer: asText(item.answer),
            source: asText(item.source),
          }))
          .filter((item) => item.question.length > 0),
      }
    : null
  return { quiz: quiz && quiz.questions.length > 0 ? quiz : null, answers, checks, revealed }
}

/** 一次待写回的草稿：scope / 标题 / 目标 artifact 都冻在调度那一刻。 */
interface QuizDraft {
  scope: string
  title: string
  artifactId: string | null
  content: string
}

export function LabQuiz({ chapterId, bookTitle, chapterTitle }: LabQuizProps): JSX.Element {
  const [quiz, setQuiz] = useState<LabQuizData | null>(null)
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [checks, setChecks] = useState<Record<number, LabAnswerCheck>>({})
  const [checking, setChecking] = useState<number | null>(null)
  const [revealed, setRevealed] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [artifactId, setArtifactId] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [history, setHistory] = useState<LabArtifact[]>([])
  const [selectedHistoryId, setSelectedHistoryId] = useState('')
  const chapterIdRef = useRef(chapterId)
  /** 每次渲染同步最新题目，供 `check()`/`generate()` 的 await 之后核对是否过期。 */
  const quizRef = useRef<LabQuizData | null>(quiz)
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步。
  useEffect(() => {
    chapterIdRef.current = chapterId
    quizRef.current = quiz
  })

  useEffect(() => {
    let cancelled = false
    setHydrated(false)
    setQuiz(null)
    setAnswers({})
    setChecks({})
    setRevealed(new Set())
    setChecking(null)
    // 换章后上一章的 artifact id 不能再沿用，否则保存会把新题目写进上一章的记录。
    setArtifactId(null)
    setSelectedHistoryId('')
    // 上一章加载失败的提示也要清掉，否则新章节明明正常、页面上却一直挂着「加载失败」。
    setError(null)
    void bridge.listLabArtifacts('adaptive-quiz', 50).then((items) => {
      if (cancelled) return
      setHistory(items.filter((item) => item.scope === chapterId))
    }).catch(() => {
      if (!cancelled) setHistory([])
    })
    void bridge.getLabArtifact('adaptive-quiz', chapterId).then((artifact) => {
      if (cancelled) return
      if (artifact) {
        // 结构校验在 parseQuizContent 里做：非法内容按「忽略旧格式」处理，不会把坏数据塞进
        // state 让渲染期 `quiz.questions.map` 白屏。
        const parsed = parseQuizContent(artifact.content)
        if (parsed.quiz) {
          setQuiz(parsed.quiz)
          setAnswers(parsed.answers)
          setChecks(parsed.checks)
          setRevealed(parsed.revealed)
          setArtifactId(artifact.id)
          setSelectedHistoryId(artifact.id)
        }
      }
      setHydrated(true)
    }).catch((err: unknown) => {
      if (cancelled) return
      setError(`${t('加载已保存的题目失败')}：${err instanceof Error ? err.message : String(err)}`)
      setHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [chapterId, refreshTick])

  /**
   * 待写回的草稿。把「scope / 标题 / 目标 artifact」一起冻在调度那一刻：
   * 卸载时的 cleanup 里 refs 可能已经是下一次渲染的值（换章/换标题），
   * 直接读 ref 会把这章的内容写进另一章的 artifact。
   */
  const pendingRef = useRef<QuizDraft | null>(null)
  const dirtyRef = useRef(false)
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  function persist(draft: QuizDraft): void {
    const task = draft.artifactId
      ? bridge.updateLabArtifact(draft.artifactId, { title: draft.title, content: draft.content }).then((updated) => {
          if (aliveRef.current) setHistory((current) => current.map((item) => (item.id === updated.id ? updated : item)))
          return updated
        })
      : bridge
          .saveLabArtifact({
            tool: 'adaptive-quiz',
            scope: draft.scope,
            title: draft.title,
            content: draft.content,
            kind: 'quiz',
          })
          .then((saved) => {
            if (aliveRef.current) {
              setArtifactId(saved.id)
              setSelectedHistoryId(saved.id)
              setHistory((current) => [saved, ...current.filter((item) => item.id !== saved.id)])
            }
            return saved
          })
    void task
      .then(() => {
        // 只有「这次存的就是最新草稿」时才认为干净了；期间又有编辑则保持 dirty。
        if (pendingRef.current === draft) dirtyRef.current = false
      })
      .catch((err: unknown) => {
        if (!aliveRef.current) return
        setError(`${t('保存题目作答失败')}：${err instanceof Error ? err.message : String(err)}`)
      })
  }

  useEffect(() => {
    if (!hydrated || !quiz) return
    const draft: QuizDraft = {
      scope: chapterId,
      title: chapterTitle ? `${t('自适应出题')} · ${chapterTitle}` : t('自适应出题'),
      artifactId,
      content: JSON.stringify({ quiz, answers, checks, revealed: [...revealed] }),
    }
    pendingRef.current = draft
    dirtyRef.current = true
    const timer = window.setTimeout(() => persist(draft), 350)
    return () => window.clearTimeout(timer)
  }, [hydrated, artifactId, chapterId, chapterTitle, quiz, answers, checks, revealed])

  // 卸载前（切 Tab / 换章节 / 关窗口）把最后一次 debounce 还没落盘的作答尽力写回：
  // 旧实现只 clearTimeout，350ms 内的作答既没进 artifact 也没有 flush，属于用户编辑丢失。
  useEffect(() => {
    return () => {
      const draft = pendingRef.current
      if (!dirtyRef.current || !draft) return
      dirtyRef.current = false
      persist(draft)
    }
    // persist 只读 ref/参数，首帧闭包也能安全使用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(
    () =>
      onContentCurrent((detail) => {
        if (detail.tool === 'adaptive-quiz' && detail.scope === chapterId) setRefreshTick((value) => value + 1)
      }),
    [chapterId],
  )

  async function generate(): Promise<void> {
    if (busy) return
    const scope = chapterId
    setBusy(true)
    setError(null)
    try {
      const next = await bridge.generateQuiz(scope)
      // 出题期间换了章节或重新载入了历史题目：丢弃这次结果，避免跨章节污染。
      if (chapterIdRef.current !== scope) return
      // 拿到新题目之后再清空作答与关联；失败时旧题目与作答都保留。
      setAnswers({})
      setChecks({})
      setRevealed(new Set())
      setArtifactId(null)
      setSelectedHistoryId('')
      setQuiz(next)
    } catch (err) {
      if (chapterIdRef.current === scope) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function check(index: number): Promise<void> {
    const question = quiz?.questions[index]
    const answer = answers[index]?.trim()
    if (!question || !answer) return
    const scope = chapterId
    const asked = question.question
    setChecking(index)
    setError(null)
    try {
      // `checkQuizAnswer` 是 60s 级别的慢请求：await 期间题目可能已被「重新生成」或切到
      // 历史题目替换，`checks[index]` 就会把上一组题第 index 题的批改写进新题目（答非所问
      // 的反馈），并随自动保存持久化。所以按「同一章 + 同一题面」核对后再写。
      const result = normalizeCheck(await bridge.checkQuizAnswer(scope, asked, answer))
      if (chapterIdRef.current !== scope) return
      if (quizRef.current?.questions[index]?.question !== asked) return
      if (!result) return
      setChecks((current) => ({ ...current, [index]: result }))
    } catch (err) {
      if (chapterIdRef.current === scope) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setChecking(null)
    }
  }

  return (
    <div className="lab-quiz">
      <div className={`lab-run-row${busy ? ' is-busy' : ''}`}>
        <span className="lab-run-hint">
          {chapterTitle ? `《${bookTitle}》 · ${chapterTitle} · ` : ''}
          {t('生成 5 道需要理解才能回答的问题，不考死记硬背。')}
        </span>
        <button type="button" className="primary-button small" onClick={() => void generate()} disabled={busy}>
          {busy ? t('出题中…') : quiz ? t('重新生成') : t('开始出题')}
        </button>
        {busy ? (
          <button
            type="button"
            className="ghost-button small"
            onClick={() => {
              void bridge.cancelLab().catch((err: unknown) => {
                setError(`${t('取消出题失败')}：${err instanceof Error ? err.message : String(err)}`)
              })
            }}
          >
            {t('取消')}
          </button>
        ) : null}
      </div>
      {history.length > 1 ? (
        <div className="lab-history">
          <span>{t('历史题目')}</span>
          <Select
            value={selectedHistoryId}
            onChange={(value) => {
              const artifact = history.find((item) => item.id === value)
              if (!artifact) return
              const parsed = parseQuizContent(artifact.content)
              if (!parsed.quiz) {
                setError(t('这组旧题目无法读取。'))
                return
              }
              setQuiz(parsed.quiz)
              setAnswers(parsed.answers)
              setChecks(parsed.checks)
              setRevealed(parsed.revealed)
              setArtifactId(artifact.id)
              setSelectedHistoryId(artifact.id)
              setError(null)
            }}
            ariaLabel={t('历史题目')}
            options={history.map((artifact) => {
              let label = artifact.createdAt.slice(5, 16).replace('T', ' ')
              const first = parseQuizContent(artifact.content).quiz?.questions[0]?.question
              if (first) label = `${label} · ${first.slice(0, 24)}`
              return { value: artifact.id, label }
            })}
          />
        </div>
      ) : null}
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {!quiz && !busy ? (
        <p className="lab-empty">
          {/*
            `String.replace` 的第二个参数会把 `$&` / `$1` 当替换模式解释，而 `chapterTitle`
            来自书名/章节标题（外部数据）：标题里带 `$&` 时整句会变成「当前章节：{title}。」。
            split/join 是纯字面替换，不受替换模式影响。
          */}
          {chapterTitle ? t('当前章节：{title}。').split('{title}').join(chapterTitle) : t('选好章节后点「开始出题」。')}
        </p>
      ) : null}
      {quiz ? (
        <div className="lab-quiz-list">
          {quiz.questions.map((question, index) => {
            const checkResult = checks[index]
            return (
              <article key={index} className="lab-quiz-card">
                <div className="lab-quiz-head">
                  <span className="kind-badge">{question.kind}</span>
                  <span className="lab-quiz-index">{t('第')} {index + 1} {t('题')}</span>
                </div>
                <h3>{question.question}</h3>
                <textarea
                  value={answers[index] ?? ''}
                  onChange={(event) => {
                    setAnswers((current) => ({ ...current, [index]: event.target.value }))
                    setChecks((current) => {
                      if (!current[index]) return current
                      const next = { ...current }
                      delete next[index]
                      return next
                    })
                  }}
                  placeholder={t('先不看答案，用自己的话回答…')}
                  rows={3}
                />
                <div className="lab-quiz-actions">
                  <button type="button" className="text-button" onClick={() => void check(index)} disabled={!answers[index]?.trim() || checking === index}>
                    {checking === index ? t('检查中…') : t('检查')}
                  </button>
                  <button
                    type="button"
                    className="text-button muted"
                    onClick={() =>
                      setRevealed((current) => {
                        const next = new Set(current)
                        if (next.has(index)) next.delete(index)
                        else next.add(index)
                        return next
                      })
                    }
                  >
                    {revealed.has(index) ? t('收起答案') : t('显示答案')}
                  </button>
                </div>
                {checkResult ? (
                  <div className={`lab-quiz-check ${checkResult.verdict}`}>
                    {/* verdict 未知时 VERDICT_LABEL[...] 是 undefined，不能直接渲染；
                        缺失的字段也不能假设存在（旧格式可能没有 missing）。 */}
                    <strong>{t(VERDICT_LABEL[checkResult.verdict] ?? VERDICT_FALLBACK)}</strong>
                    {checkResult.feedback ? <p>{checkResult.feedback}</p> : null}
                    {Array.isArray(checkResult.missing) && checkResult.missing.length > 0 ? (
                      <span>{t('还缺：')}{checkResult.missing.join('、')}</span>
                    ) : null}
                  </div>
                ) : null}
                {revealed.has(index) ? (
                  <div className="lab-quiz-answer">
                    <p>{question.answer}</p>
                    {question.source ? <span>{t('依据：')}{question.source}</span> : null}
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
