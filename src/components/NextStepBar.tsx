import { Button } from './Controls.js'
import { useEffect, useMemo, useState, type JSX } from 'react'

import {
  computeNextSteps,
  dismissNextStep,
  isNextStepDismissed,
  nextStepDismissKey,
  nextStepStage,
  shouldShowNextStepBar,
  type NextStep,
  type NextStepAction,
  type NextStepInput,
} from '../lib/next-step.js'
import { t, useLocale } from '../lib/i18n.js'

interface NextStepBarProps {
  /** 用来拼「关闭后不再出现」的存储键；为空时只关闭这一次，不落盘。 */
  bookId: string
  /** 阶段判定的输入，口径见 `src/lib/next-step.ts` 的阶段表。 */
  input: NextStepInput
  /** 动作触发：由宿主视图映射到既有回调（切章、生成、跳成书页…），组件不认识路由。 */
  onAction(action: NextStepAction): void
  /**
   * 宿主能兑现的动作白名单。
   *
   * 三个挂载点手上的回调不一样（侧栏笔记面板切不到成书页，成书页没有卡片页），
   * 不设白名单就会摆出一个点了没反应的按钮——那比不提示更糟。缺省（不传）表示全支持，
   * 供 Storybook 与将来回调齐全的宿主使用。过滤后若主行动被滤掉，下一个接位成主行动。
   */
  allow?: readonly NextStepAction[]
}

/**
 * 「下一步」横条：一条主行动 + 至多两条次要，可关闭。
 *
 * 视觉上必须让位给主内容（纸色微差底、无阴影、发丝描边），它只是提示，不抢主视觉。
 * 关闭状态按 `bookId + stage` 落 localStorage：同一本书进入下一个阶段会再出现一次
 * （阶段变了要做的事也变了），同一阶段关掉就一直在。
 *
 * 渲染期不写 ref / localStorage：关闭标记在 `useEffect` 里读写，`dismissed` 初值为 null
 * 表示「还没读」，此时先不渲染——避免先闪一下再被 effect 收起。
 */
export function NextStepBar({ bookId, input, onAction, allow }: NextStepBarProps): JSX.Element | null {
  useLocale()
  const stage = nextStepStage(input)
  const steps = useMemo(() => {
    const computed = computeNextSteps(input)
    return allow ? computed.filter((step) => allow.includes(step.action)) : computed
  }, [input, allow])
  // 没有 bookId 时给空键：`nextStepDismissKey` 的 `:none:` 兜底会让所有「无 id」的宿主
  // 共用一个键，关一次全关；空键则在库函数里被两条路径直接跳过（只收这一次，不落盘）。
  const key = bookId ? nextStepDismissKey({ bookId, stage }) : ''
  // 记「读的是哪个 key」而不只是布尔：切书 / 换阶段时 key 变了，旧值会让横条先画出来
  // 再被下一次 effect 收起——那就是一次误闪。key 对不上时按「还没读」处理。
  const [resolved, setResolved] = useState<{ key: string; dismissed: boolean } | null>(null)

  useEffect(() => {
    setResolved({ key, dismissed: isNextStepDismissed(key) })
  }, [key])

  if (!shouldShowNextStepBar({ currentKey: key, resolved, stepCount: steps.length })) return null

  const [primary, ...secondary] = steps

  return (
    // `fade-up` 只在「这一层是入场主体」时生效：成书页里它挂在 `.compose-article.fade-up`
    // 内部，291-newbie 的 `.fade-up .fade-up` 守卫会把内层动画关掉，避免父子两条
    // translateY 同时跑（位移看着翻倍、时长也对不上）。
    <section className="next-step-bar fade-up" aria-label={t('下一步')}>
      <span className="next-step-label">{t('下一步')}</span>
      <p className="next-step-lead">
        {/* 主按钮不再挂 title：说明就在按钮右边，重复一遍只会在悬停时糊出两层同样的字。 */}
        <Button type="button" className="next-step-primary" onClick={() => onAction(primary!.action)}>
          {t(primary!.label)}
        </Button>
        <span className="next-step-hint">{t(primary!.hint)}</span>
      </p>
      {secondary.length > 0 ? (
        <span className="next-step-secondary">
          {secondary.map((step: NextStep) => (
            <Button
              key={step.id}
              type="button"
              className="next-step-link"
              onClick={() => onAction(step.action)}
              // 次要行动的说明在鼠标侧是 title，键盘 / 读屏拿不到 title：把说明并进
              // 可访问名（可见文字做前缀，符合 Label in Name），两条路径听到的是同一句话。
              aria-label={`${t(step.label)}：${t(step.hint)}`}
              title={t(step.hint)}
            >
              {t(step.label)}
            </Button>
          ))}
        </span>
      ) : null}
      <Button
        type="button"
        className="next-step-dismiss"
        // 可见文字「关闭提示」就是可访问名：原来的 aria-label「不再提示」既和屏幕上的字
        // 对不上（语音控制喊「点关闭提示」点不到），也没说清持久化语义。语义差异交给
        // title：悬停能读到「同书同阶段不再出现」。
        title={t('同书同阶段不再出现')}
        onClick={() => {
          // 先落盘再收起：写失败也只影响「下次是否出现」，不能让它抛错把人卡在这。
          dismissNextStep(key)
          setResolved({ key, dismissed: true })
        }}
      >
        {t('关闭提示')}
      </Button>
    </section>
  )
}
