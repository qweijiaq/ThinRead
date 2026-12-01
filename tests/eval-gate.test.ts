import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildLongSampleChapter,
  buildMixedSampleChapter,
  chapterOrderInversionRate,
  defaultEvalMetrics,
  evalBaselinePath,
  inversionRate,
  readEvalMetrics,
  updateBaselineMetricsFile,
} from '../electron/eval-metrics.js'

/**
 * B5 任务五：CI 门槛轻量版。
 *
 * 完整的离线评测（notes/format/translate/compose 四个 *.eval/quality 测试）单轮总耗时
 * 在秒级（replay 全本地），已直接进常规 `pnpm test`；本文件只守「门槛资产本身」：
 * docs/ai-baseline.json 的 metrics 结构、阈值合理性与观测满足阈值——毫秒级、无管线。
 * 真实模型的全量评测仍走 `pnpm eval:real`（手动/发布前）。
 */

test('docs/ai-baseline.json 保留旧字段且 metrics 形状合法（文件 gitignored：缺失时按默认阈值走）', () => {
  const file = evalBaselinePath()
  if (!fs.existsSync(file)) {
    // 本机未跑过 eval:real 时基线文件不存在（.gitignore 忽略），默认阈值即门槛。
    assert.deepEqual(readEvalMetrics(file).thresholds, defaultEvalMetrics().thresholds)
    return
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  for (const key of ['createdAt', 'provider', 'model', 'inputChars', 'durationMs', 'tokens', 'cards']) {
    assert.ok(key in raw, `旧字段 ${key} 被删掉了（metrics 扩容必须向后兼容）`)
  }
  const metrics = raw.metrics as
    | {
        version?: number
        thresholds?: Record<string, Record<string, number | boolean>>
        observed?: Record<string, Record<string, unknown>>
      }
    | undefined
  assert.ok(metrics && typeof metrics === 'object', 'metrics 字段缺失')
  assert.equal(metrics.version, 1)
  const defaults = defaultEvalMetrics().thresholds
  for (const group of ['notes', 'format', 'translate', 'fidelity'] as const) {
    assert.ok(metrics.thresholds?.[group], `metrics.thresholds.${group} 缺失`)
    const defaultGroup = defaults[group] as unknown as Record<string, unknown>
    const fileGroup = metrics.thresholds?.[group] as Record<string, unknown> | undefined
    for (const key of Object.keys(defaultGroup)) {
      assert.equal(typeof fileGroup?.[key], typeof defaultGroup[key], `${group}.${key} 类型漂移`)
    }
  }
})

test('阈值本身合理，且首轮观测全部落在门槛内', () => {
  const baseline = readEvalMetrics()
  const t = baseline.thresholds
  assert.ok(t.notes.quotePassRateMin > 0 && t.notes.quotePassRateMin <= 1)
  assert.ok(t.notes.cardsPer1kMin < t.notes.cardsPer1kMax)
  assert.ok(t.notes.listyRateMax >= 0 && t.notes.listyRateMax <= 1)
  assert.ok(t.notes.fallbackRateMax >= 0 && t.notes.fallbackRateMax <= 1)
  assert.ok(t.format.integrityPassRateMin > 0 && t.format.integrityPassRateMin <= 1)
  assert.ok(t.fidelity.lengthAttainmentMin < t.fidelity.lengthAttainmentMax)
  assert.ok(t.fidelity.orderRetentionMin > 0 && t.fidelity.orderRetentionMin <= 1)

  const observed = baseline.observed ?? {}
  const long = observed['notes-long-argument']
  const fidelity = observed['compose-fidelity']
  if (!long || !fidelity) {
    // 首轮观测由 eval:real / 基线维护写入；没有观测数据时（CI、新机器）只守阈值合理性。
    console.warn('[eval-gate] 基线缺少首轮观测，跳过观测-阈值对照断言')
    return
  }
  assert.ok(Number(long.quotePassRate) >= t.notes.quotePassRateMin, '首轮 long 观测应满足 notes 阈值')
  assert.ok(
    Number(fidelity.quoteVerifiableRate) >= t.fidelity.quoteVerifiableRateMin,
    '首轮 compose 观测应满足 fidelity 阈值',
  )
})

test('旧结构基线文件（无 metrics 字段）读取时回退默认阈值', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-baseline-compat-'))
  try {
    const file = path.join(dir, 'ai-baseline.json')
    fs.writeFileSync(file, JSON.stringify({ createdAt: '2026-11-02T08:49:00.000Z', provider: 'deepseek', cards: 3 }))
    const metrics = readEvalMetrics(file)
    assert.deepEqual(metrics.thresholds, defaultEvalMetrics().thresholds)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('updateBaselineMetricsFile 只增量写 metrics.observed，保留旧字段与阈值', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-baseline-write-'))
  try {
    const file = path.join(dir, 'ai-baseline.json')
    fs.writeFileSync(file, JSON.stringify({ createdAt: 'x', provider: 'deepseek', cards: 3 }, null, 2))
    assert.equal(updateBaselineMetricsFile({ probe: { quotePassRate: 1 } }, file), true)
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    assert.equal(raw.provider, 'deepseek', '旧字段被覆盖')
    const metrics = raw.metrics as { thresholds: unknown; observed: Record<string, unknown> }
    assert.ok(metrics.thresholds, 'thresholds 未补齐')
    assert.deepEqual(metrics.observed.probe, { quotePassRate: 1 })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('章节序保持度：顺序=无逆序，乱序比例正确', () => {
  assert.equal(inversionRate([0, 1, 2, 3]), 0)
  assert.equal(inversionRate([3, 2, 1, 0]), 1)
  assert.equal(inversionRate([0, 2, 1, 3]), 0.1667) // round4
  const markdown = '# 书\n\n## 第一章 预算\n\n甲\n\n## 第二章 残留\n\n乙\n\n## 第三章 默认\n\n丙'
  assert.deepEqual(
    chapterOrderInversionRate(markdown, ['第一章 预算', '第二章 残留', '第三章 默认']),
    { inversionRate: 0, located: 3 },
  )
  assert.deepEqual(
    chapterOrderInversionRate(markdown, ['第三章 默认', '第一章 预算', '第二章 残留']),
    { inversionRate: 0.6667, located: 3 },
  )
})

test('合成样章形状（长章 >40k 字、混排章引文逐字可核对）', () => {
  const long = buildLongSampleChapter()
  assert.ok(long.text.length > 40_000)
  assert.ok(long.markers.every((marker) => long.text.includes(marker)))
  const mixed = buildMixedSampleChapter()
  assert.ok(mixed.text.length > 1_800)
  assert.ok(mixed.markers.every((marker) => mixed.text.includes(marker)))
})
