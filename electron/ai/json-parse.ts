/**
 * 从模型返回的文本里宽松地取出 JSON。
 *
 * 先去代码围栏（```json ... ```），再尝试整体解析；整体失败时退回首个 `{` 到末个 `}` 的片段
 * ——模型常在 JSON 前后附带解释文字。两组原先各自手写的解析（`parseJsonObject` / `cleanJson`）
 * 合并到这里，避免容错行为逐渐分叉。
 */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text
  const trimmed = fenced.trim()
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as unknown
    } catch {
      return null
    }
  }
}

/** 解析JSON对象。 */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const parsed = extractJson(text)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
}
