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
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // 本地存储不可用时只影响下次启动的语言。
  }
  applyLang(next)
  for (const listener of listeners) listener()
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
  return EN[source] ?? source
}
