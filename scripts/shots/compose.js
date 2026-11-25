// --- shots helper begin（唯一副本：scripts/shots/_helpers.js）---
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const q = (selector) => document.querySelector(selector)
const qa = (selector) => Array.from(document.querySelectorAll(selector))
const textOf = (element) => ((element && element.textContent) || '').trim()
/** 截图过程中收集到的提示条文本：失败提示直接抛异常，普通提示随结果返回便于排查。 */
const notices = []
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
  qa('.inline-notice,.toast,.update-banner').forEach((element) => {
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
/** 打开书架里第一本真实书籍：跳过加载中的骨架卡片（.sk-book-card），并确认进入阅读页。 */
const openFirstBook = async (timeout) => {
  const card = await waitFor(() => q('.book-card:not(.sk-book-card)'), timeout || 8000)
  must(assertAndClick('open-book', card, '书架上没有已加载的书籍卡片（.book-card:not(.sk-book-card)）'))
  const head = await waitFor(() => q('.chapter-head'), timeout || 8000)
  must({ ok: Boolean(head), step: 'open-book', hint: '点击书籍后 8s 内没有出现阅读页（.chapter-head）' })
  return card
}
// --- shots helper end ---

;(async () => {
  const steps = []
  await openFirstBook()
  steps.push('open-book')

  const composeButton = await waitFor(() => findButton('.topbar-nav', ['成书', 'Compose']), 8000)
  must(assertAndClick('open-compose', composeButton, 'TopBar 没有「成书」入口（.topbar-nav）'))
  steps.push('open-compose')

  // 成书页是懒挂载的（加载期间文案是「正在加载成书页…」），必须等真实节点出现。
  const head = await waitFor(() => q('.compose-head'), 20000)
  must({ ok: Boolean(head), step: 'open-compose', hint: '20s 内没有出现成书页（.compose-head）' })

  clearOverlays()
  await sleep(400)
  clearOverlays()
  return { ok: true, notices: notices, steps: steps }
})()
