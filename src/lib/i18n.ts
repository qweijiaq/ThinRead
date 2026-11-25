import { useSyncExternalStore } from 'react'

import en from './locales/en.json'

export type Locale = 'zh' | 'en'

const STORAGE_KEY = 'reading-notes-locale'
const listeners = new Set<() => void>()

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

export function getLocale(): Locale {
  return locale
}

export function setLocale(next: Locale): void {
  if (next === locale) {
    // 即使是同一个语言，也顺手纠正一次 lang，避免首屏 HTML 的属性残留。
    applyLang(locale)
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

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale)
}

/**
 * 英文词典先覆盖应用外壳（顶栏、通用按钮）。
 * 其余界面仍是中文；迁移方式是把中文字面量换成 t('原文')，未命中时自动回退中文。
 */
const EN: Record<string, string> = en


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

/** 以中文原文为 key 查英文；未覆盖时回退中文，迁移可以逐文件进行。 */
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
