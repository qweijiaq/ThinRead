import assert from 'node:assert/strict'
import test from 'node:test'

import type { HighlightEntry } from '../electron/parsers/highlights.js'
import { mapReaderDocuments } from '../electron/readwise.js'

test('keeps reader highlights whose text matches the entry title', () => {
  const entries: HighlightEntry[] = []
  mapReaderDocuments(
    [
      // parent 没命中：title 由 document.title 回退而来，于是 title === highlight。
      // Reader 的 highlight 文档通常没有 html_content/summary，旧逻辑会把这条划线整条丢掉。
      { id: 'hl-1', category: 'highlight', title: '这条划线没有 parent。' },
      // 划线文本恰好等于书名时同理。
      { id: 'doc-2', category: 'epub', title: '被划线的那句话' },
      { id: 'hl-2', category: 'highlight', parent_id: 'doc-2', title: '被划线的那句话' },
      // 有正文的文档仍然优先用正文。
      {
        id: 'hl-3',
        category: 'highlight',
        title: '划线文本',
        html_content: '<p>文档正文内容。</p>',
      },
    ],
    entries,
  )
  assert.equal(entries.length, 3)
  assert.equal(entries[0]!.text, '这条划线没有 parent。')
  assert.equal(entries[1]!.text, '被划线的那句话')
  assert.equal(entries[2]!.text, '文档正文内容。')
})
