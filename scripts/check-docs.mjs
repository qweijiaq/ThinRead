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

if (errors.length > 0) {
  console.error('[check:docs] 失败')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log('[check:docs] PASSED')
