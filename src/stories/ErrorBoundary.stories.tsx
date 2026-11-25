import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { useState, type JSX } from 'react'

import { ErrorBoundary } from '../components/ErrorBoundary.js'

function Boom(): JSX.Element {
  throw new Error('Storybook 里故意触发的渲染错误，用来预览崩溃兜底页。')
}

/**
 * 「错误 → 恢复」的完整流程（#203）。
 *
 * 兜底页里的「重新加载」走的是 `window.location.reload()`：在 Storybook 的 iframe 里重载之后
 * `Boom` 会立刻再抛一次，所以「恢复后的正常态」在这个 story 里永远观察不到，崩溃页一旦出现
 * 就没有回头路。这里换成「换 key 重挂载」：第 0 次故意抛错，点按钮后换掉 boundary 的 key，
 * 子树重新挂载并渲染正常内容 —— 与真实产品里整页 reload 之后的效果一致，只是不必真的重载 iframe。
 */
function CrashThenRecover(): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  return (
    <div>
      <div style={{ padding: '12px 20px' }}>
        <button type="button" className="ghost-button" onClick={() => setAttempt((value) => value + 1)}>
          重试渲染（模拟重新加载）
        </button>
      </div>
      <ErrorBoundary key={attempt} scope="storybook">
        {attempt === 0 ? <Boom /> : <p style={{ padding: 20 }}>重新挂载后，子树已恢复正常渲染。</p>}
      </ErrorBoundary>
    </div>
  )
}

const meta = {
  title: '状态/ErrorBoundary',
  component: ErrorBoundary,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ErrorBoundary>

export default meta

type Story = StoryObj<typeof meta>

/**
 * 主路径：`error === null` 时原样透传 `children`。
 * 这是「兜底页不会误吞正常内容」的契约，此前没有任何 story 覆盖它。
 */
export const PassThrough: Story = {
  name: '正常内容透传',
  args: {
    scope: 'storybook',
    children: <p style={{ padding: 20 }}>这是正常内容，兜底页不会把它吞掉。</p>,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText('这是正常内容，兜底页不会把它吞掉。')).toBeVisible()
    // 兜底页的根节点是 role="alert"：没抛错时它不该出现在 DOM 里。
    await expect(canvas.queryByRole('alert')).toBeNull()
  },
}

/** 崩溃兜底页本身。 */
export const Fallback: Story = {
  args: {
    scope: 'storybook',
    children: <Boom />,
  },
}

/** 崩溃 → 重挂载 → 恢复：用来确认兜底页可退出，而不是一次性死路。 */
export const Recover: Story = {
  name: '崩溃后恢复',
  args: {
    scope: 'storybook',
    children: <Boom />,
  },
  render: () => <CrashThenRecover />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('alert')).toBeTruthy()
    await userEvent.click(canvas.getByRole('button', { name: /重试渲染/ }))
    await expect(await canvas.findByText('重新挂载后，子树已恢复正常渲染。')).toBeVisible()
    await expect(canvas.queryByRole('alert')).toBeNull()
  },
}
