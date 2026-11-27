import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { initDatabase, insertBook } from '../electron/db.js'
import { importBookFile, listBooksMissingOriginalFile, reparseBookFile } from '../electron/import.js'

const HTML = [
  '<html><body>',
  '<h2>第一章 论注意力</h2><p>注意力是稀缺资源，这一章讨论它在阅读中的作用，以及为什么环境比决心更重要。</p>',
  '<table><tr><td>对比项</td><td>结论</td></tr><tr><td>环境</td><td>优先</td></tr></table>',
  '<h2>第二章 论笔记</h2><p>笔记的价值在于复用，这一章讨论卡片如何从读薄稿里蒸馏出来，而不是从原文中喷出来。</p>',
  '</body></html>',
].join('')

test('文本类导入保留原始文件，重新解析走原格式而不是抽出来的纯文本', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-repro-'))
  const sourcePath = path.join(dir, 'book.html')
  fs.writeFileSync(sourcePath, HTML, 'utf8')
  try {
    initDatabase(dir)
    const book = await importBookFile(sourcePath, dir)
    const bookDir = path.join(dir, 'books', book.id)

    // 原始文件与抽取后的纯文本都在，缺一不可：
    //   source.html —— 可复现、可供「重新解析」按原格式重跑
    //   source.txt  —— 阅读/检索/字数统计用的正文
    assert.ok(fs.existsSync(path.join(bookDir, 'source.html')), '原始 html 没有被保留')
    assert.ok(fs.existsSync(path.join(bookDir, 'source.txt')), '抽取后的纯文本不见了')
    assert.equal(fs.readFileSync(path.join(bookDir, 'source.html'), 'utf8'), HTML)
    const extracted = fs.readFileSync(path.join(bookDir, 'source.txt'), 'utf8')
    assert.doesNotMatch(extracted, /<h2>/, '纯文本里不该还有标签')

    // 把纯文本改成一坨（模拟老版本只留归一化正文的书）：若重新解析读的是它，
    // 只会得到 1 章；读原始 html 才会恢复 2 章。
    fs.writeFileSync(path.join(bookDir, 'source.txt'), '第一章的正文。第二章的正文。', 'utf8')

    const reparsed = await reparseBookFile(
      { format: 'text', filePath: path.join(bookDir, 'source.txt'), title: book.title, author: book.author },
      dir,
    )
    assert.equal(reparsed.chapters.length, 2, '重新解析应当按原始 html 的标题结构切章')
    assert.match(reparsed.chapters[0]!.title, /第一章/)
    assert.match(reparsed.chapters[1]!.title, /第二章/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('没有原始文件的老数据仍可重新解析（退回纯文本分支）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-repro-old-'))
  const bookDir = path.join(dir, 'books', 'legacy')
  fs.mkdirSync(bookDir, { recursive: true })
  const textPath = path.join(bookDir, 'source.txt')
  fs.writeFileSync(textPath, '# 第一章\n\n第一章的正文足够长，应该被识别成一个章节。\n\n# 第二章\n\n第二章的正文同样足够长。', 'utf8')
  try {
    initDatabase(dir)
    const reparsed = await reparseBookFile(
      { format: 'text', filePath: textPath, title: '老书', author: '' },
      dir,
    )
    assert.ok(reparsed.chapters.length >= 1)
    assert.match(reparsed.chapters[0]!.text, /第一章的正文/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('能列出缺少原始文件的存量书籍', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-repro-list-'))
  try {
    initDatabase(dir)
    // 有原始文件的新书 / 只有纯文本的旧书 / 非文本格式（不受影响）
    const fresh = insertBook(
      { title: '新书', author: '', format: 'text', filePath: path.join(dir, 'books', 'fresh', 'source.txt') },
      [{ title: '第一章', text: '正文足够长，可以作为一个章节。'.repeat(3), html: null }],
      'fresh',
    )
    fs.mkdirSync(path.join(dir, 'books', 'fresh'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'books', 'fresh', 'source.html'), '<p>x</p>', 'utf8')
    insertBook(
      { title: '旧书', author: '', format: 'text', filePath: path.join(dir, 'books', 'legacy', 'source.txt') },
      [{ title: '第一章', text: '正文足够长，可以作为一个章节。'.repeat(3), html: null }],
      'legacy',
    )
    fs.mkdirSync(path.join(dir, 'books', 'legacy'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'books', 'legacy', 'source.txt'), '旧的纯文本', 'utf8')
    insertBook(
      { title: '电子书', author: '', format: 'epub', filePath: path.join(dir, 'books', 'epub', 'source.epub') },
      [{ title: '第一章', text: '正文足够长，可以作为一个章节。'.repeat(3), html: null }],
      'epubbook',
    )

    const missing = listBooksMissingOriginalFile(dir)
    assert.deepEqual(missing.map((book) => book.title), ['旧书'])
    assert.equal(missing[0]!.id, 'legacy')
    assert.ok(listBooksMissingOriginalFile(dir).every((book) => book.id !== fresh.id))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
