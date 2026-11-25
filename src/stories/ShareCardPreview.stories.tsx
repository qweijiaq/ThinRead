import type { JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import type { ShareCardInput } from '../lib/share-card.js'

import { ShareCardPreview } from './ShareCardPreview.js'
import { shareInputs } from './fixtures.js'

/** 两个「全部模板」story 共用的网格样式（原来同一份样式抄了两遍）。 */
const gridStyle = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
  gap: 28,
  alignItems: 'start',
  width: 'min(1400px, 100%)',
} as const

/**
 * 卡片宽度从 story 的 args 取（meta 里 `width` 是 180–480 的 range 控件）。
 * 原来两个「全部模板」story 的 `render` 完全忽略 args、把宽度写死成 260，
 * 拖动 Controls 滑块毫无反应，对使用者是个死控件。
 */
function AllTemplatesGrid({ inputs, width }: { inputs: ShareCardInput[]; width: number }): JSX.Element {
  return (
    <div style={gridStyle}>
      {inputs.map((input) => (
        <ShareCardPreview key={`${input.template}-${input.theme}`} input={input} width={width} />
      ))}
    </div>
  )
}

const meta = {
  title: '分享 / ShareCardPreview',
  component: ShareCardPreview,
  parameters: {
    layout: 'centered',
    docs: {
      description: {
        component:
          '直接调用 renderShareCard 的纯展示组件，不经过 ShareDialog，也不需要 Electron preload。用于检查六种模板与 paper/ink/sage 三套配色。',
      },
    },
  },
  argTypes: {
    width: { control: { type: 'range', min: 180, max: 480, step: 10 } },
  },
  args: {
    input: shareInputs.quotePaper,
    width: 320,
  },
  tags: ['autodocs'],
} satisfies Meta<typeof ShareCardPreview>

export default meta
type Story = StoryObj<typeof meta>

export const QuotePaper: Story = {
  name: '金句 · 纸',
  args: { input: shareInputs.quotePaper },
}

export const QuoteInk: Story = {
  name: '金句 · 墨',
  args: { input: shareInputs.quoteInk },
}

export const KnowledgePaper: Story = {
  name: '知识卡 · 纸',
  args: { input: shareInputs.knowledgePaper },
}

export const KnowledgeInk: Story = {
  name: '知识卡 · 墨',
  args: { input: shareInputs.knowledgeInk },
}

export const CondensedPaper: Story = {
  name: '读薄卡 · 纸',
  args: { input: shareInputs.condensedPaper },
}

export const CondensedInk: Story = {
  name: '读薄卡 · 墨',
  args: { input: shareInputs.condensedInk },
}

export const BookPaper: Story = {
  name: '整本书 · 纸',
  args: { input: shareInputs.bookPaper },
}

export const BookInk: Story = {
  name: '整本书 · 墨',
  args: { input: shareInputs.bookInk },
}

export const DeckPaper: Story = {
  name: '长图 · 纸',
  args: { input: shareInputs.deckPaper },
}

export const DeckInk: Story = {
  name: '长图 · 墨',
  args: { input: shareInputs.deckInk },
}

export const AllTemplates: Story = {
  name: '全部模板 (paper)',
  render: (args) => (
    <AllTemplatesGrid
      inputs={[
        shareInputs.quotePaper,
        shareInputs.knowledgePaper,
        shareInputs.condensedPaper,
        shareInputs.bookPaper,
        shareInputs.deckPaper,
      ]}
      width={args.width ?? 260}
    />
  ),
}

export const AllTemplatesInk: Story = {
  name: '全部模板 (ink)',
  render: (args) => (
    <AllTemplatesGrid
      inputs={[
        shareInputs.quoteInk,
        shareInputs.knowledgeInk,
        shareInputs.condensedInk,
        shareInputs.bookInk,
        shareInputs.deckInk,
      ]}
      width={args.width ?? 260}
    />
  ),
}
