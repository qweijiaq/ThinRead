import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * index.html 是唯一一份手写的 HTML 外壳，dev 与 prod 共用，也没有构建期校验：
 * CSP 收紧了什么、public 资源怎么引用、内联主题脚本认哪些主题，都只能靠这些断言兜住，
 * 否则改一处漏一处（主题 key 与渲染层常量不同源时，夜间用户每次启动都会闪一帧浅色）。
 */

const root = process.cwd()
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
const themeInit = fs.readFileSync(path.join(root, 'public', 'theme-init.js'), 'utf8')
const themeHook = fs.readFileSync(path.join(root, 'src', 'hooks', 'useReaderStyle.ts'), 'utf8')
const sharedTypes = fs.readFileSync(path.join(root, 'shared', 'types.ts'), 'utf8')

const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? ''

test('index.html 声明了 CSP 且含收紧项', () => {
  assert.ok(csp, 'index.html 缺少 Content-Security-Policy')
  for (const directive of ["script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"] ) {
    assert.ok(csp.includes(directive), `CSP 缺少 ${directive}`)
  }
  assert.ok(!csp.includes('unsafe-eval'), 'CSP 不应放行 unsafe-eval')
})

test('index.html 用相对路径引用 public 下的 theme-init.js', () => {
  // `/theme-init.js` 依赖 Vite（base: './'）把绝对路径重写成相对路径，写死相对路径更稳。
  assert.match(html, /<script src="\.\/theme-init\.js"><\/script>/)
})

test('theme-init.js 与渲染层共用同一个主题 key', () => {
  const initKey = /getItem\('([^']+)'\)/.exec(themeInit)?.[1]
  const hookKey = /const THEME_KEY = '([^']+)'/.exec(themeHook)?.[1]
  assert.ok(initKey, 'theme-init.js 里找不到 localStorage key')
  assert.ok(hookKey, 'useReaderStyle.ts 里找不到 THEME_KEY')
  assert.equal(initKey, hookKey)
})

test('theme-init.js 认得的主题 id 与渲染层一致', () => {
  const initThemes = (/\/\^\(([^)]+)\)\$\/\.test/.exec(themeInit)?.[1] ?? '').split('|').sort()
  // 渲染层的唯一来源是 shared/types.ts 的 READER_THEMES（useReaderStyle 从它派生校验）。
  const sharedThemes = (/READER_THEMES\s*=\s*\[([^\]]+)\]/.exec(sharedTypes)?.[1] ?? '')
    .split(',')
    .map((item) => item.trim().replace(/^'|'$/g, ''))
    .filter(Boolean)
    .sort()
  assert.ok(initThemes.length > 0, 'theme-init.js 里找不到主题白名单')
  assert.ok(sharedThemes.length > 0, 'shared/types.ts 里找不到 READER_THEMES')
  assert.deepEqual(initThemes, sharedThemes)
})
