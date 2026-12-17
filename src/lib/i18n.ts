import { useCallback, useSyncExternalStore } from 'react'

export type Locale = 'zh' | 'en'

const STORAGE_KEY = 'reading-notes-locale'
const listeners = new Set<() => void>()

/**
 * 英文词典（约 190KB）默认不随主包加载：中文界面根本用不到它。
 * 只有真正需要英文时（启动时 locale=en、或用户在设置里切到英文）才动态 import，
 * 加载完成后通知所有 useLocale() 订阅者重渲染。
 */
let EN: Record<string, string> = {}
let englishLoaded = false
let englishPromise: Promise<void> | null = null

/** 加载英文。 */
export function loadEnglish(): Promise<void> {
  if (englishLoaded) return Promise.resolve()
  if (!englishPromise) {
    englishPromise = import('./locales/en.json')
      .then((module) => {
        EN = module.default as Record<string, string>
        englishLoaded = true
        notifyListeners()
      })
      .catch((error: unknown) => {
        // 加载失败（chunk 丢失等）时保留中文回退；清掉缓存以便下次切换时重试。
        englishPromise = null
        console.error('i18n english load failed', error)
      })
  }
  return englishPromise
}

/** 通知监听器。 */
function notifyListeners(): void {
  // 遍历前先拍快照：`Set` 的迭代器会反映迭代过程中的增删，某个监听器在处理里挂载/卸载组件
  // 或再次切换语言时，会在本次循环里漏通知/重通知甚至递归。同时逐个隔离异常——语言切换属于
  // 用户可见状态，一个监听器抛错不该让其余界面停在旧语言上且无法恢复。
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      console.error('i18n listener failed', error)
    }
  }
}

/** 加载语言。 */
function loadLocale(): Locale {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
}

/** `<html lang>` 的取值只有这一处定义，避免 loadLocale / setLocale 各写一遍而漂移。 */
function langAttribute(value: Locale): string {
  return value === 'en' ? 'en' : 'zh-CN'
}

/**
 * 把语言反映到 `<html lang>`。
 * 必须在模块初始化时也调一次：`setLocale` 开头有 `next === locale` 短路，冷启动时读到的
 * 已是英文的用户因此永远不会触发赋值，`lang` 会一直停在 index.html 里硬编码的 zh-CN
 * （读屏发音、拼写检查、字体回退/断词规则都会用错语言）。
 * `document` 守卫是因为单元测试在 node:test 下直接 import 本模块。
 */
function applyLang(value: Locale): void {
  if (typeof document === 'undefined') return
  document.documentElement.lang = langAttribute(value)
}

let locale: Locale = loadLocale()
applyLang(locale)

/** 获取语言。 */
export function getLocale(): Locale {
  return locale
}

/** 设置语言。 */
export function setLocale(next: Locale): void {
  if (next === locale) {
    // 即使是同一个语言，也顺手纠正一次 lang，避免首屏 HTML 的属性残留。
    applyLang(locale)
    if (next === 'en' && !englishLoaded) void loadEnglish()
    return
  }
  locale = next
  // 先落 DOM 再持久化：`localStorage.setItem` 会抛错（配额写满、storage 被禁用、隐私模式；
  // node:test 里 `localStorage` 本身不存在，抛 ReferenceError），两者若共处同一个 try，
  // `document.documentElement.lang` 就永远不会被赋值，UI 文案已是英文而 lang 仍是 zh-CN。
  applyLang(next)
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // 持久化失败只影响「下次启动」的语言；本次的文案与 <html lang> 都已经生效。
  }
  if (next === 'en' && !englishLoaded) {
    // 词典加载完成后会由 loadEnglish() 通知订阅者；此时先不通知，避免把「已选英文但文案仍中文」闪给用户。
    void loadEnglish()
    return
  }
  notifyListeners()
}

/** 订阅语言变化并在取消订阅时移除监听。 */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 封装语言相关的状态与副作用。 */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale)
}

/**
 * 组件里需要的「取文案 + 订阅语言变化」二合一。
 *
 * `t()` 只读模块级 `locale`，**自己不会触发重渲染**：组件必须在某处订阅 `useLocale()`
 * 才会在切语言后重新渲染。此前这个契约只写在文档里、靠人记——仓库里有几十个文件只
 * `import { t }`，切语言后必须靠父组件重挂载才「碰巧」正确。在组件里用 `useT()`
 * 就不可能漏掉订阅这一半。
 *
 * 返回值的身份是稳定的（`useCallback` 依赖为空）：`t()` 每次调用都按当前 locale 求值，
 * 订阅只负责让组件重渲染，所以不需要把 locale 放进依赖里，也不会让下游 memo 失效。
 */
export function useT(): (source: string) => string {
  // 只为订阅：locale 变化 → 组件重渲染 → 渲染期重新调用 t() 拿到新译文。
  useLocale()
  return useCallback((source: string) => t(source), [])
}

/**
 * 英文里名词要区分单复数；中文不区分，直接用 many。
 * one 传英文单数文案（例如 t('本书一')），在中文下不会被使用。
 */
export function countUnit(count: number, many: string, one: string): string {
  return getLocale() === 'zh' ? many : count === 1 ? one : many
}

/** 检查某条文案是否已经有英文翻译（测试和迁移工具用）。 */
export function hasTranslation(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(EN, key)
}

/**
 * 以中文原文为 key 查英文；未覆盖时回退中文，迁移可以逐文件进行。
 *
 * **契约：在 React 组件里调用本函数前，该组件必须已经订阅语言变化**
 * （用 `useLocale()`，或直接用 `useT()`）。`t()` 只读模块级 `locale`，本身不会触发任何
 * 重渲染——漏了订阅的界面在切语言后会停在旧语言，直到父组件因为别的状态变化重挂载才
 * 「碰巧」变对。非组件环境（工具函数、画布绘制、事件回调）不受此约束，它们本来就在
 * 渲染时被重新调用。
 */
export function t(source: string): string {
  if (locale === 'zh') return source
  // `EN` 是 JSON import 出来的普通对象（带 `Object.prototype`）：直接下标会沿原型链取值，
  // `t('constructor')` / `t('toString')` 会返回**函数**、`t('__proto__')` 返回
  // `Object.prototype`，而 `??` 只挡 null/undefined，这些真值会被当成译文渲染进 DOM。
  // 口径与 `hasTranslation()` 保持一致；译文为空串时同样回退中文原文（不再渲染空白文案）。
  if (!hasTranslation(source)) return source
  const translated: unknown = EN[source]
  return typeof translated === 'string' && translated.trim() ? translated : source
}
