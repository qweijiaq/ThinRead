import assert from 'node:assert/strict'
import test from 'node:test'

import { createLimiter } from '../electron/ai/limiter.js'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('limiter never runs more than the configured number of tasks', async () => {
  const limiter = createLimiter(2)
  let active = 0
  let maxActive = 0
  const finished: number[] = []

  await Promise.all(
    Array.from({ length: 7 }, (_, index) =>
      (async () => {
        const release = await limiter.acquire()
        active += 1
        maxActive = Math.max(maxActive, active)
        await delay(5)
        active -= 1
        finished.push(index)
        release()
      })(),
    ),
  )

  assert.ok(maxActive <= 2, `max concurrency was ${maxActive}`)
  assert.equal(finished.length, 7)
  assert.equal(limiter.active(), 0)
})

test('release is idempotent and wakes the next waiter', async () => {
  const limiter = createLimiter(1)
  const release = await limiter.acquire()
  let nextStarted = false
  const next = limiter.acquire().then((releaseNext) => {
    nextStarted = true
    releaseNext()
  })
  assert.equal(nextStarted, false)
  release()
  release()
  await next
  assert.equal(nextStarted, true)
  assert.equal(limiter.active(), 0)
})

test('非法并发上限被钳制到安全区间', async () => {
  // NaN：`activeCount < max` 恒 false，所有请求永久排队 —— AI 链路会直接挂死。
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -3]) {
    const limiter = createLimiter(bad)
    const releases = await Promise.all([1, 2, 3, 4, 5, 6].map(() => limiter.acquire()))
    // 钳到默认 6：6 个都能立刻进；若被当成 Infinity 则 active 也会是 6，
    // 区别在于第 7 个 —— 默认档下它必须排队。
    assert.equal(limiter.active(), 6, `limit=${bad} 时前 6 个应直接进入`)
    let seventh = false
    const pending = limiter.acquire().then((release) => {
      seventh = true
      return release
    })
    await delay(5)
    assert.equal(seventh, false, `limit=${bad} 时第 7 个不该直接通过（等于没限流）`)
    releases.forEach((release) => release())
    ;(await pending)()
  }
})

test('排队中被取消的请求不会泄漏并发位', async () => {
  const limiter = createLimiter(1)
  const release = await limiter.acquire()

  const controller = new AbortController()
  const cancelled = limiter.acquire(controller.signal)
  cancelled.catch(() => undefined)
  await delay(2)
  controller.abort()
  await assert.rejects(cancelled)

  // 取消的那位必须从队列里摘掉，否则它会白占一个位置。
  release()
  assert.equal(limiter.active(), 0)
  const again = await limiter.acquire()
  assert.equal(limiter.active(), 1)
  again()
  assert.equal(limiter.active(), 0)
})
