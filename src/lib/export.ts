import type { DivergenceType, Note } from '../../shared/types.js'
import { t } from './i18n.js'

/**
 * 只存中文原文，翻译在渲染处做 `t()`：模块顶层调 `t()` 会把文案固化在「首次 import 时的
 * 语言」上（`setLocale()` 不会重新求值本模块的常量），用户切到英文后导出的延伸标签仍是中文。
 * 类型写成 `Record<DivergenceType, string>`，`shared/types.ts` 新增延伸类型时编译期就会报缺项。
 */
const DIVERGENCE_LABELS: Record<DivergenceType, string> = {
  boundary: '边界',
  crossbook: '跨书',
  transfer: '触类',
}

export interface MarkdownExportArgs {
  bookTitle: string
  author?: string | null
  chapterTitle: string
  date: string
  condensed: Note
  cards: Note[]
  includeCards: boolean
}

/** 标题行必须保持单行且简短：换行会破坏 Markdown 结构，`#` 开头会被当成新的标题层级。 */
function oneLineHeading(value: string, max = 60): string {
  const flat = value
    .replace(/\s+/g, ' ')
    .replace(/^[#>\s]+/, '')
    .trim()
  if (!flat) return ''
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}…` : flat
}

/** 卡片标题为空时用正文首句充当标题，正文本身仍然完整输出。 */
function leadingSentence(value: string, max = 40): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  const match = /^[^。！？!?；;.]{1,80}[。！？!?；;.]?/.exec(flat)
  const sentence = (match?.[0] ?? flat).trim()
  if (!sentence) return ''
  return sentence.length > max ? `${sentence.slice(0, max).trimEnd()}…` : sentence
}

/** 导出给博客用的读薄稿；卡片只在显式要求时附在文末。 */
export function buildChapterMarkdown(args: MarkdownExportArgs): string {
  const blocks: string[] = [
    `# ${args.chapterTitle}`,
    `> ${t('《')}${args.bookTitle}${t('》')}${args.author ? ` · ${args.author}` : ''} · ${args.date}`,
    args.condensed.content.trim(),
  ]

  if (args.includeCards && args.cards.length > 0) {
    const cards = args.cards.map((card, index) => {
      // 标题始终单行、简短：以前标题与正文重复（含空标题）时会把整段正文压成一行塞进 `###`，
      // 正文又不再输出，导出后段落/列表结构全部丢失，还把标题层级撑坏。
      const heading = oneLineHeading(card.title) || leadingSentence(card.content) || t('未命名')
      const lines = [`### ${index + 1}. ${heading}`]
      if (card.content.trim()) lines.push(card.content.trim())
      if (card.role) lines.push(`- **${t('在文中的作用')}**: ${card.role}`)
      if (card.quote) lines.push(`- **${t('原文依据')}**: ${card.quote}`)
      if (card.divergences?.length) {
        lines.push('', `**${t('延伸')}**`)
        for (const divergence of card.divergences) {
          // `type` 源自 AI 输出 / 数据库 JSON 字符串，可能是 `toString`、`constructor` 这类原型
          // 属性名：直接下标取值会命中原型链上的函数（真值，`??` 挡不住），把
          // `function toString() { [native code] }` 写进用户导出的 Markdown。先确认是自有属性。
          const label = Object.hasOwn(DIVERGENCE_LABELS, divergence.type)
            ? DIVERGENCE_LABELS[divergence.type]
            : divergence.type
          lines.push(`- ${t(label)}: ${divergence.text}`)
        }
      }
      return lines.join('\n')
    })
    blocks.push('---', `## ${t('核心卡片')}`, cards.join('\n\n'))
  }

  return `${blocks.filter((block) => block.trim()).join('\n\n')}\n`
}

/**
 * 导出文件名的主干清洗，三处导出（Markdown / HTML / PDF）共用同一套规则：
 * 1. 控制字符（`\u0000` 起）先换成空格——主进程只做 `path.basename`，不会替我们清掉；
 * 2. 各平台保留字符换成空格并折叠空白；
 * 3. 按码点截断（`Array.from`），避免在 emoji / 生僻字的代理对中间切断留下孤立代理；
 * 4. 去掉结尾的点和空格：Windows/NTFS 会静默剥离，留着会让实际文件名与预期不一致。
 */
export function safeFileBase(value: string, max = 80): string {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|#%{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return Array.from(cleaned).slice(0, max).join('').replace(/[.\s]+$/, '') || 'reading-note'
}

/** 生成章节 Markdown 导出文件名。 */
export function markdownFilename(bookTitle: string, chapterTitle: string): string {
  return `${safeFileBase(`${bookTitle} ${chapterTitle}`)}.md`
}

/** 本地日期，避免 UTC 与用户所在时区相差一天。 */
export function todayStamp(): string {
  const date = new Date()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}
