import fs from 'node:fs'
import path from 'node:path'

/**
 * 本地滚动日志：只记应用事件、错误栈和元数据，不记书籍正文、笔记内容或 API Key。
 * 用户报障时可以用「设置 → 导出诊断包」把这些日志一起打包。
 */

const MAX_FILE_BYTES = 4 * 1024 * 1024
/**
 * 滚动保留几代历史。单日超过 8MB 时，只留一份 `.1` 的旧行为等于「滚一次就覆盖」：
 * 上一次滚动出来的 4MB（往往正好是出问题那段时间的日志）被静默丢掉。
 */
const MAX_LOG_GENERATIONS = 3
const RETENTION_DAYS = 14
const MAX_MESSAGE_CHARS = 2000
const MAX_STACK_CHARS = 6000

let dir: string | null = null

type Level = 'info' | 'warn' | 'error'

/** 生成日志文件名使用的日期戳。 */
function dateStamp(date: Date): string {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`
}

/** 返回当前日志文件路径。 */
function currentFile(): string | null {
  if (!dir) return null
  return path.join(dir, `app-${dateStamp(new Date())}.log`)
}

/**
 * 按码点截断：`slice` 以 UTF-16 码元计数，切在代理对中间会留下孤立代理项，写进 JSON
 * 后变成 `\udXXX` 乱码（导入的书籍标题里 emoji/生僻字很常见）。标记长度计入预算，
 * 返回值不再超过 `limit`。
 */
function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  const chars = Array.from(value)
  if (chars.length <= limit) return value
  const marker = '…（已截断）'
  return `${chars.slice(0, Math.max(0, limit - marker.length)).join('')}${marker}`
}

/** 这些键一旦被写进日志就等于泄露凭证：诊断包会被用户分享出去。 */
const SENSITIVE_KEY = /(api[-_]?key|access[-_]?key|token|secret|password|passphrase|authorization|cookie|credential)/i
const MAX_EXTRA_CHARS = MAX_STACK_CHARS
const MAX_EXTRA_DEPTH = 3

/** 递归脱敏敏感字段数据。 */
function redactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return clip(value, MAX_EXTRA_CHARS)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (depth >= MAX_EXTRA_DEPTH) return '[too-deep]'
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactValue(item, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redactValue(inner, depth + 1)
    }
    return out
  }
  return clip(String(value), MAX_EXTRA_CHARS)
}

/** extra 里的敏感键脱敏、值截断，并且不允许覆盖日志的核心字段。 */
function sanitizeExtra(extra?: Record<string, unknown>): Record<string, unknown> {
  if (!extra) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(extra)) {
    if (key === 'at' || key === 'level' || key === 'scope' || key === 'message') continue
    out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redactValue(value)
  }
  return out
}

const PRUNE_INTERVAL_MS = 60 * 60 * 1000
let lastPruneAt = 0

/**
 * 保留期清理原来只在 initLogger 里跑一次：桌面应用常开数周不重启，14 天的保留期实际失效。
 * 写入路径上按小时补跑一次（目录就那些文件，readdir 成本可忽略），失败只警告不中断写入。
 */
function maybePrune(): void {
  if (!dir) return
  const now = Date.now()
  if (now - lastPruneAt < PRUNE_INTERVAL_MS) return
  lastPruneAt = now
  try {
    pruneOldLogs()
  } catch (error) {
    console.warn('[logger] 旧日志清理失败，本次跳过：', error instanceof Error ? error.message : String(error))
  }
}

let reportedWriteFailure = false

/** 日志写不进去不能影响主流程，但也不能彻底静默：首次失败提示一次，之后不再刷屏。 */
function reportWriteFailure(error: unknown): void {
  if (reportedWriteFailure) return
  reportedWriteFailure = true
  const reason = error instanceof Error ? error.message : String(error)
  console.error('[logger] 日志写入失败，后续记录可能丢失：', reason)
}

/** 核心字段单独构造：`String(message)` 本身也可能抛（懒求值属性、抛错的 toString）。 */
function coreEntry(level: Level, scope: string, message: unknown): Record<string, unknown> {
  let text: string
  try {
    text = clip(String(message), MAX_MESSAGE_CHARS)
  } catch {
    text = '[无法序列化的消息]'
  }
  let scopeText: string
  try {
    scopeText = String(scope)
  } catch {
    scopeText = 'unknown'
  }
  return { at: new Date().toISOString(), level, scope: scopeText, message: text }
}

/**
 * 序列化失败时降级为只写核心字段：`extra` 里可能有循环引用、BigInt、抛错的 toJSON，
 * 原实现把它们和整条日志一起丢进空 catch，连「出过错」这个事实都不会留下。
 */
function serializeEntry(level: Level, scope: string, message: unknown, extra?: Record<string, unknown>): string {
  try {
    return JSON.stringify({ ...sanitizeExtra(extra), ...coreEntry(level, scope, message) })
  } catch {
    return JSON.stringify({ ...coreEntry(level, scope, message), extra: '[无法序列化的附加字段]' })
  }
}

/** 主日志与滚动出来的历史文件（`app-YYYYMMDD.log`、`.1` … `.MAX_LOG_GENERATIONS`）。 */
const LOG_FILE_PATTERN = /^app-\d{8}\.log(\.\d+)?$/

/**
 * 当前日志文件的字节数缓存。
 * 原来每写一行都要 `mkdirSync` + `statSync` + `appendFileSync` 三次同步系统调用，
 * 而导入/AI 生成期间日志是高频触发的，这些调用全部落在主进程事件循环上。
 * 目录由 `initLogger` 建好（被外部删掉时会补建一次），大小按写入字节累加。
 */
let sizeCache: { file: string; bytes: number } | null = null

/** 确保大小。 */
function ensureSize(file: string): number {
  if (sizeCache && sizeCache.file === file) return sizeCache.bytes
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  sizeCache = { file, bytes: stat?.size ?? 0 }
  return sizeCache.bytes
}

/**
 * 多代滚动：`app-YYYYMMDD.log` → `.1`，原 `.1` → `.2`……最老的 `.MAX_LOG_GENERATIONS`
 * 被丢弃。这样单日写爆时保留的是最近几代而不是覆盖上一代。
 */
function roll(file: string): void {
  fs.rmSync(`${file}.${MAX_LOG_GENERATIONS}`, { force: true })
  for (let generation = MAX_LOG_GENERATIONS - 1; generation >= 1; generation--) {
    const from = `${file}.${generation}`
    if (!fs.existsSync(from)) continue
    fs.renameSync(from, `${file}.${generation + 1}`)
  }
  fs.renameSync(file, `${file}.1`)
  // rename 保留原 mtime，而 pruneOldLogs 按 mtime 判保留期：备份会比主日志更早被清理，
  // 跨保留期时恰好丢掉「刚滚出来的那段」。滚完把 mtime 对齐到当前。
  const now = new Date()
  fs.utimesSync(`${file}.1`, now, now)
}

/** 写入数据。 */
function write(level: Level, scope: string, message: string, extra?: Record<string, unknown>): void {
  const file = currentFile()
  if (!dir || !file) return
  try {
    const line = `${serializeEntry(level, scope, message, extra)}\n`
    const bytes = Buffer.byteLength(line)
    let current = ensureSize(file)
    if (current + bytes > MAX_FILE_BYTES) {
      // 滚动时机从「已经超过上限才滚」提前到「写完就会超过上限」，单个文件不再越过上限。
      roll(file)
      current = 0
    }
    try {
      fs.appendFileSync(file, line, 'utf8')
    } catch (error) {
      // 日志目录被清理工具/换数据目录删掉时补建一次再写；平时不再每条日志都 mkdir。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      fs.mkdirSync(dir, { recursive: true })
      fs.appendFileSync(file, line, 'utf8')
    }
    sizeCache = { file, bytes: current + bytes }
  } catch (error) {
    reportWriteFailure(error)
  }
  maybePrune()
}

/** 由主进程在确定数据目录后调用；未初始化时所有写入都是空操作。 */
export function initLogger(dataDir: string): void {
  const target = path.join(dataDir, 'logs')
  try {
    fs.mkdirSync(target, { recursive: true })
  } catch (error) {
    // 目录都建不出来，写日志只会每次抛错，只能关掉；但要让用户/开发者看到原因。
    dir = null
    console.error('[logger] 日志目录不可用，本次运行不写日志：', error instanceof Error ? error.message : String(error))
    return
  }
  dir = target
  sizeCache = null
  lastPruneAt = Date.now()
  try {
    pruneOldLogs()
  } catch (error) {
    // 清理失败只影响磁盘占用。原实现把它和 mkdir 放在同一个 catch 里，
    // 目录明明建好了，却因为清理出错让此后所有日志静默失效。
    console.warn('[logger] 旧日志清理失败，本次跳过：', error instanceof Error ? error.message : String(error))
  }
  logInfo('app', '日志已初始化', { dir })
}

/** 返回当前日志目录。 */
export function logDir(): string | null {
  return dir
}

/** 写入信息级别日志。 */
export function logInfo(scope: string, message: string, extra?: Record<string, unknown>): void {
  write('info', scope, message, extra)
}

/** 写入警告级别日志。 */
export function logWarn(scope: string, message: string, extra?: Record<string, unknown>): void {
  write('warn', scope, message, extra)
}

/** 不可打印的入参不让日志变空：先试 JSON，再试 String，最后给一条可读的占位。 */
function safeText(value: unknown): string {
  try {
    if (value && typeof value === 'object') {
      const json = JSON.stringify(value)
      if (json) return clip(json, MAX_MESSAGE_CHARS)
    }
  } catch {
    // 落到 String()
  }
  try {
    return clip(String(value), MAX_MESSAGE_CHARS)
  } catch {
    return '[无法序列化的错误]'
  }
}

interface ErrorShape {
  message: string
  stack?: string
  name?: string
}

/**
 * 跨 `ipcMain`/`utilityProcess`/`vm` 传进来的错误、DOMException、第三方库的「伪 Error」都不是
 * 本 realm 的 Error 实例，但结构上有 message/stack。按 `instanceof` 判定会把它们降级成
 * `[object Object]`，正好丢掉唯一有价值的报错信息。
 */
function describeError(error: unknown): ErrorShape {
  if (error instanceof Error) {
    const shape: ErrorShape = { message: safeText(error.message) }
    if (typeof error.stack === 'string' && error.stack) shape.stack = error.stack
    if (typeof error.name === 'string' && error.name) shape.name = error.name
    return shape
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    if (typeof record.message === 'string' && record.message) {
      const shape: ErrorShape = { message: record.message }
      if (typeof record.stack === 'string' && record.stack) shape.stack = record.stack
      if (typeof record.name === 'string' && record.name) shape.name = record.name
      return shape
    }
  }
  return { message: safeText(error) }
}

/** 记录错误日志并附带上下文。 */
export function logError(scope: string, error: unknown, extra?: Record<string, unknown>): void {
  const info = describeError(error)
  write('error', scope, info.message, {
    ...(extra ?? {}),
    ...(info.stack ? { stack: clip(info.stack, MAX_STACK_CHARS) } : {}),
    ...(info.name ? { name: info.name } : {}),
  })
}

/** 记录一条已经格式化的错误（渲染层上报用，不伪造主进程调用栈）。 */
export function logErrorEvent(scope: string, message: string, extra?: Record<string, unknown>): void {
  write('error', scope, message, {
    ...(extra ?? {}),
    ...(extra?.stack ? { stack: clip(String(extra.stack), MAX_STACK_CHARS) } : {}),
  })
}

/** 清理旧日志。 */
function pruneOldLogs(): void {
  if (!dir) return
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000
  for (const name of fs.readdirSync(dir)) {
    if (!LOG_FILE_PATTERN.test(name)) continue
    const file = path.join(dir, name)
    try {
      if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true })
    } catch {
      // 单个文件清理失败不影响启动。
    }
  }
}

/**
 * 只读文件尾部 maxBytes 字节（不把 4MB 文件整个读进内存），并对齐到行首：
 * 从中间切出来的第一段必然是残缺 JSON，诊断包里看到的就是半截记录。
 * 单行本身超过预算时返回空串——message(2KB) + stack(6KB) 都有上限，正常不会发生。
 */
function readTail(file: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    if (size <= 0) return ''
    const start = Math.max(0, size - maxBytes)
    const length = size - start
    const buffer = Buffer.allocUnsafe(length)
    let read = 0
    while (read < length) {
      const bytes = fs.readSync(fd, buffer, read, length - read, start + read)
      if (bytes <= 0) break
      read += bytes
    }
    let text = buffer.subarray(0, read).toString('utf8')
    if (start > 0) {
      // 起点可能落在某行中间（甚至多字节字符中间），丢掉这第一段残缺内容。
      const newline = text.indexOf('\n')
      text = newline >= 0 ? text.slice(newline + 1) : ''
    }
    return text
  } finally {
    fs.closeSync(fd)
  }
}

/** 诊断包用：按修改时间正序返回最近的日志文本，最多 maxBytes（按 UTF-8 字节计费）。 */
export function readRecentLogs(maxBytes = 512 * 1024): string {
  if (!dir) return ''
  let names: Array<{ name: string; mtime: number }> = []
  try {
    names = fs
      .readdirSync(dir)
      .filter((name) => LOG_FILE_PATTERN.test(name))
      .map((name) => {
        try {
          return { name, mtime: fs.statSync(path.join(dir!, name)).mtimeMs }
        } catch {
          return { name, mtime: 0 }
        }
      })
      .sort((a, b) => a.mtime - b.mtime)
  } catch {
    return ''
  }
  const chunks: string[] = []
  let remaining = maxBytes
  for (let index = names.length - 1; index >= 0 && remaining > 0; index--) {
    try {
      const text = readTail(path.join(dir, names[index]!.name), remaining)
      if (!text) continue
      chunks.unshift(text)
      // 预算必须按 UTF-8 字节算：日志正文大量中文，按 JS 字符数计费会超发 3 倍，
      // 挤占 diagnostics.ts 里 12MB 诊断包配额。
      remaining -= Buffer.byteLength(text, 'utf8')
    } catch {
      // 跳过读不出来的文件。
    }
  }
  return chunks.join('')
}
