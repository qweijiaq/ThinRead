import type { ChapterMeta, ReadingPlanDay } from '../../shared/types.js'

/** 中文深读大致按每分钟 400 字估算，只用于排计划，不做精确阅读速度承诺。 */
export const CHARS_PER_MINUTE = 400

/** 生成阅读计划的本地日期键。 */
export function readingPlanDateKey(date = new Date()): string {
  const safe = Number.isNaN(date.getTime()) ? new Date() : date
  return `${safe.getFullYear()}-${String(safe.getMonth() + 1).padStart(2, '0')}-${String(safe.getDate()).padStart(2, '0')}`
}

/**
 * 解析 `YYYY-MM-DD`，非法输入返回 null。
 * 以前直接 `Number(part)` + `(month || 1)`：空串/非补零/非法格式会得到 NaN 日期，
 * `readingPlanDateKey` 于是返回 `NaN-NaN-NaN`，计划里每天的日期都一样且非法，
 * 还会被 `saveReadingPlan` 持久化；`month === 0` 这类明显非法值也被静默当成 1 月。
 */
function parseReadingPlanDateKey(dateKey: string): Date | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(dateKey.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (!Number.isFinite(year) || month < 1 || month > 12 || day < 1 || day > 31) return null
  const date = new Date(year, month - 1, day)
  // 回读校验挡住 2 月 30 日这类「会被 Date 自动进位」的非法日期。
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return date
}

/** 在 `dateKey` 上加减天数。输入非法时以今天为基准，避免把 `NaN-NaN-NaN` 传下去。 */
export function addReadingPlanDays(dateKey: string, offset: number): string {
  const base = parseReadingPlanDateKey(dateKey) ?? new Date()
  const delta = Number.isFinite(offset) ? Math.trunc(offset) : 0
  return readingPlanDateKey(new Date(base.getFullYear(), base.getMonth(), base.getDate() + delta))
}

/** 根据字符数估算阅读分钟数。 */
export function readingPlanMinutes(chars: number): number {
  // `chars` 来自 IPC / 导入器的章节统计，运行时可能是 `undefined` / `NaN`。
  // `Math.max(1, NaN)` 仍是 NaN（max 不会把 NaN 当 0），返回值被
  // `ReadingPlanDialog` / `Library` 直接渲染成「约 NaN 分钟」，所以先做有限性归一。
  const safe = Number.isFinite(chars) ? chars : 0
  return Math.max(1, Math.round(safe / CHARS_PER_MINUTE))
}

/**
 * 按每天可读分钟数，把可见章节按原顺序连续分到各天。
 * 这是本地计算，不调用模型，也不改动书籍或笔记。
 */
export function buildReadingPlan(
  chapters: ChapterMeta[],
  startDate = readingPlanDateKey(),
  dailyMinutes = 30,
): ReadingPlanDay[] {
  const minutes = Math.min(1440, Math.max(1, Math.floor(Number(dailyMinutes) || 30)))
  const target = minutes * CHARS_PER_MINUTE
  const readable = chapters
    .filter((chapter) => !chapter.hidden && chapter.chars > 0)
    .sort((a, b) => a.idx - b.idx)
  const days: ReadingPlanDay[] = []
  let chapterIds: string[] = []
  let chars = 0

  /** 将当前累积的章节收尾为一天阅读计划。 */
  function flush(): void {
    if (chapterIds.length === 0) return
    days.push({ date: addReadingPlanDays(startDate, days.length), chapterIds, chars })
    chapterIds = []
    chars = 0
  }

  // 循环开头不需要再判 `chars >= target`：每轮收尾的 `flush()` 已保证 `chapterIds` 为空、
  // `chars === 0`，而 `target = minutes * 400 >= 400 > 0`，所以那个判断永远不成立
  // （原先写过一次，只让人误以为这里存在「跨天累积」的处理）。
  for (const chapter of readable) {
    chapterIds.push(chapter.id)
    chars += chapter.chars
    if (chars >= target) flush()
  }
  flush()
  return days
}

/** 统计阅读计划中已完成的日期集合。 */
export function readingPlanDoneDays(days: ReadingPlanDay[], done: string[]): number {
  const finished = new Set(done)
  return days.filter((day) => day.chapterIds.length > 0 && day.chapterIds.every((id) => finished.has(id))).length
}
