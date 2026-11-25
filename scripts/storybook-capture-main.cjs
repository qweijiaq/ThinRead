const fs = require('node:fs')
const path = require('node:path')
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
  for (const [story, file] of files) {
    await window.loadURL(`${url}/iframe.html?id=${encodeURIComponent(story)}&viewMode=story`)
    await new Promise((resolve) => setTimeout(resolve, 1400))
    const image = await window.webContents.capturePage()
    const buffer = image.toPNG()
    fs.writeFileSync(file, buffer)
    manifest[story] = require('node:crypto').createHash('sha256').update(buffer).digest('hex')
    console.log(`[storybook-capture] ${story} ${buffer.length}`)
  }
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  app.quit()
}

app.whenReady().then(main).catch((error) => {
  console.error(error)
  app.exit(1)
})
