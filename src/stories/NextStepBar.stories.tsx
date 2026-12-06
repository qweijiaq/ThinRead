import { useState, type JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'

import { NextStepBar } from '../components/NextStepBar.js'
import { nextStepDismissKey, type NextStepInput } from '../lib/next-step.js'

/**
 * 「下一步」横条。
 *
 * 它是纯展示 + 回调：不读 `window.api`，只把「这本书走到哪一步」交给
 * `src/lib/next-step.ts` 折算成 1~3 条建议，所以这里不需要 api-stub。
 *
 * 关闭状态按 `bookId + stage` 落 localStorage，所以每个 story 给独立的 `bookId`：
 * 共用一个 id 时，在 Storybook 里点掉一条会把其它 story 一起关掉。
 *
 * 「已关闭」态无法用 props 造出来（读的是组件内 effect 读到的存储），用 `play` 点一次
 * 关闭按钮来演示，并断言横条确实消失——顺便锁住「同书同阶段不再出现」。
 */
const meta = {
  title: '新手引导 / NextStepBar',
  component: NextStepBar,
  parameters: {
    layout: 'centered',
    docs: {
      description: {
        component:
          '一条主行动 + 至多两条次要，可关闭。刻意让位给主内容（纸色微差底、无阴影、发丝描边）。关闭后同书同阶段不再出现，换阶段会再出现一次。',
      },
    },
  },
  tags: ['autodocs'],
  args: { onAction: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: 'min(720px, 92vw)' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof NextStepBar>

export default meta
type Story = StoryObj<typeof meta>

const chapterInput = (extra: Partial<NextStepInput> = {}): NextStepInput => ({
  chapterCount: 3,
  ...extra,
})

/** 还没有可读章节：唯一的建议是回书架换一本（没有次要点，横条最短）。 */
export const NoReadableChapters: Story = {
  name: '① 无可读章节 · 单条建议',
  args: { bookId: 'sb-next-chapters', input: { chapterCount: 0 } },
  parameters: { theme: 'folio' },
}

/** 一章能读、还没读薄：主行动「读薄这一章」+ 次要「先自己读一遍」。 */
export const CondenseNext: Story = {
  name: '② 待读薄 · 主行动 + 1 次要',
  args: { bookId: 'sb-next-condense', input: chapterInput() },
  parameters: { theme: 'warm' },
}

/** 读薄完、没卡片：主行动切成「看看提炼出的卡片」。 */
export const CardsNext: Story = {
  name: '③ 有读薄稿待看卡片',
  args: {
    bookId: 'sb-next-cards',
    input: chapterInput({ hasCondensed: true, hasCards: false }),
  },
  parameters: { theme: 'plain' },
}

/** 条件都齐了：主行动「把这本书写成文章」，另带两条次要（横条满额三条）。 */
export const ComposeNext: Story = {
  name: '④ 可以成书 · 三条满额',
  args: {
    bookId: 'sb-next-compose',
    input: chapterInput({ hasCondensed: true, hasCards: true }),
  },
  parameters: { theme: 'folio' },
}

/** 成书后还没记发表。 */
export const PublishNext: Story = {
  name: '⑤ 成书后记发表',
  args: {
    bookId: 'sb-next-publish',
    input: chapterInput({ hasCondensed: true, hasCards: true, hasCompose: true }),
  },
}

/** 动作白名单：侧栏笔记面板只能兑现两个动作，其余被滤掉，不留死按钮。 */
export const FilteredByHost: Story = {
  name: '⑥ 按宿主能力过滤动作',
  args: {
    bookId: 'sb-next-filtered',
    input: chapterInput({ hasCondensed: true, hasCards: false }),
    allow: ['open-cards'],
  },
  parameters: { theme: 'warm' },
}

/** 白名单把主行动也滤掉后，下一个接位成主行动（不是整条消失）。 */
export const PrimaryReplacedByNext: Story = {
  name: '⑦ 白名单滤掉主行动',
  args: {
    bookId: 'sb-next-primary-filtered',
    input: chapterInput({ hasCondensed: true, hasCards: true }),
    // compose 阶段的主行动是 compose：只剩「回原文」时它应当变成主按钮。
    allow: ['open-reader'],
  },
  parameters: { theme: 'plain' },
}

/** 读完但没成书：书架入口只有这一个信号，成书被提到最前。 */
export const FinishedNoCompose: Story = {
  name: '⑧ 读完未成书（书架入口）',
  args: {
    bookId: 'sb-next-finished',
    input: chapterInput({ finished: true }),
    allow: ['compose', 'open-reader', 'open-library'],
  },
  parameters: { theme: 'folio' },
}

/**
 * 下架态：点「关闭提示」后横条消失；换 key 重新挂载（模拟离开再回来）也不再出现。
 * 每次进入 story 前先清掉这个 bookId 的键，否则反复跑会一直是「已关闭」。
 */
const DISMISS_BOOK = 'sb-next-dismissed'
const DISMISS_STAGE_INPUT: NextStepInput = { chapterCount: 3 }

export const Dismissed: Story = {
  name: '⑨ 下架态 · 点关闭后不再出现',
  args: { bookId: DISMISS_BOOK, input: DISMISS_STAGE_INPUT },
  parameters: {
    theme: 'folio',
    docs: {
      description: {
        story:
          '点一次「关闭提示」：横条立刻消失，换 key 重新挂载也不再出现（键为 bookId + stage，已写进 localStorage）。',
      },
    },
  },
  render: (args): JSX.Element => {
    // 换 key = 重新挂载：关闭标记只存在 localStorage 里，重挂载能读到才算真的「不再出现」。
    const [mount, setMount] = useState(0)
    return (
      <div>
        <NextStepBar key={mount} {...args} />
        <button type="button" onClick={() => setMount((value) => value + 1)}>
          重新挂载
        </button>
      </div>
    )
  },
  play: async ({ canvasElement }) => {
    const key = nextStepDismissKey({ bookId: DISMISS_BOOK, stage: 'condense' })
    localStorage.removeItem(key)
    const canvas = within(canvasElement)
    const bar = await canvas.findByRole('region', { name: '下一步' })
    await expect(bar).toBeTruthy()
    await userEvent.click(await canvas.findByRole('button', { name: '关闭提示' }))
    await expect(canvas.queryByRole('region', { name: '下一步' })).toBeNull()
    // 重新挂载：存储里已有标记，不该再画出来。
    await userEvent.click(canvas.getByRole('button', { name: '重新挂载' }))
    await expect(canvas.queryByRole('region', { name: '下一步' })).toBeNull()
    // 清掉标记，避免后续会话里这条 story 一直是空画布。
    localStorage.removeItem(key)
  },
}

/** `done` 阶段不渲染任何东西。 */
export const RenderNothing: Story = {
  name: '⑩ done 阶段 · 不渲染',
  args: {
    bookId: 'sb-next-done',
    input: {
      chapterCount: 3,
      hasCondensed: true,
      hasCards: true,
      hasCompose: true,
      hasPublication: true,
    },
  },
  parameters: {
    theme: 'plain',
    docs: {
      description: { story: '所有阶段都完成时不渲染任何东西——横条不该变成一句「你已经很棒了」。' },
    },
  },
  render: (args): JSX.Element => (
    <div>
      <NextStepBar {...args} />
      <p style={{ color: 'var(--muted)', fontSize: 12 }}>
        done 阶段：上面本应什么都没有（这是本 story 的唯一内容说明）。
      </p>
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('.next-step-bar')).toBeNull()
  },
}
