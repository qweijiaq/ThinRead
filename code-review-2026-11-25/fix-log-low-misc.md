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

## 第 4 波（41–65，收尾）

批次：`fix-queue-low/misc.md` 第 **41–65** 条（25 条，misc 线最后一批）。
第 3 波探针已逐条实测过这 25 条，本波只负责按那些结论落地 + 用同一套探针复测关键计算值。
边界：`src/styles/`、`scripts/`、`tests/`、`browser-extension/`、`index.html`、`.github/`。

**实测环境**（与第 2/3 波同一套）：`pnpm build:renderer` 产出真实 `dist/assets/index-*.css`，
用 Electron 44 打开 `/tmp` 下的探针页（DOM 照抄组件 JSX），先注入**改前**的 CSS 快照测一遍，
再注入改后的 CSS 测一遍；`elementFromPoint` 每次测量前先 `scrollIntoView`（否则视口外一律返回
null）；hover 走真实指针事件；滚动链走 CDP `Input.dispatchMouseEvent(mouseWheel)`；
像素计数走 `capturePage().toBitmap()`，DPR = 2。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 41 | `src/styles/120-knowledge-map.css:135` | FIXED（第 3 波已落地，本波复测） | `.map-node` 已带 `transition: opacity 0.15s ease`。实测 computed `transition-property: opacity` / `transition-duration: 0.15s`；加 `is-dim` 后两帧读到的 opacity 是 **1**（还在过渡中），320ms 后落到 **0.14** —— 是渐变而不是一帧跳变。改前（第 3 波之前的快照）同一个类读到 `transition-property: all` / `0s` |
| 42 | `src/styles/120-knowledge-map.css:313` | FIXED（第 3 波已落地，本波复测） | `.map-relation > .map-empty { position: static; margin: auto }`。实测 `.map-empty` computed `position` = **static**、rect **193.41×102.09**（在流内居中，不再是 `inset:0` 的整块视口）；`elementFromPoint` 打在返回按钮中心命中 **`button`**（改前命中 `.map-empty`） |
| 43 | `src/styles/130-ai-lab.css:28` | SKIPPED | **不成立**：主进程窗口 `minWidth: 1080`（`electron/main.ts:373`），`.lab-layout` 是 `230px + minmax(0,1fr)`、`.lab-view` 左右 36px、`.lab-main` 26px，1080 窗口下 `.lab-main` 可用宽 **740px**（第 3 波实测），`lab-tool-head` / `lab-run-row` 都不溢出。窄视口回退在这个应用里够不到 |
| 44 | `src/styles/130-ai-lab.css:163` | FIXED | 复核成立。第 3 波已加 `min-width: 0`（撑到 1777px 的爆宽没了：`.lab-main` clientWidth 654 / scrollWidth 654，两侧一致），但 chip 仍 `white-space: normal` + `overflow: visible` + `text-overflow: clip`，长书名在药丸里折成多行、文字溢出圆角。改为 `max-width: 100%` + `overflow: hidden` + `white-space: nowrap` + `text-overflow: ellipsis`。实测 60+300 字符书名：chip 高度 **61.14px（多行）→ 27.05px（单行）**，`scrollWidth 1681 / clientWidth 600`（1081px 文字被省略号收掉），容器 0 溢出 |
| 45 | `src/styles/160-relation-graph.css:674` | SKIPPED | **不成立**：两处 `MiniMap` 都显式 `position="top-left"`（`KnowledgeMap.tsx:1031`、`LabRelationGraph.tsx:1008`，尺寸 148×104），而 `.relation-edge-detail` 是 `bottom: 14px; left: 50%` 的底部居中面板 —— 上下各占一端，任何画布宽度都不会重叠 |
| 46 | `src/styles/170-tasks-data.css:65` | FIXED | 复核成立。`.task-center-panel` 的第一个 div 子节点是 `.task-center-head`（有用量时还有 `.task-usage`），所以 `.task-row:first-of-type` 实测命中 **0** 个，三行的 `border-top` 全是 `1px rgb(230,226,216)`（首行与 head 的 `margin-bottom: 8px` 叠成双线）。改成 `.task-row + .task-row { border-top }` 后：第 1 行 **0px**、第 2/3 行 **1px** |
| 47 | `src/styles/180-pdf-xhs.css:96` | FIXED | 复核成立。`type="number"` 的 48px 输入框里，数字字形中心比输入框中心偏左 **15.9 DPR px（−7.95 CSS px）**：左侧留白 7.55px、右侧 23.45px（差值就是 Chromium 的上下调节箭头）。加 `::-webkit-inner/outer-spin-button { -webkit-appearance: none; margin: 0 }` 后：偏左 **0.9 DPR px（−0.45 CSS px）**，左右留白 15.05 / 15.95px |
| 48 | `src/styles/180-pdf-xhs.css:126` | FIXED | 复核成立。徽标/状态的包含块原本是滚动容器 `.pdf-canvas-wrap`：把 wrap 滚到 (800, 300) 后，「正在渲染…」从 x=624.55 跑到 **x=−175.45**（离 `.pdf-viewer` 右边缘 828px），状态文案同样跑出可视区，两个都判定为「不在滚动口内」。修法：`.pdf-canvas-wrap` 不再当定位祖先，两个徽标改挂不滚动的 `.pdf-viewer`（`position: relative`），并显式给全坐标（状态居中、渲染徽标右下角，避开工具栏控件）。实测滚动后位置不变：渲染徽标离 viewer 右 16px / 下 14px，两者都判「在滚动口内」 |
| 49 | `src/styles/180-pdf-xhs.css:331` | FIXED | 复核成立。`.xhs-warnings` 原本 `display: block` + `gap: normal`，三条警告 `<p>` 的 `margin: 0` 且容器无间距 → p 与 p 之间实测 **0px / 0px**。改 `display: grid; gap: 6px` 后：**6px / 6px**，整块高度 74.45 → 86.45px |
| 50 | `src/styles/190-map-flow.css:145` | FIXED | 复核成立。`max-width: min(520px, calc(100% - 220px))` 在 200px 舞台里算出 −20px→钳到 0：面板实测 **23px 宽**、`.map-edge-detail-path` 的 clientWidth **0**（文字完全不可读），且与右下角图例重叠。改成 `min(520px, calc(100% - 24px))` + `.map-stage` 加 `container-type: inline-size`、窄舞台 `@container (max-width: 760px)` 收起图例：200px 舞台 → 面板 **174px**、路径可见 81px、图例 `display: none`、不重叠；700px → 图例仍收起（<760）；980px → 面板 275.85px（与改前一致）、图例 `flex`、不重叠 |
| 51 | `src/styles/190-map-flow.css:476` | FIXED | 复核成立且比队列说的更明确：`color-mix(in srgb, var(--paper) 70%, #000 4%)` 百分比和只有 74%，规范把余量当透明 → 实测 computed 是 `color(srgb 0.9163 0.9089 0.8903 / 0.74)`，**alpha 189/255**，即整块 74% 不透明。改成和为 100% 且混 theme 的 `--ink`：`color-mix(in srgb, var(--paper) 94%, var(--ink) 6%)` → **alpha 255**。夜间主题下这才有层次：改前 pre `[20,22,26]` vs 夜间纸面 `[21,23,26]`（差 1.7，等于没有），改后 `[34,35,38]`（差约 22）；浅色主题 pre 与纸面差 23（改前 23，肉眼不变） |
| 52 | `src/styles/200-manual-onboarding.css:207` | FIXED | 复核成立。`.markdown table` 的 `table-layout: fixed` 同特异性且本文件在后 → 实测 `table-layout: fixed`，820px 版心三列 **267.66 / 267.66 / 267.67**（Key/URL 长列与「档位」短列等宽，首行被撑到 52.94px 高）。改为 `table-layout: auto`：三列 **52.52 / 465.24 / 285.23**，两行都 33.97px，整表 121.88 → 102.91px |
| 53 | `src/styles/200-manual-onboarding.css:229` | FIXED（局部）/ 比例部分 NEEDS-DECISION | 前半成立、后半不可在边界内做。`width: 100%` 盖掉 `.markdown img { max-width: 100% }`：400×260 的图实测被拉到 **802px 宽（放大 2 倍，高度 523.3px）**；改成 `max-width: 100%` 后 **400px 宽（rect 402 含左右各 1px 边框）**，不再放大。剩下「15 张图没有占位比例 → 解码时滚动高度跳」必须由生成侧（`scripts/build-manual.mjs` 写 `width`/`height`）配合重新生成 `docs/user-manual.html`，而 `docs/` 与 `src/assets/user-manual.md` 都在本波边界外。现成补丁见 §C1 |
| 54 | `src/styles/210-settings-plan.css:66` | FIXED | 复核成立并**实测出滚动链**：computed `overscroll-behavior-y` 由 `auto` → `contain`（`.settings-body` 与 `.reading-plan-days` 两处）。链路实验：指针停在 `.settings-body`（已滚到底，`scrollTop 324 = max 323`），连发三发 160px 滚轮 —— 改前外层工作区 **160 → 320 → 480**（每一发都往上传），改后**停在 160**。剩这 160px 是探针自己的第一发伪影：同一脚本的控制组里内层还余 323px、不该链式传递，两版也都会让外层动 120px，CSS 无关 |
| 55 | `src/styles/220-code-verify.css:7` | FIXED | 复核成立。`--code-bg: color-mix(in srgb, var(--paper-2) 91%, var(--ink) 3%)` 的百分比和 94% → 实测 computed `color(srgb 0.960075 0.956154 0.940592 / 0.94)`，**alpha 240/255**（那 6% 成了透明度，不是「未混合」）。改成和为 100% 的 `97% / 3%` → `color(srgb 0.961765 0.957843 0.942275)`，**alpha 255**；颜色本身只动了 ≤1/255（本意就是 3% ink，改的是那段凭空的 6% 透明 + 与相邻 `--code-head-bg` 单百分比写法不一致） |
| 56 | `src/styles/230-pdf-inline.css:290` | FIXED | 复核成立（潜在）。`.pdf-page-stage` computed `flex: 0 1 auto`，能对齐只是因为 flex item 的 `min-width: auto` 恰好挡住收缩。显式写 `flex: 0 0 auto` 后 computed 为 **`0 0 auto`**；900px 画布放进 520px 滚动口，stage 与 canvas 都仍是 900px（不再依赖自动最小尺寸） |
| 57 | `src/styles/230-pdf-inline.css:308` | FIXED | 复核成立。绘制态下 `.pdf-annotation-layer.is-annotating` 的 `pointer-events: auto` 会连同子项一起命中：`.pdf-annotation` computed `pointer-events` = **auto**，`elementFromPoint` 打在旧框中心命中 **`mark.pdf-annotation`**（抬手就把选中项改回旧框）。加 `.is-annotating .pdf-annotation { pointer-events: none }` 后：**none**，同一坐标命中 **`div.pdf-annotation-layer is-annotating`** |
| 58 | `src/styles/250-visual-upgrade.css:151` | FIXED | 复核成立（`el.matches(':hover') === true` 的真实指针 hover）。改前禁用主按钮背景从 `rgb(27,26,23)` 变 **`rgb(0,0,0)`**（硬编码 `--primary-hover`），`cursor: default`；`.is-danger` 禁用态从 `rgb(157,59,48)` 变 **`rgb(135,51,41)`** —— 后者是**另一个漏网**：`150-layout.css:569` 与 `160-relation-graph.css:746` 的 `.primary-button.is-danger:hover` 没有 `:not(:disabled)`，特异性又高于「禁用态不命中」的那条。三处一并改 `:hover:not(:disabled)` / `:active:not(:disabled)`，并在 `:disabled` 补 `cursor: not-allowed`。改后：两枚禁用按钮 hover 期间背景分别停在 `rgb(27,26,23)` / `rgb(157,59,48)`，`cursor: not-allowed`，`transform: none`。对照：启用态主按钮 hover 仍变 `rgb(0,0,0)`（测法有效） |
| 59 | `src/styles/250-visual-upgrade.css:469` | FIXED | 复核成立。重置清单漏了 `kind-point` / `kind-condensed`：实测两者 `border-left-color` 仍是 **`rgb(156,74,47)`（= --accent）**，而 `kind-claim` / `kind-summary` 是 `rgb(230,226,216)`（= --line）。补进清单后四种 kind 全部 `rgb(230,226,216)`；顺手删掉 `.note-card` 里重复的 `border-left: 1px solid var(--line)`（`border` 简写已覆盖） |
| 60 | `src/styles/260-late-polish.css:341` | FIXED | 复核成立并**实测出透光像素**。改前 `margin: 0 0 6px` / `padding: 8px 0 4px`：吸顶后测「筛选条内容底 +4px 起、连续 6px」这条带（改前正是那 6px margin，改后落在 padding 内），滚动 150px 时带内 **10757 / 10992 个像素不是纸色（97.9%）** —— 卡片整条从缝里透出来。改成 `margin: 0` + `padding: 8px 0 10px`（底部总间距仍是 10px，与原来 6+4 一致）后：**54 / 10992（0.5%）**，只剩吸顶条下边缘的抗锯齿像素 |
| 61 | `src/styles/260-late-polish.css:561` | FIXED | 复核成立。`html.theme-night img { filter: brightness(0.88) }` 一刀切：实测夜间模式下书封 `.book-cover-frame img`、小红书预览 `.xhs-preview-frame img` 与正文插图全是 **brightness(0.88)**。改为只对正文插图生效 + 应用自排版的图片显式 `filter: none`（书封 / 发布预览 / 分享卡 / 小红书预览与缩略图）。改后：封面 **none**、预览 **none**、正文插图仍是 **brightness(0.88)**；浅色主题一律 `none`（无回归） |
| 62 | `src/styles/270-deep-components.css:50` | SKIPPED | **不成立（实测），且队列给的改法反而更差**。① `body { overflow: hidden }`（`010-foundation.css:211`）让文档永远不出现经典滚动条 —— 实测 `innerWidth − documentElement.clientWidth = 0`（连 `--disable-features=OverlayScrollbar` 都还是 0），所以 `100vw` 恒等于布局视口宽，32px 余量不会被滚动条吃掉；② `.modal-backdrop` 是 `place-items: center` 的 grid，弹窗是 auto 轨道里的 grid item，百分比 max-width 会按「item 自己的轨道」解析：同一弹窗放进 400px 宽的 backdrop，改前 `maxWidth 1248px → 实际 560px`（溢出 162px），换成 `calc(100% - 32px)` 后是 `528px`（溢出仍有 128px，只是少了 32px，并不是夹到 backdrop 内）。已回退成 `calc(100vw - 32px)` 并把这两条实测写进注释，免得后人再改一次 |
| 63 | `src/styles/270-deep-components.css:110` | FIXED | 复核成立。`.xhs-head` 是不换行的 space-between flex，标题块 `min-width: auto` 撑开 → 关闭按钮被压成 **21.22×30**（宽度掉了 8.78px）。补 `.xhs-head > div { min-width: 0 }` + `.xhs-head > button { flex: 0 0 auto }`（与 `.import-head`/`.share-head` 同口径）后：按钮 **30×30**，head 无横向溢出，h2 在 400px 内折行（`overflow-wrap: anywhere` 原本就有） |
| 64 | `tests/pdf-viewer-smoke.js:82` | FIXED | 复核成立。断言文案把「PDF 页码初值」写成「第一章」，且丢掉了实际值。拆成两个分支：找不到输入框 → 「原版查看器里找不到页码输入框（input[type="number"]）」；初值不对 → 「PDF 页码初值不是 1，实际是 "3"」（带 `JSON.stringify(pageInput.value)`，空值也看得见）。`node --check tests/pdf-viewer-smoke.js` 通过 |
| 65 | `tsconfig.json:15` | NEEDS-DECISION | 复核成立，但落点全在边界外（`tsconfig.json` + `src/hooks/`）。实测开启后的爆炸半径：`tsc --noEmit -p tsconfig.json --verbatimModuleSyntax` → **4 个错误**，全是 `src/hooks/useBookshelf.ts(5,3)~(8,3)` 的 TS1484（`ChapterContent` / `ChapterMeta` / `ReaderMark` / `ReaderStyle` 需要 `import type`）；`tsconfig.node.json` **0 个**，`tsconfig.test.json` 同样 4 个。补丁见 §C2 |

## 第 4 波小结（41–65）

统计：**18 FIXED**（41、42 为第 3 波已落地本波复测；44、46、47、48、49、50、51、52、54、55、56、57、58、59、60、61、63、64 为新落地）、
**3 SKIPPED**（43、45、62）、**2 NEEDS-DECISION**（53 的占位比例、65）、#53 的拉伸部分按 FIXED（局部）计。
62 是这一波唯一「复核后不成立」的：队列的 `100%` 改法在 grid + auto 轨道里根本不夹宽度，已回退。

带实测的几条（改前 → 改后）：
- #44 长书名 chip 多行 61.14px → 单行 27.05px，1081px 文字被省略号收掉，容器 0 溢出；
- #46 `.task-row:first-of-type` 命中 0 个 / 首行 1px 分隔线 → 首行 0px、其余 1px；
- #47 页码数字左偏 15.9 DPR px → 0.9 DPR px；
- #48 滚动后「渲染中」徽标 x 624.55 → −175.45（离 container 右边缘 828px）→ 位置恒定、离 viewer 右 16px；
- #49 警告条目间距 0 / 0 → 6 / 6px；
- #50 200px 舞台面板 23px 宽（路径 0px 可见）→ 174px（路径 81px），图例窄舞台收起；
- #51 `pre` 背景 alpha 189 → 255，夜间与纸面差 1.7 → 22；
- #52 手册表格三列 267.66 等宽 → 52.52 / 465.24 / 285.23，表高 121.88 → 102.91px；
- #53 400×260 配图被拉到 802px → 原大 400px；
- #54 computed auto → contain，三发滚轮的外层位移 480px（逐发累加）→ 160px（停在探针第一发伪影上）；
- #55 `--code-bg` alpha 240 → 255；
- #56 `.pdf-page-stage` flex `0 1 auto` → `0 0 auto`；
- #57 绘制态旧框命中 `mark.pdf-annotation` → `div.pdf-annotation-layer`；
- #58 禁用主按钮 hover 变纯黑 `rgb(0,0,0)` / 危险按钮 `rgb(135,51,41)` → 都不变，`cursor: not-allowed`；
- #59 `kind-point` / `kind-condensed` 左边条 `rgb(156,74,47)` → `rgb(230,226,216)`；
- #60 吸顶条下方 6px 缝里 97.9% 像素是透出来的卡片 → 0.5%（只剩边缘抗锯齿）；
- #61 夜间封面/预览 brightness(0.88) → none，正文插图仍是 0.88；
- #63 关闭按钮 21.22px 宽 → 30px。

### §C1 `#53` 手册配图的占位比例（边界外）

`scripts/build-manual.mjs` 渲染完 HTML 后，把每个 `<img>` 的 `width`/`height` 属性按 PNG 的
IHDR 补上（`height: auto` + 固有属性 = 解码前就有占位框），随后必须重跑 `pnpm manual`
（会重写 `docs/user-manual.html`，`docs/` 在本波边界外）：

```js
// scripts/build-manual.mjs，marked.parse 之后
body = body.replace(/<img\b([^>]*?)src="([^"]+)"/g, (whole, attrs, src) => {
  const file = path.join(root, 'docs', src)
  if (!fs.existsSync(file)) return whole
  const png = fs.readFileSync(file)
  // IHDR 宽高在第 16..24 字节
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  return `<img${attrs}src="${src}" width="${width}" height="${height}"`
})
```

配套 CSS 不用改（已经是 `max-width: 100%; height: auto`，属性会提供 ratio）。
`check:docs` 的比对会先剥掉图片再比正文，加属性不会引起漂移。

### §C2 `#65` 开 `verbatimModuleSyntax`（边界外）

```jsonc
// tsconfig.json（与 tsconfig.base.json 的 compilerOptions 同一处）
"isolatedModules": true,
"verbatimModuleSyntax": true
```

```ts
// src/hooks/useBookshelf.ts:5-8
import type { ChapterContent, ChapterMeta, ReaderMark, ReaderStyle } from '../lib/bridge'
```

实测这一步之后 `tsc -p tsconfig.json --verbatimModuleSyntax` 与 `-p tsconfig.test.json` 都归零，
`tsconfig.node.json` 本来就是 0；`verbatimModuleSyntax` 隐含 `allowSyntheticDefaultImports`，
现有默认导入写法不受影响。要确认的只有一点：开了之后 esbuild 侧的转译语义与 tsc 完全对齐，
barrel 里「值 + 类型」混着导出的地方（`src/lib` 的 index）需要人工过一遍——这属于产品决策 + 跨线改动。

**收尾验证**（本波真跑）：
- `pnpm typecheck`：通过（`tsconfig.json` / `tsconfig.node.json` / `tsconfig.test.json` 三份全过）；
- `pnpm test`：`1..331` / **331 tests, 330 pass, 0 fail, 1 skipped**（= 基线 331/330）；
- `pnpm build:renderer`：`✓ built in 520ms`，`dist/assets/index-DfCWRNux.css` 240,593B（改前 239,717B，+876B），
  只有既有的「chunks are larger than 500 kB」提示，无新告警；
- `node --check tests/pdf-viewer-smoke.js` 通过。

探针与被测 CSS 快照都在 `/tmp/w4probe/`（`probe.html`、`measure.js`、`main.cjs`、`before-*.css`、
`current-*.css`、`before.json`、`after.json` 与两个一次性 debug 脚本），仓库内无新增文件，
`scripts/` 无 `__pycache__`。
