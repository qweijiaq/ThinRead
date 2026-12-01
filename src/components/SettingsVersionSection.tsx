import { useState, type JSX } from 'react'

import type { AppInfo, UpdateCheckResult } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { t } from '../lib/i18n.js'

interface SettingsVersionSectionProps {
  appInfo: AppInfo | null
  /** 「打开目录 / 打开外链」统一走父组件的 openPath（#68），失败提示渲染在正文末尾。 */
  onOpenPath(run: () => Promise<unknown>): void
}

export function SettingsVersionSection({ appInfo, onOpenPath }: SettingsVersionSectionProps): JSX.Element | null {
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null)

  async function checkUpdates(): Promise<void> {
    if (updateBusy) return
    setUpdateBusy(true)
    setUpdateResult(null)
    try {
      setUpdateResult(await bridge.checkUpdate())
    } catch (error) {
      setUpdateResult({
        current: appInfo?.version ?? '',
        latest: null,
        hasUpdate: false,
        url: 'https://github.com/qweijiaq/ThinRead/releases',
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setUpdateBusy(false)
    }
  }

  return (
    <>
      {appInfo?.settingsCorruptBackupPath ? (
        <p className="inline-notice" role="status">
          {`${t('上次启动发现设置文件损坏，已恢复默认设置。原文件备份在')} ${appInfo.settingsCorruptBackupPath}`}
        </p>
      ) : null}
      {appInfo ? (
        <div className="settings-version">
          <p className="modal-meta">{t('页边')} v{appInfo.version} · {t('数据目录')} {appInfo.dataDir}</p>
          <div className="settings-version-actions">
            <button type="button" className="text-button" onClick={() => void checkUpdates()} disabled={updateBusy}>
              {updateBusy ? t('检查中…') : t('检查更新')}
            </button>
            {updateResult ? (
              updateResult.error ? (
                <button type="button" className="text-button muted" onClick={() => onOpenPath(() => bridge.openRelease(updateResult.url))}>
                  {`${t('检查失败，打开 Releases')}`}
                </button>
              ) : updateResult.hasUpdate ? (
                <button type="button" className="text-button accent" onClick={() => onOpenPath(() => bridge.openRelease(updateResult.url))}>
                  {`${t('发现新版本')} v${updateResult.latest} · ${t('去下载')}`}
                </button>
              ) : (
                <span className="field-hint">{t('已是最新版本。')}</span>
              )
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}
