import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import { parseGlossaryPairs, translateChapter } from '../electron/ai/translate.js'

function completion(text: string): string {
  return JSON.stringify({
    id: 'chatcmpl-glossary',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  })
}

/** 从翻译 prompt（末尾一行 JSON 字符串数组）里还原待译文本，返回等长的中文译文数组。 */
function translatePromptTexts(prompt: string): string[] {
  const lines = prompt.split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!
    if (line.startsWith('[')) {
      try {
        const parsed = JSON.parse(line) as unknown
        if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
          return parsed as string[]
        }
      } catch {
        // 继续向上找。
      }
    }
  }
  return []
}

interface CapturedRequest {
  isGlossary: boolean
  isTranslate: boolean
  prompt: string
}

/**
 * Wave B「翻译批间术语表」：全书/章翻译时首批抽 ~20 条「原文→译文」映射，
 * 随后续批次 prompt 附带（章节任务内存，不落库）。
 */
async function startServer(responder: (request: CapturedRequest) => string): Promise<{
  port: number
  requests: CapturedRequest[]
  close(): Promise<void>
}> {
  const requests: CapturedRequest[] = []
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      let prompt = ''
      try {
        const payload = JSON.parse(body) as { messages?: Array<{ content?: unknown }> }
        prompt = (payload.messages ?? []).map((message) => String(message.content ?? '')).join('\n')
      } catch {
        prompt = body
      }
      const captured: CapturedRequest = {
        isGlossary: prompt.includes('抽取最多 20 条') && prompt.includes('原文与译文的对照'),
        isTranslate: prompt.includes('你在翻译《'),
        prompt,
      }
      requests.push(captured)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(completion(responder(captured)))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function longParagraph(marker: string): string {
  return `This paragraph about ${marker} is padded with enough english words to approach the batch limit. `.repeat(
    9,
  )
}

test('多批次翻译：首批之后抽一次术语表，并随后续批次 prompt 附带', async () => {
  // 30 段 × ~900 字符 > MAX_BATCH_CHARS(5000)，至少分两批。
  const paragraphs = Array.from({ length: 30 }, (_, index) => longParagraph(`topic-${index}`))
  const html = paragraphs.map((paragraph) => `<p>${paragraph}</p>`).join('')
  const server = await startServer((request) => {
    if (request.isGlossary) {
      return JSON.stringify([
        ['Marlinspike', '马林斯派克'],
        ['the Great Reset', '大重置'],
      ])
    }
    const texts = translatePromptTexts(request.prompt)
    return JSON.stringify(texts.map((text, index) => `译文${index}：${text.slice(0, 24)}……马林斯派克。`))
  })
  try {
    const result = await translateChapter({
      bookTitle: 'Glossary Book',
      chapterTitle: 'Long Chapter',
      html,
      text: paragraphs.join('\n\n'),
      config: {
        provider: 'openai',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        model: 'mock-model',
        apiKey: 'test-key',
      },
      signal: new AbortController().signal,
    })
    const glossaryCalls = server.requests.filter((request) => request.isGlossary)
    assert.equal(glossaryCalls.length, 1, '术语表只应在首批后抽一次')
    const translateCalls = server.requests.filter((request) => request.isTranslate)
    assert.ok(translateCalls.length >= 2, `应该分批翻译，实际 ${translateCalls.length} 次`)
    const carried = translateCalls.filter((request) =>
      request.prompt.includes('已确定的术语对照（后续批次必须沿用右列译名，不要另译）：Marlinspike→马林斯派克；the Great Reset→大重置。'),
    )
    assert.ok(carried.length >= 1, '后续批次 prompt 必须携带术语对照')
    // 首批不带（抽取发生在首批之后）。
    assert.ok(!translateCalls[0]!.prompt.includes('已确定的术语对照'))
    // 章节仍正常落库：单元计数与原文回退口径不变。
    assert.equal(result.totalUnits, 30)
    assert.equal(result.failedUnits, 0)
    assert.match(result.html, /马林斯派克/)
  } finally {
    await server.close()
  }
})

test('单批次章节不触发术语表抽取（成本护栏）', async () => {
  const paragraph = 'This chapter is short enough for one batch. '.repeat(4)
  const html = `<p>${paragraph}</p><p>${paragraph}</p>`
  const server = await startServer((request) => {
    const texts = translatePromptTexts(request.prompt)
    return JSON.stringify(texts.map((_, index) => `中文译文${index}。`))
  })
  try {
    await translateChapter({
      bookTitle: 'Short Book',
      chapterTitle: 'Short Chapter',
      html,
      text: `${paragraph}\n\n${paragraph}`,
      config: {
        provider: 'openai',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        model: 'mock-model',
        apiKey: 'test-key',
      },
      signal: new AbortController().signal,
    })
    assert.equal(
      server.requests.filter((request) => request.isGlossary).length,
      0,
      '只有一批时没有「后续批次」，不该多花一次抽取请求',
    )
  } finally {
    await server.close()
  }
})

test('parseGlossaryPairs 拒绝占位符/自映射并去重封顶', () => {
  const pairs = parseGlossaryPairs(
    JSON.stringify([
      ['Marlinspike', '马林斯派克'],
      ['Marlinspike', '另一译名'],
      ['Same', 'Same'],
      ['⟦C0⟧', '坏占位符'],
      ['坏来源', '⟦X1⟧'],
      { source: 'the Great Reset', target: '大重置' },
      ['超长术语'.repeat(40), '目标'],
    ]),
  )
  assert.deepEqual(
    pairs.map(([source]) => source),
    ['Marlinspike', 'the Great Reset', '超长术语'.repeat(40).slice(0, 60)],
  )
  assert.deepEqual(parseGlossaryPairs('这不是 JSON'), [])
})

test('术语表抽取失败不阻断翻译（降级为空表）', async () => {
  const paragraphs = Array.from({ length: 30 }, (_, index) => longParagraph(`topic-${index}`))
  const html = paragraphs.map((paragraph) => `<p>${paragraph}</p>`).join('')
  let glossarySeen = 0
  const server = await startServer((request) => {
    if (request.isGlossary) {
      glossarySeen += 1
      return '模型今天不配合，返回了一段散文'
    }
    const texts = translatePromptTexts(request.prompt)
    return JSON.stringify(texts.map((text, index) => `译文${index}：${text.slice(0, 12)}……`))
  })
  try {
    const result = await translateChapter({
      bookTitle: 'Glossary Book',
      chapterTitle: 'Broken Glossary',
      html,
      text: paragraphs.join('\n\n'),
      config: {
        provider: 'openai',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        model: 'mock-model',
        apiKey: 'test-key',
      },
      signal: new AbortController().signal,
    })
    assert.equal(glossarySeen, 1)
    assert.equal(result.failedUnits, 0, '抽取失败后翻译本身照常完成')
    assert.match(result.html, /译文0/)
    // 不再有第二次抽取（每章只尝试一次）。
    assert.equal(server.requests.filter((request) => request.isGlossary).length, 1)
  } finally {
    await server.close()
  }
})
