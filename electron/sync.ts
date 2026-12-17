import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { unzipSync } from 'fflate'

import type { SyncMergePolicy, SyncSnapshot, SyncStatus } from '../shared/types.js'
import { createBackup, exportSelfContainedBackup, importBackupArchive, restoreBackup } from './backup.js'
import { mergeSnapshotDatabase, type MergeSnapshotResult } from './db-merge.js'
import { getSettingsView, setSyncFolder, setSyncMeta } from './settings.js'
import { decryptSnapshot, encryptSnapshot, isEncryptedSnapshot } from './sync-crypto.js'

const PREFIX = 'thinread-sync-'
const MAX_SNAPSHOTS = 10

/**
 * 同步文件夹是一份「手动快照」而不是实时同步：
 * 每次推送把整库打包成 zip，拉取时先做安全备份再恢复。
 * 填了口令就用 AES-256-GCM 加密成 .thinsync，放进 iCloud Drive / Dropbox / NAS 也不会明文落盘。
 */
export function listSyncSnapshots(folder: string): SyncSnapshot[] {
  if (!folder) return []
  let names: string[] = []
  try {
    names = fs
      .readdirSync(folder)
      .filter((name) => name.startsWith(PREFIX) && (name.endsWith('.zip') || name.endsWith('.thinsync')))
  } catch {
    return []
  }
  return names
    .map((name) => {
      const full = path.join(folder, name)
      try {
        const stat = fs.statSync(full)
        return {
          name,
          path: full,
          createdAt: stat.mtime.toISOString(),
          size: stat.size,
          encrypted: name.endsWith('.thinsync') && isEncryptedSnapshot(full),
        }
      } catch {
        return null
      }
    })
    .filter((item): item is SyncSnapshot => item !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** 获取同步状态。 */
export function getSyncStatus(): SyncStatus {
  const view = getSettingsView()
  return {
    folder: view.syncFolder,
    lastPushAt: view.syncLastPushAt,
    lastPullAt: view.syncLastPullAt,
    lastMergeAt: view.syncLastMergeAt,
    snapshots: listSyncSnapshots(view.syncFolder),
  }
}

/** 选择同步文件夹。 */
export function chooseSyncFolder(folder: string): SyncStatus {
  setSyncFolder(folder)
  return getSyncStatus()
}

/** 推送同步快照。 */
export function pushSyncSnapshot(dataDir: string, passphrase = ''): SyncSnapshot {
  const folder = getSettingsView().syncFolder
  if (!folder) throw new Error('还没有选择同步文件夹。')
  fs.mkdirSync(folder, { recursive: true })
  const info = createBackup(dataDir, 'manual', '同步快照')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const secret = passphrase.trim()
  const name = `${PREFIX}${stamp}${secret ? '.thinsync' : '.zip'}`
  const destination = path.join(folder, name)

  if (secret) {
    const temp = path.join(os.tmpdir(), `${PREFIX}${stamp}.zip`)
    try {
      exportSelfContainedBackup(dataDir, info.id, temp)
      encryptSnapshot(temp, destination, secret)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  } else {
    exportSelfContainedBackup(dataDir, info.id, destination)
  }

  const stat = fs.statSync(destination)
  for (const old of listSyncSnapshots(folder).slice(MAX_SNAPSHOTS)) {
    try {
      fs.unlinkSync(old.path)
    } catch {
      // 旧快照清理失败不影响本次推送。
    }
  }
  setSyncMeta({ lastPushAt: new Date().toISOString() })
  return {
    name,
    path: destination,
    createdAt: stat.mtime.toISOString(),
    size: stat.size,
    encrypted: Boolean(secret),
  }
}

/** 拉取并恢复指定名称的同步快照。 */
export function pullSyncSnapshot(dataDir: string, name: string, passphrase = ''): void {
  const folder = getSettingsView().syncFolder
  if (!folder) throw new Error('还没有选择同步文件夹。')
  const safeName = path.basename(name)
  if (!safeName.startsWith(PREFIX) || (!safeName.endsWith('.zip') && !safeName.endsWith('.thinsync'))) {
    throw new Error('同步快照名称无效。')
  }
  const source = path.join(folder, safeName)
  if (!fs.existsSync(source)) throw new Error('找不到这个同步快照。')

  const encrypted = safeName.endsWith('.thinsync')
  let archive = source
  let temp: string | null = null
  if (encrypted) {
    temp = path.join(os.tmpdir(), `${PREFIX}pull-${Date.now()}.zip`)
    decryptSnapshot(source, temp, passphrase)
    archive = temp
  }
  try {
    const info = importBackupArchive(dataDir, archive)
    restoreBackup(dataDir, info.id, { safetyBackup: true })
    setSyncMeta({ lastPullAt: new Date().toISOString() })
  } finally {
    if (temp) fs.rmSync(temp, { force: true })
  }
}


/**
 * 合并快照里的笔记、PDF 标注和书签，而不是整库替换。
 * 适合两台设备各自记了笔记、想保留双方新增内容的场景；删除不会同步。
 */
export function mergeSyncSnapshot(
  dataDir: string,
  name: string,
  passphrase = '',
  policy: SyncMergePolicy = 'newest',
): MergeSnapshotResult {
  const folder = getSettingsView().syncFolder
  if (!folder) throw new Error('还没有选择同步文件夹。')
  const safeName = path.basename(name)
  if (!safeName.startsWith(PREFIX) || (!safeName.endsWith('.zip') && !safeName.endsWith('.thinsync'))) {
    throw new Error('同步快照名称无效。')
  }
  const source = path.join(folder, safeName)
  if (!fs.existsSync(source)) throw new Error('找不到这个同步快照。')

  let archive = source
  let tempArchive: string | null = null
  try {
    if (safeName.endsWith('.thinsync')) {
      tempArchive = path.join(os.tmpdir(), `${PREFIX}merge-${Date.now()}.zip`)
      decryptSnapshot(source, tempArchive, passphrase)
      archive = tempArchive
    }
    const result = mergeSnapshotArchive(dataDir, archive, policy)
    setSyncMeta({ lastMergeAt: new Date().toISOString() })
    return result
  } finally {
    if (tempArchive) fs.rmSync(tempArchive, { force: true })
  }
}

/** 合并一个已经解密/解压好的快照归档；本地文件夹和 WebDAV 共用。 */
export function mergeSnapshotArchive(
  dataDir: string,
  archive: string,
  policy: SyncMergePolicy = 'newest',
): MergeSnapshotResult {
  let tempDb: string | null = null
  try {
    const files = unzipSync(new Uint8Array(fs.readFileSync(archive)))
    const db = files['db/reading-notes.db']
    if (!db) throw new Error('这个快照里没有数据库。')
    tempDb = path.join(os.tmpdir(), `${PREFIX}merge-${Date.now()}.db`)
    fs.writeFileSync(tempDb, db)
    const booksRoot = path.join(dataDir, 'books')
    const result = mergeSnapshotDatabase(tempDb, { booksRoot, conflictPolicy: policy })
    if (result.newBooks.length > 0) {
      copySnapshotBookFiles(files, result.newBooks, booksRoot)
    }
    return result
  } finally {
    if (tempDb) fs.rmSync(tempDb, { force: true })
  }
}


/** 删除同步快照。 */
export function deleteSyncSnapshot(name: string): void {
  const folder = getSettingsView().syncFolder
  if (!folder) throw new Error('还没有选择同步文件夹。')
  const safeName = path.basename(name)
  if (!safeName.startsWith(PREFIX) || (!safeName.endsWith('.zip') && !safeName.endsWith('.thinsync'))) {
    throw new Error('同步快照名称无效。')
  }
  const target = path.join(folder, safeName)
  if (!fs.existsSync(target)) throw new Error('找不到这个同步快照。')
  fs.unlinkSync(target)
}


/** 把快照里新增书籍的文件写到本地 books/ 目录。 */
function copySnapshotBookFiles(
  files: Record<string, Uint8Array>,
  newBooks: string[],
  booksRoot: string,
): number {
  const manifestRaw = files['books-manifest.json']
  if (!manifestRaw) return 0
  let manifest: Record<string, { hash?: unknown; size?: unknown }>
  try {
    manifest = JSON.parse(new TextDecoder().decode(manifestRaw)) as Record<string, { hash?: unknown; size?: unknown }>
  } catch {
    return 0
  }
  const wanted = new Set(newBooks)
  let copied = 0
  for (const [archivePath, ref] of Object.entries(manifest)) {
    const match = /^books\/([^/]+)\/(.+)$/.exec(archivePath)
    if (!match || !wanted.has(match[1]!)) continue
    const hash = typeof ref.hash === 'string' ? ref.hash : ''
    const data = hash ? files[`blobs/${hash}`] : undefined
    if (!data) continue
    const size = Number(ref.size)
    if (Number.isFinite(size) && data.byteLength !== size) continue
    const target = path.join(booksRoot, match[1]!, match[2]!)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, data)
    copied += 1
  }
  return copied
}
