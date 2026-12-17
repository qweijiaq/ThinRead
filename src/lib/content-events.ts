export interface ContentCurrentDetail {
  tool: string
  scope: string
}

const EVENT_NAME = 'reading-notes:content-current'

/**
 * `window` 上的自定义事件对渲染进程内所有脚本可见，监听端不能相信 `event.detail` 的形状：
 * 任何脚本都能派发同名事件，塞进数字/对象类型或空字符串，把被断言的假类型灌进
 * BookCompose、ChatPanel、FeynmanPanel 等消费者（那里会做 `scope === \`book:${id}\`` 之类比较）。
 * 这里做一次运行时类型守卫，只放行「非空字符串 tool + 非空字符串 scope」。
 */
function isContentCurrentDetail(value: unknown): value is ContentCurrentDetail {
  if (typeof value !== 'object' || value === null) return false
  const detail = value as Partial<Record<keyof ContentCurrentDetail, unknown>>
  return (
    typeof detail.tool === 'string' &&
    detail.tool.length > 0 &&
    typeof detail.scope === 'string' &&
    detail.scope.length > 0
  )
}

/** 通知内容当前。 */
export function notifyContentCurrent(detail: ContentCurrentDetail): void {
  // 派发端也要校验：`detail` 来自 DB 记录（`ContentView` 的 `item.tool` / `item.scope`），
  // 字段缺失或空串是可能的，而监听端的守卫会静默丢弃这类事件——表现为「点了『设为当前内容』
  // 各面板都没刷新，也没有任何日志」。这里留一条可观测信号，避免这次点击完全无声。
  if (!isContentCurrentDetail(detail)) {
    if (typeof console !== 'undefined') {
      console.warn('[content-events] 忽略缺少 tool/scope 的当前内容事件', detail)
    }
    return
  }
  window.dispatchEvent(new CustomEvent<ContentCurrentDetail>(EVENT_NAME, { detail }))
}

/** 响应内容当前回调。 */
export function onContentCurrent(cb: (detail: ContentCurrentDetail) => void): () => void {
  /** 响应内容当前状态变化并通知订阅者。 */
  const listener = (event: Event): void => {
    if (!(event instanceof CustomEvent)) return
    const detail: unknown = event.detail
    if (isContentCurrentDetail(detail)) cb(detail)
  }
  window.addEventListener(EVENT_NAME, listener)
  return () => window.removeEventListener(EVENT_NAME, listener)
}
