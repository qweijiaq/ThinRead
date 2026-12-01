import fs from 'node:fs'

import electronPath from 'electron'

import { packageDataDir } from './electron-env.mjs'
import { assertElectronPath, resolveTimeout, runElectron } from './run-electron.mjs'

const dataDir = (process.env.THINREAD_DATA_DIR || '').trim() || packageDataDir()

// 启动前的显式校验。原来直接拿 electronPath / dataDir 去 spawn：
// 1) electron 装坏时默认导出可能是异常对象而不是路径字符串，`spawn()` 会同步抛
//    ERR_INVALID_ARG_TYPE，`child.on('error')` 根本来不及挂上，脚本以**未捕获异常**退出；
// 2) dataDir 不存在时 Electron 会自己初始化一份空数据目录，然后评测只报
//    「请先在设置里配置真实模型和 API Key」，看不出是目录压根指错了。
// 注意这个脚本默认就指向真实 userData：real eval 要读真实设置里的 API Key 跑真实模型，
// 换临时目录会恒定失败，所以这里不改成临时目录，而是把「用的是哪个目录」明确打出来。
if (!assertElectronPath(electronPath, 'eval-real')) process.exit(1)
if (!fs.existsSync(dataDir)) {
  console.error(
    `[eval-real] 数据目录不存在：${dataDir}\n` +
      '  real eval 需要读真实设置里的模型配置与 API Key。请先启动应用完成配置，' +
      '或用 THINREAD_DATA_DIR 指向已有数据目录。',
  )
  process.exit(1)
}
console.log(`[eval-real] 数据目录：${dataDir}（评测报告会写在该目录下）`)

// electron/eval-real.ts 里每个 fixture 的 AbortSignal 上限：常规样章 180s，
// B5 扩容后的长篇样章（>40k 字）420s、中英混排 240s，串行跑完还要加上
// Electron 启动与写报告的余量。原来固定 600s：慢网络下内部评测明明还能跑完，
// 外层就先把进程 SIGKILL 了，已完成的结果整段丢失。可按需用环境变量覆盖。
const PER_FIXTURE_TIMEOUT_MS = 180_000
const LONG_FIXTURE_TIMEOUT_MS = 420_000
const MIXED_FIXTURE_TIMEOUT_MS = 240_000
// 3 个既有短样章 + 长篇 + 中英混排，与 electron/eval-real.ts 的 FIXTURES 保持一致。
const DEFAULT_TIMEOUT_MS =
  PER_FIXTURE_TIMEOUT_MS * 3 + LONG_FIXTURE_TIMEOUT_MS + MIXED_FIXTURE_TIMEOUT_MS + PER_FIXTURE_TIMEOUT_MS
const timeoutMs = resolveTimeout('eval-real', 'THINREAD_EVAL_TIMEOUT_MS', DEFAULT_TIMEOUT_MS)

const code = await runElectron({
  tag: 'eval-real',
  electronPath,
  dataDir,
  flags: ['--eval-real'],
  timeoutMs,
  timeoutEnv: 'THINREAD_EVAL_TIMEOUT_MS',
})

process.exit(code)
