import { Button, TextArea } from './Controls.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { ChatTurn, LabToolId, SettingsView } from '../../shared/types.js'
import { t } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import {
  collectStepUsage,
  diffStepUsage,
  receiptText,
  type StepUsage,
} from '../lib/ai-cost.js'
import { PROVIDER_PRESETS } from '../../shared/types.js'
import { loadLabArtifact, saveLabArtifact } from '../lib/lab-artifacts.js'
import { requestOpenSettings } from '../lib/app-events.js'
import { onContentCurrent } from '../lib/content-events.js'
import { labChatScope } from '../lib/lab-scope.js'
import { GenerationPreflight } from './GenerationPreflight.js'
import { Markdown } from './Markdown.js'

interface LabChatProps {
  tool: LabToolId
  bookIds: string[]
  chapterId: string
}

interface Turn {
  /**
   * 稳定 id（#219）。原来用数组下标当 key、`speaking` 也存下标：`regenerateLast` 会截断/替换
   * 尾部 turns，下标语义随之漂移，可能朗读到另一条消息、「停止朗读」停不掉当前 utterance，
   * Markdown 子树被复用还会残留上一条的渲染状态。
   *
   * 不用 `crypto.randomUUID()`：它要求安全上下文，且这里只需要「本次会话内唯一」。
   */
  id: string
  role: 'user' | 'assistant'
  content: string
}

let turnSeq = 0

/** 生成当前会话内唯一的一轮对话 ID。 */
function newTurnId(): string {
  turnSeq += 1
  return `turn-${Date.now().toString(36)}-${turnSeq}`
}

/**
 * 存档里的 turns 来自本地 SQLite（旧版本写入、同步、手改都可能），
 * 只接受 `role` 合法且 `content` 是字符串的行，并补上缺失的 id。
 */
function toTurns(value: unknown): Turn[] | null {
  if (!Array.isArray(value)) return null
  const turns: Turn[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as { id?: unknown; role?: unknown; content?: unknown }
    if (row.role !== 'user' && row.role !== 'assistant') continue
    if (typeof row.content !== 'string') continue
    turns.push({
      id: typeof row.id === 'string' && row.id ? row.id : newTurnId(),
      role: row.role,
      content: row.content,
    })
  }
  return turns
}

/**
 * 只存中文原文 key（#215）：模块级 `t()` 在 import 时求值一次就固化，运行期切语言后
 * 界面会残留启动时那种语言的建议语；渲染处再 `t(suggestion)` 又会翻译第二遍。
 * 唯一一次翻译留给渲染 —— `t(SUGGESTIONS[tool] ?? [t('我该从哪里开始？')])`。
 */
const SUGGESTIONS: Partial<Record<LabToolId, string[]>> = {
  'library-research': ['我读过的书里，关于习惯有哪些不同看法？', '哪些书对「意志力」的解释互相矛盾？'],
  'author-roundtable': ['作者会怎么反驳「靠意志力就能改变」？', '两位作者最大的分歧是什么？'],
  'devils-advocate': ['请挑战这一章最核心的主张。', '如果作者错了，最可能错在哪里？'],
  'book-club': ['请三位读者聊聊这一章最值得实践的一点。', '怀疑者会质疑什么？'],
}

/** 去掉 Markdown 标记，返回纯文本内容。 */
function plain(value: string): string {
  return value
    .replace(/[#>*_`~]/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 渲染实验台对话组件。 */
export function LabChat({ tool, bookIds, chapterId }: LabChatProps): JSX.Element {
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [streamingAnswer, setStreamingAnswer] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [speaking, setSpeaking] = useState<string | null>(null)
  const [artifactId, setArtifactId] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [settings, setSettings] = useState<SettingsView | null>(null)
  /** 首条消息前的会话预算确认；非空即弹窗打开。 */
  const [pendingAsk, setPendingAsk] = useState<{ text: string; chars: number } | null>(null)
  const [receipt, setReceipt] = useState<string | null>(null)
  const [settingsTick, setSettingsTick] = useState(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const sessionRef = useRef(0)
  const turnsRef = useRef<Turn[]>([])
  /** 本次会话已确认过付费（首条消息确认一次，之后同一会话不再打扰）。 */
  const confirmedRef = useRef(false)
  /** 会话起点当天的用量快照：回执用它和「现在」作差，得到本次会话跑了多少。 */
  const baselineRef = useRef<StepUsage | null>(null)
  /** 在途请求标记：`busy` 是渲染期快照，事件订阅与卸载 cleanup 里读到的必须是实时值。 */
  const busyRef = useRef(false)
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步。
  useEffect(() => {
    turnsRef.current = turns
    busyRef.current = busy
  })

  const scope = labChatScope(tool, bookIds, chapterId)

  /**
   * 会话预算确认需要模型名、服务商和单价，进来先取一次；换了设置再取一次
   * （`settingsTick` 由确认弹窗里的「打开模型设置」触发，关窗后不会自动刷新）。
   */
  useEffect(() => {
    let cancelled = false
    void bridge
      .getSettings()
      .then((value) => {
        if (!cancelled) setSettings(value)
      })
      .catch(() => {
        // 取不到设置时按「未配置价格」处理：确认弹窗会显示「无法估算」，不会静默跳过确认。
        if (!cancelled) setSettings(null)
      })
    return () => {
      cancelled = true
    }
  }, [settingsTick])

  /** 会话起点用量快照：只取一次（每次挂载），之后的回执都是相对它作差。 */
  useEffect(() => {
    let cancelled = false
    void bridge
      .getAiUsage(1)
      .then((summary) => {
        if (!cancelled && !baselineRef.current) baselineRef.current = collectStepUsage(summary, ['lab-chat'])
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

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
          stored = toTurns(parsed?.turns)
        } catch {
          // 旧格式无法解析：按空对话处理，但仍关联到这条 artifact，避免重复新建。
        }
        if (stored) {
          setTurns(stored)
          turnsRef.current = stored
        }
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
        // 流式回答进行中不刷新（#216）：reload effect 第一行就是 `setTurns([])`，等待答案时
        // 外部只要对同一 tool+scope 发一次「查看当前」，可见对话会被清空、异步载回的是**不含
        // 本轮问答**的旧记录，再叠加 `ask` 返回时的 `setTurns(finalTurns)`，会话顺序就乱了。
        if (detail.tool !== tool || detail.scope !== scope) return
        if (busyRef.current) return
        setRefreshTick((value) => value + 1)
      }),
    [tool, scope],
  )

  /** 清空对话。 */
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
    // 新对话 = 新的会话预算：回执清空，下一句重新走一次确认。
    setReceipt(null)
    confirmedRef.current = false
    void bridge
      .getAiUsage(1)
      .then((summary) => {
        baselineRef.current = collectStepUsage(summary, ['lab-chat'])
      })
      .catch(() => undefined)
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    void saveLabArtifact(tool, t('对话'), JSON.stringify({ turns: [] }), { sourceKey: scope }, scope)
      .then((artifact) => setArtifactId(artifact.id))
      // 清空也要落库（否则下次打开又把旧对话读回来），失败同样不能静默。
      .catch((err: unknown) => setError(`${t('对话保存失败')}：${messageOf(err)}`))
  }

  /**
   * 写回整段对话。失败必须可见（#217）：`artifactId` 为 null 且 `saveLabArtifact` 抛错时，
   * 界面上看起来「对话已记录」，实际整段会话没落库——本地优先应用里这属于静默丢数据。
   */
  function saveTurns(finalTurns: Turn[]): void {
    const content = JSON.stringify({ turns: finalTurns })
    const task = artifactId
      ? bridge.updateLabArtifact(artifactId, { title: t('对话'), content })
      : saveLabArtifact(tool, t('对话'), content, { sourceKey: scope }, scope).then((artifact) => {
          setArtifactId(artifact.id)
          return artifact
        })
    void task.catch((err: unknown) => setError(`${t('对话保存失败')}：${messageOf(err)}`))
  }

  useEffect(() => {
    const node = scrollRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [turns, busy, streamingAnswer])

  /** 为指定实验工具构造上下文并发起流式对话请求。 */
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

  const chatModel = settings?.labModel || settings?.model || ''
  const chatPricing = chatModel ? settings?.aiPricing?.[chatModel] : undefined
  const providerLabel = settings
    ? PROVIDER_PRESETS.find((item) => item.id === settings.provider)?.label ?? settings.provider
    : ''

  /**
   * 发消息的统一入口：首条消息前弹一次会话预算确认。
   *
   * 聊天按会话累计计费，没法像单章读薄那样事先算出总额，所以确认只做一次
   * （`confirmedRef`），并明确写成「本次对话预计用到 X 模型，按会话累计计费」，
   * 免得用户以为是按条计价的固定值。演示模式与已确认的会话直接放行。
   */
  function submit(question: string): void {
    const text = question.trim()
    if (!text || busy) return
    if (!settings?.demo && !confirmedRef.current) {
      setPendingAsk({ text, chars: text.length })
      return
    }
    void ask(text)
  }

  /**
   * 会话进行中刷新回执：与挂载时的用量快照作差。失败保持上一条，不把回执清空吓人。
   *
   * 基线还没落（挂载时的 `getAiUsage` 未返回，或上次读取失败）时**不出回执**：
   * 原来 `baselineRef.current ?? 0` 会把「今天全部 lab-chat 用量」当成这一次会话的花费，
   * 报一个明显虚高的数字。宁可不显示，也不能给错账。
   */
  async function refreshReceipt(): Promise<void> {
    const baseline = baselineRef.current
    if (!baseline) return
    try {
      const summary = await bridge.getAiUsage(1)
      const after = collectStepUsage(summary, ['lab-chat'])
      const delta = diffStepUsage(baseline, after)
      const text = receiptText(delta, summary.totalUnpricedCalls === 0 || delta.cost > 0)
      if (text) setReceipt(text)
    } catch {
      // 用量读不到时不显示回执（`四、成本` 明确要求失败要可见，但这里是「没有数据」而非错误）。
    }
  }

  /** 校验问题后向实验台助手提问。 */
  async function ask(question: string): Promise<void> {
    const text = question.trim()
    if (!text || busy) return
    const history: ChatTurn[] = turns.map((turn) => ({ role: turn.role, content: turn.content }))
    const session = sessionRef.current
    const userTurn: Turn = { id: newTurnId(), role: 'user', content: text }
    setTurns((current) => [...current, userTurn])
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
      const base: Turn[] = last && last.role === 'user' && last.content === text ? latest : [...latest, userTurn]
      const finalTurns: Turn[] = [...base, { id: newTurnId(), role: 'assistant', content: answer.answer }]
      setTurns(finalTurns)
      saveTurns(finalTurns)
      void refreshReceipt()
    } catch (err) {
      if (session === sessionRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (session === sessionRef.current) {
        setStreamingAnswer('')
        setBusy(false)
      }
    }
  }

  /** 重新请求最后一轮实验台回答。 */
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
    // 复用原来那条 user turn（连同 id）：重新生成不该让它的 key 变一次、把整棵气泡重挂载。
    const userTurn = turns[lastUser]!
    const question = userTurn.content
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
        userTurn,
        { id: newTurnId(), role: 'assistant', content: answer.answer },
      ]
      setTurns(finalTurns)
      saveTurns(finalTurns)
      void refreshReceipt()
    } catch (err) {
      if (session === sessionRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (session === sessionRef.current) {
        setStreamingAnswer('')
        setBusy(false)
      }
    }
  }

  /** 使用浏览器语音合成朗读指定轮次的回答。 */
  function speak(turnId: string, text: string): void {
    if (!('speechSynthesis' in window)) return
    if (speaking === turnId) {
      window.speechSynthesis.cancel()
      setSpeaking(null)
      return
    }
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(plain(text).slice(0, 1200))
    utterance.lang = 'zh-CN'
    utterance.rate = 1
    utterance.onend = () => setSpeaking((current) => (current === turnId ? null : current))
    window.speechSynthesis.speak(utterance)
    setSpeaking(turnId)
  }

  useEffect(() => {
    return () => {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel()
      // 卸载时只停语音是不够的（#218）：路由切走/关闭面板后 `labChatStream` 仍在远端跑完并
      // 计费（AI 成本与并发限额是本项目的关注点），回调还会写已卸载组件的 state。
      // 只在这确实有一次在途请求时取消，避免误取消同会话里别的 Lab 请求。
      if (!busyRef.current) return
      sessionRef.current += 1
      void bridge.cancelLab().catch(() => undefined)
    }
  }, [])

  return (
    <div className="lab-chat">
      {turns.length > 0 ? (
        <div className="lab-chat-toolbar">
          <Button type="button" className="text-button muted" onClick={clearChat}>
            {t('新对话')}
          </Button>
        </div>
      ) : null}
      <div className="lab-chat-messages" ref={scrollRef}>
        {turns.length === 0 ? (
          <div className="lab-chat-empty">
            <p>{t('从一句话开始。AI 会基于你选中的书和笔记回答。')}</p>
            <div className="qa-suggestions">
              {(SUGGESTIONS[tool] ?? [t('我该从哪里开始？')]).map((suggestion) => (
                // 常量里存中文原文，这里翻译**唯一一次**：按钮文案与真正发出去的提问用同一份译文
                // （模型侧收到的仍是当前界面语言，而不是中文原文）。
                <Button key={suggestion} type="button" onClick={() => submit(t(suggestion))} disabled={busy}>
                  {t(suggestion)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        {turns.map((turn, index) => (
          <div key={turn.id} className={`lab-chat-turn ${turn.role}`}>
            <span className="lab-chat-role">{turn.role === 'user' ? t('我') : t('页边')}</span>
            <div className="lab-chat-bubble">
              {turn.role === 'assistant' ? <Markdown text={turn.content} /> : <p>{turn.content}</p>}
              {turn.role === 'assistant' ? (
                <div className="lab-chat-actions">
                  <Button type="button" className="text-button muted" onClick={() => speak(turn.id, turn.content)}>
                    {speaking === turn.id ? t('停止朗读') : t('朗读')}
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
          <div className="lab-chat-turn assistant">
            <span className="lab-chat-role">{t('页边')}</span>
            <div className={`lab-chat-bubble${streamingAnswer ? ' is-streaming' : ' lab-chat-thinking'}`}>
              {streamingAnswer ? <Markdown text={streamingAnswer} /> : <span className="spinner" />}
              {streamingAnswer ? null : t('正在整理…')}
              <Button type="button" className="text-button lab-chat-cancel" onClick={() => void bridge.cancelLab()}>
                {t('取消')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {receipt ? (
        <p className="field-hint" role="status" aria-live="polite">
          {receipt}
        </p>
      ) : null}
      <div className="lab-chat-input">
        <TextArea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submit(input)
            }
          }}
          rows={2}
          placeholder={t('继续追问…')}
        />
        <Button type="button" className="primary-button small" onClick={() => submit(input)} disabled={!input.trim() || busy}>
          {t('发送')}
        </Button>
      </div>
      <GenerationPreflight
        open={Boolean(pendingAsk)}
        heading={t('开始这段对话？')}
        title={settings?.demo ? t('演示模式不会调用模型') : t('本次对话会调用模型生成回答，按会话累计计费。')}
        chars={pendingAsk?.chars ?? 0}
        model={chatModel || t('未配置模型')}
        provider={providerLabel}
        pricing={chatPricing}
        showDontAsk={false}
        notice={
          <p>
            {t('会发送')} {pendingAsk?.chars ?? 0} {t('字的提问，以及当前书/章节的上下文。每次追问都会再计费一次，费用按会话累计。')}
          </p>
        }
        confirmLabel={t('开始对话')}
        onConfirm={() => {
          confirmedRef.current = true
          const text = pendingAsk?.text ?? ''
          setPendingAsk(null)
          if (text) void ask(text)
        }}
        onCancel={() => setPendingAsk(null)}
        onOpenSettings={() => {
          setPendingAsk(null)
          setSettingsTick((value) => value + 1)
          requestOpenSettings({ focus: 'models' })
        }}
      />
    </div>
  )
}
