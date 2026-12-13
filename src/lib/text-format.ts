/**
 * 展示层的文本格式化工具：中间截断与长令牌分段。
 *
 * 两个函数都只负责「怎么显示」，不改动原值——调用方负责把原文放进 `title`，
 * 复制时也必须写回原值（分段只是给人看的）。
 */

/**
 * 长文件名/路径的中间截断（准则 #11）。
 *
 * 保留开头与结尾：`/Users/me/Library/…/backup-2026-12-01.sqlite` 这类路径，
 * 开头告诉你「在哪」，结尾的末段/扩展名告诉你「是什么」，中间的信息量最低。
 * `maxChars` 按字符数算（中英混排时字符数比宽度更好预测），超长时中间换成单个省略号。
 * 不超长时原样返回，调用方不必再判长度。
 */
export function middleTruncate(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  // 至少留 3 个字符给「头 + … + 尾」；预算更小就只给省略号，避免截成看不出原貌的碎片。
  if (maxChars < 3) return '…'
  const keep = maxChars - 1
  const head = Math.ceil(keep / 2)
  const tail = keep - head
  return `${text.slice(0, head)}…${tail > 0 ? text.slice(text.length - tail) : ''}`
}

/**
 * 长令牌（API Key 提示、恢复码）按 4 位一组分段显示（准则 #5）。
 *
 * 只在展示时插空格；**复制必须写回原值**，所以这里不提供「带空格的值」给剪贴板用。
 * 已经是空白的输入按原样处理（不把已有分隔符再切碎）。
 */
export function groupDigits(text: string, groupSize = 4): string {
  if (groupSize <= 0 || text.length <= groupSize) return text
  if (/\s/.test(text)) return text
  const groups: string[] = []
  for (let index = 0; index < text.length; index += groupSize) {
    groups.push(text.slice(index, index + groupSize))
  }
  return groups.join(' ')
}
