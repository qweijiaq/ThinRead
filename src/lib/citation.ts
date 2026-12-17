import { t } from '../lib/i18n.js'
import type { CitationMeta, CitationStyle } from '../../shared/types.js'

/** 清理数据。 */
function clean(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

/** 修剪末尾句点。 */
function trimTrailingDot(value: string): string {
  return value.replace(/[.。]+$/, '')
}

/**
 * DOI 常见三种形态：`10.x/y`、`doi:10.x/y`、`https://doi.org/10.x/y`（或 dx.doi.org）。
 * 统一剥成纯 DOI，否则 APA 会拼出 `https://doi.org/https://doi.org/...` 的坏链接，
 * BibTeX/RIS 写入非纯 DOI 后文献管理器也识别不了。
 */
function normalizeDoi(value: string | null | undefined): string {
  return clean(value)
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim()
}

/**
 * 从年份元数据里提取四位年份。导入的年份可能是 `1998, 2003`、`n.d.`、`c1998`
 * 或带 `#`/`%`/大括号，直接拼进 citation key 会提前终止 key、写坏整条 BibTeX 记录。
 * 用前后非数字断言只取独立四位数字（`12345` 不会被截成 `1234`）。
 */
function citationYear(value: string | null | undefined): string {
  const match = clean(value).match(/(?<!\d)\d{4}(?!\d)/)
  return match ? match[0] : ''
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

/** 转义 BibTeX 字段中的特殊字符。 */
function bibtexEscape(value: string): string {
  return value.replace(/[\\{}&%#_]/g, (char) => BIBTEX_ESCAPES[char] ?? char)
}

/** 根据引用元数据生成唯一引用键。 */
function citationKey(meta: CitationMeta): string {
  const author = clean(meta.author)
    .split(/[\s,，、]+/)
    .find(Boolean)
    ?.replace(/[^\p{L}\p{N}]/gu, '')
  const title = clean(meta.title)
    .split(/\s+/)
    .find(Boolean)
    ?.replace(/[^\p{L}\p{N}]/gu, '')
  return `${author || 'thinread'}${citationYear(meta.year) || 'nd'}${title || 'book'}`.slice(0, 64)
}

/** 格式化引用。 */
export function formatCitation(style: CitationStyle, meta: CitationMeta): string {
  // 机器可读格式（BibTeX / RIS）保留原值：`Smith, J.` 这类姓名缩写、`U.S.` 结尾的句点
  // 都是元数据的一部分，无差别 trimTrailingDot 会把它们截成 `Smith, J` / `U.S`。
  // 只有 APA 展示分支需要处理结尾标点。
  const title = clean(meta.title) || t('未命名')
  const author = clean(meta.author) || t('佚名')
  const year = clean(meta.year) || 'n.d.'
  const publisher = clean(meta.publisher)
  const url = clean(meta.url)
  const doi = normalizeDoi(meta.doi)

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

  const parts = [`${trimTrailingDot(author)}.`, `(${year}).`, `${trimTrailingDot(title)}.`]
  if (publisher) parts.push(`${trimTrailingDot(publisher)}.`)
  if (url) parts.push(url)
  if (doi) parts.push(`https://doi.org/${doi}`)
  return `${parts.join(' ')}\n`
}

/** 返回引用格式对应的文件扩展名。 */
export function citationExtension(style: CitationStyle): 'bib' | 'ris' | 'txt' {
  return style === 'bibtex' ? 'bib' : style === 'ris' ? 'ris' : 'txt'
}

/** 生成引用文件的下载文件名。 */
export function citationFilename(style: CitationStyle, meta: CitationMeta): string {
  const base = clean(meta.title)
    .replace(/[\\/:*?"<>|#%{}]/g, ' ')
    // 控制字符（含 `\u0000`）必须一起过滤：标题来自网页/电子书元数据，`\0` 会让主进程的
    // `dialog.showSaveDialog` 与随后的 `fs` 写入拿到非法路径（ERR_INVALID_ARG_VALUE），
    // 用户只会看到「导出失败」；其余控制字符会生成终端里不可读的文件名。
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    // 截断之后再 trim 一次：`slice` 可能正好落在空格上，留下以空格结尾的文件名
    // （macOS 共享目录 / SMB 会直接拒绝）。
    .trim()
  return `${base || 'citation'}.${citationExtension(style)}`
}
