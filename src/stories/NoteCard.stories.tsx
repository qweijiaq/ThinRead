import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import { NoteCard } from '../components/NoteCard.js'

import { noteCardBacklinks, noteCardNote } from './fixtures.js'

const noop = fn()
/**
 * `onUpdate` / `onDelete` 的契约是 `Promise<void>`，而 `fn()` 的默认实现返回 `undefined`
 * （Mock 类型是 any，TS 不会报错所以缺陷被掩盖）。NoteCard 在卸载清理里直接
 * `void onUpdateRef.current(...).catch(...)`，返回 undefined 时会抛
 * `TypeError: Cannot read properties of undefined (reading 'catch')`，「最后一笔保存」的错误兜底也随之失效。
 * 每个 handler 各建一个 spy，Actions 面板才能分清是谁被调用。
 */
const asyncNoop = fn(async () => {})

const meta = {
  title: '笔记 / NoteCard',
  component: NoteCard,
  parameters: {
    layout: 'centered',
    docs: {
      description: {
        component: 'AI 笔记卡片，带原文引用、标签、AI 延伸与反向链接。纯 props 渲染，不依赖 Electron。',
      },
    },
  },
  args: {
    note: noteCardNote,
    backlinks: noteCardBacklinks,
    allNotes: [noteCardNote],
    focusKey: 0,
    expanding: false,
    // 各建一个 spy：共用同一个 spy 时无法从 Actions 面板区分是保存还是删除被调用。
    onUpdate: asyncNoop,
    onDelete: fn(async () => {}),
    onShare: noop,
    onExpand: noop,
    onJumpQuote: noop,
    onOpenNote: noop,
    onWikiLink: noop,
  },
  decorators: [
    (Story) => (
      <div style={{ width: 560, padding: 8 }}>
        <Story />
      </div>
    ),
  ],
  tags: ['autodocs'],
} satisfies Meta<typeof NoteCard>

export default meta
type Story = StoryObj<typeof meta>

export const PointWithQuote: Story = {
  name: '知识点 · 原文引用 + 延伸',
}

export const Highlight: Story = {
  name: '高亮 · 用户笔记',
  args: {
    note: {
      ...noteCardNote,
      id: 'note-highlight-1',
      kind: 'highlight',
      title: '把时间花在真正重要的事情上',
      content: '这句话提醒我：时间不是不够，而是被太多“看起来紧急”的事切碎了。',
      quote: '所谓自由，不是想做什么就做什么，而是知道什么值得做，然后真的去做。',
      author: 'user',
      edited: false,
      importance: null,
      role: null,
      divergences: [],
      tags: ['时间', '自由'],
    },
    backlinks: [],
    allNotes: [noteCardNote],
  },
}

export const Condensed: Story = {
  name: '读薄稿',
  args: {
    note: {
      ...noteCardNote,
      id: 'note-condensed-1',
      kind: 'condensed',
      title: '第三章读薄：先选择，再完成',
      content:
        '这一章讲的是从“把每件事都做完”转向“先决定什么值得做”。三个练习：只挑三件事、允许不完美、每天记下一个微小进展。秩序不是规划出来的，而是在一次次选择里长出来的。',
      quote: null,
      quoteVerified: false,
      section: null,
      role: null,
      divergences: [],
      tags: ['读薄'],
    },
    backlinks: [],
    allNotes: [noteCardNote],
  },
}
