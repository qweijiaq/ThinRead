import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { closeDatabase, initDatabase, listBackgroundTasks } from '../electron/db.js'
import { dismissAiJob, listAiJobs, patchAiJob, publishAiJob } from '../electron/ai/jobs.js'

test('AI job snapshots mirror into durable tasks and can be dismissed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-ai-jobs-'))
  try {
    initDatabase(dir)
    publishAiJob(null, {
      id: 'ai-notes:c1',
      kind: 'notes',
      chapterId: 'c1',
      bookId: 'b1',
      title: '第一章',
      status: 'running',
      detail: '准备中',
      done: 0,
      total: 0,
      updatedAt: new Date().toISOString(),
    })
    assert.equal(listAiJobs().length, 1)
    const running = listBackgroundTasks().find((task) => task.id === 'ai-notes:c1')
    assert.equal(running?.status, 'running')
    assert.equal(running?.targets[0]?.id, 'c1')

    patchAiJob(null, 'ai-notes:c1', { status: 'done', detail: '完成', done: 1, total: 1 })
    const done = listBackgroundTasks().find((task) => task.id === 'ai-notes:c1')
    assert.equal(done?.status, 'done')

    assert.equal(dismissAiJob('ai-notes:c1'), true)
    assert.equal(listAiJobs().length, 0)

    publishAiJob(null, {
      id: 'ai-format:c2',
      kind: 'format',
      chapterId: 'c2',
      bookId: 'b1',
      title: '第二章',
      status: 'running',
      detail: '正在排版',
      done: 0,
      total: 1,
      formatOptions: { skipReferences: true },
      updatedAt: new Date().toISOString(),
    })
    assert.equal(dismissAiJob('ai-format:c2'), false)
    const format = listBackgroundTasks().find((task) => task.id === 'ai-format:c2')
    assert.deepEqual(format?.meta?.formatOptions, { skipReferences: true })
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * 没有 `chapterId` 的任务（成稿，以及以后会有的整本书级翻译/排版）以前会在
 * `persistAiJobState` 里早退：既不写 `background_tasks`，也不出现在任务中心，
 * 重启后同样恢复不出来，而调用方拿不到任何提示——属于静默丢数据。
 * 现在 target 回退到书本身，落盘行为与单章任务一致。
 */
test('无章节归属的任务照样落盘，target 回退到书本身', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-ai-jobs-book-'))
  try {
    initDatabase(dir)
    publishAiJob(null, {
      id: 'ai-translate:b1',
      kind: 'translate',
      chapterId: '',
      bookId: 'b1',
      title: '测试书',
      status: 'running',
      detail: '准备翻译',
      done: 0,
      total: 3,
      updatedAt: new Date().toISOString(),
    })
    const running = listBackgroundTasks().find((task) => task.id === 'ai-translate:b1')
    assert.equal(running?.status, 'running')
    assert.deepEqual(running?.targets, [{ id: 'b1', title: '测试书' }])
    // 真实总量（不止 target 个数）要如实落盘，任务中心否则会显示 0/1。
    assert.equal(running?.total, 3)

    patchAiJob(null, 'ai-translate:b1', { status: 'error', error: '模型没有返回内容' })
    const failed = listBackgroundTasks().find((task) => task.id === 'ai-translate:b1')
    assert.equal(failed?.status, 'error')
    assert.deepEqual(
      failed?.failures.map((failure) => [failure.chapterId, failure.message]),
      [['', '模型没有返回内容']],
    )

    // 成稿仍然是书级任务：target 是书本身，选项进 meta（合并两条分支后不能丢）。
    publishAiJob(null, {
      id: 'ai-compose:b1',
      kind: 'compose',
      chapterId: '',
      bookId: 'b1',
      title: '测试书',
      status: 'running',
      detail: '正在生成成稿',
      done: 2,
      total: 5,
      composeOptions: { length: 'full', voice: 'sharp' },
      updatedAt: new Date().toISOString(),
    })
    const compose = listBackgroundTasks().find((task) => task.id === 'ai-compose:b1')
    assert.deepEqual(compose?.targets, [{ id: 'b1', title: '测试书' }])
    assert.equal(compose?.done, 2)
    assert.equal(compose?.total, 5)
    assert.deepEqual(compose?.meta?.composeOptions, { length: 'full', voice: 'sharp' })
    assert.equal(compose?.meta?.detail, '正在生成成稿')
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
