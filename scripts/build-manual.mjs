import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

// marked 目前只是 storybook 的传递依赖，不在 package.json 里。优先按包名导入（一旦显式声明
// devDependency 就自然生效），否则退回 pnpm 的虚拟目录，并且不硬编码版本号与 peer hash。
async function loadMarked() {
  try {
    return (await import('marked')).marked
  } catch {
    const storeDir = path.join(process.cwd(), 'node_modules', '.pnpm')
    if (!fs.existsSync(storeDir)) {
      throw new Error('没有找到 marked：请先 pnpm install，或把 marked 加入 devDependencies。')
    }
    const versions = fs
      .readdirSync(storeDir)
      .map((name) => /^marked@(\d+\.\d+\.\d+)/.exec(name))
      .filter((match) => match !== null)
      .map((match) => match[1])
      .sort((a, b) => {
        const left = a.split('.').map(Number)
        const right = b.split('.').map(Number)
        for (let index = 0; index < 3; index += 1) {
          if (left[index] !== right[index]) return left[index] - right[index]
        }
        return 0
      })
    for (const version of versions.reverse()) {
      const entry = path.join(storeDir, `marked@${version}`, 'node_modules', 'marked', 'lib', 'marked.esm.js')
      if (fs.existsSync(entry)) return (await import(pathToFileURL(entry).href)).marked
    }
    throw new Error('没有找到 marked：请先 pnpm install，或把 marked 加入 devDependencies。')
  }
}

const marked = await loadMarked()

const source = fs.readFileSync('docs/user-manual.md', 'utf8')

/**
 * 内嵌版（`src/assets/user-manual.md`）去掉「目录」小节：应用内的滚动容器不是文档，
 * 整篇目录只会把读者带进一串锚点死链。
 *
 * 原来这里是一条单行正则 `/\n## 目录\n[\s\S]*?(?=\n## )/`，两个问题：
 * 1) 它已经不命中——`docs/user-manual.md` 全文没有 `## 目录`（第一小节是 `## 1. 先看这里`），
 *    属于死代码，看着像「已经处理过目录」；
 * 2) 即使命中也很脆：要求标题前必须有 `\n`、必须字面是二级标题「目录」、其后必须还存在
 *    另一个 `## `，一旦目录改名（「内容索引」）或挪到文末，就会静默把整段目录带进内嵌版。
 *
 * 改成按标题逐行扫描：命中二级标题（目录/目 录/Contents）就删到下一个同级或更高级标题为止，
 * 未命中保持原文——「没有目录」是正常状态，不需要提示。
 */
const TOC_HEADING = /^##[ \t]*(?:目[ \t]*录|contents)[ \t]*$/i
function stripTocSection(markdown) {
  const lines = markdown.split('\n')
  const start = lines.findIndex((line) => TOC_HEADING.test(line.trim()))
  if (start === -1) return markdown
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^#{1,2}[ \t]/.test(lines[index])) {
      end = index
      break
    }
  }
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n')
}

let body = marked.parse(source, { gfm: true, breaks: false })

/**
 * 标题 → 锚点 id。两件事必须处理，否则手册里的跳转和 PDF 书签会失效：
 * 1) 同名标题（「常见问题」「注意事项」这类在多章都会出现）会产出重复 id，HTML 非法且
 *    锚点只能跳到第一个 → 用出现次数后缀去重；
 * 2) 纯标点/emoji 标题（如 `## ✨`）过滤后是空字符串，会写出 `id=""` → 回退 `section-N`。
 */
const headingIds = new Map()
let headingCount = 0
function uniqueHeadingId(plain) {
  headingCount += 1
  const slug = plain
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5\- ]/g, '')
    .trim()
    .replace(/\s+/g, '-')
  const base = slug || `section-${headingCount}`
  const seen = headingIds.get(base) ?? 0
  headingIds.set(base, seen + 1)
  return seen === 0 ? base : `${base}-${seen + 1}`
}

body = body.replace(/<h([2-4])>(.*?)<\/h\1>/g, (_match, depth, text) => {
  const plain = String(text).replace(/<[^>]+>/g, '')
  return `<h${depth} id="${uniqueHeadingId(plain)}">${text}</h${depth}>`
})

/**
 * 正文截图：惰性加载 + 预留占位尺寸。
 *
 * 手册是单页长文档，内嵌 12 张全宽截图（CSS 里 `img { width: 100% }`），合计约 2.9MB。
 * 原来这些 `<img>` 没有任何加载与尺寸提示：
 * 1) 首屏会把 12 张图全部拉下来，即使读者可能只读第一节；
 * 2) 没有 `width`/`height`，图片解码前高度按 0 参与布局，每张图到位都会把下方正文推一次
 *    （长文档上就是累积的 CLS，滚动位置也会跳）。
 *
 * 现在统一补 `loading="lazy"` + `decoding="async"`，并按 PNG IHDR 里的真实像素尺寸写
 * `width`/`height`——CSS 已经是 `width:100%; height:auto`，这两个属性只用于**预留长宽比**，
 * 不改变渲染尺寸。非 PNG（以及外链图）只补加载属性：读不到本地尺寸时宁可不写，也不猜一个
 * 会引入错误占位的数字。
 */
function pngSize(file) {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const header = Buffer.alloc(24)
      if (fs.readSync(fd, header, 0, 24, 0) < 24) return null
      // PNG 签名（8 字节）+ IHDR 长度/类型（8 字节）之后就是宽高两个大端 u32。
      if (header.readUInt32BE(0) !== 0x89504e47) return null
      return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    // 图片缺失已经在后面的「引用了不存在的截图」检查里报错，这里不重复打扰。
    return null
  }
}

body = body.replace(/<img\b([^>]*)>/g, (match, attributes) => {
  const src = /\bsrc="([^"]*)"/.exec(attributes)?.[1] ?? ''
  const local = src && !/^(?:[a-z]+:)?\/\//i.test(src)
  const size = local && /\.png$/i.test(src) ? pngSize(path.join('docs', src)) : null
  const extra = [
    size ? `width="${size.width}"` : '',
    size ? `height="${size.height}"` : '',
    /\bloading=/.test(attributes) ? '' : 'loading="lazy"',
    /\bdecoding=/.test(attributes) ? '' : 'decoding="async"',
  ].filter(Boolean)
  if (extra.length === 0) return match
  return `<img${attributes.trimEnd()} ${extra.join(' ')}>`
})

// `docs/user-manual.html` 会提交进仓库，手改会在下次生成时被静默覆盖，所以产出自带来源声明。
// 注意必须放在 <html> 之后：注释若出现在 `<!doctype html>` 之前，浏览器会进入 quirks 模式。
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<!-- 由 pnpm manual 自动生成，请勿手工编辑；改动请改 docs/user-manual.md 后重新生成。 -->
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>页边 ThinRead 用户手册</title>
<style>
  :root {
    --paper: #f6f3ec;
    --sheet: #fffdf8;
    --ink: #1b1915;
    --muted: #6a6358;
    --faint: #9a9284;
    --line: #ddd4c4;
    --accent: #b23a2e;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--paper);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif;
    font-size: 15px;
    line-height: 1.85;
  }
  .page {
    max-width: 880px;
    margin: 0 auto;
    padding: 56px 64px 80px;
    background: var(--sheet);
  }
  h1 {
    margin: 0 0 10px;
    font-family: "Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif;
    font-size: 38px;
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }
  h2 {
    margin: 56px 0 16px;
    padding-top: 14px;
    border-top: 1px solid var(--line);
    font-family: "Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif;
    font-size: 25px;
    font-weight: 600;
    line-height: 1.3;
  }
  h3 {
    margin: 30px 0 8px;
    font-size: 18px;
    font-weight: 600;
    line-height: 1.45;
  }
  h4 { margin: 22px 0 6px; font-size: 16px; }
  p { margin: 9px 0; }
  a { color: var(--accent); text-decoration: none; border-bottom: 1px solid rgba(178, 58, 46, .3); }
  blockquote {
    margin: 18px 0 28px;
    padding: 12px 18px;
    border-left: 3px solid var(--accent);
    color: var(--muted);
    background: #faf6ee;
  }
  blockquote p { margin: 2px 0; }
  ul, ol { padding-left: 1.4em; margin: 10px 0; }
  li { margin: 3px 0; }
  strong { font-weight: 600; }
  code {
    padding: 2px 5px;
    border-radius: 4px;
    background: #f1ebdf;
    font-family: "IBM Plex Mono", "SFMono-Regular", Menlo, monospace;
    font-size: 0.88em;
  }
  pre {
    padding: 14px 16px;
    overflow-x: auto;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: #faf6ee;
  }
  pre code { padding: 0; background: transparent; font-size: 12.5px; line-height: 1.65; }
  table {
    width: 100%;
    margin: 16px 0 22px;
    border-collapse: collapse;
    font-size: 13px;
    line-height: 1.65;
  }
  th, td { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
  th { background: #f5eee2; font-weight: 600; }
  img {
    display: block;
    width: 100%;
    height: auto;
    margin: 18px 0 28px;
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 12px 28px rgba(30, 26, 20, .10);
  }
  hr { margin: 40px 0; border: 0; border-top: 1px solid var(--line); }
  .print-note { display: none; }

  @page { size: A4; margin: 16mm 16mm 18mm; }
  @media print {
    html, body { background: #fff; }
    .page { max-width: none; padding: 0; background: #fff; }
    body { font-size: 10.5pt; line-height: 1.8; }
    h1 { font-size: 28pt; }
    h2 { font-size: 17pt; page-break-before: always; }
    h2:first-of-type { page-break-before: auto; }
    h3 { font-size: 12.5pt; page-break-after: avoid; }
    p, li { orphans: 2; widows: 2; }
    table, pre, img, blockquote { page-break-inside: avoid; }
    img { box-shadow: none; border-radius: 4px; }
    a { color: inherit; border: 0; }
    .print-note { display: block; margin-top: 24px; color: #777; font-size: 9pt; }
  }
</style>
</head>
<body>
<main class="page">
${body}
<p class="print-note">页边 ThinRead 用户手册 · 小范围内测版本 · 未签名、未公证</p>
</main>
</body>
</html>
`

// 同步一份给渲染层内嵌：图片改成 public/manual 下的相对路径。
fs.mkdirSync('src/assets', { recursive: true })
fs.mkdirSync('public/manual', { recursive: true })
const embedded = stripTocSection(source).replace(/\]\(features\//g, '](manual/')
fs.writeFileSync('src/assets/user-manual.md', embedded)

// 只复制正文真正引用的截图：整目录无差别复制会把没人引用的图片也打进渲染产物（安装包变大），
// 而只认 .png 会让后来提交的 .jpg/.webp 静默 404。目录缺失时也不能抛裸 ENOENT 打断整个构建。
const featuresDir = 'docs/features'
const referencedShots = new Set(
  [...source.matchAll(/features\/([^)\s"'<>#?]+)/g)].map((match) => match[1]).filter((name) => !name.endsWith('/')),
)
if (!fs.existsSync(featuresDir)) {
  console.warn(`[manual] 找不到 ${featuresDir}，跳过截图同步。`)
} else {
  const missingShots = []
  for (const name of [...referencedShots].sort()) {
    const from = path.join(featuresDir, name)
    if (!fs.existsSync(from)) {
      missingShots.push(name)
      continue
    }
    fs.copyFileSync(from, path.join('public/manual', name))
  }
  if (missingShots.length > 0) {
    console.error(`[manual] 手册引用了 ${missingShots.length} 张不存在的截图：`)
    for (const name of missingShots) console.error(`  ${path.join(featuresDir, name)}`)
    process.exitCode = 1
  }
  const shotExt = /\.(?:png|jpe?g|webp|gif|svg|avif)$/i
  const unused = fs
    .readdirSync(featuresDir)
    .filter((name) => shotExt.test(name) && !referencedShots.has(name))
  if (unused.length > 0) {
    console.warn(`[manual] ${featuresDir} 里有 ${unused.length} 张未被正文引用的截图，已跳过：${unused.join('、')}`)
  }
}

fs.writeFileSync('docs/user-manual.html', html)
console.log('wrote docs/user-manual.html')

const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const pdfPath = path.join(process.cwd(), 'docs/user-manual.pdf')
const statOf = (file) => (fs.existsSync(file) ? fs.statSync(file) : null)
const before = statOf(pdfPath)

/**
 * headless Chrome 打印完成后并不总会自己退出（文件下方那条 watchdog 注释就是为此写的）。
 * spawnSync 不设 timeout 时会把构建脚本连同调用它的 CI / `pnpm verify` 一起挂死，
 * 所以这里给硬上限；超时用 SIGKILL（SIGTERM 可能被打印中的 Chrome 忽略）。
 */
const DEFAULT_CHROME_TIMEOUT_MS = 120_000
const chromeTimeoutMs = (() => {
  const raw = (process.env.CHROME_TIMEOUT_MS || '').trim()
  if (!raw) return DEFAULT_CHROME_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.warn(`[manual] 忽略非法的 CHROME_TIMEOUT_MS=${raw}，改用默认 ${DEFAULT_CHROME_TIMEOUT_MS}ms`)
    return DEFAULT_CHROME_TIMEOUT_MS
  }
  return Math.floor(parsed)
})()
/**
 * `--no-sandbox` 会移除渲染进程的沙箱隔离，而手册 HTML 由 marked 渲染且**不做任何 sanitization**
 * （markdown 里的原始 HTML 会原样进产物）。macOS 上 headless Chrome 打印本地文件并不需要它，
 * 所以默认不加；只有确实跑不起来的容器/CI 用 `CHROME_NO_SANDBOX=1` 显式打开。
 */
const chromeArgs = [
  '--headless=new',
  ...(process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
  '--disable-gpu',
  '--no-pdf-header-footer',
  `--print-to-pdf=${pdfPath}`,
  pathToFileURL(path.join(process.cwd(), 'docs/user-manual.html')).href,
]
const pdf = spawnSync(
  chrome,
  chromeArgs,
  { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: chromeTimeoutMs, killSignal: 'SIGKILL' },
)
const after = statOf(pdfPath)
// 只看 mtime 变大不可靠：Chrome 中途被 kill 时可能已经创建了目标文件但内容被截断（甚至 0 字节），
// 反过来在 mtime 精度粗的文件系统上，成功重写也可能是同一个时间戳。这里要求「文件非空」
// 且确实是本次写出的（mtime 前进或体积变化）；真正的失败要置非零退出码，否则 CI 里 PDF 没产出也绿灯。
const written = Boolean(after && after.size > 0 && (pdf.status === 0 || !before || after.mtimeMs > before.mtimeMs || after.size !== before.size))
if (written) {
  console.log(`wrote docs/user-manual.pdf (${Math.round(after.size / 1024)} KB)`)
} else {
  console.error('[manual] PDF 没有生成：Chrome 不可用或打印失败。')
  if (pdf.error?.code === 'ETIMEDOUT') {
    console.error(`  Chrome 在 ${chromeTimeoutMs}ms 内没有退出，已被 SIGKILL（可用 CHROME_TIMEOUT_MS 调整）。`)
    console.error('  手册 HTML 已写出，可手动打印成 PDF；或设置 CHROME=/path/to/chrome 换一个浏览器。')
  }
  if (pdf.error) console.error(`  执行 ${chrome} 失败：${pdf.error.message}`)
  if (pdf.stderr?.trim()) console.error(pdf.stderr.trim())
  if (pdf.signal) console.error(`  Chrome 被信号 ${pdf.signal} 终止`)
  console.error('  可用 CHROME=/path/to/chrome 指定浏览器；HTML 已写出，PDF 需要手动打印。')
  console.error('  容器/CI 里如果报沙箱相关错误，可加 CHROME_NO_SANDBOX=1（会关闭 Chrome 的进程隔离）。')
  process.exitCode = 1
}
