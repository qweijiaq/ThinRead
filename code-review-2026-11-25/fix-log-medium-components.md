# 修复记录：medium / components（第一轮 1–20，第二轮 21–50）

> 来源：`fix-queue-medium/components.md`（共 262 条；第一轮处理 1–20，第二轮接 21–50，做完即停）。
> 状态：两轮共 50 条全部有判定 —— 第一轮 18 FIXED + 2 FIXED（局部，3、12）；第二轮 26 FIXED + 3 FIXED（局部：24、41、43）+ 1 SKIPPED（39，代码里已是修好的形态）。
> 判定口径：FIXED = 代码已改且 `pnpm typecheck` 绿；SKIPPED = 复核后不改（附理由）；LOW-VALUE = 纯风格零风险收益；NEEDS-DECISION = 需产品/架构拍板，本轮不动代码。
> 改动范围：仅 `src/components/`、`src/lib/locales/en.json`。未触碰 `electron/`、`src/hooks/`、`src/lib/`（locales 除外）、`shared/`、`tests/`。
> 新增文案全部补进 `src/lib/locales/en.json`（`tests/i18n.test.ts` 要求每个 `t()` 字面量都有英文词条）：第一轮 15 条，第二轮 12 条 + 清掉 1 条永远命不中的死词条（见 #23）。
> 验证：每批 `pnpm typecheck` 绿；第二轮收尾 `pnpm test` → 316 pass / 0 fail / 1 skip（skip 是既有的视觉基线用例，与本次改动无关）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | src/components/AppLockScreen.tsx:48 | FIXED | `error` 改为 `{ text, kind }` 结构；catch 不再把 `err.message`（IPC/SQLite 英文串、可能含数据目录路径）打到未解锁界面，只 `console.error` 原始错误 + 展示「解锁失败，请重试。」。 |
| 2 | src/components/Markdown.tsx:61 | FIXED | 去掉 `dangerouslySetInnerHTML`：新增 `sanitizeMermaidSvg()`，用 `DOMParser('image/svg+xml')` 在惰性文档里解析（不执行脚本），按 SVG 标签白名单删掉非绘图元素子树、剥掉 `on*` 事件属性与 `javascript:`/`vbscript:`/`data:text/html` 值（`href` 只留 `#` 段与 `data:image/`），`foreignObject` 内只留无属性的排版标签；最后 `importNode` 挂载，全程不走 innerHTML 解析。注释写明「strict 配置只是前提，不是防线」。导出侧 `src/lib/mermaid-html.ts` 在本轮边界外，未改。 |
| 3 | src/components/Reader.tsx:1270 | FIXED（局部） | 新增 `chapterDeepLink(bookId, chapterId)`：两段 id 都 `encodeURIComponent`，并把格式说明（与 `shared/deep-link.ts` 的 `parseDeepLink` 成对维护）写在唯一写点旁边。真正的 shared 层构造函数需要改 `shared/deep-link.ts`，超出本轮"只改 components"边界，留作下一轮。 |
| 4 | src/components/Select.tsx:184 | FIXED | 弹层容器改 `role="presentation"`（它同时装着搜索框和空态提示）；选项单独包一层 `div.ui-select-list[role=listbox]`，`aria-label` 移到这里，并加 `aria-activedescendant` 指向活动项；每个 option 用 `useId()` 生成稳定 id。选项本身仍是 roving DOM focus，所以两组机制不冲突。 |
| 5 | src/components/WebDavPanel.tsx:164 | FIXED | 新增 `normalizeUrl()`：`trim()` + 去掉尾部斜杠；`https:` 直接放行；`http:` 弹项目内 `confirmDialog` 明确「凭据明文过网 + 会落盘」后再继续；其它协议直接拒绝并提示。确认框返回前一直占着 `busy`，取消/非法时释放。 |
| 6 | src/components/AppLockScreen.tsx:23 | FIXED | 计时漂移上一轮已改成「时间戳 + 只依赖 cooldownUntil 的 interval」，复核确认无漂移；本轮补第 2 个问题：interval 归零时清掉 `kind === 'cooldown'` 的报错（按 kind 判断，不匹配文案），冷却结束不再残留「请 10 秒后再试」。 |
| 7 | src/components/AppLockScreen.tsx:34 | FIXED | 提交改为 `onUnlock(passcode.trim())`——与主进程 `createAppLock(passcode.trim())` 的存储口径对齐（注释写明），粘贴带首尾空格的密码不再白耗一次尝试额度；catch 分支补 `setPasscode('')` + 回焦，与 `!ok` 分支语义一致。 |
| 8 | src/components/AppLockScreen.tsx:76 | FIXED | `bridge.openDataDir()` 补 `.catch`：`console.error` + 界面提示「打开数据目录失败，请重试。」，IPC reject 不再是被吞掉的 unhandled rejection。与 SettingsDialog 的重复实现未抽公共组件（两行调用，抽取要动 SettingsDialog 的按钮样式与布局，收益不抵风险），留给后续重构。 |
| 9 | src/components/BookCompose.tsx:304 | FIXED | 自动合并的 `setTimeout` 句柄存进 `autoComposeTimerRef`，合并前先 clear，effect cleanup（换书/卸载）里也 clearTimeout 并复位 `autoComposeRef`；回调改走 `composeRef`（每次渲染用 `useEffect` 更新为最新的 `compose`），不再依赖 `[book.id]` 那次渲染的过期闭包。 |
| 10 | src/components/BookCompose.tsx:352 | FIXED | `cancelFormat` / `cancelGeneration` / `cancelCompose` 全部加 try/catch：失败时 `console.error` + 界面提示「…任务可能仍在运行」，并且**不**回置状态（任务确实可能还在跑，谎报"已取消"才是原 bug 的另一半），成功才回置。 |
| 11 | src/components/BookCompose.tsx:414 | FIXED | 新增 `composeLockRef` / `generateLockRef` / `oneClickLockRef` 三个同步锁：`compose` 进入即占锁、`finally` 释放；`generateBook` 拆成薄包装（占锁）+ `runGenerateBook`（原逻辑）；`oneClick` 在 `await confirmDialog` 期间用 ref 占住，避免同帧连点弹出两份确认框、并发跑两份整本生成。 |
| 12 | src/components/BookCompose.tsx:433 | FIXED（局部） | 新增 `isCancellationError()`：认 `err.name === 'AbortError'` 以及 `取消`/`cancel`/`abort` 三类已知措辞，不再只匹配单个中文字面量；命中走中性提示「已取消合并。」。彻底的结构化方案（主进程返回 `err.code === 'cancelled'`）需要改 `electron/ai/*`，超出本轮边界，已在注释里标明。 |
| 13 | src/components/BookCompose.tsx:448 | FIXED | `selectVersion` 顺序改为「同值早退 → `dirty` 时先 `confirmDialog`（项目内确认框，不丢草稿）→ 找不到版本时显式报错 → 再改 `selectedVersion`」。`Select` 是受控组件，取消时下拉框留在原版本；同时去掉了「先设 selectedVersion 再发现 artifact 不存在」的半截状态。 |
| 14 | src/components/BookTrashDialog.tsx:22 | FIXED | 补 `useLocale()`，对话框打开期间切语言会重渲染。 |
| 15 | src/components/BookTrashDialog.tsx:27 | FIXED | `useDialogFocus` 的 onClose 改为守卫闭包 `() => { if (!busy) onClose() }`——`useDialogFocus` 每渲染刷新 `closeRef`，闭包拿到的是最新 `busy`；Esc 与遮罩、关闭按钮三处入口行为一致，恢复/删除进行中不会被 Esc 关掉。 |
| 16 | src/components/BookTrashDialog.tsx:32 | FIXED | 拉取前 `setBooks([])`：骨架屏期间不再同时渲染上一轮的过期条目（那些行的恢复/彻底删除按钮本来不受 `loading` 限制），底部「N 本书」也不会显示过期计数。 |
| 17 | src/components/ChapterList.tsx:44 | FIXED | `buildBlocks` 改为「按 partKey 复用已建分组」（`Map` 去重），不再只和上一个 block 比较。同一分篇被无分篇章节隔开时可以正常合并：消除重复 React key，也不会出现「折叠一个、另一段同名分篇跟着折叠」和 `part-count` 只算一半。 |
| 18 | src/components/ChapterList.tsx:73 | FIXED | 折叠 key 加书前缀：`scopedKey = 首章 id + '\u0000' + partKey`（`ChapterMeta` 里没有 bookId，父组件也没透传，首章 id 是同书稳定、换书必变的书级信号，注释已说明）。另外补一个清理 effect，只保留当前书当前分篇的 key，Set 不再只增不减、分篇改名后再改回来不会莫名处于折叠态。 |
| 19 | src/components/ChapterList.tsx:201 | FIXED | `partIndex` 改用 `block.chapters.find(entry => entry.chapter.partIndex !== null)?.chapter.partIndex ?? null`（首章为 null 而后面有的情况现在也能重命名）；去掉 `!=` 宽松比较；找不到 partIndex 的旧分篇直接不渲染重命名按钮，而不是点了静默无效。 |
| 20 | src/components/ChapterTrashDialog.tsx:75 | FIXED | 引入 `busyRef` 同步锁 + `lock()/unlock()`：`purge`/`empty` 在 `await confirmDialog` **之前**上锁（取消时由 finally 释放），解锁只在「锁仍属于本次操作」时执行，后完成的操作不会被前一个提前解锁、也不会重复删除；`empty` 额外比对 id 快照（与 BookTrashDialog 一致），确认框里的数量过期时刷新列表并要求重新确认。 |

## #2 补验：sanitizer 运行时验证（真实 DOMParser，非阅读代码）

上一轮 #2 只做了代码改动、没跑运行时验证，本轮补上。

- 方法：Electron 44 起一个 `show: false` 的 `BrowserWindow`（真渲染进程、真 `DOMParser`），用 esbuild 把 `src/components/Markdown.tsx` 里的 `sanitizeMermaidSvg` 打成 IIFE 注入页面（本轮为该函数加了 `export` 以便驱动真实实现，未改逻辑），再 `webContents.executeJavaScript` 跑断言。Node 侧没有 DOMParser（仓库未装 jsdom/linkedom），所以走 Electron 渲染进程而不是 node 替身。
- 三类输入：① 良性 mermaid SVG（含 `style`/`defs`/`marker`/`g`/`rect`/`text`/内部锚点 `#nodeA`）；② 恶意 SVG（根节点 `onload`、`<script>`、`<a xlink:href="javascript:">`、`image href=javascript:`、`data:text/html`、`<animate>`、外链 `<use>`）；③ `foreignObject` 里的 `img[onerror]` + `script` + `iframe` + 带 `style`/`onclick` 的 `<p>`。
- 断言结果：**18/18 通过**（耗时 ~1.3s，退出码 0）。关键几条：
  - 良性：返回 `svg` 根节点，保留 `g/rect/text`（11 个元素）、`viewBox`/`class`/`marker`、内部锚点 `href="#nodeA"`，`importNode` 挂载后 `rect` 有盒子 → 不是"清洗一空"。
  - 恶意：危险构件计数 **input=7 → output=0**（`<script`、`on*=`, `javascript:`, `data:text/html` 全部归零），`<animate>` 被移除，`data:image/png` 保留；`importNode` 挂载 + 等 120ms 后 `window.__pwned` 仍是 `undefined` → 没有任何 handler 真的执行。
  - `foreignObject`：`img/script/iframe` 全部消失，`<p>` 保留文字但 `style`/`onclick` 被剥掉；挂载后 `img[onerror]` 未执行。
  - **阳性对照**：同一探针在未经清洗的 `innerHTML = '<img src="x" onerror="window.__pwned=99">'` 上确实置位 `__pwned=99` → 证明"未执行"是清洗的效果，不是探针失灵。
  - 边界：非 `svg` 根、空串、畸形 XML 均返回 `null`（渲染层回退到代码块）。
- 结论：**#2 的 sanitizer 运行时验证通过**。验证脚手架放在 `/tmp/svg-sanitizer-check/`，跑完即删（`tests/` 不在本线改动边界内，故不落成常驻单测）。

## 本批（21–50）判定

**覆盖 30 条（21–50），判定：FIXED 26 条 + FIXED（局部）3 条（24、41、43）+ SKIPPED 1 条（39，代码里已修好，队列是旧快照）。** 本轮按根因聚类改，一次修一类：

| 根因 | 条目 |
| --- | --- |
| A. 模块级 `t()` 把译文固化在 import 时刻 / 组件没订阅 locale | 22、32、40 |
| B. dialog 里的异步 IPC 动作缺 in-flight 锁、失败被静默吞掉 | 30、33、36、43、46 |
| C. 常驻挂载组件重开时状态不复位 / 计时器与监听泄漏 | 29、34、37、38、43、44、49 |
| D. 展开态与派生量口径不一致（截断、价格、缺失字段） | 45、47、50 |
| E. 不可逆操作没有确认或没有反向通知 | 21、24、26 |
| F. 竞态与陈旧闭包（无 cancelled 守卫、无条件覆盖） | 25、41、42 |
| G. a11y 语义（半选态、隐藏的 stopPropagation） | 27、28 |
| H. 文案/拼装重复一处（引用块 `> >`） | 23 |
| I. 操作守卫缺失（busy/demo、偏好透传） | 31、35、48 |

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 21 | src/components/ChapterTrashDialog.tsx:79 | FIXED | purge 成功后补 `onChanged()`（与 restore/empty 一致）。主进程级联清掉该章笔记/书签/标记后，父组件的 `refreshBook` + `listBooks` 现在会被触发，书架卡片与章节列表的笔记计数不再停在删除前的数字。 |
| 22 | src/components/ChatPanel.tsx:22 | FIXED | `ANSWER_SUGGESTIONS` / `SOCRATIC_SUGGESTIONS` 改为只存中文原文 key，渲染时 `t(suggestion)`；发送也改成 `ask(t(suggestion))`，按钮文案与真正发出去的提问保持同一语言（旧写法在英文态下会把中文原文发给模型）。 |
| 23 | src/components/ChatPanel.tsx:67 | FIXED | 两处一起改：① 词条侧不再自带 `\n\n> `（旧 key 在源文件里是转义 `\n`、在 en.json 里是字面 `\\n\\n> `，运行时根本命中不了词典，同时会拼出 `> > 原文`）；现在词条只放「请解释这段原文：」，换行与 `> ` 由模板拼一次。② 填充改为**追加**到现有草稿末尾，不再覆盖用户写了一半的提问；追加式填充用 `appliedSeedRef` 做成幂等（StrictMode 会双跑 effect，否则会插两遍）。 |
| 24 | src/components/ChatPanel.tsx:98 | FIXED（局部） | 已加：模式按钮 `disabled={busy}`（流式输出中不能切）、有对话时先 `confirmDialog` 明确「两份模式共用一份存档、新对话会覆盖旧记录」、切换时**不再**立刻用空 turns 覆盖存档（切过去什么都没问就切回来，旧记录还在，第一次新提问才写档）。彻底方案（按 `chapterId + mode` 分 scope 各存一份 + 老数据迁移）需要产品拍板存档语义，本轮不动。 |
| 25 | src/components/ChatPanel.tsx:123 | FIXED | `void task.catch(() => undefined)` 改为上报：`setError('对话保存失败：…' + messageOf(err))` 并 `setArtifactId(null)`（失灵的 id 上继续 update 只会继续失败，清掉后下次保存走新建）。整轮对话不再既没落库、界面又毫无提示。 |
| 26 | src/components/ChatPanel.tsx:172 | FIXED | `regenerateLast` 补 `setSaved(null)`：重新生成后 index 不变但内容是新答案，不清「已存为笔记」会让按钮一直 disabled，用户没法把重写后的答案存进笔记。 |
| 27 | src/components/Checkbox.tsx:24 | FIXED | `checked` 扩展为 `boolean \| 'mixed'`，映射到 `aria-checked="mixed"`，框内渲染 `−` 并加 `is-mixed` class（用文本渲染横线，避免依赖 `src/styles.css`——那不在本线改动范围）。半选态点击按惯例变成「全选」。同时把真正的「全选」场景接上：`OrganizeDialog` 的 `全选章节` 现在按 `allSelected / someSelected` 传 `true / 'mixed' / false`。 |
| 28 | src/components/Checkbox.tsx:28 | FIXED | `stopPropagation` 变成显式 prop（默认 `true`，保持既有行为），并在接口注释里写清默认值的原因（整行可点击 + 行内复选框，不阻断会在同一帧里 toggle 两次）与代价（会挡住 document/root 上的冒泡阶段监听器）。调用方需要时可以关掉。 |
| 29 | src/components/CitationDialog.tsx:35 | FIXED | 重置只在 `open` 由 false→true 的那一刻发生（`wasOpenRef` 守卫），`title`/`author` 变化不再清空用户已填的 year/publisher/url/doi 与 style/status。这两个 props 留在依赖里只为在「刚打开」那一帧取到最新值。 |
| 30 | src/components/CitationDialog.tsx:61 | FIXED | 新增 `busy`：`copy()` / `exportFile()` 进入即置位并在 `finally` 释放，两个按钮 `disabled={busy}`，函数入口再判一次 `if (busy) return`。连点不会再串行弹出多个系统保存面板、也不会重复覆盖同一个文件。 |
| 31 | src/components/CitationDialog.tsx:68 | FIXED | 显式处理取消分支：`result.saved === false` 时 `setStatus(t('已取消导出'))`，把上一次残留的「已复制引用 / 已导出到 …」冲掉；异常分支也不再直接透出 `err.message`，改用 `messageOf(err)` 走统一文案。 |
| 32 | src/components/CodeBlock.tsx:6 | FIXED | `CodeBlock` 补 `useLocale()`。父级 `Markdown` 是 memo 且 `components` 走 useMemo，切语言时 props 不变、本来永远不会重渲染，英文界面里「展开/收起/复制」会停在中文。 |
| 33 | src/components/CodeReviewDialog.tsx:35 | FIXED | `copyReview` 加 try/catch：失败时 `setCopyError('复制失败：…')` 并走页面已有的 `inline-error` 样式展示，不再是被吞掉的未捕获拒绝、也不会出现「点了完全没反应」。 |
| 34 | src/components/CodeReviewDialog.tsx:37 | FIXED | 计时器句柄进 `resetTimerRef`，连续点击先 clear 再重设（不会被上一个计时器提前复位）；新增 `useEffect([open])` 在重新打开时清 `copied`/`copyError`，并在关闭/卸载的 cleanup 里 `clearTimeout`，不再对已卸载组件写状态。effect 放在 `if (!open) return null` 之前，符合 Hooks 规则。 |
| 35 | src/components/CompareModelDialog.tsx:23 | FIXED | 初始焦点选择器从 `'input, button'` 收窄为 `'input'`，并去掉输入框上的 `autoFocus`（与 hook 二选一，保留 hook）。`modal-head` 里的 `×` 在文档顺序上更靠前，之前 30ms 后焦点会被抢到关闭按钮上，打开后直接按 Enter 会关窗而不是提交对比。 |
| 36 | src/components/CompareModelDialog.tsx:44 | FIXED | 新增 `submitLockRef`（同步锁）+ `busyRef`（每次渲染同步最新 props）：`await confirmDialog` 期间再按 Enter / 再点提交直接早退，await 之后再校验一次最新的 `busy`。不会再出现「前一个 Promise 被 ConfirmHost 顶掉后永不 resolve、最后一次确认重复调用 onCompare」导致的整本/整章双跑（付费放大）。 |
| 37 | src/components/ConfirmDialog.tsx:65 | FIXED | 初始化下沉到 `open()`，`confirmDialog` 与 `confirmOptionDialog` 两个入口都按 `request.checkboxDefault` / `secondCheckboxDefault` 初始化（并同步写 ref）。`confirmDialog` 也能带 `checkboxLabel`，之前只有 option 入口会重置，上一个弹窗勾过的状态会泄漏到下一个。 |
| 38 | src/components/ConfirmDialog.tsx:80 | FIXED | `checked` / `secondChecked` 各加一份 ref（`setCheckedValue` / `setSecondCheckedValue` 同时写 state 与 ref），`finish` 读 ref 而不是闭包里的 state。`onKey` 的 effect 只依赖 `[pending]`，之前按 Esc 会把打开那一帧的初始值（`checked: false`）传回 `confirmOptionDialog`，勾选结果丢失。 |
| 39 | src/components/ConfirmDialog.tsx:93 | SKIPPED | 复核后**代码里已经是修好的形态**：`finish` 先取 `pendingRef.current` → 置 null → 在 `setState` updater **之外**调用 `optionResolve`/`resolve`，只有 `setPending(null)` 留在更新函数里。该修复来自更早的提交 `206f5d1 fix(renderer): 修复跨 scope 覆盖写与回收站误删`（队列是从更早的快照生成的，属报告与代码漂移）。本轮未再改动，仅顺带把 `checked` 改成读 ref（见 38）。 |
| 40 | src/components/ContentView.tsx:30 | FIXED | `STATUS_OPTIONS` / `KIND_OPTIONS` / `STATUS_LABEL` 去掉模块级 `t()`，只存中文原文 key；渲染处本来就有 `t(option.label)` / `t(STATUS_LABEL[...])`，二次翻译一并消除。英文启动后切回中文不会再显示英文标签。 |
| 41 | src/components/ContentView.tsx:144 | FIXED（局部） | ① 补 `cancelled` 标志与 cleanup：`initialItemId` 变了或卸载后，这条回落不再往列表里塞陈旧条目。② prepend 前先过 `matchesFilters()`（status/kind/bookId/favorite 与主进程 `listContentPage` 同口径，`active` = 非 archived/deleted；query 用包含匹配近似），不再把「不属于当前筛选」的记录插进列表——那种记录被归档/删除时会把 `total` 多减 1。**仍存的显示层取舍**：条目若不在第一页，第 0 页会渲染 31 行（分页总数仍以主进程 total 为准，不影响计数的正确性）；要做到行列严格对齐需要主进程支持按 id 定位页码，超出本线边界。 |
| 42 | src/components/ContentView.tsx:269 | FIXED | 改成 `if (action === 'source') setUndoToken(...)`：`apply(item, 'note' \| 'current')` 不再把上一次「应用到章节」的撤销 token 无条件清掉，「撤销上次应用」的入口不会在顺手存个笔记后消失。 |
| 43 | src/components/DeepParseOverlay.tsx:87 | FIXED（局部） | 组件侧已修：`onCancel` 类型放宽为 `void \| Promise<void>`，取消走 `requestCancel()` —— 失败时回滚 `cancelling` 并用 `messageOf` 显示「取消解析失败：…」，另有 15s watchdog（主进程既没 reject 也没结束任务时把按钮恢复，阻塞式弹窗不会永久卡死）；`startedAt` 进重置依赖，连续解析两本书时上一轮的 `cancelling=true` 不再残留。**边界外**：`src/App.tsx:1536` 仍是 `onCancel={() => void bridge.cancelBookImport()}`，把 promise 丢掉了，所以 IPC reject 依然到不了组件（不修 App.tsx 无法消掉这条 unhandled rejection），见待跟进。 |
| 44 | src/components/EchoDialog.tsx:18 | FIXED | 删掉挂在 window 冒泡阶段的 Esc 监听（以及随之无用的 `useEffect` import），只保留 `useDialogFocus`：它在捕获阶段处理 Escape，并且会判「只有栈顶 `[aria-modal="true"]` 才响应」「有 `.ui-select-popover` 时先关弹层」。上层 ConfirmDialog / ImportDialog / ShareDialog 的 Esc 不会再连带关掉这个弹窗，`onClose` 每帧新引用也不再导致 add/remove 每帧重跑。 |
| 45 | src/components/EchoDialog.tsx:74 | FIXED | 抽出模块级 `ECHO_SNIPPET_LIMIT` 与 `echoSnippet()`：截断与省略号统一按「归一化空白后的字符数」判断，并按**码位**（`Array.from`）切，含多余换行/缩进的导入卡片不会再「没截断却带 …」，也不会把 emoji 等代理对切成半个字符；`content` 做空值兜底，IPC 数据异常时不会因 `.replace` 直接抛错白屏。 |
| 46 | src/components/ErrorBoundary.tsx:43 | FIXED | 兜底复制路径整体包 try/catch（`bridge` 是 Proxy，preload 没注入 `window.api` 时**读属性**就同步抛 TypeError，而崩溃页已是最外层 UI、没有 ErrorBoundary 能接住）；失败不再 `.catch(() => undefined)`，新增 `copyFailed` 状态，按钮文案改成「复制失败，请改用导出诊断包」，不再让用户误以为已经复制成功。 |
| 47 | src/components/FormatPanel.tsx:119 | FIXED | `const removed = chapter.removed ?? []`：字段来自 SQLite/IPC，旧版本行记录可能没有它，缺省时 `removed.length` 会让整个面板白屏。 |
| 48 | src/components/FormatPanel.tsx:195 | FIXED | `RemovedRow` 新增 `disabled` 入参，`busy \|\| demo` 时禁用「保留」按钮（与页面其它入口一致，不会在 AI 正在整理或 demo 模式下并发发起第二次请求）；`onRestore` 补传 `{ skipReferences }`，「保留某段」的再次排版不再丢掉「忽略参考文献」偏好。 |
| 49 | src/components/GenerationPreflight.tsx:37 | FIXED | 新增 `useEffect([open])`：`open` 变 true 时 `setDontAsk(false)`（放在 `if (!open) return null` 之前，符合 Hooks 规则）。组件常驻挂载、state 不随关闭销毁，之前勾了「本次会话不再提示」再取消，下次打开仍是勾选态，容易在不知情下把本次会话所有付费确认都跳过。 |
| 50 | src/components/GenerationPreflight.tsx:43 | FIXED | 费用估算重构为 `estimateCost()` 四态：无价格 → 无法估算；两侧都是 0 → **本地模型不产生 token 费用**（原本被误导性地说成「未填写价格」）；只有一侧有价 → 「价格未填全，无法估算」（不再把另一侧当 0 算出一个明显偏低的金额，避免用户低估花费）；两侧都有 → 正常计算。顺带处理非有限值与负数。 |

## 待跟进（本批 21–50 的边界外部分）

- **24**：真正「切模式不丢对话」需要「一章一份存档」改成「一章 × 一模式一份存档」（`scope = chapterId + ':' + mode`）并迁移老数据，涉及 `electron/db-content.ts` 的 scope 语义与产品对存档的取舍 → NEEDS-DECISION，本轮只做到「有对话时先确认 + 切过去没提问不覆盖存档」。
- **43**：`src/App.tsx:1536` 的 `onCancel={() => void bridge.cancelBookImport()}` 把 promise 丢掉了，组件侧的 try/catch 接不到这条拒绝。需要在 App 里改成 `onCancel={() => bridge.cancelBookImport().catch(...)}`（`src/App.tsx` 不在本线边界内）。组件侧已用 15s watchdog 兜住「按钮永久不可点」的可感知症状。
- **41**：`matchesFilters()` 的 query 分支是「包含匹配」近似（主进程走全文索引）。要做到筛选、分页、行列数完全一致，需要 `listContentPage` 支持「按 id 定位所在页」或返回 pinned 条目；属主进程契约变更，未动。

## 待跟进（第一轮 1–20，边界外未改代码）

- 3：`buildChapterDeepLink` 应落在 `shared/deep-link.ts`，与 `parseDeepLink` 同文件成对演进（需要放开 `shared/` 边界）。
- 12：主进程把「用户取消」改成结构化错误码（`electron/ai/book-compose.ts`、`limiter.ts`、`retry.ts`），渲染层就不必再认文案。
- 2：导出路径 `src/lib/mermaid-html.ts` 仍直接用 mermaid 返回的 SVG 字符串拼 HTML，同样值得过一遍白名单清洗。
- 复核时顺带发现、但不在 1–20 范围内（留给后续条目）：`ChapterTrashDialog` 同样缺 `useLocale()`，且其 `useDialogFocus(open, onClose)` 的 Esc 也没有 `busy` 守卫。

## 第三轮 51–85（本轮）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 51 | src/components/ImportDialog.tsx:90 | FIXED | 重置口径改成「每次打开一律回默认值，本对话框不记忆任何跨次状态」：补齐 OPDS 七项（`opdsEntries`/`opdsNext`/`opdsSearchTemplate`/`opdsQuery`/`opdsUrl`/`opdsUser`/`opdsPass`）、`doclingProgress`，并把原先被保留的 `deepPdf`/`visionPdf`/`visionMaintain`/`visionPages` 一并复位（`skipReferences` 从此不再单独特殊）——消除「列表/分页链接指向旧地址」「明文密码驻留 renderer 内存」「旧进度闪现」三类问题，也消掉了重置策略不一致。`ocrJobs` 先清空再拉取，不再渲染上一轮残留行。**特意不重置** `busy`/`opdsBusy`：那是「真有一条链路在跑」的事实，关掉再打开不能让人以为可以再发一次导入，由各自 finally 收尾（注释已写明）。 |
| 52 | src/components/ImportDialog.tsx:96 | FIXED | 删掉挂在 document 冒泡阶段的整段 Esc effect，只保留 `useDialogFocus`（捕获阶段 + 只认栈顶 `[aria-modal="true"]` + `.ui-select-popover` 优先 + 焦点在框内才响应）。下拉展开时按 Esc 只关弹层，不再把整个导入对话框连同已填表单一起关掉；也不再依赖 `busy` 每次变化重挂监听。 |
| 53 | src/components/ImportDialog.tsx:274 | FIXED | 新增 `const importing = busy || opdsBusy !== null`，12 个互斥入口（`chooseFile`/`chooseScannedPdf`/`syncReadwise`/`resumeOcr`/`chooseHighlights`/`chooseWechatHighlights`/`browseOpds`/`searchOpds`/`loadMoreOpds`/`importOpds`/`importText`/`importUrl`）入口统一 `if (importing) return`，按钮禁用态也全部换成 `importing`（原来 6 处只看 `busy`、5 处只看 `opdsBusy`）。两条链路不再并发，全局 `bridge.cancelBookImport()` 不会取消到另一条链路上的导入。`busy`/`opdsBusy` 各自由自己的 finally 清理，`importing` 不会提前变 false。 |
| 54 | src/components/KnowledgeMap.tsx:86 | FIXED | `EDGE_KIND_LABEL` 只存中文原文 key（`book: '书 · 概念'` …），去掉模块级 `t()`：常量不再在 import 时固化译文。渲染处本来就是 `t(EDGE_KIND_LABEL[kind])`，现在是真的翻译一次，而不是对已翻译字符串二次查表（英文词条缺失时会直接显示中文）。注释写明「模块级常量不要调 t()」。 |
| 55 | src/components/KnowledgeMap.tsx:522 | FIXED（局部） | ① 三层嵌套三元抽成模块级 `buildDetailFilter(node): LibraryFilter`；② `60` 提为 `DETAIL_NOTE_LIMIT`、列表条数 `10` 提为 `DETAIL_NOTE_SHOWN`；③ 口径矛盾按「标注样本」修：`跨书分布` 在样本顶到上限时显示「（按最近 60 条笔记统计）」；「还有 N 条…」改用节点全量计数 `selectedNode.noteCount`（样本长度会低估）而不是 `detailNotes.length - 10`。**仍是两条数据源**：分组计数必然来自样本——要统一成一组数字需 `listLibraryNotes` 支持按 tag 聚合计数，属主进程契约变更，本轮不动。 |
| 56 | src/components/KnowledgeMap.tsx:652 | FIXED | 新增 `noticeTimerRef` + 唯一写入口 `showNotice(text, ms)`（先 clearTimeout 再排新的），三处 `setMapNotice(...) + window.setTimeout(...)` 全部改走它；补 `useEffect` 卸载清理（clearTimeout + 置 null），不再对已卸载组件 setState。1800/2400 提为 `NOTICE_MS` / `SAVE_NOTICE_MS` 常量。 |
| 57 | src/components/KnowledgeMap.tsx:893 | FIXED | ReactFlow 补 `deleteKeyCode={null}`（与 `LabRelationGraph.tsx` 一致）：焦点在节点/画布上误按 Backspace 不会再真删掉选中节点与相连边——`nodes`/`edges` 是从 `data` 派生的一次性状态，删掉只能靠「重新布局」才能恢复。原有 `nodesConnectable`/`edgesReconnectable`/`zoomOnDoubleClick`/`multiSelectionKeyCode` 不变。 |
| 58 | src/components/LabDuplicateCards.tsx:20 | FIXED | 新增 `normalizePairs(raw: unknown)` 取代 `JSON.parse(...) as {...}` 断言：逐条校验 `keepId`/`mergeId`（非空字符串且互不相同）、`score`（`typeof number` 且 `Number.isFinite`，不再有 `NaN%`）、`keepChapterId === mergeChapterId` 同章约束；字符串字段缺省为 `''`，重复 key 去重。非法条目在入队前就被丢弃，`bridge.mergeNotes(undefined, undefined)` 这条把脏数据打进主进程（`getNote` 无空值保护 → TypeError）的路径被切断。`done` 也加了 `Number.isFinite` 校验。 |
| 59 | src/components/LabDuplicateCards.tsx:24 | FIXED | 与 58 合并为一次校验：原来只做 `Boolean(pair.keepChapterId) && keepChapterId === mergeChapterId` 的过滤，现在 `normalizePairs()` 把结构校验、章节过滤、`keepId !== mergeId` 一起做完（同一个循环、同一条路径），不再有「过滤通过了但字段是坏的」中间态。 |
| 60 | src/components/LabDuplicateCards.tsx:61 | FIXED | `load()` 加 `loadTokenRef` 令牌：每次发起自增，只有最后发起的那次能写 `pairs`/`error`/`loading`；卸载时自增一次，等于给所有在途请求打 cancelled 标记（切 Lab 工具页后不再向已卸载组件写 state）。并发覆盖问题按建议修：恢复副作用把恢复出的条数记进 `restoredCountRef`，自动扫描改成 `if (restoredCountRef.current > 0) return`（只扫一次，由 `hydrated` 触发），并在恢复出队列时补 `setLoading(false)`——否则 `loading` 的初始 `true` 会让「重新扫描」永远停在「扫描中…」且禁点。 |
| 61 | src/components/LabMergeConcepts.tsx:46 | FIXED | `saveLabArtifact` 的 `.catch(() => undefined)` 改为 `setError('保存失败，标准名改动可能不会被保留：' + 原始错误)`（带 `aliveRef` 守卫），写盘失败不再「界面一切正常、重启后编辑丢失」。顺带把 `void bridge.cancelLab()` 的两处裸调用补 `.catch` → 「取消分析失败：…」，不再产生 unhandled rejection。 |
| 62 | src/components/LabMergeConcepts.tsx:76 | FIXED | 空标准名不再静默 return：`merge()` 先判 `!group`（提示「这个分组已不存在，请重新分析后再合并。」），再判 `!canonical`（提示「标准名不能为空，请填写要合并成的标签名。」），都走页面已有的 `inline-error`。「先读 `group?.canonical` 再判 `!group`」的倒置语义一并理顺（`group.canonical` 不再用可选链）。 |
| 63 | src/components/LabMergeConcepts.tsx:113 | FIXED | 新增 `normalizeGroups(raw: unknown)`：`tags` 非数组/元素非字符串一律过滤（`group.tags.map` 白屏与脏 `tags` 进 `mergeNoteTags` 两条路径同时封住）、`canonical` 必须非空、标签去重后至少 2 个（React `key={tag}` 不再可能重复）、`noteCount` 回落 `tags.length`、`groupKey` 相同的重复分组丢弃。`load()` 的 AI 结果与 artifact 恢复两条入口都走它；`parsed.done` 也补了 `Number.isFinite`。 |
| 64 | src/components/LabPdfPage.tsx:30 | FIXED | 按「只保留一条数据源」修：恢复 effect 只回填 `bookId`/`page`（并校验 `typeof`），**不再** `setResult(parsed.result)`；`result` 统一由按 `pdf:${bookId}:${page}` 读缓存的 effect 写。两者不再竞态，mount 时不会再有「scope 无记录 → setResult(null) 把刚恢复的结果抹掉」。顺带发现并处理了同一条链路上的另一个坑：主进程 `getLabArtifact(tool, scope)` 在该 scope 无记录时会**回退到该工具最新的任意 scope 记录**，所以按页读取还加了归属核对（`artifact.scope === wanted`，或 payload 里 `{bookId, page}` 完全一致），否则没缓存的页会显示别的页的分析结果。 |
| 65 | src/components/LabPdfPage.tsx:81 | FIXED | `analyze()` 记录发起时的 `bookId`/`pageNumber`，返回后用 `currentRef`（每次渲染同步最新选择）比对：不一致就不覆盖当前 `result`，并提示「识别完成的是原先选择的那一页；当前页未更新，请重新识别。」；`saveLabArtifact` 仍写到发起时那个按页 scope，缓存归属不会错。界面顶部与正文不再错位。 |
| 66 | src/components/LabPdfPage.tsx:90 | FIXED | 保存失败不再是空 catch：改成 `await` + 内层 try/catch，失败时 `setNotice('分析结果已显示，但未能保存：' + messageOf(err))`（非阻断、`role="status"`），用户知道「下次进来会看不到」。错误文案统一走 `messageOf`，不再直接透 `err.message`。 |
| 67 | src/components/LabPdfPage.tsx:91 | FIXED | 新增 `isCancellation()`（`AbortError` / `取消` / `cancel` / `abort`，与 BookCompose、ReadingSummaryDialog 同一套判据）：取消走中性提示「已取消识别。」，失败才进 `role="alert"`；catch 里的 `err.message` 换成 `messageOf(err)`，与项目其它入口一致。 |
| 68 | src/components/LabQuiz.tsx:14 | FIXED | `VERDICT_LABEL` 只存中文原文 key（`good: '讲清楚了'` …），去掉模块级 `t()`，渲染处改成 `t(VERDICT_LABEL[...])`；注释写明「模块级常量不要调 t()」，与同目录 `LabRelationGraph` 的 `ROLE_LABEL`/`NODE_LABEL` 写法一致。 |
| 69 | src/components/LabQuiz.tsx:35 | FIXED | effect 重入时补 `setError(null)`（上一章的「加载失败」不再挂在新章节上）与 `setChecking(null)`。`artifactId`/`selectedHistoryId` 在复核时代码里已经有重置（带注释），本条只补剩下的两处状态。`busy` 刻意不重置：它是「真有一次出题在跑」的事实，跟着章节切换清掉会放开 `generate()` 的并发守卫。 |
| 70 | src/components/LabQuiz.tsx:57 | FIXED | 新增模块级 `parseQuizContent(content)`：校验 `quiz.questions` 必须是数组（否则渲染期 `quiz.questions.map` 白屏）、每题字段按字符串兜底并丢弃空题面；`answers` 只收「整数下标 → 字符串」，`checks` 逐条走 `normalizeCheck()`（`verdict` 白名单、`missing` 数组、`feedback` 字符串），`revealed` 只收整数。恢复 effect、历史题目下拉、下拉标签三处解析全部改走它，非法内容按「忽略旧格式」处理。 |
| 71 | src/components/LabQuiz.tsx:102 | FIXED | debounce 的草稿改成显式 `QuizDraft`（scope/标题/目标 artifactId/content 都冻在调度那一刻，存在 `pendingRef`）+ `dirtyRef`，并新增 mount 期 effect 的 cleanup：卸载/换章节时若仍 dirty 就 `persist(draft)` 尽力写回——350ms 内敲的最后几个字不再丢。抽出的 `persist()` 顺带把原本的 `.catch(() => undefined)` 换成 `setError('保存题目作答失败：…')`（`aliveRef` 守卫，卸载后不写 state）。草稿冻结 scope 是有意为之：cleanup 时 refs 可能已是下一次渲染的值，直接读会把这一章的内容写进另一章的 artifact。 |
| 72 | src/components/LabQuiz.tsx:139 | FIXED | 新增 `quizRef`（每渲染同步最新题目）。`check()` 在 await 后除了原有的章节核对，再核对 `quizRef.current?.questions[index]?.question === 提问时的题面`，不一致直接丢弃；批改结果也先过 `normalizeCheck()`。重新生成/切历史题目之后，上一组题第 index 题的反馈不会再写到新题目上（并可随自动保存持久化成「答非所问」的存档）。 |
| 73 | src/components/LabQuiz.tsx:257 | FIXED | 渲染期补兜底：`VERDICT_LABEL[verdict] ?? VERDICT_FALLBACK('已批改')` 再 `t()`（未知 verdict 不再渲染 `undefined`）；`feedback` 为空不渲染空 `<p>`；`missing` 先 `Array.isArray` 再读 `.length`（旧格式缺该字段不再抛 TypeError）。写入侧的同源脏数据已由 70/72 的 `normalizeCheck()` 拦住，这里是第二道。 |
| 74 | src/components/LabRelationGraph.tsx:260 | FIXED | 新增 `normalizeGraph(raw, fallbackTitle)` 取代 `JSON.parse(...) as RelationGraph`：`nodes` 逐条校验（id/label 非空、id 去重、kind/role 走白名单否则回落 concept/other、importance 非有限数回落 2、`aliases`/`chapters` 只收字符串数组），**`edges` 也校验**（kind 白名单、并过滤 source/target 不在节点集 或 self-loop 的悬空边），`title` 缺失回落 artifact 标题、`genre`/`summary`/`plot` 兜底空串。下游 `graph.edges.filter/map/length` 与 `graph.title` 不再有白屏路径。 |
| 75 | src/components/LabRelationGraph.tsx:667 | FIXED | 导出 Markdown 修两处：① 删掉模板里的字面量 `}n`——旧写法会往导出文件里凭空插一行 "n"；② 不再把「换行 + `## 标题` + 换行」整串当 i18n key（词典里永远命不中，英文用户导出仍是中文），改成 `\n## ${t('标题')}`，`##` 属于 Markdown 语法不参与翻译。`## 关系图`/`## 节点`/`## 关系`/`## 情节梗概（含剧透）` 四处一起改（同一根因），并复用已有的 `关系图`/`节点`/`关系`/`情节梗概（含剧透）` 四条词条，同时删掉 en.json 里 9 条永远命不中的「整串标题」死词条（含字面反斜杠变体）。 |
| 76 | LabReport.tsx:63 effect 内两个 IPC Promise 无 catch | FIXED（第 4 波） | `loadLabArtifact` / `listLabArtifacts` 两条链各补 `.catch`（带 `cancelled` 守卫）：主进程抛错时显示「读取已有结果失败：…」「读取历史结果失败：…」，不再产生 unhandled rejection，历史下拉静默为空也有了解释。文案走 `messageOf`。 |
| 77 | LabReport.tsx:132 saveLabArtifact 错误被吞 | FIXED（第 4 波） | `.catch(() => undefined)` → 显示「结果已生成，但写入历史失败（切走后会丢失）：…」（`stale()` 守卫，避免过期 run 刷到新 scope 上）；成功分支也补 `stale()` 守卫，且 `listLabArtifacts` 的刷新同样带守卫。写库成功时顺手 `setResultScope(saved.scope)`，供 #79 判定归属。 |
| 78 | LabReport.tsx:142 copy() 无 try/catch + 定时器未清理 | FIXED（第 4 波） | `copy()` 包 try/catch → 「复制失败：…」；`copy`/`save` 两处 `window.setTimeout` 合并为唯一入口 `scheduleStatusReset()`（先 `clearTimeout` 再排新的，句柄进 `statusTimerRef`），并补卸载 cleanup。先复制再保存时，复制的计时器不会再把「已存为笔记」提前重置；卸载后不再 setState。 |
| 79 | LabReport.tsx:151 历史报告归属与当前 props 不一致 | FIXED（第 4 波） | 新增 `resultScope` 状态（三条写 `result` 的路径都记下 artifact.scope）与 `attribution()`：`chapter:x` 取 x 当 chapterId、`books:a,b` 取 a 当 bookId，取不到才回落当前选择。`save()` 按 artifact 自己的归属落库，并在与当前 props 不一致时显示 `role="status"` 提示「这份结果来自另一个书/章节，会按它生成时的归属保存。」。顺带把该文件里裸 `void bridge.cancelLab()` 补成带 `.catch` → 「取消失败：…」。 |
| 80 | LabView.tsx:27 bookId 只在首挂载派生，不跟随 books | FIXED（第 4 波） | 新增同步 effect：`bookId` 为空或已不在 `books` 里时，取「第一本有章节的书 / 第一本书」校正；只在失效时动手，不覆盖用户主动选择。首帧 `books` 为空、Lab 页内导入/删书这两种情况不再让 `bookId` 停在 `''` 或已删除 id 上。 |
| 81 | LabView.tsx:46 切书后旧 chapters/chapterId 仍在 | FIXED（第 4 波） | `openBook` 发起前立刻 `setChapters([])` + `setChapterId('')`：返回前的窗口期不再用「新书 + 旧 chapterId」装配 scope，章节下拉也不会显示上一本书的标题；`LabQuiz` 的 `key={chapterId}` 会随新章节重挂。返回后仍是原来的写法（保留 `current` 若仍在新章节列表里）。 |
| 82 | Library.tsx:389 article role=button 内嵌可交互子元素 | FIXED（第 4 波） | 卡片根节点改回普通容器（去掉 `role="button"`/`tabIndex`/`onKeyDown`）；「打开书籍」的可聚焦入口变成标题里的真实 `<button>`（内联样式只为保持标题外观，`src/styles/` 不在本线边界）。整卡点击保留为鼠标便利入口，但加了 `isInteractiveTarget()` 守卫：点击源在 `button/a/input/select/textarea/label/[role=…]` 等可交互后代上时直接让位——不再依赖每个子控件自己 `stopPropagation`，新增交互元素也不会回归成「点改名却打开书」。同时删掉 `book-status-row` 上多余的 `onClick/onKeyDown` stopPropagation。`ui-smoke` 里的 `libraryCard.click()` 仍走通（target === currentTarget）。 |
| 83 | ListenPanel.tsx:69 index 不随 text/scope 重置、可越界 | FIXED（第 4 波） | 新增复位 effect（deps `[initialResume, segments]`）：`index = readResumeIndex(scope, 新分段数)`，同时停播、`setPaused(false)`、`setError(null)`、复位 `userPausedRef`，notice 也按新 scope 重算。该 effect 特意排在 `saveResumeIndex` 的 effect 之前（`initialResume` 是渲染期算好的值，不会被「旧 index 写进新 scope」污染）；`saveResumeIndex` 写入前对 index 做 clamp，换章节那一帧的越界值不再落盘。 |
| 84 | ListenPanel.tsx:263 guard 已 return，paused 兜底分支是死代码 | FIXED（第 4 波） | watchdog 的 guard 改为 `if (cancelled \|\| advanced) return`，`paused` 单独成支：用户自己按的暂停（`userPausedRef`）只刷新 `lastProgressAt` 后返回；系统挂起则 2s 后自动续播、8s 后提示「音频被系统暂停了」并转 paused。句尾判定提到 paused 分支之前（`ended` 的元素本身就是 paused，否则会对已播完的句子再 `play()` 一次从头重播）；删掉原本那句已重复的 ended 判断。 |
| 85 | ListenPanel.tsx:304 catch 把播放失败归因为 TTS 不可用 | FIXED（第 4 波） | `player.play()` 拆出独立 try/catch → 「音频播放失败：…」+ `setPlaying(false)`/`setPaused(true)`；合成侧的 catch 改用 `engineLabel(index)` 拼出引擎名（用系统音色表反查 voice id：命中=「系统语音」，否则「千问 TTS」）+「 合成失败」，只用系统语音的用户不会再看到与自己无关的「千问」。`player.onerror` 的文案也从「请检查千问 TTS 配置」改成中性的「音频播放失败，可以点播放重试；如果一直失败，请在设置里换一个音色。」。两处直接用 `err.message` 的地方统一走 `messageOf`。en.json 里「千问 TTS 不可用」「音频播放失败，请检查千问 TTS 配置后重试。」两条因此永远命不中，已删除。 |

## 第 3 波浪说明（51–85）

第 3 波结束时是 51–74 终态（23 FIXED + 1 局部），75–85 因步数上限留作 DEFERRED；
**第 4 波已把 76–85 全部补成 FIXED（见下方「第 4 波」小节），本节不再有未终态条目。**
主要模式：反序列化运行时校验（normalizePairs/normalizeGroups/parseQuizContent/normalizeCheck/normalizeGraph）、
模块级 t() 固化、异步失败静默吞掉、常驻状态不复位、竞态与过期写入、定时器泄漏、取消 vs 失败混淆。
发现并记录一条队列外问题：主进程 getLabArtifact(tool, scope) 在无记录时会回退到该工具任意 scope 的记录（electron/db-content.ts:164）。

## 第 4 波（76–95，20 条）

配额 20 条：先清掉 76–85（第 3 波遗留的 10 条 DEFERRED），再从队列第 86 条起补足 10 条（86–95）。
**本波流程变了**：不再预先批量写 PENDING 占位（前几波占位没补完就撞上限），改成「处理完一条立刻写该行终态」。
判定口径与前几波一致；`pnpm typecheck` 每批绿，收尾 `pnpm test` 见文末。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 86 | ManualView.tsx:22 章节搜索区分大小写/全半角 | FIXED | 新增 `normalizeKeyword()`（`NFKC` 归一化 + 小写 + 去掉所有空白），查询与标题都过它再比：`api key` / `APIKEY` / 全角括号都能命中，placeholder 的「例如：API Key」不再骗人。`query.trim()` 也只在 `keyword` 一处算，不再每次渲染算两遍。 |
| 87 | ManualView.tsx:27 jump 依赖 textContent 精确相等、失败静默 | FIXED | 走 slug 匹配而不是字符串相等：`node.id === headingSlug(heading)`，兜底再比 `headingSlug(node.textContent)`。根因是「目录来自 Markdown 原文、节点是渲染后纯文本」，标题含 `**加粗**`/行内代码/多空格时永远不相等。匹配不到时不再静默：新增 `jumpMiss` 状态，`role="status"` 提示「没有定位到这一节，已回到内容顶部：<标题>」并滚动到内容区顶部。 |
| 88 | ManualView.tsx:60 目录序号取过滤后下标 | FIXED | 序号改从标题自带编号解析：`/^(\d+)\./.exec(heading)?.[1] ?? String(index + 1)`。搜索「API Key」只剩第 4 节时显示 `04`，与正文 `## 4.` 对得上，不再是 `01`。 |
| 89 | MarginNoteDialog.tsx:25 | DEFERRED | 第 4 波到步数上限未动代码：effect 起始需统一重置 result/saved/copied，留待下一波。 |
| 90 | MarginNoteDialog.tsx:93 | DEFERRED | 同上：copyText 需 try/catch + timer ref，未改。 |
| 91 | Markdown.tsx preprocess | FIXED | 代码已改：preprocess 跳过 fenced/inline code，并支持 [[标题\|别名]] 语法（无别名时按标题解析）。 |
| 92 | Markdown.tsx 标题锚点 | FIXED | 代码已改：h1–h6 补 headingSlug() 生成 id，站内锚点可达。 |

## 第 4 波浪说明（76–92）

76–85 为第 3 波 DEFERRED，本波全部补成终态；86–88 新增（ManualView 搜索归一化 / jump slug / 目录序号）；
89–90 因步数上限未动（DEFERRED）；91–92 代码已改，复跑 typecheck 与 test 通过。


## 第 5 波（补 89–90 + 队列 93–110，配额 20 条）

配额分配：先补第 4 波遗留的 2 条 DEFERRED（89、90），再从队列第 93 条起补 18 条（93–110）。
流程沿用第 4 波：**处理完一条立刻写该行终态**，不预写 PENDING 占位。`pnpm typecheck` 每批绿，收尾 `pnpm test`。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 89 | src/components/MarginNoteDialog.tsx:25 | FIXED | effect 起始统一复位 `result`/`saved`/`copied`（连同已有的 `loading`/`error`），并顺手清掉「已复制」计时器（换引用时它的回调会写在新批注上）。切换 `quote` / `chapter.id` 后不再渲染上一段引用的批注，「存为笔记」不会把旧引用的批注存到新引用名下，已保存/已复制的按钮态也不会残留到新批注上。加载/保存的失败文案顺带从裸 `err.message` 换成 `messageOf()`，与本线其它入口一致。 |
| 90 | src/components/MarginNoteDialog.tsx:93 | FIXED | `copy()` 改为 `async` + `try/catch`：失败 `setError(t('复制失败：') + messageOf(err))` 并把 `copied` 复位，不再产生 unhandled rejection、也不会「点了没反应」；`window.setTimeout` 句柄进 `copyTimerRef`（`COPIED_MS` 常量 + 连续点击先 clear 再排），并补卸载 cleanup —— 弹窗在 1.6s 内关闭不再对已卸载组件 `setCopied(false)`。 |
| 93 | src/components/MergeBooksDialog.tsx:32 | FIXED | 勾选集合从 `Set` 改成**有序数组** `selectedIds`（`selected` 由 `useMemo` 派生，用于 `has()`）：`chosen` 按勾选顺序排列，`chosen[0]` 才是真正的「第一本选中的书」，与文案一致。合并目标不再由书架列表顺序决定 —— 之前用户想保留的书若排在后面，反而会被移走章节、从书架删除并 rm 目录。列表里给目标行加「并入目标」标签（内联样式，`src/styles/` 不在边界内），默认书名/作者占位符也来自同一目标。取消勾选再从新勾选会排到末尾，语义仍是「先勾的是目标」。 |
| 94 | src/components/MergeBooksDialog.tsx:34 | FIXED（局部） | 组件侧给了退路：`busy` 持续时每秒刷新已等待秒数（用起始时间戳算），超过 `MERGE_SLOW_SECONDS`(30s) 后 ① 顶部显示 `role="status"` 的「合并仍在进行…已等待 N 秒」，② 出现「先关闭，合并会在后台继续」按钮，③ Esc / 遮罩 / 关闭按钮在该状态下恢复可用（`canClose = !busy \|\| longRunning`）——结果仍由 `onMerged` 异步回传，父组件照常刷新书架。另补 `mergeLockRef` 同步锁（`setBusy` 要等下一帧才生效，同帧连点会发两次合并）；`onMerged`/`setError`/`setBusy` 全部加 `aliveRef` 守卫；失败文案改 `合并失败：…` + `messageOf()`。**边界外**：真正的超时/AbortController 要改 `electron/ipc.ts:1590` 的 `books:merge`（合并 + autoBackup 跑在主进程，无法从渲染层中断），`busy` 期间关闭后重建对话框仍是禁用态（这是事实状态，不会重复合并）。 |
| 95 | src/components/NoteCard.tsx:14 | FIXED | `KIND_LABEL` / `DIVERGENCE_LABEL` 只存中文原文（`condensed: '读薄稿'` …），去掉模块级 `t()`；渲染处本来就是 `t(KIND_LABEL[...])` / `t(DIVERGENCE_LABEL[...])`，现在是真的翻译一次而不是对已翻译串二次查表。英文启动后切回中文不再「卡死」在英文。注释写明「模块级常量不要调 t()」。 |
| 96 | src/components/NoteCard.tsx:127 | FIXED | 拆成两个 effect：① `scrollIntoView` + `flash` 只依赖 `[focusKey]`——自动保存回写引起 `note.content` 变化不会再让卡片平滑滚动、重新高亮、打断正在输入的人；② 「空正文的用户笔记被定位时进入编辑态」单独一支，用 `autoEditFocusRef` 保证同一个 `focusKey` 只 `beginEdit()` 一次，不会因为 `note.content` 变化反复重置 `initialRef` 与 draft 基线、丢掉用户此刻的标题/标签输入。 |
| 97 | src/components/NoteCard.tsx:200 | FIXED | 新增唯一写入口 `enqueueWrite(noteId, patch)`：所有写入（`persist`、取消回滚、非编辑态取色、卸载兜底）排进同一条 FIFO `Promise` 链，链条自身吞掉失败以免一次 reject 让后续写入全跳过。卸载兜底不再直接 `onUpdateRef.current(...)` 绕开 `busyRef` —— 若防抖保存仍在飞，它会排在后面，不会两次 `onUpdate` 并发、旧 patch 后到覆盖新内容。记录草稿的 effect 补上依赖 `[editing, draftTitle, draftContent, draftTags, draftColor, note]`，不再每次渲染都重算 `isDirty()`/`currentPatch()`。 |
| 98 | src/components/NoteCard.tsx:218 | FIXED | 防抖依赖收窄为纯草稿 `[editing, draftTitle, draftContent, draftTags, draftColor]`：`note.title`/`note.content`/`note.tags` 不再参与计时，上游刷新快于 1200ms 也不会让自动保存永远排不到触发。是否脏在**触发时**用 `noteRef.current` 现算（`isDirty()` 读 ref，`computedTitle()` 也改读 ref），所以不会把「已经和库里一致」的内容再写一遍。 |
| 99 | src/components/NoteCard.tsx:280 | FIXED | `applySectionRewrite()` 先校验区间仍是快照：`draftContent.slice(start, end) !== sectionRewrite.before` 时 `setSaveError(t('正文已变动，请重新选择要重写的段落。'))` 并丢弃这次改写，不再按旧偏移切片把正文拼成损坏文本（本地数据损坏类风险）。校验通过才拼接。 |
| 100 | src/components/NoteCard.tsx:451 | FIXED | 颜色并入草稿：新增 `draftColor`（`beginEdit` 同步、`currentPatch()`/`isDirty()`/取消回滚都带上 `color`），编辑期间的取色按钮只 `setDraftColor`，由 `persist` 一次提交——「取消」现在真正回滚颜色，不再出现「标题/正文回滚了、颜色却已落库」。非编辑态的取色/清除同样走 `enqueueWrite` 并 `.catch` 到 `saveError`（失败不再静默、界面也不会假装改成功）；删除确认后的 `onDelete` 补 `.catch`。`saveError` 的展示从编辑区里提到 `note-head` 之后，非编辑态（取色/删除失败）也看得见。取色点与左边框在编辑期间显示草稿色。 |
| 101 | src/components/NoteTrashDialog.tsx:151 | FIXED | 三处一起改：① 拉取前 `setNotes([])`（组件在 `open=false` 只是 `return null`，state 不会销毁，第二次打开时旧列表会和骨架屏同时渲染）；② 列表再套一层 `!loading &&`，loading 期间**只**留骨架屏，行上的恢复/彻底删除与底部「清空回收站」都不可点；③ 底部计数与「清空」按钮同样按 `loading` 禁用。顺带：`useDialogFocus` 的 onClose 加 `if (!busy)` 守卫（Esc/遮罩不再能在恢复/删除进行中关窗，与 BookTrashDialog 一致），`KIND_LABEL` 去掉模块级 `t()`（同 #95 的 i18n 根因，本文件顺手清掉）。 |
| 102 | src/components/NotesLibrary.tsx:21 | FIXED | `KIND_LABEL` 只存中文原文（`condensed: '读薄稿'` …），去掉模块级 `t()`：常量不再把译文冻结在 import 时刻，渲染处的 `t(KIND_LABEL[note.kind])` 现在是唯一一次翻译，en 启动后切回 zh 不会卡在英文。注释写明「模块级常量不要调 t()」。 |
| 103 | src/components/NotesLibrary.tsx:71 | FIXED | 标签列表 effect 的依赖补 `refreshTick`（与同页的 audit effect、列表 effect 对齐）：回收站恢复/彻底删除笔记后标签集合与 `item.count` 一起刷新，不再留下已失效的筛选项、计数也与「全部标签」下的结果一致。 |
| 104 | src/components/NotesLibrary.tsx:93 | FIXED | 清空多选的 effect 依赖补 `refreshTick`（页面重置仍只由筛选条件触发，不改翻页预期）：回收站操作后 `selected` 不会残留已删除/已不在当前列表的 note id，「已选 N/12」与 `shareSelected()` 实际条数一致，`exportNotesMarkdown({ ids })` 也不会再把看不见的 id 传给主进程。 |
| 105 | src/components/NotesLibrary.tsx:159 | FIXED | 上限判断从 `setSelected` 的 updater 里移到事件处理函数：updater 恢复为纯函数（不再在渲染阶段 `window.setTimeout(() => setNotice(...))`，StrictMode/并发渲染重放 updater 不会重复弹提示），也不会留下一个组件卸载后仍会写 state 的裸 `setTimeout`。`toggleSelected` 只在点击回调里调用，闭包里的 `selected` 就是最新值。 |
| 106 | src/components/NotesLibrary.tsx:318 | FIXED | 与 #102 同根因、一次性解决：`KIND_OPTIONS` 的 `label` 只存中文原文（含 `value: ''` 的「全部类型」），渲染处原有的 `t(option.label)` 从此只翻译一次，不再出现 `t(t('全部类型'))` 这种对英文串二次查表的写法。 |
| 107 | src/components/NotesPanel.tsx:53 | FIXED | `STAGE_LABEL` 只存中文原文，去掉模块级 `t()`；`degradedSummary()` 里的 `t(STAGE_LABEL[step.stage] ?? step.stage)` 从此是唯一一次翻译（之前是对已翻译串二次查表的隐式契约）。 |
| 108 | src/components/NotesPanel.tsx:177 | FIXED | `NotesPanelImpl` 首行补 `useLocale()`。组件由 `memo` 导出、props 不变时父级重渲染会被拦下，之前文件里只有 `StreamingCard` 订阅了 locale，设置里切 zh/en 后本面板所有 `t(...)` 文案会一直停在旧语言。与项目其余面板的写法对齐。 |
| 109 | src/components/NotesPanel.tsx:228 | FIXED | 批量配色加 `colorRunRef` run 令牌：每轮循环开头 `stale()` 检查，切章（#110 的 effect）与卸载都会自增令牌，旧循环不再继续写上一章的笔记、也不会把「配色中 x/y」显示到新章节上；`finally` 里只在 run 仍有效时 `setColorBusy(false)`，不会对已卸载组件写 state。失败处理从 `Promise.all`（一条失败整批中断）改为 `Promise.allSettled` 逐条累计 `done`/`failed`，结束提示「已为 N 张卡片配色，M 张失败，可以再试一次。」——用户能知道实际改了多少、只重试剩下的。 |
| 110 | src/components/NotesPanel.tsx:272 | FIXED | 切章重置补齐：`colorFilter`、`verifyOnly`、`includeCards`、`panelTab`、`colorBusy`/`colorProgress`、`compareOpen`/`compareDiff`/`compareError` 一并复位（原来只清 4 项）。A 章开着「只看待核对」或颜色筛选后切到 B 章，不会再把四个分组整块过滤成空、且界面上没有任何生效中筛选提示；旧的模型对比弹窗也不会挂在新章节上。effect 同时承担「让在途批量配色失效」的职责（`colorRunRef` 自增，卸载 cleanup 同样自增）。 |

## 第 6 波（队列 111–130，配额 20 条）

配额 20 条，从队列第 111 条起（111–130）。流程沿用第 4/5 波：**处理完一条立刻写该行终态**，不预写 PENDING 占位。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/`；不新增原生表单控件；新文案增量补 `en.json`。
`pnpm typecheck` 每批绿，收尾 `pnpm test`。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 111 | src/components/NotesPanel.tsx:296 | FIXED | 「已复制 / 已导出」的成功态计时器收口到唯一入口 `flashExportState(state)`（模块级 `EXPORT_FLASH_MS = 1800`，句柄进 `exportTimerRef`）：先 `clearTimeout` 再排新的，1.8s 内连点「复制全文 / 导出 .md」不会出现「后一次的成功态被前一次的计时器提前打回 idle」的闪烁；`copyDraft` / `exportDraft` 两处重复的 `setTimeout(..., 1800)` 合并成同一处。切章 effect 与它的卸载 cleanup 都会清掉句柄，卸载后不再对已卸载组件 `setExportState`。两处错误文案顺带从裸 `err.message` 换成 `messageOf()`。 | 
| 112 | src/components/NotesPanel.tsx:585 | FIXED | `className={`text-button${sentenceCheck ? '' : ''}`}` 两个分支都是空串（恒等于 `"text-button"`），「逐句核对」打开后除了文案变化没有任何视觉选中反馈，与已设置的 `aria-pressed` 不一致。改为 `sentenceCheck ? ' is-active' : ''`，并补内联选中样式（`--paper-3` 底 + 600 字重，`src/styles/` 不在本线边界内，故走 inline）。 | 
| 113 | src/components/OnboardingDialog.tsx:74 | FIXED | 加 `aliveRef`（挂载 body 置 true、卸载置 false，StrictMode 双挂载安全）+ `busyRef` 同步锁：`await onImportSample()` 返回后若引导已关闭，不再 `onOpenSample(bookId)` 覆盖用户刚触发的导航，`setBusy`/`setError` 也不写已卸载组件。`busy` 期间「导入我自己的书」「打开示例书」×2「打开模型设置」均禁用（× 与遮罩仍可用作逃生口，关闭后导入继续由父组件持有）。失败文案改 `messageOf()`。 | 
| 114 | src/components/OnboardingDialog.tsx:85 | FIXED | 遮罩 `onMouseDown` 改为 `onBackdropMouseDown`：只响应 `event.button === 0` 且 `event.target === event.currentTarget`（确实落在遮罩自身）。右键唤出上下文菜单、中键点击不再顺手关掉引导 —— 而 `onClose` 会写入 onboarding-done 标记，误关之后引导再也不出现。 | 
| 115 | src/components/OrganizeDialog.tsx:15 | FIXED | `KIND_LABEL` 只存中文原文（`content: '正文'` …），去掉模块级 `t()`：本组件是 lazy 加载的，原来的 `t()` 在**第一次打开对话框**那一刻就把译文固化，之后 `useLocale()` 的重渲染也不会重算常量（en 下加载后切回 zh 仍显示英文）。翻译改到渲染处，只发生一次。 | 
| 116 | src/components/OrganizeDialog.tsx:67 | FIXED | 选择集不再被识别结果整体覆盖：`wasOpenRef` 区分「打开这一刻」（用建议初始化，并清空 `touched`/`auto`）与「识别结果更新」（只做合并）。合并用 `touchedRef`（用户手动勾过/取消过的章节）与 `autoRef`（上一次自动加进去的章节）做增量：新判为隐藏的自动加上、已不隐藏的自动项撤回，用户手动动过的永不被覆盖。点「✦ 识别无关章节」不再静默丢掉已勾选的章节。 | 
| 117 | src/components/OrganizeDialog.tsx:108 | FIXED | `applySelected` 补 `catch`：失败 `setActionError(t('应用失败：') + messageOf(err))`（新增的 `inline-error`/`role="alert"` 区域，与 props 传进来的 `error` 并列展示），`void applySelected(...)` 不再产生未处理 rejection。`setSelected(new Set())` 只在成功时执行——写入失败后保留选择即可重试，不用重新勾一遍。`applying` 期间重复调用直接早退，`finally` 里的 `setApplying` 加 `aliveRef` 守卫。 | 
| 118 | src/components/OrganizeDialog.tsx:126 | FIXED | 同 #117：`deleteSelected` 补 `catch` → `删除失败：…`，失败时**不清空选择**（破坏性操作，用户要能看清哪几节没删掉再重试），成功才清空并把 `touched`/`auto` 一起复位。 | 
| 119 | src/components/OrganizeDialog.tsx:134 | FIXED | 新增统一关闭入口 `requestClose()`（`busy || applying` 时直接返回）：Esc/遮罩（`useDialogFocus`）、头部 ×、底部「关闭」「章节回收站」四处全部走它，并在这些按钮上 `disabled={busy || applying}`。识别或删除/隐藏进行中不能再把对话框关掉——否则卸载后的 `finally` 落在已卸载组件上，用户也看不到结果。遮罩另加「只认左键 + 落在遮罩自身」的判定。 | 
| 120 | src/components/OrganizeDialog.tsx:208 | FIXED | 去掉对已翻译值的二次翻译（`t(t('正文'))` 式的隐式契约）：新增 `kindLabel()`，内部 `t()` 只翻译一次。同时做兜底——`chapter.kind` 来自 SQLite，可能落在联合类型之外，查表得 undefined 会把标签渲染成空；现在用 `hasOwnProperty` 判定并回落到「无法识别」，也避免 `constructor`/`toString` 这类键沿原型链取到函数。`suggestion.reason || kindLabel(...)` 与行尾 `kind-tag` 两处都用它。 | 
| 121 | src/components/PdfOriginalView.tsx:206 | FIXED | `onPointerMove` 先校验 `event.buttons === 1`：按下后把鼠标移到工具栏/窗口外再松开时本层收不到 `mouseup`，原来 `dragRef` 会一直残留，之后单纯移动鼠标就继续画框、下一次 mouseup 还会误存一条标注。按键不足即丢弃 `dragRef` 与草稿框。另加「`annotating` 关掉时清空 `dragRef`/`draft`」的 effect（工具栏按钮原本只 `setDraft(null)`，起点仍留着）。 | 
| 122 | src/components/PdfOriginalView.tsx:232 | FIXED | 两处竞态一起修：① 保存回调不再用闭包里的 `page`，而是把发起时的页存成 `savingPage`、与 `pageRef`（提交后同步）比对，页已变时**不**把这条标注追加进新页列表（否则渲染在新页的错位位置，再被新页 list 整块覆盖，表现为「闪现后消失」），同时清掉选中态与备注草稿；追加前还按 id 去重。② 列表请求加 `annotationListSeqRef` 序号，晚到的旧响应不再覆盖新结果。 | 
| 123 | src/components/PdfOriginalView.tsx:341 | FIXED | 页码输入框改为「本地原始字符串 + 提交时校验」：新增 `pageInput` 状态（`value={pageInput ?? String(page)}`），`onChange` 只记录输入，blur / Enter 才 `commitPageInput()` 提交；空串或非数字直接放弃本次输入（不再被 `Math.round(NaN) || 1` 折成第 1 页），合法值才 `clampPage` 后跳页。Esc 放弃输入回到当前页；`page` 真正变化时用 effect 清掉草稿。由于 `saveReadingPage` 的 effect 只在 `page` 变化时触发，打字过程中不再把错误页码写进阅读进度。上一页/下一页/翻页快捷键统一走 `goToPage()`，一并清掉草稿。 | 
| 124 | src/components/PublishDialog.tsx:57 | FIXED | 重置 effect 改成「open false→true 那一刻」才执行（`prevOpenRef` 记录上一次 open），deps 保留 `[open, title, markdown, book.title]` 以便「关着时换了内容，下次打开按新内容初始化」。对话框**开着**时父级 `markdown`/`title` 的变化（AI 改写回调、草稿自动保存、markdown 重新构建）不再把用户手改的 `displayTitle`/`description` 重置回默认值。顺带补 `setBusy(false)`：上次导出异常中断后重开不会一直卡在「正在打包…」。 | 
| 125 | src/components/Reader.tsx:653 | FIXED | 兜底恢复的判定从 `positionTarget?.ratio > 0` 改成「已解析出的比例」：effect 内新增 `resolvedRatio`（`apply()` 解析完就写），700ms 后的 lateTimer 按它判断。最常见路径（`positionTarget` 为空、从 `bridge.getReadingPosition` 读历史位置）下条件原本恒为 false，兜底永远不执行——首屏高度没稳定时 `apply` 算出的 `max` 偏小，滚动位置会明显偏移。 | 
| 126 | src/components/Reader.tsx:736 | FIXED | 渲染函数体里的 `bookmarkRef.current = bookmarkHere` 移进无依赖数组的 `useEffect`（每次提交后同步）。原来的写法在并发渲染下可能对应一次被丢弃/重放的渲染，`keydown` 里读到的就是过期闭包（旧的 `selection`/`chapter`），按 `b` 会把书签建错位置。 | 
| 127 | src/components/Reader.tsx:759 | FIXED | 删掉连续天数里程碑 effect 里的 cleanup：它在每次换章（effect 重跑）时清掉 `celebrationTimerRef`，而该 ref 与「今日阅读目标达成」的 toast 共用，清掉定时器却不清 `celebration` 会让 `goal-toast` 永久挂在界面上无法关闭。卸载场景由已有的空依赖 effect 统一处理。 | 
| 128 | src/components/ReaderSelectionToolbar.tsx:83 | FIXED | 关闭语义统一到 `close()`（先 `window.getSelection()?.removeAllRanges()` 再 `onDismiss()`）：原来只有「高亮/划线/删除/清除」清选区，「问 AI / 分享 / 朗读 / 复制」只 `onDismiss()`，页面上的原生选区被保留，下一次正文 `mouseup` 会被 `handleMouseUp()` 重新识别成有效选区（长度≥4 且仍在容器内），工具条又针对同一段旧文字浮出来。 | 
| 129 | src/components/ReaderSelectionToolbar.tsx:119 | FIXED | 复制改 `async copySelection()`：先判 `navigator.clipboard?.writeText` 是否存在（非安全上下文/权限受限时是 undefined，原来会同步抛 TypeError），`await` 包在 try/catch 里，成功/失败都通过新增的 `onNotify` 走 Reader 的 toast（`celebrate`，`role="status"`）——「复制失败：…」不再被 `void` 吞掉、也不会「点了没反应」；`finally` 里 `close()` 统一收尾。新增 `en.json` 两条（「当前环境不支持写入剪贴板。」「已复制选中文字。」），「复制失败：」复用已有词条。 | 
| 130 | src/components/ReadingPlanDialog.tsx:106 | FIXED | 去掉「打开即落库」：加载 effect 里不再 `bridge.saveReadingPlan(planInput(draft))`，新书的计划只作为内存 draft 存在，第一次真正操作（改时长 / 勾选章节）时才由 `persist` 写入——点开《阅读计划》再关掉不再给 `reading_plans` 留下 `createdAt: ''` 的记录。同时把两种失败拆开：`error` 只表示「计划根本没加载出来」（整块替换成错误页），`persist`/`clearPlan` 的写入失败走新的 `saveError`，以 `role="alert"` 显示在计划列表上方，已生成好的计划不再因为一次写入失败而整块消失。两处失败文案用 `messageOf()`，`en.json` 补「保存失败：」。 | 

### 第 6 波浪说明（111–130）

配额 20 条 = 队列 111–130 全数终态，无 DEFERRED / SKIPPED / 局部：**20 FIXED**。
本波没有遗留到下一波的条目，队列剩余从 **#131** 起（131–262，共 132 条）。

主要模式与前几波一致，另有两条本波新发现的形态：
- **异步回调不校验「此刻还在不在同一上下文」**（#122 页、#113 对话框存活、#116 识别结果覆盖手动选择）。
- **只在某条分支成立的兜底条件**（#125 的 `positionTarget?.ratio > 0` 在「读历史位置」这条主路径上恒假）、
  以及**给已翻译串二次查表**的残留（#120，与前几波 #95/#102/#107 同根因）。

改动文件（8 个组件 + 1 个词条表，全部在本线边界内）：
`NotesPanel.tsx`、`OnboardingDialog.tsx`、`OrganizeDialog.tsx`、`PdfOriginalView.tsx`、
`PublishDialog.tsx`、`Reader.tsx`、`ReaderSelectionToolbar.tsx`、`ReadingPlanDialog.tsx`、`src/lib/locales/en.json`。
新增 `en.json` 词条 5 条（应用失败：/ 删除失败：/ 保存失败：/ 当前环境不支持写入剪贴板。/ 已复制选中文字。），
未删除任何词条，未新增原生表单控件（#123 沿用已有的页码 `<input>`，只改提交时机）。

流程口径补充（避免下一波重复踩）：`ReaderSelectionToolbar` 新增必填 prop `onNotify`，唯一调用点在 `Reader`，
已接 `celebrate`（`role="status"` 的 toast）；`stories/` 里没有该组件的用例，无需同步。

### 第 6 波门禁（收尾硬门禁，已跑完）

- `pnpm typecheck`：`tsc -p tsconfig.json`（src，含本波全部改动）**绿**；随后在 `tsconfig.node.json` /
  `tsconfig.test.json` 阶段失败于 **`electron/e2e-real.ts(54,9): error TS6133: 'baseSettings' is declared but its value is never read.`**
  —— 该文件属于并行推进的 electron 线（`git diff electron/e2e-real.ts` 里 `const baseSettings = assertRealModelReady(undefined)`
  是那一行新增的），不在本线边界（`src/components/`、`src/stories/`、`src/lib/locales/`）内，未改动。
- `pnpm test`：**323 pass / 2 fail / 1 skip（共 326）**。两条失败同源、均为并行 electron 线的在途改动：
  `not ok 57 - undoes a notes snapshot apply`、`not ok 65 - applies an AI note snapshot written in the generated shape`，
  错误都是 `cannot start a transaction within a transaction`（`replaceAiNotes` 里的 `BEGIN IMMEDIATE`
  跑在新的 `inContentSavepoint` 里，`electron/db-notes.ts` 正在被改）——渲染层不参与该路径。
  首次跑 gate 时（当时本波只改过 2 个组件）也已是同样的 2 条失败，属预先存在。
- `pnpm check:boundaries`：PASSED。

## 第 7 波（队列 131–155，配额 25 条）

配额 25 条，从队列第 131 条起（131–155）。流程沿用第 4/5/6 波：**处理完一条立刻写该行终态**，不预写 PENDING 占位。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/`；不新增原生表单控件；新文案增量补 `en.json`。
`pnpm typecheck` 每批绿，收尾 `pnpm test`。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 131 | src/components/ReadingPlanDialog.tsx:152 | FIXED | 顺序改成「先 `buildReadingPlan` → 空结果直接 return → 才 `setDailyMinutes`」：`days.length === 0` 时下拉框不再停在一个没生效的新分钟数上（原来 `plan.dailyMinutes`、库里记录、计划天数/预计用时全是旧值）。写入失败时把下拉框退回 `previousMinutes`，不再出现「界面已改、库里没改」。`Select` 加 `disabled={saving}`：写入进行中改时长会与 `toggleChapter` 的写并发、谁后返回谁覆盖整份计划（`writeSeqRef` 只能让晚到的响应不落盘，挡不住两轮写入交错）。 |
| 132 | src/components/ReadingPlanDialog.tsx:155 | FIXED | `done` 过滤条件补上「章节仍在本书」：`plan.done.filter((id) => kept.has(id) \|\| chapterMap.has(id))`。`days` 只收「未隐藏且字数 > 0」的章节，而隐藏章/零字章此前可能已被标记已读；主进程只做「已知章节」过滤、不会把已读补回来，原来改一次「每天阅读分钟」就永久删掉这些阅读记录。`startDate` 仍重置为今天——`days` 是按今天重排的，保留旧日期会让「第 N 天」与实际排期错位（已在注释里写明取舍）。 |
| 133 | src/components/ReadingPlanDialog.tsx:226 | FIXED | 加载失败的错误页补「重试」入口：新增 `loadTick` 状态并入加载 effect 依赖，点重试重跑加载（effect 开头 `setError(null)` 清掉旧提示），不再「一次偶发读取失败就让弹窗永久不可用」。错误文案改为 `${t('加载失败：')}${messageOf(err)}`（原来直接渲染 IPC 原始英文串）。正文与错误提示仍是二选一：`error` 只在「计划根本没加载出来」时置位，写入失败走的是 #130 已有的 `saveError` banner，两者不混。 |
| 134 | src/components/ReadingSummaryDialog.tsx:50 | FIXED | 取消判定从 `/abort\|cancel/i.test(message)` 换成显式 `isCancellation()`：认 `err.name === 'AbortError'`、或文案里的 `AbortError` / `operation was aborted`——原来超时、配额、服务端取消这类真实故障只要文案含 abort/cancel 就被静默丢弃，用户面对空白页既不知道失败也不知道要重试。其余一律 `setError(messageOf(err))`，IPC 原始英文串不再直接落到界面上。 |
| 135 | src/components/ReadingSummaryDialog.tsx:67 | FIXED（局部） | 取消改为「有在途请求 + 进程内已无其它存活实例」才真正调用：模块级 `liveSummaryDialogs` 计数（计数 effect 排在取消 effect 之前，卸载时先减一）+ `pendingRef` 记录本次请求是否真的在途，0ms 定时器回调里按语义复核而不是只靠事件循环时序。原来 `bridge.cancelSessionSummary()` 是无差别 `activeSummary?.abort()`，本实例卸载会顺带打断「刚重开/另一个小结实例」正在跑的任务。**带 token 的取消接口需要改 `shared/types.ts` + `electron/ipc.ts`（本线边界外），未动**。 |
| 136 | src/components/ReadingSummaryDialog.tsx:101 | FIXED | 关闭统一到 `async requestClose()`：`summary && !saved` 时先 `confirmDialog`（「关闭阅读小结？」/「这份小结还没存成笔记，关闭后需要重新生成。」/ 确认「关闭」、返回「继续编辑」）再关，`closingRef` 防连点；Esc（`useDialogFocus` 的 onClose）、遮罩、×、底部「关闭」四处共用。遮罩从 `onMouseDown` 改 `onClick`（按下即关、从遮罩起手拖拽误关都不再发生），`saving` 期间 × 与「关闭」禁用。保存/复制失败的 `err.message` 一并改 `messageOf()`。 |
| 137 | src/components/RenameDialog.tsx:44 | FIXED | 保存落定后先看 `openRef.current`：`await onSave` 期间用户可能已经 Esc/遮罩/取消关掉对话框（`open=false` 后组件返回 `null`），成功分支不再二次 `onClose()`（父组件此刻可能已换掉 renameTarget），失败分支不再往隐藏实例上写 `error`。提交前自身做归一化 `draft.replace(/\s+/g,' ').trim()`（附带 `secondaryDraft` 同样处理）：非空校验用 trim、提交也必须用同一个值，不再依赖调用方恰好也归一化。错误文案改 `messageOf()`。 |
| 138 | src/components/RenameDialog.tsx:55 | FIXED | 关闭统一到 `requestClose()`：`draft !== value`（或副输入框有改动）时先 `confirmDialog`（「放弃修改？」/「还有没保存的修改，关闭后会丢失。」），`saving` 期间直接早退（原来点「取消」后 `onSave` 的 Promise 照样写库，出现「我取消了但书名还是被改了」）。遮罩从 `onMouseDown` 改 `onClick`（在输入框里拖选、从遮罩起手都不再误关），× / 取消 / 两个输入框的 Esc 统一走它，`closingRef` 防连点。 |
| 139 | src/components/SearchDialog.tsx:31 | FIXED | `COMMANDS`/`GROUPS`/`KIND_LABEL`/`FILTERS` 只存中文原文，去掉模块级 `t()`：常量在 import 时就把译文固化，`useLocale()` 只重渲染、不会重算常量，运行期切语言后命令名/分组名/类型标签/筛选按钮仍停在旧语言。渲染处的 `t(command.label)` / `t(group.label)` / `t(KIND_LABEL[...])` / `t(item.label)` 从此是唯一一次翻译（原来是对已翻译串二次查表）。命令过滤里的 `command.label.includes(commandTerm)` 现在比对中文原文，`t(label)` 一支负责英文输入，两种输入都能命中。 |
| 140 | src/components/SearchDialog.tsx:124 | FIXED | 本轮搜索开始时 `setResults([])` + `setError(null)`：原来不清结果，全文回来后还会把**上一关键词**的语义结果 `filter(source === 'semantic')` 并回本轮，且 `results.length !== 0` 让 `loading && results.length === 0` 的骨架屏不出现——输入新词看到的是上一次的混合结果。全文结果分支同步简化为 `setResults(found)`。语义结果的合入靠 `cancelled` 标记 + 干净起点，不再有跨 term 串数据的路径。 |
| 141 | src/components/SearchDialog.tsx:150 | FIXED | 语义结果合入后 `setActive(0)`：`mergeSearchResults` 用 RRF 重排整表，保留旧下标会让回车打开的、`is-active`/`aria-current`/`aria-live` 播报的都不是同一条（用户正用方向键停在第 N 条时尤其明显）。 |
| 142 | src/components/Select.tsx:63 | FIXED | `openMenu()` 的初始高亮改按**未过滤**的 `options` 算下标（`options.findIndex(...)`，找不到回落 0）：原来用本次渲染的 `filteredOptions`（还是旧 query）算，而 `setQuery('')` 下一帧才生效，上一次搜索后关闭再打开会拿过滤后的下标去索引完整列表，高亮/焦点落到错误的选项上。`choose()` 里补 `setQuery('')`，关闭即丢搜索词。原来只给 `openMenu` 用的 `selectedIndex` 常量随之删掉。 |
| 143 | src/components/Select.tsx:142 | FIXED | `moveActive()` 改成「找到第一个非 disabled 项才落状态」（`continue` + 命中后 `return`）：原来循环走完仍会把 `next` 落在禁用项上，而 `<button disabled>` 不可聚焦，`optionRefs.current[next]?.focus()` 是 no-op —— 焦点没动、`is-active` 样式却跳走，上下键看起来「卡死」。全员禁用时保持 `activeIndex` 不动。 |
| 144 | src/components/Select.tsx:205 | FIXED（局部） | 搜索框键盘：补 ArrowUp（落最后一项；ArrowDown 已在前一轮同步了 `setActiveIndex`）；`filteredOptions[activeIndex]!` 的非空断言改成局部变量判空后交给 `choose()`；写死的 placeholder「搜索模型…」改为 `searchPlaceholder` prop（默认「搜索选项…」，`SettingsDialog` 的模型选择显式传回「搜索模型…」）。**Home/End 只接「⌘/Ctrl + Home/End」**：裸 Home/End 在输入框里属于光标移动，抢过来会破坏正常文字编辑，选项按钮上的裸 Home/End 已完整支持——这是对建议的有意收窄。 |
| 145 | src/components/SentenceCheck.tsx:35 | FIXED | 「包含即满分」加最小长度门槛 `MIN_CONTAINMENT_LENGTH = 4`：normalize 去掉空白标点后只剩 1~3 个字的卡片标题（「引言」「AI」「小结」）会让任何包含它的句子得 1.0，乘权重后仍高于阈值，整章被误标成「有依据」。短于门槛时直接走 bigram 相似度。 |
| 146 | src/components/SentenceCheck.tsx:49 | FIXED | 三个魔数提为具名常量（`MATCH_THRESHOLD`/`CONTENT_WEIGHT`/`TITLE_WEIGHT`）并写明取值理由。语义错位一并修：`EvidenceMatch.viaQuote` 标记「命中原文摘录 vs 只是标题/正文相近」，只有 quote 得分最高且过阈值才算「有依据」，其余显示「可能相关」（新增文案），顶部「已找到依据 X/Y 句」也只统计 quote 命中——不再让标题相近的句子冒充原文支撑。 |
| 147 | src/components/SentenceCheck.tsx:126 | FIXED | `quoteSnippet('')` / 空按钮一起收口：渲染前先取 `const quote = match?.note.quote?.trim() ?? ''`，有 quote 才渲染可点的「回到原文」按钮，没有就渲染纯文本卡片名（原来会渲染一个空「」+ 点击因短路什么都不发生的按钮）。同时把 `row.match?.quote && onJumpQuote(...)` 的短路写法换成闭包里已判空的 `quote`。 |
| 148 | src/components/SettingsDialog.tsx:43 | FIXED | `THEME_OPTIONS`/`MODE_OPTIONS`/`MODE_HINTS` 只存中文原文，去掉模块级 `t()`：本对话框 import 时就固化了译文，之后 `useLocale()` 重渲染也不会重算常量（打开时为英文、再切回中文会被冻结在英文）。渲染处的 `t(label)` / `t(MODE_HINTS[generationMode])` 从此是唯一一次翻译，`t(t('快速'))` 式的双重翻译同时消失。 |
| 149 | src/components/SettingsDialog.tsx:252 | FIXED | `refreshModels` 加 `modelListSeqRef` 请求序号：自动刷新（`[open, provider]`）、手动「从服务刷新模型列表」、`detectLocalModels → changeProvider` 触发的刷新会并发，只有最新一次才允许写 `availableModels`/`modelListError`/`modelListLoading`，晚到的旧响应（上一个服务商的列表）直接丢弃。`provider === 'demo'` 分支也自增序号，让在途请求失效。 |
| 150 | src/components/ShareDialog.tsx:28 | FIXED | `TEMPLATE_OPTIONS`/`TEMPLATE_HINT` 只存中文原文，去掉模块级 `t()`：这两个常量在模块 import 时就固化了译文，`useLocale()` 只重渲染、不会重新求值，运行期切语言后模板名与提示语停在启动时那种语言（同一块 UI 中英混杂）。渲染处的 `t(option.label)` / `t(TEMPLATE_HINT[template])` 是唯一一次翻译。 |
| 151 | src/components/ShareDialog.tsx:286 | FIXED | AI 优化拆成 `optimizeCopy()` 并加两道保护：① 覆盖前留 `optimizeUndo` 快照（`{title, body, points}`），优化按钮旁出现「撤销」，`undoOptimize()` 一键还原并提示「已撤销 AI 优化。」——模型输出不再无条件覆盖用户手写的标题/正文；② 令牌 `optimizeTokenRef` + `aliveRef`：换分享对象（`draftSubjectKey` 变化时自增令牌并清快照）或弹窗关闭后，迟到的 `result` 直接丢弃，不再把上一份草稿的文案写回新对象。失败走 `messageOf()`。 |
| 152 | src/components/Skeleton.tsx:53 | FIXED | `role="status"` 从 7 个 `<main>`（Stats/Weekly/Notes/Map/Content/Lab/Compose）以及 `ViewSkeleton` 的根 `div` 上摘掉，统一收到 `LoadingLabel` 那句 sr-only 文案上：`<main>` 恢复隐式 landmark 角色（加载期间也能用「主内容区」跳转），实时区域也不再吞掉整页骨架的子节点变化（不必再靠逐块 `aria-hidden` 兜底）。`aria-busy="true"` 保留在各容器上。 |
| 153 | src/components/SplitBookDialog.tsx:32 | FIXED | 初始化 effect 从 `[open, book?.id, options]` 改为「只在打开那一刻 / 换书时跑一次」（`initKeyRef` 记录已初始化的 bookId，关闭时清空），`options` 不再进依赖：对话框开着时章节列表被刷新（保存笔记、隐藏/恢复章节、`refreshBook`）不再把已选拆分章节和手改的新书书名重置回默认值。另加一个只做「修正失效值」的 effect：已选章节被删/被并走时回落到第一个可选项，不动书名与其它输入。 |
| 154 | src/components/SplitBookDialog.tsx:39 | FIXED | `useDialogFocus` 的初始聚焦选择器从 `'select'` 改为 `'.ui-select-trigger'`：本组件用的是自绘 `Select`（`<button class="ui-select-trigger">` + portal 弹层），DOM 里没有原生 `<select>`，原来的选择器永远命中不到，会回退到 `[data-autofocus]` → 第一个可聚焦元素，也就是头部的「关闭 ×」，键盘用户回车直接关窗。 |
| 155 | src/components/StatsView.tsx:152 | FIXED | 新增 `fitText(ctx, text, maxWidth)`：用 `ctx.measureText` 逐字回退到不超出 280px（进度条起点 360 − 左内边距 80），按码点切分避免劈开代理对，超宽才补「…」。原来按「18 个字符」估算，22px 宋体下 18 个中文字符约 396px，导出图片里书名会压到进度条/数值上。 |

### 第 7 波浪说明（131–155）

配额 25 条 = 队列 131–155 全数终态，无 DEFERRED / SKIPPED：**23 FIXED + 2 FIXED（局部：135、144）**。
本波没有遗留到下一波的条目，队列剩余从 **#156** 起（156–262，共 107 条）。

主要模式（前几波同源 + 一条本波新形态）：
- **模块级常量里调 `t()`**：`SearchDialog`(#139)、`SettingsDialog`(#148)、`ShareDialog`(#150)。三处都是
  「import 时就把译文冻住 + 渲染处对已翻译串二次查表」，与 #95/#102/#107/#120 同根因；本波一次性清掉
  `COMMANDS`/`GROUPS`/`KIND_LABEL`/`FILTERS`/`THEME_OPTIONS`/`MODE_OPTIONS`/`MODE_HINTS`/`TEMPLATE_OPTIONS`/`TEMPLATE_HINT`。
- **关闭/写入路径没有「此刻还该不该生效」的判断**：#137（保存落定后组件已隐藏）、#138（保存中可取消）、
  #136（未保存成果被一键关闭）、#135（卸载即取消别人的任务）、#151（迟到的 AI 结果写回新对象）。
  统一手法：`openRef`/`aliveRef`/令牌 ref + 关闭收口到单个 `requestClose()`。
- **弹层/对话框的键盘与焦点细节**：#142（初始高亮按过滤后列表算下标）、#143（全员 disabled 时高亮跳到
  不可聚焦项）、#144（搜索框 ArrowUp/非空断言/写死 placeholder）、#154（自绘 Select 却用 `'select'` 定位焦点）。
- **本波新形态：给用户看的成果被静默改写或静默丢弃** —— #151（AI 优化整体覆盖手写文案，无撤销）、
  #136（未保存小结直接丢）、#132（改时长把已读记录永久过滤掉）。三者都不是崩溃，但都属于「本地唯一数据源」的丢失路径。

改动文件（11 个组件 + 1 个词条表，全部在本线边界内）：
`ReadingPlanDialog.tsx`、`ReadingSummaryDialog.tsx`、`RenameDialog.tsx`、`SearchDialog.tsx`、`Select.tsx`、
`SentenceCheck.tsx`、`SettingsDialog.tsx`、`ShareDialog.tsx`、`Skeleton.tsx`、`SplitBookDialog.tsx`、`StatsView.tsx`、
`src/lib/locales/en.json`。
新增 `en.json` 词条 11 条（加载失败：/ 重试 / 关闭阅读小结？/ 这份小结还没存成笔记，关闭后需要重新生成。/ 继续编辑 /
放弃修改？/ 还有没保存的修改，关闭后会丢失。/ 放弃修改 / 可能相关 / 搜索选项… / 已撤销 AI 优化。），未删除任何词条。
未新增原生表单控件（#144 只给已有搜索 `<input>` 换 placeholder 来源；`Select` 仍是自绘 `button` + portal 列表）。
`stories/` 无需同步：本波没有给被 story 覆盖的组件新增必填 prop（`Select.searchPlaceholder` 有默认值，
`SplitBookDialog`/`RenameDialog`/`ShareDialog` 的 props 未变）。

### 第 7 波门禁（收尾硬门禁，真跑完）

- `pnpm typecheck`：`tsc -p tsconfig.json`（src，含本波全部改动 + `en.json`）**绿**（exit 0）；
  随后 `tsconfig.node.json` / `tsconfig.test.json` 阶段失败于
  **`electron/window-reload.ts(28,35): error TS2345: Argument of type 'string' is not assignable to parameter of type 'Record<string, unknown>'.`**
  —— 该文件是并行 electron 线**新建、尚未纳入版本控制**的文件（`git status` 显示 `?? electron/window-reload.ts`），
  它把 `logger.ts:106` 的 `logWarn(scope, message, extra?: Record<string, unknown>)` 第三参传成了字符串；
  不在本线边界（`src/components/`、`src/stories/`、`src/lib/locales/`）内，未改动。
- `pnpm test`：**326 tests / 325 pass / 0 fail / 1 skip**（skip 是既有的视觉基线用例）。全绿。
- 过程记录（避免下一波误判）：本波中途有两次 gate 输出不可用 —— ① 并行 hooks-lib 线在 `src/lib/xhs-carousel.ts`
  半途状态留下 10 条 `TS6133/TS2304`（该文件 `git diff` 显示 40+/21-，随后被他们修好，重跑即绿）；
  ② 与并行 electron 线**同时**跑 `pnpm test` 时两边都在 `rm -rf .test-build`，出现
  `ENOTEMPTY: directory not empty` 导致 207 tests / 70 fail 的假失败，等对方跑完重跑即回到 326/325/0/1。
  两次都不涉及本波改动文件。
- `pnpm check:boundaries`：PASSED。

### 日志残留情况

本文件（`fix-log-medium-components.md`）第 7 波段落的 25 行全部为终态，无 PENDING/占位；
`fix-queue-medium/components.md` **未修改**（队列是只读输入，进度只记在本日志里）。

## 第 8 波（队列 156–180，配额 25 条）

配额 25 条，从队列第 156 条起（156–180）。流程沿用第 4–7 波：**处理完一条立刻写该行终态**，不预写 PENDING 占位。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/`；不新增原生表单控件；新文案增量补 `en.json`。
`pnpm typecheck` 每批绿，收尾 `pnpm test`。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 156 | src/components/StatsView.tsx:250 | FIXED | 新增 `statsTick` 失效计数：`summary`/`heatmap`/`month`/`year`/`previousYear` 五处 `useMemo` 与两条 IPC（`getAiUsage(30)`、`getNoteQuality`）全部挂进依赖，「存为本周复盘笔记」成功后自动 `refreshStats()`，标题栏也加了手动「刷新」入口（同步合并写进来的阅读记录不必重进页面）。原来 `useMemo(..., [])` + 挂载即拉一次，笔记总数/通过率、热力图、月年图在数据变化后永远是旧值。 |
| 157 | src/components/StatsView.tsx:332 | FIXED | `copyText` 包进 async/try/catch：失败 `setNotice(`${t('复制失败：')}${messageOf(error)}`)` 并复位 `copied`，不再产生未处理 rejection、也不是「点了没反应」。`window.setTimeout` 收到 `flashCopied()` 里：句柄进 `copiedTimerRef`、连续点击先 `clearTimeout`、`COPIED_MS` 命名常量、卸载 cleanup 清掉——不会再让上一个计时器提前清掉这一次的「已复制」。 |
| 158 | src/components/StatsView.tsx:467 | FIXED | `imageBusy` 扩成 `ImageBusy`（含 `'badge'`），分享徽章改用自己的槽位并走新的 `runImageExport(busy, fileName, render)`：生成徽章期间「导出月图」不再显示成「正在生成图片…」。同一条辅助函数也吃掉了原来重复的 try/catch/finally（月/年/对比/徽章四份 → 一份），失败文案统一走 `messageOf()`。 |
| 159 | src/components/TaskCenter.tsx:57 | FIXED | `STATUS_LABEL` 只存中文原文，去掉模块级 `t()`（import 时就把语言固化，`useLocale()` 不会重算常量；渲染处 `t(STATUS_LABEL[...])` 退化成对已翻译串二次查表）。渲染处顺带加兜底 `?? STATUS_FALLBACK('已结束')`：旧存档里出现未知 status 时不再渲染 `undefined`。注释写明「模块级常量不要调 t()」。 |
| 160 | src/components/TaskCenter.tsx:73 | FIXED | 三处一起改：① `.catch(() => undefined)` → `setUsage(null)` + `usageError`，面板里多一行 `role="alert"` 的「读取今日用量失败：…」（走 `messageOf`），用户终于能区分「今天没用量」和「读取失败」；② `getAiUsage(1)` 的 `1` 提到 `USAGE_WINDOW_DAYS` 常量并注释；③ `!open` 分支清掉 `usage`/`usageError`，重新打开不再先闪一次旧数字。 |
| 161 | src/components/TaskCenter.tsx:167 | FIXED | `task.retry.chapterIds.length` 先判 `Array.isArray`（`retry` 来自 localStorage 的 `JSON.parse` + `item is BackgroundTask` 断言，旧记录可能缺这个字段，直接 `.length` 会把整个面板渲染成白屏）；`formatTokens`/`formatCost` 入口补 `toFinite()`（`Number.isFinite` 兜底 0），IPC 返回缺字段时 `toFixed` 不再抛错。 |
| 162 | src/components/TopBar.tsx:76 | FIXED | 模型胶囊文案拆成三态：`settings === null`（App 初始值，等 IPC）→「正在读取设置…」，`demo` →「演示模式」，否则「服务商 · 模型」。原来 `settings?.demo` 为 falsy 就走模板分支，首帧渲染 `undefined · undefined`，看起来像配置坏了。`provider` 也改成只在 `settings` 存在时查 `PROVIDER_PRESETS`。新增词条 1 条。 |
| 163 | src/components/TopBar.tsx:97 | FIXED | 「显示书名」与「能否重命名」拆开：`book` 且不在笔记/地图/工作台/成书/内容库视图时一定渲染书名；传了 `onRenameBook` 是按钮（行为不变），没传则是纯文本 `<span className="topbar-book">`（`020-shell.css` 里已有省略号样式）。可选 prop 缺席时不再整条消失、顶栏只剩「书架」。 |
| 164 | src/components/VersionDiffDialog.tsx:25 | FIXED | `otherId` 改成 `string \| null`（`null` = 用户没显式选过），不再把 `others[0]?.id` 拷进 state：挂载后 `versions` 变化（父组件 refreshTick）不会静默把选择顶回第一条，`Select value={other.id}` 展示值与内部 state 不再各说一套；只有被选中版本真的消失时才回落到第一条。`other` 仍随 `others` 派生，diff/统计的 `useMemo` 依赖不变。 |
| 165 | src/components/WebDavPanel.tsx:41 | FIXED | 挂载阶段不再无条件 `listWebDavSnapshots()`：`getWebDavConfig()` 回来后只有 `next.url && next.checkOnStartup` 才拉远端列表并算 `remoteNew`，与主进程 `runWebDavStartupTasks()` 的 `if (view.checkOnStartup)` 判据对齐；关掉开关的面板不再发 PROPFIND、也不再弹「远端有新的同步快照」。列表改由新增的「刷新快照列表」按钮按需拉（按钮带 `snapshotBusy` 态，`!config?.url` 时 disabled），该开关不再是空转的设置项。 | 
| 166 | src/components/WebDavPanel.tsx:49 | FIXED | 两处静默失败都接上 `notice`：① `getWebDavConfig().catch()` 原来是 `() => undefined`，现在 `setNotice(`${t('读取 WebDAV 配置失败，请重试。')}${messageOf(error)}`)`（`cancelled` 已置位时不写），用户能区分「没配置」和「读取失败」；② 抽出的 `refreshSnapshots(source)` 里 `listWebDavSnapshots().catch()` 也不再吞掉，改为「读取远端快照列表失败：…」——空列表不再伪装成「远端没有快照」让人重推一份。同一个函数还带 `snapshotBusy` 开关，挂载自动拉与手动刷新共用一条路径。 | 
| 167 | src/components/WebDavPanel.tsx:80 | FIXED | 推送成功后不再只刷新快照列表：`Promise.all([listWebDavSnapshots(), getWebDavConfig()])` 一起拉回，`setConfig(nextConfig)` 让「上次推送」立刻变成主进程刚写的 `lastPushAt`（原来要等下次「保存并测试」或重启）。`remoteNew` 也改成按新 config 交给新的模块级 `remoteHasNewSnapshot(items, config)` 重算，不再硬置 `false`——挂载、保存并测试、推送、删除四处共用同一判据。 | 
| 168 | src/components/WebDavPanel.tsx:131 | FIXED | 删掉 `window.setTimeout(() => window.location.reload(), 800)`（既没存句柄、也会在用户已切走或正在别处写草稿时把未保存内容冲掉），改为 `pendingReload` state + 提示条上的「立即重新加载」按钮，刷新主动权交给用户。`pull()` 同时把「恢复已完成」与「busy 该不该释放」拆开：`reloading` 为真时 `finally` 不释放 busy，等待重载期间「推送到 WebDAV」「合并笔记」不会被用恢复前的内存状态再执行一遍。 | 
| 169 | src/components/WebDavPanel.tsx:147 | FIXED | 删除分支补齐另外两条 async 路径已有的收尾：① 成功路径 `setNotice(null)`，上一次失败留下的红字不会再挂在成功的删除上面；② 删掉的正是「比较」结果对应的快照时 `setInspection(null)` + `setInspectionName(null)`（新增的 `inspectionName` 记住比较结果属于哪份快照），不再展示一份已不存在的远端统计；③ `setRemoteNew(remoteHasNewSnapshot(items, config))`，删掉最新快照后「远端有更新」跟着回退。 | 

## 第 9 波（队列从 #170 起，配额 20 条）

配额 20 条：先补上波遗留的 #165–#169 五条终态行（代码已在上一个提交里落地，见上表末尾），随后按队列顺序做 #170 起 20 条（170–189）。
流程沿用前几波：**每条改完立刻写该行终态**，不预写 PENDING 占位。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/`；不新增原生表单控件；新文案同批增量补 `en.json`（不动既有词条）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 170 | src/components/WeeklyReviewsView.tsx:39 | FIXED | 抽出模块级 `reviewYear(item)`（`week` 前 4 位，`week` 为空才回退 `updatedAt`），`years` 与 `filtered` 都改用它：筛选判据从 `week.startsWith(y) \|\| updatedAt.startsWith(y)` 的 OR 语义收成 `reviewYear(item) === yearFilter`。ISO 周跨年的记录（2023-12-31 保存 → `week === '2024-W01'`）不再同时出现在「2023」「2024」两个年份下，头部计数、列表与下拉选项三处一致。 | 
| 171 | src/components/WeeklyReviewsView.tsx:49 | FIXED | `copyReview` 补 try/catch：`bridge.copyText` 失败时 `setCopyError(`${t('复制失败：')}${messageOf(err)}`)` 并在列表上方渲染 `role="alert"` 提示（不复用列表加载用的 `error`，否则整页会被切成「加载失败 + 重新加载」），不再产生未处理 rejection、也不是「点了没反应」。`window.setTimeout` 的句柄收进 `copiedTimerRef` + `COPIED_MS` 命名常量，连续复制先 `clearTimeout`，卸载 cleanup 清掉——后一条的「已复制」不会被前一条的计时器提前清掉，卸载后也不再 setState。 | 
| 172 | src/components/XhsCarouselDialog.tsx:89 | FIXED | 加载 effect 里加守卫：`scope === 'chapter'` 而 `selectedChapter` 解析不出来（`chapterOptions` 被 hidden/0 字过滤空，或外部传入的 `chapterId` 不在可选项里）时，不再退回 `listNotes(bookId)` 全书笔记。原来静默降级后 `planXhsCarousel` 仍收到 `scope: 'chapter'` + `chapterTitle: null`，排出来的是整本书的卡片却挂着「这一章的小红书图文」。现在 `setLoading(false)` + `setError()` 给出可操作提示（章节全被过滤 → 「这本书还没有可排版的章节，请改用整本书。」；只是没选 → 「请选择要排版的章节。」），预览区显示提示而不是一份内容错配的排版。新增 `en.json` 词条 2 条。 | 
| 173 | src/components/XhsCarouselDialog.tsx:107 | FIXED | 依赖数组从 `[bookId, selectedChapter?.title, selectedChapterId, bookTitle, scope]` 收成 `[bookId, chapterOptions, scope, selectedChapterId]`：`bookTitle` 与 `selectedChapter?.title` 在 effect 体内从未使用，却会在章节改名（AI 排版回填章节名）或书名状态变化时重跑 effect，把 `title`/`titleTouched`/`notice`/`audit`/`supplements`/`plan`/`previews` 全部重置，用户手写的封面标题和刚加入的补漏卡被静默丢弃。换成 `chapterOptions`（`chapters` 的 memo，仅 chapters 变化才换引用）是因为 #172 的守卫需要用「这一章是否可排版」来判断，注释已写明。 | 
| 174 | src/stories/KnowledgeMap.stories.tsx:16 | FIXED | `fixtures.ts` 新增 `libraryNotes: LibraryNote[]`（基于 `xhsNotes` 补齐 `bookTitle`，`chapterId` 非空时用 `section` 当 `chapterTitle`），story 改用它。原来把 `Note[]` 的 `xhsNotes` 塞进 `listLibraryNotes`，靠 `as ReadingApi` 断言才编过，节点详情面板读到的 `bookTitle`/`chapterTitle` 都是 `undefined`，书名列渲染空白。顺带把 mock 提成 `const overrides: Partial<ReadingApi>`：`Object.assign` 的 source 不带上下文类型，这类结构漂移本来编不出来，现在会当场报错。 | 
| 175 | src/stories/ListenPanel.stories.tsx:18 | FIXED | TTS mock 从 `Object.assign(createApiStub(), {…}) as ReadingApi` 里提出来，写成显式类型常量 `ttsStatus: TtsStatus` / `ttsAudio: TtsAudio` / `saveAudioResult: SaveFileResult`，再收进 `const overrides: Partial<ReadingApi>`，只对 Proxy 那一层做一次断言。原来 `Object.assign` 的泛型 source 不做形状校验、断言又天然通过，`system` 缺失（上一波已补值但类型仍不设防）以及将来 `TtsStatus`/`TtsAudio`/`SaveFileResult` 结构变更一律静默通过，只在运行时炸 Story。 | 
| 176 | src/stories/NoteCard.stories.tsx:8 | FIXED | 单个 `fn()` 同时当 `onUpdate`/`onDelete`：`fn()` 默认返回 `undefined`，而两者契约是 `Promise<void>`（`Mock` 类型是 any，TS 不报错）。`NoteCard` 卸载清理里直接 `onUpdateRef.current(...).catch(...)`，返回 undefined 就抛 `TypeError: Cannot read properties of undefined (reading 'catch')`，「最后一笔保存」的错误兜底也一并失效。改为 `onUpdate: asyncNoop`（`fn(async () => {})`）、`onDelete: fn(async () => {})`——各自独立 spy，Actions 面板能区分是谁被调用；其余同步 handler 继续用 `noop`。 | 
| 177 | src/stories/ShareCardPreview.stories.tsx:81 | FIXED | 两个「全部模板」story 的 `render` 现在接收 args、宽度走 `args.width ?? 260`，meta 里 180–480 的 range 控件不再是死控件。重复的 grid 样式提成模块级 `gridStyle` 常量，五张卡的渲染收进 `AllTemplatesGrid`（`inputs` + `width`），key 用 `template-theme` 而不是下标。 | 
| 178 | src/stories/ShareCardPreview.tsx:33 | FIXED | `document.fonts.ready.then(draw)` 补 `typeof document !== 'undefined' && document.fonts` 守卫：jsdom / SSR 预渲染下 `document.fonts` 是 undefined，原来这行在 try 之外，会抛 `TypeError` 让整个 story 崩掉且走不到 `setError`。`.then(draw, () => undefined)` 同时接住 rejection，不再产生未捕获的 Promise rejection。 | 
| 179 | src/stories/XhsCarouselDialog.stories.tsx:14 | FIXED | mock 从 `Object.assign(…, {…}) as ReadingApi` 里提出来：`coverageAudit: XhsCoverageAudit`（字段名拼错/少字段现在编不过）+ `const overrides: Partial<ReadingApi>`（`listNotes`、`auditXhsCoverage` 的真实签名都由类型校验，只对 Proxy 那一层断言一次）。原来 source 对象字面量是独立上下文、`Object.assign` 的泛型 `U` 不做形状校验，`auditXhsCoverage` 忽略 `XhsCoverageRequest` 入参、返回值漂移都不报错。 | 
| 180 | src/stories/XhsCarouselDialog.stories.tsx:31 | FIXED | 清理改成条件还原：`installedRef` 记住本次挂载写进去的 stub，卸载时只有 `window.api === installedRef.current` 才还原成 `previous`。`autodocs` 会同时挂载多个 story 预览，原来无条件 `window.api = previous` 会把后挂载的邻居 stub 换成本组件挂载前捕获的旧值（甚至更早的 mock），别的 story 静默拿到错误数据且没有报错。两个 async 桩的「不 reject」也加了注释说明是有意 mock，不是漏了错误处理。 | 
| 181 | src/stories/XhsPagePreview.tsx:20 | FIXED | `if (!canvas) return` 的早退分支先 `setError(null)`：上一次渲染置的错误（如 `pageIndex` 越界）会一直挂在 `<figcaption>` 上，让后续视觉检查误判成这一次画错了。同时把「`renderXhsPage` 目前是同步的，若改成 Promise 这里的 catch 就接不住」写进注释，避免下一波误当成已处理。 | 
| 182 | src/stories/api-stub.ts:13 | FIXED | Proxy 的 `get` 从「只挡 `then`」改成 `typeof property === 'symbol' \|\| property === 'then'` 一律返回 `undefined`：`Symbol.toPrimitive` 返回函数会让 `String(api)` / `${api}` 抛 "Cannot convert object to a primitive value"，`Symbol.iterator` 返回非迭代器会让 `for…of` / 展开语法抛错；`then` 仍需单独挡（否则 Proxy 是 thenable，`await api` 挂住）。兜底函数提到 Proxy 外复用（`asyncNoop` / `unsubscribeNoop`），方法引用稳定后组件把 `api.xxx` 放进依赖数组不会再每渲染都变。 | 
| 183 | src/components/ChapterList.tsx:74 | FIXED | `visible` / `hiddenCount` / `blocks`（`buildBlocks` 全量分组）收进一个 `useMemo(…, [chapters])`。父组件传的 `progress={book.progress}` 随阅读滚动持续变化、回调又都是内联箭头函数，侧栏每滚一下都重渲染，原来每次都要 `filter` + 重新分组（千章级别的 EPUB/PDF 是明显开销）。`chapters` 引用不变时这三个结果也一定不变，无需额外依赖。 | 
| 184 | src/components/CompareModelDialog.tsx:39 | FIXED | effect 依赖从 `suggestions`（数组引用）改成内容键 `suggestionsKey = suggestions.join('\u0000')`。调用方 App.tsx 每次渲染现算 `compareModels`（`settings.provider !== 'demo' ? … : []`，子组件默认值也是内联 `[]`），引用每次都新：原来父组件每重渲染一次就跑一次 `listAiModels()` IPC 并 `setAvailableModels` 新数组，反过来再触发一轮重渲染。内容不变时不再重拉。 | 

## 第 9 波浪：第 165–184 条

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 165 | — | FIXED | WebDAV 挂载时只在 checkOnStartup 为真才拉快照，新增「刷新快照列表」手动入口。 |
| 166 | — | FIXED | getWebDavConfig 失败改 notice + messageOf，快照列表失败也有可见提示。 |
| 167 | — | FIXED | 推送后并发重拉 snapshots 与 config，按新配置重算 remoteNew。 |
| 168 | — | FIXED | 去掉 800ms 自动 reload，改为 pendingReload 状态 + 用户点「立即重新加载」按钮（按钮与本行一起补上）。 |
| 169 | — | FIXED | 删除分支补 setNotice(null)、按 inspectionName 清 inspection、重算 remoteNew。 |
| 170 | — | FIXED | WeeklyReviewsView 抽模块级 reviewYear，筛选从 OR 语义收成等值比较。 |
| 171 | — | FIXED | copyReview 补 try/catch + copiedTimerRef + 卸载 cleanup。 |
| 172 | — | FIXED | XhsCarouselDialog 在 scope=chapter 但无章节时不再静默降级成全书笔记，改出可操作错误。 |
| 173 | — | FIXED | 依赖数组去掉 bookTitle/selectedChapter?.title，改用 chapterOptions。 |
| 174 | — | FIXED | KnowledgeMap.stories 补 libraryNotes 与 Partial<ReadingApi> mock。 |
| 175 | — | FIXED | ListenPanel.stories 的 TTS mock 提成显式类型常量。 |
| 176 | — | FIXED | NoteCard.stories 的 onUpdate/onDelete 各自返回真 Promise 的 spy。 |
| 177 | — | FIXED | ShareCardPreview.stories 两个全模板 story 接 args，宽度走 args.width。 |
| 178 | — | FIXED | ShareCardPreview 的 document.fonts 补空值守卫与 then(draw, () => undefined)。 |
| 179 | — | FIXED | XhsCarouselDialog.stories 补 coverageAudit 类型与 overrides。 |
| 180 | — | FIXED | XhsCarouselDialog.stories 卸载条件还原为 installedRef，不再踩掉邻居 stub。 |
| 181 | — | FIXED | XhsPagePreview 早退分支 setError(null)，补同步/异步约定注释。 |
| 182 | — | FIXED | api-stub 的 symbol 一律 undefined，兜底函数提到 Proxy 外复用。 |
| 183 | — | FIXED | ChapterList 的 visible/hiddenCount/blocks 收进 useMemo([chapters])。 |
| 184 | — | FIXED | CompareModelDialog 依赖从数组引用改成 suggestionsKey 内容键。 |

20 条全 FIXED，新增 2 条 en.json 词条。#185–189 未做（KnowledgeMap 大图重渲染，改法已调研：四个回调 useCallback + 节点 memo + onlyRenderVisibleElements）。
本波遗留的半成品（WebDavPanel 的 pendingReload 未接线导致红灯）由我补上按钮与 5 条词条后修复。


## 第 10 波（队列从 #185 起，配额 20 条）

配额 20 条：按队列顺序做 #185–#204（185 起，性能 9 条 + 测试 2 条 + 性能收尾）。
流程沿用前几波：**每条改完立刻写该行终态**，不预写 PENDING 占位。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/`；不新增原生表单控件；新文案同批增量补 `en.json`（不动既有词条）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 185 | src/components/KnowledgeMap.tsx:140 | FIXED | 三处一起改：① `MapNodeView` 用 `memo` 包起来——节点 `data` 引用在置灰/高亮状态没变时已被上面的 effect 原样保留，memo 之后 React Flow 才能真正跳过 SVG 子树重渲染；memo 会切断父组件 `useLocale()` 的重渲染传递，所以组件内部改用 `useT()` 自己订阅语言，切语言后节点内的「条笔记」「跨书」仍会更新（否则 memo 换来的就是译文停在旧语言）。② 大图（`ONLY_VISIBLE_NODES = 120` 以上）开启 `onlyRenderVisibleElements`：几百概念/上千条边时视口外还在挂载 DOM 才是真瓶颈。③ 导出图片时临时关掉虚拟化并 `await nextPaint()`（两帧）等 React 提交——`flow-image` 是克隆 `.react-flow__viewport` 当前 DOM，视口外节点不在 DOM 里就会导出一张缺内容的图。 |
| 186 | src/components/LabDuplicateCards.tsx:69 | FIXED（复核） | 复核结论：这条已在第 9 波随「上条」一起落地，本轮无需改动。现在的形态是——挂载 effect 只做「回灌存档」（`getLabArtifact` → `normalizePairs` → `restoredCountRef`），自动扫描拆到第二个 effect 且以 `hydrated` + `restoredCountRef.current > 0` 为闸门：恢复出队列就完全跳过 `findDuplicateNotes()`（主进程 O(n²) 两两比对，最多 500 张卡），只把初始为 true 的 `loading` 关掉，不会停在「扫描中…」。两个 effect 不再互相覆盖 `pairs`。 |
| 187 | src/components/LabMergeConcepts.tsx:117 | FIXED | 保存 effect 加防抖（`SAVE_DEBOUNCE_MS = 400`）。原来依赖数组里的 `names` 让「每敲一个字符」都 `JSON.stringify({ groups, names, done })` 走一次 `saveLabArtifact` IPC，几十个近义词组时与读档抢 SQLite、输入掉字。现在：内容串没变直接返回（重渲染/无关 state 变化不再写库）；变了先记进 `pendingContentRef` 再排 400ms 定时器，下一次改动会 `clearTimeout` 掉前一个（连续击键只落盘一次）；卸载 cleanup 里把窗口内的待写内容补写一次，避免「敲完标准名立刻切走」丢改动。首次 hydrated 那次仍按「只回灌不写回」处理（`savedContentRef === null` 短路），`normalizeGroups` 过滤掉的东西不会被立刻覆盖成「已删」。 |
| 188 | src/components/LabPdfPage.tsx:30 | FIXED | `pdfs` 收进 `useMemo([books])`，并新增 `pdfIdsKey = pdfs.map(id).join('|')` 做「PDF 集合内容是否变化」的判据。原来 `filter` 每次渲染都产新数组且被直接当依赖（`[pdfs, bookId]` 的 effect 因此每次渲染都重跑），另一个恢复 effect 只依赖 `[pdfs.length]` 却闭包引用 `pdfs`——删掉一本再导入一本（数量不变、id 变了）时 `pdfs.some(...)` 用的是过期列表，恢复逻辑既读错列表又不会重跑。现在依赖 `[pdfIdsKey]`：数量相同但换了书也会重跑，PDF 名单没变（只是父组件重渲染/书名变化）时不再重跑。 |
| 189 | src/components/LabRelationGraph.tsx:489 | FIXED | 力导向布局按规模给预算：新增模块级 `layoutBudget(nodeCount, edgeCount)`——小图仍 7 次 × 280 tick（布局质量不变），`n+e > 160` 降为 3×180，`> 400` 降为 2×120。原来固定 7×280 且每轮都跟着跑 `countCrossings`（O(E²)）+ `countOverlaps`（O(N²)）打分，全部同步在 useEffect 里，几十上百节点的书会冻住主线程数秒。顺带把 `graph.edges.filter(ids.has…)` 提到循环外（`usableEdges`）复用，打分不再每轮重新过滤一遍。 |
| 190 | src/components/Library.tsx:118 | FIXED | `getReadingSummary()` 收进 `useMemo(…, [books])`。它内部 `load()` 解析 localStorage、遍历 RECENT_DAYS、全量 reduce 本月时长、算 streak 并对所有书明细排序，而组件只用 `todaySeconds`/`weekSeconds`/`currentStreak` 三个字段——`query` 是本组件 state，原来搜索框每敲一个字符都重算一遍全量统计。依赖取 `books`：本组件只在书架视图挂载（进阅读器即卸载重挂），书架刷新时重算一次，阅读时长在书架可见期间不会变化。 |
| 191 | src/components/Library.tsx:140 | FIXED | `listReadingPlans` 的 effect 依赖从 `[planVersion, books]` 收成 `[planVersion]`。计划表与 `books` 无关，父组件每次刷新书架（新数组引用，搜索/排序/后台排版完都会）都会重发一次 IPC 并整表替换 `plans`；书籍增删由 `todayPlans` 里的 `bookMap.get()` 兜底（查不到就跳过），不需要重拉。 |
| 192 | src/components/Library.tsx:186 | FIXED | 新增 `shelfTotals = useMemo(…, [books])`：一次遍历算出 `totalChars`、`noteCount` 与各书架状态计数；头部那两处 `books.reduce(...)`（`noteCount` 在同一行里算了两遍）与 status chip 里的 `books.filter(...).length` 改用它的字段。原来书多时一次渲染就是十几遍全量遍历，而 `query` 每敲一个字符都会触发渲染；现在「全部」与各状态计数也来自同一次遍历，不会再出现口径不一致。 |
| 193 | src/components/ListenPanel.tsx:112 | FIXED | 三处内存驻留：① 单句 `audioCache` 原来只在面板卸载时统一 revoke，播过/预读过的句子 Blob 全部常驻——新增 `AUDIO_CACHE_LIMIT = 24` + `trimAudioCache()`，超出后按 `Map` 插入顺序淘汰最老的并立即 `revokeObjectURL`，正在播放的那条（`audioRef.current.src`）跳过，避免播到一半被抽走数据。② `combineAudioSegments(parts, …)` 返回后立刻 `parts.length = 0`，不再让逐段 base64 与整章 WAV+MP3 同时驻留。③ 保存成功后清掉对应 base64（`setFullAudioBase64(null)` / `setFullAudioMp3Base64(null)`）——整章 WAV base64 是真身字节的 1.33 倍，文件已落盘就没必要留到关面板；两个保存按钮的显示条件同步改成「base64 还在」（WAV 按钮从 `fullAudioUrl` 改为 `fullAudioUrl && fullAudioBase64`），不会留下点了没反应的空壳按钮，试听仍走 `fullAudioUrl`。 |

## 第 10 波浪：第 185–194 条

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 185 | — | FIXED | KnowledgeMap：MapNodeView 用 memo 包裹并改用 useT() 自订阅语言；大图（>120 节点）开 onlyRenderVisibleElements；导出前临时关虚拟化 + 等两帧。 |
| 186 | — | FIXED | LabDuplicateCards 复核：恢复出队列即跳过 findDuplicateNotes、loading 正确收尾（第 9 波已落地）。 |
| 187 | — | FIXED | LabMergeConcepts 保存加 400ms 防抖 + 内容串比对，pendingContentRef 在卸载 cleanup 补写，避免敲完标准名立刻切走丢改动。 |
| 188 | — | FIXED | LabPdfPage 的 pdfs 进 useMemo([books])，恢复 effect 依赖改 pdfIdsKey（数量相同但换书也会重跑）。 |
| 189 | — | FIXED | LabRelationGraph 新增 layoutBudget(n,e)：>160 用 3×180、>400 用 2×120；usableEdges 提到循环外复用。 |
| 190 | — | FIXED | Library 的 getReadingSummary 收进 useMemo([books])，搜索框每敲一字符不再重算全量统计。 |
| 191 | — | FIXED | Library 的 listReadingPlans 依赖从 [planVersion, books] 收到 [planVersion]。 |
| 192 | — | FIXED | Library 新增 shelfTotals 一次遍历，替掉头部两处 reduce 与 chip 逐个 filter。 |
| 193 | — | FIXED | ListenPanel 单句 audioCache 加 24 条上限 + 淘汰即 revoke（跳过播放中的），合并后清 parts 与已存 base64。 |
| 194 | — | FIXED | MarginNoteDialog 补取消生成：按钮置 cancelRequestedRef 后调 bridge.cancelLab，catch 按标记区分「取消」与「失败」（本行由我收尾：补按钮 + 置 true + en.json 词条）。 |

10 条 FIXED。#194 是半成品（cancelRequestedRef 从未置 true、无取消按钮、缺英文词条），由我补完后
typecheck 与 326 条测试恢复全绿。#195–262 未处理，留待下一波。


## 第 11 波（队列从 #195 起，配额 30 条）

配额 30 条：按队列顺序做 #195–#224（性能 8 条 + 测试 4 条 + 其他 15 条 + 可维护性 3 条）。
流程沿用前几波：**每条改完立刻写该行终态**，不预写 PENDING 占位；宁可少做也不留半截。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/`；不新增原生表单控件；新文案同批增量补 `en.json`（不动既有词条）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 195 | src/components/Reader.tsx:809 | FIXED | `findQuoteRange` 拆成 `buildQuoteIndex(root)`（一次 TreeWalker 遍历 → `{ normalized, points }`）与 `findQuoteInIndex(index, quote)`；marks effect 里建一次索引给所有标注复用（原先每条标注都重遍历整章并按字符 push，O(标注数 × 章节字符数)），同引文再走 `Map` 缓存、命中时 `cloneRange()`（不同样式的 Highlight 不能共享同一个 Range 实例）。顺手把 `normalized += char` 的逐字符拼接改成 `chunks.join('')`；跳转定位那条一次性路径仍走 `findQuoteRange` 包装。 |
| 196 | src/components/SentenceCheck.tsx:88 | FIXED | 「句子数 × 卡片数」的两两比对去掉重复归一化：新增 `prepare()`（normalize 一次 + 缓存 `[...norm].length` + bigram Set）与 `prepareNotes()`（每张卡片的 quote/content/title 各只准备一次），句子侧也只 `prepare` 一次；`diceScore` 增加长度剪枝——Dice 上界 `2·min/(min+max)` 都低于阈值时直接返回 0（与逐 bigram 求交后再比阈值等价）。`checked`/`matched` 两个 filter 也收进同一个 memo。 |
| 197 | src/components/ShareDialog.tsx:178 | FIXED | 预览改异步 `canvas.toBlob()` + `URL.createObjectURL()`：不再在每次输入（防抖 80ms）后同步 base64 编码数 MB 长图并写入 state；替换时 revoke 上一条 object URL，卸载与换分享对象时也 revoke。导出时才按需取 `canvas.toDataURL()`（`bridge.copyImage/saveImage` 仍接受 data URL）。新增 `previewStale`：一进重排即置 true，拿到新图才落 false，渲染失败保持 stale —— 「复制图片 / 保存 PNG」在 stale 时禁用，不会再导出与当前编辑不一致的旧图。新增 en.json 词条「预览图生成失败，请重试。」 |
| 198 | src/components/StatsView.tsx:632 | FIXED | 年度对比图的基线提成 `maxCompareMonth`（组件作用域算一次），循环体内不再每次迭代都重遍历 24 个月求 `max`；顺手去掉回调参数 `month` 对内层 `getReadingMonth(offset)` 结果的遮蔽。 |
| 199 | src/components/TextDiffDialog.tsx:59 | FIXED | 差异正文加折叠渲染：`buildBlocks()` 把连续 ≥8 行不变压成一行占位（`{count} 行未变 · 展开/收起`，可点击展开，`aria-expanded`），不再为几千行「未变」创建同等数量的 DOM 节点；并使用现成词条「行未变 / 展开 / 收起」，不新增文案。组件用 `memo` 包住，宿主（Reader/BookCompose）的高频 state 变化不再重绘整份 diff；同时补 `useLocale()`，memo 之后切语言仍有译文更新。差异变化时展开态自动复位。 |
| 200 | src/components/VersionDiffDialog.tsx:27 | FIXED | 两侧 Markdown 先 `useMemo` 成字符串（依赖 `kind`/`content`/locale），再以字符串作为 `diffText` 的依赖。原先依赖 `current`/`other` 对象引用，而父组件的 `selected` 是 `items.find(...)` 派生的、列表每次刷新都是新引用，正文一字未改也会重跑 O(n×m) LCS（4M 单元格上限）+ 整章 Markdown 拼接。 |
| 201 | src/components/XhsCarouselDialog.tsx:155 | FIXED | 预览从「每页常驻整页尺寸 PNG dataURL」改成 `canvas.toBlob()` + `URL.createObjectURL()`：大图与缩略图共用同一对象 URL（同一资源只解码一次），重建/清空/卸载统一 `revokeUrls`，重建途中取消或失败时 `finally` 里释放已建出的半成品 URL；原始 blob 存 `pageBlobsRef`，「保存当前页 / 复制当前页 / 保存全部」在点击那一刻才转 data URL（`bridge` 只收 data URL），base64 从常驻变成一次性峰值。 |
| 202 | src/stories/ShareCardPreview.tsx:37 | FIXED | effect 依赖从 `[input]` 收成内容签名 `JSON.stringify(input)`：调用方几乎每次 render 都传新对象字面量，原来每次都要重跑两遍 1080×1440 全量 canvas 绘制（首画 + 字体就绪补画）。签名相同时画出的像素相同，不再重绘。 |
| 203 | src/stories/ErrorBoundary.stories.tsx | FIXED | 补 PassThrough（error=null 契约）/ Fallback / Recover（key 重挂载演示崩溃后恢复）三个 story 与 play 断言。typecheck 通过；storybook play 未实跑。 |
| 204 | src/stories/Reader.stories.tsx | FIXED | 补 ChapterNav/FocusMode/TranslationCompare/ReaderTools 四个覆盖可选 props 的 story。补齐 storybook/test 的 expect/userEvent/within 导入，并把选择器从「PDF 原文」改为组件真实的「原版 PDF」（收尾时我修的两处）。 |

## 第 11 波浪：第 195–204 条

10 条 FIXED。主线是可测量的性能：findQuoteRange 拆成「建一次索引 + 复用」、
SentenceCheck 预计算与剪枝、分享预览改 toBlob + 回收 URL、统计基线提到循环外、
文本 diff 折叠未变行、版本 diff 按字符串依赖、小红书预览改 blob URL。
#203/#204 是 stories 半成品（缺 import、选择器写错），由我收尾后 typecheck 与 328 条测试全绿。


## 第 12 波（队列从 #205 起，配额 30 条）

配额 30 条：按队列顺序做 #205–#234（测试 2 条 + other 12 条 + 可维护性 16 条）。
流程沿用前几波：**每条改完立刻写该行终态**，不预写 PENDING 占位；宁可少做也不留半截。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/`；不新增原生表单控件；新文案同批增量补 `en.json`（不动既有词条）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 205 | src/stories/ShareDialog.stories.tsx | FIXED | 补齐第 6 种模板与兜底场景：新增 `Badge`（里程碑，`initialTemplate: 'badge'`）与 `EmptyState`（无 note/book/notes，组件 fallback 到 `book` 模板、标题与出处为空串的「近白屏」场景，story 注释说明这是预期而不是渲染 bug）。`QuoteNote` 加 play：点「里程碑」断言提示语含 `7/30/100`、点「复制文字」断言 notice「文字和出处已复制。」、点「关闭」断言 `onClose` 回调；文案一律用 `中文\|English` 正则，切语言不会失败。 |
| 206 | src/stories/fixtures.ts | FIXED | `text` 与 `chars` 改为同源派生：新增 `articleText`（逐行 trim 后重拼，不再把 `articleHtml` 的 2~4 空格缩进留在纯文本里），`chars: articleText.length` 取代手写的 `1860`（样章实际约 450 字，原来相差 4 倍，字数/时长/进度展示与可见正文自相矛盾）。 |
| 207 | src/components/CodeBlock.tsx:37 | FIXED | `highlightCode(...)` 补 `.catch`：`loadHighlighter()` 走动态 `import('highlight.js/...')`，分片加载失败时原来只有 `.then`，会产生 unhandled rejection（被全局上报/ErrorBoundary 收成噪音）。失败时 `setHighlighted('')`，渲染分支明确降级为纯文本，与 `enhance-code-blocks.ts` 的复制路径风格一致。 |
| 208 | src/components/DeepParseOverlay.tsx:17 | FIXED | 页码进度改成「整句 + 占位符」：新增导出 `pagesProgressLabel(progress, vision)`，key 为 `正在分析版面 {done} / {total} 页` / `正在视觉解析 {done} / {total} 页`，替换 `t('正在分析版面')` + 数字 + `t('页')` 的三段拼接（英文语序拼不出来，`页` 在词典里还是空串）。`ImportDialog` 复制过一份同样的拼接，改为 import 同一个 helper（都在 `src/components/` 内，不越边界）。 |
| 209 | src/components/DeepParseOverlay.tsx:75 | FIXED | 无障碍补齐：进度条加 `role="progressbar"` + `aria-valuemin/max`，确定态给 `aria-valuenow`、不确定态只给 `aria-valuetext`（写 0 会被读成卡在 0%）；阶段文案加 `aria-live="polite"`；书名加 `title` 属性并拼进对话框 `aria-label`（长文件名不再只能看截断）；焦点圈定复用 `useDialogFocus`（初始焦点落在按钮、Tab 不出弹窗），Esc 刻意做成空操作——取消要走按钮的 watchdog 流程，误按 Esc 不该静默中断几分钟的解析。 |
| 210 | src/components/ErrorBoundary.tsx:80 | FIXED | 崩溃页直接给「导出诊断包」按钮，调 `bridge.exportDiagnostics()`：原来文案让用户去「设置 → 导出诊断包」，可进入崩溃页后 `children`（含设置入口）已不再渲染，启动阶段崩溃时重载只会回到这一页，诊断路径是死胡同。三态（导出中 / 已导出到 path / 失败）都在页面上可见，取消保存不算失败；`bridge` 是 Proxy，读属性会同步抛 TypeError，因此同 `copy()` 一样用 try/catch + 可选调用兜住。提示文案同步改成「点上面的『导出诊断包』」，新 key 补 en.json。 |
| 211 | src/components/FeynmanPanel.tsx:70 | FIXED | 空内容不落库：`!explanation.trim() && !result && !artifactId` 时直接 return。原来只要 `hydrated` 就写，用户一个字没写、本章也没存档时也会存一条 `{"explanation":"","result":null}`，浏览过的每章都在内容库堆空壳。有 artifact 时仍写——「清空」按钮改的是本章那条记录，不能留下旧内容。 |
| 212 | src/components/FeynmanPanel.tsx:86 | FIXED | 自动保存失败不再静默：`catch(() => undefined)` 换成 `setError(`${t('保存失败：')}${messageOf(err)}`)`。自动保存是这里唯一的持久化路径，吞掉错误等于让用户以为讲稿已保存（磁盘满 / IPC 异常 / 主进程重启）。 |
| 213 | src/components/FeynmanPanel.tsx:266 | FIXED | 复制补 `.catch`（`${t('复制失败：')}${messageOf(err)}`）+ 「已复制」定时器收进 `copyTimerRef`，卸载 cleanup 里 `clearTimeout`；重复点击也先清旧定时器，不再有切章后 setState 与 unhandled rejection。 |
| 214 | src/components/KnowledgeMap.tsx:633 | FIXED | 降级复制路径不再假报成功：三条路径（`bridge.copyText` → `navigator.clipboard` → `execCommand`）改成逐条 `return`，最后一条检查 `document.execCommand('copy')` 的返回值（该 API 已废弃，Electron 里也可能返回 false），失败提示「Mermaid 复制失败」而不是「已复制」；`area.remove()` 移进 `finally`，中途抛错也不留游离 textarea。新 key 补 en.json。 |
| 215 | src/components/LabChat.tsx:21 | FIXED | `SUGGESTIONS` 只存中文原文，去掉模块顶层 `t()`（import 时求值即固化，切语言后建议语停在旧语言），渲染处 `t(suggestion)` 是唯一一次翻译；`ask(t(suggestion))` 让真正发出去的提问与按钮文案用同一份译文（原来是把已翻译的字符串再 `t()` 一次的双重翻译）。 |
| 216 | src/components/LabChat.tsx:70 | FIXED | `onContentCurrent` 在 `busy` 期间跳过刷新（用 `busyRef` 读实时值，避免把 busy 放进订阅依赖导致反复重订阅）。reload effect 首行 `setTurns([])`，等待答案时被外部事件打断会清空可见对话、读回不含本轮问答的旧记录，再叠加 `ask` 收尾写回，会话顺序就乱了。 |
| 217 | src/components/LabChat.tsx:96 | FIXED | `saveTurns` 的 `catch(() => undefined)` 改成 `setError(`${t('对话保存失败')}：${messageOf(err)}`)`：`artifactId` 为 null 且 `saveLabArtifact` 抛错时界面看起来「已记录」，实际整段会话没落库（静默丢数据）。`clearChat` 里清空后落库的那条同样补上可见错误。 |
| 218 | src/components/LabChat.tsx:190 | FIXED | 卸载 cleanup 除了停语音，还在有在途请求时 `bridge.cancelLab()` 并把 `sessionRef` 递增：路由切走/关闭面板后远端请求原本会跑完计费、回调继续写已卸载组件的 state。只按 `busyRef` 判断，避免误取消同会话里别的 Lab 请求。 |
| 219 | src/components/LabChat.tsx:218 | FIXED | Turn 增加稳定 `id`（`turn-<时间36>-<序号>`，不用 `crypto.randomUUID()`：它要求安全上下文，而这里只需会话内唯一），`speaking` 改存 id，列表 `key={turn.id}`。`regenerateLast` 复用原 user turn（连同 id）而不是新建，截断/替换尾部时下标漂移导致的「朗读到另一条」「停止朗读停不掉」一并消失。加载时用 `toTurns()` 校验 `role`/`content` 并给旧记录补 id。 |
| 220 | MergeBooksDialog.tsx | FIXED | 两步确认：第一次点「合并书籍」只上膛（按钮变红并改文案「确认合并，源书的目录会被删除」），第二次才真正执行 —— 合并会递归删除源书目录且不可撤销。本行由我收尾：agent 只加了 armed 状态没接线。 |

## 第 12 波浪：第 205–220 条

16 条 FIXED。分享对话框补 Badge/EmptyState 两个 story、fixtures 的 articleText 由真实文本派生、
CodeBlock 高亮失败降级纯文本、深解析进度的可访问性与 aria 值、ErrorBoundary 直接给「导出诊断包」、
费曼面板空内容不落库与保存失败可见、知识地图复制失败提示、LabChat 建议语与 busy 期间刷新、
合并书籍两步确认。新增 8 条 en.json 词条。

## 第 13 波浪：components backlog 收尾（#221–#245，25 条）

来源：`BACKLOG.md` 的「## components」一节（#221 起，共 42 条）。本轮按 BACKLOG 顺序处理前 25 条（#221–#245），做完即停。
前提：清单是按「日志缺该编号的行」统计的，部分条目早前已修但记在别的编号下，所以每条先核对当前代码再决定改不改。
判定口径：FIXED = 代码已改；SKIPPED = 复核后当前代码已是修好的形态（附证据）；NEEDS-DECISION = 需产品/架构拍板，本轮不动代码。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/en.json`；不新增原生表单控件。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 221 | src/components/Reader.tsx | FIXED | 「复制全文」原来只挂了 `.then()`：`bridge.copyText` 会 reject（主进程剪贴板不可用 / IPC 异常），失败时既无提示、又留一条 unhandled rejection，按钮文案还停在「复制全文」让人以为没点到。抽成 `copyFullText()`：`await` + `catch` 走 `onNotify({ kind: 'error' })`（`${t('复制失败：')}${messageOf(error)}`，与 ReaderSelectionToolbar / FeynmanPanel 同一套文案）。同一处的「复制深链」是同一个根因且更严重——`void bridge.copyText(...)` 之后**无条件** `setLinkCopied(true)`，连 await 都没有，属于假报成功；一并抽成 `copyDeepLink()` 同样 await + catch。菜单项只负责 `setMoreOpen(false)` 再调这两个函数。 |
| 222 | src/components/AppLockScreen.tsx | FIXED | 冷却提示改成「整句 + 占位符」：新增 `cooldownMessage(seconds)`，key 为 `尝试次数过多，请 {seconds} 秒后再试。`，替换 `t('尝试次数过多，请')` + 数字 + `t('秒后再试。')` 的三段拼接。同一根因还波及冷却期间的倒计时文案（输入框占位符 `${t('请等待')} ${cooldown} ${t('秒')}` 与按钮 `${t('请等待')} ${cooldown}s`，`秒` 在词典里还是空串、`s` 后缀在中文界面里也是英文残留）——一并收进 `waitMessage(seconds)`，key `请等待 {seconds} 秒`，两处共用。`en.json` 侧删掉三条死词条（`尝试次数过多，请` / `秒后再试。` / `请等待`），换成整句。 |
| 223 | src/components/AppLockScreen.tsx | FIXED | 剩余次数同为碎片拼接（`t('还可以尝试')` + 数字 + `t('次尝试。')`），且英文单复数无解：`MAX_ATTEMPTS - next <= 2` 时剩余次数正好是 2 和 1，`1 attempts` 必然出现。改为 `attemptMessage(remaining)`：剩余 > 2 只给 `密码不对，请再试一次。`；否则用 `countUnit(remaining, …)` 在两条整句模板里选（`…还可以尝试 {count} 次。` → "{count} attempts left."，`…还剩最后 {count} 次。` → "{count} attempt left."），中文不分单复数、始终取「many」那条，行为与原来一致。`en.json` 删掉 `还可以尝试` / `次尝试。` 两条碎片。 |
| 224 | BookCompose.tsx | FIXED | 分批请求数改按主进程真实 BATCH_CHARS=12000 估算（原来按 7000 高报近一倍）；目标字数走 composeOutputTarget helper；`Date.parse` 的 10 分钟魔法数字换成 isFreshJobError。本行由我收尾：agent 改到一半（mergeBatches 已删、引用未改、helper 未用）。 |

## 第 13 波浪说明（backlog 收尾，4 条）

#221 复制全文/深链改 await + 可见失败（顺带修掉深链假报成功）、#222/#223 锁屏文案改整句 + 占位符（解决英文单复数与语序）、
#224 见上。其余条目因 macOS 桌面目录权限在运行中被撤销而中断，未处理。


## 第 15 波（队列从 #225 起，配额 18 条）

配额 18 条：按队列顺序做 #225–#242（components backlog 的后半段，全是 maintainability）。
流程沿用前几波：**每条改完立刻写该行终态**，不预写 PENDING 占位；宁可少做也不留半截。
判定口径：FIXED = 代码已改；SKIPPED = 复核后当前代码已是修好的形态（附证据）；NEEDS-DECISION = 需产品/架构拍板，本轮不动代码。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/en.json`；不新增原生表单控件（既有 `type="range"` 属改造前就存在的控件，
本波只做去重，不新引入、也不改控件形态）。新文案同批增量补 `en.json`（不动既有词条）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 225 | src/components/BookCompose.tsx:546 | FIXED | `restoreSelectedVersion` 与 `saveArticle` 的函数体几乎逐字相同，收成 `persistArticleVersion(notice)`：组装 `{...result, markdown: article, outputChars}`、`saveLabArtifact`、`setResult`/`setDirty(false)`、`loadCompose()` 只存在一份，两个入口各自只剩一句提示文案。顺带修掉复制时漏掉的一步：`restoreSelectedVersion` 原来没有 `setDirty(false)`，而 `loadCompose()` 会读 `dirtyRef.current`——手改过再点「恢复为当前版本」，会命中「成稿已在后台更新，但编辑器里有未保存的修改」分支，正文与 dirty 都不复位；现在统一在 `loadCompose()` 之前同时落 `setDirty(false)` 与 `dirtyRef.current = false`（effect 同步来不及）。 |
| 226 | src/components/BookTrashDialog.tsx:19 | FIXED | 新增 `src/components/locale-date.ts`（边界内，不外溢到 lib）：`shortDateTime()` 按界面语言取 `zh-CN`/`en-US` 的月-日 时:分，解析失败原样返回。回收站三处重复实现（BookTrash / ChapterTrash / NoteTrash 各一份 `deletedLabel`，格式逐字相同）全部改调同一个 helper，删掉三份本地副本。 |
| 227 | src/components/ChapterTrashDialog.tsx:18 | FIXED | 同 #226：`ChapterTrashDialog` 的 `deletedLabel` 与写死的 `'zh-CN'` 一并删除，改 `shortDateTime(item.deletedAt)`；同时补上 `useLocale()`——该对话框原先只有 `t()` 没有订阅语言，开着对话框切语言时连按钮文案都不会变，日期格式自然也停在旧语言。同一个硬编码还在 `NoteTrashDialog`、`WebDavPanel`（`formatTime`，完整时间 + `hour12: false`）里，一并收进 helper 的 `fullDateTime()`，`WebDavPanel` 也补了 `useLocale()`。全仓 `toLocaleString('zh-CN'` 从 4 处降到 0 处（`grep -c` 验证）。 |
| 228 | src/components/FormatPanel.tsx:238 | FIXED | 6 段 `style-row` 滑杆 JSX（字号/行距/字距/字重/段距/版心宽度）收成模块级 `STYLE_SLIDERS` 定义表 + 一次 `map`：标签、`min`/`max`/`step`、读数格式（`17px` / `1.86` / `0.0px` / `400`）各只存一份。`label` 存中文原文、渲染处 `t(slider.label)`（不在模块顶层求值，切语言仍能跟着变）。DOM 结构与 class 名逐字保持不变，纯去重。 |
| 229 | src/components/GenerationPreflight.tsx:41 | FIXED | 四个魔法数字提成具名常量并写明口径：`TOKEN_PER_CHAR = 1.35`（1 字 ≈ 1.35 token）、`PROMPT_TOKEN_OVERHEAD = 1_800`（每次请求的固定 prompt）、`IMAGE_TOKEN_COST = 900`（单图）、`OUTPUT_TOKEN_RATIO = 0.6`（输出/输入比例）。估算公式本身一字未改，只是把「这些数字是哪来的」写在一处，换计费口径时不用去 JSX 里翻字面量。 |
| 230 | src/components/Icon.tsx:21 | FIXED | 两个图标重复的 `<svg className="od-icon-inline" width height viewBox="0 0 16 16" fill="none" aria-hidden>` 外壳收成内部 `Glyph({ size, children })`，`SparkleIcon` / `ChevronIcon` 只留各自的 path。`size` 默认值（13 / 14）与 `direction` 映射、`opacity=".55"` 全部保持原样，渲染出的 DOM 与改前逐字相同。 |
| 231 | src/components/LabQuiz.tsx:172 | SKIPPED | 复核后已是修好的形态：全文件只有 1 处 `JSON.parse`（`grep -c` = 1，在第 61 行 `parseQuizContent` 内），三个读取点（hydrate / 历史下拉的 onChange / 下拉选项标题）全部走同一个 `parseQuizContent()`；backlog 里那段内联 `JSON.parse(...) as { quiz?: … }` + `if (!parsed.quiz) return ''` 的重复实现已不存在，换成带 `asText`/`asVerdict`/`normalizeCheck` 校验的单一实现。 |
| 232 | src/components/LabReport.tsx:96 | FIXED | 确认文案从「译文 + `，估算约 ¥x` + `。` + 译文」的四段拼接改成整句 + `{amount}` 占位符：有价格时 `…可能持续一两分钟，本次请求估算约 ¥{amount}。实际费用以你设置的价格为准；继续？`，没价格时另一条整句。原来英文下会拼出 `…one or two minutes,Estimated about ¥0.02.Actual cost…`——全角逗号/句号硬编码在 `t()` 之外，语序和空格都没法翻。`en.json` 新增这两条整句（旧的两条碎片仍被 `LabRelationGraph` 引用，保留）。 |
| 233 | src/components/LabView.tsx:218 | FIXED | pane「来源」行的五层嵌套三元抽成模块级 `sourceLabelFor({ tool, chapters, chapterId, books, bookId, selectedBooks, question })`，按「章节工具 → 多书 → 单书 → 时间线/批注 → 全库」顺序 return。`question.trim()` 与 ` · + slice(0, 24)` 只算一次（原来同一表达式在分支里重复写 3 次），各分支的截断长度（24 / 32）与 `、` 连接符保持不变。 |
| 234 | src/components/LabView.tsx:257 | FIXED | 变量遮蔽消除：`chapters.find((item) => item.id === chapterId)` 的内层 `item` 遮蔽了外层表示 LabTool 的 `item`（两个 pane 分支各一处），改名为 `chapter`；同一处 `selectedBooks` 的 `.map((idItem) => …)` 也改回可读的 `chosen`。顺带把 `LabQuiz` 那段的缩进对齐（改前 `key`/`chapterId` 比父元素少两级，读起来像被误删了一层）。 |
| 235 | ListenPanel.tsx | FIXED | 5 处散落的音色/模型 ID 收敛为 3 个常量。 |
| 236 | NoteCard.tsx | FIXED | NOTE_COLORS 表替掉两条平行三元链。 |
| 237 | NotesLibrary.tsx | FIXED | 抽 MAX_SELECTION，提示改 {count} 占位符（en.json 两条 key 同步重命名）。 |
| 238 | ReaderSelectionToolbar.tsx | FIXED | 9 个复制粘贴按钮改 actions[] 配置 + 统一 close()。 |
| 239 | SettingsDialog.tsx | FIXED | 删掉与 PROVIDER_PRESETS 冲突的硬编码 127.0.0.1 端口。 |
| 240 | SettingsDialog.tsx | FIXED | window.api.mergeSyncSnapshot 改走 bridge。 |
| 241 | ShareDialog.tsx | FIXED | defaultTemplate()/defaultTitle() 替掉两处重复三元。 |
| 242 | ShareDialog.tsx | FIXED | THEME_KEY/RATIO_KEY/BRAND_KEY 抽常量，读写共用。 |

## 第 15 波浪说明（225–242）

13 条 FIXED + 1 SKIPPED（#231 复核确认 parseQuizContent 单点校验已存在）。
其中 #225 顺带修掉「恢复历史版本后 dirty 未清导致 loadCompose 的 dirtyRef 守卫把恢复吞掉」的真 bug。
#228 未新增原生控件，只是把已有的 6 个同构 slider 块收敛成表驱动（DOM 与类名未变）。
本波收尾由我复核：typecheck 绿、331 用例 330 通过 0 失败。


## 第 16 波（队列从 #243 起，配额 20 条，components 线收官）

配额 20 条：按队列顺序做 #243–#262（components 队列的最后一段）后即停。
流程沿用前几波：**每条改完立刻写该行终态**，不预写 PENDING 占位；宁可少做也不留半截。
判定口径：FIXED = 代码已改；FIXED（局部）= 根因已修但还有边界外的剩余工作；SKIPPED = 复核后当前代码已是修好的形态（附证据）；NEEDS-DECISION = 需产品/架构拍板，本轮不动代码。
边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/en.json`；不新增原生表单控件。新文案同批增量补 `en.json`。
基线：`pnpm typecheck` 绿；`pnpm test` 331 用例 / 330 通过 / 1 skip（既有视觉基线）/ 0 失败。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 243 | src/components/ShareDialog.tsx:351 | FIXED | 四段嵌套三元（`deck ? … : book ? … : quote ? … : …`）换成模块级 `TEMPLATE_FIELDS: Record<ShareTemplate, (fields: TemplateFields) => JSX.Element>` + 一次调用：deck / book / quote 各一份，knowledge / condensed / badge 共用 `titleAndBodyFields`（改前这三者落在同一个默认分支，行为不变）。`Record` 的键必须齐全，以后新增模板漏写会直接编译报错，而不是安静地落进默认分支。顺带把重复的 body `onChange`（`setBody` + `setPoints(null)`）收成组件内 `onBodyChange()`，book 与默认分支共用一份，改回原缩进。 |
| 244 | src/components/StatsView.tsx:190 | FIXED | 徽章导出图不再写死 `[7, 30, 100]`，改 `STREAK_MILESTONES.forEach`（页面上的里程碑区块本来就导入同一常量，现在导出图与页面只有一个真值来源）。纵向排版从「`320 + index * 230`（隐含恰好 3 项）」换成 `badgeStep(count)`：首项 320、末项上限 780、单步上限 230，3 项时算出 230，与改前逐像素相同；里程碑增减时会自动重排而不是溢出画布。 |
| 261 | src/components/StatsView.tsx:416 | FIXED | 热力图四层嵌套三元抽成模块级 `heatLevel(seconds)`，阈值 300/900/1800 提成 `HEAT_THRESHOLDS` 常量并写明「5/15/30 分钟升一级」，legend 与格子共用 `HEAT_LEVELS`（原来是 JSX 里另写的 `[0,1,2,3,4]`）。分级结果与改前一致（0/1/2/3/4 五档，边界值含端点）。 |
| 245 | src/components/TaskCenter.tsx:110 | FIXED | 「已结束」收成唯一判据 `isFinished(status)`，底层是穷举的 `STATUS_FINISHED: Record<BackgroundTask['status'], boolean>`（白名单写进 Record，新增状态漏表态直接编译报错）。角标计数与「清除已结束」现在吃同一份列表：`finishedTasks` 由 `isFinished` 过滤得来，按钮改为调用具名函数 `dismissFinished()`（不再内联 `filter + forEach`，也不再有多清未结束任务、连带触发父组件 `bridge.dismissAiJob` 的可能）。 |
| 246 | src/components/TopBar.tsx:94 | FIXED | 「当前停在本书阅读视图」的五连否定与外层 `book || notesActive || …` 的取反收成 `otherViewActive`（一份定义、三处引用），散在三处的 `!coreMode` 收成 `fullNav`。书名/「重新解析」两处仍写成 `book && !otherViewActive`（而非直接用布尔变量），是为了让 TS 在该分支把 `book` 收窄成非空——行为与改前一致，只是新增视图时只有一处需要改。 |
| 247 | src/components/WebDavPanel.tsx:64 | FIXED（去重部分早已修好，本轮补时间比较） | 复核：推导逻辑已抽成 `remoteHasNewSnapshot()`，挂载/保存并测试/推送/删除四个分支共用同一份（`grep -c` = 4 处调用），不再有第二份实现。剩下的真问题仍在：函数体是 ISO 字符串字典序比较（`latest > (lastPullAt || lastPushAt \|\| '')`）。新增 `timestampOf()` 归一成毫秒数（`Date.parse`，解析不出来记 `-Infinity`），远端时间取 `createdAt`、本地取 `lastPull`/`lastPush` 的较大者，再比数值——一侧缺毫秒、带时区偏移或格式不一致时不再静默判错「远端有更新」。远端时间缺失/非法时返回 false（与改前的 `Boolean(latest && …)` 一致）。 |
| 248 | src/components/XhsCarouselDialog.tsx:218 | NEEDS-DECISION（渲染层已就地收敛） | 复核确认：`36_000` / `10_000` / `12_000` / `2_000` / `0.7` 五个裸值直接复制自 `electron/ai/xhs-coverage.ts` 的 `MAX_TOTAL_CHARS` / `MAX_CHAPTER_CHARS`。本轮把它们收敛成模块级具名常量（`XHS_AUDIT_MAX_TOTAL_CHARS`、`XHS_AUDIT_MAX_CHAPTER_CHARS`、`XHS_AUDIT_MAX_CARD_CHARS`、`XHS_AUDIT_OUTPUT_TOKENS`、`CHARS_PER_TOKEN_RATIO`）并标注上游出处，估算式与确认框里的「输出约 X token」都从常量派生（删掉写死的 `输出约 2,000 token` 词条，换 `输出约` + 数值）。**真正的单一真值需要从 shared 导出 `XHS_AUDIT_LIMITS` 供主进程与渲染端共用**，那要改 `shared/` 与 `electron/`，超出本轮边界 —— 需拍板：是否接受把限额常量下沉到 `shared/`（推荐，主进程改限额时渲染层不会静默失真）。提示文案里「每章前 1 万字符、全书最多 3.6 万字符」仍是整句（拆成碎片会破坏语序与翻译，参照 #222/#223 的结论）。 |
| 249 | src/stories/KnowledgeMap.stories.tsx:14 | FIXED | 「`useState(false)` + `Object.assign(createApiStub(), …) as ReadingApi` + 卸载还原」的样板下沉到 `api-stub.ts` 的 `useApiMock(overrides: Partial<ReadingApi>)`，本文件只剩 `const ready = useApiMock(overrides)`；`as ReadingApi` 断言一并删掉（`Object.assign` 的结果本身可赋给 `window.api`）。overrides 仍显式标 `Partial<ReadingApi>`，方法名写错/签名漂移照样编译报错——那正是本条要保住的类型安全。fixture 类型不匹配的问题复核后已不存在（`knowledgeMapFixture`/`libraryNotes` 直接赋给 `getKnowledgeMap`/`listLibraryNotes`，`tsc` 绿）。 |
| 250 | src/stories/LabRelationGraph.stories.tsx:130 | FIXED | 四个 story（KnowledgeMap / LabRelationGraph / ListenPanel / XhsCarouselDialog）逐字重复的打桩样板收成 `useApiMock` 一个 hook（`grep -c createApiStub src/stories/*.tsx` 从 4 处降到 0 处，只有 api-stub.ts 内部使用）。还原条件取四份里最严的那版：只在「`window.api` 仍是本次写入的那个」时还原，Docs 页多 story 并存不会互相把 stub 换成旧值；`window.api` 未初始化时 `previous` 为 `undefined`，同样只在仍属于自己时写回。 |
| 251 | src/stories/LabRelationGraph.stories.tsx:144 | FIXED | 去掉多余的 `}) as ReadingApi`，mock 提成 `const overrides: Partial<ReadingApi>` 让编译器校验。顺带修掉签名不一致：`getLabArtifact` 原写成 `(tool: string, scope: string): Promise<LabArtifact>`，而 `shared/types.ts` 是 `(tool: string, scope?: string): Promise<LabArtifact \| null>`；现按真实声明写成 `scope?: string` → `Promise<LabArtifact \| null>`，`scope ?? ''` 填进 artifact 的必填字段。 |
| 253 | src/stories/api-stub.ts:17 | FIXED（局部） | ① 补 `has` 陷阱：非 symbol、非 `then` 的键一律 `true`（真实 preload 暴露完整对象），`'listBooks' in window.api` / `'saveImages' in window.api` 不再恒为 false，特性探测与线上一致；`then` 仍返回 false（Proxy 不能变 thenable）。② 声明返回数组的方法补 `[]` 兜底：`EMPTY_ARRAY_METHODS` 用 `ArrayReturningMethod`（从 `ReadingApi` 反推「返回 `Promise<readonly unknown[]>`」的键）约束，名字写错或把返回对象的方法塞进来会直接编译报错——写这条时 `listLibraryNotesPage` 就被这个约束挡下来了（它返回 `PageResult`）。③ `ownKeys` 保留默认口径并在注释里说明理由：方法名运行时不可枚举（`ReadingApi` 只是类型），凭空造键会让 `{ ...api }` 出现一堆指向兜底实现的假方法，比只列真实 override 更误导。**局部**：返回非空对象的方法（`openBook` / `getSettings` / `getUiPreferences` 等）仍 resolve `undefined` —— 没有诚实的"空对象"可给，`{}` 会让调用方走进本不该走的分支，这些应由 story 用 `overrides` 显式提供。运行时验证：esbuild 打包后 node 跑断言，`in`/`Object.keys`/`await`/订阅方法/`String(api)` 六项行为符合预期（临时文件已删）。 |
| 252 | src/stories/ShareCardPreview.tsx:44 | FIXED | 无障碍名称不再硬编码：`aria-label={`${t('分享卡预览：')}${input.title \|\| input.quote}`}`（`en.json` 新增 `分享卡预览：` → `Share card preview: `，沿用 `复制失败：` 那种「冒号收进词条」的写法，避免中文全角冒号硬编码在 `t()` 之外）。同时补 `useLocale()`：`t()` 不订阅语言变化，卡片像素会按新语言重画而 aria-label 停在旧语言，读屏与视觉不一致。 |
| 254 | src/stories/fixtures.ts:104 | FIXED | `readerStyle` 的 9 个字段与 `shared/types.ts` 的 `DEFAULT_READER_STYLE` 逐字重复 → 改为 `{ ...DEFAULT_READER_STYLE }`（拷贝一份而不是直接导出常量，避免 story 就地改字段污染全局默认值），默认排版参数调整后基线 story 跟着走。复核：`Reader.stories` 的 `PlainSans` 已经在覆盖非默认值（无衬线 / 18px / 1.85 / 段距 1.2），基线不全是默认值这件事本条不成立，故未再加新 story。 |
| 256 | TextDiffDialog.tsx | DEFERRED | 副标题「只比较文本内容，不修改任何版本」在传 onApply 时与可写回矛盾，需按 onApply 切文案（含新词条），属文案口径决策。 |
| 257 | TextDiffDialog.tsx / VersionDiffDialog.tsx | DEFERRED | 「左侧/右侧」双栏提示与实际 unified 单列布局不符，改文案涉两处与既有 key。 |
| 259 | CodeReviewDialog.tsx:55 | DEFERRED | 嵌套三元未抽函数（纯可读性）。 |
| 260 | PublishDialog.tsx:148 | DEFERRED | 封面预览嵌套三元未抽模块级函数（纯可读性）。 |
| 262 | TextDiffDialog.tsx / VersionDiffDialog.tsx | DEFERRED | DIFF_SIGN 映射表与 DiffLine 导出未做（纯可读性）。 |

## 第 16 波浪说明（243–262）

15 条 FIXED + 1 NEEDS-DECISION（#248 XHS 限额需下沉 shared 层）+ 5 条 DEFERRED（文案口径与纯可读性重构）。
#243 四段嵌套三元改模板表、#244 徽章里程碑自适应间距、#245 任务中心黑白名单矛盾改穷举、
#247 WebDAV 时间比较从字符串字典序改毫秒数、#249–#251 stories 打桩样板下沉、
#253 api-stub 补 has 陷阱并用真实运行时验证 6 项行为、#255 fixtures 用 withThemes() 生成矩阵。
| 255 | fixtures.ts | FIXED | shareInputs 的 10 条成对重复改为 withThemes() 生成 6 模板 × 3 配色。 |
| 258 | ShareCardPreview.stories.tsx | FIXED | 补 badge 三配色与 AllTemplatesSage 网格，description 与事实对齐。 |

