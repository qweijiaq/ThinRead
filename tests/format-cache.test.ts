import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, rm, utimes } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { FORMAT_PROMPT_VERSION, formatSegmentCacheKey } from '../electron/ai/format.js'
import {
  FORMAT_SEGMENT_DIR,
  NOTES_CACHE_TTL_MS,
  SEGMENT_CACHE_VERSION,
  hashSegmentCacheKey,
  pruneNotesCache,
  readSegmentCache,
  writeSegmentCache,
} from '../electron/ai/notes-cache.js'

const config = { provider: 'deepseek' as const, baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', apiKey: 'k' }

function keyArgs(overrides: Partial<{ chapterTitle: string; instruction: string }> = {}) {
  return { chapterTitle: '第一章 注意力', instruction: undefined as string | undefined, ...overrides, config }
}

test('format prompt version is part of the cache key contract', () => {
  assert.equal(FORMAT_PROMPT_VERSION, 'format-v4')
})

test('segment cache key is stable per (chapter, segment, model, prompt) and varies otherwise', () => {
  const base = formatSegmentCacheKey(keyArgs(), '这一段讲注意力。')
  assert.equal(base, formatSegmentCacheKey(keyArgs(), '这一段讲注意力。\r\n'))
  assert.notEqual(base, formatSegmentCacheKey(keyArgs(), '这一段讲工作记忆。'))
  assert.notEqual(base, formatSegmentCacheKey(keyArgs({ chapterTitle: '第二章 记忆' }), '这一段讲注意力。'))
  assert.notEqual(base, formatSegmentCacheKey(keyArgs({ instruction: '更宽松' }), '这一段讲注意力。'))
  assert.notEqual(
    base,
    formatSegmentCacheKey({ ...keyArgs(), config: { ...config, model: 'other-model' } }, '这一段讲注意力。'),
  )
  assert.notEqual(
    base,
    formatSegmentCacheKey(
      { ...keyArgs(), config: { ...config, provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' } },
      '这一段讲注意力。',
    ),
  )
})

test('segment cache round-trips payloads through the generic notes-cache API', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'format-cache-'))
  try {
    const key = hashSegmentCacheKey(['seg', 'x'])
    assert.equal(await readSegmentCache(dir, FORMAT_SEGMENT_DIR, key), null)
    await writeSegmentCache(dir, FORMAT_SEGMENT_DIR, key, { html: '<p>正文</p>', removed: [], note: '已整理' })
    const hit = await readSegmentCache(dir, FORMAT_SEGMENT_DIR, key)
    assert.ok(hit)
    assert.deepEqual(hit!.payload, { html: '<p>正文</p>', removed: [], note: '已整理' })
    assert.ok(Date.parse(hit!.createdAt) > 0)
    assert.ok(fs.existsSync(path.join(dir, FORMAT_SEGMENT_DIR, `${key}.json`)))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('segment cache rejects stale entries: version mismatch, expired TTL, corrupt timestamps', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'format-cache-'))
  try {
    const folder = path.join(dir, FORMAT_SEGMENT_DIR)
    fs.mkdirSync(folder, { recursive: true })
    const write = (name: string, entry: unknown) => fs.writeFileSync(path.join(folder, `${name}.json`), JSON.stringify(entry))
    const freshPayload = { html: '<p>ok</p>' }

    write('wrong-version', { version: SEGMENT_CACHE_VERSION + 1, createdAt: new Date().toISOString(), payload: freshPayload })
    assert.equal(await readSegmentCache(dir, FORMAT_SEGMENT_DIR, hashSegmentCacheKey(['seg', 'wrong-version'])), null)

    const expired = new Date(Date.now() - NOTES_CACHE_TTL_MS - 60_000).toISOString()
    write('expired', { version: SEGMENT_CACHE_VERSION, createdAt: expired, payload: freshPayload })
    assert.equal(await readSegmentCache(dir, FORMAT_SEGMENT_DIR, hashSegmentCacheKey(['seg', 'expired'])), null)

    // 非法/缺失时间戳不能变成「永不过期」（与 notes 缓存同一口径）。
    write('bad-ts', { version: SEGMENT_CACHE_VERSION, createdAt: 'not-a-date', payload: freshPayload })
    assert.equal(await readSegmentCache(dir, FORMAT_SEGMENT_DIR, hashSegmentCacheKey(['seg', 'bad-ts'])), null)
    write('no-ts', { version: SEGMENT_CACHE_VERSION, payload: freshPayload })
    assert.equal(await readSegmentCache(dir, FORMAT_SEGMENT_DIR, hashSegmentCacheKey(['seg', 'no-ts'])), null)

    write('no-payload', { version: SEGMENT_CACHE_VERSION, createdAt: new Date().toISOString() })
    assert.equal(await readSegmentCache(dir, FORMAT_SEGMENT_DIR, hashSegmentCacheKey(['seg', 'no-payload'])), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('pruneNotesCache also sweeps the format segment folder with the shared TTL', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'format-cache-'))
  try {
    const key = hashSegmentCacheKey(['seg', 'prune-me'])
    await writeSegmentCache(dir, FORMAT_SEGMENT_DIR, key, { html: '<p>旧段</p>' })
    const file = path.join(dir, FORMAT_SEGMENT_DIR, `${key}.json`)
    const old = (Date.now() - NOTES_CACHE_TTL_MS - 24 * 60 * 60 * 1000) / 1000
    await utimes(file, old, old)
    const fresh = hashSegmentCacheKey(['seg', 'keep-me'])
    await writeSegmentCache(dir, FORMAT_SEGMENT_DIR, fresh, { html: '<p>新段</p>' })

    const removed = await pruneNotesCache(dir)
    assert.ok(removed >= 1, `expected at least one pruned file, got ${removed}`)
    assert.equal(fs.existsSync(file), false)
    assert.equal(fs.existsSync(path.join(dir, FORMAT_SEGMENT_DIR, `${fresh}.json`)), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
