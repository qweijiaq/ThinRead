import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

/**
 * scripts/i18n-inventory.mjs 的统计口径用例（code-review-2026-11-25 的 misc #55 / #56）。
 *
 * 这个脚本是「估算 i18n 工作量」的唯一来源，口径失真会直接让清单失去意义：
 * 逐行扫会漏掉跨行模板字符串；只看「行前缀以 t( 结尾」既会把
 * `ctx.fillText('页边 · ThinRead')` 当成已翻译（漏统计），也会把 Prettier 折行后的
 * `t(\n  '…'` 当成待翻译（多统计）。这里用一棵 fixture 树锁住这几种情况。
 *
 * 脚本支持 I18N_SCAN_ROOTS / I18N_INVENTORY_OUT，因此用例不会碰仓库里的 docs/。
 */

const scriptPath = path.join(process.cwd(), 'scripts', 'i18n-inventory.mjs')

const FIXTURE = `import { t } from './i18n'

// 注释里的「串」不该计入：例如 "开始阅读"
/* 块注释里的 '导航栏' 也不该计入 */

export function Sample({ title }: { title: string }) {
  const plain = '返回书架'
  const multiline = \`这是跨行
模板字面量里的说明\`
  const mixed = \`\${t('页边')}-\${title}-\${t('整章')}.mp3\`
  const returned = '直接返回的中文'
  const status = item.label === '每日自动备份' ? t('每日自动备份') : ''
  ctx.fillText('画布上的版权行', 0, 2)
  const wrapped = t(
    '折行书写的已翻译文案',
  )
  const pattern = /[\\\\/:*?"<>|]/
  return (
    <div className="panel">
      <p>确定</p>
      <span>{plain}</span>
      <span>{t('已翻译的键')}</span>
    </div>
  )
}
`

function run(files: Record<string, string>): { totalLiterals: number; uniqueStrings: number; strings: string[]; byFile: Record<string, number>; byShape: Record<string, number> } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-inventory-'))
  const out = path.join(root, 'out.json')
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf8')
  }
  const result = spawnSync(process.execPath, [scriptPath], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, I18N_SCAN_ROOTS: root, I18N_INVENTORY_OUT: out },
  })
  assert.equal(result.status, 0, `脚本执行失败：${result.stderr}`)
  const report = JSON.parse(fs.readFileSync(out, 'utf8')) as ReturnType<typeof run>
  fs.rmSync(root, { recursive: true, force: true })
  return report
}

test('i18n 清单：跨行模板、fillText、折行 t( 与 JSX 文本都按正确口径统计', () => {
  const report = run({ 'components/Sample.tsx': FIXTURE })
  const strings = new Set(report.strings)

  // #55：跨行模板字符串不再因为「引号不在同一行」被漏掉。
  assert.ok(strings.has('这是跨行 模板字面量里的说明'), '跨行模板字符串必须计入')
  // #55：JSX 文本节点（没有引号）也要算进来。
  assert.ok(strings.has('确定'), 'JSX 文本节点必须计入')
  assert.ok((report.byShape['jsx-text'] ?? 0) >= 1, '报告里要能看出 JSX 文本的来源')

  // #56：`ctx.fillText(` 不再被当成 `t(` 而漏统计。
  assert.ok(strings.has('画布上的版权行'), 'fillText 里的文案必须计入（旧口径会漏掉）')
  assert.ok(strings.has('返回书架') && strings.has('直接返回的中文'), '普通字面量必须计入')

  // #56：Prettier 折行后的 t( 已翻译文案不再被重复统计。
  assert.ok(!strings.has('折行书写的已翻译文案'), '折行书写的 t(…) 实参不应计入待翻译')
  assert.ok(!strings.has('已翻译的键'), '同一行 t(…) 实参不应计入待翻译')

  // 注释里的引号文案不计入。
  assert.ok(!strings.has('开始阅读'), '行注释里的引号内容不应计入')
  assert.ok(!strings.has('导航栏'), '块注释里的引号内容不应计入')

  // 模板字符串里的插值按代码继续扫：内层 t(…) 已翻译，静态片段没有中文，不该产出条目。
  assert.ok(!report.strings.some((item) => item.includes('${')), '模板插值不应把整条模板当成一条文案')

  // 比较用的常量是标识符，不是可见文案。
  assert.ok(!strings.has('每日自动备份'), '`x === 常量` 形式的比较值不应计入')
  assert.ok(!strings.has('整章'), '已翻译的插值不应计入')
})

test('i18n 清单：含引号的正则字面量不会把后续代码吞成一条超长文案', () => {
  const report = run({ 'components/Sample.tsx': FIXTURE })
  assert.ok(
    !report.strings.some((item) => item.length > 120),
    `出现了疑似被吞掉的超长「文案」：${report.strings.find((item) => item.length > 120)?.slice(0, 80)}`,
  )
})

test('i18n 清单：报告路径可覆盖，默认不写仓库 docs/', () => {
  const report = run({ 'a.ts': "export const label = '甲'\n" })
  assert.equal(report.totalLiterals, 1)
  // 扫描根在仓库之外时按绝对路径记录（仓库内则记相对路径）。
  const files = Object.keys(report.byFile)
  assert.equal(files.length, 1)
  assert.ok(files[0]!.endsWith('a.ts'), `预期只统计 a.ts，实际 ${files[0]}`)
  assert.equal(report.byFile[files[0]!], 1)
})
