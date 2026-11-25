/**
 * wiki 链接（`[[标题]]` / `[[标题|别名]]` / `[[标题#锚点]]`）的唯一解析口径。
 *
 * 反向链接索引（`src/lib/note-index.ts`）与正文渲染（`src/components/Markdown.tsx`）此前
 * 各自维护一份 `\[\[([^\]\n]+)\]\]`：索引侧改好了但渲染/跳转侧漏改，反链就会静默失效——
 * 「能建索引但点不动」这类缺陷就是这么来的。两边必须读同一份解析结果。
 *
 * 正则**每次调用新建**：模块级共享的 `g` 正则在 `test()`/`exec()` 之后会残留 `lastIndex`，
 * 造成跨调用漏匹配；`matchAll()` 虽然内部克隆，只要将来有一个调用方改用 `exec`，共享实例
 * 就会污染所有调用点。所以这里只暴露函数，不导出正则对象。
 */

export interface WikiLink {
  /** 原始整段 `[[…]]`，供替换类调用方直接使用。 */
  readonly raw: string
  /** 标题部分（已剥别名/锚点并归一化空白）；空串表示这段链接没有有效标题。 */
  readonly title: string
  /** `[[标题|别名]]` 的别名（已 trim），没有时为 null。 */
  readonly alias: string | null
  /** `[[标题#锚点]]` 的锚点（已 trim），没有时为 null。 */
  readonly anchor: string | null
  /** 在原文中的起始下标，与 `content.indexOf(raw)` 一致。 */
  readonly index: number
}

/**
 * 标题归一化：折叠连续空白并 trim。
 *
 * 索引键与查询键**必须**共用它：`buildNoteIndex` 用链接里的标题建键，
 * `backlinksFor` 用 `note.title` 查键，两侧只要有一处没折叠空白，
 * 「能渲染但查不到」就会立刻出现。
 */
export function normalizeWikiTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** 每次调用返回新实例，杜绝 `lastIndex` 跨调用残留。 */
function createWikiLinkPattern(): RegExp {
  return /\[\[([^\]\n]+)\]\]/g
}

/**
 * 把 `[[标题|别名]]` / `[[标题#锚点]]` 的链接体拆成标题、别名、锚点。
 * 只按第一个 `|` 与标题里的第一个 `#` 切分：别名与锚点本身可以再含这些字符
 * （`[[甲|乙#丙]]` 的别名就是 `乙#丙`），与渲染侧「别名取 `|` 之后全部」的旧口径一致。
 */
function splitLinkBody(inner: string): { title: string; alias: string | null; anchor: string | null } {
  const pipe = inner.indexOf('|')
  const beforeAlias = pipe === -1 ? inner : inner.slice(0, pipe)
  const alias = pipe === -1 ? null : inner.slice(pipe + 1).trim() || null
  const hash = beforeAlias.indexOf('#')
  const beforeAnchor = hash === -1 ? beforeAlias : beforeAlias.slice(0, hash)
  const anchor = hash === -1 ? null : beforeAlias.slice(hash + 1).trim() || null
  return { title: normalizeWikiTitle(beforeAnchor), alias, anchor }
}

/**
 * 单遍扫描正文里所有 wiki 链接。
 * 空正文返回空数组（`matchAll` 本身不会抛，但调用点很多且传的是持久层字段）。
 */
export function parseWikiLinks(content: string): WikiLink[] {
  const links: WikiLink[] = []
  if (!content) return links
  for (const match of content.matchAll(createWikiLinkPattern())) {
    const { title, alias, anchor } = splitLinkBody(match[1] ?? '')
    links.push({ raw: match[0], title, alias, anchor, index: match.index ?? 0 })
  }
  return links
}
