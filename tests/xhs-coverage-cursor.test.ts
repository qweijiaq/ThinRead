import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import { auditXhsCoverage, splitCardBatches } from '../electron/ai/xhs-coverage.js'
import type { XhsCoverageAuditResult } from '../electron/ai/xhs-coverage.js'
import type { ModelConfig } from '../electron/ai/provider.js'

/**
 * Wave B「xhs 覆盖审计游标化 + 审计输入换原文」回归：
 * auditedChars/cursor/totalChapters 随结果返回，章节按游标分页续查；
 * 卡片超长自动分批（≤4 批）且漏点按内容哈希幂等合并。
 */

function completion(content: string): string {
  return JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] })
}

interface MockHandle {
  port: number
  bodies(): string[]
  close(): Promise<void>
}

async function startMock(responder: (body: string) => string): Promise<MockHandle> {
  const bodies: string[] = []
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      bodies.push(body)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(completion(responder(body)))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    bodies: () => bodies,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  }
}

function modelConfig(port: number): ModelConfig {
  return {
    provider: 'openai',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-model',
    apiKey: 'test-key',
  }
}

function chapters(count: number, charsPer: number) {
  const unit = '这是章节正文的一个句子，用来验证覆盖检查的预算与分页口径。'
  return Array.from({ length: count }, (_, index) => ({
    id: `c${index + 1}`,
    title: `第${index + 1}章`,
    text: Array.from({ length: Math.ceil(charsPer / (unit.length + 4)) }, (_, i) => `${unit}${index}-${i}。`).join(''),
  }))
}

test('demo 模式也返回 auditedChars/cursor/totalChapters 形状', async () => {
  const result = await auditXhsCoverage({
    config: modelConfig(1),
    demo: true,
    bookTitle: '书',
    chapters: chapters(3, 200),
    cards: [{ title: '卡', content: '内容', chapterTitle: '第1章' }],
    cursor: 5,
  })
  assert.equal(result.auditedChars, 0)
  assert.equal(result.cursor, null)
  assert.equal(result.totalChapters, 8, 'totalChapters = cursor + 本页章节数')
})

test('预算耗尽时返回续查 cursor（绝对下标）与 auditedChars，note 说明续查方式', async () => {
  // MAX_TOTAL_CHARS=36k、MAX_CHAPTER_CHARS=10k：6 章 × 10k → 前 3 章整章 + 第 4 章截半，第 5/6 章跳过。
  const server = await startMock(() => JSON.stringify({ missing: [] }))
  try {
    const result: XhsCoverageAuditResult = await auditXhsCoverage({
      config: modelConfig(server.port),
      demo: false,
      bookTitle: '分页书',
      chapters: chapters(6, 10_000),
      cards: [{ title: '卡', content: '内容', chapterTitle: '第1章' }],
    })
    assert.ok(result.auditedChars > 30_000 && result.auditedChars <= 36_000)
    assert.equal(result.cursor, 4, '第 5 章（下标 4）没被检查，续查游标应指向它')
    assert.equal(result.totalChapters, 6)
    assert.match(result.note, /还有 2 章未检查/)
    assert.match(result.note, /cursor=4/)
  } finally {
    await server.close()
  }
})

test('带 cursor 续查：从游标处开始，覆盖剩余章节', async () => {
  const server = await startMock(() => JSON.stringify({ missing: [] }))
  try {
    const page = chapters(6, 5_000).slice(4)
    const result = await auditXhsCoverage({
      config: modelConfig(server.port),
      demo: false,
      bookTitle: '分页书',
      chapters: page,
      cards: [{ title: '卡', content: '内容', chapterTitle: '第5章' }],
      cursor: 4,
    })
    assert.equal(result.cursor, null, '两章都检查完，没有后续游标')
    assert.equal(result.totalChapters, 6)
    assert.equal(result.checkedChapters, 2)
    const body = server.bodies()[0] ?? ''
    assert.ok(body.includes('第5章') && body.includes('第6章'), '续查页的章节进入 prompt')
    assert.ok(!body.includes('第4章'), '已审过的章节不重发')
  } finally {
    await server.close()
  }
})

test('卡片超过单批预算自动分批（≤4 批），重复漏点按内容哈希幂等合并', async () => {
  const repeat = '这张卡片讨论注意力残留如何影响深度阅读，需要足够长才会触发分批逻辑，重复多遍凑长度。'
  const cards = Array.from({ length: 40 }, (_, index) => ({
    title: `卡片${index}`,
    content: `${repeat}${index}`.repeat(12),
    chapterTitle: '第1章',
  }))
  assert.ok(splitCardBatches(cards).length >= 2, 'fixture 应至少分 2 批')
  const server = await startMock(() =>
    JSON.stringify({ missing: [{ chapterTitle: '第1章', point: '尾部还差一个漏点', evidence: '证据句' }] }),
  )
  try {
    const result = await auditXhsCoverage({
      config: modelConfig(server.port),
      demo: false,
      bookTitle: '分批书',
      chapters: chapters(1, 1_000),
      cards,
    })
    const calls = server.bodies().length
    assert.ok(calls >= 2, `卡片应分多批送检，实际 ${calls} 次请求`)
    assert.ok(calls <= 4, `批数封顶 4，实际 ${calls}`)
    assert.equal(result.missing.length, 1, '同一漏点（同内容哈希）不得重复出现')
    assert.ok(server.bodies().some((body) => body.includes('卡片第 1/')) && server.bodies().some((body) => body.includes('第 2/')))
    assert.match(result.note, /分 \d+ 批检查/)
  } finally {
    await server.close()
  }
})

test('单条卡片超长截到 1600 字，但不再被 12k 的卡片总预算静默丢掉尾部卡片', async () => {
  const filler = '句。'
  const longCard = {
    title: '超长卡',
    content: `开头有独有句甲。${filler.repeat(3000)}结尾有独有句乙。`,
    chapterTitle: '第1章',
  }
  const secondCard = { title: '普通卡', content: '普通卡片正文，确保两卡合计超过单批预算。'.repeat(200), chapterTitle: '第1章' }
  const server = await startMock(() => JSON.stringify({ missing: [] }))
  try {
    await auditXhsCoverage({
      config: modelConfig(server.port),
      demo: false,
      bookTitle: '原文书',
      chapters: chapters(1, 500),
      cards: [longCard, secondCard],
    })
    const joined = server.bodies().join('\n')
    assert.ok(joined.includes('开头有独有句甲'), '原文开头进入审计输入')
    assert.ok(!joined.includes('结尾有独有句乙'), '单卡仍受 1600 字上限约束（有界而非无界）')
    assert.ok(joined.includes('普通卡片正文'), '后续卡片不再被整表截断丢掉')
  } finally {
    await server.close()
  }
})
