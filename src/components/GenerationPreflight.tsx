import { CloseIcon } from './Icon.js'
import { useEffect, useState, type JSX } from 'react'

import { t } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'

interface GenerationPreflightProps {
  open: boolean
  title: string
  chars: number
  model: string
  provider: string
  mode: 'fast' | 'standard' | 'deep'
  images: number
  pricing?: { inputPerMTokens: number; outputPerMTokens: number }
  onConfirm(dontAsk: boolean): void
  onCancel(): void
  onOpenSettings(): void
}

function modeLabel(mode: GenerationPreflightProps['mode']): string {
  return mode === 'fast' ? t('快速') : mode === 'deep' ? t('精读') : t('标准')
}

/**
 * token 估算的四个系数（#229）。它们只用于「生成前给个量级」：
 * 中文正文按 1 字 ≈ 1.35 token（含标点与短词切分），每次请求另有约 1.8k token 的
 * 固定 prompt（系统提示 + 模板 + 指令），单张图片按 900 token 计（视觉模型常见的
 * 低分辨率图块开销），输出长度经验上取输入的 0.6 倍。
 *
 * 抽成具名常量是为了让它们有唯一的出处：换成别的服务商/计费口径时只改这里，
 * 不用在 JSX 里翻 `1.35` 这种字面量。数字本身仍是估算，宁可高估一些。
 */
const TOKEN_PER_CHAR = 1.35
const PROMPT_TOKEN_OVERHEAD = 1_800
const IMAGE_TOKEN_COST = 900
const OUTPUT_TOKEN_RATIO = 0.6

type CostEstimate =
  | { kind: 'unknown' }
  | { kind: 'free' }
  | { kind: 'partial' }
  | { kind: 'amount'; value: number }

/**
 * 费用估算必须区分四种情况，之前用 `input > 0 || output > 0` 把它们混成了一个：
 * ① 没配价格；② 两侧都是 0（本地推理，本来就不产生 token 费用，不是"没填价格"）；
 * ③ 只填了一侧（另一侧被当成 0，金额会明显低于实际，用户会低估花费）；
 * ④ 两侧都有。
 */
function estimateCost(
  pricing: GenerationPreflightProps['pricing'],
  inputTokens: number,
  outputTokens: number,
): CostEstimate {
  if (!pricing) return { kind: 'unknown' }
  const input = pricing.inputPerMTokens
  const output = pricing.outputPerMTokens
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return { kind: 'unknown' }
  if (input === 0 && output === 0) return { kind: 'free' }
  if (input <= 0 || output <= 0) return { kind: 'partial' }
  return { kind: 'amount', value: (inputTokens * input + outputTokens * output) / 1_000_000 }
}

function costLabel(cost: CostEstimate): string {
  switch (cost.kind) {
    case 'free':
      return t('本地模型，不产生 token 费用')
    case 'partial':
      return t('价格未填全，无法估算')
    case 'unknown':
      return t('未填写价格，无法估算')
    default:
      return cost.value < 0.01 ? '< ¥0.01' : `${t('约 ¥')}${cost.value.toFixed(2)}`
  }
}

export function GenerationPreflight({
  open,
  title,
  chars,
  model,
  provider,
  mode,
  images,
  pricing,
  onConfirm,
  onCancel,
  onOpenSettings,
}: GenerationPreflightProps): JSX.Element | null {
  const [dontAsk, setDontAsk] = useState(false)
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onCancel, 'button')

  /**
   * 本组件常驻挂载、只靠 `open` 控制显示，state 不会随关闭销毁。
   * 不复位的话，用户上次勾了「本次会话不再提示」再取消，下次打开仍是勾选态，
   * 一不小心点「开始生成」就会把本次会话里所有付费确认都跳过。
   */
  useEffect(() => {
    if (open) setDontAsk(false)
  }, [open])

  if (!open) return null

  const inputTokens = Math.ceil(chars * TOKEN_PER_CHAR + PROMPT_TOKEN_OVERHEAD + images * IMAGE_TOKEN_COST)
  const outputTokens = Math.ceil(Math.max(1, chars) * OUTPUT_TOKEN_RATIO)
  const cost = estimateCost(pricing, inputTokens, outputTokens)

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div
        ref={dialogRef}
        className="modal preflight-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('开始生成前')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('开始读薄这一章？')}</h2>
            <p className="modal-subtitle">{title}</p>
          </div>
          <button type="button" className="icon-button" onClick={onCancel} aria-label={t('关闭')}>
            <CloseIcon />
          </button>
        </div>

        <div className="preflight-grid">
          <span>{t('模型')}</span>
          <strong>{model}</strong>
          <span>{t('服务商')}</span>
          <strong>{provider}</strong>
          <span>{t('档位')}</span>
          <strong>{modeLabel(mode)}</strong>
          <span>{t('预计输入')}</span>
          <strong>~{inputTokens.toLocaleString()} tokens</strong>
          <span>{t('预计输出')}</span>
          <strong>~{outputTokens.toLocaleString()} tokens</strong>
          <span>{t('预计费用')}</span>
          <strong>{costLabel(cost)}</strong>
        </div>

        <div className="preflight-notice">
          <strong>{t('会发送什么')}</strong>
          <p>
            {t('本章正文约')} {chars.toLocaleString()} {t('字')}
            {images > 0 ? `，${images} ${t('张图片')}` : ''}
            {t('会发送给你配置的模型服务商。书和笔记本身仍保存在本机。')}
          </p>
        </div>

        <label className="preflight-check">
          <input type="checkbox" checked={dontAsk} onChange={(event) => setDontAsk(event.target.checked)} />
          <span>{t('本次会话不再提示')}</span>
        </label>

        <div className="modal-footer">
          <button type="button" className="text-button" onClick={onOpenSettings}>
            {t('打开模型设置')}
          </button>
          <div className="modal-footer-actions">
            <button type="button" className="ghost-button small" onClick={onCancel}>
              {t('取消')}
            </button>
            <button type="button" className="primary-button small" onClick={() => onConfirm(dontAsk)}>
              {t('开始生成')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
