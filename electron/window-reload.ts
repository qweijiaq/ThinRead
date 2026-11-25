import type { BrowserWindow } from 'electron'

import { logWarn } from './logger.js'

/**
 * 恢复备份/同步快照后重载渲染进程的延迟。
 * 留出这一小段时间让当前 IPC 响应先回到渲染层，避免界面在 `await` 期间被整页换掉。
 */
const RELOAD_DELAY_MS = 250

/**
 * 延迟重载窗口。恢复快照后渲染层必须重新拉数据，但直接 reload 有两个坑：
 * 1) 定时器回调里窗口可能已被关闭/销毁，此时 `webContents.reload()` 抛
 *    "Object has been destroyed"，异常发生在定时器里没人捕获，可能直接打崩主进程；
 * 2) 延迟值是魔法数字，需要说明为什么不是立即 reload。
 * 现在统一判空 + 判销毁 + 捕获异常写日志。
 */
export function reloadWindowSoon(window: BrowserWindow | null | undefined): void {
  const target = window ?? null
  setTimeout(() => {
    try {
      if (!target || target.isDestroyed() || target.webContents.isDestroyed()) {
        logWarn('window', '延迟重载时窗口已销毁，已跳过', { delayMs: RELOAD_DELAY_MS })
        return
      }
      target.webContents.reload()
    } catch (error) {
      logWarn('window', '重载窗口失败', { error: error instanceof Error ? error.message : String(error) })
    }
  }, RELOAD_DELAY_MS)
}
