/**
 * 模型文本输出的通用清洗。
 *
 * 系统提示里都写了「不要输出代码块」，但模型仍有一定概率把整份 Markdown
 * 包进 ```markdown ... ```；这份文本会被存成笔记或被直接替换进正文，
 * 用户看到的就是一整块代码块。所有「整份输出」入口统一走这里剥一层围栏。
 */

/** 只剥离「整段输出就是一个围栏块」的情况，正文内部真正的代码块保持不动。 */
export function stripMarkdownFence(text: string): string {
  const trimmed = text.trim()
  const fenced = /^```(?:markdown|md|text)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i.exec(trimmed)
  return (fenced ? fenced[1] ?? '' : trimmed).trim()
}
