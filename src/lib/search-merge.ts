import type { SearchResult } from '../../shared/types.js'

/** 生成搜索结果的唯一键。 */
function key(item: SearchResult): string {
  return `${item.type}:${item.id}`
}

interface Entry {
  /** 字段基底：同一结果两路都命中时沿用先出现的那条，缺的字段再从另一路补。 */
  item: SearchResult
  score: number
  /** 任意一路把这个结果标成语义命中。 */
  semantic: boolean
}

/**
 * Reciprocal Rank Fusion：关键词和语义两路结果按名次融合。
 * 只在同一类结果内部生效，搜索面板仍按书/章节/笔记/内容分组展示。
 */
export function mergeSearchResults(base: SearchResult[], extra: SearchResult[]): SearchResult[] {
  const entries = new Map<string, Entry>()
  /** 添加条目。 */
  const add = (items: SearchResult[], weight: number): void => {
    items.forEach((item, index) => {
      const id = key(item)
      const current = entries.get(id) ?? { item, score: 0, semantic: false }
      current.score += weight / (60 + index + 1)
      if (item.source === 'semantic') current.semantic = true
      // 只在先出现的那条缺 field 时别处补：`snippet` 为空说明关键词那路没摘要，语义那路有。
      if (!current.item.snippet && item.snippet) current.item = { ...current.item, snippet: item.snippet }
      entries.set(id, current)
    })
  }
  add(base, 1)
  add(extra, 1)
  return [...entries.values()]
    .sort((left, right) => right.score - left.score)
    .map((entry) => ({
      ...entry.item,
      // 融合分写回：否则调用方只能看到「关键词那路的原分」，增量合并时排序不稳定。
      score: Number(entry.score.toFixed(6)),
      // 只要有一路命中，就必须带 semantic 标记：`SearchDialog` 的「语义」徽标（第 341 行）
      // 和下一次增量合并的 `current.filter((item) => item.source === 'semantic')`（第 131 行）
      // 都只认这个字段。此前保留的是关键词那条对象，于是**最该**标成语义补强的结果反而被抹掉标记。
      ...(entry.semantic ? { source: 'semantic' as const } : {}),
    }))
}
