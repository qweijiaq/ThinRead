import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

import type { OcrImportOptions, OcrProgress } from '../../shared/types.js'
import type { NewChapter } from '../db.js'
import { logWarn } from '../logger.js'

const MAX_OCR_PAGES = 300
const PAGES_PER_CHAPTER = 10
const MIN_CHAPTER_CHARS = 200
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000

/**
 * `swift xxx.swift …` 会先编译再 fork 出真正干活的子进程，只杀驱动进程会留下孤儿进程
 * 继续跑（继续写临时文件、继续烧 CPU）。所以子进程一律 `detached: true` 独占一个进程组，
 * 终止时按进程组发信号，连同子孙一起收掉。
 */
export function killScriptTree(child: ChildProcess): void {
  const pid = child.pid
  try {
    if (pid && process.platform !== 'win32') process.kill(-pid, 'SIGKILL')
    else child.kill('SIGKILL')
  } catch {
    // 进程组已经退出（ESRCH）时退回单进程 kill。
    try {
      child.kill('SIGKILL')
    } catch {
      // 已经结束，无需处理。
    }
  }
}

const OCR_AD_TERMS = [
  '培训班',
  '网校',
  '招生',
  '报名',
  '学费',
  '课程',
  '优惠',
  '促销',
  '扫码',
  '二维码',
  '公众号',
  '加微信',
  '微信号',
  'QQ群',
  '咨询电话',
  '代理加盟',
  '点击链接',
  '灵语',
  'YY语音',
  '英语培训',
  '外教',
  '学员',
]

/**
 * 广告页通常很短；长正文页里也会自然出现「课程 / 学员 / 点击链接」这些词（教材、教辅、通识书），
 * 所以命中阈值随正文长度提高，只有短页才用 3 个词的宽松阈值。
 */
function adTermThreshold(length: number): number {
  if (length >= 1200) return 6
  if (length >= 400) return 5
  return 3
}

/** 判断OCR噪声页面。 */
export function isOcrNoisePage(text: string): boolean {
  const compact = text.replace(/\s+/g, '')
  if (compact.length === 0) return true
  if (/图书在版编目|ISBN\s*97[89]|版权所有|出版发行/.test(compact)) return true
  const hits = OCR_AD_TERMS.filter((term) => compact.includes(term)).length
  if (hits >= adTermThreshold(compact.length)) return true
  // 强广告组合（招生 + 联系方式）在长页里也可能是正文举例，同样要求页面不长。
  return (
    compact.length < 1200 &&
    /(培训班|网校|招生|报名)/.test(compact) &&
    /(微信|QQ|扫码|学费|课程|电话)/.test(compact)
  )
}

export interface ScannedPdfResult {
  title: string
  author: string
  chapters: NewChapter[]
  sourceText: string
}

interface OutlineEntry {
  title: string
  page: number
  depth: number
}

/**
 * 书签里「部/篇/卷」这一级的标题形态。只有顶层书签多数长这样时，才把它当成分篇结构：
 * 否则（顶层就是「第 1 章」）强行分篇会把每一章都变成篇首页。
 */
const PART_TITLE_PATTERN =
  /^(?:第\s*[0-9一二三四五六七八九十百零]+\s*[部篇卷]|(?:part|book|volume)\s+[0-9ivxlcdm]+\b)/i

/** 构建大纲章节。 */
export function buildOutlineChapters(
  pages: Array<{ page: number; text: string }>,
  outline: OutlineEntry[],
  pageCount: number,
): NewChapter[] {
  const ignored = /^(封面|书名|版权|目录|扉页|书名页|contents|table\s*of\s*contents|index)$/i
  const entries = outline
    .filter((entry) => entry.page > 0 && !ignored.test(entry.title.trim()))
    .sort((a, b) => a.page - b.page)
  if (entries.length === 0) return []

  // 书签的 depth 之前被解析出来却从未使用：部→章→节三级全被压成同级章节，
  // 侧栏看不出结构。这里用 depth 恢复「篇」这一级：
  //   1) 顶层深度 = 最小 depth；
  //   2) 顶层书签里有六成以上是「第 N 部 / Part N」形态，才认为这本书分篇；
  //   3) 后续章节继承最近一个顶层篇的标题与序号，篇首页自身标 isPart。
  const topDepth = Math.min(...entries.map((entry) => entry.depth))
  const topEntries = entries.filter((entry) => entry.depth === topDepth)
  const partLike = topEntries.filter((entry) => PART_TITLE_PATTERN.test(entry.title.trim())).length
  const usesParts = topEntries.length >= 2 && partLike >= Math.ceil(topEntries.length * 0.6)

  const chapters: NewChapter[] = []
  let currentPartTitle: string | null = null
  let currentPartIndex: number | null = null
  let partCounter = 0

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!
    if (entry.page > pageCount) continue
    const isPartEntry = usesParts && entry.depth === topDepth
    if (isPartEntry) {
      partCounter += 1
      currentPartTitle = entry.title.replace(/\s+/g, ' ').trim()
      currentPartIndex = partCounter
    }
    // 父章节与第一个小节常排在同一页（`第1章 p.5` + `1.1 p.5`）：按「下一章页码 - 1」算会得到 4，
    // 整条父章节就被丢掉了。end 至少覆盖自己所在页。
    const nextPage = index + 1 < entries.length ? entries[index + 1]!.page - 1 : pageCount
    const end = Math.max(entry.page, nextPage)
    const text = pages
      .filter((page) => page.page >= entry.page && page.page <= end)
      .map((page) => `[第 ${page.page} 页]\n${page.text}`)
      .join('\n\n')
      .trim()
    if (text.replace(/\s/g, '').length < MIN_CHAPTER_CHARS) continue
    const title = entry.title.replace(/\s+/g, ' ').trim()
    chapters.push({
      title,
      text,
      html: null,
      // 篇首页自己也归属这一篇（与 epub 解析器一致），侧栏才能正确分组。
      partTitle: isPartEntry ? title : currentPartTitle,
      partIndex: currentPartIndex,
      isPart: isPartEntry,
    })
  }
  return chapters
}

/** 查找 PDF 渲染脚本路径。 */
export function findPdfScript(): string {
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(resources ? [path.join(resources, 'scripts', 'pdf-ocr.swift')] : []),
    path.join(process.cwd(), 'scripts', 'pdf-ocr.swift'),
    path.join(__dirname, '..', 'scripts', 'pdf-ocr.swift'),
    path.join(__dirname, '..', '..', 'scripts', 'pdf-ocr.swift'),
  ]
  const found = candidates.find((candidate) => fs.existsSync(candidate))
  if (!found) throw new Error('找不到 PDF 处理脚本。')
  return found
}

/**
 * 把脚本的英文 stderr 标记翻成可行动的说明。
 *
 * `scripts/pdf-ocr.swift` 的根因全走 stderr（`cannot open pdf`、`invalid page range`、
 * `N page(s) failed: 3,7`…），直接把原文拼进提示等于让用户读内部实现细节，
 * 而且真正该做的那一步（换文件 / 缩小页码范围 / 重试失败页）完全没写出来。
 * 这里是唯一展示这些标记的地方，未识别的部分保留原文，避免把线索也丢掉。
 */
function describeOcrFailure(stderr: string): string {
  const text = stderr.trim()
  if (!text) return '未知错误'
  const failedPages = /(\d+)\s*page\(s\) failed:\s*([\d,\s]+)/i.exec(text)
  if (failedPages) {
    const pages = failedPages[2]!.replace(/\s/g, '')
    return `有 ${failedPages[1]} 页没能识别（第 ${pages} 页），请缩小页码范围后重试。`
  }
  if (/cannot open pdf/i.test(text)) return '这个 PDF 打不开（文件可能已损坏、被加密或没有访问权限）。'
  if (/page range exceeds limit/i.test(text)) {
    return `页码范围超过 ${MAX_OCR_PAGES} 页上限，请缩小页码范围后再导入。`
  }
  if (/invalid page range/i.test(text)) return '页码范围无效，请检查起始页和结束页。'
  if (/cannot allocate bitmap/i.test(text)) return '页面渲染失败（内存不足），请缩小页码范围后重试。'
  if (/cannot serialize result/i.test(text)) return '识别结果写不出来（可能磁盘已满或内存不足），请重试。'
  return text.slice(0, 200)
}

/** 逐页渲染 PDF 并用 macOS Vision OCR；脚本每完成一页输出一行 JSON。 */
export async function parseScannedPdf(
  sourcePath: string,
  onProgress?: (progress: OcrProgress) => void,
  signal?: AbortSignal,
  options: OcrImportOptions = {},
): Promise<ScannedPdfResult> {
  if (process.platform !== 'darwin') throw new Error('扫描版 PDF 的 OCR 目前只支持 macOS。')
  if (signal?.aborted) throw new Error('OCR 已取消')
  const script = findPdfScript()
  const pages: Array<{ page: number; text: string }> = []
  let pageCount = 0
  let rangeStart = 1
  let rangeEnd = 0
  let rangePages = 0
  let title = ''
  let author = ''
  let outline: OutlineEntry[] = []
  const startPage = Math.max(1, Math.floor(options.startPage ?? 1))
  const endPage = Math.max(0, Math.floor(options.endPage ?? 0))
  // 页码范围非法时 meta 里的 rangePages 会变成 0 或负数，进度和 fullDocument 判定都会失真。
  if (!Number.isFinite(startPage) || (endPage > 0 && endPage < startPage)) {
    throw new Error('页码范围无效，请检查起始页和结束页。')
  }
  // 绝对路径：路径以 `-` 开头时会被 swift 驱动当成编译选项解析。
  const resolvedSource = path.resolve(sourcePath)
  const child = spawn(
    'swift',
    [script, resolvedSource, String(MAX_OCR_PAGES), String(startPage), String(endPage)],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  )
  let stderr = ''
  let aborted = false
  /** 处理中断事件。 */
  const onAbort = (): void => {
    aborted = true
    killScriptTree(child)
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  // 超时和「脚本自己崩了」在 close 回调里都是「非 0 退出」，
  // 不单独标记就只能给用户看「OCR 进程退出（null）：未知错误」。
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    killScriptTree(child)
  }, REQUEST_TIMEOUT_MS)
  const stdout = readline.createInterface({ input: child.stdout })

  try {
    await new Promise<void>((resolve, reject) => {
      stdout.on('line', (line) => {
        if (!line.trim()) return
        try {
          const parsed = JSON.parse(line) as {
            meta?: { pages?: unknown; title?: unknown; author?: unknown; outline?: unknown; startPage?: unknown; endPage?: unknown; rangePages?: unknown }
            page?: unknown
            text?: unknown
          }
          if (parsed.meta) {
            pageCount = typeof parsed.meta.pages === 'number' ? parsed.meta.pages : 0
            rangeStart = typeof parsed.meta.startPage === 'number' ? parsed.meta.startPage : 1
            rangeEnd = typeof parsed.meta.endPage === 'number' ? parsed.meta.endPage : pageCount
            rangePages = typeof parsed.meta.rangePages === 'number' ? parsed.meta.rangePages : rangeEnd - rangeStart + 1
            title = typeof parsed.meta.title === 'string' ? parsed.meta.title : ''
            author = typeof parsed.meta.author === 'string' ? parsed.meta.author : ''
            if (Array.isArray(parsed.meta.outline)) {
              outline = parsed.meta.outline
                .map((item): OutlineEntry | null => {
                  if (!item || typeof item !== 'object') return null
                  const entry = item as { title?: unknown; page?: unknown; depth?: unknown }
                  return typeof entry.title === 'string' && typeof entry.page === 'number'
                    ? {
                        title: entry.title,
                        page: entry.page,
                        depth: typeof entry.depth === 'number' ? entry.depth : 1,
                      }
                    : null
                })
                .filter((entry): entry is OutlineEntry => Boolean(entry))
            }
            if (rangePages > MAX_OCR_PAGES) {
              // 先停掉 swift：否则它会把整本（最长 30 分钟）OCR 完，白烧 CPU/电量。
              killScriptTree(child)
              reject(new Error(`这次 OCR 有 ${rangePages} 页，超过 ${MAX_OCR_PAGES} 页上限，请缩小页码范围或先拆分后再导入。`))
            }
            return
          }
          if (typeof parsed.page !== 'number' || typeof parsed.text !== 'string') return
          // 主进程侧硬上限：Swift 侧的 MAX_OCR_PAGES 参数一旦被忽略（或 meta 没带 rangePages），
          // 这里就成了唯一拦得住「几十 MB 逐页文本 + 无限时长」的地方。
          if (pages.length >= MAX_OCR_PAGES) {
            killScriptTree(child)
            reject(new Error(`这次 OCR 超过 ${MAX_OCR_PAGES} 页上限，已停止，请缩小页码范围后再导入。`))
            return
          }
          pages.push({ page: parsed.page, text: parsed.text })
          // meta 缺失时 rangePages 仍是 0，进度条会出现 0/0 或负百分比：
          // 至少用已识别页数兜底，保证 total 恒 >= current 且 > 0。
          onProgress?.({
            current: pages.length,
            total: rangePages > 0 ? rangePages : Math.max(pages.length, 1),
            page: parsed.page,
          })
        } catch {
          // 忽略 Swift 的调试输出，只解析逐页 JSON。
        }
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      // Node 的原始错误（swift 未安装时的 `spawn swift ENOENT`）不能直接糊到界面上。
      child.on('error', (error) => {
        reject(new Error(`无法启动 PDF 识别进程（${error.message}），请确认已安装 Xcode 命令行工具：xcode-select --install`))
      })
      child.on('close', (code) => {
        if (aborted) reject(new Error('OCR 已取消'))
        else if (timedOut) {
          reject(
            new Error(
              `OCR 超过 ${Math.round(REQUEST_TIMEOUT_MS / 60_000)} 分钟仍未完成，已停止。请缩小页码范围后重试。`,
            ),
          )
        } else if (code === 0) resolve()
        else reject(new Error(`OCR 进程退出（${code}）：${describeOcrFailure(stderr)}`))
      })
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    stdout.close()
    // 失败/超时/页数超限时兜底终止子进程：reject 之后 swift 本来还会继续跑完整本。
    if (child.exitCode === null && !child.killed) killScriptTree(child)
  }

  if (pages.length === 0) {
    // 退出码为 0 却没有任何页面：stderr 里的失败页清单一并带出，否则用户只能看到一句结论。
    const detail = stderr.trim() ? `（${describeOcrFailure(stderr)}）` : ''
    throw new Error(`没有从扫描版 PDF 中识别出页面。${detail}`)
  }
  pages.sort((a, b) => a.page - b.page)
  const usable: Array<{ page: number; text: string }> = []
  const droppedPages: number[] = []
  for (const page of pages) {
    if (isOcrNoisePage(page.text)) droppedPages.push(page.page)
    else usable.push(page)
  }
  if (droppedPages.length > 0) {
    // 被当广告/版权页剔除的页不会进入数据库，至少要在日志里留下痕迹与页码。
    logWarn('pdf-ocr:noise-filter', `剔除了 ${droppedPages.length} 页广告/版权页`, {
      dropped: droppedPages.length,
      pages: droppedPages,
    })
  }
  if (usable.length === 0) throw new Error('扫描版 PDF 没有识别出可阅读的正文，请换一份清晰度更高的文件。')
  const sourceText = usable.map((page) => `[第 ${page.page} 页]\n${page.text}`).join('\n\n').trim()
  const chapters: NewChapter[] = []
  // meta 行解析失败时 pageCount 仍是 0，`rangeEnd >= pageCount` 会恒真，
  // 只 OCR 了一段的书会被当成全文（章节页码映射随之错位）。拿不到总页数就不认「全文」。
  const fullDocument = pageCount > 0 && rangeStart <= 1 && rangeEnd >= pageCount
  const chapterFromOutline = fullDocument ? buildOutlineChapters(usable, outline, pageCount) : []
  if (chapterFromOutline.length > 0) {
    chapters.push(...chapterFromOutline)
  } else {
    // 没有可用书签时，按连续页码分段，避免广告/版权页被剔除后把不相邻的正文拼成一章。
    const runs: Array<Array<{ page: number; text: string }>> = []
    for (const page of usable) {
      const run = runs[runs.length - 1]
      if (run && page.page === run[run.length - 1]!.page + 1) run.push(page)
      else runs.push([page])
    }
    for (const run of runs) {
      for (let start = 0; start < run.length; start += PAGES_PER_CHAPTER) {
        const chunk = run.slice(start, start + PAGES_PER_CHAPTER)
        const title = chunk.length === 1 ? `第 ${chunk[0]!.page} 页` : `第 ${chunk[0]!.page}–${chunk[chunk.length - 1]!.page} 页`
        const text = chunk.map((page) => `[第 ${page.page} 页]\n${page.text}`).join('\n\n').trim()
        if (text.replace(/\s/g, '').length < MIN_CHAPTER_CHARS) continue
        chapters.push({ title, text, html: null })
      }
    }
  }
  if (chapters.length === 0) throw new Error('扫描版 PDF 没有识别出可阅读的正文，请换一份清晰度更高的文件。')
  return {
    title: title.trim() || path.basename(sourcePath, path.extname(sourcePath)),
    author,
    chapters,
    sourceText,
  }
}
