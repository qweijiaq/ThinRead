import type { CitationMeta } from '../../shared/types.js'
import { formatCitation } from './citation.js'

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
function yearOf(date: string | null | undefined): string {
  const match = /(^|\D)(\d{4})(?!\d)/.exec(date ?? '')
  const year = match?.[2] ? Number(match[2]) : Number.NaN
  if (!Number.isFinite(year) || year < 1000 || year > 2999) return 'n.d.'
  return String(year)
}

/**
 * 发布包（`publish-package.ts`）用的引用文本。
 *
 * 这里原来有一整套与 `citation.ts` 并行的 APA / BibTeX / RIS 生成逻辑：键名规则、转义策略、
 * 缺失值兜底都不同，而且本文件版本更弱（`clean()` 遇到 NULL 列直接抛 TypeError、空标题产出
 * `佚名. (2026). .`、bibtex slug 只认 ASCII 与 CJK 所以日文/俄文/带重音标题全部退化成同一个
 * `thinread-note`，同一个 .bib 里重复键会让文献管理器报 duplicate entry）。修一处漏一处的
 * 分叉已经出现过，所以这里改成 `formatCitation` 的薄封装：格式规则只剩一份。
 *
 * 只保留两件本文件独有的事：把 `date` 归一成**经过区间校验**的年份（`formatCitation` 的
 * `meta.year` 是原样透传的，`ISBN 978-1234567897` 会被当成 1234），以及 APA 分支结尾不带换行
 * （调用方自己控制行尾）。
 */
function toMeta(input: CitationInput): CitationMeta {
  return {
    // SQLite 列可以是 NULL、IPC/导入数据也可能缺字段：运行期并不受 TS 类型约束。
    title: input.title ?? '',
    author: input.author ?? '',
    year: yearOf(input.date),
    publisher: '',
    url: '',
    doi: '',
  }
}

/** 生成 APA 格式引用文本。 */
export function apaCitation(input: CitationInput): string {
  return formatCitation('apa', toMeta(input)).trimEnd()
}

/** 生成 BibTeX 格式引用文本。 */
export function bibtexCitation(input: CitationInput): string {
  return formatCitation('bibtex', toMeta(input))
}

/** 生成 RIS 格式引用文本。 */
export function risCitation(input: CitationInput): string {
  return formatCitation('ris', toMeta(input))
}
