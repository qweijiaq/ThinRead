import assert from 'node:assert/strict'
import test from 'node:test'

import { formatChapter } from '../electron/ai/format.js'
import { readEvalMetrics } from '../electron/eval-metrics.js'
import { DEFAULT_READER_STYLE } from '../shared/types.js'
import { makeTempDir, recordThenReplay, removeTempDir, startMockModel } from './eval-mock-model.js'

/**
 * B5 任务二（排版侧）：replay 固定响应端到端跑 formatChapter，断言
 * integrity 通过率、rejectedSegments 计数、MathML/图片/代码段存活。
 *
 * 两轮「录制 → 回放」（electron/ai/replay.ts）：第二轮 mock 服务已关闭，
 * 全部响应来自录制目录，CI 零真实调用。排版链路的请求体逐段确定
 * （段间无时序耦合），所以可以安全走 replay。
 */

const BASE_SENTENCE =
  '这一段落演示排版评测的正文密度：注意力残留、任务切换成本与深度工作的关系在段内依次展开，为后续论点提供铺垫。'

function buildFormatChapter(): { title: string; text: string; html: string } {
  const paragraphs: string[] = []
  const htmlParts: string[] = ['<h2>排版评测章</h2>']
  // 段 1 头部：MathML 公式、插图占位与代码块——replay 后必须原样存活。
  htmlParts.push(
    '<p>其中 <math xmlns="http://www.w3.org/1998/Math/MathML" display="inline"><mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mn>2</mn></mfrac></math> 为均值，预算公式如下。</p>',
  )
  const fakePng = `data:image/png;base64,${'iVBORw0KGgo'.repeat(160)}`
  htmlParts.push(`<figure><img data-img-id="1" src="${fakePng}" width="640" height="360" alt="残留曲线示意图"><figcaption>图1-4 残留曲线</figcaption></figure>`)
  htmlParts.push('<pre><code>const budget = 42; // 每千字卡片预算</code></pre>')
  for (let index = 0; index < 130; index++) {
    const reject = index === 77 ? 'REJECT-MARK-77：这一句用于触发第二段完整性拒绝。' : ''
    const paragraph = `排版评测段落${index}：${BASE_SENTENCE}${BASE_SENTENCE}${BASE_SENTENCE}${BASE_SENTENCE}${reject}`
    paragraphs.push(paragraph)
    htmlParts.push(`<p>${paragraph}</p>`)
  }
  return { title: '排版评测章', text: paragraphs.join('\n\n'), html: htmlParts.join('') }
}

/** 从排版 prompt 里还原模型看到的段 HTML（'原文 HTML：' 与 '规则：' 之间）。 */
function segmentHtmlFromPrompt(prompt: string): string {
  const start = prompt.indexOf('原文 HTML：')
  const end = prompt.indexOf('\n\n规则：')
  if (start < 0 || end <= start) return ''
  return prompt.slice(start + '原文 HTML：'.length + 1, end)
}

const chapter = buildFormatChapter()

test('排版离线评测（replay）：integrity 通过率、段级拒绝与 MathML 存活', async () => {
  const mock = await startMockModel((prompt) => {
    if (!prompt.includes('正文排版')) return null
    const segment = segmentHtmlFromPrompt(prompt)
    if (!segment) return null // 还原失败按未命中处理（400），让断言在测试侧炸而不是 mock 里。
    if (segment.includes('REJECT-MARK-77')) {
      // 模拟「删得太多又没写移除清单」：保留后 40%，完整性校验应当拒绝该段。
      return {
        content: JSON.stringify({
          html: segment.slice(Math.floor(segment.length * 0.6)),
          removed: [],
          note: '演示：删除过多',
        }),
      }
    }
    // 回声：原文结构原样返回，完整性校验应通过。
    return { content: JSON.stringify({ html: segment, removed: [], note: '已整理这一章。' }) }
  })
  const recordDir = makeTempDir('format-eval-replay-')
  const runArgs = {
    chapterTitle: chapter.title,
    html: chapter.html,
    originalText: chapter.text,
    currentHtml: null,
    currentRemoved: [],
    style: DEFAULT_READER_STYLE,
    config: mock.config,
    noCache: true,
    signal: new AbortController().signal,
  }
  try {
    const { recorded, replayed, replayPrompts } = await recordThenReplay({
      recordDir,
      afterRecord: () => mock.close(),
      runOnce: () => formatChapter(runArgs),
    })

    // 回放与录制必须给出同一结果，且回放轮真的发了段请求（没有真实网络）。
    assert.equal(replayed.html, recorded.html, 'replay 与录制轮结果不一致')
    const segmentPrompts = replayPrompts.filter((prompt) => prompt.includes('正文排版'))
    const segments = segmentPrompts.length
    assert.ok(segments >= 2, `fixture 应至少切成 2 段（实际 ${segments}），单段没有「段级拒绝」可言`)

    const thresholds = readEvalMetrics().thresholds.format
    const rejected = replayed.rejectedSegments?.length ?? 0
    const failed = replayed.failedSegments ?? 0
    const integrityPassRate = (segments - rejected - failed) / segments
    console.log(
      '[eval-format] observed:',
      JSON.stringify({ segments, rejected, failed, integrityPassRate: Number(integrityPassRate.toFixed(4)) }),
    )
    assert.equal(rejected, 1, `恰好一段应被完整性校验拒绝，实际 ${rejected}`)
    assert.equal(failed, 0, '不应有调用失败回退的段')
    assert.ok(
      integrityPassRate >= thresholds.integrityPassRateMin,
      `integrity 通过率 ${integrityPassRate.toFixed(2)} 低于门槛 ${thresholds.integrityPassRateMin}`,
    )
    assert.ok(
      rejected <= thresholds.rejectedSegmentsMax,
      `rejectedSegments=${rejected} 超过上限 ${thresholds.rejectedSegmentsMax}`,
    )

    // 被拒段回退原文：触发拒绝的句子仍在成稿里。
    assert.ok(replayed.html.includes('REJECT-MARK-77'), '被拒段应原样保留原文')
    // MathML / 图片占位 / 代码块存活。
    assert.ok(replayed.html.includes('<math'), 'MathML 公式段应存活')
    // 图片走「占位 → 还原」链路：成稿里应看到还原后的 data: 图源与图注。
    assert.ok(replayed.html.includes('iVBORw0KGgo'), '图片数据应随占位还原')
    assert.ok(replayed.html.includes('图1-4 残留曲线'), '图注应存活')
    assert.ok(replayed.html.includes('<pre'), '代码块应存活')
    // 通过率与拒绝数写入本轮观测口径（断言形状即可，落盘由 eval-gate 统一检查）。
    assert.ok(Number.isFinite(integrityPassRate))
  } finally {
    await mock.close().catch(() => undefined)
    await removeTempDir(recordDir)
  }
})
