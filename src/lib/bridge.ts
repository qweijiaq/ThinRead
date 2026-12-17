import type { ReadingApi } from '../../shared/types.js'
import { t } from './i18n.js'

/**
 * 读一次 `window.api`。运行时不保证它存在：Storybook / node:test 环境、preload 注入失败，
 * 以及 `src/stories/*.stories.tsx` 卸载时把 `window.api` 还原成 `undefined` 之后的再次访问。
 * 之前直接在 Proxy trap 里 `window.api[property]` 会把调用栈落在 trap 内部，
 * 排查时看不出是哪个 bridge 方法、哪个页面出问题。
 */
function currentApi(): ReadingApi | undefined {
  if (typeof window === 'undefined') return undefined
  return window.api as ReadingApi | undefined
}

/**
 * 每个 `window.api` 实例一份绑定缓存。
 *
 * 以前每次属性读取都 `value.bind(api)`，`bridge.foo !== bridge.foo`：把它当 props、
 * 放进 `useEffect` 依赖、交给 `removeEventListener` 或在 `React.memo` 里比较时，
 * 每次渲染都是「新函数」——effect 反复执行、退订失效，还平白多一次函数分配。
 * preload 的 `contextBridge` 对象在一次会话里是同一个实例，所以按实例缓存即可；
 * Storybook / 测试整个换掉 `window.api` 时是新的 WeakMap 键，自然拿到新实现。
 */
const boundCache = new WeakMap<object, Map<string | symbol, unknown>>()

/**
 * 渲染层访问主进程的唯一入口。
 *
 * 组件不直接读 window.api：这一层是以后接 Web / 托管版时的替换点——
 * 只要提供一个实现了 ReadingApi 的对象，界面代码不用改。
 *
 * 用 Proxy 而不是直接保存 window.api，是为了让 Storybook / 测试可以在
 * 组件 import 之后再替换 window.api，桥仍然指向最新的实现。
 */
export const bridge: ReadingApi = new Proxy({} as ReadingApi, {
  /** 获取当前值。 */
  get(_target, property) {
    const api = currentApi()
    if (!api) {
      // 显式抛带属性名的可读错误，而不是 `Cannot read properties of undefined`。
      throw new Error(`${t('渲染层桥接不可用')}: bridge.${String(property)}`)
    }
    const value = (api as unknown as Record<string | symbol, unknown>)[property]
    // 只有函数需要绑定（也就只有它需要缓存）；值类型/对象原样返回，读一次没有额外分配。
    if (typeof value !== 'function') return value
    let perApi = boundCache.get(api)
    if (!perApi) {
      perApi = new Map()
      boundCache.set(api, perApi)
    }
    const cached = perApi.get(property)
    if (cached !== undefined) return cached
    const bound = value.bind(api)
    perApi.set(property, bound)
    return bound
  },
  /** 判断预加载 API 是否提供指定属性。 */
  has(_target, property) {
    const api = currentApi()
    return Boolean(api) && property in (api as object)
  },
})
