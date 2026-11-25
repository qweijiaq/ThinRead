# 待修清单：electron（74 条，critical 2）

## 1. [critical/bug] `electron/db-books.ts:236`

```
conn.prepare('UPDATE notes SET book_id = ? WHERE book_id = ?').run(target.id, sourceId)
      conn.prepare('UPDATE note_trash SET book_id = ? WHERE book_id = ?').run(target.id, sourceId)
      conn.prepare('UPDATE chapter_trash SET book_id = ? WHERE book_id = ?').run(target.id, sourceId)
      conn.prepare('DELETE FROM books WHERE id = ?').run(sourceId)
```

数据丢失风险：`reader_marks`、`bookmarks`、`reading_positions` 的 `book_id` 都是 `REFERENCES books(id) ON DELETE CASCADE`。合并时只迁移了 notes / note_trash / chapter_trash，没有迁移这三张表，`DELETE FROM books WHERE id = sourceId` 会把源书的划线、书签、阅读位置连同笔记向量一起级联删除，而章节本身已经搬到了目标书——用户的标注被静默销毁且无法恢复。

## 2. [critical/security] `electron/parsers/url.ts:112`

```
const response = await fetch(url, {
    redirect: 'follow',
```

SSRF 防护不完整（可被绕过）：
1. `redirect: 'follow'` 由网络层自动跟随重定向，而这里完全没有校验最终地址（`response.url`）。恶意公网页面只要 302 到 `http://127.0.0.1:…`、`http://169.254.169.254/…` 即可让主进程代为访问内网/云元数据，并把响应正文回显给用户，属典型 SSRF。建议 `redirect: 'manual'` + 逐跳校验 Location（限 3~5 跳）。
2. `AbortSignal.timeout(TIMEOUT_MS)` 不覆盖响应体读取，超大响应会在 `response.text()` 处全量入内存（见另一条建议）。

## 3. [high/bug] `electron/ai/classify.ts:129`

```
if (/(扫码|二维码|公众号|关注公众号|微信号|QQ\s*群|加微信|培训班|网校|招生|课程报名|优惠|促销)/i.test(head)) {
```

`head` 只有前 800 字符，任何**正文**章节只要顺带提到“优惠/促销/课程/招生/公众号”就会被判为 `ad`，置信度固定 0.88 ≥ 0.75，进入 `AUTO_HIDE`。而 `hidden = 1` 的章节会被搜索、阅读进度、导出、翻译、笔记聚合全链路排除（`electron/import.ts:50` 甚至专门给“全部被隐藏”做了兜底），等于静默删除正文。

建议：(1) 广告类只在短页（如 `chars < 1500`）或标题命中时才成立；(2) 把 `confidence` 压到自动隐藏阈值以下，只作为“建议”而非默认隐藏；版权分支的 `/(版权|ISBN)/i.test(title)` 同理未锚定，会把《ISBN 与版权管理》这类正文标题判成版权页，建议加 `^` 锚定。

## 4. [high/bug] `electron/ai/classify.ts:277`

```
if (!parsed) throw new Error('模型没有返回可解析的目录 JSON，请换一个模型或稍后重试。')
```

这个 `throw` 位于批次循环内部：只要某一（可能是最后一）批的 JSON 解析失败，就会抛出异常，`classifyChapters` 的 catch 会把**整本书**回退到本地规则，前面若干批已经成功、也已经消耗了 token 的 AI 结果全部被丢弃。结合下面的重试逻辑（重试会重发整批 payload），失败一批的实际代价接近“全量重跑 + 全量回退”。

建议按批容错：单批失败时记录该批使用启发式结果并累积错误信息，只有全部批次都失败才整体报错，例如：

## 5. [high/bug] `electron/ai/code-assist.ts:77`

```
return raw
    .replace(/^(?:修复后的代码|修复后|修复结果|代码如下)\s*[：:]\s*/i, '')
```

`parseFixedCode` 对任何非空输入都保证返回非空（兜底 `return raw` 后即使剥掉前缀和围栏也基本仍有内容），因此 `askCode` 里 `if (!fixed.trim())` 的“强制再要一次”分支和后面的 `throw new Error('模型没有返回修复后的代码...')` 实际上只在响应整体为空/仅由“修复后的代码：”这类前缀构成时才可能触发，属于近乎死代码。更严重的后果是：当模型只输出了解释性散文（没有代码块、不是 JSON）时，这段散文会被当作“修复后的代码”返回，只要长度落在 `0.4x ~ 2.5x+300` 区间内就能通过校验，随后 `chapters:apply-code-fix` 会用散文覆盖用户原始 `<pre>` 代码块，造成不可逆的正文内容丢失。建议让 `parseFixedCode` 返回 `{ code, matched: 'json' | 'fence' | 'raw' }` 之类的结构（或至少在完全没匹配到代码块/围栏时返回空串），只有 `matched !== 'raw'` 时才走重试与替换逻辑。

## 6. [high/bug] `electron/ai/format.ts:87`

```
const html = outputs.map((item, index) => item?.html ?? segments[index]).join('\n')
```

**失败分段未还原 data 图片，会持久化坏图（数据丢失）**

`segments` 来自 `prepared.html`，其中所有内联图片已被 `extractDataImages` 替换成 `<img data-img-id="n">`（`src` 已被移除）。成功分段在 `formatSegment` 内部调用过 `restoreDataImages`，但这里的回退分支直接用原始 `segments[index]`，因此只要长章节有任一分段失败，最终返回的 `html` 就会残留没有 `src` 的占位 `<img>`。这个结果随后被 `formatChapterToDb` 原样 `saveChapterFormat` 写库，用户章节里的图片会永久丢失/显示为破图（且下一次排版时 `extractDataImages` 对无 `src` 的 img 处理路径也不同）。

建议回退分段也做一次还原：

## 7. [high/bug] `electron/ai/format.ts:91`

```
const removed = [...referenceRemoved, ...successful.flatMap((item) => item.removed)]
  verifyIntegrity(cleanedText, html, removed)
```

**参考章节被重复计入删除量，导致“删除过多正文”校验失效**

`cleanedText` 是从 `referenceStrip.html` 得到的，即参考文献文本本来就已经不在 `original.length` 里；而 `referenceRemoved` 被硬编码 `verified: true` 后一起传进 `verifyIntegrity`，`removedLength` 又把这部分长度再减一次。对于参考文献很长的章节（注释/索引占大半章），`expected` 会被压到 0，`updated.length < expected * 0.82` 永远不成立，AI 大规模删正文也不会被发现。

建议校验时只传入模型自己声明的移除项：

## 8. [high/bug] `electron/ai/jobs.ts:55`

```
if (!previous || previous.status !== job.status) persistAiJobState(job)
```

`persistAiJobState` 是同步 SQLite 写库（better-sqlite3），这里没有异常保护，但紧接着的 `sender.send` 却有 try/catch，健壮性不一致。一旦写库抛错（DB 尚未初始化、应用退出中、磁盘满、约束冲突），异常会从 `publishAiJob` 冒泡到调用方，产生两个实际后果：
1) `electron/ipc.ts` 中 `chapters:format` 等 handler 把 `patchAiJob({status:'done'})` 写在 try 块里，写库异常会被外层 catch 误判为“AI 任务失败”，向用户报错并 `throw`，而实际上结果已落库成功（状态误报 + 重复消耗 token）；
2) 在 `void (async () => { ... })()`（如 notes 生成、翻译）中调用时变成 unhandled rejection，主进程可能直接崩掉。
另外此处已经 `aiJobs.set(job.id, job)`，内存状态先于落盘提交，写库失败后由于「仅状态变化才落盘」的判断，同一状态不会再重试，`background_tasks` 里会长期残留 `running`，重启被 `markStaleTasksPaused` 转成 paused，用户会重复执行已完成的任务。

建议：把落盘包在 try/catch 里记录日志（失败时回滚 `previous` 以便下次重试），不要把持久化错误传导给任务主流程。

## 9. [high/bug] `electron/ai/limiter.ts:33`

```
return new Promise<() => void>((resolve) => {
        waiters.push(() => {
          activeCount += 1
          resolve(makeRelease())
        })
      })
```

排队后的槽位交接不可取消、不可回收，存在“永久泄漏一个并发位”的死锁风险：
1) `acquire()` 返回的 Promise 没有任何取消/超时入口。一旦调用方用 `Promise.race`（超时兜底/IPC 取消）或在 `await` 外层做了硬超时丢弃，等到真正轮到它时 `activeCount += 1` 已执行、`release` 函数却被丢弃 → `activeCount` 永远偏大，后续所有非流式请求（读薄、排版、成稿、工作台）都会卡在该位上排队，且不会有任何报错，排查成本极高（AI 调用挂死、用户看到“一直转圈”）。当前 `trace.ts:220/271` 恰好是“先 acquire、后判断 abortSignal / withHardTimeout”的写法，未来一旦有人在 `acquire()` 外面加超时兜底就会立刻踩中。
2) 已被用户取消的请求仍留在队列里按 FIFO 占据排队位置，批量导入/连续取消时会让有效请求等待时间成倍放大。

## 10. [high/bug] `electron/ai/models.ts:46`

```
const baseUrl = trimBase(input.baseUrl ?? '') || preset.baseUrl
  if (!baseUrl) return { models: [], error: '还没有填写 Base URL。' }
```

**Bug（Anthropic 默认端点不可用 + 死代码）**：`PROVIDER_PRESETS` 中 `anthropic.baseUrl` 为空串（见 shared/types.ts:905-912，其 hint 明确写“留空 Base URL 使用官方端点”）。所以当用户选择 Anthropic 且未填 Base URL 时，这里 `baseUrl` 求值为 `''`，直接返回“还没有填写 Base URL。”；而 `endpointFor()` 里 `base || 'https://api.anthropic.com'` 的兜底分支因此永远走不到（属于不可达代码）。结果是聊天链路可正常用官方端点（provider.ts:41 交给 SDK 默认 baseURL），但“读取模型列表”对 Anthropic 必然失败，行为不一致。建议：Anthropic 允许空 Base URL 继续走兜底，并对 preset.baseUrl 也做 trim（否则空白串会绕过 `!baseUrl` 校验）。

```ts
const baseUrl = trimBase(input.baseUrl ?? '') || trimBase(preset.baseUrl)
if (!baseUrl && provider !== 'anthropic') return { models: [], error: '还没有填写 Base URL。' }
```

## 11. [high/bug] `electron/ai/note-images.ts:59`

```
const message = error instanceof Error ? error.message : String(error)
  return /image|vision|multimodal|unsupported|not support|media|content.*type|invalid.*content/i.test(message)
```

`isVisionError` 的关键字过于宽泛：`image`、`media`、`unsupported`、`content.*type` 会命中大量与「模型不支持图片」无关的错误，例如 429 限流（OpenAI 的 `Rate limit reached for images in organization ...`）、413 请求体过大、上游 5xx/网关返回的 `unsupported media type`、以及任何包含 `image` 字样的提示文案。后果很严重：
- electron/ipc.ts:963 处 `if (!isVisionError(error)) throw error` 会把上述真实错误吞掉，改走 `resolveVisionModel` 静默切换到**另一个服务商的模型**重新生成，用户拿到的稿件模型与设置不符，且限流/网络错误被掩盖；
- notes.ts:922/1079/1133 处会直接把 `args.visionDisabled = true`，本章后续所有步骤都不再发图片，且没有任何阶段错误上报。
建议把判定收窄到「明确与图片/多模态能力相关」的状态码 + 短语（如 `does not (support|accept) images`、`unsupported (image|multimodal|content type)`、`invalid_image_file`、400 + image），并让调用方在回退时记录一次 stage error/提示用户。

## 12. [high/bug] `electron/ai/notes.ts:1134`

```
args.visionDisabled = true
          continue
        }
        lastError = error
        splitFailed = true
```

**静默丢数据且不记降级**：这里把 `visionDisabled` 置位后直接 `continue` 跳到下一半，导致当前这一半**不会在关闭视觉后重试**，整半章的卡片就此丢失；同时 `continue` 绕过了 `splitFailed = true`，`degraded` 里不会留下任何痕迹。因为 `generateChapterNotesInner` 末尾用 `if (!report.degraded?.length) await writeNotesCache(...)` 判断完整性，这份只有一半卡片的残缺结果会被当作“完整生成”写入缓存长期复用。建议：置位 `visionDisabled` 后对同一半重新构造请求重试一次（例如内层 `for` 或递归调用），无法恢复时同样设 `splitFailed = true`。

## 13. [high/bug] `electron/ai/provider.ts:27`

```
const optionKey = config.provider === 'opencode-go' ? 'opencodeGo' : config.provider
  return { [optionKey]: { thinking: { type: 'disabled' } } }
```

**Bug（配置静默失效）**：`providerOptions` 的 key 必须与创建 provider 时传给 `createOpenAICompatible` 的 `name` 一致。本文件第 50 行用的是 `name: config.provider`（即 `'opencode-go'`），这里却把 key 映射成驼峰的 `'opencodeGo'`，AI SDK 找不到匹配的 provider 会把这段 option 直接丢弃，导致 OpenCode Go 上的 DeepSeek 模型依旧开启思考——正是注释里想避免的「JSON 被截断、单章十几分钟」问题，而且没有任何报错，很难排查。建议统一用 `config.provider` 作为 key（若确实需要驼峰别名，请同时让 `createOpenAICompatible` 的 `name` 使用同一个字符串）。

另外 tests/provider-options.test.ts 第 11 行用同样的三元表达式反推期望值，属于「用实现验证实现」的自证型断言，无法发现该不一致，建议改为断言 key 必须等于 provider id。

## 14. [high/performance] `electron/ai/relation-candidates.ts:277`

```
for (const name of names) {
    const windows: string[] = []
    for (const text of chapterTexts) {
      const normalized = text.replace(/\s+/g, ' ')
```

对每个 `name` 都对所有章节重新执行 `text.replace(/\s+/g, ' ')`，这是 O(names × 全文长度) 的重复工作：调用方一次传入 70~120 个候选名、整本书章节文本（`electron/ai/lab.ts:789`、`1050`），意味着同一份文本被正则重写并重新分配上百次，主进程会明显阻塞，且每个 name 还会重复 `indexOf` 全文。建议把归一化后的章节数组在循环外计算一次并复用（必要时可同时缓存，供 `extractCharacterCandidates` 共用）。另外超预算时 `break` 会让后面所有候选都拿不到片段，若候选已按分数排序可接受，但建议至少注释说明这是“预算耗尽即截断”的策略。

## 15. [high/bug] `electron/ai/replay.ts:26`

```
function readBody(init: Parameters<typeof fetch>[1], input: Parameters<typeof fetch>[0]): string {
  if (typeof init?.body === 'string') return init.body
  if (init?.body == null && typeof input === 'object' && 'text' in input) {
    // Request 对象的 body 已被 SDK 消费过，无法同步读取；调用方通常传字符串 body。
    return ''
  }
  return ''
}
```

`readBody` 只处理字符串 body，其他所有 `BodyInit` 形态（`Uint8Array`/`Buffer`/`ArrayBuffer`/`URLSearchParams`/`Blob`/`ReadableStream`/`Request`）都会静默返回 `''`。由于 body 是 `requestKey` 的哈希输入，这会导致**不同请求折叠成同一个 key**：录制时后写的 fixture 覆盖先写的，回放时返回错误的模型输出（表现为“测试结果不可复现”，很难排查）。建议：1) 显式支持常见形态；2) 对无法同步读取的 body 抛错或打警告，而不是静默退化成 `''`。
另外 `init?.body == null` 使用了宽松相等，按规范应写成 `init?.body === undefined || init?.body === null`；且该 `if` 分支返回值与末尾 `return ''` 完全一致，属于死分支（若只为保留注释意图，应写成注释而非条件分支）。

## 16. [high/bug] `electron/ai/replay.ts:49`

```
if (!fs.existsSync(file)) {
        throw new Error(`没有找到 AI 回放记录：${key}（${method} ${url}）`)
      }
      const recorded = JSON.parse(fs.readFileSync(file, 'utf8')) as RecordedResponse
```

回放路径存在三个问题：
1. `existsSync` + `readFileSync` 是 TOCTOU 组合，且**同步 IO 发生在 Electron 主进程的 fetch 路径上**——fixture 含整本书的提示词/响应，体积可达数百 KB～MB，同步读会阻塞主进程事件循环（窗口卡顿）。建议改用 `await fs.promises.readFile(file, 'utf8')` 并捕获 `ENOENT` 抛出“缺记录”错误。
2. `JSON.parse` 没有 try/catch：fixture 损坏时会抛出与业务无关的原始 `SyntaxError`，报错里也没有文件路径。请包一层，错误信息带上 `file`。
3. 反序列化后没有校验字段：`recorded.body`/`recorded.status`/`recorded.headers` 若缺失或类型不符（`any`-like 断言 `as RecordedResponse` 不做运行时校验），会在后续 `new Response` 处崩溃或产生非预期行为。

## 17. [high/bug] `electron/ai/section-rewrite.ts:28`

```
const { text } = await tracedGenerateText(
```

未校验模型输出是否被 `maxOutputTokens` 截断：这里只解构了 `text`，丢弃了 `finishReason`/`usage`。当选区较长（接近 6000 字）或模型端实际输出预算不足时，`generateText` 会以 `finishReason === 'length'` 返回半句话，而本函数仍视为成功；渲染端 `applySectionRewrite()` 会用这段残缺文本直接替换 `article.slice(start, end)`，属于静默的正文丢失（用户只要点了“应用”就再也回不来）。建议显式判断截断并抛出可读错误，让用户缩小选区重试。

## 18. [high/bug] `electron/ai/session-summary.ts:76`

```
model: createLanguageModel(args.config),
```

**漏传 `providerOptions: nonThinkingProviderOptions(...)`，会直接触发下面的截断重试路径。** electron/ai 下其余所有模型调用（notes.ts、book-compose.ts、section-rewrite.ts、translate.ts、format.ts、code-assist.ts、classify.ts）都传了这个选项，本文件是唯一遗漏的。provider.ts 的注释明确说明：DeepSeek 系模型默认开启思考模式，会把输出预算花在 reasoning 上导致结果被截断。对本文件而言后果是实打实的——`run(2_400)` 很容易因 reasoning 占满预算返回 `finishReason === 'length'`，于是把 1.4 万字符的输入整体重发一次再花一份钱，最终仍可能抛“阅读小结被截断”。

建议在 import 中一并引入 `nonThinkingProviderOptions`：
```ts
import { createLanguageModel, nonThinkingProviderOptions, type ModelConfig } from './provider.js'
```

## 19. [high/bug] `electron/ai/share-copy.ts:100`

```
temperature: xhs ? 0.7 : 0.4,
      maxOutputTokens: 800,
```

缺少 `providerOptions`：本仓库其它结构化输出任务（section-rewrite.ts、notes.ts、classify.ts、book-compose.ts 等）统一调用 `nonThinkingProviderOptions(config)`，而 provider.ts 的注释明确说明 DeepSeek V4 默认开启思考模式会把输出预算耗在 reasoning 上、导致 JSON 被截断。这里 `maxOutputTokens: 800` 且未关闭思考，DeepSeek 系模型极易输出半截 JSON → `cleanJson` 返回 null → 静默退化为本地提炼，用户以为 AI 生效了。建议与全局保持一致。

## 20. [high/bug] `electron/ai/trace.ts:267`

```
export async function tracedGenerateObject(
  meta: TraceMeta,
  options: GenerateObjectOptions,
): Promise<GenerateObjectResult> {
  const release = await aiLimiter.acquire()
```

`tracedGenerateObject()` 与 `tracedGenerateText()` 行为不一致：没有 `withHardTimeout`、没有 AbortController、也没有透传/接管 `options.abortSignal`，完全违反本文件顶部“即使服务商不响应 abort，也会在到点时结束等待”的承诺。一旦结构化输出请求挂死，`aiLimiter` 的槽位永远不会 `release()`，累积 6 次之后读薄、排版、成稿等所有 AI 功能会永久卡死在 `acquire()` 上。另外该函数目前全仓无任何调用点（连带 `generateObject` import 与 `GenerateObjectOptions/GenerateObjectResult` 类型都是死代码）——若确无使用请删除，若保留请复用同一套超时/取消包装（建议抽成公共 helper，避免两处逻辑重复漂移）。

## 21. [high/bug] `electron/ai/translate.ts:212`

```
const parsed = parseJsonArray(response.text)
    if (parsed && parsed.length === texts.length) return parsed
    lastError = new Error('翻译返回的 JSON 数组长度不一致')
```

**翻译结果缺少逐元素合法性校验，可能把原文块清空（数据丢失）**

这里只校验了数组长度，没有校验每个元素的内容。模型经常会出现：
1. 某个元素返回空串 `""` 或只有空白；
2. 元素数量相同但个别元素被漏译。

调用链下游（`electron/book-translate.ts` 的 `saveChapterTranslation`）会直接把 `result.html` 落库，而本文件中 `$(block.element).html(renderBlockText(text, ...))` 对空串会写入空 HTML —— 原段落文字被静默清空并持久化，且 `hasTranslation()` 之后会认为该章已翻译，用户拿不回原文。

建议：只有当每个元素都是非空字符串时才接受（不合格当作本次尝试失败进入重试/逐段兜底），同时把 `lastError` 区分「不是合法 JSON」与「长度/内容不合法」，便于日志定位。

## 22. [high/performance] `electron/ai/tutor.ts:110`

```
} catch (error) {
      traceStreamUsage(traceMeta, startedAt, undefined, error)
      // 某些 OpenAI-compatible 服务不支持结构化流式输出；尚未产生增量时回退到普通请求。
      if (emitted) throw error
    }
```

错误回退范围过宽：任何异常（429 限流、网络断开、API Key 失效、90s 超时、schema 校验失败）在 `emitted === false` 时都会被吞掉，然后再发起一次完整的非流式请求。这与注释宣称的「某些服务不支持结构化流式输出」不符，会带来两个问题：1) token 费用与请求数翻倍，被限流时相当于二次冲击 provider；2) 最坏情况下用户要等 90s + 90s ≈ 180s 才看到失败。建议只在可判定的「不支持结构化输出」类错误（如 HTTP 400 + 特定报文）时回退，其余错误直接抛出；并让流式与回退共用同一个超时预算（如共享一个 AbortSignal/剩余时间），同时保留首次错误信息用于 trace。

## 23. [high/bug] `electron/ai/xhs-coverage.ts:51`

```
let budget = MAX_TOTAL_CHARS
  const chapters = args.chapters
    .map((chapter) => {
      const text = chapter.text.slice(0, Math.min(MAX_CHAPTER_CHARS, budget))
      budget -= text.length
      return { ...chapter, text }
    })
    .filter((chapter) => chapter.text.trim().length > 0 && budget >= 0)
```

预算裁剪逻辑有两处缺陷：
1. `.filter(... && budget >= 0)` 读的是 **map 全部跑完之后的最终 budget**（map 是即时求值），而由于 `slice(0, n)` 结果长度恒 ≤ n，budget 永不为负，这个条件恒为 true —— 属于无效/误导性守卫，作者想表达的「超预算章节应被丢弃」实际没生效。
2. 更严重的是尾部章节被裁到几十字符仍算作「已检查」：`checkedChapters: chapters.length` 把这些几乎空的章节也计入，note 又写「已按章节列出」，用户会以为整本书都查过了（实际只查了前 3~4 章开头），从而得到假的「没有明显漏点」结论。另外纯空白章节先扣了 budget 再被 filter 掉，白烧额度。

建议显式循环 + 记录裁剪情况，并把裁剪信息反馈到 note。

## 24. [high/bug] `electron/ai/xhs-coverage.ts:97`

```
const parsed = cleanJson(result.text)
```

`cleanJson` 解析失败返回 null（模型返回散文、Markdown 外的格式，或 `maxOutputTokens: 4000` 导致 JSON 被截断），这里会把「解析失败」当成「模型没有发现漏点」：`rawMissing = []` → note 输出「模型没有发现明显漏点」。这是成本 + 正确性双重问题：用户已经付费调用，却拿到一个假阴性的结论。建议区分三态（解析失败 / 无漏点 / 有漏点），解析失败时给出「模型返回内容无法解析，请重试」之类的提示，或至少带出 result.text 的片段用于排查。

## 25. [high/bug] `electron/ai/xhs-coverage.ts:109`

```
const chapter = chapters.find((entry) => entry.title === chapterTitle)
      return {
        id: `coverage:${index}:${point.slice(0, 24)}`,
        chapterId: chapter?.id ?? chapters[0]?.id ?? null,
```

两处数据归属问题：
1. `chapterId: chapter?.id ?? chapters[0]?.id ?? null` —— 模型回写的 `chapterTitle` 常被改写/省略而无法精确匹配标题，此时漏点会被强行挂到**第一章**，用户点「加入方案」后写入 SQLite 的 Note.chapterId 就是错的（错章关联，后续按章展示/导出都会串）。匹配不上时应返回 null，让渲染端按现有逻辑回退。
2. `id` 里带上了 `index`，同一条漏点在两次检查中 index 不同 → id 不稳定；而渲染端 `addMissingToPlan` 是按 id 去重（XhsCarouselDialog.tsx:285），重复检查再补录就会产生内容相同、id 不同的重复卡片。建议 id 只用内容派生（如 `chapterTitle + point` 的稳定哈希）。

## 26. [high/bug] `electron/backup.ts:159`

```
} catch {
      // 坏元数据不影响其他备份的清理。
    }
```

v2 备份的书文件内容**只存在于 blob 仓库**（zip 里仅有 hash 清单）。这里元数据解析失败就当作“无引用”，随后第二轮会把该备份独占的 blob 全部删除，导致这份备份永久无法恢复书文件——而元数据只是 `fs.writeFileSync` 写出、未 fsync，崩溃时确实可能是半截 JSON。同理，若 sidecar 被外部误删，`!fs.existsSync(archiveFile)` 分支之外没有对“zip 存在但元数据缺失/损坏”的备份做任何保护。

建议：元数据不可解析时保守跳过该备份（不释放其 blob），或退回到读取 zip 内 `books-manifest.json` 收集 hash；只有确认归档本身不存在时才清理。

## 27. [high/bug] `electron/book-translate.ts:161`

```
await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENCY, selected.length) }, () => worker()),
  )
```

`worker()` 内部并非所有语句都被 try 覆盖：`emit()` → `args.onProgress?.()`（ipc.ts:1449）以及 `hasTranslation` 之后的逻辑一旦抛出，该 worker 的 Promise 会 reject，从而 `Promise.all` 立刻整体 reject。此时 ipc.ts:1479 的 catch 会把结果上报为 `translated: 0, skipped: 0, failed: []`（已完成的译文丢失于统计），并且 `finally` 会 `activeBookTranslations.delete(bookId)`；而另一个还在运行的 worker 并未被 abort，它仍在继续调用付费模型，但由于控制句柄已从 map 中摘除，用户点“取消”再也无法终止它。建议用 `Promise.allSettled` 或在 worker 内部把整个 while 体包进 try/catch，保证 worker 永不 reject。

## 28. [high/bug] `electron/database.ts:14`

```
export function closeDatabase(): void {
  db?.close()
  db = null
}
```

`db?.close()` 抛错（node:sqlite 在存在未 finalize 的 statement 时会抛 SQLITE_BUSY 等错误）会导致两问题：1）`db = null` 不执行，模块继续持有一个已失效/半关闭的连接，后续 `getDatabase()` 返回的句柄上执行写入会得到不可预期错误，甚至让重试关闭一直失败；2）异常向上冒泡会打断调用方的清理流程——例如 `electron/main.ts` 的 finally 里 `closeDatabase()` 之后还有 `fs.rmSync(tempDir)`，抛错会让临时目录清理与错误原语被吞掉。应先置空状态、再 try/catch 关闭并记录日志。

## 29. [high/bug] `electron/db-books.ts:281`

```
moved.forEach((chapter, index) => {
      conn.prepare('UPDATE chapters SET book_id = ?, idx = ? WHERE id = ?').run(newBookId, index, chapter.id)
      conn.prepare('UPDATE notes SET book_id = ? WHERE chapter_id = ?').run(newBookId, chapter.id)
      conn.prepare('UPDATE note_trash SET book_id = ? WHERE chapter_id = ?').run(newBookId, chapter.id)
      conn.prepare('UPDATE chapter_trash SET book_id = ? WHERE id = ?').run(newBookId, chapter.id)
    })
```

拆分后数据错位：章节搬到新书，但 `reader_marks` / `bookmarks` / `reading_positions` 的 `book_id` 仍留在原书。`db-reading.ts` 的 `listBookmarks` 是 `WHERE b.book_id = ?` 过滤的，结果新书看不到任何书签/划线，而旧书的书签列表里会出现已不属于本书的章节。另外 `chapter_trash` 的 payload 里仍存着旧的 `chapter.book_id`，而 `listTrashedChapters` 用的是 `payload.chapter.book_id`，回收站展示的 bookId 也会与真实归属不一致。

## 30. [high/bug] `electron/db-books.ts:1023`

```
conn.prepare('UPDATE notes SET chapter_id = NULL WHERE book_id = ?').run(bookId)
    conn.prepare('DELETE FROM chapters WHERE book_id = ?').run(bookId)
```

重新解析会静默销毁标注：`DELETE FROM chapters` 通过 `ON DELETE CASCADE` 连带删除该书的 `reader_marks`、`bookmarks`、`reading_positions`，而本函数（及注释）只处理了 notes 的重新归属。用户重新导入同一本书后发现划线、书签和阅读进度全部消失，属于高优先级数据丢失路径。建议删除前先按 chapter 备份这三类行，重建后按同样的 quote/标题匹配回挂；若确为预期行为，请在注释中明确写出并让调用方提示用户。

## 31. [high/bug] `electron/db-books.ts:1128`

```
const chapters = conn.prepare('SELECT * FROM chapters WHERE book_id = ? ORDER BY idx').all(bookId)
  const notes = conn.prepare('SELECT * FROM notes WHERE book_id = ?').all(bookId)
  return JSON.stringify({ book, chapters, notes })
```

回收站快照不完整导致恢复丢数据：`deleteBook` 删除 books 行时，`reader_marks`、`bookmarks`、`reading_positions`、`note_embeddings`（均 `ON DELETE CASCADE`）会被一并级联删除，而这里只快照了 book/chapters/notes，`restoreTrashedBook` 也只恢复这三类。结果是“从回收站恢复书籍”后，用户的全部划线、书签、阅读位置和笔记向量（重新生成需要额外 AI 调用成本）永久丢失。建议把上述表纳入 payload，并在恢复时同步插入。

## 32. [high/bug] `electron/db-content.ts:46`

```
FROM lab_artifact_versions
             WHERE status != 'deleted' AND favorite = 0 AND current_at IS NULL
```

此清理条件存在数据丢失风险：只保护了 `favorite`、`status='deleted'`、`current_at` 三类记录，但 `status='adopted'` 且已通过 `applied_note_id` 落地为笔记（见 db.ts 中 `SET status='adopted', applied_note_id=?`）的版本同样会被删除。一旦这些历史版本被剪掉，笔记的来源引用会悬空，内容库的“版本对比”（listContentVersions）也会出现断层。建议在候选集中排除已采用/已关联笔记的记录。

## 33. [high/bug] `electron/db-merge.ts:71`

```
try {
    const books = new Set((conn.prepare('SELECT id FROM books').all() as unknown as Array<{ id: string }>).map((row) => row.id))
```

合并被拆成 8 个独立事务，任一分区抛错时之前已 COMMIT 的分区不会回滚：本地库会停留在「书和章节进来了、笔记/书签失败」的半成品状态，而异常直接向上抛出，`result`（已合并了多少、跳过了多少）随之丢失，调用方和 UI 拿不到任何可用信息，用户重试时又会基于半合并状态再算一遍。建议：1) 每个分区单独 try/catch，把失败原因收集进返回值（如 `errors: string[]`），能继续就继续；2) 抛出前把部分 result 挂到 error 上；3) 错误文案改成用户可读的中文（参考 sync.ts 里「找不到这个同步快照。」的风格），不要把 SQLite 英文报错直接透到 IPC 另一侧。

## 34. [high/bug] `electron/db-merge.ts:145`

```
const insert = conn.prepare(`INSERT INTO notes (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
```

当 `cols` 为空时会生成非法 SQL `INSERT INTO notes () VALUES ()`，在 prepare 阶段直接抛语法错误，错误信息对排查毫无帮助。空集是很容易出现的：`tableColumns` 对不存在的表返回空 Set 且 catch 里静默吞掉异常，而这里只校验了 `hasTable(source, 'notes')`、没有校验本地表是否存在（books/chapters 分区同理）。建议在拼 SQL 前加 `if (!cols.length) { result.skipped += rows.length; continue/return }` 一类的守卫，并对本地表也做 `hasTable(conn, ...)` 检查，同时给 `tableColumns`/`hasTable` 的空 catch 加一条日志，避免 schema 漂移被彻底吞掉。

## 35. [high/bug] `electron/db-merge.ts:176`

```
const cols = ['id', 'book_id', 'page', 'x', 'y', 'width', 'height', 'note', 'color', 'created_at', 'updated_at']
```

这个分区（以及 bookmarks / reading_positions / reading_plans / weekly_reviews）直接硬编码列名，没有像 books/chapters/notes 那样和 `tableColumns(source)` 取交集。旧版快照缺列时 `row[col]` 为 undefined，`sqlValue` 转成 null，而本地 schema 里 pdf_annotations 的 page/x/y/width/height/created_at/updated_at 全是 NOT NULL（db.ts:171-183），插入会触发约束错误并回滚整个分区，最终抛出的是原始 SQLite 异常。建议抽出统一的列交集逻辑，或对 NOT NULL 列补默认值后再写入。

## 36. [high/bug] `electron/db-merge.ts:346`

```
const insert = conn.prepare(
        `INSERT INTO weekly_reviews (id, week, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
```

这里以 `week` 作为去重键（UNIQUE(week)），却把快照里的 `id` 原样插入，而本地 `weekly_reviews.id` 是 TEXT PRIMARY KEY（db.ts:141-148）。两台设备各自生成的周复盘 id 不同、week 可能相同也可能不同：只要某条快照记录的 id 与本地已有行 id 相同而 week 不同，就会触发 PRIMARY KEY 冲突，整个 weekly_reviews 事务回滚并向调用方抛出原始 SQLite 异常（前面分区已提交，合并结果不可复现）。同时 `title/content` NOT NULL，快照缺字段时同样炸。建议改成 `INSERT OR REPLACE`/主键冲突时重新生成 id（`crypto.randomUUID()`），或先按 id 查重。

## 37. [high/bug] `electron/db-notes.ts:960`

```
patch.quote === undefined ? current.quote : patch.quote,
```

`updateNote` 在改写 quote 文本时没有重置 `quote_verified`：引文内容变了但标记仍是“已核对原文”，这会直接污染引用核对流程与 `getNoteQuality().verifiedRate`，让未经核对的引文带着“已验证”状态进入导出/发布链路，属于数据完整性缺陷。建议：当 `patch.quote !== undefined && patch.quote !== current.quote`（可按去空白/规范化后比较）时写入 0，或在 SQL 里用 `CASE WHEN quote = ? THEN quote_verified ELSE 0 END` 一并处理。

## 38. [high/bug] `electron/db-pdf.ts:53`

```
const x = clamp01(input.x)
  const y = clamp01(input.y)
  const width = clamp01(input.width)
  const height = clamp01(input.height)
  if (width < 0.002 || height < 0.002) throw new Error('标注区域太小。')
```

坐标 clamp 逻辑存在几何越界缺陷：只把 x/y、width/height 各自夹到 [0,1]，没有约束 `x + width <= 1` / `y + height <= 1`。例如 tests/pdf-annotations.test.ts 里 x=1.4 的用例，最终会写入 x=1、width=0.5 的标注——矩形完全落在页面之外，用户看到的“标注保存成功但找不到内容”，属于用户数据感知丢失。建议先夹 x/y，再用页面剩余空间收窄宽高，并在收窄后重新做最小尺寸校验。

## 39. [high/bug] `electron/db-reading.ts:196`

```
scroll_ratio = excluded.scroll_ratio,
         scroll_top = excluded.scroll_top,
         page = excluded.page,
```

**阅读页码会被静默清零（数据丢失）**：`page` 在入参类型中是可选的，但 `electron/ipc.ts:1698` 把 `undefined` 归一化为 `null`，而 `src/components/Reader.tsx:716` 调用时根本不传 `page`。这里的 upsert 会把 `page` 无条件写成 NULL，于是 PDF/PDF-OCR 原版阅读中由 `saveReadingPage` 记录的页码，会在每一次滚动位置保存时被抹掉，与函数注释“保留章节滚动位置”的对称语义相反。建议用 COALESCE 保留已有页码（或在 `input.page === undefined` 时不更新该列）。

## 40. [high/bug] `electron/db-reading.ts:242`

```
result[key] = Math.min(MAX_DAY_SECONDS, seconds)
```

**48 小时上限被误用到“按书累计”维度**：`normalizeReadingMap` 对 days 和 books 统一用 `MAX_DAY_SECONDS`（172800 秒 = 48h）截断。单本书的累计阅读秒数很容易超过 48 小时（例如读一套书 100 小时 ≈ 360000 秒），从备份/同步快照 `mergeReadingStatsRecord` 时会被截到 48h，落到空库后就是永久性统计失真。建议把上限作为参数传入（days 用 MAX_DAY_SECONDS，books 用 MAX_TOTAL_SECONDS 或不设上限）。另外 books 的 key 未做任何格式校验，渲染层可写入任意 book_id 造成脏数据，建议一并校验。

## 41. [high/bug] `electron/db-reading.ts:370`

```
`INSERT OR IGNORE INTO weekly_reviews (id, week, title, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
```

**同周多条旧笔记会被静默丢弃**：`weekly_reviews.week` 是 UNIQUE 约束（electron/db.ts:143），`INSERT OR IGNORE` 遇到同一 ISO 周的第二、三条旧笔记时直接忽略，用户内容没有任何迁移记录就消失；同时上面的 SELECT 没有 ORDER BY，哪条笔记被保留取决于 SQLite 返回顺序，结果不确定且不可复现。建议按 `updated_at` 排序，同周多行时合并 content（或写入 note_trash 保底），而不是 IGNORE。

## 42. [high/security] `electron/db.ts:610`

```
if (fs.existsSync(target)) fs.rmSync(target, { force: true })
```

`backupDatabaseTo` 是导出给其他模块（`backup.ts` / `webdav-sync.ts`）使用的公共函数，但这里对 `filePath` 完全没有校验：任何调用方（或将来接到 IPC 上）传入的路径都会被解析并在主进程内以完整权限执行 `rmSync` + 写入 SQLite 文件，等于一个任意路径删除/写入原语。此外还有两个问题：1) `existsSync` + `rmSync` 存在 TOCTOU，且目标若是目录（无 `recursive`）会抛错；2) 先删除旧文件再 `VACUUM INTO`，一旦 VACUUM 失败（磁盘满、锁冲突）上一次的可用备份就被毁掉了，属于备份链路上的数据丢失风险。建议：限制目标必须落在 `userData`（或调用方显式批准的目录）内，用 `fs.rmSync(target, { force: true, recursive: true, maxRetries: 3 })` 或先写入临时文件再原子 rename。

## 43. [high/bug] `electron/db.ts:697`

```
const parsed = notesArtifactSchema.safeParse(JSON.parse(item.content))
      if (!parsed.success) throw new Error('这份记录的格式异常，无法恢复笔记。')
```

`notesArtifactSchema` 内部使用的是完整 `noteSchema`（要求 `id`/`bookId`/`chapterId`/`author`/`edited`/`createdAt`/`updatedAt`/`divergences` 均存在），但写入这份内容的地方（`electron/ipc.ts` 中 `content: JSON.stringify({ notes: result.notes, ... })`，`result.notes` 是 `GeneratedNote[]`）并不含这些字段。也就是说，AI 生成的笔记内容在“应用到来源章节”时几乎必然 safeParse 失败并抛出“格式异常，无法恢复笔记”，功能不可用；而 `backfillChapterNoteSnapshots` 写入的是完整 Note，两者格式并不统一。请统一快照结构（拆分出 `generatedNotesArtifactSchema` 或让存储层写入完整 Note），并补一条覆盖真实产物内容的回归测试。

## 44. [high/bug] `electron/db.ts:699`

```
const existing = item.bookId ? listNotes(item.bookId, item.chapterId).filter((note) => note.author === 'ai' && !note.edited) : []
```

笔记快照的可撤销判断存在数据丢失口子：快照来源是 `listNotes(item.bookId, item.chapterId)`，而实际破坏性操作 `replaceAiNotes(item.chapterId, ...)` 是按 chapter 维度删除 AI 笔记的。当 `item.bookId` 为 null（`backfillArtifactSources` 后仍可能未解析出 bookId 的历史内容）时 `existing` 恒为 `[]`，于是不会生成 undoToken，但 `replaceAiNotes` 照样会删掉该章已有的 AI 笔记——用户无法撤销，且没有任何提示。建议按 chapter 维度取快照（不依赖 bookId），或在拿不到 bookId 时拒绝执行并给出明确错误。

## 45. [high/bug] `electron/diagnostics.ts:69`

```
const books = listBooks()
  const settings = getSettingsView()
```

诊断包恰恰是在数据出问题（DB 损坏、迁移失败、settings 读取异常）时才被用户使用，但这里 `listBooks()` / `getSettingsView()` / 以及后面 `getSchemaVersion()`、`getDataHealth()` 都是裸调用：任意一个抛错（例如 backup 流程里遇到 corrupt db 被改名/隔离的情况）都会让整个诊断包无法生成，用户失去最后的排障手段。建议对各区块分别 try/catch，失败时写入 `{ error: message }` 占位，保证 system.json 总能产出。

## 46. [high/bug] `electron/e2e-real.ts:75`

```
const labSettings = getActiveSettings('lab')
  const book = insertBook(
    { title: '真实模型 E2E', author: '', format: 'text', filePath: '/tmp/e2e-real.txt' },
    [{ title: '专注与环境', text: CHAPTER_TEXT, html: null }],
  )
```

注释与实现不一致，且会污染用户本地 SQLite：文档写「不写用户数据库」，但这里调用 `insertBook` 真实写入用户书库，测试结束后没有任何清理（`db-books.ts` 已导出 `deleteBook`）。副作用有两点风险：1) 用户每次跑 `--e2e-real` 都会多出一本名为「真实模型 E2E」的幽灵书，还会进入语义索引/统计；2) `filePath: '/tmp/e2e-real.txt'` 是硬编码且实际不存在的文件路径，后续任何按 `filePath` 重新解析/导出的逻辑读到它会报错。建议用 try/finally 保证 `deleteBook(book.id)` 清理，并把路径改成 `path.join(os.tmpdir(), 'thinread-e2e-real.txt')`（与下面的 mkdtemp 用法一致，也避免 Windows 下 `/tmp` 不存在）。

## 47. [high/bug] `electron/eval-real.ts:145`

```
debugRaw: (step, text) => {
          fs.writeFileSync(path.join(process.cwd(), 'docs', `raw-${step}.txt`), text, 'utf8')
        },
```

`debugRaw` 直接把模型原始响应写到 `process.cwd()/docs/raw-*.txt`，存在三个问题：1) `docs` 目录只在函数末尾才被 `mkdirSync` 创建，若仓库/运行目录下不存在 `docs`，第一次回调就会 ENOENT 抛错并中断整轮评测；2) 文件名固定为 `raw-${step}.txt`，多章评测会互相覆盖，上一轮残留文件也会与本轮混淆，误导排障；3) Electron 主进程里 `process.cwd()` 不一定等于项目目录（打包后可能是只读路径），且原始响应包含用户私有书稿正文，写进仓库目录极易被误提交。建议先确保目录存在，并把目录改为参数注入（例如 dataDir），文件名带章节序号/时间戳。

## 48. [high/bug] `electron/html.ts:220`

```
const cleaned = text.replace(FORMAT_SYMBOL_PREFIX, '').trim()
    if (cleaned !== text) node.text(cleaned)
```

`node.text(cleaned)` 会用纯文本覆盖整个 `<li>` 的子节点，只要该 li 文本以项目符号开头，其内部的 `<em>/<strong>/<code>/<img>`（包括 `extractDataImages` 留下的 `data-img-id` 图片占位）以及嵌套子列表 `<ul>/<ol>` 全部会被销毁，造成正文/图片永久丢失。应只处理第一个文本节点，而不是重写整个元素内容。

## 49. [high/bug] `electron/image-understanding.ts:164`

```
return insertImageUnderstanding(source, args.imageSrc, text)
```

**陈旧快照回写，存在用户编辑丢失风险（数据损坏）**

`source` 是在调用模型**之前**（第 136–137 行）读取的正文快照，而 `describeImage` 最长会阻塞 120s（`timeoutMs: 120_000`）。等到这里再基于这份旧快照插入说明时，中间发生的任何正文变更都会被静默丢弃：

1. 用户在这 120s 内通过 `chapters:save-content` 编辑了正文；
2. 同一章的另一张图片并发执行图片理解（IPC 侧最终会把 `result.html` 整体 `saveChapterFormat` 回写，后完成的一方覆盖前一方，丢失一条说明）；
3. 排版/改写流水线在此期间重写了 `formatted_html`。

注意本函数提前返回的 `{ html: source, understood: 0, skipped: 1 }` 同样把旧快照返回给调用方，IPC 仍会原样回写，也会覆盖这段时间内的新内容。建议模型返回后重新读取最新正文再插入（并保证“已理解”标记基于最新 HTML 判断），最好再加上乐观并发校验（比较回写前的内容版本/哈希）。

## 50. [high/bug] `electron/import.ts:172`

```
return book
  } catch (error) {
    await fs.rm(bookDir, { recursive: true, force: true })
    throw error
  }
```

**回滚不完整：只删文件、不删数据库记录，可能留下悬空书籍（filePath/coverPath 指向已删除目录）**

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

## 51. [high/bug] `electron/ipc.ts:377`

```
function cancelAllAiJobs(): void {
  cancelNotesRuns()
  cancelFormats()
  cancelTranslations()
  cancelComposeRuns()
  activeLab?.abort()
```

**备份恢复期间未中止 OCR / 导入任务，存在数据错写风险。**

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

## 52. [high/bug] `electron/ipc.ts:1166`

```
void (async () => {
      const taskId = `format:${bookId}`
      upsertBackgroundTask({
```

`chapters:format-book` 的后台 IIFE 没有任何顶层 `try/catch/finally`：一旦 `upsertBackgroundTask`、`send`、`updateBackgroundTask`（或 `clearInterval` 之前的代码）抛错，就会产生未处理的 Promise rejection，心跳 `setInterval` 不会被清理（`clearInterval(heartbeat)` 写在循环之后而不是 `finally` 中），`format:${bookId}` 背景任务会永久停在 `running`，`book:format:done` 也不会发出，界面一直转圈；同时 `activeFormat`/`activeFormatBookId` 保持占用。同文件的 `notes:generate-book` 已经用 `.catch().finally()` 兜底，这里建议保持一致：把整个循环体放进 `try`，在 `finally` 中 `clearInterval(heartbeat)` 并复位 `activeFormat`，在 `catch` 中给出最终失败事件（与 `notes:generate-book` 的写法对齐）。

## 53. [high/bug] `electron/ipc/extras.ts:65`

```
ipcMain.handle('sync:webdav-pull', async (_event, name: unknown, passphrase?: unknown) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('同步快照名称无效。')
    await pullWebDavSnapshot(dataDir, name, typeof passphrase === 'string' ? passphrase.slice(0, 200) : '')
    return { ok: true }
  })
```

WebDAV 整库恢复与本地 `sync:pull` 的行为不一致：`pullWebDavSnapshot` 内部同样执行 `importBackupArchive` + `restoreBackup`（整库替换），但这里既没有先调用 `cancelAllAiJobs()`，也没有在恢复后 reload 渲染进程。后果有两个：1) 正在运行的 AI 任务会继续持有已被替换的数据库连接/旧 bookId，并把结果写回新库，造成脏写甚至数据错乱；2) 渲染层仍显示恢复前的书架与章节内容，用户此时继续编辑会把旧数据覆盖回刚恢复的库。建议与 `sync:pull` 对齐（先取消任务，恢复后 reload），并把恢复+reload 抽成共用函数，避免两条同步路径逻辑漂移。

## 54. [high/security] `electron/logger.ts:40`

```
const entry = {
      at: new Date().toISOString(),
      level,
      scope,
      message: clip(String(message), MAX_MESSAGE_CHARS),
      ...(extra ?? {}),
    }
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8')
```

文件头声明“不记 API Key”，但 `extra` 是原样展开写进 JSON 的，既没有任何字段脱敏，也没有对每个 value 做长度限制。只要调用方误传 `settings`、请求 headers、provider 配置或整段请求体（这类对象在 `electron/ipc.ts`、AI provider 里很常见），API Key / token 就会被明文落到 `app-*.log`，再随「导出诊断包」被用户分享到外部。另外这里的展开顺序让 `extra` 中的 `at`/`level`/`scope`/`message` 会覆盖核心字段，破坏日志结构的一致性。建议在写入前过滤保留键并做敏感键脱敏。

## 55. [high/bug] `electron/main.ts:510`

```
console.log('[smoke] PASSED')
      app.exit(0)
    } catch (error) {
      console.error('[smoke] FAILED', error)
```

**`app.exit()` 会跳过 `finally` 里的清理逻辑（数据/资源泄漏）**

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

## 56. [high/security] `electron/opds.ts:92`

```
const response = await fetch(url, { headers: authHeader(auth), signal: AbortSignal.timeout(120_000) })
```

凭证转发风险：`importOpdsBook` 只拿到条目自身的 `entry.url`，无法判断它是否仍属于原 OPDS 站点。而 OPDS 目录里的 acquisition 链接经常指向第三方镜像/CDN（open-access 书目尤其常见），这里会把主进程保存的 Basic 用户名口令原样发给任意主机，等于把账号凭证泄露给陌生域。另外 `entry.url` 由渲染进程传入，属于 IPC 边界之外不可信输入，配合 `assertHttp` 允许 http/内网地址，还可被用作内网探测代理（SSRF）。建议：①把条目来源（feed origin）随 `OpdsEntry` 一起返回或作为参数传入，只在 `url.origin === feedOrigin` 时附加 Authorization；②显式拒绝/单独确认指向私有网段与 localhost 的下载（除非用户明确配置了本地服务）。

## 57. [high/performance] `electron/opds.ts:96`

```
const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > MAX_BYTES) throw new Error('这个文件超过 250MB，暂不导入。')
```

大小限制形同虚设，存在主进程 OOM 崩溃风险：`content-length` 是服务端自报的，缺失、为 0 或非数字（`Number('abc')` → NaN，比较恒为 false）时前置检查会被静默跳过；`arrayBuffer()` 会把整个响应体一次性读进内存，之后才判断 `byteLength`，恶意/异常服务端可以远超 250MB。应在读取阶段就限流：使用 `response.body` 逐块累加，超过 `MAX_BYTES` 立即取消并报错。另外错误文案里的 “250MB” 与 `MAX_BYTES` 常量重复硬编码，改常量就会出现不一致，建议由常量派生文案。

## 58. [high/bug] `electron/parsers/epub.ts:62`

```
const clean = decodeURIComponent(href.split('#')[0] ?? '')
```

`decodeURIComponent` 对畸形百分号编码（如 `images/100%.png`、`%zz`、结尾单个 `%`）会抛 `URIError: URI malformed`。`resolveHref` 在解析 OPF manifest 和正文图片时都被调用，且这些调用点不在 `try` 块内，导致一个坏 href 就让整个导入流程以原始 URIError 崩溃，用户看不到可理解的错误信息。EPUB 是外部输入，必须容错。

## 59. [high/bug] `electron/parsers/highlights.ts:107`

```
const meta =
      lines.find((line) => /highlight|note|bookmark|划线|标注|笔记|书签/i.test(line)) ??
      lines.find((line) => /位置|location|page|第\s*#?\d/i.test(line)) ??
      lines[1] ??
      ''
```

`meta` 用 `lines.find(...)` 在整个块内查找，包含第 0 行标题行。而标题行恰好是书名+作者，很容易命中这些关键词：英文书名含 "Note"/"Notes"（如 *Notes from Underground*）、中文书名含「笔记」「标注」（如《曾国藩笔记》）、含 "page"/"位置" 等。一旦标题行被当成元信息行：
1. `isNote = /note|笔记/i.test(meta) && !/highlight|划线/i.test(meta)` 会变成 true，普通划线被写成 `text: ''` + `note: body`，用户的高亮在 SQLite 笔记管线里被错误归类（数据语义损坏，且下游按 note 展示/统计）；
2. `location` 从书名里正则抽取，得到空串或错误值；
3. `bodyStart` 基于 `lines.indexOf(meta)+1` 计算，若块内没有空行分隔（部分第三方导出格式如此），元信息行会被并入正文。
元信息行永远出现在标题行之后，查找应排除 `lines[0]` 并显式记录索引。

## 60. [high/other] `electron/parsers/pdf-chapters.ts:41`

```
if (seenPages.has(entry.page)) continue
    seenPages.add(entry.page)
    entries.push({ page: Math.floor(entry.page), title, ...(entry.depth !== undefined ? { depth: entry.depth } : {}) })
```

去重用的是原始 `entry.page`，但写回时用了 `Math.floor(entry.page)`。当 PDF 书签目标是浮点页码（pdfjs 的 dest 在某些带缩放/标签页的 PDF 中会得到 3.0 与 3 之外的近似值，或 3.4/3.7 这类值）时，两条记录会分别通过 `seenPages` 校验，随后同时被 floor 成同一页。后果在下一轮循环里体现：前一条 `end = starts[index+1].page - 1 < start.page`，被 `continue` 静默丢弃，整章结构丢失。应统一先 floor 再去重（校验也应基于 floor 后的值）。

## 61. [high/bug] `electron/parsers/pdf-ocr.ts:187`

```
} finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    stdout.close()
  }
```

reject 路径没有终止子进程：`finally` 里只清理了 timer/listener/readline，但没有 kill swift。当 `rangePages > MAX_OCR_PAGES` 主动 reject、`stdout` 解析异常或外部提前抛错时，swift 进程仍会继续跑完整本 OCR（最长可达 30 分钟），持续占用 CPU/内存/电量（本地优先应用的体验代价很大）。此外 reject 之后 `line` 监听器仍在继续 push pages 并调用 `onProgress`，导入流程已失败却还在上报进度。建议：在 finally 中兜底 kill，并在页数超限时立即 kill 后再 reject。

## 62. [high/bug] `electron/parsers/pdf-vision.ts:153`

```
await Promise.all(runners)
  return results
```

`runPool` 存在两个隐患：
1. 某个 worker 抛出（最典型的是 `ocrPage` 开头的 `options.signal?.throwIfAborted()`，即用户点「取消」）时，`Promise.all` 立即 reject，但 `runners` 里其余 worker 的 Promise 没有被任何 handler 接管；它们后续抛出的同一个 AbortError 会变成 **unhandledRejection**，在 Node 15+/Electron 主进程默认策略下可能直接让整个应用崩溃。
2. `Promise.all` reject 后，另一个 runner 仍在 `while (true)` 里继续领任务、继续调用视觉模型（只是结果被丢弃），既浪费 token 成本也无法真正取消。

建议：用 `Promise.allSettled`（或先给每个 runner 挂 `.catch`），并在循环内检查失败/abort 标志以尽快退出。

## 63. [high/bug] `electron/parsers/pdf-vision.ts:332`

```
} catch {
              text = ''
            }
```

这里把 `tracedGenerateText` 的所有异常（包括 401/429 配额耗尽、网络中断、以及 **abort 产生的 AbortError**）全部吞掉，只留下 `text = ''`：
- 用户取消时，本页被计入 `failed` 并继续走 `pageFallbackText`；如果取消恰好发生在最后一页，`throwIfAborted` 再也不会被调用，函数会**把一份不完整的解析结果当成功返回**给调用方写库，这与「取消」语义相悖，容易造成半成品数据。
- 真实 API 故障也被静默降级成文字层，日志里毫无线索，最终只会抛出笼统的「视觉解析没有返回可用内容」，无法区分是模型不支持、Key 无效还是超时。

建议：先判断 `options.signal?.aborted` 并向上抛出；其余错误记录一条 `console.warn`（含 status/message 摘要）后再降级。

## 64. [high/performance] `electron/parsers/pdf.ts:129`

```
const rendered = await renderPdfPages(sourceName, options.imageDir, figurePages)
      const images = await readRenderedImages(options.imageDir, rendered)
```

这里把整本 PDF 所有“疑似图表页”的 JPEG 全部读成 base64 并内联进每章 `html`，没有任何数量/体积上限：`MAX_PDF_PAGES=800` 页的扫描类书籍可能产生数百张图片，`readRenderedImages` 会一次性把它们全放进内存 Map，再拼接成完整 HTML 字符串写入 SQLite（base64 还会膨胀约 33%），极易造成主进程内存峰值和数据库体积失控（也违背项目的成本/体积限制要求）。建议：1) 限制渲染页数上限与单图字节上限，超限跳过并记日志；2) 改为落盘引用（file:// 或自定义协议）而非 base64 内联；3) 边读边写，避免整本图片同时驻留内存。

## 65. [high/security] `electron/parsers/pdf.ts:240`

```
await fsp.rm(imageDir, { recursive: true, force: true })
```

这里对调用方传入的 `imageDir` 无条件执行递归删除（`fsp.rm(..., {recursive:true, force:true})`），存在误删用户数据的风险：本仓库当前调用方（`electron/import.ts`、`pdf-vision.ts`）传的是 `mkdtemp` 目录，但 `renderPdfPages` 是导出的公共 API，一旦未来某处传入书本资源目录/笔记目录，整个目录内容会被静默清空，属于数据丢失类缺陷。另外 `pdf-vision.ts` 是分批次循环调用本函数，每一批都会把上一批已渲染的 `page-*.jpg` 全部删掉，语义上也是“意外清空”。建议只删除本函数自己产生的文件（`page-*.jpg`），或校验 `imageDir` 必须位于 `os.tmpdir()` 之下再删除。

## 66. [high/bug] `electron/parsers/pdf.ts:242`

```
const child = spawn('swift', [script, sourcePath, imageDir, pages.join(','), '1.25', '0.72'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
```

`stdout` 被设为 `pipe` 但从未消费。`scripts/pdf-render.swift` 每渲染一页都会 `print(file.path)`（见脚本第 55 行），批量渲染数百页时 stdout 会填满管道 64KB 缓冲区，子进程阻塞在写 stdout 上，直到 `setTimeout` 超时被 kill 并返回 `[]` —— 表现就是“图表渲染随机失败”。同时 `stderr` 无上限累加，极端情况下会撑大主进程内存。建议把 stdout 改为 `ignore`（或同样 drain），并对 stderr 做长度上限截断；`child.kill()` 只发 SIGTERM，建议超时后补一次 `child.kill('SIGKILL')` 以避免孤儿子进程继续写目录。

## 67. [high/bug] `electron/parsers/text-book.ts:0`

```
const REFERENCE_HEADING = String.raw`(?:参考文献|参考书目|引用文献|文献目录|注释|尾注|脚注|索引|延伸阅读|推荐阅读|进一步阅读|References?|Bibliography|Notes?|Endnotes?|Footnotes?|Index|Further\s+Reading)`
```

`Notes?`/`Index`/`书目`/`注释` 这类高频词加上后缀 `(?:$|[与和及、\s：:].*)`（其中含 `\s`、`：`），会把正文里的普通行首句子误判成“参考文献标题”，例如 `Note: 参见附录 B`、`Index of Subjects and Authors`、`注释：本节数据来源于…`。一旦命中，`splitTextIntoChapters`/`chaptersFromHtml` 在 `skipReferences=true` 时会把该位置直到下一个标题之间的所有内容整段丢弃，属于静默数据丢失，且导入后用户无从发现。建议：①对英文条目要求词边界与标题式大小写（后续单词首字母大写、行内不含句末标点）；②中文条目要求整行即标题（长度上限更严，如 ≤20）；③被跳过的内容长度/位置打一条 warn 日志便于回溯。

## 68. [high/security] `electron/parsers/url.ts:0`

```
$('script, style, noscript, canvas, iframe, form, nav, header, footer, aside').remove()
```

正文清洗只删标签、不清属性，存在存储型 XSS：抓取到的网页正文（`contentHtml`）会入库并在 `src/components/Reader.tsx` 中用 `dangerouslySetInnerHTML` 渲染。当前只移除了 script/style 等标签，但以下载荷会原样保留：
- 内联事件属性：`<div onclick="…">`、`<img src="data:…" onerror="…">`（注意 `inlineRemoteImages` 对 `data:` 开头的 src 直接放行，属性不会被清理）；
- `javascript:` 伪协议链接：`<a href="javascript:…">`；
- 未列入移除清单的向量标签：`object`、`embed`、`link`、`base`、`meta`（`http-equiv=refresh` 会触发跳转）、`template`、`frame`、`applet`。
建议：白名单化标签与属性（或显式删除 `on*` 属性、`href/src/action` 中的 `javascript:`/`vbscript:`），并补充上述向量标签；最好复用统一的 sanitizer 而不是手写选择器列表。

## 69. [high/security] `electron/parsers/url.ts:24`

```
const privateHost =
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
```

内网地址判定存在明确绕过：
1. IPv6 字面量在 `URL.hostname` 中带方括号（`new URL('http://[::1]/').hostname === '[::1]'`），因此 `host === '::1'` 永不成立，`http://[::1]/`、`http://[0:0:0:0:0:0:0:1]/`、以及映射到回环的 `http://[::ffff:127.0.0.1]/` 都能直接访问本机。
2. 遗漏常见内网/元数据域名与网段：`*.localhost`、`metadata.google.internal`、IPv6 ULA/链路本地 `fc00::/7`、`fe80::/10`，以及 CGNAT `100.64.0.0/10`（Tailscale 等）。
建议：去掉方括号后把 IPv4/IPv6 解析成字节做网段判定（含 IPv4-mapped IPv6），并把主机名统一转小写后额外拒绝 `.localhost`/`.internal` 后缀；如条件允许，最好先解析 DNS 再校验 IP，避免 DNS Rebinding。

## 70. [high/bug] `electron/parsers/wechat-reading.ts:169`

```
// 「想法：」后面单独换行的内容继续算进上一条笔记。
    if (noteWantsContinuation) {
      noteLines.push(line)
      noteWantsContinuation = false
      pendingBlank = false
      continue
    }
    if (pendingBlank) {
      flush()
      pendingBlank = false
    }
    if (noteStarted) flush()
```

**多行笔记被截断并误分类为「划线原文」（笔记数据错乱）**

`noteWantsContinuation` 只接管紧跟「想法：」的**第一行**，随后立即置为 `false`；而下面第 137 行的 `if (noteStarted) flush()` 会在遇到第二行笔记内容时先把「只含第一行笔记、text 为空」的条目 push 出去，再把剩下的笔记文字当作新的划线原文。

以注释声明的目标格式为例：
```
想法：
笔记第一行
笔记第二行
```
实际产出是两条 entry：`{text:'', note:'笔记第一行'}`、`{text:'笔记第二行'}`，与「续行仍算上一条笔记」的注释意图不符，属于导入管线的静默数据错乱。

建议：`noteStarted` 为真且未出现空行/新章节时，持续把行追加到 `noteLines`，直到遇到标题、划线前缀或空行边界再 flush。

## 71. [high/bug] `electron/pdf.ts:20`

```
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinread-pdf-'))
  const file = path.join(dir, 'export.html')
  fs.writeFileSync(file, html, 'utf8')
```

临时目录的资源泄漏：`mkdtempSync` 在 `try` 之外执行，随后的 `fs.writeFileSync`（磁盘满/权限不足）与 `new BrowserWindow`（app 未 ready、窗口数超限）都在 `try` 之前，一旦抛错 `finally` 根本不会执行，`thinread-pdf-*` 目录（含用户整篇书稿 HTML）就永久残留在 `os.tmpdir()` 中，多次失败会不断堆积敏感内容。应把「创建目录 → 写文件 → 建窗口」整体纳入 try/finally 保护范围。

## 72. [high/security] `electron/pdf.ts:34`

```
window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
```

IPC 边界加固不足：`app:save-pdf` 直接把渲染进程传来的 `rawHtml` 落盘并 `loadFile`，并不保证一定来自 `buildBookBlogHtml`（注释与实际数据来源不符）。虽然关掉了 javascript 并 deny 了新窗口，但没有拦截主框架导航与子资源请求——`<meta http-equiv="refresh">`、`<iframe src="http://...">`、外链资源仍会让这个隐藏窗口去加载任意外部 URL，随后 `printToPDF` 打印的就是外部页面内容（可造成导出内容被替换/本机向内网发起请求）。建议补上 `will-navigate` 拦截，并用 `webRequest.onBeforeRequest` 只放行 `file://` 协议；同时建议对该 HTML 做大小上限校验。

## 73. [high/other] `electron/reader-style.ts:25`

```
theme:
      raw.theme === 'plain' || raw.theme === 'warm' || raw.theme === 'folio'
        ? raw.theme
        : 'paper',
```

**Bug(theme 白名单漏掉 `'night'`)**:`ReaderStyle.theme` 的联合类型包含 `'night'`(shared/types.ts:108),`src/components/SettingsDialog.tsx` 里也有 `['night', t('夜间')]` 选项,`useReaderStyle.loadStoredTheme` 同样接受 `'night'`。但这里的白名单不含 `'night'`,导致用户选择“夜间”后,经 `books:saveStyle` → `db-books.saveBookStyle` → `normalizeReaderStyle` 落盘时被静默改写为 `'paper'`;重新打开书籍(`getBookStyle` / `parseStyleJson`)主题就丢了。另外兜底值写死 `'paper'` 与 `DEFAULT_READER_STYLE.theme === 'folio'` 不一致:`parseStyleJson(null)` 返回 folio,而 `parseStyleJson('{"fontSize":18}')` 返回 paper,同一份配置两条路径结果不同。

建议:白名单补齐 `'night'`,并把兜底改为 `DEFAULT_READER_STYLE.theme`。

## 74. [high/bug] `electron/readwise.ts:135`

```
const text = highlight && highlight !== title ? highlight : body
    if (!text && !note) continue
```

存在划线内容被静默丢弃的路径：当 `document.title`（即划线文本）经 `plainText` 后与 `title` 相同（典型场景：parent 未命中，title 回退为 `document.title`，或标题恰好等于高亮文本）时，`text` 会取 `body`；若该文档没有 `html_content`/`summary`（Reader 的 highlight 文档通常就没有），`text` 与 `note` 同时为空，条目被 `continue` 跳过——用户的一条真实划线数据就此丢失。建议在这种情况下回退使用 highlight 本身。

