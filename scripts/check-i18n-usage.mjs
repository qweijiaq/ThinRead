import fs from 'node:fs'
import path from 'node:path'

import ts from 'typescript'

/**
 * 模块顶层不能调用 `t()`。
 *
 * `t()` 在模块求值时就把当时的语言固化进常量，之后切换语言不会更新 —— 这类 bug
 * 在 CR 里被反复发现（KIND_LABEL、STAGE_LABEL、EDGE_KIND_LABEL…）。正确写法是
 * 只存中文原文 key，在渲染处调用 `t()`；需要订阅语言变化的组件用 `useT()`。
 *
 * 用语法树而不是正则：多行对象、模板字符串里的 `${}`、注释里的示例都不能误报。
 * 函数体里的 `t()` 是运行期调用（每次渲染都会重算），不算违规。
 */

const root = process.cwd()
const srcDir = path.join(root, 'src')
const extensions = new Set(['.ts', '.tsx'])
const baselineFile = path.join(root, 'scripts', 'i18n-module-scope-baseline.json')
const baseline = fs.existsSync(baselineFile)
  ? new Set(JSON.parse(fs.readFileSync(baselineFile, 'utf8')).violations ?? [])
  : new Set()

const errors = []
const found = []
const toRelative = (target) => path.relative(root, target).split(path.sep).join('/')

const scriptKindOf = (file) =>
  path.extname(file) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS

/** 只看模块作用域：遇到函数/箭头函数体就停，里面调用 t() 是运行期行为。 */
function visitModuleScope(node, sourceFile, sink) {
  if (ts.isFunctionLike(node)) return
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 't'
  ) {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    sink.push({ file: toRelative(sourceFile.fileName), line: line + 1 })
    return
  }
  ts.forEachChild(node, (child) => visitModuleScope(child, sourceFile, sink))
}

function checkFile(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    errors.push(`${toRelative(file)} 读取失败：${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindOf(file))
  const sink = []
  visitModuleScope(sourceFile, sourceFile, sink)
  for (const hit of sink) {
    const key = `${hit.file}:${hit.line}`
    if (baseline.has(key)) continue
    found.push(hit)
  }
}

function walk(dir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    errors.push(`${toRelative(dir)} 目录读取失败：${error instanceof Error ? error.message : String(error)}`)
    return
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full)
      continue
    }
    if (extensions.has(path.extname(entry.name))) checkFile(full)
  }
}

walk(srcDir)

if (errors.length > 0) {
  for (const error of errors) console.error(`[check:i18n-scope] ${error}`)
  process.exit(1)
}

if (found.length > 0) {
  console.error(`[check:i18n-scope] 模块顶层不能调用 t()：切换语言后这些常量不会更新。`)
  console.error(`[check:i18n-scope] 改成「只存中文原文 key，渲染处 t()」，或让组件用 useT()。`)
  for (const hit of found) console.error(`  ${hit.file}:${hit.line}`)
  process.exit(1)
}

const baselined = baseline.size
console.log(`[check:i18n-scope] PASSED${baselined ? `（基线内 ${baselined} 处待清理）` : ''}`)
