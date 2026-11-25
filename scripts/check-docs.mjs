import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 用脚本自身位置推仓库根，而不是 process.cwd()：从 scripts/ 里直接运行、或被 workspace
// 子包调用时，cwd 不是仓库根，脚本会静默读到错误路径。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const files = ['README.md', 'src/assets/user-manual.md']
const errors = []

/**
 * 读不到文件不应该让脚本以原始堆栈崩掉：那样既没有「README.md 缺失」这类可操作提示，
 * 后面的检查与汇总输出也全被跳过。统一把失败并入 errors。
 */
function readText(file) {
  try {
    return fs.readFileSync(path.join(root, file), 'utf8')
  } catch (error) {
    errors.push(`无法读取 ${file}：${error.code ?? error.message}`)
    return null
  }
}

/**
 * 手册的 md → html 同步校验。
 *
 * `docs/user-manual.html` 是 `pnpm manual`（scripts/build-manual.mjs）从 `docs/user-manual.md`
 * 生成的产物，却提交在仓库里。此前没有任何门禁：改了 md 忘记重新生成、或有人直接手改 html，
 * 仓库里都会留下「看起来更新过、实际是旧的」手册，而 `pnpm verify` 全绿。
 *
 * 这里不重新渲染 markdown（那会把 marked 变成 check:docs 的依赖，且要复刻 build-manual 的
 * 每一处细节），而是做**内容包含性比对**：把 md 的每一行归一化成一个「关键串」，再验证这个
 * 关键串出现在 html 正文里。任一行缺失就说明两份文件已经漂移。
 *
 * 归一化必须同时作用于两侧，否则会误报。已经踩过的坑（都在真实手册上验证过）：
 * 1) 列表项/引用块的行首标记（`- `、`1. `、`> `）只存在于 md；
 * 2) html 把表格单元格渲染成 `<td>a</td><td>b</td>`，md 里是 `| a | b |` → 统一去掉 `|` 与空白；
 * 3) `settings.json.corrupt-<时间>` 在 html 里是 `&lt;时间&gt;`（在 md 侧像 HTML 标签），
 *    所以必须**先解码实体再剥标签**，顺序反过来这一行会假报缺失；
 * 4) 图片的 alt 文本在 html 里只是属性、不进正文，含图片的行先把图片整段去掉。
 */
const MANUAL_MD = 'docs/user-manual.md'
const MANUAL_HTML = 'docs/user-manual.html'

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' }

function normalizeForSync(text) {
  return text
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ' ')
    .replace(/^\s*>\s*/, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (match) => ENTITIES[match] ?? ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[*`_~|>#]/g, ' ')
    .replace(/\s+/g, '')
    .toLowerCase()
}

/** 太短的行（标题、序号、表格分隔行）在两份文件里都可能重复出现，不能作为同步证据。 */
const MIN_SYNC_KEY_LENGTH = 8

function checkManualSync() {
  const markdown = readText(MANUAL_MD)
  if (markdown === null) return
  // 先判存在再读：readText 的「无法读取 … ENOENT」对这张产物说不出「该怎么办」。
  if (!fs.existsSync(path.join(root, MANUAL_HTML))) {
    errors.push(`${MANUAL_HTML} 缺失：请运行 pnpm manual 生成手册 HTML。`)
    return
  }
  const html = readText(MANUAL_HTML)
  if (html === null) return
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)
  if (body === null) {
    errors.push(`${MANUAL_HTML} 里没有 <body>，无法与 ${MANUAL_MD} 比对内容。`)
    return
  }
  const htmlText = normalizeForSync(body[1])
  const missing = []
  let checked = 0
  let inFence = false
  const lines = markdown.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (line.startsWith('```')) {
      inFence = !inFence
      continue
    }
    // 分隔线（`---`）与表格分隔行（`| --- | --- |`）渲染后不含文本内容。
    if (!inFence && !/[^\s:|-]/.test(line)) continue
    const key = normalizeForSync(line)
    if (key.length < MIN_SYNC_KEY_LENGTH) continue
    checked += 1
    if (!htmlText.includes(key)) missing.push({ line: index + 1, raw: line })
  }
  if (missing.length === 0) return
  errors.push(`${MANUAL_HTML} 与 ${MANUAL_MD} 不同步：${missing.length}/${checked} 行内容在 HTML 里找不到。请运行 pnpm manual 重新生成。`)
  for (const hit of missing.slice(0, 8)) {
    errors.push(`  ${MANUAL_MD}:${hit.line}: 「${hit.raw.length > 60 ? `${hit.raw.slice(0, 60)}…` : hit.raw}」`)
  }
  if (missing.length > 8) errors.push(`  另有 ${missing.length - 8} 行，省略。`)
}

/**
 * 守卫规则表。原来的实现是「硬编码字面量 + includes」：同一件事要写三条枚举
 * （并列项变列表 / 并列项改成列表 / 并列内容改成列表），换个措辞（「并列改成列表」
 * 「并列项改为列表」）照样漏检，空格或「倍」的写法一变「1.98 行高」也漏，
 * 命中时还只报文件名、不给行号。
 * 现在每条规则一条正则，`id` 只用于测试与阅读，`reason` 会原样打给用户。
 */
const RULES = [
  {
    id: 'line-height',
    pattern: /1\.98\s*(?:倍)?\s*行高|line-height:\s*1\.98\b/,
    reason: '默认行高已经改成 1.86',
  },
  {
    id: 'parallel-list',
    pattern: /并列(?:项|内容)?\s*(?:改成|改为|变|变成|转成|拆成|拆为|拆)\s*(?:成)?\s*列表|并列(?:项|内容)?变列表/,
    reason: '读薄稿不再强制拆成列表',
  },
  {
    id: 'generate-notes-button',
    pattern: /✦\s*生成笔记/,
    reason: '按钮已经改名为「✦ 读薄并提炼」',
  },
]

/** 逐行跑规则，返回 { line, text }；带上行号才能直接跳过去改。 */
function findHits(text, pattern) {
  const hits = []
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    global.lastIndex = 0
    let match = global.exec(lines[index])
    while (match !== null) {
      hits.push({ line: index + 1, text: match[0].replace(/\s+/g, ' ').trim() })
      if (match[0].length === 0) global.lastIndex += 1
      match = global.exec(lines[index])
    }
  }
  return hits
}

for (const file of files) {
  const text = readText(file)
  if (text === null) continue
  for (const rule of RULES) {
    for (const hit of findHits(text, rule.pattern)) {
      errors.push(`${file}:${hit.line}: 仍包含「${hit.text}」；${rule.reason}`)
    }
  }
}

// 渲染层提示语单独兜底：它不在上面的文档清单里，但同样会显示给用户。
const notesPanel = readText('src/components/NotesPanel.tsx')
if (notesPanel) {
  for (const hit of findHits(notesPanel, /并列(?:项|内容)?\s*(?:改|变|转)/)) {
    errors.push(`src/components/NotesPanel.tsx:${hit.line}: 仍提示「${hit.text}」；读薄稿不再强制拆成列表`)
  }
}

checkManualSync()

if (errors.length > 0) {
  console.error('[check:docs] 失败')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log('[check:docs] PASSED')
