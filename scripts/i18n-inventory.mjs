import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 扫描渲染层里的中文文案，输出迁移清单（AI 提示词在主进程，不属于 UI 翻译范围）。
 * 只做静态统计，不改源码：用于估算 i18n 工作量和按文件分批迁移。
 *
 * 统计口径（改动理由见 code-review-2026-11-25 的 misc #55 / #56）：
 * - 先按字符扫描剥离注释（保留换行和长度，行号不变），再对**全文**扫字符串：
 *   逐行扫会漏掉跨行模板字符串，注释里的引号又会被当成文案计入；
 * - 模板字符串的 `${...}` 插值按代码继续扫，内外层字面量各算各的
 *   （否则 `` `${t('页边')}-${title}` `` 整条会被当成一条未翻译文案）；
 * - JSX 文本节点（`<p>确定</p>`）单独扫一遍，不再只认带引号的字面量；
 * - 「已包进 t(...)」的判定从「当前行前缀以 `t(` 结尾」改成按标识符回溯：
 *   既不会再把 `ctx.fillText('页边 · ThinRead')` 误判成已翻译，
 *   也不会漏掉 Prettier 折行后的 `t(\n  '…'`。
 *
 * 环境变量（便于验证/测试，也避免随手跑一次就改到 docs/）：
 * - `I18N_SCAN_ROOTS`：冒号分隔的扫描根，默认 `<repo>/src`
 * - `I18N_SCAN_EXCLUDE`：冒号分隔的排除目录名，默认 `node_modules:stories`
 * - `I18N_INVENTORY_OUT`：报告输出路径，默认 `<repo>/docs/i18n-inventory.json`
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const CJK = /[\u3400-\u9fff]/
const FILE_EXT = new Set(['.ts', '.tsx', '.mjs'])
/** 只有空白/数字/标点的「文案」不算待翻译。 */
const INVISIBLE_ONLY = /^[\s\d\p{P}]+$/u
/** 形如 `.x`、`:` 这类 JSX 文本过滤器认为不是自然语言的片段。 */
const CODE_LIKE = /[=;()[\]{}]/

function envList(name, fallback) {
  const raw = (process.env[name] || '').trim()
  if (!raw) return fallback
  return raw
    .split(':')
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * 把注释替换成等长空白（换行保留），字符串/模板字符串内容原样留着。
 * 这样后面既可以按全文扫字面量，也能继续用偏移量算行号。
 */
function stripComments(source) {
  const out = []
  let index = 0
  let state = 'code'
  let quote = ''
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (state === 'code') {
      if (char === '/' && next === '/') {
        state = 'line'
        out.push('  ')
        index += 2
        continue
      }
      if (char === '/' && next === '*') {
        state = 'block'
        out.push('  ')
        index += 2
        continue
      }
      if (char === '"' || char === '`' || (char === "'" && startsString(source, index))) {
        quote = char
        state = 'string'
        out.push(char)
        index += 1
        continue
      }
      // 正则字面量要整段照抄：`/[\\/:*?"<>|]/` 里的引号和 `\/` 既不是字符串也不是注释，
      // 不识别的话一个 `"` 会把它后面的半个文件都吞成「一个字符串」。
      if (char === '/' && startsRegex(source, index)) {
        const regexEnd = skipRegex(source, index)
        out.push(source.slice(index, regexEnd))
        index = regexEnd
        continue
      }
      out.push(char)
      index += 1
      continue
    }
    if (state === 'line') {
      out.push(char === '\n' ? char : ' ')
      if (char === '\n') state = 'code'
      index += 1
      continue
    }
    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code'
        out.push('  ')
        index += 2
        continue
      }
      out.push(char === '\n' ? char : ' ')
      index += 1
      continue
    }
    // string
    if (char === '\\') {
      out.push(char, next === undefined ? '' : next)
      index += 2
      continue
    }
    if (char === quote) state = 'code'
    out.push(char)
    index += 1
  }
  return out.join('')
}

/**
 * JSX 文本里的撇号（`don't`）不是字符串起始，否则一个撇号会把后面一大段吞进「字符串」。
 * 判据只看紧邻的前一个字符：`return '中文'` 前面是空格（仍是字符串字面量），
 * 而 JSX 文本里的撇号一定紧贴字母（`don't`）。
 */
function startsString(source, index) {
  const before = source[index - 1]
  return before === undefined || !/[A-Za-z]/.test(before)
}

/** `/` 前面出现这些关键字时它是正则起始，而不是除号。 */
const REGEX_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'instanceof',
  'do',
  'else',
  'yield',
  'await',
  'throw',
])

/**
 * 判断 index 处的 `/` 是正则字面量的起始还是除号。
 * 只看紧邻的非空白字符：标识符/数字/`)`/`]`/`}` 之后是除号，其余位置是正则；
 * 另外 `return /re/` 这类关键字后面也是正则。
 */
function startsRegex(source, index) {
  let cursor = index - 1
  while (cursor >= 0 && (source[cursor] === ' ' || source[cursor] === '\t' || source[cursor] === '\n')) cursor -= 1
  if (cursor < 0) return true
  const before = source[cursor]
  if (!/[A-Za-z0-9_$)\]}]/.test(before)) return true
  if (!/[A-Za-z0-9_$]/.test(before)) return false
  let wordEnd = cursor + 1
  while (cursor >= 0 && /[A-Za-z0-9_$]/.test(source[cursor])) cursor -= 1
  return REGEX_KEYWORDS.has(source.slice(cursor + 1, wordEnd))
}

/** 返回正则字面量结束后的位置；解析不出（多半是除号）就只前进一个字符。 */
function skipRegex(source, index) {
  let cursor = index + 1
  let inClass = false
  while (cursor < source.length) {
    const char = source[cursor]
    if (char === '\\') {
      cursor += 2
      continue
    }
    if (char === '\n') return index + 1
    if (char === '[') inClass = true
    else if (char === ']') inClass = false
    else if (char === '/' && !inClass) {
      cursor += 1
      while (cursor < source.length && /[a-z]/i.test(source[cursor])) cursor += 1
      return cursor
    }
    cursor += 1
  }
  return index + 1
}

/**
 * 判断 index 处的字面量是不是 `t(...)` 的实参。
 * 回溯：先跳过空白找 `(`，再跳过空白找标识符结尾的 `t`，并且 `t` 前面不是标识符字符
 * （这样 `fillText(` / `emit(` / `format(` 不会被当成已翻译）。
 */
function isTranslatedCall(code, index) {
  let cursor = index - 1
  while (cursor >= 0 && /\s/.test(code[cursor])) cursor -= 1
  if (cursor < 0 || code[cursor] !== '(') return false
  cursor -= 1
  while (cursor >= 0 && /\s/.test(code[cursor])) cursor -= 1
  if (cursor < 0 || code[cursor] !== 't') return false
  const before = code[cursor - 1]
  return before === undefined || !/[A-Za-z0-9_$]/.test(before)
}

function addLiteral(code, start, end, value, shape, style, found, ranges) {
  ranges.push([start, end])
  const text = style === 'template' ? value.replace(/\s+/g, ' ').trim() : value
  if (!text || !CJK.test(text)) return
  if (INVISIBLE_ONLY.test(text)) return
  // `item.label === '每日自动备份'` 这类比较用的常量是标识符，不是可见文案
  // （真正的展示文本在同一行由 t('每日自动备份') 给出）。
  if (isComparisonOperand(code, start)) return
  found.push({ value: text, translated: isTranslatedCall(code, start), shape })
}

/** 字面量前面是 `===` / `!==` / `==` / `!=` / `case` 时，它被当作值比较而不是展示文案。 */
function isComparisonOperand(code, index) {
  const before = code.slice(Math.max(0, index - 16), index).trimEnd()
  return /(===|!==|==|!=|case)$/.test(before)
}

/** 扫一段代码，收集字符串字面量；`stopAtBrace` 用于模板 `${...}` 插值内部。 */
function scanCode(code, index, end, found, ranges, stopAtBrace) {
  let cursor = index
  let depth = 0
  while (cursor < end) {
    const char = code[cursor]
    if (stopAtBrace) {
      if (char === '{') depth += 1
      else if (char === '}') {
        if (depth === 0) return cursor
        depth -= 1
      }
    }
    if (char === '"' || char === "'") {
      cursor = readQuoted(code, cursor, end, char, found, ranges)
      continue
    }
    if (char === '`') {
      cursor = readTemplate(code, cursor, end, found, ranges)
      continue
    }
    if (char === '/' && startsRegex(code, cursor)) {
      cursor = skipRegex(code, cursor)
      continue
    }
    cursor += 1
  }
  return end
}

function readQuoted(code, index, end, quote, found, ranges) {
  let cursor = index + 1
  while (cursor < end) {
    const char = code[cursor]
    if (char === '\\') {
      cursor += 2
      continue
    }
    if (char === quote) {
      addLiteral(code, index, cursor + 1, code.slice(index + 1, cursor), 'string', 'quoted', found, ranges)
      return cursor + 1
    }
    // 换行说明这个引号不是字符串起始（多半是 JSX 文本里的撇号），别把整段吞掉。
    if (char === '\n') return cursor
    cursor += 1
  }
  return cursor
}

function readTemplate(code, index, end, found, ranges) {
  let cursor = index + 1
  let chunkStart = cursor
  while (cursor < end) {
    const char = code[cursor]
    if (char === '\\') {
      cursor += 2
      continue
    }
    if (char === '`') {
      addLiteral(code, index, cursor + 1, code.slice(chunkStart, cursor), 'string', 'template', found, ranges)
      return cursor + 1
    }
    if (char === '$' && code[cursor + 1] === '{') {
      addLiteral(code, index, cursor + 1, code.slice(chunkStart, cursor), 'string', 'template', found, ranges)
      const innerEnd = scanCode(code, cursor + 2, end, found, ranges, true)
      cursor = innerEnd + 1
      chunkStart = cursor
      continue
    }
    cursor += 1
  }
  addLiteral(code, index, end, code.slice(chunkStart, end), 'string', 'template', found, ranges)
  return end
}

/**
 * JSX 文本节点：`>` 与 `<` 之间没有被引号包住的可见文案。
 * 只保留「像自然语言」的片段（无 `=`/`;`/括号、长度有限），
 * 避免把 `if (a > b)` 这类比较表达式当成文案。
 */
function scanJsxText(code, found, ranges) {
  const pattern = />([^<>{}]+)</g
  for (const match of code.matchAll(pattern)) {
    const start = match.index + 1
    if (ranges.some(([from, to]) => start >= from && start < to)) continue
    const value = match[1].replace(/\s+/g, ' ').trim()
    if (!value || !CJK.test(value)) continue
    if (INVISIBLE_ONLY.test(value) || CODE_LIKE.test(value)) continue
    if (value.length > 200) continue
    found.push({ value, translated: false, shape: 'jsx-text' })
  }
}

function scanSource(text) {
  const code = stripComments(text)
  const found = []
  const ranges = []
  scanCode(code, 0, code.length, found, ranges, false)
  scanJsxText(code, found, ranges)
  return found
}

function scanFile(file, collector) {
  const found = scanSource(fs.readFileSync(file, 'utf8'))
  let count = 0
  for (const item of found) {
    if (item.translated) continue
    collector.unique.add(item.value)
    collector.byShape[item.shape] = (collector.byShape[item.shape] || 0) + 1
    count += 1
  }
  if (count > 0) collector.byFile.set(file, count)
  return count
}

function walk(dir, exclude, collector) {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (exclude.has(entry.name)) continue
      total += walk(full, exclude, collector)
      continue
    }
    if (!FILE_EXT.has(path.extname(entry.name))) continue
    if (full.endsWith(path.join('lib', 'i18n.ts'))) continue
    total += scanFile(full, collector)
  }
  return total
}

const roots = envList('I18N_SCAN_ROOTS', [path.join(repoRoot, 'src')])
const exclude = new Set(envList('I18N_SCAN_EXCLUDE', ['node_modules', 'stories']))
const outFile = (process.env.I18N_INVENTORY_OUT || '').trim() || path.join(repoRoot, 'docs', 'i18n-inventory.json')

const collector = { unique: new Set(), byFile: new Map(), byShape: {} }
let total = 0
for (const root of roots) {
  const resolved = path.isAbsolute(root) ? root : path.resolve(repoRoot, root)
  if (fs.existsSync(resolved)) total += walk(resolved, exclude, collector)
}

const displayPath = (full) => {
  const relative = path.relative(repoRoot, full)
  return relative.startsWith('..') ? full : relative
}

const report = {
  generatedAt: new Date().toISOString(),
  totalLiterals: total,
  uniqueStrings: collector.unique.size,
  byShape: collector.byShape,
  byFile: Object.fromEntries([...collector.byFile.entries()].sort((a, b) => b[1] - a[1]).map(([file, count]) => [displayPath(file), count])),
  strings: [...collector.unique].sort(),
}

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log(
  `[i18n] ${total} 处中文字面量，${collector.unique.size} 条唯一文案，覆盖 ${collector.byFile.size} 个文件 → ${displayPath(outFile)}`,
)
console.log(`[i18n] 来源分布：${JSON.stringify(collector.byShape)}`)
