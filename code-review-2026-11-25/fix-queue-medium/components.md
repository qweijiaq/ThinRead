# medium 待修：components（共 262 条）

排序：security → bug → performance → test → other → maintainability → documentation → style。按顺序处理，做完预算就停。

## 1. [security] `src/components/AppLockScreen.tsx:48`

```
} catch (err) {
      setError(err instanceof Error ? err.message : String(err))
```

**底层错误消息直接透到 UI,既有 i18n 缺失也可能泄露内部细节**

`err.message` 来自 `bridge.verifyAppLock` / `loadAppData`(IPC 与 SQLite 层),可能是英文技术字符串甚至包含数据目录路径、SQL 片段等内部信息,在锁屏这种未解锁界面上展示存在信息暴露面,且未走 `t()` 翻译。建议 UI 统一展示友好文案(如 `t('解锁失败,请重试。')`),原始错误用 `console.error` 或 toast 分级输出。

## 2. [security] `src/components/Markdown.tsx:61`

```
return <div className="mermaid-diagram" dangerouslySetInnerHTML={{ __html: svg }} />
```

SVG 直接注入 DOM，虽然 `renderMermaidSvg` 侧设置了 `securityLevel: 'strict'` + `htmlLabels: false`，但这里的输入来自用户笔记与外部导入内容，防御完全依赖第三方库配置（mermaid 历史上有多个 SVG XSS 绕过）。在 Electron 渲染层，XSS 可直接调用 `window.bridge` 暴露的本地能力（写文件、发起 AI 调用产生费用），建议做纵深防御：注入前用 DOMPurify（或白名单解析）清洗 SVG，并在注释中标明依赖 strict 配置这一前提。

## 3. [security] `src/components/Reader.tsx:1270`

```
void bridge.copyText(`thinread://book/${chapter.bookId}/chapter/${chapter.id}`)
```

深链 scheme `thinread://book/{bookId}/chapter/{chapterId}` 直接内联在组件里，且没有对 id 做任何 URL 编码。这类业务 URL 属于跨模块契约（外部打开、分享、解析端都依赖它），应抽成 shared 层的常量/构造函数（如 `buildChapterDeepLink`），避免后续改 scheme 或 id 含特殊字符时静默生成坏链接。

## 4. [security] `src/components/Select.tsx:184`

```
className="ui-select-popover"
              role="listbox"
              aria-label={ariaLabel}
```

无障碍/语义问题：`role="listbox"` 的元素里直接放了搜索 `<input>` 容器和空态 `<p>`（非 `option` 子元素），违反 listbox 的 children 约束，屏幕阅读器会忽略或读错；同时没有 `aria-activedescendant`，也没有给每个 option 生成稳定 `id`，活动项变化对辅助技术完全不可见（当前只靠 CSS class `is-active`）。建议给 popover 容器改 `role="presentation"`（或 `group`）、内层再套一个 `role="listbox"` 只包含 option，并为每项加 `id` + `aria-activedescendant={...}`。

## 5. [security] `src/components/WebDavPanel.tsx:164`

```
value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://dav.example.com/remote.php/dav/files/me"
```

WebDAV 地址输入框对 scheme 没有任何校验或提示，用户填入 `http://` 时，用户名与密码（含应用专用密码）会以 Basic Auth 明文跨网络发送，而这份凭据还会被持久化到设置里。这里的 placeholder 虽给了 https 示例，但没有拦截/警示能力。

建议：在 `saveAndTest` 前解析 `new URL(url)`，非 `https:` 时给出明确风险确认（或直接拒绝），顺带 `trim()` 并去掉多余尾斜杠，避免远端路径拼接歧义。

## 6. [bug] `src/components/AppLockScreen.tsx:23`

```
if (cooldown <= 0) return
    const timer = window.setInterval(() => setCooldown((value) => Math.max(0, value - 1)), 1000)
    return () => window.clearInterval(timer)
  }, [cooldown])
```

**倒计时 effect 写法导致计时漂移 + 冷却结束后错误文案残留**

1) 依赖数组里放了 `cooldown`,每次 tick 都会 `clearInterval` 再 `setInterval`,把渲染耗时也累加进等待窗口,10 秒冷却实际会 >10 秒。建议记录 `cooldownUntil` 截止时间戳,interval 只依赖“是否处于冷却”这个布尔值,每次 tick 用 `Math.ceil((deadline - Date.now())/1000)` 计算剩余秒数。
2) 冷却归零后,`setError` 写入的“尝试次数过多,请 10 秒后再试”仍然挂在 `role="alert"` 上,用户已可重新输入却看到过期报错,易误判为仍被锁定。建议在冷却结束时清理 error。

## 7. [bug] `src/components/AppLockScreen.tsx:34`

```
const ok = await onUnlock(passcode)
```

**校验用 trim、提交用原值,两者不一致;且异步失败时不清空输入**

守卫条件是 `!passcode.trim()`,而实际提交的是未 trim 的 `passcode`。用户从剪贴板粘贴带首尾空格的密码时,按钮可点但校验必然失败,白白消耗一次尝试额度(并可能触发冷却)。建议在此处明确策略:`onUnlock(passcode.trim())`,或者在注释中说明“密码允许首尾空格,校验仅用于排除纯空白输入”,避免后续改动引入回归。另外 `catch` 分支没有 `setPasscode('')`,失败语义与 `!ok` 分支不一致。

## 8. [bug] `src/components/AppLockScreen.tsx:76`

```
<button type="button" className="text-button muted" onClick={() => void bridge.openDataDir()}>
```

**`void bridge.openDataDir()` 无异常处理,IPC 失败会产生 unhandled rejection 且用户无反馈**

`openDataDir` 返回 `Promise<void>`(`ipcRenderer.invoke`),主进程 `shell.openPath` 失败或 IPC 通道异常时会 reject,这里用 `void` 吞掉了结果,既不反馈给用户也可能触发未处理拒绝。建议加 `.catch` 并复用 `setError`/toast 反馈。

另:该按钮与 SettingsDialog 中的“打开数据目录”按钮逻辑完全重复,建议抽成公共小组件或 `renderOpenDataDirButton()` 复用。

## 9. [bug] `src/components/BookCompose.tsx:304`

```
if (!event.cancelled && event.failed.length === 0) {
          window.setTimeout(() => void compose(true), 350)
        }
```

两个问题：1) `window.setTimeout` 的句柄未在 effect cleanup 中清除，组件卸载或切换到别的书后定时器仍会触发，继续发起 IPC 合并并对已卸载组件 setState；2) 该 effect 依赖数组只有 `[book.id]`，而回调里引用了 `compose`（其内部又依赖 `composing`、`generatedChapters` 等渲染期值），属于过期闭包，`force=true` 只是恰好绕过了 `generatedChapters === 0` 判断，一旦将来去掉 force 就会误判。建议记录 timer id 并在 cleanup 中 `clearTimeout`，同时把 `compose` 用 `useCallback` 包装并加入依赖（或改用 ref 调用最新版本）。

## 10. [bug] `src/components/BookCompose.tsx:352`

```
async function cancelFormat(): Promise<void> {
    await bridge.cancelFormat({ bookId: book.id })
    setFormatting(false)
    setFormatProgress(null)
  }
```

取消类操作没有错误处理：`cancelFormat` / `cancelGeneration` / `cancelCompose` 都是裸 `await bridge.*`，而调用处写成 `void cancelFormat()`，一旦 IPC reject 就是未处理的 Promise rejection，且 UI 已置为「已取消」而主进程任务可能仍在跑，状态不一致。建议 try/catch 后用 `setError` 提示，并把状态回置放进 finally。

## 11. [bug] `src/components/BookCompose.tsx:414`

```
async function compose(force = false): Promise<void> {
    if (composing || (!force && generatedChapters === 0)) return
    setComposing(true)
```

`composing` / `generation.running` 是 React state，同一渲染帧内连续点击（双击或快速点击「一键成稿」+「重新合并」）时闭包读到的仍是旧值 false，重入保护失效，可能并发发起两次合并/整本生成任务，直接翻倍 token 费用（与项目「AI 成本上限」优先级冲突）。建议用 ref 做同步互斥，例如 `if (composeLockRef.current) return; composeLockRef.current = true`，在 finally 中释放；`generateBook`/`oneClick` 同理。

## 12. [bug] `src/components/BookCompose.tsx:433`

```
const message = err instanceof Error ? err.message : String(err)
      if (message.includes('取消') || message.toLowerCase().includes('cancel')) setNotice(t('已取消合并。'))
```

用异常文案做流程判断很脆弱：项目走 i18n（中文原文为 key，英文环境会替换成英文句子），一旦提示语被改写或主进程返回「Aborted」/「AbortError」等不同措辞，取消就会被误报为红色错误，用户以为合并失败。建议主进程返回结构化的错误码（如 `err.code === 'cancelled'`）或自定义 Error 子类来判断，而不是匹配本地化字符串。

## 13. [bug] `src/components/BookCompose.tsx:448`

```
async function selectVersion(id: string): Promise<void> {
    setSelectedVersion(id)
    const artifact = history.find((item) => item.id === id)
```

切换历史版本同样会丢弃未保存的编辑：函数后续直接 `setArticle(...)` + `setDirty(false)` + `setEditing(false)`，而调用处是 `onChange={(value) => void selectVersion(value)}`，用户误点下拉框即失去当前草稿。建议在 `dirty` 时先 `confirmDialog` 确认，或阻止切换。另外该函数标记为 `async` 却没有任何 try/catch（虽当前无 await，属遗留结构），若后续加入 IPC 调用会变成未处理 rejection。

## 14. [bug] `src/components/BookTrashDialog.tsx:22`

```
export function BookTrashDialog({ open, onClose, onChanged }: BookTrashDialogProps): JSX.Element | null {
```

**缺少 `useLocale()`，语言切换后本组件不会重渲染**（中）

`t()` 只是普通函数、不订阅 locale 变化（src/lib/i18n.ts:66），所以项目里 36 个组件（含同类的 NoteTrashDialog、ConfirmDialog、ChapterTrashDialog 的宿主场景）都会显式调用 `useLocale()` 来获得响应式重渲染。本组件通篇使用 `t()` 却没有调用，导致在对话框保持打开时切换语言，标题、按钮、提示文案会停留在旧语言。

## 15. [bug] `src/components/BookTrashDialog.tsx:27`

```
const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose, 'button')
```

**Esc 关闭对话框未受 `busy` 保护**（中）

这里把 `onClose` 直接交给了 `useDialogFocus`，而 `useDialogFocus` 在 Escape 分支里会无条件调用 `closeRef.current()`（见 src/lib/useDialogFocus.ts:46）。本组件其它两处关闭入口都做了保护：遮罩 `onMouseDown={() => !busy && onClose()}` 和关闭按钮 `disabled={Boolean(busy)}`，唯独键盘 Esc 漏掉了。

后果：在「恢复 / 彻底删除 / 清空回收站」的 IPC 仍在进行时按 Esc，对话框立即隐藏，但异步回调稍后仍会对本组件 `setBooks/setError`。用户会丢失删除失败的错误提示（可能反复重试造成误删），且重新打开时 `busy` 可能尚未复位，导致列表按钮短暂全部 disabled、文案显示「处理中…」。建议与另两处保持一致。

## 16. [bug] `src/components/BookTrashDialog.tsx:32`

```
setLoading(true)
    setError(null)
```

**重新加载时未清空旧列表，骨架屏与过期数据同时渲染**（中）

`loading` 置为 true 时没有重置 `books`。第二次打开回收站（`open` 由 false→true 触发 effect）时，上一轮缓存的条目仍会渲染，并且这些行的「恢复 / 彻底删除」按钮不受 `loading` 限制，用户可以在列表尚未刷新完成时对可能已被清理/已恢复的 id 发起操作；底部「N 本书」计数也是过期值。

建议拉取前先 `setBooks([])`，或在 `loading` 为 true 时不渲染 `trash-list` 与底部操作按钮。

## 17. [bug] `src/components/ChapterList.tsx:44`

```
if (!current || current.key !== key) {
        current = { type: 'group', key, title: chapter.partTitle, chapters: [] }
        blocks.push(current)
      }
```

分组 key 不保证唯一，会产生重复 React key。`buildBlocks` 只在“与上一个 block 的 key 不同”时新建 group，因此当同一分篇的章节不连续时（中间插入 `partTitle` 为 null 的章节、或另一个分篇后又回到同一 partIndex/partTitle），会生成两个 `key` 完全相同的 group block；`blocks.map` 中 `key={block.key}` 就出现兄弟节点重复 key，触发 React 警告，且折叠状态/子节点复用会错乱（折叠 A 同时把另一段 A 也折叠），`part-count` 也只显示其中一段的数量。建议为 block 增加唯一标识（如拼入首章 id），或在 `buildBlocks` 阶段直接按 key 合并同名分组。

## 18. [bug] `src/components/ChapterList.tsx:73`

```
const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
```

`collapsed` 的键仅由 `${partIndex}:${partTitle}` 组成，不含书本标识。ChapterList 实例在切换书籍时被复用（App 中未按 bookId key 重挂载），因此：1) A 书的折叠状态会泄漏到 B 书的同名分篇（如“1:第一部”）上，用户看到 B 书分篇被意外折叠；2) 分篇重命名后旧 key 永远留在 Set 中，条目只增不减。建议把 bookId 纳入 key 前缀（需在 props 里透传），或在 book 切换/`chapters` 根引用变化时重置 `collapsed`，并在 effect 里清理已不存在的分组 key。

## 19. [bug] `src/components/ChapterList.tsx:201`

```
const partIndex = block.chapters[0]?.chapter.partIndex
                    if (partIndex != null) onRenamePart(partIndex, block.title)
```

两处问题：1) `block.chapters[0]?.chapter.partIndex` 为 `null` 时（`partKey` 用 `?? 0` 兜底，说明数据里确实存在有 `partTitle` 但 `partIndex` 为 null 的章节），点击重命名按钮静默无效，用户得不到任何反馈，属于不可见的失败路径；2) `!=` 属于宽松比较，违反项目规范（禁止 `==`/`!=`）。

## 20. [bug] `src/components/ChapterTrashDialog.tsx:75`

```
if (!confirmed) return
    setBusy(item.id)
```

重入保护不可靠：`purge()`/`empty()` 在 `await confirmDialog(...)` 期间 `busy` 仍是 `null`，此时其它行的“恢复/彻底删除”按钮并未禁用，用户可以并发触发第二个异步操作；而两个操作的 `finally { setBusy(null) }` 都是无条件清锁，先完成的那个会提前解锁，导致第二个仍在进行时按钮恢复可点，可能出现重复删除/状态错乱。另外 `empty()` 的确认文案用的是 await 之前捕获的 `chapters.length`，确认后数字可能已过期。建议进入函数即上锁（取消时再释放），并在 finally 中仅当 `busy` 仍是本次操作的标识时才清空，例如 `setBusy((current) => (current === item.id ? null : current))`。

## 21. [bug] `src/components/ChapterTrashDialog.tsx:79`

```
await bridge.purgeTrashedChapter(item.id)
      setChapters((current) => current.filter((entry) => entry.id !== item.id))
```

彻底删除（purge）成功后没有调用 `onChanged()`，而 `restore()` 和 `empty()` 都调用了。purge 会在主进程级联清理该章节的笔记/书签/标记，父组件的 `onChanged`（App.tsx: `refreshBook(book.id)` + `bridge.listBooks()`）因此不会被触发，导致书架卡片、章节列表里的笔记计数等仍显示旧数据，直到下次手动刷新。建议与 `empty()` 保持一致，在本地过滤后补一次 `onChanged()`。

## 22. [bug] `src/components/ChatPanel.tsx:22`

```
const ANSWER_SUGGESTIONS = [t('这一章最重要的三个观点是什么？'), t('作者反对了什么？'), t('这些结论在什么条件下会失效？')]
const SOCRATIC_SUGGESTIONS = [t('我觉得这一章主要在讲……'), t('这一章最容易被误解的地方是什么？'), t('作者最反对哪种做法？')]
```

i18n 用法缺陷：这两个常量在模块首次 import 时就调用 `t()`，而 `t()` 读的是模块级 `locale` 变量，`useLocale()` 切换语言不会重新求值，结果整组建议在 zh/en 间切换后永远停留在旧语言（中文态下取到英文串后 `EN[...]` 也查不回来，`t(suggestion)` 的二次翻译直接失效，见渲染处 `{t(suggestion)}`）。建议常量只存中文原文 key，渲染时再 `t(suggestion)`；或 `useMemo` 依赖 `useLocale()` 的返回值构造。

## 23. [bug] `src/components/ChatPanel.tsx:67`

```
if (!seed?.text.trim()) return
```

这段 seed 填充有两个问题：
1) 文案拼接重复了 blockquote 标记。词典里 `"请解释这段原文：\\n\\n> "` 的值本身就以 `> ` 结尾（en.json 第 1803 行），模板又紧跟一个 `}> `，最终 textarea 里是 `…\\n\\n> > 原文…`，渲染出的引用块多一层符号；
2) 直接 `setInput(...)` 覆盖用户正在编辑的草稿，划词求助时未发送的提问会静默丢失。建议改为在既有草稿后追加，并把 `> ` 标记只保留一处（同步更新 en.json 的 key/value）。

## 24. [bug] `src/components/ChatPanel.tsx:98`

```
content: JSON.stringify({ turns: [], mode: next }),
```

`switchMode` 会清空会话并以空 turns 覆盖已保存的 artifact（`switchMode` 的按钮也没有 `disabled={busy}`，可在流式输出中触发）：用户在“问答/考考我”之间误点一次，之前整段对话就不可逆地丢失，且没有任何确认或可撤销提示。建议按 mode 分 scope 存档（如 `chapter.id + ':' + mode`）各自保留历史，或在有 turns 时先确认再清空；同时给模式按钮加 `disabled={busy}`。

## 25. [bug] `src/components/ChatPanel.tsx:123`

```
void task.catch(() => undefined)
```

持久化失败被完全吞掉：`updateLabArtifact` 在 artifact 已被删除时会抛“找不到这份生成内容。”（见 electron/db-content.ts），此时用户的整轮对话既没落库、界面也毫无提示，重新加载即丢失。作为数据丢失优先级的场景，应当把错误回灌到 `setError` 并清空 artifactId 以便下次重新 create。

## 26. [bug] `src/components/ChatPanel.tsx:172`

```
const session = ++sessionRef.current
    setBusy(true)
    setError(null)
    setStreamingAnswer('')
```

`regenerateLast` 漏了 `setSaved(null)`（`ask` 里有）。被重新生成的那一轮 index 不变，若此前已存为笔记，`saved === index` 仍为真，新的回答会显示“已存为笔记”并且按钮保持 disabled —— 用户无法把重新生成后的答案存进笔记，只能重新发送提问。

## 27. [bug] `src/components/Checkbox.tsx:24`

```
aria-checked={checked}
```

`aria-checked` 只能是布尔值，组件没有提供 indeterminate / mixed 能力。对于“全选”类场景（如章节列表头部的全选框），部分选中时语义与视觉都退化为“未选中”，读屏用户无法区分“全选/半选”，也容易导致用户重复点击造成理解偏差。建议把 `checked` 扩展为 `boolean | 'mixed'`，映射到 `aria-checked="mixed"`，并给容器加对应 class（如 `is-mixed`）由 CSS 渲染横线。

## 28. [bug] `src/components/Checkbox.tsx:28`

```
onClick={(event) => {
        event.stopPropagation()
        onChange(!checked)
      }}
```

`onClick` 中无条件调用 `event.stopPropagation()` 属于未在代码中说明的“隐藏行为”：它不仅在 React 合成事件层面阻断父级冒泡处理（当前主要用于 OrganizeDialog 这类“整行可点击 + 行内复选框”避免重复 toggle），还会阻断原生事件继续冒泡到 root/document 上的冒泡阶段监听器（例如 `src/components/Reader.tsx` 中 `root.addEventListener('click', onClick)` 这类全文点击逻辑），一旦 Checkbox 被放进带点击语义的容器中就会静默失效。项目内其它组件（各 Dialog 的 backstop）都是用 `onMouseDown` 阻断，与此处不一致。建议至少补一行注释说明意图，并把该行为做成可配置项，避免调用方无法关闭。

## 29. [bug] `src/components/CitationDialog.tsx:35`

```
useEffect(() => {
    if (!open) return
    setStyle('apa')
    setMeta({ title, author, year: '', publisher: '', url: '', doi: '' })
    setStatus(null)
  }, [author, open, title])
```

**用户输入丢失风险**：该 effect 的依赖里包含 `title`/`author`，只要父组件在对话框打开期间重新计算并传入新的 `title`/`author`（书籍元数据异步加载、切章、选中区域变化等都会导致 props 字符串变化），就会把用户已经填写的 year/publisher/url/doi 全部清空并重置 `style`、`status`。对“正在补齐 DOI 后导出”的流程来说这是一次静默的编辑丢失。建议只在 open 由 false→true 的边缘做一次重置，props 变化只补全仍为空的字段。

## 30. [bug] `src/components/CitationDialog.tsx:61`

```
async function exportFile(): Promise<void> {
    try {
```

`exportFile`/`copy` 都是异步 IPC 调用且没有进行中状态保护：系统保存对话框是模态但非阻塞渲染进程，用户连点“导出文件”会串行弹出多个保存面板并可能重复覆盖写文件；同理复制按钮也没有防抖。建议增加 `busy` 状态并在请求期间禁用两个按钮。

## 31. [bug] `src/components/CitationDialog.tsx:68`

```
if (result.saved) setStatus(`${t('已导出到')} ${result.path ?? ''}`)
```

主进程在用户取消保存对话框时返回 `{ saved: false, path: null }`（见 electron/ipc.ts 的 `app:save-text-file`），这里对 `saved === false` 完全没有处理：既不清空旧状态，也不给任何提示。用户取消后，页面上仍然残留上一次的成功提示（如“已复制引用”），会被误认为已经导出成功。建议显式处理取消分支。

## 32. [bug] `src/components/CodeBlock.tsx:6`

```
import { t } from '../lib/i18n.js'
```

**i18n 语言切换后文案不更新（Bug）**：本组件调用了 `t('展开') / t('收起') / t('复制') / t('已复制')`，但没有订阅 locale 变化。项目内所有渲染 `t()` 的组件约定是在函数体顶部调用 `useLocale()`（见 TopBar、NoteCard、ShareDialog 等）；而父级 `Markdown` 已被 `memo` 包裹且 `components` 也做了 `useMemo`，切换语言时 props 不变 → `CodeBlock` 根本不会重渲染，界面是英文时按钮仍会停留在中文文案。建议补上 `useLocale()` 订阅。

## 33. [bug] `src/components/CodeReviewDialog.tsx:35`

```
await bridge.copyText(review)
```

`copyReview` 是异步函数但没有错误处理：`bridge.copyText` 实际走 IPC（`electron/preload.ts` 中 `ipcRenderer.invoke('app:copy-text')`），主进程 clipboard 写入失败或权限被拒时会 reject。此时 Promise 变成未捕获拒绝，用户点击“复制检查结果”后毫无反馈（按钮既不显示“已复制”也不显示失败提示），且 `setCopied(true)` 之后的代码被跳过，问题很难被发现。建议 try/catch 并复用页面已有的 `inline-error` 提示样式给出友好文案。

## 34. [bug] `src/components/CodeReviewDialog.tsx:37`

```
window.setTimeout(() => setCopied(false), 1600)
```

`window.setTimeout` 的句柄没有被保存和清理，存在两个状态缺陷：
1) 用户在 1600ms 内关闭对话框（组件随 `!open` 返回 null 甚至卸载）后计时器仍然触发 `setCopied`，属于对已卸载组件的状态写入；
2) 连续点击复制时会有多个计时器并存，先前的计时器会提前把“已复制”重置为“复制检查结果”。
另外 `copied` 状态在对话框重新打开时不会重置，下次打开可能仍显示“已复制”。建议把句柄放进 ref，在卸载/重新打开时 `clearTimeout` 并复位 `copied`（清理逻辑需写成 `useEffect`，并放在 `if (!open) return null` 之前以符合 Hooks 规则）。

## 35. [bug] `src/components/CompareModelDialog.tsx:23`

```
const dialogRef = useDialogFocus<HTMLFormElement>(true, onClose, 'input, button')
```

`initialSelector='input, button'` 会按文档顺序匹配第一个元素，而 `modal-head` 里的关闭按钮 `×` 位于 input 之前，因此 30ms 后 `useDialogFocus` 会把焦点从 `autoFocus` 的输入框抢走到「关闭」按钮上。后果是：用户打开弹窗后直接按 Enter（焦点在 `type="button"` 的 × 上）会触发 onClick={onClose} 关闭弹窗，而不是提交对比，属于明显的交互缺陷。建议把初始焦点选择器限定到输入框，并与 `autoFocus` 二选一（保留 hook 的方案即可，`autoFocus` 在模态框中也不推荐）。

## 36. [bug] `src/components/CompareModelDialog.tsx:44`

```
if (!value || busy) return
    const confirmed = await confirmDialog({
```

重入保护不足：`busy` 是在 `await confirmDialog(...)` 之前读取的闭包快照，等待确认期间用户重复按 Enter / 点提交会再次进入 `submit`，每次都发起一个新的确认框。由于 `ConfirmHost` 只有一个 `pending` 槽位，前一个 promise 会被覆盖而永不 resolve，最后一次确认则会重复调用 `onCompare`，触发多次「整本/整章完整重跑」——这是真实的花费放大风险（项目优先级中的 AI 成本限制）。建议增加一个在途标记（state 或 ref）来串行化，并在 await 之后重新校验 busy。

## 37. [bug] `src/components/ConfirmDialog.tsx:65`

```
showConfirm = (request, resolve) => setPending({ request, resolve })
```

**`confirmDialog` 路径未重置/初始化勾选状态**：只有 `showOptionConfirm` 会 `setChecked(request.checkboxDefault === true)`。通过 `confirmDialog` 打开的弹窗如果带了 `checkboxLabel`（接口里 `checkboxLabel`/`checkboxDefault` 对两者都是可见字段），复选框会沿用上一次弹窗遗留的 `checked`/`secondChecked`，出现「上一个对话框勾了，这个默认就是勾上的」的状态泄漏；同时 `checkboxDefault` 被完全忽略。

建议在此处同样按 `request.checkboxDefault` / `request.secondCheckboxDefault` 初始化，并在 `finish` 里统一复位；若设计上 `confirmDialog` 不支持勾选项，则应从 `ConfirmRequest` 里区分类型（判别联合），避免调用方误用后静默丢失用户选择。

## 38. [bug] `src/components/ConfirmDialog.tsx:80`

```
function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault()
        finish(false)
      }
    }
```

**闭包过期（stale closure）导致勾选状态被回传为旧值**：本 effect 只依赖 `[pending]`，`onKey` 捕获的是打开弹窗那一次渲染里的 `finish`，而 `finish` 又捕获了当时的 `checked` / `secondChecked`。用户先勾选复选框、再按 Esc 时，`confirmOptionDialog` 会收到 `checked: false`（初始值），勾选结果丢失。

另外 `useDialogFocus(Boolean(pending), () => finish(false), ...)` 每次渲染都会把最新 `finish` 写进 `closeRef`，所以那条路径没问题——问题只在这里。

建议：把 `checked`/`secondChecked` 也放进依赖数组，或者改用 ref 保存最新勾选值（推荐后者，避免每次勾选都反复解绑/重绑 keydown）。

## 39. [bug] `src/components/ConfirmDialog.tsx:93`

```
function finish(value: boolean): void {
    setPending((current) => {
      if (current?.optionResolve) current.optionResolve({ confirmed: value, checked, secondChecked })
      else current?.resolve(value)
      return null
    })
  }
```

**Promise/回调在 setState updater 内被调用（副作用不纯）**：React 18 在 StrictMode 下会双调用 updater，并发渲染时也可能因 bailout/重试而重复执行，导致 `optionResolve`/`resolve` 被多次触发。`Promise.resolve` 本身幂等，但 `PendingConfirm.optionResolve` 的类型是任意回调，调用方若在其中做副作用（如推进状态、发起 IPC）就会重复执行。建议先通过 ref 读取 pending，在 updater 之外完成 resolve，只把 `setPending(null)` 留在更新函数里，例如：

```ts
const pendingRef = useRef<PendingConfirm | null>(null)
// 每次 setPending 同步维护 pendingRef
function finish(value: boolean): void {
  const current = pendingRef.current
  if (!current) return
  pendingRef.current = null
  setPending(null)
  current.optionResolve?.({ confirmed: value, checked, secondChecked }) ?? current.resolve(value)
}
```

## 40. [bug] `src/components/ContentView.tsx:30`

```
const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'active', label: t('使用中') },
```

**i18n Bug：模块顶层调用 `t()` 会把译文固化在 import 时刻**

`STATUS_OPTIONS` / `KIND_OPTIONS` / `STATUS_LABEL` 在模块加载时就执行了 `t('使用中')` 等翻译，而 `useLocale()` 只能通过重新渲染让函数体内的 `t()` 生效，模块级常量不会重算。叠加 JSX 里的二次翻译（`STATUS_OPTIONS.map(option => ({ ..., label: t(option.label) }))`）会产生两种错误行为：
- 英文启动 → 切回中文：常量里已是英文串，`t()` 在 zh 下原样返回，导致中文界面显示英文标签。
- 若将来某条文案在 EN 词典里的 key 与译文相同，二次 `t()` 还会命中错误条目。

建议常量里只存中文原文（不包 `t()`），统一在渲染时翻译一次：`{ value: 'active', label: '使用中' }`，渲染处 `t(option.label)`。同理 `STATUS_LABEL` 存中文原文、列表渲染时再 `t()`。

## 41. [bug] `src/components/ContentView.tsx:144`

```
useEffect(() => {
    if (!initialItemId) return
    setSelectedId(initialItemId)
    void bridge.getContent(initialItemId).then((item) => {
      if (!item) return
```

**Bug / 竞态：该 effect 没有取消保护，且 prepend 会破坏分页一致性**

1. 缺少 `cancelled` 标志与 cleanup：如果 `initialItemId` 快速变化、或组件卸载 / `refresh()` 之后请求才回来，仍会执行 `setItems`，与列表请求的返回结果竞态，可能把陈旧条目插到列表头部。
2. 直接把条目 prepend 到 `items`，但 `PAGE_SIZE`/`total` 未同步：这一页实际渲染 31 行，分页器 `page+1 / ceil(total/PAGE_SIZE)` 与实际数据不符；若该条目并不满足当前 status/kind 筛选，列表里就会出现一条“不该出现在此筛选下”的记录，用户随后归档/删除它时 `total` 还会被错误地减 1。

## 42. [bug] `src/components/ContentView.tsx:269`

```
setUndoToken(action === 'source' ? result.undoToken ?? null : null)
```

**Bug：非 source 操作会清掉上一次 source 应用的撤销 token**

`apply(item, 'note' | 'current')` 时这里把 `undoToken` 无条件置 null，于是详情区里的“撤销上次应用”按钮消失，但主进程中上一次排版/笔记应用的记录依然存在且本可撤销。用户先“应用到章节”、再顺手“存为笔记”，就永久失去了回滚入口，属于可感知的状态丢失。

建议只在拿到新的 undoToken 时覆盖，否则保留原值：`if (action === 'source') setUndoToken(result.undoToken ?? null)`。

## 43. [bug] `src/components/DeepParseOverlay.tsx:87`

```
onClick={() => {
                setCancelling(true)
                onCancel()
              }}
```

`cancelling` 是一次性单向状态：只有当 `open` 由 true→false 时才会复位。存在两个卡死场景：
1) 取消请求失败（`bridge.cancelBookImport()` reject、主进程未真正终止任务，或父组件保持 `deepParse` 非空），按钮会永久 disabled 并一直显示“正在取消…”，用户既无法重试也无法关闭这个阻塞式弹窗；App.tsx 里 `onCancel={() => void bridge.cancelBookImport()}` 没有任何 catch，异常会变成 unhandled rejection，组件本身也无从回滚状态。
2) `open` 保持 true 而 `startedAt` 变化（连续对两本书发起深度解析，中间 `deepParse` 未被置 null），effect 不会重跑，上一轮的 `cancelling=true` 会残留到新任务上。

建议：把 `startedAt` 加入依赖并在开启时重置状态；`onCancel` 返回值声明为 `void | Promise<void>`，失败时回滚 `cancelling`，或加一个超时兜底（例如 15s 后恢复可点击）。

## 44. [bug] `src/components/EchoDialog.tsx:18`

```
useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
```

这段 Esc 处理与 useDialogFocus 内部的实现重复，而且丢掉了它的保护逻辑：useDialogFocus 在 document 捕获阶段已经处理了 Escape，并且带了三重保护——只有栈顶的 [aria-modal="true"] 才响应、存在 .ui-select-popover 时优先关弹层、焦点/事件目标必须在对话框内。这里额外挂在 window 上的冒泡监听绕过了所有这些判断，只要这个 EchoDialog 还挂着，任何 Esc（例如上层叠的 ConfirmDialog / ImportDialog / ShareDialog 弹出时的 Esc，或下拉弹层打开时的 Esc）都会连带把本对话框关掉，用户会意外丢失正在进行的确认/导入流程。另外 Reader.tsx 传入的是内联 `() => setEchoOpen(false)`，onClose 每次渲染都是新引用，导致这对 add/removeEventListener 每帧都重跑一次。建议整段删除，仅依赖 useDialogFocus；删除后 `useEffect` 的 import 也一并去掉。

## 45. [bug] `src/components/EchoDialog.tsx:74`

```
{echo.content.replace(/\s+/g, ' ').trim().slice(0, 180)}
                      {echo.content.length > 180 ? '…' : ''}
```

截断与省略号用了两套长度口径：显示文本是 `replace(/\s+/g,' ').trim()` 归一化后的结果，但判断是否加 '…' 用的是原始 `echo.content.length`。当笔记里有多余换行/缩进（Readwise、Kindle clippings 导入的卡片常见）时，归一化后长度 ≤ 180 却仍会显示 '…'，出现“没截断却带省略号”的误导。此外 180 这个业务阈值被硬编码重复两次，`slice(0, 180)` 还可能把 emoji 等代理对字符切坏。建议提取模块级常量与函数，统一按归一化后的长度判断（顺便对 content 做空值兜底，避免 IPC 数据异常时 `.replace` 直接抛错导致整个渲染层白屏）。

## 46. [bug] `src/components/ErrorBoundary.tsx:43`

```
const fallback = (): void => {
      const api = bridge as { copyText?: (value: string) => Promise<void> } | undefined
      void api?.copyText?.(text).then(done).catch(() => undefined)
    }
```

兜底复制路径存在两个问题：
1) `bridge` 是 Proxy，其 get 处理里直接执行 `window.api[property]`（src/lib/bridge.ts:14）。当 preload 未注入 `window.api` 时——这恰恰是「启动即白屏/崩溃」的常见场景——仅仅是读取 `bridge.copyText` 就会同步抛出 TypeError。这里没有 try/catch（对比 reportRendererError 已经用 try/catch 兜住），而崩溃页已是最外层 UI，异常无法被任何 ErrorBoundary 接住，按钮点击会直接变成未捕获错误。
2) `.catch(() => undefined)` 把失败彻底吞掉，既不提示也不复位状态，用户会误以为错误信息已复制到剪贴板；而复制是本页面唯一的诊断出口，静默失败等于诊断链断裂。建议加 try/catch，并在失败时置 `copyFailed` 状态，把按钮文案改为「复制失败」并提示改用导出诊断包。

## 47. [bug] `src/components/FormatPanel.tsx:119`

```
const hasFormatted = Boolean(chapter.formattedHtml)
  const removed = chapter.removed
```

**对 IPC 数据缺少空值防护**：`ChapterContent.removed` 在类型上虽为必填，但数据来自 SQLite/主进程 IPC（旧版本行记录、`formattedHtml` 之外的字段缺失都可能返回 `undefined`），一旦缺失 `removed.length` 会直接抛错使整个面板白屏。建议 `const removed = chapter.removed ?? []`。

## 48. [bug] `src/components/FormatPanel.tsx:195`

```
onRestore={() => onFormat(`${t('保留以下内容，不要删除：')}${part.text}`)}
```

**「保留」按钮缺少 busy/demo 守卫，且丢失 skipReferences 选项**：`formatCurrentChapter` 内部并不判断 `busy` 与 `demo`（见 `useFormatPanel.ts`，只有 `!chapterId` 守卫），所以：
1) AI 正在整理时点击「保留」会并发发起第二次排版请求，靠 `tokenRef` 抢占使前一次结果被丢弃，用户看到的「本次移除」列表可能与最后一次请求不一致；
2) demo 模式下点击会直接发起请求并报错（本页其它入口都做了 `disabled={busy || demo}`）；
3) 这里没有透传 `{ skipReferences }`，恢复某段内容会连带把「忽略参考文献」偏好丢掉，之前被移除的文献/索引可能在新一轮排版里又回到正文。
建议：`onRestore` 传 `{ skipReferences }`，并在 `busy || demo` 时禁用 `RemovedRow` 里的按钮。

## 49. [bug] `src/components/GenerationPreflight.tsx:37`

```
const [dontAsk, setDontAsk] = useState(false)
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onCancel, 'button')
  if (!open) return null
```

`dontAsk` 只在组件内部持有，而这个组件在 App.tsx 中是常驻挂载、仅靠 `open` 控制显示的（`open` 为 false 时只 `return null`，state 不会销毁）。因此：用户勾选「本次会话不再提示」后点击「取消」或按 Esc 关闭，下次再打开时复选框仍是勾选状态；若用户没有注意就直接点「开始生成」，App 会写入 `sessionStorage`，本次会话内所有涉及真实付费的生成前确认都会被静默跳过。对一个成本/授权确认对话框来说这是可感知的行为缺陷。建议在 `open` 变为 true 时重置状态（注意要放在提前 return 之前，遵守 Hooks 规则）。

## 50. [bug] `src/components/GenerationPreflight.tsx:43`

```
const cost =
    pricing && (pricing.inputPerMTokens > 0 || pricing.outputPerMTokens > 0)
      ? (inputTokens * pricing.inputPerMTokens + outputTokens * pricing.outputPerMTokens) / 1_000_000
      : null
```

费用估算的守卫条件存在两处逻辑问题：1) 用 `||` 意味着只要填了单边价格就按完整公式计算，另一侧价格缺失时被隐式当作 0，而输入 token 往往是主要成本，展示出来的金额会严重低于实际花费，用户可能因此低估费用（与「成本上限」优先级冲突）；应改为要求两侧都 >0，否则提示无法估算。2) 本地模型（如 shared/types.ts 中 `qwen3:8b` 定价为 `{0, 0}`）会被判为「未填写价格，无法估算」，而实际语义是「本地推理不产生 token 费用」，展示文案对用户有误导，建议区分这两种情况。

## 51. [bug] `src/components/ImportDialog.tsx:90`

```
setMergeHighlights(false)
    setSkipReferences(false)
    setError(null)
```

对话框重新打开时的状态重置不完整：OPDS 相关状态（`opdsEntries` / `opdsNext` / `opdsSearchTemplate` / `opdsQuery` / `opdsUrl` / `opdsUser` / `opdsPass`）以及 `deepPdf` / `visionPdf` / `visionMaintain` / `visionPages` / `doclingProgress` 都没有清空。后果：① 上次浏览的书库条目和「加载更多」分页链接会残留，列表对当前 URL 而言是陈旧数据，用户可能误导入错误的书；② `opdsPass` 明文密码在对话框关闭后仍驻留在 renderer 内存中，属于凭据清理缺失；③ 残留的 `doclingProgress` 会在下次打开时闪现旧进度。另外 `skipReferences` 被重置而 `deepPdf/visionPdf` 被保留，重置策略不一致。建议明确区分「每次打开重置」与「作为偏好长期保留」，并至少补齐 OPDS 列表/分页/密码的重置。

## 52. [bug] `src/components/ImportDialog.tsx:96`

```
useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !busy) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])
```

这里重复实现了一份 Esc 关闭逻辑，与下面的 `useDialogFocus` 冲突并绕过它的保护：`useDialogFocus` 在捕获阶段处理 Escape，并且当存在 `.ui-select-popover`（下拉弹层）或焦点不在对话框内时会**故意不关闭**对话框（仅靠 `event.stopPropagation()` 屏蔽冒泡）。而本 effect 注册在冒泡阶段的 document 监听上，一旦 `useDialogFocus` 提前 return（未调用 stopPropagation），这里仍会执行 `onClose()`，导致「下拉展开时按 Esc 关掉了整个导入对话框」、用户已填的表单被丢弃。此外该 effect 依赖 `busy`，busy 每次变化都会重新注册监听。建议删除这段 effect，统一由 `useDialogFocus` 处理 Esc（其回调里已包含 `if (!busy) onClose()`）。

## 53. [bug] `src/components/ImportDialog.tsx:274`

```
async function importOpds(entry: InputOpdsEntry): Promise<void> {
    if (opdsBusy) return
```

`busy` 与 `opdsBusy` 是两套互不感知的并发标志：OPDS 导入/浏览进行中时「选择电子书文件」「导入文本」「抓取并导入」等按钮仍然可点（它们只 `disabled={busy}`），反之亦然。这会让两个导入任务并发跑，而取消按钮调用的是全局的 `bridge.cancelBookImport()`，很可能取消掉另一条链路上正在进行的导入。建议所有互斥入口共用一个「有导入在进行」判定（如 `const importing = busy || opdsBusy !== null`）并在各函数入口统一守卫。

## 54. [bug] `src/components/KnowledgeMap.tsx:86`

```
const EDGE_KIND_LABEL: Record<KnowledgeMapEdge['kind'], string> = {
  book: t('书 · 概念'),
  semantic: t('概念共现'),
  tag: t('标签共现'),
}
```

`EDGE_KIND_LABEL` 在模块顶层调用 `t()`，翻译结果在 import 时就被固化，运行期切换语言时这份常量不会更新（组件里的 `useLocale()` 只能重渲染，无法重算模块级常量）；而使用处 `t(EDGE_KIND_LABEL[selectedEdge.kind])` 又对“已翻译”的字符串做了第二次翻译，目前只是靠“未命中词典就回退原文”侥幸得到正确结果，一旦英文词条缺失就会直接显示中文。建议常量里只存中文原文 key，在渲染处翻译一次。

## 55. [bug] `src/components/KnowledgeMap.tsx:522`

```
const filter =
      selectedNode.type === 'concept'
        ? selectedNode.id === UNTAGGED_NODE_ID
          ? { untagged: true, limit: 60 }
          : { tag: selectedNode.label, limit: 60 }
        : { bookId: selectedNode.bookId, limit: 60 }
```

详情面板的“跨书分布”“最近更新”和“还有 N 条…”都基于这个被 `limit: 60` 截断的样本（见 `detailBookGroups`/`detailRange`），而同一面板顶部的“N 本书”却来自全量边聚合 `conceptBooks`，两套口径会互相矛盾（例如显示“5 本书”，但分组只有 3 本且计数偏小）。建议把 60 提取为常量 `DETAIL_NOTE_LIMIT` 并在 UI 上标注“样本”，或直接用 `data`/后端聚合结果计算分布。另外此处是三层嵌套三元，可读性差，建议拆成小的 `buildDetailFilter(node)` 函数。

## 56. [bug] `src/components/KnowledgeMap.tsx:652`

```
if (result.saved) {
        setMapNotice(`${t('已保存到')} ${result.path ?? t('图片')}`)
        window.setTimeout(() => setMapNotice(null), 2400)
      }
```

通知定时器没有统一管理：快速连续点击“复制 Mermaid / 导出图片”会叠加多个 `setTimeout`，先注册的旧定时器会把刚出现的新提示提前清掉；组件卸载后定时器仍会执行 `setMapNotice`。建议用一个 `noticeTimerRef` + 封装 `showNotice(text, ms)`（先 clearTimeout 再 set），并在卸载 effect 中清理。同样的 `setMapNotice(...); window.setTimeout(...)` 已重复 3 次，1800/2400 也应抽为常量。

## 57. [bug] `src/components/KnowledgeMap.tsx:893`

```
nodesConnectable={false}
            edgesReconnectable={false}
            zoomOnDoubleClick={false}
            multiSelectionKeyCode={null}
```

`nodes`/`edges` 是从 `data` 派生的一次性状态，但这里没有关闭 React Flow 的删除快捷键（默认 `deleteKeyCode` 为 Backspace/Delete）。焦点落在节点或画布上时误按 Backspace，就会把选中节点和相连边从 state 中真正删除，而 `useEffect` 依赖里没有会重新生成的触发条件，用户只能靠“重新布局”才能恢复。同仓库的 `LabRelationGraph.tsx` 已显式设置 `deleteKeyCode={null}`，此处应保持一致。

## 58. [bug] `src/components/LabDuplicateCards.tsx:20`

```
const parsed = JSON.parse(artifact.content) as { pairs?: LabDuplicatePair[]; done?: number }
          if (Array.isArray(parsed.pairs)) {
```

持久化恢复时把 `JSON.parse` 的结果直接断言为 `{ pairs?: LabDuplicatePair[]; done?: number }`，只校验了 `Array.isArray`，没有校验数组元素本身的形状。旧版本/被外部改写的 artifact 里若存在 `null`、缺少 `keepId`/`mergeId` 或 `score` 非数字的条目，会一路通过后面的 `keepChapterId` 过滤（`Boolean(undefined)` 为 false 时才侥幸拦下一部分），最终渲染出 `{Math.round(undefined * 100)}` → `NaN%`，并且用户点击后调用 `bridge.mergeNotes(undefined, undefined)`，把 `undefined` 传入 IPC；主进程 `mergeNotes` 里 `getNote(keepId)` 无空值保护，会在 `keep.bookId` 处抛 TypeError。建议显式校验条目字段再入队。

## 59. [bug] `src/components/LabDuplicateCards.tsx:24`

```
parsed.pairs.filter(
                (pair) => Boolean(pair.keepChapterId) && pair.keepChapterId === pair.mergeChapterId,
              ),
```

这里在渲染恢复出的卡片对之前没有校验每条记录的结构，建议与下一行的章节过滤合并成一次校验：`typeof pair.keepId === 'string' && typeof pair.mergeId === 'string' && pair.keepId !== pair.mergeId && typeof pair.score === 'number'`，否则会出现 `NaN` 相似度与非法 IPC 参数（见上一条评论）。

## 60. [bug] `src/components/LabDuplicateCards.tsx:61`

```
setPairs(await bridge.findDuplicateNotes())
```

`load()` 是异步的且没有卸载/取消保护：组件在扫描返回前被卸载（切换 Lab 工具页）时仍会执行 `setPairs` / `setLoading` / `setError`；更关键的是它与上面的恢复副作用并发，两者谁后完成谁覆盖 `pairs`——扫描结果可能覆盖刚恢复的已保存队列，反之恢复结果也可能覆盖刚扫描出的结果，最终写入 artifact 的内容不确定。建议加 `cancelled` 标志（与第一个 effect 一致），并让自动扫描只在没有成功恢复出数据时才执行。

## 61. [bug] `src/components/LabMergeConcepts.tsx:46`

```
void bridge
      .saveLabArtifact({
        tool: 'lab-merge',
        scope: 'latest',
        title: t('概念合并'),
        content: JSON.stringify({ groups, names, done }),
      })
      .catch(() => undefined)
```

持久化失败被完全静默：本应用是 local-first，用户在这里编辑的标准名/建议列表若写盘失败（IPC 异常、SQLite 锁、磁盘满、窗口关闭），`.catch(() => undefined)` 会让界面看起来一切正常，重启后编辑丢失。建议至少复用 `setError` 给出一条非阻断式提示，并考虑失败重试。顺带一提：`void bridge.cancelLab()` 同样丢弃了 Promise，若 reject 会产生 unhandled rejection，应补 `.catch`。

## 62. [bug] `src/components/LabMergeConcepts.tsx:76`

```
const canonical = (names[index] ?? group?.canonical ?? '').trim()
    if (!group || !canonical) return
```

静默失败：用户清空输入框（`names[index]` 变为 `''`，非 nullish，不会回退到 `group.canonical`）或只输入空格后点击“合并”，这里直接 `return`，既不报错也不提示，按钮看起来“没反应”。另外 `!group` 的判断发生在已经读取过 `group?.canonical` 之后，语义上略显倒置。建议给出明确的行内错误提示。

## 63. [bug] `src/components/LabMergeConcepts.tsx:113`

```
{group.tags.map((tag) => (
                <span key={tag} className="tag">
```

缺少运行时校验：`groups` 直接来自 `bridge.suggestConceptMerges()`（AI provider 结果经 IPC 透传），TypeScript 类型只是编译期断言，运行时并不保证 `tags` 一定是字符串数组。一旦模型返回缺字段/类型错乱的对象，这里 `group.tags.map` 会抛错整块白屏（同理 `merge()` 里的 `bridge.mergeNoteTags(group.tags, ...)` 也会把脏数据传进 SQLite 合并逻辑）。建议在 `load()` 中做一次显式 normalize/filter，并对重复 `tag` 使用 `key={`${tag}-${i}`}` 之外的稳定值以避免 duplicate key 警告。

## 64. [bug] `src/components/LabPdfPage.tsx:30`

```
if (parsed.result) setResult(parsed.result)
```

这里（恢复上次运行）与下面按 `pdf:${bookId}:${pageNumber}` 读取缓存的 effect 都会无条件写 `result`，两者没有任何协调：mount 时 scope effect 通常先/后到达，若该 scope 没有 artifact 就会 `setResult(null)`，把刚恢复出来的 `result` 直接抹掉；反之亦然。最终展示哪一份取决于异步竞态，用户会偶发丢失“上次分析结果”的显示。建议只保留一条数据源（恢复时只回填 `bookId`/`page`，`result` 统一由 scope effect 加载），或给恢复的 result 记录所属 scope 并在加载前比对。

## 65. [bug] `src/components/LabPdfPage.tsx:81`

```
const next = await bridge.analyzePdfPage(bookId, pageNumber)
      setResult(next)
```

`analyze()` 完成时没有校验 `bookId`/`page` 是否仍与发起请求时一致。若在识别期间用户切换了 PDF 或改了页码（而 `busy` 不禁止修改这两个控件），返回的结果仍会被写入 `result`，界面顶部显示的是新选择的书/页码，正文却是旧那一页的分析内容；随后 `saveLabArtifact` 也会用发起时的 scope 写入（这部分是对的），但展示已经错位。建议在 effect 中用 ref 记录“当前请求标识”，或在写 `result` 前比对最新的 bookId/page，过期响应直接丢弃。

## 66. [bug] `src/components/LabPdfPage.tsx:90`

```
.catch(() => undefined)
```

`saveLabArtifact` 失败被完全静默：用户看到分析结果，以为已归档，但下次进入本页时“上次运行”和按页缓存都不存在，结果凭空消失（本地 SQLite 历史记录丢失却零反馈）。这类非致命失败应给出可见提示（例如单独的 warning/notice 文案），而不是空 catch。至少也应 `console` 记录并保留重试。

## 67. [bug] `src/components/LabPdfPage.tsx:91`

```
} catch (err) {
      setError(err instanceof Error ? err.message : String(err))
```

点击“取消”按钮调用 `bridge.cancelLab()` 后，`analyzePdfPage` 的 promise 会以 abort/cancel 异常 reject，这里会把它当作普通错误用 `role="alert"` 展示原始错误文案，用户看到的是“失败了”而不是“已取消”。项目内已有明确约定（ReadingSummaryDialog.tsx:49-50、useTranslation.ts:88、BookCompose.tsx:434 都会过滤 abort/cancel 并给出“已取消”提示），此处应补齐。

## 68. [bug] `src/components/LabQuiz.tsx:14`

```
const VERDICT_LABEL: Record<LabAnswerCheck['verdict'], string> = {
  good: t('讲清楚了'),
  partial: t('还差一点'),
  off: t('需要重想'),
}
```

**模块级常量在 import 时就固化了译文**：`t()` 依赖运行期 locale（`setLocale` 会通知订阅者重渲染），而 `VERDICT_LABEL` 只在模块加载时求值一次。用户在应用内切换中英文后，批改标签仍显示旧语言，和文件内其余渲染期调用 `t()` 的写法不一致。应改为渲染期求值。

## 69. [bug] `src/components/LabQuiz.tsx:35`

```
let cancelled = false
    setHydrated(false)
    setQuiz(null)
    setAnswers({})
    setChecks({})
    setRevealed(new Set())
```

**effect 重入时状态未完全重置**：这里重置了 quiz/answers/checks/revealed，却没有重置 `artifactId`、`selectedHistoryId`、`error`。切章或 `refreshTick` 刷新时，若新章节没有已保存 artifact（`artifact` 为 null 或走 catch 分支），`artifactId` 仍指向上一章节的 artifact，后续任何写回都会落到旧 artifact 上；同时上一次加载失败的错误提示会一直挂在页面上，误导用户以为本次也失败了。

## 70. [bug] `src/components/LabQuiz.tsx:57`

```
if (parsed.quiz) setQuiz(parsed.quiz)
          setArtifactId(artifact.id)
```

**持久化数据未做结构校验**：`artifact.content` 来自本地 SQLite（可能被旧版本写入、被同步/手工改动），这里只要 `parsed.quiz` 存在就直接 setState。而渲染层假定 `quiz.questions` 是数组（`quiz.questions.map`），一旦 content 里 quiz 是 `{}` 或 questions 不是数组，整个组件在渲染期抛错、页签白屏；同理 `parsed.answers`/`parsed.checks` 里的非预期类型也会污染后续逻辑。请在恢复时校验 `Array.isArray(parsed.quiz?.questions)`，非法内容按「忽略旧格式」处理。

## 71. [bug] `src/components/LabQuiz.tsx:102`

```
void task.catch(() => undefined)
    }, 350)
    return () => window.clearTimeout(timer)
```

**最后一次编辑会被丢弃**：自动保存只有 debounce + `clearTimeout` 清理。用户敲完最后几个字后立刻卸载组件（切 Tab、切章节、关窗口）时，pending 的 timer 被清掉，这 350ms 内的作答既没进 artifact，也没有 flush，属于用户编辑丢失。建议在清理函数里对 pending 内容做一次「尽力写回」（fire-and-forget），或者在 `beforeunload`/卸载路径上同步触发一次保存。另外 `revealed` 的展开/收起也进 deps，会造成大量纯 UI 状态写库，可考虑只对 quiz/answers/checks 做持久化。

## 72. [bug] `src/components/LabQuiz.tsx:139`

```
const result = await bridge.checkQuizAnswer(chapterId, question.question, answer)
      setChecks((current) => ({ ...current, [index]: result }))
```

**过期写入**：`checkQuizAnswer` 是 60s 级别的慢请求，await 期间 `quiz` 可能已被「重新生成」或切换历史题目替换，`checks[index]` 会把上一组题目第 index 题的批改结果写到新题目的 index 上（展示为答非所问的反馈），并随自动保存持久化到 artifact。建议在 await 后校验当前 `quiz.questions[index]?.question === question.question` 再写入。

## 73. [bug] `src/components/LabQuiz.tsx:257`

```
<div className={`lab-quiz-check ${checkResult.verdict}`}>
                    <strong>{VERDICT_LABEL[checkResult.verdict]}</strong>
                    <p>{checkResult.feedback}</p>
                    {checkResult.missing.length > 0 ? (
                      <span>{t('还缺：')}{checkResult.missing.join('、')}</span>
```

**渲染期缺少空值保护**：`checks` 是从 artifact 反序列化来的，`verdict`/`missing`/`feedback` 都没有运行时保证。`checkResult.missing.length` 在 `missing` 缺失（旧格式或 AI 返回异常结构被持久化）时会抛 TypeError 直接崩掉组件；`VERDICT_LABEL[checkResult.verdict]` 对未知 verdict 会渲染成 `undefined`。建议加兜底。

## 74. [bug] `src/components/LabRelationGraph.tsx:260`

```
const parsed = JSON.parse(artifact.content) as RelationGraph
        if (Array.isArray(parsed.nodes) && parsed.nodes.length > 0) {
```

从 SQLite 读出的 artifact 内容直接 `as RelationGraph` 断言后使用，只校验了 `nodes`，没有校验 `edges` / `title`。而下游大量直接使用 `graph.edges.filter(...)`、`graph.edges.length`、`graph.edges.map(...)`（布局 effect、relation-meta、exportGraph、selectedRelations），一旦历史数据是旧格式或 AI 输出缺 `edges`，组件渲染期就会抛 TypeError 整块白屏；`graph.title` 缺失同理。建议在 `setGraph` 前做结构化校验（或补默认值），并顺带过滤掉 source/target 不存在的悬空边。

## 75. [bug] `src/components/LabRelationGraph.tsx:667`

```
graph.plot ? `${t('\n## 情节梗概（含剧透）\n\n')}n\n${graph.plot}` : '',
```

导出 Markdown 的这行拼接有笔误：模板里 `}n\n` 会在标题后输出一个字面量字符 “n”，再换行，导出文档变成 “## 情节梗概（含剧透）\n\nn\n正文”。另外把 Markdown 标题（含 `\n`）整体当作 i18n key 传给 `t()`，词典里不会有这种带换行的 key，英文用户导出时标题仍是中文，且这类调用是无效查表。

## 76. [bug] `src/components/LabReport.tsx:63`

```
void loadLabArtifact(tool, scopeKey).then((artifact) => {
      if (cancelled || !artifact) return
```

useEffect 内两个 Promise 均无 `.catch`：`bridge.getLabArtifact` / `listLabArtifacts` 属于 IPC 调用，一旦主进程抛错（数据库锁、记录损坏等）会产生 unhandled rejection，用户完全看不到任何提示，历史下拉也会静默为空。请补上错误处理（并区分 `cancelled`）。

## 77. [bug] `src/components/LabReport.tsx:132`

```
.then(setHistory)
        .catch(() => undefined)
```

`saveLabArtifact` 是自动落库的唯一路径，但错误被 `.catch(() => undefined)` 完全吞掉：写库失败时报告不会进入历史，用户以为已保存，切换 scope 后（result 被重置为 null）内容即丢失。至少应 `setError` 或给出可重试提示。

## 78. [bug] `src/components/LabReport.tsx:142`

```
if (!result) return
    await bridge.copyText(result.markdown)
    setStatus('copied')
    window.setTimeout(() => setStatus('idle'), 1600)
```

`copy()` 是唯一没有 try/catch 的异步处理函数，而调用处写的是 `void copy()`：`bridge.copyText` 失败时会抛出未处理的 rejection，用户点了没反应也无任何错误提示（与 save/exportFile 行为不一致）。另外两处 `window.setTimeout` 未保存句柄、未在卸载时清理，不仅会在组件卸载后 setState，还会互相覆盖状态（先复制再保存时，复制的计时器会把“已存为笔记”提前重置为 idle）。建议 try/catch + `useRef` 保存 timer id 并在 useEffect 清理中 clearTimeout。

## 79. [bug] `src/components/LabReport.tsx:151`

```
await onSave(result.title, result.markdown, bookId || bookIds[0] || '', needsChapter ? chapterId : '')
```

归属错乱风险：历史列表来自 `listLabArtifacts(tool)`（按 tool 取最近 40 条，跨 scope），且 `labReportScope` 对 `view-timeline` / `devils-advocate` / `book-club` 等工具直接回落到 `'all'`，因此 `result` 可能属于另一本书/章节。此时 `save()` 却用当前 props 的 `bookId`/`chapterId` 落库，会把别处的报告写成当前章节的笔记，属于本地数据错误归属。建议以 `storedRequest`/artifact meta 中的 bookId、chapterId 为准，或在归属与当前 scope 不一致时提示用户确认。

## 80. [bug] `src/components/LabView.tsx:27`

```
const [bookId, setBookId] = useState(books.find((book) => book.chapterCount > 0)?.id ?? books[0]?.id ?? '')
```

**Bug（中）：`bookId` 只在首次挂载时从 props 派生，之后不再跟随 `books` 变化。**

如果 LabView 挂载时 `books` 仍为空（首次进入 / 数据尚在加载），或用户在 Lab 页面里导入/删除了当前选中的书，`bookId` 会长期停留在 `''` 或一个已不存在的 id 上，导致：单书工具的 Select 显示为空、`useEffect` 直接 `setChapters([])` 返回、章节选择与报告/出题全部不可用，且界面无任何提示。

建议加一个同步 effect（仅做失效校正，不覆盖用户主动选择）：
```tsx
useEffect(() => {
  if (bookId && books.some((b) => b.id === bookId)) return
  const next = books.find((b) => b.chapterCount > 0)?.id ?? books[0]?.id ?? ''
  if (next !== bookId) setBookId(next)
}, [books, bookId])
```

## 81. [bug] `src/components/LabView.tsx:46`

```
let cancelled = false
    setChapterError(null)
```

**Bug（中）：切换 `bookId` 后异步加载期间仍保留上一本书的 `chapters`/`chapterId`。**

`openBook` 是异步的，effect 里只清了 `chapterError`，没有让旧的章节状态失效。在 Promise 返回前的窗口期内，所有 pane 仍拿着“新书 + 旧 chapterId”：
- `LabQuiz` 的 `key={chapterId}` 不会变化，不会重新按新书出题，可能请求到上一本书的章节内容；
- `LabReport` 也会用旧 `chapterId` 组装 scope（`labReportScope` 直接返回 `chapter:${chapterId}`），生成的报告来源与用户所选书不一致；
- 章节 Select 下拉里显示的仍是上一本书的章节标题，属于误导性 UI。

建议在发起请求时立即让旧章节状态失效：
```tsx
let cancelled = false
setChapterError(null)
setChapters([])
setChapterId('')
```

## 82. [bug] `src/components/Library.tsx:389`

```
<article
            key={book.id}
            className="book-card"
            role="button"
            tabIndex={0}
```

`article[role="button"]` 内部又嵌套了 `Select`（渲染为 `<select>`）和 4 个 `<button>`：ARIA 中 button 是叶子角色，不允许包含可交互子元素，屏幕阅读器通常只会朗读外层按钮、内部操作项变得不可发现；同时内部控件获得焦点时按下空格/回车仍可能触发外层卡片的默认行为（这里只做了 `keydown` 冒泡拦截，`click` 由子按钮各自 `stopPropagation`，一旦后续新增未 stopPropagation 的交互元素就会出现“点改名却打开书”的回归）。建议把卡片根节点改为普通容器（或只让标题/封面是可聚焦的链接按钮），把“打开书籍”做成内部一个显式的按钮/链接。

## 83. [bug] `src/components/ListenPanel.tsx:69`

```
const initialResume = useMemo(() => readResumeIndex(scope, segments.length), [scope, segments.length])
  const [index, setIndex] = useState(initialResume)
```

**渲染层状态未随内容切换重置。** `initialResume` 只用于首帧 `useState`，之后 `text`/`scope` 变化不会重置 `index`（也不会重置 `playing`/`paused`/`notice`）。而 App.tsx 中 ListenPanel 无 key 且 `{listen ? <ListenPanel/> : null}` 常驻挂载（App.tsx:1042 在面板打开状态下也会 `setListen({title: chapter.title, text: chapter.text, ...})` 切换章节），此时若新章节分段数变少，`index` 会越界：footer/迷你条显示 `5/3` 且当前句为空，播放 effect 直接 `setPlaying(false)`；scope 变了还会读到旧章节的进度。建议在 `[scope, text]` 变化时重置 `index = readResumeIndex(scope, segments.length)` 并停止播放，或在渲染/播放前对 `index` 做 clamp。

## 84. [bug] `src/components/ListenPanel.tsx:263`

```
if (cancelled || player.paused || advanced) return
          if (player.ended || (Number.isFinite(player.duration) && player.duration > 0 && player.currentTime >= player.duration - 0.12)) {
            finishSegment()
            return
          }
          if (player.paused && !userPausedRef.current) {
```

**死代码 / 兜底逻辑失效。** 第一行 guard 已经在 `player.paused` 时 `return`，因此后面这个 `if (player.paused && !userPausedRef.current)` 分支永远不会进入（恒为 false），“音频被系统挂起后自动续播 / 超时提示”的设计意图完全落空，`userPausedRef` 在此处也失去作用。建议把 paused 判断从 guard 中剥离，例如：`if (cancelled || advanced) return`，再单独处理 `if (player.paused) { if (!userPausedRef.current && Date.now() - lastProgressAt > 2000) { ... } return }`。

## 85. [bug] `src/components/ListenPanel.tsx:304`

```
setAudioLoading(false)
        setError(`${t('千问 TTS 不可用')}（${message}）`)
        setPlaying(false)
```

**错误归因不准确。** 这个 catch 同时覆盖了 `synthesizeSegment()`（真正的合成失败）与 `await player.play()`（自动播放策略、解码失败、媒体管线被系统打断等），但一律提示“千问 TTS 不可用”，会把播放侧问题误导成配置问题；仅有系统语音的用户还会看到与自身无关的“千问”文案。建议给 `player.play()` 单独 try/catch，复用已有的“音频播放失败/被系统暂停”文案，并把引擎名参数化（千问 / 系统语音）。

## 86. [bug] `src/components/ManualView.tsx:22`

```
const visible = useMemo(
    () => (query.trim() ? headings.filter((heading) => heading.includes(query.trim())) : headings),
    [headings, query],
  )
```

**章节搜索区分大小写/全半角，与 placeholder 提示的用法冲突**

`heading.includes(query.trim())` 是大小写敏感的精确子串匹配，而 placeholder 明确写着 “例如：API Key”。用户输入 `api key`、`Api Key` 就会得到 “没有匹配的章节”，在英文界面（`useLocale` 已接入）下尤其容易踩到。此外目录文本是中英文混排，输入半角/全角括号（如 “4.4 逐家说明” 里的 “（可选）”）也会漏匹配。

建议归一化后再比较，并顺手避免两次 `query.trim()`：

```tsx
const keyword = query.trim().toLowerCase()
const visible = useMemo(
  () => (keyword ? headings.filter((h) => h.toLowerCase().includes(keyword)) : headings),
  [headings, keyword],
)
```

## 87. [bug] `src/components/ManualView.tsx:27`

```
function jump(heading: string): void {
    const nodes = contentRef.current?.querySelectorAll('h2')
    if (!nodes) return
    for (const node of nodes) {
      if (node.textContent?.trim() === heading) {
```

**jump 依赖渲染后的 textContent 精确相等，匹配失败时静默无反馈**

`tocFrom` 取的是 Markdown 原文（含 `**加粗**`、`` `反引号` `` 等行内标记），而 `node.textContent` 是 ReactMarkdown 渲染后的纯文本，两者一旦标题里出现行内标记就永远不相等；另外多个空格、不可断空格等差异也会导致匹配失败。当前失败时直接走完循环返回，用户点击目录按钮后“页面毫无反应”，且没有任何提示，属于难排查的静默失效。

建议：
1. 比较前做归一化（`replace(/[*`\s]+/g, '')` 或统一 `\s+` → 单空格）；
2. 更稳妥的做法是让 `Markdown` 为 `h2` 生成 `id`（slugs），目录用 `getElementById` 定位，避免文本匹配；
3. 找不到目标节点时给出可见反馈（例如禁用当前过滤态下的按钮，或降级为滚动到内容区顶部）。

## 88. [bug] `src/components/ManualView.tsx:60`

```
<button key={heading} type="button" onClick={() => jump(heading)}>
                <span>{String(index + 1).padStart(2, '0')}</span>
                {heading.replace(/^\d+\.\s*/, '')}
```

**目录序号在搜索/过滤后会与正文真实章节号不一致（逻辑缺陷）**

这里的编号取自过滤后列表的 `index + 1`，而不是标题自身的编号。手册的 `##` 标题本身带编号（`## 1. 先看这里` … `## 17. 反馈与诊断`），而显示时又用 `heading.replace(/^\d+\.\s*/, '')` 把原始编号去掉了。结果是：用户在搜索框输入 “API Key” 时，目录只显示 “4. 接入模型与申请 API Key” 这一条，却渲染成 “01”，与正文的 “4.” 对不上，用户按目录去找章节会找不到。

建议优先解析标题自带的编号，仅在无编号时回退到列表索引：

```tsx
const number = heading.match(/^(\d+)\./)?.[1] ?? String(index + 1)
<span>{number.padStart(2, '0')}</span>
{heading.replace(/^\d+\.\s*/, '')}
```

## 89. [bug] `src/components/MarginNoteDialog.tsx:25`

```
let cancelled = false
    setLoading(true)
    setError(null)
```

依赖变化时只重置了 `loading`/`error`，没有重置 `result`/`saved`/`copied`，会导致状态串台：
1. 用户在弹窗内切换 `quote` 或 `chapter.id` 时，上一段的批注 Markdown 会继续渲染在“正在读上下文…”下面，用户看到的与当前引用不一致；此时点“存为笔记”会把**旧引用对应的批注**保存为**新引用**的笔记（数据错位）。
2. 若上一段已经保存过（`saved === true`），新批注返回后“存为笔记”按钮仍然是禁用状态，用户无法保存新批注；`copied` 同理会残留“已复制”。

同目录的 `LabReport.tsx`、`FeynmanPanel.tsx`、`LabPdfPage.tsx` 都是在 effect 起始处统一重置结果态，建议保持一致。

## 90. [bug] `src/components/MarginNoteDialog.tsx:93`

```
void bridge.copyText(result.markdown).then(() => {
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1600)
                })
```

`bridge.copyText()` 走的是 `ipcRenderer.invoke`，主进程侧失败会 reject。这里只有 `.then` 没有 `.catch`：
- 复制失败时用户看不到任何反馈（按钮仍显示“复制全文”），并且产生 unhandled rejection；
- 另外 `window.setTimeout` 的句柄没有被保存，弹窗在 1.6s 内关闭后定时器仍会触发 `setCopied(false)`，属于卸载后 setState 的泄漏（与项目里其他组件在 cleanup 中 `clearTimeout` 的写法不一致）。

建议改成 `async/await` + `try/catch`，并用 ref 记录定时器、在卸载时清理。

## 91. [bug] `src/components/Markdown.tsx:12`

```
function preprocess(text: string): string {
  return text.replace(/\[\[([^\]\n]+)\]\]/g, (_match, title: string) => `[${title}](#wiki:${encodeURIComponent(title)})`)
}
```

`preprocess` 在 Markdown 解析之前对整篇原文做正则替换，会同时命中围栏代码块、行内代码和已有链接里的 `[[...]]`。而本项目正文大量来自网页/微信读书/Readwise/Kindle 剪藏，代码示例里出现 `[[ ]]`（Rust/PHP/模板语法等）很常见，届时用户看到的代码会被悄悄改写成 `[title](#wiki:%5Btitle%5D)` 这样的链接文本，属于内容失真。仓库里已有 `src/lib/mermaid-fence.ts` 做过「按围栏跳过」的处理，建议复用同样的思路（先切出代码区，只在非代码区做替换）。另外该正则也不支持 Obsidian 的 `[[标题|别名]]` 语法，别名会被当成标题传回 `onWikiLink`。

## 92. [bug] `src/components/Markdown.tsx:80`

```
if (href?.startsWith('#')) {
```

该分支实际上是不可达的「空功能」：本组件只配置了 `remarkPlugins={[remarkGfm]}`，没有 `rehype-slug`（全仓库无 rehype 插件、也没有覆写标题组件补 `id`），react-markdown 也不会渲染原始 HTML，因此正文里生成的标题永远不会带 `id`；`document.getElementById(id)` 恒为 `null`，`preventDefault()` 又把浏览器默认的锚点跳转拦掉了，结果是站内目录/页内锚点点击后毫无反应。建议二选一：引入 `rehype-slug`（或在 `components` 里为 h1~h6 生成 slug id），或去掉这个 `preventDefault` 分支。

## 93. [bug] `src/components/MergeBooksDialog.tsx:32`

```
const chosen = useMemo(() => books.filter((book) => selected.has(book.id)), [books, selected])
```

合并目标（`chosen[0]`）由书架列表 `books` 的顺序决定，而不是用户的勾选顺序，但界面文案写的是“并入第一本选中的书”。用户无法预知也无法调整哪本书会成为保留下来的目标书：若目标书在列表里恰好排在后面，用户本想保留的书反而会被移走章节、从书架删除（electron/ipc.ts 中还会 `fs.rm` 掉其目录）。同时默认书名/作者也取自这个“隐式目标”，容易误合并。

建议：用 `string[]`（或保持插入顺序的 `Map`）记录勾选顺序，让“第一本被勾选的书”成为目标；或在列表中显式标注“并入目标”并允许用户指定，保证 UI 语义与文案一致。

## 94. [bug] `src/components/MergeBooksDialog.tsx:34`

```
const dialogRef = useDialogFocus<HTMLDivElement>(open, () => { if (!busy) onClose() }, 'input')
```

`busy` 期间所有关闭路径（Esc、遮罩 mousedown、关闭按钮、主按钮 disabled）全部被禁用，而 `bridge.mergeBooks` 没有任何超时或取消机制（合并大书时主进程还要先 `autoBackup`、拼接全书文本并写盘，耗时可能很长）。一旦该 IPC 调用挂起或异常缓慢，用户将被彻底卡在对话框里，只能刷新/重启窗口，且此时无法确认合并是否已完成，存在“重复点击导致二次合并”的风险。

建议：为该调用增加超时/AbortController 兜底（与 electron 侧 import 使用 `controller.signal` 的做法保持一致），或允许在 busy 时关闭对话框（结果仍通过 `onMerged` 异步回传并在外部提示），至少提供“取消”入口。

## 95. [bug] `src/components/NoteCard.tsx:14`

```
export const KIND_LABEL: Record<NoteKind, string> = {
  condensed: t('读薄稿'),
```

i18n 失效：`KIND_LABEL` 与下面的 `DIVERGENCE_LABEL` 在模块加载时就调用 `t()`，而 `setLocale()`（SettingsDialog）是运行时切换、不刷新页面。若用户以 en 启动后再切回 zh，这两个表里的值会永久停留在英文，并且渲染处又做了一次 `t(KIND_LABEL[note.kind])` 二次翻译（英文串不是词典 key，命中不了）。建议模块级只存中文源文（`condensed: '读薄稿'`），翻译完全放在渲染期：`t(KIND_LABEL[note.kind])`、`t(DIVERGENCE_LABEL[type])`，这样随 `useLocale()` 的重渲染自动跟随语言。

## 96. [bug] `src/components/NoteCard.tsx:127`

```
useEffect(() => {
    if (focusKey === 0) return
    rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    rootRef.current?.classList.add('flash')
    const timer = window.setTimeout(() => rootRef.current?.classList.remove('flash'), 1400)
    if (note.author === 'user' && note.content.trim() === '') beginEdit()
    return () => window.clearTimeout(timer)
  }, [focusKey, note
```

依赖里带了 `note.content`，但这段副作用本意只是“被定位时滚动+高亮”。自动保存回写后 note.content 变化会让 effect 重跑：正在编辑时每隔一次落盘就 smooth scrollIntoView 并把卡片重新 flash，视图跳动打断输入；对空正文的用户笔记还会再次 `beginEdit()`，把 `initialRef` 与 draftTitle/draftTags 重置为 note 的值，丢掉用户此刻尚未保存的标题/标签编辑基线。建议拆成两个 effect：滚动/高亮只依赖 `focusKey`，进入编辑状态用 `[focusKey]` 或 ref 记录“已自动进入过编辑”。

## 97. [bug] `src/components/NoteCard.tsx:200`

```
useEffect(() => {
    const dirty = editing && isDirty() && Boolean(draftContent.trim() || draftTitle.trim())
    latestPatchRef.current = dirty ? currentPatch() : null
  })

  useEffect(
    () => () => {
      const patch = latestPatchRef.current
      if (!patch) return
      latestPatchRef.current = null
      void onUpdateRef.current(note.id, patch).catch(() => undefined)
    },
    [note.id]
```

卸载/切换章节的兜底写盘绕过了 `busyRef` 串行保护：若此时防抖保存仍在 in-flight，两次 onUpdate 并发提交，后到的旧 patch 会覆盖新内容（乱序写入），本地 SQLite 里就是一次丢字。另外该 effect 无依赖数组，每次渲染都会重跑 `isDirty()`/`currentPatch()`。建议：兜底 flush 也走 `persist` 的串行队列（或在 busy 时等待当前写入完成后再写最后一次 patch），并给记录草稿的 effect 补上 `[editing, draftTitle, draftContent, draftTags, note]` 之类的依赖。

## 98. [bug] `src/components/NoteCard.tsx:218`

```
const timer = window.setTimeout(() => void persist(false), 1200)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, draftTitle, draftContent, draftTags, note.title, note.content, note.tags])
```

防抖依赖里混入了 `note.tags`（数组引用）和 `note.content` 等服务端回显值：只要父组件重渲染导致这些引用变化，定时器就被反复 clear/重建。若上游刷新频率高于 1200ms，自动保存永远排不到触发，用户看到的是“一直在编辑、始终没保存”。建议把依赖收窄为纯草稿（editing/draftTitle/draftContent/draftTags），note.* 的变化用 `useRef` 在 effect 内部读取，避免引用型依赖参与防抖计时。

## 99. [bug] `src/components/NoteCard.tsx:280`

```
function applySectionRewrite(): void {
    if (!sectionRewrite) return
    setDraftContent(
```

偏移量是发起改写那一刻从 textarea 取的快照，但应用时按当前 `draftContent` 做切片拼接。若 diff 对话框停留期间正文被改动（继续输入、自动保存回写触发重新渲染、或二次改写未取消），start/end 就会错位，把正文拼成一段损坏的文本 —— 这是本地数据损坏类风险。应用前请校验区间仍等于快照：
```ts
if (draftContent.slice(sectionRewrite.start, sectionRewrite.end) !== sectionRewrite.before) {
  setSaveError(t('正文已变动，请重新选择要重写的段落。'))
  setSectionRewrite(null)
  return
}
```

## 100. [bug] `src/components/NoteCard.tsx:451`

```
onClick={() => void onUpdate(note.id, { color })}
              />
            ))}
            <button type="button" className="note-color-clear" onClick={() => void onUpdate(note.id, { color: null })}>
```

“取消”编辑时只回滚 title/content/tags，但编辑期间点取色器发出的 `onUpdate(note.id, { color })` 是立即落盘的，不会被撤销，语义不一致；同时这两处 `void onUpdate(...)` 没有 catch，写库失败时会产生 unhandled rejection，界面还显示新颜色，造成“看起来改成功了”的假象（下面头部取色器、`if (confirmed) void onDelete(note.id)` 同样问题）。建议统一 `await`/`.catch` 后走 `setSaveError(...)` 提示，并把颜色变更并入草稿、由 persist 一次提交。

## 101. [bug] `src/components/NoteTrashDialog.tsx:151`

```
{notes.length > 0 ? (
          <div className="trash-list">
```

加载态没有屏蔽旧列表：组件在 open=false 时只是 `return null`，`notes` 状态并不会被清空。因此第二次打开对话框时，useEffect 已把 `loading` 置为 true（骨架屏已显示），但上一次会话遗留的 `notes` 仍然满足 `notes.length > 0`，于是骨架屏和旧列表同时渲染，并且每一行的“恢复/彻底删除”按钮以及底部“清空回收站”按钮都可点击（此时 `busy` 为 null）。用户可能在列表尚未刷新完成时对已不存在/状态已变的条目发起操作。建议在 loading 期间只展示骨架屏。

## 102. [bug] `src/components/NotesLibrary.tsx:21`

```
const KIND_LABEL: Record<NoteKind, string> = {
  condensed: t('读薄稿'),
  summary: t('摘要'),
```

**模块级 `t()` 会把译文固化，并与渲染时的二次 `t()` 冲突（i18n bug）**

`t()` 是以「中文原文」为 key 查英文词典（`EN[source] ?? source`）。`KIND_LABEL` 在模块加载时就调用了 `t()`，意味着它的值取决于 import 时刻的 locale，且之后永远不会重算：
- 若用户持久化的语言是 `en`（`loadLocale()` 返回 en），`KIND_LABEL.condensed` 已经是 `'Condensed draft'`；此时切回中文，`t(KIND_LABEL[note.kind])` 拿英文串去查中文 key 必然 miss，回退后仍显示英文，标签语言「卡死」。
- 反之若首屏是 zh，切到 en 时靠二次 `t()` 侥幸生效，但这属于依赖巧合，不是设计。

正确做法是常量里只存原始中文 key，翻译只发生在渲染期（`useLocale()` 已在组件内订阅，可保证切换语言后重渲染）。

同类问题见下方 `KIND_OPTIONS`。

## 103. [bug] `src/components/NotesLibrary.tsx:71`

```
}, [bookId])

  useEffect(() => {
    let cancelled = false
    void bridge
      .getLibraryNoteAudit({
```

标签列表 effect 的依赖只有 `bookId`，而同页的 audit effect 与列表 effect 都带了 `refreshTick`。回收站恢复/彻底删除笔记后，笔记内容与审计数字会刷新，但标签集合和 `item.count` 仍是旧值：用户能看到已失效的标签筛选项、计数与「全部标签」下的结果不一致。这里应同样响应 `refreshTick`。

## 104. [bug] `src/components/NotesLibrary.tsx:93`

```
useEffect(() => {
    setPage(0)
    setSelected(new Set())
  }, [bookId, kind, tag, query, auditFilter, sort])
```

**`refreshTick` 变化（回收站恢复/删除笔记）后 `notes` 会重载，但 `selected` 不会重置**

重置 `selected` 的 effect 依赖只有 `[bookId, kind, tag, query, auditFilter, sort]` 和 `[page]`，不含 `refreshTick`。因此从 `NoteTrashDialog` 触发 `onChanged` 之后，`selected` 里可能残留已经被删除/不再属于当前列表的 note id，造成：
- 「已选 N/12」计数与 `shareSelected()` 里 `notes.filter(...)` 实际得到的条数不一致（按钮可点但 `chosen.length < 2` 直接 return，用户看到点了没反应）；
- `exportMarkdown()` 在 select 模式下把过期 id 传给 `bridge.exportNotesMarkdown({ ids })`，导出了用户当前看不到、甚至已删除的笔记。

建议把 `refreshTick` 加入重置依赖（页码同理视产品预期决定）。

## 105. [bug] `src/components/NotesLibrary.tsx:159`

```
function toggleSelected(id: string): void {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else if (next.size < 12) next.add(id)
      else window.setTimeout(() => setNotice(t('一次最多选择 12 条笔记。')), 0)
      return next
    })
  }
```

**在 `setSelected` 的 updater 里触发副作用（违反 updater 必须为纯函数的约束）**

updater 内部调用了 `window.setTimeout(() => setNotice(...), 0)`：
1. React 18 在 StrictMode / 并发渲染下会重放 updater，notice 会被重复触发；
2. 在一个状态更新里嵌套调度另一个 `setState`，属于渲染阶段副作用，语义上依赖当前 `selected` 的分支应放到事件处理函数里；
3. 该 `setTimeout` 没有在卸载时 `clearTimeout`，组件快速卸载后仍会写 state。

`toggleSelected` 只在事件回调中调用，闭包里的 `selected` 就是最新值，直接判断即可。

## 106. [bug] `src/components/NotesLibrary.tsx:318`

```
options={KIND_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))}
```

`KIND_OPTIONS` 同样是模块级求值，渲染处 `KIND_OPTIONS.map((option) => ({ ... label: t(option.label) }))` 又对已经翻译过的字符串再翻译一次（`t(t('全部类型'))`）。当首屏语言为 en 时 `option.label` 已是英文，`t('All types')` 查不到中文 key 会回退，导致切语言后选项文本无法回退成中文；同时 `value: ''` 的 label 语义也丢失了。建议这里只存中文原文，翻译在渲染时做一次即可。

## 107. [bug] `src/components/NotesPanel.tsx:53`

```
const STAGE_LABEL: Record<string, string> = {
  condense: t('读薄'),
```

**模块级 `t()` 冻结语言 + 二次翻译（bug）**

两个问题叠加：
1. `STAGE_LABEL` 在模块 import 时就执行 `t('读薄')`，语言被永久冻结在加载那一刻。若启动时是 en、运行中切回 zh，这里拿到的仍是英文。
2. `degradedSummary` 又对已翻译结果做一次 `t(STAGE_LABEL[step.stage])`，第二次查表的 key 变成了英文串（如 `"Condense"`），在 en 词典里必然 miss，属于双重翻译的隐式契约；一旦某条英文译文恰好等于另一个中文 key，还会串义。

正确写法是常量表只存中文源文，渲染时调用一次 `t()`。

## 108. [bug] `src/components/NotesPanel.tsx:177`

```
}: NotesPanelProps): JSX.Element {
  // 单次扫描建索引；卡片渲染只做 Map 查找，不再对每条笔记做一次 allNotes.filter/includes。
  const noteIndex = useMemo(() => buildNoteIndex(allNotes), [allNotes])
```

**i18n 失效：`NotesPanelImpl` 未订阅 locale（bug）**

本组件通过 `memo` 导出，但函数体内没有任何 `useLocale()` 调用（文件里只有 `StreamingCard` 调了）。`t()` 依赖模块级 `locale` 变量，语言切换时只有订阅了 `useSyncExternalStore` 的组件才会重渲染；由于 `memo` 会拦截 props 未变的父级重渲染，用户在设置里切换 zh/en 后，本面板内所有 `t(...)` 文案（Tab 名、按钮、报告文案等）会一直停留在旧语言，直到恰好有 props 变化才刷新。项目内其余 30+ 个面板都在实现函数首行调用 `useLocale()`，此处属遗漏。

建议在组件首行加上 `useLocale()`。

## 109. [bug] `src/components/NotesPanel.tsx:228`

```
try {
      for (let start = 0; start < pending.length; start += 6) {
        const chunk = pending.slice(start, start + 6)
        await Promise.all(chunk.map((note) => onUpdate(note.id, { color: colorForKind[note.kind] })))
        done += chunk.length
        setColorProgress({ done, total: pending.length })
      }
```

**批量配色：无法中断、部分失败后状态误导**

1. 该循环跨越多次 await，但没有任何“作用域令牌”。期间用户切换章节（`useEffect` 会清 `colorStatus`，但不清 `colorBusy`/`colorProgress`）或组件卸载，循环仍会继续 `onUpdate` 旧章节笔记，并把 `配色中 x/y` 进度显示到新章节上；卸载后还在 setState。
2. 任一笔记 `onUpdate` 失败会整批中断，此时前面已写入颜色、当前 chunk 未计入 `done`，但 UI 只显示“配色失败”，用户不知道实际已改了多少、也无法只重试剩余部分。

建议：用 `useRef` 保存递增的 runId（或 AbortSignal），在章节变化/卸载时使旧的 run 失效并在每轮循环开头检查；失败时逐条 catch 累计 `failed` 并在状态里报告 `done/failed`。

## 110. [bug] `src/components/NotesPanel.tsx:272`

```
useEffect(() => {
    setExportState('idle')
    setExportError(null)
    setSentenceCheck(false)
    setColorStatus(null)
  }, [chapter?.id])
```

**章节切换时视图态重置不完整，易被误认为“笔记丢失”**

切章只重置了 4 项，遗漏了 `colorFilter`、`verifyOnly`、`panelTab`、`includeCards`、`colorBusy`/`colorProgress`、`compareDiff`/`compareOpen`。典型后果：在 A 章开了“只看待核对”或选中了某个颜色筛选后切到 B 章，“核心观点/摘要/问题/我的笔记”会全部被过滤成空列表，而 `colorStatus` 又被清空、界面上没有任何生效中的筛选提示（颜色按钮的 active 态在 cards tab 才可见，draft/audit tab 看不到），用户极易判定为“这一章笔记被清空了”。此外 `compareDiff` 残留会让旧的模型对比弹窗挂在新章节上。

建议在同一 effect 里一并重置这些筛选/弹窗态（`colorBusy`/`colorProgress` 也应重置，配合上一个问题的 runId 取消）。

## 111. [bug] `src/components/NotesPanel.tsx:296`

```
await bridge.copyText(markdown())
      setExportState('copied')
      window.setTimeout(() => setExportState('idle'), 1800)
```

**卸载后 setState 的悬挂定时器（重复代码 + 竞态）**

`window.setTimeout` 的句柄没有保存，卸载/切章节时不会 clear：
- 组件卸载后仍会执行 `setExportState`；
- 1.8s 内连续点击“复制全文/导出 .md”会产生两个定时器，先前的那个会提前把新一次的成功态重置为 idle，提示闪烁；
- 同样的 `setTimeout(..., 1800)` 在 `exportDraft` 里重复一遍。

建议抽出常量 `EXPORT_FLASH_MS` 与 `flashExportState(state)` 辅助函数，用 ref 记录句柄并在 `useEffect` 清理中 `clearTimeout`。

## 112. [bug] `src/components/NotesPanel.tsx:585`

```
className={`text-button${sentenceCheck ? '' : ''}`}
```

**恒真的模板字符串：三元两个分支都是空串（dead code / 交互 bug）**

``{sentenceCheck ? '' : ''}`` 无论状态如何都产出空字符串，等价于 `"text-button"`。这说明原本想加的是“已激活”态 class（对照同文件其他开关按钮的 `is-active` / `active` 写法），结果漏写，导致“逐句核对”打开后按钮没有任何视觉选中反馈，用户无法判断当前模式。

同时 `aria-pressed` 已设置，说明这是可访问性态与视觉态不一致，应补上激活样式。

## 113. [bug] `src/components/OnboardingDialog.tsx:74`

```
try {
      const bookId = await onImportSample()
      if (bookId) onOpenSample(bookId)
```

异步导入期间没有任何「对话框仍打开」的守卫：await 返回后无条件调用 `onOpenSample(bookId)`。如果用户在导入过程中点了「导入我自己的书」「打开模型设置」或关闭按钮，Promise resolve 时仍会强制跳转到示例书，把用户刚触发的导航覆盖掉（典型的渲染器状态竞态）。同时 `finally` 里对已卸载组件调用 `setBusy(false)`。建议用一个 `aliveRef`（useEffect 卸载时置 false）或记录关闭状态的 ref 包住回调，并在 `busy` 期间禁用其余操作按钮。

## 114. [bug] `src/components/OnboardingDialog.tsx:85`

```
<div className="modal-backdrop onboarding-backdrop" onMouseDown={onClose}>
```

遮罩层用 `onMouseDown` 无条件关闭对话框：鼠标右键（button=2）和中键（button=1）按下同样触发 mousedown，用户在遮罩上右键唤出菜单或中键点击时，引导会被意外关闭（并且 `onClose` 会写入 onboarding-done 标记，之后不再出现）。建议只响应左键，并确认事件确实落在遮罩自身。

## 115. [bug] `src/components/OrganizeDialog.tsx:15`

```
const KIND_LABEL: Record<ChapterKind, string> = {
  content: t('正文'),
```

`KIND_LABEL` 在模块顶层求值，`t()` 只在模块首次 import 时执行一次（本组件是 lazy 加载，即第一次打开对话框时）。之后调用 `useLocale()` 虽会触发重渲染，但这个常量不会重算：例如在英文环境下加载后再切回中文，`t()` 直接原样返回，标签会继续显示英文，语言切换失效。建议把常量表改成保存中文原文（不做翻译），在渲染处调用 `t()`；或者改成 `kindLabel(kind)` 函数，在组件内实时求值。

## 116. [bug] `src/components/OrganizeDialog.tsx:67`

```
useEffect(() => {
    if (!open) return
    setSelected(new Set(suggestions.filter((item) => item.hidden).map((item) => item.chapterId)))
  }, [open, suggestions])
```

依赖里包含 `suggestions`，意味着每次识别结果变化（用户点击「✦ 识别无关章节」）都会用建议集合覆盖 `selected`，静默丢弃用户已经手动勾选的章节。建议只在 `open` 由 false→true 时初始化（用 ref 记录上一次 open），或与现有 `selected` 合并，避免用户编辑丢失。

## 117. [bug] `src/components/OrganizeDialog.tsx:108`

```
await onApply(flags)
      setSelected(new Set())
```

`try/finally` 没有 `catch`，而调用处用 `void applySelected(...)` 丢弃了 Promise。一旦 `onApply` 实现（props 契约只声明返回 `Promise<void>`，不保证内部已捕获）reject，就会变成未处理的 rejection，用户看不到任何提示。此外当前实现中即使写入失败（默认 hook 内部吞掉异常并 resolve），`setSelected(new Set())` 仍会清空用户选择，失败后需要重新勾选。建议 catch 后在组件内展示错误（复用 `inline-error` 区域），并仅在成功时清空选择。

## 118. [bug] `src/components/OrganizeDialog.tsx:126`

```
await onDelete([...selected])
      setSelected(new Set())
```

同 `applySelected`：缺少 `catch`，`void deleteSelected()` 会让 `onDelete` 的异常成为未处理 rejection。删除是破坏性操作（笔记一并删除），失败必须给出明确反馈，且不应清空选择以便用户重试。

## 119. [bug] `src/components/OrganizeDialog.tsx:134`

```
<div className="modal-backdrop" onMouseDown={onClose}>
```

点击遮罩关闭没有像 Esc 那样做 `busy || applying` 保护（见 `useDialogFocus(open, () => { if (!busy && !applying) onClose() })`），头部的 × 按钮与底部「关闭」「章节回收站」按钮同样如此。识别或删除/隐藏进行中时用户可以随手关闭对话框，组件卸载后 `finally` 里的 `setApplying` 落在已卸载组件上，且用户看不到操作结果。建议统一走一个 `requestClose()`，内部判断 `busy || applying`，或在异步进行期间禁用这些关闭入口。

## 120. [bug] `src/components/OrganizeDialog.tsx:208`

```
<span className={`kind-tag kind-${kind}`}>{t(KIND_LABEL[kind])}</span>
```

这里对已经翻译过的值做了二次翻译（相当于 `t(t('正文'))`）。当前只在「加载时是中文、之后切到英文」的情况下靠巧合生效，一旦模块加载时是英文、再切回中文就会显示英文（见 KIND_LABEL 的问题）。另外 `chapter.kind` 来自 SQLite / 主进程数据，若出现联合类型之外的值，`KIND_LABEL[kind]` 为 undefined，标签会渲染成空。建议：`KIND_LABEL` 保存原文键 + 兜底 `?? KIND_LABEL.unknown`。

## 121. [bug] `src/components/PdfOriginalView.tsx:206`

```
function onPointerMove(event: ReactMouseEvent): void {
    const start = dragRef.current
    if (!start) return
```

拖拽框选没有校验鼠标按键状态，`dragRef` 可能被长期残留：用户在标注层内按下鼠标后移到画布/对话框外释放，`onMouseUp` 不会在该层触发（`onMouseLeave` 只在离开层时兜底，从窗口外释放或在工具栏上释放都不会），之后 `dragRef.current` 仍不为 null，此后鼠标仅悬停移动就会继续生成 draft 框并在下一次 mouseup 时误存一条标注。此外切换标注模式时也应复位 `dragRef`（工具栏按钮的 onClick 里只 `setDraft(null)`）。建议：move 时校验 `event.buttons`，并在关闭 annotating 时清空 `dragRef.current`（或改用 `setPointerCapture` + onPointerUp/onPointerCancel）。

## 122. [bug] `src/components/PdfOriginalView.tsx:232`

```
.savePdfAnnotation({ bookId, page, ...rect, color })
      .then((saved) => {
        setAnnotations((current) => [...current, saved])
```

回调里把返回结果直接追加进当前 `annotations` 列表，但没有校验「此刻展示的页」是否仍是保存时的 `page`：用户在保存请求 in-flight 期间翻页，则这条属于上一页的标注会被追加到新页的列表并渲染在新页面上（位置错乱），随后新页的 `listPdfAnnotations` 返回又会把它覆盖掉，导致标注闪现后消失；反之若 list 响应晚于本回调，新标注也会被整体覆盖丢失。建议用 ref 记录当前页（或按 `saved.page` 过滤/仅在页未变时追加），并让列表请求带序号以避免乱序覆盖。

## 123. [bug] `src/components/PdfOriginalView.tsx:341`

```
onChange={(event) => setPage(clampPage(Number(event.target.value), total))}
```

`clampPage` 把 `NaN`/空串统一折叠成 1（`Math.round(0) || 1` → 1），因此用户清空输入框或想输入「12」而先删空时会被强制跳到第 1 页；而 `setPage` 又触发 `saveReadingPage`，把跳到的错误页码持久化，实际覆盖了用户的阅读进度。建议保留原始输入字符串作为本地 state，仅在 blur / Enter 或合法数字时才提交页码。

## 124. [bug] `src/components/PublishDialog.tsx:57`

```
setDisplayTitle(title || book.title)
    setDescription(summaryOf(markdown, 140))
```

**props 变化会覆盖用户正在编辑的标题/摘要（丢编辑）**

deps 里包含 `title, markdown, book.title`，所以只要父组件传入的 `markdown`/`title` 文本发生变化（AI 改写回调、草稿自动保存、markdown 重新构建等），即使对话框一直开着，用户手改过的 `displayTitle` 和 `description` 也会被重置回默认值。这类“渲染态丢用户输入”正是本项目要重点防的问题。

建议只在 open 由 false→true 的那一刻做重置，例如：
```ts
const prevOpen = useRef(false)
useEffect(() => {
  if (open && !prevOpen.current) { /* 全部 reset */ }
  prevOpen.current = open
}, [open, title, markdown, book.title])
```
同时这里也漏了 `setBusy(false)`（若上次导出异常中断，重开时按钮仍是“正在打包…”）。

## 125. [bug] `src/components/Reader.tsx:653`

```
const lateTimer = window.setTimeout(() => {
      if (!cancelled && (positionTarget?.ratio ?? 0) > 0) void apply()
    }, 700)
```

注释写明“图片/字体可能稍后才撑开高度，再兜底恢复一次”，但兜底条件是 `positionTarget?.ratio > 0`。最常见的路径（`positionTarget` 为空、从 `bridge.getReadingPosition` 读取历史位置）下该条件恒为 false，兜底永远不执行——此时若首屏高度还没稳定，`apply` 里算出的 `max` 偏小，滚动位置会明显偏移。应改为使用已解析出的 ratio（例如存到局部变量/ref）作为判断依据。

## 126. [bug] `src/components/Reader.tsx:736`

```
bookmarkRef.current = bookmarkHere
```

在渲染函数体里直接写 ref 属于渲染期副作用，违反 React 规则：并发渲染下该赋值可能被渲染但不提交（render 被丢弃/重放），而 `keydown` 监听里的 `bookmarkRef.current()` 读取到的是被丢弃渲染的闭包，导致 `b` 快捷键基于过期的 `selection`/`chapter` 创建书签。建议在 `useEffect`（无依赖数组，每次提交后同步）中赋值。

## 127. [bug] `src/components/Reader.tsx:759`

```
celebrate(`${t('连续阅读')} ${milestone} ${t('天')}`)
    return () => {
      if (celebrationTimerRef.current !== null) window.clearTimeout(celebrationTimerRef.current)
    }
```

这个 cleanup 会在每次换章（effect 重跑）时清掉 `celebrationTimerRef` 指向的定时器，但没有把 `celebration` 复位为 null。结果是：如果此时正显示由“每日目标达成”effect 触发的 toast（它共用同一个 ref），自动消失定时器被取消，`goal-toast` 会一直挂在界面上无法关闭。卸载场景已由前面的 `useEffect(() => () => {...}, [])` 统一处理，这里的清理是多余且有害的，建议删除；若确需按 effect 生命周期管理，请让 `celebrate` 返回自己的 timer id 并只清理它。

## 128. [bug] `src/components/ReaderSelectionToolbar.tsx:83`

```
onAsk(selection)
          onDismiss()
```

关闭语义不一致，存在“工具条重复弹出”的状态隐患：高亮/划线/删除/清除走 `close()`（先 `removeAllRanges()` 再 `onDismiss()`），而“问 AI/分享/朗读/复制”只调用 `onDismiss()`，页面上的原生选区被保留。调用方 `Reader` 的 `onDismiss` 只重置 React state，残留选区会在下一次正文内 `mouseup` 时被 `handleMouseUp()` 重新识别为有效选区（长度≥4 且仍在容器内），从而让工具条针对同一段旧文字再次浮出。建议统一改为 `close()`；若某些动作（如朗读）确实需要保留选区，请补注释说明原因。

## 129. [bug] `src/components/ReaderSelectionToolbar.tsx:119`

```
void navigator.clipboard.writeText(`“${selection}”`)
          onDismiss()
```

剪贴板写入缺少容错与错误反馈：1) `navigator.clipboard` 在非安全上下文或 Electron 权限受限场景下可能为 `undefined`，此处会同步抛 TypeError；2) 写剪贴板要求文档处于聚焦状态，reject 很常见，而 `void` 会把 rejection 静默吞掉；3) 紧接着 `onDismiss()` 已关闭工具条，用户完全无法得知“复制失败”。建议参照 `src/components/ErrorBoundary.tsx` 中的写法加可用性判断与 `.catch()`，并通过 props（如 `onNotify` / `onCopyError`）把失败提示交给 Reader 弹出。

## 130. [bug] `src/components/ReadingPlanDialog.tsx:106`

```
setPlan(draft)
        if (days.length > 0) {
          const stored = await bridge.saveReadingPlan(planInput(draft))
          if (!cancelled) setPlan(stored)
        }
```

**在弹窗打开时静默写入 SQLite，属于“读操作产生持久化副作用”**：只要用户点开《阅读计划》，就会为尚无计划的书籍创建一条 `reading_plans` 记录（`createdAt: ''` 的 draft 也会被落库），用户取消/关闭也撤不回来。同时若这次自动保存失败（如书本已从库里删除），`catch` 里 `setError` 会让后续渲染整体走到 error 分支，用户连已经生成好的计划都看不到（见下方 error 分支问题）。建议：draft 只放内存，等用户真正操作（改时长 / 勾选章节）时再落库；或者把“自动生成保存”失败与“用户操作失败”区分成不同的错误状态。

## 131. [bug] `src/components/ReadingPlanDialog.tsx:152`

```
setDailyMinutes(minutes)
    const days = buildReadingPlan(chapters, readingPlanDateKey(), minutes)
    if (days.length === 0) return
```

**提前 return 时 UI 状态与已保存计划不一致**：`setDailyMinutes(minutes)` 已经执行，随后 `days.length === 0` 直接 return，此时 Select 显示新的分钟数，但 `plan.dailyMinutes` 与库里的记录仍是旧值，页面上的“计划天数/预计用时”也不会变，用户以为改了其实没改。另外 `Select` 在 `saving` 期间没有被 disable，与 `toggleChapter` 的写入并发会触发上面的覆盖问题。建议把 `setDailyMinutes` 放到校验通过之后，或在提前 return 前回滚该值，并在保存中禁用下拉框。

## 132. [bug] `src/components/ReadingPlanDialog.tsx:155`

```
const kept = new Set(days.flatMap((day) => day.chapterIds))
    void persist({
      ...plan,
      startDate: readingPlanDateKey(),
      dailyMinutes: minutes,
      days,
      done: plan.done.filter((id) => kept.has(id)),
    })
```

**已读进度可能被永久清除**：`buildReadingPlan` 只收录 `!chapter.hidden && chapter.chars > 0` 的章节，所以 `kept` 不包含隐藏章/零字章；一旦这些章节此前被标记为已读，改一次“每天阅读分钟”就会把它们的 id 从 `plan.done` 里过滤掉并落库（主进程只做“已知章节”过滤，不会恢复），用户的阅读记录被无声删除。同时把 `startDate` 重置为今天，也丢失了原计划的排期。建议保留仍存在于 `chapters` 中的已读 id：`done: plan.done.filter((id) => kept.has(id) || chapterMap.has(id))`。

## 133. [bug] `src/components/ReadingPlanDialog.tsx:226`

```
) : error ? (
          <div className="inline-error" role="alert">{error}</div>
```

只要 `error` 非空，整块计划正文（含摘要卡片、进度条、章节列表）就被替换成一条错误提示，而 `error` 只在重新挂载时才清空，用户没有任何“关闭提示/重试”的入口——一次偶发的保存失败就让弹窗永久不可用。建议把错误提示改为与正文并排的 banner（可关闭），仅在加载失败时才整体替换。

## 134. [bug] `src/components/ReadingSummaryDialog.tsx:50`

```
if (/abort|cancel/i.test(message)) return
      setError(message)
```

用错误文案正则判断“被中止”过于脆弱：AI provider 或 IPC 抛出的真实故障（超时、配额、任务被服务端取消等）只要消息里含 `abort`/`cancel` 就会被静默丢弃，此时 `summary` 为空、`error` 为空、`loading` 已结束，用户面对一片空白且没有任何提示，也无法得知要重试。建议改为显式识别（如 `err instanceof DOMException && err.name === 'AbortError'`，或让 bridge 抛出自定义 Abort 错误类型），只过滤本地主动取消，其余一律 `setError`。同时这里的 `message` 是原始 IPC 错误串，直接渲染给用户可读性差，宜映射成中文提示（走 `t()`）。

## 135. [bug] `src/components/ReadingSummaryDialog.tsx:67`

```
return () => {
      cancelTimerRef.current = window.setTimeout(() => {
        cancelTimerRef.current = null
        void bridge.cancelSessionSummary()
      }, 0)
    }
```

取消逻辑存在两个问题：1）`cancelSessionSummary()` 在主进程里是无差别 `activeSummary?.abort()`（electron/ipc.ts:1988），不带 chapterId/token，因此本实例卸载时可能取消掉另一实例（快速关闭后立即重开、或第二个小结请求）刚发起的任务；2）用 `setTimeout(…, 0)` + “下一次 effect 清掉定时器”来区分 StrictMode 重挂载与真实卸载，完全依赖事件循环时序，一旦中间插入异步渲染就会误取消真实请求。建议让取消接口带上本次请求标识（chapterId 或自增 token），主进程只在匹配时 abort；或改用 `requestRef` 记录 token，仅取消自己发起的请求。

## 136. [bug] `src/components/ReadingSummaryDialog.tsx:101`

```
<div className="modal-backdrop" onMouseDown={onClose}>
```

背景遮罩 `onMouseDown`、Esc（useDialogFocus 内）、右上角和底部“关闭”按钮都会直接 `onClose()`，此时若已生成小结但尚未保存（`summary && !saved`），本次 AI 生成的内容会整体丢失，且没有任何二次确认或草稿兜底——考虑到小结消耗模型额度且属于用户可见的编辑成果，这是较严重的数据丢失路径。另外用 `onMouseDown` 判断点击背景也不符合点击语义：在遮罩上按下鼠标（例如误触、开始拖拽）即关闭，建议改为 `onClick`。建议在关闭前判断未保存状态并给出确认/自动落草稿。

## 137. [bug] `src/components/RenameDialog.tsx:44`

```
try {
      await onSave(draft, secondaryLabel ? secondaryDraft : undefined)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
```

**异步保存完成后未判断组件是否仍处于打开状态，存在卸载后 setState 与错误信息丢失**

`await onSave(...)` 期间用户完全可以 Esc / 点遮罩 / 点取消把对话框关掉（`open` 变 false 后组件返回 `null`）。等 Promise 落定后：
- `onClose()` 会被二次调用（父组件此时可能已把 `renameTarget` 置为别的值，二次 `setRenameTarget(null)` 语义不对）；
- 若保存失败，`setError(...)` 发生在已卸载/已隐藏的实例上，用户永远看不到错误原因，但底层数据可能已经部分写入，这是重命名流程里最难排查的一类问题。

建议用一个 `mountedRef`/`openRef` 在 `finally` 与 `catch` 前做保护，或在关闭时通过 `AbortController`/标志位丢弃后续状态更新。

```ts
const aliveRef = useRef(true)
effect: aliveRef.current = open; return () => { aliveRef.current = false }
...
catch (err) {
  if (!aliveRef.current) return
  setError(...)
}
```

另外建议这里传入 `draft.trim()`（或 `draft.replace(/\s+/g, ' ').trim()`），目前“非空校验按 trim、提交按原文”依赖调用方 `saveRename` 恰好做了归一化，组件自身的契约不清晰，换个调用方就会把首尾空格写库。

## 138. [bug] `src/components/RenameDialog.tsx:55`

```
<div className="modal-backdrop" onMouseDown={onClose}>
```

**点击遮罩即关闭，可能静默丢失用户已输入的改名内容（数据丢失风险）**

`onMouseDown={onClose}` 会在用户鼠标按下的瞬间无条件关闭对话框，不做任何“有未保存修改”的确认。实际场景很常见：用户在输入框里改了半天书名，误点遮罩边缘，或者在输入框附近拖拽选区时起点落在遮罩上，编辑内容直接丢失（下次打开又会从 `value` 重置）。此外 `saving` 期间遮罩、关闭按钮、取消按钮全部仍然可点，用户点“取消”后 `onSave` 的 Promise 依旧会继续执行并写入 SQLite，造成“我取消了但书名还是被改了”的不一致。

建议：
1. 关闭前判断 `draft !== value || secondaryDraft !== (secondaryValue ?? '')`，有脏数据时二次确认；
2. `saving === true` 时忽略遮罩/取消/关闭操作（或禁用这些按钮），避免写入与 UI 状态不一致。

## 139. [bug] `src/components/SearchDialog.tsx:31`

```
const COMMANDS: Array<{ id: SearchCommandId; label: string; requiresBook?: boolean }> = [
  { id: 'library', label: t('书架') },
```

i18n 失效：`COMMANDS`/`GROUPS`/`KIND_LABEL`/`FILTERS` 在模块加载时就调用了 `t()`，而 `t()` 依赖模块级变量 `locale`（见 src/lib/i18n.ts:66）。组件里虽然调用了 `useLocale()` 触发重渲染，但这些常量是模块级、只求值一次的，用户在运行时切换语言后命令名、分组名、类型标签、筛选按钮仍显示旧语言。此外命令标签被渲染处二次 `t(command.label)`，等于对已翻译结果再查一次词典。建议常量里只存中文原文 key，渲染时再 `t()`（或把这些表改为函数 `getCommands()` / 用 `useMemo` 依赖 locale）。

## 140. [bug] `src/components/SearchDialog.tsx:124`

```
let cancelled = false
    setLoading(true)
```

换词后旧结果残留（渲染状态 bug）：query 变化时本 effect 不清空 `results`，而全文回来后仍执行 `current.filter((item) => item.source === 'semantic')` 把**上一关键词**的语义结果并入本轮列表；同时因为 `results.length !== 0`，`loading && results.length === 0` 的骨架屏也不显示，用户输入新词时看到的是上一次的混合结果。建议在本轮搜索开始时丢弃语义来源的结果（或记录结果所属 term 只保留同 term 的数据），并清空 error。

## 141. [bug] `src/components/SearchDialog.tsx:150`

```
.then((extra) => {
                if (!cancelled && extra.length > 0) {
                  setResults((current) => mergeResults(current, extra))
                }
              })
```

语义结果合入后高亮项会“漂移”：`mergeSearchResults` 用 RRF 重新按 score 排序整表，这里 merge 却不重置/校正 `active`，若用户此时正用方向键停在第 N 条，列表顺序一变，回车打开的就不是高亮那条（`is-active`、`aria-current`、`aria-live` 播报也全部指向错项）。建议 merge 后同步 `active`（重置为 0，或按 id 找回原高亮项的新下标）。

## 142. [bug] `src/components/Select.tsx:63`

```
openedAtRef.current = Date.now()
    setActiveIndex(selectedIndex)
    setQuery('')
    setOpen(true)
```

`openMenu` 里 `selectedIndex` 是在本次渲染用**旧的 query**（`filteredOptions`）算出来的，而 `setQuery('')` 要到下一帧才生效：上一次搜索后选中/关闭弹层，`choose()` 只做了 `setOpen(false)` 而没有重置 query，再次打开时 `activeIndex` 会按过滤后列表的下标去索引完整列表，从而高亮/聚焦到错误的选项。建议在 `choose()`（或 `openMenu`）里同时 `setQuery('')`，并用 `options.findIndex(...)` 基于未过滤的列表计算初始 `activeIndex`。

## 143. [bug] `src/components/Select.tsx:142`

```
let next = activeIndex
    for (let step = 0; step < filteredOptions.length; step++) {
      next = (next + delta + filteredOptions.length) % filteredOptions.length
      if (!filteredOptions[next]?.disabled) break
    }
    setActiveIndex(next)
    optionRefs.current[next]?.focus()
```

当 `filteredOptions` 中所有（或剩余）选项都是 `disabled` 时，循环走完仍会把 `next` 落在一个禁用项上；而 `<button disabled>` 不可聚焦，`optionRefs.current[next]?.focus()` 变成 no-op，键盘焦点会留在原处但 `is-active` 样式已经跳走，上下键看起来“卡死”。建议用一个 `allDisabled` 标记：找不到可用项时直接 `return`，不更新 activeIndex。

## 144. [bug] `src/components/Select.tsx:205`

```
if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        optionRefs.current[0]?.focus()
                      } else if (event.key === 'Enter' && filteredOptions[activeIndex]) {
                        event.preventDefault()
                        choose(filteredOptions[activeIndex]!)
```

搜索框的键盘处理不完整：ArrowDown 进入列表时没有同步 `setActiveIndex(0)`（与列表项的 `is-active` 状态脱节），ArrowUp 完全没有处理，Home/End 也没有；`filteredOptions[activeIndex]!` 使用了非空断言，虽前面有真值判断，但更稳妥的写法是取局部变量 `const active = filteredOptions[activeIndex]` 后判空，避免 `noUncheckedIndexedAccess` 下的断言掩盖问题。另外 “搜索模型…” 这个 placeholder 被写死在这个通用 Select 上，非模型场景（如语言/主题选择）会显示错误文案，建议改为 prop（如 `searchPlaceholder`）并给一个通用默认值。

## 145. [bug] `src/components/SentenceCheck.tsx:35`

```
if (a.includes(b) || b.includes(a)) return 1
```

“包含即满分”对极短文本会产生假阳性：normalize 会去掉所有空白与标点，若某张卡片的 title/content 归一化后只剩 1~3 个字符（如“引言”“AI”“小结”），任何包含该词的句子都会被判为相似度 1，再乘 0.55/0.82 仍高于 0.34 阈值，于是整章被误标成“有依据”。而这个面板给用户的暗示正是“这句已被原文支撑”，假阳性比漏报危害更大。建议给较短一侧加最小长度门槛，过短时直接走 bigram 相似度。

## 146. [bug] `src/components/SentenceCheck.tsx:49`

```
const score = Math.max(
      similarity(sentence, quote),
      similarity(sentence, note.content) * 0.82,
      similarity(sentence, note.title) * 0.55,
    )
    if (score >= 0.34 && (!best || score > best.score)) best = { note, score }
```

两个问题：1）语义错位——只与 note.title / note.content 相近（甚至 0.55×0.62≈0.34 就能过阈值）就被判为“有依据”，但标题/正文相近并不代表该句有“原文依据”，UI 文案（“有依据”“回到原文”）会误导用户跳过人工核对。建议把非 quote 命中单独降一档（例如状态改为“可能相关”），或仅把 quote 计入“有依据”。2）0.34/0.82/0.55 是算法调参常量，直接硬编码在循环里没有说明，建议提为具名常量（如 `MATCH_THRESHOLD`、`CONTENT_WEIGHT`、`TITLE_WEIGHT`）并加一行注释解释取值依据，便于测试与后续调参。

## 147. [bug] `src/components/SentenceCheck.tsx:126`

```
onClick={() => row.match?.quote && onJumpQuote(row.match.quote)}
```

命中无原文摘录的卡片时这里会静默失效。`bestEvidence` 只要求 `note.quote` 非空才参与打分，但父层 NotesPanel 传入的 `evidenceNotes` 是 `pointNotes.filter(author === 'ai')`，其中包含 `evidenceMissing`（quote 为空）那批卡片；而 `similarity(sentence, note.content/title)` 两支并不依赖 quote（`quote` 变量声明后仅用于 `if (!quote) continue`——注意它确实拦住了空 quote，但 note.content/title 分支在同一轮循环里仍会给有 quote 的卡片打分，一旦某卡片 quote 为空白串则被跳过，逻辑与注释“用原文依据做近似匹配”不一致）。更直接的问题是：一旦 `row.match.quote` 为 null/空串，按钮仍渲染出空的 `“”`，点击因短路判断什么都不发生，用户会以为跳转坏了。建议无 quote 时不渲染按钮（改为纯文本卡片名），并在 `quoteSnippet(row.match.quote ?? '')` 处同样收敛。

## 148. [bug] `src/components/SettingsDialog.tsx:43`

```
const THEME_OPTIONS: Array<[ReaderStyle['theme'], string]> = [
  ['folio', t('墨蓝')],
```

i18n 失效风险：`THEME_OPTIONS`/`MODE_OPTIONS`/`MODE_HINTS` 是模块级常量，`t()` 在模块 import 时就求值并固化了结果。`t()` 在中文下直接返回原文，因此一旦页面以英文加载后再在本对话框里切回“中文”，这些常量里存的是已翻译的英文串，第二次 `t(label)` 也拿不回来中文（只有整页重载才会修复）；同时 `t(t('快速'))` 属于双重翻译，语义不清。建议常量里只保留中文源串，在渲染处（或 `useMemo(() => ..., [locale])`）统一调用 `t()`。

## 149. [bug] `src/components/SettingsDialog.tsx:252`

```
const result = await bridge.listAiModels({
        provider,
        baseUrl,
        apiKey: apiKey.trim() || undefined,
      })
      setAvailableModels(result.models)
      setModelListError(result.error ?? null)
```

模型列表请求存在竞态：`refreshModels` 没有请求序号/取消保护，多个入口（`useEffect [open, provider]` 自动刷新、手动“刷新模型列表”、`detectLocalModels` 里 `changeProvider` 触发 provider 变化后再次自动刷新）会并发发起请求，后发先至的旧响应会覆盖 `availableModels`/`modelListError`，导致显示上一个服务商的模型列表；且关闭对话框后回调仍会 setState。建议加一个自增序号 ref，只有最新一次请求的结果才落盘。

## 150. [bug] `src/components/ShareDialog.tsx:28`

```
const TEMPLATE_OPTIONS: Array<{ value: ShareTemplate; label: string }> = [
```

i18n 失效：`t()` 依赖模块级 `locale`（i18n.ts 中在模块加载时从 localStorage 读取），因此这两个常量数组/字典在**模块首次 import 时**就把文案固化了。组件里虽然调用了 `useLocale()`，但它只触发重渲染，不会重新求值模块级常量。结果是：用户在应用运行期间切换语言后，模板名与提示语仍停留在启动时那种语言（例如启动为英文、之后切回中文，这里会继续显示英文），而其它 `t(...)`（在渲染期调用）会正确切换，同一块 UI 出现中英混杂。应改为在渲染期求值，例如 `const TEMPLATE_OPTIONS = useMemo(() => [...], [locale])` 或写成函数 `templateOptions()` / `templateHint(template)`，由组件调用。

## 151. [bug] `src/components/ShareDialog.tsx:286`

```
const result = await bridge.optimizeShareCopy({ title, body, kind: template })
                      setTitle(result.title)
                      setBody(result.points.join('\n'))
```

AI 优化会直接覆盖用户已编辑的内容且无撤销：`setTitle(result.title)` + `setBody(result.points.join('\n'))` 是破坏性写入，用户手写的标题/正文会被模型输出整体替换，界面上没有 diff 预览、确认或「撤销」入口；对以本地数据为唯一来源的应用来说这是内容丢失点。另外该异步流程没有取消/卸载保护：若期间 reset effect 触发（换笔记）或弹窗关闭，迟到的 `result` 仍会写回 title/body/points，造成串数据。建议保留原值快照提供「撤销」，并用 ref/AbortController 守卫在途请求。

## 152. [bug] `src/components/Skeleton.tsx:53`

```
<main className="stats-view" role="status" aria-busy="true">
```

可访问性问题：`role="status"` 会覆盖 `<main>` 的隐式 landmark 角色，导致加载期间页面丢失「主内容区（main）」语义，屏幕阅读器用户无法用 landmark 快捷方式定位正文；同时把整页骨架塞进 `role="status"` 实时区域，任何子节点重渲染都可能被当作状态文本播报（这里靠给每个子块加 `aria-hidden` 兜住，属于比较脆弱的写法）。建议 `<main>` 只保留 `aria-busy="true"`，把 `role="status"` 收到内部的 `LoadingLabel` 容器上。同样的问题存在于本文件其余以 `<main>` 为根并带 `role="status"` 的骨架（WeeklySkeleton / NotesSkeleton / MapSkeleton / ContentSkeleton / LabSkeleton / ComposeSkeleton），可一并抽成一个统一的 wrapper 组件修复。

## 153. [bug] `src/components/SplitBookDialog.tsx:32`

```
useEffect(() => {
    if (!open) return
    setFromChapterId(options[0]?.value ?? '')
    setTitle(book ? `${book.title} · ${t('下篇')}` : '')
    setError(null)
  }, [open, book?.id, options])
```

依赖数组里包含 `options`（`useMemo` 结果，`chapters` 引用一变就是新对象），导致对话框打开期间只要章节列表被刷新（保存笔记、隐藏/恢复章节、`refreshBook` 等），就会把用户已选的拆分章节和**已手动编辑的新书书名**一起重置为默认值，属于典型的“渲染层状态丢失用户输入”问题。建议只在 `open`/`book.id` 变化的瞬间做一次初始化，后续仅修正失效的选项值。

## 154. [bug] `src/components/SplitBookDialog.tsx:39`

```
const dialogRef = useDialogFocus<HTMLDivElement>(open, () => { if (!busy) onClose() }, 'select')
```

这里传入的初始聚焦选择器 `'select'` 永远不会命中：本组件用的 `Select` 是自绘组件（渲染 `<button class="ui-select-trigger">` + portal 弹层，见 src/components/Select.tsx），DOM 中没有原生 `<select>`。于是 `useDialogFocus` 会退回到 `[data-autofocus]` → 第一个可聚焦元素，也就是头部的「关闭 ×」按钮，键盘用户直接回车等于关闭对话框，而不是操作表单。

## 155. [bug] `src/components/StatsView.tsx:152`

```
ctx.fillText(title.length > 18 ? `${title.slice(0, 18)}…` : title, 80, y)
```

书名截断按“字符数 18”估算，但进度条从 x=360 开始，留给标题的宽度只有 280px。在 22px 宋体下 18 个中文字符宽约 396px，会直接压到进度条/数值区域，导出图片出现文字重叠。建议用 `ctx.measureText` 逐字回退到不超出 280px，或把上限降到 12 个字符左右。

## 156. [bug] `src/components/StatsView.tsx:250`

```
useEffect(() => {
    let cancelled = false
    void bridge
      .getAiUsage(30)
```

`summary` / `heatmap` / `month` / `year` 都用 `useMemo(..., [])` 只在挂载时读一次，`aiUsage` / `noteQuality` 也只在挂载时拉取一次，组件内部没有任何“失效刷新”机制。具体后果：用户点“存为本周复盘笔记”写入新笔记后，“笔记质量”的笔记总数仍是旧值；期间若发生同步合并（reading-stats 支持远端 merge）写入新的阅读记录，所有统计数字都不会更新。建议把这两个 IPC 拉取抽成 `refreshStats()`，在保存复盘成功以及收到数据变更事件后重新调用。

## 157. [bug] `src/components/StatsView.tsx:332`

```
void bridge.copyText(readingCsv(month)).then(() => {
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1600)
                })
```

两处问题：1) `copyText` 走 IPC，剪贴板写入失败时 Promise 会 reject，这里没有 `catch`，既产生未处理的 rejection，也让用户完全得不到反馈（违反“异步必须有错误处理并给出友好提示”）。2) `window.setTimeout` 未在卸载时清理，连点会产生多个重叠定时器且组件卸载后仍触发 setState。建议改为 `try/catch` + `setNotice`，并把 timer 存到 ref 以便清理。

## 158. [bug] `src/components/StatsView.tsx:467`

```
void (async () => {
                  setImageBusy('month')
                  setNotice(null)
```

分享徽章复用了 `imageBusy = 'month'` 这个状态值，导致生成徽章期间“导出月图”按钮的文案被替换成“正在生成图片…”，用户会误以为月图正在导出。建议把状态类型扩展为 `'month' | 'year' | 'compare' | 'badge' | null` 并在此处使用 `'badge'`；同时这段 try/catch/finally 与 `exportImage` 高度重复，可抽成 `runImageExport(label, () => dataUrl, fileName)` 复用。

## 159. [bug] `src/components/TaskCenter.tsx:57`

```
const STATUS_LABEL: Record<BackgroundTask['status'], string> = {
  running: t('进行中'),
  paused: t('已暂停'),
  done: t('已完成'),
  error: t('有失败'),
  cancelled: t('已取消'),
}
```

**i18n 缺陷：模块顶层固化翻译 + 二次翻译**

`STATUS_LABEL` 在模块 import 时求值，此时 `t()` 读到的 `locale` 被永久固化（见 src/lib/i18n.ts：`t()` 依赖模块级 `locale`）。运行时 `setLocale()` 切换语言只会让本组件通过 `useLocale()` 重渲染，但 `STATUS_LABEL` 不会重算：

- 若加载时 locale 为 `en`，`STATUS_LABEL` 的值已是英文串，渲染处 `t(STATUS_LABEL[task.status])` 是“翻译已翻译的字符串”，EN 词典查不到英文 key 会原样回退；此时用户切回 `zh`，界面其他文案变中文，而状态标签仍是英文。

建议 `STATUS_LABEL` 只存中文原文（即 i18n key），翻译只在渲染处发生一次。

## 160. [bug] `src/components/TaskCenter.tsx:73`

```
void bridge
      .getAiUsage(1)
      .then((next) => {
        if (!cancelled) setUsage(next)
      })
      .catch(() => undefined)
```

**useEffect：静默吞掉错误 + 无注释魔法数字 + 数据不刷新/不清理**

1. `.catch(() => undefined)` 把 IPC 失败完全吞掉，用量区直接不渲染，用户无法区分“今天确实没有用量”和“加载失败”，不符合“异步必须有可理解的错误提示”的要求（本文件也没有任何降级 UI）。
2. `getAiUsage(1)` 的 `1` 表示“最近 1 天（今日）”，是业务相关的魔法数字，应提取常量或加注释。
3. 依赖只有 `open`：面板保持打开期间不会刷新；关闭时也没有 `setUsage(null)`，重新打开会先闪现上一次的数据再被覆盖。

建议：catch 中设置 `usageError` 状态并在 UI 给出提示；在 `!open` 的清理逻辑里重置 usage；如需要定时刷新，补充 interval + 清理。

## 161. [bug] `src/components/TaskCenter.tsx:167`

```
{task.retry &&
                      (task.retry.kind === 'compose' || task.retry.chapterIds.length > 0) &&
```

**未校验的外部数据直接解引用，可能导致整个面板渲染抛错**

`tasks` 的最终来源是 `useTasks.loadBackgroundTasks()`，它把 `localStorage` 里 `JSON.parse` 出来的对象用 `item is BackgroundTask` 直接断言，没有校验嵌套字段。因此历史/旧版本记录里完全可能出现 `task.retry` 存在但 `retry.chapterIds` 为 undefined 的情况，这里 `task.retry.chapterIds.length` 会抛 `Cannot read properties of undefined`，直接让 TaskCenter 渲染崩溃（进而影响整页 UI）。

同理 `usage.totalTokens / totalCost` 也是 IPC 返回后未校验的数值，`toFixed` 遇到 undefined 会抛错，建议在 `formatTokens/formatCost` 入口做 `Number.isFinite` 兜底。

## 162. [bug] `src/components/TopBar.tsx:76`

```
const modelLabel = settings?.demo ? t('演示模式') : `${preset?.label ?? settings?.provider} · ${settings?.model}`
```

**Bug（空值渲染）**：`settings` 的类型是 `SettingsView | null`，且 `src/App.tsx:142` 中初始值就是 `null`（需等 IPC 返回）。此时 `settings?.demo` 为 falsy，会走模板分支，`preset?.label ?? settings?.provider` 与 `settings?.model` 都是 `undefined`，顶栏模型胶囊会短暂显示 “undefined · undefined”，用户会误以为配置异常。建议先做 `settings` 空值判断给出占位文案。

## 163. [bug] `src/components/TopBar.tsx:97`

```
{book && !notesActive && !mapActive && !labActive && !composeActive && !contentActive && onRenameBook ? (
              <button
                type="button"
                className="topbar-book topbar-book-button"
                onClick={onRenameBook}
                title={t('重命名书名')}
              >
                {book.title}
              </button>
            ) : null}
```

**逻辑缺陷（书名丢失）**：这里把「是否可重命名」和「是否显示书名」两件事耦合在同一个条件里——一旦调用方没有传 `onRenameBook`（该 prop 是可选的，本组件作为通用组件无法保证调用方一定传），整条书名就不渲染了，顶栏只剩「书架」按钮，用户无法确认当前在哪本书里。应为不可重命名的场景提供纯文本回退。

## 164. [bug] `src/components/VersionDiffDialog.tsx:25`

```
const [otherId, setOtherId] = useState(others[0]?.id ?? '')
  const other = others.find((item) => item.id === otherId) ?? others[0] ?? null
```

**派生 state 的反模式（props→state 只在挂载时取初值）**：`otherId` 用 `others[0]?.id` 初始化，之后 `versions` 变化（父组件 `ContentView` 有定时刷新/`refreshTick`，删除或新增版本时 `diffVersions` 可能更新）不会同步这个 state。此时 `others.find(...) ?? others[0]` 会静默把用户的选择重置回第一个版本，用户切换对比版本的选择丢失；同时 `Select value={other.id}` 展示的值与内部 state `otherId` 不一致（受控组件的显示值并非 state 本身），后续维护很容易踩坑。建议 state 只记录“用户是否显式选择过”（初值 `null`），并让 `other` 也参与 memo 依赖；若确实要在列表变化时保留选择，可在 `versions` 变化时对失效 id 做显式处理而不是静默兜底。

## 165. [bug] `src/components/WebDavPanel.tsx:41`

```
if (next.url) {
          void bridge.listWebDavSnapshots().then((items) => {
```

这里无条件拉取远端列表并设置 `remoteNew`，没有判断 `next.checkOnStartup`。而主进程 `runWebDavStartupTasks()` 是 `if (view.checkOnStartup)` 才检查远端。结果即使用户关掉「启动时检查远端更新」，本面板挂载时仍会发起 PROPFIND 并弹出「远端有新的同步快照」提示，设置项在渲染层形同虚设（也造成不必要的网络请求）。

建议：只在 `next.checkOnStartup` 为真时才请求列表；或者明确注释说明该开关只控制主进程的系统通知，避免行为不一致。

## 166. [bug] `src/components/WebDavPanel.tsx:49`

```
.catch(() => undefined)
  }, [])
```

`getWebDavConfig()` 失败被完全吞掉：`config` 保持 null、`url` 保持空串，用户看到的是「什么都没配置」的空白界面，无法区分「未配置」和「读取/IPC 失败」，也不会有任何重试入口。同理内部 `listWebDavSnapshots().catch(() => undefined)` 静默失败会让快照列表为空而误导用户以为远端没有快照。

建议：把失败信息通过 `setNotice(...)` 暴露给用户，至少给出「读取 WebDAV 配置失败，请重试」这类可操作提示。

## 167. [bug] `src/components/WebDavPanel.tsx:80`

```
setSnapshots(await bridge.listWebDavSnapshots())
      setRemoteNew(false)
```

`pushWebDavSnapshot` / `pushWebDavNotesSnapshot` 在主进程里会 `setWebDavMeta({ lastPushAt: ... })`，但这里推送成功后只更新了 `snapshots`，没有刷新 `config`。因此「上次推送」提示在推送后仍显示旧值（要等到下次「保存并测试」或重启才更新），用户会误以为推送没生效；同时后续任何基于 `config.lastPushAt` 的判断都建立在陈旧数据上。

建议：推送成功后重新拉取配置，并复用统一的 `remoteNew` 计算。

## 168. [bug] `src/components/WebDavPanel.tsx:131`

```
window.setTimeout(() => window.location.reload(), 800)
```

`window.setTimeout` 的返回值没有保存，也没有在组件卸载时 `clearTimeout`。如果用户在 800ms 内切走设置页/关闭该面板（或触发了路由卸载），reload 依然会执行，导致渲染层正在编辑但未保存的内容（笔记草稿、口令输入等）被强制刷新丢失；反过来，这个定时器也让 `setBusy(null)`/`setNotice` 的清理逻辑与真实页面生命周期脱节。

建议：用 `useRef` 持有 timer，并在 `useEffect` 的 cleanup 中 `clearTimeout`；或改用带「立即重载」按钮的提示条，把刷新主动权交给用户。

## 169. [bug] `src/components/WebDavPanel.tsx:147`

```
if (!confirmed) return
    setBusy(name)
    try {
      await bridge.deleteWebDavSnapshot(name)
      setSnapshots(await bridge.listWebDavSnapshots())
```

删除分支存在两处状态问题：
1) 相比其它 async 函数缺少 `setNotice(null)`，如果上一次操作失败留下了红色提示，删除成功后旧提示仍挂着，看起来像「删除失败」。
2) 删除成功后未清理 `inspection`、未重算 `remoteNew`：被删除的正是当前「比较」结果对应的快照时，比较面板继续展示一份已不存在的远端快照统计；删除的是最新快照时，`remoteNew` 也不会回滚，提示持续误导。

建议：删除成功后 `setNotice(null)`、`setInspection(null)`，并基于刷新后的列表与最新 config 重算 `remoteNew`。

## 170. [bug] `src/components/WeeklyReviewsView.tsx:39`

```
const years = useMemo(
    () => [...new Set(items.map((item) => item.week.slice(0, 4) || item.updatedAt.slice(0, 4)))].sort().reverse(),
    [items],
  )
  const filtered = useMemo(
    () => items.filter((item) => !yearFilter || item.week.startsWith(yearFilter) || item.updatedAt.startsWith(yearFilter)),
    [items, yearFilter],
  )
```

年份列表与筛选条件不一致，同一条记录可能同时出现在两个年份下。`years` 以 `week` 前缀为准（仅在 `week` 为空时回退 `updatedAt`），而 `filtered` 用的是 `week.startsWith(yearFilter) || updatedAt.startsWith(yearFilter)` 的 OR 语义。由于 `isoWeekLabel()` 用的是 ISO 周编号（跨年归属），例如 2023-12-31 保存的记录 `week = '2024-W01'`、`updatedAt = '2023-...'`：它既会被 “2024” 命中，也会被 “2023” 命中，导致头部计数和列表与下拉选项自相矛盾。建议抽一个统一的取年份函数（放模块作用域，避免每次渲染重建），筛选时只按该函数的结果比较。

## 171. [bug] `src/components/WeeklyReviewsView.tsx:49`

```
async function copyReview(item: WeeklyReviewRecord): Promise<void> {
    await bridge.copyText(`${item.title}\n\n${item.content}`)
    setCopiedId(item.id)
    window.setTimeout(() => setCopiedId(null), 1600)
  }
```

两处问题：
1) `copyReview` 没有 try/catch。调用方是 `void copyReview(item)`，`bridge.copyText` 的 rejection 会变成未处理的 Promise rejection，用户点了复制按钮后毫无反馈（`copiedId` 不会被设置，也没有错误提示），违反“异步函数必须做错误处理并给出友好提示”。另外在 Storybook/测试环境下 `window.api` 为 undefined，Proxy 的 `get` 会直接抛 TypeError，同样被 `void` 吞掉。
2) `window.setTimeout` 的句柄没有保存、也没有在卸载时 `clearTimeout`。连续复制不同条目时，前一次的定时器会提前把后一条的“已复制”状态清掉；组件卸载后定时器仍会触发 setState。建议用 ref 保存句柄并在 `useEffect` cleanup 中清理。

## 172. [bug] `src/components/XhsCarouselDialog.tsx:89`

```
const request =
      scope === 'chapter' && selectedChapterId
        ? bridge.listNotes(bookId, selectedChapterId)
        : bridge.listNotes(bookId)
```

`scope === 'chapter'` 但 `selectedChapterId` 为 null 时（`chapterOptions` 全被 hidden/0 字过滤掉，或外部传入的 `chapterId` 不在可选项中）会退回加载全书笔记，随后 `planXhsCarousel` 仍收到 `scope: 'chapter'` + `chapterTitle: null`，于是「这一章的小红书图文」实际排版的是整本书的卡片，属于内容错配。建议：该场景下直接把 `notes` 置空并给出提示（强制切到 `scope === 'book'`），而不是静默降级成全书笔记。

## 173. [bug] `src/components/XhsCarouselDialog.tsx:107`

```
}, [bookId, selectedChapter?.title, selectedChapterId, bookTitle, scope])
```

依赖数组里的 `bookTitle` 与 `selectedChapter?.title` 在 effect 体内并未使用，属于多余依赖：章节标题被改名（例如 AI 排版回填章节名）或书名状态变化时，会重新拉取笔记并把 `title`、`titleTouched`、`notice`、`audit`、`supplements`、`plan`、`previews` 全部重置，用户手写的封面标题和刚加入的补漏卡会被静默丢弃。建议只保留 `[bookId, scope, selectedChapterId]`；如果确实需要章节改名后重取，也应保留 `titleTouched` 时不覆盖用户输入。

## 174. [bug] `src/stories/KnowledgeMap.stories.tsx:16`

```
listLibraryNotes: async () => xhsNotes,
```

这里把 `xhsNotes`（类型为 `Note[]`）当作 `listLibraryNotes` 的返回值，但接口契约是 `Promise<LibraryNote[]>`（`LibraryNote` 在 `Note` 之上还要求 `bookTitle`、`chapterTitle`）。由于外层用了 `as ReadingApi` 断言，这个类型不匹配不会被编译发现。实际后果是：在 story 里点选任意节点后，`KnowledgeMap.tsx` 第 1050 行渲染的 `note.bookTitle` / `note.chapterTitle` 均为 undefined，笔记详情面板的书名/章节行显示为空白，这个隔离 story 无法真正验收“边选择 + 节点详情”这条链路。建议在 fixtures.ts 里补一个 `libraryNotes: LibraryNote[]`（基于 xhsNotes 补齐 bookTitle/chapterTitle），或就地映射。

## 175. [bug] `src/stories/ListenPanel.stories.tsx:18`

```
window.api = Object.assign(createApiStub(), {
      getTtsStatus: async () => ({
```

`Object.assign(Proxy, {...}) as ReadingApi` 这条链路会让 mock 完全脱离类型检查：`Object.assign` 的 `source` 参数类型是泛型 `U`，不做形状校验也不做多余属性检查；断言 `as ReadingApi` 又因结果类型是 `ReadingApi & {...}` 而合法通过。结果是上面 `system` 字段缺失这类漂移（以及将来 `TtsStatus`/`TtsAudio`/`SaveFileResult` 结构变更）TS 一律不会报错，只在运行时炸 Story。

建议把 mock 值抽成显式类型的常量，让类型检查真正生效，最后仅对 Proxy 做一次断言：

```ts
const ttsStatus: TtsStatus = { qwen: {...}, system: { available: false, voices: [] } }
const ttsAudio: TtsAudio = { mime: 'audio/mpeg', base64: '' }
const saveResult: SaveFileResult = { saved: false, path: null }
window.api = Object.assign(createApiStub(), {
  getTtsStatus: async () => ttsStatus,
  synthesizeTts: async () => ttsAudio,
  saveAudio: async () => saveResult,
})
```

## 176. [bug] `src/stories/NoteCard.stories.tsx:8`

```
const noop = fn()
```

`noop = fn()` 被同时用作 `onUpdate`/`onDelete` 这两个返回类型为 `Promise<void>` 的 props 的实现，而 vitest/storybook 的 `fn()` 默认实现返回 `undefined`（其 Mock 类型是 any，所以 TS 不会报错，缺陷被掩盖）。NoteCard 在卸载清理中直接对返回值链式调用 `.catch()`（src/components/NoteCard.tsx:210 `void onUpdateRef.current(note.id, patch).catch(...)`），一旦在 story 里进入编辑态、有未落盘草稿后切换 story 或卸载 Docs 页面，就会抛 `TypeError: Cannot read properties of undefined (reading 'catch')`，同时这条“最后一笔保存”的错误兜底也完全失效。

建议让 spy 返回真正的 Promise，并为每个 handler 单独建 spy，避免所有事件共用同一份调用记录（Actions 面板与后续 play/断言无法区分是谁被调用）：
```ts
const asyncNoop = fn(async () => {})
const noop = fn()
```
并在 `args` 里写 `onUpdate: fn(async () => {})`、`onDelete: fn(async () => {})`（或 `fn().mockResolvedValue(undefined)`），其余同步 handler 继续用 `noop`。

## 177. [bug] `src/stories/ShareCardPreview.stories.tsx:81`

```
export const AllTemplates: Story = {
  name: '全部模板 (paper)',
  render: () => (
```

`render` 忽略了 args，导致 meta 里定义的 `width` 控件（range 180–480）对这两个 “全部模板” Story 完全失效——Controls 面板上拖动宽度滑块不会有任何变化（宽度和卡片尺寸都被硬编码为 260/240px），对使用者来说是“死控件”。同时 260/240px/28/1400px 等布局数值硬编码重复出现在两个 Story 中。

建议从 args 取宽度（并把重复的 grid 样式抽成常量），例如 `render: (args) => ... width={args.width ?? 260}`；如不希望该 Story 受 width 影响，则应显式声明 `argTypes: { width: { table: { disable: true } } }` 以免误导。

## 178. [bug] `src/stories/ShareCardPreview.tsx:33`

```
void document.fonts.ready.then(draw)
```

`document.fonts` 在 jsdom（Storybook test runner / @storybook/react-vite 的部分环境）及 SSR 预渲染下是 `undefined`，这一行不在 `try` 内，会直接抛出 `TypeError: Cannot read properties of undefined (reading 'ready')`，导致整个 story 崩溃且不会走到 `setError`。另外 `.then(draw)` 没有 rejection 处理，出现异常时会是未捕获的 Promise rejection。建议做空值保护并加 catch。

## 179. [bug] `src/stories/XhsCarouselDialog.stories.tsx:14`

```
window.api = Object.assign(createApiStub(), {
      listNotes: async (_bookId: string, chapterId?: string | null) =>
        chapterId ? xhsNotes.filter((note) => note.chapterId === chapterId) : xhsNotes,
      auditXhsCoverage: async () => ({
```

这里有两个问题：1) `as ReadingApi` 会让这两个 override 方法完全脱离类型检查。`Object.assign` 的第二个参数是独立的对象字面量，不会从 `ReadingApi` 获得上下文类型，因此 `auditXhsCoverage` 的返回值若与 `XhsCoverageAudit`（shared/types.ts:1365）字段名拼错、少字段或多字段，都不会报错，Story 只会静默渲染成空内容/缺字段；同理 `auditXhsCoverage: async () => ...` 忽略了 `input: XhsCoverageRequest`，将来组件传入新参数也不会被发现。2) `createApiStub()` 返回的是 Proxy，`Object.assign` 会直接把属性写入 Proxy 的底层 target（即那个共享的 `{}`）并返回同一个 Proxy 对象，属于对 stub 的原地篡改；多个 story 都用该模式时会产生相互覆盖的隐式状态。建议改为显式类型标注，去掉断言。

## 180. [bug] `src/stories/XhsCarouselDialog.stories.tsx:31`

```
setReady(true)
    return () => {
      window.api = previous
    }
  }, [])
```

副作用与清理存在隐患：1) 卸载时无条件 `window.api = previous`，而 previous 是在本次 effect 执行时捕获的。因为本文件开启了 `tags: ['autodocs']`，Docs 页面会同时挂载多个 story 预览；一旦另一个同类 wrapper（ShareDialog/Library 等也用同样的 window.api 打桩方式）后挂载，本组件卸载就会把 stub 还原成「别人的 stub」甚至更早的值，导致其他 story 静默拿到错误数据，且不会有报错提示。建议只在当前值仍是自己写入的对象时才还原。2) `listNotes` / `auditXhsCoverage` 这两个 async 桩没有任何 try/catch，真实组件里若 `await` 失败会直接抛到 React 渲染树（Storybook 里表现为白屏而无提示），至少应给出可辨识的 rejected reason 或在返回处加注释说明是 mock。

## 181. [bug] `src/stories/XhsPagePreview.tsx:20`

```
if (!canvas) return
```

提前 `return` 时没有清理 `error`：若上一次渲染已置错（例如 `pageIndex` 越界），后续 canvas 因任何原因为 null 而早退时，`<figcaption>` 会继续显示过期错误信息，容易误导视觉检查结论。建议在此处（或 effect 起始处）先 `setError(null)`。另外此处用同步 try/catch 假定 `renderXhsPage` 一定为同步函数——若将来改为返回 Promise，rejection 不会被捕获，建议显式约定并加注释说明。

## 182. [bug] `src/stories/api-stub.ts:13`

```
if (property in target) return Reflect.get(target, property)
```

`property === 'then'` 只处理了唯一一个特殊键，其余 Symbol（`Symbol.toPrimitive`、`Symbol.iterator`、`Symbol.hasInstance` 等）都会命中兜底分支返回函数：`Symbol.toPrimitive` 返回对象会让 `String(api)` / `${api}` 立即抛出 "Cannot convert object to a primitive value"；`Symbol.iterator` 返回非迭代器会让 `for...of` / 展开语法抛错。另外每次 get 都新建一个 `async () => undefined`，方法引用不稳定，一旦有组件把 `api.xxx` 写进 `useEffect`/`useCallback` 依赖数组就会造成无限重渲染。建议 symbol 一律返回 undefined，并把兜底函数提到 Proxy 外复用。

## 183. [performance] `src/components/ChapterList.tsx:74`

```
const visible = chapters.filter((chapter) => !chapter.hidden)
  const hiddenCount = chapters.length - visible.length
  const blocks = buildBlocks(visible)
```

`visible`/`hiddenCount`/`blocks` 在每次渲染都重新计算（filter + 全量分组）。App 中 `progress={book.progress}` 随阅读滚动持续变化，加上所有回调都是内联箭头函数，侧栏每次滚动都会重跑 `buildBlocks` 并重建全部章节行；对千章级别的书（EPUB/PDF 导入常见）是明显的重复开销。建议用 `useMemo` 以 `chapters` 为依赖缓存 `visible` 与 `blocks`。

## 184. [performance] `src/components/CompareModelDialog.tsx:39`

```
}, [suggestions])
```

依赖项 `suggestions` 是数组引用。调用方 App.tsx 里 `compareModels` 是在 render 中内联计算的（`settings.provider !== 'demo' ? (...suggestedModels ?? []) : []`，且子组件默认值为 `compareModels = []`），每次父组件重渲染都会产生新引用，导致本 effect 反复触发 `bridge.listAiModels()` 的 IPC 调用并不断 `setAvailableModels` 新数组，造成无谓的重渲染。建议以内容作为依赖（或在挂载时拉取一次，用 ref 合并 suggestions）。

## 185. [performance] `src/components/KnowledgeMap.tsx:473`

```
useEffect(() => {
    setNodes((current) => {
      let changed = false
      const next = current.map((flowNode) => {
        const node = flowNode.data.node
```

hover/选中变化会使 `focusId`、`neighbours`、`dimmed`、`matches` 全部重算，本 effect 会遍历所有节点并给每个节点生成新的 `data` 对象；下面的边 effect 同理重写全部 className。节点组件 `MapNodeView` 也未做 `React.memo`，因此在几百个概念、上千条边的跨书地图上，鼠标每扫过一个节点都会触发整图重渲染，明显卡顿。建议：(1) 只对“上一次 focus 集合 + 本次 focus 集合”差量更新；(2) 或把置灰/高亮下沉为 CSS（容器 `data-focus` + 节点 `data-*` 属性选择器），保持 node/edge 对象引用不变；(3) 大图时可考虑开启 `onlyRenderVisibleElements`。

## 186. [performance] `src/components/LabDuplicateCards.tsx:69`

```
useEffect(() => {
    void load()
  }, [])
```

组件挂载时既做“恢复已保存结果”又做“立即重新扫描”，两个 effect 语义冲突（见上条）。同时每次进入该面板都会跑一遍 `findDuplicateNotes()`（主进程 O(n²) 的两两比对，最多 500 条卡片），属于不必要的重复开销；恢复出有效数据时应跳过自动扫描。

## 187. [performance] `src/components/LabMergeConcepts.tsx:54`

```
}, [hydrated, groups, names, done])
```

把 `names` 放进保存依赖意味着“每敲一个字符”都会走一次 IPC 并 `JSON.stringify` 全量 groups+names 写库；分组多时（几十个近义标签组）开销明显，还会与读取/保存形成高频抖动。建议对保存做 debounce（如 300–500ms，配合卸载时 flush），或将输入值与已保存值分离（编辑态本地 state，失焦/提交时才持久化）。

## 188. [performance] `src/components/LabPdfPage.tsx:13`

```
const pdfs = books.filter((book) => book.format === 'pdf' || book.format === 'pdf-ocr')
```

`pdfs` 在每次渲染都通过 `filter` 生成新数组引用，而它被直接用作下面同步 effect 的依赖（`}, [pdfs, bookId]`），导致**每次组件渲染都会重新执行该 effect**（键入页码、setState 都会触发）。同时另一个 effect 只依赖 `[pdfs.length]`，却闭包引用了 `pdfs`：当 PDF 集合内容变化但数量不变（删除后重新导入、换 id）时，恢复逻辑里的 `pdfs.some(...)` 校验用的是过期列表，effect 也不会重跑。项目内同类派生数据（KnowledgeMap、MergeBooksDialog）都用 `useMemo` 包裹，请保持一致。

## 189. [performance] `src/components/LabRelationGraph.tsx:415`

```
for (let tick = 0; tick < 280; tick++) simulation.tick()
```

同步阻塞主线程：一次 effect 内跑 7 × 280 = 1960 轮力导向 tick，外加 `countCrossings`（O(E²)）与 `countOverlaps`（O(N²)）各 7 次，全部在 useEffect 里一次性算完。几十上百节点的书会卡住渲染线程数秒（期间界面不可交互、滚动掉帧），且每次 `graph`/`layoutKey` 变化都重来一遍。建议按节点/边规模降低 attempt 与 tick 数，或把布局放到 Web Worker / 用 `requestIdleCallback` 分片，计算期间给出 loading 态。

## 190. [performance] `src/components/Library.tsx:110`

```
const reading = getReadingSummary()
```

`getReadingSummary()` 在渲染函数体内直接调用，不是纯读取：它内部会 `load()`（localStorage 解析）、遍历 RECENT_DAYS、`Object.entries` 全量 reduce 求月时长、再算 streak 并对所有书籍明细排序。而这里只用到 `todaySeconds`/`weekSeconds`/`currentStreak` 三个字段。由于 `query` 是本组件的 state，用户在搜索框每敲一个字符都会触发一次全量统计计算，属于明显的渲染期浪费。建议 `useMemo` 缓存（或改为订阅阅读统计变化事件），并只取需要的字段。

## 191. [performance] `src/components/Library.tsx:126`

```
}, [planVersion, books])
```

`listReadingPlans()` 的结果只依赖 `planVersion`，把 `books` 放进依赖数组后，父组件每次刷新书架（传入新的 `books` 数组引用，例如搜索/排序/导入进度更新）都会重新发起一次 IPC 请求，属于多余的跨进程调用；在书多、刷新频繁时会放大 IPC 压力并造成 `plans` 状态被反复替换。建议依赖改为 `[planVersion]`（如需与书籍增删同步，用一个明确的版本号而不是整个 `books`）。

## 192. [performance] `src/components/Library.tsx:274`

```
{books.length} {countUnit(books.length, t('本书'), t('本书一'))} · {formatWords(books.reduce((sum, book) => sum + book.totalChars, 0))} ·{' '}
            {books.reduce((sum, book) => sum + book.noteCount, 0)} {countUnit(books.reduce((sum, book) => sum + book.noteCount, 0), t('条笔记'), t('条笔记一'))}
```

`books.reduce(...)` 与 `books.length` 在渲染 JSX 里被重复计算（`noteCount` 的 reduce 甚至在一行内算了两次），且下面每个状态 chip 又各自 `books.filter(...).length` 遍历一遍列表；书多时每次渲染就是十几遍全量遍历。建议放进一个 `useMemo`（依赖 `books`）统一算出 `totalChars`/`noteCount`/各状态计数，也便于“全部”与分状态计数保持一致。

## 193. [performance] `src/components/ListenPanel.tsx:434`

```
setFullAudioBase64(combined.base64)
      setFullAudioMp3Base64(combined.mp3Base64)
```

**长章节内存驻留风险。** 导出成功后，整章 WAV base64 与 MP3 base64 同时常驻组件 state（base64 比原始二进制大约 1.33×），叠加 `parts` 中每段的 base64 和 `audioCache` 里每句的 Blob URL（只在卸载时统一 revoke），几百段的整章导出很容易瞬时占用数百 MB。建议：combine 完成后立即释放 `parts`；保存成功后清掉对应 base64（或改为按需生成，保存时才请求）；`audioCache` 增加上限（仅保留当前句前后 N 句，淘汰时同步 `URL.revokeObjectURL`）。

## 194. [performance] `src/components/MarginNoteDialog.tsx:39`

```
return () => {
      cancelled = true
    }
  }, [chapter.id, quote])
```

这里是 `marginNote` 的 AI 请求，但无论是关闭弹窗（卸载）还是依赖变化重新请求，都没有中止主进程侧的任务。`electron/ipc.ts` 的 `beginLabSignal` 使用全局唯一的 `activeLab` AbortController，因此：
- 关闭弹窗后模型请求仍会跑完，继续消耗 token（与“AI provider 成本限制”的优先级冲突）；
- 残留请求会占住 `activeLab` 槽位，用户随后在工作台发起其他任务时会把它 abort 掉（`notifyPreviousTaskCancelled`），出现来源不明的“已取消”提示。

同目录的 `LabReport.tsx`/`LabQuiz.tsx`/`LabPdfPage.tsx` 都会在 loading 态提供 `onClick={() => void bridge.cancelLab()}` 的取消入口。建议在 cleanup 中仅当请求仍在飞行时调用 `bridge.cancelLab()`，并在“正在读上下文…”旁提供显式取消按钮。

## 195. [performance] `src/components/Reader.tsx:809`

```
for (const mark of marks) {
      const range = findQuoteRange(root, mark.quote)
```

`findQuoteRange` 每次调用都会用 TreeWalker 遍历整章 DOM，并把每个非空白字符 push 进 `points` 数组、拼出 `normalized` 字符串。这里按 marks 逐条调用，复杂度是 O(marks × 章节字符数)：长章节 + 几十条标注时，每次 marks/html/滚动状态变化都会卡顿主线程（该 effect 依赖里还包含 `sentenceFocus`、`showTranslation`、`loading`、`html`）。建议把索引构建与查找拆开，一次遍历建索引后复用。

## 196. [performance] `src/components/SentenceCheck.tsx:88`

```
const rows = useMemo<SentenceRow[]>(
    () =>
      splitSentences(content).map((item) => ({
        ...item,
        match: item.heading ? null : bestEvidence(item.text, evidenceNotes),
      })),
    [content, evidenceNotes],
  )
```

这段计算是「句子数 × 卡片数」的两两比对，且 `similarity` 每次调用都重新 `normalize`（带 `\p{P}\p{S}` 的正则）并重建两个 bigram `Set`，同一张卡片的 quote/content/title 在每一句上都被重复解析。精简稿常有上百句、本章卡片几十上百张，即上万次 Set 构建 + 正则归一化，全部在渲染线程同步执行（切换“逐句核对”开关时首帧就会卡）。建议：1）用 `useMemo` 预计算每个 note 的归一化文本与 bigram（O(N)），句子侧同样只归一化一次（O(S)），比对退化为纯 Set 交集；2）比对前先做长度剪枝（bigram 尺寸差过大直接跳过）；3）句子很多时考虑分帧/`startTransition` 计算。另外 `checked`/`matched` 每次渲染都重新 filter 一遍，可一并放进 memo。

## 197. [performance] `src/components/ShareDialog.tsx:178`

```
setPreview(canvas.toDataURL('image/png'))
```

两个问题：1) 性能——`toDataURL` 是同步在主线程做 PNG 编码，deck 模板是长图（最多 12 条笔记，canvas 高度很大），产出的 base64 可达数 MB，且每次 input 变化（用户每敲一次标题/正文，防抖 80ms 后）都会重新编码并写入 state，触发整棵弹窗重渲染，输入时容易掉帧。建议改用 `canvas.toBlob()` + `URL.createObjectURL()`，并在 effect 清理里 `revokeObjectURL`；文本类输入可加大防抖或对 blob 做异步化。2) 状态一致性——渲染失败时这里只 `setError`，`preview` 仍是上一版图片，而底部「复制图片 / 保存 PNG」按钮依旧可用（`disabled={!preview || busy !== null}`），用户会把与当前编辑不一致的旧图导出出去。建议在开始重排时把 preview 标记为 stale（或清空），stale/error 时禁用导出按钮。

## 198. [performance] `src/components/StatsView.tsx:632`

```
const max = Math.max(
              1,
              ...year.months.map((month) => month.seconds),
              ...previousYear.months.map((month) => month.seconds),
            )
```

在 `year.months.map` 的循环体内每次迭代都重新遍历 24 个月来求 `max`（12 次重复计算），应像 `maxYearMonth` 一样提到循环外用 `useMemo` 计算一次。另外这里回调参数命名为 `month`，遮蔽了组件作用域里由 `getReadingMonth(offset)` 得到的 `month`，极易误读，建议改名 `item`。

## 199. [performance] `src/components/TextDiffDialog.tsx:59`

```
{lines.map((line, index) => (
```

差异正文按行全量渲染，没有任何上限或虚拟化。`before`/`after` 来自整篇成稿或章节正文（BookCompose 的 `compareDiff` 是「模型 A vs 模型 B」的长文对比），几千到几万行时会一次性创建同等数量的 DOM 节点与字符串拼接（`is-${line.kind}`），打开对话框、切换模型时主线程会明显卡顿甚至掉帧（`diffText` 的 `useMemo` 只保护了计算，保护不了渲染）。建议至少做折叠/分段渲染（例如把连续 `same` 行压缩为「N 行未变」占位，或首屏只渲染窗口内行数、滚动时增量加载），并考虑用 `React.memo` 包裹本组件，避免宿主组件（Reader/BookCompose 有大量 state）每次重渲染都重绘整份 diff。

## 200. [performance] `src/components/VersionDiffDialog.tsx:27`

```
const lines = useMemo(
    () => (other ? diffText(contentToMarkdown(other), contentToMarkdown(current)) : []),
    [current, other],
  )
```

**渲染期同步执行重量级 diff，且 memo 依赖是对象引用**：`diffText` 是 O(n×m) 的 LCS（`text-diff.ts` 允许到 4_000_000 单元格，即一次分配约 16MB 的 `Uint32Array` 并跑满双层循环），`contentToMarkdown` 也会拼接整章 Markdown，这些都在 render 阶段的 `useMemo` 里同步完成。由于依赖是 `current`/`other` 对象引用，而父组件 `ContentView` 的 `selected` 是由 `items.find(...)` 派生的，列表每次刷新都会产生新的对象引用，即使文本内容完全没变也会重跑整篇 diff，导致对话框打开时周期性长时间冻结 UI。建议：先按内容字段 memo 出两侧 Markdown 字符串，再以字符串作为 diff 依赖；对超长内容考虑延迟/分帧（如 `useDeferredValue`）计算或给出“计算中”提示。

## 201. [performance] `src/components/XhsCarouselDialog.tsx:155`

```
renderXhsPage(canvas, plan, pageIndex, theme)
          urls.push(canvas.toDataURL('image/png'))
```

每页都转成整页尺寸（1080×1440）的 PNG dataURL 常驻内存，`previews` 几十页可达数十 MB base64 字符串；同时下方 `xhs-thumbs` 缩略图又把这些全尺寸 dataURL 再塞进一批 `<img>`，浏览器要重复解码同一张高清图，切换主题/重新排版时旧数组不会主动释放。建议：缩略图单独渲染低分辨率画布（或 `canvas.toBlob` + `URL.createObjectURL` 并在重建/卸载时 `revokeObjectURL`），大图只在当前页按需生成，其余页保留可重绘的 plan 索引即可。

## 202. [performance] `src/stories/ShareCardPreview.tsx:37`

```
}, [input])
```

副作用只依赖 `input`（对象引用）。调用方（story args / 父组件）几乎每次都传入新的对象字面量，effect 会随每次 render 重跑，进而每次都执行两次 1080×1440 的全量 canvas 绘制，属于不必要的重复栅格化开销。建议把依赖收敛到真正影响绘制的字段，或让调用方保证引用稳定。

## 203. [test] `src/stories/ErrorBoundary.stories.tsx:23`

```
children: <Boom />,
  },
}
```

本文件只导出了一个「必然崩溃」的 story,覆盖面不足且不可回归验证:1) 没有 story 验证 `error === null` 时子树被原样透传(即 `render()` 里 `if (!error) return this.props.children` 这条主路径),而这正是「兜底页不会误吞正常内容」的关键契约;2) `Boom` 无条件抛错,而 `ErrorBoundary` 只能靠 `window.location.reload()` 恢复,重载后 iframe 立刻再次抛错,所以「重新加载」按钮在本 story 里永远观察不到恢复效果,崩溃页一旦展示就无法回到正常态。建议补一个透传 story,并考虑用固定 key 重挂载的方式演示错误→恢复的完整流程。

## 204. [test] `src/stories/Reader.stories.tsx:65`

```
positionTarget: null,
    onCreateBookmark: noop,
```

meta.args 只覆盖了 ReaderProps 的必填项，所有可选 props（`pdfBookId`、`chapterIndex`/`chapterTotal`/`onPrevChapter`/`onNextChapter`、`onAdjustStyle`、`focusMode`/`onToggleFocus`、`onSaveSummary`、`onNotify`）在全部 4 个 Story 中均未传入，导致字号加减按钮、章节切换/页码、PDF 原文入口、专注模式、阅读小结与复制/保存 toast 分支在 Storybook 里永远不会渲染；同样 `hasTranslation`/`showTranslation`/`translatedHtml`、`bookTranslationRunning`/`bookTranslationProgress` 也始终为 false/null，译文对照与全书翻译进度态没有任何可视化验证。建议补充这几个关键状态 Story（可考虑加一个 `withInteractions` 的 play 断言）。

## 205. [test] `src/stories/ShareDialog.stories.tsx:70`

```
export const Deck: Story = {
  name: '长图摘录集',
  args: {
    notes: shareDeckNotes,
    initialTemplate: 'deck',
  },
}
```

组件的 `ShareTemplate` 实际支持 6 种模板（含 `badge`/里程碑，见 ShareDialog 的 TEMPLATE_OPTIONS 与 TEMPLATE_HINT），但本文件只覆盖 5 种，`badge` 无任何 story；同时缺少「note / book / notes 全部为空」的兜底场景 —— 该场景下组件会 fallback 到 `'book'` 模板并把 title/source 渲染为空串，预览看上去像白屏，很容易被当成 bug。此外文档描述承诺“复制 / 保存按钮可点击”，但没有任何 `play`（`expect`/`userEvent`）来验证关闭按钮、模板切换等关键交互，Storyshots / 视觉回归也无法覆盖。建议补充 `Badge: Story` 与 `EmptyState: Story`，并为 QuoteNote 增加一个点击复制后断言 notice 文案的 play 函数。

## 206. [test] `src/stories/fixtures.ts:33`

```
chars: 1860,
  hidden: false,
  kind: 'content',
  reason: null,
  classifiedBy: null,
  partTitle: '第二部 看见自己',
  partIndex: 1,
  isPart: false,
  bookId: 'book-thinread-demo',
  html: articleHtml,
  text: articleHtml.replace(/<[^>]+>/g, '\n').replace(/\n{2,}/g, '\n\n').trim(),
```

`text` 与 `chars` 存在两处数据不一致：1）`articleHtml` 带 2~4 空格的缩进，`replace(/<[^>]+>/g, '\n')` 只把标签换成换行，缩进空格全部残留在 `text` 里，导致依赖 `text` 的故事（搜索高亮、字数统计、XHS/分享卡片取纯文本）拿到含杂空白的内容；2）`chars: 1860` 是手写值，而样章正文实际约 450 字，相差 4 倍，任何按 `chars` 计算阅读时长/进度的展示都会与可见文本自相矛盾。建议由同一份纯文本派生两个字段，避免手工漂移。

## 207. [other] `src/components/CodeBlock.tsx:37`

```
void highlightCode(source, language).then((result) => {
      if (!cancelled) setHighlighted(result.html)
    })
```

**异步错误处理缺失**：`highlightCode` 内部 `loadHighlighter()` 走的是动态 `import('highlight.js/...')`，分片加载失败（离线、构建产物缺失、渲染进程 chunk 出错）时返回的 Promise 会 reject。这里只挂了 `.then`，`void` 之后没有任何 `.catch`，会产生 unhandledrejection（可能被全局错误上报/ErrorBoundary 捕获成噪音日志）。同项目的 `enhance-code-blocks.ts` 复制路径就写了 `.catch(() => undefined)`，风格不一致。建议补 catch，让降级到纯文本渲染这条路径明确且可观测。

## 208. [other] `src/components/DeepParseOverlay.tsx:17`

```
if (progress.total && progress.total > 0) {
      return `${t('正在分析版面')} ${progress.done ?? 0} / ${progress.total} ${t('页')}`
    }
```

这里是把整句文案拆成多个片段再用拼接/插值组装（`t('正在分析版面')` + 数字 + `t('页')`），对本项目 zh→en 的“整句 key 查表”方案有两个隐患：1) 语序无法在英文（或后续新增语言）中调整，数字与单位位置被写死；2) 同一段拼接逻辑在 `src/components/ImportDialog.tsx:432` 已经复制了一份（`${t('正在视觉解析')} … ${t('页')}`），两处很容易不同步。建议把进度文案下沉为共享 helper（如 `src/lib/doclingLabel.ts` 的 `pagesLabel(prefix, done, total)`），或使用带占位符的完整句子 key（`t('正在分析版面 {done} / {total} 页')`）并做参数替换。

## 209. [other] `src/components/DeepParseOverlay.tsx:75`

```
<div className={`deep-parse-bar${percent === null ? ' is-indeterminate' : ''}`}>
```

无障碍/健壮性问题：
- 进度条只有 `div/span`，没有 `role="progressbar"` 与 `aria-valuemin/max/now`（不确定态时 `aria-valuenow` 应省略），读屏用户完全听不到进度；
- `phaseLabel` 与 `elapsedLabel` 会在任务运行中静默变化，缺少 `aria-live="polite"`，且 `title` 直接来自文件名过长时也没有 `aria-label`/截断处理；
- 作为 `aria-modal="true"` 的阻塞式对话框，未做初始焦点（`ref` + `focus()`）、焦点陷阱和 Escape 处理，键盘用户可能被留在遮罩内无法操作。

## 210. [other] `src/components/ErrorBoundary.tsx:80`

```
<p className="field-hint">
            {t('重新加载后仍然打不开的话，把「设置 → 导出诊断包」生成的 zip 发给开发者，里面有本机日志。')}
          </p>
```

文案指引用户去「设置 → 导出诊断包」，但一旦进入崩溃页，`this.props.children` 已不再渲染，设置入口整棵子树都不存在；如果崩溃发生在启动阶段（lazy chunk 加载失败、根组件渲染抛错），用户反复重载也只会回到这个页面，永远无法导出诊断包。而 `bridge.exportDiagnostics()` 已经在 ReadingApi 中提供（shared/types.ts:1912），建议在本页直接提供一键导出按钮（同样需要 try/catch 兜住 bridge 不可用的情况），避免诊断路径成为死胡同。

## 211. [other] `src/components/FeynmanPanel.tsx:70`

```
const timer = window.setTimeout(() => {
      const content = JSON.stringify({ explanation, result })
```

**空内容也会落库**：只要 `hydrated` 为 true 且该章节还没有 artifact，即使用户一个字都没写，350ms 后也会 `saveLabArtifact` 一条 `{"explanation":"","result":null}` 的记录，浏览过的每一章都会在内容库里堆积空条目（并且后续 `getLabArtifact` 会优先读到这些空壳）。应加脏值判断后再持久化。

## 212. [other] `src/components/FeynmanPanel.tsx:86`

```
void task.catch(() => undefined)
```

**保存失败被静默吞掉**：自动保存是用户唯一的持久化路径，这里 `catch(() => undefined)` 让写库失败完全无感知（磁盘满、IPC 异常、主进程重启等），用户会以为已经保存了。建议失败时 `setError(...)` 或置一个「未保存」标记提示重试。

## 213. [other] `src/components/FeynmanPanel.tsx:266`

```
void bridge.copyText(text).then(() => {
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1600)
                })
```

**异步未做错误处理 + 定时器未清理**：`bridge.copyText` 失败时这里没有任何 catch，会产生 unhandled rejection 且用户只看到按钮毫无反应；同时 `setCopied(false)` 的定时器没有随组件卸载清理，切章/卸载后仍会触发 setState。建议用 ref 持有定时器并在 cleanup 中 `clearTimeout`，加上 catch 后用 `setError` 提示。

## 214. [other] `src/components/KnowledgeMap.tsx:633`

```
area.select()
        document.execCommand('copy')
        area.remove()
      }
      setMapNotice(t('Mermaid 已复制'))
```

降级复制路径存在问题：`document.execCommand('copy')` 的返回值被忽略（该 API 已废弃，在 Electron 中也可能返回 false），随后仍无条件提示“Mermaid 已复制”，用户会以为复制成功而实际内容为空。建议检查 `execCommand` 返回值，失败时提示错误并复用 `setError`/notice 文案，避免虚假成功反馈。

## 215. [other] `src/components/LabChat.tsx:21`

```
const SUGGESTIONS: Partial<Record<LabToolId, string[]>> = {
  'library-research': [t('我读过的书里，关于习惯有哪些不同看法？'), t('哪些书对「意志力」的解释互相矛盾？')],
```

两个问题：1) 这些建议语在模块顶层调用 `t()`，求值发生在 import 时，之后 `setLocale` 切换语言不会重新计算，界面会残留旧语言的文案（i18n 应在渲染期取值）；2) 数组元素已经被 `t()` 转换过一次，渲染时 `t(suggestion)` 又转换一次，属于双重翻译，语义混乱且后续维护容易踩坑。建议常量只存中文原文 key，渲染处统一 `t(suggestion)`。

## 216. [other] `src/components/LabChat.tsx:70`

```
if (detail.tool === tool && detail.scope === scope) setRefreshTick((value) => value + 1)
```

`onContentCurrent` 在流式回答进行中也会触发 reload，而 reload effect 第一行就是 `setTurns([])`：用户在等待答案时，只要外部（ContentView 的“查看当前”动作等）对同一 tool+scope 发一次事件，可见对话会被清空，随后异步 load 回来的是**不含本轮问答**的旧记录，再叠加 `ask` 返回时的 `setTurns(finalTurns)` 写回，用户可能看到错乱的会话顺序。建议 `busy` 期间跳过刷新（或延后到请求结束）。

## 217. [other] `src/components/LabChat.tsx:96`

```
void task.catch(() => undefined)
```

保存失败被完全吞掉：`artifactId` 为 null 且 `saveLabArtifact` 抛错时，`setArtifactId` 不会被赋值，用户界面上看起来“对话已记录”，实际整段会话没有落库（本地优先应用里这属于静默丢数据）。建议至少 `setError(t('保存对话失败'))` 让状态可见，必要时允许重试。

## 218. [other] `src/components/LabChat.tsx:190`

```
useEffect(() => {
    return () => {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    }
  }, [])
```

卸载时只停了语音，没有取消仍在进行的 `labChatStream`：路由切走/关闭面板后远端请求继续跑完并计费（AI 成本与并发限额是本项目关注点），且回调仍会写已卸载组件的 state。建议在此 cleanup 中一并 `void bridge.cancelLab()`（或按 sessionRef 判断仅在有在途请求时取消）。

## 219. [other] `src/components/LabChat.tsx:218`

```
{turns.map((turn, index) => (
          <div key={index} className={`lab-chat-turn ${turn.role}`}>
```

以数组下标作为 key，并且把 `speaking` 也存成下标：`regenerateLast` 会截断/替换尾部 turns，下标语义随之漂移，可能朗读到另一条消息、或“停止朗读”按钮停不掉当前 utterance；同时 Markdown 子树被复用时会残留上一条的渲染状态。建议给每条 Turn 分配稳定 id（加载/生成时补 `crypto.randomUUID()`）作为 key，`speaking` 存 id。

## 220. [other] `src/components/MergeBooksDialog.tsx:112`

```
<button type="button" className="primary-button" onClick={() => void merge()} disabled={busy || chosen.length < 2}>
```

这是一个不可逆的破坏性操作（其余选中书的章节/笔记被移走、书架条目删除、磁盘目录被 `fs.rm` 递归删除），但当前点击“合并书籍”即立即执行，仅有一行灰色提示文案，缺少二次确认。考虑到项目把“本地数据丢失/损坏”列为最高优先级，建议在渲染层加一道明确确认：例如按钮文案在首次点击后变为“确认合并 N 本书并移除其余 N-1 本”，或要求勾选“我已知晓其余书籍将从书架移除”后才启用按钮。

## 221. [other] `src/components/Reader.tsx:1256`

```
void bridge.copyText(`${chapter.title}\n\n${chapter.text}`).then(() => {
                            setFullCopied(true)
                            window.setTimeout(() => setFullCopied(false), 1600)
                          })
```

`copyText` 返回 Promise（shared/types.ts: `copyText(text: string): Promise<void>`），剪贴板写入在 Electron 里可能因权限/焦点问题 reject。这里 `void ...then()` 没有 `.catch`，会产生 unhandled rejection 并且用户点了菜单却没有任何反馈。下面“复制深链”那处（`void bridge.copyText('thinread://...')`）同样没有 catch，建议统一补上错误提示。

## 222. [maintainability] `src/components/AppLockScreen.tsx:42`

```
setError(`${t('尝试次数过多，请')} ${COOLDOWN_SECONDS} ${t('秒后再试。')}`)
```

**i18n 文案被拆成句子碎片,英文下无法正确翻译**

`t('尝试次数过多，请')`、`t('秒后再试。')` 这类半句 key 一方面在 EN 词典里几乎不可能命中(会以中文原样回退),另一方面英文语序(如 “Too many attempts. Please try again in 10 seconds.”)无法靠拼接还原。建议整句作为 key,用占位符函数替换(例如 `t('尝试次数过多，请 {seconds} 秒后再试。', { seconds: COOLDOWN_SECONDS })`),并确认 `hasTranslation` 覆盖该条。

## 223. [maintainability] `src/components/AppLockScreen.tsx:44`

```
setError(`${t('密码不对，请再试一次。')}${MAX_ATTEMPTS - next <= 2 ? ` ${t('还可以尝试')} ${MAX_ATTEMPTS - next} ${t('次尝试。')}` : ''}`)
```

**剩余次数提示同样存在碎片化翻译与英文单复数问题**

1) `t('还可以尝试')` + 数字 + `t('次尝试。')` 是重复的句子碎片拼接模式,和上一条一样无法在 EN 词典中命中。
2) 数字为 1 时英文会得到 “1 more attempts.” 的单复数错误,项目里已有 `countUnit(count, many, one)` 专门处理这种情况,此处未使用。
3) 与 `MAX_ATTEMPTS - next <= 2` 这个阈值相关的“魔法数”也建议抽成常量(如 `WARN_REMAINING_ATTEMPTS = 2`)并加注释说明业务含义。

## 224. [maintainability] `src/components/BookCompose.tsx:134`

```
const mergeBatches = Math.max(1, Math.ceil(sourceChars / 7000) + 1)
```

与主进程合并逻辑强相关的业务常量被硬编码在组件里：批次大小 `7000`、精炼版目标比例 `0.55`、完整版 `0.82`、快照错误有效期 `10 * 60 * 1000`、历史版本条数 `40`。这些数字只是展示用的估算，一旦 electron 侧分块策略调整，界面预估就会与真实请求数/目标字数严重偏离，且无法统一调参。建议抽到 `src/lib/book-compose.ts`（例如 `COMPOSE_BATCH_CHARS`、`TARGET_RATIO`）并与主进程共用同一份常量。

## 225. [maintainability] `src/components/BookCompose.tsx:546`

```
async function restoreSelectedVersion(): Promise<void> {
    if (!result || !selectedIsHistorical) return
```

重复代码：`restoreSelectedVersion` 与 `saveArticle` 的函数体几乎完全相同（同样的 `setBusyAction('save')` → 组装 `{...result, markdown: article, outputChars: article.length}` → `bridge.saveLabArtifact` 入参 → `loadCompose()` → catch/finally），只有提示文案与是否 `setResult/setDirty` 有别；同时 `err instanceof Error ? err.message : String(err)` 在本文件重复出现 8 次。建议抽两个小工具：`const toMessage = (err: unknown) => ...` 与 `persistDraft(next, notice)`，减少后续改一处漏一处的风险。

## 226. [maintainability] `src/components/BookTrashDialog.tsx:19`

```
return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
```

**硬编码 `'zh-CN'` + 跨文件重复代码**（中）

1. 本应用已支持中英双语（src/lib/i18n.ts 有 `getLocale`/`setLocale` 与 en.json），但日期格式化写死 `'zh-CN'`，切到英文界面后时间仍按中文习惯输出，属于业务相关的硬编码值。
2. 这段 `deletedLabel` 与 ChapterTrashDialog.tsx:15、NoteTrashDialog.tsx:29 完全重复（WebDavPanel.tsx:11 也是同类逻辑），后续修改 locale/格式需要改 4 处。

建议抽取到 src/lib（如 `formatTrashDate`），并按当前 locale 取 `zh-CN`/`en-US`。

## 227. [maintainability] `src/components/ChapterTrashDialog.tsx:18`

```
return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
```

这里硬编码了 `'zh-CN'`，与项目支持 zh/en 双语（`src/lib/i18n.ts` 的 `getLocale()`）不一致：英文环境下日期仍按中文习惯格式化。同时本组件是唯一没有调用 `useLocale()` 的对话框（`NoteTrashDialog`、`BookTrashDialog` 等同类组件都会调用），因此切换语言时已打开的对话框不会重渲染，`t()` 与日期格式都会停留在旧语言。另外该 `deletedLabel` 与 `BookTrashDialog.tsx`、`NoteTrashDialog.tsx` 中的同名实现完全重复，建议抽到 `src/lib` 复用。

## 228. [maintainability] `src/components/FormatPanel.tsx:238`

```
<div className="style-row">
          <span className="style-label">{t('字号')}</span>
          <input
            type="range"
            min={15}
            max={22}
            step={0.5}
            value={draft.fontSize}
```

**硬编码 + 重复代码**：这里 6 个 `style-row` 滑杆结构几乎完全相同，且 `min/max/step`（15/22、1.5/2.4、0/2、300/600、0.4/1.8、560/960）作为业务取值散落在 JSX 里，改动一处容易漏改其余；`onPointerUp/onKeyUp/onBlur` 三处 flush 也重复了 6 遍。建议提取配置并 map 渲染，边界值集中定义（或放入 `shared/types.ts` 旁的常量模块）：
```ts
const STYLE_SLIDERS = [
  { key: 'fontSize', label: '字号', min: 15, max: 22, step: 0.5, format: (v: number) => `${v}px` },
  // ...
] as const
```
这样也便于后续按书/按主题做取值范围校验。

## 229. [maintainability] `src/components/GenerationPreflight.tsx:41`

```
const inputTokens = Math.ceil(chars * 1.35 + 1_800 + images * 900)
  const outputTokens = Math.ceil(Math.max(1, chars) * 0.6)
```

这里四个魔法数字（1.35 字符→token 折算率、1_800 固定 prompt 开销、900 单图 token、0.6 输出比例）没有任何注释说明来源，也没有和实际发请求的 prompt 构建逻辑对齐：`electron/ai/notes.ts` 的 `cardRange(chars, mode)` 表明输出长度是随 `mode` 变化的，而此处估算完全忽略 `mode`，快速档与精读档显示同样的预计输出，估算会明显偏离真实用量。另外该公式与 `electron/ai/usage.ts`、`XhsCarouselDialog.tsx` 中的成本计算重复。建议抽成带注释的命名常量（或 shared 层的估算函数），并把 mode 纳入估算。

## 230. [maintainability] `src/components/Icon.tsx:21`

```
<svg className="od-icon-inline" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={direction === 'left' ? 'M9.8 4 6 8l3.8 4' : 'M6.2 4 10 8l-3.8 4'}
```

**重复代码（可维护性）**：两个组件的 `<svg>` 包裹层属性（`className="od-icon-inline"`、`width/height`、`viewBox="0 0 16 16"`、`fill="none"`、`aria-hidden="true"`）完全重复，且类名字符串以硬编码形式出现两次（CSS 中定义在 `src/styles/260-late-polish.css` 的 `.od-icon-inline`）。一旦图标栅格从 16 改为 20、或类名重命名，很容易只改一处导致图标尺寸/样式静默错位。

建议抽出共享常量或基座组件，例如：
```tsx
const ICON_VIEWBOX = '0 0 16 16'
const ICON_CLASS = 'od-icon-inline'

function IconSvg({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg className={ICON_CLASS} width={size} height={size} viewBox={ICON_VIEWBOX} fill="none" aria-hidden="true">
      {children}
    </svg>
  )
}
```
之后 `SparkleIcon` / `ChevronIcon` 只负责各自的 path 数据。

## 231. [maintainability] `src/components/LabQuiz.tsx:172`

```
try {
                const parsed = JSON.parse(artifact.content) as {
                  quiz?: LabQuizData
                  answers?: Record<number, string>
                  checks?: Record<number, LabAnswerCheck>
                  revealed?: number[]
                }
                if (!parsed.quiz) return
```

**重复代码 + 未校验**：这段 artifact 解析与加载 effect 里的逻辑（`quiz/answers/checks/revealed` 四字段 + try/catch）几乎完全重复，options 里还有第三处局部解析。建议抽成 `function parseQuizArtifact(content: string): { quiz?: LabQuizData; answers?: ... } | null` 与 `applyArtifact(artifact)` 复用，同时顺手补上 `Array.isArray(quiz.questions)` 校验，避免两处规则长期漂移。

## 232. [maintainability] `src/components/LabReport.tsx:96`

```
message: `${t('本次会读取当前书/章节/笔记，发起 1 次模型请求；长书输入的上下文可能有 1–2.4 万字符，输出通常更长，可能持续一两分钟')}${costHint}。${t('实际费用以你设置的价格为准；继续？')}`,
```

硬编码 + i18n 不一致：这段确认文案是文件里唯一没有走 `t()` 的用户可见中文（前后片段都用 `t('...')`），切到英文 locale 后会变成中英混杂，且“1–2.4 万字符”“一两分钟”这类业务口径无法随语言/模型变更维护。建议整句抽成 i18n key，字符区间等描述放进词条模板。

## 233. [maintainability] `src/components/LabView.tsx:218`

```
const sourceLabel = item.chapter
                ? `${chapters.find((chapter) => chapter.id === chapterId)?.title ?? ''}${item.id === 'margin-note' && paneQuestion.trim() ? ` · ${paneQuestion.trim().slice(0, 24)}` : ''}`
                : item.books === 'multi'
                  ? `${selectedBooks.length > 0 ? selectedBooks.join('、') : t('全库')}${paneQuestion.trim() ? ` · ${paneQuestion.trim().slic
```

**代码质量：四层嵌套三元 + 含不可达分支，可读性与正确性都受影响。**

1. 规范明确禁止嵌套三元：这里是 `item.chapter ? … : item.books === 'multi' ? … : item.books === 'single' ? … : …`，四层嵌套，维护时极易改错。
2. **死代码**：`item.id === 'view-timeline' || item.id === 'margin-note'` 中的 `margin-note` 永不可达 —— `LAB_TOOLS` 里 `margin-note` 的 `books: 'single'`，会先被上一分支 `item.books === 'single'` 命中。
3. 硬编码业务 id（`'margin-note'`/`'view-timeline'`/`'author-roundtable'`）散落在渲染逻辑里，工具行为本应由 `LAB_TOOLS` 元数据驱动，新增工具时这里必须同步改，容易漏。
4. 同一 pane 内重复做 `chapters.find(...)`（下面 `LabQuiz` 又 find 了一次），可提到 map 顶部复用。

建议抽成独立函数：
```tsx
function buildSourceLabel(item: LabTool, chapterTitle: string, selectedBooks: string[], q: string): string {
  const suffix = q.trim() ? ` · ${q.trim().slice(0, 24)}` : ''
  if (item.chapter) return `${chapterTitle}${suffix}`
  if (item.books === 'multi') return `${selectedBooks.length > 0 ? selectedBooks.join('、') : t('全库')}${suffix}`
  if (item.books === 'single') return books.find((b) => b.id === bookId)?.title ?? ''
  if (item.question) return q.trim().slice(0, 32)
  return t('全库')
}
```

## 234. [maintainability] `src/components/LabView.tsx:257`

```
chapterTitle={chapters.find((item) => item.id === chapterId)?.title ?? ''}
```

**变量遮蔽（易引入 Bug）：内层箭头函数参数 `item` 遮蔽了外层表示工具的 `item`。**

外层 `const item = labTool(id) ?? tool` 是 `LabTool`，这里 `chapters.find((item) => item.id === chapterId)` 的 `item` 却是 `ChapterMeta`。当前逻辑恰好正确，但后续任何人在这两行之间引用 `item`（例如想传 `item.id` 作为工具 id）都会拿到章节对象，产生静默错误。请重命名为 `chapter`。另外本处 `<LabQuiz>` 各行的缩进与周围 JSX 层级不一致（少缩进 2 空格），建议一并整理。
```tsx
chapterTitle={chapters.find((chapter) => chapter.id === chapterId)?.title ?? ''}
```

## 235. [maintainability] `src/components/ListenPanel.tsx:87`

```
const [voiceA, setVoiceA] = useState('longanhuan_v3.1')
  const [voiceB, setVoiceB] = useState('xunanchuan_v3.1')
```

**硬编码 / 常量漂移风险。** 默认音色 ID 在本文件出现 4 次（此处 state 初值 + `aName`/`bName` 兜底），`'qwen-audio-3.1-tts-flash'` 与 `'reading-notes-tts-prefetch'` 也直接写在组件里，而同一份默认值在 `electron/settings.ts:61` 已定义，未来改模型或音色时很容易只改一处。建议集中导出常量（如 `DEFAULT_TTS_MODEL`、`DEFAULT_VOICE_A/B`、`TTS_PREFETCH_STORAGE_KEY`），localStorage key 也统一加前缀常量，与 `RESUME_PREFIX` 保持同一管理方式。

## 236. [maintainability] `src/components/NoteCard.tsx:49`

```
function colorHex(color: NonNullable<Note['color']>): string {
  return color === 'red' ? '#d65345' : color === 'yellow' ? '#d8a53a' : color === 'green' ? '#4f8a63' : '#4f7fa8'
}

function colorLabel(color: NonNullable<Note['color']>): string {
  return color === 'red' ? t('红') : color === 'yellow' ? t('黄') : color === 'green' ? t('绿') : t('蓝')
}
```

同一组颜色值在本文件里硬编码了 4 次（`colorHex`、色点的内联 style、两处取色器数组），且 `colorHex`/`colorLabel` 都用了多级链式三元，违反“不允许嵌套三元”的约定，后续加一个颜色要改 4 处。建议集中成一张表：
```ts
const NOTE_COLORS: ReadonlyArray<{ value: NonNullable<Note['color']>; hex: string; label: string }> = [
  { value: 'red', hex: '#d65345', label: '红' },
  { value: 'yellow', hex: '#d8a53a', label: '黄' },
  { value: 'green', hex: '#4f8a63', label: '绿' },
  { value: 'blue', hex: '#4f7fa8', label: '蓝' },
]
function colorHex(color: NonNullable<Note['color']>): string {
  return NOTE_COLORS.find((item) => item.value === color)?.hex ?? NOTE_COLORS[3].hex
}
function colorLabel(color: NonNullable<Note['color']>): string {
  return t(NOTE_COLORS.find((item) => item.value === color)?.label ?? NOTE_COLORS[3].label)
}
```
取色器直接 `NOTE_COLORS.map(...)`，色点用 `colorHex(note.color)`。

## 237. [maintainability] `src/components/NotesLibrary.tsx:163`

```
else if (next.size < 12) next.add(id)
```

魔法数字 `12`（多选上限）在此处出现 3 次（配合下面的 `slice(0, 12)`、按钮文案 `selected.size/12`、提示文案）。一旦后端 `LibraryFilter.ids` 上限或产品规则调整，很容易漏改其中一处导致 UI 与逻辑不一致；文案里的「12」也会与实际限制脱节。建议与 `PAGE_SIZE` 一起提为常量，并在文案中插值。

## 238. [maintainability] `src/components/ReaderSelectionToolbar.tsx:40`

```
<div className="selection-toolbar" role="toolbar" aria-label={t('选中文本操作')} style={{ left: x, top: y }}>
```

9 个按钮是高度重复的“onClick → 执行动作 → close”模板，新增/调整动作时必须改多处，也正是上面 close 语义不一致问题的根因。建议抽成动作配置数组再 `map` 渲染（含 label / title / run / 条件显示），同时便于补 `key`：
```tsx
type Action = { label: string; title?: string; run: () => void }[]
const actions: Action = [
  { label: t('高亮'), run: () => onCreateMark('highlight', selection) },
  ...
]
```
（`run` 内统一先执行动作再 `close()`。）

## 239. [maintainability] `src/components/SettingsDialog.tsx:275`

```
changeProvider('ollama')
        setBaseUrl('http://127.0.0.1:11434/v1')
```

硬编码且与 `PROVIDER_PRESETS` 冲突：预设里 ollama/lmstudio 的 baseUrl 是 `http://localhost:11434/v1`、`http://localhost:1234/v1`（shared/types.ts），而这里写死成 `127.0.0.1` 版本，两处一旦漂移就会出现“检测本机模型后连不上”的问题（localhost 解析到 ::1 时更明显）。另外 `https://github.com/qweijiaq/ThinRead/releases` 与 TTS 的 `https://dashscope.aliyuncs.com/api/v1` 也直接内联在组件里。建议统一取预设值或抽到 shared 常量。

## 240. [maintainability] `src/components/SettingsDialog.tsx:387`

```
const result = await window.api.mergeSyncSnapshot(name, syncPassphrase.trim() || undefined)
```

这里绕过了 `src/lib/bridge.ts` 这一渲染层访问主进程的唯一入口，直接使用 `window.api`，与本文件其余全部 IPC 调用（`bridge.pullSyncSnapshot`、`bridge.getSyncStatus` 等）不一致；`ReadingApi` 已声明 `mergeSyncSnapshot`，一旦替换 bridge 实现（Web/托管版、Storybook mock）该调用会静默失效。

## 241. [maintainability] `src/components/ShareDialog.tsx:69`

```
const [template, setTemplate] = useState<ShareTemplate>(
    initialTemplate ?? (note ? preferredTemplate(note) : (notes?.length ?? 0) > 1 ? 'deck' : 'book'),
  )
```

两处问题：1) 这里嵌套三元（`initialTemplate ?? (note ? ... : ... > 1 ? 'deck' : 'book')`）违反「不允许嵌套三元」的规范，可读性差；2) 这段推导与下面 reset useEffect 里的那行完全重复（title/body/quote/source 同样在 useState 与 useEffect 各写一遍），属于典型的重复代码，任一处改动很容易漏掉另一处。建议抽成纯函数 `defaultTemplate({ note, book, notes, initialTemplate })` 和 `initialDraft(...)`，两处共用；并把 useState 改为惰性初始化 `useState(() => defaultTemplate(...))`，避免每次渲染都重算。

## 242. [maintainability] `src/components/ShareDialog.tsx:130`

```
localStorage.setItem('reading-notes-share-theme', theme)
      localStorage.setItem('reading-notes-share-ratio', ratio)
      localStorage.setItem('reading-notes-share-brand', brand)
```

localStorage key 以字面量重复出现三处（`'reading-notes-share-theme'` 在 readPreference 与此处、`'reading-notes-share-ratio'`、`'reading-notes-share-brand'` 各两份），一旦拼写不一致就会静默失效（读到一个 key、写到另一个 key），且没有任何类型/常量保护。建议抽成 `const STORAGE_KEYS = { theme: 'reading-notes-share-theme', ratio: ..., brand: ... } as const` 并共用；同理 `['paper','ink','sage']` 允许值也应导出为常量，而不是与 `ShareTheme` 类型并行维护。另：下面 `readPreference<'portrait' | 'square'>` 手写联合类型，已 import 的 `ShareRatio` 应直接使用。

## 243. [maintainability] `src/components/ShareDialog.tsx:351`

```
{template === 'deck' ? (
              <>
                <label className="share-field">
                  {t('摘录集标题')}
```

四个分支的模板字段表单用嵌套三元串联（`template === 'deck' ? ... : template === 'book' ? ... : template === 'quote' ? ... : ...`），违反「不允许嵌套三元」，且每新增一个模板都要改这条链；建议抽成 `renderTemplateFields()`（按模板 switch 提前 return）或 `Record<ShareTemplate, () => JSX.Element>` 映射。顺带：下面 book 分支与默认分支的 body `onChange`（`setBody(...)` + `setPoints(null)`）逻辑重复且缩进错乱（缩进跳回 18 列），应提取成 `onBodyChange` 复用并统一缩进。

## 244. [maintainability] `src/components/StatsView.tsx:190`

```
;[7, 30, 100].forEach((value, index) => {
```

徽章图片把里程碑写死为 `[7, 30, 100]`，与页面渲染使用的 `STREAK_MILESTONES`（从 lib 导入）形成两份真值；且 `y = 320 + index * 230` 的版面也是按恰好 3 项算的，未来 lib 增加/减少里程碑时，页面会更新但导出图会静默不一致甚至溢出画布。建议直接 `STREAK_MILESTONES.forEach(...)`，并按 `STREAK_MILESTONES.length` 计算纵向间距。

## 245. [maintainability] `src/components/TaskCenter.tsx:110`

```
onClick={() => tasks.filter((task) => task.status !== 'running' && task.status !== 'paused').forEach((task) => onDismiss(task.id))}
```

**“已结束”判定存在两套互相矛盾的逻辑**

上方 `finished` 用白名单 `done | error | cancelled` 统计，而“清除已结束”按钮用黑名单 `status !== 'running' && status !== 'paused'` 挑选任务。二者语义等价只是巧合：`BackgroundTask['status']` 一旦新增状态（例如 `pending`），按钮会把未结束的任务一并 dismiss（还会连带触发父组件的 `bridge.dismissAiJob`），属于潜在的数据/状态误删。同时把过滤 + 批量副作用写在 JSX 内联回调里可读性差、难以测试。

建议复用同一份判定（提取 `isFinished(status)` 或直接用已算好的 `finished` 列表），并把处理逻辑提取成命名函数。

## 246. [maintainability] `src/components/TopBar.tsx:94`

```
{book || notesActive || mapActive || labActive || composeActive || contentActive ? (
```

**可维护性（重复条件）**：`book && !notesActive && !mapActive && !labActive && !composeActive && !contentActive` 这段「当前处于本书阅读视图」的判断在本组件内重复出现（外层 `book || notesActive || ...` 也是同一组布尔的取反），而 `!coreMode` 又重复判断了三次；后续新增一个视图（例如 stats/weekly）很容易漏改其中一处导致顶栏状态不一致。建议抽成语义化变量复用。

## 247. [maintainability] `src/components/WebDavPanel.tsx:64`

```
setRemoteNew(Boolean(items[0]?.createdAt && items[0].createdAt > (next.lastPullAt || next.lastPushAt || '')))
```

`remoteNew` 的推导逻辑（取 `items[0]?.createdAt` 与 `next.lastPullAt || next.lastPushAt || ''` 做字符串比较）在 useEffect 与 `saveAndTest` 中重复了一遍，且依赖 ISO 字符串的字典序比较——一旦 `lastPullAt/lastPushAt` 的时间戳格式或时区与 `createdAtFromName()` 还原出的格式不一致（如带/不带毫秒、带偏移量），比较结果会静默出错，直接影响「远端有更新」这一关键提示的准确性。

建议：抽成 `function computeRemoteNew(createdAt: string | undefined, cfg: { lastPullAt?: string; lastPushAt?: string }): boolean`，内部用 `Date.parse` 归一化后比较数值，两处复用。

## 248. [maintainability] `src/components/XhsCarouselDialog.tsx:218`

```
const chapterChars = Math.min(
      36_000,
      scopeChapters.reduce((sum, chapter) => sum + Math.min(10_000, chapter.chars), 0),
    )
```

这里把主进程 `electron/ai/xhs-coverage.ts` 的 `MAX_CHAPTER_CHARS = 10_000` / `MAX_TOTAL_CHARS = 36_000` 以及 `0.7` token 系数、`2_000` 输出预算、`12_000` 卡片上限硬编码复制了一份（且与提示文案里的「每章前 1 万字符、全书最多 3.6 万字符」重复三处）。后端一旦调整截断策略，这里的费用与规模预估就会静默失真，用户看到的估算 token 数与实际请求不符。建议把这些限额从 shared 层导出为常量（如 `XHS_AUDIT_LIMITS`）供主进程与渲染端共用。

## 249. [maintainability] `src/stories/KnowledgeMap.stories.tsx:14`

```
window.api = Object.assign(createApiStub(), {
      getKnowledgeMap: async () => knowledgeMapFixture,
      listLibraryNotes: async () => xhsNotes,
    }) as ReadingApi
    setReady(true)
    return () => {
      window.api = previous
    }
```

两处问题合并说明：1）`Object.assign(createApiStub(), {...}) as ReadingApi` 绕过了 TS 的属性名与签名检查（`Object.assign` 的第二个参数类型是自由推断的 U，`as` 断言不校验兼容性）；而 `api-stub.ts` 的 Proxy 对任意未知 key 都返回 `async () => undefined`。于是 API 方法名写错/被重命名（如 `getKnowledgeMap` → `getKnowledgeMapV2`）时，story 依然编译通过，只是运行时静默拿到 undefined，地图一片空白且无任何报错，排查成本很高。2）这段 “useState(false) + Object.assign 打桩 + 返回时恢复 previous” 的样板在 KnowledgeMap/LabRelationGraph/ListenPanel/XhsCarouselDialog 四个 story 文件里逐字重复。建议把打桩安装逻辑下沉到 api-stub.ts，用 `Partial<ReadingApi>` 保留类型检查，并顺带修掉上一条 fixture 类型不匹配的问题。

## 250. [maintainability] `src/stories/LabRelationGraph.stories.tsx:130`

```
function LabRelationGraphWithMock(): JSX.Element | null {
  const [ready, setReady] = useState(false)
```

这段「useEffect 里替换 window.api + 卸载时还原」的样板在 `KnowledgeMap.stories.tsx`、`ListenPanel.stories.tsx`、`XhsCarouselDialog.stories.tsx` 和本文件中几乎逐字重复（共 4 处）。还原逻辑一旦要改（例如需要处理 `window.api` 未初始化的情况，见下一条），必须同时改 4 个文件，很容易漏改。建议在 `src/stories/api-stub.ts` 中抽一个通用 hook，本文件只声明差异部分：

```ts
// api-stub.ts
export function useApiMock(build: (stub: ReadingApi) => Partial<ReadingApi>): boolean { /* 返回 ready */ }
```

```tsx
const ready = useApiMock((stub) => ({ getLabArtifact: ... }))
```

## 251. [maintainability] `src/stories/LabRelationGraph.stories.tsx:144`

```
}) as ReadingApi
```

两处问题：
1. `as ReadingApi` 是多余断言：`Object.assign(createApiStub(), {...})` 的结果是 `ReadingApi & {...}`，本身就可赋给 `window.api`。断言会把 mock 与真实接口的偏差静默吞掉（字段改名、返回类型变化都不会报错），后续 ReadingApi 演进时这个 story 会变成「假通过」。
2. mock 签名已与真实声明不一致：`shared/types.ts:1815` 是 `getLabArtifact(tool: string, scope?: string): Promise<LabArtifact | null>`，而这里写成 `scope: string`（必填）且返回 `Promise<LabArtifact>`（不可空）。

建议把 mock 改成 `async (tool: string, scope?: string): Promise<LabArtifact | null>`，并去掉该断言，让编译器来校验 mock 与接口一致。

## 252. [maintainability] `src/stories/ShareCardPreview.tsx:44`

```
aria-label={`分享卡预览：${input.title || input.quote}`}
```

项目已有 i18n 机制（`src/components/ShareDialog.tsx` 使用 `import { t, useLocale } from '../lib/i18n.js'`，`share-card.ts` 内部文案也全部走 `t()`），这里的可见文案 “分享卡预览：” 被硬编码，切换到其他语言时无法本地化。建议改为 `t('分享卡预览')` 并复用 `useLocale`。

## 253. [maintainability] `src/stories/api-stub.ts:17`

```
) as ReadingApi
```

用 `as ReadingApi` 直接断言绕过了类型检查，掩盖了 stub 与真实契约的两处偏差：1) 缺少 `has` / `ownKeys` 陷阱，导致 `'listBooks' in window.api` 为 false、`Object.keys(api)` / `{...api}` 为空，任何特性探测（`if (api.saveImages)`、`typeof api.x === 'function'`）在 Storybook 与真实环境行为不一致，容易把渲染层缺陷伪装成正常；2) 所有方法都 resolve `undefined`，而 `openBook` 声明返回 `{ book, chapters, style }`、`getSettings`/`getUiPreferences` 声明返回非空对象，调用方 `await` 后直接解构或 `.map` 仍会 TypeError。建议显式实现 `has`/`ownKeys`（或改用带真实键名的工厂），并让常用查询方法返回类型友好的空值兜底（空数组/空对象），断言处补一行说明原因。

## 254. [maintainability] `src/stories/fixtures.ts:104`

```
export const readerStyle: ReaderStyle = {
  fontFamily: 'serif',
  fontSize: 17,
```

`readerStyle` 的 9 个字段与 `shared/types.ts` 里的 `DEFAULT_READER_STYLE`（第 113-123 行）逐字重复。这带来两个问题：1）默认排版参数一旦调整，fixture 会静默漂移，Reader.stories 里以 `readerStyle` 作为基线的故事实际渲染的是“过期的默认值”，与真实应用不一致；2）基线故事从未覆盖任何非默认值，字号/行高/段距等排版的视觉回归测不到。建议直接复用常量，并在需要区分时显式偏离默认值。

## 255. [maintainability] `src/stories/fixtures.ts:235`

```
bookPaper: baseShareInput({
    template: 'book',
    theme: 'paper',
    title: shareBook.title,
    body: '读完这本书，最想留下的一句话是：自由来自清楚，而不是来自更多。',
    quote: '',
    source: shareBook.author,
    tags: [],
    book: shareBook,
  }),
```

`shareInputs` 里 10 个条目按 paper/ink 成对完全重复，只差了 `theme` 一个字段；同时 `baseShareInput` 的默认值已经给出 `template: 'quote'`、`theme: 'paper'`，各调用点又重复传一遍，属于冗余噪声。更实际的风险是长文案被复制两份（如 `bookPaper`/`bookInk` 的 body「读完这本书，最想留下的一句话是…」），改一处就会与另一处不一致，`ShareCardPreview.stories` 的两张基线图会出现主题不同、文案不同的假象。建议抽一个成对生成的辅助函数。

## 256. [documentation] `src/components/TextDiffDialog.tsx:41`

```
<p className="modal-subtitle">{t('只比较文本内容，不修改任何版本。')}</p>
```

副标题声称「只比较文本内容，不修改任何版本」，但当调用方传入 `onApply`（BookCompose 的 `applySectionRewrite`、Reader 的 `applyCodeFix`）时，底部的「应用改写/应用修复」按钮确实会写回内容，文案与行为自相矛盾。对本地笔记/稿件数据来说，这种「承诺只读却可写」的提示容易误导用户，建议按 `onApply` 是否存在切换说明文案。

## 257. [documentation] `src/components/TextDiffDialog.tsx:55`

```
<p className="version-diff-hint">
          {t('左侧是改写前，右侧是改写后；红色为删除，绿色为新增。')}
        </p>
```

提示文案与实际渲染结构不一致，会误导用户。样式表 `src/styles/140-compose-share.css` 中 `.diff-line` 是 `display: flex` 的单列（unified diff）布局，只有一列正文加一个 `+`/`−` 前缀符号，并没有「左侧改写前、右侧改写后」的双栏对照。用户按此提示理解 diff 结果时可能把 `−` 行误读成「左侧栏内容」。建议改为与单列内联 diff 相符的描述（`VersionDiffDialog.tsx` 中的同款文案也有同样问题）。

## 258. [documentation] `src/stories/ShareCardPreview.stories.tsx:13`

```
component:
          '直接调用 renderShareCard 的纯展示组件，不经过 ShareDialog，也不需要 Electron preload。用于检查六种模板与 paper/ink/sage 三套配色。',
```

文档描述与实际覆盖不一致（Storybook 说明会直接误导使用者/审阅者）：`src/lib/share-card.ts` 中 `ShareTemplate = 'quote' | 'knowledge' | 'condensed' | 'book' | 'deck' | 'badge'` 确为六种模板，`ShareTheme = 'paper' | 'ink' | 'sage'` 确为三套配色；但 `fixtures.ts` 的 `shareInputs` 只提供了 5 个模板 × 2 个配色，本文件也没有 `badge` 与 `sage` 的任何 story（截图目录 `storybook-screenshots/` 里同样只有 paper/ink）。

影响：badge 模板和 sage 配色的渲染回归在这套“视觉验收”Story 里完全检查不到，而文档却声称已覆盖，属于假阳性保证。

建议二选一：① 在 `fixtures.ts` 补齐 `badgePaper/badgeInk`（以及 sage 三套）并在本文件新增对应 Story；② 若暂时不支持，把描述改成与事实一致的“五种模板与 paper/ink 两套配色”，避免文档失真。

## 259. [style] `src/components/CodeReviewDialog.tsx:55`

```
{loading ? t('正在检查代码…') : model ? `${t('使用')} ${model}` : ''}
```

这里使用了嵌套三元表达式（`loading ? … : model ? … : ''`），不符合项目规范中“禁止嵌套三元”的要求，可读性也较差。建议把副标题文案抽成一个变量或独立的小函数（如 `renderSubtitle()`）计算。

## 260. [style] `src/components/PublishDialog.tsx:148`

```
{includeCover ? (
              cover ? (
                <img src={cover} alt={t('发布封面预览')} />
              ) : (
                <div className="publish-cover-empty">{coverError ? t('封面生成失败') : t('正在生成封面…')}</div>
              )
            ) : (
              <div className="publish-cover-empty">{t('不包含封面')}</div>
            )}
```

**嵌套三元表达式（项目规范禁止）**：`includeCover ? (cover ? <img/> : <div/>) : <div/>`，内层 `<div>` 里又套了一层 `coverError ? … : …`，可读性差且难以维护。

建议按项目约定改用 render 方法（不要在组件内声明新组件），例如在模块顶层加一个纯函数：
```ts
function renderCoverPreview(state: { includeCover: boolean; cover: string; coverError: string }): JSX.Element {
  if (!state.includeCover) return <div className="publish-cover-empty">{t('不包含封面')}</div>
  if (state.cover) return <img src={state.cover} alt={t('发布封面预览')} />
  return <div className="publish-cover-empty">{state.coverError ? t('封面生成失败') : t('正在生成封面…')}</div>
}
```

## 261. [style] `src/components/StatsView.tsx:416`

```
day.seconds <= 0 ? 0 : day.seconds < 300 ? 1 : day.seconds < 900 ? 2 : day.seconds < 1800 ? 3 : 4
```

这里是四层嵌套三元，违反“不允许嵌套三元”的规范；同时 300/900/1800 秒是热力图分级业务阈值，硬编码在 JSX 里，和 `src/lib/reading-stats.ts` 中已有的统计口径分散在两个文件。建议抽成模块级纯函数 `heatLevel(seconds)`，阈值以命名常量（或 lib 导出）形式定义。

## 262. [style] `src/components/TextDiffDialog.tsx:61`

```
<span className="diff-sign">{line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}</span>
```

这里使用了嵌套三元表达式（`'add' ? … : 'remove' ? … : …`），违反项目规范中「不允许嵌套三元」的要求，且 kind→符号的映射与上一行的 `is-${line.kind}` 一起属于重复的展示逻辑，`VersionDiffDialog.tsx` 里还有一份完全相同的写法。建议在模块顶层用映射表替换，并导入 `DiffLine` 类型：
```ts
import type { DiffLine } from '../lib/text-diff.js'
const DIFF_SIGN: Record<DiffLine['kind'], string> = { add: '+', remove: '−', same: ' ' }
```

