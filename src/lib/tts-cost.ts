/**
 * 按「元/千字符」估算整章音频费用；参数非法或未填价格时返回 `null`。
 *
 * 这里必须先做 `Number.isFinite`：`Number(x) || 0` 只能把 `NaN`/`undefined`/`null` 兜成 0，
 * 而 `Infinity`、`-Infinity` 与超大数字字符串都是 truthy，会被原样带下去——`Infinity`
 * 乘出来仍是 `Infinity`，调用方 `ListenPanel.tsx` 的 `cost.toFixed(2)` 于是渲染出
 * `¥Infinity`。这是「付费前的费用提示」，宁可显示「无法估算」也不能给出错误数字。
 */
export function estimateSpeechCost(characters: number, pricePerK: number): number | null {
  const rawChars = Number(characters)
  const rawPrice = Number(pricePerK)
  if (!Number.isFinite(rawChars) || !Number.isFinite(rawPrice)) return null
  const chars = Math.max(0, Math.floor(rawChars))
  const price = Math.max(0, rawPrice)
  if (chars === 0 || price === 0) return null
  return (chars / 1000) * price
}
