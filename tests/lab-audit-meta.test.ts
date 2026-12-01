import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  closeDatabase,
  getLabArtifact,
  initDatabase,
  insertBook,
  saveLabArtifact,
} from '../electron/db.js'
import { runLab } from '../electron/ai/lab.js'
import { labArtifactArgs } from '../shared/ipc-schemas.js'
import { parseLabAuditMeta } from '../shared/schemas.js'
import { labAuditFieldsForMeta, readLabAuditMeta } from '../src/components/LabReport.js'

/**
 * Wave B「Lab 截断标志落库回读」回归。
 *
 * `runLab` 的跨书上下文超过 24k 预算时会截断并返回 `truncated/auditedChars`；
 * 这对话此前在存盘时被丢掉，重开历史看不出「这份结论只基于前半部分材料」。
 * 这里锁三层：渲染层归一化函数、主进程/共享层 zod 口径、以及 DB 原样往返。
 * 直接 import 组件模块是安全的：`LabReport` 顶层只有常量（同 `ListenPanel.tsx` 的先例）。
 */

const anyConfig = {
  provider: 'ollama' as const,
  baseUrl: 'http://127.0.0.1:9',
  model: 'demo-model',
  apiKey: null,
}

test('labAuditFieldsForMeta 只在 truncated 时产出落库字段，并归一字符数', () => {
  assert.deepEqual(labAuditFieldsForMeta({}), {})
  assert.deepEqual(labAuditFieldsForMeta({ truncated: false, auditedChars: 123 }), {})
  assert.deepEqual(labAuditFieldsForMeta({ truncated: true }), { truncated: true })
  assert.deepEqual(labAuditFieldsForMeta({ truncated: true, auditedChars: 24_123 }), {
    truncated: true,
    auditedChars: 24_123,
  })
  assert.deepEqual(labAuditFieldsForMeta({ truncated: true, auditedChars: -3.7 }), {
    truncated: true,
    auditedChars: 0,
  })
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '24000' as unknown as number, undefined]) {
    assert.deepEqual(labAuditFieldsForMeta({ truncated: true, auditedChars: bad }), { truncated: true })
  }
})

test('readLabAuditMeta 读回 meta JSON，坏形状一律当作无审计信息', () => {
  assert.deepEqual(readLabAuditMeta('{"truncated":true,"auditedChars":24000}'), {
    truncated: true,
    auditedChars: 24_000,
  })
  assert.deepEqual(readLabAuditMeta('{"truncated":false,"auditedChars":24000}'), {})
  assert.deepEqual(readLabAuditMeta('{"auditedChars":24000}'), {}, '只有字符数没有截断标记时不显示')
  assert.deepEqual(readLabAuditMeta('{"truncated":true,"auditedChars":"24000"}'), { truncated: true })
  assert.deepEqual(readLabAuditMeta('{"truncated":"yes"}'), {})
  for (const broken of [null, undefined, '', 'not json', '[]', 'null', '42']) {
    assert.deepEqual(readLabAuditMeta(broken), {})
  }
})

test('parseLabAuditMeta（共享层口径）接受字符串与对象，非法形状返回 null', () => {
  assert.deepEqual(parseLabAuditMeta('{"truncated":true,"auditedChars":5}'), {
    truncated: true,
    auditedChars: 5,
  })
  assert.deepEqual(parseLabAuditMeta({ truncated: false }), { truncated: false })
  assert.deepEqual(parseLabAuditMeta({ truncated: true, auditedChars: -2 }), {
    truncated: true,
    auditedChars: 0,
  })
  assert.equal(parseLabAuditMeta(null), null)
  assert.equal(parseLabAuditMeta(undefined), null)
  assert.equal(parseLabAuditMeta('{"nothing":1}'), null, '没有 truncated 键视为无审计信息')
  assert.equal(parseLabAuditMeta('{"truncated":"true"}'), null)
  assert.equal(parseLabAuditMeta('[]'), null)
})

test('截断标记随 artifact meta 落库并原样回读（runLab → 存盘 → 读取）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-lab-audit-'))
  try {
    initDatabase(dir)
    // 章标题超 24k：跨书摘要必然被上下文预算截断，走 demo 路径不调模型。
    const book = insertBook(
      { title: '长标题之书', author: '测试', format: 'text', filePath: path.join(dir, 'book.txt') },
      [{ title: `章`.padEnd(25_000, '节'), text: '正文。', html: '<p>正文。</p>' }],
    )
    const result = await runLab({
      config: anyConfig,
      demo: true,
      request: { tool: 'cross-book-synthesis', bookIds: [book.id] },
    })
    assert.equal(result.truncated, true, '跨书上下文超预算应标记截断')
    assert.equal(result.auditedChars, 24_000, 'auditedChars 是实际送入的字符数')

    const meta = JSON.stringify({
      request: { tool: 'cross-book-synthesis', bookIds: [book.id] },
      label: '《长标题之书》',
      ...labAuditFieldsForMeta(result),
    })
    // IPC 边界不收窄 meta 字符串：zod 校验必须原样放行整段 JSON。
    const parsed = labArtifactArgs.safeParse([{ tool: 'cross-book-synthesis', scope: 'lab:audit', title: '综述', content: '# 报告', meta }])
    assert.equal(parsed.success, true)
    if (parsed.success) assert.equal(parsed.data[0]!.meta, meta)

    saveLabArtifact({ tool: 'cross-book-synthesis', scope: 'lab:audit', title: '综述', content: '# 报告', meta })
    const artifact = getLabArtifact('cross-book-synthesis', 'lab:audit')
    assert.ok(artifact, '存进去的历史要能查回来')
    assert.equal(artifact!.meta, meta, 'meta 原文不得被 DB 层剥字段')
    assert.deepEqual(readLabAuditMeta(artifact!.meta), { truncated: true, auditedChars: 24_000 })
    assert.deepEqual(parseLabAuditMeta(artifact!.meta), { truncated: true, auditedChars: 24_000 })
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('未截断的报告落库不带审计键，回读也是无审计信息', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-lab-audit-'))
  try {
    initDatabase(dir)
    const book = insertBook(
      { title: '短书', author: '', format: 'text', filePath: path.join(dir, 'short.txt') },
      [{ title: '一章', text: '很短。', html: '<p>很短。</p>' }],
    )
    const result = await runLab({
      config: anyConfig,
      demo: true,
      request: { tool: 'cross-book-synthesis', bookIds: [book.id] },
    })
    assert.equal(result.truncated, undefined, '没截断就不该有标记')
    const meta = JSON.stringify({ request: { tool: 'cross-book-synthesis', bookIds: [book.id] }, ...labAuditFieldsForMeta(result) })
    assert.ok(!meta.includes('truncated'), '未截断时 meta 里不出现审计键')
    saveLabArtifact({ tool: 'cross-book-synthesis', scope: 'lab:plain', title: '综述', content: '# 报告', meta })
    const artifact = getLabArtifact('cross-book-synthesis', 'lab:plain')
    assert.deepEqual(readLabAuditMeta(artifact!.meta), {})
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
