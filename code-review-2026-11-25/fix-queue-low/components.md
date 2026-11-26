# low 待修：components（80 条，仅 security + bug）

排序：security 优先，然后 bug，按文件路径。

## 1. [security] `src/components/CitationDialog.tsx:69`

```
} catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    }
```

错误处理直接把底层异常文本（`error.message`）渲染到 UI：Electron IPC 抛出的错误通常包含绝对路径、`EPERM`/`ENOENT` 一类英文错误码，既不利于用户理解、也泄漏本地文件系统结构，同时绕过了 `t()` 国际化。建议 UI 只展示统一文案，原始错误用 `console.error` 记录。

## 2. [bug] `src/components/AppLockScreen.tsx:40`

```
setFailures(0)
          setCooldown(COOLDOWN_SECONDS)
```

**失败计数在冷却开始时就清零,而非冷却结束时**

`setFailures(0)` 与 `setCooldown(COOLDOWN_SECONDS)` 同时执行,意味着冷却期间计数已经是 0。一旦后续有任何绕过 `cooldown > 0` 守卫的提交路径(例如新增按钮/快捷键,或上一条建议里的持久化改造),就会重新获得完整 5 次额度。建议把清零时机改到冷却归零时,让 `failures` 语义始终是“本轮已用次数”。

## 3. [bug] `src/components/BookCompose.tsx:586`

```
const name = `${book.title}${t(' 整本读书笔记.md')}`.replace(/[\\/:*?"<>|#%{}]/g, ' ').replace(/\s+/g, ' ').trim()
```

把文件扩展名 `.md` 放进 i18n key 里不安全：翻译命中后若被写成「.MD」「md」或带全角字符，导出的文件类型/后缀会出错（该 key 也不便翻译校对）。建议只翻译文案部分再拼接常量，例如 `` `${book.title}${t(' 整本读书笔记')}.md` ``。

## 4. [bug] `src/components/ChapterList.tsx:133`

```
}).then((confirmed) => {
              if (confirmed) onDelete(chapter)
            })
```

删除是不可逆的数据丢失操作（连同类笔记一并删除），但这里只挂了 `.then`，没有 `.catch`：弹窗 promise 被拒绝或 `onDelete` 内部抛错时会变成 unhandled rejection，用户既不知道删除失败也没有重试入口。建议补 `.catch` 并走统一的错误提示通道。

## 5. [bug] `src/components/ChapterList.tsx:157`

```
<div className="progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
```

`progress` 直接参与样式计算且未做区间保护。`book.progress` 来自本地 SQLite/同步合并链路，一旦出现 NaN 或越界值（>1、null 转成 number 失败等），这里会渲染出 `width: NaN%` 或 `width: 300%`，进度条视觉上失效。建议 clamp 到 [0, 100]。

## 6. [bug] `src/components/ChapterList.tsx:165`

```
{bookmarks.slice(0, 8).map((bookmark) => (
```

书签区头部展示的是 `bookmarks.length`（总数），但列表只渲染前 8 条，且没有任何“查看全部/更多”入口，用户会以为书签丢失。`8` 也是无语义的魔法数字。建议提取具名常量，并让计数与实际渲染条数一致或补上展开入口。

## 7. [bug] `src/components/ChapterTrashDialog.tsx:134`

```
{chapters.length > 0 ? (
          <div className="trash-list">
```

列表渲染条件只看 `chapters.length > 0`，而重新打开对话框时 `useEffect` 只是重新拉取，`chapters` 保留了上一轮数据：加载期间（以及加载失败时）会出现“正在加载…”/错误提示与过期章节行同时显示，用户点击这些过期行会对已被别处恢复或彻底删除的 id 发起 IPC 调用。建议改为 `!loading && chapters.length > 0`，或在请求开始时清空列表并单独渲染骨架屏。

## 8. [bug] `src/components/ChatPanel.tsx:51`

```
if (Array.isArray(parsed.turns)) setTurns(parsed.turns)
```

对反序列化的存档内容只做了 `Array.isArray` 检查，没有校验每条 turn 的结构。`turn.citations.map(...)`、`citation.quote`、`Markdown text={turn.content}` 都假定字段存在且为 string；一旦库里/旧版本写入的 artifact 结构不符（或被外部导入污染），渲染阶段会直接抛错（白屏），而不是被下面的 `catch` 捕获（catch 只包住 JSON.parse）。建议过滤出合法条目后再 `setTurns`。

## 9. [bug] `src/components/ChatPanel.tsx:82`

```
}, [turns, busy])
```

自动滚动依赖里缺少 `streamingAnswer`：流式输出时消息高度持续增长，但滚动位置只在 turns/busy 变化时更新，用户看到的是开头几行，需要手动拖滚动条。这是本组件最主要的交互路径，建议把 `streamingAnswer` 加入依赖（如担心开销可改用 `requestAnimationFrame` 节流）。

## 10. [bug] `src/components/ChatPanel.tsx:101`

```
.then((artifact) => setArtifactId(artifact.id))
        .catch(() => undefined)
```

同上，`switchMode` 的写库失败也被静默忽略：模式切换在内存中生效、但远端/库里没有落库，重载后会话模式与真实状态不一致。建议至少 `setError` 提示一次。

## 11. [bug] `src/components/CitationDialog.tsx:107`

```
<input
              value={meta.year}
              onChange={(event) => patch('year', event.target.value)}
              placeholder="2024"
              inputMode="numeric"
            />
```

年份字段只设置了 `inputMode="numeric"`，仍可输入任意字符串（甚至 10000 字符），而 `formatCitation` 会把它原样写入 BibTeX 的 `PY  - ` 与 RIS 的 `PY` 字段，导出的引用文件会不合法，且末尾的 `}`/换行可能破坏 BibTeX 结构。建议加 `maxLength` 与数字过滤。

## 12. [bug] `src/components/CompareModelDialog.tsx:78`

```
<label>{t('对比模型 ID')}</label>
          <input
```

`<label>` 与 `<input>` 是兄弟节点，既没有 `htmlFor`，input 也没有 `id`，标签与输入框未建立关联：屏幕阅读器读不出字段含义，点击标签也无法聚焦输入框；同时 `datalist id="compare-model-options"` 为硬编码常量，若同页出现第二个同类弹窗会产生重复 DOM id。建议补上 `htmlFor`/`id` 关联。

## 13. [bug] `src/components/ConfirmDialog.tsx:104`

```
<div className="modal-backdrop confirm-backdrop" onMouseDown={() => finish(false)}>
```

**点击遮罩关闭未区分鼠标按键，且对 danger 弹窗过于激进**：`onMouseDown` 对左/中/右键都会触发，用户在遮罩上右键或中键即会意外取消；`danger: true`（删除章节/笔记等破坏性操作）时，一次误点遮罩就直接以 `false` 结束，虽属安全方向，但配合上一条 stale closure 问题可能连带丢失勾选结果。建议限定主键：

```tsx
onMouseDown={(event) => { if (event.button === 0) finish(false) }}
```

并考虑对 `request.danger` 的弹窗禁用遮罩点击关闭（仅允许按钮/Esc）。

## 14. [bug] `src/components/ContentView.tsx:297`

```
async function copy(item: ContentItem): Promise<void> {
    setError(null)
    try {
      await bridge.copyText(contentToMarkdown(item))
```

**异步操作缺少并发/重复触发保护**

`copy`、`exportItem`、`openVersionDiff` 都没有复用 `busy` 状态，而本组件其它动作（收藏、改状态、apply、purge）都用 `busy !== null` 禁用按钮。结果是这些按钮在 IPC 往返期间仍可连点：
- 连点“导出 .md”会弹出多次保存对话框；
- 连点“复制全文”重复写剪贴板；
- `openVersionDiff` 重复请求版本列表，`setDiffVersions` 还可能被后返回的旧结果覆盖（此处也没有 `cancelled` 守卫，切换选中条目时旧请求回来会把弹窗内容换成上一条的版本集）。

建议统一 `setBusy('copy:'+id)` / `setBusy('export:'+id)` / `setBusy('diff:'+id)` 并在 finally 清理，`openVersionDiff` 额外记录请求对应的 item id 以避免竞态回填。

## 15. [bug] `src/components/DeepParseOverlay.tsx:53`

```
setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [open])
```

依赖数组只监听 `open`，导致新一轮解析（`open` 仍为 true、仅 `startedAt`/`title` 变化）时 `cancelling` 不会重置、计时器也不会重新对齐起始时刻（首帧仍用上一轮的 `now` 计算 elapsed）。同时 `!open` 分支里 `setCancelling(false)` 是在组件已 `return null` 的情况下触发一次多余渲染。建议把 `startedAt` 纳入依赖，并在开启分支同步重置取消状态。

## 16. [bug] `src/components/DeepParseOverlay.tsx:59`

```
const percent =
    progress?.phase === 'pages' && progress.total && progress.total > 0
      ? Math.min(100, Math.round(((progress.done ?? 0) / progress.total) * 100))
      : null
```

`DoclingProgressEvent` 携带 `bookId`，但组件无条件信任 `progress`，而 App.tsx 的订阅是 `setDeepParse((current) => (current ? { ...current, progress: event } : current))`——不做任何 bookId 过滤。当同时存在另一个导入/视觉解析任务（例如 ImportDialog 也在订阅同一 IPC 频道）时，弹窗会显示别的书的页码进度，进度条与阶段文案可能对不上，用户会误判任务卡住。建议 props 增加 `bookId?: string`，在计算 `percent`/`phaseLabel` 前忽略不属于自己的事件（或由上游过滤）。

另外 `percent` 只做了上限 `Math.min(100, …)`，若上游上报 `done` 为负数会得到负宽度（`style.width: '-5%'` 属非法值并被忽略，进度条空白），建议同时做下限钳制。

## 17. [bug] `src/components/ErrorBoundary.tsx:42`

```
const done = (): void => this.setState({ copied: true })
```

`copied` 置为 true 后永远不会复位：用户复制成功后按钮将长期停留在「已复制」，若之后再次点击（或第二次复制实际失败），界面仍显示「已复制」，反馈与真实结果不一致。建议在超时后复位，并在 componentWillUnmount 中清理定时器，避免卸载后 setState。

## 18. [bug] `src/components/FormatPanel.tsx:68`

```
const onStyleChangeRef = useRef(onStyleChange)
  onStyleChangeRef.current = onStyleChange
```

**渲染期写 ref（副作用）**：`onStyleChangeRef.current = onStyleChange` 在 render 阶段修改 ref，属于渲染副作用，在并发模式/渲染被中断重放时不安全，也违反 React 官方「不要在渲染期间写 ref」的约定。建议放到 effect 中：
```ts
useEffect(() => { onStyleChangeRef.current = onStyleChange })
```

## 19. [bug] `src/components/FormatPanel.tsx:106`

```
useEffect(() => {
    const node = messagesRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages, note])
```

**强制滚动到底部会打断用户阅读**：只要 `messages`/`note` 变化就把容器滚到底。当用户向上翻看历史指令时，流式过程中 `note`/新消息会把视口强行拉回底部。建议先判断是否已接近底部再滚动：
```ts
const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 80
if (atBottom) node.scrollTop = node.scrollHeight
```

## 20. [bug] `src/components/ImportDialog.tsx:446`

```
onClick={() => void bridge.cancelBookImport()}
```

`void bridge.cancelBookImport()` 直接丢弃 Promise：若 IPC 调用 reject，会产生 unhandled rejection，且用户看不到任何反馈——他会以为解析已取消（仍显示「正在解析…」）。本文件其余异步入口都做了 try/catch + `setError`，这里应保持一致。

## 21. [bug] `src/components/ImportDialog.tsx:494`

```
<div className="ocr-resume">
                <span>
                  {t('上次 OCR 未完成')}：{ocrJobs.find((job) => job.status !== 'done')!.fileName}
```

同一次 render 里连续调用 `ocrJobs.find((job) => job.status !== 'done')` 共 5 次，并对结果反复使用非空断言 `!`，既浪费又脆弱（条件与渲染体分离，后续改动容易引入空指针）。另外 `OcrJob.status` 包含 `'error' | 'cancelled'`，用 `!== 'done'` 会把已失败/已取消的任务也标为「上次 OCR 未完成」并提供「继续」。建议在 return 之前提取一次并只匹配真正可恢复的状态（如 `'running' | 'interrupted'`），渲染处复用该变量。

## 22. [bug] `src/components/ImportDialog.tsx:613`

```
{opdsEntries.map((entry) => (
                  <div key={entry.url} className="opds-row">
```

`loadMoreOpds` 用 `[...current, ...page.entries]` 直接拼接分页结果，而 OPDS 目录跨页返回重复 acquisition 链接很常见；此时 `key={entry.url}` 会产生重复 key，React 会告警并可能出现列表复用错乱（导入状态串到别的行）。建议在追加时按 `url` 去重，或使用 `key={`${entry.url}-${index}`}`。

## 23. [bug] `src/components/KnowledgeMap.tsx:215`

```
const [bookFilter, setBookFilter] = useState('')
```

`bookFilter` 是自由保存的字符串，但没有像 `relationBookId` 那样在数据变化后做有效性校正：当所选书籍被删除/重新导入导致 `bookId` 变化后，`dimmed` 会把所有节点判为不相关，整张图变成全灰且用户不知原因。建议加一个 effect：`bookFilter` 不在 `bookOptions` 中时重置为 `''`。

## 24. [bug] `src/components/KnowledgeMap.tsx:314`

```
if (bookFilter) {
        if (node.type === 'book') return node.bookId !== bookFilter
        return !conceptBooks.get(node.id)?.has(bookFilter)
      }
      if (crossOnly && node.type === 'concept') return (conceptBooks.get(node.id)?.size ?? 0) < 2
      if (query.trim() && !matches(node)) return true
```

`dimmed` 里用连续 early-return 组合筛选条件，导致条件之间是“互斥覆盖”而不是叠加：开启“只看跨书概念”或选中某本书后，`query` 的匹配着色就被短路跳过（搜索框看起来失效），同时 book 节点在 crossOnly 下永远不会置灰。建议改为收集各维度布尔值再综合判定，例如 `const failsQuery = !!query.trim() && !matches(node); return failsQuery || failsBook || failsCross`。

## 25. [bug] `src/components/KnowledgeMap.tsx:608`

```
function focusFirstMatch(): void {
    if (!data) return
    const found = data.nodes.find((node) => matches(node))
    if (!found) return
```

搜索框为空时按回车也会触发 `focusFirstMatch()`，而 `matches()` 在 `query` 为空时对任意节点都返回 `true`，于是会随机“选中并聚焦第一个节点”，与用户意图不符；另外找不到匹配时静默 return，没有任何反馈。建议先判空 trim，并复用 `mapNotice` 提示未命中。

## 26. [bug] `src/components/KnowledgeMap.tsx:734`

```
{conceptCount} {t('个概念')} · {bookOptions.length} {t('本书')} · {crossConceptCount} {t('个跨书概念')} · {data?.displayedNotes ?? 0} {t('条带标签笔记')}
```

本项目英文计数约定是 `countUnit(n, many, one)`（见 `Library.tsx`、`NotesLibrary.tsx`、`ContentView.tsx`），而这里以及 tooltip/详情面板的“条笔记”“本书”“个概念”都是 `${count} ${t('…')}` 直接拼接，切到 en 后会出现 “3 Book”“1 concept” 这类错误。建议统一改用 `countUnit`。

## 27. [bug] `src/components/LabDuplicateCards.tsx:101`

```
<button type="button" className="ghost-button small" onClick={() => void bridge.cancelLab()}>
```

`bridge.cancelLab()` 返回 Promise，这里 `void` 之后没有任何 `catch`，取消失败时会产生未处理的 Promise rejection，且界面上毫无反馈（用户不知道取消是否生效）。另外取消后 `merging` 状态未被重置，若取消发生在合并请求途中，按钮可能长期停留在“合并中…”。建议补 `.catch` 并给出提示。

## 28. [bug] `src/components/LabMergeConcepts.tsx:60`

```
const result = await bridge.suggestConceptMerges()
      setGroups(result)
      setNames(Object.fromEntries(result.map((group, index) => [index, group.canonical])))
```

`load()`（含“重新分析”按钮）会用 `Object.fromEntries` 整体重建 `names`，把用户此前对所有分组手工改过的标准名一并重置为 AI 的 `canonical`；同时 `done` 未被清理，界面顶部仍显示上一次合并的“已更新 N 条”，与新的待合并列表语义不符。建议保留已有的自定义名称（按稳定分组 id 合并），并在重新分析后 `setDone(null)`。

## 29. [bug] `src/components/LabPdfPage.tsx:54`

```
if (cancelled) return
        if (!artifact) {
          setResult(null)
```

加载成功后从不清理 `error`：只有 `analyze()` 会 `setError(null)`，所以一旦某次“加载这一页的分析失败”出现过，之后正常切换/加载仍会一直显示那条陈旧错误（且带 `role="alert"`，屏幕阅读器会重复播报）。请在读到结果后清空错误。

## 30. [bug] `src/components/LabPdfPage.tsx:75`

```
const pageNumber = Number(page)
    if (!bookId || !Number.isFinite(pageNumber) || pageNumber < 1 || busy) return
```

页码校验逻辑在 `analyze()` 与加载 effect 中重复了两遍且规则不一致，两处都允许小数/超大值：`Number('2.5')` 会通过 `isFinite && >= 1`，把非整数页码直接传给主进程（`analyzePdfPage` → Vision 渲染），也可能请求远超实际页数的页码带来无谓的渲染开销。建议抽一个 `parsePageNumber(value): number | null`（`Number.isInteger` + `>= 1` + 上界校验）供两处复用。

## 31. [bug] `src/components/LabQuiz.tsx:209`

```
{chapterTitle ? t('当前章节：{title}。').replace('{title}', chapterTitle) : t('选好章节后点「开始出题」。')}
```

`String.prototype.replace` 的第二个参数会解释 `$&`、`$1` 等特殊序列；`chapterTitle` 来自书名/章节标题（外部数据），若含 `$&` 会被替换成 `{title}` 本身，产出错乱文案。建议用 split/join 或模板拼接做插值。

## 32. [bug] `src/components/LabRelationGraph.tsx:291`

```
function onKey(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
```

全局 window 上的 Escape 监听没有判断事件是否已被消费、焦点是否在可编辑元素里。本组件挂载期间，用户在侧边编辑器/输入框中按 Esc，或弹窗（如 `confirmDialog`）用 Esc 关闭时，这里都会连带清掉关系图的选中状态，属于跨组件的状态误伤。建议加上 `if (event.defaultPrevented) return` 以及 target 为 input/textarea/[contenteditable] 时的跳过判断。

## 33. [bug] `src/components/LabRelationGraph.tsx:386`

```
let seed = (attempt + 1 + layoutKey * 17) * 2654435761
```

两点问题：1）注释声称“用固定种子跑多次”保证可复现，但 d3-force 内部（forceLink/forceCollide 的 jiggle）使用的是全局 `Math.random`，这里自定义的 LCG 只作用于初始半径抖动，因此“重新布局”与多次渲染仍不可复现，注释与实际行为不符（如要可复现，v3 需用 `simulation.randomSource(...)`）。2）`(attempt+1+layoutKey*17) * 2654435761` 结果远大于 2^32，首次 `seed * 1664525` 会超过 2^53 精度范围，乘法丢精度后伪随机分布质量下降。建议初始化时就 `>>> 0` 收敛到 32 位。

## 34. [bug] `src/components/LabRelationGraph.tsx:662`

```
const kindLabel = NODE_LABEL
    const markdown = [
```

两个问题：1）`kindLabel` 只是 `NODE_LABEL` 的多余别名，属于无意义重复声明，直接用 `NODE_LABEL` 即可。2）markdown 组装（含 `graph.nodes.map` / `graph.edges.map`）位于 `try` 之外，而调用方是 `onClick={() => void exportGraph()}`，一旦数据缺字段抛异常就是未捕获的 Promise rejection，用户看不到任何错误提示。建议把整段构造移进 `try`，并在调用侧统一 `catch`。

## 35. [bug] `src/components/LabRelationGraph.tsx:746`

```
setBusy(true)
    setError(null)
    setNotice(null)
```

`phase` 只在 `onRelationGraphProgress` 回调里更新，生成前没有复位。若上一次生成走到了 `edges` 阶段，下一次点击“生成关系图”时（后端尚未推送进度）会先错误地显示“人物名单已完成，正在整理关系边…”，误导用户。这里补一句 `setPhase('nodes')` 即可。

## 36. [bug] `src/components/LabRelationGraph.tsx:938`

```
key={`${edge.source}-${edge.target}-${edge.label}`}
```

React key 可能重复：同一对节点之间的两条边若 label 相同（本项目已预见到这种情况——`relationEdgeId()` 专门拼了 index 来保证唯一），这里就会生成重复 key，导致列表复用错乱并触发 React 警告。建议复用带 index 的边 id（`edgeEntries` / `selectedEdgeId` 那套）作为 key。

## 37. [bug] `src/components/LabView.tsx:244`

```
onSaveReport(title, markdown, targetBookId || bookId || books[0]?.id || '', targetChapterId)
```

**潜在归属错误：多书报告的保存目标回退到了未选中的书。**

对 `cross-book-synthesis` / `reading-path` 这类 `books: 'multi'` 工具，用户实际选择的是 `bookIds`；当子组件没有回传 `targetBookId` 时，这里会回退到 `bookId`（单书 Select 的选中项）甚至 `books[0]`，可能把跨书综述写进一本与本次生成完全无关的书的笔记里，用户难以找回。

建议优先回退到本次真正选择的书：`targetBookId || bookId || bookIds[0] || books[0]?.id || ''`。另外 `useNoteActions.saveLabReport` 内部已做 `targetBookId || book?.id || books[0]?.id` 兜底并会抛出“还没有导入书”的错误，这里的 `|| ''` 属于重复兜底逻辑，建议统一由一处负责，避免两处默认值不一致。

## 38. [bug] `src/components/Library.tsx:64`

```
if (!('IntersectionObserver' in window)) {
      load()
      return
    }
```

在没有 `IntersectionObserver` 的降级分支里直接 `load()` 后 `return`（无 cleanup），`cancelled` 永远不会被置为 true；若组件在这期间卸载（切页/筛选掉该书），Promise 回调仍会 `setSrc`，形成卸载后 setState 的泄漏隐患。建议 `return () => { cancelled = true }`。

## 39. [bug] `src/components/Library.tsx:128`

```
const todayPlans = useMemo(() => {
    const today = readingPlanDateKey()
```

`today` 是在 `useMemo` 内部取的当前日期，依赖只有 `[books, plans]`。应用（Electron 常驻）跨过午夜后，若 `books`/`plans` 没有变化，这里仍会按昨天的 dateKey 计算，展示的“今日阅读计划”会变成过期的一天（并且 `find(item => item.date === today)` 永远命中不到）。建议把“今天”做成随时间刷新的 state（如挂载时 + 每天定时器更新），或在其他必然重渲染处显式重算。

## 40. [bug] `src/components/Library.tsx:324`

```
['reading', t('在读')],
          ['finished', t('读完')],
```

筛选 chip 只覆盖 `inbox/reading/finished`，但 `BookShelfStatus` 还包含 `'archived'`（卡片内的状态下拉可以选中“已归档”）。结果是归档书只能靠“全部”翻找，而“全部”计数用的是 `books.length`（含归档），各状态计数之和与总数不一致，用户会以为书丢了。建议补一个 `['archived', t('已归档')]` chip，或在计数处显式排除归档书。

## 41. [bug] `src/components/Library.tsx:371`

```
{item.chapterIds.length} {t('节')} · {t('约')} {readingPlanMinutes(item.chars)} {t('分钟')} ·{' '}
```

展示的节数用的是剩余章节 `item.chapterIds.length`，而预计时长用的是整天的 `item.chars`（含已完成章节）。用户读到当天后半部分时，会看到“2 节 · 约 40 分钟”这种自相矛盾的估算。建议按剩余章节对应的字数折算，或在文案上明确是“当天总量”。

## 42. [bug] `src/components/Markdown.tsx:24`

```
function mermaidSource(children: ReactNode): string | null {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return null
```

`mermaidSource` 只处理「children 恰好是单个元素」的情形。react-markdown 把 hast 转成 React 时，若 `<pre>` 的子节点是数组（多余空白文本节点、多子节点等），`isValidElement` 为 false，这里直接返回 `null`，随后 `pre` 分支里 `children.props.className` 也取不到，mermaid 代码块会静默退化成语言类名为空的普通代码块（`CodeBlock` 拿到 `className: ''`，语言标签/高亮都丢失）。建议先把 children 归一化成数组再查找 `code` 元素，使 `mermaidSource` 与下方 `pre` 分支共用同一次查找结果。

## 43. [bug] `src/components/Markdown.tsx:41`

```
void import('../lib/mermaid.js')
      .then(({ renderMermaidSvg }) => renderMermaidSvg(source))
```

图表只在 `source` 变化时重渲染，但 `renderMermaidSvg` 内部会通过 `currentThemeVariables()` 读取当前 CSS 变量生成 `themeVariables`。本应用主题是通过 `html` 上的 `theme-xxx` class 切换的（public/theme-init.js），切换主题后已渲染的 SVG 仍是旧配色（夜间主题下会是一片浅色块）。建议把当前主题 token 作为依赖（新增 prop 或订阅主题变化）一并放入 effect 依赖数组。

## 44. [bug] `src/components/MergeBooksDialog.tsx:101`

```
<input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={chosen[0]?.title ?? t('默认使用第一本书的书名')} />
```

这里用 `??` 只在 `chosen[0]` 不存在时回退；当已选中书名恰好为空字符串（导入数据缺标题很常见）时，placeholder 会变成空，说明性文案“默认使用第一本书的书名”永远不显示，用户不知道实际会用哪个标题合并。下方 author 的 placeholder 用的是 `||`，两者写法不一致。建议统一使用 `||`。

## 45. [bug] `src/components/NoteCard.tsx:266`

```
if (rewritten.demo && rewritten.text.trim() === selection.text.trim()) return
```

demo 结果与原文相同时直接 `return`，用户点“重写选中”后除了按钮闪一下没有任何反馈，容易误判为功能坏了。建议给出提示，例如 `setSaveError(t('演示内容未产生有效改写。'))`（或用专门的 info 态），再返回。

## 46. [bug] `src/components/NoteTrashDialog.tsx:16`

```
const KIND_LABEL: Record<TrashedNote['kind'], string> = {
  condensed: t('读薄稿'),
```

在模块顶层调用 `t()`，把译文固化进了模块常量；渲染时又做了一次 `t(KIND_LABEL[item.kind])`（双重翻译）。后果：若加载时语言为 en，`KIND_LABEL` 存的是英文串，用户会话中切回 zh 后，`t()` 直接原样返回英文串，徽章文案仍是英文（`useLocale()` 触发的重渲染无法修正，因为常量早已求值）。建议 map 里只存中文原文 key，翻译完全交给渲染处的 `t()`。

## 47. [bug] `src/components/NoteTrashDialog.tsx:79`

```
async function purge(item: TrashedNote): Promise<void> {
    if (busy) return
    const confirmed = await confirmDialog({
```

`busy` 在 `await confirmDialog(...)` 之后才置位，导致确认框打开期间本行按钮、关闭按钮与背景点击全部仍是可交互状态（`disabled={Boolean(busy)}` 此时为 false）。ConfirmHost 用单一 `pending` 状态存放请求，若此时有其它组件也调用 `confirmDialog`（或用户以键盘/脚本再次触发），前一个 Promise 的 `resolve` 会被覆盖且永不 settle，`purge` 的 `await` 永久挂起、`busy`/`setError` 收尾逻辑也不会执行。`empty()` 存在同样问题。建议在等待确认前就占住 busy（取消路径再释放）。

## 48. [bug] `src/components/NoteTrashDialog.tsx:149`

```
{!loading && notes.length === 0 ? <p className="trash-empty">{t('回收站是空的。')}</p> : null}
```

错误分支的空态判断有歧义：`listTrashedNotes()` 失败时只 `setError(...)`，`notes` 仍是初始空数组，于是同一屏会同时出现 `inline-error` 和“回收站是空的。”，同时“清空回收站”按钮因 `notes.length === 0` 被禁用。对“数据是不是还在”的判断而言这是误导（用户会以为回收站真的被清空了）。建议空态同时排除 error，并在错误时提供重试入口。

## 49. [bug] `src/components/NotesLibrary.tsx:192`

```
if (selectMode && selected.size === 0) {
      setError(t('先选择要导出的笔记。'))
      return
    }
```

`notice` / `error` 只做「设置」，没有任何清除时机：筛选变化、翻页、进入/退出多选后，旧的「已导出 … /path」「没有可导出的笔记」或导出异常信息会长期停留在界面上，`role="alert"` 还会持续被读屏播报，用户误以为当前操作又失败了。另外这里用 `setError` 承载「先选择要导出的笔记」这种校验提示，与文件内其它校验提示（`toggleSelected` 用 `setNotice`）语义不一致，样式与 ARIA 角色也会误导。建议：1）在筛选/翻页 effect 中 `setNotice(null)`，或给 notice 加自动消失；2）校验类提示统一走 `setNotice`。

## 50. [bug] `src/components/NotesPanel.tsx:65`

```
const label = t(STAGE_LABEL[step.stage] ?? step.stage)
```

**`step.message` 被丢弃 / 二次 t() 的落点**

承接上一条：这里应改为对中文源文只翻译一次，即 `const label = t(STAGE_LABEL[step.stage] ?? step.stage)` 拆成 `STAGE_LABEL` 存中文、此处 `t(中文)`。另外 `DegradedStep` 已带 `message` 字段，失败原因未展示给用户，回查失败时只能看到阶段名，建议拼接 `step.message` 以便用户判断是否可重试。

## 51. [bug] `src/components/NotesPanel.tsx:115`

```
<li key={index}>
```

**用数组下标作 key，流式列表会错位复用 DOM**

`partial.claims`/`questions`/`concepts` 与 `report.omittedItems` 都用 `key={index}`。前几者是 IPC 增量推送、条目文本会被后续 patch 覆盖，且 `concepts` 可能去重后重排；用 index 作 key 会让 React 按位置复用节点，导致跨条目残留旧内容（流式 UI 常见的“上一句还在显示”现象）。`omittedItems` 若将来支持删除同样会错位。

建议优先用稳定标识（如 `claim.id` 或 `${index}-${claim.claim ?? claim.quote}` 之类的内容派生 key）。

## 52. [bug] `src/components/OnboardingDialog.tsx:78`

```
setError(err instanceof Error ? err.message : String(err))
```

直接把底层异常的 `message` 原文抛给界面：一是未经 `t()` 翻译，英文界面会混入中文/技术性文案；二是 IPC/存储层错误信息可能包含本地文件路径等实现细节。建议展示统一的本地化提示，原始错误仅用于日志。

## 53. [bug] `src/components/PdfOriginalView.tsx:262`

```
function saveAsNote(): void {
    if (!selected) return
```

`saveAsNote` 没有 in-flight 保护（不像 `saveNote` 有 `savingNote` 禁用按钮），连点「存为笔记」会重复创建同一条笔记，形成用户数据冗余；同时 `notice` 提示出现后永远不会自动消失，也没有与新一次的错误提示做区分。建议增加 `savingNoteAs` 状态禁用按钮（或加 `.finally` 清理），并在超时/重新编辑时清空 notice。

## 54. [bug] `src/components/PublishDialog.tsx:53`

```
const date = useMemo(() => todayStamp(), [open])
```

`useMemo` 的工厂函数没有使用 `open`，这里是用 memo 依赖数组当“变化时重算”用，属于 `react-hooks/exhaustive-deps` 违规且语义误导（读者会以为 date 与 open 相关）。

另外语义上：`date` 只在开关对话框时刷新，若用户跨零点长时间停留在对话框里，导出的日期仍是旧值，而封面生成又依赖 `date`。本项目其它处（如 `BookCompose.tsx:599`）是直接在导出时 `const date = todayStamp()`。

建议改为在 open 的 reset effect 里 `setDate(todayStamp())`（普通 state），或直接在 `exportPackage`/封面生成时调用 `todayStamp()`。

## 55. [bug] `src/components/PublishDialog.tsx:117`

```
const saved = await bridge.saveBinary(pkg.fileName, bytesToBase64(pkg.archive))
      if (saved.saved) setNotice(`${t('发布包已导出到')} ${saved.path}`)
```

`SaveFileResult` 定义为 `{ saved: boolean; path: string | null }`，只判断 `saved.saved` 而不判断 `saved.path`，理论上会拼出 “发布包已导出到 null” 这类误导文案。另外当 `saved.saved === false`（用户在保存面板里取消）时这里静默什么都不做，用户只看到按钮闪了一下，无法判断导出是否成功。

建议：`if (saved.saved && saved.path) setNotice(...) else if (!saved.saved) setNotice(t('已取消导出'))`（需在 locales/en.json 补对应 key）。

## 56. [bug] `src/components/Reader.tsx:552`

```
const displayChars =
    showTranslation && (translatedHtml || translatedText)
      ? (translatedText?.length ?? chapter?.chars ?? 0)
      : (chapter?.chars ?? 0)
```

注释说明“字数与预计时间要跟着当前显示的内容走”，但实际渲染译文时优先使用 `translatedHtml`（格式化译文），此时 `translatedText` 通常为 null，于是又回落到原文 `chapter?.chars`，头部显示的字数/预计分钟数仍是原文数据，与注释意图相反。建议在有 `translatedHtml` 时用其剥离标签后的长度，或由后端返回译文字数。

## 57. [bug] `src/components/Reader.tsx:807`

```
names.forEach((name) => css.highlights!.delete(name))
```

首次进入本 effect 时三个 highlight 名字都还没注册，而 `HighlightRegistry.delete()` 在名字不存在时的规范行为是抛 TypeError（实现间有差异）。一旦抛错整个 effect 会中断，后续标注高亮全部失效。建议包一层 try/catch，或先判断 `css.highlights.has(name)`。

## 58. [bug] `src/components/Reader.tsx:944`

```
x: Math.min(window.innerWidth - 500, Math.max(500, rect.left + rect.width / 2)),
      y: Math.max(60, rect.top - 10),
```

当 `window.innerWidth < 1000` 时 `window.innerWidth - 500 < 500`，`Math.min(max, min)` 会返回比下限更小的值，工具栏 x 可能为负（窄窗口 / 分屏阅读时选词浮栏跑出屏幕）。另外 500（半宽）、60（顶部留白）是布局魔法数，建议抽成常量并在 min/max 组合前先做 `clamp` 顺序保护。

## 59. [bug] `src/components/ReaderSelectionToolbar.tsx:101`

```
onShareQuote(selection)
          onDismiss()
```

同上，分享按钮也只调用 `onDismiss()`，遗留选区会导致工具条在下次点击正文时重新出现，建议统一为 `close()`。

## 60. [bug] `src/components/ReadingPlanDialog.tsx:127`

```
const doneChapters = done.size
  const doneDays = plan ? readingPlanDoneDays(plan.days, plan.done) : 0
  const progress = totalChapters > 0 ? Math.min(100, Math.round((doneChapters / totalChapters) * 100)) : 0
```

`done` 取自持久化的 `plan.done`（历史累积的全部章节 id），而 `totalChapters` 只统计当前“非隐藏且有字数”的章节。章节被隐藏/删除后，`done.size` 与 `totalChapters` 的基数不一致，“已完成”卡片会大于“总章节”，`Math.min(100, …)` 只是在掩盖这个偏差（且下方日期列表仍会渲染 plan.days 里已隐藏的章节）。建议统计口径统一取“计划内且可见章节”的交集。

## 61. [bug] `src/components/ReadingSummaryDialog.tsx:92`

```
await bridge.copyText(summary.markdown)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
```

`copy()` 里的定时器没有被记录也无法清理：组件卸载后仍会执行 `setCopied(false)`（无效的状态更新）；连续点击复制时旧定时器会提前把“已复制”重置掉；而且“重新生成”得到新小结后 `copied` 也不会复位。建议把 id 存进 ref（复用/新增 `copiedTimerRef`），在点击时 `clearTimeout`、在卸载 cleanup 中一并清理，并把 1600 提取成具名常量（如 `COPIED_FEEDBACK_MS`）。

## 62. [bug] `src/components/ReadingSummaryDialog.tsx:140`

```
<button type="button" className="ghost-button" onClick={() => void load()} disabled={loading}>
```

“重新生成”期间旧的 `summary` 仍渲染在正文区，`load()` 也只清了 `saved`/`error` 而没清 `summary`：如果新一次生成失败（或用户没注意到顶部 error），旧小结依旧可见且“存为笔记”按钮仍为可用状态，用户很容易把旧内容误认为新生成的结果并保存。建议 `load()` 开始时清空 `summary`（或给正文区加“上一次结果”的明显标识），并在 `loading` 时禁用保存按钮。

## 63. [bug] `src/components/RenameDialog.tsx:23`

```
useEffect(() => {
    if (!open) return
    setDraft(value)
    setSecondaryDraft(secondaryValue ?? '')
```

**用 props 直接重置草稿，外部值变化会覆盖用户正在输入的内容**

当前 effect 在 `value`/`secondaryValue` 引用变化时也会重跑，把 `draft`/`secondaryDraft` 无条件覆盖回 props，同时把 `saving` 重置为 false（正在保存的态被打断）。虽然 `src/App.tsx` 目前把 `renameTarget` 作为快照传入，短期内不会触发，但只要将来出现同步/AI 改写导致书名回填、或复用该组件时直接传 `book.title`，用户正在编辑的内容就会被静默丢弃；`setSaving(false)` 还会与 `submit()` 的异步流程打架。

建议只在 `open` 由 false→true 的那一次重置草稿（用 ref 记录上一次 open），或把 `key` 提到调用方由父组件重挂载，避免“props 同步进 state”这种反模式。

## 64. [bug] `src/components/RenameDialog.tsx:74`

```
<div className="form-row">
          <label>{label}</label>
```

**`<label>` 未与输入框建立关联**

此处 `<label>` 与 `<input>` 是兄弟节点，既没有 `htmlFor`/`id` 配对，也没有包裹输入控件，因此：点击标签无法聚焦输入框；标签对辅助技术不可见，可访问名完全靠下面重复写一遍的 `aria-label={label}` 兜底（同一份文案维护两处）。副输入框那段有同样问题。

建议用 `id` 生成（如 `useId()`）配合 `htmlFor`，去掉重复的 `aria-label`。

## 65. [bug] `src/components/Select.tsx:106`

```
useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent): void {
```

弹层只在 `open` 为 true 时挂载监听，但没有响应 `disabled` 变化：如果调用方在弹层打开期间把 `disabled` 置为 true（例如模型列表加载/权限切换后禁用该 Select），弹层会继续停留且选项仍可点击并触发 `onChange`。建议在此 effect 的依赖里加上 `disabled`，并在 `disabled` 时立即 `setOpen(false)`。此外 Escape 关闭逻辑在 document、搜索框、每个选项三处重复实现，建议抽成 `closeMenu()` 统一调用。

## 66. [bug] `src/components/SentenceCheck.tsx:64`

```
const heading = /^#{1,6}\s+/.test(trimmed)
```

这里只识别了 ATX 标题，其余 Markdown 结构没有处理：列表项（`- `、`* `、`1. `）、引用（`> `）、粗体/行内代码、链接语法 `[x](y)`、表格行以及围栏代码块内的每一行，都会被当成“句子”原样展示，Markdown 符号会直接泄漏到界面，同时拉低与原文 quote 的相似度（分句按中英文标点切，Markdown 标记里的符号也影响切分）。建议先做一次轻量的 Markdown 清洗（或跳过代码块/表格行），再做分句。

## 67. [bug] `src/components/SettingsDialog.tsx:1044`

```
<div className="form-row">
          <label>Readwise API Token</label>
```

文案与行为不一致：上方“显示高级设置”的提示写明「TTS、Readwise、价格、备份和应用锁默认收起」，但 Readwise Token 这一行没有加 `settings-advanced` 类，会在收起状态下常驻显示。请补上类名（或修正提示文案）。

## 68. [bug] `src/components/SettingsDialog.tsx:1213`

```
<button type="button" className="text-button muted" onClick={() => void bridge.openBackupsDir()}>
```

`void bridge.openBackupsDir()`（以及 `openDataDir`、`openSyncFolder`、`openRelease`）没有 `.catch`。尤其 `openRelease` 在主进程会校验 URL 白名单并抛错（electron/ipc.ts 的 `app:open-release`），失败时用户点了按钮毫无反馈，控制台出现 unhandled rejection。建议统一包一层带错误提示的调用函数。

## 69. [bug] `src/components/ShareDialog.tsx:315`

```
{t(option.label)}
```

重复翻译查找：`option.label` 已经是 `t('金句卡')` 的结果，这里再套一层 `t()`，等于用「已翻译的文案」当 key 去查词典。目前在中文下侥幸可用（`t` 直接返回原串），但语义错误且掩盖了上面模块级求值导致的文案冻结问题。修正方式：常量表只存中文原文作为 key，在此处（渲染期）调用一次 `t(...)`；或直接去掉这层 `t()`。

## 70. [bug] `src/components/SplitBookDialog.tsx:21`

```
chapters.slice(1).map((chapter, index) => ({
        value: chapter.id,
        label: `${String(index + 2).padStart(2, '0')} · ${chapter.title}`,
      })),
```

选项编号直接用数组下标 `index + 2` 推算，且未过滤 `hidden` 章节：`chapters` 里包含封面/目录/广告等被隐藏的章节，而侧边目录（ChapterList）等界面用的是 `visibleChapters`，两边编号会错位，用户按“02”去选可能选到与预期不同的章节；同时也没有按 `idx` 排序，依赖父组件传入顺序。建议与目录保持一致（过滤 hidden，并优先使用 `chapter.idx` 生成序号）。

## 71. [bug] `src/components/SplitBookDialog.tsx:83`

```
<label className="import-field">
              {t('新书书名')}
              <input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
```

提交过程中（`busy` 为 true）书名输入框与章节下拉仍可编辑，但请求参数已在点击时捕获，用户此时的修改会被静默丢弃，容易误以为改名生效。建议与右上角关闭按钮一样在 `busy` 时禁用。

## 72. [bug] `src/components/StatsView.tsx:30`

```
function formatTokens(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString()
}
```

`formatTokens` 没有做非有限值保护：`Math.round(NaN)` → `NaN`，`Math.max(0, NaN)` 仍是 `NaN`，最终渲染出 “NaN”。上游 `bridge.getAiUsage` 的数据来自 IPC/DB，字段缺失时可能为 `undefined`/`NaN`。同文件的 `formatCost` 已有 `Number.isFinite` 判断，建议保持一致。

## 73. [bug] `src/components/StatsView.tsx:393`

```
{[
              [90, t('90 天')],
              [180, t('半年')],
              [365, t('一年')],
            ].map(([days, label]) => (
```

用混合类型元组数组会让 TS 推断成 `(string | number)[][]`，因此下面不得不写 `setHeatmapDays(days as number)` 这种断言来绕过类型检查——一旦有人调换元素顺序，编译器完全无法发现。建议声明成 `const HEATMAP_RANGES: ReadonlyArray<{ days: number; label: string }>`，去掉 `as` 断言。

## 74. [bug] `src/components/TaskCenter.tsx:143`

```
<li key={failure.chapterId}>
```

**失败章节 key 可能重复**

`failures` 是按章节累积的（重试后同一章节可能再次失败并被追加入列表），以 `failure.chapterId` 作为唯一 key 会产生重复 key，导致 React 复用错行、删除时渲染残留。建议使用 `chapterId + index` 组合 key，或在数据层保证去重。

## 75. [bug] `src/components/TaskCenter.tsx:152`

```
<div className="progress-fill" style={{ width: `${Math.max(4, percent)}%` }} />
```

**进度百分比未限幅**

`percent` 直接来自 `done / total`，若上游统计异常（done > total）会算出 >100% 的宽度，`width: "130%"` 会突破 `.progress-track` 造成视觉溢出。建议 `Math.min(100, Math.max(4, percent))`；同时这里的 `4`（最小可见宽度）建议提取常量并注释意图。

## 76. [bug] `src/components/TextDiffDialog.tsx:73`

```
{onApply ? (
              <button type="button" className="primary-button" onClick={onApply}>
```

缺少「无差异」状态处理：当 `before === after`（AI 返回未变化的文本、或重复点击对比）时，`stats.added/removed` 均为 0，但「应用改写」按钮仍然可点，调用方会照常执行一次无意义的写回（如 `bridge.applyCodeFix`）；而当 `before`/`after` 都为空串时 `lines` 为空，正文区域会呈现空白且无任何提示。建议在没有增删行时禁用或隐藏应用按钮，并补一个空态（可参考 `VersionDiffDialog` 的 `version-diff-empty`）。

## 77. [bug] `src/components/VersionDiffDialog.tsx:34`

```
<div className="modal-backdrop" onMouseDown={onClose}>
```

**背景关闭未区分鼠标按键/落点**：`onMouseDown={onClose}` 对右键、中键同样触发（浏览器右键也会派发 `mousedown`），用户在遮罩上右键（例如想复制差异文本）会直接关掉对话框；此外从内容区拖拽选择文本、鼠标按下落在遮罩上时也会误关。建议只在左键且按下目标就是遮罩本身时关闭。

## 78. [bug] `src/components/XhsCarouselDialog.tsx:205`

```
} catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setTitleBusy(false)
```

AI 起标题失败被写进 `notice`（渲染成 `inline-notice` 提示样式），而同文件其他失败路径都用 `setError` + `inline-error`/`role="alert"`；错误被降级成普通提示，既不利于用户识别，也不满足错误信息可访问性（notice 是 `aria-live="polite"` 的 status）。建议统一 `setError(...)`。另外上方 `slice(0, 14)`、`slice(0, 9000)` 是无注释的业务魔法数，建议提取为具名常量并加一行说明（取前 14 条、限制 9000 字符作为提示词上下文）。

## 79. [bug] `src/components/XhsCarouselDialog.tsx:300`

```
if (result.saved) setNotice(`${t('已保存')} ${result.count} ${t('张到')} ${result.path}`)
```

两个问题：1) 用户在系统目录选择框里取消保存（主进程返回 `saved: false`）或只写出一部分时完全没有任何反馈，界面停留在静默状态，用户会以为已保存；2) `result.count` 与 `previews.length` 可能不一致却仍按成功文案展示。建议 `else setNotice(t('已取消保存。'))`，并在 `result.count < previews.length` 时提示部分失败。

## 80. [bug] `src/stories/LabRelationGraph.stories.tsx:133`

```
const previous = window.api
```

`src/global.d.ts` 里 `window.api` 声明为 `api: ReadingApi`（非可选），但在 Storybook 预览中挂载时它实际是 `undefined`。于是这里 `previous` 的静态类型是 `ReadingApi`，运行时却是 `undefined`，cleanup 里 `window.api = previous` 会把全局恢复成 `undefined`——类型系统仍认为它非空。若被包裹的组件在卸载后还有挂起的异步回调经由 `bridge`（`bridge.ts` 是每次读取 `window.api` 的 Proxy，见其 `api[property]`）访问 API，就会抛 `Cannot read properties of undefined`，而且在 Docs 页多实例/快速切换 story 时更难定位。建议显式按可空处理并安全还原。

