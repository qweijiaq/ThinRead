import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

// 仓库根由本文件位置推导：脚本只能通过 `pnpm test`（cwd=仓库根）间接执行，
// 直接 `node scripts/run-tests.mjs` 或在 cwd 不是根目录的 CI 里跑时，
// 相对路径会以 ENOENT 原始堆栈的形式炸掉，看不出是「跑错目录」。
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const sourceDir = path.join(repoRoot, 'tests')
const outDir = path.join(repoRoot, '.test-build')

if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
  console.error(`找不到测试目录：${sourceDir}（当前工作目录：${process.cwd()}）`)
  process.exit(1)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const entries = fs
  .readdirSync(sourceDir)
  .filter((name) => name.endsWith('.test.ts'))
  .sort()

if (entries.length === 0) {
  console.error(`没有找到 ${path.join('tests', '*.test.ts')}`)
  process.exit(1)
}

const outputs = []
for (const entry of entries) {
  const outfile = path.join(outDir, entry.replace(/\.ts$/, '.cjs'))
  await build({
    entryPoints: [path.join(sourceDir, entry)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron', '@napi-rs/canvas', 'pdfjs-dist', 'pdfjs-dist/*', 'mermaid'],
    sourcemap: 'inline',
    logLevel: 'warning',
  })
  outputs.push(outfile)
}

// cwd 固定为仓库根：用例里大量 `path.join(process.cwd(), ...)`，
// 换目录执行时不该因为「脚本能跑起来」而让所有用例读错路径。
const child = spawn(process.execPath, ['--test', ...outputs], { cwd: repoRoot, stdio: 'inherit' })
child.on('error', (error) => {
  // 没有 error 监听时 spawn 失败会以未捕获异常终止父进程，退出码不可控。
  console.error('[test] 无法启动测试进程', error)
  process.exit(1)
})
child.on('exit', (code, signal) => {
  if (signal) {
    // code 为 null 时统一返回 1 会把 OOM / 被 kill / CI 取消伪装成「断言失败」。
    console.error(`[test] 测试进程被信号 ${signal} 终止（不是断言失败：常见原因是 OOM、手动 kill 或 CI 取消）`)
    process.exit(1)
  }
  process.exit(code ?? 1)
})
