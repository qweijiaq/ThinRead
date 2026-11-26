# low 待修：hooks-lib（54 条，仅 security + bug）

排序：security 优先，然后 bug，按文件路径。

## 1. [security] `shared/ipc-schemas.ts:199`

```
export const saveTextArgs = z.tuple([
  z.string().max(MAX_TITLE),
```

`saveTextArgs` / `saveTextFileArgs` 的首参实际是「建议文件名」，会进入 `dialog.showSaveDialog` 的 `defaultPath`。目前 electron/ipc.ts:3207/3349/3366 靠各自 handler 调 `path.basename()` 兜住，schema 层却允许 `/`、`\`、`..`、NUL、换行等任意字符（`.max(MAX_TITLE)` 之外无约束）。既然本文件声明要覆盖「会拼路径」的通道，建议把文件名净化前移到边界，避免以后新增通道忘记 basename 就直接把用户输入拼进路径；另外此处缺少 `.min(1)`，空串依赖 handler 的默认名兜底，最好显式化。

## 2. [security] `src/lib/code-language.ts:72`

```
const label = ALIASES[key]
```

`ALIASES` 是普通对象字面量，直接用 `ALIASES[key]` 取值会命中 `Object.prototype` 上的属性：当 className 含 `constructor`、`toString`、`valueOf` 这类 token 时，`label` 取到的是原型上的函数（truthy），会被当作“语言标签”返回并渲染到 UI 上，同时绕过后续启发式判断。建议显式做自有属性检查（或改用 `Map` / `Object.create(null)`）。

## 3. [security] `src/lib/highlight.ts:59`

```
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
```

`escapeHtml` 未转义单引号 `'`，而该函数的输出会被写入 `innerHTML` / `dangerouslySetInnerHTML`（CodeBlock.tsx:83、enhance-code-blocks.ts:94）。作为通用转义函数缺少 `'` 会在被复用到属性上下文时留下隐患，建议补上。另外同一份实现已在 electron/ai/translate.ts、electron/parsers/pdf.ts、src/lib/blog-export.ts 中重复出现四处，建议抽到 `src/lib/escape-html.ts`（或 shared/）统一维护，避免某处漏转义导致 XSS。

## 4. [bug] `shared/ipc-schemas.ts:87`

```
export const notesGenerateArgs = z.tuple([
  idSchema,
  z.object({ fresh: z.boolean().optional() }).optional(),
])
```

可选参数对 `null` 的处理在本文件内不一致：`noteDraftArgs.quote`、`labArtifactArgs.meta/bookId/chapterId` 用了 `.nullish()`（接受 null），而所有「选项对象」（`notesGenerateArgs`、`bookFormatArgs`、`bookGenerateArgs`、`bookTranslateArgs`、`chapterFormatArgs` 的第三参等）只用 `.optional()`。渲染层只要把这些位置传成 `null`（例如从持久化的重试队列 / 状态里取出 `options ?? null`），`z.object(...).optional()` 会直接拒绝，通道表现为「参数无效」而不是按默认值执行，属于难以定位的跨进程契约陷阱。建议约定并统一：可选对象一律 `.nullish()`，或在文件头注释写明「主进程只接受 undefined，preload 侧必须省略参数」。

## 5. [bug] `src/hooks/useBookTranslation.ts:70`

```
} else if (!event.cancelled && event.failed.length > 0) {
```

`event` 来自主进程序列化的 IPC 载荷，`failed` 在类型上虽为必填，但运行时缺字段（旧版本主进程/异常分支）会在这里抛 TypeError，导致后续 `notify` 不执行、错误提示丢失。跨进程数据建议做空值保护。

## 6. [bug] `src/hooks/useBookshelf.ts:89`

```
await Promise.all([
          helpers.refreshNotes(bookId, meta.id),
          bridge.setProgress(bookId, meta.id),
        ])
```

内容已渲染后再等 `refreshNotes` + `setProgress`：这个 `Promise.all` 任一失败都会落到下面的 catch 弹出“打开章节失败”式错误提示，但此时正文和标记其实已经显示成功；若失败来自 `refreshNotes`，本地 `currentChapterId/progress` 也不会更新，UI 与状态不一致。建议对笔记刷新与进度写入分别做容错（各自 catch 并给出针对性提示），不要让它们污染“打开章节”这一动作的成功判定。

## 7. [bug] `src/hooks/useBookshelf.ts:174`

```
if (target.id !== chapter?.id) await openChapter(bookId, target, opened.chapters)
      else await helpers.refreshNotes(bookId, target.id)
```

与 `openBookAt` 一致的清理缺失：这里 `setChapter(null)` 但保留了旧 `readerMarks`，读者会看到不属于任何已加载章节的标注。另外当 `target.id === chapter?.id` 时只刷新笔记、不刷新 `readerMarks`，而 `refreshBook` 的典型触发路径正是删除章节/应用整理标记，删除的标注仍会显示在面板里（直到下次切章才消失）。建议这条分支也并行刷新标记列表。

## 8. [bug] `src/hooks/useBookshelf.ts:186`

```
if (book?.id === bookId) {
          clearBook()
          helpers.resetNotes()
        }
```

删除当前打开的书时，只做了本地状态清理（`clearBook` + `resetNotes`），没有调用 `helpers.resetChapterView()` / `resetBookView()`，也没有刷新书签列表：阅读器的滚动位置/目录视图状态和书签面板里仍残留已删除书的条目（数据库侧已级联删除，UI 与数据不一致）。对比 `openBookAt` 打开书时会 `refreshBookmarks` + `resetBookView`，这里的清理路径不完整。

## 9. [bug] `src/hooks/useCoreMode.ts:8`

```
return stored === null ? true : stored !== 'false'
```

这里对存储值的解析过于宽松：`stored !== 'false'` 意味着除字面量 `'false'` 之外的任何脏值（`''`、`'0'`、`'no'`、被截断的字符串等）都会被判定为「开启」。而项目内既有约定并不统一——`preferences.ts` 用 `'1'/'0'`，本文件用 `'true'/'false'`，如果将来有迁移脚本或旧版本写入 `'0'`，用户关掉精简模式的设置会静默失效（读回 true）。建议显式白名单解析：只有 `'false'`/`'0'` 视为关闭，其余值回落到默认；同时像 `setDailyGoal` 那样在等于默认值时 `removeItem`，以便保留「未设置」与「用户显式开启」的区别。

## 10. [bug] `src/hooks/useFormatPanel.ts:76`

```
.catch(() => undefined)
```

**接上失败被完全静默**

`.catch(() => undefined)` 把 `getChapterAiJobs` 的失败（IPC 异常、快照缺失）全部吞掉，用户看到的是一个既不忙碌也无提示的面板，容易误判“排版没有在进行”，进而重复触发排版（主进程会 abort 上一个任务）。建议至少 `notify?.({ kind: 'error', text: messageOf(err) })` 或输出 debug 日志。

## 11. [bug] `src/hooks/useGeneration.ts:86`

```
const offPartial = bridge.onGenerationPartial((event) => {
      if (event.chapterId !== chapterId) return
      setGenerating(true)
```

取消与事件流存在竞态：`cancelGeneration` 把状态清成非生成态后，主进程在真正停止前已发出的 partial 事件仍会命中此 handler（`event.chapterId === chapterId` 成立），把 `generating` 又置回 true 并恢复进度条，用户看到“取消后仍在生成”。建议结合任务终止标记（如已收到 done/cancelled 后忽略后续 partial）或让主进程在 cancel 生效后不再广播 partial。

## 12. [bug] `src/hooks/useNavigation.ts:71`

```
setFocusNote({ id: related.id, key: Date.now() })
```

**用 `Date.now()` 作为强制重触发的 key 不可靠**：在同一毫秒内连续定位同一目标（双击、重复深链、Cmd+R 后再点同一条）时 key 完全相同，消费方的 `useEffect` 依赖比较不到变化，聚焦/滚动会静默失效。建议改为 hook 内自增计数（`useRef`）或 `crypto.randomUUID()`；`setScrollTarget({ quote, key: Date.now() })` 同理。

## 13. [bug] `src/hooks/useReaderSession.ts:69`

```
useEffect(() => {
    if (!pendingNoteId) return
    if (!notes.some((note) => note.id === pendingNoteId)) return
    setFocusNote({ id: pendingNoteId, key: Date.now() })
    setPendingNoteId(null)
  }, [notes, pendingNoteId])
```

该 effect 只在 notes 命中时清理 pendingNoteId；若目标笔记始终不在当前 notes（笔记被删除、章节切换失败、属于另一本书），pendingNoteId 会长期残留，等到下一次 notes 变化时突然触发 focusNote，形成用户没预期的“幽灵聚焦”。建议增加清理时机（例如随 chapter?.id / book?.id 变化时重置 pendingNoteId），或记录发起时的 chapterId 并在切换后校验。

## 14. [bug] `src/hooks/useReaderSession.ts:86`

```
if (!chapter) return
      try {
        const mark = await bridge.createChapterMark({ chapterId: chapter.id, quote: text, style })
```

缺少空选中文本守卫：主进程 marks:create 只做了 `typeof quote === 'string'` 校验（electron/ipc.ts:2244），空串/纯空白同样会写库。空 quote 的划线后续无法被 quote 匹配定位（jumpToQuote/scrollTarget 依赖原文匹配），属于可沉淀成脏数据的输入。建议在渲染端先拦掉。

## 15. [bug] `src/hooks/useRename.ts:44`

```
if (!bookId) return
      setRenameTarget({ kind: 'part', bookId, partIndex, value: title })
```

`bookId` 为空时静默 `return`:用户在章节列表点击“重命名分篇”后既没有对话框也没有任何提示,表现为按钮“失灵”,问题很难被发现。建议至少向调用方暴露失败原因(例如抛出错误或返回 `false`,由 `ChapterList`/App 提示“请先打开一本书”),或在无书状态下不渲染重命名入口,保持与 `startRenameBook`/`startRenameChapter`(从不静默失败)的行为一致。

## 16. [bug] `src/hooks/useShare.ts:89`

```
const shareDeck = useCallback((notes: LibraryNote[]) => {
    setShareTarget({
```

`shareDeck` 作为 hook 对外暴露的 API，未对 `notes` 做空/单条校验，完全依赖调用方 `NotesLibrary.shareSelected()` 里的 `chosen.length < 2` 守卫。一旦有新的调用方漏掉守卫，就会带着空数组强制 `initialTemplate: 'deck'`（ShareDialog 里 deck 模板在 `notes.length <= 1` 时本应被禁用），生成一张空白长图。建议在入口自身加防御式校验。

## 17. [bug] `src/hooks/useShare.ts:101`

```
id: `quote:${Date.now()}`,
```

`shareQuote` 用 `Date.now()` 生成合成 id。同一毫秒内连续触发（例如脚本化/双击）会得到完全相同的 id，而 ShareDialog 的重置 effect 依赖 `note?.id`（`src/components/ShareDialog.tsx:118`），id 撞车会导致模板/主题等编辑状态不被重置；同时这种 id 也不透明、不利于排查。建议改用 `crypto.randomUUID()`。

## 18. [bug] `src/hooks/useTasks.ts:205`

```
.listBackgroundTasks()
      .then(mergeDurableTasks)
      .catch(() => undefined)
```

**错误处理缺失**：任务表加载失败被完全吞掉（`refreshAiJobs` 同样如此）。一旦 IPC 抛错，任务中心会静默停留在过期状态，用户既看不到进度也不知道要重试。建议至少 `console.warn` 留痕，并通过 `notify` 给出友好提示（例如“任务列表加载失败”）。

## 19. [bug] `src/hooks/useTranslation.ts:52`

```
.catch(() => undefined)
```

重连查询失败被彻底吞掉：`getChapterAiJobs` reject 时（IPC 异常、SQLite 读失败），`.catch(() => undefined)` 不做任何处理，用户切回一个正在后台翻译的章节时既看不到“翻译中”也看不到进度，也没有任何错误提示，表现为“翻译凭空消失”，排查困难。

同类静默 catch 在 App 里有注释说明意图（如 src/App.tsx:264），这里建议至少加注释或写入 `error`/`console.debug`，避免与真正的业务失败混淆。

## 20. [bug] `src/lib/audio-export.ts:142`

```
} finally {
    void context.close()
  }
```

`AudioContext.close()` 返回 Promise，用 `void` 丢弃且不挂 handler，一旦拒绝（上下文已失效等）会产生 unhandledrejection，污染全局错误上报。建议显式 catch。

## 21. [bug] `src/lib/blog-export.ts:36`

```
return text.slice(0, length)
```

摘要生成有两处会影响 meta description 质量：
1) `text.slice(0, length)` 按字符硬切，可能截断在词中间或代理对/emoji 中间（产生乱码尾字符），中文与英文混排时也没有回退到边界；
2) 清洗正则没有剥离 Markdown 里的原始 HTML 标签（如 `<div>`、`<br>`）和脚注引用 `[^1]`、表格竖线，这些会以 `&lt;div ...` 形式出现在 `og:description`/JSON-LD 里。

## 22. [bug] `src/lib/book-compose.ts:12`

```
export const EMPTY_GENERATION: GenerationView = {
```

`EMPTY_GENERATION` 是模块级可变单例，被用作 `useState(EMPTY_GENERATION)` 的初始值。React 不会深拷贝初始 state，任何一处 `setGeneration((g) => { g.running = true; return g })` 之类的原地修改都会永久污染该常量，影响之后所有挂载中的组件（跨书籍切换时表现为状态残留）。建议改为工厂函数，或用 `Object.freeze` 并在类型上标记 readonly。

## 23. [bug] `src/lib/book-compose.ts:33`

```
usage: parsed.usage,
```

`usage` 同样未做任何校验就透传磁盘上的 JSON 数据。`null`、字符串或字段缺失都会被当成合法的 `TokenUsage`，虽然当前调用点用了 `result.usage?.totalTokens` 做了可选链保护，但一旦有代码直接对 `usage` 做数值统计（求和/展示）就会得到 `NaN` 或抛错。建议与 `options` 一致做白名单归一化，非法值一律回落为 `undefined`。

## 24. [bug] `src/lib/book-compose.ts:58`

```
const stamp = Number.isNaN(date.getTime())
    ? artifact.createdAt
    : `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
```

`versionLabel` 对异常 `createdAt` 的处理会产生残缺标签：当 `createdAt` 为空串或非法值时，`stamp` 会回落成 `''`（或原始 ISO 串），最终返回 `" · 标题"` 这种带悬空分隔符的文本，出现在版本下拉列表里很突兀；同时 `getMonth()/getHours()` 依赖运行时时区，跨时区会显示成不同时间。建议对空值给出占位符，并在注释中说明按本地时区展示。

## 25. [bug] `src/lib/citation.ts:79`

```
.replace(/[\\/:*?"<>|#%{}]/g, ' ')
```

文件名清洗只覆盖了可见的保留字符，没有过滤控制字符（含 `\u0000`）。标题来自网页/电子书元数据，可能夹带不可见控制字符：`\0` 会让主进程 `dialog.showSaveDialog` 与后续 `fs` 写入拿到非法路径并抛 `ERR_INVALID_ARG_VALUE`（用户表现为“导出失败”且报错难懂），其他控制字符则可能生成终端不可读的文件名。建议把控制字符一并替换，同时注意 `slice(0, 80)` 在 `trim()` 之后执行，截断结果可能以空格结尾（macOS 共享目录/SMB 上会被拒绝），可考虑截断后再 trim。

## 26. [bug] `src/lib/code-language.ts:138`

```
/^\s*(interface|type)\s+\w+/m.test(code)
```

该分支命中了 TS 专有语法（`interface`/`type` 声明），但 `detectCodeLanguage` 最终固定返回 'JavaScript'，导致无 className 的 TS 代码块标签永远是 JavaScript（`interface`/`type` 关键词也不属于 JavaScript）。建议让 JS 判据区分 TS 特征并返回 'TypeScript'，否则 ALIASES 中的 TypeScript 只能靠 className 命中。

## 27. [bug] `src/lib/code-language.ts:191`

```
return /^<\?xml/i.test(trimmed) || /^<svg[\s>]/i.test(trimmed) ? 'XML' : 'HTML'
```

`/^<\?xml/` 与 `/^<svg[\s>]/` 都返回 'XML'，但 ALIASES 明确把 svg 映射为 'SVG'，标签不一致；另外 SVG 片段通常没有 `</div|p|a…>`，很难通过 `looksLikeHtml` 的 `tags.length >= 3 && /<\/(…)>/` 前置条件，所以这个三元分支基本不可达（真正的 .svg 内容往往落到 null）。建议单独判断 `^<svg` 并返回 'SVG'。

## 28. [bug] `src/lib/content-events.ts:9`

```
window.dispatchEvent(new CustomEvent<ContentCurrentDetail>(EVENT_NAME, { detail }))
```

派发端对 `detail` 不做任何校验（数据来自 `ContentView` 的 `item.tool` / `item.scope`，即 DB 记录，字段缺失或为空串是可能的），而消费端 `if (detail?.tool && detail?.scope)` 会静默丢弃这类事件，最终表现为“应用当前内容后各面板没有刷新、也没有任何日志”，很难定位。建议在派发处提前校验并给出可观测信号；另外 `detail?.tool && detail?.scope` 中第二个可选链是多余的（`&&` 已短路），可一并清理。

## 29. [bug] `src/lib/enhance-images.ts:21`

```
reader.onload = () => resolve(String(reader.result ?? ''))
```

`String(reader.result ?? '')` 在 `reader.result` 为 null 时会静默产出空串，随后交给主进程只是以「图片数据无效」失败；这里应当显式判定为失败，而不是把可疑数据继续往下传。同时注意：对 `data:image/svg+xml;utf8,...` 这类非 base64 的 data URL，上面的早退分支会原样返回，而主进程的兜底正则只接受 `;base64,`，最终也会变成不可读的「复制失败」。

## 30. [bug] `src/lib/errors.ts:55`

```
const message = raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
```

前缀剥离只处理一层。真实链路里 renderer 调用主进程、主进程再调用 SDK 时会出现嵌套包装（`Error invoking remote method 'notes:generate': Error invoking remote method 'x': Error: ...`），当前单次 replace 只去掉最外层，残留前缀既污染兜底展示文本，也可能让部分规则错位匹配。建议用 `while` 循环或加 `g` 反复剥离，直到不再出现该前缀。

## 31. [bug] `src/lib/flow-image.ts:93`

```
const context = canvas.getContext('2d')
  if (!context) return dataUrl
```

拿不到 2d 上下文时直接返回原图（没有纸色、没有点阵），用户不会收到任何提示，只会拿到一张背景缺失的 PNG。注意 Chromium 在画布超过尺寸/内存上限时正是会让 `getContext('2d')` 返回 null，也就是大图导出最可能触发的路径。建议至少抛出一条与文件内其它提示同风格的错误，或加注释说明这是有意的降级。

## 32. [bug] `src/lib/highlight.ts:77`

```
const explicit = languageLabel ? LANGUAGE_IDS[languageLabel] : null
```

`LANGUAGE_IDS` 与 src/lib/code-language.ts 的 `ALIASES` 值必须保持同步，但当前已经出现漂移：`detectCodeLanguage` 会返回 `'R'`（ALIASES 中 `r: 'R'`），这里没有对应条目，于是 R 代码块静默走 `highlightAuto`，导致“显示的标签是 R、着色结果却是别的语言”。建议把两份映射合并到同一模块（例如 code-language.ts 导出 `LABEL_TO_HLJS_ID`），避免双表漂移。另外 `languageLabel` 可能来自 EPUB/用户可控的 class，用普通对象直接索引会命中原型链（`constructor`/`toString`/`__proto__` 返回真值），建议用 `hasOwnProperty` 守卫或改为 Map。

## 33. [bug] `src/lib/links.ts:18`

```
return flat.length > length ? `${flat.slice(0, length)}…` : flat
```

`flat.slice(0, length)` 按 UTF-16 码元截断，如果截断点落在代理对中间（微信读书/Kindle 摘录里的 emoji、部分生僻字），会产出孤立代理项，界面显示为乱码方块；英文单词也会被拦腰截断。建议按码点截断（`Array.from` 或 `Intl.Segmenter`），并考虑在词边界收尾。此外该“压空白+截断”逻辑在 `src/components/FormatPanel.tsx` 的局部 `snippet`、`src/lib/content-view.ts` 的 `contentSnippet`、`src/components/SentenceCheck.tsx` 的 `quoteSnippet` 中各自重复实现，建议统一到本文件这一个入口。

## 34. [bug] `src/lib/listen-script.ts:8`

```
const SPEAKER_LINE = /^\s*(?:[-*]\s*)?(?:主持人\s*)?([ABＡＢ])\s*(?:[（(][^）)]{0,20}[）)])?\s*[：:]\s*(.*)$/i
```

`SPEAKER_LINE` 带 `i` 标志，`[ABＡＢ]` 因此也能匹配小写 `a:`/`b:`，Markdown 定义列表（`- a: 苹果`）、`b:` 开头的行都会被认为存在说话人标记，`hasSpeakerLabels` 被置真后整篇正文按对白处理，未标记的行全部被丢弃。建议去掉 `i`（脚本里 A/B 标记本就大写），或要求标签后必须紧跟冒号且标签独立成词。

## 35. [bug] `src/lib/mermaid-graph.ts:20`

```
const ids = new Map(data.nodes.map((node, index) => [node.id, nodeId(index)]))
  const lines = ['flowchart LR']
  data.nodes.forEach((node) => {
    const id = ids.get(node.id)!
```

`ids` 以 `node.id` 为键做去重映射，但 `nodeId(index)` 是按数组下标生成的：如果数据里出现重复 `node.id`（知识地图来自多表 JOIN、关系图来自 AI JSON，均无唯一性约束），Map 只会保留最后一个下标，而前面的 `forEach` 又已经为每个下标输出了节点行。结果是图中出现若干没有任何连边的「孤儿重复节点」，且所有边都指向最后一个下标，用户看到的图谱与数据不一致。建议在构建映射时按 `node.id` 去重（只输出首次出现的节点），并对未命中的 `ids.get(node.id)!` 做显式兜底而非非空断言。

## 36. [bug] `src/lib/mermaid.ts:31`

```
if (typeof document === 'undefined') return { ...PAPER_THEME }
  const style = getComputedStyle(document.documentElement)
```

**空值防护不足：只判断了 `document`，未判断 `documentElement`**

`document.documentElement` 在文档尚未完成解析、或 mermaid 内部在 detached document（导出用的隐藏窗口被提前销毁）上取样式时可能为 `null`，此时 `getComputedStyle(null)` 会直接抛 `TypeError`，而该异常不在 `parse` 的兜底路径里，会让整次渲染失败（`mermaid-html.ts` 会静默回退成代码块，导出结果与预期配色不一致）。建议一并做 null 检查。

## 37. [bug] `src/lib/note-display.ts:3`

```
function flatten(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}
```

`flatten` 对入参没有任何防御。虽然 `Note.title/content` 在 `shared/types.ts` 中标为 `string`、`electron/db.ts` 里也是 `NOT NULL`，但这些卡片文本还来自 EPUB/网页/微信读书/Readwise/Kindle 导入与 sync 合并结果（跨 IPC 边界的 JSON），运行时完全可能出现 `undefined`/非字符串；此时 `value.replace` 抛 `TypeError` 会直接让笔记库/知识地图整块渲染崩溃，属于可避免的白屏风险。建议加一层类型保护。

## 38. [bug] `src/lib/note-index.ts:35`

```
return index.backlinks.get(note.title) ?? EMPTY
```

两个行为缺口：1) 索引 key 用 `note.title` 原值，未做与链接侧一致的归一化（trim/剥离别名锚点），标题带首尾空格时永远查不到反链；2) 自身链接不会被排除——笔记里写了 `[[自己的标题]]` 就会出现在自己的“被引用”列表中。另外这里返回的是索引内部数组（可被调用方 sort/push 污染，见另一条意见）。建议 `backlinksFor` 内统一归一化查询、过滤 `item.id === note.id`，并以只读形式返回（过滤本身会产生新数组，也顺带避免了内部状态外泄）。

## 39. [bug] `src/lib/preferences.ts:73`

```
void bridge.saveUiPreferences({ autoNext: enabled }).catch(() => undefined)
```

**远程写入失败被彻底静默，无重试/上报**：`void ...catch(() => undefined)` 使本地与主进程状态永久性偏离，而下次启动 `hydratePreferences` 又以远程值为准（见上文），用户会看到「设置了但重启后丢失」。建议失败时保留待同步标记并在下次 hydrate 前重试，或至少调用 `reportRendererError` 记录；`setDailyGoal` 同理。

## 40. [bug] `src/lib/publish-cover.ts:168`

```
export function coverBase64(dataUrl: string): string {
  const index = dataUrl.indexOf(',')
  return index >= 0 ? dataUrl.slice(index + 1) : dataUrl
}
```

`coverBase64` 的兜底 `: dataUrl` 有隐患：调用方 publish-package.ts:85 会把它直接交给 `atob()`。若传入的是 `data:image/svg+xml;utf8,...`、`http(s)://...` 之类的非 base64 data URL，函数会原样返回整串文本，`atob` 随即抛出 `InvalidCharacterError`，报错与真实原因（封面格式不符）脱节；若传入空串则返回空串，会写出一个 0 字节的 cover.png。建议校验前缀，不合法时抛出带业务语义的错误（可复用 i18n 文案）。

## 41. [bug] `src/lib/publish-package.ts:31`

```
.replace(/[\\/:*?"<>|#%{}]/g, ' ')
```

`safeName` 的输出会拼成 `pkg.fileName` 并传给 `bridge.saveBinary` 参与真实磁盘写入。这里过滤了 `/ \ : * ? " < > | # % { }`，路径穿越已防住，但仍遗漏：控制字符（\n、\r、\0，从网页剪藏/微信读书导入的标题里可能出现）、以及 `slice(0, 70)` 在 `trim()` 之后执行导致结尾残留空格（与后面的 " 发布包" 拼接出双空格）。这些在 macOS 上是无效文件名，Electron 保存对话框会直接失败且原因难排查。建议再过滤控制字符并去掉结尾的点/空格。

## 42. [bug] `src/lib/publish-package.ts:84`

```
if (!input.coverDataUrl) throw new Error(t('封面还没有生成完成，请稍等。'))
```

封面前置校验发生在 `await buildBookBlogHtml(...)` 之后：Mermaid 图表内联、模板渲染这些开销可能耗时数百毫秒到数秒，等做完才发现“封面还没生成”并抛错，用户白等一次还得重试。输入合法性校验应放在函数最前面（在任何异步/昂贵操作之前），失败即快速返回。

## 43. [bug] `src/lib/search-merge.ts:13`

```
const add = (items: SearchResult[], weight: number): void => {
    items.forEach((item, index) => {
```

隐式契约未文档化且易被误用：这里把“数组下标”当成原始名次，要求调用方必须传入检索层按名次排序后的**完整**结果列表。SearchDialog.tsx:131 传入的 extra 是 `current.filter(item => item.source === 'semantic')`（已被过滤/重排过的子集），此时下标不再代表真实语义名次，靠前的条目会获得远高于其原始名次的分数（榜首 1/(k+1) ≈ 0.0164），使增量合并后的排序非幂等、可跳变。此外若同一列表内出现重复条目（同一 key 两次），会被累加两次分数造成虚高。建议：在 JSDoc 中明确“入参必须是按名次排序的完整列表、每个列表内不得重复”，或改为接收 `{ item, rank }` 形式的输入以显式携带名次。

## 44. [bug] `src/lib/share-card.ts:110`

```
if (sentences.length <= 1) return [plain]
```

`sentences` 被 `>= 12` 过滤后可能为空，此时返回 `[plain]`；若 `plain` 为空串（body 全为图片/分割线等）就会得到 `['']`，drawCondensed 会画出一个空 hero + “观点”标签 + `00` 幽灵数字。建议过滤空串并在这种情况下直接返回 `[]`。

## 45. [bug] `src/lib/share-card.ts:147`

```
if (!line.trim() && lines.length > 0 && /^[，。！？；：、）》」』】…·,.;:!?)]$/.test(token)) {
      lines[lines.length - 1] += token
      continue
    }
```

行首标点回挤没有做宽度校验：把标点塞回 `lines[index-1]` 后，上一行可能超出 `maxWidth`，在 1080 宽的版面上造成文字顶到右边距甚至出血。建议塞回前测量，放不下就整行重排或允许该行独立成行。

## 46. [bug] `src/lib/share-card.ts:258`

```
const tags = input.hideTags ? [] : input.tags.slice(0, 4).filter(Boolean)
  if (tags.length > 0) {
    drawTracked(ctx, tags.join('   ·   '), left, height - 50, `500 10px ${SANS}`, palette.muted, 1.6)
  }
```

页脚 tags 与 brand 都画在同一 y（`height-50`），一个从左、一个从右：4 个稍长的标签拼上 `·` 分隔后极易与右侧品牌名重叠（`drawTracked` 不做宽度限制），而上方 source 已经预留了 180px 右边距，两者策略不一致。建议对 tags 计算可用宽度并按需截断。此外 `input.tags` 来自调用方，缺少 `?? []` 兜底。

## 47. [bug] `src/lib/share-card.ts:632`

```
drawStat(ctx, palette, left + 380, statY, String(book?.cards.length ?? 0), t('知识点'))
```

`book` 来自 IPC/数据库（ShareBook.cards），但这里只保护了 `book` 为空，没有保护 `cards`：`book?.cards.length` 在 `cards` 为 undefined/null 时会抛 TypeError，导致整卡渲染失败。下面 `(book?.cards ?? [])` 已经做了兜底，此处应保持一致。

## 48. [bug] `src/lib/share-visual.ts:173`

```
ctx.restore()
  return cursor - x
```

**返回值语义与 `drawTrackedRight` 不一致**：循环在最后一个字符后也累加了 `spacing`，所以这里返回的宽度比视觉宽度多出一个字距；下面的 `drawTrackedRight` 则通过 `reduce(..., -spacing)` 做了补偿。两处对「tracked 文本宽度」的定义不同，调用方一旦用返回值做后续排版定位（拼接、右对齐换算）就会出现恒定 `spacing` 的偏移。建议统一为不含尾随字距的视觉宽度。

## 49. [bug] `src/lib/share-visual.ts:273`

```
ctx.fillRect(x, y + lineHeight - 9, width, 1.5)
```

**魔法数字与字号耦合**：`- 9` 假设了「正文行高足够大」，函数签名里传入了 `lineHeight` 却仍用固定偏移定位基线。当模板用小字号 / 紧凑行高（`lineHeight < 9`）调用时，下划线会跑到文字基线上方甚至上一行；厚度 `1.5` 也不随画布 DPR 缩放。建议按 `lineHeight` 比例推导，例如 `const offset = Math.max(2, lineHeight * 0.18)`。

## 50. [bug] `src/lib/share-visual.ts:308`

```
/“([^”]{2,18})”/,
```

**仅匹配中文弯引号**：该模式只识别 `“ ”`，而从 Markdown / 微信读书 / Kindle clippings 导入的笔记里直引号 `"..."`、`'...'` 很常见（部分客户端导出时会做引号归一化替换），会直接漏掉这一优先级最高的提取规则。建议放宽为 `/[“"']([^”"']{2,18})[”"']/` 或对引号先做归一化。

## 51. [bug] `src/lib/share-visual.ts:374`

```
const start = line.indexOf(matched)
```

**下划线定位可能错位**：`matched` 只是短语的一个前缀，`indexOf` 取的是该前缀在本行的**首次**出现位置。当同一子串在行内重复出现（中文短语前缀往往很短，如「知道」「什么」），或短语实际起点不在首个匹配处时，下划线会画到错误的文字下方。建议改为从行内定位完整短语、匹配不到完整短语时再退化为前缀，并用 `indexOf` 与短语在全文中的偏移共同校验。

## 52. [bug] `src/lib/useDialogFocus.ts:33`

```
return [...root!.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.offsetParent !== null)
```

`offsetParent !== null` 不能作为可靠的可见性判断：1) 元素自身为 `position: fixed` 时 `offsetParent` 恒为 null（即使完全可见），会被错误地从焦点环中剔除；2) `visibility: hidden` / `opacity: 0` 的元素仍有布局盒，`offsetParent` 非 null，会被当作可聚焦项，导致 Tab 停在不可见控件上。建议用 `element.checkVisibility()`（Electron/Chromium 支持）或 `getClientRects().length > 0` 加 computed style 判断。

## 53. [bug] `src/lib/useDialogFocus.ts:71`

```
if (previous?.isConnected) previous.focus()
```

卸载/关闭时无条件把焦点还给 `previous`：若本对话框关闭的同时另一个对话框已经处于打开状态（本项目中 ConfirmDialog、Select 弹层等常常叠加在其它对话框之上，且调用方多处传 `open=true` 常驻），本清理函数会把焦点从那个仍在展示的对话框里抢走，破坏其焦点环。建议归还焦点前判断当前是否仍存在更顶层的 modal。

## 54. [bug] `src/lib/xhs-carousel.ts:676`

```
const totalWidth = Math.max(0, total - 1) * gap + width
```

分页点宽度没有上限保护：`totalWidth = (total - 1) * 14 + 9`，当 `total > 78` 时会超出 `PAGE_WIDTH`，点会从右侧溢出画布；更长的全书方案（warning 里已允许 `pages.length > 18` 并建议分多篇发布）一定会触发。建议对 `total` 做上限（例如超过 N 个点时退化为 `当前页 / 总页数` 文本），或按 `total` 自适应 `gap`。

