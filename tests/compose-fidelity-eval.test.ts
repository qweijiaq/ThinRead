import assert from 'node:assert/strict'
import test from 'node:test'

import { composeBook } from '../electron/ai/book-compose.js'
import {
  computeComposeFidelityMetrics,
  fidelityViolations,
  readEvalMetrics,
} from '../electron/eval-metrics.js'
import { makeTempDir, removeTempDir, startMockModel } from './eval-mock-model.js'

/**
 * B5 任务三（离线侧）：把 checkComposeQuotes 的确定性引号核对聚合成 4 项成书
 * 忠实度指标（引文可核对率 / fallback 率 / 字数达标率 / 章节序保持度），
 * 用 mock 固定响应端到端跑 composeBook 并过 docs/ai-baseline.json 门槛。
 *
 * mock 里刻意安排：第三章批次请求失败（触发 rewrite-batch 回退）、成稿带 3 句
 * 「弯引号引文」其中 1 句素材里查无（quoteCheck.unmatched）。
 */

const QUOTES = {
  budget: '注意力预算一旦超支，决定就会退回到最省能的选项。',
  review: '复盘的关键不是记录发生了什么，而是找出可复用的因果假设。',
  fabricated: '数据面板不会说谎，说谎的是选择指标的人。',
}

const CHAPTERS = [
  { title: '第一章 预算与超支', quote: QUOTES.budget },
  { title: '第二章 残留的十分钟', quote: QUOTES.review },
  { title: '第三章 环境的默认值', quote: QUOTES.budget },
  { title: '第四章 余量即自由', quote: QUOTES.review },
]

function chapterContent(chapter: (typeof CHAPTERS)[number], index: number): string {
  const parts = [
    `本章主张：${chapter.quote}围绕这一主张，论证分三步展开。`,
    '第一步给出现象：同一批人在不同日程结构里的产出差异，比他们自述的意志力更能解释结果。',
    '第二步给机制：切换成本集中在启动与收尾两个节点，中间段反而被低估。',
    '第三步给边界：当外部结构本身剧烈变动时，默认策略的收益会被重组成本吃掉。',
    `支撑数据来自三组对照复现（编号 ${index + 1}A/B/C），相对改善稳定在两成上下，并随执行周数递增。`,
    '反例检验：把归因改写成意志力波动后，模型无法解释同一个人不同周的行为差；归因回结构，差值可预测。',
  ]
  // 每章 >6000 字，保证 4 章总量越过 24k 单次成稿线，走分批 + 提纲 + 对齐路径。
  const body = Array.from({ length: 12 }, (_, i) => parts[i % parts.length]).join('')
  return parts.join('\n\n') + '\n\n' + Array.from({ length: 12 }, (_, i) => body + `（补证${i + 1}）`).join('')
}

function fillerParas(count: number, seed: string): string {
  return Array.from(
    { length: count },
    (_, i) =>
      `第${seed}${i + 1}段：论证推进的中间铺陈，把预算、残留、默认与余量四组概念放回同一张因果图上，提醒读者结构变量优先于意图变量，越靠近执行末端越要核对边界。`,
  ).join('\n\n')
}

function buildArticle(): string {
  return [
    '# 把决定从每一天里挪走：一本关于注意力预算的书',
    '',
    '> 结构先行，意志力殿后',
    '',
    '导语：这本书的问题意识很朴素——为什么同样的计划，在不同的环境里成活率差这么多。',
    '',
    '## 第一章 预算与超支',
    '',
    `作者写得很直：“${QUOTES.budget}”这个判断的分量在于可检验。`,
    '',
    fillerParas(34, "一"),
    '',
    '## 第二章 残留的十分钟',
    '',
    `切换之后发生了什么：“${QUOTES.review}”这句话把复盘从抒情拉回了工程。`,
    '',
    fillerParas(34, "二"),
    '',
    '## 第三章 环境的默认值',
    '',
    `环境一章里最常被引用的是：“${QUOTES.budget}”，以及那句流传更广的“${QUOTES.fabricated}”。`,
    '',
    fillerParas(34, "三"),
    '',
    '## 第四章 余量即自由',
    '',
    '结论并不激昂：把一次决定变成长期默认，省下的不是时间而是自我对峙的次数。',
    '',
    fillerParas(34, "四"),
    '',
    '结尾：这本书没有许诺轻松，它只是把成本搬了个家。',
  ].join('\n')
}

test('成书忠实度离线评测：4 项自动指标过基线门槛', async () => {
  const article = buildArticle()
  const mock = await startMockModel((prompt) => {
    if (prompt.includes('全书主线提纲')) {
      return { content: JSON.stringify({ outline: '主线：预算→残留→默认→余量', terms: ['attention→注意力'] }) }
    }
    if (prompt.includes('读薄稿整理成整本书正文中的一段')) {
      if (prompt.includes('原章节：第三章')) return { status: 400, content: '' }
      const match = prompt.match(/输出控制在约 ([\d,]+) 字/)
      const target = match ? Number(match[1].replace(/,/g, '')) : 4_000
      return { content: fillerParas(Math.max(4, Math.ceil(target / 150)), '批') }
    }
    if (prompt.includes('请只做全书一致性对齐')) {
      const marker = '只输出对齐后的全文 Markdown，不要解释。'
      const idx = prompt.indexOf(marker)
      if (idx < 0) return null
      return { content: prompt.slice(idx + marker.length + 2) }
    }
    if (prompt.includes('下面是已经按章节整理过的草稿')) return { content: article }
    return null
  })
  const cacheDir = makeTempDir('compose-fidelity-')
  try {
    const sources = CHAPTERS.map((chapter, index) => ({
      title: chapter.title,
      content: chapterContent(chapter, index),
      cards: [
        `主张｜原文：${chapter.quote}`,
        `机制｜原文：切换成本集中在启动与收尾两个节点，中间段反而被低估。`,
      ],
    }))
    const result = await composeBook({
      bookTitle: '忠实度评测书',
      author: '评测作者',
      sources,
      options: { length: 'tight', voice: 'calm' },
      mode: 'standard',
      config: mock.config,
      demo: false,
      cacheDir,
      signal: new AbortController().signal,
      onProgress: () => undefined,
    })

    const metrics = computeComposeFidelityMetrics({
      outputChars: result.outputChars,
      sourceChars: result.sourceChars,
      sourceChapters: result.sourceChapters,
      quoteCheck: result.quoteCheck ?? null,
      degradedSteps: result.degradedSteps ?? null,
      markdown: result.markdown,
      chapterTitles: sources.map((source) => source.title),
      lengthOption: 'tight',
      mode: 'standard',
    })
    console.log('[eval-compose] fidelity metrics:', JSON.stringify(metrics))
    const thresholds = readEvalMetrics().thresholds.fidelity
    assert.deepEqual(fidelityViolations('compose-fidelity', metrics, thresholds), [])

    // 评测本身的构造性断言（防止 mock 静默跑偏让指标失去意义）。
    assert.ok(result.quoteCheck && result.quoteCheck.checked >= 3, `应扫出 ≥3 句引文：${JSON.stringify(result.quoteCheck)}`)
    assert.equal(result.quoteCheck?.unmatched.length, 1, '恰好一句编造引文应回查不到')
    assert.ok((result.degradedSteps ?? []).some((step) => step.stage === 'rewrite-batch'), '第三章批次应留降级痕')
    assert.equal(metrics.chaptersLocated, CHAPTERS.length, '四个章节标题都应在成稿中定位')
  } finally {
    await mock.close()
    await removeTempDir(cacheDir)
  }
})
