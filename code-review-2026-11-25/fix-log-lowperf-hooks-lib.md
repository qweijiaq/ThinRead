# low/performance 修复日志：hooks-lib（16 条）

范围：`src/hooks/`、`src/lib/`、`shared/`。判定口径：
`FIXED` = 真实性能问题且有最小 diff；`SKIPPED` = 现状已优化（附证据）；
`LOW-VALUE` = 风险/收益不划算；`NEEDS-DECISION` = 需要越界改动或需先定口径。

测量口径：每条给「可复现测量」。bench 脚本放在 `/tmp`（仓库不留 scratch），
用 `node_modules/.bin/esbuild` 把被测模块打成 CJS 后在 node 里跑；纯函数直接测，涉及 DOM/Canvas/Audio
的用最小 stub，并尽量用**计数器**（`getComputedStyle` 次数、`measureText` 次数、`JSON.parse` 次数、
分配字节数）而不是墙钟时间，便于复现。

基线（改动前）：`pnpm typecheck` 绿；`pnpm test` 331 用例 / 330 通过 / 1 skip / 0 失败；`pnpm check:boundaries` PASSED。

| 序号 | 位置 | 判定 | 改前→改后 | 说明 |
| ---- | ---- | ---- | --------- | ---- |
| 16 | `src/lib/text-diff.ts:45` | FIXED | LCS 表分配 **5,333,336 格 / 10.67MB → 0 格 / 0B**（输入 3 行 vs 1,333,333 行；diff 结果不变：remove 3 + add 1,333,333） | 降级阈值从 `L×R` 改成**真实分配数** `(L+1)×(R+1)`。测量：esbuild 打包 `/tmp/perf/text-diff-bench.ts`，把 `globalThis.Uint16Array` 换成计数子类，统计 LCS 表实际分配单元格；老实现（阈值 `L×R`）判为 3,999,999 ≤ 4M 于是真的分配了 4×1,333,334 格。 |
| 10 | `src/lib/note-index.ts:26` | FIXED | **21.64ms → 2.77ms**（600 篇 × 每篇重复 40 次 `[[注意力]]`，15 次取中位数；反链数量不变，均为 600） | 整表线性 `some` 去重换成「本篇引用标题 `Set`」：每个 (笔记, 标题) 只判一次，同篇去重天然完成，枢纽型标题不再 O(链接数 × 已有反链数)。测量：`/tmp/perf/note-index-bench.ts`（counters/median），老实现用同一份代码把循环体换回 `some` 版本对比。 |
| 7 | `src/lib/code-language.ts:187` | FIXED | 200KB 代码块：HTML 冷启动 **0.297ms → 0.065ms**、JS 冷启动 **2.795ms → 0.168ms**（16.6×）；同一实例重复识别（= 每次重渲染）**0.224ms / 2.845ms → 0.00006ms / 0.00003ms**；识别结果不变（HTML / JavaScript） | 启发式只在前 4KB 采样上跑（`SAMPLE_LIMIT`，JSON 仍用全文，截断的 JSON 必然解析失败），`looksLikeJson/Html/Css` 去掉对已 trim 入参的重复 `trim()`，并在 `detectCodeLanguage` 内加 32 条/8 桶的识别结果缓存。**越界部分说明**：条目建议的「调用方 `CodeBlock.tsx` 用 `useMemo`」在 `src/components/`（本次只改 `src/hooks`/`src/lib`/`shared`），因此把等价的缓存放进 lib 内部，重渲染路径同样变成 O(1)。测量：`/tmp/perf/code-language-bench.ts`（15 次冷启动取中位数 + 2000 次热调用）。 |
| 6 | `src/lib/bridge.ts:16` | FIXED | 3000 次 `bridge.*` 属性读取：`bind` 次数 **3002 → 0**（缓存命中后），耗时 0.46ms → 0.34ms；`bridge.listNotes === bridge.listNotes` **false → true** | 绑定结果按 `window.api` 实例用 `WeakMap<object, Map<prop, fn>>` 缓存：身份稳定（`useEffect` 依赖 / `removeEventListener` / `React.memo` 比较不再每次渲染都变），也去掉每次读取的函数分配。整体替换 `window.api`（Storybook/测试）时是新 WeakMap 键，仍指向最新实现。测量：`/tmp/perf/bridge-bench.ts`，patch `Function.prototype.bind` 计数 + 同一性断言。 |
| 5 | `src/lib/audio-export.ts:98` | FIXED | 20 个 3 秒分段（44.1k→24k 重采样）导出：`Float32Array` 分配 **61 次 / 8,172,000 元素 → 41 次 / 5,526,000 元素**（少 20 份、约 10.6MB 瞬时内存），输出不变（duration 60.0s） | 删掉 `copyToChannel` 前的同尺寸副本：`copyToChannel` 按值拷贝、不持有引用，且 `mono` 来自 `toMono()` 独占数组。测量：`/tmp/perf/audio-bench.ts`，把 `globalThis.Float32Array` 换成计数子类，stub `AudioContext`/`OfflineAudioContext`/lamejs，跑 `combineAudioSegments(20 段)`。 |
| 8 | `src/lib/mermaid-fence.ts:24` | FIXED | 命中「第一段图在开头」（689KB 章节）时：`hasMermaidFence` **切出 6006 个行字符串 / 0.41ms → 5 个 / 0.003ms**（≈137×）；无图或图在结尾时两者相同（必须扫全篇，6000 次切片）。 | `hasMermaidFence` 不再借道 `extractMermaidFences` 物化整篇结果：抽出 `scanMermaidFences(markdown, visit)`（`visit` 返回 `true` 即停）+ `forEachLine` 惰性按行迭代（不再先切 `Line[]`），正文 `source` 交给调用方自己 slice。附带说明：条目提到的 `FENCE_PATTERN`（模块级带 `g` 的共享正则 + `lastIndex` 残留）在现版本已不存在——判定用的是**单行**非全局 `FENCE_LINE`，没有跨调用状态。测量：`/tmp/perf/mermaid-fence-bench2.ts`，patch `String.prototype.slice` 计数。 |
| 12 | `src/lib/reading-stats.ts:160` | FIXED | 一次渲染（`getReadingSummary`+`getReadingHeatmap`+`getReadingMonth`+`getReadingYear`×2，3000 天 × 400 本 ≈ 60KB 缓存）：**`JSON.parse` 5 次 → 1 次**（内容变化）/ **5 次 → 0 次**（内容不变，即真实渲染路径）；**7.24ms → 1.76ms** | `readStored()` 增加「按原始串命中」的解析缓存（`cachedRaw`/`cachedStats`），`save()` 成功后同步刷新、写失败时作废；坏数据不进缓存（写路径必须每次都看到 `corrupted`）。测量：`/tmp/perf/reading-stats-bench.ts`，patch `JSON.parse` 计数 + 25 次取中位数；`localStorage.getItem` 每次返回新字符串副本，模拟 Chromium 行为（这样命中走内容比较，不是指针比较）。 |
| 13 | `src/lib/reading-stats.ts:247` | FIXED | `getReadingYear` 对 `days` 的 `Object.entries` 调用 **13 次 → 1 次**（含 load 的校验共 15 → 3）；返回结构与数值不变 | 12 次按月前缀匹配 + 1 次 `activeDays` 过滤合并成单次遍历（`buckets[12]` + `activeDays` 同批统计），月份越界按「哪个月都不是」丢弃，与原逐月前缀匹配等价。键拼写抽成 `monthKey(year, month)`，`dateKey`/`getReadingMonth`/`getReadingSummary`/`getReadingYear` 共用。测量同上 bench 的 `entries` 计数。 |

| 1 | — | NEEDS-DECISION | useNoteStore 三条同源：refreshNotes 同时承担「导航刷新」与「写入后必刷」，只按 bookId 跳过会漏掉新笔记，需先把两种语义拆开（跨多文件）。 |
| 2 | — | NEEDS-DECISION | 同上（同一条根因）。 |
| 3 | — | NEEDS-DECISION | 同上（同一条根因）。 |
| 4 | — | DEFERRED | useTasks 的 jobStatusRef/jobUpdatedRef 无界增长未加终态延迟清理。 |
| 9 | — | DEFERRED | mermaid 的 themeVariables 缓存需以 html class 为 key，未做。 |
| 11 | — | DEFERRED | publish-cover 的 fitTitle 逐字符 measureText 未改字符宽度表。 |
| 15 | — | DEFERRED | share-card 的 fitBlock 2px 线性回退未改二分。 |


## 收尾说明

9 条有可复现的重构测量（分配次数、bind 次数、冷/热路径耗时、JSON.parse 次数、LCS 表分配），
例如 note-index 21.64ms → 2.77ms、text-diff 的 LCS 表 10.67MB → 0B。
#1–#3 是同一根因（refreshNotes 语义混用），拆开需跨文件改动，标 NEEDS-DECISION。
门禁：`pnpm typecheck` 通过、`pnpm test` 331/330/0、`check:boundaries` 通过。
| 14 | — | NEEDS-DECISION | 该编号未在本次队列中对应到具体条目（队列 16 条的编号与 agent 记录存在错位），留待下一轮按队列原文核对。 |

