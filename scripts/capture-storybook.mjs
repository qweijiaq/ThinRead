import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'

import { createCanvas, loadImage } from '@napi-rs/canvas'
import electronPath from 'electron'

import { electronEnv } from './electron-env.mjs'
import pixelmatch from 'pixelmatch'

const ROOT = process.cwd()
const STATIC = path.join(ROOT, 'storybook-static')
const OUT = path.join(ROOT, 'storybook-screenshots')
const CURRENT = path.join(ROOT, 'storybook-screenshots-current')
const STORIES = [
  '分享-sharecardpreview--quote-paper',
  '分享-sharecardpreview--quote-ink',
  '分享-sharecardpreview--knowledge-ink',
  '分享-sharecardpreview--all-templates',
  '分享-sharecardpreview--all-templates-ink',
  '分享-sharecardpreview--condensed-paper',
  '分享-sharecardpreview--book-paper',
  '分享-sharecardpreview--book-ink',
  '分享-sharedialog--deck',
  '阅读-reader--folio-serif',
  '阅读-reader--warm-serif',
  '书架-library--shelf',
  '书架-library--warm-shelf',
  '笔记-notecard--point-with-quote',
  '地图-knowledgemap--default',
  '地图-labrelationgraph--default',
  '小红书-xhscarouseldialog--default',
  '小红书-xhspagepreview--all-pages',
  '小红书-xhspagepreview--all-pages-ink',
  '听读-listenpanel--qwen',
]
const CHECK = process.argv.includes('--check')
// 允许字体抗锯齿和渲染器差异；结构性布局变化仍会明显超过这个比例。
const MAX_DIFF_RATIO = 0.02
const PIXEL_TOLERANCE = 16

async function comparePng(baselineFile, currentFile) {
  const [baseline, current] = await Promise.all([
    loadImage(await fsp.readFile(baselineFile)),
    loadImage(await fsp.readFile(currentFile)),
  ])
  if (baseline.width !== current.width || baseline.height !== current.height) {
    return { ratio: 1, maxDelta: 255, sizeChanged: true }
  }
  const draw = (image) => {
    const canvas = createCanvas(image.width, image.height)
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return context.getImageData(0, 0, image.width, image.height).data
  }
  const before = draw(baseline)
  const after = draw(current)
  let maxDelta = 0
  for (let index = 0; index < before.length; index += 4) {
    const delta = Math.max(
      Math.abs(before[index] - after[index]),
      Math.abs(before[index + 1] - after[index + 1]),
      Math.abs(before[index + 2] - after[index + 2]),
    )
    if (delta > maxDelta) maxDelta = delta
  }
  const changed = pixelmatch(before, after, null, baseline.width, baseline.height, {
    threshold: PIXEL_TOLERANCE / 255,
    includeAA: false,
  })
  return { ratio: changed / (baseline.width * baseline.height), maxDelta, sizeChanged: false }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
}

if (!fs.existsSync(path.join(STATIC, 'index.json'))) {
  console.error('找不到 storybook-static，请先运行 pnpm build-storybook。')
  process.exit(1)
}

// 软链接校验要拿真实路径比较（statics 目录本身可能经过符号链接，如 /tmp → /private/tmp）。
const STATIC_REAL = await fsp.realpath(STATIC).catch(() => STATIC)

/**
 * 判断 target 是否真的落在 dir 内。
 * 不能用 `file.startsWith(STATIC)` 做字符串前缀比较：`storybook-static-backup/` 这类
 * 兄弟目录同样以 storybook-static 开头，`/../storybook-static-backup/x` 会被放行。
 */
function isInside(dir, target) {
  const relative = path.relative(dir, target)
  if (relative === '') return true
  if (path.isAbsolute(relative)) return false
  return relative !== '..' && !relative.startsWith(`..${path.sep}`)
}

const server = http.createServer(async (request, response) => {
  // handler 是 async 的：非法百分号编码（`%zz`、结尾 `%`）会让 decodeURIComponent 抛 URIError，
  // 畸形的 request.url 会让 new URL 抛错，异常会变成未处理 rejection 直接杀掉整个截图流程。
  // 单个坏请求只该得到 400，不该中断脚本。
  try {
    const pathname = decodeURIComponent(new URL(request.url || '/', 'http://127.0.0.1').pathname)
    const file = path.resolve(STATIC, `.${pathname}`)
    if (!isInside(STATIC, file)) {
      response.writeHead(403)
      response.end()
      return
    }
    // 目录内的软链接可以指向任意位置，解析真实路径后再判一次。
    const realFile = await fsp.realpath(file).catch(() => null)
    if (!realFile) {
      response.writeHead(404)
      response.end()
      return
    }
    if (!isInside(STATIC_REAL, realFile)) {
      response.writeHead(403)
      response.end()
      return
    }
    const body = await fsp.readFile(realFile).catch(() => null)
    if (!body) {
      response.writeHead(404)
      response.end()
      return
    }
    response.writeHead(200, { 'Content-Type': MIME[path.extname(realFile)] || 'application/octet-stream' })
    response.end(body)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!response.headersSent) response.writeHead(400)
    response.end()
    console.warn(`[storybook-capture] 无法解析的静态请求 ${request.url}：${message}`)
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0
const url = `http://127.0.0.1:${port}`

const outputDir = CHECK ? CURRENT : OUT
if (CHECK) {
  const missing = STORIES.filter((story) => !fs.existsSync(path.join(OUT, `${story}.png`)))
  if (missing.length > 0) {
    console.error('[storybook-capture] 缺少截图基线，请先运行 pnpm capture:storybook。')
    for (const story of missing) console.error(`  缺失：${story}`)
    process.exit(1)
  }
  await fsp.rm(CURRENT, { recursive: true, force: true })
}

const child = spawn(electronPath, ['--force-device-scale-factor=1', path.join(ROOT, 'scripts', 'storybook-capture-main.cjs')], {
  cwd: ROOT,
  env: electronEnv({ SB_URL: url, SB_OUT: outputDir, SB_STORIES: JSON.stringify(STORIES) }),
  stdio: 'inherit',
})
// spawn 失败（electron 二进制缺失、权限、electronPath 为 undefined）只会发 'error'，不会有 'exit'：
// 只监听 exit 会让这个 Promise 永远 pending，脚本连同 HTTP 服务器一起挂住，CI 里表现为超时。
const code = await new Promise((resolve) => {
  child.once('error', (error) => {
    console.error(`[storybook-capture] 启动 Electron 失败：${error.message}`)
    resolve(1)
  })
  child.once('exit', (exitCode, signal) => {
    if (signal) console.error(`[storybook-capture] 截图进程被信号 ${signal} 终止（可能是内存不足）`)
    resolve(exitCode ?? 1)
  })
})
server.close()
if (code !== 0) process.exit(code)

if (CHECK) {
  let changed = 0
  for (const story of STORIES) {
    // 按 story 粒度兜住异常：子进程返回 0 但某个 story 没截图（加载失败被跳过）、
    // 或者 PNG 损坏时，readFile/loadImage 抛出的异常不能变成顶层未捕获 rejection，
    // 至少要知道是哪一张出问题。
    try {
      const result = await comparePng(path.join(OUT, `${story}.png`), path.join(CURRENT, `${story}.png`))
      if (result.sizeChanged || result.ratio > MAX_DIFF_RATIO) {
        console.error(
          `[storybook-capture] changed: ${story} (${(result.ratio * 100).toFixed(2)}% 像素不同，最大色差 ${result.maxDelta})`,
        )
        changed++
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[storybook-capture] failed: ${story} 无法比对（${message}）；请确认本次截图是否生成。`)
      changed++
    }
  }
  if (changed > 0) {
    console.error(`[storybook-capture] ${changed} 张截图超出差异阈值或缺失；本次截图保留在 ${CURRENT}`)
    process.exit(1)
  }
  await fsp.rm(CURRENT, { recursive: true, force: true })
  console.log(`[storybook-capture] ${STORIES.length} 张截图与基线一致`)
} else {
  console.log(`[storybook-capture] screenshots written to ${OUT}`)
}

