import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  evidenceWindows,
  extractionSegments,
  generateChapterNotes,
  sentenceTruncatedFallback,
} from '../electron/ai/notes.js'
import type { GenerateResult } from '../electron/ai/notes.js'
import type { NoteReport } from '../shared/types.js'
import type { ModelConfig } from '../electron/ai/provider.js'

// ─── 纯函数：分段提炼 / 句级回退 / 证据补窗 ────────────────────────────────

test('extractionSegments 超过窗口时按段切分且不丢尾部（审计项一）', () => {
  const paragraph = '这一段落讨论注意力残留如何影响深度阅读与写作的连续性。'.repeat(4)
  const text = Array.from({ length: 260 }, (_, i) => `${paragraph}第${i}小节补充论证。`).join('\n\n')
  assert.ok(text.length > 26_000)
  const segments = extractionSegments(text)
  assert.ok(segments.length >= 2, `应该拆成多段，实际 ${segments.length}`)
  for (const segment of segments) assert.ok(segment.length <= 26_000)
  // 不丢尾部：分段拼接覆盖原文的全部段落。
  const joined = segments.join('\n\n')
  assert.ok(joined.includes('第0小节补充论证'))
  assert.ok(joined.includes('第259小节补充论证'))
})

test('extractionSegments 不超窗时保持单段（行为不变）', () => {
  const text = '短读薄稿。'.repeat(100)
  assert.deepEqual(extractionSegments(text), [text])
})

test('sentenceTruncatedFallback 句级截断而不是整块原文（审计项四）', () => {
  const sentences = Array.from({ length: 20 }, (_, i) => `这是第${i}个完整句子，用来验证句级回退。`)
  const text = sentences.join('')
  const fallback = sentenceTruncatedFallback(text)
  assert.notEqual(fallback, text)
  assert.ok(fallback.length < text.length * 0.8)
  assert.ok(fallback.includes('这是第0个完整句子'))
  assert.ok(!fallback.includes('这是第19个完整句子'), '尾部句子应被截掉')
  assert.ok(fallback.endsWith('……'), '回退稿要带省略标记')
})

test('evidenceWindows 只对前缀之后的尾部开窗并封顶数量（审计项三）', () => {
  const short = '注意力有限。'.repeat(100)
  assert.deepEqual(evidenceWindows(short), [])
  const long = Array.from(
    { length: 600 },
    (_, i) => `窗口第${i}段，这段文字用来验证证据补窗只覆盖前缀之后的内容。`,
  ).join('\n\n')
  assert.ok(long.length > 12_000)
  const windows = evidenceWindows(long, 12_000, 6)
  assert.ok(windows.length >= 1)
  assert.ok(windows.length <= 6)
  for (const window of windows) assert.ok(window.length <= 12_000)
  // 前缀（已供过原文的 12k）不重发；尾部必须被覆盖到。
  assert.ok(!windows[0]!.includes('窗口第0段'))
  assert.ok(windows.at(-1)!.includes('窗口第599段'))
  const covered = windows.reduce((sum, window) => sum + window.length, 0)
  assert.ok(covered <= long.length - 12_000)
  assert.ok(covered >= long.length - 12_000 - windows.length * 4)
  // maxWindows 封顶生效。
  assert.ok(evidenceWindows(long, 1_000, 3).length <= 3)
})

// ─── 管线级：mock 模型服务 ────────────────────────────────────────────────

interface MockServer {
  port: number
  close(): Promise<void>
  countByStep(): Record<string, number>
}

function chatResponse(content: string): string {
  return JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] })
}

type StepHandler = (step: string, body: string) => { status: number; content: string } | null

/**
 * 按提示词内容分派的假模型服务：condense / extract-cards / recover-evidence。
 * 未命中分派表的请求返回 400（不可重试，测试快）。
 */
async function startDispatchServer(handler: StepHandler): Promise<MockServer> {
  const counts: Record<string, number> = {}
  const bump = (step: string): number => (counts[step] = (counts[step] ?? 0) + 1)
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const markers: Array<[string, string]> = [
        ['condense', '把一本书读薄'],
        ['extract-cards', '任务一'],
        ['recover-evidence', '逐字找回'],
        ['refilter-cards', '超过了上限'],
        ['expand-cards', '有限延伸'],
        ['audit-details', '第二轮细节回查'],
      ]
      const step = markers.find(([, marker]) => body.includes(marker))?.[0] ?? 'unknown'
      bump(step)
      const handled = handler(step, body)
      if (!handled || step === 'unknown') {
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: `mock: no handler for ${step}` } }))
        return
      }
      if (handled.status !== 200) {
        response.writeHead(handled.status, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: `mock ${handled.status}` } }))
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(chatResponse(handled.content))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    countByStep: () => ({ ...counts }),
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

async function run(
  port: number,
  input: { chapterText: string; chapterHtml: string; mode?: 'fast' | 'standard' | 'deep'; cacheDir?: string },
): Promise<GenerateResult> {
  return generateChapterNotes(
    {
      bookTitle: '读薄测试',
      chapterTitle: '第一章',
      chapterText: input.chapterText,
      chapterHtml: input.chapterHtml,
      config: modelConfig(port),
      demo: false,
      mode: input.mode ?? 'standard',
      ...(input.cacheDir ? { cacheDir: input.cacheDir } : {}),
    },
    () => undefined,
    new AbortController().signal,
  )
}

function condenseResponse(compressed: string): { status: number; content: string } {
  return { status: 200, content: JSON.stringify({ compressed, omitted: [] }) }
}

test('读薄稿超过提炼窗口时自动分段多次提炼并合并去重（审计项一，管线级）', async () => {
  const paragraph = '注意力不是无限的，每一次切换都会留下认知残留，所以需要环境设计来兜底。'
  const chapterText = Array.from({ length: 100 }, (_, i) => `${paragraph}这是第${i}个论证段落。`).join('\n\n')
  const chapterHtml = `<h2>大节</h2>${chapterText
    .split('\n\n')
    .map((p) => `<p>${p}</p>`)
    .join('')}`
  // 模型给出的读薄稿远超 26k 窗口：旧实现会 slice 掉尾部，后段卡片静默丢失。
  const hugeParagraph = '读薄稿段落，继续讨论注意力与环境的机制。'.repeat(4)
  const hugeCompressed = Array.from({ length: 300 }, (_, i) => `${hugeParagraph}编号${i}。`).join('\n\n')
  assert.ok(hugeCompressed.length > 26_000)

  let extractCalls = 0
  const server = await startDispatchServer((step) => {
    if (step === 'condense') return condenseResponse(hugeCompressed)
    if (step === 'extract-cards') {
      extractCalls += 1
      const dup = { point: '重复出现的知识点应当合并。', role: '重复卡', evidence: '', section: '', concepts: [], importance: 3 }
      return extractCalls === 1
        ? {
            status: 200,
            content: JSON.stringify({
              cards: [{ point: '前段卡片甲。', role: '甲', evidence: '', section: '', concepts: [], importance: 4 }, dup],
            }),
          }
        : {
            status: 200,
            content: JSON.stringify({
              cards: [{ point: '尾部卡片乙位于二十六千字符之后。', role: '乙', evidence: '', section: '', concepts: [], importance: 5 }, dup],
            }),
          }
    }
    return null
  })
  try {
    const result = await run(server.port, { chapterText, chapterHtml })
    assert.ok(extractCalls >= 2, `提炼输入超窗时应分段多次请求，实际 ${extractCalls} 次`)
    const points = result.notes.filter((note) => note.kind === 'point').map((note) => note.content)
    assert.ok(points.some((point) => point.includes('卡片甲')), '前段卡片应保留')
    assert.ok(points.some((point) => point.includes('尾部卡片乙')), '超窗尾部的卡片不能再被静默丢弃')
    assert.equal(
      points.filter((point) => point.includes('重复出现的知识点')).length,
      1,
      '跨段重复卡片要合并去重',
    )
  } finally {
    await server.close()
  }
})

test('块级读薄失败回退为句级截断，压缩率剔除回退段并记录 fallbackChunks（审计项四）', async () => {
  const firstSection = '<h2>第一节</h2><p>注意力有限，环境设计比意志力可靠，这是第一节的论证。</p>'
  const secondSentences = Array.from(
    { length: 40 },
    (_, i) => `第二节第${i}句在讨论认知残留如何累积，以及为什么回查原文能纠正误读。`,
  )
  const secondParagraphs = [0, 1, 2, 3]
    .map((n) => `<p>${secondSentences.slice(n * 10, n * 10 + 10).join('')}</p>`)
    .join('')
  const chapterHtml = `${firstSection}<h2>第二节</h2>${secondParagraphs}`
  const chapterText = [
    '注意力有限，环境设计比意志力可靠，这是第一节的论证。',
    secondSentences.join('\n'),
  ].join('\n\n')

  let condenseCalls = 0
  const server = await startDispatchServer((step) => {
    if (step === 'condense') {
      condenseCalls += 1
      // 第一个块成功；其余（第二块整块 + 拆半重试）全部失败。
      if (condenseCalls === 1) return condenseResponse('第一节读薄：注意力有限，环境设计更可靠。')
      return { status: 400, content: '' }
    }
    if (step === 'extract-cards') {
      return {
        status: 200,
        content: JSON.stringify({ cards: [{ point: '环境设计比意志力可靠。', role: '', evidence: '', section: '', concepts: [], importance: 4 }] }),
      }
    }
    return null
  })
  try {
    const result = await run(server.port, { chapterText, chapterHtml })
    const report = result.report as NoteReport & { fallbackChunks?: number }
    assert.equal(report.fallbackChunks, 1, '应记录 1 个句级回退块')
    assert.ok((report.degraded ?? []).some((step) => step.stage === 'condense'))
    const condensed = result.notes.find((note) => note.kind === 'condensed')!
    // 回退段不再是整块原文：保留前部句子 + 省略标记，尾句被截掉。
    assert.ok(condensed.content.includes('第二节第0句'))
    assert.ok(!condensed.content.includes('第二节第39句'), '回退段不能再把全文原样当读薄稿')
    assert.ok(condensed.content.includes('……'))
    // 比率按有效段计算：剔除回退段后 ratio 应明显高于「原文冒充读薄稿」的 ~1。
    assert.ok(report.ratio > 1.5, `回退段不应把比率拉平，实际 ratio=${report.ratio}`)
  } finally {
    await server.close()
  }
})

test('审计补充从读薄稿正文拆到独立返回字段（B1.8 协调点）', async () => {
  const base = '读薄正文要维持连贯论证，回查则负责找回被压缩掉的主张与边界。'
  const chapterText = Array.from({ length: 70 }, (_, i) => `${base}这是第${i}个支撑段落。`).join('\n\n')
  const chapterHtml = `<h2>第一节</h2>${chapterText
    .split('\n\n')
    .map((p) => `<p>${p}</p>`)
    .join('')}`
  const verbatim = '回查则负责找回被压缩掉的主张与边界。'
  const server = await startDispatchServer((step) => {
    if (step === 'condense') return condenseResponse('读薄稿：论证保留完整，压缩了重复铺垫。')
    if (step === 'extract-cards') {
      return {
        status: 200,
        content: JSON.stringify({
          cards: [{ point: '读薄稿要保持可发布。', role: '主旨', evidence: verbatim, section: '第一节', concepts: ['读薄'], importance: 4 }],
          missing: [{ section: '尾部', point: '尾部还有一个未收录的边界条件。' }],
        }),
      }
    }
    return null
  })
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-audit-b18-'))
    try {
      const result = await run(server.port, { chapterText, chapterHtml, cacheDir: dir })
      const condensed = result.notes.find((note) => note.kind === 'condensed')!
      assert.ok(!condensed.content.includes('此外，回查原文'), '审计补遗不能再混进读薄稿正文')
      assert.equal(result.auditSupplement?.points[0]?.point, '尾部还有一个未收录的边界条件。')
      assert.match(result.auditSupplement?.text ?? '', /此外，回查原文时还有几点值得补充/)
      const report = result.report as NoteReport & { auditSupplement?: { text: string; points: Array<{ section: string; point: string }> } }
      assert.equal(report.auditSupplement?.text, result.auditSupplement?.text, 'report 与 GenerateResult 携带同一形状')
      assert.equal(result.report.fidelityMissing, 1)
      // 卡片引用逐字命中原文时仍保持已校验。
      const card = result.notes.find((note) => note.kind === 'point')!
      assert.equal(card.quoteVerified, true)
      assert.equal(card.quote, verbatim)
      // 完整结果写入缓存后，缓存命中路径也要把 auditSupplement 还原出来。
      const again = await run(server.port, { chapterText, chapterHtml, cacheDir: dir })
      assert.equal(again.report.cached, true)
      assert.equal(again.auditSupplement?.text, result.auditSupplement?.text)
      assert.equal(server.countByStep()['extract-cards'], 1, '缓存命中不应再调模型')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  } finally {
    await server.close()
  }
})

test('超长章节尾部的缺失证据按窗补回并标记已验证（审计项三）', async () => {
  const filler = '这一段落填充章节主体内容，讨论注意力残留、任务切换与深度工作之间的关系。'
  const headParagraphs = Array.from({ length: 300 }, (_, i) => `${filler}第${i}段。`)
  const tailSentence = '环境设计把一次决定变成默认设置，而不必每天重新抵抗诱惑。'
  const chapterText = [...headParagraphs, tailSentence].join('\n\n')
  assert.ok(chapterText.length > 12_000)
  const chapterHtml = `<h2>第一节</h2>${chapterText
    .split('\n\n')
    .map((p) => `<p>${p}</p>`)
    .join('')}`

  let recoverCalls = 0
  const server = await startDispatchServer((step) => {
    if (step === 'condense') return condenseResponse('本章论证注意力残留与切换成本，环境设计是主要出路。')
    if (step === 'extract-cards') {
      return {
        status: 200,
        content: JSON.stringify({
          cards: [{ point: '环境设计能把抵抗变成默认设置。', role: '结论', evidence: '', section: '尾部', concepts: ['环境'], importance: 5 }],
          missing: [],
        }),
      }
    }
    if (step === 'recover-evidence') {
      recoverCalls += 1
      return { status: 200, content: JSON.stringify({ matches: [{ index: 0, evidence: tailSentence }] }) }
    }
    return null
  })
  try {
    const result = await run(server.port, { chapterText, chapterHtml })
    assert.ok(recoverCalls >= 1, '应针对尾部窗口发起补证请求')
    const card = result.notes.find((note) => note.kind === 'point')!
    assert.equal(card.quote, tailSentence, '补回的证据要作为引用落卡')
    assert.equal(card.quoteVerified, true, '补回证据复验通过后保持已验证')
    // 补窗只对 pending 卡片发生，不重跑全量提炼。
    const counts = server.countByStep()
    assert.ok((counts['extract-cards'] ?? 0) <= 4, `不应全量重跑提炼：${counts['extract-cards']}`)
  } finally {
    await server.close()
  }
})
