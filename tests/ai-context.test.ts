import assert from 'node:assert/strict'
import test from 'node:test'

import { queryTerms, retrievePassages } from '../electron/ai/context.js'

test('retrieves the paragraphs that match the question instead of the chapter head', () => {
  const text = [
    '这一章先讲了一个很长的开场故事，用来铺垫作者为什么要讨论注意力。',
    '注意力是有限资源，每一次抵抗诱惑都会消耗一部分。',
    '环境设计比反复下决心更有效：把手机移出视线，等于提前做完了选择。',
    '最后作者提醒，环境只能减少摩擦，不能替你决定要做什么。',
  ].join('\n\n')

  const excerpt = retrievePassages(text, '环境设计为什么比决心更有效？', 70)
  assert.match(excerpt, /环境设计/)
  assert.ok(excerpt.length < text.length)

  assert.ok(queryTerms('环境设计').includes('环境'))
})

test('长段落不会仅凭篇幅压过更精准的短段落', () => {
  // 构造一段「篇幅大、命中多」的铺垫 与 一段「短、命中少但精准」的正文。
  // 只数命中次数时会长段优先，然后靠贪心预算把位置吃光，短段根本进不了结果。
  const filler = '背景铺垫的不相关句子，用来把段落拉长。'
  const long = `注意力${filler.repeat(18)}注意力注意力注意力注意力`
  const short = '注意力的分配决定了阅读质量，环境设计比决心更可靠。'
  const gap = '与问题无关的过渡段落，只是一句话。'
  const text = [long, gap, short].join('\n\n')

  // 预算刚好够「短段 + 一段长段」放不下第二段：谁先被选中，谁就决定结果。
  const excerpt = retrievePassages(text, '注意力 环境设计', 380)
  assert.match(excerpt, /环境设计比决心更可靠/, '短段落应当被优先选中')
  assert.doesNotMatch(excerpt, /背景铺垫的不相关句子/, '长段落不该在短段落之前占满预算')
})
