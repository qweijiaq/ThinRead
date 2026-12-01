import { useMemo, type JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import type { BookSummary, LibraryNote, Publication, ReadingApi } from '../../shared/types.js'
import { XhsCarouselDialog } from '../components/XhsCarouselDialog.js'
import { defaultMeasureContext, planYearReportCarousel, type XhsCarouselPlan } from '../lib/xhs-carousel.js'
import { buildYearReport } from '../lib/year-report.js'
import { useApiMock } from './api-stub.js'

/**
 * 年度读书报告预览：`buildYearReport`（本地数据组装）+ `planYearReportCarousel`（复用小红书
 * 轮播版式）产出的整套卡片，直接塞进 `XhsCarouselDialog` 的 `fixedPlan` 模式，
 * 展示封面 overlay、数据卡、金句与结尾文案的实际渲染效果。
 */

function yearBook(id: string, title: string, author: string, overrides: Partial<BookSummary> = {}): BookSummary {
  return {
    id,
    title,
    author,
    format: 'epub',
    genre: 'nonfiction',
    hasCover: false,
    chapterCount: 12,
    hiddenChapterCount: 0,
    noteCount: 6,
    totalChars: 180_000,
    readChars: 180_000,
    createdAt: '2025-11-02T00:00:00.000Z',
    lastOpenedAt: '2026-10-18T00:00:00.000Z',
    currentChapterId: null,
    currentChapterIdx: 11,
    progress: 1,
    shelfStatus: 'finished',
    ...overrides,
  }
}

function yearNote(id: string, overrides: Partial<LibraryNote> = {}): LibraryNote {
  return {
    id,
    bookId: 'book-attention',
    chapterId: 'chapter-3',
    kind: 'point',
    title: '注意力是最稀缺的资源',
    content: '真正稀缺的不是意志力，而是及时发现注意力已经漂走的那个动作。',
    quote: '把手机放到另一个房间，等于把一次选择提前做完了。',
    quoteVerified: true,
    author: 'ai',
    edited: false,
    tags: ['注意力', '习惯'],
    section: null,
    importance: 3,
    role: null,
    divergences: [],
    createdAt: '2026-03-14T12:00:00.000Z',
    updatedAt: '2026-03-14T12:00:00.000Z',
    bookTitle: '深度工作',
    chapterTitle: '第三章',
    ...overrides,
  }
}

const mockBooks: BookSummary[] = [
  yearBook('book-attention', '深度工作', '卡尔·纽波特'),
  yearBook('book-thinking', '思考，快与慢', '丹尼尔·卡尼曼', { lastOpenedAt: '2026-08-02T00:00:00.000Z' }),
  yearBook('book-chaos', '混乱', '汤姆·凯利', { shelfStatus: 'reading', progress: 0.6 }),
]

const mockNotes: LibraryNote[] = [
  yearNote('n1'),
  yearNote('n2', {
    bookId: 'book-thinking',
    bookTitle: '思考，快与慢',
    title: '系统一是惰性的',
    content: '系统一会自动接管判断，除非你刻意让系统二上线。',
    quote: '懒惰不是道德缺陷，而是认知默认设置。',
    tags: ['认知', '决策'],
    createdAt: '2026-05-20T12:00:00.000Z',
  }),
  yearNote('n3', {
    bookId: 'book-chaos',
    bookTitle: '混乱',
    kind: 'claim',
    title: '适度的混乱激发创造力',
    content: '秩序让人高效，混乱让人意外地想起无关的东西。',
    quote: null,
    quoteVerified: false,
    tags: ['创造力', '注意力'],
    createdAt: '2026-09-02T12:00:00.000Z',
  }),
]

const mockPublications: Publication[] = [
  {
    id: 'pub-1',
    contentId: 'content-1',
    platform: 'xiaohongshu',
    platformCustom: null,
    url: null,
    publishedAt: '2026-06-01',
    note: null,
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
  },
]

const mockReadingDays: Record<string, number> = {
  '2026-01-05': 1800,
  '2026-03-14': 5400,
  '2026-05-20': 3600,
  '2026-05-21': 2400,
  '2026-09-02': 4200,
}

const overrides: Partial<ReadingApi> = {
  // 固定 plan 模式不读笔记；这里只兜住「保存/复制」按钮的点击（mock 不真落盘）。
  saveImages: async (images) => ({ saved: true, path: '/tmp/story-year-report', count: images.length }),
  saveImage: async () => ({ saved: true, path: '/tmp/story-year-report.png' }),
  copyImage: async () => undefined,
}

function YearReportWithMock(): JSX.Element | null {
  const ready = useApiMock(overrides)
  const plan = useMemo<XhsCarouselPlan | null>(() => {
    if (!ready || typeof document === 'undefined') return null
    const report = buildYearReport(
      {
        books: mockBooks,
        notes: mockNotes,
        readingDays: mockReadingDays,
        publications: mockPublications,
        contentCreatedAts: ['2026-04-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z'],
        aiSummary: '这一年，你把注意力还给了长文。',
      },
      2026,
    )
    try {
      return planYearReportCarousel(report, { brand: '@页边的你', measure: defaultMeasureContext() })
    } catch {
      return null
    }
  }, [ready])
  if (!plan) return null
  return (
    <XhsCarouselDialog
      fixedPlan={plan}
      headingOverride="2026 年度读书报告"
      filePrefix="页边-2026-"
      exportFolderName="2026 年度读书报告"
      onClose={fn()}
    />
  )
}

const meta = {
  title: '小红书 / YearReportPreview',
  component: YearReportWithMock,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component: '年度读书报告预览：本地数据组装的 6–9 张 1080×1440 卡片，复用小红书轮播的排版与导出链路。',
      },
    },
  },
  tags: ['autodocs'],
} satisfies Meta<typeof YearReportWithMock>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  name: '年度报告 · 2026',
}
