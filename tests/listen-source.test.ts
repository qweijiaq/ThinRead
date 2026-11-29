import assert from 'node:assert/strict'
import test from 'node:test'

import { listenSourceText, ListenPanel } from '../src/components/ListenPanel.js'

/**
 * 听读/整章音频的正文上限（src/components/ListenPanel.tsx 的 `MAX_LISTEN_CHARS`）。
 *
 * 这里锁的是「截断必须可被调用方看见」这件事：上限之前是 `text.slice(0, 50_000)` 的裸魔数，
 * 超长章节的后半截被静默丢掉，面板上没有任何提示，用户会把漏听当成服务端的问题。
 * 直接 import 组件模块是安全的：`ListenPanel` 只在函数体里读 DOM/localStorage，
 * 模块顶层没有副作用（同 `Markdown.tsx` 的 `headingSlug` 一样，辅助函数与组件同文件导出）。
 */
test('listen source keeps short text untouched and reports no truncation', () => {
  const text = '第一章\n这是很短的一章。'
  assert.deepEqual(listenSourceText(text), { text, truncated: false })
})

test('listen source truncates over-long chapters and says so', () => {
  const text = '字'.repeat(50_001)
  const result = listenSourceText(text)
  assert.equal(result.truncated, true)
  assert.equal(result.text.length, 50_000)
  assert.equal(result.text, text.slice(0, 50_000))
})

test('listen source treats exactly the limit as not truncated', () => {
  const text = '字'.repeat(50_000)
  const result = listenSourceText(text)
  assert.equal(result.truncated, false)
  assert.equal(result.text.length, 50_000)
})

test('ListenPanel still renders as a component (helper extraction did not break the module)', () => {
  assert.equal(typeof ListenPanel, 'function')
})
