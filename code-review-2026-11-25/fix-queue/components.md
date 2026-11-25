# 待修清单：components（52 条，critical 5）

## 1. [critical/bug] `src/components/ChatPanel.tsx:40`

```
sessionRef.current += 1
    setTurns([])
    setInput('')
    setError(null)
    setSaved(null)
```

切换章节时 `artifactId` 未被重置（只有 `switchMode` 里才 `setArtifactId(null)`）。而下面的加载逻辑在 `!artifact` 时直接 return，不会写入新的 id：于是从章节 A 切到尚无存档的章节 B 后，`artifactId` 仍是 A 的 artifact id，`saveTurns` 会走 `bridge.updateLabArtifact(artifactId, …)` 分支，而 `updateLabArtifact` 只 patch title/content、保留原 scope —— 结果是把 B 的对话覆盖写进 A 的存档（A 的历史被销毁，B 也查不到自己的记录）。这属于本地笔记/SQLite 数据的静默丢失。建议在任何使 session/turns 失效的地方一并清空 artifactId（同时把 busy/streamingAnswer 复位，见下一条）。

## 2. [critical/bug] `src/components/ContentView.tsx:232`

```
message: `${t('回收站里的')} ${total} ${t('条内容会被永久删除，无法恢复。继续？')}`,
```

**高危：清空回收站的提示数量与实际删除范围不一致，可能造成误删（数据丢失）**

`total` 是**当前筛选组合**（query / kind / bookId / favoriteOnly / status=deleted）下的条数，但 `bridge.purgeDeletedContent()` 在主进程里是无条件执行 `DELETE FROM lab_artifact_versions WHERE status = 'deleted'`（见 electron/db-content.ts:412），不受任何筛选影响。

后果：用户只想清理某一本书的回收站时，确认框显示“回收站里的 3 条内容会被永久删除”，实际却把全库所有已删除内容（含其它书、其它类型）不可逆地抹掉，且这个操作没有撤销 token。这属于本地 SQLite 数据丢失风险，必须修正。

建议二选一：
1. 给 IPC 增加筛选参数（`purgeDeletedContent({ bookId, kind, query, favorite })`），让删除范围与确认文案一致；
2. 或者在确认前单独查询真实的已删除总数（如 `countContent({ status: 'deleted' })`），并在文案中明确说明“会清空全库回收站，与当前筛选无关”。

另外：删除完成后直接 `setItems([])` / `setTotal(0)` 会让界面状态与数据库不一致（例如仍有非 deleted 内容时列表被清空），应改为调用 `refresh()` 重新拉取当前页。

## 3. [critical/other] `src/components/FeynmanPanel.tsx:29`

```
chapterRef.current = chapter?.id ?? null
    setExplanation('')
    setResult(null)
    setError(null)
    setSaved(false)
    setHydrated(false)
```

**数据丢失（关键）**：切换章节时这里重置了一堆状态，却没有 `setArtifactId(null)`。后续 hydration 只有在该章节存在旧 artifact 时才会覆盖 `artifactId`；若该章节没有 artifact（返回 null）或 `getLabArtifact` 失败走 catch，`artifactId` 仍然是**上一章的 id**，而 `hydrated` 又被置回 true，于是自动保存 effect 会执行 `bridge.updateLabArtifact(上一章id, {content: 新章节内容})`，把上一章已保存的费曼记录整条覆盖掉，同时新章节的内容也没存到自己的 scope 下。另外切换章节时正在请求中的 `busy`/`streamingFeedback` 也没有重置，请求挂起时新章节的 textarea 与按钮会一直禁用。

## 4. [critical/other] `src/components/LabChat.tsx:50`

```
let cancelled = false
    setTurns([])
    void loadLabArtifact(tool, scope).then((artifact) => {
      if (cancelled || !artifact) return
      try {
        const parsed = JSON.parse(artifact.content) as { turns?: Turn[] }
        if (Array.isArray(parsed.turns)) setTurns(parsed.turns)
        setArtifactId(artifact.id)
      } catch {
        // 忽略旧格式。
      }
    })
```

**artifactId 在 scope 切换/旧格式时不会被重置，存在跨 scope 覆盖写入的数据损坏风险。**
1. `if (cancelled || !artifact) return` 直接返回，没有 `setArtifactId(null)`。LabChat 在 LabView 里是按 tool pane 复用的（父级只给 pane div 加 key），当用户在同一对话窗内切换章节/选书导致 `scope` 变化时，若新 scope 没有 artifact，`artifactId` 仍是**上一章对话的 id**；随后 `saveTurns` 会走 `bridge.updateLabArtifact(artifactId, …)`，把新 scope 的内容整篇覆盖到旧章节的记录上（用户编辑历史不可恢复）。
2. `setArtifactId(artifact.id)` 写在 `JSON.parse` 之后，若 content 是旧格式被 catch 吞掉，`artifactId` 也保持 null/旧值，导致重复新建 artifact、旧记录被孤立。
3. 这个 Promise 链没有 `.catch`：`loadLabArtifact` 失败（IPC/SQLite 异常）会变成 unhandled rejection，界面只显示“空对话”，用户以为记录丢了。

建议：进入 effect 就重置状态，把 `setArtifactId` 移到 try 之外，并补上错误处理。

## 5. [critical/bug] `src/components/LabMergeConcepts.tsx:82`

```
setGroups((current) => current.filter((_, itemIndex) => itemIndex !== index))
      setDone(changed)
```

严重状态错位缺陷：`names`（以及 `key={`${group.canonical}-${index}`}`、`merging`）全部以“数组下标”作为分组身份标识，而这里用 `filter` 删除被合并的分组后，其后所有分组会整体前移一位，但 `names` 里的自定义标准名仍留在旧下标上。后果：
1. 用户为后续分组精心改过的标准名会静默丢失/串到别的分组上；
2. 下一次点击“合并”时 `names[index]` 取到的是别的分组的名称，会把标签合并到错误的标准名，直接污染本地 SQLite 笔记标签（数据损坏，不可撤销）；
3. 卡片 key 随下标变化导致 input 重新挂载，输入中途可能失焦。

建议：给每个分组一个稳定标识（如 `const id = group.tags.slice().sort().join('|')` 或让 IPC 返回稳定 id），`names`/`merging`/`key` 全部按该 id 索引；删除分组时同步清理对应 id 的 names 条目。若坚持用下标，则删除时必须同步重排 `names`。

## 6. [high/security] `src/components/AppLockScreen.tsx:19`

```
const [failures, setFailures] = useState(0)
  const [cooldown, setCooldown] = useState(0)
```

**限流状态仅存于渲染进程内存,可被轻易绕过(应用锁强度缺陷)**

`failures` / `cooldown` 都是 `useState`,重新加载渲染进程(Ctrl+R / 视图重载)或重启应用即归零,攻击者可以无限次尝试密码,5 次 + 10 秒冷却实际起不到暴破防护作用。此外 `cooldown` 也没有记录截止时间戳,重启后无法恢复剩余冷却。

建议:把失败次数与冷却截止时间持久化(如 `localStorage` 记录 `lockFailures` / `lockCooldownUntil`),更好的做法是把限速放到主进程 `bridge.verifyAppLock` 侧(与 settings.json 同生命周期),渲染层只做展示。

## 7. [high/bug] `src/components/BookCompose.tsx:164`

```
const parsed = parseComposeArtifact(latest)
      setResult(parsed)
      setArticle(parsed?.markdown ?? '')
      setSelectedVersion(latest?.id ?? scoped[0]?.id ?? '')
      setDirty(false)
```

`loadCompose()` 无条件覆盖编辑器内容并清空 `dirty`，会静默丢失用户未保存的手工修改。该函数会在多个异步场景被触发：`composeTick`（`onContentCurrent` 外部内容变更事件）、AI job 完成回调 `apply(job, true)`、以及 `compose()` / `saveArticle()` 之后。若用户正在 textarea 中编辑（`dirty === true`）时后台 compose 任务完成并推送事件，编辑内容会被直接丢弃且无任何提示。建议在覆盖前判断 `dirty`（或 `editing`），例如保留本地草稿、只刷新 history，或用 `confirmDialog` 询问后再覆盖。

## 8. [high/bug] `src/components/BookCompose.tsx:309`

```
const offCompose = bridge.onBookComposeProgress((event) => {
      setComposeProgress(event)
    })
    return () => {
      offPartial()
      offProgress()
      offDone()
      offCompose()
    }
```

缺少整本排版的进度/结果监听：本组件只订阅了 notes、generation、compose 事件，没有订阅已存在的 `bridge.onBookFormatProgress` / `bridge.onBookFormatDone`。后果是：1) `formatting` 只在 `formatBook()` 开始时置 true、只在 `cancelFormat()` 置 false，排版自然完成后 UI 会永久停在「整本排版中…」并一直禁用按钮，必须重挂载才恢复；2) `formatProgress` 永远停在初始的「正在准备排版 / 0/0」，进度条不动；3) `setFormatResult` 在全文件只被调用过一次（置 null），因此下面 `formatResult && !formatResult.cancelled`、`formatResult?.failed.length` 等汇总与「查看排版失败章节」分支全部是死代码，排版失败章节对用户完全不可见。建议在同一个 effect 内补齐两个订阅（按 `event.bookId` 过滤）并在 cleanup 中解绑。

## 9. [high/bug] `src/components/BookTrashDialog.tsx:93`

```
message: `${t('彻底删除')} ${books.length} ${t('本书及其章节、笔记？删除后无法恢复。')}`,
```

**确认文案里的数量是点击时的快照，而 `emptyBookTrash()` 清空整张表**（高，数据丢失风险）

本对话框只在 `open` 变化时拉取一次列表，列表本身不会自动刷新；`emptyBookTrash()` 在主进程执行的是 `DELETE FROM book_trash`（electron/db-books.ts:1220），删除的是「当前表里的全部行」而不是用户看到的这 N 本。

因此在对话框打开期间，如果其他入口（另一窗口、导入流程、后台 prune 之后重新入栈等）又有新书进入回收站，确认框显示「彻底删除 N 本书」，实际会永久删除超过 N 本（含章节与笔记，且不可恢复）。建议：确认通过后先重新 `listTrashedBooks()` 校验条目集合是否仍与快照一致（不一致则刷新列表并要求用户再次确认），或改为按选中的 id 列表逐个 purge。

## 10. [high/bug] `src/components/ChatPanel.tsx:133`

```
const session = sessionRef.current
```

session 守卫存在竞态：`finally` 里的 `setBusy(false)`（`regenerateLast` 同样如此）不受 `session === sessionRef.current` 保护。若在流式回答期间章节/refreshTick 变化使 sessionRef 递增，随后用户对新章节发起提问（busy=true），此时旧请求落地执行 `finally` 就会把新请求的 busy 置为 false —— 输入框/按钮提前解禁，可同时挂两个请求，且 `ask` 依赖闭包里的 `busy` 做互斥判断，重复扣费与状态错乱都会发生。另外 `regenerateLast` 里 `if (session !== sessionRef.current) return` 之后的 `finally` 仍会再次 `setBusy(false)`，同样问题。建议：让 session 失效的路径（加载 effect、`switchMode`）显式 `setBusy(false)`，并把 `finally` 改成 `if (session === sessionRef.current) { setStreamingAnswer(''); setBusy(false) }`。同时提示：`askChapterStream` 无取消接口，切章节/切模式后旧请求仍在消耗 token，至少应在 UI 上给出“该轮已被丢弃”的提示，而不是静默丢掉答案。

## 11. [high/bug] `src/components/ConfirmDialog.tsx:69`

```
setPending({ request, resolve: () => undefined, optionResolve: resolve })
```

**并发请求会吞掉前一个 Promise（潜在 UI 卡死）**：两个注册函数都是直接 `setPending({...})` 覆盖。若已有弹窗未关闭又有第二处调用（本仓 20+ 处 `await confirmDialog(...)`，如 `SettingsDialog`、`useFormatPanel`、`ContentView` 都可能在同一时刻触发），第一个 `resolve` 永远不会被调用：调用方 `await` 悬挂，若其外层有 `setLoading(true)`/`try…finally` 之类的保护，界面会永久停在加载态。

建议：在覆盖前先以 `false` 结束旧的 pending（`pendingRef.current?.optionResolve?.(...)` / `resolve(false)`），或维护一个请求队列串行展示。

## 12. [high/bug] `src/components/ContentView.tsx:125`

```
setSelectedId((current) => {
            if (current && result.items.some((item) => item.id === current)) return current
            if (initialItemId && result.items.some((item) => item.id === initialItemId)) return initialItemId
            return result.items[0]?.id ?? ''
          })
```

**Bug：`initialItemId` 对应的条目会被无声抢走选中态**

下面的 `initialItemId` effect 会通过 `getContent` 把目标条目 prepend 到 `items` 里，但它不一定出现在 `listContentPage` 返回的这一页（可能属于别的页码，或被 status/kind/bookId 过滤掉）。此时本回调中：
- `result.items.some(item => item.id === current)` 为 false（current 是 initialItemId，不在这一页）
- `result.items.some(item => item.id === initialItemId)` 同样为 false
- 于是回落到 `result.items[0]?.id`，把用户/外部跳转指定的目标条目取消选中。

表现为：从通知、搜索结果或别的页面点进某条生成内容，界面展示的却是列表第一条，用户编辑上下文丢失。建议保留“已存在于 items 中的当前选中项”，例如把判断改为基于 `items` 合并后的集合，或在此处显式 `if (current === initialItemId) return current`。

## 13. [high/other] `src/components/FeynmanPanel.tsx:41`

```
const parsed = JSON.parse(artifact.content) as { explanation?: string; result?: FeynmanResult }
          if (typeof parsed.explanation === 'string') setExplanation(parsed.explanation)
          if (parsed.result) setResult(parsed.result)
```

**回灌会覆盖用户正在输入的内容，且缺少结构校验**：`getLabArtifact` 是异步的，用户在等待期间就能在 textarea 里打字（此时 `disabled` 只受 `chapter`/`busy` 控制），请求回来后这里无条件 `setExplanation(parsed.explanation)` 会把这段未保存的输入直接抹掉。建议仅在用户尚未编辑（可与 `artifactId`/脏标记对比）时才回灌。另外 `parsed` 完全没做运行时校验：若 `parsed.result` 是 `{}` 这类缺字段的对象，渲染层 `result.covered.length` / `result.missing.map` 会直接抛错使整个面板崩溃；`JSON.parse('null')` 也会让 `parsed.explanation` 抛 TypeError。

## 14. [high/other] `src/components/FeynmanPanel.tsx:160`

```
onClick={() => {
            setExplanation('')
            setResult(null)
            setSaved(false)
            setArtifactId(null)
          }}
```

**「清空」会产生孤儿 artifact 并造成内容错乱**：这里把 `artifactId` 置为 null 但保留了 `hydrated === true`，于是 350ms 后自动保存 effect 会走 `saveLabArtifact` **新建一条空内容记录**（见另一条评论），而旧的那条 artifact 仍留在内容库里。结果是同一章节出现两条 feynman 记录，下次 hydration（`getLabArtifact` 取哪条不确定）可能又读回旧内容，用户感知为「清不干净 / 内容被吞」。同时清空属于破坏性操作，没有任何二次确认。建议：要么保留 `artifactId` 并把已有记录更新为空内容，要么在清空后置 `hydrated=false`（并加确认提示），避免凭空新建空记录。

## 15. [high/bug] `src/components/FormatPanel.tsx:71`

```
useEffect(() => {
    // 正在拖动时不要用外部（较旧的）style 覆盖本地草稿。
    if (styleTimer.current !== null) return
    setDraft(style)
    draftRef.current = style
  }, [style])
```

**外部 style 变更被丢弃，导致草稿长期陈旧**：这里只要存在未提交的防抖 timer 就直接 `return`，而 timer 触发后只会把 `next` 提交给父组件，不会再回来同步 `draft`/`draftRef`。于是下面两类更新会永久丢失同步：
1) 防抖窗口内切书（`useReaderStyle` 重载了该书的 style）或格式化完成后 `setStyle(result.style)`；
2) 下一次拖动滑杆时，`draftRef.current` 仍是那份旧快照，会把旧值连同新值一起写回，覆盖掉外部刚生效的样式（用户设置被无声改回）。
建议：不要在拖动态直接跳过，而是把外部 style 合并进草稿（保留正在拖动的那一项），并在 timer 触发后重新对齐，例如：
```ts
useEffect(() => {
  setDraft(prev => {
    const keep = styleTimer.current !== null ? pendingKeys.current : [] // 正在改动的字段
    const next = { ...style }
    for (const k of keep) (next as any)[k] = (prev as any)[k]
    draftRef.current = next
    return next
  })
}, [style])
```

## 16. [high/bug] `src/components/FormatPanel.tsx:88`

```
function previewStyle(patch: Partial<ReaderStyle>): void {
    const next = { ...draftRef.current, ...patch }
    draftRef.current = next
    setDraft(next)
    if (styleTimer.current !== null) window.clearTimeout(styleTimer.current)
    styleTimer.current = window.setTimeout(() => {
      styleTimer.current = null
      onStyleChangeRef.current(next)
    }, 120)
  }
```

**把整份快照当作 patch 提交，会覆盖并发修改（状态丢失）**：`onStyleChangeRef.current(next)` 传的是完整 `draft` 快照，而父组件 `updateReaderStyle` 是 `{ ...current, ...patch }`。因此快照里所有字段都会被显式写回，任何在 120ms 防抖窗口内由其它控件做出的修改都会被回滚，典型场景：
- 拖动字号后立刻点「衬线/黑体」或勾选「首行缩进」→ 防抖提交时携带旧的 `fontFamily`/`indent`，用户的选择被吞掉；
- 切书/格式化回调更新了 style 后，`draftRef` 仍是上一本书的值，下一次 flush 会把旧书的字号、行距写进新书（跨书数据串写）。
建议只提交「真正改动过的键」，并在 flush 后清空：
```ts
const pendingPatch = useRef<Partial<ReaderStyle>>({})
function previewStyle(patch: Partial<ReaderStyle>): void {
  const next = { ...draftRef.current, ...patch }
  draftRef.current = next
  setDraft(next)
  pendingPatch.current = { ...pendingPatch.current, ...patch }
  if (styleTimer.current !== null) window.clearTimeout(styleTimer.current)
  styleTimer.current = window.setTimeout(flushStyle, 120)
}
function flushStyle(): void {
  if (styleTimer.current !== null) { window.clearTimeout(styleTimer.current); styleTimer.current = null }
  const patch = pendingPatch.current
  pendingPatch.current = {}
  if (Object.keys(patch).length) onStyleChangeRef.current(patch)
}
```
（`flushStyle` 与卸载 cleanup 同样应改为提交 `pendingPatch.current`，而不是整份 `draftRef.current`。）另外字号/行距等 6 个滑杆最终都会各自触发一次 `setReaderStyle` + 250ms 落盘调度，配合上面的 diff 提交也能减少无意义的持久化写入。

## 17. [high/bug] `src/components/ImportDialog.tsx:131`

```
const startPage = ocrStart.trim() ? Number(ocrStart) : 0
    const endPage = ocrEnd.trim() ? Number(ocrEnd) : 0
    if (
      (startPage && (!Number.isFinite(startPage) || startPage < 1)) ||
      (endPage && (!Number.isFinite(endPage) || endPage < 1)) ||
      (startPage > 0 && endPage > 0 && startPage > endPage)
    ) {
```

OCR 页码校验存在短路缺陷：`startPage && (...)` 在 `startPage` 为 `NaN` 或 `0` 时都是 falsy，非法输入会直接绕过校验；随后 `startPage > 0 || endPage > 0` 同样为 false，于是传给 `bridge.importScannedPdf(undefined)`，**用户输入的页码范围被静默丢弃并按整本书跑 OCR**（本文件文案明确写了「单次最多 300 页」），会造成意外的耗时与 OCR/token 成本。同时 `1.5`、`0` 这类值也不会被拦截。建议用 `Number.isInteger` + 显式区分「留空」与「非法」：

## 18. [high/other] `src/components/LabChat.tsx:75`

```
function clearChat(): void {
    setTurns([])
    setInput('')
```

`clearChat` 既不受 `busy` 约束，也不会终止在途请求：流式回答期间点“新对话”，`setArtifactId(null)` + `setTurns([])` 会被随后 `ask` 里的 `setTurns(finalTurns)` / `saveTurns` 覆盖，结果是旧对话被重新写回并新建一条重复 artifact。另外这个函数里没有任何地方让 `sessionRef` 自增，无法配合上一个问题的守卫。建议 `if (busy) void bridge.cancelLab()` 并递增会话标识。

## 19. [high/other] `src/components/LabChat.tsx:125`

```
const answer = await bridge.labChatStream(request(text), history, (delta) => setStreamingAnswer(delta))
      const finalTurns: Turn[] = [
        ...turns,
        { role: 'user', content: text },
        { role: 'assistant', content: answer.answer },
      ]
      setTurns(finalTurns)
      saveTurns(finalTurns)
```

`finalTurns` 由发起请求时捕获的 `turns` 闭包重建，await 期间发生的任何状态变化（`clearChat`、reload effect 写入的历史、scope 切换）都会被这一行整体覆盖回退——例如用户点“新对话”清空后，答案返回又会把旧对话整段贴回来，并因 `artifactId` 已被置 null 而另存一份重复 artifact。同时这里没有 ChatPanel 里那种 session 守卫：组件卸载/切章节后流仍在返回，`setStreamingAnswer` 与 `saveTurns` 会写到**新的 scope**。

建议引入 `sessionRef`/`turnsRef`，返回后先校验会话未变更，再基于最新 turns 追加 assistant 消息。

## 20. [high/bug] `src/components/LabDuplicateCards.tsx:45`

```
useEffect(() => {
    if (!hydrated) return
    void bridge
      .saveLabArtifact({
        tool: 'lab-dedupe',
        scope: 'latest',
        title: t('卡片去重'),
        content: JSON.stringify({ pairs, done }),
      })
      .catch(() => undefined)
  }, [hydrated, pairs, done])
```

保存副作用有两个数据一致性风险：1) 只要 `hydrated` 变为 true 就会写入，若恢复阶段解析失败（`catch` 中静默忽略旧格式）或 `pairs` 解析出空数组，此处会立刻用 `{ pairs: [], done: 0 }` 覆盖掉用户此前保存的去重队列与合并计数，属于可感知的状态丢失；2) `.catch(() => undefined)` 把写盘失败完全吞掉，用户以为进度已保存，重启后 `done` 与剩余配对全丢，而 SQLite 里的合并已经生效（计数与真实数据不一致）。建议仅在内容确有变化时写入，并把保存失败暴露成非阻断提示。另外 `'lab-dedupe'` 在本文件出现两次（读取与保存），建议提取为常量，避免拼写不一致导致读不到自己的 artifact。

## 21. [high/bug] `src/components/LabDuplicateCards.tsx:79`

```
await bridge.mergeNotes(pair.keepId, pair.mergeId)
      setPairs((current) => current.filter((_, itemIndex) => itemIndex !== index))
```

`merge(index)` 用点击时捕获的下标在异步完成后做位置删除，存在错删/漏删：`merging` 只记录单个下标，`disabled={merging === index}` 并不能阻止用户在不同卡片上并发触发多次合并（第 0 项、第 1 项同时在飞）。第一次合并把下标 0 移除后，列表整体前移，第二次 `filter(itemIndex !== 1)` 删掉的是原本的下标 2，真正已被合并的那条仍留在列表里——用户再次点击就会对已删除的 `mergeId` 调用 `mergeNotes`，主进程 `getNote` 返回空后在 `keep.bookId` 处抛错，UI 与 SQLite 状态彻底不一致。建议按配对身份删除，并顺带清理所有引用了被删除 noteId 的残留配对。

## 22. [high/bug] `src/components/LabMergeConcepts.tsx:70`

```
useEffect(() => {
    void load()
  }, [])
```

初始化竞态：本 effect 与上方读取已保存 artifact 的 effect 在挂载时并发执行，两者的完成顺序不确定。
- 若 `suggestConceptMerges()` 先返回，随后 `setGroups(parsed.groups)` 会用旧数据覆盖刚分析出的新结果，用户看到过期列表；
- 若先 hydrate、`load()` 后返回，则新分析结果会连同 `names` 一起被下方的保存 effect 写回 `lab-merge` artifact，把用户未确认的历史合并建议覆盖掉。
另外 `load()` 没有任何 cancelled/卸载保护，组件卸载后仍会 `setGroups/setNames/setLoading`。

建议：只在 `hydrated === true` 之后再触发首次分析，并用 ref 保证只跑一次；`load` 内部对取消做保护。

同时 `useEffect` 依赖数组省略了 `load`，与 React Hooks 规则/exhaustive-deps 不符，应通过 `useCallback` + 依赖或上面的 hydrated 门控来表达。

## 23. [high/bug] `src/components/LabMergeConcepts.tsx:129`

```
<button type="button" className="primary-button small" onClick={() => void merge(index)} disabled={merging === index}>
```

并发合并不安全：`disabled={merging === index}` 只禁用当前正在合并的卡片，其余卡片仍可点击。`merge` 是异步的，多次点击会在 `await bridge.mergeNoteTags(...)` 期间对同一个 `groups` 快照分别执行 `filter(下标)`，从而删除错误的分组（与上面的下标错位问题叠加），并且 `setDone(changed)` 会被后完成者覆盖，界面显示的“已更新 N 条”与实际入库结果不一致。建议：`disabled={merging !== null || loading}`（全局串行），或在 `merge` 开头判断 `if (merging !== null) return`。

## 24. [high/bug] `src/components/LabQuiz.tsx:118`

```
setAnswers({})
    setChecks({})
    setRevealed(new Set())
    setArtifactId(null)
    setSelectedHistoryId('')
    try {
      setQuiz(await bridge.generateQuiz(chapterId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
```

**数据丢失风险（高）**：在真正拿到新题目之前就把用户的作答、批改结果、已关联的 artifact id 全部清空了。一旦 `bridge.generateQuiz` 失败（AI 超时、额度用尽、章节内容缺失等），`quiz` 仍是旧的一组题目，但 `answers/checks` 已被清空、`artifactId` 已置空——旧作答既从内存丢失，又因为自动保存 effect 看到 `artifactId === null && quiz !== null`，会在 350ms 后以「新 artifact」的形式写回一条空答案副本，原始 artifact 里的作答在 UI 上再也回不来（历史里虽然还在，但用户感知为丢失）。应等 `generateQuiz` 成功后再重置这些状态。

## 25. [high/bug] `src/components/LabQuiz.tsx:124`

```
setQuiz(await bridge.generateQuiz(chapterId))
```

**异步竞态**：`generate()` 期间用户可以切换章节（`chapterId` 变化）或点历史题目重新载入，await 回来后仍会无条件 `setQuiz`。后果是：为 A 章生成的题目被塞进当前状态，随后自动保存 effect 会以「当前 `artifactId`/`chapterId`」把它写库——即覆盖上一个章节的 artifact 内容，或把 A 章题目存到 B 章 scope 下，属于跨章节数据污染。`check()`、题目载入同理。建议在异步请求前记录 `chapterId`/请求序号，await 后比对不一致就丢弃结果。

## 26. [high/bug] `src/components/LabRelationGraph.tsx:84`

```
const ROLE_LABEL: Record<RelationNode['role'], string> = {
  detective: t('侦探'),
```

i18n 缺陷：`ROLE_LABEL` / `NODE_LABEL` / `EDGE_KIND_LABEL` 在模块加载时就调用了 `t()`，而 `src/lib/i18n.ts` 的 `t()` 依赖模块级 `locale` 变量。用户在运行时通过 `setLocale()` 切换语言后，本组件虽然因 `useLocale()` 重渲染，但这三张表仍是首次 import 时的语言，界面出现中英混排。同时因为表里已存了“翻译后”的字符串，渲染处又包了一层 `t()`（`t(ROLE_LABEL[role])`、`t(NODE_LABEL[original.kind])`、`t(EDGE_KIND_LABEL[...])`），等于对译文二次查表，属于双重翻译。
建议：表内只保留中文原文 key，一律在渲染时调用 `t()`。

## 27. [high/bug] `src/components/LabRelationGraph.tsx:378`

```
const ids = new Set(graph.nodes.map((node) => node.id))
    const simLinks: SimLink[] = graph.edges
      .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
      .map((edge) => ({ source: edge.source, target: edge.target, edge }))
```

d3-force 会原地改写 link 对象：`forceLink.initialize()` 把 `link.source`/`link.target` 从字符串 id 替换成节点对象引用。这里 `simLinks` 在 7 次 attempt 循环之外只构造一次并被复用，因此从第 2 次 attempt 起 `typeof link.source === "object"` 已成立，link 力仍绑定到 **第 1 次 attempt 的节点对象** 上，当前 attempt 的 `attemptNodes` 完全收不到 link 约束。结果是“跑 7 版取最优”实际上只有 attempt 0 是正常布局，其余几版是无约束的退化布局，打分选优形同虚设（还白花了 6 倍算力）。
建议：把 `simLinks` 的构造移进 `for (let attempt = ...)` 循环内部，每轮用全新对象。

## 28. [high/bug] `src/components/LabReport.tsx:122`

```
setResult(next)
      setStoredRequest(request)
```

异步竞态：`run()` 在 `await bridge.getSettings()`、`confirmDialog()` 和模型请求期间，props（bookId/chapterId/bookIds）可能已经变化并触发了上面的 useEffect（result 已被重置为该 scope 的产物）。请求返回后仍无条件 `setResult(next)`，会把「上一个书/章节」的报告渲染到当前 scope 下，`setSelectedId` 也会把用户带到另一条历史记录上；随后点击“存为笔记”就会把错书的内容写进当前书。此外切换 scope 时并未取消在途请求（白烧钱），useEffect 清理也没重置 `busy`。建议用 `useRef` 记录当前 scopeKey（或自增 runId），在每个 await 之后校验 `if (runScopeKey !== scopeKeyRef.current) return` 再落状态，并在 effect 清理里调用 `bridge.cancelLab()`。

## 29. [high/bug] `src/components/LabView.tsx:31`

```
const [visited, setVisited] = useState<Set<LabToolId>>(() => new Set(['library-research']))
```

**Bug（高）：`visited` 初始值未包含 `initialToolId`，会导致工具内容区完全空白。**

`.lab-tool-pane { display: none }`，只有带 `is-active`（即 `id === toolId`）的 pane 才显示。但 `toolId` 初始化为 `initialToolId`，而 `visited` 永远硬编码为 `['library-research']`。而 `src/App.tsx:934` 会以 `setLabTool('weekly-review')` 进入 Lab，且 `src/App.tsx:1288` 用 `key={labTool}` 强制重挂载 LabView —— 此时 `toolId === 'weekly-review'`，`visited` 里只有 `library-research`，`[...visited].map` 生成的所有 pane 都不满足 `id === toolId`，页面只渲染出一个不可见的 pane，用户看到的是空白工作区（标题栏却显示“每周复盘”）。

建议初始就把当前工具放进 visited，并加一层兜底同步：
```tsx
const [visited, setVisited] = useState<Set<LabToolId>>(() => new Set<LabToolId>([initialToolId ?? 'library-research']))

useEffect(() => {
  setVisited((current) => (current.has(toolId) ? current : new Set(current).add(toolId)))
}, [toolId])
```

## 30. [high/bug] `src/components/ListenPanel.tsx:350`

```
if (!ttsStatus?.qwen.configured) {
      setError(t('千问 TTS 还没有配置，请到设置里填写 Key（或先配置阿里云百炼主 Key）。'))
      return
    }
```

**功能性缺陷：macOS 系统语音的播放入口被误封。** 组件里 `configured = qwenConfigured || systemAvailable`，播放按钮仅在 `!configured` 时禁用，`synthesizeSegment()` 也显式支持 `ttsStatus.system.available` 兜底，引擎栏还承诺“使用 macOS 内置语音，完全在本机合成”。但 `toggle()` 这里只放行 `qwen.configured`，导致用户只有系统语音可用时点“播放”直接报“千问 TTS 还没有配置”，整条系统语音链路不可用。建议改为 `if (!configured)`，并让文案按实际可用引擎区分；`generateFullAudio()` 若确实只支持千问，也应保留但注释说明原因。

## 31. [high/bug] `src/components/Markdown.tsx:72`

```
if (href?.startsWith('#wiki:')) {
          const title = decodeURIComponent(href.slice('#wiki:'.length))
```

`decodeURIComponent` 对用户可控文本会抛 `URIError`（如笔记里出现 `[x](#wiki:%zz)`、`[x](#100%)` 这类非法百分号转义，或导入的网页正文里带的锚点链接）。这里没有 `urlTransform` 兜底，react-markdown 也不会规范化 href，一旦抛出就是在 render 阶段崩溃，而项目只有 app 级 `ErrorBoundary`（src/main.tsx），结果是整篇笔记/编辑视图被替换成错误页，用户未保存的编辑内容可能丢失。建议统一走一个「安全解码」helper：解码失败时原样返回字符串。同时这里 `'#wiki:'` 字面量与其长度切片重复出现，建议提取为 `const WIKI_LINK_PREFIX = '#wiki:'` 常量，避免两处不一致。

## 32. [high/bug] `src/components/Markdown.tsx:86`

```
const id = decodeURIComponent(href.slice(1))
```

同上：`decodeURIComponent(href.slice(1))` 同样可能被非法转义（`#%zz`）炸出 `URIError` 导致整篇渲染崩溃，需要 try/catch 兜底；另外当 `getElementById` 找不到目标时（当前实现必然找不到，见下一条）应给出反馈而不是静默失败。

## 33. [high/bug] `src/components/NoteCard.tsx:170`

```
if (busyRef.current) {
      if (close) closeAfterRef.current = true
      return
    }
```

忙时直接丢弃后续保存请求，会静默丢失用户输入。典型路径：点击“完成”触发 persist(true)（await 在途）→ 用户继续在 textarea 输入 → 防抖定时器到点调用 persist(false) → 因为 busyRef 为 true 直接 return，且没有任何补偿记录；随后上一次保存完成，`setEditing(false)` 关闭编辑器，记录草稿的 useEffect 又因 `editing === false` 把 `latestPatchRef.current` 置空，最后这段输入既没落盘也不会被卸载兜底保存。建议：busy 时设置 pending 标记（如 `pendingRef.current = true`），在当前保存的 finally 里若有 pending 则立即重跑一次 persist，而不是直接丢弃。

## 34. [high/bug] `src/components/NoteCard.tsx:226`

```
if (startedEmpty && note.author === 'user') {
      setEditing(false)
      setPreviewOpen(false)
      void onDelete(note.id)
      return
    }
```

取消新建空笔记时先 onDelete，再让组件卸载，但卸载兜底的 effect（`latestPatchRef` 那段）仍会对这条已删除的笔记发一次 onUpdate，把用户刚刚“取消”的草稿写回；而且该调用用 `.catch(() => undefined)` 吞掉了错误，最终表现为“点了取消内容却回来了/已删除笔记被重新写入”。建议这里（以及非空取消分支）显式 `latestPatchRef.current = null`，再调用 onDelete；同时 `void onDelete(...)` 未处理 rejection，失败时用户以为已删除。

## 35. [high/bug] `src/components/NotesPanel.tsx:376`

```
async function addNote(): Promise<void> {
    if (!chapter) return
    await onCreate({
      bookId: chapter.bookId,
      chapterId: chapter.id,
      kind: 'thought',
      content: '',
    })
  }
```

**异步函数缺少错误处理：`void addNote()` 会产生未捕获 rejection**

`onCreate` 返回 Promise（写 SQLite），这里既不 try/catch，也不校验返回值。两处调用点都是 `void addNote()`，一旦持久化失败（磁盘满、库锁、IPC 异常），异常会变成 unhandled rejection：用户点了“自己写一条/添加笔记”后界面无任何反应，也没有错误提示，属于编辑器里最容易造成“用户以为已创建”的静默丢失路径。对照本文件 `copyDraft`/`exportDraft`/`compareWithModel` 均有 try/catch + 可见错误，此处应对齐。

## 36. [high/bug] `src/components/OnboardingDialog.tsx:43`

```
export const SAMPLE_BOOK = {
  title: t('示例：把注意力带回来'),
  author: t('页边示例'),
```

`SAMPLE_BOOK` 在模块顶层求值，`t()` 只会按「模块首次加载时的 locale」翻译一次，之后语言切换不会重算（组件里调用 `useLocale()` 触发的重渲染对这个模块常量没有任何作用）。更严重的是这个 title 同时被当作数据身份键使用：`src/App.tsx:157/308` 用 `books.find(item => item.title === SAMPLE_BOOK.title)` 判断示例书是否存在。en.json 里已存在 `"示例：把注意力带回来": "Sample: Bring your attention back"`，因此：① 中文下导入的示例书标题是中文，切到英文并重启后 `SAMPLE_BOOK.title` 变成英文，匹配失败 → `hasSample` 为 false，引导里的「导入并打开示例书」会再次向 SQLite 导入一本重复的示例书；② 反向切换同理。建议把「持久化数据」与「显示文案」解耦：SAMPLE_BOOK 里保存固定的中文原始标题（或额外导出 `SAMPLE_TITLE_KEY` 作为匹配用常量/标记字段），仅在渲染时 `t()` 翻译；否则语言会成为数据主键的一部分，带来重复导入与本地库脏数据。

## 37. [high/bug] `src/components/PdfOriginalView.tsx:107`

```
let cancelled = false
    setSelectedId(null)
    setDraft(null)
```

此处在 effect 顶部无条件 `setSelectedId(null)`，与依赖 `[bookId, page]` 会在同一次渲染批次后执行，产生两个后果：
1）「标注列表」点击某条目时 `setPage(item.page)` 与 `setSelectedId(item.id)` 一起提交，page 变化触发本 effect，把刚设置的 selectedId 立即清空，编辑面板根本不会打开（跨页选择功能实际失效）；
2）翻页时若用户正在编辑备注且未点「保存」，选择被清空、编辑面板消失，用户输入静默丢失（本地数据丢失风险）。

## 38. [high/bug] `src/components/PdfOriginalView.tsx:304`

```
onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' && page > 1) {
```

键盘快捷键绑在对话框容器上，事件会从 focus 在 `<textarea>`（标注备注）或 `<input type="number">`（页码）里的目标冒泡上来，导致：1）在备注框输入「-」「+」「=」会意外触发缩放；2）在备注框/页码框里用左右方向键移动光标时会意外翻页；3）`event.preventDefault()` 还会破坏文本编辑器的原生光标行为。必须排除表单控件内的按键。

## 39. [high/bug] `src/components/PublishDialog.tsx:67`

```
useEffect(() => {
    if (!open || !includeCover) return
    let cancelled = false
```

**封面状态残留：可能把上一本书的封面导出进发布包（数据正确性问题）**

`cover` 这个 state 一旦生成就永远不会被清空：
1. 打开/切换文章的 reset effect 里没有 `setCover('')`；
2. 本 effect 依赖 `displayTitle / description / book.title / date / coverStyle` 变化时也不会先清空旧值；
3. `renderPublishCover` 抛错时只 `setCoverError(...)`，`cover` 仍是旧封面。

后果：切换到另一本书（或改标题）后，80ms 防抖 + 动态 import 期间 `cover` 仍是上一篇的图；此时“导出发布包”按钮并未禁用（只受 `busy || !markdown.trim()` 控制），`buildPublishPackage` 收到非空 `coverDataUrl` 就不会触发 `publish-package.ts` 里的“封面还没有生成完成”保护，于是把**另一本书的封面**打包成 `cover.png` 并写进 `og:image`。预览区同理：因为渲染分支优先判断 `cover`，即使生成失败用户看到的仍是旧封面，只有下方 alert 显示失败信息。

建议：在 reset effect 中 `setCover('')`，并在每次重新生成前置空/引入 generation token（例如 `coverFor` state 记录生成时对应的 title+style+date 指纹），导出前校验指纹与当前输入一致，不一致时禁用按钮或等待生成完成。

## 40. [high/bug] `src/components/Reader.tsx:454`

```
const result = await bridge.understandChapterImage(chapter.id, targets[index]!)
        if (result.html) setLocalHtml(result.html)
```

这里以及 `runCodeAssist`（explain/fix 分支）、`pendingFix.onApply`、`saveBody` 的“撤销”回调，都是长耗时异步任务，完成后无条件 `setLocalHtml(...)`。而 `useEffect` 只会在 `chapter?.id / chapter?.formattedHtml` 变化时把 `localHtml` 重置为 null，无法阻止稍后返回的旧章节结果覆盖新章节的渲染源，用户切章后会看到上一章的正文（或撤销掉错误章节的内容）。建议在发起异步任务前记录 chapterId，回调里比对当前章节 id（可用 `chapterRef` 保存最新值）后再写入状态。

## 41. [high/bug] `src/components/Reader.tsx:881`

```
const result = await bridge.saveChapterContent(chapter.id, contentRef.current.innerHTML)
```

saveBody 直接把 `contentRef.current.innerHTML` 当作正文保存，但这个 DOM 子树在 `enhanceCodeBlocks`/`enhanceImages` 执行时已经被注入了运行时 UI 节点（`.code-block` 包裹层、`code-block-head` 里的“检查/修复/理解/复制”按钮、图片说明节点等，且按钮文案来自当前 locale）。进入编辑模式只会停止 MutationObserver（`if (!root || editing) return`），已有增强结构仍留在 DOM 里，于是这些生成物会被持久化进 SQLite 的章节正文，导致：1) 用户数据被污染、跨语言环境出现“英文/中文按钮残留”；2) 保存后 `pre.closest('.code-block')` 命中，折叠状态与按钮被固化，后续无法再随排版重算。建议保存前克隆节点并剥离所有非原始内容（或改为基于 `chapter.html` 做 diff/序列化）。

## 42. [high/security] `src/components/Reader.tsx:1339`

```
spellCheck={false}
                dangerouslySetInnerHTML={{ __html: html }}
```

`html` 来源包括导入的 EPUB / 网页抓取内容 / AI 返回的译文（`translatedHtml` 同理），全链路没有任何净化就直接 `dangerouslySetInnerHTML` 注入。`stripDuplicateTitle` 只是用 DOMParser 解析后再取 `innerHTML`，DOMParser 不会执行脚本，但也不会剥离 `<script>`、`on*=` 事件属性、`<iframe srcdoc>` 等，原样保留下来，注入到真实文档后仍会执行。本组件运行在 Electron 渲染进程且可直接调用 `bridge`（SQLite、文件读写、shell 等），一旦章节内容被构造即等于本地代码执行。建议在 electron 侧入库前或渲染前做标签/属性 allowlist 净化（剥离 script/style/on*/javascript: URL），译文 HTML 同样处理。

## 43. [high/bug] `src/components/ReadingPlanDialog.tsx:170`

```
const next = { ...plan, done: nextDone }
    const previous = plan
    setPlan(next)
    void persist(next).then((ok) => {
      if (!ok) setPlan(previous)
    })
```

**并发写导致用户操作被覆盖/丢失**：`persist()` 成功后执行 `setPlan(stored)`，用主进程返回的整份快照覆盖本地状态。连续勾选多个章节时，前一次 `persist` 的响应可能晚于后一次到达（两次 IPC 相互独立，返回顺序无保证），从而把较新的乐观状态回退成旧快照，用户的已读标记被吞掉。此外 `if (!ok) setPlan(previous)` 回滚的是本次渲染闭包里的 `plan`，会连带丢掉期间产生的其他本地修改。建议：为写操作加序号/请求队列（仅当 `seq === lastSeq` 时才用 stored 覆盖 state），失败回滚只针对被勾选的那一个 `chapterId` 做增量撤销，而不是整体覆盖。

## 44. [high/bug] `src/components/ReadingSummaryDialog.tsx:63`

```
if (!startedRef.current) {
      startedRef.current = true
      void load()
    }
```

该 effect 依赖 `load`（即 `chapterId`/`minutes`），但 `startedRef` 守卫使 `load()` 只会在首次挂载时执行一次：当父组件在不卸载弹窗的情况下改变 `chapterId` 或 `minutes` 时，cleanup 会调度 `bridge.cancelSessionSummary()` 取消掉正在进行的请求，而新的 effect 又不会重新发起生成，最终界面既没有小结也没有错误提示，只能靠用户手动点“重新生成”。建议用 ref 记录已加载的参数指纹（`${chapterId}:${minutes}`），指纹变化时重新 `load()`；或在父组件用 `key={chapterId}` 强制重挂载并去掉 `load` 依赖，避免 `startedRef` 变成半个死逻辑。

## 45. [high/bug] `src/components/Select.tsx:97`

```
useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => {
      if (searchable) searchRef.current?.focus()
      else optionRefs.current[activeIndex]?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open, activeIndex, searchable])
```

可搜索模式下的键盘导航被这个 effect 破坏：依赖里含 `activeIndex`，用户在搜索框按 ArrowDown 聚焦到选项后，只要 `moveActive`/`onMouseEnter` 改变 `activeIndex`，本 effect 会重新执行并强制把焦点抢回 `searchRef`，导致焦点永远无法停留在列表项上，后续的上下键又落回搜索框（被 `optionRefs.current[0]?.focus()` 重置为第一项）。结果是 searchable 场景（模型列表）键盘几乎不可用。建议只在打开弹层的那一刻初始化焦点（把依赖改为 `[open]`，并用 ref 记录是否已初始化），搜索态下的方向键导航改为用 `aria-activedescendant` 而不是移动 DOM 焦点。

## 46. [high/bug] `src/components/ShareDialog.tsx:105`

```
setTemplate(initialTemplate ?? (note ? preferredTemplate(note) : (notes?.length ?? 0) > 1 ? 'deck' : 'book'))
```

用户编辑丢失风险 + 依赖不完整：这个 reset effect 会在 `notes?.length` / `book?.title` 变化时**无条件覆盖** title、body、quote、source、tags，而这些是用户正在手敲的内容。典型场景：弹窗打开期间父组件后台又生成/删除了一张卡片（`notes.length` 变化）或书本元数据刷新，用户已改好的文案会被静默重置，没有任何提示也无法撤销——这正是本项目要重点防的 renderer 侧丢编辑问题。另外依赖里用了 `note`/`book`/`notes` 完整对象，却只声明派生字段（eslint react-hooks 会告警，且 note 的 content/tags 变化不会同步）。建议：以显式的草稿标识（如 `note?.id` 或父层传入的 `draftKey`）作为唯一重置触发条件，并在 `dirty` 为真时跳过重置；同时这里遗漏了 `hideSource`/`hideTags`/`preview` 的重置，换笔记后旧笔记的「隐藏出处/标签」和旧预览会残留。

## 47. [high/bug] `src/components/WebDavPanel.tsx:118`

```
if (busy) return
    const confirmed = await confirmDialog({
      title: t('从 WebDAV 恢复整库'),
```

`busy` 只在打开确认框之前检查，而 `setBusy(name)` 是在用户点「确认」之后才执行。也就是说在确认框停留期间 `busy === null`，「保存并测试」「推送到 WebDAV」以及其它快照行的按钮全部可点击。若此时用户触发了推送，随后又确认本恢复操作，就会出现「整库被远端快照覆盖 + 推送正在读取/打包本地数据 + 800ms 后 reload 中断推送」的并发场景，存在把即将被覆盖的旧数据推到远端、或推送半途而废留下不一致快照的风险（这是数据丢失向的问题）。

建议：在弹出确认框之前就占住 busy（如 `setBusy('confirm')`），并在用户取消时释放：
```ts
if (busy) return
setBusy('confirm')
const confirmed = await confirmDialog({ ... })
if (!confirmed) { setBusy(null); return }
setBusy(name)
```

## 48. [high/bug] `src/components/WeeklyReviewsView.tsx:28`

```
.catch(() => {
        if (!cancelled) setItems([])
      })
```

IPC 失败被静默吞掉，用户会看到“还没有周复盘”的假象。`weekly:list` 出错（SQLite 句柄异常、主进程崩溃、preload 未注入等）时这里只把 `items` 置空，页面随后渲染空态文案「还没有周复盘。去统计页保存一份本周复盘吧。」，等价于告诉用户数据丢了，很可能诱导他们去统计页重新保存并覆盖已有复盘（ON CONFLICT(week) DO UPDATE）。建议增加 `error` 状态并区分“加载失败”和“确实为空”两种情况，同时提供重试入口。

## 49. [high/bug] `src/components/XhsCarouselDialog.tsx:110`

```
if (loading || error || notes.length === 0) {
      setPlan(null)
      return
    }
```

`error` 被当作「数据不可用」的信号参与排版计算：任何一次动作类失败（`saveAll` / `saveCurrent` / `copyCurrent` / `runCoverageAudit` 里都会 `setError(...)`）都会连带把 `plan` 置 null，进而让第三个 effect 清空 `previews`。后果是——用户点「保存当前页」时选了不可写目录、或书很长导致 `app:save-images` 因 `images.length > 100` 抛「图片列表无效。」，整册已渲染好的预览会被全部销毁、页码归零，必须重新排版。建议区分「数据错误」与「动作错误」：动作失败用独立的 `actionError` 状态展示，不要把 `error` 放进排版 effect 的清空条件（或只在 `notesLoadError` 时清空 plan）。

## 50. [high/performance] `src/components/XhsCarouselDialog.tsx:132`

```
setPlan(next)
      if (!titleTouched && !title && next.title) setTitle(next.title)
      setIndex(0)
```

排版 effect 的依赖里含 `title`/`brand`/`supplements`，而预览 effect 依赖 `plan` 对象身份，因此：1) 用户在封面标题、署名输入框里每敲一个字符，都会 `planXhsCarousel` 全量重算并新建 plan 对象，触发整册（长书几十页 1080×1440 PNG）重新 `toDataURL`；2) 首次加载时 `setTitle(next.title)` 让本 effect 再跑一遍，plan 被重新创建，等于首屏做了两遍全量渲染；3) `setIndex(0)` 会把用户正在浏览的页码重置回第 1 页（改署名/加补漏卡时同样丢页码）。建议：把 title/brand 输入做 debounce 或仅在 blur 时提交；自动补标题用 ref 记录「已自动填充的 scope+章节」以复用上一次 plan，避免多一次重算；仅当页数变化时才校正 `index`（交给第三个 effect 的 `Math.min` 逻辑），不要无条件归零。

## 51. [high/bug] `src/stories/ListenPanel.stories.tsx:28`

```
voices: [{ id: 'longanhuan_v3.1', label: '龙安欢 v3.1', language: 'zh-CN' }],
        },
      }),
```

mock 的 `getTtsStatus` 返回值缺少 `TtsStatus` 的必填字段 `system`（见 shared/types.ts:1411-1426，`system: { available: boolean; voices: TtsVoice[] }`）。

ListenPanel 渲染阶段会无条件读取 `ttsStatus?.system.available`（ListenPanel.tsx:475）与 `ttsStatus?.system.voices`（478/482），而 `ttsStatus` 本身非空时可选链不会短路 —— 于是抛出 `Cannot read properties of undefined (reading 'available')`，该 Story 与 autodocs 预览在 `getTtsStatus` resolve 之后必然崩溃（且被 `.catch(() => undefined)` 之外的渲染路径绕过，无任何提示）。

建议补齐 `system` 字段。

## 52. [high/bug] `src/stories/api-stub.ts:14`

```
return async () => undefined
```

订阅类方法返回类型不匹配，会在 Storybook 卸载阶段抛错。`ReadingApi` 中 `onDoclingProgress` / `onAiJobUpdate` / `onGenerationDone` / `onAppNotice` 等 20+ 个 `on*` 方法的签名是同步返回取消函数 `() => void`（见 shared/types.ts:1695、1924-1942），而这里一律返回 `async () => undefined`，即返回了一个 Promise。渲染层存在两种典型用法：`useEffect(() => bridge.onAppNotice(...), [])`（src/App.tsx:537，React 会告警并且订阅永远不会被清理）与 `const offAiJob = bridge.onAiJobUpdate(...)` 然后在 cleanup 中调用 `offAiJob()`（src/hooks/useTasks.ts:248），后者会直接 `TypeError: offAiJob is not a function`，正好违背本文件“避免挂载/卸载阶段报错”的初衷。建议按属性名区分：`on` 前缀返回同步的取消函数，其余返回 Promise。

