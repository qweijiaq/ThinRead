import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import { generateChapterNotes, tailSentences } from '../electron/ai/notes.js'
import { condensePrompt } from '../electron/ai/notes-prompts.js'
import type { Chunk, GenerateArgs } from '../electron/ai/notes.js'
import type { ModelConfig } from '../electron/ai/provider.js'

/**
 * Wave B「读薄段间衔接」回归：分段/拆半路径用上一次成功结果的尾部（纯截取）
 * 带出承接提示，不额外调模型。全部走本地 mock provider。
 */

test('tailSentences 取末尾 1–2 句并封顶', () => {
  const text = '第一句话讲注意力。第二句话讲复位。第三句话讲环境设计，它比较长，足够跨过省略门槛。'
  const tail = tailSentences(text)
  assert.ok(tail.includes('第二句话讲复位。'))
  assert.ok(tail.includes('环境设计'))
  assert.ok(!tail.includes('第一句话讲注意力'), '只保留末尾 1–2 句')
  assert.ok(tail.length <= 240)
  assert.equal(tailSentences(''), '')
})

test('condensePrompt 带 prevTail 时加入衔接要求且不复述', () => {
  const args = {
    bookTitle: '测试书',
    chapterTitle: '第一章',
    chapterText: 'English source text. '.repeat(20),
    chapterHtml: '',
    config: { provider: 'demo', model: 'm', apiKey: '' } as ModelConfig,
    demo: true,
  } as unknown as GenerateArgs
  const chunk: Chunk = { sectionIndex: 0, title: '小节', text: '这是待读薄的段落内容，足够长才能进入处理。', images: [] }
  assert.ok(!condensePrompt(args, chunk).includes('衔接要求'))
  const linked = condensePrompt(args, chunk, '环境设计把一次决定变成默认设置。')
  assert.ok(linked.includes('衔接要求'))
  assert.ok(linked.includes('环境设计把一次决定变成默认设置。'))
  assert.ok(linked.includes('严禁复述'))
})

interface MockHandle {
  port: number
  prompts(): string[]
  close(): Promise<void>
}

function completion(content: string): string {
  return JSON.stringify({
    choices: [{ message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
  })
}

async function startServer(handler: (step: string, prompt: string) => { status: number; content: string }): Promise<MockHandle> {
  const captured: string[] = []
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      captured.push(body)
      const markers: Array<[string, string]> = [
        ['condense', '把一本书读薄'],
        ['extract-cards', '任务一'],
        ['refilter-cards', '超过了上限'],
        ['expand-cards', '有限延伸'],
        ['audit-details', '第二轮细节回查'],
        ['audit-tail', '尾部片段做断言回查'],
        ['recover-evidence', '逐字找回'],
      ]
      const step = markers.find(([, marker]) => body.includes(marker))?.[0] ?? 'unknown'
      const handled = step === 'unknown' ? { status: 400, content: 'no handler' } : handler(step, body)
      response.writeHead(handled.status, { 'content-type': 'application/json' })
      response.end(handled.status === 200 ? completion(handled.content) : JSON.stringify({ error: { message: `mock ${handled.status}` } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    prompts: () => captured,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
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

test('读薄拆半重试：后半 prompt 携带前半成功结果的尾部（不加模型调用）', async () => {
  const paragraph = '注意力不是无限的，每一次切换都会留下认知残留，所以需要环境设计来兜底。'
  const chapterText = Array.from({ length: 24 }, (_, i) => `${paragraph}这是第${i}个论证段落。`).join('\n\n')
  const chapterHtml = `<h2>大节</h2>${chapterText.split('\n\n').map((p) => `<p>${p}</p>`).join('')}`
  let condenseCalls = 0
  const server = await startServer((step) => {
    if (step === 'condense') {
      condenseCalls += 1
      // 第一次整块请求失败（非超时、不可重试）→ 走拆半顺序重试。
      if (condenseCalls === 1) return { status: 400, content: 'mock reject' }
      return {
        status: 200,
        content: JSON.stringify({
          compressed: `读薄段${condenseCalls}，论证链保留。独有尾句${condenseCalls}号讲的是复位成本。`,
          omitted: [],
        }),
      }
    }
    if (step === 'extract-cards' || step === 'refilter-cards') {
      return {
        status: 200,
        content: JSON.stringify({
          cards: [
            { point: '环境设计减少决策消耗。', role: '支撑', evidence: '', section: '', concepts: [], importance: 4 },
            { point: '觉察速度是训练目标。', role: '支撑', evidence: '', section: '', concepts: [], importance: 3 },
          ],
        }),
      }
    }
    return { status: 400, content: 'unused step' }
  })
  try {
    await generateChapterNotes(
      {
        bookTitle: '衔接测试',
        chapterTitle: '第一章',
        chapterText,
        chapterHtml,
        config: modelConfig(server.port),
        demo: false,
        mode: 'standard',
      },
      () => undefined,
      new AbortController().signal,
    )
    const condensePrompts = server.prompts().filter((prompt) => prompt.includes('把一本书读薄'))
    assert.ok(condensePrompts.length >= 3, `整块一次 + 拆半两次，实际 ${condensePrompts.length}`)
    assert.ok(!condensePrompts[1]!.includes('衔接要求'), '前半没有更早的成功结果，不带衔接')
    const last = condensePrompts.at(-1)!
    assert.ok(last.includes('衔接要求'), '后半必须带前一次的读薄尾部')
    assert.ok(last.includes('独有尾句2号讲的是复位成本'), '衔接内容来自上一次成功结果的原样截取')
  } finally {
    await server.close()
  }
})

test('分段提炼：后一段 prompt 带前一段已提炼要点尾部', async () => {
  const paragraph = '注意力不是无限的，每一次切换都会留下认知残留，所以需要环境设计来兜底。'
  const chapterText = Array.from({ length: 100 }, (_, i) => `${paragraph}这是第${i}个论证段落。`).join('\n\n')
  const chapterHtml = `<h2>大节</h2>${chapterText.split('\n\n').map((p) => `<p>${p}</p>`).join('')}`
  const hugeParagraph = '读薄稿段落，继续讨论注意力与环境的机制。'.repeat(4)
  const hugeCompressed = Array.from({ length: 300 }, (_, i) => `${hugeParagraph}编号${i}。`).join('\n\n')
  assert.ok(hugeCompressed.length > 26_000, '读薄稿需超过 26k 提炼窗口才会分段')
  let extractCalls = 0
  const server = await startServer((step) => {
    if (step === 'condense') {
      return { status: 200, content: JSON.stringify({ compressed: hugeCompressed, omitted: [] }) }
    }
    if (step === 'extract-cards') {
      extractCalls += 1
      const point = extractCalls === 1 ? '前段卡片甲讲的是注意力残留。' : '尾部卡片乙位于二十六千字符之后。'
      return {
        status: 200,
        content: JSON.stringify({ cards: [{ point, role: '甲', evidence: '', section: '', concepts: [], importance: 4 }] }),
      }
    }
    return { status: 400, content: 'unused step' }
  })
  try {
    const result = await generateChapterNotes(
      {
        bookTitle: '衔接测试',
        chapterTitle: '第一章',
        chapterText,
        chapterHtml,
        config: modelConfig(server.port),
        demo: false,
        mode: 'standard',
      },
      () => undefined,
      new AbortController().signal,
    )
    assert.ok(extractCalls >= 2, `超过窗口的读薄稿应分段提炼，实际 ${extractCalls} 次`)
    const extractPrompts = server.prompts().filter((prompt) => prompt.includes('任务一'))
    assert.ok(!extractPrompts[0]!.includes('前面部分已经提炼过这些要点的结尾'))
    const linked = extractPrompts.slice(1).find((prompt) => prompt.includes('前面部分已经提炼过这些要点的结尾'))
    assert.ok(linked, '第二段起应带上一段结果的尾部要点')
    // 第一段只产出了「前段卡片甲」，尾部要点必须来自它。
    assert.match(linked!, /前段卡片甲/)
    assert.equal(result.notes.length >= 2, true)
  } finally {
    await server.close()
  }
})
