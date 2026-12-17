import { Button, menuKeyDown } from './Controls.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import { PROVIDER_PRESETS } from '../../shared/types.js'
import type { BookSummary, SettingsView } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { Icon, type IconName } from './icons.js'

export type ShelfSection = 'home' | 'books' | 'favorites'
interface TopBarProps {
  section?: ShelfSection
  activeView?: string
  onSection?(section: ShelfSection): void
  onStats?(): void
  onTrash?(): void
  onCollapse?(): void
  collapsed?: boolean
  onDeepRead?(): void
  book: BookSummary | null
  settings: SettingsView | null
  importing: boolean
  onLibrary(): void
  onImport(): void
  onSettings(): void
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
  /** 首次使用引导开着时不要抢提示：引导关掉后再在书架页给一次。 */
  onboardingOpen?: boolean
}

/** 精简模式轻提示只出现一次：写过这个键之后不再提示（与 `reading-notes-*` 其它偏好同前缀）。 */
const CORE_HINT_KEY = 'reading-notes-core-hint-done'

/** 渲染顶部栏组件。 */
export function TopBar({
  section, activeView, onSection, onStats, onTrash, onCollapse, collapsed, onDeepRead,
  book,
  settings,
  importing,
  onLibrary,
  onImport,
  onSettings,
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
  onboardingOpen = false,
}: TopBarProps): JSX.Element {
  const locale = useLocale()
  const query = locale === 'en' ? '(min-width: 1920px)' : '(min-width: 1680px)'
  const [wide, setWide] = useState(() => window.matchMedia(query).matches)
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
    if (!moreOpen) return
    /** 处理指针按下事件。 */
    function onPointerDown(event: PointerEvent): void {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
    /** 处理键盘快捷键事件。 */
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setMoreOpen(false)
        moreRef.current?.querySelector('button')?.focus()
      }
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
   * 「书名还显示着、别处按钮却没了」这类自相矛盾的状态。这里只留两份语义化判断：
   * `otherViewActive`（任意非阅读视图开着）与 `fullNav`（非核心模式，显示全部导航项）。
   * 书名条件仍写成 `book && !otherViewActive`，为的是让 TS 在这个分支里把 `book` 收窄成非空。
   */
  const otherViewActive = notesActive || mapActive || labActive || composeActive || contentActive
  const fullNav = !coreMode
  const inlineTools = fullNav && wide
  useEffect(() => {
    const media = window.matchMedia(query)
    /** 更新数据。 */
    const update = () => {
      setWide(media.matches)
      setMoreOpen(false)
    }
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  /**
   * 精简模式提示只在书架页给，且要等引导弹窗关掉：阅读器里正文才是主角，
   * 同一屏再叠一条「入口去哪了」的气泡只会分散注意力（首次打开示例书时三条系统提示同屏）。
   * 标记也只在真正显示时才写，否则引导期间就把这一次机会白烧掉了。
   */
  const showCoreHint = coreMode && coreHint && !onboardingOpen && !(book && !otherViewActive)

  useEffect(() => {
    if (!showCoreHint) return
    try {
      localStorage.setItem(CORE_HINT_KEY, '1')
    } catch {
      // 存储不可用时只提示一次本会话，不再重复打扰。
    }
    const timer = window.setTimeout(() => setCoreHint(false), 8000)
    return () => window.clearTimeout(timer)
  }, [showCoreHint])

  const rail = Boolean(onSection && (activeView !== 'reader' || !book))
  /** 渲染顶部导航栏的单个图标按钮项。 */
  function item(icon: IconName, label: string, action: () => void, active = false): JSX.Element {
    return <Button type="button" className="rail-link" aria-current={active ? 'page' : undefined}
      aria-label={label} title={label} onClick={action}>
      <Icon name={icon} size={18} /><span>{label}</span>
    </Button>
  }
  return (
    <header className={rail ? 'topbar rail-bar' : 'topbar reading-bar'}>
      {rail && (
        <aside className="navigation-rail">
          <div className="rail-brand">
            <Button type="button" className="wordmark" onClick={() => onSection?.('home')}>
              <Icon name="formatEpub" size={20} /><span>{t('页边')}</span>
            </Button>
            <Button type="button" className="icon-button" onClick={onCollapse}
              aria-expanded={!collapsed} aria-label={t('切换导航栏')}><Icon name="rail" size={18} /></Button>
          </div>
          <Button type="button" className="rail-search" aria-label={t('搜索')} onClick={onSearch}>
            <Icon name="search" /><span>{t('搜索')}</span><kbd aria-hidden="true" />
          </Button>
          <nav aria-label={t('主要导航')} className="rail-links">
            <span className="rail-group-label">{t('阅读')}</span>
            {item('home', t('首页'), () => onSection?.('home'), activeView === 'reader' && section === 'home')}
            {item('shelf', t('书架'), onLibrary, activeView === 'reader' && section === 'books')}
            {item('heart', t('收藏'), () => onSection?.('favorites'), activeView === 'reader' && section === 'favorites')}
            <span className="rail-group-label">{t('记录')}</span>
            {item('notes', t('笔记库'), onNotes, notesActive)}
            {book && item('compose', t('成书'), onCompose, composeActive)}
            {onStats && item('stats', t('阅读统计'), onStats, activeView === 'stats' || activeView === 'weekly')}
            {fullNav && <>
              <span className="rail-group-label">{t('工具')}</span>
              {item('map', t('知识地图'), onMap, mapActive)}
              {item('lab', t('AI 工作台'), onLab, labActive)}
              {item('content', t('AI 内容库'), onContent, contentActive)}
            </>}
          </nav>
          <div className="rail-bottom">
            {onTrash && item('trash', t('最近删除'), onTrash)}
            {item('help', t('使用手册'), onManual, activeView === 'manual')}
            {item('settings', t('设置'), onSettings)}
          </div>
        </aside>
      )}
      {!rail && <div className="topbar-left">
        <Button type="button" className="wordmark" onClick={onLibrary}>
          <Icon name="formatEpub" size={20} />
          {t('页边')}
        </Button>
        {book || otherViewActive ? (
          <>
            <span className="topbar-divider" />
            {/* 「能不能重命名」不能和「显不显示书名」绑在同一个条件里：`onRenameBook` 是可选 prop，
                调用方没传时书名整条消失，顶栏只剩「书架」，用户看不出当前在哪本书里。 */}
            {book && !otherViewActive ? (
              onRenameBook ? (
                <Button
                  type="button"
                  className="topbar-book topbar-book-button"
                  onClick={onRenameBook}
                  title={book.title + ' · ' + t('重命名书名')}
                >
                  {book.title}
                </Button>
              ) : (
                <span className="topbar-book" data-tip={book.title}>
                  {book.title}
                </span>
              )
            ) : null}
            <Button type="button" className="ghost-button small" onClick={onLibrary}>
              <Icon name="shelf" size={14} />
              {t('书架')}
            </Button>
          </>
        ) : null}
      </div>}
      <nav className="topbar-nav" aria-label={rail ? t('更多功能') : t('主要导航')}>
        {!rail && <>
        {book && onDeepRead && <Button type="button" className="ghost-button small" onClick={onDeepRead}>
          <Icon name="formatEpub" size={14} />{t('深度阅读')}
        </Button>}
        {inlineTools ? (
          <Button
            type="button"
            className={`ghost-button small${contentActive ? ' is-active' : ''}`}
            onClick={onContent}
            title={t('生成内容库')}
          >
            <Icon name="content" size={14} />
            {t('AI 内容库')}
          </Button>
        ) : null}
        {book ? (
          <Button
            type="button"
            className={`ghost-button small${composeActive ? ' is-active' : ''}`}
            onClick={onCompose}
            title={t('整本成稿')}
          >
            <Icon name="compose" size={14} />
            {t('成书')}
          </Button>
        ) : null}
        <Button
          type="button"
          className={`ghost-button small${notesActive ? ' is-active' : ''}`}
          onClick={onNotes}
          title={t('全库笔记')}
        >
          <Icon name="notes" size={14} />
          {t('笔记库')}
        </Button>
        {inlineTools ? (
          <Button
            type="button"
            className={`ghost-button small${mapActive ? ' is-active' : ''}`}
            onClick={onMap}
            title={t('知识地图')}
          >
            <Icon name="map" size={14} />
            {t('知识地图')}
          </Button>
        ) : null}
        {inlineTools ? (
          <Button
            type="button"
            className={`ghost-button small${labActive ? ' is-active' : ''}`}
            onClick={onLab}
            title={t('AI 工作台')}
          >
            <Icon name="lab" size={14} />
            {t('AI 工作台')}
          </Button>
        ) : null}
        </>}
        {coreMode || (!rail && !inlineTools) ? (
          <div className="topbar-more" ref={moreRef}>
            <Button
              type="button"
              className={`ghost-button small${moreOpen ? ' is-active' : ''}`}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              title={t('更多工具')}
              onClick={() => setMoreOpen((value) => !value)}
              onKeyDown={e => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setMoreOpen(true)
                  requestAnimationFrame(() => moreRef.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus())
                }
              }}
            >
              {t('更多')}
              <Icon name="caretDown" size={14} className={`topbar-more-caret${moreOpen ? ' is-open' : ''}`} />
            </Button>
            {showCoreHint && !moreOpen ? (
              <span className="topbar-hint" role="status">
                {t('精简模式：进阶入口都收在「更多」里')}
              </span>
            ) : null}
            {moreOpen ? (
              <div className="topbar-more-menu" role="menu" onKeyDown={menuKeyDown} aria-label={t('更多功能')}>
                {/* 精简模式隐藏的三个入口在这里就地可达：用户不必先去设置里关掉精简模式。 */}
                <span className="topbar-more-label">{t('进阶')}</span>
                <Button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false)
                    onContent()
                  }}
                >
                  {t('AI 内容库')}
                </Button>
                <Button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false)
                    onMap()
                  }}
                >
                  {t('知识地图')}
                </Button>
                <Button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false)
                    onLab()
                  }}
                >
                  {t('AI 工作台')}
                </Button>
                {coreMode && <>
                  <span className="topbar-more-sep" aria-hidden="true" />
                  <Button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false)
                      onToggleCoreMode(false)
                    }}
                  >
                    {t('显示全部功能')}
                  </Button>
                </>}
              </div>
            ) : null}
          </div>
        ) : null}
      </nav>
      <div className="topbar-right">
        {!rail && <Button type="button" className="ghost-button small" onClick={onSearch} title={t('搜索（⌘K）')}>
          <Icon name="search" size={14} />
          {t('搜索')}
        </Button>}
        <span className="topbar-divider" />
        <Button
          type="button"
          className={`model-pill${settings?.demo ? ' demo' : ''}`}
          title={modelLabel + ' · ' + (settings?.demo ? t('当前是演示模式，点击配置真实模型') : t('当前模型，点击配置'))}
          onClick={onSettings}
        >
          <span className="model-dot" />
          <span className="model-label">{modelLabel}</span>
        </Button>
        <Button type="button" className="ghost-button" onClick={onImport} disabled={importing}>
          <Icon name="import" size={16} />
          {importing ? t('导入中…') : t('导入')}
        </Button>
        {!rail && <><Button
          type="button"
          className="icon-button"
          onClick={onManual}
          title={t('使用手册：分章节的完整功能说明')}
          aria-label={t('使用手册')}
        >
          <Icon name="help" size={16} />
        </Button>
        <Button type="button" className="icon-button" onClick={onSettings} title={t('设置')} aria-label={t('设置')}>
          <Icon name="settings" size={16} />
        </Button></>}
      </div>
    </header>
  )
}
