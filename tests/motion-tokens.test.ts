import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const repoRoot = process.cwd()
const motion = fs.readFileSync(path.join(repoRoot, 'src/styles/297-motion.css'), 'utf8')
// 注释里的数字不是声明，先剥掉，否则一句解释就会被当成写死的时长。
const declarations = motion.replace(/\/\*[\s\S]*?\*\//g, '')

test('动效层不写死毫秒值', () => {
  const offenders = declarations.match(/\d+ms\b/g) ?? []
  assert.deepEqual(offenders, [], `297-motion.css 里出现了写死的时长：${offenders.join('、')}（应使用 --dur-* 或 --stagger-*）`)
})

test('动效层不写死颜色', () => {
  const offenders = declarations.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []
  assert.deepEqual(offenders, [], `297-motion.css 里出现了裸颜色：${offenders.join('、')}`)
})

test('错峰 token 已在 010 定义', () => {
  const foundation = fs.readFileSync(path.join(repoRoot, 'src/styles/010-foundation.css'), 'utf8')
  assert.match(foundation, /--stagger-step:\s*40ms/, '010-foundation.css 必须定义 --stagger-step: 40ms')
  assert.match(foundation, /--stagger-cap:\s*240ms/, '010-foundation.css 必须定义 --stagger-cap: 240ms')
})

test('阅读器不参与入场淡入', () => {
  assert.doesNotMatch(declarations, /\.reader\b/, '阅读器正文区不得参与淡入（会打断阅读）')
  assert.doesNotMatch(declarations, /\.workspace\b/, '阅读器外壳 .workspace 不得淡入（它装着正文）')
})
