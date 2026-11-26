# low 待修：misc（65 条，仅 security + bug）

排序：security 优先，然后 bug，按文件路径。

## 1. [security] `.github/ISSUE_TEMPLATE/bug_report.yml:40`

```
- type: textarea
    id: logs
    attributes:
      label: 日志或截图
      description: 请先脱敏；不要粘贴完整书籍正文或 Key。
```

`logs` 字段的脱敏要求过于笼统，且未提示两类实际泄露面：1）阅读器/草稿/概念卡截图必然包含书籍正文，这正是顶部 markdown 与 privacy checkbox 想禁止的内容，但此处仅写「截图」二字，用户很可能直接贴整屏；2）日志与堆栈里常带绝对路径（含 macOS 用户名、外接卷名）和 provider 请求头，属于可识别的本地环境信息。另外该 textarea 没有 `render: text`，粘贴的日志会被 Markdown 渲染并吞掉缩进/特殊字符，反而降低可复现性。

## 2. [security] `.github/ISSUE_TEMPLATE/feature_request.yml:40`

```
- label: 我没有在描述里粘贴真实 API Key 或受版权保护的整本书正文
          required: true
```

本模板有三个自由文本字段（`problem`/`current`/`proposal`），提交者极可能顺手粘贴真实书籍正文、笔记导出或含密钥的配置片段，但这里直到最后的确认框才提醒，且确认文案只提到「API Key」和「整本书正文」，未覆盖 bug_report.yml 中明确列出的「笔记 / 备份文件」。建议在 body 开头补一个 `type: markdown` 提示（与 bug_report.yml 保持一致），并把查重提醒一并写上；同时把隐私确认文案对齐到笔记/备份场景。

## 3. [security] `browser-extension/popup.html:51`

```
<script src="popup.js"></script>
```

popup.html 未声明任何 CSP，`manifest.json` 里也没有 `content_security_policy.extension_pages`，目前完全依赖 Chrome MV3 的默认策略（`script-src 'self'; object-src 'self'`）。默认值虽然能挡住内联脚本，但一旦后续有人在本文件里加一行 `<script>…</script>` 或引用远端脚本/样式，就不会有任何显式约束提示，且 `executeScript` 注入回来的选区文本、标签页 title/url 都是攻击者可控数据（当前 `popup.js` 用 `textContent` 写入是安全的，这里请保持不要改成 `innerHTML`）。
建议显式加一行受限 CSP，把“只允许扩展自身脚本、禁止内联与 object”固化为文档化约束。

## 4. [security] `docs/user-manual.html:5`

```
<meta name="viewport" content="width=device-width, initial-scale=1" />
```

页面有大量指向各服务商控制台、ollama.com、readwise.io 等第三方站点的外链，未做任何 Referer 限制；与本项目「本地优先、隐私边界清晰」的定位不符（阅读行为与来源页会泄露给第三方）。建议加一行 meta 全局关闭 Referer。

## 5. [security] `scripts/build-manual.mjs:173`

```
'--no-sandbox',
```

渲染对象是仓库内自产的可信 HTML，macOS 上 `--headless=new --print-to-pdf` 并不需要关闭沙箱；无条件带 `--no-sandbox` 会移除进程隔离，一旦手册来源以后改为包含外部内容（marked 默认不回转义 markdown 里的原始 HTML，脚本也没有做任何 sanitization），文件读取/命令执行的影响面会被放大。建议默认不加，仅在确实需要的 CI 环境下由开关控制。

## 6. [security] `scripts/pdf-ocr.swift:31`

```
let width = max(1, bounds.width)
    let scale = 600 / width
```

封面缩放对畸形 mediaBox 没有保护。`scale = 600 / width` 只约束了宽度，高度按页面纵横比等比放大：若 PDF 的 mediaBox 是畸形/恶意构造的窄长页面（如 1×10000 pt），会得到 600×6,000,000 的请求尺寸，`page.thumbnail(of:for:)` 会尝试分配超大位图导致内存暴涨/进程被杀（`extractPdfCover` 虽有 60s 超时兜底，仍会造成长时间卡顿）。建议对最终 size 的宽、高分别设置绝对上限（如 4096 px），超出时按比例再缩一次。

## 7. [security] `src/styles/160-relation-graph.css:585`

```
.relation-canvas .react-flow__node:focus-visible .relation-node-dot {
  stroke-width: 3;
}
```

**焦点可见性（可访问性）不足**：`.relation-node { outline: none }` 加上这里的 `outline: none`，把 React Flow 节点原本的焦点轮廓完全去掉，焦点态仅剩 `stroke-width: 1.5 → 3`。对 `kind-place` / `kind-concept` 节点（描边色是 `--line-strong`，纸色主题下约 #d5cfc2）来说，这条浅灰加粗环在纸色背景上对比度极低，键盘用户无法判断焦点位置，不满足 WCAG 2.4.7 / 1.4.11。建议焦点时同时改变描边颜色为 `var(--accent)` 或叠加 `--focus-ring`。

## 8. [security] `src/styles/220-code-verify.css:345`

```
.citation-fields input:focus {
  border-color: var(--accent);
}
```

输入框 `outline: none` 后，焦点反馈只剩 `border-color` 从 `--line`(#e6e2d8) 变为 `--accent`，1px 边框的色差在浅色纸面上非常微弱，键盘用户难以判断当前焦点；而本文件内其它可交互元素（`.code-block-action:focus-visible`、`.reader-image-action:focus-visible`）都给了 2px 轮廓，标准不一致。建议改用 `:focus-visible` 并复用 foundation 中已有的 `--focus-ring`。

## 9. [bug] `scripts/build-electron.mjs:7`

```
sourcemap: true,
```

**sourcemap 与打包配置不一致**：这里始终输出 `main.cjs.map` / `preload.cjs.map` 并在产物末尾留下 `//# sourceMappingURL=` 注释，但 `package.json` 的 `build.files` 中有 `"!**/*.map"`，会把地图文件从安装包中排除。结果是：正式包里存在指向不存在文件的 sourcemap 引用，崩溃堆栈无法还原到 TS 源码，排障时容易误判；此外 `dist-electron/` 目录构建前无清理，历史产物（含旧 `.map`）可能残留并被 `dist-electron/**/*` 规则带入打包。建议按环境区分：dev 保留 sourcemap，release 关闭（或显式把 map 纳入发布通道），并在构建前清空 `dist-electron`。

## 10. [bug] `scripts/capture-storybook.mjs:62`

```
const delta = Math.max(
      Math.abs(before[index] - after[index]),
      Math.abs(before[index + 1] - after[index + 1]),
      Math.abs(before[index + 2] - after[index + 2]),
    )
```

maxDelta 只比较 RGB，完全忽略 alpha 通道：一个透明像素与一个同色不透明像素会被报成“最大色差 0”，与 pixelmatch 判定出的差异相互矛盾，日志会误导排查。另外这段全图遍历与紧随其后的 pixelmatch 重复扫了同一批像素（20 张 1440×1000 图即两次全量遍历 + 两份 ImageData），可考虑只保留一次遍历或直接从 diff 结果统计。还有 `sizeChanged` 分支返回 `ratio: 1, maxDelta: 255`，最终日志会打印“100.00% 像素不同”，建议单独提示“尺寸变化”。

## 11. [bug] `scripts/capture-storybook.mjs:112`

```
const port = typeof address === 'object' && address ? address.port : 0
const url = `http://127.0.0.1:${port}`
```

`address` 为 null 时（listen 已失败/已关闭）静默退化成端口 0，随后把 `http://127.0.0.1:0` 作为 SB_URL 传给 Electron 子进程，只会表现为“所有截图都是空白/加载失败”，排查成本很高。这里应当直接报错退出，而不是构造一个无效 URL。

## 12. [bug] `scripts/capture-storybook.mjs:115`

```
const outputDir = CHECK ? CURRENT : OUT
```

非 `--check`（更新基线）模式下 Electron 子进程是边截图边直接覆写 `OUT`：若中途崩溃或某个 story 渲染失败导致 code !== 0，`OUT` 里会留下“一部分新、一部分旧”的基线集合，后续 `--check` 结果不可信且难以发现。建议更新基线时同样先写入临时目录，子进程全部成功后再原子替换 `OUT`。

## 13. [bug] `scripts/capture-storybook.mjs:132`

```
server.close()
```

`server.close()` 只停止监听，不会销毁已经建立的 keep-alive 连接；Electron 渲染进程残留的连接会让事件循环继续存活（最长可达 keepAliveTimeout），在 `--check` 通过的路径上没有 `process.exit`，脚本可能延迟退出甚至挂住。建议先 `closeAllConnections()` 并 await 关闭完成。

## 14. [bug] `scripts/check-boundaries.mjs:40`

```
const text = fs.readFileSync(file, 'utf8')
```

`walk`/`checkFile` 里所有同步 IO 都没有 try/catch：任意一个文件读失败（权限、被截断的软链接、超长行导致的内存问题）都会抛出未捕获异常，进程以原始堆栈退出，而不是输出 `[check:boundaries]` 风格的可读错误，CI 日志会很难定位是哪个文件出问题。建议对单文件读取包 try/catch，把失败信息 push 进 errors（例如 `${relative} 读取失败：${error.message}`），让一次运行能报告全部问题。

## 15. [bug] `scripts/docling-parse.py:96`

```
return bool(re.fullmatch(r"[0-9ivxlcdm]{1,5}", value.strip(), re.IGNORECASE))
```

`is_page_number` 用 `[0-9ivxlcdm]{1,5}` 做 fullmatch，会把仅由罗马数字字母组成的英文单词误判为页码：`civil`、`civic`、`mill`、`mild`、`ill`、`lid`、`did`、`id`、`vim` 等全部命中（均在 5 字符内）。命中后 `is_noise_text` 返回 True，主循环直接丢弃该条目，造成独立成段的短标题/图注/索引词被删。建议收紧为：纯数字，或罗马数字只允许 `ivxlcdm` 的合法组合（如 `^(?=[ivxlcdm]+$)M{0,2}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$`），并且要求整段文本长度极短（≤4）时才算页码。

## 16. [bug] `scripts/docling-parse.py:247`

```
"done": int(getattr(event, "completed_pages", 0)),
                        "total": int(getattr(event, "total_pages", 0)),
```

进度回调本身没有异常保护：`getattr(event, "completed_pages", 0)` 只在属性缺失时取默认值，若 Docling 该版本事件里属性存在但为 `None`（或字段名不同、类型为字符串），`int(...)` 会抛 `TypeError`/`ValueError`。回调是在转换线程内部被调用的，异常会中断整本（可能耗时数分钟）的解析，最终导致用户看到“深度解析失败”。进度信息属于非关键路径，建议整段 `try/except Exception: pass`（或至少包住 `int()` 转换）后再 print。

## 17. [bug] `scripts/docling-parse.py:419`

```
"pageCount": len(doc.pages),
```

当使用 `--pages 1-20` 做局部解析时，`doc.pages` 只包含被转换的那一段页面，`len(doc.pages)` 会得到子集页数（如 20），而 `page-marker` 与 `picture` 的 `alt` 里用的 `item_page(item)` 仍是全书绝对页码；主进程把这个值当作 `pageCount` 存入书籍元信息，会造成阅读器的总页数/进度与正文页码标注不一致。建议以 `len(pdf_doc)`（整份 PDF 页数）为准，或把 `page_range` 起点一并写进输出结构供上层换算。

## 18. [bug] `scripts/i18n-inventory.mjs:18`

```
if (file.endsWith('lib/i18n.ts')) return 0
```

`file.endsWith('lib/i18n.ts')` 使用正斜杠硬拼路径，而 `file` 由 `path.join` 生成：在 Windows 下是 `src\lib\i18n.ts`，该排除条件失效，i18n 自身文件里的中文（以及 `reading-notes-locale` 等 key）会被当成待翻译文案写进清单。同理，`byFile` 的 key 会带平台分隔符，导致 CI（macOS）与本地（Windows）产出的 JSON 结构不一致、无法 diff。

建议归一化后再比较，并把排除清单抽成常量（可考虑同时排除 `src/lib/locales/`）。

## 19. [bug] `scripts/pdf-ocr.swift:79`

```
for index in 0..<node.numberOfChildren {
        rows.append(contentsOf: outlineRows(node.child(at: index), depth + 1))
    }
```

递归遍历书签没有深度/节点上限。`outlineRows` 对 `document.outlineRoot` 做无限制深度递归，而 PDF 树结构来自外部文件：畸形或恶意构造的书签（自引用父子关系、极深嵌套）会造成无限递归 → 栈溢出崩溃，同时 `rows` 也可能无界增长使 meta 单行 JSON 过大。建议加一个最大深度（例如 32）与最大条目数上限，超限时停止递归。

## 20. [bug] `scripts/pdf-page.swift:22`

```
guard let document = PDFDocument(url: url), let page = document.page(at: pageNumber - 1) else {
    FileHandle.standardError.write("cannot open pdf page\n".data(using: .utf8)!)
    exit(1)
}
```

文档打不开、页面越界（pageNumber > document.pageCount）、加密 PDF 未解锁这三种情况都被合并成同一句 "cannot open pdf page" + exit(1)，调用方 `electron/ai/lab.ts:1120` 会把详情直接拼进用户提示，排查时无法区分“文件损坏”和“请求了不存在的页”。建议分别输出并在越界时提示总页数（可用不同 exit code，便于上层映射文案）。

## 21. [bug] `scripts/round-icon.swift:43`

```
guard let png = rep.representation(using: .png, properties: [:]) else { fatalError("png") }
try png.write(to: URL(fileURLWithPath: dst))
```

顶层 `try` 抛出时只有系统默认的 `Error Domain=NSCocoaErrorDomain Code=4 …` 这类信息，不会指明是 `dst` 的哪个路径失败（目录不存在/只读卷/权限不足都很常见，例如 `build/` 目录尚未创建时就运行本脚本）；同时非原子写入在打包中断时可能留下半截 PNG。建议捕获错误并附带路径信息，使用 `.atomic` 写入。

## 22. [bug] `scripts/shots/library.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));await d(1200);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

直接 `e.remove()` 删除的是 React 托管的节点（`.inline-notice` 是由 `{notice ? <div className="inline-notice">…</div> : null}` 条件渲染出来的）。在 React 之外移除其管理的 DOM 子树，可能在后续该 notice 状态变更/组件卸载时触发协调异常（NotFoundError）或残留孤儿引用；`.toast` 这类通用类名还可能命中无关节点。截图脚本虽然是一次性执行，仍建议改为可见性屏蔽（`style.display='none'` / 加 `data-shot-hidden` 属性），既能达到截图效果又不动 DOM 树结构。此外整段逻辑压缩成一行、无任何注释，建议至少补一行说明“用途：截图前清除干扰通知”，否则后续维护者无法判断 1200ms 与这些类名的来源。

## 23. [bug] `scripts/shots/stats.js:0`

```
const key=(off)=>{const t=new Date();t.setDate(t.getDate()-off);
```

`key(off)` 每次调用都重新 `new Date()` 取当前时间作为基准，而循环内 `total += v` 与 `days[key(i)] = v` 是分别累加/赋值的：若脚本恰好跨越本地午夜（或 DST 切换日），两次 `new Date()` 属于不同日期，`key(i)` 可能撞到同一个键，`days` 被覆盖而 `total` 仍双份累加，导致 `total !== sum(days)`（app 的 `mergeStats` 用 `Math.max` 取 total，会把这个不一致长期保留在数据里）。应在循环外固定一个基准时间。

## 24. [bug] `scripts/shots/xhs.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('.chapter-head button')].find(b=>b.textContent.trim()==='小红书')?.click();await d(1500);document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textC
```

空值安全：`b.textContent` 的 TypeScript 类型是 `string | null`（节点未挂载/为注释节点时为 `null`），直接 `.trim()` 存在潜在 `TypeError`，会让整段脚本抛错并返回 `Promise` rejection（而调用侧往往不校验，直接产出空图）。建议写成 `(b.textContent ?? '').trim()`，并对 `document.querySelector` 结果统一判空。

## 25. [bug] `scripts/storybook-capture-main.cjs:33`

```
app.quit()
```

**退出方式不明确且窗口未释放（bug）**

`app.quit()` 是优雅退出：若 GPU/工具子进程或某个句柄仍在事件循环里（CI 常见），进程可能迟迟不退出，父脚本 `capture-storybook.mjs` 正在 `await child.on('exit')`，会直接卡死整个校验任务；同时循环结束后窗口从未 `destroy/close`。既然此处已经拿到全部结果，建议显式关闭窗口并用 `app.exit(0)` 保证退出码确定。

## 26. [bug] `src/App.tsx:1536`

```
onCancel={() => void bridge.cancelBookImport()}
```

多处对返回 Promise 的 IPC 调用只加 `void` 而没有 `.catch`：`bridge.cancelBookImport()`（此处）、TaskCenter `onCancel` 里的 `cancelGeneration/cancelFormat/cancelBookCompose/cancelTranslation/cancelOcrImport`、`onDismiss` 里的 `bridge.dismissAiJob(id)`、以及 `shelfActions.current.refreshBookmarks` 中的 `void refreshBookmarks(bookId)`。取消失败（主进程任务已结束、IPC 通道异常）会产生 unhandled rejection，用户点了“取消”却看到任务仍在跑且没有任何反馈。建议统一包一层 `.catch((err) => setToast({ kind: 'error', text: messageOf(err) }))`。

## 27. [bug] `src/styles/020-shell.css:9`

```
padding: 0 16px 0 92px;
```

左侧 92px 是为 macOS 红绿灯预留的固定值，但 `electron/main.ts:281` 中只有 darwin 才用 `titleBarStyle: 'hiddenInset'`，非 mac 走 `'default'`（有原生标题栏、没有红绿灯）。此时这 92px 会变成纯空白，把 wordmark/书名/导航整体右推，窗口宽度紧张时更容易挤掉右侧 `topbar-right` 的按钮。建议把该内边距抽成变量并按平台加类（例如主进程注入 `html.is-mac`），默认值取小：

## 28. [bug] `src/styles/020-shell.css:14`

```
user-select: none;
  position: relative;
```

`user-select: none` 写在 `.topbar` 上会被所有后代继承，而下面第 21 行又显式允许 `.topbar input` 存在。Chromium/WebKit 中，编辑控件继承到 `user-select: none` 时虽然仍可输入，但无法用鼠标/双击/Shift+方向键选中文本（这是常见的输入框选中失效坑）。建议显式恢复表单控件的可选中文本。

## 29. [bug] `src/styles/030-sidebar.css:11`

```
.sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
```

`.sidebar` 是 `flex-direction: column` 且带 `min-height: 0` 的容器，但 `.sidebar-head`、`.sidebar-meta`、`.sidebar-progress`、`.hidden-chapters` 这些固定高度的块都没有声明 `flex-shrink: 0`（默认 shrink=1）。由于 `.chapter-list` 的 `flex: 1` 等价于 `flex-basis: 0`，它不参与负空间收缩，窗口高度很矮（例如把窗口拉到接近最小高度、或侧栏被折叠到小尺寸）时，收缩压力全部落在这些头部块上：`.progress-track` 是空 div，`min-height: auto` 解析为内容高度 0，会被直接压扁到看不见，阅读进度条在窄窗口下会消失。建议给头部/元信息/进度/底部按钮统一加 `flex: 0 0 auto`。

## 30. [bug] `src/styles/030-sidebar.css:33`

```
.chapter-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
```

`.chapter-list` 是唯一内部滚动容器，但缺少两点：
1. `scrollbar-gutter: stable`——`010-foundation.css:160` 自定义了 `::-webkit-scrollbar { width: 12px }`，Chromium 在自定义滚动条下会渲染为常驻（非 overlay）滚动条，因此章节是否溢出会导致行内容宽度突变 12px，标题在“多章/少章”的书之间出现错位抖动；同时右侧操作按钮（`275` 里 `right: 4px`）会被滚动条压住一部分。
2. `overscroll-behavior: contain`——滚到列表底部后滚动链会继续向外传递，建议显式阻断（`body` 的 `overscroll-behavior: none` 不覆盖嵌套滚动容器）。

## 31. [bug] `src/styles/040-reader.css:15`

```
.reader-wrap ::selection {
  background: var(--accent-soft);
}
```

这里绕过了本文件自己建立的主题钩子：`.reader-wrap` 已声明 `--reader-accent-soft: var(--accent-soft)`，但该变量在全文（含其它样式表）从未被消费，属于死变量；`::selection` 直接取了全局 `--accent-soft`。一旦某个主题想只覆盖 `--reader-accent-soft`（例如与 `--reader-accent` 配套的更浅的选中底色），选中高亮不会跟随，形成“定义了却无效”的假象。建议改为 `background: var(--reader-accent-soft)`；若确实不需要该钩子，则删除声明以免误导。

## 32. [bug] `src/styles/050-notes-panel.css:388`

```
.note-card.kind-condensed .markdown {
  max-height: 500px;
  overflow-y: auto;
```

在已经可纵向滚动的 `.notes-panel` 内再嵌一层 `overflow-y: auto`，macOS 双指滚动会出现“内层滚到底后外层不接力/反向劫持”的滚动陷阱；另外固定 `max-height: 500px` 不随面板/窗口高度变化，矮窗口下会挤出无意义的小滚动条。建议至少加 `overscroll-behavior: contain` 并用视口单位或 flex 约束高度。

## 33. [bug] `src/styles/050-notes-panel.css:563`

```
.expansion-trigger:hover {
  background: var(--paper-2);
  border-color: var(--accent);
}
```

`:hover` 规则未排除 `:disabled`，禁用状态下鼠标悬停仍会出现“可点击”的高亮背景与强调色边框，与下面的 `opacity: 0.6` 语义冲突（AI 生成中/配额受限时误导用户）。

## 34. [bug] `src/styles/060-library.css:60`

```
writing-mode: vertical-rl;
  text-orientation: upright;
  overflow: hidden;
```

**竖排书脊文字过长会被静默裁切**

`writing-mode: vertical-rl` + `flex: 0 0 68px` + `overflow: hidden` + `letter-spacing: 0.14em`，书脊只能容纳一条竖列，稍长的书名会被直接切掉且无法出现省略号（vertical-rl 下 `text-overflow: ellipsis` 不可靠）。用户看到的是“书名被截半”的效果。建议由组件侧限制书脊文本长度（如截断为 N 字并加 “…”），或降低 letter-spacing / 允许换列。

## 35. [bug] `src/styles/060-library.css:158`

```
.welcome-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
```

**`.welcome-grid` 固定 3 列且无窄窗口降级**

与相邻 `.book-grid` 使用 `repeat(auto-fill, minmax(...))` 不同，这里是硬编码 `repeat(3, 1fr)`，而全文件及后续覆盖（250-visual-upgrade.css:723 只改 gap/margin）都没有任何 `@media` 断点。Electron 窗口可缩放到较窄尺寸（如 <700px）时，三段中文说明（见 Library.tsx welcome-grid）会被压成极窄列，行高剧增、与 `margin-top: 62px` 的版式预期完全不符。建议用 `auto-fit + minmax` 自适应换行。

## 36. [bug] `src/styles/070-dialogs.css:488`

```
font-family: var(--mono, monospace);
```

`--mono` 在整个项目中未被定义（`010-foundation.css` 提供的是 `--font-mono: 'SFMono-Regular', Menlo, Consolas, monospace`），因此 `var(--mono, monospace)` 永远走 fallback，模型名/价格这类等宽对齐内容拿不到项目选定的 Menlo 栈，且不同平台字形宽度不一致会破坏 `.price-row` 三列对齐的观感。应引用正确 token。

## 37. [bug] `src/styles/070-dialogs.css:1246`

```
.toast {
  position: fixed;
  top: 66px;
```

toast 是展示模型调用/AI provider 失败信息的地方，这类文本常包含长 URL 或无空格的英文错误串；`.toast` 只给了 `max-width: 620px`，没有换行策略，长串会溢出圆角容器边界（同文件对 `.field-hint`、`.modal-meta` 已用 `word-break: break-all`）。建议对文本节点补 `overflow-wrap: anywhere;`。

## 38. [bug] `src/styles/100-qa-echoes.css:65`

```
.qa-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 2px 8px;
```

滚动容器缺少项目里已有的两项防护：`overscroll-behavior: contain`（见 150-layout.css:283/403、220-code-verify.css:110）和 `scrollbar-gutter: stable`（见 150-layout.css:294、270-deep-components.css:52/101/125）。此处右侧 padding 仅 2px，会话从“空态”变为“有消息”时才出现 12px 滚动条，气泡宽度会突变抖动；滚到列表末尾还会链式带动外层工作区滚动。`.echo-current` / `.echo-side` 同样问题。

## 39. [bug] `src/styles/110-listen.css:95`

```
.listen-head p {
  margin: 4px 0 0;
  max-width: 280px;
```

书名/章节标题被硬编码 `max-width: 280px` 截断：`.listen-head` 是 `justify-content: space-between`，右侧 `.listen-controls` 又是 `flex: none`，在 780px 面板里标题实际可用宽度远大于 280px，长章节名会被无谓地省略号截掉（用户无法看到完整标题，也没有 title 提示）。建议改为让标题区 `min-width: 0; flex: 1` 自适应剩余宽度，由 ellipsis 按真实可用宽度截断。

## 40. [bug] `src/styles/110-listen.css:199`

```
.listen-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
```

`.listen-body` 是模态内的滚动容器，但缺少 `overscroll-behavior: contain`：当句子列表滚到顶/底后继续滚动，滚轮会“链式传递”到底层的阅读页（`.listen-backdrop` 之下），导致朗读面板保持不动而正文背景被滚走。项目在其他滚动容器上已有此约定（`150-layout.css:283/403`），建议保持一致。

## 41. [bug] `src/styles/120-knowledge-map.css:183`

```
.map-node.is-dim {
  opacity: 0.14;
}
```

淡出过渡声明在子元素 `.map-node circle` 上，但 `is-dim` 的 `opacity` 施加在 `.map-node` 包裹层（div），该层没有任何 transition。结果是节点变暗/恢复是瞬间跳变，与连线（190 中 `.map-edge` 包裹层已声明 `transition: opacity`）行为不一致，说明当初的过渡意图没有落地。

## 42. [bug] `src/styles/120-knowledge-map.css:306`

```
.map-empty {
  position: absolute;
  inset: 0;
  display: grid;
```

`.map-empty` 用 `position:absolute; inset:0` 铺满 `.map-stage`，但没有声明 z-index/pointer-events。React Flow 容器是 `position:absolute; inset:0; z-index:1`（190-map-flow.css 第 3-8 行），会绘制在这段空态文案之上，文案被画布背景点阵覆盖、且无法选中/复制；同时这个铺满的 `<p>` 会拦截指针事件，影响其下 pan/zoom 区域。同文件其他浮层（tooltip/legend/detail）都显式给了 z-index，此处遗漏。

## 43. [bug] `src/styles/130-ai-lab.css:28`

```
.lab-layout {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 230px minmax(0, 1fr);
```

Lab 区域缺少窄视口回退。本文件只给 compose 写了 `@media (max-width: 980px)`，而 `.lab-layout` 固定 `230px + minmax(0,1fr)`，叠加 `.lab-view` 左右 36px 内边距与 `.lab-main` 的 26px 内边距，窗口收窄到 980px 以下时主内容区不足 ~600px，`lab-tool-head`（标题+分组胶囊两端对齐）与 `lab-run-row` 会明显挤压。150-layout.css:261 的 `is-rail-collapsed` 只覆盖手动折叠场景，不会随窗口尺寸自动生效。建议补一条窄屏 media query（自动折叠 rail / 收窄 padding）。

## 44. [bug] `src/styles/130-ai-lab.css:158`

```
.lab-book-chips button {
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--white);
  color: var(--ink-soft);
  font-size: 11px;
  padding: 4px 9px;
}
```

书名 chip 没有溢出保护。`lab.book-chips` 渲染的是导入书籍标题（EPUB/网页/微信读书来源），标题可能极长且含不可断字符串；在 `flex-wrap` 容器里单个超长 chip 会撑破 `.lab-sources` / `.lab-main`，出现横向溢出与截断错位。建议限制最大宽度并允许断词。

## 45. [bug] `src/styles/160-relation-graph.css:674`

```
.relation-edge-detail {
  position: absolute;
  bottom: 12px;
  left: 50%;
```

**与 React Flow MiniMap 的固定位置重叠**：MiniMap 以默认 bottom-right 停靠（组件里 148×104），而本面板 `bottom: 12px` 居中、宽度 `min(520px, calc(100% - 32px))`。由于 `.react-flow` 自身是 `z-index: 1` 的独立层叠上下文，这里 `z-index: 3` 会让边详情整块盖住小地图：在画布宽度小于约 840px 时（非全屏的双列布局很常见），小地图会被完全遮挡，用户点选边后就再也看不到全局位置。建议给小地图显式 `position: top-right`（或 bottom-left），或让详情面板避让。

## 46. [bug] `src/styles/170-tasks-data.css:59`

```
.task-row {
  padding: 9px 0;
  border-top: 1px solid var(--line);
}
.task-row:first-of-type {
  border-top: 0;
}
```

`:first-of-type` 匹配的是“同类型（div）的第一个兄弟元素”，而 TaskCenter.tsx 中 `.task-center-panel` 的第一个 div 子节点是 `.task-center-head`（有用量信息时还有 `.task-usage`），`.task-row` 都是 div，因此没有任何 `.task-row` 能命中该规则，首行任务上方会多出一条分隔线（与 head 的 margin-bottom 叠成双线）。建议改用“下边框 + 最后一行去掉”的写法，与 DOM 顺序无关。

## 47. [bug] `src/styles/180-pdf-xhs.css:78`

```
.pdf-toolbar-controls input {
  width: 48px;
  padding: 3px 5px;
```

`PdfOriginalView.tsx` 中页码输入框是 `type="number"`，Chromium 默认会在内部渲染上下调节箭头；这里宽度只有 48px 且 `text-align: center`，spinner 会挤占空间导致数字被裁切/偏移，且全项目没有任何 `::-webkit-inner-spin-button` 复位。建议隐藏 spinner 或加宽输入框。

## 48. [bug] `src/styles/180-pdf-xhs.css:125`

```
.pdf-rendering {
  position: absolute;
  top: 10px;
  right: 16px;
```

`.pdf-rendering`（以及上面的 `.pdf-status`）用 `position: absolute` 挂在可滚动的 `.pdf-canvas-wrap` 上，其包含块是滚动容器的 padding box，因此它们会随内容一起滚动：放大后向右/向下滚动，“渲染中”徽标与状态提示就离开了可视区，用户看不到加载反馈。建议把该徽标移到不参与滚动的 `.pdf-toolbar` 内，或在外层再套一个非滚动的定位容器（滚动条放在内层）。

## 49. [bug] `src/styles/180-pdf-xhs.css:321`

```
.xhs-warnings p {
  margin: 0;
  color: var(--accent);
  font-size: 11px;
  line-height: 1.65;
}
```

`XhsCarouselDialog.tsx` 中 `plan.warnings.map(...)` 会渲染多个 `<p>`，而这里把 `margin` 归零且容器既不是 flex/grid 也没有 gap，多条警告之间没有任何视觉间隔，只靠 1.65 行高区分，容易被误读成一段连续文本。建议容器使用 `display: grid; gap: 6px`（或给 p 设置底部外边距）。

## 50. [bug] `src/styles/190-map-flow.css:144`

```
max-width: min(520px, calc(100% - 220px));
```

`calc(100% - 220px)` 在窄舞台下会变成负值：min() 结果为负数时对 max-width 而言是非法值，会被钳到 0，导致边详情面板整体塌缩（文本不可读）。这个 220px 是为右下角落的 `.map-legend` 预留的一半宽度，但 legend 自身宽度随条目数量变化，窄窗口下依旧可能重叠。建议用 clamp 兜底最小宽度，并在窄容器下缩短或隐藏 legend。

## 51. [bug] `src/styles/190-map-flow.css:476`

```
background: color-mix(in srgb, var(--paper) 70%, #000 4%);
```

`color-mix(in srgb, var(--paper) 70%, #000 4%)` 两个百分比之和不是 100%，规范会做归一化（实际约为 94.6% paper + 5.4% black），因此得到的颜色几乎等于 `--paper`，达不到“比正文底略深”的预期；同时混入固定的 `#000` 在夜间主题（--paper 已接近纯黑）下几乎看不出层次。建议写成和为 100% 的形式或用主题变量。

## 52. [bug] `src/styles/200-manual-onboarding.css:202`

```
.manual-content table {
  width: 100%;
  margin: 12px 0 20px;
  border-collapse: collapse;
  font-size: 11.5px;
  line-height: 1.65;
}
```

`.manual-content table` 未声明 `table-layout`，会沿用 `.markdown table`（`150-layout.css:125`）的 `table-layout: fixed`，导致手册内所有表格各列等宽，长文本列（Key/下载页 URL、说明）与短文本列（档位、按键）分配相同的 205px 左右宽度，可读性差。建议显式恢复 `auto`。

## 53. [bug] `src/styles/200-manual-onboarding.css:220`

```
.manual-content img {
  display: block;
  width: 100%;
  height: auto;
```

`width: 100%` 会覆盖 `.markdown img { max-width: 100% }`（`150-layout.css:174`，特异性相同但本文件在后），把手册里的截图强制拉伸到版心宽度：任何原始宽度小于 820px 的配图都会被放大并变糊。此外这 15 张 `manual/*.png` 都没有占位比例，`height: auto` 会在图片陆续解码时反复改变滚动高度，配合 TOC 的 `scrollIntoView({behavior:'smooth'})` 会造成跳转位置漂移。建议不要强制 100% 宽。

## 54. [bug] `src/styles/210-settings-plan.css:66`

```
.settings-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 24px 10px;
}
```

抽屉内的滚动容器缺少 `overscroll-behavior: contain`（仓库在 `.ui-select-popover`、150-layout.css:283 等处已采用该写法）。滚动到底/顶时会发生滚动链传递，带动背后阅读区滚动，macOS 上还会出现橡皮筋回弹，抽屉视觉上“跑位”。同样问题见本文件的 `.reading-plan-days`。

## 55. [bug] `src/styles/220-code-verify.css:4`

```
--code-bg: color-mix(in srgb, var(--paper-2) 91%, var(--ink) 3%);
```

`color-mix()` 的百分比之和不等于 100%：`91% + 3% = 94%`。按 CSS Color 5 规范，当两个百分比同时给出时会被**归一化**为 96.8% / 3.2%，并不会保留剩余 6% 作为“未混合”的部分。因此这里实际得到的 `--code-bg` 比作者预期的更接近纯 `--paper-2`（ink 掺入量被放大且总权重被重算），与相邻 `--code-head-bg` 使用单百分比（自动补 18%）的写法风格也不一致，很容易误导后续维护者。建议明确写成总和 100% 的形式。

## 56. [bug] `src/styles/230-pdf-inline.css:284`

```
.pdf-page-stage {
  position: relative;
  display: inline-block;
  line-height: 0;
}
```

`.pdf-canvas-wrap` 是 `display:flex`（180-pdf-xhs.css:102），作为 flex item 的 stage 其 `inline-block` 会被块化；标注层用 `inset: 0` + 百分比定位来对齐 PDF 页面像素，目前能对齐仅因为 flex item 的自动最小尺寸（`min-width:auto`）恰好阻止了收缩。一旦有人给该链路加上 `min-width: 0`（常见于修溢出问题），stage 就会收缩而 canvas 仍按 JS 宽度渲染，标注框与页面内容错位。建议显式声明不参与伸缩。

## 57. [bug] `src/styles/230-pdf-inline.css:296`

```
.pdf-annotation-layer.is-annotating {
  pointer-events: auto;
  cursor: crosshair;
}
```

绘制新标注时该层 `pointer-events: auto`，但子项 `.pdf-annotation` 自身也是 `pointer-events: auto`，其 `onClick` 会调用 `selectAnnotation(item)`（PdfOriginalView.tsx:450）。因此当用户从已有标注框上按下并拖出新框时，抬手会触发旧框的 click，选中项被改回旧标注，刚画好的框丢失。建议绘制态下屏蔽已有标注的指针响应。

## 58. [bug] `src/styles/250-visual-upgrade.css:151`

```
.primary-button:disabled {
  opacity: 0.45;
  box-shadow: none;
}
```

禁用态未屏蔽 hover：Chromium 对 `button:disabled` 仍会匹配 `:hover`，所以禁用按钮被指针经过时背景仍会从 `var(--ink)` 变成硬编码的 `#000`（且 `.primary-button.is-danger:hover` 同理），给用户“可点击”的错误反馈；`transform: translateY(0.5px)` 的 :active 反馈也类似。`020-shell.css:89` 原实现靠 `cursor: default` 兜底，本文件重写后未保留该语义。

建议：把 hover/active 规则改为 `:hover:not(:disabled)` / `:active:not(:disabled)`，并在 `:disabled` 中显式声明 `cursor: not-allowed`（或 `pointer-events: none` 视交互需求）。

## 59. [bug] `src/styles/250-visual-upgrade.css:453`

```
.note-card.kind-summary,
.note-card.kind-claim,
.note-card.kind-question,
.note-card.kind-highlight,
.note-card.kind-thought {
  border-left-color: var(--line);
}
```

类型清单漏项：`050-notes-panel.css:378/381` 定义了 `.note-card.kind-point` 与 `.note-card.kind-condensed { border-left-color: var(--accent) }`（特异性 0,2,0），本条重置列表没有覆盖这两个 kind，因此“阅读区笔记卡”仍会残留黛蓝/赭红彩色边条，与本文件“不靠彩色边条建立层级”的设计目标冲突，也和下方已包含 `kind-condensed`/`kind-point` 的 `.library-note` 列表不一致。另外上方 `.note-card` 中 `border: 1px solid var(--line);` 之后又重复写了 `border-left: 1px solid var(--line);`，属冗余声明。

## 60. [bug] `src/styles/260-late-polish.css:341`

```
.notes-filters {
  position: sticky;
  top: 0;
  z-index: 5;
  margin: 0 0 6px;
  padding: 8px 0 4px;
  background: var(--paper);
}
```

吸顶筛选条的背景只覆盖自身 padding 盒，`margin: 0 0 6px` 的 6px 间隙不在背景范围内，下方卡片从 `.notes-filters` 底下滚过时，标题/文字会透过这条缝隙闪现（穿帮）。另外 `background: var(--paper)` 是硬编码的语义假设，一旦笔记库容器换成 `--white` 卡片底，吸顶条就会与周围背景割裂。建议把底部间距并入 `padding-bottom`，或用伪元素向下延展背景。

## 61. [bug] `src/styles/260-late-polish.css:560`

```
html.theme-night img {
  filter: brightness(0.88);
}
```

夜间主题对所有 `img` 一刀切降亮度：书封、概念卡插图、以及本身已经是深色底的图片都会被压暗，而且没有可豁免的选择器；同时 `filter` 会让元素生成新的包含块与层叠上下文，若将来出现绝对定位/混合模式的图片相关样式会被隐性影响。建议限定作用范围并提供豁免钩子。

## 62. [bug] `src/styles/270-deep-components.css:50`

```
.modal {
  max-width: calc(100vw - 32px);
  scrollbar-gutter: stable;
}
```

`100vw` 包含滚动条宽度，而实际可用视口在经典（非 overlay）滚动条下要更窄（Windows/Linux，以及 macOS 开启「始终显示滚动条」时）。再叠加本行同时启用的 `scrollbar-gutter: stable`（`.modal` 在 `070-dialogs.css` 中为 `overflow-y: auto`，确实生效），32px 的余量会被滚动条占掉一半，窄窗口下弹窗可能贴边甚至出现横向溢出。建议相对定位祖先取宽度（backdrop 已是 `inset: 0`），例如 `max-width: calc(100% - 32px)`。

## 63. [bug] `src/styles/270-deep-components.css:110`

```
.import-head h2,
.share-head h2,
.xhs-head h2 {
  overflow-wrap: anywhere;
}
```

对照上面 `.import-head > div, .share-head > div { min-width: 0 }` 的写法，`.xhs-head` 只补了 h2 的 `overflow-wrap`，没有给子项加 `min-width: 0`，也没有 `flex-wrap`。`.xhs-head` 在 `180-pdf-xhs.css:147` 是 `space-between` 的不换行 flex 容器，窄窗口下标题虽然能折行，但右侧操作区（`XhsCarouselDialog.tsx:355` 起的按钮/切换）仍会被挤压变形，与本页收口目标不一致。

## 64. [bug] `tests/pdf-viewer-smoke.js:37`

```
if (!pageInput || pageInput.value !== '1') throw new Error('PDF 页码没有从第一章开始')
```

错误文案措辞不准确：这里校验的是 PDF 的“页码”初始值，而不是章节，写成“第一章”会在失败日志里误导排查方向。另外 `throw new Error(...)` 丢失了实际值，建议带上 `pageInput.value`。

## 65. [bug] `tsconfig.json:15`

```
"isolatedModules": true,
```

`isolatedModules` 只强制“类型再导出必须写 `export type`”，但普通的 `import { SomeType } from "./x"` 仍会被 TS 认为合法；Vite 的构建实际由 esbuild 完成，它按单文件转译、无法判断某个具名导入是否为纯类型，一旦配合 `sideEffects`/ barrel 文件（`src/lib` 常见 index 汇总）就可能把类型导入降级成运行时导入，触发 “does not provide an export named ...” 之类的加载期错误。建议补充 `"verbatimModuleSyntax": true`，强制所有纯类型导入写作 `import type`，让 tsc 校验与 esbuild 的转译语义完全对齐（该选项与 `isolatedModules` 兼容，并隐含 `allowSyntheticDefaultImports`）。

