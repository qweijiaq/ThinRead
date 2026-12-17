import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { app } from 'electron'
import { zipSync } from 'fflate'

import { getDataHealth, getSchemaVersion, listBooks } from './db.js'
import { listBooksMissingOriginalFile } from './import.js'
import { readTailBytes } from './fs-tail.js'
import { logDir, logInfo, readRecentLogs } from './logger.js'
import { getSettingsView } from './settings.js'

/**
 * 诊断包：系统与版本信息、脱敏后的模型设置、数据规模、最近日志和 AI trace 元数据。
 * 不包含书籍正文、笔记内容、API Key 或提示词。
 */

const MAX_ARCHIVE_BYTES = 12 * 1024 * 1024
const TRACE_RETENTION_DAYS = 7
const MAX_TRACE_BYTES = 2 * 1024 * 1024

/**
 * 只保留协议、主机和路径，去掉可能带 token 的 query 与用户名密码。
 *
 * `new URL()` 解析失败时（端口非法、缺 scheme 等）不能直接把原串写进诊断包——
 * 诊断包是给用户对外分享的，原串里的 `user:token@` 凭据会一起泄露，所以兜底也做同样的清洗。
 */
export function redactUrl(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  try {
    const url = new URL(value)
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/$/, '')}`
  } catch {
    const withoutFragment = value.split('#')[0] ?? value
    const withoutQuery = withoutFragment.split('?')[0] ?? withoutFragment
    // 去掉 `//` 与最后一个 `@` 之间的 userinfo（密码里可能带 `/`，所以取最后一个 @）。
    const schemeEnd = withoutQuery.indexOf('//')
    const authorityStart = schemeEnd === -1 ? 0 : schemeEnd + 2
    const at = withoutQuery.lastIndexOf('@')
    if (at < authorityStart) return withoutQuery
    return `${withoutQuery.slice(0, authorityStart)}${withoutQuery.slice(at + 1)}`
  }
}

/**
 * 诊断包是要发给别人看的：绝对路径里的家目录名就是真实姓名（macOS 上 `/Users/<姓名>`），
 * 虽然不是 API Key，也属于个人标识。折叠成 `~` 开头即可保留排障信息。
 */
function redactPath(value: string | null): string | null {
  if (!value) return value
  const home = os.homedir()
  if (!home || !value.startsWith(home)) return value
  return `~${value.slice(home.length)}`
}

/** 安全读取文件大小。 */
function fileSize(file: string): number | null {
  try {
    return fs.statSync(file).size
  } catch {
    return null
  }
}

/** 收集追踪记录。 */
function collectTraces(dataDir: string): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {}
  const dir = path.join(dataDir, 'ai-traces')
  let names: string[] = []
  try {
    names = fs.readdirSync(dir).filter((name) => /^\d{8}\.jsonl$/.test(name)).sort()
  } catch {
    return files
  }
  const cutoff = Date.now() - TRACE_RETENTION_DAYS * 24 * 60 * 60 * 1000
  let used = 0
  for (let index = names.length - 1; index >= 0 && used < MAX_TRACE_BYTES; index--) {
    const name = names[index]!
    // 保留期按**文件名里的日期**判定，与 `ai/trace.ts:pruneOldTraces` 同一口径。
    // 原来用 mtime + break：从备份/同步恢复、复制 ai-traces 目录、系统时钟回拨、跨时区写入
    // 都会让 mtime 与文件名不一致，最新文件 mtime 早于 cutoff 就直接中断整个循环，
    // 诊断包在最需要 trace 的时候完全没有 trace。文件名按日期升序排过，越早越靠前，
    // 所以基于文件名的判定仍可用 break。
    const match = /^(\d{4})(\d{2})(\d{2})\.jsonl$/.exec(name)
    const fileDay = match ? new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00`).getTime() : NaN
    if (Number.isFinite(fileDay) && fileDay < cutoff) break
    const file = path.join(dir, name)
    // 预算已用尽：再读也只会得到 0 字节条目。
    const want = Math.min(fileSize(file) ?? 0, MAX_TRACE_BYTES - used)
    if (want <= 0) break
    try {
      // 只读尾部 want 字节，而不是 readFileSync 整个文件再切片：重度使用日的 jsonl
      // 能到几十 MB，整读会让主进程瞬时分配同等量级的 Buffer（切片还会再复制一份）。
      // 首行可能是残缺 JSON——诊断包里已经有用这种半行的先例，这里与原来切片的行为一致。
      files[`ai-traces/${name}`] = new Uint8Array(readTailBytes(file, want))
      used += want
    } catch {
      // 跳过坏文件。
    }
  }
  return files
}

/** 诊断包在数据出问题时才被用到，任何一段读取失败都不能让整份报告产不出来。 */
function attempt<T>(label: string, fn: () => T): { ok: true; value: T } | { ok: false; error: string } {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, error: `${label}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/** 构建诊断信息压缩包。 */
export function buildDiagnosticsArchive(dataDir: string): Uint8Array {
  const booksResult = attempt('书架读取失败', () => listBooks())
  // 诊断包是同步 API，而这里要读磁盘判断原始文件：用 sync 版本避免把整个签名改成 async。
  const missingOriginals = attempt('原始文件检查失败', () =>
    listBooksMissingOriginalFile(dataDir).map((book) => book.title),
  )
  const settingsResult = attempt('设置读取失败', () => getSettingsView())
  const healthResult = attempt('数据健康检查失败', () => getDataHealth())
  const schemaResult = attempt('schema 版本读取失败', () => getSchemaVersion())
  const dbFile = path.join(dataDir, 'reading-notes.db')
  const info = {
    generatedAt: new Date().toISOString(),
    app: {
      name: app.getName(),
      version: app.getVersion(),
      packaged: app.isPackaged,
    },
    runtime: {
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
    },
    data: {
      dir: redactPath(dataDir),
      dbBytes: fileSize(dbFile),
      schemaVersion: schemaResult.ok ? schemaResult.value : null,
      ...(schemaResult.ok ? {} : { schemaError: schemaResult.error }),
      logDir: redactPath(logDir()),
      ...(healthResult.ok ? healthResult.value : { healthError: healthResult.error }),
    },
    library: booksResult.ok
      ? {
          books: booksResult.value.length,
          chapters: booksResult.value.reduce((sum, book) => sum + book.chapterCount + book.hiddenChapterCount, 0),
          notes: booksResult.value.reduce((sum, book) => sum + book.noteCount, 0),
          // 旧版本导入、没有保留原始文件的文本类书籍：重新解析只能跑纯文本分支。
          booksMissingOriginalFile: missingOriginals.ok ? missingOriginals.value.length : null,
          ...(missingOriginals.ok && missingOriginals.value.length > 0
            ? { booksMissingOriginalFileTitles: missingOriginals.value.slice(0, 20) }
            : {}),
          ...(missingOriginals.ok ? {} : { missingOriginalFileError: missingOriginals.error }),
        }
      : { error: booksResult.error },
    settings: settingsResult.ok
      ? {
          provider: settingsResult.value.provider,
          baseUrl: redactUrl(settingsResult.value.baseUrl),
          model: settingsResult.value.model,
          demo: settingsResult.value.demo,
          apiKeyConfigured: settingsResult.value.apiKeyConfigured,
          generationMode: settingsResult.value.generationMode,
          notesModel: settingsResult.value.notesModel,
          composeModel: settingsResult.value.composeModel,
          labModel: settingsResult.value.labModel,
          readwiseConfigured: settingsResult.value.readwiseConfigured,
          qwenTtsConfigured: settingsResult.value.qwenTtsConfigured,
        }
      : { error: settingsResult.error },
  }

  const files: Record<string, Uint8Array> = {
    'system.json': new TextEncoder().encode(`${JSON.stringify(info, null, 2)}\n`),
    'README.txt': new TextEncoder().encode(
      [
        '页边 ThinRead 诊断包',
        '',
        '包含：系统与版本信息（system.json）、脱敏后的模型设置、数据规模、最近日志和 AI trace 元数据。',
        '不包含：书籍正文、笔记内容、提示词、API Key。',
        '数据目录/日志目录的路径已折叠为 `~` 开头，不含你的用户名。',
        '日志里可能包含书名和章节标题（用于定位问题），如果介意请自行检查后再分享。',
        'system.json 的 library.booksMissingOriginalFile 是旧版本导入、没有保留原始文件的书；',
        '这些书「重新解析」只能跑纯文本，重新导入原文件即可恢复表格与图片。',
        '',
      ].join('\n'),
    ),
  }

  const logs = readRecentLogs()
  if (logs) files['logs/app.log'] = new TextEncoder().encode(logs)
  Object.assign(files, collectTraces(dataDir))

  const archive = zipSync(files, { level: 6 })
  logInfo('diagnostics', '诊断包已生成', { bytes: archive.byteLength, files: Object.keys(files).length })
  if (archive.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error('诊断包超过 12MB，请先清理日志或 AI trace 后重试。')
  }
  return archive
}
