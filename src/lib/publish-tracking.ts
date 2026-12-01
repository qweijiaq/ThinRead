import {
  PUBLISH_PLATFORMS,
  PUBLISH_PLATFORM_LABELS,
  PUBLISH_PLATFORM_SHORTS,
  type Publication,
  type PublishPlatform,
} from '../../shared/types.js'

/**
 * 发表台账的纯逻辑：徽标内容、逾期判定、平台分布。
 *
 * 全部不碰 `window` / `bridge` / `t()`，因此可以在 node:test 里直接跑（渲染组件依赖 IPC，
 * 测试环境里没有 bridge）。显示名一律返回**中文原文 key**，由调用处在渲染时 `t()`：
 * 模块顶层调 `t()` 会把 import 那一刻的语言固化（`check:i18n-scope` 会拦）。
 */

/** 内容库徽标最多列几个平台缩写，超出用计数收尾（一行里挤 5 个以上缩写读不出东西）。 */
export const PLATFORM_BADGE_LIMIT = 3

function parseCalendarDate(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null
  const time = new Date(`${text}T00:00:00`).getTime()
  return Number.isNaN(time) ? null : time
}

/** 本地日历日 `YYYY-MM-DD`（与 `src/lib/export.ts` 的 `todayStamp()` 同形，这里接受任意 Date）。 */
export function calendarStamp(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * 连载是否逾期：设了目标日期、日期已经过去、且这条内容一条发表记录都没有。
 *
 * 「已过」按严格小于今天算——目标日期就是今天时还不算逾期，否则用户当天打开列表就看到一片逾期标记。
 * 坏日期（不是合法日历日）不参与判定：宁可不提醒，也不要把没设过日期的内容标成逾期。
 */
export function isSeriesOverdue(
  seriesDate: string | null | undefined,
  publicationCount: number,
  today: string = calendarStamp(),
): boolean {
  if (publicationCount > 0) return false
  const target = parseCalendarDate(seriesDate)
  const now = parseCalendarDate(today)
  if (target === null || now === null) return false
  return target < now
}

/** 平台显示名（中文原文 key，渲染处 `t()`）；「其他」显示自填名，没有就退回「其他」。 */
export function platformLabelOf(platform: PublishPlatform, platformCustom?: string | null): string {
  if (platform === 'other') return platformCustom?.trim() || PUBLISH_PLATFORM_LABELS.other
  return PUBLISH_PLATFORM_LABELS[platform]
}

/** 列表徽标用的缩写；「其他」的自填名取首字，避免一个缩写位塞进整条平台名。 */
export function platformShortOf(platform: PublishPlatform, platformCustom?: string | null): string {
  if (platform === 'other') {
    const custom = platformCustom?.trim()
    // 码点切分：`custom[0]` 会把 emoji / 生僻字（代理对）劈成乱码半字符。
    const first = custom ? [...custom][0] : ''
    return first ? first.toUpperCase() : PUBLISH_PLATFORM_SHORTS.other
  }
  return PUBLISH_PLATFORM_SHORTS[platform]
}

export interface PublicationBadgeView {
  /** 这条内容的发表次数。 */
  count: number
  /** 徽标上显示的缩写，最多 `PLATFORM_BADGE_LIMIT` 个、同平台去重。 */
  shorts: string[]
  /** 悬停说明用的平台名（已按 `translate` 本地化）。 */
  labels: string[]
}

/**
 * 一条内容的发表徽标视图；没有记录时返回 `null`（调用方据此不渲染徽标位）。
 *
 * `translate` 由调用方注入 `t`：这里只负责挑平台名和排序，保持纯函数可测。
 */
export function publicationBadgeView(
  publications: readonly Publication[],
  translate: (source: string) => string = (source) => source,
): PublicationBadgeView | null {
  if (publications.length === 0) return null
  const shorts: string[] = []
  const labels: string[] = []
  const seen = new Set<string>()
  for (const item of publications) {
    const key = `${item.platform}:${item.platformCustom ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    const label = platformLabelOf(item.platform, item.platformCustom)
    labels.push(translate(label))
    if (shorts.length < PLATFORM_BADGE_LIMIT) shorts.push(platformShortOf(item.platform, item.platformCustom))
  }
  return { count: publications.length, shorts, labels }
}

export interface PlatformShare {
  platform: PublishPlatform
  platformCustom: string | null
  /** 已本地化前的中文原文 key（渲染处 `t()`）。 */
  label: string
  short: string
  count: number
}

/**
 * 按平台聚合的发表分布（统计页用）。
 *
 * 「其他」按自填名分开计：把「豆瓣小组」「个人网站」并进同一个「其他」桶，
 * 看到的分布就把两种完全不同的渠道当成一件事。
 * 排序：次数多的在前，同次数按平台枚举的定义顺序，保证同一份数据每次渲染顺序一致。
 */
export function platformDistribution(publications: readonly Publication[]): PlatformShare[] {
  const groups = new Map<string, PlatformShare>()
  for (const item of publications) {
    const key = `${item.platform}:${item.platformCustom ?? ''}`
    const current = groups.get(key)
    if (current) {
      current.count += 1
      continue
    }
    groups.set(key, {
      platform: item.platform,
      platformCustom: item.platformCustom ?? null,
      label: platformLabelOf(item.platform, item.platformCustom),
      short: platformShortOf(item.platform, item.platformCustom),
      count: 1,
    })
  }
  // 顺序直接用 `PUBLISH_PLATFORMS` 的下标：不再另抄一份平台清单（抄一份就会漂移）。
  return [...groups.values()].sort(
    (a, b) =>
      b.count - a.count ||
      PUBLISH_PLATFORMS.indexOf(a.platform) - PUBLISH_PLATFORMS.indexOf(b.platform),
  )
}

/** 台账行的悬停/朗读说明：`2026-11-03 · 公众号 · 备注`（平台名由调用方翻译后传入）。 */
export function publicationDetailLine(item: Publication, translatedLabel: string): string {
  const parts = [item.publishedAt, translatedLabel]
  if (item.url) parts.push(item.url)
  if (item.note) parts.push(item.note)
  return parts.filter(Boolean).join(' · ')
}

/** 日期字符串是否可展示（坏值直接显示原文，不渲染成 `Invalid Date`）。 */
export function displayableDate(value: string | null | undefined): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text) return ''
  return parseCalendarDate(text) !== null ? text : text.slice(0, 10)
}
