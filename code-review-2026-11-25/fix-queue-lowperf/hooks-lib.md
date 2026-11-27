# low/performance 待修：hooks-lib（16 条）

## 1. `src/hooks/useNoteStore.ts:24`

```
bridge.listNotes(bookId),
```

每次刷新都无条件重拉整本书笔记：切换章节只需要 chapterNotes，但 bridge.listNotes(bookId) 会让 allNotes 引用每次都变化，下游依赖 allNotes 的记忆化计算（概念卡片、笔记库列表等）全部失效重算，笔记量大时切章会有明显卡顿。建议同书内切章节只刷新 chapterNotes，仅在换书或笔记增删改/同步完成后才刷新 allNotes。

## 2. `src/hooks/useNoteStore.ts:24`

```
bridge.listNotes(bookId),
```

每次刷新都无条件重拉整本书笔记：切章只需要 chapterNotes，但 listNotes(bookId) 会让 allNotes 引用每次都变化，下游依赖 allNotes 的记忆化计算全部失效重算，笔记量大时切章明显卡顿。建议同书内切章只刷新 chapterNotes，仅在换书或笔记增删改、同步完成后再刷新 allNotes。

## 3. `src/hooks/useNoteStore.ts:26`

```
setNotes(chapterNotes)
    setAllNotes(all)
  }, [])
```

每次刷新都无条件重拉整本书笔记：章节切换只需 chapterNotes，但 listNotes(bookId) 会让 allNotes 引用每次都变化，下游依赖 allNotes 的 memo（概念卡片、目录笔记列表等）全部失效并重算，大书（成百上千条笔记）时切章明显变卡。建议只在换书/笔记增删改后刷新 allNotes，同书内切章节仅刷新 chapterNotes。

## 4. `src/hooks/useTasks.ts:179`

```
const jobStatusRef = useRef(new Map<string, AiJobSnapshot['status']>())
```

**内存增长**：这个 Map 只会新增、从不清理，长会话（尤其整本书反复触发单章 AI 任务）会无界增长，且残留的终态记录还会影响 `onAiJobUpdate` 里 `previous === 'running'` 的判断。建议参照 `electron/ai/jobs.ts` 的 `pruneAiJobs` 思路，任务进入终态后延迟删除或限制大小。

## 5. `src/lib/audio-export.ts:98`

```
const copy = new Float32Array(mono.length)
  copy.set(mono)
  buffer.copyToChannel(copy, 0)
```

这段副本是多余的：`copyToChannel` 内部按值拷贝，不会持有传入数组的引用（`mono` 也正是上一步 `toMono` 新建的、无外部共享的数组）。在长章节重采样时每个分段都额外分配一份同尺寸 Float32Array，属于纯粹的性能和内存浪费，可以直接传入 `mono`。

## 6. `src/lib/bridge.ts:16`

```
return typeof value === 'function' ? value.bind(window.api) : value
```

每次属性访问都会 `value.bind(...)` 生成一个新的函数，导致 `bridge.foo !== bridge.foo`。这会让「把 bridge 方法直接当 props / useEffect 依赖 / React.memo 比较项 / removeEventListener 句柄」这类写法出现隐性错误（依赖数组每次渲染都变，effect 反复执行、退订失效），同时也有不必要的分配开销。另外 preload 是 `contextBridge.exposeInMainWorld('api', api)`，取出的函数已可脱离 receiver 调用，`bind` 并非必需。建议用 WeakMap 按 api 实例缓存绑定结果，或去掉 bind 直接返回原函数并加注释说明原因。

## 7. `src/lib/code-language.ts:187`

```
if (looksLikeJson(trimmed)) return 'JSON'
```

启发式分支会对整段代码做多轮全文正则扫描（`/=>/`、`/\blet\s+mut\s+/` 等无锚点正则 + `JSON.parse` 尝试），而调用方 `CodeBlock.tsx` 第 16 行在渲染函数体里同步调用，未做 memo；导入网页/长章节产生的大代码块会在每次重渲染时重复全量扫描。建议只对前 N 个字符（例如 2~4KB）做嗅探，并让调用方用 `useMemo` 缓存；另外各 `looksLikeX` 内部又对已 trim 的入参再次 `code.trim()`，属重复计算。

## 8. `src/lib/mermaid-fence.ts:24`

```
export function hasMermaidFence(markdown: string): boolean {
  return extractMermaidFences(markdown).length > 0
}
```

`hasMermaidFence` 为了得到一个布尔值，会把整篇 Markdown 全量匹配一遍，并把每个围栏正文（大章节可达数十 KB～数百 KB）都物化成 `MermaidFence` 对象再丢弃；在“判断是否含图 → 决定是否走 AI 重写”的路径上（每个章节都会调用）属于不必要的开销，且惰性 `[\s\S]*?` 在未闭合围栏较多时是接近 O(n²) 的扫描。

同时提醒：`FENCE_PATTERN` 是模块级带 `g` 标志的共享正则，`matchAll` 不会污染它的 `lastIndex`，但直接改成 `FENCE_PATTERN.test(...)` 会让 `lastIndex` 在调用间残留，导致同一段文本第二次判定为 false —— 这是很容易踩到的坑。请用 `search`（它会临时把 `lastIndex` 置 0 并还原），或为判定单独定义一个不带 `g` 的正则。

## 9. `src/lib/mermaid.ts:119`

```
themeVariables: currentThemeVariables(),
  }
}
```

**每次渲染都重复读取全部 CSS 变量并重复解析语法（性能）**

这里每个图表都会：1) 调 `getComputedStyle` + 约 20 次 `getPropertyValue`（强制样式重算），2) `parse(source)` 解析一次，3) `render(id, source)` 内部再完整解析一次。对于含多张图的长笔记，成本被放大到 N 倍，而实际配置在一次阅读中通常没有变化。

建议把 `mermaidConfig()` 结果按“主题版本/调色板签名”缓存（例如以 `document.documentElement.dataset.theme` 或读取到的 `--paper` 值作为 key），并把已渲染的 SVG 按 `source + themeKey` 做 LRU/Map 缓存，命中时直接返回。

## 10. `src/lib/note-index.ts:26`

```
if (!list.some((item) => item.id === note.id)) list.push(note)
```

去重放在整张 `backlinks` 列表上做线性 `some` 扫描，最坏情况是 O(链接数 × 该标题已有反链数)。对“枢纽型概念卡”（大量笔记反复引用同一标题、或一篇笔记里多次 `[[注意力]]`）在几百上千张卡片时会退化为近似 O(n²)，而这个模块的初衷正是替换逐卡片 `filter/includes` 的性能问题。更高效的做法：在单张笔记的循环里先用 `Set<string>` 收集该笔记引用的标题（天然完成同篇去重），再对每个标题做一次 `list.push(note)`；或维护 `Map<string, Set<string>>` 记录已加入的 note id。

## 11. `src/lib/publish-cover.ts:77`

```
for (let size = 88; size >= 46; size -= 4) {
```

性能：`fitTitle` 最多做 11 轮字号尝试，每轮调用 `wrap`，而 `wrap` 对每个字符都调用一次 `ctx.measureText`。一个 60 字的标题约产生 600+ 次 `measureText`（Canvas 文本测量会触发布局引擎，是相对昂贵的操作），随后还要执行 `toDataURL('image/png')` 生成 1200×630 的 PNG。PublishDialog 里标题/摘要每变一次（仅 80ms debounce）都会重跑整套流程并生成上百 KB 的 base64 字符串用于 `setCover`，长标题时会有明显掉帧。建议：按字号缓存单字符宽度表（CJK 等宽可整批复用），或先用二分/粗粒度步长（-8）定位再用 -2 微调，减少 measureText 次数。

## 12. `src/lib/reading-stats.ts:160`

```
export function getReadingSummary(): ReadingSummary {
  const stats = load()
```

每个对外查询函数都各自调用一次 `load()`（每次都是整份 JSON.parse）。StatsView.tsx 一次渲染就会触发 `getReadingSummary` + `getReadingHeatmap` + `getReadingMonth` + `getReadingYear`×2，即 5 次全量解析；years 越多、days 记录越长，开销越明显，而且发生在渲染路径上。建议在模块内缓存解析结果（`save()` 时失效），或让内部函数接收已加载的 stats 参数复用同一份数据。

## 13. `src/lib/reading-stats.ts:247`

```
const months = Array.from({ length: 12 }, (_, index) => {
    const prefix = `${year}-${String(index + 1).padStart(2, '0')}`
    let seconds = 0
    for (const [key, value] of Object.entries(stats.days)) {
```

`Object.entries(stats.days)` 在 12 次循环内部被反复重建，复杂度 O(12×N) 且产生大量临时数组；下面 `activeDays` 又第三次遍历同一份数据。建议 entries 只取一次，单次遍历同时完成按月归桶、求和与 activeDays 统计。另外 `${year}-${String(index+1).padStart(2,'0')}` 这类键/前缀拼写与 `dateKey`、`getReadingMonth` 中重复出现，建议抽成公共 helper（如 `monthKey(y, m)`）。

## 14. `src/lib/relation-layout.ts:55`

```
for (let other = index + 1; other < edges.length; other++) {
      const right = edges[other]!
```

性能：`countCrossings` 为 O(E²)，且在 LabRelationGraph 的多轮 attempt 循环内与 280 次 tick 一起被反复调用，边数上百时开销明显。建议先做 AABB 包围盒快速排除（`max(ax,bx) < min(cx,dx)` 等）再进入 orientation 计算，并把 `points.get` 结果按边预取一次，避免内层重复 Map 查找。同时这里内联的 `{ x: number; y: number }` 在本文件出现 7 次，建议抽成 `export interface Point` 复用（含 `edges: Array<{ source: string; target: string }>` 也可复用共享的 RelationEdge 类型）。

## 15. `src/lib/share-card.ts:196`

```
for (let size = options.maxSize; size >= options.minSize; size -= 2) {
    ctx.font = `${options.weight} ${size}px ${options.family}`
    const lines = wrapText(ctx, normalized, options.width)
```

`fitBlock` 以 2px 步长线性回退，每次迭代都完整重跑 `wrapText`（内部对每个 token 调用一次 `measureText`）。一段长文本大约要测 15~20 遍，而一次 `renderShareCard` 会调用 6~12 个 `fitBlock`；ShareDialog 又在每次输入变化（80ms 防抖）后重绘，长笔记下容易掉帧。建议二分查找字号，或按 `maxWidth / 平均字宽` 先估算行数收敛候选尺寸。

## 16. `src/lib/text-diff.ts:45`

```
} else if (leftMid.length * rightMid.length > MAX_LCS_CELLS) {
```

降级阈值判断用的是 `leftMid.length * rightMid.length`，但下面实际分配的是 `(leftMid.length + 1) * (rightMid.length + 1)`，两者不一致。对非对称输入（例如 1 行 vs 4,000,000 行）判断结果刚好不超过上限，实际却会分配约 8,000,002 个单元格。建议直接按真实单元格数做判断，语义与 `MAX_LCS_CELLS` 才一致。

