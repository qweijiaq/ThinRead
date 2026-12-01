import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  chapterTranslationIsComplete,
  closeDatabase,
  getChapters,
  getChapterTranslationOutcome,
  initDatabase,
  insertBook,
  listChaptersWithFailedTranslation,
  listContent,
  listContentPage,
  recordChapterTranslationOutcome,
  saveChapterTranslation,
} from '../electron/db.js'
import { selectTranslatableChapters } from '../electron/book-translate.js'

/**
 * 翻译失败段的可见性（B1.6）。
 *
 * 单段失败会回退成原文并照常落库，`chapters.translated_html` 于是非空，旧逻辑把整章当成
 * 「已翻译」：`onlyMissing` 永远排不到它，那几段外语永久沉默。现在翻译落库处记一份失败段数
 * 台账（`electron/db-content.ts` 的 `recordChapterTranslationOutcome`），选章规则按台账判断。
 * 只测台账与选章，不碰模型（`translateChapter` 的计数在 `translate-protected.test.ts`）。
 */

function withDatabase<T>(run: () => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-translation-outcome-'))
  try {
    initDatabase(dir)
    return run()
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function twoChapterBook() {
  const book = insertBook(
    { title: 'English Book', author: '', format: 'text', filePath: '/tmp/english-book.txt' },
    [
      { title: 'Chapter One', text: 'First english chapter body text.', html: '<p>First english chapter body text.</p>' },
      { title: 'Chapter Two', text: 'Second english chapter body text.', html: '<p>Second english chapter body text.</p>' },
    ],
  )
  return { book, chapters: getChapters(book.id) }
}

test('台账记录失败段数，重译成功后清零', () => {
  withDatabase(() => {
    const { book, chapters } = twoChapterBook()
    const first = chapters[0]!
    assert.equal(chapterTranslationIsComplete(first.id), true, '没有台账记录时不去猜历史数据')

    recordChapterTranslationOutcome({ chapterId: first.id, bookId: book.id, failedUnits: 3, totalUnits: 40 })
    assert.deepEqual(getChapterTranslationOutcome(first.id), { failedUnits: 3, totalUnits: 40 })
    assert.equal(chapterTranslationIsComplete(first.id), false)
    assert.deepEqual([...listChaptersWithFailedTranslation(book.id)], [first.id])

    // 同一章只保留最新一条：补翻成功后不该继续被当成未完成。
    recordChapterTranslationOutcome({ chapterId: first.id, bookId: book.id, failedUnits: 0, totalUnits: 40 })
    assert.deepEqual(getChapterTranslationOutcome(first.id), { failedUnits: 0, totalUnits: 40 })
    assert.equal(chapterTranslationIsComplete(first.id), true)
    assert.equal(listChaptersWithFailedTranslation(book.id).size, 0)
  })
})

test('onlyMissing 把有失败段的章节重新纳入翻译范围', () => {
  withDatabase(() => {
    const { book, chapters } = twoChapterBook()
    const [one, two] = [chapters[0]!, chapters[1]!]
    assert.deepEqual(
      selectTranslatableChapters(book.id, { onlyMissing: true }).map((chapter) => chapter.id),
      [one.id, two.id],
    )

    saveChapterTranslation(one.id, '<p>第一章译文。</p>', '第一章译文。')
    saveChapterTranslation(two.id, '<p>第二章译文。</p>', '第二章译文。')
    recordChapterTranslationOutcome({ chapterId: one.id, bookId: book.id, failedUnits: 2, totalUnits: 18 })
    recordChapterTranslationOutcome({ chapterId: two.id, bookId: book.id, failedUnits: 0, totalUnits: 21 })

    assert.deepEqual(
      selectTranslatableChapters(book.id, { onlyMissing: true }).map((chapter) => chapter.id),
      [one.id],
      '只应有失败段的那一章重新排队',
    )
    // 不带 onlyMissing 时仍然全量处理。
    assert.equal(selectTranslatableChapters(book.id, {}).length, 2)
    // 显式指定章节时不擅自加塞别的章。
    assert.deepEqual(
      selectTranslatableChapters(book.id, { onlyMissing: true, chapterIds: [two.id] }).map((chapter) => chapter.id),
      [],
    )
  })
})

test('旧版纯文本译文仍算未升级，有台账失败时也会被重排', () => {
  withDatabase(() => {
    const { book, chapters } = twoChapterBook()
    const chapter = chapters[0]!
    // 只有 translated_text、没有 translated_html：全书翻译要顺手升级成 HTML，不该跳过。
    saveChapterTranslation(chapter.id, '', '纯文本旧译文')
    assert.deepEqual(
      selectTranslatableChapters(book.id, { onlyMissing: true }).map((item) => item.id),
      [chapter.id, chapters[1]!.id],
    )
  })
})

test('台账不污染内容库默认视图', () => {
  withDatabase(() => {
    const { book, chapters } = twoChapterBook()
    const chapter = chapters[0]!
    recordChapterTranslationOutcome({ chapterId: chapter.id, bookId: book.id, failedUnits: 1, totalUnits: 5 })
    // 默认视图（active）看不到这些机读行。
    assert.equal(listContent({ tool: 'chapter-translation' }).length, 0)
    assert.equal(
      listContentPage({ status: 'active' }).items.some((item) => item.tool === 'chapter-translation'),
      false,
    )
    // 归档视图里仍可查证，不是把数据藏起来。
    const archived = listContentPage({ status: 'archived', bookId: book.id }).items.filter(
      (item) => item.tool === 'chapter-translation',
    )
    assert.equal(archived.length, 1)
    assert.equal(archived[0]?.chapterId, chapter.id)
    assert.equal(archived[0]?.bookId, book.id)
  })
})

test('非法入参不会写出脏台账', () => {
  withDatabase(() => {
    const { book, chapters } = twoChapterBook()
    const chapter = chapters[0]!
    recordChapterTranslationOutcome({ chapterId: '   ', bookId: book.id, failedUnits: 1, totalUnits: 1 })
    assert.equal(listContentPage({ status: 'archived' }).items.length, 0)
    recordChapterTranslationOutcome({ chapterId: chapter.id, bookId: book.id, failedUnits: -5, totalUnits: Number.NaN })
    assert.deepEqual(getChapterTranslationOutcome(chapter.id), { failedUnits: 0, totalUnits: 0 })
    assert.equal(getChapterTranslationOutcome('missing-chapter'), null)
    assert.equal(getChapterTranslationOutcome(''), null)
    assert.equal(listChaptersWithFailedTranslation('').size, 0)
  })
})
