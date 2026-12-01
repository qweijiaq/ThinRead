import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useId, useRef, useState, type FormEvent, type JSX } from 'react'

import { messageOf } from '../lib/errors.js'
import { t } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { confirmDialog } from './ConfirmDialog.js'

interface CompareModelDialogProps {
  suggestions: string[]
  busy: boolean
  error: string | null
  onCompare(model: string): void
  onClose(): void
}

export function CompareModelDialog({
  suggestions,
  busy,
  error,
  onCompare,
  onClose,
}: CompareModelDialogProps): JSX.Element {
  // 初始焦点只能给输入框：`input, button` 按文档顺序命中的是标题栏的「×」，
  // 打开后直接按 Enter 会关掉弹窗，而不是提交对比。autoFocus 与 hook 二选一，保留 hook。
  const dialogRef = useDialogFocus<HTMLFormElement>(true, onClose, 'input')
  const overlayClose = useOverlayClose(onClose)
  /**
   * 输入框、标签、`datalist` 的 id 都用 `useId()` 生成：`<label>` 与 `<input>` 原本是兄弟节点、
   * 既没有 `htmlFor`/`id` 也没有包裹关系，点标签不会聚焦、读屏读不出字段名；
   * 而 `datalist` 的 id 原来是硬编码常量，同页出现第二个同类弹窗就会撞 DOM id。
   */
  const fieldId = useId()
  const datalistId = useId()
  const [model, setModel] = useState(suggestions[0] ?? '')
  const [availableModels, setAvailableModels] = useState<string[]>(suggestions)
  /**
   * 模型列表拉取失败的提示。与 `error`（调用方传进来的生成/对比错误）共用下面同一个
   * `inline-error` 通道：候选列表读取失败时下拉框会静默退回 `suggestions`，
   * 用户看不出「候选为什么比设置里的少」，只报一个 toast 又和弹窗里的状态对不上。
   */
  const [modelsError, setModelsError] = useState<string | null>(null)
  /**
   * 串行化提交。`busy` 是 props 快照，`await confirmDialog()` 期间同一帧里再按一次 Enter
   * 会重新通过检查：ConfirmHost 只有一个 pending 槽位，前一个 Promise 被顶掉后永不 resolve，
   * 最后一次确认会再调一次 onCompare —— 等于把整本/整章重跑两遍。
   */
  const submitLockRef = useRef(false)
  const busyRef = useRef(busy)
  // 渲染期写 ref 是渲染副作用（并发渲染被丢弃/重放时会留下没提交的那一版），改到每次提交后同步。
  useEffect(() => {
    busyRef.current = busy
  })

  /**
   * 依赖按「内容」而不是数组引用：`suggestions` 由 App.tsx 每次渲染现算
   * （`settings.provider !== 'demo' ? … : []`，且有内联 `[]` 默认值），引用每次都变。
   * 直接把它放进依赖，父组件每重渲染一次就会重跑 `listAiModels()` 的 IPC 并
   * `setAvailableModels` 一个新数组，反过来再触发一轮重渲染。
   */
  const suggestionsKey = suggestions.join('\u0000')
  useEffect(() => {
    let cancelled = false
    void bridge
      .listAiModels()
      .then((result) => {
        if (cancelled) return
        // 成功后先清掉上一次的失败提示：弹窗常驻期间 `suggestions` 变化会重跑这条 IPC，
        // 成功之后还挂着「读取失败」就是误报。
        setModelsError(null)
        if (result.models.length === 0) return
        setAvailableModels([...new Set([...result.models, ...suggestions])])
      })
      .catch((err: unknown) => {
        if (cancelled) return
        // 失败仍然回退到 `suggestions`（调用方给的建议候选）——没有列表也不能让弹窗不可用；
        // 但要把原因说出来，否则用户只看到候选变少，会以为是模型被删了。
        setModelsError(`${t('模型列表读取失败，候选已回退到预设列表')}：${messageOf(err)}`)
      })
    return () => {
      cancelled = true
    }
  }, [suggestionsKey])

  /** 调用方的错误（生成/对比失败）优先：它会中断操作，而候选列表读取失败只是候选变少。 */
  const shownError = error ?? modelsError

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const value = model.trim()
    if (!value || busyRef.current || submitLockRef.current) return
    submitLockRef.current = true
    try {
      const confirmed = await confirmDialog({
        title: t('模型对比'),
        message: t(
          '对比会完整重跑本章或整本，并执行读薄、回查、卡片和延伸，消耗与一次正式生成相同，不是一次短调用。结果会存到内容库，不会覆盖当前结果。继续？',
        ),
        confirmLabel: t('开始对比'),
      })
      // await 之后重新看一次最新的 busy：等待确认期间生成可能已经开始。
      if (!confirmed || busyRef.current) return
      onCompare(value)
    } finally {
      submitLockRef.current = false
    }
  }

  return (
    <div className="modal-backdrop" {...overlayClose}>
      <form
        ref={dialogRef}
        className="modal compare-model-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('模型对比')}
        onSubmit={submit}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('模型对比')}</h2>
            <p className="modal-subtitle">{t('用另一个模型完整重跑，不会覆盖当前结果。')}</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </button>
        </div>

        <div className="form-row">
          <label htmlFor={fieldId}>{t('对比模型 ID')}</label>
          <input
            id={fieldId}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            list={datalistId}
            placeholder={t('例如 deepseek-chat')}
            spellCheck={false}
          />
          <datalist id={datalistId}>
            {availableModels.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
          {availableModels.length > 0 ? (
            <div className="compare-model-chips">
              {availableModels.slice(0, 8).map((id) => (
                <button key={id} type="button" onClick={() => setModel(id)}>
                  {id}
                </button>
              ))}
            </div>
          ) : null}
          <p className="field-hint">
            {t('对比会完整重跑本章或整本，消耗与一次正式生成相同；结果会存到内容库，结束后直接打开差异。')}
          </p>
        </div>

        {shownError ? <div className="inline-error" role="alert">{shownError}</div> : null}

        <div className="modal-footer">
          <button type="button" className="ghost-button" onClick={onClose}>
            {t('取消')}
          </button>
          <button type="submit" className="primary-button" disabled={busy || !model.trim()}>
            {busy ? t('生成中…') : t('开始对比')}
          </button>
        </div>
      </form>
    </div>
  )
}
