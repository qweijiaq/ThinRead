/**
 * 按「元/千字符」估算整章音频费用。
 *
 * 返回 `null` 表示**无法给出估算**，共有三类互不相同的原因：
 * 1. 用户还没配置单价（`pricePerK` 为 0、负数或非数字）——去设置里填单价即可；
 * 2. 这一章没有可计费文本（`characters` 取整后 ≤ 0）——空章/只有空白时不必提示费用；
 * 3. 入参本身算错了（`NaN` 或 `±Infinity`，属于上游 bug），或者两项相乘溢出成 `Infinity`
 *    （单价被填成天文数字）。
 *
 * 三者都返回 `null` 是有意为之（调用方 `ListenPanel.tsx` 对「没有估算」只有一种呈现），
 * 但排查「为什么没显示估算金额」时必须知道它们不区分：需要针对性提示时应改成返回
 * `{ value, reason }` 这类可判别结构，而不是在这里猜。
 *
 * 契约：**要么返回有限的非负数，要么返回 `null`**。具体判定顺序：先 `Number.isFinite`、
 * 再夹零取整、最后校验乘积。`Number(x) || 0` 只能把 `NaN`/`undefined`/`null` 兜成 0，
 * 而 `Infinity`、`-Infinity` 与超大数字字符串都是 truthy，会被原样带下去——`Infinity`
 * 乘出来仍是 `Infinity`，`cost.toFixed(2)` 于是渲染出 `¥Infinity`；负数则会在「约 ¥-0.4」
 * 里给出反向暗示。这是付费前的提示，宁可显示「无法估算」也不能给错误数字。
 */
export function estimateSpeechCost(characters: number, pricePerK: number): number | null {
  const rawChars = Number(characters)
  const rawPrice = Number(pricePerK)
  if (!Number.isFinite(rawChars) || !Number.isFinite(rawPrice)) return null
  const chars = Math.max(0, Math.floor(rawChars))
  const price = Math.max(0, rawPrice)
  if (chars === 0 || price === 0) return null
  const cost = (chars / 1000) * price
  // 两项各自有限、乘积仍可能溢出（如 1e6 字符 × 1e308 单价）：不校验就会把 `Infinity` 交给
  // 调用方的 `toFixed(2)`，正是上面注释要避免的那种输出。
  return Number.isFinite(cost) ? cost : null
}
