/**
 * scripts/shots/*.js 的共享辅助函数（唯一权威副本）。
 *
 * 这些脚本由 electron/main.ts 的 `--exec-file` 读成字符串，直接用
 * `webContents.executeJavaScript()` 注入渲染进程执行（用法见 docs/features/README.md
 * 「重新生成」）。渲染进程里既拿不到仓库路径，也不能 require/import 本地文件，
 * 所以做不到真正的模块共享：**各脚本把下面这段代码逐字内联**在
 * SHOT_HELPER_BEGIN / SHOT_HELPER_END 之间，由 tests/shots-helpers.test.ts 断言一致，
 * 防止又退回到各写一套 `element?.click()` 的静默假成功。
 *
 * 契约：步骤失败一律变成真实异常（must → throw），这样 main.ts 的 catch 会
 * 打印 `[screenshot] failed`、以 exit 1 退出、且**不写截图**——调用方无法忽略。
 */

export const SHOT_HELPER_BEGIN = '// --- shots helper begin（唯一副本：scripts/shots/_helpers.js）---'
export const SHOT_HELPER_END = '// --- shots helper end ---'

export const SHOT_HELPERS = `const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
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
}`
