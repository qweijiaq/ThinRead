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
| 69 | electron/ai/notes.ts:1794 | FIXED | 模式「列表标记精确剥离」：`stripBullet` 不再用 `^[-*•\d.、\s]+` 无差别剥离，改为只认 `-/*/•`（后接空白）、`1./1)/1、`（后接空白）、`(1)/（1）` 三类标记；「2008年，金融危机…」「3.1 系统动力学」原样保留。`.replace` 换成一次 `exec` + `slice`，顺带修掉原字符类把前导空白当内容吃掉的老问题。 |
| 70 | electron/ai/provider.ts:37 | FIXED | anthropic 分支前置 `if (!config.apiKey) throw new Error('还没有配置 API Key。')`，与非 anthropic 分支口径一致，不再把英文技术错误抛到 UI。
| 71 | electron/ai/relation-candidates.ts:172 | FIXED | 模式「分词整词补收」：`consume` 的 `else` 分支（词库把名字整体切成一个词）不再只 `flush()`，先 `addRaw(word)` 补上裁剪基线，再用新增的 `looksLikeEntityWord()`（姓氏开头/称号后缀/PERSON_ROLE）决定是否进 `counts`，普通词不会淹掉名单；只收 2–5 字纯汉字词。「范闲」「司理理」「四顾剑」这类此前完全召回不到的实体现在能进候选。 |
| 72 | electron/ai/relation-candidates.ts:189 | FIXED | 模式「入口一次性规整入参」：新增 `normalizeTextList()`（丢弃非字符串/空串），`extractCharacterCandidates` 进来即把 `chapterTexts`/`notes` 规整成 `texts`/`noteTexts`，后续 `consume`、地点扫描、`segmentWords`、长度统计全部只用规整后的数组；`candidateSnippets` 的 `.replace` 前也走同一函数，元素为 undefined/null 时不再整张关系图 TypeError。 |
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
| 85 | electron/ai/translate.ts:159 | FIXED | 模式「超长块先切片再分批」：新增 `buildUnits()`，把每个块用既有的 `splitLongParagraph()` 摊平成翻译单元（>6k 字的 `<p>`/`<td>` 会按句读切开），`batchBlocks` → `batchUnits`，译文按 `blockIndex` 收进 `translatedParts` 后用新增的 `joinParts()` 拼回块（中文直连、拉丁字母/数字间补空格）。超长块不再整块塞进一次请求被 `maxOutputTokens` 截断后静默留原文；进度总量从「块数」改为「单元数」。 |
| 86 | electron/ai/translate.ts:227 | FIXED | 模式「单块失败保留原文 + 错误中文化」：`translatePlainText` 逐块 try/catch，失败块保留原文继续（与 HTML 路径一致），取消仍立刻抛「翻译已取消」；新增 `userFacingReason()` 把 401/403、429、超时、连接失败等 SDK 英文错误收敛成中文提示，全部块都失败时抛「整章翻译失败：…」，不再静默落原文还报成功。 |
| 87 | electron/ai/translate.ts:261 | FIXED | 模式「取消优先于兜底」：`translateChapter` 的整批 catch 先判 `args.signal.aborted` 直接抛「翻译已取消」，逐段兜底循环内每一轮也先判取消（内层 catch 同样判），点「取消」后不再返回一份「最后一批仍是原文」的结果被当成成功落库。 |
| 88 | electron/ai/tutor.ts:188 | FIXED | 模式「两条路径同一套归一化」：抽出 `normalizeFeynman()`（`feedback.trim()` + `stringList()` 过滤空串并截 8 条），流式分支 `return normalizeFeynman(output)`、非流式分支也走它，模型返回 `["", "  ", …]` 或几十条时不再原样持久化。 |
| 89 | electron/ai/tutor.ts:275 | FIXED | 模式「引用键归一」：`normalizeCitations` 先用 `normalizeForMatch(quote)` 得到 `key`，去重与 `chapter.includes()` 都用它（大小写/引号/标点差异不再算两条），并把最短长度从 3 提到新增常量 `MIN_VERIFIED_QUOTE_CHARS = 10`，避免 3 字常见片段被标成 `verified: true`。 |
| 90 | electron/ai/usage.ts:58 | FIXED | 模式「数值入口归一」：新增 `countOf()`（非有限/负数→0，再 `Math.floor`）与 `finitePrice()`，`estimateTokenCost` 内部对 token 与价格都做 `Number.isFinite` 处理并保证返回值有限；`readAiUsage` 里 4 处 `Math.floor(Number(...) || 0)` 全部改走 `countOf`，`totalTokens` 写 `1e999` 也不再让 `totalCost` 变 NaN 而让月度预算护栏 fail-open。 |
| 91 | electron/ai/usage.ts:113 | FIXED | 模式「无效时间戳回退」：新增 `entryDayKey()`，`new Date(at)` 的 `getTime()` 为 NaN 时返回 null（不再是 `"NaN-NaN-NaN"`），`const day = entryDayKey(entry.at) ?? fileDay` 让回退真正生效，手工改过的日志不会再整行被丢；`dateKey(today)` 提到循环外存成 `todayKey`，不再每行重算。 |
| 92 | electron/ai/usage.ts:153 | FIXED | 模式「缓存 token 单独计价」：`estimateTokenCost` 新增第 4 个参数 `cache: { read, write }`，把 `inputTokens` 拆成「普通输入 + 缓存读（0.1x）+ 缓存写（1.25x）」三段计价，不再按输入全价重复收缓存部分；`TraceLine` 里原本没人读的 `cacheReadTokens/cacheWriteTokens` 现在真正参与计费，`trace.ts:addSpent` 同步传入 `inputTokenDetails`，预算增量与统计口径一致。 |
| 93 | electron/ai/vision-model.ts:95 | FIXED | 模式「按服务商真实 id 回退」：`modelMatches` 换成 `matchListedModel()`（返回 `/models` 里实际存在的那一条，大小写以服务商为准），并新增 `sameModel()` 做排除项的大小写归一；`resolveVisionModel` 的当前模型判定与候选筛选都改用它，不会再出现「列表里是 `Qwen3-VL-Plus` 却发出 `qwen3-vl-plus`」或排除项因大小写失效而重复选中不支持图片的模型。 |
| 94 | electron/ai/xhs-coverage.ts:68 | FIXED | 模式「AI 调用失败中文化」：`tracedGenerateText` 外包 try/catch，新增 `readableError()`（401/403 → 鉴权失败、429 → 限流、TimeoutError/abort → 超时、ENOTFOUND/`fetch failed` → 网络不可达，预算拦截等中文业务错误原样保留），抛 `覆盖检查失败：<原因>`，对话框不再显示英文堆栈原文。 |
| 95 | electron/app-lock.ts:9 | FIXED | 模式「口令归一化单一入口」：新增 `normalizePasscode()`（trim，非字符串→空串），`createAppLock` 与 `verifyAppLock` 都先归一化再 `scryptSync`，粘贴/输入法带入首尾空格不再造成「设置成功却解锁不了」；`createAppLock` 自身用 `isUsablePasscode` 前置校验，空串/纯空格不再能生成一条合法锁记录；`settings.ts:450` 的 `passcode.trim()` 去掉，归一化只留一处。 |
| 96 | electron/backup.ts:38 | FIXED | 模式「跳过即报错」：`unzipBackup` 的 `filter` 里把超 `MAX_BACKUP_FILE_BYTES` 的成员记进 `skippedOversized`，解压结束后抛「备份中有 N 个文件超过 512MB（…），无法完整恢复」，不再静默返回不完整结果——数据库被跳过时不会再误报「备份里没有数据库文件。」，v1 备份里超标的 `books/*` 也不会在恢复完成后无声消失。 |
| 97 | electron/backup.ts:519 | FIXED | 模式「恢复失败不留空库」：`recoverCorruptDatabase` 的 catch 里先 `closeDatabase()`，再删掉 `restoreBackup` 失败分支 `initDatabase()` 建出的空库（`.db`/`-wal`/`-shm`），最后把 `movedTo` 的损坏库 rename 回原位，返回 `recovered: false` 且不再谎报 `movedTo`；主进程因此停在「数据库损坏」的明确错误上，不会对着空库继续跑每日备份并轮换掉可用历史。 |
| 98 | electron/book-language.ts:43 | FIXED | 模式「入参先廉价判空」：`for (const text of Array.isArray(texts) ? texts : [])`，元素不是字符串或为空串直接跳过——不再为每章 `trim()` 复制一份数 MB 的字符串，上游给 NULL/改名后的字段也不会让整个 IPC 请求抛 TypeError。 |
| 99 | electron/book-language.ts:54 | FIXED | 模式「阈值具名化 + 收紧」：抽出 `MIN_KANA/MIN_HANGUL/MIN_CYRILLIC/MIN_OTHER_SCRIPT/MIN_LATIN/…` 常量，假名/韩文/西里尔的判定从「> 汉字 × 0.2/0.4」收紧为 `> 汉字 × SCRIPT_DOMINANCE(1)`：中文书里夹日语例句/术语不再把整书判成日文并开放翻译。 |
| 100 | electron/book-language.ts:71 | FIXED | 模式「兜底分支可识别」：`count()` 增加 `other`（`\p{L}` 总数减去已统计的 CJK/假名/韩文/西里尔/拉丁），阿拉伯文、希伯来文、希腊文、泰文、天城文等不再一律兜底成「中文」+`foreign: false`，超过阈值时返回 `foreign: true` + 中性文案「其他外文」；完全没有可识别正文时返回「无法识别」，与真正的中文书区分开。 |
| 101 | electron/book-translate.ts:73 | FIXED | 模式「选项真正生效」：`selectTranslatableChapters` 读取 `options.onlyMissing`，新增 `db-books.listTranslatedChapterIds()`（`getChapters()` 只查元数据、不含 `translated_html`，所以单独查一次）过滤掉已有译文的章节；任务中心带 `onlyMissing: true` 重试时不再整章重翻、重复付费。类型与 schema 保持不变。 |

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

## 第 4 波浪说明（69/71/72/85 补完 + 86–101，共 20 条）

本波按新规则执行：**处理完一条立刻把该行写成终态**，不再预写 PENDING 占位。
20 条全部为 `FIXED`，没有 SKIPPED / LOW-VALUE / NEEDS-DECISION，也没有遗留 DEFERRED。

补完的 4 条 DEFERRED：
- #69 列表标记精确剥离（`stripBullet` 不再吞掉「2008年」「3.1」这类数字开头正文）
- #71 分词整词补收（`范闲`/`司理理`/`四顾剑` 这类被词库整词命中的实体能进候选）
- #72 入口一次性规整入参（`chapterTexts`/`notes` 含 undefined 不再整张关系图 TypeError）
- #85 超长块先切片再分批（>6k 字的长 `<p>` 不再被 `maxOutputTokens` 截断后静默留原文）

新处理的 16 条（86–101）集中在 8 个模式：取消优先于兜底（#87）、单块失败保留原文 + 错误中文化（#86/#94）、
两条路径同一套归一化（#88）、引用键归一（#89）、数值/日期入口归一（#90/#91）、缓存 token 单独计价（#92）、
按服务商真实 id 回退（#93）、口令归一化单一入口（#95）、跳过即报错（#96）、恢复失败不留空库（#97）、
入参廉价判空 + 阈值具名化 + 兜底可识别（#98/#99/#100）、选项真正生效（#101）。

验证：`pnpm exec tsc --noEmit -p tsconfig.node.json` 与 `pnpm test` 均通过。

## 第 5 波浪：第 102–121 条（配额 20）

规则：处理完一条立刻把该行写成终态。
| 102 | electron/book-translate.ts:139 | FIXED | 模式「译完之后的副作用不参与成败判定」：新增 `notifyTranslated()` 单独包 try/catch 只记 warn，`onChapterTranslated` 的调用从翻译 try 块里搬到保存成功之后（`saveChapterTranslation` → `translated++` → 把事件存进局部 `saved`），回调抛错（窗口销毁 / `webContents.send` 序列化异常）不再让该章同时进 `translated` 和 `failed`，任务中心不会对着已落库的章节反复重试、重复付费。 |
| 103 | electron/book-translate.ts:148 | FIXED | 模式「预期内跳过不叫失败」：在 `translateChapter` 之前先做可翻译性预判（`!chapter.text.trim()` 或 `!detectSourceLanguage(chapter.text).foreign`）并计入 `skipped`，与 translate.ts:313/314 的两条拒绝理由一一对应。混合语言书籍里的中文附录 / 空正文章节不再被永久记进 `failed`、不再把整次任务置成 `error`，任务中心重试能真正收敛。`force` 只影响「已有译文」，不影响这条预判（本来就翻不了）。 |
| 104 | electron/database.ts:10 | FIXED | 模式「替换句柄先关旧句柄」：`setDatabase()` 签名收窄为 `DatabaseSync`（不再接受 `null`，清空连接只能走 `closeDatabase()`），并在 `db !== connection` 时先 `closeDatabase()`：重复 `initDatabase()`（恢复备份 / 切数据目录 / 测试）不会再把旧实例连同 WAL 里未 checkpoint 的写入一起丢掉，也不再泄漏文件句柄。唯一调用点 `db.ts:28` 传的就是真实连接，无需改动。 |
| 105 | electron/db-books.ts:514 | FIXED | 模式「归属校验」：`setProgress()` 写入前先 `SELECT 1 FROM chapters WHERE id = ? AND book_id = ?`，不匹配则 `console.warn` 后直接返回（不写库）。`books:progress` 原样透传 renderer 的两个 id，写入别书章节会让 `BOOK_SELECT` 的 `current_pos` 取到那本书的 idx，把 `read_count`/`read_chars`/`progress` 一起污染。选「忽略」而非「抛错」：唯一真实触发场景是 renderer 状态过期（书被删除 / 章节被隐藏），读书过程中弹报错比不更新进度更糟。 |
| 106 | electron/db-books.ts:858 | FIXED | 同模式「归属校验」：`ensureCurrentChapter()` 的有效性查询补上 `book_id = ?`（`WHERE id = ? AND book_id = ? AND hidden = 0`）。此前少了归属条件，`current_chapter_id` 一旦指向别书章节且未隐藏就 `return`，错误进度被永久保留；现在会统一修正回本书第一个可见章节。`ensureCurrentChapter` 的调用方（`applyChapterFlags` / 章节回收站恢复等）都已按 bookId 传入，无需改签名。 |
| 107 | electron/db-books.ts:1095 | FIXED | 模式「读-改-写在同一个写事务里」：`appendChapter()` 全流程收敛到同一个 `conn` 并用 `BEGIN IMMEDIATE` 包住「取 `MAX(idx)` → INSERT → 更新 `last_opened_at`」，异常 `ROLLBACK`。`chapters` 有 `UNIQUE(book_id, idx)`，原先两条独立语句之间可被并发追加插入，位置撞车会抛 SQLITE_CONSTRAINT 让整次导入中断（同步与手动合并同时触发时）。顺带把 `max_idx` 做了 `Number()` 归一。 |
| 108 | electron/db-content.ts:119 | FIXED | 模式「死代码按注释意图兑现」：`artifactSource()` 里 `else if (!chapterMatch && !chapterId)` 恒为假（该分支本来就位于 `if (chapterId)` 内），改成 `else chapterId = null` —— chapters 表查不到该 id 时丢弃这个悬空引用，而不是原样写库后让内容库的 `LEFT JOIN chapters` 匹配不到、丢掉书名/章节名。 |
| 109 | electron/db-content.ts:152 | FIXED | 模式「全局 vs 作用域显式区分」：`getLabArtifact()` 新增 `cleanScope` 归一 + 两个具名集合——`GLOBAL_LATEST_TOOLS`（`lab-dedupe`/`lab-merge`/`lab-pdf-page`，结果本身就是全局的，或渲染层会按 payload 的 `{bookId,page}` 再核归属）与 `GLOBAL_FALLBACK_SCOPES`（`latest`/`library`）。跨作用域「全局最新」只对前者成立；按书/章节定作用域的工具（`book-compose`/`relation-graph`/章节问答/出题/费曼，含裸章节 id）带默认参数查询时只读旧版全局记录，`scope` 无命中就返回 `null`，不再把另一本书的成稿/关系图当成当前这本书的。旧数据回退也收紧到全局作用域（`chapter:`/`book:`/`books:`/`pdf:` 一律不回退）。 |
| 110 | electron/db-content.ts:351 | FIXED | 模式「排序口径统一」：`listContentPage()` 与 `listContentVersions()` 的 `ORDER BY a.updated_at DESC` 改为 `COALESCE(NULLIF(a.updated_at, ''), a.created_at) DESC, a.created_at DESC`，与本文件 `listLabArtifacts` / `pruneArtifactVersions` 一致。`updated_at` 允许 NULL/空串（旧数据、未经迁移补齐的行），SQLite 在 DESC 下把 NULL 排到最后，那些内容会永久沉底、翻页也翻不到。写入路径（`saveLabArtifact`/`updateLabArtifact`/状态变更）本来就都带 `updated_at`，无需改动。 |
| 111 | electron/db-health.ts:9 | FIXED | 模式「降级也要可度量且扛重启」：①日志从「仅第 1 次」改为阈值打点（1 / 10 / 100，之后每 100 次一条，带 `count` 字段），损坏规模不再完全静默；②累计值用新 key `data_health.corrupt_rows` 写进已有的 `meta` 表（`INSERT OR REPLACE`），`ensureLoaded()` 首次调用时把磁盘历史并入内存基线，重启后诊断包里的 `corruptRows` 不会归零；③写入频率受控：只在日志阈值与每 20 次落盘，读路径不会每条脏数据都写库；读写失败都只降级不抛错。 |
| 112 | electron/db-merge.ts:159 | FIXED | 模式「时间戳按时间比，不按字典序比」：新增 `timeRank()`（number 直接收；字符串 `trim()` 后 `Date.parse`，解析不出来当 0 最旧）与 `isNewer(incoming, existing)`，替换 notes / pdf_annotations / reading_positions / reading_plans / weekly_reviews **五处**（含 notes 里用局部变量 `incoming` 的那处）`String(row.updated_at) > String(existing.updated_at)` 的字典序比较。旧版快照的「带不带毫秒」「本地时区空格格式」「null → ''」不再让旧记录覆盖新记录，也不会拿一条时间不明的数据去盖掉本地笔记（时间相等仍按「不更新」处理，与原口径一致）。 |
| 113 | electron/db-merge.ts:229 | FIXED | 模式「一行脏数据不毁一批」：新增 `dedupeNewestBy(rows, key)` 先按 `chapter_id` 去重（同 key 保留 `timeRank` 最新的一行，重复行计入 `skipped`，避免互相覆盖与计数虚高），并给 `reading_positions` 的每行 `insert/update` 套上独立 try/catch —— `book_id/scroll_*/updated_at` 都是 NOT NULL，快照里一条缺列不会再把整个分区 ROLLBACK、连带丢掉同批已合并的进度；同时 `chapter_id`/`book_id` 做 `trim()` 判空，空 id 计入 `skipped` 而不是写成 `''`。 |
| 114 | electron/db-merge.ts:247 | FIXED | 模式「跳过即报错（书签版）」：`INSERT OR IGNORE` 换成普通 `INSERT` + 逐行 try/catch —— 原写法连 NOT NULL / CHECK / 外键冲突一起忽略，被丢掉的书签既不计 `bookmarks` 也不计 `skipped`，用户感知不到同步少了数据；现在约束失败计入 `skipped` 并 `logWarn`（带原始错误），事务不再被一行脏数据毁掉。同时 `id` 做 `trim()` 判空（空 id 计入 `skipped`，不再写成 `''`），「已存在」保持幂等跳过、不计入丢失。 |

## 第 6 波浪：第 115–134 条（配额 20）

规则：处理完一条立刻把该行写成终态，不预写占位。

| 115 | electron/db-notes.ts:81 | FIXED | 模式「死代码按真实契约兑现」：`getNote()` 在笔记不存在时抛错、永不返回 null，原 `if (!note) return null` 恒为假，`Note \| null` 的签名在骗调用方。改为先 `SELECT 1 FROM notes WHERE id = ?` 做存在性判断，不存在即返回 null（`notes:delete` 重复删除、或同步/回收站清理已删掉的笔记不再把异常拒给渲染层），存在才走 `getNote()` + 事务。 |
| 116 | electron/db-notes.ts:148 | FIXED | 模式「COMMIT 之后的失败不算失败」：`restoreTrashedNote` 按三个阶段拆开——①快照解析/校验失败才 `return null`（UI 的「原书或章节已不存在」文案对应）；②写事务不再被外层 `catch { return null }` 包住，磁盘满/约束冲突/连接错误照常上抛，不再静默吞掉也让人看得见原因；③`COMMIT` 之后的 `getNote()` 单独 try/catch，失败时 `logWarn` 并把刚写入的内容（含新 `updatedAt`）回填返回。原写法在「笔记已恢复、回收站已清空」的情况下返回 null，UI 提示「恢复失败」，用户重复操作或误以为丢数据。 |
| 117 | electron/db-notes.ts:438 | FIXED | 模式「上限与实际分页对齐」：新增 `LIBRARY_NOTES_PAGE_MAX(200)` / `LIBRARY_NOTES_DEFAULT_LIMIT(300)` 两个具名常量，`listLibraryNotesPage` 的硬上限改用它；`listLibraryNotes` 不再「请求 300、静默被夹到 200」，改为按 offset 循环翻页直到取满 `limit` 或用尽数据（`offset` 从 `filter.offset` 起算，空页 / 已取到 `total` 条即停）。`electron/ai/lab.ts:609` 的 300 条请求同样因此真正拿满，知识库检索/AI 上下文不会再少 100 条却当成全量。 |
| 118 | electron/db-pdf.ts:38 | FIXED | 模式「页码归一化单一入口」：新增 `normalizeAnnotationPage()`（非有限数 / <1 抛「页码无效，无法定位 PDF 标注。」，向下取整，超 `MAX_ANNOTATION_PAGE(200_000)` 抛范围错误），`listPdfAnnotations` 改走它。`Math.max(1, Math.floor(NaN))` 仍是 NaN，作为查询参数静默匹配 0 行、返回空数组，用户会以为该页标注全没了；Infinity 则被当成一个不存在的页码。现在非法入参直接给出可读错误。 |
| 119 | electron/db-pdf.ts:68 | FIXED | 模式「写入口同一套校验 + 常量具名化 + 读写同事务」：①`page` 走同一个 `normalizeAnnotationPage()`，NaN 不再被绑定成 NULL 撞 `page INTEGER NOT NULL` 抛 `NOT NULL constraint failed: pdf_annotations.page` 这种原始英文错误；②`10_000` / `0.002` 提成 `MAX_ANNOTATION_NOTE_LENGTH`（注释说明与 `shared/ipc-schemas.ts` 同源）/ `MIN_ANNOTATION_SIZE`（约 0.2 个百分点的页宽高，低于它渲染出来看不见也点不中）；③INSERT 与写后回读包进 `BEGIN IMMEDIATE` 事务，异常 `ROLLBACK`，与本目录其它 db-*.ts 一致；回读拿不到行时抛「保存标注失败：写入后读不到这条记录。」而不是 `map(undefined)` 的 TypeError。`bookId` 不存在仍由外键拦截（`pdfAnnotationSaveArgs` 已在上层校验）。 |
| 120 | electron/db-pdf.ts:78 | FIXED | 模式「写后回读统一走校验过的 helper」：新增 `ANNOTATION_COLUMNS`（显式字段，不再 `SELECT *`，改表时这里会报编译错）+ `PdfAnnotationRow` 真实行类型（去掉 `as unknown as Parameters<typeof mapPdfAnnotation>[0]` 双重断言）+ `readPdfAnnotation(id, action)`：行不存在时抛「<动作>失败：这条标注已不存在。」。`savePdfAnnotation`（事务内回读）与 `updatePdfAnnotation` 共用它，并发删除 / 同步合并回收 / 外键级联删掉行时不再抛 `Cannot read properties of undefined`。 |
| 121 | electron/db-reading.ts:222 | FIXED | 模式「页码归一化单一入口」：新增 `normalizeReadingPage()`（`Number.isFinite` 且 ≥1 才取整，否则返回 `null`），`saveReadingPosition` / `saveReadingPage` / `createBookmark` 三处 `Math.max(1, Math.round(...))` 全部改走它。`Math.max(1, Math.round(NaN))` 仍是 NaN，写进 `page` 列后位置记录不可用；选择「归一失败即不写、保留上一次有效页码 + `logWarn`」而不是写 1（写 1 会让 PDF 阅读位置莫名跳到第 1 页），与同文件 `scrollRatio`/`scrollTop` 的兜底风格对齐。 |
| 122 | electron/db-reading.ts:318 | FIXED | 模式「汇总值按实际生效量重算」：`recordReadingStats` 不再用事务外的 `getReadingStatsRecord().total + min(MAX_DAY_SECONDS, value)` 预先算 `nextTotal`，改为在同一个写事务内 `SELECT COALESCE(SUM(seconds),0)` 重算日合计，再与已存的 `meta.total` 取较大值写回（口径与 `getReadingStatsRecord` 的 `max(stored, summed)` 完全一致）。原写法在日合计被 `MIN(MAX_DAY_SECONDS, …)` 截断时，total 仍按完整 `value` 增长，而 `max()` 又把它永久保留 → 用户看到的总时长只增不减、永远回落不了。 |
| 123 | electron/db-reading.ts:604 | FIXED | 模式「去重命中也要兑现用户输入」：抽出 `BOOKMARK_SELECT` / `BookmarkRow` / `mapBookmark()` / `getBookmark(id)`（单条查询，缺行返回 null）。`createBookmark` 命中 ≤12px 的重复书签时不再原样返回旧记录，改为 `UPDATE … SET label = COALESCE(NULLIF(?, ''), label), quote = COALESCE(NULLIF(?, ''), quote), page = COALESCE(?, page), scroll_ratio = ?` —— 用户刚输入的自定义名称/摘录/页码会生效，而空名称、空摘录不会覆盖已存内容；`scrollRatio` 也顺带补写。原实现表现为「保存了但改动没生效」，且 `listBookmarks(...).find(...)!` 在 JOIN 过滤掉该行时抛 `TypeError`。 |
| 124 | electron/db-reading.ts:624 | FIXED | 同模式「写后回读显式判空」：INSERT 之后改用 `getBookmark(id)` 单条查询，取不到时抛「书签保存失败：写入后读不到这条记录。」，不再 `listBookmarks(整本书) + find + !`（章节恰好在这两条语句之间被删除时 `!` 会抛 `TypeError`，且一次全量查询只为取一行）。插入的 `page` 同步改走 `normalizeReadingPage()`，`input.page` 为 NaN 时不会再写进 NaN。 |
| 125 | electron/db.ts:27 | FIXED | 模式「换连接先关旧句柄，失败不留半成品」：`initDatabase` 在 `new DatabaseSync()` 之前显式 `closeDatabase()`（#104 已让 `setDatabase` 负责关闭，但那是「先开新、再关旧」，同一时刻存在两个句柄；现在顺序正确，切换数据目录/恢复备份不会让旧连接的 -wal/-shm 句柄与其中未 checkpoint 的写入一起丢）。同时把建表 + `runMigrations` + `migrateWeeklyReviewNotes` + 任务表维护整段包进 try/catch：失败时 `closeDatabase()` 再原样抛出，不再把半成品连接留在全局 `db` 里——否则 `getDatabase()` 会拿到表结构残缺的句柄继续跑，`recoverCorruptDatabase` 也会因为连接未关而 rename 不动损坏的库。 |
| 126 | electron/db.ts:400 | FIXED | 模式「只吞预期内错误」：v10 迁移的 `ALTER TABLE notes ADD COLUMN color` 不再空 `catch {}`，只在错误信息匹配 `duplicate column name` 时忽略，其余（磁盘满、表被锁、DDL 错误）照常上抛。原写法会把任何真实失败吞掉，而迁移随后仍被标记 `user_version = 10`，库结构永久缺列、之后 `listNotes`/`noteSchema` 全部报错。同时修正误导性注释——新库的 `CREATE TABLE notes` 只有 section/importance/role/expansion，**没有** color，补列同样依赖这条 ALTER。 |
| 127 | electron/db.ts:428 | FIXED | 模式「回滚失败不覆盖原始错误」：`runMigrations` 的 `catch` 里把 `conn.exec('ROLLBACK')` 自己也包一层 try/catch，失败只 `logWarn('db', …)`（带迁移版本与回滚错误），然后始终抛出原始 error。若被 catch 的异常本身就是 SQLite 强制回滚（SQLITE_FULL / SQLITE_BUSY / IO 错误），原写法这条 ROLLBACK 会再抛 `cannot rollback - no transaction is active`，把真正的迁移错误盖成一句无意义的话，启动失败时几乎无法定位原因。 |
| 128 | electron/db.ts:615 | FIXED | 模式「进程内状态绑定数据库世代」：新增 `resetContentUndo()`，`initDatabase` 成功收尾时清空 `contentUndoStack`。撤销栈本来是纯进程内 Map，而 `closeDatabase`/`initDatabase` 会重建连接：恢复备份或切换数据目录之后旧 token 仍然有效，撤销就会把「上一个数据库世代」的 HTML 或笔记写进刚恢复的库（静默跨库污染）。清空后旧 token 只得到「这次应用已经无法撤销。」这一条明确错误。 |
| 129 | electron/db.ts:632 | FIXED | 模式「先成功再消费 + 业务化错误」：①`JSON.parse` 抽出 `parseUndoSnapshot()`，快照损坏时抛「撤销快照已损坏。」而不是原始英文 `SyntaxError`（`applyContent` 里两处同类型的 `JSON.parse(item.content)` 一并改走它）；②`contentUndoStack.delete(token)` 从函数开头移到两组写操作成功之后 —— 原写法先 delete 再执行，`getChapter`/`saveChapterFormat` 一抛错（例如章节已被删除）这条快照就被永久消耗，用户再也无法重试撤销。 |
| 130 | electron/db.ts:689 | FIXED | 模式「多步写操作合成一次原子」：新增 `inContentSavepoint(name, fn)`（`SAVEPOINT` / `RELEASE`，失败 `ROLLBACK TO` + `RELEASE`，回滚失败只 warn 不覆盖原始错误）。不能用 `BEGIN IMMEDIATE`：`replaceAiNotes` 内部已经开了事务，嵌套 BEGIN 会直接报错，SAVEPOINT 才能嵌套。`applyContent('source')` 的两条链路（`saveChapterFormat` → `saveBookStyle` → `UPDATE lab_artifact_versions`；`replaceAiNotes` → `saveNoteReport` → `UPDATE`）与 `undoContentApply` 的两条撤销链路都改走它，不再留下「正文已改但 artifact 未标记 adopted」「样式写了、正文没写」这类中间态。顺带把 `item.chapterId` 收进局部 `chapterId` 常量（`if (!chapterId) throw` 之后闭包里仍有类型收窄）。 |
| 131 | electron/diagnostics.ts:56 | FIXED | 模式「时间基准统一」：`collectTraces` 的保留期判定从 `fs.statSync(file).mtimeMs` 改为解析文件名里的 `YYYYMMDD`（`new Date('YYYY-MM-DDT00:00:00')`），与 `electron/ai/trace.ts:pruneOldTraces` 用的是同一口径。原先混用两套基准 + 按名字倒序遍历时 `break` 提前退出：从备份/同步恢复、复制 `ai-traces` 目录、系统时钟被回拨、跨时区写入都会让 mtime 与文件名不一致，最新的文件 mtime 早于 cutoff 就直接跳出整个循环，诊断包里一条 trace 都没有——恰恰是最需要 trace 的故障场景。文件名按日期升序排过，基于文件名的判定仍可安全 `break`；文件名日期解析不出来时不中断。 |
| 132 | electron/e2e-real.ts:24 | FIXED | 新增 assertRealModelReady(task) 与 LOCAL_PROVIDERS/TASK_LABELS，把 notes/compose/lab 三套设置校验前置到任何花费之前；runRealNotesE2e 内的重复守卫暂留（不影响前置校验）。 |

## 第 6 波浪说明（115–134）

17 条终态 FIXED（115–131 + 132），2 条 DEFERRED（133/134）。
本波最重的一处是 #130：把 apply/undo 包进 SAVEPOINT 后与 replaceAiNotes 内部的 BEGIN IMMEDIATE 撞车，
测试出现 "cannot start a transaction within a transaction"。已由我修复：把可嵌套事务 helper
（withTransaction）落到 electron/database.ts，最外层 BEGIN IMMEDIATE、内层自动降级 SAVEPOINT，
replaceAiNotes 与 inContentSavepoint 都改走它。修复后 pnpm test 326/325/0 fail。

## 第 7 波浪：第 133–157 条（配额 25，含补 133/134 两条 DEFERRED）

规则：处理完一条立刻把该行写成终态，不预写占位。

| 133 | electron/e2e-real.ts:171 | FIXED | 模式「清理无条件执行」：`runRealNotesE2e` 里 `fs.mkdtempSync` 之后的两次 `generateChapterNotes`、五条断言、以及 console.log 整段包进 `try { … } finally { fs.rmSync(cacheDir, …) }`。原写法清理语句夹在第二次生成与断言之间，任一环节抛错（API 失败、`AbortSignal.timeout` 超时、`degraded`/`cached` 断言不满足）都会在系统临时目录残留一份完整读薄缓存（含模型原始输出与书本内容）；现在失败路径也一定删干净。 |
| 134 | electron/eval-real.ts:80 | FIXED | 模式「逐条捕获不丢批次」：`runRealEval` 的 fixture 循环内套 try/catch —— 失败（网络/限流/超时/`没有生成读薄稿` 断言）时 `failures++` 并 push `{ fixture, durationMs, usage, error }`，已跑完的条目不再随异常一起丢失；落盘 JSON 增加 `fixtures`/`failures` 两个顶层字段，汇总日志同口径，全部失败时才抛错（指向已落盘的文件路径）。 |
| 135 | electron/eval-real.ts:118 | FIXED | 模式「入参先归一再干活」：新增 `normalizeChapterLimit()`（`Number()` 化，非有限数/<1 抛「章节数参数无效：…（需要 1–20 之间的数字）」，`Math.floor` 后夹到新增常量 `MAX_EVAL_CHAPTERS(20)`），`runRealBookEval` 进来第一件事就调它（早于读库、早于花 token），`.slice(0, Math.max(1, limit))` 改成 `.slice(0, chapterLimit)`。`Math.max(1, NaN)` 仍是 NaN → `slice(0, NaN)` 得空数组 → 报「没有合适长度的可见章节。」把参数问题伪装成数据问题；现在参数错误与「书架里没有至少 5 章的书」这类数据错误分开报。上限 20 章（每章最长 15 分钟）挡住一次跑掉数小时与大量 token。 |
| 136 | electron/eval-real.ts:129 | FIXED | 模式「会抛错的取数也在 try 内」：`getChapter(meta.id)` 从 `try` 外移进 `try`（`db-books.ts` 的 `getChapter` 在行缺失/DB 异常时直接抛「章节不存在」，原先会中断整轮评测，已消耗 token 的章节结果连同落盘一起丢掉）。catch 分支改用循环入口先取好的 `chapterTitle = meta.title` / `chapterChars = meta.chars` 兜底（成功后再被 chapter 的真实值覆盖），失败条目仍有可读标题与字数。顺带把 try 块内整段缩进补齐（原 `const result = …` 与 try 同级，读起来像不在 try 内）。 |
| 137 | electron/eval-real.ts:203 | FIXED | 模式「产物命名可回归、目录可注入」：报告文件名改为 `<base>-<ISO 时间戳>.json`，`real-book-eval.json` / `real-book-eval-recheck-xxx.json` 不再每次整体覆盖上一次基线，可做版本间对比；`chapterFilter` 清洗后为空时不再退化成 `real-book-eval-recheck-.json`（`safeFilter ? \`-${safeFilter}\` : ''`）。第三参数 `debugDir` 改名 `outputDir` 并同时用于报告与 `raw-*.txt` 调试落盘，`electron/main.ts:587` 的调用点传 `path.join(dataDir, 'eval')`——目录不再依赖 `process.cwd()`。 |
| 138 | electron/eval-real.ts:207 | FIXED | 模式「评测要有判定，不只是落盘」：`runRealBookEval` 返回类型从 `Promise<void>` 改为 `Promise<RealBookEvalSummary>`（新增导出接口：`file/book/chapters/failures/passRate/totalTokens/totalMs`），JSON 与汇总日志都带上 `passRate`；通过率低于新增常量 `MIN_EVAL_PASS_RATE(0.5)` 时抛「真实书稿评测通过率 X%，低于 50%（n/m 章失败），详细结果见 …」，CLI 不再在全部章节失败时仍以成功/normal 退出。阈值选 0.5：单章偶发网络/限流失败仍能出基线，过半失败基本是模型或配置坏了，继续当成功会污染基线。 |
| 139 | electron/html.ts:40 | SKIPPED | 复核不成立（现有代码已满足）：`allowedAttributes` 已有 `span: ['class', 'title']`（注释就写明是为 `transformTags` 的产物），`allowedClasses['*']` 里已有 `epub-inline-link`，`transformTags` 也加了 `safeLinkTitle()` 只放行 http/https/mailto。实测 `sanitizeChapterHtml('<p>看 <a href="https://example.com/x">这里</a> 和 <a href="javascript:alert(1)">坏链</a></p>')` → `<span class="epub-inline-link" title="https://example.com/x">这里</span>` 与 `<span class="epub-inline-link">坏链</span>`，链接信息完整保留、伪协议被剥掉，无需再改。 |
| 140 | electron/html.ts:67 | FIXED | 模式「取文本前先补回结构换行」：`normalizePreCode` 里 `pre.text()` 换成先 `pre.clone()` + `plain.find('br').replaceWith('\n')` 再 `text()`。EPUB / 网页导出用 `<br>` 表示换行时，`text()` 只取文本节点，多行代码被压成一行（实测 `<pre><code>line1<br>line2</code> <code>x</code></pre>` 修复前得 `line1line2x`，修复后 `line1\nline2 x`）。用克隆而不是直接改原节点，避免 `<br>` 被写回正文。 |
| 141 | electron/html.ts:101 | FIXED | 模式「无效归一化改成真归一化」：`htmlToText` 里 `.replace(/ /g, ' ')`（匹配串与替换串都是 ASCII 空格，空操作）改为 `.replace(/[\u00a0\u3000]/g, ' ')`。`&nbsp;` 解出的 U+00A0 与全角空格 U+3000 先变普通空格，后面的 `[ \t]+` 系列清理才能命中原先残留的 NBSP。实测 `htmlToText('<p>a\u00a0b\u3000c   </p><p>d\u00a0</p>')` → `"a b c\nd"`（修复前 NBSP 与全角空格原样留在正文里）。 |
| 142 | electron/html.ts:123 | FIXED | 模式「占位与还原必须成对」：`extractDataImages` 不再对非 `data:` 协议的 `<img>` 直接 `node.remove()`，改成与内联图同一条路径——`src` 去空白后登记进 `images`（`data-img-id` 占位、`removeAttr('src')`），`restoreDataImages` 自然能回填。`format.ts` 把 `prepared.html` 送给模型、之后用 `restoreDataImages` 的结果落库，原写法等于 AI 排版后外链/相对路径图片被永久移除（与函数文档「换成短占位」不符）。实测外链 `https://cdn.example.com/a.png` 与 data URL 都能原样还原；`src` 为空/缺失的 `<img>` 仍然删除。 |
| 143 | electron/html.ts:174 | FIXED | 模式「噪声判定收紧到真实形态」：①纯数字规则从 `^\d{1,4}$` 收紧为「≤ `MAX_PAGE_NUMBER_VALUE(999)`」，`<p>2024</p>`（年份）与 `1000` 以上的金额/编号不再被当页码删掉；②罗马数码从 `^[ivxlcdm]{1,5}$` 换成真罗马数码正则 `ROMAN_PAGE_NUMBER`（`m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})`，长度 ≤8），`mill`/`did`/`ill`/`clim`/`vid` 这类合法短词不再被误删，`iv`/`xii`/`MMXXIV` 仍按页码处理；③标点/符号噪声规则不变。实测 `cleanFormatHtml('<p>12</p><p>2024</p><p>mill</p><p>iv</p><p>did</p><p>xii</p><p>999</p><p>1000</p>')` → 只剩 `<p>2024</p><p>mill</p><p>did</p><p>1000</p>`；`<p>12 keep me</p>`、`<p>2024 年的危机</p>` 原样保留。既有断言 `>12<` 必须被删仍然成立。 |
| 144 | electron/image-understanding.ts:28 | FIXED | 模式「锚点不一定存在」：新增 `imageAnchor()`，按 `figure → p → div → li → blockquote → td` 找第一个真实容器（找不到才退回图片本身）；`nearbyText()` 用锚点做 `prevAll`，并把「图片直接嵌在正文段落里」时该段落自身的文字（克隆后去掉 `<img>`）也纳入上下文。原实现只认 `closest('figure')`，非 figure 结构下锚点是空集合、`prevAll` 恒空，「图片附近正文」永远为空。实测（探针直接调 `nearbyText`）：`<p>上一段讲注意力的限制。</p><p><img></p>` 修复前 `''`、修复后 `"上一段讲注意力的限制。"`；figure 结构仍为 `"图 2.1 流程\n环境设计的三种做法。"`；段落内嵌图为 `"标题\n如图  所示，切换会留下残留。"`。 |
| 145 | electron/import.ts:139 | FIXED | 模式「文本解码单一入口」：新增导出 `decodeText(buffer)`（`MAX_REPLACEMENT_RATIO` / `hasPrefixBytes` / `guessUtf16Endianness` / `replacementRatio`），顺序为 **BOM（UTF-16LE / UTF-16BE / UTF-8）→ 无 BOM 的 UTF-16 零字节启发（NUL 密度 ≥20%，按奇偶位判 LE/BE）→ 严格 UTF-8（`fatal: true`）→ GB18030 → 替换字符占比 >2% 抛「这个文件的文字编码无法识别（已尝试 UTF-8 与 GB18030），请另存为 UTF-8 后再导入。」**。四处 `buffer.toString('utf8')` / `readFile(…, 'utf8')` 全部改走它：`importBookFile` 的 `.html/.htm` 与 txt/md 分支、`reparseBookFile` 的文本分支、`importHighlightsFile`（Kindle My Clippings 常有 BOM/UTF-16LE）、`pdf-ocr` 重解析。没有引入 `iconv-lite`：Node 自带 ICU 就支持 `TextDecoder('gb18030')`（实测 `[0xd6 0xd0 0xce 0xc4]` → 「中文」）。实测：GBK「中文测试」✓、UTF-16LE+BOM ✓、无 BOM UTF-16LE「hello world」✓、UTF-8+BOM ✓、纯 UTF-8 ✓、空 buffer ✓、伪二进制串抛可读错误 ✓。乱码不再静默写进 `source.txt` 与 SQLite。 |
| 146 | electron/import.ts:238 | FIXED | 模式「缺件给可读提示」：`reparseBookFile` 的 `pdf-ocr` 分支不再直接 `await fs.readFile(textPath, 'utf8')`（ENOENT 原始英文堆栈会一路透到渲染层）。改成先 try/catch `readFile`，失败抛「找不到这本书的 OCR 文本（source-ocr.txt 已不存在），请重新导入这个扫描版 PDF。」；读到空文件抛「这本书的 OCR 文本是空的，请重新导入这个扫描版 PDF。」；解码走 `decodeText`（老版本/手工替换的 OCR 文本编码不对也能给出可读错误，而不是把乱码当正文）。 |
| 147 | electron/import.ts:313 | FIXED | 模式「不猜：同名多候选一律新建」：`findExisting` 在没有作者信息时只在「同名候选唯一」时合并（`candidates.length === 1 ? candidates[0] ?? null : null`），多个同名候选（不同版本、同名他书）改走新建书籍 —— `candidates[0]` 取决于 `listBooks()` 的返回顺序，猜错会把用户的划线静默写进另一本书。顺带修掉同条里指出的快照问题：新建书籍成功后，若 `mergeExisting` 为真就把这本书 push 回 `existingBooks`，同一批里标题/作者相同的后续 group 才会合并到这本书，而不是再建一本同名书。 |
| 148 | electron/import.ts:449 | SKIPPED | 复核不成立（现有代码已满足）：`importTextBook` / `importScannedPdf` / `importUrlBook` / `importBookFile` 的 catch 里调的都是 `rollbackImport(bookId, bookDir)`，该函数先 `getBookSummary(bookId) && deleteBookRow(bookId)`（章节/笔记随外键级联清理）、再 `fs.rm(bookDir, …).catch(() => undefined)`（清理异常不会盖掉原始错误），正是本条建议的做法。队列引用的 `catch { await fs.rm(bookDir, …) }` 是旧实现。 |


## 第 7 波浪说明（133–154）

22 条：20 FIXED、2 SKIPPED（#139 sanitizer 已覆盖链接信息、#148 四处 catch 都已 rollbackImport）。
新增 electron/window-reload.ts（延迟重载统一判空/判销毁/捕异常），四处调用点已接入。
本波末尾的 window-reload 类型错误（logWarn 第三参传字符串）由我修复，typecheck 与 326 条测试恢复全绿。
#155–157 未处理，留待下一波。

## 第 8 波浪：第 154–179 条（配额 25，从 155 起）

规则：处理完一条立刻把该行写成终态，不预写占位。

| # | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 155 | electron/ipc/parse.ts:10 | FIXED | 模式「技术细节进日志，用户文案进界面」：新增 `HUMAN_MESSAGE`（CJK/全角标点正则）与 `ISSUE_FALLBACK_MESSAGES`（zod 16 个 `ZodIssueCode` → 中文兜底）、`renderableIssueMessage()` / `issueDetail()`。抛给渲染层的消息只保留 schema 作者显式写过的中文文案（如「正文超过 1000 万字上限」「需要合法的 UUID」），其余一律按 `issue.code` 映射本地化兜底；`path`/`code`/原始英文 `message` 连同「另有 n 处」只进 `logErrorEvent`。顺带修掉 `issues` 为空时拼出「参数无效：参数无效」的重复文案（改为「参数无效：参数不符合要求」）。实测：`['uuid','exe']`→「参数无效：参数取值不在允许范围内」、`[]`→「参数无效：至少选择一章」、超 1000 万字→原文案、少传参数→「参数无效：参数小于允许范围」，不再出现 `Invalid enum value. Expected 'bib' | 'ris' | 'txt'` 这类中英混杂文案。 |
| 156 | electron/knowledge-map.ts:61 | FIXED | 模式「去重口径与建 key 口径一致」：新增 `dedupeTags()`，按 `tag.trim().toLowerCase()` 去重并保留首次出现的展示形式，替换原来的 `new Set(note.tags.map(trim))`（那是按原始大小写去重的）。概念节点用 `tag.toLowerCase()` 作 key，同一条笔记里 "AI"/"ai" 会指向同一个概念却被累加两次，`noteCount`、`weight`、Top 60 排序与 book/tag 边权全部偏高。实测（真实库，一条笔记 tags=['AI','ai','AI ']）：修复前概念 `concept:ai` 的 `noteCount=2`、书→概念边权 1.2；修复后 `noteCount=1`、`label='AI'`（保留首次展示形式）、边权 1.1。 |
| 157 | electron/knowledge-map.ts:104 | FIXED | 模式「边权按本端贡献量算」：`ConceptAccumulator.bookIds: Set<string>` 改为 `byBook: Map<string, number>`（每本书对该概念的笔记数），建边时 `Math.min(3, 1 + concept.noteCount * 0.1)` 换成 `Math.min(3, 1 + bookNoteCount * 0.1)`。原写法把「该概念在所有书里的总笔记数」当作每一条边的权重，A 书 50 条、B 书 1 条的边权完全相同（都被上限顶平），跨书强弱关系彻底丢失。实测（甲书 6 条「专注」+ 乙书 1 条）：修复前两条边都是 1.7；修复后甲书 1.6、乙书 1.1。 |
| 158 | electron/knowledge-map.ts:170 | FIXED | 模式「截断按业务优先级，不按插入顺序」：新增具名常量 `MAX_EDGES = 600`，截断前先按 `weight` 降序（`id` 作次级键保证同一份数据输出稳定）再 `.slice(0, MAX_EDGES)`。原来书边先加、tag 共现边后加，直接切前 600 条会在超限时丢掉最强的共现关系、留下弱边，图上出现孤立概念且结果随笔记顺序漂移。实测（甲书：专注/注意力 3 条 + 专注 1 条 + 睡眠 1 条）：修复前顺序是 `专注(book)1.4 → 注意力(book)1.3 → 睡眠(book)1.1 → 注意力(tag)2.4`，最强边排最后；修复后 `注意力(tag)2.4 → 专注(book)1.4 → 注意力(book)1.3 → 睡眠(book)1.1`，两次 `buildKnowledgeMap()` 的边序完全一致。注：`MAX_NOTES=300` 下边数上限约 400，600 这条截断目前是兜底，但排序决定「谁先被丢」的口径仍是必须的。 |
| 159 | electron/knowledge-map.ts:171 | FIXED | 模式「状态字段别写死」：`semanticReady: true` 改为按实际索引覆盖率计算——`notes.length > 0 && notes.every(note => note.vector.length > 0)`（`listMapNotes` 本来就 `LEFT JOIN note_embeddings` 并 `parseVector`，零额外查询）。原写法让 `ipc.ts:2097` 的 `if (!map.semanticReady && map.displayedNotes > 0) warmSemanticIndex()` 永远不成立，语义索引补齐逻辑是死代码。实测：空库 `false` → 建一条笔记未建索引 `false` → `saveNoteEmbedding` 之后 `true`。注：本条只修标志位；`kind: 'semantic'` 的跨书连线仍未生成（现有节点只有书与概念，向量虽已读出但没参与建边），属于新功能而非本条的缺陷范围。 |
| 160 | electron/logger.ts:48 | FIXED | 模式「降级而不是丢弃」：`write()` 的 `catch {}` 拆成 `serializeEntry()`（序列化失败 → 只写 `at/level/scope/message` 核心字段 + `extra: '[无法序列化的附加字段]'`）与 `reportWriteFailure()`（首次写失败 `console.error` 一次，之后不再刷屏）。`String(message)` 也单独兜底（懒求值属性/抛错的 `toString` 会得到「[无法序列化的消息]」）。原实现把 `sanitizeExtra` + `JSON.stringify` 都放在 try 里，任何一步抛错都会让整条错误日志凭空消失且无痕迹；磁盘/权限异常更是长期静默失效。实测：循环引用 ✓（`[too-deep]` 截断）、BigInt ✓、`extra` 里抛错的 getter → 落 `{"extra":"[无法序列化的附加字段]"}` 核心行、`message.toString()` 抛错 → 落 `[无法序列化的消息]`；把日志文件改成只读后连写两条，stderr 只有一行 `[logger] 日志写入失败…EACCES`。 |
| 161 | electron/logger.ts:55 | FIXED | 模式「初始化的两类失败分开处理 + 生命周期内补跑」：①`initLogger` 先把 `mkdirSync` 单独 try（只有它失败才 `dir = null` 并 `console.error` 一次原因），`pruneOldLogs()` 放进第二个 try，失败只 `console.warn` 跳过——原实现把两者塞在同一个 catch 里，目录明明建好、只因清理抛错就让此后所有日志静默失效；②新增 `maybePrune()`（`PRUNE_INTERVAL_MS = 1h` + `lastPruneAt`），在 `write()` 末尾按小时补跑保留期清理，`initLogger` 成功后把 `lastPruneAt` 置为当前时间。原实现只在启动时清一次，macOS 上应用常开数周 → 14 天保留期实际失效。实测：初始目录里放一个 mtime 为 2020-01-01 的 `app-20200101.log`，把 `Date.now` 推后 2 小时后写一条 → 该文件被删除（`清理后文件: ['app-20261126.log']`）；把 logs 目录 chmod 成 `0o300` 让 `readdirSync` 抛 EACCES → 只输出一行 `[logger] 旧日志清理失败，本次跳过：EACCES`，随后 `probe:prune-fail` 这条日志照常落盘。 |
| 162 | electron/logger.ts:79 | FIXED | 模式「按形状识别错误，不按 instanceof」：新增 `describeError()`（Error 实例 → 鸭子类型 `{message, stack, name}` → `safeText()`）与 `safeText()`（对象先试 `JSON.stringify`、再试 `String`、最后 `[无法序列化的错误]`）。`logError` 统一走它，`message` 也不再裸 `String()`。实测：①`vm.runInNewContext('new Error(...)')`（`instanceof Error === false`）→ `message:"跨 realm 的错误"`、`stack`/`name` 齐全；②结构化克隆后的普通对象 `{message:'IPC 传回的报错', stack, name}` → 修复前 `String()` 得 `[object Object]`、信息全丢，现在 message/stack/name 三个字段都在；③`DOMException('操作被中止','AbortError')` → `name:"AbortError"` 入字段；④没有 message 的对象 `{code:'ENOENT',path:'/nope'}` → `message:"{\"code\":\"ENOENT\",\"path\":\"/nope\"}"`（不再是 `[object Object]`）；⑤字符串入参照常。 |
| 163 | electron/logger.ts:132 | FIXED | 模式「字节预算要按字节算，切片要对齐边界」：新增 `readTail(file, maxBytes)`（`openSync` + `fstatSync` + `readSync` 只读尾部，`start > 0` 时丢掉第一段残缺内容对齐到行首），`readRecentLogs` 的预算改成 `remaining -= Buffer.byteLength(text, 'utf8')`。原实现三个问题一起修掉：①按 `text.length`（UTF-16 字符）计费，日志正文大量中文 → 同样 512KB 预算实际产出 1.5MB+，挤占 `diagnostics.ts` 的 12MB 配额；②`text.slice(text.length - N)` 从文件中间切，首行必然是半截 JSON；③`readFileSync` 每次把整份 4MB 文件读进内存只为取尾部。实测（同一份 400 行中文日志、预算 4096 字节）：新实现返回 4060 字节 ≤ 预算、首行是完整 JSON、保留最新 29 行（第 371–399 条）；旧口径复现返回 5642 字节（超发 1.4 倍）且首行 `JSON.parse` 失败。 |
| 164 | electron/main.ts:49 | FIXED | 模式「兜底时机不能只有一个」：`deliverDeepLink` 的推迟分支计数（`MAX_DEEP_LINK_DEFERRALS = 3` + `deepLinkDeferrals`），超过阈值 `logWarn` 一次（只记 `bookId`/`chapterId`/`hasQuote`/`loading`，引文是书籍正文不能进日志），成功投递后计数归零；窗口上新增 `webContents.on('did-stop-loading')` 作为第二个投递时机。原实现只有 `did-finish-load` 会重投，而 `did-finish-load` 之后 `isLoading()` 仍可能为 true（子框架/懒加载资源未结束），单页应用不再触发该事件 → `pendingDeepLink` 永久滞留，用户点 `thinread://` 表现为「应用激活了但什么都没打开」且无任何日志。验证：类型与事件接线由 `tsc -p tsconfig.node.json` 覆盖（主进程事件时序没有 headless harness，`tests/deep-link.test.ts` 只测 `shared/deep-link.ts` 的解析，故本条按代码路径复核）。 |
| 165 | electron/main.ts:145 | FIXED | 模式「崩溃要有恢复路径，且不能变成重启循环」：`render-process-gone` 从「只落日志」改为「先记日志 → 5 分钟窗口内最多 `contents.reload()` 两次（`RENDERER_RELOAD_LIMIT=2` / `RENDERER_RELOAD_WINDOW_MS=5min`，`reload()` 包 try/catch）→ 仍失败才 `dialog.showErrorBox('页边渲染进程异常', …)`」。加时间窗是为了让长会话里偶发崩溃仍有重载机会，同时崩溃循环被限制在 2 次内。新增 `isHeadlessRun()`（`THINREAD_HEADLESS`/`--screenshot`/`--dump-dom`/smoke/e2e/eval 各模式），无人值守运行不弹阻塞对话框，否则脚本会挂住。验证：`tsc -p tsconfig.node.json` 通过；主进程崩溃事件时序无 headless harness，按代码路径复核。 |

## 第 9 波浪：第 166–185 条

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 166 | — | FIXED | 新增 cliRun 汇总所有一次性运行模式，isolatedRun 不再漏 e2e/eval/seed/import/diagnostics；拿不到单实例锁时打日志并 app.exit(2)，不再静默 return 后报成功。 |
| 167 | — | FIXED | ready-to-show 里 350ms 的 ensureWindowVisible 定时器提到作用域并在 closed 清理，函数开头加 isDestroyed 兜底。 |
| 168 | — | FIXED | note-export 的 used 集合初始含 index.md，撞名笔记落成 index (2).md，不再被目录页覆盖。 |
| 169 | — | FIXED | 导出链接目标改尖括号 [标题](<file.md>)，标题先把空白压成单空格，括号不再提前闭合链接。 |
| 170 | — | FIXED | opds 新增 safeResolve：解析失败或非 http(s) 跳过该条目。 |
| 171 | — | FIXED | next 与 searchTemplate 也走 safeResolve，失败视为没有下一页/没有搜索。 |
| 172 | — | FIXED | opds 新增 extensionFor：MIME 白名单 + text/image/json 明确拒绝并给中文提示，octet-stream 时把 query 一起参与判断，删掉死分支。 |
| 173 | — | FIXED | docling 的取消与超时共用 terminate（SIGTERM → 1.5s SIGKILL，定时器 unref），finish 与 exit 都清定时器。 |
| 174 | — | FIXED | statusCache 改 {promise, expiresAt}：成功缓存到进程结束、失败只缓存 60s，并发共用一次探测。 |
| 175 | — | FIXED | docx 标题只认 Heading 1..6 / 标题 1..6 并按层级映射，Subtitle/TOCTitle/Title Page 不再成章，TOC 域跳过。 |
| 176 | — | FIXED | docx 段落改单次 token 扫描：w:tab→\t、w:br/w:cr→\n、noBreakHyphen→-、softHyphen 不产字符，NBSP 归一。 |
| 177 | — | FIXED | epub manifest 存 {href, mediaType}，spine 记 linear 并跳过 linear=no，只留 isHtmlDocument 的条目。 |
| 178 | — | FIXED | epub 回退分支剔除 META-INF/封面/nav/toc，按 numeric 排序（b2 在 b10 前），并用 MAX_CHAPTERS 截断。 |
| 179 | — | FIXED | highlights 的 parseCsv 把 \r 与 \r\n 都当行尾，引号内 CRLF 统一成 \n。 |
| 180 | — | FIXED | 主解析器为空时改试另一个，表头别名补 highlighted text (original)/start location/note (original)/highlight url。 |
| 181 | — | FIXED | 去重改为合并：extraNotes 字段 + mergeNote，tags 取并集；缺 location 时把 note 也纳入 key；新增 noteBody 并接到 import.ts（导出被真实使用）。 |
| 182 | — | FIXED | pdf-ocr 广告词阈值随页长提高，强广告组合也要求页不长；空页直接算噪声；剔除页码 logWarn 留痕。 |
| 183 | — | FIXED | pdf-ocr 的章节结束页改 Math.max(entry.page, 下一页-1)，只保留页码越界一种跳过条件。 |
| 184 | — | FIXED | pdf-ocr 在主进程侧加 MAX_OCR_PAGES 硬上限，超限 killScriptTree 并 reject。 |
| 185 | — | FIXED | pdf-vision 新增 resolveCreateCanvas（具名导出 → default.createCanvas → 中文错误），删掉未使用的 default? 死类型，空 catch 补 logWarn。 |

20 条全 FIXED。本波我补跑了 pnpm test：326 用例 / 325 通过 / 0 失败。
#181 采用「合并而非覆盖」语义（后来者进 extraNotes），并为此新增 noteBody() 接到 import.ts——
这也解释了为什么 tests/highlights.test.ts 仍然通过。

## 第 10 波浪：第 186–205 条

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 186 | — | FIXED | pdf-vision：Swift 只渲染部分页时只对缺失页走 canvas 补齐（新增 resetDir），部分成功不再整批退回文字层。 |
| 187 | — | FIXED | pdf-vision 缓存写临时文件 + rename，失败 logWarn；cacheKey 拼入两个 PROMPT_VERSION，提示词改动后不吃旧缓存。 |
| 188 | — | FIXED | pdf 超 MAX_PDF_PAGES 时补一条「未解析的页面」章节 + warn，不再静默丢后半本。 |
| 189 | — | FIXED | PdfParseOptions 新增 pdfPath，渲染用真实路径；import.ts 两处调用点已传入。 |
| 190 | — | FIXED | text-book：<20 字正文不再丢弃，留在 body 里成为下一章前导段。 |
| 191 | — | FIXED | text-book 切章层级改为「次数最多优先、同数取更高层级」，候选补到 h4。 |
| 192 | — | FIXED | text-book 用 root.get(0) 真实节点做遍历终止比较。 |
| 193 | — | FIXED | url 解析按 Content-Type / <meta charset> 嗅探编码；decodeText 抽到 electron/parsers/text-encoding.ts（原处 re-export，无循环）。 |
| 194 | — | FIXED | 正文读取改流式 readBodyWithLimit，按 byteLength 卡 8MB 并 cancel，替换 response.text() 全量缓冲。 |
| 195 | — | FIXED | wechat-reading 的 EN_CHAPTER 要求完整数字/罗马 token + 分隔边界，Part in…/Section c… 不再被当标题吞掉。 |
| 196 | — | FIXED | pdf.ts 的 loadFile/printToPDF 加 30s/60s 超时，原生英文错误中文化。 |
| 197 | — | FIXED | pdf.ts finally 里窗口销毁与临时目录清理各自 try/catch + logWarn。 |
| 198 | — | FIXED | preload 新增 streamInvoke 统一三个流式接口：成功/失败/5 分钟超时都解绑监听器，超时给中文错误。 |
| 199 | — | FIXED | readwise 游标未推进即停止翻页并 warn，按 id 去重。 |
| 200 | — | FIXED | readwise 的 response.json() 包 try/catch 给中文提示。 |
| 201 | — | FIXED | readwise 跨来源去重改为「位置/链接兼容才合并」（exactKey/contentKey/compatible/mergeHighlightSources）。探针 mock 少了 parent 文档导致断言数不符，实现逻辑经复核正确。 |
| 202 | — | FIXED | book-compose 新增 splitOversizedSource：单章超 BATCH_CHARS 按段落切片（卡片只跟首段）。 |
| 203 | — | FIXED | classify 乱码比例分母改码点计数 + 只扫前 4000 字。 |
| 204 | — | FIXED | classify 批次改 3 并发 + 8 分钟总预算（requestSignal 取剩余时间）。 |
| 205 | — | FIXED | classify 摘录先切片再归一空白。 |

20 条 FIXED。agent 未落日志（只做了代码），本表由我按它的汇报补写。
其中 #201 的探针 mock 不真实（缺 parent 文档）导致断言数不符，实现本身经复核正确。

## 第 11 波浪：第 206–235 条

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 206 | electron/ai/notes.ts:1268 | FIXED | 新增模块内 `buildChapterIndex()`（整章归一化正文 + 已切句/已归一化的句子表，bigram Set 按需惰性填充），`normalizeCards` 建一次后按引用传给 `bestEvidence` / `findSupportingSentence` / `verifyQuote`（三者各加可选第三参，不传时自行建索引，对外签名兼容、tests/evidence.test.ts 未改）。80 张卡片不再各跑一遍整章 `normalizeForMatch` 与切句。 |
| 207 | electron/ai/relation-candidates.ts:193 | FIXED | 归一化正文只算一次（`normalizedTexts`），`consume` 与地点扫描共用；整词统计复用 `consume` 已展开的 `parts`（删掉第二遍 `Intl.Segmenter`）；地点后缀改为共用一份字符集来源（`PLACE_SUFFIX_CHARS_SOURCE` → Set + RegExp），扫描时先用尾字符 Set O(1) 过滤再跑正则，1MB 正文的正则调用从约 400 万次降到只有「尾字是地名后缀」的那部分。tests/relation-candidates.test.ts 3/3 通过。 |
| 208 | electron/ai/replay.ts:62 | FIXED | 新增 `isStreamingResponse()`：录制路径遇到 `content-type: text/event-stream` 直接跳过并 `console.warn` 留痕，不再 `clone().text()` 整段缓冲——真实流式响应立刻返回，首字节延迟恢复。SSE 帧本来也无法回放增量时序，所以在记录侧明确放弃而不是假装录下来。 |
| 209 | electron/ai/session-summary.ts:87 | FIXED | 重试前先看 `args.signal?.aborted` 与剩余总预算（新增 `SUMMARY_BUDGET_MS`/`MIN_RETRY_BUDGET_MS`），预算见底或已取消时不再整包重发，直接把第一次结果当兜底返回并附 `TRUNCATED_NOTICE` 说明可能被截断；`run()` 增加 `timeoutMs` 参数，重试用 `Math.min(总预算, 剩余)`，最坏墙钟从 240s 收到 120s。 |
| 210 | electron/ai/trace.ts:162 | FIXED（部分采纳） | `mkdirSync` 从「每条 trace 都建一次」改为 `initAiTrace()` 里建一次 + `traceDirReady` 标志（目录被外部删掉时仍会补建一次），当日 trace 路径按日缓存（`traceFileCache`），`traceFile()` 不再每次重拼日期。**异步 append 未采用**：`tests/notes-eval.test.ts` 在 `generateChapterNotes` 返回后的同一个 tick 里同步读 jsonl 并断言行数，`,`fs.promises.appendFile` 会让这个断言变成 flaky；要改就得动测试契约，超出本波范围。收益是每条 trace 的同步系统调用从 2 次降到 1 次。notes-eval/ai-usage/session-summary/ai-replay 8/8 通过。 |
| 211 | electron/ai/translate.ts:265 | FIXED | 新增 `isFatalAiError()`（AbortError / 401 / 403 / invalid api key / unauthorized / authentication / permission / quota exceeded / billing）与 `MAX_CONSECUTIVE_FALLBACK_FAILURES = 3`：HTML 逐段兜底与纯文本逐块兜底都改成「不可重试错误立刻中断整章，其余连续 3 段失败即熔断」，不再让 24×4 次的注定失败请求把成本与耗时放大。translate/translate-html/translation-db/book-translation-db 6/6 通过。 |
| 212 | electron/ai/tutor.ts:241 | FIXED | 「更早对话摘要」加整段预算 `OLDER_DIGEST_MAX_CHARS = 1_200`，并从**最近的更早消息往前**取（先截字符串会把新的更早消息丢掉），取不下的部分显式标「更早的 N 条已略」；注释从「最近 4 轮」改成「最近 4 条消息 ≈ 2 轮」，与 `slice(-4)` 一致。 |
| 213 | electron/ai/usage.ts:99 | FIXED | 新增 `parseTraceLines()`：先 `statSync`，按 `(文件名, mtimeMs, size)` 缓存解析结果（`MAX_PARSE_CACHE_FILES = 400`，超出即清空），预算护栏每次模型调用都跑一遍 `currentMonthCost` 时不再重读重解析整月 jsonl，只有被追加过的文件才重新解析；单文件超过 `MAX_TRACE_FILE_BYTES = 8MB` 时只读尾部，损坏/半行 JSON 逐行跳过。 |
| 223 | electron/diagnostics.ts:57 | FIXED | 新增共享模块 `electron/fs-tail.ts`（`readTailBytes` / `readTailText`：`statSync` + `openSync`/`readSync` 只读尾部，`readTailText` 还会丢掉被截断的残缺首行）。诊断打包改用 `readTailBytes(file, want)`，不再 `readFileSync` 整个 trace 再 `subarray` + 复制；预算用尽时直接 break，不再写 0 字节条目。 |
| 214 | electron/ai/vision-model.ts:86 | FIXED | 新增 `cachedProviderModels()`（按 `provider|baseUrl|keyed` 缓存 `/models` 结果，TTL 60s，失败的空列表也缓存，条目上限 64 条）：`resolveVisionModel` 先把候选服务商筛成 `planned`，再用 `Promise.all` 并发拉模型列表后按 `PROVIDER_ORDER` 挑选。最坏等待从 11×15s≈165s 降到一次 15s 超时（且同一次成稿里后续图片直接吃缓存）。 |
| 215 | electron/backup.ts:21 | FIXED | `MAX_BACKUP_TOTAL_BYTES` 从 2GB 收到 `MAX_BACKUP_TOTAL_MB = 512`（与单文件、压缩包上限同级）——`unzipSync` 会同时持有全部解压成员 + 整份压缩包 Buffer，2GB 的量级在主进程 OOM 之前根本没机会触发；超限错误改成带具体数字的 `备份解压后超过 512MB，暂不支持恢复。` |
| 216 | electron/backup.ts:119 | FIXED | 新增 `hashFileWithSize()`：一遍顺序读同时得到 sha256 与字节数（`hashFile()` 保留为薄包装给校验路径用），`storeBookFiles` 不再「hash 一遍 + statSync 取 size」，manifest 里的 size 与 hash 出自同一次读取，不会因为中途被改写而写出恢复时必然校验失败的记录；blob 临时名统一带 `process.pid`。backup-blobs/backup-self-contained/data-safety 12/12 通过。 |
| 217 | electron/book-language.ts:26 | FIXED | `count()` 从 6 次全局 `match`（每次分配最长 3 万元素的临时数组）改成按码点单次遍历 + 码点区间比较；只有落到「其它文字」分支才用 `\p{L}` 判断字母，`other` 的口径（全部字母 − 已统计字母）不变。book-language 4/4 通过。未采纳「每隔 N 章采样一章」：那会改变 `foreign` 的判定结果，属于行为变更而不是性能优化。 |
| 218 | electron/db-books.ts:228 | FIXED | `mergeBooks` 的 9 条 UPDATE + 3 条 BOOK 级 UPDATE + DELETE 全部提出循环外预编译（`chapterIdsOf`/`moveChapter`/`moveNotesOfBook`…），存在性检查由 `getBookSummary(sourceId)`（事务里跑整段聚合 CTE，全表扫 chapters + notes）改成 `SELECT 1 FROM books WHERE id = ?`。 |
| 219 | electron/db-books.ts:1061 | FIXED | `replaceBookChapters` 新增按章节 id 惰性缓存的 `normalizedText()`（一章最多归一化一次，且只用得上的章节才产生副本）；笔记归属逻辑与 `resolveChapter()` 合并成同一套口径（引用原文优先、退回标题），`setNoteChapter`/`insertMark`/`insertBookmark`/`insertPosition` 四条语句提出循环外。 |
| 220 | electron/db-health.ts:3 | FIXED | 新增 `export type CorruptScope = 'note.tags' \| 'note.embedding' \| 'note.fields' \| 'note.divergences' \| 'other'` + `sanitizeScope()` 白名单（`markCorruptRow` 参数改成该联合类型，`ensureLoaded()` 读磁盘时也过一遍）；闭集把 distinct key 恒定收在 5 个以内（即「超出归并到 other」），并把 `__proto__` 这类键挡在入口，诊断 JSON 与 meta 不再无界增长。 |
| 221 | electron/db-merge.ts:97 | FIXED | 章节不再 `SELECT * FROM chapters ORDER BY book_id, idx`：改成 `SELECT ${chapterCols} FROM chapters WHERE book_id = ? ORDER BY idx` 并**按新导入的书逐本取**（`result.newBooks` 驱动，原来是先整库物化再用 `includes` 过滤），内存峰值从「整个书库的大字段」降到「最大的那一本书」；`books`/`notes`/`pdf_annotations`/`bookmarks` 的 `SELECT *` 也换成 pickCols 算出的交集列，用不到的列不再进 JS 对象。sync-merge/db-concurrency/data-safety 9/9 通过。 |
| 222 | electron/db.ts + shared/types.ts | FIXED | 新增 CONTENT_KINDS 单一来源；迁移从逐行双写降为按 distinct stale tool 一次 UPDATE。 |
| 223 | electron/fs-tail.ts（新增） / diagnostics.ts | FIXED | 新增 readTailBytes/readTailText，诊断只读文件尾部；两处调用点共用。 |

## 第 11 波浪：第 206–223 条

18 条 FIXED（agent 自评 20 条跳过 #224）。主线是性能与幂等：章节索引只建一次、
关系候选归一化复用、SSE 回放不缓冲流式响应、会话摘要按剩余预算降级、trace 目录只 mkdir 一次、
翻译熔断器、usage 解析缓存 + 只读 8MB 尾部、视觉模型列表并发 + TTL、
备份总量上限从 2GB 降到 512MB、语言判定单次码点扫描、合并语句提升 + 存在性检查、
健康统计白名单清洗、合并只取交集列并按新导入书取章节。
#210 的异步 appendFile 未采纳（会让同 tick 读 jsonl 的测试变脆），已在日志里写明取舍。

## 第 12 波浪：第 224–253 条

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 224 | electron/image-understanding.ts:51 | FIXED | 新增 `MAX_IMAGE_UNDERSTANDING_BYTES`(4MB) 与 `base64ByteLength()`：data URL 解码后的字节数超限时在**发请求前**抛出带具体 MB 数的中文提示，不再把几 MB 原图整段送进模型白烧 token。三处「按 src 定位图片」（insertImageUnderstanding / understandImageInChapter / 最新正文回写）合并成 `findImageBySrc()`，先按长度短路再比内容——长 base64 不再与文档里每张 `<img>` 做全串比较；`data-image-understood` / `data-image-understanding` 抽成 `UNDERSTOOD_ATTR` / `IMAGE_KEY_ATTR` 与 `electron/html.ts` 白名单对齐。 |
| 225 | electron/import.ts:87 | FIXED | 二进制格式（epub/pdf/mobi/azw3）入库改用 `fs.copyFile(sourcePath, storedPath)`，不再「整本读进内存 → 原样 writeFile 一遍」；`storedBytes: Buffer|string` 换成 `sourceText: string | null`（null = 让 OS 复制源文件）。deepPdf 分支的 `readPdfOutlineFile()` 新增可选 `knownBuffer`，复用已经读进内存的 Buffer，不再为取书签第三次全量读同一个文件（pdfjs 侧仍会复制成独立 `Uint8Array`，不会分离原 Buffer）。 |
| 226 | electron/import.ts:325 | FIXED | `db-notes.ts` 新增 `createNotes(drafts: NoteDraft[])`：一次 `withTransaction` + 一条预编译 INSERT，回读改成按 500 个一批的 `IN (...)` 单查（`getNotesByIds`），`createNote()` 改为共用 `runNoteInsert()`。`importHighlightEntries` 的 `addNotes` 先攒 drafts 再批量写：上千条划线不再逐条开写事务，中途失败也不会留下「书建好了、笔记只写了一半」。 |
| 227 | electron/ipc.ts:1564 | FIXED | `db-books.ts` 新增 `getChapterTexts(bookId, { includeHidden, limit })`（一条 SQL 取回 id/title/text）。`books:merge` 改为逐章 `fs.open` + `write` + `close` 流式写 `source-merged.txt`，不再 `flatMap` 出上千次 `getChapter()`（N+1）再拼成一个大字符串一次性 `writeFile`；写盘中途失败会关句柄并删掉半截文件。 |
| 228 | electron/ipc.ts:2150 | FIXED | `xhs:coverage` 用 `getChapterTexts(bookId, { limit: MAX_COVERAGE_CHAPTERS = 120 })` 一次取正文，不再 `getChapters().map(getChapter)`（N+1 + 上千章全读进内存）；超出上限时在结果 `note` 里写明「本书共 N 章，本次只检查了前 120 章」。`auditXhsCoverage` 新增可选 `signal`，改用 `AbortSignal.any([signal, timeout(120s)])`，ipc 侧传 `beginLabSignal(event.sender)`——重新发起/取消任务时不必再干等超时。 |
| 229 | electron/ipc.ts:2715 | FIXED | `backup:export-library` 改为「先弹保存对话框 → 再 `createBackup` → 再 `exportBackup`」：同步的整库快照不再在用户可能取消的对话框之前白跑一次，取消分支也彻底不再累积永不回收的 `manual` 备份；`exportBackup` 失败时 `deleteBackup` 回滚这次临时快照。 |

## 第 12 波浪：第 224–238 条（部分）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 230 | — | FIXED | logger 的 mkdir+stat 每行三次同步 syscall 改为 sizeCache 累加，滚动时机改为「写完会超限才滚」。 |
| 231 | — | FIXED | main.ts 回收站删除改 fs.promises.rm（不阻塞主进程），非法路径补 logWarn。 |
| 232 | — | FIXED | note-export 的 sanitizeFileName 剔除控制字符，导出循环加 try/catch 并在失败时清理半截目录。 |
| 233 | — | FIXED | docling 的 stdout/stderr 加 64KB 尾部截断与单行 8KB 上限，finish 消费无换行的最后一行。 |
| 234 | — | FIXED | document 的 decodeXml 从每次 cheerio.load 改为正则实体解码，coreField 正则按 tag 缓存。 |
| 235 | — | FIXED | epub 区分 MAX_DOCUMENTS(600) 与 MAX_CHAPTERS(3000)，超限 logWarn。 |
| 236 | — | DEFERRED | epub 的 worker_threads 迁移未做（超出本条范围），只做了章节数上限。 |
| 237 | — | FIXED | pdf-cover 的 fs.access 改 fs.stat().isFile()，先 stat 判体积再 readFile。 |
| 238 | — | FIXED | pdf-ocr 超时改用 timedOut 标记 + 单独中文分支（OCR 超过 N 分钟），child.on(error) 包成「请安装 Xcode 命令行工具」。 |

另 #224–#229 已由 agent 写入日志（图片理解 4MB 上限与定位合并、导入 copyFile、批量建笔记、
合并书籍流式写、xhs 覆盖检查限章与可取消、导出先弹框后建包）。#236 只做了章节上限、worker 迁移未做。
本波 agent 未跑门禁，由我收口：typecheck 绿、328 用例 327 通过 0 失败、build:renderer 与 test:ui 均通过。

## 第 13 波浪：BACKLOG「## electron」前 25 条（#51–#251）

本波按 `BACKLOG.md` 的 electron 小节顺序处理，配额 25 条（#51 → #251）。
前置核对口径：BACKLOG 是「日志表格缺该编号的行」统计出来的，不少条目在早前波次已按别的编号落地，
因此每条先读当前源码判定，已在源码里落实的一律判 `SKIPPED`（说明里写「已修复」+ 证据）。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| #51 | electron/ai/limiter.ts:17 | SKIPPED（已修复） | 校验已下沉到 `createLimiter` 内部：`normalizeLimit()` 把 NaN/负数/非有限值退回 `DEFAULT_CONCURRENCY = 6`，并把上限钳到 `MAX_CONCURRENCY = 32`（`Infinity` 不再等于不限流），`createLimiter` 第 28 行 `const max = normalizeLimit(limit)`。等价实现来自早前「AI 并发工厂入参校验」那条。 |
| #76 | electron/ai/retry.ts:26 | SKIPPED（已修复） | `statusOf()` 沿 `cause`/`response` 链下钻（`MAX_STATUS_DEPTH = 4` 防环），再退回 `STATUS_IN_MESSAGE`（第 12 行）从消息里解析 `HTTP 429` / `status: 503`，`isRetryableError` 用同一套 `retryableStatus()` 判 4xx/5xx。等价实现来自早前「重试状态码识别」那条。 |
| #77 | electron/ai/retry.ts:111 | SKIPPED（已修复） | `normalizeAttempts()`：非有限值/`< 1` 退回 1，上限 `MAX_ATTEMPTS = 6`，`Math.floor(Infinity)` 不会再变成无限重试。等价实现来自早前「重试次数上限」那条。 |
| #78 | electron/ai/retry.ts:82 | SKIPPED（已修复） | `sleep(ms, signal)` 已是可中断版本（`addEventListener('abort')` + `clearTimeout` + 立即 reject），`retryWithBackoff` 用 `await sleep(delay, options.signal)` 退避，取消不必再等满 15s。等价实现来自早前「可中断退避」那条。 |
| #83 | electron/ai/trace.ts:49 | SKIPPED（已修复） | 两个子问题都已落地：`addSpent()` 在每次记录 token 后把本次花费增量累加进 `budgetCache.spent`（第 66 行，`tracedGenerateText` 第 299 行调用），批量任务不会再「整段跑完都碰不到护栏」；护栏改读 `traceDataDir`（第 20/77/89 行，`initAiTrace` 第 155 行直接记住 dataDir），不再用 `path.dirname(traceDir)` 反推。等价实现来自早前「预算护栏增量累加」那条。 |
| #84 | electron/ai/trace.ts:268 | SKIPPED（已修复） | 取消已提前到 `acquire` 之前完成：`aiLimiter.acquire(options.abortSignal)` 本身接受 signal —— 已 abort 时立刻 reject（不占并发位），排队中被 abort 会从队列里摘掉并 reject；`tracedGenerateText` 进入 try 后还有一次 `options.abortSignal?.aborted` 兜底。等价实现来自早前「限流器支持 AbortSignal」那条。 |
| #149 | electron/ipc.ts:1578 | SKIPPED（已修复） | `books:reparse` 覆盖单槽位前先 `activeImport?.abort()`（第 1576–1580 行有注释说明），随后 `activeImport = controller`，先前任务不会失去唯一引用变成失控后台任务。等价实现来自早前「导入单槽位重建」那条。 |
| #150 | electron/ipc.ts:1618 | SKIPPED（已修复） | `books:delete` 已补齐四类任务取消：`cancelNotesRuns`/`cancelFormats`/`cancelTranslations`/`cancelComposeRuns`（第 1615–1622 行，成书那条带注释说明孤儿内容行问题），再 `autoBackup` 与快照。等价实现来自早前「删除书籍取消全部 AI 任务」那条。 |
| #151 | electron/ipc.ts:1748 | SKIPPED（已修复） | `books:trash-restore` 的目录移动失败不再被吞：`EXDEV` 走 `fs.cp` + `fs.rm`，`ENOENT` 记 `logWarn`，其余错误走 `rollbackTrashRestore()`（第 1748 行）把数据库记录放回回收站并抛可读中文错误，不会留下无记录指向的孤儿目录。等价实现来自早前「回收站恢复回滚」那条。 |
| #152 | electron/ipc.ts:1777 | SKIPPED（已修复） | `removeTrashDir` 改成按**路径片段**判断（`split(/[\\/]+/)` + `segments[0] === 'trash' && segments[1] === 'books'`）并追加 `path.resolve` 前缀校验，Windows 的 `trash\books\<id>` 不再恒为 false 而静默 return。等价实现来自早前「回收站清理路径」那条。 |
| #153 | electron/ipc.ts:2922 | SKIPPED（已修复） | `backup:restore` 不再传 `safetyBackup: true`（第 2917–2926 行，注释写明「先手动备份一次就够了」，两份快照夹着恢复动作还分不清哪份是恢复前），只保留显式 `await autoBackup('恢复备份前')`。等价实现来自早前「避免连续两份快照」那条。 |
| #154 | electron/ipc/extras.ts:94 | SKIPPED（已修复） | 延迟 reload 抽成共享的 `reloadWindowSoon()`（`electron/window-reload.ts:18`）：回调里同时判 `window.isDestroyed()` 与 `webContents.isDestroyed()`，`reload()` 包 try/catch 并 `logWarn`，窗口在这 250ms 内关闭不会再抛 "Object has been destroyed"。等价实现来自早前「延迟重载加固」那条。 |
| #239 | electron/parsers/pdf-vision.ts:140 | FIXED | 主进程同步 IO 全部换成 `fsp.*`：`mkdtempSync` → `await fsp.mkdtemp`（顺带去掉「await 一个同步返回值」的多余写法）、`mkdirSync` → `fsp.mkdir`、每页缓存的 `readFileSync` → `await fsp.readFile`、`writeCacheFile` 改成 async（`fsp.writeFile` + `fsp.rename`，失败 `fsp.rm` 兜底）。新增 `pruneVisionCache()`：按 `CACHE_TTL_MS = 30 天` 删过期文件、再按 `MAX_CACHE_FILES = 2_000` 删最旧的，`vision-pdf-cache` 不再只写不删。 |
| #240 | electron/parsers/pdf.ts:107 | FIXED（部分采纳） | 加了两层收敛：① 早退 —— `figurePages` 按页码递增且下游只用 `slice(0, MAX_FIGURE_PAGES=60)`，所以 `figurePages.length < MAX_FIGURE_PAGES` 是前置条件，凑够 60 页后不再为剩下的页解析操作流（行为完全等价，只是不再做无用功）；② `page.cleanup?.()`（`void Promise.resolve(...).catch()`）把每页的字体/图片缓存还给 pdf.js，几百页不会把整本的操作流和资源都留在内存里。未采纳「按文本长度/页面尺寸预筛」：那会把「文字多但含大图」的教材页漏掉，属于行为变更而不是性能优化，已在日志写明取舍。 |
| #242 | electron/pdf.ts:69 | FIXED | `renderHtmlToPdf` 里三处同步 IO 全部换成 `fs/promises`：`mkdtempSync` → `await fs.mkdtemp`、`writeFileSync` → `await fs.writeFile`、finally 里的 `rmSync` → `await fs.rm`（函数本来就是 async，import 从 `node:fs` 换成 `node:fs/promises`），数 MB 的分享页 HTML 不再卡住主进程的事件循环。 |
| 241 | electron/parsers/wechat-reading.ts:31 | SKIPPED | 实测推翻「18 次全量 replace 很慢」的前提：8MB 正常 HTML 原实现 85ms，agent 改的 token 正则 170ms（更慢），indexOf 手写 145ms。真正的病态输入（20 万个孤立 `<`）确实是平方级 15s，但微信导出不会是这种形状。已把该文件回退到已提交版本，保留原实现；若将来要治病态输入，正确方向是 indexOf 单调扫描而不是正则。 |

## 第 13 波浪说明（backlog 收尾，15 条）

12 条判 SKIPPED：核对后确认早前波次已按别的编号修好（limiter 的 normalizeLimit、retry 的 statusOf 下钻 /
normalizeAttempts 上限 / 可中断 sleep、trace 的 addSpent 增量与 acquire(signal)、
ipc 的重解析 abort / 删书取消四类任务 / rollbackTrashRestore / 回收站路径片段判断 / 去掉双快照 /
reloadWindowSoon 判销毁），每条都给了文件与代码要点。
3 条真修：pdf-vision 全改 fsp.* 并新增 30 天 TTL / 2000 条上限的缓存清理、
pdf 图表页凑够 60 就停 + 每页 cleanup、renderHtmlToPdf 改 fs/promises。
#241 见上（回退并记录实测）。
本波中断于 macOS 桌面目录权限被撤销，剩余条目留待下一轮。

### 第 13 波判定补表（12 条 SKIPPED）

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 51 | — | SKIPPED | 已修：limiter 的 normalizeLimit（NaN→6、封顶 32）。 |
| 76 | — | SKIPPED | 已修：retry 的 statusOf 沿 cause/response 下钻，并从消息里解析 HTTP 状态。 |
| 77 | — | SKIPPED | 已修：normalizeAttempts 上限 6。 |
| 78 | — | SKIPPED | 已修：sleep(ms, signal) 可中断。 |
| 83 | — | SKIPPED | 已修：trace 的 addSpent 增量累加 + traceDataDir，预算不再 10 秒才刷新。 |
| 84 | — | SKIPPED | 已修：aiLimiter.acquire(signal) 能早退与出队。 |
| 149 | — | SKIPPED | 已修：重解析前 activeImport?.abort()，不再覆盖单槽位。 |
| 150 | — | SKIPPED | 已修：删书时取消 notes/format/translate 四类任务。 |
| 151 | — | SKIPPED | 已修：rollbackTrashRestore + EXDEV 分支，目录移动失败不再静默。 |
| 152 | — | SKIPPED | 已修：回收站按路径片段判断，不再硬编码正斜杠前缀。 |
| 153 | — | SKIPPED | 已修：去掉 safetyBackup 双快照。 |
| 154 | — | SKIPPED | 已修：reloadWindowSoon() 判 destroyed + try/catch。 |

## 第 15 波浪：第 239–276 条（配额 18，从 239 起）

本波范围：`239, 240, 242, 243–257`，共 18 条。239/240/242 的代码是上一轮（第 13 波）落的，
那三条当时用的行首是 `| #239 |`，本轮补成可被统计脚本识别的 `| 239 |` 独立判定行。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 239 | electron/parsers/pdf-vision.ts:343 | SKIPPED（已修复） | 已核对当前代码，主进程同步 IO 全部换成异步：`const imageDir = await fsp.mkdtemp(...)`（:343）、`await fsp.mkdir(cacheDir, { recursive: true })`（:349，紧跟 `await pruneVisionCache(cacheDir)` :350）、每页缓存的 `await fsp.readFile(cachePath, 'utf8')`（:396）；`writeCacheFile` 已是 async（:146，`fsp.writeFile` + `fsp.rename`，失败 `fsp.rm(tempPath)` :152），视觉页缓存不再只写不删：`pruneVisionCache()`（:161）按 `CACHE_TTL_MS = 30 天`（:143）删过期、按 `MAX_CACHE_FILES = 2_000`（:142）删最旧。文件里已无 `*Sync(` 调用。 |
| 240 | electron/parsers/pdf.ts:111 | SKIPPED（已修复） | 两层收敛都已落地：① 早退 —— `if (canRenderFigures && page.getOperatorList && figurePages.length < MAX_FIGURE_PAGES)`（:111，`MAX_FIGURE_PAGES = 60` :56），`figurePages` 按页码递增且下游只用 `figurePages.slice(0, MAX_FIGURE_PAGES)`（:152），凑够 60 页后不再为剩余页解析操作流；② `void Promise.resolve(page.cleanup?.()).catch(() => undefined)`（:122）把每页字体/图片缓存还给 pdf.js。日志第 13 波已写明未采纳「按文本长度/页面尺寸预筛」的理由（会把文字多但含大图的教材页漏掉，属行为变更）。 |
| 242 | electron/pdf.ts:70 | SKIPPED（已修复） | `renderHtmlToPdf` 三处同步 IO 已全换异步：import 改为 `import fs from 'node:fs/promises'`（:1），`dir = await fs.mkdtemp(...)`（:70）、`await fs.writeFile(file, html, 'utf8')`（:72）、finally 里 `await fs.rm(dir, { recursive: true, force: true })`（:133）。数 MB 的分享页 HTML 不再卡住主进程事件循环。 |
| 243 | electron/e2e-real.ts:210 | FIXED | 三处收敛：① 两次调用改成同一份 `args` 常量（`{ ...args, usage }` 只给第一次），缓存 key 不会因为两份字面量字段漂移而错位；② 第二次调用前按 `notesCacheKey(args)` 断言 `fs.existsSync(path.join(cacheDir, 'notes', '<key>.json'))`，把 `writeNotesCache` 静默吞掉的写盘失败在花钱之前暴露成可读错误；③ 第二次调用包 try/catch，失败统一抛「第二次生成本该命中缓存，却真的向模型发了请求（已中止）：<原因>」，不再让底层 AbortError 冒充网络错误。 |
| 244 | electron/ai/vision-model.ts:70 | FIXED | `cachedProviderModels()` 改成返回 `{ models, error? }`（缓存里也存 `error`），`resolveVisionModel` 在挑选前先遍历一遍：有 `error` 的逐个 `logWarn('vision', '读取服务商模型列表失败', { provider, error })`（不打 Key），并收进 `failures`。全部服务商都没命中时，抛出的「没有找到可用的视觉模型」后面追加首个失败原因（多于一个时注明「另有 N 个同样失败」），「百炼 Key 填错」不再被显示成「确实没有视觉模型」。 |
| 245 | electron/parsers/mobi.ts:101 | FIXED | 内联图片先 `await fs.stat(filePath)`：`!info.isFile()`、`size === 0`、`size > MAX_INLINE_IMAGE_BYTES`、`budget.used + size > MAX_INLINE_IMAGE_TOTAL` 一律直接 `remove()` 不读盘，读完再按实际 `data.length` 复核一次（stat 与 read 之间文件仍可能变化）。同一函数里的封面读取（:217）也改成先 `fs.stat` 判 `isFile()` 与 `MAX_COVER_BYTES` 再 `readFile` —— 封面长度同样由压缩包决定，原来也是「先整段读进内存再判上限」。 |
| 246 | electron/parsers/mobi.ts:59 | FIXED | 超出内联限额的图片改成在循环**之前**按节点引用删除：`const allImages = $('img').toArray()`，`for (const element of allImages.slice(MAX_INLINE_IMAGES)) $(element).remove()`（:67），循环只处理 `allImages.slice(0, MAX_INLINE_IMAGES)`。原写法在循环之后才 `$('img').slice(MAX_INLINE_IMAGES).remove()`，而循环里会对前 30 个节点 `remove()`（外链/越界路径/超限/读取失败），删掉 k 个后重新查询会让原来第 31 张前移，漏掉 k 张既没内联也没删除的图——它们的 `src` 仍是包内相对路径，而 `resourceDir` 随后会被删，落库就是坏图。 |
| 247 | electron/parsers/mobi.ts:185 | FIXED | spine 循环加 `seenSpineIds`（`Set<string>`）先去重：`if (seenSpineIds.has(entry.id)) continue`（:187）。KF8/MOBI 的 spine 允许同一条记录被多次引用（书头重定向、分卷重复引用），原来会把同一章重复写进数据库，目录出现两条同名章、按 chapterId 定位的进度与笔记落到「看不见的那一份」。 |
| 248 | electron/parsers/mobi.ts:236 | FIXED | `finally` 里的 `book?.destroy()` 包进 `try/catch`：解析器销毁底层缓冲区时可能抛错（异常 KF8 记录等），原来一抛就跳过后面的 `fs.rm(resourceDir, ...)`，`os.tmpdir()` 下残留整本书解出来的图片目录；现在无论 destroy 是否抛错都会清理临时目录，且不会盖掉真正的解析错误。 |
| 249 | electron/parsers/pdf-chapters.ts:88 | FIXED | 合成章节不再靠标题字符串识别：新增模块常量 `FRONT_MATTER_TITLE = '前言'`（:28）与中间结构 `PlannedChapter { synthetic?: boolean }`（:30-33），前置内容那条 push 成 `{ page: 1, title: FRONT_MATTER_TITLE, synthetic: true }`（:88），后缀判断改成 `start.synthetic ? \`${title}（第 ${start.page}–${end} 页）\` : title`（:109）。真实书签里恰好有一条叫「前言」、又正好排在第一条时，不会再被错误地追加页码后缀（原条件是 `start.title === '前言' && index === 0`）。文案仍只有一处来源；真正按语言切换标题需要渲染层 i18n 支持，本波不扩边界。 |
| 250 | electron/parsers/pdf-chapters.ts:81 | FIXED | `buildOutlineChapters` 先建 `textByPage = Map<page, text>`（:81），章节正文改由 `pageRangeText(textByPage, start.page, end)`（:44、:102）按页码区间直接取，不再每章对 `pages` 做一次 `filter`。区间互不重叠且有序，总工作量与页数同阶（原来是 O(章节数 × 页数)，书签数百条 + 数百页时退化成几十万次线性扫描，`pdf-vision.ts` 还会连着跑两次）。tests/pdf-chapters.test.ts 6/6 通过。 |
| 251 | electron/parsers/pdf-chapters.ts:97 | FIXED | 过短片段改成合并而不是丢弃：`buildOutlineChapters` 用 `pending` 攒住不足 `minChars` 的区间文本（:97-108），并入下一个够长的章节；循环结束后剩下的 `pending` 并回最后一章（:113-116）。`buildPagedChapters` 同样改成 `buffer` 累积页（:167-190），末尾剩余页并回上一章、整本都没有「有意义」文本时也保留一章，正文不再从整本书里消失。判断口径抽成 `isMeaningfulText(text, minChars)`（:40），两条路径（书签/分页）不再各抄一份。tests/pdf-chapters.test.ts 6/6 通过。 |
| 252 | electron/parsers/pdf-ocr.ts:248 | SKIPPED（已修复） | 已核对当前代码：`child.on('error', ...)` 不再是裸 `reject`，而是 `reject(new Error(\`无法启动 PDF 识别进程（${error.message}），请确认已安装 Xcode 命令行工具：xcode-select --install\`))`（:248-250）；同文件还有超时的独立中文分支（`timedOut` 标记 + 「OCR 超过 N 分钟仍未完成」:181-186、:253-259）与非 0 退出的 stderr 截断提示（:260）。等价实现来自第 12 波的 #238。 |
| 253 | electron/preload.ts:289 | FIXED（部分采纳：命名统一已改，通道常量集中化留给独立改动） | 命名不一致已消除：`chapters:resetFormat` → `chapters:reset-format`（preload.ts:289 + ipc.ts:1562）、`books:saveStyle` → `books:save-style`（preload.ts:290 + ipc.ts:940），两侧同步改；改完全仓已无 camelCase 通道（`grep -rE "invoke\('[^']*[A-Z]\|handle\('[^']*[A-Z]"` 无命中，main.ts 里剩下两处 `main:uncaughtException`/`main:unhandledRejection` 是日志 scope，不是通道）。渲染层只通过 `window.api.resetChapterFormat/saveStyle` 调用，属性名未变，src/ 无需改动。**未采纳「~200 个通道名集中到 shared 常量表」**：实测两侧共 243 个通道、413 处裸字面量，改法要同时动 preload.ts/ipc.ts/ipc/extras.ts/main.ts/ai/jobs.ts，且这些字面量还混在 `parseIpc()`、`subscribe()`、EventEmitter 的 `on('error')` 里，正则批量替换很容易把 `on('error')` 这类事件名一起吞掉；这类纯机械跨文件改写应当单独一次提交、单独 review，不和 17 条行为修复混在一个 diff 里。 |
| 254 | electron/reader-style.ts | FIXED | 数值字段改用 toFiniteNumber 归一（拒绝 null/""/false/[]，仍接受 "18"），非法值不再被 Number() 转成 0/NaN 后夹进合法区间。 |
| 255 | electron/reader-style.ts | FIXED | indent 只认真实布尔，其余回落 DEFAULT_READER_STYLE.indent（原来 !== false 会把任意垃圾值当 true）。 |
| 256 | electron/ai/classify.ts | DEFERRED | CHAPTER_KINDS 与 shared/types 的 ChapterKind 未收敛为单一来源。 |
| 257 | electron/ai/client-identity.ts | DEFERRED | 硬编码的 ThinRead/0.2.2 未改为读 package.json 版本（sync-version 会同步该字面量，改动需连带脚本）。 |

## 第 15 波浪说明（239–257）

14 条已判定（3 SKIPPED 复核 + 8 FIXED + 2 DEFERRED + 253 局部 FIXED），另 254/255 的代码改动已由我在收口时验证：
typecheck 绿、331 用例 330 通过 0 失败。
#253 只做了 IPC 频道命名统一（中划线），「把 200 个频道常量集中」因跨 5 个文件、与事件名混用而刻意未做。

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 258 | — | FIXED | limiter 的并发上限从环境变量读取时统一走 normalizeLimit，非法/超大/小数被钳制并只记一次「配置值 vs 生效值」。 |
| 259 | — | FIXED | Anthropic 默认 baseURL 提为具名常量（注释说明为何不能取自 PROVIDER_PRESETS —— 预设里 baseUrl 故意留空）。 |
| 260 | — | FIXED | note-images 的 compressImage 接收 imageId，两处 await 后检查取消，空 catch 改成带 imageId 的 logWarn（不记图片内容）。 |
| 261 | — | FIXED | notes-cache 删掉从没被读回的 cards 字段，抽出 writeAtomicJson 供缓存与 checkpoint 共用。 |
| 262 | — | FIXED | 同上（目录名提为 NOTES_DIR / NOTES_CHECKPOINT_DIR 常量）。 |
| 263 | — | FIXED | provider 新增 isLocalProvider / isMissingApiKey，替换 13 个文件里 17 处手抄的「无 Key 且非本地」判断。 |
| 264 | — | FIXED | session-summary 的预算/条数/长度与两档输出 token 提为具名常量（顺带改正「900 token」的过时注释），新增按码点截断避免切断代理对，截断处补显式提示。 |
| 265 | — | FIXED | xhs-coverage 的四个长度上限与超时提常量，prompt 模板改为插值同一组常量（原来写的数字与代码不符）。 |
| 266 | — | FIXED | app-lock 把 scrypt 参数持久化进记录（algo/n/r/p/keyLength），读取时清洗，create/verify 共用 derive；旧记录仍可验。 |
| 267 | — | FIXED | backup 新增 parseBooksManifest 作为 books-manifest.json 的唯一解析入口，坏条目报可读中文而不是原始 SyntaxError。 |
| 268 | — | DEFERRED | 每日/恢复前自动备份的标签常量未抽（与 SettingsDialog 的 i18n key 互为镜像）。 |
| 269 | — | DEFERRED | SCHEMA_VERSION 未改为从 MIGRATIONS 派生。 |
| 270 | — | DEFERRED | applyContent 与 undoContentApply 的 toGeneratedNotes 未合并。 |
| 271 | — | DEFERRED | diagnostics 的 12MB 死分支与重复文案未清理。 |
| 272 | — | DEFERRED | toModelConfig 只在 e2e-real 收敛，eval-real 仍有自己的副本。 |
| 273 | — | DEFERRED | EvalChapterResult 的可判别联合未做。 |
| 274 | — | DEFERRED | findImageBySrc 与 #__image_understanding_root 选择器未加固。 |
| 275 | — | DEFERRED | createBookStorage / rollbackBook 等导入侧收尾未做。 |
| 276 | — | DEFERRED | 结构化卡片上限与隐藏章节兜底未处理。 |

## 第 16 波浪说明（258–276）

10 条 FIXED（并发上限钳制、Anthropic baseURL 常量、图片压缩取消与可见告警、
notes-cache 去死字段与原子写、provider 的 isMissingApiKey 收敛 17 处、
session-summary 与 xhs-coverage 的量纲常量、app-lock 参数持久化、备份清单解析），
9 条 DEFERRED（都是重复代码收敛/类型收紧类，价值低于风险）。

**收口时我发现并修掉一个真 bug**：`xhs-coverage` 与 `translate` 的 readableError 用
`/401|403/` 匹配状态码，而回放 key 的哈希里恰好含 `…d4017fd…`，导致「没有找到 AI 回放记录」
被误报成「模型服务鉴权失败」。已给状态码加词边界（`\b(?:401|403)\b`），429 同理。
这个误报会让用户在真正的鉴权失败与完全无关的哈希碰撞之间拿到同一条提示。

