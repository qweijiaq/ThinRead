export type DiffKind = 'same' | 'add' | 'remove'

export interface DiffLine {
  kind: DiffKind
  text: string
}

/**
 * LCS 表单元格上限，按「内存预算」而非「循环次数」定义：4M 个 `Uint16Array` 元素 = 8MB，
 * 这是本函数允许占用的一次性内存峰值。超过就退化成「整段删除 + 整段新增」。
 *
 * 顺带一个推论：中间段行数 min(L, R) ≤ √(L·R) < 2000，所以表里每个格子只要 16 位
 * （原来用 `Uint32Array`，同样的表白占一倍内存，且分配本身也要多花一次清零）。
 *
 * 阈值必须和**实际分配**的单元格数 `(L + 1) × (R + 1)` 对齐：原来写的是 `L × R`，
 * 对非对称输入（1 行 vs 4,000,000 行）判断刚好不超限，实际却分配了 8,000,002 个格子（16MB），
 * 是预算的两倍，且这种「一行改整篇」的降级本来是最该走退化路径的场景。
 */
const MAX_LCS_CELLS = 4_000_000

/** 拆分行。 */
function splitLines(text: string): string[] {
  if (!text) return []
  return text.replace(/\r\n?/g, '\n').split('\n')
}

/**
 * 行级 diff：先裁掉公共前后缀，再对中间部分做 LCS。
 * 内容特别长时退化为“中间整段删除 + 新增”，避免一次对比占用太多内存。
 */
export function diffText(before: string, after: string): DiffLine[] {
  const left = splitLines(before)
  const right = splitLines(after)

  let prefix = 0
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++
  let suffix = 0
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix++
  }

  const leftMid = left.slice(prefix, left.length - suffix)
  const rightMid = right.slice(prefix, right.length - suffix)
  const result: DiffLine[] = []
  for (let index = 0; index < prefix; index++) result.push({ kind: 'same', text: left[index]! })

  if (leftMid.length === 0 && rightMid.length === 0) {
    // 完全相同的文本。
  } else if (leftMid.length === 0) {
    for (const text of rightMid) result.push({ kind: 'add', text })
  } else if (rightMid.length === 0) {
    for (const text of leftMid) result.push({ kind: 'remove', text })
  } else if ((leftMid.length + 1) * (rightMid.length + 1) > MAX_LCS_CELLS) {
    for (const text of leftMid) result.push({ kind: 'remove', text })
    for (const text of rightMid) result.push({ kind: 'add', text })
  } else {
    const columns = rightMid.length + 1
    const dp = new Uint16Array((leftMid.length + 1) * columns)
    for (let i = leftMid.length - 1; i >= 0; i--) {
      for (let j = rightMid.length - 1; j >= 0; j--) {
        dp[i * columns + j] =
          leftMid[i] === rightMid[j]
            ? dp[(i + 1) * columns + j + 1]! + 1
            : Math.max(dp[(i + 1) * columns + j]!, dp[i * columns + j + 1]!)
      }
    }
    let i = 0
    let j = 0
    while (i < leftMid.length && j < rightMid.length) {
      if (leftMid[i] === rightMid[j]) {
        result.push({ kind: 'same', text: leftMid[i]! })
        i++
        j++
      } else if (dp[(i + 1) * columns + j]! >= dp[i * columns + j + 1]!) {
        result.push({ kind: 'remove', text: leftMid[i]! })
        i++
      } else {
        result.push({ kind: 'add', text: rightMid[j]! })
        j++
      }
    }
    while (i < leftMid.length) result.push({ kind: 'remove', text: leftMid[i++]! })
    while (j < rightMid.length) result.push({ kind: 'add', text: rightMid[j++]! })
  }

  for (let index = suffix; index > 0; index--) {
    result.push({ kind: 'same', text: left[left.length - index]! })
  }
  return result
}

/** 统计差异中的新增与删除行数。 */
export function diffStats(lines: DiffLine[]): { added: number; removed: number; unchanged: number } {
  let added = 0
  let removed = 0
  let unchanged = 0
  for (const line of lines) {
    if (line.kind === 'add') added++
    else if (line.kind === 'remove') removed++
    else unchanged++
  }
  return { added, removed, unchanged }
}
