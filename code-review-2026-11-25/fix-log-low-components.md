# low 修复日志：components（第 1–20 条）

> 来源：`fix-queue-low/components.md`（共 80 条，本批只做第 1–20 条，从头处理，做完即停；队列本身 security 在前）。
> 判定口径：`FIXED` = 代码已改且 `pnpm typecheck` 绿；`SKIPPED` = 复核后不改（代码已是修好的形态 / 报告前提不成立，附证据）；`LOW-VALUE` = 纯风格零收益；`NEEDS-DECISION` = 需产品/架构拍板或超出改动边界。
> 改动范围：仅 `src/components/`、`src/lib/locales/en.json`。未触碰 `electron/`、`src/App.tsx`、`src/hooks/`、`src/lib/`（locales 除外）、`shared/`、`tests/`、`src/stories/`。
> 新增文案全部补进 `src/lib/locales/en.json`（`tests/i18n.test.ts` 要求每个 `t()` 字面量都有英文词条）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | src/components/CitationDialog.tsx:69 | FIXED | 复核：直接渲染 `error.message` 的写法已不存在（现为 `messageOf()`），但 `messageOf` 对未命中 8 类友好规则的错误仍原样返回原文（保存/复制失败的 IPC 文案里就带绝对路径与 `EPERM`）。改为：`console.error` 记录 `messageOf(error)`，界面只显示本地化整句「复制失败，请重试。」/「导出失败，请重试。」（新增 2 条 en 词条）。 |
| 2 | src/components/AppLockScreen.tsx:40 | SKIPPED | 报告前提不成立：唯一提交入口是 `<form onSubmit>`，`submit()` 第一行 `if (!passcode.trim() \|\| busy \|\| cooldown > 0) return` 就拦住冷却期提交，没有旁路按钮/快捷键；`writeLockState({ failures: 0, cooldownUntil })` 把冷却截止时间落盘，重载渲染进程后仍然锁着。冷却结束即开启新一轮 5 次额度是设计意图（`failures` 语义 = 本轮已用次数，冷却归零正是新一轮开始），改成「冷却结束时清零」只会在冷却期内多存一个无意义的计数，不改变任何可观察行为。 |
| 3 | src/components/BookCompose.tsx:586 | FIXED | 文件名改为 `\`${book.title}${t(' 整本读书笔记')}.md\``：扩展名回到常量位置，词条只保留可翻译文案。en 词条由 `" 整本读书笔记.md": " whole-book notes.md"` 改为 `" 整本读书笔记": " whole-book notes"`（旧 key 已无引用，顺手删掉，不留死词条）；中文文件名输出与改前逐字一致（末尾仍被 `trim()`/`\s+` 规整）。 |
| 4 | src/components/ChapterList.tsx:133 | SKIPPED | 复核后不成立：`confirmDialog()` 的 Promise 只在 `new Promise` 里 `resolve`，两条分支（ConfirmHost 未挂载 / 请求被新请求顶掉）都会 resolve，从不 reject；`onDelete` 在 App.tsx 是 `void deleteChapterList([id])` → `useOrganize.runBookMutation`，后者 `try { await mutate(); await refreshBook() } catch (err) { notify({ kind: 'error', text: messageOf(err) }) }` 已经统一收口（有可见错误提示）。所以这里既不会产生 unhandled rejection，也不缺失败通道，加 `.catch` 只是重复兜底。 |
| 5 | src/components/ChapterList.tsx:157 | FIXED | 新增 `progressPercent`：`Number.isFinite(progress) ? Math.min(100, Math.max(0, Math.round(progress * 100))) : 0`，NaN/越界值不再渲染 `width: NaN%` 或 `300%`（注释写明数据来自 SQLite/同步合并链路）。 |
| 6 | src/components/ChapterList.tsx:165 | FIXED | 魔法数提取为 `BOOKMARK_PREVIEW_LIMIT = 8`；头部仍显示总数（语义正确），列表改为渲染 `shownBookmarks`，超过上限时补一个「显示全部书签 / 收起书签」`aria-expanded` 开关，用户不再以为书签丢失（新增 2 条 en 词条）。 |
| 7 | src/components/ChapterTrashDialog.tsx:134 | FIXED | 列表条件改为 `!loading && chapters.length > 0`，加载期间只显示「正在加载…」，不再和上一轮的过期章节行同屏；底部「N 个章节」计数与「清空回收站」按钮同样加了 `loading` 闸门（按钮 `disabled={loading \|\| chapters.length === 0 \|\| busy}`），避免按过期数量操作。 |
| 8 | src/components/ChatPanel.tsx:51 | FIXED | 新增模块级类型守卫 `isValidTurn()`：校验 `role` 只能是 user/assistant、`content` 必须是 string、`citations` 若存在必须是 `{ quote: string; verified: boolean }[]`；读取存档改为 `Array.isArray(parsed.turns) ? parsed.turns.filter(isValidTurn) : []`，并把 `parsed.turns` 的类型从 `Turn[]` 改成 `unknown`（否则断言会掩盖校验）。旧存档/被污染的 artifact 最多少显示几行，不会渲染期抛错白屏。 |
| 9 | src/components/ChatPanel.tsx:82 | FIXED | 自动滚动依赖补 `streamingAnswer`（`[turns, busy, streamingAnswer]`）：流式输出时消息高度持续增长，原来只跟 turns/busy 滚，视口停在前几行。这里按报告给的方案直接加依赖（消息节点数量有限，未额外上 rAF 节流）。 |
| 10 | src/components/ChatPanel.tsx:101 | SKIPPED | 报告里的写法已不存在：`switchMode` 现在刻意不写档（注释「故意不立刻用空对话覆盖存档」），唯一的写库入口 `saveTurns()` 已是 `void task.catch((err) => { setArtifactId(null); setError(`${t('对话保存失败')}：${messageOf(err)}`) })` —— 失败可见、且会把失效的 artifactId 清掉。复核确认无静默丢弃。 |
| 11 | src/components/CitationDialog.tsx:107 | FIXED | 年份输入改为 `event.target.value.replace(/\D/g, '').slice(0, 4)` + `maxLength={4}`：只留数字、最多 4 位，粘贴非法内容（含 `}`/换行/超长串）也落不进 `meta.year`，导出的 BibTeX `PY  - ` / RIS `PY` 不再是任意字符串。 |
| 12 | src/components/CompareModelDialog.tsx:78 | FIXED | `<label>` 改 `htmlFor={fieldId}`、`<input>` 补 `id={fieldId}`，两者由 `useId()` 生成（同页多实例不冲突）；`datalist` 的硬编码 `id="compare-model-options"` 一并换成 `useId()`，`list` 属性同步。点标签现在能聚焦输入框，读屏也能读出字段名。 |
| 13 | src/components/ConfirmDialog.tsx:104 | FIXED | 遮罩 `onMouseDown` 加 `event.button === 0` 判定：右键/中键落在遮罩上不再替用户「取消」，破坏性弹窗的勾选值也不会因此丢失。`danger` 时彻底禁用遮罩关闭属产品口径变更（Esc 与按钮仍在），本轮不动。 |
| 14 | src/components/ContentView.tsx:297 | FIXED | `copy` / `exportItem` / `openVersionDiff` 统一接入 `busy`：进入先 `if (busy !== null) return`，按 `copy:/export:/diff:<id>` 置位、`finally` 清理；三个按钮补 `disabled={busy !== null}` 与「复制中…/导出中…/读取中…」文案（词条已存在）。`openVersionDiff` 另加 `diffRequestRef` 请求序号，只接受最新一次结果，先发的旧请求回来不会把弹窗内容换成别的条目。 |
| 15 | src/components/DeepParseOverlay.tsx:53 | FIXED | 计时 effect 依赖补 `startedAt`（`[open, startedAt]`），新任务（`open` 仍为 true）时计时器立刻对齐新起点；顺手去掉 `!open` 分支里那次无意义 `setNow`（组件此时已 `return null`，只是多一帧渲染）。`cancelling`/`cancelError` 的复位上一轮已由 `[open, startedAt]` 那个 effect 负责，本轮复核确认无残留。 |
| 16 | src/components/DeepParseOverlay.tsx:59 | FIXED（局部） | `percent` 改为 `Math.min(100, Math.max(0, Math.round(...)))`：上游把 `done` 报成负数时不再产出 `width: -5%`（非法值被丢弃、进度条空白）。**按 bookId 过滤别人的进度事件这一半未做**：`deepParse` 状态与 `bridge.onDoclingProgress` 订阅都在 `src/App.tsx:151/442`，给组件加 `bookId` prop 却没人传就是半成品——见 NEEDS-DECISION。 |
| 17 | src/components/ErrorBoundary.tsx:42 | FIXED | 新增 `COPIED_FEEDBACK_MS = 2000` 与 `setCopyResult()`：成功后 2s 复位（重复点击先 `clearTimeout`），失败态照旧保留；`copiedTimer` 存成实例字段并在新增的 `componentWillUnmount` 里清理，不再对已卸载组件 setState。 |
| 18 | src/components/FormatPanel.tsx:68 | FIXED | `onStyleChangeRef.current = onStyleChange` 从渲染体挪进无依赖 `useEffect`（每次渲染后同步），符合「不要在渲染期间写 ref」；防抖提交与卸载清理都在 effect 之后执行，读到的仍是最新回调。 |
| 19 | src/components/FormatPanel.tsx:106 | FIXED | 滚动 effect 先判断 `scrollHeight - scrollTop - clientHeight < MESSAGES_STICK_THRESHOLD_PX`（新增具名常量 80），只有用户本来就贴着底部才跟随，向上翻看历史时不再被流式新消息强行拉回底部。 |
| 20 | src/components/ImportDialog.tsx:446 | FIXED | 新增 `cancelDeepParse()`（`setError(null)` + `await bridge.cancelBookImport()`，失败走本文件统一的 `setError` 通道），按钮改为 `onClick={() => void cancelDeepParse()}`；IPC reject 不再是被丢弃的未处理拒绝，用户也能看到失败提示。 |
## 补充说明

- **#16（DeepParseOverlay 进度按 bookId 过滤后半）** 需要 `src/App.tsx` 传 `bookId` prop，超出本线边界：只加 prop 没人传就是半成品，故标 `NEEDS-DECISION`，等 App.tsx 一并调整。
- 本波判定合计：17 FIXED（含 1 局部）+ 3 SKIPPED（#2/#4/#10 复核后不成立，证据见各行）。

## 第 2 波（21–37）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 21 | — | FIXED | ImportDialog 的 ocrJobs.find 提成变量复用，去掉 5 处非空断言；保留 !=done 谓词（ocr:resume 不按状态过滤，排除 error/cancelled 会删掉真实恢复路径）。 |
| 22 | — | FIXED | ImportDialog 新增 uniqueOpdsEntries 按 url 去重，三处加载应用；整页重复时保持返回引用不变。 |
| 23 | — | FIXED | KnowledgeMap 的 bookFilter 不在选项里时重置，不再出现空筛选。 |
| 24 | — | FIXED | KnowledgeMap 的 dimmed 从互斥早退改写为三个失败条件取或，搜索高亮可与书籍筛选叠加。 |
| 25 | — | FIXED | KnowledgeMap 的 focusFirstMatch 对空 query 早退并给「没有匹配的节点」提示。 |
| 26 | — | FIXED | KnowledgeMap 的计数文案改 countUnit(count, 复数, 单数)，覆盖 SVG 标签/头部/提示/详情四处。 |
| 28 | — | FIXED | LabMergeConcepts 的重新分析按稳定 groupKey 合并 names，不再清掉用户手改的标准名；同时 setDone(null)。 |
| 29 | — | FIXED | LabPdfPage 切书/切页时清 error，陈旧提示不再常驻。 |
| 30 | — | FIXED | LabPdfPage 新增 parsePageNumber（Number.isInteger 且 >=1），三处入口共用。 |
| 31 | — | FIXED | LabQuiz 的占位符替换从 replace 改成 split/join，外部标题里的 $& / $1 不再被当替换串。 |
| 32 | — | FIXED | LabRelationGraph 的 Esc 处理新增 defaultPrevented 与输入控件判定，避免抢焦点。 |
| 33 | — | FIXED | LabRelationGraph 的 LCG 种子先收敛到 32 位再乘，避免大数精度丢失导致布局抖动。 |
| 34 | — | DEFERRED | kindLabel 别名的处理未做（本波到步数上限）。 |
| 35 | — | DEFERRED | generate() 里的 setPhase(nodes) 复位未做。 |
| 36 | — | DEFERRED | 边 key 改下标式 id 未做。 |
| 37 | — | DEFERRED | LabView 的 bookIds[0] 回退未做。 |

12 FIXED + 4 DEFERRED（都是小改动，本波到步数上限未落）。
#26 引入的 4 个新文案由 hooks 线同批补进 en.json（countUnit 单复数约定），我在收尾时确认 i18n 用例已绿。


## 第 3 波（补做 34–37 + 38 起，配额 20 条）

> 本波先补第 2 波欠下的 4 条 DEFERRED（#34/#35/#36/#37），再从 #38 续做，共 20 条。
> 改动边界：`src/components/`、`src/stories/`、`src/lib/locales/`。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 34 | src/components/LabRelationGraph.tsx:662→789 | FIXED | 两点分别处理：①`kindLabel` 别名在代码里已不存在（`grep kindLabel` 无命中，导出里直接用 `NODE_LABEL`），复核为已修；②markdown 组装确实在 `try` 之外，而调用侧是 `onClick={() => void exportGraph()}`，`graph.nodes/edges` 缺字段时 `map` 抛出即未捕获 rejection、界面无提示。已把整段组装移入 `try`（`saveMarkdown` 仍在同一 try 内），失败走本组件统一的 `setError`。 |
| 35 | src/components/LabRelationGraph.tsx:746→886 | FIXED | `generate()` 在 `setBusy/setError/setNotice` 之后补 `setPhase('nodes')`：上一次生成停在 `edges` 时，新一次点击到后端推第一个进度事件之间，横幅不会再错显「人物名单已完成，正在整理关系边…」。 |
| 36 | src/components/LabRelationGraph.tsx:938→1079 | FIXED | `selectedRelations` 改为从 `edgeEntries` 派生并带上 `relationEdgeId(edge, index)` 生成的唯一 id（原先是 `graph.edges` 直接 map），列表 `key` 由 `${source}-${target}-${label}` 改为该 id：同一对节点之间的两条同名关系不再产生重复 key。 |
| 37 | src/components/LabView.tsx:244 | FIXED | 新增局部 `fallbackBookId = (item.books === 'multi' ? bookIds[0] : bookId) ?? ''`，`onSave` 改为 `targetBookId \|\| fallbackBookId`：多书工具（跨书综述/阅读路径）报告不再落到单书下拉的默认书（`bookId` 进页面就默认「第一本有章节的书」），`books[0]?.id \|\| ''` 这层与 `saveLabReport` 重复的兜底也一并删掉，空串交给 hook 里唯一的兜底逻辑。 |
| 38 | src/components/Library.tsx:64 | FIXED | 无 `IntersectionObserver` 的降级分支补 `return () => { cancelled = true }`：封面 IPC 回来前卸载（切筛选/删书）不再对已卸载组件 `setSrc`。 |
| 39 | src/components/Library.tsx:128 | FIXED | 「今天」提为 state `todayKey` + 每分钟对一次 `readingPlanDateKey()` 的 effect（同一天不换新值、不触发渲染），`todayPlans` 依赖加 `todayKey`：常驻应用跨午夜后「今日阅读计划」不会再按昨天的 dateKey 计算、`find(item => item.date === today)` 也能命中当天。 |
| 40 | src/components/Library.tsx:324 | FIXED | 状态 chip 补 `['archived', t('已归档')]`（词条已存在，卡片状态下拉共用）：归档书有了自己的入口，各 chip 计数之和与「全部」一致；加载骨架的 chip 占位同步从 4 改 5。 |
| 41 | src/components/Library.tsx:371 | FIXED | `chars` 改为按剩余章节占比折算 `Math.round(day.chars * remaining.length / max(1, day.chapterIds.length))`，与同一行的「N 节」同源，不再出现「2 节 · 约 40 分钟」这种拿当天总量算剩余节数的矛盾估算（文案本来就有「约」，属估算）。 |
| 42 | — | FIXED | 新增 preCodeElement() 归一化 pre 子节点数组，mermaidSource 与 pre 分支共用，mermaid 块不再静默降级。 |
| 43 | — | FIXED | 新增 useThemeClass()（MutationObserver 订阅 html class），主题切换后 mermaid SVG 按新配色重渲。 |
| 44 | — | FIXED | placeholder 的 ?? 改 ||，与作者字段口径一致。 |
| 45 | — | FIXED | demo 改写无变化时给「演示内容没有产生有效改写…」提示（新词条）。 |
| 46 | — | SKIPPED | 复核：模块级 t() 已移除，KIND_LABEL 只存中文、渲染处翻一次，报告前提不成立。 |
| 47 | — | FIXED | purge/empty 先占 busy 再 await confirmDialog，取消由 finally 释放，确认框期间不可重入。 |
| 48 | — | FIXED | 空态加 && !error，错误行补「重试」（reloadKey 驱动重拉）。 |
| 49 | — | FIXED | 校验提示改走 setNotice，并在筛选/翻页/进出多选时清掉 notice 与 error。 |
| 50 | — | FIXED | degradedSummary 拼接 step.message，失败原因可见。 |
| 51 | — | FIXED | claims/questions/omittedItems 的 key 由内容派生，避免流式串内容。 |
| 53 | — | FIXED | 新增 savingAsNote 在途标记（按钮 disabled + 保存中…），notice 换标注清空 + 4s 自动消失。 |

第 3 波合计 18 条改动（含补做的 34–37），1 条复核 SKIPPED（#46）。
收尾由我补跑：pnpm typecheck 通过、331 用例 330 通过 0 失败。


## 第 4 波（52 / 54–58 / 60–64 补记，11 条）

> 上一波改动已落盘并通过 `pnpm typecheck` 与 `pnpm test`（331 用例 / 330 通过），但日志漏写，本波先补记再续做。
> 改动边界：`src/components/`、`src/stories/`、`src/lib/locales/`。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 52 | src/components/OnboardingDialog.tsx:78→96 | FIXED | `catch` 不再把 `err.message` 直接塞进界面：`console.error('[onboarding] 导入示例书失败', messageOf(err))` 留原始错误，界面只显示本地化整句「示例书导入失败，请重试。」（新增 en 词条）。示例书导入要过 IPC → SQLite，原文案常带库文件绝对路径与 `SQLITE_*` 错误码。 |
| 54 | src/components/PublishDialog.tsx:53→65 | FIXED | `useMemo(() => todayStamp(), [open])` 改为 `useState(() => todayStamp())`，并在 `open` false→true 的 reset effect 里补 `setDate(todayStamp())`。工厂函数本来就没用到 `open`（拿依赖数组当「变化时重算」用，属 exhaustive-deps 违规且误导读者）；跨零点长时间停在对话框里时，导出日期与封面上的日期现在也会跟着变成当天。 |
| 55 | src/components/PublishDialog.tsx:117→172 | FIXED | `SaveFileResult.path` 是可空的，改为三分支：`!saved.saved` →「已取消导出」（用户在保存面板取消不再静默），`saved.path` →「发布包已导出到 <path>」，`saved` 但无 `path` →「发布包已导出，请在下载目录查看。」。新增 1 条 en 词条，「已取消导出」复用已有词条。 |
| 56 | src/components/Reader.tsx:552→673 | FIXED | `displayChars` 改为与渲染同序取值（`translatedHtml` → 剥标签字数，`translatedText` → 去空白长度，都没有才回落 `chapter.chars`），并包进 `useMemo`；新增 `htmlCharCount()`，用 DOMParser 去掉 script/style 后取 textContent 压缩空白的长度，与主进程 `htmlToText(html).length` 同口径，解析失败回落正则剥标签。原先「有格式化译文而 `translatedText` 为空」时头部字数/预计分钟仍是原文数据，与正文不符。 |
| 57 | src/components/Reader.tsx:807→943 | FIXED | 新增 `unregister()`：三个 highlight 名字逐个 `try { css.highlights.delete(name) } catch {}`，注册前清理与卸载 cleanup 共用这一个函数（原来写了两份）。首次进入该 effect 时三个名字都还没注册，`delete` 一旦抛错整个 effect 中断、标注高亮全失效。 |
| 58 | src/components/Reader.tsx:944→1138 | FIXED | 浮栏 x 定位改成「先算可用半宽、再夹中心点」：`halfWidth = min(TOOLBAR_HALF_WIDTH, max(0, innerWidth/2 - TOOLBAR_EDGE_PADDING))`、`x = min(max(center, halfWidth), max(halfWidth, innerWidth - halfWidth))`。原来 `min(innerWidth - 500, max(500, center))` 在窗口窄于 1000px 时上限小于下限、会返回负数把浮栏推出屏幕（分屏阅读必现）；`500`/`60` 两个布局魔法数一并提成 `TOOLBAR_HALF_WIDTH`/`TOOLBAR_TOP_PADDING`/`TOOLBAR_EDGE_PADDING`。 |
| 60 | src/components/ReadingPlanDialog.tsx:127→130 | FIXED | 「已完成」改为与「总章节」在同一集合求交集：新增 `planChapterIds`（非隐藏且 `chars > 0`，与 `buildReadingPlan` 的排期口径一致），`doneChapters` 由 `done.size` 改为按 `planChapterIds` 计数，并去掉 `Math.min(100, …)` 这层掩盖。`plan.done` 是历史累积的章节 id，含已隐藏/已删除章节，原来会出现「已完成 12 / 总章节 10」。 |
| 61 | src/components/ReadingSummaryDialog.tsx:92→179 | FIXED | 复制反馈的定时器落进 `copiedTimerRef`：点击时先 `clearTimeout` 再设新的，组件卸载的 cleanup 里清掉并把 ref 滞空；`1600` 提为 `COPIED_FEEDBACK_MS`。原来 id 既没存也没清，卸载后照样 `setCopied(false)`，连点两次时旧定时器还会提前把新徽标重置掉。 |
| 62 | src/components/ReadingSummaryDialog.tsx:140→89 | FIXED | `load()` 开头补 `setSummary(null)`：重新生成期间不再挂着上一份小结，新一次生成失败时用户既不会把旧内容当成新结果，也不会顺手点「存为笔记」存错。 |
| 63 | src/components/RenameDialog.tsx:23→35 | FIXED | 新增 `wasOpenRef`，只在 `open` false→true 那一次重置 `draft`/`secondaryDraft`/`error`/`saving`，`open` 变 false 时把 ref 复位。原依赖是 `[open, value, secondaryValue]`，props 引用一变就无条件覆盖草稿（书名被同步/AI 回填时必现），`setSaving(false)` 还会与 `submit()` 的异步流程打架。 |
| 64 | src/components/RenameDialog.tsx:74→135 | FIXED | 两个 `<label>` 补 `htmlFor`、对应 `<input>` 补 `id`，由 `useId()` 生成（同页多实例不冲突），去掉重复写一份的 `aria-label`。原先是兄弟节点无关联，点标签无法聚焦输入框、读屏也读不到字段名。 |

第 4 波合计 11 FIXED、0 SKIPPED（#52 / #54–#58 / #60–#64），en.json 新增 2 条词条（#52、#55）。
收尾核验：`pnpm typecheck` 通过、`pnpm test` 331 用例 330 通过 0 失败（基线不变）。

## 第 5 波（27 / 59 / 65–80，队列收尾）

> 队列剩余项：#27、#59、#65–#80。#28–#51、#53 已在第 2/3 波处理并记账，#52/#54–#58/#60–#64 在第 4 波。
> 改动边界：`src/components/`、`src/lib/locales/`（本波未动 `src/stories/`）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 27 | src/components/LabDuplicateCards.tsx:101 | SKIPPED | 复核后不成立：`cancelLab()` 已是 `void bridge.cancelLab().catch((err) => …)`（:205），存档 hydrate 的 `.catch` 也已带 `setError(\`${t('加载已保存的重复卡片失败')}：…\`)` 并把 `hydrated` 置真，两条失败通道都有可见反馈，没有 unhandled rejection。 |
| 59 | src/components/ReaderSelectionToolbar.tsx:101 | SKIPPED | 复核后已修：`close()`（`removeAllRanges()` + `onDismiss()`）已是唯一关闭路径，第 238 号改动把 9 个按钮收成动作表 `actions`，渲染处统一 `action.run(); close()`，「分享」不再只调 `onDismiss()`，遗留选区问题不存在。 |
| 65 | src/components/Select.tsx:106 | FIXED | effect 依赖补 `disabled`，并在开头 `if (disabled) { closeMenu(); return }`：调用方在弹层打开期间禁用该 Select 时弹层立刻收起。弹层走 portal 挂在 body 上，触发器上的 `disabled` 拦不住它，原来选项仍可点、`onChange` 照旧触发。三处重复的 Escape 逻辑（document / 搜索框 / 选项）收成 `useCallback` 的 `closeMenu(focusTrigger)`：键盘关闭顺带把焦点还回触发器，鼠标点外部关闭时不抢焦点。 |
| 66 | src/components/SentenceCheck.tsx:64→135 | FIXED | `splitSentences` 先做结构归一化再分句：围栏代码块（``` / ~~~）整块跳过，表格行与分隔线（`---`/`***`/`___`）跳过，引用前缀（含 `>>` 嵌套）与列表标记（`- * + 1. 1)`）只去标记留内容；新增 `stripInlineMarkdown()` 剥行内标记（图片/链接/`` `code` ``/`**粗**`/`*斜*`/`~~删除~~`），刻意不碰 `_下划线_`（`snake_case` 比下划线斜体常见，开了会吃掉标识符）。正则全部提成具名常量。用一组混合文档实测：代码块/表格/分隔线不再出现，`**重点**：…` → `重点：…`，`[链接](url)` → `链接`。 |
| 67 | src/components/SettingsDialog.tsx:1044→1075 | FIXED | Readwise Token 那一行补 `settings-advanced`：`.settings-body:not(.show-advanced) .settings-advanced` 才会隐藏（`src/styles/220-code-verify.css:647`），所以收起高级设置后它不再常驻，与上方「TTS、Readwise、价格、备份和应用锁默认收起」的提示一致。 |
| 68 | src/components/SettingsDialog.tsx:1213→156 | FIXED | 新增 `openPath(run)` 统一入口 + `pathError` state：`openBackupsDir`/`openDataDir`/`openSyncFolder`/`openRelease`（两处）5 个调用点全部改走它，失败时 `console.error` 留原始错误、界面显示本地化整句「打开失败，请确认路径或链接是否有效。」。提示渲染在正文末尾（这几个按钮分散在备份/同步/更新/页脚，统一位置才看得到），`role="alert"`。`openRelease` 被主进程 URL 白名单拦下时不再是无反馈的空点击。 |
| 69 | src/components/ShareDialog.tsx:315→587 | SKIPPED | 报告前提已不成立：`TEMPLATE_OPTIONS` 现在只存中文原文（第 150 号改动把模块级 `t()` 去掉了），`t(option.label)` 是渲染期的**唯一一次**翻译，不是「拿已翻译文案当 key 再查一遍」；对应词条（金句卡/知识卡/读薄卡/里程碑）在 en.json 里齐备。 |
| 70 | src/components/SplitBookDialog.tsx:21→19 | FIXED | 选项改为「过滤隐藏章节 + 按可见位置编号」：`selectable = chapters.filter(!hidden)`，`label` 用 `index + 1`（即该章在可见列表里的位置，与 `ChapterList` 的 `visible.forEach((chapter, index) => index + 1)` 完全一致；没有用 `chapter.idx`，那是含隐藏章节的全量序号，用了反而错位）。只排除**全书第一段**（主进程 `books:split` 按全量章节校验 `splitIndex > 0`，第一段是隐藏封面时可见的第一章仍是合法拆分点）。原来 `chapters.slice(1)` 不筛隐藏：封面/目录/广告混进下拉并占编号，用户按目录里的「02」会选到另一章，甚至能拆出一本只有封面的书。 |
| 71 | src/components/SplitBookDialog.tsx:83→110 | FIXED | 提交期间（`busy`）书名 `<input>` 与章节 `Select` 都 `disabled`：请求参数在点击「拆分成两本」时已捕获，还能继续改书名只会被静默丢弃，却让人以为改后生效。 |
| 72 | src/components/StatsView.tsx:30 | FIXED | `formatTokens` 补 `Number.isFinite` 闸门，非有限值直接返回占位符 `—`：token 数来自 `bridge.getAiUsage`（IPC → DB），字段缺失时 `Math.round(NaN)` → `NaN`、`toLocaleString()` 会渲染出字面量 “NaN”。口径与同文件 `formatCost` 一致。 |
| 73 | src/components/StatsView.tsx:393→526 | FIXED | 热力图范围提成 `HEATMAP_RANGES: ReadonlyArray<{ days: number; label: string }>`，删掉 `setHeatmapDays(days as number)` 断言：原来的 `[[90, t('90 天')], …]` 被 TS 推断成 `(string \| number)[][]`，元素顺序调换也发现不了。`label` 存中文原文、渲染处 `t(range.label)`，不在模块作用域调 `t()`（否则切语言后按钮文案冻结）。 |
| 74 | src/components/TaskCenter.tsx:143→217 | FIXED | 失败章节 key 改为 `${failure.chapterId}-${index}`：`failures` 按章节累积，重试后同一章节再次失败会被追加入列表，单用 `chapterId` 会产生重复 key（React 复用错行、移除后留残留）。 |
| 75 | src/components/TaskCenter.tsx:152→230 | FIXED | 进度宽度改用 `clampProgressPercent()`：`Math.min(100, Math.max(MIN_PROGRESS_PERCENT, percent))`，`percent` 非有限时回落到最小可见宽度。原来只有下限 `Math.max(4, percent)`，上游 `done > total`（重试把总数改小、旧存档 NaN）会算出 `width: 130%` 直接溢出 `.progress-track`；`4` 提成具名常量 `MIN_PROGRESS_PERCENT` 并注明意图。 |
| 76 | src/components/TextDiffDialog.tsx:73→72 | FIXED | 新增 `noChange = stats.added === 0 && stats.removed === 0`：无增删行时「应用改写」`disabled`，页脚提示换成「内容没有变化，无需应用改写。」，不再让调用方执行一次无意义写回（`bridge.applyCodeFix`）。`blocks.length === 0`（两边都是空串）时正文区渲染 `.version-diff-empty` 空态「没有可显示的差异。」，不再整片空白。顺带把本文件遮罩的 `onMouseDown={onClose}` 改成与 #77 同一口径（左键 + 落点就是遮罩本身），同类缺陷一处不漏。 |
| 77 | src/components/VersionDiffDialog.tsx:34→55 | FIXED | 遮罩关闭改为 `if (event.button === 0 && event.target === event.currentTarget) onClose()`：原来对右键/中键同样触发（浏览器右键也派发 `mousedown`），用户想在遮罩上右键复制差异文本会直接关掉；从正文拖选、按下落在遮罩上时也会误关。与第 1 波 #13（ConfirmDialog）同一口径。 |
| 78 | src/components/XhsCarouselDialog.tsx:205→323 | FIXED | AI 起标题失败从 `setNotice(...)` 改为 `setActionError(...)`：`notice` 渲染成 `inline-notice`（`aria-live="polite"` 的 status），错误被降级成普通提示、读屏不按错误播报；用 `actionError` 而不是 `error` —— 后者是「读不到笔记」的前置错误，会连坐清空已排好的 previews。同时把提示词上下文魔法数提成 `TITLE_CONTEXT_MAX_NOTES = 14` / `TITLE_CONTEXT_MAX_CHARS = 9_000` 并注明是提示词预算。 |
| 79 | src/components/XhsCarouselDialog.tsx:300→428 | FIXED | 保存结果按四种情况分别反馈：`!saved` → 「已取消保存。」（用户在系统目录框取消本来完全静默）；`count < images.length` → 「已保存 N/M 张，其余保存失败，请重试。」（部分失败不再按成功文案报）；`path` 为空（`SaveImagesResult.path: string \| null`）→ 「已保存 N 张，请在下载目录查看。」，不再拼出「张到 null」。 |
| 80 | src/stories/LabRelationGraph.stories.tsx:133 | SKIPPED | 复核后已修：`const previous = window.api` 在这份 story 里已不存在，打桩/还原统一由 `src/stories/api-stub.ts` 的 `useApiMock` 负责，还原守卫是 `if (window.api === installedRef.current) window.api = previous`（多 story 并存时不会把别人的 stub 换掉）。`grep -rn "window.api" src/stories/` 只剩注释与 `api-stub.ts` 自身的实现。 |

第 5 波合计 14 FIXED、4 SKIPPED（#27/#59/#69/#80 复核后前提不成立或已修），en.json 新增 6 条词条。
收尾真跑：`pnpm typecheck` 通过；`pnpm test` = 331 用例 / 330 通过 / 1 skipped / 0 失败（与基线一致）。

## 全队列收尾

| 波次 | 覆盖条目 | 结果 |
| --- | --- | --- |
| 第 1 波 | 1–20 | 17 FIXED（含 1 局部）+ 3 SKIPPED |
| 第 2 波 | 21–37 | 12 FIXED + 4 DEFERRED（第 3 波补做） |
| 第 3 波 | 34–37 补做、38–53 | 18 条改动 + 1 SKIPPED（#46）；#27 留到第 5 波 |
| 第 4 波 | 52、54–58、60–64 | 11 FIXED |
| 第 5 波 | 27、59、65–80 | 14 FIXED + 4 SKIPPED |

80 条全部有终态，无 DEFERRED、无 NEEDS-DECISION 遗留（#16 的后半仍在 NEEDS-DECISION：需要 `src/App.tsx` 传 `bookId`，超出本线边界）。
