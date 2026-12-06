import { useState, type ComponentProps, type JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import { IntentGuide } from '../components/IntentGuide.js'

type IntentGuideProps = ComponentProps<typeof IntentGuide>

/**
 * 工作台顶部的「我想干嘛」意图分流卡。
 *
 * 三张卡各自只映射到一个**既有**工具（全章批注 / 论证地图 / 双人播客），点下去等于在
 * 工具墙里选中它；组件不新造导航，也不读 `window.api`，所以不需要 api-stub。
 *
 * 它本身没有「下架 / 关闭」：意图分流是常驻的第一层入口，收起由 `LabView` 的
 * `railCollapsed` 统一负责（这里不重复做一个只在本组件生效的关闭按钮）。
 * 因此本文件覆盖的是**三卡**与它们的选中态。
 */
const meta = {
  title: '新手引导 / IntentGuide',
  component: IntentGuide,
  parameters: {
    layout: 'centered',
    docs: {
      description: {
        component:
          '三张意图卡：把一章变成文章 / 做分享图 / 听播客。位于工作台工具列「常用」之上——先问「你想做什么」，再给 19 个工具名词。',
      },
    },
  },
  tags: ['autodocs'],
  args: { onSelect: fn() },
  decorators: [
    // 与真实挂载点同宽：工具列是 230px 左右的窄侧栏，卡片宽度放到页面宽度会看不出挤压。
    (Story) => (
      <div
        style={{
          width: 230,
          padding: 12,
          background: 'var(--paper-3)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof IntentGuide>

export default meta
type Story = StoryObj<typeof meta>

/** 三卡默认态（亮色 folio）。 */
export const ThreeCards: Story = {
  name: '三卡 · 默认',
  args: {},
  parameters: { theme: 'folio' },
}

/** 暖色主题：纸色微差的卡片底要跟着主题走，不能写死白。 */
export const ThreeCardsWarm: Story = {
  name: '三卡 · 暖色主题',
  args: {},
  parameters: { theme: 'warm' },
}

/** 冷调 plain 主题。 */
export const ThreeCardsPlain: Story = {
  name: '三卡 · 冷调主题',
  args: {},
  parameters: { theme: 'plain' },
}

/** 选中「把一章变成文章」：卡片加 accent 描边 + accent-soft 底，标题转 accent-dark。 */
export const ActiveArticle: Story = {
  name: '选中 · 把一章变成文章',
  args: { activeTool: 'chapter-annotations' },
  parameters: { theme: 'folio' },
}

/** 选中「做分享图」。 */
export const ActiveShareImage: Story = {
  name: '选中 · 做分享图',
  args: { activeTool: 'argument-map' },
  parameters: { theme: 'warm' },
}

/** 选中「听播客」。 */
export const ActivePodcast: Story = {
  name: '选中 · 听播客',
  args: { activeTool: 'podcast' },
  parameters: { theme: 'folio' },
}

/**
 * 未选中任何一张（`activeTool` 缺省）：从别处（例如工具墙直接点某个工具）进入工作台时
 * 就是这个状态——三张卡都不带 `is-active`，但要能看出「可以点」。
 */
export const NoSelection: Story = {
  name: '未选中 · 从工具墙直接进入',
  args: { activeTool: undefined },
  parameters: { theme: 'plain' },
}

/**
 * 点在卡片上只会回调 `onSelect`，不做别的。这个 story 把回调结果打出来，
 * 方便确认「每张卡只映射到一个工具」——三张卡对应三个不同 id。
 *
 * 包装组件而不是在 `render` 回调里直接 `useState`：hooks 要写在组件体内。
 */
function CallbackProbe({ onSelect }: { onSelect: IntentGuideProps['onSelect'] }): JSX.Element {
  const [picked, setPicked] = useState('（还没点）')
  return (
    <div>
      <IntentGuide
        onSelect={(tool) => {
          setPicked(tool)
          onSelect(tool)
        }}
      />
      <p style={{ margin: '8px 0 0', color: 'var(--ink-soft)', fontSize: 12 }}>收到：{picked}</p>
    </div>
  )
}

export const SelectCallback: Story = {
  name: '回调 · 每卡只映射一个工具',
  parameters: {
    theme: 'folio',
    docs: {
      description: {
        story:
          '点任意一张卡：面板上会显示收到的 toolId。三张卡分别是 chapter-annotations / argument-map / podcast。',
      },
    },
  },
  render: (args): JSX.Element => <CallbackProbe onSelect={args.onSelect} />,
}
