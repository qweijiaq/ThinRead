# medium 待修：hooks-lib（共 213 条）

排序：security → bug → performance → test → other → maintainability → documentation → style。按顺序处理，做完预算就停。

## 1. [security] `shared/deep-link.ts:26`

```
return {
    bookId,
    chapterId: chapterId || null,
    quote: quote?.trim() || null,
  }
```

外部输入的 id/quote 完全未做长度与字符校验：`bookId`/`chapterId` 来自可被伪造的深链（`decodeURIComponent` 还可把 `%2F` 解成 `/`、`%00` 解成空字符），`quote` 长度也不设上限——而同文件的 `parseCaptureLink` 对 `title`/`selection` 都显式截断了（300 / 20_000），两者标准不一致。这些值会经 `app:deep-link` IPC 直接进入 `openBook`/`openSearchResult`（`src/hooks/useNavigation.ts`），一旦被后续用于拼接文件路径或写入 SQLite/索引用户数无上限的超长文本会带来注入面与内存/存储风险。建议加白名单正则与长度上限，常量集中定义。

## 2. [security] `shared/extensions.ts:18`

```
export const BUILTIN_EXTENSIONS: ExtensionManifest[] = [
```

`BUILTIN_EXTENSIONS` 以可变数组类型导出，且内部对象（含 `capabilities`）也可被就地修改。这份清单语义上是扩展权限能力的白名单，任何导入它的模块（渲染进程、未来的 IPC 能力校验）都能 `push('network:fetch')` 或改写 `entry`，从而静默提权且难以排查。建议改为 `readonly` + `Object.freeze`（或 `as const satisfies`），保证模块级常量不可变。

## 3. [security] `shared/ipc-schemas.ts:125`

```
export const chapterUnderstandImageArgs = z.tuple([idSchema, z.string().min(1).max(8_000_000)])
```

`chapterUnderstandImageArgs` 对第二个参数只做了长度校验（1~8,000,000 字符），没有校验它必须是 `data:image/...;base64,` 形式。electron/ipc.ts:921 的 `chapters:understand-image` 处理器在 `parseIpc` 之后直接把 `imageSrc` 传给 `understandImageInChapter()`，也就是原样塞进付费视觉模型的请求体（对比 `app:save-image`、`app:copy-image` 都在 handler 里手工校验了 `data:image/` 前缀）。这与本文件「渲染层可被攻破，主进程不能假设参数形状」的定位相悖：被篡改的渲染进程可以用任意 8MB 文本（约 6MB token 级 payload）反复触发该通道，造成 AI 费用放大、请求超时与提示注入面。建议在本 schema 就约束 MIME 白名单 + base64 字符集，并按视觉模型实际输入上限收紧 max（8M 字符通常远超必要）。

## 4. [security] `src/lib/blog-export.ts:64`

```
const coverSrc = args.coverSrc?.trim() ?? ''
```

`coverSrc` 直接来自外部参数（发布包路径或调用方传入的 data URL），这里只做 `trim`，随后被写进 `<img src>`、`og:image` 和 JSON-LD `image`，没有任何协议白名单：传入 `javascript:`/`file:`/任意外链时会原样落到导出的公开页面上（外链还会泄露本机书名上下文，`file:` 在本地打开导出页时可达任意路径）。同理 `args.date` 完全未校验格式就拼进 `escapeHtml(args.date)` 之外的展示位。建议加一次协议/后缀校验，不合法就丢弃封面而不是继续拼 HTML。

## 5. [security] `src/lib/blog-export.ts:99`

```
<meta property="og:description" content="${description}${t('">\n<meta property="og:site_name" content="页边 ThinRead">\n')}${coverMeta}
```

把 HTML 片段（闭合引号 + 整条 `<meta>` 标签 + 换行）塞进 i18n key 里是双重问题：
1) **英文翻译实际失效**：这里的 key 经 TS 求值后包含真实换行符，而 `src/lib/locales/en.json:1825` 里的 key 写成了 `">\\n<meta ...` （即字面反斜杠 + n），两者永远不相等；`t()` 未命中就按 `i18n.ts:68` 回退原 key，因此英文导出页的 `og:site_name` 仍是中文“页边 ThinRead”。
2) **注入面**：整段标签内容由 locale 文件提供，翻译者改动引号/尖括号即可改写 head 结构，且 `页边 ThinRead` 这类站点名属于硬编码。
建议把标签写回模板、只用 key 翻译站点名。

## 6. [security] `src/lib/content-events.ts:14`

```
const detail = (event as CustomEvent<ContentCurrentDetail>).detail
    if (detail?.tool && detail?.scope) cb(detail)
```

监听端把任意 `Event` 直接断言成 `CustomEvent<ContentCurrentDetail>`，且只用真值判断（truthiness）校验，没有做类型校验。由于 `window` 上的自定义事件对渲染进程内**所有脚本**可见（页面导入/网页内容注入路径、扩展通信、调试脚本等），任何脚本都能派发同名事件伪造 `tool`/`scope`（例如 `{tool: 'book-compose', scope: 'book:xxx'}` 或 `tool` 为数字/对象），从而无差别触发 BookCompose、ChatPanel、FeynmanPanel、LabChat、LabQuiz 的刷新逻辑，属于 IPC/事件边界的信任缺口；同时非字符串的 `tool`/`scope` 会带着被断言的虚假类型流入消费者，破坏 `detail.scope === \`book:${book.id}\`` 这类比较的可预期性。建议加运行时类型守卫（`instanceof CustomEvent` + `typeof === 'string'`），必要时再校验事件来源标记。

## 7. [security] `src/lib/export.ts:52`

```
const base = `${bookTitle} ${chapterTitle}`
    .replace(/[\\/:*?"<>|#%{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
```

文件名清洗不完整：1) 未过滤控制字符——`\s+` 会把换行折叠成空格，但 `\u0000`（NUL）及其他 C0 控制字符（如 `\u000b` 之外的部分）可能残留，主进程只做 `path.basename`，不会去掉这些字符，跨平台写文件存在失败/异常文件名风险；2) `.slice(0, 80)` 按 UTF-16 码元截断，若截断点落在 emoji 或生僻汉字的代理对中间，会留下孤立代理字符（经 JSON 序列化后变成 U+FFFD，文件名出现乱码）；3) 结尾的点号未处理，Windows/NTFS 会静默剥离尾部 `.`，导致文件名与预期不一致。建议先 `replace(/[\u0000-\u001f\u007f]/g, ' ')`，用 `Array.from(base).slice(0, 80).join('')` 截断，再 `replace(/[.\s]+$/, '')`。

## 8. [security] `src/lib/mermaid-graph.ts:4`

```
function escapeLabel(value: string, max = 28): string {
  const text = value.replace(/["|]/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
```

`escapeLabel` 只处理了 `"` 与 `|`，存在两个问题：
1) **注入/渲染破坏**：`node.label`、`node.role`、`edge.label` 都来自 SQLite 与 AI 生成内容（书名、批注、实体名），其中若包含反引号 ``` ` ```，会让调用方 `mermaidFence()` 生成的 ```mermaid 代码围栏提前闭合/嵌套，破坏导出的 Markdown，甚至插入其他语法；包含 `<`/`>` 时，本应用内因 `securityLevel: 'strict'` + `htmlLabels: false` 安全，但导出的 mermaid 源码被贴到第三方渲染器（默认 `htmlLabels: true`）时，标签里的 `<img onerror=...>` 会被当作 HTML 渲染，属于 XSS 面。
2) **截断健壮性**：`text.slice(0, max - 1)` 按 UTF-16 码元截断，遇到 emoji 等代理对会切出半个字符（渲染成乱码）；label 全为被替换掉的字符时返回空串，生成 `n0[""]:::book` 这类空标签节点。

## 9. [security] `src/lib/mermaid-html.ts:24`

```
const svg = await renderSvg(code.text())
      pre.replaceWith(`<div class="mermaid-diagram">${svg}</div>`)
      replaced = true
```

**XSS / 注入风险（纵深防御缺失）**：这里把 `renderSvg` 返回的字符串直接拼进 HTML 交给 cheerio 解析插入，等同于 innerHTML 语义——SVG 内若包含 `<script>`、`<foreignObject>`、`on*` 事件属性或 `javascript:` 链接，会原样进入导出页。导出页是自包含 HTML，用户通常会用浏览器打开甚至丢到静态托管（见 `blog-export.ts:59`），而 mermaid 源码可能来自导入的网页正文/剪藏，属于不可信输入。虽然默认实现 `renderMermaidSvg` 设置了 `securityLevel: 'strict'`，但 `renderSvg` 是可注入参数，本函数不应假设其输出一定安全。建议插入前做一次白名单清洗（移除 script/foreignObject、`on*` 属性、非 http(s)/data 的 href），并在注释中说明约定。

**同时缺少空结果校验**：`renderSvg` 返回空串/空白时仍会执行替换并置 `replaced = true`，导致原始代码块被一个空 div 顶掉，导出页里该图表内容彻底丢失（而 catch 分支只处理抛错的情况）；另外 `code.parent()` 在 cheerio 中可能是空集合，此时 `replaceWith` 是静默 no-op，但 `replaced` 仍被置真，返回的是重新序列化过的 HTML。建议显式校验后再替换。

## 10. [bug] `shared/ipc-schemas.ts:80`

```
onlyMissing: z.boolean().optional(),
      chapterIds: z.array(idSchema).max(2_000).optional(),
      skipReferences: z.boolean().optional(),
```

`chapterIds` 只限制 `.max(2_000)`，允许空数组；而 electron/ipc.ts:1138/2416 判定范围用的是 `Array.isArray(options?.chapterIds)`，即 `chapterIds: []` 会得到空 Set → `scope` 被过滤成空列表 → 「整本排版 / 整本生成 / 整本翻译」静默跑 0 章并返回成功，用户以为任务已启动。这与同文件 `chapterIdsArgs` 的 `.min(1, '至少选择一章')` 语义也不一致。建议这里同样加 `.min(1)`，让误传空数组在边界上就报错（或在注释里明确「空数组=不处理任何章节」并让 handler 显式区分 undefined 与 []）。

## 11. [bug] `shared/schemas.ts:152`

```
fontSize: z.number(),
  lineHeight: z.number(),
  paragraphSpacing: z.number(),
```

`fontSize` / `lineHeight` / `paragraphSpacing` 完全没有边界，`z.number()` 在 zod 3 中接受负数、0 与 `Infinity`。这里的 `readerStyleSchema` 不只是 UI 偏好校验，它嵌在 `formatArtifactSchema.style` 中，而 `electron/db.ts:690` 会把解析出的 `style` 直接 `saveBookStyle` 落库——AI 返回异常值（或损坏的历史 artifact）会把某本书的阅读样式永久写成不可读状态，且因为已落库而难以自愈。建议与同文件已加约束的 `letterSpacing`/`fontWeight`/`maxWidth` 保持一致，给出合理区间（可参考 `DEFAULT_READER_STYLE`）。

## 12. [bug] `shared/schemas.ts:184`

```
images: z.number().optional(),
  visionUsed: z.boolean().optional(),
```

`NoteReport`（`shared/types.ts:229/231`）还包含 `cached?: boolean` 与 `cachedTokens?: number`，这里没有声明。`z.object()` 默认剥离未知键，且 `satisfies z.ZodType<NoteReport>` 对“缺少可选字段”同样不会报错，因此这两个字段会在 `notesArtifactSchema.safeParse` 之后被静默丢弃——`electron/db.ts:655` 撤销笔记恢复时会用剥离后的 report 覆盖 `saveNoteReport`，缓存命中与省下的 token 统计就此丢失（与本项目“成本统计”目标直接冲突）。建议补齐字段；同时可考虑对这类“完整落库结构”的 schema 加 `z.strictObject` 或双向类型断言，让字段漂移在编译期暴露。

## 13. [bug] `shared/types.ts:977`

```
'kimi-k2.7-code',
      'claude-haiku-5-5',
```

`REFERENCE_AI_PRICING` 的键与 `PROVIDER_PRESETS.suggestedModels` 的模型 ID 存在不一致/缺失：本行的 `'kimi-k2.7-code'` 与下一行的 `'claude-haiku-5-5'`（价目表里写的是 `'claude-haiku-5.5'`）都没有对应条目；智谱预设里的 `'glm-4-plus'` 同样缺失。`electron/ai/usage.ts` 的 `priceOf()` 只做大小写不敏感的精确匹配（`pricing[model]` / key.toLowerCase 比较），匹配不到时 `estimateTokenCost()` 直接返回 0，因此这些模型被选用后统计页会显示「费用 0」，用户会以为免费而实际在扣费——属于静默的成本低估。建议统一 ID 命名规则（点号 vs 连字符只保留一种），并补齐条目；若能加上「价目表缺该模型时界面显示『未计价』而不是 0」会更安全。

## 14. [bug] `src/hooks/useBookTranslation.ts:48`

```
useEffect(() => {
    setInfo(null)
    setRunning(false)
    setProgress(null)
    void refresh()
  }, [bookId, refresh])
```

`running`/`progress` 完全依赖主进程推送的事件，切书或重新挂载时被无条件清零却不与主进程对账，会产生两类状态错误：
1. 全书任务仍在后台运行时切走再切回（或窗口刷新），此处把 `running` 置 false，Reader 里的入口按钮随之解禁，用户再点一次会走到 `electron/ipc.ts` 的 `previous?.abort()`，旧任务被中止并从头重跑，重复消耗 AI 额度与费用；
2. 反过来，如果 `book:translation:done` 因监听器注销窗口错过，`running` 会一直卡在 true，按钮永久禁用，用户无法重试。
建议挂载/切书时用 `bridge.listBackgroundTasks()` 查询 `kind === 'translate' && bookId === 当前书` 的任务快照来恢复 running/progress，而不是简单清零。

## 15. [bug] `src/hooks/useBookshelf.ts:95`

```
const progress = visible.length === 0 ? 0 : position >= 0 ? (position + 1) / visible.length : 0
        updateBook(bookId, { currentChapterId: meta.id, currentChapterIdx: meta.idx, progress })
```

这里有两个问题：1) 三元表达式嵌套（`visible.length === 0 ? ... : position >= 0 ? ... : 0`），不符合项目规范，可读性差；2) 更关键的是逻辑缺陷——当传入的 `meta` 是被隐藏的章节（`hidden: true`，例如从书签/笔记跳转或整理面板打开）时，`position === -1`，进度会被算成 0，随后 `updateBook` 把 `progress: 0` 写回书状态，等于把用户真实阅读进度清零（`bridge.setProgress` 已持久化了位置，但本地 BookSummary 的进度被覆盖，后续同步/展示都以它为准）。建议仅在章节确实可见时才更新 progress。

## 16. [bug] `src/hooks/useBookshelf.ts:129`

```
if (!target) {
          setChapter(null)
          helpers.resetNotes()
          helpers.notify({ kind: 'info', text: t('这本书的章节都被隐藏了，打开「整理」可以恢复。') })
          return null
        }
```

`openBookAt` 在“没有可用章节”分支只清了 `chapter`，没有清 `readerMarks`（`clearBook` 里是清的），上一本书/章节的高亮标注列表会残留在侧栏，指向已经不存在的章节，用户继续操作（编辑/导出标注）会作用于错位的上下文。下面的 `refreshBook` 中 `if (!target)` 分支同样缺这一步。

## 17. [bug] `src/hooks/useBookshelf.ts:177`

```
[actions, chapter?.id, openChapter],
```

依赖数组不完整：函数体里读取了 `chapter?.idx`（`const currentIdx = chapter?.idx ?? -1`），但 deps 只声明了 `chapter?.id`。当 `chapter` 内容被就地更新（AI 排版/翻译回写导致 idx 变化而 id 不变）时，`refreshBook` 仍是旧闭包，会用过期的 idx 去挑“当前或之后的章节”，可能把阅读位置跳回错误章节。直接把 `chapter` 放进 deps 更安全。

## 18. [bug] `src/hooks/useCoreMode.ts:16`

```
const [coreMode, setCoreMode] = useState(read)
```

`useCoreMode` 是「全局偏好」，但内部用独立的 `useState` 保存，状态只在当前组件实例内生效，没有任何订阅/同步机制。当前 App.tsx 只有一个消费点所以看不出问题，但一旦有第二个组件（或 electron/pdf.ts 打开的另一个窗口）也调用该 hook，各自会持有自己的副本：在一处切换后，另一处仍是旧值，UI 会长期不一致且很难排查。项目里 `src/lib/preferences.ts` 已经有 `notify()` + `subscribePreferences()` 以及主进程持久化（`bridge.saveUiPreferences`）的成熟机制，建议复用同样的模式：把读写抽成外部 store，用 `useSyncExternalStore` 订阅 `PREFERENCE_EVENT`（以及 `storage` 事件），并把该偏好纳入主进程偏好持久化。

## 19. [bug] `src/hooks/useFormatPanel.ts:57`

```
if (!job) {
          setBusy(false)
          return
        }
```

**重新接上时 `!job` 会错误地把 busy 置为 false（竞态）**

`publishAiJob` 是在 IPC handler 内部执行的，而本 hook 在 `await bridge.formatChapter(...)` 发出请求前就已 `setBusy(true)`。如果此时因切章/`resetFormatState` 触发本 effect（依赖 `attachKey`），`getChapterAiJobs` 可能仍返回 `format: null`，于是 `setBusy(false)` 把一个正在进行的排版任务的忙碌态清掉，进度提示消失。

建议仅在“本 hook 没有进行中的请求”时才覆盖 busy，例如用 ref 记录当前 pending token，`if (tokenRef.current === pendingTokenRef.current) setBusy(false)`。

## 20. [bug] `src/hooks/useFormatPanel.ts:67`

```
setBusy(false)
        if (
          job.status === 'error' &&
          job.error &&
          Date.now() - Date.parse(job.updatedAt) < 10 * 60 * 1000
        ) {
          setError(job.error)
        }
```

**接上逻辑漏掉 done 态、含硬编码时间窗、且 `Date.parse` 可能得 NaN**

1. `status === 'done'` 时只做了 `setBusy(false)`，没有恢复 `note`（主进程 done 的 `detail` 为 `完成 · N 字`），切章再切回后面板上看不到排版结果摘要，也拿不到撤销入口，`messages` 同样丢失。
2. `10 * 60 * 1000` 是与业务相关的魔法数，建议提为具名常量（如 `FORMAT_ERROR_TTL_MS`）并加注释说明“超过该时间的历史错误不再展示”。
3. 若 `job.updatedAt` 非合法 ISO 串，`Date.parse` 返回 NaN，比较结果为 false，错误被静默吞掉；建议显式处理 NaN。

```suggestion
        if (job.status === 'done') {
          setNote(job.detail)
          return
        }
        setBusy(false)
        const updatedAt = Date.parse(job.updatedAt)
        if (
          job.status === 'error' &&
          job.error &&
          (Number.isNaN(updatedAt) || Date.now() - updatedAt < FORMAT_ERROR_TTL_MS)
        ) {
          setError(job.error)
        }
```

## 21. [bug] `src/hooks/useFormatPanel.ts:166`

```
if (!confirmed) return
    tokenRef.current += 1
```

**`await confirmDialog` 之后未再校验章节上下文**

对话框打开期间用户可能已经切章（父组件随后还会调用 `resetFormatState`）。确认后仍会用闭包里的旧 `chapterId` 执行还原，`setChapter` 因 id 不匹配被跳过，于是出现“当前章节面板毫无变化，但另一章的正文已被还原 + 弹出‘已还原原文’”的误导行为。

建议在 await 之后校验当前仍为该章节（用 ref 保存最新 chapterId）：
```suggestion
    if (!confirmed) return
    if (chapterIdRef.current !== chapterId) return
    tokenRef.current += 1
```

## 22. [bug] `src/hooks/useFormatPanel.ts:186`

```
setChapter((current) =>
                  current && current.id === chapterId
                    ? { ...current, formattedHtml: undone.html, removed: [], chars: undone.chars }
                    : current,
                )
                notify?.({ kind: 'info', text: t('已撤销还原。') })
```

**撤销还原后 `removed` 被强制置空，与主进程状态不一致**

`undoChapterContent` 只返回 `html`/`chars`，这里把 `removed` 写成 `[]`，但被还原掉的其实是 AI 排版结果，其 `removed` 列表在库中可能非空。渲染层与 SQLite 出现分歧后，UI 上的“已移除内容”列表会凭空消失，且后续基于 `removed` 的写回会覆盖真实数据。

建议让 `undoChapterContent` 一并返回 `removed`，或在还原前把 `removed` 暂存到 ref 并在撤销时恢复。

另外这段 undo 逻辑与 `offerFormatUndo` 几乎完全重复（只有提示文案不同），建议把 `offerFormatUndo` 参数化为 `(id, doneText, beforeText)` 复用，避免两处各自演化。

## 23. [bug] `src/hooks/useGeneration.ts:51`

```
if (!chapterId) return
```

当 `chapterId` 变为 null（关闭书籍/切到无章节的视图）时直接 return，`generating`、`partial`、`error` 三个状态全部保留上一个章节的旧值。若此时后台仍在生成，界面会继续显示“生成中”进度条，用户可能在错误上下文下点击取消/重试。建议在 return 前显式清理：

## 24. [bug] `src/hooks/useGeneration.ts:58`

```
if (!job) {
          setGenerating(false)
          setPartial(null)
          return
        }
```

这里只重置了 `generating` / `partial`，没有 `setError(null)`。由于本 effect 依赖 `chapterId`，切章后若目标章节没有 AI 任务（走此分支）或任务状态为 done/cancelled/interrupted，上一个章节残留的错误文案会继续显示在新章节界面上——属于典型的渲染层状态串章 bug。

## 25. [bug] `src/hooks/useGeneration.ts:74`

```
Date.now() - Date.parse(job.updatedAt) < 10 * 60 * 1000
```

两个问题：1) `job.updatedAt` 由主进程/DB 提供，一旦缺失或格式非 ISO，`Date.parse` 返回 NaN，`NaN < 600000` 恒为 false，任务错误被静默吞掉，用户永远看不到失败原因；2) `10 * 60 * 1000` 是与业务绑定的“错误保留时长”，应提取为具名常量并加注释说明。另外该分支的非 error 状态（done/cancelled/interrupted）同样没有清空 `error`，配合上面的问题会造成错误提示残留。

## 26. [bug] `src/hooks/useGeneration.ts:79`

```
.catch(() => undefined)
    return () => {
      cancelled = true
    }
```

整个重新接回（attach）流程失败被完全吞掉：IPC  reject（例如主进程 handler 抛错、序列化失败）时界面表现为“没有在生成、也没有错误”，用户会以为后台任务丢了，进而重复触发 generate。至少应 `setError(messageOf(err))` 或 `notify` 一条可诊断的提示（其余两处 `.catch(() => undefined)` 同理）。

## 27. [bug] `src/hooks/useImportFlow.ts:62`

```
setImportOpen(false)
      await openBook(imported.id)
```

`handleImported` 里 `await openBook(imported.id)` 没有任何错误处理。调用方 `ImportDialog.chooseFile()` 是以 `if (book) onImported(book)` 方式调用且**未 await**，因此一旦 `openBook`（IPC）reject，会产生 unhandled promise rejection，用户看不到任何提示，且此时书籍已插入列表但界面未跳转，状态不一致。建议与 `handleMerged`/`handleSplit` 保持一致，捕获后用 `messageOf(err)` 提示。

## 28. [bug] `src/hooks/useImportFlow.ts:105`

```
setBooks(await bridge.listBooks())
      notify({
        kind: 'info',
        text: `${t('已导入')} ${result.books.length} ${t('本书的')} ${result.highlights} ${t('条划线。')}`,
      })
      setImportOpen(false)
      if (result.books.length === 1 && result.books[0]) await openBook(result.books[0].id)
```

`handleHighlightsImported` 完全没有错误处理：`await bridge.listBooks()` 或 `openBook()` 失败时会直接抛出（调用方若不 await 就是 unhandled rejection），既没有给用户错误提示，`setImportOpen(false)` 又排在 await 之后，导致弹窗卡在打开状态。同时此处文案用多个 `t()` 片段拼接，英文语序/单复数无法正确表达（项目 `i18n.ts` 已提供 `countUnit`）。

## 29. [bug] `src/hooks/useNavigation.ts:74`

```
const target = await openBookAt(related.bookId, related.chapterId)
      if (target) setPendingNoteId(related.id)
```

**异步动作缺少错误处理（unhandled rejection + 静默失败）**：本 Hook 对外暴露的所有导航动作（`openRelatedNote` / `openSearchResult` / `openMapBook` 等）内部都会 `await` 走 IPC 的 `openBook` / `openBookAt` / `openChapter`，但只有下面深链的 `useEffect` 做了 try/catch + `notify`。当书已被删除、章节文件缺失或主进程 reject 时，由于接口签名是 `Promise<void>`，调用方组件通常也不会 catch，结果是 unhandled rejection，用户点了没有任何反馈；且此时 `setMainView('reader')` 已执行，界面会停在"空阅读器"状态。建议统一包 try/catch 并 `notify({ kind: 'error', text: messageOf(err) })`，与深链处理保持一致（可抽一个 `runSafely(fn)` 私有helper）。

## 30. [bug] `src/hooks/useNavigation.ts:80`

```
const openSearchResult = useCallback(
```

**连续触发时的竞态**：这些动作可被连续调用（快速点击多条搜索结果、深链与手动导航同时发生、`openLibraryNote` 转发到 `openSearchResult`），而中间步骤都是异步 IPC。若先发出的请求后返回，会用过期的 book/chapter 参数覆盖最新一次导航结果，并把上一次的 pendingNoteId 作用到新打开的书上。建议用一个 `useRef` 递增的 requestId，在每个 `await` 之后校验仍是最新一次调用再落 state（或加 in-flight 互斥）。

## 31. [bug] `src/hooks/useNavigation.ts:93`

```
if (book?.id === result.bookId) {
        const meta = chapters.find((item) => item.id === result.chapterId)
        if (meta) await openChapter(book.id, meta, chapters)
        if (result.type === 'note') setPendingNoteId(result.id)
        return
      }
      const target = await openBookAt(result.bookId, result.chapterId)
      if (result.type === 'note' && target) setPendingNoteId(result.id)
```

**静默失败并可能留下悬挂的 pendingNoteId**：当 `chapters` 中找不到目标章节（章节列表尚未加载完成，或该章节已被移入回收站）时，代码仍然执行 `setPendingNoteId(result.id)` 并 `return`——用户看不到任何变化，而这个 pendingNoteId 会残留在 state 中，等之后该章节因别的原因被打开时被意外消费，造成"莫名跳到某条笔记"的错误定位。同理，跨书分支里 `openBookAt` 返回 `null`（打开失败）时也没有任何提示。建议 meta 不存在时提前 return + 给出提示，不要设置 pendingNoteId。

## 32. [bug] `src/hooks/useNavigation.ts:188`

```
}, [notify, openBook, openSearchResult, setMainView, setScrollTarget])
```

**深链监听被频繁重注册，存在丢事件窗口**：effect 依赖 `openSearchResult`，而后者依赖 `book` 与 `chapters`——每次切章/加载章节列表都会产生新引用，导致 `ipcRenderer.removeListener` + `on` 高频来回切换；在"卸载旧监听 → 注册新监听"之间到达的 `app:deep-link` 事件会被直接丢弃（macOS 点击外链正是低频但要求可靠送达的场景）。建议把最新的 actions 存入 ref，effect 只在挂载时订阅一次并在 unmount 时清理。另外 `ReadingApi.onDeepLink` 的类型已声明返回 `() => void`，下面的 `typeof unsubscribe === 'function'` 属于多余防御。

## 33. [bug] `src/hooks/useNoteActions.ts:56`

```
const created = await bridge.createNote(draft)
      if (book) await refreshNotes(book.id, chapter?.id ?? null)
```

**刷新目标与闭包过期（medium）**：两个问题：1) 刷新用的是当前 `book.id` / `chapter?.id`，而不是 `draft.bookId` / `draft.chapterId`。一旦调用方提交的 draft 指向别的书或别的章节（如边注/跨书入口），新笔记不会出现在任何列表里，用户会以为“笔记没保存上”。2) `await bridge.createNote` 之后用户可能已经切换了书/章节，此时仍用旧闭包里的 `book`/`chapter` 去 `refreshNotes`，会把旧书的笔记集覆盖写进当前视图，造成列表串台。建议以 draft 为准，并在 await 后用 ref 校验当前 book/chapter 是否仍是发起请求时的那一个，不一致则跳过刷新。

## 34. [bug] `src/hooks/useNoteActions.ts:93`

```
if (book?.id === ownerId && (!targetChapterId || chapter?.id === targetChapterId)) {
        await refreshNotes(ownerId, chapter?.id ?? null)
      }
```

**状态遗漏（medium）**：这里的守卫把“整本书笔记列表（allNotes）”的刷新也一并跳过了。当 `targetBookId === book.id` 但 `targetChapterId` 是本书的另一章时，新笔记既不在 `notes`（当前章）里，也不在 `allNotes`（整本书）里，用户切到“全部笔记/书架视图”会看不到刚保存的笔记，直到重新加载。建议书级一致时无条件 `refreshNotes`（章节参数按是否同章决定传 `targetChapterId` 或 `null`），或至少对 `allNotes` 做本地追加，保证刚写入的笔记不“丢失”。

## 35. [bug] `src/hooks/useNoteActions.ts:120`

```
const updated = await bridge.updateNote(noteId, patch)
      patchNote(updated)
```

**异步错误处理缺失（medium）**：`updateNote`、`createNote`、`saveTutorNote`、`saveMarginNote`、`saveLabReport` 都把 `bridge` 抛出的原始 IPC 错误直接冒泡给调用方，而调用方并未全部 catch（例如 `NotesPanel.addNote` 里 `await onCreate({...})` 没有 try/catch），结果是 unhandled rejection + 用户点了“保存”却没有任何反馈，编辑内容还可能丢失。本文件内 `expandNote`/`removeNote` 已经做了 `notify({ kind: 'error', text: messageOf(err) })`，建议这些方法也统一 try/catch 后 `notify` 并继续抛出（或返回成功标志），保证错误提示一致。

## 36. [bug] `src/hooks/useNoteActions.ts:128`

```
await bridge.deleteNote(noteId)
      if (book) await refreshNotes(book.id, chapter?.id ?? null)
```

**删除后 UI 不同步（medium）**：与 `createNote` 同样问题：删除成功后只刷新当前 `book` 的列表；若 `book` 为 null（在库/全局笔记入口删除）则 `notes`/`allNotes` 仍保留这条已删除笔记，用户再点一次就是“删不掉的笔记”，甚至可能重复触发撤销提示。另外 `await bridge.deleteNote` 期间用户可能已切书/切章，闭包里的旧 `book`/`chapter?.id` 会把旧书的数据覆盖进当前视图。建议删除后先本地 `setNotes/setAllNotes` 过滤掉该 id，再按笔记自身 bookId/chapterId 刷新。

## 37. [bug] `src/hooks/useNoteActions.ts:160`

```
// 延伸可能跑在别的章节上；只刷新这条笔记所属章节的报告，避免把计数加到当前章节上。
        if (targetChapterId) {
```

**注释与实现不符（medium）**：注释说“只刷新这条笔记所属章节的报告”，但 `targetChapterId` 取的是当前打开章节 `chapter?.id`，并不是这条笔记的 `chapterId`。在跨章/全部笔记视图里点“延伸”时，刷新的是被当前章节的报告，既漏更新笔记真实所属章节的统计，又白白多打一次 `getChapter` IPC。由于本 hook 没有拿到 `notes`/`allNotes`，无法反查笔记的 chapterId——建议把 `note`（或 `noteBookId`/`noteChapterId`）随 `expandNote` 一起传入，用笔记自身的 bookId/chapterId 判断是否需要刷新。

## 38. [bug] `src/hooks/useNoteStore.ts:24`

```
bridge.listNotes(bookId),
    ])
```

两个 listNotes 调用没有任何错误处理：任一 IPC reject（数据库忙/损坏、章节被删除等）都会让 Promise.all 整体失败，本 hook 直接把异常抛给调用方。而调用方并不统一：openChapter 有 try/catch，但 useBookshelf.refreshBook（第 152-178 行）里的 await helpers.refreshNotes(...) 没有 catch，会产生 unhandled rejection，用户既看不到提示，界面还停留在“章节已切换但笔记仍是上一章”的错误状态。建议在 hook 内 try/catch，保证失败时状态一致（例如同时 resetNotes）并把错误以回调/返回值形式交给调用方，同时给出用户可读的提示。

## 39. [bug] `src/hooks/useNoteStore.ts:26`

```
setNotes(chapterNotes)
    setAllNotes(all)
  }, [])
```

两个 listNotes 调用没有任何错误处理：任一 IPC reject（数据库忙/损坏、章节已被删除等）都会让 Promise.all 整体失败并把异常直接抛给调用方，而调用方并不统一——useBookshelf.refreshBook（约 175 行）里的 await helpers.refreshNotes(...) 就没有 catch，会产生 unhandled rejection，用户看不到任何提示，界面还停在“章节已切换但笔记仍是上一章”的错误状态。建议在 hook 内 try/catch，保证失败时状态一致（例如同步 resetNotes 或保留旧数据并明确标记），并通过回调/返回值把可读的错误信息交给调用方提示。

## 40. [bug] `src/hooks/useNoteStore.ts:26`

```
setNotes(chapterNotes)
    setAllNotes(all)
  }, [])
```

两次 listNotes 调用没有任何错误处理：任一 IPC 失败（数据库忙或损坏、章节已删除）都会让 Promise.all 整体 reject 并直接抛给调用方，而调用方并不统一，useBookshelf.refreshBook 里的 await helpers.refreshNotes 就没有 catch，会产生未处理的 rejection，用户看不到提示，界面还停留在章节已切换但笔记仍是上一章的错误状态。建议在 hook 内 try/catch，保证失败时状态一致，并把可读的错误信息交给调用方提示。

## 41. [bug] `src/hooks/useOrganize.ts:42`

```
const resetOrganize = useCallback(() => {
    setOrganizeOpen(false)
    setSuggestions([])
    setClassifyMode(null)
    setClassifyError(null)
  }, [])
```

`resetOrganize` 的注释声明"切书时清掉上一本的分类结果和整理面板",但实现漏掉了 `chapterTrashOpen` 和 `classifying`:
- 切书时若章节回收站弹窗正处于打开状态,它会继续留在屏幕上;而 IPC `chapters:trash-list` 是不带 bookId 的全局列表,用户在新书的上下文里对旧书章节做还原/彻底删除,容易误操作。
- `classifying` 未重置,虽然当前依赖 `finally` 兜底,但一旦后续加入请求取消逻辑(配合上一条竞态修复)就会出现状态残留。
注释与实现不一致也会误导后续维护者,建议补齐并同步注释。

## 42. [bug] `src/hooks/useOrganize.ts:60`

```
} catch (err) {
      setClassifyError(messageOf(err))
    } finally {
```

分类失败的分支只写入 `classifyError`,没有清掉上一次成功留下的 `suggestions` 与 `classifyMode`。结果是:面板同时显示"分类失败"提示和上一轮(甚至可能是上一本书)的章节建议,用户此时点"应用"就会把过期的 hidden/kind 标记写进当前书,造成静默的错误分类。失败时应当把结果集一并清空,让 UI 回到"无建议"状态。

## 43. [bug] `src/hooks/useReaderSession.ts:76`

```
const refreshBookmarks = useCallback(async (bookId: string) => {
    try {
      setBookmarks(await bridge.listBookmarks(bookId))
    } catch {
      setBookmarks([])
    }
  }, [])
```

这里把 IPC 失败静默吞掉，并且用 `setBookmarks([])` 覆盖，导致两个问题：1) 与同文件其它 catch 分支（createReaderMark / clearReaderMarks / createReaderBookmark 都会 notify）风格不一致，用户完全不知道书签读取失败；2) 读取失败时把已经展示给用户的书签清空，看起来像“书签丢了”。另外快速切换书籍时并发调用存在 stale 覆盖风险（先发后返回的旧结果覆盖新结果）。建议保留旧数据 + 提示错误，并用请求序号守卫。

## 44. [bug] `src/hooks/useReaderSession.ts:128`

```
const listenChapter = useCallback(
    (text: string) =>
      setListen({
        title: `${t('朗读')} · ${chapter?.title ?? ''}`,
        text,
      }),
    [chapter?.title],
  )
```

`listen` 的类型里带了 `scope`，ListenPanel 正是用 `scope` 作为 localStorage 键来保存/恢复朗读进度（readResumeIndex/saveResumeIndex）。App.tsx 里另一处整章朗读传了 `scope: chapter.id`（第 1042 行），而这里作为主要入口的 `listenChapter` 没传 scope，导致经该 hook 触发的整章朗读不会记录续读位置，重开面板只能从头播，行为随入口不同而不一致。

## 45. [bug] `src/hooks/useReaderSession.ts:147`

```
await openChapter(book.id, meta, chapters)
        setPendingNoteId(note.id)
        return
```

`openChapter` 内部已经 catch 掉所有异常并只弹 toast（见 useBookshelf 的 `bridge.getChapter` 分支），因此章节加载失败时这里依然会继续执行 `setPendingNoteId(note.id)`，把“待聚焦笔记”挂到一个根本没打开的章节上：effect 里的 pendingNoteId 无法被 notes 命中而长期残留，用户以为已经跳到了笔记。建议让 openChapter 返回成功标志（或返回章节内容），失败时中止后续定位并提示。

## 46. [bug] `src/hooks/useReaderSession.ts:189`

```
await openChapter(book.id, meta, chapters)
      setPositionTarget({ chapterId: bookmark.chapterId, ratio: bookmark.scrollRatio, key: Date.now() })
```

与 openNote 同样的问题：`openChapter` 失败不会抛错，这里仍会下发 `positionTarget`。结果是章节实际没打开（或仍是旧章节），却把目标 chapterId/scrollRatio 推给了定位逻辑，出现“跳到错误章节/错误位置”的静默错位；对书签这类进度型操作尤其容易被用户当成阅读进度丢失。建议按 openChapter 的返回值判定成功后再设置定位。

## 47. [bug] `src/hooks/useReaderStyle.ts:80`

```
useEffect(() => () => flush(), [bookId, flush])
```

切书/卸载时会走这个 cleanup，但缺少页面被直接销毁时的兜底：Electron 退出（Cmd+Q / 窗口直接关闭）不会触发 React 卸载，`useBookshelf` 里也没有注册任何 `beforeunload`/`pagehide`/`visibilitychange` 处理器。因此用户最后一次排版改动若落在 250ms 防抖窗口内就会丢失。建议在本 hook 内补一个 `window.addEventListener('pagehide', flush)`（或 `visibilitychange` 时 flush）作为兜底。另外这里的魔法数字 250 建议提成具名常量 `STYLE_SAVE_DEBOUNCE_MS`。

## 48. [bug] `src/hooks/useReaderStyle.ts:87`

```
pendingSave.current = { bookId, style: next }
        if (styleSaveTimer.current !== null) window.clearTimeout(styleSaveTimer.current)
```

在 `setReaderStyle` 的 updater 函数内部写 ref 并调度定时器违反了「updater 必须是纯函数」的约束。React 18 的 StrictMode 会刻意双调用 updater，并发渲染中断时也可能丢弃某次调用，届时 `pendingSave.current` / `styleSaveTimer` 记录的 style 可能与真正提交的 state 不一致，甚至把一次未提交的样式写入磁盘。正确做法是 updater 只负责计算 next state，把持久化交给副作用：新增一个 `useEffect(() => { if (!bookId) return; pendingSave.current = { bookId, style: readerStyle }; ... }, [readerStyle, bookId])`，并保留 250ms 防抖。

## 49. [bug] `src/hooks/useRename.ts:52`

```
if (!renameTarget) return
      const title = value.replace(/\s+/g, ' ').trim()
      if (!title) throw new Error(t('标题不能为空。'))
```

**保存流程缺少错误处理与统一的校验语义**

1. `saveRename` 内三次 `await bridge.*` 调用完全没有 try/catch,也没有日志。`RenameDialog.submit()` 只是把 `err.message` 原样渲染到 `inline-error` 中,一旦 IPC 层抛出的是 Electron/序列化/主进程堆栈类信息,用户会直接看到技术性原始错误,不符合“异步函数必须给出友好错误提示”的规范;建议在 hook 层区分“校验失败”和“写入失败”,写入失败时包装为 `t('保存失败,请稍后重试。')` 并 `console.error` 保留原始错误。
2. `if (!renameTarget) return` 属于静默失败:调用方(对话框)会认为保存成功并执行 `onClose()`,用户的编辑内容被无声丢弃。建议抛错或返回布尔值让调用方保持对话框打开。
3. 这里的空白归一化与空值校验和主进程 `cleanTitle()`(electron/db-books.ts)重复实现,但文案不一致:主进程按类型报“书名/章节名/分篇名不能为空”,而此处统一报“标题不能为空。”;同时 200 字上限只在主进程校验,渲染端完全依赖 `RenameDialog` 的 `maxLength`,一旦 hook 被其他入口复用就会出现两种风格的报错。建议按 `renameTarget.kind` 生成与主进程一致的标签文案,或抽成共享常量。

## 50. [bug] `src/hooks/useRename.ts:73`

```
await bridge.renamePart(renameTarget.bookId, renameTarget.partIndex, title)
      setChapters((current) =>
        current.map((item) => (item.partIndex === renameTarget.partIndex ? { ...item, partTitle: title } : item)),
      )
```

**分篇重命名的乐观更新未按书籍作用域,可能污染另一本书的章节状态**

主进程 `renamePart` 是按 `book_id + part_index` 精确更新的,但紧随其后的 `setChapters` / `setChapter` 作用于“当前打开书籍”的 React state,没有校验 `renameTarget.bookId` 是否仍等于 options 里的 `bookId`。`partIndex` 在不同书籍之间会重复(0、1…),因此若在对话框打开期间发生了书籍切换或章节列表重载(chapters 已被替换为另一本书的数据),保存成功后会把这本分篇名写进另一本书所有同 `partIndex` 的章节上,直到重新加载才恢复,属于典型的渲染端状态错乱。

建议保存前做一次作用域判断(记得把 `bookId` 加入 `useCallback` 依赖),并考虑给 `{ kind: 'chapter' }` 变体也携带 `bookId`,以便上方 `renameChapter` 分支能做同样校验——目前 `ChapterMeta` 不含 `bookId`,该分支也无法判断目标章节是否还在当前列表中。

## 51. [bug] `src/hooks/useShare.ts:115`

```
const shareCurrentBook = useCallback(async () => {
    if (!book) return
    try {
      const all = await bridge.listNotes(book.id)
```

`shareCurrentBook` 是唯一的异步入口，但没有在飞/重入保护：用户连点「分享本书」会并发发起多次 `bridge.listNotes`，且返回顺序不保证——若期间用户切换了书籍，先发起的请求后返回时仍会 `setShareTarget`，弹出的是旧书卡片，覆盖掉新一次的交互结果（属于会丢失用户操作的渲染层状态竞态）。另外整个 await 期间 UI 无任何 loading 反馈。建议用一个 `pendingRef`（或记录请求对应的 `book.id`，回调时比对当前 book）做丢弃+防重入。

## 52. [bug] `src/hooks/useShare.ts:123`

```
const cards = (points.length > 0 ? points : fallback).slice(0, 4).map((note) => {
        const title = noteDisplayTitle(note).slice(0, 60)
```

这里有两个问题：
1）4/60/120 是与分享卡版式强相关的业务数字，直接硬编码在函数体内（同文件其他限制如笔记上限 12 在 NotesLibrary 中也是裸写），建议提为具名常量（如 `MAX_BOOK_CARDS`/`CARD_TITLE_LIMIT`/`CARD_BODY_LIMIT`）并注明与版式的对应关系。
2）`slice(0, 4)` 与渲染端不一致：`share-card.ts` 绘制 book 模板时是 `book.cards.slice(0, compact ? 2 : 3)`，第 4 条永远不会出现；而 `drawStat(..., String(book?.cards.length ?? 0), t('知识点'))` 直接把 `cards.length` 当成「知识点」总数展示，导致分享图上的知识点数被截断为最多 4，与 `points.length`（真实知识点数量）严重不符——这是对外发布图片上的错误数据。建议 ShareBook 增加 `pointCount: points.length` 之类的真实统计字段，并让本文件的卡片上限与渲染端常量对齐。

## 53. [bug] `src/hooks/useShare.ts:125`

```
const detail = titleRepeatsContent(note) ? (note.role ?? note.quote ?? '') : note.content
```

当 `titleRepeatsContent(note)` 为 true 时，正文取 `note.role ?? note.quote ?? ''`。但 `role`、`quote` 在库里都是 `string | null`（用户手动卡片、AI 未填 role 的 point/claim 都很常见），此时 detail 为空串，最终卡片变成 `{ title: 正文前 60 字, content: '' }`。而 `share-card.ts` 的 book 模板对空 body 只是用 `Math.max(..., 76)` 兜底高度，并不会补内容，于是分享图上会出现一块「只有标题、正文空白」的卡片，且 `findKeyPhrase('')` 也拿不到强调短语。建议至少回退到 `note.content`（可先剥掉与标题重复的前缀），或在 map 之后 `filter((card) => card.content)`。

## 54. [bug] `src/hooks/useTasks.ts:23`

```
.filter((item): item is BackgroundTask => Boolean(item) && typeof item === 'object')
      .filter((task) => shouldRestoreTask(task.status))
```

**健壮性**：`Boolean(item) && typeof item === 'object'` 并不能保证它是 `BackgroundTask`（数组、`{}`、缺字段的对象都能通过），随后却直接当作 `BackgroundTask` 放进 state 并交给 TaskCenter 渲染 `task.title`/`task.detail`、读取 `task.retry` 去发起重试。localStorage 内容可被旧版本结构或手工篡改污染，这里应当逐字段校验/归一化（`id`/`kind`/`status` 为字符串、`done`/`total` 为有限数字、`retry` 结构合法），否则可能出现 `undefined` 渲染或带着非法参数调用 IPC 重试。

## 55. [bug] `src/hooks/useTasks.ts:127`

```
? [{ chapterId: job.chapterId, title, message: job.error }]
```

**Bug**：这里的 `title` 是上面拼出来的“任务标题”（如 `读薄 · 第三章`），而不是章节名。`TaskFailure.title` 会被 TaskCenter 直接渲染成 `<strong>{failure.title}</strong>`，`failureSummary()` 也会拼成 `「读薄 · 第三章」`，出现前缀重复。应使用 `job.title`。

顺带一提：`electron/ai/jobs.ts` 落库时用的就是 `title: job.title`，两条数据源在这里不一致。

## 56. [bug] `src/hooks/useTasks.ts:194`

```
const task = taskFromRecord(record)
        const index = next.findIndex((item) => item.id === task.id)
```

**重复 id 的数据源互相覆盖**：单章 AI 任务在 `electron/ai/jobs.ts` 里是以 `job.id`（`ai-notes:xxx` 等）写入 background_tasks 的，和 `mergeAiJobs` 产生的是同一个 id；而持久化记录只在状态变化时落盘、`done` 只有 0/1。于是当 `onNotesDone`/`onTranslateDone` 里调用 `refreshDurableTasks()` 时，这份粗粒度的记录会覆盖正在进行的单章任务，把实时进度/`detail` 回退成 `已完成 0/1 节`，并换上另一套 retry 参数。

建议：合并前跳过 `jobStatusRef` 中仍为 `running` 的 id，或按 `updatedAt` 取较新的一份，避免“后到的旧数据”覆盖实时状态。

## 57. [bug] `src/hooks/useTasks.ts:214`

```
jobStatusRef.current.set(job.id, job.status)
        if (job.status !== 'running' && job.status !== 'error') continue
```

**状态回退/竞态**：`listAiJobs()` 是异步快照，返回时可能已经晚于 `onAiJobUpdate` 推送的终态事件（挂载时监听器在下一个 effect 才注册，这个窗口很容易命中）。这里无条件 `set` + `unshift`，会把已经 `done/error` 的任务重新写成 `running`，并且没有后续事件来纠正，任务中心就会一直显示“进行中”；同时丢失终态的失败信息。

建议用 `job.updatedAt`（或本地递增序号）做单调守卫：`if (previous && previous >= job.updatedAt) continue`，只接受比已知状态更新的快照。

## 58. [bug] `src/hooks/useTasks.ts:405`

```
localStorage.setItem(TASKS_KEY, JSON.stringify(tasks.slice(0, 6)))
```

**持久化设计问题**：`tasks` 里存的是已经过 `t()` 拼接的展示文案和当次会话算出来的 `retry` 参数。下次启动恢复时：①切换语言后这些任务仍是旧语言文案；②章节/书本可能已被删除，但 `retry.chapterIds`、`composeOptions` 仍按旧值展示并提供“继续”，重试会打到不存在的目标。

建议只持久化最小可推导字段（`id`/`kind`/`status`/`done`/`total` + 原始 meta），文案在渲染时重新生成，`retry` 在使用前校验书本与章节是否仍存在。

## 59. [bug] `src/hooks/useTranslation.ts:77`

```
translatedHtml: event.html || current.translatedHtml,
```

`event.html || current.translatedHtml` 会把“新译文文本 + 旧译文 HTML”混在一起写回，属于状态一致性问题（本项目里 `src/components/Reader.tsx:1317` 优先渲染 `translatedHtml`，因此用户看到的仍是旧译文）。

触发场景很明确：主进程在非强转分支会发送 `html: chapter.translatedHtml ?? ''`（electron/ipc.ts:1307-1312），强转结果也可能只有纯文本；此时新 `translatedText` 已更新，而 `translatedHtml` 保留上一轮内容，`translatedAt` 与展示内容不再对应。此外这个“兜底旧值”的意图没有任何注释，后续维护者很难判断是刻意为之还是遗漏。

建议：以事件为准直接覆盖（`translatedHtml: event.html`），或仅当 `event.text` 为空时才保留旧值，并补一行注释说明原因。

## 60. [bug] `src/hooks/useTranslation.ts:87`

```
const message = event.message
      if (/abort|cancel/i.test(message)) return
```

用正则匹配文案来判断“用户主动取消”并不可靠，而且与主进程实际下发的消息不匹配。

主进程在 aborted 分支发送的是中文文案 `'翻译已取消'`（electron/ipc.ts:1375-1380），`/abort|cancel/i` 完全匹配不到；同理 provider 侧抛出的中文“请求已中断/已取消”也会被漏掉。一旦这条消息到达渲染进程，用户只是点了“取消”，却看到一条红色错误条 + 错误 toast（并且 `error` 会一直保留到下次操作）。反过来，如果将来某条真实错误里含英文 “cancel”（如 "Cancelled by upstream"），又会被误吞。

建议改为结构化标记：让主进程事件带 `cancelled?: boolean`（或 `code: 'cancelled'`），此处判断 `if (event.cancelled) return`；若必须沿用文案，至少加上中文关键字并加注释说明耦合。

## 61. [bug] `src/hooks/useTranslation.ts:111`

```
try {
        await bridge.translateChapter(chapterId, force ? { force: true } : undefined)
      } catch (err) {
```

`translating` 的复位完全依赖 `chapter:translated` / `chapter:translation:error` 事件：`bridge.translateChapter` 在主进程是“立即返回”的（electron/ipc.ts:1339 起用 `void (async () => …)()` 跑后台任务），await 结束并不代表任务完成，所以这里 try 成功之后不做任何处理。

一旦事件丢失或时序错开——例如监听 effect 因 `notify`/`setChapter` 身份变化重新订阅的间隙内事件恰好送达、窗口刷新、或后台任务被全书翻译逻辑（electron/ipc.ts:1300）在事件发出前中止——UI 就会永久停留在“翻译中”，进度条不再更新，用户只能切章恢复。

建议增加兜底：订阅 `bridge.onAiJobUpdate` 以 job 状态为准做校正（status 为 done/error/cancelled 时复位 `translating`/`progress`），或在 `getChapterAiJobs` 重连逻辑之外加一个轮询/超时保护。

## 62. [bug] `src/hooks/useTranslation.ts:129`

```
const cancel = useCallback(async () => {
    if (!chapterId) return
```

`cancel()` 的 IPC 调用没有错误处理：若 `chapters:translate-cancel` invoke 失败（发送方已销毁、参数校验异常等），Promise 会 reject，此时 `setTranslating(false)`/`setProgress(null)` 被跳过，UI 仍停留在“翻译中”，同时由于调用方通常是 `void cancel()`（返回 `Promise<void>` 但无 catch），会产生 unhandled rejection。

另外这里与下一条问题相关：主进程取消路径不会再回发事件，所以状态复位只能依赖本函数，务必保证清理逻辑一定执行。

## 63. [bug] `src/lib/audio-export.ts:125`

```
const bytes = base64ToBytes(segment.base64)
      const arrayBuffer = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(arrayBuffer).set(bytes)
      const decoded = await context.decodeAudioData(arrayBuffer)
```

错误处理不够健壮：`base64ToBytes`（`atob` 遇到非法 base64 抛 `InvalidCharacterError`）和 `decodeAudioData`（抛 DOMException "Unable to decode audio data"）在长章节循环里任一段失败都会中断整次导出，而抛出的是浏览器原生英文文案，既没有本地化也没有指明是第几段。调用方 ListenPanel 只是剥掉 `Error:` 前缀直接展示，用户无法判断是哪句音频损坏、也无法重试单段。建议按段捕获并抛出带序号（可带 mime）的本地化错误。

## 64. [bug] `src/lib/blog-export.ts:58`

```
const rendered = withAnchors(renderToStaticMarkup(createElement(Markdown, { text: args.markdown })))
```

导出页是纯静态 HTML（全文没有任何 `<script>`，仅一段 JSON-LD），但这里把应用内交互态的 `Markdown` 渲染结果原样内联：
- `Markdown.tsx:75` 的 wiki 链接会渲染成 `<button class="wiki-link">`（带 `onClick`），在导出页里是个完全无反应、也没有样式（本页 CSS 无 `.wiki-link`）的按钮；
- `Markdown.tsx:80-92` 的 `#` 锚点依赖 JS `scrollIntoView`，静态页里点击会跳到不存在/错误的 id；
- `withAnchors` 只给 h2/h3 生成 `section-N` id，既不与已有 heading id 冲突检测，也与上述 `#` 链接对不上。
建议在 `withAnchors` 里做一次降级处理：`button.wiki-link` 替换为纯文本，`a[href^="#"]` 重写为已生成的锚点 id（或去掉 href）。

## 65. [bug] `src/lib/blog-export.ts:82`

```
headline: args.bookTitle,
    description,
```

JSON-LD 里的 `description` 用的是已经过 `escapeHtml` 的值（同一变量服务于 meta 属性），导致结构化数据出现 `&amp;`/`&quot;` 这类双重转义，抓取方（微信/搜索引擎）拿到的摘要带实体码；而同一对象里的 `headline`、`author`、`image` 又是未转义的原始值——两种策略混用，语义不一致。JSON-LD 只需保证 `</script>` 不能逃逸（已由 `.replace(/<`/g,'\\u003c')` 覆盖），应直接传原始文本。

## 66. [bug] `src/lib/book-compose.ts:29`

```
sourceChapters: Number(parsed.sourceChapters) || 0,
        sourceChars: Number(parsed.sourceChars) || 0,
        outputChars: Number(parsed.outputChars) || parsed.markdown.length,
        durationMs: Number(parsed.durationMs) || 0,
```

数值字段用 `Number(x) || 0` 宽松转换，存在两类问题：1）`Number(true) === 1`、`Number([12]) === 12` 等隐式转换会让非数值类型蒙混过关；2）负数与非有限值不会被拦截（`Number(-5) || 0 === -5`、`Infinity` 同理），可能把负的 `sourceChars`/`durationMs` 渲染到 UI 上并随 `saveArticle` 回写数据库。另外 `outputChars` 在 `parsed.outputChars === 0` 时会被静默替换成 `markdown.length`，掩盖了真实的 0 值。建议统一走一个带 `Number.isFinite` 与非负钳制的读取助手。

## 67. [bug] `src/lib/book-compose.ts:37`

```
options: parsed.options ?? { length: 'tight', voice: 'calm' },
```

`options` 直接信任反序列化后的数据，没有做枚举校验。`Partial<BookComposeResult>` 只是编译期断言：历史版本或损坏数据里的 `{}`、`{ length: 'normal', voice: null }` 都是真值，会绕过 `??` 默认值直接流入返回对象，导致类型声明中的 `'tight' | 'full'` / `'calm' | 'personal' | 'sharp'` 约束在运行时失效（UI 的 length/voice 选择项渲染为未选中，再保存时又把这些非法值写回 SQLite）。同时 `{ length: 'tight', voice: 'calm' }` 这一默认值在本函数中重复出现两次（本行与兜底分支），属硬编码重复，建议抽成模块常量 + 归一化函数。

## 68. [bug] `src/lib/bridge.ts:14`

```
const api = window.api as unknown as Record<string | symbol, unknown>
    const value = api[property]
```

`window.api` 在运行时可能不存在（Storybook / node:test 环境、preload 注入失败，以及 `src/stories/*.stories.tsx` 里 `const previous = window.api` 卸载时被还原成 `undefined` 之后的再次访问）。此时这里会抛出 `TypeError: Cannot read properties of undefined (reading 'listBooks')`，调用栈落在 Proxy trap 内部，排查时看不出是哪个 bridge 方法、哪个页面出问题。`src/main.tsx` 的启动兜底只覆盖首屏一次，不能保证后续访问时 `window.api` 仍在。`has` trap 里的 `property in (window.api as unknown as object)` 同样会抛错。建议显式判空并抛出带属性名的可读错误（或按 stub 的做法返回 no-op）。

## 69. [bug] `src/lib/citation.ts:25`

```
return `${author || 'thinread'}${clean(meta.year) || 'nd'}${title || 'book'}`.slice(0, 64)
```

`citationKey` 对 author、title 都用 `[^\p{L}\p{N}]` 做了清洗，但拼接进 key 的 `clean(meta.year)` 是未净化的原始元数据。若导入的年份是 "1998, 2003"、"n.d." 或带 `#`/`%`/大括号（网页元数据里很常见），生成的 `@book{Smith1998, 2003book,` 会因逗号提前终止 key，导致整条 BibTeX 记录结构损坏。另外建议只提取四位年份，避免把 "c1998"、"1998?" 之类噪声写入 key。

## 70. [bug] `src/lib/citation.ts:30`

```
const author = trimTrailingDot(clean(meta.author)) || t('佚名')
```

`trimTrailingDot` 被无差别地应用到 author / title / publisher，并且这些已剥点的值直接写进 BibTeX 与 RIS。对姓名缩写是语义破坏：`author = "Smith, J."` 会输出 `author = {Smith, J}`，`"Tolkien, J.R.R."` 结尾也丢点，标题里的 `U.S.`、`Vol.` 等缩写同样会被截成 `U.S`。APA 分支因为后面又补了句点看起来正常，但机器可读格式会带着错误的元数据进入用户的文献库。建议 BibTeX/RIS 保留原值（仅做 `clean`），只在 APA 展示分支处理结尾标点，或明确只去掉中文句号 `。`。

## 71. [bug] `src/lib/citation.ts:34`

```
const doi = clean(meta.doi)
```

`doi` 这里没有做前缀归一化。从 Readwise/网页/出版商元数据导入的 DOI 常常已经是 `https://doi.org/10.xxxx/yyy` 或 `doi:10.xxxx` 形式，此时 APA 分支的 `https://doi.org/${doi}` 会拼出 `https://doi.org/https://doi.org/10.xxxx` 这样的坏链接（用户直接点击会 404）；BibTeX 的 `doi` 字段和 RIS 的 `DO` 字段同理会写入非纯 DOI 值，导入文献管理器后识别失败。建议在此处统一剥掉前缀，三个格式共用。

## 72. [bug] `src/lib/code-language.ts:99`

```
if (/\b(function|const|let|var|=>|class\s+\w+\s*\{)\b/.test(trimmed)) return false
```

这里想排除 JS/TS 代码，但被共用的 `\b(...)\b` 边界破坏了：`=>` 与 `class\s+\w+\s*\{` 两侧都是非单词字符，`\b` 断言要求相邻字符为单词字符，因此 `x => y`、`(a) => b`、`class Foo {\n` 这类写法都匹配不到，这两个分支实际上是死代码（只有 `x=>y` 这种无空格写法才命中）。结果带箭头函数的片段仍可能被判成 CSS。建议拆成独立的 alternation 分支，不要共享边界断言。

## 73. [bug] `src/lib/code-language.ts:107`

```
return /\b(select|insert\s+into|update\s+\w+\s+set|delete\s+from|create\s+(table|index|view)|alter\s+table)\b/i.test(
```

SQL 判据只需要出现一个关键词（`select`、`create view`、`alter table` 等）即成立，没有 FROM/子句/分号等结构约束。本仓库大量内容是网页正文与读书笔记，英文说明句 “Select the passage to highlight.” 会被直接标成 SQL（且 SQL 在 YAML/Python/JS 之前判断）。建议要求成对结构，例如 `SELECT … FROM`、`INSERT INTO`、`UPDATE … SET`。

## 74. [bug] `src/lib/code-language.ts:126`

```
/^\s*(from\s+[\w.]+\s+import|import\s+[\w.]+)/m.test(code) ||
```

Python 识别的 `import` 分支过于宽松，会把本仓库最常见的 JS/TS/Java 代码误判为 Python：
- `import React from 'react'`、`import express from 'express'` 能被 `import\s+[\w.]+` 命中；
- Java 的 `import java.util.List;` 同样命中。
而 `detectCodeLanguage` 里 Python 在 JVM/Shell/JavaScript 之前判断，因此带默认导入的 ES 模块片段一律返回 'Python'。建议在行尾约束（排除 `from '…'` 与结尾 `;` 的 Java 导入），例如要求模块名之后不再有内容。

## 75. [bug] `src/lib/code-language.ts:166`

```
return /^\s*fun\s+\w+/m.test(code) || /^\s*(data\s+)?class\s+\w+/m.test(code)
```

Kotlin 判据只要求行首出现 `class 名称`，而 JS/TS 的类声明完全满足该条件；由于 `looksLikeKotlin` 在 `looksLikeJvm`/`looksLikeJavaScript` 之前判断，下面这种典型片段会被标成 Kotlin：
```class ReaderState {
  constructor(book) { this.book = book }
}
```
（带 `static` 时还会被后面的 JVM 判据标成 Java）。建议 Kotlin 必须命中 Kotlin 专有语法（`fun`、`data class`、`val x: T =`），并把 JS/TS 判据前移。

## 76. [bug] `src/lib/content-view.ts:4`

```
export const CONTENT_KIND_LABELS: Record<ContentKind, string> = {
  report: t('报告'),
```

`t()` 在模块顶层求值，意味着这份映射表在模块首次 import 时就被“固化”为当时的语言。`src/lib/i18n.ts` 的 `setLocale()` 只会通知 `useLocale()` 的订阅者重渲染，模块级常量不会重算，因此切换语言后这里的值仍是旧语言。同时 ContentView 里又写了 `t(CONTENT_KIND_LABELS[item.kind])`，形成双重翻译（英文态下第二次 `t()` 拿英文文本去查中文 key，必然 miss，只是恰好回退才没出问题）。建议这里只存中文原文，翻译交给调用点；或改成函数按当前 locale 求值。

## 77. [bug] `src/lib/content-view.ts:18`

```
export function contentToMarkdown(item: ContentItem): string {
```

各分支只要“解析成功且字段是数组”就直接 return，但数组为空（或全部 note.content 为空白）时返回值是空串，末尾的 `return item.content` 回退路径根本不会走到。结果就是数据库里明明有内容，而预览、复制、存为笔记（ContentView 中 `bridge.saveMarkdown(name, contentToMarkdown(item))`）拿到的却是空白，用户编辑/原始内容看起来“丢失”。建议把每个分支的结果收到一个变量里，`trim()` 后为空则继续回退到原文。

## 78. [bug] `src/lib/content-view.ts:44`

```
return `${index + 1}. **${title}${t('**\n\n参考答案：')}${answer}${source ? `${t('\n\n依据：')}${source}` : ''}`
```

把 Markdown 结构标记写进 i18n key 是危险的：`**`（加粗闭合符）、`\n\n` 属于渲染语法而非文案。英文词典里只要漏掉或改动 `**`，整段问题就会渲染成字面星号或加粗失效；`title` 为空时还会输出 `1. ****` 这种破损语法。建议模板里保留标记，只对纯文案调用 `t()`。同理本文件中 `t('## 节点')`、`t('## 关系')`、`t('\n  百科：')`、`t('（出处：')` 也应拆成 `\n\n${t('节点')}` 这种形式。

## 79. [bug] `src/lib/enhance-code-blocks.ts:89`

```
if (highlightTarget.dataset.highlighted !== 'true') {
      highlightTarget.dataset.highlighted = 'true'
      const target = highlightTarget
      void highlightCode(source, language).then((result) => {
        if (!target.isConnected) return
        target.innerHTML = result.html
        target.classList.add('hljs')
      })
    }
```

高亮 Promise 没有 `.catch()`：`highlightCode()` 内部的 try/catch 只覆盖 hljs 调用，`loadHighlighter()` 的动态 import（highlight.js 分包加载失败、离线/网络抖动）仍会 reject，这里 `void ...then()` 会产生 unhandled rejection。更关键的是 `dataset.highlighted = 'true'` 在异步开始前就被永久置位，一旦失败，后续 MutationObserver 再次调用 `enhanceCodeBlocks` 时会被这个标记跳过，代码块永远停留在未高亮状态且无法重试。建议在失败分支复位标记，并让 DOM 保持原始文本可用。

## 80. [bug] `src/lib/enhance-code-blocks.ts:122`

```
void copyText(code).then(() => {
      action.textContent = t('已复制')
      window.setTimeout(() => {
        if (action.isConnected) action.textContent = t('复制')
      }, 1_400)
    }).catch(() => undefined)
```

复制链路缺少用户可见的错误处理：`if (!copyText) return true` 直接吞掉点击（非 Electron 环境/Storybook 下按钮毫无反应），`.catch(() => undefined)` 把 `app:copy-text` IPC 失败静默丢弃，用户会以为已经复制成功。另外 `1_400` 是硬编码的时间常量，建议提为具名常量（与 CodeBlock.tsx 的复位时长保持一致）。

## 81. [bug] `src/lib/enhance-images.ts:7`

```
function setButtonStatus(button: HTMLButtonElement, text: string, fallback: string): void {
  button.textContent = text
  window.setTimeout(() => {
    if (button.isConnected) button.textContent = fallback
  }, 1_500)
}
```

这段定时器存在竞态且不可清理：用户连续点击两次时，第一次的 1.5s 定时器会把第二次刚写入的状态文本提前冲掉；组件卸载/重渲染（`enhance()` 由 MutationObserver 反复触发时会重建按钮）后旧定时器仍然挂着。建议把 timer id 挂在 WeakMap 或 `button.dataset` 上并在写入新状态前 `clearTimeout`。另外 `1_500` 是魔数，与本文件把类名抽成 `WRAP_CLASS`/`ACTION` 的风格不一致，应提取为 `STATUS_RESET_MS`；状态切换时 `aria-label` 也需要同步更新，否则读屏仍播报「复制图片」。

## 82. [bug] `src/lib/enhance-images.ts:16`

```
const response = await fetch(src)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const blob = await response.blob()
```

`fetch(src)` 对正文里的图片源并不可靠：导入的网页/EPUB 常见 `file://` 路径与跨域远程图，`file://` 在 Chromium 里会直接抛「Not allowed to load local resource」，跨域图若没有 CORS 头 `<img>` 能显示但 `fetch` 会失败——结果是「看得见却复制不了」。另外这里没有超时/AbortController，也没有 `blob.size` 上限：几 MB 甚至上百 MB 的原图会被整体转成 base64 字符串再通过 IPC 传给主进程，存在明显内存与卡顿风险。建议：加 `AbortSignal.timeout()`、按 `content-length`/`blob.size` 设上限，`file://` 或 fetch 失败时回退到主进程读取（复用已有的图片下载/解码通道）。

## 83. [bug] `src/lib/enhance-images.ts:86`

```
} catch {
      setButtonStatus(button, t('复制失败'), fallback)
    }
```

`catch {}` 把所有失败原因压成同一句「复制失败」：`t('剪贴板不可用')`、`t('读取图片失败')`、`HTTP ${status}` 这几条精心准备的文案永远不会展示给用户，实际上成了死代码，用户和排障者都无从判断是剪贴板缺失、CORS 拒绝、还是格式不被主进程支持。建议 `catch (error)` 后按类型区分提示（并 `console.debug` 保留原始错误）。

## 84. [bug] `src/lib/errors.ts:11`

```
test: /invalid.*(api.?key|token)|unauthorized|401|authentication|鉴权|密钥/i,
```

该规则存在两处误判风险：1) `401` 未加边界，任何包含该数字串的消息（如 "timeout after 14010ms"、端口/ID/行数 "4012"、`status_code: 40199`）都会被当成 API Key 失效，误导用户去改密钥；`402/404/429`（第 20/27/41 行附近）同理，建议统一改成 `\b401\b` 或 `\b(status|code)[^0-9]{0,3}401\b`。2) `invalid.*(api.?key|token)` 过宽，OpenAI/DashScope 类错误 `Invalid request: max_tokens ...`、`invalid ... token limit exceeded` 会先命中本条，把「上下文超长 / 参数非法」误报成「API Key 无效」，用户按提示重填密钥仍无法解决。建议把 `token` 收窄为 `api.?key|secret|access.?token|token.{0,4}(invalid|expired)`，并把本条的匹配优先级放到 context/token 类规则之后。

## 85. [bug] `src/lib/errors.ts:36`

```
test: /image|vision|multimodal|media.*type/i,
```

`image|vision|multimodal` 过于宽泛，且本条排在 timeout（第 46 行）、network（第 50 行）之前：多模态请求超时或带图上传失败时（消息里同时含 "image" 与 "timeout/fetch failed"），会被判成「模型不支持图片输入」，给出的「关闭图片理解」建议与真实原因完全相反。建议给这些泛化词加上下文约束（如 `\bimage\b.{0,30}(not support|unsupported|invalid|media_type)`、`does not support.*(image|vision)`），并把宽泛规则整体下移到 timeout/network 之后，或改为按「特异性优先/打分」匹配。

## 86. [bug] `src/lib/errors.ts:54`

```
const raw = error instanceof Error ? error.message : String(error)
```

非 Error 抛出物会退化成 "[object Object]"。本文件是全应用统一的错误展示入口（App.tsx、各 hooks 共 30+ 处调用），而 Electron IPC 在 renderer 侧 reject 出来的经常是纯对象（`{ message, code, stack }`）、或由第三方 SDK/`Promise.reject('...')` 抛出的非 Error 值；此时 `String(error)` 得到 "[object Object]"（null/undefined 得到 "null"），真实错误信息被完全吞掉，且后续 FRIENDLY 规则也全部失效，用户只能看到无意义的提示，排障成本很高。建议先取 message 字段再兜底。

## 87. [bug] `src/lib/errors.ts:56`

```
for (const rule of FRIENDLY) {
    if (rule.test.test(message)) return getLocale() === 'en' ? rule.en : rule.zh
  }
```

正则缺 `s`(dotAll) 标志，含换行的错误消息匹配不到。所有形如 `a.*b` 的规则（`invalid.*(api.?key|token)`、`model.*(not found|...)`、`context.*(length|window)`、`media.*type`、`上下文.*(长度|超)`）在 `.` 遇到 `\n` 时会停止；而 provider SDK / Electron IPC 转上来的消息经常是多行（`Error: Request failed\n  status: 429`、JSON body 里换行），结果是这些错误直接落到兜底分支，把技术堆栈原样抛给用户，本模块的核心价值失效。建议在匹配前归一化空白，或给规则统一加 `is` 标志。

## 88. [bug] `src/lib/export.ts:5`

```
const DIVERGENCE_LABELS: Record<string, string> = {
  boundary: t('边界'),
  crossbook: t('跨书'),
  transfer: t('触类'),
}
```

在模块顶层调用 `t()` 会把文案固化成「模块首次 import 时的语言」：`src/lib/i18n.ts` 的 `locale` 是运行时可变状态，`setLocale()` 只通知订阅者、不会重新加载本模块，因此用户在应用内切换中/英文后，导出的延伸标签仍然是旧语言（缓存表永不刷新），属于 i18n 失效 bug。同时 `Record<string, string>` 丢掉了 `DivergenceType` 的穷尽性检查，将来 shared/types 里新增延伸类型不会被编译器发现。建议映射表只保存中文原文（key），在渲染处调用 `t()`，并把类型收紧为 `Record<DivergenceType, string>`（需从 `../../shared/types.js` 追加导入 `DivergenceType`）。

## 89. [bug] `src/lib/export.ts:37`

```
if (card.divergences.length > 0) {
```

`divergences` 在 `Note` 类型上是必填，但这里的 `card` 来自 IPC 反序列化的 JSON（历史数据、导入源、同步合并结果都可能缺字段），一旦为 `undefined` 就会抛 TypeError，导致整个「复制/导出读薄稿」功能失败。同仓库的 `electron/smoke.ts` 也是按可空处理（`note.divergences?.length ?? 0`）。建议此处改为 `(card.divergences?.length ?? 0) > 0`，循环处同样兜底为 `?? []`。

## 90. [bug] `src/lib/export.ts:40`

```
lines.push(`- ${t(DIVERGENCE_LABELS[divergence.type] ?? divergence.type)}: ${divergence.text}`)
```

两个问题：1) `DIVERGENCE_LABELS` 是带原型的对象字面量，而 `divergence.type` 源自 AI 输出/数据库 JSON 字符串，若取值为 `'toString'`、`'constructor'` 等原型属性名，`DIVERGENCE_LABELS[type] ?? type` 会命中函数（真值，`??` 不生效），最终把 `function toString() { [native code] }` 这样的源码写进用户导出的 Markdown，属于数据污染。请用 `Object.hasOwn` 判定后再取值。2) 这里是二次翻译（映射表里已 `t()` 过一遍），语义混乱；配合上面把映射表改为中文原文后，此处只需 `t(label)` 一次。

## 91. [bug] `src/lib/flow-image.ts:139`

```
const transform = getViewportForBounds(bounds, width, height, 0.2, 2, 0.06)
```

`getViewportForBounds` 内部会把缩放夹到 `[minZoom, maxZoom]`（`zoom = Math.min(2, Math.max(0.2, …))`）。而这里的画布长边又被 `MAX_LONG_SIDE` 截断到 2400px，所以当节点范围很大时（bounds 长边 ≳ 2400 / 0.2 ≈ 12000px，或短边方向所需 zoom 低于 0.2），zoom 会被下限夹住，超出的节点画到画布外被静默裁掉——用户拿到的图片缺内容却没有任何提示。建议按 bounds 反推所需输出尺寸（例如 `required = bounds长边 * minZoom / (1 - 2 * padding)`）来抬高 target，或在确实无法容纳时放宽 minZoom / 抛出可读提示，而不是默默输出残图。

## 92. [bug] `src/lib/flow-image.ts:141`

```
const restoreSvgStyles = inlineSvgStyles(viewport)
  let dataUrl: string
  try {
```

`inlineSvgStyles` 是在 try 之外调用的：一旦它在遍历过程中抛错（例如某个节点已被卸载导致 `getComputedStyle` 异常、或内存不足），已经写入内联样式的 SVG 元素就永远不会被恢复，实时画布的 fill/stroke 会被永久钉死在导出那一刻的计算值上——之后切换主题/深浅色就不再生效，属于可见的状态污染。另外导出是异步的，这段时间用户看到的画布也被迫带着这批内联样式。建议让 `inlineSvgStyles` 内部 try/catch：出错时先把 `previous` 里已记录的元素恢复，再向上抛出；或者把调用放进下面的 try 中（`restoreSvgStyles` 先初始化为空函数）。

## 93. [bug] `src/lib/highlight.ts:46`

```
if (!hljsPromise) {
    hljsPromise = Promise.all([
      import('highlight.js/lib/common'),
      import('highlight.js/lib/languages/dockerfile'),
    ]).then(([common, dockerfile]) => {
      const highlighter = common.default
      highlighter.registerLanguage('dockerfile', dockerfile.default)
      return highlighter
    })
  }
```

`hljsPromise` 只写不清：一旦 `Promise.all([...])` 被拒绝（例如 dockerfile 语言 chunk 加载失败、registerLanguage 抛错），这个 rejected promise 会被永久缓存，本次会话内所有后续调用都必然失败，高亮功能“一次性瘫痪”且没有重试机会。建议在失败时把缓存重置为 null。

## 94. [bug] `src/lib/highlight.ts:76`

```
const hljs = await loadHighlighter()
```

`await loadHighlighter()` 位于 try 之外，因此动态 import 失败（chunk 加载失败、Electron 打包/离线场景）时 `highlightCode` 会直接 reject。而两个调用方都是 `void highlightCode(...).then(...)` 且没有 `.catch`（src/components/CodeBlock.tsx:37、src/lib/enhance-code-blocks.ts:92），结果是：1) 产生 unhandled rejection；2) 代码块既没有高亮也没有回退到 `escapeHtml(code)`，`<code>` 内容保持原样但 `innerHTML` 永不赋值，用户看不到兜底渲染。建议把 await 移进 try，或在 loadHighlighter 内部兜底，保证本函数始终 resolve。

## 95. [bug] `src/lib/i18n.ts:28`

```
localStorage.setItem(STORAGE_KEY, next)
    document.documentElement.lang = next === 'en' ? 'en' : 'zh-CN'
  } catch {
    // 本地存储不可用时只影响下次启动的语言。
```

**DOM 更新被持久化的失败“连坐”，且注释与实际行为不符**：`document.documentElement.lang` 写在 `localStorage.setItem` 之后的同一个 `try` 里。一旦 `setItem` 抛错（配额写满、storage 被禁用、隐私模式，或测试环境里 `localStorage` 为 undefined 触发 ReferenceError），`lang` 就永远不会被赋值，UI 文案已经是英文而 `lang` 仍是 `zh-CN`，二者静默不一致；catch 块也没有任何日志。此外注释“本地存储不可用时只影响下次启动的语言”是错的——它同时影响本次启动的 `lang`。建议把 DOM 赋值移到 `try` 之外（或之前），并让 catch 只承担持久化失败。

## 96. [bug] `src/lib/i18n.ts:33`

```
for (const listener of listeners) listener()
```

**通知循环的健壮性问题**：`Set` 的迭代器会反映迭代过程中的增删——若某个 `listener`（组件的 store 订阅回调）在自身处理逻辑里卸载/新挂载组件或再次调用 `setLocale`，就会在本次循环中漏通知或多通知（甚至递归）。更现实的风险是：只要有一个 `listener` 抛错，后面的 `listener` 全部收不到通知，导致部分界面停留在旧语言且无法恢复（语言切换属于“用户编辑可见状态”，属于需要避免的渲染态 bug）。建议先做快照再逐个隔离异常。

## 97. [bug] `src/lib/i18n.ts:68`

```
return EN[source] ?? source
```

`EN` 来自 JSON import，是带 `Object.prototype` 的普通对象，`EN[source]` 会沿原型链取值。`??` 只挡住 `null/undefined`，因此 `t('constructor')`、`t('toString')`、`t('valueOf')`、`t('hasOwnProperty')` 会返回一个 **函数**，`t('__proto__')` 返回 `Object.prototype` 对象，却仍被 `Record<string, string>` 的类型骗过去，直接渲染进 DOM 会产生异常内容（React 对函数返回不渲染或报错）。而下面的 `hasTranslation()` 已经正确使用了 `hasOwnProperty`，两处判定口径不一致：`tests/i18n.test.ts` 用 `hasTranslation` 校验覆盖率会“通过”，`t()` 却返回非字符串。另外 `EN[source]` 命中空串 `""` 时不会回退中文，会渲染出空白文案。

## 98. [bug] `src/lib/lab-artifacts.ts:27`

```
return bridge.saveLabArtifact({
    tool,
    scope,
    title,
    content,
    meta: JSON.stringify(meta),
  })
```

`JSON.stringify(meta)` 是同步抛错点：meta 里带 `request`（对象）与 `label` 等字段，一旦上层塞入循环引用/BigInt（例如把带 DOM/Map 引用的对象放进 request），这里会抛 `TypeError: Converting circular structure to JSON`；而 `bridge.saveLabArtifact` 的 IPC 失败（主进程会因 tool 为空、content 非字符串抛错）也原样冒泡出英文/技术文案。调用方（如 `LabReport.tsx` 的 `void saveLabArtifact(...).catch(() => undefined)`、`LabChat.tsx`）普遍是 fire-and-forget 并吞掉异常，结果是 AI 生成内容静默丢失、用户无感知。建议在这里序列化与写入分段 try/catch，并用 `./errors.js` 的 `messageOf(err)` 产出可执行的中文提示后再抛出，同时考虑让持久化失败可被上层区分（返回结果对象或抛领域错误）。

## 99. [bug] `src/lib/lab-artifacts.ts:39`

```
const parsed = JSON.parse(artifact.meta) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as LabArtifactMeta) : {}
```

`as LabArtifactMeta` 是一次无校验断言：`meta` 是 SQLite 里的历史字符串（旧版本 schema、手工修库、同步合并后的脏数据都可能存在），这里只判断了“是非数组对象”就把字段当成 `page: number` / `request: LabRequest` 交给上层。实际消费方 `LabReport.tsx` 会把 `meta.request` 直接作为 `run(requestOverride)` 传入并再落库，`meta.page` 参与页码运算——若旧记录里 `page` 是字符串、`request` 是数组/null，就会出现 `NaN` 页码或带着非法结构发起 IPC 请求。建议逐字段做类型收窄后再返回。

## 100. [bug] `src/lib/lab-scope.ts:21`

```
if (tool === 'author-roundtable') return `books:${[...bookIds].sort().join(',')}`
```

`books:` 键的稳定性有两个隐患：1) 未去重，`['a','a','b']` 与 `['a','b']` 会生成不同 scope，同一组书被拆成多条缓存/历史；2) `bookIds` 为空数组时得到 `'books:'`，与真实书集以外的调用相互串键（`LabRequest.bookIds` 是可选字段，`LabReport.tsx:125` 传的是 `request.bookIds ?? []`）。建议 sort + 去重，并对空集合走单独分支。

## 101. [bug] `src/lib/lab-scope.ts:22`

```
if (tool === 'devils-advocate' || tool === 'book-club') return `chapter:${chapterId}`
```

空值未做防护：调用方 `LabReport.tsx:125` 会以 `request.chapterId ?? ''` 传入空字符串，此时返回的 scope 为 `'chapter:'`；同理 `labChatScope` 在未选中章节时也会得到 `'chapter:'`。这个“空 id”键与任何同样带空 chapterId 的历史 artifact 都可匹配，导致按错误上下文加载/保存报告。建议在 id 为空时返回一个显式的无效哨兵（如 `'chapter:none'`），或在函数签名处强制调用方先做校验。

## 102. [bug] `src/lib/lab-tools.ts:39`

```
kind: 'chat',
    books: 'multi',
    questionLabel: '你想问作者什么？',
```

`questionLabel` 在这里是**失效配置**：消费端 `src/components/LabView.tsx:196` 只在 `tool.kind === 'report' && tool.question` 时才渲染该标签与输入框，而 `kind: 'chat'` 分支走的是 `LabChat`，它并不读取 `questionLabel`/`questionPlaceholder`（全仓 `questionLabel` 仅此一处消费点）。结果是「你想问作者什么？」这段文案永远不会出现在界面上，还会让后续维护者误以为圆桌面板有独立的提问输入框。建议删除该字段，或同时补 `question: true` 并让 chat 面板真正消费这个标签。

## 103. [bug] `src/lib/links.ts:5`

```
const tags = new Set(chapterNotes.flatMap((note) => note.tags))
```

`note.tags` 在类型上是非可选的 `string[]`，但这些数据来自 SQLite 反序列化并跨越 IPC 边界（旧版本行/导入数据可能缺字段）。这里以及下面 `note.tags.some(...)` 一旦遇到 `tags` 为 `null/undefined` 就会抛 `TypeError`，导致整个笔记面板渲染崩溃。建议做归一化处理。

## 104. [bug] `src/lib/links.ts:16`

```
export function snippet(value: string, length = 60): string {
  const flat = value.replace(/\s+/g, ' ').trim()
```

`snippet` 的入参声明为 `string`，但调用方传入的是 `note.content` 等来自持久层/IPC 的字段，历史数据可能为 `null` 或 `undefined`，此时 `value.replace(...)` 会抛 `TypeError` 并连带整个列表渲染失败（`NotesPanel.tsx`、`NotesLibrary.tsx` 都在渲染路径中直接调用）。建议加空值守卫。

## 105. [bug] `src/lib/listen-script.ts:21`

```
.replace(/[*_`~]/g, '')
```

一次性删除所有 `*_`~` 字符会破坏语义：`20~30 分钟` → `2030 分钟`（TTS 会读成“两千零三十”），数学式 `2*3`、下划线命名/URL 片段也会被吞掉。建议只成对去除 Markdown 强调标记（如 `\*\*(.+?)\*\*`、`\*(.+?)\*`、`` `([^`]+)` ``、`~~(.+?)~~`），保留单独的 `~`/`*`/`_`。

## 106. [bug] `src/lib/listen-script.ts:22`

```
.replace(/[（(]\s*(?:笑|停顿|掌声|音乐|镜头|旁白|主持人|A|B)[^）)]{0,20}[）)]/gi, '')
    .replace(/[\[【]\s*(?:笑|停顿|掌声|音乐|镜头|旁白|主持人|A|B)[^\]】]{0,20}[\]】]/gi, '')
```

这两个“舞台说明”清理正则把 `A`/`B` 与中文词并列，且后面允许 0~20 个任意字符，因此会误删真实内容：`(Apple)`、`(AI 时代)`、`(Baidu)`、`[Beta]`、`（笑容满面）`、`（音乐厅门口）` 等都会被整段抹掉，导致朗读时丢词且无法察觉。建议把标记词限定为“整段就是该词（或后跟标点/空格）”的形式，例如 `(?:笑|笑声|停顿|掌声|音乐|镜头|旁白|主持人)\s*[）)]` 以及 `\(\s*[AB]\s*[）)]`，不要用宽泛的 `[^）)]{0,20}` 兜底。

## 107. [bug] `src/lib/listen-script.ts:40`

```
const ROLE_LINE = /^(?:主持人|主播|嘉宾|作者)\s*[ABＡＢ]?\s*[：:]/i
```

`ROLE_LINE` 在解析循环里先于 `SPEAKER_LINE` 命中并 `continue`，因此 `SPEAKER_LINE` 中特意写的 `(?:主持人\s*)?` 前缀分支永远不会生效（死代码）；更严重的是形如 `主持人A：欢迎来到本期节目` 的真实对白会被当成“角色说明”整行丢弃，且它又会让 `hasSpeakerLabels` 为 true 从而关闭命名说话人识别，造成成片内容静默丢失。建议两者统一：只在文本很短（如 ≤12 字）或不含句末标点时才视为角色说明。

## 108. [bug] `src/lib/listen-script.ts:46`

```
const NAMED_LINE = /^([\u4e00-\u9fa5A-Za-z]{1,6})(?:[（(][^）)]{0,10}[）)])?\s*[：:]\s*(.*)$/
```

`NAMED_LINE` 会把 `PS：`、`Note：`、`https://example.com/a`（name=`https`，正文以 `//` 开头）这类行识别成“说话人”。一旦凑够 2 个此类假名字，`namedMap.size > 0` 就会让整篇走对白分支，而纯正文行既匹配不到 SPEAKER_LINE 也不是续行，会被整篇丢弃（听读只剩两句、其余静默丢失）。建议：① 排除 `match[2]` 以 `//`、`www.` 开头的行；② 英文名要求首字母大写且出现在一个较小的去重集合内；③ 至少要求每个名字出现 2 次以上才启用命名说话人。

## 109. [bug] `src/lib/listen-script.ts:127`

```
current.text = `${current.text}${text}`
```

续行直接字符串拼接、不加分隔符，对中文折行是对的，但英文（本文件又明确支持英文音色 voiceEn）硬换行会拼成 `helloworld` 这类粘连词，朗读结果错误。建议仅在两侧都是 ASCII 字母/数字时补一个空格。

## 110. [bug] `src/lib/mermaid-graph.ts:37`

```
lines.push('  classDef book fill:#e7ebf4,stroke:#264f8a,color:#1b1a15')
  lines.push('  classDef concept fill:#fbf8ef,stroke:#d7d0c0,color:#1b1a15')
```

`KnowledgeNodeType` 是 `'book' | 'note' | 'concept'`（shared/types.ts:588），但这里只声明了 `book` 与 `concept` 两个 classDef。当 `node.type === 'note'` 时，上面输出的是 `nX["..."]:::note`，而 `note` 类没有定义，节点会以默认主题渲染，与其他节点样式不一致（note 类型节点在知识地图里是主要节点之一，属于视觉回归）。另外这两行 classDef 的颜色与 `relationGraphToMermaid` 里的 `concept` 完全重复硬编码，而 `src/lib/mermaid.ts` 已通过 `themeVariables` 统一主题，色值散落两处后续改主题容易漏改。

## 111. [bug] `src/lib/mermaid-graph.ts:56`

```
lines.push(`  ${id}["${escapeLabel(node.label, 22)}<br/>${node.kind}${role}"]:::${RELATION_CLASS[node.kind]}`)
```

这里直接用运行时数据作为索引与文案，有两个隐患：
1) `RELATION_CLASS[node.kind]` 只做了编译期穷举保证；`graph` 来自 AI 生成再落库（`generateRelationGraph`），若返回 `kind` 为 `'group'`/`'animal'`/空串等联合类型之外的值，这里会得到 `undefined`，生成 `["..."]:::undefined` 的非法 class 引用，节点失去样式（`node.kind` 还会原样出现在标签里）。
2) 标签中的 `node.kind`、`node.role` 是英文原词直接拼给用户看，而同文件的 `edgeLabel()` 走了 `t('书')`、`t('跨书')` 等 i18n，中英文混排不一致。

## 112. [bug] `src/lib/mermaid.ts:106`

```
function loadMermaid(): Promise<MermaidInstance> {
  if (!loader) loader = import('mermaid').then((module) => module.default)
  return loader
}
```

**动态 import 失败被永久缓存，功能会整会话不可用**

`loader` 只赋值一次，如果 `import('mermaid')` 因偶发原因失败（dev 环境 chunk 加载失败、打包资源未就绪、Renderer 首次网络/磁盘抖动），缓存下来的是一个 **rejected promise**。之后 `loadMermaid()` 每次都直接返回这个 rejected promise，重试永远不会再触发 `import()`，于是本页内所有 mermaid 渲染都会持续失败（`Markdown.tsx` 的 `.catch` 把错误吞掉，用户只会一直看到代码块，只能重启应用恢复）。建议失败时把 `loader` 置回 `null`，让下一次调用可以重试。

## 113. [bug] `src/lib/mermaid.ts:125`

```
const mermaid = await loadMermaid()
  mermaid.initialize(mermaidConfig())
  const parsed = await mermaid.parse(source, { suppressErrors: true })
```

**全局单例上的 initialize/render 并发竞态**

`mermaid` 是进程级全局单例，`initialize()` 会覆盖它的**全局配置**，`render()` 内部还会往 `document.body` 挂临时容器并按当前全局配置解析。而 `Markdown.tsx` 在同一 commit 里会为文档中的每个 mermaid 代码块挂载一个 `MermaidDiagram`，它们的 `useEffect` 几乎同时触发，于是会出现：

- A 渲染还在 `await` 中间时，B 调用 `initialize(mermaidConfig())`（例如用户刚切换主题，此时 CSS 变量已变），A 的后半段用到了新配置 → 输出配色不一致或渲染报错；
- 多个 render 的临时 DOM 容器与内部全局状态交错，mermaid 在并发 render 场景下本身就有已知的“容器找不到 / SVG 无效”问题。

建议在本模块内串行化（用一条 promise 链做队列），并把 `initialize` 与渲染分开（配置变化时再重新 initialize），例如：
```ts
let queue: Promise<unknown> = Promise.resolve()
```
然后在 `renderMermaidSvg` 里 `queue = queue.then(doRender, doRender)` 并返回其结果。

## 114. [bug] `src/lib/note-display.ts:17`

```
const trimmed = title.replace(/…$/, '')
```

省略号/标点归一过于粗糙，会漏判重复标题：`/…$/` 只能去掉**一个** U+2026。本仓库实际生成的截断标记并不止这一种——`electron/ai/lab.ts:781` 用 `……`（两个 U+2026）、`electron/search-index.ts:296`/`electron/search.ts:375` 还会在片段**开头**补 `…`，AI 或导入数据里也常见 ASCII `...`。于是像「注意力机制……」这类标题无法与正文前缀匹配，判定失败后卡片会标题/正文重复展示（`export.ts` 里同样会同时输出 heading 和正文）。

建议一次性剥掉首尾的多种省略号形式；另外本仓库已有去标点归一化逻辑（`electron/ai/notes.ts:1918`、`electron/import.ts:308`），比较前若能复用同一个 `normalizeText` 工具（去空白/标点、忽略大小写）会更稳，也避免重复实现。

## 115. [bug] `src/lib/note-display.ts:18`

```
return content === trimmed || content.startsWith(trimmed) || trimmed.startsWith(content)
```

`trimmed.startsWith(content)` 这一分支的语义与注释里的业务意图相反，会让展示标题变短、丢信息。注释说明的是「标题是从正文截出来的，标题 = 正文前缀」，只有 `content.startsWith(trimmed)` 才成立；而 `trimmed.startsWith(content)` 意味着**正文比标题短**（正文才是前缀）。此时 `titleRepeatsContent` 返回 true，`noteDisplayTitle` 却回退到更短的 `content`：
- 卡片/知识地图标题从「因果链：从相关到可干预」退化成「因果链」；
- `src/lib/export.ts:31-34` 在 repeats 为 true 时会跳过正文输出，等于标题后半截被静默丢弃，属于导出内容缺失。

另外，极短字符串（如标题「AI」或正文一两个字）会让 `startsWith` 恒真，误判概率很高。建议：要么删掉反向分支，要么在 `noteDisplayTitle` 里取二者中较长者，并对前缀匹配加最小长度门槛。

## 116. [bug] `src/lib/note-display.ts:22`

```
return titleRepeatsContent(note) ? flatten(note.content) : note.title
```

`noteDisplayTitle` 有三个问题：
1. **两个分支归一化不一致**：命中重复时返回 `flatten(content)`，否则返回**原始** `note.title`（可能含换行/连续空白）。调用点直接把它当单行标签用（`KnowledgeMap.tsx:685` 的图节点 label、`1048` 的 `<strong>`），多行标题会破版。这里应统一 `flatten(note.title)`。
2. **无长度上限**：命中重复时返回的是整段正文（几百字），作为「标题」渲染进卡片、图谱节点和 Markdown `### ` 标题，且段落换行被 flatten 压成一整行。`src/hooks/useShare.ts:124` 已经在外面自己 `slice(0, 60)`（还没加省略号），说明每个调用方都得重复实现截断——建议在本工具里提供统一的截断（或额外导出一个带 maxLen 的变体）。
3. **空值兜底缺失**：标题与正文都为空时 `titleRepeatsContent` 返回 true、这里返回 `''`，`export.ts` 会生成空的 `### 1. ` 标题行、图谱出现空节点标签。建议回退到本地化占位文案（项目已有 `t()`）。

## 117. [bug] `src/lib/note-index.ts:19`

```
const title = match[1]?.trim()
```

标题归一化不完整，会静默丢反向链接：`[^\]\n]+` 允许 `|` 和 `#`，因此 Obsidian/Readwise 等外部来源粘贴进来的 `[[注意力|专注力]]`、`[[注意力#第三节]]` 会被整串当作 key 存进 `backlinks`，永远匹配不上 `note.title`，表现为“被引用”区域莫名缺项；同时这里对链接文本做了 `trim()`，而 `backlinksFor` 用未 trim 的 `note.title` 去查，且 `NotesPanel.openWikiLink` 又是 `candidate.title === title` 精确比较（无 trim），三处匹配口径不一致，带空格的标题会出现“能渲染但点不开 / 有反链但查不到”。建议先剥离别名与锚点并统一归一化，索引 key 与查询 key 共用同一函数。

## 118. [bug] `src/lib/note-index.ts:32`

```
const EMPTY: Note[] = []
```

把 `NoteIndex` 内部的、可变的引用数组直接交给调用方存在数据污染风险：`NoteCard` 的 `backlinks: Note[]` 拿到的是索引内部数组本身，一旦渲染层做 `.sort()`（例如按 `updatedAt` 排序）或 `.push()`，就会永久改变索引状态并影响其他卡片（`buildNoteIndex` 只在 `allNotes` 变化时重算，排序结果会“粘住”）；而模块级 `EMPTY` 是多调用方共享的同一个实例，对它的一次 `sort/clear` 会污染全局（测试里还专门断言了 `first === second` 的共享语义）。建议把对外类型收紧为 `readonly Note[]`（接口里 `backlinks: Map<string, readonly Note[]>`），并对 `EMPTY` 使用 `Object.freeze`，需要排序时在调用方 `[...backlinks].sort(...)` 拷贝。

## 119. [bug] `src/lib/preferences.ts:32`

```
if (typeof window === 'undefined' || !bridge?.getUiPreferences) return
```

**bridge 属性访问在 try 之外，且可选链在这里不起保护作用**：`bridge` 是一个 Proxy，永远不为 null/undefined，`bridge?.getUiPreferences` 并不会短路；Proxy 的 get 内部直接执行 `window.api[property]`（见 `src/lib/bridge.ts`）。一旦 `window.api` 不存在（纯浏览器打开 Vite 地址、Storybook 未注入 stub 的场景），这一行会抛 TypeError 并使 `hydratePreferences()` 返回 rejected promise，而不是按预期静默跳过；`setAutoNext`/`setDailyGoal` 里同样的写法会让异常从点击事件处理器中抛出，后面的 `notify()` 也不会执行。建议把桥探测放进 try，或显式判断 `typeof window !== 'undefined' && window.api`。

## 120. [bug] `src/lib/preferences.ts:37`

```
const autoNext = remote.configured
      ? remote.autoNext
      : localAuto === null
        ? remote.autoNext
        : localAuto === '1'
```

**实现与文档注释不符，且本机偏好可能被静默丢弃**：注释声明“本机已有值时优先保留本机，避免首次迁移丢失”，但代码只有在 `remote.configured === false` 时才看本机值；只要主进程已经存过 `settings().ui`（而本函数结尾第 55 行必定调用一次 `saveUiPreferences`，从第二次启动起 `configured` 恒为 true），localStorage 里的本机值就被完全忽略。叠加 `setAutoNext`/`setDailyGoal` 里 `void bridge.saveUiPreferences(...).catch(() => undefined)` 静默吞错（退出时机不巧或 IPC 失败时不会重试），用户的改动就会在下次启动被回滚且无任何提示。建议：本机存在值且比远程更新（可写入时间戳）时优先本机，或至少为远程写入失败增加重试/日志；否则请修正注释以免误导。

## 121. [bug] `src/lib/preferences.ts:48`

```
try {
      localStorage.setItem(AUTO_NEXT_KEY, autoNext ? '1' : '0')
      if (dailyGoal === 0) localStorage.removeItem(DAILY_GOAL_KEY)
      else localStorage.setItem(DAILY_GOAL_KEY, String(dailyGoal))
    } catch {
```

**启动竞态：hydrate 结果会无条件覆盖 localStorage**，`bridge.getUiPreferences()` 的 IPC 往返是不定长的，而 `SettingsDialog` 在应用挂载后立即可交互。若用户在 `readAutoNextRaw()`/`readDailyGoalRaw()` 读取之后、此处写入之前切换了偏好，这里会把旧值写回并连带把旧值 `saveUiPreferences` 到主进程，导致用户刚刚做的改动被静默回滚（属于会丢用户编辑的状态类 bug）。建议记录 hydrate 开始时间/“用户已修改”标记，写入前重新读取当前值或跳过覆盖。

## 122. [bug] `src/lib/preferences.ts:55`

```
await bridge.saveUiPreferences({ autoNext, dailyGoal })
    notify()
```

**通知时机错误**：`notify()` 放在 `await bridge.saveUiPreferences(...)` 之后，若远程保存抛错（外层 catch 直接吞掉），localStorage 已经被更新但订阅方收不到通知；`Library.tsx` / `Reader.tsx` 用 `useSyncExternalStore(subscribePreferences, getDailyGoal)` 直接读 localStorage，界面会一直显示旧的每日目标/自动翻页状态，直到下一次无关事件。另外远程保存失败被完全静默，建议至少 `reportRendererError` 记录。应先 `notify()` 再同步远程。

## 123. [bug] `src/lib/publish-cover.ts:58`

```
for (const char of text.replace(/\s+/g, ' ').trim()) {
```

`wrap` 以“逐字符 + 宽度判断”断行，对 CJK 是合理的，但会把拉丁字母单词从中间劈开（如 `Understanding` → `Understandi` / `ng`）。本产品会导入 Kindle / Readwise / 网页剪藏，英文书名和作者名很常见，封面标题出现断词会直接影响可发布质量。建议先按空格分词，仅当单词本身超宽时才退化为逐字符断行。

## 124. [bug] `src/lib/publish-cover.ts:85`

```
ctx.font = `600 46px ${SERIF}`
  const lines = wrap(ctx, title, width).slice(0, 3)
  return { lines, size: 46, lineHeight: 61 }
```

降级路径存在两个问题：
1. 循环 `size -= 4` 从 88 递减，实际只试到 48，`size >= 46` 中的 46 从未被测试过就直接进入兜底；而兜底里 `lineHeight: 61` 又是 `Math.round(46 * 1.32)` 的手工硬编码，字号常量与行高公式重复定义，日后改 `1.32` 或最小字号时极易漏改造成行距不一致。
2. `.slice(0, 3)` 会把超出 3 行的标题静默丢弃，封面（同时也是 Open Graph 图）上呈现一句被截断、没有省略号的标题，用户无法察觉内容缺失。建议至少补 `…`，或在标题过长时压缩显示。

## 125. [bug] `src/lib/publish-cover.ts:98`

```
const palette = PALETTES[input.style ?? 'paper']
```

`PALETTES[input.style ?? 'paper']` 只防了 `undefined`，没有防非法值。`PublishCoverInput` 是对外导出的 API，style 实际常来自持久化数据（如 metadata.json 里的 `coverStyle`、导入的笔记 JSON）或后续新增的样式枚举，一旦传入未知字符串，`palette` 为 `undefined`，下一行 `palette.background[0]` 直接抛 `TypeError: Cannot read properties of undefined`，导致整个发布/导出流程失败且报错信息与业务无关。建议加兜底。

## 126. [bug] `src/lib/publish-cover.ts:154`

```
if (input.author.trim()) ctx.fillText(input.author.trim(), 120, 556)
  ctx.fillStyle = palette.muted
  ctx.font = `400 17px ${SANS}`
  ctx.fillText(input.date, 120, 588)
```

`input.author.trim()` 与下一行的 `input.date` 都未做空值防护，而同函数内 `title`/`description` 却做了 `?? ''` 与 `||` 兜底，处理不一致。`author`/`date` 在 TS 类型上是必填，但运行时数据来源是 Electron IPC / SQLite / 第三方导入（Kindle、Readwise 常缺 author），传入 `undefined` 或 `null` 会抛 `TypeError: input.author.trim is not a function`，用户只看到封面生成失败。另外 `input.author.trim()` 重复调用两次，建议提成局部变量。

## 127. [bug] `src/lib/publish-package.ts:40`

```
`${t('《')}${input.bookTitle}${t('》')}${t('读书笔记发布包')}`,
```

把句子拆成 `t('《')`、`t('》')`、`t('读书笔记发布包')` 三段分别翻译，已经产生了实际的输出缺陷：en.json 中 `"《"` → `“`、`"读书笔记发布包"` → `Reading notes package`，拼接后英文 README 首行是 `“Dune”Reading notes package`——右引号和单词之间缺空格。而且分片段翻译无法处理语序差异（如需要 “Package for reading notes of Dune” 的语种）。建议改成整句 key（用占位符或前缀式写法），保证拼接后有可读的空格与语序。

## 128. [bug] `src/lib/reading-plan.ts:16`

```
export function readingPlanMinutes(chars: number): number {
  return Math.max(1, Math.round(chars / CHARS_PER_MINUTE))
}
```

**NaN 会穿透导致 UI 显示“约 NaN 分钟”**：`chars` 在类型上是 `number`，但这里的数据来自 IPC/导入器（如 `types.ts` 中同类字段存在 `chars?: number` 的可选定义），运行时可能传入 `undefined`/`NaN`。此时 `Math.round(NaN)` 为 NaN，而 `Math.max(1, NaN)` 的结果仍是 NaN（不会回落到 1），`readingPlanMinutes` 的返回值随后被直接渲染（`ReadingPlanDialog.tsx` 第 44 行、`Library.tsx` 第 371 行）。建议先做有限性归一。

## 129. [bug] `src/lib/reading-stats.ts:73`

```
if (typeof window === 'undefined' || !bridge?.getReadingStats) return
```

这一行在 `try` 之外访问 `bridge.getReadingStats`。`bridge` 是 Proxy（src/lib/bridge.ts:14），其 get 处理器直接读 `window.api`，当 `window.api` 尚未注入（Web 版 / Storybook / preload 失败）时会抛 TypeError，使 `hydrateReadingStats()` 变成 rejected promise；App.tsx:548 并发调用它时会产生未处理拒绝，与注释「统计同步失败不阻塞启动」相悖。建议把该守卫移入 try 内，或先安全取引用：`const get = bridge?.getReadingStats; if (typeof get !== 'function') return`（同样包 try）。

## 130. [bug] `src/lib/reading-stats.ts:80`

```
const merged = mergeStats(local, remote)
      save(merged)
      await bridge.mergeReadingStats(merged)
```

两个问题：1) `local` 是 `await bridge.getReadingStats()` **之前**的快照，await 窗口期内 `addReadingSeconds()` 完全可能已写入新的增量（Reader 每 15s 计时一次），这里用过期快照 `save(merged)` 会把这段增量从缓存抹掉；若对应的 `recordReading` IPC 又失败，则永久丢失。应在写回前重新 `load()`。2) `mergeReadingStats` 返回的是主进程的权威合并结果（Promise<ReadingStatsData>），当前被丢弃，缓存可能与 DB 归一化后的结果不一致。建议 `save(await bridge.mergeReadingStats(merged))` 或 merge 后再落盘。

## 131. [bug] `src/lib/reading-stats.ts:105`

```
if (typeof window !== 'undefined' && bridge?.recordReading) {
    void bridge.recordReading(key, seconds, bookId ?? null).catch(() => undefined)
  }
```

`bridge?.recordReading` 的属性访问同样可能在 Proxy get 内部抛 TypeError（`window.api` 为 undefined），而这段代码不在 try/catch 中，异常会顺着 `addReadingSeconds()` 抛给调用方 —— Reader.tsx:772 是在计时器回调里调用的，会让阅读主流程报错，与「统计失败不影响阅读」的设计目标冲突。建议整段包 try/catch，并先判类型：`const record = bridge?.recordReading; if (typeof record === 'function') ...`。另外 `.catch(() => undefined)` 把 IPC 写入失败彻底静默，叠加启动时「以数据库为准」覆盖本地缓存的策略，这段统计会永久丢失，建议至少记录一次失败并在后续 tick 重试补偿。

## 132. [bug] `src/lib/reading-stats.ts:110`

```
function shiftKey(key: string, delta: number): string {
  const [year, month, day] = key.split('-').map(Number)
  const date = new Date(year!, (month ?? 1) - 1, day ?? 1)
```

`shiftKey` 对非法键没有任何防护：`key.split('-').map(Number)` 对 "abc" 得到 NaN，`year!` 的非空断言只是骗过类型检查（实际是 NaN 而非 undefined），随后 `new Date(NaN, 0, 1)` 是 Invalid Date，`dateKey` 返回 "NaN-NaN-NaN"。函数不报错但结果错误，`computeStreaks` 的 current/longest 会被静默算错。建议先做键格式校验，非法时直接返回原 key 或回退到基于今天的偏移，避免把非法值继续喂给 Date。

## 133. [bug] `src/lib/relation-layout.ts:32`

```
if (o1 === 0 && onSegment(a, b, c)) return true
  if (o2 === 0 && onSegment(a, b, d)) return true
  if (o3 === 0 && onSegment(c, d, a)) return true
  if (o4 === 0 && onSegment(c, d, b)) return true
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)
```

浮点精度问题：`orientation` 的返回值在调用方（LabRelationGraph 中由 d3-force 迭代产生）几乎不可能恰好为 `0`，因此这四个共线分支实际永远不会命中，`onSegment` 里的 `0.001` 容差也成了死代码——真正需要被识别的“共线重叠 / T 型贴合”交叉会被漏掉，打分偏低从而选出更差布局。另外末尾的 `(o1 > 0) !== (o2 > 0)` 把 `0` 归入负侧，属于不严格的跨立判断（CLRS 版本要求严格异号）。建议统一用 EPS 判定。

## 134. [bug] `src/lib/relation-layout.ts:41`

```
const estimated = Math.min(180, Math.max(circleSize, label.length * 11 + 14))
  return Math.ceil(estimated)
```

标签宽度估算存在两个问题：1) 用 `label.length * 11` 按 UTF-16 码元数估算像素宽，与真实渲染字体（EDGE_LABEL_STYLE fontSize 10 / PingFang 中文约 1em/字）不符：中文标签会被低估（实际更宽→文本溢出，且 `countOverlaps` 漏算真实重叠，评分反而偏向拥挤布局），长 ASCII 标签会被高估（无谓撑宽）。此外代理项（emoji）会被计为 2 个字符。2) `Math.min(180, ...)` 在 `Math.max(circleSize, ...)` 之后执行，当 `circleSize > 180` 时返回宽度会小于圆形本身，与 `max` 的意图相悖，节点盒会比圆更窄。建议把 180/11/14 提成具名常量并按字符宽度（CJK 全角≈1em，拉丁≈0.55em）加权估算。

## 135. [bug] `src/lib/relation-layout.ts:52`

```
const a = points.get(left.source)
    const b = points.get(left.target)
    if (!a || !b) continue
```

缺少数值有效性校验：调用方用 `node.x ?? 600` 兜底（LabRelationGraph:417），但 `??` 不能拦截 `NaN`。一旦力导向仿真产生 NaN 坐标，`segmentsCross` / `countOverlaps` 中所有比较都为 false，交叉数会被静默算成 0，导致该轮 attempt 拿到“虚假最优分”并被选为最终布局（图形错乱且无任何报错）。建议对非有限坐标直接跳过（或计入惩罚分）。

## 136. [bug] `src/lib/report-error.ts:13`

```
const message = error instanceof Error ? error.message : String(error)
  const report: RendererErrorReport = {
    scope,
    message: message.slice(0, 2000),
```

非 Error 的抛出值信息会丢失：AI provider / IPC 失败经常 reject 一个普通对象，`String(error)` 得到 `"[object Object]"`，写进日志后完全无法定位；同样 `error.cause`（本项目里大量用 `new Error('…', { cause: err })` 包装底层错误）也从未被上报，导致只有外层文案、没有根因。建议对对象做 JSON 序列化兜底，并把 cause 一并拼进 message。

## 137. [bug] `src/lib/search-merge.ts:23`

```
return [...entries.values()].sort((left, right) => right.score - left.score).map((entry) => entry.item)
```

融合后只保留“先出现的那条对象”，另一路的字段被静默丢弃：`score`（融合分）没有回写到返回值，`entries.set` 时保留的是 base（关键词）版本的 `item`，其 `source`/`snippet`/`score` 均为关键词版本。由于 `SearchResult.source === 'semantic'` 是 SearchDialog 渲染“语义”徽标（SearchDialog.tsx:341）以及后续增量合并（`current.filter((item) => item.source === 'semantic')`，第 131 行）的唯一依据，结果是**只有同时命中两路、最该被标记为语义补强的条目反而丢掉了 semantic 标记**，并在下一次增量合并时被当成普通关键词结果重新排序，排序不稳定。建议：合并时把两路信息都保留下来，例如 `{ ...current.item, ...（extra 的补充字段）, source: current.source === 'semantic' || item.source === 'semantic' ? 'semantic' : ... }`，或至少在 `entries` 中记录 `sources: Set<'keyword'|'semantic'>` 并在输出时写回。

## 138. [bug] `src/lib/sentence-focus.ts:23`

```
return (text.match(/[^。！？!?；;.\n]+[。！？!?；;.]?/g) ?? [text])
```

这个正则有两个会造成正文内容丢失/错切的问题：
1. 结尾标点只允许匹配一个字符（`[。！？!?；;.]?`），因此连续标点会被丢弃："Wow!!! Great" → ["Wow!", " Great"]，多余的 "!!" 永久消失；中文 "太好了！！！" 同理只剩一个 "！"。
2. `.` 既在排除类又在结束类中，会把小数和缩写错切："圆周率约 3.14" → "3." + "14"，"Mr. Smith" → "Mr." + " Smith"，切完之后还会额外插入空格，正文被改写。
建议改用 lookbehind 按“标点簇”切分并保留全部标点与分隔符，例如 `text.split(/(?<=[。！？!?；;]+|\n)/)` 形式，或对数字/常见缩写做保护。

## 139. [bug] `src/lib/sentence-focus.ts:52`

```
for (const span of root.querySelectorAll('.reader-sentence')) {
    const parent = span.parentNode
    span.replaceWith(document.createTextNode(span.textContent ?? ''))
    if (parent instanceof HTMLElement) parent.normalize()
  }
```

还原逻辑不完整：`wrapSentences` 额外插入的分隔空格文本节点在这里没有被移除（`replaceWith` 只替换了 span），关闭逐句专注后段落会残留多余空格，且下次开启时又会再补一次，反复开关会不断累积空白 —— 这与函数注释“还原成普通文本节点，避免影响后续选择、引用和复制”的意图相反。另外对每个 span 都调用一次 `parent.normalize()`，在同一段落内是重复的 O(n²) 文本节点合并。建议：包装时给分隔节点打标记（如 `data-sentence-sep` 或收集到 WeakSet），unwrap 时一并删除；并按 parent 去重后只 normalize 一次。更稳妥的做法是 unwrap 时直接用 wrap 前保存的原始 textContent 还原整段。

## 140. [bug] `src/lib/share-card.ts:75`

```
const TEMPLATE_KICKER: Record<ShareTemplate, string> = {
  quote: t('QUOTE / 原文摘录'),
```

`TEMPLATE_KICKER` 在模块顶层求值，`t()` 依赖 i18n 模块里的可变 `locale`（见 src/lib/i18n.ts:18/66）。用户在运行时通过 `setLocale()` 切换语言后，本模块不会被重新 import，卡片页眉的模板名会一直停留在首次加载时的语言（英文环境下仍显示中文，反之亦然）。`POINT_TAG` 同理。建议改为惰性求值的函数，渲染时再取文案。

## 141. [bug] `src/lib/share-card.ts:97`

```
.replace(/(\*|_)(.*?)\1/g, '$2')
```

Markdown 去斜体的正则过于激进：`_(.*?)_` 会匹配单词内部的下划线，`foo_bar_baz` 会被破坏成 `foo_barbaz`；`\*(.*?)\*` 会把 `2 * 3 * 4` 变成 `2 3 4`，直接改变用户内容含义（这里输入全部来自用户笔记/原文，属于内容损坏）。建议要求分隔符两侧非空白（并避免单词内匹配）。另外围栏语言标记 ` ```[a-z]* ` 漏掉大写与数字（如 ```JSON）。

## 142. [bug] `src/lib/share-card.ts:415`

```
const POINT_TAG: Record<PointKind, string> = {
  contrast: t('反常识'),
```

`POINT_TAG` 同样是模块顶层 `t()` 求值，切换语言后知识点标签（反常识/方法/问题…）不会更新。建议与 `TEMPLATE_KICKER` 一起改成渲染时调用的函数。

## 143. [bug] `src/lib/share-card.ts:452`

```
const sourceParts = input.source.split(' · ')
  const kicker = sourceParts[0]?.trim()
  const chapter = sourceParts[sourceParts.length - 1]?.trim()
  let bodyText = toPlainText(input.body)
  if (chapter && bodyText.startsWith(chapter)) bodyText = bodyText.slice(chapter.length).trim()
```

`chapter` 取的是 `source` 按 ' · ' 切分的最后一段：当 source 不含分隔符（例如只写了书名，或用了“ / ”“—”）时 `chapter === kicker === 整个 source`，于是 ①`genericTitle && chapter` 会把整串出处当成卡片标题；②`bodyText.startsWith(chapter)` 会静默吃掉正文开头。这类“字符串反解业务字段”很脆弱，建议在 `ShareCardInput` 里显式传 `bookTitle`/`chapterTitle` 字段。

## 144. [bug] `src/lib/share-card.ts:486`

```
const rest = points.filter((_, index) => index !== heroIndex).slice(0, compact ? 3 : 3)
```

死条件表达式：`compact ? 3 : 3` 两个分支取值相同，说明“紧凑版少放一条”的意图没有实现（或本来只想放 2 条）。请按真实意图改为明确值，或直接写成 `.slice(0, 3)` 并加注释说明与 `compact` 无关。

## 145. [bug] `src/lib/share-card.ts:518`

```
const totalHeight = rawTotal + spread * (rest.length + 1)
  const listTop = y + Math.min(40, Math.max(16, (height - 260 - y - totalHeight) / 3))
```

缺少整体溢出保护：`rawTotal` 只由各 block 的 maxHeight 上限决定（hero 230 + 3×132 + gap 在最坏情况约 738），而 `y` 最坏可到 ~490，`height - 260` 在 square（1080）下只有 820，正文会直接画到画布底部/页脚之外被裁掉；`extra`/`spread` 被 `Math.max(0, …)` 夹住后也不会反向压缩条目高度。建议按剩余空间动态分配各 block 的 maxHeight（或超限时减少 rest 条数）。drawBook 的 `y += Math.max(0, (height - 200 - reserve - y - totalHeight) / 2)` 同样只保证不为负，没有上限截断。

## 146. [bug] `src/lib/share-card.ts:891`

```
if (input.template === 'quote') {
    const source = input.source.trim()
    return [input.quote.trim(), source ? `—— ${source}` : ''].filter(Boolean).join('\n\n')
  }
  return [input.title.trim(), input.body.trim(), input.source.trim()].filter(Boolean).join('\n\n')
```

`shareText()` 完全没有尊重 `hideSource`/`hideTags`：卡片绘制路径（drawQuote/drawFooter/drawKnowledge）会按开关隐藏出处，但“复制文字”仍把 `input.source` 拼进结果。用户点了“隐藏出处”之后复制出去的文本依然带书名/章节，属于隐私/一致性 bug。

## 147. [bug] `src/lib/share-visual.ts:362`

```
ctx.font = font
  const key = phrase.trim()
```

**Canvas 状态泄漏**：本文件其余绘制函数（`drawTracked`/`drawChip`/`drawHairline`/`drawGhostNumber` 等）都严格成对 `save()/restore()`，而这里直接改写 `ctx.font` 与 `ctx.fillStyle` 且函数结束后不恢复。调用方（`share-card.ts` 中多处 `drawEmphasizedLines` 之后继续在同一 ctx 上绘制）会被动继承这里的字体与填充色，属于隐蔽的绘制错乱来源；同时本函数又依赖调用方遗留的 `textAlign`/`textBaseline`，读写语义不对称。建议整体包一层 `save()/restore()`，并显式设置 `textAlign`/`textBaseline`。

## 148. [bug] `src/lib/share-visual.ts:367`

```
for (let length = Math.min(key.length, line.length); length >= 3; length--) {
```

**逻辑不一致导致 2 字短语永远无法高亮**：`findKeyPhrase` 明确允许返回长度为 2 的短语（`if (phrase.length >= 2) return phrase`），但这里的匹配循环下界是 `length >= 3`，因此像「自由」「方法」这类 2 字关键短语会被静默跳过，用户看到的高亮时有时无且难以排查。建议把下界改为 2（或提到模块常量并与 `findKeyPhrase` 共用同一最小长度约束）。

## 149. [bug] `src/lib/task-status.ts:7`

```
export function shouldRestoreTask(status: RestorableTaskStatus): boolean {
  return status === 'running' || status === 'paused' || status === 'error'
}
```

这里用白名单 `||` 串判断存在两个问题：
1. **无编译期穷尽保障**：若 `BackgroundTaskRecord['status']` 增加了新状态，本函数依然通过类型检查，但新状态一律返回 `false`。调用方 `src/hooks/useTasks.ts:24`（localStorage JSON 被 `as unknown` 断言成 `BackgroundTask[]`，status 从未经校验）与 `:193`（SQLite TEXT 列直接映射）传进来的很可能是历史值/脏值/未知字符串，此时任务会被静默过滤掉——主进程仍在跑、DB 记录还在，但渲染层任务中心不再显示，用户既看不到进度也无法取消，属于状态丢失类问题。
2. 状态列表与 “需要关注” 的业务语义散落，可读性差。

建议改成显式的穷尽映射（新增状态时因缺键直接编译报错），并对未知值做保守处理（恢复或至少打日志）。

## 150. [bug] `src/lib/tts-cost.ts:3`

```
const chars = Math.max(0, Math.floor(Number(characters) || 0))
  const price = Math.max(0, Number(pricePerK) || 0)
```

**非有限输入未拦截，可能返回 `Infinity` 而不是 `null`**

`Number(characters) || 0` 只能把 `NaN`/`undefined`/`null` 兜底为 0，但 `Infinity`、`-Infinity` 以及超大字符串数字都是 truthy，会被原样带下去：
- `estimateSpeechCost(Infinity, 1)` → 返回 `Infinity`（而不是 `null`），ListenPanel.tsx:398 的 `cost.toFixed(2)` 会渲染出 `¥Infinity`；
- `pricePerK` 同理，用户在设置里误输入 `1e308`（SettingsDialog 只做了 `Number(x) || 0` + `Math.max(0, …)`，没有上界/有限性校验）就会得到 `Infinity` 的费用估算。

对一个用于“付费前的费用提示”的工具函数来说，这会直接破坏成本可见性。建议先做 `Number.isFinite` 校验，非法输入统一返回 `null`。

## 151. [bug] `src/lib/useDialogFocus.ts:14`

```
const closeRef = useRef(onClose)
  closeRef.current = onClose
  const initialRef = useRef(initialSelector)
  initialRef.current = initialSelector
```

在渲染函数体内直接给 ref 赋值属于渲染期副作用，违反 React 规则：并发渲染下若本次 render 被丢弃/重放，`closeRef`/`initialRef` 已经被改成未提交版本的值，Esc 可能调用到错误的 `onClose`（对话框场景里这往往是"放弃/保存编辑"的分支，代价较高）。建议把赋值放进 effect 里同步。

## 152. [bug] `src/lib/useDialogFocus.ts:21`

```
const root = rootRef.current
    if (!root) return
```

`root` 在 effect 建立时被快照并闭包捕获，存在两个隐患：1) 若 `open` 变为 true 时 `rootRef.current` 还未挂载（节点在后续 commit 才出现，或 ref 挂在内层被条件渲染的元素上），effect 直接 return，焦点圈定/Esc/焦点归还全部静默失效，调用方无从感知；2) 若在 `open` 保持 true 期间对话框 DOM 节点被重建（key 变化、外层条件包裹切换），`onKey`/`focusable` 仍持有已脱离文档的旧节点，`root.contains(document.activeElement)` 恒为 false，焦点陷阱彻底失效。建议在处理函数内读 `rootRef.current`，并在 root 尚未就绪时用 MutationObserver/依赖重跑 effect。

## 153. [bug] `src/lib/useDialogFocus.ts:41`

```
if (document.querySelector('.ui-select-popover')) return
```

这里用全局 `document.querySelector('.ui-select-popover')` 判断"是否有下拉弹层"，粒度过粗：只要文档中任何位置存在下拉弹层（包括属于另一个/背景对话框的 Select，或某个组件卸载后残留的弹层），当前对话框的 Esc 就会被吞掉，用户无法用 Esc 关闭对话框。此外把具体业务 class 名硬编码在通用 lib 里，形成了对 `src/components/Select.tsx` 的隐式耦合，改名即静默失效。建议由 Select 在弹层根节点上标注归属（如 `data-dialog-owner`），此处只判断"当前对话框内的弹层"，并把该选择器提为具名常量/参数。

## 154. [bug] `src/lib/useDialogFocus.ts:43`

```
if (!root!.contains(active) && !root!.contains(event.target as Node)) return
```

当焦点不在 root 内时（例如 autofocus 目标 `.focus()` 静默失败、用户点击了遮罩层/浏览器 UI、焦点被其它组件抢走），Esc 会直接 return 而不关闭对话框——即使用户明显在操作这个对话框（`event.target` 可能因 composedPath/portal 判定不到）。这会让对话框在 Esc 上"失灵"。建议改为：只要本对话框是顶层 modal，就响应 Esc（或至少用 `document.activeElement === document.body || !document.activeElement` 兜底）。

## 155. [bug] `src/lib/useDialogFocus.ts:50`

```
if (!root!.contains(document.activeElement)) return
```

由于上一行已经 `if (!root!.contains(document.activeElement)) return`，此处 `|| !root!.contains(document.activeElement)` 永远为 false，属于死代码；更重要的是它暴露了逻辑缺陷：作者本意是"焦点逃出对话框时把 Tab 拉回来"，但提前 return 让这一分支根本不可能执行，一旦焦点落到 body 或对话框外，Tab 就会继续在页面背景上漫游，焦点陷阱失效。应移除提前 return，改为焦点不在 root 内时直接聚焦 first/last。

## 156. [bug] `src/lib/useDialogFocus.ts:58`

```
if (event.shiftKey && (document.activeElement === first || !root!.contains(document.activeElement))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (document.activeElement === last || !root!.contains(document.activeElement))) {
```

同上：`!root!.contains(document.activeElement)` 在此处恒为 false（死代码）。结合修正后的 `focusOutside` 判断，让焦点在对话框外时也能被拉回 first/last。

## 157. [bug] `src/lib/week.ts:3`

```
const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
```

**缺少非法日期 / 空值校验，会静默产出 `'NaN-WNaN'` 污染数据**

本仓库的日期大量来自 SQLite 文本列与 EPUB/Readwise/Kindle 导入元数据（对照 `electron/db-reading.ts:375` 已显式做了 `Number.isNaN(date.getTime())` 保护，说明脏日期确实会出现）。当调用方传入 `new Date('不是日期')` 时：`getFullYear()` 得到 NaN → `Date.UTC(...)` 为 Invalid Date → `getUTCDay() || 7` 把 NaN 兜成 7 → 最终返回 `"NaN-WNaN"`，无任何报错；若该值被写入 `weekly_reviews.week`，就形成一个孤立分桶，用户该周的复盘等于丢失。另外调用方以 `as unknown as` 从 DB 取值，传入 `null`/`undefined` 时会直接抛 TypeError（`date.getFullYear is not a function`），错误信息不可读。

建议在计算前做空值兜底与有效性校验，失败时抛出带上下文的明确错误（或按业务约定回退到当前时间并记录日志），避免把非法值继续传播到持久化层。

## 158. [bug] `src/lib/xhs-carousel.ts:334`

```
used += gap + headingHeight + chunk.length * BODY_LINE_HEIGHT + metaHeight
```

`packCards` 的高度预算与 `drawStack` 的实际绘制高度模型不一致，页面有溢出风险：装箱只累加 `headingLines*58 + 8 + bodyLines*50 + meta(44)`，而绘制时每个 part 外面还套了一层 `padding = 26`（上下共 52）、标题后间距是 20（此处按 8 计）、标签块高 40（此处按 44 计）、卡片间隙 24（此处按 `CARD_GAP = 44` 计）。当一页排了 3~4 个 part（`perPage` 在章节模式下会涨到十几）时，`drawStack` 的 `totalHeight` 会明显超过 `bottom - top = 924`，而 `cardTop = top + Math.max(0, ...)` 不会收缩内容，最终圆角卡片会压到分页点（y=1332）甚至画布外（1440）。建议让两处共用同一个 `blockHeight` 计算函数（含 padding 与真实 gap），或在 `drawStack` 中对超出部分做缩放/丢弃并给出 warning。

## 159. [bug] `src/lib/xhs-carousel.ts:524`

```
return {
    lines: lines.slice(0, Math.max(1, Math.floor(maxHeight / lineHeight))),
```

`fitText` 兜底分支直接把超出的行 `slice` 掉，既不补省略号，也不向调用方返回“是否发生截断”的标志。调用方（`drawCover` 标题、`drawFeature` 正文、`drawClosing` 金句）无法感知内容丢失，导出到小红书的图片会呈现“句子说到一半就没了”的效果，属于用户可见的内容损失。建议至少在最后一行末尾补 `…`，并返回 `truncated: boolean` 供调用方/`plan.warnings` 使用。

## 160. [bug] `src/lib/xhs-carousel.ts:1077`

```
ctx.fillText(header.lines[0] ?? '', LEFT + 26, 156)
```

`drawContent` 的页头只绘制 `header.lines[0]`，`fitText` 返回的其余行被静默丢弃（且 `fitText` 的兜底分支是 `lines.slice(...)` 截断、不加省略号）。`page.chapterTitle` 与回退的 `plan.title` 都来自用户/AI 文本，长度不可控，长章节名会在画面上凭空少半句话，导出的图片里用户看不到任何截断提示。建议改用本文件已有的 `fitOneLine`（会补 `…`），或允许两行并相应调整下方 `《书名》` 的 y 坐标。

## 161. [performance] `src/lib/content-view.ts:129`

```
export function contentSnippet(item: ContentItem, length = 140): string {
  return contentToMarkdown(item).replace(/\s+/g, ' ').trim().slice(0, length)
}
```

两处问题：1) `contentSnippet` 在列表里逐行调用，而 `contentToMarkdown` 会对整段 JSON 做 `JSON.parse` 并拼接全文——PDF 页/整本成稿可达数百 KB，列表每次重渲染（滚动、切状态、收藏）都会重复解析全部行，明显卡顿风险。建议按 item 引用做 WeakMap 缓存，或为摘要走只解析前若干字符的轻量路径（调用点也宜用 `useMemo`）。2) `slice(0, length)` 按 UTF-16 码元截断，若第 140 位正好落在 emoji 等代理对中间会产出半个字符（显示为乱码 `?`），建议用 `Array.from(...).slice(0, length).join('')`。

## 162. [performance] `src/lib/flow-image.ts:104`

```
for (let y = offsetY; y < canvas.height; y += step) {
    for (let x = offsetX; x < canvas.width; x += step) {
```

点阵是逐个点 `beginPath + arc + fill` 画的。画布尺寸是 CSS 尺寸 × PIXEL_RATIO（最长可达约 4800×9600），而 `step = 22 * zoom * pixelRatio` 在 zoom 取下限 0.2 时只有 8.8px，最坏情况要画约 550×1090 ≈ 60 万次 arc/fill，且全部在渲染进程主线程同步执行，会卡住界面数秒。建议改成一个 tile 大小（step×step）的离屏 canvas + `createPattern` 平铺，一次 `fillRect` 完成。

## 163. [performance] `src/lib/highlight.ts:83`

```
if (code.length > 12_000) {
      const result = hljs.highlight(code, { language: 'plaintext' })
      return { html: result.value, language: 'plaintext' }
    }
    const result = hljs.highlightAuto(code)
```

两点问题：1) `highlightAuto` 会对已注册的全部语言（`highlight.js/lib/common` 约 37 种）逐一做词法扫描，最长 12000 字符全部同步跑在渲染进程主线程；EPUB/Markdown 一章里往往有十几个代码块，累计会明显卡顿。建议只对截断样本做识别（例如前 2000~4000 字符），着色仍用全文。2) `12_000` 是与业务/性能相关的魔法数，且缺少注释说明依据，建议抽成具名常量（如 `AUTO_DETECT_MAX_LENGTH`）。另外显式语言分支没有长度上限，超大代码块仍会被完整 tokenize，最好一并加上限保护。

## 164. [performance] `src/lib/publish-package.ts:93`

```
archive: zipSync(files, { level: 6 }),
```

`zipSync` 是同步压缩：level 6 deflate 会在渲染进程主线程上跑完整份 HTML（含内联的 Mermaid SVG）与 Markdown，一本笔记量级的书动辄几百 KB～几 MB，导出时对话框会明显卡顿甚至无响应（busy 态的转圈也在同一线程上无法重绘）。fflate 提供了异步版本 `zip(files, (err, data) => …)`，或包一层 Promise 用 `await`，可以保持 UI 可交互；若坚持用 `zipSync`，至少应降到 level 1～3 以减少阻塞时间。

## 165. [performance] `src/lib/text-diff.ts:49`

```
const columns = rightMid.length + 1
    const dp = new Uint32Array((leftMid.length + 1) * columns)
```

这里在中断处一次性申请 4,000,000 个 `Uint32Array` 元素 ≈ 16MB 内存，并同步跑完最多 400 万次内层循环。该函数目前被 `TextDiffDialog` / `VersionDiffDialog` 放在 `useMemo` 中于渲染阶段调用，对整章/整篇做版本对比时会有几十至上百毫秒的同步计算 + 大数组分配，直接冻结渲染主线程（帧丢失、对话框打开卡顿）。另外由于 `min(L,R)² ≤ L*R ≤ MAX_LCS_CELLS`，LCS 长度上界只有 2000，用 `Uint16Array` 就足够，内存可减半。建议：1）改用 `Uint16Array`；2）把阈值按「字节预算」定义并加注释；3）或将 `MAX_LCS_CELLS` 降到更保守的值（如 1_000_000），并在注释中说明降级策略对用户的可见影响。

## 166. [performance] `src/lib/xhs-carousel.ts:440`

```
while (contentPages.length > 16 && perPage < 20) {
      perPage += 1
      contentPages = buildPages(perPage)
    }
```

这里用同一个 `measure`（Canvas 2D context）反复做整篇文本测量，成本被放大：1) `while` 每轮都重新调用 `buildPages`，而 `packCards` 内每张卡的 `wrapLines` 结果与 `perPage` 无关，属于可复用计算，最坏情况要重复测量 ~18 次（`hookScore`/`cardScore` 也在排序比较器里被 O(n log n) 次重复执行正则）；2) `selectedCards.filter(card => group.notes.some(...))` 是 O(组数 × 卡数 × 每组笔记数) 的嵌套线性查找。对一个几百条知识点的书来说，`planXhsCarousel` 会在渲染主线程上跑很久（该函数在 `useEffect` 里同步调用，会直接卡住对话框）。建议：先把每张卡的 `headingLines/bodyLines` 预计算并缓存（perPage 只影响装箱），并把 `group.notes` 的 id 预先做成 `Set`。

## 167. [other] `src/hooks/useViews.ts:65`

```
useEffect(() => {
    if (mainView === 'compose' && bookId) setComposeMountedBookId(bookId)
  }, [mainView, bookId])
```

这个 effect 与 `openCompose` 重复维护同一份「挂载哪本书」的状态，是典型的派生状态被存成 state，带来两个副作用：
1. 只要 `bookId` 变化（搜索切书、`refreshBook`、翻页导致的重新 open 等），即使用户正在成书页看生成结果/编辑草稿，也会被强制改挂载目标；App.tsx 中 `<BookCompose key={book.id}>` 会因此重挂载，丢掉进度与未保存的编辑——这与接口注释「成书页一旦打开就保持挂载，不会丢失进度和结果」相矛盾。
2. 反向缺失兜底：`bookId` 变为 null（书被关闭/删除）时这里不做任何处理，`mainView` 仍是 'compose'，用户会停在空白页。

建议：把意图写成显式规则（例如只在 `mainView` 进入 compose 的那一次同步 bookId，或改为派生值 `composeMountedBookId ?? bookId`），并在无可用书时把视图退回 reader/书架。

## 168. [other] `src/lib/citations.ts:13`

```
function clean(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}
```

缺少空值防御，且与同目录 `citation.ts` 的 `clean` 实现不一致：`value.replace` 在 `value` 为 `undefined/null`（SQLite 列可为 NULL、IPC/导入数据字段缺失，运行期并不受 TS 类型约束）时会抛 `TypeError: value.replace is not a function`，导致整个发布包导出失败。参数类型放宽并兜底即可。

## 169. [other] `src/lib/citations.ts:17`

```
export function apaCitation(input: CitationInput): string {
  const author = clean(input.author) || t('佚名')
  return `${author}. (${yearOf(input.date)}). ${clean(input.title)}.`
}
```

标题为空/仅空白时会产出畸形引用：`clean(input.title)` 为 `''`，APA 结果变成 “佚名. (2026). .”，BibTeX 为 `title = {},`，RIS 为 `TI  - `，且 APA 里标题结尾本身带 “。”/“.” 时还会出现双句点。同项目 `citation.ts` 已有 `t('未命名')` 兜底与 `trimTrailingDot`，此处应保持一致。

## 170. [other] `src/lib/citations.ts:22`

```
export function bibtexCitation(input: CitationInput): string {
```

与 `src/lib/citation.ts` 存在两套并行的 BibTeX/RIS/APA 生成逻辑（`formatCitation` 与 `apaCitation/bibtexCitation/risCitation`），键名规则、转义策略、缺失值兜底都不相同，且本文件版本明显更弱（见上述转义与 n.d. 问题）。重复实现容易在修复时只改一处而继续分叉，建议让 `publish-package.ts` 复用 `citation.ts` 的 `formatCitation`，或把本文件收敛为其薄封装。

## 171. [other] `src/lib/citations.ts:26`

```
.replace(/[^a-z0-9一-鿿]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'thinread-note'
```

slug 字符集只覆盖 ASCII 小写字母数字 + CJK 统一表意文字（一-鿿），对日文假名、韩文、西里尔、阿拉伯文以及带重音的拉丁字母（é/ü/Ñ）会被整体替换成 `-` 再被 `^-|-$` 清空，导致所有非拉丁/非汉字标题都退化成同一个 `thinread-note` 键；一个 .bib 文件里多条条目键名重复会直接让参考文献工具报 duplicate entry。另外 `.slice(0, 40)` 在截断处可能留下尾部 `-`（如 “a-非常长的标题…”）。

## 172. [other] `src/lib/flow-image.ts:49`

```
const declarations = SVG_STYLE_PROPERTIES.map((name) => `${name}:${computed.getPropertyValue(name)}`).join(';')
    if (!declarations) continue
```

这里存在死代码与无效样式膨胀两个问题：`SVG_STYLE_PROPERTIES` 是非空常量数组，`map().join(';')` 的结果永远是形如 `fill:;fill-opacity:;…` 的非空串，因此 `if (!declarations) continue` 分支永远不会执行（属于恒假分支）。更实际的影响是：对 `svg, svg *` 命中的每个元素都写入 24 条属性（其中大量为空值），大地图可能有上千个 SVG 子元素，会显著放大克隆后的 CSS 体积并拖慢 `toPng`。建议只写入真正取到值的属性。

## 173. [other] `src/lib/genres.ts:4`

```
export const BOOK_GENRE_OPTIONS: Array<{ value: BookGenre; label: string }> = [
  { value: 'auto', label: t('自动判断') },
```

**i18n 反模式：在模块顶层调用 `t()`，标签被固化在 import 时刻**

`BOOK_GENRE_OPTIONS` 是模块级常量，`t('自动判断')` 等在模块首次求值时就执行完毕，而 `t()`（src/lib/i18n.ts）依赖可变的模块级 `locale`。因此运行时调用 `setLocale('en')` 后，这份数组里的 label 仍是中文，不会随语言切换刷新——除非整页重载。现在的调用方只能靠“二次翻译”绕过（BookCompose.tsx:887 `t(option.label)`），这是一个脆弱且隐晦的约定：任何忘记再包一层 `t()` 的新调用点在英文界面下都会显示中文；反之若某天 label 恰好与英文 key 撞车还会被二次翻译污染。

建议：模块里只保存中文源文（不做翻译），把翻译时机推迟到渲染期；或者改成函数/getter，让每次读取都走一遍 `t()`。同时用 `Record<BookGenre, string>` 保证与 `shared/types.ts` 的 `BookGenre` 枚举穷尽同步（新增体裁时编译期即报错，见另一条评论）。

## 174. [other] `src/lib/genres.ts:16`

```
export function bookGenreLabel(genre: BookGenre | undefined): string {
  return BOOK_GENRE_OPTIONS.find((item) => item.value === genre)?.label ?? t('自动判断')
}
```

**未匹配到的 genre 被静默显示为「自动判断」，语义错误且无兜底告警**

`find(...)` 未命中时统一回退 `t('自动判断')`。但这里的“未命中”有两种完全不同的原因：
1. `genre === undefined`（用户确实没设置）→ 显示「自动判断」合理；
2. `genre` 有值但不在选项表内（历史数据、旧版本写入库的取值、或后续给 `BookGenre` 新增枚举却忘了在本文件补条目）→ 显示「自动判断」是错的，会把一本已标记为具体体裁的书在 UI 上伪装成“未设置”，用户看不到真实值，也掩盖了选项表与类型定义不同步的问题。

另外 `bookGenreLabel(genre)` 已经（按第一条评论所述）返回了“可能翻译过、也可能没翻译”的字符串，调用方却又包了一层 `t()`，语义不清晰。建议显式区分这两种情况，未识别的取值回退到「其他」或直接原样展示，便于暴露数据异常。

## 175. [other] `src/lib/xhs-carousel.ts:71`

```
chapterId?: string | null
```

`PlanInput.chapterId` 在整个文件里从未被读取（`contentGroups` 对 `scope === 'chapter'` 直接返回全部 `input.notes`，不做章节过滤）。调用方 `XhsCarouselDialog.tsx` 却显式传入 `chapterId: selectedChapterId`，这会给后续维护者造成“已按章节筛选”的错觉：一旦调用方改为传入整本书的 notes（或 supplement 的 chapterId 与当前章节不一致），其他章节的卡片会直接混入单章输出。建议在 `contentGroups` 中真正使用该字段做过滤，或删掉该入参并加注释说明由调用方保证 notes 已按章过滤。

## 176. [maintainability] `shared/extensions.ts:1`

```
export type ExtensionCapability =
  | 'browser:capture'
```

能力清单在这里以字面量联合类型定义，同时在 `scripts/check-capabilities.mjs` 中又硬编码了一份 `allowed = new Set([...])` 白名单（第 5-12 行），存在双份真相来源。后续新增/重命名能力时很容易只改一处：若脚本白名单漏更新，扩展清单校验会静默放行未知能力（属于权限边界风险）；若这里漏更新，则 TS 类型与运行时校验不一致。建议导出一份常量数组并派生类型，让校验脚本和 UI 都复用同一份数据。

## 177. [maintainability] `shared/ipc-schemas.ts:9`

```
export const noteKindSchema = z.enum(['condensed', 'summary', 'claim', 'point', 'question', 'thought', 'highlight'])
```

`noteKindSchema` 的字面量联合与 shared/types.ts:28 的 `NoteKind` 是手抄的两份；同样问题还有 `bookShelfStatusArgs` 里的 `['inbox','reading','finished','archived']`（vs `BookShelfStatus`，types.ts:6）和 `pdfAnnotationColor`（vs `PdfAnnotationColor`，types.ts:1317）。这类重复一旦漂移（例如新增一种标注颜色或书架状态），表现是主进程用「参数无效」拒绝合法操作——用户点保存标注/切书架直接报错，且没有任何编译期提示。建议单一来源：在 shared/types.ts 导出 `const NOTE_KINDS = [...] as const`，此处 `z.enum(NOTE_KINDS)`，类型再由 `z.infer` 反向提供。

## 178. [maintainability] `shared/schemas.ts:28`

```
] as const satisfies readonly NoteKind[]
```

这里（以及 `DIVERGENCE_TYPES` / `RELATION_NODE_KINDS` / `RELATION_ROLES` / `RELATION_EDGE_KINDS`）的 `as const satisfies readonly NoteKind[]` 只校验“数组元素都是合法枚举值”，**不校验是否覆盖了联合类型的全部成员**。结合 `noteSchema` 被用于 `notesArtifactSchema`（`electron/db.ts:640` 撤销路径没有 `db-notes.ts:786` 那样的损坏行修复兜底），一旦 `shared/types.ts` 新增 `NoteKind`/`RelationRole` 而忘记同步这里，会出现“合法数据被 schema 拒绝、整份笔记 artifact 无法恢复”的静默回归。本文件中 `theme` 漏掉 `'night'` 就是这个缺陷已经真实发生的例证。建议加一个双向（穷尽性）断言，或反过来由 schema 推导类型。

## 179. [maintainability] `shared/types.ts:1859`

```
expandNote(noteId: string): Promise<Note>
  compareChapterNotes(input: CompareNotesInput): Promise<CompareNotesResult>
  compareBookCompose(input: CompareComposeInput): Promise<CompareComposeResult>
  getSettings(): Promise<SettingsView>
```

`ReadingApi` 接口里 `compareChapterNotes` / `compareBookCompose` 被重复声明了两次（本处与上方 `cancelComposeSectionRewrite()` 之后各一次）。TS 允许接口中同名同签名成员存在（视为重复声明/重载），不会报错，但会带来两个隐患：1) IPC 契约出现两份真相，后续只改一处签名时会产生「重载」语义，preload 与主进程实现可能静默不一致；2) 阅读者误以为存在两种调用形式。建议删除这一份重复声明，只保留一处。

## 180. [maintainability] `src/hooks/useFormatPanel.ts:136`

```
const result = await bridge.formatChapter(chapterId, instruction, options)
        if (token !== tokenRef.current) return
```

**排版结果被两条路径重复写入，行为不一致**

主进程 `ai:format-chapter` 在返回结果之前已经 `sender.send('chapter:formatted', result)`（electron/ipc.ts:1097-1105），所以同一次排版会先由 `onChapterFormatted` 写入一次（含 `offerFormatUndo`），再由这里写一次（含 `setMessages` 追加 AI 消息）。两条路径的字段不完全对称：事件路径不带 `token` 校验，promise 路径带；`removed`/`chars`/`style` 被连续设置两次，后续若只改其中一条路径很容易出现“撤销按钮出现了但消息没记录”之类的偏差，也属于重复逻辑。

建议统一以事件为唯一写入来源，promise 只负责 `messages` 与 `busy` 收尾；或让事件回调在检测到本 hook 自己发起的请求（token 匹配）时跳过重复写入。

## 181. [maintainability] `src/hooks/useGeneration.ts:101`

```
if (bookId) {
        void bridge
          .listNotes(bookId)
          .then((items) => {
            setAllNotes(items)
            setBooks((current) =>
              current.map((item) => (item.id === bookId ? { ...item, noteCount: items.length } : item)),
            )
          })
          .catch(() => undefined)
      }
```

这段 `listNotes → setAllNotes → 更新 noteCount` 逻辑与下面 `onBookGenerationDone` 中的实现完全重复（仅 `bookId` / `event.bookId` 不同），应抽取成 `refreshBookNotes(id)` 并用 `useCallback` 缓存后复用。另外这里的 `if (bookId)` 不在 `event.chapterId === chapterId` 的保护内：整本生成时每个章节的 done 事件都会触发一次全量 `listNotes` IPC，建议明确注释这是有意为之的“实时计数刷新”，或合并为低频刷新。

## 182. [maintainability] `src/hooks/useGeneration.ts:132`

```
text: event.cancelled
          ? t('整本生成已取消。')
          : `${t('整本生成完成：新生成 ')}${event.generated}${t(' 节')}${event.failed.length > 0 ? `${t('，失败 ')}${event.failed.length}${t(' 节')}` : ''}。`,
```

把一句完整文案拆成多个 `t()` 片段再拼接，破坏了以中文原文为 key 的词典方案：英文语序、量词和单复数都无法表达（本项目已提供 `countUnit(count, many, one)` 专门处理这种情况，BookCompose.tsx 就是这么用的），而且 `。` 被孤立在模板尾部，英文下会产生悬挂标点。此外三元里再嵌套三元（`${... ? ... : ''}`）也不符合“禁止嵌套三元”的约定。建议改为整句 key + `countUnit`，或引入带插值的翻译函数。

## 183. [maintainability] `src/hooks/useGeneration.ts:155`

```
const generate = useCallback(async (fresh = false) => {
    if (!chapterId) return
    setError(null)
    setGenerating(true)
```

`generate` 没有重入保护，`generating === true` 时再次调用会再发一次 `notes:generate`；主进程用 `beginNotesRun` + `run.isCurrent()` 让旧 run 停止写入，但旧的 provider 请求已经发出，会产生重复计费与结果被覆盖的风险（本项目对 AI 成本上限敏感）。App 侧的 preflight 弹窗与 `disabled={generating}` 依赖调用方自觉，不宜作为唯一防线。建议用 ref 做同步 guard（避免把 `generating` 加进依赖导致回调身份频繁变化）。

## 184. [maintainability] `src/hooks/useNoteStore.ts:36`

```
const patchNote = useCallback((updated: Note) => {
    setNotes((current) => current.map((note) => (note.id === updated.id ? updated : note)))
    setAllNotes((current) => current.map((note) => (note.id === updated.id ? updated : note)))
  }, [])
```

两点问题：1) patchNote 用 map 只做“替换”，若该笔记当前不在列表里（新建/撤销恢复后尚未 refresh），会被静默丢弃，用户看不到刚保存的笔记，建议对缺失情况追加或显式回退到 refreshNotes；2) notes 与 allNotes 是同一份数据的两个独立 state，两处分别 setState 之间并非原子更新，且 useNoteActions 第 158-159 行又重复实现了一遍完全相同的逻辑。建议把 notes 改为 useMemo(() => allNotes.filter((n) => n.chapterId === chapterId), [allNotes, chapterId]) 派生，或者对外只提供成对更新的语义化 API，消除双份状态导致的错乱风险。

## 185. [maintainability] `src/hooks/useNoteStore.ts:36`

```
const patchNote = useCallback((updated: Note) => {
    setNotes((current) => current.map((note) => (note.id === updated.id ? updated : note)))
    setAllNotes((current) => current.map((note) => (note.id === updated.id ? updated : note)))
  }, [])
```

两点问题：1) patchNote 只做“替换”，若该笔记当前不在列表里（新建、撤销恢复后尚未 refresh），会被静默丢弃，用户看不到刚保存的笔记，建议缺失时追加或显式回退到 refreshNotes；2) notes 与 allNotes 是同一份数据的两个独立 state，两次 setState 之间并非原子更新；且 useNoteActions 第 158-159 行又重复实现了一遍同样的 map 逻辑。建议把 notes 改为 useMemo 从 allNotes 按 chapterId 派生，或对外只提供成对更新的语义化 API，消除双份状态带来的错乱风险。

## 186. [maintainability] `src/hooks/useNoteStore.ts:36`

```
const patchNote = useCallback((updated: Note) => {
    setNotes((current) => current.map((note) => (note.id === updated.id ? updated : note)))
    setAllNotes((current) => current.map((note) => (note.id === updated.id ? updated : note)))
  }, [])
```

两点问题：1) patchNote 只做替换，若该笔记当前不在列表里（新建或撤销恢复后尚未 refresh），会被静默丢弃，用户看不到刚保存的笔记，建议缺失时追加或回退到 refreshNotes；2) notes 与 allNotes 是同一份数据的两个独立 state，两次 setState 之间不是原子更新，且 useNoteActions 第 158 到 159 行又重复实现了同样的 map 逻辑。建议把 notes 改为按 chapterId 从 allNotes 派生（useMemo），或对外只提供成对更新的语义化方法。

## 187. [maintainability] `src/hooks/useOrganize.ts:69`

```
if (!bookId) return
      try {
        await bridge.applyChapterFlags(flags)
        await refreshBook(bookId)
      } catch (err) {
        notify({ kind: 'error', text: messageOf(err) })
      }
```

`applyChapterFlags` 与下面的 `deleteChapterList` 逻辑完全重复(同一套 bookId 守卫 + try/catch + `refreshBook` + `notify`),后续任一处改错误处理都容易漏改另一处。此外这里的 `if (!bookId) return` 是静默失败:用户在整理面板点"应用标记"时既没有刷新也没有任何提示,看起来像操作成功了;同时 `await` 之后仍用闭包里的 `bookId` 调 `refreshBook`,若期间已切书会刷新旧书而不是当前书。建议抽一个公共 helper,并在无 bookId 时给出错误提示。

## 188. [maintainability] `src/hooks/useReaderStyle.ts:34`

```
if (stored === 'paper' || stored === 'plain' || stored === 'warm' || stored === 'folio' || stored === 'night') return stored
```

主题列表被硬编码在这里（同时也出现在 `SettingsDialog.tsx` 的 `THEME_OPTIONS`），而 `stored` 是 `string`，TypeScript 不会检查这些字面量是否仍属于 `ReaderStyle['theme']`。后续新增主题时，如果 `loadStoredTheme` 忘了同步，用户存的合法主题会被判定为非法并回落成默认主题，表现为「重启后主题被重置」。建议在 `shared/types.ts` 导出 `const READER_THEMES = [...] as const` 并用它派生类型与校验。

## 189. [maintainability] `src/hooks/useReaderStyle.ts:54`

```
const [appTheme, setAppTheme] = useState<ReaderStyle['theme']>(loadStoredTheme)
```

`appTheme` 与 `readerStyle.theme` 是同一份数据的两个来源，但这里只维护了前者：`setAppTheme` 会写 `<html>` class 与 localStorage，却不会同步 `readerStyle.theme`，导致调用方必须自己记得同时改两处（见 `App.tsx` 的 `changeAppTheme`）。任何一处漏改（例如 `useBookshelf` 打开书时用 `helpers.appTheme` 覆写）都会让 state 与实际渲染主题不一致。建议在本 hook 内部用一个 effect 把 `appTheme` 同步进 `readerStyle.theme`，对外只保留单一入口。

## 190. [maintainability] `src/hooks/useShare.ts:69`

```
setShareTarget({
        note: {
          id: note.id,
          title: noteDisplayTitle(note),
          content: note.content,
          quote: note.quote,
          tags: note.tags,
          bookTitle: book.title,
          chapterTitle: note.chapterId ? (chapterTitles[note.chapterId] ?? null) : null,
          kind: note.kind,
        },
      })
```

此处内联构造 ShareNote 的字段映射与 `libraryNoteToShareNote()` 几乎完全重复（仅 bookTitle/chapterTitle 来源不同）。重复逻辑会导致后续 `ShareNote` 增删字段时漏改一处（例如新增 `role`/`importance` 时卡片渲染不一致）。建议抽一个 `toShareNote(note, bookTitle, chapterTitle)` 公共函数，让 `libraryNoteToShareNote` 与本回调都复用它。

另外该回调依赖当前环境中的 `book`，完全忽略了 `note.bookId`；目前 NotesPanel 只对本书笔记传 `onShare` 所以未暴露问题，但一旦用于跨书/相关推荐笔记就会标错书名，建议顺手加一层 `note.bookId !== book.id` 的防御（或改为按 note 自身归属取书名）。

## 191. [maintainability] `src/hooks/useTasks.ts:59`

```
const title =
    record.kind === 'compose'
      ? `${t('成稿')} · ${record.targets[0]?.title ?? ''}`
      : chapterTarget
```

**可维护性（嵌套三元）**：这里是 4 层嵌套三元（内部还有 3 层），`detail`、`taskFromAiJob` 的 `prefix`、`composeOptionsOf` 的 `voice`、以及三个 done 回调里的 `status:`/`detail:` 都是同类问题，`detail` 那段更是 6 层嵌套，几乎不可读，也与项目“不允许嵌套三元”的规范冲突。建议抽成 `titleOf(record)` / `detailOf(record)` 模块函数，用 `switch` 或映射表实现。

同时注意一处不一致：整本翻译任务的标题在这里回退成 `t('翻译')`，而 `onBookTranslationProgress` 用的是 `t('整本翻译')`；两者 id 相同（`translate:${bookId}`），一次 `refreshDurableTasks()` 之后同一任务的标题就会突变。

## 192. [maintainability] `src/hooks/useTasks.ts:294`

```
if (!document.hasFocus()) desktopNotify(t('整本生成'), event.cancelled ? t('已取消') : event.failed.length > 0 ? t('有章节失败') : t('已完成'))
      refreshDurableTasks()
```

**重复代码 + 环境守卫不一致**：三个 progress/done 监听器的结构几乎一样（都是 `id` 拼接、`cancelled/failed→error/done` 的三元、`跳过 X 节` 文案拼装、失败 chapterIds 组装 retry、`desktopNotify`、`refreshDurableTasks()`），建议抽 `upsertBulkTask(...)` / `finishBulkTask(...)` 公共函数，可去掉上百行重复逻辑。

另外这一行直接调用 `document.hasFocus()`，而 `desktopNotify` 里却做了 `typeof document !== 'undefined'` 守卫；在没有 DOM 的环境（node 测试、SSR 预渲染）这三处会直接抛 `ReferenceError`。建议统一成 `isWindowFocused()` helper。顺带：`6`（任务上限）、`3`（failureSummary 截断）、`300`（写盘防抖）建议提为具名常量。

## 193. [maintainability] `src/hooks/useToast.ts:40`

```
const [queued, ...rest] = pendingRef.current
      pendingRef.current = rest
      setToastState(queued ?? null)
```

**`action` 为真值的排队提示被直接 `setToastState` 写回，绕过了 `setToast` 中的排队判定规则；同时 `-4` 是魔法数。**

1. 这里绕过 `setToast` 目前是安全的（入队的都是无 action 的 info），但一旦将来允许带 action 的提示入队，就会破坏「可撤销提示不被顶掉」的不变量，建议统一走同一个入口（或抽出 `commit(next)` 私有函数复用），避免规则出现两份实现。
2. 队列上限 `4` 属于业务参数（超出后最旧的提示被静默丢弃），建议与 `PLAIN_MS`/`ACTION_MS` 一样抽成具名常量并加注释说明丢弃策略：

```ts
const PENDING_LIMIT = 4 // 超出后丢弃最早的排队提示
```

## 194. [maintainability] `src/lib/audio-export.ts:57`

```
const sample = Math.max(-1, Math.min(1, samples[offset + index] ?? 0))
      pcm[index] = Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff)
```

限幅 + 量化逻辑与 `encodeWav` 重复，而且两处行为并不一致：`encodeWav` 里 `view.setInt16(offset, sample * 0x7fff)` 依赖 ToInt16 向零截断，这里却显式 `Math.round`，导致同一段音频的 WAV 与 MP3 幅度存在系统性微小差异，后续任一侧调整（如加抖动/归一化）很容易被漏改。建议抽成 `function toPcm16(sample: number): number` 供两处共用。

## 195. [maintainability] `src/lib/bookmarks.ts:10`

```
export interface BookmarkView {
  id: string
  bookId: string
  chapterId: string
  chapterTitle: string
```

**重复代码 / 跨进程类型漂移风险**：本文件的 `BookmarkView` 与 `shared/types.ts` 中的 `ReadingBookmark`（L1334）字段完全一致，属于逐字段复制的重复定义。由于这些 view 类型的数据实际来自 electron 主进程 IPC（`electron/ipc.ts` 的 `bookmarks:create`、preload 的 `createBookmark(input: ReadingBookmarkDraft)`），复制而非复用共享类型意味着：一旦主进程返回结构变化（新增字段、字段改名、可选性变化），渲染端不会有编译错误提示，只会在运行时得到 `undefined`（例如 `bookmark.chapterTitle` 缺失直接渲染为空白）。建议改为 `export type { ReadingBookmark as BookmarkView } from '../../shared/types.js'` 之类的再导出，或直接在调用方使用 shared 类型。

## 196. [maintainability] `src/lib/content-view.ts:121`

```
if (Array.isArray(parsed.removed)) return `${t('本次排版移除了 ')}${parsed.removed.length}${t(' 处内容。')}`
```

句子被数字强行切成两段翻译（`本次排版移除了 ` + ` 处内容。`），英文语序不同（如 "Removed N items."）时无法正确表达，且单复数没有处理——文件里的 `countUnit()` 正是为此提供的。另外 key 中含首尾空格，词典里只要少写一个空格就静默回退中文，排查困难。建议改为带占位符的整句 key。

## 197. [maintainability] `src/lib/enhance-code-blocks.ts:154`

```
action:
      action.dataset.codeAction === 'explain'
        ? 'explain'
        : action.dataset.codeAction === 'fix'
          ? 'fix'
          : 'review',
```

这里使用了嵌套三元表达式，违反评审规范（不允许嵌套三元），并且链式 fallback 把任何未知 `data-code-action` 都当作 `'review'`，将来新增按钮时容易静默走错分支。建议改成显式映射表。

## 198. [maintainability] `src/lib/i18n.ts:65`

```
/** 以中文原文为 key 查英文；未覆盖时回退中文，迁移可以逐文件进行。 */
export function t(source: string): string {
```

`t()` 依赖模块级 `locale` 变量，本身不会触发任何重渲染：只有当组件**另外**调用了 `useLocale()` 才会在语言切换时更新。当前仓库里有 30+ 个文件（如 `BookTrashDialog.tsx`、`NotesPanel.tsx`、`citation.ts`、`share-card.ts`、`src/hooks/*`）只 `import { t }` 而不订阅 `useLocale`，这些界面在切换语言后不会更新，必须靠父组件重挂载才“碰巧”正确——这是隐蔽的渲染状态 bug。建议在此处明确契约：要么在 JSDoc 中强制“组件内调用 t() 必须先 useLocale()”，要么导出 `useT()`（`const locale = useLocale(); return useCallback((s: string) => ..., [locale])`）让订阅无法被遗漏，并逐步收敛裸用 `t` 的调用点。

## 199. [maintainability] `src/lib/lab-scope.ts:14`

```
if (tool === 'cross-book-synthesis' || tool === 'reading-path') {
    return `books:${[...bookIds].sort().join(',')}`
  }
```

两个函数对“同一工具”的 scope 归属不一致：`cross-book-synthesis` 在报告侧是书集级（`books:`），但在对话侧落到 `'library'`；`margin-note` 报告侧是章节级，对话侧也是 `'library'`。同一工具的报告缓存键与会话历史键粒度不同，会让 Chat 与 Report 无法共享上下文（换一本书后旧对话仍留在 library 级），属于隐性行为差异，且没有任何注释说明这是有意设计。建议把工具→scope 粒度的映射抽成单一数据源（`shared/` 或 `src/lib/lab-tools.ts` 导出的常量表），两个函数共用，同时消除与 `LabReport.tsx` 中 `CHAPTER_TOOLS`/`BOOK_TOOLS`/`QUESTION_TOOLS` 的硬编码重复。

## 200. [maintainability] `src/lib/lab-tools.ts:10`

```
kind: LabToolKind
  books?: 'none' | 'single' | 'multi'
```

`books` 声明为可选，但下面 19 个条目全部显式赋值；而消费端把 `undefined` 和 `'none'` 完全等价处理（`LabView.tsx:77-83` 的 `sourceHint` 与 218-226 的 sourceLabel 都只判断 `=== 'multi'` / `=== 'single'`）。这意味着新增工具时漏写 `books` 不会有任何编译错误，只会静默丢失书选择器，属于容易踩的坑。另外对 `kind: 'merge' | 'dedupe' | 'pdf'` 而言，`books`/`chapter`/`question` 实际是纯装饰字段（这些 kind 的面板由独立组件渲染，不读这些配置）。建议把 `books` 改为必填，并按 `kind` 拆成判别联合类型，让「pdf 却带 chapter:true」「dedupe 却带 question」这类非法组合在编译期就报错。

## 201. [maintainability] `src/lib/lab-tools.ts:24`

```
export const LAB_TOOLS: LabTool[] = [
```

`LAB_TOOLS` 与 `shared/types.ts` 里的 `LabToolId` 联合之间没有任何穷尽性校验：如果以后新增一个 `LabToolId` 却忘记在这里登记条目，`labTool(id)` 会返回 `undefined`，而 `LabView.tsx:34` 用 `?? LAB_TOOLS[0]!` 静默兜底到第一个工具（全库研究），用户点 A 工具看到的却是 B 工具的界面和上下文，属于难排查的静默错位。建议让类型系统保证穷尽，例如用 `Record<LabToolId, LabTool>` 作为索引来源（`export const LAB_TOOLS = Object.values(LAB_TOOL_BY_ID)`），或至少在 `tests/` 里加一条用例断言 `LAB_TOOLS.map(t => t.id)` 与 `LabToolId` 集合一致。

## 202. [maintainability] `src/lib/note-index.ts:10`

```
const WIKI_LINK = /\[\[([^\]\n]+)\]\]/g
```

wiki 链接解析规则与 `src/components/Markdown.tsx:13` 的内联正则 `/\[\[([^\]\n]+)\]\]/g` 完全重复，两处各自维护极易漂移（索引建好了但点击跳转/渲染规则改了，反向链接就会静默失效）。另外该正则是模块级共享的 `g` 标志对象：目前只被 `matchAll` 使用是安全的（`matchAll` 内部会克隆正则、不修改原对象 `lastIndex`），但只要后续有人加一句 `WIKI_LINK.test(...)`/`exec(...)`，跨调用残留的 `lastIndex` 就会造成漏匹配，属于隐蔽的踩坑点。建议抽成共享模块（如 `shared/wiki-link.ts`）导出 `parseWikiLinks(content)` + `normalizeWikiTitle(raw)`，内部每次新建正则或改用带索引扫描的实现。

## 203. [maintainability] `src/lib/preferences.ts:42`

```
const rawGoal = remote.configured
      ? remote.dailyGoal
      : localGoal === null
        ? remote.dailyGoal
        : Number(localGoal)
```

**代码规范：此处为嵌套三元表达式**（`rawGoal` 同样如此），多层条件嵌套在布尔/数值混合返回时很难读，也容易出现上面 `remote.autoNext` 被隐式当作 boolean 的问题。建议抽成小函数表达优先级。

## 204. [maintainability] `src/lib/publish-package.ts:72`

```
description: input.description.trim() || bookDescription(input.markdown, 300),
```

description 的回退逻辑在两个地方用不同长度各算一遍：这里给 `buildBookBlogHtml` 传 `undefined`，由 blog-export.ts 内部用 `bookDescription(args.markdown)`（默认 **150**）兜底；而 metadata.json 这里用 **300**。结果是同一份发布包里 `index.html` 的 `<meta description>` / OG description 与 `metadata.json` 的 description 不一致（BookCompose.tsx 里还另有一处 140），下游若做校验或重新发布会对不上。建议只计算一次并复用同一个变量（另外 300 字符也超出 OG 推荐的 ~200 字节安全长度）。

## 205. [maintainability] `src/lib/reading-plan.ts:46`

```
if (chapterIds.length > 0 && chars >= target) flush()
```

**死代码（永远不成立的分支）**：循环体末尾的 `if (chars >= target) flush()` 已经保证每轮结束时 `chapterIds` 为空且 `chars === 0`（`target = minutes * CHARS_PER_MINUTE >= 400 > 0`）。因此下一轮开始时 `chars >= target` 恒为 false，这里的首个判断分支永远不会进入，属于无效逻辑，会误导后续维护者以为存在“跨天累积”的处理。建议直接删除该行（保留循环后的 `if (chars >= target) flush()` 与末尾的 `flush()`）。

## 206. [maintainability] `src/lib/report-error.ts:22`

```
const api = bridge as
      | { logRendererError?: (value: RendererErrorReport) => Promise<void> }
      | undefined
```

这里对 `bridge` 做了与共享契约脱钩的结构化断言：`bridge` 的类型是 `ReadingApi`（非可空，且 `logRendererError` 在 shared/types.ts 中是必需方法），所以 `| undefined` 分支和 `api?.` 属于按类型永远不会命中的死分支；同时这个匿名结构类型绕过了 `ReadingApi`，将来主进程/preload 调整 `logRendererError` 的签名或语义时，本文件不会有编译错误，问题只会在运行时静默丢日志。建议直接用共享类型调用，保留 `try/catch` 处理 Proxy 取不到 `window.api` 的同步抛错即可。

## 207. [maintainability] `src/lib/share-visual.ts:13`

```
marker: string
  markerSoft: string
```

**未使用的调色板字段**：`marker` / `markerSoft` 在三套主题里都被赋值，但全仓库检索没有任何读取点；而语义上应当使用它们的 `drawMarkerLine` 实际用的是 `palette.accent`。这既增加了每套主题的维护成本，也让「标记色」与「强调色」的分工变成隐式约定（一旦将来想让 paper 主题用更浅的标记色，改 `marker` 将完全不生效）。建议删除这两个字段，或让 `drawMarkerLine` 真正消费 `palette.marker`。

## 208. [maintainability] `src/lib/share-visual.ts:278`

```
export function drawChip(
  ctx: CanvasRenderingContext2D,
  text: string,
```

**死代码**：`drawChip` 在整个仓库（`share-card.ts`、`xhs-carousel.ts`、`tests/`）均无引用，只有定义处的 `export`。文件内注释还写着「参考 daily-post 的 chip」，疑似迁移后遗留。建议删除，或补上真实调用点，避免无人为其维护（例如其内部 `textBaseline` 假设、`padding` 默认值都未被任何测试覆盖）。

## 209. [maintainability] `src/lib/task-status.ts:1`

```
export type RestorableTaskStatus = 'running' | 'paused' | 'done' | 'error' | 'cancelled'
```

`RestorableTaskStatus` 把后台任务状态字面量联合又重写了一遍，而同一份定义已经存在于 `shared/types.ts:314`（`BackgroundTaskRecord['status']`）和 `src/components/TaskCenter.tsx:32`，共三处副本。此外命名有误导性：类型里包含 `'done'`/`'cancelled'` 这些**不可恢复**的状态，实际含义是“任务全部状态”，不是“可恢复状态”。

风险：将来 shared 里新增状态（例如 OCR 侧已有的 `'interrupted'`，或 `'queued'`）时，本文件不会有任何编译错误，新状态会默认落到白名单之外被静默丢弃，重启后用户看不到仍在执行的任务，也无法暂停/取消。

建议直接复用 shared 定义并改名。

## 210. [maintainability] `src/lib/week.ts:2`

```
export function isoWeekLabel(date = new Date()): string {
```

**ISO 周算法在主进程存在完全重复的实现，存在周键分裂风险**

本函数与 `electron/db-reading.ts` 中的 `isoWeekKey()`（约 350–357 行）逐行等价，是复制粘贴式重复。而 `weekly_reviews.week` 这个键同时由两侧生成：渲染进程走 `isoWeekLabel()`（`src/App.tsx:939`、`src/hooks/useNoteActions.ts:76`），主进程迁移/统计走 `isoWeekKey()`。一旦其中一侧修正算法或时区语义（例如改为按 UTC 日期或修正 53 周年份边界）而另一侧漏改，同一自然周会写入 `2026-W45` 与 `2026-W44` 两个不同 key，导致周复盘内容被拆成两条记录、按周聚合的阅读统计丢失。

建议：将该实现下沉到 `shared/`（如 `shared/iso-week.ts`）由 main 与 renderer 共同引用，删除其中一份副本；并在注释中明确「本地日期语义」是两侧共同契约。

## 211. [maintainability] `src/lib/xhs-carousel.ts:256`

```
const chapterId = note.chapterId && order.has(note.chapterId) ? note.chapterId : note.chapterId ? null : null
    if (note.chapterId && !order.has(note.chapterId)) continue
```

`contentGroups` 里这一行存在两个问题：1) 三元表达式嵌套（`a ? b : c ? null : null`），违反项目规范“禁止嵌套三元”；2) 后两个分支都返回 `null`，属于恒等结果的死代码，而且当 `note.chapterId` 存在但不在 `order` 中时，下一行的 `continue` 已经把该情况过滤掉，所以这层的 `note.chapterId ? null : null` 永远不会被读到。整行的实际语义就是“章节可见则用其 id，否则归入未分章”。建议改写为单一条件表达式，去掉冗余分支。

## 212. [documentation] `src/lib/lab-tools.ts:198`

```
title: '卡片去重',
    description: '找出同一本书里高度相似的卡片，合并内容和证据。',
```

描述与实际行为不符，属于会误导用户的文案缺陷：`findDuplicateNotes()`（electron/ai/lab.ts:509-534）在配对时显式要求 `left.note.chapterId === right.note.chapterId`（第 521 行跨章直接 continue），并且只扫描 `listMapNotes(500)` 最近 500 条笔记；`LabDuplicateCards` 界面的运行提示也写的是「只扫描同一章里的知识点 / 论点卡片」。所以它并不是「同一本书里」的全书去重。建议改为「找出同一章里高度相似的卡片」，必要时补一句「仅扫描最近的卡片」。

## 213. [documentation] `src/lib/tts-cost.ts:1`

```
/** 按“元/千字符”估算整章音频费用；未填价格时返回 null。 */
```

**JSDoc 与实际语义不一致，且 `null` 语义被重载**

注释只写了“未填价格时返回 null”，但实际上“字符数为 0 / 为负”、“输入为 NaN 或非法字符串”也一律返回 `null`。这样一来调用方无法区分三种完全不同的场景：①用户还没配单价、②本章没有可计费文本、③入参算错了（上游 bug）。而 ListenPanel.tsx:398 对这三种情况都只是把估算文案置空、照常弹出确认框，用户仍然会继续付费生成——排查“为什么没显示估算金额”时会很困难。

建议补全注释说明返回 `null` 的全部条件，或改为返回可判别结构（如 `{ value: number | null; reason: 'ok' | 'empty-text' | 'no-price' | 'invalid-input' }`），便于 UI 给出针对性提示。

