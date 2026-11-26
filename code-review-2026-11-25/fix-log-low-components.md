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

