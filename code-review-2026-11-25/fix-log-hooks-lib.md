# hooks-lib 待修清单处理记录

清单：`code-review-2026-11-25/fix-queue/hooks-lib.md`（35 条，critical 0）
范围：`src/hooks/`、`src/lib/`（另含清单第 1–2 条的 `shared/`）。
基线：`pnpm typecheck` 仅剩 PublishDialog 两个错误（属 components 线）；`pnpm test` 除本文件末尾注明的既有失败外全绿。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 1 | shared/deep-link.ts:20 | FIXED | 抽出不抛异常的 `decodeSegment`，非法百分号编码返回 null → 整条畸形 `thinread://` 链接按无效丢弃，主进程不再因外部链接闪退。 |
| 2 | shared/schemas.ts:158 | FIXED | 主题清单改为 `READER_THEME_FLAGS satisfies Record<ReaderStyle['theme'], true>` 再 `z.enum(READER_THEMES)`，补回漏掉的 `night`；以后类型加主题而这里没补会编译期报错。 |
| 3 | src/hooks/useBookshelf.ts:82 | FIXED | `openChapter` 加 `chapterSeq` 请求序号：只有最新一次请求能写章节/划线/进度并关 loading，`clearBook` 作废在飞请求，连点目录不再被旧章节覆盖。 |
| 4 | src/hooks/useBookshelf.ts:154 | FIXED | `refreshBook` 整体 try/catch 并 `notify` 错误；`openBookAt`/`openBook` 拆出 `openBookCore` 返回 `{ok,target}`，`openBook` 现在返回是否真的打开成功。 |
| 5 | src/hooks/useFormatPanel.ts:110 | FIXED | 新增 `resetEpochRef`/`pendingFormatRef`：「还原原文」推进 epoch 并先 `cancelFormat`，之后到达的旧 `chapter:formatted` 事件直接丢弃，不再静默撤销用户的还原。 |
| 6 | src/hooks/useGeneration.ts:169 | FIXED | `cancelGeneration` 改 try/catch/finally，取消失败写入 `error`，界面一定退出「生成中」并可再次操作。 |
| 7 | src/hooks/useNoteActions.ts:74 | FIXED | `saveLabReport` 增加 `SaveReportOptions{kind,week}`：只有显式 `weekly-review` 才覆盖周复盘；靠标题猜出来的先查 `listWeeklyReviews`，本周已有则只存笔记并提示；两步写入改成先笔记后复盘。 |
| 8 | src/hooks/useNoteActions.ts:138 | FIXED | 撤销回调改读 `currentRef` 里的当前书/章节：还在同一本书才 `refreshNotes`，否则只把恢复出来的笔记插回本地列表，不再把旧章节列表写回当前章节。 |
| 9 | src/hooks/useNoteStore.ts:21 | FIXED | `refreshNotes` 增加 `requestSeq`，`await` 之后只有最新请求可以写 `notes`/`allNotes`（与第 10、11 条同一处重复发现）。 |
| 10 | src/hooks/useNoteStore.ts:21 | FIXED | 同上：请求序号守卫覆盖「快速切章」时序，旧章节结果不再覆盖新章节（重复条目）。 |
| 11 | src/hooks/useNoteStore.ts:21 | FIXED | 同上；另外 `resetNotes` 会推进序号，作废还在飞的查询，避免它回来后把笔记写回空状态（重复条目）。 |
| 12 | src/hooks/useOrganize.ts:51 | FIXED | `classifySeq` + `classifyRunningRef` 做重入与过期防护（连点不再重复花 AI 调用），`resetOrganize` 作废在飞请求并复位 `classifying`，切书后旧建议不会写回面板。 |
| 13 | src/hooks/useReaderSession.ts:100 | FIXED | 改 `Promise.allSettled`：只把真正删成功的 id 从本地划线里移除，部分失败提示「部分划线没删掉，请重试。」，不再留删不掉的幽灵划线。 |
| 14 | src/hooks/useReaderStyle.ts:45 | FIXED | 持久化改由 `readerStyle` 变化时的防抖 effect 统一驱动（含直接走 `setReaderStyle` 的字号 +/-），新增 `loadStyleForBook()` 显式载入且不回写旧书。 |
| 15 | src/hooks/useReaderStyle.ts:74 | FIXED | `saveStyle` 的 rejection 被 `.catch` 接住：`reportRendererError` 落日志 + 把 `pendingSave` 放回并 2s 退避重试一次，不再静默丢排版设置。 |
| 16 | src/hooks/useToast.ts:27 | FIXED | 当前提示与排队提示合并成单一 state，入队全部在 updater 纯函数里完成，StrictMode 双调用不再把同一条 info 排两次。 |
| 17 | src/hooks/useToast.ts:38 | FIXED | 提示被关闭或被错误抢占时同步清空 `pending`，不再有「迟到」或永久滞留的幽灵提示。 |
| 18 | src/hooks/useTranslation.ts:131 | FIXED | 订阅 `onAiJobUpdate`：translate 任务状态非 `running` 时复位 `translating`/`progress`（主进程取消后不会再发 error 事件），取消/失败不再永久卡在「翻译中」；`cancel()` 自身也做同样收尾。 |
| 19 | src/hooks/useViews.ts:55 | FIXED | `openCompose` 加 `composeSeq` 代数守卫 + `openBook` 返回值校验 + try/catch：打开失败或期间已切走时留在原视图，不再挂载一本书没打开的成书页。 |
| 20 | src/lib/audio-export.ts:145 | NEEDS-DECISION | 未改代码。要真正压掉峰值（parts ~259MB + merged ~259MB + WAV 130MB + base64 173MB + MP3 chunks 叠加到 GB 级）必须改架构：边解码边写入预分配缓冲、用 Blob/ObjectURL 替代 WAV base64 副本，并调整 `combineAudioSegments` 的返回契约（wav ArrayBuffer + 两个 base64 字符串），调用方 ListenPanel / 导出链路要跟着改。属于跨文件重构，按本轮边界只记录不落地。
| 21 | src/lib/book-compose.ts:43 | FIXED | 先判断 `artifact.content` 能否解析成对象：结构化但 `markdown` 缺失/空白时返回 null（界面走「该版本无正文」），只有解析失败才按旧版纯文本兜底。JSON 原文不会再被当正文，保存时也不会把它写成新版本。
| 22 | src/lib/citation.ts:12 | FIXED | 改为单次正则替换的 `BIBTEX_ESCAPES` 表，一并转义 `\`（→`\textbackslash{}`）、`{}`、`&`、`%`、`#`、`_`；单遍替换避免分步把 `\textbackslash{}` 里的大括号再转义一遍，反斜杠不再破坏闭括号。
| 23 | src/lib/citations.ts:8 | FIXED | `yearOf` 只接受 4 位年份且限定 1000–2999（先匹配 `YYYY` 形态的日期片段），取不到时输出 APA 惯用的 `n.d.`，不再把 ISBN/时间戳里的 `1234`/`1730` 当年份、也不再固化「当前年份」这个假事实。
| 24 | src/lib/citations.ts:29 | FIXED | bibtex 字段改用与 `citation.ts` 一致的 `bibtexEscape`（转义而非删除）：`\`、`{}`、`&`、`%`、`#`、`_` 全部转义，`%` 不再吃掉后面内容，`Field {A} Theory` 也不丢原信息。
| 25 | src/lib/export.ts:31 | FIXED | 卡片标题改由 `oneLineHeading`（压成单行、去掉行首 `#`、截断 60 字）生成，空标题回退正文首句；正文始终作为段落输出。不再把整段正文压成一行塞进 `###`。
| 26 | src/lib/i18n.ts:18 | FIXED | 新增 `applyLang()` 并在模块初始化时调用一次，`<html lang>` 冷启动即与持久化语言一致；`langAttribute()` 收敛映射，`setLocale` 短路分支也会纠正一次，且有 `typeof document` 守卫（node:test 下 import 不炸）。
| 27 | src/lib/lab-scope.ts:17 | FIXED | 改为 `Record<LabToolId, LabScopeKind>` 穷举映射（报告与对话各一份）：`devils-advocate`/`book-club` 归章、`author-roundtable` 归书，其余库级工具从 fail-open 的 `'all'` 收窄为 `'library'`；新增 LabToolId 漏写会编译期报错。
| 28 | src/lib/listen-script.ts:124 | FIXED | `isContinuation` 不再要求 `current.text` 非空：`A：` 独占一行时，下一行正文会接进同一轮话轮；拼接时避免多余空格。空标签对白不再整段静默丢失。
| 29 | src/lib/mermaid-fence.ts:13 | FIXED | 正则换成逐行状态机：闭合围栏只需「同字符且长度 ≥ 开启围栏」，并感知外层围栏、反引号 info string、闭合行不能带 info；不再出现跨围栏的超长 `source`（此前会把中间正文整段删掉）。≤3 空格缩进仍按 CommonMark 处理，更深缩进不提取（保内容不误删）。
| 30 | src/lib/publish-package.ts:85 | FIXED | 新增 `decodeCover()`：校验 `data:image/*;base64,` 形态、base64 字符集与长度，`atob` 后校验非空；失败抛本地化提示「封面数据无效，请重新生成封面后再导出。」，不再把 DOMException 原文抛给用户，也不会写出 0 字节 cover.png。
| 31 | src/lib/reading-plan.ts:10 | FIXED | 新增 `parseReadingPlanDateKey()` 严格校验 `YYYY-MM-DD`（含 2 月 30 日这类回读校验），非法输入以今天为基准；`offset` 非有限值按 0 处理，`readingPlanDateKey` 对 Invalid Date 兜底。计划日期不再变成 `NaN-NaN-NaN` 并写回数据库。
| 32 | src/lib/reading-stats.ts:37 | FIXED | `readStored()` 区分「空」与「损坏」（JSON 解析失败 / 根不是对象 / days·books 结构非法）；损坏时 `addReadingSeconds` 只把增量交给数据库、不覆盖写本地缓存，并先把原始串备份到 `…-bak`，由 `hydrateReadingStats` 以数据库快照修复，不再用单条增量冲掉历史。
| 33 | src/lib/report-error.ts:25 | FIXED | 上报改成 `void api?.logRendererError?.(report)?.catch?.(() => undefined)`：异步 rejection 被就地吞掉，不再触发 main.tsx 的 unhandledrejection 监听（那会再次调用本函数形成上报回环），同步抛错仍由外层 try/catch 兜住。
| 34 | src/lib/sentence-focus.ts:17 | FIXED | `wrapSentences` 改为按 childNodes 重建：文本节点切句进 span，`<br>` 节点原样保留（不再用 `textContent` 重建而丢掉诗歌/地址类换行）。
| 35 | src/lib/sentence-focus.ts:37 | FIXED | `splitSentences` 同时返回每句的 `leading` 分隔文本与整段 `trailing`，重建时按原样插回，段落的 `textContent` 与原文一致（此前 `；`、中文句号后的空格、换行全被吞，破坏文本偏移定位与复制）。
