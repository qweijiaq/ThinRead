import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { closeDatabase, getChapter, getChapters, initDatabase } from '../electron/db.js'
import { importUrlBook } from '../electron/import.js'

/** 抓来的网页正文会经 dangerouslySetInnerHTML 进渲染层，入库前必须剥掉脚本和内联事件。 */
test('sanitizes fetched html before storing a url book', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-url-'))
  const originalFetch = globalThis.fetch
  const page = [
    '<html><head><title>安全测试</title></head><body><article>',
    '<h2>第一章</h2>',
    '<p>这是第一章的正文，长度足够被识别成一个可阅读的章节。</p>',
    '<script>window.__pwned = 1</script>',
    '<p><img src="data:image/png;base64,AAAA" onerror="window.__pwned = 2" alt="插图"></p>',
    '<p onclick="window.__pwned = 3">带内联事件的段落</p>',
    '<p><a href="javascript:window.__pwned=4">恶意链接</a></p>',
    '</article></body></html>',
  ].join('')
  globalThis.fetch = (async () =>
    new Response(page, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })) as typeof fetch
  try {
    initDatabase(dir)
    const book = await importUrlBook('https://example.com/posts/1', dir)
    const metas = getChapters(book.id)
    assert.ok(metas.length > 0, '网页应该被切成至少一章')
    const html = getChapter(metas[0]!.id).html ?? ''
    assert.doesNotMatch(html, /<script/i)
    assert.doesNotMatch(html, /onerror|onclick|javascript:/i)
    assert.doesNotMatch(html, /__pwned/)
    // 净化不能破坏正文与内联图片。
    assert.match(html, /这是第一章的正文/)
    assert.match(html, /<img[^>]+src="data:image\/png;base64,AAAA"/)
    assert.match(html, /带内联事件的段落/)
  } finally {
    globalThis.fetch = originalFetch
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
