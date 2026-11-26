import { useCallback, useSyncExternalStore } from 'react'

const KEY = 'reading-notes-core-mode'

/**
 * 精简模式是「全局偏好」，不是某个组件自己的状态。此前用组件内 `useState` 保存，
 * 只有当前实例能看到切换结果：第二个消费点（或 electron/pdf.ts 另开的窗口）
 * 会各自持有一份副本，一处切换、另一处仍是旧值，且很难排查。
 * 这里改成外部 store + `useSyncExternalStore`：同窗口跨组件、跨窗口都靠
 * localStorage 与 `storage` 事件保持同步。
 */
const listeners = new Set<() => void>()

/** 精简模式默认开启：只保留阅读、读薄、卡片和成书主线。 */
const DEFAULT_CORE_MODE = true

/**
 * 存储值白名单解析。
 *
 * 原来是 `stored !== 'false'`：除字面量 `'false'` 之外的任何脏值（`''`、`'0'`、`'no'`、
 * 被截断的字符串）都会被判成「开启」。项目里 `preferences.ts` 用的是 `'1'/'0'` 约定，
 * 一旦有旧版本/迁移脚本写入 `'0'`，用户关掉的精简模式会静默失效（读回 true）。
 * 现在只认明确写下的两种编码，其余值一律回落到默认值。
 */
function parseStored(stored: string | null): boolean {
  if (stored === null) return DEFAULT_CORE_MODE
  const value = stored.trim().toLowerCase()
  return !(value === 'false' || value === '0')
}

function read(): boolean {
  try {
    return parseStored(localStorage.getItem(KEY))
  } catch {
    return DEFAULT_CORE_MODE
  }
}

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // 另一个窗口（含 PDF 阅读窗）改了同一个 key 时，`storage` 事件不会在本窗口触发。
  const onStorage = (event: StorageEvent): void => {
    if (event.key === KEY) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** 供非组件代码读取当前值。 */
export function getCoreMode(): boolean {
  return read()
}

export function setCoreMode(value: boolean): void {
  try {
    // 等于默认值时删 key（与 `preferences.ts` 的 `setDailyGoal` 一致）：保留
    // 「未设置」与「用户显式开启」的区别，之后改默认值也不会被这些历史值钉住。
    if (value === DEFAULT_CORE_MODE) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, String(value))
  } catch {
    // 存储不可用时只影响本次会话。
  }
  emit()
}

/** 精简模式开关（默认开启：只保留阅读、读薄、卡片和成书主线）。 */
export function useCoreMode(): [boolean, (value: boolean) => void] {
  const coreMode = useSyncExternalStore(subscribe, read, read)
  const update = useCallback((value: boolean) => setCoreMode(value), [])
  return [coreMode, update]
}
