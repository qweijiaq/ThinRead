import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

/**
 * scripts/shots/*.js 是「注入渲染进程执行的字符串脚本」（electron/main.ts 的 --exec-file），
 * 无法 require/import 共享模块，所以 helper 代码被逐字内联在每个脚本里。
 * 这里守住两件事：
 *  1. 各脚本内联的 helper 与 scripts/shots/_helpers.js 完全一致（否则修一处漏一处）；
 *  2. 不再出现 `?.click()` 这类「找不到就静默跳过、仍返回 {ok:true}」的写法。
 */
const scriptsDir = path.join(process.cwd(), 'scripts', 'shots')
const BEGIN = '// --- shots helper begin（唯一副本：scripts/shots/_helpers.js）---'
const END = '// --- shots helper end ---'

function readText(file: string): string {
  return fs.readFileSync(path.join(scriptsDir, file), 'utf8')
}

function extractBlock(text: string, file: string): string {
  const start = text.indexOf(BEGIN)
  const end = text.indexOf(END)
  assert.ok(start !== -1 && end > start, `${file} 缺少 helper 起始/结束标记`)
  return text.slice(start + BEGIN.length + 1, end - 1)
}

const shotFiles = fs
  .readdirSync(scriptsDir)
  .filter((name) => name.endsWith('.js') && name !== '_helpers.js')
  .sort()

test('shots 脚本清单非空，且都内联了同一份 helper', () => {
  assert.ok(shotFiles.length >= 6, `预期至少 6 个截图脚本，实际 ${shotFiles.length}`)
  const blocks = shotFiles.map((file) => extractBlock(readText(file), file))
  for (let index = 1; index < blocks.length; index += 1) {
    assert.equal(blocks[index], blocks[0], `${shotFiles[index]} 的 helper 与 ${shotFiles[0]} 不一致`)
  }
  assert.ok(blocks[0]!.includes('assertAndClick'), 'helper 里必须提供 assertAndClick')
})

test('scripts/shots/_helpers.js 与各脚本内联的 helper 一致', () => {
  const helpers = readText('_helpers.js')
  const block = extractBlock(readText(shotFiles[0]!), shotFiles[0]!)
  assert.ok(
    helpers.includes(block),
    '_helpers.js 里的 SHOT_HELPERS 与脚本内联的代码块不一致（改一处要同步另一处）',
  )
})

test('shots 脚本不再用 ?.click() 静默跳过失败步骤', () => {
  for (const file of shotFiles) {
    const text = readText(file)
    assert.ok(!text.includes('?.click('), `${file} 仍在用 ?.click() 静默跳过：改成 must(assertAndClick(...))`)
    assert.ok(text.includes('must('), `${file} 没有用 must() 把失败变成真实异常`)
  }
})

test('截图脚本用多语言文案找按钮，而不是只写中文', () => {
  const xhs = readText('xhs.js')
  assert.ok(
    xhs.includes('.xhs-pager') && /下一张|next/i.test(xhs),
    'xhs.js 必须在 .xhs-pager 里按「下一张」/ Next 找翻页按钮',
  )
  const lab = readText('lab.js')
  // 顶栏入口文案已统一为「AI 工作台」；脚本若只按旧文案「AI 工具」找会点空。
  assert.ok(lab.includes('AI 工作台'), 'lab.js 必须按 TopBar 的真实文案「AI 工作台」找入口')
})

/**
 * 提示条（.inline-notice/.toast，见脚本里的 OVERLAY_SELECTORS）由渲染层 React 托管：
 * 直接 `element.remove()` 会让状态再变时 React 对已移除节点执行 removeChild 抛 NotFoundError，
 * 且会把「成书报错」这类失败证据一起抹掉，把报错页洗成一张干净的成功截图。
 * 这里用假 DOM 真跑一遍 helper，锁住「只隐藏不删除」和「失败提示直接抛异常」两条契约。
 */
interface FakeOverlay {
  textContent: string
  dataset: Record<string, string>
  style: { setProperty: (name: string, value: string, priority?: string) => void; applied: string[] }
  removed: boolean
  remove: () => void
}

function runHelperWithOverlays(texts: string[], lateTexts: string[] = []) {
  const makeOverlay = (text: string): FakeOverlay => {
    const overlay: FakeOverlay = {
      textContent: text,
      dataset: {},
      style: {
        applied: [],
        setProperty(name, value, priority) {
          overlay.style.applied.push(`${name}:${value}${priority ? `!${priority}` : ''}`)
        },
      },
      removed: false,
      remove: () => {
        overlay.removed = true
      },
    }
    return overlay
  }
  const overlays = texts.map(makeOverlay)
  // 第二轮才被重渲染出来的提示条：clearOverlaysTwice 必须也能清掉它们。
  const lateOverlays = lateTexts.map(makeOverlay)
  let rounds = 0
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector: string) => {
      if (selector !== '.inline-notice,.toast') return []
      rounds += 1
      return rounds === 1 ? overlays : overlays.concat(lateOverlays)
    },
  }
  // 从任意一个截图脚本取内联块（上面的用例已经断言它们与 _helpers.js 完全一致）。
  const block = extractBlock(readText(shotFiles[0]!), shotFiles[0]!)
  const context = vm.createContext({ document, setTimeout, Error, RegExp, Array, Promise, console })
  vm.runInContext(
    `${block}\n;globalThis.__clearOverlays = clearOverlays;globalThis.__clearOverlaysTwice = clearOverlaysTwice`,
    context,
    { filename: 'shots-helper.js' },
  )
  const exposed = context as unknown as {
    __clearOverlays: () => string[]
    __clearOverlaysTwice: (ms?: number) => Promise<unknown>
  }
  return { overlays, lateOverlays, clear: exposed.__clearOverlays, clearTwice: exposed.__clearOverlaysTwice }
}

test('clearOverlays 只隐藏提示条，不删除 React 托管的节点', () => {
  const { overlays, clear } = runHelperWithOverlays(['已保存'])
  // vm 里返回的数组属于另一个 realm，先拷回本 realm 再比（否则 deepEqual 会因为原型不同失败）。
  assert.deepEqual([...clear()], ['已保存'])
  assert.equal(overlays[0]!.removed, false, 'clearOverlays 不能用 remove() 摘除 React 托管的节点')
  assert.deepEqual(
    (overlays[0]!.style as unknown as { applied: string[] }).applied,
    ['display:none!important'],
    '隐藏方式必须是 display:none !important',
  )
  assert.equal(overlays[0]!.dataset.shotHidden, '1', '要打标记，避免重复处理')
})

test('clearOverlays 遇到失败提示时抛异常，不把报错页截成成功图', () => {
  const { overlays, clear } = runHelperWithOverlays(['这本书还没有读薄稿，无法成书'])
  assert.throws(() => clear(), /页面出现失败提示/, '失败类提示必须变成真实异常')
  assert.equal(overlays[0]!.removed, false, '抛异常时也不该摘除节点')
})

test('清场选择器集中成 OVERLAY_SELECTORS，且不再包含渲染层没有的死选择器', () => {
  const block = extractBlock(readText(shotFiles[0]!), shotFiles[0]!)
  assert.ok(
    block.includes("const OVERLAY_SELECTORS = '.inline-notice,.toast'"),
    '清场选择器必须是集中维护的 OVERLAY_SELECTORS 常量',
  )
  assert.ok(
    !block.includes("'.inline-notice,.toast,.update-banner'"),
    '.update-banner 在渲染层没有对应元素（全仓只有 .inline-notice / .toast），是永远不会命中的死选择器',
  )
})

test('clearOverlaysTwice 会把重渲染后新出现的提示条也清掉', async () => {
  const { overlays, lateOverlays, clearTwice } = runHelperWithOverlays(['已保存'], ['刚出现的保存提示'])
  await clearTwice(10)
  assert.equal(overlays[0]!.dataset.shotHidden, '1')
  assert.deepEqual(
    (lateOverlays[0]!.style as unknown as { applied: string[] }).applied,
    ['display:none!important'],
    '第二轮重渲染出的提示条必须同样隐藏（旧实现靠各脚本自己写两遍 clearOverlays）',
  )
  assert.equal(lateOverlays[0]!.dataset.shotHidden, '1')
})
