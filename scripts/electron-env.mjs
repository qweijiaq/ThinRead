import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Electron 在 ELECTRON_RUN_AS_NODE=1 时会以 Node 模式启动，主进程里的
 * `app`/`BrowserWindow` 都不存在。这个变量经常从外部 shell 或 IDE 泄漏进来，
 * 所以所有启动 Electron 的脚本都从这里取环境，显式清掉它。
 */
const RUN_AS_NODE = 'ELECTRON_RUN_AS_NODE'

export function electronEnv(extra = {}) {
  const env = { ...process.env, ...extra }
  // 逐键按大小写不敏感比对，而不是只 `delete env.ELECTRON_RUN_AS_NODE`：
  // Windows 上环境变量名本身大小写不敏感，`electron_run_as_node`、
  // `Electron_Run_As_Node` 这类变体在 Electron 里照样生效，只删全大写那个等于没删，
  // 子进程仍以 Node 模式启动（主进程里 app/BrowserWindow 全是 undefined）。
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === RUN_AS_NODE) delete env[key]
  }
  return env
}

/**
 * 应用默认 userData 目录，口径与 Electron `app.getPath('userData')` 一致：
 * - darwin：`~/Library/Application Support/<name>`
 * - win32：`%APPDATA%\<name>`
 * - 其他：`${XDG_CONFIG_HOME:-~/.config}/<name>`
 *
 * 之前 eval-real 用 `os.homedir()/.config/<name>` 兜底，在 Windows 上指向一个
 * 根本不存在的目录，读不到真实设置后只报「请先在设置里配置真实模型和 API Key」。
 */
export function defaultDataDir(appName, options = {}) {
  const env = options.env || process.env
  const platform = options.platform || process.platform
  const home = options.home || os.homedir()
  const base =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : platform === 'win32'
        ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
        : env.XDG_CONFIG_HOME || path.join(home, '.config')
  return path.join(base, appName)
}

/**
 * 按 package.json 的 name 推导正式实例的 userData 目录。
 * Electron 的 `app.getName()` 取的就是包名，按包名推导才不会在改名后静默指向旧目录。
 */
export function packageDataDir() {
  const pkgText = fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  return defaultDataDir(JSON.parse(pkgText).name)
}
