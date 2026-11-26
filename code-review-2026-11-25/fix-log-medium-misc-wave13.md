# misc 线 backlog 收尾 — 第 13 波（中断记录）

> **状态：分析完成，改动未落盘。**
> 本次运行进行到「baseline 实测已完成、准备开始改 CSS」时，工作区被系统收回读权限：
> 所有既有文件的 `open()` 全部返回 `EPERM: Operation not permitted`（`cat` / `sed` / `head` /
> `Read` / `Grep` 一律失败；`xattr` 读取也是 EPERM），`ls /Users/weijia/Desktop` 同样被拒，
> 而 `~/Documents`、`~/Downloads`、`$TMPDIR` 正常 —— 即 macOS TCC 对「桌面文件夹」的授权
> 在运行中被撤销（`ls -ld` / `stat` 这类只查属性的调用仍然成功，所以目录看起来「在」，但读不了）。
> 该状态持续 100s+ 自愈失败，且本进程没有 `sudo`，无法从内部恢复。
> 仍然可行的只有「在仓库里新建文件」（所以本文件能写出来），既有文件既读不了也覆盖不了
> （对 `dist/index.html` 做 `>>` 追加实测被拒），因此 `fix-log-medium-misc.md` 无法追加，
> 代码改动也无法落盘。
>
> 复跑前请先恢复 Alma 的「桌面文件夹」权限：
> 系统设置 → 隐私与安全性 → 文件与文件夹 → 勾选 Alma 的「桌面文件夹」（或给「完全磁盘访问权限」）。

---

## 一、实测条件（本轮已完成的部分）

Electron 44.10.0 的 GUI 在当前沙箱里起不来（`Electron.app/Contents/MacOS/Electron` 报
`FATAL: Unable to find helper app`，`ELECTRON_RUN_AS_NODE` 模式报
`NSInvalidArgumentException: -[NSBundle initWithURL:]: non-file URL`），所以本轮采样改用
**真实 Chromium 渲染引擎**：Playwright 缓存里的 `chrome-headless-shell`（build 1255，
同属 Chromium 152 一代），加载 `pnpm build:renderer` 产出的真实全量 CSS
（`dist/assets/index-*.css`，239 KB），注入与组件同构的 DOM（`.map-stage` / `.map-node.note.kind-claim`
with `.map-hit` + `.map-node-dot`、`.ui-select.compose-history` 含 `.ui-select-trigger` 与
`.ui-select-popover`、`.workspace(.is-side-collapsed)` 四轨/三轨、`.pdf-annotation(-layer)`、
`.library-continue`、`.note-group .kind-badge`、`.reader-skeleton` 真实子链），
四个主题（`theme-folio` / `theme-plain` / `theme-warm` / `theme-night`）分别读 `getComputedStyle`，
视口 1280×900。采样脚本与基线 JSON 在 `/tmp/probe/`（不入库）。

`pnpm build:renderer` 本轮通过（`✓ built in 602ms`）。

## 二、基线实测数据（判定依据）

| 观测点 | theme-folio 实测值 | 结论 |
| --- | --- | --- |
| `.map-legend .legend-cross` | `width/height = 8px`、`border-radius: 50%`、`border: 1px solid rgb(29,53,72)`、`background: rgb(234,240,244)` | 后一处（120:585 concept-map 区块）整条生效；120:294 的「12×2 线段」从未生效（#256 成立） |
| `.map-usage` | `margin-left: 4px`、`padding-left: 0`、`border-left: 0px`、`color: rgb(43,74,99)`、`font-size: 10px`、`display: inline-block` | 120:637 最后一处覆盖 120:394/515；`padding-left:10px` + `border-left` 从未生效（#257 成立） |
| `.map-node-dot`（在 `.map-node.note.kind-claim` 内） | `fill: rgb(53,96,79)`、`stroke: rgb(251,251,250)`、`stroke-width: 1.5px` | 现状：`circle` 通配把 `.map-hit` 也一起命中 |
| `.map-hit` | `fill: rgba(0,0,0,0)`、`stroke: none`、`stroke-width: 1.5px`（来自通配）、`transition: opacity/stroke-width` | 透明填充靠 120:531 的 `!important` 压住通配规则（#255/#258 成立） |
| `.ui-select.compose-history` | `padding: 0`、`border-width: 0`、`background: transparent`（150:595-601 已重置）、`border-radius: 7px`、`max-width: 220px`、`font-size: 10.5px` | 130:876 的 padding/border/background 已被 150 重置；仍生效的只有 `max-width`、`border-radius`、`font-size`（#260 只部分成立） |
| `.ui-select.compose-history .ui-select-trigger` | `font-size: 10.5px`、`padding: 6px 8px`、`border-radius: 6px` | 按钮有自己的视觉值，外层没有再套一层边框 |
| `.ui-select-popover`（compose-history 内） | `font-size: 10.5px`（从外层继承，自身未声明）、option 12px | 去掉外层 `font-size` 后 popover 只改「继承值」，option/空态/搜索框都是显式 12px |
| `.manual-view` | `height: 844px`（视口 900、`--topbar-height: 56px`） | 就是 `100vh - 56px`（#262 成立的硬编码来源） |
| `.workspace` | `grid-template-columns: 232px 542px 6px 500px` | 来自 260:304 的 clamp 版本 |
| `.workspace.is-side-collapsed` | `228px 1018px 34px` | 230:2 与 260:311 同值同特异性，后者胜（#263 成立） |
| `.library-continue` | `margin: 0 0 16px`、`padding: 18px 20px`、`border-radius: 9px`、`background: rgb(255,255,255)` | 240:179-183 的 14px/14×16/12px 全部被 250:622 覆盖（#265 成立）；240 的 `display/align/justify/gap` 仍然生效 |
| `.note-group .kind-badge` | `font-size: 10.5px`、`padding: 1px 6px`、`letter-spacing: 0.42px` | 260:32 的 `font-size: 10px` 被 260:488 覆盖（#268 成立） |
| `.reader-skeleton` | `margin: 0 218px`（即 `0 auto` 真在居中）、`padding-top: 6px`（275 覆盖 270 的 2px）、`max-width: 720px`（与内联值相同） | 270:564 只有 `margin: 0 auto` 是活的（#269 部分成立） |
| `.skeleton-quote` | 样式本身有效（72px 高 + shimmer） | 但全仓库没有组件渲染该类（#270 成立，属死规则） |
| `.chapter-plain h2` vs `.chapter-html h2` | plain：`25.5px`、`margin-bottom: 21.165px`（UA 默认）；html：`21.76px`、`margin-bottom: 10.44px` | 排版确实不一致，但见下文 #246 的判定 |

## 三、逐条判定（计划处理 25 条：#246、#254–#270、#271–#274、#275–#277、#278–#279）

> 下表的「判定」是按「读到的当前代码 + 上面的实测数据」得出的结论；「改动」一栏是**尚未落盘**的补丁，
> 复跑时按顺序应用即可（每条都附了验证口径）。

| 序号 | 位置 | 判定 | 依据与改动 |
| --- | --- | --- | --- |
| 246 | `src/styles/040-reader.css:278` | SKIPPED（判定不成立，需补注释） | `.chapter-plain` 只有两处渲染，都只产出 `<p>`：`Reader.tsx:1446`（译文按 `\n{2,}` 切段映射成 `<p>`）与 `Reader.tsx:1464`（纯文本章节同样按段落切）。纯文本模式下不可能出现 `h1-h6/ul/dl/code/img/hr/figure`，给它们补 `.chapter-plain` 规则就是新增死 CSS。改动：在 040 的标题规则上方加一段注释说明该不变式，避免同类评审反复提。 |
| 254 | `src/styles/120-knowledge-map.css:104` | FIXED（待落盘） | `.map-svg` 与 `.map-stage.is-dragging .map-svg` 无对应 DOM：`src/components/*.tsx` 里只有 `.map-node-svg`、`.map-node`、`.map-hit`、`.map-node-dot`、`.map-usage`、`.map-legend`、`.legend-cross`；地图已由 190-map-flow.css 接管（`.react-flow__pane` 等）。改动：删掉这两条规则。验证：采样 `.map-svg` 元素无样式来源变化（该元素在真实 DOM 中不存在）。 |
| 255 | `src/styles/120-knowledge-map.css:151` | FIXED（待落盘） | `.map-node circle` 把 `.map-hit`（r=radius+8 的命中环）一起命中，导致命中环继承 `fill/stroke/stroke-width/transition`。改动：把 151/157/162/165/168/171/174-175/178/186-187/191 这批选择器里的 `circle` 收窄为 `.map-node-dot`。验证：`.map-node-dot` 的 `fill/stroke/stroke-width` 四主题逐一比对不变；`.map-hit` 只保留 `fill: transparent; stroke: none`。 |
| 256 | `src/styles/120-knowledge-map.css:294` | FIXED（待落盘） | 实测 8×8 圆点生效、12×2 线段从未生效。改动：删掉 294-299 的线段版，把 585 的圆点版上移一条注释说明「跨书概念在图例里就是圆点，与 concept 节点一致」。验证：`.legend-cross` 的 width/height/border/background 采样值不变。 |
| 257 | `src/styles/120-knowledge-map.css:515` | FIXED（待落盘） | 三处声明合并为一处（`margin-left: 4px`、`display: inline-block`、`color: var(--accent)`、`font-size: 10px`；删掉 515 的 `padding-left: 10px` + `border-left` 与 637 的覆盖块）。验证：`.map-usage` 的 margin/padding/border-left/color/font-size 采样值不变。 |
| 258 | `src/styles/120-knowledge-map.css:521` | FIXED（待落盘） | 与 #255 同源：收窄成 `.map-node-dot` 之后 `.map-hit` 不再被通配描边，重复的第二条 + 两个 `!important` 一起删掉，只留一条 `fill: transparent; stroke: none`。验证：`.map-hit` 采样仍为 `fill: rgba(0,0,0,0) / stroke: none`（无 `!important`）。 |
| 259 | `src/styles/130-ai-lab.css:119` | FIXED（待落盘） | `src` 里已无任何原生 `<select>`（`grep '<select' src/components/*.tsx src/App.tsx` 只命中一句注释），LabView 的书/章下拉已换成自绘 `Select`（`LabView.tsx:195/207`）。改动：两条规则（基础 + `:focus`）里删掉 `select` 选择器，保留 `textarea`/`input`（`LabView.tsx:219` 的 textarea 仍在用）。验证：`.lab-source-block textarea` 与 `input` 的四主题采样值不变。 |
| 260 | `src/styles/130-ai-lab.css:876` | FIXED（待落盘） | 130 里除 `max-width: 220px` 外的声明已被 150-layout.css:595-601 的 `.ui-select.compose-history` 重置；`border-radius` 落在透明无边框的包装层上无视觉作用。改动：130 的规则收成 `max-width: 220px`（带注释说明视觉值在 trigger 上）。验证：trigger/popover/option 采样值不变，`.compose-history` 只剩 `max-width`。 |
| 262 | `src/styles/200-manual-onboarding.css:2` | FIXED（待落盘） | 实测 844px = 900 − 56，56 就是 `--topbar-height`（010-foundation.css:63）。改动：`height: calc(100vh - var(--topbar-height))`。验证：采样高度仍为 844px（1280×900）。 |
| 263 | `src/styles/230-pdf-inline.css:2` | FIXED（待落盘） | 与 260-late-polish.css:311 同名同值同特异性。改动：删掉 230 里的 `.workspace.is-side-collapsed`（栅格基准与 `.side-resizer` 都在 260，成组留在一处）。验证：`.workspace.is-side-collapsed` 仍为 `228px … 34px`。 |
| 264 | `src/styles/230-pdf-inline.css:301` | FIXED（待落盘） | 同一套三色写了两遍：高亮层 `.pdf-annotation(.is-green/.is-blue)` 与色板 `.pdf-annotation-color(.is-green/.is-blue)`；两边的色相相同（`#ffd640/#60c88c/#6ea0f0`）。改动：在 010-foundation 加 6 个三元组 token（`--pdf-mark-yellow/green/blue` + `--pdf-mark-*-ink`），两处都改用 `rgb(var(--pdf-mark-yellow) / 28%)` / `rgb(var(--pdf-mark-yellow-ink) / 0.55)` 这类写法。验证：`.pdf-annotation*` 与 `.pdf-annotation-color*` 的 computed `background-color`/`border-color` 四主题逐值相同。 |
| 265 | `src/styles/240-bookshelf.css:171` | FIXED（待落盘） | 240 的 `margin/padding/border/border-radius/background` 全被 250:622 覆盖（实测 16px/18×20/`var(--line)`/9px/白）。改动：只保留布局三项（`display/align-items/justify-content/gap`），另把 `.library-continue-kicker` 整块删掉（三项都在 250:629 重写）、`.library-continue-main strong` 只留 `overflow/text-overflow/white-space`、`> span:last-child` 只留 `color`。验证：`.library-continue`/`-kicker`/`-strong`/`-meta` 采样值不变。 |
| 266 | `src/styles/250-visual-upgrade.css:233` | FIXED（待落盘） | 250 的 `.workspace { 232px minmax(0,1fr) 500px }` 被 260:304 的 clamp 版本整条覆盖（实测含 `clamp(340px, var(--side-width,500px), …)`）。改动：删掉 250 的这条死规则。验证：`.workspace` 的 `grid-template-columns` 采样值不变。 |
| 268 | `src/styles/260-late-polish.css:32` | FIXED（待落盘） | 实测 badge `font-size` 是 10.5px，说明 260:488 那组（文件末尾「可读性下限」）在覆盖 32 行的 10px。改动：把 32 行那组的 `font-size: 10px` 删掉（保留 padding/letter-spacing 或整组上移合并到 488 附近），只留单一来源。验证：`.kind-badge/.author-badge/.importance-badge` 的 font-size/padding/letter-spacing 采样值不变。 |
| 269 | `src/styles/270-deep-components.css:559` | FIXED（待落盘） | `max-width` 被 `Reader.tsx:1135` 的内联 `maxWidth` 覆盖；`padding-top: 2px` 被 275:154 的 6px 覆盖（实测 6px）；`margin: 0 auto` 仍有效（实测 `0 218px`）。改动：规则收成 `margin: 0 auto` + 注释。验证：`.reader-skeleton` 的 margin/width/rect 采样值不变。 |
| 270 | `src/styles/270-deep-components.css:569` | FIXED（待落盘） | `.skeleton-line.kicker`（570-573）与 `.skeleton-quote`（574-581）全仓库无渲染点：Reader 的骨架用 `skeleton-chapter-kicker` / `skeleton-para` 等（`Reader.tsx:1135-1152`），`grep -rn 'skeleton-quote' src` 只命中 CSS 自己。改动：两条一起删。验证：`grep` 结果为 0 处渲染引用；其余骨架元素采样值不变。 |
| 271 | `tests/pdf-viewer-smoke.js:16` | FIXED（部分已完成，残留一处） | 早前已把「全局 `querySelectorAll('button')` 找『原版 PDF』」的死分支换成 `findButton(scope, ['更多','More'])` / `findButton('.reader-more-menu', ['原版 PDF','Original PDF'])`（现文件 20-25、40-45 行）。**残留**：放大按钮仍按中文 `aria-label === '放大'` 找（en.json:442 → `Zoom in`）。改动：把该处改成 `aria-label in ['放大','Zoom in']`。验证：`node --check tests/pdf-viewer-smoke.js`；本地跑 `pnpm test:ui:pdf`（需要 dist + samples/sample.pdf）。 |
| 272 | `tests/pdf-viewer-smoke.js:43` | FIXED（待落盘） | `cover: true` 是无条件写死的结论：脚本从未断言封面。改动：点开书之前取 `card.querySelector('.book-cover-frame img')`，返回 `cover: img ? 'image' : 'text'`（`Library.tsx:93-104`：有封面渲染 `<img>`，没有则渲染 `.book-cover-placeholder`），并把脚本头部注释里「CI 可能没有 PDF 封面」的说明与返回值对齐。验证：`node --check`；`pnpm test:ui:pdf` 输出里 `[exec]` 的 cover 字段随环境如实变化。 |
| 273 | `tests/ui-smoke.js:148` | FIXED（待落盘） | 同一种「按中文文案找按钮」写了约 40 处（`grep -c "textContent.trim() ==="` ≈ 40），还有 3 处找『更多』。改动：在文件顶部加 `const findButton = (scope, text) => …` / `const hasButton = (scope, text) => …`（内部 `[...scope.querySelectorAll('button')].find(n => n.textContent.trim() === text) || null`），把各处替换成 `findButton(document, '搜索')` 这类调用。验证：`node --check tests/ui-smoke.js`；`grep -c "querySelectorAll('button')].find"` 从 40 降到 1（只剩 helper 内部）。 |
| 274 | `tests/ui-smoke.js:181` | FIXED（待落盘） | 魔法值散落：每页 12 条、`>= 3` 书架按钮、`>= 8` 划词按钮、`.rename-modal input` 长度 2、`.import-pane input[0]/[1]` 位置式取字段、演示笔记文案 `'龙安灵心 · 女声'`。改动：文件顶部集中 `const PAGE_SIZE = 12` / `MIN_SHELF_BUTTONS = 3` / `MIN_SELECTION_BUTTONS = 8` / `MIN_RENAME_FIELDS = 2` / `VOICE_LABEL = '龙安灵心 · 女声'`（附注释说明各自对应哪条业务规则），位置式取字段改成按 `type`/`placeholder` 定位。验证：`node --check`；常量出现次数与原来字面量出现次数一致（12/3/8/2 各 1 处定义 + 原调用点）。 |
| 275 | `tsconfig.json:2` | NEEDS-DECISION | 与 `tsconfig.node.json` 的 compilerOptions 逐项重复（target/module/moduleResolution/strict/noUnused*/skipLibCheck/esModuleInterop/allowSyntheticDefaultImports/resolveJsonModule/isolatedModules/noEmit 12 项全同）。可行的收法是抽 `tsconfig.base.json` 让三份 `extends`，但 `tsconfig.json` / `tsconfig.node.json` / `tsconfig.test.json` 都不在本波白名单（可改：`scripts/`、`tests/`、`browser-extension/`、`src/styles/`、`index.html`、`.github/`、`package.json` 工程字段）。需要确认：是否把 tsconfig 系列纳入本线边界。 |
| 276 | `tsconfig.json:19` | NEEDS-DECISION | `include` 只有 `["src","shared"]`；`tsconfig.node.json` 覆盖 `["electron","shared","scripts"]`；`tsconfig.test.json` 覆盖 `["tests","src","shared","electron"]` —— 三份都收不到仓库根的 `vite.config.ts`，它现在只被 Vite 运行时加载、没有任何类型检查。修法（二选一）：①把 `vite.config.ts` 加进 `tsconfig.node.json` 的 `include`；②新增 `tsconfig.vite.json` 并在 `pnpm typecheck` 里串起来。同样卡在边界上（+ 会改变门禁脚本），故需决策。 |
| 277 | `vite.config.ts:7` | NEEDS-DECISION | 5173 目前三处：`vite.config.ts:7`（`server.port`）、`scripts/dev.mjs`（`vite --port 5173 --strictPort`，CLI 优先级更高、直接盖掉配置里的值）、`index.html` CSP 的 `connect-src ws://localhost:5173 http://localhost:5173`。`index.html` 与 `scripts/` 在边界内，`vite.config.ts` 不在。只改边界内的两处无法收敛成单一来源（配置项的宿主是 vite.config.ts），需要确认是否放开该文件；放开的收法是 `vite.config.ts` 里 `const DEV_PORT` + `defineConfig`，`dev.mjs` 去掉重复的 CLI 端口参数（配置已能生效），`index.html` 由 `transformIndexHtml` 注入 CSP，或用 `%DEV_PORT%` 占位符。 |
| 278 | `docs/user-manual.html:243` | NEEDS-DECISION | 手册说「Key 用系统钥匙串加密后保存在 settings.json」；实现（`electron/settings.ts`）是 safeStorage 派生密钥、密文写 settings.json，钥匙串不可用时会退化成明文写同一个文件。手册由 `scripts/build-manual.mjs` 从 `docs/user-manual.md` 生成（`pnpm manual`），源文件与产物都在 `docs/`，不在本波白名单。改法：`docs/user-manual.md` 补「钥匙串不可用时为本地明文，可在设置里查看存储方式」并重跑 `pnpm manual`（`check-docs` 的 md/html 同步校验会兜住漏生成）。 |
| 279 | `docs/user-manual.html:675` | NEEDS-DECISION | 手册只说「删除的笔记进入回收站，可以恢复或彻底删除」，没写保留期。实现按 30 天上限并在启动时清理。同样落在 `docs/`（md 源 → `pnpm manual` 生成 html），边界外。改法：`docs/user-manual.md` 的回收站段落统一补「保留 30 天，到期自动清理」。 |

## 四、尚未处理（配额 25 已排满）

按 misc 清单顺序，本轮未纳入的还有 #218（`.storybook/preview.tsx`，边界外）、#238/#239（`src/App.tsx`，边界外）、
#240（`src/main.tsx`，边界外）、#241（`src/styles.css`，严格按白名单不在「`src/styles/`」目录内）——
这 5 条与 #275–#277 属同一类「边界外/需决策」，复跑时可整批按 NEEDS-DECISION 归并。

## 五、门禁状态

| 门禁 | 结果 |
| --- | --- |
| `pnpm build:renderer` | 通过（`✓ built in 602ms`，本轮已跑） |
| `pnpm typecheck` | **未跑**（读权限被收回后 `tsc` 无法读源码） |
| `pnpm test` | **未跑**（同上） |
| 脚本语法 | 本轮未改任何脚本，无需 `node --check` / `bash -n` |

## 六、清理

采样脚本与基线 JSON 全部在 `/tmp/probe/`（`main.cjs`、`probe.mjs`、`base-index.css`、
`base-map.css`、`base.json`、`t.cjs`、`t.html`），未写入仓库；仓库内本轮创建的探测文件
（`.probe-access.txt`、`.probe2.txt`、`.probe3.txt`、`scripts/.probe-new.txt`）已 `rm`。
