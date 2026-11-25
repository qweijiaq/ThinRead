import { t } from '../lib/i18n.js'
export interface CitationInput {
  title: string
  author: string
  date: string
}

/**
 * 取引用年份。只在「看起来就是日期」的位置取四位数字，并限制在合理年份区间：
 * 以前用裸 `/\d{4}/`，ISBN（`978-1234567897`）、毫秒时间戳（`1730000000000`）、
 * 编号（`Issue 12345`）都会被当成 1234/1730 年。
 * 取不到时输出 APA 惯例的 `n.d.`，而不是把「当前年份」当事实写进导出文件。
 */
function yearOf(date: string): string {
  const match = /(^|\D)(\d{4})(?!\d)/.exec(date)
  const year = match?.[2] ? Number(match[2]) : Number.NaN
  if (!Number.isFinite(year) || year < 1000 || year > 2999) return 'n.d.'
  return String(year)
}

function clean(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * BibTeX 特殊字符转义。以前直接 `.replace(/[{}]/g, '')` 删掉大括号，既丢原信息，
 * 又让 `%`、`\`、`&`、`#`、`_` 原样写进 .bib：`%` 会把后面内容当注释吃掉，
 * 其余字符会让 bibtex 编译直接报错。做法与 `citation.ts` 的 `bibtexEscape` 保持一致。
 */
const BIBTEX_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  '#': '\\#',
  '_': '\\_',
}

function bibtexEscape(value: string): string {
  return value.replace(/[\\{}&%#_]/g, (char) => BIBTEX_ESCAPES[char] ?? char)
}

export function apaCitation(input: CitationInput): string {
  const author = clean(input.author) || t('佚名')
  return `${author}. (${yearOf(input.date)}). ${clean(input.title)}.`
}

export function bibtexCitation(input: CitationInput): string {
  const slug =
    clean(input.title)
      .toLowerCase()
      .replace(/[^a-z0-9一-鿿]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'thinread-note'
  const author = bibtexEscape(clean(input.author))
  const title = bibtexEscape(clean(input.title))
  return [
    `@book{${slug},`,
    `  title = {${title}},`,
    ...(author ? [`  author = {${author}},`] : []),
    `  year = {${yearOf(input.date)}},`,
    '  note = {Reading notes generated with ThinRead}',
    '}',
    '',
  ].join('\n')
}

export function risCitation(input: CitationInput): string {
  const author = clean(input.author)
  const lines = ['TY  - BOOK', `TI  - ${clean(input.title)}`]
  if (author) lines.push(`AU  - ${author}`)
  lines.push(`PY  - ${yearOf(input.date)}`, 'ER  - ', '')
  return lines.join('\n')
}
