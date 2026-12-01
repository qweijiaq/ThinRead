import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  closeDatabase,
  getContent,
  getLabArtifact,
  initDatabase,
  listContent,
  listContentByScope,
  listContentVersions,
  listLabArtifacts,
  saveLabArtifact,
} from '../electron/db.js'
import { composeCompareScope } from '../electron/db-content.js'
import { selectComposeHistory } from '../src/components/BookCompose.js'

/**
 * 成稿与模型对比稿的作用域分离（B1.5b）。
 *
 * 两个问题都出在同一份数据上：
 * 1. 对比稿与成稿同 scope（`book:<id>`），而 `getLabArtifact` 取「该 scope 最新一条」——
 *    用户只是点了一下「模型对比」，编辑器里的当前稿就被换成了另一个模型的产物。
 * 2. 历史列表是 `listLabArtifacts('book-compose', 40)` 全局取 40 条再在前端按 scope 过滤——
 *    书架上几十本书各几个版本时，本书的版本被挤光，下拉直接空掉。
 * `chapters` / `books` 表都不需要：这些行只靠 tool + scope + meta 定归属。
 */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function composeArtifact(bookId: string, title: string, markdown: string) {
  return saveLabArtifact({
    tool: 'book-compose',
    scope: `book:${bookId}`,
    title,
    content: JSON.stringify({ title, markdown, sourceChapters: 1, sourceChars: 10, outputChars: markdown.length, durationMs: 1, model: 'm', createdAt: new Date().toISOString(), options: { length: 'tight', voice: 'calm' } }),
  })
}

function compareArtifact(bookId: string, model: string, markdown: string) {
  return saveLabArtifact({
    tool: 'book-compose',
    scope: composeCompareScope(bookId),
    title: `对比稿 · ${model}`,
    content: JSON.stringify({ title: '对比稿', markdown, options: { length: 'tight', voice: 'calm' } }),
    meta: JSON.stringify({ bookId, model, compare: true }),
  })
}

withTempDb('对比稿写在独立 scope，不会顶掉当前稿', async () => {
  const current = composeArtifact('b1', '当前稿', '# 当前稿\n\n正文')
  await sleep(5)
  const compare = compareArtifact('b1', 'other-model', '# 对比稿\n\n另一版正文')

  assert.notEqual(composeCompareScope('b1'), 'book:b1')
  assert.equal(getLabArtifact('book-compose', 'book:b1')?.id, current.id, '当前稿必须还是那一份成稿')
  // 对比稿仍然可查（差异弹窗按 id 读），只是不再占成稿的位置。
  assert.equal(getLabArtifact('book-compose', composeCompareScope('b1'))?.id, compare.id)
  assert.equal(getContent(compare.id)?.kind, 'compose', '对比稿仍按成稿归类')
  assert.equal(getContent(compare.id)?.bookId, 'b1', '独立 scope 不影响按书归属')
  assert.equal(getContent(compare.id)?.chapterId ?? null, null)

  // 「当前稿」取数（模型对比的基准）按 scope 精确取，排除对比稿。
  assert.equal(listContentByScope('book-compose', 'book:b1', 1)[0]?.id, current.id)
  assert.deepEqual(
    selectComposeHistory(listLabArtifacts('book-compose', 40), 'book:b1').map((item) => item.id),
    [current.id],
  )
})

withTempDb('历史列表按书/作用域过滤后再 limit，多本书不再互相挤掉', async () => {
  // B 先合成、A 后合成：全局「最新 40 条」会被 A 占满，B 的历史下拉于是空掉。
  for (let index = 0; index < 3; index++) {
    composeArtifact('book-b', `B 第 ${index + 1} 版`, `# B${index + 1}`)
    await sleep(6)
  }
  for (let index = 0; index < 6; index++) {
    composeArtifact('book-a', `A 第 ${index + 1} 版`, `# A${index + 1}`)
    await sleep(6)
  }

  // 旧取数：全局按 tool 取前 4 条，B 的版本一条都拿不到（真实上限是 40，行为一致）。
  const globalList = listLabArtifacts('book-compose', 4)
  assert.equal(globalList.length, 4)
  assert.equal(globalList.some((item) => item.scope === 'book:book-b'), false)

  // 新取数：SQL 侧先按 scope 过滤再 limit。
  const scoped = listLabArtifacts('book-compose', 4, 'book:book-b')
  assert.equal(scoped.length, 3)
  assert.ok(scoped.every((item) => item.scope === 'book:book-b'))
  assert.match(scoped[0]!.title, /B 第 3 版/, '仍然按最新在前')

  // 渲染层现在走的路径：`content:list` 带 bookId，服务端过滤后再 limit。
  const byBook = listContent({ tool: 'book-compose', bookId: 'book-b', limit: 4 })
  assert.equal(byBook.length, 3)
  assert.ok(byBook.every((item) => item.scope === 'book:book-b'))
  assert.equal(listContentByScope('book-compose', 'book:book-a', 40).length, 6)
  assert.equal(listContentVersions('book-compose', 'book:book-b').length, 3)
})

withTempDb('非法 scope 参数不会放大查询', () => {
  composeArtifact('b2', '成稿', '# 成稿')
  assert.deepEqual(listContentByScope('', 'book:b2', 5), [])
  assert.deepEqual(listContentByScope('book-compose', '', 5), [])
  assert.equal(listLabArtifacts('book-compose', 10, '   ').length, 1, '空白 scope 等价于不过滤')
})

function withTempDb(name: string, run: () => void | Promise<void>): void {
  test(name, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-compose-scope-'))
    try {
      initDatabase(dir)
      await run()
    } finally {
      closeDatabase()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}
