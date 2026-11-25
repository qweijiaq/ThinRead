import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createBackup, deleteBackup, exportBackup, listBackups, restoreBackup } from '../electron/backup.js'
import {
  closeDatabase,
  createBookmark,
  createChapterMark,
  createNote,
  getBookSummary,
  getChapters,
  getReadingPosition,
  initDatabase,
  insertBook,
  listBookmarks,
  listChapterMarks,
  listNotes,
  mergeBooks,
  replaceBookChapters,
  saveReadingPosition,
  saveLabArtifact,
  splitBook,
} from '../electron/db.js'
import { applyContent } from '../electron/db.js'

test('restores a backup without losing notes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-backup-'))
  try {
    initDatabase(dir)
    const book = insertBook(
      { title: '备份测试', author: '作者', format: 'text', filePath: path.join(dir, 'source.txt') },
      [{ title: '第一章', text: '备份之前的正文内容，足够长以便作为一章保存。', html: null }],
    )
    const chapter = getChapters(book.id)[0]!
    createNote({ bookId: book.id, chapterId: chapter.id, kind: 'thought', content: '备份前的笔记。' })
    const backup = createBackup(dir, 'manual', '测试备份')
    assert.ok(listBackups(dir).some((item) => item.id === backup.id))

    createNote({ bookId: book.id, chapterId: chapter.id, kind: 'thought', content: '备份后的笔记。' })
    assert.equal(listNotes(book.id).length, 2)

    restoreBackup(dir, backup.id)
    assert.equal(listNotes(book.id).length, 1)
    assert.equal(listNotes(book.id)[0]!.content, '备份前的笔记。')

    const exported = path.join(dir, 'exported.zip')
    exportBackup(dir, backup.id, exported)
    assert.ok(fs.existsSync(exported))
    deleteBackup(dir, backup.id)
    assert.equal(listBackups(dir).length, 0)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('re-attaches notes after replacing chapters during reparse', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-reparse-'))
  try {
    initDatabase(dir)
    const book = insertBook(
      { title: '重解析', author: '作者', format: 'text', filePath: path.join(dir, 'source.txt') },
      [
        { title: '第一章', text: '第一章的正文，包含一段足够长的原文，供重解析时匹配笔记。', html: null },
        { title: '第二章', text: '第二章的正文，包含另一段足够长的原文，供重解析时匹配笔记。', html: null },
      ],
    )
    const oldChapters = getChapters(book.id)
    createNote({
      bookId: book.id,
      chapterId: oldChapters[0]!.id,
      kind: 'highlight',
      content: '第一章笔记',
      quote: '第一章的正文',
    })
    createNote({
      bookId: book.id,
      chapterId: oldChapters[1]!.id,
      kind: 'highlight',
      content: '第二章笔记',
      quote: '第二章的正文',
    })
    replaceBookChapters(book.id, {
      title: '重解析',
      author: '作者',
      chapters: [
        { title: '第一章', text: '第一章的正文，包含一段足够长的原文，供重解析时匹配笔记。', html: null },
        { title: '第二章', text: '第二章的正文，包含另一段足够长的原文，供重解析时匹配笔记。', html: null },
      ],
    })
    const chapters = getChapters(book.id)
    const notes = listNotes(book.id)
    assert.equal(chapters.length, 2)
    assert.equal(notes.length, 2)
    assert.ok(notes.every((note) => note.chapterId))
    assert.equal(notes.find((note) => note.content === '第一章笔记')?.chapterId, chapters[0]!.id)
    assert.equal(notes.find((note) => note.content === '第二章笔记')?.chapterId, chapters[1]!.id)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('keeps notes attached to their chapters through merge and split', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-ownership-'))
  try {
    initDatabase(dir)
    const first = insertBook(
      { title: '第一本', author: '作者', format: 'text', filePath: path.join(dir, 'a.txt') },
      [
        { title: '甲一', text: '第一本书的第一章正文，长度足够识别为正文内容。', html: null },
        { title: '甲二', text: '第一本书的第二章正文，长度足够识别为正文内容。', html: null },
      ],
    )
    const second = insertBook(
      { title: '第二本', author: '作者', format: 'text', filePath: path.join(dir, 'b.txt') },
      [
        { title: '乙一', text: '第二本书的第一章正文，长度足够识别为正文内容。', html: null },
        { title: '乙二', text: '第二本书的第二章正文，长度足够识别为正文内容。', html: null },
      ],
    )
    for (const book of [first, second]) {
      for (const chapter of getChapters(book.id)) {
        createNote({
          bookId: book.id,
          chapterId: chapter.id,
          kind: 'point',
          content: `${book.title} · ${chapter.title} 的笔记`,
        })
        createChapterMark({ chapterId: chapter.id, quote: `${chapter.title} 的划线`, style: 'highlight' })
        createBookmark({ bookId: book.id, chapterId: chapter.id, scrollRatio: 0.1, scrollTop: 100, label: `${chapter.title} 书签` })
        saveReadingPosition({ bookId: book.id, chapterId: chapter.id, scrollRatio: 0.25, scrollTop: 320 })
      }
    }
    // 合并前先记下源书的章节 id：合并后源书被删，只能靠章节 id 回查划线/书签/阅读位置。
    const secondChapterIds = getChapters(second.id).map((chapter) => chapter.id)
    const merged = mergeBooks([first.id, second.id], '合并本', '作者')
    assert.equal(getChapters(merged.id).length, 4)
    assert.equal(listNotes(merged.id).length, 4)
    assert.equal(getBookSummary(second.id), null)

    // critical #1 回归：合并会 DELETE 掉源书，而 reader_marks / bookmarks / reading_positions
    // 按 book_id 级联删除。这几张表的行必须活下来，并且 book_id 已经改挂到目标书上。
    assert.equal(secondChapterIds.length, 2)
    for (const chapterId of secondChapterIds) {
      const marks = listChapterMarks(chapterId)
      assert.equal(marks.length, 1)
      assert.equal(marks[0]!.bookId, merged.id)
      const position = getReadingPosition(chapterId)
      assert.equal(position?.bookId, merged.id)
      assert.equal(position?.scrollTop, 320)
    }
    assert.equal(listChapterMarks(secondChapterIds[0]!).length, 1)
    assert.equal(listBookmarks(merged.id).length, 4)
    assert.deepEqual(
      listBookmarks(merged.id)
        .map((bookmark) => bookmark.bookId)
        .sort(),
      [merged.id, merged.id, merged.id, merged.id],
    )

    const mergedChapters = getChapters(merged.id)
    const split = splitBook(merged.id, mergedChapters[2]!.id, '拆分本', path.join(dir, 'split.txt'))
    assert.equal(getChapters(merged.id).length, 2)
    assert.equal(getChapters(split.id).length, 2)
    assert.equal(listNotes(merged.id).length, 2)
    assert.equal(listNotes(split.id).length, 2)
    assert.ok(listNotes(split.id).every((note) => note.chapterId && getChapters(split.id).some((chapter) => chapter.id === note.chapterId)))
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('creates a safety backup before restoring', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-restore-safety-'))
  try {
    initDatabase(dir)
    const backup = createBackup(dir, 'manual', '目标备份')
    restoreBackup(dir, backup.id, { safetyBackup: true })
    const backups = listBackups(dir)
    assert.ok(backups.some((item) => item.kind === 'auto' && item.label === '恢复前自动备份'))
    assert.ok(backups.some((item) => item.id === backup.id))
  } finally {
    try {
      closeDatabase()
    } catch {
      // 可能已经关闭。
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('applies an AI note snapshot written in the generated shape', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-artifact-notes-'))
  try {
    initDatabase(dir)
    const book = insertBook(
      { title: '快照测试', author: '作者', format: 'text', filePath: path.join(dir, 'source.txt') },
      [{ title: '第一章', text: '第一章的正文，长度足够被当成一章内容保存下来。', html: null }],
    )
    const chapter = getChapters(book.id)[0]!
    // 真实产物就是生成结果（GeneratedNote）的形状，没有 id/bookId/author/createdAt。
    const artifact = saveLabArtifact({
      tool: 'chapter-notes',
      scope: `chapter:${chapter.id}`,
      title: '快照测试 · 第一章 · 笔记',
      kind: 'notes',
      bookId: book.id,
      chapterId: chapter.id,
      content: JSON.stringify({
        notes: [
          {
            kind: 'point',
            title: '生成出来的笔记',
            content: '这是模型生成、还没落库的笔记内容。',
            quote: null,
            quoteVerified: false,
            tags: ['测试'],
          },
        ],
        report: null,
      }),
      meta: JSON.stringify({ bookId: book.id, chapterId: chapter.id, chapterTitle: chapter.title }),
    })
    const applied = applyContent(artifact.id, 'source')
    assert.equal(applied.appliedTo, 'chapter')
    const notes = listNotes(book.id, chapter.id)
    assert.equal(notes.length, 1)
    assert.equal(notes[0]!.content, '这是模型生成、还没落库的笔记内容。')
    assert.equal(notes[0]!.author, 'ai')
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
