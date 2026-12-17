import type { Note } from '../../shared/types.js'
import { normalizeWikiTitle, parseWikiLinks } from '../../shared/wiki-link.js'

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

/** 构建笔记索引。 */
export function buildNoteIndex(notes: Note[]): NoteIndex {
  const byId = new Map<string, Note>()
  const collected = new Map<string, Note[]>()
  for (const note of notes) byId.set(note.id, note)

  for (const note of notes) {
    // 解析口径来自 shared/wiki-link.ts：与渲染侧的 `[[标题|别名]]` 规则共用一份实现，
    // 别名/锚点只用于跳转，索引键只保留标题部分（以前整串当 key，永远匹配不上 `note.title`）。
    //
    // 同篇去重放在**这一篇**的引用标题集合里：原来是对整张 backlinks 列表做线性 `some`，
    // 一篇笔记里反复引用同一个标题、或一张「枢纽型概念卡」被上千篇笔记引用时，退化成近似
    // O(链接数 × 已有反链数)；换成 `Set` 后每个 (笔记, 标题) 只比较一次，天然完成同篇去重。
    const titles = new Set<string>()
    for (const link of parseWikiLinks(note.content)) {
      if (!link.title || titles.has(link.title)) continue
      titles.add(link.title)
      const list = collected.get(link.title)
      if (!list) collected.set(link.title, [note])
      else list.push(note)
    }
  }

  // 建完再冻结：构造期需要 push，交给调用方之后就不该再被就地修改。
  const backlinks = new Map<string, Note[]>()
  for (const [title, list] of collected) backlinks.set(title, Object.freeze(list) as Note[])
  return { byId, backlinks }
}

/** 共享的空数组同样冻结：`sort`/`push` 会污染所有「没有反链」的卡片（测试里也依赖它共享同一实例）。 */
const EMPTY = Object.freeze([] as Note[]) as Note[]

/** 查找指向指定笔记的反向链接列表。 */
export function backlinksFor(index: NoteIndex, note: Note): Note[] {
  const list = index.backlinks.get(normalizeWikiTitle(note.title)) ?? EMPTY
  // 自己链接自己（`[[本笔记标题]]`）不该出现在自己卡片的「被引用」里。
  // 过滤必然产生新数组，顺带也不会把索引内部冻结的数组外泄。
  return list.length === 0 ? list : list.filter((item) => item.id !== note.id)
}
