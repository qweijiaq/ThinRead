import fs from 'node:fs'

import { build } from 'esbuild'

import { ELECTRON_EXTERNALS } from './externals.mjs'

/**
 * sourcemap 与打包配置必须一致：`package.json` 的 `build.files` 用排除规则把地图文件
 * 挡在安装包外。原来无条件 `sourcemap: true`，正式包里于是留下指向不存在文件的
 * `//# sourceMappingURL=`——崩溃堆栈看着能还原、实际还原不了，排障时容易误判。
 * 现在默认不产出，只在本地调试主进程时用 `ELECTRON_SOURCEMAP=1` 显式打开
 * （`pnpm dev` 会自动带上，见 scripts/dev.mjs）。
 */
const SOURCEMAP = process.env.ELECTRON_SOURCEMAP === '1'

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: SOURCEMAP,
  logLevel: 'info',
  // 外部依赖清单与测试构建共用 scripts/externals.mjs，两处不允许各写一份。
  external: ELECTRON_EXTERNALS,
}

/**
 * 每个入口单独包一层，失败时给出中文提示 + 固定退出码。
 * 原来两个 `await build()` 裸调用：失败只会冒出 esbuild 的原始 error 对象与未处理拒绝的堆栈，
 * 而且一旦以后在两个 build 之后再追加步骤（复制产物、写版本号），未处理拒绝会让后续逻辑
 * 静默跳过。现在失败即 `exit 1`，不会带着半成品继续往下跑。
 */
async function bundle(target, options) {
  try {
    await build({ ...shared, ...options })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[build:electron] ${target} 打包失败：${message}`)
    const details = Array.isArray(error?.errors) ? error.errors : []
    for (const detail of details) {
      const where = detail?.location?.file ? `（${detail.location.file}:${detail.location.line ?? 0}）` : ''
      console.error(`  - ${detail?.text ?? '未知错误'}${where}`)
    }
    if (details.length === 0) console.error('  常见原因：依赖未安装（pnpm install）、入口文件被移动或改名。')
    process.exit(1)
  }
}

/**
 * 构建前清空 dist-electron：产物目录不在 git 里、也没人清理，旧文件（改名后的入口、
 * 上一版留下的 .map）会被 `build.files` 里 dist-electron 的整目录规则原样打进安装包。
 * 失败时也只是少了旧产物，不会带着半成品继续打包。
 */
fs.rmSync('dist-electron', { recursive: true, force: true })

/**
 * main 与 preload 是两次互不依赖的构建（不同入口、不同输出文件），并行发出即可——顺序
 * await 时耗时接近两者之和，而两次 esbuild 之间没有任何数据依赖。
 *
 * 失败语义仍然一致：任一侧出错都会走 `bundle` 里的中文提示 + `process.exit(1)`，进程不会
 * 带着半成品继续往下跑；产物的完整性由上面那次 `rmSync('dist-electron')` 保证——目录每次
 * 都从空开始重建，不会被上一次的残留或这一次的中断污染。
 *
 * 收益要说实话：这次并行**省不下多少**。单独计时（各 5 次）main 66–97ms（产出的 main.cjs
 * 有 5.9MB），preload 只有 1.8–4.6ms，端到端串行 126.1ms → 并行 131.8ms（6 次中位数，
 * 差异在噪音里）。保留这个改动的理由是结构本身：两个 task 没有依赖，串行等只是白白多一次
 * 往返；等 preload 长大（或以后再加第三个入口）时，串行才会真的变成两倍。
 */
await Promise.all([
  bundle('主进程（electron/main.ts）', {
    entryPoints: ['electron/main.ts'],
    outfile: 'dist-electron/main.cjs',
    format: 'cjs',
  }),
  bundle('preload（electron/preload.ts）', {
    entryPoints: ['electron/preload.ts'],
    outfile: 'dist-electron/preload.cjs',
    format: 'cjs',
  }),
])

console.log('[build:electron] 完成：dist-electron/main.cjs、dist-electron/preload.cjs')

fs.copyFileSync('electron/picker.cjs', 'dist-electron/picker.cjs')
