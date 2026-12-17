import { Button, TextArea } from './Controls.js'
import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { LabAnswerCheck, LabArtifact, LabQuiz as LabQuizData, SettingsView } from '../../shared/types.js'
import { PROVIDER_PRESETS } from '../../shared/types.js'
import { collectStepUsage, diffStepUsage, receiptText, type StepUsage } from '../lib/ai-cost.js'
import { requestOpenSettings } from '../lib/app-events.js'
import { onContentCurrent } from '../lib/content-events.js'
import { GenerationPreflight } from './GenerationPreflight.js'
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

/**
 * 出题与批改的 trace step 名（见 electron/ipc.ts 的 `lab:quiz` / `lab:quiz-check`）。
 *
 * `collectStepUsage` 的匹配规则是「全等 或 `前缀:` 开头」，所以 `lab-quiz`
 * **匹配不到** `lab-quiz-check`：只传前者会把每次「检查」的调用漏掉，
 * 花费回执的金额与调用数系统性偏低。
 */
const RECEIPT_STEPS = ['lab-quiz', 'lab-quiz-check']

/** 作为文本返回。 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 作为判定结果返回。 */
function asVerdict(value: unknown): LabAnswerCheck['verdict'] {
  return value === 'good' || value === 'partial' || value === 'off' ? value : 'off'
}

/** 规范化检查。 */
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

/** 渲染实验台测验组件。 */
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
  const [settings, setSettings] = useState<SettingsView | null>(null)
  /** 本章正文字数：预检弹窗的 token 估算要用真实的输入规模，而不是 0。 */
  const [chapterChars, setChapterChars] = useState(0)
  /** 出题前的付费确认；非空即弹窗打开。 */
  const [preflightOpen, setPreflightOpen] = useState(false)
  const [receipt, setReceipt] = useState<string | null>(null)
  const [settingsTick, setSettingsTick] = useState(0)
  /** 出题/批改前的用量快照：回执 = 现在 - 它（state 只用于展示，值放 ref 避免多余重渲染）。 */
  const baselineRef = useRef<StepUsage | null>(null)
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
    void bridge
      .getSettings()
      .then((value) => {
        if (!cancelled) setSettings(value)
      })
      .catch(() => {
        // 取不到设置时按「未配置价格」处理，确认弹窗仍会弹出并显示「无法估算」。
        if (!cancelled) setSettings(null)
      })
    return () => {
      cancelled = true
    }
  }, [settingsTick])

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
    void bridge.getChapter(chapterId).then((chapter) => {
      if (cancelled) return
      // 预检弹窗的 token 估算要用本章真实规模：出题实际读的是原文 + 读薄稿 + 卡片。
      const text = chapter.translatedText ?? chapter.text ?? ''
      setChapterChars(Number.isFinite(text.length) ? text.length : 0)
    }).catch(() => {
      // 取不到正文时按 0 处理：预检会显示 1.8k 固定 prompt 的最低估算，不会跳过确认。
      if (!cancelled) setChapterChars(0)
    })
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

  /** 持久化数据。 */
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

  /** 生成内容。 */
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
      void refreshReceipt()
    } catch (err) {
      if (chapterIdRef.current === scope) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 会话花费回执：出题与批改都算进本次结果（`RECEIPT_STEPS`）。
   * 只做差集，不臆造金额；读不到用量时保持上一条。
   */
  async function refreshReceipt(): Promise<void> {
    // 基线未落时不出回执：`?? 0` 会把「今天全部 lab-quiz 用量」算成这一次的花费。
    const baseline = baselineRef.current
    if (!baseline) return
    try {
      const summary = await bridge.getAiUsage(1)
      const after = collectStepUsage(summary, RECEIPT_STEPS)
      const delta = diffStepUsage(baseline, after)
      const text = receiptText(delta, summary.totalUnpricedCalls === 0 || delta.cost > 0)
      if (text) setReceipt(text)
    } catch {
      // 用量读不到 = 没有数据，不弹错误。
    }
  }

  /** 点「开始出题」/「重新生成」的统一入口：先预检（演示模式跳过），确认后才真正调用模型。 */
  function requestGenerate(): void {
    if (busy) return
    if (settings?.demo) {
      void generate()
      return
    }
    void bridge
      .getAiUsage(1)
      .then((summary) => {
        baselineRef.current = collectStepUsage(summary, RECEIPT_STEPS)
      })
      .catch(() => undefined)
      .finally(() => setPreflightOpen(true))
  }

  /** 提交并校验指定题目的测验答案。 */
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
      void refreshReceipt()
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
        <Button type="button" className="primary-button small" onClick={requestGenerate} disabled={busy}>
          {busy ? t('出题中…') : quiz ? t('重新生成') : t('开始出题')}
        </Button>
        {busy ? (
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => {
              void bridge.cancelLab().catch((err: unknown) => {
                setError(`${t('取消出题失败')}：${err instanceof Error ? err.message : String(err)}`)
              })
            }}
          >
            {t('取消')}
          </Button>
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
      {receipt ? (
        <p className="field-hint" role="status" aria-live="polite">
          {receipt}
        </p>
      ) : null}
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
                <TextArea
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
                  <Button type="button" className="text-button" onClick={() => void check(index)} disabled={!answers[index]?.trim() || checking === index}>
                    {checking === index ? t('检查中…') : t('检查')}
                  </Button>
                  <Button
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
                  </Button>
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
      <GenerationPreflight
        open={preflightOpen}
        heading={t('开始出题？')}
        title={t('会根据这一章的原文、读薄稿和卡片生成 5 道问题。')}
        chars={chapterChars}
        model={settings?.labModel || settings?.model || t('未配置模型')}
        provider={
          settings
            ? PROVIDER_PRESETS.find((item) => item.id === settings.provider)?.label ?? settings.provider
            : ''
        }
        pricing={settings?.labModel || settings?.model ? settings.aiPricing[settings.labModel || settings.model] : undefined}
        showDontAsk={false}
        notice={
          <p>
            {t('出题会读取本章原文与读薄稿；每次「检查」回答也会再调用一次模型。费用按本组题目的累计调用计。')}
          </p>
        }
        confirmLabel={t('开始生成')}
        onConfirm={() => {
          setPreflightOpen(false)
          void generate()
        }}
        onCancel={() => setPreflightOpen(false)}
        onOpenSettings={() => {
          setPreflightOpen(false)
          setSettingsTick((value) => value + 1)
          requestOpenSettings({ focus: 'models' })
        }}
      />
    </div>
  )
}
