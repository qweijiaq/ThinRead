import type { Note } from '../../shared/types.js'

/** 一次扫描建立的反向链接索引，替代每张卡片现算 allNotes.filter/includes。 */
export interface NoteIndex {
  byId: Map<string, Note>
  /**
   * 标题 → 引用了 [[标题]] 的笔记。
   * 值是 `buildNoteIndex` 内部持有的只读数组（已 `Object.freeze`）：调用方可以直接渲染，
   * 但排序/追加必须自己 `[...list].sort(...)` 拷贝，否则会就地改坏索引状态并影响其它卡片。
   */
  backlinks: Map<string, Note[]>
}

const WIKI_LINK = /\[\[([^\]\n]+)\]\]/g

/** 索引键与查询键共用同一套归一化，避免「有反链但查不到 / 带空格标题对不上」。 */
function titleKey(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * `[[标题|别名]]`、`[[标题#锚点]]` 里的别名与锚点只用于跳转，
 * 索引键只保留标题部分：以前整串当 key 存，永远匹配不上 `note.title`，反向链接静默缺失。
 */
function linkTitle(raw: string): string {
  return titleKey(raw.split('|')[0]!.split('#')[0]!)
}

export function buildNoteIndex(notes: Note[]): NoteIndex {
  const byId = new Map<string, Note>()
  const collected = new Map<string, Note[]>()
  for (const note of notes) byId.set(note.id, note)

  for (const note of notes) {
    for (const match of note.content.matchAll(WIKI_LINK)) {
      const title = linkTitle(match[1] ?? '')
      if (!title) continue
      const list = collected.get(title)
      if (!list) {
        collected.set(title, [note])
        continue
      }
      if (!list.some((item) => item.id === note.id)) list.push(note)
    }
  }

  // 建完再冻结：构造期需要 push，交给调用方之后就不该再被就地修改。
  const backlinks = new Map<string, Note[]>()
  for (const [title, list] of collected) backlinks.set(title, Object.freeze(list) as Note[])
  return { byId, backlinks }
}

/** 共享的空数组同样冻结：`sort`/`push` 会污染所有「没有反链」的卡片（测试里也依赖它共享同一实例）。 */
const EMPTY = Object.freeze([] as Note[]) as Note[]

export function backlinksFor(index: NoteIndex, note: Note): Note[] {
  return index.backlinks.get(titleKey(note.title)) ?? EMPTY
}
