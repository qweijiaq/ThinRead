import { Button } from './Controls.js'
import { useState, type JSX } from 'react'

import type { AppInfo, UpdateCheckResult } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { t } from '../lib/i18n.js'
import { middleTruncate } from '../lib/text-format.js'

interface SettingsVersionSectionProps {
  appInfo: AppInfo | null
  /** 「打开目录 / 打开外链」统一走父组件的 openPath（#68），失败提示渲染在正文末尾。 */
  onOpenPath(run: () => Promise<unknown>): void
}

/** 渲染设置版本区块组件。 */
export function SettingsVersionSection({ appInfo, onOpenPath }: SettingsVersionSectionProps): JSX.Element | null {
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null)

  /** 校验更新。 */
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
          {/* 键值固定两列（准则 #6）：冒号拼接在长路径下会折行错位；
              数据目录从中间截断，完整路径挂 title（准则 #11）。 */}
          <div className="version-grid">
            <span>{t('版本')}</span>
            <strong>v{appInfo.version}</strong>
            <span>{t('数据目录')}</span>
            <strong data-tip={appInfo.dataDir}>{middleTruncate(appInfo.dataDir, 48)}</strong>
          </div>
          <div className="settings-version-actions">
            <Button type="button" className="text-button" onClick={() => void checkUpdates()} disabled={updateBusy}>
              {updateBusy ? t('检查中…') : t('检查更新')}
            </Button>
            {updateResult ? (
              updateResult.error ? (
                <Button type="button" className="text-button muted" onClick={() => onOpenPath(() => bridge.openRelease(updateResult.url))}>
                  {`${t('检查失败，打开 Releases')}`}
                </Button>
              ) : updateResult.hasUpdate ? (
                <Button type="button" className="text-button accent" onClick={() => onOpenPath(() => bridge.openRelease(updateResult.url))}>
                  {`${t('发现新版本')} v${updateResult.latest} · ${t('去下载')}`}
                </Button>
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
