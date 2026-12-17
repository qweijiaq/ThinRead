import { DEFAULT_READER_STYLE } from '../shared/types.js'
import type { ReaderStyle } from '../shared/types.js'

/** 与 `ReaderStyle.theme` 联合类型保持同步；写入前据此做白名单校验。 */
const READER_THEMES: readonly ReaderStyle['theme'][] = ['paper', 'plain', 'warm', 'folio', 'night']

/**
 * 「真的是数字」才接受：`Number(null)`/`Number('')`/`Number(false)`/`Number([])` 全等于 0，
 * 而 0 是有限数，于是 `fontSize: null` 会被 clamp 钳到区间下界 14（默认 17）、
 * `fontWeight: null` → 300（默认 400）、`maxWidth: null` → 520（默认 720）。
 * 老版本行、字段缺失或写入半截的数据就这样被「悄悄改掉排版」，而不是回退默认值。
 * 数字字符串（如 IPC 传过来的 `"18"`）仍然接受。
 */
function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** 取数 + 钳位；`fallback` 只在「根本不是数字」时使用（不是「超出范围」时）。 */
function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = toFiniteNumber(value)
  if (parsed === null) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/** 规范化阅读器样式。 */
export function normalizeReaderStyle(input: unknown): ReaderStyle {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<ReaderStyle>
  return {
    fontFamily: raw.fontFamily === 'serif' || raw.fontFamily === 'sans' ? raw.fontFamily : DEFAULT_READER_STYLE.fontFamily,
    fontSize: clamp(raw.fontSize, 14, 24, DEFAULT_READER_STYLE.fontSize),
    lineHeight: clamp(raw.lineHeight, 1.4, 2.6, DEFAULT_READER_STYLE.lineHeight),
    paragraphSpacing: clamp(raw.paragraphSpacing, 0.2, 2, DEFAULT_READER_STYLE.paragraphSpacing),
    letterSpacing: clamp(raw.letterSpacing, 0, 2, DEFAULT_READER_STYLE.letterSpacing),
    fontWeight: clamp(raw.fontWeight, 300, 600, DEFAULT_READER_STYLE.fontWeight),
    // 与其余字段同一策略：缺字段时取 DEFAULT_READER_STYLE。原来的 `raw.indent !== false`
    // 让「字段缺失」等于 true，于是 `parseStyleJson('{"fontSize":18}')` 会突然打开首行缩进，
    // 与「恢复默认」（DEFAULT_READER_STYLE.indent === false）结果相反。
    indent: typeof raw.indent === 'boolean' ? raw.indent : DEFAULT_READER_STYLE.indent,
    maxWidth: clamp(raw.maxWidth, 520, 980, DEFAULT_READER_STYLE.maxWidth),
    theme: READER_THEMES.includes(raw.theme as ReaderStyle['theme'])
      ? (raw.theme as ReaderStyle['theme'])
      : DEFAULT_READER_STYLE.theme,
  }
}

/** 解析样式JSON。 */
export function parseStyleJson(raw: string | null): ReaderStyle {
  if (!raw) return { ...DEFAULT_READER_STYLE }
  try {
    return normalizeReaderStyle(JSON.parse(raw) as unknown)
  } catch {
    return { ...DEFAULT_READER_STYLE }
  }
}
