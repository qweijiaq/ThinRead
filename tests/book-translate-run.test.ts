import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  chapterTranslationIsComplete,
  closeDatabase,
  getChapter,
  getChapters,
  getChapterTranslationOutcome,
  initDatabase,
  insertBook,
} from '../electron/db.js'
import { initSettings } from '../electron/settings.js'
import { runBookTranslation } from '../electron/book-translate.js'

/**
 * 整本翻译的失败段台账（B1.6 的管线侧回归，`electron/book-translate.ts`）。
 *
 * `translate-protected.test.ts` 锁了 `translateChapter` 的计数口径，
 * `translation-outcome.test.ts` 锁了台账读写与 `selectTranslatableChapters` 的选章规则；
 * 这里补的是中间的粘合层：`runBookTranslation` 拿到部分失败的章节后——
 * 1. 必须把 failedUnits/totalUnits 记进台账（`recordChapterTranslationOutcome`）；
 * 2. 章节进 `partial`、进度消息提示「有 N 段没译成」，但**照常计入 translated**（费用已付）；
 * 3. 下一轮 `onlyMissing` 时，`hasTranslation`（台账口径）让完整章节零请求跳过，
 *    有失败段的章节重新排队。
 * 与仓库其它 AI 测试同一套路：本地 mock provider，不真调模型。
 */

function completion(text: string): string {
  return JSON.stringify({
    id: 'chatcmpl-translate-run',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  })
}

function stringsOf(value: unknown, sink: string[] = []): string[] {
  if (typeof value === 'string') {
    sink.push(value)
  } else if (Array.isArray(value)) {
    for (const item of value) stringsOf(item, sink)
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) stringsOf(item, sink)
  }
  return sink
}

/** 提示词的最后一行是 `JSON.stringify(texts)`，把它还原成待译数组。 */
function textsOf(strings: string[]): string[] | null {
  for (const text of strings) {
    const match = text.match(/\[[\s\S]*\]\s*$/)
    if (!match) continue
    try {
      const parsed = JSON.parse(match[0]) as unknown
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) return parsed
    } catch {
      // 不是 JSON 数组，继续看下一个字符串。
    }
  }
  return null
}

interface MockHandle {
  port: number
  /** 每次请求记录的章节名（`章节「…」`），用于断言「完整章节不再发请求」。 */
  requestedChapters(): string[]
  /** 置 true 后所有单元都能翻成（模拟补翻成功）。 */
  setHealthy(value: boolean): void
  resetRequests(): void
  close(): Promise<void>
}

async function startTranslateMock(): Promise<MockHandle> {
  const requests: string[] = []
  let healthy = false
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      let texts: string[] | null = null
      let chapter = ''
      try {
        const strings = stringsOf(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        texts = textsOf(strings)
        chapter = (strings.join('\n').match(/章节「([^」]+)」/) ?? [])[1] ?? ''
      } catch {
        texts = null
      }
      if (!texts) {
        response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'mock: no texts' } }))
        return
      }
      requests.push(chapter)
      const flaky = !healthy && texts.some((item) => item.includes('Flaky paragraph'))
      const content = flaky ? 'not a json array' : JSON.stringify(texts.map((item) => `译：${item}`))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(completion(content))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    requestedChapters: () => requests,
    setHealthy: (value) => {
      healthy = value
    },
    resetRequests: () => {
      requests.length = 0
    },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  }
}

/** `saveSettings` 在无 electron 的测试进程里会碰 safeStorage，直接落一份明文 Key 的设置文件。 */
function pointSettingsAt(dir: string, port: number): void {
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({
      version: 1,
      provider: 'openai',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'mock-model',
      generationMode: 'standard',
      notesLanguage: 'zh',
      visionMode: 'auto',
      notesModel: '',
      composeModel: '',
      labModel: '',
      keys: { openai: { plain: 'test-key' } },
    }),
    'utf8',
  )
  initSettings(dir)
}

test('整本翻译：失败段记台账并进 partial，onlyMissing 下一轮只补未完成章节', async () => {
  const server = await startTranslateMock()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-run-translate-'))
  try {
    initDatabase(dir)
    pointSettingsAt(dir, server.port)
    // 每段约 700 个拉丁字母：整本要过 `detectBookLanguage` 的 MIN_LATIN(1_200)，
    // 单章还要过 `detectSourceLanguage` 的样本量下限。
    const en = (label: string): string =>
      `${label} ${'english sentence with enough latin letters here. '.repeat(14)}`.trim()
    const oneText = `${en('Alpha sentence here.')} Flaky paragraph stays original.`
    const twoText = en('Beta sentence here.')
    const book = insertBook(
      { title: 'Deep Work', author: 'Cal Newport', format: 'text', filePath: '/tmp/deep-work.txt' },
      [
        {
          title: 'Chapter One',
          text: oneText,
          html: `<p>${en('Alpha sentence here.')}</p><p>Flaky paragraph stays original.</p>`,
        },
        {
          title: 'Chapter Two',
          text: twoText,
          html: `<p>${en('Beta sentence here.')}</p>`,
        },
      ],
    )
    const chapters = getChapters(book.id)
    const one = chapters[0]!
    const two = chapters[1]!
    const progress: Array<{ chapterId: string; message?: string }> = []

    const first = await runBookTranslation({
      bookId: book.id,
      signal: new AbortController().signal,
      onProgress: (event) => progress.push({ chapterId: event.chapterId, message: event.message }),
    })

    // 两章都落库了（费用已付），但第一章有一段其实还是原文。
    assert.equal(first.cancelled, false)
    assert.equal(first.failed.length, 0)
    assert.equal(first.translated, 2)
    assert.equal(first.partial.length, 1)
    assert.equal(first.partial[0]?.chapterId, one.id)
    assert.equal(first.partial[0]?.failedUnits, 1)
    assert.equal(first.partial[0]?.totalUnits, 2)
    assert.ok(
      progress.some((event) => event.chapterId === one.id && /有 1 段没译成/.test(event.message ?? '')),
      '进度消息要提示用户有段落回退',
    )

    // 台账落库：第一章「未完成」，第二章「完成」。
    assert.deepEqual(getChapterTranslationOutcome(one.id), { failedUnits: 1, totalUnits: 2 })
    assert.deepEqual(getChapterTranslationOutcome(two.id), { failedUnits: 0, totalUnits: 1 })
    assert.equal(chapterTranslationIsComplete(one.id), false)
    assert.equal(chapterTranslationIsComplete(two.id), true)
    const savedOne = getChapter(one.id)
    assert.match(savedOne.translatedHtml ?? '', new RegExp(`译：Alpha sentence here\\.\\s*english sentence`))
    assert.match(savedOne.translatedHtml ?? '', /Flaky paragraph stays original/, '失败段保留原文')

    // 第二轮「只补未完成」：完整章节一个请求都不该再发；失败章节补翻后台账清零。
    server.setHealthy(true)
    server.resetRequests()
    const second = await runBookTranslation({
      bookId: book.id,
      options: { onlyMissing: true },
      signal: new AbortController().signal,
    })
    assert.equal(second.translated, 1)
    assert.equal(second.partial.length, 0)
    assert.equal(second.failed.length, 0)
    assert.deepEqual(
      [...new Set(server.requestedChapters())],
      ['Chapter One'],
      'onlyMissing 下已完整章节不得再送模型（重复付费回归）',
    )
    assert.deepEqual(getChapterTranslationOutcome(one.id), { failedUnits: 0, totalUnits: 2 })
    assert.equal(chapterTranslationIsComplete(one.id), true)
    // 补翻成功：原先回退成原文的那一段现在是译文。
    assert.match(getChapter(one.id).translatedHtml ?? '', /译：Flaky paragraph stays original\./)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
    await server.close()
  }
})
