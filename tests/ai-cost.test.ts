import assert from 'node:assert/strict'
import test from 'node:test'

import {
  collectStepUsage,
  diffStepUsage,
  estimateRequestCostRange,
  costRangeLabel,
  receiptText,
  usageCost,
  costAmountText,
} from '../src/lib/ai-cost.js'

/**
 * 「AI 花费透明度」的取数与文案口径。
 *
 * 这里的断言都对应过一次真实 bug：
 * ① `collectStepUsage` 的前缀规则是「全等 或 `前缀:`」，`lab-quiz` **匹配不到**
 *    `lab-quiz-check`——工作台出题页的花费回执因此漏掉每次「检查」的调用；
 * ② 基线快照未落时若按 0 作差，会把「今天全部用量」当成一次会话的花费；
 * ③ 没填价格时必须说「未知计价」，不能显示 ¥0.00 假装免费。
 */

const SUMMARY = {
  steps: [
    { step: 'lab-quiz', calls: 2, tokens: 3_000, cost: 0.2 },
    { step: 'lab-quiz-check', calls: 3, tokens: 1_500, cost: 0.09 },
    { step: 'lab-chat:devils-advocate', calls: 1, tokens: 900, cost: 0.03 },
    { step: 'notes:generate', calls: 4, tokens: 12_000, cost: 0.8 },
  ],
  totalUnpricedCalls: 0,
}

test('step 前缀只按「全等 / 带冒号」匹配，不吞掉相似前缀的 step', () => {
  const quiz = collectStepUsage(SUMMARY, ['lab-quiz', 'lab-quiz-check'])
  assert.equal(quiz.calls, 5)
  assert.equal(quiz.tokens, 4_500)
  assert.ok(Math.abs(quiz.cost - 0.29) < 1e-9)

  // 只传 'lab-quiz' 时只拿到出题那部分：批改（lab-quiz-check）不在其中。
  const generateOnly = collectStepUsage(SUMMARY, ['lab-quiz'])
  assert.equal(generateOnly.calls, 2)

  // `lab-chat` 靠带冒号的写法命中 `lab-chat:<tool>`。
  assert.equal(collectStepUsage(SUMMARY, ['lab-chat']).calls, 1)
  // 不该误伤：`notes:generate` 与 lab 前缀无关。
  assert.equal(collectStepUsage(SUMMARY, ['notes']).calls, 4)
})

test('空摘要与脏数据不会把回执算成 NaN', () => {
  assert.deepEqual(collectStepUsage(null, ['lab-quiz']), { calls: 0, tokens: 0, cost: 0 })
  const dirty = {
    steps: [{ step: 'lab-quiz', calls: Number.NaN, tokens: Number.POSITIVE_INFINITY, cost: Number.NaN }],
  }
  assert.deepEqual(collectStepUsage(dirty, ['lab-quiz']), { calls: 0, tokens: 0, cost: 0 })
})

test('两次快照作差给出「这段时间跑了多少」，计数变小按 0 处理', () => {
  const before = { calls: 5, tokens: 4_000, cost: 0.3 }
  const after = { calls: 8, tokens: 7_500, cost: 0.51 }
  const delta = diffStepUsage(before, after)
  assert.equal(delta.calls, 3)
  assert.equal(delta.tokens, 3_500)
  assert.ok(Math.abs(delta.cost - 0.21) < 1e-9)
  // 跨零点 trace 轮转后计数会变小，不能给出负数。
  assert.deepEqual(diffStepUsage(after, before), { calls: 0, tokens: 0, cost: 0 })
})

test('回执文案区分「有调用但没价格」与「花了 0 元」', () => {
  assert.equal(receiptText({ calls: 0, tokens: 0, cost: 0 }), null)
  assert.match(receiptText({ calls: 3, tokens: 100, cost: 0.42 })!, /¥0\.42/)
  assert.match(receiptText({ calls: 3, tokens: 100, cost: 0.42 })!, /3/)
  // 有调用、金额未知：明说「未知计价」，不能显示 ¥0.00。
  const unknown = receiptText({ calls: 2, tokens: 900, cost: 0 }, false)
  assert.match(unknown!, /未知计价/)
  assert.doesNotMatch(unknown!, /¥0\.00/)
})

test('成书区间预估在缺价 / 只填一侧时返回 null，不猜金额', () => {
  assert.equal(estimateRequestCostRange({ requests: 3, chars: 30_000, pricing: null }), null)
  assert.equal(
    estimateRequestCostRange({ requests: 3, chars: 30_000, pricing: { inputPerMTokens: 2, outputPerMTokens: 0 } }),
    null,
  )
  const range = estimateRequestCostRange({
    requests: 3,
    chars: 30_000,
    pricing: { inputPerMTokens: 2, outputPerMTokens: 8 },
  })!
  assert.ok(range.low > 0)
  assert.ok(range.high > range.low)
  assert.match(costRangeLabel(range)!, /¥/)
  // 两端都小于一分时收敛，不输出「¥0.00–0.00」。
  assert.equal(costRangeLabel({ low: 0.0001, high: 0.0002 }), '< ¥0.01')
  assert.equal(costRangeLabel(null), null)
})

test('成稿回执按真实 usage 折价，缺 usage 时不给金额', () => {
  assert.equal(costAmountText(usageCost(null, { inputPerMTokens: 2, outputPerMTokens: 8 })), null)
  const text = costAmountText(usageCost({ inputTokens: 500_000, outputTokens: 0 }, { inputPerMTokens: 2, outputPerMTokens: 8 }))
  assert.equal(text, '¥1.00')
})
