# low 修复日志：hooks-lib（配额 20 / 共 54）

范围：`shared/ipc-schemas.ts`、`src/hooks/*`、`src/lib/*`。不改 `src/components/`、`src/App.tsx`、`electron/`。

判定口径：`FIXED` = 真 bug 且有最小 diff；`SKIPPED` = 代码已落实；`LOW-VALUE` = 纯风格/无行为差异；`NEEDS-DECISION` = 需决策或需要越界改动。

| 序号 | 位置 | 判定 | 说明 |
| ---- | ---- | ---- | ---- |

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | — | FIXED | shared/ipc-schemas 新增 suggestedFileNameSchema：控制字符与路径分隔符换空格、折叠空白、空串拒绝，应用于 saveText/saveTextFile。 |
| 2 | — | FIXED | code-language 新增 aliasOf()，用 hasOwnProperty 守卫替代原型链命中。 |
| 3 | — | FIXED | 抽出 src/lib/escape-html.ts（补单引号转义），highlight 与 blog-export 改引用；electron 侧两份同类实现越界未动。 |
| 4 | — | FIXED | 7 处可选选项对象 .optional() → .nullish()，主进程已全部用 options?.x 取值，传 null 安全。 |
| 5 | — | FIXED | useBookTranslation 的 event.failed 改 Array.isArray 判定，跨进程缺字段不再抛 TypeError 吞掉提示。 |
| 6 | — | FIXED | useBookshelf 给 setProgress 单独 catch + 针对性 toast，不再污染「打开章节失败」。 |
| 7 | — | FIXED | refreshBook 同章分支并行刷新 listChapterMarks，按 chapterSeq 防旧章覆盖。 |
| 8 | — | FIXED | 删除当前书时补 resetChapterView/resetBookView/refreshBookmarks。 |
| 9 | — | FIXED | useCoreMode 用 DEFAULT_CORE_MODE + 白名单解析，等于默认值时 removeItem。 |
| 11 | — | FIXED | useGeneration 新增 cancelRequestedRef：先置位再发 IPC，丢弃在途 partial，取消失败时撤销标记。 |
| 12 | — | FIXED | useNavigation 用单调自增 nextNavKey 替代 Date.now()。 |
| 13 | — | FIXED | useReaderSession 新增 pendingContext，书/章一变即丢弃残留 pendingNoteId。 |
| 14 | — | SKIPPED | 主进程 createChapterMark 已对空白 quote 抛「没有选中文字」，渲染端无需重复拦截。 |
| 26 | — | FIXED | code-language 拆出 looksLikeTypeScript（只认 interface X / type X =），置于 JS 判据之前。 |

## 第 1 波小结（1–26 抽样）

13 FIXED + 1 SKIPPED。覆盖：IPC 边界文件名清洗、原型链污染守卫、可选参数 nullish 契约、
进度/取消/导航的时序守卫、`escape-html` 抽出共用。
收尾由我补跑：typecheck 绿、331 用例 330 通过 0 失败、check:boundaries 通过。


## 第 2 波（第 21–25、27–41 条，配额 20）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 27 | `#21 src/lib/blog-export.ts:53` | FIXED | `bookDescription` 新增 `truncateDescription`：按码点截断 + 英文回退词边界 + 去尾空格；清洗正则补剥原始 HTML 标签、脚注 `[^n]`、表格分隔行与竖线。 |
| 28 | `#22 src/lib/book-compose.ts:54` | FIXED | `EMPTY_GENERATION` 改为 `Object.freeze({...})`：作为 `useState` 初始值时不再能被某个 setter 原地改坏（现有 setter 全部是展开新对象，行为不变）。 |
| 29 | `#23 src/lib/book-compose.ts:45` | FIXED | 新增 `normalizeUsage`：三个计数字段都必须是有限非负数字才透传，`null`/字符串/缺字段回落 `undefined`。 |
| 30 | `#24 src/lib/book-compose.ts:132` | FIXED | `versionLabel` 在 `createdAt` 非法时直接返回标题，不再拼出 `" · 标题"`；并补注释说明按本机时区展示。 |
| 31 | `#25 src/lib/citation.ts:121` | FIXED | `citationFilename` 增补控制字符（含 `\u0000`）过滤，并在 `slice(0,80)` 后再 `trim()`，避免以空格结尾/含非法字符的文件名。 |
| 32 | `#27 src/lib/code-language.ts:233` | FIXED | `^<svg` 提前单独判断并返回 `'SVG'`（与 ALIASES 一致）；HTML 分支只保留 `^<?xml` → `'XML'`。 |
| 33 | `#28 src/lib/content-events.ts:25` | FIXED | 派发端补 `isContentCurrentDetail` 校验，非法 detail 打 `console.warn` 并不派发；监听端守卫与多余可选链此前已就位。 |
| 34 | `#29 src/lib/enhance-images.ts:31` | FIXED | 只放行 `;base64,` 的 data URL（非 base64 走 fetch 重新编码）；`reader.result` 非字符串/空串时 reject「读取图片失败」而不是静默传空串。 |
| 35 | `#30 src/lib/errors.ts:91` | FIXED | 抽出 `stripIpcPrefix`，循环剥离嵌套的 `Error invoking remote method '…':` 前缀（上限 8 层防御）。 |
| 36 | `#31 src/lib/flow-image.ts:116` | FIXED | `getContext('2d')` 为 null 时抛「导出图片失败：画布不可用。」，不再静默返回缺背景的原图（与本文件既有的抛错风格一致）。 |
| 37 | `#32 src/lib/highlight.ts:64` | FIXED | `LANGUAGE_IDS` 补 `R: 'r'`（消除与 ALIASES 的漂移），取值改走 `languageIdOf()` 做自有属性检查，防 `constructor`/`toString` 命中原型链。 |
| 38 | `#33 src/lib/links.ts:31` | FIXED | `snippet` 改按码点截断（`Array.from`），英文回退到词边界、截断后去尾空格；代理对被切断的乱码问题消除。 |
| 39 | `#34 src/lib/listen-script.ts:8` | FIXED | `SPEAKER_LINE` 去掉 `i` 标志：`- a: 苹果`/`b: 香蕉` 这类定义列表不再被当成说话人标记（实测已回归为正文），大写 A/B 对白解析不变。 |
| 40 | `#35 src/lib/mermaid-graph.ts:83` | FIXED | 新增 `nodeIdMap`：按 `node.id` 去重后生成下标，重复 id 只输出首次出现的节点、边全部指向同一真实节点；`ids.get(...)!` 的非空断言改为显式跳过。实测重复 id 输入输出 `n0["甲"]` + `n1["乙"]` + `n0 -->\|书\| n1`。 |
| 41 | `#36 src/lib/mermaid.ts:33` | FIXED | `currentThemeVariables` 同时判 `document.documentElement` 为空，回落 `PAPER_THEME`，不再让 `getComputedStyle(null)` 抛 TypeError 打断渲染。 |
| 42 | `#37 src/lib/note-display.ts:22` | FIXED | `flatten` 入参改 `unknown` 并做类型保护（非字符串按空串），坏数据不再让笔记库/知识地图渲染抛 TypeError 白屏；两处皆空时沿用既有 `t('未命名')` 兜底。 |
| 43 | `#38 src/lib/note-index.ts:46` | FIXED | `backlinksFor` 已在用 `normalizeWikiTitle` 归一化查询（第 1 波前的既有实现），本次补上自引用过滤 `item.id !== note.id`；空结果仍返回共享冻结的 `EMPTY`（测试依赖同一实例）。 |
| 44 | `#39 src/lib/preferences.ts:38` | SKIPPED | 已修：`void bridge.saveUiPreferences(...).catch(() => undefined)` 已换成 `saveRemote()`，两条分支都走 `reportRendererError('preferences.save', …)`，没有静默吞错。 |
| 45 | `#40 src/lib/publish-cover.ts:236` | SKIPPED | 已修（原报告前提失效）：`coverBase64` 全仓无调用方；真正落盘的 `publish-package.ts` 已改用 `decodeCover()`，前置校验 `^data:image/...;base64,` 前缀、base64 字符集、长度 4 对齐与 0 字节，非法即抛业务错误。 |
| 46 | `#41 src/lib/publish-package.ts:60` | FIXED | `safeName` 增补控制字符（`\u0000-\u001f\u007f`）过滤，并在 `slice(0,70)` 之后去掉结尾空格与点，避免 macOS/SMB 上无效文件名与「 发布包」的双空格。 |

## 第 2 波小结（21–25、27–41，配额 20）

17 FIXED + 3 SKIPPED。覆盖四类：

- **落盘/导出脏数据**：#25 `citationFilename`、#41 `safeName` 补控制字符过滤与「截断后再 trim」；
  #21 摘要清洗补 HTML/脚注/表格、改按码点+词边界截断；#40 复核后前提已失效（`coverBase64` 无调用方，
  真正落盘的 `decodeCover` 已做前缀校验）。
- **跨边界健壮性**：#23 `usage` 白名单归一化、#22 `EMPTY_GENERATION` 冻结、#24 非法时间不再拼出
  `" · 标题"`、#30 嵌套 IPC 前缀循环剥离、#36 `documentElement` 判空、#37 `flatten` 类型保护。
- **错误不再静默**：#31 画布不可用改为抛错（并补 en.json 文案）、#34 非 base64 data URL 重新编码、
  #29 `reader.result` 为 null 时 reject、#28 派发端非法 detail 打 warn。#39 复核后已由 `saveRemote`
  的 `reportRendererError` 覆盖。
- **数据不一致**：#35 图节点按 id 去重、#38 反链接过滤自引用、#32 `LANGUAGE_IDS` 补 `R` + 原型链守卫、
  #33 `snippet` 按码点截断、#27 SVG 标签回归 `'SVG'`、#26 见第 1 波。

收尾实跑：`pnpm typecheck` 绿；`pnpm test` 331 用例 / 330 通过 / 0 失败 / 1 跳过（与基线一致）；
`pnpm check:boundaries` PASSED。无 scratch 文件残留。

> 跨线备注：`src/components/KnowledgeMap.tsx` 由 components 线新增了 `个概念一`、`个跨书概念一`、
> `条带标签笔记一`、`没有匹配的节点` 四个 `t()` 文案，缺英文翻译会让 i18n 用例变红。翻译文件
> `src/lib/locales/en.json` 在本线边界内，为不留红灯补了这四条英文（单复数按 `countUnit` 约定：
> `concept` / `cross-book concept` / `tagged note` / `No matching nodes`）。

## 第 3 波（第 47–54 条，收尾）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 47 | `#47 src/lib/share-card.ts:632` | FIXED | `book?.cards.length` → `book?.cards?.length`，与下面 `(book?.cards ?? [])` 的兜底一致。实测把 `cards: undefined` 的书塞进 book 模板：HEAD 抛 `TypeError: Cannot read properties of undefined (reading 'length')`（整卡渲染失败），修后正常出图、知识点数落到 `0`。 |
| 48 | `#48 src/lib/share-visual.ts:173` | FIXED | `drawTracked` 循环每个字符都累加 `spacing`，返回值因此含尾随字距；改为 `count > 0 ? cursor - x - spacing : 0`，与 `drawTrackedRight` 的 `reduce(..., -spacing)` 用同一个「视觉宽度」定义。实测同一段 tracked 文本：HEAD 返回 98.51，修后 96.31（恒差一个 `spacing = 2.2`）。全仓无调用方消费该返回值，故纯契约修正、渲染不变。 |
| 49 | `#49 src/lib/share-visual.ts:273` | FIXED | 下划线位置/厚度改由行高推导：`offset = Math.max(2, lineHeight - 9)`、`thickness = Math.min(1.5, Math.max(1, lineHeight * 0.15))`。实测 `lineHeight` 44 / 11 与旧值逐像素相同（下划线 y 35 / 2，厚 1.5），6 / 4 从 -3 / -5（跑到文字上方、落进上一行）回到 2，厚度降到 1。 |
| 50 | `#50 src/lib/share-visual.ts:308` | FIXED | 新增 `normalizeQuotes`：成对把直双引号归一成 `“…”`，`KEY_PATTERNS` 不用改；单引号不归一（英文撇号 `don't` / `John's` 与单引号无法区分，成对归一会造出 `‘s John’` 假短语，已在注释里写明）。实测 `从"把每件事都做完"转向"先决定什么值得做"。`：HEAD 提取为空串（整条最高优先级引号规则漏掉），修后得到 `“先决定什么值得做”`，与弯引号原文结果一致。 |
| 51 | `#51 src/lib/share-visual.ts:374` | NEEDS-DECISION | 复核后「首次出现即画错」的前提不成立：`matched` 取的是**最长**可匹配前缀，若行内某处继续匹配短语，那里必然存在更长前缀、循环会先命中它。真正画错的只剩「最长前缀在同一行重复出现」这一种，而行内没有任何信息能判定短语真实起点。我先按报告建议实现了「整短语优先 + 按后续匹配长度打分」，实测与旧实现逐字一致（重复前缀行 `underlineStart` 两版都是 7 / 5），属无效改动，**已回退**。正解要让 `fitBlock`/`drawEmphasizedLines` 传递短语在源文本里的绝对偏移（7 处调用点 + 换行装箱结构），属接口设计决策，留给下一轮。同处相邻缺口一并记录：key 以「知道」这类常用二字开头时，任何含该二字的行都会被标下划线（假前缀），也只能靠源偏移解决。 |
| 52 | `#52 src/lib/useDialogFocus.ts:33` | FIXED | 新增 `isVisibleElement`：优先 `checkVisibility({ visibilityProperty: true })`（Electron 44 = Chromium 140 原生支持），退回 `getClientRects().length > 0 && visibility !== 'hidden'`。两条误判都修掉——`position: fixed` 的可见元素 `offsetParent` 恒为 null 会被剔出焦点环；`visibility: hidden` 的元素仍被当成可聚焦项、Tab 停在看不见的控件上。不校验 `opacityProperty`：淡入动画（0 → 1）期间会把焦点环判没。 |
| 53 | `#53 src/lib/useDialogFocus.ts:71` | FIXED | 归还焦点前先判堆叠，沿用 `onKey` 已有的栈顶约定（`[aria-modal]` 在 DOM 里越靠后越顶层）：本对话框不是栈顶、或焦点已落在别的 modal 里时不抢。反例特意保留——ConfirmDialog 关掉、下面那个对话框还在时本对话框就是栈顶，照旧归还，否则焦点掉到 body。按 15 处调用点复核过：多数是 `open=true` 常驻、关闭即卸载，卸载后自身已脱离文档，由 `contains`/`isConnected` 判据覆盖，不会把自己误算成「上层 modal」。无 DOM 测试环境（仓库里没有 jsdom），本条以调用点复核为准。 |
| 54 | `#54 src/lib/xhs-carousel.ts:676` | FIXED | 分页点间距改由可用宽度推导：`min(14, (CONTENT_WIDTH - 9) / (total - 1))`，低于最小间距 6（约 150 页以上）退化成居中的「当前页 / 总页数」文字。实测 102 页：HEAD 分页点横跨 40..1079（越出内容区 992 的像素 267 个，两端被画布裁掉），修后 88..991、越界像素 0；202 页 HEAD 同样溢出，修后是 `2 / 202` 文本；6 页 / 32 页两版完全一致（间距仍是 14，无行为漂移）。 |

## 第 3 波小结（47–54，收尾）

7 FIXED + 1 NEEDS-DECISION，队列 54 条全部处理完毕。本波覆盖三类：

- **跨边界脏数据/未保护取值**：#47 `book?.cards?.length`（`cards` 缺字段整卡白屏）。
- **绘制契约与版式鲁棒性**：#48 tracked 文本宽度定义统一、#49 下划线随行高收口（紧凑版式不再跑到
  文字上方）、#54 分页点按页数自适应并带文字退化。
- **焦点管理**：#52 可见性判据换 `checkVisibility`、#53 归还焦点前判栈顶。
- **导入脏数据**：#50 直双引号归一后再提取关键短语。
- #51 是唯一判定「不能靠最小 diff 修」的一条：报告给的两个做法实测与旧行为等价，正解需传源偏移。

收尾实跑（改完复跑一遍）：`pnpm typecheck` 绿；`pnpm test` 331 用例 / 330 通过 / 0 失败 / 1 跳过
（与基线一致，跳过的是视觉基线用例，CI 环境下自跳）；`pnpm check:boundaries` PASSED。
无 scratch 文件残留（临时探针全部建在 `/tmp` 并已删除，`/tmp` 之外未落任何文件）。

### 逐像素中立性验证（本波自证）

本波改了三个绘制函数（#48/#49/#50/#54），因此额外用 `@napi-rs/canvas` 把 `docs/visual-baseline.json`
的 6 张图重渲了一遍，并与「把本波 4 个文件回退成 HEAD 版」的副本对比：`share-quote` / `share-knowledge` /
`share-condensed` / `share-book` / `xhs-cover` / `xhs-content` 六张哈希逐张相同 → 本波改动对现有模板
输出**零像素差**。

> 跨线备注（不是本波引入、也未越界修改）：`docs/visual-baseline.json`（2026-11-13 提交）里的
> `share-condensed` 期望值与当前渲染不符（期望 `6f3692…`、实际 `08c8b8…`）。用回退到 HEAD 的四个文件
> 复跑同样得到 `08c8b8…`，说明是 2026-11-26 那几波 medium 修复留下的既有差异；`docs/` 不在本线边界内，
> 没有动它。该用例在 CI 环境自动跳过，所以 `pnpm test` 仍是绿灯；要收敛请由能改 `docs/` 的线跑一次
> `UPDATE_VISUAL=1 pnpm test`。
