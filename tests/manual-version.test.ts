import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * 手册版本号防漂移。
 *
 * `ManualView` 页脚显示的版本写死成 `MANUAL_VERSION`（渲染层拿不到 package.json），
 * 注释里标了「同步点」。这里把这个口头约定变成门禁：三处必须一致——
 *   1. `package.json` 的 version
 *   2. `src/assets/user-manual.md` 开头的「最后更新：YYYY-MM」
 *   3. `ManualView.tsx` 里的 `MANUAL_VERSION`
 */

const root = process.cwd()

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

test('手册版本号与 package.json、手册「最后更新」三处一致', () => {
  const version = (JSON.parse(read('package.json')) as { version: string }).version
  const manual = read('src/assets/user-manual.md')
  const updated = /最后更新：(\d{4}-\d{2})/.exec(manual)
  assert.ok(updated, 'src/assets/user-manual.md 缺少「最后更新：YYYY-MM」一行')
  const view = read('src/components/ManualView.tsx')
  const declared = /const MANUAL_VERSION = '([^']+)'/.exec(view)
  assert.ok(declared, 'ManualView.tsx 里找不到 MANUAL_VERSION 常量')
  assert.equal(
    declared![1],
    `v${version} · ${updated![1]}`,
    `手册版本号漂移：ManualView 是 ${declared![1]}，package.json 是 v${version}，手册最后更新 ${updated![1]}`,
  )
})
