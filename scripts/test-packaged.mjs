import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { electronEnv } from './electron-env.mjs'

if (process.platform !== 'darwin') {
  console.error('[packaged] 当前只验证 macOS 产物。')
  process.exit(1)
}

const RELEASE_DIR = 'release'
/**
 * 冒烟测试的超时预算。冷缓存下 onnxruntime 首次加载模型 + 建向量索引会到分钟级，
 * 120s 是按这个最慢路径留的经验值；超时与「用例失败」用不同退出码区分（124 vs 1）。
 */
const SMOKE_TIMEOUT_MS = 120_000
const TIMEOUT_EXIT_CODE = 124

/** 目录读不到时给出可执行的建议，而不是抛一条与真实原因无关的 ENOENT 堆栈。 */
function readDir(dir, hint) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[packaged] 无法读取 ${dir}：${message}`)
    if (hint) console.error(`[packaged] ${hint}`)
    process.exit(1)
  }
}

if (!fs.existsSync(RELEASE_DIR)) {
  // 全新 clone / CI 未构建 / 产物被清理时都会走到这里：
  // 原来直接 readdirSync 会裸抛 ENOENT，下面精心写的提示永远不会被打印。
  console.error(`[packaged] 找不到 ${RELEASE_DIR}/ 目录，请先运行 pnpm dist:mac。`)
  process.exit(1)
}

// electron-builder 多 arch 构建会同时产出 mac/（x64）与 mac-arm64/，两边 .app 同名，
// 而 readdirSync 的返回顺序不保证 —— 原实现直接 `[0]`，可能挑到与本机架构不匹配的产物
// （Apple Silicon 上跑 x64 靠 Rosetta 兜底、x64 机器上跑 arm64 直接崩），且失败信息与真实原因脱节。
const apps = []
for (const entry of readDir(RELEASE_DIR, '请先运行 pnpm dist:mac。')) {
  if (!entry.isDirectory() || !entry.name.startsWith('mac')) continue
  const archDir = path.join(RELEASE_DIR, entry.name)
  for (const inner of readDir(archDir, '请先运行 pnpm dist:mac。')) {
    if (inner.isDirectory() && inner.name.endsWith('.app')) {
      apps.push({ archDir: entry.name, appDir: path.join(archDir, inner.name) })
    }
  }
}

if (apps.length === 0) {
  console.error('[packaged] 找不到 release/mac-*/*.app，请先运行 pnpm dist:mac。')
  process.exit(1)
}

// universal 包同时适配两种架构，始终算匹配。
const wantsArm = process.arch === 'arm64'
const matching = apps.filter(
  (item) => item.archDir.includes('universal') || item.archDir.includes('arm64') === wantsArm,
)
const candidates = matching.length > 0 ? matching : apps

if (candidates.length > 1) {
  console.error('[packaged] release/ 下有多个 .app，无法确定要冒烟哪一个：')
  for (const item of candidates) console.error(`  - ${item.appDir}`)
  console.error('[packaged] 请清理 release/ 只保留当前架构的产物（pnpm dist:mac）后重试。')
  process.exit(1)
}

if (matching.length === 0) {
  console.error(
    `[packaged] 注意：release/ 里没有与本机架构（${process.arch}）匹配的产物，` +
      `改用 ${candidates[0].archDir}/ 冒烟，可能依赖 Rosetta 兜底。`,
  )
}

const { appDir } = candidates[0]

/**
 * 可执行文件名不能靠「bundle 名 == CFBundleExecutable」推导：
 * 一旦配置了 `mac.executableName`（或与 productName 不同、含空格），原实现就会误报
 * 「找不到可执行文件」而产物本身是完整的。以 Info.plist 为准，读不到再退化为 Contents/MacOS 下第一个文件。
 */
function resolveExecutable(bundleDir) {
  const macosDir = path.join(bundleDir, 'Contents', 'MacOS')
  const plistPath = path.join(bundleDir, 'Contents', 'Info.plist')
  try {
    const plist = fs.readFileSync(plistPath, 'utf8')
    const match = plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/)
    if (match) {
      const candidate = path.join(macosDir, match[1].trim())
      if (fs.existsSync(candidate)) return candidate
      console.error(`[packaged] Info.plist 的 CFBundleExecutable 指向不存在的文件：${candidate}`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[packaged] 无法解析 ${plistPath}：${message}`)
  }
  try {
    const entries = fs.readdirSync(macosDir, { withFileTypes: true }).filter((entry) => !entry.isDirectory())
    if (entries.length > 0) {
      if (entries.length > 1) {
        console.error(`[packaged] Contents/MacOS 下有多个可执行文件，取第一个：${entries[0].name}`)
      }
      return path.join(macosDir, entries[0].name)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[packaged] 无法读取 ${macosDir}：${message}`)
  }
  return null
}

const executable = resolveExecutable(appDir)
if (!executable) {
  console.error(`[packaged] 在 ${appDir} 里找不到可执行文件（Contents/MacOS 为空）。`)
  process.exit(1)
}
const resources = path.join(appDir, 'Contents', 'Resources')
if (!fs.existsSync(path.join(resources, 'app.asar.unpacked'))) {
  console.error('[packaged] 安装包缺少 asar.unpacked 资源（onnxruntime / canvas / pdfjs）。')
  process.exit(1)
}

// detached 让子进程自成进程组：Electron 的 GPU/Renderer/Utility 子进程能一起收掉，
// 否则只 kill 主进程会让它们短暂残留。
const child = spawn(executable, ['--smoke-test'], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: electronEnv({ THINREAD_HEADLESS: '1' }),
  detached: true,
})

let timedOut = false
const killTree = (signal) => {
  if (!child.pid) return
  try {
    // 负 pid = 整个进程组。
    process.kill(-child.pid, signal)
  } catch (error) {
    try {
      child.kill(signal)
    } catch (innerError) {
      // 进程组已经消失，无需处理。
    }
  }
}

const timer = setTimeout(() => {
  timedOut = true
  console.error(`[packaged] 冒烟测试超时（${SMOKE_TIMEOUT_MS}ms），先 SIGTERM 再兜底 SIGKILL`)
  killTree('SIGTERM')
  setTimeout(() => killTree('SIGKILL'), 5_000).unref()
}, SMOKE_TIMEOUT_MS)

const code = await new Promise((resolve) => {
  child.on('error', (error) => {
    // 丢掉 error 对象会让 EACCES / ENOENT / 未签名被系统拒绝 与冒烟用例失败混成同一个 (exit 1)。
    console.error(`[packaged] 启动失败：${error instanceof Error ? error.message : String(error)}`)
    resolve(1)
  })
  child.on('exit', (exitCode, signal) => {
    if (exitCode !== null) {
      resolve(exitCode)
      return
    }
    if (timedOut) {
      resolve(TIMEOUT_EXIT_CODE)
      return
    }
    // 被信号杀死时 exitCode 为 null，原来被 `?? 1` 兜成 1，日志里看不出是「被信号杀掉」。
    const signalNumber = signal ? os.constants.signals[signal] : undefined
    console.error(`[packaged] 冒烟进程被信号 ${signal || '未知'} 终止`)
    resolve(signalNumber ? 128 + signalNumber : 1)
  })
})
clearTimeout(timer)

if (code === 0) {
  console.log(`[packaged] PASSED ${appDir}`)
} else if (code === TIMEOUT_EXIT_CODE) {
  console.error(`[packaged] FAILED 超时（${SMOKE_TIMEOUT_MS}ms 后被终止）：${appDir}`)
} else {
  console.error(`[packaged] FAILED (exit ${code}) ${appDir}`)
}
process.exit(code)
