import { dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow, OpenDialogOptions } from 'electron'

import {
  bookIdArgs,
  bookShelfStatusArgs,
  idArgs,
  opdsEntryArgs,
  opdsListArgs,
  pdfAnnotationSaveArgs,
  pdfAnnotationUpdateArgs,
  pdfAnnotationsArgs,
  syncPassphraseArgs,
  webdavSaveArgs,
} from '../../shared/ipc-schemas.js'
import { getNoteQuality, setBookShelfStatus } from '../db.js'
import {
  deletePdfAnnotation,
  listPdfAnnotations,
  listPdfAnnotationsForBook,
  savePdfAnnotation,
  updatePdfAnnotation,
} from '../db-pdf.js'
import { readAiUsage } from '../ai/usage.js'
import { reloadWindowSoon } from '../window-reload.js'
import { getAiPricing, getWebDavConfigView, saveWebDavConfig } from '../settings.js'
import { chooseSyncFolder, deleteSyncSnapshot, getSyncStatus, mergeSyncSnapshot, pullSyncSnapshot, pushSyncSnapshot } from '../sync.js'
import { deleteWebDavSnapshot, inspectWebDavSnapshot, listWebDavSnapshots, mergeWebDavSnapshot, pullWebDavSnapshot, pushWebDavNotesSnapshot, pushWebDavSnapshot, testWebDavConnection } from '../webdav-sync.js'
import { importOpdsBook, listOpds } from '../opds.js'
import { parseIpc } from './parse.js'

export interface ExtrasContext {
  getWindow(): BrowserWindow | null
  dataDir: string
  cancelAllAiJobs(): void
}

/**
 * 各路同步通道统一读加密口令。
 *
 * 之前只有 WebDAV 系列把非字符串静默降级成 `''`——用户以为推的是加密快照，实际是明文，
 * 与本地 `sync:*` 抛错的行为也不一致。现在统一走同一份校验。
 */
function readPassphrase(channel: string, value: unknown): string {
  const [passphrase] = parseIpc(channel, syncPassphraseArgs, [value])
  return passphrase ?? ''
}

/** 书架状态、用量/质量统计、文件夹同步和 PDF 标注；从 ipc.ts 拆出的独立领域。 */
export function registerExtrasIpc({ getWindow, dataDir, cancelAllAiJobs }: ExtrasContext): void {
  ipcMain.handle('books:set-shelf-status', (_event, bookId: unknown, status: unknown) => {
    const [id, next] = parseIpc('books:set-shelf-status', bookShelfStatusArgs, [bookId, status])
    return setBookShelfStatus(id, next)
  })

  ipcMain.handle('ai:usage', (_event, days?: number) => readAiUsage(dataDir, days, getAiPricing()))

  ipcMain.handle('stats:note-quality', () => getNoteQuality())

  ipcMain.handle('opds:list', (_event, url: unknown, auth?: unknown) => {
    const [target, credentials] = parseIpc('opds:list', opdsListArgs, [url, auth])
    if (!target || !target.trim()) throw new Error('请填写 OPDS 地址。')
    return listOpds(target.trim(), credentials)
  })

  ipcMain.handle('opds:import', (_event, entry: unknown, auth?: unknown) => {
    // 渲染层会加载导入的 EPUB/网页内容，一旦存在 XSS，IPC 边界不能只靠 `as` 断言。
    const [parsed, credentials] = parseIpc('opds:import', opdsEntryArgs, [entry, auth])
    return importOpdsBook(parsed, dataDir, credentials)
  })

  ipcMain.handle('sync:status', () => getSyncStatus())

  ipcMain.handle('sync:webdav-config', () => getWebDavConfigView())
  ipcMain.handle('sync:webdav-save', (_event, rawInput: unknown) => {
    const [input] = parseIpc('sync:webdav-save', webdavSaveArgs, [rawInput])
    return saveWebDavConfig(input)
  })
  ipcMain.handle('sync:webdav-test', () => testWebDavConnection())
  ipcMain.handle('sync:webdav-push', (_event, passphrase?: unknown) =>
    pushWebDavSnapshot(dataDir, readPassphrase('sync:webdav-push', passphrase)),
  )
  ipcMain.handle('sync:webdav-push-notes', (_event, passphrase?: unknown) =>
    pushWebDavNotesSnapshot(dataDir, readPassphrase('sync:webdav-push-notes', passphrase)),
  )
  ipcMain.handle('sync:webdav-list', () => listWebDavSnapshots())
  ipcMain.handle('sync:webdav-pull', async (_event, name: unknown, passphrase?: unknown) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('同步快照名称无效。')
    // 与本地 sync:pull 对齐：整库替换前先停掉 AI/OCR/导入任务，恢复后重载渲染进程，
    // 否则在跑的任务会把结果写回刚恢复的库，界面也还在显示旧数据。
    cancelAllAiJobs()
    await pullWebDavSnapshot(dataDir, name, readPassphrase('sync:webdav-pull', passphrase))
    const window = getWindow()
    reloadWindowSoon(window)
    return { ok: true }
  })
  ipcMain.handle('sync:webdav-inspect', async (_event, name: unknown, passphrase?: unknown) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('同步快照名称无效。')
    return inspectWebDavSnapshot(name, readPassphrase('sync:webdav-inspect', passphrase))
  })

  ipcMain.handle('sync:webdav-merge', async (_event, name: unknown, passphrase?: unknown) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('同步快照名称无效。')
    return mergeWebDavSnapshot(dataDir, name, readPassphrase('sync:webdav-merge', passphrase))
  })

  ipcMain.handle('sync:webdav-delete', (_event, name: unknown) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('同步快照名称无效。')
    return deleteWebDavSnapshot(name)
  })

  ipcMain.handle('sync:open-folder', async () => {
    const folder = getSyncStatus().folder
    if (!folder) throw new Error('还没有选择同步文件夹。')
    await shell.openPath(folder)
  })

  ipcMain.handle('sync:delete', (_event, name: unknown) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('同步快照名称无效。')
    deleteSyncSnapshot(name)
    return getSyncStatus()
  })

  ipcMain.handle('sync:choose-folder', async () => {
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '选择同步文件夹',
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return getSyncStatus()
    return chooseSyncFolder(result.filePaths[0]!)
  })

  ipcMain.handle('sync:push', (_event, passphrase?: unknown) =>
    pushSyncSnapshot(dataDir, readPassphrase('sync:push', passphrase)),
  )

  ipcMain.handle('sync:merge', (_event, name: unknown, passphrase?: unknown) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('同步快照名称无效。')
    return mergeSyncSnapshot(dataDir, name, readPassphrase('sync:merge', passphrase))
  })

  ipcMain.handle('sync:pull', async (_event, name: unknown, passphrase?: unknown) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('同步快照名称无效。')
    cancelAllAiJobs()
    pullSyncSnapshot(dataDir, name, readPassphrase('sync:pull', passphrase))
    const window = getWindow()
    reloadWindowSoon(window)
    return { ok: true }
  })

  ipcMain.handle('pdf:annotations-all', (_event, bookId: unknown) => {
    const [id] = parseIpc('pdf:annotations-all', bookIdArgs, [bookId])
    return listPdfAnnotationsForBook(id)
  })

  ipcMain.handle('pdf:annotations', (_event, bookId: unknown, page: unknown) => {
    const [id, pageNumber] = parseIpc('pdf:annotations', pdfAnnotationsArgs, [bookId, page])
    return listPdfAnnotations(id, pageNumber)
  })

  ipcMain.handle('pdf:annotation-save', (_event, input: unknown) => {
    const [payload] = parseIpc('pdf:annotation-save', pdfAnnotationSaveArgs, [input])
    return savePdfAnnotation(payload)
  })

  ipcMain.handle('pdf:annotation-update', (_event, id: unknown, patch: unknown) => {
    const [annotationId, payload] = parseIpc('pdf:annotation-update', pdfAnnotationUpdateArgs, [id, patch])
    return updatePdfAnnotation(annotationId, payload)
  })

  ipcMain.handle('pdf:annotation-delete', (_event, id: unknown) => {
    const [annotationId] = parseIpc('pdf:annotation-delete', idArgs, [id])
    deletePdfAnnotation(annotationId)
  })
}
