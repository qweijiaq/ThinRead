import { bridge } from '../lib/bridge.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import { DEFAULT_READER_STYLE, type ReaderStyle } from '../../shared/types.js'
import { reportRendererError } from '../lib/report-error.js'

const THEME_KEY = 'reading-notes-theme'

/** 旧版默认排版偏松；只迁移没有手动改过这几项的书。 */
const LEGACY_DEFAULT_TYPOGRAPHY = {
  fontSize: 17,
  lineHeight: 1.98,
  paragraphSpacing: 1.15,
  maxWidth: 760,
}

export function withMigratedTypography(style: ReaderStyle): ReaderStyle {
  const isLegacyDefault =
    style.fontSize === LEGACY_DEFAULT_TYPOGRAPHY.fontSize &&
    style.lineHeight === LEGACY_DEFAULT_TYPOGRAPHY.lineHeight &&
    style.paragraphSpacing === LEGACY_DEFAULT_TYPOGRAPHY.paragraphSpacing &&
    style.maxWidth === LEGACY_DEFAULT_TYPOGRAPHY.maxWidth
  if (!isLegacyDefault) return style
  return {
    ...style,
    lineHeight: DEFAULT_READER_STYLE.lineHeight,
    paragraphSpacing: DEFAULT_READER_STYLE.paragraphSpacing,
    maxWidth: DEFAULT_READER_STYLE.maxWidth,
  }
}

function loadStoredTheme(): ReaderStyle['theme'] {
  try {
    const stored = localStorage.getItem(THEME_KEY)
    if (stored === 'paper' || stored === 'plain' || stored === 'warm' || stored === 'folio' || stored === 'night') return stored
  } catch {
    // localStorage 不可用时使用默认主题。
  }
  return DEFAULT_READER_STYLE.theme
}

export interface ReaderStyleState {
  appTheme: ReaderStyle['theme']
  setAppTheme(theme: ReaderStyle['theme']): void
  readerStyle: ReaderStyle
  /**
   * 直接改排版状态。持久化不再依赖调用方走哪个入口：状态一变，
   * 下面的 effect 就会按防抖写库，所以字号 +/- 这类直接改 state 的调用也不会丢。
   */
  setReaderStyle: React.Dispatch<React.SetStateAction<ReaderStyle>>
  updateReaderStyle(patch: Partial<ReaderStyle>): void
  /** 载入某一本书的排版（不触发回写，避免把旧书的样式写进新书）。 */
  loadStyleForBook(style: ReaderStyle): void
}

function sameStyle(left: ReaderStyle, right: ReaderStyle): boolean {
  return (
    left.fontFamily === right.fontFamily &&
    left.fontSize === right.fontSize &&
    left.lineHeight === right.lineHeight &&
    left.paragraphSpacing === right.paragraphSpacing &&
    left.letterSpacing === right.letterSpacing &&
    left.fontWeight === right.fontWeight &&
    left.indent === right.indent &&
    left.theme === right.theme &&
    left.maxWidth === right.maxWidth
  )
}

const SAVE_DEBOUNCE_MS = 250
const SAVE_RETRY_MS = 2000

/**
 * 主题和阅读排版：负责写 <html> class、记住主题、以及按书保存排版偏好。
 * 保存做了 250ms 防抖；切换书籍或卸载时会把还没落盘的改动补一次。
 * 写库失败不会静默丢弃：会重排一次重试，并把错误交给 reportRendererError 落日志。
 */
export function useReaderStyle(bookId: string | null): ReaderStyleState {
  const [appTheme, setAppTheme] = useState<ReaderStyle['theme']>(loadStoredTheme)
  const [readerStyle, setReaderStyle] = useState<ReaderStyle>(DEFAULT_READER_STYLE)
  const styleSaveTimer = useRef<number | null>(null)
  // 记录“还没落盘的那一次改动”，带上它属于哪本书；这样切书时不会把新书的样式写进旧书。
  const pendingSave = useRef<{ bookId: string; style: ReaderStyle } | null>(null)
  // 上一次提交时的书与样式：用来区分「载入另一本书的排版」和「用户真的改了排版」。
  const committed = useRef<{ bookId: string | null; style: ReaderStyle }>({
    bookId: null,
    style: DEFAULT_READER_STYLE,
  })
  const retryCount = useRef(0)

  useEffect(() => {
    document.documentElement.className = `theme-${appTheme}`
    try {
      localStorage.setItem(THEME_KEY, appTheme)
    } catch {
      // 忽略存储失败；当前会话仍然使用这个主题。
    }
  }, [appTheme])

  const flush = useCallback(() => {
    if (styleSaveTimer.current !== null) {
      window.clearTimeout(styleSaveTimer.current)
      styleSaveTimer.current = null
    }
    const item = pendingSave.current
    if (!item) return
    // 先清空再发请求；失败时再放回队列重试一次，避免同一个失败无限重试。
    pendingSave.current = null
    void bridge.saveStyle(item.bookId, item.style).catch((err: unknown) => {
      reportRendererError('reader-style-save', err)
      if (retryCount.current >= 1) {
        retryCount.current = 0
        return
      }
      retryCount.current += 1
      pendingSave.current = item
      if (styleSaveTimer.current !== null) window.clearTimeout(styleSaveTimer.current)
      styleSaveTimer.current = window.setTimeout(() => {
        styleSaveTimer.current = null
        flush()
      }, SAVE_RETRY_MS)
    })
  }, [])

  // 切换书籍或退出时补一次保存。
  useEffect(() => () => flush(), [bookId, flush])

  // React 卸载只在「切书/切换视图」时发生；Cmd+Q、关窗口、被系统回收都不会触发卸载，
  // 落在防抖窗口（250ms）里的最后一次排版改动就会丢。`pagehide` / `visibilitychange`
  // 是浏览器/Electron 在页面消失前一定会走的两条路径，作为兜底。
  useEffect(() => {
    const onPageHide = (): void => flush()
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [flush])

  // 排版状态一变化就按书防抖写库；换书那一次（样式由 openBookAt 一并载入）不回写。
  useEffect(() => {
    const previous = committed.current
    committed.current = { bookId, style: readerStyle }
    if (!bookId) return
    if (previous.bookId !== bookId) return
    if (sameStyle(previous.style, readerStyle)) return
    retryCount.current = 0
    pendingSave.current = { bookId, style: readerStyle }
    if (styleSaveTimer.current !== null) window.clearTimeout(styleSaveTimer.current)
    styleSaveTimer.current = window.setTimeout(() => {
      styleSaveTimer.current = null
      flush()
    }, SAVE_DEBOUNCE_MS)
  }, [bookId, flush, readerStyle])

  const updateReaderStyle = useCallback((patch: Partial<ReaderStyle>) => {
    setReaderStyle((current) => ({ ...current, ...patch }))
  }, [])

  const loadStyleForBook = useCallback((style: ReaderStyle) => {
    setReaderStyle(style)
  }, [])

  return { appTheme, setAppTheme, readerStyle, setReaderStyle, updateReaderStyle, loadStyleForBook }
}
