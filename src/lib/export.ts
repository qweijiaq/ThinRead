import type { Note } from '../../shared/types.js'
import { t } from './i18n.js'

const DIVERGENCE_LABELS: Record<string, string> = {
  boundary: t('边界'),
  crossbook: t('跨书'),
  transfer: t('触类'),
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
      if (card.divergences.length > 0) {
        lines.push('', `**${t('延伸')}**`)
        for (const divergence of card.divergences) {
          lines.push(`- ${t(DIVERGENCE_LABELS[divergence.type] ?? divergence.type)}: ${divergence.text}`)
        }
      }
      return lines.join('\n')
    })
    blocks.push('---', `## ${t('核心卡片')}`, cards.join('\n\n'))
  }

  return `${blocks.filter((block) => block.trim()).join('\n\n')}\n`
}

export function markdownFilename(bookTitle: string, chapterTitle: string): string {
  const base = `${bookTitle} ${chapterTitle}`
    .replace(/[\\/:*?"<>|#%{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return `${base || 'reading-note'}.md`
}

/** 本地日期，避免 UTC 与用户所在时区相差一天。 */
export function todayStamp(): string {
  const date = new Date()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}
