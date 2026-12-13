import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const repoRoot = process.cwd()
const cssPath = path.join(repoRoot, 'src/styles/295-cover.css')

test('封面质感层只作用于没有真实封面的卡片', () => {
  const css = fs.readFileSync(cssPath, 'utf8')
  assert.match(css, /\.book-cover-frame:not\(\.has-cover\)/, '质感层必须限定在 :not(.has-cover) 上')
})

test('封面质感层不写裸颜色（#000 / #fff 只允许出现在 color-mix 里）', () => {
  const css = fs.readFileSync(cssPath, 'utf8')
  const withoutMix = css.replace(/color-mix\([^)]*\)/g, '')
  const offenders = withoutMix.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []
  assert.deepEqual(offenders, [], `295-cover.css 里出现了 color-mix 之外的裸颜色：${offenders.join('、')}`)
})

test('占位文字压在质感层之上', () => {
  const css = fs.readFileSync(cssPath, 'utf8')
  assert.match(
    css,
    /\.book-cover-placeholder\s*\{[^}]*z-index:\s*2/,
    '占位文字不提高层级会被 z-index:1 的质感层盖住',
  )
})
