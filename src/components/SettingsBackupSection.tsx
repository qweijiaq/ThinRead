import { Button } from './Controls.js'
import { useEffect, useState, type JSX } from 'react'

import type { BackupInfo } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { t } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { formatBackupTime, formatBytes } from './settingsFormat.js'

interface SettingsBackupSectionProps {
  /** 「打开目录 / 打开外链」统一走父组件的 openPath（#68），失败提示渲染在正文末尾。 */
  onOpenPath(run: () => Promise<unknown>): void
}

/** 渲染设置备份区块组件。 */
export function SettingsBackupSection({ onOpenPath }: SettingsBackupSectionProps): JSX.Element {
  const [backups, setBackups] = useState<BackupInfo[]>([])
  const [backupBusy, setBackupBusy] = useState<string | null>(null)
  const [backupError, setBackupError] = useState<string | null>(null)
  const [backupNotice, setBackupNotice] = useState<string | null>(null)

  // 面板随设置对话框打开才挂载：这里的一次拉取即原来「打开设置时刷新备份列表」的效果。
  useEffect(() => {
    let cancelled = false
    void bridge
      .listBackups()
      .then((items) => {
        if (!cancelled) setBackups(items)
      })
      .catch((error: unknown) => {
        if (!cancelled) setBackupError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      cancelled = true
    }
  }, [])

  /** 构造备份。 */
  async function makeBackup(): Promise<void> {
    if (backupBusy) return
    setBackupBusy('create')
    setBackupError(null)
    setBackupNotice(null)
    try {
      const info = await bridge.createBackup()
      setBackups(await bridge.listBackups())
      setBackupNotice(`${t('已创建备份')} · ${formatBytes(info.bytes)}`)
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : String(error))
    } finally {
      setBackupBusy(null)
    }
  }

  /** 导出最新备份。 */
  async function exportLatestBackup(): Promise<void> {
    const latest = backups[0]
    if (!latest || backupBusy) return
    setBackupBusy('export')
    setBackupError(null)
    setBackupNotice(null)
    try {
      const saved = await bridge.exportBackup(latest.id)
      if (saved.saved) setBackupNotice(`${t('备份已导出到')} ${saved.path}`)
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : String(error))
    } finally {
      setBackupBusy(null)
    }
  }

  /** 导出书库。 */
  async function exportLibrary(): Promise<void> {
    if (backupBusy) return
    setBackupBusy('library-export')
    setBackupError(null)
    setBackupNotice(null)
    try {
      const saved = await bridge.exportLibrary()
      if (saved.saved) setBackupNotice(`${t('整库已导出到')} ${saved.path}`)
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : String(error))
    } finally {
      setBackupBusy(null)
    }
  }

  /** 导入书库。 */
  async function importLibrary(): Promise<void> {
    if (backupBusy) return
    const confirmed = await confirmDialog({
      title: t('导入整库'),
      message: t('导入会替换当前书籍、笔记、生成内容、设置和阅读统计，并先自动备份当前状态。继续？'),
      confirmLabel: t('导入并重载'),
      danger: true,
    })
    if (!confirmed) return
    setBackupBusy('library-import')
    setBackupError(null)
    setBackupNotice(null)
    try {
      const saved = await bridge.importLibrary()
      if (saved.saved) setBackupNotice(t('整库已导入，正在重新加载…'))
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : String(error))
    } finally {
      setBackupBusy(null)
    }
  }

  /** 导出诊断信息。 */
  async function exportDiagnostics(): Promise<void> {
    if (backupBusy) return
    setBackupBusy('diagnostics')
    setBackupError(null)
    setBackupNotice(null)
    try {
      const saved = await bridge.exportDiagnostics()
      if (saved.saved) setBackupNotice(`${t('诊断包已导出到')} ${saved.path}`)
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : String(error))
    } finally {
      setBackupBusy(null)
    }
  }

  /** 恢复备份。 */
  async function restoreBackup(item: BackupInfo): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('恢复这个备份'),
      message: `${t('将用')} ${formatBackupTime(item.createdAt)} ${t('的备份替换当前书籍、章节、笔记和设置，应用会重新加载。当前状态会先自动备份。继续？')}`,
      confirmLabel: t('恢复并重载'),
      danger: true,
    })
    if (!confirmed) return
    setBackupBusy(item.id)
    setBackupError(null)
    setBackupNotice(t('正在恢复备份…'))
    try {
      await bridge.restoreBackup(item.id)
    } catch (error) {
      setBackupBusy(null)
      setBackupError(error instanceof Error ? error.message : String(error))
    }
  }

  /** 移除备份。 */
  async function removeBackup(item: BackupInfo): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('删除备份'),
      message: `${t('删除')} ${formatBackupTime(item.createdAt)} ${t('的备份？这不会影响当前书籍。')}`,
      confirmLabel: t('删除'),
      danger: true,
    })
    if (!confirmed) return
    setBackupError(null)
    try {
      await bridge.deleteBackup(item.id)
      setBackups(await bridge.listBackups())
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <>
      <div className="settings-divider" />

      <div className="form-row settings-advanced">
        <label>{t('数据备份')}</label>
        <div className="backup-actions">
          <Button type="button" className="ghost-button small" onClick={() => void makeBackup()} disabled={backupBusy !== null}>
            {backupBusy === 'create' ? t('备份中…') : t('立即备份')}
          </Button>
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => void exportLatestBackup()}
            disabled={backups.length === 0 || backupBusy !== null}
          >
            {backupBusy === 'export' ? t('导出中…') : t('导出最新备份')}
          </Button>
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => void exportLibrary()}
            disabled={backupBusy !== null}
          >
            {backupBusy === 'library-export' ? t('导出中…') : t('导出整库')}
          </Button>
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => void importLibrary()}
            disabled={backupBusy !== null}
          >
            {backupBusy === 'library-import' ? t('导入中…') : t('导入整库')}
          </Button>
          <Button type="button" className="text-button muted" onClick={() => onOpenPath(() => bridge.openBackupsDir())}>
            {t('打开备份目录')}
          </Button>
          <Button
            type="button"
            className="text-button muted"
            onClick={() => void exportDiagnostics()}
            disabled={backupBusy !== null}
            title={t('导出不含书籍正文、笔记内容和 API Key 的本地日志与运行信息')}
          >
            {backupBusy === 'diagnostics' ? t('打包中…') : t('导出诊断包')}
          </Button>
        </div>
        <p className="field-hint">
          {t('备份包含数据库、设置和书文件引用；书文件按内容去重，多个备份只存一份。合并、拆分、重新拆分章节或删除书籍前会自动备份；恢复后会重新加载应用。')}{' '}
          {t('诊断包用于排查问题：包含版本、日志和脱敏后的模型设置，不包含书籍正文、笔记内容或 API Key。')}
        </p>
        {backupError ? <div className="inline-error" role="alert">{backupError}</div> : null}
        {backupNotice ? <div className="inline-notice" role="status" aria-live="polite">{backupNotice}</div> : null}
        <div className="backup-list">
          {backups.length === 0 ? (
            <p className="backup-empty">{t('还没有备份。第一次合并、拆分或删除书籍时也会自动生成。')}</p>
          ) : (
            backups.slice(0, 10).map((item) => (
              <div key={item.id} className="backup-row">
                <div className="backup-row-main">
                  <strong>{formatBackupTime(item.createdAt)}</strong>
                  <span>
                    {item.kind === 'auto' ? t('自动备份') : t('手动备份')}
                    {item.label ? ` · ${item.label === '每日自动备份' ? t('每日自动备份') : item.label === '恢复前自动备份' ? t('恢复前自动备份') : item.label}` : ''} · {formatBytes(item.bytes)}
                  </span>
                </div>
                <div className="backup-row-actions">
                  <Button
                    type="button"
                    className="text-button"
                    onClick={() => void restoreBackup(item)}
                    disabled={backupBusy !== null}
                  >
                    {t('恢复')}
                  </Button>
                  <Button
                    type="button"
                    className="text-button danger"
                    onClick={() => void removeBackup(item)}
                    disabled={backupBusy !== null}
                  >
                    {t('删除')}
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  )
}
