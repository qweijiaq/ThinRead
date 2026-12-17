import assert from 'node:assert/strict'
import test from 'node:test'

import type { BookSummary, ReadingPlanRecord } from '../shared/types.js'
import { selectContinueBook, selectTodayPlans } from '../src/lib/library-shelf.js'

function book(overrides: Partial<BookSummary>): BookSummary {
  return {
    id: 'b1',
    title: '书',
    author: '',
    format: 'epub',
    genre: 'auto',
    hasCover: false,
    chapterCount: 2,
    hiddenChapterCount: 0,
    noteCount: 0,
    totalChars: 2000,
    readChars: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    lastOpenedAt: null,
    currentChapterId: null,
    currentChapterIdx: 0,
    progress: 0,
    shelfStatus: 'reading',
    ...overrides,
  }
}

function plan(overrides: Partial<ReadingPlanRecord>): ReadingPlanRecord {
  return {
    bookId: 'b1',
    startDate: '2026-12-15',
    dailyMinutes: 30,
    days: [{ date: '2026-12-15', chapterIds: ['c1', 'c2'], chars: 2000 }],
    done: [],
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  }
}

test('selectContinueBook ignores archived books even when most recently opened', () => {
  const archived = book({
    id: 'archived',
    shelfStatus: 'archived',
    currentChapterId: 'c1',
    progress: 0.5,
    lastOpenedAt: '2026-12-15T10:00:00.000Z',
  })
  const reading = book({
    id: 'reading',
    shelfStatus: 'reading',
    currentChapterId: 'c1',
    progress: 0.2,
    lastOpenedAt: '2026-12-14T10:00:00.000Z',
  })
  assert.equal(selectContinueBook([archived, reading])?.id, 'reading')
  assert.equal(selectContinueBook([archived]), null)
})

test('selectTodayPlans only uses today and never reports done above total', () => {
  const books = [book({ id: 'b1' })]
  const futureOnly = plan({
    bookId: 'b1',
    days: [{ date: '2026-12-16', chapterIds: ['c1'], chars: 1000 }],
  })
  const staleDone = plan({
    bookId: 'b2',
    days: [
      { date: '2026-12-15', chapterIds: ['c1', 'c2'], chars: 2000 },
      { date: '2026-12-16', chapterIds: ['c3'], chars: 1000 },
    ],
    // 已勾选的 id 不在计划章节里时，不能把 done 直接取 plan.done.length。
    done: ['c1', 'ghost-1', 'ghost-2', 'ghost-3'],
  })
  const booksWithB2 = [...books, book({ id: 'b2' })]
  const items = selectTodayPlans(booksWithB2, [futureOnly, staleDone], '2026-12-15')
  assert.equal(items.length, 1)
  assert.equal(items[0]?.plan.bookId, 'b2')
  assert.equal(items[0]?.total, 3)
  assert.equal(items[0]?.done, 1)
  assert.deepEqual(items[0]?.chapterIds, ['c2'])
})

test('selectTodayPlans skips fully completed days and respects limit', () => {
  const books = [book({ id: 'b1' }), book({ id: 'b2' }), book({ id: 'b3' }), book({ id: 'b4' })]
  const plans = ['b1', 'b2', 'b3', 'b4'].map((bookId) =>
    plan({ bookId, days: [{ date: '2026-12-15', chapterIds: [`${bookId}-c1`], chars: 1000 }] }),
  )
  const donePlan = plan({
    bookId: 'b1',
    days: [{ date: '2026-12-15', chapterIds: ['b1-c1'], chars: 1000 }],
    done: ['b1-c1'],
  })
  const items = selectTodayPlans(books, [donePlan, ...plans.slice(1)], '2026-12-15')
  assert.equal(items.length, 3)
  assert.deepEqual(items.map((item) => item.plan.bookId), ['b2', 'b3', 'b4'])
})
