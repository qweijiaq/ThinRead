import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import {
  checkComposeQuotes,
  composeBook,
  composeCardsWithQuotes,
  extractQuotedSentences,
  formatBlueprint,
  type ComposeSource,
} from '../electron/ai/book-compose.js'
import type { ComposeQuality } from '../electron/ai/book-compose.js'

/**
 * Wave B「长书成稿统稿」+「成稿 evidence 复用」回归。
 * 全部走本地 mock provider，不真调模型。
 */

function completion(text: string): string {
  return JSON.stringify({
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, output_tokens: 8, total_tokens: 18 },
  })
}

interface MockHandle {
  port: number
  prompts(): string[]
  close(): Promise<void>
}

async function startMock(route: (prompt: string) => { status: number; content: string }): Promise<MockHandle> {
  const captured: string[] = []
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const texts = collectTexts(raw)
      const prompt = texts.join('\n')
      captured.push(prompt)
      const outcome = prompt ? route(prompt) : { status: 500, content: 'no prompt' }
      response.writeHead(outcome.status, { 'content-type': 'application/json' })
      response.end(
        outcome.status === 200
          ? completion(outcome.content)
          : JSON.stringify({ error: { message: 'mock provider failure' } }),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    prompts: () => captured,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  }
}

function collectTexts(value: unknown): string[] {
  const found: string[] = []
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      found.push(node)
      return
    }
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (node && typeof node === 'object') {
      for (const child of Object.values(node)) walk(child)
    }
  }
  try {
    walk(JSON.parse(value as string))
  } catch {
    // 非 JSON 请求体：忽略。
  }
  return found
}

function longContent(marker: string, chars: number): string {
  const unit = `${marker}这一节讨论注意力与环境设计的机制，保留论证链和必要例子直到达到预算长度。`
  return Array.from({ length: Math.ceil(chars / unit.length) }, (_, index) => `${unit}${index}`).join('\n\n')
}

function multiBatchSources(): ComposeSource[] {
  // 3 章 × 12k > SINGLE_PASS_CHARS(24k)，且每章恰好 ≤ BATCH_CHARS：稳定分 3 批。
  return ['第一章', '第二章', '第三章'].map((title, index) => ({
    title,
    content: longContent(`【章节${index}】`, 11_500),
    cards: [`卡片${index}`],
  }))
}

function composeArgs(port: number, sources: ComposeSource[]) {
  return {
    bookTitle: '环境之书',
    author: '测试作者',
    sources,
    options: { length: 'tight' as const, voice: 'calm' as const },
    config: {
      provider: 'openai' as const,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-model',
      apiKey: 'test-key',
    },
    demo: false,
    signal: new AbortController().signal,
    onProgress: () => undefined,
  }
}

const ROUTE_MARKERS = {
  blueprint: '标题与各章首段（截断）',
  batch: '整理成整本书正文中的一段',
  align: '请只做全书一致性对齐',
  final: '已经按章节整理过的草稿',
} as const

test('多批次成稿：提纲+术语表先于批次生成，并注入每个批次 prompt', async () => {
  const server = await startMock((prompt) => {
    if (prompt.includes(ROUTE_MARKERS.blueprint)) {
      return {
        status: 200,
        content: JSON.stringify({
          outline: '全书按「注意力—环境—习惯」三级推进。',
          terms: ['注意力残留→注意力残响'],
        }),
      }
    }
    if (prompt.includes(ROUTE_MARKERS.batch)) {
      return { status: 200, content: `## 整理小节\n\n${longContent('批次正文', 3_000)}` }
    }
    if (prompt.includes(ROUTE_MARKERS.align)) {
      // 原样回显草稿（对齐成功路径）：长度与草稿一致，护栏应放行。
      const marker = '只输出对齐后的全文 Markdown，不要解释。'
      const at = prompt.indexOf(marker)
      const draft = at >= 0 ? prompt.slice(at + marker.length).trim() : ''
      return { status: 200, content: draft }
    }
    if (prompt.includes(ROUTE_MARKERS.final)) {
      return { status: 200, content: '# 成稿标题\n\n> 副标题\n\n成稿正文。' }
    }
    return { status: 500, content: 'unexpected prompt' }
  })
  try {
    const result = await composeBook(composeArgs(server.port, multiBatchSources()))
    const prompts = server.prompts()
    const blueprintAt = prompts.findIndex((prompt) => prompt.includes(ROUTE_MARKERS.blueprint))
    const batchAt = prompts.findIndex((prompt) => prompt.includes(ROUTE_MARKERS.batch))
    const alignAt = prompts.findIndex((prompt) => prompt.includes(ROUTE_MARKERS.align))
    assert.ok(blueprintAt >= 0, '应有一次全书提纲+术语表调用')
    assert.ok(blueprintAt < batchAt, '提纲调用必须先于分批改写')
    assert.ok(alignAt > batchAt, '对齐 pass 必须在批后')
    const batchPrompts = prompts.filter((prompt) => prompt.includes(ROUTE_MARKERS.batch))
    assert.ok(batchPrompts.length >= 2, `多批成稿应至少 2 个批次请求，实际 ${batchPrompts.length}`)
    for (const batchPrompt of batchPrompts) {
      assert.ok(
        batchPrompt.includes('全书提纲：全书按「注意力—环境—习惯」三级推进。'),
        '每批 prompt 都要注入全书提纲',
      )
      assert.ok(batchPrompt.includes('术语统一表（各处写法必须一致）：注意力残留→注意力残响'))
      assert.ok(batchPrompt.includes('重排口径（长短书一致）'))
    }
    assert.ok(result.degraded === false || !result.degraded, `对齐成功路径不应标降级：${result.degradedReason ?? ''}`)
    assert.equal(result.promptVersion, 'compose-v7')
  } finally {
    await server.close()
  }
})

test('对齐 pass 输出大幅缩水：回退原批拼装并记入降级元数据', async () => {
  const server = await startMock((prompt) => {
    if (prompt.includes(ROUTE_MARKERS.blueprint)) {
      return { status: 200, content: JSON.stringify({ outline: '提纲', terms: [] }) }
    }
    if (prompt.includes(ROUTE_MARKERS.batch)) {
      return { status: 200, content: `## 小节\n\n${longContent('批次正文', 3_000)}` }
    }
    if (prompt.includes(ROUTE_MARKERS.align)) {
      // 模型在「重写」而不是对齐：输出只有草稿的零头。
      return { status: 200, content: '一句话总结全书。' }
    }
    if (prompt.includes(ROUTE_MARKERS.final)) {
      return { status: 200, content: '# 成稿标题\n\n> 副标题\n\n成稿正文。' }
    }
    return { status: 500, content: 'unexpected prompt' }
  })
  try {
    const result = await composeBook(composeArgs(server.port, multiBatchSources()))
    const steps = (result as { degradedSteps?: Array<{ stage: string; message: string }> }).degradedSteps ?? []
    const alignStep = steps.find((step) => step.stage === 'align-pass')
    assert.ok(alignStep, `应有 align-pass 降级记录，实际 ${JSON.stringify(steps.map((s) => s.stage))}`)
    assert.match(alignStep.message, /回退原批拼装/)
    // 终审 prompt 收到的仍是原批拼装的正文（而不是缩水后的对齐稿）。
    const finalPrompt = server.prompts().find((prompt) => prompt.includes(ROUTE_MARKERS.final)) ?? ''
    assert.ok(finalPrompt.includes('批次正文'), '回退后草稿应保持原批拼装内容')
    assert.ok(!finalPrompt.includes('一句话总结全书'), '异常对齐输出不得进入后续环节')
  } finally {
    await server.close()
  }
})

test('单批成稿（小书）不触发提纲与对齐 pass', async () => {
  const server = await startMock((prompt) => {
    if (prompt.includes(ROUTE_MARKERS.final)) {
      return { status: 200, content: '# 小书成稿\n\n> 副标题\n\n正文。' }
    }
    return { status: 500, content: `unexpected prompt: ${prompt.slice(0, 60)}` }
  })
  try {
    const sources: ComposeSource[] = [
      { title: '序章', content: longContent('短书正文', 8_000), cards: [] },
    ]
    const result = await composeBook(composeArgs(server.port, sources))
    assert.equal(result.title, '小书成稿')
    const prompts = server.prompts()
    assert.equal(prompts.filter((prompt) => prompt.includes(ROUTE_MARKERS.blueprint)).length, 0)
    assert.equal(prompts.filter((prompt) => prompt.includes(ROUTE_MARKERS.align)).length, 0)
    // 短书终审 prompt 同样带统一后的重排口径。
    assert.ok(prompts.some((prompt) => prompt.includes('重排口径（长短书一致）')))
  } finally {
    await server.close()
  }
})

test('formatBlueprint 归一提纲输出；非法输入返回空串', () => {
  const ok = formatBlueprint(
    '```json\n{"outline":"  主线：先讲注意力 再讲环境 ","terms":["A→B","","  ","C→D"]}\n```',
  )
  assert.equal(ok, '全书提纲：主线：先讲注意力 再讲环境\n术语统一表（各处写法必须一致）：A→B；C→D')
  assert.equal(formatBlueprint('模型写了散文，没有 JSON'), '')
  assert.equal(formatBlueprint('{"outline":"","terms":[]}'), '')
})

// ─── 成稿 evidence 复用（Wave B 第 8 项） ─────────────────────────────────

test('composeCardsWithQuotes：已校验引文随卡片进入 sources，未校验/无引文退回 title', () => {
  const cards = composeCardsWithQuotes([
    { title: '环境设计', content: '正文', quote: '把手机放到另一个房间，比在桌边反复说不要看更可靠。', quoteVerified: true },
    { title: '自撰近似句', content: '正文', quote: '这句没有经过校验。', quoteVerified: false },
    { title: '', content: '用正文前 40 字当标题的一条卡片', quote: null, quoteVerified: false },
  ])
  assert.equal(cards.length, 3)
  assert.match(cards[0]!, /^环境设计｜原文：把手机放到另一个房间/)
  assert.equal(cards[1], '自撰近似句')
  assert.equal(cards[2], '用正文前 40 字当标题的一条卡片')
})

test('checkComposeQuotes：引号句对素材做确定性回查，编造引文进 unmatched', () => {
  const haystacks = ['读薄稿正文：环境设计把一次决定变成默认设置。', '卡片｜原文：意志力不是用来对抗分心的，而是用来完成复位的。']
  const markdown = [
    '# 标题',
    '',
    '作者写道“意志力不是用来对抗分心的，而是用来完成复位的”，这一点很关键。',
    '',
    '他还说「这句话是模型自己编的，素材里从来没有出现过」。',
  ].join('\n')
  const quotes = extractQuotedSentences(markdown)
  assert.equal(quotes.length, 2)
  const check = checkComposeQuotes(markdown, haystacks)
  assert.equal(check.checked, 2)
  assert.equal(check.matched, 1)
  assert.deepEqual(check.unmatched, ['这句话是模型自己编的，素材里从来没有出现过'])
  // 标点/空格差异不影响命中（与 notes 端 verifyQuote 同款归一化）。
  const lenient = checkComposeQuotes('“意志力 不是用来对抗分心的，而是用来完成……复位的。”', haystacks)
  assert.equal(lenient.matched, 1)
})

test('composeBook 输出带 quoteCheck 元数据并在失配时留降级说明', async () => {
  const server = await startMock((prompt) => {
    if (prompt.includes(ROUTE_MARKERS.final)) {
      return {
        status: 200,
        content: [
          '# 标题',
          '',
          '> 副标题',
          '',
          '作者说“环境设计把一次决定变成默认设置”，这是真的原话。',
          '',
          '他还说“这句引文纯属编造根本不在素材里存在过”，这就是问题。',
        ].join('\n'),
      }
    }
    return { status: 500, content: 'unexpected prompt' }
  })
  try {
    const result = await composeBook({
      ...composeArgs(server.port, [
        {
          title: '一章',
          content: '读薄稿正文：环境设计把一次决定变成默认设置。',
          cards: ['卡片｜原文：环境设计把一次决定变成默认设置。'],
        },
      ]),
    })
    const quality = result as typeof result & ComposeQuality
    assert.ok(quality.quoteCheck, '有引文时应带 quoteCheck 元数据')
    assert.equal(quality.quoteCheck?.checked, 2)
    assert.equal(quality.quoteCheck?.matched, 1)
    assert.deepEqual(quality.quoteCheck?.unmatched, ['这句引文纯属编造根本不在素材里存在过'])
    assert.ok(quality.degradedSteps?.some((step) => step.stage === 'quote-check'))
  } finally {
    await server.close()
  }
})
