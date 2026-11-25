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

const forbidden = [
  ['1.98 行高', '默认行高已经改成 1.86'],
  ['并列项变列表', '读薄稿不再强制拆成列表'],
  ['并列项改成列表', '读薄稿不再强制拆成列表'],
  ['并列内容改成列表', '读薄稿不再强制拆成列表'],
  ['✦ 生成笔记', '按钮已经改名为「✦ 读薄并提炼」'],
]

for (const file of files) {
  const text = readText(file)
  if (text === null) continue
  for (const [needle, reason] of forbidden) {
    if (text.includes(needle)) errors.push(`${file}: 仍包含「${needle}」；${reason}`)
  }
}

const notesPanel = readText('src/components/NotesPanel.tsx')
if (notesPanel?.includes('并列改列表')) errors.push('NotesPanel 仍提示「并列改列表」')

if (errors.length > 0) {
  console.error('[check:docs] 失败')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log('[check:docs] PASSED')
