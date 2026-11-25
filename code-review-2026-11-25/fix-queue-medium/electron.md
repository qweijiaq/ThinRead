# medium 待修：electron（共 276 条）

排序：security → bug → performance → test → other → maintainability → documentation → style。按顺序处理，做完预算就停。

## 1. [security] `electron/ai/book-compose.ts:405`

```
`成稿偏好：${lengthRule(args.options.length, sourceChars)}`,
    `语气：${VOICE_RULES[args.options.voice]}`,
```

`args.options` 来自渲染进程 IPC，属于不受信任输入；`VOICE_RULES[args.options.voice]` 没有兜底，一旦 voice 为 `undefined` 或枚举外的值，prompt 中会拼出字面量“语气：undefined”，静默降低成稿质量且难以定位。`length` 同理（非 'tight' 会被当作 full）。建议在此处（以及 `frameLongBook` 中相同写法）加校验或默认值：`VOICE_RULES[args.options.voice] ?? VOICE_RULES.calm`，并在 IPC 入口做一次 options 归一化。

## 2. [security] `electron/ai/models.ts:62`

```
const response = await fetch(endpointFor(provider, baseUrl), {
      headers,
      signal: AbortSignal.timeout(15_000),
    })
```

**安全（API Key 可能随重定向外泄）**：`fetch` 默认跟随 3xx。undici 在跨源重定向时只剥离 `Authorization`，不会剥离 `x-api-key`，因此 Anthropic 的 Key 会被原样转发到用户不可控的第二跳主机（OpenAI 兼容网关填错/被劫持时同理）。同时这里也未校验 baseUrl 的 scheme（仅字符串拼接）。建议显式 `redirect: 'error'`（或 'manual'），并在拼接前用 `new URL()` 校验仅允许 http/https。

## 3. [security] `electron/ai/note-images.ts:101`

```
const parsed = parseDataUrl(dataUrl)
  if (!parsed) return null
```

解码前对输入体积没有任何上限：`MIN_IMAGE_BYTES` 只是下限。章节 HTML 里的 `<img src="data:...">` 来自 EPUB/网页/微信读书等外部导入内容，属于不可信输入；一张几十 MB 的原图（或刻意构造的超大 base64）会被完整 `Buffer.from` 并交给 `loadImage` 解码成位图，在 Electron 主进程里造成尖峰内存/卡顿，最多 8 张串行叠加会更糟。建议增加 `MAX_INPUT_BYTES`（如 12MB）上限，超限直接跳过、只保留图注。

## 4. [security] `electron/ai/replay.ts:63`

```
fs.mkdirSync(recordDir, { recursive: true })
```

录制目录存在敏感数据落盘权限问题：注释明确说明 fixture 含“完整提示词（也就是书的内容）”，而 README 推荐的目录是 `/tmp/ai-fixtures`。`mkdirSync`/下面的 `writeFileSync` 默认使用 0o777&~umask（目录 0755、文件 0644），同机其他用户可直接读取受版权保护的书籍内容与模型输出。建议显式收紧为 `mode: 0o700` / `0o600`。

## 5. [security] `electron/ai/usage.ts:50`

```
const direct = pricing[model]
  if (direct) return direct
```

原型链查找风险：`pricing[model]` 未校验自有属性，`model` 直接来自日志 JSON（外部可控）。当日志里的模型名为 `__proto__`、`constructor`、`toString` 等时，`pricing[model]` 会命中原型链上的对象/函数并且为真值，被当作 `AiModelPrice` 返回，随后 `price.inputPerMTokens` 为 `undefined`，`cost` 变成 `NaN` 并污染 `totalCost`/`days[].cost`，还会让 `sort` 比较器返回 `NaN` 导致排序结果不稳定。建议只接受自有属性（Node 16.9+ 可用 `Object.hasOwn`）。

## 6. [security] `electron/app-lock.ts:14`

```
export function verifyAppLock(passcode: string, record: AppLockRecord | null | undefined): boolean {
  if (!record?.salt || !record.hash) return false
```

应用锁校验缺少主进程侧的失败次数限制/退避延迟，存在暴力破解风险：目前唯一的节流是渲染层 `AppLockScreen.tsx` 里的 `cooldown`，攻击者可直接通过 IPC 通道 `app:verify-lock`（`electron/ipc.ts`）反复调用 `verifyAppLockPasscode` 绕过。而 `isUsablePasscode` 允许最短仅 4 位口令（数字 PIN 空间只有 10^4），在不限速的情况下离线/在线爆破成本极低。建议在主进程内维护失败计数与指数退避（如连续失败后延时递增、超过阈值锁定并需要重启/持久化冷却时间戳），并在成功验证后重置计数。

另外此处未做运行时类型校验：`passcode` 来自渲染进程，若传入 `null`/非字符串，`scryptSync` 会抛错并静默返回 false（虽不致命，但会掩盖调用方缺陷），建议显式 `typeof passcode !== 'string'` 时提前返回。

## 7. [security] `electron/db-books.ts:1175`

```
conn.prepare(`INSERT INTO ${table} (${columns}) VALUES (${placeholders})`).run(
    ...keys.map((key) => row[key] as never),
  )
```

SQL 由字符串拼接生成：表名 `table` 未做任何转义或白名单校验，列名来自 `JSON.parse` 的 payload（`restoreTrashedBook` 的 book_trash 数据若被篡改可注入任意列名，甚至覆盖 `id` 主键）。虽然当前调用方传的是字面量，风险有限，但仍建议加表名白名单 + `"table"` 转义，并把值类型收窄为 `string | number | null`，去掉 `as never` 这类绕过类型检查的断言。

## 8. [security] `electron/db-merge.ts:109`

```
if (col === 'file_path' && options.booksRoot) {
              const sourcePath = String(row.file_path ?? '')
              return path.join(options.booksRoot, bookId, path.basename(sourcePath || 'source'))
            }
```

bookId 直接来自快照数据库（不受信任的外部文件），未做任何校验就拼进 `path.join(options.booksRoot, bookId, ...)`。若快照里的 id 为 `..` 或含路径分隔符（如 `../../..`），生成的 file_path 会指向 booksRoot 之外的目录，后续打开书时会去读非预期路径的文件，等于把路径穿越从数据库字段带进文件系统。建议先用白名单校验 bookId（如 UUID/`^[A-Za-z0-9_-]+$`，并显式拒绝 `.`/`..`），不合法则跳过并计入 skipped。另外这里的局部变量 `sourcePath` 遮蔽了函数入参 `sourcePath`（快照文件路径），同名不同义极易误改，建议重命名为 `srcFilePath`。

## 9. [security] `electron/db.ts:611`

```
const escaped = target.replace(/'/g, "''")
  database().exec(`VACUUM INTO '${escaped}'`)
```

`VACUUM INTO` 通过字符串拼接生成 SQL。这里虽然做了 `''` 转义，但把文件系统路径嵌入 SQL 文本本身就是脆弱写法（后续有人改成别的转义/拼接方式极易引入注入或语法错误）。SQLite 3.27+ 支持 `VACUUM INTO ?` 的参数绑定，应直接使用 prepared statement，既消除转义逻辑也避免路径中特殊字符带来的失败。

## 10. [security] `electron/diagnostics.ts:28`

```
} catch {
    return value.split('?')[0] ?? value
  }
```

`redactUrl` 的注释承诺“去掉可能带 token 的 query 与用户名密码”，但 catch 分支的兜底只切掉了 `?` 之后的内容：当 `new URL()` 解析失败时（例如 `http://user:token@localhost:abc/v1` 这类端口非法、或缺少 scheme 的畸形 baseUrl），原始字符串会连同 `user:token@` 凭据和 `#fragment` 一起被写进 system.json，而诊断包是设计给用户对外分享的，等于泄露凭据。建议兜底路径也做同样的清洗（去掉 `//` 与第一个 `@` 之间的 userinfo、截断 `#`）。

## 11. [security] `electron/html.ts:213`

```
if (cleaned !== original) $(child).replaceWith(cleaned)
```

`$(child).replaceWith(cleaned)` 会把字符串按 HTML 解析。`$(child).text()` 拿到的是已解码实体（`&lt;` → `<`），再 replaceWith 回去等于把原本的纯文本重新变成标签。由于本函数在 AI 返回路径上是**在 `sanitizeChapterHtml` 之后**调用的（`format.ts:165`），模型输出的 `&lt;img src=x onerror=…&gt;` 这类已转义文本会在清洗之后被还原成真实节点，绕过 XSS 防护；同时 replaceWith 会把文本节点拆散，破坏 `<pre>` 内空白。应显式创建文本节点。

## 12. [security] `electron/ipc.ts:2791`

```
ipcMain.handle('settings:save', (_event, patch: SettingsPatch) => saveSettings(patch))
```

本文件其余外部输入通道基本都走 `parseIpc(...)` 做 zod 运行时校验（如 `notes:create`、`books:delete`），但 `settings:save` 把渲染进程对象原样声明为 `SettingsPatch` 直接传入。`settings.ts` 的 `saveSettings` 会无条件执行 `patch.baseUrl.trim()` / `patch.model.trim()`（第 540-541 行），因此渲染进程发来 `{}` 或字段类型不符时会抛 TypeError（错误信息对用户无意义），而 `provider` 这类枚举字段也会被无校验持久化，后续所有 AI 调用都会带着坏配置执行。建议在 IPC 边界加 `settingsPatchArgs` schema，或至少在 handler 内做字段类型收敛。

## 13. [security] `electron/ipc.ts:3285`

```
const folder = (typeof defaultDirName === 'string' ? defaultDirName : '')
        .replace(/[\\/:*?"<>|#%{}]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40)
      const dir = path.join(result.filePaths[0]!, folder || '页边-小红书')
```

目录名清洗只替换了 `\\/:*?"<>|#%{}`，`.` 不在黑名单里：当 `defaultDirName` 为 `..`（或 `.. ..` 这类含空格形式）时，`path.join(result.filePaths[0]!, folder)` 会解析到用户所选目录之外（其父目录），把图片写到用户没有明确授权的层级。建议在 join 前拒绝任何由 `.` 组成的分段，例如 `const safeFolder = /^[.\\/]+$/.test(folder) ? '' : folder`，并在写入前用 `path.resolve` 校验结果仍以用户选择的目录为前缀。

## 14. [security] `electron/ipc/extras.ts:49`

```
ipcMain.handle('opds:import', (_event, entry, auth?: unknown) =>
    importOpdsBook(entry, dataDir, auth as { username?: string; password?: string } | undefined),
  )
```

`opds:import` / `opds:list` 绕过了本文件其他 handler 都在使用的 `parseIpc` 白名单校验：`entry` 完全没有类型检查，若渲染层传入 `null`/字符串，下游 `assertHttp(entry.url)` 会抛出 `Cannot read properties of null` 这类原始 TypeError 给渲染层；`auth` 直接用 `as` 断言把任意对象当作 `{ username, password }`，非字符串字段会进入 `Buffer.from(...)` 拼出错误的 Authorization 头。考虑到渲染层会加载导入的 EPUB/网页内容，一旦存在 XSS，IPC 边界就应继续做 schema 校验而不是信任断言。建议在 shared/ipc-schemas.ts 增加 `opdsEntryArgs` / `opdsAuthArgs`（url 限定 http/https、长度上限，auth 字段 `string().max()`），并统一用 parseIpc 解析。

## 15. [security] `electron/ipc/extras.ts:56`

```
ipcMain.handle('sync:webdav-save', (_event, input) => saveWebDavConfig(input as Parameters<typeof saveWebDavConfig>[0]))
```

`sync:webdav-save` 把渲染层传来的任意对象直接断言成 `saveWebDavConfig` 的参数，绕过了参数校验。WebDAV 配置包含服务器地址、账号与口令，未经校验的字段（超长字符串、非字符串类型、多余键）会被持久化进 settings，后续 `testWebDavConnection` / push 时可能在下游抛出难以定位的异常，也可能写入非法 URL 让后续请求走向意外主机。建议同样用 zod schema 约束 url（http/https、长度上限）、username/password 类型后，再调用保存函数。

## 16. [security] `electron/ipc/extras.ts:58`

```
ipcMain.handle('sync:webdav-push', (_event, passphrase?: unknown) =>
    pushWebDavSnapshot(dataDir, typeof passphrase === 'string' ? passphrase.slice(0, 200) : ''),
  )
```

加密口令的处理存在两个问题：1) 一致性——`sync:push` / `sync:merge` / `sync:pull` 对非字符串口令会抛错，而这里的 WebDAV 系列 handler 把任何非字符串（对象、number、null）静默降级为 `''`，即“用户以为已加密、实际推送了明文快照到 WebDAV 服务器”，属于敏感数据泄露风险；2) 重复——`typeof passphrase === 'string' ? passphrase.slice(0, 200) : ''` 在本文件重复了 6 次，`'同步快照名称无效。'` 的名称校验重复了 5 次，且 200 这个魔法数字没有任何注释说明来源（应与快照加密模块的口令长度上限对齐）。建议抽出统一的 `readPassphrase` / `assertSnapshotName` 辅助函数，并对非法类型统一抛错。

## 17. [security] `electron/main.ts:305`

```
const internal =
      (devUrl && url.startsWith(devUrl)) || url.startsWith('file://') || url.startsWith('about:blank')
```

**`will-navigate` 放行了任意 `file://` 目标，白名单过宽**

本应用的正文内容来自外部导入（EPUB/PDF/网页抓取/微信读书/Readwise），这些都是不可信数据；一旦渲染侧存在注入面，`url.startsWith('file://')` 允许导航到本机任意路径（如 `file:///Users/xxx/.ssh/...` 或应用数据目录下的其他文件），等于把 `sandbox: true` 的隔离效果削弱了一层。

建议把允许范围收敛到应用自身目录，例如：

```ts
const appUrl = pathToFileURL(appRoot).toString() + '/'
const internal = (devUrl && url.startsWith(devUrl)) || url.startsWith(appUrl) || url === 'about:blank'
```

## 18. [security] `electron/opds.ts:30`

```
return { Authorization: `Basic ${Buffer.from(`${auth.username ?? ''}:${auth.password ?? ''}`).toString('base64')}` }
```

Base64 不是加密：`assertHttp` 同时放行 `http:`，此时 OPDS 账号口令会在链路上明文可见（中间人可直接还原）。建议仅在 `https:` 或明确的 localhost 场景附加 Basic 头，其余情况抛出中文提示引导用户改用 https 地址；同时可把该函数返回的头在日志中脱敏，避免误打日志。

## 19. [security] `electron/parsers/docling.ts:182`

```
} else if (!env.HF_ENDPOINT) {
    env.HF_ENDPOINT = 'https://hf-mirror.com'
  }
```

硬编码第三方镜像域名：这里把模型下载地址静默切到 hf-mirror.com（非官方源），既没有校验/开关，也无法在设置里调整，属于供应链信任风险；同时该 URL 属于业务配置常量，不应散落在函数体内。建议提取为顶部常量并通过 settings/环境变量可覆盖，同时向用户明示下载源。另：`{ ...process.env }` 会把主进程完整环境（可能含第三方 API Key）透传给外部 Python 脚本，建议改为 PATH/HOME/HF_* 等白名单。

## 20. [security] `electron/parsers/document.ts:29`

```
const files = unzipSync(new Uint8Array(buffer))
  const documentXml = files['word/document.xml']
```

`unzipSync` 会把整个 .docx 一次性全量解压进内存，包括 `word/media/` 下的全部图片，而这里实际只需要 `word/document.xml` 和 `docProps/core.xml` 两个条目。后果有两个：1) 大文件（含高清图的 docx 常常上百 MB）会成倍放大内存占用；2) 遇到恶意构造的 zip bomb（压缩比极高）时会在主进程直接 OOM 崩溃，没有任何上限保护。另外 fflate 抛出的错误是英文底层信息（如 "unexpected signature"、"invalid stored block lengths"），会原样透到用户界面，与文件内其它“中文可读提示”的风格不一致。建议先枚举条目、对解压后体积设上限并只读取所需文件，同时用 try/catch 包成中文错误。

## 21. [security] `electron/parsers/pdf-cover.ts:36`

```
const child = spawn('swift', [script, 'cover', sourcePath, target], { stdio: ['ignore', 'ignore', 'ignore'] })
      const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS)
```

两处隐患：
1) 注入面：`sourcePath` 直接作为 swift 的位置参数，若路径以 `-` 开头（例如文件名 `-c`、`-o` 之类，导入路径来自用户选择/数据库记录）会被 swift 驱动当作编译选项解析，建议用 `--` 分隔或以 `path.resolve` 归一化后再传入，确保一定是绝对路径。
2) 进程树未清理：`swift xxx.swift` 会先编译再 fork 出真正的渲染进程，超时/取消时只 `child.kill('SIGKILL')` 杀的是驱动进程，实际渲染子进程可能存活并继续写 `target`；而本函数 `finally` 已经先 `fs.rm(target)`，随后被删的文件会被孤儿进程重新创建，造成临时文件泄漏（每次失败都留下最多几十 MB 的 PNG）和残留进程。建议 `detached: true` 并在超时时 `process.kill(-child.pid, 'SIGKILL')` 杀整个进程组。

## 22. [security] `electron/parsers/pdf-ocr.ts:120`

```
const child = spawn('swift', [script, sourcePath, String(MAX_OCR_PAGES), String(startPage), String(endPage)], {
```

主进程缺少入参自校验（renderer 只是 UI 层校验，IPC 仍是可信边界）：1) `sourcePath` 直接作为 argv 传给 `swift`，若路径以 `-` 开头（相对路径/异常文件名）会被 swift 驱动当作命令行选项解析，建议先 `path.resolve` 规整为绝对路径；2) `startPage > endPage` 或 `startPage` 超出总页数时未校验，会让 meta 回传的 `rangePages` 变成 0 或负数，进而使进度与 `fullDocument` 判定异常。

## 23. [security] `electron/parsers/url.ts:83`

```
if (!response.ok) throw new Error(`HTTP ${response.status}`)
        assertFetchableUrl(response.url || target.toString())
```

SSRF 风险：这里在请求发出「之后」才校验 `response.url`，说明内网请求实际上已经打出去了（例如公网站点 302 跳到 `http://169.254.169.254/` 或 `http://127.0.0.1:xxxx`），探测/攻击效果已经达成，只是响应体没被使用。建议改成 `redirect: 'manual'`，逐跳取 `Location` 并用 `assertFetchableUrl` 校验后再手动跟进（限制跳数），否则白名单校验形同虚设。

## 24. [security] `electron/parsers/wechat-reading.ts:45`

```
.replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
```

**HTML 实体解码顺序错误 + 在标签剥离之后解码，存在二次解码与注入风险**

1) `&amp;` 先于 `&lt;`/`&gt;` 被替换，导致原本转义安全的 `&amp;lt;` 被**双重解码**成 `<`（正确结果应是字面量 `&lt;`）。
2) 实体解码发生在 `.replace(/<[^>]+>/g, '')` 之后，`&lt;script&gt;`、`&lt;img src=x onerror=…&gt;` 会在解析结果中还原成真实标签字符串；这些文本随后会写入 SQLite 并被渲染/再导出（HTML、Markdown 草稿重写），下游若忘记转义即形成存储型 XSS，同时也会破坏后续再次调用 `stripHtmlToText` 的结果（非幂等）。

建议改为**单次扫描**解码（一个合并正则 + 查表），并把 `&amp;` 放在最后一步处理；同时 `decodeCodePoint` 对越界值返回 `''` 会静默删字符，对孤立代理项（如 `&#xD800;`）应替换为 U+FFFD，避免写入 JSON/SQLite 时出现非法字符串。

## 25. [bug] `electron/ai/book-compose.ts:89`

```
if (!entry.createdAt || Date.now() - Date.parse(entry.createdAt) > COMPOSE_CACHE_TTL_MS) return null
    return (entry.value ?? null) as T | null
```

缓存 TTL 判断存在两个问题：1) `Date.parse(entry.createdAt)` 对非法时间串返回 `NaN`，`Date.now() - NaN > COMPOSE_CACHE_TTL_MS` 为 `false`，于是 createdAt 损坏的条目会被当作“永不过期”直接返回，TTL 失效；2) 过期条目只是返回 null，文件仍留在磁盘上，只有超出 `COMPOSE_CACHE_MAX_FILES` 时才被 mtime 清理，长期会积累无效缓存。另外返回值被强转为 `T` 未做结构校验，若缓存内容是 `{}` 或字符串，`finalEdit`/`frameLongBook` 会把缺字段的对象原样返回，最终在下游抛出“合并结果为空”这种误导性错误。

## 26. [bug] `electron/ai/book-compose.ts:172`

```
const fastTrack = args.mode === 'fast' && sourceChars <= editorChars
  if (sourceChars <= SINGLE_PASS_CHARS || fastTrack) {
```

`fastTrack` 分支是恒假的冗余条件（死逻辑）：`mode === 'fast'` 时 `finalEditorChars` 返回 24_000，与 `SINGLE_PASS_CHARS = 24_000` 完全相同，因此 `fastTrack === true` 必然蕴含 `sourceChars <= SINGLE_PASS_CHARS === true`，`|| fastTrack` 永远不可能额外生效。如果原意是“快速档允许更大的单次终审阈值”，应让 `finalEditorChars('fast')` 大于 `SINGLE_PASS_CHARS`（例如用独立的 `FAST_SINGLE_PASS_CHARS` 常量），否则请直接删掉 `fastTrack` 变量与 `|| fastTrack`，避免误导后续维护者以为快速档有特殊通道。

## 27. [bug] `electron/ai/book-compose.ts:216`

```
await Promise.all(Array.from({ length: workers }, worker))
```

`Promise.all` 在某个 worker 抛错时只会让聚合 Promise 拒绝，其余正在运行的 worker 不会被取消：它们会继续发起模型请求（继续计费）、继续写入 `sections` 并调用 `args.onProgress` 上报“正在整理第 N/M 组”，在调用方已经认为本次合并失败之后仍产生副作用。建议在 catch 分支中用一个内部 `AbortController` 主动终止兄弟请求（并把它 linked 到 `args.signal`），或改用 `Promise.allSettled` + 统一汇总错误，保证“失败即停止”。

## 28. [bug] `electron/ai/classify.ts:79`

```
confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.8,
```

百分比形式的置信度很常见（模型返回 `90`、`100`）。当前实现直接把大于 1 的值钳到 `1`，等价于“绝对确信”，会让 `unknown`/`ad`/`nav` 立刻满足 `shouldAutoHide` 的阈值而被自动隐藏——这与“不要过度删除”的 prompt 约束相矛盾。

建议识别 >1 的量纲并按百分比换算，无法判定时给保守默认值：

## 29. [bug] `electron/ai/classify.ts:83`

```
if (chapters.length === 0) continue
      const checked = classifySchema.safeParse({ chapters })
```

模型的 `kind` 只要有一行落在枚举外（很常见：`"body"`、`"正文"`、`"toc"`、`"other"`），`classifySchema.safeParse` 就会整体失败，函数返回 `null`，从而触发一次额外的重试调用，仍失败则整本回退本地规则。为了单行的脏值牺牲整批结果，属于不必要的脆弱性。

建议在 map 阶段就过滤/归一化非法 kind：

## 30. [bug] `electron/ai/client-identity.ts:12`

```
const OPENCODE_SESSION_ID = randomUUID()

export function clientRequestHeaders(provider: ProviderId): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': THINREAD_USER_AGENT }
  if (provider === 'opencode' || provider === 'opencode-go') {
    headers['x-opencode-session'] = OPENCODE_SESSION_ID
  }
```

注释声明「OpenCode Go 要求同一段对话使用稳定的 session ID」，但实现是模块级常量，粒度是「整个进程运行」而不是「一段对话」。后果：
1) 同一进程内所有会话/所有书籍的读薄、卡片任务共用一个 session，服务端按 session 做路由与 prompt 缓存时会产生跨会话的缓存键串扰（不同 system prompt 反复挤占同一 session，命中率反而下降），也可能触发服务商侧的会话限流；
2) 若 provider 端把同一 session 的请求视为同一会话上下文，会混淆不同对话，属于潜在的正确性风险；
3) 进程长时间常驻（Electron 桌面应用常见）时该 ID 事实上是长期设备级标识，与注释描述的「重启后换新 ID」语义不一致。

建议把 session 粒度上抛给调用方：`clientRequestHeaders(provider, sessionId?)`，由对话层（conversationId / chapterJobId）传入，缺省再回落到进程级 ID；同时更新注释描述实际行为。

## 31. [bug] `electron/ai/code-assist.ts:41`

```
if (/python|\bpy\b/.test(hint) || /^\s*(def|class|import|from)\b/m.test(code)) return '#'
  if (/sql/.test(hint)) return '--'
  if (/html|xml/.test(hint)) return '<!-- ... -->'
```

两个问题：1) 当 `language` 为空时，仅凭代码里出现行首 `import`/`from`/`class`/`def` 就判定为 Python 并返回 `#`，Java/Kotlin/TS/Go 代码（`import java.util.List;`、`class Foo {`）会被误判，修复提示因此要求模型用 `#` 注释混入正文，直接产出语法非法的代码；2) HTML/XML 分支返回的是块注释 `'<!-- ... -->'`，但提示词写的是“行注释符”，模型可能只复制半截 `<!--`，破坏代码块结构。建议：内容推断只在 hint 为空且命中强特征（如 `def ...:` / `print(`）时生效，并对非 Python 语言优先走 `//`；同时把提示改为区分“行注释符 / 块注释符”，HTML 分支返回 `<!-- -->` 并注明成对使用。

## 32. [bug] `electron/ai/code-assist.ts:151`

```
const retryBudget =
        response.finishReason === 'length'
          ? Math.min(16_000, budget * 2)
          : Math.min(12_000, budget + 2_000)
      response = await run(retryBudget, true)
```

fix 模式在同一个 `run` 里串联发起了两次生成调用（各自 `timeoutMs: 120_000`），但 `abortSignal: args.signal` 是同一个信号；调用方 `chapters:code-assist` 传入的是 `AbortSignal.timeout(120_000)`（见 electron/ipc.ts:1023）。也就是说第一次调用一旦耗时接近 120s，重试请求会在发出瞬间或中途被 abort，用户得到的是无意义的超时错误，且第一次调用的 token 成本已经消耗。建议：要么把外层总超时放大到“两次调用之和”（并在本文件用注释说明预算），要么为重试单独构造一个新的 signal / 用剩余时间预算收敛第一次调用的 timeoutMs。

## 33. [bug] `electron/ai/code-assist.ts:250`

```
const needle = compactCode(code)
  let target = root.find('pre').filter((_, element) => compactCode($(element).text()) === needle).first()
  if (target.length === 0) target = root.find('pre').filter((_, element) => $(element).text().includes(code.trim())).first()
  if (target.length === 0) throw new Error('找不到这段代码，可能已经被重新排版。')
  const changed = normalizeCode(target.text()) !== normalizeCode(fixedC
```

定位目标 `<pre>` 时使用 `compactCode`（删除所有空白）做等值比较，会误命中：本文件的修复提示明确包含“缩进混乱”（fix 模式），而 Python/YAML 等语言的代码块仅有缩进差异时 compact 后完全相同；同一段短代码在章节里重复出现时 `.first()` 也会拿第一个匹配块，可能把修复结果写入用户并未选中的那个代码块。建议先用 `normalizeCode($(el).text()) === normalizeCode(code)` 精确匹配，匹配不到再退到 compact 与 `includes`，并在多个候选命中时抛出“定位到多个代码块，请重试”而不是静默取第一个。

## 34. [bug] `electron/ai/code-assist.ts:259`

```
target.removeAttr('data-code-understood')
    target.next('.code-understanding').remove()
```

清理过期代码理解只删了紧邻的下一个兄弟节点。`insertCodeUnderstanding` 生成的 aside 带有 `data-code-understanding="${codeKey(code)}"`，这里应利用它：当 `<pre>` 与 aside 之间存在注释/其他元素，或章节被重新排版插入了别的兄弟节点时，`next('.code-understanding')` 删不掉旧块，而 `data-code-understood` 已被移除，下一次“解释代码”会再插入一个 aside，导致同一代码块出现重复说明并写回 SQLite。建议改为按 key 精确删除并覆盖后续兄弟，例如 `target.nextAll('.code-understanding').remove()`，或 `root.find('.code-understanding[data-code-understanding="' + codeKey(code) + '"]').remove()`。

## 35. [bug] `electron/ai/context.ts:20`

```
for (const term of terms) {
    let from = 0
    while (true) {
      const index = lower.indexOf(term, from)
      if (index < 0) break
      score += 1
      from = index + term.length
    }
  }
```

英文/数字 term 使用纯 `indexOf` 子串匹配，没有词边界约束：`ai` 会命中 `said`/`main`/`email`，`14` 会命中 `2014`/`ISO14`，`in` 会命中 `interesting`。由于 `queryTerms` 对拉丁词只要求 `{2,}`，这类误命中会系统性抬高无关段落（以及 `tutor.ts` 里 `relevantCards` 的卡片）得分，导致送进 prompt 的节选与问题不相关。建议对拉丁/数字类 term 增加边界判断后再计分。

## 36. [bug] `electron/ai/context.ts:33`

```
export function retrievePassages(text: string, query: string, budget: number): string {
```

缺少 `budget` 入参防御：若 `budget` 为 0/负数会静默返回空串（调用方 `lab.ts`/`tutor.ts` 拿到空节选却无提示）；若为 `NaN`，`used + length > budget` 与 `used >= budget * 0.9` 恒为 false，会把全部段落一次性塞进结果，等于把整章原文重发，直接造成 token 成本失控。建议在函数入口把预算规整为有限非负整数后再使用。

## 37. [bug] `electron/ai/context.ts:47`

```
for (const row of [...scored].sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (row.score === 0 && picked.size > 0) break
```

逻辑与函数注释不符且会丢失上下文：当所有段落得分为 0（纯符号查询、单字非汉非英查询、或 `queryTerms` 返回空导致 `scoreText` 恒为 0）时，此处 `picked.size > 0` 条件不成立，第一段仍会被加入 `picked`，于是后面 `if (picked.size === 0) return text.slice(0, budget)` 的兜底几乎不会触发，最终只返回 1~2 个段落，远低于调用方给出的 4000~10000 字符预算（`lab.ts`、`tutor.ts`），模型实际拿到的章节原文大幅减少。建议显式处理「全零命中」直接退回章节开头。

## 38. [bug] `electron/ai/format.ts:77`

```
} catch (error) {
      // 单段超时或结构不合法时保留原文，其他段仍可完成。
      if (segments.length === 1) throw error
```

**用户取消被当成“段落排版失败”吞掉**

`formatSignal(parent)` 在用户取消时会 abort，`formatSegment` 抛出的 AbortError 落入这个 catch。多分段场景下：1) 剩余排队分段仍会继续尝试请求（每次都要走到 provider 调用才失败），取消响应被拖慢并产生额外开销；2) `console.warn` 会把取消记录成“段落排版失败”，`note` 也会写成“有 N 段没有完成，已保留原文”，而上层 `formatChapterToDb` 依赖 `signal?.aborted` 才拦住保存，错误语义在日志里被混淆。

建议区分取消与真实失败，取消时直接向上抛出：

## 39. [bug] `electron/ai/format.ts:110`

```
function formatSignal(parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(FORMAT_TIMEOUT_MS)
```

**超时预算不累加，实际可远大于 FORMAT_TIMEOUT_MS**

`formatSegment` 内部为首次请求和 JSON 解析重试各调一次 `formatSignal(args.signal)`，每次都是全新的 180s 窗口（再叠加 `maxRetries: 1` 的 provider 重试），多分段 + 并发 2 时长章节可能连续跑十分钟以上，而常量名与注释暗示的是单次排版上限。对本地应用而言这会占用大量 provider 调用成本并让用户界面长时间卡住。

建议以“开始时刻 + 总预算”的绝对截止时间创建信号（例如在 `formatSegment` 入口拿一个 `AbortSignal.any([parent, 剩余时间])` 并复用），重试时根据剩余时间收紧上限，同时用命名常量区分单请求超时与整体超时。

## 40. [bug] `electron/ai/format.ts:337`

```
if (normalized.length < 4 || seen.has(normalized)) continue
```

**片段过短会造成误判“已说明删除”**

`normalizeForMatch` 会去掉所有空白与标点，`length < 4` 的门槛太低，像“参考”“1998年”这类 4 字符片段极易在正文中重复出现。下面的 `verifyIntegrity` 里只要 `paragraph.includes(snippet)` 成立就认为该段“已在移除清单中说明”，于是模型可以在 `removed` 里塞几条极短片段，让大量被悄悄删掉的段落通过校验（正文丢失）。

建议提高最小长度，并且只接受确实存在于原文中的片段用于该判定（例如 >= 12 个归一化字符）：

## 41. [bug] `electron/ai/format.ts:366`

```
const paragraphs = originalText
    .split(/\n{2,}/)
```

**分段完整性校验实际几乎不生效**

`originalText` 是 `htmlToText` 的输出，而 `htmlToText` 只是在块级元素后 `append('\n')`（并把 `\n{3,}` 收敛为 `\n{2,}`）。对于 `<p>a</p><p>b</p>` 这类没有原始换行文本节点的 HTML，段落之间只有单个 `\n`，`split(/\n{2,}/)` 会把整章切成一个巨型“段落”。结果是 `paragraphs.length` 常为 1，而下面条件要求 `missing.length > 3`，所以“AI 漏掉正文”的检查基本不会触发，只留下长度比例检查在工作。

建议按任意换行切分：

## 42. [bug] `electron/ai/genre.ts:36`

```
return genre ? GENRE_RULES[genre] : ''
```

`GENRE_RULES[genre]` 在运行时并不保证一定有值：genre 最终来源是 SQLite（`electron/db-books.ts` 的 `mapBook` 里 `genre: (row.genre as BookGenre) || 'auto'` 只是类型断言，没有做白名单校验），一旦出现历史遗留值或未来新增/拼错的体裁，这里会返回 `undefined`，但函数签名声明的是 `string`，调用方（`notes.ts`、`book-compose.ts`、`notes-prompts.ts`、`lab.ts`）会把它直接拼进提示词模板，导致 prompt 中出现字面量 "undefined"，污染体裁约束且难以排查。建议加兜底。

## 43. [bug] `electron/ai/jobs.ts:24`

```
targets: [{ id: job.bookId, title: job.title }],
      status: job.status,
      done: job.status === 'done' ? 1 : 0,
```

这里（以及下面单章分支）用 `job.status === 'done' ? 1 : 0` 覆盖了进度，完全忽略了快照里已有的 `job.done` / `job.total`，同时 `detail`、`composeProgress` 也没有落盘。对 compose（整书成稿）这类可能跑几十分钟、涉及多章节的任务，中途取消或进程崩溃后库里记录的是 `done=0 / total=1`，重启续跑时进度归零、从头重新调用模型，既造成不必要的 token 成本，也可能覆盖已生成的读薄稿/成稿内容。建议按快照真实进度持久化（例如 `done: Math.max(0, Math.min(job.done, job.total || job.done))`，或把 `job.done/job.total/composeProgress/detail` 一并放进 `meta`），并确保与重启后的 resume 逻辑字段约定一致。

## 44. [bug] `electron/ai/jobs.ts:58`

```
if (sender && !sender.isDestroyed()) sender.send('ai:job:update', job)
```

`aiJobs` 是主进程全局状态，但更新只推给发起任务的那一个 `sender`（单个 webContents）。多窗口场景下会出现状态不一致：`cancelNotesRuns` / `cancelFormats` / `cancelComposeRuns` / `cancelTranslations` 传入的是“点取消按钮那个窗口”的 sender，于是任务快照在库里和内存中都变成 cancelled，而真正显示进度的那个窗口收不到任何 `ai:job:update`，UI 会一直停留在“进行中”。同样，`sender` 为 null（如后台定时器、窗口已关闭）时其他窗口也完全无感。

建议：广播到所有存活窗口（`BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).forEach(w => w.webContents.send('ai:job:update', job))`），或至少保留 sender 单播之外再补一次全局广播。

## 45. [bug] `electron/ai/lab.ts:387`

```
const parsed = parseJsonObject(response.text)
  const verdict = parsed?.verdict === 'good' || parsed?.verdict === 'partial' || parsed?.verdict === 'off'
```

当 `parseJsonObject` 解析失败（返回 null）时，这里会静默返回 `verdict: 'partial'` + 空 feedback + 空 missing，用户看到的是「部分正确」但没有任何依据，属于误导性的批改结果；`generateQuiz` 对同类失败会明确抛错，两处策略应一致。

## 46. [bug] `electron/ai/lab.ts:496`

```
const containment = shorter.length >= 12 && longer.includes(shorter) ? 0.9 : 0
```

containment 与 Dice 的口径不一致：短卡完整包含于长卡时命中已被限制为 0.9，而下面的 Dice 仍按 `(len(left)-1)+(len(right)-1)` 归一，长卡会把 Dice 拉到很低，于是实际分数被人为压到 0.9，甚至可能因此落不到 `STRONG_DUPLICATE_LEXICAL` 上。更合理的做法是让包含度按长度比例给出，避免「15 字相同前缀」与「整段重复」拿到同一个分数。

## 47. [bug] `electron/ai/lab.ts:510`

```
const { notes } = listMapNotes(500)
```

重复卡片检测的召回完全被这一行截断了：`listMapNotes` 内部按 `importance DESC, updated_at DESC` 排序且 limit 会被 clamp 到 500（见 db-notes.ts），因此只有「最重要的 500 张卡」参与两两比较。库超过 500 条时，低重要度/较旧章节里的重复卡永远不会被比到，而 UI 会把它当成「没有重复」展示给用户，属于静默漏报。建议按书/章节分批扫描（比较本身只在同 book + 同 chapter 内发生，天然可以分片），或在返回值里带上「仅扫描了前 N 条」的部分结果标记。

## 48. [bug] `electron/ai/lab.ts:557`

```
const recent = history.slice(-6)
  const older = history.slice(0, -6)
```

`slice(0, -6)` 是「除最后 6 个元素外的全部」，而这里想做的是「取前 6 条」。当 `history.length === 6` 时 `older` 与 `recent` 重叠，同一批对话会被既摘要化又原样发送；当 `history.length < 6` 时 `older` 为空尚可，但一旦轮数正好卡在边界就会出现重复上下文。应显式按索引切分。

## 49. [bug] `electron/ai/lab.ts:1085`

```
const edgeGraph = mergeRelationAliases(
      normalizeRelationGraph({ ...nodeRaw, nodes: nodeBase.nodes, edges: edgeRaw?.edges ?? [] }, context.bookTitle),
    )
```

这里的第二次 `mergeRelationAliases` 基本是空操作：`nodeBase.nodes` 是上一轮 `mergeRelationAliases` 的输出，别名/label 的重复已被消除，`owners` 不会再发生 union，但每次生成关系边仍要多跑一遍 O(N) 合并，同时让读者误以为这一轮还做了去重。更实际的副作用来自 `{ ...nodeRaw }`：它把第一轮模型输出的 `nodes`/`edges` 一起带进 `normalizeRelationGraph`（虽然 `nodes` 被覆盖，模型第一轮若给了 edges 也会被丢弃后再用第二轮结果，语义容易混淆），而 `normalizeRelationGraph` 内按 id/label 兜底重映射时，若第二轮模型写的是被合并掉的旧 label，边可能被静默改指向或丢弃。建议只传 `edges`，并去掉这一次多余的合并。

## 50. [bug] `electron/ai/lab.ts:1113`

```
const result = await execFileAsync('swift', [script, book.filePath, String(page)], {
      timeout: 120_000,
      maxBuffer: 20 * 1024 * 1024,
    })
```

`execFileAsync` 没有把 `args.signal` 传下去：用户在渲染端点「取消」后，主进程仍会继续等 swift 子进程跑完（最长 120 秒，并且 `maxBuffer` 高达 20MB），既浪费 CPU 也让取消语义失效。node 的 `execFile` 支持 `signal` 选项，应直接传入。

## 51. [bug] `electron/ai/limiter.ts:11`

```
const max = Math.max(1, Math.floor(limit))
```

入参校验不足，非法值会静默退化成“完全不可用”或“完全不限流”两种危险行为：
- `limit` 为 `NaN`（例如 `Number(undefined)`、`parseInt` 失败后误传）时，`Math.floor(NaN)=NaN`，`Math.max(1, NaN)=NaN`，于是 `activeCount < max` 恒为 `false`，**所有 acquire 永久排队**，整个 AI 链路挂死且无任何日志。
- `limit` 为 `Infinity` 时 `max=Infinity`，限流形同虚设，直接绕开注释里想避免的服务商限流/超时和成本失控。
目前只有模块底部的 `aiLimiter` 做了 `Number.isFinite` 保护，而 `createLimiter` 是 `export` 出去的公共工厂，其他地方（或后续新增 provider/测试）直接传值就没有任何保护。建议把校验下沉到工厂内部，并对越界值做上限钳制。

## 52. [bug] `electron/ai/models.ts:44`

```
if (!preset || provider === 'demo') return { models: [], error: '演示模式没有模型列表。' }
```

**错误提示误导**：`!preset`（未知/已下线的 provider id，例如 IPC 传入被篡改或枚举扩展后未同步）与真正的 `provider === 'demo'` 被合并成同一分支，统一回复“演示模式没有模型列表。”。对未知服务商给出“演示模式”文案会让用户和排障都走错方向。建议拆分为两个分支，分别返回“演示模式没有模型列表。”和“未知的服务商：${provider}。”。

## 53. [bug] `electron/ai/models.ts:81`

```
error: `读取模型列表失败：${error instanceof Error ? error.message : String(error)}`,
```

**AI 失败处理不友好**：Node 的 fetch 在 DNS 失败/连接拒绝/TLS 错误时抛出的是 `TypeError: fetch failed`，真实原因在 `error.cause`（如 `ENOTFOUND`、`ECONNREFUSED`）；`AbortSignal.timeout` 触发的 `TimeoutError` 文案也不含“超时”语义。用户最终只能看到“读取模型列表失败：fetch failed”，无法判断是本地 Ollama 没启动还是网络不通。建议解包 `cause` 并对超时/连接失败做中文映射，例如：

```ts
const cause = error instanceof Error ? (error.cause as Error | undefined) : undefined
const reason = error instanceof Error && /abort|timeout/i.test(error.name) ? '请求超时（15 秒）' : (cause?.message ?? error instanceof Error ? error.message : String(error))
```

## 54. [bug] `electron/ai/note-images.ts:25`

```
const DECORATIVE_IMAGE =
  /logo|icon|二维码|qr\s*code|封面|cover|装饰|divider|spacer|bullet|tracking|pixel/i
```

`DECORATIVE_IMAGE` 用无词边界的子串匹配，会误判为「装饰图」从而在 notes.ts:631 处直接 `return`（该图片连 caption/alt 都不再进入 prompt，属于内容丢失）。典型误命中：`cover` 匹配 `recover`/`discover`/`coverage`（如「业务恢复流程 Recover…」）、`icon` 匹配 `iconic`、`logo` 匹配含 “logo” 子串的正常词、`bullet` 匹配 `bullet list` 这类真实图示说明。建议对英文关键字加 `\b` 边界，并只用于明确的装饰语义词。

## 55. [bug] `electron/ai/note-images.ts:33`

```
if (config.provider === 'openai') return /gpt-(4o|4\.1|5|6)|o[34]/.test(model)
```

`supportsVision` 的 openai 分支存在两类误判风险：1) 漏判——`gpt-(4o|4\.1|5|6)` 无法匹配 `gpt-4.5`（`4\.1` 只认 4.1，`5` 要求字面 `gpt-5`）以及 `gpt-4-vision-preview`，这些模型都支持图片，在 `mode='auto'` 下会被判定为「不支持视觉」，图片被静默丢弃（只留图注），用户完全看不出原因；2) 过宽——`o[34]` 没有边界，任何包含 `o3`/`o4` 子串的模型名都会命中。建议补全已知视觉模型并给 openai 推理模型加边界。

## 56. [bug] `electron/ai/note-images.ts:72`

```
const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(dataUrl.trim())
  if (!match) return null
```

两个问题：1) 该正则要求 `;base64,` 必须紧跟在 MIME 之后，带参数的 data URL（如 `data:image/png;charset=utf-8;base64,...`、部分导入器/EPUB 处理链产物）会直接被判为不可用并静默丢弃图片；2) `try/catch` 实际是死代码——`Buffer.from(str, 'base64')` 对非法字符只会截断解码、不会抛错，因此 catch 分支永远不会执行，而截断后的字节又可能通过 `MIN_IMAGE_BYTES` 检查，把「损坏的 base64」当成合法图片送去解码。建议放宽正则并显式校验 base64 字符合法性。

## 57. [bug] `electron/ai/note-images.ts:88`

```
canvasModule = import('@napi-rs/canvas').then((module) => {
      const resolved = (module as CanvasModule & { default?: CanvasModule }).default
      return resolved ?? (module as CanvasModule)
    })
```

`loadCanvas()` 把 import 的 Promise 永久缓存，但没有处理失败分支：一旦首次加载失败（asar 内原生模块解包失败、磁盘/权限抖动、Electron ABI 不匹配等），缓存里就留下一个 rejected promise，此后本进程**整个生命周期内所有图片都会被静默丢弃**（compressImage 吞掉异常返回 null），用户只能重启应用才能恢复。建议失败时清空缓存以便下次重试，并保留一次可观测日志。

## 58. [bug] `electron/ai/notes-cache.ts:50`

```
if (Date.now() - Date.parse(entry.createdAt) > NOTES_CACHE_TTL_MS) return null
```

`Date.parse(entry.createdAt)` 对缺失/非法字符串返回 `NaN`，而 `NaN > TTL` 恒为 `false`，于是损坏或字段缺失的缓存条目会被判定为"永不过期"，被无限期命中（写入时 createdAt 缺失、手工编辑过、或未来版本字段变更都会落进这个分支）。应先校验时间戳有限，非法即视为失效。

## 59. [bug] `electron/ai/notes-cache.ts:51`

```
if (!Array.isArray(entry.notes) || !Array.isArray(entry.cards) || !entry.report) return null
```

`notes` 用 `generatedNoteListSchema` 做了校验，但 `report` 只做了真值判断：若文件里 `report` 是字符串/数组/数字（损坏或版本错配），`{...entry.report}` 会把字符串展开成 `{0:'x',1:'y'...}` 这种畸形对象返回，`cached.report.cards`、`.model`、`.promptVersion` 全部为 undefined，UI 与 trace 展示会静默错乱。建议对 report 做对象类型校验（最好在 shared/schemas.ts 里加 `noteReportSchema` 走 safeParse）。另外此处 `Array.isArray(entry.cards)` 校验之后 `entry.cards` 从未被使用（见下一条）。

## 60. [bug] `electron/ai/notes-cache.ts:73`

```
const dir = path.join(args.cacheDir, 'notes')
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, `${notesCacheKey(args)}.json`)
    const temp = `${file}.${process.pid}.tmp`
```

临时文件名只用 `process.pid` 区分。同一进程内如果同一章并发跑两次生成（用户重复点击 / 批量任务与前台任务重叠），两次 `writeFile` 会写同一个 `xxx.json.<pid>.tmp`，交错写入产生半截 JSON，且先完成的一方 `rename` 走文件后另一方 `rename` 抛 ENOENT，被 catch 静默吞掉——缓存"写了但没生效"。建议加上随机后缀（`randomUUID()`）保证唯一，并在 rename 失败时清理临时文件。

## 61. [bug] `electron/ai/notes-cache.ts:120`

```
if (Date.now() - Date.parse(entry.createdAt) > NOTES_CACHE_TTL_MS) return result
```

同样的问题：`createdAt` 非法时 `NaN > TTL` 为 false，检查点会被当作新鲜数据一直复用，导致某章的读薄结果永久不失效（对下游是"静默使用旧模型输出"）。

## 62. [bug] `electron/ai/notes-prompts.ts:23`

```
if (kana > 80 && kana > cjk * 0.4) return { name: '日文', foreign: true }
  if (hangul > 80 && hangul > cjk * 0.5) return { name: '韩文', foreign: true }
  if (cyrillic > 80) return { name: '俄文等西里尔文字', foreign: true }
  if (latin > 200 && latin > cjk * 2) return { name: '英文等拉丁字母文字', foreign: true }
  return { name: '中文', foreign: false }
```

语种粗判全部使用绝对字符数阈值，且未识别的文字系统会静默落到「中文 / foreign:false」，会产生实际功能错误：
1) 拉丁字母 ≤200 的短外文章节（如前言、献词、PDF 抽取出的短页）会被判成中文，`translate.ts:241` 直接抛出「这一章看起来已经是中文，不需要翻译。」，用户无法翻译；
2) 汉字密度高的日文文本（kana ≤ cjk*0.4）同样落到中文分支；
3) 希腊文、阿拉伯文、泰文、希伯来文、天城文等完全没有统计，任何此类原文都会被当作中文并返回 `name: '中文'`，语义上也是错的。
建议改为按有效字符数的相对占比判定（如 cjk/total、latin/total），并在「存在大量非 CJK 文字」时兜底返回 foreign:true（name 可用「其他外文」），同时把阈值抽成有名字的常量。

## 63. [bug] `electron/ai/notes-prompts.ts:47`

```
const listy = lines.filter((line) =>
    /^([-*+•]|\d+[.)、]|[一二三四五六七八九十]+[、.])\s+/.test(line),
  ).length
```

列表判定要求标记后必须跟 `\s+`，但模型输出中文清单时非常常见地写成「一、概述」「1.第一步」「•要点」（标记后紧跟汉字，无空格），这些都不会命中；`[-*+•]` 也未覆盖 `·`、`—`、`◦`、`※` 等常见符号。由于 `notes.ts:778` 把 `looksLikeList` 作为「读薄稿是否被写成清单」的唯一判定，漏判会让清单化稿件直接绕过重试，正是这段提示词第 3 条想避免的结果。建议改成允许标记后紧跟 CJK 字符，同时避免把「1.2 万」误判成列表，例如：`/^(?:[-*+•·—◦]|\d+[.)、]|[一二三四五六七八九十]+[、.](?=[\u4e00-\u9fff]))(?:\s+|[\u4e00-\u9fff])/`。

## 64. [bug] `electron/ai/notes.ts:343`

```
const usage: TokenUsage = args.usage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  args.usage = usage
```

**直接改写调用方传入的 `args`**：`args.usage`、`args.visionDisabled`、`args.chapterImages`、`args.onStageError`、`args.imageSignature` 都在函数内部被就地修改。若上层对同一个 args 对象做重试/并发生成（例如失败后重跑一次），会出现：token 统计跨轮累加导致 `report.usage` 双计、上一轮的 `visionDisabled=true` 让新一轮直接放弃视觉输入、`onStageError` 被覆写后指向已结束的旧 `degraded` 数组。建议在这里克隆一份局部上下文对象（`const ctx = { ...args, usage }`）再传递，保持入参只读。

## 65. [bug] `electron/ai/notes.ts:482`

```
if (cards.length > range.max) {
    cards = await refilterCards(model, args, cards, range.max, signal)
  }
```

**死代码 / 逻辑失效**：`extractCardsWithAudit` 内部返回前已经做了 `.slice(0, range.max)`（拆半路径同样 `dedupeCards(...).slice(0, range.max)`），而这里又只做了一次 `filter`（只会减少数量），因此 `cards.length > range.max` 恒为 false，`refilterCards` 这个完整的模型调用函数永远不会被执行——预期的“超限二次筛选”实际上从未生效。建议：要么在 `extractCardsWithAudit` 中返回不截断的卡片列表（把上限判断交给调用方），要么删除 `refilterCards` 这段死代码，避免读者误以为存在这一层质量保障。

## 66. [bug] `electron/ai/notes.ts:1161`

```
const list = cards.map((card) => ({
    point: card.point,
    role: card.role,
    evidence: card.evidence,
    section: card.section,
    importance: card.importance,
  }))
```

**入参与提示词不一致**：下面 prompt 明确要求“每张保留 point、role、evidence、section、**concepts**、importance”，但 `list` 里没有 `concepts`，模型只能凭空编造或留空；`normalizeCards` 之后 `card.concepts` 会退化为空数组，进而影响 `buildNotes` 的 tags 和跨书 `lookupRelatedNotes` 召回。请在 `list` 中带上 `concepts: card.concepts`（注意此函数目前因上面的死代码问题实际不会被调用，修复调用点时一并处理）。

## 67. [bug] `electron/ai/notes.ts:1274`

```
evidenceVerified: evidence ? verifyQuote(evidence, chapterText) : false,
```

`evidence` 可能来自 `findSupportingSentence` 的模糊匹配（阈值仅 0.25），而该函数返回的就是整章原文里的句子，因此 `verifyQuote` 必然为 true。结果是一条“由知识点反查出来的近似句”被打上 `quoteVerified: true`，在 UI 上显示为经过校验的作者原话，属于引用溯源信息被抹平，容易把不相关句子包装成可信引文。建议区分来源：`matched` 为精确/高相似度命中才置 `evidenceVerified = true`，模糊命中的卡片保留 quote 但 `quoteVerified = false`（或新增 `evidenceMatched` 字段）。

## 68. [bug] `electron/ai/notes.ts:1397`

```
maxRetries: 1,
    abortSignal: AbortSignal.timeout(60_000),
```

**导出函数缺少调用方可传入的 AbortSignal**：`expandPoint` 内部只挂了 `AbortSignal.timeout(60_000)`，调用方（IPC 请求、用户关闭窗口/取消操作）无法中止这次模型调用，最长会占用一次请求额度。另外这里与 `meta.timeoutMs: 90_000` 不一致——实际 60 秒就会先被 abort，硬超时形同虚设。建议增加 `signal?: AbortSignal` 参数并用 `requestTimeout(signal, 60_000)` 组合，同时让 `timeoutMs` 与 abort 时限保持一致。

## 69. [bug] `electron/ai/notes.ts:1794`

```
function stripBullet(value: string): string {
  return value.replace(/^[-*•\d.、\s]+/, '').trim()
}
```

`stripBullet` 的字符类包含 `\d` 和 `.`，会把以数字开头的正文吞掉：例如 “2008年，金融危机暴露了……” 会被裁成 “年，金融危机暴露了……”，“3.1 系统动力学” 会丢掉 “3.1”。该函数被 `cleanPoint`（卡片 point）、`coerceStrings`（concepts）、`normalizeAudit`/`normalizeCondense`（omitted）复用，属于静默破坏用户可见文本的内容缺陷。建议只剥离列表标记（如 `^\s*(?:[-*•]|\d+[.)、]|\([^)]*\))\s+`），不要无差别剥离数字与点号。

## 70. [bug] `electron/ai/provider.ts:37`

```
if (config.provider === 'anthropic') {
    const provider = createAnthropic({
      apiKey: config.apiKey ?? '',
```

**错误处理不一致**：非 anthropic 分支在发起请求前会用中文提示校验 API Key（`还没有配置 API Key。`），而 anthropic 分支把可能为空的 key 直接塞进 `createAnthropic({ apiKey: '' })`。结果是错误要到 SDK 内部请求时才抛出（英文/技术性信息，例如 `headers must have required property 'authorization'`），上层 UI 只能展示不可读的原文，违背本项目「AI 调用失败要给出用户可理解提示」的约定。建议在此分支同样做前置校验。

## 71. [bug] `electron/ai/relation-candidates.ts:172`

```
const word = part.segment
      if (word.length === 1 && !BREAK_CHARS.has(word)) {
```

`consume` 里长度 ≥2 的 wordlike 片段只被当成“断点”（`else { flush() }`），自身从未进入 `counts`/`rawCounts`。一旦 Intl.Segmenter 的词典把某个词整体切成一个词（常见双字人名、称谓复合词，如“范闲”“苦荷”“司理理”这类会被识别为一个 word 的情况），该实体就完全不会被召回，且 `rawCounts` 缺这一项也会让后面基于前缀的裁剪逻辑（`rawCounts.get(prefix)`）判断失真。这与函数注释声明的“避免只抽主角、把中后段配角漏掉”的目标相冲突。建议对 2~4 字词也做一次收录（可只收满足姓氏/称号特征的词，避免引入大量普通词），至少调用 `addRaw(word)` 保证裁剪基线一致。

## 72. [bug] `electron/ai/relation-candidates.ts:189`

```
for (const text of chapterTexts) consume(text)
  for (const text of notes) consume(text)
```

缺少空值/类型防护：`chapterTexts` 来自 `getChapter(chapter.id).text`（`lab.ts:770` 里其他地方还写了 `chapterTexts[index] ?? ''`，说明可能为空），这里 `consume(text)` 与后面的 `text.replace(...)` 在元素为 `undefined`/`null` 时会直接抛 TypeError，导致整个关系图生成功能失败。建议在入口处一次性规整：`const texts = chapterTexts.map((t) => (typeof t === 'string' ? t : ''))`，notes 同理。

## 73. [bug] `electron/ai/replay.ts:43`

```
const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
```

`method` 没有做大小写归一化：调用方传 `method: 'post'` 时录制写入的是 `post` 的 key，回放时 SDK 规范化为 `POST` 就找不到 fixture（反之亦然），导致 CI 随机失败。建议统一 `toUpperCase()` 后再参与哈希。

## 74. [bug] `electron/ai/replay.ts:53`

```
return new Response(recorded.body, {
        status: recorded.status,
        headers: recorded.headers,
      })
```

直接回放录制到的 headers 有两个隐患：
1. 录制时 `response.headers` 里会带 `content-length` / `content-encoding: gzip`，而 `recorded.body` 是**已解码的文本**，长度和编码都已不匹配。部分 SDK/中间层会按 `content-encoding` 再解一次或校验 `content-length`，导致解析失败或截断。构造 Response 时应过滤掉 `content-length`、`content-encoding`、`transfer-encoding`。
2. `status` 未做范围/语义校验：`new Response(body, { status: 204/205/304 })` 会抛 `RangeError`/“null body status” TypeError，`status < 200 || > 599` 同样抛错，损坏的 fixture 会让测试以难以理解的异常失败。

## 75. [bug] `electron/ai/replay.ts:70`

```
fs.writeFileSync(path.join(recordDir, `${key}.json`), JSON.stringify(recorded), 'utf8')
      } catch {
        // 录制失败不能影响真实请求。
      }
```

1. 非原子写入：进程被中断（CI 超时/kill）时会留下半截 JSON，之后回放阶段就以难以定位的方式失败。建议写 `${key}.json.${process.pid}.tmp` 再 `fs.renameSync`，并加 `mode: 0o600`。
2. `catch {}` 完全吞掉错误：录制失败（磁盘满、权限、序列化循环引用）时用户毫无感知，最终得到的是“缺失/不完整的 fixture”。建议至少 `console.warn('[ai-replay] 录制失败', key, error)`，在 CI 里更易排查。

## 76. [bug] `electron/ai/retry.ts:10`

```
const record = error as { status?: unknown; statusCode?: unknown; code?: unknown; name?: unknown } | null
  const status = Number(record?.status ?? record?.statusCode)
```

状态码识别过窄，会把真实可重试的 429/5xx 判成不可重试：
1. 仓库里大量 AI/HTTP 错误是纯消息形态（`new Error('读取模型列表失败：HTTP 429')`、`HTTP ${response.status}`、WebDAV/Readwise 同理），此时 `status` 为 NaN，而后续文本正则里没有任何规则匹配裸的 "HTTP 429"/"503"，直接返回 false → 429 退避策略整体失效。
2. 只看顶层 `status/statusCode`，没有下钻 `error.cause`（undici/AI SDK 常把真实 HTTP 状态或 ECONNRESET 放在 cause 上）和 `error.response.status`。
3. 类型里声明了 `name?: unknown` 但从未使用，属于无用字段；`AbortError`/`TimeoutError` 这类语义信息正好可以用 `name` 识别。
建议：先取 status（含 response/cause 链，限深度防循环），status 缺失时再从 message 中解析 `(?:HTTP|status)\D{0,4}(\d{3})` 复用同一套 4xx/5xx 判定。

## 77. [bug] `electron/ai/retry.ts:53`

```
const attempts = Math.max(1, Math.floor(options.attempts ?? 3))
```

`attempts` 缺少上限与非有限值校验：`Math.floor(Infinity) === Infinity`，调用方（或来自配置/IPC 的值）传入 `Infinity`/很大的数会直接变成无限重试循环；同时也没有总耗时/总 token 预算约束。这与“AI provider 失败处理与成本上限”的目标冲突，认证失败之外的持续 5xx 会把请求量放大到失控。建议夹到合理上限（如 6 次），并可选地加入 `deadlineMs` 累计耗时判断。

## 78. [bug] `electron/ai/retry.ts:64`

```
await sleep(delay)
```

退避等待期间无法响应取消：`signal` 只在每轮循环开头检查一次，`sleep` 本身不接受 AbortSignal。用户取消（IPC 取消生成/关闭窗口）后，最长要等 capMs=15s 才在下一轮循环里被发现；而 `onRetry` → `sleep` 期间 `run()` 持有的资源也继续占用。建议提供可中断的 sleep（`addEventListener('abort')` + `clearTimeout`，并在 abort 时立即抛出取消错误），避免主进程里排队任务无法及时收敛。

## 79. [bug] `electron/ai/section-rewrite.ts:58`

```
const rewritten = text.trim()
  if (!rewritten) throw new Error('模型没有返回重写片段。')
  return { text: rewritten }
```

缺少输出清洗与合理性校验：1）系统提示虽写了“不要加代码块”，但模型仍经常返回 ```markdown 围栏或“以下是重写结果：”这类前言/后缀，这里只做了 `trim()`，围栏会被原样写进书稿正文；2）没有长度合理性检查，模型跑偏（大幅压缩、回显【前文】/【后文】标记、只输出片段开头）时同样会被渲染端直接替换选区，造成内容损失或重复。建议剥离代码围栏与标记回显，并在长度明显异常（如不足原文 30% 或超过 300%）时报错而不是静默返回。

## 80. [bug] `electron/ai/session-summary.ts:94`

```
const markdown = result.text.trim()
```

模型输出只做了 `trim()`，没有剥离代码围栏，而这是本仓库处理模型文本输出的既有约定（book-compose.ts:539、notes.ts:827、code-assist.ts:33 等都做了 `^```(?:markdown|md)?` 的剥离）。虽然 system 里写了“不要输出 JSON 或代码块”，但模型仍有一定概率把整份小结包在 ```markdown ... ``` 里；这份 markdown 会被保存为笔记并由 `Markdown` 组件渲染，届时整篇小结会显示成一个大代码块，且用户后续编辑很难清理。建议在入库前做一次围栏剥离。

## 81. [bug] `electron/ai/share-copy.ts:62`

```
const source = plainText(args.body).slice(0, 12_000)
  if (args.demo) return fallback(args.title, args.body)
```

两个问题：1) `source` 在 demo 分支之前算好，但 demo 分支把原始 `args.body` 又交给 `fallback`，`fallback` 内部再次 `plainText(body)`，等于对最多 2 万字正文做了两遍正则清洗（纯浪费）。2) 由于 `if (!source) throw` 位于 demo 分支之后，demo 模式（`isDemoMode()`）下正文为空/纯空白时不会报错，而是返回 `{ title: '', points: [''] }`，分享卡片会渲染出一条空白要点和一个空标题。建议把空正文校验提前，并让 `fallback` 接收已清洗好的纯文本。

## 82. [bug] `electron/ai/share-copy.ts:70`

```
const { text } = await tracedGenerateText(
```

模型调用没有异常处理：`tracedGenerateText` 会把网络失败、401/429、超时（`withHardTimeout`）以及预算耗尽（`assertBudget`）等原始错误直接抛出，这些是英文的 AI SDK 文案，经 `share:optimize-copy` IPC 透传到渲染进程，用户看到的是不可读的报错。而同一函数里“JSON 解析失败”反而做了优雅降级（返回本地提炼 + note），两条失败路径行为不一致。建议捕获后降级到 fallback（用户主动取消除外），并把原因写进 note。

## 83. [bug] `electron/ai/trace.ts:51`

```
budgetCache = { at: now, limit: budget.monthlyCny, spent: currentMonthCost(path.dirname(traceDir)) }
```

预算缓存存在两个问题：1) `spent` 最长 10 秒不刷新，而读薄/成稿这类批量任务会在几秒内连续发起几十次调用，实际支出可以远超 `monthlyCny` 才触发拦截，护栏“到上限即拒绝”的语义不成立；建议在每次 `traceAiStep` 记录到 token 后增量累加 `budgetCache.spent`（或把 TTL 降到 1 秒以内并在累计费用跨过阈值时立即失效）。2) `path.dirname(traceDir)` 把“数据目录 = trace 目录的父目录”这一布局硬编码进护栏，一旦 `initAiTrace()` 改成 `dataDir/xxx/ai-traces` 或目录名调整，`readAiUsage` 会读不到文件而返回 0 成本，护栏静默失效（既不报错也永不拦截）。建议由 `initAiTrace(dataDir)` 直接保存 `dataDir` 并在 `currentMonthCost()` 中使用。

## 84. [bug] `electron/ai/trace.ts:219`

```
export async function tracedGenerateText(meta: TraceMeta, options: GenerateTextOptions): Promise<GenerateTextResult> {
  const release = await aiLimiter.acquire()
```

取消检查放在了 `await aiLimiter.acquire()` 之后：调用方已经 abort 的请求，仍会先在全局并发队列（默认上限 6）里排队，等到拿到槽位才抛“请求已取消”，期间还占用了正常请求的并发额度。读薄/翻译等场景用户点“停止”后可能长时间无响应。建议把 `options.abortSignal?.aborted` 的早退提到 `acquire()` 之前，并让等待槽位的过程也能被 abort 打断（或在 `acquire` 超时后放弃）。

## 85. [bug] `electron/ai/translate.ts:159`

```
current.push(index)
    size += block.text.length
```

**超长块（单个 `<p>`/`<td>` 文本 > MAX_BATCH_CHARS）没有被切分，会被静默跳过翻译**

`splitLongParagraph` 只在纯文本回退路径 `splitTranslationChunks` 中使用，HTML 主路径的块文本完全不切分：这里的 `size + block.text.length > MAX_BATCH_CHARS` 判断只在 `current.length > 0` 时生效，所以一个 5 万字的长块会整块塞进一次请求；而 `maxOutputTokens` 上限 16_000 会把输出截断 → `parseJsonArray` 解析失败 → 兜底再失败 → 最终落库的是原文，用户看到「翻译完成」但该段没翻。

建议：对超过阈值的块先用 `splitLongParagraph` 切分，逐片翻译后再拼回写 DOM；或在批次里对超长文本做显式截断/降优先级并提示用户。

## 86. [bug] `electron/ai/translate.ts:227`

```
const [text] = await translateTexts(model, args, [chunks[index]!])
    translated.push(text ?? chunks[index]!)
```

**纯文本回退路径没有兜底，且把技术化错误直接抛给用户**

与 HTML 路径不同，这里任何一块 `translateTexts` 失败（例如 `'翻译返回的 JSON 数组长度不一致'`、`'翻译没有返回可用结果'`、或 provider 抛出的 `Failed to parse URL`/401 等英文报错）都会中断整章，并把技术性文案透传到任务中心的失败列表。而且前面若干块已经消耗了 token，整章却拿不到任何结果。

建议：单块失败时保留原文继续（与 HTML 路径一致），并把 provider 异常包装为面向用户的中文提示（如「模型服务暂时不可用，请稍后重试」）。

## 87. [bug] `electron/ai/translate.ts:261`

```
} catch {
      // 整批失败时逐段兜底，至少保住能翻译的部分和结构。
      translated = []
```

**用户取消（abort）被这个 catch 吞掉，导致半翻译章节被当成成功保存**

点「取消」后 `translateTexts` 抛出的是 `翻译已取消`，这里无差别 `catch` 后进入逐段兜底；若失败的是最后一批，外层 `for` 循环结束后不再检查 `signal.aborted`，函数会正常返回一份「最后一批仍是原文」的结果，调用方随即 `saveChapterTranslation` 落库并报告成功，之后 `hasTranslation()` 会跳过该章，用户再也拿不到完整翻译。

建议在兜底前先判断取消并直接抛出，兜底循环内也应在 `args.signal.aborted` 时立即中断。

## 88. [bug] `electron/ai/tutor.ts:188`

```
const output = await stream.output
      traceStreamUsage(traceMeta, startedAt, await stream.usage)
      return output
```

流式分支直接 `return output`，没有做与非流式分支一致的清洗：`feedback` 未 trim、`covered/missing/misconceptions` 未过滤空串、未按 8 条截断。`feynmanResultSchema` 只声明 `z.array(z.string())`，不 trim 也不限制长度，因此模型返回 `["", "  ", ...]` 或几十条时会原样通过，并随 FeynmanResult 一起持久化/渲染，两条路径行为不一致。建议这里复用同一套归一化逻辑（`feedback.trim()` + `stringList(...)`）。

## 89. [bug] `electron/ai/tutor.ts:275`

```
if (!quote || quote.length < 3 || seen.has(quote)) continue
    seen.add(quote)
```

去重键用的是原始 `quote`，模型只要在同一条引用上出现大小写、空白或标点差异（`“` vs `"`）就会被当作两条不同引用，挤占 3 条上限。另外 `quote.length < 3` 的阈值过低：`normalizeForMatch` 会剥离所有空白与标点，3 个字的常见片段几乎必然在正文中命中，导致幻觉引用被标记为 `verified: true`，削弱「逐字原文依据」的可信度。建议以 `normalizeForMatch(quote)` 作为去重键，并适当提高最小长度（例如 ≥ 10 字符）。

## 90. [bug] `electron/ai/usage.ts:58`

```
if (!price) return 0
  return (inputTokens / 1_000_000) * price.inputPerMTokens + (outputTokens / 1_000_000) * price.outputPerMTokens
```

缺少有限数值校验，`NaN`/`Infinity` 会静默扩散：`price.inputPerMTokens`/`outputPerMTokens` 若不是有限数（调用方绕过 `normalizeAiPricing`、或命中原型链返回非价格对象），本函数返回 `NaN`；`NaN` 经 `totalCost += cost` 扩散到 `summary.totalCost` 与 `days[].cost` 后，trace.ts 中 `budgetCache.spent >= budgetCache.limit` 恒为 `false`，月度预算护栏会“失效放行”（fail-open），与项目对 AI 费用上限的优先级要求相冲突。同理 `Math.floor(Number(entry.totalTokens) || 0)` 也允许 `Infinity` 通过（如日志写入 1e999）。建议对价格与 token 都做 `Number.isFinite` 归零处理。

## 91. [bug] `electron/ai/usage.ts:113`

```
const day = (entry.at ? dateKey(new Date(entry.at)) : fileDay) ?? fileDay
      if (!day || day < startKey || day > dateKey(today)) continue
```

无效时间戳会被静默丢弃：`entry.at` 无法解析时（手工编辑过的日志、旧格式、时钟写入异常），`dateKey(new Date(entry.at))` 返回字符串 `"NaN-NaN-NaN"`，它不是 `null`，因此后面的 `?? fileDay` 回退失效；而 `"NaN-NaN-NaN" > dateKey(today)` 为 `true`，该行被 `continue` 直接跳过，token 与费用统计凭空丢失且无任何提示。另外 `dateKey(today)` 在每行循环里重复构造字符串，应提到循环外。建议显式校验日期有效性并回退到文件名日期。

## 92. [bug] `electron/ai/usage.ts:153`

```
const price = priceOf(pricing, model, entry.provider)
      const cost = estimateTokenCost(inputTokens, outputTokens, price)
```

费用估算忽略了供应商缓存 token，与注释语义不一致：AI SDK 的 `inputTokenDetails.cacheReadTokens/cacheWriteTokens`（见 trace.ts:142-156）是 `inputTokens` 的子集，而这里按全量 `inputTokens` 计费，缓存读取部分被按输入全价重复收钱，会系统性高估费用。由于 `currentMonthCost` 直接用 `totalCost` 做月度预算护栏（trace.ts:53），高估会让用户在真实账单未超限时被 `AiBudgetExceededError` 误伤。此外 `TraceLine` 里声明的 `cacheReadTokens`/`cacheWriteTokens` 两个字段在本文件中从未被读取，属于遗留的死声明，也印证了这段逻辑本应处理它们。建议从计费输入中剔除缓存 token（或为缓存 token 单独定价），并删除/使用这两个字段。

## 93. [bug] `electron/ai/vision-model.ts:95`

```
const model = candidates.find(
      (candidate) =>
        modelMatches(listed.models, candidate) &&
        !(exclude?.provider === provider && exclude.model === candidate),
    )
    if (!model) continue
```

回退时把「候选名」当成最终模型 id 返回，存在两个隐患：
1) `modelMatches` 是大小写不敏感比较，但返回的 `model` 是候选表里的小写字面量，若服务商 `/models` 实际返回的 id 大小写不同（例如 `Qwen3-VL-Plus`），就会把用户列表里并不存在的 id 发给 Chat Completions，导致「找到了模型但仍然报错」；应返回 `listed.models` 中真正匹配到的那一条。
2) `exclude.model === candidate` 是大小写敏感的精确比较，而调用方（electron/ipc.ts:964）传入的 `exclude.model` 来自用户在设置里手填的模型名（如 `GPT-4o`、`gpt-4o:latest`）。一旦大小写/写法有差异，排除条件失效，就会把刚刚明确报「不支持图片」的那个模型再选一次，回退等于白做。

建议：以列表里的真实 id 为准，并对 exclude 做大小写归一比较。

## 94. [bug] `electron/ai/xhs-coverage.ts:68`

```
const result = await tracedGenerateText(
```

这个 await 没有 try/catch。`tracedGenerateText` 会把 `generateText` 的原始异常直接 rethrow（trace.ts:250-257），包括 429/401 的 `AI_APICallError`、`AbortSignal.timeout(120_000)` 抛出的 TimeoutError、以及 `assertBudget()` 的预算拦截文案；渲染端 `setError(err.message)` 会把英文堆栈式原文糊在对话框里（XhsCarouselDialog.tsx:255），与函数内其它中文友好提示（如「还没有配置 API Key」）风格不一致。建议 catch 后转成中文提示并保留原始信息。

## 95. [bug] `electron/app-lock.ts:9`

```
const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(passcode, salt, 64).toString('hex')
```

口令归一化不一致，存在“设置后无法解锁”的风险：`createAppLock` 使用调用方传入的原始字符串，而 `electron/settings.ts:441` 在写入前做了 `passcode.trim()`，`setAppLockPasscode` 的校验 `isUsablePasscode` 也是按 trim 后的长度判断；但解锁链路（`App.tsx:587` → `verifyAppLock`）用的是**未 trim** 的输入。用户粘贴密码带首尾空格、或输入法/自动填充带入空格时，解锁会静默失败导致自己被锁在门外（需手工删 settings.json 的 lock 字段）。

建议在本模块内提供统一的归一化（如导出 `normalizePasscode`），`createAppLock` 与 `verifyAppLock` 都先归一化再哈希，避免依赖调用方各自处理；同时 `createAppLock` 自身也应在生成了记录前校验口令（例如复用 `isUsablePasscode`），否则空串/纯空格也能生成一条“合法”的锁记录，未来其他调用路径会形成绕过。

## 96. [bug] `electron/backup.ts:38`

```
return file.originalSize <= MAX_BACKUP_FILE_BYTES
```

`filter` 中对超过 `MAX_BACKUP_FILE_BYTES` 的成员直接 `return false`，等于**静默丢弃**该条目，调用方无法区分“备份里没有这个文件”和“文件太大被跳过”。后果：
- 数据库条目被跳过时报错是「备份里没有数据库文件。」，误导用户以为备份损坏；
- v1 备份（无 manifest）中体积超标的 `books/*` 被跳过后，`restoreBackup` 仍会继续换库，恢复完成后这些书文件永久缺失且没有任何提示（数据丢失）。

建议：把超限情况记录成标记并在解压结束后抛出明确错误（例如「备份中存在超过 512MB 的文件，无法完整恢复」），或在 `onlyNames` 命中关键条目时强制校验条目数量。

## 97. [bug] `electron/backup.ts:519`

```
restoreBackup(dataDir, latest.id)
```

自动恢复失败时存在二次数据损失风险：`restoreBackup` 抛错后，其 catch 分支会调用 `initDatabase(dataDir)`，而此时 `reading-notes.db` 已被上方 `rename` 到 `.corrupt-*`，于是主进程会在原位置**新建一个空库**并继续运行。用户看到的是“书库空了”，而 `ensureDailyBackup` / `pruneAutoBackups` 接下来会持续为这个空库生成自动备份，`AUTO_KEEP` 天之后把真正有用的历史备份轮换掉。

建议：`restoreBackup` 失败后把 `movedTo` 的损坏库放回 `dbFile`（保持“宁可带病可读，不给空库”的语义），或在数据目录写入一个“待人工处理”标记，禁止在此期间生成/轮换自动备份。

## 98. [bug] `electron/book-language.ts:43`

```
if (!text.trim()) continue
```

两个问题：1) `text.trim()` 对每一章都会生成一份完整字符串拷贝（长章可达数 MB），却只是为了判空，开销被无谓放大；应先 `if (!text) continue`，再用 `if (!text.trim())` 或干脆在 `count()` 里对已 slice 出的样本判空。2) 缺少空值防护：形参声明为 `string[]`，但数据来自 SQLite 行映射（`rows.map((row) => row.text)`），一旦上游字段改名或存在 NULL 行，`text.trim()` 会抛 TypeError，使主进程整个 IPC 请求失败；`texts` 本身为 undefined 时 `for...of` 也会直接崩溃。

## 99. [bug] `electron/book-language.ts:54`

```
if (kana >= 240 && kana > cjk * 0.2) {
    return { foreign: true, language: '日文', ratio, latin, cjk }
  }
  if (hangul >= 240 && hangul > cjk * 0.2) {
```

阈值设置过宽，存在误判风险：真实日文文本中假名数量通常远大于汉字（一般 ≥1:1），这里只要求 `kana > cjk * 0.2`（韩文同理），意味着一本讲日语/韩语学习、或正文中夹大量假名例句与术语的中文书，只要假名达到汉字量的 20% 就会被整书判定为“日文”并开放翻译，与文件头“只有整本书确实以外文为主时才开放翻译”的意图相悖。建议把占比提高到接近 1（如 `kana > cjk`）或要求假名占绝对主导，并把 240、0.2 等阈值提为具名常量说明依据。

## 100. [bug] `electron/book-language.ts:71`

```
return { foreign: false, language: '中文', ratio, latin, cjk }
```

逻辑缺陷：兜底分支把所有未被统计的文字类型（阿拉伯文、希伯来文、希腊文、泰文、天城文、亚美尼亚文、格鲁吉亚文等）一律判成 `language: '中文'` 且 `foreign: false`。调用方用 `foreign` 直接决定是否开放整书翻译，因此一本纯阿拉伯文/希腊文的书会看不到翻译入口，并且提示文案还错误地显示为“中文”。此外 `text.trim()` 判空 + 空数组输入也走这里，导致“完全没有正文的扫描版 PDF”和“确实是中文书”无法区分。建议：在 `count()` 里补一个“其他文字/非空白字符”计数，当 `cjk` 极低而其他文字占比很高时同样返回 `foreign: true`（`language` 用中性值如“其他外文”），并对空样本单独返回可识别的结果。

## 101. [bug] `electron/book-translate.ts:73`

```
const options = args.options ?? {}
  const selected = selectTranslatableChapters(args.bookId, options)
```

`BookTranslationOptions.onlyMissing`（shared/types.ts:1521「只处理还没有译文的章节」）在本文件中从未被读取：`selectTranslatableChapters` 只用了 `chapterIds`，`runBookTranslation` 只用了 `force`，而 `shared/ipc-schemas.ts:96` 又允许渲染进程传入该字段。结果是调用方（含任务中心重试路径）传入 `onlyMissing: true` 时语义被静默忽略，可能把已有译文、但 `translatedHtml` 为空的老版纯文本译文章节重新翻译，产生额外 API 开销。建议要么实现该选项，要么从类型与 schema 中移除。

## 102. [bug] `electron/book-translate.ts:139`

```
const { translatedAt } = saveChapterTranslation(chapter.id, result.html, result.text)
        translated++
        args.onChapterTranslated?.({
          chapterId: chapter.id,
          title: chapter.title,
          text: result.text,
          html: result.html,
          translatedAt,
        })
```

`args.onChapterTranslated?.()` 位于翻译 try 块内，但它是在 `saveChapterTranslation` 成功、`translated++` 之后调用的。如果这个回调抛错（ipc.ts:1461 里会走 `send('chapter:translated', ...)`，窗口销毁/序列化异常都可能抛出），该章节会被同时计入 `translated` 和 `failed`：任务中心把它列为失败并反复重试，而译文其实已经落库，重试等于重复付费调用模型。建议把事件通知移出 try，或单独 catch 后仅记录日志。

## 103. [bug] `electron/book-translate.ts:148`

```
} catch (error) {
        if (args.signal.aborted) return
        failed.push({
          chapterId: chapter.id,
          title: chapter.title,
          message: error instanceof Error ? error.message : String(error),
        })
      }
```

这里把所有 `translateChapter` 抛出的错误一律当作“失败章节”。但 translate.ts:240/242 有两类**预期内的不可翻译**情况：`'这一章没有可翻译的正文。'` 和 `'这一章看起来已经是中文，不需要翻译。'`。`info.foreign` 只判断整本书，混合语言书籍（如英文正文+中文注释章节、译本附录用中文写的章节）会命中后者，于是这些章节被永久记入 `failed`，ipc.ts:1468 把任务状态置为 `error`，用户在任务中心点“重试”只会再次失败，永远无法收敛。建议在本章开始翻译前做一次可翻译性预判（空文本 / `detectSourceLanguage(chapter.text).foreign`），命中则计入 `skipped` 而不是 `failed`。

## 104. [bug] `electron/database.ts:10`

```
export function setDatabase(connection: DatabaseSync | null): void {
  db = connection
}
```

`setDatabase` 会直接覆盖模块级连接：当 `initDatabase()` 被重复调用（如恢复备份、测试用例、重载数据目录）时，前一个 `DatabaseSync` 实例既没有被关闭也没有被 `finalize`，其 WAL 中尚未 checkpoint 的写入可能丢失，同时泄漏文件句柄。另外这里允许传入 `null`，等于绕过 `closeDatabase()` 直接丢弃连接（同样不会 close），调用方极易误用。建议：替换前先关闭旧连接，并把“清空连接”的语义收敛到 `closeDatabase()`。

## 105. [bug] `electron/db-books.ts:514`

```
export function setProgress(bookId: string, chapterId: string): void {
  database()
```

缺少归属校验：`books:progress` IPC 直接把 renderer 传入的 `bookId`/`chapterId` 透传到这里，不校验 chapter 是否属于该书。一旦写入其他书的章节 id，`BOOK_SELECT` 的 `current_pos` 会取到那本书的 idx，导致该书 `read_count`/`read_chars`/`progress` 全部被污染（进度显示 100% 或倒退）。建议在 UPDATE 前用 `SELECT 1 FROM chapters WHERE id = ? AND book_id = ?` 校验，不合法时抛错或忽略。

## 106. [bug] `electron/db-books.ts:858`

```
const valid = conn.prepare('SELECT id FROM chapters WHERE id = ? AND hidden = 0').get(current)
```

同样的归属问题：有效性检查没有带 `book_id`，若 `current_chapter_id` 因上面的缺陷指向了别书章节且该章节未隐藏，这里会直接 return，错误进度被永久保留。建议改为 `WHERE id = ? AND book_id = ? AND hidden = 0`。

## 107. [bug] `electron/db-books.ts:1095`

```
const book = database().prepare('SELECT id FROM books WHERE id = ?').get(bookId) as { id: string } | undefined
  if (!book) throw new Error('找不到这本书。')
  const nextIdx =
```

非原子操作 + 唯一约束冲突：先读 `MAX(idx)` 再 INSERT，两条语句不在同一事务里，也没有复用同一个连接句柄。`chapters` 表存在 `UNIQUE(book_id, idx)`，若同一书籍并发追加（例如 Kindle/Readwise 同步与手动合并同时触发）会抛 SQLITE_CONSTRAINT 导致导入中断。建议用 `BEGIN IMMEDIATE` 包住“取 max idx + insert + 更新 last_opened_at”。

## 108. [bug] `electron/db-content.ts:119`

```
if (row) bookId = bookId ?? row.book_id
    else if (!chapterMatch && !chapterId) chapterId = null
```

此处 `else if (!chapterMatch && !chapterId)` 永远为假：整个分支处于 `if (chapterId)` 内部，`chapterId` 必为真值，因此 `!chapterId` 恒为 false，这段代码不会被执行（死代码）。按注释意图，应是“章节 id 在 chapters 表中不存在时丢弃该无效引用”，否则写库后会留下悬空的 `chapter_id`，导致 `LEFT JOIN chapters` 匹配不到、内容库丢失书名/章节名。

## 109. [bug] `electron/db-content.ts:152`

```
"SELECT * FROM lab_artifact_versions WHERE tool = ? AND status != 'deleted' ORDER BY COALESCE(current_at, created_at) DESC LIMIT 1",
```

`scope === 'latest'` 分支的 SQL 完全没有按 `scope` 过滤，会返回该 tool 下任意作用域（包括 `chapter:xxx` / `book:xxx`）的最新记录；与之相反，下面的兼容回退又显式限定 `scope = 'latest'`。两处语义不一致：调用方以默认参数请求“全局最新”时，可能拿到别的书/别的章节的生成结果，而 `mapLabArtifact` 只返回 scope 字符串，上层很难察觉内容串了作用域。建议明确区分“全局最新”与“scope='latest' 旧数据”，并在回退时只对非章节类工具生效。

## 110. [bug] `electron/db-content.ts:351`

```
`SELECT a.*, b.title AS book_title, c.title AS chapter_title ${from}
       ORDER BY a.updated_at DESC, a.created_at DESC LIMIT ? OFFSET ?`,
```

排序字段与其他查询不一致：本文件其余位置统一使用 `COALESCE(current_at/updated_at, created_at)`，而这里直接用 `a.updated_at DESC`。`updated_at` 允许为 NULL 或空串（旧数据、以及未经迁移补齐的行），SQLite 在 DESC 下会把 NULL 排到最后，导致这些内容永远沉底甚至翻不到；同理 listContentVersions 也有该问题。建议统一为 COALESCE 表达式，并保证写入路径一定带上 updated_at。

## 111. [bug] `electron/db-health.ts:9`

```
if (next === 1) logWarn('db:corrupt-row', '读取到损坏数据，已降级', { scope })
```

**观测性缺陷：损坏规模不可见 + 重启即失忆**

1. `if (next === 1)` 使每个 scope 只在首次触发时写日志，后续无论累计到多少条都完全静默。日志里因此看不出损坏规模，无法区分“零星脏数据”与“整库损坏”，而这恰恰是本模块存在的意义（诊断/排障）。
2. 计数只存在内存，进程重启后归零。用户在重启后再导出诊断包时，`corruptRows` 很可能显示为 0，直接掩盖真实的库损坏问题（`diagnostics.ts` 第 92 行 `...getDataHealth()` 会把 0 当成健康结论）。

建议：按阈值补打日志（如第 1、10、100 次，或 2 的幂），并把累计值持久化（写入 DB 的 meta 表或 dataDir 下一个小 JSON），`getDataHealth()` 读取时合并磁盘累计值与内存增量，保证重启后诊断包仍有证据。

## 112. [bug] `electron/db-merge.ts:159`

```
const incoming = String(row.updated_at ?? '')
```

用字符串字典序比较时间戳（notes / pdf_annotations / reading_positions / reading_plans / weekly_reviews 五处都是这个模式）隐含了「所有版本、所有设备的 updated_at 都是同一格式的 UTC ISO8601 字符串」这一前提。一旦快照来自旧版本或别的写入路径（例如带/不带毫秒、本地时区 `2025-01-05 08:00`、或为 null 被转成 ''），比较结果就会反直觉：旧记录覆盖新记录，用户笔记被静默改掉且无法回滚——这正是本项目最不能接受的数据丢失。建议统一解析成数值时间（`Date.parse` + NaN 兜底）再比较，并把格式约定写进注释/校验里。

## 113. [bug] `electron/db-merge.ts:229`

```
insert.run(chapterId, bookId, sqlValue(row.scroll_ratio), sqlValue(row.scroll_top), sqlValue(row.page), sqlValue(row.updated_at))
```

`reading_positions.updated_at` 与 `scroll_ratio/scroll_top/book_id` 在本地 schema 中均为 NOT NULL（db.ts:116-123），而这里对缺列/空值的快照一律传 null：任何一条记录数据不合法就会让整个分区 ROLLBACK（同批已合并的进度全部丢失），并且 `chapter_id` 还是主键，快照里若有空 chapter_id 会被写成 ''。另外 `find` 只按 chapter_id 查，但本地 reading_positions 与 chapters 是 1:1，源库里同一 chapter_id 出现多行时会相互覆盖、计数虚高。建议逐行 try/catch 计入 skipped，而不是让一行脏数据毁掉整批。

## 114. [bug] `electron/db-merge.ts:247`

```
const insert = conn.prepare(
        `INSERT OR IGNORE INTO bookmarks (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      )
```

`INSERT OR IGNORE` 不仅忽略主键冲突，也会忽略 NOT NULL / CHECK / 外键冲突（bookmarks.label、created_at、book_id、chapter_id 都是 NOT NULL，db.ts:157-167），被静默丢弃的书签既不计入 `result.bookmarks`，也不计入 `result.skipped`，用户完全感知不到同步丢了数据；上面 `if (exists.get(...)) continue` 同样没统计进 skipped。建议改为显式校验后 `INSERT`、逐行 catch 并把失败行计入 skipped，返回值里区分「新增/已存在/失败」。

## 115. [bug] `electron/db-notes.ts:81`

```
export function trashNote(noteId: string): Note | null {
  const note = getNote(noteId)
  if (!note) return null
```

`getNote()` 在笔记不存在时是 `throw new Error('笔记不存在')`，永远不会返回 null/undefined，因此这里的 `if (!note) return null` 是不可达的死代码，`Note | null` 的返回类型也在误导调用方。实际影响：`electron/ipc.ts:2301` 的 `notes:delete` 直接调用本函数，重复删除、或删除已被同步/回收站清理掉的笔记时异常会一路抛到渲染进程（promise reject），UI 表现为报错而不是安静地返回 null。建议先做一次存在性查询（或 try/catch 包住 getNote）再判断，或把签名改成 `Note` 并由调用方显式处理“不存在”。

## 116. [bug] `electron/db-notes.ts:148`

```
return getNote(noteId)
  } catch {
    return null
  }
```

外层 `catch { return null }` 会吞掉所有异常（磁盘满、约束冲突、连接错误），既没有日志（也没有走 markCorruptRow 之外的可观测通道），也无法把原因告知 UI。更关键的是 `return getNote(noteId)` 位于 try 内、且在 `COMMIT` 之后：此时若抛错，笔记其实已经成功恢复且已从 note_trash 删除，但函数返回 null，`notes:restore` 的调用方会显示“恢复失败”，与真实数据状态不一致，用户可能重复操作或误以为丢数据。建议：把 COMMIT 之后的读取移出 try（或单独处理），只捕获解析/校验阶段的失败，其余错误记录并上抛。

## 117. [bug] `electron/db-notes.ts:438`

```
export function listLibraryNotes(filter: LibraryFilter = {}): LibraryNote[] {
  return listLibraryNotesPage({ ...filter, limit: filter.limit ?? 300 }).items
}
```

`listLibraryNotesPage` 内部把 limit 夹在 `[1, 200]`（`Math.min(Math.max(filter.limit ?? 30, 1), 200)`），所以这里默认请求的 300 实际最多只能拿到 200 条；`electron/ai/lab.ts:609` 同样请求 300 条并被静默截断。而 `listLibraryNotes` 只返回 `items`、不返回 `total`，调用方会把被截断的结果当成完整集合使用（知识库检索/AI 上下文），造成难以察觉的“笔记消失”。建议：`listLibraryNotes` 用 offset 循环分页取满所需条数，或放宽/参数化上限并显式暴露截断标志。

## 118. [bug] `electron/db-pdf.ts:38`

```
.prepare('SELECT * FROM pdf_annotations WHERE book_id = ? AND page = ? ORDER BY created_at')
    .all(bookId, Math.max(1, Math.floor(page))) as unknown as Array<Parameters<typeof mapPdfAnnotation>[0]>
```

listPdfAnnotations 的页码同样没有做有限性校验：`Math.max(1, Math.floor(NaN))` 得到 NaN，作为查询参数会静默匹配不到任何行（返回空数组），用户会误以为该页标注消失；Infinity 则会当成一个不存在的页码。建议与写入口径统一走同一个 normalizePage 校验函数，非法值直接抛出友好错误而不是返回空列表。

## 119. [bug] `electron/db-pdf.ts:68`

```
Math.max(1, Math.floor(input.page)),
      x,
      y,
      width,
      height,
      (input.note ?? '').slice(0, 10_000),
```

缺少输入健壮性校验：
1) `Math.max(1, Math.floor(input.page))` 对 NaN/Infinity 不会得到 1 而是 NaN/Infinity，better-sqlite3 会把 NaN 绑定成 NULL，撞上 `page INTEGER NOT NULL` 后抛出的是 SQLite 原始英文错误（`NOT NULL constraint failed: pdf_annotations.page`），直接冒泡到渲染层，违反“错误信息需对用户友好”的约定。
2) `input.bookId` 未校验是否真实存在（外键已开启），传入已删除的书籍 ID 会得到 `FOREIGN KEY constraint failed` 这类原始错误。
3) 10_000 是与 shared/ipc-schemas.ts 重复的业务上限，应提取为常量（如 MAX_ANNOTATION_NOTE_LENGTH），0.002 同样建议提成带注释的常量。
另外此处 INSERT + 回读两条语句未包在 `getDb().transaction(...)` 中，建议与同目录其它 db-*.ts 写法保持一致。

## 120. [bug] `electron/db-pdf.ts:78`

```
const row = getDb().prepare('SELECT * FROM pdf_annotations WHERE id = ?').get(id) as unknown as Parameters<
    typeof mapPdfAnnotation
  >[0]
  return mapPdfAnnotation(row)
}
```

写后回读缺少 null 检查，且 `as unknown as` 双重断言掩盖了类型风险：better-sqlite3 的 `.get()` 在行不存在时返回 `undefined`（例如并发删除、同步合并后行已被回收、或外键级联删除），此时 `mapPdfAnnotation(row)` 会直接抛 `TypeError: Cannot read properties of undefined`，而不是可读的业务错误。另外 `SELECT *` 使返回值与手工声明的行结构脱钩，表结构一旦变动这里不会报编译错。updatePdfAnnotation 中存在完全相同的重复代码，建议提取成一个显式列出字段并带缺失检查的私有 helper。

## 121. [bug] `electron/db-reading.ts:222`

```
.run(chapterId, bookId, Math.max(1, Math.round(page)), now)
```

**缺少 NaN 兜底**：`page` 由 `electron/ipc.ts:1704` 的 `Number(page)` 直接透传，若渲染层传来非数字字符串则得到 NaN，`Math.max(1, Math.round(NaN))` 仍是 NaN，写入 page 列后位置记录不可用。同文件的 `scrollRatio`/`scrollTop` 都有 `Number(x) || 0` 兜底，这里风格不一致。

## 122. [bug] `electron/db-reading.ts:318`

```
const current = getReadingStatsRecord()
  const nextTotal = Math.min(MAX_TOTAL_SECONDS, current.total + Math.min(MAX_DAY_SECONDS, value))
```

**meta.total 会与日合计永久偏离**：`nextTotal` 用的是事务外读到的 `current.total + value`，但下面写 `reading_stats_days` 时被 `MIN(MAX_DAY_SECONDS, seconds + excluded.seconds)` 截断。一旦发生截断，日合计实际增量小于 `value`，而写入 meta 的 total 却按完整 `value` 增长；又因为 `getReadingStatsRecord()` 取 `max(storedTotal, summed)`，这个虚高的 total 永远不会回落，用户看到的总时长持续膨胀。建议在事务内直接 `SELECT COALESCE(SUM(seconds),0)` 重算 total，或按实际生效的增量累加。

## 123. [bug] `electron/db-reading.ts:604`

```
if (existing) return listBookmarks(input.bookId).find((item) => item.id === existing.id)!
```

**去重命中会丢弃用户新输入的 label/quote/page**：当新书签与已有书签滚动位置相差 ≤12px 时直接返回旧记录，用户刚输入的自定义名称/摘录既不更新也不提示，表现为“保存了但改动没生效”（编辑丢失）。此外 `listBookmarks` 会 JOIN chapters 并返回整本书的书签再 `find`，一旦该行被 JOIN 过滤掉，`!` 断言会抛出 `TypeError` 而非可读错误。建议改为按 id 单条 SELECT + null 判断，并在命中时更新 label/quote/page。

## 124. [bug] `electron/db-reading.ts:624`

```
return listBookmarks(input.bookId).find((item) => item.id === id)!
```

**插入后仍依赖 `!` 断言取回记录**：与上面的去重分支一样，这里全量查询 `listBookmarks` 再 `find`，返回 undefined 时会抛 `TypeError`。建议抽出 `getBookmark(id)` 单条查询并显式判空后抛业务错误。另外上面 INSERT 的 `page` 值 `Math.max(1, Math.round(input.page))` 在 `input.page` 为 NaN 时结果仍是 NaN（与 scrollRatio/scrollTop 的 `|| 0` 兜底风格不一致），应加 `Number.isFinite` 判断。

## 125. [bug] `electron/db.ts:27`

```
const conn = new DatabaseSync(path.join(dataDir, 'reading-notes.db'))
  setDatabase(conn)
```

`initDatabase` 直接新建 `DatabaseSync` 并 `setDatabase(conn)`，如果此前已有打开的连接（例如恢复备份流程中漏调 `closeDatabase`、或重复初始化），旧连接与 WAL 文件句柄会被静默泄漏，后续对旧连接的写入还会与新库产生竞争。建议在开头断言/关闭既有连接，或对重复初始化抛出明确错误。

## 126. [bug] `electron/db.ts:400`

```
try {
        conn.exec('ALTER TABLE notes ADD COLUMN color TEXT')
      } catch {
        // 新库建表时已经包含 color。
      }
```

这里的注释与实际建表语句不符：`initDatabase` 中 `notes` 的 `CREATE TABLE` 并不包含 `color` 列（只有 section/importance/role/expansion）。空 `catch {}` 会把任何真实失败（磁盘满、表被锁、DDL 错误）静默吞掉，而迁移仍会被标记为已应用（`user_version = 10`），导致库结构永久缺列，之后 `listNotes`/`noteSchema` 相关查询全部报错。建议：至少判断错误信息为 “duplicate column name” 才忽略，其他错误继续抛出；并修正注释（新库同样依赖这条 ALTER 补列）。

## 127. [bug] `electron/db.ts:428`

```
} catch (error) {
      conn.exec('ROLLBACK')
      throw error
    }
```

事务失败时直接 `conn.exec('ROLLBACK')`：如果被 catch 的异常本身就是事务被 SQLite 强制回滚导致的（SQLITE_FULL / SQLITE_BUSY / IO 错误），这条 ROLLBACK 会再抛出 "cannot rollback - no transaction is active"，从而覆盖掉真正的迁移错误，启动失败时几乎无法定位原因。建议把 ROLLBACK 包在 try/catch 中（或记录后忽略），始终抛出原始 error。

## 128. [bug] `electron/db.ts:615`

```
const contentUndoStack = new Map<string, { kind: 'format' | 'notes'; chapterId: string; bookId: string | null; content: string }>()
```

`undoContentApply` 依赖进程内 Map，而本文件又导出 `closeDatabase` 并在 `initDatabase` 中重建连接。恢复备份 / 关闭重开库之后，旧 token 仍然有效，此时撤销会把“上一个数据库世代”的 HTML 或笔记写进刚恢复的库，造成静默的跨库数据污染。建议在 `closeDatabase`（或 `initDatabase`）路径上清空 `contentUndoStack`，或在 entry 中记录 db 世代标识并在应用前校验。

## 129. [bug] `electron/db.ts:632`

```
contentUndoStack.delete(token)
  if (entry.kind === 'format') {
    const parsed = formatArtifactSchema.safeParse(JSON.parse(entry.content))
    if (!parsed.success) throw new Error('撤销快照已损坏。')
```

两个问题：1) `JSON.parse(entry.content)` 未包 try/catch，快照字符串损坏时会把原始 SyntaxError（英文、面向开发者）直接抛给 UI，而不是本意的“撤销快照已损坏”；2) `contentUndoStack.delete(token)` 发生在真正恢复之前，一旦 `getChapter`/`saveChapterFormat` 抛错（例如章节已被删除），这条快照就被消耗掉了，用户再也无法重试撤销。建议先解析、执行成功后再删除 token。

## 130. [bug] `electron/db.ts:689`

```
saveChapterFormat(item.chapterId, parsed.data.html, parsed.data.removed)
      if (parsed.data.style && item.bookId) saveBookStyle(item.bookId, parsed.data.style)
```

「应用到章节」这条链路包含多条独立写操作：`saveChapterFormat` → `saveBookStyle` → `UPDATE lab_artifact_versions`（notes 分支则是 `replaceAiNotes` → `saveNoteReport` → `UPDATE`）。中途任何一步抛错都会留下不一致状态（章节已改写但 artifact 未标记 adopted，或样式已写而正文未写），而 undo token 已入栈、调用方拿不到返回值也无法提示用户回滚。既然同一个连接上已有 `BEGIN IMMEDIATE` 的用法，这里也应整体包成事务。

## 131. [bug] `electron/diagnostics.ts:56`

```
if (fs.statSync(file).mtimeMs < cutoff) break
```

保留策略混用了两套时间基准：文件名（`YYYYMMDD`，即 `trace.ts` 里 `pruneOldTraces` 使用的判定口径）与 mtime，且在按名字倒序遍历时用 `break` 提前退出。一旦出现 mtime 与文件名不一致的情况（从备份/同步恢复、复制 ai-traces 目录、系统时钟被回拨、跨时区写入），最新的文件 mtime 早于 cutoff 就会直接跳出循环，导致本次诊断包完全不含 trace，而这恰恰是最需要它的场景。建议按文件名解析日期做 cutoff 判定，或把 `break` 改成 `continue`（配合一个连续过期计数上限）。

## 132. [bug] `electron/e2e-real.ts:24`

```
const notesSettings = getActiveSettings('notes')
  if (notesSettings.provider === 'demo' || (!notesSettings.apiKey && notesSettings.provider !== 'ollama' && notesSettings.provider !== 'lmstudio')) {
    throw new Error('SETUP REQUIRED：请先在设置里配置一个真实模型和 API Key。')
  }
```

真实模型前置校验只覆盖 `notes` 任务，不满足「先失败再花钱」的要求：本函数会串行发起 notes / compose / lab / format 四次真实调用，但只校验了 notes 的 provider 与 apiKey。若 `compose`/`lab`/默认任务是 `demo` 或缺少 Key，会在 notes 已经把 token 花完之后才中途失败（composeBook 只校验 apiKey，provider='demo' 时会走到 `createLanguageModel`，报错信息对用户毫无意义）。另外这个守卫表达式与 `runRealNotesE2e` 里那段完全重复，`'demo' / 'ollama' / 'lmstudio'` 三个魔法字符串在本文件出现两次。建议抽 `assertRealModelReady(settings, task)` 并在函数开头对四个任务统一校验。

## 133. [bug] `electron/e2e-real.ts:171`

```
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinread-notes-cache-'))
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
```

临时目录缺少 try/finally 清理：`fs.mkdtempSync` 之后，只要 `generateChapterNotes` 抛错（API 失败、AbortSignal 超时、`first.report.degraded` 断言失败等），后面的 `fs.rmSync(cacheDir, ...)` 就永远执行不到，每次失败都会在系统临时目录残留一份完整读薄缓存（含模型原始输出），长期累积既占空间也可能留存敏感书本内容。建议把两次生成包进 try/finally，把清理放到 finally。

## 134. [bug] `electron/eval-real.ts:80`

```
if (!condensed?.content.trim()) throw new Error(`${fixture.name}：没有生成读薄稿。`)
```

`runRealEval` 整个循环没有 try/catch：任一 fixture 调用失败（网络错误、限流、AbortSignal 超时）或走到下面这行 `throw`，函数会直接抛出，`results` 里已收集的评测数据全部丢失，`eval-real-*.json` 也不会落盘，只剩一条异常信息，难以定位是哪一个环节坏掉。建议像 `runRealBookEval` 一样按 fixture 捕获错误、把 `{fixture, error}` 记入 results，循环结束后再汇总失败数并决定是否抛错。

## 135. [bug] `electron/eval-real.ts:118`

```
.slice(0, Math.max(1, limit))
```

`limit` 来自调用方（CLI 参数/IPC 传入的字符串或 NaN）时：`Math.max(1, NaN)` 仍是 `NaN`，`slice(0, NaN)` 得到空数组，最终抛出的是「没有合适长度的可见章节。」，把参数错误误报成数据问题；同时 limit 没有上限，传入很大值会连续跑几十章、消耗大量 token 却没有预算保护（每章超时 15 分钟，累计可能数小时）。建议先做数值归一化并设置上限/总额阈值。

## 136. [bug] `electron/eval-real.ts:129`

```
for (const meta of chapters) {
    const chapter = getChapter(meta.id)
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    const startedAt = Date.now()
    try {
```

`getChapter(meta.id)` 位于 `try` 之外：`db-books.ts` 中该函数在行缺失或 DB 异常时会直接 `throw new Error('章节不存在')`，此时整轮评测被中断，已经跑完并消耗 token 的章节结果全部丢失且不落盘。建议把它移进 `try`（并顺带修正 try 块内部的缩进），失败时走下面的 catch 分支记录 `{chapter, error}`。

## 137. [bug] `electron/eval-real.ts:203`

```
const suffix = chapterFilter ? `-${chapterFilter.replace(/[^\w\u4e00-\u9fa5]/g, '')}` : ''
  const file = path.join(process.cwd(), 'docs', `real-book-eval${chapterFilter ? `-recheck${suffix}` : ''}.json`)
```

输出文件名固定为 `real-book-eval.json` / `real-book-eval-recheck-xxx.json`，每次运行都会整体覆盖上一次基线（`runRealEval` 反而带时间戳），无法做版本间回归对比；另外当 `chapterFilter` 全由非法字符组成时 `suffix` 退化为 `'-'`，会得到 `real-book-eval-recheck-.json` 这种怪名字；目录同样依赖不可靠的 `process.cwd()`。建议输出目录由参数注入（userData/eval 目录），文件名带时间戳，并对 sanitize 后的空串做回退。

## 138. [bug] `electron/eval-real.ts:207`

```
console.log(`[eval-book] ${JSON.stringify({ file, book: book.title, chapters: results.length, totalTokens, totalMs })}`)
```

函数返回 `void`，即使全部章节都失败（`failures === chapters.length`）也只是把 error 写进 JSON 后正常返回，调用方（CLI/IPC）拿到的是「成功」，不会置错误退出码；同时汇总里已采集 `verifiedQuotes`、`duplicateCards`、`degraded` 等指标，却没有算出任何合格率，基线判定要靠人工读 JSON。建议返回结构化摘要（含 failures、通过率），并在失败率超阈值时抛错或返回非零状态。

## 139. [bug] `electron/html.ts:40`

```
a: (_tagName, attribs) => ({ tagName: 'span', attribs: { class: 'epub-inline-link', title: attribs.href ?? '' } }),
```

`transformTags` 把 `<a>` 转成 `<span class="epub-inline-link" title="原链接">`，但这个结果随后仍会经过同一份 sanitize 配置：1) `allowedAttributes` 中没有 `span` 条目，`title` 会被剥掉；2) `allowedClasses['*']` 白名单里没有 `epub-inline-link`，class 也会被剥掉。也就是说这段转换的最终产物只是一个裸 `<span>`，链接信息完全丢失（属于无效逻辑）。建议在 `allowedAttributes` 中补上 `span: ['title']`，并把 `epub-inline-link` 加入 `allowedClasses`。

## 140. [bug] `electron/html.ts:67`

```
const code = $('<code></code>').text(pre.text())
```

`pre.text()` 只取文本节点，`<pre>` 里用 `<br>` 表示的换行会被完全丢弃（EPUB/网页导出常用 `<br>` 而不是真实换行），多行代码会被压成一行，属于内容损坏。另外 `mixed` 判定里 `pre.contents().length > 1` 对“单个 code + 一个空白文本节点”也会成立，虽然影响不大，但建议明确判断。

## 141. [bug] `electron/html.ts:101`

```
.replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
```

`replace(/ /g, ' ')` 的匹配串与替换串都是普通 ASCII 空格，是一个空操作（死代码）。原意应是归一化 `&nbsp;` 解码出的 U+00A0（以及全角空格 U+3000）。当前实现会让 NBSP 残留在这段导出的纯文本里，后续 `[ \t]+` 系列清理无法命中，影响分词统计、长度限制判断与 `normalizeForMatch` 之外的文本比对。

## 142. [bug] `electron/html.ts:123`

```
if (!src.startsWith('data:')) {
      node.remove()
      return
    }
```

非 `data:` 协议的 `<img>`（http/https 或相对路径）在这里被直接删除，而调用方 `format.ts` 把 `prepared.html` 送进模型、最终又用 `restoreDataImages` 之后的结果落库，等于外链图片在 AI 排版后被永久移除。这与函数文档「把内联的 data URL 图片换成短占位」并不一致，属于静默数据丢失。建议保留外链图片（只截断/占位处理 src），或至少把被移除的图片记录下来并在还原阶段回填。

## 143. [bug] `electron/html.ts:174`

```
if (/^\d{1,4}$/.test(text)) return true
  if (/^[ivxlcdm]{1,5}$/i.test(text)) return true
```

这两条判定用于删除“页码/装饰噪声”，但作用范围是整个正文的 `p/div/li/figcaption/h1-h6`：`<p>2024</p>`、`<p>1.4</p>` 之外的纯数字段落（编号、金额、年份）会被删；`/^[ivxlcdm]{1,5}$/i` 更是会匹配大量合法短词，如英文 "mill"、"ill"、"did"、"clim"、"vid"，直接删除用户正文。建议把这些规则限定在明确的页码/装饰容器（如 class 含 page/number，或位于 body 首尾的短元素）上，并排除含 `img` 或父级为 `li/table` 有效内容的节点。

## 144. [bug] `electron/image-understanding.ts:28`

```
const before = image
    .closest('figure')
    .prevAll('p, blockquote, li')
    .first()
    .text()
    .trim()
```

**`prevAll` 只在有 `<figure>` 包裹时才生效，非 figure 结构下上下文永远为空**

`image.closest('figure')` 在图片没有被 `<figure>` 包裹时返回空集合（EPUB/网页导入里，`<img>` 直接在 `<p>`/`<div>` 里极常见），此时 `.prevAll(...)` 的结果必然为空，`before` 恒为 `''`，`nearbyText` 实际上退化成只返回 `caption`（也为空）。结果就是喂给模型的“图片附近正文”常年缺失，说明质量下降且难以排查。

应先确定真正的锚点元素（figure 或图片所在的块级元素），再从它向上取前后兄弟节点；只取紧邻的 `li/blockquote/div` 也可按需扩展。

## 145. [bug] `electron/import.ts:139`

```
parsed = parseMarkdownDocument(buffer.toString('utf8'), path.basename(sourcePath), options)
```

**文本类文件强制按 UTF-8 解码，非 UTF-8 中文文本会静默变成乱码入库**

`.txt` / `.markdown` 走 `buffer.toString('utf8')`，同类问题还出现在 `importHighlightsFile` 的 `fs.readFile(sourcePath, 'utf8')`、`reparseBookFile` 的 `buffer.toString('utf8')`。现实中的中文 TXT 小说与 Kindle `My Clippings.txt` 常见 GBK/GB18030、UTF-16LE（Windows Kindle 导出）或带 BOM 的 UTF-8，UTF-16 会被解出大量 \u0000，GBK 会解出乱码，然后作为正文写进 `source.txt` 与 SQLite——用户看到的就是不可读的书籍，且原始编码信息已经丢失、无法二次修复。

建议：抽一个 `decodeText(buffer)` 工具：先剥离 BOM、按 UTF-16/UTF-8 严格解码试探（可用 `new TextDecoder('utf-8', { fatal: true })`），失败再回退到 GB18030（需把 `iconv-lite` 声明为直接依赖），仍失败则抛出可读错误而不是写入乱码。

## 146. [bug] `electron/import.ts:238`

```
const textPath = path.join(path.dirname(record.filePath), 'source-ocr.txt')
    const text = await fs.readFile(textPath, 'utf8')
```

`pdf-ocr` 的重新解析直接读同目录下的 `source-ocr.txt`，没有存在性与内容校验：老版本导入的书籍、或目录被清理后，`fs.readFile` 会抛出原始 `ENOENT` 并直接透传到前端，用户看不到可理解的提示，也无法回退到重新 OCR。建议先 `fs.stat` 判空/失败时抛出中文提示（例如「找不到 OCR 文本，请重新导入该扫描版 PDF」），或走 `parseScannedPdf` 重建。

## 147. [bug] `electron/import.ts:313`

```
if (!author.trim()) return candidates[0] ?? null
```

**作者为空时无条件并入同名候选的第一本书，存在把划线写进错误书籍的风险**

`titleKey` 归一化后标题相同但实际不是同一本书的情况并不少见（例如《活着》余华 与同名他书、或译名相同的不同版本）；此时 `candidates[0]` 取决于 `listBooks()` 的返回顺序，用户的划线与笔记会被静默塞进另一本书，属于用户数据错置。另外 `existingBooks` 是导入开始前的一次性快照，同一批 group 之间的重复也不会被识别。

建议：候选数 > 1 时不要猜——保留作者字段做二次校验，匹配不上就走新建书籍（或交给 UI 让用户选择），并在返回结果里带上 `merged` 标记供前端提示。

## 148. [bug] `electron/import.ts:449`

```
return await persistParsedBook(parsed, 'text', storedPath, bookId, dataDir)
  } catch (error) {
    await fs.rm(bookDir, { recursive: true, force: true })
```

**同样的回滚缺口：`importTextBook` 捕获异常后只删除目录，未清理可能已写入的 `books` 行**

与 `importBookFile` 一致的问题：`persistParsedBook` 失败时，book 记录可能已经落库，只删文件会留下 `file_path` 指向不存在文件的坏记录。建议在 `fs.rm` 之前调用 `deleteBookRow(bookId)`（`importScannedPdf`、`importUrlBook` 同理），并给 `fs.rm` 加 `.catch(() => undefined)` 以免清理异常吞掉原始错误。

## 149. [bug] `electron/ipc.ts:1531`

```
await autoBackup(`重新解析《${record.title}》前`)
    const controller = new AbortController()
    activeImport = controller
```

重新解析复用了 `books:import` 的同一个 `activeImport` 单槽位，但这里是直接覆盖而没有先 `activeImport?.abort()`。结果是：先前启动的导入任务失去唯一引用，`books:import-cancel` 再也无法终止它，且新解析与旧导入会并发写同一本/同一批章节数据。建议 `activeImport?.abort()` 后再赋值（或改为按 bookId 维护 Map）。

## 150. [bug] `electron/ipc.ts:1618`

```
cancelNotesRuns({ bookId }, event.sender)
    cancelFormats({ bookId }, event.sender)
    cancelTranslations({ bookId }, event.sender)
    const record = getBookRecord(bookId)
    if (record) await autoBackup(`删除《${record.title}》前`)
```

`books:delete` 与 `books:reparse` 都取消了 notes/format/translate 三类任务，却没有取消该书的成书任务（`activeComposes` / `ai-compose:${bookId}`）。被删除或重新解析的书，其正在运行的 `composeBook` 仍会跑完并执行 `saveLabArtifact({ tool: 'book-compose', scope: 'book:<已删除的 bookId>' })`，为已不存在的书留下孤儿内容行（还会继续消耗 token）。建议在两处一并调用 `cancelComposeRuns({ bookId }, event.sender)`。

## 151. [bug] `electron/ipc.ts:1653`

```
try {
      await fs.mkdir(path.dirname(bookDir), { recursive: true })
      await fs.rename(trashDir, bookDir)
    } catch {
      // 源文件可能已被清理；数据库行仍能恢复阅读和笔记。
    }
```

**目录移动失败被完全吞掉，会导致回收站目录泄漏且书文件丢失对用户不可见。**

进入这里时 `restoreTrashedBook(bookId)` 已经把数据库记录从回收站移回正式表，回收站行随之消失；而这里的 `fs.rename(trashDir, bookDir)` 一旦失败（权限、跨卷、`trashDir` 不存在等），`catch {}` 不做任何处理：
1. `trash/books/<bookId>` 目录残留，但后续 `books:trash-purge` / `books:trash-empty` 依赖 `purgeTrashedBook` / `emptyBookTrash` 返回的数据库记录，已经没有任何记录指向它，该目录**永远不会被清理**（磁盘泄漏）；
2. 书被“恢复成功”返回给渲染进程，但原始 PDF/EPUB 不在 `bookStorageDir` 下，`books:file`、`books:cover`、`books:reparse` 之后都会报错，用户毫不知情。

建议：先判断 `trashDir` 是否存在，失败时至少把错误上下文（如 `path.relative(dataDir, trashDir)`）写入日志并保留一条可清理引用，或在整个恢复流程失败时回滚数据库记录（与 `books:delete` 中的 `fs.rename` 回滚思路保持一致），而不是静默返回成功。

## 152. [bug] `electron/ipc.ts:1663`

```
if (!relative.startsWith('trash/books/')) return
```

`removeTrashDir` 用硬编码正斜杠前缀 `'trash/books/'` 做准入判断，而写入时用的是 `path.relative(dataDir, trashDir)`。在 Windows 上 `path.relative` 返回 `trash\\books\\<id>`，`startsWith('trash/books/')` 直接为 false 并静默 return，导致 `books:trash-purge` / `books:trash-empty` 只删数据库行、磁盘上的回收站副本永远残留（备份/原书文件泄漏）。建议用 `path.join('trash', 'books')` 作为前缀比较，或在入库时统一存正斜杠相对路径，并且匹配失败时给出日志而不是静默跳过。

## 153. [bug] `electron/ipc.ts:2782`

```
cancelAllAiJobs()
    await autoBackup('恢复备份前')
    restoreBackup(dataDir, id, { safetyBackup: true })
```

**恢复备份时会连续创建两份完整快照，且都是主进程同步 IO。**

`await autoBackup('恢复备份前')` 已经调用了一次 `createBackup(dataDir, 'auto', …)`；紧接着 `restoreBackup(dataDir, id, { safetyBackup: true })` 内部（见 `electron/backup.ts` 的 `if (options?.safetyBackup)` 分支）**又创建一份**“恢复前自动备份”。

结果是每次恢复都做两遍“复制数据库 + 扫描书文件 + `zipSync`”，在大库上会让主进程阻塞数倍时长（窗口无响应、IPC 队列堆积），同时多消耗一份磁盘空间；两份快照之间还夹着恢复动作，容易让用户误判哪个才是恢复前的状态。

建议二选一：去掉这里的 `await autoBackup(...)`，改为依赖 `restoreBackup` 自身的 `safetyBackup`；或调用 `restoreBackup(dataDir, id)`（不传 safetyBackup）并保留本处的显式备份，以便复用自定义 label。

## 154. [bug] `electron/ipc/extras.ts:125`

```
setTimeout(() => window?.webContents.reload(), 250)
```

恢复快照后用 `setTimeout` 延迟 250ms reload 渲染进程存在两个隐患：1) 回调里只做了 `window?.` 判空，没有判断 webContents 是否已销毁；用户在这 250ms 内关闭窗口时，`reload()` 会抛出 "Object has been destroyed"，而该异常发生在定时器回调中、无人捕获，可能直接让主进程崩溃；2) 250 是魔法数字且与渲染层的自动保存/清理逻辑形成竞态（若渲染层仍有防抖保存未落盘，可能把旧数据写进刚恢复的库），建议用常量并在注释中说明延迟原因。

## 155. [bug] `electron/ipc/parse.ts:10`

```
const detail = issue ? `${issue.path.join('.') || 'args'}: ${issue.message}` : '参数无效'
  logErrorEvent('ipc:invalid-args', `${channel} ${detail}`)
  throw new Error(`参数无效：${detail}`)
```

实现与函数注释「不把原始 zod 错误抛给渲染层」不一致：`detail` 直接内插了 zod 原始 `issue.message`，而 `shared/ipc-schemas.ts` 中大量字段（`idSchema`、`z.enum(['bib','ris','txt'])`、`z.string().max(...)` 未自定义文案的项）走的是 zod 默认英文消息，抛出的 `Error` 会经 `ipcRenderer.invoke` reject 传到渲染层，`src/lib/errors.ts::messageOf` 在没有匹配 FRIENDLY 规则时原样返回，最终被 `setNotice` / `setSyncNotice` 等直接渲染到界面上——用户会看到「参数无效：1: Invalid enum value. Expected 'bib' | 'ris' | 'txt', received 'exe'」这类中英混杂、且暴露内部字段名/下标/枚举取值的文案（tuple 的 `path` 是数字下标，可读性也差）。另外当 `issues` 为空时 `detail === '参数无效'`，会拼出「参数无效：参数无效」这种重复文案。建议：技术细节（path/code/原始 message）只写日志，抛给渲染层的消息只保留 schema 里作者显式书写的中文文案（如「正文超过 1000 万字上限」），否则按 `issue.code` 映射为本地化兜底文案。

## 156. [bug] `electron/knowledge-map.ts:61`

```
const tags = [...new Set(note.tags.map((tag) => tag.trim()).filter(Boolean))]
```

标签去重是按原始大小写做的（`new Set(...)`），而概念 key 用 `tag.toLowerCase()`。同一条笔记里若同时出现 "AI" 和 "ai"，两个 tag 都会保留，`concept.noteCount += 1` 会被同一条笔记累加两次，导致概念热度虚高、Top 60 排序和边权都被污染。建议按小写 key 去重（保留首次出现的展示形式）。

## 157. [bug] `electron/knowledge-map.ts:104`

```
for (const bookId of concept.bookIds) {
      const book = bookNodes.get(bookId)
      if (!book) continue
      addEdge(book.id, id, 'book', Math.min(3, 1 + concept.noteCount * 0.1))
    }
```

book→concept 的边权使用了 `concept.noteCount`（该概念在所有书中的总笔记数），而不是当前这本书对该概念的贡献量。结果是：某概念在 A 书有 50 条笔记、在 B 书只有 1 条，两条边权重完全相同（都会被 `Math.min(3, ...)` 顶到上限），跨书强弱关系丢失。建议把 `ConceptAccumulator.bookIds: Set<string>` 改为 `Map<string, number>` 记录每本书的笔记数并据此计算边权。

## 158. [bug] `electron/knowledge-map.ts:170`

```
edges: edges.slice(0, 600),
```

边的截断按“插入顺序”取前 600 条：先加完所有 book 边，再按 `perConcept`（Map 插入序，非权重序）加 tag 共现边。当边数超过 600 时，强共现关系可能被随机丢弃，而弱边被保留，图上会出现孤立节点，且结果不稳定（随笔记顺序变化）。另外 `600` 是业务魔法数字，应与文件顶部其他上限一样具名。建议先按 weight 降序排序再截断。

## 159. [bug] `electron/knowledge-map.ts:171`

```
semanticReady: true,
```

`semanticReady` 被硬编码为 `true`，导致调用方 electron/ipc.ts:1995 的 `if (!map.semanticReady && map.displayedNotes > 0) warmSemanticIndex()` 永远不成立，语义索引预热逻辑成为死代码，跨书语义连线（`kind: 'semantic'`）也永远不会生成。建议根据实际索引状态返回（例如检查 note_embeddings 覆盖率/索引构建标记），或明确删除该字段并同步清理 IPC 中的死分支。

## 160. [bug] `electron/logger.ts:48`

```
} catch {
    // 日志写不进去不能影响主流程。
  }
```

整段写入被一个 `catch {}` 吞掉，`JSON.stringify(entry)` 也在 try 范围内：只要 `extra` 里含有循环引用、BigInt、或带循环结构的 Error 子类，序列化就会抛错，导致**这一条错误日志被完全丢弃且无任何痕迹**；同时若日志目录权限异常，日志会长期静默失效，用户导出诊断包时只会拿到空日志，反而更难定位问题。建议序列化失败时降级为只写核心字段，并首次失败时向 `console.error` 提示一次。

## 161. [bug] `electron/logger.ts:55`

```
dir = path.join(dataDir, 'logs')
  try {
    fs.mkdirSync(dir, { recursive: true })
    pruneOldLogs()
  } catch {
    dir = null
    return
  }
```

`pruneOldLogs` 只在 `initLogger` 里被调用一次：macOS 应用常开数周不重启，保留期（14 天）实际失效，日志目录会持续堆积；同时 `readdirSync` 一旦抛错（目录权限、磁盘异常），会被外层 `catch` 捕获并把 `dir` 置为 `null`——目录已经创建成功，却因为清理环节失败而让此后**所有日志永久静默失效**，这与“日志不能影响主流程”的初衷相反。建议把 prune 的失败与 init 的失败区分开，并在 `write` 或定时任务中周期性执行 prune。

## 162. [bug] `electron/logger.ts:79`

```
const isError = error instanceof Error
  write('error', scope, isError ? error.message : String(error), {
```

`logError` 用 `instanceof Error` 判定错误，但 Electron 主进程里常见的错误对象并不总是本 realm 的 `Error` 实例：跨 `ipcMain`/`utilityProcess`/`vm` 传来的错误（结构化克隆后只剩 `{message, stack}` 普通对象）、DOMException、以及第三方库抛出的“伪 Error”，都会走 `String(error)` 分支，最终写入 `"[object Object]"`，把最有价值的报错信息整个丢掉，而堆栈/`name` 也不会被记录。建议对“鸭子类型的错误对象”做兜底解析。

## 163. [bug] `electron/logger.ts:132`

```
const text = fs.readFileSync(path.join(dir, names[index]!.name), 'utf8')
      const sliced = text.length > maxBytes - used ? text.slice(text.length - (maxBytes - used)) : text
      chunks.unshift(sliced)
      used += sliced.length
```

`maxBytes` 名义上是字节，实际全部按 UTF-16 字符数（`text.length` / `sliced.length`）统计。本文件写入的 message、scope 及截断标记大量是中文，UTF-8 编码下每字符 3 字节，512KB 的预算实际可能产出 ~1.5MB 文本；`diagnostics.ts` 里还有 `MAX_ARCHIVE_BYTES`（12MB）硬失败阈值，日志膨胀会挤占 trace 的空间并更容易触发“诊断包超过 12MB”报错。另外 `text.slice(...)` 从文件中间截断，返回值的第一行几乎必然是残缺 JSON，`readRecentLogs` 的读取又是把整个 4MB 文件全量读入内存后再丢弃前段。建议按 `Buffer.byteLength(text, 'utf8')` 计费，并用 `openSync`/`readSync` 只读尾部、按换行边界对齐。

## 164. [bug] `electron/main.ts:49`

```
if (!window || window.isDestroyed() || window.webContents.isLoading()) return
```

**深链接可能在唯一的兜底时机被静默丢弃**

`did-finish-load` 是唯一会重试投递 `pendingDeepLink` 的地方，而这里只要 `webContents.isLoading()` 仍为 true 就直接 return。`did-finish-load` 表示主框架导航完成，若页面里还有子框架/懒加载资源在加载，`isLoading()` 仍会返回 true；单页应用之后不再触发新的 `did-finish-load`，于是 `pendingDeepLink` 会永远滞留，用户从浏览器点击 `thinread://` 链接后表现为“应用激活了但什么都没打开”，且没有任何日志。

建议改为监听 `did-stop-loading`（或 `webContents.once('did-stop-loading', ...)`）作为兜底投递点，并在多次重试仍失败时写一条 `logWarn`，便于诊断包里能看到。

## 165. [bug] `electron/main.ts:145`

```
app.on('render-process-gone', (_event, _contents, details) => {
  logError('main:render-process-gone', new Error(`渲染进程退出：${details.reason}`), {
    reason: details.reason,
    exitCode: details.exitCode,
  })
})
```

**渲染进程崩溃后没有任何恢复路径，用户会停在白屏**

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

## 166. [bug] `electron/main.ts:188`

```
const isolatedRun = Boolean(dataDirArg) || isSmoke || isRealE2e || isRealEval
```

**`isolatedRun` 漏掉了 `isRealNotesE2e` 和 `isRealBookEval`，这两个模式会在主程序运行时静默失效**

`--e2e-real-notes` 用的是 `fs.mkdtempSync` 出来的临时数据目录，本质是隔离运行，却没有被纳入 `isolatedRun`；`--eval-real-book` 同理（它需要真实配置，但不应该被单实例锁挡掉）。结果是：当用户已经打开了 ThinRead 时，`app.requestSingleInstanceLock()` 返回 false → `app.quit()` → `app.whenReady().then()` 首行 `if (!hasSingleInstanceLock) return` 直接返回，脚本既不打印 `PASSED` 也不打印 `FAILED`，以退出码 0 结束，调用方完全无法分辨是“跑过了”还是“根本没跑”。

另外 `isSeed` / `--import` / `--write-diagnostics` 这类一次性 CLI 模式也存在同样的问题。

建议把所有不需要常驻窗口的模式集中判定，并在拿不到锁时显式报错退出（`app.exit(2)`）而不是静默返回：

```ts
const isolatedRun = Boolean(dataDirArg) || isSmoke || isRealE2e || isRealEval || isRealNotesE2e || isRealBookEval
```

## 167. [bug] `electron/main.ts:319`

```
setTimeout(() => ensureWindowVisible(window), 350)
```

**未清理的 350ms 定时器会访问已销毁的窗口，触发 `uncaughtException` 导致应用退出**

`ready-to-show` 里注册的 `startupVisibilityInterval` 和防抖用的 `visibilityTimer` 都在 `window.on('closed')` 里做了清理，唯独这个 350ms 的 `setTimeout` 没有。如果用户在 `show()` 之后立刻关闭窗口（点红点、`Cmd+W`，或在自动化脚本里立即销毁），回调仍会执行，`ensureWindowVisible()` 里的 `window.getBounds()` / `window.setBounds()` 会抛出 `Object has been destroyed`。这个异常发生在定时器回调中，属于主进程未捕获异常，会命中本文件上面的 `process.on('uncaughtException')` —— 弹出“页边遇到错误”对话框并 `app.quit()`，正常关窗变成了一次“崩溃”。

建议把 timer id 提升到与 `visibilityTimer` 同一作用域并在 `closed` 时 `clearTimeout`，或在 `ensureWindowVisible` 开头加 `if (window.isDestroyed()) return` 兜底。

## 168. [bug] `electron/note-export.ts:80`

```
const authors = new Map<string, string>()
  const used = new Set<string>()
```

**导出的笔记文件可能被 index.md 覆盖(数据丢失)**

去重集合 `used` 只登记了笔记文件名,没有为最后生成的 `index.md` 预留位置。文件名由 `[bookTitle, chapterTitle, title].join(' - ')` 派生,而这些都是导入数据(EPUB/Readwise/Kindle 剪藏)可控内容:只要某条笔记拼出来的 `base` 恰好是 `index`(例如网页导入的书名/标题就叫 "index"),就会先写出笔记 `index.md`,循环结束后又被第 113 行的 `fs.writeFileSync(path.join(root, 'index.md'), index)` 静默覆盖,该笔记正文丢失且无任何提示。macOS 默认 APFS 大小写不敏感,`Index.md` 同样会撞上。

建议:初始化后立刻把索引文件名占用掉,例如 `used.add('index.md')`(或写文件前用 `fs.existsSync`/大小写归一化 key 校验冲突)。

## 169. [bug] `electron/note-export.ts:109`

```
...files.map((item) => `- [${item.title.replace(/[[\]]/g, '\\$&')}](${encodeURIComponent(item.file)})`),
```

**Markdown 链接目标中的括号未转义,index 链接会失效**

`encodeURIComponent` 不会编码 `(`、`)`(保留字符),而 `sanitizeFileName` 也不剥离圆括号,再加上重名去重时必然追加 ` (2)`、` (3)` 这类后缀,最终会生成形如 `- [标题](书 - 标题 (2).md)` 的行。按 CommonMark,链接目标的 `)` 会被当作第一个右括号提前闭合,导致链接指向 `书 - 标题 (2` 这种不存在的路径,Obsidian/Notion 导入时链接断裂。

建议用尖括号包裹链接目标(文件名中的 `<`/`>` 已在 `sanitizeFileName` 中被清除,安全),或显式转义括号:`` `- [...](<${item.file}>)` ``。另外 `item.title` 只转义了方括号,标题里的换行/反斜杠仍会破坏列表结构,可一并做 `replace(/\s+/g,' ')` 归一化。

## 170. [bug] `electron/opds.ts:56`

```
const target = new URL(href, base).toString()
```

`new URL()` 对畸形 href 会抛 TypeError（例如 `href="urn:uuid:xxx"`、`">"`、含空格/控制字符的相对路径），而此处位于 `$('entry').each()` 回调内且未捕获——单个脏条目会让整页目录读取整体失败，用户只看到一条技术异常。建议抽一个 `safeResolve(base, href): string | null`（try/catch 返回 null），解析失败就跳过该条目，同时也能复用于下面的 `next` 与 `searchTemplate`。

## 171. [bug] `electron/opds.ts:84`

```
next: nextHref ? new URL(nextHref, base).toString() : null,
```

与条目 href 同样的问题：`next` 链接由服务端给出，一旦出现非标准 scheme 或畸形相对路径，`new URL()` 抛出会让已经解析成功的 entries 全部丢失（翻页直接报错）。建议同样走 try/catch 的安全解析，失败时返回 null（视为没有下一页）。

## 172. [bug] `electron/opds.ts:98`

```
const type = response.headers.get('content-type') ?? ''
  const extension = /pdf/i.test(type) || /\.pdf(\?|$)/i.test(url.pathname) ? '.pdf' : '.epub'
```

两处相关问题：
1) `url.pathname` 永不含查询串，正则里的 `\?` 分支是死代码；真正常见的 `.../download?file=book.pdf`、`/get?id=123` 这类 URL 会被误判为 `.epub`，PDF 交给 EPUB 解析器后报错信息完全对不上，建议把 `url.search` 一并参与判断，或在无法判定时回退使用 `entry.format`（目录阶段已经识别过一次格式，属于重复实现，可提取公共函数）。
2) 完全没有校验响应是不是电子书：登录页/错误页/CAPTCHA 返回 200 + `text/html` 时，也会被写成 `.epub` 送进 `importBookFile`，最终抛出难以理解的解析异常。建议对 `content-type` 做白名单（epub/pdf MIME），不在名单内时给出“返回内容不是可导入的电子书”这类明确中文提示。

## 173. [bug] `electron/parsers/docling.ts:109`

```
const timer = setTimeout(() => {
      child.kill()
      stderr += '\n解析超时'
      finish(-1)
    }, timeoutMs)
```

超时分支只发送了默认信号（SIGTERM），没有像 `onAbort` 那样做 SIGKILL 兜底。Docling 之所以会走到超时，往往正是主进程卡死/忽略 SIGTERM 的场景，此时 `finish(-1)` 已经把 Promise 结算，但子进程（以及它 fork 的 worker）会继续在后台占用 CPU/内存甚至显存，且无人再管理它；同时它还可能继续往马上要被 `fsp.rm` 删除的 `tempDir` 里写文件。建议与取消路径保持一致，做 SIGTERM → 延时 SIGKILL 的升级，并把该 kill 定时器在 `finish` 里 clearTimeout 以免句柄泄漏。

## 174. [bug] `electron/parsers/docling.ts:159`

```
const next = detectDocling(dataDir).catch((error: unknown) => ({
    available: false,
    error: error instanceof Error ? error.message : String(error),
  }))
  statusCache.set(key, next)
```

`statusCache` 会把“检测失败”结果也永久缓存：用户首次打开导入框时若尚未安装 Docling（或 Python 探测因 20s 超时/机器休眠而偶发失败），该 Promise 会带着 `available: false` 一直被复用，之后即使装好 docling，`docling:status` 仍返回不可用，除非重启应用。建议只缓存成功结果（或给失败结果加短 TTL），并配合下面那个刷新入口使用。

## 175. [bug] `electron/parsers/document.ts:23`

```
function isHeadingStyle(style: string): boolean {
  return /heading|title|标题|题目/i.test(style)
}
```

`/heading|title|标题|题目/i` 没有词边界，会误命中 Word 内置的 `Subtitle` 样式和中文 `副标题`，以及 `TOCTitle`、`Title Page` 等非章标题样式。被误判后 `parseDocx` 会加上 `## `，而 `splitTextIntoChapters` 的 `HEADING_PATTERN` 对 `#{1,4}\s+.+` 一律视为标题，于是书名页的副标题、题记等会被切成独立“章节”，导致章节数虚高、正文被碎片化（属于导入数据质量问题）。同时建议按 `Heading1`~`Heading6` 的真实层级映射成对应数量的 `#`，而不是一律 `##`，否则 `chaptersFromHtml`/`HEADING_PATTERN` 无法区分卷、章、节。补充：正文里的目录（TOC 域 `w:fldSimple`/`instrText TOC`）会以普通段落形式残留成正文，最好一并跳过。

## 176. [bug] `electron/parsers/document.ts:40`

```
const text = [...raw.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
```

段落文本只抽取 `<w:t>`，段落内的 `<w:tab/>`、`<w:br/>`、`<w:noBreakHyphen/>`、`<w:softHyphen/>` 全部被丢弃。由于同一个段落内的多个 run 是直接 `join('')` 拼接的，原本靠制表符/软换行分隔的内容会被粘成一串（例如诗歌、韵文、带制表位的姓名/表格类文本），属于导入正文的静默篡改，后续改写和概念卡片都会基于错误文本。建议在 matchAll 之前先在段落片段上做替换归一化。

## 177. [bug] `electron/parsers/epub.ts:429`

```
const htmlTargets = spine
    .map((idref) => manifest.get(idref))
    .filter((target): target is string => Boolean(target))
    .slice(0, MAX_CHAPTERS)
```

这里把 spine 引用的 manifest item 一律当正文文档解析，存在两个问题：1) 没有按 manifest 的 `media-type` 过滤，异常的 EPUB 会把图片/字体/`text/css` 条目挂在 spine 上，`decode(bytes)` 得到二进制乱码后再经 `htmlToText`，很容易超过 30 字符阈值而被当成一章写入数据库；2) 没有跳过 `itemref[linear="no"]`（EPUB 规范用它表示非正文内容，如页封面、备注），这些文档也会变成章节。建议在收集 manifest 时记录 media-type，并在此处只保留 `xhtml`/`html` 类型。

## 178. [bug] `electron/parsers/epub.ts:434`

```
const targets = htmlTargets.length > 0 ? htmlTargets : Object.keys(files).filter((name) => /\.x?html?$/i.test(name))
```

回退分支有两个缺陷：1) 没有数量上限，绕过了 `MAX_CHAPTERS`，异常/构造的 EPUB 里若有上千个 html 条目会全部解析（主进程内存与 CPU 风险）；2) `Object.keys(files)` 是 zip 条目顺序，完全丢失阅读顺序，导出的章节会乱序；另外还会把 `META-INF` 下的文档、封面 xhtml 等一并纳入。建议过滤 `META-INF/`，按文件名/OPF 顺序排序，并 `.slice(0, MAX_...)`。

## 179. [bug] `electron/parsers/highlights.ts:42`

```
} else if (char === '\n') {
      row.push(field.replace(/\r$/, ''))
      if (row.some((cell) => cell.trim())) rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
```

`parseCsv` 只把 `\n` 当行分隔符，`\r` 仅通过 `field.replace(/\r$/, '')` 兼容 CRLF。两个后果：1) 经典 Mac / 部老导出工具只使用 `\r` 作为换行时，整份 CSV 会被当成一行，表头只识别到第一个列名，`parseReadwiseCsv` 直接返回 `[]`；2) 双引号字段内部的 `\r`（CRLF 多行备注）会原样保留在 `text`/`note` 里，写入 SQLite 后前端展示会出现 `\r` 控台字符。建议循环里把 `\r` 也视为行尾（`\r\n` 走同一分支），并对字段内残留的 `\r` 做统一换行归一化。

## 180. [bug] `electron/parsers/highlights.ts:142`

```
const parsed = isCsv
    ? parseReadwiseCsv(clean)
    : parseKindle(clean, filename.replace(/\.(?:txt|csv)$/i, ''))
```

格式判定完全由文件名后缀/首行特征决定，且一旦选定解析器就不再回退：
- 用户把 Kindle 的 My Clippings.txt 改名成 `.csv`，或导出工具生成 `.csv` 后缀但内容仍是纯文本剪贴板时，走 `parseReadwiseCsv`，因 `highlightIndex < 0 || titleIndex < 0` 直接返回 `[]`；
- Readwise CSV 表头用了未被别名覆盖的名字（如 "Highlighted text (original)"、"Start Location"），同样静默返回 `[]`。
调用方 `importHighlightsFile` 只看到 `entries.length === 0` 就抛出“没有从文件里读出划线，支持 Readwise CSV 和 Kindle…”，用户会误以为文件为空/格式不支持，实际是解析器选择错误导致的导入失败。建议主解析结果为空时用另一种解析器再试一次，让失败更可诊断。

## 181. [bug] `electron/parsers/highlights.ts:147`

```
const key = `${entry.title}\u0000${entry.author}\u0000${entry.text || entry.note}\u0000${entry.location}`
    if (seen.has(key)) return false
    seen.add(key)
    return Boolean(entry.text || entry.note)
```

去重逻辑直接丢弃后来条目，会把后来条目上不同的元数据一起丢掉：CSV 里同一本书、同一段划线、同一 Location 但备注/标签/链接不同（Readwise 在网页端编辑备注后重新导出、或导出工具按行重复展开 tags）是很常见的场景。本文件自身的测试数据即为此例——第 4 行数据带有唯一备注「重复」，去重后被无声丢弃，属于用户笔记数据丢失。建议在丢弃前把 `note`/`tags`/`url` 合并进已保留的那条，同时 `location` 为空时（导出缺少该列）应把 note 也纳入 key，否则同书同文的短划线会被错误合并。

## 182. [bug] `electron/parsers/pdf-ocr.ts:42`

```
const hits = OCR_AD_TERMS.filter((term) => compact.includes(term)).length
  if (hits >= 3) return true
```

广告页过滤有误伤导致正文丢失的风险：`OCR_AD_TERMS` 里含“课程/学员/培训班/英语培训/外教/点击链接”这类在教材、教辅、通识书正文中极常见的词，只要一页命中 ≥3 个就整页判为噪声并永久丢弃，且丢弃量（`pages.length - usable.length`）不会反馈给用户；极端情况下会把一本正常教材的部分章节静默删掉（数据丢失，且已落盘的 source-ocr.txt 无法还原）。建议提高阈值并叠加页面长度/词密度约束（广告页通常很短），例如长正文页需要命中更多词才判噪声。

## 183. [bug] `electron/parsers/pdf-ocr.ts:73`

```
const end = index + 1 < entries.length ? entries[index + 1]!.page - 1 : pageCount
    if (end < entry.page) continue
```

`if (end < entry.page) continue` 会把整条书签直接丢弃。扫描书常见“父章节与第一个小节排在同一页”（如 `第1章 p.5` + `1.1 p.5`），排序后 `end = 5 - 1 = 4 < 5`，于是父章节整条消失，只留下小节；多层嵌套时同名页的中间层全部丢失，章节结构被静默破坏。建议 end 至少覆盖自己所在页（或对同页条目做合并），只保留“页码越界”这一种跳过条件。

## 184. [bug] `electron/parsers/pdf-ocr.ts:171`

```
pages.push({ page: parsed.page, text: parsed.text })
```

MAX_OCR_PAGES 完全依赖 Swift 侧生效，本侧没有兜底：如果脚本参数解析变更/忽略该参数（或 meta 未输出 `rangePages`），主进程会无上限地把逐页文本累积进 `pages`，最坏情况是几十 MB 级 OCR 文本 + 无限时长，属于成本/资源上限失控。建议在 push 前做本地硬上限并主动 kill + reject。

## 185. [bug] `electron/parsers/pdf-vision.ts:53`

```
const { createCanvas } = imported
```

`@napi-rs/canvas` 是 ESM/CJS 混合包，不同打包配置下具名导出可能拿不到，此时 `createCanvas` 为 `undefined`，后面 `createCanvas(...)` 抛 TypeError 又被循环内的 `catch {}` 静默吞掉，表现为「所有页都渲染失败 → PDF 页面渲染失败」这条极具误导性的错误。另外类型里声明了 `default?: { createCanvas: unknown }` 却从未使用，属于死代码——看起来本意就是做 interop 兜底但没实现。

建议：显式校验并在缺失时抛出可读错误；同时把空 `catch {}` 改为带日志的 catch。

## 186. [bug] `electron/parsers/pdf-vision.ts:257`

```
let rendered = await renderPdfPages(options.sourcePath, imageDir, batch)
        if (rendered.length === 0) {
```

只有当 `renderPdfPages` **完全没渲染出任何页**时才回退到 pdfjs 栅格化。macOS 上 Swift 子进程被超时 kill 或只渲染成功一部分时，本批剩余页面（最多 120 页）明明可以用 canvas 补齐，却直接算作 `renderMissed` 退回文字层，对扫描版 PDF 等于静默丢内容。

建议：回退时只补齐缺失页，例如
`const missing = batch.filter((p) => !rendered.includes(p)); if (missing.length) rendered = [...rendered, ...(await renderPdfPagesWithCanvas(doc, imageDir, missing, options.signal))]`（注意 canvas 分支里会先清空 imageDir，需调整清理策略）。

## 187. [bug] `electron/parsers/pdf-vision.ts:331`

```
if (cachePath && text) fs.writeFileSync(cachePath, text)
```

缓存写入有两个问题：
1. `fs.writeFileSync` 非原子写，进程中途被杀/磁盘写满会留下截断文件，之后读缓存 `cached` 非空即被当作有效结果，**永久返回半截内容且无法自愈**。建议写临时文件后 `fsp.rename`。
2. cacheKey 只包含 model / previous 尾部 / 图片，不包含提示词版本（`pdf-vision-v1` vs `pdf-vision-format-v1`）或 `VISION_PROMPT` 指纹；将来调整提示词后，旧缓存会继续命中，导致行为与代码不一致且难以复现。建议把 `promptVersion` 拼进 hash。

## 188. [bug] `electron/parsers/pdf.ts:94`

```
const canRenderFigures = Boolean(options.imageDir) && process.platform === 'darwin'
    const pageCount = Math.min(doc.numPages, MAX_PDF_PAGES)
```

超过 `MAX_PDF_PAGES` 的页面被静默丢弃：`pages` 只到第 800 页，且 `pageCount` 也被截断传给 `buildOutlineChapters`，结果长文档后半部分章节完全消失，而用户看不到任何提示（只有“完全没有文字层”才抛错）。这类“导入后书变薄了”的静默数据缺失很难排查。建议在截断时给出可见信号：写入一条提示章节/日志，或让 `parsePdf` 返回 `truncatedAt` 供 IPC 层提示用户改用分页导入。

## 189. [bug] `electron/parsers/pdf.ts:237`

```
if (process.platform !== 'darwin' || pages.length === 0 || !fs.existsSync(sourcePath)) return []
```

参数语义冲突导致静默失败：`renderPdfPages` 的 `sourcePath` 必须是真实文件路径（有 `fs.existsSync` 校验），但 `parsePdf` 这里传入的是 `sourceName`——该参数同时被用于 `path.basename(sourceName, ...)` 生成标题。若调用方（如 `main.ts` 或以后新增的 IPC 入口）传的是展示名而非绝对路径，`fs.existsSync` 失败后直接 `return []`，图表功能悄无声息地不可用且无任何日志。建议为 `parsePdf` 增加显式的 `pdfPath` 选项，并在此处对 `sourcePath` 不存在的情况输出一条 warn 日志。

## 190. [bug] `electron/parsers/text-book.ts:69`

```
} else if (nextTitle) {
        body = []
        title = nextTitle
      }
```

当已有 body 的原始长度 <20 时走这个分支，`body = []` 会把这一段正文直接丢弃（且只有 `chapters.length === 0` 时才有兜底恢复）。对诗集、短文、章末短段落或“标题后只有一两句引言”的排版，内容会被无声吞掉。建议：把短内容并入下一章（作为前导段落）或保留为独立短章，至少 `console.warn` 记录被丢弃的字符数与标题，避免用户数据不可逆丢失。

## 191. [bug] `electron/parsers/text-book.ts:129`

```
let splitLevel: number | null = null
  for (const level of [1, 2, 3]) {
```

两处与注释/采集范围不一致：①注释写的是“按出现次数最多的最高标题层级切章”，但实现是“从 h1 起第一个出现 ≥2 次的层级”，并非按次数择优（例如 1 个 h1 + 30 个 h2 + 40 个 h3 时会在 h2 切，符合预期；但 2 个 h1（如书名 + 篇名）+ 30 个 h2 时会错误地在 h1 切，把整本切成两章）；②上面 `headingNodes` 采集了 h4，这里却只遍历 [1,2,3]，以 h4 为章标题的网页/打印版整本会退化成 1 章。建议把候选层级改为 [1,2,3,4]，并按“层级 × 次数”综合评分（如取次数最多且层级最高者），同时修正注释。

## 192. [bug] `electron/parsers/text-book.ts:146`

```
let parent = (item.node as { parent?: unknown }).parent
    while (parent && parent !== root) {
```

`root` 是 Cheerio 包装对象（类数组），而 `node.parent` 是 domhandler 的原始节点，二者永远不相等，这个终止条件实际上从不生效：循环会一路走到 `#__reading-content` 包装层甚至文档根节点，把它们也加进 `containers`。当前逻辑因为遍历从 `root.contents()` 开始而侥幸没有出问题，但属于埋雷（后续若改成从 `$('body')` 或包装层开始遍历就会把整份文档当成一个容器）。建议用 `const rootEl = root.get(0)` 保存真实节点再比较 `parent !== rootEl`。

## 193. [bug] `electron/parsers/url.ts:130`

```
const html = await response.text()
```

编码处理缺陷：`response.text()` 始终按 UTF-8 解码，完全忽略 `Content-Type: charset=…` 与 `<meta charset>`。中文小说站/旧站大量使用 GBK/GB2312/Big5，导入后整本会变成乱码正文（并且后续 `chaptersFromHtml` 的分章标题也一起坏掉），用户看不到任何提示。建议从 header 或 HTML 前若干字节嗅探 charset，用 `new TextDecoder(charset)`（Electron 内置 full-icu 支持 gbk/big5）解码 `arrayBuffer()`，失败时再回落 UTF-8。

## 194. [bug] `electron/parsers/url.ts:131`

```
if (html.length > MAX_BYTES) throw new Error('网页内容超过 8MB，暂不导入。')
```

大小限制语义不一致：`MAX_BYTES` 与错误文案都是「8MB 字节」，但 `html.length` 是 UTF-16 code unit 数量——中文页面 1 个字符占 3 字节，实际允许的最大内存约为 24MB；反之对多字节内容此校验形同放宽。且无论 `content-length` 是否存在，响应体在 `response.text()` 处已全量缓冲，恶意服务器可用缺失 content-length 的分块响应把主进程内存打满。建议改为流式读取（`response.body` 累加字节数，超阈值即 `cancel()`/abort），并把字符数校验换成 `Buffer.byteLength(html, 'utf8')`。

## 195. [bug] `electron/parsers/wechat-reading.ts:17`

```
const EN_CHAPTER = /^(?:chapter|part|section)\s+[\divxlc]/i
```

**EN_CHAPTER 缺少词边界，普通英文句子会被当成章节标题并丢失内容**

字符类 `[\divxlc]` 只要求关键词后的**首个字符**命中，因此 `Part in the beginning…`、`Section c is about…`、`Chapter i of …` 这类正常划线文本会命中 `headingText()`，整行被写入 `location` 后 `continue`，原文内容彻底从结果中消失（无提示的数据丢失）。

建议要求完整的数字/罗马数字 token 并加词边界，必要时限制标题长度：
`/^(?:chapter|part|section)\s+(?:[0-9]+|[ivxlcdm]+)\b/i`

## 196. [bug] `electron/pdf.ts:36`

```
await window.loadFile(file)
    return await window.webContents.printToPDF({
```

`loadFile` 与 `printToPDF` 都没有超时保护。页面里存在无法访问的外部资源、Chromium 排版卡死或 printToPDF 长时间不返回时，这个 Promise 会一直挂起：隐藏 BrowserWindow 不会被销毁（内存/进程泄漏），调用方 `app:save-pdf` 的 IPC handle 也永不 resolve，用户界面表现为“导出 PDF 点了没反应”。建议用 `Promise.race` 加一个可配置的超时（例如 60s）并在超时时主动 reject。

## 197. [bug] `electron/pdf.ts:45`

```
} finally {
    if (!window.isDestroyed()) window.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
```

`finally` 中的清理本身可能抛错并吞掉真正的失败原因：`window.destroy()` 之后 Chromium 渲染进程可能仍短暂持有 `export.html`，`fs.rmSync` 在 Windows/macOS 上偶发 `EBUSY`/`ENOTEMPTY`，此时原始错误（如 printToPDF 失败）会被这个二次异常覆盖，排查时无从下手。清理逻辑应独立 try/catch 并只记录告警，不要影响主错误传播。另外整个函数的 Electron 原生错误（如 `Print to PDF failed`、`ERR_FAILED (-2)`）直接抛给渲染进程，不符合“面向用户的友好错误信息”要求，建议 catch 后包成中文提示。

## 198. [bug] `electron/preload.ts:402`

```
askChapterStream: (chapterId, question, history, mode, onDelta) => {
    const id = streamId()
    const unsubscribe = subscribeStream('tutor:ask-delta', id, onDelta)
    return ipcRenderer
      .invoke('tutor:ask-stream', chapterId, question, history, mode, id)
      .finally(unsubscribe) as Promise<ChatAnswer>
  },
```

流式接口只提供了 `Promise`，没有暴露取消/退订通道：`unsubscribe` 只在 `.finally` 里被调用，即必须等主进程的 `tutor:ask-stream` 落定才会解绑监听。当用户在 AI 长回答过程中切换章节/卸载组件时，`onDelta` 仍会持续被回调到一个已经失效的渲染进程闭包（典型的“向已卸载组件 setState”/脏状态写入问题）；同时若主进程因异常永不 resolve，该 listener 会永久泄漏。建议把 unsubscribe 一并回传（如返回 `{ promise, cancel }`），或在 `subscribeStream` 内部加 `AbortSignal`/超时保护。`evaluateExplanationStream`、`labChatStream` 同样存在此问题。

## 199. [bug] `electron/readwise.ts:154`

```
if (cursor) query.set('pageCursor', cursor)
```

Reader v3 `/api/v3/list/` 的分页游标参数名是 `cursor`（`pageCursor` 是 v2 export 接口的参数）。这里传 `pageCursor` 极可能被服务端忽略，导致每次都重新拉到第一页：`documents` 中出现最多 20×1000 条重复文档（内存浪费 + 20 次无效请求），同时第一页之后的数据全部丢失。请按 Readwise 文档核对参数名，并对游标未推进的情况做保护。

## 200. [bug] `electron/readwise.ts:182`

```
return response.json()
```

`response.json()` 未被纳入错误包装：当 Readwise 返回 200 但 body 不是合法 JSON（网关 HTML 错误页、限流页面等）时，抛出的是原生 `SyntaxError: Unexpected token '<' ...`，`failureMessage` 无法剥去前缀，用户会看到与 Token/网络无关的晦涩报错，难以判断是否可重试。

## 201. [bug] `electron/readwise.ts:228`

```
const key = `${entry.title}\u0000${entry.author}\u0000${entry.text}\u0000${entry.note}`
```

跨来源去重只用 `title+author+text+note`，忽略了 `location`/`url`/`tags`。同一本书中两条内容完全相同但位置不同的划线（例如同一句格言在不同章节出现，或 `text` 为空、note 相同的批注）会被合并，导致用户数据丢失。由于本文件是本地优先的笔记导入链路，建议 key 中带上 `location` 与 `url`，或仅在两个来源之间做交叉去重（v2 与 Reader 各保留自己的条目）。

## 202. [performance] `electron/ai/book-compose.ts:280`

```
if (current.length > 0 && size + source.content.length > BATCH_CHARS) {
```

`splitBatches` 只按“累加超过 BATCH_CHARS 就切批”工作，从不拆分单个 source：若某一章读薄稿本身远超 12_000 字（例如 PDF/微信读书导入的长章节、或读薄稿未生效的原始正文），该章会独占一个批次并把全文一次性塞进 `rewriteBatch` 的 prompt，导致单请求 token 与费用不可控，且 `maxOutputTokens` 与 `maxTarget` 也会跟着线性膨胀。建议在成稿入口对超长 source 做一次保护（按段落/标题切片成多个 batch，或在超过硬上限时给出明确错误提示），而不是让它原样进入模型请求。

## 203. [performance] `electron/ai/classify.ts:153`

```
for (const char of text) {
    const code = char.codePointAt(0) ?? 0
```

`garbledRatio` 分子按 code point 计数、分母却用 `text.length`（UTF-16 长度）：文本含 emoji、CJK 扩展 B 等代理对时比率会被系统性低估，乱码页更可能逃过检测。同时它对整章文本逐字符遍历，配合 `looksLikeTableOfContents` 对全文 `split('\n')` + 逐行正则，全部在 `chapters:classify` IPC handler 里同步执行（该 handler 还会一次性把所有章节正文读进内存），大书会阻塞 Electron 主进程。

建议：分母改用 code point 计数，并对扫描长度设上限（乱码/目录判断只看前 N 千字即可）。

## 204. [performance] `electron/ai/classify.ts:230`

```
for (let offset = 0; offset < chapters.length; offset += BATCH_SIZE) {
```

批次之间是彼此独立的（各自 prompt 与解析），这里串行 `await` 使总耗时线性叠加：120 章 = 10 批，每批最多 1 次重试，每次 `AbortSignal.timeout(60_000)`，最坏情况约 10~20 分钟，且没有一个**整体** deadline / 成本上限。IPC 调用会长时间挂起，渲染层只有 `classifying` 布尔态，用户极易中途重复触发（重复计费）。

建议：小并发（如 p-limit 3~4）+ 总耗时/总 token 预算封顶，并把已完成的批次结果透出（见上一条评论）。

## 205. [performance] `electron/ai/classify.ts:236`

```
excerpt: chapter.text.replace(/\s+/g, ' ').slice(0, EXCERPT_CHARS),
```

这里为了取前 180 字符的摘录，先对**整章全文**执行 `replace(/\s+/g, ' ')`，正则要扫描并重建整段字符串（一章可达数十万字，最多 120 章）。这是纯粹的浪费：多余的空白只影响摘录内容，不影响后面的字符。

建议先切片再做归一化，并留一点余量：

## 206. [performance] `electron/ai/notes.ts:1268`

```
const evidence = matched || findSupportingSentence(point, chapterText)
```

`cardFromValue` 每张卡片都会调用 `bestEvidence`（遍历全章句子 × 引文 bigram，`hay.includes(gram)` 逐字扫描）和 `findSupportingSentence`（全章句子重建 bigram Set），随后 `verifyQuote` 又对整章 `chapterText` 重新跑一遍 `normalizeForMatch`（正则清洗 60k 字符）。在 80 张卡片 × 长章场景下是 O(卡片数 × 句数 × bigram 数) 的重复计算，会明显拖慢主进程。建议：为一次生成本预计算一次归一化正文与句子索引（bigram Set / 位置表），把它作为参数传给这三个函数复用。

## 207. [performance] `electron/ai/relation-candidates.ts:193`

```
for (const text of [...chapterTexts, ...notes]) {
    const normalized = text.replace(/\s+/g, ' ')
    for (const match of normalized.matchAll(/[一-鿿]{2,}/g)) {
```

这段全文二次扫描存在明显性能风险：1) 又对整本书做了一次 `replace(/\s+/g,' ')` 归一化（`consume` 已经归一化过一次，结果被丢弃）；2) 对每个汉字 run 枚举全部 2~5 gram，对每个子串都跑一次 `PLACE_SUFFIX` 正则——1MB 文本约产生 400 万次正则调用，叠加 `isChineseNameLike` 内多个 alternation 正则，全程在 Electron 主进程同步执行，大书导入/生成关系图时会长时间卡住 IPC。建议：归一化结果一次计算后与 `consume` 共用；先判断 `PLACE_SUFFIX_CHARS.has(run[start+len-1])`（用 Set 做 O(1) 尾字符过滤）再走正则；同时 `segmentWords` 可直接复用 `consume` 中已展开的 `parts`，避免第三次全量分词。

## 208. [performance] `electron/ai/replay.ts:62`

```
const text = await response.clone().text()
```

录制路径对流式响应（本项目 `tutor.ts`/`lab.ts` 使用 `streamText`，SSE `text/event-stream`）会先 `clone().text()` 并 `await` 完整读完，**然后才 `return response`**。这意味着 record 模式下流式输出被强制全量缓冲：首字节延迟变成“整段生成完成”，UI 长时间无 delta，且大响应会整段驻留内存。建议：对 `content-type` 为 `text/event-stream` 的响应走逐块落盘（`Readable.toWeb`/`pipeline`）或明确跳过并打日志，不要阻塞真实响应的返回。

## 209. [performance] `electron/ai/session-summary.ts:87`

```
let result = await run(2_400)
  if (result.finishReason === 'length') {
    result = await run(4_000)
```

截断重试路径有三个隐患：① 第二次 `run()` 会把 1.4 万字符的章节正文 + 笔记整包重发，输入 token 成本直接翻倍，而 trace 的 `assertBudget()` 只在单次调用内生效；② `timeoutMs: 120_000` 使本函数最坏墙钟时间达 240s，渲染端对话框只能一直转圈；③ 重试前未检查 `args.signal?.aborted`，用户点“重新生成/取消”（ipc.ts 的 `activeSummary?.abort()`）后，若第一次调用恰好已拿到响应才落地，仍会再发起一次付费请求。建议重试前先判取消，并考虑直接把第一次结果作为兜底返回（附“可能被截断”提示），而不是静默翻倍开销。

## 210. [performance] `electron/ai/trace.ts:162`

```
fs.mkdirSync(traceDir, { recursive: true })
    fs.appendFileSync(
      traceFile(),
```

`traceAiStep()` 位于每一次 AI 调用的收尾路径上，这里每次都做 `mkdirSync` + `appendFileSync` 两次同步文件系统调用，会阻塞 Electron 主进程事件循环（读薄/成稿一次触发几十次调用时更明显）。目录只需在 `initAiTrace()` 里创建一次并用标志位记录；写入建议改成 `fs.promises.appendFile`（或攒批后异步落盘），失败仍然静默即可。

## 211. [performance] `electron/ai/translate.ts:265`

```
try {
          const [single] = await translateTexts(model, args, [text])
          translated.push(single ?? text)
        } catch {
          translated.push(text)
        }
```

**逐段兜底缺少熔断，认证/配额类错误会造成请求量放大**

`translateTexts` 内部已有 2 次尝试，且 `tracedGenerateText` 传的是 `maxRetries: 1`（AI SDK 语义为「失败后再重试 1 次」），即单段最多 4 次请求。一旦是 401/403/额度耗尽/模型名错误这类**不可重试**的失败，整批（最多 24 块）会退化成 24×4 次请求，后续每一批还会继续这样放大，成本与耗时都可能失控（一本小说轻松上万次调用）。

建议：识别不可重试错误（HTTP 状态码 / `AbortError` / 配额关键字）时直接向上抛出，中断整章翻译；或加一个连续失败阈值熔断（如兜底中失败 3 段即放弃本章）。

## 212. [performance] `electron/ai/tutor.ts:241`

```
`更早对话摘要：${older
        .map((turn) => `${turn.role === 'user' ? '读者' : '助手'}：${turn.content.replace(/\s+/g, ' ').slice(0, 90)}`)
        .join(' | ')}`,
```

「更早对话摘要」没有总长度上限：虽然每条截到 90 字符，但条目数随历史线性增长（50 条更早消息 ≈ 4700 字符，100 条 ≈ 9500 字符），与本函数注释声称的「避免上下文随对话线性增长」相矛盾，长对话下 prompt token 仍会持续膨胀。建议对拼好的摘要整体再做一次截断（例如 `.slice(0, 1_200)`），或只保留最近 N 条更早消息。另外注释写的是「最近 4 轮」，实现是 `slice(-4)` 即 4 条消息（约 2 轮），注释与代码不一致，建议改为「最近 4 条消息」。

## 213. [performance] `electron/ai/usage.ts:99`

```
let text = ''
    try {
      text = fs.readFileSync(path.join(dir, name), 'utf8')
    } catch {
      continue
    }
```

主进程同步 I/O 阻塞风险：`readAiUsage` 用 `readdirSync` + `readFileSync` 把窗口期内所有 `.jsonl` 全文读进内存再 `split('\n')`，而该函数同时被 IPC handler `ai:usage`（electron/ipc/extras.ts:40）和预算护栏 `currentMonthCost`（electron/ai/trace.ts:25，每个模型调用前触发，仅 10s 缓存）调用。随着 31~365 天 trace 累积，解析行数可能是几十万行，会长时间阻塞 Electron 主进程事件循环，导致窗口卡顿、其他 IPC 请求排队；同时没有任何文件大小/行数上限，单个异常膨胀的日志文件会造成内存峰值。建议：1) 提供异步版本（`fs.promises.readFile` 或 `readline` + 流式逐行解析）供 IPC 调用；2) 预算路径只读当天（或近 2 天）文件并按文件 mtime 做增量缓存；3) 对单文件大小设上限并在超限时截断统计并记录告警。

## 214. [performance] `electron/ai/vision-model.ts:86`

```
for (const provider of order) {
    const candidates = VISION_CANDIDATES[provider] ?? []
```

这里对所有已配置服务商串行 `await listProviderModels`，而 `listProviderModels` 内部使用 `AbortSignal.timeout(15_000)`。当用户配置了多家服务商（尤其是 ollama / lmstudio 这类本地服务经常没启动，会走完整超时）且前面几家都匹配不到候选模型时，本函数最坏要阻塞 11 × 15s ≈ 165s 才抛出「没有找到可用的视觉模型」，而它又在 `chapters:understand-image` 的 IPC 调用链上，界面会长时间无反馈。另外每次理解图片都会重新拉一遍所有服务商的模型列表，没有任何缓存。

建议：这些 `listProviderModels` 调用彼此独立，可用 `Promise.allSettled`/`Promise.all` 并发发起后再按 `order` 优先级挑选；并对 (provider, baseUrl) 的模型列表做短 TTL 缓存（失败结果也可短暂缓存），同时给整体解析加一个更小的总超时。

## 215. [performance] `electron/backup.ts:21`

```
const MAX_BACKUP_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
```

注释声明此上限是为了“防止异常压缩包把主进程内存打满”，但 2GB 实际上达不到该目的：`unzipSync` 会把所有通过 filter 的成员**同时**解压进内存，再加上前面 `fs.readFileSync` 读入的 512MB 压缩包缓冲，主进程（Electron main）在逼近 2GB 前就会 OOM 崩溃。`restoreBackup` / `exportSelfContainedBackup` 还额外持有解包数据与 `zipSync` 输出。

建议：把总量上限调到主进程可安全承载的量级（如几百 MB），或改用流式解压（逐条目落盘到 staging），并让上限与注释保持一致。

## 216. [performance] `electron/backup.ts:119`

```
const hash = hashFile(fullPath)
      const size = fs.statSync(fullPath).size
```

`createBackup` 全程同步执行：对 `books/` 下每个文件先整份读一遍做 sha256，再 `statSync` 取 size，随后 `zipSync(level: 6)`。库较大时（数百本、几 GB）会把 Electron 主进程阻塞数十秒到分钟级，窗口与所有 IPC 都卡住；同时 hash 与 stat 分两次读取，文件在两次之间被改写会让 manifest 里的 size 与 hash 不一致，恢复时必然校验失败。

建议：`size` 复用同一次 `statSync` 结果（或先 stat 再按 stat 大小读取），并把整段重 IO 放到 `worker_threads` / 分批异步执行；另外这里的临时名 `${blob}.tmp` 与 `restoreBackup` 中的 `${blob}.${process.pid}.tmp` 不一致，建议统一带 pid 避免多实例互相覆盖。

## 217. [performance] `electron/book-language.ts:26`

```
const sample = text.slice(0, SAMPLE_PER_CHAPTER)
  return {
    cjk: (sample.match(/[\u3400-\u9fff]/g) ?? []).length,
    kana: (sample.match(/[\u3040-\u30ff]/g) ?? []).length,
    hangul: (sample.match(/[\uac00-\ud7af]/g) ?? []).length,
    cyrillic: (sample.match(/[\u0400-\u04ff]/g) ?? []).length,
    latin: (sample.match(/[A-Za-z]/g) ?? []).length,
  }
```

性能问题：这里对每章样本做了 5 次全局 `match`，每次都会分配一个最多 30_000 个元素的字符串数组（一章约 15 万次临时对象分配），再叠加 `slice` 的字符串拷贝。调用方 `getBookTranslationInfo` 会把整本书所有章节的正文一次性传进来，并且这个函数运行在 Electron 主进程的 IPC 调用链上（同步执行），一本几百上千章的书会明显阻塞事件循环、让整个应用界面卡死。建议改成单次遍历（`for...of` 按码点遍历 + `codePointAt` 区间判断）直接累加计数，避免中间数组；同时可对章节数做上限采样（例如每隔 N 章取一章），保证耗时可控。

## 218. [performance] `electron/db-books.ts:228`

```
if (!getBookSummary(sourceId)) continue
      const chapters = conn
        .prepare('SELECT id FROM chapters WHERE book_id = ? ORDER BY idx')
        .all(sourceId) as unknown as Array<{ id: string }>
```

性能问题：循环内每次都 `prepare`，SQLite 需要反复编译同一条 SQL；更关键的是 `getBookSummary(sourceId)` 会在事务里重复执行整段聚合 CTE（全表扫描 chapters + notes），每本源书一次。合并多本大书时开销显著放大。建议：UPDATE 语句提到循环外复用；存在性检查改用 `SELECT 1 FROM books WHERE id = ?`。

## 219. [performance] `electron/db-books.ts:1061`

```
targetId = created.find((chapter) => normalize(chapter.text).includes(needle))?.id ?? null
```

性能隐患：这段匹配逻辑对每条笔记都会遍历所有新章节并重新执行 `normalize(chapter.text)`（对整个章节正文做 toLowerCase + 两轮正则替换）。复杂度约为 O(笔记数 × 章节数 × 章节长度)，而且运行在 Electron 主进程的同步调用里，大书 + 上百条笔记时会长时间阻塞 IPC/UI。建议在插入章节时一次性算好 `normalizedText` 缓存到 `created` 元素上，并把 UPDATE 语句提到循环外复用。

## 220. [performance] `electron/db-health.ts:3`

```
const corruptRowCounts = new Map<string, number>()
```

**无界增长风险 + 键来源未受约束**

目前调用方（`db-notes.ts` 的 `note.tags` / `note.embedding` / `note.fields` / `note.divergences`）传入的都是字面量，键集合是安全的；但这里没有任何类型或运行时约束来保证这一点。一旦后续有人传入含 noteId / bookId / URL / 文件路径的 scope（这类“把标识拼进诊断标签”的写法非常常见），会产生连锁问题：

- Map 键无上限增长，长跑的主进程内存持续膨胀且永不回收；
- `getDataHealth()` 每次调用都要 O(n) 重新 `reduce` + `Object.fromEntries`，而它被诊断包采集时全量键值都会写进 JSON，诊断文件可能异常膨胀。

建议：用联合类型/常量枚举限定 scope 取值（`type CorruptScope = 'note.tags' | 'note.embedding' | ...`），并对 distinct key 数量设上限，超出后归并到 `'other'`。另外若 scope 未来可能来源于数据库内容，`Object.fromEntries` 生成的对象会出现 `__proto__` 一类的自有键，下游 `JSON.parse` 后再展开存在隐患，键名应做白名单清洗。

## 221. [performance] `electron/db-merge.ts:97`

```
const chapterRows = source.prepare('SELECT * FROM chapters ORDER BY book_id, idx').all() as unknown as Array<
        Record<string, unknown>
      >
```

`SELECT * FROM chapters` 会把 text / html / formatted_html / translated_text / translated_html 等大字段整表一次性物化成 JS 数组（notes、bookmarks、pdf_annotations 同样如此），而整个合并是同步跑在 Electron 主进程里的。大一点的书库（几千章 × 每章上百 KB）轻易就是几百 MB 常驻内存 + 长时间阻塞主进程事件循环，表现为整个应用卡死无响应。建议只 SELECT 需要的列（chapterCols 已经算好了交集，没必要 `SELECT *`），并按 book_id 或 LIMIT/OFFSET 游标分批读取、分批提交，或把合并放到 worker/分片异步执行。

## 222. [performance] `electron/db.ts:481`

```
conn.exec("UPDATE lab_artifact_versions SET kind = tool WHERE kind IS NULL OR kind = ''")
```

这段迁移逻辑先把 `kind` 统一写成 `tool`，再逐行判断是否在 `validKinds` 中并用 `contentKindForTool(tool)` 逐行 UPDATE。由于历史 tool 名（如 `chapter-notes`）几乎都不在 `validKinds` 白名单里，实际效果是每一行都被写两次，且在启动路径的事务里对整张表做 N 次 prepare/run，库大时会明显拖慢冷启动。另外 `validKinds` 这份白名单是与 `contentKindForTool` / 共享类型重复硬编码的业务枚举，容易漂移。建议改为一次 `UPDATE ... SET kind = ?` 的条件映射（或按 tool 去重后每种 tool 一条 UPDATE），并把合法 kind 列表抽到 shared 常量。

## 223. [performance] `electron/diagnostics.ts:57`

```
const buffer = fs.readFileSync(file)
      const slice = buffer.length > MAX_TRACE_BYTES - used ? buffer.subarray(buffer.length - (MAX_TRACE_BYTES - used)) : buffer
```

这里为了只保留尾部最多 `MAX_TRACE_BYTES - used` 字节，却用 `readFileSync` 把整个 trace 文件一次性读进内存。按天追加的 JSONL 在重度使用日可能达到几十 MB，主进程会瞬时分配同样量级的 Buffer（且紧接着 `new Uint8Array(slice)` 再复制一份），造成明显内存峰值与卡顿。建议先 `statSync` 取大小，再用 `openSync`/`readSync`（position = size - want）只读取尾部。另外尾部切片会让 zip 里第一行是残缺 JSON，建议在文件头加一行说明或按整行边界裁剪。

## 224. [performance] `electron/image-understanding.ts:51`

```
const parts = dataUrlParts(args.image)
  if (!parts) throw new Error('这张图片不是可发送的本地图片。')
```

**缺少图片体积上限校验，AI 成本/失败处理不完整**

这里只校验了 data URL 的格式，没有校验 base64 解码后的字节数：几 MB 的原图会被整段送进 prompt（`tracedGenerateText`），既可能超过服务商图片上限、返回难以归类的错误，也直接放大单次调用的 token/带宽成本，与项目“AI provider 成本限制”的要求不符。同时第 145 行还把这个巨大的 `src` 字符串与文档内每个 `<img>` 做全串相等比较，`src` 越长代价越高。

建议：抽出显式常量（如 `MAX_IMAGE_UNDERSTANDING_BYTES`），超限时抛出面向用户的友好提示；并把定位键改为 `imageKey(src)` 哈希比较，避免超长 base64 参与匹配。

## 225. [performance] `electron/import.ts:87`

```
const buffer = await fs.readFile(sourcePath)
  const textDocument = TEXT_DOCUMENT_EXTENSIONS.has(extension)
```

**`fs.readFile` 把整本书读进内存后又整份写回，大 PDF/EPUB 会明显放大内存与 IO 开销**

对 `.epub`/`.pdf`/`.mobi`/`.azw3`，`storedBytes` 就是刚读出来的完整 `buffer`，等于「读一遍进内存 + 再写一遍」；对几百 MB 的扫描版 PDF，主进程内存峰值会翻倍（解析器内部还会再持有副本）。此外 `options.deepPdf` 分支里 `readPdfOutlineFile(sourcePath)` 又把同一个文件读了一遍。

建议：二进制格式用 `await fs.copyFile(sourcePath, storedPath)` 让 OS 完成拷贝，仅在需要解析时按需读取；或让解析器接受路径而非 buffer，避免重复 IO。

## 226. [performance] `electron/import.ts:325`

```
createNote({
        bookId,
        chapterId,
        kind: 'highlight',
```

**批量写入未包裹事务：大文件划线导入既慢又只保证半程原子性**

`createNote` 每次都是「1 次 INSERT + `getNote` 再 1 次 SELECT」的独立语句（见 `electron/db-notes.ts:917`）。Kindle `My Clippings.txt` / Readwise 导出常有上千条，逐条调用会产生数千次独立写事务，导入明显变慢；更关键的是中途抛错时，前面已写入的 notes 与已创建的 book 处于不一致状态（依赖上层 `deleteBookRow` 补救，合并分支甚至没有补救）。

建议：把整个分组的笔记插入放进一个事务（`BEGIN IMMEDIATE` / `COMMIT`），或提供 `createNotes(entries: NoteDraft[])` 批量 API，一次预编译语句 + 循环 `run`。

## 227. [performance] `electron/ipc.ts:1564`

```
const mergedText = ids
      .flatMap((id) => getChapters(id).map((chapter) => `# ${chapter.title}\n\n${getChapter(chapter.id).text}`))
      .join('\n\n')
```

合并最多 100 本书（`mergeBooksArgs` 上限），这里对每本书的每章再发一次 `getChapter(chapter.id)` 取全文（N+1 查询），并把整本正文拼接成单个字符串后一次性 `fs.writeFile`，大书库下容易出现明显内存峰值与卡顿（同步阻塞主进程 IPC）。建议改为分批流式写入（`fs.open` + 逐章 `appendFile`，写完关闭），并用批量查询接口一次取回正文。

## 228. [performance] `electron/ipc.ts:2150`

```
const chapters = input.chapterId
      ? [getChapter(input.chapterId)]
      : getChapters(input.bookId)
          .filter((chapter) => !chapter.hidden)
          .map((chapter) => getChapter(chapter.id))
```

整书覆盖度检查会把该书所有未隐藏章节的正文全部读入内存（`getChapters(...).map(chapter => getChapter(chapter.id))` 逐章查询，N+1），再一次性提交给 `auditXhsCoverage`。对于上千章的书，这既是一次内存峰值，也是一次超大 token 消耗；而且该调用没有传 `signal`，用户无法取消，只能等它跑完。建议：1) 复用批量查询接口一次性取正文；2) 设定章节数/字符上限并分页多次调用；3) 通过 `beginLabSignal(event.sender)` 或独立 controller 传入可取消的 signal。

## 229. [performance] `electron/ipc.ts:2715`

```
ipcMain.handle('backup:export-library', async (): Promise<SaveFileResult> => {
    const info = createBackup(dataDir, 'manual', '整库导出')
```

**用户取消导出仍会留下一次完整的手动备份。**

这里在弹出保存对话框**之前**就调用了同步的 `createBackup(dataDir, 'manual', '整库导出')`，但下面 `result.canceled` 时直接 `return { saved: false }`，不会删除刚生成的备份。

结合 `electron/backup.ts` 的实现，问题有两层：
1. `pruneAutoBackups()` 只清理 `kind === 'auto'` 的备份，`manual` 类型永远不会被自动回收，所以用户每次“打开对话框又取消”都会永久累积一份整库快照（含书文件 blob 扫描），磁盘占用不可控；
2. `createBackup` 为同步 IO（复制数据库、扫描书文件、`zipSync`），在主进程执行时会阻塞窗口，取消一次导出反而付出了完整备份的代价。

建议先弹框拿到目标路径再创建备份（`exportSelfContainedBackup` 也需要 destination），或者在取消分支里 `deleteBackup(dataDir, info.id)` 回滚。

## 230. [performance] `electron/logger.ts:35`

```
fs.mkdirSync(dir, { recursive: true })
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (stat && stat.size > MAX_FILE_BYTES) {
```

每条日志都要做 `mkdirSync` + `statSync` + `appendFileSync` 三次同步系统调用，且全部发生在 Electron 主进程事件循环上——主进程同时还承担 SQLite 写入、章节改写和 AI 请求调度，导入/生成时日志高频触发（每条 info/warn 一次）会直接放大 UI 卡顿。`mkdirSync` 在 `initLogger` 已经建好目录，这里完全可以省掉；size 也可以在模块内累加（append 的字节数）来避免每写一次就 `statSync`；`appendFileSync` 本身也应考虑改为缓冲 + `fs.appendFile`/`createWriteStream`。

## 231. [performance] `electron/main.ts:461`

```
for (const relative of pruneBookTrash()) {
        const root = path.resolve(dataDir, 'trash', 'books')
        const target = path.resolve(dataDir, relative)
        if (target.startsWith(`${root}${path.sep}`)) {
          fs.rmSync(target, { recursive: true, force: true })
        }
      }
```

**主进程里的递归同步删除会阻塞 UI，且路径不合法时静默跳过**

两个问题：
1. `fs.rmSync(target, { recursive: true, force: true })` 在 Electron 主进程（与所有窗口的 IPC/事件循环同线程）执行，回收站里可能是整本 PDF/图片资源目录，删除耗时可达秒级，会表现为启动 10 秒后一次明显的界面卡顿。建议换成 `fs.promises.rm(..., { force: true })` 顺序 `await`，或放进循环内 `void` 异步执行。
2. `if (target.startsWith(...))` 没有 `else` 分支，路径越界（比如数据库里残留了旧的相对路径）时条目会被 `pruneBookTrash()` 认领但实际没删，且无任何日志，后续排查很难定位“为什么回收站清不掉”。建议补一条 `logWarn('startup', '跳过非法回收站路径', { relative })`。

## 232. [performance] `electron/note-export.ts:99`

```
fs.writeFileSync(path.join(root, file), noteMarkdown(note, authors.get(note.bookId) ?? ''), 'utf8')
    files.push({ file, title: note.title })
```

**主进程同步循环写文件:长时间阻塞 + 失败后残留半截导出目录**

这里在 Electron 主进程里用同步 SQLite 查询 + 逐条 `fs.writeFileSync` 循环导出全部笔记。笔记量大时(全库导出可能上千条)会长时间阻塞主进程事件循环,期间所有窗口渲染、IPC 调用与其它 handler 全部卡死。同时循环内没有任何 try/catch:一旦遇到 `EACCES`/`ENOSPC`/文件名含 NUL 字符等情况抛错,异常直接冒泡给 IPC(渲染层只会收到一个 rejected promise),而已写入 `root` 目录的部分文件被留在磁盘上,既不完整也无从得知导出了几条。

建议:①改用 `fs.promises` + 分批 `await`(或每 N 条让出事件循环),避免主进程卡死;②整体 try/catch,失败时清理已创建的目录或至少在返回值/错误信息里带上"已导出 X 条";③`sanitizeFileName` 里补充剔除 `\u0000-\u001f` 控制字符,避免非法文件名导致写入抛错。

## 233. [performance] `electron/parsers/docling.ts:93`

```
child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      stdout += text
      if (!onLine) return
      lineBuffer += text
```

`stdout` 与 `lineBuffer` 无上限累积：一次深度解析最长 30 分钟，大 PDF 时 docling/torch 会往 stdout 打大量日志，Electron 主进程可能被撑出几百 MB 内存；另外若输出行缺少结尾换行，`lineBuffer` 会一直增长且最后一行永远不会被 `onLine` 消费（进度事件丢失）。建议对 stdout 做上限截断（例如只保留尾部若干 KB）并限制单行长度。

## 234. [performance] `electron/parsers/document.ts:13`

```
function decodeXml(value: string): string {
  const $ = cheerio.load(`<root>${value}</root>`, { xmlMode: true })
  return $('root').text()
}
```

`decodeXml` 每调用一次就要完整实例化并运行一遍 cheerio 解析器。而 `parseDocx` 对**每个 `<w:t>` run** 都会调用它（一本 500 页的书通常有几万甚至十几万个 run），`coreField` 也会各调一次。这些函数在 Electron 主进程里被 `import.ts` 同步调用，因此整个解析过程会长时间阻塞主进程事件循环，表现为窗口卡顿/无响应，同时产生大量临时 DOM 对象给 GC 压力。XML 文本节点的转义集合是封闭且极小的（&amp; &lt; &gt; &quot; &apos; 以及数字实体），完全可以用一次正则替换完成解码，无需用 HTML 解析器。另外 `coreField` 每次调用都重新编译 RegExp，建议提到模块级常量。

## 235. [performance] `electron/parsers/epub.ts:16`

```
const MAX_CHAPTERS = 600
```

常量名 `MAX_CHAPTERS` 与实际语义不符：它限制的是 spine 文档（HTML 文件）数量，而单个文档在 `buildDrafts` 里可能拆出多章，`chapters` 数组本身没有任何上限。对一本异常/超大 EPUB，章节数与总文本量可以无界增长，最终一次性写进 SQLite（`insertBook`），存在内存打满与写库失败/超大事务的风险。建议重命名为 `MAX_DOCUMENTS` 并另设 `MAX_CHAPTERS` 上限，超限给出明确提示。

## 236. [performance] `electron/parsers/epub.ts:340`

```
files = unzipSync(new Uint8Array(buffer), {
```

`unzipSync` 会一次性把整个压缩包（上限 320MB 解压后体积）在 Electron 主进程同步解出来，后面还有逐文档的 `cheerio.load` + 多轮 DOM 重写 + base64 内联图片，全部是同步 CPU/内存操作。导入大文件期间主进程事件循环被完全阻塞，所有 IPC、窗口事件、超时看门狗都会卡住（macOS 上表现为应用无响应）。建议放到 `worker_threads` / `utilityProcess` 中执行，并通过进度事件回传。

## 237. [performance] `electron/parsers/pdf-cover.ts:48`

```
const buffer = await fs.readFile(target)
    if (buffer.length === 0 || buffer.length > MAX_COVER_BYTES) return null
```

先把整个文件读进内存再判断大小，等于 `MAX_COVER_BYTES` 只是「事后校验」：如果 swift 脚本异常产出了超大文件（或临时路径被指向大文件），这里会无上限地占用主进程内存。建议先 `fs.stat(target)` 判断 `isFile()` 与 `size`，再 `readFile`。另外上方 `fs.access(sourcePath)` 也没确认是普通文件，目录同样能通过，可一并在此处用 stat 校验。

## 238. [performance] `electron/parsers/pdf-ocr.ts:182`

```
if (aborted) reject(new Error('OCR 已取消'))
        else if (code === 0) resolve()
        else reject(new Error(`OCR 进程退出（${code}）：${stderr.trim().slice(0, 200) || '未知错误'}`))
```

超时被 SIGKILL 后走的是这里：`code === null`，用户看到的是“OCR 进程退出（null）：未知错误”，完全无法区分“30 分钟超时”和脚本真实崩溃，也就得不到“请缩小页码范围重试”的可行动指引。建议加一个 `let timedOut = false`（在 `setTimeout` 回调里置 true）并单独分支给出中文超时提示。

## 239. [performance] `electron/parsers/pdf-vision.ts:250`

```
if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true })
```

在 Electron **主进程**里使用了同步文件 IO：`fs.mkdtempSync`（此处 `await` 一个同步返回值也是多余写法）、`fs.mkdirSync`，以及下面每页一次的 `fs.readFileSync` / `fs.writeFileSync`。整本导入时这些同步调用会反复阻塞事件循环，期间 IPC、窗口事件与其它任务的 abort 都会被卡住。

另外 `vision-pdf-cache` 只写不删，也没有容量/TTL 上限：每页一个 `.md`，会随导入量无限增长，并把用户书籍内容长期驻留在磁盘上。建议全部改用 `fsp.*`，并加一个上限（LRU 或按时间清理）。

## 240. [performance] `electron/parsers/pdf.ts:99`

```
if (canRenderFigures && page.getOperatorList) {
        const ops = await page.getOperatorList().catch(() => null)
```

`getOperatorList()` 会为每一页解析并缓存完整操作流，仅为统计 `constructPath`/图片绘制指令数量而整本调用（最多 800 页），内存与耗时开销远大于收益，且与 `getTextContent()` 串行 await 叠加会显著拉长导入时间。建议加一层廉价预筛（例如先用文本长度/页面尺寸判断，或仅对 `doc.numPages` 的前 N 页与含图片线索的页面取操作流），并在用完后释放页面引用。

## 241. [performance] `electron/parsers/wechat-reading.ts:31`

```
export function stripHtmlToText(html: string): string {
  return html
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
```

**十余次全量正则扫描 + 调用方无文件大小上限，超大导出会卡死 Electron 主进程**

`stripHtmlToText` 对整篇文档串行执行了 18 次全量 `replace`（其中含多轮 `[\s\S]*?` 回溯扫描），每次都会重新分配一个完整字符串。调用侧 `electron/ipc.ts` 的 `books:import-wechat-highlights` 直接 `fs.readFile(..., 'utf8')` 整个文件后同步调用本函数，且没有体积校验；几十 MB 的 HTML 导出（含内联样式/图片 base64 很常见）会在主进程里同步跑数十秒，造成窗口无响应，且多次字符串复制带来内存峰值。

建议：
- 合并为单遍扫描（一个匹配标签/注释/实体的大正则 + 回调输出），减少中间字符串；
- 在本函数入口对 `html.length` 设上限（超限抛带用户提示的错误，或在解析前剥离 base64 `src="data:..."` 属性）；
- 将大体量解析放到 worker/utilityProcess 执行。

## 242. [performance] `electron/pdf.ts:22`

```
fs.writeFileSync(file, html, 'utf8')
```

在主进程里用同步 IO 处理可能很大的 HTML（`buildBookBlogHtml` 内联了样式/图片资源，体积可达数 MB），`mkdtempSync`/`writeFileSync`/`rmSync(recursive)` 会阻塞 Electron 主进程事件循环，期间所有 IPC 调用、窗口菜单与渲染进程通信都会卡顿。这里已经在 async 函数中，应改用 `fs.promises` 异步版本。

## 243. [test] `electron/e2e-real.ts:210`

```
if (!second.report.cached) throw new Error('第二次生成没有命中内容哈希缓存。')
```

这条断言大概率不可达，且缓存未命中时会造成真实模型双倍花费：`writeNotesCache` 内部 `catch {}` 会静默吞掉写盘失败，一旦缓存没落盘，第二次调用不会命中缓存而是重新完整跑一遍 standard 档生成——它消耗真实 token（与「成本最低」的函数注释相悖），并几乎必然被 30_000ms 的 `AbortSignal.timeout` 打断，抛出的是底层 AbortError，而不是这里给的可读文案。建议在第二次调用前先断言缓存文件确实存在（例如按 `notesCacheKey(first)` 检查文件），并把第二次调用包在 try/catch 中转成明确错误，同时保留一个更大的超时用于诊断。

## 244. [other] `electron/ai/vision-model.ts:93`

```
const listed = await listProviderModels({ provider, baseUrl, apiKey })
    if (listed.models.length === 0) continue
```

`listProviderModels` 不抛异常而是返回 `error` 字段，这里只判断 `models.length === 0` 就静默 `continue`，把「Key 无效 / 网络不通 / 服务返回空列表」与「该服务商确实没有视觉模型」混为一谈。同理上面 `if (!baseUrl) continue` 也是静默跳过。最终用户只会看到一句笼统的提示，出问题时无法定位是哪一个服务商坏了（例如百炼 Key 填错却提示“没有可用视觉模型”）。

建议：收集各 provider 的 `listed.error`，用 `console.warn`/日志记录（注意不要打印 apiKey 明文），必要时把首个非空错误附到抛出的 Error 文案里。

## 245. [other] `electron/parsers/mobi.ts:91`

```
const data = await fs.readFile(filePath)
      if (data.length === 0 || data.length > MAX_INLINE_IMAGE_BYTES || budget.used + data.length > MAX_INLINE_IMAGE_TOTAL) {
```

这里先 `fs.readFile` 把整个资源读进内存，再判断是否超过 `MAX_INLINE_IMAGE_BYTES`(2MB)。MOBI 里的图片资源长度由文件本身决定（不可信输入），构造一个几百 MB 的假图片记录就会造成内存尖峰；且 `budget` 的上限判断也是“先读后判”。建议先 `fs.stat` 校验 size，再用 `fs.open`/`createReadStream` 限量读取。

## 246. [other] `electron/parsers/mobi.ts:102`

```
$('img').slice(MAX_INLINE_IMAGES).remove()
```

`$('img').slice(MAX_INLINE_IMAGES).remove()` 依赖“文档里 img 的数量和顺序没有变化”，但上面的循环会对前 30 个节点调用 `node.remove()`（外链、非法路径、超限、读取失败都会删掉）。删除 k 个节点后重新查询，原来索引 ≥30 的图片会整体前移 k 位，`slice(MAX_INLINE_IMAGES)` 就会漏掉最靠前的 k 张。这些漏网图片的 src 仍是 `images/xxx.jpg` 这类相对路径，而 `resourceDir` 在 `parseWith` 的 finally 里会被 `fs.rm` 删除，最终被 `sanitizeChapterHtml` 原样保留进 SQLite，渲染时就是坏图（同时把压缩包内部路径写进了用户数据）。建议在循环前把“超出限额的那部分”先固定成集合再删除。

## 247. [other] `electron/parsers/mobi.ts:158`

```
const spine = book.getSpine()
    for (const entry of spine) {
      let loaded: { html: string } | undefined
```

MOBI/KF8 的 spine 允许同一条记录被多次引用（书头重定向、分卷重复引用等），这里按 spine 顺序逐条 `loadChapter`，没有按 `entry.id` 去重，会把同一章重复写进数据库，导致目录、进度与笔记定位（chapterId）出现重复章节。建议加一个 `seen` 集合跳过重复 id。

## 248. [other] `electron/parsers/mobi.ts:201`

```
} finally {
    book?.destroy()
    await fs.rm(resourceDir, { recursive: true, force: true }).catch(() => undefined)
  }
```

`finally` 里 `book?.destroy()` 没有兜底：`@lingo-reader/mobi-parser` 的 destroy 内部可能抛错（底层缓冲区已释放、KF8 记录异常等），一旦抛出后面的 `fs.rm` 就不会执行，`os.tmpdir()` 下的 `reading-notes-mobi-*` 目录会持续残留（里面是整本书解出的图片）。应把 destroy 包进 try/catch，确保清理一定执行。

## 249. [other] `electron/parsers/pdf-chapters.ts:49`

```
if (includeFrontMatter && entries[0]!.page > 1) {
    const front = pages.filter((page) => page.page < entries[0]!.page)
    const frontText = front.map((page) => page.text).join('\n').replace(/\s+/g, '')
    if (frontText.length >= minChars) starts.push({ page: 1, title: '前言' })
  }
```

用魔法字符串 `'前言'` 同时充当“合成章节”的标记和展示标题，判定条件也不可靠：
1. 若原书书签本身就有一项标题为“前言”且恰好位于 index 0（`includeFrontMatter` 为 false 时同样会命中），会被错误地追加“（第 1–N 页）”后缀；
2. 若真实书签标题是“序言/导言”，这里仍固定写成“前言”，与书名不符；
3. 文案硬编码在逻辑层，无法国际化。
建议给 `starts` 增加显式标记字段（如 `synthetic: true`），标题文案抽成常量/参数。

## 250. [other] `electron/parsers/pdf-chapters.ts:61`

```
const text = pages
      .filter((page) => page.page >= start.page && page.page <= end)
      .map((page) => `[第 ${page.page} 页]\n${page.text}`)
      .join('\n\n')
      .trim()
```

每个章节都对整个 `pages` 数组做一次 `filter`，复杂度是 O(章节数 × 页数)。PDF 书签动辄数百条、页数也常在数百到 `MAX_PDF_PAGES` 上限，导入大 PDF 时会退化成几十万次的线性扫描（且 `pdf-vision.ts` 里还会连续调用两次 `buildOutlineChapters`）。`pages` 本身按页码递增，建议先建 `Map<page, text>` 或按页码排序后用双指针/前缀拼接定位区间，避免重复全表扫描。

## 251. [other] `electron/parsers/pdf-chapters.ts:66`

```
if (text.replace(/\s/g, '').length < minChars) continue
    const title =
```

当某一章正文长度不足 `minChars` 时直接 `continue`，但该页范围不会被并入相邻章节 —— 这些页面的文本将从整本书里彻底消失（用户看不到、也不会进入后续 AI 改写/索引）。在本地优先的阅读器里这属于静默的数据缺失，建议把过短的片段合并进上一章（或保留为空壳章节并标记），而不是丢弃。同时 `text.replace(/\s/g, '').length < minChars` 这段判断与 `buildPagedChapters` 中重复，可抽成 `isMeaningfulText(text, minChars)`。

## 252. [other] `electron/parsers/pdf-ocr.ts:180`

```
child.on('error', reject)
```

`child.on('error', reject)` 会把 Node 原始错误直接抛给 UI，例如 swift 未安装时的 `spawn swift ENOENT`，用户完全看不懂。按“异步错误需给出友好提示”的要求，建议包装成中文文案（提示安装 Xcode 命令行工具）。

## 253. [other] `electron/preload.ts:249`

```
resetChapterFormat: (chapterId) => ipcRenderer.invoke('chapters:resetFormat', chapterId) as Promise<number>,
  saveStyle: (bookId, style) => ipcRenderer.invoke('books:saveStyle', bookId, style) as Promise<ReaderStyle>,
```

这两行暴露出通道命名不统一：整个文件绝大多数是 kebab-case（`books:rename`、`chapters:format-cancel`），却混入了 camelCase 的 `chapters:resetFormat`、`books:saveStyle`。更重要的是，全部 ~180 个通道名都是散落在本文件里的硬编码字符串，与 electron/ipc.ts 中的 `ipcMain.handle` 之间没有任何编译期约束，拼错只会在运行时抛 "No handler registered"，这类问题在重构时极易漏改。建议在 shared/ 下集中定义通道常量（`export const CH = { booksSaveStyle: 'books:saveStyle', ... } as const`），preload 与主进程共用。

## 254. [other] `electron/reader-style.ts:13`

```
fontSize: clamp(Number(raw.fontSize), 14, 24, DEFAULT_READER_STYLE.fontSize),
    lineHeight: clamp(Number(raw.lineHeight), 1.4, 2.6, DEFAULT_READER_STYLE.lineHeight),
```

**Bug(`Number()` 强转把脏值钳到最小值而非默认值)**:`raw.fontSize` 等字段来自 SQLite 里的 JSON 或 IPC 外部输入,`Number(null)` / `Number('')` / `Number(false)` / `Number([])` 都等于 `0`,而 `0` 是有限数,因此不会走 `fallback`,而是被钳到区间下界:`fontSize: null` → 14(默认 17),`fontWeight: null` → 300(默认 400),`maxWidth: null` → 520(默认 720)。老版本行、字段缺失或写入半截的数据会被“悄悄改掉排版”,而不是回退默认值,属于用户设置被破坏。另外 `clamp` 的 `fallback` 语义(仅 NaN/Infinity 才回退)没有任何注释说明,容易再次踩坑。

建议:新增一个只做“数字识别 + 钳位”的辅助函数,把 `null / undefined / ''` 显式视为无效值回退默认。

## 255. [other] `electron/reader-style.ts:23`

```
indent: raw.indent !== false,
```

**不一致(`indent` 的默认方向与 DEFAULT_READER_STYLE 相反)**:`raw.indent !== false` 意味着只要不是严格 `false` 就得到 `true`,包括字段缺失、`undefined`、`null`。而 `DEFAULT_READER_STYLE.indent === false`,于是 `parseStyleJson(null)` 得到 `indent: false`,但 `parseStyleJson('{"fontSize":18}')` 得到 `indent: true` —— 旧书在缺字段的 JSON 上会被突然打开首行缩进,首屏排版与“恢复默认”按钮结果不一致。

建议:与其余字段保持同一策略,缺省时取 `DEFAULT_READER_STYLE.indent`。

## 256. [maintainability] `electron/ai/classify.ts:20`

```
const CHAPTER_KINDS = [
  'content',
  'front',
```

`CHAPTER_KINDS` 与 `shared/types.ts:41` 的 `ChapterKind` 是两份独立维护的字面量清单，靠 `kind: item.kind as ChapterKind` 断言强行对齐。一旦 shared 类型新增/重命名一种 kind（例如加 `appendix`），这里编译不会报错，只会在运行时把合法值静默丢弃（参见 `parseClassifyJson` 的 safeParse），`kindLabel` 的标签表也会同步漂移。

建议加一条编译期双向校验，并把标签表类型化：

## 257. [maintainability] `electron/ai/client-identity.ts:6`

```
export const THINREAD_USER_AGENT = 'ThinRead/0.2.2 (+https://github.com/qweijiaq/ThinRead)'
```

UA 字符串里的版本号 `0.2.2` 与 GitHub 仓库地址被硬编码在这里，和 `package.json` 的 `version` 没有任何编译期约束（当前恰好都是 0.2.2）。发版升号时极易忘记同步，导致线上请求长期上报旧版本，后续按 UA 排查服务商侧问题/统计版本分布会被误导，而且测试 `tests/client-identity.test.ts` 只校验 `^ThinRead\//`，无法拦住这种漂移。

建议单一数据源：主进程用 `app.getVersion()` 拼 UA（或从 `package.json` 读取版本并导出常量），并让测试断言 UA 中的版本与 `package.json.version` 一致。另：本文件导出的 `THINREAD_USER_AGENT` 目前只在本文件内部使用（测试也未 import），如确认无需对外暴露可去掉 `export` 以减少无用公共 API。

## 258. [maintainability] `electron/ai/limiter.ts:43`

```
const configured = Number(process.env.THINREAD_AI_CONCURRENCY)
export const aiLimiter = createLimiter(Number.isFinite(configured) && configured > 0 ? configured : 6)
```

默认并发数 `6` 是与服务商限流/成本直接相关的业务参数，以魔法数字写在一行三元表达式里（且 `nested` 判断、env 名、默认值混在一起难以复用和测试）；同时 `configured` 没有上限约束：`THINREAD_AI_CONCURRENCY=10000` 会让并发保护彻底失效，走到服务商 429/超时风暴，与文件头注释的目标相悖。另外 `configured` 允许小数（如 `"6.9"`）被静默 `floor`，用户看不出实际生效值。建议提取命名常量 + 集中钳制，并在生效值被调整时留一条日志。

## 259. [maintainability] `electron/ai/models.ts:12`

```
const root = base || 'https://api.anthropic.com'
```

上面 `base || 'https://api.anthropic.com'` 的默认值在当前调用路径下不可达（调用方已先返回错误）。此外该官方 URL 与 `PROVIDER_PRESETS` 中的 Anthropic 配置形成“两处真源”，preset 变更时容易漏改。建议把官方 Base URL 收敛到 preset/常量表，或修正调用方的空值判断使该兜底真正生效。

## 260. [maintainability] `electron/ai/note-images.ts:118`

```
if (output.length === 0 || output.length > MAX_OUTPUT_BYTES) return null
    return { data: output.toString('base64'), mediaType: 'image/jpeg' }
  } catch {
    return null
  }
```

这里用一个空的 `catch { return null }` 吞掉了所有失败原因（原生模块缺失、解码失败、内存不足、画布 API 变更等），与上层 `next.dataUrl = ''` 叠加后，调用方无法区分「图片太小/太装饰所以故意不发」和「处理链路坏了」，线上几乎不可诊断。同时 `signal` 在 `await loadCanvas()` / `await loadImage()` 之后没有再次检查，取消后仍会继续做完整的解码与 JPEG 编码。建议至少在 catch 中打一条 debug 日志（含 image id），并在每个 await 之后补一次 abort 检查。

## 261. [maintainability] `electron/ai/notes-cache.ts:14`

```
interface NotesCacheEntry {
  version: number
  createdAt: string
  notes: GeneratedNote[]
  report: NoteReport
  cards: Card[]
}
```

`cards` 字段被完整写入缓存文件（notes.ts:552 传入卡片数组），但 `readNotesCache` 从不把它取回（只用了 `report.cards` 计数），命中缓存时这些卡片数据等于丢失/无用。后果是每个章节缓存 JSON 里都塞着一份体积不小的卡片正文，却没有任何消费者，属于死数据。建议二选一：① 从 `NotesCacheEntry` 与写入逻辑中移除 `cards`；② 在 `GenerateResult` 中回传 cards 并在命中缓存时还原，避免上游二次生成卡片。

## 262. [maintainability] `electron/ai/notes-cache.ts:140`

```
const dir = path.join(args.cacheDir, 'notes-checkpoint')
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, `${notesCacheKey(args)}.json`)
    const temp = `${file}.${process.pid}.tmp`
```

检查点写入存在与 `writeNotesCache` 相同的 `process.pid` 临时文件名冲突问题（同一进程内并发写同一章会互相踩临时文件）。另外这两个写入函数除了目录名之外逻辑完全一致（mkdir → temp → writeFile → rename → 静默 catch），建议抽成 `writeAtomicJson(file, payload)`，把 `notes` / `notes-checkpoint` 目录名也提成常量共用，避免五处硬编码字符串不一致导致"写在一个目录、读另一个目录"。

## 263. [maintainability] `electron/ai/section-rewrite.ts:22`

```
if (!args.config.apiKey && args.config.provider !== 'ollama' && args.config.provider !== 'lmstudio') {
```

本地 provider 白名单 `'ollama' | 'lmstudio'` 在此硬编码，并且与 `electron/ai/provider.ts` 中 `createLanguageModel()` 内部的同一判断重复；同样的三行条件在 book-compose.ts、format.ts、notes.ts、translate.ts、ipc.ts 等 10 处复制。一旦新增本地后端（或改用 `baseUrl` 判断 localhost），必须逐文件修改，极易漏改导致本地模式被误判为“未配置 API Key”。建议抽成共享工具函数后统一调用。

## 264. [maintainability] `electron/ai/session-summary.ts:41`

```
const text = args.chapterText.slice(0, 14_000)
```

两处问题：
1. `14_000` 属于业务相关的输入预算（和下面 `24`、`180`、`2_400`、`4_000`、`timeoutMs: 120_000` 一样）直接内联在逻辑里，建议提取到模块顶部的具名常量（如 `INPUT_CHAR_BUDGET`、`OUTPUT_TOKENS_FIRST_RETRY`），便于统一调参和成本核算。
2. `String.prototype.slice` 按 UTF-16 码元切分，若边界正好落在 emoji 或 CJK 扩展汉字的代理对中间，会产生孤立代理项，序列化进请求体时可能报错/丢字；同时句子被拦腰截断而未告知模型，容易诱发“补写完尾部”的幻觉。建议按码点截断并加一句截断标记。

## 265. [maintainability] `electron/ai/xhs-coverage.ts:63`

```
.slice(0, 12_000)
```

篇幅/条数限制散落为魔法数字且与 prompt 文案互相矛盾：卡片预算 12_000 未提为常量（与 MAX_CHAPTER_CHARS / MAX_TOTAL_CHARS 同级的业务数字）；prompt 写「最多列出 20 条；point 不超过 80 字，evidence 不超过 80 字」，代码却是 `.slice(0, 120)` / `.slice(0, 160)` / `.slice(0, 20)`，20 也在 prompt 与代码里各写一遍。将来调数字极易只改一处导致输出被意外截断或前后不一致。建议提取 `MAX_CARDS_CHARS` / `MAX_MISSING_ITEMS` / `MAX_POINT_CHARS` / `MAX_EVIDENCE_CHARS` 常量，并在 prompt 模板里插值引用。

## 266. [maintainability] `electron/app-lock.ts:10`

```
const hash = crypto.scryptSync(passcode, salt, 64).toString('hex')
  return { salt, hash }
```

KDF 参数完全依赖 Node 的隐式默认值（scrypt 的 N/r/p、maxmem），但 `AppLockRecord` 只持久化 `salt`/`hash`。一旦 Node/运行环境调整默认成本参数，或将来想提高强度，历史记录将无法再被验证，用户会被永久锁在应用外（数据可恢复但需手工删 lock 字段，体验等同数据丢失）。同时 `16`（salt 字节数）、`64`（keylen）是散落的魔数，`createAppLock` 与 `verifyAppLock` 必须手工保持一致，容易改错。

建议：定义命名常量（如 `SALT_BYTES`、`KEY_LENGTH`、`SCRYPT_PARAMS`），并在 `AppLockRecord` 中持久化算法/参数版本（如 `{ algo: 'scrypt', n, r, p, saltLength, keyLength }`），校验时按记录内保存的参数计算，以便平滑升级。

## 267. [maintainability] `electron/backup.ts:302`

```
if (manifestRaw) {
    const parsed = JSON.parse(new TextDecoder().decode(manifestRaw)) as Record<string, unknown>
    const blobs = backupBlobsDir(dataDir)
```

manifest 的解析与形状校验逻辑（`JSON.parse` + 逐条 `typeof ref.hash === 'string'` 检查）在 `exportSelfContainedBackup` 与 `restoreBackup` 中重复了一遍，且两处的严格程度不同（这里只校验 `hash`，`restoreBackup` 还要求 `size` 为 number），后续容易只修一处；另外这里的 `JSON.parse` 没有 try/catch，manifest 损坏时抛给用户的将是原始 SyntaxError，不符合本模块其它地方“中文可读错误”的风格。

建议：抽出 `parseBooksManifest(raw: Uint8Array): Record<string, BookFileRef>` 统一校验并抛出「备份清单已损坏，无法导出快照。」这类信息。

## 268. [maintainability] `electron/backup.ts:343`

```
const latest = listBackups(dataDir).find((item) => item.kind === 'auto' && item.label === '每日自动备份')
```

`'每日自动备份'` 这个业务字符串在“创建”和“判定是否已存在”两处硬编码，并且渲染层 `src/components/SettingsDialog.tsx` 也按同一字面量做 i18n 映射。三处必须同时修改，否则 `ensureDailyBackup` 的判重会静默失效——每次启动都会新建一份自动备份，8 份之后开始把真正的每日快照剪掉（每天不再有保障的快照）。

建议：导出共享常量，例如 `export const DAILY_BACKUP_LABEL = '每日自动备份'` / `RESTORE_SAFETY_LABEL`，主进程与渲染层统一引用。

## 269. [maintainability] `electron/db.ts:258`

```
export const SCHEMA_VERSION = 10
```

`SCHEMA_VERSION` 手写常量 `10` 与 `MIGRATIONS` 数组是两处独立的真相来源：以后追加迁移时只要忘记同步这个常量，`backup.ts` 的版本校验（`version > SCHEMA_VERSION`）和 `tests/indexes.test.ts`、`tests/migrations.test.ts` 就会出现错误判断（例如把合法的高版本备份误判为“来自更新版本”而拒绝恢复）。建议直接由迁移表推导，消除漂移风险。

## 270. [maintainability] `electron/db.ts:642`

```
const generated: GeneratedNote[] = parsed.data.notes.map((note) => ({
        kind: note.kind,
        title: note.title,
```

这段 `GeneratedNote` 映射逻辑（10 个字段逐一搬运）与 `undoContentApply` 中的代码完全重复，两处一旦不同步（例如新增 `color` 字段只改一处）就会出现撤销后笔记字段丢失的隐蔽 bug。建议抽成 `toGeneratedNotes(notes: Note[]): GeneratedNote[]` 复用。

## 271. [maintainability] `electron/diagnostics.ts:133`

```
logInfo('diagnostics', '诊断包已生成', { bytes: archive.byteLength, files: Object.keys(files).length })
  if (archive.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error('诊断包超过 12MB，请先清理日志或 AI trace 后重试。')
  }
```

两处问题：1) 大小上限检查发生在 `zipSync` 之后，压缩成本已经全部付出，抛错时前面的读文件+压缩完全白做；2) `logInfo('诊断包已生成', ...)` 在抛错之前执行，日志会记录一次“成功生成”，与最终失败结果矛盾，排查时会误导。更关键的是这个分支实际不可达：日志受 `readRecentLogs(512KB)` 约束、trace 受 `MAX_TRACE_BYTES(2MB)` 约束，加上 system.json/README 也就 ~2.6MB 未压缩，zip level 6 后不可能超过 12MB，属于死代码。建议在组装阶段就按预算裁剪内容，并把阈值常量与提示文案中的 “12MB” 统一（当前文案硬编码，改常量会漏改）。

## 272. [maintainability] `electron/e2e-real.ts:165`

```
const config = {
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    model: settings.model,
    apiKey: settings.apiKey,
  }
```

模型配置组装对象在本文件重复了 4 次（notesConfig / composeConfig / runLab 的 config / formatChapter 的 config，字段完全相同），而 `ModelConfig` 的字段集合一旦变化（例如新增 `temperature`、`headers`）就得同步改 4 处，很容易漏改导致 e2e 与真实链路行为不一致。建议抽一个 `toModelConfig(settings)` 小工具（或放到 settings.js 导出）复用。

## 273. [maintainability] `electron/eval-real.ts:189`

```
const totalTokens = results.reduce((sum, item) => sum + ((item.tokens as { totalTokens?: number }).totalTokens ?? 0), 0)
```

results 声明为 `Array<Record<string, unknown>>`，聚合时只能写 `(item.tokens as { totalTokens?: number }).totalTokens ?? 0`、`Number(item.durationMs)` 这类断言与隐式转换，字段名拼错或结构变化（例如 catch 分支里就没有 `cards`/`ratio`）编译器完全无法发现，静默产出 `NaN` 基线。建议定义 `EvalChapterResult` 判别联合（成功项 / 失败项各带明确字段），聚合用类型守卫收窄。

## 274. [maintainability] `electron/image-understanding.ts:141`

```
const target = root
    .find('img')
    .filter((_, element) => ($(element).attr('src') ?? '') === args.imageSrc)
    .first()
```

**图片定位 + 去重判断逻辑与 `insertImageUnderstanding` 完全重复**

上面 `cheerio.load(\`<div id="__image_understanding_root">${source}</div>\`)`、`find('img').filter(... src === ...)`、`data-image-understood === '1'` 这三段在 `insertImageUnderstanding` 里逐字重复了一遍（第 104–117 行），两处一旦判断口径不一致就会出现“这里判断未理解、插入时判断已理解”的偏差。建议抽出共用工具函数（如 `findImageBySrc($, root, src)` 与常量 `UNDERSTOOD_ATTR`/`ROOT_ID`），两个入口复用。

另外，用 `#__image_understanding_root` 这种 ID 选择器取回内容比较脆弱：若导入的正文本身含有同名 id 的元素，`$(id)` 会命中多个节点，`root.html()` 只取第一个，可能把整章内容截断或错位后再回写。建议改为 `$.root().children('div').html()` 之类不依赖 id 的取值方式，或直接用 `load(source, null, false)` 解析片段。

## 275. [maintainability] `electron/import.ts:145`

```
const bookId = crypto.randomUUID()
  const bookDir = path.join(dataDir, 'books', bookId)
  await fs.mkdir(bookDir, { recursive: true })
  const storedPath = path.join(bookDir, textDocument ? 'source.txt' : `source${extension}`)
```

**重复代码 + 未使用参数：书籍目录初始化/回滚流程与 `parsed` 内联类型在 4 处复制**

`const bookId = crypto.randomUUID()` → `bookDir` → `mkdir` → `writeFile` → `try/catch + rm` 这套样板在 `importBookFile`、`importScannedPdf`、`importTextBook`、`importUrlBook` 中各写一遍（也因此产生了上面几处的回滚不一致）。此外 PDF 的 `visionPdf` / `deepPdf` / `parsePdf` 三分支在 `importBookFile` 与 `reparseBookFile` 里几乎完全重复，新增一个格式选项很容易漏改一处。`persistParsedBook` 的 `_dataDir` 参数从未被使用，属于死参数。

建议：抽出 `createBookStorage(dataDir, bookId)` / `rollbackBook(bookId, bookDir)` 助手；把 `{ title; author; chapters; cover?; structured? }` 定义为导出的 `ParsedBook` 接口替换各处内联类型；删除未使用的 `_dataDir` 参数。

## 276. [maintainability] `electron/import.ts:154`

```
const chapter = chapters.find((item) => item.title === '表格与公式索引') ?? chapters[chapters.length - 1]
      if (chapter) {
        for (const block of parsed.structured.slice(0, 40)) {
```

**硬编码章节标题与魔法数字，且 fallback 会把结构化卡片挂到任意（甚至已隐藏）章节**

1. `'表格与公式索引'` 必须与 `parsers/docling.ts` / `parsers/pdf-vision.ts` 生成的标题逐字一致，属于跨模块隐式契约，一旦解析器改名就会静默退化为 fallback，且没有任何日志；建议由解析器模块导出常量并复用。
2. `slice(0, 40)` 是业务上限魔法数字，应提为具名常量（如 `MAX_STRUCTURED_CARDS`）。
3. `?? chapters[chapters.length - 1]` 的兜底会把表格/公式卡片挂到最后一个章节，而该章节可能已被 `classifyImportedChapters` 标记 `hidden`（例如参考文献/索引页），导致这些卡片在 UI 里不可见——相当于静默丢失结构化卡片。找不到索引章节时更合理的做法是跳过并记录一条日志，或挂到正文最长的章节。

