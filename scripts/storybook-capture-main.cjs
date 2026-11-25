const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')

const url = process.env.SB_URL
const out = process.env.SB_OUT
const stories = JSON.parse(process.env.SB_STORIES || '[]')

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
