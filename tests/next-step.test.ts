import assert from 'node:assert/strict'
import test from 'node:test'

import {
  computeNextSteps,
  dismissNextStep,
  isNextStepDismissed,
  nextStepDismissKey,
  nextStepStage,
  shouldShowNextStepBar,
} from '../src/lib/next-step.js'

/**
 * 阶段判定表是三个界面共用的口径（NotesPanel / BookCompose / Library），
 * 这里逐行锁住：改一条分支而没同步文案或优先级，测试先红。
 */
test('next-step：阶段判定按固定优先级命中', () => {
  // 没有可读章节：无论其它信号如何，都先回书架。
  assert.equal(nextStepStage({ chapterCount: 0 }), 'chapters')
  assert.equal(nextStepStage({ chapterCount: 0, hasCondensed: true, hasCards: true }), 'chapters')

  // 读完了但还没成书：「成书」提前到读薄/卡片之前（书架入口拿不到这两个信号）。
  assert.equal(nextStepStage({ chapterCount: 3, finished: true }), 'compose')
  assert.equal(nextStepStage({ chapterCount: 3, finished: true, hasCompose: true }), 'condense')

  assert.equal(nextStepStage({ chapterCount: 3 }), 'condense')
  assert.equal(nextStepStage({ chapterCount: 3, hasCondensed: true }), 'cards')
  assert.equal(nextStepStage({ chapterCount: 3, hasCondensed: true, hasCards: true }), 'compose')
  assert.equal(
    nextStepStage({ chapterCount: 3, hasCondensed: true, hasCards: true, hasCompose: true }),
    'publish',
  )
  assert.equal(
    nextStepStage({
      chapterCount: 3,
      hasCondensed: true,
      hasCards: true,
      hasCompose: true,
      hasPublication: true,
    }),
    'done',
  )
})

test('next-step：建议条数有界且主行动在首位', () => {
  // done 阶段不给建议：横条整体不渲染，不能返回一条「你已经很棒了」的空动作。
  assert.deepEqual(computeNextSteps({ chapterCount: 3, hasCondensed: true, hasCards: true, hasCompose: true, hasPublication: true }), [])

  const condense = computeNextSteps({ chapterCount: 4 })
  assert.equal(condense[0]!.action, 'condense')
  assert.ok(condense.length <= 3, '横条最多三条')

  const compose = computeNextSteps({ chapterCount: 4, hasCondensed: true, hasCards: true })
  assert.equal(compose[0]!.action, 'compose')
  assert.ok(compose.length <= 3)

  // 每条都必须带非空文案与动作：缺 action 会让主行动点下去毫无反应。
  for (const stageInput of [
    { chapterCount: 0 },
    { chapterCount: 4 },
    { chapterCount: 4, hasCondensed: true },
    { chapterCount: 4, hasCondensed: true, hasCards: true },
    { chapterCount: 4, hasCondensed: true, hasCards: true, hasCompose: true },
  ]) {
    for (const step of computeNextSteps(stageInput)) {
      assert.ok(step.label.trim(), `阶段建议缺文案：${JSON.stringify(stageInput)}`)
      assert.ok(step.hint.trim(), `阶段建议缺说明：${step.id}`)
      assert.ok(step.action.trim(), `阶段建议缺动作：${step.id}`)
    }
  }
})

test('next-step：关闭键按书 + 阶段组合，同一阶段只压一次', () => {
  assert.equal(
    nextStepDismissKey({ bookId: 'book-a', stage: 'condense' }),
    'reading-notes:next-step-dismissed:book-a:condense',
  )
  // 同一本书进入下一阶段要能再出现一次。
  assert.notEqual(
    nextStepDismissKey({ bookId: 'book-a', stage: 'condense' }),
    nextStepDismissKey({ bookId: 'book-a', stage: 'cards' }),
  )
  // 没有书 id 时不产生任何键：早期实现退化成 `:none:`，所有拿不到 id 的宿主共用一条
  // 关闭记录，在侧栏关一次就把书架上的横条一起关掉。空键在下面两条路径里被跳过。
  assert.equal(nextStepDismissKey({ bookId: '', stage: 'compose' }), '')
})

/**
 * 关闭判定的三个「静默出错」分支。组件里的可见性判断只经由这个纯函数，
 * 所以这里能覆盖到「首帧误闪」「切书误闪」「关掉后不再出现」三种行为。
 */
test('next-step：未读存储与 key 不匹配时一律先不渲染（防误闪）', () => {
  const key = nextStepDismissKey({ bookId: 'book-a', stage: 'condense' })
  // 首帧 resolved 为 null：此时若渲染，就是先画一条再被 effect 收起。
  assert.equal(shouldShowNextStepBar({ currentKey: key, resolved: null, stepCount: 2 }), false)
  // 已读到「没关过」，正常显示。
  assert.equal(
    shouldShowNextStepBar({ currentKey: key, resolved: { key, dismissed: false }, stepCount: 2 }),
    true,
  )
  // 切书 / 换阶段后 key 变了、resolved 还是上一本书的结果：同样不能抢先画。
  const nextStage = nextStepDismissKey({ bookId: 'book-a', stage: 'cards' })
  assert.equal(
    shouldShowNextStepBar({ currentKey: nextStage, resolved: { key, dismissed: false }, stepCount: 2 }),
    false,
  )
})

test('next-step：关掉之后同书同阶段不再出现，且不会被空建议顶成空横条', () => {
  const key = nextStepDismissKey({ bookId: 'book-b', stage: 'compose' })
  assert.equal(
    shouldShowNextStepBar({ currentKey: key, resolved: { key, dismissed: true }, stepCount: 2 }),
    false,
  )
  // done 阶段 / 白名单把建议全滤掉：条数为 0 时横条整体不渲染。
  assert.equal(
    shouldShowNextStepBar({ currentKey: key, resolved: { key, dismissed: false }, stepCount: 0 }),
    false,
  )
})

/**
 * localStorage 在 node:test 里不存在（`typeof localStorage === 'undefined'`）：
 * 读要按「未关闭」兜底、写要静默失败，否则组件在测试 / 隐私模式下会抛 ReferenceError。
 */
test('next-step：存储不可用时读按未关闭、写静默失败', () => {
  assert.equal(typeof localStorage, 'undefined')
  const key = nextStepDismissKey({ bookId: 'book-c', stage: 'condense' })
  assert.equal(isNextStepDismissed(key), false)
  assert.doesNotThrow(() => dismissNextStep(key))
  // 空键（没有 bookId）两个方向都要早退，不能拿 '' 去读 / 写。
  assert.equal(isNextStepDismissed(''), false)
  assert.doesNotThrow(() => dismissNextStep(''))
})
