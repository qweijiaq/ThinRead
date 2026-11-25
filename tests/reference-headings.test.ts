import assert from 'node:assert/strict'
import test from 'node:test'

import {
  chaptersFromHtml,
  isReferenceHeading,
  splitTextIntoChapters,
} from '../electron/parsers/text-book.js'

const LONG = '这是一段足够长的正文内容，用来验证章节切分是否正常工作。'

test('只有整行就是标题时才算参考文献标题', () => {
  for (const heading of ['参考文献', '参考文献（第 3 版）', '注释与参考文献', 'Notes', '索引（人名）', 'Further Reading']) {
    assert.equal(isReferenceHeading(heading), true, heading)
  }
  // 正文里的行首句不能当成参考文献标题，否则 skipReferences 会静默删掉整段。
  for (const line of [
    'Note: 参见附录 B',
    '注释：本节数据来源于统计局',
    'Index of Subjects and Authors',
    'Notes and References 中的第 3 条',
    'Chapter 3 Foundations',
  ]) {
    assert.equal(isReferenceHeading(line), false, line)
  }
})

test('keeps body lines that merely start with Note/注释 when splitting text', () => {
  const text = [
    '第一章 开始',
    LONG,
    'Note: 参见附录 B',
    '这一行仍然属于第一章正文，不应该被丢掉。',
    '注释：本节数据来源于统计局。',
    '参考文献',
    '[1] 这条参考文献才应该被跳过。',
    '第二章 继续',
    LONG,
  ].join('\n')
  const chapters = splitTextIntoChapters(text, '测试书', { skipReferences: true })
  assert.equal(chapters.length, 2)
  assert.match(chapters[0]!.text, /仍然属于第一章正文/)
  assert.match(chapters[0]!.text, /本节数据来源于统计局/)
  assert.doesNotMatch(chapters[0]!.text, /这条参考文献才应该被跳过/)
  assert.equal(chapters[1]!.title, '第二章 继续')
})

test('keeps html sections titled Note: instead of dropping them as references', () => {
  const chapters = chaptersFromHtml(
    [
      `<h2>第一章 开始</h2><p>${LONG}</p>`,
      `<h2>Note: 参见附录 B</h2><p>${LONG}</p>`,
      '<h2>参考文献</h2><p>[1] 参考文献内容不应该出现。</p>',
      `<h2>第二章 继续</h2><p>${LONG}</p>`,
    ].join(''),
    '测试书',
    { skipReferences: true },
  )
  assert.deepEqual(
    chapters.map((chapter) => chapter.title),
    ['第一章 开始', 'Note: 参见附录 B', '第二章 继续'],
  )
  assert.doesNotMatch(chapters.map((chapter) => chapter.text).join(''), /不应该出现/)
})
