import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import { noteReportSchema } from '../shared/schemas.js'
import { parseNoteReport } from '../electron/db-notes.js'
import { generateChapterNotes } from '../electron/ai/notes.js'
import type { NoteReport } from '../shared/types.js'
import type { NoteReportExtras } from '../electron/ai/notes.js'
import type { ModelConfig } from '../electron/ai/provider.js'

/**
 * Wave B 可验证性回归：
 * - 第 4 项：`noteReportSchema` 声明 auditSupplement/fallbackChunks（DB 往返剥离协调项）；
 * - 第 5 项：claim audit 超窗后按分块并行补审，结果并入审计结构并在 report 打标。
 */

const BASE_REPORT: NoteReport & NoteReportExtras = {
  originalChars: 40_000,
  condensedChars: 14_000,
  ratio: 2.9,
  sections: 7,
  cards: 12,
  divergences: 3,
  fidelityMissing: 5,
  omitted: 2,
  durationMs: 1200,
  model: 'mock-model',
  createdAt: '2026-01-01T00:00:00.000Z',
  auditCoveredChars: 24_000,
  auditTruncated: true,
  cached: true,
  cachedTokens: 8_000,
  fallbackChunks: 2,
  auditSupplement: {
    text: '此外，回查原文时还有几点值得补充：尾部补遗甲。',
    points: [{ section: '尾段', point: '尾部补遗甲' }],
  },
  auditSupplemented: true,
  auditTailWindows: 3,
}

test('noteReportSchema 声明 Wave B 字段并通过校验（不再剥离）', () => {
  const parsed = noteReportSchema.safeParse(BASE_REPORT)
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues ?? []))
  if (parsed.success) {
    const report = parsed.data as NoteReport & NoteReportExtras
    assert.equal(report.fallbackChunks, 2)
    assert.equal(report.auditSupplement?.points[0]?.point, '尾部补遗甲')
    assert.equal(report.auditSupplemented, true)
    assert.equal(report.auditTailWindows, 3)
    assert.equal(report.auditCoveredChars, 24_000)
    assert.equal(report.auditTruncated, true)
  }
})

test('parseNoteReport 保留审计/回退元数据穿过 DB 往返', () => {
  const restored = parseNoteReport(JSON.stringify(BASE_REPORT))
  assert.ok(restored)
  const extras = restored as NoteReport & NoteReportExtras
  assert.equal(extras.auditCoveredChars, 24_000)
  assert.equal(extras.auditTruncated, true)
  assert.equal(extras.cached, true)
  assert.equal(extras.cachedTokens, 8_000)
  assert.equal(extras.fallbackChunks, 2)
  assert.deepEqual(extras.auditSupplement, BASE_REPORT.auditSupplement)
  assert.equal(extras.auditSupplemented, true)
  assert.equal(extras.auditTailWindows, 3)
})

test('parseNoteReport 丢弃形状非法的 auditSupplement（不可信 JSON 收窄）', () => {
  const junk = { ...BASE_REPORT, auditSupplement: { text: 'x', points: [{ point: '   ' }, '非对象', { point: 3 }] } }
  const restored = parseNoteReport(JSON.stringify(junk)) as (NoteReport & NoteReportExtras) | null
  assert.ok(restored)
  assert.equal(restored.auditSupplement, undefined)
  // fallbackChunks 为 0/负数/缺省时不挂字段。
  const zero = parseNoteReport(JSON.stringify({ ...BASE_REPORT, fallbackChunks: 0 }))
  assert.equal((zero as NoteReport & NoteReportExtras).fallbackChunks, undefined)
})

// ─── 管线级：尾部补审 ─────────────────────────────────────────────────────

function completion(content: string): string {
  return JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] })
}

interface MockHandle {
  port: number
  prompts(): string[]
  close(): Promise<void>
}

async function startServer(
  handler: (step: string, body: string) => { status: number; content: string },
): Promise<MockHandle> {
  const captured: string[] = []
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      captured.push(body)
      const markers: Array<[string, string]> = [
        ['condense', '把一本书读薄'],
        ['audit-tail', '尾部片段做断言回查'],
        ['extract-cards', '任务一'],
        ['recover-evidence', '逐字找回'],
        ['refilter-cards', '超过了上限'],
        ['expand-cards', '有限延伸'],
        ['audit-details', '第二轮细节回查'],
      ]
      const step = markers.find(([, marker]) => body.includes(marker))?.[0] ?? 'unknown'
      const handled = step === 'unknown' ? { status: 400, content: 'no handler' } : handler(step, body)
      response.writeHead(handled.status, { 'content-type': 'application/json' })
      response.end(
        handled.status === 200
          ? completion(handled.content)
          : JSON.stringify({ error: { message: `mock ${handled.status}` } }),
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

function modelConfig(port: number): ModelConfig {
  return {
    provider: 'openai',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-model',
    apiKey: 'test-key',
  }
}

test('章节超过回查前缀时按窗并行补审，结果并入审计结构并打标（Wave B 第 5 项）', async () => {
  const unit = '注意力有限段落，讨论认知残留与环境设计的机制边界。'
  // ~40k 字符的长章：standard 模式回查前缀只有 12k，尾部必须走补审窗口。
  const chapterText = Array.from({ length: 1200 }, (_, i) => `${unit}编号${i}。`).join('\n\n')
  assert.ok(chapterText.length > 36_000)
  const chapterHtml = `<h2>大节</h2>${chapterText
    .split('\n\n')
    .map((p) => `<p>${p}</p>`)
    .join('')}`
  // 读薄稿压到 ~30%（<0.72 门槛才会触发回查）且不超过 26k 提炼窗口。
  const compressed = Array.from({ length: 120 }, (_, i) => `读薄段${i}：保留论证链与必要例子。`).join('\n\n')
  const server = await startServer((step) => {
    if (step === 'condense') {
      return { status: 200, content: JSON.stringify({ compressed, omitted: [] }) }
    }
    if (step === 'extract-cards') {
      return {
        status: 200,
        content: JSON.stringify({
          cards: [{ point: '环境设计降低决策消耗。', role: '支撑', evidence: '', section: '', concepts: [], importance: 4 }],
          missing: [{ section: '中段', point: '前缀审计找回的中段主张' }],
        }),
      }
    }
    if (step === 'audit-tail') {
      return {
        status: 200,
        content: JSON.stringify({ missing: [{ section: '尾部', point: '尾部补审找回的边界条件' }] }),
      }
    }
    if (step === 'recover-evidence') return { status: 200, content: JSON.stringify({ matches: [] }) }
    return { status: 400, content: 'unused step' }
  })
  try {
    const result = await generateChapterNotes(
      {
        bookTitle: '补审测试',
        chapterTitle: '长章',
        chapterText,
        chapterHtml,
        config: modelConfig(server.port),
        demo: false,
        mode: 'standard',
      },
      () => undefined,
      new AbortController().signal,
    )
    const tailRequests = server.prompts().filter((prompt) => prompt.includes('尾部片段做断言回查'))
    assert.ok(tailRequests.length >= 2, `36k 以上尾部应分多窗补审，实际 ${tailRequests.length} 窗`)
    // 窗口只覆盖前缀之后的内容：第一窗不得重发前 12k，末窗要摸到章节结尾。
    assert.ok(tailRequests.some((prompt) => prompt.includes('编号1199')))
    assert.ok(!tailRequests[0]!.includes('编号0。'))
    const report = result.report as NoteReport & NoteReportExtras
    assert.equal(report.auditSupplemented, true)
    assert.ok((report.auditTailWindows ?? 0) >= 2)
    assert.ok((report.auditCoveredChars ?? 0) > 12_000, '补审后覆盖必须超过原前缀')
    assert.equal(report.auditTruncated, false, '窗口覆盖全书尾部后不再是盲区')
    // 补审结果并入现有审计结构：auditSupplement.points / fidelityMissing。
    const points = (result.auditSupplement?.points ?? report.auditSupplement?.points ?? []).map((item) => item.point)
    assert.ok(points.includes('前缀审计找回的中段主张'))
    assert.ok(points.includes('尾部补审找回的边界条件'))
    assert.ok((report.fidelityMissing ?? 0) >= 2)
    assert.ok(result.auditSupplement?.text.includes('尾部补审找回的边界条件'))
  } finally {
    await server.close()
  }
})

test('短章（不超回查前缀）不触发尾部补审', async () => {
  const unit = '短章节落，句子足够长以便通过段落长度门槛的校验逻辑。'
  const chapterText = Array.from({ length: 60 }, (_, i) => `${unit}第${i}句。`).join('\n\n')
  const chapterHtml = `<h2>小节</h2>${chapterText.split('\n\n').map((p) => `<p>${p}</p>`).join('')}`
  const compressed = Array.from({ length: 12 }, (_, i) => `读薄段${i}：论证压缩。`).join('\n\n')
  const server = await startServer((step) => {
    if (step === 'condense') return { status: 200, content: JSON.stringify({ compressed, omitted: [] }) }
    if (step === 'extract-cards') {
      return {
        status: 200,
        content: JSON.stringify({
          cards: [{ point: '短章卡片。', role: '支撑', evidence: '', section: '', concepts: [], importance: 3 }],
          missing: [],
        }),
      }
    }
    if (step === 'recover-evidence') return { status: 200, content: JSON.stringify({ matches: [] }) }
    return { status: 400, content: 'unused step' }
  })
  try {
    const result = await generateChapterNotes(
      {
        bookTitle: '补审测试',
        chapterTitle: '短章',
        chapterText,
        chapterHtml,
        config: modelConfig(server.port),
        demo: false,
        mode: 'standard',
      },
      () => undefined,
      new AbortController().signal,
    )
    assert.equal(server.prompts().filter((prompt) => prompt.includes('尾部片段做断言回查')).length, 0)
    const report = result.report as NoteReport & NoteReportExtras
    assert.equal(report.auditSupplemented, undefined)
    assert.equal(report.auditTruncated, undefined, '未触发回查时不产出截断标记（与旧口径一致）')
  } finally {
    await server.close()
  }
})
