import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { DoclingStatus } from '../../shared/types.js'
import type { NewChapter } from '../db.js'
import { htmlToText } from '../html.js'

export interface DoclingChapterStart {
  page: number
  title: string
}

export interface DoclingProgress {
  phase: 'initialize' | 'build' | 'assemble' | 'enrich' | 'pages' | 'done'
  done?: number
  total?: number
}

/** 进度阶段的白名单：`DoclingProgress['phase']` 的唯一来源。 */
const DOCLING_PHASES: ReadonlySet<string> = new Set<DoclingProgress['phase']>([
  'initialize',
  'build',
  'assemble',
  'enrich',
  'pages',
  'done',
])

export interface DoclingParseResult {
  title: string
  author: string
  chapters: NewChapter[]
  pageCount: number
}

const statusCache = new Map<string, { promise: Promise<DoclingStatus>; expiresAt: number }>()
const STATUS_TIMEOUT_MS = 20_000
const PARSE_TIMEOUT_MS = 30 * 60 * 1000
/**
 * 检测失败（没装好、Python 探测超时、机器休眠中途失败）不能永久缓存：
 * 用户装好 docling 之后不该被迫重启应用。失败结果只缓存一分钟，成功结果缓存到进程结束。
 */
const STATUS_FAILURE_TTL_MS = 60_000

/**
 * 模型下载源。官方源在国内经常拉不动，所以没指定时用社区镜像 hf-mirror.com；
 * 这是一个可覆盖的业务配置，不要让它散落在函数体里：
 * `THINREAD_HF_ENDPOINT`（本应用专用）> `HF_ENDPOINT`（HuggingFace 官方变量）> 上面的兜底。
 */
const DEFAULT_HF_ENDPOINT = 'https://hf-mirror.com'

/** 列出可用的 Docling Python 解释器候选路径。 */
function candidatePythons(dataDir: string): string[] {
  return [
    process.env.THINREAD_DOCLING_PYTHON ?? '',
    path.join(dataDir, 'docling-venv', 'bin', 'python'),
    path.join(os.homedir(), 'Library', 'Application Support', 'reading-notes', 'docling-venv', 'bin', 'python'),
    '/opt/homebrew/bin/python3.12',
    '/usr/local/bin/python3.12',
    'python3.12',
    'python3',
  ].filter(Boolean)
}

/** 查找 Docling 解析脚本路径。 */
function findDoclingScript(): string | null {
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(resources ? [path.join(resources, 'scripts', 'docling-parse.py')] : []),
    path.join(process.cwd(), 'scripts', 'docling-parse.py'),
    path.join(__dirname, '..', 'scripts', 'docling-parse.py'),
    path.join(__dirname, '..', '..', 'scripts', 'docling-parse.py'),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}

/**
 * 子进程输出上限。进度事件走 `onLine`，失败摘要取的是尾部 1200 字，
 * 前面的日志没有保留价值——而一次深度解析最长 30 分钟，不设限就是几百 MB 的主进程内存。
 */
const MAX_PROCESS_OUTPUT_CHARS = 64 * 1024
/** 单行上限：tqdm 之类的进度条可能长时间不输出换行。 */
const MAX_LINE_CHARS = 8 * 1024

/** 追加尾部。 */
function appendTail(current: string, chunk: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  const next = current + chunk
  return next.length > maxChars ? next.slice(-maxChars) : next
}

/** 运行子进程。 */
async function runProcess(
  command: string,
  args: string[],
  timeoutMs: number,
  onLine?: (line: string) => void,
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return await new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env })
    let settled = false
    let stdout = ''
    let stderr = ''
    let lineBuffer = ''
    let timer: NodeJS.Timeout | null = null
    let forceKillTimer: NodeJS.Timeout | null = null
    /**
     * 取消与超时共用同一条终止路径：SIGTERM 之后 1.5s 升级到 SIGKILL。
     * Docling 走到超时，往往正是主进程卡死/忽略 SIGTERM 的场景；只发 SIGTERM 会让
     * 子进程(以及它 fork 的 worker）继续烧 CPU/显存、继续往即将被删除的 tempDir 里写文件。
     * 升级定时器 `unref()`，既不拖住事件循环，也不会因为提前 finish 而漏掉 SIGKILL。
     */
    const terminate = (reason: string): void => {
      stderr += reason
      if (forceKillTimer) return
      child.kill('SIGTERM')
      forceKillTimer = setTimeout(() => child.kill('SIGKILL'), 1_500)
      forceKillTimer.unref()
    }
    /** 处理中断事件。 */
    const onAbort = (): void => {
      terminate('\n已取消深度解析')
      finish(-1)
    }
    /** 子进程退出时刷新剩余输出并结束等待。 */
    const finish = (code: number): void => {
      if (settled) return
      settled = true
      // 输出缺少结尾换行时，最后一行原来会永远留在缓冲区里（进度/错误信息直接丢掉）。
      if (onLine && lineBuffer.trim()) {
        const lastLine = lineBuffer.trim()
        lineBuffer = ''
        try {
          onLine(lastLine)
        } catch {
          // 进度回调抛错不能影响进程收尾。
        }
      }
      signal?.removeEventListener('abort', onAbort)
      if (timer) clearTimeout(timer)
      resolve({ code, stdout, stderr })
    }
    if (signal?.aborted) {
      onAbort()
    } else {
      signal?.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      stdout = appendTail(stdout, text, MAX_PROCESS_OUTPUT_CHARS)
      if (!onLine) return
      lineBuffer += text
      let index = lineBuffer.indexOf('\n')
      while (index >= 0) {
        const line = lineBuffer.slice(0, index).trim()
        lineBuffer = lineBuffer.slice(index + 1)
        if (line) onLine(line)
        index = lineBuffer.indexOf('\n')
      }
      // 一直没有换行的超长行只保留尾部，否则 lineBuffer 会跟着进度条一起长。
      if (lineBuffer.length > MAX_LINE_CHARS) lineBuffer = lineBuffer.slice(-MAX_LINE_CHARS)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendTail(stderr, chunk.toString(), MAX_PROCESS_OUTPUT_CHARS)
    })
    timer = setTimeout(() => {
      terminate('\n解析超时')
      finish(-1)
    }, timeoutMs)
    child.on('error', (error) => {
      stderr += `\n${error.message}`
      finish(-1)
    })
    // Docling 可能留下持有 stdout 管道的子进程；exit 比 close 更适合判断主进程结束。
    child.on('exit', (code) => {
      // 主进程已经退出：SIGKILL 升级定时器没有意义了，清掉避免句柄泄漏。
      if (forceKillTimer) {
        clearTimeout(forceKillTimer)
        forceKillTimer = null
      }
      setTimeout(() => finish(code ?? -1), 300)
    })
    child.on('close', (code) => {
      finish(code ?? -1)
    })
  })
}

/** 检测Docling。 */
async function detectDocling(dataDir: string): Promise<DoclingStatus> {
  const script = findDoclingScript()
  if (!script) return { available: false, error: '找不到 Docling 解析脚本。' }
  for (const python of candidatePythons(dataDir)) {
    const exists = python.includes(path.sep) ? fs.existsSync(python) : true
    if (!exists) continue
    const result = await runProcess(
      python,
      ['-c', 'import docling; print(getattr(docling, "__version__", ""))'],
      STATUS_TIMEOUT_MS,
    )
    if (result.code === 0) {
      return { available: true, version: result.stdout.trim() || undefined, python }
    }
  }
  return {
    available: false,
    error: '没有找到可用的 Docling。需要 Python 3.10+ 和 `pip install docling`。',
  }
}

/** 检测 Docling 是否可用；可用结果按数据目录缓存，避免每次打开导入框都启动 Python。 */
export function getDoclingStatus(dataDir: string): Promise<DoclingStatus> {
  const key = path.resolve(dataDir)
  const cached = statusCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.promise
  // 检测期间用 Infinity 占位：并发调用共用同一次探测，不会同时启动多个 Python。
  const entry: { promise: Promise<DoclingStatus>; expiresAt: number } = {
    promise: detectDocling(dataDir).catch((error: unknown) => ({
      available: false,
      error: error instanceof Error ? error.message : String(error),
    })),
    expiresAt: Number.POSITIVE_INFINITY,
  }
  statusCache.set(key, entry)
  void entry.promise
    .then((status) => {
      // Promise 已被替换（clearDoclingStatusCache 或过期重探）时不要把结果写回旧条目。
      if (statusCache.get(key) !== entry) return
      entry.expiresAt = status.available ? Number.POSITIVE_INFINITY : Date.now() + STATUS_FAILURE_TTL_MS
    })
    .catch(() => undefined)
  return entry.promise
}

/** 清空Docling状态缓存。 */
export function clearDoclingStatusCache(): void {
  statusCache.clear()
}

/** 构造 Docling 子进程所需环境变量。 */
function doclingEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const cache = process.env.HF_HOME
    ? path.join(process.env.HF_HOME, 'hub')
    : path.join(os.homedir(), '.cache', 'huggingface', 'hub')
  const cached =
    fs.existsSync(path.join(cache, 'models--docling-project--docling-models')) &&
    fs.existsSync(path.join(cache, 'models--docling-project--docling-layout-heron'))
  if (cached) {
    // 模型已经缓存后不要再联网检查，否则 HuggingFace 超时会把解析卡住几分钟。
    env.HF_HUB_OFFLINE = '1'
  } else if (!env.HF_ENDPOINT) {
    env.HF_ENDPOINT = process.env.THINREAD_HF_ENDPOINT || DEFAULT_HF_ENDPOINT
  }
  return env
}

/** 解析PDF带Docling。 */
export async function parsePdfWithDocling(args: {
  sourcePath: string
  dataDir: string
  outline?: DoclingChapterStart[]
  title?: string
  author?: string
  onProgress?: (progress: DoclingProgress) => void
  signal?: AbortSignal
}): Promise<DoclingParseResult> {
  const status = await getDoclingStatus(args.dataDir)
  if (!status.available || !status.python) {
    throw new Error(
      status.error ??
        'Docling 深度解析还没有安装。需要 Python 3.10+，然后在终端运行 `pip install docling`。',
    )
  }
  const script = findDoclingScript()
  if (!script) throw new Error('找不到 Docling 解析脚本。')

  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'thinread-docling-'))
  const outputPath = path.join(tempDir, 'result.json')
  const outlinePath = path.join(tempDir, 'outline.json')
  try {
    if (args.outline && args.outline.length > 0) {
      await fsp.writeFile(outlinePath, JSON.stringify(args.outline), 'utf8')
    }
    const commandArgs = [script, args.sourcePath, outputPath]
    // 只在有值时才传：脚本自身的 default 是空串，无条件传 `--title ''` 会盖掉它从 PDF 元数据
    // 提取标题的能力；用 `--title=<值>` 形式，值以 `-` 开头时也不会被 argparse 当成新的选项。
    const title = (args.title ?? '').trim()
    if (title) commandArgs.push(`--title=${title}`)
    const author = (args.author ?? '').trim()
    if (author) commandArgs.push(`--author=${author}`)
    if (args.outline && args.outline.length > 0) {
      commandArgs.push('--outline', outlinePath)
    }
    const result = await runProcess(status.python, commandArgs, PARSE_TIMEOUT_MS, (line) => {
      try {
        const event = JSON.parse(line) as { type?: unknown; phase?: unknown; done?: unknown; total?: unknown }
        // 子进程输出是不可信输入：白名单外的 phase 会被渲染层当成合法阶段静默失效。
        if (event.type === 'phase' && typeof event.phase === 'string' && DOCLING_PHASES.has(event.phase)) {
          args.onProgress?.({ phase: event.phase as DoclingProgress['phase'] })
        } else if (event.type === 'pages') {
          args.onProgress?.({
            phase: 'pages',
            done: Number(event.done) || 0,
            total: Number(event.total) || 0,
          })
        }
      } catch {
        // Ignore non-progress stdout lines.
      }
    }, doclingEnvironment(), args.signal)
    if (args.signal?.aborted) throw new Error('已取消深度解析。')
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(-1200)
      throw new Error(`Docling 深度解析失败${detail ? `：${detail}` : '。'}`)
    }
    // 退出码 0 但 result.json 缺失/被截断/不是 JSON（磁盘满、脚本被外部中断）时，
    // 原来会把 ENOENT/SyntaxError 这些英文原始错误直接透到导入界面。
    let raw: string
    try {
      raw = await fsp.readFile(outputPath, 'utf8')
    } catch {
      throw new Error('Docling 没有产出解析结果（找不到 result.json），请重试或换一份文件。')
    }
    let parsed: { title?: unknown; author?: unknown; pageCount?: unknown; chapters?: unknown }
    try {
      parsed = JSON.parse(raw) as { title?: unknown; author?: unknown; pageCount?: unknown; chapters?: unknown }
    } catch {
      throw new Error('Docling 返回的解析结果不是合法 JSON（可能被中断或磁盘已满），请重试。')
    }
    if (!Array.isArray(parsed.chapters)) throw new Error('Docling 返回结果格式异常。')
    const chapters: NewChapter[] = []
    for (const item of parsed.chapters) {
      if (!item || typeof item !== 'object') continue
      const chapter = item as { title?: unknown; html?: unknown }
      const title = typeof chapter.title === 'string' ? chapter.title.trim() : ''
      const html = typeof chapter.html === 'string' ? chapter.html : ''
      if (!html.trim()) continue
      chapters.push({ title: title || '未命名章节', text: htmlToText(html), html })
    }
    if (chapters.length === 0) throw new Error('Docling 没有解析出可读章节。')
    return {
      title:
        (typeof parsed.title === 'string' && parsed.title.trim()) ||
        args.title ||
        path.basename(args.sourcePath, path.extname(args.sourcePath)),
      author: (typeof parsed.author === 'string' && parsed.author) || args.author || '',
      chapters,
      pageCount: typeof parsed.pageCount === 'number' ? parsed.pageCount : 0,
    }
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
