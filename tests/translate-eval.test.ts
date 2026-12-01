import assert from 'node:assert/strict'
import test from 'node:test'

import { translateChapter } from '../electron/ai/translate.js'
import { readEvalMetrics } from '../electron/eval-metrics.js'
import { makeTempDir, recordThenReplay, removeTempDir, startMockModel } from './eval-mock-model.js'

/**
 * B5 任务二（翻译侧）：中英对照 golden fixture（16 段），离线 mock/replay 跑
 * translateChapter 端到端，断言：
 * - 占位符回填完整（成稿无 `⟦Cn⟧/⟦On⟧/⟦Xn⟧` 残留，img/pre/code 存活）；
 * - 术语表在第二批 prompt 出现（mock 捕获请求体核对）；
 * - failedUnits = 0（没有段悄悄退回原文）。
 */

const SENTENCES = [
  'The harbour fog refused to lift for three days, and the ledger stayed open on the desk like an accusation.',
  'Marlinspike was not a person in those years, but a name the dockmaster used when he wanted no questions asked.',
  'Attention residue accumulates quietly, minute by minute, until the working day belongs to a task already abandoned.',
  'Every translation of this chapter must keep the distinction between evidence and inference intact.',
  'The small boat left before dawn, and the tide tables record nothing that the witnesses agreed to forget.',
  'What the ledger crossed out, the码头记录 kept: a single line, unsigned, dated to the wrong night.',
  'She read the marginal notes twice before admitting that the handwriting matched her own.',
  'A model trained on summaries will praise a summary; the reader still owes the original sentence a second look.',
]

function paragraph(index: number): string {
  const head = `Section ${index + 1} opens with the harbour case, where the fog is a fact and the alibi is a rumour.`
  const body = SENTENCES.map((sentence, offset) =>
    `${sentence} (ch.${index + 1}.${offset + 1})`,
  ).join(' ')
  return `${head} ${body}`
}

const imagePayload = `data:image/png;base64,${'iVBORw0KGgo'.repeat(40)}`
const blocks: string[] = ['<h2>Chapter 3: The Crossed-Out Date</h2>']
for (let index = 0; index < 12; index++) blocks.push(`<p>${paragraph(index)}</p>`)
blocks.push(
  '<p>Witness <em>Marlinspike</em> appears again here, and the phrase attention residue should keep one rendering across the whole chapter.</p>',
)
blocks.push(`<p>The residue curve is drawn in figure two: <img data-img-id="2" src="${imagePayload}" alt="residue curve"></p>`)
blocks.push('<p>The code appendix defines the budget variable:</p>')
blocks.push('<pre><code>const residueMinutes = switches * 12; // 注意力残留预算</code></pre>')
blocks.push('<p>Inline <code>residueMinutes</code> stays verbatim while its sentence is translated.</p>')
const CHAPTER_HTML = blocks.join('\n')
const CHAPTER_TEXT = CHAPTER_HTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

function translateUnit(text: string): string {
  return (
    text
      .replace(/\bMarlinspike\b/g, '马林斯派克')
      .replace(/\battention residue\b/g, '注意力残留')
      .replace(/Attention residue/g, '注意力残留')
      // 只翻首句作为「已翻译」标记，其余保留——评测关心的是结构与占位符，不是译文质量。
      .replace(/^The harbour fog/, '海港的雾迟迟不散，The harbour fog')
  )
}

test('翻译离线评测（replay）：占位符回填、img/pre 存活与批间术语表', async () => {
  const mock = await startMockModel((prompt) => {
    if (prompt.includes('首批原文与译文的对照')) {
      return {
        content: JSON.stringify([
          ['Marlinspike', '马林斯派克'],
          ['attention residue', '注意力残留'],
        ]),
      }
    }
    if (prompt.includes('你在翻译《')) {
      const start = prompt.indexOf('\n[')
      if (start < 0) return null
      try {
        const texts = JSON.parse(prompt.slice(start + 1)) as string[]
        if (!Array.isArray(texts)) return null
        return { content: JSON.stringify(texts.map((text) => translateUnit(text))) }
      } catch {
        return null
      }
    }
    return null
  })
  const recordDir = makeTempDir('translate-eval-replay-')
  const runOnce = () =>
    translateChapter({
      bookTitle: 'The Reserved Room',
      chapterTitle: 'Chapter 3',
      html: CHAPTER_HTML,
      text: CHAPTER_TEXT,
      config: mock.config,
      signal: new AbortController().signal,
    })
  try {
    const { recorded, replayed, replayPrompts } = await recordThenReplay({
      recordDir,
      afterRecord: () => mock.close(),
      runOnce,
    })
    assert.equal(replayed.html, recorded.html, 'replay 与录制轮结果不一致')
    console.log(
      '[eval-translate] observed:',
      JSON.stringify({
        batches: replayPrompts.filter((prompt) => prompt.includes('你在翻译《')).length,
        totalUnits: replayed.totalUnits,
        failedUnits: replayed.failedUnits,
      }),
    )

    const thresholds = readEvalMetrics().thresholds.translate
    assert.equal(replayed.failedUnits, 0, `不应有回退原文的单元：failedUnits=${replayed.failedUnits}`)
    assert.ok(replayed.totalUnits >= 14, `golden 应有 ≥14 个翻译单元，实际 ${replayed.totalUnits}`)

    // 占位符回填完整：html 与 text 里都不能残留内部标记。
    assert.ok(!/⟦\s*[COX]\s*\d+\s*⟧/.test(replayed.html), '成稿 html 残留占位符')
    assert.ok(!/⟦\s*[COX]\s*\d+\s*⟧/.test(replayed.text), '成稿 text 残留占位符')
    assert.ok(
      replayed.text.match(/⟦|⟧/g) === null ||
        (replayed.text.match(/⟦|⟧/g) ?? []).length <= thresholds.placeholderResidueMax,
      '成稿出现占位符残片',
    )

    // img / pre / 行内 code 存活（img 走 ⟦Cn⟧ 占位回填，pre 不参与分块）。
    assert.ok(replayed.html.includes('<img'), '插图应在翻译后存活')
    assert.ok(replayed.html.includes('iVBORw0KGgo'), '插图数据应原样回填')
    assert.ok(replayed.html.includes('<pre'), '代码块应存活')
    assert.ok(replayed.html.includes('residueMinutes'), '行内代码应存活')
    // 「留壳译心」：em 标签保留、术语按术语表译出。
    assert.ok(replayed.html.includes('<em>马林斯派克</em>'), 'em 壳内文字应翻译且标签保留')
    assert.ok(replayed.text.includes('注意力残留'), '术语应统一译出')

    // 术语表进第二批 prompt（mock 捕获回放轮请求体）。
    const translatePrompts = replayPrompts.filter((prompt) => prompt.includes('你在翻译《'))
    assert.ok(translatePrompts.length >= 2, `应切成 ≥2 批（实际 ${translatePrompts.length}）`)
    assert.ok(
      !translatePrompts[0]!.includes('已确定的术语对照'),
      '首批不应带术语表（术语表来自首批译文）',
    )
    for (const later of translatePrompts.slice(1)) {
      assert.ok(
        later.includes('已确定的术语对照（后续批次必须沿用右列译名，不要另译）：Marlinspike→马林斯派克'),
        '第二批及之后的 prompt 应附带术语表',
      )
    }
    assert.equal(
      replayPrompts.filter((prompt) => prompt.includes('首批原文与译文的对照')).length,
      1,
      '术语表应只抽一次',
    )
  } finally {
    await mock.close().catch(() => undefined)
    await removeTempDir(recordDir)
  }
})
