# low/performance 待修：electron（21 条）

## 1. `electron/ai/models.ts:67`

```
const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)
```

**响应体无大小上限**：`response.text()` 会把整个响应体读入内存后才截断 160 字符；同理下方 `response.json()` 会完整缓冲并全量去重/排序，异常或恶意端点（几十万条模型、几十 MB 体）会造成为主进程内存与 IPC 负载压力。建议限制读取字节数（如按 `content-length` 预检 + 流式截断），并对最终列表做上限（如最多 500 条 + 提示“已截断”）。

## 2. `electron/ai/note-images.ts:139`

```
if (useVision && used < max) {
      const compressed = await compressImage(image.dataUrl, signal)
```

循环内逐张 `await compressImage(...)`（最多 8 张，每张都要等原生模块加载 + 解码 + 编码），整章图片预处理串行耗时明显；而且既不检查 `signal.aborted` 也不 break，取消后会继续把剩余图片对象全部走一遍。建议：先 `filter` 出需要压缩的候选（`useVision && used < max`），用 `Promise.all` 并行压缩（预算分配在拿到结果后再按顺序串行结算），并在 `signal.aborted` 时提前 break。另外 `if (useVision && used < max)` 中的 `max` 语义（跨章节共享的剩余配额）与内部 `used` 计数耦合，值得补一行注释说明。

## 3. `electron/ai/notes-cache.ts:172`

```
names = (await readdir(dir)).filter((name) => name.endsWith('.json'))
```

清理时只筛选 `.json`，而写入失败/进程崩溃残留的 `*.tmp` 文件永远不会被删除，长期使用会在 userData 里持续堆积（这正是本函数想避免的膨胀）。顺带这里 `removed += 1` 在 `unlink` 失败时也会累加，返回值虚高，调用方无法据此判断真实释放量。

## 4. `electron/ai/notes-prompts.ts:32`

```
const language = detectSourceLanguage(args.chapterText)
```

每个 chunk 生成提示词都会经由 `condensePrompt` 调用一次 `languageDirective`，而它对整章文本重复做 12k 采样 + 5 次全局正则 `match`（每次都分配一个完整匹配数组，再取 length）。同一章的分块数往往是几十，判定结果必然相同，这部分是纯重复开销。建议由调用方（generateChapterNotesInner）按 chapterText 计算一次并把结果传进来，或在此处加一个以文本引用为键的模块级 memo（WeakMap）。

## 5. `electron/ai/notes.ts:351`

```
const persistCheckpoint = (): void => {
    checkpointWrite = checkpointWrite
      .then(() => writeNotesCheckpoint(args, checkpoint))
      .catch(() => undefined)
  }
```

每个 chunk 成功都会 `persistCheckpoint()` 排队一次全量写盘：`writeNotesCheckpoint` 会把整个 checkpoint（长章可达数百 KB）序列化并 rename 一次，串行链上的写入次数与内容长度同时增长，呈 O(n²) 的磁盘/CPU 开销，末尾 `await checkpointWrite` 还要等队列排空。建议做写合并：已有 pending 写入时只置 dirty 标志，完成后再补写一次；或按时间/条数节流。

## 6. `electron/ai/tutor.ts:95`

```
abortSignal: AbortSignal.timeout(90_000),
        output: Output.object({ schema: chatOutputSchema }),
```

不支持外部取消：超时时间是内部生成的 `AbortSignal.timeout(90_000)`，调用方（IPC 层）无法传入自己的 AbortSignal。当用户在 ChatPanel 里点「重新生成」时，旧请求不会被中止，会继续跑完并持续向主进程计费，同时向已失效的 requestId 发送 delta。建议给 `askChapter`/`evaluateExplanation` 增加可选 `signal` 参数并与内部超时组合（如 `AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])`）。

## 7. `electron/app-lock.ts:17`

```
const actual = crypto.scryptSync(passcode, record.salt, 64)
```

在主进程里使用同步的 `scryptSync` 会阻塞 Electron 主进程事件循环（默认 N=16384/r=8/p=1，单次约 50~150ms 且占用 ~16MB 内存）。该函数被 `app:verify-lock` IPC handler 直接调用，解锁期间窗口的所有 IPC/生命周期事件都会被卡住；如果配合失败退避循环调用，卡顿会被放大。建议改为异步 `promisify(crypto.scrypt)`（并把 `verifyAppLock` 及 `verifyAppLockPasscode`、IPC handler 链路改为 async），以保持主进程响应。

## 8. `electron/book-translate.ts:138`

```
if (args.signal.aborted) return
        const { translatedAt } = saveChapterTranslation(chapter.id, result.html, result.text)
```

取消时直接丢弃刚刚拿到的完整译文：`await translateChapter(...)` 已经消耗了完整的模型输出与费用，这里 `return` 却不落库，导致用户“暂停后继续”时本章要从头再翻译一次（双倍成本）。建议仅在取消时仍保存已完成的结果（或至少在返回前保存），让已付费的工作不被浪费。

## 9. `electron/db-books.ts:535`

```
for (const flag of flags) {
      const row = conn
        .prepare('SELECT book_id, hidden, kind, reason, classified_by FROM chapters WHERE id = ?')
        .get(flag.chapterId) as unknown as CurrentChapterRow | undefined
```

批量应用章节标记时在循环内反复 `prepare`（SELECT 与 UPDATE 各编译一次/条），标记数量大时（整本 EPUB 可达上千章）开销明显。建议把两条语句提到循环外，只 `run`/`get`。

## 10. `electron/db-content.ts:346`

```
const total = Number(
    (database().prepare(`SELECT COUNT(*) AS total ${from}`).get(...params) as { total: number } | undefined)?.total ?? 0,
  )
```

两点可改进：1) 这段 FROM/JOIN 与 `contentSelect()` 完全重复，且已经出现行为分叉（`contentSelect` 供 getContent/listContentVersions 使用，此处独立维护），建议复用 `contentSelect()` 再拼 WHERE，避免后续改一处漏一处；2) COUNT 查询无需带两个 LEFT JOIN（主键关联不会放大行数），去掉 JOIN 可让 `idx_lab_artifact_versions_content` 更有效地参与统计；同时 `SELECT a.*` 会把整篇 `content` 文本（最大 300 行）读出并通过 IPC 传给渲染进程，列表场景建议只取摘要字段。

## 11. `electron/db-notes.ts:474`

```
conn.prepare('UPDATE notes SET tags = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), now, row.id)
      conn.prepare('DELETE FROM note_embeddings WHERE note_id = ?').run(row.id)
```

循环体内每次都 `prepare`，SQLite 语句编译开销会随笔记数量线性放大；两条语句应提到 `for` 之外复用（`const updateStmt = conn.prepare(...)`、`const deleteStmt = conn.prepare(...)`）。另外该函数把全库 notes 的 id+tags 一次性读入内存再逐行 UPDATE，笔记量大时耗时/内存明显，可考虑在 SQL 侧用 tags LIKE 预过滤或分批处理。

## 12. `electron/db-notes.ts:997`

```
for (const note of validated.data) {
      insert.run(
        crypto.randomUUID(),
        chapterBookId(chapterId),
```

`chapterBookId(chapterId)` 在循环内每条笔记都执行一次查询（函数末尾返回时还会再查一次），但结果对同一 chapterId 是恒定的，属于典型 N+1。建议在 `BEGIN IMMEDIATE` 之前解析一次 `const bookId = chapterBookId(chapterId)`（顺带完成章节存在性校验）并复用。

## 13. `electron/diagnostics.ts:132`

```
const archive = zipSync(files, { level: 6 })
```

本函数是同步实现（多次 `readFileSync` + `zipSync`），却被 `ipc.ts` / `main.ts` 直接调用并写入磁盘；在数据目录较大时会长时间阻塞 Electron 主进程事件循环，导致窗口卡顿、其他 IPC 请求排队。建议改用 fflate 的异步 `zip()` 并把读文件改为 `fs.promises`（或至少分块让出事件循环），让 IPC handler 变成异步。

## 14. `electron/eval-real.ts:110`

```
const book =
    listBooks().find((item) => item.chapterCount >= 5 && item.noteCount > 0) ??
    listBooks().find((item) => item.chapterCount >= 5)
```

`listBooks()` 被调用两次，各执行一次全表查询并构造完整对象；两个 `find` 谓词也存在包含关系（第二个是第一个的放宽版）。建议只取一次列表复用，同时把 `chapterCount >= 5` 这样的魔法数与上面的 limit 常量统一。

## 15. `electron/ipc.ts:1776`

```
return new Uint8Array(await fs.readFile(record.filePath))
```

整本原始 PDF 一次性读入内存，再复制一份 `Uint8Array` 通过结构化克隆返回渲染进程：对一个 200MB 的书就是约 400MB 峰值内存，而且该 handler 没有并发/大小限制，多本书预览时可叠加。

建议按需返回：对 PDF 场景考虑用 `net`/自定义 `file://` 协议或 `protocol.handle` 流式提供，或分块读取（渲染进程带 Range 请求）；若必须整体返回，至少在 `record` 上给出大小上限并在超出时提示用户。

## 16. `electron/parsers/docling.ts:106`

```
child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
```

同上，stderr 也无上限累积，而调用方只用到 `slice(-1200)`。Python traceback + 进度噪声在失败场景可能达数 MB，建议只保留尾部固定窗口。

## 17. `electron/parsers/highlights.ts:138`

```
export function parseHighlightsFile(text: string, filename: string): HighlightEntry[] {
```

`parseHighlightsFile` / `groupHighlights` 是纯同步 CPU 操作，而它被主进程的 `importHighlightsFile` 直接调用（`electron/import.ts:401`）。Readwise 全量导出和包含大量划线的 My Clippings.txt 常见为几 MB 到十几 MB，逐字符扫描 + 多次全量 `split`/`replace`/正则回溯会长时间阻塞主进程事件循环，导致 IPC 心跳、窗口菜单和其他任务的导入进度回调全部卡住（macOS 上表现为应用无响应）。建议至少参加进度分片（setImmediate 分块）或移到 worker_threads 执行，并向渲染端回报进度。

## 18. `electron/parsers/pdf-vision.ts:346`

```
// 串行模式需要上一页正文；分批只影响渲染，跨批仍能延续表格和代码块。
        let previous = ''
        for (let start = 0; start < pageNumbers.length; start += VISION_BATCH_SIZE) {
          const batch = pageNumbers.slice(start, start + VISION_BATCH_SIZE)
          const images = await loadBatchImages(batch)
```

串行（maintainFormat）模式下 `loadBatchImages` 会一次性把整批 120 页的 base64 data URL 全部读进内存，随后要串行跑最多 120 次、单次超时 180s 的模型调用，也就是说这 60–100MB 的图片数据会长时间常驻主进程内存。建议把渲染/读取窗口缩小（例如每 20 页一组），或改成按页惰性读取（`readRenderedImages` 传单页）。

## 19. `electron/parsers/text-book.ts:211`

```
const text = htmlToText(root.html() ?? '')
    if (text.trim().length >= 20) {
      chapters.push({ title: fallback, text, html: sanitizeChapterHtml(root.html() ?? '') })
```

兜底分支对整本书调用了两次 `root.html()`（两次完整序列化，大文件开销明显）；另外 `flush()` 里 `/\/img\b/i.test(section.html)` 是在 `sanitizeChapterHtml` 之后做的，若清洗策略变化（如去掉外链 img）会让“纯图章节”被误判为空而丢弃。建议缓存 `const raw = root.html() ?? ''` 复用，并把 `hasImage` 判定改为基于清洗前的节点集合（如 `nodes.some(...)`）。

## 20. `electron/parsers/url.ts:89`

```
const bytes = Buffer.from(await response.arrayBuffer())
```

图片体积上限只是「事后校验」：`await response.arrayBuffer()` 会先把整个响应体读进内存，若服务器不返回 `content-length`（或返回值造假），单张图片可远超 `MAX_IMAGE_BYTES`；4 个并发 worker 各自持有一个缓冲区，峰值内存可远高于 `MAX_IMAGE_TOTAL`。建议改为分块读取并在累计超限时主动 abort/cancel。

## 21. `electron/preload.ts:386`

```
ipcRenderer.invoke('books:file', bookId).then((bytes: Uint8Array) => new Uint8Array(bytes)),
```

`new Uint8Array(bytes)` 会把整本原始 PDF 的字节再复制一份。Electron 的 invoke 返回值走结构化克隆，到渲染进程已是独立的 `Uint8Array`，这次额外拷贝对上百 MB 的 PDF 会直接使渲染进程峰值内存翻倍（且该 Buffer 还先经 IPC 序列化过一次）。此外这是全文件唯一没有显式 `as Promise<T>` 标注的 invoke 封装，风格不一致。若只是为了保证类型收敛，可写成带判空的窄化：`ipcRenderer.invoke('books:file', bookId) as Promise<Uint8Array>`，或至少在 `bytes` 为空时抛可读错误而不是构造出长度 0 的数组。

