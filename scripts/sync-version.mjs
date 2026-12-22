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

const DMG_PATTERN = /ThinRead-\d+\.\d+\.\d+-mac-arm64\.dmg/g
const UA_PATTERN = /ThinRead\/\d+\.\d+\.\d+/g
const RELEASE_LABEL_PATTERN = /(<span id="releaseLabel">)v\d+\.\d+\.\d+/g
// 实际标记是 `<div class="version-row"><strong>v0.2.2</strong><span>最新发布</span></div>`。
// 原规则写的是 `stat-row`，而该 class 早已改名为 `version-row`：这条替换长期**一次都没命中**，
// 页面上的「当前版本」因此从不跟随发布（加入命中计数校验后当场暴露）。
const VERSION_ROW_PATTERN = /(<div class="version-row"><strong>)v\d+\.\d+\.\d+(<\/strong><span>)/g

/**
 * 每条规则都必须显式统计命中数。
 * 这些页面元素（releaseLabel / version-row）只要 id 或 class 改名、文案微调，
 * `replace` 就会静默不匹配、页面继续展示旧版本，而脚本仍然打印 PASSED——
 * 而「发布页版本号与实际包不一致」正是本脚本唯一要防的事。
 */
const manualMonth = /最后更新：(\d{4}-\d{2})/.exec(fs.readFileSync(at('src/assets/user-manual.md'), 'utf8'))?.[1]
if (!manualMonth) throw new Error('内嵌手册缺少最后更新月份')
const edits = [
  {
    file: at('src/components/ManualView.tsx'),
    rules: [{
      label: '手册页脚',
      pattern: /const MANUAL_VERSION = 'v\d+\.\d+\.\d+ · \d{4}-\d{2}'/g,
      replace: () => `const MANUAL_VERSION = 'v${version} · ${manualMonth}'`,
    }],
  },
  {
    file: at('website/index.html'),
    rules: [
      { label: '下载链接', pattern: DMG_PATTERN, replace: () => dmg },
      {
        label: 'releaseLabel',
        pattern: RELEASE_LABEL_PATTERN,
        replace: (_match, prefix) => `${prefix}v${version}`,
      },
      {
        label: '当前版本（version-row）',
        pattern: VERSION_ROW_PATTERN,
        replace: (_match, open, close) => `${open}v${version}${close}`,
      },
    ],
  },
  {
    file: at('website/app.js'),
    rules: [{ label: '下载链接', pattern: DMG_PATTERN, replace: () => dmg }],
  },
  {
    file: at('electron/ai/client-identity.ts'),
    rules: [{ label: 'UA 版本号', pattern: UA_PATTERN, replace: () => `ThinRead/${version}` }],
  },
]

function countHits(text, pattern) {
  const matches = text.match(pattern)
  return matches ? matches.length : 0
}

/**
 * 第一阶段：只读 + 只算，**不写盘**。
 * 逐文件「读→算→写」不是原子的：后面某个文件读失败时，前面已经写进去的文件不会回滚，
 * 仓库会停在「半同步」状态，末尾的一致性校验根本来不及执行。
 * 所以先把所有编辑全部读完、算完，任何一处出错就直接退出且一个文件都不改。
 */
const planned = []
const problems = []

for (const { file, rules } of edits) {
  const relative = path.relative(root, file)
  if (!fs.existsSync(file)) {
    problems.push(`找不到 ${relative}，请确认文件是否被移动或删除。`)
    continue
  }
  let before
  try {
    before = fs.readFileSync(file, 'utf8')
  } catch (error) {
    problems.push(`读取 ${relative} 失败：${error instanceof Error ? error.message : String(error)}`)
    continue
  }
  let after = before
  for (const rule of rules) {
    const hits = countHits(after, rule.pattern)
    if (hits === 0) {
      problems.push(
        `${relative} 的「${rule.label}」规则没有任何命中（页面结构或文案可能已改），` +
          `继续执行只会把旧版本号留在发布页上。`,
      )
      continue
    }
    after = after.replace(rule.pattern, rule.replace)
  }
  planned.push({ file, relative, before, after })
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`[sync-version] ${problem}`)
  console.error('[sync-version] 已中止，未写入任何文件。')
  process.exit(1)
}

/** 第二阶段：全部算完且无问题后才统一写盘。 */
const written = []
for (const { file, relative, before, after } of planned) {
  if (after === before) continue
  try {
    fs.writeFileSync(file, after)
  } catch (error) {
    console.error(
      `[sync-version] 写入 ${relative} 失败：${error instanceof Error ? error.message : String(error)}`,
    )
    if (written.length > 0) {
      console.error(`[sync-version] 注意：以下文件已写入，仓库目前处于半同步状态，请重新执行：${written.join('、')}`)
    }
    process.exit(1)
  }
  written.push(relative)
  console.log(`[sync-version] ${relative} -> ${version}`)
}

const site = fs.readFileSync(at('website/index.html'), 'utf8')
const app = fs.readFileSync(at('website/app.js'), 'utf8')
const identity = fs.readFileSync(at('electron/ai/client-identity.ts'), 'utf8')

if (!site.includes(dmg) || !app.includes(dmg) || !identity.includes(`ThinRead/${version}`)) {
  console.error(`[sync-version] ${version} 的下载链接或版本号未完全同步`)
  process.exit(1)
}

// 只检查「含新版本号」会漏掉残留的旧版本号（例如 client-identity.ts 里有多处 UA），反向再查一遍。
// releaseLabel / version-row 也一并纳入反向扫描：它们此前既不校验命中也不校验残留。
const stalePatterns = [
  ['website/index.html', site, /ThinRead-(\d+\.\d+\.\d+)-mac-arm64\.dmg/g],
  ['website/index.html', site, /<span id="releaseLabel">v(\d+\.\d+\.\d+)/g],
  ['website/index.html', site, /<div class="version-row"><strong>v(\d+\.\d+\.\d+)/g],
  ['website/app.js', app, /ThinRead-(\d+\.\d+\.\d+)-mac-arm64\.dmg/g],
  ['electron/ai/client-identity.ts', identity, /ThinRead\/(\d+\.\d+\.\d+)/g],
]
const leftovers = [
  ...new Set(
    stalePatterns.flatMap(([, text, pattern]) =>
      [...text.matchAll(pattern)].map((match) => match[1]).filter((value) => value !== version),
    ),
  ),
]
if (leftovers.length > 0) {
  console.error(`[sync-version] 仍残留旧版本号：${leftovers.join(', ')}`)
  process.exit(1)
}
console.log(`[sync-version] PASSED ${version}`)
