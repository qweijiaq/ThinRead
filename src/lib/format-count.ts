import { getLocale, t } from './i18n.js'

/** 字数/字符数的统一展示：中文按「万」缩写，英文按 k chars。 */
export function formatCharCount(value: number): string {
  if (getLocale() === 'en') {
    return value >= 10000 ? `${(value / 1000).toFixed(1)}k chars` : `${value.toLocaleString()} chars`
  }
  if (value >= 10000) {
    const wan = value / 10000
    return `${wan >= 100 ? Math.round(wan) : wan.toFixed(1)}${t(' 万字')}`
  }
  return `${value.toLocaleString()}${t(' 字')}`
}
