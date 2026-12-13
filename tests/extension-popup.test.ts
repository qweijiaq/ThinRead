import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

/**
 * 扩展 popup 是一段 classic script（`<script src="popup.js">`，无 module），没有构建期类型检查，
 * 也没有 DOM 测试环境。这里用最小假 DOM 把它跑起来，锁住几条曾经会静默失败的行为：
 * 1) init() 还没拿到 tab 时三个按钮必须是 disabled（否则点下去读 null.url 抛 TypeError）；
 * 2) 连点「收录整页」只能发出一次 thinread:// 深链（否则本地重复建书）；
 * 3) 「复制收录链接」必须每次重新拼链接：有选区带 selection，绝不复用上一次失败尝试的旧链接；
 * 4) 收录走弹窗内跳转（新标签页数为 0），只有用户显式点兜底按钮才退回 chrome.tabs.create。
 */

const popupSource = fs.readFileSync(path.join(process.cwd(), 'browser-extension', 'popup.js'), 'utf8')
const popupHtml = fs.readFileSync(path.join(process.cwd(), 'browser-extension', 'popup.html'), 'utf8')
const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'browser-extension', 'manifest.json'), 'utf8'))

interface FakeElement {
  id: string
  disabled: boolean
  hidden: boolean
  textContent: string
  title: string
  href: string
  target: string
  rel: string
  classes: Set<string>
  classList: { toggle: (name: string, force?: boolean) => void }
  handlers: Map<string, (event: unknown) => unknown>
  addEventListener: (type: string, handler: (event: unknown) => unknown) => void
  click: () => void
}

/** 记录 anchor.click() 的假 <a>：popup 用它做弹窗内 thinread:// 跳转。 */
function makeAnchor(record: { href: string; target: string }[]): FakeElement {
  const anchor: FakeElement = {
    ...makeElement('protocol-anchor'),
    click() {
      record.push({ href: anchor.href, target: anchor.target })
    },
  }
  return anchor
}

function makeElement(id: string, initial: { disabled?: boolean; hidden?: boolean } = {}): FakeElement {
  const handlers = new Map<string, (event: unknown) => unknown>()
  const classes = new Set<string>()
  return {
    id,
    disabled: initial.disabled ?? false,
    hidden: initial.hidden ?? false,
    textContent: '',
    title: '',
    href: '',
    target: '',
    rel: '',
    classes,
    classList: {
      toggle: (name: string, force?: boolean) => {
        const on = force ?? !classes.has(name)
        if (on) classes.add(name)
        else classes.delete(name)
      },
    },
    handlers,
    addEventListener: (type: string, handler: (event: unknown) => unknown) => {
      handlers.set(type, handler)
    },
    click: () => undefined,
  }
}

/** 从 popup.html 里解析出每个带 id 的标签及其初始 disabled / hidden，贴近真实初始状态。 */
function parseElementsFromHtml(): Map<string, FakeElement> {
  const elements = new Map<string, FakeElement>()
  const tagPattern = /<([a-z][a-z0-9]*)\b([^>]*)>/gi
  for (const match of popupHtml.matchAll(tagPattern)) {
    const attrs = match[2] ?? ''
    const id = /\sid="([^"]+)"/.exec(attrs)?.[1]
    if (!id) continue
    elements.set(
      id,
      makeElement(id, {
        disabled: /\sdisabled(\s|>|=|$)/.test(attrs),
        hidden: /\shidden(\s|>|=|$)/.test(attrs),
      }),
    )
  }
  return elements
}

interface HarnessOptions {
  tab?: { id: number; url?: string; title?: string } | null
  selection?: string
  injectedTitle?: string
  queryRejects?: boolean
  createRejects?: boolean
  clipboardRejects?: boolean
  language?: string
}

function runPopup(options: HarnessOptions = {}) {
  const elements = parseElementsFromHtml()
  const anchors: { href: string; target: string }[] = []
  const created: string[] = []
  const copied: string[] = []
  const timers: (() => void)[] = []
  let closed = 0

  const document = {
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tag: string) => (tag === 'a' ? makeAnchor(anchors) : makeElement(`created-${tag}`)),
    body: { appendChild: () => undefined },
    documentElement: { lang: 'zh-CN' },
    title: options.injectedTitle ?? '',
  }

  const chrome = {
    tabs: {
      query: async () => {
        if (options.queryRejects) throw new Error('tabs.query 不可用')
        return options.tab === undefined ? [{ id: 1, url: 'https://example.com/a', title: '示例标题' }] : options.tab ? [options.tab] : []
      },
      create: async ({ url }: { url: string }) => {
        if (options.createRejects) throw new Error('tabs.create 被拒绝')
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
      language: options.language ?? 'zh-CN',
      clipboard: {
        writeText: async (value: string) => {
          if (options.clipboardRejects) throw new Error('剪贴板不可用')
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
    URL,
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
  const runTimers = () => {
    for (const timer of timers.splice(0)) timer()
  }

  return { elements, anchors, created, copied, timers, click, button, runTimers, closed: () => closed }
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

test('没有选区时「收录选中段落」保持禁用并给出原因', async () => {
  const popup = runPopup({ selection: '   ' })
  await flush()
  assert.equal(popup.button('capture-page').disabled, false)
  assert.equal(popup.button('capture-selection').disabled, true)
  // 禁用态必须有可读的原因，而不是只剩一个灰按钮。
  assert.equal(popup.button('selection-hint').hidden, false)
  assert.match(popup.button('selection-hint').textContent, /划选/)
  assert.equal(popup.button('selection-card').hidden, true)
})

test('有选区时展示预览、字数，并把「收录选中段落」的禁用原因收起来', async () => {
  const popup = runPopup({ selection: '  选中的一段文字  ' })
  await flush()
  assert.equal(popup.button('selection-card').hidden, false)
  assert.equal(popup.button('selection-hint').hidden, true)
  assert.equal(popup.button('selection-preview').textContent, '选中的一段文字')
  assert.match(popup.button('selection-count').textContent, /7 字/)
  assert.equal(popup.button('selection-warning').hidden, true)
})

test('选区超出上限时，点击之前就提示会截断', async () => {
  const popup = runPopup({ selection: '字'.repeat(2500) })
  await flush()
  assert.equal(popup.button('selection-warning').hidden, false)
  // 中文每字百分号编码后 9 字节，6000 字节预算只能留 666 字（比 2000 字的字符上限先触发）。
  assert.match(popup.button('selection-warning').textContent, /只收录前 666 字/)
  assert.match(popup.button('selection-count').textContent, /2500 字/)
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

test('连点「收录整页」只发出一次深链，且不开新标签页', async () => {
  const popup = runPopup()
  await flush()
  await Promise.all([popup.click('capture-page'), popup.click('capture-page'), popup.click('capture-page')])
  assert.equal(popup.anchors.length, 1, `重复发出深链：${JSON.stringify(popup.anchors)}`)
  assert.deepEqual(popup.created, [], '主路径必须走弹窗内跳转，不能留下空白孤儿标签页')
  assert.match(popup.anchors[0]!.href, /^thinread:\/\/capture\?/)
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
  assert.equal(popup.anchors.length, 1)
  const link = new URL(popup.anchors[0]!.href)
  assert.equal(link.searchParams.get('title'), '注入标题')
})

test('有选区时「复制收录链接」带 selection 参数并明确告知', async () => {
  const popup = runPopup({ selection: '选中的一段' })
  await flush()
  await popup.click('copy-link')
  assert.equal(popup.copied.length, 1)
  const link = new URL(popup.copied[0]!)
  assert.equal(link.searchParams.get('selection'), '选中的一段')
  assert.match(popup.button('status').textContent, /含选中段落/)
})

test('无选区时「复制收录链接」是整页链接，不带 selection', async () => {
  const popup = runPopup({ selection: '' })
  await flush()
  await popup.click('copy-link')
  assert.equal(popup.copied.length, 1)
  const link = new URL(popup.copied[0]!)
  assert.equal(link.searchParams.get('selection'), null)
  assert.equal(link.searchParams.get('url'), 'https://example.com/a')
  assert.match(popup.button('status').textContent, /整页收录链接/)
})

test('复制链接不复用上一次失败尝试的旧链接，失败兜底复制的才是本次链接', async () => {
  const popup = runPopup({ selection: '选中的一段', createRejects: true })
  await flush()
  // 先发一次「收录整页」（无选区），弹窗内跳转发出深链。
  await popup.click('capture-page')
  const attempted = popup.anchors[0]!.href
  assert.equal(new URL(attempted).searchParams.get('selection'), null)

  // 弹窗还在 → 亮出排查指引与手动兜底。
  popup.runTimers()
  assert.equal(popup.button('retry-tab').hidden, false)
  assert.match(popup.button('status').textContent, /协议未注册/)

  // 兜底走新标签页失败 → 复制的是「这一次尝试」的链接本身。
  await popup.click('retry-tab')
  assert.deepEqual(popup.created, [])
  assert.deepEqual(popup.copied, [attempted])
  assert.equal(popup.button('capture-page').disabled, false, '失败后应放开按钮允许重试')

  // 之后点「复制收录链接」必须重新拼：带选区，而不是复用上面那条整页链接。
  await popup.click('copy-link')
  assert.equal(popup.copied.length, 2)
  assert.notEqual(popup.copied[1], attempted)
  assert.equal(new URL(popup.copied[1]!).searchParams.get('selection'), '选中的一段')
})

test('用户显式点兜底按钮时才退回新标签页，并提示可关掉空白页', async () => {
  const popup = runPopup()
  await flush()
  await popup.click('capture-page')
  assert.deepEqual(popup.created, [])
  popup.runTimers()
  await popup.click('retry-tab')
  assert.equal(popup.created.length, 1)
  assert.match(popup.button('status').textContent, /空白标签页/)
  popup.runTimers()
  assert.equal(popup.closed(), 1, '新标签页路径仍要保留延时关窗，避免连带销毁系统授权框')
})

test('URL 域名高亮、长路径中间截断，完整值留在 title', async () => {
  const popup = runPopup({
    tab: {
      id: 5,
      url: 'https://example.com/a-very-long-path/that-keeps-going/and-going?utm_source=x#frag',
      title: '长链接',
    },
  })
  await flush()
  assert.equal(popup.button('page-host').textContent, 'example.com')
  const shown = popup.button('page-path').textContent
  assert.ok(shown.includes('…'), `路径应该中间截断：${shown}`)
  assert.ok(shown.length <= 26, `截断后仍过长：${shown}`)
  assert.equal(popup.button('page-url').title, 'https://example.com/a-very-long-path/that-keeps-going/and-going?utm_source=x#frag')
})

test('英文浏览器下界面文案切换为英文', async () => {
  const popup = runPopup({ language: 'en-US', selection: '' })
  await flush()
  assert.equal(popup.button('app-title').textContent, 'Save to ThinRead')
  assert.equal(popup.button('capture-page').textContent, 'Save whole page')
  assert.match(popup.button('selection-hint').textContent, /Select text/)
  await popup.click('copy-link')
  assert.match(popup.button('status').textContent, /whole-page capture link/)
})

test('manifest 登记了四个尺寸的图标且文件真实存在、尺寸正确', () => {
  const expected: Record<string, number> = { '16': 16, '32': 32, '48': 48, '128': 128 }
  for (const [size, pixels] of Object.entries(expected)) {
    for (const source of [manifest.icons, manifest.action?.default_icon]) {
      const relative = source?.[size]
      assert.ok(relative, `manifest 缺少 ${size} 图标`)
      const file = path.join(process.cwd(), 'browser-extension', relative)
      assert.ok(fs.existsSync(file), `图标文件不存在：${relative}`)
      const header = fs.readFileSync(file).subarray(0, 24)
      assert.equal(header.subarray(1, 4).toString('ascii'), 'PNG', `${relative} 不是 PNG`)
      assert.equal(header.readUInt32BE(16), pixels, `${relative} 宽度应为 ${pixels}`)
      assert.equal(header.readUInt32BE(20), pixels, `${relative} 高度应为 ${pixels}`)
    }
  }
})
