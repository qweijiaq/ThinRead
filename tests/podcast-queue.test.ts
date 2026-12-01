import assert from 'node:assert/strict'
import test from 'node:test'

import {
  podcastSegments,
  regeneratePodcastSegment,
  runBookPodcastQueue,
  type PodcastQueueDeps,
  type PodcastQueueEvent,
} from '../electron/ai/lab.js'

/**
 * 升级项二「整本书播客化」的任务队列状态机（`runBookPodcastQueue`）：
 * 依赖全部注入（Lab 生成、缓存判断、取消位），这里用确定性假实现覆盖
 * 成功、缓存复用、逐章失败续跑、取消保留已完成集四条主路径。
 */

function fakeEpisodes(count: number): Array<{ chapterId: string; title: string }> {
  return Array.from({ length: count }, (_, index) => ({ chapterId: `c${index + 1}`, title: `第${index + 1}章` }))
}

test('队列按章串行推进，全部成功时逐集记录 done', async () => {
  const generated: string[] = []
  const events: PodcastQueueEvent['phase'][] = []
  const deps: PodcastQueueDeps = {
    hasExisting: () => false,
    generate: async (chapterId) => {
      generated.push(chapterId)
      return { artifactId: `artifact-${chapterId}` }
    },
    isCancelled: () => false,
    onEvent: (event) => events.push(event.phase),
  }
  const outcome = await runBookPodcastQueue(deps, fakeEpisodes(3))
  assert.equal(outcome.cancelled, false)
  assert.deepEqual(generated, ['c1', 'c2', 'c3'])
  assert.deepEqual(
    outcome.results.map((item) => [item.chapterId, item.status, item.artifactId]),
    [
      ['c1', 'done', 'artifact-c1'],
      ['c2', 'done', 'artifact-c2'],
      ['c3', 'done', 'artifact-c3'],
    ],
  )
  assert.deepEqual(events, ['episode-start', 'done', 'episode-start', 'done', 'episode-start', 'done'])
})

test('已有脚本的章节直接复用缓存，不再调模型', async () => {
  const generated: string[] = []
  const deps: PodcastQueueDeps = {
    hasExisting: (chapterId) => chapterId === 'c2',
    generate: async (chapterId) => {
      generated.push(chapterId)
      return { artifactId: `artifact-${chapterId}` }
    },
    isCancelled: () => false,
  }
  const outcome = await runBookPodcastQueue(deps, fakeEpisodes(3))
  assert.deepEqual(generated, ['c1', 'c3'])
  assert.deepEqual(
    outcome.results.map((item) => item.status),
    ['done', 'cached', 'done'],
  )
  assert.equal(outcome.failures.length, 0)
})

test('单集失败记录后续跑后面的章节（逐章失败不废整本）', async () => {
  const deps: PodcastQueueDeps = {
    hasExisting: () => false,
    generate: async (chapterId) => {
      if (chapterId === 'c2') throw new Error('模型没有返回内容')
      return { artifactId: `artifact-${chapterId}` }
    },
    isCancelled: () => false,
  }
  const outcome = await runBookPodcastQueue(deps, fakeEpisodes(4))
  assert.equal(outcome.cancelled, false)
  assert.deepEqual(
    outcome.results.map((item) => item.status),
    ['done', 'failed', 'done', 'done'],
  )
  assert.deepEqual(
    outcome.failures.map((failure) => [failure.chapterId, failure.message]),
    [['c2', '模型没有返回内容']],
  )
})

test('取消 = 停止后续章节，已完成集保留', async () => {
  const generated: string[] = []
  let cancelAfter = 0
  const deps: PodcastQueueDeps = {
    hasExisting: () => false,
    generate: async (chapterId) => {
      generated.push(chapterId)
      cancelAfter += 1
      return { artifactId: `artifact-${chapterId}` }
    },
    isCancelled: () => cancelAfter >= 2,
  }
  const outcome = await runBookPodcastQueue(deps, fakeEpisodes(5))
  assert.equal(outcome.cancelled, true)
  assert.deepEqual(generated, ['c1', 'c2'])
  assert.equal(outcome.results.length, 2)
  assert.ok(outcome.results.every((item) => item.status === 'done'))
  assert.equal(outcome.failures.length, 0)
})

test('取消导致在途章节中止时不算该集失败', async () => {
  let cancelled = false
  const deps: PodcastQueueDeps = {
    hasExisting: () => false,
    generate: async (chapterId) => {
      if (chapterId === 'c2') {
        cancelled = true
        throw new Error('This operation was aborted')
      }
      return { artifactId: `artifact-${chapterId}` }
    },
    isCancelled: () => cancelled,
  }
  const outcome = await runBookPodcastQueue(deps, fakeEpisodes(4))
  assert.equal(outcome.cancelled, true)
  assert.deepEqual(
    outcome.results.map((item) => item.chapterId),
    ['c1'],
  )
  assert.equal(outcome.failures.length, 0)
})

test('podcastSegments 解析 A/B 对白并按句切分、跳过非对白行', () => {
  const segments = podcastSegments(
    [
      '# 开场',
      'A：欢迎来到页边。今天我们聊专注。',
      'B：谢谢。',
      'B：专注不是意志力，',
      '而是环境设计。',
      '（笑）',
      'Shownotes：本期没有参考链接',
    ].join('\n'),
  )
  assert.deepEqual(
    segments.map((segment) => [segment.speaker, segment.text]),
    [
      ['A', '欢迎来到页边。'],
      ['A', '今天我们聊专注。'],
      ['B', '谢谢。'],
      ['B', '专注不是意志力，而是环境设计。'],
    ],
  )
})

test('podcastSegments 把超长轮次切成可合成的句子（单段上限内）', () => {
  const long = `A：${'很长的句子。'.repeat(500)}`
  const segments = podcastSegments(long)
  assert.ok(segments.length > 1)
  for (const segment of segments) assert.ok(segment.text.length <= 1_800)
  assert.equal(segments.map((segment) => segment.text).join(''), '很长的句子。'.repeat(500))
})

test('段级重做（demo）只返回该说话人的一行台词', async () => {
  const line = await regeneratePodcastSegment({
    config: { provider: 'demo', baseUrl: '', model: 'demo-model', apiKey: null },
    demo: true,
    chapterId: '00000000-0000-4000-8000-000000000000',
    speaker: 'B',
    current: 'B：原来的说法。',
    before: ['A：为什么环境比决心重要？'],
    after: ['A：那边界在哪里？'],
  })
  assert.match(line, /^B：/)
  assert.equal(line.includes('\n'), false)
})
