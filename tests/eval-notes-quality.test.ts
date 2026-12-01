import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

import { generateChapterNotes } from '../electron/ai/notes.js'
import { detectSourceLanguage } from '../electron/ai/notes-prompts.js'
import {
  buildLongSampleChapter,
  buildMixedSampleChapter,
  computeNotesQualityMetrics,
  evalBaselinePath,
  notesViolations,
  readEvalMetrics,
} from '../electron/eval-metrics.js'
import { removeTempDir, makeTempDir, startMockModel } from './eval-mock-model.js'

/**
 * B5 任务一（离线侧）：eval-real 扩容的两个合成样章（长篇 >40k 字嵌套论证、中英混排）
 * 在 CI 里用「mock 固定响应」离线跑通读薄链路，断言从「非空」升级为四项质量指标：
 * 引文通过率、每千字卡片密度、清单化率、fallback 率；阈值读 docs/ai-baseline.json。
 *
 * 说明：读薄链路 condense prompt 带「段间衔接」的上一块尾部（并行 worker 下有时序
 * 耦合），请求体哈希不稳定，所以这里用 mock 服务单轮跑（与 `pnpm eval:real` 同一
 * 指标函数），replay 机制覆盖见 format-eval / translate-eval 两个测试。
 */

const MARKER_PATTERN = /可核对引文\d+：[^。]*。/g

function longMarkersFromPrompt(prompt: string): string[] {
  const found = prompt.match(MARKER_PATTERN) ?? []
  return [...new Set(found)]
}

/** 按样章的「可核对引文」构造固定响应分派：condense / extract-cards / refilter-cards。 */
function notesHandler(fixture: { markers: string[] }): (prompt: string) => { status?: number; content: string } | null {
  const findIn = (prompt: string): string[] => {
    const patternHits = prompt.includes('可核对引文')
      ? longMarkersFromPrompt(prompt).filter((marker) => fixture.markers.includes(marker))
      : []
    const direct = fixture.markers.filter((marker) => prompt.includes(marker))
    return [...new Set([...direct, ...patternHits])]
  }
  return (prompt) => {
    if (prompt.includes('把一本书读薄')) {
      const markers = findIn(prompt)
      const compressed = markers.length
        ? `${markers.join(' ')} 沿着机制、反例与边界三步推进，本节不做跨节重复。`
        : '本节承接上一节的论证，没有引入新的独立知识点。'
      return { content: JSON.stringify({ compressed, omitted: [] }) }
    }
    if (prompt.includes('任务一')) {
      const markers = findIn(prompt).slice(0, 12)
      const cards = markers.map((marker, index) => {
        const core = marker.replace(/^可核对引文\d+：/, '').replace(/[.;;。]$/, '')
        const fabricated = index % 5 === 3
        return {
          point: `知识点${index + 1}：${core.slice(0, 28)}`,
          role: '支撑本章主张的次级论证',
          evidence: fabricated ? `${marker}，这一点已被反复验证。` : marker,
          section: `第${index + 1}节`,
          concepts: ['注意力', '预算'],
          importance: 4,
        }
      })
      return { content: JSON.stringify({ cards }) }
    }
    if (prompt.includes('超过了上限')) {
      const match = prompt.match(/超过了上限 (\d+) 张/)
      const max = match ? Number(match[1]) : 12
      const start = prompt.indexOf('[{')
      const end = prompt.lastIndexOf('}]')
      if (start < 0 || end <= start) return { content: JSON.stringify({ cards: [] }) }
      const listed = JSON.parse(prompt.slice(start, end + 2)) as unknown[]
      return { content: JSON.stringify({ cards: listed.slice(0, Math.max(1, max)) }) }
    }
    return null
  }
}

async function runFixture(fixture: { title: string; text: string; html: string; markers: string[] }) {
  const mock = await startMockModel(notesHandler(fixture))
  const cacheDir = makeTempDir('eval-notes-quality-')
  try {
    const result = await generateChapterNotes(
      {
        bookTitle: '固定评测',
        chapterTitle: fixture.title,
        chapterText: fixture.text,
        chapterHtml: fixture.html,
        genre: 'nonfiction',
        config: mock.config,
        demo: false,
        mode: 'fast',
        cacheDir,
      },
      () => undefined,
      new AbortController().signal,
    )
    const metrics = computeNotesQualityMetrics({
      notes: result.notes,
      report: result.report,
      inputChars: fixture.text.length,
    })
    return { result, metrics, unhandled: mock.unhandled, requests: mock.prompts.length }
  } finally {
    await mock.close()
    await removeTempDir(cacheDir)
  }
}

const long = buildLongSampleChapter()
const mixed = buildMixedSampleChapter()

test('长篇样章超过 40k 字且嵌套多论点（eval-real fixture 扩容前提）', () => {
  assert.ok(long.text.length > 40_000, `长篇样章应超过 40k 字，实际 ${long.text.length}`)
  assert.ok(long.markers.length >= 24, `应有足够多的可核对引文，实际 ${long.markers.length}`)
  for (const marker of long.markers) assert.ok(long.text.includes(marker), `引文必须逐字在正文里：${marker}`)
  assert.ok((long.html.match(/<h3>/g) ?? []).length >= long.markers.length)
})

test('中英混排样章可被语言检测判为含外文且引文逐字在文', () => {
  assert.ok(mixed.text.length >= 1_800, `混排样章应超过 1.8k 字，实际 ${mixed.text.length}`)
  assert.equal(detectSourceLanguage(mixed.text).foreign, true, '中英混排应被判定为含外文')
  for (const marker of mixed.markers) assert.ok(mixed.text.includes(marker), `引文必须逐字在正文里：${marker}`)
})

test('长篇样章离线评测：四项质量指标过基线门槛', async () => {
  const { metrics, unhandled, requests } = await runFixture(long)
  console.log('[eval-notes] long-argument metrics:', JSON.stringify(metrics))
  const thresholds = readEvalMetrics().thresholds.notes
  assert.equal(unhandled, 0, 'mock 必须识别全部读薄步骤，否则指标失去意义')
  assert.ok(requests >= 2, `应发生多次模型请求，实际 ${requests}`)
  assert.ok(metrics.cards > 0 && metrics.quoted > 0, `应产出带引文卡片：${JSON.stringify(metrics)}`)
  assert.deepEqual(notesViolations('long-argument', metrics, thresholds), [], `指标越界：${JSON.stringify(metrics)}`)
})

test('中英混排样章离线评测：四项质量指标过基线门槛', async () => {
  const { metrics, unhandled } = await runFixture(mixed)
  console.log('[eval-notes] mixed-zh-en metrics:', JSON.stringify(metrics))
  const thresholds = readEvalMetrics().thresholds.notes
  assert.equal(unhandled, 0, 'mock 必须识别全部读薄步骤')
  assert.ok(metrics.cards > 0 && metrics.quoted > 0, `应产出带引文卡片：${JSON.stringify(metrics)}`)
  assert.deepEqual(notesViolations('mixed-zh-en', metrics, thresholds), [], `指标越界：${JSON.stringify(metrics)}`)
})

test('基线文件存在时其阈值结构可读且旧字段兼容', () => {
  const baseline = readEvalMetrics(evalBaselinePath())
  assert.ok(baseline.thresholds.notes.quotePassRateMin > 0)
  assert.ok(baseline.thresholds.notes.cardsPer1kMax > baseline.thresholds.notes.cardsPer1kMin)
  const file = evalBaselinePath()
  if (fs.existsSync(file)) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    // 旧字段必须原样保留（兼容旧基线文件）。
    for (const key of ['createdAt', 'provider', 'model', 'inputChars', 'cards']) {
      assert.ok(key in raw, `docs/ai-baseline.json 丢失旧字段 ${key}`)
    }
  }
})
