import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import { translateChapter } from '../electron/ai/translate.js'

/**
 * 翻译质量回归（B1.6 失败段可见 / B1.7 含图含代码块不再整块不译）。
 * 与 `translate-html.test.ts` 同一套路：本地 mock provider，不真调模型。
 */

function completion(text: string): string {
  return JSON.stringify({
    id: 'chatcmpl-translate',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  })
}

function stringsOf(value: unknown, sink: string[] = []): string[] {
  if (typeof value === 'string') {
    sink.push(value)
  } else if (Array.isArray(value)) {
    for (const item of value) stringsOf(item, sink)
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) stringsOf(item, sink)
  }
  return sink
}

/** 提示词的最后一行是 `JSON.stringify(texts)`，把它还原成待译数组。 */
function textsOf(strings: string[]): string[] | null {
  for (const text of strings) {
    const match = text.match(/\[[\s\S]*\]\s*$/)
    if (!match) continue
    try {
      const parsed = JSON.parse(match[0]) as unknown
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) return parsed
    } catch {
      // 不是 JSON 数组，继续看下一个字符串。
    }
  }
  return null
}

interface MockHandle {
  port: number
  batches(): string[][]
  close(): Promise<void>
}

async function startMock(translate: (texts: string[]) => { status: number; content: string }): Promise<MockHandle> {
  const batches: string[][] = []
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      let texts: string[] | null = null
      try {
        texts = textsOf(stringsOf(JSON.parse(Buffer.concat(chunks).toString('utf8'))))
      } catch {
        texts = null
      }
      if (!texts) {
        response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'mock: no texts' } }))
        return
      }
      batches.push(texts)
      const outcome = translate(texts)
      response.writeHead(outcome.status, { 'content-type': outcome.status === 200 ? 'application/json' : 'application/json' })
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
    batches: () => batches,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  }
}

function args(port: number, html: string, text: string) {
  return {
    bookTitle: 'Deep Work',
    chapterTitle: 'Chapter One',
    html,
    text,
    config: {
      provider: 'openai' as const,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-model',
      apiKey: 'test-key',
    },
    signal: new AbortController().signal,
  }
}

/** 原样回显（加前缀），占位符自然被保留——用来验证「占位符回填」而不是模型行为。 */
const echo = { translate: (texts: string[]) => ({ status: 200, content: JSON.stringify(texts.map((text) => `译：${text}`)) }) }

test('含图片和行内代码的段落照常翻译，图片与代码原样回填', async () => {
  const html = [
    '<p>Put the <code>focus_mode</code> first.</p>',
    '<p>See <img src="fig1.png" alt="流程图"> for the whole layout.</p>',
    '<p>The chain below repeats it: <pre>const a = 1</pre> end of block.</p>',
  ].join('')
  const text = 'Put the focus_mode first. See fig1.png for the whole layout. The chain below repeats it. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock(echo.translate)
  try {
    const result = await translateChapter(args(server.port, html, text))
    // 旧实现在这里 `if (node.find('img, svg, pre').length > 0) return`：整块跳过，
    // 插图段落于是永远停在原文。
    assert.match(result.html, /<p>译：See <img src="fig1.png" alt="流程图"> for the whole layout\.<\/p>/)
    assert.match(result.html, /<code>focus_mode<\/code>/)
    assert.match(result.html, /译：Put the .* first\./)
    assert.match(result.html, /<pre>const a = 1<\/pre>/)
    assert.match(result.html, /end of block/)
    // 内部占位符不能漏进译文。
    assert.doesNotMatch(result.html, /⟦[COX]\d+⟧/)
    assert.doesNotMatch(result.text, /⟦/)
    assert.equal(result.failedUnits, 0)
    assert.ok(result.totalUnits >= 3)
  } finally {
    await server.close()
  }
})

test('整块只有一张图时不送模型，图片结构留在译文里', async () => {
  const html = '<p><img src="cover.png" alt="封面图"></p><p>Real sentence to translate here.</p>'
  const text = 'Real sentence to translate here. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock(echo.translate)
  try {
    const result = await translateChapter(args(server.port, html, text))
    assert.match(result.html, /<img src="cover.png"/)
    assert.match(result.html, /译：Real sentence to translate here\./)
    // 纯图片块没有可译文字，不该出现在送模型的单元里。
    const sent = server.batches().flat()
    assert.ok(sent.every((unit) => !/^⟦C\d+⟧$/.test(unit.trim())), `空块被送进模型：${JSON.stringify(sent)}`)
  } finally {
    await server.close()
  }
})

test('行内 em 与 a 保留标签和属性，只翻译里面的文字', async () => {
  const html = '<p>Read the <em>key point</em> and follow <a href="https://example.com/a?x=1&amp;y=2">this link</a>.</p>'
  const text = 'Read the key point and follow this link. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock(echo.translate)
  try {
    const result = await translateChapter(args(server.port, html, text))
    assert.match(result.html, /<p>译：Read the <em>key point<\/em> and follow <a href="https:\/\/example\.com\/a\?x=1&amp;y=2">this link<\/a>\.<\/p>/)
    assert.doesNotMatch(result.html, /⟦/)
  } finally {
    await server.close()
  }
})

test('模型把开合标记吞掉一半时宁可不带标签，也不留下没闭合的标签或占位符', async () => {
  const html = '<p>Read the <em>key point</em> now.</p>'
  const text = 'Read the key point now. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock((texts) => ({
    // 只留下开标记 ⟦O0⟧，把闭标记 ⟦X0⟧ 吞掉（模型常见的失误）。
    status: 200,
    content: JSON.stringify(texts.map((text) => `译：${text.replace(/⟦X\d+⟧/g, '')}`)),
  }))
  try {
    const result = await translateChapter(args(server.port, html, text))
    assert.doesNotMatch(result.html, /<\/?em>/, '不该出现单边标签')
    assert.doesNotMatch(result.html, /⟦/, '不该残留内部占位符')
    assert.match(result.html, /译：Read the key point now\./)
  } finally {
    await server.close()
  }
})

test('模型把占位符写成带空格的 ⟦ C0 ⟧ 时图片仍然回填，不丢图也不留标记', async () => {
  const html = '<p>See <img src="fig2.png" alt="another figure"> below.</p>'
  const text = 'See fig2.png below. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock((texts) => ({
    status: 200,
    content: JSON.stringify(texts.map((item) => `译：${item.replace(/⟦C(\d+)⟧/g, '⟦ C$1 ⟧')}`)),
  }))
  try {
    const result = await translateChapter(args(server.port, html, text))
    assert.match(result.html, /<img src="fig2.png"/, '占位符变形不能让图片消失')
    assert.doesNotMatch(result.html, /⟦/, '也不能把内部标记留在译文里')
  } finally {
    await server.close()
  }
})

test('行内标记写成带空格的 ⟦ O0 ⟧/⟦ X0 ⟧ 时成对还原，em 壳不丢', async () => {
  const html = '<p>Read the <em>key point</em> now.</p>'
  const text = 'Read the key point now. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock((texts) => ({
    status: 200,
    content: JSON.stringify(
      texts.map((item) =>
        `译：${item.replace(/⟦O(\d+)⟧/g, '⟦ O$1 ⟧').replace(/⟦X(\d+)⟧/g, '⟦ X$1 ⟧')}`,
      ),
    ),
  }))
  try {
    const result = await translateChapter(args(server.port, html, text))
    assert.match(result.html, /<em>key point<\/em>/, '空格变形后的开合标记也要配对还原')
    assert.doesNotMatch(result.html, /⟦/)
  } finally {
    await server.close()
  }
})

test('内嵌 svg 图形按占位符保留，段落文字照常翻译', async () => {
  const html = '<p>The curve below: <svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg> keeps its shape.</p>'
  const text = 'The curve below keeps its shape. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock(echo.translate)
  try {
    const result = await translateChapter(args(server.port, html, text))
    assert.match(result.html, /<svg/i, 'svg 图形不能被丢掉')
    assert.match(result.html, /<circle/, 'svg 内部结构原样回填')
    assert.match(result.html, /译：The curve below:/)
    assert.doesNotMatch(result.html, /⟦/)
  } finally {
    await server.close()
  }
})

test('模型凭空编造的占位符（含空格变体）被清理干净，不漏进译文', async () => {
  const html = '<p>Only a plain sentence here.</p><p>Another plain sentence here.</p>'
  const text = 'Only a plain sentence here. Another plain sentence here. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock((texts) => ({
    // 这段材料本来没有任何 ⟦…⟧，模型却按提示词里的例子自造了 C9 / O3X3 / 带空格的 C11。
    status: 200,
    content: JSON.stringify(
      texts.map((item, index) =>
        index === 0 ? `译：${item}⟦C9⟧⟦O3⟧编造⟦X3⟧` : `译：${item} ⟦ C11 ⟧`,
      ),
    ),
  }))
  try {
    const result = await translateChapter(args(server.port, html, text))
    assert.doesNotMatch(result.html, /⟦/, '编造的占位符不能出现在译文里')
    assert.match(result.html, /译：Only a plain sentence here\./)
    assert.match(result.html, /译：Another plain sentence here\./)
    assert.equal(result.failedUnits, 0, '清理编造标记不算翻译失败')
  } finally {
    await server.close()
  }
})

test('单段失败回退原文时统计 failedUnits，章节仍是可用的译文', async () => {
  const html = '<p>First sentence here.</p><p>Chapter two stays English.</p><p>Third sentence here.</p>'
  const text = 'First sentence here. Chapter two stays English. Third sentence here. ' + 'This is a longer English sentence for language detection. '.repeat(6)
  const server = await startMock((texts) => {
    if (texts.length > 1) return { status: 200, content: 'not a json array at all' }
    if (texts[0]?.includes('Chapter two')) return { status: 200, content: 'still not json' }
    return { status: 200, content: JSON.stringify(texts.map((item) => `译：${item}`)) }
  })
  try {
    const result = await translateChapter(args(server.port, html, text))
    assert.equal(result.totalUnits, 3)
    assert.equal(result.failedUnits, 1, '只有一段回退成原文，必须数得出来')
    assert.match(result.html, /译：First sentence here\./)
    assert.match(result.html, /译：Third sentence here\./)
    assert.match(result.html, /Chapter two stays English\./, '失败段保留原文')
  } finally {
    await server.close()
  }
})

test('没有 HTML 结构时走纯文本兜底，同样报告 failedUnits', async () => {
  // 四段各约 2_400 字：`splitTranslationChunks` 会打成两块，其中含 FAILME 的那块注定翻不出来。
  const paragraph = (label: string) => `${label} ${'english sentence here '.repeat(120)}`
  const text = [
    paragraph('Alpha one.'),
    paragraph('Beta two.'),
    paragraph('FAILME three.'),
    paragraph('Gamma four.'),
  ].join('\n\n')
  const server = await startMock((texts) =>
    texts.some((item) => item.includes('FAILME'))
      ? { status: 200, content: 'nope' }
      : { status: 200, content: JSON.stringify(texts.map((item) => `译：${item}`)) },
  )
  try {
    // 非正文块结构（`<div>` 不在块选择器里）→ collectBlocks 拿不到块 → 纯文本路径。
    const result = await translateChapter(args(server.port, `<div>${text}</div>`, text))
    assert.equal(result.totalUnits, 2)
    assert.equal(result.failedUnits, 1, '整块失败也要计入，否则章节看起来完全译好')
    assert.match(result.html, /译：Alpha one\./)
    assert.match(result.html, /FAILME three\./, '失败块保留原文')
  } finally {
    await server.close()
  }
})
