import { useEffect, useRef, useState, type JSX } from 'react'

import { PROVIDER_PRESETS } from '../../shared/types.js'
import type { BookSummary, SettingsView } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'

interface TopBarProps {
  book: BookSummary | null
  settings: SettingsView | null
  importing: boolean
  onLibrary(): void
  onImport(): void
  onSettings(): void
  onReparse(): void
  onSearch(): void
  onNotes(): void
  onMap(): void
  onLab(): void
  onCompose(): void
  onContent(): void
  onManual(): void
  notesActive?: boolean
  mapActive?: boolean
  labActive?: boolean
  composeActive?: boolean
  contentActive?: boolean
  onRenameBook?: () => void
  coreMode: boolean
  onToggleCoreMode(value: boolean): void
}

/** 精简模式轻提示只出现一次：写过这个键之后不再提示（与 `reading-notes-*` 其它偏好同前缀）。 */
const CORE_HINT_KEY = 'reading-notes-core-hint-done'

export function TopBar({
  book,
  settings,
  importing,
  onLibrary,
  onImport,
  onSettings,
  onReparse,
  onSearch,
  onNotes,
  onMap,
  onLab,
  onCompose,
  onContent,
  onManual,
  notesActive = false,
  mapActive = false,
  labActive = false,
  composeActive = false,
  contentActive = false,
  coreMode,
  onToggleCoreMode,
  onRenameBook,
}: TopBarProps): JSX.Element {
  useLocale()
  const [moreOpen, setMoreOpen] = useState(false)
  const moreRef = useRef<HTMLDivElement | null>(null)
  /**
   * 精简模式的「入口去哪了」提示。
   *
   * 精简模式默认开启、会隐藏 AI 内容库 / 知识地图 / AI 工作台三处入口，而唯一的开关在
   * 设置 → 通用里；新用户第一次看到顶栏会以为功能缺失。这里在首次进入时用一条一次性
   * 轻提示指明「更多」菜单，读完即写标记（localStorage 键与其他偏好同前缀）。
   */
  const [coreHint, setCoreHint] = useState(() => {
    if (!coreMode) return false
    try {
      return localStorage.getItem(CORE_HINT_KEY) !== '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    if (!coreHint) return
    try {
      localStorage.setItem(CORE_HINT_KEY, '1')
    } catch {
      // 存储不可用时只提示一次本会话，不再重复打扰。
    }
    const timer = window.setTimeout(() => setCoreHint(false), 8000)
    return () => window.clearTimeout(timer)
  }, [coreHint])

  useEffect(() => {
    if (!moreOpen) return
    function onPointerDown(event: PointerEvent): void {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') setMoreOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreOpen])
  const preset = settings ? PROVIDER_PRESETS.find((item) => item.id === settings.provider) : undefined
  /**
   * `settings` 在 App 里初始值是 `null`（等 IPC 返回），旧写法直接拼模板会渲染成
   * 「undefined · undefined」。这里按三种情况给文案：还没读到设置、演示模式、真实模型。
   */
  const modelLabel = !settings
    ? t('正在读取设置…')
    : settings.demo
      ? t('演示模式')
      : `${preset?.label ?? settings.provider} · ${settings.model}`
  /**
   * 顶栏的视图判定（#246）。
   *
   * 原来「当前正停在本书阅读视图」= `book && !notesActive && !mapActive && !labActive && !composeActive && !contentActive`
   * 在书名和「重新解析」两处各抄一遍，外层 `book || notesActive || mapActive || …` 又是同一组布尔的取反，
   * `!coreMode` 也散在三处。新增一个视图（统计页/周报）时很容易只改到其中一处，顶栏就会出现
   * 「书名还显示着、重新解析按钮却没了」这类自相矛盾的状态。这里只留两份语义化判断：
   * `otherViewActive`（任意非阅读视图开着）与 `fullNav`（非核心模式，显示全部导航项）。
   * 两处书名/重解析条件仍写成 `book && !otherViewActive`，为的是让 TS 在这个分支里把 `book` 收窄成非空。
   */
  const otherViewActive = notesActive || mapActive || labActive || composeActive || contentActive
  const fullNav = !coreMode
  return (
    <header className="topbar">
      <div className="topbar-left">
        <span
          className="wordmark"
          onClick={onLibrary}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onLibrary()
            }
          }}
        >
          {t('页边')}
        </span>
        {book || otherViewActive ? (
          <>
            <span className="topbar-divider" />
            {/* 「能不能重命名」不能和「显不显示书名」绑在同一个条件里：`onRenameBook` 是可选 prop，
                调用方没传时书名整条消失，顶栏只剩「书架」，用户看不出当前在哪本书里。 */}
            {book && !otherViewActive ? (
              onRenameBook ? (
                <button
                  type="button"
                  className="topbar-book topbar-book-button"
                  onClick={onRenameBook}
                  title={t('重命名书名')}
                >
                  {book.title}
                </button>
              ) : (
                <span className="topbar-book" title={book.title}>
                  {book.title}
                </span>
              )
            ) : null}
            <button type="button" className="ghost-button small" onClick={onLibrary}>
              {t('书架')}
            </button>
            {book && !otherViewActive ? (
              <button
                type="button"
                className="ghost-button small"
                onClick={onReparse}
                title={t('用新的解析器重新拆分章节')}
              >
                {t('重新解析')}
              </button>
            ) : null}
          </>
        ) : null}
      </div>
      <nav className="topbar-nav" aria-label={t('主要导航')}>
        {fullNav ? (
          <button
            type="button"
            className={`ghost-button small${contentActive ? ' is-active' : ''}`}
            onClick={onContent}
            title={t('生成内容库')}
          >
            {t('AI 内容库')}
          </button>
        ) : null}
        {book ? (
          <button
            type="button"
            className={`ghost-button small${composeActive ? ' is-active' : ''}`}
            onClick={onCompose}
            title={t('整本成稿')}
          >
            {t('成书')}
          </button>
        ) : null}
        <button
          type="button"
          className={`ghost-button small${notesActive ? ' is-active' : ''}`}
          onClick={onNotes}
          title={t('全库笔记')}
        >
          {t('笔记库')}
        </button>
        {fullNav ? (
          <button
            type="button"
            className={`ghost-button small${mapActive ? ' is-active' : ''}`}
            onClick={onMap}
            title={t('知识地图')}
          >
            {t('知识地图')}
          </button>
        ) : null}
        {fullNav ? (
          <button
            type="button"
            className={`ghost-button small${labActive ? ' is-active' : ''}`}
            onClick={onLab}
            title={t('AI 工作台')}
          >
            {t('AI 工作台')}
          </button>
        ) : null}
        {coreMode ? (
          <div className="topbar-more" ref={moreRef}>
            <button
              type="button"
              className={`ghost-button small${moreOpen ? ' is-active' : ''}`}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              title={t('更多工具')}
              onClick={() => setMoreOpen((value) => !value)}
            >
              {t('更多')}
            </button>
            {coreHint && !moreOpen ? (
              <span className="topbar-hint" role="status">
                {t('精简模式：进阶入口都收在「更多」里')}
              </span>
            ) : null}
            {moreOpen ? (
              <div className="topbar-more-menu" role="menu" aria-label={t('更多功能')}>
                {/* 精简模式隐藏的三个入口在这里就地可达：用户不必先去设置里关掉精简模式。 */}
                <span className="topbar-more-label">{t('进阶')}</span>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false)
                    onContent()
                  }}
                >
                  {t('AI 内容库')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false)
                    onMap()
                  }}
                >
                  {t('知识地图')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false)
                    onLab()
                  }}
                >
                  {t('AI 工作台')}
                </button>
                <span className="topbar-more-sep" aria-hidden="true" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false)
                    onToggleCoreMode(false)
                  }}
                >
                  {t('显示全部功能')}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </nav>
      <div className="topbar-right">
        <button type="button" className="ghost-button small" onClick={onSearch} title={t('搜索（⌘K）')}>
          {t('搜索')}
        </button>
        <span className="topbar-divider" />
        <button
          type="button"
          className={`model-pill${settings?.demo ? ' demo' : ''}`}
          title={settings?.demo ? t('当前是演示模式，点击配置真实模型') : t('当前模型，点击配置')}
          onClick={onSettings}
        >
          <span className="model-dot" />
          <span className="model-label">{modelLabel}</span>
        </button>
        <button type="button" className="ghost-button" onClick={onImport} disabled={importing}>
          {importing ? t('导入中…') : t('导入')}
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={onManual}
          title={t('使用手册：分章节的完整功能说明')}
          aria-label={t('使用手册')}
        >
          <svg className="od-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M9.6 9.3a2.5 2.5 0 1 1 3.3 2.4c-.6.24-.9.68-.9 1.3v.5" />
            <path d="M12 17h.01" />
          </svg>
        </button>
        <button type="button" className="icon-button" onClick={onSettings} title={t('设置')} aria-label={t('设置')}>
          <svg className="od-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7h8M16 7h4M4 12h4M12 12h8M4 17h10M18 17h2" />
            <circle cx="14" cy="7" r="2" />
            <circle cx="10" cy="12" r="2" />
            <circle cx="16" cy="17" r="2" />
          </svg>
        </button>
      </div>
    </header>
  )
}
