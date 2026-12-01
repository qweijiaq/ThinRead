import assert from 'node:assert/strict'
import test from 'node:test'

import { labChatScope, labReportScope } from '../src/lib/lab-scope.js'

test('chapter scope uses the real chapter id', () => {
  assert.equal(labReportScope('margin-note', ['b1'], 'b1', 'c1', ''), 'chapter:c1')
  assert.equal(labChatScope('margin-note', ['b1'], 'c1'), 'chapter:c1')
})

test('chapter scope falls back to an explicit `none` sentinel, never a bare prefix', () => {
  // 旧行为：空章节落 `chapter:`，所有「未选章」产物互相串键（#101）。
  assert.equal(labReportScope('podcast', ['b1'], 'b1', '', ''), 'chapter:none')
  assert.equal(labChatScope('podcast', ['b1'], ''), 'chapter:none')
  assert.notEqual(labReportScope('podcast', ['b1'], 'b1', '', ''), 'chapter:')
})

test('books scope dedupes, trims and sorts ids so selection order is irrelevant', () => {
  assert.equal(labReportScope('cross-book-synthesis', ['b2', 'b1', ' b2 ', ''], 'b1', '', ''), 'books:b1,b2')
  assert.equal(labChatScope('cross-book-synthesis', ['b1', 'b2'], ''), 'books:b1,b2')
})

test('empty book list keeps the dedicated empty key', () => {
  assert.equal(labReportScope('author-roundtable', [], '', '', ''), 'books:')
})

test('library scope ignores selection entirely', () => {
  assert.equal(labReportScope('weekly-review', ['b1'], 'b1', 'c1', 'q'), 'library')
  assert.equal(labChatScope('knowledge-gaps', [], ''), 'library')
})

test('report and chat scopes stay identical per tool', () => {
  for (const tool of ['margin-note', 'adaptive-quiz', 'fact-check', 'reading-path', 'pdf-page'] as const) {
    assert.equal(labReportScope(tool, ['b1'], 'b1', 'c1', ''), labChatScope(tool, ['b1'], 'c1'))
  }
})
