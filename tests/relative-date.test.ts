import assert from 'node:assert/strict'
import test from 'node:test'

import { loadEnglish, setLocale } from '../src/lib/i18n.js'
import { relativeDateTime } from '../src/components/locale-date.js'

const NOW = new Date('2026-12-12T12:00:00')
const at = (offsetMs: number): string => new Date(NOW.getTime() - offsetMs).toISOString()
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

test('中文：刚刚 / 分钟 / 小时 / 昨天 / 天前', () => {
  setLocale('zh')
  assert.equal(relativeDateTime(at(30_000), NOW).label, '刚刚')
  assert.equal(relativeDateTime(at(5 * MINUTE), NOW).label, '5 分钟前')
  assert.equal(relativeDateTime(at(2 * HOUR), NOW).label, '2 小时前')
  assert.equal(relativeDateTime(at(26 * HOUR), NOW).label, '昨天')
  assert.equal(relativeDateTime(at(3 * DAY), NOW).label, '3 天前')
})

test('英文：just now / min / h / yesterday / days', async () => {
  setLocale('en')
  await loadEnglish()
  assert.equal(relativeDateTime(at(30_000), NOW).label, 'just now')
  assert.equal(relativeDateTime(at(5 * MINUTE), NOW).label, '5 min ago')
  assert.equal(relativeDateTime(at(2 * HOUR), NOW).label, '2 h ago')
  assert.equal(relativeDateTime(at(26 * HOUR), NOW).label, 'yesterday')
  assert.equal(relativeDateTime(at(3 * DAY), NOW).label, '3 days ago')
  setLocale('zh')
})

test('超过一周回到绝对日期，不再报「N 天前」', () => {
  setLocale('zh')
  const old = relativeDateTime(at(30 * DAY), NOW)
  assert.match(old.label, /\d/, '超过一周应回退到短日期')
  assert.ok(!old.label.includes('天前'))
})

test('full 始终是完整时间，非法日期不编造相对值', () => {
  setLocale('zh')
  const ok = relativeDateTime(at(5 * MINUTE), NOW)
  assert.match(ok.full, /2026/)
  assert.match(ok.full, /12/)
  const bad = relativeDateTime('not-a-date', NOW)
  assert.equal(bad.label, '', '不可解析时 label 为空，调用方回退原值')
  assert.equal(bad.full, 'not-a-date')
  assert.equal(relativeDateTime('', NOW).label, '')
})

test('未来时间不出现负数相对值', () => {
  setLocale('zh')
  const future = relativeDateTime(new Date(NOW.getTime() + 2 * HOUR).toISOString(), NOW)
  assert.ok(!future.label.includes('-'), `未来时间不应出现负号：${future.label}`)
  assert.match(future.full, /2026/)
})
