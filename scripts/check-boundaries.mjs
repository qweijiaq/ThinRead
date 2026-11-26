import fs from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'

import ts from 'typescript'

/**
 * 架构边界检查：渲染层只能依赖 src/ 和 shared/。
 *
 * 这条规则比类型检查更早发现问题：一旦有人在 React 组件里 import electron、
 * node:fs 或主进程模块，类型检查通常仍能通过（因为 tsconfig 能看到 node 类型），
 * 但应用会在运行时崩溃，或者把主进程代码打进渲染层包。
 *
 * 用 TypeScript 语法树而不是正则逐行匹配：多行 import、副作用 import
 * （`import 'electron'`）、`export ... from`、动态 `import()` 和 `require()`
 * 都能覆盖，行号也按节点偏移量精确换算。
 */

const root = process.cwd()
const srcDir = path.join(root, 'src')
const extensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs'])
const errors = []

/**
 * Node 内置模块清单来自运行时（node:module 的 builtinModules），而不是手工枚举：
 * 手工清单一旦漏掉 `net`/`http`/`worker_threads`/`process`/`util` 等，渲染层就能
 * 静默拿到文件系统与网络能力。清单同时覆盖 `fs/promises` 这类子路径。
 */
const builtinPattern = new RegExp(`^(?:node:)?(?:${builtinModules.join('|')})(?:/|$)`)

const forbiddenSpecifiers = [
  { pattern: /^electron$/, reason: '渲染层不能直接使用 electron 模块' },
  { pattern: builtinPattern, reason: '渲染层不能使用 Node 内置模块' },
  { pattern: /^(?:better-sqlite3|sqlite3|@electron\/remote)(?:\/|$)/, reason: '渲染层不能使用主进程专用依赖' },
  { pattern: /(^|\/)dist-electron(\/|$)/, reason: '渲染层不能引用构建产物' },
  { pattern: /(^|\/)electron(\/|$)/, reason: '渲染层不能引用主进程代码' },
]

const scriptKindOf = (file) => {
  switch (path.extname(file)) {
    case '.tsx':
      return ts.ScriptKind.TSX
    case '.jsx':
      return ts.ScriptKind.JSX
    case '.js':
    case '.mjs':
      return ts.ScriptKind.JS
    default:
      return ts.ScriptKind.TS
  }
}

/** 收集一个文件里所有模块说明符，附带其语法节点用于定位行号。 */
function collectSpecifiers(sourceFile) {
  const found = []
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) found.push({ specifier: node.text, node })
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier)
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression)
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if (isDynamicImport || isRequire) add(node.arguments[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return found
}

function walk(dir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    errors.push(`${toRelative(dir)} 目录读取失败：${errorMessage(error)}`)
    return
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full)
      continue
    }
    if (!extensions.has(path.extname(entry.name))) continue
    checkFile(full)
  }
}

const toPosix = (value) => value.split(path.sep).join('/')
const toRelative = (target) => path.relative(root, target) || target
const errorMessage = (error) => (error instanceof Error ? error.message : String(error))
/** 用「等于目录，或以 `目录/` 开头」判断归属，避免 `<root>/src-legacy` 被当成 `<root>/src`。 */
const isUnder = (dir, target) => target === dir || target.startsWith(`${dir}/`)

function checkFile(file) {
  const relative = toRelative(file)
  // 单文件读取失败（权限、被截断的软链接、不可读的挂载卷）不能抛成未捕获异常：
  // 那样进程以原始堆栈退出，既没有 `[check:boundaries]` 前缀说明是哪个文件，
  // 也会让同一次运行里其它文件的问题全部不再被报告。
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    errors.push(`${relative} 读取失败：${errorMessage(error)}`)
    return
  }
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindOf(file))
  const srcDirNormalized = toPosix(srcDir)
  const sharedDirNormalized = toPosix(path.join(root, 'shared'))

  for (const { specifier, node } of collectSpecifiers(sourceFile)) {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
    if (specifier.startsWith('.') || specifier.startsWith('/')) {
      const normalized = toPosix(path.resolve(path.dirname(file), specifier))
      if (isUnder(srcDirNormalized, normalized) || isUnder(sharedDirNormalized, normalized)) continue
      // 相对路径不走 forbiddenSpecifiers（规则匹配的是裸说明符），所以这里必须统一拦截：
      // 只挑 `/electron/` 报错等于放行 `../../dist-electron/main.js`、`../../tests/...` 这类越界依赖。
      errors.push(`${relative}:${line} 渲染层只能依赖 src/ 与 shared/（${specifier}）`)
      continue
    }
    for (const rule of forbiddenSpecifiers) {
      if (rule.pattern.test(specifier)) {
        errors.push(`${relative}:${line} ${rule.reason}（${specifier}）`)
        break
      }
    }
  }
}

if (!fs.existsSync(srcDir)) {
  console.error('[check:boundaries] 找不到 src 目录')
  process.exit(1)
}

walk(srcDir)

if (errors.length > 0) {
  console.error('[check:boundaries] 失败')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}

console.log('[check:boundaries] PASSED')
