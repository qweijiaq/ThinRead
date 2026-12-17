import { Button, TextArea } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { ChapterContent, ChatCitation, ChatMode, ChatTurn } from '../../shared/types.js'
import { onContentCurrent } from '../lib/content-events.js'
import { messageOf } from '../lib/errors.js'
import { t, useLocale } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { Markdown } from './Markdown.js'

interface ChatPanelProps {
  chapter: ChapterContent | null
  bookTitle: string
  seed?: { text: string; key: number; intent?: string } | null
  onJumpQuote(quote: string): void
  onSave(text: string): Promise<void>
}

interface Turn {
  role: 'user' | 'assistant'
  content: string
  citations?: ChatCitation[]
}

/**
 * 只存中文原文 key，**不要**在模块级调用 `t()`：模块常量在首次 import 时求值，
 * 之后切语言不会重算，会把整组建议永久钉在旧语言上（英文态取到的英文串再喂给 `t()` 也查不回来）。
 * 渲染与发送时各翻一次，保证按钮文案和真正发出去的提问是同一种语言。
 */
const ANSWER_SUGGESTIONS = ['这一章最重要的三个观点是什么？', '作者反对了什么？', '这些结论在什么条件下会失效？']
const SOCRATIC_SUGGESTIONS = ['我觉得这一章主要在讲……', '这一章最容易被误解的地方是什么？', '作者最反对哪种做法？']

/**
 * 存档里的一条 turn 是否可渲染。
 *
 * `content` 直接喂给 `<Markdown text={...}>`、`citations[].quote/verified` 直接参与渲染，
 * 字段缺失或类型不对会在渲染期抛错（白屏），而读取路径上的 `try` 只包住 `JSON.parse`。
 * 这里逐条筛掉非法条目，旧存档/被污染的 artifact 最多少显示几行，不会毁掉整个面板。
 */
function isValidTurn(value: unknown): value is Turn {
  if (!value || typeof value !== 'object') return false
  const turn = value as { role?: unknown; content?: unknown; citations?: unknown }
  if (turn.role !== 'user' && turn.role !== 'assistant') return false
  if (typeof turn.content !== 'string') return false
  if (turn.citations === undefined) return true
  if (!Array.isArray(turn.citations)) return false
  return turn.citations.every((citation: unknown) => {
    if (!citation || typeof citation !== 'object') return false
    const item = citation as { quote?: unknown; verified?: unknown }
    return typeof item.quote === 'string' && typeof item.verified === 'boolean'
  })
}

/** 渲染对话面板组件。 */
export function ChatPanel({ chapter, bookTitle, seed, onJumpQuote, onSave }: ChatPanelProps): JSX.Element {
  useLocale()
  const [mode, setMode] = useState<ChatMode>('answer')
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [streamingAnswer, setStreamingAnswer] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<number | null>(null)
  const [artifactId, setArtifactId] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const sessionRef = useRef(0)
  /** 上一次已追加过的 seed 标识，见下面填充 effect 的幂等说明。 */
  const appliedSeedRef = useRef<string | null>(null)

  useEffect(() => {
    sessionRef.current += 1
    setTurns([])
    setInput('')
    setError(null)
    setSaved(null)
    // 换章后上一章的 artifact 不再属于当前 scope，必须清掉，否则保存会覆盖上一章的存档。
    setArtifactId(null)
    setBusy(false)
    setStreamingAnswer('')
    if (!chapter) return
    let cancelled = false
    void bridge.getLabArtifact('chapter-chat', chapter.id).then((artifact) => {
      if (cancelled || !artifact) return
      try {
        const parsed = JSON.parse(artifact.content) as { turns?: unknown; mode?: ChatMode }
        // 存档可能是旧版本写的、或被外部导入污染：只做 `Array.isArray` 不够，
        // 渲染阶段（`turn.citations.map` / `<Markdown text={turn.content}>`）会直接抛错白屏，
        // 而下面这个 try 只包住 JSON.parse。逐条校验后再落进 state。
        const turns = Array.isArray(parsed.turns) ? parsed.turns.filter(isValidTurn) : []
        if (turns.length > 0) setTurns(turns)
        if (parsed.mode === 'answer' || parsed.mode === 'socratic') setMode(parsed.mode)
        setArtifactId(artifact.id)
      } catch {
        // 忽略旧格式。
      }
    }).catch((err: unknown) => {
      if (cancelled) return
      setError(`${t('加载已保存的对话失败')}：${err instanceof Error ? err.message : String(err)}`)
    })
    return () => {
      cancelled = true
    }
  }, [chapter?.id, refreshTick])

  useEffect(() => {
    const text = seed?.text.trim()
    if (!text) return
    // 追加式填充必须对同一个 seed 幂等：StrictMode 会双跑 effect，不加守卫会插两遍。
    const token = `${chapter?.id ?? ''}:${seed?.key ?? ''}`
    if (appliedSeedRef.current === token) return
    appliedSeedRef.current = token
    // 引用块标记只留一处：词条只放「请解释这段原文：」这句话本身，换行和 `> ` 都在这里拼，
    // 旧写法词条自带 `\n\n> `、模板又补一个 `> `，最终会得到 `> > 原文`。
    const quote = `> ${text.replace(/\n/g, '\n> ')}`
    const prompt = `${seed?.intent ?? t('请解释这段原文：')}\n\n${quote}\n\n`
    // 追加而不是覆盖：划词求助时用户可能已经写了一半的提问，直接 setInput 会静默吞掉草稿。
    setInput((current) => (current.trim() ? `${current.trimEnd()}\n\n${prompt}` : prompt))
  }, [seed?.key, seed?.text, seed?.intent, chapter?.id])

  useEffect(
    () =>
      onContentCurrent((detail) => {
        if (detail.tool === 'chapter-chat' && detail.scope === chapter?.id) setRefreshTick((value) => value + 1)
      }),
    [chapter?.id],
  )

  useEffect(() => {
    const node = scrollRef.current
    if (node) node.scrollTop = node.scrollHeight
    // `streamingAnswer` 必须在依赖里：流式输出时消息高度一直在长，只跟着 `turns`/`busy` 滚
    // 会停留在开头几行，用户得手动拖滚动条（这是本组件最主要的交互路径）。
  }, [turns, busy, streamingAnswer])

  /** 切换模式。 */
  async function switchMode(next: ChatMode): Promise<void> {
    if (next === mode || busy) return
    if (turns.length > 0) {
      // 两种模式共用「一章一份存档」，切换后新对话会覆盖旧记录。
      // 之前是直接清空，误点一次就不可逆地丢失整段对话，先让用户明确同意。
      const confirmed = await confirmDialog({
        title: t('切换问答模式'),
        message: t('切换模式会清空当前这一章的对话；在「问答」和「考考我」之间只有一份存档，新对话会覆盖旧记录。继续？'),
        confirmLabel: t('切换'),
        danger: true,
      })
      if (!confirmed) return
    }
    sessionRef.current += 1
    setMode(next)
    setTurns([])
    setSaved(null)
    setError(null)
    setBusy(false)
    setStreamingAnswer('')
    // 故意不立刻用空对话覆盖存档：用户切过去什么都没问就切回来时，旧记录应当还在。
    // 第一次新提问才会写档（saveTurns 走 update），届时覆盖的是同一份记录。
  }

  /** 保存对话轮次。 */
  function saveTurns(finalTurns: Turn[], chatMode: ChatMode): void {
    if (!chapter) return
    const content = JSON.stringify({ turns: finalTurns, mode: chatMode })
    const task = artifactId
      ? bridge.updateLabArtifact(artifactId, { title: t('章节问答'), content })
      : bridge
          .saveLabArtifact({
            tool: 'chapter-chat',
            scope: chapter.id,
            title: t('章节问答'),
            content,
            kind: 'chat',
          })
          .then((artifact) => {
            setArtifactId(artifact.id)
            return artifact
          })
    void task.catch((err: unknown) => {
      // 落库失败意味着整轮对话既没进数据库、界面上也看不出来，重新加载就没了；
      // 不能静默，同时把 artifactId 清掉，让下一次保存走新建而不是继续 update 一个已失效的 id。
      setArtifactId(null)
      setError(`${t('对话保存失败')}：${messageOf(err)}`)
    })
  }

  /** 发送用户问题并请求当前章节的对话回复。 */
  async function ask(question: string): Promise<void> {
    if (!chapter || busy) return
    const text = question.trim()
    if (!text) return
    setError(null)
    setSaved(null)
    const history: ChatTurn[] = turns.map((turn) => ({ role: turn.role, content: turn.content }))
    const session = sessionRef.current
    setTurns((current) => [...current, { role: 'user', content: text }])
    setInput('')
    setBusy(true)
    setStreamingAnswer('')
    try {
      const result = await bridge.askChapterStream(chapter.id, text, history, mode, (delta) => {
        if (session === sessionRef.current) setStreamingAnswer(delta)
      })
      if (session === sessionRef.current) {
        const finalTurns: Turn[] = [
          ...turns,
          { role: 'user', content: text },
          { role: 'assistant', content: result.answer, citations: result.citations },
        ]
        setTurns(finalTurns)
        saveTurns(finalTurns, mode)
      }
    } catch (err) {
      if (session === sessionRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      // 会话已经失效（换章 / 换模式）时不能再动 busy，否则会把新请求的 busy 提前解开。
      if (session === sessionRef.current) {
        setStreamingAnswer('')
        setBusy(false)
      }
    }
  }

  /** 重新生成最后一轮助手回复。 */
  async function regenerateLast(): Promise<void> {
    if (!chapter || busy) return
    let lastUser = -1
    for (let index = turns.length - 1; index >= 0; index--) {
      if (turns[index]?.role === 'user') {
        lastUser = index
        break
      }
    }
    if (lastUser < 0) return
    const question = turns[lastUser]!.content
    const before = turns.slice(0, lastUser)
    const history: ChatTurn[] = before.map((turn) => ({ role: turn.role, content: turn.content }))
    const session = ++sessionRef.current
    setBusy(true)
    setError(null)
    // 重新生成后 index 不变，但内容已经是新的：不清掉「已存为笔记」，
    // 用户就没法把重写过的答案存进笔记（按钮会一直 disabled）。
    setSaved(null)
    setStreamingAnswer('')
    try {
      const result = await bridge.askChapterStream(chapter.id, question, history, mode, (delta) => {
        if (session === sessionRef.current) setStreamingAnswer(delta)
      })
      if (session !== sessionRef.current) return
      const finalTurns: Turn[] = [
        ...before,
        { role: 'user', content: question },
        { role: 'assistant', content: result.answer, citations: result.citations },
      ]
      setTurns(finalTurns)
      saveTurns(finalTurns, mode)
    } catch (err) {
      if (session === sessionRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (session === sessionRef.current) {
        setStreamingAnswer('')
        setBusy(false)
      }
    }
  }

  /** 保存当前编辑的对话轮次。 */
  async function save(index: number, turn: Turn): Promise<void> {
    const citations = turn.citations?.length
      ? `\n\n${t('原文依据：')}\n${turn.citations.map((item) => `“${item.quote}”`).join('\n')}`
      : ''
    try {
      await onSave(`${turn.content}${citations}`)
      setSaved(index)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="qa-panel">
      <div className="qa-head">
        <div>
          <h2>{t('问这一章')}</h2>
          <p>{bookTitle ? `${bookTitle} · ` : ''}{chapter?.title ?? t('选择一章开始')}</p>
        </div>
        <div className="qa-modes" role="group" aria-label={t('问答模式')}>
          <Button type="button" className={mode === 'answer' ? 'active' : ''} aria-pressed={mode === 'answer'} onClick={() => void switchMode('answer')} disabled={busy}>
            {t('问答')}
          </Button>
          <Button type="button" className={mode === 'socratic' ? 'active' : ''} aria-pressed={mode === 'socratic'} onClick={() => void switchMode('socratic')} disabled={busy}>
            {t('考考我')}
          </Button>
        </div>
      </div>
      <p className="qa-hint">
        {mode === 'answer'
          ? t('只根据当前章节回答，每条回答尽量给出原文依据。')
          : t('不直接给答案：先问你怎么想，再顺着你的回答追问。')}
      </p>

      <div className="qa-messages" ref={scrollRef}>
        {turns.length === 0 ? (
          <div className="qa-empty">
            <p>{mode === 'answer' ? t('读到哪里卡住了，就直接问。') : t('试着把这一章讲清楚，看看会被问到哪里。')}</p>
            <div className="qa-suggestions">
              {(mode === 'socratic' ? SOCRATIC_SUGGESTIONS : ANSWER_SUGGESTIONS).map((suggestion) => (
                <Button key={suggestion} type="button" onClick={() => void ask(t(suggestion))} disabled={!chapter || busy}>
                  {t(suggestion)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        {turns.map((turn, index) => (
          <div key={index} className={`qa-turn ${turn.role}`}>
            <span className="qa-role">{turn.role === 'user' ? t('我') : mode === 'socratic' ? t('教练') : t('页边')}</span>
            <div className="qa-bubble">
              {turn.role === 'assistant' ? <Markdown text={turn.content} /> : <p>{turn.content}</p>}
              {turn.citations && turn.citations.length > 0 ? (
                <div className="qa-citations">
                  {turn.citations.map((citation, citationIndex) => (
                    <Button
                      key={citationIndex}
                      type="button"
                      className="qa-citation"
                      onClick={() => onJumpQuote(citation.quote)}
                      title={t('回到原文')}
                    >
                      <span className={`qa-verify ${citation.verified ? 'ok' : 'warn'}`}>
                        {citation.verified ? t('原文') : t('待核对')}
                      </span>
                      “{citation.quote}”
                    </Button>
                  ))}
                </div>
              ) : turn.role === 'assistant' ? (
                <p className="qa-no-citation">{t('这一轮没有给出原文依据。')}</p>
              ) : null}
              {turn.role === 'assistant' ? (
                <div className="qa-turn-actions">
                  <Button
                    type="button"
                    className="text-button muted"
                    onClick={() => void save(index, turn)}
                    disabled={saved === index}
                  >
                    {saved === index ? t('已存为笔记') : t('存为笔记')}
                  </Button>
                  {index === turns.length - 1 ? (
                    <Button type="button" className="text-button" onClick={() => void regenerateLast()} disabled={busy}>
                      {t('重新生成')}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ))}
        {busy ? (
          <div className="qa-turn assistant">
            <span className="qa-role">{mode === 'socratic' ? t('教练') : t('页边')}</span>
            <div className={`qa-bubble${streamingAnswer ? ' is-streaming' : ' qa-thinking'}`}>
              {streamingAnswer ? <Markdown text={streamingAnswer} /> : <span className="spinner" />}
              {streamingAnswer ? null : t('正在读这一章…')}
            </div>
          </div>
        ) : null}
      </div>

      {error ? <div className="inline-error" role="alert">{error}</div> : null}

      <div className="qa-input-row">
        <TextArea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void ask(input)
            }
          }}
          placeholder={mode === 'socratic' ? t('写下你的理解，教练会接着问…') : t('问这一章的任何问题…')}
          rows={2}
          disabled={!chapter || busy}
        />
        <Button type="button" className="primary-button small" onClick={() => void ask(input)} disabled={!chapter || busy || !input.trim()}>
          {t('发送')}
        </Button>
      </div>
    </div>
  )
}
