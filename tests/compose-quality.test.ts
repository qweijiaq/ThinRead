import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  composeBook,
  splitFrameOutput,
  stripAuditScaffold,
  type ComposeSource,
} from '../electron/ai/book-compose.js'
import { readComposeDegradation, composeDegradedNotice } from '../src/components/BookCompose.js'

/**
 * 成书质量元数据的回归（B1.4 / B1.5 / B1.8 / B2.6）。
 *
 * 全部走本地 mock provider，不真调模型：`completion()` 直接把 mock 的 `choices` 还给 AI SDK，
 * 与 `compose-pipeline.test.ts` 同一套路。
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

/**
 * 按提示词内容分派的 mock 模型服务。
 * 成书的三类请求（分组改写 / 终审全文 / 长文补框架）靠提示语区分，不靠调用序号，
 * 因为分组改写是并发跑的，序号不稳定。
 */
async function startMock(
  route: (prompt: string) => { status: number; content: string },
): Promise<MockHandle> {
  const captured: string[] = []
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const prompt = collectTexts(raw).join('\n')
      captured.push(prompt)
      const outcome = prompt ? route(prompt) : { status: 500, content: 'no prompt' }
      response.writeHead(outcome.status, { 'content-type': 'application/json' })
      response.end(outcome.status === 200 ? completion(outcome.content) : JSON.stringify({ error: { message: 'mock provider failure' } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    prompts: () => captured,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  }
}

/** 从 AI SDK 的请求体里把所有文本取出来：`content` 可能是字符串，也可能是 parts 数组。 */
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
    // 请求体不是 JSON：忽略。
  }
  return found
}

function composeArgs(
  port: number,
  sources: ComposeSource[],
  mode?: 'fast' | 'standard' | 'deep',
  cacheDir?: string,
) {
  return {
    bookTitle: '环境之书',
    author: '测试作者',
    sources,
    options: { length: 'tight' as const, voice: 'calm' as const },
    mode,
    ...(cacheDir ? { cacheDir } : {}),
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

const ARTICLE = ['# 环境比意志更可靠', '', '> 把选择提前做完', '', '导语一段。', '', '## 小节', '', '正文一段。'].join('\n')

function chapters(count: number, chars: number, audit = false): ComposeSource[] {
  return Array.from({ length: count }, (_unused, index) => ({
    title: `第${index + 1}章`,
    content: `第${index + 1}章的正文。${'注意力不是无限的。'.repeat(Math.ceil(chars / 8))}` + (audit ? `\n\n此外，回查原文时还有几点值得补充：作者漏了一个对照实验；脚注里的年份对不上。` : ''),
    cards: [],
  }))
}

// ─── splitFrameOutput：结尾分隔符写错不再静默丢结尾 ─────────────────────────

test('长文框架：分隔符正常时按标记切开开头与结尾', () => {
  const raw = ['# 标题', '> 副标题', '', '导语段落。', '', '<<<END>>>', '', '结尾第一段。', '', '结尾第二段。'].join('\n')
  const frame = splitFrameOutput(raw)
  assert.equal(frame.markerFound, true)
  assert.match(frame.head, /导语段落/)
  assert.doesNotMatch(frame.head, /结尾第一段/)
  assert.equal(frame.tail, '结尾第一段。\n\n结尾第二段。')
})

test('长文框架：分隔符写成 << END >> > 或全角尖括号也能切开', () => {
  for (const marker of ['<< END >> >', '＜＜END＞＞', '<<<  END  >>>']) {
    const frame = splitFrameOutput(['# 标题', '导语。', '', marker, '', '结尾段落。'].join('\n'))
    assert.equal(frame.markerFound, true, `标记没被识别：${marker}`)
    assert.match(frame.tail, /结尾段落/)
  }
})

test('长文框架：完全没有分隔符时按末尾标题兜底切出结尾，并标记 markerFound=false', () => {
  const raw = ['# 标题', '', '> 副标题', '', '导语段落。', '', '## 还剩一个问题', '', '结尾第一段。', '', '结尾第二段。'].join('\n')
  const frame = splitFrameOutput(raw)
  assert.equal(frame.markerFound, false)
  assert.match(frame.head, /导语段落/)
  assert.doesNotMatch(frame.head, /还剩一个问题/)
  assert.match(frame.tail, /^## 还剩一个问题/)
  assert.match(frame.tail, /结尾第二段/)
})

test('长文框架：兜底切分不丢字，也不把标题行吃进结尾', () => {
  const raw = ['# 只有一个标题的情况']
  const frame = splitFrameOutput(raw.join('\n'))
  assert.equal(frame.markerFound, false)
  assert.equal(frame.head, '# 只有一个标题的情况')
  assert.equal(frame.tail, '')

  const plain = ['# 标题', '导语。', '正文。', '倒数第三段。', '倒数第二段。', '最后一段。'].join('\n')
  const fallback = splitFrameOutput(plain)
  assert.equal(fallback.markerFound, false)
  assert.match(fallback.tail, /最后一段。/)
  assert.match(`${fallback.head}${fallback.tail}`, /导语。/)
})

// ─── stripAuditScaffold：读薄稿里的审计套话不进成稿 ─────────────────────────

test('剥掉 notes 端追加的回查套话段落，正文原样保留', () => {
  const body = '## 环境设计\n\n注意力不是无限的。\n\n把手机移出视线更可靠。'
  const withAudit = `${body}\n\n此外，回查原文时还有几点值得补充：作者漏了一个对照实验；脚注年份对不上。`
  assert.equal(stripAuditScaffold(withAudit).trim(), body)
  assert.equal(stripAuditScaffold(body), body, '没有套话时不该改动正文')
})

test('套话的加粗/小标题变体同样剥掉', () => {
  const body = '正文段落。'
  for (const tail of ['**补遗**：还有两处待核。', '## 回查补充\n\n两处待核。', '（对照原文回查后补充）：一处年份存疑。']) {
    const stripped = stripAuditScaffold(`${body}\n\n${tail}`)
    assert.doesNotMatch(stripped, /补遗|回查/, `没剥掉：${tail}`)
    assert.match(stripped, /正文段落/)
  }
})

test('正文中间提到「回查」的普通句子不动，整段都是套话时保持原样', () => {
  const keep = '作者在这一节回查原文时发现证据不足，值得补充的是他自己的更正说明。'
  assert.equal(stripAuditScaffold(keep), keep)
  // 全是套话时不能把正文剥成空串：成书要求非空内容，宁可留着套话。
  const onlyAudit = '此外，回查原文时还有几点值得补充：一处待核。'
  assert.equal(stripAuditScaffold(onlyAudit), onlyAudit)
})

// ─── compose-v7 新增环节的统一走法 ─────────────────────────────────────────
// 本文件的用例锁定的是「指定环节失败 → 恰好一条对应降级」。v7 在批前多了一次
// 「全书提纲+术语表」、批后多了一次「一致性对齐」：提纲若不可解析则不缓存（重跑会
// 再发一次请求），对齐若输出长度异常会补记 `align-pass` 降级。两者都按「正常放行」
// 处理——提纲返回可解析 JSON、对齐原样回显草稿，让噪声不混进被断言的环节。

const BLUEPRINT_MARKER = '标题与各章首段（截断）'
const ALIGN_MARKER = '请只做全书一致性对齐'
const ALIGN_ECHO_HEAD = '只输出对齐后的全文 Markdown，不要解释。'

const BLUEPRINT_OK = JSON.stringify({
  outline: '全书按「机制—方法—复盘」推进。',
  terms: ['注意力残留→注意力残响'],
})

/** 对齐 pass 原样回显收到的草稿：长度比 1.0，护栏放行、结果进缓存。 */
function alignEcho(prompt: string): string {
  const at = prompt.indexOf(ALIGN_ECHO_HEAD)
  return at >= 0 ? prompt.slice(at + ALIGN_ECHO_HEAD.length).trim() : ARTICLE
}

// ─── B2.6：篇/部层级进提示词 ───────────────────────────────────────────────

test('成书提示词带上章节所属的篇/部，模型看得出层级', async () => {
  const sources = chapters(1, 400)
  sources[0]!.partTitle = '第二部'
  const server = await startMock(() => ({ status: 200, content: ARTICLE }))
  try {
    await composeBook(composeArgs(server.port, sources))
    const prompt = server.prompts().join('\n')
    assert.match(prompt, /属于「第二部」/)
  } finally {
    await server.close()
  }
})

// ─── B1.5：批次失败回退原文要留痕，且不带进成稿 ────────────────────────────

test('分组改写失败时回退读薄稿并标记 degraded，审计套话不从兜底路径漏进成稿', async () => {
  // 27_000 字 > SINGLE_PASS_CHARS(24_000)：走分组改写，每章各一批。
  const sources = chapters(3, 9_000, true)
  const server = await startMock((prompt) => {
    if (prompt.includes(ALIGN_MARKER)) return { status: 200, content: alignEcho(prompt) }
    if (prompt.includes('把下面的读薄稿整理成整本书正文中的一段')) {
      // 第二章那一批注定失败。
      if (prompt.includes('第2章')) return { status: 400, content: '' }
      return { status: 200, content: '## 整理后的小节\n\n这一组已经润色过。' }
    }
    return { status: 200, content: ARTICLE }
  })
  try {
    const result = await composeBook(composeArgs(server.port, sources))
    assert.equal(result.degraded, true)
    assert.equal(result.degradedSteps?.length, 1)
    assert.equal(result.degradedSteps?.[0]?.stage, 'rewrite-batch')
    assert.deepEqual(result.degradedSteps?.[0]?.titles, ['第2章'])
    assert.match(result.degradedReason ?? '', /第 2 组章节改写失败/)
    // 终审提示词里带的是兜底正文，且已经被剥干净。
    const finalPrompt = server.prompts().find((prompt) => prompt.includes('下面是已经按章节整理过的草稿')) ?? ''
    assert.match(finalPrompt, /第2章的正文/)
    assert.doesNotMatch(finalPrompt, /此外，回查原文/)
  } finally {
    await server.close()
  }
})

test('全部批次都失败时每个批次各留一条降级记录', async () => {
  const sources = chapters(3, 9_000)
  const server = await startMock((prompt) => {
    if (prompt.includes(ALIGN_MARKER)) return { status: 200, content: alignEcho(prompt) }
    if (prompt.includes('把下面的读薄稿整理成整本书正文中的一段')) return { status: 400, content: '' }
    return { status: 200, content: ARTICLE }
  })
  try {
    const result = await composeBook(composeArgs(server.port, sources))
    assert.equal(result.degraded, true)
    assert.equal(result.degradedSteps?.length, 3)
    assert.deepEqual(
      (result.degradedSteps ?? []).map((step) => step.titles?.[0]),
      ['第1章', '第2章', '第3章'],
      '降级记录要按批次顺序排，否则同一本书每次提示文案都不同',
    )
    assert.ok((result.degradedReason ?? '').includes('第 3 组'))
    // 「回退原文」不能让整本残缺：三章内容都要出现在交给终审的草稿里，成稿照常交付。
    const finalPrompt = server.prompts().find((prompt) => prompt.includes('下面是已经按章节整理过的草稿')) ?? ''
    assert.match(finalPrompt, /第1章的正文/)
    assert.match(finalPrompt, /第2章的正文/)
    assert.match(finalPrompt, /第3章的正文/)
    assert.match(result.markdown, /# 环境比意志更可靠/)
    assert.ok(result.outputChars > 0)
  } finally {
    await server.close()
  }
})

// ─── B1.4：长文结尾不再静默丢失 ────────────────────────────────────────────

/** 让「分组改写」产出的正文总量超过 `finalEditorChars(standard)=40_000`，从而走补框架路径。 */
test('长文补框架：模型漏写分隔符时结尾仍被放在正文之后，并记录降级', async () => {
  const sources = chapters(3, 9_000)
  const longSection = `## 整理后的小节\n\n${'环境会替我们做决定。'.repeat(2_000)}`
  const frameWithoutMarker = ['# 标题', '', '> 副标题', '', '导语段落。', '', '## 还剩一个问题', '', '结尾第一段。', '', '结尾第二段。'].join('\n')
  const server = await startMock((prompt) => {
    if (prompt.includes('把下面的读薄稿整理成整本书正文中的一段')) return { status: 200, content: longSection }
    if (prompt.includes('输出格式（严格遵守）')) return { status: 200, content: frameWithoutMarker }
    return { status: 200, content: ARTICLE }
  })
  try {
    const result = await composeBook(composeArgs(server.port, sources))
    assert.equal(result.degraded, true)
    assert.ok(result.degradedSteps?.some((step) => step.stage === 'frame-tail'))
    assert.match(result.markdown, /还剩一个问题/)
    assert.match(result.markdown.trimEnd(), /结尾第二段。$/, '结尾必须落在成稿最后，而不是被当成导语')
    assert.ok(
      result.markdown.indexOf('还剩一个问题') > result.markdown.indexOf('环境会替我们做决定'),
      '结尾段落排在正文之后',
    )
    assert.match(result.markdown, /^# 标题/)
  } finally {
    await server.close()
  }
})

test('长文补框架：分隔符写对时不算降级', async () => {
  const sources = chapters(3, 9_000)
  const longSection = `## 整理后的小节\n\n${'环境会替我们做决定。'.repeat(2_000)}`
  const frameWithMarker = ['# 标题', '', '> 副标题', '', '导语段落。', '', '<<<END>>>', '', '结尾第一段。'].join('\n')
  const server = await startMock((prompt) => {
    if (prompt.includes('把下面的读薄稿整理成整本书正文中的一段')) return { status: 200, content: longSection }
    if (prompt.includes('输出格式（严格遵守）')) return { status: 200, content: frameWithMarker }
    return { status: 200, content: ARTICLE }
  })
  try {
    const result = await composeBook(composeArgs(server.port, sources))
    assert.equal(result.degraded, false)
    assert.equal(result.degradedSteps, undefined)
    assert.match(result.markdown.trimEnd(), /结尾第一段。$/)
    assert.doesNotMatch(result.markdown, /<<<END>>>/)
  } finally {
    await server.close()
  }
})

test('终审失败时使用分段整理稿交付，并标记 final-polish', async () => {
  const sources = chapters(3, 9_000)
  const server = await startMock((prompt) => {
    if (prompt.includes(ALIGN_MARKER)) return { status: 200, content: alignEcho(prompt) }
    if (prompt.includes('把下面的读薄稿整理成整本书正文中的一段')) return { status: 200, content: '## 小节\n\n整理好的正文。' }
    return { status: 400, content: '' }
  })
  try {
    const result = await composeBook(composeArgs(server.port, sources))
    assert.equal(result.degraded, true)
    assert.deepEqual(result.degradedSteps?.map((step) => step.stage), ['final-polish'])
    assert.match(result.markdown, /整理好的正文/)
    assert.match(result.markdown, /^# 《环境之书》读书笔记/)
  } finally {
    await server.close()
  }
})

// ─── 渲染层读取（B1.5 提示位） ─────────────────────────────────────────────

test('渲染层从落库 JSON 里读出降级信息', () => {
  assert.deepEqual(readComposeDegradation(null), { degraded: false, reason: '' })
  assert.deepEqual(readComposeDegradation('# 旧版纯文本稿'), { degraded: false, reason: '' })
  assert.deepEqual(readComposeDegradation({ degraded: false }), { degraded: false, reason: '' })
  const stored = JSON.stringify({ markdown: '# 稿', degraded: true, degradedReason: '第 2 组章节改写失败，已原样回退读薄稿' })
  assert.deepEqual(readComposeDegradation(stored), {
    degraded: true,
    reason: '第 2 组章节改写失败，已原样回退读薄稿',
  })
  assert.equal(composeDegradedNotice(readComposeDegradation(stored)), '第 2 组章节改写失败，已原样回退读薄稿')
  assert.match(composeDegradedNotice(readComposeDegradation({ degraded: true })), /原样回退/)
  assert.equal(composeDegradedNotice({ degraded: false, reason: '不该出现' }), '')
})

// ─── B2.6 续：partTitle 要穿过每一条提示词/交付路径 ────────────────────────

test('长文补框架的章节提纲带上「篇/部 / 章」层级', async () => {
  const sources = chapters(3, 9_000)
  sources.forEach((source) => {
    source.partTitle = '第二部'
  })
  const longSection = `## 整理后的小节\n\n${'环境会替我们做决定。'.repeat(2_000)}`
  const frame = ['# 标题', '', '> 副标题', '', '导语段落。', '', '<<<END>>>', '', '结尾第一段。'].join('\n')
  const server = await startMock((prompt) => {
    if (prompt.includes('把下面的读薄稿整理成整本书正文中的一段')) return { status: 200, content: longSection }
    if (prompt.includes('输出格式（严格遵守）')) return { status: 200, content: frame }
    return { status: 200, content: ARTICLE }
  })
  try {
    const result = await composeBook(composeArgs(server.port, sources))
    assert.equal(result.degraded, false, '分隔符写对时不应有别的降级来源混进来')
    const framePrompt = server.prompts().find((prompt) => prompt.includes('章节提纲：')) ?? ''
    assert.match(framePrompt, /第二部 \/ 第1章/, '提纲行要写成「部 / 章」，模型才看得出层级')
  } finally {
    await server.close()
  }
})

test('超长章节切分后的续段仍带篇/部归属', async () => {
  // 单章 ~36_000 字 > BATCH_CHARS(12_000)：splitOversizedSource 按硬长度切成多段。
  const sources: ComposeSource[] = [
    {
      title: '第一章',
      partTitle: '第一部',
      content: `第一章开头。${'注意力不是无限的。'.repeat(4_000)}`,
      cards: [],
    },
  ]
  const server = await startMock((prompt) => {
    if (prompt.includes('把下面的读薄稿整理成整本书正文中的一段')) return { status: 200, content: '## 小节\n\n整理好的正文。' }
    return { status: 200, content: ARTICLE }
  })
  try {
    await composeBook(composeArgs(server.port, sources))
    const batchPrompts = server.prompts().filter((prompt) => prompt.includes('把下面的读薄稿整理成整本书正文中的一段'))
    assert.ok(batchPrompts.length >= 2, '超长章节应被切成多批')
    const continuation = batchPrompts.find((prompt) => prompt.includes('第一章（续 2）'))
    assert.ok(continuation, '应有「（续 2）」分段')
    assert.match(continuation, /属于「第一部」/, '续段丢失部级归属会让模型把后文当孤立章节')
  } finally {
    await server.close()
  }
})

test('终审失败用整理稿交付时，提示词专用的（属于「…」）标记被剥掉', async () => {
  const sources = chapters(1, 400)
  sources[0]!.partTitle = '第二部'
  const server = await startMock(() => ({ status: 400, content: '' }))
  try {
    const result = await composeBook(composeArgs(server.port, sources))
    assert.equal(result.degraded, true)
    assert.deepEqual(result.degradedSteps?.map((step) => step.stage), ['final-polish'])
    assert.match(result.markdown, /## 第1章/, '章节正文要留在成稿里')
    assert.doesNotMatch(result.markdown, /属于「第二部」/, '提示词内部标记不该出现在交付稿标题里')
  } finally {
    await server.close()
  }
})

test('成书缓存要带着「结尾是兜底归位」的结论：重跑命中缓存仍算降级', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-compose-cache-'))
  const sources = chapters(3, 9_000)
  const longSection = `## 整理后的小节\n\n${'环境会替我们做决定。'.repeat(2_000)}`
  const frameWithoutMarker = ['# 标题', '', '> 副标题', '', '导语段落。', '', '## 还剩一个问题', '', '结尾第一段。'].join('\n')
  const server = await startMock((prompt) => {
    if (prompt.includes(BLUEPRINT_MARKER)) return { status: 200, content: BLUEPRINT_OK }
    if (prompt.includes(ALIGN_MARKER)) return { status: 200, content: alignEcho(prompt) }
    if (prompt.includes('把下面的读薄稿整理成整本书正文中的一段')) return { status: 200, content: longSection }
    if (prompt.includes('输出格式（严格遵守）')) return { status: 200, content: frameWithoutMarker }
    return { status: 200, content: ARTICLE }
  })
  try {
    const first = await composeBook(composeArgs(server.port, sources, undefined, cacheDir))
    assert.equal(first.degraded, true)
    assert.ok(first.degradedSteps?.some((step) => step.stage === 'frame-tail'))
    const promptsAfterFirst = server.prompts().length

    // 第二次重跑：批次与框架都命中缓存，一条模型请求都不该再发；
    // 降级结论必须随缓存一起回来，否则重开应用后残缺成稿被当成完美稿。
    const second = await composeBook(composeArgs(server.port, sources, undefined, cacheDir))
    assert.equal(server.prompts().length, promptsAfterFirst, '缓存命中时不应再请求模型')
    assert.equal(second.degraded, true)
    assert.ok(second.degradedSteps?.some((step) => step.stage === 'frame-tail'))
    assert.equal(second.markdown, first.markdown)
  } finally {
    await server.close()
    fs.rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('主进程成书入口把 partTitle 带进 sources（正式与对比两条路径）', () => {
  // `composeBook` 侧的行为由上面的用例锁定；这里守卫的是「ipc 构造 sources 时确实透传」：
  // 一旦回归（比如有人重构 flatMap 时漏掉字段），模型永远拿不到篇/部层级且无人报错。
  const ipcSource = fs.readFileSync(path.join(process.cwd(), 'electron', 'ipc.ts'), 'utf8')
  const sites = ipcSource.match(/partTitle:\s*chapter\.partTitle/g) ?? []
  assert.ok(sites.length >= 2, 'book:compose 与 compose-compare 两处 sources 构造都要带 partTitle')
})
