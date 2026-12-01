import assert from 'node:assert/strict'
import test from 'node:test'

import { createCanvas } from '@napi-rs/canvas'

import type { BookSummary, LibraryNote, Publication } from '../shared/types.js'
import { planYearReportCarousel, renderXhsPage, xhsPageFilename } from '../src/lib/xhs-carousel.js'
import { buildYearReport } from '../src/lib/year-report.js'

function book(id: string, title: string, overrides: Partial<BookSummary> = {}): BookSummary {
  return {
    id,
    title,
    author: '作者',
    format: 'epub',
    genre: 'other',
    hasCover: false,
    chapterCount: 10,
    hiddenChapterCount: 0,
    noteCount: 0,
    totalChars: 100_000,
    readChars: 50_000,
    createdAt: '2025-01-01T00:00:00.000Z',
    lastOpenedAt: '2026-06-01T00:00:00.000Z',
    currentChapterId: null,
    currentChapterIdx: 0,
    progress: 0.5,
    shelfStatus: 'reading',
    ...overrides,
  }
}

function note(id: string, overrides: Partial<LibraryNote> = {}): LibraryNote {
  return {
    id,
    bookId: 'b1',
    chapterId: 'c1',
    kind: 'point',
    title: `标题${id}`,
    content: '这是一条知识卡片的内容。',
    quote: null,
    quoteVerified: false,
    author: 'ai',
    edited: false,
    tags: ['习惯'],
    section: null,
    importance: null,
    role: null,
    divergences: [],
    createdAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z',
    bookTitle: '书名甲',
    chapterTitle: '第一章',
    ...overrides,
  }
}

function publication(id: string, contentId: string, publishedAt: string): Publication {
  return {
    id,
    contentId,
    platform: 'xiaohongshu',
    platformCustom: null,
    url: null,
    publishedAt,
    note: null,
    createdAt: `${publishedAt}T08:00:00.000Z`,
    updatedAt: `${publishedAt}T08:00:00.000Z`,
  }
}

function measure() {
  const canvas = createCanvas(1080, 1440)
  const ctx = canvas.getContext('2d')
  return { canvas, ctx: ctx as unknown as CanvasRenderingContext2D }
}

function fullReport() {
  return buildYearReport(
    {
      books: [
        book('b1', '思考快与慢', { shelfStatus: 'finished' }),
        book('b2', '混乱', { shelfStatus: 'finished', lastOpenedAt: '2026-12-01T00:00:00.000Z' }),
      ],
      notes: [
        note('n1', { bookId: 'b1', bookTitle: '思考快与慢', quote: '系统一是惰性的。', quoteVerified: true }),
        note('n2', { bookId: 'b2', bookTitle: '混乱', tags: ['决策', '习惯'] }),
        note('n3', { bookId: 'b1', bookTitle: '思考快与慢', kind: 'claim' }),
      ],
      readingDays: { '2026-03-14': 5400, '2026-03-15': 1800, '2026-08-01': 900 },
      publications: [publication('p1', 'c1', '2026-04-01')],
      contentCreatedAts: ['2026-04-02T00:00:00.000Z', '2026-06-06T00:00:00.000Z'],
      aiSummary: '这一年，你把注意力还给了长文。',
    },
    2026,
  )
}

test('year report fits 6-9 pages with cover first and closing last', () => {
  const { ctx } = measure()
  const report = fullReport()
  const plan = planYearReportCarousel(report, { measure: ctx, brand: '@页边' })
  assert.ok(plan.pages.length >= 6 && plan.pages.length <= 9, `页数 ${plan.pages.length} 应在 6–9 之间`)
  assert.equal(plan.pages[0]?.kind, 'cover')
  assert.equal(plan.pages.at(-1)?.kind, 'closing')
  assert.equal(plan.totalCards, plan.cards.length)
  assert.equal(plan.coveredCards, plan.cards.length)
  assert.equal(plan.title, '2026 年度读书报告')
  assert.ok(plan.overlay?.stat && plan.overlay.stat.length > 0)
  assert.equal(plan.overlay?.closingHeading, '明年，继续在页边读。')
  assert.equal(plan.warnings.length, 0)
})

test('renders every year-report page at 1080 x 1440 without throwing', () => {
  const { canvas, ctx } = measure()
  const plan = planYearReportCarousel(fullReport(), { measure: ctx })
  for (let index = 0; index < plan.pages.length; index++) {
    renderXhsPage(canvas as unknown as HTMLCanvasElement, plan, index, 'ink')
    assert.equal(canvas.width, 1080)
    assert.equal(canvas.height, 1440)
  }
})

test('paper theme and long-card continuation still stay renderable and covered', () => {
  const { canvas, ctx } = measure()
  const report = buildYearReport(
    {
      books: [book('b1', '长书', { shelfStatus: 'finished' })],
      notes: [note('n1', { bookId: 'b1', bookTitle: '长书', tags: ['习惯', '决策', '系统', '边界', '认知'] })],
      readingDays: { '2026-05-05': 3600 },
      publications: [],
      contentCreatedAts: [],
    },
    2026,
  )
  const plan = planYearReportCarousel(report, { measure: ctx })
  // 标签胶囊每卡最多 4 个（与 normalizeCard 同口径的截断在 cardFromSlide 里）。
  assert.equal(plan.cards.every((card) => card.tags.length <= 4), true)
  for (let index = 0; index < plan.pages.length; index++) {
    renderXhsPage(canvas as unknown as HTMLCanvasElement, plan, index, 'paper')
  }
  const ids = plan.pages.flatMap((page) => page.parts.map((part) => part.cardId))
  assert.deepEqual(new Set(ids), new Set(plan.cards.map((card) => card.id)))
})

test('filenames carry the year prefix for the export path', () => {
  const { ctx } = measure()
  const plan = planYearReportCarousel(fullReport(), { measure: ctx })
  const prefix = '页边-2026-'
  assert.equal(xhsPageFilename(plan, 0, prefix).startsWith('页边-2026-01-封面'), true)
  assert.equal(xhsPageFilename(plan, plan.pages.length - 1, prefix).startsWith(`页边-2026-0${plan.pages.length}-结尾`), true)
  // 不传前缀时读书笔记链路的文件名口径不变。
  assert.equal(xhsPageFilename(plan, 0).startsWith('页边-01-'), true)
})
