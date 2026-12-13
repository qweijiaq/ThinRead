import { getLocale } from '../lib/i18n.js'

/**
 * 界面语言的 BCP 47 标签。
 *
 * 回收站（书/章节/笔记）与 WebDAV 面板原来各自写死 `toLocaleString('zh-CN', …)`：
 * 英文界面下日期仍按中文习惯排版，而且同一套格式在四个文件里各存了一份，
 * 改一处等于要改四处（#226/#227）。
 */
function localeTag(): string {
  return getLocale() === 'zh' ? 'zh-CN' : 'en-US'
}

/**
 * 列表里的短时间（月-日 时:分）。两种语言共用同一组字段，
 * `2-digit` 保证表格里的时间列宽度一致。
 * 解析失败的原样返回输入——这些值来自本地库，旧数据/手工改过的记录里可能有非 ISO 串。
 */
export function shortDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString(localeTag(), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** 完整时间（含年份），24 小时制：快照列表与「上次推送/恢复」要靠它精确对齐。 */
export function fullDateTime(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(localeTag(), { hour12: false })
}

/**
 * 相对时间（准则 #12）：列表里显示「刚刚 / 5 分钟前 / 2 小时前 / 昨天 / 3 天前」，
 * 完整时间放进 `title`，鼠标悬停与读屏都能拿到精确值。
 *
 * 返回 `{ label, full }` 而不是裸字符串：调用点必须同时挂 `title`，否则「5 分钟前」
 * 之后用户再也查不到具体时刻。`label` 为空串表示输入不可解析——调用方直接回退原值显示。
 */
export function relativeDateTime(value: string, now: Date = new Date()): { label: string; full: string } {
  const date = new Date(value)
  const full = fullDateTime(value)
  if (!value || Number.isNaN(date.getTime())) return { label: '', full: value }
  const diffMs = now.getTime() - date.getTime()
  const zh = getLocale() === 'zh'
  // 未来时间（时钟偏移、手工改过的记录）不编造「-3 分钟前」，直接给绝对日期。
  if (diffMs < 0) return { label: shortDateTime(value), full }
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 1) return { label: zh ? '刚刚' : 'just now', full }
  if (minutes < 60) return { label: zh ? `${minutes} 分钟前` : `${minutes} min ago`, full }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { label: zh ? `${hours} 小时前` : `${hours} h ago`, full }
  const days = Math.floor(hours / 24)
  if (days === 1) return { label: zh ? '昨天' : 'yesterday', full }
  if (days < 7) return { label: zh ? `${days} 天前` : `${days} days ago`, full }
  return { label: shortDateTime(value), full }
}
