import fs from 'node:fs/promises'

import { dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow, OpenDialogOptions } from 'electron'

import { backupIdArgs, rendererErrorReportArgs } from '../../shared/ipc-schemas.js'
import type { SaveFileResult } from '../../shared/types.js'
import {
  backupsDir,
  createBackup,
  deleteBackup,
  exportBackup,
  importBackupArchive,
  listBackups,
  restoreBackup,
} from '../backup.js'
import { buildDiagnosticsArchive } from '../diagnostics.js'
import { logErrorEvent } from '../logger.js'
import { reloadWindowSoon } from '../window-reload.js'
import { parseIpc } from './parse.js'

interface BackupIpcContext {
  getWindow: () => BrowserWindow | null
  dataDir: string
  cancelAllAiJobs: () => void
  autoBackup: (label: string) => Promise<unknown>
}

/** 注册备份IPC。 */
export function registerBackupIpc({ getWindow, dataDir, cancelAllAiJobs, autoBackup }: BackupIpcContext): void {
  ipcMain.handle('backup:create', () => createBackup(dataDir, 'manual'))

  ipcMain.handle('backup:list', () => listBackups(dataDir))

  ipcMain.handle('backup:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('backup:delete', backupIdArgs, [rawId])
    deleteBackup(dataDir, id)
  })

  ipcMain.handle('backup:export', async (_event, rawId: unknown): Promise<SaveFileResult> => {
    const [id] = parseIpc('backup:export', backupIdArgs, [rawId])
    const info = listBackups(dataDir).find((item) => item.id === id)
    if (!info) throw new Error('找不到这个备份。')
    const win = getWindow()
    const options = {
      title: '导出备份',
      defaultPath: `ThinRead-backup-${info.createdAt.slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const destination = result.filePath.toLowerCase().endsWith('.zip') ? result.filePath : `${result.filePath}.zip`
    exportBackup(dataDir, id, destination)
    return { saved: true, path: destination }
  })

  ipcMain.handle('backup:export-library', async (): Promise<SaveFileResult> => {
    // 先弹保存对话框、拿到目标路径再创建备份：`createBackup` 是同步 IO（复制数据库、
    // 扫描书文件、zipSync），放在对话框之前既会卡住窗口等一个可能被取消的操作，
    // 又会在用户取消后永久留下一次 `manual` 备份（手动备份不会被自动回收）。
    const win = getWindow()
    const options = {
      title: '导出整库',
      defaultPath: `ThinRead-library-${new Date().toISOString().slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const destination = result.filePath.toLowerCase().endsWith('.zip') ? result.filePath : `${result.filePath}.zip`
    const info = createBackup(dataDir, 'manual', '整库导出')
    try {
      exportBackup(dataDir, info.id, destination)
    } catch (error) {
      // 导出失败就不要把这次临时快照留在备份列表里。
      await deleteBackup(dataDir, info.id)
      throw error
    }
    return { saved: true, path: destination }
  })

  ipcMain.handle('backup:import-library', async (): Promise<SaveFileResult> => {
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '导入整库',
      properties: ['openFile'],
      filters: [{ name: '页边整库包', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return { saved: false, path: null }
    cancelAllAiJobs()
    const info = importBackupArchive(dataDir, result.filePaths[0]!)
    restoreBackup(dataDir, info.id, { safetyBackup: true })
    const window = getWindow()
    reloadWindowSoon(window)
    return { saved: true, path: result.filePaths[0]! }
  })

  ipcMain.handle('backup:open-dir', async () => {
    const dir = backupsDir(dataDir)
    await fs.mkdir(dir, { recursive: true })
    await shell.openPath(dir)
  })

  ipcMain.handle('app:export-diagnostics', async (): Promise<SaveFileResult> => {
    const win = getWindow()
    const options = {
      title: '导出诊断包',
      defaultPath: `ThinRead-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const destination = result.filePath.toLowerCase().endsWith('.zip') ? result.filePath : `${result.filePath}.zip`
    const archive = buildDiagnosticsArchive(dataDir)
    await fs.writeFile(destination, Buffer.from(archive))
    return { saved: true, path: destination }
  })

  ipcMain.handle('app:log-renderer-error', (_event, rawReport: unknown) => {
    const [report] = parseIpc('app:log-renderer-error', rendererErrorReportArgs, [rawReport])
    const scope = report.scope.trim().slice(0, 60) || 'app'
    logErrorEvent(`renderer:${scope}`, report.message, {
      ...(report.stack ? { stack: report.stack.slice(0, 6000) } : {}),
      ...(report.componentStack ? { componentStack: report.componentStack.slice(0, 4000) } : {}),
      ...(report.url ? { url: report.url.slice(0, 300) } : {}),
    })
  })

  ipcMain.handle('backup:restore', async (_event, rawId: unknown) => {
    const [id] = parseIpc('backup:restore', backupIdArgs, [rawId])
    cancelAllAiJobs()
    // 先手动备份一次就够了：`restoreBackup` 的 `safetyBackup` 会在内部再创建一份完全相同的
    // 快照（复制数据库 + 扫描书文件 + zipSync 都是主进程同步 IO）。两份快照之间还夹着恢复动作，
    // 用户也分不清哪个才是「恢复前」的状态。这里显式备份能带上更清楚的 label，因此不再传 safetyBackup。
    await autoBackup('恢复备份前')
    restoreBackup(dataDir, id)
    const window = getWindow()
    reloadWindowSoon(window)
  })

}

