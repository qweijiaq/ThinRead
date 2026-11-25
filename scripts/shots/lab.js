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
 * AI 工作台截图：书架 → TopBar「AI 工具」→ 侧栏「双人播客」→ 运行 → 等任务结束 → 清提示条。
 * 界面文案集中在 LAB_SHOTS：都是 i18n key 的中英两版（见 src/lib/locales/en.json），
 * 文案调整时只改这一处；作用域也一并写死，避免全局 button 文本匹配撞到同名按钮。
 */
const LAB_SHOTS = {
  entry: { scope: '.topbar-nav', texts: ['AI 工具', 'AI tools', 'AI 工作台', 'AI lab'] },
  tool: { scope: '.lab-rail', texts: ['双人播客', 'Two-host podcast'] },
  run: { scope: '.lab-run-row', texts: ['运行', 'Run'] },
  running: { scope: '.lab-run-row', texts: ['生成中…', 'Generating…'] },
}

;(async () => {
  const steps = []
  try {
    await openFirstBook()
    steps.push('open-book')

    // TopBar 入口文案是 t('AI 工具')（title 才是「AI 工作台」），旧脚本找的「工作台」并不存在。
    const labButton = await waitFor(() => findButton(LAB_SHOTS.entry.scope, LAB_SHOTS.entry.texts), 8000)
    must(assertAndClick('open-lab', labButton, 'TopBar 没有「AI 工具」入口（.topbar-nav）'))
    steps.push('open-lab')

    const railButton = await waitFor(() => findButton(LAB_SHOTS.tool.scope, LAB_SHOTS.tool.texts), 8000)
    must(assertAndClick('select-tool', railButton, '工作台侧栏没有「双人播客」工具（.lab-rail）'))
    steps.push('select-tool')

    const runButton = await waitFor(() => findButton(LAB_SHOTS.run.scope, LAB_SHOTS.run.texts), 8000)
    must(assertAndClick('run-tool', runButton, '工具面板没有「运行」按钮（.lab-run-row）'))
    steps.push('run-tool')

    // 先确认进入「生成中」，再等回到可点状态 —— 不能靠固定 sleep 猜。
    await waitFor(() => findButton(LAB_SHOTS.running.scope, LAB_SHOTS.running.texts), 2000)
    const finished = await waitFor(() => {
      const button = findButton(LAB_SHOTS.run.scope, LAB_SHOTS.run.texts)
      return button && !button.disabled ? button : null
    }, 30000)
    must({ ok: Boolean(finished), step: 'run-tool', hint: '30s 内任务没有结束（运行按钮一直 disabled）' })

    clearOverlays()
    return { ok: true, notices: notices, steps: steps }
  } catch (error) {
    // 已完成的步骤是排障的关键：main.ts 只打印异常本身，这里把进度补进消息里。
    throw new Error('[shots] lab 在已完成 [' + steps.join(' → ') + '] 之后失败：' + (error && error.message ? error.message : error))
  }
})()
