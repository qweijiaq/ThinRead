// --- shots helper begin（唯一副本：scripts/shots/_helpers.js）---
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const q = (selector) => document.querySelector(selector)
const qa = (selector) => Array.from(document.querySelectorAll(selector))
const textOf = (element) => ((element && element.textContent) || '').trim()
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
/** 清掉提示条/横幅，避免它们进截图。 */
const clearOverlays = () => {
  qa('.inline-notice,.toast,.update-banner').forEach((element) => element.remove())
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

  // TopBar 入口文案是 t('AI 工具')（title 才是「AI 工作台」），旧脚本找的「工作台」并不存在。
  const labButton = await waitFor(() => findButton('.topbar-nav', ['AI 工具', 'AI tools', 'AI 工作台', 'AI lab']), 8000)
  must(assertAndClick('open-lab', labButton, 'TopBar 没有「AI 工具」入口（.topbar-nav）'))
  steps.push('open-lab')

  const railButton = await waitFor(() => findButton('.lab-rail', ['双人播客', 'Two-host podcast']), 8000)
  must(assertAndClick('select-tool', railButton, '工作台侧栏没有「双人播客」工具（.lab-rail）'))
  steps.push('select-tool')

  const runButton = await waitFor(() => findButton('.lab-run-row', ['运行', 'Run']), 8000)
  must(assertAndClick('run-tool', runButton, '工具面板没有「运行」按钮（.lab-run-row）'))
  steps.push('run-tool')

  // 先确认进入「生成中」，再等回到可点状态 —— 不能靠固定 sleep 猜。
  await waitFor(() => findButton('.lab-run-row', ['生成中…', 'Generating…']), 2000)
  const finished = await waitFor(() => {
    const button = findButton('.lab-run-row', ['运行', 'Run'])
    return button && !button.disabled ? button : null
  }, 30000)
  must({ ok: Boolean(finished), step: 'run-tool', hint: '30s 内任务没有结束（运行按钮一直 disabled）' })

  clearOverlays()
  return { ok: true, steps: steps }
})()
