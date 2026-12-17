import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { NewChapter } from '../db.js'
import { createLanguageModel, isMissingApiKey } from '../ai/provider.js'
import type { ModelConfig } from '../ai/provider.js'
import { supportsVision } from '../ai/note-images.js'
import { tracedGenerateText } from '../ai/trace.js'
import {
  buildOutlineChapters,
  buildPagedChapters,
  detectPdfChapterStarts,
  type PdfPageText,
} from './pdf-chapters.js'
import { readOutlineStarts, renderPdfPages, readRenderedImages, type PdfDocument } from './pdf.js'
import { logWarn } from '../logger.js'

type PdfJs = {
  getDocument(options: Record<string, unknown>): { promise: Promise<PdfDocument> }
}

type PdfRenderPage = {
  getViewport(params: { scale: number }): { width: number; height: number }
  render(params: Record<string, unknown>): { promise: Promise<void> }
  cleanup?(): void
}

type PdfRenderSource = {
  getPage(pageNumber: number): Promise<PdfRenderPage>
}

/**
 * 跨平台兜底：Swift 渲染只在 macOS 可用，Windows / Linux 用 pdfjs 栅格化。
 * 输出文件名和 macOS 路径保持一致（page-<n>.jpg）。
 */
export async function renderPdfPagesWithCanvas(
  source: PdfRenderSource,
  imageDir: string,
  pages: number[],
  signal?: AbortSignal,
  options: { resetDir?: boolean } = {},
): Promise<number[]> {
  const imported = (await import('@napi-rs/canvas')) as unknown as {
    createCanvas?: unknown
    default?: { createCanvas?: unknown }
  }
  const createCanvas = resolveCreateCanvas(imported)
  // 只补齐缺失页时必须保留同批已经渲染好的图片，否则会把 Swift 渲染的成果一起删掉。
  if (options.resetDir !== false) await fsp.rm(imageDir, { recursive: true, force: true })
  await fsp.mkdir(imageDir, { recursive: true })
  const written: number[] = []
  for (const pageNumber of pages) {
    signal?.throwIfAborted()
    try {
      const page = await source.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1.5 })
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)))
      const context = canvas.getContext('2d')
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: context, canvas, viewport }).promise
      const jpeg = canvas.toBuffer('image/jpeg', 0.72)
      if (jpeg.length > 0) {
        await fsp.writeFile(path.join(imageDir, `page-${pageNumber}.jpg`), jpeg)
        written.push(pageNumber)
      }
      page.cleanup?.()
    } catch (error) {
      // 原来这里是空 catch：失败全部被吞掉，只在上层留下「PDF 页面渲染失败」这条误导性提示。
      logWarn('pdf-vision:render', 'PDF 页面栅格化失败，已跳过该页', {
        page: pageNumber,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return written
}

type CanvasFactory = (width: number, height: number) => {
  width: number
  height: number
  getContext(type: '2d'): Record<string, unknown> & { fillStyle: string; fillRect(x: number, y: number, w: number, h: number): void }
  toBuffer(type: 'image/jpeg', quality?: number): Buffer
}

/**
 * `@napi-rs/canvas` 是 ESM/CJS 混合包：不同打包配置下具名导出可能拿不到，只剩 `default.createCanvas`。
 * 以前直接解构，拿到 undefined 之后每页都抛 TypeError 又被空 catch 吞掉，最后只报「所有页都渲染失败」。
 */
function resolveCreateCanvas(imported: {
  createCanvas?: unknown
  default?: { createCanvas?: unknown }
}): CanvasFactory {
  const candidate =
    typeof imported.createCanvas === 'function'
      ? imported.createCanvas
      : typeof imported.default?.createCanvas === 'function'
        ? imported.default.createCanvas
        : null
  if (!candidate) {
    throw new Error(
      'PDF 页面渲染组件（@napi-rs/canvas）加载失败：找不到 createCanvas。请重新安装应用后再试。',
    )
  }
  return candidate as CanvasFactory
}

export interface VisionPdfOptions {
  buffer: Buffer
  sourcePath: string
  config: ModelConfig
  onProgress?: (done: number, total: number) => void
  maintainFormat?: boolean
  pages?: string
  dataDir?: string
  signal?: AbortSignal
  extractStructure?: boolean
}

export interface VisionPdfResult {
  title: string
  author: string
  chapters: NewChapter[]
  pageCount: number
  failedPages: number
  structured: StructuredBlock[]
}

/** 单批页数。渲染与请求仍按批进行，但一次导入会循环处理整本。 */
export const VISION_BATCH_SIZE = 120
const CONCURRENCY = 2
/** 缓存键里带提示词版本：改了提示词之后旧缓存必须失效，否则行为与代码不一致且难以复现。 */
const VISION_PROMPT_VERSION = 'pdf-vision-v1'
const VISION_FORMAT_PROMPT_VERSION = 'pdf-vision-format-v1'

/**
 * 视觉缓存保留上限。每页一个 `.md`，内容是整本书的正文，只写不删会随导入量无限增长，
 * 也等于把用户书籍长期留在磁盘上：超过条数上限按 mtime 删最旧的，超过 TTL 直接删。
 */
const MAX_CACHE_FILES = 2_000
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** 缓存写临时文件再 rename：进程被杀 / 磁盘写满不会留下半截文件被当成本次结果永久命中。 */
async function writeCacheFile(cachePath: string, text: string): Promise<void> {
  const tempPath = `${cachePath}.${process.pid}.tmp`
  try {
    await fsp.writeFile(tempPath, text, 'utf8')
    await fsp.rename(tempPath, cachePath)
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => undefined)
    logWarn('pdf-vision:cache', '视觉解析缓存写入失败，本次结果不入缓存', {
      cachePath,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 缓存清理：先按 TTL 删过期，再按条数上限删最旧的。失败只记日志，不影响本次导入。 */
async function pruneVisionCache(cacheDir: string): Promise<void> {
  try {
    const now = Date.now()
    const kept: Array<{ file: string; at: number }> = []
    for (const name of await fsp.readdir(cacheDir)) {
      if (!name.endsWith('.md')) continue
      const file = path.join(cacheDir, name)
      try {
        const stat = await fsp.stat(file)
        if (now - stat.mtimeMs > CACHE_TTL_MS) await fsp.rm(file, { force: true })
        else kept.push({ file, at: stat.mtimeMs })
      } catch {
        // 并发删除或权限问题：跳过这一条即可。
      }
    }
    if (kept.length <= MAX_CACHE_FILES) return
    kept.sort((left, right) => left.at - right.at)
    for (const entry of kept.slice(0, kept.length - MAX_CACHE_FILES)) {
      await fsp.rm(entry.file, { force: true })
    }
  } catch (error) {
    logWarn('pdf-vision:cache', '视觉解析缓存清理失败，已忽略', {
      cacheDir,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 解析页面选区。 */
export function parsePageSelection(spec: string | undefined, total: number): number[] {
  const raw = (spec ?? '').trim()
  if (!raw || /^全部$|^all$/i.test(raw)) {
    return Array.from({ length: Math.max(0, total) }, (_, index) => index + 1)
  }
  const pages = new Set<number>()
  for (const part of raw.split(/[,，\s]+/).filter(Boolean)) {
    const range = /^(\d+)\s*[-–~]\s*(\d+)$/.exec(part)
    if (range) {
      const start = Number(range[1])
      const end = Number(range[2])
      // 不再用 Math.max/Math.min 静默裁剪：单页越界会报「页码无效」，区间越界却悄悄改成
      // 1–total，用户输入 `200-300`（共 150 页）只看到「页码范围无效：200-300」而不知道该填什么。
      if (start < 1 || start > total || end < 1 || end > total) {
        throw new Error(`页码范围无效：${part}（这本 PDF 共 ${total} 页）`)
      }
      if (start > end) throw new Error(`页码范围无效：${part}（起始页大于结束页）`)
      for (let page = start; page <= end; page += 1) pages.add(page)
      continue
    }
    const page = Number(part)
    if (!Number.isInteger(page) || page < 1 || page > total) {
      throw new Error(`页码无效：${part}（这本 PDF 共 ${total} 页）`)
    }
    pages.add(page)
  }
  const selected = [...pages].sort((a, b) => a - b)
  if (selected.length === 0) throw new Error('没有选择要解析的页码。')
  return selected
}

/**
 * 把升序页码压成「1–3、50、200」这样的区间列表。
 *
 * 一律写成「第 1–200 页」会让离散选页（`1,50,200`）的用户以为中间页也解析过了，
 * 于是不再补导剩下的页；这是静默的内容丢失，而不是单纯的文案不精确。
 */
export function formatPageRanges(pages: number[]): string {
  const ranges: Array<[number, number]> = []
  for (const page of pages) {
    const current = ranges[ranges.length - 1]
    if (current && page === current[1] + 1) current[1] = page
    else ranges.push([page, page])
  }
  return ranges.map(([start, end]) => (start === end ? `${start}` : `${start}–${end}`)).join('、')
}

/** 清理Markdown。 */
function cleanMarkdown(text: string): string {
  return text
    .replace(/^```(?:markdown|md)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .replace(/^\s*(?:以下是|这是|页面内容|Here is)[^\n]*\n/i, '')
    .trim()
}

/** 将分页文本合并为整书页码记录。 */
function joinPages(pages: PdfPageText[]): PdfPageText[] {
  return pages.map((page) => ({ page: page.page, text: page.text.trim() }))
}

/** 运行池。 */
async function runPool<T>(count: number, concurrency: number, worker: (index: number) => Promise<T>): Promise<T[]> {
  const results = new Array<T>(count)
  let cursor = 0
  // 用对象持有失败态：闭包内的赋值不会被 TS 的控制流分析当成"仍是 null"，
  // 否则下面的 `if (failure)` 会把类型收窄成 never。
  const state: { failure: { error: unknown } | null } = { failure: null }
  const runners = Array.from({ length: Math.min(concurrency, count) }, async () => {
    while (true) {
      // 一旦有 worker 失败就不再领新任务：否则另一条 worker 会继续调用视觉模型白烧 token。
      if (state.failure) return
      const index = cursor++
      if (index >= count) return
      try {
        results[index] = await worker(index)
      } catch (error) {
        if (!state.failure) state.failure = { error }
        return
      }
    }
  })
  // allSettled 而不是 all：先失败的那条 reject 后，其余 runner 的同一个 AbortError 会变成
  // unhandledRejection，在 Electron 主进程里可能直接崩掉应用。
  await Promise.allSettled(runners)
  if (state.failure) throw state.failure.error
  return results
}

/** 获取单页 PDF 的兜底纯文本。 */
async function pageFallbackText(doc: PdfDocument, pageNumber: number): Promise<string> {
  try {
    const page = await doc.getPage(pageNumber)
    const content = await page.getTextContent()
    let text = ''
    for (const item of content.items) {
      if (typeof item.str !== 'string') continue
      text += item.str
      if (item.hasEOL) text += '\n'
    }
    return text.trim()
  } catch {
    return ''
  }
}

/**
 * Zerox 式 PDF 解析：整页渲染成图片，让视觉模型输出 Markdown。
 * 适合扫描版、教材、图表/表格多的 PDF；不依赖文字层。
 */
export interface StructuredBlock {
  page: number
  kind: 'table' | 'formula'
  text: string
}

/** 将分页文本解析为结构化内容块。 */
function extractStructuredBlocks(pages: PdfPageText[]): StructuredBlock[] {
  const blocks: StructuredBlock[] = []
  for (const page of pages) {
    const lines = page.text.split('\n')
    let table: string[] = []
    /** 立即刷新表格。 */
    const flushTable = (): void => {
      if (table.length >= 2 && table.some((line) => /^\s*\|?\s*:?-{3,}/.test(line))) {
        blocks.push({ page: page.page, kind: 'table', text: table.join('\n') })
      }
      table = []
    }
    for (const line of lines) {
      if (/^\s*\|.*\|\s*$/.test(line)) table.push(line.trim())
      else flushTable()
    }
    flushTable()
    for (const match of page.text.matchAll(/\$\$([\s\S]+?)\$\$/g)) {
      const formula = match[1]?.trim()
      if (formula) blocks.push({ page: page.page, kind: 'formula', text: `$$${formula}$$` })
    }
    for (const match of page.text.matchAll(/```(?:latex|math)\s*\n([\s\S]+?)```/gi)) {
      const formula = match[1]?.trim()
      if (formula) blocks.push({ page: page.page, kind: 'formula', text: `$$${formula}$$` })
    }
  }
  return blocks.slice(0, 400)
}

/** 将结构化块组装为章节对象。 */
function structuredChapter(blocks: StructuredBlock[]): NewChapter | null {
  if (blocks.length === 0) return null
  const tables = blocks.filter((block) => block.kind === 'table')
  const formulas = blocks.filter((block) => block.kind === 'formula')
  const parts: string[] = []
  if (tables.length > 0) {
    parts.push('## 表格', ...tables.map((block) => `第 ${block.page} 页\n\n${block.text}`))
  }
  if (formulas.length > 0) {
    parts.push('## 公式', ...formulas.map((block) => `第 ${block.page} 页\n\n${block.text}`))
  }
  return { title: '表格与公式索引', text: parts.join('\n\n'), html: null }
}

/** 解析PDF带视觉。 */
export async function parsePdfWithVision(options: VisionPdfOptions): Promise<VisionPdfResult> {
  if (!supportsVision(options.config)) {
    throw new Error('当前模型不支持视觉。请先在设置里选择一个支持图片的模型，再使用 PDF 视觉解析。')
  }
  if (isMissingApiKey(options.config)) {
    throw new Error('还没有配置 API Key，无法使用 PDF 视觉解析。')
  }
  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJs
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(options.buffer),
    isEvalSupported: false,
    useSystemFonts: true,
    // 在 Node 里默认会禁用字体，pdfjs 随即改用 Path2D 描字，
    // 而 @napi-rs/canvas 的 Path2D 与 pdfjs 自带实现不兼容，会直接抛错。
    // 关闭后走正常的 fillText，跨平台栅格化才能出图。
    disableFontFace: false,
    verbosity: 0,
  }).promise

  try {
    const pageNumbers = parsePageSelection(options.pages, doc.numPages)
    const imageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'thinread-vision-pdf-'))
    try {
      const model = createLanguageModel(options.config)
      const cacheDir = options.dataDir ? path.join(options.dataDir, 'vision-pdf-cache') : ''
      if (cacheDir) {
        // 主进程里不用同步 IO：整本导入时每页一次同步读写会反复卡住事件循环（IPC、取消信号都排在后面）。
        await fsp.mkdir(cacheDir, { recursive: true })
        await pruneVisionCache(cacheDir)
      }
      let done = 0
      let failed = 0
      let renderMissed = 0
      let renderedAny = false

      /** 加载批次图片。 */
      const loadBatchImages = async (batch: number[]): Promise<Map<number, string>> => {
        let rendered = await renderPdfPages(options.sourcePath, imageDir, batch)
        // Swift 渲染可能只成功一部分（超时被 kill、个别页损坏）：只补齐缺失的页，
        // 而不是像以前那样「没有全部成功就整批放弃」，把还能渲染的页一起退回文字层。
        const missing = batch.filter((page) => !rendered.includes(page))
        if (missing.length > 0) {
          // macOS 的 Swift 渲染不可用或失败时（包括 Windows / Linux），改用 pdfjs 栅格化。
          const filled = await renderPdfPagesWithCanvas(
            doc as unknown as PdfRenderSource,
            imageDir,
            missing,
            options.signal,
            // 整批都没渲染出来时目录可以重建；部分成功时要保住已有的 jpg。
            { resetDir: rendered.length === 0 },
          )
          rendered = [...rendered, ...filled].sort((left, right) => left - right)
        }
        if (rendered.length === 0) {
          renderMissed += batch.length
          return new Map()
        }
        renderedAny = true
        renderMissed += Math.max(0, batch.length - rendered.length)
        return readRenderedImages(imageDir, rendered)
      }

      /** 对单页图片执行 OCR 并返回文本。 */
      const ocrPage = async (page: number, image: string | undefined, previous: string): Promise<PdfPageText> => {
        options.signal?.throwIfAborted()
        let text = ''
        if (image) {
          const promptVersion = options.maintainFormat ? VISION_FORMAT_PROMPT_VERSION : VISION_PROMPT_VERSION
          const cacheKey = createHash('sha256')
            .update(
              `${promptVersion}\n${options.config.model}\n${options.maintainFormat ? previous.slice(-1_500) : ''}\n${image}`,
            )
            .digest('hex')
          const cachePath = cacheDir ? path.join(cacheDir, `${cacheKey}.md`) : ''
          if (cachePath) {
            try {
              const cached = (await fsp.readFile(cachePath, 'utf8')).trim()
              if (cached) text = cached
            } catch {
              // 没有缓存就走模型。
            }
          }
          if (!text) {
            try {
              const response = await tracedGenerateText(
                {
                  step: 'pdf-vision',
                  provider: options.config.provider,
                  model: options.config.model,
                  promptVersion,
                  timeoutMs: 180_000,
                },
                {
                  model,
                  system:
                    '你是 PDF 页面转 Markdown 的助手。只转录页面内容，不总结、不翻译、不评论，不编造页面上没有的信息。',
                  messages: [
                    {
                      role: 'user',
                      content: [
                        {
                          type: 'text',
                          text: [
                            `这是 PDF 的第 ${page} 页。请完整转成 Markdown。`,
                            '保留标题层级、列表、表格、代码块和图表说明；页眉页脚可以省略。',
                            '表格用 Markdown 表格；代码用代码块；无法辨认的内容写 [无法辨认]。',
                            options.maintainFormat && previous
                              ? '上一页末尾内容如下，仅用于延续跨页表格、列表或代码块，不要重复输出：\n' +
                                previous.slice(-1_500)
                              : '',
                            '只输出 Markdown 正文，不要解释。',
                          ]
                            .filter(Boolean)
                            .join('\n'),
                        },
                        { type: 'image', image: image.replace(/^data:[^;]+;base64,/, ''), mediaType: 'image/jpeg' },
                      ],
                    },
                  ],
                  temperature: 0.1,
                  maxOutputTokens: 4_000,
                  maxRetries: 1,
                  abortSignal: options.signal,
                },
              )
              text = cleanMarkdown(response.text)
              if (cachePath && text) await writeCacheFile(cachePath, text)
            } catch (error) {
              // 用户取消必须向上传播：吞掉的话，取消落在最后一页时会把半成品当成功写库。
              if (options.signal?.aborted) throw error
              console.warn(
                `[pdf-vision] 第 ${page} 页视觉解析失败，回退到文字层：${error instanceof Error ? error.message : String(error)}`,
              )
              text = ''
            }
          }
        }
        if (!text) {
          if (image) failed += 1
          text = await pageFallbackText(doc, page)
        }
        return { page, text }
      }

      const pages: PdfPageText[] = []
      if (options.maintainFormat) {
        // 串行模式需要上一页正文；分批只影响渲染，跨批仍能延续表格和代码块。
        let previous = ''
        for (let start = 0; start < pageNumbers.length; start += VISION_BATCH_SIZE) {
          const batch = pageNumbers.slice(start, start + VISION_BATCH_SIZE)
          const images = await loadBatchImages(batch)
          for (const page of batch) {
            const result = await ocrPage(page, images.get(page), previous)
            pages.push(result)
            previous = result.text
            done += 1
            options.onProgress?.(done, pageNumbers.length)
          }
        }
      } else {
        for (let start = 0; start < pageNumbers.length; start += VISION_BATCH_SIZE) {
          const batch = pageNumbers.slice(start, start + VISION_BATCH_SIZE)
          const images = await loadBatchImages(batch)
          const results = await runPool(batch.length, CONCURRENCY, async (index) => {
            const page = batch[index]!
            const result = await ocrPage(page, images.get(page), '')
            done += 1
            options.onProgress?.(Math.min(done, pageNumbers.length), pageNumbers.length)
            return result
          })
          pages.push(...results)
        }
      }

      if (!renderedAny) {
        throw new Error('PDF 页面渲染失败，请确认文件可正常打开，或改用普通 PDF 解析。')
      }
      if (pages.length === 0) {
        throw new Error('没有可解析的页面。')
      }
      if (failed === pages.length) {
        throw new Error('视觉解析没有返回可用内容。请换一个支持图片的模型，或改用普通 PDF 解析。')
      }

      const metadata = await doc.getMetadata().catch(() => null)
      const title = metadata?.info?.Title?.trim() || path.basename(options.sourcePath, path.extname(options.sourcePath))
      const author = metadata?.info?.Author?.trim() ?? ''
      const outline = await readOutlineStarts(doc, doc.numPages)
      let chapters = buildOutlineChapters(joinPages(pages), outline, doc.numPages)
      if (chapters.length < 2) {
        chapters = buildOutlineChapters(joinPages(pages), detectPdfChapterStarts(pages), doc.numPages)
      }
      if (chapters.length < 2) chapters = buildPagedChapters(joinPages(pages), 10)
      if (chapters.length === 0) throw new Error('视觉解析没有生成可用的章节。')
      if (pageNumbers.length < doc.numPages) {
        chapters.push({
          title: '未解析的页面',
          text: `这本 PDF 共 ${doc.numPages} 页，本次视觉解析了 ${pageNumbers.length} 页（第 ${formatPageRanges(pageNumbers)} 页）。需要其余页面时，请按页码区间再次导入同一份 PDF，再在书架里用「合并书籍」合成一本。`,
          html: null,
        })
      }
      const structuredBlocks = options.extractStructure !== false ? extractStructuredBlocks(pages) : []
      if (structuredBlocks.length > 0) {
        const structured = structuredChapter(structuredBlocks)
        if (structured) chapters.push(structured)
      }
      if (failed > 0 || renderMissed > 0) {
        const details = [
          failed > 0 ? `${failed} 页模型识别失败` : '',
          renderMissed > 0 ? `${renderMissed} 页未能渲染成图片` : '',
        ].filter(Boolean)
        chapters.push({
          title: '视觉解析提示',
          text: `本次有 ${details.join('、')}，已回退到 PDF 文字层；这些页面可能缺少图表或表格。`,
          html: null,
        })
      }
      return { title, author, chapters, pageCount: doc.numPages, failedPages: failed, structured: structuredBlocks }
    } finally {
      await fsp.rm(imageDir, { recursive: true, force: true }).catch(() => undefined)
    }
  } finally {
    await doc.destroy().catch(() => undefined)
  }
}
