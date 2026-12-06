import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * 291-newbie.css 的三条硬约束（新手引导四件套共用一个文件，最容易在后续微调里破掉）：
 *
 * 1. 注释里不能出现「变量名紧贴注释结尾」的写法（例如把 `--paper-2` 直接顶在星号斜杠前）：
 *    一旦有人删掉前半行，剩余部分会把后面的规则整条吞成注释——CSS 不报错，
 *    只是那段样式静默消失。本文件第一版注释就踩了这个坑，所以留一条断言。
 * 2. 引用的每个颜色 token 都必须在夜间主题里有取值：夜间是唯一的深色主题，
 *    漏一个就退化成亮色值（浅底配浅字 / 深底配深字）。
 * 3. `.fade-up` 不能父子同时跑：成书页的横条、工作台的意图卡都挂在已经带 `fade-up`
 *    的父节点里，两条 translateY 叠加会让位移看起来翻倍、时长也对不上。
 */

const STYLES_DIR = path.join(process.cwd(), 'src', 'styles')
const NEWBIE = path.join(STYLES_DIR, '291-newbie.css')

function read(file: string): string {
  return fs.readFileSync(file, 'utf8')
}

/** 去掉注释后的正文：token 检查只看真正生效的声明，注释里提到的变量名不算引用。 */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** 抽出所有 `html.theme-night { ... }` 块（可能分布在多个文件里）。 */
function nightBlocks(): string {
  return fs
    .readdirSync(STYLES_DIR)
    .filter((name) => name.endsWith('.css'))
    .map((name) => read(path.join(STYLES_DIR, name)))
    .join('\n')
}

/**
 * 取出 `html.theme-night { ... }` 的**块体**（按花括号配平）。
 *
 * 不能用 `slice(indexOf('html.theme-night'))`：那会把该块之后同文件里的所有规则
 * （以及拼接进来的其它文件）都算作夜间作用域，任何 token 都能「蒙对」，断言形同虚设。
 */
function nightBlockBodies(css: string): string {
  const bodies: string[] = []
  const marker = /html\.theme-night[\w\s,.-]*\{/g
  for (const match of css.matchAll(marker)) {
    const start = match.index + match[0].length
    let depth = 1
    let index = start
    while (index < css.length && depth > 0) {
      const char = css[index]
      if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      index += 1
    }
    bodies.push(css.slice(start, index - 1))
  }
  return bodies.join('\n')
}

test('291-newbie：注释里没有把 token 名留在 */ 前面', () => {
  const source = read(NEWBIE)
  // 形如 `--paper-2*/`：变量名紧贴注释结尾，说明这条注释是残缺的。
  const broken = source.match(/--[a-z0-9-]+\*\//g)
  assert.equal(broken, null, `注释残缺：${broken?.join('、')}`)
})

test('291-newbie：用到的颜色 token 在夜间主题里都有定义', () => {
  const used = new Set(stripComments(read(NEWBIE)).match(/--[a-z0-9-]+/g) ?? [])
  // 尺寸 / 字号 / 圆角 / 层级 / 动效令牌与主题无关，只在 :root 定义一次即可。
  const themeIndependent = new Set([
    '--dur-fast',
    '--dur-slow',
    '--ease-out-quart',
    '--ease-out-expo',
    '--radius-xs',
    '--radius-sm',
    '--radius-md',
    '--radius-lg',
    '--radius-full',
    '--space-1',
    '--space-2',
    '--space-3',
    '--space-4',
    '--space-5',
    '--space-6',
    '--space-7',
    '--space-8',
    '--text-xs',
    '--text-sm',
    '--text-base',
    '--text-md',
    '--z-dropdown',
  ])
  const nightScope = nightBlockBodies(nightBlocks())
  const missing = [...used]
    .filter((token) => !themeIndependent.has(token))
    .filter((token) => !nightScope.includes(`${token}:`))
  assert.deepEqual(missing.sort(), [], `夜间主题缺这些 token：\n${missing.join('\n')}`)
})

test('291-newbie：入场动效不嵌套，内层 fade-up 被压掉', () => {
  const source = stripComments(read(NEWBIE))
  // 守卫必须存在且真把 animation 关掉：`.fade-up .fade-up { animation: none }`。
  const guard = source.match(/\.fade-up\s+\.fade-up\s*\{[^}]*\}/)
  assert.ok(guard, '291-newbie 缺少 `.fade-up .fade-up` 嵌套守卫')
  assert.match(guard![0], /animation:\s*none/, '嵌套守卫没有把 animation 置 none')
})

test('291-newbie：颜色全部走 token，不写死十六进制色值', () => {
  const body = stripComments(read(NEWBIE))
  const hex = body.match(/#[0-9a-fA-F]{3,8}\b/g)
  assert.equal(hex, null, `291-newbie 里有硬编码色值：${hex?.join('、')}`)
})
