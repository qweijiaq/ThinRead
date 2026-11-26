# medium 待修清单处理记录：hooks-lib（1–125 / 共 213）

清单：`code-review-2026-11-25/fix-queue-medium/hooks-lib.md`
范围：`src/hooks/`、`src/lib/`、`shared/`（`electron/`、`src/components/`、`scripts/` 不动）。
配额：第一批 1–20（security 1–9、bug 10–20）；第二批 21–50（bug 21–50）+ 附加派工 A1（`src/lib/sentence-focus.ts` 的 `tabindex`）。

校验：`pnpm typecheck` 绿；`pnpm test` 310 项 / 309 通过 / 1 跳过 / 0 失败（与改动前基线完全一致）；`pnpm check:boundaries` PASSED。

当前累计判定（1–125）：FIXED 120、NEEDS-DECISION 4（#13 #58 #101 #111）、SKIPPED 1（#19）、PENDING 0。
模式归类：`snapshot-reconcile`（用主进程任务快照对账，而非相信本地状态：#14 #20 #23–#26）、`seq-guard`（请求序号/作用域守卫：#30 #43 #15 #17 #50）、`ref-latest`（ref 保存最新上下文，避免过期闭包/事件丢失：#21 #32 #33 #36 #37）、`error-funnel`（统一收口：`runSafely` / `fail` / `failRename` / `reportRendererError`：#26–#29 #33–#36 #38–#40 #43 #49）、`const-extract`（魔法数与业务口径提常量 + `NaN` 兜底：#25 #47）、`focusability`（生成端补可聚焦节点 + 事件委托：#A1）。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 1 | shared/deep-link.ts:26 | FIXED | 新增 `sanitizeId()` / `sanitizeQuote()` 与集中定义的上限常量：id 去控制字符后限长 200 字（超长整条链接判无效，截断会指向不存在的书），quote 去控制字符、折叠空格并截断到 20 000 字，与 `parseCaptureLink` 的 title/selection 截断标准对齐；`%00`/`%2F` 解出的控制字符不再进入 `app:deep-link` 后的 SQLite 与索引。 |
| 2 | shared/extensions.ts:18 | FIXED | `ExtensionManifest` 全字段 `readonly`（`capabilities: readonly ExtensionCapability[]`），`BUILTIN_EXTENSIONS` 改为 `Object.freeze` 的只读数组，并用 `defineExtension()` 逐个冻结对象与 capabilities 副本：导入方无法再 `push('network:fetch')` 或改写 `entry` 静默提权。 |
| 3 | shared/ipc-schemas.ts:125 | FIXED | `chapterUnderstandImageArgs` 第二参数改为「MIME 白名单 + base64 字符集」正则（png/jpe?g/gif/webp/avif/bmp），形态与 `electron/image-understanding.ts` 的 `dataUrlParts()` 一致；max 仍为 8M 以兼容大图，但任意 8MB 文本 / 远程 URL 在边界即被拒，付费视觉通道不再能被随便触发。 |
| 4 | src/lib/blog-export.ts:64 | FIXED | 新增 `sanitizeCoverSrc()`：只放行 `data:image/*;base64`（≤8M）、`http(s)://` 绝对地址、发布包内相对路径（`cover.png`、`assets/cover.png`）三种形态，`javascript:` / `file:` / `//host` / 超长一律丢弃封面；另加 `sanitizePublishDate()` 校验 `YYYY-MM-DD`（含 `Date.parse` 兜底），无效日期既不展示也不写进 JSON-LD `datePublished`。 |
| 5 | src/lib/blog-export.ts:99 | FIXED | 把 `og:site_name` 整条标签写回模板，只用 `t('页边 ThinRead')` 翻译站点名（经 `escapeHtml`），不再借 i18n key 传 HTML 片段；同时删掉 `src/lib/locales/en.json` 里那条字面 `\\n` 的死 key（它永远匹配不到，导致英文导出页一直显示中文站点名）。 |
| 6 | src/lib/content-events.ts:14 | FIXED | 监听端改为 `event instanceof CustomEvent` + `isContentCurrentDetail()` 运行时守卫（`tool`/`scope` 必须都是非空字符串）；伪造同名事件只能派发合法形状，数字/对象类型的 detail 不再被断言成 `ContentCurrentDetail` 流进 BookCompose / ChatPanel / FeynmanPanel 等消费者。 |
| 7 | src/lib/export.ts:52 | FIXED | 抽出 `safeFileBase()` 供 Markdown / HTML / PDF 三处导出共用：先把 C0 + DEL 控制字符换成空格（`\u0000` 不再残留）、折叠空白、按码点 `Array.from(...).slice(0, 80)` 截断（不会切出孤立代理）、最后去掉结尾的点和空格（Windows/NTFS 不会静默改名）。 |
| 8 | src/lib/mermaid-graph.ts:4 | FIXED | `escapeLabel` 改为单遍转义表：`"`/`\|`/反引号→空格（反引号不再提前闭合 `mermaidFence()` 围栏），`<`/`>`/`#`→mermaid 数字实体 `#60;`/`#62;`/`#35;`（单遍替换，生成的实体不会被二次转义）；截断改按码点，标签被清空时回退占位符 `·`；`relationGraphToMermaid` 里此前漏转义的 `node.role` 也过同一函数。 |
| 9 | src/lib/mermaid-html.ts:24 | FIXED | 新增 `sanitizeMermaidSvg()`：丢 script/foreignObject/iframe/frame/object/embed/link/meta/base/form/audio/video，剥除所有 `on*` 属性，`href`/`xlink:href`/`src` 只允许 `#`、`data:image/`、http(s)，`<style>` 含 `@import`/`expression(`/`url(javascript:)` 时整块删除；用片段模式解析以保留 `viewBox` 等 camelCase 属性。`renderSvg` 返回空串、清洗后不含 `<svg`、或父节点为空集合（`replaceWith` 会静默 no-op）时保留原代码块，不再用空 div 顶掉图表、也不再误置 `replaced`。 |
| 10 | shared/ipc-schemas.ts:80 | FIXED | `bookFormatArgs` / `bookGenerateArgs` / `bookTranslateArgs` 三处 `chapterIds` 都加 `.min(1, '至少选择一章')`（`.max(2_000)` 同时补文案）。复核确认根因成立：`electron/ipc.ts:1138` 用 `Array.isArray(options?.chapterIds)` 判定范围，`chapterIds: []` 会得到空 `Set` → `scope` 过滤成空列表 → 「整本排版/生成/翻译」跑 0 章后返回成功，用户以为任务已启动；与同文件 `chapterIdsArgs` 的 `.min(1)` 语义也对齐。测试 `tests/ipc-schemas.test.ts` 只覆盖非空数组，无既有断言依赖空数组通过。 |
| 11 | shared/schemas.ts:152 | FIXED | `readerStyleSchema` 的 `fontSize` / `lineHeight` / `paragraphSpacing` 补区间（10–40 / 1–4 / 0–4，`paragraphSpacing` 允许 0 表示无段距，与同文件已加约束的 `letterSpacing`/`fontWeight`/`maxWidth` 风格一致）。区间比 UI 滑杆（字号 15–22、行距 1.5–2.4、段距 0.4–1.8，阅读器 +/- 允许 13–28）更宽松，不会误拒正常值；但能挡住负数/0/`Infinity` 经 `formatArtifactSchema.style` → `saveBookStyle` 永久写坏某本书的阅读样式。 |
| 12 | shared/schemas.ts:184 | FIXED | `noteReportSchema` 补 `cached: z.boolean().optional()` 与 `cachedTokens: z.number().optional()`：`NoteReport` 有这两项而 schema 没声明，`z.object()` 会静默剥掉，`electron/db.ts` 撤销笔记时用剥离后的 report 覆盖 `saveNoteReport`，缓存命中与省下的 token 统计会永久丢失（与成本统计目标直接冲突）。`satisfies z.ZodType<NoteReport>` 对「缺可选字段」不报错，所以之前没在编译期暴露。 |
| 13 | shared/types.ts:977 | NEEDS-DECISION | 复核结论：**不成立的部分**——`kimi-k2.7-code` / `claude-haiku-5-5` 只出现在 `PROVIDER_PRESETS.opendesign` 与 `electron/ai/vision-model.ts` 的 opendesign 视觉列表里，而 `electron/ai/usage.ts` 的 `priceOf()` 对 `provider === 'opendesign'` 直接 `return null`（订阅制不按 token 估算），所以「这两个模型显示费用 0 而实际扣费」在 opendesign 通道不会发生。**仍然成立的部分**——①价目表键名点号/连字符不统一：表里是 `claude-haiku-5.5` / `claude-sonnet-5.5`，而 `vision-model.ts` 的 anthropic / opencode / opencode-go 预设写 `claude-haiku-5-5`，这些通道**会**计价，命中不到就按 0 计；②`glm-4-plus` 在 `PROVIDER_PRESETS.zhipu.suggestedModels` 里，智谱是计价通道且价目表没有该条目 → 费用静默按 0 计。补齐条目必须给出真实单价（人民币/百万 token），属于计费口径决策，不编造数值。改名（统一点号或连字符）会同时影响 `vision-model.ts`（electron 线）与历史 trace 里的模型字符串，需要一次性统一，不能只改 shared。 |
| 14 | src/hooks/useBookTranslation.ts:48 | FIXED | 挂载/切书时不再无条件 `setRunning(false)`，改为用 `bridge.listBackgroundTasks()` 对账：找到**整本翻译任务本身**（`translate:${bookId}`）且 `status === 'running'` 时恢复 `running` + `progress`（title/done/total 取任务快照）。复核时补了一处前一轮的错：最初只按 `kind === 'translate' && bookId === X` 过滤，但单章翻译任务（`ai-translate:<chapterId>`，`electron/ipc.ts:1352`）同样是 `kind: 'translate'` 且带同一个 `bookId`，会把「正在翻译某一章」误显示成「正在翻译全书」并使全书按钮禁用；改用整本任务固定 id `translate:${bookId}`（`electron/ipc.ts:1443`）精确匹配。读不到任务列表时保持「未运行」，用户仍可重新发起。 |
| 15 | src/hooks/useBookshelf.ts:95 | FIXED | 隐藏章节（书签/笔记跳转、整理面板打开）时 `position === -1`，原实现把 `progress` 算成 0 写回 `BookSummary`。改为「只有章节确实可见时才传 progress」：`position >= 0 && visible.length > 0 ? (position+1)/visible.length : undefined`，`undefined` 时不带该字段调用 `updateBook`（保留上一次真实进度）；顺带拆掉三层嵌套三元。`bridge.setProgress` 仍然照常持久化位置。 |
| 16 | src/hooks/useBookshelf.ts:129 | FIXED | `openBookCore` 的「没有可用章节」分支与 `refreshBook` 的同类分支都补 `setReaderMarks([])`，与 `clearBook` 一致：此前只清 `chapter`/笔记，上一本书的划线会残留在侧栏并指向不存在的章节，继续编辑/导出会作用在错位上下文。 |
| 17 | src/hooks/useBookshelf.ts:177 | FIXED | `refreshBook` 的 deps 从 `chapter?.id` 改为整个 `chapter`：函数体读的是 `chapter?.idx`，AI 排版/翻译回写导致 `idx` 变化而 `id` 不变时旧闭包会拿过期 idx 去挑「当前或之后的章节」，把阅读位置跳到错误章节。 |
| 18 | src/hooks/useCoreMode.ts:16 | FIXED | 重写为外部 store + `useSyncExternalStore`：模块级 `listeners` 集合 + `subscribe()`（额外监听 `storage` 事件，覆盖 `electron/pdf.ts` 另开窗口的场景）+ `getCoreMode()` / `setCoreMode()` 供非组件代码使用，hook 变成 `useSyncExternalStore(subscribe, read, read)` 并保留 `[value, setValue]` 返回形状。**调用方复核**：`grep -rn "useCoreMode\|getCoreMode\|setCoreMode" src electron shared tests storybook` 只有 `src/App.tsx:7/140` 一个 hook 消费点，`onToggleCoreMode={setCoreMode}` 传给 `AppLayout` 的签名仍为 `(value: boolean) => void`（未变成 updater 形式），组件侧无需改动；`read()` 作为 `getSnapshot` 每次返回布尔原始值，不会触发 `useSyncExternalStore` 的无限重渲染。 |
| 19 | src/hooks/useFormatPanel.ts:57 | SKIPPED | 复核后**判定 claim 不成立**：`electron/ipc.ts:1081` 的 `publishAiJob(...)` 在 handler 里是**同步**执行的，位置在 `await formatChapterToDb(...)`（1100 行）之前，并且发生在 handler 的第一个 `await` 之前；而渲染层的 `invoke('chapters:format')` 与 `invoke('ai:job-state')` 走同一条 IPC 管道，顺序有保证。也就是说「hook 已 `setBusy(true)` 但 `getChapterAiJobs` 仍返回 `format: null`」只可能发生在**该 hook 自己没有在飞请求**的时候（此时 `busy` 本来就应该被重置），构不成描述的那条竞态。不加 ref 守卫，避免为一个不存在的竞态引入新的状态源。 |
| 20 | src/hooks/useFormatPanel.ts:67 | FIXED | 重新接上逻辑补三处：①`status === 'done'` 时恢复 `note`（主进程 done 的 `detail` 是 `完成 · N 字`），此前只 `setBusy(false)`，切章回来既看不到结果摘要也没有撤销入口、`messages` 同样丢失；②`10 * 60 * 1000` 提为具名常量 `FORMAT_ERROR_TTL_MS` 并注释「超过该时间窗的历史错误不再展示」；③`Date.parse` 返回 `NaN` 时按「仍然展示」处理（`Number.isNaN(updatedAt) || now - updatedAt < TTL`），不再让格式异常的 `updatedAt` 静默吞掉错误。 |

## 第二批（21–50 + A1）

占位先行：本批条目先登记序号，再按根因聚类改代码（同文件/同根因一次改完），最后回填判定。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 21 | src/hooks/useFormatPanel.ts:166 | FIXED | `await confirmDialog` 之后加 `if (chapterIdRef.current !== chapterId) return`：对话框开着期间父组件可能已经切章（并调用 `resetFormatState`），继续用闭包里的旧 `chapterId` 还原会出现「当前章节面板毫无变化，另一章正文却被还原 + 弹『已还原原文』」。`chapterIdRef` 由 `useEffect` 同步，切换后不会再走旧目标。 |
| 22 | src/hooks/useFormatPanel.ts:186 | FIXED | ①撤销还原不再把 `removed` 写死 `[]`：新增 `removedRef`（当前章节「已移除内容」的镜像）与 `removedBeforeFormatRef`（发起这一轮排版前的快照），「还原原文」前取快照、撤销时原样写回，渲染层与 SQLite 不再分叉；排版撤销用的也是「发起时快照」，因此不依赖 `chapter:formatted` 事件与 invoke 返回的先后顺序。②撤销逻辑去重：抽出 `offerUndo(id, { doneText, undoneText, removed })`，`offerFormatUndo` 与「还原原文」共用同一份实现，只差文案。 |
| 23 | src/hooks/useGeneration.ts:51 | FIXED | `chapterId` 变为 null（关书/切到无章节视图）时不再直接 return，改为显式 `setGenerating(false)` / `setPartial(null)` / `setError(null)`：否则上一章的「生成中」进度条会一直挂着，用户可能在错误上下文里点取消或重试。 |
| 24 | src/hooks/useGeneration.ts:58 | FIXED | 重新接上任务时 `!job` 分支补 `setError(null)`，并让非 running 分支统一按 `job.status === 'error' && job.error && 新鲜` 决定是否回填错误——done / cancelled / interrupted 都会清空，上一章的错误文案不再残留到新章节。 |
| 25 | src/hooks/useGeneration.ts:74 | FIXED | 时间窗魔法数提到 `src/lib/task-status.ts` 的 `AI_JOB_ERROR_TTL_MS`，并新增 `isFreshJobError()`：`Date.parse` 得到 `NaN` 时按「仍然展示」处理（`NaN < ttl` 恒 false 会把真实错误静默吞掉），`useFormatPanel` 也复用同一份实现。 |
| 26 | src/hooks/useGeneration.ts:79 | FIXED | 三处 `.catch(() => undefined)` 全部收口：接不上任务快照时 `setError(messageOf(err))`（用户会以为后台任务丢了并重复触发）；两处笔记/笔记数刷新失败改为 `reportRendererError(...)` + `notify` 错误提示（只看到「生成完成」而书架笔记数是旧的，同样是误导）。 |
| 27 | src/hooks/useImportFlow.ts:62 | FIXED | `handleImported` 的 `await openBook(imported.id)` 包 try/catch + `messageOf` 提示。调用方 `ImportDialog.chooseFile()` 是 `if (book) onImported(book)` 且不 await，之前一次 reject 就是 unhandled rejection：书已进列表、界面没跳转、用户没有任何反馈。 |
| 28 | src/hooks/useImportFlow.ts:105 | FIXED | ①`setImportOpen(false)` 提到 await 之前：此前排在最后，`listBooks`/`openBook` 任一失败都会把弹窗卡在打开状态；②整体 try/catch + 错误提示；③文案改成单个带占位 key `已导入 {books} 本书的 {highlights} 条划线。`（`en.json` 已补 `Imported {highlights} highlights from {books} books.`），不再用多段 `t()` 拼接导致英文语序错乱。 |
| 29 | src/hooks/useNavigation.ts:74 | FIXED | 新增 `runSafely(task)` 私有 helper：`openRelatedNote` / `openSearchResult` / `openMapNote` / `openMapBook` 全部包进去，失败统一 `notify({ kind: 'error', text: messageOf(err) })`，与深链处理一致。对外接口是 `Promise<void>`、组件基本不 catch，此前书被删/章节缺失时是 unhandled rejection + 停在空阅读器。 |
| 30 | src/hooks/useNavigation.ts:80 | FIXED | 新增 `requestSeq` 递增序号：每个动作在 await 之后先比对序号再落 state，快速连点搜索结果、深链与手动导航同时发生时，先发后返的旧请求不会再覆盖最新一次导航结果、也不会把上次的 `pendingNoteId` 作用到新打开的书上。 |
| 31 | src/hooks/useNavigation.ts:93 | FIXED | `chapters` 里找不到目标章节时提前返回 + 提示（新 key `目标章节已经不存在了，可能被隐藏或删除。`），不再 `setPendingNoteId` 后 return：悬挂的 `pendingNoteId` 会在之后某次打开章节时被意外消费，跳到不相干的笔记。跨书分支 `openBookAt` 返回 null 时同样不再挂 `pendingNoteId`（打开失败已由 useBookshelf 提示）。 |
| 32 | src/hooks/useNavigation.ts:188 | FIXED | 深链监听改为「只订阅一次 + 最新动作放 ref」（`latest` ref 每次渲染后更新，effect 依赖 `[]`）：此前 effect 依赖 `openSearchResult`，而它依赖 `book`/`chapters`，每次切章都会 `removeListener` + `on` 来回切，间隙到达的 `app:deep-link` 会被丢掉。同时去掉多余的 `typeof unsubscribe === 'function'`（`onDeepLink` 类型已声明返回 `() => void`）。 |
| 33 | src/hooks/useNoteActions.ts:56 | FIXED | `createNote` 刷新改为以 `draft` 为准 + 用 `currentRef` 判定当前书/章节：同一章节 → `refreshNotes(now.bookId, now.chapterId)`；写进**别的章节** → `refreshAllNotesOnly`（`notes` 属于当前章节，不能被目标章节覆盖）。此前用闭包里的 `book`/`chapter` 刷新，跨章提交的笔记不会出现在任何列表里，await 期间切书还会把旧书数据写进当前视图。 |
| 34 | src/hooks/useNoteActions.ts:93 | FIXED | `saveLabReport` 的刷新守卫重写：书一致时**无条件**刷新——同章走 `refreshNotes`，跨章走 `refreshAllNotesOnly(ownerId)`。此前 `targetChapterId` 非本当前章就整段跳过，笔记既不在 `notes` 也不在 `allNotes`，切到笔记库看不到刚保存的内容。 |
| 35 | src/hooks/useNoteActions.ts:120 | FIXED | 新增 `fail(err)` helper（`notify` 后继续抛出）：`createNote` / `updateNote` / `saveLabReport` 的 `bridge.*` 写入全部 `.catch(fail)`，`saveTutorNote` / `saveMarginNote` 经由 `createNote` 一并覆盖。此前原始 IPC 错误直接冒泡给没有 try/catch 的调用方，属于 unhandled rejection + 「点了保存没反应」。 |
| 36 | src/hooks/useNoteActions.ts:128 | FIXED | `removeNote`：删除成功后在本地把该 id 从 `notes`/`allNotes` 过滤掉（`book` 为 null 的库/全局入口此前不刷新，列表里会留下「删不掉的笔记」），再用 `currentRef` 里的**当前**书/章节刷新，而不是闭包里的旧值。撤销路径仍按「同书重取 / 异书本地插回」处理。 |
| 37 | src/hooks/useNoteActions.ts:160 | FIXED | 注释与实现对上：判定改用 `expandNote` 返回值里**这条笔记自己的** `updated.chapterId`，只在它等于当前章节时才 `getChapter` 刷报告。此前用当前打开章节，跨章延伸时既漏更新笔记真正所属章节的统计，又白打一次 IPC。不改公开签名（`onExpand={expandNote}` 的调用方无需变动）。 |
| 38 | src/hooks/useNoteStore.ts:24 | FIXED | `refreshNotes` 内部 try/catch：失败时保留上一次成功的数据（读失败不等于笔记没了，清空反而像「笔记丢了」）并用 `reportRendererError('notes-refresh', err)` 落日志，不再把异常抛给调用方各家自己处理。复核：`useBookshelf.refreshBook` 当前确实包在 try/catch 里（原报告「没有 catch」这一句不准确），但 `useNoteActions` 的写入路径直接 `await refreshNotes` 且调用方未必 catch，所以外抛仍是风险面——改为不外抛后彻底消除。 |
| 39 | src/hooks/useNoteStore.ts:26 | FIXED | 同 #38（同一处代码的重复条目）：两个 `listNotes` 的 `Promise.all` 失败不再整体 reject；请求序号守卫仍然保留，旧章节的结果不会覆盖新章节。 |
| 40 | src/hooks/useNoteStore.ts:26 | FIXED | 同 #38/#39（第三条重复条目）：同一处修复，`refreshNotes` 不抛错、保留旧数据、错误落日志。三条独立登记但根因与修法只有一处。 |
| 41 | src/hooks/useOrganize.ts:42 | FIXED | `resetOrganize` 补 `setChapterTrashOpen(false)`（`classifying` 上一轮已补）。`chapters:trash-list` 是不带 bookId 的全局列表，换书后停在旧弹窗里对上一本书的章节做还原/彻底删除极易误操作；注释与实现现在一致。 |
| 42 | src/hooks/useOrganize.ts:60 | FIXED | 分类失败分支同时 `setSuggestions([])` + `setClassifyMode(null)`：此前只写 `classifyError`，面板会同时显示「分类失败」和上一轮（甚至上一本书）的章节建议，用户点「应用」就把过期标记写进当前书。 |
| 43 | src/hooks/useReaderSession.ts:76 | FIXED | `refreshBookmarks` 不再静默吞错并 `setBookmarks([])`（读取失败却清空列表＝「书签丢了」）：改为保留上一次结果 + `notify` 错误提示，并加 `bookmarkSeq` 请求序号，快速切书时先发后返的旧结果不会覆盖新书签。 |
| 44 | src/hooks/useReaderSession.ts:128 | FIXED | `listenChapter` 补 `scope: chapter.id`：ListenPanel 用 `scope` 作为 localStorage 键续存朗读进度，不传就等于整章朗读永远从头播，与 App 里另一处传了 `scope` 的入口行为不一致。 |
| 45 | src/hooks/useReaderSession.ts:147 | FIXED | `openChapter` 改为返回成功标志（`useBookshelf.openChapter(): Promise<boolean>`，`false` = 失败或被更新的一次导航取代），`openNote` 只在成功后才 `setPendingNoteId`。此前 `openChapter` 内部把异常吃成 toast，这里仍会挂上一个指向未打开章节的 `pendingNoteId`（effect 永远命中不到、长期残留）。章节不存在时也补了显式提示。 |
| 46 | src/hooks/useReaderSession.ts:189 | FIXED | `openBookmark` 同样按 `openChapter` 的返回值判定：失败则不下发 `positionTarget`。此前章节没打开仍把目标 chapterId/scrollRatio 推给定位逻辑，出现「跳到错误章节/位置」，位置型操作尤其会被误判为阅读进度丢失。 |
| 47 | src/hooks/useReaderStyle.ts:80 | FIXED | 补 `pagehide` + `visibilitychange(hidden)` 兜底 flush：Cmd+Q / 直接关窗口不会触发 React 卸载，落在 250ms 防抖窗口里的最后一次排版改动会丢；魔法数 250 上一轮已提为 `SAVE_DEBOUNCE_MS`。 |
| 48 | src/hooks/useReaderStyle.ts:87 | FIXED | 复核确认上一轮已按建议重构：`setReaderStyle` 的 updater 现在是纯函数，持久化移到 `useEffect([bookId, readerStyle])` 里（用 `committed` ref 区分「载入另一本书的排版」与「用户真的改了排版」），250ms 防抖 + 失败重试一次保留。本批只补了 #47 的卸载兜底，未再改动该逻辑。 |
| 49 | src/hooks/useRename.ts:52 | FIXED | ①三次 `bridge.*` 写入统一走 `failRename`：`console.error` 保留原始错误、抛 `保存失败，请稍后重试。`（`RenameDialog` 会把 `err.message` 原样渲染，之前会把 Electron/序列化堆栈给用户看）；②`if (!renameTarget) return` 改为抛错——调用方会当成保存成功并 `onClose()`，编辑内容被无声丢弃；③空标题文案按 `kind` 生成（书名/章节名/分篇名 + `不能为空。`），与主进程 `cleanTitle()` 的口径一致。 |
| 50 | src/hooks/useRename.ts:73 | FIXED | 分篇重命名保存后先判 `bookId === renameTarget.bookId` 再写本地 `chapters`/`chapter`：主进程按 `book_id + part_index` 精确更新，渲染层若已在对话框期间切书/重载目录，会把分篇名写到另一本书所有同 `partIndex` 的章节上。`bookId` 已加入 `useCallback` 依赖。附注：`{ kind: 'chapter' }` 变体携带 `bookId` 的建议未做——`ChapterMeta` 不含 `bookId`，需要改 `RenameTarget` 与 `ChapterList`/`App` 的调用点（超出本线可改范围），已在下方遗留项记录。 |
| A1 | src/lib/sentence-focus.ts:63 | FIXED | 生成端补齐可聚焦方案：句子 `span` 设 `tabIndex = 0`（这之前 `:focus-visible` 永远匹配不到——样式是死规则，键盘用户完全进不了逐句专注），并把「点击激活」抽成 `activateSentence()`；新增挂在正文根节点上的 `keydown` 委托（Enter / Space 等价于点击，`preventDefault` 防空格滚屏）。监听用模块级 `WeakMap` 记录、`unwrapSentences` 时摘除，span 反复重建也不会泄漏或叠加。`focusSentenceAt` 参数类型从 `MouseEvent` 放宽到 `Event`，`Reader.tsx` 的调用点无需改动。**阅读聚焦现有测试**：`pnpm test` 全量 310 项 309 通过 / 1 跳过，与改动前基线完全一致（`pnpm typecheck` 绿）。 |

### 遗留项（本批未做，需要跨线协调）

1. **#13 价目表条目与命名**：等计费口径（真实单价 + 点号/连字符统一），涉及 `shared/types.ts`、`electron/ai/vision-model.ts` 与历史 trace 里的模型串。
2. **#50 附注**：`{ kind: 'chapter' }` 的 `RenameTarget` 需要带上 `bookId` 才能对章节重命名做同样的作用域校验，改动点在 `shared/types.ts` 的调用约定 + `src/components/ChapterList.tsx` / `App.tsx`（后者不在本线可改范围）。
3. **A1 配套样式**：`.reader-sentence` 的 `:focus-visible` 提亮、hover 对比度、`prefers-reduced-motion` 降级在 `src/styles/220-code-verify.css`（misc 线的条目），本线只负责让节点可聚焦。
4. **#38–#40 的用户可见提示**：`useNoteStore` 无 `notify`，当前失败只落 `reportRendererError` 日志；要弹 toast 需要在 `App.tsx` 把 `notify` 传进 hook（超出本线范围）。

## 第三批（51–85，目标 35 条）

占位先行：先登记 51–85 序号并落盘，再按根因聚类改代码，每 5~8 条回填真实判定。撞上限则宁可少修，已改条目必须终态。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 51 | src/hooks/useShare.ts:115 | FIXED | `shareCurrentBook` 加递增序号 `shareSeqRef` + 当前书 id `currentBookIdRef` 双守卫：`await` 之后若已有更新请求或书已切走就丢弃，连点「分享本书」不再让先发后返的旧书卡片盖掉新结果；失败路径同样先判 stale 再提示。（await 期间的 loading 态属组件交互，未在本线改。）
| 52 | src/hooks/useShare.ts:123 | FIXED | 新增 `MAX_BOOK_CARDS=3` 与渲染端 drawBook 的 `slice(0, compact?2:3)` 对齐（第 4 张永不出现），`60/120` 提为 `CARD_TITLE_LIMIT`/`CARD_BODY_LIMIT`；`ShareBook` 增真实统计 `pointCount`，`drawStat` 改用它而不是被截断的 `cards.length`——分享图上的知识点数不再最多 3。
| 53 | src/hooks/useShare.ts:125 | FIXED | `role`/`quote` 都为空时回退到 `content` 并剥掉与标题重复的前缀，`map` 后再 `filter((card) => card.content)` 丢掉正文为空的卡片：不再出现「只有标题、正文空白」的分享卡，`findKeyPhrase('')` 也拿不到空串。
| 54 | src/hooks/useTasks.ts:23 | FIXED | 新增 `normalizeTask()` 逐字段校验重建：`kind`/`status` 走枚举集合、`done`/`total` 必须有限非负、`title`/`detail` 必须字符串、`failures`/`retry` 逐项校验，非法项直接丢弃。`{}`、数组、缺字段对象不再被当成 `BackgroundTask` 渲染，也不会带着坏 `retry` 调 IPC。
| 55 | src/hooks/useTasks.ts:127 | FIXED | `TaskFailure.title` 改用 `job.title`（章节名），不再用拼好的「读薄 · 第三章」：任务中心的粗体标题与 `failureSummary()` 的「」前缀不再重复，也与 `electron/ai/jobs.ts` 的 `title: job.title` 一致。
| 56 | src/hooks/useTasks.ts:194 | FIXED | `mergeDurableTasks` 合并前跳过 `jobStatusRef` 中仍为 `running` 的 id：粗粒度的持久化记录（done 0/1）不再覆盖正在跑的单章 AI 任务的实时进度/detail 与 retry 参数。
| 57 | src/hooks/useTasks.ts:214 | FIXED | 新增 `jobUpdatedRef` + `acceptJobStamp()`：`listAiJobs()` 快照按 `updatedAt` 做单调守卫，比已知状态更旧的快照整条丢弃（不写 jobStatus/tasks）；实时事件到达时记录时间戳，之后晚到的旧快照不会再把手任务写回 running。
| 58 | src/hooks/useTasks.ts:405 | NEEDS-DECISION | 只持久化最小可推导字段 + 渲染时重建本地化文案 + 重试前校验目标存在：①文案重建要基于「记录原始 meta + 当前语言」重新拼；②retry 目标校验需要异步读 SQLite 里的书/章（loadBackgroundTasks 目前是同步）；③TaskCenter 负责渲染。属于持久化 schema + 产品口径决策，且跨 `src/components/TaskCenter` 与 `electron/db`。本线只做了只读兼容（#54 保证脏数据不崩）。
| 59 | src/hooks/useTranslation.ts:77 | FIXED | `translatedHtml` 改为以事件为准：`event.html` 非空直接用；只有纯文本译文时清空旧 HTML 让 Reader 回退渲染 `translatedText`；本次事件没有内容才保留上一轮。不再出现「新 `translatedText` + 旧 `translatedHtml`」导致仍显示旧译文、`translatedAt` 与内容不对应。
| 60 | src/hooks/useTranslation.ts:87 | FIXED | 取消判定改为锚定的完整短句正则 `USER_CANCELLED`（含中文「翻译已取消/请求已中断」与英文整句 cancelled/aborted，可带 by user/client）：不再漏判中文取消，也不会误吞「Cancelled by upstream」这类真实错误；取消时额外 `setError(null)` 清残留。结构化 `cancelled` 标记需改 `electron/ipc.ts`，记为遗留。
| 61 | src/hooks/useTranslation.ts:111 | FIXED | 复核确认现有实现已满足建议：已订阅 `bridge.onAiJobUpdate`，`job.kind==='translate' && job.chapterId===chapterId` 且 `status!=='running'` 时复位 `translating`/`progress`——事件丢失或时序错开时不会再永久卡在「翻译中」，无需再加轮询。
| 62 | src/hooks/useTranslation.ts:129 | FIXED | 复核确认现有实现已满足建议：`cancel()` 已是 `try/catch/finally`，`finally` 中必复位 `translating`/`progress`，invoke 失败只 `notify` 提示、不再跳过清理，也不会漏出 unhandled rejection。
| 63 | src/lib/audio-export.ts:125 | FIXED | `combineAudioSegments` 逐段 try/catch：`base64ToBytes`/`decodeAudioData` 失败时抛出带「段序号/总数 + mime」的本地化错误（新增 en 键 `音频片段解码失败`），不再让浏览器原生英文 DOMException 中断整次导出且无法定位是哪一段。
| 64 | src/lib/blog-export.ts:58 | FIXED | `withAnchors` 增加静态化降级：`button.wiki-link` 替换为纯文本、`a[href^="#"]` 去掉 href——导出页无 `<script>`，wiki 按钮/`#` 锚点在本页不会跳也不报错，不再留死交互。
| 65 | src/lib/blog-export.ts:82 | FIXED | JSON-LD 的 `description` 改用未转义原文（`rawDescription`），仅 meta 属性继续 `escapeHtml`：结构化数据不再出现 `&amp;`/`&quot;` 双重实体码，与同对象未转义的 `headline`/`author`/`image` 策略一致。
| 66 | src/lib/book-compose.ts:29 | FIXED | 新增 `finiteCount(value, fallback)`：只接受有限非负 `number`（拒绝 `true`/`[12]` 隐式转换与 `Infinity`/负数），并保留真实的 `0`（`outputChars` 只在该字段缺失时才用正文长度兜底），不再把坏值渲染到 UI 并随 `saveArticle` 回写。
| 67 | src/lib/book-compose.ts:37 | FIXED | `options` 走 `normalizeComposeOptions()` 枚举校验：`length`∈{tight,full}、`voice`∈{calm,personal,sharp}，非法/缺失回落到模块常量 `DEFAULT_COMPOSE_OPTIONS`；两处硬编码默认值合并为一处。
| 68 | src/lib/bridge.ts:14 | FIXED | 抽出 `currentApi()` 判空，`get`/`has` 都先取 api：`window.api` 不存在（Storybook/测试/preload 失败）时抛带属性名的可读错误 `渲染层桥接不可用: bridge.xxx`（新增 en 键），不再是 trap 里的 TypeError；函数绑定到实际 `api`。
| 69 | src/lib/citation.ts:25 | FIXED | `citationKey` 的年份改走 `citationYear()`：用前后非数字断言只取独立四位年份，`1998, 2003`/`n.d.`/`c1998`/`12345` 不再把逗号/噪声写进 key 而损坏整条 BibTeX。
| 70 | src/lib/citation.ts:30 | FIXED | BibTeX / RIS 保留作者/标题/出版社原值（仅 `clean`），`trimTrailingDot` 只用于 APA 展示分支：`Smith, J.`、`U.S.` 等缩写结尾的句点不再被机器可读格式截掉。
| 71 | src/lib/citation.ts:34 | FIXED | 新增 `normalizeDoi()` 剥掉 `https://doi.org/`、`dx.doi.org`、`doi:` 前缀，APA/BibTeX/RIS 三种格式共用：APA 不再拼出 `https://doi.org/https://doi.org/...` 的坏链接，BibTeX/RIS 写入纯 DOI。
| 72 | src/lib/code-language.ts:99 | FIXED | `looksLikeCss` 把 `=>` 与 `class X {` 拆成独立分支：原先共用 `\b(...)\b` 边界，`x => y`、`class Foo {\n` 两侧是非单词字符永远不命中，箭头函数/类片段会被误判成 CSS。
| 73 | src/lib/code-language.ts:107 | FIXED | `looksLikeSql` 要求成对结构（SELECT…FROM / INSERT INTO / UPDATE…SET / DELETE FROM / CREATE (table|index|view) / ALTER TABLE）：正文里的英文说明句 “Select the passage to highlight.” 不再被标成 SQL。
| 74 | src/lib/code-language.ts:126 | FIXED | Python 的 `import` 判据要求到行尾结束（可带 `as`/逗号列表）：`import React from 'react'` 与 Java `import java.util.List;` 不再被误判为 Python；`from x import y` 仍成立。
| 75 | src/lib/code-language.ts:166 | FIXED | Kotlin 判据收紧为专有语法（`fun`/`data class`/`val|var x: T`/`when(`），并把 `class X` 补进 JS 判据：`class ReaderState { constructor(book){...} }` 不再被标成 Kotlin（带修饰符的 Java 类仍先由 JVM 判据命中）。
| 76 | src/lib/content-view.ts:4 | FIXED | `CONTENT_KIND_LABELS` 只存中文原文、删掉模块顶层 `t()`：模块常量不再被首次 import 的语言固化，调用点 `t(label)` 按当前 locale 求值，切换语言即时生效，也消除了「英文态再 `t()` 一次」的双重翻译。
| 77 | src/lib/content-view.ts:18 | FIXED | chat/quiz/notes/graph/compose/pdf/format 各分支改为「结果 `trim()` 非空才 return」：空数组/全空白不再返回空串，回退到 `item.content`；graph 空节点、format 无移除项也不再产出空/无意义结果。预览、复制、存为笔记不再变空白。
| 78 | src/lib/content-view.ts:44 | FIXED | 把 `**`、`\n\n`、`## `、换行缩进等 Markdown 结构移出 i18n key，只对纯文案 `t()`（新增 en 键 `参考答案：`/`百科：`/`节点`）；`title` 为空时不再产出 `1. ****`。` · 重要度 `、`（出处：` 保留原样（已带专用 en 键且不含 markdown 标记）。
| 79 | src/lib/enhance-code-blocks.ts:89 | FIXED | `highlightCode(...).then()` 补 `.catch()`：动态 import highlight.js 分包失败会 reject，原先产生 unhandled rejection 且 `dataset.highlighted` 永久为 true 导致无法重试；现在失败时复位为 `'false'`，代码块保留原始文本，下次 MutationObserver 触发可重试。
| 80 | src/lib/enhance-code-blocks.ts:122 | FIXED | 复制链路收口：`1_400` 提为 `COPY_FEEDBACK_MS`；无 `copyText`（非 Electron/Storybook）时给「复制失败」可见反馈而非静默吞点击；IPC 失败不再 `.catch(() => undefined)`，统一复位为「复制」。
| 81 | src/lib/enhance-images.ts:7 | FIXED | `setButtonStatus` 用模块级 `WeakMap` 记录定时器、写入前先 `clearTimeout`：连续点击/按钮重建不再互相冲掉状态；`1_500` 提为 `STATUS_RESET_MS`；`textContent` 变更同步 `aria-label`，读屏不再误播「复制图片」。
| 82 | src/lib/enhance-images.ts:16 | FIXED | `imageToDataUrl` 加 `AbortController` 超时、`content-length`/`blob.size` 上限（新增 en 键 `图片过大，无法复制`）、`file://` 明确错误（新增 `无法读取本地图片`）。「fetch 失败回退主进程读取」需要 electron 新增读图 IPC（`ReadingApi` 目前只有 `copyImage`/`saveImage`），记为遗留。
| 83 | src/lib/enhance-images.ts:86 | FIXED | `catch {}` 改为 `catch (error)`：展示具体原因（剪贴板不可用/读取图片失败/HTTP 状态/图片过大），并把原始错误 `console.debug` 保留——精心准备的文案不再是死代码，用户与排障者能区分失败环节。
| 84 | src/lib/errors.ts:11 | FIXED | `401/402/404/429` 全部加 `\b` 边界（`timeout after 14010ms`/`status_code: 40199` 不再误判密钥失效）；`token` 收窄为 `access token` 或 `token` 后紧跟 invalid|expired，`Invalid request: max_tokens` 不再误报成 API Key 问题。
| 85 | src/lib/errors.ts:36 | FIXED | `image|vision|multimodal` 规则改为要求「明确不支持」的上下文（`does not support…image` / `…unsupported|invalid|media_type`），并整体移到 timeout/network 之后：多模态请求超时/带图上传失败不再被判成「模型不支持图片」、给出相反建议。

## 第四批（86–105，目标 20 条）

纪律：不预写 PENDING 占位，处理完一条立即落终态再开下一条。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 86 | src/lib/errors.ts:54 | FIXED | 新增 `rawMessage(error)`：字符串直取、`Error` 取 `message \|\| name`、纯对象依次取 `message`/`error`/`reason`/`detail`（字符串或嵌套 `Error`）、再 `JSON.stringify` 兜底（try/catch 挡循环引用与 BigInt）、`null`/`undefined` 走集中常量 `EMPTY_ERROR_ZH`（新增 en 键）。`messageOf` 不再出现 "[object Object]"/"null"，IPC reject 出来的 `{ message, code }` 也能命中 FRIENDLY 规则；顺带 `trim()`，避免纯空白消息穿透成空气泡。 |
| 87 | src/lib/errors.ts:56 | FIXED | 匹配前把消息里的空白折叠成单空格（`probe`），等价于给全部规则加 `s` 标志：`invalid.*api key`、`context.*length`、`.{0,30}image` 这类跨行写法不再因 `\n` 失配而落到「把技术堆栈原样抛给用户」的兜底分支。返回给用户的仍是未折叠的原始 message，规则本身一字未改（不需要逐个补 `s` 漏项）。 |
| 88 | src/lib/export.ts:5 | FIXED | `DIVERGENCE_LABELS` 只存中文原文并改类型为 `Record<DivergenceType, string>`（从 `shared/types.ts` 追加 `import type { DivergenceType }`）：不再在模块顶层调 `t()` 把文案固化在首次 import 的语言上，用户切英文后导出的延伸标签会跟着变；`shared/types.ts` 新增延伸类型时编译期就会报缺项。 |
| 89 | src/lib/export.ts:37 | FIXED | `card.divergences.length` 改 `card.divergences?.length`：`divergences` 在 `Note` 上是必填，但卡片来自 IPC 反序列化的历史/导入/合并数据，缺字段时原写法抛 TypeError 会让「复制/导出读薄稿」整条链路失败；与 `electron/smoke.ts` 的 `note.divergences?.length ?? 0` 口径一致。循环在同一个 optional-chain 守卫内（TS 收窄）沿用同一个可能为空的字段。 |
| 90 | src/lib/export.ts:40 | FIXED | 用 `Object.hasOwn(DIVERGENCE_LABELS, divergence.type)` 判定后再取值：`type` 来自 AI 输出/数据库 JSON，取 `'toString'`/`'constructor'` 时原写法会命中原型链上的函数（真值，`??` 不生效）并把 `function toString() { [native code] }` 写进导出稿。配合 #88 映射表只存中文原文，这里也只剩一次 `t()`，不再是二次翻译。 |
| 91 | src/lib/flow-image.ts:139 | FIXED | `getViewportForBounds(bounds, w, h, 0.2, 2, 0.06)` 的 zoom 下限改 0（新增常量 `FLOW_PADDING=0.06`、`MAX_FLOW_ZOOM=2`，`0.2` 这个「可读下限」正是裁切元凶）：画布长边已被 `MAX_LONG_SIDE=2400` 截断，长边 ≳ 12000px 的地图 zoom 会被抬到 0.2 而装不下，超出部分被 `toPng` 静默裁掉。现在总是取「刚好装下」的 zoom，宁可整体偏小（`PIXEL_RATIO=2` 仍有 2 倍像素）也不输出残图；上界 2 保留。顺带 `imageSize()` 改为直接吃 `bounds`，不再重复调用 `getNodesBounds()`。**取舍**：没有按 bounds 反推去放大画布——2400×2400 CSS 的画布在 `pixelRatio=2` 下已是 4800²，继续放大到能容纳 12000px 地图需要 ~11000² CSS / 22000² 设备像素，html-to-image 会直接爆内存，故选择「完整优先于可读」。 |
| 92 | src/lib/flow-image.ts:141 | FIXED | 双层兜底：①`inlineSvgStyles` 内部 try/catch，遍历中途抛错（节点已卸载导致 `getComputedStyle` 异常、内存不足）时先 `restore()` 已写入的元素再向上抛，并把 `previous` 清空防重复恢复；②调用点从 `try` 之外移进 `try` 内（`restoreSvgStyles` 先初始化为空函数），配合 `finally` 保证任何一步抛错都会摘掉内联样式。此前一旦抛错，实时画布的 fill/stroke 会被永久钉死在导出那一刻的计算值上，之后切主题/深浅色都不再生效。 |
| 93 | src/lib/highlight.ts:46 | FIXED | `hljsPromise` 补 `.catch`：加载/注册失败时把缓存置回 `null` 再把错误抛给本次调用方。此前 rejected promise 被永久缓存，`Promise.all` 一旦失败（dockerfile chunk 加载失败、`registerLanguage` 抛错），本次会话内所有后续高亮都必然失败且无重试机会。 |
| 94 | src/lib/highlight.ts:76 | FIXED | `await loadHighlighter()` 移进 `try`：动态 import 失败时不再 reject 出函数，而是走已有 catch 返回 `escapeHtml(code)`。此前两个调用方（`components/CodeBlock.tsx`、`lib/enhance-code-blocks.ts`）都是 `void ...then()` 且无 `.catch`，会产生 unhandled rejection 且 `<code>` 永远拿不到兜底 innerHTML（内容空白）。配合 #93，加载失败后还能重试恢复。 |
| 95 | src/lib/i18n.ts:28 | FIXED | 复核：`localStorage.setItem` 已不在与 `applyLang` 同一个 try 里（早前提交 `2e64716` 已修，清单描述的是旧写法）。本批补齐剩余两点：把 `applyLang(next)` 提到持久化**之前**（顺序显式化，DOM 一定先于可能抛错的 `setItem` 落地）、并把误导性的注释改成实际口径——catch 只影响「下次启动」的语言，本次文案与 `<html lang>` 都已生效（`node:test` 里 `localStorage` 不存在抛 ReferenceError，同样走这条）。 |
| 96 | src/lib/i18n.ts:33 | FIXED | 通知循环改为先 `[...listeners]` 拍快照再遍历，并逐个 `try/catch`（失败落 `console.error('i18n listener failed', …)`）：`Set` 迭代器会反映迭代中的增删，监听器内部挂载/卸载组件或再次 `setLocale` 会导致漏通知/重通知甚至递归；原来只要有一个监听器抛错，后面的全部收不到通知，部分界面永久停在旧语言。 |
| 97 | src/lib/i18n.ts:68 | FIXED | `t()` 改为与 `hasTranslation()` 同一口径的「自有属性」判定（`Object.prototype.hasOwnProperty`），并对取到的值再判 `typeof === 'string' && trim()`：`t('constructor')`/`t('toString')`/`t('valueOf')` 不再返回函数、`t('__proto__')` 不再返回 `Object.prototype`（`??` 只挡 null/undefined，原型链上的真值全漏过去了），译文为空串时回退中文原文而不是渲染空白。`hasTranslation` 覆盖率测试与 `t()` 行为从此一致。 |
| 98 | src/lib/lab-artifacts.ts:27 | FIXED | 序列化与写入分段 `try/catch`，统一抛新增的 `LabArtifactSaveError`（文案走已有 en 键 `保存失败，请稍后重试。`，原始错误挂 `cause`）：①`JSON.stringify(meta)` 遇到循环引用/BigInt 不再冒泡英文 `TypeError`；②IPC 失败（主进程因 tool 为空 / content 非字符串抛的技术文案）也归一成可读提示。调用点（`LabReport` / `LabChat` 等）仍是 fire-and-forget，现在可以用 `instanceof LabArtifactSaveError` 区分并把「AI 生成内容没存下来」提示给用户（组件侧接线不在本线范围）。 |
| 99 | src/lib/lab-artifacts.ts:39 | FIXED | `parseArtifactMeta` 去掉无校验断言，改为逐字段收窄：`request` 走 `parseLabRequest()`（`tool` 必须是 `LAB_TOOLS` 里的现存 id，`bookIds` 过滤成字符串数组，`chapterId`/`question`/`text` 只收字符串；不合法整条丢弃 → `LabReport` 回到「按当前工具定义重算」而不是带着非法结构再发一次 IPC）；`bookId`/`sourceKey`/`label` 要求非空字符串；`page` 要求有限、≥1 并取整（历史字符串页码 `"12"` 顺手救回），与 `LabPdfPage` 的口径一致。`JSON.parse` 单独 try/catch，不再把解析和校验混在一次断言里。 |
| 100 | src/lib/lab-scope.ts:21 | FIXED | `books:` 键改为 `new Set(bookIds.map(trim).filter(Boolean))` + `sort()` 再拼接：同一组书的不同勾选顺序/重复项不再生成不同 scope（此前 `['a','a','b']` 与 `['a','b']` 会被拆成两条缓存与历史）。空集合单独一支显式返回 `books:`——**没有**采纳「改成 `books:none`」：`LabReport.attribution()`（组件，本线不可改）会 `slice('books:'.length).split(',').filter(Boolean)`，`none` 会变成一个真实 `bookId` 并写进保存路径；`books:` 解析出空数组、回落当前选择，是这条约定唯一安全的形式。 |
| 101 | src/lib/lab-scope.ts:22 | NEEDS-DECISION | 根因成立（空 `chapterId` 得到 `chapter:`，与所有「没选章节」的历史产物串键），但**修法必须跨线**：`LabReport.attribution()`（`src/components/LabReport.tsx:204-212`）按 `chapter:` 前缀字面截取 id，然后原样交给 `onSave(...)` 落库。单独把哨兵换成 `chapter:none` 会让 `attribution()` 产出 `chapterId: 'none'`，保存路径开始往一个不存在的章节写笔记——把「串键」换成「写坏数据」。正确做法是哨兵 + `attribution()` 里把 `none`/空串归一为 `''`（约 3 行，位于组件层，本线不可改）。本次只在 `scopeKey` 里加注释固化这条约束（`if (chapterId)` 分支 + 说明），行为未变。 |
| 102 | src/lib/lab-tools.ts:39 | FIXED | 删掉 `author-roundtable` 上失效的 `questionLabel: '你想问作者什么？'`：`LabView.tsx:219` 只在 `kind === 'report' && tool.question` 时渲染该标签，chat 分支走 `LabChat`（自带「继续追问…」输入框），全仓再无第二处消费 `questionLabel`（grep 确认）。保留一行注释说明为什么这里"不该有"该字段，避免后续维护者误以为圆桌面板有独立提问框。en.json 里对应的翻译键保留不动（无引用但无害）。 |
| 103 | src/lib/links.ts:5 | FIXED | 新增 `tagsOf(note)`：`!Array.isArray(tags)` 直接返回 `[]`，并过滤掉非字符串项；`relatedNotes` 的两处（`flatMap` 建集合与 `note.tags.some`）都走它。`tags` 在 `Note` 上虽是必填 `string[]`，但笔记来自 SQLite 反序列化 + IPC，旧行/导入数据缺字段时原写法抛 TypeError，整个笔记面板渲染崩溃。 |
| 104 | src/lib/links.ts:16 | FIXED | `snippet` 入参放宽到 `string \| null \| undefined` 并 `String(value ?? '')` 归一：调用方传的是 `note.content` 这类持久层/IPC 字段，历史数据可能为 null/undefined，原写法在 `value.replace` 处抛 TypeError（`NotesPanel` / `NotesLibrary` 都在渲染路径里直接调用）。 |
| 105 | src/lib/listen-script.ts:21 | FIXED | `.replace(/[*_`~]/g, '')` 换成成对匹配：`**x**`、`*x*`（要求两侧非单词字符、不做贪婪跨行）、`` `x` ``、`~~x~~` 去掉标记保留内容，单个 `*`/`_`/`~` 不再被吞。实测：`20~30 分钟` / `2*3 = 6` / `snake_case_name` / `a_b_c` / `__init__` 全部原样保留，`**加粗**` `*斜体*` `` `code` `` `~~删除~~` `_斜体_` 正常还原。**取舍**：没有采纳 `__x__` 双下划线规则——它与 Python dunder 无法区分，宁可留下 `__init__`（有意义的标识符）也不把代码片段读成「init」。 |

### 第四批小结（86–105）

- 判定：**FIXED 19、NEEDS-DECISION 1（#101）、SKIPPED 0、PENDING 0**。
- 涉及文件（均在 `src/lib/`）：`errors.ts`、`export.ts`、`flow-image.ts`、`highlight.ts`、`i18n.ts`、`lab-artifacts.ts`、`lab-scope.ts`、`lab-tools.ts`、`links.ts`、`listen-script.ts`、`locales/en.json`（新增 1 条兜底文案的英文翻译）。
- 门禁：`pnpm typecheck` 绿；`pnpm test` 326 项 / 325 通过 / 1 跳过 / 0 失败；`pnpm check:boundaries` PASSED。
- 模式归类：`untrusted-input`（持久层/IPC 数据逐字段收窄：#86 #89 #99 #103 #104）、`no-cache-poison`（失败不写死缓存：#93 #97）、`restore-on-throw`（#92）、`i18n-at-render`（常量里不调 `t()`：#88 #90 #97）、`paired-markup`（#105）。
- 本批**未做**的两处跨线事项：
  1. #101 的 `chapter:` 空键哨兵需要 `src/components/LabReport.tsx` 的 `attribution()` 同步把哨兵归一为空串，否则会把 `none` 写成真实章节 id。
  2. `LabArtifactSaveError` 已可由组件侧 `instanceof` 区分（#98），但 `LabReport` / `LabChat` 的 fire-and-forget 调用点尚未据此提示用户。

## 第五批（106–125，目标 20 条）

纪律：不预写 PENDING 占位，处理完一条立即落终态再开下一条。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 106 | src/lib/listen-script.ts:22 | FIXED | 舞台说明清理拆成两个**成对且整段匹配**的正则：`STAGE_DIRECTION`（`（笑）/（笑声）/（停顿）/（掌声）/（音乐）/（镜头）/（旁白）/（主持人）`，圆括号与方括号各自成对）与 `SPEAKER_ASIDE`（`（A）`/`[B]`）。原来的 `[^）)]{0,20}` 兜底会整段吞掉真实内容，实测保留：`（Apple）`、`（AI 时代）`、`（笑容满面）`、`（音乐厅门口）`、`[Beta]`；仍会去掉 `（笑）`、`[音乐]`。既有用例「谢谢。（笑）今天我们聊专注。」依旧切出两句。 | 
| 107 | src/lib/listen-script.ts:40 | FIXED | `ROLE_LINE` 不再在循环里无条件 `continue`，改为 `roleDescriptionLines()` 预先只标记**连续 ≥2 行**的短职能说明（≤12 字且无句末标点）；单行的 `主持人A：欢迎来到本期节目` 落回 `SPEAKER_LINE` 正常解析（`(?:主持人\s*)?` 分支从此是活代码），成块的 `**主持人 A：提问、推进**` 仍按角色表跳过。刻意没用「短文本即角色说明」的单一判据：那会把单行真实对白一并判死。实测：`主持人A：欢迎来到本期节目\n主持人A：今天聊专注。` → 两条 A 对白；角色表块 → 0 条。 | 
| 108 | src/lib/listen-script.ts:46 | FIXED | 命名说话人识别加三道关卡：①正文以 `//` 或 `www.` 开头的行直接排除（`https://example.com/a` 的 name 是 `https`）；②ASCII 名字要求 `^[A-Z][a-z]` 且不在 `ASCII_METADATA_NAMES`（`ps`/`note`/`url`/`http`/`tip`… ）；③正文不足 2 字仍丢弃。**未采纳**「每个名字出现 ≥2 次才启用」：`tests/listen-script.test.ts` 的命名主持用例里第二个主持人只说一句，这条规则会让整篇退回单播、把真实对白读成旁白。 | 
| 109 | src/lib/listen-script.ts:127 | FIXED | 新增 `joinContinuation(prev, next)`：仅当上一段以 ASCII 字母/数字结尾、下一段以 ASCII 字母/数字开头时补一个空格，中文折行仍直接拼接。`This is a long line that wraps` + `across two physical lines.` 不再拼成 `wrapsacross`；`第一句还没说完` + `继续说完。` 行为不变（既有用例通过）。 | 
| 110 | src/lib/mermaid-graph.ts:37 | FIXED | 把两个函数里散落的 `classDef` 色值收进 `CLASS_FILL` / `CLASS_STROKE` + `classDefLines()`，并补齐漏掉的 `note`（知识地图三类节点之一，此前 `:::note` 无定义、按默认主题渲染，与 book/concept 不一致）；同时 `knowledgeClass()` 对未知 `node.type` 回落到 `concept`，不再产出 `:::undefined`。既有 `mermaid-graph` / `knowledge-map` 用例通过。 | 
| 111 | src/lib/mermaid-graph.ts:56 | NEEDS-DECISION | **前半已修**：`RELATION_CLASS[node.kind]` 加 `relationClass()` 运行时判定，`kind` 为 `'group'`/空串等联合类型外的值时回落到 `concept`，不再生成 `:::undefined` 让节点失去样式。**后半未修**：标签里 `<br/>${node.kind}` 是英文原词，需要决定是否本地化（`role` 是 AI 输出的英文原词，紧挨着 kind，单独汉化 kind 会变成更怪的中英混排），且 `tests/mermaid-graph.test.ts` 已把字面量 `甲 乙<br/>person · detective` 固化在断言里——`tests/` 不在本线改动范围，改标签必然要先改测试期望。 | 
| 112 | src/lib/mermaid.ts:106 | FIXED | `loadMermaid()` 的 import 链补 `.catch`：失败时把 `loader` 置回 `null` 再抛给本次调用方。此前偶发加载失败会把 rejected promise 永久缓存，本页内所有 mermaid 渲染持续失败（`Markdown.tsx` 吞错 → 一直只显示代码块），只能重启恢复；现在下一次渲染即可重试。 | 
| 113 | src/lib/mermaid.ts:125 | FIXED | 新增模块级 promise 队列 `queue` / `enqueue()`，把「`initialize()` + `parse()` + `render()`」整体串行化：同一 commit 里多个 `MermaidDiagram` 同时进入时，B 的 `initialize()` 不会再改掉 A 后半段用的全局配置，临时 DOM 容器也不会互相踩。队列自身用 `run.catch(() => undefined)` 消化错误，单个图表失败不会让后续排队的图表全部直接 reject；`renderMermaidSvg` 签名与抛错语义（失败由调用方回退代码块）不变。 | 
| 114 | src/lib/note-display.ts:17 | FIXED | 比较前统一走 `normalizeForCompare()`：折叠空白、剥掉所有省略号形态（`…`/`……`/`⋯`/ASCII `...`/`。。。`，首尾都算）、去掉首尾标点、忽略大小写。此前只 `replace(/…$/, '')` 去一个 U+2026，`注意力机制……`（`electron/ai/lab.ts` 用两个）、片段开头的 `…`、AI/导入数据的 `...` 全都对不上正文前缀，卡片与导出会标题/正文重复展示。 | 
| 115 | src/lib/note-display.ts:18 | FIXED | 删掉反向分支 `trimmed.startsWith(content)`：正文比标题短时它会让 `titleRepeatsContent` 为真，`noteDisplayTitle` 随即回退到更短的一侧（标题「因果链：从相关到可干预」退化成「因果链」），`export.ts` 还会因此跳过正文。同时加 `MIN_PREFIX_MATCH = 4`：`标题「AI」`、一两个字的正文不再因 `startsWith` 恒真被误判。 | 
| 116 | src/lib/note-display.ts:22 | FIXED | 三点一起收口：①两个分支都 `flatten()`（未命中时不再返回带换行的原始 `note.title`，图谱节点/`<strong>`/`### ` 不再破版）；②新增 `maxLen`（默认 `DISPLAY_TITLE_MAX = 120`）按码点截断并补省略号，调用方不必各自再实现（`useShare.ts` 里的 `slice(0, 60)` 变成第二道收紧而不是唯一一道）；③标题与正文都为空时回落到 `t('未命名')`（复用 `export.ts` 已有的 en 键），不再产出空标题行/空节点标签。 | 
| 117 | src/lib/note-index.ts:19 | FIXED | 新增 `linkTitle()`：先按 `\|` 剥别名、再按 `#` 剥锚点，两端共用 `titleKey()`（折叠空白 + `trim`）；`backlinksFor()` 查表也走同一个 `titleKey(note.title)`。`[[注意力\|专注力]]`、`[[注意力#第三节]]` 不再把整串当 key 存进 `backlinks`，与 `note.title` 带空格时的「能渲染但查不到」一起修掉。**遗留（跨线）**：`NotesPanel.openWikiLink` 仍是 `candidate.title === title` 精确比较，带别名/锚点的链接能显示反链但点击可能落空，属 `src/components/` 范围。 | 
| 118 | src/lib/note-index.ts:32 | FIXED | 索引建完后逐个 `Object.freeze` 每个反链数组，共享的 `EMPTY` 也冻结，接口注释写明「排序/追加请自己拷贝」：调用方 `.sort()`/`.push()` 会立刻抛错而不是悄悄改坏索引（`buildNoteIndex` 只在 `allNotes` 变化时重算，排序结果会「粘住」影响其它卡片）。返回类型仍是 `Note[]`（`NoteCard.backlinks` 已固定为可变数组，收紧成 `readonly` 会跨线改组件），`EMPTY` 的共享实例语义保持不变——既有断言 `first === second` 仍成立。 | 
| 119 | src/lib/preferences.ts:32 | FIXED | 新增 `apiAvailable()` 直接探测 `window.api`：`bridge` 是 Proxy，永远不为 null/undefined，`bridge?.getUiPreferences` 不会短路，纯浏览器打开 / Storybook 未注入 stub 时这一行必抛 TypeError。`hydratePreferences`、`setAutoNext`、`setDailyGoal` 全部改走 `apiAvailable()`，远程调用再包一层 try + `reportRendererError`，异常不再从点击处理器里冒出去。 | 
| 120 | src/lib/preferences.ts:37 | FIXED | 走条目给的第二选项：把误导性注释改成实际口径（主进程已有 `configured` 快照时以主进程为准，本机只作镜像；只有 `configured === false` 才采用本机值做首次迁移），并把 `void bridge.saveUiPreferences(...).catch(() => undefined)` 换成 `saveRemote()`——失败经 `reportRendererError('preferences.save')` / `reportRendererError('preferences.hydrate')` 留痕，不再「改了被回滚且无从排查」。**未**改成「本机更新则优先本机」：`tests/preferences.test.ts` 已固化 `configured: true` 时远程覆盖本机（要时间戳优先级方案就得先改测试，属决策而非修 bug）。 | 
| 121 | src/lib/preferences.ts:48 | FIXED | 新增模块级 `localRevision`，`setAutoNext`/`setDailyGoal` 每次写入都自增；`hydratePreferences()` 在 `await bridge.getUiPreferences()` 之前记下代次，回来发现变了就直接 return——启动时等 IPC 期间用户在设置面板改的偏好不会再被旧快照（以及随后的远程保存）覆盖回滚。 | 
| 122 | src/lib/preferences.ts:55 | FIXED | `notify()` 移到 `await bridge.saveUiPreferences(...)` **之前**：远程保存失败时 `Library.tsx` / `Reader.tsx` 的 `useSyncExternalStore` 也已经拿到新值，不会再出现「localStorage 更新了但界面一直显示旧的每日目标/自动翻页」。两个 setter 同样是先 `notify()` 再同步远程；远程失败经 `reportRendererError` 记录。 | 
| 123 | src/lib/publish-cover.ts:58 | FIXED | `wrap()` 改为「先按空格分词、整词放得下就整体追加」，只有单词本身超宽（超长英文、无空格的中文串）才退化成 `wrapChars()` 逐字符折行。`Understanding` 不会再被劈成 `Understandi`/`ng`；CJK 断行行为与原来一致（没有空格时仍是逐字符）。 | 
| 124 | src/lib/publish-cover.ts:85 | FIXED | 字号/行距口径提为 `TITLE_SIZE_MAX/MIN/STEP`、`TITLE_LINE_RATIO`、`TITLE_MAX_LINES` + `titleLineHeight()`，兜底不再硬编码 `lineHeight: 61`。兜底路径现在**真的按最小字号量一次**并允许返回未截断的 46 号排版（此前循环 88→48 步长 4，46 永远测不到就直接进兜底）；仍然放不下时截断到 3 行并补 `…`，封面（同时也是 OG 图）不再静默丢字。 | 
| 125 | src/lib/publish-cover.ts:98 | FIXED | 新增 `paletteFor(style)`：`Object.hasOwn(PALETTES, style)` 判定后取值，未知/缺失一律回落 `DEFAULT_COVER_STYLE = 'paper'`。`style` 来自持久化数据（`metadata.json.coverStyle`）或导入 JSON，以前传未知字符串会让 `palette` 为 undefined、下一行 `palette.background[0]` 抛与业务无关的 TypeError 让整个发布流程失败。 | 

### 第五批小结（106–125）

- 判定：**FIXED 19、NEEDS-DECISION 1（#111）、SKIPPED 0、PENDING 0**。
- 涉及文件（均在 `src/lib/`）：`listen-script.ts`、`mermaid-graph.ts`、`mermaid.ts`、`note-display.ts`、`note-index.ts`、`preferences.ts`、`publish-cover.ts`。未新增 i18n 键（`t('未命名')` 复用 `src/lib/locales/en.json` 已有条目）。
- 门禁：`pnpm typecheck` 绿；`pnpm test` 326 项 / 325 通过 / 1 跳过 / 0 失败（与改动前基线一致）；`pnpm check:boundaries` PASSED。
- 模式归类：`paired-markup`（成对/整段匹配，不用宽泛兜底：#106）、`run-context`（用上下文判据代替单行判据：#107）、`false-positive-guard`（假阳性代价高的识别加白名单+形态约束：#108）、`no-cache-poison`（失败不写死缓存：#112）、`serialize-singleton`（全局单例串行化：#113）、`normalize-once`（索引键与查询键共用一套归一化：#114 #117）、`one-way-match`（只承认单向前缀，反向分支会丢信息：#115）、`untrusted-input`（持久化/导入数据兜底：#116 #118 #125）、`revision-guard`（异步结果回来前先看代次：#121）、`notify-first`（先通知订阅方再同步远程：#122）、`spoken-word-join`（按语种决定折行分隔符：#109）。
- 本批**未做**的跨线事项：
  1. #111 的标签本地化（`<br/>person` → 中文词）会改动 `tests/mermaid-graph.test.ts` 已固化的字面量，且 `role` 是 AI 输出的英文原词，需先定「kind 是否汉化」的表达口径。
  2. #117 的点击链路：`src/components/NotesPanel.tsx` 的 `openWikiLink` 仍是标题精确比较，别名/锚点链接能显示反链但点击可能落空。
  3. #118 的返回类型收紧为 `readonly Note[]` 需要同步改 `src/components/NoteCard.tsx` 的 `backlinks` 类型；本批只做冻结，不改接口类型。
- 累计（1–125）：FIXED 120、NEEDS-DECISION 4（#13 #58 #101 #111）、SKIPPED 1（#19）、PENDING 0。

## 第六批（126–145，目标 20 条）

纪律：不预写 PENDING 占位，处理完一条立即落终态再开下一条。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 126 | src/lib/publish-cover.ts:154 | FIXED | 新增 `coverText(value)`（非字符串一律归空串），`title` / `description` / `author` / `date` 四个字段全部过它：`author.trim()` 与 `date` 此前没有任何防护，来自 IPC / SQLite / Kindle·Readwise 导入的 `undefined` 会在 `.trim()` 处抛 `TypeError`，封面生成整体失败。`input.author.trim()` 的重复调用提成 `author` 局部变量；`date` 为空时不再画一行空文案（原实现即使空串也 `fillText`）。既有基线无封面快照，渲染结果对合法入参不变。 |
| 127 | src/lib/publish-package.ts:40 | FIXED | 改成整句 key + 占位符：`t('《{title}》读书笔记发布包').replace('{title}', bookTitle)`，`src/lib/locales/en.json` 补 `“{title}” Reading notes package`。此前三段拼接在英文下产出 `“Dune”Reading notes package`（右引号后缺空格），且分片段翻译无法处理「Package for reading notes of Dune」这类语序。`《`/`》` 两个 key 保留：`src/lib/export.ts:48` 的引文行仍在用（属组件/导出线，本批不动）；`读书笔记发布包` 单键从此无引用但无害，未删以免和 export 线的 key 口径分叉。 |
| 128 | src/lib/reading-plan.ts:16 | FIXED | 先 `Number.isFinite(chars) ? chars : 0` 再除：`Math.round(NaN)` 为 NaN，而 `Math.max(1, NaN)` 依旧是 NaN（不是 0，也不是 1），`ReadingPlanDialog.tsx:44/128` 与 `Library.tsx:379` 会把它直接渲染成「约 NaN 分钟」。非数字/负数/`Infinity` 现在统一落到下限 1 分钟。既有用例 `readingPlanMinutes(30000) === 75` 不变。 |
| 129 | src/lib/reading-stats.ts:73 | FIXED | 守卫移进 `try`，并先取引用再判类型（`const getStats = bridge?.getReadingStats; if (typeof getStats !== 'function') return`）：`bridge` 是 Proxy，`window.api` 未注入（Web 版 / Storybook / preload 失败）时**属性读取本身就抛**，所以原写法 `!bridge?.getReadingStats` 在 try 外必抛 → `hydrateReadingStats()` 变成 rejected promise，`App.tsx:548` 的并发调用产生未处理拒绝，与「统计同步失败不阻塞启动」的注释相反。函数体改成调用局部引用 `getStats()`。 |
| 130 | src/lib/reading-stats.ts:80 | FIXED | 两处都修：①合并基准从 `stored.stats`（`await getStats()` 之前的快照）改为写回前重新 `load()`——IPC 往返期间 Reader 的 15s 计时可能已经 `addReadingSeconds()` 写入新增量，用旧快照 `save()` 会把这段从缓存抹掉，对应的 `recordReading` 若再失败就是永久丢失；②`mergeReadingStats` 的返回值（主进程权威合并结果）不再丢弃，改为 `save(await mergeRemote(merged))`，缓存与数据库的归一化口径（按天取大、非法条目剔除）从此一致，不会每次启动都「跳变」。`mergeRemote` 先取引用再判类型：旧 preload 缺该 channel 时退化成只写本地合并结果，而不是整体失败。既有两条 hydrate 用例（迁移 120 秒 / 以数据库为准回滚）行为不变。 |
| 131 | src/lib/reading-stats.ts:105 | FIXED | 抽出 `pushReading(key, seconds, bookId)`（损坏分支与正常分支共用）：①`bridge?.recordReading` 的属性读取整段包 try——`bridge` 是 Proxy，`window.api` 缺失时读取本身就抛，而 `Reader.tsx:772` 是在 15 秒计时器回调里调用 `addReadingSeconds()`，异常冒出去会让阅读主流程报错；②不再 `.catch(() => undefined)` 静默：首次失败经 `reportRendererError('reading-stats.record', …)` 落一条可诊断日志（模块级 `recordFailureReported` 只报第一次，避免窗口销毁后每 15 秒刷爆日志）。**未做**「失败暂存 + 下一 tick 重试补偿」：补偿一旦与 `recordReading` 的超时重发叠加就会重复计时，需要主进程侧幂等凭据，属于跨线设计（electron 线）。 |
| 132 | src/lib/reading-stats.ts:110 | FIXED | `shiftKey` 先按 `^(\d{4})-(\d{2})-(\d{2})$` 校验并回读日期（挡 `2026-02-30` 这类被 `Date` 自动进位的键），非法键回退到「今天 + delta」。**刻意不返回原 key**：`computeStreaks` 的 `while ((days[cursor] ?? 0) > 0)` 会在 shiftKey 退化成恒等函数时原地死循环。同时 `pickDays` 读取时就丢掉非 `YYYY-MM-DD` 的键——它们进不了热力图/月/年统计，留着只会让 `longestStreak` 凭空多算一天。`delta` 非有限时按 0。既有 120 天连续 / 月度年度聚合用例全部不变。 |
| 133 | src/lib/relation-layout.ts:32 | FIXED | 共线判定改成像素口径：新增 `distanceToLine`（叉积除以线段长 → 垂直距离）与 `side()`（距离 ≤ `COLLINEAR_EPS = 0.5px` 判 0），`segmentsCross` 四个共线分支从此是活代码；`onSegment` 的容差也从 `0.001` 改成同一个 `COLLINEAR_EPS`（原来是 px² 量纲的 0.001 配 px 量纲的比较，纯属巧合能跑）。末尾跨立判定改为 `s1 !== s2 && s3 !== s4`，不再把 0 归到负侧（CLRS 要求严格异号）；另补一支「有点落在对方**直线**上但落在线段外（T 型延长臂）→ 不算交叉」，原写法会把它误判成交叉。既有两条 `segmentsCross` 断言（真交叉 / 共端点）逐位不变。 |
| 134 | src/lib/relation-layout.ts:41 | FIXED | 宽度估算按字符宽度加权：`labelPixelWidth()` 里全角码点（CJK/假名/谚文/全角标点）算 1em、其余算 0.55em，字号/内边距/上限提成 `LABEL_FONT_SIZE = 10`、`LABEL_PADDING = 14`、`LABEL_WIDTH_MAX = 180`；`for…of` 迭代码点，emoji 不再被算成两个字符。顺带修掉 `Math.min(180, Math.max(circleSize, …))` 的顺序问题——改成先夹上限再与圆径取 max，`circleSize > 180` 时节点盒不再比圆还窄。既有断言（长中文标签 > 56、`短名` === 56）均通过。 |
| 135 | src/lib/relation-layout.ts:52 | FIXED | 新增 `isFinitePoint()` 守卫，`countCrossings` 取点后先判 `Number.isFinite(x/y)`（两条边都判）：调用方的 `node.x ?? 600` 只挡 null/undefined，力导向仿真一旦产出 NaN，比较全为 false → 交叉数被静默算成 0 → 这一轮拿到「虚假最优分」被选为最终布局且无任何报错。非有限坐标现在按「不参与计分」跳过，不再污染整轮评分。 |
| 136 | src/lib/report-error.ts:13 | FIXED | 新增 `describeValue(error, depth)`：`Error` 取 `message || name` 并把 `cause` 链拼进来（`外层 ← 根因`，`MAX_CAUSE_DEPTH = 3` 防 `e.cause = e` 自引用死递归）；普通对象走 `JSON.stringify`（拿不到信息时退回 `Object.prototype.toString`），字符串原样，其余 `String()`。此前 `String({})` 只剩 `[object Object]`、`new Error(msg, { cause })` 只剩外层文案，两种本仓库最常见的抛错形态在日志里都不可诊断。上报失败仍静默、`stack` 语义不变。 |
| 137 | src/lib/search-merge.ts:23 | FIXED | `Entry` 增加 `semantic` 标记并在输出时写回 `source: 'semantic'`（任一路命中即带标记），融合分写回 `score`（保留 6 位小数）；两路都命中时再用另一路补空的 `snippet`。此前只保留关键词那条对象：`SearchDialog.tsx:341` 的「语义」徽标与第 131 行的增量合并 `current.filter((item) => item.source === 'semantic')` 都只认 `source`，结果是**同时命中两路、最该标成语义补强的条目反而丢了标记**，下一轮还会被当普通关键词结果重新排序。既有断言（`b` 排第一、三条 id 集合）不变。 |
| 138 | src/lib/sentence-focus.ts:23 | FIXED | 切句从单条正则改成扫描 + 判据：①连续标点整体归入本句（`Wow!!! Great` → `["Wow!!!","Great"]`、`太好了！！！` 不再只剩一个 `！`）；②新增 `isSentenceDot()`——点后必须紧跟空白/引号/收尾，且不是缩写（`Mr./etc./e.g.`）或首字母缩写（`J.`、`U.S.`），`圆周率约 3.14`、`Mr. Smith went home. He slept.` 不再被错切；③`cursor` 落在去掉首尾空白后的句尾，句末换行留给下一句的 `leading`（实测 `a\nb`、`p1。\np2。` 重建 textContent 与原文逐字节一致）。实测 10 组输入 roundtrip 全通过。既有的「谢谢。（笑）今天我们聊专注。」切成两句行为不变。 |
| 139 | src/lib/sentence-focus.ts:52 | FIXED | `wrapSentences` 现在把每段的原始子节点克隆进 `WeakMap<Element, Node[]>` 快照，`unwrapSentences` 直接 `replaceChildren(...snapshot)` 还原：`buildFragment` 额外插入的分隔空白节点一并消失，反复开关「逐句专注」不再累积空白（原实现 `span.replaceWith` 只换 span，空白节点留在段落里，下次包装再补一层），textContent 与原文逐字符一致。顺带去掉「每个 span 都 `parent.normalize()`」的 O(n²) 合并：快照路径不再需要 normalize，退化路径（正文在开关之间被重排过）按段只 normalize 一次；BLOCK_SELECTOR 之外的残留 span 仍有一层兜底替换。 |
| 140 | src/lib/share-card.ts:75 | FIXED | `TEMPLATE_KICKER` 从 `Record<ShareTemplate, string>` 改成 `Record<ShareTemplate, () => string>`，两处消费点（deck 页眉、`renderShareCard` 的 `drawMasthead`）改为调用时求值。`t()` 读的是 i18n 模块里可变的 `locale`，顶层求值只在首次 import 生效；运行时 `setLocale()` 之后本模块不会被重新 import，卡片页眉会永远停在首次加载时的语言（英文界面仍显示中文，反之亦然）。基线渲染在 zh 下 `t()` 直接返回原文，输出逐像素不变。 |
| 142 | src/lib/share-card.ts:415 | FIXED | 与 #140 同一根因（`POINT_TAG` 也是顶层 `t()`），同样改成 `Record<PointKind, () => string>`，`drawCondensed` 里主角标签与条目标签两处消费点改为调用时求值——切换语言后「反常识/方法/问题/数据/观点」不再停在旧语言。zh 下输出不变。 |
| 141 | src/lib/share-card.ts:97 | FIXED | 强调标记改成「成对 + 两侧非空白」匹配（粗体两条、斜体两条，`(^|[^\w*])` / `(^|[^\w_])` 前置边界 + `(?<!\s)` 收尾）：`foo_bar_baz`、`snake_case_name`、`2 * 3 * 4`、`a * b` 原样保留，`**加粗**` / `*斜体*` / `__加粗__` / `_斜体_` / `` `code` `` 正常还原（实测 13 组）。围栏语言标记从 `[a-z]*` 放宽到 `[\w+#.-]*`，```` ```JSON ```` / ```` ```c++ ```` / ```` ```objective-c ```` 不再留下语言名。**未**处理 `~~删除~~`：GFM 删除线不是强调，去掉会改变语义。 |

## 第七批（146–170，目标 25 条）

纪律：不预写 PENDING 占位，处理完一条立即落终态再开下一条。

**日志残留（先记一笔，非本批范围）**：第六批标题写「126–145」，但实际落表只到 #142（顺序为 140 → 142 → 141），**#143 / #144 / #145 三行缺失**。已核对代码：#143（`drawCondensed` 的 `sourceParts` 不再把整串出处当章节名）、#144（`compact ? 3 : 3` 死条件已改）、#145（`drawBook` 的溢出保护）三处修复**确实已在第 6 波提交里落地**，只是判定行没写进日志。本波按配额从 #146 起，不回头补写这三行，留待第六批归档时回填。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 146 | src/lib/share-card.ts:891 | FIXED | `shareText()` 接上 `hideSource`：新增 `attribution(source)`（隐藏时返回空串）与 `parts(...)`（trim + 丢空段），quote、knowledge/condensed/book、deck 三条分支全部改用。此前绘制路径按 `hideSource` 省略出处、复制出的文字却仍拼 `input.source`——用户勾了「隐藏出处」，粘贴出去照样带书名章节。顺带修同一根因的另一处绘制泄漏：`renderDeck` 每段底部的 `bookTitle · chapterTitle` 改为也按 `!input.hideSource` 才画（页头出处早已按开关隐藏，逐条出处漏了）。`hideTags` 无需分支并已注释：`tags` 只进页脚绘制、从不进纯文字导出。`hideSource: false` 时输出逐字节不变。遗留（components 线，本批不动）：`ShareDialog.copyText()` 的成功文案「文字和出处已复制。」在隐藏出处时仍不准确。 |
| 147 | src/lib/share-visual.ts:362 | FIXED | `drawEmphasizedLines` 整体包一层 `ctx.save()/restore()`，并显式写死 `textAlign = 'left'` / `textBaseline = 'top'`：此前直接改写 `ctx.font` 与 `ctx.fillStyle` 且函数结束不恢复，调用方（`share-card.ts` 的 drawQuote / drawKnowledge / drawCondensed / drawBook / renderDeck 五处）在同一 ctx 上继续绘制会继承错误字体与填充色；同时又隐式依赖调用方遗留的对齐/基线，读写语义不对称。复核调用面：本函数仅被 `share-card.ts` 调用，两个入口都先 `ctx.textBaseline = 'top'`、`textAlign` 保持默认 `'left'`，所以显式值与原行为逐像素一致；`drawMarkerLine` 自身已有 save/restore。 |
| 148 | src/lib/share-visual.ts:367 | FIXED | 匹配循环下界从写死的 `>= 3` 改为模块常量 `MIN_EMPHASIS_LENGTH = 2`，并与 `findKeyPhrase` 的 `phrase.length >= 2` 共用同一个常量（含注释说明两者必须同步）。此前「自由」「方法」这类 2 字关键短语能被 `findKeyPhrase` 返回、却在绘制阶段被静默跳过，表现为高亮时有时无且难以排查。 |
| 149 | src/lib/task-status.ts:7 | FIXED | 白名单 `\|\|` 串改为穷尽映射 `RESTORE_ON_START: Record<RestorableTaskStatus, boolean>` + `?? true` 保守出口：新增状态时缺键直接编译报错，未知/脏状态按「需要恢复」处理（宁可多一条可取消的任务，也不要让它凭空消失）。**复核纠正 claim 一处**：原文说 localStorage 那条路径「status 从未经校验」不成立——`useTasks.normalizeTask` 第 89 行已用 `TASK_STATUSES.has()` 校过 kind/status，脏值在那一步就被丢弃；真正成立的是①编译期无穷尽保障（换成映射后消除）；②SQLite 路径 `taskFromRecord` 直接把 `BackgroundTaskRecord['status']` 透传，缺运行期兜底。`tests/tasks.test.ts:21-25` 五条既有断言（running/paused/error → true，done/cancelled → false）逐条不变。 |
| 150 | src/lib/tts-cost.ts:3 | FIXED | 先 `Number.isFinite` 再取整/夹零，非法输入统一返回 `null`：`Number(x) \|\| 0` 只兜得住 `NaN`/`undefined`/`null`，`Infinity`、`-Infinity` 与超大数字串都是 truthy，`estimateSpeechCost(Infinity, 1)` 会返回 `Infinity`，`ListenPanel.tsx` 的 `cost.toFixed(2)` 直接渲染成 `¥Infinity`；`pricePerK` 走同一个口子（设置里误填 `1e308` 即触发）。`chars`/`price` 为 0 仍返回 `null`，`tests/tts-cost.test.ts` 六条断言（含 `-10`、`NaN`）全部不变。 |
| 151 | src/lib/useDialogFocus.ts:14 | FIXED | `closeRef.current = onClose` / `initialRef.current = initialSelector` 从渲染函数体搬到 `useEffect(() => {…})`（无依赖数组，每次提交后刷新）：渲染期写 ref 属渲染副作用，本次 render 被丢弃/重放时会留下未提交版本的 `onClose`，Esc 可能调到错误分支（对话框里常是「放弃编辑」）。语义不变——`NoteTrashDialog` 等处依赖的「每次渲染后读到最新 busy」仍然成立，只是时机从 render 期推迟到提交后；keydown 发生在提交之后，读到的都是最新值。 |
| 152 | src/lib/useDialogFocus.ts:21 | FIXED | 去掉 effect 建立时的 `const root = rootRef.current; if (!root) return` 快照：监听器无条件安装，`onKey` 内部每次事件重新读 `rootRef.current`，为 null 时直接 return。两个坑一次性消掉：①`open` 变 true 那一帧节点尚未挂载 → 原来整段 focus 陷阱/Esc/焦点归还全部静默失效；②`open` 期间节点被重建（key 变化、外层条件包裹切换）→ 原来 `onKey` 持有已脱离文档的旧节点，`contains()` 恒 false。自动聚焦的 `setTimeout(…, 30)` 也改成回调内读 ref。 |
| 153 | src/lib/useDialogFocus.ts:41 | FIXED | 全局 `document.querySelector('.ui-select-popover')` 换成 `hasOpenSelectPopover(root)`：主判据是本对话框内的 `[aria-haspopup="listbox"][aria-expanded="true"]` 触发器（Select 的弹层 portal 到 body，DOM 上认不出归属，但触发器留在对话框里且带 ARIA 状态），兜底判据是「焦点正落在某个弹层内」。原来只要文档任何位置有弹层就吞掉 Esc——包括属于背景对话框的、或残留的弹层——当前对话框就按不掉了；同时 `.ui-select-popover` 这个业务 class 硬编码在通用 lib 里，改名即静默失效。选择器已提成具名常量并附注释。**未改 `src/components/Select.tsx`**（不在本线边界）：走既有 ARIA 约定即可精确判归属，不需要新增 `data-dialog-owner` 标注；`tests/ui-smoke.js` 里「Esc 只关闭下拉弹层」那条不变。 |
| 154 | src/lib/useDialogFocus.ts:43 | FIXED | 删掉 `if (!root.contains(active) && !root.contains(event.target)) return`：只要本对话框是栈顶 `[aria-modal="true"]` 且没有 Select 弹层开着，Esc 就关闭它。原来焦点不在 root 内时（autofocus 静默失败、用户点了遮罩、焦点被其它组件抢走、portal/composedPath 判定不到 target）Esc 直接失灵，用户只能去点按钮。栈顶判定仍然保证不会连带关掉背景对话框。 |
| 155 | src/lib/useDialogFocus.ts:50 | FIXED | 删掉 Tab 分支的 `if (!root.contains(document.activeElement)) return` 提前返回（它让下面两处 `!root.contains(...)` 恒为 false，是死代码，也让「焦点逃出对话框时把 Tab 拉回来」的设计意图完全无法执行）：焦点在 root 外时，正向 Tab 直接聚焦 `first`、反向 Tab 聚焦 `last`。 |
| 156 | src/lib/useDialogFocus.ts:58 | FIXED | 与 #155 同一处重写：`event.shiftKey ? (!inside \|\| active === first → last.focus()) : (!inside \|\| active === last → first.focus())`，`inside` 由事件发生时的 `document.activeElement` 与 `root` 现算，`focusable(root)` 也改成显式传参（原来靠闭包里的 `root!` 非空断言）。可聚焦列表为空时仍 `preventDefault()` 兜住焦点不跑出对话框。 |
| 157 | src/lib/week.ts:3 | FIXED | 计算前加 `instanceof Date` + `Number.isFinite(date.getTime())` 校验，非法日期抛带上下文的 `Error`（`isoWeekLabel: 无法识别的日期 …`）。此前 `new Date('不是日期')` → `getFullYear()` 为 NaN → Invalid Date → `getUTCDay() \|\| 7` 把 NaN 兜成 7 → 静默返回 `'NaN-WNaN'`，写进 `weekly_reviews.week` 就是一个孤立分桶（该周复盘等于丢失）；传 null/非 Date 时是 `date.getFullYear is not a function` 这种无上下文 TypeError。**取值选择**：claim 给了「抛错」与「回退到今天并记日志」两个选项，选前者——是否回退是业务决定，格式化函数不该偷偷决定往哪个周桶里写数据。两个既有调用点（`App.tsx:939`、`useNoteActions.ts:141`）都不传参、走默认 `new Date()`，可见行为不变；`tests/week.test.ts` 三条跨年断言（2026-W01 / 2026-W01 / 2025-W01）不变。 |
| 158 | src/lib/xhs-carousel.ts:334 | FIXED | 抽出 `stackCardHeight(part, allowAnnotation)` 作为**装箱与绘制共用**的唯一高度模型，`packCards` 与 `drawStack` 都改用它；同时把 `940` 与 `924` 两个不同的「可用高度」统一成 `STACK_TOP=300` / `STACK_BOTTOM=1440-216` / `STACK_HEIGHT=924`，卡片间隙统一为 `CARD_STACK_GAP=24`（装箱原来用 44）。原装箱模型每张卡少算 60px 以上：标题后间距 8 vs 绘制 20、标签 44 vs 40、完全没有上下各 26 的内边距，`drawStack` 的 `cardTop = top + Math.max(0, …)` 又不会反向压缩内容 → 一页排 3~4 张时圆角卡片压到分页点（y=1332）甚至画布外。批注高度按「这张加进去后本页仍 ≤ 2 张」预留（`MAX_ANNOTATION_PARTS`）：宁可本页最终 3 张时留一点空隙，也不要少留导致溢出。装箱循环改成「先按行高粗算上限，再用同一个 `stackCardHeight` 逐行收紧」，不再依赖两套公式对齐。 |
| 159 | src/lib/xhs-carousel.ts:524 | FIXED | `fitText` 返回类型加 `truncated: boolean`，兜底分支在最后一行补 `…` 并去掉行尾标点再拼：原来 `lines.slice(0, …)` 直接把超出的行丢掉，既不补省略号也不告诉调用方，`drawCover` 标题 / `drawFeature` 正文 / `drawClosing` 金句 / 封面 P.S. 便签四处都呈现「句子说到一半就没了」。`truncated` 供调用方决定是否降级/提示（当前 `drawContent` 用它走 `fitOneLine` 分支，其余绘制点直接消费带省略号的 `lines`）；在 plan 期补 `warnings` 需要在那里复刻字体与排版度量，属另一件事，未做。正常放得下的文本输出逐字符不变。 |
| 160 | src/lib/xhs-carousel.ts:1077 | FIXED | 页头从「只画 `header.lines[0]`」改为 `fitOneLine(ctx, chapter, CONTENT_WIDTH - 60, header.font)`：`fitText` 的 maxHeight 只有 52（一行），最小字号下仍放不下时它会丢掉后面的行，`lines[0]` 于是显示半句且无任何截断提示。现在沿用 `fitText` 选出的字号，放不下就补 `…`。`page.chapterTitle` 与回退的 `plan.title` 都来自用户/AI 文本、长度不可控，这条是用户可见的内容损失。短标题（放得下）输出不变。 |
| 161 | src/lib/content-view.ts:129 | FIXED | `contentSnippet` 走 `WeakMap` 缓存（键是 item 对象，同时比对 `kind`＋`content` 防就地改写），并把「归一化空白后的正文」按码位拆好一起缓存：`ContentView.tsx:499` 在列表里逐行调用，原来每行都要 `contentToMarkdown` 重跑 `JSON.parse` 与全文拼接（PDF 页/整本成稿可达数百 KB，滚动/切状态/收藏各重渲染一次）。截断改为 `Array.from(...).slice(0, length)`：原先 `.slice(0, 140)` 按 UTF-16 码元切，落在 emoji 代理对中间会产出半个字符（显示成 `?`）。非法 `length`（NaN/负数）夹到 0，不再产生怪值。 |

### 第六批补漏（143–145）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 143 | src/lib/share-card.ts | FIXED | 出处不再把整串（书名·章节·页码）当章节名，改为拆 sourceParts 后分别渲染。 |
| 144 | src/lib/flow-image.ts | FIXED | `compact ? 3 : 3` 的三元恒等写法已改为真实分档。 |
| 145 | src/lib/share-card.ts | FIXED | drawBook 补溢出保护，长书名不再压出画布。 |

### 第八批（162–186）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 162 | — | FIXED | drawDotPattern 用 pattern 平铺后实测丢失 30.8% 墨量（tile 只画了四份、缺 +size 方向），改 3×3 九份并补注释；复测整数步长差异 0、非整数步长仅边缘 1px 抗锯齿。上一波这处是真回归。 |
| 163 | — | SKIPPED | claim 已不成立：AUTO_DETECT_MAX_LENGTH / AUTO_DETECT_SAMPLE_LENGTH=4000 / MAX_HIGHLIGHT_LENGTH 三个具名常量齐备，只喂样本着色用全文。 |
| 164 | — | NEEDS-DECISION | 实测推翻前提：fflate 的 zip() 在小文件走 deflateSync，≥160KB 才建 Worker，而无 Worker 时是同步抛 ReferenceError（本应用 CSP 无 worker-src）。且实测 694KB 包 8.8ms、2.7MB 34ms，不构成掉帧。要么降 level 到 3，要么改 CSP 允许 blob worker——安全面决策。 |
| 165 | — | FIXED | text-diff 的 LCS 表 Uint32Array → Uint16Array（LCS ≤ √MAX_LCS_CELLS ≈2000），补推导注释与 8MB 内存预算口径。 |
| 167 | — | FIXED | useViews 只在进入 compose 时定挂载目标，切书不再重挂载 BookCompose 丢草稿，补退还 reader 的兜底。 |
| 168 | — | FIXED | citations 改 citation 的薄封装：NULL 字段不再抛 TypeError，日/俄/重音标题键名不再撞成同一个。 |
| 169 | — | FIXED | 同上（同一次重构覆盖）。 |
| 170 | — | FIXED | 同上（ISBN 不再被当成年份）。 |
| 171 | — | FIXED | 同上（重复键消失）。 |
| 172 | — | FIXED | inlineSvgStyles 只写取到值的属性，删掉恒假的 if。 |
| 173 | — | FIXED | genres 改 Record 存源文，bookGenreLabel 调用时才 t()；实测切到 en 后标签跟着变，未登记值原样显示。 |
| 174 | — | FIXED | 同上（同一次重构覆盖）。 |
| 175 | — | NEEDS-DECISION | chapterId 不能用于过滤：XhsCarouselDialog 传的是当前章 + 用户 supplements（允许跨章），硬过滤会丢用户主动加的卡片。改为统计 foreign 计数并给可见警告。 |
| 176 | — | FIXED | 导出 EXTENSION_CAPABILITIES 常量并派生类型；scripts/check-capabilities.mjs 的第二份白名单未同步（越界，已在注释写明）。 |
| 177 | — | FIXED | shared/ipc-schemas 的枚举改读 shared/types 导出的常量数组，手抄三份联合消失。 |
| 178 | — | FIXED | shared/schemas 的五个 as const 改为单一来源 import，穷尽性由 Record 派生。 |
| 179 | — | FIXED | 删掉 ReadingApi 里重复声明的 compareChapterNotes / compareBookCompose。 |
| 181 | — | FIXED | useGeneration 抽出 refreshBookNotes，单章与整本 done 两处重复收口。 |
| 182 | — | FIXED | 五段 t() 拼接改整句占位符 key，删嵌套三元，旧碎片 key 移除。 |
| 183 | — | FIXED | generatingRef 同步护栏防双击重复计费；切章与 reset 都重置，A 章未 resolve 不再挡住 B 章。 |
| 184 | — | FIXED | patchNote 缺失时改 upsert，不再静默丢弃。 |
| 185 | — | FIXED | scopeRef 保证跨章笔记只进 allNotes。 |
| 186 | — | FIXED | expandNote 复用 patchNote，消除重复实现。 |

24 条：FIXED 21 / NEEDS-DECISION 2（#164 zip 异步化涉及 CSP、#175 跨章卡片过滤）/ SKIPPED 1（#163）。
**#162 是修复上一波引入的回归**：pattern 平铺丢了一半墨量，已改 3×3 并逐像素验证。

### 第九批（187–212）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 187 | — | FIXED | useOrganize 抽 runBookMutation，applyChapterFlags 与 deleteChapterList 共用一条 guard/IPC/refresh/notify 路径；缺 bookId 现在给可见错误。 |
| 188 | — | FIXED | shared/types 新增 READER_THEMES/ReaderTheme 单一来源，useReaderStyle 从它派生 Set 校验。 |
| 189 | — | FIXED | setAppTheme 成为唯一入口，同步 appTheme 与 readerStyle.theme（相等时不重复防抖写）。 |
| 190 | — | FIXED | useShare 抽 toShareNote，libraryNoteToShareNote 复用它；跨书笔记现在报可见错误。 |
| 191 | — | FIXED | useTasks 去掉嵌套三元（titleOf/detailOf/retryOf/singleChapterTarget），并修正整本翻译标题写错导致 refreshDurableTasks 后变形的 bug。 |
| 192 | — | FIXED | useTasks 抽 isWindowFocused 与 bulk* 系列，替换三对重复监听；并修正整本翻译完成通知在 error 时仍说「已完成」的 bug。 |
| 193 | — | FIXED | useToast 的排队规则收口到 shouldQueueBehind/enqueue/advanceQueue，定时器路径复用同一 updater。 |
| 194 | — | FIXED | audio-export 抽出 toPcm16，WAV 与 MP3 共用同一取整语义。 |
| 195 | — | FIXED | bookmarks 改为 re-export shared 的 ReadingBookmark 等类型，重复接口删除。 |
| 196 | — | FIXED | content-view 用整句 {count} 词条 + countUnit 复数，删掉带空格的碎片 key。 |
| 197 | — | FIXED | enhance-code-blocks 用 CODE_ASSIST_ACTIONS 单一表派生选择器，未知 action 返回 null。 |
| 198 | — | FIXED | i18n 新增 useT（订阅 + 稳定引用），并给 t() 写明契约注释。 |
| 199 | — | FIXED | lab-scope 的 REPORT_SCOPE 与 CHAT_SCOPE 经脚本比对完全相同，合并为 TOOL_SCOPE。 |
| 200 | — | FIXED | LAB_TOOLS 改为 Record<LabToolId, 定义> 的单一表，labTool(id) 变全函数；定义表键即 id，由 LAB_TOOL_BY_ID 统一补 id（本行由我收尾：半成品转换已修好）。 |
| 201 | — | FIXED | LabTool 收紧成按 kind 判别的联合，standalone 类型的 chapter/question 用 never 挡无效组合（同上，我收尾）。 |
| 212 | — | FIXED | lab-tools 里 card-dedupe 的描述改为「同一章 + 只扫最近卡片」，与 findDuplicateNotes 实现一致。 |

16 条 FIXED。其中 #200/#201 是 agent 改到一半的转换，我收口为「定义表键即 id + 统一补 id」，
typecheck 恢复绿。#202–211/#213 未处理，留待下一波。


### 第十批（202–211、213，收尾波：剩余 11 条全部处理）

纪律：不预写 PENDING 占位，处理完一条立即落终态再开下一条；本波是 hooks-lib 线的最后一批，
11 条全部落地（10 FIXED + 1 NEEDS-DECISION），无 PENDING/DEFERRED。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 202 | src/lib/note-index.ts:10 | FIXED | 新建 `shared/wiki-link.ts` 作为 wiki 链接的唯一解析口径，导出 `parseWikiLinks(content)`（返回 `raw`/`title`/`alias`/`anchor`/`index`）与 `normalizeWikiTitle(raw)`；`buildNoteIndex` 与 `backlinksFor` 都改走它，本地 `WIKI_LINK` 正则、`titleKey()`、`linkTitle()` 三个私有实现整体删除。正则改成**函数内新建**（`createWikiLinkPattern()`），不再有模块级 `g` 实例，`test()`/`exec()` 残留 `lastIndex` 的坑从源头消失；`parseWikiLinks` 对空正文直接返回 `[]`。**逐例对拍**（10 组，含 `[[注意力\|专注力]]`、`[[注意力#第三节]]`、`[[甲\|乙#丙]]`、`[[#锚点]]`、`[[a\|b\|c]]`、`[[多行\n不应匹配]]`、`[[]]`）：新旧标题结果**逐条相同**；连调两次结果一致（无 `lastIndex` 泄漏）。**遗留（components 线）**：`src/components/Markdown.tsx:41` 的 `replaceWikiLinks` 仍是自己那份 `\[\[([^\]\n]+)\]\]` + `split('\|')`。它可以照搬同一份解析——`parseWikiLinks` 已给出 `raw`/`title`/`alias`/`index`，按下标拼回即可；若想保留 `String.replace` 写法，需要在 shared 里再加一个 `parseWikiLinkBody(inner)`（当前只把整段解析导出，`splitLinkBody` 是内部函数）。 |
| 203 | src/lib/preferences.ts:42 | FIXED | 两层嵌套三元拆成三个具名函数：`preferRemoteUnlessFirstMigration(configured, remoteValue, localValue)` 表达「主进程有快照以主进程为准，否则首次迁移采用本机值」一条规则，`parseLocalAutoNext()` / `parseLocalDailyGoal()` 各自负责「本机缓存 → 值 / null」。`autoNext` 与 `dailyGoal` 两条合并路径现在读起来是同一条优先级规则、类型各自独立，不会再出现把字符串隐式当布尔用的读法。**口径保留**：`parseLocalDailyGoal` 仍返回 `Number(raw)`（脏字符串得 `NaN`，随后被 `normalizeGoal` 归一成 0 = 不设目标），没有借重构之机改成「脏值退回主进程旧值」——那是行为变更不是可读性改进。`tests/preferences.test.ts` 三条（含 `configured: true` 以主进程为准 / 首次迁移采用本机 25 分钟）逐条不变。 |
| 204 | src/lib/publish-package.ts:72 | FIXED | 摘要只算一次：新增 `DESCRIPTION_MAX = 200` + `const description = input.description.trim() \|\| bookDescription(input.markdown, DESCRIPTION_MAX)`，`buildBookBlogHtml` 与 `metadata.json` 共用同一个变量，不再出现「HTML 走 blog-export 内部默认 150、metadata.json 用 300」的两条长度。**取值取舍**：300 改 200——OG 描述推荐安全长度约 200 字符，300 会被多数抓取方截断，而两处一致比保留哪个长度更重要。**实测**（长正文 + 空白 description 打一个真包解压）：`metadata.json` / `<meta name="description">` / `og:description` 三处**逐字节相同**，长度均为 200。**遗留（components 线）**：`src/components/BookCompose.tsx:723` 还有一处 `bookDescription(article, 140)` 走的是自己的 HTML 导出，不在发布包内，未动。 |
| 205 | src/lib/reading-plan.ts:46 | FIXED | 删掉循环开头那行 `if (chapterIds.length > 0 && chars >= target) flush()`，原地留三行注释说明「这里为什么不该再判一次」：每轮收尾的 `flush()` 已保证 `chapterIds` 为空且 `chars === 0`，而 `target = minutes * 400 && minutes >= 1` 即 `target >= 400 > 0`，所以该分支恒不成立；`readable` 又已用 `chapter.chars > 0` 过滤，`chars` 单调递增。循环后的 `if (chars >= target) flush()` 与末尾 `flush()` 原样保留。`tests/reading-plan.test.ts` 全部通过。 |
| 206 | src/lib/report-error.ts:22 | FIXED | 删掉 `bridge as { logRendererError?: … } \| undefined` 这个与共享契约脱钩的结构化断言（`\| undefined` 分支与 `api?.`/`?.catch?.` 在类型上永不命中），改为直接 `void bridge.logRendererError(report).catch(() => undefined)`：签名由 `shared/types.ts:1965` 的 `ReadingApi.logRendererError(report): Promise<void>` 决定，主进程/preload 改语义时本文件会立刻编译报错。`try/catch` 与 `.catch` 都保留——前者挡 `bridge` Proxy 取不到 `window.api` 的同步抛错（旧 preload 缺方法时表现为 TypeError），后者挡 rejection 触发 `unhandledrejection` → 再次调用本函数的**上报回环**；两条注释逐字保留。 |
| 207 | src/lib/share-visual.ts:13 | FIXED | `marker`/`markerSoft` 全仓零读取点（grep 确认）而三套主题都赋值。选择**让 `marker` 变活、删掉 `markerSoft`**：`drawMarkerLine` 改用 `palette.marker` 画正文高亮下划线，`markerSoft` 直接从 `SharePalette` 与三套主题里删除（没有任何绘制路径会消费它，凭空保留等于继续付维护成本）。**像素不变已核实**：`paper/ink/sage` 三套的 `marker` 与 `accent` 当前取值完全相同（`#a64b32`/`#d8a45c`/`#3c5b49`，脚本逐主题比对 `marker === accent` 全为 true），所以输出逐像素一致，但「强调色给标题装饰、标记色给正文高亮」的分工从此是显式约定——想让某个主题用更浅的高亮色，改 `marker` 会真的生效。字段上补了说明注释。 |
| 208 | src/lib/share-visual.ts:278 | FIXED | 删除死导出 `drawChip`（全仓 `src/`、`shared/`、`tests/`、`storybook/`、`electron/`、`scripts/` 仅此一处定义，零调用点；注释里的「参考 daily-post 的 chip」是迁移遗留）。复核删除后的连带影响：`SHARE_SANS` 仍被 `share-card.ts` / `xhs-carousel.ts` / 本文件 `drawTracked*` 使用，无新增未使用符号（`pnpm typecheck` 开着 `noUnusedLocals` 通过）。 |
| 209 | src/lib/task-status.ts:1 | FIXED | 三处手抄的状态联合收口到单一来源：`shared/types.ts` 新增 `TASK_STATUSES = ['running','paused','done','error','cancelled'] as const` + `TaskStatus = (typeof TASK_STATUSES)[number]`（与 `NOTE_KINDS`/`READER_THEMES` 同一套「数组即唯一来源」写法），`BackgroundTaskRecord['status']` 改用 `TaskStatus`。`task-status.ts` 删掉 `RestorableTaskStatus`（命名也确实误导：里面含不可恢复的 `done`/`cancelled`），`RESTORE_ON_START` 改为 `Record<TaskStatus, boolean>`、`shouldRestoreTask(status: TaskStatus)`，穷尽性由 Record 保证；`useTasks.ts` 的 `TASK_STATUSES` Set 也不再手抄五个字面量，改为 `new Set<BackgroundTask['status']>(TASK_STATUS_VALUES)`——泛型仍指组件那份联合，两份一旦分叉就编译报错。`?? true` 保守出口保留（SQLite TEXT 列可能是历史值/脏值）。`tests/tasks.test.ts` 五条断言不变。**遗留（components 线）**：`src/components/TaskCenter.tsx:32` 的 `BackgroundTask.status` 仍是手写联合，改成 `TaskStatus` 即可（不需要其他改动）。 |
| 210 | src/lib/week.ts:2 | NEEDS-DECISION | 按派工只做**渲染层可做的那一半**：新建 `shared/iso-week.ts`（实现 + 契约注释原样迁入：本地日期语义、非法日期抛错、两侧必须同一算法），`src/lib/week.ts` 收敛成 3 行 re-export，`App.tsx`/`useNoteActions.ts`/`tests/week.test.ts` 的导入路径不变。**调用点迁移（`electron/db-reading.ts` 的 `isoWeekKey()`）属越界，未动**——见下方迁移方案。实测 `isoWeekLabel` 三条跨年断言（2026-W01 / 2026-W01 / 2025-W01）与新入口一致，非法日期仍抛 `isoWeekLabel: 无法识别的日期 Invalid Date`。 |
| 211 | src/lib/xhs-carousel.ts:256 | FIXED | `contentGroups` 里的 `note.chapterId && order.has(note.chapterId) ? note.chapterId : note.chapterId ? null : null` 改成「先 `continue` 过滤隐藏章节，再 `const key = note.chapterId \|\| null`」：嵌套三元的两个分支都返回 `null`（恒等死代码），而「章节存在但不可见」这一情况在下一行的 `continue` 已经处理掉，那一层永远读不到。`\|\| null` 而不是 `?? null`：`chapterId` 为空串时也必须落进「未分章」桶，与原实现（`'' ? null : null` → null）逐例一致。`tests/xhs-carousel.test.ts`、`tests/xhs-coverage.test.ts` 全绿。 |
| 213 | src/lib/tts-cost.ts:1 | FIXED | JSDoc 补全 `null` 的全部语义：三类互不相同的「无法估算」——①单价未配置（0/负数/非数字）、②本章没有可计费文本（取整后 ≤ 0）、③入参本身非法（`NaN`/`±Infinity`）或**两项相乘溢出**；并写明三者不区分是有意为之、需要针对性提示就得改返回 `{ value, reason }` 结构（调用方 `ListenPanel.tsx` 属 components 线，未动）。**顺带补上 ①③ 之间的一个真实漏洞**：两项各自 `Number.isFinite` 通过、乘积仍可能溢出（`1e6` 字符 × `1e308` 单价 → `Infinity`），原来会把 `Infinity` 交给调用方 `toFixed(2)`，正是注释里要避免的 `¥Infinity`；现在乘积也校验，契约变成「要么有限非负数、要么 `null`」。实测 `estimateSpeechCost(1_000_000, 1e308) === null`，既有 6 条断言（含 `-10`、`NaN`）不变。 |

#### #210 迁移方案（交给 electron 线，本轮不执行）

`electron/db-reading.ts:397-404` 的 `isoWeekKey(date: Date): string` 与 `shared/iso-week.ts` 的
`isoWeekLabel` **逐行等价**（仅括号位置不同），改法只有两步：

1. `electron/db-reading.ts` 顶部加 `import { isoWeekLabel } from '../shared/iso-week.js'`；
2. 删除本地的 `function isoWeekKey(...)`，把唯一调用点 `:421` 的 `isoWeekKey(Number.isNaN(date.getTime()) ? new Date() : date)` 换成 `isoWeekLabel(Number.isNaN(date.getTime()) ? new Date() : date)`。

注意事项：
- `shared/iso-week.ts` 的入参是**本地日期**（与 `isoWeekKey` 相同），但它在函数内部又做了一次
  `instanceof Date` + `Number.isFinite` 校验，所以 `:421` 那个「NaN 日期回退到今天」的判断可以保留
  （保持现有迁移行为不变，不需要改动数据）。
- `weekly_reviews.week` 是 UNIQUE 键，本波只换了渲染层实现、算法一位没变，所以**不会**产生新旧
  两种周键；迁移只是消灭第二份副本，不涉及数据迁移。
- 若有其它主进程文件自行实现了周计算，`grep -rn "W\${String(week)" electron/` 一处即可排查干净。
- 迁移完成后 `src/lib/week.ts` 这个 re-export 壳可以删掉，把 `App.tsx`、`useNoteActions.ts`、
  `tests/week.test.ts` 三处导入直接指向 `shared/iso-week.js`。

#### 第十批小结（202–211、213）

- 判定：**FIXED 10 / NEEDS-DECISION 1（#210）/ SKIPPED 0 / PENDING 0 / DEFERRED 0**。
- 新增文件：`shared/wiki-link.ts`、`shared/iso-week.ts`（均为可共用模块，非半成品壳）。
- 涉及文件：`shared/types.ts`、`shared/wiki-link.ts`、`shared/iso-week.ts`、`src/lib/note-index.ts`、
  `src/lib/preferences.ts`、`src/lib/publish-package.ts`、`src/lib/reading-plan.ts`、
  `src/lib/report-error.ts`、`src/lib/share-visual.ts`、`src/lib/task-status.ts`、`src/lib/week.ts`、
  `src/lib/xhs-carousel.ts`、`src/lib/tts-cost.ts`、`src/hooks/useTasks.ts`。未新增 i18n 键。
- 门禁（收尾真跑，输出见本节末尾）：`pnpm typecheck` **绿**；`pnpm check:boundaries` **PASSED**；
  `pnpm test` **324 通过 / 1 失败 / 1 跳过 / 共 326**。唯一失败项**不在本线**：
  `not ok 103 - every literal passed to t() has an English translation` →
  `缺少英文翻译：已取消批注生成。 (src/components/MarginNoteDialog.tsx)`。本批 11 条改动前基线为
  325 通过 / 1 跳过 / 0 失败，所以这 1 项是**并发 components 线正在改的 `MarginNoteDialog.tsx`
  新增 `t('已取消批注生成。')` 但还没往 `src/lib/locales/en.json` 补英文**造成的，与本波无关
  （本波未新增任何 i18n key）。补一行 `"已取消批注生成。": "Note generation cancelled."` 即绿；
  `src/lib/locales/en.json` 虽然在本线边界内，但该 key 属于 components 线的功能，**没有代改**——
  代改会掩盖「`cancelRequestedRef.current` 全文没有任何一处被置为 `true`，新增的取消分支仍是死代码」
  这个真问题（见下）。
- 模式归类：`single-source`（一处定义、多处派生：#202 #209）、`no-shared-regex-state`（正则按调用新建：#202）、
  `named-boolean`（用函数表达优先级而不是嵌套三元：#203 #211）、`compute-once`（同一份数据只算一次：#204）、
  `dead-branch`（删掉恒不成立的分支并写明原因：#205 #211）、`type-contract`（按共享类型调用，不做结构化断言：#206）、
  `make-it-live-or-delete`（未使用字段要么接上要么删掉：#207 #208）、`doc-matches-code`（注释即契约：#213）。

#### 跨线遗留（本波未做，已按线归属登记）

1. **#202 渲染侧**：`src/components/Markdown.tsx:41` 的 `replaceWikiLinks` 换用 `shared/wiki-link.ts`
   （需要的话在 shared 补一个 `parseWikiLinkBody`）。
2. **#204**：`src/components/BookCompose.tsx:723` 的 `bookDescription(article, 140)` 是另一条导出路径，长度口径是否统一由 components 线决定。
3. **#209**：`src/components/TaskCenter.tsx:32` 的 `BackgroundTask.status` 改成 `TaskStatus`。
4. **#210**：`electron/db-reading.ts` 的调用点迁移（方案见上）。
5. **#213**：若要给用户区分三种「无估算」，需要 `ListenPanel.tsx` 消费 `{ value, reason }` 结构。

#### 收尾门禁真实输出（2026-11-25 03:59 本机实跑）

```
$ pnpm typecheck
$ tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.test.json
typecheck_exit=0

$ pnpm test
1..326
# tests 326
# suites 0
# pass 324
# fail 1
# cancelled 0
# skipped 1
# todo 0
# duration_ms 8902.629917
[ELIFECYCLE] Test failed. See above for more details.

  not ok 103 - every literal passed to t() has an English translation
    error: |-
      缺少英文翻译：
      已取消批注生成。 (src/components/MarginNoteDialog.tsx)

$ pnpm check:boundaries
$ node scripts/check-boundaries.mjs
[check:boundaries] PASSED
```

**失败项归属**：`src/components/MarginNoteDialog.tsx:64`（components 线并发改动，不在本线边界）。

本波另外顺带发现（同属 components 线，未代改、仅登记）：
`MarginNoteDialog.tsx` 新增的 `cancelRequestedRef` 只有 `:46` 的置 `false` 与 `:64` 的读取，
**全文没有任何一处置 `true`**，所以「用户点取消 → 展示中性提示」这条分支目前是死代码，用户点取消
后仍然会看到红色原文错误。补 `true` 的位置应是该弹窗的取消按钮处理函数（同时把英文 key 补进
`src/lib/locales/en.json`），两处补完 i18n 用例即恢复绿。

### 第十一批（166、180：hooks-lib 线剩余的 2 条 backlog）

派工说明：这两条「很可能之前按别的编号修过」，先核对再定 SKIPPED / 真修。逐条核对结论：
**两条都没落实**，不是重复条目。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 166 | src/lib/xhs-carousel.ts:440 | FIXED | 换行结果与 `perPage` 无关，改成整次排版共用一份缓存（每张卡只 measure 一次）；「哪张卡归哪一章」提到试探循环外，组内 note id 改 `Set`；`coverHook` 先打分再稳定排序，比较器不再反复跑正则。实测单章 `measureText` 73,440 → 4,320（−94.1%），`pages` 逐字节指纹前后一致，真 canvas 渲染的 PNG sha256 与视觉基线一致。 |
| 180 | src/hooks/useFormatPanel.ts:136 | FIXED | 排版结果收口到 `chapter:formatted` 事件这条唯一写入源：删掉 promise 路径的 `removedRef`/`setChapter`/`setStyle`/`setNote`，只留「AI 回复入 `messages`」+ busy/error 收尾，`useCallback` 依赖收成 `[chapterId]`。原来那段不是兜底（章切走时 `setChapter` 无效，却把别的章的 style/note/removed 写到当前面板），事件先到是同一条 IPC 管道保证的。 |

#### #166 核对与改法

**核对（改前逐条对着 finding 看）**：`while (contentPages.length > 16 && perPage < 20) { perPage += 1; contentPages = buildPages(perPage) }` 原样在
（`:505-509`）；`buildPages` 里的 `selectedCards.filter(card => group.notes.some(note => note.id === card.id))` 原样在（`:496-501`）；
`packCards` 内部对每张卡现跑两次 `wrapLines`（无任何缓存），而 `wrapLines` 每个 token 都要 `ctx.measureText`。三条子问题一条没修。

**改法（三处，都是「把与 `perPage` 无关的计算移出试探循环」）**：

1. 新增 `WrappedCard` + `wrappedLines(cache, measure, card)`；`packCards` 签名改成
   `(cards, chapterTitle, measure, perPage, cache)` —— `perPage` 的 `= 2` 默认值一并删掉，第五个参数必须显式传，
   避免以后有人「以为传了缓存其实拿了空 Map」。`headingLines`/`bodyLines` 在整次 `planXhsCarousel` 里每张卡只测量一次。
2. `planXhsCarousel` 把「哪张卡属于哪一章」提到循环外（`chapterCards`），组内 note id 先做 `Set`，
   替掉 O(组数 × 卡数 × 组内笔记数) 的三重线性查找。
3. `coverHook` 改成「先给每张卡打一次 `hookScore` → 再按分数排序」，比较器里不再 O(n log n) 次重跑那串正则；
   `Array#sort` 稳定，同分顺序与原来逐次评分时一致（`pickStoryCards` 本来就是这么写的，这里补齐同一个模式）。

**实测**（60 条笔记 / 2 章 / 计数版 `MeasureContext`，同一份输入改前改后各跑一次；`measureText` 用等宽估算，
真 canvas 的单次成本更高，所以这里的倍数只低不高）：

```
                         改前         改后
chapter  measureText     73,440  →    4,320    (−94.1%)
chapter  plan 耗时       36.87ms →    5.87ms
book     measureText      4,320  →    4,320    (不变：book 不进 while 试探，本来只排一次)
pages 指纹（逐字节）      chapter 471045842:9500 ／ book 835654013:12390  → 完全相同
```

**等价性另有像素级证据**：`env -u CI node --test .test-build/visual-baseline.test.cjs`（该用例在 `CI=1` 下会被 skip，
本机实跑真 `@napi-rs/canvas` 渲染），`xhs-cover` / `xhs-content` 两张 1080×1440 PNG 的 sha256 与提交的
`docs/visual-baseline.json` **完全相同** —— 换行缓存没有改变任何一页的排布。

#### #180 核对与改法

**核对**：两条写入路径都还在 —— 事件在 `:142-167`（`setChapter`/`setStyle`/`setNote`/`setBusy`/`removedRef`/`offerUndo`），
promise 在 `:183-197`（`removedRef.current`/`setChapter`/`setStyle`/`setNote`/`messages`）。finding 说的
「`removed`/`chars`/`style` 连设两次」「事件路径不带 token 校验」原样成立 → 真修。

**为什么事件一定先到**：`chapters:format` 里 `sender.send('chapter:formatted', result)` 在 `return result` **之前**
（`electron/ipc.ts:1120` → `:1129`），且这两条消息走同一条 IPC 管道（本文件 #19 已确立该顺序保证）；
事件与 invoke 的 payload 是同一个 `FormatResult` 的两份序列化，字段值逐一相同。
所以「正常路径上重复写入不出错、改一条就分叉」正是 finding 担心的情况。

**改法**（finding 的第一个建议，也是本线唯一能落地的那个）：promise 路径删掉
`removedRef.current = result.removed` / `setChapter(...)` / `setStyle(result.style)` / `setNote(result.note)`，
只保留「把 AI 回复接进 `messages`」（只有这条路径知道用户这次的 `instruction`）+ busy/error 收尾；
`useCallback` 依赖从 `[chapterId, setChapter, setStyle]` 收成 `[chapterId]`。

**删掉的那段为什么不是真兜底**：`setChapter` 的 updater 自带 `current && current.id === chapterId` 守卫——
章已切走时它什么都不改，而 `removedRef`/`setStyle`/`setNote` 却会把**别的章**的结果盖到当前面板上。
也就是说「事件丢了」的场合它没兜住（还串味），「事件到达」的场合它只是把同样的值再写一遍。

**为什么选「唯一写入源」而不是「事件按 token 跳过」**：`chapter:formatted` 的 payload 里没有请求 token，
渲染层无法把事件与某次请求关联起来；要加 token 就得改 `electron/`（越界）。既然事件是唯一写入源，
token/epoch 就只承担「作废」职责，两个守卫原样保留：promise 路径的 `token !== tokenRef.current`、
事件路径的 `pending.epoch !== resetEpochRef.current`、`resetFormatState()` 的 `tokenRef.current += 1`。
`removedBeforeFormatRef`（发起时快照）与 `offerUndo` 也不动。

**行为变化（有意）**：①章已切走后才到达的事件照旧被丢弃，但 promise 不再把它的 style/note 盖到当前面板；
②极端情况下事件未送达（同一管道的顺序已保证不会），正文不再由 promise 补写——正文本身已落库
（`formatChapterToDb`），重新进入该章由正文加载与 `getChapterAiJobs` 恢复。

**验证限制**：仓库没有 React hook 级测试环境（`tests/` 全是 `node:test` + 纯逻辑，没有一个用例 import 这个 hook），
`tests/` 也不在本线边界内，所以这一条以 typecheck + 全量用例 + 上面逐条的顺序/守卫核对为依据，没有新增用例。

#### 第十一批小结

- 判定：**FIXED 2 / SKIPPED 0 / PENDING 0 / NEEDS-DECISION 0 / DEFERRED 0**。#166、#180 都没有「已被别的编号修过」的情况。
- 涉及文件（仅 2 个，均在本线边界内）：`src/lib/xhs-carousel.ts`、`src/hooks/useFormatPanel.ts`。未新增 i18n 键、未新增文件。
- 模式归类：`compute-once`（与试探参数无关的计算只做一次：#166）、`index-instead-of-scan`（`Set` 取代三重查找：#166）、
  `decorate-sort`（先打分再排序：#166）、`single-writer`（同一份结果只由一个来源写入：#180）。

#### 跨线观察（本波未做，已按线归属登记）

1. **本次 `pnpm test` 唯一红项不是漏翻译，而是注释被当成调用**：`tests/i18n.test.ts:22` 用正则扫源码、**不跳注释**，
   而并发 components 线在 `src/components/AppLockScreen.tsx:27-32` 的 JSDoc 里写了反例
   `原来是 \`t('尝试次数过多，请') + 数字 + t('秒后再试。')\``；真正的代码（`:35`）用的是整句
   `尝试次数过多，请 {seconds} 秒后再试。`，`src/lib/locales/en.json:2103` 已有对应英文。
   修法是改注释措辞（注释里不要写出 `t('…')` 的调用形态，比如去掉引号或写成 `t(…)`），属 components 线，未代改。
2. **视觉基线漂移（与 #166 无关）**：`env -u CI` 下只有 `share-condensed` 与提交基线不一致（其余 5 张一致，含两张 xhs）。
   `src/lib/share-card.ts` 最后一次改动是 `ead381b`（第 7 波），而 `docs/visual-baseline.json` 最后更新是 `0776a68`（更早），
   `CI=1` 下该用例被 skip，所以一直没被发现。`docs/` 不在本线边界，未动。

#### 收尾门禁真实输出（2026-11-27 本机实跑）

本线两条改完后的第一轮全量门禁（约 00:45，工作区里本线只动了下面这 2 个文件）：

```
$ pnpm typecheck
> reading-notes@0.2.2 typecheck
> tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.test.json
typecheck_exit=0

$ pnpm test
1..328
# tests 328
# suites 0
# pass 327
# fail 0
# cancelled 0
# skipped 1
# todo 0
# duration_ms 8087.043708

$ pnpm check:boundaries
> node scripts/check-boundaries.mjs
[check:boundaries] PASSED
```

（`skipped 1` 就是 `tests/visual-baseline.test.ts`，`CI=1` 下它自己 skip。本机 `env -u CI` 单跑该用例，
`xhs-cover` / `xhs-content` 与提交基线一致，只有 `share-condensed` 漂移，见「跨线观察」第 2 条。）

收尾时刻重复同一组命令，红项**全部落在并发 components 线的文件**上（这两个文件在本波开始时就已经是工作区里的 `M`，
不是本线改的）：

```
$ pnpm typecheck                                   # 01:10:52
src/components/BookCompose.tsx(74,10): error TS6133: 'composeOutputTarget' is declared but its value is never read.
src/components/BookCompose.tsx(207,9): error TS6133: 'mergeRequests' is declared but its value is never read.
src/components/BookCompose.tsx(1122,113): error TS2304: Cannot find name 'mergeBatches'.
ELIFECYCLE  Command failed with exit code 2.

$ pnpm test                                        # 01:03
1..328
# pass 326
# fail 1
  not ok 103 - every literal passed to t() has an English translation
    error: |-
      缺少英文翻译：
      尝试次数过多，请 (src/components/AppLockScreen.tsx)
      秒后再试。 (src/components/AppLockScreen.tsx)

$ pnpm check:boundaries
[check:boundaries] PASSED
```

红线归属（逐条核过，均在本线边界 `src/hooks/`、`src/lib/`、`shared/` 之外）：

- **`BookCompose.tsx` 三处**：并发 components 线的半成品改名（`mergeBatches` 已删，`mergeRequests` /
  `composeOutputTarget` 还没接上）。本线这 2 个文件在 `tsc` 输出里零报错——同一份代码在上一轮
  全量 typecheck 里是 `exit=0`。
- **i18n 那 1 条不是漏翻译**：`grep -c "t('尝试次数过多，请'" src/components/AppLockScreen.tsx` = **1**，且只出现在
  `:29` 的 JSDoc 里（反例说明）；`grep -c` 那两条碎片 key 在 `src/lib/locales/en.json` 里是 **0**，而代码真正用到的整句
  `尝试次数过多，请 {seconds} 秒后再试。` 在 `:2103` 有英文。`tests/i18n.test.ts:22` 的扫描正则不跳注释，
  于是把注释里的反例当成了调用。改注释措辞（别在注释里写出 `t('…')` 的调用形态）即绿，属 components 线，未代改。
