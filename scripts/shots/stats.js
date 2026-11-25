// --- shots helper begin（唯一副本：scripts/shots/_helpers.js）---
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const q = (selector) => document.querySelector(selector)
const qa = (selector) => Array.from(document.querySelectorAll(selector))
const textOf = (element) => ((element && element.textContent) || '').trim()
/** 截图过程中收集到的提示条文本：失败提示直接抛异常，普通提示随结果返回便于排查。 */
const notices = []
/**
 * 会被清场的提示条/横幅选择器。集中在这里维护：它们与渲染层 JSX 的 className 强耦合，
 * 散成各脚本里的字符串时，组件类名一改就只剩静默失效（脚本不报错、截图照样「成功」）。
 * 不要再往里加渲染层根本不存在的类名：原来的 .update-banner 就是死选择器
 * （全仓只有 .inline-notice 与 .toast），留着只会让人误以为横幅也被处理了。
 */
const OVERLAY_SELECTORS = '.inline-notice,.toast'
/** 在 scope 下的 button 里按文案找目标；zh/en 文案都传进来，避免绑定单一语言。 */
const findButton = (scope, texts) => {
  const wanted = texts.map((item) => item.toLowerCase())
  return qa(scope + ' button').find((button) => wanted.indexOf(textOf(button).toLowerCase()) !== -1) || null
}
/** 轮询等待条件成立；超时返回 null（是否致命由调用方决定），DOM 重渲染期间抛错就重试。 */
const waitFor = async (check, timeout, interval) => {
  const deadline = Date.now() + (timeout || 6000)
  while (Date.now() < deadline) {
    try {
      const value = check()
      if (value) return value
    } catch (error) {
      // 页面正在重渲染，忽略这一次继续等。
    }
    await sleep(interval || 100)
  }
  return null
}
/**
 * 点击并显式断言。元素不存在 / disabled / aria-disabled 时返回
 * { ok: false, step, hint }，绝不静默跳过；成功返回 { ok: true, step }。
 */
const assertAndClick = (step, target, hint) => {
  const element = typeof target === 'function' ? target() : typeof target === 'string' ? q(target) : target
  if (!element) return { ok: false, step: step, hint: hint || '元素未找到' }
  if (element.disabled || element.getAttribute('aria-disabled') === 'true') {
    return { ok: false, step: step, hint: (hint || '目标按钮') + ' 处于 disabled 状态（不可点击）' }
  }
  element.click()
  return { ok: true, step: step, element: element }
}
/** 把 assertAndClick 的结果变成真实异常：main.ts 会 exit 1 且不写截图。 */
const must = (result) => {
  if (!result || !result.ok) {
    const step = (result && result.step) || 'unknown'
    const hint = (result && result.hint) || '未知失败'
    throw new Error('[shots] ' + step + ' 失败：' + hint)
  }
  return result
}
/** 提示条里出现这些词说明页面已经坏了（成书报错、模型调用失败…）。 */
const FAILURE_NOTICE = /失败|错误|出错|异常|无法|error|failed|exception/i
/**
 * 清掉提示条/横幅，避免它们进截图。和旧实现的两点区别：
 * 1. 只隐藏（display:none !important），不再 element.remove()：这些节点由渲染层 React 托管，
 *    绕过 Fiber 直接摘除后，状态再变时 React 会对已移除的节点执行 removeChild，
 *    抛 NotFoundError 把截图页拍成白屏。
 * 2. 不再无条件当成功：失败类提示正是「页面已经坏了」的证据，命中关键字直接抛异常，
 *    绝不把报错页洗成一张干净的成功截图。
 */
const clearOverlays = () => {
  const texts = []
  qa(OVERLAY_SELECTORS).forEach((element) => {
    const text = textOf(element)
    if (text) {
      texts.push(text)
      notices.push(text)
    }
    if (text && FAILURE_NOTICE.test(text)) {
      throw new Error('[shots] 页面出现失败提示，拒绝截图：' + text.slice(0, 200))
    }
    if (element.dataset && element.dataset.shotHidden === '1') return
    if (element.dataset) element.dataset.shotHidden = '1'
    element.style.setProperty('display', 'none', 'important')
  })
  return texts
}
/**
 * 第一次隐藏后页面可能因为状态更新重渲染出新的提示条，所以「隐藏 → 等一拍 → 再隐藏」。
 * 原来这段顺序在各截图脚本里逐字重复三行，且等待时长各写各的；收拢成一个带名字的调用。
 */
const clearOverlaysTwice = async (ms) => {
  clearOverlays()
  await sleep(ms || 400)
  clearOverlays()
}
/** 打开书架里第一本真实书籍：跳过加载中的骨架卡片（.sk-book-card），并确认进入阅读页。 */
const openFirstBook = async (timeout) => {
  const card = await waitFor(() => q('.book-card:not(.sk-book-card)'), timeout || 8000)
  must(assertAndClick('open-book', card, '书架上没有已加载的书籍卡片（.book-card:not(.sk-book-card)）'))
  const head = await waitFor(() => q('.chapter-head'), timeout || 8000)
  must({ ok: Boolean(head), step: 'open-book', hint: '点击书籍后 8s 内没有出现阅读页（.chapter-head）' })
  return card
}
// --- shots helper end ---

/**
 * 阅读统计页截图：等书架头部 → 注入演示数据 → 打开「阅读统计」→ 清提示条。
 *
 * 数据契约必须与 src/lib/reading-stats.ts 保持一致（那边是私有常量，注入脚本拿不到，只能复制）：
 * - `STORAGE_KEY` 必须等于该文件的 STORAGE_KEY（'reading-notes-reading-stats'）；
 * - `StoredStats` 形状是 { total: number(>0), days: Record<'YYYY-MM-DD', number(>0)>, books: Record<string, number> }，
 *   日期键还要匹配 /^\d{4}-\d{2}-\d{2}$/，否则 load() 会当成无效缓存整条丢掉（脚本却仍报「成功」）。
 * 改那边的键名或 schema 时记得同步这里。
 */
const STATS_STORAGE_KEY = 'reading-notes-reading-stats'
/** 演示窗口：最近 45 天（约一个半月的热力图）。 */
const DEMO_WINDOW_DAYS = 45
/** 每个有阅读的日子 15~35 分钟（秒）：900 + 0~1199。 */
const DEMO_SECONDS_BASE = 900
const DEMO_SECONDS_SPREAD = 1200
/** 两本演示书的占比（合计 1）。ID 是合成的，统计页会原样显示这两个键。 */
const DEMO_BOOKS = [
  { id: 'demo-book', share: 0.62 },
  { id: 'demo-2', share: 0.38 },
]

;(async () => {
  const steps = []
  try {
    const headReady = await waitFor(() => q('.library-head-actions'), 10000)
    must({ ok: Boolean(headReady), step: 'wait-library', hint: '10s 内书架头部没有渲染（.library-head-actions）' })
    steps.push('wait-library')

    /** 与 reading-stats.ts 的 dateKey() 同口径的本地日期键。 */
    const dayKey = (date) =>
      date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')

    // 演示数据按「日历日」生成，而不是按「距今天数」取模：
    // 旧实现 `index % 7 === 3` 跳过的位置会随运行日期漂移，同一份文档今天截图和明天截图形态不同。
    // 现在固定跳过周末，每本有阅读的日子再由日期本身派生秒数，跨天重跑结果一致。
    const demoDays = {}
    let demoTotal = 0
    const today = new Date()
    for (let offset = 0; offset < DEMO_WINDOW_DAYS; offset += 1) {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset)
      const weekday = date.getDay()
      if (weekday === 0 || weekday === 6) continue
      // 由年月日派生一个稳定的小整数，避免 Math.random() 让每次截图都不一样。
      const seed = date.getFullYear() * 372 + (date.getMonth() + 1) * 31 + date.getDate()
      const value = DEMO_SECONDS_BASE + ((seed * 37) % DEMO_SECONDS_SPREAD)
      demoDays[dayKey(date)] = value
      demoTotal += value
    }
    const demoBooks = {}
    DEMO_BOOKS.forEach((book) => {
      demoBooks[book.id] = Math.round(demoTotal * book.share)
    })

    const readStats = () => {
      try {
        return JSON.parse(localStorage.getItem(STATS_STORAGE_KEY) || 'null')
      } catch (error) {
        return null
      }
    }
    // load → merge → save：已有数据（真实 profile）优先保留，绝不整块覆盖。
    const writeStats = () => {
      const stored = readStats() || {}
      const days = Object.assign({}, demoDays, stored.days || {})
      const books = Object.assign({}, demoBooks, stored.books || {})
      const summed = Object.keys(days).reduce((sum, key) => sum + days[key], 0)
      const total = Math.max(Number(stored.total) || 0, summed)
      localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify({ total: total, days: days, books: books }))
      return total
    }
    // 启动时会用数据库快照 hydrate 缓存，可能把刚写的值冲掉：写 → 回读校验 → 必要时重试。
    let applied = 0
    for (let attempt = 0; attempt < 5 && applied === 0; attempt += 1) {
      const expected = writeStats()
      const stored = await waitFor(() => {
        const current = readStats()
        return current && Number(current.total) === expected ? current : null
      }, 400, 100)
      if (stored) applied = Number(stored.total)
    }
    must({ ok: applied > 0, step: 'seed-stats', hint: '5 次重试后统计缓存仍被 hydrate 覆盖（读不到写入的 total）' })
    steps.push('seed-stats')

    const statsButton = await waitFor(() => findButton('.library-head-actions', ['阅读统计', 'Reading stats']), 8000)
    must(assertAndClick('open-stats', statsButton, '书架头部没有「阅读统计」按钮（.library-head-actions）'))
    steps.push('open-stats')

    const view = await waitFor(() => q('.stats-view'), 15000)
    must({ ok: Boolean(view), step: 'open-stats', hint: '15s 内没有出现阅读统计页（.stats-view）' })

    clearOverlays()
    return { ok: true, notices: notices, steps: steps, total: applied, days: Object.keys(demoDays).length }
  } catch (error) {
    // 已完成的步骤是排障的关键：main.ts 只打印异常本身，这里把进度补进消息里。
    throw new Error('[shots] stats 在已完成 [' + steps.join(' → ') + '] 之后失败：' + (error && error.message ? error.message : error))
  }
})()
