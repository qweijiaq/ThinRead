/** 把导入文件里的书名/章节名/小节名压成一行并截断，避免打断提示词结构。 */
export function oneLine(value: string, limit: number): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > limit ? flat.slice(0, limit) : flat
}
