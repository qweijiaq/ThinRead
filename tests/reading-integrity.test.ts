import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  closeDatabase,
  createChapterMark,
  createNote,
  getChapters,
  initDatabase,
  insertBook,
  listChapterMarks,
  listNotes,
  replaceBookChapters,
  trashChapters,
  restoreTrashedChapter,
  getDb,
} from '../electron/db.js'
import { importBookFile, importHighlightsFile, reparseBookFile } from '../electron/import.js'
import { exportNotesMarkdown } from '../electron/note-export.js'
import { splitTextIntoChapters } from '../electron/parsers/text-book.js'
import * as reader from '../src/lib/reader-content.js'

const first = '第一章 出发\n清晨我们从车站出发，沿着河岸一直向北走，直到傍晚才到达山脚下的小镇。'
function library(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thin-integrity-'))
  initDatabase(dir)
  t.after(() => {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('short final chapters survive at both sides of the length cutoff', () => {
  for (const tail of ['完', '船回来了。', '甲'.repeat(19), '乙'.repeat(20)]) {
    const chapters = splitTextIntoChapters(first + '\n尾声\n' + tail, '书')
    assert.deepEqual(
      chapters.map((c) => c.text),
      [first.split('\n')[1], tail],
    )
  }
  assert.equal(splitTextIntoChapters(first + '\n尾声', '书').length, 1)
})

test('TXT reparse can restore skipped references after reopening', async (t) => {
  const dir = library(t)
  const file = path.join(dir, '河岸.txt')
  const text = first + '\n参考文献\n山河志编辑部编写的《北岸行走指南》，收录了小镇附近的全部步道。'
  fs.writeFileSync(file, text)
  const book = await importBookFile(file, dir, { skipReferences: true })
  assert.equal(getChapters(book.id).length, 1)
  fs.unlinkSync(file)
  closeDatabase()
  initDatabase(dir)
  const record = { ...book, filePath: path.join(dir, 'books', book.id, 'source.txt') }
  const result = await reparseBookFile(record, dir)
  assert.match(result.chapters.map((c) => c.text).join(''), /北岸行走指南/)
  assert.equal((await reparseBookFile(record, dir, { skipReferences: true })).chapters.length, 1)
})

test('merging Readwise twice adds only new locations', async (t) => {
  const dir = library(t)
  const file = path.join(dir, 'readwise.csv')
  fs.writeFileSync(file, 'Title,Author,Highlight,Location\n海风,小林,今天的风很轻,12\n')
  const run = () => importHighlightsFile(file, dir, { mergeExisting: true })
  const id = (await run()).books[0]!.id
  closeDatabase()
  initDatabase(dir)
  assert.equal((await run()).highlights, 0)
  assert.equal(getChapters(id).length, 1)
  fs.appendFileSync(file, '海风,小林,今天的风很轻,13\n')
  assert.equal((await run()).highlights, 1)
  assert.equal(listNotes(id).length, 2)
  assert.equal((await run()).highlights, 0)
  assert.notEqual((await importHighlightsFile(file, dir)).books[0]!.id, id)
})

test('canonically equivalent note names preserve every exported file and link', (t) => {
  const dir = library(t)
  const book = insertBook({ title: '书', author: '', format: 'text', filePath: 'source.txt' }, [
    { title: '章', text: first, html: null },
  ])
  const chapterId = getChapters(book.id)[0]!.id
  for (const [i, title] of ['Café', 'Cafe\u0301', '茶'].entries()) {
    createNote({ bookId: book.id, chapterId, kind: 'thought', title, content: '正文' + i, tags: [] })
  }
  const result = exportNotesMarkdown(dir)
  const root = result.path!
  const files = fs.readdirSync(root).filter((f) => f !== 'index.md')
  assert.equal(new Set(files.map((f) => f.normalize())).size, 3)
  const bodies = files.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('')
  for (const i of [0, 1, 2]) assert.ok(bodies.includes('正文' + i))
  const links = [...fs.readFileSync(path.join(root, 'index.md'), 'utf8').matchAll(/\(<(.+?)>\)/g)]
  assert.equal(links.length, 3)
  for (const link of links) assert.ok(fs.existsSync(path.join(root, link[1]!)))
})

test('repeated marks keep their offsets after reopening and match the full quote', (t) => {
  const dir = library(t)
  const quote = '记得带伞'.repeat(14)
  const text = quote + '晚上' + quote
  const book = insertBook({ title: '书', author: '', format: 'text', filePath: 'source.txt' }, [
    { title: '章', text, html: null },
  ])
  const chapterId = getChapters(book.id)[0]!.id
  for (const startOffset of [0, quote.length + 2])
    createChapterMark({ chapterId, quote, style: 'highlight', startOffset })
  closeDatabase()
  initDatabase(dir)
  const marks = listChapterMarks(chapterId)
  assert.deepEqual(
    marks.map((m) => m.startOffset),
    [0, 58],
  )
  assert.deepEqual(reader.quoteBounds(text, quote, marks[1]!.startOffset), [58, 114])
  assert.deepEqual(reader.quoteBounds(text, quote), [0, 56])
  assert.equal(reader.quoteBounds(text, quote + '错'), null)
  trashChapters([chapterId])
  restoreTrashedChapter(chapterId)
  assert.deepEqual(
    listChapterMarks(chapterId).map((m) => m.startOffset),
    [0, 58],
  )
  replaceBookChapters(book.id, { title: '书', author: '', chapters: [{ title: '章', text, html: null }] })
  assert.deepEqual(
    listChapterMarks(getChapters(book.id)[0]!.id).map((m) => m.startOffset),
    [0, 58],
  )
})

test('version 12 marks remain readable after the offset migration', (t) => {
  const dir = library(t)
  const book = insertBook({ title: '旧书', author: '', format: 'text', filePath: 'source.txt' }, [
    { title: '章', text: first, html: null },
  ])
  const chapterId = getChapters(book.id)[0]!.id
  const mark = createChapterMark({ chapterId, quote: '清晨我们', style: 'underline' })
  getDb().exec('ALTER TABLE reader_marks DROP COLUMN start_offset; PRAGMA user_version=12')
  closeDatabase()
  initDatabase(dir)
  assert.deepEqual(listChapterMarks(chapterId), [mark])
})
