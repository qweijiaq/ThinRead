import assert from 'node:assert/strict'
import test from 'node:test'

import { bestEvidence, cleanPoint, findSupportingSentence, normalizeCards, verifyQuote } from '../electron/ai/notes.js'

const CHAPTER = [
  '我猜很多人并不真正了解自己，甚至从未了解过，所以才会对自身的各种问题困惑不已。',
  '这里我说的“自己”，特指自己的大脑部分，因为没有大脑，我们什么都不是。',
  '从大脑开始认识自己，相当于再进化一次。',
].join('')

test('keeps a verbatim quote', () => {
  const quote = '从大脑开始认识自己，相当于再进化一次。'
  assert.equal(verifyQuote(quote, CHAPTER), true)
  assert.equal(bestEvidence(quote, CHAPTER), quote)
})

test('accepts a verbatim fragment without inventing a longer sentence', () => {
  const quote = '这里我说的自己，特指自己的大脑部分'
  const evidence = bestEvidence(quote, CHAPTER)
  assert.equal(evidence, quote)
})

test('drops an unrelated or heavily rewritten quote', () => {
  assert.equal(bestEvidence('意志力是肌肉，可以被训练得更强。', CHAPTER), '')
  assert.equal(bestEvidence('从大脑开始认识自己，相当于再进化一次。', '完全无关的一段文字。'), '')
})

test('finds a supporting sentence for a point without a model quote', () => {
  const point = '注意力可分成落在行动上的部分和落在感受上的部分。'
  const sentence = findSupportingSentence(point, CHAPTER)
  assert.equal(sentence, '')
  const chapter = [
    '回顾任何一件事，我们的注意力其实都可以分为“集中在行动上的”和“集中在感受上的”两部分，比如：',
    '跑步时，把感受收回来，悉心体会抬腿摆臂、呼吸吐纳和迎面的微风。',
  ].join('')
  assert.match(findSupportingSentence(point, chapter), /注意力其实都可以分为/)
  assert.equal(findSupportingSentence('意志力是肌肉，可以被训练得更强。', chapter), '')
})

test('turns a markdown block into one clean point', () => {
  assert.equal(
    cleanPoint('# 深度沉浸\n- 注意力分为行动专注与感受专注。\n- 起初二者统一。'),
    '注意力分为行动专注与感受专注。',
  )
})

test('parses a bare array of cards', () => {
  const cards = normalizeCards(
    [
      {
        point: '从大脑开始认识自己，相当于再进化一次。',
        role: '支撑认识自己的必要性。',
        evidence: '从大脑开始认识自己，相当于再进化一次。',
        section: '第一节',
        concepts: ['大脑'],
        importance: 4,
      },
    ],
    CHAPTER,
  )
  assert.equal(cards.length, 1)
  assert.equal(cards[0]!.evidenceVerified, true)
})

// ─── 审计项五：引文校验收紧为「句子边界连续匹配」 ─────────────────────────

const STITCH_CHAPTER = '会议在三点整开始。所有人都准时提交了上周的阅读笔记。散会后大家讨论得很热烈。'

test('verifyQuote rejects sub-floor fragments (was true under 6-char rule)', () => {
  // 旧实现：归一化删掉全部标点空格，≥6 字碎片命中即“已校验”。
  assert.equal(verifyQuote('相当于再进化一次', CHAPTER), false)
  // 达到中文字数下限的连续引文仍然通过。
  assert.equal(verifyQuote('从大脑开始认识自己相当于再进化一次', CHAPTER), true)
})

test('verifyQuote rejects cross-sentence stitching (mid sentence on both ends)', () => {
  // 「准时提交了上周的阅读笔记。散会后」= A 句中段 + B 句中段，
  // 标点归一化后曾是连续命中（误判），现在两头都不对齐句子边界 → 拒绝。
  assert.equal(verifyQuote('准时提交了上周的阅读笔记。散会后', STITCH_CHAPTER), false)
})

test('verifyQuote accepts boundary-aligned multi-sentence quotes', () => {
  // 起点与句首对齐（允许尾部掐掉半句），属于原文连续截取。
  assert.equal(verifyQuote('所有人都准时提交了上周的阅读笔记。散会后', STITCH_CHAPTER), true)
  // 完整连续两句同样通过。
  assert.equal(verifyQuote('所有人都准时提交了上周的阅读笔记。散会后大家讨论得很热烈。', STITCH_CHAPTER), true)
})

const EN_CHAPTER =
  'The team ran the whole regression suite before the release window closed. Well done everyone, and take the rest of the week off to recover.'

test('verifyQuote applies the word-count floor and stitching rule to English', () => {
  assert.equal(verifyQuote('The team ran the whole regression suite before the release window closed.', EN_CHAPTER), true)
  assert.equal(verifyQuote('Well done everyone, and take the rest of the week off to recover.', EN_CHAPTER), true)
  // 5 词以下碎片：旧实现按字符数放行，现在按词数下限拒绝。
  assert.equal(verifyQuote('Well done everyone', EN_CHAPTER), false)
  // 跨句拼接（两句各取中段）：拒绝。
  assert.equal(verifyQuote('closed. Well done everyone, and', EN_CHAPTER), false)
})

// ─── 审计项二：已找回的原文真引用不再被误丢 ───────────────────────────────

test('fuzzy-recovered original sentence is re-verified and kept as a verified quote', () => {
  const chapter = '真正可以训练的是觉察的速度。环境只能减少摩擦，不能替你决定方向。'
  // 模型给出的 evidence 有笔误（「觉察」写成「察觉」），bestEvidence 模糊命中原文整句后
  // 应当复验命中句、采用命中句并保持 verified（审计项二）。
  const cards = normalizeCards(
    [{ point: '可训练的是觉察速度。', evidence: '真正可以训练的是察觉的速度。' }],
    chapter,
  )
  assert.equal(cards.length, 1)
  assert.equal(cards[0]!.evidence, '真正可以训练的是觉察的速度。')
  assert.equal(cards[0]!.evidenceVerified, true)
})

test('a point-derived supporting sentence still never gets the verified mark', () => {
  const chapter = '真正可以训练的是觉察的速度。环境只能减少摩擦，不能替你决定方向。'
  const cards = normalizeCards([{ point: '真正可以训练的是察觉的速度。' }], chapter)
  assert.equal(cards.length, 1)
  assert.match(cards[0]!.evidence, /觉察的速度/)
  assert.equal(cards[0]!.evidenceVerified, false)
})
