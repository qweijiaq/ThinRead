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
