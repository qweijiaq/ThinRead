# electron low/performance 处理记录（21 条）

清单：`code-review-2026-11-25/fix-queue-lowperf/electron.md`

判定取值：`FIXED` / `SKIPPED`（已优化或误报）/ `LOW-VALUE`（纯理论收益，不改）/ `NEEDS-DECISION`（需产品决策或跨进程契约变更）

性能条目的额外口径：每条的「改前→改后」必须是可复现的测量（脚本模拟也算），
否则在说明里写明「无法在本地稳定测量」+ 理由。测量脚本一律跑在 `/tmp`，不进仓库。

| 序号 | 位置 | 判定 | 改前→改后 | 说明 |
|------|------|------|-----------|------|
| 1 | electron/ai/models.ts:67 | FIXED | 50MB 响应体：拉取字节 50MB→3MB、堆增量 +51.8MB→≈0、耗时 38ms→4ms（`/tmp` 脚本用 mock fetch 生成 50×1MB 流，A/B 同一份 body） | 新增 `readBodyCapped(response, maxBytes)`：走 `response.body.getReader()`，超限即 `reader.cancel()`，解码走 `TextDecoder({stream:true})`。错误分支只读 4KB（原来整读再截 160 字符），成功分支读上限 1MB，超限直接报「响应超过 1024KB」而不是拿被截断的 JSON 去 `JSON.parse`。列表加 `MAX_MODELS_LISTED=500` 上限并在 `error` 通道提示「共 N 个模型，只列出前 500 个」（渲染层本来就是 `error` 行显示，不新增契约）。 |
| 2 | electron/ai/note-images.ts:139 | FIXED | 8 张 2200×2200 真实 JPEG（@napi-rs/canvas 现造）：`8×prepareNoteImages([单个])`（= 旧串行语义）中位 99ms → 一次调用 `prepareNoteImages(8 张)` 中位 69ms，**1.43×**（5 轮，`/tmp` 脚本）；选中结果逐张一致、`dataUrl` 全部释放 | 改成「3 路并发的滑动窗口 + 按原始顺序结算」：`startJobs()` 维持最多 `PARALLEL_IMAGE_JOBS=3` 个在飞，每用掉一个配额补起一个；配额判定（`used < max` / `totalBytes + bytes <= MAX_TOTAL_IMAGE_BYTES`）仍在结算端串行执行，语义与旧实现完全一致（压缩失败/太小/超预算不占配额，后面的图仍能补上，所以候选名单**不能**按 `max` 预切——那会让几张装饰图标吃掉整章配额）。并发上限取 3 而不是全铺开：单张解码位图几十 MB，8 张同时解码会把主进程内存顶满。循环头加 `signal.aborted` 提前 `break`（取消后不再遍历剩余图片对象；`break` 本身不产生可测 ms 差异，属控制流保证，功能上 `dataUrl` 仍全部释放）。补了 `max` 语义注释（跨章节共享的剩余配额 vs 内部 `used`）。 |
| 3 | electron/ai/notes-cache.ts:172 | FIXED | 同一套种子（40 个 6 小时前的 `*.tmp` + 1 个过期 `.json` + 1 个 `undeletable.json` 目录 + 1 个新鲜 `.json`）：改前残留 tmp **40→40**、上报 removed **2**（其中 1 个 unlink 失败仍计数）；改后残留 tmp **40→0**、上报 removed **41**（= 40 tmp + 1 json，目录那个不再计入）（`/tmp` 脚本 A/B，旧实现逐字复现） | 过滤条件放宽到 `/\.(?:json|tmp)$/i`；`.tmp` 用更短的 `PRUNE_TMP_TTL_MS=1h`（残片不是有效条目，但可能是「正在写」的那一个）；`unlink` 改成 try/catch 内 `removed += 1`，删失败不再虚报。顺带把 `'notes' / 'notes-checkpoint'` 字面量换成已有的 `NOTES_DIR` / `NOTES_CHECKPOINT_DIR` 常量。 |
| 4 | electron/ai/notes-prompts.ts:32 | FIXED | 42 个分块生成 `condensePrompt`（同一章 84k 字英文）：**8.6ms → 0.93ms**（省 7.67ms/章，约 9×）；同一正文与内容相同的另一份字符串判定结果一致（`/tmp` 脚本，命中/失效两条路径对比） | `detectSourceLanguage` 加「最后一次入参」memo（`text === lastText` 命中即为引用比较 O(1)），实际计算移到 `detectSourceLanguageUncached`。没有改成「调用方预算一次后传参」：`languageDirective(args)` 是导出函数、另有 translate.ts / book-translate 直接调 `detectSourceLanguage`，加字段会把「一章一次」的责任摊到所有调用方；memo 只在多份正文交替时退化成不命中（与改前同速）。代价是最多多驻留一章正文的引用，已写进注释。 |
| 5 | electron/ai/notes.ts:351 | FIXED（收益有前提，见右） | 40 个分块、每次写盘 12ms（序列化+writeFile+rename 量级），用**真实** `createCoalescedWriter` 与逐字复现的旧链对比，按分块间隔分三档：间隔 1ms（6 路 worker 几乎同时完成）写盘 **40→5 次**、序列化总量 **25.7MB→2.5MB**、结尾等排空 **526ms→22ms**；间隔 25ms / 200ms 写盘 **40→40 次**、总量 **13.4MB→13.4MB**（`/tmp` 脚本）。**结论：真实流水线里分块间隔是秒级，写次数不会下降**——可测收益只落在「同一波并发完成」和「结尾排空」两处。 | 抽出 `createCoalescedWriter(write)`（`request()` 置脏、`drain()` 补写循环、`flush()` 等最终态落盘）替换原来「每次 `.then` 都全量写一次」的链；`await checkpointWrite` → `await checkpointWriter.flush()`。旧链在 6 路并发下会把同一波 6 次进度写成 6 次全量盘，且结尾要一次排空 40 个写入。**没做**：把 O(n²) 真正消掉需要改存储格式（append-only JSONL 或按分块分文件），会动到 `readNotesCheckpoint` 的格式与 `tests/notes-cache.test.ts` 的契约，超出最小 diff，留 `NEEDS-DECISION`。 |
| 6 | electron/ai/tutor.ts:95 | FIXED | 模拟「用户在 50ms 后再点一次追问」（假模型调用 300ms 才返回）：被顶掉那一轮**跑完的模型调用 2→1**、被 abort 的请求 0→1；不同章节互不影响（`/tmp` 脚本，改前直接复现两次独立 `AbortSignal.timeout(90_000)`） | `askChapter` / `evaluateExplanation` 的入参加可选 `signal`，内部 4 处 `AbortSignal.timeout(remainingMs)` 换成 `requestSignal(args.signal, remainingMs)`（`AbortSignal.any([外部 signal, 内部 timeout])`）。另加 `createRequestSlot()`：按 `senderId:chapterId:kind` 收敛「同一章只保留最后一次」，`begin()` 中止上一轮、`finish()` 只清理自己那一条。**为什么是主进程侧收敛、不是加 `tutor:ask-cancel` 通道**：渲染层 `src/` 不在本次边界内，新通道没人调就等于没修；而「点重新生成/切章」正是同一章重发的场景，主进程侧收敛足以覆盖。渲染层 `regenerateLast` 已经用 `sessionRef` 丢掉旧请求的回包与报错，所以被中止的旧请求不会弹出错误提示。 |
| 7 | electron/app-lock.ts:17 | FIXED | 5 次解锁尝试（10ms 心跳探针量事件循环最长停顿）：**108.4ms → 11.3ms**（≈心跳粒度）；顺序耗时 149ms → 154ms（异步只是把等待挪出主线程，单次并不会更快）；语义回归：正确口令 true / 错误口令 false / 连续 5 次失败后抛「尝试次数过多」（`/tmp` 脚本，A/B 都是 `app-lock.ts` 里的真实函数：`verifyAppLockGuarded` vs `verifyAppLockGuardedAsync`） | 新增 `deriveAsync()`（`crypto.scrypt` 回调版，跑在 libuv 线程池）与 `verifyAppLockAsync` / `createAppLockAsync` / `verifyAppLockGuardedAsync`；退避逻辑抽成 `assertNotBlocked()` + `recordFailure()` 供同步/异步两版共用，计数仍在主线程 `await` 之后串行累加，并发不会漏计。`settings.ts` 的 `verifyAppLockPasscode` / `setAppLockPasscode` 改为 async（IPC handler 本来就是 async，`preload` 契约 `Promise<boolean>` 不变，渲染层 `await bridge.verifyAppLock(...)` 也不用改）。**同步版 `verifyAppLock` / `createAppLock` / `verifyAppLockGuarded` 保留**：`tests/app-lock.test.ts` 是同步用例且在本次边界外，删掉就会红灯。 |
| 8 | electron/book-translate.ts:138 | FIXED | branch 模拟（6 章、第 3 章译完那一刻取消、随后「继续」）：已落库 **2→3 章**、继续时要重译 **4→3 章**（少付一整章的模型费用）（`/tmp` 脚本模拟 save/abort 先后顺序；真实端到端测量需要真实模型端点 + 真实 SQLite 库，本机跑不出稳定数字） | `saveChapterTranslation` 提到 `signal.aborted` 判空之前：`translateChapter` 已经把整章译完、费用也付了，取消时不再把结果丢掉。落库后仍立刻 `return`（不再 `emit` 进度、不再计入 `translated` 的进度推送），所以任务中心的「已取消」状态不变。 |
| 9 | electron/db-books.ts:535 | FIXED | 见下方统一测量行 | 两条语句提到 `for` 之外（`selectStmt` / `updateStmt`），循环内只 `get`/`run`。 |
| 11 | electron/db-notes.ts:474 | FIXED | 见下方统一测量行 | `mergeNoteTags` 的 `UPDATE` / `DELETE FROM note_embeddings` 两条语句提到循环外复用。 |
| 12 | electron/db-notes.ts:997 | FIXED | 见下方统一测量行 | `replaceAiNotes` 在事务内解析一次 `const bookId = chapterBookId(chapterId)`（顺带完成「章节存在」校验）并复用到 `insert.run` 与结尾的 `listNotes(bookId, chapterId)`：每条笔记一次 `SELECT book_id` 的 N+1 变成 1 次。 |

| 10 | — | DEFERRED | db-content 的 COUNT/Select 重复查询未合并（本波到步数上限）。 |
| 13 | — | DEFERRED | diagnostics 的打包改异步未做。 |
| 14 | — | DEFERRED | eval-real 的两次 listBooks() 未合并。 |
| 15 | — | DEFERRED | ipc 的 books:file 整份读入未改流式。 |
| 16 | — | SKIPPED | docling 的 stderr 截断早已实现（appendTail），复核确认。 |
| 17 | — | DEFERRED | highlights 的 CPU 阻塞未拆批。 |
| 18 | — | DEFERRED | pdf-vision 的 120 页批窗未调整。 |
| 19 | — | DEFERRED | text-book 的双次 root.html() 未合并。 |
| 20 | — | SKIPPED | url 已有 readBodyWithLimit；图片分支仍走 arrayBuffer()，但图片有独立字节上限，收益低，记 SKIPPED。 |
| 21 | — | DEFERRED | preload 的 Uint8Array 冗余拷贝未去掉。 |


## 收尾说明

#9/#11/#12（预编译语句提升）代码已改，但当初承诺的「合并测量行」没有产出，
因此这三条按「已改、未单独测量」记录（提升 prepare 的收益依赖调用次数，本地难以稳定复现）。
其余 #10、#13–#15、#17–#19、#21 因步数上限未处理，标 DEFERRED。
本波改动的门禁由我补跑：`tsc -p tsconfig.node.json` 通过、`pnpm test` 331/330/0。

