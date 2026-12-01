import fs from 'node:fs'
import path from 'node:path'

import ts from 'typescript'

/**
 * 事务护栏：electron/ 下禁止裸 `BEGIN`/`COMMIT`/`ROLLBACK` 语句。
 *
 * 裸事务必须经由 database.ts 的 withTransaction()：它维护事务深度计数，
 * 外层 BEGIN IMMEDIATE、内层自动降级 SAVEPOINT。绕过它的 `conn.exec('BEGIN ...')`
 * 一旦落在另一个事务里会直接报 "cannot start a transaction within a transaction"，
 * 手写 COMMIT/ROLLBACK 的 try 块还容易漏掉回滚路径。
 * 唯一的豁免是 database.ts 自身——withTransaction 就是在那里执行 BEGIN IMMEDIATE 的。
 *
 * 用 TypeScript 语法树而不是正则逐行匹配（与 check-boundaries.mjs 同一思路）：
 * 只检查 exec()/prepare()/run() 等调用里的字符串实参，注释与日志文案不会误报，
 * 模板串（`BEGIN ${x}`）与多行语句也能覆盖，行号按节点偏移量精确换算。
 */

const root = process.cwd()
const electronDir = path.join(root, 'electron')
const extensions = new Set(['.ts', '.tsx', '.js', '.mjs'])
const exempt = new Set(['electron/database.ts'])
/** SQL 事务控制语句的调用点：属性名命中这些的调用，其首参才是事务语句的容身之处。 */
const sqlCallNames = new Set(['exec', 'prepare', 'run', 'all', 'get'])
const transactionPattern = /^\s*(BEGIN|COMMIT|ROLLBACK)\b/i

const errors = []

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

const toRelative = (target) => path.relative(root, target) || target
const errorMessage = (error) => (error instanceof Error ? error.message : String(error))
/** 取字符串类节点的可判文本：普通字符串、无插值模板串、以及带插值模板串的首段。 */
function literalText(node) {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateHead(node)) return node.text
  return null
}

/** 节点是否为 exec()/prepare() 等 SQL 调用的首个实参。 */
function isSqlCallArgument(node) {
  const parent = node.parent
  if (!parent || !ts.isCallExpression(parent)) return false
  if (parent.arguments[0] !== node) return false
  const callee = parent.expression
  return ts.isPropertyAccessExpression(callee) && sqlCallNames.has(callee.name.text)
}

function checkFile(file) {
  const relative = toRelative(file)
  if (exempt.has(relative)) return
  // 单文件读取失败不能抛成未捕获异常（与 check-boundaries 口径一致）。
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    errors.push(`${relative} 读取失败：${errorMessage(error)}`)
    return
  }
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const visit = (node) => {
    const literal = literalText(node)
    if (literal !== null && transactionPattern.test(literal) && isSqlCallArgument(node)) {
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
      errors.push(`${relative}:${line} 裸事务语句「${literal.trim()}」：请改用 database.ts 的 withTransaction()`)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
}

if (!fs.existsSync(electronDir)) {
  console.error('[check:transactions] 找不到 electron 目录')
  process.exit(1)
}

walk(electronDir)

if (errors.length > 0) {
  console.error('[check:transactions] 失败')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}

console.log('[check:transactions] PASSED')
