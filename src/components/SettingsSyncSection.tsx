import { Button, Field } from './Controls.js'
import { useEffect, useState, type JSX } from 'react'

import type { MergeSnapshotResult, SyncMergePolicy, SyncStatus } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { t } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'
import { MergeConflictReport, MergePolicySelect } from './MergeConflictReport.js'
import { formatBackupTime, formatBytes } from './settingsFormat.js'

interface SettingsSyncSectionProps {
  /** 「打开目录 / 打开外链」统一走父组件的 openPath（#68），失败提示渲染在正文末尾。 */
  onOpenPath(run: () => Promise<unknown>): void
}

/** 渲染设置同步区块组件。 */
export function SettingsSyncSection({ onOpenPath }: SettingsSyncSectionProps): JSX.Element {
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null)
  const [syncBusy, setSyncBusy] = useState<string | null>(null)
  const [syncNotice, setSyncNotice] = useState<string | null>(null)
  const [syncPassphrase, setSyncPassphrase] = useState('')
  const [mergePolicy, setMergePolicy] = useState<SyncMergePolicy>('newest')
  const [mergeResult, setMergeResult] = useState<MergeSnapshotResult | null>(null)
  const [pendingReload, setPendingReload] = useState(false)

  // 面板随设置对话框打开才挂载：这里的一次拉取即原来「打开设置时刷新同步状态」的效果。
  useEffect(() => {
    let cancelled = false
    void bridge
      .getSyncStatus()
      .then((status) => {
        if (!cancelled) setSyncStatus(status)
      })
      .catch(() => {
        if (!cancelled) setSyncStatus(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  /** 刷新同步。 */
  async function refreshSync(): Promise<void> {
    try {
      setSyncStatus(await bridge.getSyncStatus())
    } catch {
      setSyncStatus(null)
    }
  }

  /** 选择同步文件夹。 */
  async function chooseSyncFolder(): Promise<void> {
    setSyncBusy('choose')
    setSyncNotice(null)
    try {
      setSyncStatus(await bridge.chooseSyncFolder())
    } catch (error) {
      setSyncNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSyncBusy(null)
    }
  }

  /** 推送同步。 */
  async function pushSync(): Promise<void> {
    setSyncBusy('push')
    setSyncNotice(null)
    try {
      const snapshot = await bridge.pushSyncSnapshot()
      await refreshSync()
      setSyncNotice(`${t('已推送快照')} · ${formatBytes(snapshot.size)}`)
    } catch (error) {
      setSyncNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSyncBusy(null)
    }
  }

  /** 删除同步。 */
  async function deleteSync(name: string): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('删除同步快照'),
      message: t('删除这个同步快照？删除后无法恢复。'),
      confirmLabel: t('删除'),
      danger: true,
    })
    if (!confirmed) return
    setSyncBusy(name)
    setSyncNotice(null)
    try {
      setSyncStatus(await bridge.deleteSyncSnapshot(name))
    } catch (error) {
      setSyncNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSyncBusy(null)
    }
  }

  /** 合并同步。 */
  async function mergeSync(name: string): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('合并快照里的笔记'),
      message: t('会把快照里较新的笔记、PDF 标注和书签合并到当前库；不会删除本地内容。继续？'),
      confirmLabel: t('合并'),
    })
    if (!confirmed) return
    setSyncBusy(name)
    setSyncNotice(null)
    setMergeResult(null)
    try {
      // 走 `bridge`（渲染层访问主进程的唯一入口），不再直连 `window.api`：
      // 后者绕过了以后接 Web / 托管版时的替换点，也让 Storybook 的 api stub 覆盖不到这里（#240）。
      const result = await bridge.mergeSyncSnapshot(name, syncPassphrase.trim() || undefined, mergePolicy)
      setMergeResult(result)
      const skipped = result.skipped > 0 ? ` · ${t('跳过')} ${result.skipped}` : ''
      const conflict = result.conflictCount > 0 ? ` · ${t('冲突')} ${result.conflictCount}` : ''
      const counts = `${t('已合并')} · ${t('书')} ${result.books} · ${t('章节')} ${result.chapters} · ${t('笔记')} ${result.notes} · ${t('标注')} ${result.annotations} · ${t('书签')} ${result.bookmarks} · ${t('位置')} ${result.positions} · ${t('统计')} ${result.stats} · ${t('计划')} ${result.plans} · ${t('复盘')} ${result.reviews}${skipped}${conflict}`
      if (result.conflictCount > 0) {
        // 有冲突时先留在当前页展示明细，由用户确认后手动重载，避免 700ms 后刷新把报告冲掉。
        setSyncNotice(`${counts}。${t('查看完冲突明细后重新加载应用。')}`)
        setPendingReload(true)
      } else {
        setSyncNotice(`${counts}。${t('正在重新加载…')}`)
        window.setTimeout(() => window.location.reload(), 700)
      }
    } catch (error) {
      setSyncNotice(error instanceof Error ? error.message : String(error))
      setSyncBusy(null)
    }
  }

  /** 拉取并应用指定同步快照。 */
  async function pullSync(name: string): Promise<void> {
    const snapshot = syncStatus?.snapshots.find((item) => item.name === name)
    const older = Boolean(snapshot && syncStatus?.lastPullAt && snapshot.createdAt < syncStatus.lastPullAt)
    const confirmed = await confirmDialog({
      title: t('从同步快照恢复'),
      message: older
        ? t('这个快照比你上次恢复的更旧，恢复会覆盖本地较新的内容。应用会先自动备份当前状态，继续？')
        : t('恢复会替换当前的书籍、笔记和设置，并先自动备份当前状态。继续？'),
      confirmLabel: t('恢复并重载'),
      danger: true,
    })
    if (!confirmed) return
    setSyncBusy(name)
    setSyncNotice(null)
    try {
      await bridge.pullSyncSnapshot(name)
      setSyncNotice(t('正在重新加载…'))
    } catch (error) {
      setSyncNotice(error instanceof Error ? error.message : String(error))
      setSyncBusy(null)
    }
  }

  return (
    <div className="form-row settings-advanced">
      <label>{t('同步文件夹')}</label>
      <div className="backup-actions">
        <Button type="button" className="ghost-button small" onClick={() => void chooseSyncFolder()} disabled={syncBusy !== null}>
          {syncBusy === 'choose' ? t('选择中…') : t('选择文件夹')}
        </Button>
        <Button
          type="button"
          className="ghost-button small"
          onClick={() => void pushSync()}
          disabled={syncBusy !== null || !syncStatus?.folder}
        >
          {syncBusy === 'push' ? t('推送中…') : t('推送快照')}
        </Button>
        <Button type="button" className="text-button muted" onClick={() => void refreshSync()} disabled={syncBusy !== null}>
          {t('刷新')}
        </Button>
        <Button
          type="button"
          className="text-button muted"
          onClick={() => onOpenPath(() => bridge.openSyncFolder())}
          disabled={!syncStatus?.folder || syncBusy !== null}
        >
          {t('打开同步文件夹')}
        </Button>
        <Field
          type="password"
          value={syncPassphrase}
          onChange={(event) => setSyncPassphrase(event.target.value)}
          placeholder={t('加密口令（可选）')}
          aria-label={t('同步加密口令')}
          autoComplete="new-password"
        />
      </div>
      <p className="field-hint">
        {syncStatus?.folder
          ? `${t('同步目录')}：${syncStatus.folder}`
          : t('选择一个 iCloud Drive、Dropbox 或 NAS 文件夹；推送会生成一份整库快照，其他设备可以拉取恢复。')}
        {t('留空推送普通 zip；填了口令会加密成 .thinsync，拉取时需要同一口令。')}
      </p>
      <p className="field-hint">
        {syncStatus?.lastPushAt
          ? `${t('上次推送')}：${formatBackupTime(syncStatus.lastPushAt)}`
          : t('还没有推送过快照。')}
        {syncStatus?.lastPullAt ? ` · ${t('上次恢复')}：${formatBackupTime(syncStatus.lastPullAt)}` : ''}
        {syncStatus?.lastMergeAt ? ` · ${t('上次合并')}：${formatBackupTime(syncStatus.lastMergeAt)}` : ''}
      </p>
      <MergePolicySelect value={mergePolicy} onChange={setMergePolicy} disabled={syncBusy !== null} />
      {syncNotice ? <div className="inline-notice" role="status" aria-live="polite">{syncNotice}</div> : null}
      <MergeConflictReport result={mergeResult} />
      {pendingReload ? (
        <div className="backup-actions">
          <Button type="button" className="primary-button small" onClick={() => window.location.reload()}>
            {t('立即重新加载')}
          </Button>
        </div>
      ) : null}
      {syncStatus && syncStatus.snapshots.length > 0 ? (
        <div className="backup-list">
          {syncStatus.snapshots.map((item) => (
            <div key={item.name} className="backup-row">
              <div className="backup-row-main">
                <strong>{formatBackupTime(item.createdAt)}</strong>
                <span>{formatBytes(item.size)}{item.encrypted ? ` · ${t('已加密')}` : ''}</span>
              </div>
              <div className="backup-row-actions">
                <Button
                  type="button"
                  className="text-button"
                  onClick={() => void mergeSync(item.name)}
                  disabled={syncBusy !== null}
                >
                  {t('合并笔记')}
                </Button>
                <Button
                  type="button"
                  className="text-button"
                  onClick={() => void pullSync(item.name)}
                  disabled={syncBusy !== null}
                >
                  {syncBusy === item.name ? t('恢复中…') : t('恢复')}
                </Button>
                <Button
                  type="button"
                  className="text-button danger"
                  onClick={() => void deleteSync(item.name)}
                  disabled={syncBusy !== null}
                >
                  {t('删除')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
