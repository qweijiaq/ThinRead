import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import electronPath from 'electron'

import { electronEnv, packageDataDir } from './electron-env.mjs'

// 正式实例的 userData 目录统一由 electron-env.mjs 推导（含 Windows 的 %APPDATA%
// 与 Linux 的 XDG_CONFIG_HOME），避免每个脚本各抄一份平台分支。
const prodDir = packageDataDir()
const sameDir = (left, right) => path.resolve(left) === path.resolve(right)

const explicitDir = (process.env.THINREAD_DATA_DIR || '').trim()
let dataDir
let cleanup = null

if (explicitDir) {
  if (sameDir(explicitDir, prodDir) && process.env.THINREAD_E2E_ALLOW_PROD !== '1') {
    // 传了 --data-dir 就会跳过单实例锁（见 electron/main.ts 的 isolatedRun），
    // 和正在运行的正式实例并发写同一份 userData 是本地数据损坏的典型来源。
    console.error(`[e2e-real] 拒绝在正式数据目录上运行：${prodDir}`)
    console.error('[e2e-real] 请改用隔离目录，或设置 THINREAD_E2E_ALLOW_PROD=1 明确接受这个风险。')
    process.exit(1)
  }
  dataDir = explicitDir
  console.log(`[e2e-real] 使用指定的数据目录：${dataDir}`)
} else {
  // 默认在临时目录里建副本：只复制 settings.json（这样能复用真实 API Key 配置），
  // 写入只落在临时目录，正式配置永远不被测试改写。
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinread-e2e-'))
  const settingsPath = path.join(prodDir, 'settings.json')
  if (fs.existsSync(settingsPath)) {
    fs.copyFileSync(settingsPath, path.join(dataDir, 'settings.json'))
    console.log('[e2e-real] 已复制 settings.json 到临时目录（正式配置只读）')
  }
  cleanup = () => fs.rmSync(dataDir, { recursive: true, force: true })
  console.log(`[e2e-real] 隔离数据目录：${dataDir}`)
}

const child = spawn(electronPath, ['.', `--data-dir=${dataDir}`, '--e2e-real'], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: electronEnv(),
})
const timer = setTimeout(() => {
  console.error('[e2e-real] 超时')
  child.kill('SIGKILL')
}, 420_000)

const code = await new Promise((resolve) => {
  child.on('error', (error) => {
    console.error('[e2e-real] 启动失败', error)
    resolve(1)
  })
  child.on('exit', (exitCode) => resolve(exitCode ?? 1))
})
clearTimeout(timer)
if (code === 0 && cleanup) cleanup()
if (code !== 0 && cleanup) console.error(`[e2e-real] 失败时保留数据目录便于排查：${dataDir}`)
process.exit(code)
