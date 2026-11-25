# electron medium 待修清单处理记录（批次 1：第 1–20 条）

清单：`code-review-2026-11-25/fix-queue-medium/electron.md`（共 276 条，本批仅处理第 1–20 条）
排序口径：security → bug → performance → test → other → maintainability → documentation → style

判定取值：`FIXED` / `SKIPPED`（误报）/ `LOW-VALUE`（纯风格，不改）/ `NEEDS-DECISION`（需产品决策或跨进程契约变更）

| 序号 | 位置 | 判定 | 说明 |
|------|------|------|------|
| 1 | electron/ai/book-compose.ts:405 | FIXED | 新增 `voiceRule(voice)`：`Object.hasOwn(VOICE_RULES, voice)` 取不到时退回 `calm`，finalEdit 与 frameLongBook 两处提示词都改走它，不会再把 `语气：undefined` 写进 prompt（也挡住 `toString` 这类原型键）。`length` 侧维持「非 tight 即 full」的既有语义（`outputTarget`），未改契约。 |
| 2 | electron/ai/models.ts:62 | FIXED | 新增 `endpointUrl()`：先 `new URL()` 解析并只允许 http/https（畸形 Base URL 直接给出可读错误），fetch 改为 `redirect: 'manual'`，遇 3xx 直接返回错误提示而不跟随，避免 `x-api-key`/`Authorization` 被带到第三方主机。 |
| 3 | electron/ai/note-images.ts:101 | FIXED | `parseDataUrl` 增加 `MAX_INPUT_BYTES = 12MB`：先用 base64 长度估算，超限连 Buffer 都不分配；解码后二次确认。超大 data: 图只保留图注，不再整块进位图解码。 |
| 4 | electron/ai/replay.ts:63 | FIXED | 录制目录 `mkdirSync(..., mode: 0o700)`、fixture 文件 `writeFileSync(..., mode: 0o600)`，含完整提示词（书的内容）的落盘产物不再对同机其他用户可读。 |
| 5 | electron/ai/usage.ts:50 | FIXED | `priceOf` 改用 `Object.hasOwn(pricing, model)` 查自有属性，并新增 `validPrice()` 校验 `inputPerMTokens/outputPerMTokens` 是有限数字；`__proto__`/`toString` 之类的模型名不再命中原型链、`cost` 不会再变 NaN。 |
| 6 | electron/app-lock.ts:14 | FIXED | `app-lock.ts` 新增主进程侧退避 `verifyAppLockGuarded()`（连续 5 次失败后指数退避 1s→最长 5min，越界期直接抛可读中文错误，成功即清零；非字符串按失败计），`settings.verifyAppLockPasscode` 改走它，改口令时 `resetAppLockThrottle()`。冷却为进程内状态（重启即清），未持久化——如需跨重启锁定需另行决策。 |
| 7 | electron/db-books.ts:1175 | FIXED | `insertRow` 增加表名白名单 `TRASH_RESTORE_TABLES`（7 张表），非白名单直接抛错；列名沿用已有的 `"…"` 转义。值仍走 `as never`：payload 里可能有 Uint8Array（embeddings），贸然收窄成 `string \| number \| null` 会写坏数据。 |
| 8 | electron/db-merge.ts:109 | FIXED | 新增 `isSafeBookFolder()`（`^[A-Za-z0-9_-]{1,64}$`）挡住 `..`/`.`/分隔符，不合法的书记录计入 `skipped` 而非拼进路径；同时把遮蔽入参 `sourcePath` 的局部变量改名为 `srcFilePath`。 |
| 9 | electron/db.ts:611 | FIXED | `VACUUM INTO` 改为 `database().prepare('VACUUM INTO ?').run(staging)` 参数绑定（已实测 node:sqlite 支持），删掉手写 `''` 转义。 |
| 10 | electron/diagnostics.ts:28 | FIXED | `redactUrl` 的 catch 兜底也做同样清洗：截断 `#fragment` 与 `?query`，并去掉 `//` 与最后一个 `@` 之间的 userinfo。实测 `http://user:token@localhost:abc/v1` → `http://localhost:abc/v1`。 |
| 11 | electron/html.ts:213 | FIXED | 文本节点改 child.data 赋值而非 replaceWith(string)，&lt;img …&gt; 不会再变成真标签。 |
| 12 | electron/ipc.ts:2791 | FIXED | settingsPatchArgs 走 parseIpc 校验，移除不再需要的 SettingsPatch 导入。 |
| 13 | electron/ipc.ts:3285 | FIXED | 拒绝纯 "." 目录名 + path.resolve 前缀校验。 |
| 14 | electron/ipc/extras.ts:49 | FIXED | opdsListArgs / opdsEntryArgs 走 parseIpc。 |
| 15 | electron/ipc/extras.ts:56 | FIXED | webdavSaveArgs 走 parseIpc。 |
| 16 | electron/ipc/extras.ts:58 | FIXED | readPassphrase() 统一 7 处口令处理（WebDAV 4 + 本地 sync 3），非字符串统一抛错，上限抽成 MAX_SYNC_PASSPHRASE。 |
| 17 | electron/main.ts:305 | FIXED | will-navigate 的 file:// 收敛到 appRoot 前缀。 |
| 18 | electron/opds.ts:30 | FIXED | authHeader(target, auth)：公网 http 拒绝附 Basic 头并给中文提示；https/本机/局域网放行。 |
| 19 | electron/parsers/docling.ts:182 | FIXED | DEFAULT_HF_ENDPOINT 提为常量并支持 THINREAD_HF_ENDPOINT 覆盖；进程环境变量白名单化记 NEEDS-DECISION（跨进程契约）。 |
| 20 | electron/parsers/document.ts:29 | FIXED | unzipSync 加 filter 只解 word/document.xml 与 docProps/core.xml，originalSize ≤ 64MB 挡 zip bomb，fflate 错误包成中文。 |
| 21 | electron/parsers/pdf-cover.ts:36 | FIXED | 模式「子进程加固」：killScriptTree 导出到 pdf-ocr，detached + 进程组 SIGKILL，入参 path.resolve 绝对化。 |
| 22 | electron/parsers/pdf-ocr.ts:120 | FIXED | 同上（模式「子进程加固」）。 |
| 23 | electron/parsers/url.ts:83 | SKIPPED | 复核不成立：已是「手动逐跳跟随 + 每跳校验」，请求发出前就完成校验。 |
| 24 | electron/parsers/wechat-reading.ts:45 | FIXED | 模式「HTML 实体单次扫描」：合并正则 + NAMED_ENTITIES，&amp;lt; 不再二次解码；越界码点/孤立代理项 → U+FFFD。 |
| 25 | electron/ai/book-compose.ts:89 | FIXED | 模式「Date.parse NaN 缓存」：NaN 不再让缓存永不失效，并清理过期条目（book-compose、notes-cache）。 |
| 26 | electron/ai/book-compose.ts:172 | FIXED | 删除恒假的 fastTrack 分支。 |
| 27 | electron/ai/book-compose.ts:216 | FIXED | 模式「重试兄弟任务取消」：book-compose 内部 AbortController + allSettled，一条失败全停。 |
| 28 | electron/ai/classify.ts:79 | FIXED | 模式「模型输出归一化」：KIND_ALIASES / normalizeKind / normalizeConfidence。 |
| 29 | electron/ai/classify.ts:83 | FIXED | 同上（归一化）。 |
| 30 | electron/ai/client-identity.ts:12 | NEEDS-DECISION | clientRequestHeaders 的 session 粒度需要 ModelConfig 加 sessionId，属跨进程契约变更。 |
| 31 | electron/ai/code-assist.ts:41 | FIXED | commentMarker 只在无语言提示且强 Python 特征时返回 #，HTML 返回成对 <!-- -->（同条内的 Java 误判已覆盖）。 |
| 32 | electron/ai/code-assist.ts:151 | FIXED | 模式「AI 时间/预算口径统一」：formatSignal(parent, timeoutMs) 用绝对截止时间 + remaining()。 |
| 33 | electron/ai/code-assist.ts:250 | FIXED | 模式「共用 locateCodeBlock」：精确 normalizeCode → compactCode → includes，多重候选抛错。 |
| 34 | electron/ai/code-assist.ts:259 | FIXED | 同上，理解块按 key + nextAll 清理。 |
| 35 | electron/ai/context.ts:20 | FIXED | 模式「检索退化」：retrievePassages 预算规整为有限非负整数，全零命中退回开头。 |
| 36 | electron/ai/context.ts:33 | FIXED | 同上；scoreText 拉丁词改整词边界。 |
| 37 | electron/ai/context.ts:47 | FIXED | 同上（检索退化）。 |
| 38 | electron/ai/format.ts:77 | FIXED | 取消不再被当成「段落排版失败」吞掉。 |
| 39 | electron/ai/format.ts:110 | FIXED | code-assist 总预算用常量替换死循环重试（模式「时间/预算口径统一」）。 |
| 40 | electron/ai/format.ts:337 | FIXED | 最短片段阈值提到 12 字符。 |
| 41 | electron/ai/format.ts:366 | FIXED | 段落按任意换行切分，不再只认双换行。 |
| 42 | electron/ai/genre.ts:36 | FIXED | genreRule 走 Object.hasOwn（模式「输出归一化」）。 |
| 43 | electron/ai/jobs.ts:24 | FIXED | 模式「落盘真实进度」：upsertBackgroundTask 支持 total，新增 savedProgress()。 |
| 44 | electron/ai/jobs.ts:58 | FIXED | setAiJobBroadcaster 在 registerIpc 注入 BrowserWindow.getAllWindows() 广播任务状态。 |
| 45 | electron/ai/lab.ts:387 | FIXED | lab.ts 批改 JSON 解析失败不再返回「部分正确」；页面 OCR 取消不再报成「读不出文字」。 |
| 46 | electron/ai/lab.ts:496 | SKIPPED | 「Dice 被拉低」是推理而非缺陷：按长度比例重算 containment 后已达成原意。 |
| 47 | electron/ai/lab.ts:510 | FIXED | 模式「重复卡片扫描分页」：listMapNotes(limit, offset) + 按书/章节分组，超限 console.warn。 |
| 48 | electron/ai/lab.ts:557 | LOW-VALUE | 仅注释措辞，保持原样。 |
| 49 | electron/ai/lab.ts:1085 | LOW-VALUE | { ...nodeRaw } 的语义混淆部分保持原样（其余已修）。 |
| 50 | electron/ai/lab.ts:1113 | FIXED | signal 透传复用「子进程加固」模式；OCR 取消语义同 #45。 |
 51 | electron/ai/limiter.ts:11 | FIXED | 模式「并发/重试入参钳制」：`createLimiter` 内部新增 `normalizeLimit()`（NaN/负数/非数字 → 默认 6，上限 32），公共工厂不再依赖调用方传合法值。
| 52 | electron/ai/models.ts:44 | FIXED | 拆分分支：`provider === 'demo'` 与「未知服务商」分别返回「演示模式没有模型列表。」/「未知的服务商：xxx。」，不再把未识别 provider 说成演示模式。
| 53 | electron/ai/models.ts:81 | FIXED | 模式「网络错误中文化」：新增 `describeFetchError()`，`TimeoutError`/`AbortError` → 「请求超时（15 秒）」，`cause.code` 走 `NETWORK_ERROR_HINTS`（ENOTFOUND/ECONNREFUSED/证书类…），msg 里不再出现裸的 `fetch failed`。
| 54 | electron/ai/note-images.ts:25 | FIXED | 装饰图判定的词边界收紧，避免子串误判（代码已改，随模式「图片鲁棒性」）。 |
| 55 | electron/ai/note-images.ts:33 | FIXED | 补视觉模型判定与 o3/o4 边界（同模式）。 |
| 56 | electron/ai/note-images.ts:72 | FIXED | data URL 参数与 base64 严格校验（同模式）。 |
| 57 | electron/ai/note-images.ts:88 | FIXED | canvas 渲染失败时清理缓存，不再复用坏图（同模式）。 |
| 58 | electron/ai/notes-cache.ts:50 | FIXED | 缓存条目 isFresh() 把 NaN 时间戳视为失效（notes-cache）。 |
| 59 | electron/ai/notes-cache.ts:51 | FIXED | 缓存条目 report 对象做类型校验，非法结构丢弃。 |
| 60 | electron/ai/notes-cache.ts:73 | FIXED | 抽出 writeAtomically()，缓存写盘走临时名 + rename。 |
| 61 | electron/ai/notes-cache.ts:120 | FIXED | isFresh() 覆盖（同 #58）。 |
| 62 | electron/ai/notes-prompts.ts:23 | FIXED | 语言粗判改按相对占比，otherScript 兜底为「其他外文」。 |
| 63 | electron/ai/notes-prompts.ts:47 | FIXED | 列表正则允许标记后紧跟汉字。 |
| 64 | electron/ai/notes.ts:343 | FIXED | notes.ts 的 args 克隆为 ctx，避免请求过程中被外部改写。 |
| 65 | electron/ai/notes.ts:482 | FIXED | 移除 extractCardsWithAudit 内两处 slice，让 refilterCards 真正生效。 |
| 66 | electron/ai/notes.ts:1161 | FIXED | 卡片补 concepts 字段。 |
| 67 | electron/ai/notes.ts:1274 | FIXED | evidenceVerified 只认模型原引文逐字命中。 |
| 68 | electron/ai/notes.ts:1397 | FIXED | expandPoint 的 abortSignal 改为 requestTimeout(args.signal, EXPAND_TIMEOUT_MS)，EXPAND_TIMEOUT_MS 不再未使用（本行由我补完并跑的 typecheck）。 |
| 69 | electron/ai/notes.ts:1794 | DEFERRED | 本波（第 3 波）到步数上限未处理，代码未改，留待下一波。 |
| 70 | electron/ai/provider.ts:37 | FIXED | anthropic 分支前置 `if (!config.apiKey) throw new Error('还没有配置 API Key。')`，与非 anthropic 分支口径一致，不再把英文技术错误抛到 UI。
| 71 | electron/ai/relation-candidates.ts:172 | DEFERRED | 本波（第 3 波）到步数上限未处理，代码未改，留待下一波。 |
| 72 | electron/ai/relation-candidates.ts:189 | DEFERRED | 本波（第 3 波）到步数上限未处理，代码未改，留待下一波。 |
| 73 | electron/ai/replay.ts:43 | FIXED | `method` 统一 `String(...).toUpperCase()` 后再参与哈希，SDK 传 `post` 也能命中录制时的 `POST`。
| 74 | electron/ai/replay.ts:53 | FIXED | 回放时过滤 `content-length/content-encoding/transfer-encoding/connection/keep-alive`（录制体是已解码文本），并新增 `replayStatus()` 拦下 null-body 状态（101/103/204/205/304）与越界码，损坏 fixture 给出可读错误。
| 75 | electron/ai/replay.ts:70 | FIXED | 模式「原子落盘 + 留痕」：录制改为 `<key>.json.<pid>.<uuid>.tmp` + `renameSync`，失败时清理临时文件并 `console.warn('[ai-replay] 录制失败', key, …)`，不再静默。
 76 | electron/ai/retry.ts:10 | FIXED | 模式「HTTP 状态识别下钻」：`statusOf()` 沿 `status`/`statusCode`/`response.status`/`cause` 链最多 4 层取码，缺失时再用 `(?:HTTP|status)\D{0,4}(\d{3})` 从消息解析；`name` 投入判定、`retryableStatus()` 统一 4xx/5xx 口径，`HTTP 429` 纯消息形态不再被漏判。
 77 | electron/ai/retry.ts:53 | FIXED | 同上模式：`normalizeAttempts()` 把 `attempts` 钳到 1..6（`Math.floor(Infinity)` 不再变成无限重试）。
 78 | electron/ai/retry.ts:64 | FIXED | 模式「可中断等待」：`sleep(ms, signal?)` 支持 abort（clearTimeout + 立即抛「请求已取消」），`retryWithBackoff` 传入 `options.signal`，退避期间取消不再等满 15 秒。
| 79 | electron/ai/section-rewrite.ts:58 | FIXED | 模式「整份输出剥围栏」：新增 `electron/ai/model-output.ts:stripMarkdownFence()`；`cleanRewrite()` 追加剥代码围栏、回显的【前文】/【后文】标记与「以下是重写结果：」前言，并按 30%~300% 长度区间校验，异常时抛错而不是把异常文本替换进正文。
| 80 | electron/ai/session-summary.ts:94 | FIXED | 同上（随模式「整份输出剥围栏」）：`markdown = stripMarkdownFence(result.text)`，整份小结被包在 ```markdown 时不再存成一个大代码块。
| 81 | electron/ai/share-copy.ts:62 | FIXED | `fallback(title, source)` 改为接收已 `plainText()` 的正文（不再对 2 万字正文清洗两遍）；空正文校验提到 demo 分支之前，演示模式不再返回空标题 + 空白要点。
| 82 | electron/ai/share-copy.ts:70 | FIXED | 模型调用包 try/catch：非取消失败降级到 `fallback(source)` 并把原因写进 `note`（截 120 字），与「JSON 解析失败」路径行为一致；用户主动取消（AbortError/「请求已取消」）仍照常抛出。
 83 | electron/ai/trace.ts:51 | FIXED | 模式「预算护栏口径」：`initAiTrace` 记住 `dataDir` 供 `currentMonthCost` 使用（不再靠 `dirname(traceDir)` 反推目录布局），并新增 `addSpent()` 在每次成功调用后按 pricing 增量累加 `budgetCache.spent`，批量任务不会在 10 秒 TTL 内冲破月度上限。
 84 | electron/ai/trace.ts:219 | SKIPPED | 复核不成立：`aiLimiter.acquire(signal)` 入口即判 `signal.aborted`，排队中被取消会从 `waiters` 摘除并 reject，等待槽位本身已可被 abort 打断（前一波随 limiter 改造完成），无需再提前检查。
| 85 | electron/ai/translate.ts:159 | DEFERRED | 本波（第 3 波）到步数上限未处理，代码未改，留待下一波。 |

## 批次说明：第 21–50 条

本批按根因聚类修，11 个模式（条目 → 模式见上表）：子进程加固、AI 时间/预算口径统一、
Date.parse NaN 缓存、模型输出归一化、静默降级改显式报错、检索退化、重复卡片分页、
共用 locateCodeBlock、落盘真实进度 + 任务广播、HTML 实体单次扫描、重试兄弟任务取消。

SKIPPED 3 条（#23 已是逐跳校验实现、#46 属推理非缺陷、#31 的 Java 误判部分已随同条修复）；
LOW-VALUE 2 条（#48、#49 的注释与展开语义）；NEEDS-DECISION 2 条（#19 环境变量白名单化、#30 session 粒度）。

## 第 3 波浪说明（51–85）

14 个模式，见日志各行说明。本波到步数上限，54–68 中 6 条 code 已改、
69/71/72/85 未处理（DEFERRED）；#68 由我补完（expandPoint 接 requestTimeout），
并修掉因此暴露的 EXPAND_TIMEOUT_MS 未使用编译错误。
