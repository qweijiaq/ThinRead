import assert from 'node:assert/strict'
import test from 'node:test'

import type { BookSummary, LibraryNote, Publication } from '../shared/types.js'
import { buildYearReport, extractSummaryLine, isFinishedBook, yearsWithData, YEAR_REPORT_SEED } from '../src/lib/year-report.js'

function book(
  id: string,
  title: string,
  overrides: Partial<BookSummary> = {},
): BookSummary {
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

function note(
  id: string,
  overrides: Partial<LibraryNote> = {},
): LibraryNote {
  return {
    id,
    bookId: 'b1',
    chapterId: 'c1',
    kind: 'point',
    title: `标题${id}`,
    content: '这是一条知识卡片的内容，包含一个观点。',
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

const EMPTY_INPUT = { books: [] as BookSummary[], notes: [] as LibraryNote[], readingDays: {} as Record<string, number>, publications: [] as Publication[], contentCreatedAts: [] as string[] }

test('empty library degrades to cover + closing only, with hasData false', () => {
  const report = buildYearReport(EMPTY_INPUT, 2026)
  assert.equal(report.hasData, false)
  assert.deepEqual(report.slides.map((slide) => slide.kind), ['cover', 'closing'])
  assert.equal(report.stats.cardsCreated, 0)
  assert.equal(report.stats.topConcepts.length, 0)
})

test('invalid or out-of-range years produce an empty report instead of throwing', () => {
  for (const bad of [NaN, 123, 2026.5]) {
    const report = buildYearReport({ ...EMPTY_INPUT, notes: [note('n1')] }, bad)
    assert.equal(report.hasData, false)
    assert.ok(report.warnings.length > 0)
  }
})

test('data from other years is excluded (notes, books, days, publications, drafts)', () => {
  const input = {
    books: [
      book('b1', '今年读完', { shelfStatus: 'finished', lastOpenedAt: '2026-11-01T00:00:00.000Z' }),
      book('b2', '去年读完', { shelfStatus: 'finished', lastOpenedAt: '2025-11-01T00:00:00.000Z' }),
    ],
    notes: [
      note('n2026', { bookId: 'b1', bookTitle: '今年读完', createdAt: '2026-02-02T00:00:00.000Z' }),
      note('n2025', { bookId: 'b2', bookTitle: '去年读完', createdAt: '2025-12-31T23:30:00.000Z' }),
    ],
    readingDays: { '2026-03-01': 600, '2025-12-31': 9999, '2026-03-02': 1200, 'bad-key': 5000, '2026-03-03': Number.NaN },
    publications: [publication('p1', 'c1', '2026-04-01'), publication('p2', 'c1', '2025-04-01')],
    contentCreatedAts: ['2026-04-02T00:00:00.000Z', '2025-04-02T00:00:00.000Z'],
  }
  const report = buildYearReport(input, 2026)
  assert.deepEqual(report.stats.finishedBooks.map((item) => item.id), ['b1'])
  assert.equal(report.stats.notesCreated, 1)
  assert.equal(report.stats.totalSeconds, 1800)
  assert.equal(report.stats.activeDays, 2)
  assert.deepEqual(report.stats.bestDay, { date: '2026-03-02', seconds: 1200 })
  assert.equal(report.stats.publicationsCount, 1)
  assert.equal(report.stats.draftsCreated, 1)
})

test('finished definition: shelf status finished or progress >= 1, stamped by lastOpenedAt/createdAt', () => {
  assert.equal(isFinishedBook(book('x', 'x', { shelfStatus: 'finished' })), true)
  assert.equal(isFinishedBook(book('y', 'y', { progress: 1 })), true)
  assert.equal(isFinishedBook(book('z', 'z', { progress: 0.99 })), false)
  const input = {
    ...EMPTY_INPUT,
    books: [
      book('a', '进度读完', { progress: 1, lastOpenedAt: null, createdAt: '2026-01-05T00:00:00.000Z' }),
      book('b', '读了一半', { progress: 0.4, lastOpenedAt: '2026-02-05T00:00:00.000Z' }),
    ],
  }
  const report = buildYearReport(input, 2026)
  assert.deepEqual(report.stats.finishedBooks.map((item) => item.id), ['a'])
})

test('fewer than five concepts keeps what exists and counts cross-book echoes', () => {
  const input = {
    ...EMPTY_INPUT,
    notes: [
      note('n1', { bookId: 'b1', tags: ['习惯'] }),
      note('n2', { bookId: 'b2', bookTitle: '书名乙', tags: ['习惯', '决策'] }),
      note('n3', { bookId: 'b2', bookTitle: '书名乙', tags: [''] }),
    ],
  }
  const report = buildYearReport(input, 2026)
  assert.equal(report.stats.topConcepts.length, 2)
  assert.deepEqual(report.stats.topConcepts[0], { tag: '习惯', count: 2, bookCount: 2 })
  assert.equal(report.stats.echoCount, 1)
})

test('golden quotes: empty when nothing verified; deterministic sampling regardless of input order', () => {
  const candidates = Array.from({ length: 12 }, (_, index) =>
    note(`q${index}`, { quote: `金句原文 ${index}`, quoteVerified: true }),
  )
  const input = { ...EMPTY_INPUT, notes: candidates }
  const first = buildYearReport(input, 2026)
  const second = buildYearReport({ ...input, notes: [...candidates].reverse() }, 2026)
  assert.equal(first.stats.quoteSamples.length, 3)
  assert.deepEqual(first.stats.quoteSamples, second.stats.quoteSamples)
  // 同一 seed 常量被固定：抽样不是每次现编的随机数。
  assert.equal(YEAR_REPORT_SEED, 0x5eed1a7e)

  const noQuotes = buildYearReport({ ...EMPTY_INPUT, notes: [note('n1', { quote: '有引用但没核对', quoteVerified: false })] }, 2026)
  assert.equal(noQuotes.stats.quoteSamples.length, 0)
  assert.equal(noQuotes.slides.some((slide) => slide.kind === 'quotes'), false)
})

test('no publications leaves the output slide out; with drafts it renders counts', () => {
  const withoutOutput = buildYearReport(EMPTY_INPUT, 2026)
  assert.equal(withoutOutput.slides.some((slide) => slide.kind === 'output'), false)
  const withDrafts = buildYearReport(
    { ...EMPTY_INPUT, contentCreatedAts: ['2026-05-05T00:00:00.000Z'], publications: [publication('p1', 'c1', '2026-05-06'), publication('p2', 'c2', '2026-05-07')] },
    2026,
  )
  const outputSlide = withDrafts.slides.find((slide) => slide.kind === 'output')
  assert.ok(outputSlide)
  assert.equal(withDrafts.stats.draftsCreated, 1)
  assert.equal(withDrafts.stats.publicationsCount, 2)
  assert.equal(withDrafts.stats.publishedContents, 2)
})

test('slides stay within the 6–9 budget even with every section and the AI line', () => {
  const input = {
    books: [book('b1', '甲', { shelfStatus: 'finished' })],
    notes: [
      note('n1', { bookId: 'b1', bookTitle: '甲', quote: '原文一句', quoteVerified: true }),
      note('n2', { bookId: 'b1', bookTitle: '甲', kind: 'claim' as const, tags: ['决策'] }),
    ],
    readingDays: { '2026-01-02': 900 },
    publications: [publication('p1', 'c1', '2026-02-01')],
    contentCreatedAts: ['2026-02-01T00:00:00.000Z'],
    aiSummary: '今年你把注意力还给了长文。',
  }
  const report = buildYearReport(input, 2026)
  assert.ok(report.slides.length >= 6 && report.slides.length <= 9)
  assert.deepEqual(report.slides.map((slide) => slide.kind), [
    'cover',
    'books',
    'time',
    'knowledge',
    'output',
    'quotes',
    'ai',
    'closing',
  ])
  assert.equal(report.slides[6]?.lines[0], '今年你把注意力还给了长文。')
})

test('AI slide disappears without the toggle, closing carries the top quote', () => {
  const report = buildYearReport({
    books: [],
    notes: [note('n1', { quote: '最重要的那句', quoteVerified: true })],
    readingDays: {},
    publications: [],
    contentCreatedAts: [],
  }, 2026)
  assert.equal(report.slides.some((slide) => slide.kind === 'ai'), false)
  const closing = report.slides.at(-1)!
  assert.equal(closing.quote, '“最重要的那句”')
})

test('yearsWithData unions every data source plus the current year', () => {
  const years = yearsWithData({
    books: [book('b1', 'x', { lastOpenedAt: '2024-05-01T00:00:00.000Z' })],
    notes: [note('n1', { createdAt: '2026-01-01T00:00:00.000Z' })],
    readingDays: { '2025-07-07': 100 },
    publications: [publication('p1', 'c1', '2023-01-01')],
    contentCreatedAts: [],
  })
  const current = new Date().getFullYear()
  assert.ok(years.includes(2024) && years.includes(2025) && years.includes(2026) && years.includes(2023))
  assert.ok(years.includes(current))
  assert.deepEqual([...years].sort((a, b) => b - a), years)
})

test('extractSummaryLine strips markdown and clips to one short sentence', () => {
  assert.equal(extractSummaryLine('## 年度阅读报告\n\n今年你读完了 12 本书。其余内容不应该进来。'), '今年你读完了 12 本书。')
  assert.equal(extractSummaryLine('没有标点的一行短话'), '没有标点的一行短话')
  assert.equal(extractSummaryLine('   '), '')
  assert.ok(extractSummaryLine('很长'.repeat(80)).length <= 96)
})
