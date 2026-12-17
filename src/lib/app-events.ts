/**
 * 渲染层的跨组件「请求打开设置」通道。
 *
 * 设置对话框的开关状态由 `App` 持有（`useViews` 的 `setSettingsOpen`），工作台/任务中心
 * 这些深在组件树里的面板拿不到回调，也没有现成的 returnTo / 聚焦模型区的机制。
 * 这里沿用仓库里已有的写法（`content-events.ts` 用的是同一个 `window` CustomEvent 模式）：
 * 发一个具名事件，由持有状态的组件订阅。
 *
 * 注意：订阅方在 `App.tsx`，本轮改动边界之外；没有订阅者时 `requestOpenSettings()` 是
 * 安全的空操作，调用方应当同时给出「去设置 → 模型」的文字指引，不能只靠这个按钮。
 */
export const OPEN_SETTINGS_EVENT = 'reading-notes:open-settings'

export interface OpenSettingsDetail {
  /** 期望聚焦的分区：目前只有「模型」区（模型名、单价、预算都在那里）。 */
  focus?: 'models'
}

/** 请求打开设置。没有订阅者时静默返回（事件 dispatch 本身不会抛错）。 */
export function requestOpenSettings(detail: OpenSettingsDetail = { focus: 'models' }): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, { detail }))
  } catch {
    // 极旧环境不支持 CustomEvent 构造：当作没有订阅者处理。
  }
}

/** 订阅「请求打开设置」。返回退订函数，与其它 `on*` 工具的用法一致。 */
export function onOpenSettings(cb: (detail: OpenSettingsDetail) => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  /** 响应设置页打开请求并通知宿主。 */
  const handler = (event: Event): void => {
    if (!(event instanceof CustomEvent)) return
    cb((event.detail as OpenSettingsDetail | undefined) ?? {})
  }
  window.addEventListener(OPEN_SETTINGS_EVENT, handler)
  return () => window.removeEventListener(OPEN_SETTINGS_EVENT, handler)
}

/** 请求打开任务中心（失败 toast 的「查看任务」用它，不必知道面板挂在哪一层）。 */
export const OPEN_TASK_CENTER_EVENT = 'reading-notes:open-task-center'

/** 向应用派发打开任务中心事件。 */
export function requestOpenTaskCenter(): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(new CustomEvent(OPEN_TASK_CENTER_EVENT))
  } catch {
    // 同 requestOpenSettings：没有订阅者时是安全空操作。
  }
}

/** 处理任务中心事件。 */
export function onOpenTaskCenter(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  /** 响应任务中心打开请求并通知宿主。 */
  const handler = (): void => cb()
  window.addEventListener(OPEN_TASK_CENTER_EVENT, handler)
  return () => window.removeEventListener(OPEN_TASK_CENTER_EVENT, handler)
}
