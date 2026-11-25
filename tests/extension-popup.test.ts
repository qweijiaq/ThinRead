import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

/**
 * 扩展 popup 是一段 classic script（`<script src="popup.js">`，无 module），没有构建期类型检查，
 * 也没有 DOM 测试环境。这里用最小假 DOM 把它跑起来，锁住两条曾经会静默失败的行为：
 * 1) init() 还没拿到 tab 时三个按钮必须是 disabled（否则点下去读 null.url 抛 TypeError）；
 * 2) 连点「收录整页」只能发出一次 thinread:// 深链（否则本地重复建书）。
 */

const popupSource = fs.readFileSync(path.join(process.cwd(), 'browser-extension', 'popup.js'), 'utf8')
const popupHtml = fs.readFileSync(path.join(process.cwd(), 'browser-extension', 'popup.html'), 'utf8')

interface FakeElement {
  id: string
  disabled: boolean
  textContent: string
  title: string
  classList: { toggle: (name: string, force?: boolean) => void }
  handlers: Map<string, (event: unknown) => unknown>
  addEventListener: (type: string, handler: (event: unknown) => unknown) => void
}

function makeElement(id: string): FakeElement {
  const handlers = new Map<string, (event: unknown) => unknown>()
  return {
    id,
    disabled: false,
    textContent: '',
    title: '',
    classList: { toggle: () => undefined },
    handlers,
    addEventListener: (type: string, handler: (event: unknown) => unknown) => {
      handlers.set(type, handler)
    },
  }
}

interface HarnessOptions {
  tab?: { id: number; url?: string; title?: string } | null
  selection?: string
  injectedTitle?: string
  queryRejects?: boolean
}

function runPopup(options: HarnessOptions = {}) {
  const ids = ['page-title', 'page-url', 'status', 'capture-page', 'capture-selection', 'copy-link']
  const elements = new Map(ids.map((id) => [id, makeElement(id)]))
  const created: string[] = []
  const copied: string[] = []
  const timers: (() => void)[] = []
  let closed = 0

  const document = {
    getElementById: (id: string) => elements.get(id) ?? null,
    title: options.injectedTitle ?? '',
  }

  const chrome = {
    tabs: {
      query: async () => {
        if (options.queryRejects) throw new Error('tabs.query 不可用')
        return options.tab === undefined ? [{ id: 1, url: 'https://example.com/a', title: '示例标题' }] : options.tab ? [options.tab] : []
      },
      create: async ({ url }: { url: string }) => {
        created.push(url)
        return { id: 2 }
      },
    },
    scripting: {
      executeScript: async () => [
        { result: { selection: options.selection ?? '', title: options.injectedTitle ?? '' } },
      ],
    },
  }

  const context = {
    document,
    chrome,
    navigator: {
      clipboard: {
        writeText: async (value: string) => {
          copied.push(value)
        },
      },
    },
    window: {
      getSelection: () => ({ toString: () => options.selection ?? '' }),
      setTimeout: (handler: () => void) => {
        timers.push(handler)
        return timers.length
      },
      close: () => {
        closed += 1
      },
    },
    URLSearchParams,
    encodeURIComponent,
    console,
  }

  vm.createContext(context)
  vm.runInContext(popupSource, context, { filename: 'browser-extension/popup.js' })

  const button = (id: string) => {
    const element = elements.get(id)
    assert.ok(element, `缺少 #${id}`)
    return element
  }
  const click = async (id: string) => {
    const handler = button(id).handlers.get('click')
    assert.ok(handler, `#${id} 没有绑定 click`)
    await handler({})
  }

  return { elements, created, copied, timers, click, button, closed: () => closed }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

test('popup.html 的三个收录入口默认都是 disabled', () => {
  for (const id of ['capture-page', 'capture-selection', 'copy-link']) {
    const match = new RegExp(`<button id="${id}"[^>]*>`).exec(popupHtml)
    assert.ok(match, `找不到 #${id} 的 button 标签`)
    assert.match(match[0], /\sdisabled(\s|>)/, `#${id} 缺少默认 disabled`)
  }
})

test('init() 解析出活动标签页后才放开「收录整页」和「复制链接」', async () => {
  const popup = runPopup({ selection: '选中一段' })
  await flush()
  assert.equal(popup.button('capture-page').disabled, false)
  assert.equal(popup.button('copy-link').disabled, false)
  assert.equal(popup.button('capture-selection').disabled, false, '有选区时应启用「收录选中段落」')
  assert.equal(popup.button('page-title').textContent, '示例标题')
})

test('没有选区时「收录选中段落」保持禁用', async () => {
  const popup = runPopup({ selection: '   ' })
  await flush()
  assert.equal(popup.button('capture-page').disabled, false)
  assert.equal(popup.button('capture-selection').disabled, true)
})

test('当前标签页不是网页时三个入口全部禁用，点击也不会抛错', async () => {
  const popup = runPopup({ tab: { id: 3, url: 'chrome://settings' } })
  await flush()
  for (const id of ['capture-page', 'capture-selection', 'copy-link']) {
    assert.equal(popup.button(id).disabled, true, `#${id} 应该保持禁用`)
  }
  // 禁用状态下的点击在真实浏览器里不会派发；直接调用处理函数也必须走「读不到页面」分支而不是崩。
  await popup.click('capture-page')
  assert.deepEqual(popup.created, [])
  assert.match(popup.button('status').textContent, /还没有读到当前页面/)
})

test('连点「收录整页」只发出一次深链', async () => {
  const popup = runPopup()
  await flush()
  await Promise.all([popup.click('capture-page'), popup.click('capture-page'), popup.click('capture-page')])
  assert.equal(popup.created.length, 1, `重复发出深链：${JSON.stringify(popup.created)}`)
})

test('tabs.query 抛错时保持禁用并写状态', async () => {
  const popup = runPopup({ queryRejects: true })
  await flush()
  assert.equal(popup.button('capture-page').disabled, true)
  assert.match(popup.button('status').textContent, /读取当前页面失败/)
})

test('读不到 tab.title 时用注入的 document.title 兜底', async () => {
  const popup = runPopup({
    tab: { id: 4, url: 'https://example.org/p', title: '' },
    injectedTitle: '注入标题',
  })
  await flush()
  await popup.click('capture-page')
  assert.equal(popup.created.length, 1)
  const link = new URL(popup.created[0]!)
  assert.equal(link.searchParams.get('title'), '注入标题')
})
