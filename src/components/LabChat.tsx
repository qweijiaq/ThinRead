import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { ChatTurn, LabToolId } from '../../shared/types.js'
import { t } from '../lib/i18n.js'
import { loadLabArtifact, saveLabArtifact } from '../lib/lab-artifacts.js'
import { onContentCurrent } from '../lib/content-events.js'
import { labChatScope } from '../lib/lab-scope.js'
import { Markdown } from './Markdown.js'

interface LabChatProps {
  tool: LabToolId
  bookIds: string[]
  chapterId: string
}

interface Turn {
  role: 'user' | 'assistant'
  content: string
}

const SUGGESTIONS: Partial<Record<LabToolId, string[]>> = {
  'library-research': [t('我读过的书里，关于习惯有哪些不同看法？'), t('哪些书对「意志力」的解释互相矛盾？')],
  'author-roundtable': [t('作者会怎么反驳「靠意志力就能改变」？'), t('两位作者最大的分歧是什么？')],
  'devils-advocate': [t('请挑战这一章最核心的主张。'), t('如果作者错了，最可能错在哪里？')],
  'book-club': [t('请三位读者聊聊这一章最值得实践的一点。'), t('怀疑者会质疑什么？')],
}

function plain(value: string): string {
  return value
    .replace(/[#>*_`~]/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function LabChat({ tool, bookIds, chapterId }: LabChatProps): JSX.Element {
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [streamingAnswer, setStreamingAnswer] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [speaking, setSpeaking] = useState<number | null>(null)
  const [artifactId, setArtifactId] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const sessionRef = useRef(0)
  const turnsRef = useRef<Turn[]>([])
  turnsRef.current = turns

  const scope = labChatScope(tool, bookIds, chapterId)

  useEffect(() => {
    sessionRef.current += 1
    let cancelled = false
    setTurns([])
    turnsRef.current = []
    setArtifactId(null)
    setError(null)
    setBusy(false)
    setStreamingAnswer('')
    void loadLabArtifact(tool, scope)
      .then((artifact) => {
        if (cancelled || !artifact) return
        let stored: Turn[] | null = null
        try {
          const parsed = JSON.parse(artifact.content) as { turns?: unknown }
          if (Array.isArray(parsed?.turns)) stored = parsed.turns as Turn[]
        } catch {
          // 旧格式无法解析：按空对话处理，但仍关联到这条 artifact，避免重复新建。
        }
        if (stored) setTurns(stored)
        setArtifactId(artifact.id)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(`${t('加载已保存的对话失败')}：${err instanceof Error ? err.message : String(err)}`)
      })
    return () => {
      cancelled = true
    }
  }, [tool, scope, refreshTick])

  useEffect(
    () =>
      onContentCurrent((detail) => {
        if (detail.tool === tool && detail.scope === scope) setRefreshTick((value) => value + 1)
      }),
    [tool, scope],
  )

  function clearChat(): void {
    // 让在途请求失效并取消它，否则答案返回时会把刚清空的对话整段写回来。
    sessionRef.current += 1
    if (busy) void bridge.cancelLab().catch(() => undefined)
    setBusy(false)
    setTurns([])
    turnsRef.current = []
    setInput('')
    setError(null)
    setSpeaking(null)
    setArtifactId(null)
    setStreamingAnswer('')
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    void saveLabArtifact(tool, t('对话'), JSON.stringify({ turns: [] }), { sourceKey: scope }, scope)
      .then((artifact) => setArtifactId(artifact.id))
      .catch(() => undefined)
  }

  function saveTurns(finalTurns: Turn[]): void {
    const content = JSON.stringify({ turns: finalTurns })
    const task = artifactId
      ? bridge.updateLabArtifact(artifactId, { title: t('对话'), content })
      : saveLabArtifact(tool, t('对话'), content, { sourceKey: scope }, scope).then((artifact) => {
          setArtifactId(artifact.id)
          return artifact
        })
    void task.catch(() => undefined)
  }

  useEffect(() => {
    const node = scrollRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [turns, busy, streamingAnswer])

  function request(question: string) {
    const usesChapter = tool === 'devils-advocate' || tool === 'book-club'
    const usesBooks = tool === 'author-roundtable'
    return {
      tool,
      bookIds: usesBooks && bookIds.length > 0 ? bookIds : undefined,
      chapterId: usesChapter ? chapterId || undefined : undefined,
      question,
    }
  }

  async function ask(question: string): Promise<void> {
    const text = question.trim()
    if (!text || busy) return
    const history: ChatTurn[] = turns.map((turn) => ({ role: turn.role, content: turn.content }))
    const session = sessionRef.current
    setTurns((current) => [...current, { role: 'user', content: text }])
    setInput('')
    setBusy(true)
    setError(null)
    setStreamingAnswer('')
    try {
      const answer = await bridge.labChatStream(request(text), history, (delta) => {
        if (session === sessionRef.current) setStreamingAnswer(delta)
      })
      if (session !== sessionRef.current) return
      const latest = turnsRef.current
      const last = latest[latest.length - 1]
      const base: Turn[] =
        last && last.role === 'user' && last.content === text ? latest : [...latest, { role: 'user', content: text }]
      const finalTurns: Turn[] = [...base, { role: 'assistant', content: answer.answer }]
      setTurns(finalTurns)
      saveTurns(finalTurns)
    } catch (err) {
      if (session === sessionRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (session === sessionRef.current) {
        setStreamingAnswer('')
        setBusy(false)
      }
    }
  }

  async function regenerateLast(): Promise<void> {
    if (busy) return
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
    setStreamingAnswer('')
    try {
      const answer = await bridge.labChatStream(request(question), history, (delta) => {
        if (session === sessionRef.current) setStreamingAnswer(delta)
      })
      if (session !== sessionRef.current) return
      const finalTurns: Turn[] = [
        ...before,
        { role: 'user', content: question },
        { role: 'assistant', content: answer.answer },
      ]
      setTurns(finalTurns)
      saveTurns(finalTurns)
    } catch (err) {
      if (session === sessionRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (session === sessionRef.current) {
        setStreamingAnswer('')
        setBusy(false)
      }
    }
  }

  function speak(index: number, text: string): void {
    if (!('speechSynthesis' in window)) return
    if (speaking === index) {
      window.speechSynthesis.cancel()
      setSpeaking(null)
      return
    }
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(plain(text).slice(0, 1200))
    utterance.lang = 'zh-CN'
    utterance.rate = 1
    utterance.onend = () => setSpeaking((current) => (current === index ? null : current))
    window.speechSynthesis.speak(utterance)
    setSpeaking(index)
  }

  useEffect(() => {
    return () => {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    }
  }, [])

  return (
    <div className="lab-chat">
      {turns.length > 0 ? (
        <div className="lab-chat-toolbar">
          <button type="button" className="text-button muted" onClick={clearChat}>
            {t('新对话')}
          </button>
        </div>
      ) : null}
      <div className="lab-chat-messages" ref={scrollRef}>
        {turns.length === 0 ? (
          <div className="lab-chat-empty">
            <p>{t('从一句话开始。AI 会基于你选中的书和笔记回答。')}</p>
            <div className="qa-suggestions">
              {(SUGGESTIONS[tool] ?? [t('我该从哪里开始？')]).map((suggestion) => (
                <button key={suggestion} type="button" onClick={() => void ask(suggestion)} disabled={busy}>
                  {t(suggestion)}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {turns.map((turn, index) => (
          <div key={index} className={`lab-chat-turn ${turn.role}`}>
            <span className="lab-chat-role">{turn.role === 'user' ? t('我') : t('页边')}</span>
            <div className="lab-chat-bubble">
              {turn.role === 'assistant' ? <Markdown text={turn.content} /> : <p>{turn.content}</p>}
              {turn.role === 'assistant' ? (
                <div className="lab-chat-actions">
                  <button type="button" className="text-button muted" onClick={() => speak(index, turn.content)}>
                    {speaking === index ? t('停止朗读') : t('朗读')}
                  </button>
                  {index === turns.length - 1 ? (
                    <button type="button" className="text-button" onClick={() => void regenerateLast()} disabled={busy}>
                      {t('重新生成')}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ))}
        {busy ? (
          <div className="lab-chat-turn assistant">
            <span className="lab-chat-role">{t('页边')}</span>
            <div className={`lab-chat-bubble${streamingAnswer ? '' : ' lab-chat-thinking'}`}>
              {streamingAnswer ? <Markdown text={streamingAnswer} /> : <span className="spinner" />}
              {streamingAnswer ? null : t('正在整理…')}
              <button type="button" className="text-button lab-chat-cancel" onClick={() => void bridge.cancelLab()}>
                {t('取消')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      <div className="lab-chat-input">
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void ask(input)
            }
          }}
          rows={2}
          placeholder={t('继续追问…')}
        />
        <button type="button" className="primary-button small" onClick={() => void ask(input)} disabled={!input.trim() || busy}>
          {t('发送')}
        </button>
      </div>
    </div>
  )
}
