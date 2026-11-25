import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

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
  assert.ok(lab.includes('AI 工具'), 'lab.js 必须按 TopBar 的真实文案「AI 工具」找入口')
})
