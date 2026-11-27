import fs from 'node:fs'
import path from 'node:path'

import ts from 'typescript'

/**
 * IPC 边界的参数必须经过 schema 校验。
 *
 * 渲染进程是不可信输入源：一个 `unknown` 直接当 `string`/`number` 用，轻则在 SQLite 里
 * 存进 NaN，重则越界写文件。CR 里这类问题修了 20 多处，但没有任何检查能阻止新增通道
 * 继续绕过校验 —— 这个脚本就是那道闸。
 *
 * 判定规则：
 *   - 只收 `_event`/`event` 一个参数的 handler 视为「无外部输入」，不要求校验；
 *   - 其余 handler 必须出现 `parseIpc(`、`.safeParse(` 或 `.parse(` 之一。
 *
 * 存量通道用 baseline 白名单兜住（`scripts/ipc-schema-baseline.json`），只对**新增**的
 * 未校验通道报错：一次把 150 个存量通道改完不现实，但不能再变多。
 */

const root = process.cwd()
const electronDir = path.join(root, 'electron')
const baselineFile = path.join(root, 'scripts', 'ipc-schema-baseline.json')
const baseline = fs.existsSync(baselineFile)
  ? new Set(JSON.parse(fs.readFileSync(baselineFile, 'utf8')).channels ?? [])
  : new Set()

const toRelative = (target) => path.relative(root, target).split(path.sep).join('/')
const errors = []
const unvalidated = []
const validated = []

const PARSERS = ['parseIpc']

function hasParserCall(node) {
  let found = false
  const visit = (child) => {
    if (found) return
    if (ts.isCallExpression(child)) {
      const callee = child.expression
      if (ts.isIdentifier(callee) && PARSERS.includes(callee.text)) {
        found = true
        return
      }
      if (
        ts.isPropertyAccessExpression(callee) &&
        ['safeParse', 'parse'].includes(callee.name.text)
      ) {
        found = true
        return
      }
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  return found
}

/** handler 是否只吃 event 一个参数（那样就没有可校验的外部输入）。 */
function onlyEventParam(fn) {
  if (fn.parameters.length === 0) return true
  if (fn.parameters.length > 1) return false
  const name = fn.parameters[0]?.name
  return ts.isIdentifier(name) && /^_?event$/i.test(name.text)
}

function checkFile(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    errors.push(`${toRelative(file)} 读取失败：${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'handle' &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'ipcMain'
    ) {
      const channel = node.arguments[0]
      const handler = node.arguments[1]
      if (channel && ts.isStringLiteralLike(channel) && handler && ts.isFunctionLike(handler)) {
        if (onlyEventParam(handler) || hasParserCall(handler)) {
          validated.push(channel.text)
        } else {
          const { line } = sourceFile.getLineAndCharacterOfPosition(channel.getStart(sourceFile))
          unvalidated.push({ channel: channel.text, file: toRelative(file), line: line + 1 })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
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
    if (entry.name.endsWith('.ts')) checkFile(full)
  }
}

walk(electronDir)

if (errors.length > 0) {
  for (const error of errors) console.error(`[check:ipc-schemas] ${error}`)
  process.exit(1)
}

// `--write-baseline` 把当前存量写进白名单：只在「承认债务」时跑一次，
// 之后新增通道就会被挡住。review 时看这个文件就知道哪些通道还欠校验。
if (process.argv.includes('--write-baseline')) {
  const channels = [...new Set(unvalidated.map((item) => item.channel))].sort()
  fs.writeFileSync(
    baselineFile,
    `${JSON.stringify({ note: '存量未校验通道；新增通道不允许进这个文件', channels }, null, 2)}\n`,
  )
  console.log(`[check:ipc-schemas] 已写入基线：${channels.length} 个通道 -> ${toRelative(baselineFile)}`)
  process.exit(0)
}

const fresh = unvalidated.filter((item) => !baseline.has(item.channel))
if (fresh.length > 0) {
  console.error(`[check:ipc-schemas] 这些新增的 IPC 通道没有校验入参（渲染进程是不可信输入源）：`)
  for (const item of fresh) console.error(`  ${item.channel}（${item.file}:${item.line}）`)
  console.error(`[check:ipc-schemas] 用 parseIpc(schema, args) 或 schema.safeParse(args) 先校验。`)
  process.exit(1)
}

const debt = unvalidated.length
console.log(
  `[check:ipc-schemas] PASSED（共 ${validated.length + debt} 个通道，${validated.length} 个已校验` +
    `${debt ? `，${debt} 个存量待清理（见 baseline）` : ''}）`,
)
