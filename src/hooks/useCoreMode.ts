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

function read(): boolean {
  try {
    const stored = localStorage.getItem(KEY)
    return stored === null ? true : stored !== 'false'
  } catch {
    return true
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
    localStorage.setItem(KEY, String(value))
  } catch {
    // 存储不可用时只影响本次会话。
  }
  emit()
}

/** 精简模式默认开启：只保留阅读、读薄、卡片和成书主线。 */
export function useCoreMode(): [boolean, (value: boolean) => void] {
  const coreMode = useSyncExternalStore(subscribe, read, read)
  const update = useCallback((value: boolean) => setCoreMode(value), [])
  return [coreMode, update]
}
