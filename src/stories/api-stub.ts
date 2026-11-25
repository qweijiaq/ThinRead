import type { ReadingApi } from '../../shared/types.js'

/**
 * Storybook 预览没有 Electron preload。用 Proxy 兜底所有 IPC 方法，避免只在交互时才调用
 * window.api 的组件（ShareDialog、Library 等）在挂载阶段报错。
 */
export function createApiStub(): ReadingApi {
  return new Proxy(
    {},
    {
      get: (target, property) => {
        if (property === 'then') return undefined
        if (property in target) return Reflect.get(target, property)
        // 订阅类方法（onDoclingProgress / onAiJobUpdate / onGenerationDone / onAppNotice …）
        // 的签名是同步返回取消订阅函数：`const off = bridge.onX(...)` 之后在 cleanup 里 `off()`。
        // 统一返回 Promise 会在卸载阶段抛 `off is not a function`，所以按名字区分。
        if (typeof property === 'string' && /^on[A-Z]/.test(property)) return () => undefined
        return async () => undefined
      },
    },
  ) as ReadingApi
}
