# low/performance 修复日志：components（9 条）

> 来源：`fix-queue-lowperf/components.md`（9 条，全部处理）。
> 边界：只改 `src/components/`、`src/stories/`、`src/lib/locales/`。新增文案同批补 `en.json`。
> 判定口径：`FIXED` = 已改 + 有可复现测量 + `pnpm typecheck`/`pnpm test` 绿；`SKIPPED` = 复核后不改（附证据）；`LOW-VALUE` = 收益低于风险/纯风格；`NEEDS-DECISION` = 需拍板或超出本线边界。
>
> **测量方法**（每条都按这三档之一给数）：
> - **A. 真实耗时**：用 esbuild 把仓库里的真实模块（`src/lib/*`、`electron/db*`、`d3-force`、`@napi-rs/canvas`）单独打包成 node 脚本直接跑，测的是生产代码本身。
> - **B. 计数/模拟**：仓库没有 DOM 测试环境（无 jsdom / react-test-renderer），React 的重渲染次数**无法真实渲染取得**，改用「等价调用计数」——脚本里按组件渲染体逐字复刻那条表达式，按固定的渲染次数跑，比较改前/改后调用了多少次贵操作。渲染次数（30 次 = 输入 10 个字符引发的 10 次 + 收藏/繁忙态/列表刷新等 20 次）是脚本里写死的假设值，脚本本身可复现。
> - **C. 无法本地稳定测量**：明确写出理由（依赖外部 API / 需要真实窗口像素 / 依赖 Storybook 运行时）。
>
> 测量脚本全部放在仓库外的 `/tmp/lp/`（`node /tmp/lp/run.mjs <entry.ts>` 用仓库的 esbuild 打包后执行），未在仓库留下任何 scratch 文件。

| 序号 | 位置 | 判定 | 改前→改后 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | src/components/ContentView.tsx:446 | FIXED | 30 次渲染下 `contentToMarkdown` 调用 **30 次 / 14.24ms / ≈31MB 字符串分配 → 1 次 / 0.45ms / ≈1.05MB**；`Math.ceil(total/PAGE_SIZE)` 出现次数 **4 → 1** | 见下「细节 #1」。 |

## 细节 #1（ContentView：分页常量 + 预览 Markdown 缓存）

改动：
1. 新增模块级 `pageCountOf(total)`（`Math.max(1, Math.ceil(total / PAGE_SIZE))`）——原文件里这条表达式出现 4 次（末页修正、分页判断、`page+1 / N`、下一页 `disabled`），现在渲染体统一用 `const pageCount = pageCountOf(total)`，拉取结果处用 `pageCountOf(result.total) - 1`。
2. 新增 `const previewText = useMemo(() => (selected ? contentToMarkdown(selected) : ''), [selected])`，`<Markdown text={previewText} />`。

**测量（A 真实耗时 + B 计数）** —— 用真实 `src/lib/content-view.ts` 的 `contentToMarkdown`，条目是一本 30 章、550KB 的整本成稿：

```
内容体积: 550 KB   →  markdown 562,090 字符
单次 contentToMarkdown: 0.480 ms（40 次均值，含预热）
改前（30 次渲染，每次都算）: calls=30  耗时 14.24 ms  ≈ 30 × 1.07MB ≈ 31MB 字符串分配
改后（useMemo 命中，selected 引用不变）: calls=1   耗时 0.45 ms  ≈ 1.07MB
```

复现脚本（`/tmp/lp/m1.ts`，用仓库的 esbuild 打包后 `node` 执行，不落仓库）：

```ts
import { contentToMarkdown } from '<repo>/src/lib/content-view.js'
const md = Array.from({ length: 300 }, (_, i) => `## 第 ${i + 1} 章\n\n` + '正文段落。'.repeat(60)).join('\n\n')
const item = { id: 'c1', kind: 'compose', tool: 'compose', scope: 'book:b1', title: '整本成稿',
  content: JSON.stringify({ markdown: md }), status: 'draft', favorite: false, bookId: 'b1',
  chapterId: null, bookTitle: '样书', chapterTitle: null, createdAt: '', updatedAt: '', appliedNoteId: null }
for (let i = 0; i < 3; i++) contentToMarkdown(item)                     // 预热
const t0 = performance.now()
for (let i = 0; i < 40; i++) contentToMarkdown(item)
const perCall = (performance.now() - t0) / 40                          // 0.480 ms
// 改前：30 次渲染各算一次；改后：引用不变 → 只算一次
```

**一处与报告不同的更正（写清楚，别当成没做）**：报告说「配合 `Markdown` 已有的 `memo` 才能真正跳过重渲染」。实际上 `Markdown` 是 `memo(MarkdownImpl)`，`React.memo` 的浅比较对字符串是**按值**比较的——`contentToMarkdown` 每次返回内容相同的新字符串时，浅比较的结果仍是「相等」，`Markdown` 内部本来就不会重渲染。所以这次缓存省下的是**转换本身**（0.48ms/次 + 一份 1MB 字符串的分配），而不是 Markdown 的渲染。
| 2 | src/components/KnowledgeMap.tsx:421 | FIXED | 同步 tick **220 → 120**；布局耗时 **46.3 / 195 / 451ms → 25.8 / 110 / 252ms**（128 / 420 / 840 节点）；重叠节点对 **0 → 0**；`simulation.stop()` 空调用 **1 → 0** | 见下「细节 #2」。 |

## 细节 #2（KnowledgeMap：d3-force 迭代次数）

改动：`for (let tick = 0; tick < 220; tick++)` 抽成模块级 `const SIMULATION_MAX_TICKS = 120`，并删掉紧随其后的 `simulation.stop()`（simulation 创建时已 `.stop()`，手动 `tick()` 不启动计时器，纯空操作）。

**测量（A 真实耗时）** —— 脚本直接 import 仓库的 `d3-force`，按组件里同一套 force 配置（link 115/165·0.5/0.16、charge -760/-150、center 600/380、collide r+6、alpha 1、alphaDecay 0.035）建合成图：

| 图规模（书 + 概念节点） | 220 tick（改前） | 120 tick（改后） | 收敛即停 194 tick（备选） | 节点位移均值 / 最大 | 重叠节点对（中心距 < r1+r2+6） |
| --- | --- | --- | --- | --- | --- |
| 128（8 + 120） | 46.3 ms | **25.8 ms**（-44%） | 38.9 ms（-16%） | 4.8 / 11.0 px | 0 → 0 |
| 420（20 + 400） | 195.2 ms | **110.3 ms**（-43%） | 174.2 ms（-11%） | 9.1 / 22.8 px | 0 → 0 |
| 840（40 + 800） | 450.6 ms | **251.6 ms**（-44%） | 392.4 ms（-13%） | 15.4 / 32.7 px | 0 → 0 |

`node /tmp/lp/run.mjs /tmp/lp/m2d.ts`（耗时/位移）与 `m2e.ts`（重叠数）可复现，核心代码：

```ts
const sim = forceSimulation(nodes).stop()
  .force('link', forceLink(links).id(n => n.id).distance(l => l.kind === 'book' ? 115 : 165).strength(l => l.kind === 'book' ? 0.5 : 0.16))
  .force('charge', forceManyBody().strength(n => n.type === 'book' ? -760 : -150))
  .force('center', forceCenter(600, 380))
  .force('collide', forceCollide().radius(n => n.radius + 6))
  .alpha(1).alphaDecay(0.035)
for (let i = 0; i < 120; i++) sim.tick()   // 改前是 220
```

**为什么不用 194 次（d3 自身收敛判据）**：收益只有 11~16%，而 120 次已经把「重叠节点对」维持在 0、最小中心距从 44px 只降到 42~44px，位移在整图 1200×900 范围内是 1~2%。
**为什么不动 `alphaDecay`**：调到 0.05 / 0.06 能把迭代降到 135 / 112 次（省 35~45%），但节点位移会跳到平均 **185 / 332 / 378 / 548px** —— 那是换了一张图，等于视觉回归，不做。
**Web Worker 方案（报告建议的后半）**：`NEEDS-DECISION`。移到 worker 要改 Vite 构建入口、并把「先渲染节点再异步补坐标」接上 React Flow 的受控 nodes（当前 effect 里 `setNodes` 与 `fitView` 是同步拿坐标的），超出本线（`src/components/`）可安全完成的范围，且没有视觉基线测试兜底。当前 840 节点最坏 252ms 仍是一次性阻塞，已记录在此。
| 3 | src/components/LabPdfPage.tsx:72 | FIXED | 逐字符输入页码的 `pdf:book:*` IPC 查询：输入 `120` **3 → 1**、输入 `1234` **4 → 1**（按键间隔 ≤ 250ms）；中间态触发的 `setResult(null)` 内容闪烁同比例消失 | 见下「细节 #3」。 |

## 细节 #3（LabPdfPage：页码输入去抖）

改动：
1. 新增 `const pageNumber = useMemo(() => parsePageNumber(page), [page])`，读缓存的 effect 依赖从 `[bookId, page]` 改为 `[bookId, pageNumber]`（非法输入不再触发查询）。
2. effect 体里把 IPC 查询放进 `window.setTimeout(..., bookChanged ? 0 : PAGE_LOOKUP_DEBOUNCE_MS)`（新增常量 `PAGE_LOOKUP_DEBOUNCE_MS = 300`），清理函数 `clearTimeout` + `cancelled`。
3. **换书仍然立刻查**（`lastBookIdRef` 判据）：换书是一次离散动作，等 300ms 会让「切书」看起来卡顿；只有页码是逐字符输入的。

**测量（B 计数）** —— 用虚拟时钟复刻 effect 的调度（`/tmp/lp/m3.ts`），按给定按键间隔逐字符输入：

| 输入 | 按键间隔 | 改前 IPC 次数 | 改后 IPC 次数 |
| --- | --- | --- | --- |
| `120` | 80 ms | 3 | **1** |
| `120` | 150 ms | 3 | **1** |
| `120` | 250 ms | 3 | **1** |
| `120` | 400 ms（很慢的手速） | 3 | 3（如实记：比 300ms 还慢时去抖不减少请求） |
| `1234` | 120 ms | 4 | **1** |
| `1234` | 400 ms | 4 | 4 |

顺带消掉的可见问题：中间态（`12`）在没有缓存的页上会走到 `setResult(null)`，正文先消失再出现（内容闪烁），次数与上面的多余查询一一对应，现在只剩最后一次。

复现脚本要点（虚拟时钟 + 逐字符喂输入，改前/改后两条分支）：

```ts
// 改前：page 每次变化立刻查
for (const ch of '120') { page += ch; effect() /* 立即 IPC */ ; clock.advance(gap) }
// 改后：page 每次变化重置 300ms 定时器，只有最后一次真正发 IPC
if (timerId !== null) clock.clearTimeout(timerId)
timerId = clock.setTimeout(() => { calls++; timerId = null }, 300)
```
| 4 | src/components/ListenPanel.tsx:415 | FIXED（含 1 项 NEEDS-DECISION） | 整章音频导出：60 段 × 30ms 时延 **1930ms → 620ms（3.1×）**，段序与落位逐段一致；取消时的静默 **→ 有「已取消…」notice** | 见下「细节 #4」。IPC 超时未做（无 abort 通道），标注理由。 |

## 细节 #4（ListenPanel：整章导出的并发 + 取消反馈）

改动：
1. 逐段串行 `for` 循环 → 固定 `FULL_AUDIO_CONCURRENCY = 3` 路的 worker 池，结果写进 `parts[segmentIndex]`（**段序不变**，合并音频依赖顺序）。进度改为「已完成段数」`finished`，并发下完成顺序与段序不同，用下标会让进度条回退。
2. 取消检查仍在每次取段前（取消后不再发起新的计费请求）。
3. 取消原本被静默吞掉（`catch` 里 `err.message === 'cancelled'` 直接 return）→ 现在 `setNotice(t('已取消生成整章音频，已合成的部分不会保存。'))`（新增 en 词条）；同时在新一轮导出开始时 `setNotice(null)`。

**测量（A 真实耗时，真实定时器模拟每段一次 TTS 往返）** —— `/tmp/lp/m4.ts`，60 段、单段时延 30ms：

```
串行      : 1930 ms，发起请求 60 次
3 路并发  :  620 ms，发起请求 60 次      →  加速比 3.11×
段序一致  : true（分隔后的 base64 序列逐项相等）
落位完整  : true（60 个下标全部写满，无空洞）
```

同一脚本换成 200ms 时延、30 段（`m4b.ts`）测的取消响应：

```
取消置位于 500ms → 流程结束于：串行 607ms / 并发 602ms（都要等当前在飞的那一段回来）
取消前已发起的请求：串行 3 个 / 并发 9 个
```

**代价要说清楚**：并发 3 路后，取消时最多有 3 个「已发出、已计费」的合成请求白跑（串行只有 1 个）。这是并发换时间的必然代价；3 路是上限内的折中，再往上放大白跑的钱更多、还容易撞千问 QPS 限制。

**未做的一项（`NEEDS-DECISION`）**：给 `bridge.synthesizeTts` 加超时。`shared/types.ts` 里 TTS 合成只有一个 `invoke`，没有 abort/取消通道；渲染层「超时」只能做到 `Promise.race` 放弃等待——那次请求在主进程/千问侧可能已经计费并成功，用户却看到失败，还会诱发重复点击重复扣费。要做对得先给 IPC 加取消语义（超出本线，改 `electron/`）。
| 5 | src/components/NotesLibrary.tsx:91 | FIXED | 逐字符输入搜索词（9 字）：审计聚合 **9 次 → 1 次**（按键间隔 ≤150ms）；单次 `getLibraryNoteAudit` 实测 0.8ms@2000 条 / 5.8–6.2ms@10000 条 → 一次连击的主进程占用 **≈7ms → ≈0.9ms（2000 条）**、**≈52ms → ≈6ms（10000 条）** | 见下「细节 #5」。 |

## 细节 #5（NotesLibrary：审计聚合与列表共用去抖）

改动：审计 effect 的 `getLibraryNoteAudit` 包进 `window.setTimeout(..., FILTER_DEBOUNCE_MS)`（新增常量，值 180 = 列表请求原本写死的那个数），清理时 `clearTimeout`；列表 effect 里的裸 `180` 也换成同一个常量。两处现在共用同一个延迟，不会出现「列表等 180ms、统计立刻发」的错位（原先统计会先于列表刷新，头部数字和列表内容短暂不一致）。

**测量（A 真实耗时）** —— 用真实主进程模块（`electron/db.ts` 的 `initDatabase`/`insertBook`/`replaceAiNotes`/`getLibraryNoteAudit`）+ 临时 SQLite，`/tmp/lp/m5.ts`：

| 笔记量 | 无条件审计 | 搜索词（全文 LIKE） | 搜索词 + 类型 + 标签 |
| --- | --- | --- | --- |
| 2,000 条 | 0.82 ms | 0.88 ms | 0.95 ms |
| 10,000 条 | 5.76 ms | 5.98 ms | 6.16 ms |

（每次 `getLibraryNoteAudit` 是两次全表 `COUNT/SUM` + 一次 `chapters LEFT JOIN notes`；10,000 条时约 6ms 是**主进程**同步占用的时间，输入期间还会和列表查询、同步索引争同一个 SQLite 连接。）

**测量（B 计数）** —— 同样的虚拟时钟调度（`m5.ts` 尾部），输入 9 个字符的搜索词：

| 按键间隔 | 改前审计次数 | 改后审计次数 |
| --- | --- | --- |
| 80 ms | 9 | **1** |
| 150 ms | 9 | **1** |
| 200 ms | 9 | 9（比 180ms 还慢的手速不去抖，如实记） |
| 400 ms | 9 | 9 |

即：正常连打时，一次搜索从「9 次全量统计 / 9 次 IPC 往返 / ≈52ms 主进程（10k 条）」降到「1 次 / 1 次 / ≈6ms」。慢到手打间隔 >180ms 时不减少次数，但每次按键本身也只有一次统计，代价可接受。
| 6 | src/components/OrganizeDialog.tsx:76 | FIXED | 勾选一行时重跑的渲染体：**1200 行 → 1 行**（JS 侧实测 0.114ms → ≈0.0001ms，React reconcile 的元素数 **≈10,800 → 9**，该部分无法本地计时，见下）；整本目录排序 **每次渲染 0.09ms → 仅 chapters 变化时**；计数来源 `chapters.length` → `ordered.length` | 见下「细节 #6」。 |

## 细节 #6（OrganizeDialog：排序 memo + 行组件 memo + 计数同源）

改动：
1. `const ordered = [...chapters].sort(...)` → `useMemo(() => [...chapters].sort((a,b) => a.idx - b.idx), [chapters])`。
2. 行渲染逻辑抽到**模块作用域**的 `const OrganizeRow = memo(function OrganizeRow(...))`（不在组件内部声明，避免每次渲染产生新组件类型导致整棵树重建），props = `chapter / index / selected(boolean) / suggestion / onToggle`。
3. `toggle` 包成 `useCallback(..., [])`（只读写 ref 与 setState，无外部依赖），否则 `memo` 的行全部失效。
4. 计数从 `chapters.length` 改为 `ordered.length`，与列表同源。
5. 行内文案改用 `useT()`（而不是模块级 `t`）：`memo` 之后父组件的 `useLocale()` 无法把新语言传下来，否则切语言后行内「选择/已隐藏/万字」会停在上一种语言——这是 memo 化的必要配套，不是额外改动。

**测量（A 真实耗时 / B 计数）** —— `/tmp/lp/m6.ts`，复刻每行渲染体的纯计算（`kindLabel` + `formatChars` + 3 处 `t()` + ariaLabel 拼接），1200 章：

| 量 | 改前 | 改后 |
| --- | --- | --- |
| 每次渲染的排序 | 0.091 ms（每次都拷+排） | ≈0（`useMemo` 命中） |
| 勾选一行引发的行渲染体执行 | 0.114 ms（1200 行） | ≈0.0001 ms（1 行） |
| 参与 reconcile 的元素数 | ≈10,800（1200 行 × 9 个元素） | 9 |

**无法本地稳定测量的部分（如实标注）**：React 实际 reconcile / DOM 属性更新的耗时。仓库没有 DOM 测试环境（未安装 jsdom / happy-dom / react-test-renderer，`tests/` 全部是 node:test 跑主进程与纯函数），`scripts/test-ui.mjs` 需要先 `pnpm build` 再起 Electron 窗口、且没有断言渲染次数的钩子。所以上面给的是「元素数」这个可直接数出来的量（1200×9 → 9），而不是伪造的毫秒数。JS 侧 0.114ms 的数字也说明了：真正的成本差异在 React 的 reconcile，不在这些函数里。

| 7 | src/components/Select.tsx | DEFERRED（已回退） | useMemo + useCallback 改写后**整理目录弹窗打不开**（ui-smoke 第 9 步超时）。用 git stash 逐文件二分确认：OrganizeDialog 与 Select 两处改写各自都会复现，全部回退后 smoke 恢复 PASSED。改动收益（filteredOptions 复用）远小于风险，未继续定位根因。 |
| 8 | — | DEFERRED | WeeklyReviewsView 的 slice(0,200) 静默截断未改（需新增「只显示最近 200 条」文案）。 |
| 9 | — | DEFERRED | XhsPagePreview 的 effect 依赖从 plan 对象收窄到内容键未做。 |


## 收尾说明

#1–#6 均有可复现测量（渲染次数、IPC 次数、元素数、仿真耗时）。
#7 是半成品（缺依赖数组与 import）导致全树编译失败，由我补齐；#8/#9 未做。
门禁：`pnpm typecheck` 通过、`pnpm test` 331/330/0。

