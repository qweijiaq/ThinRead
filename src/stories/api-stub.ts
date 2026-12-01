import { useEffect, useRef, useState } from 'react'

import type { ReadingApi } from '../../shared/types.js'

/**
 * 兜底方法的引用必须稳定：原来每次 get 都新建一个 `async () => undefined`，
 * 组件一旦把 `api.xxx` 写进 `useEffect`/`useCallback` 依赖数组就会每次渲染都变、反复触发。
 */
const asyncNoop = async (): Promise<undefined> => undefined

/** 订阅类方法的兜底：同步返回一个空的取消订阅函数。 */
const unsubscribeNoop = (): void => undefined

/**
 * 返回数组的方法的兜底值（#253）。
 *
 * 原来所有方法都 resolve `undefined`，于是一个没被 story 覆盖的调用点（`await api.listNotes(...)`
 * 之后直接 `.map` / `.filter` / `[...arr]`）会抛 `TypeError: undefined is not an object`，
 * 与「这台机器上确实没有数据」的真空数组行为不同——story 要么炸、要么渲染出假错误。
 * 这里给「声明返回数组」的方法一个空数组。
 *
 * 键名用 `ArrayReturningMethod` 约束：写错名字、或把「返回对象/null」的方法塞进来，会直接编译报错。
 * 有返回值语义是 `null`（例如 `getReadingPlan`）的方法**不**放进表里——那种情况 `null` 才有意义，
 * 空对象/空数组反而会让调用方走进本不该走的分支；story 需要时用 `overrides` 显式给值。
 */
type AsyncReturn<F> = F extends (...args: never[]) => Promise<infer R> ? R : never
type ArrayReturningMethod = {
  [K in keyof ReadingApi]: AsyncReturn<ReadingApi[K]> extends readonly unknown[] ? K : never
}[keyof ReadingApi]

const EMPTY_ARRAY_METHODS = [
  'findDuplicateNotes',
  'getContentVersions',
  'listAiJobs',
  'listBackups',
  'listBackgroundTasks',
  'listBookmarks',
  'listBooks',
  'listChapterMarks',
  'listContent',
  'listBookIllustrations',
  'compressImages',
  'listContentSeries',
  'listLabArtifacts',
  'listLibraryNotes',
  'listLibraryTags',
  'listNotes',
  'listOcrJobs',
  'listPdfAnnotations',
  'listPdfAnnotationsForBook',
  'listPublications',
  'listPublicationsForBook',
  'listReadingPlans',
  'listRelatedNotes',
  'listTrashedBooks',
  'listTrashedChapters',
  'listTrashedNotes',
  'listWebDavSnapshots',
  'listWeeklyReviews',
  'search',
  'searchSemantic',
  'suggestConceptMerges',
] as const satisfies readonly ArrayReturningMethod[]

const EMPTY_ARRAY_LOOKUP: ReadonlySet<string> = new Set(EMPTY_ARRAY_METHODS)
const emptyArrayNoop = async (): Promise<unknown[]> => []

/**
 * Storybook 预览没有 Electron preload。用 Proxy 兜底所有 IPC 方法，避免只在交互时才调用
 * window.api 的组件（ShareDialog、Library 等）在挂载阶段报错。
 *
 * 三处曾经踩过的坑（都体现在下面的陷阱里）：
 * ① `then` 与所有 symbol 必须挡掉，否则 Proxy 是 thenable（`await api` 会挂住）、
 *    `Symbol.toPrimitive` 返回函数会让 `String(api)` 抛错、`Symbol.iterator` 会让展开语法抛错。
 * ② 订阅类方法（`onDoclingProgress` / `onAiJobUpdate` / …）是**同步**返回取消订阅函数的，
 *    统一返回 Promise 会在卸载阶段抛 `off is not a function`。
 * ③ 缺 `has` 陷阱时 `'listBooks' in window.api` 恒为 false（默认查的是空 target），
 *    渲染层的特性探测（`if (api.saveImages)` / `typeof api.x === 'function'`）在 Storybook 里
 *    与真实环境行为不一致，容易把缺陷伪装成正常。真实 preload 暴露的是完整对象，所以这里对
 *    非 symbol、非 `then` 的键一律回 true。
 */
export function createApiStub(): ReadingApi {
  return new Proxy(
    {},
    {
      get: (target, property) => {
        if (typeof property === 'symbol' || property === 'then') return undefined
        if (property in target) return Reflect.get(target, property)
        if (/^on[A-Z]/.test(property)) return unsubscribeNoop
        if (EMPTY_ARRAY_LOOKUP.has(property)) return emptyArrayNoop
        return asyncNoop
      },
      // `ownKeys` 保持默认口径（target 上真正装着的键，也就是 `useApiMock` 传进来的 overrides）：
      // 方法名在运行时不可枚举（`ReadingApi` 只是类型），凭空造键会让 `{...api}` 里出现一堆
      // 指向兜底实现的假方法，比「列出真实 override」更容易误导。
      has: (target, property) => {
        if (typeof property === 'symbol' || property === 'then') return Reflect.has(target, property)
        return true
      },
    },
  ) as ReadingApi
}

/**
 * 在 story 里安装「stub + 本 story 的 overrides」，返回是否就绪（#249 / #250）。
 *
 * 原来这段 `useState(false)` + `Object.assign(createApiStub(), …) as ReadingApi` + 卸载还原
 * 在 KnowledgeMap / LabRelationGraph / ListenPanel / XhsCarouselDialog 四个 story 里逐字重复，
 * 还原逻辑一改就要同步四处。现在只留一份，并且带上 XhsCarouselDialog 那版更严格的还原条件：
 * Docs 页会同时挂载多个 story 预览，无条件 `window.api = previous` 会把后挂载者的 stub 换成
 * 本次挂载前捕获的旧值，别的 story 就静默拿到错误数据 —— 只在「当前值仍是自己写的那个」时还原。
 *
 * `overrides` 走 `Partial<ReadingApi>`，调用点传对象字面量时仍有过量属性检查与签名检查
 * （这正是 #249/#251 要保留的类型安全：方法名写错或签名漂移会当场编译报错，而不是静默 undefined）。
 */
export function useApiMock(overrides: Partial<ReadingApi> = {}): boolean {
  const [ready, setReady] = useState(false)
  const installedRef = useRef<ReadingApi | null>(null)
  // overrides 只用于首次挂载打桩：放进依赖数组会让调用点传字面量时每次渲染都重装 stub。
  const overridesRef = useRef(overrides)
  overridesRef.current = overrides
  useEffect(() => {
    const previous = window.api
    const stub = Object.assign(createApiStub(), overridesRef.current)
    installedRef.current = stub
    window.api = stub
    setReady(true)
    return () => {
      if (window.api === installedRef.current) window.api = previous
      installedRef.current = null
    }
  }, [])
  return ready
}
