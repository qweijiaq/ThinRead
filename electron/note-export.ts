import fs from 'node:fs'
import path from 'node:path'

import type { LibraryFilter, LibraryNote, NotesExportResult } from '../shared/types.js'
import { getBookSummary, listLibraryNotesPage } from './db.js'

/** 将字符串安全编码为 YAML 标量。 */
function yamlString(value: string): string {
  return JSON.stringify(value)
}

/** Windows 保留设备名：即使带上 `.md` 后缀，`CON.md` 依然无法创建。 */
const RESERVED_FILE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** 清理文件名中的非法字符与控制字符。 */
function sanitizeFileName(value: string): string {
  const cleaned = value
    // 控制字符（含 \u0000）不可见、会让 writeFile 直接抛 EINVAL：先替换成空格再归一空白。
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|#%{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // 结尾的点和空格在 Windows 上非法（资源管理器也建不出来），跨平台导入会直接失败。
    .replace(/[. ]+$/, '')
  // 按码点截断：slice 以 UTF-16 码元计数，切在代理对中间会写出孤立代理项，落盘即 U+FFFD。
  const trimmed = Array.from(cleaned).slice(0, 90).join('')
  if (!trimmed) return '未命名笔记'
  return RESERVED_FILE_NAME.test(trimmed.split('.')[0] ?? '') ? `_${trimmed}` : trimmed
}

/** 生成导出文件名使用的日期时间戳。 */
function stamp(date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  return `${date.getFullYear()}${month}${day}-${hours}${minutes}${seconds}`
}

/** 生成指向笔记所在章节的深链路径。 */
function deepLink(note: LibraryNote): string {
  const chapter = note.chapterId ? `/chapter/${note.chapterId}` : ''
  return `thinread://book/${note.bookId}${chapter}`
}

/** 将笔记转换为带 frontmatter 的 Markdown 导出文本。 */
function noteMarkdown(note: LibraryNote, author: string): string {
  const frontmatter = [
    '---',
    `title: ${yamlString(note.title)}`,
    `book: ${yamlString(note.bookTitle)}`,
    ...(author ? [`author: ${yamlString(author)}`] : []),
    ...(note.chapterTitle ? [`chapter: ${yamlString(note.chapterTitle)}`] : []),
    `kind: ${note.kind}`,
    `tags: [${note.tags.map(yamlString).join(', ')}]`,
    `quote_verified: ${note.quoteVerified}`,
    `author_type: ${note.author}`,
    `edited: ${note.edited}`,
    ...(note.importance ? [`importance: ${note.importance}`] : []),
    `created: ${note.createdAt}`,
    `updated: ${note.updatedAt}`,
    `source: ${yamlString(deepLink(note))}`,
    '---',
    '',
  ]
  const quote = note.quote
    ? `> ${note.quote.replace(/\r?\n/g, '\n> ')}\n\n`
    : ''
  const divergences =
    note.divergences.length > 0
      ? `\n\n## 延伸\n\n${note.divergences
          .map((item) => `- **${item.type}**：${item.text}`)
          .join('\n')}`
      : ''
  return `${frontmatter.join('\n')}# ${note.title}\n\n${quote}${note.content}${divergences}\n`
}

/** 把当前筛选出的笔记写成 Obsidian/Notion 可导入的 Markdown 文件夹。 */
export function exportNotesMarkdown(directory: string, filter: LibraryFilter = {}): NotesExportResult {
  const notes: LibraryNote[] = []
  let offset = 0
  while (true) {
    const page = listLibraryNotesPage({ ...filter, limit: 200, offset })
    notes.push(...page.items)
    if (page.items.length === 0 || notes.length >= page.total) break
    offset += page.items.length
  }
  if (notes.length === 0) {
    return { saved: false, path: null, count: 0 }
  }
  // 目录名精确到秒，同一秒内连续导出两次会复用同一个目录，而 `used` 去重集合是从零开始的：
  // 新一批同名文件会直接覆盖上一批（旧导出丢失），返回的 count 也和目录内容不符。
  fs.mkdirSync(directory, { recursive: true })
  const base = `ThinRead-notes-${stamp()}`
  let root = path.join(directory, base)
  let rootSuffix = 2
  while (true) {
    try {
      // 不用 `recursive: true`：目录已存在时它不会报错，正好丢掉「已存在」这个信号。
      fs.mkdirSync(root)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      root = path.join(directory, `${base}-${rootSuffix++}`)
    }
  }
  const authors = new Map<string, string>()
  // `index.md` 在循环之后无条件写出；先把名字占住，否则书名叫「index」的笔记会被静默覆盖
  // （macOS 默认 APFS 大小写不敏感，`Index.md` 同样会撞上）。
  const used = new Set<string>(['index.md'])
  const files: Array<{ file: string; title: string }> = []

  let written = 0
  try {
    for (const note of notes) {
      if (!authors.has(note.bookId)) {
        authors.set(note.bookId, getBookSummary(note.bookId)?.author ?? '')
      }
      const base = sanitizeFileName(
        [note.bookTitle, note.chapterTitle, note.title].filter(Boolean).join(' - '),
      )
      let file = `${base}.md`
      let key = file.normalize('NFC').toLowerCase()
      let suffix = 2
      while (used.has(key)) {
        file = `${base} (${suffix++}).md`
        key = file.normalize('NFC').toLowerCase()
      }
      used.add(key)
      fs.writeFileSync(path.join(root, file), noteMarkdown(note, authors.get(note.bookId) ?? ''), { flag: 'wx' })
      files.push({ file, title: note.title })
      written += 1
    }
  } catch (error) {
    // 半截导出目录比没有更糟：用户会以为导出成功，实际少了后面几百条。
    // 整个目录清掉并把「写到第几条」带进错误里，才好判断是磁盘满还是文件名非法。
    fs.rmSync(root, { recursive: true, force: true })
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`导出笔记失败（已写入 ${written} 条后中止，已清理这次导出目录）：${reason}`)
  }

  const index = [
    '# 页边笔记导出',
    '',
    `导出时间：${new Date().toLocaleString('zh-CN')}`,
    `笔记数量：${files.length}`,
    '',
    // 链接目标用尖括号包裹：文件名里的 `(` `)` 不会被提前闭合（重名去重必然产生 ` (2)`），
    // `sanitizeFileName` 已经清掉了 `<` `>`，所以这里不会破坏尖括号语法。
    // 标题先把换行/制表符压成空格，否则一条笔记标题就能把列表结构撑断。
    ...files.map((item) => {
      const title = item.title.replace(/\s+/g, ' ').replace(/[[\]]/g, '\\$&')
      return `- [${title}](<${item.file}>)`
    }),
    '',
  ].join('\n')
  fs.writeFileSync(path.join(root, 'index.md'), index, 'utf8')
  return { saved: true, path: root, count: notes.length }
}
