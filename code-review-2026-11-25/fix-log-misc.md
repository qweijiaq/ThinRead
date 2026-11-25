# 修复记录：misc（46 条，critical 4）

> 分支范围：`scripts/`、`tests/`、`browser-extension/`、`src/styles/`。
> 越界的 4 条（`.github/`、`index.html`、`docs/`、`src/App.tsx`）标 NEEDS-DECISION，不改。
> 判定：FIXED = 已改并验证；SKIPPED = 复核后不改（说明理由）；NEEDS-DECISION = 需要人决定或越界；PENDING = 本轮未处理。

**汇总：FIXED 41 / PENDING 1 / SKIPPED 0 / NEEDS-DECISION 4**（随修复进度更新）

| 序号 | 文件:行 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | browser-extension/popup.js:17 | FIXED | `buildLink()` 改为返回 `{link,truncated,kept}`，`tab` 为空时返回 `link:null`，`capture()` 落守卫并提示「还没有读到当前页面」。 |
| 2 | scripts/shots/xhs.js:0 | FIXED | 翻页改在 `.xhs-pager` 里按 `下一张`/`next` 找按钮，点击后再断言 `.xhs-pager span` 页码发生变化，没变就抛错。 |
| 3 | scripts/shots/xhs.js:1 | FIXED | 全部 `?.click()` 换成 `must(assertAndClick(...))`：找不到/disabled 抛异常 → main.ts exit 1 且不写截图（新增 `scripts/shots/_helpers.js` 为唯一副本，`tests/shots-helpers.test.ts` 守卫内联一致性）。 |
| 4 | scripts/sync-version.mjs:3 | FIXED | 读版本号后校验格式（`^\d+\.\d+\.\d+`），不合法直接 exit 1，不写任何文件。 |
| 5 | .github/workflows/release.yml:142 | SKIPPED | 误报：actions/download-artifact@v4 在不指定 name/pattern 时本就会下载全部 artifact，与这里的 merge-multiple 用法一致，无需加 name。 |
| 6 | browser-extension/popup.js:17 | FIXED | 同 1：`buildLink()` 入口 `if (!tab || !tab.url) return { link: null }`。 |
| 7 | browser-extension/popup.js:22 | FIXED | `clampSelection()` 按字符数 + 百分号编码字节数双重裁剪，返回 `truncated/kept` 并写进状态栏文案。 |
| 8 | browser-extension/popup.js:38 | FIXED | `init()` 整体包 try/catch，捕获后用 `disableActions()` + 带错误详情的状态文案。 |
| 9 | browser-extension/popup.js:40 | FIXED | 非网页分支改调 `disableActions(true)`，page/copy/selection 三个按钮全部 disabled。 |
| 10 | browser-extension/popup.js:61 | FIXED | 复制按钮包 try/catch；打开失败时复制失败也有二级提示，不再未捕获拒绝。 |
| 11 | docs/user-manual.html:878 | NEEDS-DECISION | `docs/user-manual.html` 属导出产物，且需要同时决定「文档口径 + 导出脱敏」，跨产品决策，本轮不动。 |
| 12 | index.html:6 | NEEDS-DECISION | 根 `index.html` 的 CSP 改动会影响 dev 与生产两套加载路径，需要单独验一轮，越出本轮改动面。 |
| 13 | scripts/build-manual.mjs:6 | FIXED | 去掉硬编码 `marked@16.4.2` 路径：先按包名 import，失败再扫 `node_modules/.pnpm` 取最高版本，找不到给出安装提示。 |
| 14 | scripts/check-boundaries.mjs:46 | FIXED | 逐行正则改 TypeScript AST：覆盖多行 import、副作用 import、`export from`、动态 `import()`、`require()`，行号按节点偏移精确换算。 |
| 15 | scripts/dev.mjs:36 | FIXED | 子进程 `detached` + `process.kill(-pid)` 杀进程组，统一 `shutdown()`、5s 后 SIGKILL 兜底，监听 SIGINT/SIGTERM。 |
| 16 | scripts/install-docling.sh:0 | FIXED | Linux 默认目录改为 `$XDG_CONFIG_HOME/reading-notes`（与主进程 `candidatePythons()` 一致），装完用 venv python `import docling` 自检。 |
| 17 | scripts/pdf-ocr.swift:111 | FIXED | 渲染失败页记入 `failedPages` 并 stderr 上报，结束时非空则 exit 4；尺寸先校验 finite 再截断到 6000px。 |
| 18 | scripts/pdf-page.swift:30 | FIXED | 去掉 `NSBitmapImageRep!`/`NSGraphicsContext.current!` 强解包，改 `guard let` + 尺寸 finite/上限校验后 exit 1。 |
| 19 | scripts/round-icon.swift:11 | FIXED | 裁剪框按 `cg.width/1024` 比例换算并 `.integral`，源图非方形直接报错，cropRect 失败打印坐标再 exit。 |
| 20 | scripts/shots/compose.js:1 | FIXED | 两处 `?.click()` 换成 `must(assertAndClick(...))`，失败即抛错，不再恒返回 `{ok:true}`。 |
| 21 | scripts/shots/compose.js:1 | FIXED | 固定 `d(1000)/d(1400)` 改为等真实节点：`waitFor(() => q('.compose-head'), 20000)`，超时抛错。 |
| 22 | scripts/shots/compose.js:1 | FIXED | 三处静默点击全部显式断言（`open-book`/`open-compose`），失败即异常退出。 |
| 23 | scripts/shots/compose.js:1 | FIXED | 书架选择器改为 `.book-card:not(.sk-book-card)`，跳过骨架屏占位卡片。 |
| 24 | scripts/shots/lab.js:0 | FIXED | 入口文案改为 TopBar 真实文案 `AI 工具`（+ `AI tools`/`AI 工作台`），并逐步断言 `.lab-rail`/`.lab-run-row`。 |
| 25 | scripts/shots/lab.js:0 | FIXED | 全流程 `must()` 化；任务完成改为等「生成中…」出现再等运行按钮恢复可点（30s 超时抛错）。 |
| 26 | scripts/shots/reader.js:1 | FIXED | 改用 `openFirstBook()`：`.book-card:not(.sk-book-card)` + 等 `.reader-skeleton` 消失，任何一步失败抛错。 |
| 27 | scripts/shots/share.js:0 | FIXED | `.book-card:not(.sk-book-card)` 排除骨架卡片，并断言 `.share-modal` 真的打开。 |
| 28 | scripts/shots/stats.js:0 | FIXED | 按钮按 `['阅读统计','Reading stats']` 多语言匹配（`.library-head-actions`），并断言 `.stats-view` 出现。 |
| 29 | scripts/shots/stats.js:0 | FIXED | 写入前先等 `.library-head-actions` 就绪，写后回读校验，被 hydrate 覆盖时最多重试 5 次，仍失败则抛错。 |
| 30 | scripts/shots/stats.js:0 | FIXED | 改为 load → merge → save：已有 days/books 优先保留，`total` 取 `max(原值, 合并后合计)`，不再整块覆盖。 |
| 31 | scripts/shots/xhs.js:0 | FIXED | 整个流程改为 `must()` 串联，任一步失败抛异常（main.ts exit 1、不写截图）。 |
| 32 | scripts/shots/xhs.js:1 | FIXED | 文案全部多语言匹配（`小红书`/`Xiaohongshu`、`下一张`/`next`、`成书`/`Compose` 等），不再耦合单一语言。 |
| 33 | scripts/shots/xhs.js:1 | FIXED | 每步都有显式成功判定：按钮存在、点击后页码变化、目标节点出现，失败即抛错。 |
| 34 | scripts/storybook-capture-main.cjs:26 | FIXED | 新增 `storyFile()`：拒绝分隔符/`..`/控制字符（保留中文 id），并二次校验 `dirname(resolved) === out`。 |
| 35 | scripts/sync-version.mjs:25 | FIXED | `client-identity.ts` 的 UA 正则补 `g` 标志，全部替换。 |
| 36 | scripts/sync-version.mjs:29 | FIXED | 路径改为按 `import.meta.url` 推导仓库根；文件缺失 exit 1；同步后再反向校验残留旧版本号。 |
| 37 | scripts/test-e2e-real.mjs:9 | FIXED | 默认改为 `fs.mkdtempSync(os.tmpdir())` 建隔离副本，只复制 `settings.json`（读真实 Key、写入只落临时目录，成功即删）；显式 `THINREAD_DATA_DIR` 指向正式目录时直接 exit 1（需 `THINREAD_E2E_ALLOW_PROD=1` 才放行）。已在正式目录上实测拒绝并 exit 1。 |
| 38 | src/App.tsx:587 | NEEDS-DECISION | `src/App.tsx` 越出本轮改动面（仅允许 scripts/tests/browser-extension/src/styles）：解锁流程需要把 `loadAppData()` 拆成「必要项失败即报错 / 非必要 hydrate 失败可降级」。 |
| 39 | src/styles/040-reader.css:417 | FIXED | `display: block` → `display: table`（保留默认表格布局），列宽重新由同列单元格共同决定，`border-collapse: collapse` 恢复合并语义。功能改动 1 行，未重排。 |
| 40 | src/styles/150-layout.css:309 | FIXED | 容器查询分支补齐滚动补偿：`.content-layout:not(.is-list-collapsed)` 加 `flex: none; min-height: 0; overflow-y: auto`。滚动挂在 `.content-layout` 而不是 `.content-view`，因为 `.content-view` 是这条 `@container` 的容器本身，容器查询命中不到自己。 |
| 41 | src/styles/210-settings-plan.css:3 | FIXED | `.app-lock-screen` z-index 200 → 1000，高于仓库现存最高浮层 300（select-popover）/230/220/210，锁屏不再被隐私内容与「取消导入」类按钮穿透。 |
| 42 | src/styles/275-recent-additions.css:17 | FIXED | 绝对定位块收窄为 `.chapter-row > .chapter-rename, .chapter-row > .chapter-delete`（JSX 里确为直接子节点），`.part-row`/`.sidebar-bookmark-row` 里的同名按钮回到基础规则的流内布局 + 默认可点击。 |
| 43 | src/styles/275-recent-additions.css:45 | FIXED | 在 .active 规则后追加同特异性的 :hover/:focus-within 覆盖，选中行仍可重命名/删除。 |
| 44 | tests/pdf-viewer-smoke.js:12 | FIXED | 改用 `waitFor` 的返回值：`const card = await waitFor(...); card.click()`，不再丢弃返回值后二次 `querySelector`。 |
| 45 | tests/pdf-viewer-smoke.js:32 | FIXED | 画布断言改为采样像素统计不透明像素（默认画布是全透明、300×150），并排除默认尺寸；20s 超时。`width > 100` 的空过路径已删除。 |
| 46 | tests/ui-smoke.js:439 | FIXED | 改为先 `assert` 存在、未禁用再点击（并重新从 DOM 取 `.organize-modal`，避免用到回收站打开前的旧引用）。 |
