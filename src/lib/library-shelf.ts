import type { BookSummary, ReadingPlanRecord } from '../../shared/types.js'

export interface TodayPlanItem {
  plan: ReadingPlanRecord
  book: BookSummary
  chapterIds: string[]
  firstChapterId: string
  chars: number
  total: number
  done: number
}

/** 首页「继续阅读」：排除已归档的书，按最近打开时间取第一本未读完且在读中的书。 */
export function selectContinueBook(books: readonly BookSummary[]): BookSummary | null {
  return (
    books
      .filter((book) => book.shelfStatus !== 'archived' && book.currentChapterId && book.progress < 1)
      .sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))[0] ?? null
  )
}

/**
 * 首页「今日阅读计划」：只取 `today` 当天仍有未完成章节的计划；
 * 完成数只统计计划内章节，保证不会出现 `done > total`。
 */
export function selectTodayPlans(
  books: readonly BookSummary[],
  plans: readonly ReadingPlanRecord[],
  today: string,
  limit = 3,
): TodayPlanItem[] {
  const bookMap = new Map(books.map((book) => [book.id, book]))
  const items: TodayPlanItem[] = []
  for (const plan of plans) {
    const book = bookMap.get(plan.bookId)
    if (!book) continue
    const done = new Set(plan.done)
    const day = plan.days.find((item) => item.date === today && item.chapterIds.some((id) => !done.has(id)))
    if (!day) continue
    const planChapterIds = new Set(plan.days.flatMap((item) => item.chapterIds))
    const total = planChapterIds.size
    if (total === 0) continue
    const completed = [...planChapterIds].filter((id) => done.has(id)).length
    const remaining = day.chapterIds.filter((id) => !done.has(id))
    items.push({
      plan,
      book,
      chapterIds: remaining,
      firstChapterId: remaining[0] ?? day.chapterIds[0]!,
      chars: Math.round((day.chars * remaining.length) / Math.max(1, day.chapterIds.length)),
      total,
      done: completed,
    })
    if (items.length >= limit) break
  }
  return items
}
