import { Button } from './Controls.js'
import { Checkbox } from './Checkbox.js'
import { CloseIcon } from './Icon.js'
import { useEffect, useState, type JSX, type ReactNode } from 'react'

import { t } from '../lib/i18n.js'
import { costLabel, estimateCost, estimateTokens, type PricingLike } from '../lib/ai-cost.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'

/**
 * 生成前的付费确认。**所有**会真正调用模型的入口都走这一个组件（读薄/播客/聊天/出题/
 * 分享文案优化），token 与金额口径也统一在 `src/lib/ai-cost.ts`：原来读薄预检、整本播客
 * 预估、工作台确认各写一份系数，同一本书在不同入口会报出互相矛盾的金额。
 *
 * 文案与可见行按调用点裁剪：`mode` 缺省时不渲染「档位」行；`notice` 传 `null` 时整块
 * 「会发送什么」不出现（聊天没有单一章节正文可引用）；`showDontAsk=false` 时不给
 * 「本次会话不再提示」——会话级预算确认由调用方自己记住，不能在弹窗里静默跳过。
 */
export interface GenerationPreflightProps {
  open: boolean
  title: string
  chars: number
  model: string
  provider: string
  mode?: 'fast' | 'standard' | 'deep'
  images?: number
  pricing?: PricingLike
  /** 弹窗标题；缺省沿用读薄的单章口径。 */
  heading?: string
  /** 「会发送什么」的内容；`null` 表示不显示这一块。 */
  notice?: ReactNode | null
  /** 「本次会话不再提示」勾选框；默认显示。 */
  showDontAsk?: boolean
  confirmLabel?: string
  onConfirm(dontAsk: boolean): void
  onCancel(): void
  onOpenSettings(): void
}

/** 将生成模式转换为对应展示标签。 */
function modeLabel(mode: NonNullable<GenerationPreflightProps['mode']>): string {
  return mode === 'fast' ? t('快速') : mode === 'deep' ? t('精读') : t('标准')
}

/** 渲染生成预检组件。 */
export function GenerationPreflight({
  open,
  title,
  chars,
  model,
  provider,
  mode,
  images = 0,
  pricing,
  heading,
  notice,
  showDontAsk = true,
  confirmLabel,
  onConfirm,
  onCancel,
  onOpenSettings,
}: GenerationPreflightProps): JSX.Element | null {
  const [dontAsk, setDontAsk] = useState(false)
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onCancel, 'button')
  const overlayClose = useOverlayClose(onCancel)

  /**
   * 本组件常驻挂载、只靠 `open` 控制显示，state 不会随关闭销毁。
   * 不复位的话，用户上次勾了「本次会话不再提示」再取消，下次打开仍是勾选态，
   * 一不小心点「开始生成」就会把本次会话里所有付费确认都跳过。
   */
  useEffect(() => {
    if (open) setDontAsk(false)
  }, [open])

  if (!open) return null

  const { inputTokens, outputTokens } = estimateTokens(chars, images)
  const cost = estimateCost(pricing, inputTokens, outputTokens)

  return (
    <div className="modal-backdrop" {...overlayClose}>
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
            <h2>{heading ?? t('开始读薄这一章？')}</h2>
            <p className="modal-subtitle">{title}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onCancel} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className="preflight-grid">
          <span>{t('模型')}</span>
          <strong>{model}</strong>
          <span>{t('服务商')}</span>
          <strong>{provider}</strong>
          {mode ? (
            <>
              <span>{t('档位')}</span>
              <strong>{modeLabel(mode)}</strong>
            </>
          ) : null}
          <span>{t('预计输入')}</span>
          <strong>~{inputTokens.toLocaleString()} tokens</strong>
          <span>{t('预计输出')}</span>
          <strong>~{outputTokens.toLocaleString()} tokens</strong>
          <span>{t('预计费用')}</span>
          <strong>{costLabel(cost)}</strong>
        </div>

        {notice === undefined ? (
          <div className="preflight-notice">
            <strong>{t('会发送什么')}</strong>
            <p>
              {t('本章正文约')} {chars.toLocaleString()} {t('字')}
              {images > 0 ? `，${images} ${t('张图片')}` : ''}
              {t('会发送给你配置的模型服务商。书和笔记本身仍保存在本机。')}
            </p>
          </div>
        ) : notice ? (
          <div className="preflight-notice">{notice}</div>
        ) : null}

        {showDontAsk ? (
          <Checkbox className="preflight-check" checked={dontAsk} onChange={(next) => setDontAsk(next)} label={t('本次会话不再提示')} />
        ) : null}

        <div className="modal-footer">
          <Button type="button" className="text-button" onClick={onOpenSettings}>
            {t('打开模型设置')}
          </Button>
          <div className="modal-footer-actions">
            <Button type="button" className="ghost-button small" onClick={onCancel}>
              {t('取消')}
            </Button>
            <Button type="button" className="primary-button small" onClick={() => onConfirm(dontAsk)}>
              {confirmLabel ?? t('开始生成')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
