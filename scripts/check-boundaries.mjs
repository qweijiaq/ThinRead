import fs from 'node:fs'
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

const forbiddenSpecifiers = [
  { pattern: /^electron$/, reason: '渲染层不能直接使用 electron 模块' },
  { pattern: /^node:/, reason: '渲染层不能使用 Node 内置模块' },
  { pattern: /^fs$|^path$|^child_process$|^crypto$|^os$/, reason: '渲染层不能使用 Node 内置模块' },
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
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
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

function checkFile(file) {
  const relative = path.relative(root, file)
  const text = fs.readFileSync(file, 'utf8')
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindOf(file))
  const srcDirNormalized = srcDir.split(path.sep).join('/')

  for (const { specifier, node } of collectSpecifiers(sourceFile)) {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
    if (specifier.startsWith('.') || specifier.startsWith('/')) {
      const resolved = path.resolve(path.dirname(file), specifier)
      const normalized = resolved.split(path.sep).join('/')
      if (!normalized.startsWith(srcDirNormalized) && !normalized.includes('/shared/')) {
        if (normalized.includes('/electron/')) {
          errors.push(`${relative}:${line} 渲染层不能引用主进程代码（${specifier}）`)
        }
      }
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
