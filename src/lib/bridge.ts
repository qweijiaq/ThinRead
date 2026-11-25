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
 * 渲染层访问主进程的唯一入口。
 *
 * 组件不直接读 window.api：这一层是以后接 Web / 托管版时的替换点——
 * 只要提供一个实现了 ReadingApi 的对象，界面代码不用改。
 *
 * 用 Proxy 而不是直接保存 window.api，是为了让 Storybook / 测试可以在
 * 组件 import 之后再替换 window.api，桥仍然指向最新的实现。
 */
export const bridge: ReadingApi = new Proxy({} as ReadingApi, {
  get(_target, property) {
    const api = currentApi()
    if (!api) {
      // 显式抛带属性名的可读错误，而不是 `Cannot read properties of undefined`。
      throw new Error(`${t('渲染层桥接不可用')}: bridge.${String(property)}`)
    }
    const value = (api as unknown as Record<string | symbol, unknown>)[property]
    return typeof value === 'function' ? value.bind(api) : value
  },
  has(_target, property) {
    const api = currentApi()
    return Boolean(api) && property in (api as object)
  },
})
