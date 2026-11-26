import type { Note } from '../../shared/types.js'

/**
 * `tags` 在 `Note` 上是必填的 `string[]`，但笔记来自 SQLite 反序列化并跨 IPC 边界：
 * 旧版本行、导入数据、同步合并结果都可能缺字段或带非字符串项，直接 `.flatMap((n) => n.tags)`
 * 会在 `undefined` 上抛 TypeError，连带整个笔记面板渲染失败。
 */
function tagsOf(note: Note): string[] {
  const tags: unknown = note.tags
  if (!Array.isArray(tags)) return []
  return tags.filter((tag): tag is string => typeof tag === 'string')
}

export function relatedNotes(activeChapterId: string | null, notes: Note[], allNotes: Note[]): Note[] {
  const chapterNotes = notes.filter((note) => note.chapterId === activeChapterId)
  const tags = new Set(chapterNotes.flatMap(tagsOf))
  if (tags.size === 0) return []
  return allNotes
    .filter((note) => note.chapterId !== activeChapterId && tagsOf(note).some((tag) => tags.has(tag)))
    .slice(0, 6)
}

export function findNoteByTitle(title: string, notes: Note[]): Note | null {
  return notes.find((note) => note.title === title) ?? null
}

export function snippet(value: string | null | undefined, length = 60): string {
  // 调用方传的是 `note.content` 等来自持久层/IPC 的字段，历史数据可能为 null/undefined；
  // 旧实现在 `value.replace(...)` 处抛 TypeError，`NotesPanel` / `NotesLibrary` 都在渲染路径里
  // 直接调用它，一条坏数据就能让整个列表白屏。
  const flat = String(value ?? '').replace(/\s+/g, ' ').trim()
  // 按码点截断：`slice(0, length)` 按 UTF-16 码元切，截断点落在代理对中间时（微信读书/Kindle
  // 摘录里的 emoji、部分生僻字）会留下孤立代理项，界面显示成乱码方块。
  const chars = Array.from(flat)
  if (chars.length <= length) return flat
  const head = chars.slice(0, length).join('')
  // 英文单词被拦腰切断时回退到上一个空格；中文没有词间空格，按码点截断即可。
  if (/[A-Za-z0-9]$/.test(head)) {
    const boundary = head.lastIndexOf(' ')
    if (boundary > 0) return `${head.slice(0, boundary)}…`
  }
  return `${head.trimEnd()}…`
}
