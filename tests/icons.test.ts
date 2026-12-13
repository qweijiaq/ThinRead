import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

// run-tests.mjs 固定以仓库根为 cwd 起测试进程。
const repoRoot = process.cwd()
const srcDir = path.join(repoRoot, 'src')
const ICONS_MODULE = 'components/icons.tsx'

function walk(dir: string): string[] {
  const found: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...walk(full))
      continue
    }
    if (/\.tsx?$/.test(entry.name)) found.push(full)
  }
  return found
}

function relative(file: string): string {
  return path.relative(srcDir, file).split(path.sep).join('/')
}

test('只有 icons.tsx 直接依赖 lucide-react', () => {
  const offenders: string[] = []
  for (const file of walk(srcDir)) {
    if (relative(file) === ICONS_MODULE) continue
    const text = fs.readFileSync(file, 'utf8')
    if (/from\s+['"]lucide-react['"]/.test(text)) offenders.push(relative(file))
  }
  assert.deepEqual(
    offenders,
    [],
    `这些文件绕过了 src/components/icons.tsx 直接 import lucide-react：${offenders.join('、')}。` +
      '图标必须走 <Icon name="…">，否则尺寸/描边/无障碍属性会各写一套。',
  )
})

test('icons.tsx 存在且导出 Icon 与 ICONS', () => {
  const text = fs.readFileSync(path.join(srcDir, ICONS_MODULE), 'utf8')
  assert.match(text, /export function Icon\(/, 'icons.tsx 必须导出 Icon 组件')
  assert.match(text, /export const ICONS/, 'icons.tsx 必须导出 ICONS 登记表')
  assert.match(text, /export type IconName/, 'icons.tsx 必须导出 IconName 类型')
})

test('顶栏不再保留裸 od-icon svg', () => {
  const text = fs.readFileSync(path.join(srcDir, 'components/TopBar.tsx'), 'utf8')
  assert.ok(
    !/className="od-icon"/.test(text),
    'TopBar.tsx 里还有裸 <svg className="od-icon">：图标必须换成 <Icon name="…">，否则尺寸与描边不受统一规格约束。',
  )
})
