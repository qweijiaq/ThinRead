# 修复记录：components（52 条）

> 状态：本轮完成。1–41、43–52 共 51 条 FIXED，42 为 NEEDS-DECISION（安全项，需拍板净化层），0 条 SKIPPED。
> 每处改动后都跑过 `pnpm typecheck`；收尾跑 `pnpm typecheck` + `pnpm test`。
> 判定口径：FIXED = 代码已改且 `pnpm typecheck` 绿；SKIPPED = 复核后不改（附理由）；NEEDS-DECISION = 需要产品/架构拍板，本轮不动代码。

| 序号 | 文件:行 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | src/components/ChatPanel.tsx:40 | FIXED | 切章 effect 进入即 `setArtifactId(null)` 并复位 busy/streamingAnswer，杜绝把新章节对话写进上一章 artifact。 |
| 2 | src/components/ContentView.tsx:232 | FIXED | 清空前用 `listContentPage({status:'deleted',limit:1})` 取全库真实条数，文案明确「会清空全库回收站」，完成后 `refresh()` 重新拉取。 |
| 3 | src/components/FeynmanPanel.tsx:29 | FIXED | 换章即时 `setArtifactId(null)` + 复位 busy/streamingFeedback，hydration 失败或旧格式也落回 null。 |
| 4 | src/components/LabChat.tsx:50 | FIXED | effect 进入即清 turns/artifactId/busy/error；`setArtifactId` 移出 try，补 `.catch` 暴露加载失败，并加 `sessionRef` 守卫。 |
| 5 | src/components/LabMergeConcepts.tsx:82 | FIXED | 分组改用 `groupKey()`（tags 排序拼接）作稳定身份，names/merging/key 全部按 key 索引，旧下标 names 做一次迁移。 |
| 6 | src/components/AppLockScreen.tsx:19 | FIXED | 失败次数与冷却截止时间戳持久化到 localStorage，冷却按时间戳 + 每秒定时器重算，重载渲染进程不再归零。 |
| 7 | src/components/BookCompose.tsx:164 | FIXED | `dirty`/`editing` 为真时不用库里版本覆盖编辑器，只刷新历史并给出「没有自动覆盖」提示。 |
| 8 | src/components/BookCompose.tsx:309 | FIXED | 补 `onBookFormatProgress` / `onBookFormatDone` 订阅（按 bookId 过滤）并在 cleanup 解绑，排版完成后不再永久卡在「排版中」。 |
| 9 | src/components/BookTrashDialog.tsx:93 | FIXED | 确认后先重新 `listTrashedBooks()` 比对 id 快照，集合已变则刷新列表并要求重新确认。 |
| 10 | src/components/ChatPanel.tsx:133 | FIXED | `finally` 只在 `session === sessionRef.current` 时清 streamingAnswer/busy，旧请求不再提前解禁新请求。 |
| 11 | src/components/ConfirmDialog.tsx:69 | FIXED | 引入 `pendingRef` + 统一 `open()`：新请求先用 false 结束旧 Promise，避免调用方 `await` 永久挂起。 |
| 12 | src/components/ContentView.tsx:125 | FIXED | `current === initialItemId` 时保留选中态，不再回落到列表第一条。 |
| 13 | src/components/FeynmanPanel.tsx:41 | FIXED | 回灌前用 `editedRef` 判断用户是否已输入；`toFeynmanResult()` 做运行时收窄，残缺 result / `null` 不再炸渲染。 |
| 14 | src/components/FeynmanPanel.tsx:160 | FIXED | 「清空」保留 `artifactId`（更新本章那条记录），不再凭空新建空 artifact 留下孤儿。 |
| 15 | src/components/FormatPanel.tsx:71 | FIXED | 只记录真正改动的字段（`pendingPatch`），外部 style 变化与待提交字段合并而非整份快照回写。 |
| 16 | src/components/FormatPanel.tsx:88 | FIXED | 卸载/停止输入时先 `commitPending()` flush 防抖中的修改，不再丢最后一次编辑。 |
| 17 | src/components/ImportDialog.tsx:131 | FIXED | `parsePageInput()` 区分「留空(null)」与「非法(undefined)」，非法页码报错，且只在有值时才传 startPage/endPage。 |
| 18 | src/components/LabChat.tsx:75 | FIXED | `clearChat` 递增 sessionRef、busy 时 `cancelLab()`、清空 turnsRef，流式回答不再把旧对话写回。 |
| 19 | src/components/LabChat.tsx:125 | FIXED | 用 `sessionRef`/`turnsRef` 守卫：返回后校验会话未变，再基于最新 turns 追加 assistant 消息。 |
| 20 | src/components/LabDuplicateCards.tsx:45 | FIXED | 首次只回灌不写回（`savedSnapshotRef`），仅在内容变化时保存，写盘失败可见；`TOOL` 抽成常量。 |
| 21 | src/components/LabDuplicateCards.tsx:79 | FIXED | 合并按 `pairKey()` 身份删除配对、`merging` 用 key，不再用下标做位置删除。 |
| 22 | src/components/LabMergeConcepts.tsx:70 | FIXED | 等 `hydrated` 之后再用 `startedRef` 跑一次首次分析，`load` 内加 `aliveRef` 取消保护。 |
| 23 | src/components/LabMergeConcepts.tsx:129 | FIXED | 合并全局串行：`merging !== null || loading` 直接 return，所有卡片按钮一并禁用。 |
| 24 | src/components/LabQuiz.tsx:118 | FIXED | 先 `await generateQuiz` 成功后才清空作答/批改/artifactId；失败时旧题目与作答都保留。 |
| 25 | src/components/LabQuiz.tsx:124 | FIXED | `chapterIdRef` 记录请求 scope，await 回来 scope 不一致即丢弃，避免跨章节污染。 |
| 26 | src/components/LabRelationGraph.tsx:84 | FIXED | ROLE/NODE/EDGE_KIND 三张表只存中文原文 key，一律渲染时 `t()`，消除双重翻译与中英混排。 |
| 27 | src/components/LabRelationGraph.tsx:378 | FIXED | `simLinks` 移进 attempt 循环内每轮重建，d3-force 原地改写不再污染后续布局。 |
| 28 | src/components/LabReport.tsx:122 | FIXED | 用 `scopeKeyRef` + `runIdRef` 的 `stale()` 守卫每个 await 后的落状态，scope 变化时解 busy。 |
| 29 | src/components/LabView.tsx:31 | FIXED | `visited` 初始包含 `initialToolId`，并加 `toolId` 同步兜底 effect，工具面板不再空白。 |
| 30 | src/components/ListenPanel.tsx:350 | FIXED | `toggle()` 改为「任一引擎可用」判断（系统语音可播），错误文案按实际可用引擎区分。 |
| 31 | src/components/Markdown.tsx:72 | FIXED | 新增 `safeDecode()` 兜底 `URIError`，并提取 `WIKI_LINK_PREFIX` 常量消掉重复字面量。 |
| 32 | src/components/Markdown.tsx:86 | FIXED | 锚点跳转同样走 `safeDecode()`，非法 `#%zz` 不再打断整篇渲染。 |
| 33 | src/components/NoteCard.tsx:170 | FIXED | busy 时置 `pendingRef`，本次保存结束后立刻按需重跑 `persist()`，输入不再被丢弃。 |
| 34 | src/components/NoteCard.tsx:226 | FIXED | 取消/删除前先 `latestPatchRef.current = null`，并 catch 删除失败到 `saveError`。 |
| 35 | src/components/NotesPanel.tsx:376 | FIXED | `addNote()` 加 try/catch + `inline-error` 展示，新建失败不再静默。 |
| 36 | src/components/OnboardingDialog.tsx:43 | FIXED | `SAMPLE_BOOK` 固定中文常量（title 是数据匹配键），注释说明不可用 `t()`。 |
| 37 | src/components/PdfOriginalView.tsx:107 | FIXED | 翻页只清手绘草稿不清 selectedId；`selected` 回退到全书标注列表，跨页点选与未保存备注都不丢。 |
| 38 | src/components/PdfOriginalView.tsx:304 | FIXED | 键盘快捷键排除 INPUT/TEXTAREA/contentEditable，备注框输入不再触发翻页与缩放。 |
| 39 | src/components/PublishDialog.tsx:67 | FIXED | reset 时清 `cover`；引入 `coverFingerprint` 指纹 → `coverReady`/`coverStale`，封面过期时禁用导出并提示，生成失败也清空旧图。 |
| 40 | src/components/Reader.tsx:454 | FIXED | 新增 `chapterIdRef` + `applyChapterHtml(ownerId, next)`：识图/讲代码/修复/保存/撤销的结果只有在章节未切走时才写入；切走后识图循环直接 break，代码检查对话框收起，不再烧额度也不用旧正文覆盖新章节。 |
| 41 | src/components/Reader.tsx:881 | FIXED | 新增 `serializableBody()`：克隆 DOM 后剥掉 `.code-block-head`/`.reader-image-actions`/`button`、解包 `.code-block` 与 `.reader-image-wrap`、把 highlight.js 的 token span 还原为纯文本，再交给 `chapters:save-content`。主进程 `stripEditorArtifacts` 仍是第二道兜底，但渲染层不再把跟随语言的按钮文案送过 IPC。 |
| 42 | src/components/Reader.tsx:1339 | NEEDS-DECISION | 未改代码。核实：`electron/html.ts` 的 `sanitizeChapterHtml`（tag/attr allowlist）已被 epub/mobi/text-book 解析器、`ai/format.ts` 和 `chapters:save-content`(ipc.ts:974) 调用；缺的是**网页导入**（`parsers/url.ts` 返回原始 `contentHtml` → `importUrlBook` → `persistParsedBook`，全链路无净化，`db-books` 也没有）以及历史遗留行，所以 URL 书的 `chapter.html`/`translatedHtml` 会带着 `<script>`/`on*` 直接进渲染层。渲染层没有现成净化依赖（`sanitize-html` 只在 Electron 侧，渲染进程引它会打进 renderer bundle）。**方案 A 入库层**：在 `parseUrl`/`importUrlBook` 收口处调用 `sanitizeChapterHtml`（渲染层零改动、只清一次、能覆盖译文；代价是需改 electron 线文件 + 历史数据要重解析）。**方案 B 渲染层**：在 Reader 里对 `html`/`translatedHtml` 做 DOMParser+allowlist 净化或引入 DOMPurify（每次渲染都要付一遍成本、易与主进程 allowlist 漂移；引 DOMPurify 属新增依赖）。建议 A 为主 + B 只做 script/on* 的兜底。 |
| 43 | src/components/ReadingPlanDialog.tsx:170 | FIXED | 引入 `writeSeqRef`：只有最新一次写请求才允许用主进程返回的快照覆盖本地状态；失败回滚改成只撤销被勾选的那一个 `chapterId`（保留期间其它修改）。 |
| 44 | src/components/ReadingSummaryDialog.tsx:63 | FIXED | `startedRef` 换成 `loadedKeyRef = \`${chapterId}:${minutes}\``：参数变了就重新生成，参数没变则 StrictMode 的二次挂载不会重复请求（取消定时器仍在同一轮 cleanup 里清掉）。 |
| 45 | src/components/Select.tsx:97 | FIXED | 焦点初始化 effect 依赖收窄为 `[open, searchable]`，初始聚焦下标改用 `initialFocusIndexRef`（openMenu 时写入）；搜索框里按 ArrowDown 同时 `setActiveIndex(0)` 再移焦，焦点与高亮项一致，moveActive 不再被抢回搜索框。 |
| 46 | src/components/ShareDialog.tsx:105 | FIXED | 重置改由 `draftSubjectKey`（note.id / 书标题 / initialTemplate / notes 数量档位）驱动，并用 `draftBaselineRef` 记录上次自动填充的签名：同一对象下用户改过草稿就不再覆盖，换对象才重新灌入；顺手补上 hideSource/hideTags/preview 的复位。 |
| 47 | src/components/WebDavPanel.tsx:118 | FIXED | `pull()`/`remove()` 在弹确认框之前就 `setBusy(name)`（取消即释放），恢复成功后保持 busy 直到 reload，避免「整库恢复」与「推送/备份」并发。 |
| 48 | src/components/WeeklyReviewsView.tsx:28 | FIXED | 增加 `error` 状态与 `reloadTick`：失败时显示「加载周复盘失败：…」+ 重新加载按钮，「确实为空」的空态只在无错误时出现，不再把异常伪装成没有数据。 |
| 49 | src/components/XhsCarouselDialog.tsx:110 | FIXED | 拆出 `actionError`：保存/复制/覆盖检查/渲染/排版失败只做提示，`error` 只保留「读不到笔记」这类数据错误并独占 plan 的清空条件，动作失败不再把整册预览销毁、页码归零。 |
| 50 | src/components/XhsCarouselDialog.tsx:132 | FIXED | 标题/署名改为 320ms 防抖后的 `planTitle`/`planBrand` 参与排版（输入框即时回显），auto 标题不再回灌排版；`setIndex(0)` 从排版 effect 移到「换范围/换章节」的notes 加载 effect，改标题或加补漏卡时页码不再跳回第 1 页（越界仍由预览 effect 的 `Math.min` 兜住）。 |
| 51 | src/stories/ListenPanel.stories.tsx:28 | FIXED | mock 的 `getTtsStatus` 补上 `system: { available: false, voices: [] }`，Story 与 autodocs 不再在拿到状态后崩。 |
| 52 | src/stories/api-stub.ts:14 | FIXED | Proxy 按属性名分流：`on[A-Z]…` 同步返回 `() => undefined` 取消函数（对齐 `ReadingApi` 的 `on*` 签名），其余仍返回 Promise。 |
