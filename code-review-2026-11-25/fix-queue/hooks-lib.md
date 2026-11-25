# 待修清单：hooks-lib（35 条，critical 0）

## 1. [high/bug] `shared/deep-link.ts:20`

```
const segments = url.pathname.split('/').filter(Boolean)
  const bookId = decodeURIComponent(segments[0] ?? '')
  if (!bookId) return null
  let chapterId = segments[1] === 'chapter' && segments[2] ? decodeURIComponent(segments[2]) : null
```

潜在崩溃（可被外部链接触发）：`try/catch` 只包住了 `new URL(raw)`，但 `decodeURIComponent` 对非法百分号编码会抛出 `URIError`（例如 `thinread://book/%zz`、`thinread://book/a/chapter/%E4%2`）。URL 解析阶段不会拒绝这类非法编码，它会原样留在 `url.pathname` 里，于是这两行解码直接抛异常。

调用侧证据：`electron/main.ts` 在 `app.on('open-url', ...)`（第 121 行）以及冷启动解析 `process.argv`（第 40 行）处同步调用本函数，异常会冒泡到 `process.on('uncaughtException')`，而该兜底逻辑写的是 `app.quit()`——即任何人构造一个畸形 thinread:// 链接（网页一行 `<a href>` 即可）就能让应用闪退，启动参数命中时甚至无法正常启动。

建议：抽一个不会抛异常的解码helper，并在返回 null 时拒绝该链接；同时给 `tests/deep-link.test.ts` 补一条非法百分号编码不应抛异常的用例。

## 2. [high/bug] `shared/schemas.ts:158`

```
theme: z.enum(['paper', 'plain', 'warm', 'folio']),
```

**主题枚举与 `ReaderStyle` 类型漂移，会导致排版结果无法应用/无法撤销（高危）**

`shared/types.ts:108` 中 `ReaderStyle.theme` 已包含 `'night'`（`SettingsDialog.tsx` 提供该选项，`useReaderStyle.ts:34` 会读回该值），但这里漏掉了 `'night'`。由于 `satisfies z.ZodType<ReaderStyle>` 只做单向可赋值检查（窄枚举可赋给宽联合），TypeScript **不会报错**，问题只在运行时暴露：

- `electron/db.ts:673` `applyContent('source')`：排版 artifact 的 `style.theme === 'night'` 时 `formatArtifactSchema.safeParse` 失败，直接抛出“这份排版的格式异常，无法应用。”，用户拿不到已付费生成的排版结果。
- `electron/db.ts:634` `undoContentApply`：撤销快照里的 `style` 来自 `getBookStyle()`（可为 `'night'`），parse 失败后抛“撤销快照已损坏。”，等于撤销能力失效、旧正文无法恢复。

建议把主题列表抽成常量并与类型做双向校验（见下一条的 exhaustiveness 写法），确保新增主题时编译期就失败。

## 3. [high/bug] `src/hooks/useBookshelf.ts:82`

```
const [content, marks] = await Promise.all([
          bridge.getChapter(meta.id),
          bridge.listChapterMarks(meta.id),
        ])
```

并发竞态：`openChapter` 没有任何请求序号/取消保护，而调用方大量以 `void openChapter(...)` 触发（App.tsx 683/991/1005/1269、useReaderSession、useNavigation）。快速连点目录或连续翻章时，两次调用的 `await` 会交错：先发出的请求若后返回，会用旧章节覆盖 `setChapter` / `setReaderMarks`，并把 `currentChapterId / currentChapterIdx / progress` 写成旧章节的值（阅读器状态与已持久化进度错乱）。`finally { setLoadingChapter(false) }` 同样会被先完成的那次提前关掉 loading。建议用 `useRef` 维护自增 token，写入状态前校验 `token === latestRef.current`。

## 4. [high/bug] `src/hooks/useBookshelf.ts:154`

```
const helpers = actions.current
      const opened = await bridge.openBook(bookId)
      setBook(opened.book)
      setChapters(opened.chapters)
```

`refreshBook` 是全文件唯一没有错误处理的异步函数：`bridge.openBook` 走 IPC 可能 reject（文件被移动、DB 句柄异常等）。调用方 `useOrganize`/`useImportFlow` 虽然外层包了 try/catch，但 App.tsx:1500 是 `if (book) void refreshBook(book.id)`，返回值被丢弃 → 产生 unhandled rejection，用户恢复章节回收站后看不到任何提示、目录也不再刷新。请按异步规范补上 try/catch + `helpers.notify({ kind: 'error', text: messageOf(err) })`。

## 5. [high/bug] `src/hooks/useFormatPanel.ts:110`

```
if (event.chapterId !== chapterId) return
      setBusy(false)
```

**排版事件回写未做失效校验，会静默覆盖用户的“还原原文”（数据一致性风险）**

`onChapterFormatted` 回调只按 `chapterId` 过滤，不校验 `tokenRef` 代次。主进程 `chapters:resetFormat`（electron/ipc.ts:1519）只做 `rememberChapterHtml` + `resetChapterFormat`，并不会取消仍在跑的 `ai-format:<chapterId>`。因此存在如下时序：
1. 用户点“排版”，后台任务开始；
2. 用户点“还原原文”，`resetChapterFormat` 把 `tokenRef` 自增并写 `formattedHtml: null`；
3. 稍后 `chapter:formatted` 到达，本回调仍会执行，把 AI 排版结果重新写回 `formattedHtml`，并弹出“已完成排版 + 撤销”。

结果是用户的还原被静默撤销，且 `resetChapterFormat` 里 `rememberChapterHtml` 保存的快照也被这次覆盖弄乱。建议：事件回调同样比对失效标记（例如记录 `resetEpochRef`/在 token 变更后丢弃旧事件），或在还原前调用取消排版任务的 IPC。

```suggestion
      if (event.chapterId !== chapterId) return
      // 还原/切章后到达的旧排版事件必须丢弃，否则会覆盖 formattedHtml
      if (tokenRef.current !== appliedTokenRef.current) return
      setBusy(false)
```
（`appliedTokenRef` 需在 `formatCurrentChapter` 启动任务时记录、在 `resetChapterFormat`/`resetFormatState` 中推进）

## 6. [high/bug] `src/hooks/useGeneration.ts:169`

```
const cancelGeneration = useCallback(async () => {
    if (chapterId) await bridge.cancelGeneration({ chapterId })
    setGenerating(false)
    setPartial(null)
  }, [chapterId])
```

缺少错误处理：若 `bridge.cancelGeneration` IPC reject，`setGenerating(false)` / `setPartial(null)` 永远执行不到，界面会卡在“生成中”且无法再次点击取消；同时 App.tsx:1166 是 `onCancel={cancelGeneration}` 直接作为 onClick 传入，返回的 Promise 被丢弃会产生 unhandled rejection。建议 try/catch/finally 包裹并在失败时写入可读错误。

## 7. [high/bug] `src/hooks/useNoteActions.ts:74`

```
const weekly = /每周复盘|Weekly review/i.test(title)
      if (weekly) {
        await bridge.saveWeeklyReview({ week: isoWeekLabel(), title, content: markdown })
      }
```

**数据覆盖风险（高）**：仅凭标题正则 `/每周复盘|Weekly review/i` 判定为周复盘，而 `electron/db-reading.ts` 的 `saveWeeklyReview` 是 `ON CONFLICT(week) DO UPDATE`——也就是说任何一次标题里含“每周复盘”的实验报告保存，都会**静默覆盖**本周已有的复盘记录（无提示、无确认、无回滚）。另外 `isoWeekLabel()` 取的是“保存动作发生当下”的 ISO 周，跨周补写上周复盘时会写到错误的周次。其次，`saveWeeklyReview` 与后面的 `bridge.createNote` 是两次独立写入，若 `createNote` 失败，复盘已被覆盖但用户看到报错，形成半提交状态。建议：显式传入 `week` 或由调用方标记 `isWeekly`，覆盖前先读旧值并在 toast 里给出“已覆盖本周复盘/可撤销”，两步写入失败时给出明确提示。

## 8. [high/bug] `src/hooks/useNoteActions.ts:138`

```
.then((restored) => {
                if (!restored) throw new Error(t('笔记所在的书或章节已经不存在，无法恢复。'))
                if (book) return refreshNotes(book.id, chapter?.id ?? null)
                return undefined
              })
```

**撤销回调闭包过期（high）**：toast 的 `onClick` 捕获的是删除那一刻的 `book` 与 `chapter`。撤销按钮往往在用户已经翻到别的书/章节之后才被点击，此时 `refreshNotes(book.id, chapter?.id ?? null)` 会把**旧章节**的笔记列表整体写入 `notes`/`allNotes`，当前正在看的章节笔记被替换成别的章节内容（渲染层状态串台，看起来像“笔记丢了/错乱”）。建议用 ref 读取当前打开的 book/chapter，只有与删除时一致才刷新；否则只针对恢复出来的笔记做本地插入（`patchNote` 风格的 add）。

## 9. [high/bug] `src/hooks/useNoteStore.ts:21`

```
const refreshNotes = useCallback(async (bookId: string, chapterId: string | null) => {
    const [chapterNotes, all] = await Promise.all([
```

refreshNotes 缺少并发/时序保护：useBookshelf.openChapter 每次切换章节都会 await 它，而 IPC 往返耗时不稳定。快速连续切换章节（或某次请求被 SQLite 拖慢）时，先发起的请求可能后返回，用旧章节的 notes 覆盖新章节的状态；同理也可能覆盖 useGeneration 中 setNotes/setAllNotes 刚写入的生成结果，表现为笔记列表错乱、用户刚编辑的内容看起来“丢了”。建议用 useRef 保存请求序号（或 AbortController 式 token），await 之后仅当仍是最新请求时才写状态。

## 10. [high/bug] `src/hooks/useNoteStore.ts:21`

```
const refreshNotes = useCallback(async (bookId: string, chapterId: string | null) => {
    const [chapterNotes, all] = await Promise.all([
```

refreshNotes 缺少并发/时序保护：useBookshelf.openChapter 每次切换章节都会 await 它，而 IPC 往返耗时不稳定。快速连续切章（或某次查询被 SQLite 拖慢）时，先发起的请求可能后返回，用旧章节的 notes 覆盖新章节状态；同理也会覆盖 useGeneration 中 setNotes/setAllNotes 刚写入的生成结果，表现为笔记列表错乱、用户刚编辑的内容看起来“丢了”。建议用 useRef 记录请求序号，await 之后仅在仍是最新请求时才写状态。

## 11. [high/bug] `src/hooks/useNoteStore.ts:21`

```
const refreshNotes = useCallback(async (bookId: string, chapterId: string | null) => {
    const [chapterNotes, all] = await Promise.all([
```

refreshNotes 没有并发时序保护：useBookshelf.openChapter 每次切章都会 await 它，而 IPC 往返耗时不稳定。快速连续切章时先发起的请求可能后返回，用旧章节的 notes 覆盖新章节状态，也会覆盖 useGeneration 里 setNotes/setAllNotes 刚写入的结果，导致笔记列表错乱、用户刚编辑的内容看起来丢失。建议用 useRef 记录请求序号，await 之后仅在仍是最新请求时才写状态。

## 12. [high/bug] `src/hooks/useOrganize.ts:51`

```
const classifyChaptersForBook = useCallback(async () => {
    if (!bookId) return
    setClassifying(true)
```

`classifyChaptersForBook` 缺少并发与过期结果防护,存在两个实际风险:
1. 没有重入判断,按钮被连续点击会并行发起多次 `bridge.classifyChapters`,每次都会走一遍 AI provider 调用(成本与限流风险),后返回的结果覆盖先返回的。
2. `await` 之后直接 `setSuggestions/setClassifyMode/setClassifyError`,不校验 `bookId` 是否仍是发起请求时那一本。切书时 `useViews` 会调用 `resetOrganize()` 清空状态,但仍在飞行中的旧请求返回后会把上一本的 `suggestions` 重新写回当前面板;用户点"应用"时 `applyChapterFlags(flags)` 只按 chapterId 提交(IPC `chapters:flags` 不带 bookId),等于把标记打到另一本书的章节上,属于跨书数据污染。建议加 `classifying` 重入保护,并用 ref 记录请求序号/发起时的 bookId,只有仍匹配当前 `bookId` 时才落盘状态。

## 13. [high/bug] `src/hooks/useReaderSession.ts:100`

```
await Promise.all(ids.map((id) => bridge.deleteChapterMark(id)))
        setReaderMarks((current) => current.filter((mark) => !ids.includes(mark.id)))
      } catch (err) {
        notify({ kind: 'error', text: messageOf(err) })
      }
```

`Promise.all` 一旦有任意一条删除失败就会整体 reject，但此时前面已成功的删除已经落库。catch 分支只是提示错误、不做任何本地状态更新，于是 UI 仍然展示这些“实际上已被删除”的划线：用户会看到删不掉的幽灵划线，再次点击删除时后端返回 not found 又报错，形成状态与 SQLite 永久不一致（数据一致性风险）。建议区分成功/失败子集，只过滤真正删除成功的 id。

## 14. [high/bug] `src/hooks/useReaderStyle.ts:45`

```
setReaderStyle: React.Dispatch<React.SetStateAction<ReaderStyle>>
```

把裸 setter `setReaderStyle` 暴露在 hook 的公开接口上，等于开了一条「绕过持久化」的旁路：调用方改了排版但不会进入防抖保存流程。实际已发生数据丢失风险——`App.tsx` 中 `applyReaderStyle`（第 216 行）直接用它承接 `Reader.tsx` 的字号 +/- 按钮（第 1060/1068 行），用户调完字号只会留在内存，切书或退出后即丢失。建议不要导出裸 setter：加载书籍样式时用一个显式的 `loadStyleForBook(style)`（内部标记跳过保存），其余改动统一走 `updateReaderStyle`。

## 15. [high/bug] `src/hooks/useReaderStyle.ts:74`

```
const item = pendingSave.current
    pendingSave.current = null
    if (item) void bridge.saveStyle(item.bookId, item.style)
```

这里有两个隐患：1) `pendingSave.current` 在发起保存前就被清空，而 `void bridge.saveStyle(...)` 丢弃了 Promise，一旦 IPC 抛错（主进程写库失败、SQLite 异常、启动竞态），本次排版改动会永久丢失且用户毫无感知，同时产生 unhandled rejection。项目里其他 IPC 调用（如 `useBookshelf.openChapter`）都会 catch 并 `notify` 错误。2) 建议失败时把 `pendingSave` 重新放回（或保留原值）并做一次退避重试，同时向用户提示「排版设置保存失败」。

```ts
if (item) {
  bridge.saveStyle(item.bookId, item.style).catch((err) => {
    pendingSave.current = item
    // 交给上层 notify，或安排一次重试
  })
}
```

## 16. [high/bug] `src/hooks/useToast.ts:27`

```
const next = typeof value === 'function' ? value(current) : value
      // 可撤销提示还在显示时，普通信息提示排队；错误提示仍然立即显示。
      if (current?.action && next?.kind === 'info' && !next.action) {
        pendingRef.current = [...pendingRef.current, next].slice(-4)
        return current
      }
```

**在 setState updater 内部产生副作用（修改 ref），会导致排队提示重复入队。**

`setToastState` 的 updater 必须是纯函数：React 18 在 StrictMode 下会**双调用** updater，并发渲染中断时也可能重放/丢弃某次计算。这里 `pendingRef.current = [...pendingRef.current, next].slice(-4)` 是对 ref 的写操作，双调用时同一条 info 提示会被塞进队列两次，用户会看到同一条提示连续弹两遍（开发环境必现，生产环境在被打断的渲染中同样有风险）；反之若某次 updater 计算被丢弃，ref 已经被污染且无法回滚。

建议把「当前提示 + 排队提示」合并成单一 state，让入队逻辑完全走 state 更新（纯函数），从而天然幂等：

```ts
type ToastQueue = { current: ToastState | null; pending: ToastState[] }
const [queue, setQueue] = useState<ToastQueue>({ current: null, pending: [] })

const setToast = useCallback<Dispatch<SetStateAction<ToastState | null>>>((value) => {
  setQueue((q) => {
    const next = typeof value === 'function' ? value(q.current) : value
    if (q.current?.action && next?.kind === 'info' && !next.action) {
      return { current: q.current, pending: [...q.pending, next].slice(-PENDING_LIMIT) }
    }
    return { current: next, pending: [] } // 见下一条：替换/关闭时同时清理过期排队项
  })
}, [])
```
如果坚持用 ref，至少要给 `next` 加去重标识（如 id），或在 updater 外完成判断。

## 17. [high/bug] `src/hooks/useToast.ts:38`

```
if (!toast) return
```

**`pendingRef` 只在定时器到期时被消费，从不因提示被关闭/替换而清理，会产生「迟到」或「永久滞留」的幽灵提示。**

结合 `src/App.tsx` 的用法：撤销按钮与关闭按钮都会调用 `setToast(null)`（第 910、916 行）。此时若队列里还有排队中的 info 提示：
1. `toast` 变为 null，本 effect 直接 return，没有新的定时器来消费队列 —— 这些提示被无限期搁置；
2. 直到之后任意一条新提示（甚至是一个无关的错误提示）计时结束，才会把**早已过时的旧提示**弹出来，上下文完全错位；
3. 同理，error 提示抢占可撤销提示时，旧队列也会在下一次计时结束时突然冒出来。

建议在无提示展示时丢弃队列，并在被 error 抢占/手动关闭时同步清理：

```ts
if (!toast) {
  // 当前提示已被手动关闭或被抢占，排队中的信息提示同样失效，避免稍后迟到弹出
  pendingRef.current = []
  return
}
```
（若采用上一条建议的单 state 方案，在 `next` 为 null 或非排队替换时一并重置 `pending` 即可。）

## 18. [high/bug] `src/hooks/useTranslation.ts:131`

```
await bridge.cancelTranslation({ chapterId })
    setTranslating(false)
    setProgress(null)
```

取消翻译后本 hook 的 `translating`/`progress` 会永久卡在“进行中”，且 `cancel()` 本身没有被任何调用方使用。

事实依据：
1. `src/App.tsx:891` 的任务面板取消走的是 `void bridge.cancelTranslation(target)`，绕过了这里导出的 `cancel()`，因此 `setTranslating(false)`/`setProgress(null)` 不会执行。
2. 主进程 `cancelTranslations()`（electron/ipc.ts:358-374）在 `controller.abort()` 后立即 `activeTranslations.delete(chapterId)`，随后后台任务的 catch 里 `if (activeTranslations.get(chapterId) !== controller) return`（electron/ipc.ts:1373）会提前返回，**不会**再发送 `chapter:translation:error` 事件。

结果：用户在任务列表里取消正在进行的单章翻译后，阅读器内的“翻译中”状态与进度条一直不落，只能靠切章（第一个 useEffect 重置）才恢复。

建议：订阅 `bridge.onAiJobUpdate`，当 `job.kind === 'translate' && job.chapterId === chapterId && job.status !== 'running'` 时复位 `translating`/`progress`；同时让 UI 的取消入口走这里导出的 `cancel()`，否则它就是死代码。

## 19. [high/other] `src/hooks/useViews.ts:55`

```
async (targetBookId?: string) => {
      if (targetBookId && bookId !== targetBookId) await openBook(targetBookId)
      const mounted = targetBookId ?? bookId
      if (mounted) setComposeMountedBookId(mounted)
      setMainView('compose')
```

`openCompose` 存在三个问题：
1. **await 之后无过期守卫（竞态）**：`await openBook()` 期间用户可能已经点击 `leaveReader()`（切回书架/主视图被重置），但 await 返回后仍会无条件执行 `setComposeMountedBookId` + `setMainView('compose')`，把视图强行拉回成书页并挂载一本已经不是当前的书；连续调用两次（不同 bookId）时同样是「后完成者胜」而非「后发起者胜」。
2. **未校验 openBook 是否成功**：`useBookshelf.openBook` 内部 catch 掉所有错误并返回，因此打开失败时 `book` 仍是旧书，这里却把 `composeMountedBookId` 设成 `targetBookId`，而 App.tsx 的渲染门是 `composeMountedBookId && book && composeMountedBookId === book.id`，结果是用户点击「成书」后界面空白、视图卡在 compose 且没有任何提示。
3. **无错误处理**：函数是 async 且被调用方以 `void openCompose(...)` 使用，一旦 `openBook` 抛出就是未捕获的 Promise rejection，后续 `setMainView` 也不会执行，视图状态与数据不一致。

建议：加代数守卫（`const seq = ++seqRef.current`，await 后判断 `seq === seqRef.current`）、校验 bookId 有效/打开成功后再切视图，并用 try/catch 兜底（失败时保持原视图并给出 toast）。

## 20. [high/performance] `src/lib/audio-export.ts:145`

```
const merged = new Float32Array(totalSamples)
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.length
  }
```

内存放大风险（渲染进程 OOM）：到 45 分钟上限时 24kHz 单声道约 6480 万个样本，`parts`（~259MB）与拼接后的 `merged`（~259MB）会同时存活，随后 `encodeWav`（130MB ArrayBuffer）、WAV base64（~173MB 字符串）、`encodeMp3` 的 chunks 数组与 mp3 base64 又依次叠加，峰值可达 GB 级；而此刻 TTS 费用已经花完，崩溃即用户损失。建议拼接完立刻释放分段引用（或改为边解码边写入预分配缓冲），并考虑用 Blob/ObjectURL 替代 WAV base64 副本。

## 21. [high/bug] `src/lib/book-compose.ts:43`

```
return {
    title: artifact.title,
    markdown: artifact.content,
    sourceChapters: 0,
```

兜底分支存在把 JSON 原文当成正文的风险：当 `artifact.content` 是结构化 JSON（新版数据）但 `markdown` 字段缺失/为空白（如写入中断、字段被裁剪、`markdown` 类型异常）时，这里会把整段 JSON 文本当作 Markdown 返回。调用方 `BookCompose.tsx` 会执行 `setArticle(parsed?.markdown ?? '')`，编辑器直接显示 JSON，用户一旦点击保存（`saveArticle` 里 `JSON.stringify({ ...result, markdown: article })`），这段 JSON 就会被永久写成新的正文版本，属于用户内容被污染的链式问题。建议先判断内容是否是 JSON：结构化但缺少 markdown 时返回 null（让 UI 走“该版本无正文”提示），只对真正的旧版纯文本走兜底。

## 22. [high/bug] `src/lib/citation.ts:12`

```
function bibtexEscape(value: string): string {
  return value.replace(/[{}]/g, (char) => `\\${char}`)
}
```

`bibtexEscape` 只转义了大括号，遗漏了反斜杠本身以及 `&`、`%`、`#`、`_` 等 LaTeX 特殊字符。由于本文件的引用元数据大量来自网页/EPUB 导入的用户可控文本，存在两类真实问题：1) 值中含反斜杠时（例如标题里的 Windows 路径 `C:\dir` 或末尾单个 `\`），后面拼上的 `{...}` 会让 `\}` 把闭括号转义掉，产出一个大括号不平衡的 .bib 文件，用户后续用 BibTeX/Zotero 打开会解析失败（等同导出数据损坏）；2) `&`/`%` 未转义会让 bibtex 编译直接报错。建议先转义反斜杠，再转义其余特殊字符（顺序不能颠倒，否则会二次转义）。

## 23. [high/other] `src/lib/citations.ts:8`

```
function yearOf(date: string): string {
  const match = date.match(/\d{4}/)
  return match?.[0] ?? String(new Date().getFullYear())
}
```

年份提取过于宽松且回退值会写入错误事实：`/\d{4}/` 会命中任意 4 位连续数字（如 ISBN `978-1234567897`、毫秒时间戳 `1730000000000`、编号 “Issue 12345”），得到 `1234`/`1730` 这类假年份；而当 date 为空或格式不含 4 位数字时，直接回退 `new Date().getFullYear()`，会把“当前年份”固化进导出的 citation.bib / citation.ris / citation.txt 中，属于不可逆的内容错误（同项目的 `src/lib/citation.ts` 用的是 APA 惯例 `n.d.`，两处行为不一致）。建议限定合法年份区间并在缺失时输出 `n.d.`。

## 24. [high/other] `src/lib/citations.ts:29`

```
const author = clean(input.author).replace(/[{}]/g, '')
  const title = clean(input.title).replace(/[{}]/g, '')
```

BibTeX 特殊字符未转义，导出文件可能被破坏：只做了 `.replace(/[{}]/g, '')`，而 `%`、`\`、`&`、`#`、`_` 原样写入。书名/作者中出现 `%`（如 “100% 效率”）会让后续内容被当作注释吃掉，`&`/`#`/`_` 在编译 .bib 时直接报错；同时直接删除 `{}` 会丢失原始信息（如 “Field {A} Theory” 被改成 “Field A Theory”）。参考同仓 `src/lib/citation.ts` 的 `bibtexEscape` 做法，应转义而非删除。

## 25. [high/bug] `src/lib/export.ts:31`

```
const repeats = titleRepeatsContent(card)
      const heading = repeats ? noteDisplayTitle(card) : card.title
      const lines = [`### ${index + 1}. ${heading}`]
      if (!repeats) lines.push(card.content.trim())
```

当 `repeats === true`（包括卡片 title 为空的情况，`titleRepeatsContent` 对空标题直接返回 true）时，`noteDisplayTitle(card)` 返回的是 `flatten(card.content)`，即**整段正文被压成一行塞进 `###` 标题**，而正文本身又不再输出。导出到博客后表现为：一段长文本变成单行 H3 标题，段落换行/列表等结构全部丢失，标题层级也被撑坏。另外 `card.title` 未做压平，AI 生成的标题若含换行或以 `#` 开头，会直接破坏 Markdown 结构。建议标题始终保持简短、正文始终作为段落输出。

## 26. [high/bug] `src/lib/i18n.ts:18`

```
let locale: Locale = loadLocale()
```

**启动时 `<html lang>` 与持久化语言不同步**：`loadLocale()` 在模块加载时可能读出 `'en'`，但 `lang` 属性只在 `setLocale()` 里赋值；而 `setLocale()` 开头又有 `if (next === locale) return` 的短路。结果是：已选择英文的用户每次冷启动，`document.documentElement.lang` 都保持 `index.html` 里硬编码的 `zh-CN`（全仓仅此一处赋值，没有别的地方纠正），读屏软件发音、拼写检查、字体回退/连字符规则都会用错语言，只有用户在设置里来回切一次语言才会自愈。建议在模块初始化时就把 lang 应用一次，并把映射收敛成一个辅助函数，避免 `=== 'en' ? ... : ...` 在 `loadLocale`/`setLocale` 中重复（同时加 `typeof document` 守卫，`tests/i18n.test.ts` 是在 node:test 下直接 import 本模块的，没有 `document`）。

## 27. [high/bug] `src/lib/lab-scope.ts:17`

```
return 'all'
}
```

兜底 `return 'all'` 属于“失败即放开”（fail-open）设计：`LabToolId` 联合类型共有 19 个取值，此处未覆盖的 `weekly-review`、`concept-merge`、`library-research`、`view-timeline`、`knowledge-gaps`、`card-dedupe`、`annual-report`、`pdf-page`、`author-roundtable` 都会落到全局 `all` scope。该 scope 会作为 artifact 缓存键传给 `loadLabArtifact(tool, scopeKey)`（LabReport.tsx:63），一旦将来在 `shared/types.ts` 里新增任何与书/章节相关的工具，就会静默复用别的书/章节生成的报告，用户看到的是错误内容且难以排查。建议改成 `Record<LabToolId, ScopeKind>` 穷举映射（TS 会在新增 id 未覆盖时直接编译报错），兜底也应收窄而不是放大。

## 28. [high/bug] `src/lib/listen-script.ts:124`

```
if (!current || !isContinuation(line, current.text)) continue
```

`isContinuation(line, current.text)` 内部第一行是 `if (!current) return false`，也就是说当上一个说话人标签的文本为空时（很常见的转写格式：`A：` 独占一行，真正的话在下一行），后续正文行会被判定为“不是续行”而直接 `continue` 丢弃，同时 `current` 仍保持空文本，最终这段对白整体消失（听读时该段静音，属于静默内容丢失）。建议：当 `current.text` 为空时，把任何非标题/非舞台说明的行视为该轮话轮正文。

## 29. [high/bug] `src/lib/mermaid-fence.ts:13`

```
const FENCE_PATTERN = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*mermaid(?:[ \t][^\n]*)?\r?\n([\s\S]*?)^[ \t]{0,3}\1[ \t]*\r?$/gm
```

闭合围栏用 `\1` 反向引用要求与开启围栏“完全同字符同长度”，与 CommonMark（闭合围栏只需同字符且长度 ≥ 开启围栏）不一致，会在“开启 ``` / 闭合 ````”这类写法下产生**跨越围栏的超长匹配**：惰性 `([\s\S]*?)` 会跳过 4 个反引号那一行，一直找到后面某一行恰好 3 个反引号才结束。后果是 `source` 把中间的正文（如 `graph TD` 之后的 ```` ```` ```` 与段落）全部吞进去，`replaceMermaidFences` 再用替换结果覆盖整段 → **用户的正文段落被整段删除**，属于本仓库最需警惕的数据丢失类问题。

另外两处与 CommonMark 的偏差也一并记录（影响较小，但会造成图表静默不渲染）：
1. `[ \t]{0,3}` 只接受 ≤3 缩进，导入的网页/EPUB 章节里嵌套在列表项内的 mermaid 围栏（常见 4+ 空格缩进）会被漏掉；
2. 不感知外层围栏，位于更长围栏（如 ````` ````markdown ````` 或 `~~~` 包裹）代码示例内部的 ```mermaid 会被误提取，替换后破坏示例代码块。

建议：闭合围栏改为单独捕获再在循环里校验“同字符且长度 ≥ 开启”，或对整段 Markdown 做逐行状态机扫描（同时维护外层围栏栈），这样缩进与嵌套也能正确处理。

## 30. [high/bug] `src/lib/publish-package.ts:85`

```
files['cover.png'] = Uint8Array.from(atob(coverBase64(input.coverDataUrl)), (char) => char.charCodeAt(0))
```

`atob` 解码没有任何防护，存在两个实际缺陷：
1. `coverBase64` 只是取第一个逗号之后的内容，并不校验 `;base64` 标记。若上游传来的是非 base64 data URL（例如 `data:image/svg+xml,...`、被截断的字符串），`atob` 会抛 DOMException，而 PublishDialog 直接把 `err.message` 显示给用户，用户看到的是不可读的英文技术错误，违反“异步函数必须给出友好错误提示”的要求。
2. 更危险的是静默失败：当 `coverDataUrl === 'data:image/png;base64,'`（封面渲染完成但 payload 为空）时，`atob` 返回空串，于是包里写入一个 0 字节的 `cover.png`，而 `index.html` 的 `<img>`/OG 图片都引用它 —— 产出的是封面损坏的发布包，用户和本地都无感知。

建议在解码前校验 data URL 格式、捕获异常并转成本地化提示，且校验解码结果非空。新增文案记得补进 `src/lib/locales/en.json`。

## 31. [high/bug] `src/lib/reading-plan.ts:10`

```
export function addReadingPlanDays(dateKey: string, offset: number): string {
  const [year, month, day] = dateKey.split('-').map((part) => Number(part))
  const date = new Date(year, (month || 1) - 1, (day || 1) + offset)
  return readingPlanDateKey(date)
}
```

**输入未校验，异常值会静默扩散成 `NaN-NaN-NaN` 并写回数据库**：`startDate` 来自 `ReadingPlanRecord.startDate`（经 IPC 从 SQLite 读出后再次传给 `buildReadingPlan`），一旦历史数据/导入数据里出现空串、非补零或非法格式，`Number(...)` 会得到 NaN；此时 `month || 1`、`day || 1` 会把 0 或非法值“修正”成 1，最终 `new Date(NaN, ...)` 为 Invalid Date，`readingPlanDateKey` 返回 `"NaN-NaN-NaN"`，导致计划中每一天的 date 全部相同且非法（`Library.tsx`/弹窗里 `date.slice(5).replace(...)` 会直接显示 NaN 文本，且该脏数据会被 `saveReadingPlan` 持久化）。此外 `(month || 1)` 会把 `month === 0` 这类明显非法输入静默当作 1 月处理。建议显式校验格式与 `getTime()`，非法时回退到当天或抛错。

## 32. [high/bug] `src/lib/reading-stats.ts:37`

```
} catch {
    return { total: 0, days: {}, books: {} }
  }
```

`load()` 把「JSON 损坏 / 数据结构非法」和「没有数据」一律归零返回。而 `addReadingSeconds()` 是基于 `load()` 的结果累加后立即 `save()`，一旦 storage 内容被截断或污染（旧版本格式、QuotaExceeded 造成的半写入、外部工具改坏），本次调用就会用「只含这一条增量」的对象整体覆盖 storage，历史 days/books/total 全部丢失且不可恢复。这属于用户数据丢失路径，建议让 `load()` 能区分 corrupted 与 empty（如返回 `{ stats, corrupted }` 或抛错），corrupted 时先把原始串备份到 `STORAGE_KEY + '-bak'` 并跳过覆盖写，等 `hydrateReadingStats()` 以数据库为准修复。

## 33. [high/bug] `src/lib/report-error.ts:25`

```
void api?.logRendererError?.(report)
```

`void` 只是丢弃 Promise，并不会捕获 rejection：`logRendererError` 走的是 `ipcRenderer.invoke`，主进程 handler 抛错、channel 未注册（旧版本 preload）或窗口被销毁时都会 reject。这与文档注释里承诺的“上报本身失败时静默”不符，并且更严重的是：未捕获的 rejection 会触发 `src/main.tsx` 里注册的 `window.addEventListener('unhandledrejection')`，它又调用本函数 → 再次发起失败的 IPC → 形成错误上报回环，瞬间刷爆本地日志。`try/catch` 只能兜住同步抛出（如 bridge Proxy 访问 `window.api` 为 undefined），兜不住异步 rejection。

## 34. [high/bug] `src/lib/sentence-focus.ts:17`

```
return Array.from(block.childNodes).every(
    (node) => node.nodeType === Node.TEXT_NODE || (node instanceof HTMLElement && node.tagName === 'BR'),
  )
```

`canWrap` 显式放行了 `<br>` 子节点，但下面 `wrapSentences` 是用 `block.textContent` 重建整个段落内容，重建时 `<br>` 元素会全部丢失（`textContent` 不包含换行信息）。EPUB/网页正文里的诗歌、歌词、地址、代码说明等大量使用 `<br>` 换行，开启逐句专注后这些行会被合并成一行，关闭后也无法还原（原始换行结构已不可恢复）。建议：要么在 `canWrap` 中把 `BR` 也视为不可包装（`return false`），要么在重建时按 `<br>` 分段遍历 childNodes 保留换行节点。

## 35. [high/bug] `src/lib/sentence-focus.ts:37`

```
for (const sentence of sentences) {
      const span = document.createElement('span')
      span.className = 'reader-sentence'
      span.textContent = sentence
      fragment.appendChild(span)
      if (/[.!?]$/.test(sentence)) fragment.appendChild(document.createTextNode(' '))
    }
```

重建 span 时句子之间的原始空白全部丢失：`splitSentences` 里对每句做了 `trim()`（连段落首部的全角缩进 `　　` 也会被裁掉），这里只在句子以 ASCII `.!?` 结尾时补一个空格。于是:
1. 以 `；;，、` 或中文 `。！？` 结尾后又跟空格的英文/混排文本会被粘连（"First; Second" → "First;Second"）；
2. 原文中的换行 `\n`（regex 里把 `\n` 当分隔符）被完全吞掉，两行文字直接拼在一起；
3. 段落的 `textContent` 与原文不再一致，会直接破坏依赖文本偏移量的高亮/选区/引用定位（剪藏、批注 anchor）以及用户复制出来的正文。
建议保留原始分隔文本：切分时同时捕获句子之间的分隔字符串，重建时按原样插回，而不是用 `/[.!?]$/` 猜测补空格。

