import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

import { ELECTRON_EXTERNALS } from './externals.mjs'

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

const TEST_FILE = /\.test\.(?:ts|mts|js|mjs|cjs)$/

/**
 * 递归收集测试入口。
 *
 * 原来只 `readdirSync(tests/)` 顶层、只认 `.test.ts`：`tests/` 下将来出现的子目录
 * （例如 `tests/e2e/*.test.ts`）或其它后缀会被**静默跳过**，于是「全绿」其实是没跑。
 * 这里改成递归 + 多后缀，并对跳过的文件留一行汇总，避免再次出现假绿。
 */
function collectTests(dir, prefix = '') {
  const found = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      found.push(...collectTests(path.join(dir, entry.name), rel))
      continue
    }
    if (TEST_FILE.test(entry.name)) found.push(rel)
  }
  return found
}

const entries = collectTests(sourceDir).sort()

/** 后缀像测试但没被收进来的文件（例如 `foo.test.tsx`），提示一句，别静默。 */
const skippedTests = entries.length
  ? fs
      .readdirSync(sourceDir, { recursive: true })
      .map((name) => String(name))
      .filter((name) => /(?:^|\/)[^/]*\.test\./.test(name) && !TEST_FILE.test(name))
  : []

if (entries.length === 0) {
  console.error(`没有找到 ${path.join('tests', '*.test.ts')}`)
  process.exit(1)
}
if (skippedTests.length > 0) {
  console.warn(`[test] 跳过这些后缀不在白名单里的测试文件：${skippedTests.join('、')}`)
}

/**
 * 打包并发上限。每个入口都是独立、无依赖的 bundle，但 esbuild 的 JS API 共用同一个服务进程，
 * 一次全铺开反而互相抢：实测 120 个入口（本机 M 系列）串行 4546ms、不限并发 3960ms、
 * 限 4 路 3338ms、限 8 路 2998ms、限 16 路 2876ms。不限并发几乎追平串行，所以取 8 路——
 * 约 1.5x 提速，同时把同时打开的句柄/内存压在可控范围（限 16 只再快 4%，不值得）。
 */
const BUILD_CONCURRENCY = 8

/**
 * 失败信息必须带上是哪个入口：esbuild 抛的 `Error` 里只有 `errors[]`（含 file/line/text），
 * `message` 常常只是一句 "Build failed with 1 error"，并发时更会丢失归属，
 * 定位时得自己猜是哪个测试文件编译不过。
 */
function describeBuildError(error, entry) {
  const details = Array.isArray(error?.errors)
    ? error.errors
        .map((item) => {
          const where = item.location
            ? `${item.location.file}:${item.location.line}:${item.location.column}`
            : entry
          return `${where} ${item.text}`
        })
        .join('\n  ')
    : ''
  const message = error instanceof Error ? error.message : String(error)
  return `[test] 打包测试入口失败：tests/${entry}${details ? `\n  ${details}` : `\n  ${message}`}`
}

/** 固定数量的 worker 从同一个游标取活，`outputs` 保持与 `entries` 同序。 */
async function buildAll() {
  const outputs = new Array(entries.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < entries.length) {
      const index = cursor
      cursor += 1
      const entry = entries[index]
      const outfile = path.join(outDir, entry.replace(/\.(?:ts|mts|js|mjs)$/, '.cjs'))
      fs.mkdirSync(path.dirname(outfile), { recursive: true })
      try {
        await build({
          entryPoints: [path.join(sourceDir, entry)],
          outfile,
          bundle: true,
          platform: 'node',
          format: 'cjs',
          target: 'node22',
          // 与生产构建同一份清单（scripts/externals.mjs），否则测试打包的外部依赖集合
          // 会静默落后于生产打包，引入语义索引之类的模块时才会在 esbuild 阶段炸掉。
          external: ELECTRON_EXTERNALS,
          sourcemap: 'inline',
          logLevel: 'warning',
        })
      } catch (error) {
        throw new Error(describeBuildError(error, entry), { cause: error })
      }
      outputs[index] = outfile
    }
  }
  await Promise.all(Array.from({ length: Math.min(BUILD_CONCURRENCY, entries.length) }, worker))
  return outputs
}

let outputs
try {
  outputs = await buildAll()
} catch (error) {
  // 未处理拒绝时 Node 只打堆栈、退出码不可控；这里显式收口成 1，
  // 并保证提示里已经带了失败的入口名。
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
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
