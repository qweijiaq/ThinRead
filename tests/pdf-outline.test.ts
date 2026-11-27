import assert from 'node:assert/strict'
import test from 'node:test'

import { buildOutlineChapters } from '../electron/parsers/pdf-ocr.js'

const LONG = '这是一段足够长的正文，用来通过最小章节字数阈值，确保章节不会被丢掉。'.repeat(3)

function pages(count: number): Array<{ page: number; text: string }> {
  return Array.from({ length: count }, (_, index) => ({ page: index + 1, text: LONG }))
}

test('书签有「部」这一级时恢复分篇结构', () => {
  const chapters = buildOutlineChapters(pages(40), [
    { title: '第一部 认知', page: 1, depth: 1 },
    { title: '第一章 注意力', page: 3, depth: 2 },
    { title: '1.1 稀缺性', page: 5, depth: 3 },
    { title: '第二章 环境', page: 10, depth: 2 },
    { title: '第二部 方法', page: 20, depth: 1 },
    { title: '第三章 笔记', page: 22, depth: 2 },
  ], 40)

  const byTitle = new Map(chapters.map((chapter) => [chapter.title, chapter]))
  // 篇首页自己被标记成 isPart，并归属自己这一篇
  assert.equal(byTitle.get('第一部 认知')?.isPart, true)
  assert.equal(byTitle.get('第一部 认知')?.partIndex, 1)
  assert.equal(byTitle.get('第一部 认知')?.partTitle, '第一部 认知')
  // 下属章/节继承篇标题与序号
  assert.equal(byTitle.get('第一章 注意力')?.partTitle, '第一部 认知')
  assert.equal(byTitle.get('1.1 稀缺性')?.partIndex, 1)
  assert.equal(byTitle.get('第二章 环境')?.isPart, false)
  // 第二篇独立编号
  assert.equal(byTitle.get('第二部 方法')?.partIndex, 2)
  assert.equal(byTitle.get('第三章 笔记')?.partTitle, '第二部 方法')
})

test('顶层书签就是章时不会被强行分篇', () => {
  const chapters = buildOutlineChapters(pages(30), [
    { title: '第一章 起点', page: 1, depth: 1 },
    { title: '1.1 小节', page: 4, depth: 2 },
    { title: '第二章 转折', page: 12, depth: 1 },
  ], 30)

  assert.ok(chapters.length >= 2)
  assert.ok(chapters.every((chapter) => chapter.partTitle === null), '不该凭空造出「篇」')
  assert.ok(chapters.every((chapter) => chapter.isPart === false))
})

test('没有 depth 信息（全是 0 或 1）时行为不变', () => {
  const flat = buildOutlineChapters(pages(20), [
    { title: '第一章 起点', page: 1, depth: 0 },
    { title: '第二章 转折', page: 8, depth: 0 },
  ], 20)
  assert.equal(flat.length, 2)
  assert.ok(flat.every((chapter) => chapter.partTitle === null))
})
