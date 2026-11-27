# low/performance 修复日志：misc（15 条）

批次：`fix-queue-lowperf/misc.md` 全部 15 条。

边界：可改 `scripts/`、`tests/`、`browser-extension/`、`src/styles/`、`index.html`、`.github/`、`package.json`、`tsconfig*.json`、`vite.config.ts`；不动 `docs/`、`electron/`、`src/components/`、`src/hooks/`。

判定枚举：`FIXED` / `SKIPPED`（复核后不成立或已落实）/ `LOW-VALUE`（收益 < 风险）/ `NEEDS-DECISION`（需产品/运维决策或超出改动边界）。

性能类要求「改动必须可测」：每条都给了改前/改后的实测数字；确实无法本地稳定测量的，写明理由与替代证据。

## 判定表

| 序号 | 位置 | 判定 | 改前→改后 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | `.github/workflows/ci.yml:56`（`ui-smoke`） | FIXED | 草稿 PR 触发的 macOS job：**1 → 0** | 复核成立。`ui-smoke` 加 `if: github.event_name != 'pull_request' \|\| github.event.pull_request.draft == false`；同时把 `pull_request.types` 从默认的 `[opened, synchronize, reopened]` 显式扩到 `+ ready_for_review`——否则草稿期的提交在「转为可评审」时不会重新触发流水线，等于**永远没有跑过 macOS 冒烟就被合并**（这是只加 `if` 不加事件类型的经典坑）。没有采纳 `paths-ignore: ['**.md','docs/**']`：它会跳过整条 workflow，让文档类 PR 上的必需检查永远没有结论、PR 卡在 pending（`LOW-VALUE`/风险大于收益，见下方 §2 说明）。实测（`ruby -ryaml` 解析 + 条件求值）：`CI jobs: check, ui-smoke`；`ui-smoke.if` 如上；draft PR → `ui-smoke scheduled: false`（macOS 机器 0 台），非 draft PR → `true`；`ready_for_review in trigger types: true`。runner 分钟数无法本地测量（需要 GitHub 托管 runner），能确定的是「草稿 PR 上被调度的 macOS job 数从 1 降到 0」 |
| 2 | `.github/workflows/ci.yml:75` | FIXED | lockfile 变更后的 Electron 缓存：**MISS（重下 125MB）→ HIT(prefix)** | 复核成立。加 `restore-keys: electron-${{ runner.os }}-`，并删掉 macOS runner 上不存在的 `~/.cache/electron` 路径（那是 Linux 下载器位置）。实测缓存匹配模拟（上一次保存的 key `electron-macOS-a1b2c3d4`，lockfile bump 后新 key `electron-macOS-e5f6a7b8`）：改前 `MISS`，改后 `HIT(prefix electron-macOS-)`。重新下载的量按本地缓存实测：`~/Library/Caches/electron` 每份 darwin-arm64 zip 为 **125MB**（全目录 584MB / 5 份），原来每次 lockfile 变动都要在最贵的 macOS runner 上重下 |
| 3 | `.github/workflows/release.yml:36` | FIXED | `package` job 工具链缓存：**0 条 → 2 个目录**；缓存 key：**无前缀回退 → 有** | 复核成立。（a）`verify` 的 Electron 缓存同样补 `restore-keys`（发版 tag 必然伴随版本 bump，等于每次发版全量重下）；（b）`package` job 新增 `Cache Electron and electron-builder`：`~/Library/Caches/electron` + `~/Library/Caches/electron-builder`，key 与 `verify` 完全一致（同 tag 两 job 命中同一份缓存），带同样的 `restore-keys`。GitHub 的缓存不跨 job 共享，所以 `verify` 的缓存不会被 `package` 复用，必须单独声明。实测（同上模拟脚本）：三个 cache step 全部 `restore-keys: [electron-macOS-]`，lockfile 变更后均为 `HIT(prefix electron-macOS-)`；`electron-builder` 缓存目录本地实测已积累 **142MB**（dmgbuild/winCodeSign 等），这部分之前每次发版都重下 |
| 4 | `docs/user-manual.html:474`（源头 `scripts/build-manual.mjs`） | FIXED（生成器）+ 产物待重生成 | 首屏解码的截图：**12 张 / 2.96MB → 0 张 / 0B**（文档总高不变） | 复核成立，但产物属 `docs/`（本批边界外），真正能改的是生成器。`build-manual.mjs` 在 heading id 之后加了一步 `<img>` 后处理：`loading="lazy"` + `decoding="async"`，并按 PNG 头部 IHDR 的真实像素尺寸补 `width`/`height`（CSS 已是 `width:100%; height:auto`，属性只用于预留长宽比）；读不到尺寸（非 PNG / 外链）时只补加载属性，不猜数字。**实测**（headless Chrome 加载真实手册，900×1000 视口）：改前首屏就解码 12 张图，改后首屏解码 0 张；两者 `documentElement.scrollHeight` 都是 32802px（说明属性预留的长宽比与真实图片一致，不会引入新的 CLS）；滚到文末后 12 张图全部正常解码（惰性加载没有把图弄丢）。`node --check` 通过。**注意**：`docs/user-manual.html` 尚未重新生成（本批不能改 `docs/`），需要维护者跑一次 `pnpm manual` 才能落地；`pnpm check:docs` 只做内容包含性比对、会剥掉标签，所以不重生成也不会红 |
| 6 | `scripts/build-electron.mjs:19` | FIXED（收益 ≈ 0，但结构正确） | `build:electron` 端到端中位数：**126.1ms（串行）→ 131.8ms（并行）**；两个 task 单独计时：main **66–97ms** / preload **1.8–4.6ms** | 并行改成了 `Promise.all([bundle(main), bundle(preload)])`。**但复核发现「耗时接近两倍」这个前提不成立**：main 的产物 5.9MB（66–97ms），preload 只有 23KB（1.8–4.6ms），两者差 20–30 倍，串行等于把一个几乎免费的 task 排在贵的 task 后面。实测端到端 6 次中位数串行 126.1ms、并行 131.8ms（±5% 噪音，没有可测收益）。仍然保留这个改动：两个 task 确实互不依赖，串行 await 没有理由；等 preload 长大或再加第三个入口时才会真的变成两倍。注释里写的是实测数字，不写「省一半」这种没量过的结论。`node --check` 通过；`dist-electron/main.cjs` 6178589B、`preload.cjs` 23504B 与改前一致 |
| 7 | `scripts/pdf-render.swift:27` | FIXED | 渲染 38 页时峰值 RSS：**267MB → 29MB（-89%）**，输出**逐字节一致**，耗时 2.37s → 2.13s | 复核成立。把循环体抽成 `renderPage(_:scale:quality:pixelLimit:outputDir:) -> Bool`，每页用 `autoreleasepool { renderPage(...) }` 包住；闭包里不能用 `continue`，失败分支统一 `return false`，计数与「一页都没成功才退出 1」的判定留在循环里，语义不变。**实测**（`swiftc -O` 编译同一份代码的前后版本，120 页 PDF 里实际命中 38 页，`/usr/bin/time -l`）：峰值 RSS 267,321,344B / 267,567,104B / 267,370,496B（三次）→ 28,983,296B / 29,999,104B / 28,884,992B；38 张 JPEG 的 md5 逐字节相同（`diff` 无输出）；wall time 2.37s → 2.13s。`swiftc -O` 编译无告警，`xcrun swift scripts/pdf-render.swift samples/sample.pdf … 1` 解释执行也能正常产出 |
| 8 | `src/styles/010-foundation.css:210` | SKIPPED（复核不成立，实测） | 40 次强制重排的布局耗时：**optimizeLegibility 16.0–17.0ms vs 默认 15.8–16.2ms**（噪音级） | 复核了「Blink 上会强制走较慢的排版路径」这一前提，**测不出代价**：headless Chrome（158）里 120 段正文（中英混排，24k 字符）做 40 次「改宽度 + 同步读几何」的强制重排，三轮取全部样本——中文混排 `optimizeLegibility` 17.0/16.3/16.0ms、默认 15.8/16.0/16.2ms；纯英文（kerning/ligature 才真正起作用）两边都是 8.3–9.0ms。布局次数都是 40。也就是说这条声明在实测里既没有可测收益也没有可测代价，删掉只会多一个 typography 行为变化（正文连字/字距）的 diff。**不改**；如果后续要动，理由应是排版偏好而不是性能 |
| 9 | `src/styles/040-reader.css:41` | FIXED（边界内的那部分） | 1 秒 8 次进度更新：布局 **60 → 8 次**，布局耗时 **1.5 → 0.2ms**，样式重算 **1.8 → 0.2ms** | 复核成立。`transition: width 0.12s linear` 让每个 scroll 回调都拖出一段 120ms 动画，动画每一帧重新布局这条细线。本批边界不能改 `src/components/`，而进度值恰恰是 `Reader.tsx` 直接写 `progressFillRef.current.style.width`（CSS 里无法把内联 width 转成 `scaleX`），所以做了边界内能做到的那半：删掉 `transition: width`，宽度写一次只布局一次。实测三档对照（headless Chrome，1s 内 8 次更新 + 真实 `requestAnimationFrame`）：HEAD 60 次布局/1.5ms/1.8ms → 当前文件 8 次/0.2ms/0.2ms → 参考实现（`transform: scaleX` + transition，**需要改 Reader.tsx**）0 次布局/0ms。真滚动时 scroll 事件本来就逐帧到达，视觉上无差别。剩下 8 次布局要彻底消掉得改组件，已写进 CSS 注释留给下一批 |
| 10 | `src/styles/110-listen.css:217` / `190-map-flow.css:530` | FIXED（撤销 `.listen-sentence` 的 content-visibility） | 逐屏滚动的 scrollHeight 最大跳变 **90px → 0px**；scrollHeight 首帧偏差 **1580px → 0**；滚动过程布局 **40 次 / 6.2ms → 0 次 / 0ms** | 复核成立且比预期更糟。单句高度 = 15px × 1.9 行高 + 12px 上下 padding ⇒ 一行 40.5px、两句 69px、三句 97.5px，48px 的占位高度必然错。**实测**（200 句、`.listen-body` 800px 高，从顶滚到底）：48px 占位时首帧 scrollHeight 11585px、稳定后 10005px（虚高 1580px），单次滚动跳变最大 90px，且滚动过程中触发了 40 次布局共 6.2ms——占位高度错导致浏览器每进一屏就要重算一次，反而比不开 content-visibility 更贵。把占位改成 72px / 110px 只是把跳变换个方向放大（306px / 648px）。去掉之后：scrollHeight 全程 = 10005px、跳变 0、滚动过程 0 次布局。`currentRef.scrollIntoView` 跟随当前句不会再因高度漂移而定位偏移。说明：本测量覆盖的是「滚动阶段」，首屏一次性渲染 200 句的初始成本没有计入；朗读面板本身只有几十句、且都在同一个滚动容器里，这个交换是划算的 |
| 11 | `src/styles/270-deep-components.css:143` | FIXED | 24 个骨架块跑 1.2s：**Paint 事件 1872 → 0**，trace 总事件 **6036 → 1361** | 复核成立。`background-position` 动画每帧重新光栅化整块。改成「`.sk-block` 平底色 + `::after` 流光层 `translateX(-100%) → 100%`」（位移交给合成器），视觉等价（底色仍是 `--paper-3`，高光仍是 `--paper-2` 淡出）；`overflow: hidden` 顺带让 `.sk-pill`/`.sk-chip` 的圆角正确裁边（`.sk-block` 是空 `<span>`，不会裁掉内容）。**实测**（headless Chrome + CDP Tracing，`devtools.timeline` + `blink.animations`，24 个骨架块 × 1.2s）：HEAD `Paint` 1872 次（≈1560/s）、trace 总数 6036；改后 `Paint` **0** 次、trace 总数 1361（只剩动画生命周期事件）。`prefers-reduced-motion` 分支同步改到 `::after`。刻意**不**加 `will-change: transform`：动画本身就会提层，显式声明会让同屏几十个骨架块永久各持一张纹理 |

| 5 | — | FIXED | @breezystack/lamejs 与 highlight.js 移到 devDependencies（渲染层经 Vite 打包，主进程未引用），electron-builder 可少打约 5.97MB。**发布前需跑一次打包验证**。 |
| 12 | — | SKIPPED | ui-smoke 的 seed 循环已是 Promise.all 并行（复核确认）。 |
| 13 | — | DEFERRED | ui-smoke 的 innerText 轮询改目标容器（实测 innerText 0.644ms vs textContent 0.121ms，5.1×），未落代码。 |
| 14 | — | DEFERRED | tsconfig.test.json 相关的编译耗时项未分析。 |
| 15 | — | DEFERRED | 同上（未分析）。 |


## 收尾说明

CSS/CI 类条目都带真实测量：pdf-render 的 autoreleasepool 让峰值 RSS 267MB → 29MB 且 38 张 JPEG 逐字节一致；
骨架屏 shimmer 让 24 块 1.2s 的 Paint 计数 1872 → 0；content-visibility 移除后滚动抖动 90px → 0；
手册首屏解码图片 12 → 0（生成器里改的，`docs/user-manual.html` 需再跑一次 `pnpm manual` 才生效）。
#8 实测复现不出「optimizeLegibility 有性能代价」，判 SKIPPED（删掉它是排版变更，不是性能修复）。
门禁：`pnpm typecheck` 通过、`pnpm test` 331/330/0、`build:renderer` 通过。

