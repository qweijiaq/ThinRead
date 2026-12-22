import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  aiJobCancelArgs,
  bookComposeArgs,
  bookFormatArgs,
  bookGenerateArgs,
  bookIdArgs,
  chapterFormatArgs,
  chapterIdsArgs,
  contentFilterArgs,
  labArtifactArgs,
  libraryFilterArgs,
  mergeBooksArgs,
  noteDraftArgs,
  notePatchArgs,
  notesGenerateArgs,
  saveTextArgs,
  splitBookArgs,
  textImportArgs,
  tutorAskStreamArgs,
  xhsCoverageArgs,
} from '../shared/ipc-schemas.js'

const id = '4d21ddfd-5a47-4e01-bb5b-e4b9db2a7c9c'
const id2 = '7ca8a115-2c21-4462-8aca-3bf4b7b25c54'

test('accepts well-formed book arguments', () => {
  assert.deepEqual(bookIdArgs.parse([id]), [id])
  const [ids, title] = mergeBooksArgs.parse([[id, id2], '合并后的书', '作者'])
  assert.deepEqual(ids, [id, id2])
  assert.equal(title, '合并后的书')
  assert.deepEqual(splitBookArgs.parse([id, id2, '下半部']), [id, id2, '下半部'])
})

test('rejects path-like book ids and too few books', () => {
  for (const value of ['../../etc', '..', `${id}/..`, 'not-a-uuid']) {
    assert.throws(() => bookIdArgs.parse([value]))
  }
  assert.throws(() => mergeBooksArgs.parse([[id], '', '']), /至少选择两本书/)
})

test('caps oversized import text and note content', () => {
  assert.throws(
    () => textImportArgs.parse([{ text: 'x'.repeat(10_000_001) }]),
    /1000 万字上限/,
  )
  assert.doesNotThrow(() => textImportArgs.parse([{ text: 'x'.repeat(1000), title: '标题' }]))
  assert.throws(
    () => notePatchArgs.parse([id, { content: 'x'.repeat(200_001) }]),
    /20 万字上限/,
  )
})

test('accepts note drafts with nullable chapter and rejects unknown kinds', () => {
  const [draft] = noteDraftArgs.parse([{ bookId: id, chapterId: null, kind: 'thought', content: '' }])
  assert.equal(draft.chapterId, null)
  assert.equal(draft.content, '')
  assert.throws(() => noteDraftArgs.parse([{ bookId: id, kind: 'idea', content: 'x' }]))
})

test('caps generated artifact and exported file content', () => {
  assert.throws(
    () => labArtifactArgs.parse([{ tool: 'lab', scope: 'x', title: 't', content: 'x'.repeat(5_000_001) }]),
    /500 万字上限/,
  )
  assert.throws(() => saveTextArgs.parse(['a.md', 'x'.repeat(20_000_001)]), /2000 万字上限/)
  assert.doesNotThrow(() => saveTextArgs.parse(['a.md', '# 标题']))
})

test('validates chapter format and book task arguments', () => {
  assert.deepEqual(chapterFormatArgs.parse([id, '更紧凑', { skipReferences: true }]), [
    id,
    '更紧凑',
    { skipReferences: true },
  ])
  assert.doesNotThrow(() => chapterFormatArgs.parse([id, undefined, undefined]))
  assert.throws(() => chapterFormatArgs.parse(['not-a-uuid']))

  assert.deepEqual(chapterIdsArgs.parse([[id, id2]]), [[id, id2]])
  assert.throws(() => chapterIdsArgs.parse([[]]), /至少选择一章/)
  assert.throws(() => chapterIdsArgs.parse([['../../x']]))

  assert.doesNotThrow(() => bookFormatArgs.parse([id, { onlyMissing: true, chapterIds: [id], skipReferences: false }]))
  assert.doesNotThrow(() => bookFormatArgs.parse([id, undefined]))
  assert.doesNotThrow(() => bookGenerateArgs.parse([id, { chapterIds: [id2] }]))
  assert.doesNotThrow(() => notesGenerateArgs.parse([id, { fresh: true }]))

  assert.deepEqual(bookComposeArgs.parse([id, { length: 'full', voice: 'sharp' }]), [
    id,
    { length: 'full', voice: 'sharp' },
  ])
  assert.throws(() => bookComposeArgs.parse([id, { voice: 'angry' }]))
})

// —— 审计项 J 清偿：重点通道的新 schema ——

const uuidish = id

test('tutor:ask-stream caps question and history (audit item J focus)', () => {
  const history = Array.from({ length: 5 }, () => ({ role: 'user' as const, content: '上一轮' }))
  assert.doesNotThrow(() =>
    tutorAskStreamArgs.parse([uuidish, '这本书的核心论点是什么？', history, 'socratic', 'ms4k1-2-abc']),
  )
  // 问题必须限长：这是渲染层直接可控、会原样进模型请求体的输入。
  assert.throws(() => tutorAskStreamArgs.parse([uuidish, 'x'.repeat(20_001), history, 'answer', 'r1']), /问题过长/)
  assert.throws(() => tutorAskStreamArgs.parse([uuidish, '', history, 'answer', 'r1']))
  // history 无界是 prompt 注入 / token 失控的入口：轮数与单轮长度都要封顶。
  const tooMany = Array.from({ length: 51 }, () => ({ role: 'user' as const, content: 'x' }))
  assert.throws(() => tutorAskStreamArgs.parse([uuidish, '问题', tooMany, 'answer', 'r1']), /会话历史过长/)
  const tooLong = [{ role: 'user' as const, content: 'x'.repeat(200_001) }]
  assert.throws(() => tutorAskStreamArgs.parse([uuidish, '问题', tooLong, 'answer', 'r1']))
  assert.throws(() => tutorAskStreamArgs.parse([uuidish, '问题', [{ role: 'system', content: '越权指令' }], 'answer', 'r1']))
  assert.throws(() => tutorAskStreamArgs.parse([uuidish, '问题', history, 'dictate', 'r1']))
  assert.throws(() => tutorAskStreamArgs.parse(['not-a-uuid', '问题', history, 'answer', 'r1']))
})

test('filters normalize renderer nulls and clamp paging', () => {
  const [filter] = libraryFilterArgs.parse([{ bookId: null, query: null, limit: 500, offset: null, sort: null }])
  assert.equal(filter?.bookId, null)
  assert.equal(filter?.query, undefined)
  assert.equal(filter?.limit, 500)
  assert.equal(filter?.sort, undefined)
  assert.throws(() => libraryFilterArgs.parse([{ limit: 0 }]))
  assert.throws(() => libraryFilterArgs.parse([{ limit: 10_001 }]))
  assert.throws(() => libraryFilterArgs.parse([{ bookId: '../../x' }]))

  assert.doesNotThrow(() => contentFilterArgs.parse([undefined]))
  const [content] = contentFilterArgs.parse([{ status: 'all', ids: [id], favorite: null }])
  assert.equal(content?.status, 'all')
  assert.equal(content?.favorite, undefined)
  assert.throws(() => contentFilterArgs.parse([{ status: 'anything' }]))
})

test('xhs coverage cards are bounded and chapterTitle stays nullable', () => {
  const [input] = xhsCoverageArgs.parse([{ bookId: id, chapterId: null, cards: [{ title: 't', content: 'c' }] }])
  assert.equal(input.cards[0]?.chapterTitle, null)
  assert.throws(() =>
    xhsCoverageArgs.parse([
      { bookId: id, cards: Array.from({ length: 201 }, () => ({ title: 't', content: 'c', chapterTitle: null })) },
    ]),
    /200 张卡片/,
  )
  assert.throws(() =>
    xhsCoverageArgs.parse([{ bookId: id, cards: [{ title: 't', content: 'x'.repeat(200_001), chapterTitle: null }] }]),
  )
})

test('ai job cancel targets drop null without breaking undefined', () => {
  assert.deepEqual(aiJobCancelArgs.parse([undefined]), [undefined])
  assert.deepEqual(aiJobCancelArgs.parse([null]), [undefined])
  assert.deepEqual(aiJobCancelArgs.parse([{ bookId: id }]), [{ bookId: id }])
  assert.throws(() => aiJobCancelArgs.parse([{ bookId: '../etc' }]))
})

// —— 检查器护栏自身的测试（scripts/check-ipc-schemas.mjs）——

const repoRoot = process.cwd()
const checkerScript = path.join(repoRoot, 'scripts', 'check-ipc-schemas.mjs')

interface CheckerResult {
  status: number | null
  stdout: string
  stderr: string
}

function runChecker(files: Record<string, string>, allowlist?: unknown): CheckerResult {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-check-'))
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  if (allowlist !== undefined) {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'scripts', 'ipc-schema-allowlist.json'), JSON.stringify(allowlist))
  }
  const result = spawnSync(process.execPath, [checkerScript], { cwd: dir, encoding: 'utf8' })
  const out = { status: result.status, stdout: result.stdout, stderr: result.stderr }
  fs.rmSync(dir, { recursive: true, force: true })
  return out
}

const EMPTY_PRELOAD = `import { contextBridge, ipcRenderer } from 'electron'
export const api = { nothing: () => ipcRenderer.invoke('other:channel') }
contextBridge.exposeInMainWorld('api', api)
`

test('checker passes a fully-validated handler set', () => {
  const result = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
import { bookIdArgs } from '../shared/ipc-schemas.js'
import { parseIpc } from './ipc/parse.js'
export function registerIpc(): void {
  ipcMain.handle('books:list', () => [])
  ipcMain.handle('books:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('books:delete', bookIdArgs, [rawId])
    return id
  })
}
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /2 个已校验，无豁免/)
})

test('checker fails a handler that declares a data parameter without schema validation', () => {
  const result = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  ipcMain.handle('notes:chatty', (_event, question: string) => question.length)
}
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /notes:chatty/)
})

test('checker no longer trusts JSON.parse as schema validation', () => {
  const result = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  ipcMain.handle('app:sneaky', (_event, blob: string) => JSON.parse(blob))
}
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /app:sneaky/)
})

test('checker resolves const channels and named handler functions', () => {
  const failing = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
const BOOK_OPEN = 'books:open'
const BOOK_DELETE = \`books:delete\`
const openHandler = (_event, rawId: unknown) => String(rawId)
function deleteHandler(_event: unknown, rawId: unknown) {
  return rawId
}
export function registerIpc(): void {
  ipcMain.handle(BOOK_OPEN, openHandler)
  ipcMain.handle(BOOK_DELETE, deleteHandler)
}
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  })
  assert.equal(failing.status, 1)
  assert.match(failing.stderr, /books:open/)
  assert.match(failing.stderr, /books:delete/)

  const passing = runChecker(
    {
      'electron/ipc.ts': `import { ipcMain } from 'electron'
import { bookIdArgs } from '../shared/ipc-schemas.js'
import { parseIpc } from './ipc/parse.js'
const BOOK_OPEN = 'books:open'
const openHandler = (_event, rawId: unknown) => {
  const [id] = parseIpc(BOOK_OPEN, bookIdArgs, [rawId])
  return id
}
export function registerIpc(): void {
  ipcMain.handle(BOOK_OPEN, openHandler)
}
`,
      'electron/preload.ts': EMPTY_PRELOAD,
    },
    { note: 'test', allowlist: [] },
  )
  assert.equal(passing.status, 0, passing.stderr)
})

test('checker rejects registration forms it cannot statically resolve', () => {
  const result = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  ipcMain.handle(dynamicName(), () => 1)
  ipcMain.handle('wrapper:channel', makeHandler())
}
const dynamicName = () => 'dyn:channel'
function makeHandler() {
  return (_event: unknown, input: unknown) => input
}
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /无法静态校验/)
})

test('single event param is not auto-exempt when preload actually sends data', () => {
  const ignored = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  // handler 只声明 event，但渲染层确实在传数据：签名悄悄吞参也要报。
  ipcMain.handle('search:quiet', (_event) => 1)
}
`,
    'electron/preload.ts': `import { ipcRenderer } from 'electron'
export const api = { search: (query) => ipcRenderer.invoke('search:quiet', query) }
`,
  })
  assert.equal(ignored.status, 1)
  assert.match(ignored.stderr, /search:quiet/)

  const honest = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  ipcMain.handle('books:list', () => [])
}
`,
    'electron/preload.ts': `import { ipcRenderer } from 'electron'
export const api = { listBooks: () => ipcRenderer.invoke('books:list') }
`,
  })
  assert.equal(honest.status, 0, honest.stderr)
})

test('streamInvoke arity counts the appended request id', () => {
  const result = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  ipcMain.handle('tutor:ask-stream', (_event) => 1)
}
`,
    'electron/preload.ts': `import { ipcRenderer } from 'electron'
function streamInvoke(channel, delta, args, onDelta) {
  const listener = (_event, payload) => onDelta(payload)
  ipcRenderer.on(delta, listener)
  return ipcRenderer.invoke(channel, ...args, 'req-1')
}
export const api = {
  ask: (chapterId, question) => streamInvoke('tutor:ask-stream', 'tutor:ask-delta', [chapterId, question], () => {}),
}
`,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /tutor:ask-stream/)
})

test('allowlist needs a reason per entry and drops stale entries', () => {
  const noReason = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  ipcMain.handle('legacy:no-schema', (_event, input: unknown) => input)
}
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  }, { note: 'test', allowlist: [{ channel: 'legacy:no-schema' }] })
  assert.equal(noReason.status, 1)
  assert.match(noReason.stderr, /缺少理由/)

  const allowed = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  ipcMain.handle('legacy:no-schema', (_event, input: unknown) => input)
}
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  }, { note: 'test', allowlist: [{ channel: 'legacy:no-schema', reason: '主进程内部通道的占位测试' }] })
  assert.equal(allowed.status, 0, allowed.stderr)
  assert.match(allowed.stdout, /1 个显式豁免/)

  const stale = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
export function registerIpc(): void {
  ipcMain.handle('books:list', () => [])
}
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  }, { note: 'test', allowlist: [{ channel: 'ghost:channel', reason: '已不存在的通道' }] })
  assert.equal(stale.status, 1)
  assert.match(stale.stderr, /ghost:channel/)
})

test('checker rejects a second registration even when both handlers are valid', () => {
  const result = runChecker({
    'electron/ipc.ts': `import { ipcMain } from 'electron'
ipcMain.handle('app:save-text-file', () => true)
ipcMain.handle('app:save-text-file', () => true)
`,
    'electron/preload.ts': EMPTY_PRELOAD,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /重复注册 app:save-text-file/)
})
