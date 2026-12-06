import { type JSX } from 'react'

import { t } from '../lib/i18n.js'
import { DialogShell } from './DialogShell.js'

interface ShortcutsHelpProps {
  open: boolean
  onClose(): void
  /** 阅读器是否可用：只在书架/阅读视图列出翻页、专注等阅读键位。 */
  showReaderKeys: boolean
}

/**
 * 全局快捷键帮助（#a11y / ?）。
 *
 * 以前「?」只在阅读器里生效、面板也只挂在 `Reader` 里，其它视图（内容库、地图、笔记、
 * 工作台、统计……）按 ? 没有任何反应；且连阅读器自己的面板都没列出 ⌘K 这条全局搜索键。
 * 现在提到 App 级：任何视图按 ? 都打开这同一个面板，内容补齐了已实现但从未展示的键位。
 */
export function ShortcutsHelp({ open, onClose, showReaderKeys }: ShortcutsHelpProps): JSX.Element | null {
  return (
    <DialogShell
      open={open}
      onClose={onClose}
      ariaLabel={t('快捷键')}
      title={t('快捷键')}
      subtitle={t('随时按 ? 打开或关闭本帮助。')}
      modalClassName="modal shortcuts-help"
      initialFocusSelector="button"
      subtitleClassName="modal-subtitle"
    >
      <p className="shortcuts-note">
        {t('这里只是键位速查；完整手册见顶栏「使用手册」图标（? 形）。')}
      </p>
      <dl className="shortcuts-list">
        <div><dt>⌘K / Ctrl+K</dt><dd>{t('打开 / 关闭搜索')}</dd></div>
        {showReaderKeys ? (
          <>
            <div><dt>← / →</dt><dd>{t('上一章 / 下一章')}</dd></div>
            <div><dt>j / k</dt><dd>{t('下一章 / 上一章')}</dd></div>
            <div><dt>f</dt><dd>{t('进入 / 退出专注')}</dd></div>
            <div><dt>b</dt><dd>{t('在当前位置加书签')}</dd></div>
            <div><dt>g / G</dt><dd>{t('跳到章首 / 章尾')}</dd></div>
          </>
        ) : null}
        <div><dt>Esc</dt><dd>{t('关闭弹层或退出专注')}</dd></div>
        <div><dt>?</dt><dd>{t('显示 / 隐藏本帮助')}</dd></div>
      </dl>
    </DialogShell>
  )
}
