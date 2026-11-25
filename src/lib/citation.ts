import { t } from '../lib/i18n.js'
import type { CitationMeta, CitationStyle } from '../../shared/types.js'

function clean(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function trimTrailingDot(value: string): string {
  return value.replace(/[.。]+$/, '')
}

/**
 * BibTeX 特殊字符的转义表。反斜杠必须一起处理：值里出现 `C:\dir` 或末尾单个 `\` 时，
 * 不转义反斜杠会让后面拼上的 `}` 被它转义掉，产出大括号不平衡的 .bib 文件
 * （BibTeX / Zotero 直接解析失败）。`&` `%` `#` `_` 不转义会让 bibtex 编译报错，
 * 其中 `%` 还会把后面的内容当注释吃掉。
 *
 * 一次性正则替换而不是多次 replace：`\textbackslash{}` 结果里带大括号，
 * 分步替换会被后一步再转义一遍。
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

function citationKey(meta: CitationMeta): string {
  const author = clean(meta.author)
    .split(/[\s,，、]+/)
    .find(Boolean)
    ?.replace(/[^\p{L}\p{N}]/gu, '')
  const title = clean(meta.title)
    .split(/\s+/)
    .find(Boolean)
    ?.replace(/[^\p{L}\p{N}]/gu, '')
  return `${author || 'thinread'}${clean(meta.year) || 'nd'}${title || 'book'}`.slice(0, 64)
}

export function formatCitation(style: CitationStyle, meta: CitationMeta): string {
  const title = trimTrailingDot(clean(meta.title)) || t('未命名')
  const author = trimTrailingDot(clean(meta.author)) || t('佚名')
  const year = clean(meta.year) || 'n.d.'
  const publisher = trimTrailingDot(clean(meta.publisher))
  const url = clean(meta.url)
  const doi = clean(meta.doi)

  if (style === 'bibtex') {
    const fields: Array<[string, string]> = [
      ['author', author],
      ['title', title],
      ['year', clean(meta.year)],
      ['publisher', publisher],
      ['url', url],
      ['doi', doi],
    ]
    const body = fields
      .filter(([, value]) => value)
      .map(([key, value]) => `  ${key} = {${bibtexEscape(value)}}`)
      .join(',\n')
    return `@book{${citationKey(meta)},\n${body}\n}\n`
  }

  if (style === 'ris') {
    const lines = [
      'TY  - BOOK',
      `AU  - ${author}`,
      `TI  - ${title}`,
      `PY  - ${clean(meta.year)}`,
      `PB  - ${publisher}`,
      `UR  - ${url}`,
      `DO  - ${doi}`,
      'ER  - ',
    ]
    return `${lines.filter((line) => !/^(PY|PB|UR|DO)  - $/.test(line)).join('\n')}\n`
  }

  const parts = [`${author}.`, `(${year}).`, `${title}.`]
  if (publisher) parts.push(`${publisher}.`)
  if (url) parts.push(url)
  if (doi) parts.push(`https://doi.org/${doi}`)
  return `${parts.join(' ')}\n`
}

export function citationExtension(style: CitationStyle): 'bib' | 'ris' | 'txt' {
  return style === 'bibtex' ? 'bib' : style === 'ris' ? 'ris' : 'txt'
}

export function citationFilename(style: CitationStyle, meta: CitationMeta): string {
  const base = clean(meta.title)
    .replace(/[\\/:*?"<>|#%{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return `${base || 'citation'}.${citationExtension(style)}`
}
