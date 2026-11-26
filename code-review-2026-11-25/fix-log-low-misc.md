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

