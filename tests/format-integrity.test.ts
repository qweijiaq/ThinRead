import assert from 'node:assert/strict'
import test from 'node:test'

import { FORMAT_PROMPT_VERSION, integrityIssues } from '../electron/ai/format.js'
import type { RemovedPart } from '../shared/types.js'

/** 归一化后长度恰为 `len` 的唯一段落：前缀 `xN` 保证互不重叠，删除后可被缺失检查认出。 */
function para(id: number, len: number): string {
  const head = `x${id}`
  return head + '字'.repeat(Math.max(0, len - head.length))
}

function html(paragraphs: string[]): string {
  return paragraphs.map((item) => `<p>${item}</p>`).join('')
}

function verified(paragraphs: string[]): RemovedPart[] {
  return paragraphs.map((text) => ({ reason: '无关内容', text, verified: true }))
}

const SHRINK_MSG = '删除或改写了过多正文'
const GROWTH_MSG = '增加了原文之外'
const MISSING_MSG = '漏掉了部分正文'
const SHORT_MSG = '短段落'

test('identical text passes every rule', () => {
  const original = [para(1, 40), para(2, 60)].join('\n')
  assert.deepEqual(integrityIssues(original, html([para(1, 40), para(2, 60)]), []), [])
})

test('shrink golden: 18% tolerance boundary unchanged', () => {
  const original = '字'.repeat(1000)
  // 保留 83%：仍在 0.82 容忍线以内（判定方向与旧实现一致）。
  assert.deepEqual(integrityIssues(original, html(['字'.repeat(830)]), []), [])
  // 保留 81%：越过容忍线，报「删除过多」。
  const issues = integrityIssues(original, html(['字'.repeat(810)]), [])
  assert.ok(issues.some((item) => item.includes(SHRINK_MSG)), issues.join(';'))
})

test('growth golden: 115% + 40 chars boundary unchanged', () => {
  const original = '字'.repeat(1000)
  // 1180 < 1000×1.15+40=1190：允许。
  assert.deepEqual(integrityIssues(original, html(['字'.repeat(1180)]), [])
    .filter((item) => item.includes(GROWTH_MSG)), [])
  // 1200 > 1190：报「增加了内容」。
  const issues = integrityIssues(original, html(['字'.repeat(1200)]), [])
  assert.ok(issues.some((item) => item.includes(GROWTH_MSG)), issues.join(';'))
})

test('missing long paragraphs: exactly 3 is tolerated, 4 rejects', () => {
  const all = Array.from({ length: 10 }, (_, i) => para(i, 30))
  const original = all.join('\n')
  // 掉 3 段但清单如实声明：长度校验与缺失校验都放行。
  const dropped3 = all.slice(7)
  assert.deepEqual(integrityIssues(original, html(all.slice(0, 7)), verified(dropped3)), [])
  const missingCount = integrityIssues(original, html(all.slice(0, 7)), [])
    .filter((item) => item.includes(MISSING_MSG))
  // 未声明时长度与缺失双双越线（阈值仍是 >3 且 >10%，3 段不触发缺失规则）。
  assert.deepEqual(missingCount, [])
})

test('missing long paragraphs: 4 undeclared rejects with the missing rule', () => {
  const all = Array.from({ length: 10 }, (_, i) => para(i, 60))
  const original = all.join('\n')
  const dropped = all.slice(6)
  const issues = integrityIssues(original, html(all.slice(0, 6)), verified(dropped))
  assert.deepEqual(issues, [])
  const undeclared = integrityIssues(original, html(all.slice(0, 6)), [])
  assert.ok(undeclared.some((item) => item.includes(MISSING_MSG)), undeclared.join(';'))
})

test('unverified removal entries do not cover missing paragraphs', () => {
  const all = Array.from({ length: 10 }, (_, i) => para(i, 60))
  const original = all.join('\n')
  const dropped = all.slice(6)
  // verified:false（模型编造的清单）既不抵长度也不覆盖缺失。
  const sneaky: RemovedPart[] = dropped.map((text) => ({ reason: '广告', text, verified: false }))
  const issues = integrityIssues(original, html(all.slice(0, 6)), sneaky)
  assert.ok(issues.some((item) => item.includes(MISSING_MSG)), issues.join(';'))
  assert.ok(issues.some((item) => item.includes(SHRINK_MSG)), issues.join(';'))
})

test('short paragraph blind spot: undeclared deletions now reject the segment', () => {
  const shorts = Array.from({ length: 12 }, (_, i) => para(i, 8))
  const original = shorts.join('\n')
  const issues = integrityIssues(original, html([]), [])
  const shortIssue = issues.find((item) => item.includes(SHORT_MSG))
  assert.ok(shortIssue, issues.join(';'))
  // 拒绝原因列出被删短段的段内序号，供元数据/日志定位。
  assert.match(shortIssue!, /序号：1, 2, 3, 4/)
})

test('short paragraph checklist: declared snippets (even under the 12-char filter) cover deletions', () => {
  const shorts = Array.from({ length: 12 }, (_, i) => para(i, 8))
  const original = shorts.join('\n')
  const dropped = shorts.slice(4)
  // declaredSnippets 走「原始清单」：verifyRemovals 会丢掉 <12 字的短片段，
  // 但完整性校验仍要认它们，避免误杀合法删除。
  const issues = integrityIssues(original, html(shorts.slice(0, 4)), [], dropped)
  assert.deepEqual(issues.filter((item) => item.includes(SHORT_MSG)), [])
})

test('short paragraph golden: thresholds mirror the long rule direction', () => {
  const shorts = Array.from({ length: 16 }, (_, i) => para(i, 8))
  const original = shorts.join('\n')
  // 掉 3 段（≤3 不触发）。
  assert.deepEqual(
    integrityIssues(original, html(shorts.slice(3)), []).filter((item) => item.includes(SHORT_MSG)),
    [],
  )
  // 掉 4/16 = 25%，不超过 25% 阈值（比长段宽松一档，防误杀）。
  assert.deepEqual(
    integrityIssues(original, html(shorts.slice(4)), []).filter((item) => item.includes(SHORT_MSG)),
    [],
  )
  // 掉 5/16 = 31% > 25%：拒绝。
  const issues = integrityIssues(original, html(shorts.slice(5)), [])
  assert.ok(issues.some((item) => item.includes(SHORT_MSG)), issues.join(';'))
})

test('trivially short lines (punctuation/page numbers) are exempt from the short checklist', () => {
  // 归一化后 <3 字的行（页码「7」、破折号「——」等）不参与清单，避免噪声触发拒绝。
  const original = ['7', '——', '·', para(1, 10), para(2, 10)].join('\n')
  const issues = integrityIssues(original, html([para(1, 10), para(2, 10)]), [])
  assert.deepEqual(issues.filter((item) => item.includes(SHORT_MSG)), [])
})

test('prompt version bumped for the table/formula/footnote rules', () => {
  // 段缓存 key 含 promptVersion：递增即让旧段缓存自然失效。
  assert.equal(FORMAT_PROMPT_VERSION, 'format-v4')
})
