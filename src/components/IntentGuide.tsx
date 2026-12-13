import { Button } from './Controls.js'
import type { JSX } from 'react'

import type { LabToolId } from '../../shared/types.js'
import { labTool } from '../lib/lab-tools.js'
import { t, useLocale } from '../lib/i18n.js'

/**
 * 三张「我想干嘛」的意图卡。
 *
 * 工具墙有 19 个工具，新用户面对的是十九条并列的名词，不知道从哪点。这里按「意图」
 * 先分流：每张卡只映射到一个**既有**工具 id（不新造导航、不新增能力），点下去等于
 * 在工具墙里选中它——当前书与章节由 `LabView` 的既有选中逻辑预填，不再问第二遍。
 *
 * 映射说明（为什么是这三个工具）：
 * - 把一章变成文章 → 全章批注：整章产出带原文出处的批注稿，能直接改写成文章；
 * - 做分享图 → 论证地图：主张 / 前提 / 证据的层次结构，是工具墙里最适合截图分享的产出；
 * - 听播客 → 双人播客：章节直接变成主持人与作者视角的对谈脚本。
 *
 * 文案存中文原文 key，渲染处 `t()`（模块级调 `t()` 会把语言固化）。
 */
interface IntentCard {
  id: string
  title: string
  desc: string
  tool: LabToolId
}

const INTENT_CARDS: IntentCard[] = [
  {
    id: 'article',
    title: '把一章变成文章',
    desc: '整章批注成稿，改一改就能发。',
    tool: 'chapter-annotations',
  },
  {
    id: 'share-image',
    title: '做分享图',
    desc: '把论证结构拆成一层层，截图就能发。',
    tool: 'argument-map',
  },
  {
    id: 'podcast',
    title: '听播客',
    desc: '这一章变成两人对谈，躺着听。',
    tool: 'podcast',
  },
]

interface IntentGuideProps {
  /** 选中工具：宿主把它接进既有的 `setToolId` + 章节预填逻辑。 */
  onSelect(tool: LabToolId): void
  /** 当前选中的工具，用于给对应卡片加选中态。 */
  activeTool?: LabToolId
}

/**
 * 意图分流卡（工具墙顶部，位于「常用」之上）。
 *
 * 视觉上比工具按钮重、比页面标题轻：纸色微差的卡片 + 一层发丝描边，不抢右侧结果区。
 * 键盘可达就是原生 button，不需要额外的焦点管理。
 *
 * 入场用 `fade-up` 但不会和外层重复：唯一挂载点 `LabView` 的 `.lab-rail` 已经带
 * `fade-up`，291-newbie 的 `.fade-up .fade-up` 守卫会把内层这一条压回无动画，
 * 所以这里不需要（也不该）自己判断「宿主有没有动画」。
 */
export function IntentGuide({ onSelect, activeTool }: IntentGuideProps): JSX.Element {
  useLocale()
  return (
    <div className="intent-guide fade-up" role="group" aria-label={t('从想做的事开始')}>
      {INTENT_CARDS.map((card) => {
        const isActive = activeTool === card.tool
        return (
          <Button
            key={card.id}
            type="button"
            className={`intent-card${isActive ? ' is-active' : ''}`}
            aria-pressed={isActive}
            // 工具全名作为 title：卡片标题是意图，不是工具名，两者对不上时用户会以为自己点错。
            title={t(labTool(card.tool).title)}
            onClick={() => onSelect(card.tool)}
          >
            <span className="intent-card-title">{t(card.title)}</span>
            <span className="intent-card-desc">{t(card.desc)}</span>
            {/* 工具全名对键盘 / 读屏也要可见：title 只在鼠标悬停时出现，
                光靠它等于把「这张卡会选中哪个工具」只告诉了鼠标用户。
                独立的 span 让读屏在标题与描述之后自然停顿，不再手工拼标点。 */}
            <span className="sr-only">{t(labTool(card.tool).title)}</span>
          </Button>
        )
      })}
      <p className="intent-guide-hint">{t('不知道用哪个？看这三张就够了。')}</p>
    </div>
  )
}
