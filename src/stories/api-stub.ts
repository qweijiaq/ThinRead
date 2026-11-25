import type { ReadingApi } from '../../shared/types.js'

/**
 * 兜底方法的引用必须稳定：原来每次 get 都新建一个 `async () => undefined`，
 * 组件一旦把 `api.xxx` 写进 `useEffect`/`useCallback` 依赖数组就会每次渲染都变、反复触发。
 */
const asyncNoop = async (): Promise<undefined> => undefined

/** 订阅类方法的兜底：同步返回一个空的取消订阅函数。 */
const unsubscribeNoop = (): void => undefined

/**
 * Storybook 预览没有 Electron preload。用 Proxy 兜底所有 IPC 方法，避免只在交互时才调用
 * window.api 的组件（ShareDialog、Library 等）在挂载阶段报错。
 */
export function createApiStub(): ReadingApi {
  return new Proxy(
    {},
    {
      get: (target, property) => {
        // `then` 必须挡掉（否则 Proxy 是 thenable，`await api` 会挂住），所有 symbol 也一律返回
        // undefined：`Symbol.toPrimitive` 返回函数会让 `String(api)` / `${api}` 抛
        // "Cannot convert object to a primitive value"，`Symbol.iterator` 返回非迭代器会让
        // `for…of` / 展开语法抛错。
        if (typeof property === 'symbol' || property === 'then') return undefined
        if (property in target) return Reflect.get(target, property)
        // 订阅类方法（onDoclingProgress / onAiJobUpdate / onGenerationDone / onAppNotice …）
        // 的签名是同步返回取消订阅函数：`const off = bridge.onX(...)` 之后在 cleanup 里 `off()`。
        // 统一返回 Promise 会在卸载阶段抛 `off is not a function`，所以按名字区分。
        if (/^on[A-Z]/.test(property)) return unsubscribeNoop
        return asyncNoop
      },
    },
  ) as ReadingApi
}
