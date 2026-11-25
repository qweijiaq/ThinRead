import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 所有路径基于脚本位置推导，从任何 CWD 执行都指向仓库根目录。
const root = fileURLToPath(new URL('..', import.meta.url))
const at = (...segments) => path.join(root, ...segments)

const VERSION_PATTERN = /^\d+\.\d+\.\d+/

const packagePath = at('package.json')
const rawVersion = JSON.parse(fs.readFileSync(packagePath, 'utf8')).version
if (typeof rawVersion !== 'string' || !VERSION_PATTERN.test(rawVersion)) {
  // 不合法的版本号一旦写进 downloads 链接，就会产出 ThinRead-undefined-mac-arm64.dmg 这类值，
  // 并且后续版本同步再也匹配不上；所以校验失败时直接退出，不写任何文件。
  console.error(`[sync-version] package.json 的 version 字段不合法：${JSON.stringify(rawVersion)}`)
  process.exit(1)
}
const version = rawVersion
const dmg = `ThinRead-${version}-mac-arm64.dmg`

const edits = [
  {
    file: at('website/index.html'),
    apply: (text) =>
      text
        .replace(/ThinRead-\d+\.\d+\.\d+-mac-arm64\.dmg/g, dmg)
        .replace(/BETA \d+\.\d+\.\d+/g, `BETA ${version}`)
        .replace(/(<span id="releaseLabel">)v\d+\.\d+\.\d+/g, `$1v${version}`)
        .replace(
          /(<div class="stat-row"><strong>)v\d+\.\d+\.\d+(<\/strong><span>)(当前版本|最新发布)/g,
          `$1v${version}$2$3`,
        ),
  },
  {
    file: at('website/app.js'),
    apply: (text) => text.replace(/ThinRead-\d+\.\d+\.\d+-mac-arm64\.dmg/g, dmg),
  },
  {
    file: at('electron/ai/client-identity.ts'),
    apply: (text) => text.replace(/ThinRead\/\d+\.\d+\.\d+/g, `ThinRead/${version}`),
  },
]

for (const { file, apply } of edits) {
  const relative = path.relative(root, file)
  if (!fs.existsSync(file)) {
    console.error(`[sync-version] 找不到 ${relative}，请确认文件是否被移动或删除。`)
    process.exit(1)
  }
  const before = fs.readFileSync(file, 'utf8')
  const after = apply(before)
  if (after !== before) {
    fs.writeFileSync(file, after)
    console.log(`[sync-version] ${relative} -> ${version}`)
  }
}

const site = fs.readFileSync(at('website/index.html'), 'utf8')
const app = fs.readFileSync(at('website/app.js'), 'utf8')
const identity = fs.readFileSync(at('electron/ai/client-identity.ts'), 'utf8')
const staleOf = (text, pattern) =>
  [...text.matchAll(pattern)].map((match) => match[1]).filter((value) => value !== version)
const dmgVersions = /ThinRead-(\d+\.\d+\.\d+)-mac-arm64\.dmg/g
const uaVersions = /ThinRead\/(\d+\.\d+\.\d+)/g
if (!site.includes(dmg) || !app.includes(dmg) || !identity.includes(`ThinRead/${version}`)) {
  console.error(`[sync-version] ${version} 的下载链接或版本号未完全同步`)
  process.exit(1)
}
// 只检查「含新版本号」会漏掉残留的旧版本号（例如 client-identity.ts 里有多处 UA），反向再查一遍。
const leftovers = [
  ...new Set([
    ...staleOf(site, dmgVersions),
    ...staleOf(app, dmgVersions),
    ...staleOf(identity, uaVersions),
  ]),
]
if (leftovers.length > 0) {
  console.error(`[sync-version] 仍残留旧版本号：${leftovers.join(', ')}`)
  process.exit(1)
}
console.log(`[sync-version] PASSED ${version}`)
