import { t } from '../lib/i18n.js'
import type { ContentItem, ContentKind } from '../../shared/types.js'

/**
 * 内容类型的显示文案。这里只存中文原文，**不要**在模块顶层调用 `t()`：
 * 模块级常量在首次 import 时就被固化为当时的语言，`setLocale()` 不会让它重算，
 * 切语言后仍是旧语言；而且调用点还会再 `t()` 一次，形成中英双重翻译。
 * 翻译交给调用点（`t(CONTENT_KIND_LABELS[kind])`）按当前 locale 求值。
 */
export const CONTENT_KIND_LABELS: Record<ContentKind, string> = {
  report: '报告',
  chat: '对话',
  quiz: '出题',
  notes: '笔记',
  format: '排版',
  compose: '整本成稿',
  suggestion: '整理建议',
  pdf: 'PDF 页',
  graph: '关系图',
  other: '其他',
}

/** 把不同工具的 JSON 内容转成可读 Markdown，供预览、复制和存为笔记。 */
export function contentToMarkdown(item: ContentItem): string {
  if (item.kind === 'chat') {
    try {
      const parsed = JSON.parse(item.content) as { turns?: Array<{ role?: string; content?: string }> }
      if (Array.isArray(parsed.turns)) {
        const markdown = parsed.turns
          .map((turn) => `**${turn.role === 'user' ? t('我') : t('助手')}**：${turn.content ?? ''}`)
          .join('\n\n')
        // 空数组 / 全是空内容时不要返回空串：那会让预览、复制、存为笔记全部变空白。
        if (markdown.trim()) return markdown
      }
    } catch {
      // 旧格式直接显示原文。
    }
  }
  if (item.kind === 'quiz') {
    try {
      const parsed = JSON.parse(item.content) as {
        quiz?: { questions?: Array<Record<string, unknown>> }
        questions?: Array<Record<string, unknown>>
      }
      const questions = parsed.quiz?.questions ?? parsed.questions
      if (Array.isArray(questions)) {
        const markdown = questions
          .map((question, index) => {
            const title = typeof question.question === 'string' ? question.question : ''
            const answer = typeof question.answer === 'string' ? question.answer : ''
            const source = typeof question.source === 'string' ? question.source : ''
            // Markdown 结构标记（`**`、`\n\n`）留在模板里，只把纯文案交给 t()：
            // 词典里少一个 `**` 就会渲染成字面星号。title 为空时也不再产出 `1. ****`。
            const heading = title ? `**${title}**` : ''
            return `${index + 1}. ${heading}\n\n${t('参考答案：')}${answer}${source ? `\n\n${t('依据：')}${source}` : ''}`
          })
          .join('\n\n')
        if (markdown.trim()) return markdown
      }
    } catch {
      // 旧格式直接显示原文。
    }
  }
  if (item.kind === 'notes') {
    try {
      const parsed = JSON.parse(item.content) as { notes?: Array<Record<string, unknown>> }
      if (Array.isArray(parsed.notes)) {
        const markdown = parsed.notes
          .filter((note) => typeof note.content === 'string' && note.content.trim())
          .map((note) => {
            const title = typeof note.title === 'string' ? note.title : ''
            return `${title ? `### ${title}\n\n` : ''}${note.content as string}`
          })
          .join('\n\n')
        if (markdown.trim()) return markdown
      }
    } catch {
      // 旧格式直接显示原文。
    }
  }
  if (item.kind === 'graph') {
    try {
      const parsed = JSON.parse(item.content) as {
        title?: string
        genre?: string
        summary?: string
        plot?: string
        nodes?: Array<{ label?: string; kind?: string; role?: string; importance?: number; identity?: string; rank?: string; affiliation?: string; aliases?: string[]; realWorld?: boolean; encyclopedia?: string; description?: string; chapters?: string[] }>
        edges?: Array<{ source?: string; target?: string; label?: string; description?: string; chapters?: string[] }>
      }
      if (Array.isArray(parsed.nodes) && parsed.nodes.length > 0) {
        const lines = [
          parsed.title ? `# ${parsed.title}` : '',
          parsed.genre ? `${t('体裁：')}${parsed.genre}` : '',
          parsed.summary ?? '',
          parsed.plot ?? '',
          `## ${t('节点')}`,
          ...parsed.nodes.map((node) => {
            const facts = [node.identity, node.rank, node.affiliation].filter(Boolean).join(' / ')
            const wiki = node.encyclopedia ? `\n  ${t('百科：')}${node.encyclopedia}` : ''
            const chapters = node.chapters?.length ? `\n  ${t('出处：')}${node.chapters.join('、')}` : ''
            return `- ${node.label ?? t('未命名')}（${node.kind ?? 'other'}${node.role ? ` · ${node.role}` : ''}${node.importance ? `${t(' · 重要度 ')}${node.importance}` : ''}${facts ? ` · ${facts}` : ''}）：${node.description ?? ''}${wiki}${chapters}`
          }),
          `## ${t('关系')}`,
          ...(parsed.edges ?? []).map((edge) => `- ${edge.source ?? ''} — ${edge.label ?? t('关系')} — ${edge.target ?? ''}${edge.description ? `：${edge.description}` : ''}${edge.chapters?.length ? `${t('（出处：')}${edge.chapters.join('、')}）` : ''}`),
        ].filter(Boolean)
        const markdown = lines.join('\n')
        if (markdown.trim()) return markdown
      }
    } catch {
      // 旧格式直接显示原文。
    }
  }
  if (item.kind === 'compose') {
    try {
      const parsed = JSON.parse(item.content) as { markdown?: string }
      if (typeof parsed.markdown === 'string' && parsed.markdown.trim()) return parsed.markdown
    } catch {
      // 旧格式直接显示原文。
    }
  }
  if (item.kind === 'pdf') {
    try {
      const parsed = JSON.parse(item.content) as { result?: { markdown?: string } }
      const markdown = parsed.result?.markdown
      if (typeof markdown === 'string' && markdown.trim()) return markdown
    } catch {
      // 旧格式直接显示原文。
    }
  }
  if (item.kind === 'format') {
    try {
      const parsed = JSON.parse(item.content) as { note?: string; removed?: unknown[] }
      const note = typeof parsed.note === 'string' ? parsed.note.trim() : ''
      if (note) return note
      // 没有移除内容时不要输出「本次排版移除了 0 处内容。」，交给下面的原文回退。
      if (Array.isArray(parsed.removed) && parsed.removed.length > 0) {
        return `${t('本次排版移除了 ')}${parsed.removed.length}${t(' 处内容。')}`
      }
    } catch {
      // 旧格式直接显示原文。
    }
  }
  return item.content
}

export function contentSnippet(item: ContentItem, length = 140): string {
  return contentToMarkdown(item).replace(/\s+/g, ' ').trim().slice(0, length)
}
