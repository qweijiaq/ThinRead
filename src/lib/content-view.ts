import { countUnit, t } from '../lib/i18n.js'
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
        const count = parsed.removed.length
        // 整句 + `{count}` 占位符：原来拆成「本次排版移除了 」+ 数字 + 「 处内容。」三段翻译，
        // 英文语序（"This run removed N items."）根本拼不出来，key 里还带首尾空格
        // （词典少写一个空格就静默回退中文）。单复数交给 countUnit：中文恒用复数那一份。
        const template = countUnit(
          count,
          t('本次排版移除了 {count} 处内容。'),
          t('本次排版移除了 1 处内容。'),
        )
        return template.replace('{count}', String(count))
      }
    } catch {
      // 旧格式直接显示原文。
    }
  }
  return item.content
}

interface SnippetCacheEntry {
  kind: ContentKind
  content: string
  /** 归一化空白后的正文，按码位拆好，取前 N 个字符不必再整体扫描一遍。 */
  chars: string[]
}

/**
 * `contentSnippet` 在列表里逐行调用，而它要先把整段 JSON 解析成 Markdown
 * （`contentToMarkdown` 会对 PDF 页/整本成稿这类数百 KB 的内容做 `JSON.parse` 与全文拼接）。
 * 按 item 对象做 `WeakMap` 缓存：引用不变就复用，引用变了（重新拉取/编辑后替换）自动失效；
 * 同时比对 `kind` 与 `content`，防止同一个对象被就地改写后拿到旧结果。
 */
const snippetCache = new WeakMap<ContentItem, SnippetCacheEntry>()

/** 读取或计算内容条目的摘要字符缓存。 */
function snippetChars(item: ContentItem): string[] {
  const cached = snippetCache.get(item)
  if (cached && cached.kind === item.kind && cached.content === item.content) return cached.chars
  const chars = Array.from(contentToMarkdown(item).replace(/\s+/g, ' ').trim())
  snippetCache.set(item, { kind: item.kind, content: item.content, chars })
  return chars
}

/** 生成内容条目的纯文本摘要。 */
export function contentSnippet(item: ContentItem, length = 140): string {
  const limit = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 140
  // 必须按码位截断：`slice` 按 UTF-16 码元切，第 140 位落在 emoji 等代理对中间时
  // 会产出半个字符（显示成 `?`）。
  return snippetChars(item).slice(0, limit).join('')
}
