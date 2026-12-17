import { Button, Field } from './Controls.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import { DEFAULT_READER_STYLE, type ChapterContent, type ReaderStyle, type RemovedPart } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { Checkbox } from './Checkbox.js'

export interface FormatMessage {
  role: 'user' | 'ai'
  text: string
}

interface FormatPanelProps {
  chapter: ChapterContent | null
  style: ReaderStyle
  busy: boolean
  error: string | null
  note: string | null
  messages: FormatMessage[]
  demo: boolean
  onFormat(instruction?: string, options?: { skipReferences?: boolean }): void
  onReset(): void
  onStyleChange(patch: Partial<ReaderStyle>): void
}

/** 排版面板里 6 个滑杆共用的取值字段（都是 ReaderStyle 里的 number 字段）。 */
type StyleSliderKey = 'fontSize' | 'lineHeight' | 'letterSpacing' | 'fontWeight' | 'paragraphSpacing' | 'maxWidth'

/**
 * 指令列表「自动跟随到底部」的容差（px）。
 * 用户往上翻看历史时，只要离底部超过这个距离就不再把视口拉回去。
 */
const MESSAGES_STICK_THRESHOLD_PX = 80

/**
 * 滑杆的唯一定义表：标签、区间、步长与读数格式。
 * 原来 6 段 `style-row` JSX 是逐字复制出来的（#228），改一次默认值要动 6 处、很容易漏。
 * `label` 存中文原文，渲染处再 `t()`——在模块顶层调 `t()` 会把译文固化在 import 时刻。
 */
const STYLE_SLIDERS: {
  key: StyleSliderKey
  label: string
  min: number
  max: number
  step: number
  format(value: number): string
}[] = [
  { key: 'fontSize', label: '字号', min: 14, max: 24, step: 0.5, format: (value) => `${value}px` },
  { key: 'lineHeight', label: '行距', min: 1.5, max: 2.4, step: 0.05, format: (value) => value.toFixed(2) },
  { key: 'letterSpacing', label: '字距', min: 0, max: 2, step: 0.1, format: (value) => `${value.toFixed(1)}px` },
  { key: 'fontWeight', label: '字重', min: 300, max: 600, step: 100, format: (value) => `${value}` },
  { key: 'paragraphSpacing', label: '段距', min: 0.4, max: 1.8, step: 0.1, format: (value) => value.toFixed(1) },
  { key: 'maxWidth', label: '版心宽度', min: 560, max: 960, step: 20, format: (value) => `${value}px` },
]

/** 阅读舒适度预设：只改排版字段，不碰主题与字体。 */
const STYLE_PRESETS: {
  id: 'comfortable' | 'compact' | 'large'
  label: string
  patch: Partial<ReaderStyle>
}[] = [
  {
    id: 'comfortable',
    label: '舒适',
    patch: { fontSize: 17, lineHeight: 1.95, letterSpacing: 0.3, paragraphSpacing: 0.9, maxWidth: 640, fontWeight: 400, indent: false },
  },
  {
    id: 'compact',
    label: '紧凑',
    patch: { fontSize: 15, lineHeight: 1.7, letterSpacing: 0.2, paragraphSpacing: 0.6, maxWidth: 700, fontWeight: 400, indent: false },
  },
  {
    id: 'large',
    label: '大字',
    patch: { fontSize: 19.5, lineHeight: 2.05, letterSpacing: 0.4, paragraphSpacing: 1, maxWidth: 620, fontWeight: 400, indent: false },
  },
]

/** 判断当前阅读样式是否匹配给定预设补丁。 */
function matchesPreset(style: ReaderStyle, patch: Partial<ReaderStyle>): boolean {
  return (Object.keys(patch) as Array<keyof ReaderStyle>).every((key) => style[key] === patch[key])
}

/** 去除空白并截断文本为样式预览摘要。 */
function snippet(text: string, length = 90): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > length ? `${flat.slice(0, length)}…` : flat
}

/** 渲染已移除行组件。 */
function RemovedRow({
  part,
  disabled,
  onRestore,
}: {
  part: RemovedPart
  /** 正在排版或 demo 模式下不允许再发起请求：本页其它入口都做了同样的守卫。 */
  disabled: boolean
  onRestore(): void
}): JSX.Element {
  useLocale()
  return (
    <div className="removed-row">
      <div className="removed-head">
        <span className="removed-reason">{part.reason}</span>
        <span className={`verify-chip ${part.verified ? 'ok' : 'warn'}`}>
          {part.verified ? t('已核对') : t('未核对')}
        </span>
        <Button type="button" className="text-button" onClick={onRestore} disabled={disabled}>
          {t('保留')}
        </Button>
      </div>
      <p className="removed-text">“{snippet(part.text)}”</p>
    </div>
  )
}

/** 渲染格式面板组件。 */
export function FormatPanel({
  chapter,
  style,
  busy,
  error,
  note,
  messages,
  demo,
  onFormat,
  onReset,
  onStyleChange,
}: FormatPanelProps): JSX.Element {
  useLocale()
  const [input, setInput] = useState('')
  const [skipReferences, setSkipReferences] = useState(false)
  const messagesRef = useRef<HTMLDivElement>(null)
  // 滑杆先改本地草稿，停手 120ms 再提交；否则拖动一次会触发几十次全应用重渲染。
  const [draft, setDraft] = useState(style)
  const draftRef = useRef(draft)
  const styleTimer = useRef<number | null>(null)
  // 只记录真正改动过的字段；整份快照回写会把 120ms 内别处的修改一起覆盖掉。
  const pendingPatch = useRef<Partial<ReaderStyle>>({})
  const onStyleChangeRef = useRef(onStyleChange)
  // 渲染期写 ref 是渲染副作用（并发模式下渲染可能被中断重放）：放到 effect 里刷新，
  // 防抖提交与卸载清理都发生在 effect 之后，读到的仍是最新回调。
  useEffect(() => {
    onStyleChangeRef.current = onStyleChange
  })

  useEffect(() => {
    // 外部 style 变化要吸收进来，但保留正在防抖中、尚未提交的字段。
    const next = { ...style, ...pendingPatch.current }
    draftRef.current = next
    setDraft(next)
  }, [style])

  useEffect(
    () => () => {
      if (styleTimer.current !== null) {
        window.clearTimeout(styleTimer.current)
        styleTimer.current = null
      }
      const patch = pendingPatch.current
      pendingPatch.current = {}
      if (Object.keys(patch).length > 0) onStyleChangeRef.current(patch)
    },
    [],
  )

  /** 将待提交的样式补丁写入草稿并立即预览。 */
  function commitPending(): void {
    const patch = pendingPatch.current
    pendingPatch.current = {}
    if (Object.keys(patch).length === 0) return
    onStyleChangeRef.current(patch)
  }

  /** 合并草稿与补丁后刷新样式预览。 */
  function previewStyle(patch: Partial<ReaderStyle>): void {
    const next = { ...draftRef.current, ...patch }
    draftRef.current = next
    setDraft(next)
    pendingPatch.current = { ...pendingPatch.current, ...patch }
    if (styleTimer.current !== null) window.clearTimeout(styleTimer.current)
    styleTimer.current = window.setTimeout(() => {
      styleTimer.current = null
      commitPending()
    }, 120)
  }

  /** 立即刷新样式。 */
  function flushStyle(): void {
    if (styleTimer.current === null) return
    window.clearTimeout(styleTimer.current)
    styleTimer.current = null
    commitPending()
  }

  useEffect(() => {
    const node = messagesRef.current
    if (!node) return
    // 只在用户本来就贴着底部时才跟随滚动：无条件滚到底会在流式过程中、或用户向上翻看
    // 历史指令时把视口强行拉回去。80px 是「接近底部」的容差。
    const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < MESSAGES_STICK_THRESHOLD_PX
    if (atBottom) node.scrollTop = node.scrollHeight
  }, [messages, note])

  if (!chapter) {
    return (
      <div className="format-panel">
        <div className="format-empty">{t('选择一章后，可以在这里整理正文排版。')}</div>
      </div>
    )
  }

  const hasFormatted = Boolean(chapter.formattedHtml)
  // 来自 SQLite/IPC：旧版本行记录可能没有这个字段，缺省时 `removed.length` 会让整个面板白屏。
  const removed = chapter.removed ?? []

  /** 提交输入文本并清空输入框。 */
  function send(): void {
    const text = input.trim()
    if (!text || busy) return
    onFormat(text, { skipReferences })
    setInput('')
  }

  return (
    <div className="format-panel">
      <div className="format-head">
        <div>
          <h2>{t('AI 排版')}</h2>
          <p>{chapter.title}</p>
        </div>
        {hasFormatted ? (
          <Button type="button" className="text-button muted" onClick={onReset}>
            {t('还原原文')}
          </Button>
        ) : null}
      </div>

      {demo ? (
        <div className="format-hint">
          {t('演示模式不支持排版。滑杆仍然可用；要清理无关内容，请先在设置里配置真实模型。')}
        </div>
      ) : null}

      <Button
        type="button"
        className="primary-button format-run"
        onClick={() =>
          onFormat(undefined, { skipReferences })
        }
        disabled={busy || demo}
      >
        {busy ? t('AI 正在整理这一章…') : hasFormatted ? t('重新整理这一章') : t('整理这一章')}
      </Button>

      <div className="format-reference-option">
        <Checkbox
          className="checkbox-label"
          checked={skipReferences}
          onChange={setSkipReferences}
          label={t('忽略参考文献 / 注释 / 索引')}
        />
        <p className="field-hint">
          {t('勾选后，本章末尾的参考文献、注释、索引和延伸阅读会从排版结果中移除；原文仍可还原。')}
        </p>
      </div>

      {error ? <div className="inline-error" role="alert">{error}</div> : null}

      {busy ? (
        <div className="streaming-card format-streaming">
          <div className="streaming-head">
            <span className="spinner" />
            <span>{t('正在清理广告、重复标题，并调整段落与标题层级…')}</span>
          </div>
        </div>
      ) : null}

      {note ? <div className="format-note">{note}</div> : null}

      {removed.length > 0 ? (
        <section className="format-section">
          <div className="format-section-head">
            <span>{t('本次移除')} {removed.length} {t('处')}</span>
            <span className="muted">{t('原文未修改，可逐条保留')}</span>
          </div>
          {removed.map((part, index) => (
            <RemovedRow
              key={`${index}-${part.text.slice(0, 12)}`}
              part={part}
              disabled={busy || demo}
              // 透传 skipReferences：否则「保留某段」的再次排版会把「忽略参考文献」偏好丢掉，
              // 之前被移除的文献/索引会重新回到正文。
              onRestore={() => onFormat(`${t('保留以下内容，不要删除：')}${part.text}`, { skipReferences })}
            />
          ))}
        </section>
      ) : hasFormatted ? (
        <section className="format-section">
          <div className="format-section-head">
            <span>{t('这次没有删除正文')}</span>
          </div>
          <p className="format-section-note">{t('AI 只调整了标题、段落、引用或列表的层级。')}</p>
        </section>
      ) : (
        <p className="format-section-note">
          {t('只清理广告、推广、重复标题、页码水印和乱码，并整理段落、标题与引用层级。原文不会被修改。')}
        </p>
      )}

      <section className="format-section">
        <div className="format-section-head">
          <span>{t('排版偏好')}</span>
          <Button type="button" className="text-button"
            onClick={() => onStyleChange({ ...DEFAULT_READER_STYLE, theme: style.theme })}>
            {t('舒适排版')}
          </Button>
        </div>

        <div className="style-row">
          <span className="style-label">{t('预设')}</span>
          <div className="segmented">
            {STYLE_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                className={matchesPreset(draft, preset.patch) ? 'active' : ''}
                aria-pressed={matchesPreset(draft, preset.patch)}
                onClick={() => previewStyle(preset.patch)}
              >
                {t(preset.label)}
              </Button>
            ))}
          </div>
        </div>

        <div className="style-row">
          <span className="style-label">{t('字体')}</span>
          <div className="segmented">
            <Button
              type="button"
              className={style.fontFamily === 'serif' ? 'active' : ''}
              onClick={() => onStyleChange({ fontFamily: 'serif' })}
            >
              {t('衬线')}
            </Button>
            <Button
              type="button"
              className={style.fontFamily === 'sans' ? 'active' : ''}
              onClick={() => onStyleChange({ fontFamily: 'sans' })}
            >
              {t('黑体')}
            </Button>
          </div>
        </div>

        {STYLE_SLIDERS.map((slider) => (
          <div className="style-row" key={slider.key}>
            <span className="style-label">{t(slider.label)}</span>
            <Field
              type="range"
              aria-label={t(slider.label)}
              min={slider.min}
              max={slider.max}
              step={slider.step}
              value={draft[slider.key]}
              onChange={(event) => previewStyle({ [slider.key]: Number(event.target.value) })}
              onPointerUp={flushStyle}
              onKeyUp={flushStyle}
              onBlur={flushStyle}
            />
            <span className="style-value">{slider.format(draft[slider.key])}</span>
          </div>
        ))}

        <div className="style-row">
          <span className="style-label">{t('缩进')}</span>
          <Checkbox
            className="checkbox-label"
            checked={style.indent}
            onChange={(checked) => onStyleChange({ indent: checked })}
            label={t('首行缩进两字')}
          />
        </div>
      </section>

      <section className="format-section chat-section">
        <div className="format-section-head">
          <span>{t('和 AI 说')}</span>
          <span className="muted">{t('继续调整这一章')}</span>
        </div>

        {messages.length > 0 ? (
          <div className="format-messages" ref={messagesRef}>
            {messages.map((message, index) => (
              <div key={index} className={`format-message ${message.role}`}>
                {message.text}
              </div>
            ))}
          </div>
        ) : (
          <p className="format-section-note">
            {t('例如：「引用改成缩进」「段距再松一点」「标题大一号」「保留刚才删掉的那段」。')}
          </p>
        )}

        <div className="format-input-row">
          <Field
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) send()
            }}
            placeholder={demo ? t('演示模式无法发送 AI 指令') : t('告诉 AI 你想怎么排…')}
            disabled={busy || demo}
          />
          <Button type="button" className="primary-button small" onClick={send} disabled={busy || demo || !input.trim()}>
            {t('发送')}
          </Button>
        </div>
      </section>
    </div>
  )
}
