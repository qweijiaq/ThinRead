const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { app, BrowserWindow } = require('electron')

/**
 * 入参全部来自环境变量，缺一个就会在后面爆成与真实原因无关的错：
 * `fs.mkdirSync(undefined)` 是 `ERR_INVALID_ARG_TYPE`，`loadURL('undefined/iframe.html…')`
 * 是 `Invalid URL`，`SB_STORIES` 不是合法 JSON 时还会在 `app.whenReady()` 之前裸抛。
 * 这里统一校验并给出可操作的中文提示，退出码 2（和「截图失败」的 1 区分开）。
 */
function readEnv() {
  const problems = []
  const url = (process.env.SB_URL || '').trim().replace(/\/+$/, '')
  const out = (process.env.SB_OUT || '').trim()
  if (!url) {
    problems.push('缺少 SB_URL（Storybook 静态服务地址，例如 http://127.0.0.1:6100）')
  } else {
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        problems.push(`SB_URL 必须是 http(s) 地址，当前是 ${parsed.protocol}`)
      }
    } catch (error) {
      problems.push(`SB_URL 不是合法地址：${url}（${error instanceof Error ? error.message : String(error)}）`)
    }
  }
  if (!out) {
    problems.push('缺少 SB_OUT（截图输出目录的绝对路径）')
  } else if (!path.isAbsolute(out)) {
    problems.push(`SB_OUT 必须是绝对路径，当前是 ${out}`)
  }

  let stories = []
  const rawStories = (process.env.SB_STORIES || '').trim()
  if (!rawStories) {
    problems.push('缺少 SB_STORIES（story id 的 JSON 数组）')
  } else {
    let parsed
    try {
      parsed = JSON.parse(rawStories)
    } catch (error) {
      problems.push(`SB_STORIES 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
    }
    if (parsed !== undefined) {
      if (!Array.isArray(parsed)) {
        problems.push('SB_STORIES 必须是 story id 的 JSON 数组')
      } else if (parsed.length === 0) {
        // 空数组只会写出一份空 manifest，让下次 --check 误判「基线齐全」。
        problems.push('SB_STORIES 是空数组，没有可截图的 story')
      } else {
        const invalid = parsed.filter((item) => typeof item !== 'string' || item.trim().length === 0)
        if (invalid.length > 0) {
          problems.push(`SB_STORIES 里只能放非空字符串：${JSON.stringify(invalid.slice(0, 3))}`)
        } else {
          stories = parsed
        }
      }
    }
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(`[storybook-capture] ${problem}`)
    process.exit(2)
  }
  return { url, out, stories }
}

const { url, out, stories } = readEnv()

/**
 * story id 来自环境变量（外部可控），直接拼进 path 会被 ../ 穿越到输出目录之外。
 * 这里挡掉路径分隔符、`..` 与控制字符，并二次校验解析后的路径仍在 out 内。
 * 注意 id 里含中文（如「分享-sharecardpreview--quote-paper」），不能按 ASCII 白名单过滤。
 */
function storyFile(outDir, story) {
  if (typeof story !== 'string' || story.length === 0) {
    throw new Error(`[storybook-capture] 非法的 story id：${JSON.stringify(story)}`)
  }
  if (/[\\/]/.test(story) || story.includes('..') || /[\u0000-\u001f\u007f]/.test(story)) {
    throw new Error(`[storybook-capture] 非法的 story id：${JSON.stringify(story)}`)
  }
  const base = path.resolve(outDir)
  const file = path.resolve(base, `${story}.png`)
  if (path.dirname(file) !== base) {
    throw new Error(`[storybook-capture] story id 越出输出目录：${JSON.stringify(story)}`)
  }
  return file
}

/** 单条 story 的总体预算（加载 + 字体 + 稳定帧 + 截图）。可用 SB_STORY_TIMEOUT_MS 覆盖。 */
const STORY_TIMEOUT_MS = Number(process.env.SB_STORY_TIMEOUT_MS) > 0 ? Number(process.env.SB_STORY_TIMEOUT_MS) : 20000
/**
 * 字体就绪之后的稳定帧余量。
 * 原实现是「loadURL 之后直接等 1400ms」：`did-finish-load` 只代表 HTML 到齐，此时 React 首帧、
 * 异步数据、Web Font 往往还没就绪，慢机器会截到未渲染完的空白帧，快机器则白等 1.4s×N。
 * 现在改为「内容探针 + `document.fonts.ready` 确认之后再等这一小段」，只用来兜最后一帧提交。
 */
const SETTLE_MS = 250

/**
 * 渲染进程探针：确认页面**真的渲染出了 story**。
 * 关键点：静态服务对缺失文件返回 404 + 空 body，`loadURL` 依然 resolve，
 * 旧实现会把一张空白页当成基线写盘，像素比对从此永远「一致」（静默失效）。
 * 空 body 时 `document.body.children.length === 0`，据此把「404 空响应」和「正常 story」区分开。
 */
const READY_PROBE = `(async () => {
  const withDeadline = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))])
  if (document.fonts && document.fonts.ready) {
    try { await withDeadline(document.fonts.ready, 3000) } catch (error) {}
  }
  const body = document.body
  if (!body) return { ok: false, reason: '页面没有 body（静态服务返回了空响应？）' }
  const hasDom = body.children.length > 0
  const hasText = String(body.textContent || '').trim().length > 0
  if (hasDom || hasText) return { ok: true }
  return { ok: false, reason: '页面渲染为空（story id 不存在，或构建产物改名导致 iframe.html 404）' }
})()`

/** 给任意 await 加硬上限：页面卡住时变成「这一条失败」，而不是整个进程挂死。 */
function withTimeout(promise, ms, label) {
  let timer = null
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/** 截图一条 story，成功返回 PNG buffer；任何一步失败都抛错，由调用方收集。 */
async function captureOne(window, story, file) {
  const pageUrl = `${url}/iframe.html?id=${encodeURIComponent(story)}&viewMode=story`
  await withTimeout(window.loadURL(pageUrl), STORY_TIMEOUT_MS, `加载 ${story}`)
  const ready = await withTimeout(
    window.webContents.executeJavaScript(READY_PROBE, true),
    STORY_TIMEOUT_MS,
    `等待 ${story} 渲染`,
  )
  if (!ready || !ready.ok) throw new Error((ready && ready.reason) || '渲染未就绪')
  // 稳定帧余量放在主进程等待：隐藏窗口里 rAF 不触发、setTimeout 会被节流，页面内等不可靠。
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
  const image = await withTimeout(window.webContents.capturePage(), STORY_TIMEOUT_MS, `截图 ${story}`)
  const buffer = image.toPNG()
  fs.writeFileSync(file, buffer)
  return buffer
}

async function main() {
  const window = new BrowserWindow({
    width: 1440,
    height: 1000,
    useContentSize: true,
    enableLargerThanScreen: true,
    show: false,
    backgroundColor: '#f4efe5',
    webPreferences: { offscreen: false },
  })
  window.setContentSize(1440, 1000)
  const files = stories.map((story) => [story, storyFile(out, story)])
  fs.mkdirSync(out, { recursive: true })
  // 无原型对象：`manifest['__proto__'] = hash` 在普通对象字面量上会走原型 setter 而不是写入键，
  // 基线哈希因此静默丢失。story id 来自外部（SB_STORIES），必须挡掉这个可能。
  const manifest = Object.create(null)
  /** @type {Array<[string, Error]>} */
  const failures = []

  // 整体兜底：服务器无响应时 loadURL 可能长时间不 resolve 也不 reject，
  // 没有这道闸，父脚本 capture-storybook.mjs 的 `child.once('exit')` 会永远等下去（CI 挂死）。
  const watchdogMs = Math.max(60_000, files.length * STORY_TIMEOUT_MS * 3)
  const watchdog = setTimeout(() => {
    console.error(`[storybook-capture] 整体超时（${watchdogMs}ms）已放弃，请检查 Storybook 服务 ${url}`)
    app.exit(3)
  }, watchdogMs)

  try {
    for (const [story, file] of files) {
      // 逐条隔离：单条 404 / 超时 / 写盘失败不能中断后面的 story，
      // 否则第 32 行（原实现）的 manifest 永远不落盘，目录里只剩「有 PNG 无 manifest」的不一致状态。
      try {
        const buffer = await captureOne(window, story, file)
        manifest[story] = crypto.createHash('sha256').update(buffer).digest('hex')
        console.log(`[storybook-capture] ${story} ${buffer.length}`)
      } catch (error) {
        failures.push([story, error])
        const message = error instanceof Error ? error.message : String(error)
        console.error(`[storybook-capture] 截图失败 ${story}：${message}`)
        // 删掉上一次留下的同名旧图，保持「磁盘上的 PNG 集合 == manifest 的键集合」，
        // 否则旧 PNG 配新 manifest，后续 --check 的哈希与文件不再对应。
        try {
          fs.rmSync(file, { force: true })
        } catch (cleanupError) {
          console.error(
            `[storybook-capture] 清理旧图失败 ${file}：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
          )
        }
      }
    }
  } finally {
    clearTimeout(watchdog)
    // 无论成败都落盘：只写成功项，manifest 与磁盘内容始终自洽。
    try {
      fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[storybook-capture] manifest.json 写入失败（${out}）：${message}`)
      failures.push(['manifest.json', error instanceof Error ? error : new Error(message)])
    }
    // 正常收尾时关窗口会触发 window-all-closed；先置位，避免被当成「意外关闭」改写退出码。
    finishing = true
    window.destroy()
  }

  const done = Object.keys(manifest).length
  if (failures.length > 0) {
    console.error(`[storybook-capture] ${failures.length} 条失败 / 共 ${files.length} 条：`)
    for (const [story, error] of failures) {
      console.error(`  - ${story}：${error instanceof Error ? error.message : String(error)}`)
    }
    console.error(`[storybook-capture] 已成功写入 ${done} 条，输出目录 ${out}，服务地址 ${url}`)
    app.exit(1)
    return
  }
  console.log(`[storybook-capture] ${done} 条截图完成，manifest 已写入 ${out}`)
  app.exit(0)
}

/** 正常收尾时置位，用来区分「我们自己关的窗口」和「渲染进程崩溃导致的意外关闭」。 */
let finishing = false

// 窗口被渲染进程崩溃等原因关掉后，Electron 在 macOS 上默认不退出进程 → 同样挂死。
app.on('window-all-closed', () => {
  if (finishing) return
  console.error('[storybook-capture] 截图窗口被意外关闭，提前退出')
  app.exit(4)
})

app.whenReady().then(() => main()).catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[storybook-capture] 未捕获错误（服务 ${url}，输出 ${out}）：${message}`)
  if (error instanceof Error && error.stack) console.error(error.stack)
  app.exit(1)
})
