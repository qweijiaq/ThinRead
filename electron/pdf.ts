import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { BrowserWindow } from 'electron'

import { logWarn } from './logger.js'

const PDF_MARGINS = { top: 0.6, bottom: 0.7, left: 0.6, right: 0.6 }

/** 打印页 HTML 体积上限：内联 base64 图片会让分享页迅速膨胀，超限直接报错而不是拖垮主进程。 */
const MAX_HTML_BYTES = 32 * 1024 * 1024

/**
 * 排版与打印的超时。页面里有无法访问的外部资源、Chromium 排版卡死或 printToPDF 长时间不返回时，
 * 原来的 Promise 会一直挂起：隐藏窗口不销毁、IPC 永不 resolve，用户看到的就是「点了没反应」。
 */
const LOAD_TIMEOUT_MS = 30_000
const PRINT_TIMEOUT_MS = 60_000

/** 为 Promise 增加超时保护。 */
async function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Chromium 的英文原生错误直接抛给渲染层不可读，这里统一收成中文提示。 */
function describePrintError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  if (/超时|timeout|timed out/i.test(detail)) return detail
  if (/ERR_FAILED|ERR_ABORTED|ERR_FILE/i.test(detail)) {
    return `导出 PDF 失败：页面无法正常加载（${detail}）。请重试或减少章节后导出。`
  }
  if (/Print to PDF failed/i.test(detail)) return '导出 PDF 失败：打印服务没有生成文件，请重试。'
  return `导出 PDF 失败：${detail}`
}

const FOOTER_TEMPLATE = [
  '<div style="width:100%;padding:0 16mm;color:#7a756b;font-size:9px;text-align:center;font-family:-apple-system,BlinkMacSystemFont,\'PingFang SC\',sans-serif">',
  '<span class="pageNumber"></span> / <span class="totalPages"></span>',
  '</div>',
].join('')

/**
 * 用 Electron 自带 Chromium 打印现有分享页 HTML，避免再打包一份浏览器。
 * HTML 由 `buildBookBlogHtml` 生成，脚本和外部资源已内联/移除；但 IPC 边界上拿到的字符串
 * 并不保证来自那个构造器，所以这里仍然按「不可信文档」处理：只加载、只请求 file://。
 */
export async function renderHtmlToPdf(html: string): Promise<Buffer> {
  const bytes = Buffer.byteLength(html, 'utf8')
  if (bytes > MAX_HTML_BYTES) {
    throw new Error(
      `导出内容有 ${Math.round(bytes / (1024 * 1024))}MB，超过 ${Math.round(MAX_HTML_BYTES / (1024 * 1024))}MB 上限，请减少章节或图片后再导出 PDF。`,
    )
  }
  let dir: string | null = null
  let window: BrowserWindow | null = null
  try {
    // mkdtemp 也必须进 try：目录一旦创建，后续任何一步失败都要删掉，否则用户整篇书稿留在临时目录里。
    // 全走异步 IO：这份 HTML 内联了样式和 base64 图片，可达数 MB，同步读写会卡住主进程的 IPC 与窗口事件。
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'thinread-pdf-'))
    const file = path.join(dir, 'export.html')
    await fs.writeFile(file, html, 'utf8')
    window = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: {
        contextIsolation: true,
        javascript: false,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    const loaded = pathToFileURL(file).toString()
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // 只允许停留在本函数写出的那个文件：`<meta http-equiv="refresh">`、`<iframe src>` 或页面里的
    // 跳转都会把隐藏窗口带到别的页面，打印出来的就不是用户的稿子，还等于让主进程替页面发请求。
    window.webContents.on('will-navigate', (event, url) => {
      if (url !== loaded) event.preventDefault()
    })
    const { webRequest } = window.webContents.session
    // 子资源同样只放行 file://：外链图片/字体/跟踪像素一律取消，PDF 只能用内联内容。
    webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] },
      (_details, callback) => callback({ cancel: true }),
    )
    await withTimeout(window.loadFile(file), LOAD_TIMEOUT_MS, '导出 PDF 超时：页面 30 秒内没有加载完成。')
    const printed = await withTimeout(
      window.webContents.printToPDF({
        pageSize: 'A4',
        printBackground: true,
        margins: PDF_MARGINS,
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: FOOTER_TEMPLATE,
      }),
      PRINT_TIMEOUT_MS,
      '导出 PDF 超时：打印 60 秒内没有完成，请减少章节或图片后重试。',
    )
    return printed
  } catch (error) {
    throw new Error(describePrintError(error))
  } finally {
    // 清理本身不能影响主错误的传播：窗口销毁后 Chromium 可能仍短暂占用 export.html，
    // rmSync 偶发 EBUSY/ENOTEMPTY，原来会把 printToPDF 的真实失败原因覆盖成一句无关的清理错误。
    if (window) {
      try {
        // 卸掉上面临时挂的拦截器，避免影响之后同 session 的其他请求（本仓库没有别处注册该事件）。
        window.webContents.session.webRequest.onBeforeRequest(null)
      } catch {
        // session 已销毁时忽略。
      }
      try {
        if (!window.isDestroyed()) window.destroy()
      } catch (error) {
        logWarn('pdf-export', '关闭导出窗口失败，已忽略', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    if (dir) {
      try {
        await fs.rm(dir, { recursive: true, force: true })
      } catch (error) {
        logWarn('pdf-export', '临时导出目录清理失败，已忽略', {
          dir,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
}
