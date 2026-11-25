# electron 待修清单处理记录

清单：`code-review-2026-11-25/fix-queue/electron.md`（74 条，其中 critical 2 条）
基线：`pnpm typecheck` 通过；`pnpm test` 295 pass / 1 skip / 0 fail。

| # | 文件:行 | 判定 | 说明 |
|---|---------|------|------|
| 1 | electron/db-books.ts:236 | FIXED | mergeBooks 在 DELETE 源书前把 reader_marks/bookmarks/reading_positions 的 book_id 一并改成 target.id，避免级联删除；tests/data-safety.test.ts 扩展了回归用例。 |
| 2 | electron/parsers/url.ts:112 | FIXED | 改为 `redirect:'manual'` 逐跳（≤5 跳）校验 Location 后再请求，并对最终 `response.url` 复校；图片下载走同一函数。 |
| 3 | electron/ai/classify.ts:129 | FIXED | 广告判定改为「标题命中 或 正文命中且 chars<1500」；版权标题正则加 `^` 锚定，不再把《ISBN 与版权管理》判成版权页。 |
| 4 | electron/ai/classify.ts:277 | FIXED | 批次循环内单批失败只把该批交给本地规则并记录错误，全部批次都失败才整体抛出；部分失败通过 ClassifyResult.error 上报。 |
| 5 | electron/ai/code-assist.ts:77 | FIXED | 抽出 `extractFixedCode` 返回 `{code, matched}`（`parseFixedCode` 保持原签名不变），`askCode` 只接受 JSON/围栏代码或「仍像代码」的兜底文本，纯散文不再覆盖用户正文。 |
| 6 | electron/ai/format.ts:87 | FIXED | 失败分段回退时对 `segments[index]` 调用 `restoreDataImages(..., prepared.images)`，不再残留无 src 的 img 占位。 |
| 7 | electron/ai/format.ts:91 | FIXED | `verifyIntegrity` 只传模型自己声明的移除项，参考文献长度不再重复扣减。 |
| 8 | electron/ai/jobs.ts:55 | FIXED | 落盘包 try/catch 并 warn，持久化错误不再传导给任务主流程。 |
| 9 | electron/ai/limiter.ts:33 | FIXED | `acquire(signal?)` 支持排队中取消（从队列摘除并 reject），trace.ts 传入调用方 abortSignal；不再有取消后仍占位的问题。 |
| 10 | electron/ai/models.ts:46 | FIXED | Anthropic 允许空 Base URL 走官方端点兜底；preset.baseUrl 也做 trim。 |
| 11 | electron/ai/note-images.ts:59 | FIXED | `isVisionError` 收窄为明确的能力类短语白名单，限流/413/网关错误不再被误判成切换模型。 |
| 12 | electron/ai/notes.ts:1134 | FIXED | 关闭视觉后对同一半章重试一次；仍失败时置 `splitFailed`，不再静默少半章还写缓存。 |
| 13 | electron/ai/provider.ts:27 | FIXED | providerOptions 的 key 统一用 provider id（与 createOpenAICompatible 的 name 一致）；tests/provider-options.test.ts 中自证型断言改为断言 key 等于 provider id。 |
| 14 | electron/ai/relation-candidates.ts:277 | FIXED | 章节文本归一化移到循环外只做一次；预算截断处补注释说明策略。 |
| 15 | electron/ai/replay.ts:26 | FIXED | readBody 支持 URLSearchParams/ArrayBuffer/TypedArray，其余无法读取的形态显式报错（仅在开了录制/回放时读 body）。 |
| 16 | electron/ai/replay.ts:49 | FIXED | 回放改用 `fs.promises.readFile`（ENOENT → 缺记录错误），JSON 解析失败/字段缺失都带文件路径报错。 |
| 17 | electron/ai/section-rewrite.ts:28 | FIXED | 检查 `finishReason === 'length'` 并抛可读错误，截断结果不会被应用到正文。 |
| 18 | electron/ai/session-summary.ts:76 | FIXED | 补上 `providerOptions: nonThinkingProviderOptions(config)`。 |
| 19 | electron/ai/share-copy.ts:100 | FIXED | 补上 `providerOptions: nonThinkingProviderOptions(config)`，避免 800 token 预算被思考占满导致 JSON 截断。 |
| 20 | electron/ai/trace.ts:267 | FIXED | `tracedGenerateObject` 全仓零调用点，按清单建议删除（连同 generateObject import 与死类型），消除无超时/无取消的旁路。 |
| 21 | electron/ai/translate.ts:212 | FIXED | 逐元素校验非空字符串，空元素视为本次尝试失败；错误信息区分「非合法 JSON」与「长度/内容不合法」。 |
| 22 | electron/ai/tutor.ts:110 | FIXED | 回退条件收窄为「不支持结构化输出」类错误；流式与回退共享同一 90s 预算（feynman 路径同样处理）。 |
| 23 | electron/ai/xhs-coverage.ts:51 | FIXED | 预算裁剪改为显式循环，记录被跳过/被截断章节数并写入 note，`checkedChapters` 不再虚高。 |
| 24 | electron/ai/xhs-coverage.ts:97 | FIXED | 解析失败与「没有漏点」分开处理，解析失败时 note 明确提示重试并带出响应片段。 |
| 25 | electron/ai/xhs-coverage.ts:109 | FIXED | 章节标题匹配不上时 chapterId 返回 null（不再硬挂第一章）；id 改为 `chapterTitle+point` 的稳定哈希，重复检查不会重复建卡片。 |
| 26 | electron/backup.ts:159 | FIXED | 元数据损坏或缺侧车时整轮跳过 blob 清理（宁可留垃圾，不删备份独占的书文件）。 |
| 27 | electron/book-translate.ts:161 | FIXED | worker 循环体整体包 try/catch，worker 永不 reject；异常只记录，不重复计数。 |
| 28 | electron/database.ts:14 | FIXED | 先置空模块状态再 try/catch close 并 warn，清理流程不会被打断。 |
| 29 | electron/db-books.ts:281 | FIXED | splitBook 迁移章节时同步更新 reader_marks/bookmarks/reading_positions 的 book_id（chapter_trash 的 payload.book_id 只影响回收站展示，restore 以行上的 book_id 为准）。 |
| 30 | electron/db-books.ts:1023 | FIXED | replaceBookChapters 删除章节前快照划线/书签/阅读位置，重建后按引用原文→章节标题回挂。 |
| 31 | electron/db-books.ts:1128 | FIXED | 书籍回收站快照纳入 reader_marks/bookmarks/reading_positions/note_embeddings，恢复时同步插入。 |
| 32 | electron/db-content.ts:46 | FIXED | pruneArtifactVersions 的候选集排除 `status='adopted'` 与 `applied_note_id IS NOT NULL` 的版本，已落地成笔记的来源引用不再被剪断。 |
| 33 | electron/db-merge.ts:71 | FIXED | 9 个分区各自 catch：失败只 `ROLLBACK` 并把「<分区>合并失败：<原因>」写进新增的 `MergeSnapshotResult.errors`，其余分区继续走，已合并计数不再随异常丢失。 |
| 34 | electron/db-merge.ts:145 | FIXED | 新增 `pickCols()` 统一取「快照列 ∩ 本地列」；books/chapters/notes/pdf_annotations/bookmarks 在交集为空时跳过并 warn，不再拼出 `INSERT INTO t () VALUES ()`；本地表也补 `hasTable(conn, …)` 校验；`tableColumns`/`hasTable` 的 catch 改为 `logWarn`。 |
| 35 | electron/db-merge.ts:176 | FIXED | pdf_annotations/bookmarks 改用 `pickCols` + 新增 `cellValue()` 给 NOT NULL 列（page/x/y/width/height/note/color/scroll_*/created_at/updated_at 等）兜底；reading_positions 的 scroll_ratio/scroll_top/updated_at 也改用兜底取值，旧快照缺列不再触发约束失败回滚分区。 |
| 36 | electron/db-merge.ts:346 | FIXED | weekly_reviews 插入前按 id 查 `week`：id 与本地其他周冲突时改用 `crypto.randomUUID()`，不再撞主键回滚整段；title/content/created_at/updated_at 走 `cellValue` 兜底 NOT NULL。 |
| 37 | electron/db-notes.ts:960 | FIXED | `updateNote` 在 quote 规范化后发生变化时把 `quote_verified` 写 0（SQL 里显式带该列），`verifiedRate`/导出链路不再吃到过期「已验证」标记。 |
| 38 | electron/db-pdf.ts:53 | FIXED | 改成先夹尺寸再把左上角夹进 [0,1-尺寸]（x=1.4/width=0.5 → x=0.5），标注整块留在页面内；tests/pdf-annotations.test.ts 的断言同步改为新的正确语义（并加 x+width<=1 断言）。 |
| 39 | electron/db-reading.ts:196 | FIXED | `saveReadingPosition` 的 upsert 改成 `page = COALESCE(excluded.page, reading_positions.page)`，滚动保存不再把 `saveReadingPage` 记录的 PDF 页码抹成 NULL。 |
| 40 | electron/db-reading.ts:242 | FIXED | `normalizeReadingMap(value, keyPattern?, maxSeconds = MAX_DAY_SECONDS)`：books 维度改用 `MAX_TOTAL_SECONDS`（单本书读几百小时不再被截成 48h），并给 books 的 key 加 `BOOK_ID_PATTERN` 形态校验。 |
| 41 | electron/db-reading.ts:370 | FIXED | `migrateWeeklyReviewNotes` 先按 `ORDER BY updated_at, rowid` 把旧笔记按周分组，同周多条合并成一条（`\n\n---\n\n` 分隔）再写入；已存在同周复盘时把缺少的旧内容追加进去，不再 `INSERT OR IGNORE` 静默丢内容。 |
| 42 | electron/db.ts:610 | FIXED | `backupDatabaseTo` 改为「VACUUM 到 `<target>.staging-<pid>-<uuid>` 再原子 rename」，VACUUM 失败时上一份备份仍在；拒绝根路径与指向目录的目标，清理 staging 用 `force` + 不走 TOCTOU 的 `existsSync` 判断。目录白名单仍由调用方（备份目录 / `os.tmpdir()`）决定，db.ts 里拿不到 dataDir，故未在此处强制。 |
| 43 | electron/db.ts:697 | FIXED | `shared/schemas.ts` 的 `notesArtifactSchema` 改用 `generatedNoteSchema`（完整 Note 是其超集），AI 生成后应用的快照不再必然「格式异常」；`tests/data-safety.test.ts` 新增用例：用 `saveLabArtifact` 写入真实产物形状再 `applyContent(id, \'source\')`，断言笔记落库。 |
| 44 | electron/db.ts:699 | FIXED | 新增 `db-notes.listChapterNotes(chapterId)`，`applyContent` 的笔记撤销快照改为按章节取 AI 笔记，`item.bookId` 为 null 时也不会出现「快照为空但 replaceAiNotes 照样删」的不可撤销删除。 |
| 45 | electron/diagnostics.ts:69 | FIXED | 新增 `attempt(label, fn)`：`listBooks` / `getSettingsView` / `getDataHealth` / `getSchemaVersion` 各自兜底，失败时在 system.json 对应区块写 `{ error }`，诊断包总能产出。 |
| 46 | electron/e2e-real.ts:75 | FIXED | 幽灵书清理：`insertBook` 之后整段包进 `try`，`finally` 里 `deleteBook(book.id)`；`filePath` 改成 `path.join(os.tmpdir(), 'thinread-e2e-real.txt')`。 |
| 47 | electron/eval-real.ts:145 | FIXED | `runRealBookEval` 新增第三个参数 `debugDir`（默认仍是 `cwd/docs`，调用方可改到数据目录）；写文件前 `mkdirSync(recursive)`，文件名改成 `raw-<章节序号>-<step>-<startedAt>.txt` 不再互相覆盖，写入失败只 `console.warn` 不中断评测。 |
| 48 | electron/html.ts:220 | FIXED | `li` 的符号清理只作用于**第一个文本子节点**（`contents().first()` + `replaceWith`），不再 `node.text(...)` 重写整个 li，`<em>/<strong>/<code>/<img>` 与嵌套列表不再被销毁。 |
| 49 | electron/image-understanding.ts:164 | FIXED | `understandImageInChapter` 在模型返回后重新 `getChapter()` 取最新正文再插入（并重新判断「已理解」标记/图片是否还在），120s 等待期间的编辑不再被旧快照覆盖；`signal` 已 abort 时直接抛错。未做内容版本号乐观校验（需要 schema 层支持），同章多图并发回写的窗口收窄但未完全消除。 |
| 50 | electron/import.ts:172 | FIXED | 新增 `rollbackImport(bookId, bookDir)`：先 `deleteBookRow`（章节/笔记随外键级联）再删目录，`fs.rm` 加 `.catch()`；`importBookFile` / `importScannedPdf` / `importTextBook` / `importUrlBook` / `importHighlightEntries` 五个回滚点统一走它，不再留悬空书。 |
| 51 | electron/ipc.ts:377 | FIXED | `cancelAllAiJobs()` 补上 `activeOcr?.controller.abort(); activeOcr = null` 与 `activeImport?.abort(); activeImport = null`，恢复备份/整库拉取前先停掉 OCR 与导入。 |
| 52 | electron/ipc.ts:1166 | FIXED | `chapters:format-book` 的 IIFE 整体包进 `try`：`upsertBackgroundTask` 移入 try，heartbeat 改为可空变量，`finally` 里 `clearInterval` 并复位 `activeFormat/activeFormatBookId`，`catch` 里 `logErrorEvent` + 写失败任务状态 + 补发 `book:format:done`；`formatted/failed/skipped` 提升到 try 外层供 catch 使用。 |
| 53 | electron/ipc/extras.ts:65 | FIXED | `sync:webdav-pull` 与 `sync:pull` 对齐：先 `cancelAllAiJobs()`（已含 OCR/导入），`await pullWebDavSnapshot(...)` 之后 `setTimeout(reload, 250)` 重载渲染进程。 |
| 54 | electron/logger.ts:40 | FIXED | `write()` 前统一 `sanitizeExtra()`：`api key/token/secret/password/passphrase/authorization/cookie/credential` 等键值写 `[redacted]`，值按 `MAX_STACK_CHARS` 截断、数组取前 20、对象深度 ≤3；`extra` 不再能覆盖 `at/level/scope/message`（展开顺序改为 extra 在前）。 |
| 55 | electron/main.ts:510 | FIXED | 新增 `runIsolated(name, run, cleanup)`：先跑 cleanup 再 `app.exit(exitCode)`，smoke / e2e-real-notes / eval-real-book / e2e-real / eval-real 五个模式统一走它；`--write-sample` / `--import` 改为记录 exitCode 后退出，`--write-diagnostics` 与 `--import` 补 `closeDatabase()`。临时目录不再泄漏、WAL 有正常关闭机会。 |
| 56 | electron/opds.ts:92 | FIXED | `OpdsEntry` 增加 `origin`（`listOpds` 里写入 `base.origin`），`importOpdsBook` 只有 `url.origin === entry.origin` 时才附带 Basic 凭证，acquisition 指向第三方镜像/CDN 时不再泄露账号口令。「拒绝私有网段/localhost 下载」未做：本地 Calibre 之类 OPDS 服务是合法用法，属于产品决策。 |
| 57 | electron/opds.ts:96 | FIXED | 新增 `readBodyWithLimit()`：用 `response.body` 逐块累加，超 `MAX_BYTES` 立刻 `reader.cancel()` 并报错，不再先 `arrayBuffer()` 全读进内存；`content-length` 只作为提前拒绝的参考（缺失/NaN 也安全跳过）；文案由常量派生。 |
| 58 | electron/parsers/epub.ts:62 | FIXED | 新增 `safeDecodeComponent()`，`decodeURIComponent` 抛 `URIError`（`100%.png`、`%zz`、结尾 `%`）时退回原串，坏 href 不再让整本 EPUB 导入崩掉。 |
| 59 | electron/parsers/highlights.ts:107 | FIXED | `meta` 只在 `lines[1..]` 内查找并记录索引（`metaIndex`），标题行不再被当成元信息行；`bodyStart` 用 `metaIndex + 1` 计算，划线不会再被误判成「想法」或丢掉正文起点。 |
| 60 | electron/parsers/pdf-chapters.ts:41 | FIXED | 页码先 Math.floor 再去重，浮点页码不再产生重复/错位章节。 |
| 61 | electron/parsers/pdf-ocr.ts:187 | FIXED | 页数超限分支补 child.kill('SIGKILL')，并在 finally 兜底 kill，子进程不再残留。 |
| 62 | electron/parsers/pdf-vision.ts:153 | FIXED | runPool 改 Promise.allSettled + 失败即停领新任务（失败态用对象持有，避开 TS never 收窄）。 |
| 63 | electron/parsers/pdf-vision.ts:332 | FIXED | 视觉失败时仅 aborted 向上抛，其余 console.warn 后降级，不再把限流/单页失败升级为整本失败。 |
| 64 | electron/parsers/pdf.ts:129 | FIXED | 图表页内联图加上限：最多 60 页、单图 600KB，超限跳过并记日志。 |
| 65 | electron/parsers/pdf.ts:240 | FIXED | renderPdfPages 清理只匹配自己产出的 page-*.jpg，不再递归删除调用方传入的目录。 |
| 66 | electron/parsers/pdf.ts:242 | FIXED | 子进程 stdout 改 ignore、stderr 截断 4KB、超时补 SIGKILL。 |
| 67 | electron/parsers/text-book.ts:0 | FIXED | 参考文献标题拆 strong/weak 两档：weak 仅整行命中才算，Note:/注释：/Index of Subjects 不再吃掉正文；补合并标题与漏判。 |
| 68 | electron/parsers/url.ts:0 | FIXED | 入库层净化：import.ts 的 importUrlBook 在 persistParsedBook 前对每章 html 过 sanitizeChapterHtml；html.ts 的 <a> 改写加 safeLinkTitle 只放行 http/https/mailto；parseUrl 移除清单补 object/embed/template/frame 等。新增 tests/url-import-sanitize.test.ts。 |
| 69 | electron/parsers/url.ts:24 | FIXED | 上一轮 parseIpv6/isPrivateIpv4/isPrivateIpv6 已覆盖去方括号、::ffff: 映射、fc00::/7、fe80::/10、CGNAT、.local/.internal，本轮核对确认，未再改。 |
| 70 | electron/parsers/wechat-reading.ts:169 | FIXED | 多行笔记改「noteStarted && !pendingBlank && !HIGHLIGHT_PREFIX 持续追加」，去掉吞行逻辑；补 2 条测试。 |
| 71 | electron/pdf.ts:20 | FIXED | mkdtemp/写文件/建窗口整体 try/finally，新增 32MB html 上限，临时目录不再泄漏。 |
| 72 | electron/pdf.ts:34 | FIXED | 补 will-navigate 白名单（仅允许自己写出的 file URL）+ onBeforeRequest 取消 http/https/ws/wss/ftp 子资源，finally 卸载拦截器。 |
| 73 | electron/reader-style.ts:25 | FIXED | reader-style 白名单纳入 night，兜底改 DEFAULT_READER_STYLE.theme，修掉 {fontSize:18} 回落 paper 的不一致。 |
| 74 | electron/readwise.ts:135 | FIXED | readwise 划线文本等于书名时不再整条丢弃（兜底改 body || highlight）。 |
