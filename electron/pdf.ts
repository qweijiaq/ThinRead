import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { BrowserWindow } from 'electron'

const PDF_MARGINS = { top: 0.6, bottom: 0.7, left: 0.6, right: 0.6 }

/** 打印页 HTML 体积上限：内联 base64 图片会让分享页迅速膨胀，超限直接报错而不是拖垮主进程。 */
const MAX_HTML_BYTES = 32 * 1024 * 1024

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
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinread-pdf-'))
    const file = path.join(dir, 'export.html')
    fs.writeFileSync(file, html, 'utf8')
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
    await window.loadFile(file)
    return await window.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: PDF_MARGINS,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate: FOOTER_TEMPLATE,
    })
  } finally {
    if (window) {
      try {
        // 卸掉上面临时挂的拦截器，避免影响之后同 session 的其他请求（本仓库没有别处注册该事件）。
        window.webContents.session.webRequest.onBeforeRequest(null)
      } catch {
        // session 已销毁时忽略。
      }
      if (!window.isDestroyed()) window.destroy()
    }
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
}
