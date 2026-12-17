import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'

import { Reader } from '../components/Reader.js'
import type { ReaderStyle } from '../../shared/types.js'

import {
  articleChapter,
  articleEchoes,
  articleMarks,
  readerStyle,
} from './fixtures.js'

const noop = fn()

const meta = {
  title: '阅读 / Reader',
  component: Reader,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          '正文阅读区。Story 直接传入 ChapterContent / ReaderMark / RelatedNote 等纯 props，不依赖 Electron preload。',
      },
    },
  },
  argTypes: {
    loading: { control: 'boolean' },
  },
  args: {
    chapter: articleChapter,
    loading: false,
    takeChapterPosition: () => 0,
    style: readerStyle,
    bookTitle: '页边样书',
    bookAuthor: '样书作者',
    scrollTarget: null,
    echoes: articleEchoes,
    excerpt: '所谓自由，不是想做什么就做什么，而是知道什么值得做，然后真的去做。',
    translatedText: null,
    translatedHtml: null,
    hasTranslation: false,
    showTranslation: false,
    bookForeign: false,
    bookTranslation: null,
    bookTranslationRunning: false,
    bookTranslationProgress: null,
    onTranslateBook: noop,
    onRetranslateTranslation: noop,
    translationBusy: false,
    translationProgress: null,
    onToggleTranslation: noop,
    marks: articleMarks,
    onCreateMark: noop,
    onClearMarks: noop,
    onOpenFormat: noop,
    onOpenEcho: noop,
    onListen: noop,
    onRenameChapter: noop,
    onMarginNote: noop,
    onAsk: noop,
    onShareQuote: noop,
    onListenSelection: noop,
    onOpenXhs: noop,
    positionTarget: null,
    onCreateBookmark: noop,
  },
  tags: ['autodocs'],
} satisfies Meta<typeof Reader>

export default meta
type Story = StoryObj<typeof meta>

export const FolioSerif: Story = {
  name: 'Folio · 衬线正文 + 标记',
  parameters: { theme: 'folio' },
}

export const WarmSerif: Story = {
  name: 'Warm · 衬线正文',
  parameters: { theme: 'warm' },
  args: {
    style: { ...readerStyle, theme: 'warm' },
  },
}

export const PlainSans: Story = {
  name: 'Plain · 无衬线正文',
  parameters: { theme: 'plain' },
  args: {
    style: {
      fontFamily: 'sans',
      fontSize: 18,
      lineHeight: 1.85,
      paragraphSpacing: 1.2,
      letterSpacing: 0,
      fontWeight: 400,
      indent: false,
      theme: 'plain',
      maxWidth: 760,
    } satisfies ReaderStyle,
  },
}

export const Loading: Story = {
  name: '加载中',
  args: {
    chapter: null,
    loading: true,
    echoes: [],
    marks: [],
  },
}

/**
 * 可选 props 的覆盖面（#204）。
 *
 * meta.args 只填了必填项，于是字号加减、章节切换/页码、PDF 原文入口、专注模式、阅读小结、
 * 全书翻译进度这些分支在 Storybook 里从来没渲染过 —— 它们恰恰是只在真实 Electron 里
 * 才会被点到的那部分 UI。下面几条 story 把可选 props 打开，并用 play 断言入口真的出现。
 */
export const ChapterNav: Story = {
  name: '章节导航 + 自动下一章',
  args: {
    chapterIndex: 2,
    chapterTotal: 12,
    onPrevChapter: noop,
    onNextChapter: noop,
  },
}

export const FocusMode: Story = {
  name: '专注模式',
  args: {
    focusMode: true,
    onToggleFocus: noop,
  },
}

export const TranslationCompare: Story = {
  name: '译文对照',
  args: {
    bookForeign: true,
    bookTranslation: { foreign: true, language: 'English', ratio: 0.92, total: 12, translated: 4 },
    hasTranslation: true,
    showTranslation: true,
    translatedHtml:
      '<p>So-called freedom is not doing whatever you want, but knowing what is worth doing — and then actually doing it.</p>',
  },
}

export const ReaderTools: Story = {
  name: '阅读工具 + 更多菜单',
  args: {
    chapterIndex: 2,
    chapterTotal: 12,
    onPrevChapter: noop,
    onNextChapter: noop,
    onAdjustStyle: noop,
    onToggleFocus: noop,
    onSaveSummary: async () => undefined,
    pdfBookId: 'book-thinread-demo',
    pdfBookTitle: '页边样书（PDF）',
    bookForeign: true,
    bookTranslation: { foreign: true, language: 'English', ratio: 0.92, total: 12, translated: 4 },
    bookTranslationRunning: true,
    bookTranslationProgress: {
      bookId: 'book-thinread-demo',
      title: '页边样书',
      done: 3,
      total: 12,
      translated: 3,
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    // 字号加减：只有传了 onAdjustStyle 才渲染。
    await expect(canvas.getByRole('button', { name: /增大字号|Increase font size/ })).toBeVisible()
    // 章节页码在 kicker 里。
    await expect(canvas.getByText(/3 \/ 12/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /更多|More/ }))
    const menu = await canvas.findByRole('menu')
    await expect(within(menu).getByText(/阅读小结|Reading summary/)).toBeVisible()
    await expect(within(menu).getByText(/原版 PDF|Original PDF/)).toBeVisible()
    await expect(within(menu).getByText(/翻译全书中|Translating the book/)).toBeVisible()
  },
}
