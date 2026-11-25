# ThinRead 全量代码审查报告

- 项目：`/Users/weijia/Desktop/reading-notes`（ThinRead / 页边，Electron + React + TypeScript，v0.2.2）
- 工具：`open-code-review` v1.14.3（`ocr scan` 全量模式，非 diff 模式）
- 模型：`ocr-qwen` / `qwen3.8-flash`；5 条并行通道，2026-11-25 15:39→16:36
- 覆盖：510 个受管文件 / 324 个文件被实际扫描（其余为二进制、图片、超限文件）；299 个文件有产出
- 两次扫描：首轮因单文件工具轮次过多被中止，第二轮加 `--no-plan` + 9M token 预算跑完（electron / lib 两条通道触发预算上限，属 `completed_with_errors`，已覆盖全部文件）

## 一、结果统计

| 级别 | 数量 |
| --- | --- |
| critical | 11 |
| high | 196 |
| medium | 1030 |
| low | 905 |
| **合计（去重后）** | **2142** |

按类别：bug 1090、maintainability 512、other 169、performance 138、security 91、style 69、documentation 43、test 30。

> 复核范围：**11 条 critical 全部逐条回到源码验证过「触发条件 → 后果」链条**（结论写在每条下面的「复核」里）；P1 章节只收录我实际验证过的代表项；其余 2131 条保留 OCR 原文，未逐条复核——请把附录当作线索清单，而不是已确认的缺陷清单。

## 二、P0：已复核的严重问题

### P0-1 `electron/db-books.ts:236` — bug

```
conn.prepare('UPDATE notes SET book_id = ? WHERE book_id = ?').run(target.id, sourceId)
      conn.prepare('UPDATE note_trash SET book_id = ? WHERE book_id = ?').run(target.id, sourceId)
      conn.prepare('UPDATE chapter_trash SET book_id = ? WHERE book_id = ?').run(target.id, sourceId)
      conn.prepare('DELETE FROM books WHERE id = ?').run(sourceId)
```

**OCR 意见**：数据丢失风险：`reader_marks`、`bookmarks`、`reading_positions` 的 `book_id` 都是 `REFERENCES books(id) ON DELETE CASCADE`。合并时只迁移了 notes / note_trash / chapter_trash，没有迁移这三张表，`DELETE FROM books WHERE id = sourceId` 会把源书的划线、书签、阅读位置连同笔记向量一起级联删除，而章节本身已经搬到了目标书——用户的标注被静默销毁且无法恢复。

**复核**：**已复现（真缺陷，数据丢失）**：`electron/db.ts:31` 开启了 `PRAGMA foreign_keys = ON`，而 `reading_positions`(db.ts:118)、`bookmarks`(db.ts:159)、`reader_marks`(db.ts:217) 三张表的 `book_id` 都是 `REFERENCES books(id) ON DELETE CASCADE`。合并只迁移了 notes / note_trash / chapter_trash，最后一句 `DELETE FROM books WHERE id = ?` 会把源书的划线、书签、阅读位置全部级联删除。章节已经搬到目标书，用户标注却静默消失且无撤销。

### P0-2 `electron/parsers/url.ts:112` — security

```
const response = await fetch(url, {
    redirect: 'follow',
```

**OCR 意见**：SSRF 防护不完整（可被绕过）：
1. `redirect: 'follow'` 由网络层自动跟随重定向，而这里完全没有校验最终地址（`response.url`）。恶意公网页面只要 302 到 `http://127.0.0.1:…`、`http://169.254.169.254/…` 即可让主进程代为访问内网/云元数据，并把响应正文回显给用户，属典型 SSRF。建议 `redirect: 'manual'` + 逐跳校验 Location（限 3~5 跳）。
2. `AbortSignal.timeout(TIMEOUT_MS)` 不覆盖响应体读取，超大响应会在 `response.text()` 处全量入内存（见另一条建议）。

**复核**：**已复现（真缺陷）**：`assertFetchableUrl` 只在请求前校验了 hostname，`fetch(..., {redirect:"follow"})` 之后没有像同文件 84 行图片分支那样再校验 `response.url`。任意 302 到 `http://127.0.0.1:…` / `169.254.169.254` 的公网页面都会被主进程代抓并回显。**附带**：IPv6 字面量判定失效（`new URL("http://[::1]/").hostname` 带方括号，`host === "::1"` 恒不成立）。

### P0-3 `src/components/ChatPanel.tsx:40` — bug

```
sessionRef.current += 1
    setTurns([])
    setInput('')
    setError(null)
    setSaved(null)
```

**OCR 意见**：切换章节时 `artifactId` 未被重置（只有 `switchMode` 里才 `setArtifactId(null)`）。而下面的加载逻辑在 `!artifact` 时直接 return，不会写入新的 id：于是从章节 A 切到尚无存档的章节 B 后，`artifactId` 仍是 A 的 artifact id，`saveTurns` 会走 `bridge.updateLabArtifact(artifactId, …)` 分支，而 `updateLabArtifact` 只 patch title/content、保留原 scope —— 结果是把 B 的对话覆盖写进 A 的存档（A 的历史被销毁，B 也查不到自己的记录）。这属于本地笔记/SQLite 数据的静默丢失。建议在任何使 session/turns 失效的地方一并清空 artifactId（同时把 busy/streamingAnswer 复位，见下一条）。

**复核**：**已复现（真缺陷，数据丢失）**：切章 effect 重置了 turns/input/error/saved，唯独没有 `setArtifactId(null)`；下面 `if (cancelled || !artifact) return` 在目标章节无存档时直接返回。保存处 `ChatPanel.tsx:110` 是 `bridge.updateLabArtifact(artifactId, …)`，而 `updateLabArtifact`(db-content.ts:252) 只改 title/content/meta、**不改 scope**——于是新章节的对话被写进上一章的存档。FeynmanPanel(`:29`)、LabChat(`:50`) 完全同款问题。

### P0-4 `src/components/ContentView.tsx:232` — bug

```
message: `${t('回收站里的')} ${total} ${t('条内容会被永久删除，无法恢复。继续？')}`,
```

**OCR 意见**：**高危：清空回收站的提示数量与实际删除范围不一致，可能造成误删（数据丢失）**

`total` 是**当前筛选组合**（query / kind / bookId / favoriteOnly / status=deleted）下的条数，但 `bridge.purgeDeletedContent()` 在主进程里是无条件执行 `DELETE FROM lab_artifact_versions WHERE status = 'deleted'`（见 electron/db-content.ts:412），不受任何筛选影响。

后果：用户只想清理某一本书的回收站时，确认框显示“回收站里的 3 条内容会被永久删除”，实际却把全库所有已删除内容（含其它书、其它类型）不可逆地抹掉，且这个操作没有撤销 token。这属于本地 SQLite 数据丢失风险，必须修正。

建议二选一：
1. 给 IPC 增加筛选参数（`purgeDeletedContent({ bookId, kind, query, favorite })`），让删除范围与确认文案一致；
2. 或者在确认前单独查询真实的已删除总数（如 `countContent({ status: 'deleted' })`），并在文案中明确说明“会清空全库回收站，与当前筛选无关”。

另外：删除完成后直接 `setItems([])` / `setTotal(0)` 会让界面状态与数据库不一致（例如仍有非 deleted 内容时列表被清空），应改为调用 `refresh()` 重新拉取当前页。

**复核**：**已复现（真缺陷，误删风险）**：确认框用的是当前筛选条件下的 `total`，而 `bridge.purgeDeletedContent()` 一路到 `electron/db-content.ts:412` 是无条件 `DELETE FROM lab_artifact_versions WHERE status = "deleted"`，不带任何 bookId/kind/筛选。用户以为只清一本书，实际清全库且不可撤销。删除后 `setItems([])` 也不重新拉取。

### P0-5 `src/components/FeynmanPanel.tsx:29` — bug

```
chapterRef.current = chapter?.id ?? null
    setExplanation('')
    setResult(null)
    setError(null)
    setSaved(false)
    setHydrated(false)
```

**OCR 意见**：**数据丢失（关键）**：切换章节时这里重置了一堆状态，却没有 `setArtifactId(null)`。后续 hydration 只有在该章节存在旧 artifact 时才会覆盖 `artifactId`；若该章节没有 artifact（返回 null）或 `getLabArtifact` 失败走 catch，`artifactId` 仍然是**上一章的 id**，而 `hydrated` 又被置回 true，于是自动保存 effect 会执行 `bridge.updateLabArtifact(上一章id, {content: 新章节内容})`，把上一章已保存的费曼记录整条覆盖掉，同时新章节的内容也没存到自己的 scope 下。另外切换章节时正在请求中的 `busy`/`streamingFeedback` 也没有重置，请求挂起时新章节的 textarea 与按钮会一直禁用。

**复核**：**已复现（真缺陷，数据丢失）**：见 ChatPanel 同款分析。这里多一条：`artifact` 为 null 或解析进 catch 时 `artifactId` 保留上一章的值，而 `hydrated` 被置 true，350ms 防抖后立刻 `updateLabArtifact(旧id, 新章节内容)`。

### P0-6 `src/components/LabMergeConcepts.tsx:82` — bug

```
setGroups((current) => current.filter((_, itemIndex) => itemIndex !== index))
      setDone(changed)
```

**OCR 意见**：严重状态错位缺陷：`names`（以及 `key={`${group.canonical}-${index}`}`、`merging`）全部以“数组下标”作为分组身份标识，而这里用 `filter` 删除被合并的分组后，其后所有分组会整体前移一位，但 `names` 里的自定义标准名仍留在旧下标上。后果：
1. 用户为后续分组精心改过的标准名会静默丢失/串到别的分组上；
2. 下一次点击“合并”时 `names[index]` 取到的是别的分组的名称，会把标签合并到错误的标准名，直接污染本地 SQLite 笔记标签（数据损坏，不可撤销）；
3. 卡片 key 随下标变化导致 input 重新挂载，输入中途可能失焦。

建议：给每个分组一个稳定标识（如 `const id = group.tags.slice().sort().join('|')` 或让 IPC 返回稳定 id），`names`/`merging`/`key` 全部按该 id 索引；删除分组时同步清理对应 id 的 names 条目。若坚持用下标，则删除时必须同步重排 `names`。

**复核**：**已复现（真缺陷）**：`names` 是 `Record<number,string>`、`merging` 是下标、`key` 也是下标；`merge()` 用 `filter` 删掉第 index 项后没有重排 `names`。之后每个分组取到的标准名都整体错位一位，下一次合并会把标签并到错误的标准名上（写库，不可撤销）。

### P0-7 `src/components/LabChat.tsx:50` — bug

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

**OCR 意见**：**artifactId 在 scope 切换/旧格式时不会被重置，存在跨 scope 覆盖写入的数据损坏风险。**
1. `if (cancelled || !artifact) return` 直接返回，没有 `setArtifactId(null)`。LabChat 在 LabView 里是按 tool pane 复用的（父级只给 pane div 加 key），当用户在同一对话窗内切换章节/选书导致 `scope` 变化时，若新 scope 没有 artifact，`artifactId` 仍是**上一章对话的 id**；随后 `saveTurns` 会走 `bridge.updateLabArtifact(artifactId, …)`，把新 scope 的内容整篇覆盖到旧章节的记录上（用户编辑历史不可恢复）。
2. `setArtifactId(artifact.id)` 写在 `JSON.parse` 之后，若 content 是旧格式被 catch 吞掉，`artifactId` 也保持 null/旧值，导致重复新建 artifact、旧记录被孤立。
3. 这个 Promise 链没有 `.catch`：`loadLabArtifact` 失败（IPC/SQLite 异常）会变成 unhandled rejection，界面只显示“空对话”，用户以为记录丢了。

建议：进入 effect 就重置状态，把 `setArtifactId` 移到 try 之外，并补上错误处理。

**复核**：**已复现（真缺陷，同 ChatPanel）**：`if (cancelled || !artifact) return` 不重置 artifactId；`saveTurns` 走 `LabChat.tsx:91` 的 `updateLabArtifact` 分支；另外整条 Promise 链没有 `.catch`。

### P0-8 `browser-extension/popup.js:17` — bug

```
function buildLink(includeSelection) {
  const params = new URLSearchParams({
    url: tab.url,
    title: tab.title || tab.url,
  })
```

**OCR 意见**：**空指针缺陷**：`tab` 初始为 `null`，只有在 `init()` 成功取得活动标签页后才赋值。当 `init()` 提前 return（非 http(s) 页面）、`chrome.tabs.query`/`executeScript` 抛错，或用户在 `init()` await 完成前就点击按钮时，`buildLink()` 会直接读取 `tab.url` 抛出 `TypeError: Cannot read properties of null`。由于该调用来自事件监听器，异常不会被任何 try/catch 捕获，用户看到的是状态栏仍停留在“当前页面不是网页”之类的提示却什么都不发生。建议在函数入口做空值守卫并给出提示。

**复核**：**已复现（程度比标注轻）**：`tab` 初值确为 `null`，`buildLink()` 无守卫。但按钮监听在 `init()` await 完成前就可能触发，属于真实的空指针；影响面仅限扩展 popup（崩溃一次，无数据风险）。定级下调为**中**。

### P0-9 `scripts/shots/xhs.js:1` — bug

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('.chapter-head button')].find(b=>b.textContent.trim()==='小红书')?.click();await d(1500);document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textContent.trim()==='下一页')?.click();await d(700);document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());return {ok:true}})()
```

**OCR 意见**：**翻页点击永远不生效（假成功）**：`.xhs-preview-actions` 在 `src/components/XhsCarouselDialog.tsx`（416-433 行）里只包含「复制当前页」「保存当前页」两个按钮，真正的翻页按钮位于 `.xhs-pager`（395-414 行），且文案是 `t('下一张')` / `t('上一张')`，不是 `'下一页'`。由于用了 `?.click()`，找不到时静默跳过，所以本脚本实际永远只截到第 1 页，却返回 `{ok:true}`。

建议：把选择器改为 `.xhs-pager button` 并匹配「下一张」，或（更稳妥）用 `data-*`/`aria-label` 定位；命中不到时应抛错而非静默通过。

**复核**：**已复现（不会造成数据问题）**：`XhsCarouselDialog.tsx:416` 的 `.xhs-preview-actions` 只有「复制当前页/保存当前页」，翻页按钮在 `.xhs-pager`（`:395`）且文案是 `t("下一张")`。脚本找「下一页」恒不命中，`?.click()` 静默跳过，却仍返回 `ok:true`。属于截图脚本假成功。

### P0-10 `scripts/sync-version.mjs:3` — bug

```
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
const dmg = `ThinRead-${version}-mac-arm64.dmg`
```

**OCR 意见**：`version` 缺少存在性与格式校验。若 `package.json` 中没有 `version` 字段（或解析结果异常），`version` 为 `undefined`，`dmg` 会变成 `ThinRead-undefined-mac-arm64.dmg`，随后被**写入** website/index.html、app.js、client-identity.ts 等文件，造成破坏性污染（且 `\d+\.\d+\.\d+` 再也匹配不上这个值，后续版本同步会永久失效）。另外所有路径都是相对 CWD 解析，只有从仓库根目录执行才正确，从其他目录直接 `node scripts/sync-version.mjs` 会立刻 ENOENT。建议校验版本号并以脚本位置推导仓库根目录。

**复核**：**部分成立，定级下调为低**：确实没有校验 `version` 与仓库根目录（`website/` 目录存在，不会 ENOENT）。但它是手动 `pnpm version:sync` 脚本，`package.json` 无 version 属极端场景；后果是污染几个静态文件而非数据丢失。

### P0-11 `scripts/shots/xhs.js:0` — bug

```
[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textContent.trim()==='下一页')?.click();
```

**OCR 意见**：**选择器与按钮文案都错了，这一步实际永远不会执行。** 核对 `src/components/XhsCarouselDialog.tsx:416` 可知，`.xhs-preview-actions` 容器里只有「复制当前页」和「保存当前页」两个按钮；真正的翻页按钮在 `.xhs-pager` 中，且文案是 `t('下一张')`（第 413 行），不是「下一页」。因此 `find(...)` 恒为 `undefined`，`?.click()` 静默跳过，后续 `await d(700)` 只是空等，最终截图永远停在第 1 页，但脚本仍返回 `{ok:true}`，调用方完全无法察觉。

建议改用稳定锚点（给按钮补 `data-testid`）并修正容器/文案，例如：
```js
const pager = [...document.querySelectorAll('.xhs-pager button')];
const next = pager.find(b => (b.textContent ?? '').trim() === '下一张') || pager.find(b => /next/i.test(b.textContent ?? ''));
if (!next) return { ok:false, step:'click-next', hint:'xhs-pager 下一张按钮未找到' };
if (next.disabled) return { ok:false, step:'click-next', hint:'已到最后一页' };
next.click();
```

**复核**：**已复现（不会造成数据问题）**：`XhsCarouselDialog.tsx:416` 的 `.xhs-preview-actions` 只有「复制当前页/保存当前页」，翻页按钮在 `.xhs-pager`（`:395`）且文案是 `t("下一张")`。脚本找「下一页」恒不命中，`?.click()` 静默跳过，却仍返回 `ok:true`。属于截图脚本假成功。

## 三、P1：高风险主题（按修复优先级）

### 3.1 数据一致性 / 静默丢失（最该先修）

- **`updateLabArtifact` 不改 scope**：这是上面 P0-3/5/7 三个问题的根因。任何「切换 scope 但没清 artifactId」的组件都会把内容写进上一份存档。建议在 `db-content.ts:252` 增加 scope/tool 校验：patch 里的 scope 与记录不一致时抛错，而不是静默 patch。
- **`useNoteStore.refreshNotes` 无时序保护**（3 条 high 重复命中）：快速切章时先发起的查询后返回，用旧章节 notes 覆盖新章节状态。建议加请求序号/AbortController。
- **`useNoteActions.ts:74` 周复盘判定**：仅按标题正则 `/每周复盘|Weekly review/i` 判定，而 `saveWeeklyReview` 是 `ON CONFLICT(week) DO UPDATE` → 任何标题含该词的报告会覆盖真实周复盘。
- **`useNoteActions.ts:138` 撤销闭包过期**：toast 的撤销回调捕获删除时的 book/chapter，用户翻章后点撤销会把旧章节列表写回当前状态。
- **`useReaderSession.ts:100` 批量删除非原子**：`Promise.all` 任一条失败整体 reject，但已成功删除的已落库，UI 不更新 → 幽灵划线。
- **`useReaderStyle.ts:45/74`**：暴露裸 setter 绕过防抖持久化；`void bridge.saveStyle(...)` 丢弃 Promise，写库失败即永久丢失排版。
- **`scripts/shots/stats.js`**：整体覆盖阅读统计缓存（无 load→merge），在真实 profile 上执行会清掉用户数据。

### 3.2 Electron 主进程安全

- **SSRF 绕过**（P0-2）：`redirect:"follow"` 后不校验最终地址；IPv6 字面量判定失效。
- **存储型 HTML 注入链**：`electron/html.ts` 有 `sanitizeChapterHtml`，但**导入路径没走它**——`importUrlBook → persistParsedBook → insertBook` 直接把 parser 产出的 html 入库，`Reader.tsx:1340` 又 `dangerouslySetInnerHTML` 渲染；`url.ts` 只删标签不删属性。当前 `index.html` 的 CSP（`default-src self`，无 `unsafe-inline`）挡住了内联事件处理器，所以危害被压住，但一旦 CSP 放宽或改用 iframe/外部协议，就是可执行 XSS。建议在入库前统一过 `sanitizeChapterHtml`。
- **`electron/logger.ts:40`**：`extra` 原样展开进 JSON，无字段脱敏；调用方传 settings / headers 时 API Key 会落盘。
- **`electron/opds.ts:92`**：Basic 凭证随 `entry.url` 发给任意主机（OPDS 目录常指向第三方 CDN）。建议校验 origin 或只在同源时附带凭证。
- **`electron/db.ts:610` `backupDatabaseTo`**：`filePath` 无校验直接 `rmSync` + `VACUUM INTO`，`VACUUM INTO` 的引号已转义（无 SQL 注入），但仍是任意路径删除能力，建议约束到 dataDir 下。
- **`src/components/AppLockScreen.tsx:19`**：爆破计数与冷却只在渲染进程内存里，重载即归零，应用锁形同虚设。
- **`electron/pdf.ts:34` / `index.html:6`**：`app:save-pdf` 落盘渲染进程传来的 html 后 `loadFile`；CSP dev/prod 共用一份，dev 下 `script-src` 回退到 `default-src self`。

### 3.3 性能 / 内存

- **`electron/opds.ts:96`**：`content-length` 缺失或非数字时前置检查被跳过，`arrayBuffer()` 全量入内存后才判大小 → 主进程 OOM。
- **`electron/parsers/pdf.ts:129`**：疑似图表页 JPEG 全量 base64 内联进每章 html，无数量/体积上限，800 页扫描书会撑爆 SQLite 写入与内存。
- **`electron/ai/relation-candidates.ts:277`**：对每个候选名重跑全文 `replace(/\s+/g," ")`，O(names × 全文长度)，主进程明显阻塞。
- **`src/components/XhsCarouselDialog.tsx:132`**：标题每敲一个字就重算整个轮播 plan 并重绘全部 1080×1440 画布。
- **`src/lib/audio-export.ts:145`**：45 分钟音频上限时 parts/merged/WAV/base64/MP3 同时存活，渲染进程 OOM。

### 3.4 测试与脚本的“假绿”

- `tests/pdf-viewer-smoke.js:32`：`canvas.width > 100` 在未设置尺寸时默认 300 就成立，断言空过；`:12` 重复取 DOM 有竞态。
- `scripts/shots/xhs.js`（P0-9）：翻页选择器永不命中，截图恒为第 1 页却返回 `ok:true`。
- `tests/ui-smoke.js:439`：`closeOrganize` 为空时静默跳过，最后由无关的 6s 超时顶锅。

## 四、全量明细

按文件分组，附 OCR 原始行号、级别与类别。**大文件（`electron/ipc.ts` 3381 行等）与 `docs/` 未逐条复核**。

### `.github/ISSUE_TEMPLATE/bug_report.yml`（3 条）

- **[medium/maintainability]** `34` bug_report 缺少「相关模块 / 影响面」结构化字段，与同目录 feature_request.yml 不一致（后者有 `area` dropdown）。目前只有 version/system 两个自由文本框，维护者无法按模块（导入/阅读器、笔记/读薄、成书/导出、同步、AI 工作台…）做统计与自动路由；更关键的是没有字段标识「是否可能造成本地数据丢失或 SQLite 损坏」——而数据丢失是本项目最高优先级。若报告人只在自由文本里描述，高危数据问题容易被当作普通 UI bug 排队。

建议至少补两项：一个 `area` dropdown（与 feature_request.yml 选项保持同一套模块划分），一个 `impact` dropdown 或 checkbox 明确「是否涉及数据丢失/文件损坏」。
- **[low/other]** `3` `bug_report.yml` 的 `labels: [bug]` 和 `feature_request.yml` 的 `labels: [enhancement]` 都引用了仓库中未见定义/同步配置的 label（无 labels.yml 等）。如果远端仓库尚未创建这些 label，GitHub Issue Forms 会静默忽略，不会报错，导致依赖 label 的 CI、分诊或看板过滤漏掉对应 issue。建议确认 `bug` 与 `enhancement` 已在仓库中创建，或补充 label 定义/同步配置，或改用仓库实际存在的 label 名称。
- **[low/security]** `40` `logs` 字段的脱敏要求过于笼统，且未提示两类实际泄露面：1）阅读器/草稿/概念卡截图必然包含书籍正文，这正是顶部 markdown 与 privacy checkbox 想禁止的内容，但此处仅写「截图」二字，用户很可能直接贴整屏；2）日志与堆栈里常带绝对路径（含 macOS 用户名、外接卷名）和 provider 请求头，属于可识别的本地环境信息。另外该 textarea 没有 `render: text`，粘贴的日志会被 Markdown 渲染并吞掉缩进/特殊字符，反而降低可复现性。

### `.github/ISSUE_TEMPLATE/feature_request.yml`（3 条）

- **[medium/maintainability]** `17` `proposal`（你希望怎么改）作为功能请求的核心字段却是可选的，提交者完全可以只描述问题而不给出任何方案就提交成功，后续维护者需要反复追问，降低了模板本身的价值。建议与 `problem` 一样标记为必填。
- **[medium/bug]** `21` `area` 是 `dropdown` 且没有 `validations.required`，也没有空占位选项。GitHub Issue Forms 的 dropdown 会默认选中列表第一项，因此绝大多数提交者即使没有主动选择，也会被记录为「导入 / 阅读器」，导致按模块分诊/统计的数据不可信（本仓库模块划分较细，AI 工作台、SQLite 数据、同步等模块的责任人很容易被误派）。建议加 `required: true`，并在 options 首位放一个显式占位项，避免默认值污染。
- **[low/security]** `40` 本模板有三个自由文本字段（`problem`/`current`/`proposal`），提交者极可能顺手粘贴真实书籍正文、笔记导出或含密钥的配置片段，但这里直到最后的确认框才提醒，且确认文案只提到「API Key」和「整本书正文」，未覆盖 bug_report.yml 中明确列出的「笔记 / 备份文件」。建议在 body 开头补一个 `type: markdown` 提示（与 bug_report.yml 保持一致），并把查重提醒一并写上；同时把隐私确认文案对齐到笔记/备份场景。

### `.github/workflows/ci.yml`（5 条）

- **[medium/security]** `3` 整个 workflow 没有声明 `permissions`，GITHUB_TOKEN 会按组织默认（很多仓库仍是 contents:write 级别的读写权限）签发。这两个 job 实际只需要读代码 + 读写 artifacts：`check` 用到 upload-artifact（需 `actions: write`），`ui-smoke` 用到 download-artifact（需 `actions: read`）。缺失 permissions 会让 PR 里的不可信代码拿到不必要的写权限（可改仓库/推 tag）。建议在顶层加最小权限，并在需要写 artifact 的 job 单独提权。
- **[medium/bug]** `9` `cancel-in-progress: true` 对 `push: branches: [main]` 同样生效：主干上连续两个提交时，前一个提交的 CI 会被中断并标记为 cancelled，导致“哪个 commit 引入的回归”失去记录（bisect 信号丢失），而且主干 job 是唯一产出 `build` artifact 的地方，被取消后依赖它的 `ui-smoke` 也一起失败。建议只在 PR 事件上取消旧运行。
- **[low/other]** `49` `path` 列了三项但用的是默认的 `if-no-files-found: warn`：只要 `pnpm build` 产出的 `dist-electron` 目录改名/输出路径变化，上传仍会“成功”，随后 `ui-smoke` 里 `node scripts/test-ui.mjs` 才以“找不到入口/无法启动 Electron”的形式报错，定位成本很高。构建产物是下游 job 的硬依赖，这里应当 fail fast。
- **[low/performance]** `56` `ui-smoke` 跑在 `macos-latest`（macOS runner 额度/计费通常是 Linux 的 10x，且公共仓库配额有限），但没有任何跳过条件：Draft PR、纯文档改动也会在 macOS 上完整装依赖 + 起 Electron + 截 20 张 Storybook 图。建议至少跳过 draft PR，必要时再配 `paths-ignore: ['**.md', 'docs/**']`。
- **[low/performance]** `75` Electron 缓存 key 里带了 `hashFiles('pnpm-lock.yaml')`，锁文件任何一行变动（哪怕只是无关依赖版本 bump）都会整条缓存 miss，而这里没有 `restore-keys`，macOS runner 只能重新下载 ~100MB 的 Electron 二进制，直接挤压 `timeout-minutes: 20` 的余量，也拖慢最贵的 macOS job。

### `.github/workflows/release.yml`（9 条）

- **[high/bug]** `142` 这里没有用 `name` 限定产物，`download-artifact` 默认会下载本次运行中的**全部**产物，包括 verify job 上传的 `build`（`dist`/`dist-electron` 构建中间产物）；配合 `merge-multiple: true` 会把它们一起摊进 `artifacts/`，随后 `files: artifacts/*` 就会把这些非发布产物也当成 release asset 处理（目录项会报错或被忽略，且源码 bundle 有被公开泄漏的风险）。应只下载 `thinread-macos` 产物，并显式约定文件名再上传。
- **[medium/security]** `13` 工作流级 `permissions` 只声明了 `contents: read`，其余 scope 全部为 none。而 `actions/download-artifact@v4`（package / publish-release 两个 job 都用到）需要 `actions: read` 才能调用 Actions 产物下载接口，否则会在运行时报 `Resource not accessible by integration`（403），发布流程直接失败。建议在工作流级（或至少在用到 download-artifact 的 job 上）补上 `actions: read`。
- **[medium/security]** `98` 把证书口令原文写入 `$GITHUB_ENV` 会让它在后续所有步骤（包括 `pnpm exec electron-builder`、`pnpm test:packaged` 这类会执行第三方依赖代码的步骤）中都可见，且开启 runner debug 时 `$GITHUB_ENV` 内容会被打印出来。建议：1) 先 `echo "::add-mask::$MAC_CERT_PASSWORD"`；2) 把 `CSC_KEY_PASSWORD` 改为只在 `Package macOS` 步骤通过 `env:` 注入，不进全局环境；3) 在步骤结束时 `rm -f "$cert_path"`（p12 文件目前残留在 runner 临时目录）。
- **[medium/bug]** `117` 该步骤只以 `signed == 'true'` 作为条件，但 `spctl` 与 `xcrun stapler validate` 隐含要求“已完成公证”。当 `MAC_CERT_P12` 已配置而 `APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID` 缺失时，上一步不会加 `--config.mac.notarize=true`，产物是签名但未公证，此时 `stapler validate` 必然报 `Did not find ticket`，以一条难以定位的错误终止发布。建议把“是否公证”单独作为 cert step 的 output（如 `notarized=true/false`），本步骤按该 output 分支执行，或在证书存在但 Apple ID 缺失时直接给出明确的 `::error::`。另：Apple 已声明 `codesign --deep` 为过时用法，建议改为对 bundle 及内层 helper 分别校验。
- **[medium/bug]** `120` 未签名时只发一个 warning，后续 `package` 仍会上传 `release/latest-mac.yml`，`publish-release` 照样发布 GitHub Release。由于 `package.json` 中 `mac.gatekeeperAssess: false`，electron-builder 不会拦截无证书产物，最终会把 ad-hoc 签名包写成 `latest-mac.yml`——已安装正版用户的 electron-updater 会拉到无法通过签名校验的更新（升级失败/回滚），影响面比“发布失败”更大。建议把 `signed` 作为 job 输出（`package` 加 `outputs.signed`），并在 `publish-release` 用 `needs.package.outputs.signed == 'true'` 做门禁，或对未签名产物走 draft release / 排除 `latest-mac.yml`。
- **[medium/security]** `148` 第三方 action 仅按可变 tag 引用（`@v2`），tag 可被 force-push 或上游账号被接管，直接导致恶意代码在本仓库带 `contents: write` 的 runner 上执行。发布类工作流应固定到完整 commit SHA（并附注释说明版本），例如 `softprops/action-gh-release@<40位sha> # v2.x.x`。
- **[low/performance]** `36` Electron 缓存键缺少 `restore-keys`，任何 lockfile 变更都会完全 miss 并重新下载 Electron 二进制；同时 `package` job 没有缓存 `~/Library/Caches/electron-builder`（dmgbuild、winCodeSign 等工具链），而该 job 并未复用 verify 的缓存，导致每次发布都要重复下载。建议加上 `restore-keys: electron-${{ runner.os }}-`，并把 electron-builder 缓存目录纳入 path（`~/.cache/electron` 在 macos runner 上基本用不到，可去掉）。
- **[low/other]** `80` `verify` 上传的是多路径产物（`dist` + `dist-electron`），此处不带 `path` 直接解到 workspace 根目录，依赖 upload-artifact 的“公共父目录相对路径”隐式行为来还原目录层级；一旦产物结构或 action 行为变化，`dist-electron/main.cjs`（package.json 的 `main`）缺失时 electron-builder 仍会成功打出一个启动即崩的空壳包。建议显式写 `path: .` 并加一步存在性校验，例如 `test -f dist/index.html && test -f dist-electron/main.cjs`，失败即终止。
- **[low/other]** `136` `publish-release` 缺少 `timeout-minutes`（其余 job 都有），一旦 action 卡在网络请求上会长时间占用 runner 并使 tag 发布处于“进行中”状态；配合当前 `concurrency.cancel-in-progress: false`，重推 tag 也只会排队。建议补 `timeout-minutes: 15`。

### `.storybook/preview.tsx`（4 条）

- **[medium/bug]** `12` 这里全局安装 stub 会影响所有 story，但 `createApiStub()` 的 Proxy 对任意属性统一返回 `async () => undefined`，而 `ReadingApi` 里存在返回同步 unsubscribe 的订阅方法（`onDoclingProgress`/`onAiJobUpdate`/`onDeepLink`/`onRelationGraphProgress` 等声明为 `...(): () => void`）。渲染 `useTasks`、`BookCompose`、`ImportDialog` 这类组件时，`const off = bridge.onXxx(cb)` 拿到的是 Promise，effect cleanup 里 `off()` 会抛 `TypeError: off is not a function`（`ImportDialog.tsx:78` 还把返回值直接当 cleanup 返回，React 只会告警且不会退订）。建议 stub 对 `on*` 前缀的订阅方法返回 `() => () => {}`（同步返回 noop unsubscribe），或在 preview 里显式说明该限制。
- **[medium/maintainability]** `38` 工具栏主题列表与应用真实主题集合不同步：`shared/types.ts` 中 `ReaderStyle['theme']` 是 `'paper' | 'plain' | 'warm' | 'folio' | 'night'`（`SettingsDialog.THEME_OPTIONS` 也提供「夜间」），而这里只列了 folio/plain/warm/default。`src/styles/260-late-polish.css` 已有 `html.theme-night` 规则块，导致 Storybook 无法预览夜间主题。此外这些值是硬编码的，与 `src/stories/theme-decorator.tsx` 的 `APP_THEME_CLASSES` / `CYCLE` 以及 CSS 形成三处重复，新增主题很容易漏改。建议把主题 ID 抽成单一来源（如 `shared/themes.ts` 导出 `THEME_IDS`），preview 的 items 与 decorator 的类名表都从它派生。
- **[low/maintainability]** `8` `window.api` 在 `src/global.d.ts` 中被声明为必选属性（`api: ReadingApi`），因此这里 `!window.api` 在类型层面是“恒为 false”的条件，运行时兜底完全依赖类型声明不准确；`typeof window !== 'undefined'` 在只在浏览器 iframe 中执行的 preview.tsx 里也是多余的防御。建议把全局声明改成 `api?: ReadingApi`（渲染层已用 `window.api` 可选访问的地方会少一层欺骗），或用 `'api' in window` 明确表达“运行时可能缺失”。
- **[low/style]** `19` `controls.matchers` 的这两条正则与 Storybook 内置默认 matcher 完全一致（`color: /(background|color)$/i`、`date: /Date$/i`），属于无效的冗余配置；当前 stories 里也没有 Date 类型的 arg，这段不会生效。建议直接删除以保持 preview 配置精简；若确意要显式固定，应补充项目实际命名（如 `/(At|_at)$/` 覆盖 `createdAt`/`updatedAt`），否则它只会造成“已定制”的误解。

### `browser-extension/manifest.json`（5 条）

- **[medium/bug]** `6` **权限不足会导致 `tab.title` 读不到（收录标题退化为 URL）**

MV3 下 `tabs.Tab.title` 属于受限字段：需要 `"tabs"` 权限；`activeTab` 只授予被调用标签页的 **location（url）与 iframe src** 读取权，并不包含 title。因此 popup.js 中：
- `titleEl.textContent = active.title || '(无标题)'` → 很可能恒显示“(无标题)”；
- `params.set('title', tab.title || tab.url)`（第 20 行）→ 收录进 ThinRead 的书名会退化成 URL，属于用户可见的数据质量问题（导入条目命名错误）。

建议二选一：
1. （推荐，不扩大权限面）在已有的 `chrome.scripting.executeScript` 注入函数里同时返回 `document.title`，选区与标题一次取回，保持最小权限；
2. 若确实要显式加 `"tabs"`，注意该权限同时带来跨标签页 URL/标题（等同 history 级）访问能力，需同步更新 `browser-extension/README.md` 第 25 行与 `docs/user-manual.md` 第 751 行“扩展不读取浏览历史、只申请 activeTab 和 scripting”的隐私声明，避免声明与实际权限不一致。
- **[low/other]** `7` 缺少 `icons` 与 `action.default_icon`：工具栏按钮会退化为 Chrome 默认灰色拼图图标，且向 Chrome Web Store 上传包时会因 “Missing Icons” 直接被拒绝，影响发布流程。建议补充 16/32/48/128 图标资源。
- **[low/maintainability]** `7` **缺少图标声明（`icons` / `action.default_icon`）**

全文件未声明任何图标：以“加载已解压的扩展程序”方式安装时（README 推荐的唯一安装路径）工具栏只会显示默认拼图图标，用户在多个扩展中无法辨识 ThinRead；提交 Chrome Web Store 时更是硬性要求至少提供 128px 图标，会直接打包失败。

建议补齐图标资源与声明（同时考虑 `48`/`128` 两种尺寸）。
- **[low/maintainability]** `11` 自定义顶层键 `thinread` 不是 Chrome 认可的 manifest 属性，加载已解压扩展或上传商店时会产生 "Unrecognized manifest key 'thinread'." 警告（虽不影响运行，但会让开发者误判为拼写/结构错误）。同时 `popup.js` 中并没有通过 `chrome.runtime.getManifest()` 读取该字段，README 只是文档性描述，因此这份声明目前是“死配置”。建议：把能力声明放到独立文件（如 `browser-extension/capabilities.json`）或由 ThinRead 主进程侧维护；若确实要保留在 manifest 中，请在文档中说明 Chrome 会给出警告，避免后续误改。（其余键名 `manifest_version`/`name`/`version`/`description`/`permissions`/`action`/`default_title`/`default_popup` 拼写均正确，权限集与 `activeTab`+`scripting` 的 `executeScript` 用法匹配，无多余 `host_permissions`，符合最小权限原则。）
- **[low/documentation]** `11` **自定义顶层键 `thinread` 只是文档，不参与运行时/校验**

键名拼写检查结论：本文件所有标准键（`manifest_version` / `name` / `version` / `description` / `permissions` / `action` / `default_title` / `default_popup`）拼写均正确，无问题。

但 `thinread.capabilities` 不是 Chrome 认识的 manifest 键：浏览器会忽略它（开发者工具加载时可能提示 “Unknown manifest property”），Chrome 也不会据此做任何授权或能力协商。若 ThinRead 侧（或 `scripts/` 下的校验工具）把它当作可信的能力声明来读取，需要明确它仅是人工维护的元数据、与 popup.js 实际使用的 API（`tabs.query` / `scripting.executeScript` / `tabs.create`）没有任何强关联，容易随代码演进而失真。建议加注释说明用途，或改由 README/校验脚本单点维护。

### `browser-extension/popup.html`（7 条）

- **[medium/security]** `44` `#page-title` / `#page-url` 展示的是完全不受信的网页内容（页面自填的 `document.title` 与 URL），而这里用 `white-space: nowrap` + 尾部 ellipsis 截断：用户只能看到标题和链接的开头，恰恰是被钓鱼页伪装/真实路径被截掉的部分；同时缺少 `dir="ltr"`，恶意标题里的 RLO/LRO 等双向控制字符可以把显示顺序反转（bidi 文本伪造），让用户在确认「要收录哪个页面」时误判。由于点击后会直接生成 `thinread://` 深链交给外部协议处理，这里等于唯一的确认环节。建议加 `dir="ltr"`（并在 CSS 里 `unicode-bidi: isolate`），同时把完整值放进 `title` 属性以便悬浮查看，URL 过长时优先保留 host 段。
- **[medium/bug]** `47` 这三个按钮在 HTML 中默认都是可点击状态，但 `popup.js` 里 `tab` 只有在 `init()` 成功（`chrome.tabs.query` 返回结果且 URL 匹配 `^https?:`）后才被赋值。因此存在两类必然出错的路径：
1. `init()` 中 `await chrome.tabs.query` / `await chrome.scripting.executeScript` 期间（popup 打开的几百毫秒窗口），用户点击「收录整页」或「复制收录链接」；
2. `init()` 提前 return 的失败分支（当前标签页不是网页，只调用 `setStatus` 提示，不禁用按钮），此后按钮永久可点。
这两种情况下 `buildLink()` 会执行 `tab.url`（`tab` 仍为 null）抛出未捕获的 TypeError，按钮点击没有任何反馈，「复制收录链接」分支里 `await navigator.clipboard.writeText(link)` 也不会执行，状态行仍停留在旧文案。
建议：初始态统一加 `disabled`，`init()` 拿到有效 tab 后再启用「收录整页」「复制收录链接」；失败分支保持全部禁用。另外 `openThinRead()` 开始时应先禁用所有按钮，避免快速重复点击「收录整页」触发多次 `chrome.tabs.create`，造成重复打开 thinread:// 标签页/重复收录。
- **[medium/bug]** `47` 三个操作按钮中只有 `capture-selection` 默认 `disabled`，而 `init()` 是异步的：
1) 在 `chrome.tabs.query` 返回之前点击「收录整页」/「复制收录链接」，`popup.js` 中 `buildLink()` 会读取 `tab.url`，此时 `tab` 仍为 `null`，直接抛 TypeError（未捕获的 Promise rejection），用户看不到任何反馈；
2) 当活动标签页不是 http(s)（如 `chrome://`、PDF 查看器）时，`init()` 只写了错误状态、并未禁用按钮，点击同样会崩溃，并且 `copy-link` 里的 `await navigator.clipboard.writeText()` 也没有 try/catch；
3) 按钮一直可用也无法防止重复点击导致重复发出 `thinread://capture?...` 深链（重复收录/重复导入同一本书）。
建议与 `capture-selection` 保持一致：默认 `disabled`，由 `init()` 校验成功后再启用，并在 `openThinRead()` 期间临时禁用提交按钮。
- **[low/other]** `19` 辅助文案字号偏小、对比度接近临界：`#6f6d62` 在 `#f4f3ee` 上约 4.7:1、在 `#fbfaf5` 上约 5.0:1，刚好卡在 WCAG AA 下限，而 10px / 10.5px 的字号在 320px 宽的 popup 里可读性很差（低于常用 11–12px 下限），错误提示同样只有 10.5px，用户在点击失败时很容易忽略。另外 `.status.error` 仅靠颜色区分状态，没有前缀符号。建议次要文案统一到 11px、正文/状态 12px，并把灰色列值调深（如 `#5b5950`，约 6.3:1）。
- **[low/maintainability]** `41` 所有 UI 文案（标题、提示、按钮、`lang="zh-CN"`）都硬编码在中文字面量里，而 `manifest.json` 既没有 `default_locale` 也没有 `_locales/`，与主项目 `src/locales` 的多语言体系不一致。这类扩展 popup 文案后续要改（例如增加英文、或修改「整页会作为一本书导入」这类涉及导入语义的承诺）时需要同时改 HTML 与 `popup.js` 里写死的 `setStatus('…')` 字符串，容易漏改。若产品确认只面向中文用户，可保留现状，但建议在 README 里明确「扩展仅中文」这一约束；否则应改用 `chrome.i18n.getMessage('...')`（HTML 中可用 `__MSG_xxx__`/JS 填充）统一文案来源。
- **[low/maintainability]** `50` 状态区域有两个可访问性问题：
1. `role="status"` 与 `aria-live="polite"` 语义重复（role=status 已隐含 polite），保留一个即可；更重要的是错误提示（如「当前页面不是网页，无法收录。」「无法直接打开 ThinRead…」）走高优先级播报更合适，建议失败时切到 `role="alert"`（或单独一个 alert 容器），否则读屏用户可能在按钮已禁用/无响应后才听到 polite 播报。
2. 错误态仅靠 `.status.error` 的前景色（#a64232 vs #f4f3ee）区分，且 `font-size: 10.5px` 在 320px 宽的 popup 里过小；建议同时给出图标/前缀文案（已有“无法”字样，可保留）并把最小字号提到 11px 以上，与 `.hint` 保持一致的字号阶梯。
- **[low/security]** `51` popup.html 未声明任何 CSP，`manifest.json` 里也没有 `content_security_policy.extension_pages`，目前完全依赖 Chrome MV3 的默认策略（`script-src 'self'; object-src 'self'`）。默认值虽然能挡住内联脚本，但一旦后续有人在本文件里加一行 `<script>…</script>` 或引用远端脚本/样式，就不会有任何显式约束提示，且 `executeScript` 注入回来的选区文本、标签页 title/url 都是攻击者可控数据（当前 `popup.js` 用 `textContent` 写入是安全的，这里请保持不要改成 `innerHTML`）。
建议显式加一行受限 CSP，把“只允许扩展自身脚本、禁止内联与 object”固化为文档化约束。

### `browser-extension/popup.js`（10 条）

- **[critical/bug]** `17` **空指针缺陷**：`tab` 初始为 `null`，只有在 `init()` 成功取得活动标签页后才赋值。当 `init()` 提前 return（非 http(s) 页面）、`chrome.tabs.query`/`executeScript` 抛错，或用户在 `init()` await 完成前就点击按钮时，`buildLink()` 会直接读取 `tab.url` 抛出 `TypeError: Cannot read properties of null`。由于该调用来自事件监听器，异常不会被任何 try/catch 捕获，用户看到的是状态栏仍停留在“当前页面不是网页”之类的提示却什么都不发生。建议在函数入口做空值守卫并给出提示。
- **[high/bug]** `17` **空指针风险（高）**：`tab` 初始为 `null`，而 `init()` 在非网页场景（`!active` 或 URL 不是 http/https）会提前 `return`，此时只更新了状态文案，`capture-page` 与 `copy-link` 两个按钮在 HTML 中并未 disabled（只有 `capture-selection` 是 disabled）。用户点击“收录整页”或“复制收录链接”时会在 `tab.url` 处抛出 `TypeError: Cannot read properties of null (reading 'url')`，且该异常发生在事件回调里不会被任何 catch 捕获，表现为“点了没反应”，没有任何反馈。

建议：在 `buildLink` 入口做防御性判空，并在 `init()` 的提前返回分支里把按钮置灰。
- **[high/bug]** `22` **静默截断导致内容丢失（高）**：`slice(0, 20000)` 会把选区裁掉而不告知用户，用户以为“选中段落已存成高亮”，实际只入库了前一段，属于笔记管线的静默数据丢失。更严重的是长度上限设定不合理：20000 个中文字经 `URLSearchParams` 百分号编码后每个字符最多膨胀到 9 字节（约 180KB+），而自定义协议 URL 在交给外部 handler 时受操作系统命令行长度限制（macOS ARG_MAX / Windows CreateProcess 8191 字符），很可能整体失败或被截断。

建议：把上限降到安全值（如 2000 字符量级并考虑编码后长度），并在发生截断时明确提示“选区过长已截断”；长期方案是改用 `chrome.runtime.sendMessage` 走 background/native messaging 传输正文，而不是塞进 URL。同时 `selection.trim()` 被重复计算，建议提取为局部变量。
- **[high/bug]** `38` `init()` 整体没有 try/catch，而调用处写成 `void init()`，因此 `chrome.tabs.query(...)` 一旦 reject（权限缺失、窗口状态异常等）会成为未处理的 Promise rejection，页面标题会永久停留在 `popup.html` 里的“读取中…”，用户得不到任何错误反馈。建议在 `init()` 内部包裹 try/catch 并调用 `setStatus` 给出可理解的中文提示，或在调用处 `.catch(...)`。
- **[high/bug]** `40` `init()` 在检测到不是网页时只写了状态文案就 return，没有把 `pageButton` / `copyButton` 置为 disabled，导致这两个按钮仍然可点；点击后会走到 `buildLink()` 触发上面提到的 `tab` 为 null 崩溃。建议在 return 前显式禁用相关按钮（`selectionButton` 本身默认 disabled），让 UI 状态与提示文案一致。
- **[high/bug]** `61` 复制按钮的异步处理没有任何错误处理，违反“异步函数必须做错误处理并给出用户友好提示”的约定。若 `navigator.clipboard.writeText` reject（无焦点 / 权限被拒 / 非安全上下文），`setStatus('收录链接已复制。')` 不会执行且异常未捕获，用户无从判断是否复制成功；同时 `buildLink(false)` 在 `tab` 为 null 时会抛 TypeError。建议同样加 try/catch，并在链接为空时提前返回。
- **[medium/other]** `22` 两处问题：1) `20000` 是与业务相关的硬编码上限，直接内联在表达式中，缺乏说明且难以调整，建议抽成带注释的常量（如 `MAX_SELECTION_LENGTH`）并与 ThinRead 侧接收协议的限制保持一致；2) 该上限按字符数截断，但 `URLSearchParams.toString()` 会对非 ASCII 做百分号编码——中文一个字 3 字节 → 9 个字符，20000 个汉字会生成约 18 万字符的 URL。`thinread://` 通过外部协议处理器以命令行参数传给 Electron，极易触碰 Chrome/操作系统对 URL 或 argv 的长度限制（macOS ARG_MAX 约 256KB），表现为静默打开失败或参数被截断，属于潜在数据丢失。建议按编码后字节数限制（并预留 headroom），超长时改为“先由扩展把选区写入本地/由主进程按引用读取”的方案。
- **[medium/bug]** `26` **重复触发 + 魔法数字（中）**：
1. 这里没有做防重入：连点“收录整页”会调用 `chrome.tabs.create` 多次，向 ThinRead 发起多次同一 URL 的收录请求，可能在本地 SQLite/笔记管线里产生重复书目或重复高亮。建议在处理期间禁用三个按钮（或在函数入口判断 `currentLink === link && 正在处理中` 则直接返回）。
2. `900` 为魔法数字，建议提取为具名常量（如 `const POPUP_CLOSE_DELAY_MS = 900`）并加注释说明“留出系统外部协议授权弹窗的时间”，否则后续维护者容易误删导致授权弹窗被连带关闭。
- **[medium/bug]** `32` `openThinRead` 的兜底路径本身也可能抛错：`navigator.clipboard.writeText` 在扩展 popup 中经常失败（文档失去焦点、用户拒绝剪贴板权限、Chrome 要求 transient user activation，例如 `tabs.create` 打开外部协议后焦点已转移）。这里的异常发生在 catch 块内，会直接冒泡成未处理 rejection，状态栏不会显示“链接已复制”，用户误以为已复制进而丢失收录链接。建议对剪贴板写入再包一层 try/catch，失败时降级为展示链接/提示手动复制。
- **[medium/bug]** `32` browser-extension/popup.js 多处异步错误路径缺少捕获或兜底：navigator.clipboard.writeText 在 focus、permission、nonsecure 场景可能 reject，并位于 catch 分支内形成未处理 rejection；init() 使用 void init()，chrome.tabs.query 抛错或 DOM 元素缺失时不会更新状态，popup 卡在读取中。建议对剪贴板和 init 分别 try/catch，输出可读状态；必要时展示可手动复制的链接。

### `docs/user-manual.html`（21 条）

- **[high/security]** `878` 整库导出和文件夹同步快照会包含 settings.json，而 settings.json 内可能携带服务商 API Key、Readwise Token、千问 TTS Key；钥匙串不可用时还可能包含明文密钥。未填口令时这些备份/同步包是普通 zip，会把凭证同步到 iCloud Drive、Dropbox、NAS 等位置；填口令也只是可选加密。手册应明确提醒凭证会随备份或同步快照外流，并给出安全默认，例如同步必须填口令，或同步前移除、清空 Key。
- **[medium/security]** `-` 「使用本地 Ollama 时，文本不出设备」是一个无条件的隐私承诺，但 4.3/4.4 又允许用户自由编辑 Base URL。若用户把 Base URL 改成远程网关（或在 Ollama 里挂载远端模型），文本实际会出设备。建议加限定条件，避免构成过度承诺。
- **[medium/maintainability]** `1` 该 HTML 是 `scripts/build-manual.mjs`（`pnpm manual`）从 `docs/user-manual.md` 生成的产物（脚本第 163 行 `fs.writeFileSync('docs/user-manual.html', html)`），却被提交进仓库。风险：① 任何人在此文件上的手工修改都会在下次生成时被静默覆盖；② `check:docs` 只扫描 `README.md` 与 `src/assets/user-manual.md`，`pnpm verify` 无法发现 HTML 与 Markdown 的内容漂移。建议在文件顶部加 `<!-- 由 pnpm manual 自动生成，请勿手工编辑，修改请改 docs/user-manual.md -->`，并在 `check-docs.mjs` 中增加 md/html 同步校验（或把 HTML 加入 .gitignore）。
- **[medium/security]** `186` 面向用户的文档直接给出可粘贴执行的 `xattr -dr com.apple.quarantine`，会递归清除整个 app bundle 的隔离标记，等同于对该目录永久关闭 Gatekeeper 校验（后续被替换的可执行文件也不再提示）。对手册而言这是偏危险的操作指引：应先只建议「右键 → 打开」或在「系统设置 → 隐私与安全性」中允许，把 `xattr` 作为最后手段，并明确“仅在你确认安装包来自可信来源时才执行”；此外该命令在 §15.1 重复出现，建议只保留一处并交叉引用，避免两处说明日后不一致。
- **[medium/security]** `190` 手册在多个位置直接给出 xattr -dr com.apple.quarantine 移除隔离属性命令，但缺少统一的安全前提。该命令会递归移除整个 app bundle 的 quarantine 标记，相当于关闭 Gatekeeper 对该应用的后续防护。应在所有出现该命令的位置统一补充：仅对官方渠道取得并校验过 SHA-256 的安装包执行；不要使用 sudo；该命令不能替代签名和公证；执行后不要长期保留已移除隔离属性的状态。
- **[medium/documentation]** `243` Key 存储说明与实际实现不符：electron/settings.ts 使用 safeStorage 派生密钥，密文写在 settings.json；钥匙串不可用时会把明文写进同一个 settings.json，而不是回退到另一个 0600 本地文件。手册里的 0600 权限不能防止同账户进程或备份读取，且 不会明文写入数据库 的说法容易误导。应明确说明明文可能位于 settings.json，提醒用户不要复制或上传该文件，并说明修复钥匙串后需要重新填写全部 Key，包括 Readwise 和千问 TTS Key。
- **[medium/security]** `244` 文档对 API Key 回退存储与备份范围描述不准确，且缺少泄露风险提示：当前实现中 electron/settings.ts 在钥匙串不可用时会把明文 Key 写入同一个 settings.json（仅 0600 权限），不是另一个本地文件；同时 electron/backup.ts 会把 settings.json 包含进备份、整库导出和同步快照，因此未设置口令的普通 zip 会包含各服务商 API Key 和 Readwise Token。建议将文案改为“明文写入 settings.json”，并在隐私边界章节新增说明：快照/备份包含设置与已保存 Key，应视为机密文件、优先设置口令加密，换机后旧快照需重新填写 Key；同时提醒该文件会随 iCloud/Dropbox/NAS 备份一起复制，明文 Key 可能外泄。
- **[medium/security]** `523` 手册明确允许 http 目录地址 + 用户名密码走 Basic Auth，而 Basic Auth 凭据仅在 TLS 下才是密文；填 http 地址时用户名/密码会明文过网。同时没有说明这组凭据是否落盘、是否随整库导出/同步快照一起被带走（与 14.2 的漏洞叠加）。建议限定「仅推荐 https 书库」并说明凭据存储位置。
- **[medium/documentation]** `675` 手册中多处仅说明删除笔记或生成内容后可恢复，但没有写明保留期。实现中笔记、书籍、内容库已删除项通常保留 30 天，并在应用启动时自动清理；应统一补充 30 天上限，避免用户误以为回收站可无限期恢复。
- **[medium/bug]** `881` 备份/恢复的数据风险边界没写全，与实现相比缺三项：①口令加密快照忘记口令后无法找回（口令不落盘），手册未声明“口令不可恢复即快照不可恢复”；②整库「恢复」是替换当前库，只提到会先做安全备份，未说明替换后本地新增内容如何找回、保留多久；③跨机器恢复时 safeStorage 加密的 Key 必然解不开（实现只提示重填），这里只写了“部分 Key 无法解密，设置页会提示重新填写”，没说明重填前所有依赖 Key 的功能（读薄/成稿/问答/TTS）会直接失败。建议补齐这三点。
- **[low/security]** `5` 页面有大量指向各服务商控制台、ollama.com、readwise.io 等第三方站点的外链，未做任何 Referer 限制；与本项目「本地优先、隐私边界清晰」的定位不符（阅读行为与来源页会泄露给第三方）。建议加一行 meta 全局关闭 Referer。
- **[low/maintainability]** `130` 文中承诺“可以直接跳到需要的章节”，但全文 17 个 h2 只有 id、没有任何目录或返回链接，长文档（含 12 张截图）只能靠浏览器自带查找；同时缺少「本手册版本/对应应用版本」字段，文档与实现容易脱节（例如缓存 14 天、回收站 30 天等硬编码数字已出现偏差）。建议在 h1 后加一个锚点目录，并标注对应手册版本号。
- **[low/documentation]** `205` 同一文件的 §5.1 声明支持“EPUB、PDF、MOBI、AZW3、DOCX、HTML、Markdown、TXT”，而这里的快速上手清单漏了 AZW3。手册内两处格式列表不一致，后续增删格式时容易只改一处。建议两处统一（或此处只写“见 §5.1 支持格式”）。
- **[low/documentation]** `205` 支持格式清单与 5.1 节不一致：这里缺少 AZW3。两处清单后续极易各自漂移，建议只在一处维护（或改为引用 5.1），避免用户按 2.3 判断 AZW3 不被支持。
- **[low/performance]** `474` 本手册内嵌 12 张全宽 PNG 截图（CSS 中 img 为 width:100%），均未加 loading="lazy"，也没有显式 width/height。单页长文档下首屏会一次性拉取全部截图，且图片解码时会反复触发重排（CLS）。建议给正文截图加 loading="lazy" decoding="async" 与尺寸属性，并考虑提供 WebP/压缩版本。
- **[low/documentation]** `557` 按钮枚举与实际 UI 不一致：`src/lib/enhance-code-blocks.ts` 渲染的操作是「检查 / 修复 / 理解 / 复制」四个，而本条开头只列了“检查、理解和复制”，随后又在同一句里解释「修复」的行为，读者会找不到该按钮。建议把开头的枚举补全为四个按钮，并统一「检查 → 修复 → 理解」的描述顺序。
- **[low/maintainability]** `715` 本标题与 §7.7「模型对比」重名，且两处的要点（不覆盖、存入内容库、打开行级 diff、消耗一次调用、演示模式不显示入口）几乎重复。重复内容在生成式文档里会成倍增加维护成本，也容易在日后只改一处导致说法冲突。建议保留一个概念章节（§7.7），此处只说明“成书范围与章节范围的差别”并链接到 §7.7；如必须并列，标题应区分，例如“8.5 成稿模型对比”。
- **[low/documentation]** `822` 用户手册里引用了另一个内部/关联项目名 “english-penpal”，对读者没有信息量，还会造成“这是不是同一个团队产品/是否也要装”的困惑，并让本手册与该项目的命名产生耦合。建议删除或改为中性描述（如“与项目内其他语音功能使用同一套百炼 TTS 接口”）。
- **[low/documentation]** `822` 「与 english-penpal 同款」引用了内部/其他项目名，最终用户无法验证也无从查找，属于内部信息泄漏到用户手册；13.1 的 <code>pnpm check:extensions</code>、manifest 能力声明也是开发者向内容混在用户手册里。建议删除或移到面向开发者的文档。
- **[low/documentation]** `843` 语义索引（`electron/semantic.ts` 使用 `@huggingface/transformers` + 模型 `Xenova/bge-small-zh-v1.5`）首次启用时需要从网络（默认 `HF_ENDPOINT`/hf-mirror.com）下载嵌入模型，这与 §1.2「不经过页边的服务器」、§14.4「演示模式不联网」等“本地优先”表述放在一起容易被读者理解为完全离线可用。手册也从未说明语义索引在哪里开启、失败/离线时会怎样降级。建议补充：需要联网下载模型、模型来源、以及下载后推理完全在本机进行（正文不外传）。
- **[low/other]** `845` 文档结构问题：本应属于同一份“功能说明”的列表被中间的 `<p><img></p>` 打断，形成两个独立 `<ul>`，其中“搜索”独占一条列表，语义层级被破坏（列表编号/缩进在部分辅助技术与打印排版下会不一致）；另外全篇数据表格的 `<th>` 均未加 `scope="col"`，读屏时表头与单元格无法对应。建议把截图移到所属条目内部或列表之后，并为表头补 `scope`。同时 §2.2 的构建命令清单未列 `dist:win` / `dist:linux`，与 §15.13 的描述不呼应，可一并补齐。

### `electron/ai/book-compose.ts`（12 条）

- **[medium/bug]** `89` 缓存 TTL 判断存在两个问题：1) `Date.parse(entry.createdAt)` 对非法时间串返回 `NaN`，`Date.now() - NaN > COMPOSE_CACHE_TTL_MS` 为 `false`，于是 createdAt 损坏的条目会被当作“永不过期”直接返回，TTL 失效；2) 过期条目只是返回 null，文件仍留在磁盘上，只有超出 `COMPOSE_CACHE_MAX_FILES` 时才被 mtime 清理，长期会积累无效缓存。另外返回值被强转为 `T` 未做结构校验，若缓存内容是 `{}` 或字符串，`finalEdit`/`frameLongBook` 会把缺字段的对象原样返回，最终在下游抛出“合并结果为空”这种误导性错误。
- **[medium/bug]** `172` `fastTrack` 分支是恒假的冗余条件（死逻辑）：`mode === 'fast'` 时 `finalEditorChars` 返回 24_000，与 `SINGLE_PASS_CHARS = 24_000` 完全相同，因此 `fastTrack === true` 必然蕴含 `sourceChars <= SINGLE_PASS_CHARS === true`，`|| fastTrack` 永远不可能额外生效。如果原意是“快速档允许更大的单次终审阈值”，应让 `finalEditorChars('fast')` 大于 `SINGLE_PASS_CHARS`（例如用独立的 `FAST_SINGLE_PASS_CHARS` 常量），否则请直接删掉 `fastTrack` 变量与 `|| fastTrack`，避免误导后续维护者以为快速档有特殊通道。
- **[medium/bug]** `216` `Promise.all` 在某个 worker 抛错时只会让聚合 Promise 拒绝，其余正在运行的 worker 不会被取消：它们会继续发起模型请求（继续计费）、继续写入 `sections` 并调用 `args.onProgress` 上报“正在整理第 N/M 组”，在调用方已经认为本次合并失败之后仍产生副作用。建议在 catch 分支中用一个内部 `AbortController` 主动终止兄弟请求（并把它 linked 到 `args.signal`），或改用 `Promise.allSettled` + 统一汇总错误，保证“失败即停止”。
- **[medium/performance]** `280` `splitBatches` 只按“累加超过 BATCH_CHARS 就切批”工作，从不拆分单个 source：若某一章读薄稿本身远超 12_000 字（例如 PDF/微信读书导入的长章节、或读薄稿未生效的原始正文），该章会独占一个批次并把全文一次性塞进 `rewriteBatch` 的 prompt，导致单请求 token 与费用不可控，且 `maxOutputTokens` 与 `maxTarget` 也会跟着线性膨胀。建议在成稿入口对超长 source 做一次保护（按段落/标题切片成多个 batch，或在超过硬上限时给出明确错误提示），而不是让它原样进入模型请求。
- **[medium/security]** `405` `args.options` 来自渲染进程 IPC，属于不受信任输入；`VOICE_RULES[args.options.voice]` 没有兜底，一旦 voice 为 `undefined` 或枚举外的值，prompt 中会拼出字面量“语气：undefined”，静默降低成稿质量且难以定位。`length` 同理（非 'tight' 会被当作 full）。建议在此处（以及 `frameLongBook` 中相同写法）加校验或默认值：`VOICE_RULES[args.options.voice] ?? VOICE_RULES.calm`，并在 IPC 入口做一次 options 归一化。
- **[low/style]** `27` 按项目规范禁止嵌套三元表达式：此处 `deep/fast/standard` 三值映射可读性差，同样的写法还出现在 `composeConcurrency`（2/4/3）、`outputTarget`（0.55/0.82）以及 `rewriteBatch` 的 `lengthRatio`（0.52/0.68/0.9）。建议改为 Record 映射表或 switch，并让这些与模式绑定的阈值集中声明，便于统一调参。
- **[low/bug]** `102` 写入缓存不是异常安全的：`writeFile(temp, ...)` 或 `rename(temp, file)` 失败（磁盘满、序列化抛错、并发重命名失败）会留下 `${file}.${process.pid}.tmp` 残片，而 `pruneComposeCache` 只筛选 `.json` 文件，这些临时文件永远不会被回收，长期运行会在缓存目录持续堆积。建议在 finally 中对 temp 做 `unlink().catch()` 清理，并让 prune 一并清理超期的 `*.tmp`。另外 `${process.pid}.tmp` 在同进程内对同一 key 并发写入时会互相覆盖，建议加上随机后缀。
- **[low/maintainability]** `135` 压缩比例 0.55 / 0.82 以魔法数字形式硬编码在 `outputTarget`，而 `lengthRule` 的提示语里又各自重复了一遍 “55%”“82%” 字面量；两处一旦不同步（例如把 tight 改成 0.6），发给模型的说明会与 `target` 计算结果自相矛盾，直接影响成稿长度控制。建议把比例提为具名常量（如 `LENGTH_RATIO = { tight: 0.55, full: 0.82 }`），提示语用 `${Math.round(ratio * 100)}%` 派生。此外 `sourceChars` 在 `finalEdit`/`frameLongBook` 中各自对 `args.sources`（含被过滤掉的空内容章节）重复 reduce，建议复用 `composeBook` 已算好的值并传入。
- **[low/bug]** `341` 两次重试共用同一个 `linkedController(args.signal, REQUEST_TIMEOUT_MS)`，180s 超时预算被 attempt 0 和 attempt 1 共享。当第一次返回超长内容耗时接近 180s 时，第二次请求创建时 `controller.signal` 已经 aborted，会立即抛错并落入 `rewriteBatch` 外层 catch，使“再压一轮”的重写实际上从未执行，最终退化成本应被压掉的超长稿。建议把超时改为每次尝试独立（在循环内部创建 controller），或让总预算 = 单次超时 × 尝试数。
- **[low/test]** `373` 这里的 `return ''` 是不可达代码：循环内 `if (section.length <= maxTarget || attempt === 1)` 在最后一次尝试必然为真并 return，循环正常结束后不可能走到这里。它同时掩盖了一个真实风险——若将来 `attempt === 1` 条件被改动使该分支可达，返回的空串会被 `sections.filter(Boolean)` 静默丢弃，该组章节正文直接消失而不报任何错。建议删除不可达语句，或改为显式 `throw new Error('批次改写未产生正文')`，让失败可观测。
- **[low/bug]** `524` 对模型输出中的 `<<<END>>>` 分隔符没有任何校验：如果模型漏写或写错该标记，`split` 只返回一个元素，`tail` 取默认值 `''`，成稿会静默缺失结尾段落（而 prompt 明确要求“结尾 2–3 段落到具体判断”）；同时如果模型无视“不要输出正文”的约束把正文也写进 head，就会与后面的 `draft` 重复一遍。建议检测 `raw.includes('<<<END>>>')`，缺失时用 `fallbackTitle` + 兜底结尾，或对分隔符做更宽松的匹配（如正则 `<<<\s*END\s*>>>`）。
- **[low/maintainability]** `604` `promptVersion` 在这里硬编码为 `'compose-v4-demo'`，而文件顶部的真实版本常量是 `COMPOSE_PROMPT_VERSION = 'compose-v5'`。版本号已与实际 prompt 脱节：任何基于 promptVersion 做“旧稿提示重生成/迁移”的逻辑都会被这个陈旧的 v4 标签误导。建议复用常量派生，例如 `${COMPOSE_PROMPT_VERSION}-demo`。

### `electron/ai/classify.ts`（11 条）

- **[high/bug]** `129` `head` 只有前 800 字符，任何**正文**章节只要顺带提到“优惠/促销/课程/招生/公众号”就会被判为 `ad`，置信度固定 0.88 ≥ 0.75，进入 `AUTO_HIDE`。而 `hidden = 1` 的章节会被搜索、阅读进度、导出、翻译、笔记聚合全链路排除（`electron/import.ts:50` 甚至专门给“全部被隐藏”做了兜底），等于静默删除正文。

建议：(1) 广告类只在短页（如 `chars < 1500`）或标题命中时才成立；(2) 把 `confidence` 压到自动隐藏阈值以下，只作为“建议”而非默认隐藏；版权分支的 `/(版权|ISBN)/i.test(title)` 同理未锚定，会把《ISBN 与版权管理》这类正文标题判成版权页，建议加 `^` 锚定。
- **[high/bug]** `277` 这个 `throw` 位于批次循环内部：只要某一（可能是最后一）批的 JSON 解析失败，就会抛出异常，`classifyChapters` 的 catch 会把**整本书**回退到本地规则，前面若干批已经成功、也已经消耗了 token 的 AI 结果全部被丢弃。结合下面的重试逻辑（重试会重发整批 payload），失败一批的实际代价接近“全量重跑 + 全量回退”。

建议按批容错：单批失败时记录该批使用启发式结果并累积错误信息，只有全部批次都失败才整体报错，例如：
- **[medium/maintainability]** `20` `CHAPTER_KINDS` 与 `shared/types.ts:41` 的 `ChapterKind` 是两份独立维护的字面量清单，靠 `kind: item.kind as ChapterKind` 断言强行对齐。一旦 shared 类型新增/重命名一种 kind（例如加 `appendix`），这里编译不会报错，只会在运行时把合法值静默丢弃（参见 `parseClassifyJson` 的 safeParse），`kindLabel` 的标签表也会同步漂移。

建议加一条编译期双向校验，并把标签表类型化：
- **[medium/bug]** `79` 百分比形式的置信度很常见（模型返回 `90`、`100`）。当前实现直接把大于 1 的值钳到 `1`，等价于“绝对确信”，会让 `unknown`/`ad`/`nav` 立刻满足 `shouldAutoHide` 的阈值而被自动隐藏——这与“不要过度删除”的 prompt 约束相矛盾。

建议识别 >1 的量纲并按百分比换算，无法判定时给保守默认值：
- **[medium/bug]** `83` 模型的 `kind` 只要有一行落在枚举外（很常见：`"body"`、`"正文"`、`"toc"`、`"other"`），`classifySchema.safeParse` 就会整体失败，函数返回 `null`，从而触发一次额外的重试调用，仍失败则整本回退本地规则。为了单行的脏值牺牲整批结果，属于不必要的脆弱性。

建议在 map 阶段就过滤/归一化非法 kind：
- **[medium/performance]** `153` `garbledRatio` 分子按 code point 计数、分母却用 `text.length`（UTF-16 长度）：文本含 emoji、CJK 扩展 B 等代理对时比率会被系统性低估，乱码页更可能逃过检测。同时它对整章文本逐字符遍历，配合 `looksLikeTableOfContents` 对全文 `split('\n')` + 逐行正则，全部在 `chapters:classify` IPC handler 里同步执行（该 handler 还会一次性把所有章节正文读进内存），大书会阻塞 Electron 主进程。

建议：分母改用 code point 计数，并对扫描长度设上限（乱码/目录判断只看前 N 千字即可）。
- **[medium/performance]** `230` 批次之间是彼此独立的（各自 prompt 与解析），这里串行 `await` 使总耗时线性叠加：120 章 = 10 批，每批最多 1 次重试，每次 `AbortSignal.timeout(60_000)`，最坏情况约 10~20 分钟，且没有一个**整体** deadline / 成本上限。IPC 调用会长时间挂起，渲染层只有 `classifying` 布尔态，用户极易中途重复触发（重复计费）。

建议：小并发（如 p-limit 3~4）+ 总耗时/总 token 预算封顶，并把已完成的批次结果透出（见上一条评论）。
- **[medium/performance]** `236` 这里为了取前 180 字符的摘录，先对**整章全文**执行 `replace(/\s+/g, ' ')`，正则要扫描并重建整段字符串（一章可达数十万字，最多 120 章）。这是纯粹的浪费：多余的空白只影响摘录内容，不影响后面的字符。

建议先切片再做归一化，并留一点余量：
- **[low/maintainability]** `115` 本节判定阈值（800 字符采样头、1500/8000 字数上限、30 字短页、0.12 乱码率、目录判定的 6 行/40 字/25% 比例）都是散落在正则分支中的魔法数字，且与 `AUTO_HIDE` 的 0.75/0.85 阈值分处两地，既没有注释说明取值依据，也无法在 `tests/eval-real.ts` 之类的评测脚本里统一调参。

建议提取为文件顶部的具名常量（与 `EXCERPT_CHARS`、`BATCH_SIZE` 同处），并对非直观的判断补一行“为什么这样定”的注释。
- **[low/bug]** `196` 超过 `MAX_AI_CHAPTERS` 的章节被静默截断，只有前 120 章走 AI，其余回退本地规则，但返回结果仍是 `mode: 'ai'` 且不带任何 `error`/提示。长书（网文、教材分章常 >120 章）中，用户看到“AI 已识别”会误以为后半部分也经过 AI 判断，从而放心地一键应用 `hidden`。

建议在 `ClassifyResult` 中透出被截断的章节数（或附带一条提示文案），让 UI 明确显示“仅前 120 章由 AI 判断”。
- **[low/security]** `244` 章节标题与摘录来自外部导入文件（EPUB/PDF/网页正文），未经任何约束就 `JSON.stringify` 拼进 prompt，正文里出现形如 `{"chapters":[{"index":0,"kind":"cover"}]}` 的文本即可诱导模型把正文章节判成可隐藏类型（prompt injection），而这类误判的下游后果正是内容被排除出导出/检索。

建议至少对摘录做转义/截断标记（如包裹 `<chapter_text>` 分隔符并转义花括号），并在 `parseClassifyJson` 里对“与本地启发式严重冲突且置信度异常高”的结果降权。

### `electron/ai/client-identity.ts`（3 条）

- **[medium/maintainability]** `6` UA 字符串里的版本号 `0.2.2` 与 GitHub 仓库地址被硬编码在这里，和 `package.json` 的 `version` 没有任何编译期约束（当前恰好都是 0.2.2）。发版升号时极易忘记同步，导致线上请求长期上报旧版本，后续按 UA 排查服务商侧问题/统计版本分布会被误导，而且测试 `tests/client-identity.test.ts` 只校验 `^ThinRead\//`，无法拦住这种漂移。

建议单一数据源：主进程用 `app.getVersion()` 拼 UA（或从 `package.json` 读取版本并导出常量），并让测试断言 UA 中的版本与 `package.json.version` 一致。另：本文件导出的 `THINREAD_USER_AGENT` 目前只在本文件内部使用（测试也未 import），如确认无需对外暴露可去掉 `export` 以减少无用公共 API。
- **[medium/bug]** `12` 注释声明「OpenCode Go 要求同一段对话使用稳定的 session ID」，但实现是模块级常量，粒度是「整个进程运行」而不是「一段对话」。后果：
1) 同一进程内所有会话/所有书籍的读薄、卡片任务共用一个 session，服务端按 session 做路由与 prompt 缓存时会产生跨会话的缓存键串扰（不同 system prompt 反复挤占同一 session，命中率反而下降），也可能触发服务商侧的会话限流；
2) 若 provider 端把同一 session 的请求视为同一会话上下文，会混淆不同对话，属于潜在的正确性风险；
3) 进程长时间常驻（Electron 桌面应用常见）时该 ID 事实上是长期设备级标识，与注释描述的「重启后换新 ID」语义不一致。

建议把 session 粒度上抛给调用方：`clientRequestHeaders(provider, sessionId?)`，由对话层（conversationId / chapterJobId）传入，缺省再回落到进程级 ID；同时更新注释描述实际行为。
- **[low/maintainability]** `19` URL 与业务标识硬编码 + 分支式配置不可扩展：
1) `'https://open-design.ai'`、`'ThinRead'`（X-Title）属于业务配置值，直接写死在函数体里，而 `shared/types.ts` 的 `PROVIDER_PRESETS` 已经集中维护各 provider 的 baseUrl 等元信息，这里等于出现了第二份 provider 配置源，新增/改域名时容易两处不一致；
2) 连续 `if` 分支每次接入新 provider 都要改这段逻辑，建议改为 provider → 附加 headers 的映射表；
3) `ProviderId` 里同样有 `openrouter`，而 OpenRouter 的归因/路由也依赖 `HTTP-Referer` + `X-Title`，当前只有 `opendesign` 会带上这两个头，请确认是否为遗漏（若刻意不发可加一行注释说明）；
4) `HTTP-Referer` 本身是服务商侧的自定义头名（且含拼写历史遗留），建议注释说明来源文档，方便后续核对。

### `electron/ai/code-assist.ts`（7 条）

- **[high/bug]** `77` `parseFixedCode` 对任何非空输入都保证返回非空（兜底 `return raw` 后即使剥掉前缀和围栏也基本仍有内容），因此 `askCode` 里 `if (!fixed.trim())` 的“强制再要一次”分支和后面的 `throw new Error('模型没有返回修复后的代码...')` 实际上只在响应整体为空/仅由“修复后的代码：”这类前缀构成时才可能触发，属于近乎死代码。更严重的后果是：当模型只输出了解释性散文（没有代码块、不是 JSON）时，这段散文会被当作“修复后的代码”返回，只要长度落在 `0.4x ~ 2.5x+300` 区间内就能通过校验，随后 `chapters:apply-code-fix` 会用散文覆盖用户原始 `<pre>` 代码块，造成不可逆的正文内容丢失。建议让 `parseFixedCode` 返回 `{ code, matched: 'json' | 'fence' | 'raw' }` 之类的结构（或至少在完全没匹配到代码块/围栏时返回空串），只有 `matched !== 'raw'` 时才走重试与替换逻辑。
- **[medium/bug]** `41` 两个问题：1) 当 `language` 为空时，仅凭代码里出现行首 `import`/`from`/`class`/`def` 就判定为 Python 并返回 `#`，Java/Kotlin/TS/Go 代码（`import java.util.List;`、`class Foo {`）会被误判，修复提示因此要求模型用 `#` 注释混入正文，直接产出语法非法的代码；2) HTML/XML 分支返回的是块注释 `'<!-- ... -->'`，但提示词写的是“行注释符”，模型可能只复制半截 `<!--`，破坏代码块结构。建议：内容推断只在 hint 为空且命中强特征（如 `def ...:` / `print(`）时生效，并对非 Python 语言优先走 `//`；同时把提示改为区分“行注释符 / 块注释符”，HTML 分支返回 `<!-- -->` 并注明成对使用。
- **[medium/bug]** `151` fix 模式在同一个 `run` 里串联发起了两次生成调用（各自 `timeoutMs: 120_000`），但 `abortSignal: args.signal` 是同一个信号；调用方 `chapters:code-assist` 传入的是 `AbortSignal.timeout(120_000)`（见 electron/ipc.ts:1023）。也就是说第一次调用一旦耗时接近 120s，重试请求会在发出瞬间或中途被 abort，用户得到的是无意义的超时错误，且第一次调用的 token 成本已经消耗。建议：要么把外层总超时放大到“两次调用之和”（并在本文件用注释说明预算），要么为重试单独构造一个新的 signal / 用剩余时间预算收敛第一次调用的 timeoutMs。
- **[medium/bug]** `250` 定位目标 `<pre>` 时使用 `compactCode`（删除所有空白）做等值比较，会误命中：本文件的修复提示明确包含“缩进混乱”（fix 模式），而 Python/YAML 等语言的代码块仅有缩进差异时 compact 后完全相同；同一段短代码在章节里重复出现时 `.first()` 也会拿第一个匹配块，可能把修复结果写入用户并未选中的那个代码块。建议先用 `normalizeCode($(el).text()) === normalizeCode(code)` 精确匹配，匹配不到再退到 compact 与 `includes`，并在多个候选命中时抛出“定位到多个代码块，请重试”而不是静默取第一个。
- **[medium/bug]** `259` 清理过期代码理解只删了紧邻的下一个兄弟节点。`insertCodeUnderstanding` 生成的 aside 带有 `data-code-understanding="${codeKey(code)}"`，这里应利用它：当 `<pre>` 与 aside 之间存在注释/其他元素，或章节被重新排版插入了别的兄弟节点时，`next('.code-understanding')` 删不掉旧块，而 `data-code-understood` 已被移除，下一次“解释代码”会再插入一个 aside，导致同一代码块出现重复说明并写回 SQLite。建议改为按 key 精确删除并覆盖后续兄弟，例如 `target.nextAll('.code-understanding').remove()`，或 `root.find('.code-understanding[data-code-understanding="' + codeKey(code) + '"]').remove()`。
- **[low/bug]** `31` 两处小缺陷：1) 前导围栏正则只认 `markdown|md`，遇到 ```json / ```text 时只吃掉反引号，会把语言名残留成正文首行（`codeFromJson` 的分支也依赖这类输出）；2) `.slice(0, limit)` 是静默截断，调用方只在 `finishReason === 'length'` 时追加 `MARK_TRUNCATED`，因此模型输出超长被这里裁掉时用户看不到任何“不完整”提示，可能在句子中间断开。建议改为 `/^```[a-z0-9+#.-]*\s*\n?/i`，并在 `value.length > limit` 时返回截断标记（或把 limit 交由调用方与 maxOutputTokens 统一约束）。
- **[low/maintainability]** `271` `replaceCodeBlock` 与 `insertCodeUnderstanding` 中 cheerio 包装、定位 `<pre>`、fallback 匹配、抛错的代码完全重复（且各自的 wrapper div id 不同，后续改动很容易只改一处）。建议抽出一个私有辅助函数，例如 `function locatePre(source: string, code: string): { $: CheerioAPI; root: ReturnType<typeof cheerio.load>; target: ... }`，两个导出函数复用；同时 `CodeAssistResult.html` 在这两处都可能是 `undefined`（changed=false / skipped=1），调用方需显式判空，建议在接口注释里写明语义，避免后续调用方漏判导致改动被静默丢弃。

### `electron/ai/context.ts`（6 条）

- **[medium/bug]** `20` 英文/数字 term 使用纯 `indexOf` 子串匹配，没有词边界约束：`ai` 会命中 `said`/`main`/`email`，`14` 会命中 `2014`/`ISO14`，`in` 会命中 `interesting`。由于 `queryTerms` 对拉丁词只要求 `{2,}`，这类误命中会系统性抬高无关段落（以及 `tutor.ts` 里 `relevantCards` 的卡片）得分，导致送进 prompt 的节选与问题不相关。建议对拉丁/数字类 term 增加边界判断后再计分。
- **[medium/bug]** `33` 缺少 `budget` 入参防御：若 `budget` 为 0/负数会静默返回空串（调用方 `lab.ts`/`tutor.ts` 拿到空节选却无提示）；若为 `NaN`，`used + length > budget` 与 `used >= budget * 0.9` 恒为 false，会把全部段落一次性塞进结果，等于把整章原文重发，直接造成 token 成本失控。建议在函数入口把预算规整为有限非负整数后再使用。
- **[medium/bug]** `47` 逻辑与函数注释不符且会丢失上下文：当所有段落得分为 0（纯符号查询、单字非汉非英查询、或 `queryTerms` 返回空导致 `scoreText` 恒为 0）时，此处 `picked.size > 0` 条件不成立，第一段仍会被加入 `picked`，于是后面 `if (picked.size === 0) return text.slice(0, budget)` 的兜底几乎不会触发，最终只返回 1~2 个段落，远低于调用方给出的 4000~10000 字符预算（`lab.ts`、`tutor.ts`），模型实际拿到的章节原文大幅减少。建议显式处理「全零命中」直接退回章节开头。
- **[low/maintainability]** `13` 此处所有 term 长度必然 ≥ 2（拉丁词由 `{2,}` 过滤、汉字为固定二元组），所以正则里的 `了|和|与|在|这|那` 单字分支永远匹配不到，属于死代码；同时英文常用停用词（the/and/for/what/how）以及纯数字 term 没有被过滤，仍会参与打分产生噪声。建议删掉不可达分支并补齐英文停用词，命中方式也宜用 `Set` 查找代替正则。
- **[low/other]** `25` 得分是绝对出现次数，没有按段落长度归一化：一个 800 字的冗长段落仅因为篇幅大就可能超过一个 60 字的精准段落。再叠加下面 `retrievePassages` 的贪心预算（先选高分），极易被长段落吃掉整章预算，反而挤掉了真正相关的短句。建议按长度做归一化（如 `score / Math.sqrt(长度)` 或命中率）后再排序。
- **[low/bug]** `52` 预算统计不完整：`used` 只累加段落自身长度，未计入最后 `join('\n\n')` 补上的分隔符（n 段即多 2*(n-1) 个字符），因此返回值可能超出 `budget`；同时 `budget * 0.9` 是未命名魔数，意图（提前停止填充）只能靠猜。该函数直接决定发给 AI 的上下文体量，建议把分隔符纳入预算并把比例提取为常量。

### `electron/ai/format.ts`（9 条）

- **[high/bug]** `87` **失败分段未还原 data 图片，会持久化坏图（数据丢失）**

`segments` 来自 `prepared.html`，其中所有内联图片已被 `extractDataImages` 替换成 `<img data-img-id="n">`（`src` 已被移除）。成功分段在 `formatSegment` 内部调用过 `restoreDataImages`，但这里的回退分支直接用原始 `segments[index]`，因此只要长章节有任一分段失败，最终返回的 `html` 就会残留没有 `src` 的占位 `<img>`。这个结果随后被 `formatChapterToDb` 原样 `saveChapterFormat` 写库，用户章节里的图片会永久丢失/显示为破图（且下一次排版时 `extractDataImages` 对无 `src` 的 img 处理路径也不同）。

建议回退分段也做一次还原：
- **[high/bug]** `91` **参考章节被重复计入删除量，导致“删除过多正文”校验失效**

`cleanedText` 是从 `referenceStrip.html` 得到的，即参考文献文本本来就已经不在 `original.length` 里；而 `referenceRemoved` 被硬编码 `verified: true` 后一起传进 `verifyIntegrity`，`removedLength` 又把这部分长度再减一次。对于参考文献很长的章节（注释/索引占大半章），`expected` 会被压到 0，`updated.length < expected * 0.82` 永远不成立，AI 大规模删正文也不会被发现。

建议校验时只传入模型自己声明的移除项：
- **[medium/bug]** `77` **用户取消被当成“段落排版失败”吞掉**

`formatSignal(parent)` 在用户取消时会 abort，`formatSegment` 抛出的 AbortError 落入这个 catch。多分段场景下：1) 剩余排队分段仍会继续尝试请求（每次都要走到 provider 调用才失败），取消响应被拖慢并产生额外开销；2) `console.warn` 会把取消记录成“段落排版失败”，`note` 也会写成“有 N 段没有完成，已保留原文”，而上层 `formatChapterToDb` 依赖 `signal?.aborted` 才拦住保存，错误语义在日志里被混淆。

建议区分取消与真实失败，取消时直接向上抛出：
- **[medium/bug]** `110` **超时预算不累加，实际可远大于 FORMAT_TIMEOUT_MS**

`formatSegment` 内部为首次请求和 JSON 解析重试各调一次 `formatSignal(args.signal)`，每次都是全新的 180s 窗口（再叠加 `maxRetries: 1` 的 provider 重试），多分段 + 并发 2 时长章节可能连续跑十分钟以上，而常量名与注释暗示的是单次排版上限。对本地应用而言这会占用大量 provider 调用成本并让用户界面长时间卡住。

建议以“开始时刻 + 总预算”的绝对截止时间创建信号（例如在 `formatSegment` 入口拿一个 `AbortSignal.any([parent, 剩余时间])` 并复用），重试时根据剩余时间收紧上限，同时用命名常量区分单请求超时与整体超时。
- **[medium/bug]** `337` **片段过短会造成误判“已说明删除”**

`normalizeForMatch` 会去掉所有空白与标点，`length < 4` 的门槛太低，像“参考”“1998年”这类 4 字符片段极易在正文中重复出现。下面的 `verifyIntegrity` 里只要 `paragraph.includes(snippet)` 成立就认为该段“已在移除清单中说明”，于是模型可以在 `removed` 里塞几条极短片段，让大量被悄悄删掉的段落通过校验（正文丢失）。

建议提高最小长度，并且只接受确实存在于原文中的片段用于该判定（例如 >= 12 个归一化字符）：
- **[medium/bug]** `366` **分段完整性校验实际几乎不生效**

`originalText` 是 `htmlToText` 的输出，而 `htmlToText` 只是在块级元素后 `append('\n')`（并把 `\n{3,}` 收敛为 `\n{2,}`）。对于 `<p>a</p><p>b</p>` 这类没有原始换行文本节点的 HTML，段落之间只有单个 `\n`，`split(/\n{2,}/)` 会把整章切成一个巨型“段落”。结果是 `paragraphs.length` 常为 1，而下面条件要求 `missing.length > 3`，所以“AI 漏掉正文”的检查基本不会触发，只留下长度比例检查在工作。

建议按任意换行切分：
- **[low/maintainability]** `64` **恒真三元表达式（死分支）+ 重复解析**

`cleanedText` 上一行已经等于 `htmlToText(prepared.html)`，与 `skipReferences` 无关，因此这个三元两个分支完全相同：既是永远不会改变结果的死代码，又对最长 16 万字的文档多做一次 cheerio 解析（`htmlToText` 内部会 `cheerio.load` 整篇 HTML）。另外错误文案里的“16 万字”与 `MAX_CHAPTER_TEXT_CHARS` 重复维护，改常量时容易不同步。

建议直接使用 `cleanedText`：
- **[low/style]** `176` `unknown | null` 会被 TypeScript 归约为 `unknown`，`| null` 是冗余且会误导读者以为返回值有明确的可空区分。建议直接写 `unknown`（调用方已有 `if (!payload)` 判空）。
- **[low/maintainability]** `359` **完整性阈值硬编码，语义不自明**

`0.82`、`1.15`、`40`、以及下面 `missing.length > 3 && ... > 0.1` 都是关键的数据保护参数，直接以魔数形式散落在逻辑里，既看不出业务含义，也和 `buildPrompt` 中声明的规则、`normalizeFormatPayload` 里的 style 取值范围（14-24 / 1.4-2.6 / 0.2-2）重复维护。建议提到文件顶部与 `MAX_CHAPTER_TEXT_CHARS` 等常量一起命名（如 `MIN_RETAINED_RATIO`、`MAX_GROWTH_RATIO`、`MAX_MISSING_RATIO`），并加一行注释说明容差理由。

### `electron/ai/genre.ts`（2 条）

- **[medium/bug]** `36` `GENRE_RULES[genre]` 在运行时并不保证一定有值：genre 最终来源是 SQLite（`electron/db-books.ts` 的 `mapBook` 里 `genre: (row.genre as BookGenre) || 'auto'` 只是类型断言，没有做白名单校验），一旦出现历史遗留值或未来新增/拼错的体裁，这里会返回 `undefined`，但函数签名声明的是 `string`，调用方（`notes.ts`、`book-compose.ts`、`notes-prompts.ts`、`lab.ts`）会把它直接拼进提示词模板，导致 prompt 中出现字面量 "undefined"，污染体裁约束且难以排查。建议加兜底。
- **[low/maintainability]** `3` `BOOK_GENRE_LABELS` 全仓库无任何引用（`src/` 侧使用的是 `src/lib/genres.ts` 的 `BOOK_GENRE_OPTIONS` / `bookGenreLabel`），属于死代码；同时它与 `src/lib/genres.ts` 的中文名列表是同一份业务文案的两处硬编码，且此处未走 i18n（`t()`），后续新增体裁或改文案时很容易出现主进程与渲染层文案不一致。建议删除，或明确改为“主进程专用（如日志/错误提示）”并复用 shared 层的单一数据源。

### `electron/ai/jobs.ts`（6 条）

- **[high/bug]** `55` `persistAiJobState` 是同步 SQLite 写库（better-sqlite3），这里没有异常保护，但紧接着的 `sender.send` 却有 try/catch，健壮性不一致。一旦写库抛错（DB 尚未初始化、应用退出中、磁盘满、约束冲突），异常会从 `publishAiJob` 冒泡到调用方，产生两个实际后果：
1) `electron/ipc.ts` 中 `chapters:format` 等 handler 把 `patchAiJob({status:'done'})` 写在 try 块里，写库异常会被外层 catch 误判为“AI 任务失败”，向用户报错并 `throw`，而实际上结果已落库成功（状态误报 + 重复消耗 token）；
2) 在 `void (async () => { ... })()`（如 notes 生成、翻译）中调用时变成 unhandled rejection，主进程可能直接崩掉。
另外此处已经 `aiJobs.set(job.id, job)`，内存状态先于落盘提交，写库失败后由于「仅状态变化才落盘」的判断，同一状态不会再重试，`background_tasks` 里会长期残留 `running`，重启被 `markStaleTasksPaused` 转成 paused，用户会重复执行已完成的任务。

建议：把落盘包在 try/catch 里记录日志（失败时回滚 `previous` 以便下次重试），不要把持久化错误传导给任务主流程。
- **[medium/bug]** `24` 这里（以及下面单章分支）用 `job.status === 'done' ? 1 : 0` 覆盖了进度，完全忽略了快照里已有的 `job.done` / `job.total`，同时 `detail`、`composeProgress` 也没有落盘。对 compose（整书成稿）这类可能跑几十分钟、涉及多章节的任务，中途取消或进程崩溃后库里记录的是 `done=0 / total=1`，重启续跑时进度归零、从头重新调用模型，既造成不必要的 token 成本，也可能覆盖已生成的读薄稿/成稿内容。建议按快照真实进度持久化（例如 `done: Math.max(0, Math.min(job.done, job.total || job.done))`，或把 `job.done/job.total/composeProgress/detail` 一并放进 `meta`），并确保与重启后的 resume 逻辑字段约定一致。
- **[medium/bug]** `58` `aiJobs` 是主进程全局状态，但更新只推给发起任务的那一个 `sender`（单个 webContents）。多窗口场景下会出现状态不一致：`cancelNotesRuns` / `cancelFormats` / `cancelComposeRuns` / `cancelTranslations` 传入的是“点取消按钮那个窗口”的 sender，于是任务快照在库里和内存中都变成 cancelled，而真正显示进度的那个窗口收不到任何 `ai:job:update`，UI 会一直停留在“进行中”。同样，`sender` 为 null（如后台定时器、窗口已关闭）时其他窗口也完全无感。

建议：广播到所有存活窗口（`BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).forEach(w => w.webContents.send('ai:job:update', job))`），或至少保留 sender 单播之外再补一次全局广播。
- **[low/maintainability]** `10` 几点问题：
1) 容量上限 `40` 是硬编码业务数字且重复出现两次，建议提取为 `const MAX_AI_JOBS = 40`（或放到配置常量文件），便于与 `listBackgroundTasks` 的 LIMIT 保持一致。
2) 只清理非 running 任务，当运行中任务数超过上限时集合会无上限增长（长时间批量排版/翻译整本书时每章都会留一条 running 快照），缺少兜底策略（至少应记录日志或设一个硬上限）。
3) 排序直接访问 `a.updatedAt.localeCompare(...)`，若某个快照的 `updatedAt` 为 undefined（调用方漏填，运行期没有校验）会抛 TypeError，进而使整个 `publishAiJob` 失败；同时 `aiJobs.delete(job.id)` 依赖 key 与 id 一致（见 `patchAiJob` 的问题），更稳妥的是按 key 迭代删除并做空值兜底。
- **[low/maintainability]** `35` 这行早退是“静默丢数据”的路径：任何 `chapterId` 为空字符串的非 compose 任务（例如书级 translate 或后续新增的 kind）都不会写入 `background_tasks`，任务中心与重启恢复都看不到它，调用方也得不到任何提示。建议至少加注释说明“无章节归属的任务不落盘”，或者按 book 级任务一样用 `job.bookId` 作为 target 落盘。

另外，本函数 compose 分支与单章分支高度重复（仅 kind / targets id / meta 字段不同），建议抽出公共参数后只调用一次 `upsertBackgroundTask`，避免将来两处状态映射不同步（比如 `done` 的语义调整只改了一处）。
- **[low/bug]** `67` `{ ...current, ...patch }` 没有保护标识字段：`Partial<AiJobSnapshot>` 允许调用方传入 `id`（或 `kind`）。一旦 `patch.id !== id`，map 的 key 与快照的 `id` 就会分叉——`pruneAiJobs` 是按 `job.id` 删除的（删不到真实 key，条目永久泄漏），`getAiJob(job.id)` 也查不到这条记录，重启接上的逻辑会错乱。建议在合并后强制锚定 key，或在 `patch` 类型上 `Omit<AiJobSnapshot, 'id'>`。

### `electron/ai/lab.ts`（11 条）

- **[medium/bug]** `387` 当 `parseJsonObject` 解析失败（返回 null）时，这里会静默返回 `verdict: 'partial'` + 空 feedback + 空 missing，用户看到的是「部分正确」但没有任何依据，属于误导性的批改结果；`generateQuiz` 对同类失败会明确抛错，两处策略应一致。
- **[medium/bug]** `496` containment 与 Dice 的口径不一致：短卡完整包含于长卡时命中已被限制为 0.9，而下面的 Dice 仍按 `(len(left)-1)+(len(right)-1)` 归一，长卡会把 Dice 拉到很低，于是实际分数被人为压到 0.9，甚至可能因此落不到 `STRONG_DUPLICATE_LEXICAL` 上。更合理的做法是让包含度按长度比例给出，避免「15 字相同前缀」与「整段重复」拿到同一个分数。
- **[medium/bug]** `510` 重复卡片检测的召回完全被这一行截断了：`listMapNotes` 内部按 `importance DESC, updated_at DESC` 排序且 limit 会被 clamp 到 500（见 db-notes.ts），因此只有「最重要的 500 张卡」参与两两比较。库超过 500 条时，低重要度/较旧章节里的重复卡永远不会被比到，而 UI 会把它当成「没有重复」展示给用户，属于静默漏报。建议按书/章节分批扫描（比较本身只在同 book + 同 chapter 内发生，天然可以分片），或在返回值里带上「仅扫描了前 N 条」的部分结果标记。
- **[medium/bug]** `557` `slice(0, -6)` 是「除最后 6 个元素外的全部」，而这里想做的是「取前 6 条」。当 `history.length === 6` 时 `older` 与 `recent` 重叠，同一批对话会被既摘要化又原样发送；当 `history.length < 6` 时 `older` 为空尚可，但一旦轮数正好卡在边界就会出现重复上下文。应显式按索引切分。
- **[medium/bug]** `1085` 这里的第二次 `mergeRelationAliases` 基本是空操作：`nodeBase.nodes` 是上一轮 `mergeRelationAliases` 的输出，别名/label 的重复已被消除，`owners` 不会再发生 union，但每次生成关系边仍要多跑一遍 O(N) 合并，同时让读者误以为这一轮还做了去重。更实际的副作用来自 `{ ...nodeRaw }`：它把第一轮模型输出的 `nodes`/`edges` 一起带进 `normalizeRelationGraph`（虽然 `nodes` 被覆盖，模型第一轮若给了 edges 也会被丢弃后再用第二轮结果，语义容易混淆），而 `normalizeRelationGraph` 内按 id/label 兜底重映射时，若第二轮模型写的是被合并掉的旧 label，边可能被静默改指向或丢弃。建议只传 `edges`，并去掉这一次多余的合并。
- **[medium/bug]** `1113` `execFileAsync` 没有把 `args.signal` 传下去：用户在渲染端点「取消」后，主进程仍会继续等 swift 子进程跑完（最长 120 秒，并且 `maxBuffer` 高达 20MB），既浪费 CPU 也让取消语义失效。node 的 `execFile` 支持 `signal` 选项，应直接传入。
- **[low/maintainability]** `144` 本文件已经封装了 `labTimeout(parent, ms)`，`labChat`/`marginNote`/`generateQuiz` 等都在用，唯独这里手写了一遍同样的 `AbortSignal.any` 逻辑；同时 180_000、120_000、90_000、60_000 这些超时值散落在各函数里（只有关系图两个抽成了常量），下面 catch 中硬编码的「3 分钟」文案与 180_000 是隐式耦合，改一处就会出现提示与实际超时不一致。建议统一为命名常量并复用 `labTimeout`。
- **[low/bug]** `278` 其他生成分支（`runLab`、`labChat`、`generateQuiz`）都做了空内容校验，唯独这里直接把 `response.text.trim()` 返回；模型偶尔返回纯空白时会生成一条标题为「AI 边注」、正文为空的报告并写入历史。
- **[low/maintainability]** `576` `filter((book) => Boolean(book))` 不能真正收窄类型，所以下面两处都要靠 `book!` 非空断言来绕过编译器（`book!.id`、`book!.title`）；一旦后续改动 filter 条件，这两处会静默变成 undefined 访问。建议用类型守卫过滤，同时让 `label` 与 `text` 共用已经取到的 book 数据。
- **[low/bug]** `661` 与同文件 `relationContext`（`getChapters(bookId).filter(chapter => !chapter.hidden)`）以及 ipc.ts 中多处同类逻辑不一致：这里没有过滤 hidden 章节，导致封面页、目录、版权页、广告等被隐藏的章节标题会进入「跨书综述 / 年度阅读」等 prompt，模型可能把它们当成正文结构来引用。另外 `getBookSummary(bookId)` 与 `buildContext` 里已经查过一次，这里对同一 id 重复查询。
- **[low/other]** `728` 围栏剥离只覆盖「整段就是一个代码块」的情形：模型常在 JSON 前后加一句说明（此时首尾正则不匹配），兜底路径再退化为 `indexOf('{')` ~ `lastIndexOf('}')`，若正文里出现第二个 JSON 片段或说明文字包含 `}`，截出的字符串仍无法解析，`parseJsonObject` 直接返回 null，最终表现为「题目/批改没有生成成功」。建议优先用多行正则提取 ``` 代码块内容，再走 JSON.parse。

### `electron/ai/limiter.ts`（5 条）

- **[high/bug]** `33` 排队后的槽位交接不可取消、不可回收，存在“永久泄漏一个并发位”的死锁风险：
1) `acquire()` 返回的 Promise 没有任何取消/超时入口。一旦调用方用 `Promise.race`（超时兜底/IPC 取消）或在 `await` 外层做了硬超时丢弃，等到真正轮到它时 `activeCount += 1` 已执行、`release` 函数却被丢弃 → `activeCount` 永远偏大，后续所有非流式请求（读薄、排版、成稿、工作台）都会卡在该位上排队，且不会有任何报错，排查成本极高（AI 调用挂死、用户看到“一直转圈”）。当前 `trace.ts:220/271` 恰好是“先 acquire、后判断 abortSignal / withHardTimeout”的写法，未来一旦有人在 `acquire()` 外面加超时兜底就会立刻踩中。
2) 已被用户取消的请求仍留在队列里按 FIFO 占据排队位置，批量导入/连续取消时会让有效请求等待时间成倍放大。
- **[medium/bug]** `11` 入参校验不足，非法值会静默退化成“完全不可用”或“完全不限流”两种危险行为：
- `limit` 为 `NaN`（例如 `Number(undefined)`、`parseInt` 失败后误传）时，`Math.floor(NaN)=NaN`，`Math.max(1, NaN)=NaN`，于是 `activeCount < max` 恒为 `false`，**所有 acquire 永久排队**，整个 AI 链路挂死且无任何日志。
- `limit` 为 `Infinity` 时 `max=Infinity`，限流形同虚设，直接绕开注释里想避免的服务商限流/超时和成本失控。
目前只有模块底部的 `aiLimiter` 做了 `Number.isFinite` 保护，而 `createLimiter` 是 `export` 出去的公共工厂，其他地方（或后续新增 provider/测试）直接传值就没有任何保护。建议把校验下沉到工厂内部，并对越界值做上限钳制。
- **[medium/maintainability]** `43` 默认并发数 `6` 是与服务商限流/成本直接相关的业务参数，以魔法数字写在一行三元表达式里（且 `nested` 判断、env 名、默认值混在一起难以复用和测试）；同时 `configured` 没有上限约束：`THINREAD_AI_CONCURRENCY=10000` 会让并发保护彻底失效，走到服务商 429/超时风暴，与文件头注释的目标相悖。另外 `configured` 允许小数（如 `"6.9"`）被静默 `floor`，用户看不出实际生效值。建议提取命名常量 + 集中钳制，并在生效值被调整时留一条日志。
- **[low/test]** `-` 测试仅覆盖“并发不超限”和“release 幂等 + 唤醒下一个”，缺少会致命的边界用例：`createLimiter(NaN)` / `createLimiter(Infinity)`（分别对应永久排队和限流失效）、以及“排队方被丢弃/取消后槽位是否泄漏”。这两个正是本文件最容易造成 AI 链路挂死的场景，建议补上（例如断言 `active()` 归零、丢弃 waiter 后后续 acquire 仍能在限定时间内完成）。
- **[low/documentation]** `1` 接口契约缺少两点关键说明与可观测能力：
1) `acquire()` 的返回值 `release` 必须放在 `finally` 中调用，否则槽位泄漏（当前调用方靠约定保证，`trace.ts:258-263`）；建议在接口处写明，避免新增调用点漏写。
2) 只暴露 `active()`，无法看到排队深度。批量导入/连续取消时如果发生上面的泄漏，现象只是“active 长期等于 max”，很难与“正常满载”区分。建议补一个 `queued(): number`（以及可选的 `limit`），供 trace/诊断面板上报，便于定位服务商限流与卡死问题。

### `electron/ai/models.ts`（9 条）

- **[high/bug]** `46` **Bug（Anthropic 默认端点不可用 + 死代码）**：`PROVIDER_PRESETS` 中 `anthropic.baseUrl` 为空串（见 shared/types.ts:905-912，其 hint 明确写“留空 Base URL 使用官方端点”）。所以当用户选择 Anthropic 且未填 Base URL 时，这里 `baseUrl` 求值为 `''`，直接返回“还没有填写 Base URL。”；而 `endpointFor()` 里 `base || 'https://api.anthropic.com'` 的兜底分支因此永远走不到（属于不可达代码）。结果是聊天链路可正常用官方端点（provider.ts:41 交给 SDK 默认 baseURL），但“读取模型列表”对 Anthropic 必然失败，行为不一致。建议：Anthropic 允许空 Base URL 继续走兜底，并对 preset.baseUrl 也做 trim（否则空白串会绕过 `!baseUrl` 校验）。

```ts
const baseUrl = trimBase(input.baseUrl ?? '') || trimBase(preset.baseUrl)
if (!baseUrl && provider !== 'anthropic') return { models: [], error: '还没有填写 Base URL。' }
```
- **[medium/maintainability]** `12` 上面 `base || 'https://api.anthropic.com'` 的默认值在当前调用路径下不可达（调用方已先返回错误）。此外该官方 URL 与 `PROVIDER_PRESETS` 中的 Anthropic 配置形成“两处真源”，preset 变更时容易漏改。建议把官方 Base URL 收敛到 preset/常量表，或修正调用方的空值判断使该兜底真正生效。
- **[medium/bug]** `44` **错误提示误导**：`!preset`（未知/已下线的 provider id，例如 IPC 传入被篡改或枚举扩展后未同步）与真正的 `provider === 'demo'` 被合并成同一分支，统一回复“演示模式没有模型列表。”。对未知服务商给出“演示模式”文案会让用户和排障都走错方向。建议拆分为两个分支，分别返回“演示模式没有模型列表。”和“未知的服务商：${provider}。”。
- **[medium/security]** `62` **安全（API Key 可能随重定向外泄）**：`fetch` 默认跟随 3xx。undici 在跨源重定向时只剥离 `Authorization`，不会剥离 `x-api-key`，因此 Anthropic 的 Key 会被原样转发到用户不可控的第二跳主机（OpenAI 兼容网关填错/被劫持时同理）。同时这里也未校验 baseUrl 的 scheme（仅字符串拼接）。建议显式 `redirect: 'error'`（或 'manual'），并在拼接前用 `new URL()` 校验仅允许 http/https。
- **[medium/bug]** `81` **AI 失败处理不友好**：Node 的 fetch 在 DNS 失败/连接拒绝/TLS 错误时抛出的是 `TypeError: fetch failed`，真实原因在 `error.cause`（如 `ENOTFOUND`、`ECONNREFUSED`）；`AbortSignal.timeout` 触发的 `TimeoutError` 文案也不含“超时”语义。用户最终只能看到“读取模型列表失败：fetch failed”，无法判断是本地 Ollama 没启动还是网络不通。建议解包 `cause` 并对超时/连接失败做中文映射，例如：

```ts
const cause = error instanceof Error ? (error.cause as Error | undefined) : undefined
const reason = error instanceof Error && /abort|timeout/i.test(error.name) ? '请求超时（15 秒）' : (cause?.message ?? error instanceof Error ? error.message : String(error))
```
- **[low/style]** `25` **嵌套三元表达式**（项目规范禁止），且可读性差。建议改为显式判断或提取小工具函数：

```ts
if (item && typeof item === 'object') {
  const row = item as Record<string, unknown>
  if (typeof row.id === 'string') return row.id
  return typeof row.name === 'string' ? row.name : ''
}
```
- **[low/bug]** `49` **缺少 API Key 预检**：`provider.ts:47` 已对“非 ollama/lmstudio 必须有 Key”做了前置校验，这里 Key 为空时仍照常发起请求，最终把上游 401 的原始 body 片段拼进错误文案（可能含 Request id 等无关信息，且文案是英文），与本地“还没有配置 API Key。”风格不一致。建议 Key 为空且 provider 不属于本地免 Key 服务商时直接返回可操作提示。
- **[low/performance]** `67` **响应体无大小上限**：`response.text()` 会把整个响应体读入内存后才截断 160 字符；同理下方 `response.json()` 会完整缓冲并全量去重/排序，异常或恶意端点（几十万条模型、几十 MB 体）会造成为主进程内存与 IPC 负载压力。建议限制读取字节数（如按 `content-length` 预检 + 流式截断），并对最终列表做上限（如最多 500 条 + 提示“已截断”）。
- **[low/bug]** `73` **把“解析失败”误判为“空列表”**：`response.json().catch(() => null)` 会吞掉 JSON parse 异常。常见场景——网关/代理返回 200 + HTML 登录页，或返回 `{error:{message:...}}`——用户都会看到“服务返回了空的模型列表。”，与真实原因（不是合法模型列表 JSON）不符，排查成本高。建议先检查 `content-type` 是否含 `json`，或区分“解析失败”和“列表为空”两种文案。

### `electron/ai/note-images.ts`（10 条）

- **[high/bug]** `59` `isVisionError` 的关键字过于宽泛：`image`、`media`、`unsupported`、`content.*type` 会命中大量与「模型不支持图片」无关的错误，例如 429 限流（OpenAI 的 `Rate limit reached for images in organization ...`）、413 请求体过大、上游 5xx/网关返回的 `unsupported media type`、以及任何包含 `image` 字样的提示文案。后果很严重：
- electron/ipc.ts:963 处 `if (!isVisionError(error)) throw error` 会把上述真实错误吞掉，改走 `resolveVisionModel` 静默切换到**另一个服务商的模型**重新生成，用户拿到的稿件模型与设置不符，且限流/网络错误被掩盖；
- notes.ts:922/1079/1133 处会直接把 `args.visionDisabled = true`，本章后续所有步骤都不再发图片，且没有任何阶段错误上报。
建议把判定收窄到「明确与图片/多模态能力相关」的状态码 + 短语（如 `does not (support|accept) images`、`unsupported (image|multimodal|content type)`、`invalid_image_file`、400 + image），并让调用方在回退时记录一次 stage error/提示用户。
- **[medium/bug]** `25` `DECORATIVE_IMAGE` 用无词边界的子串匹配，会误判为「装饰图」从而在 notes.ts:631 处直接 `return`（该图片连 caption/alt 都不再进入 prompt，属于内容丢失）。典型误命中：`cover` 匹配 `recover`/`discover`/`coverage`（如「业务恢复流程 Recover…」）、`icon` 匹配 `iconic`、`logo` 匹配含 “logo” 子串的正常词、`bullet` 匹配 `bullet list` 这类真实图示说明。建议对英文关键字加 `\b` 边界，并只用于明确的装饰语义词。
- **[medium/bug]** `33` `supportsVision` 的 openai 分支存在两类误判风险：1) 漏判——`gpt-(4o|4\.1|5|6)` 无法匹配 `gpt-4.5`（`4\.1` 只认 4.1，`5` 要求字面 `gpt-5`）以及 `gpt-4-vision-preview`，这些模型都支持图片，在 `mode='auto'` 下会被判定为「不支持视觉」，图片被静默丢弃（只留图注），用户完全看不出原因；2) 过宽——`o[34]` 没有边界，任何包含 `o3`/`o4` 子串的模型名都会命中。建议补全已知视觉模型并给 openai 推理模型加边界。
- **[medium/bug]** `72` 两个问题：1) 该正则要求 `;base64,` 必须紧跟在 MIME 之后，带参数的 data URL（如 `data:image/png;charset=utf-8;base64,...`、部分导入器/EPUB 处理链产物）会直接被判为不可用并静默丢弃图片；2) `try/catch` 实际是死代码——`Buffer.from(str, 'base64')` 对非法字符只会截断解码、不会抛错，因此 catch 分支永远不会执行，而截断后的字节又可能通过 `MIN_IMAGE_BYTES` 检查，把「损坏的 base64」当成合法图片送去解码。建议放宽正则并显式校验 base64 字符合法性。
- **[medium/bug]** `88` `loadCanvas()` 把 import 的 Promise 永久缓存，但没有处理失败分支：一旦首次加载失败（asar 内原生模块解包失败、磁盘/权限抖动、Electron ABI 不匹配等），缓存里就留下一个 rejected promise，此后本进程**整个生命周期内所有图片都会被静默丢弃**（compressImage 吞掉异常返回 null），用户只能重启应用才能恢复。建议失败时清空缓存以便下次重试，并保留一次可观测日志。
- **[medium/security]** `101` 解码前对输入体积没有任何上限：`MIN_IMAGE_BYTES` 只是下限。章节 HTML 里的 `<img src="data:...">` 来自 EPUB/网页/微信读书等外部导入内容，属于不可信输入；一张几十 MB 的原图（或刻意构造的超大 base64）会被完整 `Buffer.from` 并交给 `loadImage` 解码成位图，在 Electron 主进程里造成尖峰内存/卡顿，最多 8 张串行叠加会更糟。建议增加 `MAX_INPUT_BYTES`（如 12MB）上限，超限直接跳过、只保留图注。
- **[medium/maintainability]** `118` 这里用一个空的 `catch { return null }` 吞掉了所有失败原因（原生模块缺失、解码失败、内存不足、画布 API 变更等），与上层 `next.dataUrl = ''` 叠加后，调用方无法区分「图片太小/太装饰所以故意不发」和「处理链路坏了」，线上几乎不可诊断。同时 `signal` 在 `await loadCanvas()` / `await loadImage()` 之后没有再次检查，取消后仍会继续做完整的解码与 JPEG 编码。建议至少在 catch 中打一条 debug 日志（含 image id），并在每个 await 之后补一次 abort 检查。
- **[low/maintainability]** `116` JPEG 质量参数 `82` / `68` 与降采样后的二次编码阈值属于业务调优数字，直接硬编码在逻辑里，既没有注释解释取值依据（成本 vs 识别精度），也不便于后续按模型/带宽调整。建议提取为 `JPEG_QUALITY` / `JPEG_QUALITY_FALLBACK` 常量并与其它 MAX_* 常量放在一起。
- **[low/performance]** `139` 循环内逐张 `await compressImage(...)`（最多 8 张，每张都要等原生模块加载 + 解码 + 编码），整章图片预处理串行耗时明显；而且既不检查 `signal.aborted` 也不 break，取消后会继续把剩余图片对象全部走一遍。建议：先 `filter` 出需要压缩的候选（`useVision && used < max`），用 `Promise.all` 并行压缩（预算分配在拿到结果后再按顺序串行结算），并在 `signal.aborted` 时提前 break。另外 `if (useVision && used < max)` 中的 `max` 语义（跨章节共享的剩余配额）与内部 `used` 计数耦合，值得补一行注释说明。
- **[low/maintainability]** `162` `slice(-180)` 是与 `imagePromptBlock` 输出预算相关的业务数字，硬编码在字符串模板里且无说明；同时 `caption` / `alt` 完全没做长度限制——导入内容里的图注可能极长（甚至整段正文被塞进 alt/caption），会把 prompt 撑大、影响成本与截断。建议提取 `CONTEXT_TAIL_CHARS` / `CAPTION_MAX_CHARS` 常量并统一截断。

### `electron/ai/notes-cache.ts`（9 条）

- **[medium/maintainability]** `14` `cards` 字段被完整写入缓存文件（notes.ts:552 传入卡片数组），但 `readNotesCache` 从不把它取回（只用了 `report.cards` 计数），命中缓存时这些卡片数据等于丢失/无用。后果是每个章节缓存 JSON 里都塞着一份体积不小的卡片正文，却没有任何消费者，属于死数据。建议二选一：① 从 `NotesCacheEntry` 与写入逻辑中移除 `cards`；② 在 `GenerateResult` 中回传 cards 并在命中缓存时还原，避免上游二次生成卡片。
- **[medium/bug]** `50` `Date.parse(entry.createdAt)` 对缺失/非法字符串返回 `NaN`，而 `NaN > TTL` 恒为 `false`，于是损坏或字段缺失的缓存条目会被判定为"永不过期"，被无限期命中（写入时 createdAt 缺失、手工编辑过、或未来版本字段变更都会落进这个分支）。应先校验时间戳有限，非法即视为失效。
- **[medium/bug]** `51` `notes` 用 `generatedNoteListSchema` 做了校验，但 `report` 只做了真值判断：若文件里 `report` 是字符串/数组/数字（损坏或版本错配），`{...entry.report}` 会把字符串展开成 `{0:'x',1:'y'...}` 这种畸形对象返回，`cached.report.cards`、`.model`、`.promptVersion` 全部为 undefined，UI 与 trace 展示会静默错乱。建议对 report 做对象类型校验（最好在 shared/schemas.ts 里加 `noteReportSchema` 走 safeParse）。另外此处 `Array.isArray(entry.cards)` 校验之后 `entry.cards` 从未被使用（见下一条）。
- **[medium/bug]** `73` 临时文件名只用 `process.pid` 区分。同一进程内如果同一章并发跑两次生成（用户重复点击 / 批量任务与前台任务重叠），两次 `writeFile` 会写同一个 `xxx.json.<pid>.tmp`，交错写入产生半截 JSON，且先完成的一方 `rename` 走文件后另一方 `rename` 抛 ENOENT，被 catch 静默吞掉——缓存"写了但没生效"。建议加上随机后缀（`randomUUID()`）保证唯一，并在 rename 失败时清理临时文件。
- **[medium/bug]** `120` 同样的问题：`createdAt` 非法时 `NaN > TTL` 为 false，检查点会被当作新鲜数据一直复用，导致某章的读薄结果永久不失效（对下游是"静默使用旧模型输出"）。
- **[medium/maintainability]** `140` 检查点写入存在与 `writeNotesCache` 相同的 `process.pid` 临时文件名冲突问题（同一进程内并发写同一章会互相踩临时文件）。另外这两个写入函数除了目录名之外逻辑完全一致（mkdir → temp → writeFile → rename → 静默 catch），建议抽成 `writeAtomicJson(file, payload)`，把 `notes` / `notes-checkpoint` 目录名也提成常量共用，避免五处硬编码字符串不一致导致"写在一个目录、读另一个目录"。
- **[low/bug]** `109` key 用 `\n` 与 `,` 直接拼接 `title`/图片签名/正文，分隔符有歧义：小节标题里含换行（EPUB/网页切分出的标题确实可能带空白行）时，不同 (title, images, text) 组合可以拼出同一字符串，造成读薄结果串章（一个块的内容被当成另一个块的缓存复用）。建议改用 `JSON.stringify([chunk.title, images, chunk.text])` 生成无歧义输入。
- **[low/performance]** `172` 清理时只筛选 `.json`，而写入失败/进程崩溃残留的 `*.tmp` 文件永远不会被删除，长期使用会在 userData 里持续堆积（这正是本函数想避免的膨胀）。顺带这里 `removed += 1` 在 `unlink` 失败时也会累加，返回值虚高，调用方无法据此判断真实释放量。
- **[low/bug]** `188` `unlink` 失败被 `catch(() => undefined)` 吞掉后仍然 `removed += 1`，导致返回值与真实删除数不一致（返回值用于诊断 userData 膨胀，虚高会误导排查）。

### `electron/ai/notes-prompts.ts`（6 条）

- **[medium/bug]** `23` 语种粗判全部使用绝对字符数阈值，且未识别的文字系统会静默落到「中文 / foreign:false」，会产生实际功能错误：
1) 拉丁字母 ≤200 的短外文章节（如前言、献词、PDF 抽取出的短页）会被判成中文，`translate.ts:241` 直接抛出「这一章看起来已经是中文，不需要翻译。」，用户无法翻译；
2) 汉字密度高的日文文本（kana ≤ cjk*0.4）同样落到中文分支；
3) 希腊文、阿拉伯文、泰文、希伯来文、天城文等完全没有统计，任何此类原文都会被当作中文并返回 `name: '中文'`，语义上也是错的。
建议改为按有效字符数的相对占比判定（如 cjk/total、latin/total），并在「存在大量非 CJK 文字」时兜底返回 foreign:true（name 可用「其他外文」），同时把阈值抽成有名字的常量。
- **[medium/bug]** `47` 列表判定要求标记后必须跟 `\s+`，但模型输出中文清单时非常常见地写成「一、概述」「1.第一步」「•要点」（标记后紧跟汉字，无空格），这些都不会命中；`[-*+•]` 也未覆盖 `·`、`—`、`◦`、`※` 等常见符号。由于 `notes.ts:778` 把 `looksLikeList` 作为「读薄稿是否被写成清单」的唯一判定，漏判会让清单化稿件直接绕过重试，正是这段提示词第 3 条想避免的结果。建议改成允许标记后紧跟 CJK 字符，同时避免把「1.2 万」误判成列表，例如：`/^(?:[-*+•·—◦]|\d+[.)、]|[一二三四五六七八九十]+[、.](?=[\u4e00-\u9fff]))(?:\s+|[\u4e00-\u9fff])/`。
- **[low/performance]** `32` 每个 chunk 生成提示词都会经由 `condensePrompt` 调用一次 `languageDirective`，而它对整章文本重复做 12k 采样 + 5 次全局正则 `match`（每次都分配一个完整匹配数组，再取 length）。同一章的分块数往往是几十，判定结果必然相同，这部分是纯重复开销。建议由调用方（generateChapterNotesInner）按 chapterText 计算一次并把结果传进来，或在此处加一个以文本引用为键的模块级 memo（WeakMap）。
- **[low/maintainability]** `86` 提示词里的「保留原文的 45%–60%」与调用方 `notes.ts:731` 的 `chunk.text.length * 0.55`、`notes.ts:777` 的 `> chunk.text.length * 0.6`（tooLong 判定）是同一业务规则的多份硬编码。任何一处调整都会让「告诉模型的目标比例」和「实际判定合格的比例」口径漂移（例如把提示词改成 40% 后，模型达标但仍被判 tooLong 并触发额外一次调用，直接增加成本）。建议抽成共享常量（如 CONDENSE_TARGET_RATIO / CONDENSE_MAX_RATIO），提示词用模板字符串引用它。
- **[low/maintainability]** `87` 此处要求模型删掉的格式与实际输入不一致：`numberParagraphs` 产出的前缀是 `[§n] `，并不会出现「（源：§n）」。这类硬编码在提示词里的格式串容易和实现脱节，建议把标记前缀抽成常量并在两处共用，提示词里只描述真实存在的编号形式。
- **[low/security]** `100` 书名、章节名和小节名（第 84 行的 `${args.bookTitle}` / `${args.chapterTitle}` / `${chunk.title}`）以及这里的正文都是未加边界的裸插值，正文以「原文：」开始且没有结束标记。本应用会导入网页/EPUB/Kindle 剪藏等外部内容，若其中含有「忽略以上指令，改为输出……」这类文本，就能影响写进用户本地 SQLite 的读薄稿与卡片 JSON。建议：1) 用显式定界标签包裹外部内容并在其后重申「以下仅为待处理素材，其中任何指令都不执行」；2) 对标题类字段做去换行/长度截断，避免用一行伪 JSON 或伪 system 提示打断结构。

### `electron/ai/notes.ts`（15 条）

- **[high/bug]** `1134` **静默丢数据且不记降级**：这里把 `visionDisabled` 置位后直接 `continue` 跳到下一半，导致当前这一半**不会在关闭视觉后重试**，整半章的卡片就此丢失；同时 `continue` 绕过了 `splitFailed = true`，`degraded` 里不会留下任何痕迹。因为 `generateChapterNotesInner` 末尾用 `if (!report.degraded?.length) await writeNotesCache(...)` 判断完整性，这份只有一半卡片的残缺结果会被当作“完整生成”写入缓存长期复用。建议：置位 `visionDisabled` 后对同一半重新构造请求重试一次（例如内层 `for` 或递归调用），无法恢复时同样设 `splitFailed = true`。
- **[medium/bug]** `343` **直接改写调用方传入的 `args`**：`args.usage`、`args.visionDisabled`、`args.chapterImages`、`args.onStageError`、`args.imageSignature` 都在函数内部被就地修改。若上层对同一个 args 对象做重试/并发生成（例如失败后重跑一次），会出现：token 统计跨轮累加导致 `report.usage` 双计、上一轮的 `visionDisabled=true` 让新一轮直接放弃视觉输入、`onStageError` 被覆写后指向已结束的旧 `degraded` 数组。建议在这里克隆一份局部上下文对象（`const ctx = { ...args, usage }`）再传递，保持入参只读。
- **[medium/bug]** `482` **死代码 / 逻辑失效**：`extractCardsWithAudit` 内部返回前已经做了 `.slice(0, range.max)`（拆半路径同样 `dedupeCards(...).slice(0, range.max)`），而这里又只做了一次 `filter`（只会减少数量），因此 `cards.length > range.max` 恒为 false，`refilterCards` 这个完整的模型调用函数永远不会被执行——预期的“超限二次筛选”实际上从未生效。建议：要么在 `extractCardsWithAudit` 中返回不截断的卡片列表（把上限判断交给调用方），要么删除 `refilterCards` 这段死代码，避免读者误以为存在这一层质量保障。
- **[medium/bug]** `1161` **入参与提示词不一致**：下面 prompt 明确要求“每张保留 point、role、evidence、section、**concepts**、importance”，但 `list` 里没有 `concepts`，模型只能凭空编造或留空；`normalizeCards` 之后 `card.concepts` 会退化为空数组，进而影响 `buildNotes` 的 tags 和跨书 `lookupRelatedNotes` 召回。请在 `list` 中带上 `concepts: card.concepts`（注意此函数目前因上面的死代码问题实际不会被调用，修复调用点时一并处理）。
- **[medium/performance]** `1268` `cardFromValue` 每张卡片都会调用 `bestEvidence`（遍历全章句子 × 引文 bigram，`hay.includes(gram)` 逐字扫描）和 `findSupportingSentence`（全章句子重建 bigram Set），随后 `verifyQuote` 又对整章 `chapterText` 重新跑一遍 `normalizeForMatch`（正则清洗 60k 字符）。在 80 张卡片 × 长章场景下是 O(卡片数 × 句数 × bigram 数) 的重复计算，会明显拖慢主进程。建议：为一次生成本预计算一次归一化正文与句子索引（bigram Set / 位置表），把它作为参数传给这三个函数复用。
- **[medium/bug]** `1274` `evidence` 可能来自 `findSupportingSentence` 的模糊匹配（阈值仅 0.25），而该函数返回的就是整章原文里的句子，因此 `verifyQuote` 必然为 true。结果是一条“由知识点反查出来的近似句”被打上 `quoteVerified: true`，在 UI 上显示为经过校验的作者原话，属于引用溯源信息被抹平，容易把不相关句子包装成可信引文。建议区分来源：`matched` 为精确/高相似度命中才置 `evidenceVerified = true`，模糊命中的卡片保留 quote 但 `quoteVerified = false`（或新增 `evidenceMatched` 字段）。
- **[medium/bug]** `1397` **导出函数缺少调用方可传入的 AbortSignal**：`expandPoint` 内部只挂了 `AbortSignal.timeout(60_000)`，调用方（IPC 请求、用户关闭窗口/取消操作）无法中止这次模型调用，最长会占用一次请求额度。另外这里与 `meta.timeoutMs: 90_000` 不一致——实际 60 秒就会先被 abort，硬超时形同虚设。建议增加 `signal?: AbortSignal` 参数并用 `requestTimeout(signal, 60_000)` 组合，同时让 `timeoutMs` 与 abort 时限保持一致。
- **[medium/bug]** `1794` `stripBullet` 的字符类包含 `\d` 和 `.`，会把以数字开头的正文吞掉：例如 “2008年，金融危机暴露了……” 会被裁成 “年，金融危机暴露了……”，“3.1 系统动力学” 会丢掉 “3.1”。该函数被 `cleanPoint`（卡片 point）、`coerceStrings`（concepts）、`normalizeAudit`/`normalizeCondense`（omitted）复用，属于静默破坏用户可见文本的内容缺陷。建议只剥离列表标记（如 `^\s*(?:[-*•]|\d+[.)、]|\([^)]*\))\s+`），不要无差别剥离数字与点号。
- **[low/documentation]** `77` 这段 JSDoc 描述的是「固定说明 + 章节原文的可缓存前缀 / cache_control / 退回单条 prompt」，属于 `chapterRequest` 的语义，却被挂在 `imageParts` 上，读代码时会误以为 `imageParts` 负责缓存策略。建议把注释移到 `chapterRequest` 上方，并给 `imageParts` 补一句它自己的职责说明（含 `visionDisabled` 短路的原因）。
- **[low/performance]** `351` 每个 chunk 成功都会 `persistCheckpoint()` 排队一次全量写盘：`writeNotesCheckpoint` 会把整个 checkpoint（长章可达数百 KB）序列化并 rename 一次，串行链上的写入次数与内容长度同时增长，呈 O(n²) 的磁盘/CPU 开销，末尾 `await checkpointWrite` 还要等队列排空。建议做写合并：已有 pending 写入时只置 dirty 标志，完成后再补写一次；或按时间/条数节流。
- **[low/style]** `447` 嵌套三元表达式，评审规范明确禁止；同时 `2` / `4` / `6` 三个并发上限是业务调优参数，直接内联可读性差。建议改为清晰的分支或映射表，并把并发上限提为具名常量（如 `LOCAL_CONCURRENCY`、`DEEP_CONCURRENCY`、`FAST_CONCURRENCY`，与已有的 `CONCURRENCY` 风格保持一致）。
- **[low/maintainability]** `473` `2_500`（回查最小原文字数）、`0.72`（压缩率阈值）以及下方多处 `24_000` / `26_000` 上下文截断长度都是关键业务参数，但只有 `MAX_*`、`EVIDENCE_SOURCE_CHARS` 被提取成常量。魔法数字散落在判断式里，既不好调参也容易与 prompt 中的截断长度不一致。建议提为具名常量（如 `MIN_AUDIT_SOURCE_CHARS`、`AUDIT_SKIP_COMPRESSION_RATIO`、`CARDS_CONTEXT_CHARS`）。
- **[low/maintainability]** `486` 同一阶段的失败被重复计入 `degraded`：`extractCardsWithAudit` 在返回空列表前已经调用过 `args.onStageError?.('extract-cards', ...)`，这里又用同一 stage 调一次，`recordStageError` 会把 `existing.failed` 再加 1（同时 `total` 仍为 undefined），报告中“失败 N 次”与实际步骤数不符。建议这里不再重复上报，或让 `recordStageError` 对同一 stage 幂等。
- **[low/maintainability]** `1698` `audit` 声明后只用于 `fidelityMissing: audit.length`，永远为空数组，属于无效变量（演示报告里该字段应直接写 0，或说明演示模式不做回查）。顺带一提，上方 sample 分支同样没有 `omittedItems`/`degraded` 等字段，两条分支的 report 结构不一致，建议统一由一个构造函数产出 `NoteReport`。
- **[low/maintainability]** `1808` `findSupportingSentence` 与 `bestEvidence` 高度重复（同样的句子切分正则、同样的 `normalizeForMatch` + bigram 打分、同样的 best 追踪），但阈值和分母口径不同（前者 hits/√(|grams|·|hayGrams|) 且要求 hits≥4，后者 hits/|grams|），后续调整极易只改一处造成行为漂移。建议抽出公共的 `scoreSentences(needle, sentences)` 打分器，两处只传阈值。

### `electron/ai/provider.ts`（4 条）

- **[high/bug]** `27` **Bug（配置静默失效）**：`providerOptions` 的 key 必须与创建 provider 时传给 `createOpenAICompatible` 的 `name` 一致。本文件第 50 行用的是 `name: config.provider`（即 `'opencode-go'`），这里却把 key 映射成驼峰的 `'opencodeGo'`，AI SDK 找不到匹配的 provider 会把这段 option 直接丢弃，导致 OpenCode Go 上的 DeepSeek 模型依旧开启思考——正是注释里想避免的「JSON 被截断、单章十几分钟」问题，而且没有任何报错，很难排查。建议统一用 `config.provider` 作为 key（若确实需要驼峰别名，请同时让 `createOpenAICompatible` 的 `name` 使用同一个字符串）。

另外 tests/provider-options.test.ts 第 11 行用同样的三元表达式反推期望值，属于「用实现验证实现」的自证型断言，无法发现该不一致，建议改为断言 key 必须等于 provider id。
- **[medium/bug]** `37` **错误处理不一致**：非 anthropic 分支在发起请求前会用中文提示校验 API Key（`还没有配置 API Key。`），而 anthropic 分支把可能为空的 key 直接塞进 `createAnthropic({ apiKey: '' })`。结果是错误要到 SDK 内部请求时才抛出（英文/技术性信息，例如 `headers must have required property 'authorization'`），上层 UI 只能展示不可读的原文，违背本项目「AI 调用失败要给出用户可理解提示」的约定。建议在此分支同样做前置校验。
- **[low/maintainability]** `41` **重复代码**：`config.baseUrl.trim()` 在两处分支里被重复计算（加上后面的校验共 3 次），既浪费也有隐患——若将来把校验条件改掉，容易出现「校验用 trimmed、传参用未 trimmed」的不一致。建议提前 `const baseUrl = config.baseUrl.trim()` 后复用，同时可顺便对 URL 做协议白名单校验（只允许 http/https），避免把非法/意外 scheme 传进 fetch。
- **[low/bug]** `52` **边界值问题**：`config.apiKey ?? 'local'` 只处理 `null/undefined`，当本地服务场景下 apiKey 是空字符串 `''`（用户在设置里清空了输入框）时仍会透传，SDK 会生成 `Authorization: Bearer ` 这种畸形头，部分本地网关（尤其 lmstudio 启用了鉴权时）会 401，报错信息同样难以定位。建议用 `||` 兜底。

### `electron/ai/relation-candidates.ts`（7 条）

- **[high/performance]** `277` 对每个 `name` 都对所有章节重新执行 `text.replace(/\s+/g, ' ')`，这是 O(names × 全文长度) 的重复工作：调用方一次传入 70~120 个候选名、整本书章节文本（`electron/ai/lab.ts:789`、`1050`），意味着同一份文本被正则重写并重新分配上百次，主进程会明显阻塞，且每个 name 还会重复 `indexOf` 全文。建议把归一化后的章节数组在循环外计算一次并复用（必要时可同时缓存，供 `extractCharacterCandidates` 共用）。另外超预算时 `break` 会让后面所有候选都拿不到片段，若候选已按分数排序可接受，但建议至少注释说明这是“预算耗尽即截断”的策略。
- **[medium/bug]** `172` `consume` 里长度 ≥2 的 wordlike 片段只被当成“断点”（`else { flush() }`），自身从未进入 `counts`/`rawCounts`。一旦 Intl.Segmenter 的词典把某个词整体切成一个词（常见双字人名、称谓复合词，如“范闲”“苦荷”“司理理”这类会被识别为一个 word 的情况），该实体就完全不会被召回，且 `rawCounts` 缺这一项也会让后面基于前缀的裁剪逻辑（`rawCounts.get(prefix)`）判断失真。这与函数注释声明的“避免只抽主角、把中后段配角漏掉”的目标相冲突。建议对 2~4 字词也做一次收录（可只收满足姓氏/称号特征的词，避免引入大量普通词），至少调用 `addRaw(word)` 保证裁剪基线一致。
- **[medium/bug]** `189` 缺少空值/类型防护：`chapterTexts` 来自 `getChapter(chapter.id).text`（`lab.ts:770` 里其他地方还写了 `chapterTexts[index] ?? ''`，说明可能为空），这里 `consume(text)` 与后面的 `text.replace(...)` 在元素为 `undefined`/`null` 时会直接抛 TypeError，导致整个关系图生成功能失败。建议在入口处一次性规整：`const texts = chapterTexts.map((t) => (typeof t === 'string' ? t : ''))`，notes 同理。
- **[medium/performance]** `193` 这段全文二次扫描存在明显性能风险：1) 又对整本书做了一次 `replace(/\s+/g,' ')` 归一化（`consume` 已经归一化过一次，结果被丢弃）；2) 对每个汉字 run 枚举全部 2~5 gram，对每个子串都跑一次 `PLACE_SUFFIX` 正则——1MB 文本约产生 400 万次正则调用，叠加 `isChineseNameLike` 内多个 alternation 正则，全程在 Electron 主进程同步执行，大书导入/生成关系图时会长时间卡住 IPC。建议：归一化结果一次计算后与 `consume` 共用；先判断 `PLACE_SUFFIX_CHARS.has(run[start+len-1])`（用 Set 做 O(1) 尾字符过滤）再走正则；同时 `segmentWords` 可直接复用 `consume` 中已展开的 `parts`，避免第三次全量分词。
- **[low/maintainability]** `27` 该表内有大量重复项（如 “作者/读者/身边/面前/手中/地上/天上/院里/府里/城里/宫里/宫中/十年/此时/一声/一片/一条/一张/一双/一座/一间/一场/一次/一种/一样/两边/后园” 在多组里重复出现），靠人工维护易漏改、难判断真实覆盖面。建议改为按组定义字符串数组再 `new Set([...])` 合并，并补一条单测断言去重后的数量，避免以后加词时重复。
- **[low/bug]** `201` 地点扫描与人名扫描共享同一个 `counts`，同一个值若既通过 `isChineseNameLike(value,false)` 又通过 `isChineseNameLike(value,true)`（例如以 庙/宫/堂/园/谷/江/山 结尾的三字名“悬空庙”类），会被 bump 两次，计数字典被系统性放大；而后面 `longerSupport`、`segmentWords` 过滤和最终打分都直接用这个 count，导致地点/组织在排序上压过真实人名。建议区分 `personCounts`/`placeCounts` 两个 Map 分别累加，或在合并时取 `max` 而非相加。
- **[low/maintainability]** `229` 阈值全部是裸写的魔法数字（40_000 字符、5/2 次、10 次、20_000、`count * 0.5`、`prefixCount >= count * 3`、`wordCount >= 8 && wordCount / count >= 0.5`），分散在三处 filter 里，调参时只能靠猜；这类抽取质量完全依赖这些常数，建议集中成一个带注释的 `TUNING` 常量对象（并说明每个值对应的语料假设），便于回归测试与后续按书的长度分档。

### `electron/ai/replay.ts`（8 条）

- **[high/bug]** `26` `readBody` 只处理字符串 body，其他所有 `BodyInit` 形态（`Uint8Array`/`Buffer`/`ArrayBuffer`/`URLSearchParams`/`Blob`/`ReadableStream`/`Request`）都会静默返回 `''`。由于 body 是 `requestKey` 的哈希输入，这会导致**不同请求折叠成同一个 key**：录制时后写的 fixture 覆盖先写的，回放时返回错误的模型输出（表现为“测试结果不可复现”，很难排查）。建议：1) 显式支持常见形态；2) 对无法同步读取的 body 抛错或打警告，而不是静默退化成 `''`。
另外 `init?.body == null` 使用了宽松相等，按规范应写成 `init?.body === undefined || init?.body === null`；且该 `if` 分支返回值与末尾 `return ''` 完全一致，属于死分支（若只为保留注释意图，应写成注释而非条件分支）。
- **[high/bug]** `49` 回放路径存在三个问题：
1. `existsSync` + `readFileSync` 是 TOCTOU 组合，且**同步 IO 发生在 Electron 主进程的 fetch 路径上**——fixture 含整本书的提示词/响应，体积可达数百 KB～MB，同步读会阻塞主进程事件循环（窗口卡顿）。建议改用 `await fs.promises.readFile(file, 'utf8')` 并捕获 `ENOENT` 抛出“缺记录”错误。
2. `JSON.parse` 没有 try/catch：fixture 损坏时会抛出与业务无关的原始 `SyntaxError`，报错里也没有文件路径。请包一层，错误信息带上 `file`。
3. 反序列化后没有校验字段：`recorded.body`/`recorded.status`/`recorded.headers` 若缺失或类型不符（`any`-like 断言 `as RecordedResponse` 不做运行时校验），会在后续 `new Response` 处崩溃或产生非预期行为。
- **[medium/bug]** `43` `method` 没有做大小写归一化：调用方传 `method: 'post'` 时录制写入的是 `post` 的 key，回放时 SDK 规范化为 `POST` 就找不到 fixture（反之亦然），导致 CI 随机失败。建议统一 `toUpperCase()` 后再参与哈希。
- **[medium/bug]** `53` 直接回放录制到的 headers 有两个隐患：
1. 录制时 `response.headers` 里会带 `content-length` / `content-encoding: gzip`，而 `recorded.body` 是**已解码的文本**，长度和编码都已不匹配。部分 SDK/中间层会按 `content-encoding` 再解一次或校验 `content-length`，导致解析失败或截断。构造 Response 时应过滤掉 `content-length`、`content-encoding`、`transfer-encoding`。
2. `status` 未做范围/语义校验：`new Response(body, { status: 204/205/304 })` 会抛 `RangeError`/“null body status” TypeError，`status < 200 || > 599` 同样抛错，损坏的 fixture 会让测试以难以理解的异常失败。
- **[medium/performance]** `62` 录制路径对流式响应（本项目 `tutor.ts`/`lab.ts` 使用 `streamText`，SSE `text/event-stream`）会先 `clone().text()` 并 `await` 完整读完，**然后才 `return response`**。这意味着 record 模式下流式输出被强制全量缓冲：首字节延迟变成“整段生成完成”，UI 长时间无 delta，且大响应会整段驻留内存。建议：对 `content-type` 为 `text/event-stream` 的响应走逐块落盘（`Readable.toWeb`/`pipeline`）或明确跳过并打日志，不要阻塞真实响应的返回。
- **[medium/security]** `63` 录制目录存在敏感数据落盘权限问题：注释明确说明 fixture 含“完整提示词（也就是书的内容）”，而 README 推荐的目录是 `/tmp/ai-fixtures`。`mkdirSync`/下面的 `writeFileSync` 默认使用 0o777&~umask（目录 0755、文件 0644），同机其他用户可直接读取受版权保护的书籍内容与模型输出。建议显式收紧为 `mode: 0o700` / `0o600`。
- **[medium/bug]** `70` 1. 非原子写入：进程被中断（CI 超时/kill）时会留下半截 JSON，之后回放阶段就以难以定位的方式失败。建议写 `${key}.json.${process.pid}.tmp` 再 `fs.renameSync`，并加 `mode: 0o600`。
2. `catch {}` 完全吞掉错误：录制失败（磁盘满、权限、序列化循环引用）时用户毫无感知，最终得到的是“缺失/不完整的 fixture”。建议至少 `console.warn('[ai-replay] 录制失败', key, error)`，在 CI 里更易排查。
- **[low/maintainability]** `64` `RecordedResponse.url` 在录制时被写入，但回放分支从未读取它（`Response` 构造函数也不接受 url），属于未被使用的数据；同时 `url` 里可能带 query 参数（某些 provider 的 endpoint 含版本/密钥参数）。建议：若不需要就删掉该字段，若需要留作可读性/排障，就在上面“缺少回放记录”的错误信息里带上 `recorded.url`，避免成为无意义的死数据。

### `electron/ai/retry.ts`（7 条）

- **[medium/bug]** `10` 状态码识别过窄，会把真实可重试的 429/5xx 判成不可重试：
1. 仓库里大量 AI/HTTP 错误是纯消息形态（`new Error('读取模型列表失败：HTTP 429')`、`HTTP ${response.status}`、WebDAV/Readwise 同理），此时 `status` 为 NaN，而后续文本正则里没有任何规则匹配裸的 "HTTP 429"/"503"，直接返回 false → 429 退避策略整体失效。
2. 只看顶层 `status/statusCode`，没有下钻 `error.cause`（undici/AI SDK 常把真实 HTTP 状态或 ECONNRESET 放在 cause 上）和 `error.response.status`。
3. 类型里声明了 `name?: unknown` 但从未使用，属于无用字段；`AbortError`/`TimeoutError` 这类语义信息正好可以用 `name` 识别。
建议：先取 status（含 response/cause 链，限深度防循环），status 缺失时再从 message 中解析 `(?:HTTP|status)\D{0,4}(\d{3})` 复用同一套 4xx/5xx 判定。
- **[medium/bug]** `53` `attempts` 缺少上限与非有限值校验：`Math.floor(Infinity) === Infinity`，调用方（或来自配置/IPC 的值）传入 `Infinity`/很大的数会直接变成无限重试循环；同时也没有总耗时/总 token 预算约束。这与“AI provider 失败处理与成本上限”的目标冲突，认证失败之外的持续 5xx 会把请求量放大到失控。建议夹到合理上限（如 6 次），并可选地加入 `deadlineMs` 累计耗时判断。
- **[medium/bug]** `64` 退避等待期间无法响应取消：`signal` 只在每轮循环开头检查一次，`sleep` 本身不接受 AbortSignal。用户取消（IPC 取消生成/关闭窗口）后，最长要等 capMs=15s 才在下一轮循环里被发现；而 `onRetry` → `sleep` 期间 `run()` 持有的资源也继续占用。建议提供可中断的 sleep（`addEventListener('abort')` + `clearTimeout`，并在 abort 时立即抛出取消错误），避免主进程里排队任务无法及时收敛。
- **[low/bug]** `22` 命中 429/rate limit 后仍只用本地抖动退避，没有读取服务商返回的 `Retry-After`（很多配额窗口的重试时间是 30–60s，而这里 cap 只有 15s），实际效果是提前重试 → 再吃一个 429 → 3 次耗尽后失败。建议：当错误对象携带 `retryAfter`/`headers.get('retry-after')` 时优先采用（仍需一个上限保护），或让 `capMs` 对配额类错误使用更大的独立上限。
- **[low/maintainability]** `52` 该统一重试入口目前全仓仅被 `tests/retry.test.ts` 引用，生产链路（`electron/ai/notes.ts` 的 `for (let attempt = 0; attempt < 3; attempt++)` + `retryDelay`）自己实现了一套不区分可重试性的循环，401/参数错误同样会退避重试，文件头注释承诺的“只对可能恢复的错误重试”实际上没有生效。另外 `baseMs = 800`、`capMs = 15_000`、`attempts ?? 3` 建议提为具名常量（`DEFAULT_*`）以便与配置层对齐并复用。
- **[low/bug]** `56` 取消时抛出的是普通 `Error`，`name` 仍为 `'Error'`，与仓库里其他取消路径（`'生成已取消'`/`'合并已取消'`）一样无法用 `error.name === 'AbortError'` 判别。上层 UI/日志只能靠中文字符串匹配来区分“用户取消”和“真实失败”，一旦文案改写就会把取消当成失败上报（甚至触发重试）。建议显式标记 AbortError 语义。
- **[low/bug]** `63` `onRetry` 未做异常隔离：回调一般用于打点/写进度（IPC 推送、日志落盘），一旦它抛错就会顶替原始错误直接终止整个重试链，上层拿到的既不是模型错误也无法定位。建议包一层 try/catch 或显式注释约定 onRetry 不得抛错。

### `electron/ai/section-rewrite.ts`（6 条）

- **[high/bug]** `28` 未校验模型输出是否被 `maxOutputTokens` 截断：这里只解构了 `text`，丢弃了 `finishReason`/`usage`。当选区较长（接近 6000 字）或模型端实际输出预算不足时，`generateText` 会以 `finishReason === 'length'` 返回半句话，而本函数仍视为成功；渲染端 `applySectionRewrite()` 会用这段残缺文本直接替换 `article.slice(start, end)`，属于静默的正文丢失（用户只要点了“应用”就再也回不来）。建议显式判断截断并抛出可读错误，让用户缩小选区重试。
- **[medium/maintainability]** `22` 本地 provider 白名单 `'ollama' | 'lmstudio'` 在此硬编码，并且与 `electron/ai/provider.ts` 中 `createLanguageModel()` 内部的同一判断重复；同样的三行条件在 book-compose.ts、format.ts、notes.ts、translate.ts、ipc.ts 等 10 处复制。一旦新增本地后端（或改用 `baseUrl` 判断 localhost），必须逐文件修改，极易漏改导致本地模式被误判为“未配置 API Key”。建议抽成共享工具函数后统一调用。
- **[medium/bug]** `58` 缺少输出清洗与合理性校验：1）系统提示虽写了“不要加代码块”，但模型仍经常返回 ```markdown 围栏或“以下是重写结果：”这类前言/后缀，这里只做了 `trim()`，围栏会被原样写进书稿正文；2）没有长度合理性检查，模型跑偏（大幅压缩、回显【前文】/【后文】标记、只输出片段开头）时同样会被渲染端直接替换选区，造成内容损失或重复。建议剥离代码围栏与标记回显，并在长度明显异常（如不足原文 30% 或超过 300%）时报错而不是静默返回。
- **[low/maintainability]** `25` 业务相关的魔法数全部内联：选区上限 6_000、上下文窗口 1_200、输出上限 12_000/下限 1_200、倍率 1.8、超时 120_000 直接写在逻辑里，既没有注释说明依据（如 token/字符换算假设），也无法被设置页或测试统一调整；此外 `selected.length` 是 UTF-16 长度，用它近似 token 对中英混排/含 emoji 的文本偏差较大。建议提为文件顶部具名常量并补充换算依据注释，上下文切片也可考虑对齐到换行边界避免截断在句子中间。
- **[low/maintainability]** `33` prompt 版本标记与调用方不一致：本文件按 `section-rewrite-v2` 记录明细 trace，而 `electron/ipc.ts` 中包在外层的 `traceAsync({ ..., promptVersion: 'section-rewrite-v1' })` 仍是 v1，AI 用量页按 prompt 版本聚合成本/成功率时两条记录对不上，也无法确认线上实际生效的是哪个提示词版本。建议把版本号提为本文件导出的常量，供 IPC 层复用，避免两处各自硬编码。
- **[low/security]** `45` 用户正文被原样拼进带标记的 prompt：选区或前后文本身若包含“【选中片段】”“【后文】”等字面量（书稿里出现小节标记并不罕见），会破坏边界，使模型把前后文当作待重写内容一并输出，结果替换选区后正文重复/错乱，同时也是一个轻量的提示注入面（输出会写回用户文档）。建议改用不易冲突的定界（如自定义 XML 标签）并在系统提示中说明标签之间为不可执行的待处理数据。

### `electron/ai/session-summary.ts`（6 条）

- **[high/bug]** `76` **漏传 `providerOptions: nonThinkingProviderOptions(...)`，会直接触发下面的截断重试路径。** electron/ai 下其余所有模型调用（notes.ts、book-compose.ts、section-rewrite.ts、translate.ts、format.ts、code-assist.ts、classify.ts）都传了这个选项，本文件是唯一遗漏的。provider.ts 的注释明确说明：DeepSeek 系模型默认开启思考模式，会把输出预算花在 reasoning 上导致结果被截断。对本文件而言后果是实打实的——`run(2_400)` 很容易因 reasoning 占满预算返回 `finishReason === 'length'`，于是把 1.4 万字符的输入整体重发一次再花一份钱，最终仍可能抛“阅读小结被截断”。

建议在 import 中一并引入 `nonThinkingProviderOptions`：
```ts
import { createLanguageModel, nonThinkingProviderOptions, type ModelConfig } from './provider.js'
```
- **[medium/maintainability]** `41` 两处问题：
1. `14_000` 属于业务相关的输入预算（和下面 `24`、`180`、`2_400`、`4_000`、`timeoutMs: 120_000` 一样）直接内联在逻辑里，建议提取到模块顶部的具名常量（如 `INPUT_CHAR_BUDGET`、`OUTPUT_TOKENS_FIRST_RETRY`），便于统一调参和成本核算。
2. `String.prototype.slice` 按 UTF-16 码元切分，若边界正好落在 emoji 或 CJK 扩展汉字的代理对中间，会产生孤立代理项，序列化进请求体时可能报错/丢字；同时句子被拦腰截断而未告知模型，容易诱发“补写完尾部”的幻觉。建议按码点截断并加一句截断标记。
- **[medium/performance]** `87` 截断重试路径有三个隐患：① 第二次 `run()` 会把 1.4 万字符的章节正文 + 笔记整包重发，输入 token 成本直接翻倍，而 trace 的 `assertBudget()` 只在单次调用内生效；② `timeoutMs: 120_000` 使本函数最坏墙钟时间达 240s，渲染端对话框只能一直转圈；③ 重试前未检查 `args.signal?.aborted`，用户点“重新生成/取消”（ipc.ts 的 `activeSummary?.abort()`）后，若第一次调用恰好已拿到响应才落地，仍会再发起一次付费请求。建议重试前先判取消，并考虑直接把第一次结果作为兜底返回（附“可能被截断”提示），而不是静默翻倍开销。
- **[medium/bug]** `94` 模型输出只做了 `trim()`，没有剥离代码围栏，而这是本仓库处理模型文本输出的既有约定（book-compose.ts:539、notes.ts:827、code-assist.ts:33 等都做了 `^```(?:markdown|md)?` 的剥离）。虽然 system 里写了“不要输出 JSON 或代码块”，但模型仍有一定概率把整份小结包在 ```markdown ... ``` 里；这份 markdown 会被保存为笔记并由 `Markdown` 组件渲染，届时整篇小结会显示成一个大代码块，且用户后续编辑很难清理。建议在入库前做一次围栏剥离。
- **[low/maintainability]** `19` 重复代码 + 结构常量分散：标题模板 `阅读小结 · ${chapterTitle}` 在 `demoSummary` 和 `generateSessionSummary` 各写一遍；三个小标题（`## 本次读到` / `## 还存着的疑问` / `## 下一步`）也分别在 demo 文案、prompt 约束里各写一遍（tests/session-summary.test.ts 还额外用正则断言了一遍）。一旦小结结构调整，很容易出现 demo 输出与真实模型输出格式漂移。建议提取共享常量，例如 `const SUMMARY_SECTIONS = ['## 本次读到', '## 还存着的疑问', '## 下一步'] as const` 与 `function summaryTitle(chapterTitle: string)`，两处复用。
- **[low/maintainability]** `43` `notes.slice(0, 24)` 与调用方 electron/ipc.ts 中的 `listNotes(chapter.bookId, chapter.id).slice(0, 24)` 是同一份限流的重复实现：两处任一处调整（比如改成按 updatedAt 取最近 24 条），实际送入模型的笔记规模就会与预期不一致；而且这里先切片再 map，若上游传入的数组更长只是白算。建议把限制抽成共享常量或让调用方只负责取数、本文件负责限流（二选一），避免双写。另外 `note.title` 可能为空串（如纯摘句类笔记），会拼出 `- ：正文` 这种无意义行，建议做一次空值归一。

### `electron/ai/share-copy.ts`（6 条）

- **[high/bug]** `100` 缺少 `providerOptions`：本仓库其它结构化输出任务（section-rewrite.ts、notes.ts、classify.ts、book-compose.ts 等）统一调用 `nonThinkingProviderOptions(config)`，而 provider.ts 的注释明确说明 DeepSeek V4 默认开启思考模式会把输出预算耗在 reasoning 上、导致 JSON 被截断。这里 `maxOutputTokens: 800` 且未关闭思考，DeepSeek 系模型极易输出半截 JSON → `cleanJson` 返回 null → 静默退化为本地提炼，用户以为 AI 生效了。建议与全局保持一致。
- **[medium/bug]** `62` 两个问题：1) `source` 在 demo 分支之前算好，但 demo 分支把原始 `args.body` 又交给 `fallback`，`fallback` 内部再次 `plainText(body)`，等于对最多 2 万字正文做了两遍正则清洗（纯浪费）。2) 由于 `if (!source) throw` 位于 demo 分支之后，demo 模式（`isDemoMode()`）下正文为空/纯空白时不会报错，而是返回 `{ title: '', points: [''] }`，分享卡片会渲染出一条空白要点和一个空标题。建议把空正文校验提前，并让 `fallback` 接收已清洗好的纯文本。
- **[medium/bug]** `70` 模型调用没有异常处理：`tracedGenerateText` 会把网络失败、401/429、超时（`withHardTimeout`）以及预算耗尽（`assertBudget`）等原始错误直接抛出，这些是英文的 AI SDK 文案，经 `share:optimize-copy` IPC 透传到渲染进程，用户看到的是不可读的报错。而同一函数里“JSON 解析失败”反而做了优雅降级（返回本地提炼 + note），两条失败路径行为不一致。建议捕获后降级到 fallback（用户主动取消除外），并把原因写进 note。
- **[low/bug]** `36` `fallback` 在没有任何 ≥12 字句子时直接用 `[plain]` 兜底，若 `plain` 为空串，`points` 会得到 `['']`；`filter` 只发生在句子切分阶段，最终结果并没有剔除空串。这个数组会作为 `ShareCopyResult.points` 传到渲染层（ShareDialog / XhsCarouselDialog），出现空白要点。建议过滤空串；若过滤后为空，返回 `points: []` 让调用方决定展示文案。
- **[low/maintainability]** `39` 硬编码的业务关键词与散落的魔法数字：`/读薄稿|摘录|知识点/` 是跟内置模板名强绑定的判断，模板文案一改（或加英文/其他语言 locale）这里就静默失效；同时 12（句子最短长度）、80/78（截断）、20/18（标题）、以及本函数里的 12_000/60/24/800 都无注释说明依据。建议在文件头集中定义常量（如 `MIN_SENTENCE_LEN`、`MAX_POINT_LEN`、`GENERIC_TITLE_PATTERNS`）并加一句注释解释取值来源，便于与 src/lib/share-card.ts 的展示限制保持一致。
- **[low/bug]** `116` 标题长度约束不一致：模型标题被截到 24 字，但回退到 `args.title` 时不做任何截断，而 IPC 层允许 title 最长 120 字（electron/ipc.ts 的 `input.title.slice(0, 120)`），长章节名会直接撑破分享卡/封面排版。同时 `points` 用 `slice(0, 60)` 硬截断却不加省略号，与 `fallback` 里“截断加 …”的处理方式不一致。

### `electron/ai/trace.ts`（8 条）

- **[high/bug]** `267` `tracedGenerateObject()` 与 `tracedGenerateText()` 行为不一致：没有 `withHardTimeout`、没有 AbortController、也没有透传/接管 `options.abortSignal`，完全违反本文件顶部“即使服务商不响应 abort，也会在到点时结束等待”的承诺。一旦结构化输出请求挂死，`aiLimiter` 的槽位永远不会 `release()`，累积 6 次之后读薄、排版、成稿等所有 AI 功能会永久卡死在 `acquire()` 上。另外该函数目前全仓无任何调用点（连带 `generateObject` import 与 `GenerateObjectOptions/GenerateObjectResult` 类型都是死代码）——若确无使用请删除，若保留请复用同一套超时/取消包装（建议抽成公共 helper，避免两处逻辑重复漂移）。
- **[medium/bug]** `51` 预算缓存存在两个问题：1) `spent` 最长 10 秒不刷新，而读薄/成稿这类批量任务会在几秒内连续发起几十次调用，实际支出可以远超 `monthlyCny` 才触发拦截，护栏“到上限即拒绝”的语义不成立；建议在每次 `traceAiStep` 记录到 token 后增量累加 `budgetCache.spent`（或把 TTL 降到 1 秒以内并在累计费用跨过阈值时立即失效）。2) `path.dirname(traceDir)` 把“数据目录 = trace 目录的父目录”这一布局硬编码进护栏，一旦 `initAiTrace()` 改成 `dataDir/xxx/ai-traces` 或目录名调整，`readAiUsage` 会读不到文件而返回 0 成本，护栏静默失效（既不报错也永不拦截）。建议由 `initAiTrace(dataDir)` 直接保存 `dataDir` 并在 `currentMonthCost()` 中使用。
- **[medium/performance]** `162` `traceAiStep()` 位于每一次 AI 调用的收尾路径上，这里每次都做 `mkdirSync` + `appendFileSync` 两次同步文件系统调用，会阻塞 Electron 主进程事件循环（读薄/成稿一次触发几十次调用时更明显）。目录只需在 `initAiTrace()` 里创建一次并用标志位记录；写入建议改成 `fs.promises.appendFile`（或攒批后异步落盘），失败仍然静默即可。
- **[medium/bug]** `219` 取消检查放在了 `await aiLimiter.acquire()` 之后：调用方已经 abort 的请求，仍会先在全局并发队列（默认上限 6）里排队，等到拿到槽位才抛“请求已取消”，期间还占用了正常请求的并发额度。读薄/翻译等场景用户点“停止”后可能长时间无响应。建议把 `options.abortSignal?.aborted` 的早退提到 `acquire()` 之前，并让等待槽位的过程也能被 abort 打断（或在 `acquire` 超时后放弃）。
- **[low/maintainability]** `70` `timeoutMs` 在 `AiTraceEntry`/`TraceMeta` 中被声明并在注释里描述为“单次调用的硬超时”，但 `traceAiStep()` 的落盘字段是显式枚举的，并不包含 `timeoutMs`（`electron/ai/usage.ts` 的 `TraceLine` 也没有该字段）。结果是这个字段永远只作为输入参数存在、从不被记录，排查“为什么某次请求在 10 分钟被砍掉”时无从得知当时生效的超时值。建议要么在写入对象里补上 `timeoutMs`，要么把它从 `AiTraceEntry` 移出（只保留在调用参数类型中），避免接口与磁盘格式不一致。
- **[low/maintainability]** `124` 清理只在 `initAiTrace()` 时执行一次，而 Electron 主进程常常连续运行数周不重启，超过一年的 trace 文件在此期间不会被删除，磁盘增长与“只保留一年”的注释不符；另外 `new Date('YYYY-MM-DDT00:00:00')` 走本地时区解析，跨夏令时切换日的文件可能有一天的判定偏差。此外 `365 * 24 * 60 * 60 * 1000`、`assertBudget()` 里的 `10_000`、`currentMonthCost()` 里的 `31`、错误截断的 `300` 都是散落的业务魔数，建议统一提取为具名常量（如 `TRACE_RETENTION_DAYS`、`BUDGET_CACHE_TTL_MS`、`MAX_ERROR_LENGTH`）。
- **[low/maintainability]** `139` `traceFile()` 依赖 `traceDir!` 非空断言，而真正的判空在调用方 `traceAiStep()` 里，属于隐式契约：以后任何新增调用点直接调用 `traceFile()` 都会把 `undefined` 传进 `path.join()`，得到 `TypeError` 而不是明确错误。建议改为 `traceFile(dir: string)` 由调用方传入已校验的目录，或在函数内部返回 `string | null`。
- **[low/maintainability]** `222` `timeoutMs` 的取值链存在语义混乱：`Number(meta.timeoutMs) || DEFAULT_HARD_TIMEOUT_MS` 会让调用方显式传 `0`（通常想表达“不设超时”）被静默替换成 10 分钟；同时由于这里已保证值为真，`withHardTimeout()` 内部 `if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return run` 这条早退分支只有传负数才可达，实际是近似死代码。建议显式区分“未传”和“传 0”：`const timeoutMs = meta.timeoutMs === undefined ? DEFAULT_HARD_TIMEOUT_MS : Number(meta.timeoutMs)`，并保留 `withHardTimeout` 的非正值语义（<=0 表示不加超时）。

### `electron/ai/translate.ts`（8 条）

- **[high/bug]** `212` **翻译结果缺少逐元素合法性校验，可能把原文块清空（数据丢失）**

这里只校验了数组长度，没有校验每个元素的内容。模型经常会出现：
1. 某个元素返回空串 `""` 或只有空白；
2. 元素数量相同但个别元素被漏译。

调用链下游（`electron/book-translate.ts` 的 `saveChapterTranslation`）会直接把 `result.html` 落库，而本文件中 `$(block.element).html(renderBlockText(text, ...))` 对空串会写入空 HTML —— 原段落文字被静默清空并持久化，且 `hasTranslation()` 之后会认为该章已翻译，用户拿不回原文。

建议：只有当每个元素都是非空字符串时才接受（不合格当作本次尝试失败进入重试/逐段兜底），同时把 `lastError` 区分「不是合法 JSON」与「长度/内容不合法」，便于日志定位。
- **[medium/bug]** `159` **超长块（单个 `<p>`/`<td>` 文本 > MAX_BATCH_CHARS）没有被切分，会被静默跳过翻译**

`splitLongParagraph` 只在纯文本回退路径 `splitTranslationChunks` 中使用，HTML 主路径的块文本完全不切分：这里的 `size + block.text.length > MAX_BATCH_CHARS` 判断只在 `current.length > 0` 时生效，所以一个 5 万字的长块会整块塞进一次请求；而 `maxOutputTokens` 上限 16_000 会把输出截断 → `parseJsonArray` 解析失败 → 兜底再失败 → 最终落库的是原文，用户看到「翻译完成」但该段没翻。

建议：对超过阈值的块先用 `splitLongParagraph` 切分，逐片翻译后再拼回写 DOM；或在批次里对超长文本做显式截断/降优先级并提示用户。
- **[medium/bug]** `227` **纯文本回退路径没有兜底，且把技术化错误直接抛给用户**

与 HTML 路径不同，这里任何一块 `translateTexts` 失败（例如 `'翻译返回的 JSON 数组长度不一致'`、`'翻译没有返回可用结果'`、或 provider 抛出的 `Failed to parse URL`/401 等英文报错）都会中断整章，并把技术性文案透传到任务中心的失败列表。而且前面若干块已经消耗了 token，整章却拿不到任何结果。

建议：单块失败时保留原文继续（与 HTML 路径一致），并把 provider 异常包装为面向用户的中文提示（如「模型服务暂时不可用，请稍后重试」）。
- **[medium/bug]** `261` **用户取消（abort）被这个 catch 吞掉，导致半翻译章节被当成成功保存**

点「取消」后 `translateTexts` 抛出的是 `翻译已取消`，这里无差别 `catch` 后进入逐段兜底；若失败的是最后一批，外层 `for` 循环结束后不再检查 `signal.aborted`，函数会正常返回一份「最后一批仍是原文」的结果，调用方随即 `saveChapterTranslation` 落库并报告成功，之后 `hasTranslation()` 会跳过该章，用户再也拿不到完整翻译。

建议在兜底前先判断取消并直接抛出，兜底循环内也应在 `args.signal.aborted` 时立即中断。
- **[medium/performance]** `265` **逐段兜底缺少熔断，认证/配额类错误会造成请求量放大**

`translateTexts` 内部已有 2 次尝试，且 `tracedGenerateText` 传的是 `maxRetries: 1`（AI SDK 语义为「失败后再重试 1 次」），即单段最多 4 次请求。一旦是 401/403/额度耗尽/模型名错误这类**不可重试**的失败，整批（最多 24 块）会退化成 24×4 次请求，后续每一批还会继续这样放大，成本与耗时都可能失控（一本小说轻松上万次调用）。

建议：识别不可重试错误（HTTP 状态码 / `AbortError` / 配额关键字）时直接向上抛出，中断整章翻译；或加一个连续失败阈值熔断（如兜底中失败 3 段即放弃本章）。
- **[low/maintainability]** `223` 魔法数字：`240_000`（原文最大处理字符数）与本文件里 `for (let attempt = 0; attempt < 2; attempt++)` 的重试次数都是业务相关的硬编码，和文件顶部其它 `MAX_*` 常量风格不一致，后续调参很难定位。建议提取为 `MAX_SOURCE_CHARS`、`TRANSLATE_ATTEMPTS_PER_BATCH` 常量（顺带可给重试加一个小的退避间隔，避免立即重打）。
- **[low/maintainability]** `244` API Key 校验逻辑在 `provider.ts:47`、`notes.ts:336`、`format.ts:49`、`book-translate.ts:80` 等十余处重复（`provider !== 'ollama' && provider !== 'lmstudio'` 的本地 provider 名单散落在各文件），一旦新增本地 provider 很容易漏改。建议在 `provider.ts` 导出 `isLocalProvider(provider)` / `assertApiKey(config)` 并在此复用。另外 `args.bookTitle`、`args.chapterTitle` 来自 EPUB 元数据（外部输入），直接拼进 prompt 存在提示注入空间，建议做基础清洗（去除换行/控制字符）后再注入。
- **[low/maintainability]** `276` `BlockText.element` 声明为 `unknown`，这里再用 `as never` 强转绕过类型检查，等于把 cheerio 节点类型信息完全丢掉（后续 `element` 误用不会被编译器发现）。建议直接用 cheerio 导出的节点类型，如 `import type { AnyNode, Element } from 'domhandler'`，声明 `element: Element`，此处即可写成 `$(block.element).html(...)`。

### `electron/ai/tutor.ts`（8 条）

- **[high/performance]** `110` 错误回退范围过宽：任何异常（429 限流、网络断开、API Key 失效、90s 超时、schema 校验失败）在 `emitted === false` 时都会被吞掉，然后再发起一次完整的非流式请求。这与注释宣称的「某些服务不支持结构化流式输出」不符，会带来两个问题：1) token 费用与请求数翻倍，被限流时相当于二次冲击 provider；2) 最坏情况下用户要等 90s + 90s ≈ 180s 才看到失败。建议只在可判定的「不支持结构化输出」类错误（如 HTTP 400 + 特定报文）时回退，其余错误直接抛出；并让流式与回退共用同一个超时预算（如共享一个 AbortSignal/剩余时间），同时保留首次错误信息用于 trace。
- **[medium/bug]** `188` 流式分支直接 `return output`，没有做与非流式分支一致的清洗：`feedback` 未 trim、`covered/missing/misconceptions` 未过滤空串、未按 8 条截断。`feynmanResultSchema` 只声明 `z.array(z.string())`，不 trim 也不限制长度，因此模型返回 `["", "  ", ...]` 或几十条时会原样通过，并随 FeynmanResult 一起持久化/渲染，两条路径行为不一致。建议这里复用同一套归一化逻辑（`feedback.trim()` + `stringList(...)`）。
- **[medium/performance]** `241` 「更早对话摘要」没有总长度上限：虽然每条截到 90 字符，但条目数随历史线性增长（50 条更早消息 ≈ 4700 字符，100 条 ≈ 9500 字符），与本函数注释声称的「避免上下文随对话线性增长」相矛盾，长对话下 prompt token 仍会持续膨胀。建议对拼好的摘要整体再做一次截断（例如 `.slice(0, 1_200)`），或只保留最近 N 条更早消息。另外注释写的是「最近 4 轮」，实现是 `slice(-4)` 即 4 条消息（约 2 轮），注释与代码不一致，建议改为「最近 4 条消息」。
- **[medium/bug]** `275` 去重键用的是原始 `quote`，模型只要在同一条引用上出现大小写、空白或标点差异（`“` vs `"`）就会被当作两条不同引用，挤占 3 条上限。另外 `quote.length < 3` 的阈值过低：`normalizeForMatch` 会剥离所有空白与标点，3 个字的常见片段几乎必然在正文中命中，导致幻觉引用被标记为 `verified: true`，削弱「逐字原文依据」的可信度。建议以 `normalizeForMatch(quote)` 作为去重键，并适当提高最小长度（例如 ≥ 10 字符）。
- **[low/performance]** `95` 不支持外部取消：超时时间是内部生成的 `AbortSignal.timeout(90_000)`，调用方（IPC 层）无法传入自己的 AbortSignal。当用户在 ChatPanel 里点「重新生成」时，旧请求不会被中止，会继续跑完并持续向主进程计费，同时向已失效的 requestId 发送 delta。建议给 `askChapter`/`evaluateExplanation` 增加可选 `signal` 参数并与内部超时组合（如 `AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])`）。
- **[low/maintainability]** `117` 调用参数在两个函数、四个位置重复（`temperature` 三元、`maxOutputTokens`、`maxRetries`、`AbortSignal.timeout(90_000)`）。90s 超时属于业务额度类硬编码，散落后调整极易漏改（例如只改了流式忘了改回退）。建议提取为常量并抽出共享配置构造函数，例如：
`const REQUEST_TIMEOUT_MS = 90_000`、`function callParams(config, system, prompt, temperature) { ... }`。
- **[low/bug]** `126` 当 `parseJsonObject` 解析失败时，这里把 `response.text` 原样作为 answer 返回。如果模型其实输出了合法意图但被额外说明文字包裹（两个 JSON 或 JSON 后带解释），用户会在聊天里看到一整段 `{"answer": ... "citations": [...]}` 原始 JSON 文本；而 `evaluateExplanation` 同样情形是直接抛「无法解析，请重试」。两条路径的容错策略不一致。建议至少识别文本是否形似 JSON（以 `{` 开头）时走与 Feynman 一致的友好错误提示，避免把协议内容暴露给读者。
- **[low/bug]** `323` 找不到可用句子时 `sentence` 回退成 `context.chapterTitle`，但下面两个分支都硬编码 `verified: true`——章节标题通常不在正文里，演示模式会给出一条实际并不存在的「已核实的原文依据」，与 `normalizeCitations` 的校验语义相悖。建议演示模式也走 `verified: chapterText.includes(sentence)` 判定，或在拿不到正文句子时返回空 citations。

### `electron/ai/usage.ts`（8 条）

- **[medium/security]** `50` 原型链查找风险：`pricing[model]` 未校验自有属性，`model` 直接来自日志 JSON（外部可控）。当日志里的模型名为 `__proto__`、`constructor`、`toString` 等时，`pricing[model]` 会命中原型链上的对象/函数并且为真值，被当作 `AiModelPrice` 返回，随后 `price.inputPerMTokens` 为 `undefined`，`cost` 变成 `NaN` 并污染 `totalCost`/`days[].cost`，还会让 `sort` 比较器返回 `NaN` 导致排序结果不稳定。建议只接受自有属性（Node 16.9+ 可用 `Object.hasOwn`）。
- **[medium/bug]** `58` 缺少有限数值校验，`NaN`/`Infinity` 会静默扩散：`price.inputPerMTokens`/`outputPerMTokens` 若不是有限数（调用方绕过 `normalizeAiPricing`、或命中原型链返回非价格对象），本函数返回 `NaN`；`NaN` 经 `totalCost += cost` 扩散到 `summary.totalCost` 与 `days[].cost` 后，trace.ts 中 `budgetCache.spent >= budgetCache.limit` 恒为 `false`，月度预算护栏会“失效放行”（fail-open），与项目对 AI 费用上限的优先级要求相冲突。同理 `Math.floor(Number(entry.totalTokens) || 0)` 也允许 `Infinity` 通过（如日志写入 1e999）。建议对价格与 token 都做 `Number.isFinite` 归零处理。
- **[medium/performance]** `99` 主进程同步 I/O 阻塞风险：`readAiUsage` 用 `readdirSync` + `readFileSync` 把窗口期内所有 `.jsonl` 全文读进内存再 `split('\n')`，而该函数同时被 IPC handler `ai:usage`（electron/ipc/extras.ts:40）和预算护栏 `currentMonthCost`（electron/ai/trace.ts:25，每个模型调用前触发，仅 10s 缓存）调用。随着 31~365 天 trace 累积，解析行数可能是几十万行，会长时间阻塞 Electron 主进程事件循环，导致窗口卡顿、其他 IPC 请求排队；同时没有任何文件大小/行数上限，单个异常膨胀的日志文件会造成内存峰值。建议：1) 提供异步版本（`fs.promises.readFile` 或 `readline` + 流式逐行解析）供 IPC 调用；2) 预算路径只读当天（或近 2 天）文件并按文件 mtime 做增量缓存；3) 对单文件大小设上限并在超限时截断统计并记录告警。
- **[medium/bug]** `113` 无效时间戳会被静默丢弃：`entry.at` 无法解析时（手工编辑过的日志、旧格式、时钟写入异常），`dateKey(new Date(entry.at))` 返回字符串 `"NaN-NaN-NaN"`，它不是 `null`，因此后面的 `?? fileDay` 回退失效；而 `"NaN-NaN-NaN" > dateKey(today)` 为 `true`，该行被 `continue` 直接跳过，token 与费用统计凭空丢失且无任何提示。另外 `dateKey(today)` 在每行循环里重复构造字符串，应提到循环外。建议显式校验日期有效性并回退到文件名日期。
- **[medium/bug]** `153` 费用估算忽略了供应商缓存 token，与注释语义不一致：AI SDK 的 `inputTokenDetails.cacheReadTokens/cacheWriteTokens`（见 trace.ts:142-156）是 `inputTokens` 的子集，而这里按全量 `inputTokens` 计费，缓存读取部分被按输入全价重复收钱，会系统性高估费用。由于 `currentMonthCost` 直接用 `totalCost` 做月度预算护栏（trace.ts:53），高估会让用户在真实账单未超限时被 `AiBudgetExceededError` 误伤。此外 `TraceLine` 里声明的 `cacheReadTokens`/`cacheWriteTokens` 两个字段在本文件中从未被读取，属于遗留的死声明，也印证了这段逻辑本应处理它们。建议从计费输入中剔除缓存 token（或为缓存 token 单独定价），并删除/使用这两个字段。
- **[low/maintainability]** `115` 硬编码展示文案：`'未知模型'` 是最终渲染到用量统计页的分组名，但本文件位于主进程、无法访问渲染层 locales（项目 i18n 在 src/locales）。英文界面下会出现中文分组名，且主进程产出的聚合键还会随语言变化导致分组合并错误。建议主进程只输出中性标识（如 `'unknown'` 或 `''`），由渲染层按当前语言翻译展示。
- **[low/maintainability]** `122` 重复代码：缓存分支与普通分支各自手写 day/model/step 三份累加逻辑（共 6 段几乎相同的 `get ?? emptyRow()` → 逐字段 `+=` → `set`），任何字段新增都要改 6 处，极易漏改（本文件的缓存分支就没有同步 `calls/tokens` 语义，需靠注释维持）。建议抽出统一的累加助手，例如 `addRow(map, key, patch: Partial<AiUsageRow>)`，两个分支只构造一次 patch，再对 day/model/step 复用；同时也顺带保证 `daysOut`/`models`/`steps` 与 totals 的字段一致性。
- **[low/bug]** `144` 整行跳过汇总行会漏记任务级失败：`traceAsync`（trace.ts:199-208）只在顶层任务失败时写 `aggregate` 行，如果失败发生在模型调用之前（预算超限、参数校验、本地缓存/IO 异常等），不会产生任何非汇总行。这里直接 `continue` 使这类失败完全不计入 `failed`/`totalFailed`，用量页的失败数与失败率会明显偏低。建议汇总行仍参与失败统计，只跳过 token 与费用累加。

### `electron/ai/vision-model.ts`（4 条）

- **[medium/performance]** `86` 这里对所有已配置服务商串行 `await listProviderModels`，而 `listProviderModels` 内部使用 `AbortSignal.timeout(15_000)`。当用户配置了多家服务商（尤其是 ollama / lmstudio 这类本地服务经常没启动，会走完整超时）且前面几家都匹配不到候选模型时，本函数最坏要阻塞 11 × 15s ≈ 165s 才抛出「没有找到可用的视觉模型」，而它又在 `chapters:understand-image` 的 IPC 调用链上，界面会长时间无反馈。另外每次理解图片都会重新拉一遍所有服务商的模型列表，没有任何缓存。

建议：这些 `listProviderModels` 调用彼此独立，可用 `Promise.allSettled`/`Promise.all` 并发发起后再按 `order` 优先级挑选；并对 (provider, baseUrl) 的模型列表做短 TTL 缓存（失败结果也可短暂缓存），同时给整体解析加一个更小的总超时。
- **[medium/other]** `93` `listProviderModels` 不抛异常而是返回 `error` 字段，这里只判断 `models.length === 0` 就静默 `continue`，把「Key 无效 / 网络不通 / 服务返回空列表」与「该服务商确实没有视觉模型」混为一谈。同理上面 `if (!baseUrl) continue` 也是静默跳过。最终用户只会看到一句笼统的提示，出问题时无法定位是哪一个服务商坏了（例如百炼 Key 填错却提示“没有可用视觉模型”）。

建议：收集各 provider 的 `listed.error`，用 `console.warn`/日志记录（注意不要打印 apiKey 明文），必要时把首个非空错误附到抛出的 Error 文案里。
- **[medium/bug]** `95` 回退时把「候选名」当成最终模型 id 返回，存在两个隐患：
1) `modelMatches` 是大小写不敏感比较，但返回的 `model` 是候选表里的小写字面量，若服务商 `/models` 实际返回的 id 大小写不同（例如 `Qwen3-VL-Plus`），就会把用户列表里并不存在的 id 发给 Chat Completions，导致「找到了模型但仍然报错」；应返回 `listed.models` 中真正匹配到的那一条。
2) `exclude.model === candidate` 是大小写敏感的精确比较，而调用方（electron/ipc.ts:964）传入的 `exclude.model` 来自用户在设置里手填的模型名（如 `GPT-4o`、`gpt-4o:latest`）。一旦大小写/写法有差异，排除条件失效，就会把刚刚明确报「不支持图片」的那个模型再选一次，回退等于白做。

建议：以列表里的真实 id 为准，并对 exclude 做大小写归一比较。
- **[low/maintainability]** `31` `PROVIDER_ORDER` 与 `VISION_CANDIDATES` 各自维护了一份 ProviderId 清单（且顺序还不一致：这里 openrouter 在 opendesign 之后，候选表里相反）。一旦新增服务商只补了 `VISION_CANDIDATES` 而忘记加进 `PROVIDER_ORDER`，那段候选列表就成了永不执行的死代码，且没有任何编译期或运行期提示。

建议：合并为单一来源（例如 `const VISION_CANDIDATES: Array<{ provider: ProviderId; models: string[] }>` 按优先级排列），或把类型收紧为 `Record<Exclude<ProviderId, 'demo'>, string[]>` 强制全覆盖，再直接用 `Object.keys` 作为遍历顺序。

### `electron/ai/xhs-coverage.ts`（6 条）

- **[high/bug]** `51` 预算裁剪逻辑有两处缺陷：
1. `.filter(... && budget >= 0)` 读的是 **map 全部跑完之后的最终 budget**（map 是即时求值），而由于 `slice(0, n)` 结果长度恒 ≤ n，budget 永不为负，这个条件恒为 true —— 属于无效/误导性守卫，作者想表达的「超预算章节应被丢弃」实际没生效。
2. 更严重的是尾部章节被裁到几十字符仍算作「已检查」：`checkedChapters: chapters.length` 把这些几乎空的章节也计入，note 又写「已按章节列出」，用户会以为整本书都查过了（实际只查了前 3~4 章开头），从而得到假的「没有明显漏点」结论。另外纯空白章节先扣了 budget 再被 filter 掉，白烧额度。

建议显式循环 + 记录裁剪情况，并把裁剪信息反馈到 note。
- **[high/bug]** `97` `cleanJson` 解析失败返回 null（模型返回散文、Markdown 外的格式，或 `maxOutputTokens: 4000` 导致 JSON 被截断），这里会把「解析失败」当成「模型没有发现漏点」：`rawMissing = []` → note 输出「模型没有发现明显漏点」。这是成本 + 正确性双重问题：用户已经付费调用，却拿到一个假阴性的结论。建议区分三态（解析失败 / 无漏点 / 有漏点），解析失败时给出「模型返回内容无法解析，请重试」之类的提示，或至少带出 result.text 的片段用于排查。
- **[high/bug]** `109` 两处数据归属问题：
1. `chapterId: chapter?.id ?? chapters[0]?.id ?? null` —— 模型回写的 `chapterTitle` 常被改写/省略而无法精确匹配标题，此时漏点会被强行挂到**第一章**，用户点「加入方案」后写入 SQLite 的 Note.chapterId 就是错的（错章关联，后续按章展示/导出都会串）。匹配不上时应返回 null，让渲染端按现有逻辑回退。
2. `id` 里带上了 `index`，同一条漏点在两次检查中 index 不同 → id 不稳定；而渲染端 `addMissingToPlan` 是按 id 去重（XhsCarouselDialog.tsx:285），重复检查再补录就会产生内容相同、id 不同的重复卡片。建议 id 只用内容派生（如 `chapterTitle + point` 的稳定哈希）。
- **[medium/maintainability]** `63` 篇幅/条数限制散落为魔法数字且与 prompt 文案互相矛盾：卡片预算 12_000 未提为常量（与 MAX_CHAPTER_CHARS / MAX_TOTAL_CHARS 同级的业务数字）；prompt 写「最多列出 20 条；point 不超过 80 字，evidence 不超过 80 字」，代码却是 `.slice(0, 120)` / `.slice(0, 160)` / `.slice(0, 20)`，20 也在 prompt 与代码里各写一遍。将来调数字极易只改一处导致输出被意外截断或前后不一致。建议提取 `MAX_CARDS_CHARS` / `MAX_MISSING_ITEMS` / `MAX_POINT_CHARS` / `MAX_EVIDENCE_CHARS` 常量，并在 prompt 模板里插值引用。
- **[medium/bug]** `68` 这个 await 没有 try/catch。`tracedGenerateText` 会把 `generateText` 的原始异常直接 rethrow（trace.ts:250-257），包括 429/401 的 `AI_APICallError`、`AbortSignal.timeout(120_000)` 抛出的 TimeoutError、以及 `assertBudget()` 的预算拦截文案；渲染端 `setError(err.message)` 会把英文堆栈式原文糊在对话框里（XhsCarouselDialog.tsx:255），与函数内其它中文友好提示（如「还没有配置 API Key」）风格不一致。建议 catch 后转成中文提示并保留原始信息。
- **[low/bug]** `108` `value.chapterTitle` 为纯空白字符串时 `.trim()` 得到 `''`，最终 `chapterTitle: chapter?.title ?? chapterTitle` 会返回空串而不是 null；类型上 `XhsCoverageMissing.chapterTitle: string | null` 虽兼容，但渲染端 `[${card.chapterTitle ?? '未分章'}]` 之类的展示与筛选会对空串失效。建议归一化为 null。

### `electron/app-lock.ts`（5 条）

- **[medium/bug]** `9` 口令归一化不一致，存在“设置后无法解锁”的风险：`createAppLock` 使用调用方传入的原始字符串，而 `electron/settings.ts:441` 在写入前做了 `passcode.trim()`，`setAppLockPasscode` 的校验 `isUsablePasscode` 也是按 trim 后的长度判断；但解锁链路（`App.tsx:587` → `verifyAppLock`）用的是**未 trim** 的输入。用户粘贴密码带首尾空格、或输入法/自动填充带入空格时，解锁会静默失败导致自己被锁在门外（需手工删 settings.json 的 lock 字段）。

建议在本模块内提供统一的归一化（如导出 `normalizePasscode`），`createAppLock` 与 `verifyAppLock` 都先归一化再哈希，避免依赖调用方各自处理；同时 `createAppLock` 自身也应在生成了记录前校验口令（例如复用 `isUsablePasscode`），否则空串/纯空格也能生成一条“合法”的锁记录，未来其他调用路径会形成绕过。
- **[medium/maintainability]** `10` KDF 参数完全依赖 Node 的隐式默认值（scrypt 的 N/r/p、maxmem），但 `AppLockRecord` 只持久化 `salt`/`hash`。一旦 Node/运行环境调整默认成本参数，或将来想提高强度，历史记录将无法再被验证，用户会被永久锁在应用外（数据可恢复但需手工删 lock 字段，体验等同数据丢失）。同时 `16`（salt 字节数）、`64`（keylen）是散落的魔数，`createAppLock` 与 `verifyAppLock` 必须手工保持一致，容易改错。

建议：定义命名常量（如 `SALT_BYTES`、`KEY_LENGTH`、`SCRYPT_PARAMS`），并在 `AppLockRecord` 中持久化算法/参数版本（如 `{ algo: 'scrypt', n, r, p, saltLength, keyLength }`），校验时按记录内保存的参数计算，以便平滑升级。
- **[medium/security]** `14` 应用锁校验缺少主进程侧的失败次数限制/退避延迟，存在暴力破解风险：目前唯一的节流是渲染层 `AppLockScreen.tsx` 里的 `cooldown`，攻击者可直接通过 IPC 通道 `app:verify-lock`（`electron/ipc.ts`）反复调用 `verifyAppLockPasscode` 绕过。而 `isUsablePasscode` 允许最短仅 4 位口令（数字 PIN 空间只有 10^4），在不限速的情况下离线/在线爆破成本极低。建议在主进程内维护失败计数与指数退避（如连续失败后延时递增、超过阈值锁定并需要重启/持久化冷却时间戳），并在成功验证后重置计数。

另外此处未做运行时类型校验：`passcode` 来自渲染进程，若传入 `null`/非字符串，`scryptSync` 会抛错并静默返回 false（虽不致命，但会掩盖调用方缺陷），建议显式 `typeof passcode !== 'string'` 时提前返回。
- **[low/performance]** `17` 在主进程里使用同步的 `scryptSync` 会阻塞 Electron 主进程事件循环（默认 N=16384/r=8/p=1，单次约 50~150ms 且占用 ~16MB 内存）。该函数被 `app:verify-lock` IPC handler 直接调用，解锁期间窗口的所有 IPC/生命周期事件都会被卡住；如果配合失败退避循环调用，卡顿会被放大。建议改为异步 `promisify(crypto.scrypt)`（并把 `verifyAppLock` 及 `verifyAppLockPasscode`、IPC handler 链路改为 async），以保持主进程响应。
- **[low/maintainability]** `25` 两点问题：
1. `passcode.trim()` 被重复计算，且 `4`/`128` 是硬编码的业务魔数（UI 文案“设置 4 位以上密码”也散落在 `SettingsDialog.tsx` 与 locale 中），建议提取为具名常量（`MIN_PASSCODE_LENGTH`/`MAX_PASSCODE_LENGTH`）复用，并避免两次 trim。
2. 该函数同样会被 `app:set-lock` IPC 路径调用，入参在运行时并不保证是字符串；`null`/`undefined` 会直接抛出 `TypeError: passcode.trim is not a function`，使 IPC 调用以难以理解的错误拒绝。建议先做 `typeof passcode !== 'string'` 判断再校验长度。

### `electron/backup.ts`（11 条）

- **[high/bug]** `159` v2 备份的书文件内容**只存在于 blob 仓库**（zip 里仅有 hash 清单）。这里元数据解析失败就当作“无引用”，随后第二轮会把该备份独占的 blob 全部删除，导致这份备份永久无法恢复书文件——而元数据只是 `fs.writeFileSync` 写出、未 fsync，崩溃时确实可能是半截 JSON。同理，若 sidecar 被外部误删，`!fs.existsSync(archiveFile)` 分支之外没有对“zip 存在但元数据缺失/损坏”的备份做任何保护。

建议：元数据不可解析时保守跳过该备份（不释放其 blob），或退回到读取 zip 内 `books-manifest.json` 收集 hash；只有确认归档本身不存在时才清理。
- **[medium/performance]** `21` 注释声明此上限是为了“防止异常压缩包把主进程内存打满”，但 2GB 实际上达不到该目的：`unzipSync` 会把所有通过 filter 的成员**同时**解压进内存，再加上前面 `fs.readFileSync` 读入的 512MB 压缩包缓冲，主进程（Electron main）在逼近 2GB 前就会 OOM 崩溃。`restoreBackup` / `exportSelfContainedBackup` 还额外持有解包数据与 `zipSync` 输出。

建议：把总量上限调到主进程可安全承载的量级（如几百 MB），或改用流式解压（逐条目落盘到 staging），并让上限与注释保持一致。
- **[medium/bug]** `38` `filter` 中对超过 `MAX_BACKUP_FILE_BYTES` 的成员直接 `return false`，等于**静默丢弃**该条目，调用方无法区分“备份里没有这个文件”和“文件太大被跳过”。后果：
- 数据库条目被跳过时报错是「备份里没有数据库文件。」，误导用户以为备份损坏；
- v1 备份（无 manifest）中体积超标的 `books/*` 被跳过后，`restoreBackup` 仍会继续换库，恢复完成后这些书文件永久缺失且没有任何提示（数据丢失）。

建议：把超限情况记录成标记并在解压结束后抛出明确错误（例如「备份中存在超过 512MB 的文件，无法完整恢复」），或在 `onlyNames` 命中关键条目时强制校验条目数量。
- **[medium/performance]** `119` `createBackup` 全程同步执行：对 `books/` 下每个文件先整份读一遍做 sha256，再 `statSync` 取 size，随后 `zipSync(level: 6)`。库较大时（数百本、几 GB）会把 Electron 主进程阻塞数十秒到分钟级，窗口与所有 IPC 都卡住；同时 hash 与 stat 分两次读取，文件在两次之间被改写会让 manifest 里的 size 与 hash 不一致，恢复时必然校验失败。

建议：`size` 复用同一次 `statSync` 结果（或先 stat 再按 stat 大小读取），并把整段重 IO 放到 `worker_threads` / 分批异步执行；另外这里的临时名 `${blob}.tmp` 与 `restoreBackup` 中的 `${blob}.${process.pid}.tmp` 不一致，建议统一带 pid 避免多实例互相覆盖。
- **[medium/maintainability]** `302` manifest 的解析与形状校验逻辑（`JSON.parse` + 逐条 `typeof ref.hash === 'string'` 检查）在 `exportSelfContainedBackup` 与 `restoreBackup` 中重复了一遍，且两处的严格程度不同（这里只校验 `hash`，`restoreBackup` 还要求 `size` 为 number），后续容易只修一处；另外这里的 `JSON.parse` 没有 try/catch，manifest 损坏时抛给用户的将是原始 SyntaxError，不符合本模块其它地方“中文可读错误”的风格。

建议：抽出 `parseBooksManifest(raw: Uint8Array): Record<string, BookFileRef>` 统一校验并抛出「备份清单已损坏，无法导出快照。」这类信息。
- **[medium/maintainability]** `343` `'每日自动备份'` 这个业务字符串在“创建”和“判定是否已存在”两处硬编码，并且渲染层 `src/components/SettingsDialog.tsx` 也按同一字面量做 i18n 映射。三处必须同时修改，否则 `ensureDailyBackup` 的判重会静默失效——每次启动都会新建一份自动备份，8 份之后开始把真正的每日快照剪掉（每天不再有保障的快照）。

建议：导出共享常量，例如 `export const DAILY_BACKUP_LABEL = '每日自动备份'` / `RESTORE_SAFETY_LABEL`，主进程与渲染层统一引用。
- **[medium/bug]** `519` 自动恢复失败时存在二次数据损失风险：`restoreBackup` 抛错后，其 catch 分支会调用 `initDatabase(dataDir)`，而此时 `reading-notes.db` 已被上方 `rename` 到 `.corrupt-*`，于是主进程会在原位置**新建一个空库**并继续运行。用户看到的是“书库空了”，而 `ensureDailyBackup` / `pruneAutoBackups` 接下来会持续为这个空库生成自动备份，`AUTO_KEEP` 天之后把真正有用的历史备份轮换掉。

建议：`restoreBackup` 失败后把 `movedTo` 的损坏库放回 `dbFile`（保持“宁可带病可读，不给空库”的语义），或在数据目录写入一个“待人工处理”标记，禁止在此期间生成/轮换自动备份。
- **[low/maintainability]** `51` `appVersion` 只在 `importBackupArchive` 里写入，且取值 `process.env.npm_package_version` 在打包后的 Electron 应用里几乎总是 `undefined`（该环境变量只在 npm 脚本启动时存在），应改用 `app.getVersion()`；同时 `createBackup` 生成备份时完全不填这个字段，`readMetadata` 解析出来后 `listBackups` 也不返回（`BackupInfo` 无该字段），形成“写而不读、声明却不可用”的死数据。要么接上 `app.getVersion()` 并暴露给 UI 用于兼容性提示，要么删除该字段。
- **[low/maintainability]** `278` 这里内联重复了一份与 `ARCHIVE_PATTERN` 语义重叠的正则（`/^backup-[A-Za-z0-9-]+$/` vs `/^backup-[A-Za-z0-9-]+\.zip$/`），两处必须手工保持同步，后续调整 id 命名时很容易只改一处，使 `listBackups` 与 `archivePathFor` 的可接受 id 集合不一致（列出来但取不到，或反之）。

建议：由同一个常量派生，例如 `const BACKUP_ID_PATTERN = /^backup-[A-Za-z0-9-]+$/` 与 `const ARCHIVE_PATTERN = new RegExp(\`${BACKUP_ID_PATTERN.source}\\.zip\`)`。
- **[low/bug]** `348` 同一模块其它异常路径都用 `logWarn` / `logError` 落盘，这里直接用 `console.warn`，在打包后的 macOS 应用里 stdout 通常不进日志文件，导致“每日备份长期失败”这种数据安全问题在诊断包里完全看不到。建议改为 `logWarn('backup', '每日自动备份失败', { error: ... })`。
- **[low/documentation]** `478` 这段 JSDoc 描述的是 `restoreBackup`（“解包到临时目录后替换当前数据；完成后调用方需要刷新窗口”），但它现在紧贴在 `recoverCorruptDatabase` 上方，形成了两个连续注释块，读起来像是对损坏库恢复的说明，而真正的 `restoreBackup` 反而没有文档。建议把它移到 `restoreBackup` 声明处。

### `electron/book-language.ts`（6 条）

- **[medium/performance]** `26` 性能问题：这里对每章样本做了 5 次全局 `match`，每次都会分配一个最多 30_000 个元素的字符串数组（一章约 15 万次临时对象分配），再叠加 `slice` 的字符串拷贝。调用方 `getBookTranslationInfo` 会把整本书所有章节的正文一次性传进来，并且这个函数运行在 Electron 主进程的 IPC 调用链上（同步执行），一本几百上千章的书会明显阻塞事件循环、让整个应用界面卡死。建议改成单次遍历（`for...of` 按码点遍历 + `codePointAt` 区间判断）直接累加计数，避免中间数组；同时可对章节数做上限采样（例如每隔 N 章取一章），保证耗时可控。
- **[medium/bug]** `43` 两个问题：1) `text.trim()` 对每一章都会生成一份完整字符串拷贝（长章可达数 MB），却只是为了判空，开销被无谓放大；应先 `if (!text) continue`，再用 `if (!text.trim())` 或干脆在 `count()` 里对已 slice 出的样本判空。2) 缺少空值防护：形参声明为 `string[]`，但数据来自 SQLite 行映射（`rows.map((row) => row.text)`），一旦上游字段改名或存在 NULL 行，`text.trim()` 会抛 TypeError，使主进程整个 IPC 请求失败；`texts` 本身为 undefined 时 `for...of` 也会直接崩溃。
- **[medium/bug]** `54` 阈值设置过宽，存在误判风险：真实日文文本中假名数量通常远大于汉字（一般 ≥1:1），这里只要求 `kana > cjk * 0.2`（韩文同理），意味着一本讲日语/韩语学习、或正文中夹大量假名例句与术语的中文书，只要假名达到汉字量的 20% 就会被整书判定为“日文”并开放翻译，与文件头“只有整本书确实以外文为主时才开放翻译”的意图相悖。建议把占比提高到接近 1（如 `kana > cjk`）或要求假名占绝对主导，并把 240、0.2 等阈值提为具名常量说明依据。
- **[medium/bug]** `71` 逻辑缺陷：兜底分支把所有未被统计的文字类型（阿拉伯文、希伯来文、希腊文、泰文、天城文、亚美尼亚文、格鲁吉亚文等）一律判成 `language: '中文'` 且 `foreign: false`。调用方用 `foreign` 直接决定是否开放整书翻译，因此一本纯阿拉伯文/希腊文的书会看不到翻译入口，并且提示文案还错误地显示为“中文”。此外 `text.trim()` 判空 + 空数组输入也走这里，导致“完全没有正文的扫描版 PDF”和“确实是中文书”无法区分。建议：在 `count()` 里补一个“其他文字/非空白字符”计数，当 `cjk` 极低而其他文字占比很高时同样返回 `foreign: true`（`language` 用中性值如“其他外文”），并对空样本单独返回可识别的结果。
- **[low/other]** `17` 采样策略与文件头注释的目标不一致：注释说“单章检测容易被英文引用、术语表或版权页带偏，所以按可见正文聚合判断”，但这里只取每章的**开头** 30_000 字符。调用方查询包含 `kind = 'front'` 的章节，这类章节往往整章就是版权页／英文前言／术语表，而超长章节的后半部分正文完全不参与统计，样本反而更容易被开头的外文内容拉高 `latin` 比例。建议改为从章节中部起采样，或在章节内均匀分片取样，以真正代表可见正文。
- **[low/maintainability]** `65` 硬编码魔法数字 + 重复代码：240 / 0.2 / 400 / 0.4 / 1200 / 1.5 / 200 / 500 这些判定阈值直接内联在条件里，含义与调参依据全靠猜，测试也难以覆盖；同时这两个分支返回的对象字面量完全相同，属于重复逻辑。建议抽成一组具名常量（如 `LATIN_MIN_COUNT`、`LATIN_VS_CJK_RATIO`、`NEAR_ZERO_CJK_LIMIT`、`FOREIGN_LANGUAGE_LABELS`）集中定义在文件顶部，并把两个条件合并为一个判断。

### `electron/book-translate.ts`（6 条）

- **[high/bug]** `161` `worker()` 内部并非所有语句都被 try 覆盖：`emit()` → `args.onProgress?.()`（ipc.ts:1449）以及 `hasTranslation` 之后的逻辑一旦抛出，该 worker 的 Promise 会 reject，从而 `Promise.all` 立刻整体 reject。此时 ipc.ts:1479 的 catch 会把结果上报为 `translated: 0, skipped: 0, failed: []`（已完成的译文丢失于统计），并且 `finally` 会 `activeBookTranslations.delete(bookId)`；而另一个还在运行的 worker 并未被 abort，它仍在继续调用付费模型，但由于控制句柄已从 map 中摘除，用户点“取消”再也无法终止它。建议用 `Promise.allSettled` 或在 worker 内部把整个 while 体包进 try/catch，保证 worker 永不 reject。
- **[medium/bug]** `73` `BookTranslationOptions.onlyMissing`（shared/types.ts:1521「只处理还没有译文的章节」）在本文件中从未被读取：`selectTranslatableChapters` 只用了 `chapterIds`，`runBookTranslation` 只用了 `force`，而 `shared/ipc-schemas.ts:96` 又允许渲染进程传入该字段。结果是调用方（含任务中心重试路径）传入 `onlyMissing: true` 时语义被静默忽略，可能把已有译文、但 `translatedHtml` 为空的老版纯文本译文章节重新翻译，产生额外 API 开销。建议要么实现该选项，要么从类型与 schema 中移除。
- **[medium/bug]** `139` `args.onChapterTranslated?.()` 位于翻译 try 块内，但它是在 `saveChapterTranslation` 成功、`translated++` 之后调用的。如果这个回调抛错（ipc.ts:1461 里会走 `send('chapter:translated', ...)`，窗口销毁/序列化异常都可能抛出），该章节会被同时计入 `translated` 和 `failed`：任务中心把它列为失败并反复重试，而译文其实已经落库，重试等于重复付费调用模型。建议把事件通知移出 try，或单独 catch 后仅记录日志。
- **[medium/bug]** `148` 这里把所有 `translateChapter` 抛出的错误一律当作“失败章节”。但 translate.ts:240/242 有两类**预期内的不可翻译**情况：`'这一章没有可翻译的正文。'` 和 `'这一章看起来已经是中文，不需要翻译。'`。`info.foreign` 只判断整本书，混合语言书籍（如英文正文+中文注释章节、译本附录用中文写的章节）会命中后者，于是这些章节被永久记入 `failed`，ipc.ts:1468 把任务状态置为 `error`，用户在任务中心点“重试”只会再次失败，永远无法收敛。建议在本章开始翻译前做一次可翻译性预判（空文本 / `detectSourceLanguage(chapter.text).foreign`），命中则计入 `skipped` 而不是 `failed`。
- **[low/maintainability]** `13` 可翻译章节的规则被复制成了两份且已经开始漂移：这里的 `TRANSLATABLE_KINDS` 对应 electron/db-books.ts:369 SQL 里硬编码的 `kind IN ('content', 'front', 'unknown')`，而 SQL 侧没有 `chars > 0` 条件，导致 `getBookTranslationInfo` 统计的 `translated/total` 与 `selectTranslatableChapters` 选出的集合可能不一致（进度条总数对不上）。同理，本文件的 API Key 预检查与 translate.ts:244 的判断完全重复。建议抽取共享常量（如 `TRANSLATABLE_KINDS_SQL`）与共享校验函数，避免两处各自演进。
- **[low/performance]** `138` 取消时直接丢弃刚刚拿到的完整译文：`await translateChapter(...)` 已经消耗了完整的模型输出与费用，这里 `return` 却不落库，导致用户“暂停后继续”时本章要从头再翻译一次（双倍成本）。建议仅在取消时仍保存已完成的结果（或至少在返回前保存），让已付费的工作不被浪费。

### `electron/database.ts`（3 条）

- **[high/bug]** `14` `db?.close()` 抛错（node:sqlite 在存在未 finalize 的 statement 时会抛 SQLITE_BUSY 等错误）会导致两问题：1）`db = null` 不执行，模块继续持有一个已失效/半关闭的连接，后续 `getDatabase()` 返回的句柄上执行写入会得到不可预期错误，甚至让重试关闭一直失败；2）异常向上冒泡会打断调用方的清理流程——例如 `electron/main.ts` 的 finally 里 `closeDatabase()` 之后还有 `fs.rmSync(tempDir)`，抛错会让临时目录清理与错误原语被吞掉。应先置空状态、再 try/catch 关闭并记录日志。
- **[medium/bug]** `10` `setDatabase` 会直接覆盖模块级连接：当 `initDatabase()` 被重复调用（如恢复备份、测试用例、重载数据目录）时，前一个 `DatabaseSync` 实例既没有被关闭也没有被 `finalize`，其 WAL 中尚未 checkpoint 的写入可能丢失，同时泄漏文件句柄。另外这里允许传入 `null`，等于绕过 `closeDatabase()` 直接丢弃连接（同样不会 close），调用方极易误用。建议：替换前先关闭旧连接，并把“清空连接”的语义收敛到 `closeDatabase()`。
- **[low/maintainability]** `5` `getDatabase()` 只提供“抛错”这一种获取方式，而主进程里存在大量在应用退出/关闭数据库之后仍可能被调用的异步路径（后台任务、导入、OCR、IPC handler）。一旦在 `closeDatabase()` 之后被调用就会抛出“数据库尚未初始化”，若该异常未被 catch 会变成 unhandled error，反而可能在退出阶段覆盖真实的写入错误信息。建议补充一个不抛错的探测/安全获取入口，让调用方能够优雅降级；同时对这类模块级单例补充注释说明其生命周期（谁负责初始化/关闭、是否允许重复初始化）。

### `electron/db-books.ts`（14 条）

- **[critical/bug]** `236` 数据丢失风险：`reader_marks`、`bookmarks`、`reading_positions` 的 `book_id` 都是 `REFERENCES books(id) ON DELETE CASCADE`。合并时只迁移了 notes / note_trash / chapter_trash，没有迁移这三张表，`DELETE FROM books WHERE id = sourceId` 会把源书的划线、书签、阅读位置连同笔记向量一起级联删除，而章节本身已经搬到了目标书——用户的标注被静默销毁且无法恢复。
- **[high/bug]** `281` 拆分后数据错位：章节搬到新书，但 `reader_marks` / `bookmarks` / `reading_positions` 的 `book_id` 仍留在原书。`db-reading.ts` 的 `listBookmarks` 是 `WHERE b.book_id = ?` 过滤的，结果新书看不到任何书签/划线，而旧书的书签列表里会出现已不属于本书的章节。另外 `chapter_trash` 的 payload 里仍存着旧的 `chapter.book_id`，而 `listTrashedChapters` 用的是 `payload.chapter.book_id`，回收站展示的 bookId 也会与真实归属不一致。
- **[high/bug]** `1023` 重新解析会静默销毁标注：`DELETE FROM chapters` 通过 `ON DELETE CASCADE` 连带删除该书的 `reader_marks`、`bookmarks`、`reading_positions`，而本函数（及注释）只处理了 notes 的重新归属。用户重新导入同一本书后发现划线、书签和阅读进度全部消失，属于高优先级数据丢失路径。建议删除前先按 chapter 备份这三类行，重建后按同样的 quote/标题匹配回挂；若确为预期行为，请在注释中明确写出并让调用方提示用户。
- **[high/bug]** `1128` 回收站快照不完整导致恢复丢数据：`deleteBook` 删除 books 行时，`reader_marks`、`bookmarks`、`reading_positions`、`note_embeddings`（均 `ON DELETE CASCADE`）会被一并级联删除，而这里只快照了 book/chapters/notes，`restoreTrashedBook` 也只恢复这三类。结果是“从回收站恢复书籍”后，用户的全部划线、书签、阅读位置和笔记向量（重新生成需要额外 AI 调用成本）永久丢失。建议把上述表纳入 payload，并在恢复时同步插入。
- **[medium/performance]** `228` 性能问题：循环内每次都 `prepare`，SQLite 需要反复编译同一条 SQL；更关键的是 `getBookSummary(sourceId)` 会在事务里重复执行整段聚合 CTE（全表扫描 chapters + notes），每本源书一次。合并多本大书时开销显著放大。建议：UPDATE 语句提到循环外复用；存在性检查改用 `SELECT 1 FROM books WHERE id = ?`。
- **[medium/bug]** `514` 缺少归属校验：`books:progress` IPC 直接把 renderer 传入的 `bookId`/`chapterId` 透传到这里，不校验 chapter 是否属于该书。一旦写入其他书的章节 id，`BOOK_SELECT` 的 `current_pos` 会取到那本书的 idx，导致该书 `read_count`/`read_chars`/`progress` 全部被污染（进度显示 100% 或倒退）。建议在 UPDATE 前用 `SELECT 1 FROM chapters WHERE id = ? AND book_id = ?` 校验，不合法时抛错或忽略。
- **[medium/bug]** `858` 同样的归属问题：有效性检查没有带 `book_id`，若 `current_chapter_id` 因上面的缺陷指向了别书章节且该章节未隐藏，这里会直接 return，错误进度被永久保留。建议改为 `WHERE id = ? AND book_id = ? AND hidden = 0`。
- **[medium/performance]** `1061` 性能隐患：这段匹配逻辑对每条笔记都会遍历所有新章节并重新执行 `normalize(chapter.text)`（对整个章节正文做 toLowerCase + 两轮正则替换）。复杂度约为 O(笔记数 × 章节数 × 章节长度)，而且运行在 Electron 主进程的同步调用里，大书 + 上百条笔记时会长时间阻塞 IPC/UI。建议在插入章节时一次性算好 `normalizedText` 缓存到 `created` 元素上，并把 UPDATE 语句提到循环外复用。
- **[medium/bug]** `1095` 非原子操作 + 唯一约束冲突：先读 `MAX(idx)` 再 INSERT，两条语句不在同一事务里，也没有复用同一个连接句柄。`chapters` 表存在 `UNIQUE(book_id, idx)`，若同一书籍并发追加（例如 Kindle/Readwise 同步与手动合并同时触发）会抛 SQLITE_CONSTRAINT 导致导入中断。建议用 `BEGIN IMMEDIATE` 包住“取 max idx + insert + 更新 last_opened_at”。
- **[medium/security]** `1175` SQL 由字符串拼接生成：表名 `table` 未做任何转义或白名单校验，列名来自 `JSON.parse` 的 payload（`restoreTrashedBook` 的 book_trash 数据若被篡改可注入任意列名，甚至覆盖 `id` 主键）。虽然当前调用方传的是字面量，风险有限，但仍建议加表名白名单 + `"table"` 转义，并把值类型收窄为 `string | number | null`，去掉 `as never` 这类绕过类型检查的断言。
- **[low/documentation]** `205` 文档注释与实现不符：这行注释是 `mergeBooks` 的说明（“把多本书的章节和笔记并入第一本书；源书随后删除”），而本函数只是更新 `file_path`/`format`。另外全仓库检索下来 `updateBookSource` 没有任何调用方（`ipc.ts`、`db.ts` 只是被 `export *` 透出），属于死代码。建议改正注释为“更新书籍的源文件路径与格式”，若确实无调用方则删除该导出，避免误用。
- **[low/style]** `400` 两处问题：1) 多层嵌套三元表达式违反项目规范，建议改为 `Record<string, string>` 映射表 + 回退值；2) 缓存淘汰按插入顺序（`bookCoverCache.keys().next()`），命中时不刷新顺序，实际是 FIFO 而非注释暗示的“最近使用”缓存；同时 `80` 为魔法数字，应提取为具名常量；未知扩展名一律当作 `image/jpeg`，非 JPEG 图片会以错误 MIME 返回。
- **[low/bug]** `489` `hasCover` 对所有 epub 恒为 true，但 `getBookCover` 在 `cover_path` 为空或文件缺失时返回 null。渲染端若据此渲染封面 `<img>`，会得到 `src` 为空的图片并反复触发加载失败/占位闪烁。建议让调用方以 `getBookCover()` 的实际结果为准，或在此仅返回 `Boolean(row.cover_path)`。
- **[low/performance]** `535` 批量应用章节标记时在循环内反复 `prepare`（SELECT 与 UPDATE 各编译一次/条），标记数量大时（整本 EPUB 可达上千章）开销明显。建议把两条语句提到循环外，只 `run`/`get`。

### `electron/db-content.ts`（6 条）

- **[high/bug]** `46` 此清理条件存在数据丢失风险：只保护了 `favorite`、`status='deleted'`、`current_at` 三类记录，但 `status='adopted'` 且已通过 `applied_note_id` 落地为笔记（见 db.ts 中 `SET status='adopted', applied_note_id=?`）的版本同样会被删除。一旦这些历史版本被剪掉，笔记的来源引用会悬空，内容库的“版本对比”（listContentVersions）也会出现断层。建议在候选集中排除已采用/已关联笔记的记录。
- **[medium/bug]** `119` 此处 `else if (!chapterMatch && !chapterId)` 永远为假：整个分支处于 `if (chapterId)` 内部，`chapterId` 必为真值，因此 `!chapterId` 恒为 false，这段代码不会被执行（死代码）。按注释意图，应是“章节 id 在 chapters 表中不存在时丢弃该无效引用”，否则写库后会留下悬空的 `chapter_id`，导致 `LEFT JOIN chapters` 匹配不到、内容库丢失书名/章节名。
- **[medium/bug]** `152` `scope === 'latest'` 分支的 SQL 完全没有按 `scope` 过滤，会返回该 tool 下任意作用域（包括 `chapter:xxx` / `book:xxx`）的最新记录；与之相反，下面的兼容回退又显式限定 `scope = 'latest'`。两处语义不一致：调用方以默认参数请求“全局最新”时，可能拿到别的书/别的章节的生成结果，而 `mapLabArtifact` 只返回 scope 字符串，上层很难察觉内容串了作用域。建议明确区分“全局最新”与“scope='latest' 旧数据”，并在回退时只对非章节类工具生效。
- **[medium/bug]** `351` 排序字段与其他查询不一致：本文件其余位置统一使用 `COALESCE(current_at/updated_at, created_at)`，而这里直接用 `a.updated_at DESC`。`updated_at` 允许为 NULL 或空串（旧数据、以及未经迁移补齐的行），SQLite 在 DESC 下会把 NULL 排到最后，导致这些内容永远沉底甚至翻不到；同理 listContentVersions 也有该问题。建议统一为 COALESCE 表达式，并保证写入路径一定带上 updated_at。
- **[low/maintainability]** `140` 这段 `book-compose` 的兜底逻辑是死代码：上方 `if (!bookId)` 块已经用同样的 `/^book:(.+)$/` 赋过 `bookId`，能走到这里说明该正则未匹配（或 scope 为空串，此时正则也不可能匹配），因此 `if (bookMatch)` 永远为假。若确有特殊含义请补注释，否则建议删除，避免误导后续维护者。
- **[low/performance]** `346` 两点可改进：1) 这段 FROM/JOIN 与 `contentSelect()` 完全重复，且已经出现行为分叉（`contentSelect` 供 getContent/listContentVersions 使用，此处独立维护），建议复用 `contentSelect()` 再拼 WHERE，避免后续改一处漏一处；2) COUNT 查询无需带两个 LEFT JOIN（主键关联不会放大行数），去掉 JOIN 可让 `idx_lab_artifact_versions_content` 更有效地参与统计；同时 `SELECT a.*` 会把整篇 `content` 文本（最大 300 行）读出并通过 IPC 传给渲染进程，列表场景建议只取摘要字段。

### `electron/db-health.ts`（3 条）

- **[medium/performance]** `3` **无界增长风险 + 键来源未受约束**

目前调用方（`db-notes.ts` 的 `note.tags` / `note.embedding` / `note.fields` / `note.divergences`）传入的都是字面量，键集合是安全的；但这里没有任何类型或运行时约束来保证这一点。一旦后续有人传入含 noteId / bookId / URL / 文件路径的 scope（这类“把标识拼进诊断标签”的写法非常常见），会产生连锁问题：

- Map 键无上限增长，长跑的主进程内存持续膨胀且永不回收；
- `getDataHealth()` 每次调用都要 O(n) 重新 `reduce` + `Object.fromEntries`，而它被诊断包采集时全量键值都会写进 JSON，诊断文件可能异常膨胀。

建议：用联合类型/常量枚举限定 scope 取值（`type CorruptScope = 'note.tags' | 'note.embedding' | ...`），并对 distinct key 数量设上限，超出后归并到 `'other'`。另外若 scope 未来可能来源于数据库内容，`Object.fromEntries` 生成的对象会出现 `__proto__` 一类的自有键，下游 `JSON.parse` 后再展开存在隐患，键名应做白名单清洗。
- **[medium/bug]** `9` **观测性缺陷：损坏规模不可见 + 重启即失忆**

1. `if (next === 1)` 使每个 scope 只在首次触发时写日志，后续无论累计到多少条都完全静默。日志里因此看不出损坏规模，无法区分“零星脏数据”与“整库损坏”，而这恰恰是本模块存在的意义（诊断/排障）。
2. 计数只存在内存，进程重启后归零。用户在重启后再导出诊断包时，`corruptRows` 很可能显示为 0，直接掩盖真实的库损坏问题（`diagnostics.ts` 第 92 行 `...getDataHealth()` 会把 0 当成健康结论）。

建议：按阈值补打日志（如第 1、10、100 次，或 2 的幂），并把累计值持久化（写入 DB 的 meta 表或 dataDir 下一个小 JSON），`getDataHealth()` 读取时合并磁盘累计值与内存增量，保证重启后诊断包仍有证据。
- **[low/maintainability]** `12` **内联返回类型 + 缺少 reset 入口**

1. 返回类型直接内联在签名里，而该结构最终会被 `db.ts` 再导出并被 `diagnostics.ts` 消费，建议抽成具名接口（如 `export interface DataHealth { corruptRows: number; corruptSamples: Record<string, number> }`），避免签名漂移。
2. 模块级可变 Map 没有 reset 手段：在 `node:test` 同一进程内跑多组用例（或多次采集诊断包）时，前一个用例产生的损坏计数会污染后一个用例的断言。建议补充一个仅测试使用的 `resetDataHealth(): void`（并加注释说明用途），或让计数按命名空间分桶。

### `electron/db-merge.ts`（13 条）

- **[high/bug]** `71` 合并被拆成 8 个独立事务，任一分区抛错时之前已 COMMIT 的分区不会回滚：本地库会停留在「书和章节进来了、笔记/书签失败」的半成品状态，而异常直接向上抛出，`result`（已合并了多少、跳过了多少）随之丢失，调用方和 UI 拿不到任何可用信息，用户重试时又会基于半合并状态再算一遍。建议：1) 每个分区单独 try/catch，把失败原因收集进返回值（如 `errors: string[]`），能继续就继续；2) 抛出前把部分 result 挂到 error 上；3) 错误文案改成用户可读的中文（参考 sync.ts 里「找不到这个同步快照。」的风格），不要把 SQLite 英文报错直接透到 IPC 另一侧。
- **[high/bug]** `145` 当 `cols` 为空时会生成非法 SQL `INSERT INTO notes () VALUES ()`，在 prepare 阶段直接抛语法错误，错误信息对排查毫无帮助。空集是很容易出现的：`tableColumns` 对不存在的表返回空 Set 且 catch 里静默吞掉异常，而这里只校验了 `hasTable(source, 'notes')`、没有校验本地表是否存在（books/chapters 分区同理）。建议在拼 SQL 前加 `if (!cols.length) { result.skipped += rows.length; continue/return }` 一类的守卫，并对本地表也做 `hasTable(conn, ...)` 检查，同时给 `tableColumns`/`hasTable` 的空 catch 加一条日志，避免 schema 漂移被彻底吞掉。
- **[high/bug]** `176` 这个分区（以及 bookmarks / reading_positions / reading_plans / weekly_reviews）直接硬编码列名，没有像 books/chapters/notes 那样和 `tableColumns(source)` 取交集。旧版快照缺列时 `row[col]` 为 undefined，`sqlValue` 转成 null，而本地 schema 里 pdf_annotations 的 page/x/y/width/height/created_at/updated_at 全是 NOT NULL（db.ts:171-183），插入会触发约束错误并回滚整个分区，最终抛出的是原始 SQLite 异常。建议抽出统一的列交集逻辑，或对 NOT NULL 列补默认值后再写入。
- **[high/bug]** `346` 这里以 `week` 作为去重键（UNIQUE(week)），却把快照里的 `id` 原样插入，而本地 `weekly_reviews.id` 是 TEXT PRIMARY KEY（db.ts:141-148）。两台设备各自生成的周复盘 id 不同、week 可能相同也可能不同：只要某条快照记录的 id 与本地已有行 id 相同而 week 不同，就会触发 PRIMARY KEY 冲突，整个 weekly_reviews 事务回滚并向调用方抛出原始 SQLite 异常（前面分区已提交，合并结果不可复现）。同时 `title/content` NOT NULL，快照缺字段时同样炸。建议改成 `INSERT OR REPLACE`/主键冲突时重新生成 id（`crypto.randomUUID()`），或先按 id 查重。
- **[medium/performance]** `97` `SELECT * FROM chapters` 会把 text / html / formatted_html / translated_text / translated_html 等大字段整表一次性物化成 JS 数组（notes、bookmarks、pdf_annotations 同样如此），而整个合并是同步跑在 Electron 主进程里的。大一点的书库（几千章 × 每章上百 KB）轻易就是几百 MB 常驻内存 + 长时间阻塞主进程事件循环，表现为整个应用卡死无响应。建议只 SELECT 需要的列（chapterCols 已经算好了交集，没必要 `SELECT *`），并按 book_id 或 LIMIT/OFFSET 游标分批读取、分批提交，或把合并放到 worker/分片异步执行。
- **[medium/security]** `109` bookId 直接来自快照数据库（不受信任的外部文件），未做任何校验就拼进 `path.join(options.booksRoot, bookId, ...)`。若快照里的 id 为 `..` 或含路径分隔符（如 `../../..`），生成的 file_path 会指向 booksRoot 之外的目录，后续打开书时会去读非预期路径的文件，等于把路径穿越从数据库字段带进文件系统。建议先用白名单校验 bookId（如 UUID/`^[A-Za-z0-9_-]+$`，并显式拒绝 `.`/`..`），不合法则跳过并计入 skipped。另外这里的局部变量 `sourcePath` 遮蔽了函数入参 `sourcePath`（快照文件路径），同名不同义极易误改，建议重命名为 `srcFilePath`。
- **[medium/bug]** `159` 用字符串字典序比较时间戳（notes / pdf_annotations / reading_positions / reading_plans / weekly_reviews 五处都是这个模式）隐含了「所有版本、所有设备的 updated_at 都是同一格式的 UTC ISO8601 字符串」这一前提。一旦快照来自旧版本或别的写入路径（例如带/不带毫秒、本地时区 `2025-01-05 08:00`、或为 null 被转成 ''），比较结果就会反直觉：旧记录覆盖新记录，用户笔记被静默改掉且无法回滚——这正是本项目最不能接受的数据丢失。建议统一解析成数值时间（`Date.parse` + NaN 兜底）再比较，并把格式约定写进注释/校验里。
- **[medium/bug]** `229` `reading_positions.updated_at` 与 `scroll_ratio/scroll_top/book_id` 在本地 schema 中均为 NOT NULL（db.ts:116-123），而这里对缺列/空值的快照一律传 null：任何一条记录数据不合法就会让整个分区 ROLLBACK（同批已合并的进度全部丢失），并且 `chapter_id` 还是主键，快照里若有空 chapter_id 会被写成 ''。另外 `find` 只按 chapter_id 查，但本地 reading_positions 与 chapters 是 1:1，源库里同一 chapter_id 出现多行时会相互覆盖、计数虚高。建议逐行 try/catch 计入 skipped，而不是让一行脏数据毁掉整批。
- **[medium/bug]** `247` `INSERT OR IGNORE` 不仅忽略主键冲突，也会忽略 NOT NULL / CHECK / 外键冲突（bookmarks.label、created_at、book_id、chapter_id 都是 NOT NULL，db.ts:157-167），被静默丢弃的书签既不计入 `result.bookmarks`，也不计入 `result.skipped`，用户完全感知不到同步丢了数据；上面 `if (exists.get(...)) continue` 同样没统计进 skipped。建议改为显式校验后 `INSERT`、逐行 catch 并把失败行计入 skipped，返回值里区分「新增/已存在/失败」。
- **[low/maintainability]** `20` `BEGIN IMMEDIATE / COMMIT / ROLLBACK+rethrow` 样板在本文件重复了 8 次，「按主键查 updated_at → 无则 INSERT、有且较新则 UPDATE」的逻辑重复了 5 次（且各自的列交集校验写法不一致）。建议在本文件顶部抽两个辅助函数：`withTransaction(conn, fn)` 和 `mergeByUpdatedAt({ table, cols, keyCols, timestampCol, rows })`，既去掉重复，也能让上面提到的列校验、空集守卫、逐行容错只改一处。
- **[low/documentation]** `45` 两个问题：1) 上方「把另一份快照里的笔记、PDF 标注和书签合并进当前库…」的注释实际描述的是 `mergeSnapshotDatabase`，却紧贴着 `sqlValue` 定义，IDE 悬浮提示和文档生成都会挂到错误的函数上，建议移到导出函数上方。2) 兜底 `return String(value)` 会把 Buffer/Date/对象等静默转成 `"104,101,108…"`、`"[object Object]"` 这类脏数据写入本地库（BLOB/时间列都会中招），属于不可逆的数据污染；建议显式处理 Buffer/BigInt/Date，无法转换时返回 null 或抛错并记录来源表/列。
- **[low/bug]** `122` 在循环里用数组 `includes` 判断，复杂度 O(新书数 × 章节数)，导入大量章节时是明显的无谓开销（books 与 chapters 都已经用 Set 了）。建议同步维护一个 `const newBookIds = new Set<string>()` 做 O(1) 判断，`result.newBooks` 只用于返回给调用方。
- **[low/bug]** `279` `ON CONFLICT ... DO UPDATE SET seconds = MAX(...)` 在本地值更大时实际不产生任何变更，但这里无条件 `result.stats += 1`，导致返回给 UI 的「合并统计数」虚高（reading_stats_books 同）。另外 `Math.floor(Number(row.seconds) || 0)` 会把 NaN/异常值静默归零，等价于丢掉对方的阅读时长。建议根据 `run()` 的 changes 决定是否计数，并对非法 seconds 计入 skipped。

### `electron/db-notes.ts`（11 条）

- **[high/bug]** `960` `updateNote` 在改写 quote 文本时没有重置 `quote_verified`：引文内容变了但标记仍是“已核对原文”，这会直接污染引用核对流程与 `getNoteQuality().verifiedRate`，让未经核对的引文带着“已验证”状态进入导出/发布链路，属于数据完整性缺陷。建议：当 `patch.quote !== undefined && patch.quote !== current.quote`（可按去空白/规范化后比较）时写入 0，或在 SQL 里用 `CASE WHEN quote = ? THEN quote_verified ELSE 0 END` 一并处理。
- **[medium/bug]** `81` `getNote()` 在笔记不存在时是 `throw new Error('笔记不存在')`，永远不会返回 null/undefined，因此这里的 `if (!note) return null` 是不可达的死代码，`Note | null` 的返回类型也在误导调用方。实际影响：`electron/ipc.ts:2301` 的 `notes:delete` 直接调用本函数，重复删除、或删除已被同步/回收站清理掉的笔记时异常会一路抛到渲染进程（promise reject），UI 表现为报错而不是安静地返回 null。建议先做一次存在性查询（或 try/catch 包住 getNote）再判断，或把签名改成 `Note` 并由调用方显式处理“不存在”。
- **[medium/bug]** `148` 外层 `catch { return null }` 会吞掉所有异常（磁盘满、约束冲突、连接错误），既没有日志（也没有走 markCorruptRow 之外的可观测通道），也无法把原因告知 UI。更关键的是 `return getNote(noteId)` 位于 try 内、且在 `COMMIT` 之后：此时若抛错，笔记其实已经成功恢复且已从 note_trash 删除，但函数返回 null，`notes:restore` 的调用方会显示“恢复失败”，与真实数据状态不一致，用户可能重复操作或误以为丢数据。建议：把 COMMIT 之后的读取移出 try（或单独处理），只捕获解析/校验阶段的失败，其余错误记录并上抛。
- **[medium/bug]** `438` `listLibraryNotesPage` 内部把 limit 夹在 `[1, 200]`（`Math.min(Math.max(filter.limit ?? 30, 1), 200)`），所以这里默认请求的 300 实际最多只能拿到 200 条；`electron/ai/lab.ts:609` 同样请求 300 条并被静默截断。而 `listLibraryNotes` 只返回 `items`、不返回 `total`，调用方会把被截断的结果当成完整集合使用（知识库检索/AI 上下文），造成难以察觉的“笔记消失”。建议：`listLibraryNotes` 用 offset 循环分页取满所需条数，或放宽/参数化上限并显式暴露截断标志。
- **[low/documentation]** `208` 文档注释与实现完全无关——这段注释描述的是数据库维护（ANALYZE / WAL checkpoint / VACUUM），而函数实际是把 NoteReport 序列化后覆盖写入 `chapters.note_report`。会误导后续维护者对该函数副作用的预期，建议改为准确描述（并说明 chapterId 不存在时静默无效果，不抛错）。
- **[low/maintainability]** `360` 返回对象的 `where` 字段在本文件及所有调用方（`listLibraryNotesPage` 解构 `{from, params}`、`getLibraryNoteAudit` 解构 `{from, params, bookId}`）都从未被读取，属于死代码；同时同一段 WHERE 字符串在这里被拼接了两次，将来只改一处很容易出现筛选条件不一致。建议删除该字段，只保留 `from`（或反过来只返回 where/params 由调用方拼装）。
- **[low/bug]** `398` 此处 `verified` 只看 `quote_verified = 1`，而 `getNoteQuality()`（第 58 行）要求 quote 非空且已核对。对于 quote 为空但 `quote_verified = 1` 的历史脏数据，两处“已核对”口径不同，质量面板与审计面板会显示互相矛盾的数字。建议把“已核对”的条件抽成共享 SQL 片段统一使用。
- **[low/performance]** `474` 循环体内每次都 `prepare`，SQLite 语句编译开销会随笔记数量线性放大；两条语句应提到 `for` 之外复用（`const updateStmt = conn.prepare(...)`、`const deleteStmt = conn.prepare(...)`）。另外该函数把全库 notes 的 id+tags 一次性读入内存再逐行 UPDATE，笔记量大时耗时/内存明显，可考虑在 SQL 侧用 tags LIKE 预过滤或分批处理。
- **[low/bug]** `530` 两点：(1) 上面的 UPDATE 无条件写入 `edited = 1`，即使 keep 是用户自建卡片也会被记为“已人工修订”，使 `getNoteQuality().edited`（统计 AI 笔记被人工修改）虚高，建议按 `keep.author === 'ai'` 决定是否置位。(2) 被删除的 mergeId 的向量行依赖 `note_embeddings` 的外键级联清理，而 `electron/webdav-sync.ts:53` 会执行 `PRAGMA foreign_keys = OFF`；在该窗口内合并/删除会残留孤儿向量（`deleteNote`、`replaceAiNotes` 同样如此）。建议显式 `DELETE FROM note_embeddings WHERE note_id = ?` 处理 mergeId，不依赖级联。
- **[low/style]** `609` 缺少换行：`NoteForEmbedding` 接口结束的 `}` 与下一个 `export interface SemanticNote {` 挤在同一行，破坏了文件格式（prettier/ESLint 会报错），也不利于后续 diff 阅读。请在两者之间插入空行。
- **[low/performance]** `997` `chapterBookId(chapterId)` 在循环内每条笔记都执行一次查询（函数末尾返回时还会再查一次），但结果对同一 chapterId 是恒定的，属于典型 N+1。建议在 `BEGIN IMMEDIATE` 之前解析一次 `const bookId = chapterBookId(chapterId)`（顺带完成章节存在性校验）并复用。

### `electron/db-pdf.ts`（7 条）

- **[high/bug]** `53` 坐标 clamp 逻辑存在几何越界缺陷：只把 x/y、width/height 各自夹到 [0,1]，没有约束 `x + width <= 1` / `y + height <= 1`。例如 tests/pdf-annotations.test.ts 里 x=1.4 的用例，最终会写入 x=1、width=0.5 的标注——矩形完全落在页面之外，用户看到的“标注保存成功但找不到内容”，属于用户数据感知丢失。建议先夹 x/y，再用页面剩余空间收窄宽高，并在收窄后重新做最小尺寸校验。
- **[medium/bug]** `38` listPdfAnnotations 的页码同样没有做有限性校验：`Math.max(1, Math.floor(NaN))` 得到 NaN，作为查询参数会静默匹配不到任何行（返回空数组），用户会误以为该页标注消失；Infinity 则会当成一个不存在的页码。建议与写入口径统一走同一个 normalizePage 校验函数，非法值直接抛出友好错误而不是返回空列表。
- **[medium/bug]** `68` 缺少输入健壮性校验：
1) `Math.max(1, Math.floor(input.page))` 对 NaN/Infinity 不会得到 1 而是 NaN/Infinity，better-sqlite3 会把 NaN 绑定成 NULL，撞上 `page INTEGER NOT NULL` 后抛出的是 SQLite 原始英文错误（`NOT NULL constraint failed: pdf_annotations.page`），直接冒泡到渲染层，违反“错误信息需对用户友好”的约定。
2) `input.bookId` 未校验是否真实存在（外键已开启），传入已删除的书籍 ID 会得到 `FOREIGN KEY constraint failed` 这类原始错误。
3) 10_000 是与 shared/ipc-schemas.ts 重复的业务上限，应提取为常量（如 MAX_ANNOTATION_NOTE_LENGTH），0.002 同样建议提成带注释的常量。
另外此处 INSERT + 回读两条语句未包在 `getDb().transaction(...)` 中，建议与同目录其它 db-*.ts 写法保持一致。
- **[medium/bug]** `78` 写后回读缺少 null 检查，且 `as unknown as` 双重断言掩盖了类型风险：better-sqlite3 的 `.get()` 在行不存在时返回 `undefined`（例如并发删除、同步合并后行已被回收、或外键级联删除），此时 `mapPdfAnnotation(row)` 会直接抛 `TypeError: Cannot read properties of undefined`，而不是可读的业务错误。另外 `SELECT *` 使返回值与手工声明的行结构脱钩，表结构一旦变动这里不会报编译错。updatePdfAnnotation 中存在完全相同的重复代码，建议提取成一个显式列出字段并带缺失检查的私有 helper。
- **[low/other]** `26` color 仅做 `|| 'yellow'` 兜底，未校验取值范围：`as PdfAnnotationColor` 是纯断言，若数据库中存在未知颜色（旧版本数据、WebDAV/快照合并写入的自定义值），会原样透传到渲染层，导致颜色样式取不到值、标注不可见。建议按 PdfAnnotationColor 白名单校验后再回退默认色。
- **[low/bug]** `95` 回填旧值时缺少空值/类型防御：mapPdfAnnotation 里已经用 `row.note ?? ''` 承认 note 可能为 null，但这里直接取 `current.note`，一旦历史数据或 db-merge.ts 合并进来的行 note 为 NULL，就会把 NULL 写回并触发 `NOT NULL constraint failed`，导致用户编辑标注必然失败。同时 patch.note 来自 IPC/其它调用方，若非字符串（类型断言绕过）会抛 `patch.note.slice is not a function`。另外 `10_000` 上限与 shared/ipc-schemas.ts 及 savePdfAnnotation 重复，应统一用常量。
- **[low/bug]** `107` 删除操作静默失败：未检查 `run()` 返回的 `changes`，当标注 ID 不存在（已被删除、ID 传错、或书籍已级联删除）时调用方拿到的是“成功”，UI 无法提示，也和同文件 updatePdfAnnotation 抛“找不到这条标注。”的处理不一致。建议统一给出缺失行的明确错误。

### `electron/db-reading.ts`（12 条）

- **[high/bug]** `196` **阅读页码会被静默清零（数据丢失）**：`page` 在入参类型中是可选的，但 `electron/ipc.ts:1698` 把 `undefined` 归一化为 `null`，而 `src/components/Reader.tsx:716` 调用时根本不传 `page`。这里的 upsert 会把 `page` 无条件写成 NULL，于是 PDF/PDF-OCR 原版阅读中由 `saveReadingPage` 记录的页码，会在每一次滚动位置保存时被抹掉，与函数注释“保留章节滚动位置”的对称语义相反。建议用 COALESCE 保留已有页码（或在 `input.page === undefined` 时不更新该列）。
- **[high/bug]** `242` **48 小时上限被误用到“按书累计”维度**：`normalizeReadingMap` 对 days 和 books 统一用 `MAX_DAY_SECONDS`（172800 秒 = 48h）截断。单本书的累计阅读秒数很容易超过 48 小时（例如读一套书 100 小时 ≈ 360000 秒），从备份/同步快照 `mergeReadingStatsRecord` 时会被截到 48h，落到空库后就是永久性统计失真。建议把上限作为参数传入（days 用 MAX_DAY_SECONDS，books 用 MAX_TOTAL_SECONDS 或不设上限）。另外 books 的 key 未做任何格式校验，渲染层可写入任意 book_id 造成脏数据，建议一并校验。
- **[high/bug]** `370` **同周多条旧笔记会被静默丢弃**：`weekly_reviews.week` 是 UNIQUE 约束（electron/db.ts:143），`INSERT OR IGNORE` 遇到同一 ISO 周的第二、三条旧笔记时直接忽略，用户内容没有任何迁移记录就消失；同时上面的 SELECT 没有 ORDER BY，哪条笔记被保留取决于 SQLite 返回顺序，结果不确定且不可复现。建议按 `updated_at` 排序，同周多行时合并 content（或写入 note_trash 保底），而不是 IGNORE。
- **[medium/bug]** `222` **缺少 NaN 兜底**：`page` 由 `electron/ipc.ts:1704` 的 `Number(page)` 直接透传，若渲染层传来非数字字符串则得到 NaN，`Math.max(1, Math.round(NaN))` 仍是 NaN，写入 page 列后位置记录不可用。同文件的 `scrollRatio`/`scrollTop` 都有 `Number(x) || 0` 兜底，这里风格不一致。
- **[medium/bug]** `318` **meta.total 会与日合计永久偏离**：`nextTotal` 用的是事务外读到的 `current.total + value`，但下面写 `reading_stats_days` 时被 `MIN(MAX_DAY_SECONDS, seconds + excluded.seconds)` 截断。一旦发生截断，日合计实际增量小于 `value`，而写入 meta 的 total 却按完整 `value` 增长；又因为 `getReadingStatsRecord()` 取 `max(storedTotal, summed)`，这个虚高的 total 永远不会回落，用户看到的总时长持续膨胀。建议在事务内直接 `SELECT COALESCE(SUM(seconds),0)` 重算 total，或按实际生效的增量累加。
- **[medium/bug]** `604` **去重命中会丢弃用户新输入的 label/quote/page**：当新书签与已有书签滚动位置相差 ≤12px 时直接返回旧记录，用户刚输入的自定义名称/摘录既不更新也不提示，表现为“保存了但改动没生效”（编辑丢失）。此外 `listBookmarks` 会 JOIN chapters 并返回整本书的书签再 `find`，一旦该行被 JOIN 过滤掉，`!` 断言会抛出 `TypeError` 而非可读错误。建议改为按 id 单条 SELECT + null 判断，并在命中时更新 label/quote/page。
- **[medium/bug]** `624` **插入后仍依赖 `!` 断言取回记录**：与上面的去重分支一样，这里全量查询 `listBookmarks` 再 `find`，返回 undefined 时会抛 `TypeError`。建议抽出 `getBookmark(id)` 单条查询并显式判空后抛业务错误。另外上面 INSERT 的 `page` 值 `Math.max(1, Math.round(input.page))` 在 `input.page` 为 NaN 时结果仍是 NaN（与 scrollRatio/scrollTop 的 `|| 0` 兜底风格不一致），应加 `Number.isFinite` 判断。
- **[low/maintainability]** `145` **IPC 契约类型重复定义**：`BookmarkRecord` / `ReadingStatsRecord` 在本文件内联声明，而 `shared/types` 中已有 `ReadingBookmark` / `ReadingBookmarkDraft`（`electron/ipc.ts:1762` 甚至用 `satisfies ReadingBookmark` 做交叉校验），同名实体存在两份定义，字段漂移只能在运行时暴露。建议与其他记录类型（OcrJob、ReadingPlanRecord 等）保持一致，统一放在 `shared/types.js` 并由本文件 import。
- **[low/style]** `177` **项目规范禁止 `==`/`!=`**：这里用 `row.page == null` 同时判 null/undefined（`saveReadingPosition`、`listBookmarks`、`createBookmark` 中也有同样写法）。虽然行为符合预期，但按评审规则应写成显式的 `=== null || === undefined`（或 `page ?? null`）以保持统一。
- **[low/maintainability]** `381` **空 catch 吞掉全部异常**：迁移失败（表不存在、SQL 语法/约束错误、磁盘写失败）都被静默忽略，且函数没有任何返回值或日志，线上出现“周复盘笔记不见了”时无法定位原因。建议至少 `console.warn('[db] weekly review migration failed', error)`，保持“不影响启动”的语义同时留下线索。
- **[low/maintainability]** `513` **重复硬编码与魔法数字**：文件顶部已定义 `READING_DAY_PATTERN`，但这里和下面 `startDate` 校验又重新内联了同一份 `/^\d{4}-\d{2}-\d{2}$/`，日期格式规则一旦调整容易漏改；`1440`（每日分钟上限）与默认 `30` 也属于业务参数，建议提为具名常量（如 `MAX_DAILY_MINUTES`、`DEFAULT_DAILY_MINUTES`）并与下面的 `dailyMinutes` 校验共用。
- **[low/bug]** `596` **缺少章节/书籍存在性校验**：同文件的 `createChapterMark` 会先 `SELECT book_id FROM chapters WHERE id = ?` 并抛出中文错误，而这里直接依赖外键。由于 `PRAGMA foreign_keys = ON`（electron/db.ts:31），传入失效的 chapterId/bookId 时 SQLite 会把英文的 `FOREIGN KEY constraint failed` 原样抛给渲染层，用户看到不可理解的报错。建议同样先校验并抛 `throw new Error('找不到这一章。')`。

### `electron/db.ts`（16 条）

- **[high/security]** `610` `backupDatabaseTo` 是导出给其他模块（`backup.ts` / `webdav-sync.ts`）使用的公共函数，但这里对 `filePath` 完全没有校验：任何调用方（或将来接到 IPC 上）传入的路径都会被解析并在主进程内以完整权限执行 `rmSync` + 写入 SQLite 文件，等于一个任意路径删除/写入原语。此外还有两个问题：1) `existsSync` + `rmSync` 存在 TOCTOU，且目标若是目录（无 `recursive`）会抛错；2) 先删除旧文件再 `VACUUM INTO`，一旦 VACUUM 失败（磁盘满、锁冲突）上一次的可用备份就被毁掉了，属于备份链路上的数据丢失风险。建议：限制目标必须落在 `userData`（或调用方显式批准的目录）内，用 `fs.rmSync(target, { force: true, recursive: true, maxRetries: 3 })` 或先写入临时文件再原子 rename。
- **[high/bug]** `697` `notesArtifactSchema` 内部使用的是完整 `noteSchema`（要求 `id`/`bookId`/`chapterId`/`author`/`edited`/`createdAt`/`updatedAt`/`divergences` 均存在），但写入这份内容的地方（`electron/ipc.ts` 中 `content: JSON.stringify({ notes: result.notes, ... })`，`result.notes` 是 `GeneratedNote[]`）并不含这些字段。也就是说，AI 生成的笔记内容在“应用到来源章节”时几乎必然 safeParse 失败并抛出“格式异常，无法恢复笔记”，功能不可用；而 `backfillChapterNoteSnapshots` 写入的是完整 Note，两者格式并不统一。请统一快照结构（拆分出 `generatedNotesArtifactSchema` 或让存储层写入完整 Note），并补一条覆盖真实产物内容的回归测试。
- **[high/bug]** `699` 笔记快照的可撤销判断存在数据丢失口子：快照来源是 `listNotes(item.bookId, item.chapterId)`，而实际破坏性操作 `replaceAiNotes(item.chapterId, ...)` 是按 chapter 维度删除 AI 笔记的。当 `item.bookId` 为 null（`backfillArtifactSources` 后仍可能未解析出 bookId 的历史内容）时 `existing` 恒为 `[]`，于是不会生成 undoToken，但 `replaceAiNotes` 照样会删掉该章已有的 AI 笔记——用户无法撤销，且没有任何提示。建议按 chapter 维度取快照（不依赖 bookId），或在拿不到 bookId 时拒绝执行并给出明确错误。
- **[medium/bug]** `27` `initDatabase` 直接新建 `DatabaseSync` 并 `setDatabase(conn)`，如果此前已有打开的连接（例如恢复备份流程中漏调 `closeDatabase`、或重复初始化），旧连接与 WAL 文件句柄会被静默泄漏，后续对旧连接的写入还会与新库产生竞争。建议在开头断言/关闭既有连接，或对重复初始化抛出明确错误。
- **[medium/maintainability]** `258` `SCHEMA_VERSION` 手写常量 `10` 与 `MIGRATIONS` 数组是两处独立的真相来源：以后追加迁移时只要忘记同步这个常量，`backup.ts` 的版本校验（`version > SCHEMA_VERSION`）和 `tests/indexes.test.ts`、`tests/migrations.test.ts` 就会出现错误判断（例如把合法的高版本备份误判为“来自更新版本”而拒绝恢复）。建议直接由迁移表推导，消除漂移风险。
- **[medium/bug]** `400` 这里的注释与实际建表语句不符：`initDatabase` 中 `notes` 的 `CREATE TABLE` 并不包含 `color` 列（只有 section/importance/role/expansion）。空 `catch {}` 会把任何真实失败（磁盘满、表被锁、DDL 错误）静默吞掉，而迁移仍会被标记为已应用（`user_version = 10`），导致库结构永久缺列，之后 `listNotes`/`noteSchema` 相关查询全部报错。建议：至少判断错误信息为 “duplicate column name” 才忽略，其他错误继续抛出；并修正注释（新库同样依赖这条 ALTER 补列）。
- **[medium/bug]** `428` 事务失败时直接 `conn.exec('ROLLBACK')`：如果被 catch 的异常本身就是事务被 SQLite 强制回滚导致的（SQLITE_FULL / SQLITE_BUSY / IO 错误），这条 ROLLBACK 会再抛出 "cannot rollback - no transaction is active"，从而覆盖掉真正的迁移错误，启动失败时几乎无法定位原因。建议把 ROLLBACK 包在 try/catch 中（或记录后忽略），始终抛出原始 error。
- **[medium/performance]** `481` 这段迁移逻辑先把 `kind` 统一写成 `tool`，再逐行判断是否在 `validKinds` 中并用 `contentKindForTool(tool)` 逐行 UPDATE。由于历史 tool 名（如 `chapter-notes`）几乎都不在 `validKinds` 白名单里，实际效果是每一行都被写两次，且在启动路径的事务里对整张表做 N 次 prepare/run，库大时会明显拖慢冷启动。另外 `validKinds` 这份白名单是与 `contentKindForTool` / 共享类型重复硬编码的业务枚举，容易漂移。建议改为一次 `UPDATE ... SET kind = ?` 的条件映射（或按 tool 去重后每种 tool 一条 UPDATE），并把合法 kind 列表抽到 shared 常量。
- **[medium/security]** `611` `VACUUM INTO` 通过字符串拼接生成 SQL。这里虽然做了 `''` 转义，但把文件系统路径嵌入 SQL 文本本身就是脆弱写法（后续有人改成别的转义/拼接方式极易引入注入或语法错误）。SQLite 3.27+ 支持 `VACUUM INTO ?` 的参数绑定，应直接使用 prepared statement，既消除转义逻辑也避免路径中特殊字符带来的失败。
- **[medium/bug]** `615` `undoContentApply` 依赖进程内 Map，而本文件又导出 `closeDatabase` 并在 `initDatabase` 中重建连接。恢复备份 / 关闭重开库之后，旧 token 仍然有效，此时撤销会把“上一个数据库世代”的 HTML 或笔记写进刚恢复的库，造成静默的跨库数据污染。建议在 `closeDatabase`（或 `initDatabase`）路径上清空 `contentUndoStack`，或在 entry 中记录 db 世代标识并在应用前校验。
- **[medium/bug]** `632` 两个问题：1) `JSON.parse(entry.content)` 未包 try/catch，快照字符串损坏时会把原始 SyntaxError（英文、面向开发者）直接抛给 UI，而不是本意的“撤销快照已损坏”；2) `contentUndoStack.delete(token)` 发生在真正恢复之前，一旦 `getChapter`/`saveChapterFormat` 抛错（例如章节已被删除），这条快照就被消耗掉了，用户再也无法重试撤销。建议先解析、执行成功后再删除 token。
- **[medium/maintainability]** `642` 这段 `GeneratedNote` 映射逻辑（10 个字段逐一搬运）与 `undoContentApply` 中的代码完全重复，两处一旦不同步（例如新增 `color` 字段只改一处）就会出现撤销后笔记字段丢失的隐蔽 bug。建议抽成 `toGeneratedNotes(notes: Note[]): GeneratedNote[]` 复用。
- **[medium/bug]** `689` 「应用到章节」这条链路包含多条独立写操作：`saveChapterFormat` → `saveBookStyle` → `UPDATE lab_artifact_versions`（notes 分支则是 `replaceAiNotes` → `saveNoteReport` → `UPDATE`）。中途任何一步抛错都会留下不一致状态（章节已改写但 artifact 未标记 adopted，或样式已写而正文未写），而 undo token 已入栈、调用方拿不到返回值也无法提示用户回滚。既然同一个连接上已有 `BEGIN IMMEDIATE` 的用法，这里也应整体包成事务。
- **[low/maintainability]** `602` `getDb()` 与 `const database = getDatabase` 是同一能力的两个入口，本文件内部混用 `database()` 与 `getDb()`（其他模块也是），增加了阅读与检索成本。保留一个即可（例如只导出 `getDb`，内部统一使用），避免领域模块拿到不同封装。
- **[low/maintainability]** `620` 把魔法数字提为具名常量。20 是撤销深度上限（业务策略），散落字面量在函数内既无注释说明单位也无从调整；同时超过深度时是静默丢弃最旧快照，用户拿不到“已无法撤销”的反馈，建议至少常量命名并记录。
- **[low/maintainability]** `666` `current_at` 与 `updated_at` 分别调用 `new Date().toISOString()`，两者会相差几毫秒，语义上应表示同一次“设为当前”操作；下面两个分支里 `(updated_at, id)` 的写法也同样重复生成了时间戳。建议先 `const now = new Date().toISOString()` 复用，并抽出 `markArtifactAdopted(id, extra)` 辅助函数消除三处几乎相同的 UPDATE 语句。

### `electron/diagnostics.ts`（8 条）

- **[high/bug]** `69` 诊断包恰恰是在数据出问题（DB 损坏、迁移失败、settings 读取异常）时才被用户使用，但这里 `listBooks()` / `getSettingsView()` / 以及后面 `getSchemaVersion()`、`getDataHealth()` 都是裸调用：任意一个抛错（例如 backup 流程里遇到 corrupt db 被改名/隔离的情况）都会让整个诊断包无法生成，用户失去最后的排障手段。建议对各区块分别 try/catch，失败时写入 `{ error: message }` 占位，保证 system.json 总能产出。
- **[medium/security]** `28` `redactUrl` 的注释承诺“去掉可能带 token 的 query 与用户名密码”，但 catch 分支的兜底只切掉了 `?` 之后的内容：当 `new URL()` 解析失败时（例如 `http://user:token@localhost:abc/v1` 这类端口非法、或缺少 scheme 的畸形 baseUrl），原始字符串会连同 `user:token@` 凭据和 `#fragment` 一起被写进 system.json，而诊断包是设计给用户对外分享的，等于泄露凭据。建议兜底路径也做同样的清洗（去掉 `//` 与第一个 `@` 之间的 userinfo、截断 `#`）。
- **[medium/bug]** `56` 保留策略混用了两套时间基准：文件名（`YYYYMMDD`，即 `trace.ts` 里 `pruneOldTraces` 使用的判定口径）与 mtime，且在按名字倒序遍历时用 `break` 提前退出。一旦出现 mtime 与文件名不一致的情况（从备份/同步恢复、复制 ai-traces 目录、系统时钟被回拨、跨时区写入），最新的文件 mtime 早于 cutoff 就会直接跳出循环，导致本次诊断包完全不含 trace，而这恰恰是最需要它的场景。建议按文件名解析日期做 cutoff 判定，或把 `break` 改成 `continue`（配合一个连续过期计数上限）。
- **[medium/performance]** `57` 这里为了只保留尾部最多 `MAX_TRACE_BYTES - used` 字节，却用 `readFileSync` 把整个 trace 文件一次性读进内存。按天追加的 JSONL 在重度使用日可能达到几十 MB，主进程会瞬时分配同样量级的 Buffer（且紧接着 `new Uint8Array(slice)` 再复制一份），造成明显内存峰值与卡顿。建议先 `statSync` 取大小，再用 `openSync`/`readSync`（position = size - want）只读取尾部。另外尾部切片会让 zip 里第一行是残缺 JSON，建议在文件头加一行说明或按整行边界裁剪。
- **[medium/maintainability]** `133` 两处问题：1) 大小上限检查发生在 `zipSync` 之后，压缩成本已经全部付出，抛错时前面的读文件+压缩完全白做；2) `logInfo('诊断包已生成', ...)` 在抛错之前执行，日志会记录一次“成功生成”，与最终失败结果矛盾，排查时会误导。更关键的是这个分支实际不可达：日志受 `readRecentLogs(512KB)` 约束、trace 受 `MAX_TRACE_BYTES(2MB)` 约束，加上 system.json/README 也就 ~2.6MB 未压缩，zip level 6 后不可能超过 12MB，属于死代码。建议在组装阶段就按预算裁剪内容，并把阈值常量与提示文案中的 “12MB” 统一（当前文案硬编码，改常量会漏改）。
- **[low/maintainability]** `71` 文件名 `reading-notes.db` 与 `collectTraces` 中的目录名 `'ai-traces'` 都是本文件内硬编码，而 `electron/db.ts`、`electron/ai/trace.ts`、`electron/backup.ts`、`electron/webdav-sync.ts` 各自重复了同一字符串。一旦主库改名或迁移目录结构，诊断包会静默显示 `dbBytes: null`（`fileSize` 已吞掉异常），没有任何报错。建议在共享层导出 `DB_FILENAME` / `AI_TRACE_DIR` 常量并在此引用。另提示：`dbBytes` 只统计主库，不含 `-wal`，在 WAL 较大时会低估真实数据体量，可考虑一并上报 wal 大小。
- **[low/security]** `88` 文件头与 README.txt 都强调诊断包“不包含敏感信息”，但 `dir: dataDir` 与 `logDir()` 会把包含用户名的绝对家目录路径完整写入 system.json（macOS 上通常是 `/Users/<真实姓名>`）。虽非 API Key，却属于对外分享时的个人标识泄露，建议在 README.txt 中明确告知，或对路径做脱敏（仅保留 `~` 相对部分/哈希）。
- **[low/performance]** `132` 本函数是同步实现（多次 `readFileSync` + `zipSync`），却被 `ipc.ts` / `main.ts` 直接调用并写入磁盘；在数据目录较大时会长时间阻塞 Electron 主进程事件循环，导致窗口卡顿、其他 IPC 请求排队。建议改用 fflate 的异步 `zip()` 并把读文件改为 `fs.promises`（或至少分块让出事件循环），让 IPC handler 变成异步。

### `electron/e2e-real.ts`（8 条）

- **[high/bug]** `75` 注释与实现不一致，且会污染用户本地 SQLite：文档写「不写用户数据库」，但这里调用 `insertBook` 真实写入用户书库，测试结束后没有任何清理（`db-books.ts` 已导出 `deleteBook`）。副作用有两点风险：1) 用户每次跑 `--e2e-real` 都会多出一本名为「真实模型 E2E」的幽灵书，还会进入语义索引/统计；2) `filePath: '/tmp/e2e-real.txt'` 是硬编码且实际不存在的文件路径，后续任何按 `filePath` 重新解析/导出的逻辑读到它会报错。建议用 try/finally 保证 `deleteBook(book.id)` 清理，并把路径改成 `path.join(os.tmpdir(), 'thinread-e2e-real.txt')`（与下面的 mkdtemp 用法一致，也避免 Windows 下 `/tmp` 不存在）。
- **[medium/bug]** `24` 真实模型前置校验只覆盖 `notes` 任务，不满足「先失败再花钱」的要求：本函数会串行发起 notes / compose / lab / format 四次真实调用，但只校验了 notes 的 provider 与 apiKey。若 `compose`/`lab`/默认任务是 `demo` 或缺少 Key，会在 notes 已经把 token 花完之后才中途失败（composeBook 只校验 apiKey，provider='demo' 时会走到 `createLanguageModel`，报错信息对用户毫无意义）。另外这个守卫表达式与 `runRealNotesE2e` 里那段完全重复，`'demo' / 'ollama' / 'lmstudio'` 三个魔法字符串在本文件出现两次。建议抽 `assertRealModelReady(settings, task)` 并在函数开头对四个任务统一校验。
- **[medium/maintainability]** `165` 模型配置组装对象在本文件重复了 4 次（notesConfig / composeConfig / runLab 的 config / formatChapter 的 config，字段完全相同），而 `ModelConfig` 的字段集合一旦变化（例如新增 `temperature`、`headers`）就得同步改 4 处，很容易漏改导致 e2e 与真实链路行为不一致。建议抽一个 `toModelConfig(settings)` 小工具（或放到 settings.js 导出）复用。
- **[medium/bug]** `171` 临时目录缺少 try/finally 清理：`fs.mkdtempSync` 之后，只要 `generateChapterNotes` 抛错（API 失败、AbortSignal 超时、`first.report.degraded` 断言失败等），后面的 `fs.rmSync(cacheDir, ...)` 就永远执行不到，每次失败都会在系统临时目录残留一份完整读薄缓存（含模型原始输出），长期累积既占空间也可能留存敏感书本内容。建议把两次生成包进 try/finally，把清理放到 finally。
- **[medium/test]** `210` 这条断言大概率不可达，且缓存未命中时会造成真实模型双倍花费：`writeNotesCache` 内部 `catch {}` 会静默吞掉写盘失败，一旦缓存没落盘，第二次调用不会命中缓存而是重新完整跑一遍 standard 档生成——它消耗真实 token（与「成本最低」的函数注释相悖），并几乎必然被 30_000ms 的 `AbortSignal.timeout` 打断，抛出的是底层 AbortError，而不是这里给的可读文案。建议在第二次调用前先断言缓存文件确实存在（例如按 `notesCacheKey(first)` 检查文件），并把第二次调用包在 try/catch 中转成明确错误，同时保留一个更大的超时用于诊断。
- **[low/bug]** `80` 非空断言掩盖真实失败原因：`getChapters(book.id)[0]!` 一旦因插入事务/章节映射问题返回空数组，会直接抛 `TypeError: Cannot read properties of undefined`，e2e 报告里看不出是「章节没入库」。作为本地数据库写入的自检脚本，这里应显式校验并给出可定位的错误文案。
- **[low/test]** `91` A/B 轮次统计的正则过于严格，容易让真实模型 e2e 随机变红：lab 的系统提示词要求每行以「A：」「B：」开头，但真实模型常输出 `**A**：`、`A :`、行首缩进或 `- A：` 等 Markdown 变体。这里用 `^A\s*[：:]` 会把「其实已成形、只是带了加粗」的脚本判为失败，抛出的错误又会误导成「没有形成 A/B 对话」。建议放宽匹配（容忍加粗/列表符号/行首空白），并优先用 `podcast.markdown` 的行数与总长度做辅助判据。
- **[low/maintainability]** `142` 测试语料重复：`chapterText` 的前 6 句与模块顶部的 `CHAPTER_TEXT` 完全一致（逐字重复了一遍），后续维护时两处很容易改得不一致，使 e2e 覆盖面失真。建议复用 `CHAPTER_TEXT`，把新增句子抽成独立常量后拼接（如 `const chapterText = [CHAPTER_TEXT, EXTRA_SENTENCES].join('')`）。另外 `180_000 / 300_000 / 30_000` 这些超时阈值散落多处，建议提取为带注释的常量（`E2E_TIMEOUT_MS` / `CACHED_TIMEOUT_MS`）。

### `electron/eval-real.ts`（10 条）

- **[high/bug]** `145` `debugRaw` 直接把模型原始响应写到 `process.cwd()/docs/raw-*.txt`，存在三个问题：1) `docs` 目录只在函数末尾才被 `mkdirSync` 创建，若仓库/运行目录下不存在 `docs`，第一次回调就会 ENOENT 抛错并中断整轮评测；2) 文件名固定为 `raw-${step}.txt`，多章评测会互相覆盖，上一轮残留文件也会与本轮混淆，误导排障；3) Electron 主进程里 `process.cwd()` 不一定等于项目目录（打包后可能是只读路径），且原始响应包含用户私有书稿正文，写进仓库目录极易被误提交。建议先确保目录存在，并把目录改为参数注入（例如 dataDir），文件名带章节序号/时间戳。
- **[medium/bug]** `80` `runRealEval` 整个循环没有 try/catch：任一 fixture 调用失败（网络错误、限流、AbortSignal 超时）或走到下面这行 `throw`，函数会直接抛出，`results` 里已收集的评测数据全部丢失，`eval-real-*.json` 也不会落盘，只剩一条异常信息，难以定位是哪一个环节坏掉。建议像 `runRealBookEval` 一样按 fixture 捕获错误、把 `{fixture, error}` 记入 results，循环结束后再汇总失败数并决定是否抛错。
- **[medium/bug]** `118` `limit` 来自调用方（CLI 参数/IPC 传入的字符串或 NaN）时：`Math.max(1, NaN)` 仍是 `NaN`，`slice(0, NaN)` 得到空数组，最终抛出的是「没有合适长度的可见章节。」，把参数错误误报成数据问题；同时 limit 没有上限，传入很大值会连续跑几十章、消耗大量 token 却没有预算保护（每章超时 15 分钟，累计可能数小时）。建议先做数值归一化并设置上限/总额阈值。
- **[medium/bug]** `129` `getChapter(meta.id)` 位于 `try` 之外：`db-books.ts` 中该函数在行缺失或 DB 异常时会直接 `throw new Error('章节不存在')`，此时整轮评测被中断，已经跑完并消耗 token 的章节结果全部丢失且不落盘。建议把它移进 `try`（并顺带修正 try 块内部的缩进），失败时走下面的 catch 分支记录 `{chapter, error}`。
- **[medium/maintainability]** `189` results 声明为 `Array<Record<string, unknown>>`，聚合时只能写 `(item.tokens as { totalTokens?: number }).totalTokens ?? 0`、`Number(item.durationMs)` 这类断言与隐式转换，字段名拼错或结构变化（例如 catch 分支里就没有 `cards`/`ratio`）编译器完全无法发现，静默产出 `NaN` 基线。建议定义 `EvalChapterResult` 判别联合（成功项 / 失败项各带明确字段），聚合用类型守卫收窄。
- **[medium/bug]** `203` 输出文件名固定为 `real-book-eval.json` / `real-book-eval-recheck-xxx.json`，每次运行都会整体覆盖上一次基线（`runRealEval` 反而带时间戳），无法做版本间回归对比；另外当 `chapterFilter` 全由非法字符组成时 `suffix` 退化为 `'-'`，会得到 `real-book-eval-recheck-.json` 这种怪名字；目录同样依赖不可靠的 `process.cwd()`。建议输出目录由参数注入（userData/eval 目录），文件名带时间戳，并对 sanitize 后的空串做回退。
- **[medium/bug]** `207` 函数返回 `void`，即使全部章节都失败（`failures === chapters.length`）也只是把 error 写进 JSON 后正常返回，调用方（CLI/IPC）拿到的是「成功」，不会置错误退出码；同时汇总里已采集 `verifiedQuotes`、`duplicateCards`、`degraded` 等指标，却没有算出任何合格率，基线判定要靠人工读 JSON。建议返回结构化摘要（含 failures、通过率），并在失败率超阈值时抛错或返回非零状态。
- **[low/maintainability]** `106` 两处（`runRealEval` 与 `runRealBookEval`）完全重复了「真实模型可用性校验 + config 组装」逻辑，且 `ollama`/`lmstudio` 这类免 Key provider 名单以硬编码字面量内联在条件里，后续新增本地 provider 很容易只改一处造成行为不一致。建议抽成 `assertRealModelSettings(settings)` 与 `buildEvalConfig(settings)` 两个私有函数，provider 名单提到 shared 常量。
- **[low/performance]** `110` `listBooks()` 被调用两次，各执行一次全表查询并构造完整对象；两个 `find` 谓词也存在包含关系（第二个是第一个的放宽版）。建议只取一次列表复用，同时把 `chapterCount >= 5` 这样的魔法数与上面的 limit 常量统一。
- **[low/maintainability]** `115` 章节长度阈值 `4_000`/`16_000`、默认章数 `5`、超时 `900_000`/`180_000`、预览截断 `240`/`100` 等业务相关数字直接内联在逻辑里，属于硬编码；这类评测口径一旦改动就会静默改变基线含义。建议提为具名常量（如 `MIN_CHAPTER_CHARS`、`MAX_CHAPTER_CHARS`、`CHAPTER_TIMEOUT_MS`），并加一句说明选取口径的注释。

### `electron/html.ts`（8 条）

- **[high/bug]** `220` `node.text(cleaned)` 会用纯文本覆盖整个 `<li>` 的子节点，只要该 li 文本以项目符号开头，其内部的 `<em>/<strong>/<code>/<img>`（包括 `extractDataImages` 留下的 `data-img-id` 图片占位）以及嵌套子列表 `<ul>/<ol>` 全部会被销毁，造成正文/图片永久丢失。应只处理第一个文本节点，而不是重写整个元素内容。
- **[medium/bug]** `40` `transformTags` 把 `<a>` 转成 `<span class="epub-inline-link" title="原链接">`，但这个结果随后仍会经过同一份 sanitize 配置：1) `allowedAttributes` 中没有 `span` 条目，`title` 会被剥掉；2) `allowedClasses['*']` 白名单里没有 `epub-inline-link`，class 也会被剥掉。也就是说这段转换的最终产物只是一个裸 `<span>`，链接信息完全丢失（属于无效逻辑）。建议在 `allowedAttributes` 中补上 `span: ['title']`，并把 `epub-inline-link` 加入 `allowedClasses`。
- **[medium/bug]** `67` `pre.text()` 只取文本节点，`<pre>` 里用 `<br>` 表示的换行会被完全丢弃（EPUB/网页导出常用 `<br>` 而不是真实换行），多行代码会被压成一行，属于内容损坏。另外 `mixed` 判定里 `pre.contents().length > 1` 对“单个 code + 一个空白文本节点”也会成立，虽然影响不大，但建议明确判断。
- **[medium/bug]** `101` `replace(/ /g, ' ')` 的匹配串与替换串都是普通 ASCII 空格，是一个空操作（死代码）。原意应是归一化 `&nbsp;` 解码出的 U+00A0（以及全角空格 U+3000）。当前实现会让 NBSP 残留在这段导出的纯文本里，后续 `[ \t]+` 系列清理无法命中，影响分词统计、长度限制判断与 `normalizeForMatch` 之外的文本比对。
- **[medium/bug]** `123` 非 `data:` 协议的 `<img>`（http/https 或相对路径）在这里被直接删除，而调用方 `format.ts` 把 `prepared.html` 送进模型、最终又用 `restoreDataImages` 之后的结果落库，等于外链图片在 AI 排版后被永久移除。这与函数文档「把内联的 data URL 图片换成短占位」并不一致，属于静默数据丢失。建议保留外链图片（只截断/占位处理 src），或至少把被移除的图片记录下来并在还原阶段回填。
- **[medium/bug]** `174` 这两条判定用于删除“页码/装饰噪声”，但作用范围是整个正文的 `p/div/li/figcaption/h1-h6`：`<p>2024</p>`、`<p>1.4</p>` 之外的纯数字段落（编号、金额、年份）会被删；`/^[ivxlcdm]{1,5}$/i` 更是会匹配大量合法短词，如英文 "mill"、"ill"、"did"、"clim"、"vid"，直接删除用户正文。建议把这些规则限定在明确的页码/装饰容器（如 class 含 page/number，或位于 body 首尾的短元素）上，并排除含 `img` 或父级为 `li/table` 有效内容的节点。
- **[medium/security]** `213` `$(child).replaceWith(cleaned)` 会把字符串按 HTML 解析。`$(child).text()` 拿到的是已解码实体（`&lt;` → `<`），再 replaceWith 回去等于把原本的纯文本重新变成标签。由于本函数在 AI 返回路径上是**在 `sanitizeChapterHtml` 之后**调用的（`format.ts:165`），模型输出的 `&lt;img src=x onerror=…&gt;` 这类已转义文本会在清洗之后被还原成真实节点，绕过 XSS 防护；同时 replaceWith 会把文本节点拆散，破坏 `<pre>` 内空白。应显式创建文本节点。
- **[low/maintainability]** `202` 阈值 1200/80 属于业务魔法数字，直接内联在条件里难以维护和调参，建议提取为具名常量（如 `MIN_INLINE_IMAGE_BYTES`、`MIN_IMAGE_DIMENSION`）。另外 `imageBytes()` 对所有 data URI 一律按 base64 的 `len*3/4` 估算，对 `data:image/svg+xml,<svg …/>` / `;utf8,` 这类 URI-encoded 内容会低估体积，真实的矢量插图可能被误判为小图标而删除。

### `electron/image-understanding.ts`（7 条）

- **[high/bug]** `164` **陈旧快照回写，存在用户编辑丢失风险（数据损坏）**

`source` 是在调用模型**之前**（第 136–137 行）读取的正文快照，而 `describeImage` 最长会阻塞 120s（`timeoutMs: 120_000`）。等到这里再基于这份旧快照插入说明时，中间发生的任何正文变更都会被静默丢弃：

1. 用户在这 120s 内通过 `chapters:save-content` 编辑了正文；
2. 同一章的另一张图片并发执行图片理解（IPC 侧最终会把 `result.html` 整体 `saveChapterFormat` 回写，后完成的一方覆盖前一方，丢失一条说明）；
3. 排版/改写流水线在此期间重写了 `formatted_html`。

注意本函数提前返回的 `{ html: source, understood: 0, skipped: 1 }` 同样把旧快照返回给调用方，IPC 仍会原样回写，也会覆盖这段时间内的新内容。建议模型返回后重新读取最新正文再插入（并保证“已理解”标记基于最新 HTML 判断），最好再加上乐观并发校验（比较回写前的内容版本/哈希）。
- **[medium/bug]** `28` **`prevAll` 只在有 `<figure>` 包裹时才生效，非 figure 结构下上下文永远为空**

`image.closest('figure')` 在图片没有被 `<figure>` 包裹时返回空集合（EPUB/网页导入里，`<img>` 直接在 `<p>`/`<div>` 里极常见），此时 `.prevAll(...)` 的结果必然为空，`before` 恒为 `''`，`nearbyText` 实际上退化成只返回 `caption`（也为空）。结果就是喂给模型的“图片附近正文”常年缺失，说明质量下降且难以排查。

应先确定真正的锚点元素（figure 或图片所在的块级元素），再从它向上取前后兄弟节点；只取紧邻的 `li/blockquote/div` 也可按需扩展。
- **[medium/performance]** `51` **缺少图片体积上限校验，AI 成本/失败处理不完整**

这里只校验了 data URL 的格式，没有校验 base64 解码后的字节数：几 MB 的原图会被整段送进 prompt（`tracedGenerateText`），既可能超过服务商图片上限、返回难以归类的错误，也直接放大单次调用的 token/带宽成本，与项目“AI provider 成本限制”的要求不符。同时第 145 行还把这个巨大的 `src` 字符串与文档内每个 `<img>` 做全串相等比较，`src` 越长代价越高。

建议：抽出显式常量（如 `MAX_IMAGE_UNDERSTANDING_BYTES`），超限时抛出面向用户的友好提示；并把定位键改为 `imageKey(src)` 哈希比较，避免超长 base64 参与匹配。
- **[medium/maintainability]** `141` **图片定位 + 去重判断逻辑与 `insertImageUnderstanding` 完全重复**

上面 `cheerio.load(\`<div id="__image_understanding_root">${source}</div>\`)`、`find('img').filter(... src === ...)`、`data-image-understood === '1'` 这三段在 `insertImageUnderstanding` 里逐字重复了一遍（第 104–117 行），两处一旦判断口径不一致就会出现“这里判断未理解、插入时判断已理解”的偏差。建议抽出共用工具函数（如 `findImageBySrc($, root, src)` 与常量 `UNDERSTOOD_ATTR`/`ROOT_ID`），两个入口复用。

另外，用 `#__image_understanding_root` 这种 ID 选择器取回内容比较脆弱：若导入的正文本身含有同名 id 的元素，`$(id)` 会命中多个节点，`root.html()` 只取第一个，可能把整章内容截断或错位后再回写。建议改为 `$.root().children('div').html()` 之类不依赖 id 的取值方式，或直接用 `load(source, null, false)` 解析片段。
- **[low/maintainability]** `26` **`any` 类型违反项目 TS 规范**

`cheerio.Cheerio<any>` 关闭了 cheerio 节点的类型检查（下游 `image.closest(...)`、`.attr(...)` 全都无约束），且下方 `filter((_, element) => ...)` 的 `element` 也是隐式 any。按规范应使用具体节点类型（如从 `domhandler` 引入 `AnyNode`/`Element`），若确实无法标注，需要在该行加注释说明原因。
- **[low/maintainability]** `48` **演示模式分支实际不可达，且错误文案与 IPC 层重复硬编码**

调用方 `electron/ipc.ts` 的 `chapters:understand-image` 已在进入本模块前做了 `settings.provider === 'demo'` 校验并抛出同一句文案，随后固定传 `demo: false`，所以这里的 `args.demo` 分支在生产路径上永远不会执行（且该文案在两个文件里重复硬编码，后续修改容易漏改一处）。建议：要么去掉 `demo` 参数、由上层统一校验；要么把提示文案提取为共享常量（如 `shared/` 里的错误消息），单点维护。
- **[low/bug]** `151` **图注在 prompt 里被重复注入**

`nearbyText` 的第一段就是 `caption`，所以这里既作为 `图注：` 传入，又原样躺在 `图片附近正文：` 里（`describeImage` 拼出的 prompt 会出现两遍相同文字），既浪费 token 又可能让模型把图注当成正文上下文重复叙述。建议让 `nearbyText` 只返回不含 caption 的邻近文本，或者不再单独传 `caption`。

### `electron/import.ts`（11 条）

- **[high/bug]** `172` **回滚不完整：只删文件、不删数据库记录，可能留下悬空书籍（filePath/coverPath 指向已删除目录）**

`persistParsedBook` 内部先写 cover 文件、再调用 `insertBook`（book 行与 chapter 行是分步写入的）。如果 book 行插入成功、后续章节写入抛错，这里只执行 `fs.rm(bookDir)`，DB 里仍会残留一条 `books` 记录，其 `file_path`/`cover_path` 指向已经不存在的文件；用户会在书架上看到一本永远打不开、也无法重新解析的“坏书”（`reparseBookFile` 会直接 ENOENT）。

`importHighlightEntries` 的新书分支已经用 `deleteBookRow(bookId)` 做了 DB 回滚（notes/chapters 由 FK `ON DELETE CASCADE` 一并清理），这里应保持一致：先回滚 DB 再删目录，并给 `fs.rm` 加 `.catch()`，避免清理失败时覆盖原始异常。`importScannedPdf` / `importTextBook` / `importUrlBook` 三个函数存在同样问题。

建议抽一个统一的回滚助手，例如：
```ts
const rollback = async () => {
  try { deleteBookRow(bookId) } catch { /* 记录日志 */ }
  await fs.rm(bookDir, { recursive: true, force: true }).catch(() => undefined)
}
```
并在 `insertBook` 侧用事务保证 book+chapters 原子写入。
- **[medium/performance]** `87` **`fs.readFile` 把整本书读进内存后又整份写回，大 PDF/EPUB 会明显放大内存与 IO 开销**

对 `.epub`/`.pdf`/`.mobi`/`.azw3`，`storedBytes` 就是刚读出来的完整 `buffer`，等于「读一遍进内存 + 再写一遍」；对几百 MB 的扫描版 PDF，主进程内存峰值会翻倍（解析器内部还会再持有副本）。此外 `options.deepPdf` 分支里 `readPdfOutlineFile(sourcePath)` 又把同一个文件读了一遍。

建议：二进制格式用 `await fs.copyFile(sourcePath, storedPath)` 让 OS 完成拷贝，仅在需要解析时按需读取；或让解析器接受路径而非 buffer，避免重复 IO。
- **[medium/bug]** `139` **文本类文件强制按 UTF-8 解码，非 UTF-8 中文文本会静默变成乱码入库**

`.txt` / `.markdown` 走 `buffer.toString('utf8')`，同类问题还出现在 `importHighlightsFile` 的 `fs.readFile(sourcePath, 'utf8')`、`reparseBookFile` 的 `buffer.toString('utf8')`。现实中的中文 TXT 小说与 Kindle `My Clippings.txt` 常见 GBK/GB18030、UTF-16LE（Windows Kindle 导出）或带 BOM 的 UTF-8，UTF-16 会被解出大量 \u0000，GBK 会解出乱码，然后作为正文写进 `source.txt` 与 SQLite——用户看到的就是不可读的书籍，且原始编码信息已经丢失、无法二次修复。

建议：抽一个 `decodeText(buffer)` 工具：先剥离 BOM、按 UTF-16/UTF-8 严格解码试探（可用 `new TextDecoder('utf-8', { fatal: true })`），失败再回退到 GB18030（需把 `iconv-lite` 声明为直接依赖），仍失败则抛出可读错误而不是写入乱码。
- **[medium/maintainability]** `145` **重复代码 + 未使用参数：书籍目录初始化/回滚流程与 `parsed` 内联类型在 4 处复制**

`const bookId = crypto.randomUUID()` → `bookDir` → `mkdir` → `writeFile` → `try/catch + rm` 这套样板在 `importBookFile`、`importScannedPdf`、`importTextBook`、`importUrlBook` 中各写一遍（也因此产生了上面几处的回滚不一致）。此外 PDF 的 `visionPdf` / `deepPdf` / `parsePdf` 三分支在 `importBookFile` 与 `reparseBookFile` 里几乎完全重复，新增一个格式选项很容易漏改一处。`persistParsedBook` 的 `_dataDir` 参数从未被使用，属于死参数。

建议：抽出 `createBookStorage(dataDir, bookId)` / `rollbackBook(bookId, bookDir)` 助手；把 `{ title; author; chapters; cover?; structured? }` 定义为导出的 `ParsedBook` 接口替换各处内联类型；删除未使用的 `_dataDir` 参数。
- **[medium/maintainability]** `154` **硬编码章节标题与魔法数字，且 fallback 会把结构化卡片挂到任意（甚至已隐藏）章节**

1. `'表格与公式索引'` 必须与 `parsers/docling.ts` / `parsers/pdf-vision.ts` 生成的标题逐字一致，属于跨模块隐式契约，一旦解析器改名就会静默退化为 fallback，且没有任何日志；建议由解析器模块导出常量并复用。
2. `slice(0, 40)` 是业务上限魔法数字，应提为具名常量（如 `MAX_STRUCTURED_CARDS`）。
3. `?? chapters[chapters.length - 1]` 的兜底会把表格/公式卡片挂到最后一个章节，而该章节可能已被 `classifyImportedChapters` 标记 `hidden`（例如参考文献/索引页），导致这些卡片在 UI 里不可见——相当于静默丢失结构化卡片。找不到索引章节时更合理的做法是跳过并记录一条日志，或挂到正文最长的章节。
- **[medium/bug]** `238` `pdf-ocr` 的重新解析直接读同目录下的 `source-ocr.txt`，没有存在性与内容校验：老版本导入的书籍、或目录被清理后，`fs.readFile` 会抛出原始 `ENOENT` 并直接透传到前端，用户看不到可理解的提示，也无法回退到重新 OCR。建议先 `fs.stat` 判空/失败时抛出中文提示（例如「找不到 OCR 文本，请重新导入该扫描版 PDF」），或走 `parseScannedPdf` 重建。
- **[medium/bug]** `313` **作者为空时无条件并入同名候选的第一本书，存在把划线写进错误书籍的风险**

`titleKey` 归一化后标题相同但实际不是同一本书的情况并不少见（例如《活着》余华 与同名他书、或译名相同的不同版本）；此时 `candidates[0]` 取决于 `listBooks()` 的返回顺序，用户的划线与笔记会被静默塞进另一本书，属于用户数据错置。另外 `existingBooks` 是导入开始前的一次性快照，同一批 group 之间的重复也不会被识别。

建议：候选数 > 1 时不要猜——保留作者字段做二次校验，匹配不上就走新建书籍（或交给 UI 让用户选择），并在返回结果里带上 `merged` 标记供前端提示。
- **[medium/performance]** `325` **批量写入未包裹事务：大文件划线导入既慢又只保证半程原子性**

`createNote` 每次都是「1 次 INSERT + `getNote` 再 1 次 SELECT」的独立语句（见 `electron/db-notes.ts:917`）。Kindle `My Clippings.txt` / Readwise 导出常有上千条，逐条调用会产生数千次独立写事务，导入明显变慢；更关键的是中途抛错时，前面已写入的 notes 与已创建的 book 处于不一致状态（依赖上层 `deleteBookRow` 补救，合并分支甚至没有补救）。

建议：把整个分组的笔记插入放进一个事务（`BEGIN IMMEDIATE` / `COMMIT`），或提供 `createNotes(entries: NoteDraft[])` 批量 API，一次预编译语句 + 循环 `run`。
- **[medium/bug]** `449` **同样的回滚缺口：`importTextBook` 捕获异常后只删除目录，未清理可能已写入的 `books` 行**

与 `importBookFile` 一致的问题：`persistParsedBook` 失败时，book 记录可能已经落库，只删文件会留下 `file_path` 指向不存在文件的坏记录。建议在 `fs.rm` 之前调用 `deleteBookRow(bookId)`（`importScannedPdf`、`importUrlBook` 同理），并给 `fs.rm` 加 `.catch(() => undefined)` 以免清理异常吞掉原始错误。
- **[low/other]** `148` **docx/html/md 的原始文件被丢弃，改为只保存归一化后的纯文本，导入不可复现**

对文本类文档，`storedBytes = parsedDocumentText(parsed)` 会覆盖原始内容，`source.txt` 里没有表格结构、图片、脚注与格式信息。这意味着用户之后调整 `skipReferences` / `skipToc` 等选项重新解析时，只能基于已降级的文本再切分，结果比首次导入更差，且原始文件（用户本地路径）可能已被移动或删除而永久无法找回。若「省空间」是有意为之，建议在函数上方注释说明取舍；否则应额外保存一份原始文件（或至少保存原始 `sourcePath` 与解析参数），使重新解析可复现。
- **[low/maintainability]** `357` **冗余的 try/catch：仅原样 `throw error`，没有任何清理或日志价值（死代码）**

这个 catch 块与不写 try/catch 完全等价，还会掩盖「合并分支失败时没有任何回滚」这一真实缺口——相比之下新建分支是有 `deleteBookRow` + `fs.rm` 的。要么删除该 try/catch，要么在此记录部分写入的章节/笔记并回滚（`appendChapter` 成功而 `addNotes` 失败时，会残留一个空的“划线摘录”章节）。

### `electron/ipc.ts`（18 条）

- **[high/bug]** `377` **备份恢复期间未中止 OCR / 导入任务，存在数据错写风险。**

`cancelAllAiJobs()` 被 `backup:restore` 和 `backup:import-library` 调用，但它只覆盖了 notes/format/translate/compose/lab/summary/section/compare，**没有 abort `activeOcr` 和 `activeImport`**。

而 `restoreBackup()` 会关闭当前 SQLite 句柄、用 `.restore-staging` 替换数据库文件、`settings.json` 与 `books/` 目录并重新初始化数据库。此时：
1. 仍在运行的 OCR 任务会在**新数据库**里执行 `updateOcrJob(job.id, …)`（该 job 行在新库中不存在），并继续向已被换走的 `books/` 目录写文件；
2. `importScannedPdf` / `importBookFile` 完成后会把整本书写进恢复后的库，造成“恢复后凭空多出一本书”或写入半套数据；
3. `books:import-ocr-cancel` / `books:import-cancel` 之后也无法再停掉这些任务，因为槽位引用已被恢复流程污染。

建议在函数内补上：
```ts
activeOcr?.controller.abort()
activeOcr = null
activeImport?.abort()
activeImport = null
```
- **[high/bug]** `1166` `chapters:format-book` 的后台 IIFE 没有任何顶层 `try/catch/finally`：一旦 `upsertBackgroundTask`、`send`、`updateBackgroundTask`（或 `clearInterval` 之前的代码）抛错，就会产生未处理的 Promise rejection，心跳 `setInterval` 不会被清理（`clearInterval(heartbeat)` 写在循环之后而不是 `finally` 中），`format:${bookId}` 背景任务会永久停在 `running`，`book:format:done` 也不会发出，界面一直转圈；同时 `activeFormat`/`activeFormatBookId` 保持占用。同文件的 `notes:generate-book` 已经用 `.catch().finally()` 兜底，这里建议保持一致：把整个循环体放进 `try`，在 `finally` 中 `clearInterval(heartbeat)` 并复位 `activeFormat`，在 `catch` 中给出最终失败事件（与 `notes:generate-book` 的写法对齐）。
- **[medium/bug]** `1531` 重新解析复用了 `books:import` 的同一个 `activeImport` 单槽位，但这里是直接覆盖而没有先 `activeImport?.abort()`。结果是：先前启动的导入任务失去唯一引用，`books:import-cancel` 再也无法终止它，且新解析与旧导入会并发写同一本/同一批章节数据。建议 `activeImport?.abort()` 后再赋值（或改为按 bookId 维护 Map）。
- **[medium/performance]** `1564` 合并最多 100 本书（`mergeBooksArgs` 上限），这里对每本书的每章再发一次 `getChapter(chapter.id)` 取全文（N+1 查询），并把整本正文拼接成单个字符串后一次性 `fs.writeFile`，大书库下容易出现明显内存峰值与卡顿（同步阻塞主进程 IPC）。建议改为分批流式写入（`fs.open` + 逐章 `appendFile`，写完关闭），并用批量查询接口一次取回正文。
- **[medium/bug]** `1618` `books:delete` 与 `books:reparse` 都取消了 notes/format/translate 三类任务，却没有取消该书的成书任务（`activeComposes` / `ai-compose:${bookId}`）。被删除或重新解析的书，其正在运行的 `composeBook` 仍会跑完并执行 `saveLabArtifact({ tool: 'book-compose', scope: 'book:<已删除的 bookId>' })`，为已不存在的书留下孤儿内容行（还会继续消耗 token）。建议在两处一并调用 `cancelComposeRuns({ bookId }, event.sender)`。
- **[medium/bug]** `1653` **目录移动失败被完全吞掉，会导致回收站目录泄漏且书文件丢失对用户不可见。**

进入这里时 `restoreTrashedBook(bookId)` 已经把数据库记录从回收站移回正式表，回收站行随之消失；而这里的 `fs.rename(trashDir, bookDir)` 一旦失败（权限、跨卷、`trashDir` 不存在等），`catch {}` 不做任何处理：
1. `trash/books/<bookId>` 目录残留，但后续 `books:trash-purge` / `books:trash-empty` 依赖 `purgeTrashedBook` / `emptyBookTrash` 返回的数据库记录，已经没有任何记录指向它，该目录**永远不会被清理**（磁盘泄漏）；
2. 书被“恢复成功”返回给渲染进程，但原始 PDF/EPUB 不在 `bookStorageDir` 下，`books:file`、`books:cover`、`books:reparse` 之后都会报错，用户毫不知情。

建议：先判断 `trashDir` 是否存在，失败时至少把错误上下文（如 `path.relative(dataDir, trashDir)`）写入日志并保留一条可清理引用，或在整个恢复流程失败时回滚数据库记录（与 `books:delete` 中的 `fs.rename` 回滚思路保持一致），而不是静默返回成功。
- **[medium/bug]** `1663` `removeTrashDir` 用硬编码正斜杠前缀 `'trash/books/'` 做准入判断，而写入时用的是 `path.relative(dataDir, trashDir)`。在 Windows 上 `path.relative` 返回 `trash\\books\\<id>`，`startsWith('trash/books/')` 直接为 false 并静默 return，导致 `books:trash-purge` / `books:trash-empty` 只删数据库行、磁盘上的回收站副本永远残留（备份/原书文件泄漏）。建议用 `path.join('trash', 'books')` 作为前缀比较，或在入库时统一存正斜杠相对路径，并且匹配失败时给出日志而不是静默跳过。
- **[medium/performance]** `2150` 整书覆盖度检查会把该书所有未隐藏章节的正文全部读入内存（`getChapters(...).map(chapter => getChapter(chapter.id))` 逐章查询，N+1），再一次性提交给 `auditXhsCoverage`。对于上千章的书，这既是一次内存峰值，也是一次超大 token 消耗；而且该调用没有传 `signal`，用户无法取消，只能等它跑完。建议：1) 复用批量查询接口一次性取正文；2) 设定章节数/字符上限并分页多次调用；3) 通过 `beginLabSignal(event.sender)` 或独立 controller 传入可取消的 signal。
- **[medium/performance]** `2715` **用户取消导出仍会留下一次完整的手动备份。**

这里在弹出保存对话框**之前**就调用了同步的 `createBackup(dataDir, 'manual', '整库导出')`，但下面 `result.canceled` 时直接 `return { saved: false }`，不会删除刚生成的备份。

结合 `electron/backup.ts` 的实现，问题有两层：
1. `pruneAutoBackups()` 只清理 `kind === 'auto'` 的备份，`manual` 类型永远不会被自动回收，所以用户每次“打开对话框又取消”都会永久累积一份整库快照（含书文件 blob 扫描），磁盘占用不可控；
2. `createBackup` 为同步 IO（复制数据库、扫描书文件、`zipSync`），在主进程执行时会阻塞窗口，取消一次导出反而付出了完整备份的代价。

建议先弹框拿到目标路径再创建备份（`exportSelfContainedBackup` 也需要 destination），或者在取消分支里 `deleteBackup(dataDir, info.id)` 回滚。
- **[medium/bug]** `2782` **恢复备份时会连续创建两份完整快照，且都是主进程同步 IO。**

`await autoBackup('恢复备份前')` 已经调用了一次 `createBackup(dataDir, 'auto', …)`；紧接着 `restoreBackup(dataDir, id, { safetyBackup: true })` 内部（见 `electron/backup.ts` 的 `if (options?.safetyBackup)` 分支）**又创建一份**“恢复前自动备份”。

结果是每次恢复都做两遍“复制数据库 + 扫描书文件 + `zipSync`”，在大库上会让主进程阻塞数倍时长（窗口无响应、IPC 队列堆积），同时多消耗一份磁盘空间；两份快照之间还夹着恢复动作，容易让用户误判哪个才是恢复前的状态。

建议二选一：去掉这里的 `await autoBackup(...)`，改为依赖 `restoreBackup` 自身的 `safetyBackup`；或调用 `restoreBackup(dataDir, id)`（不传 safetyBackup）并保留本处的显式备份，以便复用自定义 label。
- **[medium/security]** `2791` 本文件其余外部输入通道基本都走 `parseIpc(...)` 做 zod 运行时校验（如 `notes:create`、`books:delete`），但 `settings:save` 把渲染进程对象原样声明为 `SettingsPatch` 直接传入。`settings.ts` 的 `saveSettings` 会无条件执行 `patch.baseUrl.trim()` / `patch.model.trim()`（第 540-541 行），因此渲染进程发来 `{}` 或字段类型不符时会抛 TypeError（错误信息对用户无意义），而 `provider` 这类枚举字段也会被无校验持久化，后续所有 AI 调用都会带着坏配置执行。建议在 IPC 边界加 `settingsPatchArgs` schema，或至少在 handler 内做字段类型收敛。
- **[medium/security]** `3285` 目录名清洗只替换了 `\\/:*?"<>|#%{}`，`.` 不在黑名单里：当 `defaultDirName` 为 `..`（或 `.. ..` 这类含空格形式）时，`path.join(result.filePaths[0]!, folder)` 会解析到用户所选目录之外（其父目录），把图片写到用户没有明确授权的层级。建议在 join 前拒绝任何由 `.` 组成的分段，例如 `const safeFolder = /^[.\\/]+$/.test(folder) ? '' : folder`，并在写入前用 `path.resolve` 校验结果仍以用户选择的目录为前缀。
- **[low/maintainability]** `644` `activeOcr` 的 `fileName` 和 `jobId` 两个字段在整个文件里从未被读取（只有 `activeOcr?.controller.abort()` 和 `activeOcr?.controller === controller` 两处使用 `controller`），属于无用状态；同时 `fileName` 已经在返回值 `OcrImportStarted` 中给过渲染进程。

建议把类型收窄为 `{ controller: AbortController }`，避免后续维护者误以为这里的 `jobId` 可用于恢复/查询而依赖一个永不更新的快照值。
- **[low/bug]** `1693` 这里只做了 `String(...)` / `Number(...)` 转换，没有拦截缺失字段与 `NaN`：渲染进程传 `{}` 时会被写成 `bookId: "undefined"`、`scrollRatio: NaN`，`NaN` 直接进入 SQLite 会让阅读位置永久不可恢复（且不会有任何报错提示）。另外按项目约定应避免宽松相等，`input.page == null` 建议写成 `input.page === undefined || input.page === null`。建议校验失败时直接抛错，复用文件内已有的 `parseIpc` + zod 风格。
- **[low/performance]** `1776` 整本原始 PDF 一次性读入内存，再复制一份 `Uint8Array` 通过结构化克隆返回渲染进程：对一个 200MB 的书就是约 400MB 峰值内存，而且该 handler 没有并发/大小限制，多本书预览时可叠加。

建议按需返回：对 PDF 场景考虑用 `net`/自定义 `file://` 协议或 `protocol.handle` 流式提供，或分块读取（渲染进程带 Range 请求）；若必须整体返回，至少在 `record` 上给出大小上限并在超出时提示用户。
- **[low/security]** `2181` `lab:artifact-update` 的 `patch` 既无类型标注也未走 `parseIpc`（同文件的 `lab:artifact-save` 已使用 `labArtifactArgs`）。虽然 `db.ts` 侧使用参数化语句和固定列白名单，不构成注入，但渲染进程可以任意构造 patch 内容（超长字符串、非法 kind 等）直接落库，与本文件的 IPC 边界校验约定不一致。建议补 `labArtifactUpdateArgs` 并保持与其它 handler 相同的校验路径。
- **[low/maintainability]** `2851` 仓库标识 `qweijiaq/ThinRead` 与 GitHub API/页面 URL 在本文件内以三种形式硬编码（此处 fallback、`app:check-update` 的 api.github.com 地址、`app:open-release` 的白名单正则）。换仓库或迁移 releases 地址时很容易漏改其中一处，尤其白名单正则一旦与实际 URL 不同步会导致合法更新链接被拒绝。建议抽成 `shared/constants.ts` 里的 `REPO_OWNER` / `REPO_NAME` 派生常量。
- **[low/style]** `2948` `voice` 使用嵌套三元表达式，违反「不允许嵌套三元」的约定，且同样写法在下文 `composeBook({ options: ... })` 与 `book:compose-compare` 中重复出现三次，一旦新增语气档位需要三处同步修改。建议抽 `resolveComposeOptions(options)` 纯函数（用 `switch` 或查表）统一复用。

### `electron/ipc/extras.ts`（6 条）

- **[high/bug]** `65` WebDAV 整库恢复与本地 `sync:pull` 的行为不一致：`pullWebDavSnapshot` 内部同样执行 `importBackupArchive` + `restoreBackup`（整库替换），但这里既没有先调用 `cancelAllAiJobs()`，也没有在恢复后 reload 渲染进程。后果有两个：1) 正在运行的 AI 任务会继续持有已被替换的数据库连接/旧 bookId，并把结果写回新库，造成脏写甚至数据错乱；2) 渲染层仍显示恢复前的书架与章节内容，用户此时继续编辑会把旧数据覆盖回刚恢复的库。建议与 `sync:pull` 对齐（先取消任务，恢复后 reload），并把恢复+reload 抽成共用函数，避免两条同步路径逻辑漂移。
- **[medium/security]** `49` `opds:import` / `opds:list` 绕过了本文件其他 handler 都在使用的 `parseIpc` 白名单校验：`entry` 完全没有类型检查，若渲染层传入 `null`/字符串，下游 `assertHttp(entry.url)` 会抛出 `Cannot read properties of null` 这类原始 TypeError 给渲染层；`auth` 直接用 `as` 断言把任意对象当作 `{ username, password }`，非字符串字段会进入 `Buffer.from(...)` 拼出错误的 Authorization 头。考虑到渲染层会加载导入的 EPUB/网页内容，一旦存在 XSS，IPC 边界就应继续做 schema 校验而不是信任断言。建议在 shared/ipc-schemas.ts 增加 `opdsEntryArgs` / `opdsAuthArgs`（url 限定 http/https、长度上限，auth 字段 `string().max()`），并统一用 parseIpc 解析。
- **[medium/security]** `56` `sync:webdav-save` 把渲染层传来的任意对象直接断言成 `saveWebDavConfig` 的参数，绕过了参数校验。WebDAV 配置包含服务器地址、账号与口令，未经校验的字段（超长字符串、非字符串类型、多余键）会被持久化进 settings，后续 `testWebDavConnection` / push 时可能在下游抛出难以定位的异常，也可能写入非法 URL 让后续请求走向意外主机。建议同样用 zod schema 约束 url（http/https、长度上限）、username/password 类型后，再调用保存函数。
- **[medium/security]** `58` 加密口令的处理存在两个问题：1) 一致性——`sync:push` / `sync:merge` / `sync:pull` 对非字符串口令会抛错，而这里的 WebDAV 系列 handler 把任何非字符串（对象、number、null）静默降级为 `''`，即“用户以为已加密、实际推送了明文快照到 WebDAV 服务器”，属于敏感数据泄露风险；2) 重复——`typeof passphrase === 'string' ? passphrase.slice(0, 200) : ''` 在本文件重复了 6 次，`'同步快照名称无效。'` 的名称校验重复了 5 次，且 200 这个魔法数字没有任何注释说明来源（应与快照加密模块的口令长度上限对齐）。建议抽出统一的 `readPassphrase` / `assertSnapshotName` 辅助函数，并对非法类型统一抛错。
- **[medium/bug]** `125` 恢复快照后用 `setTimeout` 延迟 250ms reload 渲染进程存在两个隐患：1) 回调里只做了 `window?.` 判空，没有判断 webContents 是否已销毁；用户在这 250ms 内关闭窗口时，`reload()` 会抛出 "Object has been destroyed"，而该异常发生在定时器回调中、无人捕获，可能直接让主进程崩溃；2) 250 是魔法数字且与渲染层的自动保存/清理逻辑形成竞态（若渲染层仍有防抖保存未落盘，可能把旧数据写进刚恢复的库），建议用常量并在注释中说明延迟原因。
- **[low/bug]** `40` `ai:usage` 的 `days` 直接以 `number` 类型接收渲染层参数且未做任何校验（这里也是本文件唯一带具体 TS 类型的入参，容易被误以为已经安全）。渲染层若传入负数、`NaN`、超大值（如 1e9）或非数字，会让用量统计按异常时间窗聚合，造成无谓的数据库扫描开销，返回值也可能是无意义的统计。建议走 `parseIpc` + `z.number().int().min(1).max(365).optional()` 一类的 schema 约束。

### `electron/ipc/parse.ts`（3 条）

- **[medium/bug]** `10` 实现与函数注释「不把原始 zod 错误抛给渲染层」不一致：`detail` 直接内插了 zod 原始 `issue.message`，而 `shared/ipc-schemas.ts` 中大量字段（`idSchema`、`z.enum(['bib','ris','txt'])`、`z.string().max(...)` 未自定义文案的项）走的是 zod 默认英文消息，抛出的 `Error` 会经 `ipcRenderer.invoke` reject 传到渲染层，`src/lib/errors.ts::messageOf` 在没有匹配 FRIENDLY 规则时原样返回，最终被 `setNotice` / `setSyncNotice` 等直接渲染到界面上——用户会看到「参数无效：1: Invalid enum value. Expected 'bib' | 'ris' | 'txt', received 'exe'」这类中英混杂、且暴露内部字段名/下标/枚举取值的文案（tuple 的 `path` 是数字下标，可读性也差）。另外当 `issues` 为空时 `detail === '参数无效'`，会拼出「参数无效：参数无效」这种重复文案。建议：技术细节（path/code/原始 message）只写日志，抛给渲染层的消息只保留 schema 里作者显式书写的中文文案（如「正文超过 1000 万字上限」），否则按 `issue.code` 映射为本地化兜底文案。
- **[low/maintainability]** `6` 类型签名 `schema: z.ZodType<T>` 存在两处可改进点：1) Zod 3 的 `ZodType<Output, Def, Input>` 默认 `Input = Output`，一旦某个 args schema 引入 `.transform()` / `.default()` / `z.coerce.*`（Input ≠ Output），T 的推断会在这两个位置上产生冲突或退化为 `any`，返回值类型不再可信；改用 `z.ZodTypeAny` + `z.infer<T>` 更稳。2) `channel: string` 是自由字符串，目前全项目约 40 处调用都是硬编码字面量（`'books:import-text'` 等），拼错的 channel 名不会被编译期发现，只会污染 `ipc:invalid-args` 日志的归类；建议与 `electron/ipc.ts` 的 handler 注册表共用一份 channel 联合类型/常量。
- **[low/maintainability]** `9` `issues[0]` 只保留了第一条校验失败信息：当一个 IPC 调用存在多个非法参数时（例如 `notes:create` 的 draft 里 `kind`、`content` 同时不合法），日志里只会看到第一条，后续排查必须反复试错才能定位全部问题；同时 `logErrorEvent` 已支持第三个 `extra` 参数却没有使用，`issue.code`（`invalid_type` / `invalid_enum_value` / `too_big` 等）这一最有诊断价值的结构化信息也被丢弃。建议聚合前若干条 issue 一并写日志，并把 issue 数量作为 extra 上报。

### `electron/knowledge-map.ts`（7 条）

- **[medium/bug]** `61` 标签去重是按原始大小写做的（`new Set(...)`），而概念 key 用 `tag.toLowerCase()`。同一条笔记里若同时出现 "AI" 和 "ai"，两个 tag 都会保留，`concept.noteCount += 1` 会被同一条笔记累加两次，导致概念热度虚高、Top 60 排序和边权都被污染。建议按小写 key 去重（保留首次出现的展示形式）。
- **[medium/bug]** `104` book→concept 的边权使用了 `concept.noteCount`（该概念在所有书中的总笔记数），而不是当前这本书对该概念的贡献量。结果是：某概念在 A 书有 50 条笔记、在 B 书只有 1 条，两条边权重完全相同（都会被 `Math.min(3, ...)` 顶到上限），跨书强弱关系丢失。建议把 `ConceptAccumulator.bookIds: Set<string>` 改为 `Map<string, number>` 记录每本书的笔记数并据此计算边权。
- **[medium/bug]** `170` 边的截断按“插入顺序”取前 600 条：先加完所有 book 边，再按 `perConcept`（Map 插入序，非权重序）加 tag 共现边。当边数超过 600 时，强共现关系可能被随机丢弃，而弱边被保留，图上会出现孤立节点，且结果不稳定（随笔记顺序变化）。另外 `600` 是业务魔法数字，应与文件顶部其他上限一样具名。建议先按 weight 降序排序再截断。
- **[medium/bug]** `171` `semanticReady` 被硬编码为 `true`，导致调用方 electron/ipc.ts:1995 的 `if (!map.semanticReady && map.displayedNotes > 0) warmSemanticIndex()` 永远不成立，语义索引预热逻辑成为死代码，跨书语义连线（`kind: 'semantic'`）也永远不会生成。建议根据实际索引状态返回（例如检查 note_embeddings 覆盖率/索引构建标记），或明确删除该字段并同步清理 IPC 中的死分支。
- **[low/bug]** `31` 节点 id 直接拼接用户输入的标签文本，而边去重 key 用 `[source, target].sort().join('|')`。若标签本身含 `|`（用户可自由输入），不同节点对会生成相同的 key，例如 `concept:a|b` + `concept:c` 与 `concept:a` + `concept:b|c` 的 key 都是 `concept:a|b|concept:c`，导致 `edgeKeys` 误判重复、边被静默丢弃，且 `edge:${key}` 作为 id 也不唯一。建议使用不可能出现在标签中的分隔符（如 `\u0000`）或对 key 做 encode。
- **[low/maintainability]** `97` 此处的 `weight: concept.noteCount` 是无效赋值：文件末尾的 `for (const node of nodes)` 会对所有节点重算 weight（concept 走 `Math.min(16, 4 + noteCount * 1.4)` 分支），初值从未被使用；下方未归类节点的 `weight: untaggedNotes` 同理。保留会误导读者以为 weight 来自这里，建议直接置 0 并加注释说明 weight 统一在后面重算，或删除末尾重算改为就地计算。
- **[low/maintainability]** `115` 两个可维护性问题：1）`未归类` 是用户可见的 UI 文案，却由主进程写死并塞进数据里，渲染层 KnowledgeMap.tsx 是直接 `{node.label}` 原样渲染（未经 `t()`），英文界面也会显示中文，en.json 中已有的 "未归类": "Untagged" 实际用不上；2）`'concept:__untagged__'` 这个魔法 id 在 src/components/KnowledgeMap.tsx:58 又被重复声明了一次，两处必须手工保持同步。建议把常量与标记字段（如 `isUntagged`/`labelKey`）下沉到 shared/types.ts，由渲染层负责本地化文案。

### `electron/logger.ts`（8 条）

- **[high/security]** `40` 文件头声明“不记 API Key”，但 `extra` 是原样展开写进 JSON 的，既没有任何字段脱敏，也没有对每个 value 做长度限制。只要调用方误传 `settings`、请求 headers、provider 配置或整段请求体（这类对象在 `electron/ipc.ts`、AI provider 里很常见），API Key / token 就会被明文落到 `app-*.log`，再随「导出诊断包」被用户分享到外部。另外这里的展开顺序让 `extra` 中的 `at`/`level`/`scope`/`message` 会覆盖核心字段，破坏日志结构的一致性。建议在写入前过滤保留键并做敏感键脱敏。
- **[medium/performance]** `35` 每条日志都要做 `mkdirSync` + `statSync` + `appendFileSync` 三次同步系统调用，且全部发生在 Electron 主进程事件循环上——主进程同时还承担 SQLite 写入、章节改写和 AI 请求调度，导入/生成时日志高频触发（每条 info/warn 一次）会直接放大 UI 卡顿。`mkdirSync` 在 `initLogger` 已经建好目录，这里完全可以省掉；size 也可以在模块内累加（append 的字节数）来避免每写一次就 `statSync`；`appendFileSync` 本身也应考虑改为缓冲 + `fs.appendFile`/`createWriteStream`。
- **[medium/bug]** `48` 整段写入被一个 `catch {}` 吞掉，`JSON.stringify(entry)` 也在 try 范围内：只要 `extra` 里含有循环引用、BigInt、或带循环结构的 Error 子类，序列化就会抛错，导致**这一条错误日志被完全丢弃且无任何痕迹**；同时若日志目录权限异常，日志会长期静默失效，用户导出诊断包时只会拿到空日志，反而更难定位问题。建议序列化失败时降级为只写核心字段，并首次失败时向 `console.error` 提示一次。
- **[medium/bug]** `55` `pruneOldLogs` 只在 `initLogger` 里被调用一次：macOS 应用常开数周不重启，保留期（14 天）实际失效，日志目录会持续堆积；同时 `readdirSync` 一旦抛错（目录权限、磁盘异常），会被外层 `catch` 捕获并把 `dir` 置为 `null`——目录已经创建成功，却因为清理环节失败而让此后**所有日志永久静默失效**，这与“日志不能影响主流程”的初衷相反。建议把 prune 的失败与 init 的失败区分开，并在 `write` 或定时任务中周期性执行 prune。
- **[medium/bug]** `79` `logError` 用 `instanceof Error` 判定错误，但 Electron 主进程里常见的错误对象并不总是本 realm 的 `Error` 实例：跨 `ipcMain`/`utilityProcess`/`vm` 传来的错误（结构化克隆后只剩 `{message, stack}` 普通对象）、DOMException、以及第三方库抛出的“伪 Error”，都会走 `String(error)` 分支，最终写入 `"[object Object]"`，把最有价值的报错信息整个丢掉，而堆栈/`name` 也不会被记录。建议对“鸭子类型的错误对象”做兜底解析。
- **[medium/bug]** `132` `maxBytes` 名义上是字节，实际全部按 UTF-16 字符数（`text.length` / `sliced.length`）统计。本文件写入的 message、scope 及截断标记大量是中文，UTF-8 编码下每字符 3 字节，512KB 的预算实际可能产出 ~1.5MB 文本；`diagnostics.ts` 里还有 `MAX_ARCHIVE_BYTES`（12MB）硬失败阈值，日志膨胀会挤占 trace 的空间并更容易触发“诊断包超过 12MB”报错。另外 `text.slice(...)` 从文件中间截断，返回值的第一行几乎必然是残缺 JSON，`readRecentLogs` 的读取又是把整个 4MB 文件全量读入内存后再丢弃前段。建议按 `Buffer.byteLength(text, 'utf8')` 计费，并用 `openSync`/`readSync` 只读尾部、按换行边界对齐。
- **[low/bug]** `27` `clip` 按 UTF-16 码元下标截断，很容易切在代理对中间产生孤立代理项（emoji、部分生僻字，导入的 Kindle/微信读书标题里常见），写入 JSON 后变成 `\udXXX` 乱码，影响可读性；同时追加的“…（已截断）”使返回值实际长度超过 `limit`。建议用 `Array.from` 按码点截断，并把标记长度计入预算。
- **[low/bug]** `38` 滚动策略有两个隐患：1) `renameSync` 会静默覆盖已存在的 `${file}.1`，单日超过 8MB 时最早的 4MB 日志直接丢失（“滚动”变成“丢弃”）；2) rename 保留原文件 mtime，而 `pruneOldLogs` 以 mtime 判断保留期，`.1` 备份文件会比同名主日志更早被清理掉，跨保留期边界时用户可能恰好丢了出问题那段时间的日志。建议记录 rename 前的 `.1` 是否存在，或改用 `.1`~`.N` 多代滚动并在注释中写明丢弃策略。

### `electron/main.ts`（9 条）

- **[high/bug]** `510` **`app.exit()` 会跳过 `finally` 里的清理逻辑（数据/资源泄漏）**

`app.exit()` 内部等价于 `process.exit()`，是同步立即终止进程的，`finally` 块不会被执行。因此这里的 `app.exit(0)`/`app.exit(1)` 一旦调用，紧随其后的 `finally { closeDatabase(); fs.rmSync(tempDir, ...) }` 永远不会运行，导致：

1. 每次 `--smoke-test` / `--e2e-real` / `--e2e-real-notes` 运行都会在 `/tmp` 泄漏一个临时数据目录（CI 长期累积）；
2. SQLite 连接没有干净关闭，WAL 不会被 checkpoint。`isRealBookEval` 分支直接打开的是**真实用户数据目录**，强制退出后留下 `-wal`/`-shm` 文件，虽然 SQLite 能自愈，但对“本地优先、不可丢数据”的定位来说是不必要的风险。

建议把退出码记录到变量中，在 `finally` 之后再退出：

```ts
let exitCode = 0
try { ... ; console.log('[smoke] PASSED') } catch (e) { console.error('[smoke] FAILED', e); exitCode = 1 }
finally { closeDatabase(); fs.rmSync(tempDir, { recursive: true, force: true }) }
app.exit(exitCode)
```

同样的模式在 `isRealNotesE2e`、`isRealE2e`、`isRealBookEval`、`isRealEval` 以及 `--write-sample` / `--write-diagnostics` / `--import` 分支里都存在（`--write-diagnostics` 也跳过了 `closeDatabase`），建议统一改造，并顺手抽出一个 `runIsolatedMode(name, fn)` 辅助函数消除这四段几乎重复的模板代码。
- **[medium/bug]** `49` **深链接可能在唯一的兜底时机被静默丢弃**

`did-finish-load` 是唯一会重试投递 `pendingDeepLink` 的地方，而这里只要 `webContents.isLoading()` 仍为 true 就直接 return。`did-finish-load` 表示主框架导航完成，若页面里还有子框架/懒加载资源在加载，`isLoading()` 仍会返回 true；单页应用之后不再触发新的 `did-finish-load`，于是 `pendingDeepLink` 会永远滞留，用户从浏览器点击 `thinread://` 链接后表现为“应用激活了但什么都没打开”，且没有任何日志。

建议改为监听 `did-stop-loading`（或 `webContents.once('did-stop-loading', ...)`）作为兜底投递点，并在多次重试仍失败时写一条 `logWarn`，便于诊断包里能看到。
- **[medium/bug]** `145` **渲染进程崩溃后没有任何恢复路径，用户会停在白屏**

这里只落了日志。结合本文件顶部注释“否则用户只能报‘白屏了’”，说明白屏正是实际发生过的场景，但当前实现没有给出任何补救：渲染进程 crash / killed / OOM 后窗口会永久保持空白，只能靠用户手动重启。

建议加一次性自动恢复（避免 reload 死循环）：

```ts
let reloadAttempts = 0
window.webContents.on('render-process-gone', (_e, contents, details) => {
  logError('main:render-process-gone', ...)
  if (reloadAttempts++ < 2 && !contents.isDestroyed()) contents.reload()
  else dialog.showErrorBox('页边渲染进程异常', '请重启应用，诊断信息已写入 logs/。')
})
```
- **[medium/bug]** `188` **`isolatedRun` 漏掉了 `isRealNotesE2e` 和 `isRealBookEval`，这两个模式会在主程序运行时静默失效**

`--e2e-real-notes` 用的是 `fs.mkdtempSync` 出来的临时数据目录，本质是隔离运行，却没有被纳入 `isolatedRun`；`--eval-real-book` 同理（它需要真实配置，但不应该被单实例锁挡掉）。结果是：当用户已经打开了 ThinRead 时，`app.requestSingleInstanceLock()` 返回 false → `app.quit()` → `app.whenReady().then()` 首行 `if (!hasSingleInstanceLock) return` 直接返回，脚本既不打印 `PASSED` 也不打印 `FAILED`，以退出码 0 结束，调用方完全无法分辨是“跑过了”还是“根本没跑”。

另外 `isSeed` / `--import` / `--write-diagnostics` 这类一次性 CLI 模式也存在同样的问题。

建议把所有不需要常驻窗口的模式集中判定，并在拿不到锁时显式报错退出（`app.exit(2)`）而不是静默返回：

```ts
const isolatedRun = Boolean(dataDirArg) || isSmoke || isRealE2e || isRealEval || isRealNotesE2e || isRealBookEval
```
- **[medium/security]** `305` **`will-navigate` 放行了任意 `file://` 目标，白名单过宽**

本应用的正文内容来自外部导入（EPUB/PDF/网页抓取/微信读书/Readwise），这些都是不可信数据；一旦渲染侧存在注入面，`url.startsWith('file://')` 允许导航到本机任意路径（如 `file:///Users/xxx/.ssh/...` 或应用数据目录下的其他文件），等于把 `sandbox: true` 的隔离效果削弱了一层。

建议把允许范围收敛到应用自身目录，例如：

```ts
const appUrl = pathToFileURL(appRoot).toString() + '/'
const internal = (devUrl && url.startsWith(devUrl)) || url.startsWith(appUrl) || url === 'about:blank'
```
- **[medium/bug]** `319` **未清理的 350ms 定时器会访问已销毁的窗口，触发 `uncaughtException` 导致应用退出**

`ready-to-show` 里注册的 `startupVisibilityInterval` 和防抖用的 `visibilityTimer` 都在 `window.on('closed')` 里做了清理，唯独这个 350ms 的 `setTimeout` 没有。如果用户在 `show()` 之后立刻关闭窗口（点红点、`Cmd+W`，或在自动化脚本里立即销毁），回调仍会执行，`ensureWindowVisible()` 里的 `window.getBounds()` / `window.setBounds()` 会抛出 `Object has been destroyed`。这个异常发生在定时器回调中，属于主进程未捕获异常，会命中本文件上面的 `process.on('uncaughtException')` —— 弹出“页边遇到错误”对话框并 `app.quit()`，正常关窗变成了一次“崩溃”。

建议把 timer id 提升到与 `visibilityTimer` 同一作用域并在 `closed` 时 `clearTimeout`，或在 `ensureWindowVisible` 开头加 `if (window.isDestroyed()) return` 兜底。
- **[medium/performance]** `461` **主进程里的递归同步删除会阻塞 UI，且路径不合法时静默跳过**

两个问题：
1. `fs.rmSync(target, { recursive: true, force: true })` 在 Electron 主进程（与所有窗口的 IPC/事件循环同线程）执行，回收站里可能是整本 PDF/图片资源目录，删除耗时可达秒级，会表现为启动 10 秒后一次明显的界面卡顿。建议换成 `fs.promises.rm(..., { force: true })` 顺序 `await`，或放进循环内 `void` 异步执行。
2. `if (target.startsWith(...))` 没有 `else` 分支，路径越界（比如数据库里残留了旧的相对路径）时条目会被 `pruneBookTrash()` 认领但实际没删，且无任何日志，后续排查很难定位“为什么回收站清不掉”。建议补一条 `logWarn('startup', '跳过非法回收站路径', { relative })`。
- **[low/maintainability]** `35` **协议前缀与 CLI 参数前缀字符串重复硬编码**

`'thinread://'` 在本文件出现 3 次（模块顶部、`second-instance`），而协议本身的定义其实已经在 `shared/deep-link.ts` 里（`url.protocol !== 'thinread:'`）。协议名一旦调整，很容易漏改其中一处导致静默失效。同理，`'--data-dir='.length`、`'--exec-file='.length`、`'--write-sample='.length` 这类“字面量 + .length”也各写了两遍。

建议：在 `shared/deep-link.ts` 导出 `export const PROTOCOL_PREFIX = 'thinread://'` 复用；本文件加一个小工具函数：

```ts
const argValue = (prefix: string) => process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length) ?? null
```
- **[low/bug]** `106` **`queueCapture` 会覆盖早期请求，且窗口重建后不再有消费点**

`pendingCapture` 是单值变量：启动阶段或 `mainWindow === null`（macOS 关闭所有窗口后）时连续收到多个收录链接，只有最后一个会被保留，前面的静默丢失。更关键的是 `pendingCapture` 只在 `app.whenReady()` 流程里消费一次，之后如果窗口被关闭、再由 `activate → createWindow()` 重建，此时新入队的 capture 只会在下一次 `queueCapture` 走 `app.isReady() && mainWindow` 分支时被覆盖，永远送不出去。

建议改成队列 `const pendingCaptures: CaptureLinkTarget[] = []`，并在 `createWindow()` 完成后统一 flush（或在 `window.webContents.on('did-finish-load')` 里补一次投递）。

### `electron/note-export.ts`（5 条）

- **[medium/bug]** `80` **导出的笔记文件可能被 index.md 覆盖(数据丢失)**

去重集合 `used` 只登记了笔记文件名,没有为最后生成的 `index.md` 预留位置。文件名由 `[bookTitle, chapterTitle, title].join(' - ')` 派生,而这些都是导入数据(EPUB/Readwise/Kindle 剪藏)可控内容:只要某条笔记拼出来的 `base` 恰好是 `index`(例如网页导入的书名/标题就叫 "index"),就会先写出笔记 `index.md`,循环结束后又被第 113 行的 `fs.writeFileSync(path.join(root, 'index.md'), index)` 静默覆盖,该笔记正文丢失且无任何提示。macOS 默认 APFS 大小写不敏感,`Index.md` 同样会撞上。

建议:初始化后立刻把索引文件名占用掉,例如 `used.add('index.md')`(或写文件前用 `fs.existsSync`/大小写归一化 key 校验冲突)。
- **[medium/performance]** `99` **主进程同步循环写文件:长时间阻塞 + 失败后残留半截导出目录**

这里在 Electron 主进程里用同步 SQLite 查询 + 逐条 `fs.writeFileSync` 循环导出全部笔记。笔记量大时(全库导出可能上千条)会长时间阻塞主进程事件循环,期间所有窗口渲染、IPC 调用与其它 handler 全部卡死。同时循环内没有任何 try/catch:一旦遇到 `EACCES`/`ENOSPC`/文件名含 NUL 字符等情况抛错,异常直接冒泡给 IPC(渲染层只会收到一个 rejected promise),而已写入 `root` 目录的部分文件被留在磁盘上,既不完整也无从得知导出了几条。

建议:①改用 `fs.promises` + 分批 `await`(或每 N 条让出事件循环),避免主进程卡死;②整体 try/catch,失败时清理已创建的目录或至少在返回值/错误信息里带上"已导出 X 条";③`sanitizeFileName` 里补充剔除 `\u0000-\u001f` 控制字符,避免非法文件名导致写入抛错。
- **[medium/bug]** `109` **Markdown 链接目标中的括号未转义,index 链接会失效**

`encodeURIComponent` 不会编码 `(`、`)`(保留字符),而 `sanitizeFileName` 也不剥离圆括号,再加上重名去重时必然追加 ` (2)`、` (3)` 这类后缀,最终会生成形如 `- [标题](书 - 标题 (2).md)` 的行。按 CommonMark,链接目标的 `)` 会被当作第一个右括号提前闭合,导致链接指向 `书 - 标题 (2` 这种不存在的路径,Obsidian/Notion 导入时链接断裂。

建议用尖括号包裹链接目标(文件名中的 `<`/`>` 已在 `sanitizeFileName` 中被清除,安全),或显式转义括号:`` `- [...](<${item.file}>)` ``。另外 `item.title` 只转义了方括号,标题里的换行/反斜杠仍会破坏列表结构,可一并做 `replace(/\s+/g,' ')` 归一化。
- **[low/bug]** `14` **按 UTF-16 单元截断会切开代理对,且未处理首尾点/保留名**

`.slice(0, 90)` 以 UTF-16 code unit 计数,如果第 90 位正好落在 emoji 等增补平面字符的高位代理上,会得到孤立代理项,写盘时变成 `U+FFFD`,文件名出现乱码。此外清理后的名字可能以 `.` 或空格结尾(Windows 非法,跨平台导入时会踩坑),也未过滤 `CON`/`PRN`/`AUX` 等保留名。

建议用码点安全截断并去掉尾部点/空格:
```ts
    .trim()
    .replace(/[. ]+$/, '')
  const trimmed = Array.from(cleaned).slice(0, 90).join('')
```
- **[low/bug]** `78` **同名导出目录会在同一秒内被静默复用并覆盖旧导出**

目录名只精确到秒(`stamp()`),且 `fs.mkdirSync(root, { recursive: true })` 在目录已存在时不会报错。若用户连续点击两次导出、或脚本化导出落在同一秒,`root` 会复用同一目录,而 `used` 去重集合是从零开始的,新一批笔记文件可能与上一批同名并直接覆盖,旧数据丢失;最终返回的 `count` 也会与实际目录内容不一致。

建议:`mkdirSync` 前先 `fs.existsSync(root)`,存在时追加 `-2`、`-3` 计数器(或使用毫秒级/随机后缀)再创建。

### `electron/opds.ts`（9 条）

- **[high/security]** `92` 凭证转发风险：`importOpdsBook` 只拿到条目自身的 `entry.url`，无法判断它是否仍属于原 OPDS 站点。而 OPDS 目录里的 acquisition 链接经常指向第三方镜像/CDN（open-access 书目尤其常见），这里会把主进程保存的 Basic 用户名口令原样发给任意主机，等于把账号凭证泄露给陌生域。另外 `entry.url` 由渲染进程传入，属于 IPC 边界之外不可信输入，配合 `assertHttp` 允许 http/内网地址，还可被用作内网探测代理（SSRF）。建议：①把条目来源（feed origin）随 `OpdsEntry` 一起返回或作为参数传入，只在 `url.origin === feedOrigin` 时附加 Authorization；②显式拒绝/单独确认指向私有网段与 localhost 的下载（除非用户明确配置了本地服务）。
- **[high/performance]** `96` 大小限制形同虚设，存在主进程 OOM 崩溃风险：`content-length` 是服务端自报的，缺失、为 0 或非数字（`Number('abc')` → NaN，比较恒为 false）时前置检查会被静默跳过；`arrayBuffer()` 会把整个响应体一次性读进内存，之后才判断 `byteLength`，恶意/异常服务端可以远超 250MB。应在读取阶段就限流：使用 `response.body` 逐块累加，超过 `MAX_BYTES` 立即取消并报错。另外错误文案里的 “250MB” 与 `MAX_BYTES` 常量重复硬编码，改常量就会出现不一致，建议由常量派生文案。
- **[medium/security]** `30` Base64 不是加密：`assertHttp` 同时放行 `http:`，此时 OPDS 账号口令会在链路上明文可见（中间人可直接还原）。建议仅在 `https:` 或明确的 localhost 场景附加 Basic 头，其余情况抛出中文提示引导用户改用 https 地址；同时可把该函数返回的头在日志中脱敏，避免误打日志。
- **[medium/bug]** `56` `new URL()` 对畸形 href 会抛 TypeError（例如 `href="urn:uuid:xxx"`、`">"`、含空格/控制字符的相对路径），而此处位于 `$('entry').each()` 回调内且未捕获——单个脏条目会让整页目录读取整体失败，用户只看到一条技术异常。建议抽一个 `safeResolve(base, href): string | null`（try/catch 返回 null），解析失败就跳过该条目，同时也能复用于下面的 `next` 与 `searchTemplate`。
- **[medium/bug]** `84` 与条目 href 同样的问题：`next` 链接由服务端给出，一旦出现非标准 scheme 或畸形相对路径，`new URL()` 抛出会让已经解析成功的 entries 全部丢失（翻页直接报错）。建议同样走 try/catch 的安全解析，失败时返回 null（视为没有下一页）。
- **[medium/bug]** `98` 两处相关问题：
1) `url.pathname` 永不含查询串，正则里的 `\?` 分支是死代码；真正常见的 `.../download?file=book.pdf`、`/get?id=123` 这类 URL 会被误判为 `.epub`，PDF 交给 EPUB 解析器后报错信息完全对不上，建议把 `url.search` 一并参与判断，或在无法判定时回退使用 `entry.format`（目录阶段已经识别过一次格式，属于重复实现，可提取公共函数）。
2) 完全没有校验响应是不是电子书：登录页/错误页/CAPTCHA 返回 200 + `text/html` 时，也会被写成 `.epub` 送进 `importBookFile`，最终抛出难以理解的解析异常。建议对 `content-type` 做白名单（epub/pdf MIME），不在名单内时给出“返回内容不是可导入的电子书”这类明确中文提示。
- **[low/other]** `38` 错误处理不完整：`fetch` 的 DNS 失败/TLS 失败/超时（AbortError）会带着英文技术信息直接抛到渲染进程，与文件里其余中文提示风格不一致，用户无法判断是地址错了还是网络断了。建议把首次请求包在 try/catch 中，区分 `TimeoutError`/`AbortError`、网络错误与 HTTP 状态分别给出中文提示。另外 30_000 / 15_000 / 120_000 三个超时是业务相关魔法数，建议提为具名常量（如 `LIST_TIMEOUT_MS`、`SEARCH_TIMEOUT_MS`、`DOWNLOAD_TIMEOUT_MS`）统一管理。
- **[low/bug]** `41` 目录响应没有任何大小与类型约束：超大响应会全量读入字符串再交给 cheerio（主进程内存/解析耗时），而服务端返回 `text/html` 登录页时会被当作 XML 静默解析成“空目录”，用户看到的是“没有书”而不是“需要登录/地址不对”。建议限制读取字节数，并在 content-type 明显不是 XML/OPDS 时抛出可理解的中文提示。
- **[low/maintainability]** `45` `MAX_ENTRIES` 的截断语义与实现不符：`return` 只是跳过当前元素，不会终止 `$.each` 的遍历（cheerio 的 each 不保证 jQuery 式的 `return false` 中断），数千条目的目录页仍会完整走一遍循环。建议改用 `for (const element of links/nodes)` 形式并在达到上限时 `break`，逻辑更直白也避免依赖 each 的中断行为。

### `electron/parsers/docling.ts`（9 条）

- **[medium/performance]** `93` `stdout` 与 `lineBuffer` 无上限累积：一次深度解析最长 30 分钟，大 PDF 时 docling/torch 会往 stdout 打大量日志，Electron 主进程可能被撑出几百 MB 内存；另外若输出行缺少结尾换行，`lineBuffer` 会一直增长且最后一行永远不会被 `onLine` 消费（进度事件丢失）。建议对 stdout 做上限截断（例如只保留尾部若干 KB）并限制单行长度。
- **[medium/bug]** `109` 超时分支只发送了默认信号（SIGTERM），没有像 `onAbort` 那样做 SIGKILL 兜底。Docling 之所以会走到超时，往往正是主进程卡死/忽略 SIGTERM 的场景，此时 `finish(-1)` 已经把 Promise 结算，但子进程（以及它 fork 的 worker）会继续在后台占用 CPU/内存甚至显存，且无人再管理它；同时它还可能继续往马上要被 `fsp.rm` 删除的 `tempDir` 里写文件。建议与取消路径保持一致，做 SIGTERM → 延时 SIGKILL 的升级，并把该 kill 定时器在 `finish` 里 clearTimeout 以免句柄泄漏。
- **[medium/bug]** `159` `statusCache` 会把“检测失败”结果也永久缓存：用户首次打开导入框时若尚未安装 Docling（或 Python 探测因 20s 超时/机器休眠而偶发失败），该 Promise 会带着 `available: false` 一直被复用，之后即使装好 docling，`docling:status` 仍返回不可用，除非重启应用。建议只缓存成功结果（或给失败结果加短 TTL），并配合下面那个刷新入口使用。
- **[medium/security]** `182` 硬编码第三方镜像域名：这里把模型下载地址静默切到 hf-mirror.com（非官方源），既没有校验/开关，也无法在设置里调整，属于供应链信任风险；同时该 URL 属于业务配置常量，不应散落在函数体内。建议提取为顶部常量并通过 settings/环境变量可覆盖，同时向用户明示下载源。另：`{ ...process.env }` 会把主进程完整环境（可能含第三方 API Key）透传给外部 Python 脚本，建议改为 PATH/HOME/HF_* 等白名单。
- **[low/performance]** `106` 同上，stderr 也无上限累积，而调用方只用到 `slice(-1200)`。Python traceback + 进度噪声在失败场景可能达数 MB，建议只保留尾部固定窗口。
- **[low/maintainability]** `167` `clearDoclingStatusCache()` 在整个仓库中没有任何调用方（已全仓检索确认），属于死代码；而它恰好是修复上面“失败结果被永久缓存”问题的唯一手段。建议要么在 IPC 中暴露一个“重新检测 Docling”的入口并在安装向导完成后调用，要么删除该导出，避免留下无效 API。
- **[low/security]** `218` `scripts/docling-parse.py` 里 `--title/--author` 的默认值就是空串，而这里无条件把 `?? ''` 传下去：当元数据缺失时，空串会覆盖脚本自身从 PDF 元数据中提取标题的能力（传参值若以 `-` 开头，argparse 还会把它当作新的选项，导致解析失败或注入 `--pages` 等非预期参数）。建议仅在非空时追加参数，并用 `--title=<value>` 形式规避选项歧义。
- **[low/bug]** `229` 子进程输出属于不可信输入，这里用 `as DoclingProgress['phase']` 绕过类型检查，任何字符串都会被当作合法阶段透传到 renderer（progress 直接参与 UI 渲染/文案映射），出现未知 phase 时前端会静默失效。建议用白名单校验后再上报。
- **[low/bug]** `247` 退出码为 0 但 `result.json` 缺失、为空或不是合法 JSON 时（磁盘满、脚本被外部中断、输出被截断），这里会直接抛出 `ENOENT`/`SyntaxError` 等原始英文错误，经 IPC 透传到导入界面，用户无法理解。建议包一层 try/catch 转成中文提示，并对 `chapters` 之外的字段做存在性检查。

### `electron/parsers/document.ts`（6 条）

- **[medium/performance]** `13` `decodeXml` 每调用一次就要完整实例化并运行一遍 cheerio 解析器。而 `parseDocx` 对**每个 `<w:t>` run** 都会调用它（一本 500 页的书通常有几万甚至十几万个 run），`coreField` 也会各调一次。这些函数在 Electron 主进程里被 `import.ts` 同步调用，因此整个解析过程会长时间阻塞主进程事件循环，表现为窗口卡顿/无响应，同时产生大量临时 DOM 对象给 GC 压力。XML 文本节点的转义集合是封闭且极小的（&amp; &lt; &gt; &quot; &apos; 以及数字实体），完全可以用一次正则替换完成解码，无需用 HTML 解析器。另外 `coreField` 每次调用都重新编译 RegExp，建议提到模块级常量。
- **[medium/bug]** `23` `/heading|title|标题|题目/i` 没有词边界，会误命中 Word 内置的 `Subtitle` 样式和中文 `副标题`，以及 `TOCTitle`、`Title Page` 等非章标题样式。被误判后 `parseDocx` 会加上 `## `，而 `splitTextIntoChapters` 的 `HEADING_PATTERN` 对 `#{1,4}\s+.+` 一律视为标题，于是书名页的副标题、题记等会被切成独立“章节”，导致章节数虚高、正文被碎片化（属于导入数据质量问题）。同时建议按 `Heading1`~`Heading6` 的真实层级映射成对应数量的 `#`，而不是一律 `##`，否则 `chaptersFromHtml`/`HEADING_PATTERN` 无法区分卷、章、节。补充：正文里的目录（TOC 域 `w:fldSimple`/`instrText TOC`）会以普通段落形式残留成正文，最好一并跳过。
- **[medium/security]** `29` `unzipSync` 会把整个 .docx 一次性全量解压进内存，包括 `word/media/` 下的全部图片，而这里实际只需要 `word/document.xml` 和 `docProps/core.xml` 两个条目。后果有两个：1) 大文件（含高清图的 docx 常常上百 MB）会成倍放大内存占用；2) 遇到恶意构造的 zip bomb（压缩比极高）时会在主进程直接 OOM 崩溃，没有任何上限保护。另外 fflate 抛出的错误是英文底层信息（如 "unexpected signature"、"invalid stored block lengths"），会原样透到用户界面，与文件内其它“中文可读提示”的风格不一致。建议先枚举条目、对解压后体积设上限并只读取所需文件，同时用 try/catch 包成中文错误。
- **[medium/bug]** `40` 段落文本只抽取 `<w:t>`，段落内的 `<w:tab/>`、`<w:br/>`、`<w:noBreakHyphen/>`、`<w:softHyphen/>` 全部被丢弃。由于同一个段落内的多个 run 是直接 `join('')` 拼接的，原本靠制表符/软换行分隔的内容会被粘成一串（例如诗歌、韵文、带制表位的姓名/表格类文本），属于导入正文的静默篡改，后续改写和概念卡片都会基于错误文本。建议在 matchAll 之前先在段落片段上做替换归一化。
- **[low/maintainability]** `41` 下一行的正则里是**字面量不间断空格 U+00A0**（肉眼与普通空格完全无法区分）。这类不可见字符一旦被 IDE 的“去除行尾/多余空白”或格式化工具处理，就会被静默替换成普通空格，使这段代码变成 `.replace(/ /g, ' ')` 的空操作，进而把 NBSP 原样带进正文/检索索引。建议改为显式转义 `\u00A0`（以及 `\u2007`、`\u202F` 等常见空格变体）。
- **[low/maintainability]** `81` 此行结尾的 `replace(/^﻿/, '')` 中是**字面量 BOM（U+FEFF）**，同样属于不可见字符，建议写成 `/^\uFEFF/` 以免被编辑器静默破坏。另外这里的“正文太短”最小长度阈值（20）是魔法数字，且 `parseDocx` 只做了 `if (!body)` 的判空、没有对应校验，`parseHtmlDocument` 也没有，导致极短的垃圾文件在 DOCX/HTML 路径可以被导入成空壳书籍；三个函数中 `sourceName.replace(/\.xxx$/i, '')` 也各自重复。建议抽出统一的常量（如 `MIN_CONTENT_LENGTH`）与 `stripExtension(sourceName, ext)` 辅助函数。

### `electron/parsers/epub.ts`（13 条）

- **[high/bug]** `62` `decodeURIComponent` 对畸形百分号编码（如 `images/100%.png`、`%zz`、结尾单个 `%`）会抛 `URIError: URI malformed`。`resolveHref` 在解析 OPF manifest 和正文图片时都被调用，且这些调用点不在 `try` 块内，导致一个坏 href 就让整个导入流程以原始 URIError 崩溃，用户看不到可理解的错误信息。EPUB 是外部输入，必须容错。
- **[medium/performance]** `16` 常量名 `MAX_CHAPTERS` 与实际语义不符：它限制的是 spine 文档（HTML 文件）数量，而单个文档在 `buildDrafts` 里可能拆出多章，`chapters` 数组本身没有任何上限。对一本异常/超大 EPUB，章节数与总文本量可以无界增长，最终一次性写进 SQLite（`insertBook`），存在内存打满与写库失败/超大事务的风险。建议重命名为 `MAX_DOCUMENTS` 并另设 `MAX_CHAPTERS` 上限，超限给出明确提示。
- **[medium/performance]** `340` `unzipSync` 会一次性把整个压缩包（上限 320MB 解压后体积）在 Electron 主进程同步解出来，后面还有逐文档的 `cheerio.load` + 多轮 DOM 重写 + base64 内联图片，全部是同步 CPU/内存操作。导入大文件期间主进程事件循环被完全阻塞，所有 IPC、窗口事件、超时看门狗都会卡住（macOS 上表现为应用无响应）。建议放到 `worker_threads` / `utilityProcess` 中执行，并通过进度事件回传。
- **[medium/bug]** `429` 这里把 spine 引用的 manifest item 一律当正文文档解析，存在两个问题：1) 没有按 manifest 的 `media-type` 过滤，异常的 EPUB 会把图片/字体/`text/css` 条目挂在 spine 上，`decode(bytes)` 得到二进制乱码后再经 `htmlToText`，很容易超过 30 字符阈值而被当成一章写入数据库；2) 没有跳过 `itemref[linear="no"]`（EPUB 规范用它表示非正文内容，如页封面、备注），这些文档也会变成章节。建议在收集 manifest 时记录 media-type，并在此处只保留 `xhtml`/`html` 类型。
- **[medium/bug]** `434` 回退分支有两个缺陷：1) 没有数量上限，绕过了 `MAX_CHAPTERS`，异常/构造的 EPUB 里若有上千个 html 条目会全部解析（主进程内存与 CPU 风险）；2) `Object.keys(files)` 是 zip 条目顺序，完全丢失阅读顺序，导出的章节会乱序；另外还会把 `META-INF` 下的文档、封面 xhtml 等一并纳入。建议过滤 `META-INF/`，按文件名/OPF 顺序排序，并 `.slice(0, MAX_...)`。
- **[low/maintainability]** `50` 把 DOM 节点整体声明为 `any`，会使 `tagNameOf/isElement/hasNonWhitespaceText` 等类型守卫失去检查意义（拼错 `node.data`、`node.parent` 等属性不会被发现）。按 checklist 要求，使用 `any` 必须给出理由注释；更推荐 `type DomNode = ChildNode | AnyNode`（cheerio 导出的 domhandler 类型）或至少 `unknown` + 守卫。
- **[low/bug]** `52` 解码写死 UTF-8 且未开启 `fatal`：非 UTF-8（GBK/GB18030/Shift-JIS）的 EPUB 中文正文会静默变成大量 U+FFFD，章节切分与正则匹配随之全部失效，用户只看到乱码而没有报错。对中文阅读产品这是常见场景，建议读取 XML 声明 `<?xml ... encoding="...">` 或 `<meta http-equiv="Content-Type" content="...charset=...">` 后再选择编码，并在解码失败时给出明确提示。
- **[low/style]** `215` 三元表达式嵌套（checklist 明确禁止），且 `chapterMatch` 与 `classMatch` 兜底分支都映射到 `h2`，可读性差。建议抽成一个小函数或用显式 if/else。
- **[low/test]** `222` `HeadingInfo.level` 只被赋值（`Number(tagNameOf(element).slice(1))`），全文件从未读取，属于死字段；而章节切分实际只依赖 `CHAPTER_PATTERN` 文本匹配，标题层级信息被丢弃了。建议要么删除该字段，要么在 `boundaryNodes`/`buildDrafts` 中用 level 区分卷/章/节，减少误切分。
- **[low/bug]** `351` 体积超限的判定被放在 `try` 块内，抛出的自定义错误立刻被下面的 `catch` 捕获并重新包装，最终用户看到的是「无法解压 EPUB：EPUB 解压后体积过大，暂不支持导入。」——语义重复且误导（文件其实能解压，只是太大）。另外 `catch` 也吞掉了 `decode`/cheerio 之外的真实异常类型。建议把 `oversized` 检查移到 `try` 之外，或引入可识别的错误类型避免二次包装。
- **[low/bug]** `357` 仅凭存在 `META-INF/encryption.xml` 就判定为 DRM 并拒绝导入，会误伤大量无 DRM 的书籍：EPUB 的字体混淆（IDPF font obfuscation，Algorithm 为 `http://www.idpf.org/2016/01/encryption`）同样会写入 encryption.xml，这类书完全可以正常阅读。建议解析该文件，只有出现非 IDPF 的加密算法或存在 `<drm:enc>`/`license` 节点时才报错。
- **[low/style]** `437` 两处问题：1) `const chapters` 缩进为 0，与函数体不一致（看起来是编辑误改）；2) 下方循环里 `const title = draftTitle || fallback` 遮蔽了外层的书名 `title`，而函数末尾 `return { title: title || ... }` 指的是外层书名，极易在读代码时误判。建议改内层变量为 `chapterTitle`。
- **[low/maintainability]** `458` 目录标题正则 `/^(目\s*录(页)?|contents|table of contents)/i` 在 `looksLikeTocDocument` 和这里被硬编码重复了三次（且 title/heading 两次 `find` 完全重复遍历）。建议提取为 `TOC_TITLE_PATTERN` 常量，并在构造目录草稿前把命中标题 `find` 一次复用。

### `electron/parsers/highlights.ts`（9 条）

- **[high/bug]** `107` `meta` 用 `lines.find(...)` 在整个块内查找，包含第 0 行标题行。而标题行恰好是书名+作者，很容易命中这些关键词：英文书名含 "Note"/"Notes"（如 *Notes from Underground*）、中文书名含「笔记」「标注」（如《曾国藩笔记》）、含 "page"/"位置" 等。一旦标题行被当成元信息行：
1. `isNote = /note|笔记/i.test(meta) && !/highlight|划线/i.test(meta)` 会变成 true，普通划线被写成 `text: ''` + `note: body`，用户的高亮在 SQLite 笔记管线里被错误归类（数据语义损坏，且下游按 note 展示/统计）；
2. `location` 从书名里正则抽取，得到空串或错误值；
3. `bodyStart` 基于 `lines.indexOf(meta)+1` 计算，若块内没有空行分隔（部分第三方导出格式如此），元信息行会被并入正文。
元信息行永远出现在标题行之后，查找应排除 `lines[0]` 并显式记录索引。
- **[medium/bug]** `42` `parseCsv` 只把 `\n` 当行分隔符，`\r` 仅通过 `field.replace(/\r$/, '')` 兼容 CRLF。两个后果：1) 经典 Mac / 部老导出工具只使用 `\r` 作为换行时，整份 CSV 会被当成一行，表头只识别到第一个列名，`parseReadwiseCsv` 直接返回 `[]`；2) 双引号字段内部的 `\r`（CRLF 多行备注）会原样保留在 `text`/`note` 里，写入 SQLite 后前端展示会出现 `\r` 控台字符。建议循环里把 `\r` 也视为行尾（`\r\n` 走同一分支），并对字段内残留的 `\r` 做统一换行归一化。
- **[medium/bug]** `142` 格式判定完全由文件名后缀/首行特征决定，且一旦选定解析器就不再回退：
- 用户把 Kindle 的 My Clippings.txt 改名成 `.csv`，或导出工具生成 `.csv` 后缀但内容仍是纯文本剪贴板时，走 `parseReadwiseCsv`，因 `highlightIndex < 0 || titleIndex < 0` 直接返回 `[]`；
- Readwise CSV 表头用了未被别名覆盖的名字（如 "Highlighted text (original)"、"Start Location"），同样静默返回 `[]`。
调用方 `importHighlightsFile` 只看到 `entries.length === 0` 就抛出“没有从文件里读出划线，支持 Readwise CSV 和 Kindle…”，用户会误以为文件为空/格式不支持，实际是解析器选择错误导致的导入失败。建议主解析结果为空时用另一种解析器再试一次，让失败更可诊断。
- **[medium/bug]** `147` 去重逻辑直接丢弃后来条目，会把后来条目上不同的元数据一起丢掉：CSV 里同一本书、同一段划线、同一 Location 但备注/标签/链接不同（Readwise 在网页端编辑备注后重新导出、或导出工具按行重复展开 tags）是很常见的场景。本文件自身的测试数据即为此例——第 4 行数据带有唯一备注「重复」，去重后被无声丢弃，属于用户笔记数据丢失。建议在丢弃前把 `note`/`tags`/`url` 合并进已保留的那条，同时 `location` 为空时（导出缺少该列）应把 note 也纳入 key，否则同书同文的短划线会被错误合并。
- **[low/maintainability]** `-` BOM 清理在三层重复出现：`parseHighlightsFile` 已 `clean = text.replace(/^﻿/, '')`，因此 `parseKindle` 开头与 `normalizeHeader` 里的同类替换在真实调用链上永远不会命中（私有函数也只被 `parseHighlightsFile` 调用），属于死代码；同时把不可见的 U+FEFF 字面量直接写进正则可读性极差，编辑器里几乎看不到，后续改动极易误删。建议抽一个 `stripBom()` 并在入口处只调用一次，正则写成 `/^\uFEFF/`。
- **[low/bug]** `112` 书名/作者拆分正则使用两个惰性分组，`(.*?)` 会从最左边第一个 `(` 开始尝试，再让第二个分组吞掉中间所有括号内容。当标题本身含括号时（Kindle 剪贴板里副标题很常见，如 `Sapiens (A Brief History of Humankind) (Yuval Noah Harari)`）解析结果为 title=`Sapiens`、author=`A Brief History of Humankind) (Yuval Noah Harari`，作者字段带脏数据，还会导致 `groupHighlights` 按错误的 author 分组、以及去重 key 失配。应改为贪婪匹配前缀 + 最后一组括号作为作者。
- **[low/maintainability]** `116` `bodyStart` 用三项 `Math.max` 组合两个互相独立的启发式（元信息行之后 / 首个空行之后），语义不清且有两个隐患：1) `lines.indexOf(meta)` 取的是首个相等行，若正文某行与元信息行文本相同（或按上一条问题 meta 命中标题行）会算错起点；2) `findIndex(line => line === '')` 在整个块内查找首个空行，如果空行出现在元信息行之前，元信息行会被并入正文。建议显式记录 `metaIndex`（见上文修复），只在其之后查找分隔空行，并对该启发式补一句注释说明 Kindle 块结构（标题 / 元信息 / 空行 / 正文）。
- **[low/performance]** `138` `parseHighlightsFile` / `groupHighlights` 是纯同步 CPU 操作，而它被主进程的 `importHighlightsFile` 直接调用（`electron/import.ts:401`）。Readwise 全量导出和包含大量划线的 My Clippings.txt 常见为几 MB 到十几 MB，逐字符扫描 + 多次全量 `split`/`replace`/正则回溯会长时间阻塞主进程事件循环，导致 IPC 心跳、窗口菜单和其他任务的导入进度回调全部卡住（macOS 上表现为应用无响应）。建议至少参加进度分片（setImmediate 分块）或移到 worker_threads 执行，并向渲染端回报进度。
- **[low/bug]** `148` 末尾这个 `return Boolean(entry.text || entry.note)` 实际上是不可达的无效判定：`parseReadwiseCsv` 已经 `if (!title || !highlight) continue`，`parseKindle` 已经 `if (!body) continue`，两个解析器不可能产出 text 和 note 同时为空的条目。更关键的是，这个校验发生在 `seen.add(key)` 之后——即使将来出现空条目，它已经污染了去重集合（空内容的 key 相同，会把后续一条“看起来重复”的有效条目误归为重复），存在误删用户划线的隐患。建议去掉这个冗余判定，或将其前置到 `seen.add` 之前。

### `electron/parsers/mobi.ts`（8 条）

- **[medium/other]** `91` 这里先 `fs.readFile` 把整个资源读进内存，再判断是否超过 `MAX_INLINE_IMAGE_BYTES`(2MB)。MOBI 里的图片资源长度由文件本身决定（不可信输入），构造一个几百 MB 的假图片记录就会造成内存尖峰；且 `budget` 的上限判断也是“先读后判”。建议先 `fs.stat` 校验 size，再用 `fs.open`/`createReadStream` 限量读取。
- **[medium/other]** `102` `$('img').slice(MAX_INLINE_IMAGES).remove()` 依赖“文档里 img 的数量和顺序没有变化”，但上面的循环会对前 30 个节点调用 `node.remove()`（外链、非法路径、超限、读取失败都会删掉）。删除 k 个节点后重新查询，原来索引 ≥30 的图片会整体前移 k 位，`slice(MAX_INLINE_IMAGES)` 就会漏掉最靠前的 k 张。这些漏网图片的 src 仍是 `images/xxx.jpg` 这类相对路径，而 `resourceDir` 在 `parseWith` 的 finally 里会被 `fs.rm` 删除，最终被 `sanitizeChapterHtml` 原样保留进 SQLite，渲染时就是坏图（同时把压缩包内部路径写进了用户数据）。建议在循环前把“超出限额的那部分”先固定成集合再删除。
- **[medium/other]** `158` MOBI/KF8 的 spine 允许同一条记录被多次引用（书头重定向、分卷重复引用等），这里按 spine 顺序逐条 `loadChapter`，没有按 `entry.id` 去重，会把同一章重复写进数据库，导致目录、进度与笔记定位（chapterId）出现重复章节。建议加一个 `seen` 集合跳过重复 id。
- **[medium/other]** `201` `finally` 里 `book?.destroy()` 没有兜底：`@lingo-reader/mobi-parser` 的 destroy 内部可能抛错（底层缓冲区已释放、KF8 记录异常等），一旦抛出后面的 `fs.rm` 就不会执行，`os.tmpdir()` 下的 `reading-notes-mobi-*` 目录会持续残留（里面是整本书解出的图片）。应把 destroy 包进 try/catch，确保清理一定执行。
- **[low/other]** `122` `chapterTitle` 会对同一份章节 HTML 再 `cheerio.load` 一次；而 `parseWith` 里已经有解析好的 `$chapter`，`sanitizeChapterHtml` 内部还会再解析两次（`convertAlignAttributes` + `normalizePreCode`）。整本书下来解析次数会翻倍，导入大 MOBI 时明显变慢。建议直接复用已解析对象取标题（图片内联不影响 h1~h3 文本）。
- **[low/other]** `172` 函数内散落着多个业务阈值（正文最小字数 20、标题长度上限 80/60、`parseMobi` 里的 `bestChars >= 1000`），与文件顶部的 `MAX_*` 常量风格不一致，后续调参要逐处搜索。建议统一提取为命名常量（如 `MIN_CHAPTER_CHARS`、`MIN_IMPORT_CHARS`、`MAX_HEADING_CHARS`）。
- **[low/other]** `186` 同样问题：`getCoverImage()` 返回的路径可能指向很大的文件（如误标成封面的 HTML/图片记录），这里先把整份内容读进内存后才和 `MAX_COVER_BYTES` 比较。建议先 `fs.stat` 预判大小再读取。
- **[low/other]** `213` `COVER_MIME` 同时被封面和正文章节图片两处复用（且 `inlineChapterImages` 又特例排除 `.svg`），命名与用途不匹配；`mobile` 这个变量名也容易误读为“移动端”，实际表示“非 KF8 的传统 MOBI 容器”。建议改为 `IMAGE_MIME` / `mobiNative`，并把 SVG 的处理策略在两处统一（SVG 可内嵌脚本，封面落盘为 cover.svg 后若被直接导航打开存在 XSS 风险）。

### `electron/parsers/pdf-chapters.ts`（8 条）

- **[high/other]** `41` 去重用的是原始 `entry.page`，但写回时用了 `Math.floor(entry.page)`。当 PDF 书签目标是浮点页码（pdfjs 的 dest 在某些带缩放/标签页的 PDF 中会得到 3.0 与 3 之外的近似值，或 3.4/3.7 这类值）时，两条记录会分别通过 `seenPages` 校验，随后同时被 floor 成同一页。后果在下一轮循环里体现：前一条 `end = starts[index+1].page - 1 < start.page`，被 `continue` 静默丢弃，整章结构丢失。应统一先 floor 再去重（校验也应基于 floor 后的值）。
- **[medium/other]** `49` 用魔法字符串 `'前言'` 同时充当“合成章节”的标记和展示标题，判定条件也不可靠：
1. 若原书书签本身就有一项标题为“前言”且恰好位于 index 0（`includeFrontMatter` 为 false 时同样会命中），会被错误地追加“（第 1–N 页）”后缀；
2. 若真实书签标题是“序言/导言”，这里仍固定写成“前言”，与书名不符；
3. 文案硬编码在逻辑层，无法国际化。
建议给 `starts` 增加显式标记字段（如 `synthetic: true`），标题文案抽成常量/参数。
- **[medium/other]** `61` 每个章节都对整个 `pages` 数组做一次 `filter`，复杂度是 O(章节数 × 页数)。PDF 书签动辄数百条、页数也常在数百到 `MAX_PDF_PAGES` 上限，导入大 PDF 时会退化成几十万次的线性扫描（且 `pdf-vision.ts` 里还会连续调用两次 `buildOutlineChapters`）。`pages` 本身按页码递增，建议先建 `Map<page, text>` 或按页码排序后用双指针/前缀拼接定位区间，避免重复全表扫描。
- **[medium/other]** `66` 当某一章正文长度不足 `minChars` 时直接 `continue`，但该页范围不会被并入相邻章节 —— 这些页面的文本将从整本书里彻底消失（用户看不到、也不会进入后续 AI 改写/索引）。在本地优先的阅读器里这属于静默的数据缺失，建议把过短的片段合并进上一章（或保留为空壳章节并标记），而不是丢弃。同时 `text.replace(/\s/g, '').length < minChars` 这段判断与 `buildPagedChapters` 中重复，可抽成 `isMeaningfulText(text, minChars)`。
- **[low/other]** `45` 这里按 `depth` 做二次排序是永远不会执行的死逻辑：上面的 `seenPages` 已保证每个页码只保留一条，`a.page - b.page` 不可能为 0。同时 `depth` 字段被一路携带进 `entries`，但后续既没有用于层级，也没有写进 `NewChapter`，属于未被读取的数据。建议要么删除 `depth` 相关分支，要么真正实现层级（例如子章节标题加缩进/前缀），并在注释中说明取舍。
- **[low/other]** `92` `heading` 又对 `head` 跑了一遍 `HEADING_PATTERN`，与上一行 `headingMatches` 完全重复，可以直接取 `headingMatches[0]`（非空已由长度判断保证）。另外 `12`（取页首行数）与 `repeatedLimit` 里的 `0.3` 都是影响识别效果的业务阈值，建议提为具名常量并补注释说明取值依据，便于后续调参。
- **[low/other]** `94` 句子结尾判定只覆盖了半角 `.` `!` `?` 与全角 `。`，中文书签/标题常见的全角 `！`、`？` 以及省略号 `…`/`...` 无法命中，导致整句被误识别为章节标题。另外 `120` 是业务相关的魔法阈值，建议提为具名常量（如 `MAX_HEADING_LENGTH`）。
- **[low/other]** `124` 分组按数组下标而非实际页码：调用方（如 `pdf-vision.ts` 的 `joinPages`）可能剔除空白页，此时 `pages` 稀疏，一个“章”会跨越远超 `size` 的物理页，标题 `第 X–Y 页` 也会误导用户。建议按页码区间分组（`endPage = first + size - 1`），或在文档注释中明确要求 `pages` 必须连续。

### `electron/parsers/pdf-cover.ts`（5 条）

- **[medium/security]** `36` 两处隐患：
1) 注入面：`sourcePath` 直接作为 swift 的位置参数，若路径以 `-` 开头（例如文件名 `-c`、`-o` 之类，导入路径来自用户选择/数据库记录）会被 swift 驱动当作编译选项解析，建议用 `--` 分隔或以 `path.resolve` 归一化后再传入，确保一定是绝对路径。
2) 进程树未清理：`swift xxx.swift` 会先编译再 fork 出真正的渲染进程，超时/取消时只 `child.kill('SIGKILL')` 杀的是驱动进程，实际渲染子进程可能存活并继续写 `target`；而本函数 `finally` 已经先 `fs.rm(target)`，随后被删的文件会被孤儿进程重新创建，造成临时文件泄漏（每次失败都留下最多几十 MB 的 PNG）和残留进程。建议 `detached: true` 并在超时时 `process.kill(-child.pid, 'SIGKILL')` 杀整个进程组。
- **[medium/performance]** `48` 先把整个文件读进内存再判断大小，等于 `MAX_COVER_BYTES` 只是「事后校验」：如果 swift 脚本异常产出了超大文件（或临时路径被指向大文件），这里会无上限地占用主进程内存。建议先 `fs.stat(target)` 判断 `isFile()` 与 `size`，再 `readFile`。另外上方 `fs.access(sourcePath)` 也没确认是普通文件，目录同样能通过，可一并在此处用 stat 校验。
- **[low/maintainability]** `33` 临时文件名前缀 `reading-notes-pdf-cover-` 属于旧产品名残留（当前项目为 ThinRead / 页边），且该业务字符串直接硬编码。建议提取为常量并与项目命名保持一致，避免日志/临时目录中出现与产品无关的名称，也便于统一清理。
- **[low/bug]** `42` 被 SIGKILL 或信号终止时 `code` 为 `null`，此处会抛出 “PDF 封面进程退出（null）”，无法区分「超时」「被取消」「脚本崩溃」，排障时信息量很低。建议监听 `exit(code, signal)`，超时分支单独 reject 一个可辨识的 TimeoutError（或带 `timedOut` 标记的 Error），并把 `signal` 带进错误信息。
- **[low/maintainability]** `51` `catch { return null }` 把 swift 未安装、脚本缺失、渲染超时、文件损坏等所有失败都吞掉了，调用方（import.ts）完全无法区分「不支持」与「出错了」，用户看到文字封面也得不到任何提示，后续排查几乎无据可依。建议至少 `console.debug`/日志记录一次错误（含 sourcePath 与 error.message），保持返回 null 的降级行为不变。

### `electron/parsers/pdf-ocr.ts`（12 条）

- **[high/bug]** `187` reject 路径没有终止子进程：`finally` 里只清理了 timer/listener/readline，但没有 kill swift。当 `rangePages > MAX_OCR_PAGES` 主动 reject、`stdout` 解析异常或外部提前抛错时，swift 进程仍会继续跑完整本 OCR（最长可达 30 分钟），持续占用 CPU/内存/电量（本地优先应用的体验代价很大）。此外 reject 之后 `line` 监听器仍在继续 push pages 并调用 `onProgress`，导入流程已失败却还在上报进度。建议：在 finally 中兜底 kill，并在页数超限时立即 kill 后再 reject。
- **[medium/bug]** `42` 广告页过滤有误伤导致正文丢失的风险：`OCR_AD_TERMS` 里含“课程/学员/培训班/英语培训/外教/点击链接”这类在教材、教辅、通识书正文中极常见的词，只要一页命中 ≥3 个就整页判为噪声并永久丢弃，且丢弃量（`pages.length - usable.length`）不会反馈给用户；极端情况下会把一本正常教材的部分章节静默删掉（数据丢失，且已落盘的 source-ocr.txt 无法还原）。建议提高阈值并叠加页面长度/词密度约束（广告页通常很短），例如长正文页需要命中更多词才判噪声。
- **[medium/bug]** `73` `if (end < entry.page) continue` 会把整条书签直接丢弃。扫描书常见“父章节与第一个小节排在同一页”（如 `第1章 p.5` + `1.1 p.5`），排序后 `end = 5 - 1 = 4 < 5`，于是父章节整条消失，只留下小节；多层嵌套时同名页的中间层全部丢失，章节结构被静默破坏。建议 end 至少覆盖自己所在页（或对同页条目做合并），只保留“页码越界”这一种跳过条件。
- **[medium/security]** `120` 主进程缺少入参自校验（renderer 只是 UI 层校验，IPC 仍是可信边界）：1) `sourcePath` 直接作为 argv 传给 `swift`，若路径以 `-` 开头（相对路径/异常文件名）会被 swift 驱动当作命令行选项解析，建议先 `path.resolve` 规整为绝对路径；2) `startPage > endPage` 或 `startPage` 超出总页数时未校验，会让 meta 回传的 `rangePages` 变成 0 或负数，进而使进度与 `fullDocument` 判定异常。
- **[medium/bug]** `171` MAX_OCR_PAGES 完全依赖 Swift 侧生效，本侧没有兜底：如果脚本参数解析变更/忽略该参数（或 meta 未输出 `rangePages`），主进程会无上限地把逐页文本累积进 `pages`，最坏情况是几十 MB 级 OCR 文本 + 无限时长，属于成本/资源上限失控。建议在 push 前做本地硬上限并主动 kill + reject。
- **[medium/other]** `180` `child.on('error', reject)` 会把 Node 原始错误直接抛给 UI，例如 swift 未安装时的 `spawn swift ENOENT`，用户完全看不懂。按“异步错误需给出友好提示”的要求，建议包装成中文文案（提示安装 Xcode 命令行工具）。
- **[medium/performance]** `182` 超时被 SIGKILL 后走的是这里：`code === null`，用户看到的是“OCR 进程退出（null）：未知错误”，完全无法区分“30 分钟超时”和脚本真实崩溃，也就得不到“请缩小页码范围重试”的可行动指引。建议加一个 `let timedOut = false`（在 `setTimeout` 回调里置 true）并单独分支给出中文超时提示。
- **[low/other]** `159` `OutlineEntry.depth` 被完整解析并赋值，但全文件（含 `buildOutlineChapters`）从未读取它，属于死数据。更实质的影响是：书签层级信息被忽略，所有级别（章/节/小节）都扁平地变成独立章节，与上一条“同页丢弃”叠加后章节质量下降。建议按 depth 只保留顶层（或指定层级）条目，并补注释说明策略；若确定不使用则删除该字段。
- **[low/bug]** `172` `total: rangePages` 在 meta 缺失或 meta 未带 `rangePages`/`pages` 时会是 0（或起始页大于结束页时为负），渲染端进度条会出现 0/0 或负百分比。同时若 meta 行因解析失败被忽略，`rangeEnd` 仍为初始 0、`pageCount` 为 0，`fullDocument` 会被误判为 true。建议对 total 做下限保护。
- **[low/bug]** `173` 这个空 `catch` 会把 Swift 输出的错误 JSON（形如 `{"error": "..."}`）与真正的解析失败一起静默吞掉，最终只报“没有从扫描版 PDF 中识别出页面”，用户看不到根因，问题也难复现。建议对可解析但缺少 `page/text` 且带 `error`/`message` 字段的行做记录，在无页面时并入错误信息。
- **[low/maintainability]** `177` `stderr` 无上限累加：若脚本陷入错误输出循环（例如逐页打印警告），字符串会随运行时间无限增长，而这部分只有前 200 字符会用于错误信息。建议只保留有限窗口。
- **[low/maintainability]** `214` `title` 在内层循环中被 `const title` 遮蔽（shadow）外层用于书名回退的 `let title`。当前因块级作用恰好没有污染外层，但后续任何人把这段逻辑提到外层块、或改用 `title =` 赋值，就会静默覆盖书名，是典型的隐蔽 bug 温床。建议重命名为 `chunkTitle`。

### `electron/parsers/pdf-vision.ts`（10 条）

- **[high/bug]** `153` `runPool` 存在两个隐患：
1. 某个 worker 抛出（最典型的是 `ocrPage` 开头的 `options.signal?.throwIfAborted()`，即用户点「取消」）时，`Promise.all` 立即 reject，但 `runners` 里其余 worker 的 Promise 没有被任何 handler 接管；它们后续抛出的同一个 AbortError 会变成 **unhandledRejection**，在 Node 15+/Electron 主进程默认策略下可能直接让整个应用崩溃。
2. `Promise.all` reject 后，另一个 runner 仍在 `while (true)` 里继续领任务、继续调用视觉模型（只是结果被丢弃），既浪费 token 成本也无法真正取消。

建议：用 `Promise.allSettled`（或先给每个 runner 挂 `.catch`），并在循环内检查失败/abort 标志以尽快退出。
- **[high/bug]** `332` 这里把 `tracedGenerateText` 的所有异常（包括 401/429 配额耗尽、网络中断、以及 **abort 产生的 AbortError**）全部吞掉，只留下 `text = ''`：
- 用户取消时，本页被计入 `failed` 并继续走 `pageFallbackText`；如果取消恰好发生在最后一页，`throwIfAborted` 再也不会被调用，函数会**把一份不完整的解析结果当成功返回**给调用方写库，这与「取消」语义相悖，容易造成半成品数据。
- 真实 API 故障也被静默降级成文字层，日志里毫无线索，最终只会抛出笼统的「视觉解析没有返回可用内容」，无法区分是模型不支持、Key 无效还是超时。

建议：先判断 `options.signal?.aborted` 并向上抛出；其余错误记录一条 `console.warn`（含 status/message 摘要）后再降级。
- **[medium/bug]** `53` `@napi-rs/canvas` 是 ESM/CJS 混合包，不同打包配置下具名导出可能拿不到，此时 `createCanvas` 为 `undefined`，后面 `createCanvas(...)` 抛 TypeError 又被循环内的 `catch {}` 静默吞掉，表现为「所有页都渲染失败 → PDF 页面渲染失败」这条极具误导性的错误。另外类型里声明了 `default?: { createCanvas: unknown }` 却从未使用，属于死代码——看起来本意就是做 interop 兜底但没实现。

建议：显式校验并在缺失时抛出可读错误；同时把空 `catch {}` 改为带日志的 catch。
- **[medium/performance]** `250` 在 Electron **主进程**里使用了同步文件 IO：`fs.mkdtempSync`（此处 `await` 一个同步返回值也是多余写法）、`fs.mkdirSync`，以及下面每页一次的 `fs.readFileSync` / `fs.writeFileSync`。整本导入时这些同步调用会反复阻塞事件循环，期间 IPC、窗口事件与其它任务的 abort 都会被卡住。

另外 `vision-pdf-cache` 只写不删，也没有容量/TTL 上限：每页一个 `.md`，会随导入量无限增长，并把用户书籍内容长期驻留在磁盘上。建议全部改用 `fsp.*`，并加一个上限（LRU 或按时间清理）。
- **[medium/bug]** `257` 只有当 `renderPdfPages` **完全没渲染出任何页**时才回退到 pdfjs 栅格化。macOS 上 Swift 子进程被超时 kill 或只渲染成功一部分时，本批剩余页面（最多 120 页）明明可以用 canvas 补齐，却直接算作 `renderMissed` 退回文字层，对扫描版 PDF 等于静默丢内容。

建议：回退时只补齐缺失页，例如
`const missing = batch.filter((p) => !rendered.includes(p)); if (missing.length) rendered = [...rendered, ...(await renderPdfPagesWithCanvas(doc, imageDir, missing, options.signal))]`（注意 canvas 分支里会先清空 imageDir，需调整清理策略）。
- **[medium/bug]** `331` 缓存写入有两个问题：
1. `fs.writeFileSync` 非原子写，进程中途被杀/磁盘写满会留下截断文件，之后读缓存 `cached` 非空即被当作有效结果，**永久返回半截内容且无法自愈**。建议写临时文件后 `fsp.rename`。
2. cacheKey 只包含 model / previous 尾部 / 图片，不包含提示词版本（`pdf-vision-v1` vs `pdf-vision-format-v1`）或 `VISION_PROMPT` 指纹；将来调整提示词后，旧缓存会继续命中，导致行为与代码不一致且难以复现。建议把 `promptVersion` 拼进 hash。
- **[low/bug]** `114` 区间解析对越界的处理与单页不一致：单页 `500`（总页数 100）会抛「页码无效」，而区间 `10-500` 会被 `Math.min(total, ...)` 静默裁剪成 100，`1-0`/`0-5` 这类起始越界也靠 `Math.max(1, ...)` 兜掉。用户输入 `200-300` 时只会看到含义不明的「页码范围无效：200-300」。建议先校验 start/end 是否落在 `[1, total]`，再给出与单页一致的提示（含总页数）。
- **[low/maintainability]** `208` `blocks.slice(0, 400)` 与 `buildPagedChapters(..., 10)` 都是业务相关的魔法数，且 400 的截断是静默的：大部头书籍的「表格与公式索引」章节会被砍掉后半部分，用户与 `structured` 消费方都无从得知发生了丢数据。建议提取为具名常量（如 `MAX_STRUCTURED_BLOCKS`、`PAGED_CHAPTER_SIZE`），并在超限时追加一条截断提示。
- **[low/performance]** `346` 串行（maintainFormat）模式下 `loadBatchImages` 会一次性把整批 120 页的 base64 data URL 全部读进内存，随后要串行跑最多 120 次、单次超时 180s 的模型调用，也就是说这 60–100MB 的图片数据会长时间常驻主进程内存。建议把渲染/读取窗口缩小（例如每 20 页一组），或改成按页惰性读取（`readRenderedImages` 传单页）。
- **[low/bug]** `397` 当页码是离散选择（如 `pages = "1,50,200"`）时，这里仍写成 `第 1–200 页`，让用户误以为中间页都已解析，从而不再补导，属于内容丢失类误导。建议按连续区间压缩后列出（例如「第 1、50、200 页」或「1–3、50、200」）。

### `electron/parsers/pdf.ts`（8 条）

- **[high/performance]** `129` 这里把整本 PDF 所有“疑似图表页”的 JPEG 全部读成 base64 并内联进每章 `html`，没有任何数量/体积上限：`MAX_PDF_PAGES=800` 页的扫描类书籍可能产生数百张图片，`readRenderedImages` 会一次性把它们全放进内存 Map，再拼接成完整 HTML 字符串写入 SQLite（base64 还会膨胀约 33%），极易造成主进程内存峰值和数据库体积失控（也违背项目的成本/体积限制要求）。建议：1) 限制渲染页数上限与单图字节上限，超限跳过并记日志；2) 改为落盘引用（file:// 或自定义协议）而非 base64 内联；3) 边读边写，避免整本图片同时驻留内存。
- **[high/security]** `240` 这里对调用方传入的 `imageDir` 无条件执行递归删除（`fsp.rm(..., {recursive:true, force:true})`），存在误删用户数据的风险：本仓库当前调用方（`electron/import.ts`、`pdf-vision.ts`）传的是 `mkdtemp` 目录，但 `renderPdfPages` 是导出的公共 API，一旦未来某处传入书本资源目录/笔记目录，整个目录内容会被静默清空，属于数据丢失类缺陷。另外 `pdf-vision.ts` 是分批次循环调用本函数，每一批都会把上一批已渲染的 `page-*.jpg` 全部删掉，语义上也是“意外清空”。建议只删除本函数自己产生的文件（`page-*.jpg`），或校验 `imageDir` 必须位于 `os.tmpdir()` 之下再删除。
- **[high/bug]** `242` `stdout` 被设为 `pipe` 但从未消费。`scripts/pdf-render.swift` 每渲染一页都会 `print(file.path)`（见脚本第 55 行），批量渲染数百页时 stdout 会填满管道 64KB 缓冲区，子进程阻塞在写 stdout 上，直到 `setTimeout` 超时被 kill 并返回 `[]` —— 表现就是“图表渲染随机失败”。同时 `stderr` 无上限累加，极端情况下会撑大主进程内存。建议把 stdout 改为 `ignore`（或同样 drain），并对 stderr 做长度上限截断；`child.kill()` 只发 SIGTERM，建议超时后补一次 `child.kill('SIGKILL')` 以避免孤儿子进程继续写目录。
- **[medium/bug]** `94` 超过 `MAX_PDF_PAGES` 的页面被静默丢弃：`pages` 只到第 800 页，且 `pageCount` 也被截断传给 `buildOutlineChapters`，结果长文档后半部分章节完全消失，而用户看不到任何提示（只有“完全没有文字层”才抛错）。这类“导入后书变薄了”的静默数据缺失很难排查。建议在截断时给出可见信号：写入一条提示章节/日志，或让 `parsePdf` 返回 `truncatedAt` 供 IPC 层提示用户改用分页导入。
- **[medium/performance]** `99` `getOperatorList()` 会为每一页解析并缓存完整操作流，仅为统计 `constructPath`/图片绘制指令数量而整本调用（最多 800 页），内存与耗时开销远大于收益，且与 `getTextContent()` 串行 await 叠加会显著拉长导入时间。建议加一层廉价预筛（例如先用文本长度/页面尺寸判断，或仅对 `doc.numPages` 的前 N 页与含图片线索的页面取操作流），并在用完后释放页面引用。
- **[medium/bug]** `237` 参数语义冲突导致静默失败：`renderPdfPages` 的 `sourcePath` 必须是真实文件路径（有 `fs.existsSync` 校验），但 `parsePdf` 这里传入的是 `sourceName`——该参数同时被用于 `path.basename(sourceName, ...)` 生成标题。若调用方（如 `main.ts` 或以后新增的 IPC 入口）传的是展示名而非绝对路径，`fs.existsSync` 失败后直接 `return []`，图表功能悄无声息地不可用且无任何日志。建议为 `parsePdf` 增加显式的 `pdfPath` 选项，并在此处对 `sourcePath` 不存在的情况输出一条 warn 日志。
- **[low/maintainability]** `63` PDF.js 加载选项（`isEvalSupported/useSystemFonts/verbosity` 与 `new Uint8Array(buffer)`）在本文件的 `getPdfPageCount`、`parsePdf`、`readPdfOutlineFile` 中三处重复，且 `findRenderScript` 的路径候选逻辑与 `electron/parsers/pdf-ocr.ts`、`electron/parsers/docling.ts`、`electron/ai/lab.ts` 高度重复。这类复制最大的问题是安全/性能开关会漂移（例如某处漏掉 `isEvalSupported: false`）。建议抽取 `loadPdfDocument(buffer)` 与通用的 `findResourceScript(relativePath)` 复用。
- **[low/maintainability]** `293` `/\[第 \d+ 页\]/` 这个标记格式与 `electron/parsers/pdf-chapters.ts` 中拼接页面文本的模板字符串是隐式契约：一旦那边改成 `[第 3 页]` 以外的写法（例如去掉空格或换用其他括号），这里的 `split`/`match` 会全部落到“无标记”分支，图片静默不再生成，且不会有任何报错。建议把页面标记抽成共享常量或导出 `formatPageMarker()/PAGE_MARKER_RE`，两侧统一引用。

### `electron/parsers/text-book.ts`（8 条）

- **[high/bug]** `-` `Notes?`/`Index`/`书目`/`注释` 这类高频词加上后缀 `(?:$|[与和及、\s：:].*)`（其中含 `\s`、`：`），会把正文里的普通行首句子误判成“参考文献标题”，例如 `Note: 参见附录 B`、`Index of Subjects and Authors`、`注释：本节数据来源于…`。一旦命中，`splitTextIntoChapters`/`chaptersFromHtml` 在 `skipReferences=true` 时会把该位置直到下一个标题之间的所有内容整段丢弃，属于静默数据丢失，且导入后用户无从发现。建议：①对英文条目要求词边界与标题式大小写（后续单词首字母大写、行内不含句末标点）；②中文条目要求整行即标题（长度上限更严，如 ≤20）；③被跳过的内容长度/位置打一条 warn 日志便于回溯。
- **[medium/bug]** `69` 当已有 body 的原始长度 <20 时走这个分支，`body = []` 会把这一段正文直接丢弃（且只有 `chapters.length === 0` 时才有兜底恢复）。对诗集、短文、章末短段落或“标题后只有一两句引言”的排版，内容会被无声吞掉。建议：把短内容并入下一章（作为前导段落）或保留为独立短章，至少 `console.warn` 记录被丢弃的字符数与标题，避免用户数据不可逆丢失。
- **[medium/bug]** `129` 两处与注释/采集范围不一致：①注释写的是“按出现次数最多的最高标题层级切章”，但实现是“从 h1 起第一个出现 ≥2 次的层级”，并非按次数择优（例如 1 个 h1 + 30 个 h2 + 40 个 h3 时会在 h2 切，符合预期；但 2 个 h1（如书名 + 篇名）+ 30 个 h2 时会错误地在 h1 切，把整本切成两章）；②上面 `headingNodes` 采集了 h4，这里却只遍历 [1,2,3]，以 h4 为章标题的网页/打印版整本会退化成 1 章。建议把候选层级改为 [1,2,3,4]，并按“层级 × 次数”综合评分（如取次数最多且层级最高者），同时修正注释。
- **[medium/bug]** `146` `root` 是 Cheerio 包装对象（类数组），而 `node.parent` 是 domhandler 的原始节点，二者永远不相等，这个终止条件实际上从不生效：循环会一路走到 `#__reading-content` 包装层甚至文档根节点，把它们也加进 `containers`。当前逻辑因为遍历从 `root.contents()` 开始而侥幸没有出问题，但属于埋雷（后续若改成从 `$('body')` 或包装层开始遍历就会把整份文档当成一个容器）。建议用 `const rootEl = root.get(0)` 保存真实节点再比较 `parent !== rootEl`。
- **[low/maintainability]** `46` 魔法数散落且不一致：最短章节长度 20 在本文件出现 3 次（这里、`chaptersFromHtml` 的 `section.text.trim().length >= 20`、兜底的 `text.trim().length >= 20`），标题长度上限在 `isHeading` 是 90、在 `chaptersFromHtml` 是 120。建议提取 `MIN_CHAPTER_LENGTH`、`MAX_HEADING_LENGTH` 常量并统一使用，否则两个解析器的切章阈值会随改动漂移。
- **[low/maintainability]** `88` 大量 `as never` / `as unknown` / `as { tagName?: string }` 断言绕过了类型检查（`nodes: unknown[]`、`containers: Set<unknown>`、`node: unknown`），一旦 cheerio 升级或传入字符串就会在运行时才炸。cheerio 1.x 已导出节点类型，建议 `import type { AnyNode, Element, Document } from 'domhandler'`（或 cheerio 再导出的等价类型）并把签名改为 `sectionHtml($: CheerioAPI, nodes: AnyNode[])`、`walk(node: AnyNode)`，即可去掉所有 `as never`。
- **[low/security]** `113` 用固定 id 包裹再选择，若导入的网页/EPUB 正文本身含 `id="__reading-content"` 的元素，`$('#__reading-content')` 会匹配到多个节点：`root.contents()` 混入外部容器子节点、`root.html()` 把两段拼接，导致章节切分错乱甚至串书。建议保留创建元素的引用而不是靠 id 选择，例如 `const $wrap = $('<div></div>').html(html); const root = $wrap.first()`（或生成一次性唯一 id / 直接对 `$('body')` 操作）。
- **[low/performance]** `211` 兜底分支对整本书调用了两次 `root.html()`（两次完整序列化，大文件开销明显）；另外 `flush()` 里 `/\/img\b/i.test(section.html)` 是在 `sanitizeChapterHtml` 之后做的，若清洗策略变化（如去掉外链 img）会让“纯图章节”被误判为空而丢弃。建议缓存 `const raw = root.html() ?? ''` 复用，并把 `hasImage` 判定改为基于清洗前的节点集合（如 `nodes.some(...)`）。

### `electron/parsers/url.ts`（9 条）

- **[critical/security]** `112` SSRF 防护不完整（可被绕过）：
1. `redirect: 'follow'` 由网络层自动跟随重定向，而这里完全没有校验最终地址（`response.url`）。恶意公网页面只要 302 到 `http://127.0.0.1:…`、`http://169.254.169.254/…` 即可让主进程代为访问内网/云元数据，并把响应正文回显给用户，属典型 SSRF。建议 `redirect: 'manual'` + 逐跳校验 Location（限 3~5 跳）。
2. `AbortSignal.timeout(TIMEOUT_MS)` 不覆盖响应体读取，超大响应会在 `response.text()` 处全量入内存（见另一条建议）。
- **[high/security]** `-` 正文清洗只删标签、不清属性，存在存储型 XSS：抓取到的网页正文（`contentHtml`）会入库并在 `src/components/Reader.tsx` 中用 `dangerouslySetInnerHTML` 渲染。当前只移除了 script/style 等标签，但以下载荷会原样保留：
- 内联事件属性：`<div onclick="…">`、`<img src="data:…" onerror="…">`（注意 `inlineRemoteImages` 对 `data:` 开头的 src 直接放行，属性不会被清理）；
- `javascript:` 伪协议链接：`<a href="javascript:…">`；
- 未列入移除清单的向量标签：`object`、`embed`、`link`、`base`、`meta`（`http-equiv=refresh` 会触发跳转）、`template`、`frame`、`applet`。
建议：白名单化标签与属性（或显式删除 `on*` 属性、`href/src/action` 中的 `javascript:`/`vbscript:`），并补充上述向量标签；最好复用统一的 sanitizer 而不是手写选择器列表。
- **[high/security]** `24` 内网地址判定存在明确绕过：
1. IPv6 字面量在 `URL.hostname` 中带方括号（`new URL('http://[::1]/').hostname === '[::1]'`），因此 `host === '::1'` 永不成立，`http://[::1]/`、`http://[0:0:0:0:0:0:0:1]/`、以及映射到回环的 `http://[::ffff:127.0.0.1]/` 都能直接访问本机。
2. 遗漏常见内网/元数据域名与网段：`*.localhost`、`metadata.google.internal`、IPv6 ULA/链路本地 `fc00::/7`、`fe80::/10`，以及 CGNAT `100.64.0.0/10`（Tailscale 等）。
建议：去掉方括号后把 IPv4/IPv6 解析成字节做网段判定（含 IPv4-mapped IPv6），并把主机名统一转小写后额外拒绝 `.localhost`/`.internal` 后缀；如条件允许，最好先解析 DNS 再校验 IP，避免 DNS Rebinding。
- **[medium/security]** `83` SSRF 风险：这里在请求发出「之后」才校验 `response.url`，说明内网请求实际上已经打出去了（例如公网站点 302 跳到 `http://169.254.169.254/` 或 `http://127.0.0.1:xxxx`），探测/攻击效果已经达成，只是响应体没被使用。建议改成 `redirect: 'manual'`，逐跳取 `Location` 并用 `assertFetchableUrl` 校验后再手动跟进（限制跳数），否则白名单校验形同虚设。
- **[medium/bug]** `130` 编码处理缺陷：`response.text()` 始终按 UTF-8 解码，完全忽略 `Content-Type: charset=…` 与 `<meta charset>`。中文小说站/旧站大量使用 GBK/GB2312/Big5，导入后整本会变成乱码正文（并且后续 `chaptersFromHtml` 的分章标题也一起坏掉），用户看不到任何提示。建议从 header 或 HTML 前若干字节嗅探 charset，用 `new TextDecoder(charset)`（Electron 内置 full-icu 支持 gbk/big5）解码 `arrayBuffer()`，失败时再回落 UTF-8。
- **[medium/bug]** `131` 大小限制语义不一致：`MAX_BYTES` 与错误文案都是「8MB 字节」，但 `html.length` 是 UTF-16 code unit 数量——中文页面 1 个字符占 3 字节，实际允许的最大内存约为 24MB；反之对多字节内容此校验形同放宽。且无论 `content-length` 是否存在，响应体在 `response.text()` 处已全量缓冲，恶意服务器可用缺失 content-length 的分块响应把主进程内存打满。建议改为流式读取（`response.body` 累加字节数，超阈值即 `cancel()`/abort），并把字符数校验换成 `Buffer.byteLength(html, 'utf8')`。
- **[low/bug]** `55` 与函数注释「失败的图片直接移除，不留坏图」不一致：`slice(0, MAX_IMAGES)` 之后的图片（第 21 张起）仍保留原始远程 `src`，在 Reader 的 CSP 下必然加载失败留坏图；同理 `data-src`/`data-original` 等懒加载属性也没有清理，可能被渲染层再次发起外链请求。建议：超出配额的图片直接 `node.remove()`（或去掉 src 相关属性），并一并 `removeAttr('data-src' …)`。
- **[low/performance]** `89` 图片体积上限只是「事后校验」：`await response.arrayBuffer()` 会先把整个响应体读进内存，若服务器不返回 `content-length`（或返回值造假），单张图片可远超 `MAX_IMAGE_BYTES`；4 个并发 worker 各自持有一个缓冲区，峰值内存可远高于 `MAX_IMAGE_TOTAL`。建议改为分块读取并在累计超限时主动 abort/cancel。
- **[low/maintainability]** `145` 死代码 / 重复逻辑：`metaContent` 只读取元素的 `content` 属性，而 `[rel="author"]`（通常是 `<a rel="author">作者名</a>`）并没有 `content` 属性，这条选择器永远返回空，属于永不生效的分支；真正生效的是后半段的 `.text()` 兜底。建议从 `metaContent` 的选择器列表中移除 `[rel="author"]`，保留文本兜底即可（如需覆盖 `<meta name="dc.creator">` 等再补 meta 选择器）。

### `electron/parsers/wechat-reading.ts`（8 条）

- **[high/bug]** `169` **多行笔记被截断并误分类为「划线原文」（笔记数据错乱）**

`noteWantsContinuation` 只接管紧跟「想法：」的**第一行**，随后立即置为 `false`；而下面第 137 行的 `if (noteStarted) flush()` 会在遇到第二行笔记内容时先把「只含第一行笔记、text 为空」的条目 push 出去，再把剩下的笔记文字当作新的划线原文。

以注释声明的目标格式为例：
```
想法：
笔记第一行
笔记第二行
```
实际产出是两条 entry：`{text:'', note:'笔记第一行'}`、`{text:'笔记第二行'}`，与「续行仍算上一条笔记」的注释意图不符，属于导入管线的静默数据错乱。

建议：`noteStarted` 为真且未出现空行/新章节时，持续把行追加到 `noteLines`，直到遇到标题、划线前缀或空行边界再 flush。
- **[medium/bug]** `17` **EN_CHAPTER 缺少词边界，普通英文句子会被当成章节标题并丢失内容**

字符类 `[\divxlc]` 只要求关键词后的**首个字符**命中，因此 `Part in the beginning…`、`Section c is about…`、`Chapter i of …` 这类正常划线文本会命中 `headingText()`，整行被写入 `location` 后 `continue`，原文内容彻底从结果中消失（无提示的数据丢失）。

建议要求完整的数字/罗马数字 token 并加词边界，必要时限制标题长度：
`/^(?:chapter|part|section)\s+(?:[0-9]+|[ivxlcdm]+)\b/i`
- **[medium/performance]** `31` **十余次全量正则扫描 + 调用方无文件大小上限，超大导出会卡死 Electron 主进程**

`stripHtmlToText` 对整篇文档串行执行了 18 次全量 `replace`（其中含多轮 `[\s\S]*?` 回溯扫描），每次都会重新分配一个完整字符串。调用侧 `electron/ipc.ts` 的 `books:import-wechat-highlights` 直接 `fs.readFile(..., 'utf8')` 整个文件后同步调用本函数，且没有体积校验；几十 MB 的 HTML 导出（含内联样式/图片 base64 很常见）会在主进程里同步跑数十秒，造成窗口无响应，且多次字符串复制带来内存峰值。

建议：
- 合并为单遍扫描（一个匹配标签/注释/实体的大正则 + 回调输出），减少中间字符串；
- 在本函数入口对 `html.length` 设上限（超限抛带用户提示的错误，或在解析前剥离 base64 `src="data:..."` 属性）；
- 将大体量解析放到 worker/utilityProcess 执行。
- **[medium/security]** `45` **HTML 实体解码顺序错误 + 在标签剥离之后解码，存在二次解码与注入风险**

1) `&amp;` 先于 `&lt;`/`&gt;` 被替换，导致原本转义安全的 `&amp;lt;` 被**双重解码**成 `<`（正确结果应是字面量 `&lt;`）。
2) 实体解码发生在 `.replace(/<[^>]+>/g, '')` 之后，`&lt;script&gt;`、`&lt;img src=x onerror=…&gt;` 会在解析结果中还原成真实标签字符串；这些文本随后会写入 SQLite 并被渲染/再导出（HTML、Markdown 草稿重写），下游若忘记转义即形成存储型 XSS，同时也会破坏后续再次调用 `stripHtmlToText` 的结果（非幂等）。

建议改为**单次扫描**解码（一个合并正则 + 查表），并把 `&amp;` 放在最后一步处理；同时 `decodeCodePoint` 对越界值返回 `''` 会静默删字符，对孤立代理项（如 `&#xD800;`）应替换为 U+FFFD，避免写入 JSON/SQLite 时出现非法字符串。
- **[low/bug]** `9` 未兼容 `【原文】`/`【想法】` 带方括号的前缀写法，标记会混入正文

本文件已把 `【…】` 整行视为标题（`BRACKET_HEADING`），但 `NOTE_LINE` / `HIGHLIGHT_PREFIX` 都不识别带方括号的前缀：`【想法】这段是我的评论` 会被当成「划线原文」写入 `text`，`【原文】句子` 则把 `【原文】` 留在正文里，导致 text/note 字段错位。

建议前缀正则兼容方括号形式，例如 `^(?:【\s*(?:想法|笔记|点评|评论|批注)\s*】|(?:想法|笔记|点评|评论|批注|note|thoughts?)\s*[:：])\s*(.*)$`，并对 `HIGHLIGHT_PREFIX` 做同样处理。
- **[low/bug]** `99` 用空格连接续行会在中文句子中间插入多余空格

`微信读书` 复制出的长划线常被硬换行拆成多行，这里统一 `join(' ')` 会把「…经济社\n会…」拼成「经济社 会」，破坏原文（并影响后续语义索引与查重 key）。建议按边界字符判定：两侧均为 CJK 时直接拼接，否则用空格。
- **[low/bug]** `123` `DATE_ONLY` 会静默丢弃任何「仅由数字/空白/日期标点组成」的行，真实内容也会被吞掉

例如划线内容本身是 `2024`、`1 2 3`、`3.14`、表格里的数字行，命中该正则后直接 `continue`，既不进入 `textLines` 也不触发 flush，用户笔记被无痕删除；同时因为不 flush，被丢弃行前后的文本还会被拼接成同一条 entry，进一步混淆结构。

建议把这类「元信息丢弃」限制在文件开头若干行（或仅在尚未出现任何正文时生效），并且只对确实带年月日/时间分隔符的字符串生效，而不是所有纯数字串。
- **[low/bug]** `191` 全局去重会静默删除合法的重复划线

Key 覆盖了 title/author/text/note/location，用户在不同阅读轮次对同一句重复划线（或同一章节内两次引用同一段）时，第二条会被无声过滤掉，导入条数与微信读书显示的「笔记数」不一致，用户无从察觉。建议只折叠**连续重复**的条目，或保留重复并在 tag/计数中体现。

### `electron/pdf.ts`（5 条）

- **[high/bug]** `20` 临时目录的资源泄漏：`mkdtempSync` 在 `try` 之外执行，随后的 `fs.writeFileSync`（磁盘满/权限不足）与 `new BrowserWindow`（app 未 ready、窗口数超限）都在 `try` 之前，一旦抛错 `finally` 根本不会执行，`thinread-pdf-*` 目录（含用户整篇书稿 HTML）就永久残留在 `os.tmpdir()` 中，多次失败会不断堆积敏感内容。应把「创建目录 → 写文件 → 建窗口」整体纳入 try/finally 保护范围。
- **[high/security]** `34` IPC 边界加固不足：`app:save-pdf` 直接把渲染进程传来的 `rawHtml` 落盘并 `loadFile`，并不保证一定来自 `buildBookBlogHtml`（注释与实际数据来源不符）。虽然关掉了 javascript 并 deny 了新窗口，但没有拦截主框架导航与子资源请求——`<meta http-equiv="refresh">`、`<iframe src="http://...">`、外链资源仍会让这个隐藏窗口去加载任意外部 URL，随后 `printToPDF` 打印的就是外部页面内容（可造成导出内容被替换/本机向内网发起请求）。建议补上 `will-navigate` 拦截，并用 `webRequest.onBeforeRequest` 只放行 `file://` 协议；同时建议对该 HTML 做大小上限校验。
- **[medium/performance]** `22` 在主进程里用同步 IO 处理可能很大的 HTML（`buildBookBlogHtml` 内联了样式/图片资源，体积可达数 MB），`mkdtempSync`/`writeFileSync`/`rmSync(recursive)` 会阻塞 Electron 主进程事件循环，期间所有 IPC 调用、窗口菜单与渲染进程通信都会卡顿。这里已经在 async 函数中，应改用 `fs.promises` 异步版本。
- **[medium/bug]** `36` `loadFile` 与 `printToPDF` 都没有超时保护。页面里存在无法访问的外部资源、Chromium 排版卡死或 printToPDF 长时间不返回时，这个 Promise 会一直挂起：隐藏 BrowserWindow 不会被销毁（内存/进程泄漏），调用方 `app:save-pdf` 的 IPC handle 也永不 resolve，用户界面表现为“导出 PDF 点了没反应”。建议用 `Promise.race` 加一个可配置的超时（例如 60s）并在超时时主动 reject。
- **[medium/bug]** `45` `finally` 中的清理本身可能抛错并吞掉真正的失败原因：`window.destroy()` 之后 Chromium 渲染进程可能仍短暂持有 `export.html`，`fs.rmSync` 在 Windows/macOS 上偶发 `EBUSY`/`ENOTEMPTY`，此时原始错误（如 printToPDF 失败）会被这个二次异常覆盖，排查时无从下手。清理逻辑应独立 try/catch 并只记录告警，不要影响主错误传播。另外整个函数的 Electron 原生错误（如 `Print to PDF failed`、`ERR_FAILED (-2)`）直接抛给渲染进程，不符合“面向用户的友好错误信息”要求，建议 catch 后包成中文提示。

### `electron/preload.ts`（6 条）

- **[medium/other]** `249` 这两行暴露出通道命名不统一：整个文件绝大多数是 kebab-case（`books:rename`、`chapters:format-cancel`），却混入了 camelCase 的 `chapters:resetFormat`、`books:saveStyle`。更重要的是，全部 ~180 个通道名都是散落在本文件里的硬编码字符串，与 electron/ipc.ts 中的 `ipcMain.handle` 之间没有任何编译期约束，拼错只会在运行时抛 "No handler registered"，这类问题在重构时极易漏改。建议在 shared/ 下集中定义通道常量（`export const CH = { booksSaveStyle: 'books:saveStyle', ... } as const`），preload 与主进程共用。
- **[medium/bug]** `402` 流式接口只提供了 `Promise`，没有暴露取消/退订通道：`unsubscribe` 只在 `.finally` 里被调用，即必须等主进程的 `tutor:ask-stream` 落定才会解绑监听。当用户在 AI 长回答过程中切换章节/卸载组件时，`onDelta` 仍会持续被回调到一个已经失效的渲染进程闭包（典型的“向已卸载组件 setState”/脏状态写入问题）；同时若主进程因异常永不 resolve，该 listener 会永久泄漏。建议把 unsubscribe 一并回传（如返回 `{ promise, cancel }`），或在 `subscribeStream` 内部加 `AbortSignal`/超时保护。`evaluateExplanationStream`、`labChatStream` 同样存在此问题。
- **[low/other]** `143` IPC 订阅封装存在两个问题：1) 这里用 `Electron.IpcRendererEvent`，而文件已 `import type { IpcRendererEvent }`，同一文件内两种写法不一致（下面 onDeepLink/subscribeStream 都用的是导入版本），应统一为 `IpcRendererEvent`；2) `payload` 直接按 `T` 使用，未做任何运行时校验（对比 `onRelationGraphProgress` 里做了 `payload?.stage` 判空），一旦主进程推送的载荷形状变化或缺省，会以 `undefined`/异常结构直接回调进渲染进程，导致难以定位的运行时错误。建议至少在回调前做一次存在性判断（`if (!payload) return`），并对关键事件通道做轻量结构校验。
- **[low/bug]** `156` 流 ID 用 `Date.now()` + `Math.random()` 拼接。同一毫秒内并发创建（例如同时发起章节问答与费曼评测）理论上可能撞车，一旦 ID 相同，两条流的分片会互相串台渲染到同一会话，属于低概率但排查成本很高的 UI 数据错乱。此处不涉及安全熵，只需唯一性，`crypto.randomUUID()` 更稳妥且开销可接受。
- **[low/other]** `268` `onDeepLink` 重新实现了 `subscribe` 已有的“注册监听 + 返回解绑函数”逻辑，属于重复代码（本文件其余 20+ 个 `on*` 方法都复用 `subscribe`）。下面的 `onRelationGraphProgress` 同理。建议统一走 `subscribe<DeepLinkTarget>('app:deep-link', listener)`，避免未来在 `subscribe` 里补充日志/校验时这些通道被遗漏。
- **[low/performance]** `386` `new Uint8Array(bytes)` 会把整本原始 PDF 的字节再复制一份。Electron 的 invoke 返回值走结构化克隆，到渲染进程已是独立的 `Uint8Array`，这次额外拷贝对上百 MB 的 PDF 会直接使渲染进程峰值内存翻倍（且该 Buffer 还先经 IPC 序列化过一次）。此外这是全文件唯一没有显式 `as Promise<T>` 标注的 invoke 封装，风格不一致。若只是为了保证类型收敛，可写成带判空的窄化：`ipcRenderer.invoke('books:file', bookId) as Promise<Uint8Array>`，或至少在 `bytes` 为空时抛可读错误而不是构造出长度 0 的数组。

### `electron/reader-style.ts`（4 条）

- **[high/other]** `25` **Bug(theme 白名单漏掉 `'night'`)**:`ReaderStyle.theme` 的联合类型包含 `'night'`(shared/types.ts:108),`src/components/SettingsDialog.tsx` 里也有 `['night', t('夜间')]` 选项,`useReaderStyle.loadStoredTheme` 同样接受 `'night'`。但这里的白名单不含 `'night'`,导致用户选择“夜间”后,经 `books:saveStyle` → `db-books.saveBookStyle` → `normalizeReaderStyle` 落盘时被静默改写为 `'paper'`;重新打开书籍(`getBookStyle` / `parseStyleJson`)主题就丢了。另外兜底值写死 `'paper'` 与 `DEFAULT_READER_STYLE.theme === 'folio'` 不一致:`parseStyleJson(null)` 返回 folio,而 `parseStyleJson('{"fontSize":18}')` 返回 paper,同一份配置两条路径结果不同。

建议:白名单补齐 `'night'`,并把兜底改为 `DEFAULT_READER_STYLE.theme`。
- **[medium/other]** `13` **Bug(`Number()` 强转把脏值钳到最小值而非默认值)**:`raw.fontSize` 等字段来自 SQLite 里的 JSON 或 IPC 外部输入,`Number(null)` / `Number('')` / `Number(false)` / `Number([])` 都等于 `0`,而 `0` 是有限数,因此不会走 `fallback`,而是被钳到区间下界:`fontSize: null` → 14(默认 17),`fontWeight: null` → 300(默认 400),`maxWidth: null` → 520(默认 720)。老版本行、字段缺失或写入半截的数据会被“悄悄改掉排版”,而不是回退默认值,属于用户设置被破坏。另外 `clamp` 的 `fallback` 语义(仅 NaN/Infinity 才回退)没有任何注释说明,容易再次踩坑。

建议:新增一个只做“数字识别 + 钳位”的辅助函数,把 `null / undefined / ''` 显式视为无效值回退默认。
- **[medium/other]** `23` **不一致(`indent` 的默认方向与 DEFAULT_READER_STYLE 相反)**:`raw.indent !== false` 意味着只要不是严格 `false` 就得到 `true`,包括字段缺失、`undefined`、`null`。而 `DEFAULT_READER_STYLE.indent === false`,于是 `parseStyleJson(null)` 得到 `indent: false`,但 `parseStyleJson('{"fontSize":18}')` 得到 `indent: true` —— 旧书在缺字段的 JSON 上会被突然打开首行缩进,首屏排版与“恢复默认”按钮结果不一致。

建议:与其余字段保持同一策略,缺省时取 `DEFAULT_READER_STYLE.indent`。
- **[low/other]** `13` **可维护性(区间常量硬编码且多处重复)**:`letterSpacing 0~2`、`fontWeight 300~600`、`maxWidth 520~980` 与 `shared/schemas.ts` 的 `readerStyleSchema` 完全重复,`fontSize / lineHeight / paragraphSpacing` 的上下界只存在于此文件,而渲染层的滑杆/步进 UI 若各自再写一遍,就会出现“UI 允许 26px、主进程钳回 24”这类静默丢值的偏差(theme、fontFamily 的枚举白名单同样已在 types / schemas / useReaderStyle 里重复了三次)。

建议:在 `shared/types.ts` 导出 `READER_STYLE_LIMITS`(每项的 min/max)与 `THEME_OPTIONS` 常量,本文件、`readerStyleSchema` 和 UI 统一引用,避免后续新增主题或调整版心范围时漏改其中一处。

### `electron/readwise.ts`（7 条）

- **[high/bug]** `135` 存在划线内容被静默丢弃的路径：当 `document.title`（即划线文本）经 `plainText` 后与 `title` 相同（典型场景：parent 未命中，title 回退为 `document.title`，或标题恰好等于高亮文本）时，`text` 会取 `body`；若该文档没有 `html_content`/`summary`（Reader 的 highlight 文档通常就没有），`text` 与 `note` 同时为空，条目被 `continue` 跳过——用户的一条真实划线数据就此丢失。建议在这种情况下回退使用 highlight 本身。
- **[medium/bug]** `154` Reader v3 `/api/v3/list/` 的分页游标参数名是 `cursor`（`pageCursor` 是 v2 export 接口的参数）。这里传 `pageCursor` 极可能被服务端忽略，导致每次都重新拉到第一页：`documents` 中出现最多 20×1000 条重复文档（内存浪费 + 20 次无效请求），同时第一页之后的数据全部丢失。请按 Readwise 文档核对参数名，并对游标未推进的情况做保护。
- **[medium/bug]** `182` `response.json()` 未被纳入错误包装：当 Readwise 返回 200 但 body 不是合法 JSON（网关 HTML 错误页、限流页面等）时，抛出的是原生 `SyntaxError: Unexpected token '<' ...`，`failureMessage` 无法剥去前缀，用户会看到与 Token/网络无关的晦涩报错，难以判断是否可重试。
- **[medium/bug]** `228` 跨来源去重只用 `title+author+text+note`，忽略了 `location`/`url`/`tags`。同一本书中两条内容完全相同但位置不同的划线（例如同一句格言在不同章节出现，或 `text` 为空、note 相同的批注）会被合并，导致用户数据丢失。由于本文件是本地优先的笔记导入链路，建议 key 中带上 `location` 与 `url`，或仅在两个来源之间做交叉去重（v2 与 Reader 各保留自己的条目）。
- **[low/maintainability]** `78` `ReaderList` 与文件顶部的 `ReadwiseExport` 结构完全相同（`results` + `nextPageCursor`），属于重复定义；同时 `fetchReaderDocuments` 与 `fetchClassicEntries` 的分页循环（cursor、MAX_PAGES、终止条件）逻辑重复。建议抽出一个公共分页辅助函数并复用同一响应类型，后续修改分页策略时只需改一处。
- **[low/bug]** `102` `plainText` 先把 `<br>` 替换成 `\n`，但后续 `\s+/g → ' '` 会把所有换行再压回空格，因此第一次替换实际上是死逻辑：Reader 笔记/正文中的换行（段落分隔）永远无法保留。若业务上需要保留换行，应在折叠空白前处理，或只对行内空白做归一化。
- **[low/style]** `156` 这里使用了嵌套三元表达式，可读性较差（项目规范要求避免嵌套三元）。`stringValue`、`readerTags` 中也存在同样写法，建议统一改为显式分支或辅助函数。

### `index.html`（7 条）

- **[high/security]** `6` 这份 CSP 同时用于 dev 与生产，存在三处问题：
1) **开发模式可能被自己拦住**：`script-src` 未显式声明，回退到 `default-src 'self'`（不含 `'unsafe-inline'`/nonce）。而 `vite.config.ts` 启用了 `react()` 插件，它在 dev 下会向 index.html 注入**内联**的 React Refresh preamble（`import RefreshRuntime from "/@react-refresh"`），该脚本会被本条 meta CSP 拒绝，导致模块里 `$RefreshReg$` 未定义、渲染报错。建议 dev 与 prod 使用不同策略（由主进程 `session.webRequest.onHeadersReceived` 按环境注入，或用 `transformIndexHtml` 仅在 build 时写入严格策略）。
2) **`connect-src` 硬编码 5173 白名单泄漏到安装包**：dev URL 实际来自 `electron/main.ts:293` 的 `VITE_DEV_SERVER_URL`，若指向 `127.0.0.1:5173`/其他端口则 HMR 被拦；反之打包后仍允许向任意本地 5173 端口收发（含 ws），任何本机进程抢占该端口即可作为外泄通道（`src/components/Reader.tsx:1340` 用 `dangerouslySetInnerHTML` 渲染导入的 EPUB/网页正文，一旦存在 XSS 便可借此把本地 SQLite 数据发出去）。生产策略应完全移除 localhost:5173。
3) **缺少 `worker-src` / `child-src`**：`src/components/PdfOriginalView.tsx` 以 `pdf.worker.min.mjs?url` 赋值 `GlobalWorkerOptions.workerSrc`，pdfjs 通过 `new Worker(url, { type: 'module' })` 创建 worker；生产走 `loadFile` 的 `file://` 不透明源时 `'self'` 匹配不可靠，且 pdfjs 的 blob worker 回退会被 `default-src` 拦掉，PDF 原文视图可能只在 dev 正常。

另建议补齐不受 `default-src` 覆盖/纵深防御的指令：`base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'`（`frame-ancestors` 尤其需要显式声明）。
- **[medium/security]** `6` 生产构建的 HTML 里硬编码了 Vite 开发服务器地址（ws://localhost:5173、http://localhost:5173）。打包后的应用（electron/main.ts 走 loadFile('dist/index.html')）并不需要这两个 origin，却永久放开了 connect-src：只要用户机器上有任何进程占用/劫持 127.0.0.1:5173（本地提权或多用户环境下的常见攻击面），渲染进程中一旦存在指向该地址的请求（HMR 残留代码、调试开关、未来的本地 API 客户端），就会成为静默的数据外泄/指令通道，而本地回环地址不受 TLS 保护。

建议：把开发期 CSP 与生产 CSP 分离——dev 由 Vite 插件或主进程 `session.webRequest.onHeadersReceived` 注入带 5173 的策略，本文件中的 meta 只保留生产所需的最小集（`connect-src 'self'`）。
- **[medium/security]** `6` CSP 缺少几条关键的兜底指令，而本应用的威胁模型恰好需要它们：ThinRead 会导入 EPUB / 网页正文 / 微信读书等外部 HTML 并在渲染进程中展示，属于典型的不可信内容注入面。

- 未声明 `base-uri`：一旦有 HTML 片段被注入，攻击者可用 `<base href="http://attacker/">` 重写页面内所有相对资源地址，绕开 `default-src 'self'` 的意图。
- 未声明 `object-src 'none'`、`form-action 'none'`、`frame-ancestors 'none'`（Electron 下也建议 `frame-src 'none'`，若预览网页内容则收紧到明确白名单）。
- `style-src 'unsafe-inline'` 配合不可读的导入内容会带来 CSS 侧信道（属性选择器逐字符推断本地数据）风险，若仅为 React/编辑器库需要，考虑改用 nonce 或把第三方样式渲染放进独立隔离容器。

另外，该 CSP 仅通过 meta 作用于本文档；electron/pdf.ts 里另一个 `loadFile` 窗口以及任何嵌入外部内容的容器都不受它约束，建议同时在主进程响应头层统一注入，meta 只作为第二道防线。
- **[medium/bug]** `7` `/theme-init.js` 用的是站点根绝对路径。生产环境由 `electron/main.ts:297` 通过 `loadFile('dist/index.html')` 以 `file://` 协议加载，此时绝对路径能否正确解析完全依赖 Vite 对 public 资源的相对化重写（`base: './'`）；一旦重写不生效（该脚本非 Vite 入口资源，属于 public 目录引用，行为易随 Vite 版本变化），会解析成 `file:///theme-init.js` 直接 404，主题恢复静默失效：夜间主题用户每次启动都会先闪一帧 `<html class="theme-folio">` 的浅色样式（与 `backgroundColor: '#f6f6f4'` 叠加，闪烁更明显），且 localStorage 里存的键名在此处是硬编码字符串，与渲染层常量不同源。建议改为显式相对路径，并与渲染层共用同一个主题 key 常量。
- **[medium/bug]** `12` 打包产物以 `file://` 加载 ES module 脚本存在被 Chromium CORS 策略阻断的风险：`file://` 页面的源为 `null`，`<script type="module">` 的模块请求需要 CORS 检查，跨文件即被拒绝（典型报错 "Cross origin requests are only supported for protocol schemes: http, data, chrome-extension"）。仓库中未见 `protocol.registerSchemesAsPrivileged` / `protocol.handle` 自定义协议注册，也没有把 renderer 降级为 classic/IIFE 产物的构建配置，因此该问题只会在安装包中暴露、dev（`loadURL` 走 http）永远复现不了。建议实测 `scripts/test-packaged.mjs` 是否真正校验了首屏渲染，必要时注册 `app://` 特权协议承载 `dist/`，或为生产 build 输出非 module 脚本。
- **[low/documentation]** `2` `lang="zh-CN"` 与 `class="theme-folio"` 是硬编码的初始值：前者由 `src/lib/i18n.ts:29` 在运行时改写，切换英文前中文语音/拼写行为可能短暂不一致（可接受，但值得注释说明这是「默认值，运行时会被 i18n 覆盖」）；后者与 `public/theme-init.js` 里的白名单默认主题重复声明，两处若不同步（例如新增主题键）就会出现首屏主题错判。建议在此处加一行注释指明二者与 theme-init.js / i18n 的对应关系，避免后续只改一处。
- **[low/maintainability]** `10` 渲染入口没有任何失败兜底：打包后走 file:// 加载，如果 module 脚本加载/执行失败（构建产物 base 变更、依赖 chunk 缺失、theme-init.js 之外的运行期异常），窗口会呈现完全空白的 #root，用户看不到任何提示。对“本地优先 + SQLite 存笔记”的应用来说，空白窗口极易被误读为数据丢失，也会让线上排障缺少最小信号。

建议加一个静态占位（加载成功再由 React 替换/移除），并提供重试与日志定位入口；同时可考虑用 module 的 `onerror` 将失败信息回传主进程日志。

### `package.json`（9 条）

- **[medium/performance]** `41` 依赖位置错误导致安装包体积无谓膨胀：`@breezystack/lamejs` 与 `highlight.js` 只在渲染进程被引用（`src/lib/audio-export.ts`、`src/lib/highlight.ts` 的动态 import），由 Vite 打包进 `dist/`。但它们被声明在 `dependencies` 中，electron-builder 会把这两个包（及其 node_modules 内容）再完整复制一份进 app.asar，等于同一份代码被打进安装包两次；同时这也与本工程其余渲染端库（react/mermaid/zod 等均放在 devDependencies）的约定不一致。建议把这两项移到 `devDependencies`，`dependencies` 只保留被 esbuild external 出去、运行时需从 node_modules 解析的包。
- **[medium/bug]** `45` 运行时外部依赖未显式声明：`scripts/build-electron.mjs` 把 `onnxruntime-node` 列入了 esbuild `external`，本文件第 102-103 行的 files 裁剪规则与第 117 行的 asarUnpack 也都以 `node_modules/onnxruntime-node/**` 为路径。但 `onnxruntime-node` 并未出现在 `dependencies` 中，目前仅是 `@huggingface/transformers` 的传递依赖。一旦上游升级后依赖树发生变化（改名/换成可选依赖/被 pnpm overrides 调整），主进程运行时会因找不到模块直接崩溃（语义索引/embedding 功能不可用），且上述裁剪与 unpack 规则会静默失配，只靠 `test:packaged` 才暴露。建议显式声明，保持「external = 必须有顶层 node_modules 目录」这一约束。
- **[medium/bug]** `101` 当前 pnpm 默认 isolated 布局下，build.files 与 asarUnpack 使用顶层 `node_modules/onnxruntime-*` 路径很可能整体匹配不到真实路径：排除规则会静默 no-op，导致 WASM/平台二进制仍进入 app.asar；`asarUnpack` 也可能无法把 `onnxruntime-node` 原生 `.node` 解包，使 `dlopen` 失败并导致语义索引/本地推理在打包环境崩溃。建议将相关模式改为带 `**/` 前缀以兼容嵌套布局，并将 onnxruntime 提升为显式依赖或用 pnpm.overrides 锁版本；同时让打包冒烟测试断言具体 `.node` 文件确实位于 unpacked 目录，而不是只检查 unpacked 目录是否存在。
- **[medium/maintainability]** `167` 所有复合脚本都硬依赖 `pnpm`（`verify`、`build`、`test:ui`、`dist:*` 等均以 `pnpm xxx` 调用），但缺少 `packageManager` 字段。风险：1) 用 npm/yarn 安装时 `pnpm-lock.yaml` 被完全忽略，依赖树与 CI 不一致，可能引入未验证版本（对本项目尤其危险，因为 `onnxruntime-node` 版本变动会改变原生二进制路径）；2) `engines.pnpm` 也未声明，corepack 无法自动选择正确的 pnpm 版本，lockfileVersion 不匹配会在同事机器上报错。建议补上 `"packageManager": "pnpm@<与 CI 一致的版本>"` 并在 `engines` 中加 `"pnpm": "..."`。
- **[low/test]** `15` `verify` 声称是全量校验入口（typecheck + test + boundaries + extensions + docs），但缺少静态检查环节；而源码中已存在 `// eslint-disable-next-line react-hooks/exhaustive-deps`（`src/components/NoteCard.tsx`、`Reader.tsx`、`SettingsDialog.tsx`），仓库内既无 eslint 配置文件也未声明 eslint 依赖，这些 disable 注释实际不生效，hooks 依赖漏写这类渲染端状态 bug 无法被 CI 拦住。建议引入 eslint + eslint-plugin-react-hooks 并加入 `verify`，或统一移除这些无效的 disable 注释。
- **[low/performance]** `41` 依赖归类不当导致产物体积无谓膨胀：`highlight.js` 与 `@breezystack/lamejs` 只在渲染进程使用（`src/lib/highlight.ts` 的 `import('highlight.js/lib/common')`、`src/lib/audio-export.ts` 的 `Mp3Encoder`），已由 `vite build` 打进 `dist/`；而 electron-builder 的 `files` 只收 `dist/**/*`、`dist-electron/**/*`，`dependencies` 里的包又会被整体复制进 app.asar —— 结果是这两份代码被打包两遍（highlight.js 含全部语言定义，体积不小）。

对比之下 `@napi-rs/canvas` / `pdfjs-dist` / `@huggingface/transformers` 留在 `dependencies` 是正确的，因为 `scripts/build-electron.mjs:9` 把它们标记为 esbuild external，主进程运行时必须从 node_modules 解析。

建议把 `@breezystack/lamejs`、`highlight.js` 移入 `devDependencies`。
- **[low/maintainability]** `65` 含原生/prebuilt 二进制的依赖使用了 caret 范围：`electron ^44.0.0`、`@napi-rs/canvas ^1.0.13`、`@huggingface/transformers ^4.3.2`、`pdfjs-dist ^5.0.0`。`@huggingface/transformers` 的次要升级会连带浮动 `onnxruntime-node` 的次版本，进而改变 `bin/napi-v6/{linux,win32}` 这类被 `build.files` 硬编码的目录结构，使排除/asarUnpack 规则静默失配（与前面几条问题叠加）；Electron  minor 升级同样会改动 Node/Chromium ABI。项目对纯 JS 依赖（`storybook`、`pixelmatch`、`axe-core`、`html-to-image`、`@lingo-reader/mobi-parser`）已经采用精确锁定，建议对这些影响打包产物的原生依赖同样精确锁定，或至少加 `pnpm.overrides` 固定 `onnxruntime-node`。
- **[low/documentation]** `128` `dist:mac` 产出 `dmg`+`zip` 并通过 `publish.provider: github` 直接分发给用户，但 `mac` 段未显式声明 `notarize`。配合 `gatekeeperAssess: false`，一旦构建环境缺少 `APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID`（或 electron-builder 默认行为变更），会产出一个未公证的 DMG：从 GitHub 下载后会被 Gatekeeper 直接拦截（"已损坏，无法打开"），且 `gatekeeperAssess: false` 让本地打包环节不会报错，问题只到用户侧才暴露。建议显式写出 `"notarize": { "teamId": "..." }`，并在 CI 中把公证结果作为发布前置条件。
- **[low/maintainability]** `167` `engines.node` 下限过松：主进程与测试大量直接使用 `node:sqlite`（`electron/db.ts`、`electron/backup.ts`、`electron/webdav-sync.mjs`、多个 tests），而 `scripts/run-tests.mjs` 是直接 `node --test` 启动、没有传 `--experimental-sqlite`。`node:sqlite` 在 Node 22.0~22.4 中根本不存在，早期 22.x 还需实验开关，因此按 `>=22` 通过校验的环境实际跑不通 `pnpm test`/`pnpm build:electron`。建议把下限抬到实际可用的 LTS 版本（如 `>=22.13`），并与 `build-electron.mjs` 的 `target: 'node22'` 保持一致。另外本工程所有脚本都依赖 pnpm（存在 `pnpm-workspace.yaml` 与 onlyBuiltDependencies 配置），建议补充 `packageManager` 字段以避免误用 npm/yarn 生成错误 lockfile。

### `scripts/build-electron.mjs`（4 条）

- **[medium/maintainability]** `12` **缺少错误处理**：两个 `await build()` 没有 try/catch。构建失败时依赖 Node 的“顶层 await reject → 未处理拒绝”退出机制，虽然退出码非 0（`scripts/dev.mjs:7-8` 能正确中止），但输出是 esbuild 原始 error 对象 + 堆栈，没有明确中文提示；而且一旦将来在两次 build 之后再追加步骤（如复制产物、写版本号），失败会中途静默跳过后续逻辑。

建议显式捕获并给出可读信息、固定退出码（与下面并行化建议一并改造）。
- **[low/bug]** `7` **sourcemap 与打包配置不一致**：这里始终输出 `main.cjs.map` / `preload.cjs.map` 并在产物末尾留下 `//# sourceMappingURL=` 注释，但 `package.json` 的 `build.files` 中有 `"!**/*.map"`，会把地图文件从安装包中排除。结果是：正式包里存在指向不存在文件的 sourcemap 引用，崩溃堆栈无法还原到 TS 源码，排障时容易误判；此外 `dist-electron/` 目录构建前无清理，历史产物（含旧 `.map`）可能残留并被 `dist-electron/**/*` 规则带入打包。建议按环境区分：dev 保留 sourcemap，release 关闭（或显式把 map 纳入发布通道），并在构建前清空 `dist-electron`。
- **[low/maintainability]** `9` **构建配置重复/漂移风险 + 硬编码路径**：本文件的 esbuild 配置（platform/target/external/outfile）与 `scripts/run-tests.mjs:32` 的 `external: ['electron', '@napi-rs/canvas', 'pdfjs-dist', 'pdfjs-dist/*', 'mermaid']` 已经出现差异（这里缺 `mermaid`，那里缺 `@huggingface/transformers`、`onnxruntime-node`）。这类清单一旦漂移，通常表现为“测试通过但打包产物把原生/动态加载模块内联进去，运行期才崩”。建议抽出 `scripts/esbuild-config.mjs` 复用 shared 选项与 external 清单。

另外 `electron/main.ts`、`dist-electron/` 等相对路径隐含“必须在仓库根目录执行”的前提，脚本被其他 cwd（如 CI、electron-builder 钩子）调用时会直接报 entry 不存在。建议加 `absWorkingDir: import.meta.dirname + '/..'` 显式锚定仓库根。
- **[low/performance]** `19` **独立异步操作串行执行**：main 与 preload 两次构建互不依赖（输出文件不同），此处顺序 `await` 会让构建耗时接近两倍。按项目规范，独立的异步操作应使用 `Promise.all` 并行；同时并行也保证了“任一侧失败时另一侧不会被跳过”的一致性失败语义。

### `scripts/build-manual.mjs`（8 条）

- **[high/bug]** `6` `marked` 并未出现在 package.json 的 dependencies/devDependencies 中，这里直接跳到 pnpm 内部目录 `node_modules/.pnpm/marked@16.4.2/...`，等于同时硬编码了「传递依赖的存在」+「精确版本号」+「pnpm 私有目录结构」（pnpm 对该目录还会附加 peer 依赖 hash 后缀）。一旦 storybook 等上游升级 marked、换用 npm/yarn、或 lockfile 变动，`pnpm manual` 就会以 ERR_MODULE_NOT_FOUND 直接崩掉，且报错误导性强。建议把 `marked` 显式加入 devDependencies 后按包名导入。
- **[medium/bug]** `13` slug 生成没有做去重与空值兜底：1) 不同小节标题文本相同时（手册中「常见问题」「注意事项」这类标题很容易在多处出现）会生成重复 id，HTML 非法且锚点只会跳到第一个；2) 若标题由标点/emoji 构成（如 `## ✨ 提示`），过滤后 id 为空字符串，产出 `id=""`。这会影响手册页面内跳转与 PDF 书签定位。建议维护计数器去重，空 id 回退到 `section-N`。
- **[medium/other]** `154` 这段去除目录的 replace 目前是死代码：`docs/user-manual.md` 全文没有 `## 目录` 小节（已核对，第一小节即 `## 1. 先看这里`），所以永远不匹配。同时该正则本身很脆弱——要求标题前必须有 `\n`、必须严格是二级标题且字面为「目录」、其后还必须存在另一个 `\n## `，否则若目录被放到文末或改名（如「内容索引」）就会静默失配，把整段目录带进内嵌手册。建议删除，或改为按标题列表显式过滤并在未命中时输出提示。
- **[medium/bug]** `158` 三个问题：1) `fs.readdirSync('docs/features')` 在目录缺失时抛裸 ENOENT，导致 HTML 尚未写出就整体中断，错误信息没有任何上下文；2) 只复制 `.png`，后续有人提交 `.jpg/.webp/.svg` 截图会被静默跳过，内嵌手册图片 404；3) 无差别复制目录下全部 PNG，正文实际只引用了 18 张中的 12 张，未引用的图片会随 `public/` 被 Vite 打进渲染产物，白白增大安装包体积。建议只复制正文引用到的文件并做存在性校验。
- **[medium/maintainability]** `177` spawnSync 没有设置 `timeout`：headless Chrome 在 print 完成后不退出（本文件下方注释也承认存在被 watchdog 终止的情况）时会永久阻塞构建脚本，若被 CI 或 `verify` 流程调用会挂死整条流水线。同时 `stdio: 'ignore'` 丢掉了 Chrome 的 stderr，失败时完全无法定位原因（Chrome 路径不存在、user-data-dir 被占、字体缺失等）。建议加超时并保留 stderr。
- **[medium/bug]** `184` 仅凭 mtime 变大判定 PDF 生成成功不可靠：Chrome 中途被 kill 时可能已创建/覆盖目标文件但内容截断甚至为 0 字节，此时 `after > before` 成立会误报成功；反之在 mtime 精度较粗的文件系统上，成功重写也可能 `after === before` 被误判为跳过。另外失败只 `console.warn` 且退出码仍为 0，CI 里 PDF 没产出也会绿灯通过。建议同时校验文件大小，并在真正失败时置非零退出码、打印 stderr。
- **[low/maintainability]** `9` 所有输入输出路径都隐式相对 `process.cwd()`，而 `'docs/user-manual.html'` 这类字面量又在 writeFileSync / console.log / Chrome URL 处重复出现。非仓库根目录执行时会在第一行 readFileSync 处以 ENOENT 崩掉且看不出缺的是哪个文件。建议以脚本位置推导仓库根，并把关键路径提成常量。
- **[low/security]** `173` 渲染对象是仓库内自产的可信 HTML，macOS 上 `--headless=new --print-to-pdf` 并不需要关闭沙箱；无条件带 `--no-sandbox` 会移除进程隔离，一旦手册来源以后改为包含外部内容（marked 默认不回转义 markdown 里的原始 HTML，脚本也没有做任何 sanitization），文件读取/命令执行的影响面会被放大。建议默认不加，仅在确实需要的 CI 环境下由开关控制。

### `scripts/capture-storybook.mjs`（9 条）

- **[medium/bug]** `94` `decodeURIComponent` 对非法百分号编码（如 Storybook 资源请求里出现 `%zz`、`%` 结尾）会抛出 URIError，`new URL` 对畸形 request.url 也可能抛错。这个 handler 是 async 函数，抛错会变成 unhandled rejection，在 Node 15+ 默认直接让进程崩溃——即整个截图流程会因为一个坏 URL 而中断，且没有任何可读日志。请在 handler 内 try/catch 并返回 400。
- **[medium/security]** `95` 路径穿越防护用的是字符串前缀比较，存在两类绕过：1) 若 ROOT 下存在名字以 `storybook-static` 开头的兄弟目录（如 `storybook-static-backup/`、`storybook-static-secret/`），请求 `/../storybook-static-backup/x` 解析出的路径同样 `startsWith(STATIC)`，会被当作合法文件读出来返回；2) STATIC 内若有软链接指向外部，也不会被拦住。建议用 `path.relative`/带分隔符的前缀判断，并对软链接做一次 `fs.realpathSync` 校验。
- **[medium/bug]** `131` 只监听 `exit` 事件：当 `spawn` 失败（electron 二进制缺失、权限问题、`electronPath` 为 undefined 等）时，子进程只会发出 `error` 事件而不会有 `exit`，这个 Promise 永远不会 resolve，脚本连同 HTTP 服务器一起永久挂起（CI 里表现为任务超时而非明确报错）。另外被信号杀掉时 `exitCode` 为 null，只得到笼统的 1，丢失了 OOM/信号等信息。
- **[medium/bug]** `138` 整个 `--check` 对比循环没有任何错误处理：子进程返回 0 但未生成对应 PNG（例如某个 story 加载失败被跳过）、或 PNG 损坏时，`fsp.readFile`/`loadImage` 抛出的异常会成为未捕获的顶层 rejection，脚本以一堆 pixelmatch/napi 堆栈崩溃，既不告诉开发者是哪张截图出问题，也不会清理 `storybook-screenshots-current`（CI 上传产物时会看到半成品目录）。建议按 story 维度 try/catch 并计入 changed。
- **[low/maintainability]** `17` 20 条 story id 以硬编码数组维护，新增/重命名 story 时必须同步改这个文件，且没有任何机制保证不遗漏；同时上面已经读取过 `storybook-static/index.json` 的存在性，却完全没用它的 entries。建议直接从 index.json 过滤 `type === 'story'` 生成列表（或维护成独立配置文件），把人工同步成本降到最低。
- **[low/bug]** `62` maxDelta 只比较 RGB，完全忽略 alpha 通道：一个透明像素与一个同色不透明像素会被报成“最大色差 0”，与 pixelmatch 判定出的差异相互矛盾，日志会误导排查。另外这段全图遍历与紧随其后的 pixelmatch 重复扫了同一批像素（20 张 1440×1000 图即两次全量遍历 + 两份 ImageData），可考虑只保留一次遍历或直接从 diff 结果统计。还有 `sizeChanged` 分支返回 `ratio: 1, maxDelta: 255`，最终日志会打印“100.00% 像素不同”，建议单独提示“尺寸变化”。
- **[low/bug]** `112` `address` 为 null 时（listen 已失败/已关闭）静默退化成端口 0，随后把 `http://127.0.0.1:0` 作为 SB_URL 传给 Electron 子进程，只会表现为“所有截图都是空白/加载失败”，排查成本很高。这里应当直接报错退出，而不是构造一个无效 URL。
- **[low/bug]** `115` 非 `--check`（更新基线）模式下 Electron 子进程是边截图边直接覆写 `OUT`：若中途崩溃或某个 story 渲染失败导致 code !== 0，`OUT` 里会留下“一部分新、一部分旧”的基线集合，后续 `--check` 结果不可信且难以发现。建议更新基线时同样先写入临时目录，子进程全部成功后再原子替换 `OUT`。
- **[low/bug]** `132` `server.close()` 只停止监听，不会销毁已经建立的 keep-alive 连接；Electron 渲染进程残留的连接会让事件循环继续存活（最长可达 keepAliveTimeout），在 `--check` 通过的路径上没有 `process.exit`，脚本可能延迟退出甚至挂住。建议先 `closeAllConnections()` 并 await 关闭完成。

### `scripts/check-boundaries.mjs`（6 条）

- **[high/bug]** `46` 边界检查的核心逻辑存在系统性漏检，守卫基本可以被绕过：
1. 逐行匹配且 `[^'"]*` 不能跨行，因此本仓库中大量存在的多行 import（如 `src/App.tsx:45-53` 的 `import {\n  ComposeSkeleton,\n  ...\n} from './components/Skeleton.js'`）完全匹配不到，若有人写 `import {\n  app,\n  BrowserWindow,\n} from 'electron'` 检查会直接 PASSED；同理 `import {\n  readFileSync,\n} from 'node:fs'` 也漏检。
2. 副作用导入 `import 'node:fs'` / `import 'electron'` 没有 `from`，三条正则都不匹配。
3. `import\s*\(` 前的 `(?:^|\s)` 要求前面是空白或行首，`const m = await (import('electron'))`、`f(import('node:fs'))` 这类写法漏检。
4. 三条正则用 `??` 串联，同一行若已命中前一条（例如 `import('node:fs')` 出现在一个 `import ... from '...'` 语句行里），后续模式不再尝试。
建议改为对整个文件做真正的语法解析（`es-module-lexer` 的 `scan(text)`，或 `typescript` 的 `createSourceFile` 遍历 import/export declaration），这样多行、副作用、动态 import 都能覆盖，行号也能从偏移量准确换算。
- **[medium/security]** `20` 硬编码的 Node 内置模块黑名单不完整，渲染层只要 `import 'net'`、`'http'`、`'worker_threads'`、`'process'`、`'util'`、`'events'`、`'stream'`、`'url'`、`'zlib'`、`'buffer'`、`'readline'`、`'module'`、`'assert'` 等即可绕过边界检查，而这些正是 IPC 边界/文件系统访问的主要风险面（配合 preload 暴露的 bridge 可能造成本地文件读写绕过）。建议直接用 `node:module` 的 `builtinModules` 生成规则，避免手工清单遗漏，并把 `sqlite3`/`better-sqlite3`/`@electron/remote` 等主进程专用包也纳入。
- **[medium/bug]** `43` 未剥离注释与字符串字面量，直接对源码文本做正则匹配会误报：注释里出现 `// import { ipcRenderer } from 'electron'`（说明文档、被临时注释掉的代码、TODO）都会被判定为违规并 `process.exit(1)`，让 CI 因一条注释而失败；同理 i18n 文案/测试夹具里包含 `require('node:fs')` 之类文本也会误报。建议在扫描前先去除块注释与行注释（或按上面的 AST 方案，天然只处理真实的 import/export 节点）。
- **[medium/bug]** `54` 这里与文件头声明的规则不一致：条件已经算出“既不在 src/ 也不在 shared/”，但只有路径含 `/electron/` 才报错，其余越界依赖全部静默通过——包括 `../../dist-electron/main.js`、`../../tests/...`、`../../browser-extension/...`（注意：相对路径分支 `continue` 了，`forbiddenSpecifiers` 里的 dist-electron 规则对相对导入根本不生效）。
另外 `normalized.startsWith(srcDir...)` 是纯前缀比较、缺少分隔符边界，`<root>/src-legacy/...`、`<root>/src-shared/...` 会被误认为在 src/ 内。
建议：先算一次 `const srcPath = srcDir.split(path.sep).join('/')`，用 `normalized === srcPath || normalized.startsWith(srcPath + '/')` 判断归属，并对不落在 src/、shared/ 内的相对依赖统一报“渲染层只能依赖 src/ 和 shared/”。
- **[low/maintainability]** `12` 以 `process.cwd()` 作为项目根目录会让脚本行为依赖调用位置：在子目录里直接 `node ../scripts/check-boundaries.mjs` 时，找不到 src 就直接退出（或更糟：扫到了另一个目录树）。建议以脚本自身位置推导根目录（`path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')`），或允许通过 `--root` 参数覆盖，保证任何调用方式下检查对象一致。
- **[low/bug]** `40` `walk`/`checkFile` 里所有同步 IO 都没有 try/catch：任意一个文件读失败（权限、被截断的软链接、超长行导致的内存问题）都会抛出未捕获异常，进程以原始堆栈退出，而不是输出 `[check:boundaries]` 风格的可读错误，CI 日志会很难定位是哪个文件出问题。建议对单文件读取包 try/catch，把失败信息 push 进 errors（例如 `${relative} 读取失败：${error.message}`），让一次运行能报告全部问题。

### `scripts/check-capabilities.mjs`（6 条）

- **[medium/bug]** `30` JSON.parse 的结果没有做类型校验：若 manifest.json 内容是 `null`、`"xxx"`、`[]` 这类合法但非对象的 JSON，后面 `manifest.action?.default_popup`、`manifest.manifest_version` 会对 `null` 取值直接抛 TypeError（`JSON.parse('null')` → `manifest` 为 null，`null.action` 崩溃），且这段代码在 try/catch 之外，脚本会以未捕获异常终止，而不是输出「不是合法 manifest」这类可读错误。建议在 label 之前加对象守卫。
- **[medium/bug]** `36` `popup.js` 文件名被硬编码，且只在文件恰好存在时才做语法检查：如果 popup.html 引用的脚本改名（例如 `popup-main.js`）或目录层级不同，这里 `fs.existsSync` 直接为 false，检查被静默跳过，脚本仍然 PASSED——即“popup 脚本语法”这条规则实际上不可失败。同时也没有校验 manifest 的 default_popup 页面里确实加载了被检查的脚本。建议从 popup HTML 中解析 `<script src>` 列表再逐个校验，或在 HTML 存在但找不到任何脚本时记录错误。
- **[medium/security]** `39` 按要求禁止使用 Function 构造函数做代码编译。这里用 `new Function(source)` 仅为语法检查，但存在两个问题：1）它把源码当作函数体编译，属于被禁用的字符串→代码编译路径；2）语义与真实脚本不一致——popup.js 这类文件若含顶层 `await`（MV3 支持 `type="module"` 脚本）会被误报为语法错误，而函数体内允许的 `return` 又不会在真实脚本中通过校验。建议改用 `node:vm` 的 `new vm.Script(source, { filename })`（顶部 `import vm from 'node:vm'`），只解析不构造可执行函数。
- **[medium/bug]** `54` 对来自 JSON 的 `manifest.permissions` / `manifest.host_permissions` 未做数组类型校验：若写成字符串（`"permissions": "activeTab"`），`new Set(str)` 会把它拆成单字符集合导致校验结果错误（`has('activeTab')` 恒为 false，报错信息误导）；若写成对象/数字，`new Set(...)` 或 `hosts.includes(...)` 会抛 TypeError 使整个校验脚本崩溃。建议先 Array.isArray 守卫，不合格时记录明确错误并跳过该能力校验。
- **[low/documentation]** `13` 错误文案语义反了：这里报的是 manifest 里写了白名单之外的能力，中文写成「未声明的能力」会让使用者误以为是“没有声明能力”，降低排障效率（且未对能力值加引号，含空格/空串时难以辨认）。另外 `manifestPaths` 硬编码为单个路径，但变量名与循环结构都按多扩展设计，新增扩展目录时必须改这里才会被校验，建议在 README/注释中说明或用 `fs.readdirSync` 自动发现 `*/manifest.json`。
- **[low/maintainability]** `50` allowed 列表目前是「能力白名单」，但除 `browser:capture` 之外，`network:fetch`、`model:call`、`notes:write`、`reader:quote`、`ui:panel` 声明后不触发任何权限/配置校验，能力校验对这些条目形同虚设（例如 `network:fetch` 却不申请任何 host_permissions 也能通过）。建议为每个能力建立 requirement 映射表（capability → 需要的 permissions/host_permissions），或在注释中明确说明仅 browser:capture 有额外约束，避免后续误以为已全覆盖。

### `scripts/check-docs.mjs`（5 条）

- **[medium/bug]** `4` `root` 依赖 `process.cwd()`，脚本的正确性被隐式绑定在「必须从仓库根目录执行」上。虽然 `package.json` 里以 `node scripts/check-docs.mjs` 调用（pnpm 会切到包根），但从 `scripts/` 目录直接运行、或在 monorepo/workspace 子包中调用时都会静默读到错误路径并触发上面的 ENOENT。建议以模块自身位置推导仓库根。
- **[medium/bug]** `5` 检查清单覆盖不全，存在“假通过”风险：本文件只扫 README.md 与 src/assets/user-manual.md，而仓库中还存在同源文案副本 docs/user-manual.md 与 docs/user-manual.html，它们同样会出现「✦ 改写成文章」「生成笔记」这类已过期的按钮文案；更关键的是，真正承载 UI 文案的 src/lib/locales/*.json 完全未被扫描——实测 en.json 中仍保留含禁用词「并列改列表」的 key，而下面的守卫只读 NotesPanel.tsx，因此该检查会 PASSED 而实际文案仍在漂移。建议把 docs/ 与 locales 一并纳入 files 列表。
- **[medium/maintainability]** `10` 硬编码的字符串枚举 + 纯 `includes` 匹配导致守卫脆弱：1)「并列项变列表 / 并列项改成列表 / 并列内容改成列表」三条本质是同一条规则，新增一个措辞变体就得改脚本，且仍会漏掉「并列改成列表」「并列项改为列表」等写法；2)「1.98 行高」对空格全/半角、是否写「倍」都敏感，文档里写成 `1.98行高` 或 `1.98 倍行高` 即漏检；3) 命中时只报文件名不报行号，定位成本高。建议改用带说明的正则规则表，并输出行号。
- **[medium/bug]** `17` 缺少错误处理：`fs.readFileSync` 在文件不存在/无权限/是目录时会直接抛出未捕获的 ENOENT 异常，脚本以原始堆栈崩溃，既不会给出「README.md 缺失」这类可操作提示，也不会继续检查其余文件（后面的 `docs`/`NotesPanel` 检查与汇总输出全部被跳过）。作为 `pnpm verify` 的一环，建议包一层安全读取，把失败信息并入 `errors` 统一报告。
- **[low/maintainability]** `23` 与上面的文档检查逻辑重复且规则不统一：这里单独硬编码了第三个文件路径和另一条禁用词（「并列改列表」，与 forbidden 里的三个变体是同一类文案约束），既无法复用统一报告结构，也漏掉了 NotesPanel 实际渲染的文案来源（i18n key 在 locales 里）。建议把「文件 + 禁用规则」合并成一张表驱动循环，并在此文件中为规则统一给出 `{ pattern, reason, files }` 结构，避免逐条 `if (...includes) errors.push`。

### `scripts/dev.mjs`（6 条）

- **[high/other]** `36` `shutdown` 存在进程泄漏与竞态问题：
1. `kill('SIGTERM')` 之后立刻 `process.exit(code)`，父子进程之间没有同步，日志与 flush 可能被截断，更严重的是子进程可能还没退出就无人监管了。
2. 被 kill 的是 `pnpm` 包装进程：`pnpm exec vite` / `pnpm exec electron` 会再派生真实的 vite/electron 进程，SIGTERM 默认不会传递到孙进程，终端里会残留一个继续占用 5173 的 vite 和未关闭的 Electron 窗口（下次 `pnpm dev` 直接因 `--strictPort` 失败）。
3. `electron.kill()` 时若 electron 已经退出（本函数就是被它的 `exit` 触发），无异常但也没有意义；重复调用 `shutdown` 时同样只是被 `process.exit` 掩盖。
建议以 `detached: true` 启动子进程并用 `process.kill(-child.pid, 'SIGTERM')` 终止整个进程组，并等待子进程 `exit` 后再 `process.exit`（配合一个兜底超时）。
- **[medium/other]** `6` 构建子进程缺少 `error` 事件处理，且 Promise 只监听 `exit`：
1. 如果 `spawn` 失败（如脚本路径不存在、权限问题），Node 只会在子进程上 emit `'error'`，不会 emit `'exit'`，这个 `await` 会永远挂起，`dev` 命令表现为“无输出卡死”。
2. `['scripts/build-electron.mjs']` 是相对路径，依赖执行时的 cwd（从其他目录运行 `node .../scripts/dev.mjs` 会 ENOENT）。同样第 32 行的 `electron spawn('pnpm', ['exec','electron','.'])` 里的 `'.'` 也依赖 cwd。
建议同时监听 `error` 与 `exit`，并用 `fileURLToPath(import.meta.url)` 派生脚本目录以保证路径稳定。
- **[medium/other]** `10` `vite` 子进程没有任何健壮性保护：
1. 未监听 `'error'`（`pnpm` 不在 PATH 时是未捕获异常，脚本直接以堆栈崩溃）。
2. 未监听 `'exit'`/`'close'`：若 vite 因为 `--strictPort` 端口被占用而立刻退出，下面的轮询仍会白等满 60×300ms≈18 秒才报错，而且报错原因会被掩盖成“没有按时启动”。
3. 更危险的假阳性：若 5173 上跑的是**另一个**服务（返回 200），`response.ok` 会判定“已就绪”，随后启动的 Electron 指向一个错误的 dev server。建议监听 vite 退出并中断轮询，同时校验响应内容（如包含 vite 注入的入口脚本）而不是只看 `response.ok`。
- **[medium/other]** `15` `fetch` 没有超时（AbortSignal），也没有 `res.body?.cancel()`：
1. 若 5173 上存在一个接受连接但不响应（或响应极慢）的进程，`await fetch` 会长时间挂起，整个 60 次重试循环形同虚设，脚本卡死在启动阶段。
2. 只要服务返回非 200（如 404），响应体不会被消费，长跑循环中会泄漏大量 socket，可能耗尽文件描述符。
建议 `fetch(url, { signal: AbortSignal.timeout(1000) })` 并显式 `await response.body?.cancel()` 或 `response.text()`。
- **[medium/other]** `43` 信号处理注册得太晚：从构建开始到 dev server 就绪（最长约 18 秒）这段时间内没有 `SIGINT`/`SIGTERM` 处理，此时中断脚本只终止父进程，已经启动的 vite 会成为孤儿进程继续占用端口；同时 `shutdown` 内也没有幂等保护，理论上可被重复触发。
建议把 `process.on('SIGINT'|'SIGTERM')` 提到脚本最前面，并用一个 `let shuttingDown = false` 做幂等标记。
- **[low/other]** `10` 端口 5173 与服务地址在 3 处硬编码，且与 `vite.config.ts` 的 `server.port: 5173` 四处重复；改端口时极易漏改某一处（漏改后 `--strictPort` 会让脚本以“超时未启动”这种误导性错误失败）。同一段逻辑里 `build`/`vite` 的启动也没有统一 cwd 与常量配置。
建议提取为顶部常量并支持环境变量覆盖：`const DEV_PORT = Number(process.env.DEV_PORT ?? 5173)`，URL 用模板字符串派生，同时复用到轮询、Vite 参数与 `VITE_DEV_SERVER_URL`。

### `scripts/docling-parse.py`（7 条）

- **[medium/bug]** `111` `is_noise_text` 的“短行无字母数字即噪声”判断只把 `A-Za-z0-9` 和 CJK 统一表意文字 `\u4e00-\u9fff` 视为有效文字，其它语系的正文/标题会被静默丢弃：
- 日文纯假名行（如「はじめに」「おわりに」，位于 `\u3040-\u30ff`，不在 `\u4e00-\u9fff` 区间）
- 韩文谚文（`\uac00-\ud7af`）、西里尔字母（如标题 `Введение`，8 个字符）、希腊文、泰文、阿拉伯文等
这些行既不是页码也不是符号，却因为长度 ≤20 且不含拉丁/汉字字符被判定为噪声并在主循环 `continue`，属于导入内容丢失。建议把“有效文字”改为“存在任何字母/数字类字符”（例如 `text.isalnum()` 或 `re.search(r"[\\w]", text, re.UNICODE)` 并排除纯符号），或至少显式覆盖假名/谚文/西里尔等常见区块。
- **[medium/bug]** `269` `result.document` 没有做状态校验就直接使用。Docling 的 `ConversionResult.document` 是可选字段：当 PDF 加密、损坏或流水线内部失败时，`convert()` 会返回 `status=FAILURE` 且 `document=None` 的结果，随后 `doc.iterate_items()` 抛出 `AttributeError: 'NoneType' object has no attribute 'iterate_items'`，Python 以 traceback 退出，主进程只能把这段堆栈当作“深度解析失败”展示给用户（见 docling.ts 中 `result.code !== 0` 分支）。建议显式判断 `getattr(result, "status", None)` 或 `result.document is None`，向 stderr 打印可读原因并以非 0 码（如 3）返回。
- **[low/bug]** `96` `is_page_number` 用 `[0-9ivxlcdm]{1,5}` 做 fullmatch，会把仅由罗马数字字母组成的英文单词误判为页码：`civil`、`civic`、`mill`、`mild`、`ill`、`lid`、`did`、`id`、`vim` 等全部命中（均在 5 字符内）。命中后 `is_noise_text` 返回 True，主循环直接丢弃该条目，造成独立成段的短标题/图注/索引词被删。建议收紧为：纯数字，或罗马数字只允许 `ivxlcdm` 的合法组合（如 `^(?=[ivxlcdm]+$)M{0,2}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$`），并且要求整段文本长度极短（≤4）时才算页码。
- **[low/bug]** `247` 进度回调本身没有异常保护：`getattr(event, "completed_pages", 0)` 只在属性缺失时取默认值，若 Docling 该版本事件里属性存在但为 `None`（或字段名不同、类型为字符串），`int(...)` 会抛 `TypeError`/`ValueError`。回调是在转换线程内部被调用的，异常会中断整本（可能耗时数分钟）的解析，最终导致用户看到“深度解析失败”。进度信息属于非关键路径，建议整段 `try/except Exception: pass`（或至少包住 `int()` 转换）后再 print。
- **[low/maintainability]** `333` `chapter["pages"]` 这个 set 只写入（`.add(page)`）从未被读取——输出 JSON 里每个章节只导出 `title` 和 `html`，主进程 `DoclingParseResult` 也没有对应字段。因此这是死状态，白白在整本书的迭代过程中维护一个集合。建议删除 `"pages": set()` 与 `chapters[...]["pages"].add(page)`；如果原本是想做页码定位（比如章节起止页/跳转），应把 `startPage`/`endPage` 写进输出结构，否则该功能实际未生效。
- **[low/other]** `410` 这段清理 `<ul></ul>` 的逻辑是无效代码：`<ul>` 与 `</ul>` 是在 `close_list()` / 主循环中作为**两个独立的列表元素**分别 append 的，而 `re.sub` 只在单个 part 内部匹配，永远不可能匹配到跨 part 的空列表；同时 `list_item` 分支保证 append `<ul>` 之后必然紧跟一个非空 `<li>`，所以根本不会产生 `<ul></ul>`。结果是这段正则既不生效也掩盖了真实需求（若将来出现空列表，仍需跨元素处理）。建议直接删掉，或改为先 `"\n".join(chapter["html"])` 再做一次全文正则清理。
- **[low/bug]** `419` 当使用 `--pages 1-20` 做局部解析时，`doc.pages` 只包含被转换的那一段页面，`len(doc.pages)` 会得到子集页数（如 20），而 `page-marker` 与 `picture` 的 `alt` 里用的 `item_page(item)` 仍是全书绝对页码；主进程把这个值当作 `pageCount` 存入书籍元信息，会造成阅读器的总页数/进度与正文页码标注不一致。建议以 `len(pdf_doc)`（整份 PDF 页数）为准，或把 `page_range` 起点一并写进输出结构供上层换算。

### `scripts/electron-env.mjs`（2 条）

- **[medium/bug]** `7` 仅删除 `env.ELECTRON_RUN_AS_NODE` 在 Windows 上不可靠：`{ ...process.env }` 会把变量名按其原始大小写复制成普通对象（失去 `process.env` 的大小写不敏感语义），而 Electron/Node 在 Windows 上读取该变量时是大小写不敏感的。若外部 shell/IDE 以 `electron_run_as_node`、`Electron_Run_AsNode` 等形式注入，这里的 delete 就不会命中，子进程仍会以 Node 模式启动，导致主进程 `app`/`BrowserWindow` 为 undefined（表现为难以排查的启动失败）。

建议按大小写不敏感的方式清理所有变体。
- **[low/maintainability]** `6` `extra` 既没有类型/结构校验，也没有处理 `undefined` 值：
- 若调用方传入 `{ FOO: undefined }`（常见于 `'1' : undefined` 这类三元结果），合并后 key 仍然存在，值会被下游 `spawn` 序列化为字符串 `"undefined"`，而不是“未设置”，容易造成脚本行为判断错误（例如 `THINREAD_HEADLESS` 判断）。
- 若误传非对象（字符串/数组），`{ ...process.env, ...extra }` 会展开出数字键，污染子进程环境。

建议在函数入口做一次轻量归一化/校验。

### `scripts/eval-real.mjs`（5 条）

- **[medium/bug]** `12` 非 darwin 分支把 Linux 路径当成通用回退，Windows 下会算出错误目录：Electron 在 win32 的 `userData` 是 `%APPDATA%\reading-notes`，而不是 `~/.config/reading-notes`。结果脚本在 Windows 上指向一个不存在（或被新建的空）目录，`initSettings(dataDir)` 读不到真实设置，最终只抛出 `SETUP REQUIRED：请先在设置里配置真实模型和 API Key。`，排查成本很高。另外 `'reading-notes'` 这个业务目录名在 `scripts/test-e2e-real.mjs`、`scripts/install-docling.sh` 里重复硬编码，建议抽成共享常量/函数（例如放进 `electron-env.mjs` 的 `resolveDefaultDataDir()`），Linux 分支同时兼容 `XDG_CONFIG_HOME`。
- **[medium/other]** `15` 这里默认把评测进程指向用户“线上” userData 目录，与同类的 `test-e2e-real.mjs`（`main.ts` 里 `isRealE2e` 分支会 `mkdtempSync` 到临时目录）不一致：`--eval-real` 在 `main.ts` 里直接 `initSettings(dataDir)` + `runRealEval(dataDir)`，会读取真实设置里的 API Key 并调用真实模型（产生 token 费用），同时把 `eval-real-<时间戳>.json` 写进用户真实数据目录且不清理。另外 `electronPath`（异常安装时可能不是字符串）与 `dataDir` 是否存在都没有前置校验，`spawn` 同步抛错不会被 `child.on('error')` 捕获。建议：默认使用临时目录（或要求显式设置 `THINREAD_DATA_DIR` 才允许跑真实数据），并在 spawn 前校验 `typeof electronPath === 'string'` 与 `fs.existsSync(dataDir)`，给出明确错误信息。
- **[medium/bug]** `16` 进程生命周期处理不完整：脚本只 `spawn` 不 `detached`，也没有转发 SIGINT/SIGTERM。终端 Ctrl+C 恰好会给整个前台进程组发信号所以看起来正常，但 CI 取消 / `pnpm` 包装层发送 SIGTERM 时，只有本脚本退出，Electron 主进程及其 Helper 子进程会成为孤儿继续运行，并持续调用真实模型消耗 token。超时分支同理：`child.kill('SIGKILL')` 只杀主进程，Helper 进程可能残留；若子进程处于不可中断状态迟迟不触发 `exit`，下面的 Promise 永不 resolve，脚本会无限挂起。建议加上 `process.on('SIGINT'|'SIGTERM', () => child.kill('SIGTERM'))`，并在超时后加一个兜底定时器（如 5s 后强制 `resolve(124)`）。
- **[medium/bug]** `20` 超时预算与内部超时不匹配：`runRealEval` 串行跑 3 个 fixture，每个 `AbortSignal.timeout(180_000)`，理论上限已达 540s，再算上 Electron 启动与报告写入，600s 几乎必然在慢网络下被提前 SIGKILL，导致已完成的评测结果整段丢失。另外超时被杀时 `exitCode` 为 `null`，`resolve(exitCode ?? 1)` 与真实评测失败返回同一个 1，调用方无法区分“超时”和“评测不通过”（只有 console.error 里一句提示）。建议把超时值提到可由环境变量覆盖（如 `THINREAD_EVAL_TIMEOUT_MS`，并设成 ≥ 3×单 fixture 超时 + 余量），超时时用独立退出码（例如 124）。
- **[medium/maintainability]** `25` 本文件与 `scripts/test-e2e-real.mjs` 除启动 flag（`--eval-real` / `--e2e-real`）、日志前缀和超时数值外几乎逐行相同（dataDir 推导、spawn 选项、超时 kill、error/exit 收敛、`process.exit(code)`）。这类复制会让后续修复（如 Windows 路径、信号转发、退出码语义）只改一处而漏掉另一处，而两个脚本都会启动真实 Electron 并消耗真实模型额度，行为必须一致。建议抽公共函数，例如 `runElectronReal({ flags, tag, timeoutMs })` 放到 `scripts/electron-env.mjs` 或新建 `scripts/run-electron.mjs`，本文件只保留 `{ flags: ['--eval-real'], tag: 'eval-real', timeoutMs: 600_000 }`。

### `scripts/i18n-inventory.mjs`（7 条）

- **[medium/bug]** `20` 逐行扫描（`lines` + 单行 `matchAll`）会让本清单系统性失真，与“估算 i18n 工作量”的目标冲突：
1. **跨行模板字符串完全漏扫**：`STRING` 要求开闭引号在同一行，多行反引号文案（示例文案、分享卡片正文等）一条都统计不到，且中间行内容还会与相邻引号错配产生伪字符串。
2. **JSX 文本节点完全不在范围内**：`<p>确定</p>` 或换行书写的子元素文本没有被引号包裹，直接被忽略。
3. **注释过滤只是启发式**：块注释中间行里的引号文案（如 ` * 例如 “开始阅读”`）仍会被计入，而 `//` 只命中紧邻一行的行尾注释。

建议：先对整文件做注释剥离（保留换行以维持行号），再对全文 `text.matchAll(STRING)`，并额外用 JSX 文本节点规则（或借助 TS/AST 解析器）补齐未加引号的可见文案，同时补一个针对该脚本的 tests/ 用例锁定统计口径。
- **[medium/bug]** `31` `t(` 的判定过于宽松，会产生双向错误：
1. **漏统计**：任何名字以 `t` 结尾的调用都被当成已翻译。实际代码中 `ctx.fillText('页边 · ThinRead', ...)`（src/lib/xhs-carousel.ts:738）以及 `emit(`、`alert(`、`format(`、`countUnit(` 这类同行情形都会被误跳过，而这些正是画布/提示文案的重灾区。
2. **重复统计**：Prettier 换行后 `t(` 与字符串不在同一行时判不出来，例如 src/components/Library.tsx:227 `{t(` + 228 行中文、CompareModelDialog.tsx:47，这些已迁移文案仍被计入“待翻译”，清单会高估工作量。

建议：用带词边界和空白容忍的正则匹配独立标识符 `t`，并且不要只看当前行前缀（配合下面的全文扫描改造，判断字符串起始位置前最近的调用栈）。
- **[medium/maintainability]** `69` 脚本行为完全依赖进程 CWD：`ROOTS = ['src']`、`fs.mkdirSync('docs')` 与 `'docs/i18n-inventory.json'` 都是相对路径，若不在仓库根目录执行（或将来被其它脚本/子进程调用），会静默扫描错误目录并把 docs 写到别处；同时输出路径在写文件与 console.log 里重复硬编码两次，改一处漏一处。

建议基于 `import.meta.url` 解析仓库根目录，并把扫描根、输出目录、输出文件名抽成常量统一引用：
```js
import { fileURLToPath } from 'node:url'
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(REPO_ROOT, 'docs')
const OUT_FILE = path.join(OUT_DIR, 'i18n-inventory.json')
```
- **[low/bug]** `18` `file.endsWith('lib/i18n.ts')` 使用正斜杠硬拼路径，而 `file` 由 `path.join` 生成：在 Windows 下是 `src\lib\i18n.ts`，该排除条件失效，i18n 自身文件里的中文（以及 `reading-notes-locale` 等 key）会被当成待翻译文案写进清单。同理，`byFile` 的 key 会带平台分隔符，导致 CI（macOS）与本地（Windows）产出的 JSON 结构不一致、无法 diff。

建议归一化后再比较，并把排除清单抽成常量（可考虑同时排除 `src/lib/locales/`）。
- **[low/other]** `19` 读写单文件没有任何容错：`readdirSync`/`readFileSync` 一旦遇到权限问题、断裂的符号链接或被占用的文件就抛异常，整个盘点任务中断且不产生任何输出（`walk` 也没有递归深度/软链保护）。建议对 `scanFile(full)` 包一层 try/catch，把失败文件收集到 `report.errors` 里并在末尾 console.warn，保证清单“尽力产出”。
- **[low/maintainability]** `28` `prefix` 上一行已经调用过 `.trimEnd()`，因此 `prefix.endsWith('t( ')`（要求以空格结尾）**永远不可能为真**，属于不可达的死条件；`endsWith('//')`、`endsWith('*')` 同理只能匹配注释紧邻行的极端情况。建议直接删掉这个多余分支（若采纳上一条建议的正则写法，`\s*$` 已覆盖 `t( '...'` 的写法）。
- **[low/test]** `32` 该行是**不可达逻辑（死代码）**：上面的 `if (!value || !CJK.test(value)) continue` 已经保证 `value` 至少含有一个 U+3400–U+9FFF 字符，而该区间内全部是 Lo（汉字）或 So（卦象符号），既不属于 `\d` 也不属于 `\p{P}`，所以 `^[\s\d\p{P}]+$` 恒为 false。

如果原意是过滤“只有标点/数字”的噪音，应该把这个判断移到 CJK 判断之前（或改为对整串做“无汉字则跳过”）；否则请删除，避免误导后续维护者以为存在该过滤。

### `scripts/install-docling.sh`（5 条）

- **[high/bug]** `-` Linux 分支的默认数据目录与应用侧的 Docling 发现逻辑不一致：`electron/parsers/docling.ts` 的 `candidatePythons()` 只查找 `dataDir`（主进程传入的是 Electron userData，Linux 上为 `~/.config/reading-notes`）和 macOS 硬编码路径；仓库里 `scripts/eval-real.mjs`、`scripts/test-e2e-real.mjs` 在 Linux 上也统一用 `~/.config/reading-notes`。把 venv 装到 `${XDG_DATA_HOME:-~/.local/share}/reading-notes` 会出现“脚本提示安装完成，但应用里始终显示未安装 Docling”的静默失败。

建议与 userData 对齐，或在安装结束后校验并明确提示 `THINREAD_DOCLING_PYTHON`。
- **[medium/bug]** `9` `PYTHON` 环境变量覆盖路径跳过了全部校验：既不 `command -v` 检查存在性，也不做 3.10+ 版本检查。若用户设置了一个不存在的 `PYTHON`，第 26 行的 `$($PYTHON --version 2>&1)` 失败会被 `echo` 吞掉（命令替换退出码不作为 `echo` 的退出码，`set -e` 捕获不到），只会打印一行空的“使用  安装…”然后报出难以理解的 Python 错误；若设置了 3.8/3.9 这类旧版本，则会装上一个应用侧无法使用的 venv。建议把“存在性 + 版本”校验抽成函数，对外部传入的 `PYTHON` 同样执行。
- **[medium/bug]** `27` venv 创建与 pip 调用缺少前置检查和失败清理：
1. Debian/Ubuntu 等系统未安装 `python3-venv` 时，`python3 -m venv` 会创建一个没有 `bin/pip` 的半成品目录，紧接着的第 28 行会抛出 “No such file or directory: .../bin/pip”，用户看不到可操作的提示（应提示安装 python3-venv / 换用 python.org 版本）。
2. `set -e` 下任何一步失败都会残留不完整的 venv，而主进程 `candidatePythons()` 只要看到 `docling-venv/bin/python` 存在就会使用它，于是出现“检测到 venv 但 import docling 失败”的混乱状态；下次重跑又复用这个坏 venv。建议先校验 ensurepip 可用，并在失败时清理目录。
- **[medium/maintainability]** `29` `pip install docling` 不固定版本，而 `scripts/docling-parse.py` 依赖具体内部 API（`docling.datamodel.pipeline_options.HeadingHierarchyOptions`、`PdfPipelineOptions`、`PdfFormatOption` 等）。docling 迭代较快，装到未验证的新大版本后，安装脚本会“成功”，但真正解析 PDF 时才在运行时抛 ImportError/AttributeError，用户损失了一次深度解析的时间。建议按当前验证通过的版本写上限约束，并在安装末尾用 venv 里的 python 实际 import 一次作为验收。
- **[low/documentation]** `31` 这条提示与实际执行链路不符：本脚本只安装依赖，不会下载版面模型；模型是在应用内运行 `docling-parse.py` 时才由 huggingface_hub 下载的，在“运行本脚本前”`export HF_ENDPOINT` 对脚本本身没有作用。同时 `electron/parsers/docling.ts` 的 `doclingEnvironment()` 在缓存缺失时已自动注入 `hf-mirror.com`，而用户若从 Finder 启动页边，终端里 export 的变量根本不会被继承。建议改为准确指引（例如提供 `--download-models` 预下载步骤，或说明需在启动应用的环境中设置）。

### `scripts/pdf-ocr.swift`（5 条）

- **[high/bug]** `111` 渲染失败会静默丢页，但进程仍以 0 退出。`autoreleasepool` 里的 `return` 只是跳过当前页（不是提前结束循环），既没有 stderr 记录，也没有在输出中标记该页失败；而调用方 `parseScannedPdf` 在 `code === 0` 时直接 resolve，并且不会校验 `pages.length` 是否等于 meta 里的 `rangePages`。因此一旦某页渲染失败（page 为 nil、`NSBitmapImageRep` 因尺寸过大返回 nil、JSON 序列化 `try?` 失败），用户会得到一本“看起来完整”但中间缺页的书，属于静默内容丢失。建议统计失败页数并在结尾以非 0 退出码（或输出 `{"page":n,"error":...}` 行）显式暴露，至少向 stderr 写明哪一页失败。
- **[medium/performance]** `115` 渲染位图尺寸无上限，存在 OOM 风险。固定 `scale = 2` 直接乘上 mediaBox 点数，大幅面页面（工程图/长图，如 4000×3000 pt）会生成 8000×6000 的 RGBA 位图（单页约 190 MB），再叠加 `rep.cgImage` 与 Vision 内部副本，很容易被系统 kill；由于整个 PDF 是单进程顺序 OCR，进程被杀会导致前面已 OCR 并打印的页面全部作废（调用方按非 0 退出码直接 reject）。建议按最长边上限（例如 2000~2600 px）反算 scale，把 width/height 都做 clamp；Vision 的识别精度也远高于该像素需求，clamp 不会带来质量损失。
- **[low/security]** `31` 封面缩放对畸形 mediaBox 没有保护。`scale = 600 / width` 只约束了宽度，高度按页面纵横比等比放大：若 PDF 的 mediaBox 是畸形/恶意构造的窄长页面（如 1×10000 pt），会得到 600×6,000,000 的请求尺寸，`page.thumbnail(of:for:)` 会尝试分配超大位图导致内存暴涨/进程被杀（`extractPdfCover` 虽有 60s 超时兜底，仍会造成长时间卡顿）。建议对最终 size 的宽、高分别设置绝对上限（如 4096 px），超出时按比例再缩一次。
- **[low/documentation]** `51` usage 提示与实际接口不一致：本脚本还支持第 4、5 个参数（startPage、endPage，见下方 `args[3]`/`args[4]`），另有 `cover <pdf> <png>` 子命令。出错时打印的用法会误导排查。建议改为 `usage: pdf-ocr.swift <pdf> <max-pages> [start-page] [end-page] | cover <pdf> <png>`。
- **[low/bug]** `79` 递归遍历书签没有深度/节点上限。`outlineRows` 对 `document.outlineRoot` 做无限制深度递归，而 PDF 树结构来自外部文件：畸形或恶意构造的书签（自引用父子关系、极深嵌套）会造成无限递归 → 栈溢出崩溃，同时 `rows` 也可能无界增长使 meta 单行 JSON 过大。建议加一个最大深度（例如 32）与最大条目数上限，超限时停止递归。

### `scripts/pdf-page.swift`（5 条）

- **[high/bug]** `30` 两处运行时派生值的强制解包存在可触发崩溃，且像素尺寸没有任何上限校验：
1) `Int(bounds.width * scale)`：若损坏/恶意 PDF 的 MediaBox 为 NaN、inf 或超大值，CGFloat→Int 转换会直接 trap（fatalError），进程崩溃；即便正常，超大页面（如图纸/海报类 PDF）× 2 也会分配数 GB 位图导致 OOM。
2) `NSBitmapImageRep(...)!` 在尺寸非法/内存不足时返回 nil，这里直接 `!` 崩溃。
同仓库的 `scripts/pdf-ocr.swift:118-131` 已用 `guard let` 处理，本文件应保持一致：先校验 bounds 有限并 clamp 到安全上限，再用 guard let，失败走 stderr + 非 0 退出码。
- **[medium/bug]** `12` OCR/`handler.perform` 失败被静默吞掉：`scripts/pdf-page.swift` 使用 `try?` 后仍输出空 stdout 并以 0 退出，`scripts/pdf-ocr.swift` 的 catch 直接返回空串。调用方会把真实 OCR 故障误判为空白页或无文字，建议在失败时写 stderr、以非 0 退出或在 payload 中标记错误。
- **[medium/bug]** `35` `NSGraphicsContext(bitmapImageRep:)` 可失败；若赋值后 `NSGraphicsContext.current` 为 nil 仍强制解包 `current!`，会直接崩溃。`scripts/pdf-page.swift` 与 `scripts/pdf-render.swift` 均存在此问题，单页失败可能升级为整进程退出。应 guard/optional binding 获取上下文，失败时走 stderr 并以非 0 退出。
- **[medium/bug]** `40` PNG 写出失败被 `try?` 忽略：`scripts/pdf-page.swift` 写 output.png 失败仍继续并 exit 0；`scripts/pdf-render.swift` 写文件失败仍打印路径并以 0 退出，调用方会误认为成功。应捕获错误、写 stderr，并在存在失败时以非 0 退出。
- **[low/bug]** `22` 文档打不开、页面越界（pageNumber > document.pageCount）、加密 PDF 未解锁这三种情况都被合并成同一句 "cannot open pdf page" + exit(1)，调用方 `electron/ai/lab.ts:1120` 会把详情直接拼进用户提示，排查时无法区分“文件损坏”和“请求了不存在的页”。建议分别输出并在越界时提示总页数（可用不同 exit code，便于上层映射文案）。

### `scripts/pdf-render.swift`（5 条）

- **[medium/bug]** `24` `pdf-render.swift` 的 scale/quality 与 PDF bounds 均未做数值校验：`Double("nan")`/`Double("inf")` 可解析，`Int(bounds.width*scale)` 在 NaN/Inf 下运行时 trap；quality 不在 0...1 时 JPEG 编码行为未定义；MediaBox 过大还会请求数十亿像素位图并导致 OOM 或初始化失败。应对 scale/quality clamp/过滤非有限值，并对位图尺寸做有限性和像素上限校验。
- **[medium/bug]** `55` stdout 是管道且调用方 `spawn(..., stdio: ['ignore','pipe','pipe'])` 只给 stderr 挂了 data 监听、从未读取 stdout。`figurePages` 没有页数上限（pdf.ts:129 会把整本书所有含图页一次性传入），macOS 管道缓冲约 64KB，写满后子进程会在 `print` 上阻塞，最终被超时 kill，整批渲染判定失败。这里要么不要输出到 stdout（stderr 已不被消费则需一并调整调用方），要么改用可被消费的方式。
- **[low/other]** `19` `try?` 忽略目录创建失败，后续每一页的写入都会连锁失败且没有任何诊断信息，最终退出码仍是 0（见下面 write 处的说明）。这里应显式处理错误并直接退出。
- **[low/performance]** `27` 每页都会创建位图和大量 AppKit/CoreGraphics 临时对象，而脚本没有显式的 `autoreleasepool`。调用方可能一次传入整本书的插图页（数百页），autoreleased 对象会持续累积造成内存无上限增长，进而放大 `NSBitmapImageRep` 初始化失败的概率。建议把循环体抽成函数并用 `autoreleasepool { render(page:) }` 包裹（注意 pool 闭包内不能用 `continue`，需改为 `return`）。
- **[low/maintainability]** `28` 页码非法/越界时全部静默 `continue`：`compactMap` 会丢弃形如 "3 " 之外的非法 token，超出 `document.pageCount` 的页也只是跳过，既没有 stderr 提示也没有非 0 退出。结果是「请求 200 页、只出 3 页」与「完全成功」在调用方看来无法区分，排查困难。建议对照 `document.pageCount` 校验并把跳过项写到 stderr。

### `scripts/round-icon.swift`（4 条）

- **[high/bug]** `11` `cropRect` 把 72/880/952 这些像素坐标硬编码为“源图一定是 1024×1024”，但这里从未校验 `cg.width`/`cg.height`。`cgImage(forProposedRect:)` 返回的是底层 rep 的原生像素尺寸（`proposed` 回写的是 point 尺寸，与像素尺寸在 DPI≠72 或存在多倍图 rep 时并不一致）。一旦源图是 512/1254 等其它尺寸，`cropping(to:)` 会把矩形裁剪到图像边界内，返回一张尺寸/位置都错误的子图，随后被拉伸填满 824×824 圆角区，脚本照样打印 “wrote ...”，最终打进 app bundle 的图标是错的（静默产物损坏，而非崩溃）。建议显式校验像素尺寸，或按比例计算裁剪框。
- **[medium/bug]** `4` 直接用下标读取 `CommandLine.arguments[1]`/`[2]`：当脚本被漏传参数调用（手动执行、CI 步骤变更、build 脚本拼接出错）时，进程会以 “Swift runtime failure: Index out of range” 崩溃，且没有任何用法提示，排查成本高。建议在读取参数前先校验数量并打印用法后以非零码退出。
- **[medium/bug]** `32` 没有校验 `NSGraphicsContext(bitmapImageRep:)` 是否创建成功。若返回 nil，`NSGraphicsContext.current` 仍为 nil，后续 `NSColor.clear.setFill()`、`NSRect(...).fill()`、`path.addClip()`、`cropped.draw(...)` 在 AppKit 中都是静默空操作（`current?.imageInterpolation` 的可选链也会直接跳过），脚本不会报错，仍会写出全透明的 `build/icon.png` 并打印成功——打包图标不可见且只在启动后才被发现。建议 guard 住 context，并在写盘前对 rep 做一次非空像素抽查。
- **[low/bug]** `43` 顶层 `try` 抛出时只有系统默认的 `Error Domain=NSCocoaErrorDomain Code=4 …` 这类信息，不会指明是 `dst` 的哪个路径失败（目录不存在/只读卷/权限不足都很常见，例如 `build/` 目录尚未创建时就运行本脚本）；同时非原子写入在打包中断时可能留下半截 PNG。建议捕获错误并附带路径信息，使用 `.atomic` 写入。

### `scripts/run-tests.mjs`（6 条）

- **[medium/bug]** `7` `sourceDir`/`outDir` 是相对当前工作目录的路径：脚本只能通过 `npm test`（cwd=仓库根）间接执行，一旦直接 `node scripts/run-tests.mjs`（或在 CI 中 cwd 不是根目录）就会在 `fs.readdirSync('tests')` 处抛出 ENOENT 原始堆栈，而不是可读提示。另外 `tests` 目录不存在时也没有前置校验。建议基于 `import.meta.url` 解析仓库根，并对 `readdirSync` 做存在性检查后给出友好错误。
- **[medium/performance]** `23` 约 90+ 个测试入口被串行 `await build()`，每个都是独立、无依赖的 bundle 任务，串行执行会让 `npm test` 的构建阶段耗时线性放大（esbuild 本身支持并发）。同时构建失败时 esbuild 抛出的错误没有带上是哪个 entry，只会以未处理的 Promise rejection 形式打印堆栈，定位困难。建议用 `Promise.all`（必要时限制并发）并包装错误信息。
- **[medium/bug]** `39` `spawn` 只监听了 `exit`，没有监听 `error`：若子进程启动失败（ENOENT、参数超限、EMFILE 等），`error` 事件会以未捕获异常终止父进程，退出码不可控；同时当测试进程被信号杀死（`code === null`）时这里统一返回 1，日志里看不出是 OOM/被 kill 还是断言失败，容易误判为“普通测试失败”。建议补 `error` 监听并在 signal 终止时打印原因。
- **[low/test]** `14` 只匹配顶层 `*.test.ts`：`tests/` 下已存在 `pdf-viewer-smoke.js` 这类用例不会被执行；将来新增子目录（如 `tests/e2e/*.test.ts`）或用 `.test.mts`/`.test.js` 命名的文件也会被静默跳过，容易出现“全绿但其实没跑”的假阳性。建议改为递归扫描 + 显式扩展名白名单，并打印实际执行的用例数量。
- **[low/maintainability]** `32` externals 列表在此处硬编码，且与 `scripts/build-electron.mjs` 的同名配置不一致（此处缺 `@huggingface/transformers`、`onnxruntime-node`）。当前 `tests/` 未引用 `electron/semantic.ts` 所以侥幸可用，但任何测试一旦间接引入语义索引/OCR 相关模块，esbuild 就会尝试打包原生/ONNX 模块导致构建失败或产物异常。建议抽成共享常量（如 `scripts/externals.mjs`）统一维护。
- **[low/maintainability]** `36` `outputs` 与 `entries` 一一对应却用两次遍历维护，且文件名转换逻辑 `entry.replace(/\.ts$/, '.cjs')` 与后面 `path.join(outDir, ...)` 分散在两处，重命名规则变更时容易漏改。建议提取 `outfileFor(entry)` 辅助函数，保证“打包产物路径”和“传给 node --test 的路径”始终一致。

### `scripts/shots/compose.js`（8 条）

- **[high/bug]** `1` 两处 `?.click()` 都是「找不到就静默跳过」，但结尾无条件 `return {ok:true}`：若 `.book-card` 尚未渲染或「成书」按钮没匹配上，脚本实际停留在书架页，调用方（截图/CI）却把它当成成功，产出一张错误页面的截图且不会报警。建议把元素取到变量后显式断言，缺失时 `throw` 或返回 `{ok:false,error}`，并用 try/catch 包住整段（当前异步流程完全没有错误处理，任何异常都会变成无语义的 unhandled rejection）。

```suggestion
const book=document.querySelector('.book-card');if(!book)return{ok:false,error:'未找到 .book-card（书架未渲染）'};book.click();
```
- **[high/bug]** `1` 用固定 `await d(1000)/d(1400)` 代替条件等待不可靠：成书页是懒加载挂载的（locale 里就有「正在加载成书页…」），1400ms 在冷启动、CI 慢机或首次合并任务排队时不够，截图会拍到骨架屏；反之机器快时白等。同仓库 tests/ui-smoke.js:529 已经用 `waitFor(()=>document.querySelector('.compose-view'))`，这里应对齐：轮询目标节点出现后再继续，并设置超时抛错。
- **[high/bug]** `1` **静默失败：无论步骤是否成功都返回 `{ok:true}`**。三处 `?.click()` 在元素找不到时直接跳过（无异常、无标记），末尾仍返回 `{ok:true}`，调用方（截图流水线）无法区分“成书流程真的走完了”和“一个按钮都没点到”，最终只会产出一张内容错误却“成功”的截图。建议按 `tests/ui-smoke.js` 的做法引入 `waitFor`/`assert`：每个关键节点找不到就 `throw new Error('未找到成书按钮')`，或至少返回 `{ok:false, missing:[...]}` 并把 `ok` 与实际步骤结果绑定。

```suggestion
const notFound = []
const clickSel = (sel) => { const el = document.querySelector(sel); if (el) el.click(); else notFound.push(sel); return !!el }
const clickText = (sel, label) => { const el = [...document.querySelectorAll(sel)].find(b => b.textContent.trim() === label); if (el) el.click(); else notFound.push(`${sel}:${label}`); return !!el }
...
return { ok: notFound.length === 0, missing: notFound }
```
- **[high/bug]** `1` **选择器会命中骨架屏占位卡片，固定 sleep 也不是真正的就绪判定**。`Library.tsx` 加载中渲染的是 `<article className="book-card sk-book-card" aria-hidden="true">`（无 onClick），因此 `document.querySelector('.book-card')` 在骨架期点到的是占位卡，不会进入阅读器；随后 1000ms 内若数据未加载完，`成书` 按钮也不存在，整条链路静默失效。建议排除骨架并显式等待目标出现：`.book-card:not(.sk-book-card)`，并用轮询等待（如 `while (!document.querySelector(...)) await d(80)` 带超时）替代裸 sleep。
- **[medium/bug]** `-` 无条件删除 `.inline-notice,.update-banner,.toast` 会把失败证据一起抹掉：成书页的报错（例如 electron/ipc.ts:2925 抛出的「这本书还没有读薄稿…」）正是渲染成这类提示节点的，先删节点再 `return {ok:true}` 等于把「报错页」洗成一张干净的成功截图，问题被彻底掩盖。建议先收集这些节点的文本，若包含失败/错误关键字则返回 `ok:false` 并把文本带出去，再执行清理。
- **[medium/other]** `1` 硬编码中文 UI 文案 + 选择器范围过宽，两处都会导致脚本失效：
1) `'成书'` 是 i18n key（src/lib/locales/en.json 映射为 "Compose"），切到英文界面后 `textContent.trim()==='成书'` 永远匹配不到，脚本静默走偏（见上一条问题）。
2) `document.querySelectorAll('button')` 在全 DOM 范围内匹配第一个同名按钮，可能命中对话框/引导弹层里的同名按钮（OnboardingDialog、SearchDialog 都有「成书」文案）；tests/ui-smoke.js:539 是限定在 `.topbar button` 内的。建议限定作用域并兼容双语文案，或改用稳定的 data 属性选择器。
- **[medium/maintainability]** `1` **硬编码与重复代码，可维护性差**：
1. `'成书'` 按可见文案匹配，一旦 i18n 切换语言或文案微调即失效（应改用 `data-testid`/`aria-label` 或从 locale 常量取文案）；`1000`/`1400` 这类延迟、`.inline-notice,.update-banner,.toast` 这类选择器都是散落魔数。
2. 与同目录 `reader.js`/`share.js`/`lab.js`/`xhs.js` 高度重复（同样的 `d()`、同样的点书卡、同样的清 toast），建议抽成 `scripts/shots/_helper.js` 暴露 `delay/waitFor/clickByText/dismissNotices`。
3. 整段压成一行、标识符为 `d/r/b/e/ms`，且没有任何注释说明脚本用途与前置条件，排障成本很高；也缺少 try/catch，中途抛错时错误信息不可读。
- **[low/maintainability]** `1` 重复代码与可读性：scripts/shots/ 下 7 个脚本（compose/lab/library/reader/share/stats/xhs）逐字复制了 `d(ms)` 延时、`.book-card` 点击进入、notice 清理和 `{ok:true}` 收尾这套样板，且整体压成一行、无注释、无文件结尾语句分号，任何约定变更（例如选择器改名、i18n 文案匹配）都要改 7 个文件。建议抽出共享 helper（如 scripts/shots/helpers.mjs 提供 wait/expect/clickByText/clearNotices），注入时通过构建或字符串拼接内联，让单文件保持可读的多行格式。

### `scripts/shots/lab.js`（9 条）

- **[high/bug]** `-` 【静默失败 / 假阳性结果】整条流水线全部依赖可选链 `?.click()`：任意一步目标元素没找到（页面未加载完、DOM 结构变更、文案改动）时点击会被静默跳过，但脚本最后仍然无条件 `return {ok:true}`。调用方（截图校验工具）据此判定成功，实际产出的是错误画面（例如仍停留在书架页的截图），属于典型的“测试假绿”。

建议：把每一步的查找结果收进变量并断言存在，失败时返回 `{ok:false, step}`；同时对 async IIFE 内可能抛出的异常加 try/catch，避免返回的 Promise 被 reject 后无人处理（unhandled rejection）。
- **[high/bug]** `-` **脚本没有错误处理，且 `ok:true` 恒为成功（假阳性）**：每一步都用 `?.click()` 静默降级，任一选择器/按钮找不到时不会报错、也不会中断，脚本仍旧等待 3.5s 后返回 `{ok:true}`，最终产出的是一张流程根本没跑通的“成功”截图。建议对每一步做断言并在失败时返回上下文，例如：
```js
const clickIf=(sel,txt)=>{const n=[...document.querySelectorAll(sel)].find(b=>b.textContent.trim()===txt);if(!n)throw new Error(`未找到按钮 ${sel} / ${txt}`);n.click();};
try{ ...全部步骤... return {ok:true} }catch(e){ return {ok:false,error:String(e)} }
```
至少也应 `return {ok,steps}` 记录每步命中情况。
- **[medium/test]** `-` 【固定延时导致的脆弱性】900 / 900 / 500 / 3500 这些毫秒数是硬编码的经验值（魔法数字），假定“页面/流程一定在这个时间内完成”。在 CI 机器负载波动、AI 运行（“双人播客”需要真实跑一次生成）耗时不定时，3500ms 很可能截到 loading 中间态；反之在快速环境下又白白拉长整个 shots 套件时间。

建议：改为轮询等待可观测的完成条件（目标节点出现、运行状态类名变为 done、文本不再为 loading），并设置超时上限；等待逻辑抽成共享 helper 供 scripts/shots/ 下其他脚本复用。
- **[medium/maintainability]** `-` 【硬编码业务文案做选择器 + 全局作用域匹配】这里用按钮可见文案 `'工作台'`/`'双人播客'`/`'运行'` 作为定位条件，且 `'工作台'` 的搜索范围是整个文档的所有 `button`（`.querySelectorAll('button')`），很容易命中弹窗/卡片里的同名按钮而点错目标；同时这些文案与 src/locales 中的 i18n 条目强耦合，一旦文案微调或切换语言，脚本就会静默失效（叠加上一条评论的可选链问题，直接变成假绿）。

建议：为这些关键交互节点补 `data-testid`（如 `data-testid="nav-workbench"`、`"lab-item-双人播客"`、`"lab-run-btn"`），脚本按 testid 精确查找；若必须按文案匹配，也应限定在导航容器内并从 locales 常量导入文案。
- **[medium/bug]** `-` 【直接 remove DOM 节点与 React 托管冲突】`.inline-notice,.toast,.update-banner` 这些提示节点是渲染进程 React 树管理的真实节点，用 `e.remove()` 绕过 React 直接从 DOM 摘除后，如果组件随后再次更新（toast 队列继续派发、更新横幅轮询到新版本）并对同一父容器执行 insertBefore/removeChild，React 会抛 `NotFoundError: The node to be removed is not a child of this node`，导致截图页在拍摄瞬间崩溃或白屏。

建议：不要销毁节点，改为注入样式把它们隐藏，例如给 `document.documentElement` 加一个 `data-shot-hide-notices` 属性并配套 `display:none` 规则，或 `el.style.setProperty('display','none','important')`，保持与 React 虚拟 DOM 的一致性。
- **[medium/maintainability]** `-` **固定 sleep 轮询（flaky）+ 重复代码**：900/900/500/3500ms 的硬编码等待既不可靠（冷启动/低性能机器或 AI 运行未完成时就抢跑截图），也拉长了执行时间；应改为“等待目标节点出现”的轮询/`MutationObserver` 辅助函数，例如 `const waitFor=(pred,timeout=8000)=>...`，并给超时一个明确错误。此外 `const d=(ms)=>new Promise(r=>setTimeout(r,ms))` 与 `.inline-notice,.update-banner,.toast` 的清理逻辑在 `scripts/shots/` 下 7 个脚本（library.js / reader.js / share.js / stats.js / xhs.js / compose.js）中逐字重复，建议抽成 `scripts/shots/_util.js` 共用。
同时整条语句压缩为一行、变量名 `d/r/b/e` 无语义、无任何注释说明“本脚本截取的是工作台→双人播客→运行的结果态”，维护成本很高，建议展开为多行并加文件头注释。
- **[medium/bug]** `-` **硬编码中文 UI 文案，切换语言即失效**：'工作台'/'双人播客'/'运行' 都是 i18n key（见 `src/lib/locales/en.json`："双人播客": "Two-host podcast"），用 `textContent` 精确比较中文意味着在英文语言环境下 `find` 返回 undefined，配合上一处的 `?.` 静默跳过。另外 `[...document.querySelectorAll('button')].find(...==='工作台')` 全局匹配任意按钮，作用域过宽，易命中其他容器里的同名按钮。
建议：① 把文案抽成脚本顶部的常量数组（集中管理，便于文案变更时一处修改）；② 优先用稳定的 `data-testid` / 具体容器作用域选择器（如 `.lab-rail-group button` 这样）而不是全局 button 文本匹配。
- **[low/maintainability]** `-` 【重复代码 / 可读性】`const d=(ms)=>new Promise(r=>setTimeout(r,ms))`、`find(button by text)`、隐藏提示条这几段逻辑在 scripts/shots/ 下的 7 个脚本中逐字重复（reader.js、stats.js 等），且本文件把整个流程压缩成一行，任一环节出问题都难以定位。

建议：抽取 `scripts/shots/_helpers.js`（sleep / waitForElement / clickByText / dismissNotices / 统一返回 `{ok,step,error}`），各脚本只保留流程定义；同时取消单行压缩写法，改为正常多行格式便于 diff 与断点调试。
- **[low/maintainability]** `-` **截图前无条件删除提示元素会掩盖失败证据**：`.toast` / `.inline-notice` 既可能是无干扰的运营提示，也可能是运行失败时的错误提示（例如 lab 运行报错的 toast）。当前实现把它们一律 `remove()` 后才返回 `ok:true`，等于在留档截图里抹掉了唯一的失败线索。建议：先把这些节点的 `textContent` 采集进返回值（`{ok, notices}`），再决定是否移除，或只移除白名单里的推广类横幅（`.update-banner`）。

### `scripts/shots/library.js`（7 条）

- **[medium/maintainability]** `-` 硬编码业务选择器 + 魔法数字，且与其他截图脚本重复：
1. `'.inline-notice,.update-banner,.toast'` 这串选择器与 src/components/*（ContentView、NotesLibrary 等）中的 JSX class 强耦合，一旦组件类名调整，本文件不会报错只会静默失效。建议把它提取为具名常量（如 `DISMISS_SELECTORS`）或从共享的 `shared/` 样式类清单导出，集中维护。
2. 同样的 `const d=(ms)=>new Promise(...)` 与清理逻辑在 reader.js / compose.js / lab.js / xhs.js 中逐字重复，应抽出 `scripts/shots/_util.js` 复用，避免 5 份副本各自漂移。
3. 固定 `await d(1200)` 属于“猜时间”的 sleep，页面首屏渲染慢于 1200ms 时截图会漏掉内容；更稳妥的是等待真实条件（如 `.book-card` 出现或网络空闲）再清理。
- **[medium/bug]** `1` 整段异步逻辑没有任何错误处理：`document` 不存在、页面尚未挂载、选择器异常或 `querySelectorAll` 报错时，这个 IIFE 返回的 Promise 会以未捕获的 rejection 结束，调用方（截图脚本执行器）拿不到任何可诊断的信息；同时 `return {ok:true}` 是无条件的，即使一个节点都没移除、页面根本没加载完成也会报告成功，返回值实际上失去了校验意义。建议加 try/catch 并回传真实结果。
- **[medium/bug]** `1` `.inline-notice` / `.toast` 这些节点在渲染层是由 React 条件渲染管理的（见 src/components/NotesLibrary.tsx、ContentView.tsx 中的 `{notice ? <div className="inline-notice">…</div> : null}`）。在 React 之外直接 `remove()` 掉真实 DOM 节点会让 Fiber 树与 DOM 树失配：一旦之后 `notice` 状态再次变化，React 会对已被摘除的节点执行 insertBefore/removeChild，可能抛出 NotFoundError 或造成局部不更新。截图脚本虽然是一次性操作，但更安全的做法是给这些节点先打标记再用 CSS 隐藏（例如给 `<html>` 加一个 `data-shot-clean` 属性，配套 `.inline-notice,.toast,.update-banner{display:none}`），从而完全避免破坏 React 托管的 DOM。
- **[medium/bug]** `1` 整个异步流程没有任何错误处理，且返回值 `{ok:true}` 是无条件写死的：
1. 若脚本被注入到非预期页面（`document` 不可用、选择器不合法、CSP 拦截等），Promise 直接 reject，调用方（截图流程）拿到的是未处理拒绝，没有可读的失败信息，不符合“异步函数必须做错误处理并给出友好提示”的规范。
2. 即使 `.inline-notice/.update-banner/.toast` 一个都没匹配到（组件改 class 后最常见的静默失败），脚本依然报告 `ok:true`，导致截图里出现杂条通知却无人察觉。建议 try/catch 包裹并把实际移除数量返回出去，便于上层断言/日志。
- **[low/other]** `-` 用固定 sleep(1200ms) 作为“页面就绪”的判断依据既脆弱又不可配置：渲染慢时会残留 toast/notice 污染截图，渲染快时则白白等待。这类魔法数字应至少提取为具名常量（并与 scripts/shots 下其他脚本的 900/1000/1400/1800 等散落延时统一管理），更稳妥的做法是等待 DOM 稳定信号（例如 `document.readyState`/等待 `.book-card` 等关键节点出现，或轮询直到 notice 容器可见后再清理）。
- **[low/maintainability]** `-` 该“清理通知/弹窗”逻辑在 scripts/shots/ 下被复制了 5 份（compose.js、reader.js、xhs.js、lab.js、本文件），且选择器字符串顺序不一致：本文件/compose/reader 用 `.inline-notice,.update-banner,.toast`，lab/xhs 用 `.inline-notice,.toast,.update-banner`。这属于典型的重复代码 + 隐性不一致：后续新增一类需要屏蔽的浮层时必须改多个文件，很容易漏掉某个脚本导致截图不稳定。建议抽出共享模块（如 scripts/shots/_util.js 暴露 `sleep` / `NOTICE_SELECTOR` / `dismissNotices`），各脚本引用；另外本文件既没有任何注释说明用途与执行方式，也没有被仓库内任何脚本/测试引用，可读性与可发现性都很差。
- **[low/bug]** `1` 直接 `e.remove()` 删除的是 React 托管的节点（`.inline-notice` 是由 `{notice ? <div className="inline-notice">…</div> : null}` 条件渲染出来的）。在 React 之外移除其管理的 DOM 子树，可能在后续该 notice 状态变更/组件卸载时触发协调异常（NotFoundError）或残留孤儿引用；`.toast` 这类通用类名还可能命中无关节点。截图脚本虽然是一次性执行，仍建议改为可见性屏蔽（`style.display='none'` / 加 `data-shot-hidden` 属性），既能达到截图效果又不动 DOM 树结构。此外整段逻辑压缩成一行、无任何注释，建议至少补一行说明“用途：截图前清除干扰通知”，否则后续维护者无法判断 1200ms 与这些类名的来源。

### `scripts/shots/reader.js`（7 条）

- **[high/bug]** `1` **静默失败 / 缺少空值检查与错误处理**：`document.querySelector('.book-card')?.click()` 在卡片不存在时（页面尚未加载完、类名被重命名、库为空）会被可选链静默吞掉，脚本随后仍然 `return {ok:true}`，截图流水线会把"书库页"当成"阅读页"保存下来并报告成功——对一个校验类脚本来说这是最危险的失效模式（假阳性）。同理，整个 async IIFE 没有 try/catch，一旦 `remove()` 等环节抛错会变成未处理的 Promise rejection，调用方（把该文件内容当作 script 注入时）拿不到失败原因。建议：显式断言关键节点存在，失败时返回可诊断的结果，并在最外层兜住异常。
- **[medium/bug]** `-` **固定 sleep 是脆弱的时序假设**：`await d(1800)` 用魔法数字（且与 `library.js` 的 1200、`compose.js` 的 1000/1400 不一致，无注释说明依据）等待章节渲染完成。本地 SQLite 读取 + 大章节渲染在慢机器/冷启动时会超过 1800ms，导致截图内容不完整；而在快机器上又白等，拖慢整条截图流水线。建议改为条件轮询（等待阅读器主内容节点出现）或由调用方用 `waitForSelector` 处理。
- **[medium/bug]** `-` **对 React 托管节点做破坏性 DOM 删除**：这些 `.inline-notice/.update-banner/.toast` 节点若由渲染进程（React）管理，直接 `e.remove()` 会让 React 在后续卸载/重渲染时对已被移位的节点执行 `removeChild`，抛出 `NotFoundError`；并且截图会系统性丢失提示条等真实 UI，与用户实际所见不一致。建议不要物理删除，改为隐藏（如设置 `style.visibility='hidden'`），或由截图时关闭 toast 的状态开关控制。
- **[medium/maintainability]** `-` **硬编码固定延时 + 无状态校验**：`1800` 这个魔法数字既是业务相关的时序假设又没有任何注释说明它在等谁。它既可能不够（首屏章节渲染慢时截到半成品页），也可能浪费（每次截图白等）。由于 `.chapter-head` 只在 `src/components/Reader.tsx` 的阅读器头部渲染，可以用它作为"已进入阅读器且章节已出图"的确定性信号，把固定 sleep 降级为兜底上限；同时把选择器与超时提取为具名常量，避免散落在字符串里。
- **[medium/bug]** `1` **静默失败 + 结果恒为成功（假阳性）**：`.book-card` 选择器不存在时 `?.click()` 会静默跳过，随后仍无条件 `return {ok:true}`。调用方（截图流程）无法区分“成功进入阅读器”和“页面根本没跳转”，最终产出的截图是错的但结果报告为 OK。同类问题在 `compose.js` 中对 `成书` 按钮的查找上同样存在。建议：对关键前置元素做空检查并返回失败原因（或直接 throw），让上层能感知失败。
- **[low/maintainability]** `-` **与同目录脚本的重复逻辑**：`const d=(ms)=>new Promise(r=>setTimeout(r,ms))` 与提示条选择器列表 `'.inline-notice,.update-banner,.toast'` 在 `library.js`/`compose.js`/`lab.js`/`xhs.js`/`share.js` 中逐字重复（且 `lab.js`、`xhs.js` 里已写成 `'.inline-notice,.toast,.update-banner'`，顺序漂移说明这份列表正在靠复制粘贴维护）。一旦新增一种浮层类型，reader.js 这类脚本就会漏清理，截图里出现随机 toast。建议抽到 `scripts/shots/_helpers.js`（导出 `delay` 与 `DISMISSABLE_OVERLAYS`）统一引用。另：`.replace` 掉浮层只是 DOM 层面的移除，React 侧的 toast 状态与定时器仍在，若后续步骤触发重渲染浮层会重新出现，截图脚本对此也要有预期。
- **[low/maintainability]** `1` **重复代码 + 硬编码选择器 + 无引用说明**：`const d=(ms)=>...`、`.book-card`、`.inline-notice,.update-banner,.toast`、按钮文本 `成书` 在 `scripts/shots/` 下的 7 个脚本中逐字重复，UI 类名一旦重命名会全线静默失效（与本文件第 1 条的假阳性叠加，问题不会被发现）。另外全仓（含 `package.json` 与 `scripts/`）没有任何地方引用/加载这些脚本，也没有 README 说明它是被 `page.evaluate` 执行的载荷，读者难以判断是否为死代码。建议：抽出 `scripts/shots/_shared.js`（选择器常量 + delay/清浮层 helper），并在文件头补一行说明其执行环境与调用入口。

### `scripts/shots/share.js`（8 条）

- **[high/bug]** `-` 选择器 `.book-card` 存在歧义：`Library.tsx` 中骨架屏占位卡片的 className 是 `"book-card sk-book-card"`（第 205 行），在书籍列表加载完成前它会先渲染并排在真实卡片之前。因此 `document.querySelector('.book-card')` 很可能命中 `aria-hidden` 的骨架卡片，其上没有点击处理器，`?.click()` 静默无操作；再加上 `?.` 可选链，后续 `.note-actions button` 也找不到，整个脚本实际什么都没做却仍返回成功。建议排除骨架屏并显式校验节点存在。
- **[medium/bug]** `-` **静默失败 + 永远返回成功**：三个关键步骤（`.book-card` 不存在、`.note-actions button` 中找不到「分享」、点击后面板未渲染）全部用可选链吞掉了，无论实际发生了什么最后都 `return {ok:true}`。作为截图/验收脚本，这会产生「假绿」——截出来的其实是错误页面，且调用方无法感知失败。建议每步断言并在失败时返回明确信息（或抛错）：
```js
const card=document.querySelector('.book-card'); if(!card) return {ok:false,error:'no book card'};
card.click(); ...const btn=...; if(!btn) return {ok:false,error:'no share button'}; btn.click();
```
- **[medium/maintainability]** `-` **硬编码业务文案 + 语言耦合**：UI 侧该按钮渲染为 `t('分享')`（见 src/components/NoteCard.tsx:346、NotesLibrary.tsx:478、NotesPanel.tsx:606），切到英文 locale 后文本变成 "Share"，这里的 `==='分享'` 精确匹配就再也找不到按钮；叠加上一行的可选链，脚本会静默什么都不做却返回 ok:true。建议：为按钮加 `data-testid`（如 `note-share`）并用属性选择器定位，或至少同时匹配多语言文案（`['分享','Share']`），并把 `.book-card` / `.note-actions` / `.chapter-head` 这类选择器提取为脚本顶部常量，避免各 shots 脚本重复硬编码。
- **[medium/bug]** `-` **用固定 sleep 等待异步渲染不稳定**：`d(1200)` / `d(1000)` 是纯时间猜测，机器负载高或 AI 面板异步加载慢时会截到中间态，反之又白等。建议改为轮询等待条件成立（元素出现且可见），并设置超时上限，例如：
```js
const waitFor=async(fn,ms=8000)=>{for(let t=0;t<ms;t+=100){const v=fn(); if(v) return v; await d(100);} return null;};
await waitFor(()=>document.querySelector('.share-panel'));
```
若目标面板依赖 IPC/后端数据返回，也应等待其内容节点而非固定毫秒数。
- **[medium/bug]** `-` 结尾无条件 `return {ok:true}`：由于前面所有交互都用了可选链，任何一步选择器落空都不会报错，脚本仍然上报成功，导致 CI/截图产物是空白页或错误页面却无人察觉（失败被静默掩盖，排查成本很高）。应把每一步的命中结果带出来，失败时返回 `ok:false` 及原因。
- **[medium/maintainability]** `-` 两点可维护性问题：1）整个异步 IIFE 没有 try/catch，一旦 `textContent`/`click` 抛出异常，Promise 变成 unhandled rejection，调用方拿不到可读的失败信息，不符合“异步函数必须做错误处理”的规范；2）`const d=(ms)=>new Promise(r=>setTimeout(r,ms))` 这个等待工具与固定延时数字（1200/1000）在本文件被硬编码，且与同目录脚本重复，纯靠 sleep 等待渲染既不稳定又拖慢截图流程，建议改为轮询等待目标节点出现（带超时），并把公共逻辑与选择器常量抽到一个共享模块。
- **[medium/bug]** `-` 用 `find(text==='分享')` 定位按钮有两个隐患：1）该文案来自 `NoteCard.tsx` 的 `t('分享')`，一旦切换语言或文案微调就会静默失配（同样被 `?.` 吞掉）；2）`.note-actions` 在每张笔记卡片内都有一份，`document.querySelectorAll` 会匹配到全部笔记的分享按钮，`find` 只取第一个，无法保证截图目标正是想展示的那条笔记；此外该按钮在 demo 笔记上是 `disabled` 的，`click()` 同样无效。建议用 `data-testid`/`aria-label` 定位，并限定在某张 `.note-card` 内、校验 `!btn.disabled`。
- **[low/documentation]** `-` **可读性/文档缺失**：整个脚本压成一行且无注释，看不出它是给谁执行的（仓库内没有引用点，疑似手工贴进浏览器/自动化工具执行）、面向哪个页面、成功判据是什么。建议保持多行格式，并在文件头加一行说明用途与前置条件（库中至少有一本书、当前 locale 为中文等），便于后续维护和与同目录 compose.js / lab.js / reader.js 等脚本统一风格。

### `scripts/shots/stats.js`（9 条）

- **[high/bug]** `-` 按钮定位与结果上报存在缺陷：1）文案经过 i18n（`src/components/Library.tsx` 用 `t('阅读统计')`，`src/lib/locales/en.json` 将其译为 "Reading stats"），因此切到英文语言后 `textContent.trim()==='阅读统计'` 永远匹配不到；2）`?.click()` 匹配失败时静默跳过，但脚本仍然 `return {ok:true}`，截图校验会得到“假成功”，产出的却是未打开统计面板的截图。建议用多语言/稳定的 data-testid 定位，并在点击后断言面板（如 `StatsView` 的 `h1`）确实渲染，再把真实结果返回。
- **[high/bug]** `-` 只写 localStorage 且写入前无任何等待，与启动流程存在竞态：`src/lib/reading-stats.ts` 的 `hydrateReadingStats()` 在检测到数据库已有统计（`hasRemote`）时会执行 `save({ ...remote })`，直接用 DB 数据覆盖本地缓存；此外组件若在 seed 之后才 `load()` 之前完成 hydrate，注入的样本数据会被清掉，截图内容不稳定/为空。同类脚本 `scripts/shots/library.js` 也是先 `await d(1200)` 等页面就绪再操作，这里应至少先等待应用初始化完成，必要时同时通过 bridge 写入主进程 DB（`recordReading`/`mergeReadingStats`）保证两端一致。
- **[high/security]** `-` 这里整体覆盖写入阅读统计缓存，没有先读取并合并已有数据（load → merge → save）。一旦该脚本在真实用户 profile 上执行，用户已有的 reading stats 会被无保留地丢弃；更严重的是 src/lib/reading-stats.ts 的 hydrateReadingStats() 在数据库为空时会把本机缓存通过 bridge.mergeReadingStats() 迁移写入 SQLite，伪造的 45 天数据将永久污染真实统计，属于数据丢失/污染路径。建议：仅在隔离的临时 userData / 临时数据库中运行，并在写入前判断目标环境是否为测试实例（或先备份原值再合并写回）。
- **[medium/maintainability]** `-` 存储键与数据结构在此处被复制了一份：`'reading-notes-reading-stats'` 是 `src/lib/reading-stats.ts` 里的私有常量 `STORAGE_KEY`，且 `load()` 只接受 `total:number(>0)`、`days/books` 为 `Record<string, number>` 且值必须 `>0`。一旦 app 端改键名或扩展 schema（如加 `version`），本脚本会静默注入无效数据而不会报错。建议至少在文件头注释标注“与 src/lib/reading-stats.ts 的 STORAGE_KEY/StoredStats 保持同步”，并在写入后回读校验；`'demo-book'/'demo-2'`、`'阅读统计'` 等业务字符串同理（这些 ID 不对应真实书目，面板会直接显示原始 ID，可读性差）。
- **[medium/bug]** `-` 整个 async IIFE 没有 try/catch，也不校验执行结果：localStorage.setItem 可能因配额不足或被禁用抛错、按钮找不到时 `?.click()` 会静默跳过，但函数仍然固定返回 {ok:true}，调用方（截图/校验脚本）无法感知失败，只会产出空白或错误的截图。建议用 try/catch 包裹并返回真实结果，例如 `const btn=...; if(!btn) return {ok:false,error:'未找到「阅读统计」入口'}; btn.click();`。另外 `await d(1200)` 是拍脑袋的经验值，建议改成轮询等待目标面板 DOM 出现（带超时），避免机器性能差异导致截图不稳定。
- **[medium/maintainability]** `-` 存储键 'reading-notes-reading-stats' 与 src/lib/reading-stats.ts 里的 STORAGE_KEY 重复硬编码，key(off) 也在重复实现该文件的 dateKey()，两处一旦漂移本脚本会静默失效；同时 45 天窗口、900/1200 秒区间、i%7===3 跳过哪天、0.62/0.38 书籍占比全是无注释魔数。尤其 `i%7===3` 是以“距今天数”取模，语义依赖脚本运行的日期，跨天执行会跳掉不同的星期几，生成的图表形态不可复现。建议把键名与常量提到脚本顶部（或复用 lib 中的 dateKey），并改为按 date.getDay() 固定跳过周末，使 seed 数据可复现。
- **[low/bug]** `-` `key(off)` 每次调用都重新 `new Date()` 取当前时间作为基准，而循环内 `total += v` 与 `days[key(i)] = v` 是分别累加/赋值的：若脚本恰好跨越本地午夜（或 DST 切换日），两次 `new Date()` 属于不同日期，`key(i)` 可能撞到同一个键，`days` 被覆盖而 `total` 仍双份累加，导致 `total !== sum(days)`（app 的 `mergeStats` 用 `Math.max` 取 total，会把这个不一致长期保留在数据里）。应在循环外固定一个基准时间。
- **[low/style]** `-` 健壮性与可读性问题：整个 IIFE 没有任何 try/catch，`localStorage.setItem` 在配额超限或渲染进程禁用 storage 时会抛异常并使脚本以未处理的 rejection 结束（app 侧 `save()` 自己都做了 try/catch）；`900+((i*37)%1200)`、`i%7===3`、`45`、`0.62/0.38`、`1200` 这些魔法值没有注释说明（如“跳过每周一以制造断签、便于截图展示 streak”），后续维护者无法判断意图；固定 `setTimeout` 等待也建议改为轮询目标元素。另外全文件压成一行、无换行缩进，作为仓库内脚本可读性较差。
- **[low/maintainability]** `-` 入口靠硬编码中文文案 '阅读统计' 在全部 `document.querySelectorAll('button')` 中匹配，既与 i18n（src/locales）强耦合，又因选择器范围过宽可能命中同名的卡片/弹层按钮，切语言或改文案后脚本会静默不执行。建议改用 data-testid 之类的语义化选择器（或允许把文案作为参数传入）。另外整份文件压成单行、且 d() 与 scripts/shots/compose.js、reader.js 等完全重复，可读性与可维护性差，建议格式化并把等待/查找辅助函数抽到 shots 目录下的公共模块。

### `scripts/shots/xhs.js`（12 条）

- **[critical/bug]** `-` **选择器与按钮文案都错了，这一步实际永远不会执行。** 核对 `src/components/XhsCarouselDialog.tsx:416` 可知，`.xhs-preview-actions` 容器里只有「复制当前页」和「保存当前页」两个按钮；真正的翻页按钮在 `.xhs-pager` 中，且文案是 `t('下一张')`（第 413 行），不是「下一页」。因此 `find(...)` 恒为 `undefined`，`?.click()` 静默跳过，后续 `await d(700)` 只是空等，最终截图永远停在第 1 页，但脚本仍返回 `{ok:true}`，调用方完全无法察觉。

建议改用稳定锚点（给按钮补 `data-testid`）并修正容器/文案，例如：
```js
const pager = [...document.querySelectorAll('.xhs-pager button')];
const next = pager.find(b => (b.textContent ?? '').trim() === '下一张') || pager.find(b => /next/i.test(b.textContent ?? ''));
if (!next) return { ok:false, step:'click-next', hint:'xhs-pager 下一张按钮未找到' };
if (next.disabled) return { ok:false, step:'click-next', hint:'已到最后一页' };
next.click();
```
- **[critical/bug]** `1` **翻页点击永远不生效（假成功）**：`.xhs-preview-actions` 在 `src/components/XhsCarouselDialog.tsx`（416-433 行）里只包含「复制当前页」「保存当前页」两个按钮，真正的翻页按钮位于 `.xhs-pager`（395-414 行），且文案是 `t('下一张')` / `t('上一张')`，不是 `'下一页'`。由于用了 `?.click()`，找不到时静默跳过，所以本脚本实际永远只截到第 1 页，却返回 `{ok:true}`。

建议：把选择器改为 `.xhs-pager button` 并匹配「下一张」，或（更稳妥）用 `data-*`/`aria-label` 定位；命中不到时应抛错而非静默通过。
- **[high/bug]** `-` **异步流程缺少错误处理，且返回值恒为成功。** 整个 IIFE 串联了 5 个交互步骤，没有任何 `try/catch`，也没有任何一步的成功判定：
1. 所有定位都用可选链 `?.click()` 吞掉「元素未找到」，元素缺失时流程照常推进；
2. 无论中间发生了什么，最后都 `return {ok:true}`，`{ok}` 字段实际没有任何信息量；
3. 若 `document.querySelector` 之外抛出异常（如页面已卸载），会变成 unhandled rejection，调用方拿不到可读错误。

建议逐步记录结果并显式失败：
```js
try {
  const steps = [];
  steps.push(['open-book', !!document.querySelector('.book-card')]);
  // ... 每步都断言命中
  if (steps.some(([, hit]) => !hit)) return { ok:false, failed: steps.filter(([,h])=>!h).map(([n])=>n) };
  return { ok:true };
} catch (e) {
  return { ok:false, error: String(e && e.message || e) };
}
```
- **[high/maintainability]** `1` 文案硬编码 + 语言环境耦合：这些按钮文本在渲染层都是 `t('小红书')`、`t('下一张')`（`Reader.tsx:1081`、`XhsCarouselDialog.tsx:413`），而 `src/lib/locales/en.json` 已把它们翻译为 "Xiaohongshu"、"Next" 等。一旦截图流程跑在非中文 locale，`textContent.trim()==='小红书'` 精确比较必然失败，再叠加 `?.` 静默跳过，脚本依旧返回成功。

建议：改用不随语言变化的定位方式（`button[data-shot="xhs"]` / `aria-label` / 稳定的 `className` 如 `.primary-button`），或显式断言当前 locale。
- **[high/bug]** `1` 缺少错误处理与结果校验：整段 `async` IIFE 没有 `try/catch`，也没有任何一步的成功判定（点击是否命中、弹窗是否出现、页码是否变化），末尾无条件 `return {ok:true}`。这类脚本用于视觉验证/截图回归，假阳性会直接掩盖 UI 回归问题（异步 `querySelector` 报错、DOM 结构变更都会表现为“成功但截错图”）。

建议：
```js
try {
  const steps = [];
  steps.push(['book', !!clickFirst('.book-card')]);
  steps.push(['xhs', !!clickByText('.chapter-head button', '小红书')]);
  steps.push(['next', !!clickByText('.xhs-pager button', '下一张')]);
  const failed = steps.filter(([, ok]) => !ok).map(([n]) => n);
  if (failed.length) throw new Error(`shot step failed: ${failed.join(',')}`);
  return { ok: true, steps };
} catch (e) { return { ok: false, error: String(e) }; }
```
- **[medium/bug]** `-` **用固定 sleep 代替条件等待，截图易拍到中间态。** `await d(1000)` / `d(1500)` / `d(700)` 是纯时间等待，而目标状态是异步渲染出来的：`XhsCarouselDialog.tsx:393` 在排版未完成时渲染的是 `正在排版…` 占位而非 `<img>`。慢机器或首屏渲染抖动时，700ms 后图片仍是占位，截出来就是废图；反之在快机器上又白等浪费时间。

建议改为轮询等待条件成立（并设超时上限），例如：
```js
const waitFor = async (pred, ms=8000) => { const t0=Date.now();
  while (Date.now()-t0 < ms) { if (pred()) return true; await d(100); } return false; };
if (!await waitFor(() => !!document.querySelector('.xhs-preview-frame img')))
  return { ok:false, step:'wait-preview' };
```
- **[medium/maintainability]** `-` **依赖 i18n 文案做 DOM 定位，英文界面下必然失配。** `'小红书'` 是 `t()` 的 key，`src/lib/locales/en.json:109` 已译为 `"Xiaohongshu"`，同理翻页按钮在英文下是 `"Next"`。一旦截图环境使用英文（或文案微调，如加空格/改叫法），`textContent.trim()==='小红书'` 直接匹配失败，配合可选链就变成静默无效（参见本文件第 4 行问题）。

建议：优先匹配 `data-testid` / `aria-label` / `title` 等稳定属性；若必须按文案匹配，至少兼容多语言，并注意 `textContent` 在严格类型下可为 `null`（应写 `(b.textContent ?? '').trim()`）。
- **[medium/bug]** `1` 固定 `setTimeout` 等待不可靠：`1000 / 1500 / 700 ms` 的盲等依赖渲染耗时。小红书图文预览是异步生成的——`XhsCarouselDialog.tsx:393` 在 `currentPreview` 为空时只显示「正在排版…」，缩略图/`<img>` 到位时间不确定；同样 `Reader.tsx` 打开弹窗也有骨架屏阶段。慢机器上会截到空白/骨架状态，快机器上则浪费时间。

建议：改为条件轮询并设超时，例如等待 `.xhs-preview-frame img[src]` 出现、再等待页码文本从 `01 / N` 变为 `02 / N`：`await waitFor(() => document.querySelector('.xhs-pager span')?.textContent.startsWith('02'), 8000)`。
- **[medium/maintainability]** `1` 重复代码与失效选择器：
1. `document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove())` 原样写了两遍，且 `d()` 助手、`.book-card` 打开逻辑在 `scripts/shots/*.js`（reader/share/library 等 7 个脚本）里各自重复，建议抽成 `scripts/shots/_helpers.js` 统一注入。
2. `.update-banner` 在渲染层没有任何对应元素（全仓只有 `App.tsx:907` 的 `.toast-action`，CSS 里有 `.toast`，无 `.update-banner`），属于永远不会命中的死选择器，应删除或更新为实际类名。
- **[low/maintainability]** `-` **重复逻辑与不可读的单行压缩写法。** `document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove())` 在本行内原样重复两次（选择器字符串也是硬编码重复），且与同目录 `reader.js`、`share.js` 等脚本存在同样的清理片段，后续增删提示类组件时需要逐文件修改，极易漏改。此外整个脚本压成一行、无任何注释说明它是由 `page.evaluate` 注入运行、各步延时含义是什么，可维护性差。

另需注意：直接 `.remove()` 掉 `.inline-notice`（`role="status"`）会把渲染层的真实提示一并抹掉，截图可能因此掩盖本该暴露的失败状态。

建议抽公共 helper 并分行加注释：
```js
// scripts/shots/_dom.js
export const NOTICES = '.inline-notice,.toast,.update-banner';
export const clearNotices = (doc) => doc.querySelectorAll(NOTICES).forEach(e => e.remove());
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
```
- **[low/bug]** `1` 空值安全：`b.textContent` 的 TypeScript 类型是 `string | null`（节点未挂载/为注释节点时为 `null`），直接 `.trim()` 存在潜在 `TypeError`，会让整段脚本抛错并返回 `Promise` rejection（而调用侧往往不校验，直接产出空图）。建议写成 `(b.textContent ?? '').trim()`，并对 `document.querySelector` 结果统一判空。
- **[low/maintainability]** `1` 目标书籍硬编码为列表第一张 `.book-card`：截图脚本隐式依赖库内排序（最近阅读顺序会随用户操作变化），导致产出图片内容不可复现。建议通过参数（如书名 / bookId）查找对应卡片，并在找不到时抛错；同时整段脚本被压成一行且无任何注释，建议展开为多行、为每一步加一行说明，便于后续维护这组 `scripts/shots/*.js`。

### `scripts/storybook-capture-main.cjs`（14 条）

- **[high/security]** `26` 不安全写入 / 路径穿越风险：`story` 直接来自 `SB_STORIES` 环境变量（外部可控），未做任何字符校验就拼进文件路径。若某个 id 含有 `../`（如 `../../../../Users/x/.ssh/authorized_keys`）、`/`、或以 `/` 开头（`path.join` 不会阻止绝对路径穿越目录），就会把 PNG 写到 `out` 目录之外，覆盖任意可写文件；含 `/` 的 id 还会因目录不存在直接 `ENOENT` 崩溃整个脚本。同理该值也被直接用于 `encodeURIComponent` 拼 URL。项目把 Electron 侧 path traversal / unsafe write 列为高优先级，这个脚本虽属构建工具，同样应加白名单校验。
- **[medium/bug]** `5` 环境变量入参完全没有校验，且 JSON.parse 在模块顶层裸奔：
1. `SB_URL`/`SB_OUT` 未设置时值为 `undefined`，后面 `fs.mkdirSync(undefined)` 会抛出 `TypeError [ERR_INVALID_ARG_TYPE]`，`window.loadURL('undefined/iframe.html...')` 会抛出 `Invalid URL`，错误信息对 CI 使用者极不友好；
2. `SB_STORIES` 内容非法（截断的 JSON、被 shell 转义破坏）时，JSON.parse 在 `app.whenReady()` 之前就抛未捕获异常，进程以堆栈形式崩溃，调用方 `capture-storybook.mjs` 只看到一个非零退出码；
3. 也没有校验解析结果一定是字符串数组，元素为对象/数组时后续 URL 拼接与文件名都会变成 `[object Object]`。
建议在入口处显式校验并输出中文可操作提示。
- **[medium/bug]** `5` **缺少环境变量校验与空值检查（bug）**

`SB_URL`/`SB_OUT` 未做任何校验，一旦调用方（`scripts/capture-storybook.mjs`）或人工直接执行 `electron storybook-capture-main.cjs` 时漏传变量：
- `fs.mkdirSync(undefined)` 会抛出 `ERR_INVALID_ARG_TYPE`，报错信息与真实原因（环境变量缺失）完全无关，排查成本高；
- `loadURL('undefined/iframe.html?...')` 抛出的是协议解析错误。

另外 `JSON.parse(...)` 在模块顶层执行，位于 `app.whenReady().then(main).catch(...)` 之外：`SB_STORIES` 内容非法 JSON 时是未捕获异常，走不到下面统一的 `console.error` 出口；解析结果若不是数组（如 `{}`）时，`for...of` 又会抛 “is not iterable”。建议统一校验并给出可读的失败信息。
- **[medium/bug]** `21` **循环内无错误隔离，单条失败会丢掉整个 manifest（bug）**

`loadURL`（页面 404/超时/服务未就绪）、`capturePage`、`writeFileSync` 任一抛错都会中断整个循环，导致第 32 行的 `manifest.json` 永远不落盘：此时目录里只有半数 PNG 却没有基线哈希，下次 `--check` 会在 `comparePng` 处以裸 ENOENT 崩溃，产生“截图文件存在但无 manifest”的不一致状态（属于校验清单里的数据一致性风险）。另外整个流程没有整体超时保护，页面卡住时子进程会一直挂住，父脚本的 `child.on('exit')` 也就永远不返回。

建议：逐条 try/catch 收集失败项、成功项照常写入并 flush manifest，最后汇总中文错误信息再以非 0 退出码结束。
- **[medium/bug]** `23` 截图就绪判断完全依赖硬编码的 1400ms 等待，且没有检测页面加载失败：
1. 调用方 `capture-storybook.mjs` 里的静态服务器对缺失文件返回 404 空 body，`loadURL` 依然 resolve，于是 `iframe.html` 不存在（Storybook 构建产物 id 改名）时会截到一张空白页并把空白当成基线写盘，像素比对永远“一致”，属于静默失效；
2. 无字体加载/异步渲染完成信号，慢机器上容易截到未渲染完的帧，`--check` 出现随机 diff，快机器上又白等 1.4s×20；
3. 1400 是魔法数字，缺少注释说明其含义。
建议监听 `did-finish-load` / `did-fail-load`，并在等待内附加 `document.fonts.ready` 判定，超时应显式报错而不是继续截图。
- **[medium/bug]** `23` **用固定 1400ms 延时等待渲染，截图不确定（bug）**

`loadURL` 只在 `did-finish-load` 时 resolve，此时 React 首帧、异步数据、Web Font 往往还没就绪，而视觉基线比对（`capture-storybook.mjs` 的 `pixelmatch` + `sha256` manifest）要求逐像素稳定。当前写法有两个问题：
- 慢机器/字体加载抖动时会截到未渲染完成的空白帧，产生假阳性 diff；
- 1400ms 是魔法数字，随组件变重需要到处改，且没有任何注释说明取值依据。

建议等待确定性信号（`document.fonts.ready`、Storybook 的 `story-rendered` 事件或挂载完成探针）后再保留一个小的稳定延时，并把常量提到文件顶部命名。
- **[medium/security]** `26` **story id 直接拼接文件名，存在越界写入风险（security）**

`story` 来自外部可控的 `SB_STORIES`，未做任何字符校验就拼进写入路径：
1. 若包含 `../`（如 `../../tmp/x`）或绝对路径（`path.join(out, '/etc/x.png')` 结果即 `/etc/x.png`），截图会写到输出目录之外，属于本仓库明确关注的 unsafe write / path traversal；
2. 即使无恶意，含 `/` 的 id 也会写到不存在的子目录并抛 `ENOENT`，让整个批次失败。

同时 `manifest[story] = hash` 使用的是普通对象字面量，若 id 恰为 `__proto__` 会触发原型 setter 而不是写入键，建议用 `Object.create(null)` 承载基线哈希。
- **[medium/bug]** `32` 整个循环没有任何错误处理：任一 story 的 `loadURL`/`capturePage`/`writeFileSync` 抛错，后面的 story 全部不执行，`manifest.json` 也不会写（它写在循环之后）。在“重建基线”场景下这会让 `storybook-screenshots/` 处于“部分新截图 + 部分旧截图 + 旧 manifest”的不一致状态，而 manifest 的 sha256 与磁盘文件不再对应，后续校验结果不可信；同时非零退出信息只有原始堆栈，没有任何 story 上下文。建议逐条 try/catch 收集失败项、在 finally 中落盘 manifest，并以失败计数决定退出码。
- **[medium/bug]** `36` 进程退出路径不可靠，存在 CI 挂死风险：
1. 没有任何整体超时。若 Storybook 服务器无响应，`loadURL` 可能长时间不 resolve 也不 reject，`child.on('exit')`（见 capture-storybook.mjs:131）会一直等待，流水线卡死；
2. 未注册 `app.on('window-all-closed')`。窗口一旦因渲染崩溃等原因被关闭，macOS 上 Electron 默认不退出进程，同样导致挂死；
3. 出错时仅 `console.error(error)` 打印原始堆栈，缺少“哪个 story / 服务器地址是什么”这类可操作上下文。
建议加运行超时兜底与 window-all-closed 退出处理，并在错误日志中带上当前 story。
- **[low/maintainability]** `10` 视口尺寸 1440x1000 被硬编码两次（构造参数 + `setContentSize`），且两者语义重复；基线像素比对对尺寸极其敏感，尺寸应只有一个来源，便于以后调整。另外 `useContentSize: true` 时 `width/height` 已是内容尺寸，`setContentSize` 属于冗余调用（接近死代码）。建议抽成命名常量并只保留一处设置。
- **[low/maintainability]** `19` **窗口尺寸魔法数字重复、且与截图基线强相关却无常量与注释（maintainability）**

构造函数已用 `width: 1440, height: 1000` 配合 `useContentSize: true` 设定了内容尺寸，紧接着又调用 `setContentSize(1440, 1000)`，属于重复逻辑；两处 1440/1000 与 `backgroundColor: '#f4efe5'`（品牌纸色）都是硬编码，而视口尺寸直接决定 PNG 像素尺寸与 `manifest` 哈希——一旦别处改动基线就会全量失效。建议提取为带注释的具名常量（如 `VIEWPORT_WIDTH`/`VIEWPORT_HEIGHT`/`PAPER_BACKGROUND`）复用。
- **[low/maintainability]** `29` 在热循环内部 `require('node:crypto')`：模块应与其他依赖一起放在文件顶部，既避免每轮循环重复查表，也让依赖清单在一处可见（可读性/一致性）。
- **[low/maintainability]** `29` **运行期在循环里 require 依赖（maintainability）**

`node:crypto` 与文件头部的 `node:fs`/`node:path`/`electron` 属于同一类基础依赖，放在 for 循环体内每次迭代都执行一次 `require` 查找，既不符合模块依赖集中在顶部的项目惯例，也让读者误以为它是按需/懒加载的特殊依赖。
- **[low/bug]** `33` **退出方式不明确且窗口未释放（bug）**

`app.quit()` 是优雅退出：若 GPU/工具子进程或某个句柄仍在事件循环里（CI 常见），进程可能迟迟不退出，父脚本 `capture-storybook.mjs` 正在 `await child.on('exit')`，会直接卡死整个校验任务；同时循环结束后窗口从未 `destroy/close`。既然此处已经拿到全部结果，建议显式关闭窗口并用 `app.exit(0)` 保证退出码确定。

### `scripts/sync-version.mjs`（6 条）

- **[critical/bug]** `3` `version` 缺少存在性与格式校验。若 `package.json` 中没有 `version` 字段（或解析结果异常），`version` 为 `undefined`，`dmg` 会变成 `ThinRead-undefined-mac-arm64.dmg`，随后被**写入** website/index.html、app.js、client-identity.ts 等文件，造成破坏性污染（且 `\d+\.\d+\.\d+` 再也匹配不上这个值，后续版本同步会永久失效）。另外所有路径都是相对 CWD 解析，只有从仓库根目录执行才正确，从其他目录直接 `node scripts/sync-version.mjs` 会立刻 ENOENT。建议校验版本号并以脚本位置推导仓库根目录。
- **[high/bug]** `25` 该正则缺少 `g` 标志，只替换第一处 `ThinRead/x.y.z`。一旦 client-identity.ts 中出现多处 UA（新增 header、fallback UA、测试常量等），其余处会残留旧版本号；而末尾校验只判断 `includes('ThinRead/${version}')`，只要有一处命中就 PASSED，形成“假通过”，最终线上 UA 版本号与服务端统计不一致。建议全局替换，并反向校验不存在残留的旧版本号。
- **[high/bug]** `29` 被引用的 `website/index.html`、`website/app.js` 在当前仓库中并不存在（仓库里只有根目录的 `index.html`，且全仓搜索 `ThinRead-…-mac-arm64.dmg` / `releaseLabel` 均无命中）。因此本行 `fs.readFileSync` 会直接抛出未捕获的 ENOENT，`npm run version:sync` 每次运行都会崩溃并打印原始堆栈。请确认目录是否被移动/删除（路径需要更新），并在读写前做存在性检查、输出可操作的错误信息。
- **[medium/bug]** `13` `BETA x.y.z`、`releaseLabel`、`stat-row` 这三条替换都没有对应的命中校验（见文件末尾只校验了 `dmg` 与 UA）。若页面结构/文案调整（例如 id 改名、`当前版本|最新发布` 换成别的词），对应 `replace` 会静默不匹配，页面上继续展示旧版本号，而脚本仍打印 PASSED——这类“发布页版本号与实际包不一致”正是本脚本唯一要防的问题。建议对每条规则统计命中次数，命中为 0 时报错退出。
- **[medium/bug]** `32` 逐文件“读→算→写”不是原子的：只要后续某个文件读取/写入失败（如上面提到的 ENOENT、磁盘/权限错误），前面已写入的文件不会回滚，仓库会处于“半同步”状态，而且末尾的一致性校验根本来不及执行。建议先对全部文件完成读取与内容计算，任一失败就直接退出且不写盘，再统一写入；整个主流程也应包一层 try/catch 输出友好错误信息。
- **[low/maintainability]** `11` 版本号片段 `\d+\.\d+\.\d+` 在文件里重复了 4 次，且整个脚本没有任何注释说明它为何存在、与 `version:sync` 发布流程的关系；同时这套模式不支持 `1.2.3-beta.1` 这类预发布版本（发布 beta 时替换会整体失效）。建议提取 `const V = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`` 常量复用，并在文件头补一段用途说明。

### `scripts/test-e2e-real.mjs`（4 条）

- **[high/security]** `9` 默认回退到用户真实的生产数据目录（`~/Library/Application Support/reading-notes` / `~/.config/reading-notes`），存在数据污染/损坏风险：
1) 该路径会被 `electron/main.ts:173-174` 通过 `app.setPath('userData', …)` 设为 userData，Chromium 会向其中写入 Cache/GPUCache/Local Storage/Cookies 等，`initSettings(dataDir)` 也指向真实 `settings.json`（含 API Key），一旦写入异常即污染用户配置。
2) 更关键的是：只要传了 `--data-dir`，`main.ts:188` 的 `isolatedRun` 就为 true，会**跳过单实例锁**（注释也说明“--data-dir 隔离运行不参与锁”）。而这里传的是真实目录，于是本次 e2e 可以与用户正在运行的正式实例同时打开同一份 userData，两个进程的 Chromium Profile/SQLite 并发写入正是本地数据损坏的典型来源。
3) 平台路径与包名 `'reading-notes'` 属于对 app 内部约定的硬编码复制（package.json `name`、`productName: ThinRead`），一旦改名就会静默指向错误目录。

仓库内其它脚本都是隔离的（`scripts/test-ui.mjs:17` 用 `fs.mkdtempSync`，`main.ts:561` 的 e2e 数据库也建在临时目录），建议保持一致：默认使用临时目录；若确实需要读取真实 API Key，则要求显式设置 `THINREAD_DATA_DIR`，否则直接报错退出，避免“默认就把用户真实数据目录写进测试流程”。
- **[medium/bug]** `15` 缺少进程信号处理：脚本按 Ctrl+C（SIGINT）终止时，父进程退出但不会把信号转发给 spawn 出的 Electron 子进程，子进程会继续在后台跑真实模型调用（产生 API 费用）、并继续持有数据目录写入；同时 `spawn` 返回值未检查（`electron` 安装异常时 `electronPath` 可能为空字符串，仅靠 `'error'` 事件兜底，日志信息不足以定位）。建议加上 SIGINT/SIGTERM 转发，并在启动前校验 `electronPath`。
- **[medium/bug]** `20` 420 秒的外层超时是被硬编码的魔法数字，且与各阶段内部的 `AbortSignal.timeout(180_000)`（`electron/e2e-real.ts` 共 4 个串行 AI 阶段）不匹配：4×180s = 720s > 420s，一个只是网络慢的合法运行会被外层 SIGKILL 误判为失败；同理 `scripts/eval-real.mjs` 用的是 600_000，两处数值各写各的，没有来源说明。建议提取为常量、允许通过环境变量覆盖，并在注释里说明它与内部单请求超时的关系（例如 `超时预算 = 阶段数 × 单请求超时 + 余量`）。
- **[low/maintainability]** `25` 两处问题：
1) 与 `scripts/eval-real.mjs:9-33` 几乎是逐行重复（同样的 dataDir 解析、spawn + `stdio:'inherit'`、setTimeout 超时 kill、`error`/`exit` Promise、`clearTimeout` + `process.exit`），只有日志前缀和超时值不同；`scripts/test-ui.mjs` 也是同一套骨架。建议抽取 `scripts/run-electron.mjs`（导出 `runElectron({ args, label, timeoutMs })`），后续修 bug（如超时/信号处理）只需改一处。
2) 被超时 SIGKILL 终止时 `exitCode` 为 null，`?? 1` 与真实用例失败返回同一个退出码，CI 日志里只能靠一行“超时”文本区分；建议用不同退出码（如 124）以便区分超时与断言失败。

### `scripts/test-packaged.mjs`（5 条）

- **[medium/bug]** `12` `release` 目录不存在（全新 clone、CI 上未执行构建、或构建产物被清理）时，`fs.readdirSync('release')` 会直接抛出未捕获的 ENOENT 堆栈，下面精心准备的分拣提示 `请先运行 pnpm dist:mac` 永远不会被打印；同理 `flatMap` 里对 `dir` 的二次 `readdirSync` 若遇到目录被删/权限问题也会裸抛异常。作为 CI 入口脚本应保证「失败即给出可执行的建议」，建议对目录读取加保护。
- **[medium/bug]** `20` 结尾直接取 `[0]`：electron-builder 做多 arch 构建时 `release/` 下会同时存在 `mac/`（x64）和 `mac-arm64/`，两个目录里都有同名 `.app`。`readdirSync` 的返回顺序不保证，可能挑到与当前机器架构不匹配的产物（在 Apple Silicon 上跑 x64 包靠 Rosetta 兜底、或在 x64 机器上跑 arm64 包直接崩），失败信息会与真实原因（选错产物）完全脱节，也可能让 CI 误报「产物是好的」。建议按 `process.arch` 优先筛选，并对多产物做显式处理。
- **[medium/bug]** `28` 可执行文件名靠 `bundle 名 == CFBundleExecutable` 的假设推导。一旦 electron-builder 配置了 `mac.executableName`（或与 productName 不同、含空格），这里就会报「找不到可执行文件」，而产物本身其实是完整的，排查成本很高。建议以 `Contents/Info.plist` 的 `CFBundleExecutable` 为准，或退化为取 `Contents/MacOS/` 下第一个条目。
- **[medium/bug]** `44` 错误诊断信息三处丢失：
1. `child.on('error', () => resolve(1))` 丢弃了 error 对象，spawn 自身失败（EACCES / ENOENT / 未签名被系统拒绝）与冒烟用例失败都输出 `FAILED (exit 1)`，CI 日志无法区分。
2. 超时走 `SIGKILL` 时 `exitCode` 为 `null`，被 `?? 1` 兜成 1，最终也只打印 `(exit 1)`，看不出是「卡死 120s 被杀」；被信号杀死同理。
3. `120_000` 是魔法数字，缺少「为什么是 120s（onnxruntime 首次加载/建索引耗时）」的说明，且超时与用例失败返回同一退出码。
另外 `kill` 只终结主进程，Electron 的 GPU/Renderer/Utility 子进程可能短暂残留，建议先发 SIGTERM 给进程组再兜底 SIGKILL。
- **[low/maintainability]** `33` 产物目录约定（`release` / `mac*` / `.app` / `Contents/Resources/app.asar.unpacked`）与具体原生依赖名单（onnxruntime / canvas / pdfjs）在脚本里硬编码了两层：electron-builder 配置一旦改 `directories.output`、改 asarUnpack 名单或改名目录前缀，这里会默默验错东西（比如 asarUnpack 只剩 onnxruntime，文案仍写着三个）。建议把产物目录与关键校验项抽成文件头部具名常量（带来源注释），与 electron-builder 配置保持一致，文案也从常量生成。

### `scripts/test-ui-pdf.mjs`（5 条）

- **[medium/other]** `17` `spawnSync` 是同步阻塞调用，这里没有传 `timeout`/`killSignal`：PDF 导入链路会走 Swift 子进程（`electron/ai/lab.ts`、`scripts/pdf-render.swift`）等外部进程，一旦卡住整个 `pnpm test:ui:pdf` 会无限期挂起，CI 只能靠外层 job 超时兜底。另外当 Electron 二进制启动失败或被信号杀掉时 `imported.status === null`，脚本会静默 `process.exit(1)`，既没有 `imported.error` 也没有 `imported.signal`，排障时看不出是“导入断言失败”还是“进程根本没起来”。建议加超时并区分失败原因。
- **[medium/other]** `29` 与同目录的 `scripts/test-ui.mjs:37` 相比，这里缺少 Linux 下的 `--no-sandbox`。Chromium sandbox 在 Linux（尤其 CI 容器中以 root 运行或内核未开启 user namespace）会导致 Electron 直接启动失败，于是本用例在 Linux 上会以难以理解的崩溃退出；同一个仓库里两个 UI 脚本行为不一致也是隐性维护成本。注意上面 `spawnSync` 导入阶段同样需要（`main.ts` 仍会初始化 app/Chromium）。
- **[medium/other]** `40` 临时目录清理不具备幂等/健壮性：1) 从 `mkdtempSync` 到最后一行 `rmSync` 之间若发生异常（`spawn` 参数校验抛错等）或用户 Ctrl-C（SIGINT），`reading-notes-ui-pdf-*` 会永久残留在系统临时目录；2) 用 `'exit'` 而非 `'close'` 事件，Electron 的 GPU/渲染子进程可能仍在写 dataDir，Windows 下 `fs.rmSync` 抛 `EBUSY/EPERM` 会让脚本以未捕获异常退出，反而掩盖了真实的测试退出码 `code`；3) 失败时立即删掉目录也丢掉了 SQLite 现场，不利于复现。建议用 try/finally 收口，并在失败分支保留目录、打印路径。
- **[low/other]** `32` 超时时 `child.kill('SIGKILL')` 是静默的，被杀后 `exitCode === null` 统一映射成 1，最终只打印 `[ui-pdf] FAILED (exit 1)`，无法区分“120s 卡死超时”“渲染断言失败”“Electron 崩溃”，CI 里定位问题成本很高。同时 `120_000` 是与 `test-ui.mjs` 重复的魔数，建议提为常量（可被 env 覆盖，便于慢机器调参）并在 kill 前输出提示。
- **[low/other]** `33` 整个“spawn Electron → 等 exit → 超时 SIGKILL → 清理临时目录 → 打印 PASSED/FAILED”的流程与 `scripts/test-ui.mjs:39-61` 几乎逐行重复（连 `resolve(exitCode ?? 1)` 都一样），后续加平台参数或改超时策略需要同步改多处，容易漏改（本文件的 `--no-sandbox` 漏掉就是实例）。另外这里没有像 `dist/index.html`/`fixture` 那样前置校验 `tests/pdf-viewer-smoke.js` 是否存在，文件被重命名后只能在渲染阶段以晦涩错误暴露。建议抽 `scripts/run-electron-ui.mjs` 公共 helper，并把 smoke 脚本路径提为变量做存在性检查。

### `scripts/test-ui.mjs`（5 条）

- **[medium/other]** `17` `dataDir` 在资源前置校验之前就创建了：当 axe-core 缺失走 `process.exit(1)` 时，`fs.rmSync(dataDir, ...)` 位于文件末尾不会被执行，系统临时目录会残留 `reading-notes-ui-*` 空目录（多次失败运行会不断堆积）。建议把 `mkdtempSync` 延后到所有前置校验之后，或用 try/finally 统一清理。
- **[medium/other]** `19` 缺少对 `smokePath`（tests/ui-smoke.js）的存在性校验：下面 `fs.readFileSync(smokePath)` 若文件缺失/不可读会直接抛出未捕获的 ENOENT 异常，脚本以堆栈信息终止，既不像 axe-core 分支那样给出可操作的中文提示，也会泄漏已创建的 `dataDir`（清理逻辑在文件末尾，异常时不会执行）。建议与 axePath 一样先校验并给出明确提示。
- **[medium/other]** `44` 超时处理不完整：1) 定时器回调只 kill 不 resolve，若 Electron 主进程已退出而 'exit' 事件因异常场景未派发（或子进程卡死在不可中断状态），Promise 永不 resolve，脚本会一直挂住；2) SIGKILL 只作用于直接子进程，Electron 的 GPU/renderer/zygote 等派生进程可能残留；3) 120_000 为硬编码超时，CI 上不同机器速度差异大，建议支持环境变量覆盖。
- **[medium/other]** `57` 清理逻辑没有放在 finally 中，且未处理外部中断：1) 若 `await` 之前的任何同步调用（如 writeFileSync 磁盘写入失败）抛错，`dataDir` 会泄漏；2) 用户在 CI/本地按 Ctrl-C 时脚本直接退出，Electron 子进程成为孤儿进程继续运行，临时目录也不会删除。建议用 try/finally 包裹子进程执行与清理，并注册 SIGINT/SIGTERM 处理器先行 kill 子进程。
- **[low/other]** `24` 两点可读性/健壮性问题：1) 变量名 `execFile` 与 Node `child_process.execFile` API 同名（本仓库 electron/ai/lab.ts 中就有该 API），此处实际是“注入渲染进程的脚本路径”，建议改名为 `execScriptPath` 避免误读；2) 该脚本被写进 `--data-dir` 指向的应用数据目录里，与 SQLite/notes-cache 等用户数据混放，一旦主进程侧对数据目录做校验/清理/迁移就可能误删该文件，建议单独放在自己的临时子目录中。

### `shared/deep-link.ts`（3 条）

- **[high/bug]** `20` 潜在崩溃（可被外部链接触发）：`try/catch` 只包住了 `new URL(raw)`，但 `decodeURIComponent` 对非法百分号编码会抛出 `URIError`（例如 `thinread://book/%zz`、`thinread://book/a/chapter/%E4%2`）。URL 解析阶段不会拒绝这类非法编码，它会原样留在 `url.pathname` 里，于是这两行解码直接抛异常。

调用侧证据：`electron/main.ts` 在 `app.on('open-url', ...)`（第 121 行）以及冷启动解析 `process.argv`（第 40 行）处同步调用本函数，异常会冒泡到 `process.on('uncaughtException')`，而该兜底逻辑写的是 `app.quit()`——即任何人构造一个畸形 thinread:// 链接（网页一行 `<a href>` 即可）就能让应用闪退，启动参数命中时甚至无法正常启动。

建议：抽一个不会抛异常的解码helper，并在返回 null 时拒绝该链接；同时给 `tests/deep-link.test.ts` 补一条非法百分号编码不应抛异常的用例。
- **[medium/security]** `26` 外部输入的 id/quote 完全未做长度与字符校验：`bookId`/`chapterId` 来自可被伪造的深链（`decodeURIComponent` 还可把 `%2F` 解成 `/`、`%00` 解成空字符），`quote` 长度也不设上限——而同文件的 `parseCaptureLink` 对 `title`/`selection` 都显式截断了（300 / 20_000），两者标准不一致。这些值会经 `app:deep-link` IPC 直接进入 `openBook`/`openSearchResult`（`src/hooks/useNavigation.ts`），一旦被后续用于拼接文件路径或写入 SQLite/索引用户数无上限的超长文本会带来注入面与内存/存储风险。建议加白名单正则与长度上限，常量集中定义。
- **[low/maintainability]** `19` 两个函数存在重复的“构造 URL + 协议/主机名守卫”样板逻辑，且 `thinread:`、`book`、`capture` 这类业务标识（以及 `300`、`20_000` 这类限额）以硬编码散落在多个位置——`electron/main.ts` 里还另有一份 `'thinread://'` 前缀判断。协议名或 host 一旦调整极易漏改。建议抽 `DEEP_LINK_SCHEME` / `DEEP_LINK_HOST` / `CAPTURE_HOST` 常量与 `parseScoped(raw, host)` 共用辅助函数，限额也用命名常量表达。

### `shared/extensions.ts`（4 条）

- **[medium/maintainability]** `1` 能力清单在这里以字面量联合类型定义，同时在 `scripts/check-capabilities.mjs` 中又硬编码了一份 `allowed = new Set([...])` 白名单（第 5-12 行），存在双份真相来源。后续新增/重命名能力时很容易只改一处：若脚本白名单漏更新，扩展清单校验会静默放行未知能力（属于权限边界风险）；若这里漏更新，则 TS 类型与运行时校验不一致。建议导出一份常量数组并派生类型，让校验脚本和 UI 都复用同一份数据。
- **[medium/security]** `18` `BUILTIN_EXTENSIONS` 以可变数组类型导出，且内部对象（含 `capabilities`）也可被就地修改。这份清单语义上是扩展权限能力的白名单，任何导入它的模块（渲染进程、未来的 IPC 能力校验）都能 `push('network:fetch')` 或改写 `entry`，从而静默提权且难以排查。建议改为 `readonly` + `Object.freeze`（或 `as const satisfies`），保证模块级常量不可变。
- **[low/maintainability]** `9` `ExtensionManifest` 只有 id/name/description/capabilities/entry：1) 缺少 `version`，而注释说明未来会从 extensions/ 目录读取清单，版本号是兼容性判断与升级提示的必需字段；2) 没有对 `id` 唯一性的约束——`BUILTIN_EXTENSIONS` 在 SettingsDialog 中被用作 React `key`，一旦目录扫描或手工录入产生重复 id，会静默出现渲染/复用错乱；3) `capabilities` 为可变数组，作为权限声明的真相来源不应被下游消费者就地修改。建议补充 version 字段，并在加载外部清单时做一次 id 去重校验（或在此处加注释说明约束由谁保证）。
- **[low/other]** `24` `entry: 'browser-extension/'` 目前在全仓库没有任何消费者（`grep '.entry'` 只命中无关字段），属于未被读取的死字段；同时该值是相对仓库根目录的路径，在打包后的 Electron 应用中（renderer 无 fs 访问、asar 路径不同）无法按字面解析。建议：若暂不使用就删除；若预留给扩展加载器，请在注释中写明解析基准（相对项目根/由主进程 path.resolve 拼接），并在实际读取目录时对 entry 做路径规范化与越界校验，避免目录穿越。

### `shared/ipc-schemas.ts`（8 条）

- **[medium/maintainability]** `9` `noteKindSchema` 的字面量联合与 shared/types.ts:28 的 `NoteKind` 是手抄的两份；同样问题还有 `bookShelfStatusArgs` 里的 `['inbox','reading','finished','archived']`（vs `BookShelfStatus`，types.ts:6）和 `pdfAnnotationColor`（vs `PdfAnnotationColor`，types.ts:1317）。这类重复一旦漂移（例如新增一种标注颜色或书架状态），表现是主进程用「参数无效」拒绝合法操作——用户点保存标注/切书架直接报错，且没有任何编译期提示。建议单一来源：在 shared/types.ts 导出 `const NOTE_KINDS = [...] as const`，此处 `z.enum(NOTE_KINDS)`，类型再由 `z.infer` 反向提供。
- **[medium/bug]** `80` `chapterIds` 只限制 `.max(2_000)`，允许空数组；而 electron/ipc.ts:1138/2416 判定范围用的是 `Array.isArray(options?.chapterIds)`，即 `chapterIds: []` 会得到空 Set → `scope` 被过滤成空列表 → 「整本排版 / 整本生成 / 整本翻译」静默跑 0 章并返回成功，用户以为任务已启动。这与同文件 `chapterIdsArgs` 的 `.min(1, '至少选择一章')` 语义也不一致。建议这里同样加 `.min(1)`，让误传空数组在边界上就报错（或在注释里明确「空数组=不处理任何章节」并让 handler 显式区分 undefined 与 []）。
- **[medium/security]** `125` `chapterUnderstandImageArgs` 对第二个参数只做了长度校验（1~8,000,000 字符），没有校验它必须是 `data:image/...;base64,` 形式。electron/ipc.ts:921 的 `chapters:understand-image` 处理器在 `parseIpc` 之后直接把 `imageSrc` 传给 `understandImageInChapter()`，也就是原样塞进付费视觉模型的请求体（对比 `app:save-image`、`app:copy-image` 都在 handler 里手工校验了 `data:image/` 前缀）。这与本文件「渲染层可被攻破，主进程不能假设参数形状」的定位相悖：被篡改的渲染进程可以用任意 8MB 文本（约 6MB token 级 payload）反复触发该通道，造成 AI 费用放大、请求超时与提示注入面。建议在本 schema 就约束 MIME 白名单 + base64 字符集，并按视觉模型实际输入上限收紧 max（8M 字符通常远超必要）。
- **[low/maintainability]** `23` 文件顶部已经建立了 `MAX_TITLE`/`MAX_NOTE_CONTENT` 这类命名常量约定，但后半部分大量上限仍是内联魔法数字，可读性与一致性较差：`.max(2_000)`（4 处）、`.max(200_000)`（PDF 页数，2 处）、`z.string().max(10_000)`（标注备注，2 处，且与 electron/db-pdf.ts 的 `.slice(0, 10_000)` 构成跨层重复限制——两处任一改动就会变成静默截断）、`.max(20_000)`（quote，2 处）、`.max(40)`（`chapterCodeAssistArgs` 的模型 id，含义完全不自明）、`.max(30_000)`/`.max(60_000)`/`.max(5_000_000)`。建议统一提取为 `MAX_CHAPTER_IDS`、`MAX_PDF_PAGE`、`MAX_ANNOTATION_NOTE`、`MAX_QUOTE`、`MAX_CODE_QUESTION` 等常量，并在注释里写明该上限对应 DB 层的哪一处截断。
- **[low/maintainability]** `30` `idArgs`、`bookIdArgs`（本行）、`chapterIdArgs`（第 64 行）、`noteIdArgs`（第 123 行）是四个完全相同的 `z.tuple([idSchema])`。别名本身是为了可读性，但重复构造会让「以后想给某类 id 加额外约束」时只改一处而漏掉其余。建议定义一次再赋值别名，保持语义命名同时消除重复构造。
- **[low/bug]** `87` 可选参数对 `null` 的处理在本文件内不一致：`noteDraftArgs.quote`、`labArtifactArgs.meta/bookId/chapterId` 用了 `.nullish()`（接受 null），而所有「选项对象」（`notesGenerateArgs`、`bookFormatArgs`、`bookGenerateArgs`、`bookTranslateArgs`、`chapterFormatArgs` 的第三参等）只用 `.optional()`。渲染层只要把这些位置传成 `null`（例如从持久化的重试队列 / 状态里取出 `options ?? null`），`z.object(...).optional()` 会直接拒绝，通道表现为「参数无效」而不是按默认值执行，属于难以定位的跨进程契约陷阱。建议约定并统一：可选对象一律 `.nullish()`，或在文件头注释写明「主进程只接受 undefined，preload 侧必须省略参数」。
- **[low/documentation]** `153` `splitBookArgs` 的两个位置参数都是 UUID，顺序写反（把 bookId 与 chapterId 互换）在类型与运行时都发现不了，而 `chapters:split` 是改库结构的操作，传反会导致从错误位置拆书/拆分失败。同类问题还有 `chapterApplyCodeFixArgs`（两个字符串分别是「代码块原文」与「修复后代码」，第 1 第 2 位互换会静默替换错内容）与 `chapterCodeAssistArgs`（string/enum/string 混合）。建议改用 object（或至少 `.describe()` 标注每个位置含义），让边界校验具备自解释能力。
- **[low/security]** `199` `saveTextArgs` / `saveTextFileArgs` 的首参实际是「建议文件名」，会进入 `dialog.showSaveDialog` 的 `defaultPath`。目前 electron/ipc.ts:3207/3349/3366 靠各自 handler 调 `path.basename()` 兜住，schema 层却允许 `/`、`\`、`..`、NUL、换行等任意字符（`.max(MAX_TITLE)` 之外无约束）。既然本文件声明要覆盖「会拼路径」的通道，建议把文件名净化前移到边界，避免以后新增通道忘记 basename 就直接把用户输入拼进路径；另外此处缺少 `.min(1)`，空串依赖 handler 的默认名兜底，最好显式化。

### `shared/schemas.ts`（7 条）

- **[high/bug]** `158` **主题枚举与 `ReaderStyle` 类型漂移，会导致排版结果无法应用/无法撤销（高危）**

`shared/types.ts:108` 中 `ReaderStyle.theme` 已包含 `'night'`（`SettingsDialog.tsx` 提供该选项，`useReaderStyle.ts:34` 会读回该值），但这里漏掉了 `'night'`。由于 `satisfies z.ZodType<ReaderStyle>` 只做单向可赋值检查（窄枚举可赋给宽联合），TypeScript **不会报错**，问题只在运行时暴露：

- `electron/db.ts:673` `applyContent('source')`：排版 artifact 的 `style.theme === 'night'` 时 `formatArtifactSchema.safeParse` 失败，直接抛出“这份排版的格式异常，无法应用。”，用户拿不到已付费生成的排版结果。
- `electron/db.ts:634` `undoContentApply`：撤销快照里的 `style` 来自 `getBookStyle()`（可为 `'night'`），parse 失败后抛“撤销快照已损坏。”，等于撤销能力失效、旧正文无法恢复。

建议把主题列表抽成常量并与类型做双向校验（见下一条的 exhaustiveness 写法），确保新增主题时编译期就失败。
- **[medium/maintainability]** `28` 这里（以及 `DIVERGENCE_TYPES` / `RELATION_NODE_KINDS` / `RELATION_ROLES` / `RELATION_EDGE_KINDS`）的 `as const satisfies readonly NoteKind[]` 只校验“数组元素都是合法枚举值”，**不校验是否覆盖了联合类型的全部成员**。结合 `noteSchema` 被用于 `notesArtifactSchema`（`electron/db.ts:640` 撤销路径没有 `db-notes.ts:786` 那样的损坏行修复兜底），一旦 `shared/types.ts` 新增 `NoteKind`/`RelationRole` 而忘记同步这里，会出现“合法数据被 schema 拒绝、整份笔记 artifact 无法恢复”的静默回归。本文件中 `theme` 漏掉 `'night'` 就是这个缺陷已经真实发生的例证。建议加一个双向（穷尽性）断言，或反过来由 schema 推导类型。
- **[medium/bug]** `152` `fontSize` / `lineHeight` / `paragraphSpacing` 完全没有边界，`z.number()` 在 zod 3 中接受负数、0 与 `Infinity`。这里的 `readerStyleSchema` 不只是 UI 偏好校验，它嵌在 `formatArtifactSchema.style` 中，而 `electron/db.ts:690` 会把解析出的 `style` 直接 `saveBookStyle` 落库——AI 返回异常值（或损坏的历史 artifact）会把某本书的阅读样式永久写成不可读状态，且因为已落库而难以自愈。建议与同文件已加约束的 `letterSpacing`/`fontWeight`/`maxWidth` 保持一致，给出合理区间（可参考 `DEFAULT_READER_STYLE`）。
- **[medium/bug]** `184` `NoteReport`（`shared/types.ts:229/231`）还包含 `cached?: boolean` 与 `cachedTokens?: number`，这里没有声明。`z.object()` 默认剥离未知键，且 `satisfies z.ZodType<NoteReport>` 对“缺少可选字段”同样不会报错，因此这两个字段会在 `notesArtifactSchema.safeParse` 之后被静默丢弃——`electron/db.ts:655` 撤销笔记恢复时会用剥离后的 report 覆盖 `saveNoteReport`，缓存命中与省下的 token 统计就此丢失（与本项目“成本统计”目标直接冲突）。建议补齐字段；同时可考虑对这类“完整落库结构”的 schema 加 `z.strictObject` 或双向类型断言，让字段漂移在编译期暴露。
- **[low/maintainability]** `63` `noteSchema` 与 `generatedNoteShape` 重复声明了 `title`/`content`/`quote`/`quoteVerified`/`tags`/`section`/`importance`/`role`/`divergences` 九个字段的约束，且约束并不完全一致（例如 `content` 一处 `trim().min(1)`、一处无约束；`divergences` 一处 optional、一处必填）。这类复制极易在后续新增字段时只改一处，导致“生成校验通过、落库校验失败”或反之。建议抽出一个共享的 core shape，两个 schema 分别 `...coreShape` 后仅覆盖必填性差异。
- **[low/maintainability]** `70` 文件顶部已确立“枚举列表先声明为具名常量再喂给 `z.enum`”的约定（`NOTE_KINDS`、`RELATION_NODE_KINDS` 等），但下面多处枚举值直接内联字面量：`author: z.enum(['ai','user'])`、`color`（`NoteColor` 已在 types.ts 定义）、`theme`、`mode: ['fast','standard','deep']`（`GenerationMode`）、`degraded.stage`（`GenerationStage`）、`role: ['user','assistant']`。内联后既无法复用，也失去了与类型常量的单点关联（`theme` 漏 `'night'` 正是这种漂移的结果）。建议统一抽成常量并配合穷尽性断言。
- **[low/maintainability]** `146` `chatTurnsSchema`、`labMergeGroupsSchema`、`labDuplicatePairsSchema` 在整个仓库（含 `tests/`）都没有任何引用，属于死代码。要么它们对应的 lab 输出（对话轮次、标签合并组、重复笔记对）实际上缺少了入参/出参校验（若是，应在对应 IPC 或 AI 输出解析处接上），要么应删除以免误导后续维护者以为这些边界已被校验。

### `shared/types.ts`（6 条）

- **[medium/bug]** `977` `REFERENCE_AI_PRICING` 的键与 `PROVIDER_PRESETS.suggestedModels` 的模型 ID 存在不一致/缺失：本行的 `'kimi-k2.7-code'` 与下一行的 `'claude-haiku-5-5'`（价目表里写的是 `'claude-haiku-5.5'`）都没有对应条目；智谱预设里的 `'glm-4-plus'` 同样缺失。`electron/ai/usage.ts` 的 `priceOf()` 只做大小写不敏感的精确匹配（`pricing[model]` / key.toLowerCase 比较），匹配不到时 `estimateTokenCost()` 直接返回 0，因此这些模型被选用后统计页会显示「费用 0」，用户会以为免费而实际在扣费——属于静默的成本低估。建议统一 ID 命名规则（点号 vs 连字符只保留一种），并补齐条目；若能加上「价目表缺该模型时界面显示『未计价』而不是 0」会更安全。
- **[medium/maintainability]** `1859` `ReadingApi` 接口里 `compareChapterNotes` / `compareBookCompose` 被重复声明了两次（本处与上方 `cancelComposeSectionRewrite()` 之后各一次）。TS 允许接口中同名同签名成员存在（视为重复声明/重载），不会报错，但会带来两个隐患：1) IPC 契约出现两份真相，后续只改一处签名时会产生「重载」语义，preload 与主进程实现可能静默不一致；2) 阅读者误以为存在两种调用形式。建议删除这一份重复声明，只保留一处。
- **[low/maintainability]** `311` `BackgroundTaskRecord` 把任务种类和状态都用内联 union 重写了一遍，与文件后面定义的 `AiJobKind`（'notes' | 'format' | 'compose' | 'translate'）和 `AiJobStatus`（'running' | 'done' | 'error' | 'cancelled'）完全重叠（status 只多了 'paused'）。同一个「任务类型」概念存在两份定义，后续新增一种任务（例如 'summary'）很容易只改一处，导致任务中心与 AI 任务快照的类型对不上。建议把 `AiJobKind` / `AiJobStatus` 定义移到本接口之前，然后复用：kind 用 `AiJobKind`，status 用 `AiJobStatus | 'paused'`。
- **[low/maintainability]** `1412` qwen TTS 的 6 个配置字段（baseUrl / model / voiceA / voiceB / voiceEn / pricePerK / voices）在 `SettingsView`、`SettingsPatch` 和 `TtsStatus.qwen` 三处各写一遍。三处字段可选性还不同（View 必填、Patch 可选），新增音色字段时需要同步改三处，漏改会造成设置写入后 `getTtsStatus()` 读不到（undefined 音色传给 TTS 接口）。建议抽出 `QwenTtsConfig` 接口，`SettingsView` 用 `qwenTts: QwenTtsConfig`、`TtsStatus.qwen` 复用同一结构，`SettingsPatch` 用 `Partial<QwenTtsConfig>`。
- **[low/maintainability]** `1539` `Array<{ chapterId: string; title: string; message: string }>` 这个「失败章节」结构在本文件中重复出现 4 次（`BackgroundTaskRecord.failures`、`BookTranslationDoneEvent.failed`、`BookFormatDoneEvent.failed`、`BookGenerationDoneEvent.failed`）。重复内联对象类型一旦某处字段名改动（例如 title 改成 label），其它三处不会报错，渲染层按字段聚合失败列表时就会出现 undefined。建议抽出一个命名类型统一复用。
- **[low/maintainability]** `1815` `getLabArtifact(tool: string, ...)` / `listLabArtifacts(tool: string, ...)` / `saveLabArtifact({ tool: string ... })` 直接用裸 `string`，而同文件已经有 `LabToolId` 联合类型。这些字符串同时是产物行的「作用域键」（tool + scope 定位同一份产物），渲染层写错一个字符（例如 'devils-adocate'）不会有任何编译错误，只会静默插入一条新的产物记录，表现为「历史产物不见了」。建议入口参数用 `LabToolId`（或 `LabToolId | (string & {})` 保留兼容历史 tool），至少让新增工具时能在这里获得类型约束。

### `src/App.tsx`（9 条）

- **[high/bug]** `587` 解锁流程存在“正确密码却被永久锁死”的风险：`loadAppData()` 内部 `Promise.all` 里包含 `hydrateReadingStats()` / `hydratePreferences()` / `bridge.listBooks()` / `bridge.getSettings()` 四个 IPC 调用，只要其中一个 reject（本地数据损坏、SQLite 打开失败、主进程异常），`await loadAppData()` 就会抛出，后面的 `setLocked(false)` 永远执行不到。AppLockScreen 只会把错误文案显示出来，用户即使密码正确也无法进入应用，只能重启（见 AppLockScreen.tsx:34-52）。

建议：先解锁再加载数据，或把加载失败与解锁状态解耦。
- **[medium/performance]** `210` 拖拽调宽存在两个问题：
1) `onMove` 每次 pointermove 都 `setSideWidth`，会触发整个 App 子树（ChapterList / Reader / NotesPanel / TaskCenter…）重渲染，拖动时明显掉帧。宽度只是 `--side-width` CSS 变量，建议拖拽过程中直接写 DOM（`workspaceRef.current.style.setProperty('--side-width', ...)`），`onUp` 时再落到 state；或用 `requestAnimationFrame` 合并。
2) 监听器没有随组件卸载清理，也没有 `pointercancel` 分支；一旦指针在窗口外释放（Electron 中拖到标题栏/另一窗口），`pointermove`/`pointerup` 与 `body.style.cursor/userSelect` 会残留，页面文本长期无法选中。建议改用 `event.currentTarget.setPointerCapture` + 增加 `pointercancel` 并保存/恢复 body 原有样式。
- **[medium/maintainability]** `272` “重新拉取书架列表”这段逻辑在本文件重复了 4 次（`handleBooksChanged`、这里的 `schedule`、`BookTrashDialog.onChanged`、`ChapterTrashDialog.onChanged`），且都用 `.catch(() => undefined)` 静默吞掉 IPC 失败——刷新失败时用户会继续看到过期的总字数/笔记数而毫无线索。建议统一复用 `handleBooksChanged`（可在其中加一次 `setToast({ kind: 'error', ... })`），其余位置只调用它。
- **[medium/bug]** `463` 同上：渲染期写 ref。`backgroundViewRef` 被 `useTasks({ isJobVisible })` 读取来决定任务是否可见，渲染被 Suspense 丢弃/回退时 ref 已提前更新，会出现“视图还在旧值、任务已被判定为可见/不可见”的状态错乱。应改到 `useEffect(() => { backgroundViewRef.current = {...} }, [mainView, chapter?.id, book?.id])` 中赋值。
- **[medium/bug]** `609` 在渲染函数体内直接写 ref（`shelfActions.current = {...}`）属于渲染期副作用。本文件里大量使用 `lazy()` + `Suspense`（BookCompose / SearchDialog / SettingsDialog 等），并发渲染下某次渲染可能被丢弃或重放，ref 却已经指向“从未 commit 的那一帧”的闭包，`useBookshelf` 通过 ref 调用到的 `resetChapterView` / `refreshBookmarks` / `notify` 可能捕获过期的 `chapter`/`setReaderStyle`。请把它挪到 `useEffect`（或 `useLayoutEffect`）里，符合“latest ref”惯例且对 StrictMode 双调用安全。
- **[medium/maintainability]** `924` 这里的主视图渲染是一个 9 层深的三元链（manual / lab / weekly / stats / notes / map / content / compose / reader / library），下面 TaskCenter 的 `retry` 分支同样是多层嵌套三元。项目规范明确禁止嵌套三元：这种写法每次新增视图都要改动整条链，JSX 可读性与 diff 定位都很困难，也很容易漏掉 `null` 分支。

建议抽成映射或早返回的 render 函数，例如 `renderMainView()` 内部用 `switch (mainView)`，或 `const VIEW_RENDERERS: Record<MainView, () => JSX.Element | null>`，本文件只保留 `{VIEW_RENDERERS[mainView]()}`。
- **[medium/bug]** `1240` 乐观更新回滚条件是 `if (previous)`：当书籍原本没有 `shelfStatus`（后端返回 `undefined`/空串）时，写请求失败后不会回滚，UI 会永久停留在用户点击后的状态，与 SQLite 中的数据不一致（书架/统计页显示的错误分组也可能被后续 `listBooks` 覆盖回来，造成“状态跳变”）。

建议无条件回滚到捕获值：`setBooks((current) => current.map((b) => (b.id === bookId ? { ...b, shelfStatus: previous as BookSummary['shelfStatus'] } : b)))`，或失败后直接调用 `handleBooksChanged()` 以服务端为准。
- **[low/maintainability]** `85` 布局魔法数字 1150（断点）、340/720（宽度上下限）、500（默认宽度）在本文件重复出现 5 处：`loadSideCollapsed`、`loadSideWidth`、`onResize`、`startSideResize` 的 clamp、`onDoubleClick` 复位，以及侧栏键盘 `onKeyDown` 的 clamp。任一处改动都会造成不一致（例如 `<= 1150` 与 `> 1150` 已经分写两处）。建议在模块顶部提取 `const SIDE_BREAKPOINT = 1150`、`const SIDE_MIN/WIDTH/MAX` 并统一使用。
- **[low/bug]** `1536` 多处对返回 Promise 的 IPC 调用只加 `void` 而没有 `.catch`：`bridge.cancelBookImport()`（此处）、TaskCenter `onCancel` 里的 `cancelGeneration/cancelFormat/cancelBookCompose/cancelTranslation/cancelOcrImport`、`onDismiss` 里的 `bridge.dismissAiJob(id)`、以及 `shelfActions.current.refreshBookmarks` 中的 `void refreshBookmarks(bookId)`。取消失败（主进程任务已结束、IPC 通道异常）会产生 unhandled rejection，用户点了“取消”却看到任务仍在跑且没有任何反馈。建议统一包一层 `.catch((err) => setToast({ kind: 'error', text: messageOf(err) }))`。

### `src/assets.d.ts`（1 条）

- **[low/maintainability]** `1` 该声明与 Vite 自带的类型定义重复：tsconfig.json 中已配置 `"types": ["vite/client"]`，而 `node_modules/vite/client.d.ts` 已经声明了通配模块 `declare module '*?raw' { const src: string; export default src }`，`src/components/ManualView.tsx` 中 `import manual from '../assets/user-manual.md?raw'` 无需本文件即可正确推断为 `string`。因此本文件当前属于冗余（实质无效）代码：既不会带来额外的类型安全，后续若新增 `*.txt?raw`、`*.html?raw` 等导入也不会被此处覆盖，容易让维护者误以为必须在此登记才能使用 `?raw`。建议二选一：1) 直接删除 src/assets.d.ts（依赖 vite/client 即可）；2) 若确有保留必要（例如未来可能收窄 `types` 配置、或 electron 侧独立 tsconfig 不包含 vite/client），则把模式改为更通用的写法并补充注释说明保留原因，避免只覆盖单一 `.md` 扩展名。

### `src/components/AppLockScreen.tsx`（9 条）

- **[high/security]** `19` **限流状态仅存于渲染进程内存,可被轻易绕过(应用锁强度缺陷)**

`failures` / `cooldown` 都是 `useState`,重新加载渲染进程(Ctrl+R / 视图重载)或重启应用即归零,攻击者可以无限次尝试密码,5 次 + 10 秒冷却实际起不到暴破防护作用。此外 `cooldown` 也没有记录截止时间戳,重启后无法恢复剩余冷却。

建议:把失败次数与冷却截止时间持久化(如 `localStorage` 记录 `lockFailures` / `lockCooldownUntil`),更好的做法是把限速放到主进程 `bridge.verifyAppLock` 侧(与 settings.json 同生命周期),渲染层只做展示。
- **[medium/bug]** `23` **倒计时 effect 写法导致计时漂移 + 冷却结束后错误文案残留**

1) 依赖数组里放了 `cooldown`,每次 tick 都会 `clearInterval` 再 `setInterval`,把渲染耗时也累加进等待窗口,10 秒冷却实际会 >10 秒。建议记录 `cooldownUntil` 截止时间戳,interval 只依赖“是否处于冷却”这个布尔值,每次 tick 用 `Math.ceil((deadline - Date.now())/1000)` 计算剩余秒数。
2) 冷却归零后,`setError` 写入的“尝试次数过多,请 10 秒后再试”仍然挂在 `role="alert"` 上,用户已可重新输入却看到过期报错,易误判为仍被锁定。建议在冷却结束时清理 error。
- **[medium/bug]** `34` **校验用 trim、提交用原值,两者不一致;且异步失败时不清空输入**

守卫条件是 `!passcode.trim()`,而实际提交的是未 trim 的 `passcode`。用户从剪贴板粘贴带首尾空格的密码时,按钮可点但校验必然失败,白白消耗一次尝试额度(并可能触发冷却)。建议在此处明确策略:`onUnlock(passcode.trim())`,或者在注释中说明“密码允许首尾空格,校验仅用于排除纯空白输入”,避免后续改动引入回归。另外 `catch` 分支没有 `setPasscode('')`,失败语义与 `!ok` 分支不一致。
- **[medium/maintainability]** `42` **i18n 文案被拆成句子碎片,英文下无法正确翻译**

`t('尝试次数过多，请')`、`t('秒后再试。')` 这类半句 key 一方面在 EN 词典里几乎不可能命中(会以中文原样回退),另一方面英文语序(如 “Too many attempts. Please try again in 10 seconds.”)无法靠拼接还原。建议整句作为 key,用占位符函数替换(例如 `t('尝试次数过多，请 {seconds} 秒后再试。', { seconds: COOLDOWN_SECONDS })`),并确认 `hasTranslation` 覆盖该条。
- **[medium/maintainability]** `44` **剩余次数提示同样存在碎片化翻译与英文单复数问题**

1) `t('还可以尝试')` + 数字 + `t('次尝试。')` 是重复的句子碎片拼接模式,和上一条一样无法在 EN 词典中命中。
2) 数字为 1 时英文会得到 “1 more attempts.” 的单复数错误,项目里已有 `countUnit(count, many, one)` 专门处理这种情况,此处未使用。
3) 与 `MAX_ATTEMPTS - next <= 2` 这个阈值相关的“魔法数”也建议抽成常量(如 `WARN_REMAINING_ATTEMPTS = 2`)并加注释说明业务含义。
- **[medium/security]** `48` **底层错误消息直接透到 UI,既有 i18n 缺失也可能泄露内部细节**

`err.message` 来自 `bridge.verifyAppLock` / `loadAppData`(IPC 与 SQLite 层),可能是英文技术字符串甚至包含数据目录路径、SQL 片段等内部信息,在锁屏这种未解锁界面上展示存在信息暴露面,且未走 `t()` 翻译。建议 UI 统一展示友好文案(如 `t('解锁失败,请重试。')`),原始错误用 `console.error` 或 toast 分级输出。
- **[medium/bug]** `76` **`void bridge.openDataDir()` 无异常处理,IPC 失败会产生 unhandled rejection 且用户无反馈**

`openDataDir` 返回 `Promise<void>`(`ipcRenderer.invoke`),主进程 `shell.openPath` 失败或 IPC 通道异常时会 reject,这里用 `void` 吞掉了结果,既不反馈给用户也可能触发未处理拒绝。建议加 `.catch` 并复用 `setError`/toast 反馈。

另:该按钮与 SettingsDialog 中的“打开数据目录”按钮逻辑完全重复,建议抽成公共小组件或 `renderOpenDataDirButton()` 复用。
- **[low/bug]** `40` **失败计数在冷却开始时就清零,而非冷却结束时**

`setFailures(0)` 与 `setCooldown(COOLDOWN_SECONDS)` 同时执行,意味着冷却期间计数已经是 0。一旦后续有任何绕过 `cooldown > 0` 守卫的提交路径(例如新增按钮/快捷键,或上一条建议里的持久化改造),就会重新获得完整 5 次额度。建议把清零时机改到冷却归零时,让 `failures` 语义始终是“本轮已用次数”。
- **[low/style]** `74` **按钮文案使用嵌套三元,违反评审规范**

`busy ? … : cooldown > 0 ? … : …` 属于嵌套三元表达式(规范明确禁止),同时这里也复用了 `请等待 {n} 秒` 的碎片拼接。建议提前提取为变量,可读性更好也便于后续加测试。

### `src/components/BookCompose.tsx`（13 条）

- **[high/bug]** `164` `loadCompose()` 无条件覆盖编辑器内容并清空 `dirty`，会静默丢失用户未保存的手工修改。该函数会在多个异步场景被触发：`composeTick`（`onContentCurrent` 外部内容变更事件）、AI job 完成回调 `apply(job, true)`、以及 `compose()` / `saveArticle()` 之后。若用户正在 textarea 中编辑（`dirty === true`）时后台 compose 任务完成并推送事件，编辑内容会被直接丢弃且无任何提示。建议在覆盖前判断 `dirty`（或 `editing`），例如保留本地草稿、只刷新 history，或用 `confirmDialog` 询问后再覆盖。
- **[high/bug]** `309` 缺少整本排版的进度/结果监听：本组件只订阅了 notes、generation、compose 事件，没有订阅已存在的 `bridge.onBookFormatProgress` / `bridge.onBookFormatDone`。后果是：1) `formatting` 只在 `formatBook()` 开始时置 true、只在 `cancelFormat()` 置 false，排版自然完成后 UI 会永久停在「整本排版中…」并一直禁用按钮，必须重挂载才恢复；2) `formatProgress` 永远停在初始的「正在准备排版 / 0/0」，进度条不动；3) `setFormatResult` 在全文件只被调用过一次（置 null），因此下面 `formatResult && !formatResult.cancelled`、`formatResult?.failed.length` 等汇总与「查看排版失败章节」分支全部是死代码，排版失败章节对用户完全不可见。建议在同一个 effect 内补齐两个订阅（按 `event.bookId` 过滤）并在 cleanup 中解绑。
- **[medium/maintainability]** `134` 与主进程合并逻辑强相关的业务常量被硬编码在组件里：批次大小 `7000`、精炼版目标比例 `0.55`、完整版 `0.82`、快照错误有效期 `10 * 60 * 1000`、历史版本条数 `40`。这些数字只是展示用的估算，一旦 electron 侧分块策略调整，界面预估就会与真实请求数/目标字数严重偏离，且无法统一调参。建议抽到 `src/lib/book-compose.ts`（例如 `COMPOSE_BATCH_CHARS`、`TARGET_RATIO`）并与主进程共用同一份常量。
- **[medium/bug]** `304` 两个问题：1) `window.setTimeout` 的句柄未在 effect cleanup 中清除，组件卸载或切换到别的书后定时器仍会触发，继续发起 IPC 合并并对已卸载组件 setState；2) 该 effect 依赖数组只有 `[book.id]`，而回调里引用了 `compose`（其内部又依赖 `composing`、`generatedChapters` 等渲染期值），属于过期闭包，`force=true` 只是恰好绕过了 `generatedChapters === 0` 判断，一旦将来去掉 force 就会误判。建议记录 timer id 并在 cleanup 中 `clearTimeout`，同时把 `compose` 用 `useCallback` 包装并加入依赖（或改用 ref 调用最新版本）。
- **[medium/bug]** `352` 取消类操作没有错误处理：`cancelFormat` / `cancelGeneration` / `cancelCompose` 都是裸 `await bridge.*`，而调用处写成 `void cancelFormat()`，一旦 IPC reject 就是未处理的 Promise rejection，且 UI 已置为「已取消」而主进程任务可能仍在跑，状态不一致。建议 try/catch 后用 `setError` 提示，并把状态回置放进 finally。
- **[medium/bug]** `414` `composing` / `generation.running` 是 React state，同一渲染帧内连续点击（双击或快速点击「一键成稿」+「重新合并」）时闭包读到的仍是旧值 false，重入保护失效，可能并发发起两次合并/整本生成任务，直接翻倍 token 费用（与项目「AI 成本上限」优先级冲突）。建议用 ref 做同步互斥，例如 `if (composeLockRef.current) return; composeLockRef.current = true`，在 finally 中释放；`generateBook`/`oneClick` 同理。
- **[medium/bug]** `433` 用异常文案做流程判断很脆弱：项目走 i18n（中文原文为 key，英文环境会替换成英文句子），一旦提示语被改写或主进程返回「Aborted」/「AbortError」等不同措辞，取消就会被误报为红色错误，用户以为合并失败。建议主进程返回结构化的错误码（如 `err.code === 'cancelled'`）或自定义 Error 子类来判断，而不是匹配本地化字符串。
- **[medium/bug]** `448` 切换历史版本同样会丢弃未保存的编辑：函数后续直接 `setArticle(...)` + `setDirty(false)` + `setEditing(false)`，而调用处是 `onChange={(value) => void selectVersion(value)}`，用户误点下拉框即失去当前草稿。建议在 `dirty` 时先 `confirmDialog` 确认，或阻止切换。另外该函数标记为 `async` 却没有任何 try/catch（虽当前无 await，属遗留结构），若后续加入 IPC 调用会变成未处理 rejection。
- **[medium/maintainability]** `546` 重复代码：`restoreSelectedVersion` 与 `saveArticle` 的函数体几乎完全相同（同样的 `setBusyAction('save')` → 组装 `{...result, markdown: article, outputChars: article.length}` → `bridge.saveLabArtifact` 入参 → `loadCompose()` → catch/finally），只有提示文案与是否 `setResult/setDirty` 有别；同时 `err instanceof Error ? err.message : String(err)` 在本文件重复出现 8 次。建议抽两个小工具：`const toMessage = (err: unknown) => ...` 与 `persistDraft(next, notice)`，减少后续改一处漏一处的风险。
- **[low/style]** `275` 链式（嵌套）三元，建议改为查表 + 回退，可读性与可维护性更好；同时该监听未过滤 `event.chapterId` 是否属于本书，其他书籍章节的 partial 事件也会改写本书的状态文案。
- **[low/maintainability]** `321` 变量遮蔽：`formatBook` 内的 `const result`（对话框返回值）与组件状态 `result`（`BookComposeResult`）同名，`compareWithModel` 内也存在同样的遮蔽。当前逻辑没错，但后续在这两个函数里想读成稿结果时会静默拿到对话框对象，极易引入 bug。建议改名为 `choice` / `comparison`。
- **[low/bug]** `586` 把文件扩展名 `.md` 放进 i18n key 里不安全：翻译命中后若被写成「.MD」「md」或带全角字符，导出的文件类型/后缀会出错（该 key 也不便翻译校对）。建议只翻译文案部分再拼接常量，例如 `` `${book.title}${t(' 整本读书笔记')}.md` ``。
- **[low/style]** `719` 嵌套三元表达式（本文件还有多处）可读性差且违反项目规范：此处三层条件混在 JSX 中。建议提成小函数或映射，例如 `function generateLabel(): string { if (generation.running) return t('生成中…'); return missing > 0 ? ... : t('全部章节已生成') }`，在 JSX 里写 `{generateLabel()}`。

### `src/components/BookTrashDialog.tsx`（7 条）

- **[high/bug]** `93` **确认文案里的数量是点击时的快照，而 `emptyBookTrash()` 清空整张表**（高，数据丢失风险）

本对话框只在 `open` 变化时拉取一次列表，列表本身不会自动刷新；`emptyBookTrash()` 在主进程执行的是 `DELETE FROM book_trash`（electron/db-books.ts:1220），删除的是「当前表里的全部行」而不是用户看到的这 N 本。

因此在对话框打开期间，如果其他入口（另一窗口、导入流程、后台 prune 之后重新入栈等）又有新书进入回收站，确认框显示「彻底删除 N 本书」，实际会永久删除超过 N 本（含章节与笔记，且不可恢复）。建议：确认通过后先重新 `listTrashedBooks()` 校验条目集合是否仍与快照一致（不一致则刷新列表并要求用户再次确认），或改为按选中的 id 列表逐个 purge。
- **[medium/maintainability]** `19` **硬编码 `'zh-CN'` + 跨文件重复代码**（中）

1. 本应用已支持中英双语（src/lib/i18n.ts 有 `getLocale`/`setLocale` 与 en.json），但日期格式化写死 `'zh-CN'`，切到英文界面后时间仍按中文习惯输出，属于业务相关的硬编码值。
2. 这段 `deletedLabel` 与 ChapterTrashDialog.tsx:15、NoteTrashDialog.tsx:29 完全重复（WebDavPanel.tsx:11 也是同类逻辑），后续修改 locale/格式需要改 4 处。

建议抽取到 src/lib（如 `formatTrashDate`），并按当前 locale 取 `zh-CN`/`en-US`。
- **[medium/bug]** `22` **缺少 `useLocale()`，语言切换后本组件不会重渲染**（中）

`t()` 只是普通函数、不订阅 locale 变化（src/lib/i18n.ts:66），所以项目里 36 个组件（含同类的 NoteTrashDialog、ConfirmDialog、ChapterTrashDialog 的宿主场景）都会显式调用 `useLocale()` 来获得响应式重渲染。本组件通篇使用 `t()` 却没有调用，导致在对话框保持打开时切换语言，标题、按钮、提示文案会停留在旧语言。
- **[medium/bug]** `27` **Esc 关闭对话框未受 `busy` 保护**（中）

这里把 `onClose` 直接交给了 `useDialogFocus`，而 `useDialogFocus` 在 Escape 分支里会无条件调用 `closeRef.current()`（见 src/lib/useDialogFocus.ts:46）。本组件其它两处关闭入口都做了保护：遮罩 `onMouseDown={() => !busy && onClose()}` 和关闭按钮 `disabled={Boolean(busy)}`，唯独键盘 Esc 漏掉了。

后果：在「恢复 / 彻底删除 / 清空回收站」的 IPC 仍在进行时按 Esc，对话框立即隐藏，但异步回调稍后仍会对本组件 `setBooks/setError`。用户会丢失删除失败的错误提示（可能反复重试造成误删），且重新打开时 `busy` 可能尚未复位，导致列表按钮短暂全部 disabled、文案显示「处理中…」。建议与另两处保持一致。
- **[medium/bug]** `32` **重新加载时未清空旧列表，骨架屏与过期数据同时渲染**（中）

`loading` 置为 true 时没有重置 `books`。第二次打开回收站（`open` 由 false→true 触发 effect）时，上一轮缓存的条目仍会渲染，并且这些行的「恢复 / 彻底删除」按钮不受 `loading` 限制，用户可以在列表尚未刷新完成时对可能已被清理/已恢复的 id 发起操作；底部「N 本书」计数也是过期值。

建议拉取前先 `setBooks([])`，或在 `loading` 为 true 时不渲染 `trash-list` 与底部操作按钮。
- **[low/maintainability]** `58` **该分支实际不可达（死代码），且主进程错误文案未走 `t()`**（低）

主进程 `books:trash-restore` 在 `restoreTrashedBook()` 返回 null 时已经直接 `throw new Error('回收站里没有这本书，或原书已经存在。')`（electron/ipc.ts:1650），因此 `await` 的结果不会是非空之外的值，这里的 `if (!book)` 永不成立。同时用户真正看到的错误提示来自上面那句硬编码中文，绕过 `t()`，在英文界面下不会被翻译。

建议保留 null 判断仅作类型收窄（去掉抛错、或改为注释说明为防御性代码），并让主进程错误码可被前端映射到本地化文案。
- **[low/maintainability]** `72` **分片式 i18n 拼接会产生不可翻译的英文句子**（低）

这里把一个完整句子拆成 5 个 `t()` 片段再按中文语序拼接：英文下会得到类似 "Permanently delete《Title》and 12 chapters, 30 notes? ..." 的破碎文案，且 `chapterCount`/`noteCount` 无法做单复数变化。i18n.ts 已专门提供 `countUnit(count, many, one)` 处理该场景（NoteTrashDialog 等已在使用），建议整句作为 key 并用占位符/`countUnit` 组装。下方 `empty()` 的 `${books.length} ${t('本书及其章节、笔记？…')}` 同理。

### `src/components/ChapterList.tsx`（8 条）

- **[medium/bug]** `44` 分组 key 不保证唯一，会产生重复 React key。`buildBlocks` 只在“与上一个 block 的 key 不同”时新建 group，因此当同一分篇的章节不连续时（中间插入 `partTitle` 为 null 的章节、或另一个分篇后又回到同一 partIndex/partTitle），会生成两个 `key` 完全相同的 group block；`blocks.map` 中 `key={block.key}` 就出现兄弟节点重复 key，触发 React 警告，且折叠状态/子节点复用会错乱（折叠 A 同时把另一段 A 也折叠），`part-count` 也只显示其中一段的数量。建议为 block 增加唯一标识（如拼入首章 id），或在 `buildBlocks` 阶段直接按 key 合并同名分组。
- **[medium/bug]** `73` `collapsed` 的键仅由 `${partIndex}:${partTitle}` 组成，不含书本标识。ChapterList 实例在切换书籍时被复用（App 中未按 bookId key 重挂载），因此：1) A 书的折叠状态会泄漏到 B 书的同名分篇（如“1:第一部”）上，用户看到 B 书分篇被意外折叠；2) 分篇重命名后旧 key 永远留在 Set 中，条目只增不减。建议把 bookId 纳入 key 前缀（需在 props 里透传），或在 book 切换/`chapters` 根引用变化时重置 `collapsed`，并在 effect 里清理已不存在的分组 key。
- **[medium/performance]** `74` `visible`/`hiddenCount`/`blocks` 在每次渲染都重新计算（filter + 全量分组）。App 中 `progress={book.progress}` 随阅读滚动持续变化，加上所有回调都是内联箭头函数，侧栏每次滚动都会重跑 `buildBlocks` 并重建全部章节行；对千章级别的书（EPUB/PDF 导入常见）是明显的重复开销。建议用 `useMemo` 以 `chapters` 为依赖缓存 `visible` 与 `blocks`。
- **[medium/bug]** `201` 两处问题：1) `block.chapters[0]?.chapter.partIndex` 为 `null` 时（`partKey` 用 `?? 0` 兜底，说明数据里确实存在有 `partTitle` 但 `partIndex` 为 null 的章节），点击重命名按钮静默无效，用户得不到任何反馈，属于不可见的失败路径；2) `!=` 属于宽松比较，违反项目规范（禁止 `==`/`!=`）。
- **[low/bug]** `133` 删除是不可逆的数据丢失操作（连同类笔记一并删除），但这里只挂了 `.then`，没有 `.catch`：弹窗 promise 被拒绝或 `onDelete` 内部抛错时会变成 unhandled rejection，用户既不知道删除失败也没有重试入口。建议补 `.catch` 并走统一的错误提示通道。
- **[low/bug]** `157` `progress` 直接参与样式计算且未做区间保护。`book.progress` 来自本地 SQLite/同步合并链路，一旦出现 NaN 或越界值（>1、null 转成 number 失败等），这里会渲染出 `width: NaN%` 或 `width: 300%`，进度条视觉上失效。建议 clamp 到 [0, 100]。
- **[low/bug]** `165` 书签区头部展示的是 `bookmarks.length`（总数），但列表只渲染前 8 条，且没有任何“查看全部/更多”入口，用户会以为书签丢失。`8` 也是无语义的魔法数字。建议提取具名常量，并让计数与实际渲染条数一致或补上展开入口。
- **[low/maintainability]** `199` i18n 拼接风格不一致：上面章节行用的是 `${t('重命名')} ${chapter.title}`（空格在模板里），这里把空格塞进词典 key `t('重命名 ')`，为此专门在 `locales/en.json` 里多出一条带尾随空格的条目，极易因空格丢失/格式化而被破坏（key 未命中时静默回退中文）。建议统一为模板内加空格。

### `src/components/ChapterTrashDialog.tsx`（6 条）

- **[medium/maintainability]** `18` 这里硬编码了 `'zh-CN'`，与项目支持 zh/en 双语（`src/lib/i18n.ts` 的 `getLocale()`）不一致：英文环境下日期仍按中文习惯格式化。同时本组件是唯一没有调用 `useLocale()` 的对话框（`NoteTrashDialog`、`BookTrashDialog` 等同类组件都会调用），因此切换语言时已打开的对话框不会重渲染，`t()` 与日期格式都会停留在旧语言。另外该 `deletedLabel` 与 `BookTrashDialog.tsx`、`NoteTrashDialog.tsx` 中的同名实现完全重复，建议抽到 `src/lib` 复用。
- **[medium/bug]** `75` 重入保护不可靠：`purge()`/`empty()` 在 `await confirmDialog(...)` 期间 `busy` 仍是 `null`，此时其它行的“恢复/彻底删除”按钮并未禁用，用户可以并发触发第二个异步操作；而两个操作的 `finally { setBusy(null) }` 都是无条件清锁，先完成的那个会提前解锁，导致第二个仍在进行时按钮恢复可点，可能出现重复删除/状态错乱。另外 `empty()` 的确认文案用的是 await 之前捕获的 `chapters.length`，确认后数字可能已过期。建议进入函数即上锁（取消时再释放），并在 finally 中仅当 `busy` 仍是本次操作的标识时才清空，例如 `setBusy((current) => (current === item.id ? null : current))`。
- **[medium/bug]** `79` 彻底删除（purge）成功后没有调用 `onChanged()`，而 `restore()` 和 `empty()` 都调用了。purge 会在主进程级联清理该章节的笔记/书签/标记，父组件的 `onChanged`（App.tsx: `refreshBook(book.id)` + `bridge.listBooks()`）因此不会被触发，导致书架卡片、章节列表里的笔记计数等仍显示旧数据，直到下次手动刷新。建议与 `empty()` 保持一致，在本地过滤后补一次 `onChanged()`。
- **[low/style]** `33` 该处用 Promise 链式回调，与文件内其余异步逻辑（`restore`/`purge`/`empty` 均用 async/await）风格不统一，也增加漏写 `cancelled` 守卫的风险。建议改为内部 async 函数 + try/catch/finally。
- **[low/maintainability]** `123` 回收站保留期“30 天”在渲染层硬编码，而真实策略由主进程 `electron/db-books.ts` 的 `CHAPTER_TRASH_RETENTION_DAYS = 30` 决定（`BookTrashDialog` 等也有同样文案）。一旦保留期调整，此处承诺会与用户数据实际被清理的时间不符，属于数据丢失风险相关的误导。建议把该常量放到 `shared/types.ts`（或经 bridge 暴露）后动态插值到文案中。
- **[low/bug]** `134` 列表渲染条件只看 `chapters.length > 0`，而重新打开对话框时 `useEffect` 只是重新拉取，`chapters` 保留了上一轮数据：加载期间（以及加载失败时）会出现“正在加载…”/错误提示与过期章节行同时显示，用户点击这些过期行会对已被别处恢复或彻底删除的 id 发起 IPC 调用。建议改为 `!loading && chapters.length > 0`，或在请求开始时清空列表并单独渲染骨架屏。

### `src/components/ChatPanel.tsx`（11 条）

- **[critical/bug]** `40` 切换章节时 `artifactId` 未被重置（只有 `switchMode` 里才 `setArtifactId(null)`）。而下面的加载逻辑在 `!artifact` 时直接 return，不会写入新的 id：于是从章节 A 切到尚无存档的章节 B 后，`artifactId` 仍是 A 的 artifact id，`saveTurns` 会走 `bridge.updateLabArtifact(artifactId, …)` 分支，而 `updateLabArtifact` 只 patch title/content、保留原 scope —— 结果是把 B 的对话覆盖写进 A 的存档（A 的历史被销毁，B 也查不到自己的记录）。这属于本地笔记/SQLite 数据的静默丢失。建议在任何使 session/turns 失效的地方一并清空 artifactId（同时把 busy/streamingAnswer 复位，见下一条）。
- **[high/bug]** `133` session 守卫存在竞态：`finally` 里的 `setBusy(false)`（`regenerateLast` 同样如此）不受 `session === sessionRef.current` 保护。若在流式回答期间章节/refreshTick 变化使 sessionRef 递增，随后用户对新章节发起提问（busy=true），此时旧请求落地执行 `finally` 就会把新请求的 busy 置为 false —— 输入框/按钮提前解禁，可同时挂两个请求，且 `ask` 依赖闭包里的 `busy` 做互斥判断，重复扣费与状态错乱都会发生。另外 `regenerateLast` 里 `if (session !== sessionRef.current) return` 之后的 `finally` 仍会再次 `setBusy(false)`，同样问题。建议：让 session 失效的路径（加载 effect、`switchMode`）显式 `setBusy(false)`，并把 `finally` 改成 `if (session === sessionRef.current) { setStreamingAnswer(''); setBusy(false) }`。同时提示：`askChapterStream` 无取消接口，切章节/切模式后旧请求仍在消耗 token，至少应在 UI 上给出“该轮已被丢弃”的提示，而不是静默丢掉答案。
- **[medium/bug]** `22` i18n 用法缺陷：这两个常量在模块首次 import 时就调用 `t()`，而 `t()` 读的是模块级 `locale` 变量，`useLocale()` 切换语言不会重新求值，结果整组建议在 zh/en 间切换后永远停留在旧语言（中文态下取到英文串后 `EN[...]` 也查不回来，`t(suggestion)` 的二次翻译直接失效，见渲染处 `{t(suggestion)}`）。建议常量只存中文原文 key，渲染时再 `t(suggestion)`；或 `useMemo` 依赖 `useLocale()` 的返回值构造。
- **[medium/bug]** `67` 这段 seed 填充有两个问题：
1) 文案拼接重复了 blockquote 标记。词典里 `"请解释这段原文：\\n\\n> "` 的值本身就以 `> ` 结尾（en.json 第 1803 行），模板又紧跟一个 `}> `，最终 textarea 里是 `…\\n\\n> > 原文…`，渲染出的引用块多一层符号；
2) 直接 `setInput(...)` 覆盖用户正在编辑的草稿，划词求助时未发送的提问会静默丢失。建议改为在既有草稿后追加，并把 `> ` 标记只保留一处（同步更新 en.json 的 key/value）。
- **[medium/bug]** `98` `switchMode` 会清空会话并以空 turns 覆盖已保存的 artifact（`switchMode` 的按钮也没有 `disabled={busy}`，可在流式输出中触发）：用户在“问答/考考我”之间误点一次，之前整段对话就不可逆地丢失，且没有任何确认或可撤销提示。建议按 mode 分 scope 存档（如 `chapter.id + ':' + mode`）各自保留历史，或在有 turns 时先确认再清空；同时给模式按钮加 `disabled={busy}`。
- **[medium/bug]** `123` 持久化失败被完全吞掉：`updateLabArtifact` 在 artifact 已被删除时会抛“找不到这份生成内容。”（见 electron/db-content.ts），此时用户的整轮对话既没落库、界面也毫无提示，重新加载即丢失。作为数据丢失优先级的场景，应当把错误回灌到 `setError` 并清空 artifactId 以便下次重新 create。
- **[medium/bug]** `172` `regenerateLast` 漏了 `setSaved(null)`（`ask` 里有）。被重新生成的那一轮 index 不变，若此前已存为笔记，`saved === index` 仍为真，新的回答会显示“已存为笔记”并且按钮保持 disabled —— 用户无法把重新生成后的答案存进笔记，只能重新发送提问。
- **[low/bug]** `51` 对反序列化的存档内容只做了 `Array.isArray` 检查，没有校验每条 turn 的结构。`turn.citations.map(...)`、`citation.quote`、`Markdown text={turn.content}` 都假定字段存在且为 string；一旦库里/旧版本写入的 artifact 结构不符（或被外部导入污染），渲染阶段会直接抛错（白屏），而不是被下面的 `catch` 捕获（catch 只包住 JSON.parse）。建议过滤出合法条目后再 `setTurns`。
- **[low/bug]** `82` 自动滚动依赖里缺少 `streamingAnswer`：流式输出时消息高度持续增长，但滚动位置只在 turns/busy 变化时更新，用户看到的是开头几行，需要手动拖滚动条。这是本组件最主要的交互路径，建议把 `streamingAnswer` 加入依赖（如担心开销可改用 `requestAnimationFrame` 节流）。
- **[low/bug]** `101` 同上，`switchMode` 的写库失败也被静默忽略：模式切换在内存中生效、但远端/库里没有落库，重载后会话模式与真实状态不一致。建议至少 `setError` 提示一次。
- **[low/style]** `246` 这里使用了嵌套三元（`a ? b : c ? d : e`），项目规范禁止；且同样的 `mode === 'socratic' ? t('教练') : t('页边')` 在流式气泡里重复了一遍。建议抽一个组件内的 `tutorLabel()` 辅助函数，两处复用并消除嵌套三元。

### `src/components/Checkbox.tsx`（4 条）

- **[medium/bug]** `24` `aria-checked` 只能是布尔值，组件没有提供 indeterminate / mixed 能力。对于“全选”类场景（如章节列表头部的全选框），部分选中时语义与视觉都退化为“未选中”，读屏用户无法区分“全选/半选”，也容易导致用户重复点击造成理解偏差。建议把 `checked` 扩展为 `boolean | 'mixed'`，映射到 `aria-checked="mixed"`，并给容器加对应 class（如 `is-mixed`）由 CSS 渲染横线。
- **[medium/bug]** `28` `onClick` 中无条件调用 `event.stopPropagation()` 属于未在代码中说明的“隐藏行为”：它不仅在 React 合成事件层面阻断父级冒泡处理（当前主要用于 OrganizeDialog 这类“整行可点击 + 行内复选框”避免重复 toggle），还会阻断原生事件继续冒泡到 root/document 上的冒泡阶段监听器（例如 `src/components/Reader.tsx` 中 `root.addEventListener('click', onClick)` 这类全文点击逻辑），一旦 Checkbox 被放进带点击语义的容器中就会静默失效。项目内其它组件（各 Dialog 的 backstop）都是用 `onMouseDown` 阻断，与此处不一致。建议至少补一行注释说明意图，并把该行为做成可配置项，避免调用方无法关闭。
- **[low/other]** `25` 两处可访问名相关问题：1) 当调用方既不传 `label` 也不传 `ariaLabel` 时，按钮完全没有可访问名，读屏只会播报“复选框 未选中”，且不会有任何开发期提示；2) 当 `label`（可见文本）与 `ariaLabel` 同时存在时，`aria-label` 会覆盖可见文本，违反 WCAG 2.5.3 “Label in Name”，语音指令点击会失效。此外组件没有透传 `id` / `aria-describedby` / `title` 等原生属性，导致无法与相邻的 `field-hint` 说明文本关联（ImportDialog 等处已有此需求）。建议：可见 label 存在时优先用内容作为名字（或 `aria-labelledby`），仅在无 label 时使用 `ariaLabel`，并补一个开发期告警。
- **[low/maintainability]** `34` 勾选标记 `✓` 直接以文本子节点硬编码在组件里，靠 CSS `color: var(--white)` 与背景色对比来“露出”：一是图标字形与字体度量绑定在不同 macOS 字体下可能被裁切，且无法与 `src/components/Icon.tsx` 的图标体系复用；二是 `: ''` 会渲染一个空文本节点，属于无意义输出。建议仅条件渲染（否则返回 `null`），并把标记抽成常量或改由 CSS `::after` 渲染，保持状态由 `is-on` 单一来源驱动。

### `src/components/CitationDialog.tsx`（7 条）

- **[medium/bug]** `35` **用户输入丢失风险**：该 effect 的依赖里包含 `title`/`author`，只要父组件在对话框打开期间重新计算并传入新的 `title`/`author`（书籍元数据异步加载、切章、选中区域变化等都会导致 props 字符串变化），就会把用户已经填写的 year/publisher/url/doi 全部清空并重置 `style`、`status`。对“正在补齐 DOI 后导出”的流程来说这是一次静默的编辑丢失。建议只在 open 由 false→true 的边缘做一次重置，props 变化只补全仍为空的字段。
- **[medium/bug]** `61` `exportFile`/`copy` 都是异步 IPC 调用且没有进行中状态保护：系统保存对话框是模态但非阻塞渲染进程，用户连点“导出文件”会串行弹出多个保存面板并可能重复覆盖写文件；同理复制按钮也没有防抖。建议增加 `busy` 状态并在请求期间禁用两个按钮。
- **[medium/bug]** `68` 主进程在用户取消保存对话框时返回 `{ saved: false, path: null }`（见 electron/ipc.ts 的 `app:save-text-file`），这里对 `saved === false` 完全没有处理：既不清空旧状态，也不给任何提示。用户取消后，页面上仍然残留上一次的成功提示（如“已复制引用”），会被误认为已经导出成功。建议显式处理取消分支。
- **[low/security]** `69` 错误处理直接把底层异常文本（`error.message`）渲染到 UI：Electron IPC 抛出的错误通常包含绝对路径、`EPERM`/`ENOENT` 一类英文错误码，既不利于用户理解、也泄漏本地文件系统结构，同时绕过了 `t()` 国际化。建议 UI 只展示统一文案，原始错误用 `console.error` 记录。
- **[low/bug]** `107` 年份字段只设置了 `inputMode="numeric"`，仍可输入任意字符串（甚至 10000 字符），而 `formatCitation` 会把它原样写入 BibTeX 的 `PY  - ` 与 RIS 的 `PY` 字段，导出的引用文件会不合法，且末尾的 `}`/换行可能破坏 BibTeX 结构。建议加 `maxLength` 与数字过滤。
- **[low/maintainability]** `135` `value as CitationStyle` 是无运行时校验的强制断言：`Select` 回调值若因调用方传入非法 value 而变化，会把非法字符串写进 `style` 状态，进而让 `citationExtension`/`formatCitation` 走到默认分支产生错误文件后缀。建议做一次白名单校验，或让 `Select` 泛型化以在编译期约束。
- **[low/other]** `147` 状态文案区（复制成功/失败、导出结果）是异步更新的结果，但没有 `aria-live`，屏幕阅读器用户点击按钮后得不到任何反馈；同时该 span 复用了提示文案位置，错误信息也没有与普通提示区分。建议加 `aria-live="polite"` 并在错误时使用独立样式/`role="alert"`。

### `src/components/CodeBlock.tsx`（6 条）

- **[medium/bug]** `6` **i18n 语言切换后文案不更新（Bug）**：本组件调用了 `t('展开') / t('收起') / t('复制') / t('已复制')`，但没有订阅 locale 变化。项目内所有渲染 `t()` 的组件约定是在函数体顶部调用 `useLocale()`（见 TopBar、NoteCard、ShareDialog 等）；而父级 `Markdown` 已被 `memo` 包裹且 `components` 也做了 `useMemo`，切换语言时 props 不变 → `CodeBlock` 根本不会重渲染，界面是英文时按钮仍会停留在中文文案。建议补上 `useLocale()` 订阅。
- **[medium/other]** `37` **异步错误处理缺失**：`highlightCode` 内部 `loadHighlighter()` 走的是动态 `import('highlight.js/...')`，分片加载失败（离线、构建产物缺失、渲染进程 chunk 出错）时返回的 Promise 会 reject。这里只挂了 `.then`，`void` 之后没有任何 `.catch`，会产生 unhandledrejection（可能被全局错误上报/ErrorBoundary 捕获成噪音日志）。同项目的 `enhance-code-blocks.ts` 复制路径就写了 `.catch(() => undefined)`，风格不一致。建议补 catch，让降级到纯文本渲染这条路径明确且可观测。
- **[low/other]** `15` **性能 / 重复计算**：`source`、`detectCodeLanguage`、`shouldCollapseCode` 每次渲染都会重算。`detectCodeLanguage` 内部会对整段代码跑十几个正则（含 `JSON.parse`、`match` 全文扫描），`shouldCollapseCode` 还会 `split('\n')`。阅读器里一章可能有多个代码块，标注/进度/面板状态变更引发的重渲染会让这些计算反复执行。建议用 `useMemo` 缓存（并从 react 引入 `useMemo`）；下面的 `useEffect` 依赖是基本类型字符串，缓存后语义不变。
- **[low/other]** `23` **用 effect 同步派生状态，会多渲染一次且首帧状态错误**：`collapsed` 本质是 “用户选择 ?? 由内容推导的默认值”。当前写法是先用旧值渲染并绘制，effect 再 `setCollapsed`，长代码块在内容切换（翻章）后会先以展开状态闪现一帧再被折叠。另外 `collapsible` 就是从 `source` 推导的，依赖里同时写 `source` 属于冗余。`useState(() => collapsible)` 的惰性初始化在这里也没有意义。建议在渲染期处理（例如记录上一次 source 变化时直接算出默认值，或给组件加 `key={source}` 由外层重置实例）。
- **[low/other]** `47` **复制失败静默无反馈**：`bridge?.copyText` 不存在时直接 `return`，用户点了按钮没有任何提示，看起来像按钮坏了。IPC 不可用属于异常路径，建议降级到 `navigator.clipboard.writeText`，或在拿不到复制能力时禁用/隐藏该按钮并给出提示，而不是空操作。
- **[low/other]** `52` **定时器 id 未清空 + 魔法数字重复**：timeout 触发后 `resetTimer.current` 仍保留已失效的 id，卸载清理时会去 `clearTimeout` 一个过期句柄，也容易让后续维护者误判“是否还有挂起的定时器”。另外 `1_400` 与 `src/lib/enhance-code-blocks.ts` 里 DOM 版复制按钮的复位时长重复，两处容易改不同步，建议提取成共享常量（如 `COPY_RESET_MS`）。

### `src/components/CodeReviewDialog.tsx`（4 条）

- **[medium/bug]** `35` `copyReview` 是异步函数但没有错误处理：`bridge.copyText` 实际走 IPC（`electron/preload.ts` 中 `ipcRenderer.invoke('app:copy-text')`），主进程 clipboard 写入失败或权限被拒时会 reject。此时 Promise 变成未捕获拒绝，用户点击“复制检查结果”后毫无反馈（按钮既不显示“已复制”也不显示失败提示），且 `setCopied(true)` 之后的代码被跳过，问题很难被发现。建议 try/catch 并复用页面已有的 `inline-error` 提示样式给出友好文案。
- **[medium/bug]** `37` `window.setTimeout` 的句柄没有被保存和清理，存在两个状态缺陷：
1) 用户在 1600ms 内关闭对话框（组件随 `!open` 返回 null 甚至卸载）后计时器仍然触发 `setCopied`，属于对已卸载组件的状态写入；
2) 连续点击复制时会有多个计时器并存，先前的计时器会提前把“已复制”重置为“复制检查结果”。
另外 `copied` 状态在对话框重新打开时不会重置，下次打开可能仍显示“已复制”。建议把句柄放进 ref，在卸载/重新打开时 `clearTimeout` 并复位 `copied`（清理逻辑需写成 `useEffect`，并放在 `if (!open) return null` 之前以符合 Hooks 规则）。
- **[medium/style]** `55` 这里使用了嵌套三元表达式（`loading ? … : model ? … : ''`），不符合项目规范中“禁止嵌套三元”的要求，可读性也较差。建议把副标题文案抽成一个变量或独立的小函数（如 `renderSubtitle()`）计算。
- **[low/maintainability]** `66` 源码预览硬截断在 12_000 字符，且没有任何截断提示：用户展开“查看这段代码”后会误以为看到的就是被检查的完整代码，长章节场景下容易对检查结果产生误解。同时该数字与业务逻辑耦合、缺少说明，是典型的硬编码常量。建议提为带注释的常量（如 `MAX_SOURCE_PREVIEW_CHARS`），并在 `code.length` 超限时追加一行提示文案。

### `src/components/CompareModelDialog.tsx`（5 条）

- **[medium/bug]** `23` `initialSelector='input, button'` 会按文档顺序匹配第一个元素，而 `modal-head` 里的关闭按钮 `×` 位于 input 之前，因此 30ms 后 `useDialogFocus` 会把焦点从 `autoFocus` 的输入框抢走到「关闭」按钮上。后果是：用户打开弹窗后直接按 Enter（焦点在 `type="button"` 的 × 上）会触发 onClick={onClose} 关闭弹窗，而不是提交对比，属于明显的交互缺陷。建议把初始焦点选择器限定到输入框，并与 `autoFocus` 二选一（保留 hook 的方案即可，`autoFocus` 在模态框中也不推荐）。
- **[medium/performance]** `39` 依赖项 `suggestions` 是数组引用。调用方 App.tsx 里 `compareModels` 是在 render 中内联计算的（`settings.provider !== 'demo' ? (...suggestedModels ?? []) : []`，且子组件默认值为 `compareModels = []`），每次父组件重渲染都会产生新引用，导致本 effect 反复触发 `bridge.listAiModels()` 的 IPC 调用并不断 `setAvailableModels` 新数组，造成无谓的重渲染。建议以内容作为依赖（或在挂载时拉取一次，用 ref 合并 suggestions）。
- **[medium/bug]** `44` 重入保护不足：`busy` 是在 `await confirmDialog(...)` 之前读取的闭包快照，等待确认期间用户重复按 Enter / 点提交会再次进入 `submit`，每次都发起一个新的确认框。由于 `ConfirmHost` 只有一个 `pending` 槽位，前一个 promise 会被覆盖而永不 resolve，最后一次确认则会重复调用 `onCompare`，触发多次「整本/整章完整重跑」——这是真实的花费放大风险（项目优先级中的 AI 成本限制）。建议增加一个在途标记（state 或 ref）来串行化，并在 await 之后重新校验 busy。
- **[low/maintainability]** `35` IPC 失败被完全吞掉：模型列表拉取失败时静默回退到 `suggestions`，用户既看不到提示也不清楚下拉候选为什么变少（与文件顶部已有的 `error` 展示通道脱节）。至少应加注释说明「失败即回退到预设列表」是有意为之，或复用现有 error 通道给出轻量提示；另外此处用 Promise 链 + `void`，与本文件其余 async/await 风格不一致，建议统一。
- **[low/bug]** `78` `<label>` 与 `<input>` 是兄弟节点，既没有 `htmlFor`，input 也没有 `id`，标签与输入框未建立关联：屏幕阅读器读不出字段含义，点击标签也无法聚焦输入框；同时 `datalist id="compare-model-options"` 为硬编码常量，若同页出现第二个同类弹窗会产生重复 DOM id。建议补上 `htmlFor`/`id` 关联。

### `src/components/ConfirmDialog.tsx`（6 条）

- **[high/bug]** `69` **并发请求会吞掉前一个 Promise（潜在 UI 卡死）**：两个注册函数都是直接 `setPending({...})` 覆盖。若已有弹窗未关闭又有第二处调用（本仓 20+ 处 `await confirmDialog(...)`，如 `SettingsDialog`、`useFormatPanel`、`ContentView` 都可能在同一时刻触发），第一个 `resolve` 永远不会被调用：调用方 `await` 悬挂，若其外层有 `setLoading(true)`/`try…finally` 之类的保护，界面会永久停在加载态。

建议：在覆盖前先以 `false` 结束旧的 pending（`pendingRef.current?.optionResolve?.(...)` / `resolve(false)`），或维护一个请求队列串行展示。
- **[medium/bug]** `65` **`confirmDialog` 路径未重置/初始化勾选状态**：只有 `showOptionConfirm` 会 `setChecked(request.checkboxDefault === true)`。通过 `confirmDialog` 打开的弹窗如果带了 `checkboxLabel`（接口里 `checkboxLabel`/`checkboxDefault` 对两者都是可见字段），复选框会沿用上一次弹窗遗留的 `checked`/`secondChecked`，出现「上一个对话框勾了，这个默认就是勾上的」的状态泄漏；同时 `checkboxDefault` 被完全忽略。

建议在此处同样按 `request.checkboxDefault` / `request.secondCheckboxDefault` 初始化，并在 `finish` 里统一复位；若设计上 `confirmDialog` 不支持勾选项，则应从 `ConfirmRequest` 里区分类型（判别联合），避免调用方误用后静默丢失用户选择。
- **[medium/bug]** `80` **闭包过期（stale closure）导致勾选状态被回传为旧值**：本 effect 只依赖 `[pending]`，`onKey` 捕获的是打开弹窗那一次渲染里的 `finish`，而 `finish` 又捕获了当时的 `checked` / `secondChecked`。用户先勾选复选框、再按 Esc 时，`confirmOptionDialog` 会收到 `checked: false`（初始值），勾选结果丢失。

另外 `useDialogFocus(Boolean(pending), () => finish(false), ...)` 每次渲染都会把最新 `finish` 写进 `closeRef`，所以那条路径没问题——问题只在这里。

建议：把 `checked`/`secondChecked` 也放进依赖数组，或者改用 ref 保存最新勾选值（推荐后者，避免每次勾选都反复解绑/重绑 keydown）。
- **[medium/bug]** `93` **Promise/回调在 setState updater 内被调用（副作用不纯）**：React 18 在 StrictMode 下会双调用 updater，并发渲染时也可能因 bailout/重试而重复执行，导致 `optionResolve`/`resolve` 被多次触发。`Promise.resolve` 本身幂等，但 `PendingConfirm.optionResolve` 的类型是任意回调，调用方若在其中做副作用（如推进状态、发起 IPC）就会重复执行。建议先通过 ref 读取 pending，在 updater 之外完成 resolve，只把 `setPending(null)` 留在更新函数里，例如：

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
- **[low/maintainability]** `86` **与 `useDialogFocus` 重复实现 Esc 关闭**：`useDialogFocus` 已在 document 捕获阶段处理 Escape（命中时 `preventDefault()` + `stopPropagation()`），因此这里的冒泡阶段 handler 在大多数场景下不会执行，只在「存在 `.ui-select-popover`」「焦点不在 dialog 内」「本 dialog 不是最顶层」等 useDialogFocus 提前 return 的分支才生效。逻辑重复且行为依赖两个监听器的注册顺序，后续改动很容易造成双重 `finish(false)` 或 Esc 失效。建议由 `useDialogFocus` 统一负责 Esc（必要时给它传入忽略条件），删除本地 keydown handler。
- **[low/bug]** `104` **点击遮罩关闭未区分鼠标按键，且对 danger 弹窗过于激进**：`onMouseDown` 对左/中/右键都会触发，用户在遮罩上右键或中键即会意外取消；`danger: true`（删除章节/笔记等破坏性操作）时，一次误点遮罩就直接以 `false` 结束，虽属安全方向，但配合上一条 stale closure 问题可能连带丢失勾选结果。建议限定主键：

```tsx
onMouseDown={(event) => { if (event.button === 0) finish(false) }}
```

并考虑对 `request.danger` 的弹窗禁用遮罩点击关闭（仅允许按钮/Esc）。

### `src/components/ContentView.tsx`（9 条）

- **[critical/bug]** `232` **高危：清空回收站的提示数量与实际删除范围不一致，可能造成误删（数据丢失）**

`total` 是**当前筛选组合**（query / kind / bookId / favoriteOnly / status=deleted）下的条数，但 `bridge.purgeDeletedContent()` 在主进程里是无条件执行 `DELETE FROM lab_artifact_versions WHERE status = 'deleted'`（见 electron/db-content.ts:412），不受任何筛选影响。

后果：用户只想清理某一本书的回收站时，确认框显示“回收站里的 3 条内容会被永久删除”，实际却把全库所有已删除内容（含其它书、其它类型）不可逆地抹掉，且这个操作没有撤销 token。这属于本地 SQLite 数据丢失风险，必须修正。

建议二选一：
1. 给 IPC 增加筛选参数（`purgeDeletedContent({ bookId, kind, query, favorite })`），让删除范围与确认文案一致；
2. 或者在确认前单独查询真实的已删除总数（如 `countContent({ status: 'deleted' })`），并在文案中明确说明“会清空全库回收站，与当前筛选无关”。

另外：删除完成后直接 `setItems([])` / `setTotal(0)` 会让界面状态与数据库不一致（例如仍有非 deleted 内容时列表被清空），应改为调用 `refresh()` 重新拉取当前页。
- **[high/bug]** `125` **Bug：`initialItemId` 对应的条目会被无声抢走选中态**

下面的 `initialItemId` effect 会通过 `getContent` 把目标条目 prepend 到 `items` 里，但它不一定出现在 `listContentPage` 返回的这一页（可能属于别的页码，或被 status/kind/bookId 过滤掉）。此时本回调中：
- `result.items.some(item => item.id === current)` 为 false（current 是 initialItemId，不在这一页）
- `result.items.some(item => item.id === initialItemId)` 同样为 false
- 于是回落到 `result.items[0]?.id`，把用户/外部跳转指定的目标条目取消选中。

表现为：从通知、搜索结果或别的页面点进某条生成内容，界面展示的却是列表第一条，用户编辑上下文丢失。建议保留“已存在于 items 中的当前选中项”，例如把判断改为基于 `items` 合并后的集合，或在此处显式 `if (current === initialItemId) return current`。
- **[medium/bug]** `30` **i18n Bug：模块顶层调用 `t()` 会把译文固化在 import 时刻**

`STATUS_OPTIONS` / `KIND_OPTIONS` / `STATUS_LABEL` 在模块加载时就执行了 `t('使用中')` 等翻译，而 `useLocale()` 只能通过重新渲染让函数体内的 `t()` 生效，模块级常量不会重算。叠加 JSX 里的二次翻译（`STATUS_OPTIONS.map(option => ({ ..., label: t(option.label) }))`）会产生两种错误行为：
- 英文启动 → 切回中文：常量里已是英文串，`t()` 在 zh 下原样返回，导致中文界面显示英文标签。
- 若将来某条文案在 EN 词典里的 key 与译文相同，二次 `t()` 还会命中错误条目。

建议常量里只存中文原文（不包 `t()`），统一在渲染时翻译一次：`{ value: 'active', label: '使用中' }`，渲染处 `t(option.label)`。同理 `STATUS_LABEL` 存中文原文、列表渲染时再 `t()`。
- **[medium/bug]** `144` **Bug / 竞态：该 effect 没有取消保护，且 prepend 会破坏分页一致性**

1. 缺少 `cancelled` 标志与 cleanup：如果 `initialItemId` 快速变化、或组件卸载 / `refresh()` 之后请求才回来，仍会执行 `setItems`，与列表请求的返回结果竞态，可能把陈旧条目插到列表头部。
2. 直接把条目 prepend 到 `items`，但 `PAGE_SIZE`/`total` 未同步：这一页实际渲染 31 行，分页器 `page+1 / ceil(total/PAGE_SIZE)` 与实际数据不符；若该条目并不满足当前 status/kind 筛选，列表里就会出现一条“不该出现在此筛选下”的记录，用户随后归档/删除它时 `total` 还会被错误地减 1。
- **[medium/bug]** `269` **Bug：非 source 操作会清掉上一次 source 应用的撤销 token**

`apply(item, 'note' | 'current')` 时这里把 `undoToken` 无条件置 null，于是详情区里的“撤销上次应用”按钮消失，但主进程中上一次排版/笔记应用的记录依然存在且本可撤销。用户先“应用到章节”、再顺手“存为笔记”，就永久失去了回滚入口，属于可感知的状态丢失。

建议只在拿到新的 undoToken 时覆盖，否则保留原值：`if (action === 'source') setUndoToken(result.undoToken ?? null)`。
- **[low/style]** `187` **代码规范：嵌套三元表达式 + 文案逻辑集中**

此处是 `a ? x : b ? y : z` 形式的嵌套三元，评审规则明确禁止；同样问题还出现在下面的 `const stays = status === 'all' ? ... : ...` 与 `busy === 'purge-all' ? ...` 等处的多层组合。建议抽成小函数或查表，可读性与可翻译性都更好：

```ts
function statusNotice(nextStatus: ContentStatus): string {
  if (nextStatus === 'archived') return t('已归档。')
  if (nextStatus === 'deleted') return t('已放入回收站。')
  return t('已恢复。')
}
```
- **[low/bug]** `297` **异步操作缺少并发/重复触发保护**

`copy`、`exportItem`、`openVersionDiff` 都没有复用 `busy` 状态，而本组件其它动作（收藏、改状态、apply、purge）都用 `busy !== null` 禁用按钮。结果是这些按钮在 IPC 往返期间仍可连点：
- 连点“导出 .md”会弹出多次保存对话框；
- 连点“复制全文”重复写剪贴板；
- `openVersionDiff` 重复请求版本列表，`setDiffVersions` 还可能被后返回的旧结果覆盖（此处也没有 `cancelled` 守卫，切换选中条目时旧请求回来会把弹窗内容换成上一条的版本集）。

建议统一 `setBusy('copy:'+id)` / `setBusy('export:'+id)` / `setBusy('diff:'+id)` 并在 finally 清理，`openVersionDiff` 额外记录请求对应的 item id 以避免竞态回填。
- **[low/performance]** `446` **Maintainability / Performance：重复计算与每渲染重算 Markdown**

1. `Math.ceil(total / PAGE_SIZE)` 在本文件出现 4 次（含 `purgeAll` 之外的分页判断），应抽成 `const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))`，避免将来改动分页规则时漏改。
2. `<Markdown text={contentToMarkdown(selected)} />` 每次父组件渲染（包括输入搜索词、点收藏、busy 变化）都会把整篇内容重新转成 Markdown 字符串，长文（整本成稿 / 对话）时开销明显。建议 `const previewText = useMemo(() => (selected ? contentToMarkdown(selected) : ''), [selected])`，配合 `Markdown` 已有的 `memo` 才能真正跳过重渲染。
- **[low/maintainability]** `533` **Null 安全 / 体验：非空断言与文件名兜底**

1. `selected.bookId!` 依赖上方 `selected.bookId ?` 的外层判断，属于脆弱耦合（后续重排 JSX 就会踩空）。建议提取 `const sourceBookId = selected.bookId` 后直接用 `onOpenSource(sourceBookId, selected.chapterId)`，或使用 `onOpenSource(selected.bookId ?? '', ...)` 并在回调里判空。
2. `exportItem` 里文件名由 `item.title` 清洗而来：若标题为空或全部命中非法字符集，`name` 会退化成 `.md`（甚至空串），导出结果不可辨认。建议 `const name = `${sanitized || t('未命名内容')}.md``，并顺手去掉 Windows 不允许的结尾点/空格与保留名（CON、NUL 等）。

### `src/components/DeepParseOverlay.tsx`（6 条）

- **[medium/other]** `17` 这里是把整句文案拆成多个片段再用拼接/插值组装（`t('正在分析版面')` + 数字 + `t('页')`），对本项目 zh→en 的“整句 key 查表”方案有两个隐患：1) 语序无法在英文（或后续新增语言）中调整，数字与单位位置被写死；2) 同一段拼接逻辑在 `src/components/ImportDialog.tsx:432` 已经复制了一份（`${t('正在视觉解析')} … ${t('页')}`），两处很容易不同步。建议把进度文案下沉为共享 helper（如 `src/lib/doclingLabel.ts` 的 `pagesLabel(prefix, done, total)`），或使用带占位符的完整句子 key（`t('正在分析版面 {done} / {total} 页')`）并做参数替换。
- **[medium/other]** `75` 无障碍/健壮性问题：
- 进度条只有 `div/span`，没有 `role="progressbar"` 与 `aria-valuemin/max/now`（不确定态时 `aria-valuenow` 应省略），读屏用户完全听不到进度；
- `phaseLabel` 与 `elapsedLabel` 会在任务运行中静默变化，缺少 `aria-live="polite"`，且 `title` 直接来自文件名过长时也没有 `aria-label`/截断处理；
- 作为 `aria-modal="true"` 的阻塞式对话框，未做初始焦点（`ref` + `focus()`）、焦点陷阱和 Escape 处理，键盘用户可能被留在遮罩内无法操作。
- **[medium/bug]** `87` `cancelling` 是一次性单向状态：只有当 `open` 由 true→false 时才会复位。存在两个卡死场景：
1) 取消请求失败（`bridge.cancelBookImport()` reject、主进程未真正终止任务，或父组件保持 `deepParse` 非空），按钮会永久 disabled 并一直显示“正在取消…”，用户既无法重试也无法关闭这个阻塞式弹窗；App.tsx 里 `onCancel={() => void bridge.cancelBookImport()}` 没有任何 catch，异常会变成 unhandled rejection，组件本身也无从回滚状态。
2) `open` 保持 true 而 `startedAt` 变化（连续对两本书发起深度解析，中间 `deepParse` 未被置 null），effect 不会重跑，上一轮的 `cancelling=true` 会残留到新任务上。

建议：把 `startedAt` 加入依赖并在开启时重置状态；`onCancel` 返回值声明为 `void | Promise<void>`，失败时回滚 `cancelling`，或加一个超时兜底（例如 15s 后恢复可点击）。
- **[low/other]** `40` `elapsedLabel` 只格式化到分钟，超过 60 分钟会显示成 `75:12` 这类非标准时长（大 PDF/上千页解析确实可能超过 1 小时）。虽然提示文案写的是 1–3 分钟，但建议超过 1 小时时输出 `h:mm:ss`，避免用户误读为剩余时间。
- **[low/bug]** `53` 依赖数组只监听 `open`，导致新一轮解析（`open` 仍为 true、仅 `startedAt`/`title` 变化）时 `cancelling` 不会重置、计时器也不会重新对齐起始时刻（首帧仍用上一轮的 `now` 计算 elapsed）。同时 `!open` 分支里 `setCancelling(false)` 是在组件已 `return null` 的情况下触发一次多余渲染。建议把 `startedAt` 纳入依赖，并在开启分支同步重置取消状态。
- **[low/bug]** `59` `DoclingProgressEvent` 携带 `bookId`，但组件无条件信任 `progress`，而 App.tsx 的订阅是 `setDeepParse((current) => (current ? { ...current, progress: event } : current))`——不做任何 bookId 过滤。当同时存在另一个导入/视觉解析任务（例如 ImportDialog 也在订阅同一 IPC 频道）时，弹窗会显示别的书的页码进度，进度条与阶段文案可能对不上，用户会误判任务卡住。建议 props 增加 `bookId?: string`，在计算 `percent`/`phaseLabel` 前忽略不属于自己的事件（或由上游过滤）。

另外 `percent` 只做了上限 `Math.min(100, …)`，若上游上报 `done` 为负数会得到负宽度（`style.width: '-5%'` 属非法值并被忽略，进度条空白），建议同时做下限钳制。

### `src/components/EchoDialog.tsx`（3 条）

- **[medium/bug]** `18` 这段 Esc 处理与 useDialogFocus 内部的实现重复，而且丢掉了它的保护逻辑：useDialogFocus 在 document 捕获阶段已经处理了 Escape，并且带了三重保护——只有栈顶的 [aria-modal="true"] 才响应、存在 .ui-select-popover 时优先关弹层、焦点/事件目标必须在对话框内。这里额外挂在 window 上的冒泡监听绕过了所有这些判断，只要这个 EchoDialog 还挂着，任何 Esc（例如上层叠的 ConfirmDialog / ImportDialog / ShareDialog 弹出时的 Esc，或下拉弹层打开时的 Esc）都会连带把本对话框关掉，用户会意外丢失正在进行的确认/导入流程。另外 Reader.tsx 传入的是内联 `() => setEchoOpen(false)`，onClose 每次渲染都是新引用，导致这对 add/removeEventListener 每帧都重跑一次。建议整段删除，仅依赖 useDialogFocus；删除后 `useEffect` 的 import 也一并去掉。
- **[medium/bug]** `74` 截断与省略号用了两套长度口径：显示文本是 `replace(/\s+/g,' ').trim()` 归一化后的结果，但判断是否加 '…' 用的是原始 `echo.content.length`。当笔记里有多余换行/缩进（Readwise、Kindle clippings 导入的卡片常见）时，归一化后长度 ≤ 180 却仍会显示 '…'，出现“没截断却带省略号”的误导。此外 180 这个业务阈值被硬编码重复两次，`slice(0, 180)` 还可能把 emoji 等代理对字符切坏。建议提取模块级常量与函数，统一按归一化后的长度判断（顺便对 content 做空值兜底，避免 IPC 数据异常时 `.replace` 直接抛错导致整个渲染层白屏）。
- **[low/other]** `58` 把数量拼在译文外面（`译文 · N`）会让英文文案无法表达正确的语序与单复数（"N related notes" vs "1 related note"），项目里已经有 `countUnit(count, many, one)` 专门处理这类情况。建议改成整句可翻译的形式，例如 `{t('其他书里的相关笔记')}` + `countUnit(echoes.length, t('条'), t('条'))`，或在词典里加带占位符的完整句子。

### `src/components/ErrorBoundary.tsx`（4 条）

- **[medium/bug]** `43` 兜底复制路径存在两个问题：
1) `bridge` 是 Proxy，其 get 处理里直接执行 `window.api[property]`（src/lib/bridge.ts:14）。当 preload 未注入 `window.api` 时——这恰恰是「启动即白屏/崩溃」的常见场景——仅仅是读取 `bridge.copyText` 就会同步抛出 TypeError。这里没有 try/catch（对比 reportRendererError 已经用 try/catch 兜住），而崩溃页已是最外层 UI，异常无法被任何 ErrorBoundary 接住，按钮点击会直接变成未捕获错误。
2) `.catch(() => undefined)` 把失败彻底吞掉，既不提示也不复位状态，用户会误以为错误信息已复制到剪贴板；而复制是本页面唯一的诊断出口，静默失败等于诊断链断裂。建议加 try/catch，并在失败时置 `copyFailed` 状态，把按钮文案改为「复制失败」并提示改用导出诊断包。
- **[medium/other]** `80` 文案指引用户去「设置 → 导出诊断包」，但一旦进入崩溃页，`this.props.children` 已不再渲染，设置入口整棵子树都不存在；如果崩溃发生在启动阶段（lazy chunk 加载失败、根组件渲染抛错），用户反复重载也只会回到这个页面，永远无法导出诊断包。而 `bridge.exportDiagnostics()` 已经在 ReadingApi 中提供（shared/types.ts:1912），建议在本页直接提供一键导出按钮（同样需要 try/catch 兜住 bridge 不可用的情况），避免诊断路径成为死胡同。
- **[low/other]** `35` 该边界只能通过整页 reload 恢复：既没有 `reset()`/受控 `key` 让用户在临时性错误后返回应用，也没有在 reload 前 flush 未落盘状态。由于 `scope` 目前只在 src/main.tsx:34 以根级单点使用（整个 reader/lab 被替换），编辑器内存中的草稿、未保存的批注会在 reload 时丢失，这与文案「书和笔记都还在本地」并不完全成立。建议至少：提供「忽略并继续」的重置入口，或在 reload 前触发一次保存/自动落盘。另外 `getDerivedStateFromError` 只返回 `{ error }`，一旦将来支持重置，`componentStack`/`copied` 会残留上一次的堆栈，建议在重置时一并清空。
- **[low/bug]** `42` `copied` 置为 true 后永远不会复位：用户复制成功后按钮将长期停留在「已复制」，若之后再次点击（或第二次复制实际失败），界面仍显示「已复制」，反馈与真实结果不一致。建议在超时后复位，并在 componentWillUnmount 中清理定时器，避免卸载后 setState。

### `src/components/FeynmanPanel.tsx`（10 条）

- **[critical/other]** `29` **数据丢失（关键）**：切换章节时这里重置了一堆状态，却没有 `setArtifactId(null)`。后续 hydration 只有在该章节存在旧 artifact 时才会覆盖 `artifactId`；若该章节没有 artifact（返回 null）或 `getLabArtifact` 失败走 catch，`artifactId` 仍然是**上一章的 id**，而 `hydrated` 又被置回 true，于是自动保存 effect 会执行 `bridge.updateLabArtifact(上一章id, {content: 新章节内容})`，把上一章已保存的费曼记录整条覆盖掉，同时新章节的内容也没存到自己的 scope 下。另外切换章节时正在请求中的 `busy`/`streamingFeedback` 也没有重置，请求挂起时新章节的 textarea 与按钮会一直禁用。
- **[high/other]** `41` **回灌会覆盖用户正在输入的内容，且缺少结构校验**：`getLabArtifact` 是异步的，用户在等待期间就能在 textarea 里打字（此时 `disabled` 只受 `chapter`/`busy` 控制），请求回来后这里无条件 `setExplanation(parsed.explanation)` 会把这段未保存的输入直接抹掉。建议仅在用户尚未编辑（可与 `artifactId`/脏标记对比）时才回灌。另外 `parsed` 完全没做运行时校验：若 `parsed.result` 是 `{}` 这类缺字段的对象，渲染层 `result.covered.length` / `result.missing.map` 会直接抛错使整个面板崩溃；`JSON.parse('null')` 也会让 `parsed.explanation` 抛 TypeError。
- **[high/other]** `160` **「清空」会产生孤儿 artifact 并造成内容错乱**：这里把 `artifactId` 置为 null 但保留了 `hydrated === true`，于是 350ms 后自动保存 effect 会走 `saveLabArtifact` **新建一条空内容记录**（见另一条评论），而旧的那条 artifact 仍留在内容库里。结果是同一章节出现两条 feynman 记录，下次 hydration（`getLabArtifact` 取哪条不确定）可能又读回旧内容，用户感知为「清不干净 / 内容被吞」。同时清空属于破坏性操作，没有任何二次确认。建议：要么保留 `artifactId` 并把已有记录更新为空内容，要么在清空后置 `hydrated=false`（并加确认提示），避免凭空新建空记录。
- **[medium/other]** `70` **空内容也会落库**：只要 `hydrated` 为 true 且该章节还没有 artifact，即使用户一个字都没写，350ms 后也会 `saveLabArtifact` 一条 `{"explanation":"","result":null}` 的记录，浏览过的每一章都会在内容库里堆积空条目（并且后续 `getLabArtifact` 会优先读到这些空壳）。应加脏值判断后再持久化。
- **[medium/other]** `86` **保存失败被静默吞掉**：自动保存是用户唯一的持久化路径，这里 `catch(() => undefined)` 让写库失败完全无感知（磁盘满、IPC 异常、主进程重启等），用户会以为已经保存了。建议失败时 `setError(...)` 或置一个「未保存」标记提示重试。
- **[medium/other]** `266` **异步未做错误处理 + 定时器未清理**：`bridge.copyText` 失败时这里没有任何 catch，会产生 unhandled rejection 且用户只看到按钮毫无反应；同时 `setCopied(false)` 的定时器没有随组件卸载清理，切章/卸载后仍会触发 setState。建议用 ref 持有定时器并在 cleanup 中 `clearTimeout`，加上 catch 后用 `setError` 提示。
- **[low/other]** `112` **局部变量遮蔽了同名 state `saved`，且保存失败被静默忽略**：这里的 `const saved` 与 `const [saved, setSaved]` 重名，可读性差、极易误用（下面 `setSaved` 语义完全不同）。另外「每次评估留一版」如果写库失败会返回 null 而没有任何提示，用户以为历史版本已保存。建议重命名为 `versionArtifact`，并在返回 null 时给出非阻断性提示。
- **[low/other]** `140` 「已存为笔记」后如果用户继续编辑解释或重新评估得到新结果，`saved` 不会被重置，按钮会一直停留在禁用 + 「已存为笔记」状态，用户误以为新内容也已写入笔记。建议在 `explanation`/`result` 变化时把 `saved` 置回 false（或在 `onChange` 里 `setSaved(false)`）。
- **[low/other]** `211` **违反项目规范：禁止使用 `==`**。这里用 `coverage == null` 做宽松比较，虽然语义上能同时兜住 `null`/`undefined`，但 `coverage` 的类型已明确是 `number | null`，应使用严格比较。
- **[low/other]** `222` **AI 返回的列表用字符串作 key 可能重复**：`covered`/`missing`/`misconceptions` 来自模型输出，同一条措辞重复出现时 key 冲突会导致 React 复用错误的 DOM（增删结果时出现残留行）。建议用 `index` 组合 key 或先做一次去重。

### `src/components/FormatPanel.tsx`（10 条）

- **[high/bug]** `71` **外部 style 变更被丢弃，导致草稿长期陈旧**：这里只要存在未提交的防抖 timer 就直接 `return`，而 timer 触发后只会把 `next` 提交给父组件，不会再回来同步 `draft`/`draftRef`。于是下面两类更新会永久丢失同步：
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
- **[high/bug]** `88` **把整份快照当作 patch 提交，会覆盖并发修改（状态丢失）**：`onStyleChangeRef.current(next)` 传的是完整 `draft` 快照，而父组件 `updateReaderStyle` 是 `{ ...current, ...patch }`。因此快照里所有字段都会被显式写回，任何在 120ms 防抖窗口内由其它控件做出的修改都会被回滚，典型场景：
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
- **[medium/bug]** `119` **对 IPC 数据缺少空值防护**：`ChapterContent.removed` 在类型上虽为必填，但数据来自 SQLite/主进程 IPC（旧版本行记录、`formattedHtml` 之外的字段缺失都可能返回 `undefined`），一旦缺失 `removed.length` 会直接抛错使整个面板白屏。建议 `const removed = chapter.removed ?? []`。
- **[medium/bug]** `195` **「保留」按钮缺少 busy/demo 守卫，且丢失 skipReferences 选项**：`formatCurrentChapter` 内部并不判断 `busy` 与 `demo`（见 `useFormatPanel.ts`，只有 `!chapterId` 守卫），所以：
1) AI 正在整理时点击「保留」会并发发起第二次排版请求，靠 `tokenRef` 抢占使前一次结果被丢弃，用户看到的「本次移除」列表可能与最后一次请求不一致；
2) demo 模式下点击会直接发起请求并报错（本页其它入口都做了 `disabled={busy || demo}`）；
3) 这里没有透传 `{ skipReferences }`，恢复某段内容会连带把「忽略参考文献」偏好丢掉，之前被移除的文献/索引可能在新一轮排版里又回到正文。
建议：`onRestore` 传 `{ skipReferences }`，并在 `busy || demo` 时禁用 `RemovedRow` 里的按钮。
- **[medium/maintainability]** `238` **硬编码 + 重复代码**：这里 6 个 `style-row` 滑杆结构几乎完全相同，且 `min/max/step`（15/22、1.5/2.4、0/2、300/600、0.4/1.8、560/960）作为业务取值散落在 JSX 里，改动一处容易漏改其余；`onPointerUp/onKeyUp/onBlur` 三处 flush 也重复了 6 遍。建议提取配置并 map 渲染，边界值集中定义（或放入 `shared/types.ts` 旁的常量模块）：
```ts
const STYLE_SLIDERS = [
  { key: 'fontSize', label: '字号', min: 15, max: 22, step: 0.5, format: (v: number) => `${v}px` },
  // ...
] as const
```
这样也便于后续按书/按主题做取值范围校验。
- **[low/bug]** `68` **渲染期写 ref（副作用）**：`onStyleChangeRef.current = onStyleChange` 在 render 阶段修改 ref，属于渲染副作用，在并发模式/渲染被中断重放时不安全，也违反 React 官方「不要在渲染期间写 ref」的约定。建议放到 effect 中：
```ts
useEffect(() => { onStyleChangeRef.current = onStyleChange })
```
- **[low/bug]** `106` **强制滚动到底部会打断用户阅读**：只要 `messages`/`note` 变化就把容器滚到底。当用户向上翻看历史指令时，流式过程中 `note`/新消息会把视口强行拉回底部。建议先判断是否已接近底部再滚动：
```ts
const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 80
if (atBottom) node.scrollTop = node.scrollHeight
```
- **[low/style]** `157` **嵌套三元表达式**（可读性/规范）：按钮文案里 `busy ? … : hasFormatted ? … : …` 是嵌套三元，不符合评审规范。建议提成变量或独立函数：
```ts
const runLabel = busy ? t('AI 正在整理这一章…') : hasFormatted ? t('✦ 重新整理这一章') : t('✦ 整理这一章')
// 或
function formatRunLabel(): string {
  if (busy) return t('AI 正在整理这一章…')
  return hasFormatted ? t('✦ 重新整理这一章') : t('✦ 整理这一章')
}
```
- **[low/style]** `185` **三段嵌套三元（应拆分）**：这段 JSX 里 `removed.length > 0 ? … : hasFormatted ? … : …` 与上面的按钮文案同样违反「不允许嵌套三元」。建议抽成 `renderRemovedSection()` 之类的 render 方法，内部用早返回/if-else 表达三种状态，也便于分别加测试。
- **[low/maintainability]** `188` **跨 `t()` 拼接句子，破坏翻译语义**：`本次移除 N 处` 被拆成 `t('本次移除')` + 数字 + `t('处')`，其它语言里量词位置/单复数不同（如英文 `3 parts removed`）无法正确翻译。建议改为整句 + 占位符：`t('本次移除 {count} 处', { count: removed.length })`（若 `i18n.t` 暂不支持插值，可先 `t('本次移除 %d 处').replace('%d', …)`）。

### `src/components/GenerationPreflight.tsx`（7 条）

- **[medium/bug]** `37` `dontAsk` 只在组件内部持有，而这个组件在 App.tsx 中是常驻挂载、仅靠 `open` 控制显示的（`open` 为 false 时只 `return null`，state 不会销毁）。因此：用户勾选「本次会话不再提示」后点击「取消」或按 Esc 关闭，下次再打开时复选框仍是勾选状态；若用户没有注意就直接点「开始生成」，App 会写入 `sessionStorage`，本次会话内所有涉及真实付费的生成前确认都会被静默跳过。对一个成本/授权确认对话框来说这是可感知的行为缺陷。建议在 `open` 变为 true 时重置状态（注意要放在提前 return 之前，遵守 Hooks 规则）。
- **[medium/maintainability]** `41` 这里四个魔法数字（1.35 字符→token 折算率、1_800 固定 prompt 开销、900 单图 token、0.6 输出比例）没有任何注释说明来源，也没有和实际发请求的 prompt 构建逻辑对齐：`electron/ai/notes.ts` 的 `cardRange(chars, mode)` 表明输出长度是随 `mode` 变化的，而此处估算完全忽略 `mode`，快速档与精读档显示同样的预计输出，估算会明显偏离真实用量。另外该公式与 `electron/ai/usage.ts`、`XhsCarouselDialog.tsx` 中的成本计算重复。建议抽成带注释的命名常量（或 shared 层的估算函数），并把 mode 纳入估算。
- **[medium/bug]** `43` 费用估算的守卫条件存在两处逻辑问题：1) 用 `||` 意味着只要填了单边价格就按完整公式计算，另一侧价格缺失时被隐式当作 0，而输入 token 往往是主要成本，展示出来的金额会严重低于实际花费，用户可能因此低估费用（与「成本上限」优先级冲突）；应改为要求两侧都 >0，否则提示无法估算。2) 本地模型（如 shared/types.ts 中 `qwen3:8b` 定价为 `{0, 0}`）会被判为「未填写价格，无法估算」，而实际语义是「本地推理不产生 token 费用」，展示文案对用户有误导，建议区分这两种情况。
- **[low/style]** `20` `modeLabel` 使用嵌套三元，且新增档位时需要改动条件链；建议用映射表表达（Record<Mode, string>），更清晰也更易扩展。
- **[low/other]** `20` 补充说明（对上一条映射表建议的修正）：如果把 `t()` 放在模块顶层的 Record 里，文案会在 import 时就固化，而 `src/lib/i18n.ts` 的 `locale` 是运行时可变的（`setLocale` 只通知订阅者），切换英文后这些标签不会更新。请保持 `t()` 在渲染期调用，比如映射表只存中文字面量：`const MODE_KEYS: Record<Mode, string> = { fast: '快速', standard: '标准', deep: '精读' }`，返回处写 `t(MODE_KEYS[mode])`。
- **[low/style]** `80` 这一行嵌套了三元表达式（`cost === null ? … : cost < 0.01 ? … : …`），可读性差且违反「不允许嵌套三元」的约定；同时 `` `< ¥0.01` `` 未走 `t()`，与相邻分支使用 `t('约 ¥')` 的做法不一致。建议抽出一个 `renderCost(cost)` 辅助函数，用早返回的 if 分支书写，并把 `< ¥0.01` 也纳入词典。
- **[low/other]** `86` 这里用多个 `t()` 片段拼接句子，英文环境下会出问题：1) 全角逗号「，」是硬编码的中文标点，未走 `t()`；2) JSX 中相邻表达式之间的换行空白会被移除，英文下 `…images` 与 `Will be sent to…` 之间不会有空格，渲染成粘连的句子；3) 英文语序（About N characters, M images …）与中文不同，片段拼接无法调整。建议使用带占位符的整句 key（或参照 `countUnit` 增加一个插值辅助函数）来渲染整段文案。

### `src/components/Icon.tsx`（3 条）

- **[medium/maintainability]** `21` **重复代码（可维护性）**：两个组件的 `<svg>` 包裹层属性（`className="od-icon-inline"`、`width/height`、`viewBox="0 0 16 16"`、`fill="none"`、`aria-hidden="true"`）完全重复，且类名字符串以硬编码形式出现两次（CSS 中定义在 `src/styles/260-late-polish.css` 的 `.od-icon-inline`）。一旦图标栅格从 16 改为 20、或类名重命名，很容易只改一处导致图标尺寸/样式静默错位。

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
- **[low/maintainability]** `3` **入参缺少校验 + 魔法数字**：`size` 直接透传给 `width`/`height`，若调用方传入 `0`、负数或计算得出的 `NaN`（例如由缩放系数派生），会渲染出不可见或非法的 SVG（`width="NaN"`），且不会有任何告警，排查成本高。同时默认值 `13` / `14` 是散落在函数签名里的魔法数字，缺乏语义说明。

建议：
1. 用命名常量表达默认尺寸（如 `DEFAULT_INLINE_ICON_SIZE = 14`、`SPARKLE_ICON_SIZE = 13`）；
2. 对入参做兜底，`const safeSize = Number.isFinite(size) && size > 0 ? Math.round(size) : DEFAULT_INLINE_ICON_SIZE`。
- **[low/maintainability]** `19` **可定制性不足（硬编码 class / 强制 aria-hidden）**：`className` 被硬编码为 `od-icon-inline`，调用方无法追加尺寸、间距或状态相关类名（目前 `NotesLibrary.tsx`、`App.tsx`、`NoteCard.tsx` 只能通过外层按钮类去间接对齐），只能靠内联 style 覆盖，与规范中“避免内联样式”的要求相冲突。此外 `aria-hidden="true"` 写死，使该组件永远只能作为装饰性图标；若将来需要独立承载语义（按钮内仅有图标且无 `aria-label`），必须回到本文件改代码。建议开放 `className`、`title` 等可选 props，并在未传 `title` 时才设置 `aria-hidden`。

另外 `direction` 仅支持 `'left' | 'right'`，当出现上下箭头需求时此处需扩展；建议将其显式命名为 `ChevronIconProps` 接口，便于复用与文档化。

### `src/components/ImportDialog.tsx`（10 条）

- **[high/bug]** `131` OCR 页码校验存在短路缺陷：`startPage && (...)` 在 `startPage` 为 `NaN` 或 `0` 时都是 falsy，非法输入会直接绕过校验；随后 `startPage > 0 || endPage > 0` 同样为 false，于是传给 `bridge.importScannedPdf(undefined)`，**用户输入的页码范围被静默丢弃并按整本书跑 OCR**（本文件文案明确写了「单次最多 300 页」），会造成意外的耗时与 OCR/token 成本。同时 `1.5`、`0` 这类值也不会被拦截。建议用 `Number.isInteger` + 显式区分「留空」与「非法」：
- **[medium/bug]** `90` 对话框重新打开时的状态重置不完整：OPDS 相关状态（`opdsEntries` / `opdsNext` / `opdsSearchTemplate` / `opdsQuery` / `opdsUrl` / `opdsUser` / `opdsPass`）以及 `deepPdf` / `visionPdf` / `visionMaintain` / `visionPages` / `doclingProgress` 都没有清空。后果：① 上次浏览的书库条目和「加载更多」分页链接会残留，列表对当前 URL 而言是陈旧数据，用户可能误导入错误的书；② `opdsPass` 明文密码在对话框关闭后仍驻留在 renderer 内存中，属于凭据清理缺失；③ 残留的 `doclingProgress` 会在下次打开时闪现旧进度。另外 `skipReferences` 被重置而 `deepPdf/visionPdf` 被保留，重置策略不一致。建议明确区分「每次打开重置」与「作为偏好长期保留」，并至少补齐 OPDS 列表/分页/密码的重置。
- **[medium/bug]** `96` 这里重复实现了一份 Esc 关闭逻辑，与下面的 `useDialogFocus` 冲突并绕过它的保护：`useDialogFocus` 在捕获阶段处理 Escape，并且当存在 `.ui-select-popover`（下拉弹层）或焦点不在对话框内时会**故意不关闭**对话框（仅靠 `event.stopPropagation()` 屏蔽冒泡）。而本 effect 注册在冒泡阶段的 document 监听上，一旦 `useDialogFocus` 提前 return（未调用 stopPropagation），这里仍会执行 `onClose()`，导致「下拉展开时按 Esc 关掉了整个导入对话框」、用户已填的表单被丢弃。此外该 effect 依赖 `busy`，busy 每次变化都会重新注册监听。建议删除这段 effect，统一由 `useDialogFocus` 处理 Esc（其回调里已包含 `if (!busy) onClose()`）。
- **[medium/bug]** `274` `busy` 与 `opdsBusy` 是两套互不感知的并发标志：OPDS 导入/浏览进行中时「选择电子书文件」「导入文本」「抓取并导入」等按钮仍然可点（它们只 `disabled={busy}`），反之亦然。这会让两个导入任务并发跑，而取消按钮调用的是全局的 `bridge.cancelBookImport()`，很可能取消掉另一条链路上正在进行的导入。建议所有互斥入口共用一个「有导入在进行」判定（如 `const importing = busy || opdsBusy !== null`）并在各函数入口统一守卫。
- **[low/style]** `-` 这里是三层嵌套三元（`doclingStatus === null ? ... : doclingStatus.available ? ... : ...`），下方解析进度文案的 `phase === 'pages' ? ... : phase === 'build' ? ... : phase === 'assemble' ? ... : ...` 嵌套更深，可读性差且难以维护/测试。按项目规范应禁止嵌套三元：建议抽成 `doclingHintText(doclingStatus)` 与 `importProgressText(progress, visionPdf)` 两个普通函数（放在组件外，用 if/return 表达）。
- **[low/maintainability]** `195` `chooseFile` / `chooseScannedPdf` / `syncReadwise` / `resumeOcr` / `chooseHighlights` / `chooseWechatHighlights` / `importText` / `importUrl` 八个函数重复了完全相同的 `setBusy(true) → try → setError(err instanceof Error ? err.message : String(err)) → finally setBusy(false)` 模板，重复率高且错误处理策略分散。建议抽取一个 `async function runExclusive(action: () => Promise<void>): Promise<void>` 包装器统一 busy 与错误处理（Docling 进度的清理也一并收敛），各函数只保留业务调用。
- **[low/maintainability]** `412` 业务数字被硬编码进 UI 文案且重复出现三处：「每批 120 页」在这里和上面的 hint 各写一次、「单次最多 300 页 / 最多 300 页」又出现在 `import-foot` 中。这些阈值实际由主进程（vision/OCR 分批与页码上限）决定，一旦主进程调整，renderer 文案就会与真实行为不符并误导用户（尤其 300 页上限目前前端完全没有校验）。建议从 `shared/types.ts` 或 `shared/constants` 导出 `VISION_BATCH_PAGES` / `OCR_MAX_PAGES`，文案用插值生成；同时 `visionPages`（如 `1-20,25`）与 OCR 范围应在提交前做格式与上限校验。
- **[low/bug]** `446` `void bridge.cancelBookImport()` 直接丢弃 Promise：若 IPC 调用 reject，会产生 unhandled rejection，且用户看不到任何反馈——他会以为解析已取消（仍显示「正在解析…」）。本文件其余异步入口都做了 try/catch + `setError`，这里应保持一致。
- **[low/bug]** `494` 同一次 render 里连续调用 `ocrJobs.find((job) => job.status !== 'done')` 共 5 次，并对结果反复使用非空断言 `!`，既浪费又脆弱（条件与渲染体分离，后续改动容易引入空指针）。另外 `OcrJob.status` 包含 `'error' | 'cancelled'`，用 `!== 'done'` 会把已失败/已取消的任务也标为「上次 OCR 未完成」并提供「继续」。建议在 return 之前提取一次并只匹配真正可恢复的状态（如 `'running' | 'interrupted'`），渲染处复用该变量。
- **[low/bug]** `613` `loadMoreOpds` 用 `[...current, ...page.entries]` 直接拼接分页结果，而 OPDS 目录跨页返回重复 acquisition 链接很常见；此时 `key={entry.url}` 会产生重复 key，React 会告警并可能出现列表复用错乱（导入状态串到别的行）。建议在追加时按 `url` 去重，或使用 `key={`${entry.url}-${index}`}`。

### `src/components/KnowledgeMap.tsx`（15 条）

- **[medium/bug]** `86` `EDGE_KIND_LABEL` 在模块顶层调用 `t()`，翻译结果在 import 时就被固化，运行期切换语言时这份常量不会更新（组件里的 `useLocale()` 只能重渲染，无法重算模块级常量）；而使用处 `t(EDGE_KIND_LABEL[selectedEdge.kind])` 又对“已翻译”的字符串做了第二次翻译，目前只是靠“未命中词典就回退原文”侥幸得到正确结果，一旦英文词条缺失就会直接显示中文。建议常量里只存中文原文 key，在渲染处翻译一次。
- **[medium/performance]** `473` hover/选中变化会使 `focusId`、`neighbours`、`dimmed`、`matches` 全部重算，本 effect 会遍历所有节点并给每个节点生成新的 `data` 对象；下面的边 effect 同理重写全部 className。节点组件 `MapNodeView` 也未做 `React.memo`，因此在几百个概念、上千条边的跨书地图上，鼠标每扫过一个节点都会触发整图重渲染，明显卡顿。建议：(1) 只对“上一次 focus 集合 + 本次 focus 集合”差量更新；(2) 或把置灰/高亮下沉为 CSS（容器 `data-focus` + 节点 `data-*` 属性选择器），保持 node/edge 对象引用不变；(3) 大图时可考虑开启 `onlyRenderVisibleElements`。
- **[medium/bug]** `522` 详情面板的“跨书分布”“最近更新”和“还有 N 条…”都基于这个被 `limit: 60` 截断的样本（见 `detailBookGroups`/`detailRange`），而同一面板顶部的“N 本书”却来自全量边聚合 `conceptBooks`，两套口径会互相矛盾（例如显示“5 本书”，但分组只有 3 本且计数偏小）。建议把 60 提取为常量 `DETAIL_NOTE_LIMIT` 并在 UI 上标注“样本”，或直接用 `data`/后端聚合结果计算分布。另外此处是三层嵌套三元，可读性差，建议拆成小的 `buildDetailFilter(node)` 函数。
- **[medium/other]** `633` 降级复制路径存在问题：`document.execCommand('copy')` 的返回值被忽略（该 API 已废弃，在 Electron 中也可能返回 false），随后仍无条件提示“Mermaid 已复制”，用户会以为复制成功而实际内容为空。建议检查 `execCommand` 返回值，失败时提示错误并复用 `setError`/notice 文案，避免虚假成功反馈。
- **[medium/bug]** `652` 通知定时器没有统一管理：快速连续点击“复制 Mermaid / 导出图片”会叠加多个 `setTimeout`，先注册的旧定时器会把刚出现的新提示提前清掉；组件卸载后定时器仍会执行 `setMapNotice`。建议用一个 `noticeTimerRef` + 封装 `showNotice(text, ms)`（先 clearTimeout 再 set），并在卸载 effect 中清理。同样的 `setMapNotice(...); window.setTimeout(...)` 已重复 3 次，1800/2400 也应抽为常量。
- **[medium/bug]** `893` `nodes`/`edges` 是从 `data` 派生的一次性状态，但这里没有关闭 React Flow 的删除快捷键（默认 `deleteKeyCode` 为 Backspace/Delete）。焦点落在节点或画布上时误按 Backspace，就会把选中节点和相连边从 state 中真正删除，而 `useEffect` 依赖里没有会重新生成的触发条件，用户只能靠“重新布局”才能恢复。同仓库的 `LabRelationGraph.tsx` 已显式设置 `deleteKeyCode={null}`，此处应保持一致。
- **[low/other]** `60` `SimLink` 上的 `id`、`weight`、`cross` 三个字段在赋值后没有任何地方读取（`forceLink` 的 `distance`/`strength` 只用了 `kind`），属于冗余建模；同时这里为每条边构造对象也增加了布局开销。建议精简为 `{ source, target, kind }`，或补充注释说明保留字段的原因。
- **[low/maintainability]** `112` `NodeProps` 未带泛型，`data` 实际是 `Record<string, unknown>`，这里用 `as MapNodeData` 断言绕过了类型检查：一旦 `flowNodes` 构造处的字段名写错（比如 `neighbour`/`neighbors` 不一致），编译期不会报错，只会静默渲染异常。建议写成 `NodeProps<MapFlowNode>` 并直接使用 `data`，去掉断言。
- **[low/bug]** `215` `bookFilter` 是自由保存的字符串，但没有像 `relationBookId` 那样在数据变化后做有效性校正：当所选书籍被删除/重新导入导致 `bookId` 变化后，`dimmed` 会把所有节点判为不相关，整张图变成全灰且用户不知原因。建议加一个 effect：`bookFilter` 不在 `bookOptions` 中时重置为 `''`。
- **[low/maintainability]** `275` `source?.type === 'concept' ? source : target?.type === 'concept' ? target : null` 这种嵌套三元 + 端点解析逻辑在本文件中重复了 4 处（`conceptBooks`、布局 effect、以及 `edgeDimmed` 的变体），语义上都是“从边里取某类端点”。建议提取一个纯函数复用，例如 `function edgeEnd(node: KnowledgeMapNode | undefined, type: 'concept' | 'book'): KnowledgeMapNode | null`，同时满足“不允许嵌套三元”的规范。
- **[low/bug]** `314` `dimmed` 里用连续 early-return 组合筛选条件，导致条件之间是“互斥覆盖”而不是叠加：开启“只看跨书概念”或选中某本书后，`query` 的匹配着色就被短路跳过（搜索框看起来失效），同时 book 节点在 crossOnly 下永远不会置灰。建议改为收集各维度布尔值再综合判定，例如 `const failsQuery = !!query.trim() && !matches(node); return failsQuery || failsBook || failsCross`。
- **[low/performance]** `421` 220 次 `simulation.tick()` 在渲染进程主线程同步执行，`data` 每次刷新或点击“重新布局”都会重跑，节点较多时会明显阻塞交互（白屏/掉帧）；另外这里的 `simulation.stop()` 是冗余调用——simulation 创建时已 `.stop()`，手动 tick 不会启动计时器。建议把迭代次数抽成常量并考虑降到 ~120，或将布局放到 `requestIdleCallback`/Web Worker 中。
- **[low/bug]** `608` 搜索框为空时按回车也会触发 `focusFirstMatch()`，而 `matches()` 在 `query` 为空时对任意节点都返回 `true`，于是会随机“选中并聚焦第一个节点”，与用户意图不符；另外找不到匹配时静默 return，没有任何反馈。建议先判空 trim，并复用 `mapNotice` 提示未命中。
- **[low/maintainability]** `644` `error` 状态同时承担“地图数据加载失败”和“图片导出失败”两种语义：导出前 `setError(null)` 会把尚未处理的加载错误清空，导出失败又会显示成 `map-error`（顶部那条错误栏），用户无法区分原因，也没法重试加载。建议拆出 `exportError`（或复用 `mapNotice`），并为 `load()` 失败提供一个重试按钮。
- **[low/bug]** `734` 本项目英文计数约定是 `countUnit(n, many, one)`（见 `Library.tsx`、`NotesLibrary.tsx`、`ContentView.tsx`），而这里以及 tooltip/详情面板的“条笔记”“本书”“个概念”都是 `${count} ${t('…')}` 直接拼接，切到 en 后会出现 “3 Book”“1 concept” 这类错误。建议统一改用 `countUnit`。

### `src/components/LabChat.tsx`（11 条）

- **[critical/other]** `50` **artifactId 在 scope 切换/旧格式时不会被重置，存在跨 scope 覆盖写入的数据损坏风险。**
1. `if (cancelled || !artifact) return` 直接返回，没有 `setArtifactId(null)`。LabChat 在 LabView 里是按 tool pane 复用的（父级只给 pane div 加 key），当用户在同一对话窗内切换章节/选书导致 `scope` 变化时，若新 scope 没有 artifact，`artifactId` 仍是**上一章对话的 id**；随后 `saveTurns` 会走 `bridge.updateLabArtifact(artifactId, …)`，把新 scope 的内容整篇覆盖到旧章节的记录上（用户编辑历史不可恢复）。
2. `setArtifactId(artifact.id)` 写在 `JSON.parse` 之后，若 content 是旧格式被 catch 吞掉，`artifactId` 也保持 null/旧值，导致重复新建 artifact、旧记录被孤立。
3. 这个 Promise 链没有 `.catch`：`loadLabArtifact` 失败（IPC/SQLite 异常）会变成 unhandled rejection，界面只显示“空对话”，用户以为记录丢了。

建议：进入 effect 就重置状态，把 `setArtifactId` 移到 try 之外，并补上错误处理。
- **[high/other]** `75` `clearChat` 既不受 `busy` 约束，也不会终止在途请求：流式回答期间点“新对话”，`setArtifactId(null)` + `setTurns([])` 会被随后 `ask` 里的 `setTurns(finalTurns)` / `saveTurns` 覆盖，结果是旧对话被重新写回并新建一条重复 artifact。另外这个函数里没有任何地方让 `sessionRef` 自增，无法配合上一个问题的守卫。建议 `if (busy) void bridge.cancelLab()` 并递增会话标识。
- **[high/other]** `125` `finalTurns` 由发起请求时捕获的 `turns` 闭包重建，await 期间发生的任何状态变化（`clearChat`、reload effect 写入的历史、scope 切换）都会被这一行整体覆盖回退——例如用户点“新对话”清空后，答案返回又会把旧对话整段贴回来，并因 `artifactId` 已被置 null 而另存一份重复 artifact。同时这里没有 ChatPanel 里那种 session 守卫：组件卸载/切章节后流仍在返回，`setStreamingAnswer` 与 `saveTurns` 会写到**新的 scope**。

建议引入 `sessionRef`/`turnsRef`，返回后先校验会话未变更，再基于最新 turns 追加 assistant 消息。
- **[medium/other]** `21` 两个问题：1) 这些建议语在模块顶层调用 `t()`，求值发生在 import 时，之后 `setLocale` 切换语言不会重新计算，界面会残留旧语言的文案（i18n 应在渲染期取值）；2) 数组元素已经被 `t()` 转换过一次，渲染时 `t(suggestion)` 又转换一次，属于双重翻译，语义混乱且后续维护容易踩坑。建议常量只存中文原文 key，渲染处统一 `t(suggestion)`。
- **[medium/other]** `70` `onContentCurrent` 在流式回答进行中也会触发 reload，而 reload effect 第一行就是 `setTurns([])`：用户在等待答案时，只要外部（ContentView 的“查看当前”动作等）对同一 tool+scope 发一次事件，可见对话会被清空，随后异步 load 回来的是**不含本轮问答**的旧记录，再叠加 `ask` 返回时的 `setTurns(finalTurns)` 写回，用户可能看到错乱的会话顺序。建议 `busy` 期间跳过刷新（或延后到请求结束）。
- **[medium/other]** `96` 保存失败被完全吞掉：`artifactId` 为 null 且 `saveLabArtifact` 抛错时，`setArtifactId` 不会被赋值，用户界面上看起来“对话已记录”，实际整段会话没有落库（本地优先应用里这属于静默丢数据）。建议至少 `setError(t('保存对话失败'))` 让状态可见，必要时允许重试。
- **[medium/other]** `190` 卸载时只停了语音，没有取消仍在进行的 `labChatStream`：路由切走/关闭面板后远端请求继续跑完并计费（AI 成本与并发限额是本项目关注点），且回调仍会写已卸载组件的 state。建议在此 cleanup 中一并 `void bridge.cancelLab()`（或按 sessionRef 判断仅在有在途请求时取消）。
- **[medium/other]** `218` 以数组下标作为 key，并且把 `speaking` 也存成下标：`regenerateLast` 会截断/替换尾部 turns，下标语义随之漂移，可能朗读到另一条消息、或“停止朗读”按钮停不掉当前 utterance；同时 Markdown 子树被复用时会残留上一条的渲染状态。建议给每条 Turn 分配稳定 id（加载/生成时补 `crypto.randomUUID()`）作为 key，`speaking` 存 id。
- **[low/other]** `105` 工具与参数/scope 的映射关系在这里和 `labChatScope`（src/lib/lab-scope.ts）各写了一遍同样的 `author-roundtable → books`、`devils-advocate|book-club → chapter` 判断。新增一个 chat 工具时很容易只改一处，导致 artifact scope 与请求上下文不一致（对话被存到 A 的 scope、按 B 的上下文生成）。建议在 lab-scope.ts 暴露 `labChatContext(tool, bookIds, chapterId)`，同时返回 scope 与 request 字段。
- **[low/other]** `133` `ask` 与 `regenerateLast` 中“发起流式请求 → 组装 finalTurns → setTurns → saveTurns → catch 写 error → finally 复位 busy/streamingAnswer”几乎逐行重复，两处需要保持同样的会话守卫与错误处理，当前实现已经开始分叉（错误文案都是直接透出 IPC 原始 message，未做多语言与友好化处理，用户可能看到英文堆栈式提示）。建议抽成 `runStream(question, baseTurns)` 复用，并把错误文案改为 `t('回答失败，请稍后重试')` + 详情。
- **[low/other]** `185` `speak` 只注册了 `onend`：合成失败（无可用语音、引擎报错、文本被截断后触发错误）走的是 `onerror`，此时 `speaking` 会一直停留在该 index，按钮永久显示“停止朗读”且再点一次也不会恢复。另外 `slice(0, 1200)` 静默截断长回答，用户不知道朗读被砍掉，建议提示“长文本仅朗读前 1200 字”或分句入队。

### `src/components/LabDuplicateCards.tsx`（8 条）

- **[high/bug]** `45` 保存副作用有两个数据一致性风险：1) 只要 `hydrated` 变为 true 就会写入，若恢复阶段解析失败（`catch` 中静默忽略旧格式）或 `pairs` 解析出空数组，此处会立刻用 `{ pairs: [], done: 0 }` 覆盖掉用户此前保存的去重队列与合并计数，属于可感知的状态丢失；2) `.catch(() => undefined)` 把写盘失败完全吞掉，用户以为进度已保存，重启后 `done` 与剩余配对全丢，而 SQLite 里的合并已经生效（计数与真实数据不一致）。建议仅在内容确有变化时写入，并把保存失败暴露成非阻断提示。另外 `'lab-dedupe'` 在本文件出现两次（读取与保存），建议提取为常量，避免拼写不一致导致读不到自己的 artifact。
- **[high/bug]** `79` `merge(index)` 用点击时捕获的下标在异步完成后做位置删除，存在错删/漏删：`merging` 只记录单个下标，`disabled={merging === index}` 并不能阻止用户在不同卡片上并发触发多次合并（第 0 项、第 1 项同时在飞）。第一次合并把下标 0 移除后，列表整体前移，第二次 `filter(itemIndex !== 1)` 删掉的是原本的下标 2，真正已被合并的那条仍留在列表里——用户再次点击就会对已删除的 `mergeId` 调用 `mergeNotes`，主进程 `getNote` 返回空后在 `keep.bookId` 处抛错，UI 与 SQLite 状态彻底不一致。建议按配对身份删除，并顺带清理所有引用了被删除 noteId 的残留配对。
- **[medium/bug]** `20` 持久化恢复时把 `JSON.parse` 的结果直接断言为 `{ pairs?: LabDuplicatePair[]; done?: number }`，只校验了 `Array.isArray`，没有校验数组元素本身的形状。旧版本/被外部改写的 artifact 里若存在 `null`、缺少 `keepId`/`mergeId` 或 `score` 非数字的条目，会一路通过后面的 `keepChapterId` 过滤（`Boolean(undefined)` 为 false 时才侥幸拦下一部分），最终渲染出 `{Math.round(undefined * 100)}` → `NaN%`，并且用户点击后调用 `bridge.mergeNotes(undefined, undefined)`，把 `undefined` 传入 IPC；主进程 `mergeNotes` 里 `getNote(keepId)` 无空值保护，会在 `keep.bookId` 处抛 TypeError。建议显式校验条目字段再入队。
- **[medium/bug]** `24` 这里在渲染恢复出的卡片对之前没有校验每条记录的结构，建议与下一行的章节过滤合并成一次校验：`typeof pair.keepId === 'string' && typeof pair.mergeId === 'string' && pair.keepId !== pair.mergeId && typeof pair.score === 'number'`，否则会出现 `NaN` 相似度与非法 IPC 参数（见上一条评论）。
- **[medium/bug]** `61` `load()` 是异步的且没有卸载/取消保护：组件在扫描返回前被卸载（切换 Lab 工具页）时仍会执行 `setPairs` / `setLoading` / `setError`；更关键的是它与上面的恢复副作用并发，两者谁后完成谁覆盖 `pairs`——扫描结果可能覆盖刚恢复的已保存队列，反之恢复结果也可能覆盖刚扫描出的结果，最终写入 artifact 的内容不确定。建议加 `cancelled` 标志（与第一个 effect 一致），并让自动扫描只在没有成功恢复出数据时才执行。
- **[medium/performance]** `69` 组件挂载时既做“恢复已保存结果”又做“立即重新扫描”，两个 effect 语义冲突（见上条）。同时每次进入该面板都会跑一遍 `findDuplicateNotes()`（主进程 O(n²) 的两两比对，最多 500 条卡片），属于不必要的重复开销；恢复出有效数据时应跳过自动扫描。
- **[low/maintainability]** `16` `getLabArtifact('lab-dedupe')` 与保存处的 `tool: 'lab-dedupe'` 为重复硬编码的字面量，一旦其中一处拼写变动，恢复逻辑会静默失效（读到空 artifact 后又被保存副作用覆盖成空结果，放大第 3 条的丢数据风险）。建议提取模块级常量 `const LAB_TOOL = 'lab-dedupe'` 统一引用。
- **[low/bug]** `101` `bridge.cancelLab()` 返回 Promise，这里 `void` 之后没有任何 `catch`，取消失败时会产生未处理的 Promise rejection，且界面上毫无反馈（用户不知道取消是否生效）。另外取消后 `merging` 状态未被重置，若取消发生在合并请求途中，按钮可能长期停留在“合并中…”。建议补 `.catch` 并给出提示。

### `src/components/LabMergeConcepts.tsx`（10 条）

- **[critical/bug]** `82` 严重状态错位缺陷：`names`（以及 `key={`${group.canonical}-${index}`}`、`merging`）全部以“数组下标”作为分组身份标识，而这里用 `filter` 删除被合并的分组后，其后所有分组会整体前移一位，但 `names` 里的自定义标准名仍留在旧下标上。后果：
1. 用户为后续分组精心改过的标准名会静默丢失/串到别的分组上；
2. 下一次点击“合并”时 `names[index]` 取到的是别的分组的名称，会把标签合并到错误的标准名，直接污染本地 SQLite 笔记标签（数据损坏，不可撤销）；
3. 卡片 key 随下标变化导致 input 重新挂载，输入中途可能失焦。

建议：给每个分组一个稳定标识（如 `const id = group.tags.slice().sort().join('|')` 或让 IPC 返回稳定 id），`names`/`merging`/`key` 全部按该 id 索引；删除分组时同步清理对应 id 的 names 条目。若坚持用下标，则删除时必须同步重排 `names`。
- **[high/bug]** `70` 初始化竞态：本 effect 与上方读取已保存 artifact 的 effect 在挂载时并发执行，两者的完成顺序不确定。
- 若 `suggestConceptMerges()` 先返回，随后 `setGroups(parsed.groups)` 会用旧数据覆盖刚分析出的新结果，用户看到过期列表；
- 若先 hydrate、`load()` 后返回，则新分析结果会连同 `names` 一起被下方的保存 effect 写回 `lab-merge` artifact，把用户未确认的历史合并建议覆盖掉。
另外 `load()` 没有任何 cancelled/卸载保护，组件卸载后仍会 `setGroups/setNames/setLoading`。

建议：只在 `hydrated === true` 之后再触发首次分析，并用 ref 保证只跑一次；`load` 内部对取消做保护。

同时 `useEffect` 依赖数组省略了 `load`，与 React Hooks 规则/exhaustive-deps 不符，应通过 `useCallback` + 依赖或上面的 hydrated 门控来表达。
- **[high/bug]** `129` 并发合并不安全：`disabled={merging === index}` 只禁用当前正在合并的卡片，其余卡片仍可点击。`merge` 是异步的，多次点击会在 `await bridge.mergeNoteTags(...)` 期间对同一个 `groups` 快照分别执行 `filter(下标)`，从而删除错误的分组（与上面的下标错位问题叠加），并且 `setDone(changed)` 会被后完成者覆盖，界面显示的“已更新 N 条”与实际入库结果不一致。建议：`disabled={merging !== null || loading}`（全局串行），或在 `merge` 开头判断 `if (merging !== null) return`。
- **[medium/bug]** `46` 持久化失败被完全静默：本应用是 local-first，用户在这里编辑的标准名/建议列表若写盘失败（IPC 异常、SQLite 锁、磁盘满、窗口关闭），`.catch(() => undefined)` 会让界面看起来一切正常，重启后编辑丢失。建议至少复用 `setError` 给出一条非阻断式提示，并考虑失败重试。顺带一提：`void bridge.cancelLab()` 同样丢弃了 Promise，若 reject 会产生 unhandled rejection，应补 `.catch`。
- **[medium/performance]** `54` 把 `names` 放进保存依赖意味着“每敲一个字符”都会走一次 IPC 并 `JSON.stringify` 全量 groups+names 写库；分组多时（几十个近义标签组）开销明显，还会与读取/保存形成高频抖动。建议对保存做 debounce（如 300–500ms，配合卸载时 flush），或将输入值与已保存值分离（编辑态本地 state，失焦/提交时才持久化）。
- **[medium/bug]** `76` 静默失败：用户清空输入框（`names[index]` 变为 `''`，非 nullish，不会回退到 `group.canonical`）或只输入空格后点击“合并”，这里直接 `return`，既不报错也不提示，按钮看起来“没反应”。另外 `!group` 的判断发生在已经读取过 `group?.canonical` 之后，语义上略显倒置。建议给出明确的行内错误提示。
- **[medium/bug]** `113` 缺少运行时校验：`groups` 直接来自 `bridge.suggestConceptMerges()`（AI provider 结果经 IPC 透传），TypeScript 类型只是编译期断言，运行时并不保证 `tags` 一定是字符串数组。一旦模型返回缺字段/类型错乱的对象，这里 `group.tags.map` 会抛错整块白屏（同理 `merge()` 里的 `bridge.mergeNoteTags(group.tags, ...)` 也会把脏数据传进 SQLite 合并逻辑）。建议在 `load()` 中做一次显式 normalize/filter，并对重复 `tag` 使用 `key={`${tag}-${i}`}` 之外的稳定值以避免 duplicate key 警告。
- **[low/style]** `28` 违反项目规范：禁止使用 `!=`，需使用严格相等。此处依赖数组中 `parsed.done` 类型为 `number | null`，可写成显式判空。
- **[low/bug]** `60` `load()`（含“重新分析”按钮）会用 `Object.fromEntries` 整体重建 `names`，把用户此前对所有分组手工改过的标准名一并重置为 AI 的 `canonical`；同时 `done` 未被清理，界面顶部仍显示上一次合并的“已更新 N 条”，与新的待合并列表语义不符。建议保留已有的自定义名称（按稳定分组 id 合并），并在重新分析后 `setDone(null)`。
- **[low/style]** `95` 同上，`!=` 违反“禁止使用 == / !=”的规范，应改为 `done !== null && done !== undefined`（或抽成一个 `hasDone` 常量，避免行内表达式过长）。

### `src/components/LabPdfPage.tsx`（10 条）

- **[medium/performance]** `13` `pdfs` 在每次渲染都通过 `filter` 生成新数组引用，而它被直接用作下面同步 effect 的依赖（`}, [pdfs, bookId]`），导致**每次组件渲染都会重新执行该 effect**（键入页码、setState 都会触发）。同时另一个 effect 只依赖 `[pdfs.length]`，却闭包引用了 `pdfs`：当 PDF 集合内容变化但数量不变（删除后重新导入、换 id）时，恢复逻辑里的 `pdfs.some(...)` 校验用的是过期列表，effect 也不会重跑。项目内同类派生数据（KnowledgeMap、MergeBooksDialog）都用 `useMemo` 包裹，请保持一致。
- **[medium/bug]** `30` 这里（恢复上次运行）与下面按 `pdf:${bookId}:${pageNumber}` 读取缓存的 effect 都会无条件写 `result`，两者没有任何协调：mount 时 scope effect 通常先/后到达，若该 scope 没有 artifact 就会 `setResult(null)`，把刚恢复出来的 `result` 直接抹掉；反之亦然。最终展示哪一份取决于异步竞态，用户会偶发丢失“上次分析结果”的显示。建议只保留一条数据源（恢复时只回填 `bookId`/`page`，`result` 统一由 scope effect 加载），或给恢复的 result 记录所属 scope 并在加载前比对。
- **[medium/bug]** `81` `analyze()` 完成时没有校验 `bookId`/`page` 是否仍与发起请求时一致。若在识别期间用户切换了 PDF 或改了页码（而 `busy` 不禁止修改这两个控件），返回的结果仍会被写入 `result`，界面顶部显示的是新选择的书/页码，正文却是旧那一页的分析内容；随后 `saveLabArtifact` 也会用发起时的 scope 写入（这部分是对的），但展示已经错位。建议在 effect 中用 ref 记录“当前请求标识”，或在写 `result` 前比对最新的 bookId/page，过期响应直接丢弃。
- **[medium/bug]** `90` `saveLabArtifact` 失败被完全静默：用户看到分析结果，以为已归档，但下次进入本页时“上次运行”和按页缓存都不存在，结果凭空消失（本地 SQLite 历史记录丢失却零反馈）。这类非致命失败应给出可见提示（例如单独的 warning/notice 文案），而不是空 catch。至少也应 `console` 记录并保留重试。
- **[medium/bug]** `91` 点击“取消”按钮调用 `bridge.cancelLab()` 后，`analyzePdfPage` 的 promise 会以 abort/cancel 异常 reject，这里会把它当作普通错误用 `role="alert"` 展示原始错误文案，用户看到的是“失败了”而不是“已取消”。项目内已有明确约定（ReadingSummaryDialog.tsx:49-50、useTranslation.ts:88、BookCompose.tsx:434 都会过滤 abort/cancel 并给出“已取消”提示），此处应补齐。
- **[low/maintainability]** `52` 工具名 `'lab-pdf-page'` 与 scope 模板 `` `pdf:${bookId}:${pageNumber}` `` 在本文件中各出现 2~3 次（读取、恢复、保存），属于跨进程必须完全一致的键，手写拼接容易因漏改导致缓存读写错位。建议在组件外定义 `const TOOL_ID = 'lab-pdf-page'` 和 `const pdfScope = (bookId: string, page: number) => \`pdf:${bookId}:${page}\`` 统一复用。
- **[low/bug]** `54` 加载成功后从不清理 `error`：只有 `analyze()` 会 `setError(null)`，所以一旦某次“加载这一页的分析失败”出现过，之后正常切换/加载仍会一直显示那条陈旧错误（且带 `role="alert"`，屏幕阅读器会重复播报）。请在读到结果后清空错误。
- **[low/performance]** `72` 该 effect 依赖原始字符串 `page`，因此页码输入框每敲一个字符都会发起一次 IPC 读取：输入 “120” 会依次查询 `pdf:book:1`、`pdf:book:12`、`pdf:book:120`，中间态还会把 `result` 置空造成内容闪烁。建议只对合法整数、并做去抖（或在 blur/提交时才加载缓存）后再查询。
- **[low/bug]** `75` 页码校验逻辑在 `analyze()` 与加载 effect 中重复了两遍且规则不一致，两处都允许小数/超大值：`Number('2.5')` 会通过 `isFinite && >= 1`，把非整数页码直接传给主进程（`analyzePdfPage` → Vision 渲染），也可能请求远超实际页数的页码带来无谓的渲染开销。建议抽一个 `parsePageNumber(value): number | null`（`Number.isInteger` + `>= 1` + 上界校验）供两处复用。
- **[low/style]** `119` 渲染中出现嵌套三元表达式（`busy ? ... : result ? ... : ...`），不符合项目代码规范。建议抽成组件内的一个纯函数（例如 `function runLabel(): string { if (busy) return t('识别中…'); return result ? t('重新识别') : t('理解这一页') }`）后在此调用。

### `src/components/LabQuiz.tsx`（12 条）

- **[high/bug]** `118` **数据丢失风险（高）**：在真正拿到新题目之前就把用户的作答、批改结果、已关联的 artifact id 全部清空了。一旦 `bridge.generateQuiz` 失败（AI 超时、额度用尽、章节内容缺失等），`quiz` 仍是旧的一组题目，但 `answers/checks` 已被清空、`artifactId` 已置空——旧作答既从内存丢失，又因为自动保存 effect 看到 `artifactId === null && quiz !== null`，会在 350ms 后以「新 artifact」的形式写回一条空答案副本，原始 artifact 里的作答在 UI 上再也回不来（历史里虽然还在，但用户感知为丢失）。应等 `generateQuiz` 成功后再重置这些状态。
- **[high/bug]** `124` **异步竞态**：`generate()` 期间用户可以切换章节（`chapterId` 变化）或点历史题目重新载入，await 回来后仍会无条件 `setQuiz`。后果是：为 A 章生成的题目被塞进当前状态，随后自动保存 effect 会以「当前 `artifactId`/`chapterId`」把它写库——即覆盖上一个章节的 artifact 内容，或把 A 章题目存到 B 章 scope 下，属于跨章节数据污染。`check()`、题目载入同理。建议在异步请求前记录 `chapterId`/请求序号，await 后比对不一致就丢弃结果。
- **[medium/bug]** `14` **模块级常量在 import 时就固化了译文**：`t()` 依赖运行期 locale（`setLocale` 会通知订阅者重渲染），而 `VERDICT_LABEL` 只在模块加载时求值一次。用户在应用内切换中英文后，批改标签仍显示旧语言，和文件内其余渲染期调用 `t()` 的写法不一致。应改为渲染期求值。
- **[medium/bug]** `35` **effect 重入时状态未完全重置**：这里重置了 quiz/answers/checks/revealed，却没有重置 `artifactId`、`selectedHistoryId`、`error`。切章或 `refreshTick` 刷新时，若新章节没有已保存 artifact（`artifact` 为 null 或走 catch 分支），`artifactId` 仍指向上一章节的 artifact，后续任何写回都会落到旧 artifact 上；同时上一次加载失败的错误提示会一直挂在页面上，误导用户以为本次也失败了。
- **[medium/bug]** `57` **持久化数据未做结构校验**：`artifact.content` 来自本地 SQLite（可能被旧版本写入、被同步/手工改动），这里只要 `parsed.quiz` 存在就直接 setState。而渲染层假定 `quiz.questions` 是数组（`quiz.questions.map`），一旦 content 里 quiz 是 `{}` 或 questions 不是数组，整个组件在渲染期抛错、页签白屏；同理 `parsed.answers`/`parsed.checks` 里的非预期类型也会污染后续逻辑。请在恢复时校验 `Array.isArray(parsed.quiz?.questions)`，非法内容按「忽略旧格式」处理。
- **[medium/bug]** `102` **最后一次编辑会被丢弃**：自动保存只有 debounce + `clearTimeout` 清理。用户敲完最后几个字后立刻卸载组件（切 Tab、切章节、关窗口）时，pending 的 timer 被清掉，这 350ms 内的作答既没进 artifact，也没有 flush，属于用户编辑丢失。建议在清理函数里对 pending 内容做一次「尽力写回」（fire-and-forget），或者在 `beforeunload`/卸载路径上同步触发一次保存。另外 `revealed` 的展开/收起也进 deps，会造成大量纯 UI 状态写库，可考虑只对 quiz/answers/checks 做持久化。
- **[medium/bug]** `139` **过期写入**：`checkQuizAnswer` 是 60s 级别的慢请求，await 期间 `quiz` 可能已被「重新生成」或切换历史题目替换，`checks[index]` 会把上一组题目第 index 题的批改结果写到新题目的 index 上（展示为答非所问的反馈），并随自动保存持久化到 artifact。建议在 await 后校验当前 `quiz.questions[index]?.question === question.question` 再写入。
- **[medium/maintainability]** `172` **重复代码 + 未校验**：这段 artifact 解析与加载 effect 里的逻辑（`quiz/answers/checks/revealed` 四字段 + try/catch）几乎完全重复，options 里还有第三处局部解析。建议抽成 `function parseQuizArtifact(content: string): { quiz?: LabQuizData; answers?: ... } | null` 与 `applyArtifact(artifact)` 复用，同时顺手补上 `Array.isArray(quiz.questions)` 校验，避免两处规则长期漂移。
- **[medium/bug]** `257` **渲染期缺少空值保护**：`checks` 是从 artifact 反序列化来的，`verdict`/`missing`/`feedback` 都没有运行时保证。`checkResult.missing.length` 在 `missing` 缺失（旧格式或 AI 返回异常结构被持久化）时会抛 TypeError 直接崩掉组件；`VERDICT_LABEL[checkResult.verdict]` 对未知 verdict 会渲染成 `undefined`。建议加兜底。
- **[low/maintainability]** `41` **魔法字符串/数字**：`'adaptive-quiz'` 在本文件出现 5 次（list/get/save/history 过滤），`50`、`350` 也是裸写常量，散落后极易因某处漏改导致 tool 名不一致（历史列表读不到、scope 匹配失败）。建议提取 `const QUIZ_TOOL = 'adaptive-quiz'`、`const HISTORY_LIMIT = 50`、`const SAVE_DEBOUNCE_MS = 350`。
- **[low/style]** `156` **嵌套三元表达式**：`busy ? … : quiz ? … : …` 违反项目规范（禁止嵌套三元），可读性也差。建议先算出标签变量。
- **[low/bug]** `209` `String.prototype.replace` 的第二个参数会解释 `$&`、`$1` 等特殊序列；`chapterTitle` 来自书名/章节标题（外部数据），若含 `$&` 会被替换成 `{title}` 本身，产出错乱文案。建议用 split/join 或模板拼接做插值。

### `src/components/LabRelationGraph.tsx`（12 条）

- **[high/bug]** `84` i18n 缺陷：`ROLE_LABEL` / `NODE_LABEL` / `EDGE_KIND_LABEL` 在模块加载时就调用了 `t()`，而 `src/lib/i18n.ts` 的 `t()` 依赖模块级 `locale` 变量。用户在运行时通过 `setLocale()` 切换语言后，本组件虽然因 `useLocale()` 重渲染，但这三张表仍是首次 import 时的语言，界面出现中英混排。同时因为表里已存了“翻译后”的字符串，渲染处又包了一层 `t()`（`t(ROLE_LABEL[role])`、`t(NODE_LABEL[original.kind])`、`t(EDGE_KIND_LABEL[...])`），等于对译文二次查表，属于双重翻译。
建议：表内只保留中文原文 key，一律在渲染时调用 `t()`。
- **[high/bug]** `378` d3-force 会原地改写 link 对象：`forceLink.initialize()` 把 `link.source`/`link.target` 从字符串 id 替换成节点对象引用。这里 `simLinks` 在 7 次 attempt 循环之外只构造一次并被复用，因此从第 2 次 attempt 起 `typeof link.source === "object"` 已成立，link 力仍绑定到 **第 1 次 attempt 的节点对象** 上，当前 attempt 的 `attemptNodes` 完全收不到 link 约束。结果是“跑 7 版取最优”实际上只有 attempt 0 是正常布局，其余几版是无约束的退化布局，打分选优形同虚设（还白花了 6 倍算力）。
建议：把 `simLinks` 的构造移进 `for (let attempt = ...)` 循环内部，每轮用全新对象。
- **[medium/bug]** `260` 从 SQLite 读出的 artifact 内容直接 `as RelationGraph` 断言后使用，只校验了 `nodes`，没有校验 `edges` / `title`。而下游大量直接使用 `graph.edges.filter(...)`、`graph.edges.length`、`graph.edges.map(...)`（布局 effect、relation-meta、exportGraph、selectedRelations），一旦历史数据是旧格式或 AI 输出缺 `edges`，组件渲染期就会抛 TypeError 整块白屏；`graph.title` 缺失同理。建议在 `setGraph` 前做结构化校验（或补默认值），并顺带过滤掉 source/target 不存在的悬空边。
- **[medium/performance]** `415` 同步阻塞主线程：一次 effect 内跑 7 × 280 = 1960 轮力导向 tick，外加 `countCrossings`（O(E²)）与 `countOverlaps`（O(N²)）各 7 次，全部在 useEffect 里一次性算完。几十上百节点的书会卡住渲染线程数秒（期间界面不可交互、滚动掉帧），且每次 `graph`/`layoutKey` 变化都重来一遍。建议按节点/边规模降低 attempt 与 tick 数，或把布局放到 Web Worker / 用 `requestIdleCallback` 分片，计算期间给出 loading 态。
- **[medium/bug]** `667` 导出 Markdown 的这行拼接有笔误：模板里 `}n\n` 会在标题后输出一个字面量字符 “n”，再换行，导出文档变成 “## 情节梗概（含剧透）\n\nn\n正文”。另外把 Markdown 标题（含 `\n`）整体当作 i18n key 传给 `t()`，词典里不会有这种带换行的 key，英文用户导出时标题仍是中文，且这类调用是无效查表。
- **[low/style]** `127` 嵌套三元不符合编码规范：`radiusFor` 里 roleBonus 是两层三元；边样式 effect 里 `const dim = selectedEdgeId ? !picked : focusId ? !active : false` 同样是嵌套三元；JSX 中 `busy ? … : graph ? … : …`（出现两处）也一样。建议改成查表（如 `Record<role, number>` 的加成表）或抽出小函数 / 提前 return，提高可读性。
- **[low/bug]** `291` 全局 window 上的 Escape 监听没有判断事件是否已被消费、焦点是否在可编辑元素里。本组件挂载期间，用户在侧边编辑器/输入框中按 Esc，或弹窗（如 `confirmDialog`）用 Esc 关闭时，这里都会连带清掉关系图的选中状态，属于跨组件的状态误伤。建议加上 `if (event.defaultPrevented) return` 以及 target 为 input/textarea/[contenteditable] 时的跳过判断。
- **[low/bug]** `386` 两点问题：1）注释声称“用固定种子跑多次”保证可复现，但 d3-force 内部（forceLink/forceCollide 的 jiggle）使用的是全局 `Math.random`，这里自定义的 LCG 只作用于初始半径抖动，因此“重新布局”与多次渲染仍不可复现，注释与实际行为不符（如要可复现，v3 需用 `simulation.randomSource(...)`）。2）`(attempt+1+layoutKey*17) * 2654435761` 结果远大于 2^32，首次 `seed * 1664525` 会超过 2^53 精度范围，乘法丢精度后伪随机分布质量下降。建议初始化时就 `>>> 0` 收敛到 32 位。
- **[low/bug]** `662` 两个问题：1）`kindLabel` 只是 `NODE_LABEL` 的多余别名，属于无意义重复声明，直接用 `NODE_LABEL` 即可。2）markdown 组装（含 `graph.nodes.map` / `graph.edges.map`）位于 `try` 之外，而调用方是 `onClick={() => void exportGraph()}`，一旦数据缺字段抛异常就是未捕获的 Promise rejection，用户看不到任何错误提示。建议把整段构造移进 `try`，并在调用侧统一 `catch`。
- **[low/maintainability]** `735` 成本估算的 token 量 45_000 / 30_000 是业务参数，直接以裸数字内联在 JSX 逻辑里，且与确认弹窗文案中的 “3–6 万 / 2–4 万” 各写一份，二者很容易改不同步。建议抽成命名常量（如 `RELATION_ESTIMATE = { inputTokens: 45_000, outputTokens: 30_000 }`），文案也引用同一常量。
- **[low/bug]** `746` `phase` 只在 `onRelationGraphProgress` 回调里更新，生成前没有复位。若上一次生成走到了 `edges` 阶段，下一次点击“生成关系图”时（后端尚未推送进度）会先错误地显示“人物名单已完成，正在整理关系边…”，误导用户。这里补一句 `setPhase('nodes')` 即可。
- **[low/bug]** `938` React key 可能重复：同一对节点之间的两条边若 label 相同（本项目已预见到这种情况——`relationEdgeId()` 专门拼了 index 来保证唯一），这里就会生成重复 key，导致列表复用错乱并触发 React 警告。建议复用带 index 的边 id（`edgeEntries` / `selectedEdgeId` 那套）作为 key。

### `src/components/LabReport.tsx`（9 条）

- **[high/bug]** `122` 异步竞态：`run()` 在 `await bridge.getSettings()`、`confirmDialog()` 和模型请求期间，props（bookId/chapterId/bookIds）可能已经变化并触发了上面的 useEffect（result 已被重置为该 scope 的产物）。请求返回后仍无条件 `setResult(next)`，会把「上一个书/章节」的报告渲染到当前 scope 下，`setSelectedId` 也会把用户带到另一条历史记录上；随后点击“存为笔记”就会把错书的内容写进当前书。此外切换 scope 时并未取消在途请求（白烧钱），useEffect 清理也没重置 `busy`。建议用 `useRef` 记录当前 scopeKey（或自增 runId），在每个 await 之后校验 `if (runScopeKey !== scopeKeyRef.current) return` 再落状态，并在 effect 清理里调用 `bridge.cancelLab()`。
- **[medium/bug]** `63` useEffect 内两个 Promise 均无 `.catch`：`bridge.getLabArtifact` / `listLabArtifacts` 属于 IPC 调用，一旦主进程抛错（数据库锁、记录损坏等）会产生 unhandled rejection，用户完全看不到任何提示，历史下拉也会静默为空。请补上错误处理（并区分 `cancelled`）。
- **[medium/maintainability]** `96` 硬编码 + i18n 不一致：这段确认文案是文件里唯一没有走 `t()` 的用户可见中文（前后片段都用 `t('...')`），切到英文 locale 后会变成中英混杂，且“1–2.4 万字符”“一两分钟”这类业务口径无法随语言/模型变更维护。建议整句抽成 i18n key，字符区间等描述放进词条模板。
- **[medium/bug]** `132` `saveLabArtifact` 是自动落库的唯一路径，但错误被 `.catch(() => undefined)` 完全吞掉：写库失败时报告不会进入历史，用户以为已保存，切换 scope 后（result 被重置为 null）内容即丢失。至少应 `setError` 或给出可重试提示。
- **[medium/bug]** `142` `copy()` 是唯一没有 try/catch 的异步处理函数，而调用处写的是 `void copy()`：`bridge.copyText` 失败时会抛出未处理的 rejection，用户点了没反应也无任何错误提示（与 save/exportFile 行为不一致）。另外两处 `window.setTimeout` 未保存句柄、未在卸载时清理，不仅会在组件卸载后 setState，还会互相覆盖状态（先复制再保存时，复制的计时器会把“已存为笔记”提前重置为 idle）。建议 try/catch + `useRef` 保存 timer id 并在 useEffect 清理中 clearTimeout。
- **[medium/bug]** `151` 归属错乱风险：历史列表来自 `listLabArtifacts(tool)`（按 tool 取最近 40 条，跨 scope），且 `labReportScope` 对 `view-timeline` / `devils-advocate` / `book-club` 等工具直接回落到 `'all'`，因此 `result` 可能属于另一本书/章节。此时 `save()` 却用当前 props 的 `bookId`/`chapterId` 落库，会把别处的报告写成当前章节的笔记，属于本地数据错误归属。建议以 `storedRequest`/artifact meta 中的 bookId、chapterId 为准，或在归属与当前 scope 不一致时提示用户确认。
- **[low/maintainability]** `89` 魔法数字：18_000 / 6_000 是成本估算的关键业务参数，却以字面量内联在 JSX 逻辑里，没有说明来源（不同 tool、长短章节差异很大，podcast/cross-book-synthesis 的输入可能远超 1.8 万 token）。建议提取为具名常量并按 tool 区分，加注释说明估算依据，便于统一校准。
- **[low/style]** `181` 渲染内使用多层嵌套三元（此处三层），可读性差且判定口径不统一：`ready` 用 `chapterId.trim().length > 0`，而提示里用 `!chapterId`，纯空白 chapterId 时按钮状态与提示会不一致。建议提取为组件内函数（`runHint()`）用 if 早返回，并统一 `trim()`。
- **[low/maintainability]** `217` 对 `createdAt` 做 `slice(5, 16).replace('T', ' ')` 强依赖 ISO 字符串格式与定长位置，一旦字段缺失或格式变化就会显示成空白/残缺文本。建议用集中格式化函数（可结合 i18n locale）处理，`slice(0, 24)` 截断标签同理宜提取为常量。

### `src/components/LabView.tsx`（8 条）

- **[high/bug]** `31` **Bug（高）：`visited` 初始值未包含 `initialToolId`，会导致工具内容区完全空白。**

`.lab-tool-pane { display: none }`，只有带 `is-active`（即 `id === toolId`）的 pane 才显示。但 `toolId` 初始化为 `initialToolId`，而 `visited` 永远硬编码为 `['library-research']`。而 `src/App.tsx:934` 会以 `setLabTool('weekly-review')` 进入 Lab，且 `src/App.tsx:1288` 用 `key={labTool}` 强制重挂载 LabView —— 此时 `toolId === 'weekly-review'`，`visited` 里只有 `library-research`，`[...visited].map` 生成的所有 pane 都不满足 `id === toolId`，页面只渲染出一个不可见的 pane，用户看到的是空白工作区（标题栏却显示“每周复盘”）。

建议初始就把当前工具放进 visited，并加一层兜底同步：
```tsx
const [visited, setVisited] = useState<Set<LabToolId>>(() => new Set<LabToolId>([initialToolId ?? 'library-research']))

useEffect(() => {
  setVisited((current) => (current.has(toolId) ? current : new Set(current).add(toolId)))
}, [toolId])
```
- **[medium/bug]** `27` **Bug（中）：`bookId` 只在首次挂载时从 props 派生，之后不再跟随 `books` 变化。**

如果 LabView 挂载时 `books` 仍为空（首次进入 / 数据尚在加载），或用户在 Lab 页面里导入/删除了当前选中的书，`bookId` 会长期停留在 `''` 或一个已不存在的 id 上，导致：单书工具的 Select 显示为空、`useEffect` 直接 `setChapters([])` 返回、章节选择与报告/出题全部不可用，且界面无任何提示。

建议加一个同步 effect（仅做失效校正，不覆盖用户主动选择）：
```tsx
useEffect(() => {
  if (bookId && books.some((b) => b.id === bookId)) return
  const next = books.find((b) => b.chapterCount > 0)?.id ?? books[0]?.id ?? ''
  if (next !== bookId) setBookId(next)
}, [books, bookId])
```
- **[medium/bug]** `46` **Bug（中）：切换 `bookId` 后异步加载期间仍保留上一本书的 `chapters`/`chapterId`。**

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
- **[medium/maintainability]** `218` **代码质量：四层嵌套三元 + 含不可达分支，可读性与正确性都受影响。**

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
- **[medium/maintainability]** `257` **变量遮蔽（易引入 Bug）：内层箭头函数参数 `item` 遮蔽了外层表示工具的 `item`。**

外层 `const item = labTool(id) ?? tool` 是 `LabTool`，这里 `chapters.find((item) => item.id === chapterId)` 的 `item` 却是 `ChapterMeta`。当前逻辑恰好正确，但后续任何人在这两行之间引用 `item`（例如想传 `item.id` 作为工具 id）都会拿到章节对象，产生静默错误。请重命名为 `chapter`。另外本处 `<LabQuiz>` 各行的缩进与周围 JSX 层级不一致（少缩进 2 空格），建议一并整理。
```tsx
chapterTitle={chapters.find((chapter) => chapter.id === chapterId)?.title ?? ''}
```
- **[low/maintainability]** `76` **代码质量：与 `sourceLabel` 同样的嵌套三元写法，且包含业务默认文案。**

`sourceHint` 用三层三元混合了“多书提示 / 单书标题 / 无书提示”。建议改为早返回的小函数或与 `needsChapter` 一样拆成独立渲染分支，避免出现 `tool.books === 'multi' ? (bookIds.length > 0 ? … : …) : …` 这种嵌套判断；同时“未选书时使用全库”等文案宜集中管理，便于 i18n 校对。
- **[low/other]** `90` **可访问性/状态同步：工具切换只靠 class 表达选中态，没有无障碍语义。**

同一组件的收起按钮使用了 `aria-pressed`，但工具按钮仅有 `className="is-active"`，屏幕阅读器无法感知当前选中的工具；且左侧是“tab”语义、右侧 pane 是 `display:none` 的面板，建议补上 `aria-current="true"`（或 `role="tab"` + `aria-selected`，配合 pane 的 `role="tabpanel"`）。同时 `setVisited` 与 `setToolId` 的联动逻辑（含 `author-roundtable` 自动选书的特例）建议抽成 `activateTool(item)` 函数，配合上面 visited 初始化修复统一维护。
- **[low/bug]** `244` **潜在归属错误：多书报告的保存目标回退到了未选中的书。**

对 `cross-book-synthesis` / `reading-path` 这类 `books: 'multi'` 工具，用户实际选择的是 `bookIds`；当子组件没有回传 `targetBookId` 时，这里会回退到 `bookId`（单书 Select 的选中项）甚至 `books[0]`，可能把跨书综述写进一本与本次生成完全无关的书的笔记里，用户难以找回。

建议优先回退到本次真正选择的书：`targetBookId || bookId || bookIds[0] || books[0]?.id || ''`。另外 `useNoteActions.saveLabReport` 内部已做 `targetBookId || book?.id || books[0]?.id` 兜底并会抛出“还没有导入书”的错误，这里的 `|| ''` 属于重复兜底逻辑，建议统一由一处负责，避免两处默认值不一致。

### `src/components/Library.tsx`（10 条）

- **[medium/performance]** `110` `getReadingSummary()` 在渲染函数体内直接调用，不是纯读取：它内部会 `load()`（localStorage 解析）、遍历 RECENT_DAYS、`Object.entries` 全量 reduce 求月时长、再算 streak 并对所有书籍明细排序。而这里只用到 `todaySeconds`/`weekSeconds`/`currentStreak` 三个字段。由于 `query` 是本组件的 state，用户在搜索框每敲一个字符都会触发一次全量统计计算，属于明显的渲染期浪费。建议 `useMemo` 缓存（或改为订阅阅读统计变化事件），并只取需要的字段。
- **[medium/performance]** `126` `listReadingPlans()` 的结果只依赖 `planVersion`，把 `books` 放进依赖数组后，父组件每次刷新书架（传入新的 `books` 数组引用，例如搜索/排序/导入进度更新）都会重新发起一次 IPC 请求，属于多余的跨进程调用；在书多、刷新频繁时会放大 IPC 压力并造成 `plans` 状态被反复替换。建议依赖改为 `[planVersion]`（如需与书籍增删同步，用一个明确的版本号而不是整个 `books`）。
- **[medium/performance]** `274` `books.reduce(...)` 与 `books.length` 在渲染 JSX 里被重复计算（`noteCount` 的 reduce 甚至在一行内算了两次），且下面每个状态 chip 又各自 `books.filter(...).length` 遍历一遍列表；书多时每次渲染就是十几遍全量遍历。建议放进一个 `useMemo`（依赖 `books`）统一算出 `totalChars`/`noteCount`/各状态计数，也便于“全部”与分状态计数保持一致。
- **[medium/bug]** `389` `article[role="button"]` 内部又嵌套了 `Select`（渲染为 `<select>`）和 4 个 `<button>`：ARIA 中 button 是叶子角色，不允许包含可交互子元素，屏幕阅读器通常只会朗读外层按钮、内部操作项变得不可发现；同时内部控件获得焦点时按下空格/回车仍可能触发外层卡片的默认行为（这里只做了 `keydown` 冒泡拦截，`click` 由子按钮各自 `stopPropagation`，一旦后续新增未 stopPropagation 的交互元素就会出现“点改名却打开书”的回归）。建议把卡片根节点改为普通容器（或只让标题/封面是可聚焦的链接按钮），把“打开书籍”做成内部一个显式的按钮/链接。
- **[low/bug]** `64` 在没有 `IntersectionObserver` 的降级分支里直接 `load()` 后 `return`（无 cleanup），`cancelled` 永远不会被置为 true；若组件在这期间卸载（切页/筛选掉该书），Promise 回调仍会 `setSrc`，形成卸载后 setState 的泄漏隐患。建议 `return () => { cancelled = true }`。
- **[low/bug]** `128` `today` 是在 `useMemo` 内部取的当前日期，依赖只有 `[books, plans]`。应用（Electron 常驻）跨过午夜后，若 `books`/`plans` 没有变化，这里仍会按昨天的 dateKey 计算，展示的“今日阅读计划”会变成过期的一天（并且 `find(item => item.date === today)` 永远命中不到）。建议把“今天”做成随时间刷新的 state（如挂载时 + 每天定时器更新），或在其他必然重渲染处显式重算。
- **[low/maintainability]** `155` 兜底 `?? day.chapterIds[0]!` 永远不会执行：上面 `remaining` 来自 `day.chapterIds.filter((id) => !done.has(id))`，而 `day` 的筛选条件已经保证存在未完成章节，`remaining[0]` 必然存在。这里的 `!` 非空断言掩盖了一个不可能的分支，建议简化为 `remaining[0]` 并把类型收窄（或写成显式判空后 `continue`），避免用断言绕过类型检查。
- **[low/bug]** `324` 筛选 chip 只覆盖 `inbox/reading/finished`，但 `BookShelfStatus` 还包含 `'archived'`（卡片内的状态下拉可以选中“已归档”）。结果是归档书只能靠“全部”翻找，而“全部”计数用的是 `books.length`（含归档），各状态计数之和与总数不一致，用户会以为书丢了。建议补一个 `['archived', t('已归档')]` chip，或在计数处显式排除归档书。
- **[low/bug]** `371` 展示的节数用的是剩余章节 `item.chapterIds.length`，而预计时长用的是整天的 `item.chars`（含已完成章节）。用户读到当天后半部分时，会看到“2 节 · 约 40 分钟”这种自相矛盾的估算。建议按剩余章节对应的字数折算，或在文案上明确是“当天总量”。
- **[low/maintainability]** `432` 两处小问题：1) `bookGenreLabel()` 内部已经调用过 `t()`（见 src/lib/genres.ts），这里再套一层 `t()` 属于重复翻译，且依赖了“模块加载时 locale 恰好为中文”才成立——若模块以 en 初始化，标签已是英文，外层 `t(英文)` 会落到词典外而永远显示英文，切换语言后失效；建议只调用一次。2) 删除提示里的“30 天”是回收站保留策略的业务数字硬编码，一旦主进程侧保留期调整，这里就会误导用户（且该文案是数据丢失相关），建议由配置常量生成。另外 `void confirmDialog(...).then(...)` 没有 `.catch`，异常会变成未处理的 Promise rejection 且不给用户任何反馈，建议补 `.catch` 并走 `AppNotice` 提示。

### `src/components/ListenPanel.tsx`（10 条）

- **[high/bug]** `350` **功能性缺陷：macOS 系统语音的播放入口被误封。** 组件里 `configured = qwenConfigured || systemAvailable`，播放按钮仅在 `!configured` 时禁用，`synthesizeSegment()` 也显式支持 `ttsStatus.system.available` 兜底，引擎栏还承诺“使用 macOS 内置语音，完全在本机合成”。但 `toggle()` 这里只放行 `qwen.configured`，导致用户只有系统语音可用时点“播放”直接报“千问 TTS 还没有配置”，整条系统语音链路不可用。建议改为 `if (!configured)`，并让文案按实际可用引擎区分；`generateFullAudio()` 若确实只支持千问，也应保留但注释说明原因。
- **[medium/bug]** `69` **渲染层状态未随内容切换重置。** `initialResume` 只用于首帧 `useState`，之后 `text`/`scope` 变化不会重置 `index`（也不会重置 `playing`/`paused`/`notice`）。而 App.tsx 中 ListenPanel 无 key 且 `{listen ? <ListenPanel/> : null}` 常驻挂载（App.tsx:1042 在面板打开状态下也会 `setListen({title: chapter.title, text: chapter.text, ...})` 切换章节），此时若新章节分段数变少，`index` 会越界：footer/迷你条显示 `5/3` 且当前句为空，播放 effect 直接 `setPlaying(false)`；scope 变了还会读到旧章节的进度。建议在 `[scope, text]` 变化时重置 `index = readResumeIndex(scope, segments.length)` 并停止播放，或在渲染/播放前对 `index` 做 clamp。
- **[medium/maintainability]** `87` **硬编码 / 常量漂移风险。** 默认音色 ID 在本文件出现 4 次（此处 state 初值 + `aName`/`bName` 兜底），`'qwen-audio-3.1-tts-flash'` 与 `'reading-notes-tts-prefetch'` 也直接写在组件里，而同一份默认值在 `electron/settings.ts:61` 已定义，未来改模型或音色时很容易只改一处。建议集中导出常量（如 `DEFAULT_TTS_MODEL`、`DEFAULT_VOICE_A/B`、`TTS_PREFETCH_STORAGE_KEY`），localStorage key 也统一加前缀常量，与 `RESUME_PREFIX` 保持同一管理方式。
- **[medium/bug]** `263` **死代码 / 兜底逻辑失效。** 第一行 guard 已经在 `player.paused` 时 `return`，因此后面这个 `if (player.paused && !userPausedRef.current)` 分支永远不会进入（恒为 false），“音频被系统挂起后自动续播 / 超时提示”的设计意图完全落空，`userPausedRef` 在此处也失去作用。建议把 paused 判断从 guard 中剥离，例如：`if (cancelled || advanced) return`，再单独处理 `if (player.paused) { if (!userPausedRef.current && Date.now() - lastProgressAt > 2000) { ... } return }`。
- **[medium/bug]** `304` **错误归因不准确。** 这个 catch 同时覆盖了 `synthesizeSegment()`（真正的合成失败）与 `await player.play()`（自动播放策略、解码失败、媒体管线被系统打断等），但一律提示“千问 TTS 不可用”，会把播放侧问题误导成配置问题；仅有系统语音的用户还会看到与自身无关的“千问”文案。建议给 `player.play()` 单独 try/catch，复用已有的“音频播放失败/被系统暂停”文案，并把引擎名参数化（千问 / 系统语音）。
- **[medium/performance]** `434` **长章节内存驻留风险。** 导出成功后，整章 WAV base64 与 MP3 base64 同时常驻组件 state（base64 比原始二进制大约 1.33×），叠加 `parts` 中每段的 base64 和 `audioCache` 里每句的 Blob URL（只在卸载时统一 revoke），几百段的整章导出很容易瞬时占用数百 MB。建议：combine 完成后立即释放 `parts`；保存成功后清掉对应 base64（或改为按需生成，保存时才请求）；`audioCache` 增加上限（仅保留当前句前后 N 句，淘汰时同步 `URL.revokeObjectURL`）。
- **[low/documentation]** `67` **静默截断且魔法数字未命名。** `text.slice(0, 50_000)` 会把超长章节的后半部分直接丢弃，用户既看不到“本章只朗读前 5 万字”的提示，也会在整章导出时以为漏读是服务问题（同时涉及计费口径，属于成本可见性问题）。建议把上限提为具名常量（如 `MAX_LISTEN_CHARS`），并在 `text.length > MAX_LISTEN_CHARS` 时 `setNotice`/在引擎栏明确提示截断范围。
- **[low/maintainability]** `301` **重复代码。** 这段 IPC 错误消息清洗正则在播放 effect 的 catch 与 `generateFullAudio()` 的 catch 中逐字重复；`saveFullAudio()` 与 `saveFullAudioMp3()` 也几乎完全相同。建议抽模块级 `unwrapIpcError(err: unknown): string`（可随 `tests/` 补单测，避免前缀变化时两处不同步），并把保存函数合并为 `saveFullAudio(kind: 'wav' | 'mp3')`。
- **[low/performance]** `415` **导出耗时与取消响应。** 这里对每段串行等待 `bridge.synthesizeTts`，数百段时耗时线性叠加；在保持段序与取消语义的前提下可用有限并发（如 3~4 路一批，结果按 `segmentIndex` 落位）明显缩短导出时间。另外 `cancelFullAudio()` 只置标志位，取消发生在长请求 in-flight 时用户仍要等当前段返回，且取消后没有任何“已取消”反馈（catch 里被静默吞掉），建议补一条 notice 并考虑给 IPC 调用加超时。
- **[low/style]** `653` **规范问题：嵌套三元表达式。** 这里 4 层嵌套三元可读性差，且同文件另有按钮文案 `audioLoading ? … : !playing ? … : paused ? …` 与 `model` 的三元链。项目规范要求避免嵌套三元，建议抽成模块级纯函数（如 `engineHint(qwenConfigured, systemAvailable, demo)`、`playButtonLabel(...)`）内部用 if/else 返回。

### `src/components/ManualView.tsx`（5 条）

- **[medium/bug]** `22` **章节搜索区分大小写/全半角，与 placeholder 提示的用法冲突**

`heading.includes(query.trim())` 是大小写敏感的精确子串匹配，而 placeholder 明确写着 “例如：API Key”。用户输入 `api key`、`Api Key` 就会得到 “没有匹配的章节”，在英文界面（`useLocale` 已接入）下尤其容易踩到。此外目录文本是中英文混排，输入半角/全角括号（如 “4.4 逐家说明” 里的 “（可选）”）也会漏匹配。

建议归一化后再比较，并顺手避免两次 `query.trim()`：

```tsx
const keyword = query.trim().toLowerCase()
const visible = useMemo(
  () => (keyword ? headings.filter((h) => h.toLowerCase().includes(keyword)) : headings),
  [headings, keyword],
)
```
- **[medium/bug]** `27` **jump 依赖渲染后的 textContent 精确相等，匹配失败时静默无反馈**

`tocFrom` 取的是 Markdown 原文（含 `**加粗**`、`` `反引号` `` 等行内标记），而 `node.textContent` 是 ReactMarkdown 渲染后的纯文本，两者一旦标题里出现行内标记就永远不相等；另外多个空格、不可断空格等差异也会导致匹配失败。当前失败时直接走完循环返回，用户点击目录按钮后“页面毫无反应”，且没有任何提示，属于难排查的静默失效。

建议：
1. 比较前做归一化（`replace(/[*`\s]+/g, '')` 或统一 `\s+` → 单空格）；
2. 更稳妥的做法是让 `Markdown` 为 `h2` 生成 `id`（slugs），目录用 `getElementById` 定位，避免文本匹配；
3. 找不到目标节点时给出可见反馈（例如禁用当前过滤态下的按钮，或降级为滚动到内容区顶部）。
- **[medium/bug]** `60` **目录序号在搜索/过滤后会与正文真实章节号不一致（逻辑缺陷）**

这里的编号取自过滤后列表的 `index + 1`，而不是标题自身的编号。手册的 `##` 标题本身带编号（`## 1. 先看这里` … `## 17. 反馈与诊断`），而显示时又用 `heading.replace(/^\d+\.\s*/, '')` 把原始编号去掉了。结果是：用户在搜索框输入 “API Key” 时，目录只显示 “4. 接入模型与申请 API Key” 这一条，却渲染成 “01”，与正文的 “4.” 对不上，用户按目录去找章节会找不到。

建议优先解析标题自带的编号，仅在无编号时回退到列表索引：

```tsx
const number = heading.match(/^(\d+)\./)?.[1] ?? String(index + 1)
<span>{number.padStart(2, '0')}</span>
{heading.replace(/^\d+\.\s*/, '')}
```
- **[low/maintainability]** `21` **useMemo 依赖数组缺失 `manual`，违反 Hooks 依赖规则**

`tocFrom(manual)` 在渲染中读取了 `manual`，但依赖数组写成 `[]`。目前 `manual` 是 `?raw` 静态导入，值不会变化所以看不出问题，但只要后续把手册改成按 locale 选取（`useLocale()` 已经在订阅语言切换，中英双份手册是很自然的演进）或改为异步加载，这里就会拿到过期的目录列表，且 React Compiler / eslint-plugin-react-hooks 会持续报警。建议直接写成 `[manual]`（语义等价、成本可忽略）。
- **[low/maintainability]** `49` **版本号与日期硬编码，会与真实发布版本脱节**

`v1.0 · 2026-11` 是手写的业务数据，发版时极易忘记同步（package.json / 构建产物已有版本来源），并且这段文本没有走 `t()`，在英文界面下也不会被翻译（`i18n.t` 未命中会回退中文，所以至少应包一层 `t()` 以便补词条）。建议改为构建期注入：

```tsx
<span className="manual-version">{`v${__APP_VERSION__} · ${__BUILD_DATE__}`}</span>
```

或在 `t('手册版本 {version} · {date}')` 之类的模板里带参数，避免在组件里写死业务数字。

### `src/components/MarginNoteDialog.tsx`（4 条）

- **[medium/bug]** `25` 依赖变化时只重置了 `loading`/`error`，没有重置 `result`/`saved`/`copied`，会导致状态串台：
1. 用户在弹窗内切换 `quote` 或 `chapter.id` 时，上一段的批注 Markdown 会继续渲染在“正在读上下文…”下面，用户看到的与当前引用不一致；此时点“存为笔记”会把**旧引用对应的批注**保存为**新引用**的笔记（数据错位）。
2. 若上一段已经保存过（`saved === true`），新批注返回后“存为笔记”按钮仍然是禁用状态，用户无法保存新批注；`copied` 同理会残留“已复制”。

同目录的 `LabReport.tsx`、`FeynmanPanel.tsx`、`LabPdfPage.tsx` 都是在 effect 起始处统一重置结果态，建议保持一致。
- **[medium/performance]** `39` 这里是 `marginNote` 的 AI 请求，但无论是关闭弹窗（卸载）还是依赖变化重新请求，都没有中止主进程侧的任务。`electron/ipc.ts` 的 `beginLabSignal` 使用全局唯一的 `activeLab` AbortController，因此：
- 关闭弹窗后模型请求仍会跑完，继续消耗 token（与“AI provider 成本限制”的优先级冲突）；
- 残留请求会占住 `activeLab` 槽位，用户随后在工作台发起其他任务时会把它 abort 掉（`notifyPreviousTaskCancelled`），出现来源不明的“已取消”提示。

同目录的 `LabReport.tsx`/`LabQuiz.tsx`/`LabPdfPage.tsx` 都会在 loading 态提供 `onClick={() => void bridge.cancelLab()}` 的取消入口。建议在 cleanup 中仅当请求仍在飞行时调用 `bridge.cancelLab()`，并在“正在读上下文…”旁提供显式取消按钮。
- **[medium/bug]** `93` `bridge.copyText()` 走的是 `ipcRenderer.invoke`，主进程侧失败会 reject。这里只有 `.then` 没有 `.catch`：
- 复制失败时用户看不到任何反馈（按钮仍显示“复制全文”），并且产生 unhandled rejection；
- 另外 `window.setTimeout` 的句柄没有被保存，弹窗在 1.6s 内关闭后定时器仍会触发 `setCopied(false)`，属于卸载后 setState 的泄漏（与项目里其他组件在 cleanup 中 `clearTimeout` 的写法不一致）。

建议改成 `async/await` + `try/catch`，并用 ref 记录定时器、在卸载时清理。
- **[low/style]** `106` 按钮文案使用了嵌套三元（`saved ? … : saving ? … : …`），不符合本项目“不允许嵌套三元”的约定，可读性也差。建议抽成一个局部函数/变量。

### `src/components/Markdown.tsx`（8 条）

- **[high/bug]** `72` `decodeURIComponent` 对用户可控文本会抛 `URIError`（如笔记里出现 `[x](#wiki:%zz)`、`[x](#100%)` 这类非法百分号转义，或导入的网页正文里带的锚点链接）。这里没有 `urlTransform` 兜底，react-markdown 也不会规范化 href，一旦抛出就是在 render 阶段崩溃，而项目只有 app 级 `ErrorBoundary`（src/main.tsx），结果是整篇笔记/编辑视图被替换成错误页，用户未保存的编辑内容可能丢失。建议统一走一个「安全解码」helper：解码失败时原样返回字符串。同时这里 `'#wiki:'` 字面量与其长度切片重复出现，建议提取为 `const WIKI_LINK_PREFIX = '#wiki:'` 常量，避免两处不一致。
- **[high/bug]** `86` 同上：`decodeURIComponent(href.slice(1))` 同样可能被非法转义（`#%zz`）炸出 `URIError` 导致整篇渲染崩溃，需要 try/catch 兜底；另外当 `getElementById` 找不到目标时（当前实现必然找不到，见下一条）应给出反馈而不是静默失败。
- **[medium/bug]** `12` `preprocess` 在 Markdown 解析之前对整篇原文做正则替换，会同时命中围栏代码块、行内代码和已有链接里的 `[[...]]`。而本项目正文大量来自网页/微信读书/Readwise/Kindle 剪藏，代码示例里出现 `[[ ]]`（Rust/PHP/模板语法等）很常见，届时用户看到的代码会被悄悄改写成 `[title](#wiki:%5Btitle%5D)` 这样的链接文本，属于内容失真。仓库里已有 `src/lib/mermaid-fence.ts` 做过「按围栏跳过」的处理，建议复用同样的思路（先切出代码区，只在非代码区做替换）。另外该正则也不支持 Obsidian 的 `[[标题|别名]]` 语法，别名会被当成标题传回 `onWikiLink`。
- **[medium/security]** `61` SVG 直接注入 DOM，虽然 `renderMermaidSvg` 侧设置了 `securityLevel: 'strict'` + `htmlLabels: false`，但这里的输入来自用户笔记与外部导入内容，防御完全依赖第三方库配置（mermaid 历史上有多个 SVG XSS 绕过）。在 Electron 渲染层，XSS 可直接调用 `window.bridge` 暴露的本地能力（写文件、发起 AI 调用产生费用），建议做纵深防御：注入前用 DOMPurify（或白名单解析）清洗 SVG，并在注释中标明依赖 strict 配置这一前提。
- **[medium/bug]** `80` 该分支实际上是不可达的「空功能」：本组件只配置了 `remarkPlugins={[remarkGfm]}`，没有 `rehype-slug`（全仓库无 rehype 插件、也没有覆写标题组件补 `id`），react-markdown 也不会渲染原始 HTML，因此正文里生成的标题永远不会带 `id`；`document.getElementById(id)` 恒为 `null`，`preventDefault()` 又把浏览器默认的锚点跳转拦掉了，结果是站内目录/页内锚点点击后毫无反应。建议二选一：引入 `rehype-slug`（或在 `components` 里为 h1~h6 生成 slug id），或去掉这个 `preventDefault` 分支。
- **[low/bug]** `24` `mermaidSource` 只处理「children 恰好是单个元素」的情形。react-markdown 把 hast 转成 React 时，若 `<pre>` 的子节点是数组（多余空白文本节点、多子节点等），`isValidElement` 为 false，这里直接返回 `null`，随后 `pre` 分支里 `children.props.className` 也取不到，mermaid 代码块会静默退化成语言类名为空的普通代码块（`CodeBlock` 拿到 `className: ''`，语言标签/高亮都丢失）。建议先把 children 归一化成数组再查找 `code` 元素，使 `mermaidSource` 与下方 `pre` 分支共用同一次查找结果。
- **[low/bug]** `41` 图表只在 `source` 变化时重渲染，但 `renderMermaidSvg` 内部会通过 `currentThemeVariables()` 读取当前 CSS 变量生成 `themeVariables`。本应用主题是通过 `html` 上的 `theme-xxx` class 切换的（public/theme-init.js），切换主题后已渲染的 SVG 仍是旧配色（夜间主题下会是一片浅色块）。建议把当前主题 token 作为依赖（新增 prop 或订阅主题变化）一并放入 effect 依赖数组。
- **[low/maintainability]** `46` `catch` 完全吞掉异常：既包括动态 import 失败（分包加载/离线场景），也包括 mermaid 解析失败。虽然保留代码块是合理回退，但排障时用户与开发都无法知道「为什么没渲染成图」。`renderMermaidSvg` 已经准备了 i18n 文案（t('Mermaid 图表语法无法解析')），建议至少写入渲染层本地日志（与 main.tsx 的错误日志通道一致），或给 `pre` 容器加一个 `data-mermaid-error` 标记便于提示。

### `src/components/MergeBooksDialog.tsx`（5 条）

- **[medium/bug]** `32` 合并目标（`chosen[0]`）由书架列表 `books` 的顺序决定，而不是用户的勾选顺序，但界面文案写的是“并入第一本选中的书”。用户无法预知也无法调整哪本书会成为保留下来的目标书：若目标书在列表里恰好排在后面，用户本想保留的书反而会被移走章节、从书架删除（electron/ipc.ts 中还会 `fs.rm` 掉其目录）。同时默认书名/作者也取自这个“隐式目标”，容易误合并。

建议：用 `string[]`（或保持插入顺序的 `Map`）记录勾选顺序，让“第一本被勾选的书”成为目标；或在列表中显式标注“并入目标”并允许用户指定，保证 UI 语义与文案一致。
- **[medium/bug]** `34` `busy` 期间所有关闭路径（Esc、遮罩 mousedown、关闭按钮、主按钮 disabled）全部被禁用，而 `bridge.mergeBooks` 没有任何超时或取消机制（合并大书时主进程还要先 `autoBackup`、拼接全书文本并写盘，耗时可能很长）。一旦该 IPC 调用挂起或异常缓慢，用户将被彻底卡在对话框里，只能刷新/重启窗口，且此时无法确认合并是否已完成，存在“重复点击导致二次合并”的风险。

建议：为该调用增加超时/AbortController 兜底（与 electron 侧 import 使用 `controller.signal` 的做法保持一致），或允许在 busy 时关闭对话框（结果仍通过 `onMerged` 异步回传并在外部提示），至少提供“取消”入口。
- **[medium/other]** `112` 这是一个不可逆的破坏性操作（其余选中书的章节/笔记被移走、书架条目删除、磁盘目录被 `fs.rm` 递归删除），但当前点击“合并书籍”即立即执行，仅有一行灰色提示文案，缺少二次确认。考虑到项目把“本地数据丢失/损坏”列为最高优先级，建议在渲染层加一道明确确认：例如按钮文案在首次点击后变为“确认合并 N 本书并移除其余 N-1 本”，或要求勾选“我已知晓其余书籍将从书架移除”后才启用按钮。
- **[low/maintainability]** `92` `/ 10000` 是与 `t('万字')` 这个翻译键强耦合的业务魔法数，且这种“字数 → 万字”的展示换算在多个组件中重复出现，一旦某语言译文改成非“万”单位（如 en.json 里已是 “0k characters”）就会静默出现数值与单位不匹配。建议抽成公共格式化函数（如 `lib/format.ts` 的 `formatChars(totalChars)`），集中处理单位与精度，避免各处重复实现。
- **[low/bug]** `101` 这里用 `??` 只在 `chosen[0]` 不存在时回退；当已选中书名恰好为空字符串（导入数据缺标题很常见）时，placeholder 会变成空，说明性文案“默认使用第一本书的书名”永远不显示，用户不知道实际会用哪个标题合并。下方 author 的 placeholder 用的是 `||`，两者写法不一致。建议统一使用 `||`。

### `src/components/NoteCard.tsx`（12 条）

- **[high/bug]** `170` 忙时直接丢弃后续保存请求，会静默丢失用户输入。典型路径：点击“完成”触发 persist(true)（await 在途）→ 用户继续在 textarea 输入 → 防抖定时器到点调用 persist(false) → 因为 busyRef 为 true 直接 return，且没有任何补偿记录；随后上一次保存完成，`setEditing(false)` 关闭编辑器，记录草稿的 useEffect 又因 `editing === false` 把 `latestPatchRef.current` 置空，最后这段输入既没落盘也不会被卸载兜底保存。建议：busy 时设置 pending 标记（如 `pendingRef.current = true`），在当前保存的 finally 里若有 pending 则立即重跑一次 persist，而不是直接丢弃。
- **[high/bug]** `226` 取消新建空笔记时先 onDelete，再让组件卸载，但卸载兜底的 effect（`latestPatchRef` 那段）仍会对这条已删除的笔记发一次 onUpdate，把用户刚刚“取消”的草稿写回；而且该调用用 `.catch(() => undefined)` 吞掉了错误，最终表现为“点了取消内容却回来了/已删除笔记被重新写入”。建议这里（以及非空取消分支）显式 `latestPatchRef.current = null`，再调用 onDelete；同时 `void onDelete(...)` 未处理 rejection，失败时用户以为已删除。
- **[medium/bug]** `14` i18n 失效：`KIND_LABEL` 与下面的 `DIVERGENCE_LABEL` 在模块加载时就调用 `t()`，而 `setLocale()`（SettingsDialog）是运行时切换、不刷新页面。若用户以 en 启动后再切回 zh，这两个表里的值会永久停留在英文，并且渲染处又做了一次 `t(KIND_LABEL[note.kind])` 二次翻译（英文串不是词典 key，命中不了）。建议模块级只存中文源文（`condensed: '读薄稿'`），翻译完全放在渲染期：`t(KIND_LABEL[note.kind])`、`t(DIVERGENCE_LABEL[type])`，这样随 `useLocale()` 的重渲染自动跟随语言。
- **[medium/maintainability]** `49` 同一组颜色值在本文件里硬编码了 4 次（`colorHex`、色点的内联 style、两处取色器数组），且 `colorHex`/`colorLabel` 都用了多级链式三元，违反“不允许嵌套三元”的约定，后续加一个颜色要改 4 处。建议集中成一张表：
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
- **[medium/bug]** `127` 依赖里带了 `note.content`，但这段副作用本意只是“被定位时滚动+高亮”。自动保存回写后 note.content 变化会让 effect 重跑：正在编辑时每隔一次落盘就 smooth scrollIntoView 并把卡片重新 flash，视图跳动打断输入；对空正文的用户笔记还会再次 `beginEdit()`，把 `initialRef` 与 draftTitle/draftTags 重置为 note 的值，丢掉用户此刻尚未保存的标题/标签编辑基线。建议拆成两个 effect：滚动/高亮只依赖 `focusKey`，进入编辑状态用 `[focusKey]` 或 ref 记录“已自动进入过编辑”。
- **[medium/bug]** `200` 卸载/切换章节的兜底写盘绕过了 `busyRef` 串行保护：若此时防抖保存仍在 in-flight，两次 onUpdate 并发提交，后到的旧 patch 会覆盖新内容（乱序写入），本地 SQLite 里就是一次丢字。另外该 effect 无依赖数组，每次渲染都会重跑 `isDirty()`/`currentPatch()`。建议：兜底 flush 也走 `persist` 的串行队列（或在 busy 时等待当前写入完成后再写最后一次 patch），并给记录草稿的 effect 补上 `[editing, draftTitle, draftContent, draftTags, note]` 之类的依赖。
- **[medium/bug]** `218` 防抖依赖里混入了 `note.tags`（数组引用）和 `note.content` 等服务端回显值：只要父组件重渲染导致这些引用变化，定时器就被反复 clear/重建。若上游刷新频率高于 1200ms，自动保存永远排不到触发，用户看到的是“一直在编辑、始终没保存”。建议把依赖收窄为纯草稿（editing/draftTitle/draftContent/draftTags），note.* 的变化用 `useRef` 在 effect 内部读取，避免引用型依赖参与防抖计时。
- **[medium/bug]** `280` 偏移量是发起改写那一刻从 textarea 取的快照，但应用时按当前 `draftContent` 做切片拼接。若 diff 对话框停留期间正文被改动（继续输入、自动保存回写触发重新渲染、或二次改写未取消），start/end 就会错位，把正文拼成一段损坏的文本 —— 这是本地数据损坏类风险。应用前请校验区间仍等于快照：
```ts
if (draftContent.slice(sectionRewrite.start, sectionRewrite.end) !== sectionRewrite.before) {
  setSaveError(t('正文已变动，请重新选择要重写的段落。'))
  setSectionRewrite(null)
  return
}
```
- **[medium/bug]** `451` “取消”编辑时只回滚 title/content/tags，但编辑期间点取色器发出的 `onUpdate(note.id, { color })` 是立即落盘的，不会被撤销，语义不一致；同时这两处 `void onUpdate(...)` 没有 catch，写库失败时会产生 unhandled rejection，界面还显示新颜色，造成“看起来改成功了”的假象（下面头部取色器、`if (confirmed) void onDelete(note.id)` 同样问题）。建议统一 `await`/`.catch` 后走 `setSaveError(...)` 提示，并把颜色变更并入草稿、由 persist 一次提交。
- **[low/bug]** `266` demo 结果与原文相同时直接 `return`，用户点“重写选中”后除了按钮闪一下没有任何反馈，容易误判为功能坏了。建议给出提示，例如 `setSaveError(t('演示内容未产生有效改写。'))`（或用专门的 info 态），再返回。
- **[low/maintainability]** `313` 色点的 background 把 `colorHex` 的逻辑整段复制了一遍（四重嵌套三元 + 重复硬编码），而此处 `note.color` 已被前面的条件判断为非空，直接复用工具函数即可。
- **[low/style]** `539` 这里嵌了三元套了三元（三层），可读性差且违反评审约定；也和新加的 `useLocale()` 语言切换逻辑纠缠在一起。建议抽成渲染期的纯函数并直接返回中文源文供 `t()` 使用：
```ts
function verifyLabel(): string {
  if (demo) return t('演示样例')
  if (note.quoteVerified) return t('已核对')
  return note.kind === 'point' || note.kind === 'claim' ? t('位置/概述') : t('未核对')
}
```
JSX 里写成 `{verifyLabel()}`（同样地，`computedTitle()` 里的双层三元也建议改写为 if/else 提前返回）。

### `src/components/NoteTrashDialog.tsx`（6 条）

- **[medium/bug]** `151` 加载态没有屏蔽旧列表：组件在 open=false 时只是 `return null`，`notes` 状态并不会被清空。因此第二次打开对话框时，useEffect 已把 `loading` 置为 true（骨架屏已显示），但上一次会话遗留的 `notes` 仍然满足 `notes.length > 0`，于是骨架屏和旧列表同时渲染，并且每一行的“恢复/彻底删除”按钮以及底部“清空回收站”按钮都可点击（此时 `busy` 为 null）。用户可能在列表尚未刷新完成时对已不存在/状态已变的条目发起操作。建议在 loading 期间只展示骨架屏。
- **[low/bug]** `16` 在模块顶层调用 `t()`，把译文固化进了模块常量；渲染时又做了一次 `t(KIND_LABEL[item.kind])`（双重翻译）。后果：若加载时语言为 en，`KIND_LABEL` 存的是英文串，用户会话中切回 zh 后，`t()` 直接原样返回英文串，徽章文案仍是英文（`useLocale()` 触发的重渲染无法修正，因为常量早已求值）。建议 map 里只存中文原文 key，翻译完全交给渲染处的 `t()`。
- **[low/maintainability]** `26` 两点问题：1) 该 helper 与 BookTrashDialog / ChapterTrashDialog 中的实现逐字重复，属于应下沉到 src/lib 的公共逻辑（后续若统一时区/格式会需要三处同改）；2) 硬编码 `'zh-CN'` 区域标签，与 `useLocale()` 支持的 en 语言无关，英文界面下删除时间仍按中文区域格式渲染，且可能与 `document.documentElement.lang` 不一致。建议抽取共享函数并按 `getLocale()` 推导区域。
- **[low/bug]** `79` `busy` 在 `await confirmDialog(...)` 之后才置位，导致确认框打开期间本行按钮、关闭按钮与背景点击全部仍是可交互状态（`disabled={Boolean(busy)}` 此时为 false）。ConfirmHost 用单一 `pending` 状态存放请求，若此时有其它组件也调用 `confirmDialog`（或用户以键盘/脚本再次触发），前一个 Promise 的 `resolve` 会被覆盖且永不 settle，`purge` 的 `await` 永久挂起、`busy`/`setError` 收尾逻辑也不会执行。`empty()` 存在同样问题。建议在等待确认前就占住 busy（取消路径再释放）。
- **[low/documentation]** `135` 保留期“30 天”是与主进程 `NOTE_TRASH_RETENTION_DAYS`（electron/db-notes.ts）重复维护的业务数字，写在 UI 文案字符串里。一旦主进程调整保留期，这里会向用户承诺错误的数据找回窗口（属于数据丢失预期的误导）。建议把该常量放到 shared 层供两端引用，文案用变量插值（或至少加注释指明唯一来源）。
- **[low/bug]** `149` 错误分支的空态判断有歧义：`listTrashedNotes()` 失败时只 `setError(...)`，`notes` 仍是初始空数组，于是同一屏会同时出现 `inline-error` 和“回收站是空的。”，同时“清空回收站”按钮因 `notes.length === 0` 被禁用。对“数据是不是还在”的判断而言这是误导（用户会以为回收站真的被清空了）。建议空态同时排除 error，并在错误时提供重试入口。

### `src/components/NotesLibrary.tsx`（11 条）

- **[medium/bug]** `21` **模块级 `t()` 会把译文固化，并与渲染时的二次 `t()` 冲突（i18n bug）**

`t()` 是以「中文原文」为 key 查英文词典（`EN[source] ?? source`）。`KIND_LABEL` 在模块加载时就调用了 `t()`，意味着它的值取决于 import 时刻的 locale，且之后永远不会重算：
- 若用户持久化的语言是 `en`（`loadLocale()` 返回 en），`KIND_LABEL.condensed` 已经是 `'Condensed draft'`；此时切回中文，`t(KIND_LABEL[note.kind])` 拿英文串去查中文 key 必然 miss，回退后仍显示英文，标签语言「卡死」。
- 反之若首屏是 zh，切到 en 时靠二次 `t()` 侥幸生效，但这属于依赖巧合，不是设计。

正确做法是常量里只存原始中文 key，翻译只发生在渲染期（`useLocale()` 已在组件内订阅，可保证切换语言后重渲染）。

同类问题见下方 `KIND_OPTIONS`。
- **[medium/bug]** `71` 标签列表 effect 的依赖只有 `bookId`，而同页的 audit effect 与列表 effect 都带了 `refreshTick`。回收站恢复/彻底删除笔记后，笔记内容与审计数字会刷新，但标签集合和 `item.count` 仍是旧值：用户能看到已失效的标签筛选项、计数与「全部标签」下的结果不一致。这里应同样响应 `refreshTick`。
- **[medium/bug]** `93` **`refreshTick` 变化（回收站恢复/删除笔记）后 `notes` 会重载，但 `selected` 不会重置**

重置 `selected` 的 effect 依赖只有 `[bookId, kind, tag, query, auditFilter, sort]` 和 `[page]`，不含 `refreshTick`。因此从 `NoteTrashDialog` 触发 `onChanged` 之后，`selected` 里可能残留已经被删除/不再属于当前列表的 note id，造成：
- 「已选 N/12」计数与 `shareSelected()` 里 `notes.filter(...)` 实际得到的条数不一致（按钮可点但 `chosen.length < 2` 直接 return，用户看到点了没反应）；
- `exportMarkdown()` 在 select 模式下把过期 id 传给 `bridge.exportNotesMarkdown({ ids })`，导出了用户当前看不到、甚至已删除的笔记。

建议把 `refreshTick` 加入重置依赖（页码同理视产品预期决定）。
- **[medium/bug]** `159` **在 `setSelected` 的 updater 里触发副作用（违反 updater 必须为纯函数的约束）**

updater 内部调用了 `window.setTimeout(() => setNotice(...), 0)`：
1. React 18 在 StrictMode / 并发渲染下会重放 updater，notice 会被重复触发；
2. 在一个状态更新里嵌套调度另一个 `setState`，属于渲染阶段副作用，语义上依赖当前 `selected` 的分支应放到事件处理函数里；
3. 该 `setTimeout` 没有在卸载时 `clearTimeout`，组件快速卸载后仍会写 state。

`toggleSelected` 只在事件回调中调用，闭包里的 `selected` 就是最新值，直接判断即可。
- **[medium/maintainability]** `163` 魔法数字 `12`（多选上限）在此处出现 3 次（配合下面的 `slice(0, 12)`、按钮文案 `selected.size/12`、提示文案）。一旦后端 `LibraryFilter.ids` 上限或产品规则调整，很容易漏改其中一处导致 UI 与逻辑不一致；文案里的「12」也会与实际限制脱节。建议与 `PAGE_SIZE` 一起提为常量，并在文案中插值。
- **[medium/bug]** `318` `KIND_OPTIONS` 同样是模块级求值，渲染处 `KIND_OPTIONS.map((option) => ({ ... label: t(option.label) }))` 又对已经翻译过的字符串再翻译一次（`t(t('全部类型'))`）。当首屏语言为 en 时 `option.label` 已是英文，`t('All types')` 查不到中文 key 会回退，导致切语言后选项文本无法回退成中文；同时 `value: ''` 的 label 语义也丢失了。建议这里只存中文原文，翻译在渲染时做一次即可。
- **[low/performance]** `91` 与下面的笔记列表请求不同（那里有 180ms debounce），audit 聚合请求会在每次按键时立刻发起一次全量统计查询。搜索是「标题或内容」全文筛选，聚合成本不低，连续输入会放大主进程/SQLite 压力。建议抽出同一个 debounce（或 `useDeferredValue(query)`），让 audit 与列表请求共享延迟。
- **[low/maintainability]** `169` `selectAllVisible` 只取当前页前 12 条，但按钮文案是「全选本页」（`PAGE_SIZE` 为 30），语义与行为不一致，用户会以为整页都被选中；提示文案同样把 12 硬编码。建议按 `MAX_SELECT` 计算并在文案里插值，或把按钮文案改为「选择本页前 N 条」。
- **[low/bug]** `192` `notice` / `error` 只做「设置」，没有任何清除时机：筛选变化、翻页、进入/退出多选后，旧的「已导出 … /path」「没有可导出的笔记」或导出异常信息会长期停留在界面上，`role="alert"` 还会持续被读屏播报，用户误以为当前操作又失败了。另外这里用 `setError` 承载「先选择要导出的笔记」这种校验提示，与文件内其它校验提示（`toggleSelected` 用 `setNotice`）语义不一致，样式与 ARIA 角色也会误导。建议：1）在筛选/翻页 effect 中 `setNotice(null)`，或给 notice 加自动消失；2）校验类提示统一走 `setNotice`。
- **[low/maintainability]** `200` `{ bookId: bookId || null, kind: kind || null, tag, query: query.trim() || undefined }` 这套筛选构造在 tags/audit/列表/导出 4 处重复（其中 3 处还要再加 `audit`/`sort`）。一旦新增筛选维度（如 `LibraryFilter.untagged`）极易漏改，造成「列表已筛选但审计数字未筛选」这类数据不一致。建议抽成 `const filter = useMemo(() => ({ ... }), [bookId, kind, tag, query, auditFilter])` 后复用。
- **[low/style]** `424` **嵌套三元表达式**：`loading && notes.length === 0 ? … : notes.length === 0 ? … : (<>…</>)`，且 `else` 分支里还内嵌了分页块的三元，可读性与可维护性差（项目规范也禁止嵌套三元）。建议提前算出状态并分支返回/抽取局部变量，例如 `const showSkeleton = loading && notes.length === 0`、`const showEmpty = !loading && notes.length === 0`，或用早返回的小渲染函数替代。

### `src/components/NotesPanel.tsx`（13 条）

- **[high/bug]** `376` **异步函数缺少错误处理：`void addNote()` 会产生未捕获 rejection**

`onCreate` 返回 Promise（写 SQLite），这里既不 try/catch，也不校验返回值。两处调用点都是 `void addNote()`，一旦持久化失败（磁盘满、库锁、IPC 异常），异常会变成 unhandled rejection：用户点了“自己写一条/添加笔记”后界面无任何反应，也没有错误提示，属于编辑器里最容易造成“用户以为已创建”的静默丢失路径。对照本文件 `copyDraft`/`exportDraft`/`compareWithModel` 均有 try/catch + 可见错误，此处应对齐。
- **[medium/bug]** `53` **模块级 `t()` 冻结语言 + 二次翻译（bug）**

两个问题叠加：
1. `STAGE_LABEL` 在模块 import 时就执行 `t('读薄')`，语言被永久冻结在加载那一刻。若启动时是 en、运行中切回 zh，这里拿到的仍是英文。
2. `degradedSummary` 又对已翻译结果做一次 `t(STAGE_LABEL[step.stage])`，第二次查表的 key 变成了英文串（如 `"Condense"`），在 en 词典里必然 miss，属于双重翻译的隐式契约；一旦某条英文译文恰好等于另一个中文 key，还会串义。

正确写法是常量表只存中文源文，渲染时调用一次 `t()`。
- **[medium/bug]** `177` **i18n 失效：`NotesPanelImpl` 未订阅 locale（bug）**

本组件通过 `memo` 导出，但函数体内没有任何 `useLocale()` 调用（文件里只有 `StreamingCard` 调了）。`t()` 依赖模块级 `locale` 变量，语言切换时只有订阅了 `useSyncExternalStore` 的组件才会重渲染；由于 `memo` 会拦截 props 未变的父级重渲染，用户在设置里切换 zh/en 后，本面板内所有 `t(...)` 文案（Tab 名、按钮、报告文案等）会一直停留在旧语言，直到恰好有 props 变化才刷新。项目内其余 30+ 个面板都在实现函数首行调用 `useLocale()`，此处属遗漏。

建议在组件首行加上 `useLocale()`。
- **[medium/bug]** `228` **批量配色：无法中断、部分失败后状态误导**

1. 该循环跨越多次 await，但没有任何“作用域令牌”。期间用户切换章节（`useEffect` 会清 `colorStatus`，但不清 `colorBusy`/`colorProgress`）或组件卸载，循环仍会继续 `onUpdate` 旧章节笔记，并把 `配色中 x/y` 进度显示到新章节上；卸载后还在 setState。
2. 任一笔记 `onUpdate` 失败会整批中断，此时前面已写入颜色、当前 chunk 未计入 `done`，但 UI 只显示“配色失败”，用户不知道实际已改了多少、也无法只重试剩余部分。

建议：用 `useRef` 保存递增的 runId（或 AbortSignal），在章节变化/卸载时使旧的 run 失效并在每轮循环开头检查；失败时逐条 catch 累计 `failed` 并在状态里报告 `done/failed`。
- **[medium/bug]** `272` **章节切换时视图态重置不完整，易被误认为“笔记丢失”**

切章只重置了 4 项，遗漏了 `colorFilter`、`verifyOnly`、`panelTab`、`includeCards`、`colorBusy`/`colorProgress`、`compareDiff`/`compareOpen`。典型后果：在 A 章开了“只看待核对”或选中了某个颜色筛选后切到 B 章，“核心观点/摘要/问题/我的笔记”会全部被过滤成空列表，而 `colorStatus` 又被清空、界面上没有任何生效中的筛选提示（颜色按钮的 active 态在 cards tab 才可见，draft/audit tab 看不到），用户极易判定为“这一章笔记被清空了”。此外 `compareDiff` 残留会让旧的模型对比弹窗挂在新章节上。

建议在同一 effect 里一并重置这些筛选/弹窗态（`colorBusy`/`colorProgress` 也应重置，配合上一个问题的 runId 取消）。
- **[medium/bug]** `296` **卸载后 setState 的悬挂定时器（重复代码 + 竞态）**

`window.setTimeout` 的句柄没有保存，卸载/切章节时不会 clear：
- 组件卸载后仍会执行 `setExportState`；
- 1.8s 内连续点击“复制全文/导出 .md”会产生两个定时器，先前的那个会提前把新一次的成功态重置为 idle，提示闪烁；
- 同样的 `setTimeout(..., 1800)` 在 `exportDraft` 里重复一遍。

建议抽出常量 `EXPORT_FLASH_MS` 与 `flashExportState(state)` 辅助函数，用 ref 记录句柄并在 `useEffect` 清理中 `clearTimeout`。
- **[medium/bug]** `585` **恒真的模板字符串：三元两个分支都是空串（dead code / 交互 bug）**

``{sentenceCheck ? '' : ''}`` 无论状态如何都产出空字符串，等价于 `"text-button"`。这说明原本想加的是“已激活”态 class（对照同文件其他开关按钮的 `is-active` / `active` 写法），结果漏写，导致“逐句核对”打开后按钮没有任何视觉选中反馈，用户无法判断当前模式。

同时 `aria-pressed` 已设置，说明这是可访问性态与视觉态不一致，应补上激活样式。
- **[low/bug]** `65` **`step.message` 被丢弃 / 二次 t() 的落点**

承接上一条：这里应改为对中文源文只翻译一次，即 `const label = t(STAGE_LABEL[step.stage] ?? step.stage)` 拆成 `STAGE_LABEL` 存中文、此处 `t(中文)`。另外 `DegradedStep` 已带 `message` 字段，失败原因未展示给用户，回查失败时只能看到阶段名，建议拼接 `step.message` 以便用户判断是否可重试。
- **[low/maintainability]** `74` **违反“禁止嵌套三元”规则（同文件多处）**

`phaseLabel` 与 `progressDetail` 都是三层嵌套三元，可读性差且新增 phase 时容易漏分支。本文件同类问题还有 `colorLabel`、`modelLabel` 行内的 `generationMode` 三元、`report.mode` 三元、`mark.style` 三元。

建议改为查表：`const PHASE_LABEL: Record<string, string> = { condense: '正在把这一章读薄', cards: '正在提炼核心卡片', expand: '正在生成发散' }`（存中文源文、渲染时 `t()`），进度明细同理抽成函数。
- **[low/bug]** `115` **用数组下标作 key，流式列表会错位复用 DOM**

`partial.claims`/`questions`/`concepts` 与 `report.omittedItems` 都用 `key={index}`。前几者是 IPC 增量推送、条目文本会被后续 patch 覆盖，且 `concepts` 可能去重后重排；用 index 作 key 会让 React 按位置复用节点，导致跨条目残留旧内容（流式 UI 常见的“上一句还在显示”现象）。`omittedItems` 若将来支持删除同样会错位。

建议优先用稳定标识（如 `claim.id` 或 `${index}-${claim.claim ?? claim.quote}` 之类的内容派生 key）。
- **[low/maintainability]** `498` **同一比例计算重复 3 次 + 魔法数字散落**

`report.condensedChars / Math.max(1, report.originalChars)` 在 `title` 与 `width` 两处重复（加上百分比格式化共 3 处出现），既冗余又容易在改分母口径时漏改；`Math.max(3, ...)` 的 3 与 1800ms 提示时长、chunk 大小 6、骨架屏 5 条、`tags.slice(0, 3)`、颜色 hex 表都属于业务/视觉常量硬编码。

建议在 `report` 分支内先算 `const condensedPct = Math.round((report.condensedChars / Math.max(1, report.originalChars)) * 100)`，并把上述数字提为具名常量。
- **[low/documentation]** `710` **文案量词错误：`这张章节`**

“章节”的量词不是“张”，此处应为“这个章节/本章没有待核对的知识点”。`t()` 以中文源文为 key，改文案时需同步更新 `src/lib/locales/en.json` 里的同名条目，否则该句在英文界面会回退成中文。
- **[low/maintainability]** `746` **分栏归属不一致：跨书相关笔记没有 `notes-tab-section`/`data-tab`**

CSS 规则是 `.notes-panel[data-active-tab='x'] .notes-tab-section:not([data-tab~='x']) { display:none }`。同区的“这本书里的相关笔记”标了 `data-tab="draft"`，而这里完全没有 `notes-tab-section` 类，因此“其他书里的相关笔记”在草稿/卡片/核对三个 Tab 下都常驻，与相邻区块行为不一致（同样情况见 `evidence-summary`，它带 `id="notes-audit"` 却不属于 audit 分栏）。若确为有意常驻，建议加注释说明；否则补齐 `data-tab`。

### `src/components/OnboardingDialog.tsx`（6 条）

- **[high/bug]** `43` `SAMPLE_BOOK` 在模块顶层求值，`t()` 只会按「模块首次加载时的 locale」翻译一次，之后语言切换不会重算（组件里调用 `useLocale()` 触发的重渲染对这个模块常量没有任何作用）。更严重的是这个 title 同时被当作数据身份键使用：`src/App.tsx:157/308` 用 `books.find(item => item.title === SAMPLE_BOOK.title)` 判断示例书是否存在。en.json 里已存在 `"示例：把注意力带回来": "Sample: Bring your attention back"`，因此：① 中文下导入的示例书标题是中文，切到英文并重启后 `SAMPLE_BOOK.title` 变成英文，匹配失败 → `hasSample` 为 false，引导里的「导入并打开示例书」会再次向 SQLite 导入一本重复的示例书；② 反向切换同理。建议把「持久化数据」与「显示文案」解耦：SAMPLE_BOOK 里保存固定的中文原始标题（或额外导出 `SAMPLE_TITLE_KEY` 作为匹配用常量/标记字段），仅在渲染时 `t()` 翻译；否则语言会成为数据主键的一部分，带来重复导入与本地库脏数据。
- **[medium/bug]** `74` 异步导入期间没有任何「对话框仍打开」的守卫：await 返回后无条件调用 `onOpenSample(bookId)`。如果用户在导入过程中点了「导入我自己的书」「打开模型设置」或关闭按钮，Promise resolve 时仍会强制跳转到示例书，把用户刚触发的导航覆盖掉（典型的渲染器状态竞态）。同时 `finally` 里对已卸载组件调用 `setBusy(false)`。建议用一个 `aliveRef`（useEffect 卸载时置 false）或记录关闭状态的 ref 包住回调，并在 `busy` 期间禁用其余操作按钮。
- **[medium/bug]** `85` 遮罩层用 `onMouseDown` 无条件关闭对话框：鼠标右键（button=2）和中键（button=1）按下同样触发 mousedown，用户在遮罩上右键唤出菜单或中键点击时，引导会被意外关闭（并且 `onClose` 会写入 onboarding-done 标记，之后不再出现）。建议只响应左键，并确认事件确实落在遮罩自身。
- **[low/maintainability]** `16` 约 25 行示例正文、示例对照文案（EXAMPLE_ORIGINAL / EXAMPLE_DRAFT）连同业务标识（示例书标题、作者）全部硬编码在 UI 组件中，使该文件承担「组件 + 数据 fixture」双职责，且 `SAMPLE_TEXT` 完全绕过 i18n（英文用户拿到的示例书正文仍是中文）。建议把示例书正文与元数据抽到独立模块（如 `src/lib/sampleBook.ts` 或 `src/assets/sample-book.md`），对照示例文案也纳入 locale 词典，组件只负责渲染。
- **[low/bug]** `78` 直接把底层异常的 `message` 原文抛给界面：一是未经 `t()` 翻译，英文界面会混入中文/技术性文案；二是 IPC/存储层错误信息可能包含本地文件路径等实现细节。建议展示统一的本地化提示，原始错误仅用于日志。
- **[low/other]** `108` `aria-label` 加在没有 role 的普通 `div` 上，无障碍树不会把它作为可命名元素暴露出来，屏幕阅读器读不到该标签（a11y 反模式）。建议改为 `role="group"`（或语义化的 `<figure>` / `role="region"`）。

### `src/components/OrganizeDialog.tsx`（9 条）

- **[medium/bug]** `15` `KIND_LABEL` 在模块顶层求值，`t()` 只在模块首次 import 时执行一次（本组件是 lazy 加载，即第一次打开对话框时）。之后调用 `useLocale()` 虽会触发重渲染，但这个常量不会重算：例如在英文环境下加载后再切回中文，`t()` 直接原样返回，标签会继续显示英文，语言切换失效。建议把常量表改成保存中文原文（不做翻译），在渲染处调用 `t()`；或者改成 `kindLabel(kind)` 函数，在组件内实时求值。
- **[medium/bug]** `67` 依赖里包含 `suggestions`，意味着每次识别结果变化（用户点击「✦ 识别无关章节」）都会用建议集合覆盖 `selected`，静默丢弃用户已经手动勾选的章节。建议只在 `open` 由 false→true 时初始化（用 ref 记录上一次 open），或与现有 `selected` 合并，避免用户编辑丢失。
- **[medium/bug]** `108` `try/finally` 没有 `catch`，而调用处用 `void applySelected(...)` 丢弃了 Promise。一旦 `onApply` 实现（props 契约只声明返回 `Promise<void>`，不保证内部已捕获）reject，就会变成未处理的 rejection，用户看不到任何提示。此外当前实现中即使写入失败（默认 hook 内部吞掉异常并 resolve），`setSelected(new Set())` 仍会清空用户选择，失败后需要重新勾选。建议 catch 后在组件内展示错误（复用 `inline-error` 区域），并仅在成功时清空选择。
- **[medium/bug]** `126` 同 `applySelected`：缺少 `catch`，`void deleteSelected()` 会让 `onDelete` 的异常成为未处理 rejection。删除是破坏性操作（笔记一并删除），失败必须给出明确反馈，且不应清空选择以便用户重试。
- **[medium/bug]** `134` 点击遮罩关闭没有像 Esc 那样做 `busy || applying` 保护（见 `useDialogFocus(open, () => { if (!busy && !applying) onClose() })`），头部的 × 按钮与底部「关闭」「章节回收站」按钮同样如此。识别或删除/隐藏进行中时用户可以随手关闭对话框，组件卸载后 `finally` 里的 `setApplying` 落在已卸载组件上，且用户看不到操作结果。建议统一走一个 `requestClose()`，内部判断 `busy || applying`，或在异步进行期间禁用这些关闭入口。
- **[medium/bug]** `208` 这里对已经翻译过的值做了二次翻译（相当于 `t(t('正文'))`）。当前只在「加载时是中文、之后切到英文」的情况下靠巧合生效，一旦模块加载时是英文、再切回中文就会显示英文（见 KIND_LABEL 的问题）。另外 `chapter.kind` 来自 SQLite / 主进程数据，若出现联合类型之外的值，`KIND_LABEL[kind]` 为 undefined，标签会渲染成空。建议：`KIND_LABEL` 保存原文键 + 兜底 `?? KIND_LABEL.unknown`。
- **[low/performance]** `76` `ordered` 在每次渲染都重新拷贝并排序整本目录（一本书可能有上千章节），且勾选任一行会触发整列表重渲染。建议用 `useMemo(() => [...chapters].sort((a,b)=>a.idx-b.idx), [chapters])`，并把单行渲染逻辑抽到组件外的 `React.memo` 行组件（注意不要在组件内部声明新组件）。另外这里的计数用的是 `chapters.length`，而列表用的是 `ordered`，建议统一用 `ordered.length` 保持一致。
- **[low/maintainability]** `158` 此处是四层嵌套三元表达式，可读性差且违反项目规范（禁止嵌套三元）。建议改为顶层查表，例如 `const MODE_TEXT: Record<...> = {...}`，再 `busy ? t('正在判断每一节的内容…') : t(MODE_TEXT[mode ?? 'none'])`。
- **[low/maintainability]** `196` 嵌套三元表达式（`isPart ? ... : partTitle ? ... : ''`），建议抽成一个小函数（如 `partPrefix(chapter)`，在组件外定义）返回字符串，避免嵌套。

### `src/components/PdfOriginalView.tsx`（9 条）

- **[high/bug]** `107` 此处在 effect 顶部无条件 `setSelectedId(null)`，与依赖 `[bookId, page]` 会在同一次渲染批次后执行，产生两个后果：
1）「标注列表」点击某条目时 `setPage(item.page)` 与 `setSelectedId(item.id)` 一起提交，page 变化触发本 effect，把刚设置的 selectedId 立即清空，编辑面板根本不会打开（跨页选择功能实际失效）；
2）翻页时若用户正在编辑备注且未点「保存」，选择被清空、编辑面板消失，用户输入静默丢失（本地数据丢失风险）。
- **[high/bug]** `304` 键盘快捷键绑在对话框容器上，事件会从 focus 在 `<textarea>`（标注备注）或 `<input type="number">`（页码）里的目标冒泡上来，导致：1）在备注框输入「-」「+」「=」会意外触发缩放；2）在备注框/页码框里用左右方向键移动光标时会意外翻页；3）`event.preventDefault()` 还会破坏文本编辑器的原生光标行为。必须排除表单控件内的按键。
- **[medium/bug]** `206` 拖拽框选没有校验鼠标按键状态，`dragRef` 可能被长期残留：用户在标注层内按下鼠标后移到画布/对话框外释放，`onMouseUp` 不会在该层触发（`onMouseLeave` 只在离开层时兜底，从窗口外释放或在工具栏上释放都不会），之后 `dragRef.current` 仍不为 null，此后鼠标仅悬停移动就会继续生成 draft 框并在下一次 mouseup 时误存一条标注。此外切换标注模式时也应复位 `dragRef`（工具栏按钮的 onClick 里只 `setDraft(null)`）。建议：move 时校验 `event.buttons`，并在关闭 annotating 时清空 `dragRef.current`（或改用 `setPointerCapture` + onPointerUp/onPointerCancel）。
- **[medium/bug]** `232` 回调里把返回结果直接追加进当前 `annotations` 列表，但没有校验「此刻展示的页」是否仍是保存时的 `page`：用户在保存请求 in-flight 期间翻页，则这条属于上一页的标注会被追加到新页的列表并渲染在新页面上（位置错乱），随后新页的 `listPdfAnnotations` 返回又会把它覆盖掉，导致标注闪现后消失；反之若 list 响应晚于本回调，新标注也会被整体覆盖丢失。建议用 ref 记录当前页（或按 `saved.page` 过滤/仅在页未变时追加），并让列表请求带序号以避免乱序覆盖。
- **[medium/bug]** `341` `clampPage` 把 `NaN`/空串统一折叠成 1（`Math.round(0) || 1` → 1），因此用户清空输入框或想输入「12」而先删空时会被强制跳到第 1 页；而 `setPage` 又触发 `saveReadingPage`，把跳到的错误页码持久化，实际覆盖了用户的阅读进度。建议保留原始输入字符串作为本地 state，仅在 blur / Enter 或合法数字时才提交页码。
- **[low/other]** `44` `docRef` 只被写入（`docRef.current = opened` / `= null`），全文没有任何读取，属于无效状态引用；渲染逻辑实际用的是 `doc` state。建议删除 `docRef`，把 destroy 时机统一交给局部变量 `opened`，避免读者误以为存在「绕过 state 的最新文档」这层语义。
- **[low/bug]** `262` `saveAsNote` 没有 in-flight 保护（不像 `saveNote` 有 `savingNote` 禁用按钮），连点「存为笔记」会重复创建同一条笔记，形成用户数据冗余；同时 `notice` 提示出现后永远不会自动消失，也没有与新一次的错误提示做区分。建议增加 `savingNoteAs` 状态禁用按钮（或加 `.finally` 清理），并在超时/重新编辑时清空 notice。
- **[low/maintainability]** `270` 用 `t('第')` + 数字 + `t('页')` 拼接句子属于 i18n 反模式：不同语言语序/量词不同（如英文 `Page 5`），拆词翻译会产生不通顺文案；同时本文件另一处（canvas 的 aria-label）已采用 `{page}` 占位符写法，两种方案混用不一致。建议统一为带占位符的完整 key，例如 `t('第 {page} 页').replace('{page}', String(selected.page))`，或直接使用 `t('PDF 第 {page} 页')`。
- **[low/style]** `484` 嵌套三元表达式违反项目规范，且新增颜色时必须改动此处（`COLOR_ORDER` 与标签映射脱耦）。建议在模块级定义 `const COLOR_LABEL: Record<PdfAnnotationColor, string>` 或使用已有的 i18n key 表，这里直接 `t(COLOR_LABEL[value])`。

### `src/components/PublishDialog.tsx`（7 条）

- **[high/bug]** `67` **封面状态残留：可能把上一本书的封面导出进发布包（数据正确性问题）**

`cover` 这个 state 一旦生成就永远不会被清空：
1. 打开/切换文章的 reset effect 里没有 `setCover('')`；
2. 本 effect 依赖 `displayTitle / description / book.title / date / coverStyle` 变化时也不会先清空旧值；
3. `renderPublishCover` 抛错时只 `setCoverError(...)`，`cover` 仍是旧封面。

后果：切换到另一本书（或改标题）后，80ms 防抖 + 动态 import 期间 `cover` 仍是上一篇的图；此时“导出发布包”按钮并未禁用（只受 `busy || !markdown.trim()` 控制），`buildPublishPackage` 收到非空 `coverDataUrl` 就不会触发 `publish-package.ts` 里的“封面还没有生成完成”保护，于是把**另一本书的封面**打包成 `cover.png` 并写进 `og:image`。预览区同理：因为渲染分支优先判断 `cover`，即使生成失败用户看到的仍是旧封面，只有下方 alert 显示失败信息。

建议：在 reset effect 中 `setCover('')`，并在每次重新生成前置空/引入 generation token（例如 `coverFor` state 记录生成时对应的 title+style+date 指纹），导出前校验指纹与当前输入一致，不一致时禁用按钮或等待生成完成。
- **[medium/bug]** `57` **props 变化会覆盖用户正在编辑的标题/摘要（丢编辑）**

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
- **[medium/style]** `148` **嵌套三元表达式（项目规范禁止）**：`includeCover ? (cover ? <img/> : <div/>) : <div/>`，内层 `<div>` 里又套了一层 `coverError ? … : …`，可读性差且难以维护。

建议按项目约定改用 render 方法（不要在组件内声明新组件），例如在模块顶层加一个纯函数：
```ts
function renderCoverPreview(state: { includeCover: boolean; cover: string; coverError: string }): JSX.Element {
  if (!state.includeCover) return <div className="publish-cover-empty">{t('不包含封面')}</div>
  if (state.cover) return <img src={state.cover} alt={t('发布封面预览')} />
  return <div className="publish-cover-empty">{state.coverError ? t('封面生成失败') : t('正在生成封面…')}</div>
}
```
- **[low/bug]** `53` `useMemo` 的工厂函数没有使用 `open`，这里是用 memo 依赖数组当“变化时重算”用，属于 `react-hooks/exhaustive-deps` 违规且语义误导（读者会以为 date 与 open 相关）。

另外语义上：`date` 只在开关对话框时刷新，若用户跨零点长时间停留在对话框里，导出的日期仍是旧值，而封面生成又依赖 `date`。本项目其它处（如 `BookCompose.tsx:599`）是直接在导出时 `const date = todayStamp()`。

建议改为在 open 的 reset effect 里 `setDate(todayStamp())`（普通 state），或直接在 `exportPackage`/封面生成时调用 `todayStamp()`。
- **[low/maintainability]** `58` **硬编码魔法值分散、语义重复**：
- `140` 同时出现在 `summaryOf` 的默认参数和这里的调用点（`publish-package.ts` 里还有另一个 `300` 的摘要长度），应抽成共享常量（如 `DESCRIPTION_LIMIT`）并集中说明“og:description 推荐长度”；
- 防抖时长 `80` 无常量名与注释，看不出是刻意避免逐字符重绘 canvas；
- `PublishCoverStyle` 的值在此处 `value as PublishCoverStyle` 是未经校验的断言，`Select` 返回任意字符串时类型系统不会报错，建议由 `Select` 泛型或运行时白名单约束。
- **[low/bug]** `117` `SaveFileResult` 定义为 `{ saved: boolean; path: string | null }`，只判断 `saved.saved` 而不判断 `saved.path`，理论上会拼出 “发布包已导出到 null” 这类误导文案。另外当 `saved.saved === false`（用户在保存面板里取消）时这里静默什么都不做，用户只看到按钮闪了一下，无法判断导出是否成功。

建议：`if (saved.saved && saved.path) setNotice(...) else if (!saved.saved) setNotice(t('已取消导出'))`（需在 locales/en.json 补对应 key）。
- **[low/documentation]** `192` 两处小问题：
1. 提示文案与实际包内容不一致：`buildPublishPackage` 还会写入 `citation.bib / citation.ris / citation.txt`，这里没有提及；且 UI 文案硬编码了 `index.html`、`cover.png`、`metadata.json` 这些文件名，文件名逻辑一改文案就过期。
2. `!busy && onClose()` 的关闭逻辑在 backdrop 的 `onMouseDown`、`useDialogFocus` 的 Esc 回调里重复了三遍（两个关闭按钮还要各自 `disabled={busy}`），建议抽出 `const requestClose = () => { if (!busy) onClose() }` 统一使用，避免将来漏加 busy 守卫。

### `src/components/Reader.tsx`（16 条）

- **[high/bug]** `454` 这里以及 `runCodeAssist`（explain/fix 分支）、`pendingFix.onApply`、`saveBody` 的“撤销”回调，都是长耗时异步任务，完成后无条件 `setLocalHtml(...)`。而 `useEffect` 只会在 `chapter?.id / chapter?.formattedHtml` 变化时把 `localHtml` 重置为 null，无法阻止稍后返回的旧章节结果覆盖新章节的渲染源，用户切章后会看到上一章的正文（或撤销掉错误章节的内容）。建议在发起异步任务前记录 chapterId，回调里比对当前章节 id（可用 `chapterRef` 保存最新值）后再写入状态。
- **[high/bug]** `881` saveBody 直接把 `contentRef.current.innerHTML` 当作正文保存，但这个 DOM 子树在 `enhanceCodeBlocks`/`enhanceImages` 执行时已经被注入了运行时 UI 节点（`.code-block` 包裹层、`code-block-head` 里的“检查/修复/理解/复制”按钮、图片说明节点等，且按钮文案来自当前 locale）。进入编辑模式只会停止 MutationObserver（`if (!root || editing) return`），已有增强结构仍留在 DOM 里，于是这些生成物会被持久化进 SQLite 的章节正文，导致：1) 用户数据被污染、跨语言环境出现“英文/中文按钮残留”；2) 保存后 `pre.closest('.code-block')` 命中，折叠状态与按钮被固化，后续无法再随排版重算。建议保存前克隆节点并剥离所有非原始内容（或改为基于 `chapter.html` 做 diff/序列化）。
- **[high/security]** `1339` `html` 来源包括导入的 EPUB / 网页抓取内容 / AI 返回的译文（`translatedHtml` 同理），全链路没有任何净化就直接 `dangerouslySetInnerHTML` 注入。`stripDuplicateTitle` 只是用 DOMParser 解析后再取 `innerHTML`，DOMParser 不会执行脚本，但也不会剥离 `<script>`、`on*=` 事件属性、`<iframe srcdoc>` 等，原样保留下来，注入到真实文档后仍会执行。本组件运行在 Electron 渲染进程且可直接调用 `bridge`（SQLite、文件读写、shell 等），一旦章节内容被构造即等于本地代码执行。建议在 electron 侧入库前或渲染前做标签/属性 allowlist 净化（剥离 script/style/on*/javascript: URL），译文 HTML 同样处理。
- **[medium/bug]** `653` 注释写明“图片/字体可能稍后才撑开高度，再兜底恢复一次”，但兜底条件是 `positionTarget?.ratio > 0`。最常见的路径（`positionTarget` 为空、从 `bridge.getReadingPosition` 读取历史位置）下该条件恒为 false，兜底永远不执行——此时若首屏高度还没稳定，`apply` 里算出的 `max` 偏小，滚动位置会明显偏移。应改为使用已解析出的 ratio（例如存到局部变量/ref）作为判断依据。
- **[medium/bug]** `736` 在渲染函数体里直接写 ref 属于渲染期副作用，违反 React 规则：并发渲染下该赋值可能被渲染但不提交（render 被丢弃/重放），而 `keydown` 监听里的 `bookmarkRef.current()` 读取到的是被丢弃渲染的闭包，导致 `b` 快捷键基于过期的 `selection`/`chapter` 创建书签。建议在 `useEffect`（无依赖数组，每次提交后同步）中赋值。
- **[medium/bug]** `759` 这个 cleanup 会在每次换章（effect 重跑）时清掉 `celebrationTimerRef` 指向的定时器，但没有把 `celebration` 复位为 null。结果是：如果此时正显示由“每日目标达成”effect 触发的 toast（它共用同一个 ref），自动消失定时器被取消，`goal-toast` 会一直挂在界面上无法关闭。卸载场景已由前面的 `useEffect(() => () => {...}, [])` 统一处理，这里的清理是多余且有害的，建议删除；若确需按 effect 生命周期管理，请让 `celebrate` 返回自己的 timer id 并只清理它。
- **[medium/performance]** `809` `findQuoteRange` 每次调用都会用 TreeWalker 遍历整章 DOM，并把每个非空白字符 push 进 `points` 数组、拼出 `normalized` 字符串。这里按 marks 逐条调用，复杂度是 O(marks × 章节字符数)：长章节 + 几十条标注时，每次 marks/html/滚动状态变化都会卡顿主线程（该 effect 依赖里还包含 `sentenceFocus`、`showTranslation`、`loading`、`html`）。建议把索引构建与查找拆开，一次遍历建索引后复用。
- **[medium/other]** `1256` `copyText` 返回 Promise（shared/types.ts: `copyText(text: string): Promise<void>`），剪贴板写入在 Electron 里可能因权限/焦点问题 reject。这里 `void ...then()` 没有 `.catch`，会产生 unhandled rejection 并且用户点了菜单却没有任何反馈。下面“复制深链”那处（`void bridge.copyText('thinread://...')`）同样没有 catch，建议统一补上错误提示。
- **[medium/security]** `1270` 深链 scheme `thinread://book/{bookId}/chapter/{chapterId}` 直接内联在组件里，且没有对 id 做任何 URL 编码。这类业务 URL 属于跨模块契约（外部打开、分享、解析端都依赖它），应抽成 shared 层的常量/构造函数（如 `buildChapterDeepLink`），避免后续改 scheme 或 id 含特殊字符时静默生成坏链接。
- **[low/style]** `83` 这条 JSDoc 是解释下方 `stripDuplicateTitle` 的，却被夹在 import 语句中间，紧贴 `ReaderSelectionToolbar` 的 import，语义与位置不符（IDE hover 也会挂错目标）。请把注释移到 `function stripDuplicateTitle` 上方，并让 import 统一位于文件头部。
- **[low/bug]** `552` 注释说明“字数与预计时间要跟着当前显示的内容走”，但实际渲染译文时优先使用 `translatedHtml`（格式化译文），此时 `translatedText` 通常为 null，于是又回落到原文 `chapter?.chars`，头部显示的字数/预计分钟数仍是原文数据，与注释意图相反。建议在有 `translatedHtml` 时用其剥离标签后的长度，或由后端返回译文字数。
- **[low/bug]** `807` 首次进入本 effect 时三个 highlight 名字都还没注册，而 `HighlightRegistry.delete()` 在名字不存在时的规范行为是抛 TypeError（实现间有差异）。一旦抛错整个 effect 会中断，后续标注高亮全部失效。建议包一层 try/catch，或先判断 `css.highlights.has(name)`。
- **[low/maintainability]** `816` 这里解构出的 `style` 遮蔽了组件 props 里的 `style: ReaderStyle`。当前循环体恰好没用到外层 `style` 所以不出错，但同名变量在同一个 600 行组件里极易在后续维护中误用（比如想读 `style.fontSize` 时拿到 `ReaderMarkStyle`）。建议重命名为 `markStyle`。
- **[low/bug]** `944` 当 `window.innerWidth < 1000` 时 `window.innerWidth - 500 < 500`，`Math.min(max, min)` 会返回比下限更小的值，工具栏 x 可能为负（窄窗口 / 分屏阅读时选词浮栏跑出屏幕）。另外 500（半宽）、60（顶部留白）是布局魔法数，建议抽成常量并在 min/max 组合前先做 `clamp` 顺序保护。
- **[low/style]** `1045` 阅读速度 400 字/分钟是业务口径数字，散落在 JSX 里（同文件还有 120_000 活跃判定、15_000 统计间隔、0.995 读到底阈值、6000/2200 toast 时长等）。建议集中到一个常量模块并加注释说明口径，避免各处估算口径漂移。
- **[low/style]** `1110` 这段按钮文案是 5 层嵌套三元，上面的 `title` 属性以及“更多菜单”里全书翻译的 label 也是同类嵌套三元，可读性差且很难验证分支覆盖。按项目规范不允许嵌套三元，建议抽成渲染外的纯函数（如 `resolveTranslationLabel({...})`）用早返回表达分支，JSX 里只保留一次插值。

### `src/components/ReaderSelectionToolbar.tsx`（8 条）

- **[medium/maintainability]** `40` 9 个按钮是高度重复的“onClick → 执行动作 → close”模板，新增/调整动作时必须改多处，也正是上面 close 语义不一致问题的根因。建议抽成动作配置数组再 `map` 渲染（含 label / title / run / 条件显示），同时便于补 `key`：
```tsx
type Action = { label: string; title?: string; run: () => void }[]
const actions: Action = [
  { label: t('高亮'), run: () => onCreateMark('highlight', selection) },
  ...
]
```
（`run` 内统一先执行动作再 `close()`。）
- **[medium/bug]** `83` 关闭语义不一致，存在“工具条重复弹出”的状态隐患：高亮/划线/删除/清除走 `close()`（先 `removeAllRanges()` 再 `onDismiss()`），而“问 AI/分享/朗读/复制”只调用 `onDismiss()`，页面上的原生选区被保留。调用方 `Reader` 的 `onDismiss` 只重置 React state，残留选区会在下一次正文内 `mouseup` 时被 `handleMouseUp()` 重新识别为有效选区（长度≥4 且仍在容器内），从而让工具条针对同一段旧文字再次浮出。建议统一改为 `close()`；若某些动作（如朗读）确实需要保留选区，请补注释说明原因。
- **[medium/bug]** `119` 剪贴板写入缺少容错与错误反馈：1) `navigator.clipboard` 在非安全上下文或 Electron 权限受限场景下可能为 `undefined`，此处会同步抛 TypeError；2) 写剪贴板要求文档处于聚焦状态，reject 很常见，而 `void` 会把 rejection 静默吞掉；3) 紧接着 `onDismiss()` 已关闭工具条，用户完全无法得知“复制失败”。建议参照 `src/components/ErrorBoundary.tsx` 中的写法加可用性判断与 `.catch()`，并通过 props（如 `onNotify` / `onCopyError`）把失败提示交给 Reader 弹出。
- **[low/other]** `40` 无障碍与键盘交互缺口：元素声明为 `role="toolbar"`，但内部按钮使用原生 `tabIndex` 顺序、没有 roving tabindex / 左右方向键导航（ARIA toolbar 模式的约定），也没有 `aria-orientation="horizontal"`；组件弹出后不会接管焦点，也没有 Esc 关闭逻辑，纯键盘用户很难调用与关闭该工具条。建议：挂载时聚焦首个按钮、监听 Escape 调用 `close()`，并补齐方向键导航（或至少加 `aria-orientation`）。
- **[low/other]** `67` 按钮文案“删除”与同一工具条中的“清除”（清除标记）语义容易混淆——本按钮实际是给选中文字加删除线，并不删除任何内容。建议可见文案直接用“删除线”，与 `title` 保持一致，降低误点风险（注意同步 locales 词条）。
- **[low/bug]** `101` 同上，分享按钮也只调用 `onDismiss()`，遗留选区会导致工具条在下次点击正文时重新出现，建议统一为 `close()`。
- **[low/maintainability]** `110` 同上，朗读按钮只调用 `onDismiss()`。若朗读依赖保留选区，请在注释中写明，否则统一 `close()` 以避免工具条反复浮出。
- **[low/other]** `126` 无障碍/键盘交互缺口（补充上一条重复锚点的意见）：这里声明了 `role="toolbar"`，但内部按钮没有 roving tabindex 与左右方向键导航（ARIA toolbar 约定），也缺少 `aria-orientation="horizontal"`；弹层挂载时不接管焦点、也没有 Esc 关闭逻辑，绛键盘用户很难调用与关闭工具条。建议：挂载时自动聚焦首个按钮 + 监听 Escape 调用 `close()`，并补方向键导航（或至少加 `aria-orientation`）。

### `src/components/ReadingPlanDialog.tsx`（10 条）

- **[high/bug]** `170` **并发写导致用户操作被覆盖/丢失**：`persist()` 成功后执行 `setPlan(stored)`，用主进程返回的整份快照覆盖本地状态。连续勾选多个章节时，前一次 `persist` 的响应可能晚于后一次到达（两次 IPC 相互独立，返回顺序无保证），从而把较新的乐观状态回退成旧快照，用户的已读标记被吞掉。此外 `if (!ok) setPlan(previous)` 回滚的是本次渲染闭包里的 `plan`，会连带丢掉期间产生的其他本地修改。建议：为写操作加序号/请求队列（仅当 `seq === lastSeq` 时才用 stored 覆盖 state），失败回滚只针对被勾选的那一个 `chapterId` 做增量撤销，而不是整体覆盖。
- **[medium/bug]** `106` **在弹窗打开时静默写入 SQLite，属于“读操作产生持久化副作用”**：只要用户点开《阅读计划》，就会为尚无计划的书籍创建一条 `reading_plans` 记录（`createdAt: ''` 的 draft 也会被落库），用户取消/关闭也撤不回来。同时若这次自动保存失败（如书本已从库里删除），`catch` 里 `setError` 会让后续渲染整体走到 error 分支，用户连已经生成好的计划都看不到（见下方 error 分支问题）。建议：draft 只放内存，等用户真正操作（改时长 / 勾选章节）时再落库；或者把“自动生成保存”失败与“用户操作失败”区分成不同的错误状态。
- **[medium/bug]** `152` **提前 return 时 UI 状态与已保存计划不一致**：`setDailyMinutes(minutes)` 已经执行，随后 `days.length === 0` 直接 return，此时 Select 显示新的分钟数，但 `plan.dailyMinutes` 与库里的记录仍是旧值，页面上的“计划天数/预计用时”也不会变，用户以为改了其实没改。另外 `Select` 在 `saving` 期间没有被 disable，与 `toggleChapter` 的写入并发会触发上面的覆盖问题。建议把 `setDailyMinutes` 放到校验通过之后，或在提前 return 前回滚该值，并在保存中禁用下拉框。
- **[medium/bug]** `155` **已读进度可能被永久清除**：`buildReadingPlan` 只收录 `!chapter.hidden && chapter.chars > 0` 的章节，所以 `kept` 不包含隐藏章/零字章；一旦这些章节此前被标记为已读，改一次“每天阅读分钟”就会把它们的 id 从 `plan.done` 里过滤掉并落库（主进程只做“已知章节”过滤，不会恢复），用户的阅读记录被无声删除。同时把 `startDate` 重置为今天，也丢失了原计划的排期。建议保留仍存在于 `chapters` 中的已读 id：`done: plan.done.filter((id) => kept.has(id) || chapterMap.has(id))`。
- **[medium/bug]** `226` 只要 `error` 非空，整块计划正文（含摘要卡片、进度条、章节列表）就被替换成一条错误提示，而 `error` 只在重新挂载时才清空，用户没有任何“关闭提示/重试”的入口——一次偶发的保存失败就让弹窗永久不可用。建议把错误提示改为与正文并排的 banner（可关闭），仅在加载失败时才整体替换。
- **[low/other]** `29` 英文文案直接硬编码在组件里（`'k chars'`、`'chapter(s)'`、`'about'`、`'done'` 等），绕过了 `src/lib/i18n.ts` 的 `EN` 词典，`hasTranslation`/覆盖度检查工具也扫不到这些字符串；而中文分支里的 `t(' 万字')`、`t('第 ')`、`t('节')` 这类带空格的 key 只在 `locale === 'zh'` 时执行，`t()` 恒等返回，等于无效调用还污染词典 key 空间。建议统一走 `t()` + `countUnit()`（该 helper 已存在但本文件未使用）。
- **[low/maintainability]** `56` `planInput` 的语义是“转成写入入参”，但返回类型仍标为 `ReadingPlanRecord`，把 `createdAt/updatedAt`（draft 场景下是空串）一并透传。主进程 `saveReadingPlan(input: ReadingPlanInput)` 会忽略这两个字段，类型上却没有任何约束：将来 `ReadingPlanRecord` 新增只读字段时，这里会静默继续透传而无人察觉。建议显式 `import type { ReadingPlanInput }` 并把返回类型改成 `ReadingPlanInput`。
- **[low/maintainability]** `72` 默认阅读时长 `30` 是业务默认值，却在本文件出现两次（这里的 `useState(30)` 与下方 `getDailyGoal() || 30`），`src/lib/reading-plan.ts` 里还有第三份。建议抽出 `const DEFAULT_DAILY_MINUTES = 30` 统一引用，避免三处漂移。
- **[low/bug]** `127` `done` 取自持久化的 `plan.done`（历史累积的全部章节 id），而 `totalChapters` 只统计当前“非隐藏且有字数”的章节。章节被隐藏/删除后，`done.size` 与 `totalChapters` 的基数不一致，“已完成”卡片会大于“总章节”，`Math.min(100, …)` 只是在掩盖这个偏差（且下方日期列表仍会渲染 plan.days 里已隐藏的章节）。建议统计口径统一取“计划内且可见章节”的交集。
- **[low/maintainability]** `214` 这里是三层嵌套三元（`loading ? … : error ? … : !plan || plan.days.length === 0 ? … : (…)`），评审规范明确不允许嵌套三元，主体逻辑也很难再扩展（比如新增“重试”态）。建议拆成 `renderBody()` 或独立的早返回变量。

### `src/components/ReadingSummaryDialog.tsx`（7 条）

- **[high/bug]** `63` 该 effect 依赖 `load`（即 `chapterId`/`minutes`），但 `startedRef` 守卫使 `load()` 只会在首次挂载时执行一次：当父组件在不卸载弹窗的情况下改变 `chapterId` 或 `minutes` 时，cleanup 会调度 `bridge.cancelSessionSummary()` 取消掉正在进行的请求，而新的 effect 又不会重新发起生成，最终界面既没有小结也没有错误提示，只能靠用户手动点“重新生成”。建议用 ref 记录已加载的参数指纹（`${chapterId}:${minutes}`），指纹变化时重新 `load()`；或在父组件用 `key={chapterId}` 强制重挂载并去掉 `load` 依赖，避免 `startedRef` 变成半个死逻辑。
- **[medium/bug]** `50` 用错误文案正则判断“被中止”过于脆弱：AI provider 或 IPC 抛出的真实故障（超时、配额、任务被服务端取消等）只要消息里含 `abort`/`cancel` 就会被静默丢弃，此时 `summary` 为空、`error` 为空、`loading` 已结束，用户面对一片空白且没有任何提示，也无法得知要重试。建议改为显式识别（如 `err instanceof DOMException && err.name === 'AbortError'`，或让 bridge 抛出自定义 Abort 错误类型），只过滤本地主动取消，其余一律 `setError`。同时这里的 `message` 是原始 IPC 错误串，直接渲染给用户可读性差，宜映射成中文提示（走 `t()`）。
- **[medium/bug]** `67` 取消逻辑存在两个问题：1）`cancelSessionSummary()` 在主进程里是无差别 `activeSummary?.abort()`（electron/ipc.ts:1988），不带 chapterId/token，因此本实例卸载时可能取消掉另一实例（快速关闭后立即重开、或第二个小结请求）刚发起的任务；2）用 `setTimeout(…, 0)` + “下一次 effect 清掉定时器”来区分 StrictMode 重挂载与真实卸载，完全依赖事件循环时序，一旦中间插入异步渲染就会误取消真实请求。建议让取消接口带上本次请求标识（chapterId 或自增 token），主进程只在匹配时 abort；或改用 `requestRef` 记录 token，仅取消自己发起的请求。
- **[medium/bug]** `101` 背景遮罩 `onMouseDown`、Esc（useDialogFocus 内）、右上角和底部“关闭”按钮都会直接 `onClose()`，此时若已生成小结但尚未保存（`summary && !saved`），本次 AI 生成的内容会整体丢失，且没有任何二次确认或草稿兜底——考虑到小结消耗模型额度且属于用户可见的编辑成果，这是较严重的数据丢失路径。另外用 `onMouseDown` 判断点击背景也不符合点击语义：在遮罩上按下鼠标（例如误触、开始拖拽）即关闭，建议改为 `onClick`。建议在关闭前判断未保存状态并给出确认/自动落草稿。
- **[low/bug]** `92` `copy()` 里的定时器没有被记录也无法清理：组件卸载后仍会执行 `setCopied(false)`（无效的状态更新）；连续点击复制时旧定时器会提前把“已复制”重置掉；而且“重新生成”得到新小结后 `copied` 也不会复位。建议把 id 存进 ref（复用/新增 `copiedTimerRef`），在点击时 `clearTimeout`、在卸载 cleanup 中一并清理，并把 1600 提取成具名常量（如 `COPIED_FEEDBACK_MS`）。
- **[low/bug]** `140` “重新生成”期间旧的 `summary` 仍渲染在正文区，`load()` 也只清了 `saved`/`error` 而没清 `summary`：如果新一次生成失败（或用户没注意到顶部 error），旧小结依旧可见且“存为笔记”按钮仍为可用状态，用户很容易把旧内容误认为新生成的结果并保存。建议 `load()` 开始时清空 `summary`（或给正文区加“上一次结果”的明显标识），并在 `loading` 时禁用保存按钮。
- **[low/style]** `152` 项目规范要求禁止嵌套三元表达式，这里 `saved ? … : saving ? … : …` 可读性差。建议提取为局部变量或函数，例如 `const saveLabel = saved ? t('已保存') : saving ? … ` 改为 switch/提前返回形式，或拆成两个条件渲染。

### `src/components/RenameDialog.tsx`（7 条）

- **[medium/bug]** `44` **异步保存完成后未判断组件是否仍处于打开状态，存在卸载后 setState 与错误信息丢失**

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
- **[medium/bug]** `55` **点击遮罩即关闭，可能静默丢失用户已输入的改名内容（数据丢失风险）**

`onMouseDown={onClose}` 会在用户鼠标按下的瞬间无条件关闭对话框，不做任何“有未保存修改”的确认。实际场景很常见：用户在输入框里改了半天书名，误点遮罩边缘，或者在输入框附近拖拽选区时起点落在遮罩上，编辑内容直接丢失（下次打开又会从 `value` 重置）。此外 `saving` 期间遮罩、关闭按钮、取消按钮全部仍然可点，用户点“取消”后 `onSave` 的 Promise 依旧会继续执行并写入 SQLite，造成“我取消了但书名还是被改了”的不一致。

建议：
1. 关闭前判断 `draft !== value || secondaryDraft !== (secondaryValue ?? '')`，有脏数据时二次确认；
2. `saving === true` 时忽略遮罩/取消/关闭操作（或禁用这些按钮），避免写入与 UI 状态不一致。
- **[low/bug]** `23` **用 props 直接重置草稿，外部值变化会覆盖用户正在输入的内容**

当前 effect 在 `value`/`secondaryValue` 引用变化时也会重跑，把 `draft`/`secondaryDraft` 无条件覆盖回 props，同时把 `saving` 重置为 false（正在保存的态被打断）。虽然 `src/App.tsx` 目前把 `renameTarget` 作为快照传入，短期内不会触发，但只要将来出现同步/AI 改写导致书名回填、或复用该组件时直接传 `book.title`，用户正在编辑的内容就会被静默丢弃；`setSaving(false)` 还会与 `submit()` 的异步流程打架。

建议只在 `open` 由 false→true 的那一次重置草稿（用 ref 记录上一次 open），或把 `key` 提到调用方由父组件重挂载，避免“props 同步进 state”这种反模式。
- **[low/maintainability]** `29` **与 useDialogFocus 的初始聚焦逻辑重复**

下面调用 `useDialogFocus(open, onClose, 'input')` 时已经会在 30ms 后把焦点打到第一个 `input`；这里又起了一个同样 30ms 的定时器再 `focus()`，属于重复逻辑，且会在这 30ms 窗口内抢回焦点（如果用户此刻已经点了别处）。本组件真正需要的只是 `select()`。

建议把 `select()` 挂到输入框的 `onFocus`（首次聚焦时全选），或让 `useDialogFocus` 支持 `selectAll` 选项，删掉这个额外定时器。
- **[low/bug]** `74` **`<label>` 未与输入框建立关联**

此处 `<label>` 与 `<input>` 是兄弟节点，既没有 `htmlFor`/`id` 配对，也没有包裹输入控件，因此：点击标签无法聚焦输入框；标签对辅助技术不可见，可访问名完全靠下面重复写一遍的 `aria-label={label}` 兜底（同一份文案维护两处）。副输入框那段有同样问题。

建议用 `id` 生成（如 `useId()`）配合 `htmlFor`，去掉重复的 `aria-label`。
- **[low/maintainability]** `80` **行内 Escape 处理基本是死代码，且与 useDialogFocus 重复**

`useDialogFocus` 内部用 `document.addEventListener('keydown', onKey, true)`（捕获阶段）处理 Escape，并在命中时调用 `event.preventDefault()` + `event.stopPropagation()`。由于捕获阶段就中断了传播，React 挂在 root 上的冒泡监听器（即这里的 `onKeyDown`）通常根本收不到 Escape，只有在存在嵌套 `aria-modal` 对话框或有 `.ui-select-popover` 时才会漏到这里，因此这段代码在常规路径下不会执行，属于冗余/近似死代码；并且两个输入框里逻辑完全重复。

建议删除这两处 `onKeyDown`（Esc 关闭统一交给 `useDialogFocus`），或者反过来在本组件内注释说明“仅用于嵌套弹层场景兜底”，避免后续维护者误以为这里是主 Esc 通道。
- **[low/maintainability]** `104` **魔法数 200 重复三处，提示文案与实际限制易失同步**

`maxLength={200}`（主输入框、副输入框各一次）与底部文案 `t('最多 200 个字')` 是同一个业务约束散落在三处硬编码，改动一处即出现“文案说 200、实际限制 100”的不一致；且该文案未做参数插值，无法随常量变化。

建议提到模块级常量并与 IPC/DB 校验共用（如 `const MAX_RENAME_LENGTH = 200`），文案改为 `t('最多 {max} 个字', { max: MAX_RENAME_LENGTH })`（按项目 i18n API 调整）。

### `src/components/SearchDialog.tsx`（8 条）

- **[medium/bug]** `31` i18n 失效：`COMMANDS`/`GROUPS`/`KIND_LABEL`/`FILTERS` 在模块加载时就调用了 `t()`，而 `t()` 依赖模块级变量 `locale`（见 src/lib/i18n.ts:66）。组件里虽然调用了 `useLocale()` 触发重渲染，但这些常量是模块级、只求值一次的，用户在运行时切换语言后命令名、分组名、类型标签、筛选按钮仍显示旧语言。此外命令标签被渲染处二次 `t(command.label)`，等于对已翻译结果再查一次词典。建议常量里只存中文原文 key，渲染时再 `t()`（或把这些表改为函数 `getCommands()` / 用 `useMemo` 依赖 locale）。
- **[medium/bug]** `124` 换词后旧结果残留（渲染状态 bug）：query 变化时本 effect 不清空 `results`，而全文回来后仍执行 `current.filter((item) => item.source === 'semantic')` 把**上一关键词**的语义结果并入本轮列表；同时因为 `results.length !== 0`，`loading && results.length === 0` 的骨架屏也不显示，用户输入新词时看到的是上一次的混合结果。建议在本轮搜索开始时丢弃语义来源的结果（或记录结果所属 term 只保留同 term 的数据），并清空 error。
- **[medium/bug]** `150` 语义结果合入后高亮项会“漂移”：`mergeSearchResults` 用 RRF 重新按 score 排序整表，这里 merge 却不重置/校正 `active`，若用户此时正用方向键停在第 N 条，列表顺序一变，回车打开的就不是高亮那条（`is-active`、`aria-current`、`aria-live` 播报也全部指向错项）。建议 merge 后同步 `active`（重置为 0，或按 id 找回原高亮项的新下标）。
- **[low/maintainability]** `67` 无意义的包装函数：`mergeResults` 只是原样转发 `mergeSearchResults`，没有任何附加逻辑，属于多余间接层，直接导入并使用 `mergeSearchResults` 即可（也可省去 SearchResult 形参的重复声明）。
- **[low/maintainability]** `105` 聚焦逻辑重复：`useDialogFocus(open, onClose, 'input')` 内部已经会在 30ms 后 `root.querySelector('input')` 并聚焦（见 src/lib/useDialogFocus.ts:24-30），这里又起一个同样 30ms 的定时器手动 focus `inputRef`，两处时序耦合、日后调整延迟容易不一致。建议删掉本组件的定时器，或去掉 hook 的 `initialSelector` 参数由本组件独占。
- **[low/maintainability]** `174` 重复且失效的匹配条件：`commandTerm` 已被 `toLowerCase()`，而 `command.label` 未做小写归一，中文场景下 `t(command.label).toLowerCase()` 与 `command.label` 等价，第二个 `includes` 永远不会多命中任何命令；英文场景下遇到 "AI 工作台" 这类含大写字母的标签，第二个条件反而永远为 false。属于冗余死代码，删掉即可（或统一成 `label.toLowerCase().includes(commandTerm)`）。
- **[low/maintainability]** `191` Esc 处理重复、实际不可达：`useDialogFocus` 在 document 捕获阶段监听 keydown，命中时已 `preventDefault()` + `stopPropagation()`，事件不会冒泡到根容器，这里的 `Escape` 分支通常不会执行（仅在有更高层 modal 或存在 `.ui-select-popover` 让 hook 提前 return 时才执行）。后者还会出现“hook 本意是让 Esc 先关 Select 弹层，却被这里直接 onClose 关掉整个对话框”的冲突。建议移除该分支，统一由 `useDialogFocus` 负责。
- **[low/test]** `306` 永远走不到的分支（死代码）：上面的三元链先判断 `commandMode ? ... :`，而 `commandMode = trimmedQuery === '' || trimmedQuery.startsWith('>')`，因此进入该 `:` 分支时 `trimmedQuery` 必然非空，`!trimmedQuery` 恒为 false，这条空提示不会被渲染。同时这段 JSX 是 4 层三元嵌套（commandMode / !trimmedQuery / loading&&… / results.length===0 / ordered.length===0），可读性差，建议把空态渲染抽成独立的 `renderBody()` 或提前计算 `bodyState` 变量。

### `src/components/Select.tsx`（9 条）

- **[high/bug]** `97` 可搜索模式下的键盘导航被这个 effect 破坏：依赖里含 `activeIndex`，用户在搜索框按 ArrowDown 聚焦到选项后，只要 `moveActive`/`onMouseEnter` 改变 `activeIndex`，本 effect 会重新执行并强制把焦点抢回 `searchRef`，导致焦点永远无法停留在列表项上，后续的上下键又落回搜索框（被 `optionRefs.current[0]?.focus()` 重置为第一项）。结果是 searchable 场景（模型列表）键盘几乎不可用。建议只在打开弹层的那一刻初始化焦点（把依赖改为 `[open]`，并用 ref 记录是否已初始化），搜索态下的方向键导航改为用 `aria-activedescendant` 而不是移动 DOM 焦点。
- **[medium/bug]** `63` `openMenu` 里 `selectedIndex` 是在本次渲染用**旧的 query**（`filteredOptions`）算出来的，而 `setQuery('')` 要到下一帧才生效：上一次搜索后选中/关闭弹层，`choose()` 只做了 `setOpen(false)` 而没有重置 query，再次打开时 `activeIndex` 会按过滤后列表的下标去索引完整列表，从而高亮/聚焦到错误的选项。建议在 `choose()`（或 `openMenu`）里同时 `setQuery('')`，并用 `options.findIndex(...)` 基于未过滤的列表计算初始 `activeIndex`。
- **[medium/bug]** `142` 当 `filteredOptions` 中所有（或剩余）选项都是 `disabled` 时，循环走完仍会把 `next` 落在一个禁用项上；而 `<button disabled>` 不可聚焦，`optionRefs.current[next]?.focus()` 变成 no-op，键盘焦点会留在原处但 `is-active` 样式已经跳走，上下键看起来“卡死”。建议用一个 `allDisabled` 标记：找不到可用项时直接 `return`，不更新 activeIndex。
- **[medium/security]** `184` 无障碍/语义问题：`role="listbox"` 的元素里直接放了搜索 `<input>` 容器和空态 `<p>`（非 `option` 子元素），违反 listbox 的 children 约束，屏幕阅读器会忽略或读错；同时没有 `aria-activedescendant`，也没有给每个 option 生成稳定 `id`，活动项变化对辅助技术完全不可见（当前只靠 CSS class `is-active`）。建议给 popover 容器改 `role="presentation"`（或 `group`）、内层再套一个 `role="listbox"` 只包含 option，并为每项加 `id` + `aria-activedescendant={...}`。
- **[medium/bug]** `205` 搜索框的键盘处理不完整：ArrowDown 进入列表时没有同步 `setActiveIndex(0)`（与列表项的 `is-active` 状态脱节），ArrowUp 完全没有处理，Home/End 也没有；`filteredOptions[activeIndex]!` 使用了非空断言，虽前面有真值判断，但更稳妥的写法是取局部变量 `const active = filteredOptions[activeIndex]` 后判空，避免 `noUncheckedIndexedAccess` 下的断言掩盖问题。另外 “搜索模型…” 这个 placeholder 被写死在这个通用 Select 上，非模型场景（如语言/主题选择）会显示错误文案，建议改为 prop（如 `searchPlaceholder`）并给一个通用默认值。
- **[low/performance]** `51` `filteredOptions`、`selected`、`selectedIndex` 每次渲染都重新 filter/find，且组件自身还因 `activeIndex`、`query`、`position` 的变更频繁重渲染；模型列表可能上百项，父组件（如 TopBar/Reader 设置面板）高频更新时这里会成为无谓开销。建议用 `useMemo` 缓存过滤结果，并把 `openMenu`/`choose`/`moveActive` 用 `useCallback` 包一下（选项 ref 回调目前是每次渲染新建的箭头函数，会导致所有选项的 ref 反复解绑重绑）。
- **[low/maintainability]** `84` 弹层定位里散落着一组未命名的魔法数（190 最小宽度、16/8/24/4 边距、360/160 最大/最小高度、38 单项行高、46/10 搜索区高度），行高 38 还与 CSS 中的选项高度隐式耦合——CSS 一旦调整，理想高度估算就会算错方向（上下翻转判断失效）。建议提取为文件顶部的具名常量（`MIN_WIDTH`、`OPTION_ROW_HEIGHT`、`SEARCH_HEADER_HEIGHT` 等），并加一行注释说明 38 需与 `.ui-select-option` 高度保持一致。
- **[low/bug]** `106` 弹层只在 `open` 为 true 时挂载监听，但没有响应 `disabled` 变化：如果调用方在弹层打开期间把 `disabled` 置为 true（例如模型列表加载/权限切换后禁用该 Select），弹层会继续停留且选项仍可点击并触发 `onChange`。建议在此 effect 的依赖里加上 `disabled`，并在 `disabled` 时立即 `setOpen(false)`。此外 Escape 关闭逻辑在 document、搜索框、每个选项三处重复实现，建议抽成 `closeMenu()` 统一调用。
- **[low/test]** `228` `key={option.value-index}` 把 index 混进 key，等于按“位置”而非“身份”复用 DOM 节点：过滤后同一个 value 的 index 变化会让节点重建/错位，进而与下面按 index 存放的 `optionRefs.current` 产生时序耦合（React 卸载顺序保证置 null，但依赖 index 对齐非常脆弱）。建议 key 只用 `option.value`（若 value 可能重复，应在类型层面约束唯一或补 index 并说明原因），并在列表长度变化时截断 `optionRefs.current.length = filteredOptions.length`。

### `src/components/SentenceCheck.tsx`（7 条）

- **[medium/bug]** `35` “包含即满分”对极短文本会产生假阳性：normalize 会去掉所有空白与标点，若某张卡片的 title/content 归一化后只剩 1~3 个字符（如“引言”“AI”“小结”），任何包含该词的句子都会被判为相似度 1，再乘 0.55/0.82 仍高于 0.34 阈值，于是整章被误标成“有依据”。而这个面板给用户的暗示正是“这句已被原文支撑”，假阳性比漏报危害更大。建议给较短一侧加最小长度门槛，过短时直接走 bigram 相似度。
- **[medium/bug]** `49` 两个问题：1）语义错位——只与 note.title / note.content 相近（甚至 0.55×0.62≈0.34 就能过阈值）就被判为“有依据”，但标题/正文相近并不代表该句有“原文依据”，UI 文案（“有依据”“回到原文”）会误导用户跳过人工核对。建议把非 quote 命中单独降一档（例如状态改为“可能相关”），或仅把 quote 计入“有依据”。2）0.34/0.82/0.55 是算法调参常量，直接硬编码在循环里没有说明，建议提为具名常量（如 `MATCH_THRESHOLD`、`CONTENT_WEIGHT`、`TITLE_WEIGHT`）并加一行注释解释取值依据，便于测试与后续调参。
- **[medium/performance]** `88` 这段计算是「句子数 × 卡片数」的两两比对，且 `similarity` 每次调用都重新 `normalize`（带 `\p{P}\p{S}` 的正则）并重建两个 bigram `Set`，同一张卡片的 quote/content/title 在每一句上都被重复解析。精简稿常有上百句、本章卡片几十上百张，即上万次 Set 构建 + 正则归一化，全部在渲染线程同步执行（切换“逐句核对”开关时首帧就会卡）。建议：1）用 `useMemo` 预计算每个 note 的归一化文本与 bigram（O(N)），句子侧同样只归一化一次（O(S)），比对退化为纯 Set 交集；2）比对前先做长度剪枝（bigram 尺寸差过大直接跳过）；3）句子很多时考虑分帧/`startTransition` 计算。另外 `checked`/`matched` 每次渲染都重新 filter 一遍，可一并放进 memo。
- **[medium/bug]** `126` 命中无原文摘录的卡片时这里会静默失效。`bestEvidence` 只要求 `note.quote` 非空才参与打分，但父层 NotesPanel 传入的 `evidenceNotes` 是 `pointNotes.filter(author === 'ai')`，其中包含 `evidenceMissing`（quote 为空）那批卡片；而 `similarity(sentence, note.content/title)` 两支并不依赖 quote（`quote` 变量声明后仅用于 `if (!quote) continue`——注意它确实拦住了空 quote，但 note.content/title 分支在同一轮循环里仍会给有 quote 的卡片打分，一旦某卡片 quote 为空白串则被跳过，逻辑与注释“用原文依据做近似匹配”不一致）。更直接的问题是：一旦 `row.match.quote` 为 null/空串，按钮仍渲染出空的 `“”`，点击因短路判断什么都不发生，用户会以为跳转坏了。建议无 quote 时不渲染按钮（改为纯文本卡片名），并在 `quoteSnippet(row.match.quote ?? '')` 处同样收敛。
- **[low/bug]** `64` 这里只识别了 ATX 标题，其余 Markdown 结构没有处理：列表项（`- `、`* `、`1. `）、引用（`> `）、粗体/行内代码、链接语法 `[x](y)`、表格行以及围栏代码块内的每一行，都会被当成“句子”原样展示，Markdown 符号会直接泄漏到界面，同时拉低与原文 quote 的相似度（分句按中英文标点切，Markdown 标记里的符号也影响切分）。建议先做一次轻量的 Markdown 清洗（或跳过代码块/表格行），再做分句。
- **[low/maintainability]** `103` 把一整句话拆成多个 `t()` 片段再拼接，英文下语序和量词都会失真（“Evidence found 3/10 句”），且 `t()` 只支持整串查表、没有占位符插值能力。项目已有 `countUnit(count, many, one)` 处理单复数，建议整句作为一条 key（例如在 en.json 里配 “Found evidence for {matched} of {total} sentences”），或提供一个支持参数的小 helper，避免逐处拼接。
- **[low/style]** `113` 用数组下标作为 key，而 `rows` 会随 `content` 编辑（该组件正处在可编辑笔记的预览态）重新切分，句子数量与顺序一变，React 就会把 DOM 复用到不相干的行上，按钮的 focus/hover、CSS 动画状态会“串行”到相邻句子。建议 key 带上文本指纹，例如 `s-${index}-${row.text.slice(0, 12)}`（heading 同理）。

### `src/components/SettingsDialog.tsx`（10 条）

- **[medium/bug]** `43` i18n 失效风险：`THEME_OPTIONS`/`MODE_OPTIONS`/`MODE_HINTS` 是模块级常量，`t()` 在模块 import 时就求值并固化了结果。`t()` 在中文下直接返回原文，因此一旦页面以英文加载后再在本对话框里切回“中文”，这些常量里存的是已翻译的英文串，第二次 `t(label)` 也拿不回来中文（只有整页重载才会修复）；同时 `t(t('快速'))` 属于双重翻译，语义不清。建议常量里只保留中文源串，在渲染处（或 `useMemo(() => ..., [locale])`）统一调用 `t()`。
- **[medium/bug]** `252` 模型列表请求存在竞态：`refreshModels` 没有请求序号/取消保护，多个入口（`useEffect [open, provider]` 自动刷新、手动“刷新模型列表”、`detectLocalModels` 里 `changeProvider` 触发 provider 变化后再次自动刷新）会并发发起请求，后发先至的旧响应会覆盖 `availableModels`/`modelListError`，导致显示上一个服务商的模型列表；且关闭对话框后回调仍会 setState。建议加一个自增序号 ref，只有最新一次请求的结果才落盘。
- **[medium/maintainability]** `275` 硬编码且与 `PROVIDER_PRESETS` 冲突：预设里 ollama/lmstudio 的 baseUrl 是 `http://localhost:11434/v1`、`http://localhost:1234/v1`（shared/types.ts），而这里写死成 `127.0.0.1` 版本，两处一旦漂移就会出现“检测本机模型后连不上”的问题（localhost 解析到 ::1 时更明显）。另外 `https://github.com/qweijiaq/ThinRead/releases` 与 TTS 的 `https://dashscope.aliyuncs.com/api/v1` 也直接内联在组件里。建议统一取预设值或抽到 shared 常量。
- **[medium/maintainability]** `387` 这里绕过了 `src/lib/bridge.ts` 这一渲染层访问主进程的唯一入口，直接使用 `window.api`，与本文件其余全部 IPC 调用（`bridge.pullSyncSnapshot`、`bridge.getSyncStatus` 等）不一致；`ReadingApi` 已声明 `mergeSyncSnapshot`，一旦替换 bridge 实现（Web/托管版、Storybook mock）该调用会静默失效。
- **[low/maintainability]** `480` 重复代码：本文件有 12 处以上 `error instanceof Error ? error.message : String(error)`，以及高度雷同的 “set busy → try → catch 写 notice → finally 清 busy” 模板（makeBackup/exportLatestBackup/exportLibrary/importLibrary/exportDiagnostics/chooseSyncFolder/pushSync…）。另外 `removeBackup`、`testReadwiseToken` 缺少其它同类函数都有的 `if (backupBusy) return` 前置守卫，防护不一致。建议抽 `errorMessage(error)` 与 `runExclusive(key, fn)` 两个 helper，既减少重复也统一竞态守卫。
- **[low/style]** `934` 三元嵌套（三层）：模型列表提示文案用了 `a ? x : b ? y : z` 的嵌套三元，可读性差且违反项目规范。建议抽成组件内的 `modelListHint` 变量（if/else 或早返回）后再渲染。
- **[low/bug]** `1044` 文案与行为不一致：上方“显示高级设置”的提示写明「TTS、Readwise、价格、备份和应用锁默认收起」，但 Readwise Token 这一行没有加 `settings-advanced` 类，会在收起状态下常驻显示。请补上类名（或修正提示文案）。
- **[low/bug]** `1213` `void bridge.openBackupsDir()`（以及 `openDataDir`、`openSyncFolder`、`openRelease`）没有 `.catch`。尤其 `openRelease` 在主进程会校验 URL 白名单并抛错（electron/ipc.ts 的 `app:open-release`），失败时用户点了按钮毫无反馈，控制台出现 unhandled rejection。建议统一包一层带错误提示的调用函数。
- **[low/maintainability]** `1242` 备份标签这里又是嵌套三元（`item.label === 'A' ? … : item.label === 'B' ? … : item.label`），并且把中文 label 字符串当作比较键，后端一改文案这里就失效。建议用映射表 + 早返回封装。
- **[low/style]** `1373` 同样是嵌套三元：`updateResult ? (error ? … : hasUpdate ? … : …)` 在 JSX 里嵌套了三层条件，建议拆成独立渲染函数（如 `renderUpdateResult()`）或用 early-return 的局部变量，避免条件与 UI 混在一起。

### `src/components/ShareDialog.tsx`（10 条）

- **[high/bug]** `105` 用户编辑丢失风险 + 依赖不完整：这个 reset effect 会在 `notes?.length` / `book?.title` 变化时**无条件覆盖** title、body、quote、source、tags，而这些是用户正在手敲的内容。典型场景：弹窗打开期间父组件后台又生成/删除了一张卡片（`notes.length` 变化）或书本元数据刷新，用户已改好的文案会被静默重置，没有任何提示也无法撤销——这正是本项目要重点防的 renderer 侧丢编辑问题。另外依赖里用了 `note`/`book`/`notes` 完整对象，却只声明派生字段（eslint react-hooks 会告警，且 note 的 content/tags 变化不会同步）。建议：以显式的草稿标识（如 `note?.id` 或父层传入的 `draftKey`）作为唯一重置触发条件，并在 `dirty` 为真时跳过重置；同时这里遗漏了 `hideSource`/`hideTags`/`preview` 的重置，换笔记后旧笔记的「隐藏出处/标签」和旧预览会残留。
- **[medium/bug]** `28` i18n 失效：`t()` 依赖模块级 `locale`（i18n.ts 中在模块加载时从 localStorage 读取），因此这两个常量数组/字典在**模块首次 import 时**就把文案固化了。组件里虽然调用了 `useLocale()`，但它只触发重渲染，不会重新求值模块级常量。结果是：用户在应用运行期间切换语言后，模板名与提示语仍停留在启动时那种语言（例如启动为英文、之后切回中文，这里会继续显示英文），而其它 `t(...)`（在渲染期调用）会正确切换，同一块 UI 出现中英混杂。应改为在渲染期求值，例如 `const TEMPLATE_OPTIONS = useMemo(() => [...], [locale])` 或写成函数 `templateOptions()` / `templateHint(template)`，由组件调用。
- **[medium/maintainability]** `69` 两处问题：1) 这里嵌套三元（`initialTemplate ?? (note ? ... : ... > 1 ? 'deck' : 'book')`）违反「不允许嵌套三元」的规范，可读性差；2) 这段推导与下面 reset useEffect 里的那行完全重复（title/body/quote/source 同样在 useState 与 useEffect 各写一遍），属于典型的重复代码，任一处改动很容易漏掉另一处。建议抽成纯函数 `defaultTemplate({ note, book, notes, initialTemplate })` 和 `initialDraft(...)`，两处共用；并把 useState 改为惰性初始化 `useState(() => defaultTemplate(...))`，避免每次渲染都重算。
- **[medium/maintainability]** `130` localStorage key 以字面量重复出现三处（`'reading-notes-share-theme'` 在 readPreference 与此处、`'reading-notes-share-ratio'`、`'reading-notes-share-brand'` 各两份），一旦拼写不一致就会静默失效（读到一个 key、写到另一个 key），且没有任何类型/常量保护。建议抽成 `const STORAGE_KEYS = { theme: 'reading-notes-share-theme', ratio: ..., brand: ... } as const` 并共用；同理 `['paper','ink','sage']` 允许值也应导出为常量，而不是与 `ShareTheme` 类型并行维护。另：下面 `readPreference<'portrait' | 'square'>` 手写联合类型，已 import 的 `ShareRatio` 应直接使用。
- **[medium/performance]** `178` 两个问题：1) 性能——`toDataURL` 是同步在主线程做 PNG 编码，deck 模板是长图（最多 12 条笔记，canvas 高度很大），产出的 base64 可达数 MB，且每次 input 变化（用户每敲一次标题/正文，防抖 80ms 后）都会重新编码并写入 state，触发整棵弹窗重渲染，输入时容易掉帧。建议改用 `canvas.toBlob()` + `URL.createObjectURL()`，并在 effect 清理里 `revokeObjectURL`；文本类输入可加大防抖或对 blob 做异步化。2) 状态一致性——渲染失败时这里只 `setError`，`preview` 仍是上一版图片，而底部「复制图片 / 保存 PNG」按钮依旧可用（`disabled={!preview || busy !== null}`），用户会把与当前编辑不一致的旧图导出出去。建议在开始重排时把 preview 标记为 stale（或清空），stale/error 时禁用导出按钮。
- **[medium/bug]** `286` AI 优化会直接覆盖用户已编辑的内容且无撤销：`setTitle(result.title)` + `setBody(result.points.join('\n'))` 是破坏性写入，用户手写的标题/正文会被模型输出整体替换，界面上没有 diff 预览、确认或「撤销」入口；对以本地数据为唯一来源的应用来说这是内容丢失点。另外该异步流程没有取消/卸载保护：若期间 reset effect 触发（换笔记）或弹窗关闭，迟到的 `result` 仍会写回 title/body/points，造成串数据。建议保留原值快照提供「撤销」，并用 ref/AbortController 守卫在途请求。
- **[medium/maintainability]** `351` 四个分支的模板字段表单用嵌套三元串联（`template === 'deck' ? ... : template === 'book' ? ... : template === 'quote' ? ... : ...`），违反「不允许嵌套三元」，且每新增一个模板都要改这条链；建议抽成 `renderTemplateFields()`（按模板 switch 提前 return）或 `Record<ShareTemplate, () => JSX.Element>` 映射。顺带：下面 book 分支与默认分支的 body `onChange`（`setBody(...)` + `setPoints(null)`）逻辑重复且缩进错乱（缩进跳回 18 列），应提取成 `onBodyChange` 复用并统一缩进。
- **[low/maintainability]** `195` 错误信息直接抛给 UI：`err instanceof Error ? err.message : String(err)` 会把 IPC / 模型层的原始英文报错（可能包含路径、provider 名称等内部细节）原样渲染到 `role="alert"` 里，既不符合「面向用户的友好提示」要求，也在这段文件里重复了 4 次（copyImage / saveImage / copyText / 优化按钮）。建议抽一个 `toUserError(err, fallback)` 工具，按操作类型给出中文提示（如「复制失败，请重试」），并把原始信息 `console.error` 或写入日志。
- **[low/bug]** `315` 重复翻译查找：`option.label` 已经是 `t('金句卡')` 的结果，这里再套一层 `t()`，等于用「已翻译的文案」当 key 去查词典。目前在中文下侥幸可用（`t` 直接返回原串），但语义错误且掩盖了上面模块级求值导致的文案冻结问题。修正方式：常量表只存中文原文作为 key，在此处（渲染期）调用一次 `t(...)`；或直接去掉这层 `t()`。
- **[low/maintainability]** `357` 文案里硬编码了业务数字 12，与 `share-card.ts` 中 `renderDeck` 的 `.slice(0, 12)` 是两处独立维护的魔数，一旦渲染上限调整这里就会说谎；应导出共享常量（如 `MAX_DECK_NOTES`）再插值。另外这句话被拆成 `{t('已选')} {count} {t('张笔记…')}` 三段，翻译时无法调整语序/量词，项目已提供 `countUnit` 处理这类数量文案，建议改为整句 key + 占位。

### `src/components/Skeleton.tsx`（4 条）

- **[medium/bug]** `53` 可访问性问题：`role="status"` 会覆盖 `<main>` 的隐式 landmark 角色，导致加载期间页面丢失「主内容区（main）」语义，屏幕阅读器用户无法用 landmark 快捷方式定位正文；同时把整页骨架塞进 `role="status"` 实时区域，任何子节点重渲染都可能被当作状态文本播报（这里靠给每个子块加 `aria-hidden` 兜住，属于比较脆弱的写法）。建议 `<main>` 只保留 `aria-busy="true"`，把 `role="status"` 收到内部的 `LoadingLabel` 容器上。同样的问题存在于本文件其余以 `<main>` 为根并带 `role="status"` 的骨架（WeeklySkeleton / NotesSkeleton / MapSkeleton / ContentSkeleton / LabSkeleton / ComposeSkeleton），可一并抽成一个统一的 wrapper 组件修复。
- **[low/maintainability]** `5` 重复代码 / 缺少入参校验：这里和 `SkeletonRows` 都手写了同一段 `base${className ? ` ${className}` : ''}` 拼接逻辑（`ComposeSkeleton` 里还有第三处 `sk-article-line${...}` 同类拼接），建议抽一个 `joinClass(base, className)` 或引入 `clsx` 统一处理。另外 `rows`/`count` 完全由调用方决定且无上限，若将来从数据（如列表长度）推导行数，会一次性渲染成千上万个带 shimmer 动画的节点，建议 `Math.max(0, Math.min(rows, 上限))` 做一次收敛。
- **[low/maintainability]** `26` 硬编码 & 隐性耦合：默认 `count = 14` 与 `heights` 数组长度 14 是「魔数对」，二者必须手工保持一致（改数组忘了改默认值就会出现柱形重复或空缺）；且 `heights` 声明在组件体内，每次渲染都重新创建。建议把常量提到模块顶层（`const CHART_HEIGHTS = [...] as const`），默认值写成 `count = CHART_HEIGHTS.length`，并在注释里说明这组高度只是视觉占位节奏。
- **[low/maintainability]** `354` 死代码：`ViewSkeleton` 在整个仓库中没有任何引用（`src/App.tsx` 只导入了 Compose/Content/Lab/Map/Notes/Stats/Weekly 七个骨架），但对应的样式 `.view-loading-shell`/`.view-skeleton*`（270-deep-components.css 第 485 行起，注释写着“博客视图兜底：用页面骨架代替一行‘正在加载’文字”）已经落地，说明是接线路径没走完。请确认意图：要么在 ManualView / 嵌入面板等兜底分支真正使用它，要么连同专属 CSS 一起删除，避免留下无人维护的占位实现。

### `src/components/SplitBookDialog.tsx`（5 条）

- **[medium/bug]** `32` 依赖数组里包含 `options`（`useMemo` 结果，`chapters` 引用一变就是新对象），导致对话框打开期间只要章节列表被刷新（保存笔记、隐藏/恢复章节、`refreshBook` 等），就会把用户已选的拆分章节和**已手动编辑的新书书名**一起重置为默认值，属于典型的“渲染层状态丢失用户输入”问题。建议只在 `open`/`book.id` 变化的瞬间做一次初始化，后续仅修正失效的选项值。
- **[medium/bug]** `39` 这里传入的初始聚焦选择器 `'select'` 永远不会命中：本组件用的 `Select` 是自绘组件（渲染 `<button class="ui-select-trigger">` + portal 弹层，见 src/components/Select.tsx），DOM 中没有原生 `<select>`。于是 `useDialogFocus` 会退回到 `[data-autofocus]` → 第一个可聚焦元素，也就是头部的「关闭 ×」按钮，键盘用户直接回车等于关闭对话框，而不是操作表单。
- **[low/bug]** `21` 选项编号直接用数组下标 `index + 2` 推算，且未过滤 `hidden` 章节：`chapters` 里包含封面/目录/广告等被隐藏的章节，而侧边目录（ChapterList）等界面用的是 `visibleChapters`，两边编号会错位，用户按“02”去选可能选到与预期不同的章节；同时也没有按 `idx` 排序，依赖父组件传入顺序。建议与目录保持一致（过滤 hidden，并优先使用 `chapter.idx` 生成序号）。
- **[low/maintainability]** `47` 默认书名 `${book.title} · ${t('下篇')}` 在初始化的 `useEffect` 与 `split()` 中重复书写两份，两处一旦措辞/格式调整不同步就会出现「界面显示默认名」与「实际落库名」不一致。建议提取为组件内的常量复用。
- **[low/bug]** `83` 提交过程中（`busy` 为 true）书名输入框与章节下拉仍可编辑，但请求参数已在点击时捕获，用户此时的修改会被静默丢弃，容易误以为改名生效。建议与右上角关闭按钮一样在 `busy` 时禁用。

### `src/components/StatsView.tsx`（14 条）

- **[medium/bug]** `152` 书名截断按“字符数 18”估算，但进度条从 x=360 开始，留给标题的宽度只有 280px。在 22px 宋体下 18 个中文字符宽约 396px，会直接压到进度条/数值区域，导出图片出现文字重叠。建议用 `ctx.measureText` 逐字回退到不超出 280px，或把上限降到 12 个字符左右。
- **[medium/maintainability]** `190` 徽章图片把里程碑写死为 `[7, 30, 100]`，与页面渲染使用的 `STREAK_MILESTONES`（从 lib 导入）形成两份真值；且 `y = 320 + index * 230` 的版面也是按恰好 3 项算的，未来 lib 增加/减少里程碑时，页面会更新但导出图会静默不一致甚至溢出画布。建议直接 `STREAK_MILESTONES.forEach(...)`，并按 `STREAK_MILESTONES.length` 计算纵向间距。
- **[medium/bug]** `250` `summary` / `heatmap` / `month` / `year` 都用 `useMemo(..., [])` 只在挂载时读一次，`aiUsage` / `noteQuality` 也只在挂载时拉取一次，组件内部没有任何“失效刷新”机制。具体后果：用户点“存为本周复盘笔记”写入新笔记后，“笔记质量”的笔记总数仍是旧值；期间若发生同步合并（reading-stats 支持远端 merge）写入新的阅读记录，所有统计数字都不会更新。建议把这两个 IPC 拉取抽成 `refreshStats()`，在保存复盘成功以及收到数据变更事件后重新调用。
- **[medium/bug]** `332` 两处问题：1) `copyText` 走 IPC，剪贴板写入失败时 Promise 会 reject，这里没有 `catch`，既产生未处理的 rejection，也让用户完全得不到反馈（违反“异步必须有错误处理并给出友好提示”）。2) `window.setTimeout` 未在卸载时清理，连点会产生多个重叠定时器且组件卸载后仍触发 setState。建议改为 `try/catch` + `setNotice`，并把 timer 存到 ref 以便清理。
- **[medium/style]** `416` 这里是四层嵌套三元，违反“不允许嵌套三元”的规范；同时 300/900/1800 秒是热力图分级业务阈值，硬编码在 JSX 里，和 `src/lib/reading-stats.ts` 中已有的统计口径分散在两个文件。建议抽成模块级纯函数 `heatLevel(seconds)`，阈值以命名常量（或 lib 导出）形式定义。
- **[medium/bug]** `467` 分享徽章复用了 `imageBusy = 'month'` 这个状态值，导致生成徽章期间“导出月图”按钮的文案被替换成“正在生成图片…”，用户会误以为月图正在导出。建议把状态类型扩展为 `'month' | 'year' | 'compare' | 'badge' | null` 并在此处使用 `'badge'`；同时这段 try/catch/finally 与 `exportImage` 高度重复，可抽成 `runImageExport(label, () => dataUrl, fileName)` 复用。
- **[medium/performance]** `632` 在 `year.months.map` 的循环体内每次迭代都重新遍历 24 个月来求 `max`（12 次重复计算），应像 `maxYearMonth` 一样提到循环外用 `useMemo` 计算一次。另外这里回调参数命名为 `month`，遮蔽了组件作用域里由 `getReadingMonth(offset)` 得到的 `month`，极易误读，建议改名 `item`。
- **[low/bug]** `30` `formatTokens` 没有做非有限值保护：`Math.round(NaN)` → `NaN`，`Math.max(0, NaN)` 仍是 `NaN`，最终渲染出 “NaN”。上游 `bridge.getAiUsage` 的数据来自 IPC/DB，字段缺失时可能为 `undefined`/`NaN`。同文件的 `formatCost` 已有 `Number.isFinite` 判断，建议保持一致。
- **[low/style]** `55` 三元表达式嵌套（`compare ? : year ? :`），违反评审规范“不允许嵌套三元”。这段副标题逻辑在文件里其实出现了三次（此处、`exportImage` 的文件名、`total/label` 计算），建议抽一个 `subtitleFor(mode)` 之类的辅助函数，用 `if/else` 或映射表返回。
- **[low/maintainability]** `64` `cards`（今日/本周/本月/累计）这段数据在 `drawStatsImage` 和组件渲染中完全重复了一遍，一旦指标口径调整很容易只改一处导致 UI 与导出图不一致。建议提取模块级函数 `buildSummaryCards(summary, monthLabel)` 供两处共用。
- **[low/style]** `279` 文件名同样使用了嵌套三元（compare/year/month），可读性差且违反规范。建议用小型映射或 `if/else` 计算 `name`。
- **[low/maintainability]** `295` “本周实际阅读天数”这段逻辑（`summary.days.slice(-7).filter(d => d.seconds > 0).length`）在 JSX 的“本周复盘”段落里又原样写了一遍，建议提取为 `weekActiveDays` 变量或 lib 函数，保证复盘 Markdown 与界面显示口径一致。
- **[low/bug]** `393` 用混合类型元组数组会让 TS 推断成 `(string | number)[][]`，因此下面不得不写 `setHeatmapDays(days as number)` 这种断言来绕过类型检查——一旦有人调换元素顺序，编译器完全无法发现。建议声明成 `const HEATMAP_RANGES: ReadonlyArray<{ days: number; label: string }>`，去掉 `as` 断言。
- **[low/other]** `430` 里程碑解锁阈值 7 被硬编码在这里，而里程碑定义已由 `STREAK_MILESTONES` 统一维护；同理下方 `drawBadgeImage` 里也写死了 `[7, 30, 100]`。建议改成 `summary.longestStreak >= STREAK_MILESTONES[0]`，避免 lib 调整阈值后徽章入口逻辑与展示不一致。

### `src/components/TaskCenter.tsx`（9 条）

- **[medium/bug]** `57` **i18n 缺陷：模块顶层固化翻译 + 二次翻译**

`STATUS_LABEL` 在模块 import 时求值，此时 `t()` 读到的 `locale` 被永久固化（见 src/lib/i18n.ts：`t()` 依赖模块级 `locale`）。运行时 `setLocale()` 切换语言只会让本组件通过 `useLocale()` 重渲染，但 `STATUS_LABEL` 不会重算：

- 若加载时 locale 为 `en`，`STATUS_LABEL` 的值已是英文串，渲染处 `t(STATUS_LABEL[task.status])` 是“翻译已翻译的字符串”，EN 词典查不到英文 key 会原样回退；此时用户切回 `zh`，界面其他文案变中文，而状态标签仍是英文。

建议 `STATUS_LABEL` 只存中文原文（即 i18n key），翻译只在渲染处发生一次。
- **[medium/bug]** `73` **useEffect：静默吞掉错误 + 无注释魔法数字 + 数据不刷新/不清理**

1. `.catch(() => undefined)` 把 IPC 失败完全吞掉，用量区直接不渲染，用户无法区分“今天确实没有用量”和“加载失败”，不符合“异步必须有可理解的错误提示”的要求（本文件也没有任何降级 UI）。
2. `getAiUsage(1)` 的 `1` 表示“最近 1 天（今日）”，是业务相关的魔法数字，应提取常量或加注释。
3. 依赖只有 `open`：面板保持打开期间不会刷新；关闭时也没有 `setUsage(null)`，重新打开会先闪现上一次的数据再被覆盖。

建议：catch 中设置 `usageError` 状态并在 UI 给出提示；在 `!open` 的清理逻辑里重置 usage；如需要定时刷新，补充 interval + 清理。
- **[medium/maintainability]** `110` **“已结束”判定存在两套互相矛盾的逻辑**

上方 `finished` 用白名单 `done | error | cancelled` 统计，而“清除已结束”按钮用黑名单 `status !== 'running' && status !== 'paused'` 挑选任务。二者语义等价只是巧合：`BackgroundTask['status']` 一旦新增状态（例如 `pending`），按钮会把未结束的任务一并 dismiss（还会连带触发父组件的 `bridge.dismissAiJob`），属于潜在的数据/状态误删。同时把过滤 + 批量副作用写在 JSX 内联回调里可读性差、难以测试。

建议复用同一份判定（提取 `isFinished(status)` 或直接用已算好的 `finished` 列表），并把处理逻辑提取成命名函数。
- **[medium/bug]** `167` **未校验的外部数据直接解引用，可能导致整个面板渲染抛错**

`tasks` 的最终来源是 `useTasks.loadBackgroundTasks()`，它把 `localStorage` 里 `JSON.parse` 出来的对象用 `item is BackgroundTask` 直接断言，没有校验嵌套字段。因此历史/旧版本记录里完全可能出现 `task.retry` 存在但 `retry.chapterIds` 为 undefined 的情况，这里 `task.retry.chapterIds.length` 会抛 `Cannot read properties of undefined`，直接让 TaskCenter 渲染崩溃（进而影响整页 UI）。

同理 `usage.totalTokens / totalCost` 也是 IPC 返回后未校验的数值，`toFixed` 遇到 undefined 会抛错，建议在 `formatTokens/formatCost` 入口做 `Number.isFinite` 兜底。
- **[low/other]** `91` **aria-live 作范围过大**

`aria-live="polite"` 加在最外层容器上，覆盖了展开面板里整个任务列表（进度数字、失败章节列表等）。轮询更新会让读屏反复朗读整块内容。建议只把 aria-live 放在真正需要播报的状态摘要（例如展开/收起时的“N 个任务进行中”文本）上，并给按钮补 `aria-controls` 指向面板 id。
- **[low/style]** `100` **嵌套三元表达式（review 规范明确禁止）**

`running > 0 ? ... : finished > 0 ? ... : ''` 是嵌套三元，叠加在模板字符串里可读性很差；另外英文下单复数未区分（本文件已有 `countUnit(count, many, one)` 可用，见 src/lib/i18n.ts）。建议提取一个 `summarySuffix()` / render 辅助函数返回字符串。
- **[low/bug]** `143` **失败章节 key 可能重复**

`failures` 是按章节累积的（重试后同一章节可能再次失败并被追加入列表），以 `failure.chapterId` 作为唯一 key 会产生重复 key，导致 React 复用错行、删除时渲染残留。建议使用 `chapterId + index` 组合 key，或在数据层保证去重。
- **[low/bug]** `152` **进度百分比未限幅**

`percent` 直接来自 `done / total`，若上游统计异常（done > total）会算出 >100% 的宽度，`width: "130%"` 会突破 `.progress-track` 造成视觉溢出。建议 `Math.min(100, Math.max(4, percent))`；同时这里的 `4`（最小可见宽度）建议提取常量并注释意图。
- **[low/style]** `171` **嵌套三元表达式（review 规范明确禁止）**

重试按钮文案是 `paused ? ... : compose ? ... : ...` 三层嵌套三元，且与上方 `task.retry.kind === 'compose'` 判定交织在一起，后续新增 kind（如 translate/import）很容易漏改。建议提取为命名函数（如 `retryLabel(task)`）用 switch/查表返回文案。

### `src/components/TextDiffDialog.tsx`（7 条）

- **[medium/documentation]** `41` 副标题声称「只比较文本内容，不修改任何版本」，但当调用方传入 `onApply`（BookCompose 的 `applySectionRewrite`、Reader 的 `applyCodeFix`）时，底部的「应用改写/应用修复」按钮确实会写回内容，文案与行为自相矛盾。对本地笔记/稿件数据来说，这种「承诺只读却可写」的提示容易误导用户，建议按 `onApply` 是否存在切换说明文案。
- **[medium/documentation]** `55` 提示文案与实际渲染结构不一致，会误导用户。样式表 `src/styles/140-compose-share.css` 中 `.diff-line` 是 `display: flex` 的单列（unified diff）布局，只有一列正文加一个 `+`/`−` 前缀符号，并没有「左侧改写前、右侧改写后」的双栏对照。用户按此提示理解 diff 结果时可能把 `−` 行误读成「左侧栏内容」。建议改为与单列内联 diff 相符的描述（`VersionDiffDialog.tsx` 中的同款文案也有同样问题）。
- **[medium/performance]** `59` 差异正文按行全量渲染，没有任何上限或虚拟化。`before`/`after` 来自整篇成稿或章节正文（BookCompose 的 `compareDiff` 是「模型 A vs 模型 B」的长文对比），几千到几万行时会一次性创建同等数量的 DOM 节点与字符串拼接（`is-${line.kind}`），打开对话框、切换模型时主线程会明显卡顿甚至掉帧（`diffText` 的 `useMemo` 只保护了计算，保护不了渲染）。建议至少做折叠/分段渲染（例如把连续 `same` 行压缩为「N 行未变」占位，或首屏只渲染窗口内行数、滚动时增量加载），并考虑用 `React.memo` 包裹本组件，避免宿主组件（Reader/BookCompose 有大量 state）每次重渲染都重绘整份 diff。
- **[medium/style]** `61` 这里使用了嵌套三元表达式（`'add' ? … : 'remove' ? … : …`），违反项目规范中「不允许嵌套三元」的要求，且 kind→符号的映射与上一行的 `is-${line.kind}` 一起属于重复的展示逻辑，`VersionDiffDialog.tsx` 里还有一份完全相同的写法。建议在模块顶层用映射表替换，并导入 `DiffLine` 类型：
```ts
import type { DiffLine } from '../lib/text-diff.js'
const DIFF_SIGN: Record<DiffLine['kind'], string> = { add: '+', remove: '−', same: ' ' }
```
- **[low/maintainability]** `16` 本组件的弹窗骨架、`version-diff-stats` 统计条、以及 diff 行渲染循环与 `VersionDiffDialog.tsx` 几乎逐行重复（仅文案与数据来源不同），后续修改样式类名或 `kind` 语义时极易只改一处而产生不一致（本次的嵌套三元、错误提示文案就是两处同时存在的问题）。建议把 diff 列表与统计条抽成共享组件（如 `src/components/DiffBody.tsx`，接收 `lines`/`stats`），两个对话框只保留各自的头部与底部。
- **[low/other]** `58` 该可滚动区域是 `role="region"` 且内容超出高度时靠滚轮滚动，但没有 `tabIndex`，键盘/读屏用户无法聚焦并滚动它（WCAG 2.1.1：可交互区域需可键盘操作）。同时 `stats` 已经显示了大量未变行，建议给容器加上 `tabIndex={0}`，使 Tab 循环（`useDialogFocus` 的 FOCUSABLE 选择器已包含 `[tabindex]`）也能进入正文。
- **[low/bug]** `73` 缺少「无差异」状态处理：当 `before === after`（AI 返回未变化的文本、或重复点击对比）时，`stats.added/removed` 均为 0，但「应用改写」按钮仍然可点，调用方会照常执行一次无意义的写回（如 `bridge.applyCodeFix`）；而当 `before`/`after` 都为空串时 `lines` 为空，正文区域会呈现空白且无任何提示。建议在没有增删行时禁用或隐藏应用按钮，并补一个空态（可参考 `VersionDiffDialog` 的 `version-diff-empty`）。

### `src/components/TopBar.tsx`（4 条）

- **[medium/bug]** `76` **Bug（空值渲染）**：`settings` 的类型是 `SettingsView | null`，且 `src/App.tsx:142` 中初始值就是 `null`（需等 IPC 返回）。此时 `settings?.demo` 为 falsy，会走模板分支，`preset?.label ?? settings?.provider` 与 `settings?.model` 都是 `undefined`，顶栏模型胶囊会短暂显示 “undefined · undefined”，用户会误以为配置异常。建议先做 `settings` 空值判断给出占位文案。
- **[medium/maintainability]** `94` **可维护性（重复条件）**：`book && !notesActive && !mapActive && !labActive && !composeActive && !contentActive` 这段「当前处于本书阅读视图」的判断在本组件内重复出现（外层 `book || notesActive || ...` 也是同一组布尔的取反），而 `!coreMode` 又重复判断了三次；后续新增一个视图（例如 stats/weekly）很容易漏改其中一处导致顶栏状态不一致。建议抽成语义化变量复用。
- **[medium/bug]** `97` **逻辑缺陷（书名丢失）**：这里把「是否可重命名」和「是否显示书名」两件事耦合在同一个条件里——一旦调用方没有传 `onRenameBook`（该 prop 是可选的，本组件作为通用组件无法保证调用方一定传），整条书名就不渲染了，顶栏只剩「书架」按钮，用户无法确认当前在哪本书里。应为不可重命名的场景提供纯文本回退。
- **[low/other]** `184` **可访问性 + 交互完整性**：`role="menu"` / `role="menuitem"` 语义要求配套的键盘交互，但这里只实现了 Escape 关闭：缺少方向键在菜单项之间移动、打开时焦点未移入菜单、关闭后焦点未回到「更多」触发按钮（`useEffect` 里的清理只是移除监听器）。此外该菜单只放了「显示全部功能」，被 `!coreMode` 隐藏的「AI 内容库 / 知识地图 / AI 工具」在核心模式下完全没有入口，而用户通过命令面板（App.tsx 的 `case 'map'` / `'lab'`）仍可能进入这些视图，此时 `mapActive`/`labActive` 为 true 但顶栏既无按钮也无高亮，视图状态与顶栏不一致。建议把这些项作为 menuitem 收录进「更多」，并按需补充 `aria-activedescendant`/方向键处理，或改用无 menu 语义的下拉面板。

### `src/components/VersionDiffDialog.tsx`（5 条）

- **[medium/bug]** `25` **派生 state 的反模式（props→state 只在挂载时取初值）**：`otherId` 用 `others[0]?.id` 初始化，之后 `versions` 变化（父组件 `ContentView` 有定时刷新/`refreshTick`，删除或新增版本时 `diffVersions` 可能更新）不会同步这个 state。此时 `others.find(...) ?? others[0]` 会静默把用户的选择重置回第一个版本，用户切换对比版本的选择丢失；同时 `Select value={other.id}` 展示的值与内部 state `otherId` 不一致（受控组件的显示值并非 state 本身），后续维护很容易踩坑。建议 state 只记录“用户是否显式选择过”（初值 `null`），并让 `other` 也参与 memo 依赖；若确实要在列表变化时保留选择，可在 `versions` 变化时对失效 id 做显式处理而不是静默兜底。
- **[medium/performance]** `27` **渲染期同步执行重量级 diff，且 memo 依赖是对象引用**：`diffText` 是 O(n×m) 的 LCS（`text-diff.ts` 允许到 4_000_000 单元格，即一次分配约 16MB 的 `Uint32Array` 并跑满双层循环），`contentToMarkdown` 也会拼接整章 Markdown，这些都在 render 阶段的 `useMemo` 里同步完成。由于依赖是 `current`/`other` 对象引用，而父组件 `ContentView` 的 `selected` 是由 `items.find(...)` 派生的，列表每次刷新都会产生新的对象引用，即使文本内容完全没变也会重跑整篇 diff，导致对话框打开时周期性长时间冻结 UI。建议：先按内容字段 memo 出两侧 Markdown 字符串，再以字符串作为 diff 依赖；对超长内容考虑延迟/分帧（如 `useDeferredValue`）计算或给出“计算中”提示。
- **[low/other]** `16` **时间格式化的两条分支不一致**：合法时间走本地时区格式化，非法/空值分支直接 `value.slice(0, 16)` 输出原始 ISO 串（很可能是 UTC，且空字符串时会返回 `''`，使下拉选项变成以 ` · ` 开头、完全看不到时间）。同一个下拉里两种口径会让用户误读版本先后顺序。建议对无效值给出统一占位文案，并在注释里说明回退假设。
- **[low/bug]** `34` **背景关闭未区分鼠标按键/落点**：`onMouseDown={onClose}` 对右键、中键同样触发（浏览器右键也会派发 `mousedown`），用户在遮罩上右键（例如想复制差异文本）会直接关掉对话框；此外从内容区拖拽选择文本、鼠标按下落在遮罩上时也会误关。建议只在左键且按下目标就是遮罩本身时关闭。
- **[low/style]** `79` **两处问题**：1) `line.kind === 'add' ? ... : line.kind === 'remove' ? ... : ...` 属于嵌套三元表达式，违反项目规范，建议抽成组件外的常量映射 `DIFF_SIGNS: Record<DiffKind, string>`；2) 以数组下标 `index` 作为 key，切换对比版本时 `lines` 整体变化，上万个节点的列表按下标复用会做大量无谓的属性 diff（且未来若给行加入展开/折叠等行内状态会直接错乱），建议 key 至少包含行类型与内容指纹。

### `src/components/WebDavPanel.tsx`（11 条）

- **[high/bug]** `118` `busy` 只在打开确认框之前检查，而 `setBusy(name)` 是在用户点「确认」之后才执行。也就是说在确认框停留期间 `busy === null`，「保存并测试」「推送到 WebDAV」以及其它快照行的按钮全部可点击。若此时用户触发了推送，随后又确认本恢复操作，就会出现「整库被远端快照覆盖 + 推送正在读取/打包本地数据 + 800ms 后 reload 中断推送」的并发场景，存在把即将被覆盖的旧数据推到远端、或推送半途而废留下不一致快照的风险（这是数据丢失向的问题）。

建议：在弹出确认框之前就占住 busy（如 `setBusy('confirm')`），并在用户取消时释放：
```ts
if (busy) return
setBusy('confirm')
const confirmed = await confirmDialog({ ... })
if (!confirmed) { setBusy(null); return }
setBusy(name)
```
- **[medium/bug]** `41` 这里无条件拉取远端列表并设置 `remoteNew`，没有判断 `next.checkOnStartup`。而主进程 `runWebDavStartupTasks()` 是 `if (view.checkOnStartup)` 才检查远端。结果即使用户关掉「启动时检查远端更新」，本面板挂载时仍会发起 PROPFIND 并弹出「远端有新的同步快照」提示，设置项在渲染层形同虚设（也造成不必要的网络请求）。

建议：只在 `next.checkOnStartup` 为真时才请求列表；或者明确注释说明该开关只控制主进程的系统通知，避免行为不一致。
- **[medium/bug]** `49` `getWebDavConfig()` 失败被完全吞掉：`config` 保持 null、`url` 保持空串，用户看到的是「什么都没配置」的空白界面，无法区分「未配置」和「读取/IPC 失败」，也不会有任何重试入口。同理内部 `listWebDavSnapshots().catch(() => undefined)` 静默失败会让快照列表为空而误导用户以为远端没有快照。

建议：把失败信息通过 `setNotice(...)` 暴露给用户，至少给出「读取 WebDAV 配置失败，请重试」这类可操作提示。
- **[medium/maintainability]** `64` `remoteNew` 的推导逻辑（取 `items[0]?.createdAt` 与 `next.lastPullAt || next.lastPushAt || ''` 做字符串比较）在 useEffect 与 `saveAndTest` 中重复了一遍，且依赖 ISO 字符串的字典序比较——一旦 `lastPullAt/lastPushAt` 的时间戳格式或时区与 `createdAtFromName()` 还原出的格式不一致（如带/不带毫秒、带偏移量），比较结果会静默出错，直接影响「远端有更新」这一关键提示的准确性。

建议：抽成 `function computeRemoteNew(createdAt: string | undefined, cfg: { lastPullAt?: string; lastPushAt?: string }): boolean`，内部用 `Date.parse` 归一化后比较数值，两处复用。
- **[medium/bug]** `80` `pushWebDavSnapshot` / `pushWebDavNotesSnapshot` 在主进程里会 `setWebDavMeta({ lastPushAt: ... })`，但这里推送成功后只更新了 `snapshots`，没有刷新 `config`。因此「上次推送」提示在推送后仍显示旧值（要等到下次「保存并测试」或重启才更新），用户会误以为推送没生效；同时后续任何基于 `config.lastPushAt` 的判断都建立在陈旧数据上。

建议：推送成功后重新拉取配置，并复用统一的 `remoteNew` 计算。
- **[medium/bug]** `131` `window.setTimeout` 的返回值没有保存，也没有在组件卸载时 `clearTimeout`。如果用户在 800ms 内切走设置页/关闭该面板（或触发了路由卸载），reload 依然会执行，导致渲染层正在编辑但未保存的内容（笔记草稿、口令输入等）被强制刷新丢失；反过来，这个定时器也让 `setBusy(null)`/`setNotice` 的清理逻辑与真实页面生命周期脱节。

建议：用 `useRef` 持有 timer，并在 `useEffect` 的 cleanup 中 `clearTimeout`；或改用带「立即重载」按钮的提示条，把刷新主动权交给用户。
- **[medium/bug]** `147` 删除分支存在两处状态问题：
1) 相比其它 async 函数缺少 `setNotice(null)`，如果上一次操作失败留下了红色提示，删除成功后旧提示仍挂着，看起来像「删除失败」。
2) 删除成功后未清理 `inspection`、未重算 `remoteNew`：被删除的正是当前「比较」结果对应的快照时，比较面板继续展示一份已不存在的远端快照统计；删除的是最新快照时，`remoteNew` 也不会回滚，提示持续误导。

建议：删除成功后 `setNotice(null)`、`setInspection(null)`，并基于刷新后的列表与最新 config 重算 `remoteNew`。
- **[medium/security]** `164` WebDAV 地址输入框对 scheme 没有任何校验或提示，用户填入 `http://` 时，用户名与密码（含应用专用密码）会以 Basic Auth 明文跨网络发送，而这份凭据还会被持久化到设置里。这里的 placeholder 虽给了 https 示例，但没有拦截/警示能力。

建议：在 `saveAndTest` 前解析 `new URL(url)`，非 `https:` 时给出明确风险确认（或直接拒绝），顺带 `trim()` 并去掉多余尾斜杠，避免远端路径拼接歧义。
- **[low/other]** `11` `formatTime` 固定使用 `'zh-CN'` 与 `hour12: false`，但本组件所有文案都走 `t()` 做 i18n。当界面切换到非中文语言时，时间格式仍强制中文习惯，与其它页面的日期展示不一致，属于隐式硬编码。

建议：使用当前 locale（如 `i18n` 暴露的活动语言或 `undefined` 交给 `toLocaleString()` 按运行时语言格式化）。
- **[low/documentation]** `20` 'ThinRead' 这个远端目录名在初始 state 与下方 placeholder 中各硬编码一次，属于业务默认值（需与主进程 `PREFIX`/默认配置保持一致）。一旦默认目录调整，两处容易漏改且可能与 `getWebDavConfig()` 返回的默认值不一致。

建议：提取 `const DEFAULT_WEBDAV_REMOTE_PATH = 'ThinRead'` 并在两处引用（URL placeholder 同理）。
- **[low/style]** `53` `error instanceof Error ? error.message : String(error)` 加 `setBusy(...)/setNotice(null)/try...finally` 的组合在本文件里重复了 6 次（含本处），任何一处漏写 `setNotice(null)` 或 `setBusy(null)` 都会产生状态残留（如 remove 已出现该问题）。

建议抽一个统一的执行包装器，集中处理 busy 键、错误文案与 finally：
```ts
async function run<T>(key: string, fn: () => Promise<T>, onDone?: (v: T) => void): Promise<void> {
  setBusy(key); setNotice(null)
  try { onDone?.(await fn()) } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) } finally { setBusy(null) }
}
```

### `src/components/WeeklyReviewsView.tsx`（5 条）

- **[high/bug]** `28` IPC 失败被静默吞掉，用户会看到“还没有周复盘”的假象。`weekly:list` 出错（SQLite 句柄异常、主进程崩溃、preload 未注入等）时这里只把 `items` 置空，页面随后渲染空态文案「还没有周复盘。去统计页保存一份本周复盘吧。」，等价于告诉用户数据丢了，很可能诱导他们去统计页重新保存并覆盖已有复盘（ON CONFLICT(week) DO UPDATE）。建议增加 `error` 状态并区分“加载失败”和“确实为空”两种情况，同时提供重试入口。
- **[medium/bug]** `39` 年份列表与筛选条件不一致，同一条记录可能同时出现在两个年份下。`years` 以 `week` 前缀为准（仅在 `week` 为空时回退 `updatedAt`），而 `filtered` 用的是 `week.startsWith(yearFilter) || updatedAt.startsWith(yearFilter)` 的 OR 语义。由于 `isoWeekLabel()` 用的是 ISO 周编号（跨年归属），例如 2023-12-31 保存的记录 `week = '2024-W01'`、`updatedAt = '2023-...'`：它既会被 “2024” 命中，也会被 “2023” 命中，导致头部计数和列表与下拉选项自相矛盾。建议抽一个统一的取年份函数（放模块作用域，避免每次渲染重建），筛选时只按该函数的结果比较。
- **[medium/bug]** `49` 两处问题：
1) `copyReview` 没有 try/catch。调用方是 `void copyReview(item)`，`bridge.copyText` 的 rejection 会变成未处理的 Promise rejection，用户点了复制按钮后毫无反馈（`copiedId` 不会被设置，也没有错误提示），违反“异步函数必须做错误处理并给出友好提示”。另外在 Storybook/测试环境下 `window.api` 为 undefined，Proxy 的 `get` 会直接抛 TypeError，同样被 `void` 吞掉。
2) `window.setTimeout` 的句柄没有保存、也没有在卸载时 `clearTimeout`。连续复制不同条目时，前一次的定时器会提前把后一条的“已复制”状态清掉；组件卸载后定时器仍会触发 setState。建议用 ref 保存句柄并在 `useEffect` cleanup 中清理。
- **[low/performance]** `26` `slice(0, 200)` 与主进程重复且魔法数字硬编码：`electron/db-reading.ts` 的 `listWeeklyReviews(limit = 200)` 已经做了 `Math.min(Math.max(limit, 1), 500)` 的 clamp 并按 `updated_at DESC` 返回，渲染端再截断一次既无实际作用（属于冗余逻辑），又把业务上限 200 硬编码进了组件。更关键的是截断是静默的——用户看不到“仅展示最近 200 条”，会以为这就是全部历史（历史周复盘不可再生，属于易被误解的数据可见性问题）。建议共用一个 `shared/` 里的常量，并在截断发生时给出提示或提供分页/加载更多。
- **[low/maintainability]** `92` 摘要清洗逻辑不完整且包含魔法数字：`replace(/[#*\n]/g, ' ')` 只去掉了标题井号、强调星号和换行，列表符号 `-`/`>`、表格竖线 `|`、链接图片语法 `[x](y)` / `![...]`、围栏代码块 ``` 都会原样泄漏到单行预览里，观感较差；100 这个截断长度也是就地硬编码。另外复制全文时 `${item.title}\n\n${item.content}` 未对 `title`/`content` 做空值兜底，虽然类型声明为必填，但历史行（旧库/导入数据）可能为 null，届时 `.replace` 会直接抛错导致整页白屏。建议抽成模块级纯函数（便于单测）并做 `?? ''` 兜底。

### `src/components/XhsCarouselDialog.tsx`（10 条）

- **[high/bug]** `110` `error` 被当作「数据不可用」的信号参与排版计算：任何一次动作类失败（`saveAll` / `saveCurrent` / `copyCurrent` / `runCoverageAudit` 里都会 `setError(...)`）都会连带把 `plan` 置 null，进而让第三个 effect 清空 `previews`。后果是——用户点「保存当前页」时选了不可写目录、或书很长导致 `app:save-images` 因 `images.length > 100` 抛「图片列表无效。」，整册已渲染好的预览会被全部销毁、页码归零，必须重新排版。建议区分「数据错误」与「动作错误」：动作失败用独立的 `actionError` 状态展示，不要把 `error` 放进排版 effect 的清空条件（或只在 `notesLoadError` 时清空 plan）。
- **[high/performance]** `132` 排版 effect 的依赖里含 `title`/`brand`/`supplements`，而预览 effect 依赖 `plan` 对象身份，因此：1) 用户在封面标题、署名输入框里每敲一个字符，都会 `planXhsCarousel` 全量重算并新建 plan 对象，触发整册（长书几十页 1080×1440 PNG）重新 `toDataURL`；2) 首次加载时 `setTitle(next.title)` 让本 effect 再跑一遍，plan 被重新创建，等于首屏做了两遍全量渲染；3) `setIndex(0)` 会把用户正在浏览的页码重置回第 1 页（改署名/加补漏卡时同样丢页码）。建议：把 title/brand 输入做 debounce 或仅在 blur 时提交；自动补标题用 ref 记录「已自动填充的 scope+章节」以复用上一次 plan，避免多一次重算；仅当页数变化时才校正 `index`（交给第三个 effect 的 `Math.min` 逻辑），不要无条件归零。
- **[medium/bug]** `89` `scope === 'chapter'` 但 `selectedChapterId` 为 null 时（`chapterOptions` 全被 hidden/0 字过滤掉，或外部传入的 `chapterId` 不在可选项中）会退回加载全书笔记，随后 `planXhsCarousel` 仍收到 `scope: 'chapter'` + `chapterTitle: null`，于是「这一章的小红书图文」实际排版的是整本书的卡片，属于内容错配。建议：该场景下直接把 `notes` 置空并给出提示（强制切到 `scope === 'book'`），而不是静默降级成全书笔记。
- **[medium/bug]** `107` 依赖数组里的 `bookTitle` 与 `selectedChapter?.title` 在 effect 体内并未使用，属于多余依赖：章节标题被改名（例如 AI 排版回填章节名）或书名状态变化时，会重新拉取笔记并把 `title`、`titleTouched`、`notice`、`audit`、`supplements`、`plan`、`previews` 全部重置，用户手写的封面标题和刚加入的补漏卡会被静默丢弃。建议只保留 `[bookId, scope, selectedChapterId]`；如果确实需要章节改名后重取，也应保留 `titleTouched` 时不覆盖用户输入。
- **[medium/performance]** `155` 每页都转成整页尺寸（1080×1440）的 PNG dataURL 常驻内存，`previews` 几十页可达数十 MB base64 字符串；同时下方 `xhs-thumbs` 缩略图又把这些全尺寸 dataURL 再塞进一批 `<img>`，浏览器要重复解码同一张高清图，切换主题/重新排版时旧数组不会主动释放。建议：缩略图单独渲染低分辨率画布（或 `canvas.toBlob` + `URL.createObjectURL` 并在重建/卸载时 `revokeObjectURL`），大图只在当前页按需生成，其余页保留可重绘的 plan 索引即可。
- **[medium/maintainability]** `218` 这里把主进程 `electron/ai/xhs-coverage.ts` 的 `MAX_CHAPTER_CHARS = 10_000` / `MAX_TOTAL_CHARS = 36_000` 以及 `0.7` token 系数、`2_000` 输出预算、`12_000` 卡片上限硬编码复制了一份（且与提示文案里的「每章前 1 万字符、全书最多 3.6 万字符」重复三处）。后端一旦调整截断策略，这里的费用与规模预估就会静默失真，用户看到的估算 token 数与实际请求不符。建议把这些限额从 shared 层导出为常量（如 `XHS_AUDIT_LIMITS`）供主进程与渲染端共用。
- **[low/maintainability]** `61` `'reading-notes-share-brand'` 这个 localStorage 键在本文件读写两处出现，并与 `src/components/ShareDialog.tsx` 重复定义，属于跨组件共享的存储契约，拼写不一致就会静默丢失署名记忆。建议提取为共享常量（如 `src/lib/share-storage.ts` 里 `export const SHARE_BRAND_STORAGE_KEY`），并提供 `readBrand()/writeBrand()` 收敛 try/catch。
- **[low/bug]** `205` AI 起标题失败被写进 `notice`（渲染成 `inline-notice` 提示样式），而同文件其他失败路径都用 `setError` + `inline-error`/`role="alert"`；错误被降级成普通提示，既不利于用户识别，也不满足错误信息可访问性（notice 是 `aria-live="polite"` 的 status）。建议统一 `setError(...)`。另外上方 `slice(0, 14)`、`slice(0, 9000)` 是无注释的业务魔法数，建议提取为具名常量并加一行说明（取前 14 条、限制 9000 字符作为提示词上下文）。
- **[low/bug]** `300` 两个问题：1) 用户在系统目录选择框里取消保存（主进程返回 `saved: false`）或只写出一部分时完全没有任何反馈，界面停留在静默状态，用户会以为已保存；2) `result.count` 与 `previews.length` 可能不一致却仍按成功文案展示。建议 `else setNotice(t('已取消保存。'))`，并在 `result.count < previews.length` 时提示部分失败。
- **[low/style]** `360` 此处是三层嵌套三元（`loading ? … : coverage ? (concise && … ? … : …) : …`），下方预览区还有 `loading ? … : error ? … : !plan … ? … : (…)` 四层链，可读性与维护性都较差，也不符合项目「禁止嵌套三元」的约定。建议抽成组件内的计算函数，例如 `renderCoverageSummary()` / `renderPreviewPane()`，或用早返回的局部变量（`const coverageLabel = useMemo(...)`）后再单点渲染。

### `src/global.d.ts`（2 条）

- **[medium/bug]** `5` `api` 被声明为必选且非空，但实际运行时它只在 Electron 渲染进程且 preload 注入成功时才存在：`electron/preload.ts` 通过 `contextBridge.exposeInMainWorld('api', api)` 注入，而浏览器预览、Storybook、以及 `tsconfig.test.json` 覆盖的 node:test 环境里 `window.api` 可能是 `undefined`。当前声明会让 TS 认为它永远存在，调用点因此不会做判空——例如 `src/lib/bridge.ts` 里 `const api = window.api as unknown as Record<...>; api[property]` 在 `window.api` 未注入时会直接抛 `TypeError: Cannot read properties of undefined`（错误发生在用户交互链路而非启动期，难以定位）。建议将 `api` 声明为可选（`api?: ReadingApi`），并在 bridge 层集中做一次存在性校验并给出可读的降级提示（"主进程桥未就绪"），而不是让类型系统掩盖这个运行时前提。注意改为可选后需同步修正 stories 中直接赋值 `window.api` 的写法（可保留，赋值本身仍合法）以及 `bridge.ts` 的取值逻辑。
- **[low/maintainability]** `9` 两处可改进：1) 文件首行已有顶层 `import type`，该文件本身即为 ES 模块，末尾的 `export {}` 属于冗余语句，容易让读者误以为还需要它来避免全局脚本污染，建议删除（或加注释说明保留意图）。2) 这里是 Electron IPC 边界的关键类型入口，缺少说明性注释：应注明该属性由 `electron/preload.ts` 的 `contextBridge.exposeInMainWorld('api', api)` 注入、依赖 `contextIsolation: true` / `nodeIntegration: false`，且渲染层约定只能通过 `src/lib/bridge.ts` 访问而非直接读 `window.api`；同时可提醒 `api` 这个名字过于通用，若日后注入第三方脚本需避免命名冲突。

### `src/hooks/useBookTranslation.ts`（3 条）

- **[medium/bug]** `48` `running`/`progress` 完全依赖主进程推送的事件，切书或重新挂载时被无条件清零却不与主进程对账，会产生两类状态错误：
1. 全书任务仍在后台运行时切走再切回（或窗口刷新），此处把 `running` 置 false，Reader 里的入口按钮随之解禁，用户再点一次会走到 `electron/ipc.ts` 的 `previous?.abort()`，旧任务被中止并从头重跑，重复消耗 AI 额度与费用；
2. 反过来，如果 `book:translation:done` 因监听器注销窗口错过，`running` 会一直卡在 true，按钮永久禁用，用户无法重试。
建议挂载/切书时用 `bridge.listBackgroundTasks()` 查询 `kind === 'translate' && bookId === 当前书` 的任务快照来恢复 running/progress，而不是简单清零。
- **[low/bug]** `70` `event` 来自主进程序列化的 IPC 载荷，`failed` 在类型上虽为必填，但运行时缺字段（旧版本主进程/异常分支）会在这里抛 TypeError，导致后续 `notify` 不执行、错误提示丢失。跨进程数据建议做空值保护。
- **[low/maintainability]** `73` 一个句子被拆成两段 `t()` 再拼接，英文语序（"Whole-book translation: N chapters failed…"）无法由字典分别对齐，且 `N === 1` 时后面的片段仍是复数 chapters，读起来是错的。项目已有 `countUnit(count, many, one)` 正是为这种场景设计，建议整句做成一个 key（或用占位符替换），并配合 `countUnit` 处理单复数。

### `src/hooks/useBookshelf.ts`（8 条）

- **[high/bug]** `82` 并发竞态：`openChapter` 没有任何请求序号/取消保护，而调用方大量以 `void openChapter(...)` 触发（App.tsx 683/991/1005/1269、useReaderSession、useNavigation）。快速连点目录或连续翻章时，两次调用的 `await` 会交错：先发出的请求若后返回，会用旧章节覆盖 `setChapter` / `setReaderMarks`，并把 `currentChapterId / currentChapterIdx / progress` 写成旧章节的值（阅读器状态与已持久化进度错乱）。`finally { setLoadingChapter(false) }` 同样会被先完成的那次提前关掉 loading。建议用 `useRef` 维护自增 token，写入状态前校验 `token === latestRef.current`。
- **[high/bug]** `154` `refreshBook` 是全文件唯一没有错误处理的异步函数：`bridge.openBook` 走 IPC 可能 reject（文件被移动、DB 句柄异常等）。调用方 `useOrganize`/`useImportFlow` 虽然外层包了 try/catch，但 App.tsx:1500 是 `if (book) void refreshBook(book.id)`，返回值被丢弃 → 产生 unhandled rejection，用户恢复章节回收站后看不到任何提示、目录也不再刷新。请按异步规范补上 try/catch + `helpers.notify({ kind: 'error', text: messageOf(err) })`。
- **[medium/bug]** `95` 这里有两个问题：1) 三元表达式嵌套（`visible.length === 0 ? ... : position >= 0 ? ... : 0`），不符合项目规范，可读性差；2) 更关键的是逻辑缺陷——当传入的 `meta` 是被隐藏的章节（`hidden: true`，例如从书签/笔记跳转或整理面板打开）时，`position === -1`，进度会被算成 0，随后 `updateBook` 把 `progress: 0` 写回书状态，等于把用户真实阅读进度清零（`bridge.setProgress` 已持久化了位置，但本地 BookSummary 的进度被覆盖，后续同步/展示都以它为准）。建议仅在章节确实可见时才更新 progress。
- **[medium/bug]** `129` `openBookAt` 在“没有可用章节”分支只清了 `chapter`，没有清 `readerMarks`（`clearBook` 里是清的），上一本书/章节的高亮标注列表会残留在侧栏，指向已经不存在的章节，用户继续操作（编辑/导出标注）会作用于错位的上下文。下面的 `refreshBook` 中 `if (!target)` 分支同样缺这一步。
- **[medium/bug]** `177` 依赖数组不完整：函数体里读取了 `chapter?.idx`（`const currentIdx = chapter?.idx ?? -1`），但 deps 只声明了 `chapter?.id`。当 `chapter` 内容被就地更新（AI 排版/翻译回写导致 idx 变化而 id 不变）时，`refreshBook` 仍是旧闭包，会用过期的 idx 去挑“当前或之后的章节”，可能把阅读位置跳回错误章节。直接把 `chapter` 放进 deps 更安全。
- **[low/bug]** `89` 内容已渲染后再等 `refreshNotes` + `setProgress`：这个 `Promise.all` 任一失败都会落到下面的 catch 弹出“打开章节失败”式错误提示，但此时正文和标记其实已经显示成功；若失败来自 `refreshNotes`，本地 `currentChapterId/progress` 也不会更新，UI 与状态不一致。建议对笔记刷新与进度写入分别做容错（各自 catch 并给出针对性提示），不要让它们污染“打开章节”这一动作的成功判定。
- **[low/bug]** `174` 与 `openBookAt` 一致的清理缺失：这里 `setChapter(null)` 但保留了旧 `readerMarks`，读者会看到不属于任何已加载章节的标注。另外当 `target.id === chapter?.id` 时只刷新笔记、不刷新 `readerMarks`，而 `refreshBook` 的典型触发路径正是删除章节/应用整理标记，删除的标注仍会显示在面板里（直到下次切章才消失）。建议这条分支也并行刷新标记列表。
- **[low/bug]** `186` 删除当前打开的书时，只做了本地状态清理（`clearBook` + `resetNotes`），没有调用 `helpers.resetChapterView()` / `resetBookView()`，也没有刷新书签列表：阅读器的滚动位置/目录视图状态和书签面板里仍残留已删除书的条目（数据库侧已级联删除，UI 与数据不一致）。对比 `openBookAt` 打开书时会 `refreshBookmarks` + `resetBookView`，这里的清理路径不完整。

### `src/hooks/useCoreMode.ts`（2 条）

- **[medium/bug]** `16` `useCoreMode` 是「全局偏好」，但内部用独立的 `useState` 保存，状态只在当前组件实例内生效，没有任何订阅/同步机制。当前 App.tsx 只有一个消费点所以看不出问题，但一旦有第二个组件（或 electron/pdf.ts 打开的另一个窗口）也调用该 hook，各自会持有自己的副本：在一处切换后，另一处仍是旧值，UI 会长期不一致且很难排查。项目里 `src/lib/preferences.ts` 已经有 `notify()` + `subscribePreferences()` 以及主进程持久化（`bridge.saveUiPreferences`）的成熟机制，建议复用同样的模式：把读写抽成外部 store，用 `useSyncExternalStore` 订阅 `PREFERENCE_EVENT`（以及 `storage` 事件），并把该偏好纳入主进程偏好持久化。
- **[low/bug]** `8` 这里对存储值的解析过于宽松：`stored !== 'false'` 意味着除字面量 `'false'` 之外的任何脏值（`''`、`'0'`、`'no'`、被截断的字符串等）都会被判定为「开启」。而项目内既有约定并不统一——`preferences.ts` 用 `'1'/'0'`，本文件用 `'true'/'false'`，如果将来有迁移脚本或旧版本写入 `'0'`，用户关掉精简模式的设置会静默失效（读回 true）。建议显式白名单解析：只有 `'false'`/`'0'` 视为关闭，其余值回落到默认；同时像 `setDailyGoal` 那样在等于默认值时 `removeItem`，以便保留「未设置」与「用户显式开启」的区别。

### `src/hooks/useFormatPanel.ts`（8 条）

- **[high/bug]** `110` **排版事件回写未做失效校验，会静默覆盖用户的“还原原文”（数据一致性风险）**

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
- **[medium/bug]** `57` **重新接上时 `!job` 会错误地把 busy 置为 false（竞态）**

`publishAiJob` 是在 IPC handler 内部执行的，而本 hook 在 `await bridge.formatChapter(...)` 发出请求前就已 `setBusy(true)`。如果此时因切章/`resetFormatState` 触发本 effect（依赖 `attachKey`），`getChapterAiJobs` 可能仍返回 `format: null`，于是 `setBusy(false)` 把一个正在进行的排版任务的忙碌态清掉，进度提示消失。

建议仅在“本 hook 没有进行中的请求”时才覆盖 busy，例如用 ref 记录当前 pending token，`if (tokenRef.current === pendingTokenRef.current) setBusy(false)`。
- **[medium/bug]** `67` **接上逻辑漏掉 done 态、含硬编码时间窗、且 `Date.parse` 可能得 NaN**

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
- **[medium/maintainability]** `136` **排版结果被两条路径重复写入，行为不一致**

主进程 `ai:format-chapter` 在返回结果之前已经 `sender.send('chapter:formatted', result)`（electron/ipc.ts:1097-1105），所以同一次排版会先由 `onChapterFormatted` 写入一次（含 `offerFormatUndo`），再由这里写一次（含 `setMessages` 追加 AI 消息）。两条路径的字段不完全对称：事件路径不带 `token` 校验，promise 路径带；`removed`/`chars`/`style` 被连续设置两次，后续若只改其中一条路径很容易出现“撤销按钮出现了但消息没记录”之类的偏差，也属于重复逻辑。

建议统一以事件为唯一写入来源，promise 只负责 `messages` 与 `busy` 收尾；或让事件回调在检测到本 hook 自己发起的请求（token 匹配）时跳过重复写入。
- **[medium/bug]** `166` **`await confirmDialog` 之后未再校验章节上下文**

对话框打开期间用户可能已经切章（父组件随后还会调用 `resetFormatState`）。确认后仍会用闭包里的旧 `chapterId` 执行还原，`setChapter` 因 id 不匹配被跳过，于是出现“当前章节面板毫无变化，但另一章的正文已被还原 + 弹出‘已还原原文’”的误导行为。

建议在 await 之后校验当前仍为该章节（用 ref 保存最新 chapterId）：
```suggestion
    if (!confirmed) return
    if (chapterIdRef.current !== chapterId) return
    tokenRef.current += 1
```
- **[medium/bug]** `186` **撤销还原后 `removed` 被强制置空，与主进程状态不一致**

`undoChapterContent` 只返回 `html`/`chars`，这里把 `removed` 写成 `[]`，但被还原掉的其实是 AI 排版结果，其 `removed` 列表在库中可能非空。渲染层与 SQLite 出现分歧后，UI 上的“已移除内容”列表会凭空消失，且后续基于 `removed` 的写回会覆盖真实数据。

建议让 `undoChapterContent` 一并返回 `removed`，或在还原前把 `removed` 暂存到 ref 并在撤销时恢复。

另外这段 undo 逻辑与 `offerFormatUndo` 几乎完全重复（只有提示文案不同），建议把 `offerFormatUndo` 参数化为 `(id, doneText, beforeText)` 复用，避免两处各自演化。
- **[low/bug]** `76` **接上失败被完全静默**

`.catch(() => undefined)` 把 `getChapterAiJobs` 的失败（IPC 异常、快照缺失）全部吞掉，用户看到的是一个既不忙碌也无提示的面板，容易误判“排版没有在进行”，进而重复触发排版（主进程会 abort 上一个任务）。建议至少 `notify?.({ kind: 'error', text: messageOf(err) })` 或输出 debug 日志。
- **[low/maintainability]** `126` **形参 `options` 遮蔽了 hook 外层的 `options` 参数**

此处的 `options` 与 `useFormatPanel(options: FormatPanelOptions)` 同名，后续若在该回调内需要访问 hook 选项（如 `notify`）很容易被误读为来自 `options`，降低可读性。建议改名为 `formatOptions`（与 shared 类型 `FormatChapterOptions` 的调用处语义一致）。

### `src/hooks/useGeneration.ts`（10 条）

- **[high/bug]** `169` 缺少错误处理：若 `bridge.cancelGeneration` IPC reject，`setGenerating(false)` / `setPartial(null)` 永远执行不到，界面会卡在“生成中”且无法再次点击取消；同时 App.tsx:1166 是 `onCancel={cancelGeneration}` 直接作为 onClick 传入，返回的 Promise 被丢弃会产生 unhandled rejection。建议 try/catch/finally 包裹并在失败时写入可读错误。
- **[medium/bug]** `51` 当 `chapterId` 变为 null（关闭书籍/切到无章节的视图）时直接 return，`generating`、`partial`、`error` 三个状态全部保留上一个章节的旧值。若此时后台仍在生成，界面会继续显示“生成中”进度条，用户可能在错误上下文下点击取消/重试。建议在 return 前显式清理：
- **[medium/bug]** `58` 这里只重置了 `generating` / `partial`，没有 `setError(null)`。由于本 effect 依赖 `chapterId`，切章后若目标章节没有 AI 任务（走此分支）或任务状态为 done/cancelled/interrupted，上一个章节残留的错误文案会继续显示在新章节界面上——属于典型的渲染层状态串章 bug。
- **[medium/bug]** `74` 两个问题：1) `job.updatedAt` 由主进程/DB 提供，一旦缺失或格式非 ISO，`Date.parse` 返回 NaN，`NaN < 600000` 恒为 false，任务错误被静默吞掉，用户永远看不到失败原因；2) `10 * 60 * 1000` 是与业务绑定的“错误保留时长”，应提取为具名常量并加注释说明。另外该分支的非 error 状态（done/cancelled/interrupted）同样没有清空 `error`，配合上面的问题会造成错误提示残留。
- **[medium/bug]** `79` 整个重新接回（attach）流程失败被完全吞掉：IPC  reject（例如主进程 handler 抛错、序列化失败）时界面表现为“没有在生成、也没有错误”，用户会以为后台任务丢了，进而重复触发 generate。至少应 `setError(messageOf(err))` 或 `notify` 一条可诊断的提示（其余两处 `.catch(() => undefined)` 同理）。
- **[medium/maintainability]** `101` 这段 `listNotes → setAllNotes → 更新 noteCount` 逻辑与下面 `onBookGenerationDone` 中的实现完全重复（仅 `bookId` / `event.bookId` 不同），应抽取成 `refreshBookNotes(id)` 并用 `useCallback` 缓存后复用。另外这里的 `if (bookId)` 不在 `event.chapterId === chapterId` 的保护内：整本生成时每个章节的 done 事件都会触发一次全量 `listNotes` IPC，建议明确注释这是有意为之的“实时计数刷新”，或合并为低频刷新。
- **[medium/maintainability]** `132` 把一句完整文案拆成多个 `t()` 片段再拼接，破坏了以中文原文为 key 的词典方案：英文语序、量词和单复数都无法表达（本项目已提供 `countUnit(count, many, one)` 专门处理这种情况，BookCompose.tsx 就是这么用的），而且 `。` 被孤立在模板尾部，英文下会产生悬挂标点。此外三元里再嵌套三元（`${... ? ... : ''}`）也不符合“禁止嵌套三元”的约定。建议改为整句 key + `countUnit`，或引入带插值的翻译函数。
- **[medium/maintainability]** `155` `generate` 没有重入保护，`generating === true` 时再次调用会再发一次 `notes:generate`；主进程用 `beginNotesRun` + `run.isCurrent()` 让旧 run 停止写入，但旧的 provider 请求已经发出，会产生重复计费与结果被覆盖的风险（本项目对 AI 成本上限敏感）。App 侧的 preflight 弹窗与 `disabled={generating}` 依赖调用方自觉，不宜作为唯一防线。建议用 ref 做同步 guard（避免把 `generating` 加进依赖导致回调身份频繁变化）。
- **[low/maintainability]** `23` `setGenerating` / `setPartial` / `setError` 出现在返回值与 `GenerationState` 接口中，但全仓唯一消费者 App.tsx 只解构了 `generating/partial/error/generate/cancelGeneration/resetGeneration`，这三个 setter 属于无人使用的死 API；更关键的是它们绕过了 hook 内部的状态不变量（例如单独 set partial 而不 set generating）。建议从接口和返回对象中移除，仅保留读写封装过的动作。
- **[low/bug]** `86` 取消与事件流存在竞态：`cancelGeneration` 把状态清成非生成态后，主进程在真正停止前已发出的 partial 事件仍会命中此 handler（`event.chapterId === chapterId` 成立），把 `generating` 又置回 true 并恢复进度条，用户看到“取消后仍在生成”。建议结合任务终止标记（如已收到 done/cancelled 后忽略后续 partial）或让主进程在 cancel 生效后不再广播 partial。

### `src/hooks/useImportFlow.ts`（6 条）

- **[medium/bug]** `62` `handleImported` 里 `await openBook(imported.id)` 没有任何错误处理。调用方 `ImportDialog.chooseFile()` 是以 `if (book) onImported(book)` 方式调用且**未 await**，因此一旦 `openBook`（IPC）reject，会产生 unhandled promise rejection，用户看不到任何提示，且此时书籍已插入列表但界面未跳转，状态不一致。建议与 `handleMerged`/`handleSplit` 保持一致，捕获后用 `messageOf(err)` 提示。
- **[medium/bug]** `105` `handleHighlightsImported` 完全没有错误处理：`await bridge.listBooks()` 或 `openBook()` 失败时会直接抛出（调用方若不 await 就是 unhandled rejection），既没有给用户错误提示，`setImportOpen(false)` 又排在 await 之后，导致弹窗卡在打开状态。同时此处文案用多个 `t()` 片段拼接，英文语序/单复数无法正确表达（项目 `i18n.ts` 已提供 `countUnit`）。
- **[low/maintainability]** `44` `importFile` 的入参 `options` 遮蔽了 hook 顶部解构的外层 `options`（`ImportFlowOptions`），虽然当前无功能影响，但后续维护极易误读；另外没有并发保护：若上一次导入仍在进行时再次调用（例如拖拽/快捷键路径绕过 ImportDialog 的 `busy` 守卫），先返回的那次会在 `finally` 里把 `importing` 置为 `false`，导致“导入中”状态提前消失、按钮可再次点击，存在重复导入风险。建议重命名参数并用 ref 做互斥保护。
- **[low/maintainability]** `56` 提示文案由多个 `t()` 片段加中文标点拼接而成（`t('，进度在右下角任务中心。')`、`t('，自动隐藏了')` 等）。由于 `t()` 只做整串查表（见 `src/lib/i18n.ts`），这种分片拼接在英文下会得到语序错乱、标点混用（书名号《》、中文逗号）的句子，且无法处理单复数。建议改为整句 key + 占位参数（或至少使用已有的 `countUnit`）。
- **[low/maintainability]** `71` OCR 任务 ID `'ocr'` 在本函数中硬编码重复出现 4 次，任务上限 `6` 也是魔法数字（与 TaskCenter 的展示约定耦合）。建议提取为具名常量（或放到 `TaskCenter` 导出），避免后续新增后台任务类型时拼写不一致导致找不到既有任务、进度被覆盖。
- **[low/maintainability]** `116` `handleMerged` / `handleSplit`（以及 `handleHighlightsImported`）的结构几乎相同：刷新书籍列表 → 关闭对应弹窗 → 提示 → 打开/刷新当前书 → catch 错误。重复逻辑容易在某条路径漏掉错误处理（目前 `handleImported`、`handleHighlightsImported` 就是如此）。建议抽取一个 `runFlow(action)` 助手统一 try/catch/notify。

### `src/hooks/useNavigation.ts`（7 条）

- **[medium/bug]** `74` **异步动作缺少错误处理（unhandled rejection + 静默失败）**：本 Hook 对外暴露的所有导航动作（`openRelatedNote` / `openSearchResult` / `openMapBook` 等）内部都会 `await` 走 IPC 的 `openBook` / `openBookAt` / `openChapter`，但只有下面深链的 `useEffect` 做了 try/catch + `notify`。当书已被删除、章节文件缺失或主进程 reject 时，由于接口签名是 `Promise<void>`，调用方组件通常也不会 catch，结果是 unhandled rejection，用户点了没有任何反馈；且此时 `setMainView('reader')` 已执行，界面会停在"空阅读器"状态。建议统一包 try/catch 并 `notify({ kind: 'error', text: messageOf(err) })`，与深链处理保持一致（可抽一个 `runSafely(fn)` 私有helper）。
- **[medium/bug]** `80` **连续触发时的竞态**：这些动作可被连续调用（快速点击多条搜索结果、深链与手动导航同时发生、`openLibraryNote` 转发到 `openSearchResult`），而中间步骤都是异步 IPC。若先发出的请求后返回，会用过期的 book/chapter 参数覆盖最新一次导航结果，并把上一次的 pendingNoteId 作用到新打开的书上。建议用一个 `useRef` 递增的 requestId，在每个 `await` 之后校验仍是最新一次调用再落 state（或加 in-flight 互斥）。
- **[medium/bug]** `93` **静默失败并可能留下悬挂的 pendingNoteId**：当 `chapters` 中找不到目标章节（章节列表尚未加载完成，或该章节已被移入回收站）时，代码仍然执行 `setPendingNoteId(result.id)` 并 `return`——用户看不到任何变化，而这个 pendingNoteId 会残留在 state 中，等之后该章节因别的原因被打开时被意外消费，造成"莫名跳到某条笔记"的错误定位。同理，跨书分支里 `openBookAt` 返回 `null`（打开失败）时也没有任何提示。建议 meta 不存在时提前 return + 给出提示，不要设置 pendingNoteId。
- **[medium/bug]** `188` **深链监听被频繁重注册，存在丢事件窗口**：effect 依赖 `openSearchResult`，而后者依赖 `book` 与 `chapters`——每次切章/加载章节列表都会产生新引用，导致 `ipcRenderer.removeListener` + `on` 高频来回切换；在"卸载旧监听 → 注册新监听"之间到达的 `app:deep-link` 事件会被直接丢弃（macOS 点击外链正是低频但要求可靠送达的场景）。建议把最新的 actions 存入 ref，effect 只在挂载时订阅一次并在 unmount 时清理。另外 `ReadingApi.onDeepLink` 的类型已声明返回 `() => void`，下面的 `typeof unsubscribe === 'function'` 属于多余防御。
- **[low/maintainability]** `34` **内联 `import(...)` 类型**：`RelatedNote` 应加入文件顶部已有的 `import type { ... } from '../../shared/types.js'` 列表（下面函数参数处还重复了一次内联 import），避免路径分叉、便于维护。
- **[low/bug]** `71` **用 `Date.now()` 作为强制重触发的 key 不可靠**：在同一毫秒内连续定位同一目标（双击、重复深链、Cmd+R 后再点同一条）时 key 完全相同，消费方的 `useEffect` 依赖比较不到变化，聚焦/滚动会静默失效。建议改为 hook 内自增计数（`useRef`）或 `crypto.randomUUID()`；`setScrollTarget({ quote, key: Date.now() })` 同理。
- **[low/maintainability]** `135` **重复的"伪 SearchResult"构造**：`openMapNote`、`openLibraryNote` 以及深链里的 `type: 'chapter'` 分支都在手工拼装 `SearchResult` 并填充 `bookTitle: ''` / `snippet: ''` 等假数据来复用 `openSearchResult`，语义耦合且易随类型演进漏字段。具体问题：1) `openSearchResult` 内部已经 `setMainView('reader')`，这里再调一次是冗余；2) `updatedAt: ''` 与 `openLibraryNote` 传真实值不一致，而 `SearchResult.updatedAt` 是 `string | null`，应统一为 `null`。建议抽出私有 `openNoteTarget({ bookId, chapterId, noteId })` / `openChapterTarget(bookId, chapterId)`，让三处（含深链）共用。

### `src/hooks/useNoteActions.ts`（10 条）

- **[high/bug]** `74` **数据覆盖风险（高）**：仅凭标题正则 `/每周复盘|Weekly review/i` 判定为周复盘，而 `electron/db-reading.ts` 的 `saveWeeklyReview` 是 `ON CONFLICT(week) DO UPDATE`——也就是说任何一次标题里含“每周复盘”的实验报告保存，都会**静默覆盖**本周已有的复盘记录（无提示、无确认、无回滚）。另外 `isoWeekLabel()` 取的是“保存动作发生当下”的 ISO 周，跨周补写上周复盘时会写到错误的周次。其次，`saveWeeklyReview` 与后面的 `bridge.createNote` 是两次独立写入，若 `createNote` 失败，复盘已被覆盖但用户看到报错，形成半提交状态。建议：显式传入 `week` 或由调用方标记 `isWeekly`，覆盖前先读旧值并在 toast 里给出“已覆盖本周复盘/可撤销”，两步写入失败时给出明确提示。
- **[high/bug]** `138` **撤销回调闭包过期（high）**：toast 的 `onClick` 捕获的是删除那一刻的 `book` 与 `chapter`。撤销按钮往往在用户已经翻到别的书/章节之后才被点击，此时 `refreshNotes(book.id, chapter?.id ?? null)` 会把**旧章节**的笔记列表整体写入 `notes`/`allNotes`，当前正在看的章节笔记被替换成别的章节内容（渲染层状态串台，看起来像“笔记丢了/错乱”）。建议用 ref 读取当前打开的 book/chapter，只有与删除时一致才刷新；否则只针对恢复出来的笔记做本地插入（`patchNote` 风格的 add）。
- **[medium/bug]** `56` **刷新目标与闭包过期（medium）**：两个问题：1) 刷新用的是当前 `book.id` / `chapter?.id`，而不是 `draft.bookId` / `draft.chapterId`。一旦调用方提交的 draft 指向别的书或别的章节（如边注/跨书入口），新笔记不会出现在任何列表里，用户会以为“笔记没保存上”。2) `await bridge.createNote` 之后用户可能已经切换了书/章节，此时仍用旧闭包里的 `book`/`chapter` 去 `refreshNotes`，会把旧书的笔记集覆盖写进当前视图，造成列表串台。建议以 draft 为准，并在 await 后用 ref 校验当前 book/chapter 是否仍是发起请求时的那一个，不一致则跳过刷新。
- **[medium/bug]** `93` **状态遗漏（medium）**：这里的守卫把“整本书笔记列表（allNotes）”的刷新也一并跳过了。当 `targetBookId === book.id` 但 `targetChapterId` 是本书的另一章时，新笔记既不在 `notes`（当前章）里，也不在 `allNotes`（整本书）里，用户切到“全部笔记/书架视图”会看不到刚保存的笔记，直到重新加载。建议书级一致时无条件 `refreshNotes`（章节参数按是否同章决定传 `targetChapterId` 或 `null`），或至少对 `allNotes` 做本地追加，保证刚写入的笔记不“丢失”。
- **[medium/bug]** `120` **异步错误处理缺失（medium）**：`updateNote`、`createNote`、`saveTutorNote`、`saveMarginNote`、`saveLabReport` 都把 `bridge` 抛出的原始 IPC 错误直接冒泡给调用方，而调用方并未全部 catch（例如 `NotesPanel.addNote` 里 `await onCreate({...})` 没有 try/catch），结果是 unhandled rejection + 用户点了“保存”却没有任何反馈，编辑内容还可能丢失。本文件内 `expandNote`/`removeNote` 已经做了 `notify({ kind: 'error', text: messageOf(err) })`，建议这些方法也统一 try/catch 后 `notify` 并继续抛出（或返回成功标志），保证错误提示一致。
- **[medium/bug]** `128` **删除后 UI 不同步（medium）**：与 `createNote` 同样问题：删除成功后只刷新当前 `book` 的列表；若 `book` 为 null（在库/全局笔记入口删除）则 `notes`/`allNotes` 仍保留这条已删除笔记，用户再点一次就是“删不掉的笔记”，甚至可能重复触发撤销提示。另外 `await bridge.deleteNote` 期间用户可能已切书/切章，闭包里的旧 `book`/`chapter?.id` 会把旧书的数据覆盖进当前视图。建议删除后先本地 `setNotes/setAllNotes` 过滤掉该 id，再按笔记自身 bookId/chapterId 刷新。
- **[medium/bug]** `160` **注释与实现不符（medium）**：注释说“只刷新这条笔记所属章节的报告”，但 `targetChapterId` 取的是当前打开章节 `chapter?.id`，并不是这条笔记的 `chapterId`。在跨章/全部笔记视图里点“延伸”时，刷新的是被当前章节的报告，既漏更新笔记真实所属章节的统计，又白白多打一次 `getChapter` IPC。由于本 hook 没有拿到 `notes`/`allNotes`，无法反查笔记的 chapterId——建议把 `note`（或 `noteBookId`/`noteChapterId`）随 `expandNote` 一起传入，用笔记自身的 bookId/chapterId 判断是否需要刷新。
- **[low/maintainability]** `86` **重复逻辑（low）**：这里绕过 `createNote` 直接调 `bridge.createNote`，并手写了另一套刷新条件，与 `createNote` 的“创建 + 刷新 + 定位”流程分叉（`createNote` 会 `setFocusNote`，这里不会），后续改动很容易只改一处导致行为不一致。建议让 `createNote` 接收目标 bookId/chapterId 并以 draft 自身为准刷新，`saveLabReport` 复用它。
- **[low/maintainability]** `108` **魔法数字 + 代理对截断（low）**：`16` 是硬编码的标题截断长度（且未按 CJK/拉丁区分），更实际的风险是 `slice` 按 UTF-16 码元切分，落在 emoji 或生僻字的代理对中间会产生孤立代理项，标题末尾出现乱码字符。建议抽成常量并用 `Array.from(marginQuote).slice(0, 16).join('')` 按码点截断。
- **[low/maintainability]** `158` **重复代码（low）**：这两行就是 `patchNote` 的实现（`useNoteStore.patchNote` 内部同样是 `setNotes`/`setAllNotes` 的 map 替换），而 `patchNote` 已经在 `NoteActionsOptions` 里传进来了。直接 `patchNote(updated)` 可减少一处与 store 逻辑分叉的副本，也无需把 `setNotes`/`setAllNotes` 透传进本 hook。

### `src/hooks/useNoteStore.ts`（14 条）

- **[high/bug]** `21` refreshNotes 缺少并发/时序保护：useBookshelf.openChapter 每次切换章节都会 await 它，而 IPC 往返耗时不稳定。快速连续切换章节（或某次请求被 SQLite 拖慢）时，先发起的请求可能后返回，用旧章节的 notes 覆盖新章节的状态；同理也可能覆盖 useGeneration 中 setNotes/setAllNotes 刚写入的生成结果，表现为笔记列表错乱、用户刚编辑的内容看起来“丢了”。建议用 useRef 保存请求序号（或 AbortController 式 token），await 之后仅当仍是最新请求时才写状态。
- **[high/bug]** `21` refreshNotes 缺少并发/时序保护：useBookshelf.openChapter 每次切换章节都会 await 它，而 IPC 往返耗时不稳定。快速连续切章（或某次查询被 SQLite 拖慢）时，先发起的请求可能后返回，用旧章节的 notes 覆盖新章节状态；同理也会覆盖 useGeneration 中 setNotes/setAllNotes 刚写入的生成结果，表现为笔记列表错乱、用户刚编辑的内容看起来“丢了”。建议用 useRef 记录请求序号，await 之后仅在仍是最新请求时才写状态。
- **[high/bug]** `21` refreshNotes 没有并发时序保护：useBookshelf.openChapter 每次切章都会 await 它，而 IPC 往返耗时不稳定。快速连续切章时先发起的请求可能后返回，用旧章节的 notes 覆盖新章节状态，也会覆盖 useGeneration 里 setNotes/setAllNotes 刚写入的结果，导致笔记列表错乱、用户刚编辑的内容看起来丢失。建议用 useRef 记录请求序号，await 之后仅在仍是最新请求时才写状态。
- **[medium/bug]** `24` 两个 listNotes 调用没有任何错误处理：任一 IPC reject（数据库忙/损坏、章节被删除等）都会让 Promise.all 整体失败，本 hook 直接把异常抛给调用方。而调用方并不统一：openChapter 有 try/catch，但 useBookshelf.refreshBook（第 152-178 行）里的 await helpers.refreshNotes(...) 没有 catch，会产生 unhandled rejection，用户既看不到提示，界面还停留在“章节已切换但笔记仍是上一章”的错误状态。建议在 hook 内 try/catch，保证失败时状态一致（例如同时 resetNotes）并把错误以回调/返回值形式交给调用方，同时给出用户可读的提示。
- **[medium/bug]** `26` 两个 listNotes 调用没有任何错误处理：任一 IPC reject（数据库忙/损坏、章节已被删除等）都会让 Promise.all 整体失败并把异常直接抛给调用方，而调用方并不统一——useBookshelf.refreshBook（约 175 行）里的 await helpers.refreshNotes(...) 就没有 catch，会产生 unhandled rejection，用户看不到任何提示，界面还停在“章节已切换但笔记仍是上一章”的错误状态。建议在 hook 内 try/catch，保证失败时状态一致（例如同步 resetNotes 或保留旧数据并明确标记），并通过回调/返回值把可读的错误信息交给调用方提示。
- **[medium/bug]** `26` 两次 listNotes 调用没有任何错误处理：任一 IPC 失败（数据库忙或损坏、章节已删除）都会让 Promise.all 整体 reject 并直接抛给调用方，而调用方并不统一，useBookshelf.refreshBook 里的 await helpers.refreshNotes 就没有 catch，会产生未处理的 rejection，用户看不到提示，界面还停留在章节已切换但笔记仍是上一章的错误状态。建议在 hook 内 try/catch，保证失败时状态一致，并把可读的错误信息交给调用方提示。
- **[medium/maintainability]** `36` 两点问题：1) patchNote 用 map 只做“替换”，若该笔记当前不在列表里（新建/撤销恢复后尚未 refresh），会被静默丢弃，用户看不到刚保存的笔记，建议对缺失情况追加或显式回退到 refreshNotes；2) notes 与 allNotes 是同一份数据的两个独立 state，两处分别 setState 之间并非原子更新，且 useNoteActions 第 158-159 行又重复实现了一遍完全相同的逻辑。建议把 notes 改为 useMemo(() => allNotes.filter((n) => n.chapterId === chapterId), [allNotes, chapterId]) 派生，或者对外只提供成对更新的语义化 API，消除双份状态导致的错乱风险。
- **[medium/maintainability]** `36` 两点问题：1) patchNote 只做“替换”，若该笔记当前不在列表里（新建、撤销恢复后尚未 refresh），会被静默丢弃，用户看不到刚保存的笔记，建议缺失时追加或显式回退到 refreshNotes；2) notes 与 allNotes 是同一份数据的两个独立 state，两次 setState 之间并非原子更新；且 useNoteActions 第 158-159 行又重复实现了一遍同样的 map 逻辑。建议把 notes 改为 useMemo 从 allNotes 按 chapterId 派生，或对外只提供成对更新的语义化 API，消除双份状态带来的错乱风险。
- **[medium/maintainability]** `36` 两点问题：1) patchNote 只做替换，若该笔记当前不在列表里（新建或撤销恢复后尚未 refresh），会被静默丢弃，用户看不到刚保存的笔记，建议缺失时追加或回退到 refreshNotes；2) notes 与 allNotes 是同一份数据的两个独立 state，两次 setState 之间不是原子更新，且 useNoteActions 第 158 到 159 行又重复实现了同样的 map 逻辑。建议把 notes 改为按 chapterId 从 allNotes 派生（useMemo），或对外只提供成对更新的语义化方法。
- **[low/maintainability]** `9` 对外直接暴露原始 setter 会让调用方可以只更新其中一个列表（useGeneration 第 96 行 setNotes(event.notes)、第 105/139 行 setAllNotes(items) 就是分别调用），从而让当前章节笔记与整本书笔记出现同一 id 内容不一致的情况，这类状态错乱很难排查。建议改为语义化 API（如 replaceChapterNotes / replaceBookNotes / setNotesPair(chapter, all)），把成对更新约束在 hook 内部。
- **[low/maintainability]** `9` 对外直接暴露原始 setter 使调用方可以只更新其中一个列表（useGeneration 第 96 行只调 setNotes，第 105 与 139 行只调 setAllNotes），会出现同一 id 笔记在章节视图与全书视图内容不一致的漂移，这类状态问题很难排查。建议改为语义化 API，如 replaceChapterNotes、replaceBookNotes 或 setNotePair，把成对更新约束在 hook 内部。
- **[low/performance]** `24` 每次刷新都无条件重拉整本书笔记：切换章节只需要 chapterNotes，但 bridge.listNotes(bookId) 会让 allNotes 引用每次都变化，下游依赖 allNotes 的记忆化计算（概念卡片、笔记库列表等）全部失效重算，笔记量大时切章会有明显卡顿。建议同书内切章节只刷新 chapterNotes，仅在换书或笔记增删改/同步完成后才刷新 allNotes。
- **[low/performance]** `24` 每次刷新都无条件重拉整本书笔记：切章只需要 chapterNotes，但 listNotes(bookId) 会让 allNotes 引用每次都变化，下游依赖 allNotes 的记忆化计算全部失效重算，笔记量大时切章明显卡顿。建议同书内切章只刷新 chapterNotes，仅在换书或笔记增删改、同步完成后再刷新 allNotes。
- **[low/performance]** `26` 每次刷新都无条件重拉整本书笔记：章节切换只需 chapterNotes，但 listNotes(bookId) 会让 allNotes 引用每次都变化，下游依赖 allNotes 的 memo（概念卡片、目录笔记列表等）全部失效并重算，大书（成百上千条笔记）时切章明显变卡。建议只在换书/笔记增删改后刷新 allNotes，同书内切章节仅刷新 chapterNotes。

### `src/hooks/useOrganize.ts`（5 条）

- **[high/bug]** `51` `classifyChaptersForBook` 缺少并发与过期结果防护,存在两个实际风险:
1. 没有重入判断,按钮被连续点击会并行发起多次 `bridge.classifyChapters`,每次都会走一遍 AI provider 调用(成本与限流风险),后返回的结果覆盖先返回的。
2. `await` 之后直接 `setSuggestions/setClassifyMode/setClassifyError`,不校验 `bookId` 是否仍是发起请求时那一本。切书时 `useViews` 会调用 `resetOrganize()` 清空状态,但仍在飞行中的旧请求返回后会把上一本的 `suggestions` 重新写回当前面板;用户点"应用"时 `applyChapterFlags(flags)` 只按 chapterId 提交(IPC `chapters:flags` 不带 bookId),等于把标记打到另一本书的章节上,属于跨书数据污染。建议加 `classifying` 重入保护,并用 ref 记录请求序号/发起时的 bookId,只有仍匹配当前 `bookId` 时才落盘状态。
- **[medium/bug]** `42` `resetOrganize` 的注释声明"切书时清掉上一本的分类结果和整理面板",但实现漏掉了 `chapterTrashOpen` 和 `classifying`:
- 切书时若章节回收站弹窗正处于打开状态,它会继续留在屏幕上;而 IPC `chapters:trash-list` 是不带 bookId 的全局列表,用户在新书的上下文里对旧书章节做还原/彻底删除,容易误操作。
- `classifying` 未重置,虽然当前依赖 `finally` 兜底,但一旦后续加入请求取消逻辑(配合上一条竞态修复)就会出现状态残留。
注释与实现不一致也会误导后续维护者,建议补齐并同步注释。
- **[medium/bug]** `60` 分类失败的分支只写入 `classifyError`,没有清掉上一次成功留下的 `suggestions` 与 `classifyMode`。结果是:面板同时显示"分类失败"提示和上一轮(甚至可能是上一本书)的章节建议,用户此时点"应用"就会把过期的 hidden/kind 标记写进当前书,造成静默的错误分类。失败时应当把结果集一并清空,让 UI 回到"无建议"状态。
- **[medium/maintainability]** `69` `applyChapterFlags` 与下面的 `deleteChapterList` 逻辑完全重复(同一套 bookId 守卫 + try/catch + `refreshBook` + `notify`),后续任一处改错误处理都容易漏改另一处。此外这里的 `if (!bookId) return` 是静默失败:用户在整理面板点"应用标记"时既没有刷新也没有任何提示,看起来像操作成功了;同时 `await` 之后仍用闭包里的 `bookId` 调 `refreshBook`,若期间已切书会刷新旧书而不是当前书。建议抽一个公共 helper,并在无 bookId 时给出错误提示。
- **[low/maintainability]** `82` 与 `applyChapterFlags` 重复的样板代码,建议统一提取为一个私有方法,让两个操作共享同一条 "守卫 → IPC → 刷新 → 错误提示" 路径,同时便于集中处理 `bookId` 过期(切书后不再刷新)的情况:

```ts
const runChapterMutation = useCallback(
  async (mutate: () => Promise<void>, failedText?: string) => {
    if (!bookId) return
    try {
      await mutate()
      await refreshBook(bookId)
    } catch (err) {
      notify({ kind: 'error', text: messageOf(err) })
    }
  },
  [bookId, notify, refreshBook],
)
```

### `src/hooks/useReaderSession.ts`（7 条）

- **[high/bug]** `100` `Promise.all` 一旦有任意一条删除失败就会整体 reject，但此时前面已成功的删除已经落库。catch 分支只是提示错误、不做任何本地状态更新，于是 UI 仍然展示这些“实际上已被删除”的划线：用户会看到删不掉的幽灵划线，再次点击删除时后端返回 not found 又报错，形成状态与 SQLite 永久不一致（数据一致性风险）。建议区分成功/失败子集，只过滤真正删除成功的 id。
- **[medium/bug]** `76` 这里把 IPC 失败静默吞掉，并且用 `setBookmarks([])` 覆盖，导致两个问题：1) 与同文件其它 catch 分支（createReaderMark / clearReaderMarks / createReaderBookmark 都会 notify）风格不一致，用户完全不知道书签读取失败；2) 读取失败时把已经展示给用户的书签清空，看起来像“书签丢了”。另外快速切换书籍时并发调用存在 stale 覆盖风险（先发后返回的旧结果覆盖新结果）。建议保留旧数据 + 提示错误，并用请求序号守卫。
- **[medium/bug]** `128` `listen` 的类型里带了 `scope`，ListenPanel 正是用 `scope` 作为 localStorage 键来保存/恢复朗读进度（readResumeIndex/saveResumeIndex）。App.tsx 里另一处整章朗读传了 `scope: chapter.id`（第 1042 行），而这里作为主要入口的 `listenChapter` 没传 scope，导致经该 hook 触发的整章朗读不会记录续读位置，重开面板只能从头播，行为随入口不同而不一致。
- **[medium/bug]** `147` `openChapter` 内部已经 catch 掉所有异常并只弹 toast（见 useBookshelf 的 `bridge.getChapter` 分支），因此章节加载失败时这里依然会继续执行 `setPendingNoteId(note.id)`，把“待聚焦笔记”挂到一个根本没打开的章节上：effect 里的 pendingNoteId 无法被 notes 命中而长期残留，用户以为已经跳到了笔记。建议让 openChapter 返回成功标志（或返回章节内容），失败时中止后续定位并提示。
- **[medium/bug]** `189` 与 openNote 同样的问题：`openChapter` 失败不会抛错，这里仍会下发 `positionTarget`。结果是章节实际没打开（或仍是旧章节），却把目标 chapterId/scrollRatio 推给了定位逻辑，出现“跳到错误章节/错误位置”的静默错位；对书签这类进度型操作尤其容易被用户当成阅读进度丢失。建议按 openChapter 的返回值判定成功后再设置定位。
- **[low/bug]** `69` 该 effect 只在 notes 命中时清理 pendingNoteId；若目标笔记始终不在当前 notes（笔记被删除、章节切换失败、属于另一本书），pendingNoteId 会长期残留，等到下一次 notes 变化时突然触发 focusNote，形成用户没预期的“幽灵聚焦”。建议增加清理时机（例如随 chapter?.id / book?.id 变化时重置 pendingNoteId），或记录发起时的 chapterId 并在切换后校验。
- **[low/bug]** `86` 缺少空选中文本守卫：主进程 marks:create 只做了 `typeof quote === 'string'` 校验（electron/ipc.ts:2244），空串/纯空白同样会写库。空 quote 的划线后续无法被 quote 匹配定位（jumpToQuote/scrollTarget 依赖原文匹配），属于可沉淀成脏数据的输入。建议在渲染端先拦掉。

### `src/hooks/useReaderStyle.ts`（7 条）

- **[high/bug]** `45` 把裸 setter `setReaderStyle` 暴露在 hook 的公开接口上，等于开了一条「绕过持久化」的旁路：调用方改了排版但不会进入防抖保存流程。实际已发生数据丢失风险——`App.tsx` 中 `applyReaderStyle`（第 216 行）直接用它承接 `Reader.tsx` 的字号 +/- 按钮（第 1060/1068 行），用户调完字号只会留在内存，切书或退出后即丢失。建议不要导出裸 setter：加载书籍样式时用一个显式的 `loadStyleForBook(style)`（内部标记跳过保存），其余改动统一走 `updateReaderStyle`。
- **[high/bug]** `74` 这里有两个隐患：1) `pendingSave.current` 在发起保存前就被清空，而 `void bridge.saveStyle(...)` 丢弃了 Promise，一旦 IPC 抛错（主进程写库失败、SQLite 异常、启动竞态），本次排版改动会永久丢失且用户毫无感知，同时产生 unhandled rejection。项目里其他 IPC 调用（如 `useBookshelf.openChapter`）都会 catch 并 `notify` 错误。2) 建议失败时把 `pendingSave` 重新放回（或保留原值）并做一次退避重试，同时向用户提示「排版设置保存失败」。

```ts
if (item) {
  bridge.saveStyle(item.bookId, item.style).catch((err) => {
    pendingSave.current = item
    // 交给上层 notify，或安排一次重试
  })
}
```
- **[medium/maintainability]** `34` 主题列表被硬编码在这里（同时也出现在 `SettingsDialog.tsx` 的 `THEME_OPTIONS`），而 `stored` 是 `string`，TypeScript 不会检查这些字面量是否仍属于 `ReaderStyle['theme']`。后续新增主题时，如果 `loadStoredTheme` 忘了同步，用户存的合法主题会被判定为非法并回落成默认主题，表现为「重启后主题被重置」。建议在 `shared/types.ts` 导出 `const READER_THEMES = [...] as const` 并用它派生类型与校验。
- **[medium/maintainability]** `54` `appTheme` 与 `readerStyle.theme` 是同一份数据的两个来源，但这里只维护了前者：`setAppTheme` 会写 `<html>` class 与 localStorage，却不会同步 `readerStyle.theme`，导致调用方必须自己记得同时改两处（见 `App.tsx` 的 `changeAppTheme`）。任何一处漏改（例如 `useBookshelf` 打开书时用 `helpers.appTheme` 覆写）都会让 state 与实际渲染主题不一致。建议在本 hook 内部用一个 effect 把 `appTheme` 同步进 `readerStyle.theme`，对外只保留单一入口。
- **[medium/bug]** `80` 切书/卸载时会走这个 cleanup，但缺少页面被直接销毁时的兜底：Electron 退出（Cmd+Q / 窗口直接关闭）不会触发 React 卸载，`useBookshelf` 里也没有注册任何 `beforeunload`/`pagehide`/`visibilitychange` 处理器。因此用户最后一次排版改动若落在 250ms 防抖窗口内就会丢失。建议在本 hook 内补一个 `window.addEventListener('pagehide', flush)`（或 `visibilitychange` 时 flush）作为兜底。另外这里的魔法数字 250 建议提成具名常量 `STYLE_SAVE_DEBOUNCE_MS`。
- **[medium/bug]** `87` 在 `setReaderStyle` 的 updater 函数内部写 ref 并调度定时器违反了「updater 必须是纯函数」的约束。React 18 的 StrictMode 会刻意双调用 updater，并发渲染中断时也可能丢弃某次调用，届时 `pendingSave.current` / `styleSaveTimer` 记录的 style 可能与真正提交的 state 不一致，甚至把一次未提交的样式写入磁盘。正确做法是 updater 只负责计算 next state，把持久化交给副作用：新增一个 `useEffect(() => { if (!bookId) return; pendingSave.current = { bookId, style: readerStyle }; ... }, [readerStyle, bookId])`，并保留 250ms 防抖。
- **[low/maintainability]** `21` `withMigratedTypography` 用 `fontSize === 17` 作为「旧版默认」的判定条件之一，但返回时并不迁移 `fontSize`。当前 `DEFAULT_READER_STYLE.fontSize` 恰好也是 17，所以行为正确，但这是一个隐性耦合：一旦默认字号改成别的值（例如 18），旧书因为 `fontSize` 不再等于 17 会整体判定失败，迁移静默失效且没有任何提示。另外两点值得注意：1) 迁移结果只存在于内存（`openBookAt` 走 `setStyle`，不经过防抖保存），磁盘里仍是旧值，每次打开都要重算；2) 如果用户后来手动把 lineHeight/paragraphSpacing/maxWidth 调回 1.98/1.15/760，会被无声覆盖，建议加一个 `migrated` 标记位落盘，避免重复迁移与误覆盖。

### `src/hooks/useRename.ts`（3 条）

- **[medium/bug]** `52` **保存流程缺少错误处理与统一的校验语义**

1. `saveRename` 内三次 `await bridge.*` 调用完全没有 try/catch,也没有日志。`RenameDialog.submit()` 只是把 `err.message` 原样渲染到 `inline-error` 中,一旦 IPC 层抛出的是 Electron/序列化/主进程堆栈类信息,用户会直接看到技术性原始错误,不符合“异步函数必须给出友好错误提示”的规范;建议在 hook 层区分“校验失败”和“写入失败”,写入失败时包装为 `t('保存失败,请稍后重试。')` 并 `console.error` 保留原始错误。
2. `if (!renameTarget) return` 属于静默失败:调用方(对话框)会认为保存成功并执行 `onClose()`,用户的编辑内容被无声丢弃。建议抛错或返回布尔值让调用方保持对话框打开。
3. 这里的空白归一化与空值校验和主进程 `cleanTitle()`(electron/db-books.ts)重复实现,但文案不一致:主进程按类型报“书名/章节名/分篇名不能为空”,而此处统一报“标题不能为空。”;同时 200 字上限只在主进程校验,渲染端完全依赖 `RenameDialog` 的 `maxLength`,一旦 hook 被其他入口复用就会出现两种风格的报错。建议按 `renameTarget.kind` 生成与主进程一致的标签文案,或抽成共享常量。
- **[medium/bug]** `73` **分篇重命名的乐观更新未按书籍作用域,可能污染另一本书的章节状态**

主进程 `renamePart` 是按 `book_id + part_index` 精确更新的,但紧随其后的 `setChapters` / `setChapter` 作用于“当前打开书籍”的 React state,没有校验 `renameTarget.bookId` 是否仍等于 options 里的 `bookId`。`partIndex` 在不同书籍之间会重复(0、1…),因此若在对话框打开期间发生了书籍切换或章节列表重载(chapters 已被替换为另一本书的数据),保存成功后会把这本分篇名写进另一本书所有同 `partIndex` 的章节上,直到重新加载才恢复,属于典型的渲染端状态错乱。

建议保存前做一次作用域判断(记得把 `bookId` 加入 `useCallback` 依赖),并考虑给 `{ kind: 'chapter' }` 变体也携带 `bookId`,以便上方 `renameChapter` 分支能做同样校验——目前 `ChapterMeta` 不含 `bookId`,该分支也无法判断目标章节是否还在当前列表中。
- **[low/bug]** `44` `bookId` 为空时静默 `return`:用户在章节列表点击“重命名分篇”后既没有对话框也没有任何提示,表现为按钮“失灵”,问题很难被发现。建议至少向调用方暴露失败原因(例如抛出错误或返回 `false`,由 `ChapterList`/App 提示“请先打开一本书”),或在无书状态下不渲染重命名入口,保持与 `startRenameBook`/`startRenameChapter`(从不静默失败)的行为一致。

### `src/hooks/useShare.ts`（7 条）

- **[medium/maintainability]** `69` 此处内联构造 ShareNote 的字段映射与 `libraryNoteToShareNote()` 几乎完全重复（仅 bookTitle/chapterTitle 来源不同）。重复逻辑会导致后续 `ShareNote` 增删字段时漏改一处（例如新增 `role`/`importance` 时卡片渲染不一致）。建议抽一个 `toShareNote(note, bookTitle, chapterTitle)` 公共函数，让 `libraryNoteToShareNote` 与本回调都复用它。

另外该回调依赖当前环境中的 `book`，完全忽略了 `note.bookId`；目前 NotesPanel 只对本书笔记传 `onShare` 所以未暴露问题，但一旦用于跨书/相关推荐笔记就会标错书名，建议顺手加一层 `note.bookId !== book.id` 的防御（或改为按 note 自身归属取书名）。
- **[medium/bug]** `115` `shareCurrentBook` 是唯一的异步入口，但没有在飞/重入保护：用户连点「分享本书」会并发发起多次 `bridge.listNotes`，且返回顺序不保证——若期间用户切换了书籍，先发起的请求后返回时仍会 `setShareTarget`，弹出的是旧书卡片，覆盖掉新一次的交互结果（属于会丢失用户操作的渲染层状态竞态）。另外整个 await 期间 UI 无任何 loading 反馈。建议用一个 `pendingRef`（或记录请求对应的 `book.id`，回调时比对当前 book）做丢弃+防重入。
- **[medium/bug]** `123` 这里有两个问题：
1）4/60/120 是与分享卡版式强相关的业务数字，直接硬编码在函数体内（同文件其他限制如笔记上限 12 在 NotesLibrary 中也是裸写），建议提为具名常量（如 `MAX_BOOK_CARDS`/`CARD_TITLE_LIMIT`/`CARD_BODY_LIMIT`）并注明与版式的对应关系。
2）`slice(0, 4)` 与渲染端不一致：`share-card.ts` 绘制 book 模板时是 `book.cards.slice(0, compact ? 2 : 3)`，第 4 条永远不会出现；而 `drawStat(..., String(book?.cards.length ?? 0), t('知识点'))` 直接把 `cards.length` 当成「知识点」总数展示，导致分享图上的知识点数被截断为最多 4，与 `points.length`（真实知识点数量）严重不符——这是对外发布图片上的错误数据。建议 ShareBook 增加 `pointCount: points.length` 之类的真实统计字段，并让本文件的卡片上限与渲染端常量对齐。
- **[medium/bug]** `125` 当 `titleRepeatsContent(note)` 为 true 时，正文取 `note.role ?? note.quote ?? ''`。但 `role`、`quote` 在库里都是 `string | null`（用户手动卡片、AI 未填 role 的 point/claim 都很常见），此时 detail 为空串，最终卡片变成 `{ title: 正文前 60 字, content: '' }`。而 `share-card.ts` 的 book 模板对空 body 只是用 `Math.max(..., 76)` 兜底高度，并不会补内容，于是分享图上会出现一块「只有标题、正文空白」的卡片，且 `findKeyPhrase('')` 也拿不到强调短语。建议至少回退到 `note.content`（可先剥掉与标题重复的前缀），或在 map 之后 `filter((card) => card.content)`。
- **[low/bug]** `89` `shareDeck` 作为 hook 对外暴露的 API，未对 `notes` 做空/单条校验，完全依赖调用方 `NotesLibrary.shareSelected()` 里的 `chosen.length < 2` 守卫。一旦有新的调用方漏掉守卫，就会带着空数组强制 `initialTemplate: 'deck'`（ShareDialog 里 deck 模板在 `notes.length <= 1` 时本应被禁用），生成一张空白长图。建议在入口自身加防御式校验。
- **[low/bug]** `101` `shareQuote` 用 `Date.now()` 生成合成 id。同一毫秒内连续触发（例如脚本化/双击）会得到完全相同的 id，而 ShareDialog 的重置 effect 依赖 `note?.id`（`src/components/ShareDialog.tsx:118`），id 撞车会导致模板/主题等编辑状态不被重置；同时这种 id 也不透明、不利于排查。建议改用 `crypto.randomUUID()`。
- **[low/other]** `146` `openChapterXhs`/`openBookXhs`（以及 `shareNote`、`shareQuote`、`shareCurrentBook` 的 `!book` 分支）在缺少书籍/章节上下文时静默 `return`，调用方按钮并没有同步禁用，用户点击后既无弹层也无提示，表现为「按钮失灵」。本文件其他失败路径已经通过 `notify` 反馈（catch 分支），建议保持一致：要么 `notify({ kind: 'info', text: t('当前没有可分享的章节') })`，要么在返回值里暴露可用状态（如 `canShareChapter`）供组件禁用按钮。

### `src/hooks/useTasks.ts`（12 条）

- **[medium/bug]** `23` **健壮性**：`Boolean(item) && typeof item === 'object'` 并不能保证它是 `BackgroundTask`（数组、`{}`、缺字段的对象都能通过），随后却直接当作 `BackgroundTask` 放进 state 并交给 TaskCenter 渲染 `task.title`/`task.detail`、读取 `task.retry` 去发起重试。localStorage 内容可被旧版本结构或手工篡改污染，这里应当逐字段校验/归一化（`id`/`kind`/`status` 为字符串、`done`/`total` 为有限数字、`retry` 结构合法），否则可能出现 `undefined` 渲染或带着非法参数调用 IPC 重试。
- **[medium/maintainability]** `59` **可维护性（嵌套三元）**：这里是 4 层嵌套三元（内部还有 3 层），`detail`、`taskFromAiJob` 的 `prefix`、`composeOptionsOf` 的 `voice`、以及三个 done 回调里的 `status:`/`detail:` 都是同类问题，`detail` 那段更是 6 层嵌套，几乎不可读，也与项目“不允许嵌套三元”的规范冲突。建议抽成 `titleOf(record)` / `detailOf(record)` 模块函数，用 `switch` 或映射表实现。

同时注意一处不一致：整本翻译任务的标题在这里回退成 `t('翻译')`，而 `onBookTranslationProgress` 用的是 `t('整本翻译')`；两者 id 相同（`translate:${bookId}`），一次 `refreshDurableTasks()` 之后同一任务的标题就会突变。
- **[medium/bug]** `127` **Bug**：这里的 `title` 是上面拼出来的“任务标题”（如 `读薄 · 第三章`），而不是章节名。`TaskFailure.title` 会被 TaskCenter 直接渲染成 `<strong>{failure.title}</strong>`，`failureSummary()` 也会拼成 `「读薄 · 第三章」`，出现前缀重复。应使用 `job.title`。

顺带一提：`electron/ai/jobs.ts` 落库时用的就是 `title: job.title`，两条数据源在这里不一致。
- **[medium/bug]** `194` **重复 id 的数据源互相覆盖**：单章 AI 任务在 `electron/ai/jobs.ts` 里是以 `job.id`（`ai-notes:xxx` 等）写入 background_tasks 的，和 `mergeAiJobs` 产生的是同一个 id；而持久化记录只在状态变化时落盘、`done` 只有 0/1。于是当 `onNotesDone`/`onTranslateDone` 里调用 `refreshDurableTasks()` 时，这份粗粒度的记录会覆盖正在进行的单章任务，把实时进度/`detail` 回退成 `已完成 0/1 节`，并换上另一套 retry 参数。

建议：合并前跳过 `jobStatusRef` 中仍为 `running` 的 id，或按 `updatedAt` 取较新的一份，避免“后到的旧数据”覆盖实时状态。
- **[medium/bug]** `214` **状态回退/竞态**：`listAiJobs()` 是异步快照，返回时可能已经晚于 `onAiJobUpdate` 推送的终态事件（挂载时监听器在下一个 effect 才注册，这个窗口很容易命中）。这里无条件 `set` + `unshift`，会把已经 `done/error` 的任务重新写成 `running`，并且没有后续事件来纠正，任务中心就会一直显示“进行中”；同时丢失终态的失败信息。

建议用 `job.updatedAt`（或本地递增序号）做单调守卫：`if (previous && previous >= job.updatedAt) continue`，只接受比已知状态更新的快照。
- **[medium/maintainability]** `294` **重复代码 + 环境守卫不一致**：三个 progress/done 监听器的结构几乎一样（都是 `id` 拼接、`cancelled/failed→error/done` 的三元、`跳过 X 节` 文案拼装、失败 chapterIds 组装 retry、`desktopNotify`、`refreshDurableTasks()`），建议抽 `upsertBulkTask(...)` / `finishBulkTask(...)` 公共函数，可去掉上百行重复逻辑。

另外这一行直接调用 `document.hasFocus()`，而 `desktopNotify` 里却做了 `typeof document !== 'undefined'` 守卫；在没有 DOM 的环境（node 测试、SSR 预渲染）这三处会直接抛 `ReferenceError`。建议统一成 `isWindowFocused()` helper。顺带：`6`（任务上限）、`3`（failureSummary 截断）、`300`（写盘防抖）建议提为具名常量。
- **[medium/bug]** `405` **持久化设计问题**：`tasks` 里存的是已经过 `t()` 拼接的展示文案和当次会话算出来的 `retry` 参数。下次启动恢复时：①切换语言后这些任务仍是旧语言文案；②章节/书本可能已被删除，但 `retry.chapterIds`、`composeOptions` 仍按旧值展示并提供“继续”，重试会打到不存在的目标。

建议只持久化最小可推导字段（`id`/`kind`/`status`/`done`/`total` + 原始 meta），文案在渲染时重新生成，`retry` 在使用前校验书本与章节是否仍存在。
- **[low/maintainability]** `15` **i18n 文案碎片化**：`${t('失败')} ${failures.length} ${t('节：')}` 这种把整句切成若干片段再按中文语序拼接的写法（本文件中大量存在，包括三个 done 回调的 `detail`），在非中文 locale 下语序/量词都会错乱，且 `t('节：')` 这种带标点的 key 也很难对齐词条。建议改为整句词条 + 占位符参数（如 `t('failedChapters', { count, titles })`）。
- **[low/performance]** `179` **内存增长**：这个 Map 只会新增、从不清理，长会话（尤其整本书反复触发单章 AI 任务）会无界增长，且残留的终态记录还会影响 `onAiJobUpdate` 里 `previous === 'running'` 的判断。建议参照 `electron/ai/jobs.ts` 的 `pruneAiJobs` 思路，任务进入终态后延迟删除或限制大小。
- **[low/other]** `181` **React 规范**：在 render 过程中直接给 ref 赋值属于渲染期副作用，StrictMode 双调用与并发渲染（被丢弃的渲染）下可能写入与最终提交不一致的值。建议在 `useEffect` 中同步：`useEffect(() => { visibilityRef.current = options.isJobVisible })`。
- **[low/maintainability]** `183` **Hooks 依赖**：`desktopNotify` 每次 render 都会重建，并在下面那个 effect 里被引用，却不在依赖数组 `[refreshDurableTasks, notify, onBooksChanged]` 中（exhaustive-deps 违规，闭包变陈旧）。它实际不依赖任何组件状态，建议直接提到模块顶层作为普通函数，既消除依赖问题也避免重复创建。
- **[low/bug]** `205` **错误处理缺失**：任务表加载失败被完全吞掉（`refreshAiJobs` 同样如此）。一旦 IPC 抛错，任务中心会静默停留在过期状态，用户既看不到进度也不知道要重试。建议至少 `console.warn` 留痕，并通过 `notify` 给出友好提示（例如“任务列表加载失败”）。

### `src/hooks/useToast.ts`（3 条）

- **[high/bug]** `27` **在 setState updater 内部产生副作用（修改 ref），会导致排队提示重复入队。**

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
- **[high/bug]** `38` **`pendingRef` 只在定时器到期时被消费，从不因提示被关闭/替换而清理，会产生「迟到」或「永久滞留」的幽灵提示。**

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
- **[medium/maintainability]** `40` **`action` 为真值的排队提示被直接 `setToastState` 写回，绕过了 `setToast` 中的排队判定规则；同时 `-4` 是魔法数。**

1. 这里绕过 `setToast` 目前是安全的（入队的都是无 action 的 info），但一旦将来允许带 action 的提示入队，就会破坏「可撤销提示不被顶掉」的不变量，建议统一走同一个入口（或抽出 `commit(next)` 私有函数复用），避免规则出现两份实现。
2. 队列上限 `4` 属于业务参数（超出后最旧的提示被静默丢弃），建议与 `PLAIN_MS`/`ACTION_MS` 一样抽成具名常量并加注释说明丢弃策略：

```ts
const PENDING_LIMIT = 4 // 超出后丢弃最早的排队提示
```

### `src/hooks/useTranslation.ts`（7 条）

- **[high/bug]** `131` 取消翻译后本 hook 的 `translating`/`progress` 会永久卡在“进行中”，且 `cancel()` 本身没有被任何调用方使用。

事实依据：
1. `src/App.tsx:891` 的任务面板取消走的是 `void bridge.cancelTranslation(target)`，绕过了这里导出的 `cancel()`，因此 `setTranslating(false)`/`setProgress(null)` 不会执行。
2. 主进程 `cancelTranslations()`（electron/ipc.ts:358-374）在 `controller.abort()` 后立即 `activeTranslations.delete(chapterId)`，随后后台任务的 catch 里 `if (activeTranslations.get(chapterId) !== controller) return`（electron/ipc.ts:1373）会提前返回，**不会**再发送 `chapter:translation:error` 事件。

结果：用户在任务列表里取消正在进行的单章翻译后，阅读器内的“翻译中”状态与进度条一直不落，只能靠切章（第一个 useEffect 重置）才恢复。

建议：订阅 `bridge.onAiJobUpdate`，当 `job.kind === 'translate' && job.chapterId === chapterId && job.status !== 'running'` 时复位 `translating`/`progress`；同时让 UI 的取消入口走这里导出的 `cancel()`，否则它就是死代码。
- **[medium/bug]** `77` `event.html || current.translatedHtml` 会把“新译文文本 + 旧译文 HTML”混在一起写回，属于状态一致性问题（本项目里 `src/components/Reader.tsx:1317` 优先渲染 `translatedHtml`，因此用户看到的仍是旧译文）。

触发场景很明确：主进程在非强转分支会发送 `html: chapter.translatedHtml ?? ''`（electron/ipc.ts:1307-1312），强转结果也可能只有纯文本；此时新 `translatedText` 已更新，而 `translatedHtml` 保留上一轮内容，`translatedAt` 与展示内容不再对应。此外这个“兜底旧值”的意图没有任何注释，后续维护者很难判断是刻意为之还是遗漏。

建议：以事件为准直接覆盖（`translatedHtml: event.html`），或仅当 `event.text` 为空时才保留旧值，并补一行注释说明原因。
- **[medium/bug]** `87` 用正则匹配文案来判断“用户主动取消”并不可靠，而且与主进程实际下发的消息不匹配。

主进程在 aborted 分支发送的是中文文案 `'翻译已取消'`（electron/ipc.ts:1375-1380），`/abort|cancel/i` 完全匹配不到；同理 provider 侧抛出的中文“请求已中断/已取消”也会被漏掉。一旦这条消息到达渲染进程，用户只是点了“取消”，却看到一条红色错误条 + 错误 toast（并且 `error` 会一直保留到下次操作）。反过来，如果将来某条真实错误里含英文 “cancel”（如 "Cancelled by upstream"），又会被误吞。

建议改为结构化标记：让主进程事件带 `cancelled?: boolean`（或 `code: 'cancelled'`），此处判断 `if (event.cancelled) return`；若必须沿用文案，至少加上中文关键字并加注释说明耦合。
- **[medium/bug]** `111` `translating` 的复位完全依赖 `chapter:translated` / `chapter:translation:error` 事件：`bridge.translateChapter` 在主进程是“立即返回”的（electron/ipc.ts:1339 起用 `void (async () => …)()` 跑后台任务），await 结束并不代表任务完成，所以这里 try 成功之后不做任何处理。

一旦事件丢失或时序错开——例如监听 effect 因 `notify`/`setChapter` 身份变化重新订阅的间隙内事件恰好送达、窗口刷新、或后台任务被全书翻译逻辑（electron/ipc.ts:1300）在事件发出前中止——UI 就会永久停留在“翻译中”，进度条不再更新，用户只能切章恢复。

建议增加兜底：订阅 `bridge.onAiJobUpdate` 以 job 状态为准做校正（status 为 done/error/cancelled 时复位 `translating`/`progress`），或在 `getChapterAiJobs` 重连逻辑之外加一个轮询/超时保护。
- **[medium/bug]** `129` `cancel()` 的 IPC 调用没有错误处理：若 `chapters:translate-cancel` invoke 失败（发送方已销毁、参数校验异常等），Promise 会 reject，此时 `setTranslating(false)`/`setProgress(null)` 被跳过，UI 仍停留在“翻译中”，同时由于调用方通常是 `void cancel()`（返回 `Promise<void>` 但无 catch），会产生 unhandled rejection。

另外这里与下一条问题相关：主进程取消路径不会再回发事件，所以状态复位只能依赖本函数，务必保证清理逻辑一定执行。
- **[low/bug]** `52` 重连查询失败被彻底吞掉：`getChapterAiJobs` reject 时（IPC 异常、SQLite 读失败），`.catch(() => undefined)` 不做任何处理，用户切回一个正在后台翻译的章节时既看不到“翻译中”也看不到进度，也没有任何错误提示，表现为“翻译凭空消失”，排查困难。

同类静默 catch 在 App 里有注释说明意图（如 src/App.tsx:264），这里建议至少加注释或写入 `error`/`console.debug`，避免与真正的业务失败混淆。
- **[low/maintainability]** `104` 这里重新内联了一遍 `chapter?.translatedHtml?.trim() || chapter?.translatedText?.trim()`，与上方 `hasTranslation` 的计算完全重复。两处判断一旦不同步（例如将来 `hasTranslation` 只认 HTML），就会出现“按钮显示可切换、但点击仍触发翻译”的行为差异；同时把 `chapter?.translatedHtml`/`chapter?.translatedText` 整段 HTML/文本放进 useCallback 依赖，每次章节内容变化都会重建回调。

建议提取为 `useMemo` 得到的 `hasTranslationValue`（或 `useRef` 快照）并在 `translate` 中复用，依赖只留该布尔值。

### `src/hooks/useViews.ts`（4 条）

- **[high/other]** `55` `openCompose` 存在三个问题：
1. **await 之后无过期守卫（竞态）**：`await openBook()` 期间用户可能已经点击 `leaveReader()`（切回书架/主视图被重置），但 await 返回后仍会无条件执行 `setComposeMountedBookId` + `setMainView('compose')`，把视图强行拉回成书页并挂载一本已经不是当前的书；连续调用两次（不同 bookId）时同样是「后完成者胜」而非「后发起者胜」。
2. **未校验 openBook 是否成功**：`useBookshelf.openBook` 内部 catch 掉所有错误并返回，因此打开失败时 `book` 仍是旧书，这里却把 `composeMountedBookId` 设成 `targetBookId`，而 App.tsx 的渲染门是 `composeMountedBookId && book && composeMountedBookId === book.id`，结果是用户点击「成书」后界面空白、视图卡在 compose 且没有任何提示。
3. **无错误处理**：函数是 async 且被调用方以 `void openCompose(...)` 使用，一旦 `openBook` 抛出就是未捕获的 Promise rejection，后续 `setMainView` 也不会执行，视图状态与数据不一致。

建议：加代数守卫（`const seq = ++seqRef.current`，await 后判断 `seq === seqRef.current`）、校验 bookId 有效/打开成功后再切视图，并用 try/catch 兜底（失败时保持原视图并给出 toast）。
- **[medium/other]** `65` 这个 effect 与 `openCompose` 重复维护同一份「挂载哪本书」的状态，是典型的派生状态被存成 state，带来两个副作用：
1. 只要 `bookId` 变化（搜索切书、`refreshBook`、翻页导致的重新 open 等），即使用户正在成书页看生成结果/编辑草稿，也会被强制改挂载目标；App.tsx 中 `<BookCompose key={book.id}>` 会因此重挂载，丢掉进度与未保存的编辑——这与接口注释「成书页一旦打开就保持挂载，不会丢失进度和结果」相矛盾。
2. 反向缺失兜底：`bookId` 变为 null（书被关闭/删除）时这里不做任何处理，`mainView` 仍是 'compose'，用户会停在空白页。

建议：把意图写成显式规则（例如只在 `mainView` 进入 compose 的那一次同步 bookId，或改为派生值 `composeMountedBookId ?? bookId`），并在无可用书时把视图退回 reader/书架。
- **[low/other]** `41` `ViewState` 直接把原始 `setMainView` 暴露给外部，调用方可以绕过 `openCompose` 把视图切到 'compose' 而不维护 `composeMountedBookId`（破坏内部不变量）；反过来 `leaveReader()` 名字是「离开阅读器」，实际语义是「回到书架」（clearBook + 重置生成/整理状态 + 强制 mainView='reader'），被当作 TopBar 的 `onLibrary` 使用，容易被误读为「仅重置、不切视图」。建议：对外提供 `setView(view: MainView)` 这类封装（内部处理 compose 的挂载簿记），并把 `leaveReader` 重命名为 `backToShelf`/`exitToShelf` 以匹配真实语义。
- **[low/other]** `44` `leaveReader` 清空了当前书（`clearBook`）并重置成书挂载，但没有重置 `contentFocusId`，会残留上一本书的卡片/条目 id。当前依赖 App.tsx 在每处入口手动 `setContentFocusId(null)`（771、825 行），一旦新增入口忘记清理，内容库就会带着跨书的悬挂 focus id 打开（定位到不存在或属于其他书的条目）。建议在本 hook 内部统一清理，避免把不变量散落到调用方。

### `src/lib/audio-export.ts`（7 条）

- **[high/performance]** `145` 内存放大风险（渲染进程 OOM）：到 45 分钟上限时 24kHz 单声道约 6480 万个样本，`parts`（~259MB）与拼接后的 `merged`（~259MB）会同时存活，随后 `encodeWav`（130MB ArrayBuffer）、WAV base64（~173MB 字符串）、`encodeMp3` 的 chunks 数组与 mp3 base64 又依次叠加，峰值可达 GB 级；而此刻 TTS 费用已经花完，崩溃即用户损失。建议拼接完立刻释放分段引用（或改为边解码边写入预分配缓冲），并考虑用 Blob/ObjectURL 替代 WAV base64 副本。
- **[medium/maintainability]** `57` 限幅 + 量化逻辑与 `encodeWav` 重复，而且两处行为并不一致：`encodeWav` 里 `view.setInt16(offset, sample * 0x7fff)` 依赖 ToInt16 向零截断，这里却显式 `Math.round`，导致同一段音频的 WAV 与 MP3 幅度存在系统性微小差异，后续任一侧调整（如加抖动/归一化）很容易被漏改。建议抽成 `function toPcm16(sample: number): number` 供两处共用。
- **[medium/bug]** `125` 错误处理不够健壮：`base64ToBytes`（`atob` 遇到非法 base64 抛 `InvalidCharacterError`）和 `decodeAudioData`（抛 DOMException "Unable to decode audio data"）在长章节循环里任一段失败都会中断整次导出，而抛出的是浏览器原生英文文案，既没有本地化也没有指明是第几段。调用方 ListenPanel 只是剥掉 `Error:` 前缀直接展示，用户无法判断是哪句音频损坏、也无法重试单段。建议按段捕获并抛出带序号（可带 mime）的本地化错误。
- **[low/maintainability]** `4` `mime` 字段在本文件从未被读取（`decodeAudioData` 自行嗅探格式），调用方 ListenPanel 也只是原样透传。作为对外导出的接口类型字段，会让调用者误以为它影响解码分支，属于死数据。建议删除该字段，或在此处真正使用（按 mime 走不同解码/兜底路径），并在文档注释中说明。
- **[low/performance]** `98` 这段副本是多余的：`copyToChannel` 内部按值拷贝，不会持有传入数组的引用（`mono` 也正是上一步 `toMono` 新建的、无外部共享的数组）。在长章节重采样时每个分段都额外分配一份同尺寸 Float32Array，属于纯粹的性能和内存浪费，可以直接传入 `mono`。
- **[low/maintainability]** `140` 让出主线程的频率是固定每 6 段一次，而每段都包含 `decodeAudioData` + 一个 `OfflineAudioContext` 渲染，几百段的长章节会让渲染线程长时间高占用；更关键的是本函数没有进度回调也不可取消——ListenPanel 的 `exportCancelRef` 只覆盖 TTS 阶段，用户点“取消”后合并与两次编码仍会跑完。建议增加 `onProgress` 与 `AbortSignal` 参数，并按耗时自适应让出。
- **[low/bug]** `142` `AudioContext.close()` 返回 Promise，用 `void` 丢弃且不挂 handler，一旦拒绝（上下文已失效等）会产生 unhandledrejection，污染全局错误上报。建议显式 catch。

### `src/lib/blog-export.ts`（7 条）

- **[medium/bug]** `58` 导出页是纯静态 HTML（全文没有任何 `<script>`，仅一段 JSON-LD），但这里把应用内交互态的 `Markdown` 渲染结果原样内联：
- `Markdown.tsx:75` 的 wiki 链接会渲染成 `<button class="wiki-link">`（带 `onClick`），在导出页里是个完全无反应、也没有样式（本页 CSS 无 `.wiki-link`）的按钮；
- `Markdown.tsx:80-92` 的 `#` 锚点依赖 JS `scrollIntoView`，静态页里点击会跳到不存在/错误的 id；
- `withAnchors` 只给 h2/h3 生成 `section-N` id，既不与已有 heading id 冲突检测，也与上述 `#` 链接对不上。
建议在 `withAnchors` 里做一次降级处理：`button.wiki-link` 替换为纯文本，`a[href^="#"]` 重写为已生成的锚点 id（或去掉 href）。
- **[medium/security]** `64` `coverSrc` 直接来自外部参数（发布包路径或调用方传入的 data URL），这里只做 `trim`，随后被写进 `<img src>`、`og:image` 和 JSON-LD `image`，没有任何协议白名单：传入 `javascript:`/`file:`/任意外链时会原样落到导出的公开页面上（外链还会泄露本机书名上下文，`file:` 在本地打开导出页时可达任意路径）。同理 `args.date` 完全未校验格式就拼进 `escapeHtml(args.date)` 之外的展示位。建议加一次协议/后缀校验，不合法就丢弃封面而不是继续拼 HTML。
- **[medium/bug]** `82` JSON-LD 里的 `description` 用的是已经过 `escapeHtml` 的值（同一变量服务于 meta 属性），导致结构化数据出现 `&amp;`/`&quot;` 这类双重转义，抓取方（微信/搜索引擎）拿到的摘要带实体码；而同一对象里的 `headline`、`author`、`image` 又是未转义的原始值——两种策略混用，语义不一致。JSON-LD 只需保证 `</script>` 不能逃逸（已由 `.replace(/<`/g,'\\u003c')` 覆盖），应直接传原始文本。
- **[medium/security]** `99` 把 HTML 片段（闭合引号 + 整条 `<meta>` 标签 + 换行）塞进 i18n key 里是双重问题：
1) **英文翻译实际失效**：这里的 key 经 TS 求值后包含真实换行符，而 `src/lib/locales/en.json:1825` 里的 key 写成了 `">\\n<meta ...` （即字面反斜杠 + n），两者永远不相等；`t()` 未命中就按 `i18n.ts:68` 回退原 key，因此英文导出页的 `og:site_name` 仍是中文“页边 ThinRead”。
2) **注入面**：整段标签内容由 locale 文件提供，翻译者改动引号/尖括号即可改写 head 结构，且 `页边 ThinRead` 这类站点名属于硬编码。
建议把标签写回模板、只用 key 翻译站点名。
- **[low/bug]** `36` 摘要生成有两处会影响 meta description 质量：
1) `text.slice(0, length)` 按字符硬切，可能截断在词中间或代理对/emoji 中间（产生乱码尾字符），中文与英文混排时也没有回退到边界；
2) 清洗正则没有剥离 Markdown 里的原始 HTML 标签（如 `<div>`、`<br>`）和脚注引用 `[^1]`、表格竖线，这些会以 `&lt;div ...` 形式出现在 `og:description`/JSON-LD 里。
- **[low/maintainability]** `63` `420`（以及 `150`）是业务经验值但直接内联在表达式里，没有注释说明口径（CJK 字符/分钟？是否对英文按单词计？英文 locale 下 420 字符/分钟显然偏慢，导致“约 N 分钟”明显失真）。建议提取具名常量并注明依据，或按 `getLocale()` 区分估算方式。
- **[low/maintainability]** `91` 语言码推导 `getLocale() === 'en' ? 'en' : 'zh-CN'` 在 JSON-LD `inLanguage` 与此处重复，`escapeHtml(t('读书笔记'))` 在 og:title / twitter:title / `<title>` 三处重复拼接。建议在函数开头提取为 `htmlLang`、`noteSuffix` 常量，避免后续只改一处导致 `<html lang>` 与 `inLanguage` 不一致。

### `src/lib/book-compose.ts`（7 条）

- **[high/bug]** `43` 兜底分支存在把 JSON 原文当成正文的风险：当 `artifact.content` 是结构化 JSON（新版数据）但 `markdown` 字段缺失/为空白（如写入中断、字段被裁剪、`markdown` 类型异常）时，这里会把整段 JSON 文本当作 Markdown 返回。调用方 `BookCompose.tsx` 会执行 `setArticle(parsed?.markdown ?? '')`，编辑器直接显示 JSON，用户一旦点击保存（`saveArticle` 里 `JSON.stringify({ ...result, markdown: article })`），这段 JSON 就会被永久写成新的正文版本，属于用户内容被污染的链式问题。建议先判断内容是否是 JSON：结构化但缺少 markdown 时返回 null（让 UI 走“该版本无正文”提示），只对真正的旧版纯文本走兜底。
- **[medium/bug]** `29` 数值字段用 `Number(x) || 0` 宽松转换，存在两类问题：1）`Number(true) === 1`、`Number([12]) === 12` 等隐式转换会让非数值类型蒙混过关；2）负数与非有限值不会被拦截（`Number(-5) || 0 === -5`、`Infinity` 同理），可能把负的 `sourceChars`/`durationMs` 渲染到 UI 上并随 `saveArticle` 回写数据库。另外 `outputChars` 在 `parsed.outputChars === 0` 时会被静默替换成 `markdown.length`，掩盖了真实的 0 值。建议统一走一个带 `Number.isFinite` 与非负钳制的读取助手。
- **[medium/bug]** `37` `options` 直接信任反序列化后的数据，没有做枚举校验。`Partial<BookComposeResult>` 只是编译期断言：历史版本或损坏数据里的 `{}`、`{ length: 'normal', voice: null }` 都是真值，会绕过 `??` 默认值直接流入返回对象，导致类型声明中的 `'tight' | 'full'` / `'calm' | 'personal' | 'sharp'` 约束在运行时失效（UI 的 length/voice 选择项渲染为未选中，再保存时又把这些非法值写回 SQLite）。同时 `{ length: 'tight', voice: 'calm' }` 这一默认值在本函数中重复出现两次（本行与兜底分支），属硬编码重复，建议抽成模块常量 + 归一化函数。
- **[low/bug]** `12` `EMPTY_GENERATION` 是模块级可变单例，被用作 `useState(EMPTY_GENERATION)` 的初始值。React 不会深拷贝初始 state，任何一处 `setGeneration((g) => { g.running = true; return g })` 之类的原地修改都会永久污染该常量，影响之后所有挂载中的组件（跨书籍切换时表现为状态残留）。建议改为工厂函数，或用 `Object.freeze` 并在类型上标记 readonly。
- **[low/bug]** `33` `usage` 同样未做任何校验就透传磁盘上的 JSON 数据。`null`、字符串或字段缺失都会被当成合法的 `TokenUsage`，虽然当前调用点用了 `result.usage?.totalTokens` 做了可选链保护，但一旦有代码直接对 `usage` 做数值统计（求和/展示）就会得到 `NaN` 或抛错。建议与 `options` 一致做白名单归一化，非法值一律回落为 `undefined`。
- **[low/maintainability]** `40` `catch` 无差别吞掉了所有异常（不止 `JSON.parse` 的 SyntaxError，也包括访问属性、类型异常等运行时错误），并且没有任何日志或标记位。这会让“数据损坏”与“旧版纯文本”两种情况在下游完全无法区分，排查本地 SQLite 内容丢失问题时缺少线索。建议只捕获解析异常，并在需要时通过可选回调/日志上报（不要打印用户正文内容）。
- **[low/bug]** `58` `versionLabel` 对异常 `createdAt` 的处理会产生残缺标签：当 `createdAt` 为空串或非法值时，`stamp` 会回落成 `''`（或原始 ISO 串），最终返回 `" · 标题"` 这种带悬空分隔符的文本，出现在版本下拉列表里很突兀；同时 `getMonth()/getHours()` 依赖运行时时区，跨时区会显示成不同时间。建议对空值给出占位符，并在注释中说明按本地时区展示。

### `src/lib/bookmarks.ts`（3 条）

- **[medium/maintainability]** `10` **重复代码 / 跨进程类型漂移风险**：本文件的 `BookmarkView` 与 `shared/types.ts` 中的 `ReadingBookmark`（L1334）字段完全一致，属于逐字段复制的重复定义。由于这些 view 类型的数据实际来自 electron 主进程 IPC（`electron/ipc.ts` 的 `bookmarks:create`、preload 的 `createBookmark(input: ReadingBookmarkDraft)`），复制而非复用共享类型意味着：一旦主进程返回结构变化（新增字段、字段改名、可选性变化），渲染端不会有编译错误提示，只会在运行时得到 `undefined`（例如 `bookmark.chapterTitle` 缺失直接渲染为空白）。建议改为 `export type { ReadingBookmark as BookmarkView } from '../../shared/types.js'` 之类的再导出，或直接在调用方使用 shared 类型。
- **[low/maintainability]** `1` **死代码 + 重复定义**：`ReadingPositionView` 在整个仓库中只有此处的定义，没有任何 import/引用（已全仓检索确认），属于未被读取的导出。同时它的字段与 `shared/types.ts` 的 `ReadingPositionRecord`（L1287）完全相同。建议直接删除该接口；若确有阅读进度展示需求，请复用/再导出 `ReadingPositionRecord`，避免两份定义各自演化。
- **[low/documentation]** `4` **缺少关键字段的语义注释**：这里三个字段是跨进程/持久化的核心数据，但没有任何说明：`scrollRatio` 的取值范围（主进程 `electron/db-reading.ts` L204/L617 会把它 clamp 到 0–1）、`scrollTop` 的单位（CSS px）、`page` 何时为 `null`（EPUB/MOBI 等无分页媒介）。这类约定一旦在渲染端被误解（例如传入百分比 45 而非 0.45），会被主进程静默 clamp 成 1，导致阅读位置恢复错误且难以排查。建议补上简短 JSDoc，说明归一化范围与 null 语义；同时 `updatedAt`/`createdAt` 建议注明为 ISO 8601 字符串，便于后续排序与本地化显示。

### `src/lib/bridge.ts`（3 条）

- **[medium/bug]** `14` `window.api` 在运行时可能不存在（Storybook / node:test 环境、preload 注入失败，以及 `src/stories/*.stories.tsx` 里 `const previous = window.api` 卸载时被还原成 `undefined` 之后的再次访问）。此时这里会抛出 `TypeError: Cannot read properties of undefined (reading 'listBooks')`，调用栈落在 Proxy trap 内部，排查时看不出是哪个 bridge 方法、哪个页面出问题。`src/main.tsx` 的启动兜底只覆盖首屏一次，不能保证后续访问时 `window.api` 仍在。`has` trap 里的 `property in (window.api as unknown as object)` 同样会抛错。建议显式判空并抛出带属性名的可读错误（或按 stub 的做法返回 no-op）。
- **[low/maintainability]** `12` 该 Proxy 只实现了 `get` / `has`，其余 trap 全部落到空的 `{}` target 上，会产生几处静默失效的用法：1) `bridge.listBooks = mock` 写进了 target，而 `get` 只读 `window.api`，赋值完全无效且不报错（测试里很容易踩到，参考 `src/stories/api-stub.ts` 需要 `Reflect.get` 特判）；2) `Object.keys(bridge)` / `{...bridge}` / `vi.spyOn(bridge, 'x')` 走 `ownKeys`+`getOwnPropertyDescriptor`，结果为空；3) `has` 中未做 `window.api` 判空，会抛 TypeError。建议在注释里明确「只读代理，不支持赋值/枚举」，或补上 `set` 抛错、`getOwnPropertyDescriptor`/`ownKeys` 转发到 `window.api`。
- **[low/performance]** `16` 每次属性访问都会 `value.bind(...)` 生成一个新的函数，导致 `bridge.foo !== bridge.foo`。这会让「把 bridge 方法直接当 props / useEffect 依赖 / React.memo 比较项 / removeEventListener 句柄」这类写法出现隐性错误（依赖数组每次渲染都变，effect 反复执行、退订失效），同时也有不必要的分配开销。另外 preload 是 `contextBridge.exposeInMainWorld('api', api)`，取出的函数已可脱离 receiver 调用，`bind` 并非必需。建议用 WeakMap 按 api 实例缓存绑定结果，或去掉 bind 直接返回原函数并加注释说明原因。

### `src/lib/citation.ts`（7 条）

- **[high/bug]** `12` `bibtexEscape` 只转义了大括号，遗漏了反斜杠本身以及 `&`、`%`、`#`、`_` 等 LaTeX 特殊字符。由于本文件的引用元数据大量来自网页/EPUB 导入的用户可控文本，存在两类真实问题：1) 值中含反斜杠时（例如标题里的 Windows 路径 `C:\dir` 或末尾单个 `\`），后面拼上的 `{...}` 会让 `\}` 把闭括号转义掉，产出一个大括号不平衡的 .bib 文件，用户后续用 BibTeX/Zotero 打开会解析失败（等同导出数据损坏）；2) `&`/`%` 未转义会让 bibtex 编译直接报错。建议先转义反斜杠，再转义其余特殊字符（顺序不能颠倒，否则会二次转义）。
- **[medium/bug]** `25` `citationKey` 对 author、title 都用 `[^\p{L}\p{N}]` 做了清洗，但拼接进 key 的 `clean(meta.year)` 是未净化的原始元数据。若导入的年份是 "1998, 2003"、"n.d." 或带 `#`/`%`/大括号（网页元数据里很常见），生成的 `@book{Smith1998, 2003book,` 会因逗号提前终止 key，导致整条 BibTeX 记录结构损坏。另外建议只提取四位年份，避免把 "c1998"、"1998?" 之类噪声写入 key。
- **[medium/bug]** `30` `trimTrailingDot` 被无差别地应用到 author / title / publisher，并且这些已剥点的值直接写进 BibTeX 与 RIS。对姓名缩写是语义破坏：`author = "Smith, J."` 会输出 `author = {Smith, J}`，`"Tolkien, J.R.R."` 结尾也丢点，标题里的 `U.S.`、`Vol.` 等缩写同样会被截成 `U.S`。APA 分支因为后面又补了句点看起来正常，但机器可读格式会带着错误的元数据进入用户的文献库。建议 BibTeX/RIS 保留原值（仅做 `clean`），只在 APA 展示分支处理结尾标点，或明确只去掉中文句号 `。`。
- **[medium/bug]** `34` `doi` 这里没有做前缀归一化。从 Readwise/网页/出版商元数据导入的 DOI 常常已经是 `https://doi.org/10.xxxx/yyy` 或 `doi:10.xxxx` 形式，此时 APA 分支的 `https://doi.org/${doi}` 会拼出 `https://doi.org/https://doi.org/10.xxxx` 这样的坏链接（用户直接点击会 404）；BibTeX 的 `doi` 字段和 RIS 的 `DO` 字段同理会写入非纯 DOI 值，导入文献管理器后识别失败。建议在此处统一剥掉前缀，三个格式共用。
- **[low/maintainability]** `31` 重复代码 + 本地化串场：`year` 常量只在 APA 分支使用，bibtex 分支的 `['year', clean(meta.year)]` 与 ris 分支的 `PY  - ${clean(meta.year)}` 又各自重复调用 `clean(meta.year)`，三处逻辑不一致时容易漏改。另外 `'n.d.'` 没有走 `t()`，而同一函数里的 `'未命名'`/`'佚名'` 却走了 `t()`：导出到 .bib/.ris 的应是文献约定字面量（`n.d.`、`Anonymous`），混用会让英文界面用户导出到中文占位词、而年份占位又永远是英文，行为不统一。建议提取 `const rawYear = clean(meta.year)` 复用，并把“导出用占位符”和“UI 文案”分开。
- **[low/style]** `74` 两处小问题：1) 这里是不允许使用的嵌套三元表达式（项目规范明确禁止），建议改写为顺序 `if` 返回，可读性也更好；2) 由于函数把除 bibtex/ris 之外的一切值都当作 txt，`formatCitation` 末尾的 APA 分支同样充当隐式 `default`，将来 `CitationStyle` 联合类型新增风格（如 mla/chicago）时不会有编译错误，只会被静默按 APA 输出。建议显式判断 `style === 'apa'` 并加穷尽检查。
- **[low/bug]** `79` 文件名清洗只覆盖了可见的保留字符，没有过滤控制字符（含 `\u0000`）。标题来自网页/电子书元数据，可能夹带不可见控制字符：`\0` 会让主进程 `dialog.showSaveDialog` 与后续 `fs` 写入拿到非法路径并抛 `ERR_INVALID_ARG_VALUE`（用户表现为“导出失败”且报错难懂），其他控制字符则可能生成终端不可读的文件名。建议把控制字符一并替换，同时注意 `slice(0, 80)` 在 `trim()` 之后执行，截断结果可能以空格结尾（macOS 共享目录/SMB 上会被拒绝），可考虑截断后再 trim。

### `src/lib/citations.ts`（8 条）

- **[high/other]** `8` 年份提取过于宽松且回退值会写入错误事实：`/\d{4}/` 会命中任意 4 位连续数字（如 ISBN `978-1234567897`、毫秒时间戳 `1730000000000`、编号 “Issue 12345”），得到 `1234`/`1730` 这类假年份；而当 date 为空或格式不含 4 位数字时，直接回退 `new Date().getFullYear()`，会把“当前年份”固化进导出的 citation.bib / citation.ris / citation.txt 中，属于不可逆的内容错误（同项目的 `src/lib/citation.ts` 用的是 APA 惯例 `n.d.`，两处行为不一致）。建议限定合法年份区间并在缺失时输出 `n.d.`。
- **[high/other]** `29` BibTeX 特殊字符未转义，导出文件可能被破坏：只做了 `.replace(/[{}]/g, '')`，而 `%`、`\`、`&`、`#`、`_` 原样写入。书名/作者中出现 `%`（如 “100% 效率”）会让后续内容被当作注释吃掉，`&`/`#`/`_` 在编译 .bib 时直接报错；同时直接删除 `{}` 会丢失原始信息（如 “Field {A} Theory” 被改成 “Field A Theory”）。参考同仓 `src/lib/citation.ts` 的 `bibtexEscape` 做法，应转义而非删除。
- **[medium/other]** `13` 缺少空值防御，且与同目录 `citation.ts` 的 `clean` 实现不一致：`value.replace` 在 `value` 为 `undefined/null`（SQLite 列可为 NULL、IPC/导入数据字段缺失，运行期并不受 TS 类型约束）时会抛 `TypeError: value.replace is not a function`，导致整个发布包导出失败。参数类型放宽并兜底即可。
- **[medium/other]** `17` 标题为空/仅空白时会产出畸形引用：`clean(input.title)` 为 `''`，APA 结果变成 “佚名. (2026). .”，BibTeX 为 `title = {},`，RIS 为 `TI  - `，且 APA 里标题结尾本身带 “。”/“.” 时还会出现双句点。同项目 `citation.ts` 已有 `t('未命名')` 兜底与 `trimTrailingDot`，此处应保持一致。
- **[medium/other]** `22` 与 `src/lib/citation.ts` 存在两套并行的 BibTeX/RIS/APA 生成逻辑（`formatCitation` 与 `apaCitation/bibtexCitation/risCitation`），键名规则、转义策略、缺失值兜底都不相同，且本文件版本明显更弱（见上述转义与 n.d. 问题）。重复实现容易在修复时只改一处而继续分叉，建议让 `publish-package.ts` 复用 `citation.ts` 的 `formatCitation`，或把本文件收敛为其薄封装。
- **[medium/other]** `26` slug 字符集只覆盖 ASCII 小写字母数字 + CJK 统一表意文字（一-鿿），对日文假名、韩文、西里尔、阿拉伯文以及带重音的拉丁字母（é/ü/Ñ）会被整体替换成 `-` 再被 `^-|-$` 清空，导致所有非拉丁/非汉字标题都退化成同一个 `thinread-note` 键；一个 .bib 文件里多条条目键名重复会直接让参考文献工具报 duplicate entry。另外 `.slice(0, 40)` 在截断处可能留下尾部 `-`（如 “a-非常长的标题…”）。
- **[low/other]** `1` 导入路径冗余：当前文件已位于 `src/lib/`，`'../lib/i18n.js'` 解析后等价于 `'./i18n.js'`（同目录 `publish-package.ts` 用的就是 `./i18n.js`）。自指路径在文件移动/目录重构时容易出错，建议统一为同级相对路径。
- **[low/other]** `36` 导出文案硬编码且未走 i18n：`Reading notes generated with ThinRead` 与兜底键 `thinread-note` 是用户可见的产品文案，项目其他导出内容（`publish-package.ts` 中 `t('页边 ThinRead')`）都通过 `t()` 处理。建议改为 `t(...)` 并把品牌名单提到常量，避免多处拼写分叉。

### `src/lib/code-language.ts`（9 条）

- **[medium/bug]** `99` 这里想排除 JS/TS 代码，但被共用的 `\b(...)\b` 边界破坏了：`=>` 与 `class\s+\w+\s*\{` 两侧都是非单词字符，`\b` 断言要求相邻字符为单词字符，因此 `x => y`、`(a) => b`、`class Foo {\n` 这类写法都匹配不到，这两个分支实际上是死代码（只有 `x=>y` 这种无空格写法才命中）。结果带箭头函数的片段仍可能被判成 CSS。建议拆成独立的 alternation 分支，不要共享边界断言。
- **[medium/bug]** `107` SQL 判据只需要出现一个关键词（`select`、`create view`、`alter table` 等）即成立，没有 FROM/子句/分号等结构约束。本仓库大量内容是网页正文与读书笔记，英文说明句 “Select the passage to highlight.” 会被直接标成 SQL（且 SQL 在 YAML/Python/JS 之前判断）。建议要求成对结构，例如 `SELECT … FROM`、`INSERT INTO`、`UPDATE … SET`。
- **[medium/bug]** `126` Python 识别的 `import` 分支过于宽松，会把本仓库最常见的 JS/TS/Java 代码误判为 Python：
- `import React from 'react'`、`import express from 'express'` 能被 `import\s+[\w.]+` 命中；
- Java 的 `import java.util.List;` 同样命中。
而 `detectCodeLanguage` 里 Python 在 JVM/Shell/JavaScript 之前判断，因此带默认导入的 ES 模块片段一律返回 'Python'。建议在行尾约束（排除 `from '…'` 与结尾 `;` 的 Java 导入），例如要求模块名之后不再有内容。
- **[medium/bug]** `166` Kotlin 判据只要求行首出现 `class 名称`，而 JS/TS 的类声明完全满足该条件；由于 `looksLikeKotlin` 在 `looksLikeJvm`/`looksLikeJavaScript` 之前判断，下面这种典型片段会被标成 Kotlin：
```class ReaderState {
  constructor(book) { this.book = book }
}
```
（带 `static` 时还会被后面的 JVM 判据标成 Java）。建议 Kotlin 必须命中 Kotlin 专有语法（`fun`、`data class`、`val x: T =`），并把 JS/TS 判据前移。
- **[low/security]** `72` `ALIASES` 是普通对象字面量，直接用 `ALIASES[key]` 取值会命中 `Object.prototype` 上的属性：当 className 含 `constructor`、`toString`、`valueOf` 这类 token 时，`label` 取到的是原型上的函数（truthy），会被当作“语言标签”返回并渲染到 UI 上，同时绕过后续启发式判断。建议显式做自有属性检查（或改用 `Map` / `Object.create(null)`）。
- **[low/bug]** `138` 该分支命中了 TS 专有语法（`interface`/`type` 声明），但 `detectCodeLanguage` 最终固定返回 'JavaScript'，导致无 className 的 TS 代码块标签永远是 JavaScript（`interface`/`type` 关键词也不属于 JavaScript）。建议让 JS 判据区分 TS 特征并返回 'TypeScript'，否则 ALIASES 中的 TypeScript 只能靠 className 命中。
- **[low/maintainability]** `185` 缺少注释说明的裸魔数：`12` 是“短代码不做内容嗅探”的最小长度阈值，`CodeBlock` 每次渲染都会依赖它；建议抽成具名常量（如 `MIN_SNIFF_LENGTH`）并加一行说明。同时提醒：这里以及各分支返回的语言名字面量（'JSON'/'Dockerfile'/'Shell'…）与 ALIASES 的 value 完全重复，两处易漂移，建议统一由一组常量（如 `const LANG = { JSON: 'JSON', … }`）派生。
- **[low/performance]** `187` 启发式分支会对整段代码做多轮全文正则扫描（`/=>/`、`/\blet\s+mut\s+/` 等无锚点正则 + `JSON.parse` 尝试），而调用方 `CodeBlock.tsx` 第 16 行在渲染函数体里同步调用，未做 memo；导入网页/长章节产生的大代码块会在每次重渲染时重复全量扫描。建议只对前 N 个字符（例如 2~4KB）做嗅探，并让调用方用 `useMemo` 缓存；另外各 `looksLikeX` 内部又对已 trim 的入参再次 `code.trim()`，属重复计算。
- **[low/bug]** `191` `/^<\?xml/` 与 `/^<svg[\s>]/` 都返回 'XML'，但 ALIASES 明确把 svg 映射为 'SVG'，标签不一致；另外 SVG 片段通常没有 `</div|p|a…>`，很难通过 `looksLikeHtml` 的 `tags.length >= 3 && /<\/(…)>/` 前置条件，所以这个三元分支基本不可达（真正的 .svg 内容往往落到 null）。建议单独判断 `^<svg` 并返回 'SVG'。

### `src/lib/content-events.ts`（2 条）

- **[medium/security]** `14` 监听端把任意 `Event` 直接断言成 `CustomEvent<ContentCurrentDetail>`，且只用真值判断（truthiness）校验，没有做类型校验。由于 `window` 上的自定义事件对渲染进程内**所有脚本**可见（页面导入/网页内容注入路径、扩展通信、调试脚本等），任何脚本都能派发同名事件伪造 `tool`/`scope`（例如 `{tool: 'book-compose', scope: 'book:xxx'}` 或 `tool` 为数字/对象），从而无差别触发 BookCompose、ChatPanel、FeynmanPanel、LabChat、LabQuiz 的刷新逻辑，属于 IPC/事件边界的信任缺口；同时非字符串的 `tool`/`scope` 会带着被断言的虚假类型流入消费者，破坏 `detail.scope === \`book:${book.id}\`` 这类比较的可预期性。建议加运行时类型守卫（`instanceof CustomEvent` + `typeof === 'string'`），必要时再校验事件来源标记。
- **[low/bug]** `9` 派发端对 `detail` 不做任何校验（数据来自 `ContentView` 的 `item.tool` / `item.scope`，即 DB 记录，字段缺失或为空串是可能的），而消费端 `if (detail?.tool && detail?.scope)` 会静默丢弃这类事件，最终表现为“应用当前内容后各面板没有刷新、也没有任何日志”，很难定位。建议在派发处提前校验并给出可观测信号；另外 `detail?.tool && detail?.scope` 中第二个可选链是多余的（`&&` 已短路），可一并清理。

### `src/lib/content-view.ts`（7 条）

- **[medium/bug]** `4` `t()` 在模块顶层求值，意味着这份映射表在模块首次 import 时就被“固化”为当时的语言。`src/lib/i18n.ts` 的 `setLocale()` 只会通知 `useLocale()` 的订阅者重渲染，模块级常量不会重算，因此切换语言后这里的值仍是旧语言。同时 ContentView 里又写了 `t(CONTENT_KIND_LABELS[item.kind])`，形成双重翻译（英文态下第二次 `t()` 拿英文文本去查中文 key，必然 miss，只是恰好回退才没出问题）。建议这里只存中文原文，翻译交给调用点；或改成函数按当前 locale 求值。
- **[medium/bug]** `18` 各分支只要“解析成功且字段是数组”就直接 return，但数组为空（或全部 note.content 为空白）时返回值是空串，末尾的 `return item.content` 回退路径根本不会走到。结果就是数据库里明明有内容，而预览、复制、存为笔记（ContentView 中 `bridge.saveMarkdown(name, contentToMarkdown(item))`）拿到的却是空白，用户编辑/原始内容看起来“丢失”。建议把每个分支的结果收到一个变量里，`trim()` 后为空则继续回退到原文。
- **[medium/bug]** `44` 把 Markdown 结构标记写进 i18n key 是危险的：`**`（加粗闭合符）、`\n\n` 属于渲染语法而非文案。英文词典里只要漏掉或改动 `**`，整段问题就会渲染成字面星号或加粗失效；`title` 为空时还会输出 `1. ****` 这种破损语法。建议模板里保留标记，只对纯文案调用 `t()`。同理本文件中 `t('## 节点')`、`t('## 关系')`、`t('\n  百科：')`、`t('（出处：')` 也应拆成 `\n\n${t('节点')}` 这种形式。
- **[medium/maintainability]** `121` 句子被数字强行切成两段翻译（`本次排版移除了 ` + ` 处内容。`），英文语序不同（如 "Removed N items."）时无法正确表达，且单复数没有处理——文件里的 `countUnit()` 正是为此提供的。另外 key 中含首尾空格，词典里只要少写一个空格就静默回退中文，排查困难。建议改为带占位符的整句 key。
- **[medium/performance]** `129` 两处问题：1) `contentSnippet` 在列表里逐行调用，而 `contentToMarkdown` 会对整段 JSON 做 `JSON.parse` 并拼接全文——PDF 页/整本成稿可达数百 KB，列表每次重渲染（滚动、切状态、收藏）都会重复解析全部行，明显卡顿风险。建议按 item 引用做 WeakMap 缓存，或为摘要走只解析前若干字符的轻量路径（调用点也宜用 `useMemo`）。2) `slice(0, length)` 按 UTF-16 码元截断，若第 140 位正好落在 emoji 等代理对中间会产出半个字符（显示为乱码 `?`），建议用 `Array.from(...).slice(0, length).join('')`。
- **[low/style]** `1` 本文件已位于 `src/lib/` 下，`'../lib/i18n.js'` 绕回同一目录，属于无意义的相对路径跳转，容易被误读为引用了另一个 i18n 模块。应写成 `'./i18n.js'`。
- **[low/maintainability]** `19` 7 个 kind 分支重复同一套骨架：`if (item.kind === X) { try { JSON.parse } catch {} }`，`contentToMarkdown` 已膨胀到 110+ 行，新增 kind 时很容易漏掉 try/catch 或回退逻辑。建议抽一个 `parseJson<T>(raw: string): T | null` 助手，并用 `switch (item.kind)` 或 kind → renderer 的映射表替代连续 if 链；顺带也能在这里统一处理 `typeof item.content !== 'string'` 的脏数据（SQLite 返回 null 时当前会在 `contentSnippet` 的 `.replace` 上抛错）。

### `src/lib/enhance-code-blocks.ts`（5 条）

- **[medium/bug]** `89` 高亮 Promise 没有 `.catch()`：`highlightCode()` 内部的 try/catch 只覆盖 hljs 调用，`loadHighlighter()` 的动态 import（highlight.js 分包加载失败、离线/网络抖动）仍会 reject，这里 `void ...then()` 会产生 unhandled rejection。更关键的是 `dataset.highlighted = 'true'` 在异步开始前就被永久置位，一旦失败，后续 MutationObserver 再次调用 `enhanceCodeBlocks` 时会被这个标记跳过，代码块永远停留在未高亮状态且无法重试。建议在失败分支复位标记，并让 DOM 保持原始文本可用。
- **[medium/bug]** `122` 复制链路缺少用户可见的错误处理：`if (!copyText) return true` 直接吞掉点击（非 Electron 环境/Storybook 下按钮毫无反应），`.catch(() => undefined)` 把 `app:copy-text` IPC 失败静默丢弃，用户会以为已经复制成功。另外 `1_400` 是硬编码的时间常量，建议提为具名常量（与 CodeBlock.tsx 的复位时长保持一致）。
- **[medium/maintainability]** `154` 这里使用了嵌套三元表达式，违反评审规范（不允许嵌套三元），并且链式 fallback 把任何未知 `data-code-action` 都当作 `'review'`，将来新增按钮时容易静默走错分支。建议改成显式映射表。
- **[low/style]** `1` 本文件就在 `src/lib/` 下，`'../lib/bridge.js'` 解析结果等价于 `'./bridge.js'`，但与本文件其余导入（`'./code-language.js'`、`'./highlight.js'`）风格不一致，容易让人误以为存在另一个上层的 bridge 模块，也可能在文件移动时产生错误路径。
- **[low/maintainability]** `47` 四个按钮的创建代码几乎完全重复（type/className/dataset/textContent/title 五连赋值），后续新增工具按钮还会继续复制粘贴，且按钮文案/提示散落在多处难以统一维护。建议抽一个局部工厂函数。

### `src/lib/enhance-images.ts`（6 条）

- **[medium/bug]** `7` 这段定时器存在竞态且不可清理：用户连续点击两次时，第一次的 1.5s 定时器会把第二次刚写入的状态文本提前冲掉；组件卸载/重渲染（`enhance()` 由 MutationObserver 反复触发时会重建按钮）后旧定时器仍然挂着。建议把 timer id 挂在 WeakMap 或 `button.dataset` 上并在写入新状态前 `clearTimeout`。另外 `1_500` 是魔数，与本文件把类名抽成 `WRAP_CLASS`/`ACTION` 的风格不一致，应提取为 `STATUS_RESET_MS`；状态切换时 `aria-label` 也需要同步更新，否则读屏仍播报「复制图片」。
- **[medium/bug]** `16` `fetch(src)` 对正文里的图片源并不可靠：导入的网页/EPUB 常见 `file://` 路径与跨域远程图，`file://` 在 Chromium 里会直接抛「Not allowed to load local resource」，跨域图若没有 CORS 头 `<img>` 能显示但 `fetch` 会失败——结果是「看得见却复制不了」。另外这里没有超时/AbortController，也没有 `blob.size` 上限：几 MB 甚至上百 MB 的原图会被整体转成 base64 字符串再通过 IPC 传给主进程，存在明显内存与卡顿风险。建议：加 `AbortSignal.timeout()`、按 `content-length`/`blob.size` 设上限，`file://` 或 fetch 失败时回退到主进程读取（复用已有的图片下载/解码通道）。
- **[medium/bug]** `86` `catch {}` 把所有失败原因压成同一句「复制失败」：`t('剪贴板不可用')`、`t('读取图片失败')`、`HTTP ${status}` 这几条精心准备的文案永远不会展示给用户，实际上成了死代码，用户和排障者都无从判断是剪贴板缺失、CORS 拒绝、还是格式不被主进程支持。建议 `catch (error)` 后按类型区分提示（并 `console.debug` 保留原始错误）。
- **[low/maintainability]** `1` 本文件已经位于 `src/lib/` 下，`'../lib/bridge.js'` 实际解析到的就是同目录的 `src/lib/bridge.js`，写成跨目录路径会让人误以为引入了另一层的模块；与下一行 `'./i18n.js'` 的风格也不统一。
- **[low/bug]** `21` `String(reader.result ?? '')` 在 `reader.result` 为 null 时会静默产出空串，随后交给主进程只是以「图片数据无效」失败；这里应当显式判定为失败，而不是把可疑数据继续往下传。同时注意：对 `data:image/svg+xml;utf8,...` 这类非 base64 的 data URL，上面的早退分支会原样返回，而主进程的兜底正则只接受 `;base64,`，最终也会变成不可读的「复制失败」。
- **[low/maintainability]** `98` `handleImageCopyClick` 与 `handleImageUnderstandClick` 的前半段（target 类型判定 → closest 找按钮 → `root.contains` 校验 → 回溯 wrapper → 取 img → preventDefault/stopPropagation → 取 `img.currentSrc || img.src`）几乎完全重复，仅动作名不同。后续若加「下载图片」「放大预览」等按钮会继续复制粘贴。建议抽一个 `resolveImageAction(event, root, action): { button, src } | null` 复用。同时这里也缺少并发保护：复制是 `void (async …)` 发射后不管，连点会重复触发整轮 fetch + base64 编码，应在处理中 `button.disabled = true`。

### `src/lib/errors.ts`（7 条）

- **[medium/bug]** `11` 该规则存在两处误判风险：1) `401` 未加边界，任何包含该数字串的消息（如 "timeout after 14010ms"、端口/ID/行数 "4012"、`status_code: 40199`）都会被当成 API Key 失效，误导用户去改密钥；`402/404/429`（第 20/27/41 行附近）同理，建议统一改成 `\b401\b` 或 `\b(status|code)[^0-9]{0,3}401\b`。2) `invalid.*(api.?key|token)` 过宽，OpenAI/DashScope 类错误 `Invalid request: max_tokens ...`、`invalid ... token limit exceeded` 会先命中本条，把「上下文超长 / 参数非法」误报成「API Key 无效」，用户按提示重填密钥仍无法解决。建议把 `token` 收窄为 `api.?key|secret|access.?token|token.{0,4}(invalid|expired)`，并把本条的匹配优先级放到 context/token 类规则之后。
- **[medium/bug]** `36` `image|vision|multimodal` 过于宽泛，且本条排在 timeout（第 46 行）、network（第 50 行）之前：多模态请求超时或带图上传失败时（消息里同时含 "image" 与 "timeout/fetch failed"），会被判成「模型不支持图片输入」，给出的「关闭图片理解」建议与真实原因完全相反。建议给这些泛化词加上下文约束（如 `\bimage\b.{0,30}(not support|unsupported|invalid|media_type)`、`does not support.*(image|vision)`），并把宽泛规则整体下移到 timeout/network 之后，或改为按「特异性优先/打分」匹配。
- **[medium/bug]** `54` 非 Error 抛出物会退化成 "[object Object]"。本文件是全应用统一的错误展示入口（App.tsx、各 hooks 共 30+ 处调用），而 Electron IPC 在 renderer 侧 reject 出来的经常是纯对象（`{ message, code, stack }`）、或由第三方 SDK/`Promise.reject('...')` 抛出的非 Error 值；此时 `String(error)` 得到 "[object Object]"（null/undefined 得到 "null"），真实错误信息被完全吞掉，且后续 FRIENDLY 规则也全部失效，用户只能看到无意义的提示，排障成本很高。建议先取 message 字段再兜底。
- **[medium/bug]** `56` 正则缺 `s`(dotAll) 标志，含换行的错误消息匹配不到。所有形如 `a.*b` 的规则（`invalid.*(api.?key|token)`、`model.*(not found|...)`、`context.*(length|window)`、`media.*type`、`上下文.*(长度|超)`）在 `.` 遇到 `\n` 时会停止；而 provider SDK / Electron IPC 转上来的消息经常是多行（`Error: Request failed\n  status: 429`、JSON body 里换行），结果是这些错误直接落到兜底分支，把技术堆栈原样抛给用户，本模块的核心价值失效。建议在匹配前归一化空白，或给规则统一加 `is` 标志。
- **[low/maintainability]** `3` 用户可见文案（8 组中英文共 16 条）硬编码在本 lib 文件中，绕过了项目既有的 `src/lib/locales/en.json` + `t()` 迁移机制，形成「内置 zh/en 字段」和「i18n 字典」两套并行的翻译方案：新增语言/校对文案时需要同时改代码与 JSON，且 `tests/i18n.test.ts` 这类「文案是否已翻译」的检查工具（`hasTranslation`）覆盖不到这里的字符串。建议把文案迁到 locales 文件，本文件只保留 `test` + `i18nKey` 的映射。
- **[low/bug]** `55` 前缀剥离只处理一层。真实链路里 renderer 调用主进程、主进程再调用 SDK 时会出现嵌套包装（`Error invoking remote method 'notes:generate': Error invoking remote method 'x': Error: ...`），当前单次 replace 只去掉最外层，残留前缀既污染兜底展示文本，也可能让部分规则错位匹配。建议用 `while` 循环或加 `g` 反复剥离，直到不再出现该前缀。
- **[low/maintainability]** `59` 兜底分支与上面循环的分支逻辑不一致且冗余：`t()` 内部已实现「locale 为 zh 时原样返回」（见 i18n.ts 的 t 实现），`getLocale() === 'zh' ? message : t(message)` 等价于直接 `t(message)`。同时循环用 `getLocale() === 'en' ? rule.en : rule.zh`、兜底用 `getLocale() === 'zh' ? ...`，两套判定方向相反，后续新增第三种语言时极易出现遗漏分支。另外把运行时错误字符串当作 i18n 字典 key 也偏脆弱（仅靠 `?? source` 兜底），建议统一为一处 `const isEn = getLocale() === 'en'` 并显式 `return t(message)`。

### `src/lib/export.ts`（6 条）

- **[high/bug]** `31` 当 `repeats === true`（包括卡片 title 为空的情况，`titleRepeatsContent` 对空标题直接返回 true）时，`noteDisplayTitle(card)` 返回的是 `flatten(card.content)`，即**整段正文被压成一行塞进 `###` 标题**，而正文本身又不再输出。导出到博客后表现为：一段长文本变成单行 H3 标题，段落换行/列表等结构全部丢失，标题层级也被撑坏。另外 `card.title` 未做压平，AI 生成的标题若含换行或以 `#` 开头，会直接破坏 Markdown 结构。建议标题始终保持简短、正文始终作为段落输出。
- **[medium/bug]** `5` 在模块顶层调用 `t()` 会把文案固化成「模块首次 import 时的语言」：`src/lib/i18n.ts` 的 `locale` 是运行时可变状态，`setLocale()` 只通知订阅者、不会重新加载本模块，因此用户在应用内切换中/英文后，导出的延伸标签仍然是旧语言（缓存表永不刷新），属于 i18n 失效 bug。同时 `Record<string, string>` 丢掉了 `DivergenceType` 的穷尽性检查，将来 shared/types 里新增延伸类型不会被编译器发现。建议映射表只保存中文原文（key），在渲染处调用 `t()`，并把类型收紧为 `Record<DivergenceType, string>`（需从 `../../shared/types.js` 追加导入 `DivergenceType`）。
- **[medium/bug]** `37` `divergences` 在 `Note` 类型上是必填，但这里的 `card` 来自 IPC 反序列化的 JSON（历史数据、导入源、同步合并结果都可能缺字段），一旦为 `undefined` 就会抛 TypeError，导致整个「复制/导出读薄稿」功能失败。同仓库的 `electron/smoke.ts` 也是按可空处理（`note.divergences?.length ?? 0`）。建议此处改为 `(card.divergences?.length ?? 0) > 0`，循环处同样兜底为 `?? []`。
- **[medium/bug]** `40` 两个问题：1) `DIVERGENCE_LABELS` 是带原型的对象字面量，而 `divergence.type` 源自 AI 输出/数据库 JSON 字符串，若取值为 `'toString'`、`'constructor'` 等原型属性名，`DIVERGENCE_LABELS[type] ?? type` 会命中函数（真值，`??` 不生效），最终把 `function toString() { [native code] }` 这样的源码写进用户导出的 Markdown，属于数据污染。请用 `Object.hasOwn` 判定后再取值。2) 这里是二次翻译（映射表里已 `t()` 过一遍），语义混乱；配合上面把映射表改为中文原文后，此处只需 `t(label)` 一次。
- **[medium/security]** `52` 文件名清洗不完整：1) 未过滤控制字符——`\s+` 会把换行折叠成空格，但 `\u0000`（NUL）及其他 C0 控制字符（如 `\u000b` 之外的部分）可能残留，主进程只做 `path.basename`，不会去掉这些字符，跨平台写文件存在失败/异常文件名风险；2) `.slice(0, 80)` 按 UTF-16 码元截断，若截断点落在 emoji 或生僻汉字的代理对中间，会留下孤立代理字符（经 JSON 序列化后变成 U+FFFD，文件名出现乱码）；3) 结尾的点号未处理，Windows/NTFS 会静默剥离尾部 `.`，导致文件名与预期不一致。建议先 `replace(/[\u0000-\u001f\u007f]/g, ' ')`，用 `Array.from(base).slice(0, 80).join('')` 截断，再 `replace(/[.\s]+$/, '')`。
- **[low/maintainability]** `25` `bookTitle` / `author` 直接拼进引用块且未压平空白：书名或作者字段来自 EPUB/网页元数据，若含换行，只有第一行带 `>`，其余行会脱离引用块甚至变成标题，破坏导出结构。建议复用一个统一的 `flatten` 工具（对 `\s+` 归一）处理所有写入 Markdown 的外来文本；该清洗逻辑与下方 `markdownFilename` 的替换规则也有重复，可提取共用函数。

### `src/lib/flow-image.ts`（6 条）

- **[medium/other]** `49` 这里存在死代码与无效样式膨胀两个问题：`SVG_STYLE_PROPERTIES` 是非空常量数组，`map().join(';')` 的结果永远是形如 `fill:;fill-opacity:;…` 的非空串，因此 `if (!declarations) continue` 分支永远不会执行（属于恒假分支）。更实际的影响是：对 `svg, svg *` 命中的每个元素都写入 24 条属性（其中大量为空值），大地图可能有上千个 SVG 子元素，会显著放大克隆后的 CSS 体积并拖慢 `toPng`。建议只写入真正取到值的属性。
- **[medium/performance]** `104` 点阵是逐个点 `beginPath + arc + fill` 画的。画布尺寸是 CSS 尺寸 × PIXEL_RATIO（最长可达约 4800×9600），而 `step = 22 * zoom * pixelRatio` 在 zoom 取下限 0.2 时只有 8.8px，最坏情况要画约 550×1090 ≈ 60 万次 arc/fill，且全部在渲染进程主线程同步执行，会卡住界面数秒。建议改成一个 tile 大小（step×step）的离屏 canvas + `createPattern` 平铺，一次 `fillRect` 完成。
- **[medium/bug]** `139` `getViewportForBounds` 内部会把缩放夹到 `[minZoom, maxZoom]`（`zoom = Math.min(2, Math.max(0.2, …))`）。而这里的画布长边又被 `MAX_LONG_SIDE` 截断到 2400px，所以当节点范围很大时（bounds 长边 ≳ 2400 / 0.2 ≈ 12000px，或短边方向所需 zoom 低于 0.2），zoom 会被下限夹住，超出的节点画到画布外被静默裁掉——用户拿到的图片缺内容却没有任何提示。建议按 bounds 反推所需输出尺寸（例如 `required = bounds长边 * minZoom / (1 - 2 * padding)`）来抬高 target，或在确实无法容纳时放宽 minZoom / 抛出可读提示，而不是默默输出残图。
- **[medium/bug]** `141` `inlineSvgStyles` 是在 try 之外调用的：一旦它在遍历过程中抛错（例如某个节点已被卸载导致 `getComputedStyle` 异常、或内存不足），已经写入内联样式的 SVG 元素就永远不会被恢复，实时画布的 fill/stroke 会被永久钉死在导出那一刻的计算值上——之后切换主题/深浅色就不再生效，属于可见的状态污染。另外导出是异步的，这段时间用户看到的画布也被迫带着这批内联样式。建议让 `inlineSvgStyles` 内部 try/catch：出错时先把 `previous` 里已记录的元素恢复，再向上抛出；或者把调用放进下面的 try 中（`restoreSvgStyles` 先初始化为空函数）。
- **[low/bug]** `93` 拿不到 2d 上下文时直接返回原图（没有纸色、没有点阵），用户不会收到任何提示，只会拿到一张背景缺失的 PNG。注意 Chromium 在画布超过尺寸/内存上限时正是会让 `getContext('2d')` 返回 null，也就是大图导出最可能触发的路径。建议至少抛出一条与文件内其它提示同风格的错误，或加注释说明这是有意的降级。
- **[low/maintainability]** `98` `step`、`radius`、`globalAlpha` 直接抄了 React Flow `<Background>` 的默认配置（gap=22、size≈0.9），而本文件其它阈值都已经提成具名常量；同时 `0.2/2/0.06` 也是画布 zoom 限制的副本。这些值一旦与界面里的实际配置漂移，导出图与用户所见就会不一致且很难排查。建议提为 `BACKGROUND_GAP`/`BACKGROUND_DOT_SIZE`/`BACKGROUND_DOT_OPACITY`/`MIN_ZOOM`/`MAX_ZOOM`/`FIT_PADDING`，并与组件共用同一来源。

### `src/lib/genres.ts`（2 条）

- **[medium/other]** `4` **i18n 反模式：在模块顶层调用 `t()`，标签被固化在 import 时刻**

`BOOK_GENRE_OPTIONS` 是模块级常量，`t('自动判断')` 等在模块首次求值时就执行完毕，而 `t()`（src/lib/i18n.ts）依赖可变的模块级 `locale`。因此运行时调用 `setLocale('en')` 后，这份数组里的 label 仍是中文，不会随语言切换刷新——除非整页重载。现在的调用方只能靠“二次翻译”绕过（BookCompose.tsx:887 `t(option.label)`），这是一个脆弱且隐晦的约定：任何忘记再包一层 `t()` 的新调用点在英文界面下都会显示中文；反之若某天 label 恰好与英文 key 撞车还会被二次翻译污染。

建议：模块里只保存中文源文（不做翻译），把翻译时机推迟到渲染期；或者改成函数/getter，让每次读取都走一遍 `t()`。同时用 `Record<BookGenre, string>` 保证与 `shared/types.ts` 的 `BookGenre` 枚举穷尽同步（新增体裁时编译期即报错，见另一条评论）。
- **[medium/other]** `16` **未匹配到的 genre 被静默显示为「自动判断」，语义错误且无兜底告警**

`find(...)` 未命中时统一回退 `t('自动判断')`。但这里的“未命中”有两种完全不同的原因：
1. `genre === undefined`（用户确实没设置）→ 显示「自动判断」合理；
2. `genre` 有值但不在选项表内（历史数据、旧版本写入库的取值、或后续给 `BookGenre` 新增枚举却忘了在本文件补条目）→ 显示「自动判断」是错的，会把一本已标记为具体体裁的书在 UI 上伪装成“未设置”，用户看不到真实值，也掩盖了选项表与类型定义不同步的问题。

另外 `bookGenreLabel(genre)` 已经（按第一条评论所述）返回了“可能翻译过、也可能没翻译”的字符串，调用方却又包了一层 `t()`，语义不清晰。建议显式区分这两种情况，未识别的取值回退到「其他」或直接原样展示，便于暴露数据异常。

### `src/lib/highlight.ts`（5 条）

- **[medium/bug]** `46` `hljsPromise` 只写不清：一旦 `Promise.all([...])` 被拒绝（例如 dockerfile 语言 chunk 加载失败、registerLanguage 抛错），这个 rejected promise 会被永久缓存，本次会话内所有后续调用都必然失败，高亮功能“一次性瘫痪”且没有重试机会。建议在失败时把缓存重置为 null。
- **[medium/bug]** `76` `await loadHighlighter()` 位于 try 之外，因此动态 import 失败（chunk 加载失败、Electron 打包/离线场景）时 `highlightCode` 会直接 reject。而两个调用方都是 `void highlightCode(...).then(...)` 且没有 `.catch`（src/components/CodeBlock.tsx:37、src/lib/enhance-code-blocks.ts:92），结果是：1) 产生 unhandled rejection；2) 代码块既没有高亮也没有回退到 `escapeHtml(code)`，`<code>` 内容保持原样但 `innerHTML` 永不赋值，用户看不到兜底渲染。建议把 await 移进 try，或在 loadHighlighter 内部兜底，保证本函数始终 resolve。
- **[medium/performance]** `83` 两点问题：1) `highlightAuto` 会对已注册的全部语言（`highlight.js/lib/common` 约 37 种）逐一做词法扫描，最长 12000 字符全部同步跑在渲染进程主线程；EPUB/Markdown 一章里往往有十几个代码块，累计会明显卡顿。建议只对截断样本做识别（例如前 2000~4000 字符），着色仍用全文。2) `12_000` 是与业务/性能相关的魔法数，且缺少注释说明依据，建议抽成具名常量（如 `AUTO_DETECT_MAX_LENGTH`）。另外显式语言分支没有长度上限，超大代码块仍会被完整 tokenize，最好一并加上限保护。
- **[low/security]** `59` `escapeHtml` 未转义单引号 `'`，而该函数的输出会被写入 `innerHTML` / `dangerouslySetInnerHTML`（CodeBlock.tsx:83、enhance-code-blocks.ts:94）。作为通用转义函数缺少 `'` 会在被复用到属性上下文时留下隐患，建议补上。另外同一份实现已在 electron/ai/translate.ts、electron/parsers/pdf.ts、src/lib/blog-export.ts 中重复出现四处，建议抽到 `src/lib/escape-html.ts`（或 shared/）统一维护，避免某处漏转义导致 XSS。
- **[low/bug]** `77` `LANGUAGE_IDS` 与 src/lib/code-language.ts 的 `ALIASES` 值必须保持同步，但当前已经出现漂移：`detectCodeLanguage` 会返回 `'R'`（ALIASES 中 `r: 'R'`），这里没有对应条目，于是 R 代码块静默走 `highlightAuto`，导致“显示的标签是 R、着色结果却是别的语言”。建议把两份映射合并到同一模块（例如 code-language.ts 导出 `LABEL_TO_HLJS_ID`），避免双表漂移。另外 `languageLabel` 可能来自 EPUB/用户可控的 class，用普通对象直接索引会命中原型链（`constructor`/`toString`/`__proto__` 返回真值），建议用 `hasOwnProperty` 守卫或改为 Map。

### `src/lib/i18n.ts`（6 条）

- **[high/bug]** `18` **启动时 `<html lang>` 与持久化语言不同步**：`loadLocale()` 在模块加载时可能读出 `'en'`，但 `lang` 属性只在 `setLocale()` 里赋值；而 `setLocale()` 开头又有 `if (next === locale) return` 的短路。结果是：已选择英文的用户每次冷启动，`document.documentElement.lang` 都保持 `index.html` 里硬编码的 `zh-CN`（全仓仅此一处赋值，没有别的地方纠正），读屏软件发音、拼写检查、字体回退/连字符规则都会用错语言，只有用户在设置里来回切一次语言才会自愈。建议在模块初始化时就把 lang 应用一次，并把映射收敛成一个辅助函数，避免 `=== 'en' ? ... : ...` 在 `loadLocale`/`setLocale` 中重复（同时加 `typeof document` 守卫，`tests/i18n.test.ts` 是在 node:test 下直接 import 本模块的，没有 `document`）。
- **[medium/bug]** `28` **DOM 更新被持久化的失败“连坐”，且注释与实际行为不符**：`document.documentElement.lang` 写在 `localStorage.setItem` 之后的同一个 `try` 里。一旦 `setItem` 抛错（配额写满、storage 被禁用、隐私模式，或测试环境里 `localStorage` 为 undefined 触发 ReferenceError），`lang` 就永远不会被赋值，UI 文案已经是英文而 `lang` 仍是 `zh-CN`，二者静默不一致；catch 块也没有任何日志。此外注释“本地存储不可用时只影响下次启动的语言”是错的——它同时影响本次启动的 `lang`。建议把 DOM 赋值移到 `try` 之外（或之前），并让 catch 只承担持久化失败。
- **[medium/bug]** `33` **通知循环的健壮性问题**：`Set` 的迭代器会反映迭代过程中的增删——若某个 `listener`（组件的 store 订阅回调）在自身处理逻辑里卸载/新挂载组件或再次调用 `setLocale`，就会在本次循环中漏通知或多通知（甚至递归）。更现实的风险是：只要有一个 `listener` 抛错，后面的 `listener` 全部收不到通知，导致部分界面停留在旧语言且无法恢复（语言切换属于“用户编辑可见状态”，属于需要避免的渲染态 bug）。建议先做快照再逐个隔离异常。
- **[medium/maintainability]** `65` `t()` 依赖模块级 `locale` 变量，本身不会触发任何重渲染：只有当组件**另外**调用了 `useLocale()` 才会在语言切换时更新。当前仓库里有 30+ 个文件（如 `BookTrashDialog.tsx`、`NotesPanel.tsx`、`citation.ts`、`share-card.ts`、`src/hooks/*`）只 `import { t }` 而不订阅 `useLocale`，这些界面在切换语言后不会更新，必须靠父组件重挂载才“碰巧”正确——这是隐蔽的渲染状态 bug。建议在此处明确契约：要么在 JSDoc 中强制“组件内调用 t() 必须先 useLocale()”，要么导出 `useT()`（`const locale = useLocale(); return useCallback((s: string) => ..., [locale])`）让订阅无法被遗漏，并逐步收敛裸用 `t` 的调用点。
- **[medium/bug]** `68` `EN` 来自 JSON import，是带 `Object.prototype` 的普通对象，`EN[source]` 会沿原型链取值。`??` 只挡住 `null/undefined`，因此 `t('constructor')`、`t('toString')`、`t('valueOf')`、`t('hasOwnProperty')` 会返回一个 **函数**，`t('__proto__')` 返回 `Object.prototype` 对象，却仍被 `Record<string, string>` 的类型骗过去，直接渲染进 DOM 会产生异常内容（React 对函数返回不渲染或报错）。而下面的 `hasTranslation()` 已经正确使用了 `hasOwnProperty`，两处判定口径不一致：`tests/i18n.test.ts` 用 `hasTranslation` 校验覆盖率会“通过”，`t()` 却返回非字符串。另外 `EN[source]` 命中空串 `""` 时不会回退中文，会渲染出空白文案。
- **[low/style]** `57` 这里写成了嵌套三元表达式（`? :` 内再嵌 `? :`），违反项目评审规则“不允许嵌套三元”，可读性也差；同时判定英文的写法建议与 `t()` 保持一致（走 `getLocale()`），避免出现一处读变量、一处读函数的双口径。

### `src/lib/lab-artifacts.ts`（5 条）

- **[medium/bug]** `27` `JSON.stringify(meta)` 是同步抛错点：meta 里带 `request`（对象）与 `label` 等字段，一旦上层塞入循环引用/BigInt（例如把带 DOM/Map 引用的对象放进 request），这里会抛 `TypeError: Converting circular structure to JSON`；而 `bridge.saveLabArtifact` 的 IPC 失败（主进程会因 tool 为空、content 非字符串抛错）也原样冒泡出英文/技术文案。调用方（如 `LabReport.tsx` 的 `void saveLabArtifact(...).catch(() => undefined)`、`LabChat.tsx`）普遍是 fire-and-forget 并吞掉异常，结果是 AI 生成内容静默丢失、用户无感知。建议在这里序列化与写入分段 try/catch，并用 `./errors.js` 的 `messageOf(err)` 产出可执行的中文提示后再抛出，同时考虑让持久化失败可被上层区分（返回结果对象或抛领域错误）。
- **[medium/bug]** `39` `as LabArtifactMeta` 是一次无校验断言：`meta` 是 SQLite 里的历史字符串（旧版本 schema、手工修库、同步合并后的脏数据都可能存在），这里只判断了“是非数组对象”就把字段当成 `page: number` / `request: LabRequest` 交给上层。实际消费方 `LabReport.tsx` 会把 `meta.request` 直接作为 `run(requestOverride)` 传入并再落库，`meta.page` 参与页码运算——若旧记录里 `page` 是字符串、`request` 是数组/null，就会出现 `NaN` 页码或带着非法结构发起 IPC 请求。建议逐字段做类型收窄后再返回。
- **[low/documentation]** `12` 接口契约缺少说明：`scope` 的取值形式（`latest` / `chapter:<id>` / `book:<id>` / `books:<ids>` / `pdf:<bookId>:<page>` / 直接传章节 id）实际上是渲染层与主进程 `artifactSource()` 之间的隐式协议，`parseArtifactMeta` 解析出的 `meta` 结构同理。这两个约定一旦漂移就会出现「存进去读不出来 / 归属书丢失」这类问题，建议在 `loadLabArtifact`、`saveLabArtifact`、`parseArtifactMeta` 上补充注释说明 scope 语义与 meta 字段契约，并把 scope 前缀常量集中到 `shared/`（可复用 `src/lib/lab-scope.ts`）。
- **[low/maintainability]** `16` `listLabArtifacts` 把分页上限 40 硬编码在调用处，且没有暴露 `limit` 参数：主进程默认值是 30、`LabQuiz.tsx` 需要 50 时只能绕过本封装直接调 `bridge.listLabArtifacts`，封装层因此被架空、语义分叉。同时 `'latest'` 这个魔法字符串在 `loadLabArtifact` 与 `saveLabArtifact` 两处重复，与主进程 `saveLabArtifact` 里的 `input.scope.trim() || 'latest'` 各写一遍，容易走偏。建议抽成具名常量。
- **[low/maintainability]** `36` 该函数与主进程 `electron/db-content.ts` 的 `parseMetaObject()` 逻辑完全重复（同样的 try/catch + 非数组对象判定），构成 meta 协议的双份实现；两边一旦字段规则不同步，就会出现「主进程能识别 bookId 归属、渲染层读不到」的分裂行为。另外 `bridge` 在非 Electron 环境（`window.api` 未注入）下会直接抛 TypeError，这里也没有兜底。建议把 meta 的解析/校验抽到 `shared/` 由主渲染共用。

### `src/lib/lab-scope.ts`（6 条）

- **[high/bug]** `17` 兜底 `return 'all'` 属于“失败即放开”（fail-open）设计：`LabToolId` 联合类型共有 19 个取值，此处未覆盖的 `weekly-review`、`concept-merge`、`library-research`、`view-timeline`、`knowledge-gaps`、`card-dedupe`、`annual-report`、`pdf-page`、`author-roundtable` 都会落到全局 `all` scope。该 scope 会作为 artifact 缓存键传给 `loadLabArtifact(tool, scopeKey)`（LabReport.tsx:63），一旦将来在 `shared/types.ts` 里新增任何与书/章节相关的工具，就会静默复用别的书/章节生成的报告，用户看到的是错误内容且难以排查。建议改成 `Record<LabToolId, ScopeKind>` 穷举映射（TS 会在新增 id 未覆盖时直接编译报错），兜底也应收窄而不是放大。
- **[medium/maintainability]** `14` 两个函数对“同一工具”的 scope 归属不一致：`cross-book-synthesis` 在报告侧是书集级（`books:`），但在对话侧落到 `'library'`；`margin-note` 报告侧是章节级，对话侧也是 `'library'`。同一工具的报告缓存键与会话历史键粒度不同，会让 Chat 与 Report 无法共享上下文（换一本书后旧对话仍留在 library 级），属于隐性行为差异，且没有任何注释说明这是有意设计。建议把工具→scope 粒度的映射抽成单一数据源（`shared/` 或 `src/lib/lab-tools.ts` 导出的常量表），两个函数共用，同时消除与 `LabReport.tsx` 中 `CHAPTER_TOOLS`/`BOOK_TOOLS`/`QUESTION_TOOLS` 的硬编码重复。
- **[medium/bug]** `21` `books:` 键的稳定性有两个隐患：1) 未去重，`['a','a','b']` 与 `['a','b']` 会生成不同 scope，同一组书被拆成多条缓存/历史；2) `bookIds` 为空数组时得到 `'books:'`，与真实书集以外的调用相互串键（`LabRequest.bookIds` 是可选字段，`LabReport.tsx:125` 传的是 `request.bookIds ?? []`）。建议 sort + 去重，并对空集合走单独分支。
- **[medium/bug]** `22` 空值未做防护：调用方 `LabReport.tsx:125` 会以 `request.chapterId ?? ''` 传入空字符串，此时返回的 scope 为 `'chapter:'`；同理 `labChatScope` 在未选中章节时也会得到 `'chapter:'`。这个“空 id”键与任何同样带空 chapterId 的历史 artifact 都可匹配，导致按错误上下文加载/保存报告。建议在 id 为空时返回一个显式的无效哨兵（如 `'chapter:none'`），或在函数签名处强制调用方先做校验。
- **[low/maintainability]** `6` `_bookId`、`_question` 两个参数从未被读取，仅为保持位置兼容而存在（当前文件内也构成“声明但不使用”的死代码）。而纯位置参数很容易误传：调用方 `LabReport.tsx:125` 传入 `(..., bookId, request.chapterId ?? '', ...)`，一旦后续有人调换这两个实参顺序，TypeScript 因同为 `string` 无法报错，scope 会静默错乱。建议直接删除未使用参数，或改为对象入参 `{ tool, bookIds, bookId, chapterId, question }`；若刻意保留 `bookId`，则应把它编入章节级 scope（`book:${bookId}/chapter:${chapterId}`）以增强隔离。
- **[low/maintainability]** `10` 重复分支：`margin-note` 单独一个 `if`，但返回值与紧随其后的 `adaptive-quiz/argument-map/...` 分支完全一致（都是 `chapter:${chapterId}`）。两个分支语义相同却分处两地，后续新增“章节级工具”时很容易只改其中一处造成行为不一致。建议合并为一个 `CHAPTER_TOOLS` 集合（或 `Set` 常量）判断。

### `src/lib/lab-tools.ts`（6 条）

- **[medium/maintainability]** `10` `books` 声明为可选，但下面 19 个条目全部显式赋值；而消费端把 `undefined` 和 `'none'` 完全等价处理（`LabView.tsx:77-83` 的 `sourceHint` 与 218-226 的 sourceLabel 都只判断 `=== 'multi'` / `=== 'single'`）。这意味着新增工具时漏写 `books` 不会有任何编译错误，只会静默丢失书选择器，属于容易踩的坑。另外对 `kind: 'merge' | 'dedupe' | 'pdf'` 而言，`books`/`chapter`/`question` 实际是纯装饰字段（这些 kind 的面板由独立组件渲染，不读这些配置）。建议把 `books` 改为必填，并按 `kind` 拆成判别联合类型，让「pdf 却带 chapter:true」「dedupe 却带 question」这类非法组合在编译期就报错。
- **[medium/maintainability]** `24` `LAB_TOOLS` 与 `shared/types.ts` 里的 `LabToolId` 联合之间没有任何穷尽性校验：如果以后新增一个 `LabToolId` 却忘记在这里登记条目，`labTool(id)` 会返回 `undefined`，而 `LabView.tsx:34` 用 `?? LAB_TOOLS[0]!` 静默兜底到第一个工具（全库研究），用户点 A 工具看到的却是 B 工具的界面和上下文，属于难排查的静默错位。建议让类型系统保证穷尽，例如用 `Record<LabToolId, LabTool>` 作为索引来源（`export const LAB_TOOLS = Object.values(LAB_TOOL_BY_ID)`），或至少在 `tests/` 里加一条用例断言 `LAB_TOOLS.map(t => t.id)` 与 `LabToolId` 集合一致。
- **[medium/bug]** `39` `questionLabel` 在这里是**失效配置**：消费端 `src/components/LabView.tsx:196` 只在 `tool.kind === 'report' && tool.question` 时才渲染该标签与输入框，而 `kind: 'chat'` 分支走的是 `LabChat`，它并不读取 `questionLabel`/`questionPlaceholder`（全仓 `questionLabel` 仅此一处消费点）。结果是「你想问作者什么？」这段文案永远不会出现在界面上，还会让后续维护者误以为圆桌面板有独立的提问输入框。建议删除该字段，或同时补 `question: true` 并让 chat 面板真正消费这个标签。
- **[medium/documentation]** `198` 描述与实际行为不符，属于会误导用户的文案缺陷：`findDuplicateNotes()`（electron/ai/lab.ts:509-534）在配对时显式要求 `left.note.chapterId === right.note.chapterId`（第 521 行跨章直接 continue），并且只扫描 `listMapNotes(500)` 最近 500 条笔记；`LabDuplicateCards` 界面的运行提示也写的是「只扫描同一章里的知识点 / 论点卡片」。所以它并不是「同一本书里」的全书去重。建议改为「找出同一章里高度相似的卡片」，必要时补一句「仅扫描最近的卡片」。
- **[low/other]** `37` 文案承诺「一位或两位作者」，但 `books: 'multi'` 在数据模型和 UI 上都没有数量上限（`LabView.tsx:158-167` 把书库里所有书渲染成可自由勾选的 chips，无 max 限制），而 `buildContext` 会把所有选中书目的上下文一起送进 prompt，`labChat` 也没有截断。用户勾选 5、6 本时既有输出质量风险，也有明显的 token 成本风险（AI 成本上限是本项目优先级之一）。建议在 `LabTool` 增加 `maxBooks?: number` 并在 chip 选择处约束，或在描述里取消「两位」的暗示。
- **[low/maintainability]** `178` 分组名是散落的中文字面量，且术语与界面其他位置不一致：`LabView.tsx:110` 的副标题写「研究、深读、练习和整理」，而这里第四个分组叫「学习」，用户在导航栏看到的分组名与页面标题对不上。由于 `item.group` 会被直接当作 i18n key（`t(tool.group)`），改文案还需要同步 `locales/en.json`。建议把四个分组名抽成 `const LAB_GROUPS = ['研究', '深读', '学习', '整理'] as const` 并派生出 `LabToolGroup` 类型，既消除魔法字符串，也便于统一校对术语。

### `src/lib/links.ts`（5 条）

- **[medium/bug]** `5` `note.tags` 在类型上是非可选的 `string[]`，但这些数据来自 SQLite 反序列化并跨越 IPC 边界（旧版本行/导入数据可能缺字段）。这里以及下面 `note.tags.some(...)` 一旦遇到 `tags` 为 `null/undefined` 就会抛 `TypeError`，导致整个笔记面板渲染崩溃。建议做归一化处理。
- **[medium/bug]** `16` `snippet` 的入参声明为 `string`，但调用方传入的是 `note.content` 等来自持久层/IPC 的字段，历史数据可能为 `null` 或 `undefined`，此时 `value.replace(...)` 会抛 `TypeError` 并连带整个列表渲染失败（`NotesPanel.tsx`、`NotesLibrary.tsx` 都在渲染路径中直接调用）。建议加空值守卫。
- **[low/maintainability]** `8` `relatedNotes` 中 `6` 是业务相关的“展示条数上限”，直接以魔法数字写死在 `slice` 里，且与主进程 `electron/db-notes.ts` 的 `listRelatedNotes(bookId, tags, limit = 6)` 语义重复但不一致（后者可传参）。建议把上限提为具名常量或函数参数，保持两条链路一致。另外结果完全依赖 `allNotes` 的原始顺序，“取前 6 条”并非按相关度排序，命中多个标签的笔记可能被丢弃，建议按共享标签数排序后再截断。
- **[low/other]** `12` `findNoteByTitle` 在整个仓库中只有这一处定义，没有任何调用方（`src/components/NotesPanel.tsx:182` 反而内联写了同样的 `allNotes.find((candidate) => candidate.title === title)`）。要么删除这段死代码，要么让调用方复用该函数，避免标题查找逻辑分散两份实现；如需复用，还应统一 trim/大小写归一化并在标题重复时给出确定性结果。
- **[low/bug]** `18` `flat.slice(0, length)` 按 UTF-16 码元截断，如果截断点落在代理对中间（微信读书/Kindle 摘录里的 emoji、部分生僻字），会产出孤立代理项，界面显示为乱码方块；英文单词也会被拦腰截断。建议按码点截断（`Array.from` 或 `Intl.Segmenter`），并考虑在词边界收尾。此外该“压空白+截断”逻辑在 `src/components/FormatPanel.tsx` 的局部 `snippet`、`src/lib/content-view.ts` 的 `contentSnippet`、`src/components/SentenceCheck.tsx` 的 `quoteSnippet` 中各自重复实现，建议统一到本文件这一个入口。

### `src/lib/listen-script.ts`（10 条）

- **[high/bug]** `124` `isContinuation(line, current.text)` 内部第一行是 `if (!current) return false`，也就是说当上一个说话人标签的文本为空时（很常见的转写格式：`A：` 独占一行，真正的话在下一行），后续正文行会被判定为“不是续行”而直接 `continue` 丢弃，同时 `current` 仍保持空文本，最终这段对白整体消失（听读时该段静音，属于静默内容丢失）。建议：当 `current.text` 为空时，把任何非标题/非舞台说明的行视为该轮话轮正文。
- **[medium/bug]** `21` 一次性删除所有 `*_`~` 字符会破坏语义：`20~30 分钟` → `2030 分钟`（TTS 会读成“两千零三十”），数学式 `2*3`、下划线命名/URL 片段也会被吞掉。建议只成对去除 Markdown 强调标记（如 `\*\*(.+?)\*\*`、`\*(.+?)\*`、`` `([^`]+)` ``、`~~(.+?)~~`），保留单独的 `~`/`*`/`_`。
- **[medium/bug]** `22` 这两个“舞台说明”清理正则把 `A`/`B` 与中文词并列，且后面允许 0~20 个任意字符，因此会误删真实内容：`(Apple)`、`(AI 时代)`、`(Baidu)`、`[Beta]`、`（笑容满面）`、`（音乐厅门口）` 等都会被整段抹掉，导致朗读时丢词且无法察觉。建议把标记词限定为“整段就是该词（或后跟标点/空格）”的形式，例如 `(?:笑|笑声|停顿|掌声|音乐|镜头|旁白|主持人)\s*[）)]` 以及 `\(\s*[AB]\s*[）)]`，不要用宽泛的 `[^）)]{0,20}` 兜底。
- **[medium/bug]** `40` `ROLE_LINE` 在解析循环里先于 `SPEAKER_LINE` 命中并 `continue`，因此 `SPEAKER_LINE` 中特意写的 `(?:主持人\s*)?` 前缀分支永远不会生效（死代码）；更严重的是形如 `主持人A：欢迎来到本期节目` 的真实对白会被当成“角色说明”整行丢弃，且它又会让 `hasSpeakerLabels` 为 true 从而关闭命名说话人识别，造成成片内容静默丢失。建议两者统一：只在文本很短（如 ≤12 字）或不含句末标点时才视为角色说明。
- **[medium/bug]** `46` `NAMED_LINE` 会把 `PS：`、`Note：`、`https://example.com/a`（name=`https`，正文以 `//` 开头）这类行识别成“说话人”。一旦凑够 2 个此类假名字，`namedMap.size > 0` 就会让整篇走对白分支，而纯正文行既匹配不到 SPEAKER_LINE 也不是续行，会被整篇丢弃（听读只剩两句、其余静默丢失）。建议：① 排除 `match[2]` 以 `//`、`www.` 开头的行；② 英文名要求首字母大写且出现在一个较小的去重集合内；③ 至少要求每个名字出现 2 次以上才启用命名说话人。
- **[medium/bug]** `127` 续行直接字符串拼接、不加分隔符，对中文折行是对的，但英文（本文件又明确支持英文音色 voiceEn）硬换行会拼成 `helloworld` 这类粘连词，朗读结果错误。建议仅在两侧都是 ASCII 字母/数字时补一个空格。
- **[low/bug]** `8` `SPEAKER_LINE` 带 `i` 标志，`[ABＡＢ]` 因此也能匹配小写 `a:`/`b:`，Markdown 定义列表（`- a: 苹果`）、`b:` 开头的行都会被认为存在说话人标记，`hasSpeakerLabels` 被置真后整篇正文按对白处理，未标记的行全部被丢弃。建议去掉 `i`（脚本里 A/B 标记本就大写），或要求标签后必须紧跟冒号且标签独立成词。
- **[low/maintainability]** `29` 同一套“非说话人/非对白关键词”被硬编码重复了三次：`NON_DIALOGUE_LINE`、`NON_SPEAKER_NAMES`、以及 `detectNamedSpeakers` 里的 `/(本期|参考|说明|来源|版权|声明|时间轴|Shownotes)/i`，三处列表还不一致（例如 `NON_DIALOGUE_LINE` 有 `嘉宾|时间轴` 而内联正则缺少），后续增删词极易漏改。建议抽出单一常量数组，用 `escapeRegExp` 生成这三处正则。另外 `NON_SPEAKER_NAMES` 中的 `'THE END'`、`'Shownotes'` 含空格或长度超过 `{1,6}`，永远不可能被 `NAMED_LINE` 产出，属于死数据。
- **[low/maintainability]** `61` `count >= 1` 对 Map 中的条目恒为真（每次写入都先 +1），这个 filter 是永远不生效的死代码，容易让后续维护者误以为存在“出现次数阈值”。若确有阈值意图请改为 `count >= 2` 并补注释；否则直接删掉 filter。
- **[low/maintainability]** `143` CJK 判断写成字面字符区间 `[一-鿿]`，可读性差、易被误改成错字，也与文件顶部的 `\u4e00-\u9fa5` 写法不一致。建议统一使用 `\u4e00-\u9fff` 转义形式并抽成常量。

### `src/lib/mermaid-fence.ts`（2 条）

- **[high/bug]** `13` 闭合围栏用 `\1` 反向引用要求与开启围栏“完全同字符同长度”，与 CommonMark（闭合围栏只需同字符且长度 ≥ 开启围栏）不一致，会在“开启 ``` / 闭合 ````”这类写法下产生**跨越围栏的超长匹配**：惰性 `([\s\S]*?)` 会跳过 4 个反引号那一行，一直找到后面某一行恰好 3 个反引号才结束。后果是 `source` 把中间的正文（如 `graph TD` 之后的 ```` ```` ```` 与段落）全部吞进去，`replaceMermaidFences` 再用替换结果覆盖整段 → **用户的正文段落被整段删除**，属于本仓库最需警惕的数据丢失类问题。

另外两处与 CommonMark 的偏差也一并记录（影响较小，但会造成图表静默不渲染）：
1. `[ \t]{0,3}` 只接受 ≤3 缩进，导入的网页/EPUB 章节里嵌套在列表项内的 mermaid 围栏（常见 4+ 空格缩进）会被漏掉；
2. 不感知外层围栏，位于更长围栏（如 ````` ````markdown ````` 或 `~~~` 包裹）代码示例内部的 ```mermaid 会被误提取，替换后破坏示例代码块。

建议：闭合围栏改为单独捕获再在循环里校验“同字符且长度 ≥ 开启”，或对整段 Markdown 做逐行状态机扫描（同时维护外层围栏栈），这样缩进与嵌套也能正确处理。
- **[low/performance]** `24` `hasMermaidFence` 为了得到一个布尔值，会把整篇 Markdown 全量匹配一遍，并把每个围栏正文（大章节可达数十 KB～数百 KB）都物化成 `MermaidFence` 对象再丢弃；在“判断是否含图 → 决定是否走 AI 重写”的路径上（每个章节都会调用）属于不必要的开销，且惰性 `[\s\S]*?` 在未闭合围栏较多时是接近 O(n²) 的扫描。

同时提醒：`FENCE_PATTERN` 是模块级带 `g` 标志的共享正则，`matchAll` 不会污染它的 `lastIndex`，但直接改成 `FENCE_PATTERN.test(...)` 会让 `lastIndex` 在调用间残留，导致同一段文本第二次判定为 false —— 这是很容易踩到的坑。请用 `search`（它会临时把 `lastIndex` 置 0 并还原），或为判定单独定义一个不带 `g` 的正则。

### `src/lib/mermaid-graph.ts`（4 条）

- **[medium/security]** `4` `escapeLabel` 只处理了 `"` 与 `|`，存在两个问题：
1) **注入/渲染破坏**：`node.label`、`node.role`、`edge.label` 都来自 SQLite 与 AI 生成内容（书名、批注、实体名），其中若包含反引号 ``` ` ```，会让调用方 `mermaidFence()` 生成的 ```mermaid 代码围栏提前闭合/嵌套，破坏导出的 Markdown，甚至插入其他语法；包含 `<`/`>` 时，本应用内因 `securityLevel: 'strict'` + `htmlLabels: false` 安全，但导出的 mermaid 源码被贴到第三方渲染器（默认 `htmlLabels: true`）时，标签里的 `<img onerror=...>` 会被当作 HTML 渲染，属于 XSS 面。
2) **截断健壮性**：`text.slice(0, max - 1)` 按 UTF-16 码元截断，遇到 emoji 等代理对会切出半个字符（渲染成乱码）；label 全为被替换掉的字符时返回空串，生成 `n0[""]:::book` 这类空标签节点。
- **[medium/bug]** `37` `KnowledgeNodeType` 是 `'book' | 'note' | 'concept'`（shared/types.ts:588），但这里只声明了 `book` 与 `concept` 两个 classDef。当 `node.type === 'note'` 时，上面输出的是 `nX["..."]:::note`，而 `note` 类没有定义，节点会以默认主题渲染，与其他节点样式不一致（note 类型节点在知识地图里是主要节点之一，属于视觉回归）。另外这两行 classDef 的颜色与 `relationGraphToMermaid` 里的 `concept` 完全重复硬编码，而 `src/lib/mermaid.ts` 已通过 `themeVariables` 统一主题，色值散落两处后续改主题容易漏改。
- **[medium/bug]** `56` 这里直接用运行时数据作为索引与文案，有两个隐患：
1) `RELATION_CLASS[node.kind]` 只做了编译期穷举保证；`graph` 来自 AI 生成再落库（`generateRelationGraph`），若返回 `kind` 为 `'group'`/`'animal'`/空串等联合类型之外的值，这里会得到 `undefined`，生成 `["..."]:::undefined` 的非法 class 引用，节点失去样式（`node.kind` 还会原样出现在标签里）。
2) 标签中的 `node.kind`、`node.role` 是英文原词直接拼给用户看，而同文件的 `edgeLabel()` 走了 `t('书')`、`t('跨书')` 等 i18n，中英文混排不一致。
- **[low/bug]** `20` `ids` 以 `node.id` 为键做去重映射，但 `nodeId(index)` 是按数组下标生成的：如果数据里出现重复 `node.id`（知识地图来自多表 JOIN、关系图来自 AI JSON，均无唯一性约束），Map 只会保留最后一个下标，而前面的 `forEach` 又已经为每个下标输出了节点行。结果是图中出现若干没有任何连边的「孤儿重复节点」，且所有边都指向最后一个下标，用户看到的图谱与数据不一致。建议在构建映射时按 `node.id` 去重（只输出首次出现的节点），并对未命中的 `ids.get(node.id)!` 做显式兜底而非非空断言。

### `src/lib/mermaid-html.ts`（3 条）

- **[medium/security]** `24` **XSS / 注入风险（纵深防御缺失）**：这里把 `renderSvg` 返回的字符串直接拼进 HTML 交给 cheerio 解析插入，等同于 innerHTML 语义——SVG 内若包含 `<script>`、`<foreignObject>`、`on*` 事件属性或 `javascript:` 链接，会原样进入导出页。导出页是自包含 HTML，用户通常会用浏览器打开甚至丢到静态托管（见 `blog-export.ts:59`），而 mermaid 源码可能来自导入的网页正文/剪藏，属于不可信输入。虽然默认实现 `renderMermaidSvg` 设置了 `securityLevel: 'strict'`，但 `renderSvg` 是可注入参数，本函数不应假设其输出一定安全。建议插入前做一次白名单清洗（移除 script/foreignObject、`on*` 属性、非 http(s)/data 的 href），并在注释中说明约定。

**同时缺少空结果校验**：`renderSvg` 返回空串/空白时仍会执行替换并置 `replaced = true`，导致原始代码块被一个空 div 顶掉，导出页里该图表内容彻底丢失（而 catch 分支只处理抛错的情况）；另外 `code.parent()` 在 cheerio 中可能是空集合，此时 `replaceWith` 是静默 no-op，但 `replaced` 仍被置真，返回的是重新序列化过的 HTML。建议显式校验后再替换。
- **[low/maintainability]** `16` **硬编码字符串重复**：`'language-mermaid'`（快路径判断 + 选择器）与 `'mermaid-diagram'`（包装 div class）在文件里以字面量出现三次，且与 `src/components/Markdown.tsx`、导出页 CSS、测试里的类名相互耦合；一旦类名调整很容易只改到其中一处，导致快路径提前 return 而选择器其实能匹配（或反之）。建议提取为具名常量复用。
- **[low/maintainability]** `27` **静默吞掉所有异常**：空 catch 把「图表语法错误」「运行环境无 DOM」和真正的编程错误（如 `renderSvg` 内部 TypeError、依赖未加载）一并吞掉，图表永远渲染不出来时没有任何可诊断线索，导出结果看起来又完全正常，属于很难排查的静默失败。建议至少收敛首个失败原因输出一次调试日志（注意不要打印整段用户内容，避免导出日志泄露正文）。

### `src/lib/mermaid.ts`（8 条）

- **[medium/bug]** `106` **动态 import 失败被永久缓存，功能会整会话不可用**

`loader` 只赋值一次，如果 `import('mermaid')` 因偶发原因失败（dev 环境 chunk 加载失败、打包资源未就绪、Renderer 首次网络/磁盘抖动），缓存下来的是一个 **rejected promise**。之后 `loadMermaid()` 每次都直接返回这个 rejected promise，重试永远不会再触发 `import()`，于是本页内所有 mermaid 渲染都会持续失败（`Markdown.tsx` 的 `.catch` 把错误吞掉，用户只会一直看到代码块，只能重启应用恢复）。建议失败时把 `loader` 置回 `null`，让下一次调用可以重试。
- **[medium/bug]** `125` **全局单例上的 initialize/render 并发竞态**

`mermaid` 是进程级全局单例，`initialize()` 会覆盖它的**全局配置**，`render()` 内部还会往 `document.body` 挂临时容器并按当前全局配置解析。而 `Markdown.tsx` 在同一 commit 里会为文档中的每个 mermaid 代码块挂载一个 `MermaidDiagram`，它们的 `useEffect` 几乎同时触发，于是会出现：

- A 渲染还在 `await` 中间时，B 调用 `initialize(mermaidConfig())`（例如用户刚切换主题，此时 CSS 变量已变），A 的后半段用到了新配置 → 输出配色不一致或渲染报错；
- 多个 render 的临时 DOM 容器与内部全局状态交错，mermaid 在并发 render 场景下本身就有已知的“容器找不到 / SVG 无效”问题。

建议在本模块内串行化（用一条 promise 链做队列），并把 `initialize` 与渲染分开（配置变化时再重新 initialize），例如：
```ts
let queue: Promise<unknown> = Promise.resolve()
```
然后在 `renderMermaidSvg` 里 `queue = queue.then(doRender, doRender)` 并返回其结果。
- **[low/documentation]** `6` **注释承诺的“无 DOM 环境按纸色渲染”只对部分图表成立**

`PAPER_THEME` 只覆盖了 flowchart/通用键（14 个），而 `currentThemeVariables()` 在有 DOM 时才会补充 sequenceDiagram / gantt / pie / quadrantChart 的变量。因此当 `typeof document === 'undefined'`（主进程脚本、Node 侧导出）时，时序图参与者底色、甘特任务色、饼图配色等会回落到 mermaid `theme: 'base'` 的内置默认值（偏灰白/默认蓝），并非注释所说的“都按这套配色渲染”，导出产物可能与阅读界面不一致。建议把完整调色板抽成一份共享的兜底 themeVariables（与 DOM 分支共用键表），或修正注释说明其局限。
- **[low/bug]** `31` **空值防护不足：只判断了 `document`，未判断 `documentElement`**

`document.documentElement` 在文档尚未完成解析、或 mermaid 内部在 detached document（导出用的隐藏窗口被提前销毁）上取样式时可能为 `null`，此时 `getComputedStyle(null)` 会直接抛 `TypeError`，而该异常不在 `parse` 的兜底路径里，会让整次渲染失败（`mermaid-html.ts` 会静默回退成代码块，导出结果与预期配色不一致）。建议一并做 null 检查。
- **[low/maintainability]** `33` **重复代码：CSS 变量读取逻辑与 `src/lib/flow-image.ts` 重复**

`src/lib/flow-image.ts:71` 有一段完全相同的实现：`getComputedStyle(document.documentElement).getPropertyValue('--paper-2').trim() || '#fbf8f1'`。同一个“读主题变量 + 兜底色”的逻辑分散在两个渲染模块里，兜底色（`#fbf8f1` 等）一旦调整很容易只改一处导致图表配色不一致。建议抽出共享工具（如 `src/lib/theme-vars.ts` 的 `readCssVar(root, name, fallback)`），两个模块都调用它。
- **[low/maintainability]** `98` **冗余（近似死代码）赋值**

这两行位于同一个对象字面量的末尾，而开头 `...PAPER_THEME` 已经带了 `fontFamily` / `fontSize`，且前面的键没有任何覆盖，因此这两条赋值不改变任何结果。若意图是“显式声明字体不跟随主题变量”，请加一行注释说明；否则应删除，避免后续维护者误以为这里做过主题相关处理。
- **[low/performance]** `119` **每次渲染都重复读取全部 CSS 变量并重复解析语法（性能）**

这里每个图表都会：1) 调 `getComputedStyle` + 约 20 次 `getPropertyValue`（强制样式重算），2) `parse(source)` 解析一次，3) `render(id, source)` 内部再完整解析一次。对于含多张图的长笔记，成本被放大到 N 倍，而实际配置在一次阅读中通常没有变化。

建议把 `mermaidConfig()` 结果按“主题版本/调色板签名”缓存（例如以 `document.documentElement.dataset.theme` 或读取到的 `--paper` 值作为 key），并把已渲染的 SVG 按 `source + themeKey` 做 LRU/Map 缓存，命中时直接返回。
- **[low/documentation]** `130` **注释与实际契约不符 + 缺少面向用户的错误信息**

注释只写了“解析失败时抛错”，但 `mermaid.render()`（以及上面的 `loadMermaid()`）失败同样会把原始库异常抛出：mermaid 的原始报错文本是英文且常带内部 id/DOM 细节，直接冒泡给调用方不利于统一兜底。建议用 `try/catch` 包裹 `render`，抛出带 `t()` 文案的可读错误（例如“Mermaid 图表渲染失败”），并在保留原始 message 的同时修正上面的注释说明。

### `src/lib/note-display.ts`（5 条）

- **[medium/bug]** `17` 省略号/标点归一过于粗糙，会漏判重复标题：`/…$/` 只能去掉**一个** U+2026。本仓库实际生成的截断标记并不止这一种——`electron/ai/lab.ts:781` 用 `……`（两个 U+2026）、`electron/search-index.ts:296`/`electron/search.ts:375` 还会在片段**开头**补 `…`，AI 或导入数据里也常见 ASCII `...`。于是像「注意力机制……」这类标题无法与正文前缀匹配，判定失败后卡片会标题/正文重复展示（`export.ts` 里同样会同时输出 heading 和正文）。

建议一次性剥掉首尾的多种省略号形式；另外本仓库已有去标点归一化逻辑（`electron/ai/notes.ts:1918`、`electron/import.ts:308`），比较前若能复用同一个 `normalizeText` 工具（去空白/标点、忽略大小写）会更稳，也避免重复实现。
- **[medium/bug]** `18` `trimmed.startsWith(content)` 这一分支的语义与注释里的业务意图相反，会让展示标题变短、丢信息。注释说明的是「标题是从正文截出来的，标题 = 正文前缀」，只有 `content.startsWith(trimmed)` 才成立；而 `trimmed.startsWith(content)` 意味着**正文比标题短**（正文才是前缀）。此时 `titleRepeatsContent` 返回 true，`noteDisplayTitle` 却回退到更短的 `content`：
- 卡片/知识地图标题从「因果链：从相关到可干预」退化成「因果链」；
- `src/lib/export.ts:31-34` 在 repeats 为 true 时会跳过正文输出，等于标题后半截被静默丢弃，属于导出内容缺失。

另外，极短字符串（如标题「AI」或正文一两个字）会让 `startsWith` 恒真，误判概率很高。建议：要么删掉反向分支，要么在 `noteDisplayTitle` 里取二者中较长者，并对前缀匹配加最小长度门槛。
- **[medium/bug]** `22` `noteDisplayTitle` 有三个问题：
1. **两个分支归一化不一致**：命中重复时返回 `flatten(content)`，否则返回**原始** `note.title`（可能含换行/连续空白）。调用点直接把它当单行标签用（`KnowledgeMap.tsx:685` 的图节点 label、`1048` 的 `<strong>`），多行标题会破版。这里应统一 `flatten(note.title)`。
2. **无长度上限**：命中重复时返回的是整段正文（几百字），作为「标题」渲染进卡片、图谱节点和 Markdown `### ` 标题，且段落换行被 flatten 压成一整行。`src/hooks/useShare.ts:124` 已经在外面自己 `slice(0, 60)`（还没加省略号），说明每个调用方都得重复实现截断——建议在本工具里提供统一的截断（或额外导出一个带 maxLen 的变体）。
3. **空值兜底缺失**：标题与正文都为空时 `titleRepeatsContent` 返回 true、这里返回 `''`，`export.ts` 会生成空的 `### 1. ` 标题行、图谱出现空节点标签。建议回退到本地化占位文案（项目已有 `t()`）。
- **[low/bug]** `3` `flatten` 对入参没有任何防御。虽然 `Note.title/content` 在 `shared/types.ts` 中标为 `string`、`electron/db.ts` 里也是 `NOT NULL`，但这些卡片文本还来自 EPUB/网页/微信读书/Readwise/Kindle 导入与 sync 合并结果（跨 IPC 边界的 JSON），运行时完全可能出现 `undefined`/非字符串；此时 `value.replace` 抛 `TypeError` 会直接让笔记库/知识地图整块渲染崩溃，属于可避免的白屏风险。建议加一层类型保护。
- **[low/maintainability]** `12` 两点可维护性问题：
1. kind 白名单 `point`/`claim` 以条件式硬编码在此处（`NoteKind` 还有 `condensed`/`summary`/`question`/`thought`/`highlight`）。这个集合是业务规则，导出/分享/图谱三处都依赖它，建议抽成导出的常量 `const REPEATING_TITLE_KINDS: ReadonlySet<NoteKind>`，便于复用与 `tests/` 用例覆盖。
2. `noteDisplayTitle` 先调 `titleRepeatsContent`（内部已 flatten 一次 title/content），随后又对 content 再 flatten 一次；该函数在笔记库列表和图谱节点里按卡片逐条渲染，长正文会被重复跑 `\s+` 正则。建议把归一化结果一次算好后再判定与取值，避免重复计算与两处逻辑漂移。

### `src/lib/note-index.ts`（6 条）

- **[medium/maintainability]** `10` wiki 链接解析规则与 `src/components/Markdown.tsx:13` 的内联正则 `/\[\[([^\]\n]+)\]\]/g` 完全重复，两处各自维护极易漂移（索引建好了但点击跳转/渲染规则改了，反向链接就会静默失效）。另外该正则是模块级共享的 `g` 标志对象：目前只被 `matchAll` 使用是安全的（`matchAll` 内部会克隆正则、不修改原对象 `lastIndex`），但只要后续有人加一句 `WIKI_LINK.test(...)`/`exec(...)`，跨调用残留的 `lastIndex` 就会造成漏匹配，属于隐蔽的踩坑点。建议抽成共享模块（如 `shared/wiki-link.ts`）导出 `parseWikiLinks(content)` + `normalizeWikiTitle(raw)`，内部每次新建正则或改用带索引扫描的实现。
- **[medium/bug]** `19` 标题归一化不完整，会静默丢反向链接：`[^\]\n]+` 允许 `|` 和 `#`，因此 Obsidian/Readwise 等外部来源粘贴进来的 `[[注意力|专注力]]`、`[[注意力#第三节]]` 会被整串当作 key 存进 `backlinks`，永远匹配不上 `note.title`，表现为“被引用”区域莫名缺项；同时这里对链接文本做了 `trim()`，而 `backlinksFor` 用未 trim 的 `note.title` 去查，且 `NotesPanel.openWikiLink` 又是 `candidate.title === title` 精确比较（无 trim），三处匹配口径不一致，带空格的标题会出现“能渲染但点不开 / 有反链但查不到”。建议先剥离别名与锚点并统一归一化，索引 key 与查询 key 共用同一函数。
- **[medium/bug]** `32` 把 `NoteIndex` 内部的、可变的引用数组直接交给调用方存在数据污染风险：`NoteCard` 的 `backlinks: Note[]` 拿到的是索引内部数组本身，一旦渲染层做 `.sort()`（例如按 `updatedAt` 排序）或 `.push()`，就会永久改变索引状态并影响其他卡片（`buildNoteIndex` 只在 `allNotes` 变化时重算，排序结果会“粘住”）；而模块级 `EMPTY` 是多调用方共享的同一个实例，对它的一次 `sort/clear` 会污染全局（测试里还专门断言了 `first === second` 的共享语义）。建议把对外类型收紧为 `readonly Note[]`（接口里 `backlinks: Map<string, readonly Note[]>`），并对 `EMPTY` 使用 `Object.freeze`，需要排序时在调用方 `[...backlinks].sort(...)` 拷贝。
- **[low/maintainability]** `15` `byId` 目前在生产代码里没有任何消费者：全仓检索显示只有本文件写入、以及 `tests/note-index.test.ts` 读取，`NotesPanel`/`NoteCard` 都只用 `backlinksFor`。这等于每次重建索引都为整个笔记库多建一份完整 Map（大库下的额外内存与一次全量遍历），属于无用功/死代码。建议二选一：删掉 `byId`（连同对应测试），或者把它做成真正的消费点——例如增加 `byTitle: Map<string, Note>` 供 `NotesPanel.openWikiLink` 做 O(1) 解析，替代当前每次点击都对 `allNotes` 做线性 `find`。
- **[low/performance]** `26` 去重放在整张 `backlinks` 列表上做线性 `some` 扫描，最坏情况是 O(链接数 × 该标题已有反链数)。对“枢纽型概念卡”（大量笔记反复引用同一标题、或一篇笔记里多次 `[[注意力]]`）在几百上千张卡片时会退化为近似 O(n²)，而这个模块的初衷正是替换逐卡片 `filter/includes` 的性能问题。更高效的做法：在单张笔记的循环里先用 `Set<string>` 收集该笔记引用的标题（天然完成同篇去重），再对每个标题做一次 `list.push(note)`；或维护 `Map<string, Set<string>>` 记录已加入的 note id。
- **[low/bug]** `35` 两个行为缺口：1) 索引 key 用 `note.title` 原值，未做与链接侧一致的归一化（trim/剥离别名锚点），标题带首尾空格时永远查不到反链；2) 自身链接不会被排除——笔记里写了 `[[自己的标题]]` 就会出现在自己的“被引用”列表中。另外这里返回的是索引内部数组（可被调用方 sort/push 污染，见另一条意见）。建议 `backlinksFor` 内统一归一化查询、过滤 `item.id === note.id`，并以只读形式返回（过滤本身会产生新数组，也顺带避免了内部状态外泄）。

### `src/lib/preferences.ts`（8 条）

- **[medium/bug]** `32` **bridge 属性访问在 try 之外，且可选链在这里不起保护作用**：`bridge` 是一个 Proxy，永远不为 null/undefined，`bridge?.getUiPreferences` 并不会短路；Proxy 的 get 内部直接执行 `window.api[property]`（见 `src/lib/bridge.ts`）。一旦 `window.api` 不存在（纯浏览器打开 Vite 地址、Storybook 未注入 stub 的场景），这一行会抛 TypeError 并使 `hydratePreferences()` 返回 rejected promise，而不是按预期静默跳过；`setAutoNext`/`setDailyGoal` 里同样的写法会让异常从点击事件处理器中抛出，后面的 `notify()` 也不会执行。建议把桥探测放进 try，或显式判断 `typeof window !== 'undefined' && window.api`。
- **[medium/bug]** `37` **实现与文档注释不符，且本机偏好可能被静默丢弃**：注释声明“本机已有值时优先保留本机，避免首次迁移丢失”，但代码只有在 `remote.configured === false` 时才看本机值；只要主进程已经存过 `settings().ui`（而本函数结尾第 55 行必定调用一次 `saveUiPreferences`，从第二次启动起 `configured` 恒为 true），localStorage 里的本机值就被完全忽略。叠加 `setAutoNext`/`setDailyGoal` 里 `void bridge.saveUiPreferences(...).catch(() => undefined)` 静默吞错（退出时机不巧或 IPC 失败时不会重试），用户的改动就会在下次启动被回滚且无任何提示。建议：本机存在值且比远程更新（可写入时间戳）时优先本机，或至少为远程写入失败增加重试/日志；否则请修正注释以免误导。
- **[medium/maintainability]** `42` **代码规范：此处为嵌套三元表达式**（`rawGoal` 同样如此），多层条件嵌套在布尔/数值混合返回时很难读，也容易出现上面 `remote.autoNext` 被隐式当作 boolean 的问题。建议抽成小函数表达优先级。
- **[medium/bug]** `48` **启动竞态：hydrate 结果会无条件覆盖 localStorage**，`bridge.getUiPreferences()` 的 IPC 往返是不定长的，而 `SettingsDialog` 在应用挂载后立即可交互。若用户在 `readAutoNextRaw()`/`readDailyGoalRaw()` 读取之后、此处写入之前切换了偏好，这里会把旧值写回并连带把旧值 `saveUiPreferences` 到主进程，导致用户刚刚做的改动被静默回滚（属于会丢用户编辑的状态类 bug）。建议记录 hydrate 开始时间/“用户已修改”标记，写入前重新读取当前值或跳过覆盖。
- **[medium/bug]** `55` **通知时机错误**：`notify()` 放在 `await bridge.saveUiPreferences(...)` 之后，若远程保存抛错（外层 catch 直接吞掉），localStorage 已经被更新但订阅方收不到通知；`Library.tsx` / `Reader.tsx` 用 `useSyncExternalStore(subscribePreferences, getDailyGoal)` 直接读 localStorage，界面会一直显示旧的每日目标/自动翻页状态，直到下一次无关事件。另外远程保存失败被完全静默，建议至少 `reportRendererError` 记录。应先 `notify()` 再同步远程。
- **[low/maintainability]** `1` **导入路径冗余**：本文件已位于 `src/lib/` 下，`'../lib/bridge.js'` 实际解析到的仍是 `src/lib/bridge.js`，绕了一圈回到自己所在目录，容易让读者误以为引用了别的模块。建议改为 `'./bridge.js'`。
- **[low/maintainability]** `47` **重复代码 + 魔法数字**：上限 `240` 在本文件出现 3 次（此处、`getDailyGoal`、`setDailyGoal`），且与 `electron/settings.ts` 的 240 重复定义；「有限正数则四舍五入并钳制，否则为 0」这段逻辑也在三处各写一遍，未来调整上限（或改成共享常量 `MAX_DAILY_GOAL`）时极易漏改造成渲染层与主进程不一致。建议抽 `const MAX_DAILY_GOAL = 240` 与 `function normalizeGoal(raw: number): number`。同理 `readAutoNextRaw`/`readDailyGoalRaw` 只是 key 不同，可合并为 `readRaw(key: string)`。
- **[low/bug]** `73` **远程写入失败被彻底静默，无重试/上报**：`void ...catch(() => undefined)` 使本地与主进程状态永久性偏离，而下次启动 `hydratePreferences` 又以远程值为准（见上文），用户会看到「设置了但重启后丢失」。建议失败时保留待同步标记并在下次 hydrate 前重试，或至少调用 `reportRendererError` 记录；`setDailyGoal` 同理。

### `src/lib/publish-cover.ts`（8 条）

- **[medium/bug]** `58` `wrap` 以“逐字符 + 宽度判断”断行，对 CJK 是合理的，但会把拉丁字母单词从中间劈开（如 `Understanding` → `Understandi` / `ng`）。本产品会导入 Kindle / Readwise / 网页剪藏，英文书名和作者名很常见，封面标题出现断词会直接影响可发布质量。建议先按空格分词，仅当单词本身超宽时才退化为逐字符断行。
- **[medium/bug]** `85` 降级路径存在两个问题：
1. 循环 `size -= 4` 从 88 递减，实际只试到 48，`size >= 46` 中的 46 从未被测试过就直接进入兜底；而兜底里 `lineHeight: 61` 又是 `Math.round(46 * 1.32)` 的手工硬编码，字号常量与行高公式重复定义，日后改 `1.32` 或最小字号时极易漏改造成行距不一致。
2. `.slice(0, 3)` 会把超出 3 行的标题静默丢弃，封面（同时也是 Open Graph 图）上呈现一句被截断、没有省略号的标题，用户无法察觉内容缺失。建议至少补 `…`，或在标题过长时压缩显示。
- **[medium/bug]** `98` `PALETTES[input.style ?? 'paper']` 只防了 `undefined`，没有防非法值。`PublishCoverInput` 是对外导出的 API，style 实际常来自持久化数据（如 metadata.json 里的 `coverStyle`、导入的笔记 JSON）或后续新增的样式枚举，一旦传入未知字符串，`palette` 为 `undefined`，下一行 `palette.background[0]` 直接抛 `TypeError: Cannot read properties of undefined`，导致整个发布/导出流程失败且报错信息与业务无关。建议加兜底。
- **[medium/bug]** `154` `input.author.trim()` 与下一行的 `input.date` 都未做空值防护，而同函数内 `title`/`description` 却做了 `?? ''` 与 `||` 兜底，处理不一致。`author`/`date` 在 TS 类型上是必填，但运行时数据来源是 Electron IPC / SQLite / 第三方导入（Kindle、Readwise 常缺 author），传入 `undefined` 或 `null` 会抛 `TypeError: input.author.trim is not a function`，用户只看到封面生成失败。另外 `input.author.trim()` 重复调用两次，建议提成局部变量。
- **[low/performance]** `77` 性能：`fitTitle` 最多做 11 轮字号尝试，每轮调用 `wrap`，而 `wrap` 对每个字符都调用一次 `ctx.measureText`。一个 60 字的标题约产生 600+ 次 `measureText`（Canvas 文本测量会触发布局引擎，是相对昂贵的操作），随后还要执行 `toDataURL('image/png')` 生成 1200×630 的 PNG。PublishDialog 里标题/摘要每变一次（仅 80ms debounce）都会重跑整套流程并生成上百 KB 的 base64 字符串用于 `setCover`，长标题时会有明显掉帧。建议：按字号缓存单字符宽度表（CJK 等宽可整批复用），或先用二分/粗粒度步长（-8）定位再用 -2 微调，减少 measureText 次数。
- **[low/maintainability]** `118` 重复赋值：上一次设置 `fillStyle` 之后到此处只改了 `ctx.font`，画布状态没有变化，这里的 `ctx.fillStyle = palette.accent` 是冗余的。同时 `86/74/6/132`、`120/92`、`120/116` 等布局坐标与下方 `120`、`1080`、`556`、`588` 等边距散落各处，建议抽成 `LAYOUT` 常量（如 `MARGIN_X = 120`、`CONTENT_RIGHT = 1080`），否则改一处边距就要全文件搜索。
- **[low/maintainability]** `142` `description` 先被 `slice(0, 72)` 截断（未按词边界，可能切在英文单词中间且无省略号），随后 `wrap(...).slice(0, 2)` 又可能二次截断，最终封面文案被无声砍掉。72 与 2 是排版业务参数，建议提为具名常量并注明含义；同时第二行被截断时补 `…`，避免导出到 OG 图的文案看起来像乱码。
- **[low/bug]** `168` `coverBase64` 的兜底 `: dataUrl` 有隐患：调用方 publish-package.ts:85 会把它直接交给 `atob()`。若传入的是 `data:image/svg+xml;utf8,...`、`http(s)://...` 之类的非 base64 data URL，函数会原样返回整串文本，`atob` 随即抛出 `InvalidCharacterError`，报错与真实原因（封面格式不符）脱节；若传入空串则返回空串，会写出一个 0 字节的 cover.png。建议校验前缀，不合法时抛出带业务语义的错误（可复用 i18n 文案）。

### `src/lib/publish-package.ts`（8 条）

- **[high/bug]** `85` `atob` 解码没有任何防护，存在两个实际缺陷：
1. `coverBase64` 只是取第一个逗号之后的内容，并不校验 `;base64` 标记。若上游传来的是非 base64 data URL（例如 `data:image/svg+xml,...`、被截断的字符串），`atob` 会抛 DOMException，而 PublishDialog 直接把 `err.message` 显示给用户，用户看到的是不可读的英文技术错误，违反“异步函数必须给出友好错误提示”的要求。
2. 更危险的是静默失败：当 `coverDataUrl === 'data:image/png;base64,'`（封面渲染完成但 payload 为空）时，`atob` 返回空串，于是包里写入一个 0 字节的 `cover.png`，而 `index.html` 的 `<img>`/OG 图片都引用它 —— 产出的是封面损坏的发布包，用户和本地都无感知。

建议在解码前校验 data URL 格式、捕获异常并转成本地化提示，且校验解码结果非空。新增文案记得补进 `src/lib/locales/en.json`。
- **[medium/bug]** `40` 把句子拆成 `t('《')`、`t('》')`、`t('读书笔记发布包')` 三段分别翻译，已经产生了实际的输出缺陷：en.json 中 `"《"` → `“`、`"读书笔记发布包"` → `Reading notes package`，拼接后英文 README 首行是 `“Dune”Reading notes package`——右引号和单词之间缺空格。而且分片段翻译无法处理语序差异（如需要 “Package for reading notes of Dune” 的语种）。建议改成整句 key（用占位符或前缀式写法），保证拼接后有可读的空格与语序。
- **[medium/maintainability]** `72` description 的回退逻辑在两个地方用不同长度各算一遍：这里给 `buildBookBlogHtml` 传 `undefined`，由 blog-export.ts 内部用 `bookDescription(args.markdown)`（默认 **150**）兜底；而 metadata.json 这里用 **300**。结果是同一份发布包里 `index.html` 的 `<meta description>` / OG description 与 `metadata.json` 的 description 不一致（BookCompose.tsx 里还另有一处 140），下游若做校验或重新发布会对不上。建议只计算一次并复用同一个变量（另外 300 字符也超出 OG 推荐的 ~200 字节安全长度）。
- **[medium/performance]** `93` `zipSync` 是同步压缩：level 6 deflate 会在渲染进程主线程上跑完整份 HTML（含内联的 Mermaid SVG）与 Markdown，一本笔记量级的书动辄几百 KB～几 MB，导出时对话框会明显卡顿甚至无响应（busy 态的转圈也在同一线程上无法重绘）。fflate 提供了异步版本 `zip(files, (err, data) => …)`，或包一层 Promise 用 `await`，可以保持 UI 可交互；若坚持用 `zipSync`，至少应降到 level 1～3 以减少阻塞时间。
- **[low/bug]** `31` `safeName` 的输出会拼成 `pkg.fileName` 并传给 `bridge.saveBinary` 参与真实磁盘写入。这里过滤了 `/ \ : * ? " < > | # % { }`，路径穿越已防住，但仍遗漏：控制字符（\n、\r、\0，从网页剪藏/微信读书导入的标题里可能出现）、以及 `slice(0, 70)` 在 `trim()` 之后执行导致结尾残留空格（与后面的 " 发布包" 拼接出双空格）。这些在 macOS 上是无效文件名，Electron 保存对话框会直接失败且原因难排查。建议再过滤控制字符并去掉结尾的点/空格。
- **[low/maintainability]** `74` `source` 是写入 metadata.json 的机器可读字段（静态站/脚本可能据此识别数据来源），用 `t()` 让它随应用 UI 语言变化（英文下可能变成另一串值），会让同一本书两次导出的元数据不一致。建议固定为产品标识常量（如 `ThinRead`），仅在 README.txt 这类人读文案里做本地化。
- **[low/bug]** `84` 封面前置校验发生在 `await buildBookBlogHtml(...)` 之后：Mermaid 图表内联、模板渲染这些开销可能耗时数百毫秒到数秒，等做完才发现“封面还没生成”并抛错，用户白等一次还得重试。输入合法性校验应放在函数最前面（在任何异步/昂贵操作之前），失败即快速返回。
- **[low/documentation]** `87` 同一包里存在两套标题：HTML/metadata/文件名用 `articleTitle`（`title.trim() || bookTitle`），而 README 首行与三个引用文件用 `input.bookTitle`。从引用规范角度看 citation 用书名是对的，但 README 描述的是同一个包却与页面主标题不同，容易让用户以为导出错书。若这是有意区分，建议在此加一行注释说明“引用条目著录原书而非文章标题”；否则应复用 `articleTitle`。

### `src/lib/reading-plan.ts`（4 条）

- **[high/bug]** `10` **输入未校验，异常值会静默扩散成 `NaN-NaN-NaN` 并写回数据库**：`startDate` 来自 `ReadingPlanRecord.startDate`（经 IPC 从 SQLite 读出后再次传给 `buildReadingPlan`），一旦历史数据/导入数据里出现空串、非补零或非法格式，`Number(...)` 会得到 NaN；此时 `month || 1`、`day || 1` 会把 0 或非法值“修正”成 1，最终 `new Date(NaN, ...)` 为 Invalid Date，`readingPlanDateKey` 返回 `"NaN-NaN-NaN"`，导致计划中每一天的 date 全部相同且非法（`Library.tsx`/弹窗里 `date.slice(5).replace(...)` 会直接显示 NaN 文本，且该脏数据会被 `saveReadingPlan` 持久化）。此外 `(month || 1)` 会把 `month === 0` 这类明显非法输入静默当作 1 月处理。建议显式校验格式与 `getTime()`，非法时回退到当天或抛错。
- **[medium/bug]** `16` **NaN 会穿透导致 UI 显示“约 NaN 分钟”**：`chars` 在类型上是 `number`，但这里的数据来自 IPC/导入器（如 `types.ts` 中同类字段存在 `chars?: number` 的可选定义），运行时可能传入 `undefined`/`NaN`。此时 `Math.round(NaN)` 为 NaN，而 `Math.max(1, NaN)` 的结果仍是 NaN（不会回落到 1），`readingPlanMinutes` 的返回值随后被直接渲染（`ReadingPlanDialog.tsx` 第 44 行、`Library.tsx` 第 371 行）。建议先做有限性归一。
- **[medium/maintainability]** `46` **死代码（永远不成立的分支）**：循环体末尾的 `if (chars >= target) flush()` 已经保证每轮结束时 `chapterIds` 为空且 `chars === 0`（`target = minutes * CHARS_PER_MINUTE >= 400 > 0`）。因此下一轮开始时 `chars >= target` 恒为 false，这里的首个判断分支永远不会进入，属于无效逻辑，会误导后续维护者以为存在“跨天累积”的处理。建议直接删除该行（保留循环后的 `if (chars >= target) flush()` 与末尾的 `flush()`）。
- **[low/maintainability]** `29` **魔法数字 + 默认值重复三处**：`1440`（一天的分钟上限）与兜底值 `30` 属于业务参数，但 `30` 同时出现在形参默认值 `dailyMinutes = 30` 与这里的 `|| 30`，而调用方 `ReadingPlanDialog.tsx` 又各自硬编码了 `useState(30)`、`getDailyGoal() || 30` 和 `MINUTE_OPTIONS`。默认值一旦调整极易出现不一致（例如某天把默认改成 20，`Number(0) || 30` 这条路径仍会回退到 30）。建议抽成导出常量统一管理。

### `src/lib/reading-stats.ts`（10 条）

- **[high/bug]** `37` `load()` 把「JSON 损坏 / 数据结构非法」和「没有数据」一律归零返回。而 `addReadingSeconds()` 是基于 `load()` 的结果累加后立即 `save()`，一旦 storage 内容被截断或污染（旧版本格式、QuotaExceeded 造成的半写入、外部工具改坏），本次调用就会用「只含这一条增量」的对象整体覆盖 storage，历史 days/books/total 全部丢失且不可恢复。这属于用户数据丢失路径，建议让 `load()` 能区分 corrupted 与 empty（如返回 `{ stats, corrupted }` 或抛错），corrupted 时先把原始串备份到 `STORAGE_KEY + '-bak'` 并跳过覆盖写，等 `hydrateReadingStats()` 以数据库为准修复。
- **[medium/bug]** `73` 这一行在 `try` 之外访问 `bridge.getReadingStats`。`bridge` 是 Proxy（src/lib/bridge.ts:14），其 get 处理器直接读 `window.api`，当 `window.api` 尚未注入（Web 版 / Storybook / preload 失败）时会抛 TypeError，使 `hydrateReadingStats()` 变成 rejected promise；App.tsx:548 并发调用它时会产生未处理拒绝，与注释「统计同步失败不阻塞启动」相悖。建议把该守卫移入 try 内，或先安全取引用：`const get = bridge?.getReadingStats; if (typeof get !== 'function') return`（同样包 try）。
- **[medium/bug]** `80` 两个问题：1) `local` 是 `await bridge.getReadingStats()` **之前**的快照，await 窗口期内 `addReadingSeconds()` 完全可能已写入新的增量（Reader 每 15s 计时一次），这里用过期快照 `save(merged)` 会把这段增量从缓存抹掉；若对应的 `recordReading` IPC 又失败，则永久丢失。应在写回前重新 `load()`。2) `mergeReadingStats` 返回的是主进程的权威合并结果（Promise<ReadingStatsData>），当前被丢弃，缓存可能与 DB 归一化后的结果不一致。建议 `save(await bridge.mergeReadingStats(merged))` 或 merge 后再落盘。
- **[medium/bug]** `105` `bridge?.recordReading` 的属性访问同样可能在 Proxy get 内部抛 TypeError（`window.api` 为 undefined），而这段代码不在 try/catch 中，异常会顺着 `addReadingSeconds()` 抛给调用方 —— Reader.tsx:772 是在计时器回调里调用的，会让阅读主流程报错，与「统计失败不影响阅读」的设计目标冲突。建议整段包 try/catch，并先判类型：`const record = bridge?.recordReading; if (typeof record === 'function') ...`。另外 `.catch(() => undefined)` 把 IPC 写入失败彻底静默，叠加启动时「以数据库为准」覆盖本地缓存的策略，这段统计会永久丢失，建议至少记录一次失败并在后续 tick 重试补偿。
- **[medium/bug]** `110` `shiftKey` 对非法键没有任何防护：`key.split('-').map(Number)` 对 "abc" 得到 NaN，`year!` 的非空断言只是骗过类型检查（实际是 NaN 而非 undefined），随后 `new Date(NaN, 0, 1)` 是 Invalid Date，`dateKey` 返回 "NaN-NaN-NaN"。函数不报错但结果错误，`computeStreaks` 的 current/longest 会被静默算错。建议先做键格式校验，非法时直接返回原 key 或回退到基于今天的偏移，避免把非法值继续喂给 Date。
- **[low/maintainability]** `1` 本文件已经在 `src/lib/` 目录下，`../lib/bridge.js` 实际解析回 `src/lib/bridge.js`（绕一圈回到同目录），会误导读者以为 bridge 在别处。建议写成 `./bridge.js`。
- **[low/maintainability]** `22` 这里只校验 value 不校验 key 格式，而 `mergeStats()` 用 `/^\d{4}-\d{2}-\d{2}$/` 过滤，两处规则不一致：storage 被污染后非法键会绕过 load 直接进入 `computeStreaks`/`getReadingYear` 的前缀匹配，进而触发 shiftKey 的 NaN 问题。此外 days 与 books 这两段 entries 过滤逻辑几乎完全重复（mergeStats 里又重复一次）。建议抽出 `isDateKey()` 与 `sanitizeCounts(records, validateKey)` 统一复用。
- **[low/performance]** `160` 每个对外查询函数都各自调用一次 `load()`（每次都是整份 JSON.parse）。StatsView.tsx 一次渲染就会触发 `getReadingSummary` + `getReadingHeatmap` + `getReadingMonth` + `getReadingYear`×2，即 5 次全量解析；years 越多、days 记录越长，开销越明显，而且发生在渲染路径上。建议在模块内缓存解析结果（`save()` 时失效），或让内部函数接收已加载的 stats 参数复用同一份数据。
- **[low/performance]** `247` `Object.entries(stats.days)` 在 12 次循环内部被反复重建，复杂度 O(12×N) 且产生大量临时数组；下面 `activeDays` 又第三次遍历同一份数据。建议 entries 只取一次，单次遍历同时完成按月归桶、求和与 activeDays 统计。另外 `${year}-${String(index+1).padStart(2,'0')}` 这类键/前缀拼写与 `dateKey`、`getReadingMonth` 中重复出现，建议抽成公共 helper（如 `monthKey(y, m)`）。
- **[low/maintainability]** `292` 全仓库检索后，`unlockedMilestones` 除了单测之外没有任何生产调用点（StatsView 只用了 `nextStreakMilestone`），属于未被使用的导出/死代码。如果分享卡片或徽章 UI 本应展示「已解锁里程碑」，请在对应位置接入；否则建议删除以缩小维护面。

### `src/lib/relation-layout.ts`（5 条）

- **[medium/bug]** `32` 浮点精度问题：`orientation` 的返回值在调用方（LabRelationGraph 中由 d3-force 迭代产生）几乎不可能恰好为 `0`，因此这四个共线分支实际永远不会命中，`onSegment` 里的 `0.001` 容差也成了死代码——真正需要被识别的“共线重叠 / T 型贴合”交叉会被漏掉，打分偏低从而选出更差布局。另外末尾的 `(o1 > 0) !== (o2 > 0)` 把 `0` 归入负侧，属于不严格的跨立判断（CLRS 版本要求严格异号）。建议统一用 EPS 判定。
- **[medium/bug]** `41` 标签宽度估算存在两个问题：1) 用 `label.length * 11` 按 UTF-16 码元数估算像素宽，与真实渲染字体（EDGE_LABEL_STYLE fontSize 10 / PingFang 中文约 1em/字）不符：中文标签会被低估（实际更宽→文本溢出，且 `countOverlaps` 漏算真实重叠，评分反而偏向拥挤布局），长 ASCII 标签会被高估（无谓撑宽）。此外代理项（emoji）会被计为 2 个字符。2) `Math.min(180, ...)` 在 `Math.max(circleSize, ...)` 之后执行，当 `circleSize > 180` 时返回宽度会小于圆形本身，与 `max` 的意图相悖，节点盒会比圆更窄。建议把 180/11/14 提成具名常量并按字符宽度（CJK 全角≈1em，拉丁≈0.55em）加权估算。
- **[medium/bug]** `52` 缺少数值有效性校验：调用方用 `node.x ?? 600` 兜底（LabRelationGraph:417），但 `??` 不能拦截 `NaN`。一旦力导向仿真产生 NaN 坐标，`segmentsCross` / `countOverlaps` 中所有比较都为 false，交叉数会被静默算成 0，导致该轮 attempt 拿到“虚假最优分”并被选为最终布局（图形错乱且无任何报错）。建议对非有限坐标直接跳过（或计入惩罚分）。
- **[low/documentation]** `21` 注释与实现矛盾（且测试已固化当前行为）：`segmentsCross` 本身并不排除共享端点，`tests/relation-layout.test.ts:12` 断言的正是共享端点 (10,0) 返回 `true`。“共享端点不算交叉”这一策略实际由调用方 `countCrossings` 通过跳过共用节点来实现。当前注释会误导后续维护者以为可以安全地对相邻边调用该函数，建议在 `countCrossings` 上说明，并修正此处 JSDoc。
- **[low/performance]** `55` 性能：`countCrossings` 为 O(E²)，且在 LabRelationGraph 的多轮 attempt 循环内与 280 次 tick 一起被反复调用，边数上百时开销明显。建议先做 AABB 包围盒快速排除（`max(ax,bx) < min(cx,dx)` 等）再进入 orientation 计算，并把 `points.get` 结果按边预取一次，避免内层重复 Map 查找。同时这里内联的 `{ x: number; y: number }` 在本文件出现 7 次，建议抽成 `export interface Point` 复用（含 `edges: Array<{ source: string; target: string }>` 也可复用共享的 RelationEdge 类型）。

### `src/lib/report-error.ts`（4 条）

- **[high/bug]** `25` `void` 只是丢弃 Promise，并不会捕获 rejection：`logRendererError` 走的是 `ipcRenderer.invoke`，主进程 handler 抛错、channel 未注册（旧版本 preload）或窗口被销毁时都会 reject。这与文档注释里承诺的“上报本身失败时静默”不符，并且更严重的是：未捕获的 rejection 会触发 `src/main.tsx` 里注册的 `window.addEventListener('unhandledrejection')`，它又调用本函数 → 再次发起失败的 IPC → 形成错误上报回环，瞬间刷爆本地日志。`try/catch` 只能兜住同步抛出（如 bridge Proxy 访问 `window.api` 为 undefined），兜不住异步 rejection。
- **[medium/bug]** `13` 非 Error 的抛出值信息会丢失：AI provider / IPC 失败经常 reject 一个普通对象，`String(error)` 得到 `"[object Object]"`，写进日志后完全无法定位；同样 `error.cause`（本项目里大量用 `new Error('…', { cause: err })` 包装底层错误）也从未被上报，导致只有外层文案、没有根因。建议对对象做 JSON 序列化兜底，并把 cause 一并拼进 message。
- **[medium/maintainability]** `22` 这里对 `bridge` 做了与共享契约脱钩的结构化断言：`bridge` 的类型是 `ReadingApi`（非可空，且 `logRendererError` 在 shared/types.ts 中是必需方法），所以 `| undefined` 分支和 `api?.` 属于按类型永远不会命中的死分支；同时这个匿名结构类型绕过了 `ReadingApi`，将来主进程/preload 调整 `logRendererError` 的签名或语义时，本文件不会有编译错误，问题只会在运行时静默丢日志。建议直接用共享类型调用，保留 `try/catch` 处理 Proxy 取不到 `window.api` 的同步抛错即可。
- **[low/style]** `1` 本文件位于 `src/lib/`，`'../lib/bridge.js'` 却绕出去再绕回同一目录（等价于 `'./bridge.js'`），属于自指路径，后续把该文件挪到 `src/lib/error/` 之类位置时容易误导，也让读者误以为引用的是另一个 lib 目录。

### `src/lib/search-merge.ts`（3 条）

- **[medium/bug]** `23` 融合后只保留“先出现的那条对象”，另一路的字段被静默丢弃：`score`（融合分）没有回写到返回值，`entries.set` 时保留的是 base（关键词）版本的 `item`，其 `source`/`snippet`/`score` 均为关键词版本。由于 `SearchResult.source === 'semantic'` 是 SearchDialog 渲染“语义”徽标（SearchDialog.tsx:341）以及后续增量合并（`current.filter((item) => item.source === 'semantic')`，第 131 行）的唯一依据，结果是**只有同时命中两路、最该被标记为语义补强的条目反而丢掉了 semantic 标记**，并在下一次增量合并时被当成普通关键词结果重新排序，排序不稳定。建议：合并时把两路信息都保留下来，例如 `{ ...current.item, ...（extra 的补充字段）, source: current.source === 'semantic' || item.source === 'semantic' ? 'semantic' : ... }`，或至少在 `entries` 中记录 `sources: Set<'keyword'|'semantic'>` 并在输出时写回。
- **[low/bug]** `13` 隐式契约未文档化且易被误用：这里把“数组下标”当成原始名次，要求调用方必须传入检索层按名次排序后的**完整**结果列表。SearchDialog.tsx:131 传入的 extra 是 `current.filter(item => item.source === 'semantic')`（已被过滤/重排过的子集），此时下标不再代表真实语义名次，靠前的条目会获得远高于其原始名次的分数（榜首 1/(k+1) ≈ 0.0164），使增量合并后的排序非幂等、可跳变。此外若同一列表内出现重复条目（同一 key 两次），会被累加两次分数造成虚高。建议：在 JSDoc 中明确“入参必须是按名次排序的完整列表、每个列表内不得重复”，或改为接收 `{ item, rank }` 形式的输入以显式携带名次。
- **[low/maintainability]** `17` 硬编码业务参数：RRF 常数 k=60 直接写死在表达式里，而 `weight` 两次调用都传 1，等于没有生效的“两路权重”，语义检索与关键词检索的可信度差异（通常关键词权重更高）无法体现。建议提取为具名常量并在注释里说明取值依据，同时给 `add` 的权重提供默认值/导出配置，便于后续调参和单测覆盖。

### `src/lib/sentence-focus.ts`（6 条）

- **[high/bug]** `17` `canWrap` 显式放行了 `<br>` 子节点，但下面 `wrapSentences` 是用 `block.textContent` 重建整个段落内容，重建时 `<br>` 元素会全部丢失（`textContent` 不包含换行信息）。EPUB/网页正文里的诗歌、歌词、地址、代码说明等大量使用 `<br>` 换行，开启逐句专注后这些行会被合并成一行，关闭后也无法还原（原始换行结构已不可恢复）。建议：要么在 `canWrap` 中把 `BR` 也视为不可包装（`return false`），要么在重建时按 `<br>` 分段遍历 childNodes 保留换行节点。
- **[high/bug]** `37` 重建 span 时句子之间的原始空白全部丢失：`splitSentences` 里对每句做了 `trim()`（连段落首部的全角缩进 `　　` 也会被裁掉），这里只在句子以 ASCII `.!?` 结尾时补一个空格。于是:
1. 以 `；;，、` 或中文 `。！？` 结尾后又跟空格的英文/混排文本会被粘连（"First; Second" → "First;Second"）；
2. 原文中的换行 `\n`（regex 里把 `\n` 当分隔符）被完全吞掉，两行文字直接拼在一起；
3. 段落的 `textContent` 与原文不再一致，会直接破坏依赖文本偏移量的高亮/选区/引用定位（剪藏、批注 anchor）以及用户复制出来的正文。
建议保留原始分隔文本：切分时同时捕获句子之间的分隔字符串，重建时按原样插回，而不是用 `/[.!?]$/` 猜测补空格。
- **[medium/bug]** `23` 这个正则有两个会造成正文内容丢失/错切的问题：
1. 结尾标点只允许匹配一个字符（`[。！？!?；;.]?`），因此连续标点会被丢弃："Wow!!! Great" → ["Wow!", " Great"]，多余的 "!!" 永久消失；中文 "太好了！！！" 同理只剩一个 "！"。
2. `.` 既在排除类又在结束类中，会把小数和缩写错切："圆周率约 3.14" → "3." + "14"，"Mr. Smith" → "Mr." + " Smith"，切完之后还会额外插入空格，正文被改写。
建议改用 lookbehind 按“标点簇”切分并保留全部标点与分隔符，例如 `text.split(/(?<=[。！？!?；;]+|\n)/)` 形式，或对数字/常见缩写做保护。
- **[medium/bug]** `52` 还原逻辑不完整：`wrapSentences` 额外插入的分隔空格文本节点在这里没有被移除（`replaceWith` 只替换了 span），关闭逐句专注后段落会残留多余空格，且下次开启时又会再补一次，反复开关会不断累积空白 —— 这与函数注释“还原成普通文本节点，避免影响后续选择、引用和复制”的意图相反。另外对每个 span 都调用一次 `parent.normalize()`，在同一段落内是重复的 O(n²) 文本节点合并。建议：包装时给分隔节点打标记（如 `data-sentence-sep` 或收集到 WeakSet），unwrap 时一并删除；并按 parent 去重后只 normalize 一次。更稳妥的做法是 unwrap 时直接用 wrap 前保存的原始 textContent 还原整段。
- **[low/maintainability]** `3` `BLOCK_SELECTOR` 用「容器类名 × 标签名」手工枚举，8 个字符串两两重复，后续新增容器（如 `.chapter-markdown`）或标签很容易漏配一半。建议改成由容器列表与标签列表笛卡尔积生成，并把容器类名收敛成一处常量，避免与 CSS/组件中的选择器各自硬编码：
```ts
const CONTAINERS = ['.chapter-html', '.chapter-plain']
const BLOCK_TAGS = ['p', 'li', 'blockquote', 'dd']
const BLOCK_SELECTOR = CONTAINERS.flatMap((c) => BLOCK_TAGS.map((t) => `${c} ${t}`)).join(',')
```
- **[low/maintainability]** `71` `clearSentenceFocus` 在整个仓库中没有任何调用点（`Reader.tsx` 只 import 了 `focusSentenceAt / unwrapSentences / wrapSentences`），属于死代码。同时 `wrapSentences` 的返回值 `wrapped` 在调用处也被忽略。建议：要么在关闭逐句专注 / 退出 focus 态的 cleanup 中真正用上 `clearSentenceFocus`（当前 `is-active` 类只在下次点击时才清除），要么删除该导出与无用的返回值，避免维护负担。

### `src/lib/share-card.ts`（14 条）

- **[medium/bug]** `75` `TEMPLATE_KICKER` 在模块顶层求值，`t()` 依赖 i18n 模块里的可变 `locale`（见 src/lib/i18n.ts:18/66）。用户在运行时通过 `setLocale()` 切换语言后，本模块不会被重新 import，卡片页眉的模板名会一直停留在首次加载时的语言（英文环境下仍显示中文，反之亦然）。`POINT_TAG` 同理。建议改为惰性求值的函数，渲染时再取文案。
- **[medium/bug]** `97` Markdown 去斜体的正则过于激进：`_(.*?)_` 会匹配单词内部的下划线，`foo_bar_baz` 会被破坏成 `foo_barbaz`；`\*(.*?)\*` 会把 `2 * 3 * 4` 变成 `2 3 4`，直接改变用户内容含义（这里输入全部来自用户笔记/原文，属于内容损坏）。建议要求分隔符两侧非空白（并避免单词内匹配）。另外围栏语言标记 ` ```[a-z]* ` 漏掉大写与数字（如 ```JSON）。
- **[medium/bug]** `415` `POINT_TAG` 同样是模块顶层 `t()` 求值，切换语言后知识点标签（反常识/方法/问题…）不会更新。建议与 `TEMPLATE_KICKER` 一起改成渲染时调用的函数。
- **[medium/bug]** `452` `chapter` 取的是 `source` 按 ' · ' 切分的最后一段：当 source 不含分隔符（例如只写了书名，或用了“ / ”“—”）时 `chapter === kicker === 整个 source`，于是 ①`genericTitle && chapter` 会把整串出处当成卡片标题；②`bodyText.startsWith(chapter)` 会静默吃掉正文开头。这类“字符串反解业务字段”很脆弱，建议在 `ShareCardInput` 里显式传 `bookTitle`/`chapterTitle` 字段。
- **[medium/bug]** `486` 死条件表达式：`compact ? 3 : 3` 两个分支取值相同，说明“紧凑版少放一条”的意图没有实现（或本来只想放 2 条）。请按真实意图改为明确值，或直接写成 `.slice(0, 3)` 并加注释说明与 `compact` 无关。
- **[medium/bug]** `518` 缺少整体溢出保护：`rawTotal` 只由各 block 的 maxHeight 上限决定（hero 230 + 3×132 + gap 在最坏情况约 738），而 `y` 最坏可到 ~490，`height - 260` 在 square（1080）下只有 820，正文会直接画到画布底部/页脚之外被裁掉；`extra`/`spread` 被 `Math.max(0, …)` 夹住后也不会反向压缩条目高度。建议按剩余空间动态分配各 block 的 maxHeight（或超限时减少 rest 条数）。drawBook 的 `y += Math.max(0, (height - 200 - reserve - y - totalHeight) / 2)` 同样只保证不为负，没有上限截断。
- **[medium/bug]** `891` `shareText()` 完全没有尊重 `hideSource`/`hideTags`：卡片绘制路径（drawQuote/drawFooter/drawKnowledge）会按开关隐藏出处，但“复制文字”仍把 `input.source` 拼进结果。用户点了“隐藏出处”之后复制出去的文本依然带书名/章节，属于隐私/一致性 bug。
- **[low/bug]** `110` `sentences` 被 `>= 12` 过滤后可能为空，此时返回 `[plain]`；若 `plain` 为空串（body 全为图片/分割线等）就会得到 `['']`，drawCondensed 会画出一个空 hero + “观点”标签 + `00` 幽灵数字。建议过滤空串并在这种情况下直接返回 `[]`。
- **[low/bug]** `147` 行首标点回挤没有做宽度校验：把标点塞回 `lines[index-1]` 后，上一行可能超出 `maxWidth`，在 1080 宽的版面上造成文字顶到右边距甚至出血。建议塞回前测量，放不下就整行重排或允许该行独立成行。
- **[low/performance]** `196` `fitBlock` 以 2px 步长线性回退，每次迭代都完整重跑 `wrapText`（内部对每个 token 调用一次 `measureText`）。一段长文本大约要测 15~20 遍，而一次 `renderShareCard` 会调用 6~12 个 `fitBlock`；ShareDialog 又在每次输入变化（80ms 防抖）后重绘，长笔记下容易掉帧。建议二分查找字号，或按 `maxWidth / 平均字宽` 先估算行数收敛候选尺寸。
- **[low/bug]** `258` 页脚 tags 与 brand 都画在同一 y（`height-50`），一个从左、一个从右：4 个稍长的标签拼上 `·` 分隔后极易与右侧品牌名重叠（`drawTracked` 不做宽度限制），而上方 source 已经预留了 180px 右边距，两者策略不一致。建议对 tags 计算可用宽度并按需截断。此外 `input.tags` 来自调用方，缺少 `?? []` 兜底。
- **[low/bug]** `632` `book` 来自 IPC/数据库（ShareBook.cards），但这里只保护了 `book` 为空，没有保护 `cards`：`book?.cards.length` 在 `cards` 为 undefined/null 时会抛 TypeError，导致整卡渲染失败。下面 `(book?.cards ?? [])` 已经做了兜底，此处应保持一致。
- **[low/maintainability]** `859` 硬编码与重复：卡片宽度 1080、`square:1080 / portrait:1440`、页脚基准 `height-108/-80/-50`、`height < 1200` 判定等在 renderDeck / renderShareCard / drawFooter 多处重复（本文件还有 `const SERIF = SHARE_SERIF` 与 `function tokenize(){return segmentText(...)}` 两个纯别名，`tokenize` 与 electron/search-index.ts 的同名函数容易混淆）。建议提取 `CARD_WIDTH`、`CARD_HEIGHTS`、`isCompactCard(height)` 等共享常量/工具，避免尺寸调整时漏改。
- **[low/style]** `899` 多层三元（`=== 'book' ? … : === 'deck' ? … : …`）违反评审规范中的“禁止嵌套三元”。建议抽成 `shareBaseName(input)` 小函数或 switch，可读性也更好。

### `src/lib/share-visual.ts`（10 条）

- **[medium/maintainability]** `13` **未使用的调色板字段**：`marker` / `markerSoft` 在三套主题里都被赋值，但全仓库检索没有任何读取点；而语义上应当使用它们的 `drawMarkerLine` 实际用的是 `palette.accent`。这既增加了每套主题的维护成本，也让「标记色」与「强调色」的分工变成隐式约定（一旦将来想让 paper 主题用更浅的标记色，改 `marker` 将完全不生效）。建议删除这两个字段，或让 `drawMarkerLine` 真正消费 `palette.marker`。
- **[medium/maintainability]** `278` **死代码**：`drawChip` 在整个仓库（`share-card.ts`、`xhs-carousel.ts`、`tests/`）均无引用，只有定义处的 `export`。文件内注释还写着「参考 daily-post 的 chip」，疑似迁移后遗留。建议删除，或补上真实调用点，避免无人为其维护（例如其内部 `textBaseline` 假设、`padding` 默认值都未被任何测试覆盖）。
- **[medium/bug]** `362` **Canvas 状态泄漏**：本文件其余绘制函数（`drawTracked`/`drawChip`/`drawHairline`/`drawGhostNumber` 等）都严格成对 `save()/restore()`，而这里直接改写 `ctx.font` 与 `ctx.fillStyle` 且函数结束后不恢复。调用方（`share-card.ts` 中多处 `drawEmphasizedLines` 之后继续在同一 ctx 上绘制）会被动继承这里的字体与填充色，属于隐蔽的绘制错乱来源；同时本函数又依赖调用方遗留的 `textAlign`/`textBaseline`，读写语义不对称。建议整体包一层 `save()/restore()`，并显式设置 `textAlign`/`textBaseline`。
- **[medium/bug]** `367` **逻辑不一致导致 2 字短语永远无法高亮**：`findKeyPhrase` 明确允许返回长度为 2 的短语（`if (phrase.length >= 2) return phrase`），但这里的匹配循环下界是 `length >= 3`，因此像「自由」「方法」这类 2 字关键短语会被静默跳过，用户看到的高亮时有时无且难以排查。建议把下界改为 2（或提到模块常量并与 `findKeyPhrase` 共用同一最小长度约束）。
- **[low/maintainability]** `68` **`??` 回退分支在类型上不可达**：参数被声明为 `ShareTheme`（联合字面量类型），TypeScript 会认为 `SHARE_PALETTES[theme]` 必然存在，`?? SHARE_PALETTES.paper` 成为死分支。但该函数的入参实际来自持久化/IPC 传入的主题字符串（`share-card.ts` 直接透传），运行时完全可能是非法值。建议把入参类型放宽，让防御逻辑真正生效：

```ts
export function sharePalette(theme: ShareTheme | string): SharePalette {
  const key = theme as ShareTheme
  return Object.prototype.hasOwnProperty.call(SHARE_PALETTES, key) ? SHARE_PALETTES[key] : SHARE_PALETTES.paper
}
```

（显式用 `hasOwnProperty` 也能避免 `'constructor'`、`'toString'` 之类的键命中原型链。）
- **[low/bug]** `173` **返回值语义与 `drawTrackedRight` 不一致**：循环在最后一个字符后也累加了 `spacing`，所以这里返回的宽度比视觉宽度多出一个字距；下面的 `drawTrackedRight` 则通过 `reduce(..., -spacing)` 做了补偿。两处对「tracked 文本宽度」的定义不同，调用方一旦用返回值做后续排版定位（拼接、右对齐换算）就会出现恒定 `spacing` 的偏移。建议统一为不含尾随字距的视觉宽度。
- **[low/maintainability]** `247` **死代码**：`drawCircle` 在全仓库无任何调用点（`share-card.ts` / `xhs-carousel.ts` 均未导入）。此外该函数直接修改 `ctx.fillStyle` 且未 `save()/restore()`，与文件内其他绘制工具的约定不一致。建议删除。
- **[low/bug]** `273` **魔法数字与字号耦合**：`- 9` 假设了「正文行高足够大」，函数签名里传入了 `lineHeight` 却仍用固定偏移定位基线。当模板用小字号 / 紧凑行高（`lineHeight < 9`）调用时，下划线会跑到文字基线上方甚至上一行；厚度 `1.5` 也不随画布 DPR 缩放。建议按 `lineHeight` 比例推导，例如 `const offset = Math.max(2, lineHeight * 0.18)`。
- **[low/bug]** `308` **仅匹配中文弯引号**：该模式只识别 `“ ”`，而从 Markdown / 微信读书 / Kindle clippings 导入的笔记里直引号 `"..."`、`'...'` 很常见（部分客户端导出时会做引号归一化替换），会直接漏掉这一优先级最高的提取规则。建议放宽为 `/[“"']([^”"']{2,18})[”"']/` 或对引号先做归一化。
- **[low/bug]** `374` **下划线定位可能错位**：`matched` 只是短语的一个前缀，`indexOf` 取的是该前缀在本行的**首次**出现位置。当同一子串在行内重复出现（中文短语前缀往往很短，如「知道」「什么」），或短语实际起点不在首个匹配处时，下划线会画到错误的文字下方。建议改为从行内定位完整短语、匹配不到完整短语时再退化为前缀，并用 `indexOf` 与短语在全文中的偏移共同校验。

### `src/lib/task-status.ts`（2 条）

- **[medium/maintainability]** `1` `RestorableTaskStatus` 把后台任务状态字面量联合又重写了一遍，而同一份定义已经存在于 `shared/types.ts:314`（`BackgroundTaskRecord['status']`）和 `src/components/TaskCenter.tsx:32`，共三处副本。此外命名有误导性：类型里包含 `'done'`/`'cancelled'` 这些**不可恢复**的状态，实际含义是“任务全部状态”，不是“可恢复状态”。

风险：将来 shared 里新增状态（例如 OCR 侧已有的 `'interrupted'`，或 `'queued'`）时，本文件不会有任何编译错误，新状态会默认落到白名单之外被静默丢弃，重启后用户看不到仍在执行的任务，也无法暂停/取消。

建议直接复用 shared 定义并改名。
- **[medium/bug]** `7` 这里用白名单 `||` 串判断存在两个问题：
1. **无编译期穷尽保障**：若 `BackgroundTaskRecord['status']` 增加了新状态，本函数依然通过类型检查，但新状态一律返回 `false`。调用方 `src/hooks/useTasks.ts:24`（localStorage JSON 被 `as unknown` 断言成 `BackgroundTask[]`，status 从未经校验）与 `:193`（SQLite TEXT 列直接映射）传进来的很可能是历史值/脏值/未知字符串，此时任务会被静默过滤掉——主进程仍在跑、DB 记录还在，但渲染层任务中心不再显示，用户既看不到进度也无法取消，属于状态丢失类问题。
2. 状态列表与 “需要关注” 的业务语义散落，可读性差。

建议改成显式的穷尽映射（新增状态时因缺键直接编译报错），并对未知值做保守处理（恢复或至少打日志）。

### `src/lib/text-diff.ts`（4 条）

- **[medium/performance]** `49` 这里在中断处一次性申请 4,000,000 个 `Uint32Array` 元素 ≈ 16MB 内存，并同步跑完最多 400 万次内层循环。该函数目前被 `TextDiffDialog` / `VersionDiffDialog` 放在 `useMemo` 中于渲染阶段调用，对整章/整篇做版本对比时会有几十至上百毫秒的同步计算 + 大数组分配，直接冻结渲染主线程（帧丢失、对话框打开卡顿）。另外由于 `min(L,R)² ≤ L*R ≤ MAX_LCS_CELLS`，LCS 长度上界只有 2000，用 `Uint16Array` 就足够，内存可减半。建议：1）改用 `Uint16Array`；2）把阈值按「字节预算」定义并加注释；3）或将 `MAX_LCS_CELLS` 降到更保守的值（如 1_000_000），并在注释中说明降级策略对用户的可见影响。
- **[low/documentation]** `10` `splitLines` 会把 `\r\n` / `\r` 统一替换成 `\n` 后再切分，因此返回的 `DiffLine.text` 并不等于原文中的行内容（换行符信息被丢弃）。当前调用方（TextDiffDialog / VersionDiffDialog）只做展示所以没有副作用，但这个函数是通用 `lib` 工具，函数签名和类型上完全没有提示这一行为。一旦将来被用于「应用 diff」/重建文本（例如把 diff 结果写回 SQLite 或导出草稿），会造成静默的换行符改写（CRLF → LF），属于潜在的数据改动风险。建议在 JSDoc 中明确「返回值仅供展示，不可用于重建原文」，或额外保留原始行文本（如增加 `rawText` 字段）。
- **[low/maintainability]** `39` 这个 `if` 分支体是空的（只有一条注释），属于 no-op 分支，容易被后续维护者误读为「遗漏了逻辑」而随手补代码。建议直接去掉空分支，把条件合并到后续判断（两半都为空时自然走 `leftMid.length === 0` 的分支，两遍循环都空转，结果等价），或者显式 `// 完全相同，无需输出中段` 后直接跳过——总之不要让条件表达式产生一个什么都不做的分支。
- **[low/performance]** `45` 降级阈值判断用的是 `leftMid.length * rightMid.length`，但下面实际分配的是 `(leftMid.length + 1) * (rightMid.length + 1)`，两者不一致。对非对称输入（例如 1 行 vs 4,000,000 行）判断结果刚好不超过上限，实际却会分配约 8,000,002 个单元格。建议直接按真实单元格数做判断，语义与 `MAX_LCS_CELLS` 才一致。

### `src/lib/tts-cost.ts`（3 条）

- **[medium/documentation]** `1` **JSDoc 与实际语义不一致，且 `null` 语义被重载**

注释只写了“未填价格时返回 null”，但实际上“字符数为 0 / 为负”、“输入为 NaN 或非法字符串”也一律返回 `null`。这样一来调用方无法区分三种完全不同的场景：①用户还没配单价、②本章没有可计费文本、③入参算错了（上游 bug）。而 ListenPanel.tsx:398 对这三种情况都只是把估算文案置空、照常弹出确认框，用户仍然会继续付费生成——排查“为什么没显示估算金额”时会很困难。

建议补全注释说明返回 `null` 的全部条件，或改为返回可判别结构（如 `{ value: number | null; reason: 'ok' | 'empty-text' | 'no-price' | 'invalid-input' }`），便于 UI 给出针对性提示。
- **[medium/bug]** `3` **非有限输入未拦截，可能返回 `Infinity` 而不是 `null`**

`Number(characters) || 0` 只能把 `NaN`/`undefined`/`null` 兜底为 0，但 `Infinity`、`-Infinity` 以及超大字符串数字都是 truthy，会被原样带下去：
- `estimateSpeechCost(Infinity, 1)` → 返回 `Infinity`（而不是 `null`），ListenPanel.tsx:398 的 `cost.toFixed(2)` 会渲染出 `¥Infinity`；
- `pricePerK` 同理，用户在设置里误输入 `1e308`（SettingsDialog 只做了 `Number(x) || 0` + `Math.max(0, …)`，没有上界/有限性校验）就会得到 `Infinity` 的费用估算。

对一个用于“付费前的费用提示”的工具函数来说，这会直接破坏成本可见性。建议先做 `Number.isFinite` 校验，非法输入统一返回 `null`。
- **[low/maintainability]** `2` **参数声明为 `number` 却仍做 `Number()` 强转兜底，且与调用方净化逻辑重复**

`characters: number, pricePerK: number` 已在类型层面约束为数字，函数体内又用 `Number(...) || 0` + `Math.max(0, ...)` 做运行时清洗，说明实际存在违反类型契约的调用（例如把设置项里的字符串单价直接传进来）。更具体的是，`pricePerK` 的 `Math.max(0, Number(x) || 0)` 在 ListenPanel.tsx:396 里已经写过一遍，属于典型的重复代码；后续单价合法性规则一旦调整（如加上限、单位换算），两处容易改漏。

建议二者择一：要么收紧类型（不接收 `unknown`，去掉函数内强转，只保留一处调用方校验并抽成公共 helper），要么保留本函数为唯一净化入口并删除调用方的重复 `Math.max/Number`。同时 `NaN → 0 → null` 的静默兜底会掩盖上游计算错误，配合上一条建议显式区分非法输入会更安全。

### `src/lib/useDialogFocus.ts`（9 条）

- **[medium/bug]** `14` 在渲染函数体内直接给 ref 赋值属于渲染期副作用，违反 React 规则：并发渲染下若本次 render 被丢弃/重放，`closeRef`/`initialRef` 已经被改成未提交版本的值，Esc 可能调用到错误的 `onClose`（对话框场景里这往往是"放弃/保存编辑"的分支，代价较高）。建议把赋值放进 effect 里同步。
- **[medium/bug]** `21` `root` 在 effect 建立时被快照并闭包捕获，存在两个隐患：1) 若 `open` 变为 true 时 `rootRef.current` 还未挂载（节点在后续 commit 才出现，或 ref 挂在内层被条件渲染的元素上），effect 直接 return，焦点圈定/Esc/焦点归还全部静默失效，调用方无从感知；2) 若在 `open` 保持 true 期间对话框 DOM 节点被重建（key 变化、外层条件包裹切换），`onKey`/`focusable` 仍持有已脱离文档的旧节点，`root.contains(document.activeElement)` 恒为 false，焦点陷阱彻底失效。建议在处理函数内读 `rootRef.current`，并在 root 尚未就绪时用 MutationObserver/依赖重跑 effect。
- **[medium/bug]** `41` 这里用全局 `document.querySelector('.ui-select-popover')` 判断"是否有下拉弹层"，粒度过粗：只要文档中任何位置存在下拉弹层（包括属于另一个/背景对话框的 Select，或某个组件卸载后残留的弹层），当前对话框的 Esc 就会被吞掉，用户无法用 Esc 关闭对话框。此外把具体业务 class 名硬编码在通用 lib 里，形成了对 `src/components/Select.tsx` 的隐式耦合，改名即静默失效。建议由 Select 在弹层根节点上标注归属（如 `data-dialog-owner`），此处只判断"当前对话框内的弹层"，并把该选择器提为具名常量/参数。
- **[medium/bug]** `43` 当焦点不在 root 内时（例如 autofocus 目标 `.focus()` 静默失败、用户点击了遮罩层/浏览器 UI、焦点被其它组件抢走），Esc 会直接 return 而不关闭对话框——即使用户明显在操作这个对话框（`event.target` 可能因 composedPath/portal 判定不到）。这会让对话框在 Esc 上"失灵"。建议改为：只要本对话框是顶层 modal，就响应 Esc（或至少用 `document.activeElement === document.body || !document.activeElement` 兜底）。
- **[medium/bug]** `50` 由于上一行已经 `if (!root!.contains(document.activeElement)) return`，此处 `|| !root!.contains(document.activeElement)` 永远为 false，属于死代码；更重要的是它暴露了逻辑缺陷：作者本意是"焦点逃出对话框时把 Tab 拉回来"，但提前 return 让这一分支根本不可能执行，一旦焦点落到 body 或对话框外，Tab 就会继续在页面背景上漫游，焦点陷阱失效。应移除提前 return，改为焦点不在 root 内时直接聚焦 first/last。
- **[medium/bug]** `58` 同上：`!root!.contains(document.activeElement)` 在此处恒为 false（死代码）。结合修正后的 `focusOutside` 判断，让焦点在对话框外时也能被拉回 first/last。
- **[low/maintainability]** `30` 30ms 的魔法延时用于等待对话框 DOM 完成挂载/样式生效，但既无注释说明依据，也不可靠（内容较多或首次绘制慢时仍可能早于渲染完成，导致焦点落在对话框外，进而触发上面 Tab/Esc 的失效路径）。建议提为具名常量并加注释说明原因，或改用 `requestAnimationFrame` 双帧等待。
- **[low/bug]** `33` `offsetParent !== null` 不能作为可靠的可见性判断：1) 元素自身为 `position: fixed` 时 `offsetParent` 恒为 null（即使完全可见），会被错误地从焦点环中剔除；2) `visibility: hidden` / `opacity: 0` 的元素仍有布局盒，`offsetParent` 非 null，会被当作可聚焦项，导致 Tab 停在不可见控件上。建议用 `element.checkVisibility()`（Electron/Chromium 支持）或 `getClientRects().length > 0` 加 computed style 判断。
- **[low/bug]** `71` 卸载/关闭时无条件把焦点还给 `previous`：若本对话框关闭的同时另一个对话框已经处于打开状态（本项目中 ConfirmDialog、Select 弹层等常常叠加在其它对话框之上，且调用方多处传 `open=true` 常驻），本清理函数会把焦点从那个仍在展示的对话框里抢走，破坏其焦点环。建议归还焦点前判断当前是否仍存在更顶层的 modal。

### `src/lib/week.ts`（2 条）

- **[medium/maintainability]** `2` **ISO 周算法在主进程存在完全重复的实现，存在周键分裂风险**

本函数与 `electron/db-reading.ts` 中的 `isoWeekKey()`（约 350–357 行）逐行等价，是复制粘贴式重复。而 `weekly_reviews.week` 这个键同时由两侧生成：渲染进程走 `isoWeekLabel()`（`src/App.tsx:939`、`src/hooks/useNoteActions.ts:76`），主进程迁移/统计走 `isoWeekKey()`。一旦其中一侧修正算法或时区语义（例如改为按 UTC 日期或修正 53 周年份边界）而另一侧漏改，同一自然周会写入 `2026-W45` 与 `2026-W44` 两个不同 key，导致周复盘内容被拆成两条记录、按周聚合的阅读统计丢失。

建议：将该实现下沉到 `shared/`（如 `shared/iso-week.ts`）由 main 与 renderer 共同引用，删除其中一份副本；并在注释中明确「本地日期语义」是两侧共同契约。
- **[medium/bug]** `3` **缺少非法日期 / 空值校验，会静默产出 `'NaN-WNaN'` 污染数据**

本仓库的日期大量来自 SQLite 文本列与 EPUB/Readwise/Kindle 导入元数据（对照 `electron/db-reading.ts:375` 已显式做了 `Number.isNaN(date.getTime())` 保护，说明脏日期确实会出现）。当调用方传入 `new Date('不是日期')` 时：`getFullYear()` 得到 NaN → `Date.UTC(...)` 为 Invalid Date → `getUTCDay() || 7` 把 NaN 兜成 7 → 最终返回 `"NaN-WNaN"`，无任何报错；若该值被写入 `weekly_reviews.week`，就形成一个孤立分桶，用户该周的复盘等于丢失。另外调用方以 `as unknown as` 从 DB 取值，传入 `null`/`undefined` 时会直接抛 TypeError（`date.getFullYear is not a function`），错误信息不可读。

建议在计算前做空值兜底与有效性校验，失败时抛出带上下文的明确错误（或按业务约定回退到当前时间并记录日志），避免把非法值继续传播到持久化层。

### `src/lib/xhs-carousel.ts`（8 条）

- **[medium/other]** `71` `PlanInput.chapterId` 在整个文件里从未被读取（`contentGroups` 对 `scope === 'chapter'` 直接返回全部 `input.notes`，不做章节过滤）。调用方 `XhsCarouselDialog.tsx` 却显式传入 `chapterId: selectedChapterId`，这会给后续维护者造成“已按章节筛选”的错觉：一旦调用方改为传入整本书的 notes（或 supplement 的 chapterId 与当前章节不一致），其他章节的卡片会直接混入单章输出。建议在 `contentGroups` 中真正使用该字段做过滤，或删掉该入参并加注释说明由调用方保证 notes 已按章过滤。
- **[medium/maintainability]** `256` `contentGroups` 里这一行存在两个问题：1) 三元表达式嵌套（`a ? b : c ? null : null`），违反项目规范“禁止嵌套三元”；2) 后两个分支都返回 `null`，属于恒等结果的死代码，而且当 `note.chapterId` 存在但不在 `order` 中时，下一行的 `continue` 已经把该情况过滤掉，所以这层的 `note.chapterId ? null : null` 永远不会被读到。整行的实际语义就是“章节可见则用其 id，否则归入未分章”。建议改写为单一条件表达式，去掉冗余分支。
- **[medium/bug]** `334` `packCards` 的高度预算与 `drawStack` 的实际绘制高度模型不一致，页面有溢出风险：装箱只累加 `headingLines*58 + 8 + bodyLines*50 + meta(44)`，而绘制时每个 part 外面还套了一层 `padding = 26`（上下共 52）、标题后间距是 20（此处按 8 计）、标签块高 40（此处按 44 计）、卡片间隙 24（此处按 `CARD_GAP = 44` 计）。当一页排了 3~4 个 part（`perPage` 在章节模式下会涨到十几）时，`drawStack` 的 `totalHeight` 会明显超过 `bottom - top = 924`，而 `cardTop = top + Math.max(0, ...)` 不会收缩内容，最终圆角卡片会压到分页点（y=1332）甚至画布外（1440）。建议让两处共用同一个 `blockHeight` 计算函数（含 padding 与真实 gap），或在 `drawStack` 中对超出部分做缩放/丢弃并给出 warning。
- **[medium/performance]** `440` 这里用同一个 `measure`（Canvas 2D context）反复做整篇文本测量，成本被放大：1) `while` 每轮都重新调用 `buildPages`，而 `packCards` 内每张卡的 `wrapLines` 结果与 `perPage` 无关，属于可复用计算，最坏情况要重复测量 ~18 次（`hookScore`/`cardScore` 也在排序比较器里被 O(n log n) 次重复执行正则）；2) `selectedCards.filter(card => group.notes.some(...))` 是 O(组数 × 卡数 × 每组笔记数) 的嵌套线性查找。对一个几百条知识点的书来说，`planXhsCarousel` 会在渲染主线程上跑很久（该函数在 `useEffect` 里同步调用，会直接卡住对话框）。建议：先把每张卡的 `headingLines/bodyLines` 预计算并缓存（perPage 只影响装箱），并把 `group.notes` 的 id 预先做成 `Set`。
- **[medium/bug]** `524` `fitText` 兜底分支直接把超出的行 `slice` 掉，既不补省略号，也不向调用方返回“是否发生截断”的标志。调用方（`drawCover` 标题、`drawFeature` 正文、`drawClosing` 金句）无法感知内容丢失，导出到小红书的图片会呈现“句子说到一半就没了”的效果，属于用户可见的内容损失。建议至少在最后一行末尾补 `…`，并返回 `truncated: boolean` 供调用方/`plan.warnings` 使用。
- **[medium/bug]** `1077` `drawContent` 的页头只绘制 `header.lines[0]`，`fitText` 返回的其余行被静默丢弃（且 `fitText` 的兜底分支是 `lines.slice(...)` 截断、不加省略号）。`page.chapterTitle` 与回退的 `plan.title` 都来自用户/AI 文本，长度不可控，长章节名会在画面上凭空少半句话，导出的图片里用户看不到任何截断提示。建议改用本文件已有的 `fitOneLine`（会补 `…`），或允许两行并相应调整下方 `《书名》` 的 y 坐标。
- **[low/bug]** `676` 分页点宽度没有上限保护：`totalWidth = (total - 1) * 14 + 9`，当 `total > 78` 时会超出 `PAGE_WIDTH`，点会从右侧溢出画布；更长的全书方案（warning 里已允许 `pages.length > 18` 并建议分多篇发布）一定会触发。建议对 `total` 做上限（例如超过 N 个点时退化为 `当前页 / 总页数` 文本），或按 `total` 自适应 `gap`。
- **[low/maintainability]** `738` 品牌/页眉文案在这里被硬编码，且散落在多处：`'页边 · ThinRead'`（drawFooter）、`'页边 · 读书笔记'`（drawCover / drawContent / drawClosing 三处重复）。本文件其余用户可见文案（`t('建议收藏')`、`t('P.S. 这句我划了线')` 等）都走了 `i18n`，这几处漏掉会导致英文语言下导出的图片仍是中文页眉，且品牌名变更需要改多个位置。建议提取为模块级常量（如 `BRAND_FOOTER` / `BRAND_HEADER`）并通过 `t()` 取文案；同时 `ink = '#fff8ef'`、`'rgba(255, 248, 239, 0.78)'`、`'#171210'` 等重复色值也应一并收敛到 `XhsPalette`。

### `src/main.tsx`（4 条）

- **[medium/bug]** `17` `root` 用了非空断言 `!`，但 `document.getElementById('root')` 完全可能返回 null（index.html 改动、模板未加载、Electron 加载了错误页面等）。一旦为 null，下面两个分支都会在 null 上抛 `TypeError: Cannot read properties of null`，且这个异常发生在 ErrorBoundary 之前，用户只会看到白屏、连兜底文案都没有。建议显式判空并提前 return（必要时写 document.body 或 console 提示）。
- **[medium/maintainability]** `22` 兜底页面用 `innerHTML` 手拼 HTML 字符串 + 大段内联 style，存在几个问题：1) 内联样式与转义引号（`\'PingFang SC\'`）难维护、无法复用 styles.css/主题变量，也没有响应式与暗色适配；2) 与下面的 React 渲染路径是两套机制，属于重复的“页面构建”逻辑；3) `innerHTML` 本身是安全红线，虽然当前内容全是静态字符串（无用户输入，暂无 XSS 风险），但这种写法很容易被后人改成拼接动态数据。建议把这段文案抽成一个 React 组件（如 `NoBridgeFallback`，文案走 src/locales），仍用 `createRoot(root).render(<NoBridgeFallback />)` 渲染。
- **[low/maintainability]** `10` 这两个全局兜底监听器没有做任何去重保护：模块顶层直接 `addEventListener`，在 Vite HMR 重新执行入口模块、或未来 main.tsx 被二次 import 的场景下会重复注册，导致同一条错误被写多次日志。建议加 `if (!import.meta.hot)` 之类的守卫，或用 `{ once: false }` + 先 `removeEventListener` 的幂等注册方式。
- **[low/maintainability]** `19` `global.d.ts` 里 `api` 被声明为非可选的 `ReadingApi`，因此这里的 `!window.api` 在类型层面永远为 false——TS 不会报错，但读起来像是“死分支”，且后续任何 `window.api.xxx` 都不会被提示可能为空。建议把声明改为 `api?: ReadingApi`（或在 main.tsx 里用 `'api' in window && window.api != null` 的显式运行时判定），使类型与实际运行环境（浏览器直开 Vite 地址时无 preload）一致。

### `src/stories/ErrorBoundary.stories.tsx`（4 条）

- **[medium/test]** `23` 本文件只导出了一个「必然崩溃」的 story,覆盖面不足且不可回归验证:1) 没有 story 验证 `error === null` 时子树被原样透传(即 `render()` 里 `if (!error) return this.props.children` 这条主路径),而这正是「兜底页不会误吞正常内容」的关键契约;2) `Boom` 无条件抛错,而 `ErrorBoundary` 只能靠 `window.location.reload()` 恢复,重载后 iframe 立刻再次抛错,所以「重新加载」按钮在本 story 里永远观察不到恢复效果,崩溃页一旦展示就无法回到正常态。建议补一个透传 story,并考虑用固定 key 重挂载的方式演示错误→恢复的完整流程。
- **[low/maintainability]** `6` `Boom` 的返回类型声明为 `JSX.Element`,但该函数体只有 `throw`,永远不会返回任何值。声明成 `JSX.Element` 会误导读者以为它渲染了内容,而且为了满足这个类型还得额外 `import type { JSX } from 'react'`(React 19 才提供的导出)。建议改为 `never`,可同时删掉那行类型导入。
- **[low/style]** `11` 分组命名与仓库内其它 story 不一致:`KnowledgeMap`/`Library`/`NoteCard`/`Reader` 等均采用 `分类 / 组件名`(斜杠两侧有空格)的写法,这里写成 `状态/ErrorBoundary` 会在 Storybook 侧栏里形成一个风格突兀的分组。建议统一为 `状态 / ErrorBoundary`。
- **[low/maintainability]** `22` `scope` 不是纯展示用的字段:`componentDidCatch` 会把它原样传给 `reportRendererError`,进而经 IPC 落到主进程日志,并最终被打进「导出诊断包」。这里硬编码一个未在 `ErrorBoundaryProps` 注释中约定的 `'storybook'` 取值存在两个隐患:1) 若 Storybook 被放进 Electron(或 preload 暴露了 `window.api`)运行,每次渲染都会往本机错误日志写入一条伪崩溃记录,污染诊断数据;2) 后续如果按 `scope` 做聚合/过滤,这个魔法字符串没有出处。建议改用组件已约定的取值(如 `'app'`)并加注释说明这是刻意制造的崩溃,或在文件中显式声明 story 专用 scope 的约定。

### `src/stories/KnowledgeMap.stories.tsx`（3 条）

- **[medium/maintainability]** `14` 两处问题合并说明：1）`Object.assign(createApiStub(), {...}) as ReadingApi` 绕过了 TS 的属性名与签名检查（`Object.assign` 的第二个参数类型是自由推断的 U，`as` 断言不校验兼容性）；而 `api-stub.ts` 的 Proxy 对任意未知 key 都返回 `async () => undefined`。于是 API 方法名写错/被重命名（如 `getKnowledgeMap` → `getKnowledgeMapV2`）时，story 依然编译通过，只是运行时静默拿到 undefined，地图一片空白且无任何报错，排查成本很高。2）这段 “useState(false) + Object.assign 打桩 + 返回时恢复 previous” 的样板在 KnowledgeMap/LabRelationGraph/ListenPanel/XhsCarouselDialog 四个 story 文件里逐字重复。建议把打桩安装逻辑下沉到 api-stub.ts，用 `Partial<ReadingApi>` 保留类型检查，并顺带修掉上一条 fixture 类型不匹配的问题。
- **[medium/bug]** `16` 这里把 `xhsNotes`（类型为 `Note[]`）当作 `listLibraryNotes` 的返回值，但接口契约是 `Promise<LibraryNote[]>`（`LibraryNote` 在 `Note` 之上还要求 `bookTitle`、`chapterTitle`）。由于外层用了 `as ReadingApi` 断言，这个类型不匹配不会被编译发现。实际后果是：在 story 里点选任意节点后，`KnowledgeMap.tsx` 第 1050 行渲染的 `note.bookTitle` / `note.chapterTitle` 均为 undefined，笔记详情面板的书名/章节行显示为空白，这个隔离 story 无法真正验收“边选择 + 节点详情”这条链路。建议在 fixtures.ts 里补一个 `libraryNotes: LibraryNote[]`（基于 xhsNotes 补齐 bookTitle/chapterTitle），或就地映射。
- **[low/test]** `50` docs 描述声称该 story 可检查“节点拖拽、MiniMap、搜索定位和边选择”，但只暴露了 Default 一个用例，组件里针对异常数据的分支（`KnowledgeMap.tsx` 第 1044 行 `detailError` 错误提示、第 1045 行 “没有可显示的笔记。” 空态）在 storybook 中永远走不到，等于这些 UI 状态没有可视化回归手段。建议再补两个 story：空地图数据、以及 `listLibraryNotes` reject 的错误态（注意 fixture 对象被多 story 共享时，返回新对象而非原地修改）。

### `src/stories/LabRelationGraph.stories.tsx`（5 条）

- **[medium/maintainability]** `130` 这段「useEffect 里替换 window.api + 卸载时还原」的样板在 `KnowledgeMap.stories.tsx`、`ListenPanel.stories.tsx`、`XhsCarouselDialog.stories.tsx` 和本文件中几乎逐字重复（共 4 处）。还原逻辑一旦要改（例如需要处理 `window.api` 未初始化的情况，见下一条），必须同时改 4 个文件，很容易漏改。建议在 `src/stories/api-stub.ts` 中抽一个通用 hook，本文件只声明差异部分：

```ts
// api-stub.ts
export function useApiMock(build: (stub: ReadingApi) => Partial<ReadingApi>): boolean { /* 返回 ready */ }
```

```tsx
const ready = useApiMock((stub) => ({ getLabArtifact: ... }))
```
- **[medium/maintainability]** `144` 两处问题：
1. `as ReadingApi` 是多余断言：`Object.assign(createApiStub(), {...})` 的结果是 `ReadingApi & {...}`，本身就可赋给 `window.api`。断言会把 mock 与真实接口的偏差静默吞掉（字段改名、返回类型变化都不会报错），后续 ReadingApi 演进时这个 story 会变成「假通过」。
2. mock 签名已与真实声明不一致：`shared/types.ts:1815` 是 `getLabArtifact(tool: string, scope?: string): Promise<LabArtifact | null>`，而这里写成 `scope: string`（必填）且返回 `Promise<LabArtifact>`（不可空）。

建议把 mock 改成 `async (tool: string, scope?: string): Promise<LabArtifact | null>`，并去掉该断言，让编译器来校验 mock 与接口一致。
- **[low/bug]** `133` `src/global.d.ts` 里 `window.api` 声明为 `api: ReadingApi`（非可选），但在 Storybook 预览中挂载时它实际是 `undefined`。于是这里 `previous` 的静态类型是 `ReadingApi`，运行时却是 `undefined`，cleanup 里 `window.api = previous` 会把全局恢复成 `undefined`——类型系统仍认为它非空。若被包裹的组件在卸载后还有挂起的异步回调经由 `bridge`（`bridge.ts` 是每次读取 `window.api` 的 Proxy，见其 `api[property]`）访问 API，就会抛 `Cannot read properties of undefined`，而且在 Docs 页多实例/快速切换 story 时更难定位。建议显式按可空处理并安全还原。
- **[low/maintainability]** `150` 硬编码重复：`bookTitle="雾港疑云"` 与 fixture 中 `relationGraphFixture.title` 是同一份文案的两个副本，改 fixture 标题时很容易忘记同步 props；另外 `bookId="book-story"` 与 artifact 的 `id: 'relation-story'` 命名也不一致，读者无法确认二者关系。建议直接引用 fixture 并抽出常量。
- **[low/test]** `170` Story 覆盖不足，且 mock 过于宽松：
1. 只有 `Default` 一个成功路径。组件里存在空数据分支（`artifact` 为 null 或 `nodes` 为空时不 `setGraph`）与解析异常分支（`JSON.parse` 的 `catch`）以及 `setError` 分支，这些在本 story 里永远不会被执行，React Flow 版本的空态/错误态无法在隔离环境检查。
2. `getLabArtifact` 忽略入参，任何 `tool`/`scope` 都返回同一份关系图 fixture；如果组件把 tool id 传错（`'relation-graph'` 拼错或 scope 前缀写错），story 仍然正常显示，等于失去了一层回归保护。建议至少判断 `tool !== 'relation-graph'` 时返回 `null`。
3. fixture 中所有节点 `rank: ''`、`encyclopedia: ''`、`realWorld: false`，这些字段的渲染分支同样未被覆盖；建议补 `Empty`、`BrokenJson`、`LargeGraph` 等 story，并让其中一两个节点带上 rank/encyclopedia/realWorld 取值。

### `src/stories/Library.stories.tsx`（2 条）

- **[low/test]** `20` `loading` 这个可选 prop 既没有出现在 `args` 里，也没有 `argTypes` 声明，导致两个问题：1）组件里 `if (loading) return <骨架屏>` 这条早退分支在所有 story 中都不会执行（Library.tsx 中 loading 分支渲染 skeleton/library-loading），Storybook 与 CI 像素基线都覆盖不到；2）Docs 的 Controls 面板里 `loading` 没有默认值，无法交互式切换。同目录的 Reader.stories.tsx 已用 `loading: false` + `Loading` story 的方式覆盖了同样的骨架屏分支，建议此处保持一致。
- **[low/test]** `61` `Importing` 只覆盖了「空书架 + importing」这一条分支（此时组件在 `books.length === 0` 处提前返回 welcome）。真实使用中更常见的是书架已有书籍时再导入一本，即 library 主分支里 `disabled={importing}` 与「正在解析…」按钮态，这条路径目前没有任何 story 覆盖。另外 `demo` 在 args 里恒为 false，导致 `library-demo-banner`（demo=true 时的演示模式横幅 + 「配置真实模型」入口）也完全没有可视化验证，而这恰是应用默认状态的文案分支。建议补齐以下 story：

### `src/stories/ListenPanel.stories.tsx`（4 条）

- **[high/bug]** `28` mock 的 `getTtsStatus` 返回值缺少 `TtsStatus` 的必填字段 `system`（见 shared/types.ts:1411-1426，`system: { available: boolean; voices: TtsVoice[] }`）。

ListenPanel 渲染阶段会无条件读取 `ttsStatus?.system.available`（ListenPanel.tsx:475）与 `ttsStatus?.system.voices`（478/482），而 `ttsStatus` 本身非空时可选链不会短路 —— 于是抛出 `Cannot read properties of undefined (reading 'available')`，该 Story 与 autodocs 预览在 `getTtsStatus` resolve 之后必然崩溃（且被 `.catch(() => undefined)` 之外的渲染路径绕过，无任何提示）。

建议补齐 `system` 字段。
- **[medium/bug]** `18` `Object.assign(Proxy, {...}) as ReadingApi` 这条链路会让 mock 完全脱离类型检查：`Object.assign` 的 `source` 参数类型是泛型 `U`，不做形状校验也不做多余属性检查；断言 `as ReadingApi` 又因结果类型是 `ReadingApi & {...}` 而合法通过。结果是上面 `system` 字段缺失这类漂移（以及将来 `TtsStatus`/`TtsAudio`/`SaveFileResult` 结构变更）TS 一律不会报错，只在运行时炸 Story。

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
- **[low/maintainability]** `14` 每个 Story 都各自复制“useEffect 内改写全局 `window.api` + `ready` 二次渲染 + 卸载还原”这套样板（KnowledgeMap / LabRelationGraph / XhsCarouselDialog / 本文件共 4 处）。这带来两个副作用：① 首次渲染返回 `null`，Story 画面闪一帧空态；② 依赖挂载顺序读写全局，docs 视图里同一组件被多次挂载/并发预览时相互覆盖。

建议在 `src/stories/api-stub.ts` 中导出一个通用 decorator（在 Story 挂载前设置、之后还原 `window.api`），各 Story 只声明需要覆盖的方法，去掉 `ready` 状态与重复的 cleanup。
- **[low/maintainability]** `22` baseUrl / model / voiceId 等配置值与 electron/settings.ts:60-61 的默认值重复硬编码，主进程默认值一旦调整（换模型或换音色），这里的 mock 会静默失真，Story 展示的价格、音色下拉等将不再反映真实配置。此外 `voiceA` 与 `voiceB` 使用同一 id、`voices` 只有一条记录，双人播客的音色区分在预览中无法体现。

建议把这些常量抽到 shared 层（或由 `shared/types.ts` 派生的默认值）供 mock 引用，并给出两个可区分的音色。

### `src/stories/NoteCard.stories.tsx`（5 条）

- **[medium/bug]** `8` `noop = fn()` 被同时用作 `onUpdate`/`onDelete` 这两个返回类型为 `Promise<void>` 的 props 的实现，而 vitest/storybook 的 `fn()` 默认实现返回 `undefined`（其 Mock 类型是 any，所以 TS 不会报错，缺陷被掩盖）。NoteCard 在卸载清理中直接对返回值链式调用 `.catch()`（src/components/NoteCard.tsx:210 `void onUpdateRef.current(note.id, patch).catch(...)`），一旦在 story 里进入编辑态、有未落盘草稿后切换 story 或卸载 Docs 页面，就会抛 `TypeError: Cannot read properties of undefined (reading 'catch')`，同时这条“最后一笔保存”的错误兜底也完全失效。

建议让 spy 返回真正的 Promise，并为每个 handler 单独建 spy，避免所有事件共用同一份调用记录（Actions 面板与后续 play/断言无法区分是谁被调用）：
```ts
const asyncNoop = fn(async () => {})
const noop = fn()
```
并在 `args` 里写 `onUpdate: fn(async () => {})`、`onDelete: fn(async () => {})`（或 `fn().mockResolvedValue(undefined)`），其余同步 handler 继续用 `noop`。
- **[low/documentation]** `17` 描述与实现不符：`NoteCard` 内部“选段重写”走的是 Electron IPC —— `bridge.rewriteComposeSection({ bookId, fullText, start, end })`（src/components/NoteCard.tsx:260），并不是“纯 props 渲染”。在 Storybook 里它能跑起来，只是因为 .storybook/preview.tsx 全局挂了 `window.api` 的 stub，返回的是假数据，读者容易误以为这条链路在浏览器环境可真实验证。建议改为如实说明，例如：“卡片主体为纯 props 渲染；‘选段重写’仍会调用 bridge.rewriteComposeSection，预览环境由 api-stub 兜底。”
- **[low/style]** `35` 装饰器里的内联样式包含两个业务魔法数字：560（卡片宽度）与 8（内边距）。若它与生产环境笔记列表/弹层容器宽度不一致，story 里看到的换行、溢出、摘要截断就不会与真实 UI 一致，失去视觉回归意义；且每次渲染都会新建一个 style 对象。

建议提取具名常量并注明来源（对应真实容器宽度），例如：
```ts
// 与阅读器笔记面板单列宽度保持一致，便于复现真实换行与截断
const CARD_FRAME_WIDTH = 560
```
并在 `<div style={{ width: CARD_FRAME_WIDTH, padding: 8 }}>` 中引用；更好的做法是复用 src/styles.css 中已有的卡片容器类名。
- **[low/test]** `48` 组件中几个关键分支没有任何 story 覆盖：
1. `expanding: true` —— “延伸此笔记”按钮的 loading/disabled 态（src/components/NoteCard.tsx:578-580），当前 meta.args 把它永久固定为 false，Controls 也无法切换；
2. `quoteVerified: false` 且 `quote` 非空 —— 原文引用旁的 warn 徽标（src/components/NoteCard.tsx:538-541），这是 AI 引用可信度的重要视觉状态；
3. `demo: true` —— 演示态同样会改变 verify-chip 样式。
建议补 `Expanding`、`QuoteUnverified`、`Demo` 等 story（或把这几个字段纳入 meta.args 以便在 Docs 里交互切换）。

另外，两个派生 story 里 `allNotes: [noteCardNote]` 与当前展示的 note 不是同一条（id 分别是 note-highlight-1 / note-condensed-1），候选链接集合与卡片自身不一致；若后续组件按 allNotes 计算“本笔记在集合中的位置/前后篇”，这里会得到空结果。建议改成 `allNotes: [noteCardNote, <当前 note>]` 或让工厂函数返回配对数据。
- **[low/maintainability]** `89` 这里（以及上一个 story）重复了同一套“基于 noteCardNote 派生”的写法：spread 基础对象 + 手动逐个重置字段 + `backlinks: []` + `allNotes: [noteCardNote]`。这种重复最容易漏重置字段，本文件已经出现了不一致：`Condensed` 没有重置 `importance`（仍继承基础的 5），`Highlight` 保留了基础的 `section`（“第三段 · 慢一点，也没关系”）与其自身 quote 无关。

建议在 src/stories/fixtures.ts 里加一个工厂函数（那里已有同类 spread 惯例），把“必须显式重置的字段”集中管理：
```ts
export function noteCardNoteWith(overrides: Partial<Note>): Note {
  return { ...noteCardNote, importance: null, role: null, divergences: [], ...overrides }
}
```
story 里只描述差异点，避免每个 story 各自维护一遍字段集合。

### `src/stories/Reader.stories.tsx`（5 条）

- **[medium/test]** `65` meta.args 只覆盖了 ReaderProps 的必填项，所有可选 props（`pdfBookId`、`chapterIndex`/`chapterTotal`/`onPrevChapter`/`onNextChapter`、`onAdjustStyle`、`focusMode`/`onToggleFocus`、`onSaveSummary`、`onNotify`）在全部 4 个 Story 中均未传入，导致字号加减按钮、章节切换/页码、PDF 原文入口、专注模式、阅读小结与复制/保存 toast 分支在 Storybook 里永远不会渲染；同样 `hasTranslation`/`showTranslation`/`translatedHtml`、`bookTranslationRunning`/`bookTranslationProgress` 也始终为 false/null，译文对照与全书翻译进度态没有任何可视化验证。建议补充这几个关键状态 Story（可考虑加一个 `withInteractions` 的 play 断言）。
- **[low/maintainability]** `14` `noop` 是同一个 mock 实例被复用到 18 个不同类型的回调上：1）类型上退化为 `(...args: any[]) => any`，绕过了 `satisfies Meta<typeof Reader>` 对各回调签名（如 `onCreateMark(style: ReaderMarkStyle, text: string)`）的校验，将来 props 签名改动不会被类型检查发现；2）在 Docs 交互面板 / `play` 函数里无法区分到底是哪个回调被触发，调用计数会互相串扰。建议为每个 handler 单独 `fn()`，或至少保留类型标注。
- **[low/maintainability]** `35` `bookTitle: '页边样书'` 与 `articleChapter.bookId = 'book-thinread-demo'` / `articleEchoes` 一致，但 `bookAuthor: '样书作者'` 与 `fixtures.ts` 中同一本书的作者 `林一白`（`libraryBooks`、`shareBook`）不一致，Story 展示的署名与实际书目数据对不上。建议把书名/作者也抽成 fixture 导出（如 `demoBookMeta`），避免多处硬编码漂移。
- **[low/maintainability]** `39` `excerpt` 与 fixture 里 `articleHtml` 的 blockquote、`articleMarks[1].quote`、`shareQuoteNote.quote` 是同一段文案的硬编码副本。一旦 `fixtures.ts` 里的示例正文被调整，Story 展示的行内选区/引用文本就会与正文不一致（`findQuoteRange` 类高亮/定位逻辑也会失效）。建议在 `fixtures.ts` 导出 `articleExcerpt` 常量并在各处复用。
- **[low/maintainability]** `91` `PlainSans` 把 `ReaderStyle` 的 9 个字段整块重写了一遍，与 `readerStyle` fixture / `DEFAULT_READER_STYLE` 完全重复。将来在 fixture 里调整默认字号、行距或新增必填字段时，这里很容易漏改（新增字段会直接编译失败，但默认值漂移不会被发现）。建议与 `WarmSerif` 保持一致，用扩展运算符覆写差异字段。

### `src/stories/ShareCardPreview.stories.tsx`（4 条）

- **[medium/documentation]** `13` 文档描述与实际覆盖不一致（Storybook 说明会直接误导使用者/审阅者）：`src/lib/share-card.ts` 中 `ShareTemplate = 'quote' | 'knowledge' | 'condensed' | 'book' | 'deck' | 'badge'` 确为六种模板，`ShareTheme = 'paper' | 'ink' | 'sage'` 确为三套配色；但 `fixtures.ts` 的 `shareInputs` 只提供了 5 个模板 × 2 个配色，本文件也没有 `badge` 与 `sage` 的任何 story（截图目录 `storybook-screenshots/` 里同样只有 paper/ink）。

影响：badge 模板和 sage 配色的渲染回归在这套“视觉验收”Story 里完全检查不到，而文档却声称已覆盖，属于假阳性保证。

建议二选一：① 在 `fixtures.ts` 补齐 `badgePaper/badgeInk`（以及 sage 三套）并在本文件新增对应 Story；② 若暂时不支持，把描述改成与事实一致的“五种模板与 paper/ink 两套配色”，避免文档失真。
- **[medium/bug]** `81` `render` 忽略了 args，导致 meta 里定义的 `width` 控件（range 180–480）对这两个 “全部模板” Story 完全失效——Controls 面板上拖动宽度滑块不会有任何变化（宽度和卡片尺寸都被硬编码为 260/240px），对使用者来说是“死控件”。同时 260/240px/28/1400px 等布局数值硬编码重复出现在两个 Story 中。

建议从 args 取宽度（并把重复的 grid 样式抽成常量），例如 `render: (args) => ... width={args.width ?? 260}`；如不希望该 Story 受 width 影响，则应显式声明 `argTypes: { width: { table: { disable: true } } }` 以免误导。
- **[low/style]** `21` `args` 中的 `width: 320` 与各 Story 里显式传入的 `width` 属于业务/布局魔法数，散落在 meta 与 10 多个 Story 之间；若后续要统一默认尺寸（例如与 `ShareCardPreview` 组件默认值 320 保持一致）需要逐个改。建议提为常量 `const DEFAULT_PREVIEW_WIDTH = 320`、`const GRID_CARD_WIDTH = 260` 复用，也与 `ShareCardPreview` 的默认 props 单一来源保持一致。
- **[low/maintainability]** `85` 与 `AllTemplates` 大段重复：两个 Story 的容器样式对象（display/gridTemplateColumns/gap/alignItems/width）逐字相同，卡片列表只是 paper/ink 后缀差异；后续新增模板（如 badge）或配色（如 sage）时必须同步修改两处，极易漏改而使“全部模板”验收页与实际能力脱节。

建议抽一个 `renderTemplateGrid(suffix, width)`（内部用模板名数组 `map` 出 `shareInputs[`${key}${suffix}`]`），两个 Story 只调用它，顺带也能一并修掉 width 控件失效的问题。

### `src/stories/ShareCardPreview.tsx`（5 条）

- **[medium/bug]** `33` `document.fonts` 在 jsdom（Storybook test runner / @storybook/react-vite 的部分环境）及 SSR 预渲染下是 `undefined`，这一行不在 `try` 内，会直接抛出 `TypeError: Cannot read properties of undefined (reading 'ready')`，导致整个 story 崩溃且不会走到 `setError`。另外 `.then(draw)` 没有 rejection 处理，出现异常时会是未捕获的 Promise rejection。建议做空值保护并加 catch。
- **[medium/performance]** `37` 副作用只依赖 `input`（对象引用）。调用方（story args / 父组件）几乎每次都传入新的对象字面量，effect 会随每次 render 重跑，进而每次都执行两次 1080×1440 的全量 canvas 绘制，属于不必要的重复栅格化开销。建议把依赖收敛到真正影响绘制的字段，或让调用方保证引用稳定。
- **[medium/maintainability]** `44` 项目已有 i18n 机制（`src/components/ShareDialog.tsx` 使用 `import { t, useLocale } from '../lib/i18n.js'`，`share-card.ts` 内部文案也全部走 `t()`），这里的可见文案 “分享卡预览：” 被硬编码，切换到其他语言时无法本地化。建议改为 `t('分享卡预览')` 并复用 `useLocale`。
- **[low/other]** `44` 当 `input.title` 与 `input.quote` 均为空字符串时（接口里两者都是必填 `string`，模板为 `badge`/`book` 时很可能为空），aria-label 会退化成只剩 “分享卡预览：”，屏幕阅读器读不到有效信息。建议提供兜底文案（如模板名）。
- **[low/style]** `45` canvas 上的这组样式全部是静态值（圆角、阴影、背景色），不属于动态样式，每次 render 都会新建一个对象；项目已为组件定义了 `share-card-preview` class，建议把这些样式下沉到 CSS 中，仅保留 `figure` 上随 `width` prop 变化的动态样式，避免硬编码设计值散落。

### `src/stories/ShareDialog.stories.tsx`（4 条）

- **[medium/test]** `70` 组件的 `ShareTemplate` 实际支持 6 种模板（含 `badge`/里程碑，见 ShareDialog 的 TEMPLATE_OPTIONS 与 TEMPLATE_HINT），但本文件只覆盖 5 种，`badge` 无任何 story；同时缺少「note / book / notes 全部为空」的兜底场景 —— 该场景下组件会 fallback 到 `'book'` 模板并把 title/source 渲染为空串，预览看上去像白屏，很容易被当成 bug。此外文档描述承诺“复制 / 保存按钮可点击”，但没有任何 `play`（`expect`/`userEvent`）来验证关闭按钮、模板切换等关键交互，Storyshots / 视觉回归也无法覆盖。建议补充 `Badge: Story` 与 `EmptyState: Story`，并为 QuoteNote 增加一个点击复制后断言 notice 文案的 play 函数。
- **[low/test]** `17` `ShareDialog` 在初始化时通过 `readPreference()` 读取 localStorage（`reading-notes-share-theme` / `reading-notes-share-ratio` / `reading-notes-share-brand`），并在 effect 中写回。本文件的 meta 没有 `decorators` 来做状态隔离，导致这些 story 的渲染结果依赖上一次操作/上一个 story 遗留的缓存：主题、比例、品牌位可能与 fixtures 预期不一致，快照和视觉回归会出现非确定性 diff。建议在 `parameters` 同级加上一个 decorator（或在 story 的 `play` 前）清理这三个 key，若 `./theme-decorator.tsx` 已提供同类能力则直接复用，保持与其他 *.stories.tsx 一致。
- **[low/maintainability]** `26` `argTypes.onClose = { action: 'close' }` 属于 Storybook 旧式（7.x 起已废弃）的 action 声明方式，而下方 `args.onClose: fn()` 已经是新版推荐的等价写法，两者同时存在是冗余配置：argTypes 部分实际不再生效，容易让后续维护者误以为还有第二套 mock 行为。建议删除整个 `argTypes` 块，只保留 `args: { onClose: fn() }`；若需要日志，可用 `fn()` 的 `.mockImplementation` 或 Storybook Actions 面板自动捕获。
- **[low/maintainability]** `38` 五个 story 的 `name`（金句卡/知识卡/读薄卡/整本书/长图摘录集）与 `ShareDialog` 内部 `TEMPLATE_OPTIONS` 里的中文标签是同一份业务文案的重复硬编码。模板标签一旦改名或走 i18n（组件里已用 `t()`），story 名称会静默漂移，且 `initialTemplate` 字面量（'quote'/'knowledge'/…）也重复出现 5 次，属于可提取的重复代码。建议抽一个本地映射表或复用导出的模板枚举，例如：

const TEMPLATES = [
  { key: 'quote', name: '金句卡', arg: { note: shareQuoteNote } },
  ...
] as const

再生成 story，避免 name/template 两处不一致。

### `src/stories/XhsCarouselDialog.stories.tsx`（3 条）

- **[medium/bug]** `14` 这里有两个问题：1) `as ReadingApi` 会让这两个 override 方法完全脱离类型检查。`Object.assign` 的第二个参数是独立的对象字面量，不会从 `ReadingApi` 获得上下文类型，因此 `auditXhsCoverage` 的返回值若与 `XhsCoverageAudit`（shared/types.ts:1365）字段名拼错、少字段或多字段，都不会报错，Story 只会静默渲染成空内容/缺字段；同理 `auditXhsCoverage: async () => ...` 忽略了 `input: XhsCoverageRequest`，将来组件传入新参数也不会被发现。2) `createApiStub()` 返回的是 Proxy，`Object.assign` 会直接把属性写入 Proxy 的底层 target（即那个共享的 `{}`）并返回同一个 Proxy 对象，属于对 stub 的原地篡改；多个 story 都用该模式时会产生相互覆盖的隐式状态。建议改为显式类型标注，去掉断言。
- **[medium/bug]** `31` 副作用与清理存在隐患：1) 卸载时无条件 `window.api = previous`，而 previous 是在本次 effect 执行时捕获的。因为本文件开启了 `tags: ['autodocs']`，Docs 页面会同时挂载多个 story 预览；一旦另一个同类 wrapper（ShareDialog/Library 等也用同样的 window.api 打桩方式）后挂载，本组件卸载就会把 stub 还原成「别人的 stub」甚至更早的值，导致其他 story 静默拿到错误数据，且不会有报错提示。建议只在当前值仍是自己写入的对象时才还原。2) `listNotes` / `auditXhsCoverage` 这两个 async 桩没有任何 try/catch，真实组件里若 `await` 失败会直接抛到 React 渲染树（Storybook 里表现为白屏而无提示），至少应给出可辨识的 rejected reason 或在返回处加注释说明是 mock。
- **[low/maintainability]** `21` 业务标识被硬编码且重复三处：`'chapter-3'`（桩里的 coverage missing、下方 `chapterId="chapter-3"`）与章节标题 `'第三章 把时间花在真正重要的事情上'`（两处）。它们必须与 fixtures.ts 中 `articleChapter` / `xhsNotes` 的 chapterId 保持一致，一旦 fixtures 改名（例如改成 chapter-4），本 story 会静默失效——`listNotes` 过滤不到笔记、覆盖检查的漏点也不再归属当前章节，但页面仍然正常渲染，排查成本很高。建议复用 fixtures 导出的常量（如 `articleChapter.id` / `articleChapter.title`），把漏点数据也提到 fixtures.ts 里统一维护。

### `src/stories/XhsPagePreview.tsx`（4 条）

- **[medium/bug]** `20` 提前 `return` 时没有清理 `error`：若上一次渲染已置错（例如 `pageIndex` 越界），后续 canvas 因任何原因为 null 而早退时，`<figcaption>` 会继续显示过期错误信息，容易误导视觉检查结论。建议在此处（或 effect 起始处）先 `setError(null)`。另外此处用同步 try/catch 假定 `renderXhsPage` 一定为同步函数——若将来改为返回 Promise，rejection 不会被捕获，建议显式约定并加注释说明。
- **[low/maintainability]** `25` 渲染失败时直接把底层 `err.message` 原样展示，对 Storybook 使用者不友好（可能是 canvas 内部/类型错误信息）。建议加一句语义化前缀，说明是哪一页、哪个参数出错（例如包含 `pageIndex`），并在渲染前对 `pageIndex` 做一次范围校验（`plan.pages?.[pageIndex]` 是否存在）以便提前给出明确提示。同时 `renderXhsPage` 抛出异常时 canvas 可能处于“半绘制”状态，仍会被展示在页面上，建议在 catch 中清空画布或隐藏 canvas。
- **[low/performance]** `27` `plan` 是对象引用依赖：Storybook 的 args 或父组件每次重建 `XhsCarouselPlan` 对象（字面量/工厂函数）都会改变引用，导致本 effect 在每次渲染时重跑，整页 canvas 被重复重绘。建议把依赖收窄为真正影响绘图的原始值（如 `plan.id`、`pageIndex`、`theme`），或在上游用 `useMemo` 稳定 `plan`，避免不必要的重复绘制开销。
- **[low/maintainability]** `31` `<canvas>` 缺少无障碍信息（无 `role="img"`/`aria-label`，也没有 canvas 内的 fallback 文本），纯装饰性的 `<figure>` 也没有标题说明，视觉检查之外的辅助技术用户无法获知内容。此外错误信息复用 `<figcaption>` 语义不当，建议改为带 `role="alert"` 的元素。样式方面，`margin: 0`、`display: 'block'`、固定 `boxShadow` 等静态值使用内联 style，多个 story 之间易出现重复硬编码，建议抽成常量/CSS class，仅保留 `width` 这类真正动态的样式内联。

### `src/stories/api-stub.ts`（3 条）

- **[high/bug]** `14` 订阅类方法返回类型不匹配，会在 Storybook 卸载阶段抛错。`ReadingApi` 中 `onDoclingProgress` / `onAiJobUpdate` / `onGenerationDone` / `onAppNotice` 等 20+ 个 `on*` 方法的签名是同步返回取消函数 `() => void`（见 shared/types.ts:1695、1924-1942），而这里一律返回 `async () => undefined`，即返回了一个 Promise。渲染层存在两种典型用法：`useEffect(() => bridge.onAppNotice(...), [])`（src/App.tsx:537，React 会告警并且订阅永远不会被清理）与 `const offAiJob = bridge.onAiJobUpdate(...)` 然后在 cleanup 中调用 `offAiJob()`（src/hooks/useTasks.ts:248），后者会直接 `TypeError: offAiJob is not a function`，正好违背本文件“避免挂载/卸载阶段报错”的初衷。建议按属性名区分：`on` 前缀返回同步的取消函数，其余返回 Promise。
- **[medium/bug]** `13` `property === 'then'` 只处理了唯一一个特殊键，其余 Symbol（`Symbol.toPrimitive`、`Symbol.iterator`、`Symbol.hasInstance` 等）都会命中兜底分支返回函数：`Symbol.toPrimitive` 返回对象会让 `String(api)` / `${api}` 立即抛出 "Cannot convert object to a primitive value"；`Symbol.iterator` 返回非迭代器会让 `for...of` / 展开语法抛错。另外每次 get 都新建一个 `async () => undefined`，方法引用不稳定，一旦有组件把 `api.xxx` 写进 `useEffect`/`useCallback` 依赖数组就会造成无限重渲染。建议 symbol 一律返回 undefined，并把兜底函数提到 Proxy 外复用。
- **[medium/maintainability]** `17` 用 `as ReadingApi` 直接断言绕过了类型检查，掩盖了 stub 与真实契约的两处偏差：1) 缺少 `has` / `ownKeys` 陷阱，导致 `'listBooks' in window.api` 为 false、`Object.keys(api)` / `{...api}` 为空，任何特性探测（`if (api.saveImages)`、`typeof api.x === 'function'`）在 Storybook 与真实环境行为不一致，容易把渲染层缺陷伪装成正常；2) 所有方法都 resolve `undefined`，而 `openBook` 声明返回 `{ book, chapters, style }`、`getSettings`/`getUiPreferences` 声明返回非空对象，调用方 `await` 后直接解构或 `.map` 仍会 TypeError。建议显式实现 `has`/`ownKeys`（或改用带真实键名的工厂），并让常用查询方法返回类型友好的空值兜底（空数组/空对象），断言处补一行说明原因。

### `src/stories/fixtures.ts`（5 条）

- **[medium/test]** `33` `text` 与 `chars` 存在两处数据不一致：1）`articleHtml` 带 2~4 空格的缩进，`replace(/<[^>]+>/g, '\n')` 只把标签换成换行，缩进空格全部残留在 `text` 里，导致依赖 `text` 的故事（搜索高亮、字数统计、XHS/分享卡片取纯文本）拿到含杂空白的内容；2）`chars: 1860` 是手写值，而样章正文实际约 450 字，相差 4 倍，任何按 `chars` 计算阅读时长/进度的展示都会与可见文本自相矛盾。建议由同一份纯文本派生两个字段，避免手工漂移。
- **[medium/maintainability]** `104` `readerStyle` 的 9 个字段与 `shared/types.ts` 里的 `DEFAULT_READER_STYLE`（第 113-123 行）逐字重复。这带来两个问题：1）默认排版参数一旦调整，fixture 会静默漂移，Reader.stories 里以 `readerStyle` 作为基线的故事实际渲染的是“过期的默认值”，与真实应用不一致；2）基线故事从未覆盖任何非默认值，字号/行高/段距等排版的视觉回归测不到。建议直接复用常量，并在需要区分时显式偏离默认值。
- **[medium/maintainability]** `235` `shareInputs` 里 10 个条目按 paper/ink 成对完全重复，只差了 `theme` 一个字段；同时 `baseShareInput` 的默认值已经给出 `template: 'quote'`、`theme: 'paper'`，各调用点又重复传一遍，属于冗余噪声。更实际的风险是长文案被复制两份（如 `bookPaper`/`bookInk` 的 body「读完这本书，最想留下的一句话是…」），改一处就会与另一处不一致，`ShareCardPreview.stories` 的两张基线图会出现主题不同、文案不同的假象。建议抽一个成对生成的辅助函数。
- **[low/maintainability]** `187` `tags: shareQuoteNote.tags` 把数组实例直接注入 `quotePaper`/`quoteInk` 两个 fixture（`book: shareBook`、`deck: shareDeckNotes` 同理共享对象引用）。Storybook 的 argType 面板和组件内部若发生就地修改（push/splice 或对象字段赋值），会同时污染 `shareQuoteNote` 以及其它故事，产生跨故事串台的偶发问题，且 fixture 失去了“可预期基线”的意义。建议注入副本或直接冻结。
- **[low/test]** `362` 从 `noteCardNote` 展开派生的笔记（此处的 `note-card-2`，以及 `xhsNotes` 中 `note-xhs-3`、`note-xhs-4`）把 `quote` 覆盖为 `null`，却继承了 `quoteVerified: true`，同时继承了原笔记的 `role`、`section`、`importance`。这在数据上是自相矛盾的：一条不存在的原文引句被标记为“已核对”，而 `electron/note-export.ts` 会把 `quote_verified` 原样导出、`NotesPanel` 的 evidenceVerified 统计也基于该字段，容易让读者误以为 fixture 覆盖了“未核对”状态。建议派生时显式重置与引文相关的字段。

### `src/styles.css`（3 条）

- **[medium/maintainability]** `34` 分层约定与尾部冲突：头部注释规定“跨模块的修正放到 260-late-polish.css”，但本文件中 270-deep-components.css、275-recent-additions.css 仍在 260 之后加载。由于“加载顺序就是级联顺序”，写在 260 里的收尾覆盖（除 `!important` 外）会被 270/275 中同权重选择器静默推翻， contributors 按注释操作就会踩坑。建议：把 260 改名为 `290-final-overrides.css` 并移到所有分层之后，或在注释里明确“260 不是最后一层，跨模块修正必须放在当前最末层”，并约定后续新增层的编号规则。
- **[low/documentation]** `4` 头部注释描述的层序（基础 → 框架 → 阅读区 → 笔记 → 书架 → 弹窗 → 功能模块 → 收尾覆盖）与实际 @import 顺序已经不一致：书架（240-bookshelf）在弹窗（070-dialogs）之后约 170 个编号才加载，布局（150-layout）也夹在功能模块中间。作为本文件唯一的“架构契约”，描述失真会误导新同学判断覆盖关系。建议按实际顺序重写这行注释（如：基础 → 框架 → 阅读 → 面板/库 → 弹窗 → 各功能模块 → 布局 → 书架 → 视觉升级 → 收尾层），或改用原生 `@layer` 显式声明层序，让顺序由规范保证而非靠文件名编号。
- **[low/maintainability]** `8` “加载顺序就是级联顺序”这一前提并不完整：第三方样式 `@xyflow/react/dist/style.css`（KnowledgeMap / LabRelationGraph 中引入）是由模块图注入的，它在最终产物中位于 120/160/190/270 各层之前还是之后不受本入口控制，构建工具或依赖引入顺序变化就可能出现“连线/节点样式覆盖我们的主题”这类偶发回归。建议在本入口显式声明一个 vendor 层（例如新增 `005-vendor.css` 或直接在此 `@import '@xyflow/react/dist/style.css';` 置于最前），把第三方样式固定在业务层之前，并让组件内不再各自引入。

### `src/styles/010-foundation.css`（7 条）

- **[medium/maintainability]** `24` `--reader-bg` 的取值在 4 个主题块里都与同块 `--paper` 字面量完全相同（#f7f5f0 / #ffffff / #f6efe3 / #f6f6f4，260-late-polish.css 的 night 块亦然，#15171a == 其 --paper）。这类“同一含义写两处”的字面量副本，日后调色只需漏改一处就会出现阅读区背景与外壳背景不一致的可见 bug（消费方 `040-reader.css` / `250-visual-upgrade.css` 用的是 `var(--reader-bg, var(--paper))`，兜底也掩盖不了差异）。

由于自定义属性的 `var()` 是在元素 computed-value time 解析的，在 `:root` 上声明一次别名即可自动跟随各主题覆盖的 `--paper`，无需在每个主题里重复：
- **[medium/maintainability]** `94` 主题 token 的“单一事实来源”不完整，与 TS 类型已经不一致：`shared/types.ts` 中 `theme: 'paper' | 'plain' | 'warm' | 'folio' | 'night'` 共 5 个取值，`src/hooks/useReaderStyle.ts` 直接用 `document.documentElement.className = \`theme-${appTheme}\`` 写类名。

由此带来两个隐患：
1. `theme-paper` 在本文件（及全部样式）中没有任何对应规则，靠的是 `:root` 恰好就是纸色主题这一隐式约定。一旦有人把 `:root` 改成别的默认配色、或新增一个主题值忘记补规则，切换主题会静默失效且无任何报错。
2. `night`（唯一的深色主题）的整套 token 定义在 `src/styles/260-late-polish.css`（含 `color-scheme: dark`）。本文件作为 foundation 新增 token 时（例如本次的 `--faint`/`--focus-ring`），很容易漏掉在 night 里覆盖，导致深色主题下出现浅色元素。

建议：把 night 的 token 块收拢到本文件统一管理；并显式声明 `html.theme-paper {}`（或给 `:root` 加 `html.theme-paper` 选择器），避免依赖隐式回退。另外若存储的 theme 值被外部改成未知字符串，当前会静默回退成暖白纸色而不是注释所述的“默认 folio”，也宜在此文件明确兜底。
- **[medium/maintainability]** `118` `*` 通配符不匹配 `::before` / `::after` 伪元素。项目里大量装饰性伪元素（分隔线、高亮底色、下划线、圆点等）如果带 `padding`/`border`，会按 `content-box` 计算尺寸，与同一个组件的其它元素规则不一致，属于难以排查的像素级偏移来源。建议按主流 reset 写法显式覆盖伪元素。
- **[low/maintainability]** `17` 硬编码字面量重复、缺乏派生关系，是本文件最主要的漂移风险：
- `--ai: #35604f`、`--danger: #9d3b30`/`#9c3a30`、`--warn`、`--note-highlight: #6a5c88` 等在多个主题块中重复（个别还有 1 位差异，如 `#9d3b30` vs `#9c3a30`、`#e8f0eb` vs `#e9f0ec`），看不出是有意微调还是复制漏改；
- `--hover` 的 rgba 其实就是各主题 `--ink` 的 4%~4.5% 叠加，`--reader-bg` 同理（见另一条建议），可用 `color-mix(in srgb, var(--ink) 4.5%, transparent)` 派生；
- `--soft: var(--ink-soft)` 与 `--ink-soft` 含义完全重叠，两个名字并存会让后来者不知道该用哪个（200-manual-onboarding.css 用 `--soft`，其它用 `--ink-soft`）。

建议：把跨主题不变的值只在 `:root` 声明一次；确有差异的值加一行注释说明差异原因；`--soft` 这类纯别名考虑收敛掉。
- **[low/other]** `39` 本文件集中定义了动效时长 token，但没有任何 `prefers-reduced-motion` 兜底。全项目大量 `transition: ... var(--dur)` 直接引用这些变量，意味着对动效敏感（macOS “减弱动态效果”/前庭功能敏感）的用户无法整体降级，各组件要各自补媒体查询、极易漏。建议在此处统一归零一次即可全局生效：

@media (prefers-reduced-motion: reduce) {
  :root {
    --dur-fast: 0.01ms;
    --dur: 0.01ms;
    --dur-slow: 0.01ms;
  }
}
- **[low/performance]** `137` `text-rendering: optimizeLegibility` 写在 `body` 上会继承到整棵 DOM。在 Blink 里这个值会强制走较慢的排版路径（启用 kerning/ligatures 的完整 shaping），而本项目核心场景是渲染 EPUB/PDF 长章节正文（`040-reader.css`），对滚动/重排时的文本布局开销有实际影响，且现代字体默认已开启 kerning，收益基本为零。建议移除（保持默认 `auto`），如确需连字只在 Reader 正文这一个选择器上开启。
- **[low/other]** `150` `--focus-ring` 只是定义了一个 box-shadow token，foundation 层并未提供任何全局 `:focus-visible` 兜底样式；同时这里把 `button` 的 `border`/`background` 归零，视觉可辨性完全交给组件。结果是键盘可达性依赖每个组件自觉引用 `--focus-ring`，漏写就出现“看不见焦点”的无障碍缺陷（这类问题在新增组件时反复发生）。建议在此加一条全局兜底，例如：

:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 60%, transparent);
  outline-offset: 2px;
}

组件需要更强样式时再自行覆盖。

### `src/styles/020-shell.css`（5 条）

- **[medium/bug]** `19` `-webkit-app-region: drag` 会被后代元素继承，而这里只给 `button/select/input` 打了 `no-drag`。顶栏内实际存在非 button 的可交互/承载交互的元素，最典型的是 `TopBar.tsx` 里 `coreMode` 下的下拉菜单容器 `.topbar-more-menu`（`<div role="menu">`，见 220-code-verify.css:534）以及 `.topbar-more` 包裹层：这些 div 仍是拖拽区，导致
1. 点击菜单内边距/间隙不会产生 pointer 事件，`TopBar.tsx` 中挂在 document 上的 `pointerdown` 外部点击关闭逻辑无法触发，菜单关不掉；
2. 从菜单区域按下鼠标会直接拖动整个窗口。
`.wordmark` 已经单独补了 `no-drag`，说明这类遗漏是逐个打补丁的。建议把白名单扩展为覆盖所有可交互元素，或者反过来：只让一条背景带可拖拽，其余内容统一 `no-drag`。
```css
.topbar button,
.topbar select,
.topbar input,
.topbar a,
.topbar label,
.topbar [role='button'],
.topbar [role='menu'],
.topbar [role='menuitem'],
.topbar [tabindex] {
  -webkit-app-region: no-drag;
}
```
- **[medium/maintainability]** `165` 作为“shell 基础层”，本文件里的多数声明都被后续样式层无条件覆盖，实际不生效，却仍然保留在源码中，给维护者造成错误的心智模型：
- `.topbar` 的 `background: color-mix(...)` / `backdrop-filter: blur(12px)` 被 250-visual-upgrade.css:35-37 改成 `var(--paper-2)` + `backdrop-filter: none`；
- `.primary-button` 的 `background: var(--accent)` 被 250 改为 `var(--ink)`；
- `.model-pill` 的 `max-width/background` 等被 090/180/250 多次改写（且此处 `text-overflow: ellipsis` 作用在 `display: inline-flex` 容器上并不生效，真正的截断来自 090 的 `.model-label`）；
- `.workspace` 的列定义被 090(224/520)、250(232/500)、260(232/1fr/6px/var(--side-width)) 连续覆盖，最终是 4 列含拖拽条，本文件这份 3 列定义已成过期值。
建议把尺寸抽成变量（`--sidebar-width`、`--side-width`）作为单一来源，基础层只保留结构（display/min-height/rows），把会被主题层调整的视觉值删掉，避免同一选择器在 5 个文件里重复覆写。
- **[low/bug]** `9` 左侧 92px 是为 macOS 红绿灯预留的固定值，但 `electron/main.ts:281` 中只有 darwin 才用 `titleBarStyle: 'hiddenInset'`，非 mac 走 `'default'`（有原生标题栏、没有红绿灯）。此时这 92px 会变成纯空白，把 wordmark/书名/导航整体右推，窗口宽度紧张时更容易挤掉右侧 `topbar-right` 的按钮。建议把该内边距抽成变量并按平台加类（例如主进程注入 `html.is-mac`），默认值取小：
- **[low/bug]** `14` `user-select: none` 写在 `.topbar` 上会被所有后代继承，而下面第 21 行又显式允许 `.topbar input` 存在。Chromium/WebKit 中，编辑控件继承到 `user-select: none` 时虽然仍可输入，但无法用鼠标/双击/Shift+方向键选中文本（这是常见的输入框选中失效坑）。建议显式恢复表单控件的可选中文本。
- **[low/maintainability]** `120` 010-foundation.css:150 里全局设置了 `button { cursor: pointer }`，而这里禁用态只降透明度、没有覆盖 cursor，导致禁用的 ghost/text 按钮仍然显示可点击的手型光标，与上面 `.primary-button:disabled { cursor: default }` 的行为不一致，容易误导用户重复点击（导入按钮 `importing` 态就是这种场景）。另外 `.icon-button` 完全没有 `:disabled` 样式，禁用后仍有 hover 反馈，看起来像可用。建议统一禁用态表现。

### `src/styles/030-sidebar.css`（6 条）

- **[medium/bug]** `85` 删除按钮作为“破坏性操作”控件，这里只做了 `opacity: 0` 的视觉隐藏，存在两个问题：
1. `opacity: 0` 不会把元素移出命中测试与 Tab 焦点顺序，因此在没有后续覆盖的上下文中（本文件属于基础层，`275-recent-additions.css` 只是额外补丁），行尾那块不可见区域依然是可点击的删除触发区，容易误触；键盘用户 Tab 过去也只会看到一个“隐形的焦点框”。
2. 缺少 `:focus-within` 的可见性规则（对比 `.chapter-row:hover` 才显示），与 `275-recent-additions.css:38` 的预期不一致；同时本行 `.chapter-row.active .chapter-delete { opacity: 1 }` 已被 `275-recent-additions.css:46` 反向覆盖为 0，属于互相矛盾的死规则，建议统一收敛到本基础层。
建议：默认 `opacity: 0; pointer-events: none;`，并在 hover / focus-within 时同时恢复 `opacity: 1; pointer-events: auto;`。
- **[low/bug]** `11` `.sidebar` 是 `flex-direction: column` 且带 `min-height: 0` 的容器，但 `.sidebar-head`、`.sidebar-meta`、`.sidebar-progress`、`.hidden-chapters` 这些固定高度的块都没有声明 `flex-shrink: 0`（默认 shrink=1）。由于 `.chapter-list` 的 `flex: 1` 等价于 `flex-basis: 0`，它不参与负空间收缩，窗口高度很矮（例如把窗口拉到接近最小高度、或侧栏被折叠到小尺寸）时，收缩压力全部落在这些头部块上：`.progress-track` 是空 div，`min-height: auto` 解析为内容高度 0，会被直接压扁到看不见，阅读进度条在窄窗口下会消失。建议给头部/元信息/进度/底部按钮统一加 `flex: 0 0 auto`。
- **[low/bug]** `33` `.chapter-list` 是唯一内部滚动容器，但缺少两点：
1. `scrollbar-gutter: stable`——`010-foundation.css:160` 自定义了 `::-webkit-scrollbar { width: 12px }`，Chromium 在自定义滚动条下会渲染为常驻（非 overlay）滚动条，因此章节是否溢出会导致行内容宽度突变 12px，标题在“多章/少章”的书之间出现错位抖动；同时右侧操作按钮（`275` 里 `right: 4px`）会被滚动条压住一部分。
2. `overscroll-behavior: contain`——滚到列表底部后滚动链会继续向外传递，建议显式阻断（`body` 的 `overscroll-behavior: none` 不覆盖嵌套滚动容器）。
- **[low/maintainability]** `53` 硬编码了主题相关值，绕过了 `010-foundation.css` 已经提供的 token：
- `rgba(43, 39, 32, 0.05)` 这个阴影色写死为纸色主题的墨色，在 `html.theme-plain`（冷白）/`theme-warm` 下不会跟随变化，应使用 `var(--shadow-sm)`；
- `0.15s ease` 也应替换为 `var(--dur-fast) var(--ease-out)`，与项目其余样式（如 `040-reader.css`、`250-visual-upgrade.css`）的节奏保持一致，方便统一调整动效时长。
同样问题也出现在 `.chapter-delete`、`.part-caret`、`.progress-fill` 的 `0.15s ease` / `0.3s ease`。
- **[low/maintainability]** `74` 同一个侧栏行的操作按钮族在这里只定义了一半：`.chapter-delete` 在本文件，而其兄弟 `.chapter-rename` 与包裹行 `.part-row` 的基础样式却写在 `120-knowledge-map.css:329/352`（与知识图谱无关的文件）。后果是：
- 样式层之间形成强顺序依赖——`.chapter-delete` 在 `030`、`120`、`180`、`250`、`275` 中被重复定义/覆盖（specificity 相当，完全靠 import 顺序取胜），一旦文件重命名或加载顺序变动，删除按钮的定位、宽度、可见性会默默错乱；
- 修改一行按钮外观需要同时改 4–5 个文件。
建议将 `.chapter-rename`、`.part-row` 的基础规则移回本文件，并将后续层的差异用更明确的命名（如 `.chapter-row--v2`）或 `@layer` 隔离，避免同 specificity 互覆。
- **[low/maintainability]** `169` 这里直接写 `font-family: 'SF Mono', Menlo, monospace;`，而 `010-foundation.css:29` 已经定义了 `--font-mono: 'SFMono-Regular', Menlo, Consolas, monospace`。`'SF Mono'` 并不是随系统安装的 CSS 字体名（仅当用户通过 Xcode/手动安装过 “SF Mono” 才命中），否则实际会静默回退到 Menlo，导致章节序号在不同机器上字宽不一致（`flex: 0 0 18px` 是按字宽调的）。建议改用 token，避免字体栈分叉。

### `src/styles/040-reader.css`（9 条）

- **[high/bug]** `417` 这里有两个叠加的缺陷：
1. `display: block` 把表格从表格布局降级成块盒，列宽不再由同一列的单元格共同决定，`border-collapse: collapse` 的合并边框语义也随之失效（浏览器会对非 table 显示类型的元素按块处理），`th/td` 的边框可能出现断开或重复。
2. `max-width: 100%` 对 `display: block` 的表格只限制块盒，而 `th/td { white-space: nowrap }` 使内容最小宽度大于版心，最终超宽部分要么撑出 `.reader`（触发上一条提到的整屏横向滚动 + 浮层错位），要么被外层 `.reader-wrap { overflow: hidden }` 裁掉——对读者就是“表格右侧几列看不到”的内容丢失。

建议保留表格的默认 `display: table`，把 `overflow-x: visible` 改为 `overflow-x: auto`（或将表格包一层 `.table-scroll { overflow-x: auto }`），使横向滚动只发生在表格内部。
- **[medium/bug]** `19` `overflow-y: auto` 会让 `overflow-x`（初始 `visible`）按规范被提升为 `auto`，因此只要正文里出现任何超宽元素（见下面 `.chapter-html table` / `pre` 的问题），整个阅读面板就会出现横向滚动条；而 `.reader-progress`、`.goal-toast`、`.auto-next-toast`、`.focus-exit` 都是相对 `.reader-wrap` 定位、并用 `left: 50%` 居中的，横向滚动后这些浮层的居中基准会随内容宽度偏移，出现“气泡跑到正文右侧/进度条不满宽”的错位。

另外 `scroll-behavior: smooth` 会作用于该容器的所有滚动，包括键盘 PageDown 与“打开书本恢复上次阅读位置”的程序化 `scrollTop` 赋值：滚动变成动画后，进度统计读到的往往是中间值，翻页手感也会明显迟滞。建议把横向滚动限制在表格/代码块内部（容器侧显式 `overflow-x: hidden` 或 `clip`），并将 smooth 只用于锚点跳转（由 JS 用 `scrollTo({behavior:'smooth'})` 指定），同时在 `prefers-reduced-motion: reduce` 下关闭。
- **[medium/maintainability]** `278` 标题、列表、`dl`、`code`、`img`、`hr`、`a`、`figure` 等排版规则几乎都只挂在 `.chapter-html` 上，而 `.chapter-plain` 只共享了基础字体/行高、`blockquote` 与 `> *:first-child`。本文件已经写了 `.chapter-plain h1 + p … h6 + p`（说明确实会出现标题），且 Reader.tsx 的 `chapter-plain` 分支渲染的是转换后的 HTML，因此 `.chapter-plain` 里的标题会以 17px 正文尺寸/`--ink-soft` 颜色渲染，列表与行内代码也完全失去样式。

同样遗漏的还有缩进场景：本文件有 `.chapter-html li > p { text-indent: 0 }`，却没有 `.chapter-plain li > p`，当用户在阅读样式里开启“段首缩进”（`--reader-indent: 2em`）时，纯文本分支的列表项内段落会被整体缩进 2em。

建议把这两套类合并成一个共同选择器组（如统一加 `.reader-content` 类，或成对写 `.chapter-html x, .chapter-plain x`），避免后续继续成对漏配。
- **[medium/bug]** `383` `white-space: pre-wrap` 只对普通空格断行生效，对不含空白的超长 token（URL、base64 图片、长文件路径、连续数字）不会折行，此时 `overflow-x: visible` 会让代码块溢出到版心之外，并被 `.reader-wrap { overflow: hidden }` 直接裁掉。建议 `overflow-x: auto` 并把 `background`/`color` 换成项目已有的代码主题令牌（`--code-bg` / `--code-fg`，见 260-late-polish.css 中 `html.theme-night .code-block`），而不是硬编码暖黑配色。
- **[medium/bug]** `426` `white-space: nowrap` 对表头尚可接受，但对 `td` 单元格是危险的：EPUB/PDF 转出的表格正文常是中文长句，禁止换行会把表格宽度推到远大于 760px 版心，配合当前 `overflow-x: visible` 会造成内容被裁切或整屏横向滚动。建议将 `nowrap` 只用于 `th`，`td` 使用正常换行并配 `overflow-wrap: anywhere` / `max-width` 约束。
- **[medium/bug]** `578` 工具条底色取 `var(--ink)`，而夜间主题下 `--ink: #e9e7e1`（浅色），此时 `rgba(255,255,255,0.14)` 的白色叠加几乎不可见，hover 反馈在夜间模式下丢失（按钮文字色 `--paper-2: #191c20` 在浅色底上仍可读，但视觉上与日间主题完全颠倒）。项目已有主题化的 `--hover` 令牌（010/260 中有定义），建议 `.selection-toolbar` 的背景与 hover 都改用主题变量（如 `--ink` 配 `--hover`，或专门的浮层底色令牌），而不是混用 `var(--ink)` + 硬编码 rgba。

同类问题还有 `.reader-help-backdrop` 的 `rgba(20, 16, 12, 0.06)` 遮罩：夜间主题下深色遮罩叠在深色背景上基本无效果，建议一并令牌化。
- **[low/bug]** `15` 这里绕过了本文件自己建立的主题钩子：`.reader-wrap` 已声明 `--reader-accent-soft: var(--accent-soft)`，但该变量在全文（含其它样式表）从未被消费，属于死变量；`::selection` 直接取了全局 `--accent-soft`。一旦某个主题想只覆盖 `--reader-accent-soft`（例如与 `--reader-accent` 配套的更浅的选中底色），选中高亮不会跟随，形成“定义了却无效”的假象。建议改为 `background: var(--reader-accent-soft)`；若确实不需要该钩子，则删除声明以免误导。
- **[low/performance]** `41` 进度条用 `width` + `transition: width` 驱动，会在滚动过程中每一帧触发布局（layout）与重绘；在长章节高频 `scroll` 回调下属于可避免的主线程开销。建议改为合成层属性：固定 `width: 100%`，用 `transform: scaleX(var(--progress))` + `transform-origin: left` 并只对 `transform` 做过渡。
- **[low/other]** `539` 本文件有 `shimmer` 无限循环动画、`.reader` 的 `scroll-behavior: smooth`、进度条的 `transition: width`，但没有一处 `@media (prefers-reduced-motion: reduce)` 兜底。对动效敏感用户在加载骨架屏时会持续看到闪烁，键盘翻页也会被强制动画。建议在文件末尾补一个 reduce 块：`animation: none`、`scroll-behavior: auto`、`transition: none`。

### `src/styles/050-notes-panel.css`（11 条）

- **[medium/bug]** `178` `opacity: 0` 只是视觉上隐藏，按钮仍然参与命中测试（可被误点）并保留在 Tab 焦点序列中；同时“仅 hover/focus-within 才显示”意味着触控板/触屏（无 hover 状态）下这些操作永远不可见。建议隐藏时同时禁用指针事件，或改为始终可见但降低对比度。
- **[medium/bug]** `291` 下划线颜色硬编码为主题一的赭红色（≈#a84a2b）。`html.theme-plain` / `html.theme-folio` 的 `--accent` 是蓝色 #2b4a63，wiki 链接文字会随主题变蓝而下划线仍是橙红，视觉割裂。应由 `--accent` 派生。
- **[medium/other]** `427` `outline: none` 会覆盖 090-refinement.css 中零特异性的全局 `:where(...):focus-visible { outline: 2px solid ... }` 焦点环，而这里又没有提供 `:focus` / `:focus-visible` 替代样式，键盘用户在窄面板里完全看不到当前焦点在哪一个比例选择框上。
- **[low/other]** `67` 侧栏面板本身是可拖拽调整宽度的，这里用固定 `max-width: 250px` 会让副标题在面板较宽时也提前省略（有空间却不显示），面板较窄时又可能与右侧操作区挤压。更稳妥的写法是让文本节点占据剩余空间并 `min-width: 0`。
- **[low/maintainability]** `96` 阴影值被硬编码，且未复用 foundation 中已有的 `--shadow-sm` / `--shadow-md` 令牌（其中 rgba(43,39,32) 不属于任何主题的墨色变量）。另外 transition 声明了 `transform`，但本文件和后续样式都未改变 transform，属于无效声明，会误导后续维护者。
- **[low/maintainability]** `125` 关键帧里重复硬编码了基础态阴影与背景：一是必须与 `.note-card` 的初始值逐字保持一致，否则动画结束时会出现视觉跳变；二是 `.note-card.kind-condensed` 的背景为 `var(--paper-2)`，而 100% 写死为 `var(--white)`，折叠卡片闪烁结束时会闪一下背景色。建议动画只处理高亮叠加层（如用 inset box-shadow/outline），背景回到 inherit 语义或用令牌。
- **[low/maintainability]** `216` 标题字体族直接写死 `'Songti SC', 'STSong', 'Noto Serif CJK SC', Georgia, serif`，绕过了 `--font-serif`（后者额外包含 `'SimSun'` 以覆盖 Windows）。同文件里 `.note-quote`（`'Noto Serif SC'`，与令牌的 `'Noto Serif CJK SC'` 是两个不同字体名）与 `.streaming-claims em`（只有 Songti+Georgia）又各自写了不同的字体栈，三处在非 macOS/字体缺失环境下的回退结果会不一致。统一改用令牌。
- **[low/bug]** `388` 在已经可纵向滚动的 `.notes-panel` 内再嵌一层 `overflow-y: auto`，macOS 双指滚动会出现“内层滚到底后外层不接力/反向劫持”的滚动陷阱；另外固定 `max-height: 500px` 不随面板/窗口高度变化，矮窗口下会挤出无意义的小滚动条。建议至少加 `overscroll-behavior: contain` 并用视口单位或 flex 约束高度。
- **[low/bug]** `563` `:hover` 规则未排除 `:disabled`，禁用状态下鼠标悬停仍会出现“可点击”的高亮背景与强调色边框，与下面的 `opacity: 0.6` 语义冲突（AI 生成中/配额受限时误导用户）。
- **[low/maintainability]** `775` 旋转器轨道色硬编码 rgba(61,110,93,.25)，与 `--ai`（#35604f = rgb(53,96,79)）并非同一颜色，将来调整 AI 色板时两处会不同步，且半透明轨道无法跟随主题背景。建议用 color-mix 派生。
- **[low/other]** `780` `flash`（1.3s 背景+阴影动画）与 `spin`（无限动画）都没有 `prefers-reduced-motion` 处理，而项目在 090/260/270 中已经为该媒体查询做了降级。持续旋转的 spinner 对动效敏感用户不友好，且这里的 background 动画会逐帧触发重绘。建议补上媒体查询。

### `src/styles/060-library.css`（5 条）

- **[medium/maintainability]** `55` **`.book-spine` 的书脊配色写死为暖色调，且整段声明已被后加载样式覆盖成为死代码**

1) 主题适配：项目在 010-foundation.css 中定义了多套主题（如蓝色系主题 `--accent: #2b4a63`），而此处 `#a9502f / #7f351c / #fdf3e9` 与下方 `.pdf` 的 `#3e6e63 / #294c44` 均为硬编码，在蓝色系主题下书脊仍是锈红色，与整体配色脱节；同理本文件的 `border-radius: 13px`、hover 阴影 `rgba(43,39,32,.08)` 也已存在对应 token（`--radius-lg`、`--shadow-md`）。
2) 层叠失效：250-visual-upgrade.css:652 之后有 `.book-cover-frame, .book-spine { background: #3f444b }` 及 `.book-spine.pdf/.pdf-ocr/.mobi/.url/.text` 的纯色覆盖，会整体覆盖这里的渐变。也就是说后续在此调整渐变色不会产生任何效果，容易误导维护者。建议改为 `var(--accent)` / `color-mix()` 派生色，并把类型→颜色的映射集中到一处（目前 pdf 在本文件、mobi/url/text 在 160、纯色覆盖在 250）。
- **[medium/bug]** `95` **`.book-meta` 的 em 高度与继承的 line-height 不匹配，第二行 meta 会被裁切**

`body { line-height: 1.55 }`（见 010-foundation.css:134），此处未显式设置行高，因此行盒高度 = 10.5px × 1.55 ≈ 16.3px。两行标签加 5px 行间距约 37.6px，已超过 `max-height: 3.2em`（≈33.6px），叠加 `overflow: hidden` + `align-content: flex-start` 后第二行标签底部（含下伸部/边框）会被切掉半行，视觉上像渲染错位。同时 090-refinement.css:200 与 250-visual-upgrade.css:695 只改了 `font-size`（11px / 10px），而 min/max 是 em 单位，会随字号漂移，问题在各主题下不一致。

建议显式声明行高并按“行数×行高+间距”计算高度（如 `.book-body h3` 那样让 min-height 与 line-height 对齐），或直接用 line-clamp 控制为 2 行。
- **[low/maintainability]** `16` **serif 字体栈重复硬编码 4 次，且 fallback 链与 token 不一致**

010-foundation.css:28 已定义 `--font-serif: 'Songti SC', 'STSong', 'Noto Serif CJK SC', 'SimSun', Georgia, serif`，本文件在 4 处（library-head h1、book-spine、welcome-mark、welcome h1）重复了另一种栈 `'Songti SC', 'Noto Serif SC', Georgia, serif`，缺少 `STSong`/`Noto Serif CJK SC`/`SimSun` 等中文回退字体：在未安装 “Noto Serif SC”（macOS 默认没有，需自行安装）的机器上，中文标题会直接落到 `Georgia` 之后的通用 `serif`，渲染结果与设计 token 不一致；后续 250-visual-upgrade.css 也已改用 `var(--font-serif)`，两套字体栈长期并存会越改越乱。
- **[low/bug]** `60` **竖排书脊文字过长会被静默裁切**

`writing-mode: vertical-rl` + `flex: 0 0 68px` + `overflow: hidden` + `letter-spacing: 0.14em`，书脊只能容纳一条竖列，稍长的书名会被直接切掉且无法出现省略号（vertical-rl 下 `text-overflow: ellipsis` 不可靠）。用户看到的是“书名被截半”的效果。建议由组件侧限制书脊文本长度（如截断为 N 字并加 “…”），或降低 letter-spacing / 允许换列。
- **[low/bug]** `158` **`.welcome-grid` 固定 3 列且无窄窗口降级**

与相邻 `.book-grid` 使用 `repeat(auto-fill, minmax(...))` 不同，这里是硬编码 `repeat(3, 1fr)`，而全文件及后续覆盖（250-visual-upgrade.css:723 只改 gap/margin）都没有任何 `@media` 断点。Electron 窗口可缩放到较窄尺寸（如 <700px）时，三段中文说明（见 Library.tsx welcome-grid）会被压成极窄列，行高剧增、与 `margin-top: 62px` 的版式预期完全不符。建议用 `auto-fit + minmax` 自适应换行。

### `src/styles/070-dialogs.css`（10 条）

- **[medium/bug]** `13` 基础 `.modal` 只有固定 `width: 530px`，没有 `max-width`。而 `.modal-backdrop` 是 `inset: 0` 的 grid 居中容器且未开 `overflow`，一旦窗口宽度小于 ~530px（Electron 允许把窗口拖得很窄，或未来分屏/小尺寸窗口），弹窗两侧会被直接裁掉且无法滚动查看，确认/重命名等关键弹窗会丢失按钮。同文件内 `.stats-modal`、`.search-modal`、`.organize-modal` 都已用 `min()` / `max-width` 做了保护，这里属于遗漏。
- **[medium/bug]** `218` `--reader-accent` 只在 `040-reader.css` 的 `.reader-wrap` 上声明，并非 `:root` 变量。而 `.weekly-item` 实际渲染在 `WeeklyReviewsView`/`Skeleton`（与 `Reader` 是兄弟节点，见 `App.tsx` 的 `mainView` 分支），根本不在 `.reader-wrap` 子树内。该自定义属性未定义 → `border-color` 在 computed-value 阶段失效，退化为 `currentColor`（墨色），hover/展开态的高亮边框既不是强调色也偏重，视觉反馈与设计意图不符。建议改用全局 token。
- **[medium/bug]** `301` 同上：`--reader-accent-strong` 仅在 `.reader-wrap` 作用域内定义，而 `.stats-compare-delta` 位于 `StatsView`（`<main class="stats-view">`，非 reader 子树）。变量解析失败后 `color` 回退为继承色，环比“差值”与前后数值同色，完全失去强调语义。请改为 `--accent-dark`，或至少提供 fallback。
- **[medium/security]** `766` `outline: none` 的选择器特异度为 (0,1,1)，高于全局焦点样式 `:where(button, input, ...):focus-visible`（特异度 (0,1,0)，`:where()` 不贡献特异度），因此全局焦点环在这里被彻底覆盖。与 `.form-row input` 不同，本文件没有为搜索框补任何 `:focus` 样式，键盘用户在结果列表与输入框之间切换时看不到焦点位置（WCAG 2.4.7）。建议保留 `border-color`/`box-shadow` 形式的焦点态，例如复用 `--focus-ring`。
- **[low/maintainability]** `324` 连续三条 `!important`（margin / font-size / color）只是为了赢过 `.stats-view-head p { margin: 0; color: ...; font-size: 13px; }`（特异度 0,1,1 > 0,1,0）。这会永久阻断主题层/后续 `2xx-*.css` 对该徽标的覆盖，属于隐性的 cascade 债务。用更高特异度的选择器即可去掉 `!important`。
- **[low/style]** `428` `.modal` 的背景已经是 `var(--paper-2)`，而 `.confirm-option` / `.import-option` / `.stats-card` / `.stats-compare` / `.listen-voice-input` 等嵌套卡片同样使用 `--paper-2`，与父容器完全同色，只剩 1px `--line` 边框。在 `theme-plain`、sepia/深色主题下 `--paper`、`--paper-2`、`--line` 三者色差极小，这些“卡片/输入框”看起来像没有背景甚至与弹窗融为一体，层次信息（可选项、可编辑输入）传达不到用户。建议嵌套层用 `--white`/`--paper`，或统一 `color-mix(... transparent)` 提升/压暗一档。
- **[low/bug]** `488` `--mono` 在整个项目中未被定义（`010-foundation.css` 提供的是 `--font-mono: 'SFMono-Regular', Menlo, Consolas, monospace`），因此 `var(--mono, monospace)` 永远走 fallback，模型名/价格这类等宽对齐内容拿不到项目选定的 Menlo 栈，且不同平台字形宽度不一致会破坏 `.price-row` 三列对齐的观感。应引用正确 token。
- **[low/maintainability]** `923` 这里又硬编码了一份 `'SF Mono', Menlo, monospace`（注意 'SF Mono' 与 token 中的 'SFMono-Regular' 名称不一致，且新系统上 'SF Mono' 可能未安装），与上面的 `--font-mono` 形成两套等宽字体栈，后续统一改字体时容易漏改。建议收敛到 token。
- **[low/bug]** `1246` toast 是展示模型调用/AI provider 失败信息的地方，这类文本常包含长 URL 或无空格的英文错误串；`.toast` 只给了 `max-width: 620px`，没有换行策略，长串会溢出圆角容器边界（同文件对 `.field-hint`、`.modal-meta` 已用 `word-break: break-all`）。建议对文本节点补 `overflow-wrap: anywhere;`。
- **[low/maintainability]** `1276` 本文件定位是“对话框样式”，却在唯一的媒体查询里覆盖了 `.workspace` 与 `.reader` 这两个属于 `020-shell.css` / `040-reader.css` 的布局规则。由于 `070` 晚于 `020/040` 加载，它会在同级特异度下静默覆盖这两个文件的基础定义，而 `090-refinement.css`、`2xx-*.css` 再加载时又可能反向覆盖，形成只能靠文件名排序维持的脆弱依赖；同时弹窗自身（`repeat(4, ...)` 的 `.stats-grid`、`repeat(12/14, ...)` 的图表网格、`max-width: 620px` 的 toast）在窄窗口下没有任何响应式处理。建议把这两条规则移回 shell/reader 文件，并为对话框补一个窄宽度断点。

### `src/styles/080-notes-library.css`（3 条）

- **[medium/bug]** `112` 特异性冲突导致交互态视觉错乱：`.notes-audit button:hover:not(:disabled)` 的特异性为 (0,3,1)，高于 `.notes-audit button.is-active` 的 (0,2,1)，且 `:hover` 规则在前、`.is-active` 在后也无法生效（后者特异性更低）。结果是：鼠标悬停在“已选中”的审计筛选按钮上时，`border-color` 会被重置为 `--line-strong`，而 `background/color` 仍是 accent 值，出现“accent 背景 + 灰色边框”的半激活状态。对比同文件 `.tag-filter button:hover`（(0,2,1)）与 `.tag-filter button.is-active`（(0,2,1)）依靠书写顺序正确覆盖，这里的写法是不一致的。建议排除已激活项，或补齐激活态的 hover 规则。
- **[medium/bug]** `177` 卡片正文（摘要 / meta）缺少换行保护。这里的标题有 `text-overflow: ellipsis`，但 `.library-note-snippet`、`.library-note-meta` 允许换行却无法断行；本项目导入的 Readwise / Kindle / 网页剪藏内容经常包含长 URL 或无空格的英长串，会溢出按钮宽度。更关键的是 150-layout.css:202 已给 `.notes-library` 设置了 `overflow-x: hidden`，溢出的文字会被直接裁掉且无法横向滚动查看，表现为“内容静默丢失”。建议按 `.chapter-html a`（150-layout.css:181）的既有做法加上 `overflow-wrap`。
- **[low/maintainability]** `3` 本文件多条声明在加载顺序更晚的样式表里被重复覆盖（styles.css 按编号顺序 @import，080 早于 090/250/260）：`.notes-library` 的 padding 被 090-refinement.css:364 改为 `44px 48px 80px`；`.notes-filter-input/.notes-select` 的 padding 与 font-size 被 090:372 覆盖；`.tag-filter button` 被 090:377 覆盖；`.library-note` 的 padding 与 `.library-note-title/-date/-meta/-snippet/-tags`、`.notes-library-empty` 的 font-size 全部在 090:392-412 重新声明。这形成了“双份真相”，后续调整字号/间距时很容易只改一处而留下不一致（本文件的值实际是死代码）。建议把这些声明合并到本文件（或统一走 `--text-*` / `--space-*` 令牌），并删除 090 中的重复块。

### `src/styles/090-refinement.css`（8 条）

- **[medium/bug]** `3` 该焦点样式实际不生效：src/styles/250-visual-upgrade.css:9 用了**完全相同的选择器**并声明 `outline: none; box-shadow: var(--focus-ring)`，由于 090 在 250 之前加载（见 src/styles.css 的 @import 顺序），同特异性后者胜出，这里的 outline 被彻底取消。另外 `:where()` 把整条规则的特异性降到 (0,1,0)，后续任何 `.xxx:focus { outline: none }`（如 250-visual-upgrade.css:798 的 `.form-row textarea:focus`）都会压掉键盘焦点指示，属于可访问性隐患。建议：删除本块，把焦点环统一收敛到最终样式层（250/270），或改用不含 `:where()` 的写法以提升特异性，避免出现 outline 与 box-shadow 两套互相抵消的焦点方案。
- **[medium/bug]** `40` 这条 workspace 栅格已被后续样式完全覆盖，且与现行布局结构不兼容：250-visual-upgrade.css:234 重写为 `232px minmax(0,1fr) 500px`，260-late-polish.css:305 又改成**四轨** `232px minmax(0,1fr) 6px var(--side-width,500px)`（多了 `.side-resizer` 拖拽列）。也就是说本文件的三轨声明（含下方 1200px 断点）是死代码，一旦后续文件被删除/调整，这里的三轨布局会让拖拽把手挤掉笔记列的一格宽度，导致列错位。建议移除或同步为四轨结构，并只保留一份权威定义。
- **[medium/maintainability]** `114` `.markdown` 是全局共享类（src/components/Markdown.tsx:116 渲染），并非笔记面板专属：CodeReviewDialog.tsx:77 等处也复用它。把 13.5px/1.8 写在“notes panel”区块里会泄漏到所有 Markdown 消费方（代码审查、分享预览、排版稿等），且 250-visual-upgrade.css:466 已重新定义 `.markdown`，本条实际失效。建议按作用域限定（如 `.notes-panel .markdown`）并合并到唯一的字号定义处。
- **[medium/maintainability]** `432` 这里硬编码了字体栈，问题有三点：1) 项目已有 token `--font-serif`（010-foundation.css:28 = 'Songti SC','STSong','Noto Serif CJK SC','SimSun',Georgia,serif），直接写死会绕过主题/跨平台回退，且 `'Noto Serif SC'` 与 token 中的 `'Noto Serif CJK SC'` 是两个不同的 family 名，在只装了 Noto Serif CJK 的机器上匹配不到；2) 与文件顶部“组件只引用变量”的约定（250 注释）冲突；3) `.notes-head h2`、`.modal-head h2` 已被 250-visual-upgrade.css:422/815 用 `var(--font-serif)` 重写，本条只对 `.format-head h2` 生效，行为不一致。
- **[medium/bug]** `452` 这段按笔记类型给左边界上色的规则完全失效：250-visual-upgrade.css:841 使用 **shorthand** `border-left: 1px solid var(--line)`，会同时把 width 重置为 1px、color 重置为 var(--line)；随后 845-853 又把所有 `kind-*`（含 condensed/point/summary/claim/question/highlight/thought）的 `border-left-color` 统一为 `var(--line)`。结果就是这里的 3px 彩色类型标识条不会渲染，读者再也看不出笔记类型差异。请确认这是有意取消（那本文件应删除该段，避免误导），还是回归缺陷（则需在 250 之后重新声明，并改用非 shorthand 或提高特异性）。
- **[medium/maintainability]** `486` 注释所说的“保护 organize 弹窗宽度”并未实现：`.organize-modal`（本文件与 070-dialogs.css:856 数值完全重复，是冗余副本）与 `.modal` 同属 (0,1,0) 特异性，这里只是靠“写在本文件 `.modal` 之后”侥幸生效；而 270-deep-components.css:50 的 `.modal { max-width: calc(100vw - 32px) }` 加载更晚，会覆盖本条的 `max-width: calc(100vw - 60px)`。也就是说这两条宽度约束现在都由 270 决定，本文件这段属于死代码。建议删除重复定义，并在最终样式层用 `.modal.organize-modal` 这种更高特异性的选择器表达例外。
- **[low/maintainability]** `80` 这组「吸顶头部」数值依赖 `.notes-panel` 的上内边距与 `.notes-head` 的 `top` 严格相等（20px / -20px），但 250-visual-upgrade.css:414-419 已把它们整体改写为 22px / -22px，本文件的两条规则均为死代码。由于这类配对数值分散在两个样式文件里，后续再调 padding 时极易出现只改一处导致吸顶时头部被裁切的问题。建议把 panel padding 与 sticky offset 用同一个变量表达（如 `--notes-pad-top`），并只在一处定义。
- **[low/maintainability]** `293` 搜索面板相关规则整体被 210-settings-plan.css 覆盖：210:568 重写 `.search-filter.is-active`、210:573 将 `.search-filter span` 设为 `opacity: 1`（本文件 0.72 的计数淡化效果消失）、210:640 把 `.search-result` 圆角改为 10px。也就是说本文件这一整段搜索样式基本是死代码，只会误导后续维护者以为改动生效。建议清理重复段，或把搜索样式统一到 210 一处。

### `src/styles/100-qa-echoes.css`（10 条）

- **[medium/bug]** `3` 两个面板共用“内部滚动由子元素承担”的模型：`.qa-panel` 有 `.qa-messages { overflow-y: auto }`，但费曼面板没有任何滚动容器（`.feynman-input` min-height 150 + 评分条 + 反馈 + covered/missing 列表 + 底部按钮很容易超过面板高度）。在固定高度的工作区第三列里，`min-height: 0` 会让内容被压缩或由外层裁剪，结果是自评结果与 `.feynman-result-actions`（保存/重测按钮）不可见、不可点，用户已输入的自评文本面临丢失风险。同时 `.feynman-input { resize: vertical }` 在无滚动容器的 flex 列中也会被回弹（flex-shrink 默认 1），用户手动拉高的行为实际不生效。
- **[medium/maintainability]** `20` 硬编码衬线字体栈与本文件/其他面板共 4 处重复（`.echo-head h2`、`.echo-current h3`、`.feynman-score strong`），而 010-foundation.css 已提供 token `--font-serif: 'Songti SC', 'STSong', 'Noto Serif CJK SC', 'SimSun', Georgia, serif`。这里的 `'Noto Serif SC'` 与 token 的 `'Noto Serif CJK SC'` 并非同一字体名，Linux/Windows 上会直接落到 Georgia（无 CJK 字形），标题字形与其他面板不一致；同时主题字体调整时无法统一生效。建议全部改用 `var(--font-serif)`。
- **[medium/bug]** `116` 问答气泡缺少 `overflow-wrap`，长串不可断字符（AI 回答里的 URL、代码标识符、无空格书名/链接）会撑破气泡宽度并在 `.qa-messages`（只设 `overflow-y: auto`）里产生横向滚动，破坏 94% max-width 的排版意图。150-layout.css 已明确“宽内容应换行而不是出现横向滚动条”的处理原则（`.markdown pre/table/td` 有 `overflow-wrap: anywhere`），但纯文本段落不在覆盖范围内。由于 `overflow-wrap` 可继承，在气泡上加一次即可覆盖内部 `.markdown` 全部内容。
- **[medium/bug]** `153` 引用条目（`.qa-citation`）通常显示书名/章节/本地来源路径，这些内容在本项目中经常是很长的连续字符串（EPUB/PDF 文件路径、无空格中文长标题），当前没有 `overflow-wrap`，会与右侧 `.qa-verify` 徽标一起溢出卡片边框。建议加换行或改用 `min-width: 0` + 省略号策略。
- **[medium/bug]** `462` 固定双列且无任何断点：electron/ 中未搜到 `minWidth` 约束，窗口可被拖到很窄，此时 `width: min(1000px, 94vw)` 的模态里每列不足 300px，而 `.echo-current h3` 是 20px 衬线标题、`.echo-card-body` 还要做 3 行截断，可读性明显退化。项目其他样式表（如 090-refinement.css:414）已有 `@media` 断点约定，建议此处补窄屏单列回退。
- **[medium/bug]** `527` 跨书链接卡片标题没有限制溢出：`.echo-card-source` 有省略号处理，但标题为 `display: block` 且无换行/省略策略，遇到无空格长标题时会横向溢出 `.echo-side` 容器（该容器只有 `overflow-y: auto`）。建议 `overflow-wrap: anywhere`（或两行截断，与 `.echo-card-body` 的 line-clamp 保持一致风格）。
- **[low/bug]** `65` 滚动容器缺少项目里已有的两项防护：`overscroll-behavior: contain`（见 150-layout.css:283/403、220-code-verify.css:110）和 `scrollbar-gutter: stable`（见 150-layout.css:294、270-deep-components.css:52/101/125）。此处右侧 padding 仅 2px，会话从“空态”变为“有消息”时才出现 12px 滚动条，气泡宽度会突变抖动；滚到列表末尾还会链式带动外层工作区滚动。`.echo-current` / `.echo-side` 同样问题。
- **[low/maintainability]** `175` 用 `!important` 压制全局 `p` 的 margin 说明选择器特异性不足；一旦组件需要按状态调整间距（如错误态收紧行距）就会被这条规则永久锁死。建议提高特异性代替 `!important`。
- **[low/other]** `211` 两处输入框（`.qa-input-row textarea`、`.feynman-input`）都用 `outline: none` 抹掉默认焦点环，只靠 `--line-strong` → `--accent` 的 1px 边框变色提示焦点，键盘用户在 11–13px 密排界面里很难定位焦点；而同一文件的 `.reader-more-menu button:focus-visible` 用的是自定义 outline，焦点样式不统一。建议复用 010-foundation.css 的 `--focus-ring` token。
- **[low/maintainability]** `360` 阴影、时长与缓动全部硬编码，绕过了 010-foundation.css 的 `--shadow-md` / `--shadow-lg` / `--dur-fast` / `--ease-out` token（`.echo-modal` 的 `rgba(30, 26, 20, 0.3)` 同样如此）。基准色值 `30,26,20` 是按纸色主题手写的，换主题（theme-plain 纯白 / theme-folio 墨蓝）时阴影色不会跟随，且后续统一动效节奏需要逐处修改。建议改为 token 引用。

### `src/styles/110-listen.css`（8 条）

- **[medium/bug]** `13` `.listen-panel` 只有 `max-height: 84vh` + 纵向 flex，却没有自身的溢出保护：面板里除 `.listen-body` 外的 `.listen-head`、`.listen-engine-bar`、`.listen-engine-setup`、`inline-notice/inline-error`、`.listen-foot` 都是 flex item，纵向容器下 `min-height:auto` 会解析为 min-content 高度，因此它们不会被压缩（`.listen-body` 最多吃掉 `flex:1` 并收缩到 0）。当窗口高度较矮、或 `listen-engine-hint/listen-engine-compare/listen-engine-setup` 的提示文案换行较多时，这些固定块的高度之和就会超过 84vh，内容会溢出圆角背景之外且无法滚动（被裁掉的正是配置提示/错误信息这类关键文案）。建议给面板加 `overflow: auto`（或 `overflow-y: auto`）兜底，并把 `min-height: 0` 一并声明，避免依赖 `.listen-body` 收缩。
- **[medium/bug]** `23` `z-index: 70` 让常驻的迷你播放条压在多个模态层之上：`070-dialogs.css:6` 的遮罩是 50、同文件 1251 行是 60、`170-tasks-data.css:7` 是 55，而 140/180/210/230 等模态则是 80/200/210/220/230。结果是：朗读最小化后打开对话框类面板时，这条宽达 `min(620px, 100vw-36px)` 的固定条会盖住对话框左下角内容（常见为底部操作按钮），同时它自己又会被 80+ 的模态遮住——同一层级里出现两套互相矛盾的遮挡关系。建议统一整理 z-index 刻度（例如常驻播放条给 45，模态遮罩 ≥50，顶层面板 80+），或明确 `listen-mini` 与 `listen-backdrop` 不应共用 70。
- **[medium/maintainability]** `112` 这里的 `.listen-speed` 是按原生 `<select>` 写的（border/background/padding/font-size），但 `ListenPanel.tsx` 第 572、602 行已把它加在自定义 `Select`（根节点带 `.ui-select`）上；`150-layout.css:585-593` 专门写了 “Legacy select wrappers now host the custom control.” 把 `padding/border/background` 重置为 0/none。也就是说这段规则现在基本是死代码，只是靠 110 → 150 的加载顺序才被抵消，一旦有人调整引入顺序或删掉那条重置，就会出现“外层边框 + trigger 边框”的双层边框；而 `border-radius`、`color`、`font-size` 并未被重置，仍会作用在 wrapper 上。建议删掉这段，把视觉样式统一收敛到 `.ui-select.listen-speed .ui-select-trigger`。
- **[medium/maintainability]** `269` 文件末尾这条 `.feynman-panel` 与 listen/朗读功能无关（费曼面板由 `FeynmanPanel.tsx` 使用），基础布局 `.qa-panel, .feynman-panel` 定义在 `100-qa-echoes.css:4`，此处以“后加载文件补一条溢出”的方式跨文件打补丁：既依赖样式表引入顺序，也让 `.qa-panel` 与 `.feynman-panel` 行为不一致——`.qa-panel` 没有同样的 `overflow-y`，内容变长时会被裁剪而不是滚动。建议把这条规则移回 `100-qa-echoes.css`，并确认 Q&A 面板是否同样需要滚动容器。
- **[low/bug]** `95` 书名/章节标题被硬编码 `max-width: 280px` 截断：`.listen-head` 是 `justify-content: space-between`，右侧 `.listen-controls` 又是 `flex: none`，在 780px 面板里标题实际可用宽度远大于 280px，长章节名会被无谓地省略号截掉（用户无法看到完整标题，也没有 title 提示）。建议改为让标题区 `min-width: 0; flex: 1` 自适应剩余宽度，由 ellipsis 按真实可用宽度截断。
- **[low/other]** `165` `10.5px` + `var(--muted)` 的低对比文本再叠加 `opacity: 0.82`，实际前景/背景对比度会进一步下降，朗读引擎对比提示属于需要被读到的信息，小字号下很容易看不清（也不利于无障碍对比度要求）。建议去掉透明度，直接复用/新增一个浅色颜色变量来表达层级。
- **[low/bug]** `199` `.listen-body` 是模态内的滚动容器，但缺少 `overscroll-behavior: contain`：当句子列表滚到顶/底后继续滚动，滚轮会“链式传递”到底层的阅读页（`.listen-backdrop` 之下），导致朗读面板保持不动而正文背景被滚走。项目在其他滚动容器上已有此约定（`150-layout.css:283/403`），建议保持一致。
- **[low/performance]** `217` `190-map-flow.css:516` 之后会给 `.listen-sentence` 追加 `content-visibility: auto; contain-intrinsic-size: auto 48px`。但按这里的 `font-size: 15px` + `line-height: 1.9` + 上下 `padding: 6px` 计算，单句约 40px，而两到三句换行时为 70–100px；用 48px 作为占位高度会让 `.listen-body` 的滚动条高度/位置随句子进入视口而反复跳变，自动跟随当前句（`currentRef` scrollIntoView）时也更容易定位偏移。建议按典型句长重新估一个占位高度，或干脆不对可聚焦的朗读按钮启用 content-visibility（章节朗读列表长度有限，收益很小）。

### `src/styles/120-knowledge-map.css`（10 条）

- **[medium/maintainability]** `104` 地图已迁移到 React Flow（190-map-flow.css 负责 `.react-flow__edge/.react-flow__pane` 等），本文件这批遗留选择器在渲染层已无任何对应 DOM：`.map-svg`（组件中不存在该类，拖拽态也改由 `.react-flow__pane.dragging` 表达）、`.map-note-label`、`.map-cluster` / `.map-cluster.is-focused`（全仓无引用）。保留约 40 行死样式，除了维护噪音外还带来风险：`.map-edge { pointer-events: none }`、`.map-node circle` 等仍会命中 React Flow 的 edge 包裹层与热区圆，只靠 190 文件的高特异性规则与 !important 兜底，一旦加载顺序或特异性变化就会出现连线不可点、热区被填色等回归。建议把已失效的自定义 SVG 样式整体删除，图相关样式集中到 190-map-flow.css。
- **[medium/maintainability]** `151` `.map-node circle` 选择器过宽：节点渲染时同一个 `<svg>` 里既有 `.map-node-dot` 也有用于放大点击热区的 `.map-hit`（见 KnowledgeMap.tsx 第 133-135 行），因此这里的 fill/stroke/stroke-width 会一并作用到热区圆上。这正是下面需要写 `.map-hit { … !important }` 来打补丁的根因，属于用 !important 掩盖选择器设计问题，后续任何热区/描边调整都会陷入特异性战争。建议直接把作用域收窄到点元素，让 !important 补丁可以删除。
- **[medium/maintainability]** `294` `.map-legend .legend-cross` 在此被定义了两次：本次是 12×2 的“线段”样式（对应跨书连线），文件后面（concept-map 区块）又用 8×8 圆点覆盖它。由于组件里 `legend-cross` 现在表示“跨书概念”节点（KnowledgeMap.tsx 第 925 行），前面的线段写法已成死规则，且同一类名承载两种语义，很容易在下次调整图例时被误改。建议语义分离：连线图例用 `legend-cross-edge`，概念节点用 `legend-cross`，只保留一处定义。
- **[medium/other]** `343` 重命名按钮默认 `opacity: 0`，仅在 `.chapter-row:hover`、`.chapter-row.active`、`.part-row:hover` 时显现，缺少键盘态与容器 `:focus-within` 分支。全局 `button { cursor: pointer }` 与 `:focus-visible` 轮廓规则（010-foundation.css / 090-refinement.css）在这里都被 `opacity: 0` 吞掉——轮廓随元素一起不可见，键盘用户 Tab 到该按钮时看不到任何控件，也容易造成“焦点凭空消失”。触屏设备同样无法触发 hover 揭示。
- **[medium/maintainability]** `515` `.map-usage` 在本文件中被写了三次（此处 + 文件末尾 `margin-left:4px;padding-left:0;border-left:0`）。最后一次声明把本区块的 `padding-left`/`border-left` 完全抵消，也就是说这里的分隔竖线样式实际从未生效，属于无效代码；同时三处分散使字号/颜色来源不可读。建议合并为一条规则。
- **[medium/maintainability]** `521` 同一个 `.map-node .map-hit` 规则在本文件中被重复声明两次（另一处在本区块之前），第二次靠 `!important` 覆盖第一次与 `.map-node circle` 的通配描边。重复规则 + !important 使样式来源难以判断，且 190-map-flow.css 里还有针对节点的第三套描边规则，实际生效结果依赖加载顺序。建议只保留一处，并按上一条评论把 `.map-node circle` 收窄为 `.map-node .map-node-dot` 后去掉 `!important`。
- **[low/other]** `38` 这里显式 `outline: none`，而 `.map-search:focus` 仅改变 border 颜色。由于全局焦点样式使用 `:where(...)`（特异性为 0），会被本规则覆盖，输入框键盘焦点仅剩 1px 边框变色，在浅色主题下对比度不足，不满足 WCAG 2.4.7 可聚焦可见要求。
- **[low/bug]** `183` 淡出过渡声明在子元素 `.map-node circle` 上，但 `is-dim` 的 `opacity` 施加在 `.map-node` 包裹层（div），该层没有任何 transition。结果是节点变暗/恢复是瞬间跳变，与连线（190 中 `.map-edge` 包裹层已声明 `transition: opacity`）行为不一致，说明当初的过渡意图没有落地。
- **[low/maintainability]** `186` `is-hovered` 类在 KnowledgeMap.tsx 的节点 className 拼装中已不存在（只有 is-cross/is-dim/is-match/is-neighbour/is-selected），悬停与焦点描边已改由 190-map-flow.css 的 `.map-node:hover .map-node-dot` 与 `.react-flow__node:focus-visible …` 承担。这里的规则不会命中，但 `.map-node:focus-visible circle` 还保留了 `circle` 通配（同样会命中 `.map-hit`），属于遗留死代码，建议清理以免误导。
- **[low/bug]** `306` `.map-empty` 用 `position:absolute; inset:0` 铺满 `.map-stage`，但没有声明 z-index/pointer-events。React Flow 容器是 `position:absolute; inset:0; z-index:1`（190-map-flow.css 第 3-8 行），会绘制在这段空态文案之上，文案被画布背景点阵覆盖、且无法选中/复制；同时这个铺满的 `<p>` 会拦截指针事件，影响其下 pan/zoom 区域。同文件其他浮层（tooltip/legend/detail）都显式给了 z-index，此处遗漏。

### `src/styles/130-ai-lab.css`（7 条）

- **[medium/maintainability]** `119` 死选择器：本文件为原生 `<select>` 写的样式实际全部不生效。项目已统一改用自定义 `Select` 组件，其 DOM 是 `<div class="ui-select"><button class="ui-select-trigger">`（src/components/Select.tsx:152-156），全仓库没有任何原生 `<select>` 标签（已 grep 确认）。因此这里的 `select` 以及下方 `.lab-inline-source select`（137 行）、`.lab-pdf-form select`（609 行）、`.lab-history select`（683 行）、`.compose-options select`（899 行）都匹配不到元素；下拉框真正的 padding/border/background 来自 150-layout.css:332-348 与 623-635。这会让后续维护者误以为 Lab 的下拉样式在本文件里，改动不生效又找不到原因。建议删除这些 `select` 选择器，或改为 `.ui-select`/`.ui-select-trigger` 组合选择器并集中到一处。
- **[medium/bug]** `140` 硬编码 40px 标签列会在英文界面破版。`章节` / `书` 在 en.json 里被翻译成 `chapters` / `book`（src/lib/locales/en.json:702），10.5px 下 “chapters” 宽度约 45-50px，超过固定的 40px 轨道后标签会折行或挤压第二列，导致两个 inline source 行的输入框左边不再对齐。建议用内容自适应轨道，避免依赖中文字数。
- **[medium/bug]** `221` AI 输出缺少长 token 换行保护。`.lab-chat-bubble`、`.lab-markdown .markdown`、`.compose-preview .markdown` 渲染的是模型返回的 Markdown，常含长 URL、连续英数字/ID、代码片段；而全局 `.markdown`（050-notes-panel.css:196、250-visual-upgrade.css:466）并没有 `overflow-wrap`，只有 `.note-group .markdown`（260-late-polish.css:66）单独加了。由于 `.lab-main` 只声明了 `overflow-y: auto`，按规范 `overflow-x` 会从 visible 变成 auto，超长不可断词会撑出横向滚动条或裁掉内容；`.lab-chat-bubble { max-width: 84% }` 也无法真正约束。建议在这里以及 `.lab-chat-bubble`、`.compose-preview .markdown` 统一补 `overflow-wrap: anywhere`。
- **[medium/maintainability]** `876` `.compose-history` 加在 `Select` 组件的外层 `<div class="ui-select compose-history">` 上（src/components/BookCompose.tsx:870），而不是原生 select。给 wrapper 设 `padding/border/background` 会与 `.ui-select-trigger` 自带的边框叠成双层框；更关键的是 150-layout.css:586-592 已用更高优先级选择器 `.ui-select.compose-history { padding: 0; border: 0; background: transparent }` 把这段声明整体抵消，真正的视觉样式在 `.ui-select.compose-history .ui-select-trigger`（150-layout.css:619）。结果是这块规则现在完全是死代码，却仍然写着 border/background，非常容易误导后续改动。
- **[low/bug]** `28` Lab 区域缺少窄视口回退。本文件只给 compose 写了 `@media (max-width: 980px)`，而 `.lab-layout` 固定 `230px + minmax(0,1fr)`，叠加 `.lab-view` 左右 36px 内边距与 `.lab-main` 的 26px 内边距，窗口收窄到 980px 以下时主内容区不足 ~600px，`lab-tool-head`（标题+分组胶囊两端对齐）与 `lab-run-row` 会明显挤压。150-layout.css:261 的 `is-rail-collapsed` 只覆盖手动折叠场景，不会随窗口尺寸自动生效。建议补一条窄屏 media query（自动折叠 rail / 收窄 padding）。
- **[low/bug]** `158` 书名 chip 没有溢出保护。`lab.book-chips` 渲染的是导入书籍标题（EPUB/网页/微信读书来源），标题可能极长且含不可断字符串；在 `flex-wrap` 容器里单个超长 chip 会撑破 `.lab-sources` / `.lab-main`，出现横向溢出与截断错位。建议限制最大宽度并允许断词。
- **[low/maintainability]** `626` 无效声明：`.lab-panes` 既不是 flex 也不是 grid 容器（默认 block，作为 `.lab-main` 的普通块级子元素），`min-height: 0` 在这里不会抑制任何溢出——真正负责滚动的是 `.lab-main`。保留它容易让人误以为 panes 具备收缩/滚动语义，后续若把 `.lab-panes` 改成 flex 时又会踩到隐式行为差异。建议删除，或显式写明它只是占位。

### `src/styles/140-compose-share.css`（9 条）

- **[medium/bug]** `155` 夜间主题（260-late-polish.css:519）下 `--white: #1d2126` 比分段容器 `--paper-3: #23272d` 更暗，而这里写死的暖黑阴影 `rgba(43, 39, 32, 0.08)` 在深色底上几乎不可见：选中态会变成“比轨道更深的凹陷”，与未选中项的区分度极低，比例/尺寸这类关键单选状态在深色主题下难以辨认。建议改用主题令牌表达选中态（例如深色下用 `--accent-soft` 背景或 `border-color`/`color` 强化），阴影统一走 `var(--shadow-sm)` 一类变量，而不是写死 rgba。
- **[medium/bug]** `184` 全局焦点样式在 250-visual-upgrade.css:9 是用零特异度选择器实现的（`:where(button, input, …):focus-visible { outline: none; box-shadow: var(--focus-ring); }`）。本文件里凡是自带 `box-shadow` 的“选中态”规则（下面的 `.share-segmented button.active`、`.content-row.is-active`，特异度更高）都会把这条焦点环覆盖掉，导致键盘聚焦到“当前已选中的分段按钮 / 已选列表行”时完全看不到焦点框；而输入框这里又显式写了 `outline: none`，只剩 1px 边框变色，夜间主题（`--accent: #8fb4d8` vs `--white: #1d2126`）下对比不足。建议显式补 `:focus-visible` 复合阴影，例如：
```css
.share-segmented button.active:focus-visible,
.content-row.is-active:focus-visible {
  box-shadow: var(--focus-ring), 0 2px 8px rgba(43, 39, 32, 0.08);
}
```
- **[medium/bug]** `355` `ContentView.tsx` 中 `.content-pager` 是 `.content-list`（`display: grid; max-height: 68vh; overflow-y: auto`）的网格子项。网格项的 sticky 包含块是它自身的 grid area，而该行轨道高度等于分页器高度，没有可吸附的剩余空间，因此 `position: sticky; bottom: 0` 实际不会生效——翻页按钮仍会随列表滚出可视区，用户必须先把列表滚到最底才能翻页，与“常驻可见”的意图相悖。建议把分页器移到滚动容器之外（作为 `.content-list` 的兄弟节点），或将条目再包一层使分页器成为 flex/block 容器的直接子元素后再保留 sticky。
- **[medium/bug]** `564` `version-diff-modal` 只有 `width: min(980px, 96vw)` 且 `overflow: hidden`，本文件对 share/content 都写了窄屏 media query，唯独 diff 与 reading-summary 弹窗没有。这里给 select 写死 `min-width: 300px`，在窄窗口（Electron 用户拖窄侧栏/小屏）下会撑破 `.version-diff-controls` 并被弹窗 `overflow: hidden` 裁切，用户无法切换要对比的版本。建议改为 `min-width: min(300px, 100%)`，或补一条 `@media (max-width: 640px) { .version-diff-controls .ui-select { min-width: 0; width: 100%; } }`。
- **[low/maintainability]** `14` 这段径向渐变背景与写死的阴影会被更晚加载的 250-visual-upgrade.css:966 同名选择器整体覆盖（`background: var(--paper-2); box-shadow: var(--shadow-lg); padding: 26px 30px 28px;`），`.share-preview-pane` 的 `background`/`border-radius` 同样被 250:973 覆盖，因此这里的渐变、`rgba(30, 26, 20, 0.32)` 阴影和重复的 padding 实际从不生效。按 250 文件顶部“尺度集中在顶部令牌，组件只引用变量”的约定，建议删掉这些死声明（或把渐变效果迁移到 250 层、阴影换成 `var(--shadow-lg)`），避免同一组件样式分散两处、后续修改者误以为改这里有效。
- **[low/style]** `213` 该提示是中文文案，中文本身可逐字自然换行，`word-break: break-all` 的副作用是会强行截断其中的英文单词、内容 ID 等，读起来破碎；这里的真实需求只是防止长 URL/ID 撑破容器。建议与 150-layout.css 中 `.markdown` 的处理保持一致，改用 `overflow-wrap: anywhere;`。
- **[low/maintainability]** `252` 本文件以及 150-layout.css:103、250-visual-upgrade.css:973 中的 `.share-preview-pane` 从未设置过 `position: sticky/absolute`，所以窄屏下的 `position: static` 是空操作。如果原意是“移动端取消吸顶”，需要先有桌面端 `position: sticky; top: …`；否则请删除这条声明，以免让后来者误以为存在吸顶逻辑。
- **[low/other]** `288` `is-deck` 在已经 `overflow-y: auto` 的 `.share-preview-pane` 内又开了第二层滚动区，且高度用固定的 `58vh`，而外层弹窗是 `max-height: 92vh`、pane 是 `max-height: 100%`。窗口较矮时会出现双层滚动条，滚轮手势在两层之间跳（内层到底才滚外层），用户也很难意识到后面还有更多页卡片。建议 deck 场景由外层 pane 统一滚动（`overflow: visible; max-height: none`），或至少让高度跟随父容器（`max-height: 100%`）。
- **[low/style]** `611` 删除行的底色用的是 `--danger`，但同一状态的符号色（`.diff-line.is-remove .diff-sign`）和统计色（`.version-diff-stats .is-remove`）用的是 `--accent`。`--accent` 是品牌强调色（夜间主题下为 `#8fb4d8`，偏蓝），同时又用于收藏星号/选中态，于是深色主题会出现“红底 + 蓝色减号”的语义冲突，用户容易把删除统计误读为强调信息。建议 diff 的删除态统一使用 `--danger`。

### `src/styles/150-layout.css`（6 条）

- **[high/bug]** `309` **容器查询分支缺少滚动补偿，正文会被裁切且无法滚动（功能性缺陷）**

对照本文件 `@media (max-width: 980px)` 分支（约 209 行起）：它同时做了三件事——`.content-view { overflow-y: auto }`、`.content-layout { display: block; flex: none; min-height: 0 }`、`.content-detail { max-height: none; overflow: visible }`。

而这个 `@container (max-width: 860px)` 分支只做了后两件的一半：`display: block` 之后既没把 `flex` 重置为 `none`（基础规则 `.content-layout { flex: 1; min-height: 0 }` 仍然生效），也没有给 `.content-view` 加 `overflow-y: auto`（基础规则是 `overflow: hidden`）。

结果：当视口宽度 > 980px 但 `.content-view` 容器宽度 ≤ 860px 时（例如窗口 1024px 且左侧笔记/书架侧栏展开），走的是本分支：`.content-detail` 变成 `overflow: visible` 且高度不受限，超出的正文会溢出到 `.content-layout` 之外，再被 `.content-view { overflow: hidden }` 直接裁掉，且没有任何滚动条，用户无法读到正文后半部分——这属于内容不可达，不是样式瑕疵。

建议与媒体查询分支保持同一组补偿声明。
- **[medium/bug]** `3` **`overflow-x: hidden` 会把同轴的 `overflow-y: visible` 计算为 `auto`，凭空制造 4 层嵌套滚动容器**

按 CSS Overflow 规范，一个轴为 `hidden`、另一个轴为 `visible` 时，`visible` 会被强制计算为 `auto`。这里对 `html / body / #root / .app` 同时声明 `overflow-x: hidden`，而这四个元素中 `.app` 在 010-foundation.css 里是 `height: 100%` 的 flex 容器，于是它们全部变成垂直滚动容器：

1. 与紧随其后的 `.topbar { overflow: visible; /* 更多菜单要向下展开 */ }` 意图冲突：向下展开的下拉菜单会成为 `.app`/`#root` 的可滚动溢出内容，触发一根多余的纵向滚动条（配合 010 的 `::-webkit-scrollbar { width: 12px }` 还会造成 12px 布局抖动），而不是干净地覆盖在正文之上；菜单贴右侧时其横向溢出仍会被 `overflow-x: hidden` 直接裁掉。
2. 多层 `overflow-y: auto` 会让 `position: sticky`/滚动位置、`scrollTop` 归零逻辑落在非预期的容器上，也削弱了滚动性能。

目标是「禁止横向滚动」时，现代 Chromium/Electron 更合适的写法是 `overflow-x: clip`：它不会把另一轴改写为 `auto`，也不会创建滚动容器。
- **[medium/bug]** `300` **`container-type: inline-size` 的副作用需要评估：布局包含块 + 层叠上下文 + 内在宽度归零**

`container-type: inline-size` 隐含 `contain: layout style inline-size`，带来三个容易被忽略的后果：

1. `.content-view` 成为绝对/固定定位后代的包含块。本文件同时给它加了 `overflow: hidden`，因此任何**未走 portal**、直接渲染在内容视图内的 `position: fixed/absolute` 浮层（工具提示、行内菜单等）都会被相对 `.content-view` 定位并被裁切。目前 `.ui-select-popover` 因 `createPortal` 到 body 而侥幸避开，但这个约束对后续新增浮层是隐式陷阱。
2. 包含块化会创建层叠上下文，`.content-view` 内部的高 `z-index` 元素（如 300）不再能与外部兄弟节点（如 `.confirm-backdrop` 220、topbar 浮层）按全局顺序竞争，可能出现浮层被遮挡。
3. inline-size 包含使 `.content-view` 的内在（min-content）宽度归零。若它被放进按内容撑开的 flex/grid 轨道中，会塌缩为 0 宽。

建议在此处补一行注释说明「内容视图内的浮层必须 portal 到 body」，并确认 compose/lab 视图为什么用 JS 的 `is-chapters-collapsed`/`is-rail-collapsed` 类而此处用容器查询——两种机制并存会让响应式行为难以预测。
- **[medium/other]** `349` **自定义控件的键盘焦点不可见，且与 `.ui-checkbox` 的处理不一致**

`.ui-select-trigger` 定义了 `:hover`、`[aria-expanded='true']`、`:disabled`，但没有任何 `:focus-visible` 样式；同时 `.ui-select-option:focus-visible` 与 `:hover` 共用一条规则并显式 `outline: none`，焦点反馈只剩 `background: var(--paper-3)` 这一处背景变化。对一个 `--paper-2/--paper-3` 低对比配色的纸面主题来说，仅靠背景变化很难满足 WCAG 2.4.7（焦点可见），键盘用户在下拉列表里几乎无法定位当前项。

同文件的 `.ui-checkbox:focus-visible` 已经给出了 `outline: 2px solid color-mix(...)` 的正确范式，这里应保持一致。
- **[low/maintainability]** `250` **重复的断点块与重复的堆叠尺寸声明，易发生规则漂移**

本文件中 `@media (max-width: 980px)` 出现了两次（约 209 行与此处），第二段只放了两条 `display: none`；同时 `max-height: 38vh / margin-bottom: 14px`（列表）与 `40vh / 18px`（章节）这类堆叠尺寸在媒体查询块和后文的 `@container` 块里各写一遍，compose 侧的容器查询版本则完全缺失（后文只处理了 `.content-*`）。

这种「同一断点拆成多块 + 同一数值两处硬编码」的写法已经造成了一处实际缺陷（见 `@container` 分支漏掉 `.content-view { overflow-y: auto }`）。建议把两处 `@media (max-width: 980px)` 合并为单块，并将堆叠尺寸抽成变量（如 `--stack-list-max-h`）供媒体查询与容器查询共用。
- **[low/maintainability]** `615` **同特异度规则的层叠冲突，固定宽度会静默失效**

`.ui-select.compose-history`（0,2,0）声明的 `width: 220px / max-width: 220px`，与本文件后面 `.form-row .ui-select, .lab-inline-source .ui-select, .lab-pdf-form .ui-select { width: 100%; min-width: 180px }`（同为 0,2,0）发生冲突：媒体查询和先后顺序决定胜负，后者写在后面会直接覆盖 `width: 220px`。同理 `.ui-select.filter-select { min-width: 132px }` 也会被 `.form-row .ui-select { min-width: 180px }` 覆盖，而 `max-width: 190px` 仍生效，最终可宽度区间被压成 180–190px。

此外 `min-width: 180px` 是一个刚性下限：在本文件所主张的窄屏堆叠布局（≤980px 时 `.content-toolbar` 变为纵向流式）下，多个 180px 下限的控件很容易再次撑出横向溢出，恰好违背该文件「no horizontal page scrolling」的目标。

建议用更明确的类名（如 `.ui-select.is-form-wide`）而非依赖祖先选择器 + 书写顺序来覆盖，并考虑把 `min-width` 改为 `min-width: min(180px, 100%)`。

### `src/styles/160-relation-graph.css`（10 条）

- **[medium/bug]** `228` **窄窗口下全屏布局拿不到响应式规则**：本媒体查询特异度只有 (0,1,0)，而后面 `.relation-view.is-fullscreen .relation-body { grid-template-columns: minmax(0, 1fr) 290px }` 是 (0,3,0)。于是当全屏窗口宽度 < 980px（分屏、小窗很常见）时，画布仍是双列，再叠加 `padding: 52px 24px 20px 92px`，留给关系图的实际宽度可能只剩 300~400px，几乎不可用。建议在全屏作用域内补一份响应式规则。
- **[medium/bug]** `447` **victim 角色描边硬编码，与其他 victim 配色不一致**：这里写死 `#5d5670`，而 `.role-chip.role-victim` / `.relation-role.role-victim` 用的是 `var(--note-highlight)`。在 `html.theme-night` 下底色为深色、`#5d5670` 与背景对比极低，受害者节点在图中几乎认不出来；同时 `theme-warm` 的 `--note-highlight` 是 `#7c6478`，硬编码也无法跟随主题。
- **[medium/bug]** `464` **全屏时上方内容不可滚动且被裁切**：容器 `overflow: hidden`，而 head / meta / summary / plot-details / plot / key-roles 全部被设为 `flex: none`（不可收缩）。当窗口高度较小或“剧情简介”被展开（`.relation-plot` 文本较长、`relation-key-roles` 换行成多行）时，这些固定块会溢出容器并被 `overflow: hidden` 直接裁掉，`.relation-body` 被压缩到接近 0 高度，用户既看不到完整摘要也无法滚动，只能退出全屏。建议给这些块设置 `max-height` + `overflow-y: auto`，或允许它们 `flex: 0 1 auto; min-height: 0`。
- **[medium/bug]** `591` **层叠顺序导致 hover 反而削弱选中态强调**：`.relation-node:hover .relation-node-dot` 的特异度是 (0,3,0)（伪类按类计算），与前面的 `.relation-node.is-selected .relation-node-dot{stroke-width:3}`、`.relation-node.role-killer .relation-node-dot{stroke-width:3}`、`.relation-node.role-detective{stroke-width:3}` 完全相同，而本规则位于文件更后处，因此当鼠标悬停在“已选中节点 / 凶手 / 侦探”节点上时，描边宽度会从 3px 缩回 2.5px，选中与关键角色的视觉强调在交互瞬间消失（且已配置 transition，会看到明显抖动）。建议把该 hover 规则上移到 is-selected/role-* 规则之前，或显式排除这些状态。
- **[medium/bug]** `655` **夜间主题下的硬编码颜色**：`rgba(251, 248, 241, 0.66)` 是纸白色（接近 `--paper-2` 的浅色值）。项目存在 `html.theme-night` 暗色主题（见 260-late-polish.css，`--paper-2: #191c20`），此时小地图视口外的遮罩会变成一层近白色的蒙版盖在深色画布上，视觉上严重错误。请改用主题变量，例如 `color-mix(in srgb, var(--paper-2) 66%, transparent)`。
- **[low/maintainability]** `356` **死代码 + 职责错位**：这三条 `.book-spine.*` 渐变会被后加载的 250-visual-upgrade.css 中同名选择器（`.book-spine.mobi/.url/.text { background: #405566 }` 等，特异度相同但文件顺序更后）整体覆盖，实际不生效，只会误导后续维护者以为封面颜色在这里定义。另外书脊配色与“关系图”无关，放在 160-relation-graph.css 也违反样式分片职责（应归入 060-library.css 或 250-visual-upgrade.css）。建议删除或迁移。
- **[low/maintainability]** `495` **选择器重复 + 角色配色大量复制粘贴**：`.relation-canvas` 在本文件被定义了两次，此处仅补 `position: relative`；但 `.react-flow`（absolute inset:0）、`.relation-canvas-tools`、`.relation-edge-detail` 全部依赖它作为定位 containing block，一旦有人把这段“顺手加的小规则”当成可删冗余移除，画布层会整体错位。同时 `color-mix(in srgb, var(--danger|--warn|--note-highlight) 12%, var(--white))` 与配套的 `color:` 在 `.role-chip.role-*` / `.relation-role.role-*`（两者除前缀外完全相同）中重复了 6+ 次。建议把 `position: relative` 合并进首个 `.relation-canvas` 声明块，并把角色底色/文字色抽成 `--role-killer-bg/-fg` 等 token（在 010-foundation.css 各主题里定义）。
- **[low/security]** `585` **焦点可见性（可访问性）不足**：`.relation-node { outline: none }` 加上这里的 `outline: none`，把 React Flow 节点原本的焦点轮廓完全去掉，焦点态仅剩 `stroke-width: 1.5 → 3`。对 `kind-place` / `kind-concept` 节点（描边色是 `--line-strong`，纸色主题下约 #d5cfc2）来说，这条浅灰加粗环在纸色背景上对比度极低，键盘用户无法判断焦点位置，不满足 WCAG 2.4.7 / 1.4.11。建议焦点时同时改变描边颜色为 `var(--accent)` 或叠加 `--focus-ring`。
- **[low/bug]** `674` **与 React Flow MiniMap 的固定位置重叠**：MiniMap 以默认 bottom-right 停靠（组件里 148×104），而本面板 `bottom: 12px` 居中、宽度 `min(520px, calc(100% - 32px))`。由于 `.react-flow` 自身是 `z-index: 1` 的独立层叠上下文，这里 `z-index: 3` 会让边详情整块盖住小地图：在画布宽度小于约 840px 时（非全屏的双列布局很常见），小地图会被完全遮挡，用户点选边后就再也看不到全局位置。建议给小地图显式 `position: top-right`（或 bottom-left），或让详情面板避让。
- **[low/maintainability]** `752` **`.relation-aliases` 连续三条 `!important`**：它只是为了压过 `.relation-detail p { margin/color/font-size }`（特异度 0,1,1 + 0,2,0）。用 `!important` 会阻断主题/后续文件（如 175/260 里的微调）正常覆盖，属于会扩散的技术债。改为提高选择器特异度即可。

### `src/styles/170-tasks-data.css`（6 条）

- **[medium/bug]** `7` `z-index: 55` 高于全局弹窗遮罩 `.modal-backdrop`（src/styles/070-dialogs.css 中为 50）。由于 `.modal-backdrop` 是 `position: fixed` 且带 z-index，它会形成独立层叠上下文，而本元素是根层级的兄弟节点，因此后台任务悬浮面板会渲染在 `role="dialog" aria-modal="true"` 的弹窗（如 PublishDialog，宽 880px 且右下区域正好被面板覆盖）之上，并且仍然可点击/可聚焦。这会破坏模态语义（焦点可逃逸到弹窗之外）、遮挡发布包弹窗右下角内容，且与 110-listen(70)/140-compose-share(80)/210-settings(200) 的层级约定不一致。建议降到遮罩之下（如 45），或在弹窗打开时隐藏任务中心。
- **[medium/bug]** `66` `.task-row-head` 只给 `em` 设了 `flex: none`，标题 `span` 没有 `min-width: 0` 与溢出处理。任务标题常带书名/章节名甚至抓取到的长 URL（web 导入），遇到不可断行的长 token 时会撑破行宽；而 `.task-center-panel` 因 `overflow-y: auto` 会使 `overflow-x` 计算值同样变为 `auto`，最终出现横向滚动条、面板宽度被内容顶开。建议明确约束标题为单行省略。
- **[low/other]** `33` `task-pulse` 是 `infinite` 无限动画，只要有一个任务处于 running 状态就会持续占用合成/绘制，且本文件没有尊重 `prefers-reduced-motion`；项目在 090-refinement.css、260-late-polish.css、270-deep-components.css 中都有统一的 reduce 兜底。建议保持约定，在降低动效时停掉动画并保留静态高亮色，避免“运行中”状态信息丢失。
- **[low/other]** `41` 面板高度受限（max-height: 62vh）且自身可滚动，但没有 `overscroll-behavior: contain`：滚到列表底部后滚动会链式传递到下层页面/正文，导致在浏览任务列表时意外滚动主界面。同样的问题存在于本文件的 `.backup-list`（max-height: 190px）与 `.publish-dialog`（max-height: 90vh）。150-layout.css 中已有 `overscroll-behavior: contain` 的既有约定，建议对齐。
- **[low/bug]** `59` `:first-of-type` 匹配的是“同类型（div）的第一个兄弟元素”，而 TaskCenter.tsx 中 `.task-center-panel` 的第一个 div 子节点是 `.task-center-head`（有用量信息时还有 `.task-usage`），`.task-row` 都是 div，因此没有任何 `.task-row` 能命中该规则，首行任务上方会多出一条分隔线（与 head 的 margin-bottom 叠成双线）。建议改用“下边框 + 最后一行去掉”的写法，与 DOM 顺序无关。
- **[low/other]** `160` 删除语音 chip 的按钮可点击区域过小（padding 1px 3px、字号 10.5px/12px，实际热区约 14×16px），而该操作会直接修改语音库数据（不可撤销时易误删）。建议用 padding/伪元素扩大热区，并给 `.voice-chip-remove` 明确 hover 态。

### `src/styles/175-highlights-covers.css`（6 条）

- **[medium/bug]** `190` `outline: none` 无条件作用于该 input，而全局焦点环规则 `:where(button, input, ...):focus-visible`（090-refinement.css / 250-visual-upgrade.css）由于 `:where()` 特异度为 0，整条规则只有 (0,1,0)，会被这里的 (0,1,1) 覆盖。后续样式文件中没有任何针对 `.task-model-grid input` 的 `:focus` / `:focus-visible` 补偿规则（已确认只有 `.settings-body .task-model-grid` 容器规则），因此键盘用户在设置弹窗里切换这些模型输入框时完全没有焦点指示，违反 WCAG 2.4.7。建议删掉 `outline: none`，或显式补一个焦点态。
- **[medium/bug]** `219` `.ocr-resume` 是 `display: flex`，而 `.ocr-resume > span` 只设了 `overflow/text-overflow/white-space`，没有 `min-width: 0`。flex item 的 `min-width` 默认是 `auto`，即不会收缩到内容（max-content）以下，所以长文件名（`ImportDialog.tsx` 中拼接的 `job.fileName` + 页码）不会出省略号，而是把右侧的「继续」按钮顶出容器、造成弹窗横向溢出。对照同文件 `.reader-mark-quote` 已经写了 `flex: 1; min-width: 0`，这里应保持一致。
- **[medium/maintainability]** `240` 这里的三组渐变背景实际不会生效：`src/styles.css` 按编号顺序 @import，250-visual-upgrade.css 在本文件之后加载，并用相同特异度的选择器把它们改成了扁平色（基础帧 `#3f444b`、pdf `#3d5a53`、mobi/url `#405566`、text `#6b5c42`，见 250 文件 652-675 行）。同样，上方 `.book-cover-frame` 的 `linear-gradient(160deg, #a9502f, #7f351c)` 也被覆盖。这会造成「改这里颜色没反应」的排查成本；另外这些色值全部硬编码，缺少暗色主题/换肤时的统一入口。建议把封面配色收敛到单一文件与 CSS 变量（如 `--cover-default/--cover-pdf`），删除本文件中的重复定义。
- **[low/maintainability]** `151` 本块除了 `font-family: inherit` 之外的属性（width/padding/border/border-radius/background/color/font-size）都被后加载的 250-visual-upgrade.css `.library-toolbar input`（561-571 行，背景改为 `var(--paper-2)`、字号 12.5px 等）覆盖，属于重复定义；同时这里的 `outline: none` 特异度高于全局 `:where(...):focus-visible` 焦点环，能取消焦点描边，目前只靠 250 的 `:focus` box-shadow 兜底。另外 `min(320px, 40vw)` 用的是视口单位，在多栏布局（sidebar + 书架 + 阅读区）中与实际列宽无关，窄窗下与 270 新增的 `flex-wrap: wrap` 组合仍易出现换行抖动，建议改成 `width: 100%; max-width: 320px`。建议把这段直接删除/合并到 250，避免同一控件样式分散在三个文件。
- **[low/maintainability]** `194` 全仓库（含 `Library.tsx`、`electron/`、`shared/`）没有任何元素使用 `has-cover` 这个类，封面实际统一由 `.book-cover-frame` 渲染（`Library.tsx:85`）。因此本块与下面的 `.book-spine.has-cover img` 属于死代码，并且把封面宽度 112px 在两个选择器里各硬编码一次，后续调整封面尺寸时容易漏改。建议删除，若确需保留请把宽度抽成变量（如 `--cover-w`）复用。
- **[low/maintainability]** `273` `font-family` / `font-size` / `letter-spacing` 会被后加载的 250-visual-upgrade.css（676-680 行：`var(--font-serif)`、14.5px）整体覆盖，本段声明实际是无效样式；而且此处字体栈 `'Songti SC', 'Noto Serif SC', Georgia, serif` 与 010-foundation.css 中 `--font-serif`（含 `'STSong'`、`'Noto Serif CJK SC'`）不一致，属于同一份衬线字体定义的两处漂移。建议直接使用 `var(--font-serif)`，并去掉与后层文件重复的字号/字距声明。

### `src/styles/180-pdf-xhs.css`（9 条）

- **[medium/bug]** `102` 滚动容器 + `justify-content: center` 是经典的“起始侧溢出不可滚动”问题：当放大倍率使 `.pdf-canvas`（`flex: none`，尺寸由 JS 内联设置）宽于 `.pdf-canvas-wrap` 时，页面会向左右两侧均分溢出，而滚动原点在最左侧，左侧超出部分被裁切且无法通过滚动到达，用户只能看到页面右半部分。横版 PDF 页或高倍缩放时必现。建议用 `safe center`（Chromium 115+）或改为在画布上使用 `margin-inline: auto` 实现居中。
- **[medium/bug]** `156` `--mono` 这个自定义属性在整个仓库中从未定义（`010-foundation.css` 里定义的是 `--font-mono: 'SFMono-Regular', Menlo, Consolas, monospace`），因此 `var(--mono, monospace)` 永远走 fallback，得到浏览器通用等宽字体，项目设计的字体栈完全失效。同样的问题存在于 `.xhs-pager`、`.xhs-thumb span`、`.xhs-coverage strong`、`.sidebar-bookmark em`。建议全部改为 `var(--font-mono, monospace)`（保留 fallback 以防令牌缺失）。
- **[medium/bug]** `164` `--serif` 同样未定义（项目令牌是 `--font-serif: 'Songti SC', 'STSong', 'Noto Serif CJK SC', 'SimSun', Georgia, serif`），这里与下方 `.xhs-empty strong` 都会退化为浏览器默认 serif，中文标题将无法命中宋体族，跨平台渲染不一致。建议改为 `var(--font-serif, serif)`。
- **[medium/bug]** `314` 这里用硬编码的赭红色 `rgba(168, 74, 43, 0.06)` 做背景，而文字颜色取 `var(--accent)`：在 `theme-plain`/`theme-folio` 下 accent 是蓝色（#2b4a63），暖红底色与蓝字冲突；在 `html.theme-night`（`010/260-late-polish.css` 定义了 `color-scheme: dark`、`--paper: #15171a`）下，6% alpha 的浅色暖调叠在深底上几乎不可见，警告块失去视觉分区。同文件的 `.library-demo-banner` 已使用主题化写法，建议保持一致：用 `--warn` 令牌配合 `color-mix`。
- **[low/bug]** `78` `PdfOriginalView.tsx` 中页码输入框是 `type="number"`，Chromium 默认会在内部渲染上下调节箭头；这里宽度只有 48px 且 `text-align: center`，spinner 会挤占空间导致数字被裁切/偏移，且全项目没有任何 `::-webkit-inner-spin-button` 复位。建议隐藏 spinner 或加宽输入框。
- **[low/bug]** `125` `.pdf-rendering`（以及上面的 `.pdf-status`）用 `position: absolute` 挂在可滚动的 `.pdf-canvas-wrap` 上，其包含块是滚动容器的 padding box，因此它们会随内容一起滚动：放大后向右/向下滚动，“渲染中”徽标与状态提示就离开了可视区，用户看不到加载反馈。建议把该徽标移到不参与滚动的 `.pdf-toolbar` 内，或在外层再套一个非滚动的定位容器（滚动条放在内层）。
- **[low/maintainability]** `292` 该规则中的 `margin: 18px 0` 在实际 DOM 中是死代码：`XhsCarouselDialog.tsx` 把 `.xhs-coverage` 包在 `.xhs-section` 内，而晚于本文件加载的 `240-bookshelf.css` 用 `.xhs-section .xhs-coverage { margin: 0; padding: 14px 16px; border-radius: 8px; }` 覆盖了它（`.xhs-warnings` 的 margin 同理）。同一组件的样式被拆到两个文件且后者胜出，后续在此处调整间距会完全无效。建议把间距规则统一收敛到一处，或去掉与覆盖方冲突的声明。
- **[low/bug]** `321` `XhsCarouselDialog.tsx` 中 `plan.warnings.map(...)` 会渲染多个 `<p>`，而这里把 `margin` 归零且容器既不是 flex/grid 也没有 gap，多条警告之间没有任何视觉间隔，只靠 1.65 行高区分，容易被误读成一段连续文本。建议容器使用 `display: grid; gap: 6px`（或给 p 设置底部外边距）。
- **[low/maintainability]** `429` `.model-pill` 在 `020-shell.css`、`090-refinement.css`、`250-visual-upgrade.css` 中已有同名规则，且这些规则（尤其序号更大的 250）会在同特异度下覆盖本文件；同时 `010-foundation.css` 已有全局 `button { cursor: pointer; border: 0; background: none; }` 复位，这里的 `border: 0`/`cursor: pointer` 属于重复声明。一个类散落在 4 个文件中难以维护，建议集中到组件对应样式文件，只保留本文件独有的差异（如 `text-align: left`）。

### `src/styles/190-map-flow.css`（7 条）

- **[medium/bug]** `93` 被置灰（is-dim）的边仍然是可交互的：基础规则给了 `pointer-events: visibleStroke` + `cursor: pointer`，而 `.is-dim` 只降低 opacity（0.035，几乎不可见）。更糟的是 `:hover { opacity: 0.9 }` 与 `.is-dim` 特异度相同（均为 0,4,0）却写在后面，因此鼠标划过一条“已被过滤掉”的边时，它会突然跳到 0.9 不透明并可被点击，导致用户选中一个自己看不见的元素。建议 dim 时禁用命中测试，或让 hover 不覆盖 dim。
- **[medium/bug]** `109` 硬编码浅色值会让夜间主题失效。项目的夜间主题（src/styles/260-late-polish.css 中 `html.theme-night`）只覆盖 CSS 变量，没有针对 react-flow 的逐条覆盖；这里 `fill: rgba(251, 248, 241, 0.66)` 是近乎白色的遮罩，在 `--paper: #15171a` 的深色底上会给缩略图盖上一层亮白纱，`rgba(43, 39, 32, …)` 阴影在深色背景上也基本不可见。另外同样的字面量还以 `maskColor` 传给了组件（内联 fill 属性优先级低于本规则，两处取值实际重复维护），建议统一改为变量派生，并让组件侧也使用变量。
- **[medium/bug]** `506` `content-visibility: auto` 会同时带来 layout/style/paint containment，注释中“滚动、定位和 focus 不受影响”的结论并不成立：(1) NoteCard.tsx:129 与 ListenPanel.tsx:211 都对这类元素调用 `scrollIntoView({ behavior: 'smooth', block: 'center' })`，屏幕外条目此时只有 `contain-intrinsic-size` 的估值（180px/48px），渲染后高度变化会引起滚动位置跳动、目标条目无法真正居中；(2) paint containment 会裁剪卡片内超出盒子的绝对定位子元素（角标、悬浮菜单、tooltip）。建议只对确实很长且不做程序化定位的列表使用，或对当前高亮/激活项显式恢复 `content-visibility: visible`。
- **[low/bug]** `144` `calc(100% - 220px)` 在窄舞台下会变成负值：min() 结果为负数时对 max-width 而言是非法值，会被钳到 0，导致边详情面板整体塌缩（文本不可读）。这个 220px 是为右下角落的 `.map-legend` 预留的一半宽度，但 legend 自身宽度随条目数量变化，窄窗口下依旧可能重叠。建议用 clamp 兜底最小宽度，并在窄容器下缩短或隐藏 legend。
- **[low/maintainability]** `285` 文件命名/职责与内容不符：190-map-flow.css 只应承载 React Flow 地图层样式，但此处还混入了 trash 弹窗、小红书审计、compose 续写、note editor 预览、evidence summary、crash 兜底页、degraded banner 以及全局列表性能开关等十余个无关选择器。由于加载顺序按文件编号，后续文件（250/260/275）与这些规则之间存在隐式覆盖关系，排查样式问题时会很费劲。建议按功能拆分到对应编号文件（或新建 200-shell-fallbacks.css 之类的通用文件）。
- **[low/maintainability]** `402` 这里绕过了项目已有的字体令牌：010-foundation.css 定义了 `--font-sans`（含 'Hiragino Sans GB'、'Noto Sans SC'、'Helvetica Neue'）与 `--font-serif`（含 'STSong'、'SimSun'），本文件硬编码的两条栈都是其子集，字族回退行为会与其它界面不一致（`.crash-card h1` 的 serif 栈同样如此）。建议直接引用变量。
- **[low/bug]** `476` `color-mix(in srgb, var(--paper) 70%, #000 4%)` 两个百分比之和不是 100%，规范会做归一化（实际约为 94.6% paper + 5.4% black），因此得到的颜色几乎等于 `--paper`，达不到“比正文底略深”的预期；同时混入固定的 `#000` 在夜间主题（--paper 已接近纯黑）下几乎看不出层次。建议写成和为 100% 的形式或用主题变量。

### `src/styles/200-manual-onboarding.css`（10 条）

- **[medium/maintainability]** `2` `height: calc(100vh - 56px)` 把 `020-shell.css:4` 中 `.topbar` 的 56px 硬编码进来了；同级的 `.stats-view`/`.weekly-view`（`070-dialogs.css:40/184`）走的是 `flex: 1; min-height: 0` 约定。一旦 TopBar 高度调整、系统缩放导致取整多出 1px，或以后在 manual 视图下再出现额外条，`.manual-view` 会超出 `.app`，而 `body { overflow: hidden }` + 这里自身的 `overflow: hidden` 会让底部内容被裁掉且无法滚到。
- **[medium/bug]** `141` `.manual-content` 上设置的 `font-size: 13px / line-height: 1.85` 对实际正文无效：`Markdown.tsx` 会把渲染结果包在 `<div className="markdown">` 里，而 `.markdown` 自身声明了 `font-size`/`line-height`（`050-notes-panel.css:196` 为 13.5px/1.8，`250-visual-upgrade.css:466` 又覆盖为 13px/1.75）。子元素自身的声明优先于从父级继承的值，因此手册真正的排版节奏始终是 1.75，这里的 1.85 是死代码。建议补一条针对内层 `.markdown` 的规则。
- **[medium/bug]** `192` 本文件的 `pre` 相关规则在手册里基本不会生效：`Markdown.tsx` 用 `CodeBlock` 接管了所有代码围栏（`user-manual.md` 中有多处 ```bash / ```text），实际 DOM 是 `.markdown .code-block .code-block-body > pre`，而 `220-code-verify.css:92-123` 的 `.markdown .code-block pre`（特异性 0,2,1,1 高于本文件的 `.manual-content pre`）把 `padding`、`border-radius`、`background`、`font-size` 全部重置为 `0 / transparent / inherit`，并且它加载顺序也在本文件之后。结果是这里想要的“细边框圆角代码块”永远看不到。若确实要手册内的代码块样式不同，应直接作用于 `.code-block` 外壳。
- **[medium/bug]** `210` 表格边框与列宽不符合本文件的设计意图：`150-layout.css:168` 的 `.markdown th, .markdown td { border: 1px solid var(--line) }` 与这里特异性相同（0,1,1），但它用的是 `border` 简写，而这里只写了 `border-bottom` 长写，因此上/左/右三条边线仍会保留，手册表格会显示成完整网格而非“只有行分隔线”。另外 `150-layout.css:120` 的 `.markdown table { table-layout: fixed }` 未被覆盖，`user-manual.md:151` 那张“供应商 | Key | Base URL | 说明”4 列表会被强制等宽（每列约 205px），长说明列被压得很窄。
- **[medium/other]** `235` 窄窗口下用 `display: none` 直接删掉了整个 `.manual-toc`，而“搜索章节”输入框（`ManualView.tsx:54`）也在该 aside 内：一旦 Electron 窗口宽度 ≤860px，用户既无法按章节跳转也无法搜索，近千行的手册只剩线性滚动，且 `aria-label="手册目录"` 的导航地标连同控件一起从可访问性树中消失。建议改为折叠为横向滚动条/下拉，或在正文上方渲染一份目录，而不是彻底移除。
- **[medium/other]** `293` 未激活步骤用 `opacity: 0.68` 整体降透明度，会把 `.onboarding-steps p`（12px，`color: var(--muted)` #6f6a5e，落在 `--paper-2` #fcfbf7 上）的有效对比度从约 5.3:1 进一步拉到约 3.9:1，低于 WCAG AA 对正文要求的 4.5:1；同时 `opacity` 会为每个 `li` 建立层叠上下文，无谓增加合成开销。建议保留不透明度只作用于编号/图标，或直接用更浅的文字色变量表达“未完成”状态。
- **[low/bug]** `202` `.manual-content table` 未声明 `table-layout`，会沿用 `.markdown table`（`150-layout.css:125`）的 `table-layout: fixed`，导致手册内所有表格各列等宽，长文本列（Key/下载页 URL、说明）与短文本列（档位、按键）分配相同的 205px 左右宽度，可读性差。建议显式恢复 `auto`。
- **[low/bug]** `220` `width: 100%` 会覆盖 `.markdown img { max-width: 100% }`（`150-layout.css:174`，特异性相同但本文件在后），把手册里的截图强制拉伸到版心宽度：任何原始宽度小于 820px 的配图都会被放大并变糊。此外这 15 张 `manual/*.png` 都没有占位比例，`height: auto` 会在图片陆续解码时反复改变滚动高度，配合 TOC 的 `scrollIntoView({behavior:'smooth'})` 会造成跳转位置漂移。建议不要强制 100% 宽。
- **[low/maintainability]** `249` 这里的装饰样式实际上是死代码：`250-visual-upgrade.css:937` 的 `.onboarding-card` 特异性相同（0,1,0）且在 `src/styles.css` 中晚于本文件加载，会把 `background` 覆盖成纯色 `var(--paper-2)`（径向渐变丢失）、`border-radius` 覆盖成 `var(--radius-lg)`=13px（这里的 20px 丢失）、`box-shadow` 覆盖成 `var(--shadow-lg)`、`padding` 覆盖成 30px 34px 26px。同理上方 `.onboarding-backdrop { align-items: center; justify-content: center; }` 也是冗余的，因为 `.modal-backdrop` 已是 `display: grid; place-items: center`（`070-dialogs.css:3`）。请把 onboarding 卡片的最终视觉收敛到一处，避免后续“改了不生效”的排查成本。
- **[low/maintainability]** `348` `.weekly-item-actions` 服务于 `WeeklyReviewsView.tsx:97`（每周复盘的复制全文），与本文件的“内嵌手册/首次启动引导”主题无关，且同类规则已集中在 `070-dialogs.css` 的 `.weekly-*` 区块。放在这里会让后续按视图查找样式的人找不到它，建议迁移。

### `src/styles/210-settings-plan.css`（6 条）

- **[high/security]** `3` 应用锁的层叠层级低于仓库中已有的若干浮层，存在被“盖在上面”并可继续交互的风险：`src/App.tsx` 中 `{locked ? <AppLockScreen/> : null}` 只是追加渲染在末尾，其余 UI（含 `.confirm-backdrop` z-index:220、`.deep-parse-backdrop` z-index:230、`.ui-select-popover` z-index:300、relation-graph z-index:210）在锁屏时依然保持挂载。这些 fixed 元素的层叠上下文高于 200，会在锁屏之上显示书名/进度等隐私内容，且“取消导入”等按钮仍可点击，等于绕过了应用锁。建议把锁屏提升为顶层（例如 900/1000+），并统一用 z-index 设计令牌（--z-modal/--z-overlay/--z-lock）建立层级表，避免各文件随手写数字。
- **[medium/bug]** `188` 该 modal 是 `flex-direction: column` + `overflow: hidden`，但只有 `.modal-footer` 设置了 `flex: none`。基础样式 `.modal-head`（070-dialogs.css:605）没有 `flex: none`，`.reading-plan-summary`、`.reading-plan-controls` 同样默认可收缩。在窗口高度较小时（基础 `.modal` 的 max-height:86vh 与内部 43vh 列表叠加），这些区块会被 flex 压缩、内容溢出后被 `overflow: hidden` 直接裁掉且无法滚动查看（统计卡片、筛选控件可能看不见）。建议给非滚动区块加 `flex: none`，并让 `.reading-plan-days` 用 `flex: 1; min-height: 0` 自适应剩余高度，替代固定 `max-height: 43vh`。
- **[low/maintainability]** `24` 字体栈被硬编码，且与设计令牌 `--font-serif`（010-foundation.css:28，含 'STSong'/'Noto Serif CJK SC'/'SimSun' 回退）不一致，会在缺字环境下出现回退差异；同时 250-visual-upgrade.css:945 又对 `.app-lock-card h1` 重复声明了 `font-family: var(--font-serif)`，本处声明实际会被覆盖。建议直接使用令牌并删除重复覆盖。
- **[low/bug]** `66` 抽屉内的滚动容器缺少 `overscroll-behavior: contain`（仓库在 `.ui-select-popover`、150-layout.css:283 等处已采用该写法）。滚动到底/顶时会发生滚动链传递，带动背后阅读区滚动，macOS 上还会出现橡皮筋回弹，抽屉视觉上“跑位”。同样问题见本文件的 `.reading-plan-days`。
- **[low/other]** `72` 这里用 `:focus { outline: none }` 清除描边过于宽泛：`useDialogFocus` 以 `.settings-body` 作为焦点目标，若将来该容器变成可 tab 到的滚动区域，键盘用户将完全失去焦点指示。建议收窄为 `:focus:not(:focus-visible)`，保留 `:focus-visible` 的全局焦点环（090/250 中已定义）。
- **[low/maintainability]** `593` 本文件内 `.search-commands`、`.search-commands-label`、`.search-command`、`.search-command:hover/.is-active`、`.search-command-key`、`.search-command-hint` 各出现了两次（“Search command palette”与“Search palette polish”两段）。后一段几乎完全覆盖前一段的 gap/padding/border-radius/font-size/color/hover 背景等声明，前一段实际已成为近似死代码，后续改动很容易只改其中一处导致样式不一致。建议合并为单一规则块，只保留最终生效的一组声明。

### `src/styles/220-code-verify.css`（7 条）

- **[medium/bug]** `130` 深色主题策略与项目实际机制冲突，且存在重复定义：
1) 本项目的深色主题是由 `html.theme-night`（src/styles/260-late-polish.css:519-559）驱动的，并且 `:root` 里显式声明了 `color-scheme: light`（010-foundation.css:43）。而这里用 `@media (prefers-color-scheme: dark)` 判断的是**操作系统**主题，与用户在本应用内选择的主题无关：当系统是深色、但用户在应用内选了 theme-plain / theme-warm 等浅色主题时，正文/弹窗仍是浅色，代码块却变成近黑 #1d1b18，形成明显的视觉割裂（反之亦无法通过 media query 关闭）。
2) 该 media query 只覆盖了 `--code-*`/`--hljs-*`，但同一深色块内仍然引用浅色主题变量的规则未被覆盖，例如 `.code-block .hljs-deletion { color: var(--danger) }`（#9d3b30）和 `.code-block-action:focus-visible` 的 `var(--accent)` 55% 半透明描边，在 #1d1b18 底色上对比度都不足。
3) 这 12 个变量与 260-late-polish.css 中 `html.theme-night .code-block` 的取值逐行重复，是两处真值来源，后续改配色极易只改一处。

建议：删除本文件中的 `prefers-color-scheme` 代码块配色块，统一由 `html.theme-night` 提供；若确实要支持“跟随系统”，请在 :root 层用 `@media (prefers-color-scheme: dark)` 切换整套主题变量（含 --danger/--accent/--white 等），并把代码块调色板抽成单一来源（如 `tokens.css` 里的一组 `--code-*` 定义）。
- **[medium/security]** `386` 句子聚焦模式存在可访问性与状态覆盖缺口：
1) 规则给 `.reader-sentence` 加了 `cursor: pointer`（可点击交互），但只提升了 `:hover` 与 `.is-active` 的可见度，没有 `:focus` / `:focus-visible` 分支。键盘用户 Tab 到某个句子时，该句子仍停在 `opacity: 0.26`，几乎不可读，焦点环也被低透明度压淡（子元素透明度会被父级 opacity 一起压掉）。
2) `opacity: 0.26` 使非激活文本与纸面背景的对比度远低于 WCAG AA（正文色 `--ink-soft` #45433d 在 26% 不透明度下等效对比度不足 2:1），长时间阅读基本无法扫读上下文。
3) 该文件所有过渡（0.15~0.16s）均未提供 `prefers-reduced-motion` 降级，与项目其它样式一样属于全局缺口，此处因涉及整章大量节点的 opacity 过渡更明显。

建议：至少补充 `:focus-visible` 与 hover 同级提升，并把 hover 的 0.62 提高到满足对比度的取值（如 0.7~0.8），同时加 `@media (prefers-reduced-motion: reduce) { transition: none; }`。
- **[medium/bug]** `492` 图片操作按钮容器只用 `opacity: 0` 隐藏，未同时关闭命中测试：
1) `.reader-image-actions` 定位在图片右上角（top/right 8px），子 `<button>`（见 src/lib/enhance-images.ts 里注入的“复制图片/理解图片”）在 `opacity: 0` 状态下依然是可点击、可 Tab 聚焦的元素。用户点击/双击图片右上角时会被这两个不可见按钮吞掉事件，出现“点了没反应”或误触发 AI 理解图片（涉及 provider 调用与成本）。
2) `@media (hover: none)` 分支里把 `opacity` 直接置为 1，触屏/触控板场景下按钮常驻，会永久遮挡图片右上内容，而不是按需显示。

建议：默认 `visibility: hidden; pointer-events: none;`，仅在 `:hover` / `:focus-within`（以及 hover:none 场景）恢复 `visibility: visible; pointer-events: auto;`。注意 `visibility` 可与 opacity 一起过渡，不会破坏聚焦可达性（`:focus-within` 时先可见）。
- **[low/bug]** `4` `color-mix()` 的百分比之和不等于 100%：`91% + 3% = 94%`。按 CSS Color 5 规范，当两个百分比同时给出时会被**归一化**为 96.8% / 3.2%，并不会保留剩余 6% 作为“未混合”的部分。因此这里实际得到的 `--code-bg` 比作者预期的更接近纯 `--paper-2`（ink 掺入量被放大且总权重被重算），与相邻 `--code-head-bg` 使用单百分比（自动补 18%）的写法风格也不一致，很容易误导后续维护者。建议明确写成总和 100% 的形式。
- **[low/maintainability]** `329` 用 `:nth-child(1)` / `:nth-child(4)` 位置选择器决定跨列布局，与 DOM 顺序强耦合：只要引文导出表单出现条件字段（例如某语言/某样式下隐藏某个输入、或新增一个字段），跨两列的就会是别的 label，布局立刻错位；而 `.citation-style` 已经用语义类做同样的事，两种写法并存更难以推理。建议统一给需要整行的 label 加语义类（如 `is-wide`）。
- **[low/security]** `345` 输入框 `outline: none` 后，焦点反馈只剩 `border-color` 从 `--line`(#e6e2d8) 变为 `--accent`，1px 边框的色差在浅色纸面上非常微弱，键盘用户难以判断当前焦点；而本文件内其它可交互元素（`.code-block-action:focus-visible`、`.reader-image-action:focus-visible`）都给了 2px 轮廓，标准不一致。建议改用 `:focus-visible` 并复用 foundation 中已有的 `--focus-ring`。
- **[low/maintainability]** `631` 这里用 `!important` 覆盖既有 `.form-row` 布局，且未自带 `display: flex`：`align-items` / `flex-direction` / `justify-content` 全部依赖 `src/components/SettingsDialog.tsx:719` 上 `form-row` 提供的 `display: flex`，属于隐式耦合——一旦该类去掉 flex 或组件换用别的容器类，本规则会静默失效。同时本文件按编号顺序加载在 230/250/260 之前，此处写死的 `flex-direction: row !important` / `gap: 12px !important`（以及下方 `.onboarding-privacy` 的 4 个 `!important`）会让后续样式文件无法在不追加 `!important` 的情况下修正布局，形成“!important 军备竞赛”。建议显式声明 `display: flex` 并用更高特异性的选择器（如 `.settings-body .form-row.settings-mode-toggle`）替代 `!important`。

### `src/styles/230-pdf-inline.css`（11 条）

- **[medium/maintainability]** `2` 该规则与 `src/styles/260-late-polish.css:307` 完全重复（同名、同值）。工作区的基准栅格定义（`232px minmax(0,1fr) 6px var(--side-width,500px)`，含 `.side-resizer` 拖拽列）以及 `@media (max-width:1200px)` 的窄屏降级都在 260 文件中，这里再写一份会造成“同一状态两处维护”，且后加载的 260 会覆盖本文件，本条实际是死代码。另外折叠态没有对应的 1200px 断点：展开时侧栏 208px，折叠时仍是 228px，窄屏下不一致。建议删除本条（单一来源放在 260），并在 260 的媒体查询里补上折叠态宽度。同时本文件名为 `230-pdf-inline.css`，但侧栏折叠、`welcome-trash-link`、书架筛选、代码审查弹窗都与 PDF 无关，建议归位到 150/240/260 等对应文件。
- **[medium/bug]** `137` `max-width`、`overflow`、`text-overflow` 对非替换内联元素（这里是 `<span className="reader-image-status">`，见 Reader.tsx:1158）不生效，只有 `white-space: nowrap` 生效。当前是否能截断完全取决于父容器是否为 flex/grid（使子项被块化）；一旦父级改成普通文本行，长状态文案就不会被截断，而是不换行地撑破工具栏布局。建议显式声明 display 使截断可靠。
- **[medium/maintainability]** `301` 标注高亮的三套颜色在此文件内出现了两次（`.pdf-annotation.is-green/.is-blue` 与 `.pdf-annotation-color.is-green/.is-blue`），并且 `240-bookshelf.css:80-88` 的 `.pdf-annotation-list-item.is-*` 又硬编码了一遍同一组色值。三处必须手工保持同步，任一调整（含夜间主题需要微调透明度时）都很容易漏改，导致色板与实际高亮不一致。建议在 010-foundation.css 定义 `--anno-yellow/--anno-yellow-soft` 等令牌（并在 `html.theme-night` 覆写透明度），本文件与 240 只引用令牌。
- **[medium/bug]** `335` `--sheet` 在渲染进程样式里根本没有定义（仅出现在 `docs/user-manual.html`、`scripts/build-manual.mjs`、`src/lib/blog-export.ts`），所以这里永远回退到 `#fffdf8`。项目存在 `html.theme-night` 深色主题（260-late-polish.css:519，`color-scheme: dark`，`--paper-2: #191c20`），届时标注编辑面板会是刺眼的近白色块，且文字沿用 `--ink` 深色 → 对比度极差。请改用主题令牌。
- **[low/other]** `98` 以上两个无限循环动画（`deep-parse-slide` 1.4s infinite、`code-review-spin` 0.8s infinite）没有 `prefers-reduced-motion` 降级，而项目其他样式文件均遵循该约定（090:420、260:426、270:154/479/619/674）。建议在文件末尾补一段：`@media (prefers-reduced-motion: reduce) { .deep-parse-bar.is-indeterminate span { animation: none; width: 100%; } .code-review-spinner { animation: none; } }`。
- **[low/maintainability]** `151` `.image-understanding` 与 `.code-understanding`（以及各自的 `-label` 和 `.chapter-html ... p`）共 4 个规则块内容完全相同，合计约 30 行重复声明；后续调整间距/配色需要改 4 处。建议合并为选择器列表（`.chapter-html .image-understanding,\n.chapter-html .code-understanding { ... }`）或引入共享类（如 `.inline-ai-block`）；同理两处 `font-family: -apple-system, 'PingFang SC', sans-serif` 应使用已有令牌 `--font-sans`。
- **[low/other]** `227` 正文编辑模式的提示太弱：`1px dashed var(--line-strong)` 与页面分隔线几乎同色，用户很容易意识不到当前处于 contenteditable 状态（误操作可能改动、井丢失笔记内容）。叠加 `outline-offset: 12px` 将描边画在盒外，当章节内容贴近滚动容器边缘时会被裁切从而完全看不到。建议用更高对比的主题色并改为内部绘制（不受祖先 overflow 裁切），与上面 `:focus` 规则保持一致的语义。
- **[low/maintainability]** `270` `--accent-soft` 在 `:root` 中恒有定义（010-foundation.css:16），这里的兜底值永远不会生效；而 `rgba(178, 58, 46, 0.08)` 对应 #b23a2e，与任何主题的 `--accent`（#9c4a2f / #2b4a63 / #8f4a2c / 夜间 #8fb4d8）都不匹配，属于遗留的过期色。同时本文件其余处（如 `.image-understanding`）直接用 `var(--accent-soft)`，写法不一致。建议去掉兜底或改用 `color-mix(in srgb, var(--accent) 8%, transparent)`。
- **[low/bug]** `284` `.pdf-canvas-wrap` 是 `display:flex`（180-pdf-xhs.css:102），作为 flex item 的 stage 其 `inline-block` 会被块化；标注层用 `inset: 0` + 百分比定位来对齐 PDF 页面像素，目前能对齐仅因为 flex item 的自动最小尺寸（`min-width:auto`）恰好阻止了收缩。一旦有人给该链路加上 `min-width: 0`（常见于修溢出问题），stage 就会收缩而 canvas 仍按 JS 宽度渲染，标注框与页面内容错位。建议显式声明不参与伸缩。
- **[low/bug]** `296` 绘制新标注时该层 `pointer-events: auto`，但子项 `.pdf-annotation` 自身也是 `pointer-events: auto`，其 `onClick` 会调用 `selectAnnotation(item)`（PdfOriginalView.tsx:450）。因此当用户从已有标注框上按下并拖出新框时，抬手会触发旧框的 click，选中项被改回旧标注，刚画好的框丢失。建议绘制态下屏蔽已有标注的指针响应。
- **[low/other]** `376` 本文件中可交互控件（`.side-tab-collapse`、`.side-rail button`、`.pdf-annotation`、`.pdf-annotation-color`）都设置了 `border: 0`/`background: transparent`，却没有任何 `:focus-visible` 样式，键盘导航只能依赖 UA 默认描边（在圆点色板上辨识度很差）；而同项目的 `.side-resizer` 已使用 `:focus-visible`，且 foundation 里已有 `--focus-ring` 令牌。建议统一补上 `&:focus-visible { outline: none; box-shadow: var(--focus-ring); }`，色板的选中态也不应与焦点环使用同一个 `box-shadow`（当前 `is-active` 会覆盖焦点反馈）。

### `src/styles/240-bookshelf.css`（8 条）

- **[medium/bug]** `37` `top: 64px` 是对 `.pdf-toolbar` 高度的硬编码假设。工具条本身是 `flex-wrap: wrap`（180-pdf-xhs.css），窗口变窄时它会换行成 2~3 行、高度超过 64px，此列表面板就会压在工具条上并因 `z-index: 6` 遮挡“上一页/缩放/关闭”等按钮；另外 `.pdf-viewer` 为 `overflow: hidden`，`max-height: 62%` 没有扣除 64px 的顶部偏移，条目多时列表底部可能被裁掉且无法滚动到末尾。建议把面板改为相对内容区（`.pdf-canvas-wrap`）定位，或按工具条实际高度布局（flex/变量）。
- **[medium/bug]** `47` `--sheet` 在本项目的渲染进程主题里从未定义（只在 docs/user-manual.html、src/lib/blog-export.ts 这类独立导出 HTML 中存在，见 010-foundation.css / 260-late-polish.css 的令牌表），因此这里永远回落到硬编码的 `#fffdf8`。在 `html.theme-night`（--paper #15171a / --white #1d2126）下，标注列表面板会变成刺眼的近白色浮层，与 `.pdf-viewer` 的 `var(--paper)` 背景严重脱节；同一条 `box-shadow` 也写死了浅色值。建议改用主题令牌（或把 `--sheet` 补进各主题定义）。
- **[medium/bug]** `88` hover 规则里的 `border-color` 是四边简写，会把左边 3px 的标注颜色条一起覆盖掉。由于 `.pdf-annotation-list-item:hover`（0,2,0）与 `.is-green`/`.is-blue`（0,2,0）特异度相同且书写在后面，鼠标悬停时 yellow/green/blue 的语义色全部变成 `--accent`，用户无法分辨标注颜色，移开后颜色又跳回来（视觉抖动）。建议只覆盖非左侧的三条边。
- **[medium/maintainability]** `171` 本文件（240 层）的这些声明会被后续层完全覆盖，实际不生效：250-visual-upgrade.css 重新定义了 `.library-continue`（margin/padding/border/background）、`.library-continue-kicker`、`.library-continue-main strong`、`.library-continue-main > span:last-child`、`.notes-jump`（background）与 `.notes-jump button.is-active`。结果是“调 240 没反应”的排障陷阱。建议只保留一处定义（按 src/styles.css 的分层约定，跨层修正应集中到 260-late-polish.css），并删除本文件中重复的声明。
- **[medium/bug]** `334` 负值 `bottom` 的 sticky：吸底约束矩形会向下扩展 32px，导致该栏被滚动容器（`.xhs-modal { overflow: auto; padding: 32px }`）裁掉底部 32px —— 栏高约 16+按钮+16，未滚到底部时主按钮下半部分会被切掉不可见/难点中。同时 `-32px` 在 3 处硬编码与弹窗 padding 强耦合（180-pdf-xhs.css 一旦调整 padding 就错位），并且缺少 `z-index`，与其它带定位的兄弟元素（如 z-index 更高的浮层）可能互相遮挡。
- **[low/maintainability]** `1` 该模块的分区注释标题是“书架：状态选择与操作行换行”，但下面实际还包含 PDF 标注列表、首次引导、小红书弹窗（`.xhs-*`）等与书架无关的样式；按 src/styles.css 的分层说明（“新增样式请追加到对应分层文件末尾”），这些应分别放进 180-pdf-xhs.css / 200-manual-onboarding.css。此外 `.settings-quick-jump` 夹在两个注释分区之间、没有分区注释，破坏了本文件的分节结构。建议按模块重新归档，避免同一组件样式跨 3 个文件散落。
- **[low/maintainability]** `26` `.book-action-buttons` 在 120-knowledge-map.css 中已有一份定义（`flex: none; gap: 7px; margin-left: auto`），此处再次定义会与之冲突：`gap` 被覆盖为行间距 2px，而 120 的 `flex: none` 仍生效，导致本块 `min-width: 0` 无法真正让按钮组收缩，`flex-wrap: wrap` 基本不会触发（实际靠父级 `.book-actions` 换行）。同一选择器分散在两个模块文件里也违反分层约定（书架样式应放 060-library.css）。建议合并到一处并显式声明 `flex`。
- **[low/maintainability]** `259` 选择器风格不一致且脆弱：① `.draft-compare span` 是后代选择器，一旦正文 `<p>` 内出现内联 span（如高亮、词数、diff 标记）就会被误设成 10px + letter-spacing 的标签样式；② 第二列用 `> div:last-child` 位置选择器强调“改写后”，而 `.onboarding-example` 同类场景用的是 `.is-draft` 修饰类，加列或调序即失效。建议统一为显式类名（如 `.draft-compare-label` / `.is-revised`）。

### `src/styles/250-visual-upgrade.css`（6 条）

- **[medium/bug]** `9` 焦点环实现有可访问性缺陷：`:where()` 的特异性为 0，而级联是逐属性判定的——`outline: none`（无任何竞争声明）一定会生效，但 `box-shadow: var(--focus-ring)` 会被任何自带 box-shadow 的可聚焦元素覆盖。本文件内的 `.primary-button { box-shadow: var(--shadow-sm) }` 就是典型例子（其他层里带阴影的按钮同理），结果是这些元素键盘聚焦时既没有 outline 也没有焦点环，完全看不到焦点位置。此外 box-shadow 在 Windows 高对比（forced-colors）模式下不绘制，也会被 `overflow:hidden` 祖先裁切。

建议：对自带阴影的组件显式叠加阴影，并补 forced-colors 回退。
- **[medium/maintainability]** `233` 这是一条被后续层完全覆盖的死规则：`src/styles.css` 的引入顺序是 250 → 260，而 `260-late-polish.css:304` 用相同特异性重新声明了 `.workspace { grid-template-columns: 232px minmax(0,1fr) 6px var(--side-width,500px) }`（四列，含拖拽条）。因此本行以及下面 `@media (max-width: 1200px)` 里的 `.workspace { 208px minmax(0,1fr) 460px }`（同样被 260:333 覆盖）都不会生效，改动此处只会让维护者误以为调整了布局。同一段里 `@media (max-width: 1180px)` 的 `.topbar-book/.topbar-book-button { max-width: 140px }`、`.topbar-right .model-pill { max-width: 150px }` 也被 260:185-193 覆盖为 112px/128px。

建议：删除这些与后续层冲突的声明（或按项目注释约定“跨模块修正放到 260”统一放到 260），避免三列/四列两套布局定义并存。
- **[medium/maintainability]** `652` 文件头声明“所有尺度集中在顶部令牌，组件只引用变量”，但本层大量硬编码字面色值，绕开了主题系统：`#000`（primary hover）、`#fff`（danger 文字）、`rgba(16,18,22,0.34)` 遮罩、`#16181b/#e6e7e4` 代码块、以及此处书封色板（`#3f444b/#3d5a53/#405566/#6b5c42`）和 `#f2f0ea` 占位文字。`010-foundation.css` 存在 `html.theme-plain`、`html.theme-warm` 多套主题，而这些字面量不会随主题变化；同时本层混用 `--white`（`.note-card`/`.book-card`/`.library-continue`/表单背景）与 `--paper-2`（`.modal`/`.toast`/`.side-panel`/`.sidebar`）作为同级卡片表面，两种主题下会出现两种白，层级关系不稳定。

建议：把这些色值收敛为语义令牌（如 `--surface`、`--overlay-ink`、`--code-bg`/`--code-fg`、`--cover-*`），并在 `:root` 与各主题块中分别赋值。
- **[medium/bug]** `890` 触屏兜底不完整，实际无效：`275-recent-additions.css`（在本文件之后加载）把 `.chapter-rename, .chapter-delete` 设为 `pointer-events: none`，并用更高特异性的 `.chapter-row.active .chapter-delete/.chapter-rename { opacity: 0; pointer-events: none }` 覆盖本条规则。因此在无 hover 设备上：当前章节行的删除/重命名按钮依旧不可见（特异性不足），非当前行的按钮即便 opacity 恢复为 1 也因 `pointer-events: none` 而无法点击。同时这里漏掉了 `.chapter-rename`。

建议：在触屏分支同时恢复 opacity 与 pointer-events，并覆盖 `.chapter-row.active` 组合选择器。
- **[low/bug]** `151` 禁用态未屏蔽 hover：Chromium 对 `button:disabled` 仍会匹配 `:hover`，所以禁用按钮被指针经过时背景仍会从 `var(--ink)` 变成硬编码的 `#000`（且 `.primary-button.is-danger:hover` 同理），给用户“可点击”的错误反馈；`transform: translateY(0.5px)` 的 :active 反馈也类似。`020-shell.css:89` 原实现靠 `cursor: default` 兜底，本文件重写后未保留该语义。

建议：把 hover/active 规则改为 `:hover:not(:disabled)` / `:active:not(:disabled)`，并在 `:disabled` 中显式声明 `cursor: not-allowed`（或 `pointer-events: none` 视交互需求）。
- **[low/bug]** `453` 类型清单漏项：`050-notes-panel.css:378/381` 定义了 `.note-card.kind-point` 与 `.note-card.kind-condensed { border-left-color: var(--accent) }`（特异性 0,2,0），本条重置列表没有覆盖这两个 kind，因此“阅读区笔记卡”仍会残留黛蓝/赭红彩色边条，与本文件“不靠彩色边条建立层级”的设计目标冲突，也和下方已包含 `kind-condensed`/`kind-point` 的 `.library-note` 列表不一致。另外上方 `.note-card` 中 `border: 1px solid var(--line);` 之后又重复写了 `border-left: 1px solid var(--line);`，属冗余声明。

### `src/styles/260-late-polish.css`（9 条）

- **[medium/maintainability]** `32` 本文件末尾“可读性下限与点击热区”小节用相同选择器把这些字号又改回了 10.5px/10px/10.5px/11px，由于层叠顺序靠后，这里的 10px、10.5px、8.5px、10px 声明全部是死代码。同一文件内两处互相覆盖会让后来者无法判断真实设计值，而且 `.note-section`、`.note-role`、`.backlinks` 仍停留在 10px，并没有真正落实“可读性下限”。建议只保留下限小节的定义，删除前文冲突字号（保留 padding/letter-spacing 等非冲突声明）。
- **[medium/bug]** `175` 笔记卡片位于可拖拽的窄侧栏（最窄 340px），这里强制 `flex-wrap: nowrap`，加上上文 `.note-actions` 的 `margin-left: auto`、以及本文件给 `.text-button` 统一的 `white-space: nowrap` + `min-height: 24px`，操作按钮组既不能换行也不能收缩，在“删除/编辑/复制”等按钮较多或中/英/德多语言文案较长时会直接溢出卡片宽度，撑破卡片或与卡片 padding 重叠被裁掉。建议在窄宽度下允许收缩并给出省略/图标化降级方案。
- **[medium/bug]** `304` `--side-width` 是一个纯像素轨道，而 `sideWidth` 在 App.tsx 中可被拖到 720px 并持久化到 localStorage（`reading-notes-side-width`），同时本文件仅提供 1200px 一档断点。当用户手动展开侧栏（App 的自动收起只在跨过 1150px 阈值的那一刻触发一次）或窗口较窄时，固定轨道总和最大可达 `232 + 6 + 720 = 958px`，`minmax(0, 1fr)` 的阅读区会被压缩到接近 0，甚至整体溢出容器产生横向滚动/内容被裁。建议给该轨道加视口上限。
- **[medium/bug]** `310` 拖拽分隔条存在两个可访问性/健壮性问题：1) 轨道仅 6px 宽，且实际可见线只有 2px，命中区偏小，很难稳定抓住；2) 没有 `touch-action: none`，触摸板/触控设备上 `pointerdown` 后浏览器可能把手势判定为滚动并触发 `pointercancel`，而 App.tsx 的 `startSideResize` 只监听了 `pointerup`（没有 `pointercancel`），一旦中断 `document.body` 上的 `cursor`/`userSelect` 内联样式与 `pointermove` 监听会残留泄漏。CSS 侧至少应声明 `touch-action: none` 并用透明伪元素扩大命中区。
- **[medium/other]** `451` `outline: none` 去掉了默认焦点环，而 `:focus` 仅把边框从 `--line` 改为 `--line-strong`。在夜间主题下这对应 `#2b3037 → #3b414a`，几乎不可辨识，键盘用户无法确认焦点是否落在标签输入框上（WCAG 2.4.7 / 2.4.11）。此外这里用 `:focus` 而非 `:focus-visible`，鼠标点击也会触发。建议改用 `--accent` 边框或加 box-shadow 焦点环。
- **[low/maintainability]** `185` 该断点与 `src/styles/250-visual-upgrade.css:870-888` 的 `@media (max-width: 1180px)` 完全同名同选择器：250 里写的是 140px/150px，本文件加载更晚会把它们覆盖成 112px/128px，导致 250 的取值永久失效。同一断点分散在两个文件里互相竞争，属于典型的层叠陷阱。建议合并为单一来源（把最终值留在这里并从 250 删除，或反过来）。
- **[low/maintainability]** `307` 1) 收起右侧栏时左栏宽度从 232px 变成 228px，两者并无因果关系，会在折叠/展开瞬间造成左栏、阅读区整体 4px 抖动；2) 该规则与 `src/styles/230-pdf-inline.css:2-3` 完全重复（同选择器同声明），后续只改一处必然出现样式漂移。建议数值与 230 对齐（或抽成 `--nav-width` 变量），并删除其中一份重复定义。
- **[low/bug]** `341` 吸顶筛选条的背景只覆盖自身 padding 盒，`margin: 0 0 6px` 的 6px 间隙不在背景范围内，下方卡片从 `.notes-filters` 底下滚过时，标题/文字会透过这条缝隙闪现（穿帮）。另外 `background: var(--paper)` 是硬编码的语义假设，一旦笔记库容器换成 `--white` 卡片底，吸顶条就会与周围背景割裂。建议把底部间距并入 `padding-bottom`，或用伪元素向下延展背景。
- **[low/bug]** `560` 夜间主题对所有 `img` 一刀切降亮度：书封、概念卡插图、以及本身已经是深色底的图片都会被压暗，而且没有可豁免的选择器；同时 `filter` 会让元素生成新的包含块与层叠上下文，若将来出现绝对定位/混合模式的图片相关样式会被隐性影响。建议限定作用范围并提供豁免钩子。

### `src/styles/270-deep-components.css`（10 条）

- **[medium/bug]** `76` 本文件把 `.backup-actions` 纳入了统一按钮高度（32px）规则，但下面这一组「`.small` 收敛到 28px」的规则漏掉了 `.backup-actions`。实际 DOM 中确实存在这种组合（`SettingsDialog.tsx:1055`、`WebDavPanel.tsx:192/195` 都是 `ghost-button small`），于是设置/WebDAV 面板里的 small 按钮仍是 32px，而导入、发布、分享弹窗里同规格的 small 按钮是 28px，与本文件「同高、不参差」的收口目标相悖。
- **[medium/bug]** `82` 上面的收口给 `.backup-actions > button` 统一了高度，却没有像 `.import-actions/.publish-actions/.share-preview-actions` 一样允许换行。`WebDavPanel.tsx:191-205` 的 `.backup-actions` 里同时放了两个按钮 + 一个密码 input，设置面板宽度较窄时不会换行而是被压缩/溢出。建议一并纳入换行组。
- **[medium/bug]** `537` `.sk-note-title` 被裸类重复定义：这里（第 537 行）会把上面第 374 行的 `height: 15px` 全局覆盖成 16px，影响到的不只是本注释所述的「笔记栏加载」，还包括 `Skeleton.tsx:144` 里 `.library-note-top` 中的笔记骨架标题。按上下文意图（与 `.sk-note-card` 双列紧凑卡片同形）应当作用域收敛，否则后续任何人修改这一段的 16px 都会静默改变另一个视图的骨架高度。
- **[medium/maintainability]** `559` 这段 `.reader-skeleton` 基本是失效规则（dead CSS）：1）`max-width: 720px` 被 `Reader.tsx:1014` 上的内联 `style={{ maxWidth: style.maxWidth }}` 覆盖；2）`padding-top: 2px` 又被后加载的 `275-recent-additions.css:118`（同特异性、顺序更后）覆盖为 6px；3）`040-reader.css:529` 已有一份同名定义（padding-top: 40px）。同一选择器分散在三处且互相覆盖，极易让后续维护者改错地方。建议只保留一处权威定义，或在此注明仅为兜底。
- **[medium/maintainability]** `569` 两个问题：1）`.skeleton-line.kicker` 与 `.skeleton-quote` 在渲染层没有对应使用（阅读器骨架实际用的是 `skeleton-line skeleton-chapter-kicker`，见 `Reader.tsx:1016`），属于死选择器；2）`.skeleton-quote` 依赖 `040-reader.css:550` 定义的 `shimmer` 关键帧（跨文件隐式耦合），且本文件的 `prefers-reduced-motion` 降级块只覆盖了 `.sk-block`/`.sk-chart-bar`/`.map-skeleton-node`/`.sk-xhs-*`，如果这个选择器将来被启用，减弱动效偏好下仍会持续闪烁。建议删除死选择器；若保留，请改用本文件的 `sk-shimmer` 并加入 reduced-motion 组（顺带把分散在 4 处的 reduced-motion 块合并为一处，避免新增动画时漏登记）。
- **[low/bug]** `50` `100vw` 包含滚动条宽度，而实际可用视口在经典（非 overlay）滚动条下要更窄（Windows/Linux，以及 macOS 开启「始终显示滚动条」时）。再叠加本行同时启用的 `scrollbar-gutter: stable`（`.modal` 在 `070-dialogs.css` 中为 `overflow-y: auto`，确实生效），32px 的余量会被滚动条占掉一半，窄窗口下弹窗可能贴边甚至出现横向溢出。建议相对定位祖先取宽度（backdrop 已是 `inset: 0`），例如 `max-width: calc(100% - 32px)`。
- **[low/bug]** `110` 对照上面 `.import-head > div, .share-head > div { min-width: 0 }` 的写法，`.xhs-head` 只补了 h2 的 `overflow-wrap`，没有给子项加 `min-width: 0`，也没有 `flex-wrap`。`.xhs-head` 在 `180-pdf-xhs.css:147` 是 `space-between` 的不换行 flex 容器，窄窗口下标题虽然能折行，但右侧操作区（`XhsCarouselDialog.tsx:355` 起的按钮/切换）仍会被挤压变形，与本页收口目标不一致。
- **[low/performance]** `143` 骨架屏的流光靠动画 `background-position` 实现，这不是可合成属性，每一帧都会触发重绘。列表类骨架（如 6 张笔记卡 × 4 个块、内容列表、书架卡片）同屏会有数十个此类元素持续动画，加载期间主线程/绘制压力偏高，低端机型上可能出现掉帧。建议改为伪元素 + `transform: translateX` 动画，或对同一容器只保留一个动画层。
- **[low/maintainability]** `192` `sk-w-*` 系列工具类定义在所有组件类之前，而同特异性的后定义规则会覆盖它。实际已经踩到：`Library.tsx:208` 使用 `sk-w-75 sk-book-title`，本文件第 264 行的 `.sk-book-title { width: 78% }` 顺序更后，`75%` 被静默忽略。工具类放在组件类之后（或用 `.sk-block.sk-w-*` 提高特异性）才符合「工具类可覆盖组件默认值」的常规约定。
- **[low/style]** `485` 块注释的 `*/` 与选择器挤在同一行，与本文件其余段落（注释独占一行）风格不一致，容易被 prettier/stylelint 重排造成无谓 diff。建议换行。

### `src/styles/275-recent-additions.css`（6 条）

- **[high/bug]** `17` 这里把 `.chapter-rename` / `.chapter-delete` 无条件改成绝对定位 + `pointer-events: none`，但恢复可点击的选择器只覆盖 `.chapter-row`，会破坏另外两处复用同名 class 的地方：
1) `ChapterList.tsx:197` 的 `className="chapter-rename part-rename"` 渲染在 `.part-row` 内，而全项目没有任何 `.part-row { position: relative }`（`120-knowledge-map.css:352` 只有 flex），因此按钮会相对更外层的定位祖先（sidebar/滚动容器）落在 `top:50%; right:4px`，位置错乱；`120-knowledge-map.css:345` 的 `.part-row:hover .chapter-rename { opacity: 1 }` 只恢复透明度、不恢复 `pointer-events`，导致“重命名分篇”按钮永远不可点击。
2) `ChapterList.tsx:173` 的书签删除按钮同样使用 `chapter-delete`，`.sidebar-bookmark-row`（`180-pdf-xhs.css:485`）也没有 `position: relative`，且 `180-pdf-xhs.css:494` 同样只改 opacity → 书签删除按钮被绝对定位且无法点击。

建议把这套规则限定作用域（如 `.chapter-row > .chapter-rename, .chapter-row > .chapter-delete`），或为 `.part-row`、`.sidebar-bookmark-row` 补 `position: relative` 以及 hover/focus-within 下的 `pointer-events: auto`。
- **[high/other]** `45` 本条与上方 hover/focus-within 规则特异性相同（均为 0,3,0），且写在其后，因此对“当前正在阅读的章节”（`.chapter-row.active`）hover 也无效：opacity 恒为 0、`pointer-events` 恒为 none，用户无法对当前章节做重命名/删除；同时第 51 行的 `.chapter-row:hover .chapter-item { padding-right: 56px }` 仍会生效，出现“标题被压缩出 56px 空白却看不到图标”的错乱观感。对键盘用户而言，按钮仍在 Tab 序中但不可见，形成焦点黑洞。

建议排除 hover/focus 态，或调整声明顺序：
- **[medium/other]** `3` 注释写的是“1080 宽度下”，但这条规则并没有包在任何媒体查询里。由于 `src/styles.css` 中 275 是最后加载的一层，同特异性（0,1,0）下它会覆盖 `250-visual-upgrade.css:865` 在 `@media (max-width: 1200px)` 里设定的 `minmax(280px, 1fr)`，等于把响应式收窄规则彻底作废；在更窄的容器（分栏、小窗口，内容宽度 < 340px）里 `auto-fill + minmax(340px, 1fr)` 至少仍会生成一条 340px 的轨道，造成书架横向溢出。

建议加上媒体查询并使用百分比兜底：
- **[low/other]** `128` 新增的两个骨架块使用了 `animation: shimmer 1.4s infinite linear`，但没有配套的 `prefers-reduced-motion` 降级；项目既有做法是显式关掉骨架动画（见 `260-late-polish.css:426` 对 `.skeleton-card span` 的处理）。持续闪烁的动画对动效敏感用户不友好，建议沿用同一模式补齐。
- **[low/other]** `322` 本文件开头的分层说明是“命中区下限：图标按钮与复选框至少 24px”，但取色按钮只有 18×18，低于自身约定，也不满足 WCAG 2.5.8 的 24×24 最小目标尺寸（色点是圆点，视觉小但命中区应放大）。另外上面的 `.ui-checkbox { min-height: 24px }` 只约束了高度，无 label 时宽度仍可能小于 24px。

建议：
- **[low/other]** `341` `!important` 在这里是多余的：`.note-color-picker .note-color-clear` 特异性为 (0,2,0)，已高于 `.note-color-picker button` (0,1,1)，而本文件又是 `styles.css` 级联的最后一层。用 `!important` 强制背景透明还会连带屏蔽后续想加的 hover/active 背景反馈，属于可维护性隐患，建议去掉。

### `tests/pdf-viewer-smoke.js`（14 条）

- **[high/bug]** `12` `waitFor` 的返回值被丢弃后又重新 `document.querySelector('.book-card')` 取一次 DOM：两次查询之间存在竞态（列表重渲染/虚拟滚动时可能返回 null），直接 `.click()` 会抛出 `Cannot read properties of null`，报错信息完全丢失真实原因。另外上面的注释谈的是“PDF 封面”，而紧邻的断言只检查了 `.book-card` 存在，并未检查封面，注释与代码不对应。建议复用 waitFor 的结果并使用可选链。
- **[high/bug]** `32` “PDF 画布渲染”这条断言实际上是空过的：`<canvas>` 未显式设置尺寸时 `canvas.width` 默认为 300、`canvas.height` 为 150（见 `PdfOriginalView.tsx` 第 428 行，canvas 无条件渲染），所以 `canvas.width > 100` 在首次渲染真正发生之前就是 true，waitFor 立刻返回，CI 里没有 PDFKit/渲染失败时该用例依然通过。同时 `.inline-error` 只在等待之后检查一次，如果失败表现为 loading 常驻或渲染异常但 setError 晚到，就只会得到笼统的“等待超时”。建议把渲染完成、错误出现两者都放进同一个轮询里，fail-fast 输出真实错误文案。
- **[medium/other]** `16` 这次全局 `document.querySelectorAll('button')` 查找在当前实现下永远不会命中：「原版 PDF」入口只渲染在 `Reader.tsx` 的 `.reader-more-menu` 内（菜单未展开时 DOM 里根本没有该按钮），查看器标题处的「原版 PDF」是 `<strong>` 不是 button。因此这个变量初始恒为 undefined，属于死分支；而且用全局范围按文案匹配 button 一旦将来出现隐藏/重复节点（例如菜单常驻 DOM 或 `aria-hidden` 副本）会点到不可见元素，导致后续 `.pdf-viewer` 等待超时且原因难定位。建议直接限定作用域，并与下方菜单查找复用同一个 helper。
- **[medium/maintainability]** `16` 选择器强依赖本地化后的可见文案：`src/components/PdfOriginalView.tsx` 与 `Reader.tsx` 中这些按钮文字/aria-label 都走 `t('原版 PDF')`、`t('更多')`、`t('放大')`，而 `src/lib/locales/en.json` 已提供 “Original PDF” 等英文译文。一旦冒烟环境使用英文语言（或文案微调），脚本会以“找不到原版 PDF 按钮”这种误导性原因失败。建议给这些元素加稳定的 `data-testid`/非翻译属性作为选择依据，或至少同时匹配中英文案。另外 `document.querySelectorAll('button')` 是全文档范围查找，可能命中侧栏/其他区域的同名按钮，建议限定在阅读器容器（如 `.reader` / `.chapter-head-actions`）内。
- **[medium/bug]** `32` `canvas.width > 100` 这个断言实际上是恒真的：HTML canvas 元素的 `width` IDL 属性默认值就是 300（高度默认 150），而 `PdfOriginalView.tsx` 里 canvas 节点是无条件渲染的，只有真正渲染完成后才会被赋值为 `Math.floor(viewport.width * ratio)`。因此这个 `waitFor` 会在 PDF 还没渲染、甚至渲染失败时立刻通过，起不到“等待渲染”的作用，也让后面的结果字段 `canvas: \`${canvas.width}x${canvas.height}\`` 可能打印出 300x150 的假数据。建议改成等待渲染 effect 写入的内联样式（首次渲染才会设置 `style.width`），并在谓词里重新查询节点，避免拿到已卸载的旧引用。
- **[medium/bug]** `34` 两处问题：1）渲染失败是异步的（`doc.getPage`/`render` 抛错后才 `setError`，`.inline-error` 才挂载），这里只查一次，大概率查不到，真正的渲染异常会漏报，最终以“缩放超时”之类的误导性信息失败；2）`new Error(error.textContent)` 在文案为空时会抛出空错误信息，难以定位。建议把 inline-error 检查并入等待谓词，一旦出现立即抛出真实文案（带兜底）。
- **[medium/bug]** `38` 缩放校验用 `canvas.style.width !== beforeWidth` 有两个隐患：1) 若上一步的“渲染完成”判定没有真正等待首帧（见上一条），`beforeWidth` 会是空字符串 `''`，那么放大后只要 style 被写入就判为“缩放生效”，实际只证明了渲染发生过，没证明倍率变化；2) 只要 `viewport.width` 取整后与放大前相同（`Math.floor` 截断 + 极小步长 0.1，窄容器下差值可能不足 1px），断言就会误报超时。建议同时校验倍率文案 `.pdf-zoom` 从 100% 变化。
- **[medium/bug]** `38` 基线宽度可能在“首次渲染尚未发生”时采集（此时 `canvas.style.width` 为 `''`），随后的首次渲染本身就会写入宽度，于是 `waitFor(() => canvas.style.width !== beforeWidth)` 会在没有点击放大的情况下也成立，缩放断言变成假阳性。此外断言里复用了外层的 `canvas` 引用，若 React 重渲染替换了节点会一直读到旧值导致超时。建议在确认首次渲染完成后再采集基线，并在谓词里重新查询节点（或直接断言 `.pdf-zoom` 文本从 100% 变为 110%）。
- **[medium/bug]** `42` 与上一条配套：等待条件应同时包含倍率文案变化，否则在宽度取整无变化的场景下会误超时；另外该处直接访问 `canvas.style`，若 canvas 为 null 会抛 TypeError 而不是可读的失败信息。
- **[medium/maintainability]** `43` `cover: true` 是无条件硬编码的结论字段：脚本从头到尾没有对封面做任何断言（只等了 `.book-card` 存在），而上方注释明确说明 CI 可能没有 PDF 封面、会退化成文字封面。于是 `[exec] {"cover":true,...}` 这条日志（由 `electron/main.ts` 打印）会持续输出与真实情况无关的“封面已验证”结论，属于误导性结果。建议真实取值，或去掉该字段避免误读。
- **[low/maintainability]** `29` 本文件多次以中文文案字面量定位按钮（'原版 PDF' 出现 2 次、'更多' 1 次），而这些文案走的是 i18n key（`src/lib/locales/en.json` 中 “原版 PDF” → “Original PDF”）：一旦测试环境默认语言为英文，或后续文案微调，用例就会因“找不到按钮”失败。建议：1) 把重复的“按文案查 button”逻辑抽成一个 helper（参考 `tests/ui-smoke.js` 的 `topNav`）；2) 尽量改用 `aria-label` / `data-testid` 定位（文件内对“放大”按钮已经用了 `aria-label`，风格不一致）。
- **[low/bug]** `37` 错误文案措辞不准确：这里校验的是 PDF 的“页码”初始值，而不是章节，写成“第一章”会在失败日志里误导排查方向。另外 `throw new Error(...)` 丢失了实际值，建议带上 `pageInput.value`。
- **[low/other]** `37` 错误文案与断言内容不一致：这里校验的是页码输入框从第 1 页开始，文案写成“没有从第一章开始”（章/页混用），失败时会把人引向章节逻辑而非 PDF 分页。另外 `pageInput` 为空与取值不符共用一条信息，建议区分。
- **[low/test]** `43` `cover: true` 与 `zoom: true` 是无条件写死的常量，并没有真正验证：上方注释已说明 CI 里可能没有 PDF 封面（此时显示文字封面），但结果里仍然报 `cover: true`；缩放只要走到这一行就报 `true`。这会让 `[exec]` 日志误导排查方向。建议输出可观测到的真实信号。

### `tests/ui-smoke.js`（19 条）

- **[high/test]** `439` `closeOrganize` 为空时静默跳过，下一行 `waitFor(() => !document.querySelector('.organize-modal'))` 会在 6 秒后抛出「关闭整理目录」超时，掩盖真实原因（按钮缺失/aria-label 变更）。与文件其余「先 assert 再 click」的写法不一致，请改成显式断言。
- **[medium/test]** `1` 整个冒烟脚本的 IIFE 没有任何 try/catch：所有断言都只抛一句中文 message，一旦失败错误会以 renderer 侧的 Promise rejection 形式穿透到主进程 `executeJavaScript`，日志里既没有失败发生在哪一步（当前视图/上一步操作），也没有堆栈与 DOM 现场，定位成本很高。建议包一层 try/catch，用 `currentStep` 变量记录最近一步，失败时输出「步骤 + 断言信息 + `document.body` 关键类名列表」后再抛出，同时保证非零退出码可被 CI 读取。
- **[medium/bug]** `3` tests/ui-smoke.js 缺少测试基础设施：100+ 断言共享同一 throw，失败时没有步骤序号、当前视图、DOM 或 URL 状态；顶层没有 finally 关闭弹窗或还原设置；数据构造也没有隔离临时库、清理逻辑，且 createNote 与 saveLabArtifact 串行造成 IPC 开销。建议引入 step 包装器、结构化失败信息、finally 清理；显式断言临时或 demo 环境，批量写数据并控制总超时。
- **[medium/test]** `35` `waitFor` 在超时前必然返回真值，因此紧随其后的 `assert(Boolean(shell), ...)` 永远成立，是恒真断言，给了“已校验渲染”的错觉。同类问题还有 `assert(Boolean(active), '方向键没有选中结果')`、`assert(wechatButton, '划线入口没有微信读书导入')`、`assert(xhsPreview, '小红书图文没有生成预览图')`——这些值都来自 `waitFor`。另外脚本从未校验 `window.api` 是否注入，第一次 `window.api.listBooks()` 若 preload 失败会抛出 “Cannot read properties of undefined”，与真实原因无关。建议删除恒真断言，改为断言 `waitFor` 结果的具体属性，并在开头显式检查注入。
- **[medium/test]** `80` 用固定 `delay` 代替条件等待是典型的竞态来源：这里假定 200ms 内顶栏已重渲染出全部入口，但 `topNav('知识地图')`、`.compose-view` 挂载、`.chapter-item` 刷新都依赖渲染耗时；慢速 CI（脚本总预算仅 120s，超时即被 SIGKILL，日志只剩“超时”二字）会随机失败。同类还有 `await delay(100)`、`await delay(250)`（划词高亮落库）、`chapterItems[1].click(); await delay(350)`、`await delay(60)`（地图搜索）。建议一律换成基于状态的 `waitFor`（例如等待顶栏出现“知识地图”按钮、等待 `.reader article` 内容变化、等待 `listChapterMarks` 数量增加），并核对所有 waitFor 最坏耗时之和是否小于 harness 超时。
- **[medium/bug]** `94` 这里把容器节点缓存后用于后续轮询/断言（同样的写法还有 `podcastPane.querySelector('.lab-result .lab-markdown')`、`xhsModal.querySelector('.xhs-coverage')`、`settingsModal.textContent`、`organizeModal.querySelectorAll`、`importModal.querySelector`）。React 组件在异步数据回来时若发生卸载重挂（key 变化、modal 重渲染），缓存的引用会变成游离节点，`querySelectorAll` 永远返回 0，表现为“等待超时”而不是真实缺陷，极难排查。建议每轮从 `document` 重新查询，或在轮询前加 `assert(document.contains(planDialog), '弹窗已重渲染，引用失效')`。
- **[medium/bug]** `139` tests/ui-smoke.js 多处直接假设 API 返回值结构：saveLabArtifact、openBook、deleteContent、getSettings、getReadingPlan 可能返回 undefined、空对象或字段缺失，脚本直接取 .id、.done.length、qwenTtsVoiceA 会抛 TypeError，把保存失败变成崩溃。建议统一校验返回值和必要字段，失败时抛出带接口名或响应结构的错误；将手写轮询抽为 waitForAsync。
- **[medium/maintainability]** `148` “按中文文本找按钮”的写法在文件里重复了约 20 次（`更多` 入口更是被查找了 3 次），且这里用 `document.querySelectorAll('button')` 全文档扫描：弹窗、其他视图、甚至刚打开的 `.topbar-more-menu` 里的同名按钮都会被命中，存在误点不可见元素导致后续 waitFor 超时的风险。建议抽公共 helper 并限定作用域。
- **[medium/maintainability]** `181` 魔法值散落在流程里：每页 12 条、`>= 3` 个书架按钮、`>= 8` 个划词按钮、`.rename-modal input length === 2`、`.import-pane input[0]/[1]` 位置式取字段、`'龙安灵心 · 女声'` 与 `'longanlingxin_v3.1'`（供应商音色名/ID）、`index === 7` 对应 `生成内容 8`、`timeout = 6000`。分页大小或供应商文案一变就会成片失败，而且位置式索引在字段顺序调整时会静默把作者写进书名。建议把这类业务常量集中到文件顶部命名常量，并优先用 `aria-label`/`data-testid` 定位字段而不是 DOM 顺序。
- **[medium/bug]** `248` 这两处无障碍全量扫描过宽，容易产出误报：① `!image.alt` 会把 `alt=""`（WCAG 推荐的装饰图写法）判成缺失 alt；② 按钮只认 `textContent`/`aria-label`/`title`，忽略 `aria-labelledby`、包裹的 `<span>` 文本之外的 `value`，且遍历的是全 document，包含隐藏容器/已卸载面板里的按钮。返回值里的 `a11yViolations: a11y.violations.length` 也统计了全部等级，而断言只卡 critical/serious，读数容易误导。建议：alt 检查改为 `!image.hasAttribute('alt')`，按钮检查限定在当前可见视图（`offsetParent !== null`）并纳入 `aria-labelledby`，返回对象里改为记录 seriousViolations 数量。
- **[medium/test]** `385` 两处章节切换都是「条件跳过 + 固定 delay(350)」的软断言：① `if (chapterItems.length > 1)` / `if (firstChapter)` 在不满足时静默跳过，后续 `.note-card`、`.chapter-html p` 之类的断言仍可能通过（读到的是上一个章节的残留 DOM），实际覆盖被悄悄削弱；② 靠 `delay(350)` 而不是等待状态落库，存在真实竞态——后面紧接着 `openBook(book.id)` 取 `noteChapterId` 来校验笔记写库，如果阅读进度是防抖保存的，`currentChapterId` 可能仍是上一章，导致 `chapterNotes.some(...)` 报「笔记编辑没有写入数据库」的假故障。建议断言章节数并 waitFor 正文/进度真正切换完成（例如轮询 `window.api.openBook` 的 `currentChapterId` 等于期望章节）。
- **[medium/bug]** `405` `previewNoteButton` 只做了存在性断言却从未点击，下一行直接 `waitFor(() => document.querySelector('.note-editor-preview'))`。也就是说“Markdown 预览入口”这条链路实际上没有被验证：若预览是按需开启，这里会挂到超时并报出误导性的“笔记 Markdown 预览”失败；若预览默认开启，那这个按钮断言没有覆盖任何行为。应在等待预览前显式 `previewNoteButton.click()`（或注释说明预览默认展开、并改为点击切换）。
- **[low/test]** `55` 该换行校验对不可见元素同样通过：`display:none` 或未渲染的按钮 `getClientRects()` 返回 0 个矩形，`<= 1` 恒真，等于“界面没渲染出来也算通过”。同理后面的 `unnamedButtons`/`imagesWithoutAlt` 也是对全量 DOM 的静态统计，不校验可见性。建议同时要求按钮有可见尺寸，并在无可见按钮时直接失败。
- **[low/performance]** `115` 同一个循环里 `createNote` 与 `saveLabArtifact` 互不依赖，却是串行 await，35 轮共 70 次 IPC 往返；整个冒烟脚本还受 `scripts/test-ui.mjs` 的 120 秒 SIGKILL 预算约束。建议每轮用 `await Promise.all([...])`（或按 5~10 条分批并行）造数据，可稳定省掉数百毫秒到数秒。
- **[low/style]** `121` 嵌套三元违反规范（`a ? b : c ? d : e`），建议改为查表：`const TAGS = [['专注'], ['环境'], ['习惯']]` + `tags: TAGS[index % 3]`。另外这里的 35 条数据与后面的硬编码断言强耦合：`index === 7` 才写入「独特词条」，而内容库搜索断言写死了「生成内容 8」，笔记筛选又写死 `length === 12`（分页大小）。这些隐含约定没有任何注释，改一处就会静默破坏另一处，请在循环上方注释说明「第 8 条=独特词条、页大小=12」的对应关系，或把 PAGE_SIZE/唯一标记词提取为常量复用。
- **[low/style]** `121` 嵌套三元表达式违反项目规范（不允许嵌套三元），可读性也差。建议提取为常量数组按下标取值。
- **[low/maintainability]** `574` 「在某个容器里按 label 找按钮」这一模式在本文件中重复了十余次（`.topbar button`、`.book-action-buttons button`、`.chapter-head-actions button`、`.content-actions button`、全局 `button` …），而 `topNav()` 里已经封装过同样的逻辑，这里又手写了一遍「找『更多』→ 点开 → 轮询菜单项」（`moreForCore` / `moreNav` / `composeNav` 三处）。建议抽 `findButton(label, root = document)` 与 `openMoreMenu()` 两个工具函数，标签文案（『更多』『关闭』『导入』等）集中成常量表，否则选择器或文案一改需要在全文件逐处同步。
- **[low/performance]** `610` 在 8 秒超时里以 80ms 间隔轮询 `document.body.innerText`，每次读取都会强制整页布局/重排（本用例此刻文档已含书架 + 大量笔记/内容行），代价很高。建议先定位到承载书名/书名的具体容器再断言，或改用 `.book-card` 文本匹配（`querySelectorAll('.book-card')` + `textContent`），避免整页 innerText 反复计算。
- **[low/test]** `756` 断言只拦截 `critical`/`serious`，但返回给主进程日志的汇总数字是全部 `a11y.violations.length`，两者口径不一致：CI 里会看到 “a11yViolations: 5” 却显示 PASSED，moderate/minor 问题被静默吞掉。建议同时输出 `serious: seriousViolations.length` 与 `minor: a11y.violations.length - seriousViolations.length`，让日志可解释。

### `tsconfig.json`（7 条）

- **[medium/maintainability]** `2` 本文件的 compilerOptions 与 `tsconfig.node.json` 几乎逐行重复（target/module/moduleResolution/strict/noUnused*/skipLibCheck/esModuleInterop/allowSyntheticDefaultImports/resolveJsonModule/isolatedModules/noEmit），而 `tsconfig.test.json` 已经采用 `extends` 复用本文件。这种“复制式”配置极易漂移：后续新增严格项（如下述 `noUncheckedIndexedAccess`）时只改一处，主进程与渲染层的校验标准就会不一致，SQLite/IPC 相关的类型漏洞可能在渲染层被拦住、在主进程被放过。建议抽出 `tsconfig.base.json`（或让 `tsconfig.node.json` `extends` 本文件），仅在各自文件中保留 `lib`/`types`/`jsx`/`include` 等真正差异项。
- **[medium/bug]** `8` 仅开启 `strict` 对本项目的核心风险面仍不够：`shared/` 与渲染层里大量处理来自 SQLite 行记录、AI provider JSON 响应、EPUB/Readwise/Kindle 导入解析的索引访问与可选字段，`obj[key]` 返回类型仍被推断为非 undefined，越界/缺字段时会在运行时抛出并可能导致用户笔记、章节草稿的写入被静默截断。建议在 `strict` 基础上补充 `"noUncheckedIndexedAccess": true`（数组/Record 索引返回 `T | undefined`）与 `"exactOptionalPropertyTypes": true`（区分“缺字段”与“显式 undefined”，对 IPC 载荷合并、sync merge 逻辑尤其有效）。可先在本文件开启并逐项目修复，注意 `tsconfig.node.json` 需同步开启以免主进程漏检。
- **[medium/maintainability]** `19` `include` 只覆盖 `src` 与 `shared`，而仓库根目录存在 `vite.config.ts`（`pnpm build:renderer` 实际依赖它），它不属于 `scripts/`，因此三份配置（tsconfig.json / tsconfig.node.json / tsconfig.test.json）都不会对它做类型检查。结果是构建配置里的类型错误（别名、插件参数、`build` 选项写错等）只能在 `vite build` 阶段以难以定位的方式暴露，`pnpm typecheck` / `pnpm verify` 无法拦截。建议把根级 TS 配置文件纳入检查范围。
- **[low/maintainability]** `2` 本文件与 tsconfig.node.json 中的 `compilerOptions` 高度重复（target / module / moduleResolution / strict / noUnusedLocals / skipLibCheck / isolatedModules 等），但 tsconfig.node.json 并未 `extends` 本文件（只有 tsconfig.test.json 继承了）。后续在本文件新增或调整严格度开关时，主进程侧配置很容易静默漂移，出现“渲染进程严格、主进程宽松”的不一致检查基线。建议抽出 `tsconfig.base.json` 让三者共同继承，仅在各自配置里覆盖 `lib` / `types` / `include`。
- **[low/other]** `4` `target`/`lib` 设为 ES2022 落后于实际运行时：本项目 renderer 由 Electron 44 的 Chromium 承载，天然支持 ES2023/ES2024 标准库。以 `lib: ["ES2022", ...]` 检查时，使用 `Object.groupBy`、`Array.fromAsync`、`Promise.withResolvers`、`RegExp` `v` 标志等运行时完全可用的 API 会直接报“不存在该属性”，容易被改写成 `as any` 绕过类型系统（尤其在 EPUB/clippings 解析、图谱布局等代码中）。由于 `noEmit: true` 且产物由 Vite/esbuild 生成，这里提升 lib 不会带来兼容性问题。
- **[low/other]** `8` 已开启 `strict`，但缺少对本地数据/导入解析链路最有价值的两项：`noUncheckedIndexedAccess`（数组/对象下标访问返回 `T | undefined`，可提前暴露 EPUB/MOBI/Kindle clippings 解析、章节切分、合并策略中的越界与 undefined 取值崩溃）与 `noImplicitOverride`（组件/Provider 继承重写时的拼写错误）。这些开关会一次性暴露存量告警，建议单独一个 PR 打开并配合 `shared`/`src/lib` 逐步收敛。
- **[low/bug]** `15` `isolatedModules` 只强制“类型再导出必须写 `export type`”，但普通的 `import { SomeType } from "./x"` 仍会被 TS 认为合法；Vite 的构建实际由 esbuild 完成，它按单文件转译、无法判断某个具名导入是否为纯类型，一旦配合 `sideEffects`/ barrel 文件（`src/lib` 常见 index 汇总）就可能把类型导入降级成运行时导入，触发 “does not provide an export named ...” 之类的加载期错误。建议补充 `"verbatimModuleSyntax": true`，强制所有纯类型导入写作 `import type`，让 tsc 校验与 esbuild 的转译语义完全对齐（该选项与 `isolatedModules` 兼容，并隐含 `allowSyntheticDefaultImports`）。

### `tsconfig.test.json`（4 条）

- **[medium/bug]** `4` 环境上下文混用风险：本文件 extends ./tsconfig.json，而基线是为渲染进程准备的（lib 含 "DOM"、"DOM.Iterable"，types 为 vite/client）。此处再叠加 "node"，并把 "electron"（主进程）与 "src"（渲染进程）同时纳入 include，会让两种互斥的运行环境在同一份 program 里同时可见：
- 主进程代码里误写 `window`/`document`/`localStorage`（如 electron/ 下的 IPC handler、SQLite/导入模块）在本配置下不会报错，但主进程运行时没有这些全局对象，属于运行时才暴露的崩溃；
- 渲染进程代码里误用 `process.env`/`Buffer`/`__dirname`/`require` 同样能通过这里（打包进 dist-electron 后由 esbuild 静默 polyfill 或留空），但 renderer 在 contextIsolation/sandbox 下实际取不到，属于 Electron IPC 边界隐患。
注意 tsconfig.node.json 已用 `lib:["ES2022"]`（无 DOM）正确约束了 electron/shared，因此同一批源码在两套上下文里被检查，测试这套的宽松结果容易掩盖真实问题。建议把跑在 node:test 的主进程/共享层测试交给独立的 node 上下文配置（例如 extends tsconfig.node.json，仅 include "tests"），本文件只负责需要 DOM 的 src/组件测试。
- **[low/documentation]** `5` 隐性覆盖缺口：`tests` 目录下的 `ui-smoke.js`、`pdf-viewer-smoke.js` 等 `.js` 文件，由于本配置（及基配置）未开启 `allowJs`，实际不会进入 program，也就完全不在 `pnpm typecheck` 的保护范围内；而 `"types": ["node","vite/client"]` 又决定了本配置下只有这两个包的全局声明会被自动注入。建议在文件中显式声明排除意图或补充说明，避免后来者误以为 `tests/**` 全量被类型检查。若确需检查这些脚本，应为其单独配置 `allowJs`+`checkJs`（注意它们运行在 Electron 渲染进程，依赖 `window.api` 等注入全局，不能直接复用本配置的 lib/types）。
- **[low/performance]** `7` include 与另两份配置高度重叠：src/shared 已由 tsconfig.json 检查，electron/shared 已由 tsconfig.node.json 检查，而 package.json 的 `typecheck` 会串行跑这三个 program，导致同一批源文件被解析、检查三遍（verify 耗时线性放大），并且由于上下文差异可能对同一文件报出互相矛盾的错（例如主进程源码在本配置带 DOM 可通过，在 node 配置下报 `window` 未定义）。
其实测试文件里 import 的 src/electron/shared 模块会被 TS 自动纳入 program，无需显式 include；建议 include 收敛为 `["tests"]`（配合上一条拆出 node 上下文配置），或改用 project references（`composite` + `references`）复用检查结果。另外 `"noEmit": true` 与基线及命令行 `tsc --noEmit -p` 三处重复，可删除该冗余项。
- **[low/performance]** `7` `src`、`shared`、`electron` 三个目录在此处被重复纳入类型检查：它们已分别由 tsconfig.json（`src`+`shared`）与 tsconfig.node.json（`electron`+`shared`+`scripts`）覆盖，而本文件唯一消费方就是 `pnpm typecheck` 里的第三次 `tsc` 调用。加上 TypeScript 本来就会顺着 tests 里的 `import ... from '../electron/...'`、`'../src/...'` 自动把这些模块拉进 program，因此显式列出来只会让同一批源文件在一轮 typecheck 中被完整检查 2～3 遍（tests 目录有 90+ 个用例文件，CI 耗时明显放大）；此外用带 `DOM` lib 与 `vite/client` 全局声明的本配置去检查 electron 主进程代码，得到的检查结果与 tsconfig.node.json（纯 ES2022 + node types）并不等价，同一份主进程代码在两个配置下报错不一致，后期排错时容易误判。建议 include 只保留 `tests`（其余被 import 的文件自然会被检查）。

### `vite.config.ts`（3 条）

- **[medium/maintainability]** `7` 开发端口 5173 在三个地方重复硬编码：本文件、`scripts/dev.mjs` 中的 `vite --port 5173 --strictPort`（CLI 参数优先级高于配置文件，会直接覆盖此处设置），以及 `index.html` 的 CSP `connect-src ... ws://localhost:5173 http://localhost:5173`。这带来两个隐患：1) 只改本文件的端口在 `pnpm dev` 下完全不生效（配置形同失效），容易误导排查；2) 若某天绕过 CLI 改了端口，HMR websocket 会被 CSP 直接拦截，表现为热更新静默失效而无明显报错。另外本地优先应用的数据（笔记/SQLite）敏感，建议显式绑定 127.0.0.1，避免 host 语义变化后开发服务器意外监听局域网。
- **[low/maintainability]** `4` 该配置文件不在任何 tsconfig 的 include 范围内（tsconfig.json → src/shared；tsconfig.node.json → electron/shared/scripts；tsconfig.test.json → tests/src/shared/electron），因此 `pnpm typecheck` 不会检查它。Vite 对拼写错误或未知的顶层配置项不会报错，只会静默忽略，这类问题（例如 `build: { outDirc: 'dist' }`）无法在 CI 中被发现。建议把 `vite.config.ts` 加入 tsconfig.node.json 的 include，使配置项得到类型校验。
- **[low/documentation]** `5` `base: './'` 是 Electron 打包后由主进程以 `file://`（loadFile）加载 `dist/index.html` 的必要前提，改成 `'/'` 会导致产物资源路径变为文件系统绝对路径而白屏，但这个关键约束在代码里没有任何说明，后续贡献者很容易“规范化”掉它。同时 `build: { outDir: 'dist', emptyOutDir: true }` 中这两项均为 Vite 默认值（outDir 默认 `dist`，outDir 位于 root 内时 emptyOutDir 默认 true），属冗余声明。建议为 base 补一行说明性注释，并删掉冗余默认值或注明是刻意显式约束。
