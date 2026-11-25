# 待修清单：misc（46 条，critical 4）

## 1. [critical/bug] `browser-extension/popup.js:17`

```
function buildLink(includeSelection) {
  const params = new URLSearchParams({
    url: tab.url,
    title: tab.title || tab.url,
  })
```

**空指针缺陷**：`tab` 初始为 `null`，只有在 `init()` 成功取得活动标签页后才赋值。当 `init()` 提前 return（非 http(s) 页面）、`chrome.tabs.query`/`executeScript` 抛错，或用户在 `init()` await 完成前就点击按钮时，`buildLink()` 会直接读取 `tab.url` 抛出 `TypeError: Cannot read properties of null`。由于该调用来自事件监听器，异常不会被任何 try/catch 捕获，用户看到的是状态栏仍停留在“当前页面不是网页”之类的提示却什么都不发生。建议在函数入口做空值守卫并给出提示。

## 2. [critical/bug] `scripts/shots/xhs.js:0`

```
[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textContent.trim()==='下一页')?.click();
```

**选择器与按钮文案都错了，这一步实际永远不会执行。** 核对 `src/components/XhsCarouselDialog.tsx:416` 可知，`.xhs-preview-actions` 容器里只有「复制当前页」和「保存当前页」两个按钮；真正的翻页按钮在 `.xhs-pager` 中，且文案是 `t('下一张')`（第 413 行），不是「下一页」。因此 `find(...)` 恒为 `undefined`，`?.click()` 静默跳过，后续 `await d(700)` 只是空等，最终截图永远停在第 1 页，但脚本仍返回 `{ok:true}`，调用方完全无法察觉。

建议改用稳定锚点（给按钮补 `data-testid`）并修正容器/文案，例如：
```js
const pager = [...document.querySelectorAll('.xhs-pager button')];
const next = pager.find(b => (b.textContent ?? '').trim() === '下一张') || pager.find(b => /next/i.test(b.textContent ?? ''));
if (!next) return { ok:false, step:'click-next', hint:'xhs-pager 下一张按钮未找到' };
if (next.disabled) return { ok:false, step:'click-next', hint:'已到最后一页' };
next.click();
```

## 3. [critical/bug] `scripts/shots/xhs.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('.chapter-head button')].find(b=>b.textContent.trim()==='小红书')?.click();await d(1500);document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textContent.trim()==='下一页')?.click();await d(700);document.querySelectorAll('.inline-notice,.toast,.updat
```

**翻页点击永远不生效（假成功）**：`.xhs-preview-actions` 在 `src/components/XhsCarouselDialog.tsx`（416-433 行）里只包含「复制当前页」「保存当前页」两个按钮，真正的翻页按钮位于 `.xhs-pager`（395-414 行），且文案是 `t('下一张')` / `t('上一张')`，不是 `'下一页'`。由于用了 `?.click()`，找不到时静默跳过，所以本脚本实际永远只截到第 1 页，却返回 `{ok:true}`。

建议：把选择器改为 `.xhs-pager button` 并匹配「下一张」，或（更稳妥）用 `data-*`/`aria-label` 定位；命中不到时应抛错而非静默通过。

## 4. [critical/bug] `scripts/sync-version.mjs:3`

```
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
const dmg = `ThinRead-${version}-mac-arm64.dmg`
```

`version` 缺少存在性与格式校验。若 `package.json` 中没有 `version` 字段（或解析结果异常），`version` 为 `undefined`，`dmg` 会变成 `ThinRead-undefined-mac-arm64.dmg`，随后被**写入** website/index.html、app.js、client-identity.ts 等文件，造成破坏性污染（且 `\d+\.\d+\.\d+` 再也匹配不上这个值，后续版本同步会永久失效）。另外所有路径都是相对 CWD 解析，只有从仓库根目录执行才正确，从其他目录直接 `node scripts/sync-version.mjs` 会立刻 ENOENT。建议校验版本号并以脚本位置推导仓库根目录。

## 5. [high/bug] `.github/workflows/release.yml:142`

```
- name: Download packaged artifacts
        uses: actions/download-artifact@v4
        with:
          path: artifacts
          merge-multiple: true
```

这里没有用 `name` 限定产物，`download-artifact` 默认会下载本次运行中的**全部**产物，包括 verify job 上传的 `build`（`dist`/`dist-electron` 构建中间产物）；配合 `merge-multiple: true` 会把它们一起摊进 `artifacts/`，随后 `files: artifacts/*` 就会把这些非发布产物也当成 release asset 处理（目录项会报错或被忽略，且源码 bundle 有被公开泄漏的风险）。应只下载 `thinread-macos` 产物，并显式约定文件名再上传。

## 6. [high/bug] `browser-extension/popup.js:17`

```
function buildLink(includeSelection) {
  const params = new URLSearchParams({
    url: tab.url,
    title: tab.title || tab.url,
  })
```

**空指针风险（高）**：`tab` 初始为 `null`，而 `init()` 在非网页场景（`!active` 或 URL 不是 http/https）会提前 `return`，此时只更新了状态文案，`capture-page` 与 `copy-link` 两个按钮在 HTML 中并未 disabled（只有 `capture-selection` 是 disabled）。用户点击“收录整页”或“复制收录链接”时会在 `tab.url` 处抛出 `TypeError: Cannot read properties of null (reading 'url')`，且该异常发生在事件回调里不会被任何 catch 捕获，表现为“点了没反应”，没有任何反馈。

建议：在 `buildLink` 入口做防御性判空，并在 `init()` 的提前返回分支里把按钮置灰。

## 7. [high/bug] `browser-extension/popup.js:22`

```
if (includeSelection && selection.trim()) params.set('selection', selection.trim().slice(0, 20000))
```

**静默截断导致内容丢失（高）**：`slice(0, 20000)` 会把选区裁掉而不告知用户，用户以为“选中段落已存成高亮”，实际只入库了前一段，属于笔记管线的静默数据丢失。更严重的是长度上限设定不合理：20000 个中文字经 `URLSearchParams` 百分号编码后每个字符最多膨胀到 9 字节（约 180KB+），而自定义协议 URL 在交给外部 handler 时受操作系统命令行长度限制（macOS ARG_MAX / Windows CreateProcess 8191 字符），很可能整体失败或被截断。

建议：把上限降到安全值（如 2000 字符量级并考虑编码后长度），并在发生截断时明确提示“选区过长已截断”；长期方案是改用 `chrome.runtime.sendMessage` 走 background/native messaging 传输正文，而不是塞进 URL。同时 `selection.trim()` 被重复计算，建议提取为局部变量。

## 8. [high/bug] `browser-extension/popup.js:38`

```
async function init() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
```

`init()` 整体没有 try/catch，而调用处写成 `void init()`，因此 `chrome.tabs.query(...)` 一旦 reject（权限缺失、窗口状态异常等）会成为未处理的 Promise rejection，页面标题会永久停留在 `popup.html` 里的“读取中…”，用户得不到任何错误反馈。建议在 `init()` 内部包裹 try/catch 并调用 `setStatus` 给出可理解的中文提示，或在调用处 `.catch(...)`。

## 9. [high/bug] `browser-extension/popup.js:40`

```
if (!active || !/^https?:/i.test(active.url || '')) {
    setStatus('当前页面不是网页，无法收录。', true)
    return
  }
```

`init()` 在检测到不是网页时只写了状态文案就 return，没有把 `pageButton` / `copyButton` 置为 disabled，导致这两个按钮仍然可点；点击后会走到 `buildLink()` 触发上面提到的 `tab` 为 null 崩溃。建议在 return 前显式禁用相关按钮（`selectionButton` 本身默认 disabled），让 UI 状态与提示文案一致。

## 10. [high/bug] `browser-extension/popup.js:61`

```
copyButton.addEventListener('click', async () => {
  const link = currentLink || buildLink(false)
  await navigator.clipboard.writeText(link)
  setStatus('收录链接已复制。')
})
```

复制按钮的异步处理没有任何错误处理，违反“异步函数必须做错误处理并给出用户友好提示”的约定。若 `navigator.clipboard.writeText` reject（无焦点 / 权限被拒 / 非安全上下文），`setStatus('收录链接已复制。')` 不会执行且异常未捕获，用户无从判断是否复制成功；同时 `buildLink(false)` 在 `tab` 为 null 时会抛 TypeError。建议同样加 try/catch，并在链接为空时提前返回。

## 11. [high/security] `docs/user-manual.html:878`

```
<li>「导出整库」生成包含书籍、笔记、生成内容、设置和统计的完整 zip；</li>
```

整库导出和文件夹同步快照会包含 settings.json，而 settings.json 内可能携带服务商 API Key、Readwise Token、千问 TTS Key；钥匙串不可用时还可能包含明文密钥。未填口令时这些备份/同步包是普通 zip，会把凭证同步到 iCloud Drive、Dropbox、NAS 等位置；填口令也只是可选加密。手册应明确提醒凭证会随备份或同步快照外流，并给出安全默认，例如同步必须填口令，或同步前移除、清空 Key。

## 12. [high/security] `index.html:6`

```
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' ws://localhost:5173 http://localhost:5173;" />
```

这份 CSP 同时用于 dev 与生产，存在三处问题：
1) **开发模式可能被自己拦住**：`script-src` 未显式声明，回退到 `default-src 'self'`（不含 `'unsafe-inline'`/nonce）。而 `vite.config.ts` 启用了 `react()` 插件，它在 dev 下会向 index.html 注入**内联**的 React Refresh preamble（`import RefreshRuntime from "/@react-refresh"`），该脚本会被本条 meta CSP 拒绝，导致模块里 `$RefreshReg$` 未定义、渲染报错。建议 dev 与 prod 使用不同策略（由主进程 `session.webRequest.onHeadersReceived` 按环境注入，或用 `transformIndexHtml` 仅在 build 时写入严格策略）。
2) **`connect-src` 硬编码 5173 白名单泄漏到安装包**：dev URL 实际来自 `electron/main.ts:293` 的 `VITE_DEV_SERVER_URL`，若指向 `127.0.0.1:5173`/其他端口则 HMR 被拦；反之打包后仍允许向任意本地 5173 端口收发（含 ws），任何本机进程抢占该端口即可作为外泄通道（`src/components/Reader.tsx:1340` 用 `dangerouslySetInnerHTML` 渲染导入的 EPUB/网页正文，一旦存在 XSS 便可借此把本地 SQLite 数据发出去）。生产策略应完全移除 localhost:5173。
3) **缺少 `worker-src` / `child-src`**：`src/components/PdfOriginalView.tsx` 以 `pdf.worker.min.mjs?url` 赋值 `GlobalWorkerOptions.workerSrc`，pdfjs 通过 `new Worker(url, { type: 'module' })` 创建 worker；生产走 `loadFile` 的 `file://` 不透明源时 `'self'` 匹配不可靠，且 pdfjs 的 blob worker 回退会被 `default-src` 拦掉，PDF 原文视图可能只在 dev 正常。

另建议补齐不受 `default-src` 覆盖/纵深防御的指令：`base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'`（`frame-ancestors` 尤其需要显式声明）。

## 13. [high/bug] `scripts/build-manual.mjs:6`

```
const markedPath = path.join(process.cwd(), 'node_modules/.pnpm/marked@16.4.2/node_modules/marked/lib/marked.esm.js')
const { marked } = await import(pathToFileURL(markedPath).href)
```

`marked` 并未出现在 package.json 的 dependencies/devDependencies 中，这里直接跳到 pnpm 内部目录 `node_modules/.pnpm/marked@16.4.2/...`，等于同时硬编码了「传递依赖的存在」+「精确版本号」+「pnpm 私有目录结构」（pnpm 对该目录还会附加 peer 依赖 hash 后缀）。一旦 storybook 等上游升级 marked、换用 npm/yarn、或 lockfile 变动，`pnpm manual` 就会以 ERR_MODULE_NOT_FOUND 直接崩掉，且报错误导性强。建议把 `marked` 显式加入 devDependencies 后按包名导入。

## 14. [high/bug] `scripts/check-boundaries.mjs:46`

```
/(?:^|\s)(?:import|export)\s[^'"]*from\s*['"]([^'"]+)['"]/.exec(line) ??
```

边界检查的核心逻辑存在系统性漏检，守卫基本可以被绕过：
1. 逐行匹配且 `[^'"]*` 不能跨行，因此本仓库中大量存在的多行 import（如 `src/App.tsx:45-53` 的 `import {\n  ComposeSkeleton,\n  ...\n} from './components/Skeleton.js'`）完全匹配不到，若有人写 `import {\n  app,\n  BrowserWindow,\n} from 'electron'` 检查会直接 PASSED；同理 `import {\n  readFileSync,\n} from 'node:fs'` 也漏检。
2. 副作用导入 `import 'node:fs'` / `import 'electron'` 没有 `from`，三条正则都不匹配。
3. `import\s*\(` 前的 `(?:^|\s)` 要求前面是空白或行首，`const m = await (import('electron'))`、`f(import('node:fs'))` 这类写法漏检。
4. 三条正则用 `??` 串联，同一行若已命中前一条（例如 `import('node:fs')` 出现在一个 `import ... from '...'` 语句行里），后续模式不再尝试。
建议改为对整个文件做真正的语法解析（`es-module-lexer` 的 `scan(text)`，或 `typescript` 的 `createSourceFile` 遍历 import/export declaration），这样多行、副作用、动态 import 都能覆盖，行号也能从偏移量准确换算。

## 15. [high/other] `scripts/dev.mjs:36`

```
function shutdown(code = 0) {
  electron.kill('SIGTERM')
  vite.kill('SIGTERM')
  process.exit(code)
}
```

`shutdown` 存在进程泄漏与竞态问题：
1. `kill('SIGTERM')` 之后立刻 `process.exit(code)`，父子进程之间没有同步，日志与 flush 可能被截断，更严重的是子进程可能还没退出就无人监管了。
2. 被 kill 的是 `pnpm` 包装进程：`pnpm exec vite` / `pnpm exec electron` 会再派生真实的 vite/electron 进程，SIGTERM 默认不会传递到孙进程，终端里会残留一个继续占用 5173 的 vite 和未关闭的 Electron 窗口（下次 `pnpm dev` 直接因 `--strictPort` 失败）。
3. `electron.kill()` 时若 electron 已经退出（本函数就是被它的 `exit` 触发），无异常但也没有意义；重复调用 `shutdown` 时同样只是被 `process.exit` 掩盖。
建议以 `detached: true` 启动子进程并用 `process.kill(-child.pid, 'SIGTERM')` 终止整个进程组，并等待子进程 `exit` 后再 `process.exit`（配合一个兜底超时）。

## 16. [high/bug] `scripts/install-docling.sh:0`

```
if [[ "$(uname -s)" != "Darwin" ]]; then
  DATA_DIR="${1:-${XDG_DATA_HOME:-$HOME/.local/share}/reading-notes}}"
fi
```

Linux 分支的默认数据目录与应用侧的 Docling 发现逻辑不一致：`electron/parsers/docling.ts` 的 `candidatePythons()` 只查找 `dataDir`（主进程传入的是 Electron userData，Linux 上为 `~/.config/reading-notes`）和 macOS 硬编码路径；仓库里 `scripts/eval-real.mjs`、`scripts/test-e2e-real.mjs` 在 Linux 上也统一用 `~/.config/reading-notes`。把 venv 装到 `${XDG_DATA_HOME:-~/.local/share}/reading-notes` 会出现“脚本提示安装完成，但应用里始终显示未安装 Docling”的静默失败。

建议与 userData 对齐，或在安装结束后校验并明确提示 `THINREAD_DOCLING_PYTHON`。

## 17. [high/bug] `scripts/pdf-ocr.swift:111`

```
guard let page = document.page(at: pageNumber - 1) else {
            return
        }
```

渲染失败会静默丢页，但进程仍以 0 退出。`autoreleasepool` 里的 `return` 只是跳过当前页（不是提前结束循环），既没有 stderr 记录，也没有在输出中标记该页失败；而调用方 `parseScannedPdf` 在 `code === 0` 时直接 resolve，并且不会校验 `pages.length` 是否等于 meta 里的 `rangePages`。因此一旦某页渲染失败（page 为 nil、`NSBitmapImageRep` 因尺寸过大返回 nil、JSON 序列化 `try?` 失败），用户会得到一本“看起来完整”但中间缺页的书，属于静默内容丢失。建议统计失败页数并在结尾以非 0 退出码（或输出 `{"page":n,"error":...}` 行）显式暴露，至少向 stderr 写明哪一页失败。

## 18. [high/bug] `scripts/pdf-page.swift:30`

```
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
```

两处运行时派生值的强制解包存在可触发崩溃，且像素尺寸没有任何上限校验：
1) `Int(bounds.width * scale)`：若损坏/恶意 PDF 的 MediaBox 为 NaN、inf 或超大值，CGFloat→Int 转换会直接 trap（fatalError），进程崩溃；即便正常，超大页面（如图纸/海报类 PDF）× 2 也会分配数 GB 位图导致 OOM。
2) `NSBitmapImageRep(...)!` 在尺寸非法/内存不足时返回 nil，这里直接 `!` 崩溃。
同仓库的 `scripts/pdf-ocr.swift:118-131` 已用 `guard let` 处理，本文件应保持一致：先校验 bounds 有限并 clamp 到安全上限，再用 guard let，失败走 stderr + 非 0 退出码。

## 19. [high/bug] `scripts/round-icon.swift:11`

```
let cropRect = CGRect(x: 72, y: 72, width: 880, height: 880)
guard let crop = cg.cropping(to: cropRect) else { fatalError("crop failed") }
```

`cropRect` 把 72/880/952 这些像素坐标硬编码为“源图一定是 1024×1024”，但这里从未校验 `cg.width`/`cg.height`。`cgImage(forProposedRect:)` 返回的是底层 rep 的原生像素尺寸（`proposed` 回写的是 point 尺寸，与像素尺寸在 DPI≠72 或存在多倍图 rep 时并不一致）。一旦源图是 512/1254 等其它尺寸，`cropping(to:)` 会把矩形裁剪到图像边界内，返回一张尺寸/位置都错误的子图，随后被拉伸填满 824×824 圆角区，脚本照样打印 “wrote ...”，最终打进 app bundle 的图标是错的（静默产物损坏，而非崩溃）。建议显式校验像素尺寸，或按比例计算裁剪框。

## 20. [high/bug] `scripts/shots/compose.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='成书')?.click();await d(1400);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

两处 `?.click()` 都是「找不到就静默跳过」，但结尾无条件 `return {ok:true}`：若 `.book-card` 尚未渲染或「成书」按钮没匹配上，脚本实际停留在书架页，调用方（截图/CI）却把它当成成功，产出一张错误页面的截图且不会报警。建议把元素取到变量后显式断言，缺失时 `throw` 或返回 `{ok:false,error}`，并用 try/catch 包住整段（当前异步流程完全没有错误处理，任何异常都会变成无语义的 unhandled rejection）。

```suggestion
const book=document.querySelector('.book-card');if(!book)return{ok:false,error:'未找到 .book-card（书架未渲染）'};book.click();
```

## 21. [high/bug] `scripts/shots/compose.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='成书')?.click();await d(1400);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

用固定 `await d(1000)/d(1400)` 代替条件等待不可靠：成书页是懒加载挂载的（locale 里就有「正在加载成书页…」），1400ms 在冷启动、CI 慢机或首次合并任务排队时不够，截图会拍到骨架屏；反之机器快时白等。同仓库 tests/ui-smoke.js:529 已经用 `waitFor(()=>document.querySelector('.compose-view'))`，这里应对齐：轮询目标节点出现后再继续，并设置超时抛错。

## 22. [high/bug] `scripts/shots/compose.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='成书')?.click();await d(1400);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

**静默失败：无论步骤是否成功都返回 `{ok:true}`**。三处 `?.click()` 在元素找不到时直接跳过（无异常、无标记），末尾仍返回 `{ok:true}`，调用方（截图流水线）无法区分“成书流程真的走完了”和“一个按钮都没点到”，最终只会产出一张内容错误却“成功”的截图。建议按 `tests/ui-smoke.js` 的做法引入 `waitFor`/`assert`：每个关键节点找不到就 `throw new Error('未找到成书按钮')`，或至少返回 `{ok:false, missing:[...]}` 并把 `ok` 与实际步骤结果绑定。

```suggestion
const notFound = []
const clickSel = (sel) => { const el = document.querySelector(sel); if (el) el.click(); else notFound.push(sel); return !!el }
const clickText = (sel, label) => { const el = [...document.querySelectorAll(sel)].find(b => b.textContent.trim() === label); if (el) el.click(); else notFound.push(`${sel}:${label}`); return !!el }
...
return { ok: notFound.length === 0, missing: notFound }
```

## 23. [high/bug] `scripts/shots/compose.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='成书')?.click();await d(1400);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

**选择器会命中骨架屏占位卡片，固定 sleep 也不是真正的就绪判定**。`Library.tsx` 加载中渲染的是 `<article className="book-card sk-book-card" aria-hidden="true">`（无 onClick），因此 `document.querySelector('.book-card')` 在骨架期点到的是占位卡，不会进入阅读器；随后 1000ms 内若数据未加载完，`成书` 按钮也不存在，整条链路静默失效。建议排除骨架并显式等待目标出现：`.book-card:not(.sk-book-card)`，并用轮询等待（如 `while (!document.querySelector(...)) await d(80)` 带超时）替代裸 sleep。

## 24. [high/bug] `scripts/shots/lab.js:0`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();
```

【静默失败 / 假阳性结果】整条流水线全部依赖可选链 `?.click()`：任意一步目标元素没找到（页面未加载完、DOM 结构变更、文案改动）时点击会被静默跳过，但脚本最后仍然无条件 `return {ok:true}`。调用方（截图校验工具）据此判定成功，实际产出的是错误画面（例如仍停留在书架页的截图），属于典型的“测试假绿”。

建议：把每一步的查找结果收进变量并断言存在，失败时返回 `{ok:false, step}`；同时对 async IIFE 内可能抛出的异常加 try/catch，避免返回的 Promise 被 reject 后无人处理（unhandled rejection）。

## 25. [high/bug] `scripts/shots/lab.js:0`

```
document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());return {ok:true}})()
```

**脚本没有错误处理，且 `ok:true` 恒为成功（假阳性）**：每一步都用 `?.click()` 静默降级，任一选择器/按钮找不到时不会报错、也不会中断，脚本仍旧等待 3.5s 后返回 `{ok:true}`，最终产出的是一张流程根本没跑通的“成功”截图。建议对每一步做断言并在失败时返回上下文，例如：
```js
const clickIf=(sel,txt)=>{const n=[...document.querySelectorAll(sel)].find(b=>b.textContent.trim()===txt);if(!n)throw new Error(`未找到按钮 ${sel} / ${txt}`);n.click();};
try{ ...全部步骤... return {ok:true} }catch(e){ return {ok:false,error:String(e)} }
```
至少也应 `return {ok,steps}` 记录每步命中情况。

## 26. [high/bug] `scripts/shots/reader.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1800);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

**静默失败 / 缺少空值检查与错误处理**：`document.querySelector('.book-card')?.click()` 在卡片不存在时（页面尚未加载完、类名被重命名、库为空）会被可选链静默吞掉，脚本随后仍然 `return {ok:true}`，截图流水线会把"书库页"当成"阅读页"保存下来并报告成功——对一个校验类脚本来说这是最危险的失效模式（假阳性）。同理，整个 async IIFE 没有 try/catch，一旦 `remove()` 等环节抛错会变成未处理的 Promise rejection，调用方（把该文件内容当作 script 注入时）拿不到失败原因。建议：显式断言关键节点存在，失败时返回可诊断的结果，并在最外层兜住异常。

## 27. [high/bug] `scripts/shots/share.js:0`

```
document.querySelector('.book-card')?.click();await d(1200);
```

选择器 `.book-card` 存在歧义：`Library.tsx` 中骨架屏占位卡片的 className 是 `"book-card sk-book-card"`（第 205 行），在书籍列表加载完成前它会先渲染并排在真实卡片之前。因此 `document.querySelector('.book-card')` 很可能命中 `aria-hidden` 的骨架卡片，其上没有点击处理器，`?.click()` 静默无操作；再加上 `?.` 可选链，后续 `.note-actions button` 也找不到，整个脚本实际什么都没做却仍返回成功。建议排除骨架屏并显式校验节点存在。

## 28. [high/bug] `scripts/shots/stats.js:0`

```
?.click();await d(1200);return {ok:true}})()
```

按钮定位与结果上报存在缺陷：1）文案经过 i18n（`src/components/Library.tsx` 用 `t('阅读统计')`，`src/lib/locales/en.json` 将其译为 "Reading stats"），因此切到英文语言后 `textContent.trim()==='阅读统计'` 永远匹配不到；2）`?.click()` 匹配失败时静默跳过，但脚本仍然 `return {ok:true}`，截图校验会得到“假成功”，产出的却是未打开统计面板的截图。建议用多语言/稳定的 data-testid 定位，并在点击后断言面板（如 `StatsView` 的 `h1`）确实渲染，再把真实结果返回。

## 29. [high/bug] `scripts/shots/stats.js:0`

```
localStorage.setItem('reading-notes-reading-stats',JSON.stringify({total,days,books:
```

只写 localStorage 且写入前无任何等待，与启动流程存在竞态：`src/lib/reading-stats.ts` 的 `hydrateReadingStats()` 在检测到数据库已有统计（`hasRemote`）时会执行 `save({ ...remote })`，直接用 DB 数据覆盖本地缓存；此外组件若在 seed 之后才 `load()` 之前完成 hydrate，注入的样本数据会被清掉，截图内容不稳定/为空。同类脚本 `scripts/shots/library.js` 也是先 `await d(1200)` 等页面就绪再操作，这里应至少先等待应用初始化完成，必要时同时通过 bridge 写入主进程 DB（`recordReading`/`mergeReadingStats`）保证两端一致。

## 30. [high/security] `scripts/shots/stats.js:0`

```
localStorage.setItem('reading-notes-reading-stats',JSON.stringify({total,days,books:{'demo-book':Math.round(total*0.62),'demo-2':Math.round(total*0.38)}}));
```

这里整体覆盖写入阅读统计缓存，没有先读取并合并已有数据（load → merge → save）。一旦该脚本在真实用户 profile 上执行，用户已有的 reading stats 会被无保留地丢弃；更严重的是 src/lib/reading-stats.ts 的 hydrateReadingStats() 在数据库为空时会把本机缓存通过 bridge.mergeReadingStats() 迁移写入 SQLite，伪造的 45 天数据将永久污染真实统计，属于数据丢失/污染路径。建议：仅在隔离的临时 userData / 临时数据库中运行，并在写入前判断目标环境是否为测试实例（或先备份原值再合并写回）。

## 31. [high/bug] `scripts/shots/xhs.js:0`

```
return {ok:true}})()
```

**异步流程缺少错误处理，且返回值恒为成功。** 整个 IIFE 串联了 5 个交互步骤，没有任何 `try/catch`，也没有任何一步的成功判定：
1. 所有定位都用可选链 `?.click()` 吞掉「元素未找到」，元素缺失时流程照常推进；
2. 无论中间发生了什么，最后都 `return {ok:true}`，`{ok}` 字段实际没有任何信息量；
3. 若 `document.querySelector` 之外抛出异常（如页面已卸载），会变成 unhandled rejection，调用方拿不到可读错误。

建议逐步记录结果并显式失败：
```js
try {
  const steps = [];
  steps.push(['open-book', !!document.querySelector('.book-card')]);
  // ... 每步都断言命中
  if (steps.some(([, hit]) => !hit)) return { ok:false, failed: steps.filter(([,h])=>!h).map(([n])=>n) };
  return { ok:true };
} catch (e) {
  return { ok:false, error: String(e && e.message || e) };
}
```

## 32. [high/maintainability] `scripts/shots/xhs.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('.chapter-head button')].find(b=>b.textContent.trim()==='小红书')?.click();await d(1500);document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textContent.trim()==='下一页')?.click();await d(700);document.querySelectorAll('.inline-notice,.toast,.updat
```

文案硬编码 + 语言环境耦合：这些按钮文本在渲染层都是 `t('小红书')`、`t('下一张')`（`Reader.tsx:1081`、`XhsCarouselDialog.tsx:413`），而 `src/lib/locales/en.json` 已把它们翻译为 "Xiaohongshu"、"Next" 等。一旦截图流程跑在非中文 locale，`textContent.trim()==='小红书'` 精确比较必然失败，再叠加 `?.` 静默跳过，脚本依旧返回成功。

建议：改用不随语言变化的定位方式（`button[data-shot="xhs"]` / `aria-label` / 稳定的 `className` 如 `.primary-button`），或显式断言当前 locale。

## 33. [high/bug] `scripts/shots/xhs.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('.chapter-head button')].find(b=>b.textContent.trim()==='小红书')?.click();await d(1500);document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textContent.trim()==='下一页')?.click();await d(700);document.querySelectorAll('.inline-notice,.toast,.updat
```

缺少错误处理与结果校验：整段 `async` IIFE 没有 `try/catch`，也没有任何一步的成功判定（点击是否命中、弹窗是否出现、页码是否变化），末尾无条件 `return {ok:true}`。这类脚本用于视觉验证/截图回归，假阳性会直接掩盖 UI 回归问题（异步 `querySelector` 报错、DOM 结构变更都会表现为“成功但截错图”）。

建议：
```js
try {
  const steps = [];
  steps.push(['book', !!clickFirst('.book-card')]);
  steps.push(['xhs', !!clickByText('.chapter-head button', '小红书')]);
  steps.push(['next', !!clickByText('.xhs-pager button', '下一张')]);
  const failed = steps.filter(([, ok]) => !ok).map(([n]) => n);
  if (failed.length) throw new Error(`shot step failed: ${failed.join(',')}`);
  return { ok: true, steps };
} catch (e) { return { ok: false, error: String(e) }; }
```

## 34. [high/security] `scripts/storybook-capture-main.cjs:26`

```
const file = path.join(out, `${story}.png`)
```

不安全写入 / 路径穿越风险：`story` 直接来自 `SB_STORIES` 环境变量（外部可控），未做任何字符校验就拼进文件路径。若某个 id 含有 `../`（如 `../../../../Users/x/.ssh/authorized_keys`）、`/`、或以 `/` 开头（`path.join` 不会阻止绝对路径穿越目录），就会把 PNG 写到 `out` 目录之外，覆盖任意可写文件；含 `/` 的 id 还会因目录不存在直接 `ENOENT` 崩溃整个脚本。同理该值也被直接用于 `encodeURIComponent` 拼 URL。项目把 Electron 侧 path traversal / unsafe write 列为高优先级，这个脚本虽属构建工具，同样应加白名单校验。

## 35. [high/bug] `scripts/sync-version.mjs:25`

```
apply: (text) => text.replace(/ThinRead\/\d+\.\d+\.\d+/, `ThinRead/${version}`),
```

该正则缺少 `g` 标志，只替换第一处 `ThinRead/x.y.z`。一旦 client-identity.ts 中出现多处 UA（新增 header、fallback UA、测试常量等），其余处会残留旧版本号；而末尾校验只判断 `includes('ThinRead/${version}')`，只要有一处命中就 PASSED，形成“假通过”，最终线上 UA 版本号与服务端统计不一致。建议全局替换，并反向校验不存在残留的旧版本号。

## 36. [high/bug] `scripts/sync-version.mjs:29`

```
for (const { file, apply } of edits) {
  const before = fs.readFileSync(file, 'utf8')
```

被引用的 `website/index.html`、`website/app.js` 在当前仓库中并不存在（仓库里只有根目录的 `index.html`，且全仓搜索 `ThinRead-…-mac-arm64.dmg` / `releaseLabel` 均无命中）。因此本行 `fs.readFileSync` 会直接抛出未捕获的 ENOENT，`npm run version:sync` 每次运行都会崩溃并打印原始堆栈。请确认目录是否被移动/删除（路径需要更新），并在读写前做存在性检查、输出可操作的错误信息。

## 37. [high/security] `scripts/test-e2e-real.mjs:9`

```
const dataDir =
  process.env.THINREAD_DATA_DIR ||
  (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'reading-notes')
    : path.join(os.homedir(), '.config', 'reading-notes'))
```

默认回退到用户真实的生产数据目录（`~/Library/Application Support/reading-notes` / `~/.config/reading-notes`），存在数据污染/损坏风险：
1) 该路径会被 `electron/main.ts:173-174` 通过 `app.setPath('userData', …)` 设为 userData，Chromium 会向其中写入 Cache/GPUCache/Local Storage/Cookies 等，`initSettings(dataDir)` 也指向真实 `settings.json`（含 API Key），一旦写入异常即污染用户配置。
2) 更关键的是：只要传了 `--data-dir`，`main.ts:188` 的 `isolatedRun` 就为 true，会**跳过单实例锁**（注释也说明“--data-dir 隔离运行不参与锁”）。而这里传的是真实目录，于是本次 e2e 可以与用户正在运行的正式实例同时打开同一份 userData，两个进程的 Chromium Profile/SQLite 并发写入正是本地数据损坏的典型来源。
3) 平台路径与包名 `'reading-notes'` 属于对 app 内部约定的硬编码复制（package.json `name`、`productName: ThinRead`），一旦改名就会静默指向错误目录。

仓库内其它脚本都是隔离的（`scripts/test-ui.mjs:17` 用 `fs.mkdtempSync`，`main.ts:561` 的 e2e 数据库也建在临时目录），建议保持一致：默认使用临时目录；若确实需要读取真实 API Key，则要求显式设置 `THINREAD_DATA_DIR`，否则直接报错退出，避免“默认就把用户真实数据目录写进测试流程”。

## 38. [high/bug] `src/App.tsx:587`

```
const ok = await bridge.verifyAppLock(passcode)
      if (!ok) return false
      await loadAppData()
      setLocked(false)
      return true
```

解锁流程存在“正确密码却被永久锁死”的风险：`loadAppData()` 内部 `Promise.all` 里包含 `hydrateReadingStats()` / `hydratePreferences()` / `bridge.listBooks()` / `bridge.getSettings()` 四个 IPC 调用，只要其中一个 reject（本地数据损坏、SQLite 打开失败、主进程异常），`await loadAppData()` 就会抛出，后面的 `setLocked(false)` 永远执行不到。AppLockScreen 只会把错误文案显示出来，用户即使密码正确也无法进入应用，只能重启（见 AppLockScreen.tsx:34-52）。

建议：先解锁再加载数据，或把加载失败与解锁状态解耦。

## 39. [high/bug] `src/styles/040-reader.css:417`

```
.chapter-html table {
  display: block;
  max-width: 100%;
  margin: 1.5em 0;
  overflow-x: visible;
  border-collapse: collapse;
  font-size: 0.88em;
  line-height: 1.65;
}
```

这里有两个叠加的缺陷：
1. `display: block` 把表格从表格布局降级成块盒，列宽不再由同一列的单元格共同决定，`border-collapse: collapse` 的合并边框语义也随之失效（浏览器会对非 table 显示类型的元素按块处理），`th/td` 的边框可能出现断开或重复。
2. `max-width: 100%` 对 `display: block` 的表格只限制块盒，而 `th/td { white-space: nowrap }` 使内容最小宽度大于版心，最终超宽部分要么撑出 `.reader`（触发上一条提到的整屏横向滚动 + 浮层错位），要么被外层 `.reader-wrap { overflow: hidden }` 裁掉——对读者就是“表格右侧几列看不到”的内容丢失。

建议保留表格的默认 `display: table`，把 `overflow-x: visible` 改为 `overflow-x: auto`（或将表格包一层 `.table-scroll { overflow-x: auto }`），使横向滚动只发生在表格内部。

## 40. [high/bug] `src/styles/150-layout.css:309`

```
@container (max-width: 860px) {
  .content-layout:not(.is-list-collapsed) {
    display: block;
  }
```

**容器查询分支缺少滚动补偿，正文会被裁切且无法滚动（功能性缺陷）**

对照本文件 `@media (max-width: 980px)` 分支（约 209 行起）：它同时做了三件事——`.content-view { overflow-y: auto }`、`.content-layout { display: block; flex: none; min-height: 0 }`、`.content-detail { max-height: none; overflow: visible }`。

而这个 `@container (max-width: 860px)` 分支只做了后两件的一半：`display: block` 之后既没把 `flex` 重置为 `none`（基础规则 `.content-layout { flex: 1; min-height: 0 }` 仍然生效），也没有给 `.content-view` 加 `overflow-y: auto`（基础规则是 `overflow: hidden`）。

结果：当视口宽度 > 980px 但 `.content-view` 容器宽度 ≤ 860px 时（例如窗口 1024px 且左侧笔记/书架侧栏展开），走的是本分支：`.content-detail` 变成 `overflow: visible` 且高度不受限，超出的正文会溢出到 `.content-layout` 之外，再被 `.content-view { overflow: hidden }` 直接裁掉，且没有任何滚动条，用户无法读到正文后半部分——这属于内容不可达，不是样式瑕疵。

建议与媒体查询分支保持同一组补偿声明。

## 41. [high/security] `src/styles/210-settings-plan.css:3`

```
.app-lock-screen {
  position: fixed;
  inset: 0;
  z-index: 200;
```

应用锁的层叠层级低于仓库中已有的若干浮层，存在被“盖在上面”并可继续交互的风险：`src/App.tsx` 中 `{locked ? <AppLockScreen/> : null}` 只是追加渲染在末尾，其余 UI（含 `.confirm-backdrop` z-index:220、`.deep-parse-backdrop` z-index:230、`.ui-select-popover` z-index:300、relation-graph z-index:210）在锁屏时依然保持挂载。这些 fixed 元素的层叠上下文高于 200，会在锁屏之上显示书名/进度等隐私内容，且“取消导入”等按钮仍可点击，等于绕过了应用锁。建议把锁屏提升为顶层（例如 900/1000+），并统一用 z-index 设计令牌（--z-modal/--z-overlay/--z-lock）建立层级表，避免各文件随手写数字。

## 42. [high/bug] `src/styles/275-recent-additions.css:17`

```
.chapter-rename,
.chapter-delete {
  position: absolute;
  top: 50%;
  right: 4px;
```

这里把 `.chapter-rename` / `.chapter-delete` 无条件改成绝对定位 + `pointer-events: none`，但恢复可点击的选择器只覆盖 `.chapter-row`，会破坏另外两处复用同名 class 的地方：
1) `ChapterList.tsx:197` 的 `className="chapter-rename part-rename"` 渲染在 `.part-row` 内，而全项目没有任何 `.part-row { position: relative }`（`120-knowledge-map.css:352` 只有 flex），因此按钮会相对更外层的定位祖先（sidebar/滚动容器）落在 `top:50%; right:4px`，位置错乱；`120-knowledge-map.css:345` 的 `.part-row:hover .chapter-rename { opacity: 1 }` 只恢复透明度、不恢复 `pointer-events`，导致“重命名分篇”按钮永远不可点击。
2) `ChapterList.tsx:173` 的书签删除按钮同样使用 `chapter-delete`，`.sidebar-bookmark-row`（`180-pdf-xhs.css:485`）也没有 `position: relative`，且 `180-pdf-xhs.css:494` 同样只改 opacity → 书签删除按钮被绝对定位且无法点击。

建议把这套规则限定作用域（如 `.chapter-row > .chapter-rename, .chapter-row > .chapter-delete`），或为 `.part-row`、`.sidebar-bookmark-row` 补 `position: relative` 以及 hover/focus-within 下的 `pointer-events: auto`。

## 43. [high/other] `src/styles/275-recent-additions.css:45`

```
.chapter-row.active .chapter-rename,
.chapter-row.active .chapter-delete {
  opacity: 0;
  pointer-events: none;
}
```

本条与上方 hover/focus-within 规则特异性相同（均为 0,3,0），且写在其后，因此对“当前正在阅读的章节”（`.chapter-row.active`）hover 也无效：opacity 恒为 0、`pointer-events` 恒为 none，用户无法对当前章节做重命名/删除；同时第 51 行的 `.chapter-row:hover .chapter-item { padding-right: 56px }` 仍会生效，出现“标题被压缩出 56px 空白却看不到图标”的错乱观感。对键盘用户而言，按钮仍在 Tab 序中但不可见，形成焦点黑洞。

建议排除 hover/focus 态，或调整声明顺序：

## 44. [high/bug] `tests/pdf-viewer-smoke.js:12`

```
await waitFor(() => document.querySelector('.book-card'), '书架书籍')
  // PDF 封面依赖 macOS PDFKit/Swift，CI 环境可能没有；没有封面时书架会显示文字封面。
  document.querySelector('.book-card').click()
```

`waitFor` 的返回值被丢弃后又重新 `document.querySelector('.book-card')` 取一次 DOM：两次查询之间存在竞态（列表重渲染/虚拟滚动时可能返回 null），直接 `.click()` 会抛出 `Cannot read properties of null`，报错信息完全丢失真实原因。另外上面的注释谈的是“PDF 封面”，而紧邻的断言只检查了 `.book-card` 存在，并未检查封面，注释与代码不对应。建议复用 waitFor 的结果并使用可选链。

## 45. [high/bug] `tests/pdf-viewer-smoke.js:32`

```
const canvas = viewer.querySelector('canvas')
  await waitFor(() => canvas && canvas.width > 100, 'PDF 画布渲染')
  const error = viewer.querySelector('.inline-error')
  if (error) throw new Error(error.textContent)
```

“PDF 画布渲染”这条断言实际上是空过的：`<canvas>` 未显式设置尺寸时 `canvas.width` 默认为 300、`canvas.height` 为 150（见 `PdfOriginalView.tsx` 第 428 行，canvas 无条件渲染），所以 `canvas.width > 100` 在首次渲染真正发生之前就是 true，waitFor 立刻返回，CI 里没有 PDFKit/渲染失败时该用例依然通过。同时 `.inline-error` 只在等待之后检查一次，如果失败表现为 loading 常驻或渲染异常但 setError 晚到，就只会得到笼统的“等待超时”。建议把渲染完成、错误出现两者都放进同一个轮询里，fail-fast 输出真实错误文案。

## 46. [high/test] `tests/ui-smoke.js:439`

```
const closeOrganize = organizeModal.querySelector('button[aria-label="关闭"]')
  if (closeOrganize) closeOrganize.click()
```

`closeOrganize` 为空时静默跳过，下一行 `waitFor(() => !document.querySelector('.organize-modal'))` 会在 6 秒后抛出「关闭整理目录」超时，掩盖真实原因（按钮缺失/aria-label 变更）。与文件其余「先 assert 再 click」的写法不一致，请改成显式断言。

