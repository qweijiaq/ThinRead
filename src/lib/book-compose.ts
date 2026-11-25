import type { BookComposeResult, BookGenerationProgress, LabArtifact } from '../../shared/types.js'

export interface GenerationView {
  running: boolean
  done: number
  total: number
  title: string
  status: BookGenerationProgress['status'] | null
  message: string
}

export const EMPTY_GENERATION: GenerationView = {
  running: false,
  done: 0,
  total: 0,
  title: '',
  status: null,
  message: '',
}

export function parseComposeArtifact(artifact: LabArtifact | null): BookComposeResult | null {
  if (!artifact) return null
  let parsed: unknown = null
  let structured = false
  try {
    parsed = JSON.parse(artifact.content)
    structured = Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed)
  } catch {
    // 旧版本只存了 Markdown 正文，解析失败即视为纯文本。
    structured = false
  }
  if (structured) {
    const record = parsed as Partial<BookComposeResult>
    if (typeof record.markdown === 'string' && record.markdown.trim()) {
      return {
        title: typeof record.title === 'string' ? record.title : artifact.title,
        markdown: record.markdown,
        sourceChapters: Number(record.sourceChapters) || 0,
        sourceChars: Number(record.sourceChars) || 0,
        outputChars: Number(record.outputChars) || record.markdown.length,
        durationMs: Number(record.durationMs) || 0,
        usage: record.usage,
        promptVersion: typeof record.promptVersion === 'string' ? record.promptVersion : undefined,
        model: typeof record.model === 'string' ? record.model : '',
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : artifact.createdAt,
        options: record.options ?? { length: 'tight', voice: 'calm' },
      }
    }
    // 结构化数据但缺少正文（写入中断、字段被裁剪）：返回 null 让界面走「该版本无正文」，
    // 绝不能把 JSON 原文当 Markdown 交给编辑器 —— 用户点保存就会把它写成新的正文版本。
    return null
  }
  return {
    title: artifact.title,
    markdown: artifact.content,
    sourceChapters: 0,
    sourceChars: 0,
    outputChars: artifact.content.length,
    durationMs: 0,
    model: '',
    createdAt: artifact.createdAt,
    options: { length: 'tight', voice: 'calm' },
  }
}

export function versionLabel(artifact: LabArtifact): string {
  const date = new Date(artifact.createdAt)
  const stamp = Number.isNaN(date.getTime())
    ? artifact.createdAt
    : `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return `${stamp} · ${artifact.title}`
}

