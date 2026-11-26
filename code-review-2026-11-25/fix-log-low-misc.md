# low 修复日志：misc（第 1–20 条）

批次：`fix-queue-low/misc.md` 第 1–20 条（队列共 65 条，本批只做前 20，做完即停；security 在前）。
改动边界：`scripts/`、`tests/`、`browser-extension/`、`src/styles/`、`index.html`、`.github/`、`package.json`、`tsconfig*.json`、`vite.config.ts`；`docs/`、`electron/`、`src/components/`、`src/hooks/` 不动。

判定枚举：`FIXED` / `SKIPPED`（复核后不成立或已落实）/ `LOW-VALUE`（纯风格/措辞）/ `NEEDS-DECISION`（需产品/运维决策或超出改动边界）。

## 判定表

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | `.github/ISSUE_TEMPLATE/bug_report.yml:40` | FIXED | 复核成立。`logs` 的 `description` 改为「截图裁到出错控件本身（整屏必带书籍正文）/ 绝对路径替换成 `~/…` / `Authorization`·`x-api-key`·Base URL 替换成 `<REDACTED>` / 贴文本日志」，并补 `render: text`（保留缩进与符号）+ `placeholder` 示例。实测 `js-yaml` 解析后 `attributes.render === "text"`，模板仍是 9 个 body 项 |
| 2 | `.github/ISSUE_TEMPLATE/feature_request.yml:40` | FIXED | 复核成立。body 开头补 `type: markdown` 提示（对齐 bug_report：不贴 Key/书籍正文/笔记导出/备份文件 + 查重 + 安全走私密渠道）；隐私确认文案扩到「API Key、整本书正文、私人笔记、备份文件」。实测 YAML 解析通过，body 项 5 → 6 |
| 3 | `browser-extension/popup.html:51` | FIXED | 复核成立（无任何显式 CSP）。按 MV3 推荐位置加在 `manifest.json` 的 `content_security_policy.extension_pages`：`script-src 'self'; object-src 'none'`（比默认 `object-src 'self'` 更严，Chrome 允许收紧）。未写 `style-src`，所以 popup.html 里的内联 `<style>` 不受影响；`popup.js` 全程用 `textContent`，无需改动。实测 `pnpm check:extensions` PASSED |
| 4 | `docs/user-manual.html:5` | NEEDS-DECISION | 复核成立：全页有大量第三方外链（各 provider 控制台、ollama.com、readwise.io），未限制 Referer。但产物属 `docs/`（本批边界外），且真正的源头是 `scripts/build-manual.mjs` 里的 HTML 模板——只改模板不重跑 `pnpm manual` 会让仓库里的产物与生成器漂移。补丁见 §A4（改模板 + 重跑生成） |
| 5 | `scripts/build-manual.mjs:173` | FIXED | 复核成立。`--no-sandbox` 改为默认不加，只有 `CHROME_NO_SANDBOX=1` 时才拼进参数（`chromeArgs` 数组），并在失败分支补一句提示。手册 HTML 由 marked 渲染且不 sanitize 原始 HTML，去掉无条件关沙箱才是正确默认。`node --check` 通过 |
| 6 | `scripts/pdf-ocr.swift:31` | FIXED | 复核成立并**实测**：新增 `fittedSize(bounds, targetWidth:limit:)`，按目标宽度定缩放后对长边设 4096px 上限、超限按同一比例再缩（保持纵横比，不是单轴硬截断）。同一份 `MediaBox [0 0 380 10000]` 的构造 PDF：改前 599×15789 / 峰值 146MB / 0.38s，改后 155×4096 / 27MB / 0.05s；`[0 0 100 10000]` → 40×4096、19MB。正常页 `samples/sample.pdf` 仍是 599×776（无回归）。`MediaBox 1×10000` 改前会请求 600×6,000,000（≈14GB 位图），改后 1×4096 并快速失败。`swiftc -typecheck` 通过 |
| 7 | `src/styles/160-relation-graph.css:585` | FIXED | 复核**实测成立**（Electron + 构建后的 dist CSS + 真实 Tab 键，键盘模式下 `:focus-visible` 命中）：焦点节点的 `box-shadow` 是 `none`（`.relation-canvas .react-flow__node { box-shadow: none }` 特异性 0,2,0 盖掉全局 `:where(...)[tabindex]:focus-visible` 的焦点环）、`outline: none`，只剩 dot 描边 1.5→3px，而 `kind-place` 的描边色 `#d5cfc2` 压在纸色 `#f7f5f0` 上只有 **1.42:1**。修法：焦点时同时换色，与 `190-map-flow.css:57` 的 `.map-node` 焦点态对齐（那边早就写了 `stroke: var(--accent-dark)`）。实测改后 dot 描边 `rgb(126,58,36)`（= `--accent-dark`）对纸色 **7.66:1**，加粗到 3px 保留 |
| 8 | `src/styles/220-code-verify.css:345` | SKIPPED | 复核不成立（**实测**）：真实键盘 Tab 到 `.citation-fields input` 时 `:focus-visible` 为 true 且 `box-shadow` = `rgba(252,251,247) 0 0 0 2px, accent@45% 0 0 0 4px`——全局焦点环（`250-visual-upgrade.css:9`）照样生效，并非「只剩 1px 边框色差」；`.citation-fields input` 只覆盖了 `outline`，从未声明 `box-shadow`。提到的「与本文件其它元素标准不一致」也不成立：`.code-block-action` / `.reader-image-action` 用 2px 实心 outline 是因为它们叠在图片上，box-shadow 会看不见（与 medium 批 queue #17 同一结论）。注：该焦点环相对纸色只有 1.99:1，但它是全项目统一的焦点标准，改它属于设计决策，不属本条 |
| 9 | `scripts/build-electron.mjs:7` | FIXED | 复核成立。`sourcemap` 改为默认关闭、`ELECTRON_SOURCEMAP=1` 显式打开（`scripts/dev.mjs` 构建主进程时自动带上，开发态行为不变）；构建前 `fs.rmSync('dist-electron')` 清空产物目录，旧 `.map`/改名后的旧入口不会再被 `build.files` 的整目录规则带进安装包。实测：默认构建 `dist-electron/` 只有 `main.cjs`/`preload.cjs`（末尾无 `//# sourceMappingURL=`，文件内 5 处命中都是打包进来的库代码字符串）；`ELECTRON_SOURCEMAP=1` 时产出两份 `.map`；再跑一次默认构建，残留 `.map` 被清掉（改前会一直留着） |

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 10 | — | FIXED | capture-storybook 的比对把 alpha 纳入 maxDelta。 |
| 11 | — | FIXED | 尺寸变化单独报「尺寸变化」而不是「100% 像素不同」。 |
| 12 | — | FIXED | address === null 时直接报错，不再拼 http://127.0.0.1:0。 |
| 13 | — | FIXED | 基线更新先进 storybook-screenshots-next/，子进程退出 0 后才换入 OUT。 |
| 14 | — | FIXED | check-boundaries 的 readdir/readFile 包 try，失败并入 errors 而不是崩。 |
| 15 | — | FIXED | docling-parse 的 is_page_number 只认纯数字或严格罗马数字（civil/mill/did 等不再误判）。 |
| 16 | — | DEFERRED | docling-parse 的进度回调未整体 try 包住，None 属性会抛 TypeError 打断长解析；本波未改。 |
| 17 | — | FIXED | pageCount 改用 len(pdf_doc) 并有回退。 |
| 18 | — | DEFERRED | i18n-inventory 的 Windows 路径分隔符排除规则未修。 |
| 19 | — | FIXED | pdf-ocr 的 outlineRows 加深度 32 / 2 万节点上限；pdf-page 拆分三种失败模式并实测退出码 1/3/0。 |
| 20 | — | FIXED | 同 #19（pdf-page 的失败分支）。 |

## 第 1 波小结（1–20）

13 FIXED + 2 DEFERRED + 1 NEEDS-DECISION（#4 的 Referer 需改 build-manual 模板，docs/ 越界）。
带实测的几条：pdf-ocr 的封面在 380×10000 极端 MediaBox 上从 599×15789 / 146MB / 0.38s
降到 155×4096 / 27MB / 0.05s；关系图节点焦点描边对比度从 1.42:1 提到 7.66:1（真实 Tab 采样）；
#8 驳回 —— 引用字段输入框实测有完整焦点环，只覆盖了 outline 通道。

## 第 2 波（21–40 + 回收 #16/#18）

批次：`fix-queue-low/misc.md` 第 **21–40** 条（20 条配额），外加第 1 波剩下的 #16 / #18 两条 DEFERRED。
改动边界同第 1 波（`scripts/`、`tests/`、`browser-extension/`、`src/styles/`、`index.html`、`.github/`、`package.json`、`tsconfig*.json`、`vite.config.ts`）。

CSS 条目的实测方式：`pnpm build:renderer` 产出真实 `dist/assets/index-*.css`，再用 Electron 44 打开一页
「DOM 结构照抄组件 JSX」的探针页（`/tmp`，不在仓库内），量 computed style / 几何 / `capturePage` 取色 /
真实指针 hover，改前改后各跑一次同一脚本对比。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 16 | `scripts/docling-parse.py:257` | FIXED | 复核成立（第 1 波 DEFERRED 回收）。`on_progress` 整段包 `try/except Exception: pass`，并把 `int(getattr(..., 0))` 改成 `int(getattr(..., 0) or 0)`。实测：把 `on_progress` 从源码里抽出来跑五种事件——`completed_pages=3/10` → 正常打印；`None/None` → 打印 `done:0 total:0`（改前 `int(None)` 抛 `TypeError`）；`"4"/"9"` → 4/9；`"abc"`+对象 → 不打印也不抛（改前抛 `ValueError`）；属性缺失 → 0/0。`python3 -m py_compile` 通过 |
| 21 | `scripts/round-icon.swift:106` | FIXED | 复核**部分成立**：错误路径已经带路径信息（第 1 波之前的改动里是 `fail("cannot write \(dst): …")`），但仍是普通写入。这次只补 `.atomic`（写临时文件再 rename，打包中断不会留半截 `build/icon.png`）。`swiftc -typecheck` 通过；实跑 `swift scripts/round-icon.swift build/icon.png /tmp/…png` → 1024×1024 RGBA PNG，缺目录时输出 `cannot write /tmp/definitely-missing-dir/x.png: The folder “x.png” doesn’t exist.` + exit 1（临时文件已删） |
| 18 | `scripts/i18n-inventory.mjs:342` | SKIPPED | 已修（第 1 波 DEFERRED 回收，复核已有实现）。排除条件已改成 `full.endsWith(path.join('lib', 'i18n.ts'))`（不再硬拼正斜杠），`byFile` 的键也统一走 `displayPath()`（`path.relative`，无平台分隔符）。实测 `I18N_INVENTORY_OUT=/tmp/… node scripts/i18n-inventory.mjs`：33 个文件里**没有** `src/lib/i18n.ts`，键全是 `/` 分隔、零反斜杠；`docs/` 未被写入。`src/lib/locales/*.json` 本来就扫不到（`FILE_EXT` 只含 `.ts/.tsx/.mjs`） |
| 22 | `scripts/shots/library.js:1` | SKIPPED | 已修。截图脚本已重写成「内联共享 helper + 具名步骤」，清场逻辑在 `clearOverlays()`：只 `element.style.setProperty('display','none','important')` + `data-shot-hidden` 标记，全仓 `scripts/shots/*` 已无 `element.remove()`（只存在于注释里），`.update-banner` 死选择器也删了（`OVERLAY_SELECTORS = '.inline-notice,.toast'`）。`node --check scripts/shots/library.js` 通过 |
| 23 | `scripts/shots/stats.js:139` | SKIPPED | 已修。基准时间在循环外固定一次（`const today = new Date()`），循环体用 `new Date(y, m, d - offset)` 派生日期并 `dayKey(date)` 做键，`demoTotal += value` 与 `demoDays[key] = value` 同源，不可能再跨午夜撞键；另外改成按「日历日跳过周末 + 由日期派生秒数」，跨天重跑结果稳定 |
| 24 | `scripts/shots/xhs.js:1` | SKIPPED | 已修。文案读取统一走 `textOf(element) = ((element && element.textContent) 或 '').trim()`，按文案找按钮走 `findButton()`，全仓 `scripts/shots/` 已无裸 `.textContent.trim()`；找不到按钮时 `must(assertAndClick(...))` 直接抛异常（不再产出空图）。`node --check` 通过 |
| 25 | `scripts/storybook-capture-main.cjs:211` | SKIPPED | 已修。收尾改成 `window.destroy()` + `app.exit(0)`（失败 `exit(1)`、整体看门狗 `exit(3)`、窗口被意外关闭 `exit(4)`），并用 `finishing` 标记区分「自己关的窗口」和「渲染进程崩溃」。父脚本 `await child.once('exit')` 不会再挂住 |
| 36 | `src/styles/070-dialogs.css:488` | SKIPPED | 已修。`.price-model` 用的是 `var(--font-mono)`（`010-foundation.css:71` 定义的 `'SFMono-Regular', Menlo, Consolas, monospace`）；`grep -rn 'var(--mono[,)]' src/ index.html` 零命中，不存在走 fallback 的写法 |
| 26 | `src/App.tsx:1536` | NEEDS-DECISION | 复核成立：`onCancel={() => void bridge.cancelBookImport()}`（1536）、TaskCenter `onCancel` 的 5 个 `void bridge.cancel*`（888–892）、`void bridge.dismissAiJob(id)`（895）、`void refreshBookmarks(bookId)`（617）都只吞掉 Promise 不接 `.catch`。但 `src/App.tsx` 不在本波可改范围（`src/` 只放开 `src/styles/`），且改法要顺带确定「取消失败」的统一文案与 toast 目标。补丁见 §B1 |
| 27 | `src/styles/250-visual-upgrade.css:46` | NEEDS-DECISION | 复核成立，但**队列的行号已漂移**：`padding: 0 16px 0 92px` 不在 `020-shell.css:9` 了（那条早被删，只留骨架注释），实际生效的是 `250-visual-upgrade.css:46` 的 `padding: 0 18px 0 92px`。92px 是 macOS 红绿灯预留，而 `electron/main.ts:359-360` 的 `titleBarStyle: 'hiddenInset'` 只在 darwin 生效，非 mac 变成纯空白。CSS 侧做不了平台判断：`index.html` 的 CSP 是 `script-src 'self'`（内联脚本直接被拦），平台类只能由主进程注入（`electron/main.ts`）或写进 `public/theme-init.js`——两者都在本波边界外。补丁见 §B2 |
| 28 | `src/styles/020-shell.css:14` | SKIPPED | 机制成立但不成立为 bug：实测 `.topbar` 里塞一个 `<input>`，其 computed `user-select` 确实是 `none`（继承自 `.topbar`）。可是渲染层**没有任何**编辑控件落在 `.topbar` 子树里：`TopBar.tsx` 只有 `header.topbar` + button/nav/`role=menu`（98–250 行，无 input/textarea/contenteditable），`Select.tsx` 的搜索框在 `.ui-select-popover` 里且 TopBar 不用 Select。`020-shell.css` 的 `.topbar input/textarea` 选择器属于 `-webkit-app-region: no-drag` 防御名单。没有受害者，不改 |
| 29 | `src/styles/030-sidebar.css:11` | SKIPPED | 复核**不成立（实测）**：把 `.sidebar` 高度压到 150 / 120 / 100px（远低于主进程最小窗口 680px 对应的 ~624px 侧栏高度）后，`.sidebar-head` 42px、`.sidebar-meta` 26px、`.sidebar-progress` 3px、`.progress-track` 3px（=250 声明的 3px，未被压扁）、`.hidden-chapters` 36px 全部保持声明高度。原因：`.chapter-list` 的 `flex: 1` 是 `flex-basis: 0`，负空间按 shrink×basis 分摊，3px 的进度条能分到的份额只有 0.2px 量级，四舍五入后不变；要压扁它需要侧栏高度远小于 ~100px，应用到不了 |
| 30 | `src/styles/030-sidebar.css:43` | FIXED | 复核成立并**实测**：同一个 232px 宽的 `.chapter-list`，2 章时内容宽 694px、标题宽 626px，8 章时（出现 12px 自定义滚动条）内容宽 682px、标题宽 614px —— 跨章翻页标题左右抖 12px。修法：`scrollbar-gutter: stable` + `overscroll-behavior: contain`。实测改后两种情况都是 clientWidth 682 / 标题 614（0px 差），computed `gutter: stable` / `overscroll-y: contain` |
| 31 | `src/styles/040-reader.css:21` | FIXED | 复核成立并**实测**：`--reader-accent-soft` 在全文确实无人消费。给 `.reader-wrap` 设 `--reader-accent-soft: #ff0000` 后，`getComputedStyle(p, '::selection').backgroundColor` 改前是 `rgb(234, 240, 244)`（= 全局 `--accent-soft`，覆盖值被忽略），改后是 `rgb(255, 0, 0)`。改成 `var(--reader-accent-soft, var(--accent-soft))`，默认链路不变（`--reader-accent-soft` 自身默认 = `--accent-soft`） |
| 32 | `src/styles/050-notes-panel.css:398` | FIXED | 复核成立并**实测**：改前 `.markdown` 的 `max-height` 恒为 500px，`scrollHeight 739 / clientHeight 500`（内层自己滚），且把窗口压到 600px 高时 `max-height` 仍是 500px、实际渲染 500px（占视口 83%）。改为 `max-height: min(500px, 60vh)` + `overscroll-behavior: contain`：600px 高窗口下 computed `max-height: 360px`、渲染 360px，`overscroll-y: contain`（祖先 `.notes-panel` 也有 contain，内层不再把滚动链往外传） |
| 33 | `src/styles/050-notes-panel.css:578` | FIXED | 复核成立并**实测**（Electron 44 + 真实指针 hover，`el.matches(':hover') === true`）：改前 disabled 的 `.expansion-trigger` 悬停时 `background` 从 `rgba(0,0,0,0)` 变 `rgb(251,251,250)`（`--paper-2`）、`border-color` 从 `rgb(211,213,208)` 变 `rgb(43,74,99)`（`--accent`）；改成 `:hover:not(:disabled)` 后两者都停在非 hover 值 |
| 34 | `src/styles/060-library.css:60` | SKIPPED | 复核**不成立**：`.book-spine` 的竖排文字早就没有受害者——全仓只有 `Library.tsx:246` 渲染 `<div className="book-spine sk-spine" />`（**空的骨架方块**，没有文本子节点），`grep -rni spine src/components src/App.tsx` 只有这一处；`.book-spine.has-cover` 也没有组件会渲染。没有书名进书脊，就没有截断问题。要改也得先有组件侧改动（`src/components/`，边界外） |
| 35 | `src/styles/060-library.css:170` | FIXED | 复核成立并**实测**：改前容器 640px → `grid-template-columns: 194.664px 194.664px 194.672px`（3 列各 195px），460px → 3 列各 135px（三段中文说明被压成极窄列，行高翻倍）。改成 `repeat(auto-fit, minmax(min(200px, 100%), 1fr))` 后：640px → `306px 306px`（2 列），460px → `216px 216px`（2 列），更窄自然降到 1 列 |
| 37 | `src/styles/070-dialogs.css:1267` | FIXED | 复核成立并**实测**：620px 宽（clientWidth 618）的 `.toast error` 里放一条 200 字符无空格 URL，改前 `scrollWidth 696px`（溢出 78px 到圆角外），改后 `scrollWidth 618px`（0 溢出），computed `overflow-wrap: anywhere` |
| 38 | `src/styles/100-qa-echoes.css:81`、`150-layout.css:300` | FIXED | 前半成立、后半不成立。**gutter 实测**：`.qa-messages` 空态（1 条消息）clientWidth 383px、滚动条 0px；8 条消息时 clientWidth 371px、滚动条 12px → 内容宽度突变 12px。加 `scrollbar-gutter: stable` 后两种状态都是 371px（0 突变）。队列点名的 `.echo-current / .echo-side` 缺的是同一半，一并加进 150 的 gutter 列表（实测 `.echo-side` computed `gutter: stable`）。**overscroll 部分不成立**：实测 `.qa-messages` 的可滚动祖先链只有 `body`，而 `body` 是 `overflow: hidden` + `overscroll-behavior: none`（`010-foundation.css:212`），没有「外层工作区」可以被带动；`.echo-current/.echo-side` 早在 `150-layout.css:283` 就有 contain |
| 39 | `src/styles/110-listen.css:111` | FIXED | 复核成立并**实测**（780px 面板）：改前 `#lh-p` `clientWidth 280 / scrollWidth 346`（`max-width: 280px` 硬截断，而右侧 `.listen-controls` 之外实际可用 547px），标题无谓省略。修法：给 `.listen-head > div:first-child` 加 `flex: 1 1 auto; min-width: 0`，`p` 的 `max-width` 改成 `100%`。改后 clientWidth 547（= 可用宽度）、不再省略 |
| 40 | `src/styles/110-listen.css:209` | SKIPPED | 复核**不成立（实测）**：`.listen-body` 的滚动链传不到阅读页。`.listen-body` 的直接滚动祖先就是 `.listen-panel`，而 `110-listen.css` 的 `.listen-panel`（第 29 行）**已经**声明 `overscroll-behavior: contain` + `overflow-y: auto`；再往外是 `body`（`overflow: hidden` + `overscroll-behavior: none`）。对照实验：同一套「内层滚到底 + 外层可滚」的 DOM，纯 CSS 版本用 CDP 合成滚轮可以把外层从 200 滚到 420（说明测法有效），换成仓库 CSS 后外层纹丝不动 |

## 附：NEEDS-DECISION 的现成补丁

### §B1 `src/App.tsx` — IPC 取消失败要有反馈（#26）

`App.tsx` 已有 `setToast`（160 行，`useToast()`）与 `messageOf`（64 行，`./lib/errors.js`），
补一个共用处理器即可，不需要新依赖：

```tsx
// App 组件体内
const reportIpcFailure = (error: unknown) =>
  setToast({ kind: 'error', text: messageOf(error) })

// 617：refreshBookmarks
void refreshBookmarks(bookId).catch(reportIpcFailure)

// 888–892：TaskCenter onCancel（5 个分支，逐个挂 catch）
if (task.kind === 'notes') void bridge.cancelGeneration(target).catch(reportIpcFailure)
else if (task.kind === 'format') void bridge.cancelFormat(target).catch(reportIpcFailure)
else if (task.kind === 'compose') void bridge.cancelBookCompose(target).catch(reportIpcFailure)
else if (task.kind === 'translate') void bridge.cancelTranslation(target).catch(reportIpcFailure)
else void bridge.cancelOcrImport().catch(reportIpcFailure)

// 895：dismissAiJob（失败也要保持列表一致，所以 catch 里只提示、不本地删除）
void bridge.dismissAiJob(id).catch(reportIpcFailure)

// 1536：cancelBookImport
onCancel={() => void bridge.cancelBookImport().catch(reportIpcFailure)}
```

需要产品确认的一点：`dismissAiJob` 失败时是否仍然从本地列表移除（当前无条件移除，若 IPC 失败
任务在下一次刷新时又会回来）。`bridge.cancel*` 的返回类型已在 `src/lib/bridge.ts` 声明为 `Promise<void>`，
`.catch` 不需要新增类型。

### §B2 顶栏 92px 内边距按平台收放（#27）

归属应该是主进程（只有它知道 `process.platform`）：

```ts
// electron/main.ts，窗口创建后
mainWindow.webContents.on('did-finish-load', () => {
  void mainWindow.webContents.executeJavaScript(
    `document.documentElement.classList.toggle('is-mac', ${process.platform === 'darwin'})`,
  )
})
```

```css
/* src/styles/250-visual-upgrade.css */
.topbar {
  padding: 0 18px;               /* 非 mac：没有红绿灯，不留空洞 */
}
html.is-mac .topbar {
  padding-left: 92px;            /* macOS 红绿灯占位 */
}
```

替代方案（不碰主进程）：把同一句平台判断写进 `public/theme-init.js`（早于首帧执行，
`index.html` 的 CSP 是 `script-src 'self'`，所以不能写成内联脚本）。两个落点都在本波边界外。

## 第 2 波小结（21–40 + 回收 16/18）

统计（22 条 = 新一轮 21–40 共 20 条 + 回收 16/18）：**10 FIXED**（16、21、30、31、32、33、35、37、38、39）、
**10 SKIPPED**（18、22、23、24、25、28、29、34、36、40）、**2 NEEDS-DECISION**（26、27）、**0 LOW-VALUE**。
10 条 SKIPPED 里 6 条是「早已修好」（18、22、23、24、25、36），4 条是复核后不成立（28、29、34、40）。
带实测的几条：章节列表跨章标题抖动 12px → 0px；`::selection` 用上 `--reader-accent-soft`
（`rgb(234,240,244)` → `rgb(255,0,0)` 的覆盖实验）；禁用按钮 hover 不再变色（真实指针 hover）；
600px 高窗口下浓缩卡片内层滚动区 500px → 360px；`welcome-grid` 640px 宽从 3×195px 变 2×306px；
toast 长 URL 溢出 78px → 0；`.qa-messages` 空态/有消息宽度差 12px → 0。
驳回的三条不是我方「已修」，而是复核后不成立：#29（侧栏压到 100px 也不塌）、
#34（书脊里根本没有文字）、#40（`.listen-panel` 已 contain，且对照实验证明测法有效）。

**收尾验证**：`pnpm typecheck` 通过；`pnpm test` 331 测试 / 330 pass / 1 skip / 0 fail（= 基线）；
`pnpm build:renderer` 通过（`dist/assets/index-*.css` 239KB 量级，无新告警）。
`scripts/docling-parse.py` 走 `python3 -m py_compile`，`scripts/round-icon.swift` 走 `swiftc -typecheck`，
`scripts/shots/*.js` 走 `node --check`。临时探针页与截图脚本都在 `/tmp`，仓库内无新增文件、
`scripts/__pycache__` 已删。
