import { DEFAULT_READER_STYLE } from '../shared/types.js'
import type { ReaderStyle } from '../shared/types.js'

/** 与 `ReaderStyle.theme` 联合类型保持同步；写入前据此做白名单校验。 */
const READER_THEMES: readonly ReaderStyle['theme'][] = ['paper', 'plain', 'warm', 'folio', 'night']

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function normalizeReaderStyle(input: unknown): ReaderStyle {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<ReaderStyle>
  return {
    fontFamily: raw.fontFamily === 'sans' ? 'sans' : 'serif',
    fontSize: clamp(Number(raw.fontSize), 14, 24, DEFAULT_READER_STYLE.fontSize),
    lineHeight: clamp(Number(raw.lineHeight), 1.4, 2.6, DEFAULT_READER_STYLE.lineHeight),
    paragraphSpacing: clamp(
      Number(raw.paragraphSpacing),
      0.2,
      2,
      DEFAULT_READER_STYLE.paragraphSpacing,
    ),
    letterSpacing: clamp(Number(raw.letterSpacing), 0, 2, DEFAULT_READER_STYLE.letterSpacing),
    fontWeight: clamp(Number(raw.fontWeight), 300, 600, DEFAULT_READER_STYLE.fontWeight),
    indent: raw.indent !== false,
    maxWidth: clamp(Number(raw.maxWidth), 520, 980, DEFAULT_READER_STYLE.maxWidth),
    theme: READER_THEMES.includes(raw.theme as ReaderStyle['theme'])
      ? (raw.theme as ReaderStyle['theme'])
      : DEFAULT_READER_STYLE.theme,
  }
}

export function parseStyleJson(raw: string | null): ReaderStyle {
  if (!raw) return { ...DEFAULT_READER_STYLE }
  try {
    return normalizeReaderStyle(JSON.parse(raw) as unknown)
  } catch {
    return { ...DEFAULT_READER_STYLE }
  }
}
