import { bridge } from '../lib/bridge.js'
import { reportRendererError } from './report-error.js'

const AUTO_NEXT_KEY = 'reading-notes-auto-next'
const DAILY_GOAL_KEY = 'reading-notes-daily-goal'
const PREFERENCE_EVENT = 'reading-notes-preferences'
/** 每日目标上限（分钟），与设置面板滑杆一致。 */
const DAILY_GOAL_MAX = 240

/**
 * 本机偏好的写入代次：`hydratePreferences()` 是异步的，等待 IPC 期间用户可能在设置面板里
 * 改过偏好。记住开始时的代次，回来发现变了就放弃这次合并，避免用启动时的旧快照覆盖用户的新值。
 */
let localRevision = 0

/** 通知偏好设置已发生变更。 */
function notify(): void {
  try {
    window.dispatchEvent(new Event(PREFERENCE_EVENT))
  } catch {
    // 非浏览器环境（测试）没有 window。
  }
}

/**
 * `bridge` 是一个 Proxy，**永远**不为 null/undefined，所以 `bridge?.getUiPreferences`
 * 并不会短路（可选链在这里起不到保护作用）。真正会不会抛错取决于 `window.api` 是否存在，
 * 必须直接探测它，否则纯浏览器 / Storybook 未注入 stub 时这一行就是 TypeError。
 */
function apiAvailable(): boolean {
  return typeof window !== 'undefined' && Boolean((window as { api?: unknown }).api)
}

/** 读取自动下一个原始。 */
function readAutoNextRaw(): string | null {
  try {
    return localStorage.getItem(AUTO_NEXT_KEY)
  } catch {
    return null
  }
}

/** 读取每日目标原始。 */
function readDailyGoalRaw(): string | null {
  try {
    return localStorage.getItem(DAILY_GOAL_KEY)
  } catch {
    return null
  }
}

/** 同步到主进程；失败要留痕，不能只 `.catch(() => undefined)` 静默吞掉。 */
function saveRemote(patch: { autoNext?: boolean; dailyGoal?: number }): void {
  if (!apiAvailable()) return
  try {
    void bridge.saveUiPreferences(patch).catch((error: unknown) => {
      reportRendererError('preferences.save', error)
    })
  } catch (error) {
    // `bridge.xxx` 的 Proxy get 也会同步抛错（preload 注入失败），不能让它冒到点击事件外。
    reportRendererError('preferences.save', error)
  }
}

/** 规范化目标。 */
function normalizeGoal(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.min(DAILY_GOAL_MAX, Math.round(value)) : 0
}

/**
 * 主进程快照与本机缓存的优先级：主进程已有快照（`configured`）时以主进程为准，本机只作镜像；
 * 主进程没有快照（首次迁移 / 从备份恢复）时才采用本机值。
 *
 * 抽成具名函数而不是把两层三元嵌套在 `hydratePreferences` 里：同时要处理布尔与数字两种
 * 「没有本机值」的情形，嵌套写法既难读，也容易出现把 `string` 隐式当成 `boolean` 的问题。
 */
function preferRemoteUnlessFirstMigration<T>(configured: boolean, remoteValue: T, localValue: T | null): T {
  if (configured || localValue === null) return remoteValue
  return localValue
}

/** 本机自动翻页缓存；没有写过返回 null（交给优先级函数决定）。 */
function parseLocalAutoNext(raw: string | null): boolean | null {
  return raw === null ? null : raw === '1'
}

/**
 * 本机每日目标缓存；没有写过返回 null。
 * 这里保留 `Number(raw)` 的原语义：读到的若是脏字符串会得到 `NaN`，随后由 `normalizeGoal`
 * 归一成 0（= 不设目标），而不是静默退回主进程的旧值——本机缓存被手改过时，
 * 「这一项当作没设置」比「悄悄沿用另一份快照」更容易解释。
 */
function parseLocalDailyGoal(raw: string | null): number | null {
  return raw === null ? null : Number(raw)
}

/**
 * 启动时合并主进程保存的偏好。
 * 优先级：主进程已有快照（`configured`）时以主进程为准，本机缓存只是镜像；
 * 主进程没有快照（首次迁移 / 从备份恢复）时才采用 localStorage 里的本机值。
 */
export async function hydratePreferences(): Promise<void> {
  if (!apiAvailable()) return
  try {
    const startedAt = localRevision
    const remote = await bridge.getUiPreferences()
    // 等 IPC 期间用户改过偏好：丢弃这次合并，用户刚写入的本机值才是最新的。
    if (localRevision !== startedAt) return
    const autoNext = preferRemoteUnlessFirstMigration(
      remote.configured,
      remote.autoNext,
      parseLocalAutoNext(readAutoNextRaw()),
    )
    const dailyGoal = normalizeGoal(
      preferRemoteUnlessFirstMigration(remote.configured, remote.dailyGoal, parseLocalDailyGoal(readDailyGoalRaw())),
    )
    try {
      localStorage.setItem(AUTO_NEXT_KEY, autoNext ? '1' : '0')
      if (dailyGoal === 0) localStorage.removeItem(DAILY_GOAL_KEY)
      else localStorage.setItem(DAILY_GOAL_KEY, String(dailyGoal))
    } catch {
      // 本地缓存写不进去时仍然使用合并后的值。
    }
    // 先通知订阅方再同步远程：远程保存失败时（下面 catch）界面也已经拿到新值，
    // 不会出现「localStorage 更新了但 Library/Reader 还显示旧目标」。
    notify()
    await bridge.saveUiPreferences({ autoNext, dailyGoal })
  } catch (error) {
    // 偏好同步失败不阻塞启动，但要留痕，否则「改了又被回滚」将无从排查。
    reportRendererError('preferences.hydrate', error)
  }
}

/** 获取自动下一个。 */
export function getAutoNext(): boolean {
  return readAutoNextRaw() === '1'
}

/** 设置自动下一个。 */
export function setAutoNext(enabled: boolean): void {
  localRevision += 1
  try {
    localStorage.setItem(AUTO_NEXT_KEY, enabled ? '1' : '0')
  } catch {
    // 偏好保存失败只影响下次打开。
  }
  notify()
  saveRemote({ autoNext: enabled })
}

/** 每日阅读目标（分钟）。0 表示不设目标。 */
export function getDailyGoal(): number {
  return normalizeGoal(Number(readDailyGoalRaw()))
}

/** 设置每日目标。 */
export function setDailyGoal(minutes: number): void {
  localRevision += 1
  const next = normalizeGoal(minutes)
  try {
    if (next === 0) localStorage.removeItem(DAILY_GOAL_KEY)
    else localStorage.setItem(DAILY_GOAL_KEY, String(next))
  } catch {
    // 同上。
  }
  notify()
  saveRemote({ dailyGoal: next })
}

/** 订阅偏好。 */
export function subscribePreferences(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  window.addEventListener(PREFERENCE_EVENT, listener)
  return () => window.removeEventListener(PREFERENCE_EVENT, listener)
}
