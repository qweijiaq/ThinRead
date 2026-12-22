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
 * 判定规则（2026-12 清偿审计项 J 后的零容忍版本）：
 *   - 注册形态必须可静态解析：channel 是字符串字面量、无插值模板串，或同文件内
 *     以字符串字面量初始化的 `const` 常量；handler 是内联函数表达式，或指向同文件
 *     可静态解析的函数常量。解析不了的注册形态（动态拼接、跨文件包装）直接报错，
 *     不允许静默漏检；
 *   - handler 声明了第二个参数（即接收渲染层数据）就必须出现 `parseIpc(`、
 *     `<schemaArgs>.parse(`/`.safeParse(`（receiver 根标识符以 Args/Schema 结尾，
 *     `JSON.parse` 这类同名调用不再算数）；
 *   - 单参数 `event` 不再按名字自动豁免：交叉核对 `electron/preload.ts` 里对该 channel
 *     的 `ipcRenderer.invoke(...)` / `streamInvoke(...)` 实参个数——渲染层真传了数据而
 *     handler 没声明接收参数，同样计为未校验（防止「签名悄悄吞参」的漏检形态）；
 *   - 无豁免 baseline：存量债务已清零，未校验通道只允许进
 *     `scripts/ipc-schema-allowlist.json`，且每条必须带非空 reason；allowlist 里
 *     已失效的条目（通道已加校验或不存在）同样报错，防止名单再变回垃圾场。
 */

const root = process.cwd()
const electronDir = path.join(root, 'electron')
const preloadFile = path.join(electronDir, 'preload.ts')
const allowlistFile = path.join(root, 'scripts', 'ipc-schema-allowlist.json')

const toRelative = (target) => path.relative(root, target).split(path.sep).join('/')
const errors = []
const unvalidated = []
const validated = []
const registered = new Map()
const allowlistEntries = []

/** channel -> 渲染层 invoke 时随 channel 之后传入的实参个数；`Infinity` 表示存在展开实参。 */
const invokeArity = new Map()

const PARSER_FUNCTIONS = ['parseIpc']

function parseFile(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    errors.push(`${toRelative(file)} 读取失败：${error instanceof Error ? error.message : String(error)}`)
    return null
  }
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

/** zod schema 变量都以 `*Args` / `*Schema` 结尾；`JSON.parse` 之类同名调用不再被当成校验。 */
function isSchemaReceiver(node) {
  let current = node
  while (ts.isPropertyAccessExpression(current)) current = current.expression
  return ts.isIdentifier(current) && /(Args|Schema)$/.test(current.text)
}

function hasParserCall(node) {
  let found = false
  const visit = (child) => {
    if (found) return
    if (ts.isCallExpression(child)) {
      const callee = child.expression
      if (ts.isIdentifier(callee) && PARSER_FUNCTIONS.includes(callee.text)) {
        found = true
        return
      }
      if (
        ts.isPropertyAccessExpression(callee) &&
        ['safeParse', 'parse'].includes(callee.name.text) &&
        isSchemaReceiver(callee.expression)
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

function literalChannel(node) {
  if (ts.isStringLiteralLike(node)) return node.text
  return null
}

/** `ipcMain.handle(...)`（直接 import）与 `electron.ipcMain.handle(...)` 两种引用形态。 */
function isIpcMainReference(node) {
  if (ts.isIdentifier(node)) return node.text === 'ipcMain'
  return ts.isPropertyAccessExpression(node) && node.name.text === 'ipcMain'
}

/** `ipcRenderer.invoke(...)`（直接 import）与 `electron.ipcRenderer.invoke(...)` 两种引用形态。 */
function isIpcRendererReference(node) {
  if (ts.isIdentifier(node)) return node.text === 'ipcRenderer'
  return ts.isPropertyAccessExpression(node) && node.name.text === 'ipcRenderer'
}

/** 收集同文件里 `const NAME = <字符串字面量>` 与可静态解析的函数定义，支持常量 channel / 具名 handler 注册。 */
function collectStaticDefs(sourceFile) {
  const constStrings = new Map()
  const fnNodes = new Map()
  const visit = (node) => {
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue
        const channel = literalChannel(declaration.initializer)
        if (channel !== null) constStrings.set(declaration.name.text, channel)
        if (
          ts.isArrowFunction(declaration.initializer) ||
          ts.isFunctionExpression(declaration.initializer)
        ) {
          fnNodes.set(declaration.name.text, declaration.initializer)
        }
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name) fnNodes.set(node.name.text, node)
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return { constStrings, fnNodes }
}

/** preload 侧：ipcRenderer.invoke('ch', ...) 与 streamInvoke('ch', delta, [...]) 的实参个数。 */
function collectPreloadArity() {
  const sourceFile = parseFile(preloadFile)
  if (!sourceFile) return
  const bump = (channel, extra) => {
    if (channel === null || extra <= 0) return
    invokeArity.set(channel, Math.max(invokeArity.get(channel) ?? 0, extra))
  }
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'invoke' &&
        isIpcRendererReference(callee.expression)
      ) {
        const channel = literalChannel(node.arguments[0])
        const rest = node.arguments.slice(1)
        const hasSpread = rest.some((arg) => ts.isSpreadElement(arg))
        bump(channel, hasSpread ? Infinity : rest.length)
      }
      if (ts.isIdentifier(callee) && callee.text === 'streamInvoke') {
        const channel = literalChannel(node.arguments[0])
        const argsArray = node.arguments[2]
        if (argsArray && ts.isArrayLiteralExpression(argsArray)) {
          // streamInvoke 末尾还会自动追加一个 requestId。
          const hasSpread = argsArray.elements.some((element) => ts.isSpreadElement(element))
          bump(channel, hasSpread ? Infinity : argsArray.elements.length + 1)
        } else {
          bump(channel, 1)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
}

/** handler 只有 event 一个参数（或没有参数）时，签名上不存在渲染层数据。 */
function isEventOnlySignature(handler) {
  const params = handler.parameters
  if (params.length === 0) return true
  if (params.length !== 1) return false
  const name = params[0]?.name
  return ts.isIdentifier(name) && /^_?event$/i.test(name.text)
}

function loadAllowlist() {
  if (!fs.existsSync(allowlistFile)) return new Map()
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(allowlistFile, 'utf8'))
  } catch (error) {
    errors.push(`${toRelative(allowlistFile)} 解析失败：${error instanceof Error ? error.message : String(error)}`)
    return new Map()
  }
  const map = new Map()
  for (const entry of parsed.allowlist ?? []) {
    const channel = typeof entry?.channel === 'string' ? entry.channel.trim() : ''
    const reason = typeof entry?.reason === 'string' ? entry.reason.trim() : ''
    if (!channel) {
      errors.push(`${toRelative(allowlistFile)}：allowlist 条目缺少 channel`)
      continue
    }
    if (!reason) {
      errors.push(`${toRelative(allowlistFile)}：allowlist 条目 ${channel} 缺少理由（reason）`)
      continue
    }
    map.set(channel, reason)
  }
  return map
}

function checkFile(file) {
  const sourceFile = parseFile(file)
  if (!sourceFile) return
  const { constStrings, fnNodes } = collectStaticDefs(sourceFile)
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'handle' &&
      isIpcMainReference(node.expression.expression)
    ) {
      const channelNode = node.arguments[0]
      const handlerNode = node.arguments[1]
      const report = (message) => {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
        errors.push(`${toRelative(file)}:${line + 1} ipcMain.handle 注册形态无法静态校验：${message}`)
      }
      if (!channelNode || !handlerNode) {
        report('缺少 channel 或 handler 参数')
        return
      }
      let channel = literalChannel(channelNode)
      if (channel === null && ts.isIdentifier(channelNode)) channel = constStrings.get(channelNode.text) ?? null
      if (channel === null) {
        report('channel 必须是字符串字面量或同文件的字符串常量')
        return
      }
      const previous = registered.get(channel)
      const { line } = sourceFile.getLineAndCharacterOfPosition(channelNode.getStart(sourceFile))
      const location = `${toRelative(file)}:${line + 1}`
      if (previous) errors.push(`${location} 重复注册 ${channel}，首次注册在 ${previous}`)
      else registered.set(channel, location)
      let handler = null
      if (ts.isFunctionLike(handlerNode)) handler = handlerNode
      else if (ts.isIdentifier(handlerNode)) handler = fnNodes.get(handlerNode.text) ?? null
      if (!handler) {
        report(`通道 ${channel} 的 handler 必须是内联函数或同文件可静态解析的函数`)
        return
      }
      if (hasParserCall(handler)) {
        validated.push(channel)
      } else if (isEventOnlySignature(handler) && (invokeArity.get(channel) ?? 0) === 0) {
        validated.push(channel)
      } else {
        unvalidated.push({ channel, file: toRelative(file), line: line + 1 })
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

const allowlist = loadAllowlist()
collectPreloadArity()
walk(electronDir)

const allowed = []
const violations = []
for (const item of unvalidated) {
  if (allowlist.has(item.channel)) allowed.push(item)
  else violations.push(item)
}
for (const channel of allowlist.keys()) {
  if (!unvalidated.some((item) => item.channel === channel)) {
    allowlistEntries.push(channel)
  }
}

if (allowlistEntries.length > 0) {
  for (const channel of allowlistEntries) {
    errors.push(
      `${toRelative(allowlistFile)}：${channel} 已带校验或不存在，allowlist 条目必须删除（名单只留真实豁免）。`,
    )
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(`[check:ipc-schemas] ${error}`)
  process.exit(1)
}

if (violations.length > 0) {
  console.error(`[check:ipc-schemas] 这些 IPC 通道没有校验入参（渲染进程是不可信输入源）：`)
  for (const item of violations) console.error(`  ${item.channel}（${item.file}:${item.line}）`)
  console.error(`[check:ipc-schemas] 在 shared/ipc-schemas.ts 定义 schema 并用 parseIpc(channel, schema, args) 校验。`)
  console.error(`[check:ipc-schemas] 确无外部输入的通道才可进 scripts/ipc-schema-allowlist.json（每条必须带理由）。`)
  process.exit(1)
}

const debt = allowed.length
console.log(
  `[check:ipc-schemas] PASSED（共 ${validated.length + debt} 个通道，${validated.length} 个已校验` +
    `${debt ? `，${debt} 个显式豁免（见 allowlist）` : '，无豁免'}）`,
)
