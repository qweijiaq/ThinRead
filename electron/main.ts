import { dialog } from './desktop-dialog.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { app, BrowserWindow, screen, shell } from 'electron'
import { autoUpdater } from 'electron-updater'

import { generateChapterNotes } from './ai/notes.js'
import { installFetchReplay } from './ai/replay.js'
import { initAiTrace } from './ai/trace.js'
import { closeDatabase, createNote, getChapter, getChapters, initDatabase, insertBook, listBooks, markRunningOcrJobsInterrupted, optimizeDatabase, pruneBookTrash, pruneChapterTrash, pruneDeletedContent, pruneNoteTrash, replaceAiNotes, setProgress } from './db.js'
import { ensureDailyBackup, recoverCorruptDatabase, recoverInterruptedRestore } from './backup.js'
import { buildDiagnosticsArchive } from './diagnostics.js'
import { drainBeforeQuit, registerIpc } from './ipc.js'
import { logError, logInfo, logWarn, initLogger } from './logger.js'
import { importBookFile, importUrlBook } from './import.js'
import { parseEpub } from './parsers/epub.js'
import { parseMobi } from './parsers/mobi.js'
import { initSettings } from './settings.js'
import { runWebDavStartupTasks } from './webdav-sync.js'
import { initTtsCache } from './tts.js'
import { runRealE2e, runRealNotesE2e } from './e2e-real.js'
import { runRealBookEval, runRealEval } from './eval-real.js'
import { initSearchIndex, warmSearchIndex } from './search-index.js'
import { pruneNotesCache } from './ai/notes-cache.js'
import { runSmokeTest, sampleEpubBuffer } from './smoke.js'
import { parseCaptureLink, parseDeepLink, type CaptureLinkTarget, type DeepLinkTarget } from '../shared/deep-link.js'

let mainWindow: BrowserWindow | null = null
let pendingDeepLink: DeepLinkTarget | null = null
/**
 * 启动阶段或 `mainWindow === null`（macOS 关掉所有窗口）时收到的收录请求。
 * 单值变量会被后来的请求覆盖，前面收到的静默丢失，所以用队列。
 */
const pendingCaptures: CaptureLinkTarget[] = []
const startupAt = Date.now()

// Windows/Linux 冷启动时自定义协议地址在 argv 里；macOS 走 open-url。
const initialProtocolUrl = process.argv.find((arg) => arg.startsWith('thinread://'))
if (initialProtocolUrl) {
  const capture = parseCaptureLink(initialProtocolUrl)
  if (capture) pendingCaptures.push(capture)
  else {
    const target = parseDeepLink(initialProtocolUrl)
    if (target) pendingDeepLink = target
  }
}
// 恢复备份会触发 reload；did-finish-load 会再次执行，脚本只能跑一次。
let execRan = false

/** 反复推迟投递说明兜底时机也没命中，超过这个次数就留一条日志，别再静默滞留。 */
const MAX_DEEP_LINK_DEFERRALS = 3
let deepLinkDeferrals = 0

/** 将深链目标发送给窗口或暂存待处理。 */
function deliverDeepLink(target: DeepLinkTarget, window: BrowserWindow | null = mainWindow): void {
  pendingDeepLink = target
  if (!window || window.isDestroyed() || window.webContents.isLoading()) {
    // 页面里还有子框架/懒加载资源时，`did-finish-load` 之后 `isLoading()` 仍可能为 true，
    // 而单页应用不会再触发 `did-finish-load`。这样返回只是「推迟」，`did-stop-loading` 会再投一次。
    deepLinkDeferrals += 1
    if (deepLinkDeferrals >= MAX_DEEP_LINK_DEFERRALS) {
      // 只记 id 与是否带引文：引文是书籍正文，不能进日志。
      logWarn('main:deep-link', '深链接多次推迟投递，界面可能收不到跳转', {
        attempts: deepLinkDeferrals,
        bookId: target.bookId,
        chapterId: target.chapterId,
        hasQuote: Boolean(target.quote),
        loading: !window || window.isDestroyed() ? 'no-window' : 'loading',
      })
    }
    return
  }
  deepLinkDeferrals = 0
  pendingDeepLink = null
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
  window.webContents.send('app:deep-link', target)
}

/** 向窗口发送应用通知事件。 */
function sendAppNotice(window: BrowserWindow | null, kind: 'info' | 'error', text: string): void {
  if (!window || window.isDestroyed()) return
  window.webContents.send('app:notice', { kind, text })
}

/** 浏览器扩展收录网页：导入 URL，并把选中文字存成一条高亮笔记。 */
async function deliverCapture(capture: CaptureLinkTarget, window: BrowserWindow | null = mainWindow): Promise<void> {
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    sendAppNotice(window, 'info', `正在收录：${capture.title}`)
  }
  try {
    const book = await importUrlBook(capture.url, app.getPath('userData'))
    const first = getChapters(book.id).find((chapter) => !chapter.hidden) ?? null
    if (capture.selection && first) {
      createNote({
        bookId: book.id,
        chapterId: first.id,
        kind: 'highlight',
        title: capture.title,
        content: capture.selection,
        quote: capture.selection,
      })
    }
    deliverDeepLink(
      {
        bookId: book.id,
        chapterId: first?.id ?? null,
        quote: capture.selection,
      },
      window,
    )
    sendAppNotice(
      window,
      'info',
      `已收录《${book.title}》${capture.selection ? '，选中段落已存为高亮' : ''}`,
    )
  } catch (error) {
    logError('web-capture', error)
    sendAppNotice(
      window,
      'error',
      `网页收录失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 把排队中的收录请求按顺序投递出去。
 * 原来只在 `app.whenReady()` 里消费一次：macOS 关掉所有窗口再 `activate → createWindow()`
 * 之后新入队的请求永远送不出去。现在窗口每次加载完成都会补一次 flush。
 */
function flushPendingCaptures(): void {
  if (!app.isReady() || !mainWindow || mainWindow.isDestroyed()) return
  while (pendingCaptures.length > 0) {
    const capture = pendingCaptures.shift()
    if (capture) void deliverCapture(capture)
  }
}

/** 暂存待处理的网页抓取任务并尝试刷新。 */
function queueCapture(capture: CaptureLinkTarget): void {
  pendingCaptures.push(capture)
  flushPendingCaptures()
}

app.on('open-url', (event, url) => {
  const capture = parseCaptureLink(url)
  if (capture) {
    event.preventDefault()
    queueCapture(capture)
    return
  }
  const target = parseDeepLink(url)
  if (!target) return
  event.preventDefault()
  deliverDeepLink(target)
})

// 主进程兜底：未捕获异常、未处理的 Promise 和渲染进程崩溃都要落盘，
// 否则用户只能报“白屏了”，诊断包里什么也看不到。
process.on('uncaughtException', async (error) => {
  logError('main:uncaughtException', error)
  // 未捕获异常后继续跑等于带着未知状态写用户数据；记完日志就退出，让下次启动走正常恢复。
  try {
    await dialog.showErrorBox(
      '页边遇到错误',
      ['主进程发生了未处理的错误，应用将退出。', '', error instanceof Error ? error.message : String(error), '', '日志已写入数据目录的 logs/ 文件夹。'].join('\n'),
    )
  } catch {
    // 对话框本身失败时至少保证日志和退出。
  }
  app.quit()
})
process.on('unhandledRejection', (reason) => {
  logError('main:unhandledRejection', reason)
})
/** 无人值守运行（截图、冒烟、真实模型 e2e/eval、THINREAD_HEADLESS）不能弹阻塞式对话框。 */
function isHeadlessRun(): boolean {
  return (
    process.env.THINREAD_HEADLESS === '1' ||
    Boolean(screenshotPath) ||
    dumpDom ||
    isSmoke ||
    isRealE2e ||
    isRealNotesE2e ||
    isRealEval ||
    isRealBookEval
  )
}

/** 渲染进程崩溃后最多自动重载两次，且每次重载之间要有间隔，避免崩溃循环把进程拖死。 */
const RENDERER_RELOAD_LIMIT = 2
const RENDERER_RELOAD_WINDOW_MS = 5 * 60 * 1000
let rendererReloads = 0
let lastRendererReloadAt = 0

app.on('render-process-gone', async (_event, contents, details) => {
  logError('main:render-process-gone', new Error(`渲染进程退出：${details.reason}`), {
    reason: details.reason,
    exitCode: details.exitCode,
  })
  // 只落日志的话，crash / killed / OOM 之后窗口会永久白屏，用户只能自己重启。
  const now = Date.now()
  if (now - lastRendererReloadAt > RENDERER_RELOAD_WINDOW_MS) rendererReloads = 0
  if (rendererReloads < RENDERER_RELOAD_LIMIT && !contents.isDestroyed()) {
    rendererReloads += 1
    lastRendererReloadAt = now
    logWarn('main:render-process-gone', `渲染进程已自动重载（第 ${rendererReloads} 次）`)
    try {
      contents.reload()
      return
    } catch (error) {
      logError('main:render-process-gone', error)
    }
  }
  // 无人值守运行（截图/冒烟/e2e）不能弹阻塞式对话框，否则脚本会一直挂住。
  if (isHeadlessRun()) return
  try {
    await dialog.showErrorBox('页边渲染进程异常', '界面已多次异常退出，请重启应用。诊断信息已写入 logs/ 文件夹。')
  } catch {
    // 对话框失败时日志已经落盘。
  }
})
app.on('child-process-gone', (_event, details) => {
  logWarn('main:child-process-gone', `子进程退出：${details.type} / ${details.reason}`)
})


// 真实模型评测可以录制/回放网络响应；未设置环境变量时不改变任何行为。
if (process.env.THINREAD_AI_REPLAY_DIR || process.env.THINREAD_AI_RECORD_DIR) {
  installFetchReplay({
    replayDir: process.env.THINREAD_AI_REPLAY_DIR || undefined,
    recordDir: process.env.THINREAD_AI_RECORD_DIR || undefined,
  })
}

const isSmoke = process.argv.includes('--smoke-test')
const isRealE2e = process.argv.includes('--e2e-real')
const isRealNotesE2e = process.argv.includes('--e2e-real-notes')
const isRealEval = process.argv.includes('--eval-real')
const bookEvalArg = process.argv.find((arg) => arg.startsWith('--eval-real-book'))
const isRealBookEval = Boolean(bookEvalArg)
const isSeed = process.argv.includes('--seed-demo')
const openFirst = process.argv.includes('--open-first')
const dumpDom = process.argv.includes('--dump-dom')
const dataDirArg = process.argv.find((arg) => arg.startsWith('--data-dir='))
if (dataDirArg) app.setPath('userData', dataDirArg.slice('--data-dir='.length))
const execFileArg = process.argv.find((arg) => arg.startsWith('--exec-file='))
const importArg = process.argv.find((arg) => arg.startsWith('--import='))
const writeSampleArg = process.argv.find((arg) => arg.startsWith('--write-sample='))
const writeDiagnosticsArg = process.argv.find((arg) => arg.startsWith('--write-diagnostics='))
const windowSizeArg = process.argv.find((arg) => arg.startsWith('--window-size='))
const captureSizeArg = process.argv.find((arg) => arg.startsWith('--capture-size='))
const screenshotArg = process.argv.find((arg) => arg.startsWith('--screenshot='))
const screenshotPath = screenshotArg ? screenshotArg.slice('--screenshot='.length) : null

/**
 * 一次性 CLI 模式：跑完就退出、不需要常驻窗口。这些模式即使已经有窗口在跑也必须真的执行
 * （否则脚本既不打 PASSED 也不打 FAILED，以退出码 0 结束，调用方无法分辨「跑过了」还是「根本没跑」）。
 * `--seed-demo` 不在此列：它要给已有窗口准备数据，参与单实例锁。
 */
const cliRun =
  Boolean(writeSampleArg) ||
  Boolean(writeDiagnosticsArg) ||
  Boolean(importArg) ||
  Boolean(screenshotArg) ||
  Boolean(execFileArg) ||
  openFirst ||
  dumpDom ||
  isSmoke ||
  isRealE2e ||
  isRealNotesE2e ||
  isRealEval ||
  isRealBookEval

/**
 * 同一个数据目录只允许一个实例写入，否则两个进程会各自持有 SQLite 连接。
 * 一次性 CLI 与 --data-dir 隔离运行不参与锁，避免互相抢。
 */
const isolatedRun = Boolean(dataDirArg) || cliRun
const hasSingleInstanceLock = isolatedRun ? true : app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) app.quit()

app.on('second-instance', (_event, argv) => {
  const url = argv.find((arg) => arg.startsWith('thinread://'))
  const capture = url ? parseCaptureLink(url) : null
  if (capture) queueCapture(capture)
  const target = !capture && url ? parseDeepLink(url) : null
  if (target) deliverDeepLink(target)
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
})

/** 首次启动时写入演示书籍数据。 */
async function seedDemoLibrary(): Promise<void> {
  if (listBooks().length > 0) return
  const parsed = parseEpub(sampleEpubBuffer(), 'sample.epub')
  const book = insertBook(
    { title: parsed.title, author: parsed.author, format: 'epub', filePath: '/tmp/sample.epub' },
    parsed.chapters,
  )
  const chapters = getChapters(book.id)
  const first = chapters[0]
  if (!first) return
  const chapter = getChapter(first.id)
  const result = await generateChapterNotes(
    {
      bookTitle: book.title,
      chapterTitle: chapter.title,
      chapterText: chapter.text,
      chapterHtml: chapter.html ?? '',
      config: { provider: 'demo', baseUrl: '', model: 'demo', apiKey: null },
      demo: true,
    },
    () => undefined,
    new AbortController().signal,
  )
  replaceAiNotes(chapter.id, result.notes)
  createNote({
    bookId: book.id,
    chapterId: chapter.id,
    kind: 'thought',
    title: '环境比意志更可靠',
    content:
      '这一章让我想到[[本章摘要]]里说的环境设计：与其反复下决心，不如先把手机放到另一个房间。下一步可以给自己做一张“注意力摩擦清单”。',
  })
  setProgress(book.id, chapter.id)
}

/** 确保窗口可见。 */
function ensureWindowVisible(window: BrowserWindow): void {
  // 定时器（启动后的延迟检查）可能在窗口已经关闭之后才跑；此处兜底避免
  // `Object has been destroyed` 变成主进程未捕获异常、把正常关窗变成一次「崩溃」。
  if (window.isDestroyed()) return
  const bounds = window.getBounds()
  const displays = screen.getAllDisplays()
  const fullyVisible = displays.some((display) => {
    const area = display.workArea
    return (
      bounds.x >= area.x &&
      bounds.y >= area.y &&
      bounds.x + bounds.width <= area.x + area.width &&
      bounds.y + bounds.height <= area.y + area.height
    )
  })
  if (fullyVisible) return
  // macOS 可能在显示器变化后恢复一个部分/完全在屏幕外的旧位置；夹回最近的主屏。
  const area = screen.getPrimaryDisplay().workArea
  const width = Math.min(bounds.width, area.width)
  const height = Math.min(bounds.height, area.height)
  window.setBounds({
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height,
  })
}

/** 创建窗口。 */
function createWindow(): void {
  const headless = process.env.THINREAD_HEADLESS === '1'
  const appRoot = app.getAppPath()
  const [windowWidth, windowHeight] = (() => {
    const raw = windowSizeArg?.slice('--window-size='.length) ?? ''
    const match = /^(\d{3,5})x(\d{3,5})$/.exec(raw)
    return match ? [Number(match[1]), Number(match[2])] : [1440, 900]
  })()
  const window = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    enableLargerThanScreen: true,
    backgroundColor: '#f6f6f4',
    title: '页边',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 18 },
    webPreferences: {
      preload: path.join(appRoot, 'dist-electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !headless,
    },
  })
  mainWindow = window
  // --exec-file 冒烟脚本的进度日志转发到终端；只放行 [ui-smoke] 前缀，避免污染常规日志。
  if (execFileArg) {
    window.webContents.on('console-message', (details, _level, legacyMessage) => {
      const text =
        typeof (details as { message?: unknown } | null)?.message === 'string'
          ? ((details as { message: string }).message)
          : typeof legacyMessage === 'string'
            ? legacyMessage
            : ''
      if (text.startsWith('[ui-smoke]')) console.log(text)
    })
  }

  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (devUrl) {
    void window.loadURL(devUrl)
  } else {
    void window.loadFile(path.join(appRoot, 'dist', 'index.html'))
  }

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // 正文内容全部来自外部导入（EPUB/PDF/网页/微信读书），不可信；放行任意 file:// 等于
  // 允许导航到 %USERPROFILE%\.ssh 这类本机路径，白名单要收敛到应用自身目录。
  const appFileUrl = `${pathToFileURL(appRoot).toString().replace(/\/$/, '')}/`
  window.webContents.on('will-navigate', (event, url) => {
    const internal =
      (devUrl && url.startsWith(devUrl)) || url.startsWith(appFileUrl) || url === 'about:blank'
    if (internal) return
    event.preventDefault()
    if (/^https?:/i.test(url)) void shell.openExternal(url)
  })

  window.once('ready-to-show', () => {
    if (headless) return
    ensureWindowVisible(window)
    window.show()
    window.focus()
    window.moveTop()
    app.focus({ steal: true })
    // 窗口可能在 show() 后立刻被关掉（红点 / Cmd+W / 自动化脚本），定时器必须在 closed 里清掉。
    let initialVisibilityTimer: NodeJS.Timeout | null = setTimeout(() => ensureWindowVisible(window), 350)
    let visibilityTimer: NodeJS.Timeout | null = null
    /** 调度可见性检查。 */
    const scheduleVisibilityCheck = (): void => {
      if (visibilityTimer) clearTimeout(visibilityTimer)
      visibilityTimer = setTimeout(() => ensureWindowVisible(window), 260)
    }
    window.on('focus', scheduleVisibilityCheck)
    window.on('show', scheduleVisibilityCheck)
    window.on('move', scheduleVisibilityCheck)
    window.on('resize', scheduleVisibilityCheck)
    // macOS 有时会在 show 之后过一会儿才恢复旧 frame；启动后的几秒内再兜底检查。
    let checks = 0
    const startupVisibilityInterval = setInterval(() => {
      ensureWindowVisible(window)
      checks++
      if (checks >= 12) clearInterval(startupVisibilityInterval)
    }, 500)
    window.on('closed', () => {
      clearInterval(startupVisibilityInterval)
      if (visibilityTimer) clearTimeout(visibilityTimer)
      if (initialVisibilityTimer) {
        clearTimeout(initialVisibilityTimer)
        initialVisibilityTimer = null
      }
    })
  })

  // `did-finish-load` 时子框架/懒加载资源可能仍在加载，`deliverDeepLink` 会推迟；
  // 单页应用之后不再触发 `did-finish-load`，所以这里必须有第二个投递时机。
  window.webContents.on('did-stop-loading', () => {
    if (pendingDeepLink) deliverDeepLink(pendingDeepLink, window)
    flushPendingCaptures()
  })

  window.webContents.on('did-finish-load', () => {
    if (pendingDeepLink) deliverDeepLink(pendingDeepLink, window)
    if (!screenshotPath && !dumpDom) return
    setTimeout(() => {
      void (async () => {
        let failed = false
        let debuggerAttached = false
        const captureSize = (() => {
          const match = /^(\d{3,5})x(\d{3,5})$/.exec(captureSizeArg?.slice('--capture-size='.length) ?? '')
          return match ? { width: Number(match[1]), height: Number(match[2]) } : null
        })()
        try {
          if (captureSize) {
            const dbg = window.webContents.debugger
            if (!dbg.isAttached()) dbg.attach('1.3')
            debuggerAttached = true
            await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
              width: captureSize.width,
              height: captureSize.height,
              deviceScaleFactor: 1,
              mobile: false,
            })
            await new Promise((resolve) => setTimeout(resolve, 300))
          }
          if (openFirst) {
            await window.webContents.executeJavaScript("document.querySelector('.book-card')?.click()")
            await new Promise((resolve) => setTimeout(resolve, 2600))
          }
          if (execFileArg && !app.isPackaged && !execRan) {
            execRan = true
            const code = fs.readFileSync(execFileArg.slice('--exec-file='.length), 'utf8')
            const result = await window.webContents.executeJavaScript(code)
            console.log(`[exec] ${JSON.stringify(result)}`)
            await new Promise((resolve) => setTimeout(resolve, 800))
          }
          if (dumpDom) {
            const info = await window.webContents.executeJavaScript(
              `JSON.stringify({
                title: document.title,
                notes: document.querySelectorAll('.note-card').length,
                streaming: document.querySelectorAll('.streaming-card').length,
                empty: document.querySelectorAll('.notes-empty').length,
                chapters: document.querySelectorAll('.chapter-item').length,
                related: document.querySelectorAll('.related-card').length,
                backlinks: document.querySelectorAll('.backlink').length,
                text: document.body.innerText,
              })`,
            )
            console.log(`[dom] ${info}`)
          }
          if (!screenshotPath) return
          fs.mkdirSync(path.dirname(screenshotPath), { recursive: true })
          if (captureSize) {
            const result = await window.webContents.debugger.sendCommand('Page.captureScreenshot', {
              format: 'png',
              clip: { x: 0, y: 0, width: captureSize.width, height: captureSize.height, scale: 1 },
              captureBeyondViewport: true,
            }) as { data: string }
            fs.writeFileSync(screenshotPath, Buffer.from(result.data, 'base64'))
          } else {
            const image = await window.webContents.capturePage()
            fs.writeFileSync(screenshotPath, image.toPNG())
          }
          console.log(`[screenshot] ${screenshotPath}`)
          failed = false
        } catch (error) {
          console.error('[screenshot] failed', error)
          failed = true
        } finally {
          if (debuggerAttached) {
            try {
              await window.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride')
              window.webContents.debugger.detach()
            } catch {
              // debugger 可能已随页面关闭。
            }
          }
          if (failed) app.exit(1)
          else app.quit()
        }
      })()
    }, 1100)
  })

  window.on('closed', () => {
    mainWindow = null
  })
}

/**
 * macOS 的自动更新由 Squirrel 安装，要求应用带有效的 Developer ID 签名。
 * 当前发布产物是 ad-hoc 签名：开启后只会在后台下载几百 MB 再静默失败。
 * 签名流程接通后把默认值改成 true；需要临时验证时用 THINREAD_UPDATER=1 启动。
 */
const updaterEnabled = process.env.THINREAD_UPDATER === '1'

/** 配置并启动应用自动更新检查。 */
function setupAutoUpdater(): void {
  if (!app.isPackaged || !updaterEnabled) return
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath
  if (!resources || !fs.existsSync(path.join(resources, 'app-update.yml'))) return
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('error', (error) => {
    console.warn('[update] check failed', error instanceof Error ? error.message : error)
  })
  setTimeout(() => {
    void autoUpdater.checkForUpdatesAndNotify().catch((error: unknown) => {
      console.warn('[update] check failed', error instanceof Error ? error.message : error)
    })
  }, 8000).unref()
}

/**
 * 把清理、每日备份和索引预热放到窗口显示之后。
 * 这些任务都可能读写大量文件或 SQLite，放在 createWindow 之前会直接拖慢首屏。
 */
function scheduleStartupMaintenance(dataDir: string): void {
  let started = false
  /** 运行维护。 */
  const runMaintenance = (): void => {
    if (started) return
    started = true
    // prune + wal_checkpoint(TRUNCATE) 都是同步 SQLite 操作：挂在窗口事件回调里
    // 直接跑会拖住 ready-to-show / did-finish-load 本身，setImmediate 让首帧先画完。
    setImmediate(() => {
      try {
        const trashRoot = path.resolve(dataDir, 'trash', 'books')
        for (const relative of pruneBookTrash()) {
          const target = path.resolve(dataDir, relative)
          if (!target.startsWith(`${trashRoot}${path.sep}`)) {
            // 越界路径（数据库里的旧相对路径、被改过的记录）原来直接静默跳过，
            // 于是条目被认领了却没删掉，「回收站清不掉」无从排查。
            logWarn('startup', '跳过非法的回收站路径', { relative })
            continue
          }
          // 回收站里可能是整本 PDF/图片资源目录，同步递归删除会把主进程卡住数秒。
          void fs.promises.rm(target, { recursive: true, force: true }).catch((error: unknown) => {
            logWarn('startup', '删除回收站书籍目录失败', {
              relative,
              message: error instanceof Error ? error.message : String(error),
            })
          })
        }
        pruneNoteTrash()
        pruneChapterTrash()
        pruneDeletedContent()
        void optimizeDatabase()
        if (listBooks().length > 0) ensureDailyBackup(dataDir)
      } catch (error) {
        logWarn('startup', '启动维护失败', {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    })
  }
  // 首帧之前不碰重 IO：ready-to-show / did-finish-load 先到者触发一次；
  // 页面加载失败时两个事件可能都不来，30 秒兜底保证维护任务最终会跑。
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null
  if (win && win.webContents.isLoading()) {
    win.once('ready-to-show', runMaintenance)
    win.webContents.once('did-finish-load', runMaintenance)
  } else {
    runMaintenance()
  }
  setTimeout(runMaintenance, 30_000).unref()

  setInterval(() => {
    try {
      if (listBooks().length > 0) ensureDailyBackup(dataDir)
    } catch {
      // 备份失败不打断使用。
    }
  }, 6 * 60 * 60 * 1000).unref()

  // 窗口已经可见后再预热全文索引；第一次搜索仍会按需构建。
  setTimeout(() => void warmSearchIndex(), 3_000).unref()
  setTimeout(() => void runWebDavStartupTasks(dataDir), 8_000).unref()
}

/**
 * 无头模式统一收尾。
 *
 * `app.exit()` 等价于 `process.exit()`，会跳过 finally，所以必须先跑清理、再退出：
 * 否则每次 --smoke-test / --e2e-real 都会在 os.tmpdir() 里漏一个临时数据目录，
 * 真实数据目录的那几个模式还会留下没 checkpoint 的 -wal/-shm。
 */
async function runIsolated(
  name: string,
  run: () => Promise<void> | void,
  cleanup?: () => void,
): Promise<void> {
  let exitCode = 0
  try {
    await run()
    console.log(`[${name}] PASSED`)
  } catch (error) {
    console.error(`[${name}] FAILED`, error)
    exitCode = 1
  } finally {
    try {
      cleanup?.()
    } catch (error) {
      console.error(`[${name}] CLEANUP FAILED`, error)
    }
  }
  app.exit(exitCode)
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) {
    // 一次性 CLI 模式已在 isolatedRun 里排除，走到这里只会是「用户又启动了一个窗口」。
    // 不再静默 return：给出可解释的一行信息与固定退出码，脚本/自动化能看出是被单实例挡掉的。
    console.error('[single-instance] 已有页边实例在运行，本次启动已退出。')
    app.exit(2)
    return
  }
  if (writeSampleArg) {
    let exitCode = 0
    try {
      const target = writeSampleArg.slice('--write-sample='.length)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, sampleEpubBuffer())
      console.log(`[sample] ${target}`)
    } catch (error) {
      console.error('[sample] FAILED', error)
      exitCode = 1
    }
    app.exit(exitCode)
    return
  }

  if (isSmoke) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-smoke-'))
    await runIsolated(
      'smoke',
      async () => {
        initDatabase(tempDir)
        initSettings(tempDir)
        await runSmokeTest()
      },
      () => {
        closeDatabase()
        fs.rmSync(tempDir, { recursive: true, force: true })
      },
    )
    return
  }

  const dataDir = app.getPath('userData')
  if (isRealNotesE2e) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-e2e-notes-'))
    await runIsolated(
      'e2e-real-notes',
      async () => {
        initDatabase(tempDir)
        initSettings(dataDir)
        await runRealNotesE2e()
      },
      () => {
        closeDatabase()
        fs.rmSync(tempDir, { recursive: true, force: true })
      },
    )
    return
  }

  if (isRealBookEval) {
    const limit = Number(bookEvalArg?.split('=')[1] ?? 5) || 5
    await runIsolated(
      'eval-real-book',
      async () => {
        initDatabase(dataDir)
        initSettings(dataDir)
        initAiTrace(dataDir)
        initTtsCache(dataDir)
        // 输出目录由调用方注入（userData/eval），不再依赖不可靠的 process.cwd()。
        await runRealBookEval(limit, process.env.THINREAD_EVAL_CHAPTER, path.join(dataDir, 'eval'))
      },
      () => closeDatabase(),
    )
    return
  }

  if (isRealE2e) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-e2e-real-'))
    await runIsolated(
      'e2e-real',
      async () => {
        initDatabase(tempDir)
        initSettings(dataDir)
        await runRealE2e()
      },
      () => {
        closeDatabase()
        fs.rmSync(tempDir, { recursive: true, force: true })
      },
    )
    return
  }

  if (isRealEval) {
    await runIsolated('eval-real', async () => {
      initSettings(dataDir)
      await runRealEval(dataDir)
    })
    return
  }

  initLogger(dataDir)
  logInfo('app', '启动', {
    version: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
  })
  // 上次恢复备份如果崩在中途，先把旧数据搬回来再打开数据库。
  recoverInterruptedRestore(dataDir)
  try {
    initDatabase(dataDir)
  } catch (error) {
    const recovery = recoverCorruptDatabase(dataDir)
    if (!recovery.recovered) throw error
    logWarn('db', '数据库损坏，已从最近备份恢复', recovery)
    initDatabase(dataDir)
  }
  initSettings(dataDir)
  initAiTrace(dataDir)
  initTtsCache(dataDir)
  initSearchIndex(dataDir)
  markRunningOcrJobsInterrupted()
  void pruneNotesCache(path.join(dataDir, 'notes-cache')).catch(() => undefined)

  // 无头导出诊断包：用于自动化验证，也方便在打不开窗口时让用户取日志。
  if (writeDiagnosticsArg) {
    let exitCode = 0
    try {
      const target = writeDiagnosticsArg.slice('--write-diagnostics='.length)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, buildDiagnosticsArchive(dataDir))
      console.log(`[diagnostics] ${target}`)
    } catch (error) {
      logError('diagnostics', error)
      console.error('[diagnostics] failed', error)
      exitCode = 1
    } finally {
      closeDatabase()
    }
    app.exit(exitCode)
    return
  }



  if (importArg) {
    let exitCode = 0
    try {
      const sourcePath = importArg.slice('--import='.length)
      if (process.argv.includes('--store')) {
        const book = await importBookFile(sourcePath, dataDir, {
          deepPdf: process.argv.includes('--deep-pdf'),
        })
        console.log(
          `[import] ${JSON.stringify({
            stored: true,
            id: book.id,
            title: book.title,
            chapters: book.chapterCount,
            hidden: book.hiddenChapterCount,
          })}`,
        )
      } else {
        const buffer = fs.readFileSync(sourcePath)
        const extension = path.extname(sourcePath).toLowerCase()
        const parsed =
          extension === '.epub'
            ? parseEpub(buffer, sourcePath)
            : extension === '.pdf'
              ? await (await import('./parsers/pdf.js')).parsePdf(buffer, sourcePath)
              : await parseMobi(buffer, sourcePath)
        console.log(
          `[import] ${JSON.stringify({
            title: parsed.title,
            author: parsed.author,
            chapters: parsed.chapters.length,
            firstTitle: parsed.chapters[0]?.title,
            firstChars: parsed.chapters[0]?.text.length,
          })}`,
        )
      }
    } catch (error) {
      console.error('[import] failed', error)
      exitCode = 1
    } finally {
      closeDatabase()
    }
    app.exit(exitCode)
    return
  }

  registerIpc(() => mainWindow, dataDir)
  if (isSeed) await seedDemoLibrary()
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient('thinread', process.execPath, [path.resolve(process.argv[1])])
  } else {
    app.setAsDefaultProtocolClient('thinread')
  }
  createWindow()
  logInfo('startup', '窗口已创建', { ms: Date.now() - startupAt })
  scheduleStartupMaintenance(dataDir)
  setupAutoUpdater()
  flushPendingCaptures()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}).catch(async (error: unknown) => {
  // 启动失败（迁移、数据库损坏、权限）以前是“进程活着但没有窗口”，用户完全无从下手。
  logError('startup', error)
  const dataDir = app.getPath('userData')
  await dialog.showErrorBox(
    '页边无法启动',
    [
      '启动时遇到错误，应用已退出。',
      '',
      error instanceof Error ? error.message : String(error),
      '',
      `数据目录：${dataDir}`,
      '如果数据库损坏，可以在设置或 backups/ 目录里用最近一次备份恢复。',
      '日志在 logs/ 目录，也可以把它发给开发者。',
    ].join('\n'),
  )
  app.exit(1)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// 退出前先取消在途 AI/导入，并给已排队的分批写入一个短窗口落完，再关库：
// 直接 closeDatabase() 会让半写的事务随进程一起没了。设置项本身是同步落盘的，无需额外 flush。
let quitDrained = false
app.on('before-quit', (event) => {
  if (quitDrained) return
  quitDrained = true
  event.preventDefault()
  void drainBeforeQuit(4_000)
    .catch(() => undefined)
    .finally(() => {
      closeDatabase()
      app.quit()
    })
})
