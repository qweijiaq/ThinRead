import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'

import { ShareDialog } from '../components/ShareDialog.js'

import {
  shareBook,
  shareCondensedNote,
  shareDeckNotes,
  shareKnowledgeNote,
  shareQuoteNote,
} from './fixtures.js'

const meta = {
  title: '分享 / ShareDialog',
  component: ShareDialog,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          '应用里的分享弹窗。预览环境通过 .storybook/preview.tsx 注入的 window.api 空实现渲染；复制 / 保存按钮可点击，但不会真的写文件。',
      },
    },
  },
  argTypes: {
    onClose: { action: 'close' },
  },
  args: {
    onClose: fn(),
  },
  tags: ['autodocs'],
} satisfies Meta<typeof ShareDialog>

export default meta
type Story = StoryObj<typeof meta>

export const QuoteNote: Story = {
  name: '金句卡',
  args: {
    note: shareQuoteNote,
    initialTemplate: 'quote',
  },
  /**
   * 文档描述承诺「复制 / 保存按钮可点击」，但此前没有任何 play 验证过关键交互。
   * 这里覆盖三件事：模板分段按钮真的换提示语、复制文字后出现 notice、关闭按钮回调宿主。
   * 文案一律用 `中文|English` 正则（预览语言取决于 localStorage），避免切语言后 story 失败。
   */
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByRole('heading', { name: /做一张分享卡|Make a share card/ })).toBeVisible()

    await userEvent.click(canvas.getByRole('button', { name: /里程碑|Milestones/ }))
    await expect(canvas.getByText(/7\/30\/100/)).toBeVisible()

    // `bridge.copyText` 在预览环境是空实现（.storybook/preview.tsx 注入），成功后显示 notice。
    await userEvent.click(canvas.getByRole('button', { name: /复制文字|Copy text/ }))
    await expect(await canvas.findByText(/文字和出处已复制。|Text and source copied\./)).toBeVisible()

    await userEvent.click(canvas.getByRole('button', { name: /关闭|Close/ }))
    await expect(args.onClose).toHaveBeenCalled()
  },
}

export const KnowledgeNote: Story = {
  name: '知识卡',
  args: {
    note: shareKnowledgeNote,
    initialTemplate: 'knowledge',
  },
}

export const CondensedNote: Story = {
  name: '读薄卡',
  args: {
    note: shareCondensedNote,
    initialTemplate: 'condensed',
  },
}

export const BookSummary: Story = {
  name: '整本书',
  args: {
    book: shareBook,
    initialTemplate: 'book',
  },
}

export const Deck: Story = {
  name: '长图摘录集',
  args: {
    notes: shareDeckNotes,
    initialTemplate: 'deck',
  },
}

/**
 * `ShareTemplate` 一共 6 种（见 ShareDialog 的 TEMPLATE_OPTIONS），此前 `badge` 没有任何 story：
 * 里程碑卡画的是连续阅读与 7/30/100 天徽章，与 note/book 字段无关，所以随便给一条 note 就能预览。
 */
export const Badge: Story = {
  name: '里程碑',
  args: {
    note: shareQuoteNote,
    initialTemplate: 'badge',
  },
}

/**
 * 没有 note / book / notes 的兜底场景：组件 fallback 到 `'book'` 模板，
 * 标题与出处都渲染空串，预览看上去接近白屏——留这个 story 是为了让「白屏」有据可查，
 * 而不是在真实使用中被当成渲染 bug 排查。
 */
export const EmptyState: Story = {
  name: '空分享对象',
  args: {},
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    // 弹窗仍然完整可用：标题、模板名、复制文字按钮都在，只是预览内容为空。
    await expect(canvas.getByRole('heading', { name: /做一张分享卡|Make a share card/ })).toBeVisible()
    await expect(canvas.getByRole('button', { name: /整本书|Whole book/ })).toBeVisible()
    await expect(canvas.getByRole('button', { name: /复制文字|Copy text/ })).toBeEnabled()
  },
}
