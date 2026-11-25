# medium 待修：misc（共 279 条）

排序：security → bug → performance → test → other → maintainability → documentation → style。按顺序处理，做完预算就停。

## 1. [security] `.github/workflows/ci.yml:3`

```
on:
  push:
    branches: [main]
  pull_request:
```

整个 workflow 没有声明 `permissions`，GITHUB_TOKEN 会按组织默认（很多仓库仍是 contents:write 级别的读写权限）签发。这两个 job 实际只需要读代码 + 读写 artifacts：`check` 用到 upload-artifact（需 `actions: write`），`ui-smoke` 用到 download-artifact（需 `actions: read`）。缺失 permissions 会让 PR 里的不可信代码拿到不必要的写权限（可改仓库/推 tag）。建议在顶层加最小权限，并在需要写 artifact 的 job 单独提权。

## 2. [security] `.github/workflows/release.yml:13`

```
permissions:
  contents: read
```

工作流级 `permissions` 只声明了 `contents: read`，其余 scope 全部为 none。而 `actions/download-artifact@v4`（package / publish-release 两个 job 都用到）需要 `actions: read` 才能调用 Actions 产物下载接口，否则会在运行时报 `Resource not accessible by integration`（403），发布流程直接失败。建议在工作流级（或至少在用到 download-artifact 的 job 上）补上 `actions: read`。

## 3. [security] `.github/workflows/release.yml:98`

```
echo "CSC_LINK=$cert_path" >> "$GITHUB_ENV"
          echo "CSC_KEY_PASSWORD=$MAC_CERT_PASSWORD" >> "$GITHUB_ENV"
```

把证书口令原文写入 `$GITHUB_ENV` 会让它在后续所有步骤（包括 `pnpm exec electron-builder`、`pnpm test:packaged` 这类会执行第三方依赖代码的步骤）中都可见，且开启 runner debug 时 `$GITHUB_ENV` 内容会被打印出来。建议：1) 先 `echo "::add-mask::$MAC_CERT_PASSWORD"`；2) 把 `CSC_KEY_PASSWORD` 改为只在 `Package macOS` 步骤通过 `env:` 注入，不进全局环境；3) 在步骤结束时 `rm -f "$cert_path"`（p12 文件目前残留在 runner 临时目录）。

## 4. [security] `.github/workflows/release.yml:148`

```
uses: softprops/action-gh-release@v2
```

第三方 action 仅按可变 tag 引用（`@v2`），tag 可被 force-push 或上游账号被接管，直接导致恶意代码在本仓库带 `contents: write` 的 runner 上执行。发布类工作流应固定到完整 commit SHA（并附注释说明版本），例如 `softprops/action-gh-release@<40位sha> # v2.x.x`。

## 5. [security] `browser-extension/popup.html:44`

```
<strong id="page-title">读取中…</strong>
      <span id="page-url"></span>
```

`#page-title` / `#page-url` 展示的是完全不受信的网页内容（页面自填的 `document.title` 与 URL），而这里用 `white-space: nowrap` + 尾部 ellipsis 截断：用户只能看到标题和链接的开头，恰恰是被钓鱼页伪装/真实路径被截掉的部分；同时缺少 `dir="ltr"`，恶意标题里的 RLO/LRO 等双向控制字符可以把显示顺序反转（bidi 文本伪造），让用户在确认「要收录哪个页面」时误判。由于点击后会直接生成 `thinread://` 深链交给外部协议处理，这里等于唯一的确认环节。建议加 `dir="ltr"`（并在 CSS 里 `unicode-bidi: isolate`），同时把完整值放进 `title` 属性以便悬浮查看，URL 过长时优先保留 host 段。

## 6. [security] `docs/user-manual.html:0`

```
<li><strong>本地 Ollama</strong> 时，文本不出设备。</li>
```

「使用本地 Ollama 时，文本不出设备」是一个无条件的隐私承诺，但 4.3/4.4 又允许用户自由编辑 Base URL。若用户把 Base URL 改成远程网关（或在 Ollama 里挂载远端模型），文本实际会出设备。建议加限定条件，避免构成过度承诺。

## 7. [security] `docs/user-manual.html:186`

```
<pre><code class="language-bash">xattr -dr com.apple.quarantine /Applications/ThinRead.app
</code></pre>
<p>然后再次右键打开。</p>
```

面向用户的文档直接给出可粘贴执行的 `xattr -dr com.apple.quarantine`，会递归清除整个 app bundle 的隔离标记，等同于对该目录永久关闭 Gatekeeper 校验（后续被替换的可执行文件也不再提示）。对手册而言这是偏危险的操作指引：应先只建议「右键 → 打开」或在「系统设置 → 隐私与安全性」中允许，把 `xattr` 作为最后手段，并明确“仅在你确认安装包来自可信来源时才执行”；此外该命令在 §15.1 重复出现，建议只保留一处并交叉引用，避免两处说明日后不一致。

## 8. [security] `docs/user-manual.html:190`

```
<p>当前版本没有签名、没有公证，未签名构建默认不开启自动更新；可以在设置底部点「检查更新」并打开 Releases 手动下载。只建议在自己的电脑或小范围可信人群中安装。</p>
```

手册在多个位置直接给出 xattr -dr com.apple.quarantine 移除隔离属性命令，但缺少统一的安全前提。该命令会递归移除整个 app bundle 的 quarantine 标记，相当于关闭 Gatekeeper 对该应用的后续防护。应在所有出现该命令的位置统一补充：仅对官方渠道取得并校验过 SHA-256 的安装包执行；不要使用 sudo；该命令不能替代签名和公证；执行后不要长期保留已移除隔离属性的状态。

## 9. [security] `docs/user-manual.html:244`

```
<p>如果系统钥匙串当前不可用，应用会回退为 0600 权限的本地文件，并在设置页用警告色明确写出“当前为明文存储”；修复钥匙串后重新填写一次 Key 即可恢复加密。</p>
```

文档对 API Key 回退存储与备份范围描述不准确，且缺少泄露风险提示：当前实现中 electron/settings.ts 在钥匙串不可用时会把明文 Key 写入同一个 settings.json（仅 0600 权限），不是另一个本地文件；同时 electron/backup.ts 会把 settings.json 包含进备份、整库导出和同步快照，因此未设置口令的普通 zip 会包含各服务商 API Key 和 Readwise Token。建议将文案改为“明文写入 settings.json”，并在隐私边界章节新增说明：快照/备份包含设置与已保存 Key，应视为机密文件、优先设置口令加密，换机后旧快照需重新填写 Key；同时提醒该文件会随 iCloud/Dropbox/NAS 备份一起复制，明文 Key 可能外泄。

## 10. [security] `docs/user-manual.html:523`

```
<li>需要登录的书库填用户名和密码，走 Basic Auth；</li>
```

手册明确允许 http 目录地址 + 用户名密码走 Basic Auth，而 Basic Auth 凭据仅在 TLS 下才是密文；填 http 地址时用户名/密码会明文过网。同时没有说明这组凭据是否落盘、是否随整库导出/同步快照一起被带走（与 14.2 的漏洞叠加）。建议限定「仅推荐 https 书库」并说明凭据存储位置。

## 11. [security] `index.html:6`

```
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' ws://localhost:5173 http://localhost:5173;" />
```

生产构建的 HTML 里硬编码了 Vite 开发服务器地址（ws://localhost:5173、http://localhost:5173）。打包后的应用（electron/main.ts 走 loadFile('dist/index.html')）并不需要这两个 origin，却永久放开了 connect-src：只要用户机器上有任何进程占用/劫持 127.0.0.1:5173（本地提权或多用户环境下的常见攻击面），渲染进程中一旦存在指向该地址的请求（HMR 残留代码、调试开关、未来的本地 API 客户端），就会成为静默的数据外泄/指令通道，而本地回环地址不受 TLS 保护。

建议：把开发期 CSP 与生产 CSP 分离——dev 由 Vite 插件或主进程 `session.webRequest.onHeadersReceived` 注入带 5173 的策略，本文件中的 meta 只保留生产所需的最小集（`connect-src 'self'`）。

## 12. [security] `index.html:6`

```
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' ws://localhost:5173 http://localhost:5173;" />
```

CSP 缺少几条关键的兜底指令，而本应用的威胁模型恰好需要它们：ThinRead 会导入 EPUB / 网页正文 / 微信读书等外部 HTML 并在渲染进程中展示，属于典型的不可信内容注入面。

- 未声明 `base-uri`：一旦有 HTML 片段被注入，攻击者可用 `<base href="http://attacker/">` 重写页面内所有相对资源地址，绕开 `default-src 'self'` 的意图。
- 未声明 `object-src 'none'`、`form-action 'none'`、`frame-ancestors 'none'`（Electron 下也建议 `frame-src 'none'`，若预览网页内容则收紧到明确白名单）。
- `style-src 'unsafe-inline'` 配合不可读的导入内容会带来 CSS 侧信道（属性选择器逐字符推断本地数据）风险，若仅为 React/编辑器库需要，考虑改用 nonce 或把第三方样式渲染放进独立隔离容器。

另外，该 CSP 仅通过 meta 作用于本文档；electron/pdf.ts 里另一个 `loadFile` 窗口以及任何嵌入外部内容的容器都不受它约束，建议同时在主进程响应头层统一注入，meta 只作为第二道防线。

## 13. [security] `scripts/capture-storybook.mjs:95`

```
const file = path.resolve(STATIC, `.${pathname}`)
  if (!file.startsWith(STATIC)) {
```

路径穿越防护用的是字符串前缀比较，存在两类绕过：1) 若 ROOT 下存在名字以 `storybook-static` 开头的兄弟目录（如 `storybook-static-backup/`、`storybook-static-secret/`），请求 `/../storybook-static-backup/x` 解析出的路径同样 `startsWith(STATIC)`，会被当作合法文件读出来返回；2) STATIC 内若有软链接指向外部，也不会被拦住。建议用 `path.relative`/带分隔符的前缀判断，并对软链接做一次 `fs.realpathSync` 校验。

## 14. [security] `scripts/check-boundaries.mjs:20`

```
{ pattern: /^fs$|^path$|^child_process$|^crypto$|^os$/, reason: '渲染层不能使用 Node 内置模块' },
```

硬编码的 Node 内置模块黑名单不完整，渲染层只要 `import 'net'`、`'http'`、`'worker_threads'`、`'process'`、`'util'`、`'events'`、`'stream'`、`'url'`、`'zlib'`、`'buffer'`、`'readline'`、`'module'`、`'assert'` 等即可绕过边界检查，而这些正是 IPC 边界/文件系统访问的主要风险面（配合 preload 暴露的 bridge 可能造成本地文件读写绕过）。建议直接用 `node:module` 的 `builtinModules` 生成规则，避免手工清单遗漏，并把 `sqlite3`/`better-sqlite3`/`@electron/remote` 等主进程专用包也纳入。

## 15. [security] `scripts/check-capabilities.mjs:39`

```
new Function(fs.readFileSync(popupScript, 'utf8'))
```

按要求禁止使用 Function 构造函数做代码编译。这里用 `new Function(source)` 仅为语法检查，但存在两个问题：1）它把源码当作函数体编译，属于被禁用的字符串→代码编译路径；2）语义与真实脚本不一致——popup.js 这类文件若含顶层 `await`（MV3 支持 `type="module"` 脚本）会被误报为语法错误，而函数体内允许的 `return` 又不会在真实脚本中通过校验。建议改用 `node:vm` 的 `new vm.Script(source, { filename })`（顶部 `import vm from 'node:vm'`），只解析不构造可执行函数。

## 16. [security] `scripts/storybook-capture-main.cjs:26`

```
const file = path.join(out, `${story}.png`)
```

**story id 直接拼接文件名，存在越界写入风险（security）**

`story` 来自外部可控的 `SB_STORIES`，未做任何字符校验就拼进写入路径：
1. 若包含 `../`（如 `../../tmp/x`）或绝对路径（`path.join(out, '/etc/x.png')` 结果即 `/etc/x.png`），截图会写到输出目录之外，属于本仓库明确关注的 unsafe write / path traversal；
2. 即使无恶意，含 `/` 的 id 也会写到不存在的子目录并抛 `ENOENT`，让整个批次失败。

同时 `manifest[story] = hash` 使用的是普通对象字面量，若 id 恰为 `__proto__` 会触发原型 setter 而不是写入键，建议用 `Object.create(null)` 承载基线哈希。

## 17. [security] `src/styles/070-dialogs.css:766`

```
.search-input-row input {
  flex: 1;
  border: 0;
  outline: none;
```

`outline: none` 的选择器特异度为 (0,1,1)，高于全局焦点样式 `:where(button, input, ...):focus-visible`（特异度 (0,1,0)，`:where()` 不贡献特异度），因此全局焦点环在这里被彻底覆盖。与 `.form-row input` 不同，本文件没有为搜索框补任何 `:focus` 样式，键盘用户在结果列表与输入框之间切换时看不到焦点位置（WCAG 2.4.7）。建议保留 `border-color`/`box-shadow` 形式的焦点态，例如复用 `--focus-ring`。

## 18. [security] `src/styles/220-code-verify.css:386`

```
.reader.is-sentence-focus .chapter-html .reader-sentence,
.reader.is-sentence-focus .chapter-plain .reader-sentence {
  padding: 1px 0;
  border-radius: 3px;
  cursor: pointer;
  opacity: 0.26;
  transition: opacity 0.16s ease, background 0.16s ease;
}
```

句子聚焦模式存在可访问性与状态覆盖缺口：
1) 规则给 `.reader-sentence` 加了 `cursor: pointer`（可点击交互），但只提升了 `:hover` 与 `.is-active` 的可见度，没有 `:focus` / `:focus-visible` 分支。键盘用户 Tab 到某个句子时，该句子仍停在 `opacity: 0.26`，几乎不可读，焦点环也被低透明度压淡（子元素透明度会被父级 opacity 一起压掉）。
2) `opacity: 0.26` 使非激活文本与纸面背景的对比度远低于 WCAG AA（正文色 `--ink-soft` #45433d 在 26% 不透明度下等效对比度不足 2:1），长时间阅读基本无法扫读上下文。
3) 该文件所有过渡（0.15~0.16s）均未提供 `prefers-reduced-motion` 降级，与项目其它样式一样属于全局缺口，此处因涉及整章大量节点的 opacity 过渡更明显。

建议：至少补充 `:focus-visible` 与 hover 同级提升，并把 hover 的 0.62 提高到满足对比度的取值（如 0.7~0.8），同时加 `@media (prefers-reduced-motion: reduce) { transition: none; }`。

## 19. [bug] `.github/ISSUE_TEMPLATE/feature_request.yml:21`

```
- type: dropdown
    id: area
    attributes:
      label: 相关模块
      options:
        - 导入 / 阅读器
```

`area` 是 `dropdown` 且没有 `validations.required`，也没有空占位选项。GitHub Issue Forms 的 dropdown 会默认选中列表第一项，因此绝大多数提交者即使没有主动选择，也会被记录为「导入 / 阅读器」，导致按模块分诊/统计的数据不可信（本仓库模块划分较细，AI 工作台、SQLite 数据、同步等模块的责任人很容易被误派）。建议加 `required: true`，并在 options 首位放一个显式占位项，避免默认值污染。

## 20. [bug] `.github/workflows/ci.yml:9`

```
group: ci-${{ github.ref }}
  cancel-in-progress: true
```

`cancel-in-progress: true` 对 `push: branches: [main]` 同样生效：主干上连续两个提交时，前一个提交的 CI 会被中断并标记为 cancelled，导致“哪个 commit 引入的回归”失去记录（bisect 信号丢失），而且主干 job 是唯一产出 `build` artifact 的地方，被取消后依赖它的 `ui-smoke` 也一起失败。建议只在 PR 事件上取消旧运行。

## 21. [bug] `.github/workflows/release.yml:117`

```
codesign --verify --deep --strict --verbose=2 "$app"
          spctl -a -vv "$app"
          xcrun stapler validate "$app"
```

该步骤只以 `signed == 'true'` 作为条件，但 `spctl` 与 `xcrun stapler validate` 隐含要求“已完成公证”。当 `MAC_CERT_P12` 已配置而 `APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID` 缺失时，上一步不会加 `--config.mac.notarize=true`，产物是签名但未公证，此时 `stapler validate` 必然报 `Did not find ticket`，以一条难以定位的错误终止发布。建议把“是否公证”单独作为 cert step 的 output（如 `notarized=true/false`），本步骤按该 output 分支执行，或在证书存在但 Apple ID 缺失时直接给出明确的 `::error::`。另：Apple 已声明 `codesign --deep` 为过时用法，建议改为对 bundle 及内层 helper 分别校验。

## 22. [bug] `.github/workflows/release.yml:120`

```
- name: Note unsigned build
        if: steps.cert.outputs.signed != 'true'
        run: echo "::warning::未配置签名证书：产物为 ad-hoc 签名，Gatekeeper 会拦截，自动更新不可用。"
```

未签名时只发一个 warning，后续 `package` 仍会上传 `release/latest-mac.yml`，`publish-release` 照样发布 GitHub Release。由于 `package.json` 中 `mac.gatekeeperAssess: false`，electron-builder 不会拦截无证书产物，最终会把 ad-hoc 签名包写成 `latest-mac.yml`——已安装正版用户的 electron-updater 会拉到无法通过签名校验的更新（升级失败/回滚），影响面比“发布失败”更大。建议把 `signed` 作为 job 输出（`package` 加 `outputs.signed`），并在 `publish-release` 用 `needs.package.outputs.signed == 'true'` 做门禁，或对未签名产物走 draft release / 排除 `latest-mac.yml`。

## 23. [bug] `.storybook/preview.tsx:12`

```
value: createApiStub(),
```

这里全局安装 stub 会影响所有 story，但 `createApiStub()` 的 Proxy 对任意属性统一返回 `async () => undefined`，而 `ReadingApi` 里存在返回同步 unsubscribe 的订阅方法（`onDoclingProgress`/`onAiJobUpdate`/`onDeepLink`/`onRelationGraphProgress` 等声明为 `...(): () => void`）。渲染 `useTasks`、`BookCompose`、`ImportDialog` 这类组件时，`const off = bridge.onXxx(cb)` 拿到的是 Promise，effect cleanup 里 `off()` 会抛 `TypeError: off is not a function`（`ImportDialog.tsx:78` 还把返回值直接当 cleanup 返回，React 只会告警且不会退订）。建议 stub 对 `on*` 前缀的订阅方法返回 `() => () => {}`（同步返回 noop unsubscribe），或在 preview 里显式说明该限制。

## 24. [bug] `browser-extension/manifest.json:6`

```
"permissions": ["activeTab", "scripting"],
```

**权限不足会导致 `tab.title` 读不到（收录标题退化为 URL）**

MV3 下 `tabs.Tab.title` 属于受限字段：需要 `"tabs"` 权限；`activeTab` 只授予被调用标签页的 **location（url）与 iframe src** 读取权，并不包含 title。因此 popup.js 中：
- `titleEl.textContent = active.title || '(无标题)'` → 很可能恒显示“(无标题)”；
- `params.set('title', tab.title || tab.url)`（第 20 行）→ 收录进 ThinRead 的书名会退化成 URL，属于用户可见的数据质量问题（导入条目命名错误）。

建议二选一：
1. （推荐，不扩大权限面）在已有的 `chrome.scripting.executeScript` 注入函数里同时返回 `document.title`，选区与标题一次取回，保持最小权限；
2. 若确实要显式加 `"tabs"`，注意该权限同时带来跨标签页 URL/标题（等同 history 级）访问能力，需同步更新 `browser-extension/README.md` 第 25 行与 `docs/user-manual.md` 第 751 行“扩展不读取浏览历史、只申请 activeTab 和 scripting”的隐私声明，避免声明与实际权限不一致。

## 25. [bug] `browser-extension/popup.html:47`

```
<button id="capture-page" type="button">收录整页</button>
    <button id="capture-selection" type="button" disabled>收录选中段落</button>
    <button id="copy-link" class="secondary" type="button">复制收录链接</button>
```

这三个按钮在 HTML 中默认都是可点击状态，但 `popup.js` 里 `tab` 只有在 `init()` 成功（`chrome.tabs.query` 返回结果且 URL 匹配 `^https?:`）后才被赋值。因此存在两类必然出错的路径：
1. `init()` 中 `await chrome.tabs.query` / `await chrome.scripting.executeScript` 期间（popup 打开的几百毫秒窗口），用户点击「收录整页」或「复制收录链接」；
2. `init()` 提前 return 的失败分支（当前标签页不是网页，只调用 `setStatus` 提示，不禁用按钮），此后按钮永久可点。
这两种情况下 `buildLink()` 会执行 `tab.url`（`tab` 仍为 null）抛出未捕获的 TypeError，按钮点击没有任何反馈，「复制收录链接」分支里 `await navigator.clipboard.writeText(link)` 也不会执行，状态行仍停留在旧文案。
建议：初始态统一加 `disabled`，`init()` 拿到有效 tab 后再启用「收录整页」「复制收录链接」；失败分支保持全部禁用。另外 `openThinRead()` 开始时应先禁用所有按钮，避免快速重复点击「收录整页」触发多次 `chrome.tabs.create`，造成重复打开 thinread:// 标签页/重复收录。

## 26. [bug] `browser-extension/popup.html:47`

```
<button id="capture-page" type="button">收录整页</button>
    <button id="capture-selection" type="button" disabled>收录选中段落</button>
    <button id="copy-link" class="secondary" type="button">复制收录链接</button>
```

三个操作按钮中只有 `capture-selection` 默认 `disabled`，而 `init()` 是异步的：
1) 在 `chrome.tabs.query` 返回之前点击「收录整页」/「复制收录链接」，`popup.js` 中 `buildLink()` 会读取 `tab.url`，此时 `tab` 仍为 `null`，直接抛 TypeError（未捕获的 Promise rejection），用户看不到任何反馈；
2) 当活动标签页不是 http(s)（如 `chrome://`、PDF 查看器）时，`init()` 只写了错误状态、并未禁用按钮，点击同样会崩溃，并且 `copy-link` 里的 `await navigator.clipboard.writeText()` 也没有 try/catch；
3) 按钮一直可用也无法防止重复点击导致重复发出 `thinread://capture?...` 深链（重复收录/重复导入同一本书）。
建议与 `capture-selection` 保持一致：默认 `disabled`，由 `init()` 校验成功后再启用，并在 `openThinRead()` 期间临时禁用提交按钮。

## 27. [bug] `browser-extension/popup.js:26`

```
async function openThinRead(link) {
  currentLink = link
  try {
    await chrome.tabs.create({ url: link })
    setStatus('已发送到 ThinRead；如果系统询问，请允许打开。')
    window.setTimeout(() => window.close(), 900)
```

**重复触发 + 魔法数字（中）**：
1. 这里没有做防重入：连点“收录整页”会调用 `chrome.tabs.create` 多次，向 ThinRead 发起多次同一 URL 的收录请求，可能在本地 SQLite/笔记管线里产生重复书目或重复高亮。建议在处理期间禁用三个按钮（或在函数入口判断 `currentLink === link && 正在处理中` 则直接返回）。
2. `900` 为魔法数字，建议提取为具名常量（如 `const POPUP_CLOSE_DELAY_MS = 900`）并加注释说明“留出系统外部协议授权弹窗的时间”，否则后续维护者容易误删导致授权弹窗被连带关闭。

## 28. [bug] `browser-extension/popup.js:32`

```
} catch {
    await navigator.clipboard.writeText(link)
    setStatus('无法直接打开 ThinRead，链接已复制，可粘贴到地址栏。', true)
  }
```

`openThinRead` 的兜底路径本身也可能抛错：`navigator.clipboard.writeText` 在扩展 popup 中经常失败（文档失去焦点、用户拒绝剪贴板权限、Chrome 要求 transient user activation，例如 `tabs.create` 打开外部协议后焦点已转移）。这里的异常发生在 catch 块内，会直接冒泡成未处理 rejection，状态栏不会显示“链接已复制”，用户误以为已复制进而丢失收录链接。建议对剪贴板写入再包一层 try/catch，失败时降级为展示链接/提示手动复制。

## 29. [bug] `browser-extension/popup.js:32`

```
} catch {
    await navigator.clipboard.writeText(link)
    setStatus('无法直接打开 ThinRead，链接已复制，可粘贴到地址栏。', true)
  }
```

browser-extension/popup.js 多处异步错误路径缺少捕获或兜底：navigator.clipboard.writeText 在 focus、permission、nonsecure 场景可能 reject，并位于 catch 分支内形成未处理 rejection；init() 使用 void init()，chrome.tabs.query 抛错或 DOM 元素缺失时不会更新状态，popup 卡在读取中。建议对剪贴板和 init 分别 try/catch，输出可读状态；必要时展示可手动复制的链接。

## 30. [bug] `docs/user-manual.html:881`

```
<li>恢复前会自动再做一份安全备份；如果备份来自另一台机器、部分 Key 无法解密，设置页会提示重新填写。</li>
```

备份/恢复的数据风险边界没写全，与实现相比缺三项：①口令加密快照忘记口令后无法找回（口令不落盘），手册未声明“口令不可恢复即快照不可恢复”；②整库「恢复」是替换当前库，只提到会先做安全备份，未说明替换后本地新增内容如何找回、保留多久；③跨机器恢复时 safeStorage 加密的 Key 必然解不开（实现只提示重填），这里只写了“部分 Key 无法解密，设置页会提示重新填写”，没说明重填前所有依赖 Key 的功能（读薄/成稿/问答/TTS）会直接失败。建议补齐这三点。

## 31. [bug] `index.html:7`

```
<script src="/theme-init.js"></script>
```

`/theme-init.js` 用的是站点根绝对路径。生产环境由 `electron/main.ts:297` 通过 `loadFile('dist/index.html')` 以 `file://` 协议加载，此时绝对路径能否正确解析完全依赖 Vite 对 public 资源的相对化重写（`base: './'`）；一旦重写不生效（该脚本非 Vite 入口资源，属于 public 目录引用，行为易随 Vite 版本变化），会解析成 `file:///theme-init.js` 直接 404，主题恢复静默失效：夜间主题用户每次启动都会先闪一帧 `<html class="theme-folio">` 的浅色样式（与 `backgroundColor: '#f6f6f4'` 叠加，闪烁更明显），且 localStorage 里存的键名在此处是硬编码字符串，与渲染层常量不同源。建议改为显式相对路径，并与渲染层共用同一个主题 key 常量。

## 32. [bug] `index.html:12`

```
<script type="module" src="/src/main.tsx"></script>
```

打包产物以 `file://` 加载 ES module 脚本存在被 Chromium CORS 策略阻断的风险：`file://` 页面的源为 `null`，`<script type="module">` 的模块请求需要 CORS 检查，跨文件即被拒绝（典型报错 "Cross origin requests are only supported for protocol schemes: http, data, chrome-extension"）。仓库中未见 `protocol.registerSchemesAsPrivileged` / `protocol.handle` 自定义协议注册，也没有把 renderer 降级为 classic/IIFE 产物的构建配置，因此该问题只会在安装包中暴露、dev（`loadURL` 走 http）永远复现不了。建议实测 `scripts/test-packaged.mjs` 是否真正校验了首屏渲染，必要时注册 `app://` 特权协议承载 `dist/`，或为生产 build 输出非 module 脚本。

## 33. [bug] `package.json:45`

```
"pdfjs-dist": "^5.0.0"
```

运行时外部依赖未显式声明：`scripts/build-electron.mjs` 把 `onnxruntime-node` 列入了 esbuild `external`，本文件第 102-103 行的 files 裁剪规则与第 117 行的 asarUnpack 也都以 `node_modules/onnxruntime-node/**` 为路径。但 `onnxruntime-node` 并未出现在 `dependencies` 中，目前仅是 `@huggingface/transformers` 的传递依赖。一旦上游升级后依赖树发生变化（改名/换成可选依赖/被 pnpm overrides 调整），主进程运行时会因找不到模块直接崩溃（语义索引/embedding 功能不可用），且上述裁剪与 unpack 规则会静默失配，只靠 `test:packaged` 才暴露。建议显式声明，保持「external = 必须有顶层 node_modules 目录」这一约束。

## 34. [bug] `package.json:101`

```
"!node_modules/onnxruntime-web/**",
      "!node_modules/onnxruntime-node/bin/napi-v6/linux/**",
      "!node_modules/onnxruntime-node/bin/napi-v6/win32/**"
```

当前 pnpm 默认 isolated 布局下，build.files 与 asarUnpack 使用顶层 `node_modules/onnxruntime-*` 路径很可能整体匹配不到真实路径：排除规则会静默 no-op，导致 WASM/平台二进制仍进入 app.asar；`asarUnpack` 也可能无法把 `onnxruntime-node` 原生 `.node` 解包，使 `dlopen` 失败并导致语义索引/本地推理在打包环境崩溃。建议将相关模式改为带 `**/` 前缀以兼容嵌套布局，并将 onnxruntime 提升为显式依赖或用 pnpm.overrides 锁版本；同时让打包冒烟测试断言具体 `.node` 文件确实位于 unpacked 目录，而不是只检查 unpacked 目录是否存在。

## 35. [bug] `scripts/build-manual.mjs:13`

```
const id = plain
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5\- ]/g, '')
    .trim()
    .replace(/\s+/g, '-')
```

slug 生成没有做去重与空值兜底：1) 不同小节标题文本相同时（手册中「常见问题」「注意事项」这类标题很容易在多处出现）会生成重复 id，HTML 非法且锚点只会跳到第一个；2) 若标题由标点/emoji 构成（如 `## ✨ 提示`），过滤后 id 为空字符串，产出 `id=""`。这会影响手册页面内跳转与 PDF 书签定位。建议维护计数器去重，空 id 回退到 `section-N`。

## 36. [bug] `scripts/build-manual.mjs:158`

```
for (const name of fs.readdirSync('docs/features')) {
  if (!name.endsWith('.png')) continue
  fs.copyFileSync(path.join('docs/features', name), path.join('public/manual', name))
}
```

三个问题：1) `fs.readdirSync('docs/features')` 在目录缺失时抛裸 ENOENT，导致 HTML 尚未写出就整体中断，错误信息没有任何上下文；2) 只复制 `.png`，后续有人提交 `.jpg/.webp/.svg` 截图会被静默跳过，内嵌手册图片 404；3) 无差别复制目录下全部 PNG，正文实际只引用了 18 张中的 12 张，未引用的图片会随 `public/` 被 Vite 打进渲染产物，白白增大安装包体积。建议只复制正文引用到的文件并做存在性校验。

## 37. [bug] `scripts/build-manual.mjs:184`

```
if (pdf.status === 0 || after > before) console.log('wrote docs/user-manual.pdf')
else console.warn('PDF skipped: Chrome not available or print failed')
```

仅凭 mtime 变大判定 PDF 生成成功不可靠：Chrome 中途被 kill 时可能已创建/覆盖目标文件但内容截断甚至为 0 字节，此时 `after > before` 成立会误报成功；反之在 mtime 精度较粗的文件系统上，成功重写也可能 `after === before` 被误判为跳过。另外失败只 `console.warn` 且退出码仍为 0，CI 里 PDF 没产出也会绿灯通过。建议同时校验文件大小，并在真正失败时置非零退出码、打印 stderr。

## 38. [bug] `scripts/capture-storybook.mjs:94`

```
const pathname = decodeURIComponent(new URL(request.url || '/', 'http://127.0.0.1').pathname)
```

`decodeURIComponent` 对非法百分号编码（如 Storybook 资源请求里出现 `%zz`、`%` 结尾）会抛出 URIError，`new URL` 对畸形 request.url 也可能抛错。这个 handler 是 async 函数，抛错会变成 unhandled rejection，在 Node 15+ 默认直接让进程崩溃——即整个截图流程会因为一个坏 URL 而中断，且没有任何可读日志。请在 handler 内 try/catch 并返回 400。

## 39. [bug] `scripts/capture-storybook.mjs:131`

```
const code = await new Promise((resolve) => child.on('exit', (exitCode) => resolve(exitCode ?? 1)))
```

只监听 `exit` 事件：当 `spawn` 失败（electron 二进制缺失、权限问题、`electronPath` 为 undefined 等）时，子进程只会发出 `error` 事件而不会有 `exit`，这个 Promise 永远不会 resolve，脚本连同 HTTP 服务器一起永久挂起（CI 里表现为任务超时而非明确报错）。另外被信号杀掉时 `exitCode` 为 null，只得到笼统的 1，丢失了 OOM/信号等信息。

## 40. [bug] `scripts/capture-storybook.mjs:138`

```
const result = await comparePng(path.join(OUT, `${story}.png`), path.join(CURRENT, `${story}.png`))
```

整个 `--check` 对比循环没有任何错误处理：子进程返回 0 但未生成对应 PNG（例如某个 story 加载失败被跳过）、或 PNG 损坏时，`fsp.readFile`/`loadImage` 抛出的异常会成为未捕获的顶层 rejection，脚本以一堆 pixelmatch/napi 堆栈崩溃，既不告诉开发者是哪张截图出问题，也不会清理 `storybook-screenshots-current`（CI 上传产物时会看到半成品目录）。建议按 story 维度 try/catch 并计入 changed。

## 41. [bug] `scripts/check-boundaries.mjs:43`

```
for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
```

未剥离注释与字符串字面量，直接对源码文本做正则匹配会误报：注释里出现 `// import { ipcRenderer } from 'electron'`（说明文档、被临时注释掉的代码、TODO）都会被判定为违规并 `process.exit(1)`，让 CI 因一条注释而失败；同理 i18n 文案/测试夹具里包含 `require('node:fs')` 之类文本也会误报。建议在扫描前先去除块注释与行注释（或按上面的 AST 方案，天然只处理真实的 import/export 节点）。

## 42. [bug] `scripts/check-boundaries.mjs:54`

```
if (!normalized.startsWith(srcDir.split(path.sep).join('/')) && !normalized.includes('/shared/')) {
        if (normalized.includes('/electron/')) {
          errors.push(`${relative}:${index + 1} 渲染层不能引用主进程代码（${specifier}）`)
        }
      }
```

这里与文件头声明的规则不一致：条件已经算出“既不在 src/ 也不在 shared/”，但只有路径含 `/electron/` 才报错，其余越界依赖全部静默通过——包括 `../../dist-electron/main.js`、`../../tests/...`、`../../browser-extension/...`（注意：相对路径分支 `continue` 了，`forbiddenSpecifiers` 里的 dist-electron 规则对相对导入根本不生效）。
另外 `normalized.startsWith(srcDir...)` 是纯前缀比较、缺少分隔符边界，`<root>/src-legacy/...`、`<root>/src-shared/...` 会被误认为在 src/ 内。
建议：先算一次 `const srcPath = srcDir.split(path.sep).join('/')`，用 `normalized === srcPath || normalized.startsWith(srcPath + '/')` 判断归属，并对不落在 src/、shared/ 内的相对依赖统一报“渲染层只能依赖 src/ 和 shared/”。

## 43. [bug] `scripts/check-capabilities.mjs:30`

```
const label = path.relative(root, manifestPath)
  const extensionDir = path.dirname(manifestPath)
  const popup = manifest.action?.default_popup
```

JSON.parse 的结果没有做类型校验：若 manifest.json 内容是 `null`、`"xxx"`、`[]` 这类合法但非对象的 JSON，后面 `manifest.action?.default_popup`、`manifest.manifest_version` 会对 `null` 取值直接抛 TypeError（`JSON.parse('null')` → `manifest` 为 null，`null.action` 崩溃），且这段代码在 try/catch 之外，脚本会以未捕获异常终止，而不是输出「不是合法 manifest」这类可读错误。建议在 label 之前加对象守卫。

## 44. [bug] `scripts/check-capabilities.mjs:36`

```
const popupScript = path.join(extensionDir, 'popup.js')
  if (fs.existsSync(popupScript)) {
```

`popup.js` 文件名被硬编码，且只在文件恰好存在时才做语法检查：如果 popup.html 引用的脚本改名（例如 `popup-main.js`）或目录层级不同，这里 `fs.existsSync` 直接为 false，检查被静默跳过，脚本仍然 PASSED——即“popup 脚本语法”这条规则实际上不可失败。同时也没有校验 manifest 的 default_popup 页面里确实加载了被检查的脚本。建议从 popup HTML 中解析 `<script src>` 列表再逐个校验，或在 HTML 存在但找不到任何脚本时记录错误。

## 45. [bug] `scripts/check-capabilities.mjs:54`

```
const permissions = new Set(manifest.permissions ?? [])
      if (!permissions.has('activeTab')) errors.push(`${label}: browser:capture 需要 activeTab`)
```

对来自 JSON 的 `manifest.permissions` / `manifest.host_permissions` 未做数组类型校验：若写成字符串（`"permissions": "activeTab"`），`new Set(str)` 会把它拆成单字符集合导致校验结果错误（`has('activeTab')` 恒为 false，报错信息误导）；若写成对象/数字，`new Set(...)` 或 `hosts.includes(...)` 会抛 TypeError 使整个校验脚本崩溃。建议先 Array.isArray 守卫，不合格时记录明确错误并跳过该能力校验。

## 46. [bug] `scripts/check-docs.mjs:4`

```
const root = process.cwd()
```

`root` 依赖 `process.cwd()`，脚本的正确性被隐式绑定在「必须从仓库根目录执行」上。虽然 `package.json` 里以 `node scripts/check-docs.mjs` 调用（pnpm 会切到包根），但从 `scripts/` 目录直接运行、或在 monorepo/workspace 子包中调用时都会静默读到错误路径并触发上面的 ENOENT。建议以模块自身位置推导仓库根。

## 47. [bug] `scripts/check-docs.mjs:5`

```
const files = ['README.md', 'src/assets/user-manual.md']
```

检查清单覆盖不全，存在“假通过”风险：本文件只扫 README.md 与 src/assets/user-manual.md，而仓库中还存在同源文案副本 docs/user-manual.md 与 docs/user-manual.html，它们同样会出现「✦ 改写成文章」「生成笔记」这类已过期的按钮文案；更关键的是，真正承载 UI 文案的 src/lib/locales/*.json 完全未被扫描——实测 en.json 中仍保留含禁用词「并列改列表」的 key，而下面的守卫只读 NotesPanel.tsx，因此该检查会 PASSED 而实际文案仍在漂移。建议把 docs/ 与 locales 一并纳入 files 列表。

## 48. [bug] `scripts/check-docs.mjs:17`

```
const text = fs.readFileSync(path.join(root, file), 'utf8')
```

缺少错误处理：`fs.readFileSync` 在文件不存在/无权限/是目录时会直接抛出未捕获的 ENOENT 异常，脚本以原始堆栈崩溃，既不会给出「README.md 缺失」这类可操作提示，也不会继续检查其余文件（后面的 `docs`/`NotesPanel` 检查与汇总输出全部被跳过）。作为 `pnpm verify` 的一环，建议包一层安全读取，把失败信息并入 `errors` 统一报告。

## 49. [bug] `scripts/docling-parse.py:111`

```
if len(text) <= 20 and not re.search(r"[A-Za-z0-9\u4e00-\u9fff]", text):
```

`is_noise_text` 的“短行无字母数字即噪声”判断只把 `A-Za-z0-9` 和 CJK 统一表意文字 `\u4e00-\u9fff` 视为有效文字，其它语系的正文/标题会被静默丢弃：
- 日文纯假名行（如「はじめに」「おわりに」，位于 `\u3040-\u30ff`，不在 `\u4e00-\u9fff` 区间）
- 韩文谚文（`\uac00-\ud7af`）、西里尔字母（如标题 `Введение`，8 个字符）、希腊文、泰文、阿拉伯文等
这些行既不是页码也不是符号，却因为长度 ≤20 且不含拉丁/汉字字符被判定为噪声并在主循环 `continue`，属于导入内容丢失。建议把“有效文字”改为“存在任何字母/数字类字符”（例如 `text.isalnum()` 或 `re.search(r"[\\w]", text, re.UNICODE)` 并排除纯符号），或至少显式覆盖假名/谚文/西里尔等常见区块。

## 50. [bug] `scripts/docling-parse.py:269`

```
doc = result.document
    pdf_doc = pdfium.PdfDocument(str(pdf))
```

`result.document` 没有做状态校验就直接使用。Docling 的 `ConversionResult.document` 是可选字段：当 PDF 加密、损坏或流水线内部失败时，`convert()` 会返回 `status=FAILURE` 且 `document=None` 的结果，随后 `doc.iterate_items()` 抛出 `AttributeError: 'NoneType' object has no attribute 'iterate_items'`，Python 以 traceback 退出，主进程只能把这段堆栈当作“深度解析失败”展示给用户（见 docling.ts 中 `result.code !== 0` 分支）。建议显式判断 `getattr(result, "status", None)` 或 `result.document is None`，向 stderr 打印可读原因并以非 0 码（如 3）返回。

## 51. [bug] `scripts/electron-env.mjs:7`

```
const env = { ...process.env, ...extra }
  delete env.ELECTRON_RUN_AS_NODE
  return env
```

仅删除 `env.ELECTRON_RUN_AS_NODE` 在 Windows 上不可靠：`{ ...process.env }` 会把变量名按其原始大小写复制成普通对象（失去 `process.env` 的大小写不敏感语义），而 Electron/Node 在 Windows 上读取该变量时是大小写不敏感的。若外部 shell/IDE 以 `electron_run_as_node`、`Electron_Run_AsNode` 等形式注入，这里的 delete 就不会命中，子进程仍会以 Node 模式启动，导致主进程 `app`/`BrowserWindow` 为 undefined（表现为难以排查的启动失败）。

建议按大小写不敏感的方式清理所有变体。

## 52. [bug] `scripts/eval-real.mjs:12`

```
? path.join(os.homedir(), 'Library', 'Application Support', 'reading-notes')
    : path.join(os.homedir(), '.config', 'reading-notes'))
```

非 darwin 分支把 Linux 路径当成通用回退，Windows 下会算出错误目录：Electron 在 win32 的 `userData` 是 `%APPDATA%\reading-notes`，而不是 `~/.config/reading-notes`。结果脚本在 Windows 上指向一个不存在（或被新建的空）目录，`initSettings(dataDir)` 读不到真实设置，最终只抛出 `SETUP REQUIRED：请先在设置里配置真实模型和 API Key。`，排查成本很高。另外 `'reading-notes'` 这个业务目录名在 `scripts/test-e2e-real.mjs`、`scripts/install-docling.sh` 里重复硬编码，建议抽成共享常量/函数（例如放进 `electron-env.mjs` 的 `resolveDefaultDataDir()`），Linux 分支同时兼容 `XDG_CONFIG_HOME`。

## 53. [bug] `scripts/eval-real.mjs:16`

```
cwd: process.cwd(),
  stdio: 'inherit',
```

进程生命周期处理不完整：脚本只 `spawn` 不 `detached`，也没有转发 SIGINT/SIGTERM。终端 Ctrl+C 恰好会给整个前台进程组发信号所以看起来正常，但 CI 取消 / `pnpm` 包装层发送 SIGTERM 时，只有本脚本退出，Electron 主进程及其 Helper 子进程会成为孤儿继续运行，并持续调用真实模型消耗 token。超时分支同理：`child.kill('SIGKILL')` 只杀主进程，Helper 进程可能残留；若子进程处于不可中断状态迟迟不触发 `exit`，下面的 Promise 永不 resolve，脚本会无限挂起。建议加上 `process.on('SIGINT'|'SIGTERM', () => child.kill('SIGTERM'))`，并在超时后加一个兜底定时器（如 5s 后强制 `resolve(124)`）。

## 54. [bug] `scripts/eval-real.mjs:20`

```
const timer = setTimeout(() => {
  console.error('[eval-real] 超时')
  child.kill('SIGKILL')
}, 600_000)
```

超时预算与内部超时不匹配：`runRealEval` 串行跑 3 个 fixture，每个 `AbortSignal.timeout(180_000)`，理论上限已达 540s，再算上 Electron 启动与报告写入，600s 几乎必然在慢网络下被提前 SIGKILL，导致已完成的评测结果整段丢失。另外超时被杀时 `exitCode` 为 `null`，`resolve(exitCode ?? 1)` 与真实评测失败返回同一个 1，调用方无法区分“超时”和“评测不通过”（只有 console.error 里一句提示）。建议把超时值提到可由环境变量覆盖（如 `THINREAD_EVAL_TIMEOUT_MS`，并设成 ≥ 3×单 fixture 超时 + 余量），超时时用独立退出码（例如 124）。

## 55. [bug] `scripts/i18n-inventory.mjs:20`

```
const lines = text.split('\n')
  let count = 0
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    for (const match of line.matchAll(STRING)) {
```

逐行扫描（`lines` + 单行 `matchAll`）会让本清单系统性失真，与“估算 i18n 工作量”的目标冲突：
1. **跨行模板字符串完全漏扫**：`STRING` 要求开闭引号在同一行，多行反引号文案（示例文案、分享卡片正文等）一条都统计不到，且中间行内容还会与相邻引号错配产生伪字符串。
2. **JSX 文本节点完全不在范围内**：`<p>确定</p>` 或换行书写的子元素文本没有被引号包裹，直接被忽略。
3. **注释过滤只是启发式**：块注释中间行里的引号文案（如 ` * 例如 “开始阅读”`）仍会被计入，而 `//` 只命中紧邻一行的行尾注释。

建议：先对整文件做注释剥离（保留换行以维持行号），再对全文 `text.matchAll(STRING)`，并额外用 JSX 文本节点规则（或借助 TS/AST 解析器）补齐未加引号的可见文案，同时补一个针对该脚本的 tests/ 用例锁定统计口径。

## 56. [bug] `scripts/i18n-inventory.mjs:31`

```
if (prefix.endsWith('t(') || prefix.endsWith('t( ')) continue
```

`t(` 的判定过于宽松，会产生双向错误：
1. **漏统计**：任何名字以 `t` 结尾的调用都被当成已翻译。实际代码中 `ctx.fillText('页边 · ThinRead', ...)`（src/lib/xhs-carousel.ts:738）以及 `emit(`、`alert(`、`format(`、`countUnit(` 这类同行情形都会被误跳过，而这些正是画布/提示文案的重灾区。
2. **重复统计**：Prettier 换行后 `t(` 与字符串不在同一行时判不出来，例如 src/components/Library.tsx:227 `{t(` + 228 行中文、CompareModelDialog.tsx:47，这些已迁移文案仍被计入“待翻译”，清单会高估工作量。

建议：用带词边界和空白容忍的正则匹配独立标识符 `t`，并且不要只看当前行前缀（配合下面的全文扫描改造，判断字符串起始位置前最近的调用栈）。

## 57. [bug] `scripts/install-docling.sh:9`

```
PYTHON="${PYTHON:-}"
if [[ -z "$PYTHON" ]]; then
```

`PYTHON` 环境变量覆盖路径跳过了全部校验：既不 `command -v` 检查存在性，也不做 3.10+ 版本检查。若用户设置了一个不存在的 `PYTHON`，第 26 行的 `$($PYTHON --version 2>&1)` 失败会被 `echo` 吞掉（命令替换退出码不作为 `echo` 的退出码，`set -e` 捕获不到），只会打印一行空的“使用  安装…”然后报出难以理解的 Python 错误；若设置了 3.8/3.9 这类旧版本，则会装上一个应用侧无法使用的 venv。建议把“存在性 + 版本”校验抽成函数，对外部传入的 `PYTHON` 同样执行。

## 58. [bug] `scripts/install-docling.sh:27`

```
"$PYTHON" -m venv "$DATA_DIR/docling-venv"
"$DATA_DIR/docling-venv/bin/pip" install --upgrade pip
"$DATA_DIR/docling-venv/bin/pip" install docling
```

venv 创建与 pip 调用缺少前置检查和失败清理：
1. Debian/Ubuntu 等系统未安装 `python3-venv` 时，`python3 -m venv` 会创建一个没有 `bin/pip` 的半成品目录，紧接着的第 28 行会抛出 “No such file or directory: .../bin/pip”，用户看不到可操作的提示（应提示安装 python3-venv / 换用 python.org 版本）。
2. `set -e` 下任何一步失败都会残留不完整的 venv，而主进程 `candidatePythons()` 只要看到 `docling-venv/bin/python` 存在就会使用它，于是出现“检测到 venv 但 import docling 失败”的混乱状态；下次重跑又复用这个坏 venv。建议先校验 ensurepip 可用，并在失败时清理目录。

## 59. [bug] `scripts/pdf-page.swift:12`

```
try? handler.perform([request])
```

OCR/`handler.perform` 失败被静默吞掉：`scripts/pdf-page.swift` 使用 `try?` 后仍输出空 stdout 并以 0 退出，`scripts/pdf-ocr.swift` 的 catch 直接返回空串。调用方会把真实 OCR 故障误判为空白页或无文字，建议在失败时写 stderr、以非 0 退出或在 payload 中标记错误。

## 60. [bug] `scripts/pdf-page.swift:35`

```
let ctx = NSGraphicsContext.current!.cgContext
```

`NSGraphicsContext(bitmapImageRep:)` 可失败；若赋值后 `NSGraphicsContext.current` 为 nil 仍强制解包 `current!`，会直接崩溃。`scripts/pdf-page.swift` 与 `scripts/pdf-render.swift` 均存在此问题，单页失败可能升级为整进程退出。应 guard/optional binding 获取上下文，失败时走 stderr 并以非 0 退出。

## 61. [bug] `scripts/pdf-page.swift:40`

```
try? data.write(to: URL(fileURLWithPath: args[3]))
```

PNG 写出失败被 `try?` 忽略：`scripts/pdf-page.swift` 写 output.png 失败仍继续并 exit 0；`scripts/pdf-render.swift` 写文件失败仍打印路径并以 0 退出，调用方会误认为成功。应捕获错误、写 stderr，并在存在失败时以非 0 退出。

## 62. [bug] `scripts/pdf-render.swift:24`

```
let scale = args.count >= 5 ? (Double(args[4]) ?? 1.25) : 1.25
let quality = args.count >= 6 ? (Double(args[5]) ?? 0.75) : 0.75
```

`pdf-render.swift` 的 scale/quality 与 PDF bounds 均未做数值校验：`Double("nan")`/`Double("inf")` 可解析，`Int(bounds.width*scale)` 在 NaN/Inf 下运行时 trap；quality 不在 0...1 时 JPEG 编码行为未定义；MediaBox 过大还会请求数十亿像素位图并导致 OOM 或初始化失败。应对 scale/quality clamp/过滤非有限值，并对位图尺寸做有限性和像素上限校验。

## 63. [bug] `scripts/pdf-render.swift:55`

```
print(file.path)
```

stdout 是管道且调用方 `spawn(..., stdio: ['ignore','pipe','pipe'])` 只给 stderr 挂了 data 监听、从未读取 stdout。`figurePages` 没有页数上限（pdf.ts:129 会把整本书所有含图页一次性传入），macOS 管道缓冲约 64KB，写满后子进程会在 `print` 上阻塞，最终被超时 kill，整批渲染判定失败。这里要么不要输出到 stdout（stderr 已不被消费则需一并调整调用方），要么改用可被消费的方式。

## 64. [bug] `scripts/round-icon.swift:4`

```
let src = CommandLine.arguments[1]
let dst = CommandLine.arguments[2]
```

直接用下标读取 `CommandLine.arguments[1]`/`[2]`：当脚本被漏传参数调用（手动执行、CI 步骤变更、build 脚本拼接出错）时，进程会以 “Swift runtime failure: Index out of range” 崩溃，且没有任何用法提示，排查成本高。建议在读取参数前先校验数量并打印用法后以非零码退出。

## 65. [bug] `scripts/round-icon.swift:32`

```
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor.clear.setFill()
```

没有校验 `NSGraphicsContext(bitmapImageRep:)` 是否创建成功。若返回 nil，`NSGraphicsContext.current` 仍为 nil，后续 `NSColor.clear.setFill()`、`NSRect(...).fill()`、`path.addClip()`、`cropped.draw(...)` 在 AppKit 中都是静默空操作（`current?.imageInterpolation` 的可选链也会直接跳过），脚本不会报错，仍会写出全透明的 `build/icon.png` 并打印成功——打包图标不可见且只在启动后才被发现。建议 guard 住 context，并在写盘前对 rep 做一次非空像素抽查。

## 66. [bug] `scripts/run-tests.mjs:7`

```
const sourceDir = 'tests'
const outDir = '.test-build'
```

`sourceDir`/`outDir` 是相对当前工作目录的路径：脚本只能通过 `npm test`（cwd=仓库根）间接执行，一旦直接 `node scripts/run-tests.mjs`（或在 CI 中 cwd 不是根目录）就会在 `fs.readdirSync('tests')` 处抛出 ENOENT 原始堆栈，而不是可读提示。另外 `tests` 目录不存在时也没有前置校验。建议基于 `import.meta.url` 解析仓库根，并对 `readdirSync` 做存在性检查后给出友好错误。

## 67. [bug] `scripts/run-tests.mjs:39`

```
const child = spawn(process.execPath, ['--test', ...outputs], { stdio: 'inherit' })
child.on('exit', (code) => process.exit(code ?? 1))
```

`spawn` 只监听了 `exit`，没有监听 `error`：若子进程启动失败（ENOENT、参数超限、EMFILE 等），`error` 事件会以未捕获异常终止父进程，退出码不可控；同时当测试进程被信号杀死（`code === null`）时这里统一返回 1，日志里看不出是 OOM/被 kill 还是断言失败，容易误判为“普通测试失败”。建议补 `error` 监听并在 signal 终止时打印原因。

## 68. [bug] `scripts/shots/compose.js:0`

```
document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

无条件删除 `.inline-notice,.update-banner,.toast` 会把失败证据一起抹掉：成书页的报错（例如 electron/ipc.ts:2925 抛出的「这本书还没有读薄稿…」）正是渲染成这类提示节点的，先删节点再 `return {ok:true}` 等于把「报错页」洗成一张干净的成功截图，问题被彻底掩盖。建议先收集这些节点的文本，若包含失败/错误关键字则返回 `ok:false` 并把文本带出去，再执行清理。

## 69. [bug] `scripts/shots/lab.js:0`

```
document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());
```

【直接 remove DOM 节点与 React 托管冲突】`.inline-notice,.toast,.update-banner` 这些提示节点是渲染进程 React 树管理的真实节点，用 `e.remove()` 绕过 React 直接从 DOM 摘除后，如果组件随后再次更新（toast 队列继续派发、更新横幅轮询到新版本）并对同一父容器执行 insertBefore/removeChild，React 会抛 `NotFoundError: The node to be removed is not a child of this node`，导致截图页在拍摄瞬间崩溃或白屏。

建议：不要销毁节点，改为注入样式把它们隐藏，例如给 `document.documentElement` 加一个 `data-shot-hide-notices` 属性并配套 `display:none` 规则，或 `el.style.setProperty('display','none','important')`，保持与 React 虚拟 DOM 的一致性。

## 70. [bug] `scripts/shots/lab.js:0`

```
[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='工作台')?.click();await d(900);
```

**硬编码中文 UI 文案，切换语言即失效**：'工作台'/'双人播客'/'运行' 都是 i18n key（见 `src/lib/locales/en.json`："双人播客": "Two-host podcast"），用 `textContent` 精确比较中文意味着在英文语言环境下 `find` 返回 undefined，配合上一处的 `?.` 静默跳过。另外 `[...document.querySelectorAll('button')].find(...==='工作台')` 全局匹配任意按钮，作用域过宽，易命中其他容器里的同名按钮。
建议：① 把文案抽成脚本顶部的常量数组（集中管理，便于文案变更时一处修改）；② 优先用稳定的 `data-testid` / 具体容器作用域选择器（如 `.lab-rail-group button` 这样）而不是全局 button 文本匹配。

## 71. [bug] `scripts/shots/library.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));await d(1200);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

整段异步逻辑没有任何错误处理：`document` 不存在、页面尚未挂载、选择器异常或 `querySelectorAll` 报错时，这个 IIFE 返回的 Promise 会以未捕获的 rejection 结束，调用方（截图脚本执行器）拿不到任何可诊断的信息；同时 `return {ok:true}` 是无条件的，即使一个节点都没移除、页面根本没加载完成也会报告成功，返回值实际上失去了校验意义。建议加 try/catch 并回传真实结果。

## 72. [bug] `scripts/shots/library.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));await d(1200);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

`.inline-notice` / `.toast` 这些节点在渲染层是由 React 条件渲染管理的（见 src/components/NotesLibrary.tsx、ContentView.tsx 中的 `{notice ? <div className="inline-notice">…</div> : null}`）。在 React 之外直接 `remove()` 掉真实 DOM 节点会让 Fiber 树与 DOM 树失配：一旦之后 `notice` 状态再次变化，React 会对已被摘除的节点执行 insertBefore/removeChild，可能抛出 NotFoundError 或造成局部不更新。截图脚本虽然是一次性操作，但更安全的做法是给这些节点先打标记再用 CSS 隐藏（例如给 `<html>` 加一个 `data-shot-clean` 属性，配套 `.inline-notice,.toast,.update-banner{display:none}`），从而完全避免破坏 React 托管的 DOM。

## 73. [bug] `scripts/shots/library.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));await d(1200);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

整个异步流程没有任何错误处理，且返回值 `{ok:true}` 是无条件写死的：
1. 若脚本被注入到非预期页面（`document` 不可用、选择器不合法、CSP 拦截等），Promise 直接 reject，调用方（截图流程）拿到的是未处理拒绝，没有可读的失败信息，不符合“异步函数必须做错误处理并给出友好提示”的规范。
2. 即使 `.inline-notice/.update-banner/.toast` 一个都没匹配到（组件改 class 后最常见的静默失败），脚本依然报告 `ok:true`，导致截图里出现杂条通知却无人察觉。建议 try/catch 包裹并把实际移除数量返回出去，便于上层断言/日志。

## 74. [bug] `scripts/shots/reader.js:0`

```
document.querySelector('.book-card')?.click();await d(1800);
```

**固定 sleep 是脆弱的时序假设**：`await d(1800)` 用魔法数字（且与 `library.js` 的 1200、`compose.js` 的 1000/1400 不一致，无注释说明依据）等待章节渲染完成。本地 SQLite 读取 + 大章节渲染在慢机器/冷启动时会超过 1800ms，导致截图内容不完整；而在快机器上又白等，拖慢整条截图流水线。建议改为条件轮询（等待阅读器主内容节点出现）或由调用方用 `waitForSelector` 处理。

## 75. [bug] `scripts/shots/reader.js:0`

```
document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());
```

**对 React 托管节点做破坏性 DOM 删除**：这些 `.inline-notice/.update-banner/.toast` 节点若由渲染进程（React）管理，直接 `e.remove()` 会让 React 在后续卸载/重渲染时对已被移位的节点执行 `removeChild`，抛出 `NotFoundError`；并且截图会系统性丢失提示条等真实 UI，与用户实际所见不一致。建议不要物理删除，改为隐藏（如设置 `style.visibility='hidden'`），或由截图时关闭 toast 的状态开关控制。

## 76. [bug] `scripts/shots/reader.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1800);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

**静默失败 + 结果恒为成功（假阳性）**：`.book-card` 选择器不存在时 `?.click()` 会静默跳过，随后仍无条件 `return {ok:true}`。调用方（截图流程）无法区分“成功进入阅读器”和“页面根本没跳转”，最终产出的截图是错的但结果报告为 OK。同类问题在 `compose.js` 中对 `成书` 按钮的查找上同样存在。建议：对关键前置元素做空检查并返回失败原因（或直接 throw），让上层能感知失败。

## 77. [bug] `scripts/shots/share.js:0`

```
document.querySelector('.book-card')?.click();
```

**静默失败 + 永远返回成功**：三个关键步骤（`.book-card` 不存在、`.note-actions button` 中找不到「分享」、点击后面板未渲染）全部用可选链吞掉了，无论实际发生了什么最后都 `return {ok:true}`。作为截图/验收脚本，这会产生「假绿」——截出来的其实是错误页面，且调用方无法感知失败。建议每步断言并在失败时返回明确信息（或抛错）：
```js
const card=document.querySelector('.book-card'); if(!card) return {ok:false,error:'no book card'};
card.click(); ...const btn=...; if(!btn) return {ok:false,error:'no share button'}; btn.click();
```

## 78. [bug] `scripts/shots/share.js:0`

```
await d(1200);
```

**用固定 sleep 等待异步渲染不稳定**：`d(1200)` / `d(1000)` 是纯时间猜测，机器负载高或 AI 面板异步加载慢时会截到中间态，反之又白等。建议改为轮询等待条件成立（元素出现且可见），并设置超时上限，例如：
```js
const waitFor=async(fn,ms=8000)=>{for(let t=0;t<ms;t+=100){const v=fn(); if(v) return v; await d(100);} return null;};
await waitFor(()=>document.querySelector('.share-panel'));
```
若目标面板依赖 IPC/后端数据返回，也应等待其内容节点而非固定毫秒数。

## 79. [bug] `scripts/shots/share.js:0`

```
return {ok:true}
```

结尾无条件 `return {ok:true}`：由于前面所有交互都用了可选链，任何一步选择器落空都不会报错，脚本仍然上报成功，导致 CI/截图产物是空白页或错误页面却无人察觉（失败被静默掩盖，排查成本很高）。应把每一步的命中结果带出来，失败时返回 `ok:false` 及原因。

## 80. [bug] `scripts/shots/share.js:0`

```
[...document.querySelectorAll('.note-actions button')].find(b=>b.textContent.trim()==='分享')?.click();await d(1000);
```

用 `find(text==='分享')` 定位按钮有两个隐患：1）该文案来自 `NoteCard.tsx` 的 `t('分享')`，一旦切换语言或文案微调就会静默失配（同样被 `?.` 吞掉）；2）`.note-actions` 在每张笔记卡片内都有一份，`document.querySelectorAll` 会匹配到全部笔记的分享按钮，`find` 只取第一个，无法保证截图目标正是想展示的那条笔记；此外该按钮在 demo 笔记上是 `disabled` 的，`click()` 同样无效。建议用 `data-testid`/`aria-label` 定位，并限定在某张 `.note-card` 内、校验 `!btn.disabled`。

## 81. [bug] `scripts/shots/stats.js:0`

```
[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='阅读统计')?.click();await d(1200);return {ok:true}
```

整个 async IIFE 没有 try/catch，也不校验执行结果：localStorage.setItem 可能因配额不足或被禁用抛错、按钮找不到时 `?.click()` 会静默跳过，但函数仍然固定返回 {ok:true}，调用方（截图/校验脚本）无法感知失败，只会产出空白或错误的截图。建议用 try/catch 包裹并返回真实结果，例如 `const btn=...; if(!btn) return {ok:false,error:'未找到「阅读统计」入口'}; btn.click();`。另外 `await d(1200)` 是拍脑袋的经验值，建议改成轮询等待目标面板 DOM 出现（带超时），避免机器性能差异导致截图不稳定。

## 82. [bug] `scripts/shots/xhs.js:0`

```
document.querySelector('.book-card')?.click();await d(1000);
```

**用固定 sleep 代替条件等待，截图易拍到中间态。** `await d(1000)` / `d(1500)` / `d(700)` 是纯时间等待，而目标状态是异步渲染出来的：`XhsCarouselDialog.tsx:393` 在排版未完成时渲染的是 `正在排版…` 占位而非 `<img>`。慢机器或首屏渲染抖动时，700ms 后图片仍是占位，截出来就是废图；反之在快机器上又白等浪费时间。

建议改为轮询等待条件成立（并设超时上限），例如：
```js
const waitFor = async (pred, ms=8000) => { const t0=Date.now();
  while (Date.now()-t0 < ms) { if (pred()) return true; await d(100); } return false; };
if (!await waitFor(() => !!document.querySelector('.xhs-preview-frame img')))
  return { ok:false, step:'wait-preview' };
```

## 83. [bug] `scripts/shots/xhs.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('.chapter-head button')].find(b=>b.textContent.trim()==='小红书')?.click();await d(1500);document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textC
```

固定 `setTimeout` 等待不可靠：`1000 / 1500 / 700 ms` 的盲等依赖渲染耗时。小红书图文预览是异步生成的——`XhsCarouselDialog.tsx:393` 在 `currentPreview` 为空时只显示「正在排版…」，缩略图/`<img>` 到位时间不确定；同样 `Reader.tsx` 打开弹窗也有骨架屏阶段。慢机器上会截到空白/骨架状态，快机器上则浪费时间。

建议：改为条件轮询并设超时，例如等待 `.xhs-preview-frame img[src]` 出现、再等待页码文本从 `01 / N` 变为 `02 / N`：`await waitFor(() => document.querySelector('.xhs-pager span')?.textContent.startsWith('02'), 8000)`。

## 84. [bug] `scripts/storybook-capture-main.cjs:5`

```
const url = process.env.SB_URL
const out = process.env.SB_OUT
const stories = JSON.parse(process.env.SB_STORIES || '[]')
```

环境变量入参完全没有校验，且 JSON.parse 在模块顶层裸奔：
1. `SB_URL`/`SB_OUT` 未设置时值为 `undefined`，后面 `fs.mkdirSync(undefined)` 会抛出 `TypeError [ERR_INVALID_ARG_TYPE]`，`window.loadURL('undefined/iframe.html...')` 会抛出 `Invalid URL`，错误信息对 CI 使用者极不友好；
2. `SB_STORIES` 内容非法（截断的 JSON、被 shell 转义破坏）时，JSON.parse 在 `app.whenReady()` 之前就抛未捕获异常，进程以堆栈形式崩溃，调用方 `capture-storybook.mjs` 只看到一个非零退出码；
3. 也没有校验解析结果一定是字符串数组，元素为对象/数组时后续 URL 拼接与文件名都会变成 `[object Object]`。
建议在入口处显式校验并输出中文可操作提示。

## 85. [bug] `scripts/storybook-capture-main.cjs:5`

```
const url = process.env.SB_URL
const out = process.env.SB_OUT
const stories = JSON.parse(process.env.SB_STORIES || '[]')
```

**缺少环境变量校验与空值检查（bug）**

`SB_URL`/`SB_OUT` 未做任何校验，一旦调用方（`scripts/capture-storybook.mjs`）或人工直接执行 `electron storybook-capture-main.cjs` 时漏传变量：
- `fs.mkdirSync(undefined)` 会抛出 `ERR_INVALID_ARG_TYPE`，报错信息与真实原因（环境变量缺失）完全无关，排查成本高；
- `loadURL('undefined/iframe.html?...')` 抛出的是协议解析错误。

另外 `JSON.parse(...)` 在模块顶层执行，位于 `app.whenReady().then(main).catch(...)` 之外：`SB_STORIES` 内容非法 JSON 时是未捕获异常，走不到下面统一的 `console.error` 出口；解析结果若不是数组（如 `{}`）时，`for...of` 又会抛 “is not iterable”。建议统一校验并给出可读的失败信息。

## 86. [bug] `scripts/storybook-capture-main.cjs:21`

```
const manifest = {}
  for (const story of stories) {
```

**循环内无错误隔离，单条失败会丢掉整个 manifest（bug）**

`loadURL`（页面 404/超时/服务未就绪）、`capturePage`、`writeFileSync` 任一抛错都会中断整个循环，导致第 32 行的 `manifest.json` 永远不落盘：此时目录里只有半数 PNG 却没有基线哈希，下次 `--check` 会在 `comparePng` 处以裸 ENOENT 崩溃，产生“截图文件存在但无 manifest”的不一致状态（属于校验清单里的数据一致性风险）。另外整个流程没有整体超时保护，页面卡住时子进程会一直挂住，父脚本的 `child.on('exit')` 也就永远不返回。

建议：逐条 try/catch 收集失败项、成功项照常写入并 flush manifest，最后汇总中文错误信息再以非 0 退出码结束。

## 87. [bug] `scripts/storybook-capture-main.cjs:23`

```
await window.loadURL(`${url}/iframe.html?id=${encodeURIComponent(story)}&viewMode=story`)
    await new Promise((resolve) => setTimeout(resolve, 1400))
```

截图就绪判断完全依赖硬编码的 1400ms 等待，且没有检测页面加载失败：
1. 调用方 `capture-storybook.mjs` 里的静态服务器对缺失文件返回 404 空 body，`loadURL` 依然 resolve，于是 `iframe.html` 不存在（Storybook 构建产物 id 改名）时会截到一张空白页并把空白当成基线写盘，像素比对永远“一致”，属于静默失效；
2. 无字体加载/异步渲染完成信号，慢机器上容易截到未渲染完的帧，`--check` 出现随机 diff，快机器上又白等 1.4s×20；
3. 1400 是魔法数字，缺少注释说明其含义。
建议监听 `did-finish-load` / `did-fail-load`，并在等待内附加 `document.fonts.ready` 判定，超时应显式报错而不是继续截图。

## 88. [bug] `scripts/storybook-capture-main.cjs:23`

```
await window.loadURL(`${url}/iframe.html?id=${encodeURIComponent(story)}&viewMode=story`)
    await new Promise((resolve) => setTimeout(resolve, 1400))
```

**用固定 1400ms 延时等待渲染，截图不确定（bug）**

`loadURL` 只在 `did-finish-load` 时 resolve，此时 React 首帧、异步数据、Web Font 往往还没就绪，而视觉基线比对（`capture-storybook.mjs` 的 `pixelmatch` + `sha256` manifest）要求逐像素稳定。当前写法有两个问题：
- 慢机器/字体加载抖动时会截到未渲染完成的空白帧，产生假阳性 diff；
- 1400ms 是魔法数字，随组件变重需要到处改，且没有任何注释说明取值依据。

建议等待确定性信号（`document.fonts.ready`、Storybook 的 `story-rendered` 事件或挂载完成探针）后再保留一个小的稳定延时，并把常量提到文件顶部命名。

## 89. [bug] `scripts/storybook-capture-main.cjs:32`

```
fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  app.quit()
```

整个循环没有任何错误处理：任一 story 的 `loadURL`/`capturePage`/`writeFileSync` 抛错，后面的 story 全部不执行，`manifest.json` 也不会写（它写在循环之后）。在“重建基线”场景下这会让 `storybook-screenshots/` 处于“部分新截图 + 部分旧截图 + 旧 manifest”的不一致状态，而 manifest 的 sha256 与磁盘文件不再对应，后续校验结果不可信；同时非零退出信息只有原始堆栈，没有任何 story 上下文。建议逐条 try/catch 收集失败项、在 finally 中落盘 manifest，并以失败计数决定退出码。

## 90. [bug] `scripts/storybook-capture-main.cjs:36`

```
app.whenReady().then(main).catch((error) => {
  console.error(error)
  app.exit(1)
})
```

进程退出路径不可靠，存在 CI 挂死风险：
1. 没有任何整体超时。若 Storybook 服务器无响应，`loadURL` 可能长时间不 resolve 也不 reject，`child.on('exit')`（见 capture-storybook.mjs:131）会一直等待，流水线卡死；
2. 未注册 `app.on('window-all-closed')`。窗口一旦因渲染崩溃等原因被关闭，macOS 上 Electron 默认不退出进程，同样导致挂死；
3. 出错时仅 `console.error(error)` 打印原始堆栈，缺少“哪个 story / 服务器地址是什么”这类可操作上下文。
建议加运行超时兜底与 window-all-closed 退出处理，并在错误日志中带上当前 story。

## 91. [bug] `scripts/sync-version.mjs:13`

```
.replace(/(<span id="releaseLabel">)v\d+\.\d+\.\d+/g, `$1v${version}`)
```

`BETA x.y.z`、`releaseLabel`、`stat-row` 这三条替换都没有对应的命中校验（见文件末尾只校验了 `dmg` 与 UA）。若页面结构/文案调整（例如 id 改名、`当前版本|最新发布` 换成别的词），对应 `replace` 会静默不匹配，页面上继续展示旧版本号，而脚本仍打印 PASSED——这类“发布页版本号与实际包不一致”正是本脚本唯一要防的问题。建议对每条规则统计命中次数，命中为 0 时报错退出。

## 92. [bug] `scripts/sync-version.mjs:32`

```
if (after !== before) {
    fs.writeFileSync(file, after)
```

逐文件“读→算→写”不是原子的：只要后续某个文件读取/写入失败（如上面提到的 ENOENT、磁盘/权限错误），前面已写入的文件不会回滚，仓库会处于“半同步”状态，而且末尾的一致性校验根本来不及执行。建议先对全部文件完成读取与内容计算，任一失败就直接退出且不写盘，再统一写入；整个主流程也应包一层 try/catch 输出友好错误信息。

## 93. [bug] `scripts/test-e2e-real.mjs:15`

```
const child = spawn(electronPath, ['.', `--data-dir=${dataDir}`, '--e2e-real'], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: electronEnv(),
})
```

缺少进程信号处理：脚本按 Ctrl+C（SIGINT）终止时，父进程退出但不会把信号转发给 spawn 出的 Electron 子进程，子进程会继续在后台跑真实模型调用（产生 API 费用）、并继续持有数据目录写入；同时 `spawn` 返回值未检查（`electron` 安装异常时 `electronPath` 可能为空字符串，仅靠 `'error'` 事件兜底，日志信息不足以定位）。建议加上 SIGINT/SIGTERM 转发，并在启动前校验 `electronPath`。

## 94. [bug] `scripts/test-e2e-real.mjs:20`

```
const timer = setTimeout(() => {
  console.error('[e2e-real] 超时')
  child.kill('SIGKILL')
}, 420_000)
```

420 秒的外层超时是被硬编码的魔法数字，且与各阶段内部的 `AbortSignal.timeout(180_000)`（`electron/e2e-real.ts` 共 4 个串行 AI 阶段）不匹配：4×180s = 720s > 420s，一个只是网络慢的合法运行会被外层 SIGKILL 误判为失败；同理 `scripts/eval-real.mjs` 用的是 600_000，两处数值各写各的，没有来源说明。建议提取为常量、允许通过环境变量覆盖，并在注释里说明它与内部单请求超时的关系（例如 `超时预算 = 阶段数 × 单请求超时 + 余量`）。

## 95. [bug] `scripts/test-packaged.mjs:12`

```
const appDir = fs
  .readdirSync('release', { withFileTypes: true })
```

`release` 目录不存在（全新 clone、CI 上未执行构建、或构建产物被清理）时，`fs.readdirSync('release')` 会直接抛出未捕获的 ENOENT 堆栈，下面精心准备的分拣提示 `请先运行 pnpm dist:mac` 永远不会被打印；同理 `flatMap` 里对 `dir` 的二次 `readdirSync` 若遇到目录被删/权限问题也会裸抛异常。作为 CI 入口脚本应保证「失败即给出可执行的建议」，建议对目录读取加保护。

## 96. [bug] `scripts/test-packaged.mjs:20`

```
.map((entry) => path.join(dir, entry.name)),
  )[0]
```

结尾直接取 `[0]`：electron-builder 做多 arch 构建时 `release/` 下会同时存在 `mac/`（x64）和 `mac-arm64/`，两个目录里都有同名 `.app`。`readdirSync` 的返回顺序不保证，可能挑到与当前机器架构不匹配的产物（在 Apple Silicon 上跑 x64 包靠 Rosetta 兜底、或在 x64 机器上跑 arm64 包直接崩），失败信息会与真实原因（选错产物）完全脱节，也可能让 CI 误报「产物是好的」。建议按 `process.arch` 优先筛选，并对多产物做显式处理。

## 97. [bug] `scripts/test-packaged.mjs:28`

```
const executable = path.join(appDir, 'Contents', 'MacOS', path.basename(appDir, '.app'))
if (!fs.existsSync(executable)) {
```

可执行文件名靠 `bundle 名 == CFBundleExecutable` 的假设推导。一旦 electron-builder 配置了 `mac.executableName`（或与 productName 不同、含空格），这里就会报「找不到可执行文件」，而产物本身其实是完整的，排查成本很高。建议以 `Contents/Info.plist` 的 `CFBundleExecutable` 为准，或退化为取 `Contents/MacOS/` 下第一个条目。

## 98. [bug] `scripts/test-packaged.mjs:44`

```
const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
const code = await new Promise((resolve) => {
  child.on('error', () => resolve(1))
  child.on('exit', (exitCode) => resolve(exitCode ?? 1))
})
```

错误诊断信息三处丢失：
1. `child.on('error', () => resolve(1))` 丢弃了 error 对象，spawn 自身失败（EACCES / ENOENT / 未签名被系统拒绝）与冒烟用例失败都输出 `FAILED (exit 1)`，CI 日志无法区分。
2. 超时走 `SIGKILL` 时 `exitCode` 为 `null`，被 `?? 1` 兜成 1，最终也只打印 `(exit 1)`，看不出是「卡死 120s 被杀」；被信号杀死同理。
3. `120_000` 是魔法数字，缺少「为什么是 120s（onnxruntime 首次加载/建索引耗时）」的说明，且超时与用例失败返回同一退出码。
另外 `kill` 只终结主进程，Electron 的 GPU/Renderer/Utility 子进程可能短暂残留，建议先发 SIGTERM 给进程组再兜底 SIGKILL。

## 99. [bug] `src/App.tsx:463`

```
backgroundViewRef.current = {
    mainView,
```

同上：渲染期写 ref。`backgroundViewRef` 被 `useTasks({ isJobVisible })` 读取来决定任务是否可见，渲染被 Suspense 丢弃/回退时 ref 已提前更新，会出现“视图还在旧值、任务已被判定为可见/不可见”的状态错乱。应改到 `useEffect(() => { backgroundViewRef.current = {...} }, [mainView, chapter?.id, book?.id])` 中赋值。

## 100. [bug] `src/App.tsx:609`

```
shelfActions.current = {
    appTheme,
```

在渲染函数体内直接写 ref（`shelfActions.current = {...}`）属于渲染期副作用。本文件里大量使用 `lazy()` + `Suspense`（BookCompose / SearchDialog / SettingsDialog 等），并发渲染下某次渲染可能被丢弃或重放，ref 却已经指向“从未 commit 的那一帧”的闭包，`useBookshelf` 通过 ref 调用到的 `resetChapterView` / `refreshBookmarks` / `notify` 可能捕获过期的 `chapter`/`setReaderStyle`。请把它挪到 `useEffect`（或 `useLayoutEffect`）里，符合“latest ref”惯例且对 StrictMode 双调用安全。

## 101. [bug] `src/App.tsx:1240`

```
.catch((error) => {
                if (previous) {
```

乐观更新回滚条件是 `if (previous)`：当书籍原本没有 `shelfStatus`（后端返回 `undefined`/空串）时，写请求失败后不会回滚，UI 会永久停留在用户点击后的状态，与 SQLite 中的数据不一致（书架/统计页显示的错误分组也可能被后续 `listBooks` 覆盖回来，造成“状态跳变”）。

建议无条件回滚到捕获值：`setBooks((current) => current.map((b) => (b.id === bookId ? { ...b, shelfStatus: previous as BookSummary['shelfStatus'] } : b)))`，或失败后直接调用 `handleBooksChanged()` 以服务端为准。

## 102. [bug] `src/global.d.ts:5`

```
api: ReadingApi
```

`api` 被声明为必选且非空，但实际运行时它只在 Electron 渲染进程且 preload 注入成功时才存在：`electron/preload.ts` 通过 `contextBridge.exposeInMainWorld('api', api)` 注入，而浏览器预览、Storybook、以及 `tsconfig.test.json` 覆盖的 node:test 环境里 `window.api` 可能是 `undefined`。当前声明会让 TS 认为它永远存在，调用点因此不会做判空——例如 `src/lib/bridge.ts` 里 `const api = window.api as unknown as Record<...>; api[property]` 在 `window.api` 未注入时会直接抛 `TypeError: Cannot read properties of undefined`（错误发生在用户交互链路而非启动期，难以定位）。建议将 `api` 声明为可选（`api?: ReadingApi`），并在 bridge 层集中做一次存在性校验并给出可读的降级提示（"主进程桥未就绪"），而不是让类型系统掩盖这个运行时前提。注意改为可选后需同步修正 stories 中直接赋值 `window.api` 的写法（可保留，赋值本身仍合法）以及 `bridge.ts` 的取值逻辑。

## 103. [bug] `src/main.tsx:17`

```
const root = document.getElementById('root')!
```

`root` 用了非空断言 `!`，但 `document.getElementById('root')` 完全可能返回 null（index.html 改动、模板未加载、Electron 加载了错误页面等）。一旦为 null，下面两个分支都会在 null 上抛 `TypeError: Cannot read properties of null`，且这个异常发生在 ErrorBoundary 之前，用户只会看到白屏、连兜底文案都没有。建议显式判空并提前 return（必要时写 document.body 或 console 提示）。

## 104. [bug] `src/styles/020-shell.css:19`

```
.topbar button,
.topbar select,
.topbar input {
  -webkit-app-region: no-drag;
}
```

`-webkit-app-region: drag` 会被后代元素继承，而这里只给 `button/select/input` 打了 `no-drag`。顶栏内实际存在非 button 的可交互/承载交互的元素，最典型的是 `TopBar.tsx` 里 `coreMode` 下的下拉菜单容器 `.topbar-more-menu`（`<div role="menu">`，见 220-code-verify.css:534）以及 `.topbar-more` 包裹层：这些 div 仍是拖拽区，导致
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

## 105. [bug] `src/styles/030-sidebar.css:85`

```
opacity: 0;
  transition: opacity 0.15s ease, background 0.15s ease;
}
.chapter-row:hover .chapter-delete,
.chapter-row.active .chapter-delete {
  opacity: 1;
}
```

删除按钮作为“破坏性操作”控件，这里只做了 `opacity: 0` 的视觉隐藏，存在两个问题：
1. `opacity: 0` 不会把元素移出命中测试与 Tab 焦点顺序，因此在没有后续覆盖的上下文中（本文件属于基础层，`275-recent-additions.css` 只是额外补丁），行尾那块不可见区域依然是可点击的删除触发区，容易误触；键盘用户 Tab 过去也只会看到一个“隐形的焦点框”。
2. 缺少 `:focus-within` 的可见性规则（对比 `.chapter-row:hover` 才显示），与 `275-recent-additions.css:38` 的预期不一致；同时本行 `.chapter-row.active .chapter-delete { opacity: 1 }` 已被 `275-recent-additions.css:46` 反向覆盖为 0，属于互相矛盾的死规则，建议统一收敛到本基础层。
建议：默认 `opacity: 0; pointer-events: none;`，并在 hover / focus-within 时同时恢复 `opacity: 1; pointer-events: auto;`。

## 106. [bug] `src/styles/040-reader.css:19`

```
.reader {
  height: 100%;
  overflow-y: auto;
  padding: 52px 58px 140px;
  scroll-behavior: smooth;
}
```

`overflow-y: auto` 会让 `overflow-x`（初始 `visible`）按规范被提升为 `auto`，因此只要正文里出现任何超宽元素（见下面 `.chapter-html table` / `pre` 的问题），整个阅读面板就会出现横向滚动条；而 `.reader-progress`、`.goal-toast`、`.auto-next-toast`、`.focus-exit` 都是相对 `.reader-wrap` 定位、并用 `left: 50%` 居中的，横向滚动后这些浮层的居中基准会随内容宽度偏移，出现“气泡跑到正文右侧/进度条不满宽”的错位。

另外 `scroll-behavior: smooth` 会作用于该容器的所有滚动，包括键盘 PageDown 与“打开书本恢复上次阅读位置”的程序化 `scrollTop` 赋值：滚动变成动画后，进度统计读到的往往是中间值，翻页手感也会明显迟滞。建议把横向滚动限制在表格/代码块内部（容器侧显式 `overflow-x: hidden` 或 `clip`），并将 smooth 只用于锚点跳转（由 JS 用 `scrollTo({behavior:'smooth'})` 指定），同时在 `prefers-reduced-motion: reduce` 下关闭。

## 107. [bug] `src/styles/040-reader.css:383`

```
.chapter-html pre {
  margin: 1.55em 0;
  padding: 16px 18px;
  overflow-x: visible;
  border-radius: 10px;
  background: #1e1c19;
  color: #e7e0d2;
```

`white-space: pre-wrap` 只对普通空格断行生效，对不含空白的超长 token（URL、base64 图片、长文件路径、连续数字）不会折行，此时 `overflow-x: visible` 会让代码块溢出到版心之外，并被 `.reader-wrap { overflow: hidden }` 直接裁掉。建议 `overflow-x: auto` 并把 `background`/`color` 换成项目已有的代码主题令牌（`--code-bg` / `--code-fg`，见 260-late-polish.css 中 `html.theme-night .code-block`），而不是硬编码暖黑配色。

## 108. [bug] `src/styles/040-reader.css:426`

```
.chapter-html th,
.chapter-html td {
  padding: 8px 12px;
  border: 1px solid var(--line);
  text-align: left;
  white-space: nowrap;
  text-indent: 0;
}
```

`white-space: nowrap` 对表头尚可接受，但对 `td` 单元格是危险的：EPUB/PDF 转出的表格正文常是中文长句，禁止换行会把表格宽度推到远大于 760px 版心，配合当前 `overflow-x: visible` 会造成内容被裁切或整屏横向滚动。建议将 `nowrap` 只用于 `th`，`td` 使用正常换行并配 `overflow-wrap: anywhere` / `max-width` 约束。

## 109. [bug] `src/styles/040-reader.css:578`

```
.selection-toolbar button:hover {
  background: rgba(255, 255, 255, 0.14);
}
```

工具条底色取 `var(--ink)`，而夜间主题下 `--ink: #e9e7e1`（浅色），此时 `rgba(255,255,255,0.14)` 的白色叠加几乎不可见，hover 反馈在夜间模式下丢失（按钮文字色 `--paper-2: #191c20` 在浅色底上仍可读，但视觉上与日间主题完全颠倒）。项目已有主题化的 `--hover` 令牌（010/260 中有定义），建议 `.selection-toolbar` 的背景与 hover 都改用主题变量（如 `--ink` 配 `--hover`，或专门的浮层底色令牌），而不是混用 `var(--ink)` + 硬编码 rgba。

同类问题还有 `.reader-help-backdrop` 的 `rgba(20, 16, 12, 0.06)` 遮罩：夜间主题下深色遮罩叠在深色背景上基本无效果，建议一并令牌化。

## 110. [bug] `src/styles/050-notes-panel.css:178`

```
.note-actions {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.note-card:hover .note-actions,
.note-card:focus-within .note-actions {
  opacity: 1;
}
```

`opacity: 0` 只是视觉上隐藏，按钮仍然参与命中测试（可被误点）并保留在 Tab 焦点序列中；同时“仅 hover/focus-within 才显示”意味着触控板/触屏（无 hover 状态）下这些操作永远不可见。建议隐藏时同时禁用指针事件，或改为始终可见但降低对比度。

## 111. [bug] `src/styles/050-notes-panel.css:291`

```
border-bottom: 1px dashed rgba(168, 74, 43, 0.4);
```

下划线颜色硬编码为主题一的赭红色（≈#a84a2b）。`html.theme-plain` / `html.theme-folio` 的 `--accent` 是蓝色 #2b4a63，wiki 链接文字会随主题变蓝而下划线仍是橙红，视觉割裂。应由 `--accent` 派生。

## 112. [bug] `src/styles/060-library.css:95`

```
.book-meta {
  display: flex;
  min-height: 2.7em;
  max-height: 3.2em;
```

**`.book-meta` 的 em 高度与继承的 line-height 不匹配，第二行 meta 会被裁切**

`body { line-height: 1.55 }`（见 010-foundation.css:134），此处未显式设置行高，因此行盒高度 = 10.5px × 1.55 ≈ 16.3px。两行标签加 5px 行间距约 37.6px，已超过 `max-height: 3.2em`（≈33.6px），叠加 `overflow: hidden` + `align-content: flex-start` 后第二行标签底部（含下伸部/边框）会被切掉半行，视觉上像渲染错位。同时 090-refinement.css:200 与 250-visual-upgrade.css:695 只改了 `font-size`（11px / 10px），而 min/max 是 em 单位，会随字号漂移，问题在各主题下不一致。

建议显式声明行高并按“行数×行高+间距”计算高度（如 `.book-body h3` 那样让 min-height 与 line-height 对齐），或直接用 line-clamp 控制为 2 行。

## 113. [bug] `src/styles/070-dialogs.css:13`

```
.modal {
  width: 530px;
  max-height: 86vh;
```

基础 `.modal` 只有固定 `width: 530px`，没有 `max-width`。而 `.modal-backdrop` 是 `inset: 0` 的 grid 居中容器且未开 `overflow`，一旦窗口宽度小于 ~530px（Electron 允许把窗口拖得很窄，或未来分屏/小尺寸窗口），弹窗两侧会被直接裁掉且无法滚动查看，确认/重命名等关键弹窗会丢失按钮。同文件内 `.stats-modal`、`.search-modal`、`.organize-modal` 都已用 `min()` / `max-width` 做了保护，这里属于遗漏。

## 114. [bug] `src/styles/070-dialogs.css:218`

```
border-color: var(--reader-accent);
```

`--reader-accent` 只在 `040-reader.css` 的 `.reader-wrap` 上声明，并非 `:root` 变量。而 `.weekly-item` 实际渲染在 `WeeklyReviewsView`/`Skeleton`（与 `Reader` 是兄弟节点，见 `App.tsx` 的 `mainView` 分支），根本不在 `.reader-wrap` 子树内。该自定义属性未定义 → `border-color` 在 computed-value 阶段失效，退化为 `currentColor`（墨色），hover/展开态的高亮边框既不是强调色也偏重，视觉反馈与设计意图不符。建议改用全局 token。

## 115. [bug] `src/styles/070-dialogs.css:301`

```
color: var(--reader-accent-strong);
```

同上：`--reader-accent-strong` 仅在 `.reader-wrap` 作用域内定义，而 `.stats-compare-delta` 位于 `StatsView`（`<main class="stats-view">`，非 reader 子树）。变量解析失败后 `color` 回退为继承色，环比“差值”与前后数值同色，完全失去强调语义。请改为 `--accent-dark`，或至少提供 fallback。

## 116. [bug] `src/styles/080-notes-library.css:112`

```
.notes-audit button:hover:not(:disabled) {
  border-color: var(--line-strong);
}
```

特异性冲突导致交互态视觉错乱：`.notes-audit button:hover:not(:disabled)` 的特异性为 (0,3,1)，高于 `.notes-audit button.is-active` 的 (0,2,1)，且 `:hover` 规则在前、`.is-active` 在后也无法生效（后者特异性更低）。结果是：鼠标悬停在“已选中”的审计筛选按钮上时，`border-color` 会被重置为 `--line-strong`，而 `background/color` 仍是 accent 值，出现“accent 背景 + 灰色边框”的半激活状态。对比同文件 `.tag-filter button:hover`（(0,2,1)）与 `.tag-filter button.is-active`（(0,2,1)）依靠书写顺序正确覆盖，这里的写法是不一致的。建议排除已激活项，或补齐激活态的 hover 规则。

## 117. [bug] `src/styles/080-notes-library.css:177`

```
.library-note-snippet {
  color: var(--ink-soft);
  font-size: 11.5px;
  line-height: 1.6;
}
```

卡片正文（摘要 / meta）缺少换行保护。这里的标题有 `text-overflow: ellipsis`，但 `.library-note-snippet`、`.library-note-meta` 允许换行却无法断行；本项目导入的 Readwise / Kindle / 网页剪藏内容经常包含长 URL 或无空格的英长串，会溢出按钮宽度。更关键的是 150-layout.css:202 已给 `.notes-library` 设置了 `overflow-x: hidden`，溢出的文字会被直接裁掉且无法横向滚动查看，表现为“内容静默丢失”。建议按 `.chapter-html a`（150-layout.css:181）的既有做法加上 `overflow-wrap`。

## 118. [bug] `src/styles/090-refinement.css:3`

```
:where(button, input, select, textarea, [role='button'], [tabindex]):focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset: 2px;
}
```

该焦点样式实际不生效：src/styles/250-visual-upgrade.css:9 用了**完全相同的选择器**并声明 `outline: none; box-shadow: var(--focus-ring)`，由于 090 在 250 之前加载（见 src/styles.css 的 @import 顺序），同特异性后者胜出，这里的 outline 被彻底取消。另外 `:where()` 把整条规则的特异性降到 (0,1,0)，后续任何 `.xxx:focus { outline: none }`（如 250-visual-upgrade.css:798 的 `.form-row textarea:focus`）都会压掉键盘焦点指示，属于可访问性隐患。建议：删除本块，把焦点环统一收敛到最终样式层（250/270），或改用不含 `:where()` 的写法以提升特异性，避免出现 outline 与 box-shadow 两套互相抵消的焦点方案。

## 119. [bug] `src/styles/090-refinement.css:40`

```
.workspace {
  grid-template-columns: 224px minmax(0, 1fr) 520px;
}
```

这条 workspace 栅格已被后续样式完全覆盖，且与现行布局结构不兼容：250-visual-upgrade.css:234 重写为 `232px minmax(0,1fr) 500px`，260-late-polish.css:305 又改成**四轨** `232px minmax(0,1fr) 6px var(--side-width,500px)`（多了 `.side-resizer` 拖拽列）。也就是说本文件的三轨声明（含下方 1200px 断点）是死代码，一旦后续文件被删除/调整，这里的三轨布局会让拖拽把手挤掉笔记列的一格宽度，导致列错位。建议移除或同步为四轨结构，并只保留一份权威定义。

## 120. [bug] `src/styles/090-refinement.css:452`

```
.library-note {
  border-left-width: 3px;
}
```

这段按笔记类型给左边界上色的规则完全失效：250-visual-upgrade.css:841 使用 **shorthand** `border-left: 1px solid var(--line)`，会同时把 width 重置为 1px、color 重置为 var(--line)；随后 845-853 又把所有 `kind-*`（含 condensed/point/summary/claim/question/highlight/thought）的 `border-left-color` 统一为 `var(--line)`。结果就是这里的 3px 彩色类型标识条不会渲染，读者再也看不出笔记类型差异。请确认这是有意取消（那本文件应删除该段，避免误导），还是回归缺陷（则需在 250 之后重新声明，并改用非 shorthand 或提高特异性）。

## 121. [bug] `src/styles/100-qa-echoes.css:3`

```
.qa-panel,
.feynman-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 18px 18px 20px;
}
```

两个面板共用“内部滚动由子元素承担”的模型：`.qa-panel` 有 `.qa-messages { overflow-y: auto }`，但费曼面板没有任何滚动容器（`.feynman-input` min-height 150 + 评分条 + 反馈 + covered/missing 列表 + 底部按钮很容易超过面板高度）。在固定高度的工作区第三列里，`min-height: 0` 会让内容被压缩或由外层裁剪，结果是自评结果与 `.feynman-result-actions`（保存/重测按钮）不可见、不可点，用户已输入的自评文本面临丢失风险。同时 `.feynman-input { resize: vertical }` 在无滚动容器的 flex 列中也会被回弹（flex-shrink 默认 1），用户手动拉高的行为实际不生效。

## 122. [bug] `src/styles/100-qa-echoes.css:116`

```
.qa-bubble {
  max-width: 94%;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: var(--white);
  color: var(--ink-soft);
  font-size: 12.5px;
  line-height: 1.7;
}
```

问答气泡缺少 `overflow-wrap`，长串不可断字符（AI 回答里的 URL、代码标识符、无空格书名/链接）会撑破气泡宽度并在 `.qa-messages`（只设 `overflow-y: auto`）里产生横向滚动，破坏 94% max-width 的排版意图。150-layout.css 已明确“宽内容应换行而不是出现横向滚动条”的处理原则（`.markdown pre/table/td` 有 `overflow-wrap: anywhere`），但纯文本段落不在覆盖范围内。由于 `overflow-wrap` 可继承，在气泡上加一次即可覆盖内部 `.markdown` 全部内容。

## 123. [bug] `src/styles/100-qa-echoes.css:153`

```
color: var(--ink-soft);
  font-size: 10.5px;
  line-height: 1.55;
  text-align: left;
}
```

引用条目（`.qa-citation`）通常显示书名/章节/本地来源路径，这些内容在本项目中经常是很长的连续字符串（EPUB/PDF 文件路径、无空格中文长标题），当前没有 `overflow-wrap`，会与右侧 `.qa-verify` 徽标一起溢出卡片边框。建议加换行或改用 `min-width: 0` + 省略号策略。

## 124. [bug] `src/styles/100-qa-echoes.css:462`

```
.echo-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: 14px;
  padding: 14px 0 8px;
}
```

固定双列且无任何断点：electron/ 中未搜到 `minWidth` 约束，窗口可被拖到很窄，此时 `width: min(1000px, 94vw)` 的模态里每列不足 300px，而 `.echo-current h3` 是 20px 衬线标题、`.echo-card-body` 还要做 3 行截断，可读性明显退化。项目其他样式表（如 090-refinement.css:414）已有 `@media` 断点约定，建议此处补窄屏单列回退。

## 125. [bug] `src/styles/100-qa-echoes.css:527`

```
.echo-card-title {
  display: block;
  margin-top: 3px;
  font-size: 13px;
  font-weight: 600;
}
```

跨书链接卡片标题没有限制溢出：`.echo-card-source` 有省略号处理，但标题为 `display: block` 且无换行/省略策略，遇到无空格长标题时会横向溢出 `.echo-side` 容器（该容器只有 `overflow-y: auto`）。建议 `overflow-wrap: anywhere`（或两行截断，与 `.echo-card-body` 的 line-clamp 保持一致风格）。

## 126. [bug] `src/styles/110-listen.css:13`

```
.listen-panel {
  width: min(780px, 94vw);
  max-height: 84vh;
```

`.listen-panel` 只有 `max-height: 84vh` + 纵向 flex，却没有自身的溢出保护：面板里除 `.listen-body` 外的 `.listen-head`、`.listen-engine-bar`、`.listen-engine-setup`、`inline-notice/inline-error`、`.listen-foot` 都是 flex item，纵向容器下 `min-height:auto` 会解析为 min-content 高度，因此它们不会被压缩（`.listen-body` 最多吃掉 `flex:1` 并收缩到 0）。当窗口高度较矮、或 `listen-engine-hint/listen-engine-compare/listen-engine-setup` 的提示文案换行较多时，这些固定块的高度之和就会超过 84vh，内容会溢出圆角背景之外且无法滚动（被裁掉的正是配置提示/错误信息这类关键文案）。建议给面板加 `overflow: auto`（或 `overflow-y: auto`）兜底，并把 `min-height: 0` 一并声明，避免依赖 `.listen-body` 收缩。

## 127. [bug] `src/styles/110-listen.css:23`

```
.listen-mini {
  position: fixed;
  left: 18px;
  bottom: 18px;
  z-index: 70;
```

`z-index: 70` 让常驻的迷你播放条压在多个模态层之上：`070-dialogs.css:6` 的遮罩是 50、同文件 1251 行是 60、`170-tasks-data.css:7` 是 55，而 140/180/210/230 等模态则是 80/200/210/220/230。结果是：朗读最小化后打开对话框类面板时，这条宽达 `min(620px, 100vw-36px)` 的固定条会盖住对话框左下角内容（常见为底部操作按钮），同时它自己又会被 80+ 的模态遮住——同一层级里出现两套互相矛盾的遮挡关系。建议统一整理 z-index 刻度（例如常驻播放条给 45，模态遮罩 ≥50，顶层面板 80+），或明确 `listen-mini` 与 `listen-backdrop` 不应共用 70。

## 128. [bug] `src/styles/130-ai-lab.css:140`

```
.lab-inline-source {
  grid-template-columns: 40px minmax(0, 260px);
  align-items: center;
}
```

硬编码 40px 标签列会在英文界面破版。`章节` / `书` 在 en.json 里被翻译成 `chapters` / `book`（src/lib/locales/en.json:702），10.5px 下 “chapters” 宽度约 45-50px，超过固定的 40px 轨道后标签会折行或挤压第二列，导致两个 inline source 行的输入框左边不再对齐。建议用内容自适应轨道，避免依赖中文字数。

## 129. [bug] `src/styles/130-ai-lab.css:221`

```
.lab-markdown .markdown {
  font-size: 13.5px;
  line-height: 1.8;
  color: var(--ink-soft);
}
```

AI 输出缺少长 token 换行保护。`.lab-chat-bubble`、`.lab-markdown .markdown`、`.compose-preview .markdown` 渲染的是模型返回的 Markdown，常含长 URL、连续英数字/ID、代码片段；而全局 `.markdown`（050-notes-panel.css:196、250-visual-upgrade.css:466）并没有 `overflow-wrap`，只有 `.note-group .markdown`（260-late-polish.css:66）单独加了。由于 `.lab-main` 只声明了 `overflow-y: auto`，按规范 `overflow-x` 会从 visible 变成 auto，超长不可断词会撑出横向滚动条或裁掉内容；`.lab-chat-bubble { max-width: 84% }` 也无法真正约束。建议在这里以及 `.lab-chat-bubble`、`.compose-preview .markdown` 统一补 `overflow-wrap: anywhere`。

## 130. [bug] `src/styles/140-compose-share.css:155`

```
.share-segmented button.active {
  background: var(--white);
  box-shadow: 0 2px 8px rgba(43, 39, 32, 0.08);
  color: var(--ink);
  font-weight: 600;
}
```

夜间主题（260-late-polish.css:519）下 `--white: #1d2126` 比分段容器 `--paper-3: #23272d` 更暗，而这里写死的暖黑阴影 `rgba(43, 39, 32, 0.08)` 在深色底上几乎不可见：选中态会变成“比轨道更深的凹陷”，与未选中项的区分度极低，比例/尺寸这类关键单选状态在深色主题下难以辨认。建议改用主题令牌表达选中态（例如深色下用 `--accent-soft` 背景或 `border-color`/`color` 强化），阴影统一走 `var(--shadow-sm)` 一类变量，而不是写死 rgba。

## 131. [bug] `src/styles/140-compose-share.css:184`

```
.share-field input:focus,
.share-field textarea:focus {
  border-color: var(--accent);
  outline: none;
}
```

全局焦点样式在 250-visual-upgrade.css:9 是用零特异度选择器实现的（`:where(button, input, …):focus-visible { outline: none; box-shadow: var(--focus-ring); }`）。本文件里凡是自带 `box-shadow` 的“选中态”规则（下面的 `.share-segmented button.active`、`.content-row.is-active`，特异度更高）都会把这条焦点环覆盖掉，导致键盘聚焦到“当前已选中的分段按钮 / 已选列表行”时完全看不到焦点框；而输入框这里又显式写了 `outline: none`，只剩 1px 边框变色，夜间主题（`--accent: #8fb4d8` vs `--white: #1d2126`）下对比不足。建议显式补 `:focus-visible` 复合阴影，例如：
```css
.share-segmented button.active:focus-visible,
.content-row.is-active:focus-visible {
  box-shadow: var(--focus-ring), 0 2px 8px rgba(43, 39, 32, 0.08);
}
```

## 132. [bug] `src/styles/140-compose-share.css:355`

```
.content-pager {
  position: sticky;
  bottom: 0;
  margin-top: 4px;
  padding: 8px 0 2px;
  background: var(--paper);
}
```

`ContentView.tsx` 中 `.content-pager` 是 `.content-list`（`display: grid; max-height: 68vh; overflow-y: auto`）的网格子项。网格项的 sticky 包含块是它自身的 grid area，而该行轨道高度等于分页器高度，没有可吸附的剩余空间，因此 `position: sticky; bottom: 0` 实际不会生效——翻页按钮仍会随列表滚出可视区，用户必须先把列表滚到最底才能翻页，与“常驻可见”的意图相悖。建议把分页器移到滚动容器之外（作为 `.content-list` 的兄弟节点），或将条目再包一层使分页器成为 flex/block 容器的直接子元素后再保留 sticky。

## 133. [bug] `src/styles/140-compose-share.css:564`

```
.version-diff-controls .ui-select {
  min-width: 300px;
}
```

`version-diff-modal` 只有 `width: min(980px, 96vw)` 且 `overflow: hidden`，本文件对 share/content 都写了窄屏 media query，唯独 diff 与 reading-summary 弹窗没有。这里给 select 写死 `min-width: 300px`，在窄窗口（Electron 用户拖窄侧栏/小屏）下会撑破 `.version-diff-controls` 并被弹窗 `overflow: hidden` 裁切，用户无法切换要对比的版本。建议改为 `min-width: min(300px, 100%)`，或补一条 `@media (max-width: 640px) { .version-diff-controls .ui-select { min-width: 0; width: 100%; } }`。

## 134. [bug] `src/styles/150-layout.css:3`

```
html,
body,
#root,
.app {
  max-width: 100%;
  overflow-x: hidden;
}
```

**`overflow-x: hidden` 会把同轴的 `overflow-y: visible` 计算为 `auto`，凭空制造 4 层嵌套滚动容器**

按 CSS Overflow 规范，一个轴为 `hidden`、另一个轴为 `visible` 时，`visible` 会被强制计算为 `auto`。这里对 `html / body / #root / .app` 同时声明 `overflow-x: hidden`，而这四个元素中 `.app` 在 010-foundation.css 里是 `height: 100%` 的 flex 容器，于是它们全部变成垂直滚动容器：

1. 与紧随其后的 `.topbar { overflow: visible; /* 更多菜单要向下展开 */ }` 意图冲突：向下展开的下拉菜单会成为 `.app`/`#root` 的可滚动溢出内容，触发一根多余的纵向滚动条（配合 010 的 `::-webkit-scrollbar { width: 12px }` 还会造成 12px 布局抖动），而不是干净地覆盖在正文之上；菜单贴右侧时其横向溢出仍会被 `overflow-x: hidden` 直接裁掉。
2. 多层 `overflow-y: auto` 会让 `position: sticky`/滚动位置、`scrollTop` 归零逻辑落在非预期的容器上，也削弱了滚动性能。

目标是「禁止横向滚动」时，现代 Chromium/Electron 更合适的写法是 `overflow-x: clip`：它不会把另一轴改写为 `auto`，也不会创建滚动容器。

## 135. [bug] `src/styles/150-layout.css:300`

```
.content-view {
  container-type: inline-size;
}
```

**`container-type: inline-size` 的副作用需要评估：布局包含块 + 层叠上下文 + 内在宽度归零**

`container-type: inline-size` 隐含 `contain: layout style inline-size`，带来三个容易被忽略的后果：

1. `.content-view` 成为绝对/固定定位后代的包含块。本文件同时给它加了 `overflow: hidden`，因此任何**未走 portal**、直接渲染在内容视图内的 `position: fixed/absolute` 浮层（工具提示、行内菜单等）都会被相对 `.content-view` 定位并被裁切。目前 `.ui-select-popover` 因 `createPortal` 到 body 而侥幸避开，但这个约束对后续新增浮层是隐式陷阱。
2. 包含块化会创建层叠上下文，`.content-view` 内部的高 `z-index` 元素（如 300）不再能与外部兄弟节点（如 `.confirm-backdrop` 220、topbar 浮层）按全局顺序竞争，可能出现浮层被遮挡。
3. inline-size 包含使 `.content-view` 的内在（min-content）宽度归零。若它被放进按内容撑开的 flex/grid 轨道中，会塌缩为 0 宽。

建议在此处补一行注释说明「内容视图内的浮层必须 portal 到 body」，并确认 compose/lab 视图为什么用 JS 的 `is-chapters-collapsed`/`is-rail-collapsed` 类而此处用容器查询——两种机制并存会让响应式行为难以预测。

## 136. [bug] `src/styles/160-relation-graph.css:228`

```
@media (max-width: 980px) {
  .relation-body {
    grid-template-columns: 1fr;
  }
```

**窄窗口下全屏布局拿不到响应式规则**：本媒体查询特异度只有 (0,1,0)，而后面 `.relation-view.is-fullscreen .relation-body { grid-template-columns: minmax(0, 1fr) 290px }` 是 (0,3,0)。于是当全屏窗口宽度 < 980px（分屏、小窗很常见）时，画布仍是双列，再叠加 `padding: 52px 24px 20px 92px`，留给关系图的实际宽度可能只剩 300~400px，几乎不可用。建议在全屏作用域内补一份响应式规则。

## 137. [bug] `src/styles/160-relation-graph.css:447`

```
.relation-node.role-victim .relation-node-dot {
  stroke: #5d5670;
  stroke-width: 2.5;
}
```

**victim 角色描边硬编码，与其他 victim 配色不一致**：这里写死 `#5d5670`，而 `.role-chip.role-victim` / `.relation-role.role-victim` 用的是 `var(--note-highlight)`。在 `html.theme-night` 下底色为深色、`#5d5670` 与背景对比极低，受害者节点在图中几乎认不出来；同时 `theme-warm` 的 `--note-highlight` 是 `#7c6478`，硬编码也无法跟随主题。

## 138. [bug] `src/styles/160-relation-graph.css:464`

```
.relation-view.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 170;
  display: flex;
  flex-direction: column;
  padding: 52px 24px 20px 92px;
  background: var(--paper);
  overflow: hidden;
}
```

**全屏时上方内容不可滚动且被裁切**：容器 `overflow: hidden`，而 head / meta / summary / plot-details / plot / key-roles 全部被设为 `flex: none`（不可收缩）。当窗口高度较小或“剧情简介”被展开（`.relation-plot` 文本较长、`relation-key-roles` 换行成多行）时，这些固定块会溢出容器并被 `overflow: hidden` 直接裁掉，`.relation-body` 被压缩到接近 0 高度，用户既看不到完整摘要也无法滚动，只能退出全屏。建议给这些块设置 `max-height` + `overflow-y: auto`，或允许它们 `flex: 0 1 auto; min-height: 0`。

## 139. [bug] `src/styles/160-relation-graph.css:591`

```
.relation-node:hover .relation-node-dot {
  stroke-width: 2.5;
}
```

**层叠顺序导致 hover 反而削弱选中态强调**：`.relation-node:hover .relation-node-dot` 的特异度是 (0,3,0)（伪类按类计算），与前面的 `.relation-node.is-selected .relation-node-dot{stroke-width:3}`、`.relation-node.role-killer .relation-node-dot{stroke-width:3}`、`.relation-node.role-detective{stroke-width:3}` 完全相同，而本规则位于文件更后处，因此当鼠标悬停在“已选中节点 / 凶手 / 侦探”节点上时，描边宽度会从 3px 缩回 2.5px，选中与关键角色的视觉强调在交互瞬间消失（且已配置 transition，会看到明显抖动）。建议把该 hover 规则上移到 is-selected/role-* 规则之前，或显式排除这些状态。

## 140. [bug] `src/styles/160-relation-graph.css:655`

```
.relation-canvas .react-flow__minimap-mask {
  fill: rgba(251, 248, 241, 0.66);
}
```

**夜间主题下的硬编码颜色**：`rgba(251, 248, 241, 0.66)` 是纸白色（接近 `--paper-2` 的浅色值）。项目存在 `html.theme-night` 暗色主题（见 260-late-polish.css，`--paper-2: #191c20`），此时小地图视口外的遮罩会变成一层近白色的蒙版盖在深色画布上，视觉上严重错误。请改用主题变量，例如 `color-mix(in srgb, var(--paper-2) 66%, transparent)`。

## 141. [bug] `src/styles/170-tasks-data.css:7`

```
z-index: 55;
```

`z-index: 55` 高于全局弹窗遮罩 `.modal-backdrop`（src/styles/070-dialogs.css 中为 50）。由于 `.modal-backdrop` 是 `position: fixed` 且带 z-index，它会形成独立层叠上下文，而本元素是根层级的兄弟节点，因此后台任务悬浮面板会渲染在 `role="dialog" aria-modal="true"` 的弹窗（如 PublishDialog，宽 880px 且右下区域正好被面板覆盖）之上，并且仍然可点击/可聚焦。这会破坏模态语义（焦点可逃逸到弹窗之外）、遮挡发布包弹窗右下角内容，且与 110-listen(70)/140-compose-share(80)/210-settings(200) 的层级约定不一致。建议降到遮罩之下（如 45），或在弹窗打开时隐藏任务中心。

## 142. [bug] `src/styles/170-tasks-data.css:66`

```
.task-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: var(--ink);
  font-size: 11.5px;
}
```

`.task-row-head` 只给 `em` 设了 `flex: none`，标题 `span` 没有 `min-width: 0` 与溢出处理。任务标题常带书名/章节名甚至抓取到的长 URL（web 导入），遇到不可断行的长 token 时会撑破行宽；而 `.task-center-panel` 因 `overflow-y: auto` 会使 `overflow-x` 计算值同样变为 `auto`，最终出现横向滚动条、面板宽度被内容顶开。建议明确约束标题为单行省略。

## 143. [bug] `src/styles/175-highlights-covers.css:190`

```
font-size: 11.5px;
  outline: none;
}
```

`outline: none` 无条件作用于该 input，而全局焦点环规则 `:where(button, input, ...):focus-visible`（090-refinement.css / 250-visual-upgrade.css）由于 `:where()` 特异度为 0，整条规则只有 (0,1,0)，会被这里的 (0,1,1) 覆盖。后续样式文件中没有任何针对 `.task-model-grid input` 的 `:focus` / `:focus-visible` 补偿规则（已确认只有 `.settings-body .task-model-grid` 容器规则），因此键盘用户在设置弹窗里切换这些模型输入框时完全没有焦点指示，违反 WCAG 2.4.7。建议删掉 `outline: none`，或显式补一个焦点态。

## 144. [bug] `src/styles/175-highlights-covers.css:219`

```
.ocr-resume > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

`.ocr-resume` 是 `display: flex`，而 `.ocr-resume > span` 只设了 `overflow/text-overflow/white-space`，没有 `min-width: 0`。flex item 的 `min-width` 默认是 `auto`，即不会收缩到内容（max-content）以下，所以长文件名（`ImportDialog.tsx` 中拼接的 `job.fileName` + 页码）不会出省略号，而是把右侧的「继续」按钮顶出容器、造成弹窗横向溢出。对照同文件 `.reader-mark-quote` 已经写了 `flex: 1; min-width: 0`，这里应保持一致。

## 145. [bug] `src/styles/180-pdf-xhs.css:102`

```
.pdf-canvas-wrap {
  position: relative;
  display: flex;
  flex: 1;
  align-items: flex-start;
  justify-content: center;
  overflow: auto;
```

滚动容器 + `justify-content: center` 是经典的“起始侧溢出不可滚动”问题：当放大倍率使 `.pdf-canvas`（`flex: none`，尺寸由 JS 内联设置）宽于 `.pdf-canvas-wrap` 时，页面会向左右两侧均分溢出，而滚动原点在最左侧，左侧超出部分被裁切且无法通过滚动到达，用户只能看到页面右半部分。横版 PDF 页或高倍缩放时必现。建议用 `safe center`（Chromium 115+）或改为在画布上使用 `margin-inline: auto` 实现居中。

## 146. [bug] `src/styles/180-pdf-xhs.css:156`

```
.xhs-kicker {
  margin: 0 0 5px;
  color: var(--accent);
  font-family: var(--mono, monospace);
```

`--mono` 这个自定义属性在整个仓库中从未定义（`010-foundation.css` 里定义的是 `--font-mono: 'SFMono-Regular', Menlo, Consolas, monospace`），因此 `var(--mono, monospace)` 永远走 fallback，得到浏览器通用等宽字体，项目设计的字体栈完全失效。同样的问题存在于 `.xhs-pager`、`.xhs-thumb span`、`.xhs-coverage strong`、`.sidebar-bookmark em`。建议全部改为 `var(--font-mono, monospace)`（保留 fallback 以防令牌缺失）。

## 147. [bug] `src/styles/180-pdf-xhs.css:164`

```
.xhs-head h2 {
  margin: 0;
  font-family: var(--serif, serif);
  font-size: 28px;
```

`--serif` 同样未定义（项目令牌是 `--font-serif: 'Songti SC', 'STSong', 'Noto Serif CJK SC', 'SimSun', Georgia, serif`），这里与下方 `.xhs-empty strong` 都会退化为浏览器默认 serif，中文标题将无法命中宋体族，跨平台渲染不一致。建议改为 `var(--font-serif, serif)`。

## 148. [bug] `src/styles/180-pdf-xhs.css:314`

```
.xhs-warnings {
  margin: 0 0 16px;
  padding: 10px 12px;
  border-left: 3px solid var(--accent);
  background: rgba(168, 74, 43, 0.06);
}
```

这里用硬编码的赭红色 `rgba(168, 74, 43, 0.06)` 做背景，而文字颜色取 `var(--accent)`：在 `theme-plain`/`theme-folio` 下 accent 是蓝色（#2b4a63），暖红底色与蓝字冲突；在 `html.theme-night`（`010/260-late-polish.css` 定义了 `color-scheme: dark`、`--paper: #15171a`）下，6% alpha 的浅色暖调叠在深底上几乎不可见，警告块失去视觉分区。同文件的 `.library-demo-banner` 已使用主题化写法，建议保持一致：用 `--warn` 令牌配合 `color-mix`。

## 149. [bug] `src/styles/190-map-flow.css:93`

```
.map-stage .react-flow__edge.map-edge.is-dim {
  opacity: 0.035;
}
.map-stage .react-flow__edge.map-edge:hover {
  opacity: 0.9;
}
```

被置灰（is-dim）的边仍然是可交互的：基础规则给了 `pointer-events: visibleStroke` + `cursor: pointer`，而 `.is-dim` 只降低 opacity（0.035，几乎不可见）。更糟的是 `:hover { opacity: 0.9 }` 与 `.is-dim` 特异度相同（均为 0,4,0）却写在后面，因此鼠标划过一条“已被过滤掉”的边时，它会突然跳到 0.9 不透明并可被点击，导致用户选中一个自己看不见的元素。建议 dim 时禁用命中测试，或让 hover 不覆盖 dim。

## 150. [bug] `src/styles/190-map-flow.css:109`

```
.map-stage .react-flow__minimap {
  border: 1px solid var(--line);
  border-radius: 9px;
  box-shadow: 0 6px 18px rgba(43, 39, 32, 0.08);
  overflow: hidden;
}
.map-stage .react-flow__minimap-mask {
  fill: rgba(251, 248, 241, 0.66);
}
```

硬编码浅色值会让夜间主题失效。项目的夜间主题（src/styles/260-late-polish.css 中 `html.theme-night`）只覆盖 CSS 变量，没有针对 react-flow 的逐条覆盖；这里 `fill: rgba(251, 248, 241, 0.66)` 是近乎白色的遮罩，在 `--paper: #15171a` 的深色底上会给缩略图盖上一层亮白纱，`rgba(43, 39, 32, …)` 阴影在深色背景上也基本不可见。另外同样的字面量还以 `maskColor` 传给了组件（内联 fill 属性优先级低于本规则，两处取值实际重复维护），建议统一改为变量派生，并让组件侧也使用变量。

## 151. [bug] `src/styles/190-map-flow.css:506`

```
.note-card {
  content-visibility: auto;
  contain-intrinsic-size: auto 180px;
}
```

`content-visibility: auto` 会同时带来 layout/style/paint containment，注释中“滚动、定位和 focus 不受影响”的结论并不成立：(1) NoteCard.tsx:129 与 ListenPanel.tsx:211 都对这类元素调用 `scrollIntoView({ behavior: 'smooth', block: 'center' })`，屏幕外条目此时只有 `contain-intrinsic-size` 的估值（180px/48px），渲染后高度变化会引起滚动位置跳动、目标条目无法真正居中；(2) paint containment 会裁剪卡片内超出盒子的绝对定位子元素（角标、悬浮菜单、tooltip）。建议只对确实很长且不做程序化定位的列表使用，或对当前高亮/激活项显式恢复 `content-visibility: visible`。

## 152. [bug] `src/styles/200-manual-onboarding.css:141`

```
font-size: 13px;
  line-height: 1.85;
}
```

`.manual-content` 上设置的 `font-size: 13px / line-height: 1.85` 对实际正文无效：`Markdown.tsx` 会把渲染结果包在 `<div className="markdown">` 里，而 `.markdown` 自身声明了 `font-size`/`line-height`（`050-notes-panel.css:196` 为 13.5px/1.8，`250-visual-upgrade.css:466` 又覆盖为 13px/1.75）。子元素自身的声明优先于从父级继承的值，因此手册真正的排版节奏始终是 1.75，这里的 1.85 是死代码。建议补一条针对内层 `.markdown` 的规则。

## 153. [bug] `src/styles/200-manual-onboarding.css:192`

```
.manual-content pre {
  padding: 12px 14px;
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper-2);
}
```

本文件的 `pre` 相关规则在手册里基本不会生效：`Markdown.tsx` 用 `CodeBlock` 接管了所有代码围栏（`user-manual.md` 中有多处 ```bash / ```text），实际 DOM 是 `.markdown .code-block .code-block-body > pre`，而 `220-code-verify.css:92-123` 的 `.markdown .code-block pre`（特异性 0,2,1,1 高于本文件的 `.manual-content pre`）把 `padding`、`border-radius`、`background`、`font-size` 全部重置为 `0 / transparent / inherit`，并且它加载顺序也在本文件之后。结果是这里想要的“细边框圆角代码块”永远看不到。若确实要手册内的代码块样式不同，应直接作用于 `.code-block` 外壳。

## 154. [bug] `src/styles/200-manual-onboarding.css:210`

```
.manual-content th,
.manual-content td {
  padding: 7px 9px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}
```

表格边框与列宽不符合本文件的设计意图：`150-layout.css:168` 的 `.markdown th, .markdown td { border: 1px solid var(--line) }` 与这里特异性相同（0,1,1），但它用的是 `border` 简写，而这里只写了 `border-bottom` 长写，因此上/左/右三条边线仍会保留，手册表格会显示成完整网格而非“只有行分隔线”。另外 `150-layout.css:120` 的 `.markdown table { table-layout: fixed }` 未被覆盖，`user-manual.md:151` 那张“供应商 | Key | Base URL | 说明”4 列表会被强制等宽（每列约 205px），长说明列被压得很窄。

## 155. [bug] `src/styles/210-settings-plan.css:188`

```
.reading-plan-modal {
  width: min(700px, 94vw);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
```

该 modal 是 `flex-direction: column` + `overflow: hidden`，但只有 `.modal-footer` 设置了 `flex: none`。基础样式 `.modal-head`（070-dialogs.css:605）没有 `flex: none`，`.reading-plan-summary`、`.reading-plan-controls` 同样默认可收缩。在窗口高度较小时（基础 `.modal` 的 max-height:86vh 与内部 43vh 列表叠加），这些区块会被 flex 压缩、内容溢出后被 `overflow: hidden` 直接裁掉且无法滚动查看（统计卡片、筛选控件可能看不见）。建议给非滚动区块加 `flex: none`，并让 `.reading-plan-days` 用 `flex: 1; min-height: 0` 自适应剩余高度，替代固定 `max-height: 43vh`。

## 156. [bug] `src/styles/220-code-verify.css:130`

```
@media (prefers-color-scheme: dark) {
  .code-block {
    --code-bg: #1d1b18;
```

深色主题策略与项目实际机制冲突，且存在重复定义：
1) 本项目的深色主题是由 `html.theme-night`（src/styles/260-late-polish.css:519-559）驱动的，并且 `:root` 里显式声明了 `color-scheme: light`（010-foundation.css:43）。而这里用 `@media (prefers-color-scheme: dark)` 判断的是**操作系统**主题，与用户在本应用内选择的主题无关：当系统是深色、但用户在应用内选了 theme-plain / theme-warm 等浅色主题时，正文/弹窗仍是浅色，代码块却变成近黑 #1d1b18，形成明显的视觉割裂（反之亦无法通过 media query 关闭）。
2) 该 media query 只覆盖了 `--code-*`/`--hljs-*`，但同一深色块内仍然引用浅色主题变量的规则未被覆盖，例如 `.code-block .hljs-deletion { color: var(--danger) }`（#9d3b30）和 `.code-block-action:focus-visible` 的 `var(--accent)` 55% 半透明描边，在 #1d1b18 底色上对比度都不足。
3) 这 12 个变量与 260-late-polish.css 中 `html.theme-night .code-block` 的取值逐行重复，是两处真值来源，后续改配色极易只改一处。

建议：删除本文件中的 `prefers-color-scheme` 代码块配色块，统一由 `html.theme-night` 提供；若确实要支持“跟随系统”，请在 :root 层用 `@media (prefers-color-scheme: dark)` 切换整套主题变量（含 --danger/--accent/--white 等），并把代码块调色板抽成单一来源（如 `tokens.css` 里的一组 `--code-*` 定义）。

## 157. [bug] `src/styles/220-code-verify.css:492`

```
top: 8px;
  right: 8px;
  z-index: 2;
  display: flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.15s ease;
```

图片操作按钮容器只用 `opacity: 0` 隐藏，未同时关闭命中测试：
1) `.reader-image-actions` 定位在图片右上角（top/right 8px），子 `<button>`（见 src/lib/enhance-images.ts 里注入的“复制图片/理解图片”）在 `opacity: 0` 状态下依然是可点击、可 Tab 聚焦的元素。用户点击/双击图片右上角时会被这两个不可见按钮吞掉事件，出现“点了没反应”或误触发 AI 理解图片（涉及 provider 调用与成本）。
2) `@media (hover: none)` 分支里把 `opacity` 直接置为 1，触屏/触控板场景下按钮常驻，会永久遮挡图片右上内容，而不是按需显示。

建议：默认 `visibility: hidden; pointer-events: none;`，仅在 `:hover` / `:focus-within`（以及 hover:none 场景）恢复 `visibility: visible; pointer-events: auto;`。注意 `visibility` 可与 opacity 一起过渡，不会破坏聚焦可达性（`:focus-within` 时先可见）。

## 158. [bug] `src/styles/230-pdf-inline.css:137`

```
.reader-image-status {
  max-width: 220px;
  overflow: hidden;
```

`max-width`、`overflow`、`text-overflow` 对非替换内联元素（这里是 `<span className="reader-image-status">`，见 Reader.tsx:1158）不生效，只有 `white-space: nowrap` 生效。当前是否能截断完全取决于父容器是否为 flex/grid（使子项被块化）；一旦父级改成普通文本行，长状态文案就不会被截断，而是不换行地撑破工具栏布局。建议显式声明 display 使截断可靠。

## 159. [bug] `src/styles/230-pdf-inline.css:335`

```
border-top: 1px solid var(--line);
  background: var(--sheet, #fffdf8);
```

`--sheet` 在渲染进程样式里根本没有定义（仅出现在 `docs/user-manual.html`、`scripts/build-manual.mjs`、`src/lib/blog-export.ts`），所以这里永远回退到 `#fffdf8`。项目存在 `html.theme-night` 深色主题（260-late-polish.css:519，`color-scheme: dark`，`--paper-2: #191c20`），届时标注编辑面板会是刺眼的近白色块，且文字沿用 `--ink` 深色 → 对比度极差。请改用主题令牌。

## 160. [bug] `src/styles/240-bookshelf.css:37`

```
position: absolute;
  top: 64px;
  right: 16px;
```

`top: 64px` 是对 `.pdf-toolbar` 高度的硬编码假设。工具条本身是 `flex-wrap: wrap`（180-pdf-xhs.css），窗口变窄时它会换行成 2~3 行、高度超过 64px，此列表面板就会压在工具条上并因 `z-index: 6` 遮挡“上一页/缩放/关闭”等按钮；另外 `.pdf-viewer` 为 `overflow: hidden`，`max-height: 62%` 没有扣除 64px 的顶部偏移，条目多时列表底部可能被裁掉且无法滚动到末尾。建议把面板改为相对内容区（`.pdf-canvas-wrap`）定位，或按工具条实际高度布局（flex/变量）。

## 161. [bug] `src/styles/240-bookshelf.css:47`

```
background: var(--sheet, #fffdf8);
  box-shadow: 0 14px 40px rgba(30, 26, 20, 0.18);
```

`--sheet` 在本项目的渲染进程主题里从未定义（只在 docs/user-manual.html、src/lib/blog-export.ts 这类独立导出 HTML 中存在，见 010-foundation.css / 260-late-polish.css 的令牌表），因此这里永远回落到硬编码的 `#fffdf8`。在 `html.theme-night`（--paper #15171a / --white #1d2126）下，标注列表面板会变成刺眼的近白色浮层，与 `.pdf-viewer` 的 `var(--paper)` 背景严重脱节；同一条 `box-shadow` 也写死了浅色值。建议改用主题令牌（或把 `--sheet` 补进各主题定义）。

## 162. [bug] `src/styles/240-bookshelf.css:88`

```
.pdf-annotation-list-item:hover {
  border-color: var(--accent);
}
```

hover 规则里的 `border-color` 是四边简写，会把左边 3px 的标注颜色条一起覆盖掉。由于 `.pdf-annotation-list-item:hover`（0,2,0）与 `.is-green`/`.is-blue`（0,2,0）特异度相同且书写在后面，鼠标悬停时 yellow/green/blue 的语义色全部变成 `--accent`，用户无法分辨标注颜色，移开后颜色又跳回来（视觉抖动）。建议只覆盖非左侧的三条边。

## 163. [bug] `src/styles/240-bookshelf.css:334`

```
.xhs-save-bar {
  position: sticky;
  bottom: -32px;
  margin: 0 -32px -32px;
```

负值 `bottom` 的 sticky：吸底约束矩形会向下扩展 32px，导致该栏被滚动容器（`.xhs-modal { overflow: auto; padding: 32px }`）裁掉底部 32px —— 栏高约 16+按钮+16，未滚到底部时主按钮下半部分会被切掉不可见/难点中。同时 `-32px` 在 3 处硬编码与弹窗 padding 强耦合（180-pdf-xhs.css 一旦调整 padding 就错位），并且缺少 `z-index`，与其它带定位的兄弟元素（如 z-index 更高的浮层）可能互相遮挡。

## 164. [bug] `src/styles/250-visual-upgrade.css:9`

```
:where(button, input, select, textarea, [role='button'], [tabindex]):focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
```

焦点环实现有可访问性缺陷：`:where()` 的特异性为 0，而级联是逐属性判定的——`outline: none`（无任何竞争声明）一定会生效，但 `box-shadow: var(--focus-ring)` 会被任何自带 box-shadow 的可聚焦元素覆盖。本文件内的 `.primary-button { box-shadow: var(--shadow-sm) }` 就是典型例子（其他层里带阴影的按钮同理），结果是这些元素键盘聚焦时既没有 outline 也没有焦点环，完全看不到焦点位置。此外 box-shadow 在 Windows 高对比（forced-colors）模式下不绘制，也会被 `overflow:hidden` 祖先裁切。

建议：对自带阴影的组件显式叠加阴影，并补 forced-colors 回退。

## 165. [bug] `src/styles/250-visual-upgrade.css:890`

```
@media (hover: none) {
  .note-card .note-actions,
  .chapter-delete {
    opacity: 1;
  }
}
```

触屏兜底不完整，实际无效：`275-recent-additions.css`（在本文件之后加载）把 `.chapter-rename, .chapter-delete` 设为 `pointer-events: none`，并用更高特异性的 `.chapter-row.active .chapter-delete/.chapter-rename { opacity: 0; pointer-events: none }` 覆盖本条规则。因此在无 hover 设备上：当前章节行的删除/重命名按钮依旧不可见（特异性不足），非当前行的按钮即便 opacity 恢复为 1 也因 `pointer-events: none` 而无法点击。同时这里漏掉了 `.chapter-rename`。

建议：在触屏分支同时恢复 opacity 与 pointer-events，并覆盖 `.chapter-row.active` 组合选择器。

## 166. [bug] `src/styles/260-late-polish.css:175`

```
.note-group .note-actions {
  flex-wrap: nowrap;
}
```

笔记卡片位于可拖拽的窄侧栏（最窄 340px），这里强制 `flex-wrap: nowrap`，加上上文 `.note-actions` 的 `margin-left: auto`、以及本文件给 `.text-button` 统一的 `white-space: nowrap` + `min-height: 24px`，操作按钮组既不能换行也不能收缩，在“删除/编辑/复制”等按钮较多或中/英/德多语言文案较长时会直接溢出卡片宽度，撑破卡片或与卡片 padding 重叠被裁掉。建议在窄宽度下允许收缩并给出省略/图标化降级方案。

## 167. [bug] `src/styles/260-late-polish.css:304`

```
.workspace {
  grid-template-columns: 232px minmax(0, 1fr) 6px var(--side-width, 500px);
}
```

`--side-width` 是一个纯像素轨道，而 `sideWidth` 在 App.tsx 中可被拖到 720px 并持久化到 localStorage（`reading-notes-side-width`），同时本文件仅提供 1200px 一档断点。当用户手动展开侧栏（App 的自动收起只在跨过 1150px 阈值的那一刻触发一次）或窗口较窄时，固定轨道总和最大可达 `232 + 6 + 720 = 958px`，`minmax(0, 1fr)` 的阅读区会被压缩到接近 0，甚至整体溢出容器产生横向滚动/内容被裁。建议给该轨道加视口上限。

## 168. [bug] `src/styles/260-late-polish.css:310`

```
.side-resizer {
  position: relative;
  z-index: 3;
  cursor: col-resize;
  background: transparent;
}
```

拖拽分隔条存在两个可访问性/健壮性问题：1) 轨道仅 6px 宽，且实际可见线只有 2px，命中区偏小，很难稳定抓住；2) 没有 `touch-action: none`，触摸板/触控设备上 `pointerdown` 后浏览器可能把手势判定为滚动并触发 `pointercancel`，而 App.tsx 的 `startSideResize` 只监听了 `pointerup`（没有 `pointercancel`），一旦中断 `document.body` 上的 `cursor`/`userSelect` 内联样式与 `pointermove` 监听会残留泄漏。CSS 侧至少应声明 `touch-action: none` 并用透明伪元素扩大命中区。

## 169. [bug] `src/styles/270-deep-components.css:76`

```
.modal-footer-actions > .small,
.import-actions > .small,
.publish-actions > .small,
.share-preview-actions > .small {
  height: 28px;
}
```

本文件把 `.backup-actions` 纳入了统一按钮高度（32px）规则，但下面这一组「`.small` 收敛到 28px」的规则漏掉了 `.backup-actions`。实际 DOM 中确实存在这种组合（`SettingsDialog.tsx:1055`、`WebDavPanel.tsx:192/195` 都是 `ghost-button small`），于是设置/WebDAV 面板里的 small 按钮仍是 32px，而导入、发布、分享弹窗里同规格的 small 按钮是 28px，与本文件「同高、不参差」的收口目标相悖。

## 170. [bug] `src/styles/270-deep-components.css:82`

```
.import-actions,
.publish-actions,
.share-preview-actions {
  flex-wrap: wrap;
  row-gap: 8px;
}
```

上面的收口给 `.backup-actions > button` 统一了高度，却没有像 `.import-actions/.publish-actions/.share-preview-actions` 一样允许换行。`WebDavPanel.tsx:191-205` 的 `.backup-actions` 里同时放了两个按钮 + 一个密码 input，设置面板宽度较窄时不会换行而是被压缩/溢出。建议一并纳入换行组。

## 171. [bug] `src/styles/270-deep-components.css:537`

```
.sk-note-title {
  height: 16px;
}
```

`.sk-note-title` 被裸类重复定义：这里（第 537 行）会把上面第 374 行的 `height: 15px` 全局覆盖成 16px，影响到的不只是本注释所述的「笔记栏加载」，还包括 `Skeleton.tsx:144` 里 `.library-note-top` 中的笔记骨架标题。按上下文意图（与 `.sk-note-card` 双列紧凑卡片同形）应当作用域收敛，否则后续任何人修改这一段的 16px 都会静默改变另一个视图的骨架高度。

## 172. [bug] `tests/pdf-viewer-smoke.js:32`

```
const canvas = viewer.querySelector('canvas')
  await waitFor(() => canvas && canvas.width > 100, 'PDF 画布渲染')
```

`canvas.width > 100` 这个断言实际上是恒真的：HTML canvas 元素的 `width` IDL 属性默认值就是 300（高度默认 150），而 `PdfOriginalView.tsx` 里 canvas 节点是无条件渲染的，只有真正渲染完成后才会被赋值为 `Math.floor(viewport.width * ratio)`。因此这个 `waitFor` 会在 PDF 还没渲染、甚至渲染失败时立刻通过，起不到“等待渲染”的作用，也让后面的结果字段 `canvas: \`${canvas.width}x${canvas.height}\`` 可能打印出 300x150 的假数据。建议改成等待渲染 effect 写入的内联样式（首次渲染才会设置 `style.width`），并在谓词里重新查询节点，避免拿到已卸载的旧引用。

## 173. [bug] `tests/pdf-viewer-smoke.js:34`

```
const error = viewer.querySelector('.inline-error')
  if (error) throw new Error(error.textContent)
```

两处问题：1）渲染失败是异步的（`doc.getPage`/`render` 抛错后才 `setError`，`.inline-error` 才挂载），这里只查一次，大概率查不到，真正的渲染异常会漏报，最终以“缩放超时”之类的误导性信息失败；2）`new Error(error.textContent)` 在文案为空时会抛出空错误信息，难以定位。建议把 inline-error 检查并入等待谓词，一旦出现立即抛出真实文案（带兜底）。

## 174. [bug] `tests/pdf-viewer-smoke.js:38`

```
const beforeWidth = canvas.style.width
  const zoomIn = [...viewer.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === '放大')
```

缩放校验用 `canvas.style.width !== beforeWidth` 有两个隐患：1) 若上一步的“渲染完成”判定没有真正等待首帧（见上一条），`beforeWidth` 会是空字符串 `''`，那么放大后只要 style 被写入就判为“缩放生效”，实际只证明了渲染发生过，没证明倍率变化；2) 只要 `viewport.width` 取整后与放大前相同（`Math.floor` 截断 + 极小步长 0.1，窄容器下差值可能不足 1px），断言就会误报超时。建议同时校验倍率文案 `.pdf-zoom` 从 100% 变化。

## 175. [bug] `tests/pdf-viewer-smoke.js:38`

```
const beforeWidth = canvas.style.width
```

基线宽度可能在“首次渲染尚未发生”时采集（此时 `canvas.style.width` 为 `''`），随后的首次渲染本身就会写入宽度，于是 `waitFor(() => canvas.style.width !== beforeWidth)` 会在没有点击放大的情况下也成立，缩放断言变成假阳性。此外断言里复用了外层的 `canvas` 引用，若 React 重渲染替换了节点会一直读到旧值导致超时。建议在确认首次渲染完成后再采集基线，并在谓词里重新查询节点（或直接断言 `.pdf-zoom` 文本从 100% 变为 110%）。

## 176. [bug] `tests/pdf-viewer-smoke.js:42`

```
await waitFor(() => canvas.style.width !== beforeWidth, 'PDF 缩放生效')
```

与上一条配套：等待条件应同时包含倍率文案变化，否则在宽度取整无变化的场景下会误超时；另外该处直接访问 `canvas.style`，若 canvas 为 null 会抛 TypeError 而不是可读的失败信息。

## 177. [bug] `tests/ui-smoke.js:3`

```
const assert = (condition, message) => {
    if (!condition) throw new Error(message)
  }
```

tests/ui-smoke.js 缺少测试基础设施：100+ 断言共享同一 throw，失败时没有步骤序号、当前视图、DOM 或 URL 状态；顶层没有 finally 关闭弹窗或还原设置；数据构造也没有隔离临时库、清理逻辑，且 createNote 与 saveLabArtifact 串行造成 IPC 开销。建议引入 step 包装器、结构化失败信息、finally 清理；显式断言临时或 demo 环境，批量写数据并控制总超时。

## 178. [bug] `tests/ui-smoke.js:94`

```
const planDialog = await waitFor(() => document.querySelector('.reading-plan-modal'), '打开阅读计划')
  await waitFor(() => planDialog.querySelectorAll('.reading-plan-day').length > 0, '生成阅读计划')
```

这里把容器节点缓存后用于后续轮询/断言（同样的写法还有 `podcastPane.querySelector('.lab-result .lab-markdown')`、`xhsModal.querySelector('.xhs-coverage')`、`settingsModal.textContent`、`organizeModal.querySelectorAll`、`importModal.querySelector`）。React 组件在异步数据回来时若发生卸载重挂（key 变化、modal 重渲染），缓存的引用会变成游离节点，`querySelectorAll` 永远返回 0，表现为“等待超时”而不是真实缺陷，极难排查。建议每轮从 `document` 重新查询，或在轮询前加 `assert(document.contains(planDialog), '弹窗已重渲染，引用失效')`。

## 179. [bug] `tests/ui-smoke.js:139`

```
await window.api.deleteContent(trashItem.id)
```

tests/ui-smoke.js 多处直接假设 API 返回值结构：saveLabArtifact、openBook、deleteContent、getSettings、getReadingPlan 可能返回 undefined、空对象或字段缺失，脚本直接取 .id、.done.length、qwenTtsVoiceA 会抛 TypeError，把保存失败变成崩溃。建议统一校验返回值和必要字段，失败时抛出带接口名或响应结构的错误；将手写轮询抽为 waitForAsync。

## 180. [bug] `tests/ui-smoke.js:248`

```
const unnamedButtons = [...document.querySelectorAll('button')].filter(
    (button) => !button.textContent.trim() && !button.getAttribute('aria-label') && !button.getAttribute('title'),
  )
  assert(unnamedButtons.length === 0, `${unnamedButtons.length} 个按钮没有可访问名称`)
  const imagesWithoutAlt = [...document.images].filter((image) => !image.alt)
```

这两处无障碍全量扫描过宽，容易产出误报：① `!image.alt` 会把 `alt=""`（WCAG 推荐的装饰图写法）判成缺失 alt；② 按钮只认 `textContent`/`aria-label`/`title`，忽略 `aria-labelledby`、包裹的 `<span>` 文本之外的 `value`，且遍历的是全 document，包含隐藏容器/已卸载面板里的按钮。返回值里的 `a11yViolations: a11y.violations.length` 也统计了全部等级，而断言只卡 critical/serious，读数容易误导。建议：alt 检查改为 `!image.hasAttribute('alt')`，按钮检查限定在当前可见视图（`offsetParent !== null`）并纳入 `aria-labelledby`，返回对象里改为记录 seriousViolations 数量。

## 181. [bug] `tests/ui-smoke.js:405`

```
assert(previewNoteButton, '笔记编辑没有 Markdown 预览入口')
```

`previewNoteButton` 只做了存在性断言却从未点击，下一行直接 `waitFor(() => document.querySelector('.note-editor-preview'))`。也就是说“Markdown 预览入口”这条链路实际上没有被验证：若预览是按需开启，这里会挂到超时并报出误导性的“笔记 Markdown 预览”失败；若预览默认开启，那这个按钮断言没有覆盖任何行为。应在等待预览前显式 `previewNoteButton.click()`（或注释说明预览默认展开、并改为点击切换）。

## 182. [bug] `tsconfig.json:8`

```
"strict": true,
```

仅开启 `strict` 对本项目的核心风险面仍不够：`shared/` 与渲染层里大量处理来自 SQLite 行记录、AI provider JSON 响应、EPUB/Readwise/Kindle 导入解析的索引访问与可选字段，`obj[key]` 返回类型仍被推断为非 undefined，越界/缺字段时会在运行时抛出并可能导致用户笔记、章节草稿的写入被静默截断。建议在 `strict` 基础上补充 `"noUncheckedIndexedAccess": true`（数组/Record 索引返回 `T | undefined`）与 `"exactOptionalPropertyTypes": true`（区分“缺字段”与“显式 undefined”，对 IPC 载荷合并、sync merge 逻辑尤其有效）。可先在本文件开启并逐项目修复，注意 `tsconfig.node.json` 需同步开启以免主进程漏检。

## 183. [bug] `tsconfig.test.json:4`

```
"types": ["node", "vite/client"],
```

环境上下文混用风险：本文件 extends ./tsconfig.json，而基线是为渲染进程准备的（lib 含 "DOM"、"DOM.Iterable"，types 为 vite/client）。此处再叠加 "node"，并把 "electron"（主进程）与 "src"（渲染进程）同时纳入 include，会让两种互斥的运行环境在同一份 program 里同时可见：
- 主进程代码里误写 `window`/`document`/`localStorage`（如 electron/ 下的 IPC handler、SQLite/导入模块）在本配置下不会报错，但主进程运行时没有这些全局对象，属于运行时才暴露的崩溃；
- 渲染进程代码里误用 `process.env`/`Buffer`/`__dirname`/`require` 同样能通过这里（打包进 dist-electron 后由 esbuild 静默 polyfill 或留空），但 renderer 在 contextIsolation/sandbox 下实际取不到，属于 Electron IPC 边界隐患。
注意 tsconfig.node.json 已用 `lib:["ES2022"]`（无 DOM）正确约束了 electron/shared，因此同一批源码在两套上下文里被检查，测试这套的宽松结果容易掩盖真实问题。建议把跑在 node:test 的主进程/共享层测试交给独立的 node 上下文配置（例如 extends tsconfig.node.json，仅 include "tests"），本文件只负责需要 DOM 的 src/组件测试。

## 184. [performance] `package.json:41`

```
"@breezystack/lamejs": "^1.2.7",
```

依赖位置错误导致安装包体积无谓膨胀：`@breezystack/lamejs` 与 `highlight.js` 只在渲染进程被引用（`src/lib/audio-export.ts`、`src/lib/highlight.ts` 的动态 import），由 Vite 打包进 `dist/`。但它们被声明在 `dependencies` 中，electron-builder 会把这两个包（及其 node_modules 内容）再完整复制一份进 app.asar，等于同一份代码被打进安装包两次；同时这也与本工程其余渲染端库（react/mermaid/zod 等均放在 devDependencies）的约定不一致。建议把这两项移到 `devDependencies`，`dependencies` 只保留被 esbuild external 出去、运行时需从 node_modules 解析的包。

## 185. [performance] `scripts/pdf-ocr.swift:115`

```
let scale: CGFloat = 2
        let width = max(1, Int(bounds.width * scale))
        let height = max(1, Int(bounds.height * scale))
```

渲染位图尺寸无上限，存在 OOM 风险。固定 `scale = 2` 直接乘上 mediaBox 点数，大幅面页面（工程图/长图，如 4000×3000 pt）会生成 8000×6000 的 RGBA 位图（单页约 190 MB），再叠加 `rep.cgImage` 与 Vision 内部副本，很容易被系统 kill；由于整个 PDF 是单进程顺序 OCR，进程被杀会导致前面已 OCR 并打印的页面全部作废（调用方按非 0 退出码直接 reject）。建议按最长边上限（例如 2000~2600 px）反算 scale，把 width/height 都做 clamp；Vision 的识别精度也远高于该像素需求，clamp 不会带来质量损失。

## 186. [performance] `scripts/run-tests.mjs:23`

```
for (const entry of entries) {
  const outfile = path.join(outDir, entry.replace(/\.ts$/, '.cjs'))
  await build({
```

约 90+ 个测试入口被串行 `await build()`，每个都是独立、无依赖的 bundle 任务，串行执行会让 `npm test` 的构建阶段耗时线性放大（esbuild 本身支持并发）。同时构建失败时 esbuild 抛出的错误没有带上是哪个 entry，只会以未处理的 Promise rejection 形式打印堆栈，定位困难。建议用 `Promise.all`（必要时限制并发）并包装错误信息。

## 187. [performance] `src/App.tsx:210`

```
document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
```

拖拽调宽存在两个问题：
1) `onMove` 每次 pointermove 都 `setSideWidth`，会触发整个 App 子树（ChapterList / Reader / NotesPanel / TaskCenter…）重渲染，拖动时明显掉帧。宽度只是 `--side-width` CSS 变量，建议拖拽过程中直接写 DOM（`workspaceRef.current.style.setProperty('--side-width', ...)`），`onUp` 时再落到 state；或用 `requestAnimationFrame` 合并。
2) 监听器没有随组件卸载清理，也没有 `pointercancel` 分支；一旦指针在窗口外释放（Electron 中拖到标题栏/另一窗口），`pointermove`/`pointerup` 与 `body.style.cursor/userSelect` 会残留，页面文本长期无法选中。建议改用 `event.currentTarget.setPointerCapture` + 增加 `pointercancel` 并保存/恢复 body 原有样式。

## 188. [test] `scripts/shots/lab.js:0`

```
await d(3500);
```

【固定延时导致的脆弱性】900 / 900 / 500 / 3500 这些毫秒数是硬编码的经验值（魔法数字），假定“页面/流程一定在这个时间内完成”。在 CI 机器负载波动、AI 运行（“双人播客”需要真实跑一次生成）耗时不定时，3500ms 很可能截到 loading 中间态；反之在快速环境下又白白拉长整个 shots 套件时间。

建议：改为轮询等待可观测的完成条件（目标节点出现、运行状态类名变为 done、文本不再为 loading），并设置超时上限；等待逻辑抽成共享 helper 供 scripts/shots/ 下其他脚本复用。

## 189. [test] `tests/ui-smoke.js:1`

```
(async () => {
```

整个冒烟脚本的 IIFE 没有任何 try/catch：所有断言都只抛一句中文 message，一旦失败错误会以 renderer 侧的 Promise rejection 形式穿透到主进程 `executeJavaScript`，日志里既没有失败发生在哪一步（当前视图/上一步操作），也没有堆栈与 DOM 现场，定位成本很高。建议包一层 try/catch，用 `currentStep` 变量记录最近一步，失败时输出「步骤 + 断言信息 + `document.body` 关键类名列表」后再抛出，同时保证非零退出码可被 CI 读取。

## 190. [test] `tests/ui-smoke.js:35`

```
const shell = await waitFor(() => document.querySelector('.app'), '应用外壳')
  assert(Boolean(shell), '应用没有渲染')
```

`waitFor` 在超时前必然返回真值，因此紧随其后的 `assert(Boolean(shell), ...)` 永远成立，是恒真断言，给了“已校验渲染”的错觉。同类问题还有 `assert(Boolean(active), '方向键没有选中结果')`、`assert(wechatButton, '划线入口没有微信读书导入')`、`assert(xhsPreview, '小红书图文没有生成预览图')`——这些值都来自 `waitFor`。另外脚本从未校验 `window.api` 是否注入，第一次 `window.api.listBooks()` 若 preload 失败会抛出 “Cannot read properties of undefined”，与真实原因无关。建议删除恒真断言，改为断言 `waitFor` 结果的具体属性，并在开头显式检查注入。

## 191. [test] `tests/ui-smoke.js:80`

```
showAll.click()
      await delay(200)
```

用固定 `delay` 代替条件等待是典型的竞态来源：这里假定 200ms 内顶栏已重渲染出全部入口，但 `topNav('知识地图')`、`.compose-view` 挂载、`.chapter-item` 刷新都依赖渲染耗时；慢速 CI（脚本总预算仅 120s，超时即被 SIGKILL，日志只剩“超时”二字）会随机失败。同类还有 `await delay(100)`、`await delay(250)`（划词高亮落库）、`chapterItems[1].click(); await delay(350)`、`await delay(60)`（地图搜索）。建议一律换成基于状态的 `waitFor`（例如等待顶栏出现“知识地图”按钮、等待 `.reader article` 内容变化、等待 `listChapterMarks` 数量增加），并核对所有 waitFor 最坏耗时之和是否小于 harness 超时。

## 192. [test] `tests/ui-smoke.js:385`

```
const firstChapter = document.querySelector('.chapter-item')
  if (firstChapter) {
    firstChapter.click()
    await delay(350)
  }
```

两处章节切换都是「条件跳过 + 固定 delay(350)」的软断言：① `if (chapterItems.length > 1)` / `if (firstChapter)` 在不满足时静默跳过，后续 `.note-card`、`.chapter-html p` 之类的断言仍可能通过（读到的是上一个章节的残留 DOM），实际覆盖被悄悄削弱；② 靠 `delay(350)` 而不是等待状态落库，存在真实竞态——后面紧接着 `openBook(book.id)` 取 `noteChapterId` 来校验笔记写库，如果阅读进度是防抖保存的，`currentChapterId` 可能仍是上一章，导致 `chapterNotes.some(...)` 报「笔记编辑没有写入数据库」的假故障。建议断言章节数并 waitFor 正文/进度真正切换完成（例如轮询 `window.api.openBook` 的 `currentChapterId` 等于期望章节）。

## 193. [other] `browser-extension/popup.js:22`

```
if (includeSelection && selection.trim()) params.set('selection', selection.trim().slice(0, 20000))
```

两处问题：1) `20000` 是与业务相关的硬编码上限，直接内联在表达式中，缺乏说明且难以调整，建议抽成带注释的常量（如 `MAX_SELECTION_LENGTH`）并与 ThinRead 侧接收协议的限制保持一致；2) 该上限按字符数截断，但 `URLSearchParams.toString()` 会对非 ASCII 做百分号编码——中文一个字 3 字节 → 9 个字符，20000 个汉字会生成约 18 万字符的 URL。`thinread://` 通过外部协议处理器以命令行参数传给 Electron，极易触碰 Chrome/操作系统对 URL 或 argv 的长度限制（macOS ARG_MAX 约 256KB），表现为静默打开失败或参数被截断，属于潜在数据丢失。建议按编码后字节数限制（并预留 headroom），超长时改为“先由扩展把选区写入本地/由主进程按引用读取”的方案。

## 194. [other] `scripts/build-manual.mjs:154`

```
const embedded = source
  .replace(/\n## 目录\n[\s\S]*?(?=\n## )/, '\n')
  .replace(/\]\(features\//g, '](manual/')
```

这段去除目录的 replace 目前是死代码：`docs/user-manual.md` 全文没有 `## 目录` 小节（已核对，第一小节即 `## 1. 先看这里`），所以永远不匹配。同时该正则本身很脆弱——要求标题前必须有 `\n`、必须严格是二级标题且字面为「目录」、其后还必须存在另一个 `\n## `，否则若目录被放到文末或改名（如「内容索引」）就会静默失配，把整段目录带进内嵌手册。建议删除，或改为按标题列表显式过滤并在未命中时输出提示。

## 195. [other] `scripts/dev.mjs:6`

```
const build = spawn(process.execPath, ['scripts/build-electron.mjs'], { stdio: 'inherit' })
const buildCode = await new Promise((resolve) => build.on('exit', resolve))
```

构建子进程缺少 `error` 事件处理，且 Promise 只监听 `exit`：
1. 如果 `spawn` 失败（如脚本路径不存在、权限问题），Node 只会在子进程上 emit `'error'`，不会 emit `'exit'`，这个 `await` 会永远挂起，`dev` 命令表现为“无输出卡死”。
2. `['scripts/build-electron.mjs']` 是相对路径，依赖执行时的 cwd（从其他目录运行 `node .../scripts/dev.mjs` 会 ENOENT）。同样第 32 行的 `electron spawn('pnpm', ['exec','electron','.'])` 里的 `'.'` 也依赖 cwd。
建议同时监听 `error` 与 `exit`，并用 `fileURLToPath(import.meta.url)` 派生脚本目录以保证路径稳定。

## 196. [other] `scripts/dev.mjs:10`

```
const vite = spawn('pnpm', ['exec', 'vite', '--port', '5173', '--strictPort'], { stdio: 'inherit' })
```

`vite` 子进程没有任何健壮性保护：
1. 未监听 `'error'`（`pnpm` 不在 PATH 时是未捕获异常，脚本直接以堆栈崩溃）。
2. 未监听 `'exit'`/`'close'`：若 vite 因为 `--strictPort` 端口被占用而立刻退出，下面的轮询仍会白等满 60×300ms≈18 秒才报错，而且报错原因会被掩盖成“没有按时启动”。
3. 更危险的假阳性：若 5173 上跑的是**另一个**服务（返回 200），`response.ok` 会判定“已就绪”，随后启动的 Electron 指向一个错误的 dev server。建议监听 vite 退出并中断轮询，同时校验响应内容（如包含 vite 注入的入口脚本）而不是只看 `response.ok`。

## 197. [other] `scripts/dev.mjs:15`

```
const response = await fetch('http://localhost:5173')
    if (response.ok) {
```

`fetch` 没有超时（AbortSignal），也没有 `res.body?.cancel()`：
1. 若 5173 上存在一个接受连接但不响应（或响应极慢）的进程，`await fetch` 会长时间挂起，整个 60 次重试循环形同虚设，脚本卡死在启动阶段。
2. 只要服务返回非 200（如 404），响应体不会被消费，长跑循环中会泄漏大量 socket，可能耗尽文件描述符。
建议 `fetch(url, { signal: AbortSignal.timeout(1000) })` 并显式 `await response.body?.cancel()` 或 `response.text()`。

## 198. [other] `scripts/dev.mjs:43`

```
process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
```

信号处理注册得太晚：从构建开始到 dev server 就绪（最长约 18 秒）这段时间内没有 `SIGINT`/`SIGTERM` 处理，此时中断脚本只终止父进程，已经启动的 vite 会成为孤儿进程继续占用端口；同时 `shutdown` 内也没有幂等保护，理论上可被重复触发。
建议把 `process.on('SIGINT'|'SIGTERM')` 提到脚本最前面，并用一个 `let shuttingDown = false` 做幂等标记。

## 199. [other] `scripts/eval-real.mjs:15`

```
const child = spawn(electronPath, ['.', `--data-dir=${dataDir}`, '--eval-real'], {
```

这里默认把评测进程指向用户“线上” userData 目录，与同类的 `test-e2e-real.mjs`（`main.ts` 里 `isRealE2e` 分支会 `mkdtempSync` 到临时目录）不一致：`--eval-real` 在 `main.ts` 里直接 `initSettings(dataDir)` + `runRealEval(dataDir)`，会读取真实设置里的 API Key 并调用真实模型（产生 token 费用），同时把 `eval-real-<时间戳>.json` 写进用户真实数据目录且不清理。另外 `electronPath`（异常安装时可能不是字符串）与 `dataDir` 是否存在都没有前置校验，`spawn` 同步抛错不会被 `child.on('error')` 捕获。建议：默认使用临时目录（或要求显式设置 `THINREAD_DATA_DIR` 才允许跑真实数据），并在 spawn 前校验 `typeof electronPath === 'string'` 与 `fs.existsSync(dataDir)`，给出明确错误信息。

## 200. [other] `scripts/shots/compose.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='成书')?.click();await d(1400);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

硬编码中文 UI 文案 + 选择器范围过宽，两处都会导致脚本失效：
1) `'成书'` 是 i18n key（src/lib/locales/en.json 映射为 "Compose"），切到英文界面后 `textContent.trim()==='成书'` 永远匹配不到，脚本静默走偏（见上一条问题）。
2) `document.querySelectorAll('button')` 在全 DOM 范围内匹配第一个同名按钮，可能命中对话框/引导弹层里的同名按钮（OnboardingDialog、SearchDialog 都有「成书」文案）；tests/ui-smoke.js:539 是限定在 `.topbar button` 内的。建议限定作用域并兼容双语文案，或改用稳定的 data 属性选择器。

## 201. [other] `scripts/test-ui-pdf.mjs:17`

```
const imported = spawnSync(electronPath, ['.', `--data-dir=${dataDir}`, `--import=${fixture}`, '--store'], {
  cwd: root,
  stdio: 'inherit',
  env: electronEnv({ THINREAD_HEADLESS: '1' }),
})
```

`spawnSync` 是同步阻塞调用，这里没有传 `timeout`/`killSignal`：PDF 导入链路会走 Swift 子进程（`electron/ai/lab.ts`、`scripts/pdf-render.swift`）等外部进程，一旦卡住整个 `pnpm test:ui:pdf` 会无限期挂起，CI 只能靠外层 job 超时兜底。另外当 Electron 二进制启动失败或被信号杀掉时 `imported.status === null`，脚本会静默 `process.exit(1)`，既没有 `imported.error` 也没有 `imported.signal`，排障时看不出是“导入断言失败”还是“进程根本没起来”。建议加超时并区分失败原因。

## 202. [other] `scripts/test-ui-pdf.mjs:29`

```
['.', `--data-dir=${dataDir}`, `--exec-file=${path.join(root, 'tests', 'pdf-viewer-smoke.js')}`, '--dump-dom'],
```

与同目录的 `scripts/test-ui.mjs:37` 相比，这里缺少 Linux 下的 `--no-sandbox`。Chromium sandbox 在 Linux（尤其 CI 容器中以 root 运行或内核未开启 user namespace）会导致 Electron 直接启动失败，于是本用例在 Linux 上会以难以理解的崩溃退出；同一个仓库里两个 UI 脚本行为不一致也是隐性维护成本。注意上面 `spawnSync` 导入阶段同样需要（`main.ts` 仍会初始化 app/Chromium）。

## 203. [other] `scripts/test-ui-pdf.mjs:40`

```
clearTimeout(timer)
fs.rmSync(dataDir, { recursive: true, force: true })
```

临时目录清理不具备幂等/健壮性：1) 从 `mkdtempSync` 到最后一行 `rmSync` 之间若发生异常（`spawn` 参数校验抛错等）或用户 Ctrl-C（SIGINT），`reading-notes-ui-pdf-*` 会永久残留在系统临时目录；2) 用 `'exit'` 而非 `'close'` 事件，Electron 的 GPU/渲染子进程可能仍在写 dataDir，Windows 下 `fs.rmSync` 抛 `EBUSY/EPERM` 会让脚本以未捕获异常退出，反而掩盖了真实的测试退出码 `code`；3) 失败时立即删掉目录也丢掉了 SQLite 现场，不利于复现。建议用 try/finally 收口，并在失败分支保留目录、打印路径。

## 204. [other] `scripts/test-ui.mjs:17`

```
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-ui-'))
const axePath = path.join(root, 'node_modules', 'axe-core', 'axe.min.js')
```

`dataDir` 在资源前置校验之前就创建了：当 axe-core 缺失走 `process.exit(1)` 时，`fs.rmSync(dataDir, ...)` 位于文件末尾不会被执行，系统临时目录会残留 `reading-notes-ui-*` 空目录（多次失败运行会不断堆积）。建议把 `mkdtempSync` 延后到所有前置校验之后，或用 try/finally 统一清理。

## 205. [other] `scripts/test-ui.mjs:19`

```
const smokePath = path.join(root, 'tests', 'ui-smoke.js')
```

缺少对 `smokePath`（tests/ui-smoke.js）的存在性校验：下面 `fs.readFileSync(smokePath)` 若文件缺失/不可读会直接抛出未捕获的 ENOENT 异常，脚本以堆栈信息终止，既不像 axe-core 分支那样给出可操作的中文提示，也会泄漏已创建的 `dataDir`（清理逻辑在文件末尾，异常时不会执行）。建议与 axePath 一样先校验并给出明确提示。

## 206. [other] `scripts/test-ui.mjs:44`

```
const timer = setTimeout(() => {
  console.error('[ui-smoke] 超时，结束 Electron 进程')
  child.kill('SIGKILL')
}, 120_000)
```

超时处理不完整：1) 定时器回调只 kill 不 resolve，若 Electron 主进程已退出而 'exit' 事件因异常场景未派发（或子进程卡死在不可中断状态），Promise 永不 resolve，脚本会一直挂住；2) SIGKILL 只作用于直接子进程，Electron 的 GPU/renderer/zygote 等派生进程可能残留；3) 120_000 为硬编码超时，CI 上不同机器速度差异大，建议支持环境变量覆盖。

## 207. [other] `scripts/test-ui.mjs:57`

```
clearTimeout(timer)
fs.rmSync(dataDir, { recursive: true, force: true })
```

清理逻辑没有放在 finally 中，且未处理外部中断：1) 若 `await` 之前的任何同步调用（如 writeFileSync 磁盘写入失败）抛错，`dataDir` 会泄漏；2) 用户在 CI/本地按 Ctrl-C 时脚本直接退出，Electron 子进程成为孤儿进程继续运行，临时目录也不会删除。建议用 try/finally 包裹子进程执行与清理，并注册 SIGINT/SIGTERM 处理器先行 kill 子进程。

## 208. [other] `src/styles/050-notes-panel.css:427`

```
padding: 3px 6px;
  outline: none;
}
```

`outline: none` 会覆盖 090-refinement.css 中零特异性的全局 `:where(...):focus-visible { outline: 2px solid ... }` 焦点环，而这里又没有提供 `:focus` / `:focus-visible` 替代样式，键盘用户在窄面板里完全看不到当前焦点在哪一个比例选择框上。

## 209. [other] `src/styles/120-knowledge-map.css:343`

```
.chapter-row:hover .chapter-rename,
.chapter-row.active .chapter-rename,
.part-row:hover .chapter-rename {
  opacity: 1;
}
```

重命名按钮默认 `opacity: 0`，仅在 `.chapter-row:hover`、`.chapter-row.active`、`.part-row:hover` 时显现，缺少键盘态与容器 `:focus-within` 分支。全局 `button { cursor: pointer }` 与 `:focus-visible` 轮廓规则（010-foundation.css / 090-refinement.css）在这里都被 `opacity: 0` 吞掉——轮廓随元素一起不可见，键盘用户 Tab 到该按钮时看不到任何控件，也容易造成“焦点凭空消失”。触屏设备同样无法触发 hover 揭示。

## 210. [other] `src/styles/150-layout.css:349`

```
.ui-select-trigger:hover {
  border-color: var(--line-strong);
}
```

**自定义控件的键盘焦点不可见，且与 `.ui-checkbox` 的处理不一致**

`.ui-select-trigger` 定义了 `:hover`、`[aria-expanded='true']`、`:disabled`，但没有任何 `:focus-visible` 样式；同时 `.ui-select-option:focus-visible` 与 `:hover` 共用一条规则并显式 `outline: none`，焦点反馈只剩 `background: var(--paper-3)` 这一处背景变化。对一个 `--paper-2/--paper-3` 低对比配色的纸面主题来说，仅靠背景变化很难满足 WCAG 2.4.7（焦点可见），键盘用户在下拉列表里几乎无法定位当前项。

同文件的 `.ui-checkbox:focus-visible` 已经给出了 `outline: 2px solid color-mix(...)` 的正确范式，这里应保持一致。

## 211. [other] `src/styles/200-manual-onboarding.css:235`

```
.manual-toc { display: none; }
```

窄窗口下用 `display: none` 直接删掉了整个 `.manual-toc`，而“搜索章节”输入框（`ManualView.tsx:54`）也在该 aside 内：一旦 Electron 窗口宽度 ≤860px，用户既无法按章节跳转也无法搜索，近千行的手册只剩线性滚动，且 `aria-label="手册目录"` 的导航地标连同控件一起从可访问性树中消失。建议改为折叠为横向滚动条/下拉，或在正文上方渲染一份目录，而不是彻底移除。

## 212. [other] `src/styles/200-manual-onboarding.css:293`

```
border-bottom: 1px solid var(--line);
  opacity: 0.68;
```

未激活步骤用 `opacity: 0.68` 整体降透明度，会把 `.onboarding-steps p`（12px，`color: var(--muted)` #6f6a5e，落在 `--paper-2` #fcfbf7 上）的有效对比度从约 5.3:1 进一步拉到约 3.9:1，低于 WCAG AA 对正文要求的 4.5:1；同时 `opacity` 会为每个 `li` 建立层叠上下文，无谓增加合成开销。建议保留不透明度只作用于编号/图标，或直接用更浅的文字色变量表达“未完成”状态。

## 213. [other] `src/styles/260-late-polish.css:451`

```
.note-tags-input:focus {
  border-color: var(--line-strong);
}
```

`outline: none` 去掉了默认焦点环，而 `:focus` 仅把边框从 `--line` 改为 `--line-strong`。在夜间主题下这对应 `#2b3037 → #3b414a`，几乎不可辨识，键盘用户无法确认焦点是否落在标签输入框上（WCAG 2.4.7 / 2.4.11）。此外这里用 `:focus` 而非 `:focus-visible`，鼠标点击也会触发。建议改用 `--accent` 边框或加 box-shadow 焦点环。

## 214. [other] `src/styles/275-recent-additions.css:3`

```
.book-grid {
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
}
```

注释写的是“1080 宽度下”，但这条规则并没有包在任何媒体查询里。由于 `src/styles.css` 中 275 是最后加载的一层，同特异性（0,1,0）下它会覆盖 `250-visual-upgrade.css:865` 在 `@media (max-width: 1200px)` 里设定的 `minmax(280px, 1fr)`，等于把响应式收窄规则彻底作废；在更窄的容器（分栏、小窗口，内容宽度 < 340px）里 `auto-fill + minmax(340px, 1fr)` 至少仍会生成一条 340px 的轨道，造成书架横向溢出。

建议加上媒体查询并使用百分比兜底：

## 215. [other] `tests/pdf-viewer-smoke.js:16`

```
let pdfButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '原版 PDF')
```

这次全局 `document.querySelectorAll('button')` 查找在当前实现下永远不会命中：「原版 PDF」入口只渲染在 `Reader.tsx` 的 `.reader-more-menu` 内（菜单未展开时 DOM 里根本没有该按钮），查看器标题处的「原版 PDF」是 `<strong>` 不是 button。因此这个变量初始恒为 undefined，属于死分支；而且用全局范围按文案匹配 button 一旦将来出现隐藏/重复节点（例如菜单常驻 DOM 或 `aria-hidden` 副本）会点到不可见元素，导致后续 `.pdf-viewer` 等待超时且原因难定位。建议直接限定作用域，并与下方菜单查找复用同一个 helper。

## 216. [maintainability] `.github/ISSUE_TEMPLATE/bug_report.yml:34`

```
- type: textarea
    id: expected
    attributes:
      label: 期望行为
    validations:
      required: true
```

bug_report 缺少「相关模块 / 影响面」结构化字段，与同目录 feature_request.yml 不一致（后者有 `area` dropdown）。目前只有 version/system 两个自由文本框，维护者无法按模块（导入/阅读器、笔记/读薄、成书/导出、同步、AI 工作台…）做统计与自动路由；更关键的是没有字段标识「是否可能造成本地数据丢失或 SQLite 损坏」——而数据丢失是本项目最高优先级。若报告人只在自由文本里描述，高危数据问题容易被当作普通 UI bug 排队。

建议至少补两项：一个 `area` dropdown（与 feature_request.yml 选项保持同一套模块划分），一个 `impact` dropdown 或 checkbox 明确「是否涉及数据丢失/文件损坏」。

## 217. [maintainability] `.github/ISSUE_TEMPLATE/feature_request.yml:17`

```
- type: textarea
    id: proposal
    attributes:
      label: 你希望怎么改
```

`proposal`（你希望怎么改）作为功能请求的核心字段却是可选的，提交者完全可以只描述问题而不给出任何方案就提交成功，后续维护者需要反复追问，降低了模板本身的价值。建议与 `problem` 一样标记为必填。

## 218. [maintainability] `.storybook/preview.tsx:38`

```
{ value: 'folio', title: 'Folio · theme-folio' },
          { value: 'plain', title: 'Plain · theme-plain' },
          { value: 'warm', title: 'Warm · theme-warm' },
          { value: 'default', title: 'Default · :root' },
          { value: 'cycle', title: '自动轮换全部主题' },
```

工具栏主题列表与应用真实主题集合不同步：`shared/types.ts` 中 `ReaderStyle['theme']` 是 `'paper' | 'plain' | 'warm' | 'folio' | 'night'`（`SettingsDialog.THEME_OPTIONS` 也提供「夜间」），而这里只列了 folio/plain/warm/default。`src/styles/260-late-polish.css` 已有 `html.theme-night` 规则块，导致 Storybook 无法预览夜间主题。此外这些值是硬编码的，与 `src/stories/theme-decorator.tsx` 的 `APP_THEME_CLASSES` / `CYCLE` 以及 CSS 形成三处重复，新增主题很容易漏改。建议把主题 ID 抽成单一来源（如 `shared/themes.ts` 导出 `THEME_IDS`），preview 的 items 与 decorator 的类名表都从它派生。

## 219. [maintainability] `docs/user-manual.html:1`

```
<!doctype html>
<html lang="zh-CN">
```

该 HTML 是 `scripts/build-manual.mjs`（`pnpm manual`）从 `docs/user-manual.md` 生成的产物（脚本第 163 行 `fs.writeFileSync('docs/user-manual.html', html)`），却被提交进仓库。风险：① 任何人在此文件上的手工修改都会在下次生成时被静默覆盖；② `check:docs` 只扫描 `README.md` 与 `src/assets/user-manual.md`，`pnpm verify` 无法发现 HTML 与 Markdown 的内容漂移。建议在文件顶部加 `<!-- 由 pnpm manual 自动生成，请勿手工编辑，修改请改 docs/user-manual.md -->`，并在 `check-docs.mjs` 中增加 md/html 同步校验（或把 HTML 加入 .gitignore）。

## 220. [maintainability] `package.json:167`

```
"engines": {
    "node": ">=22"
  },
```

所有复合脚本都硬依赖 `pnpm`（`verify`、`build`、`test:ui`、`dist:*` 等均以 `pnpm xxx` 调用），但缺少 `packageManager` 字段。风险：1) 用 npm/yarn 安装时 `pnpm-lock.yaml` 被完全忽略，依赖树与 CI 不一致，可能引入未验证版本（对本项目尤其危险，因为 `onnxruntime-node` 版本变动会改变原生二进制路径）；2) `engines.pnpm` 也未声明，corepack 无法自动选择正确的 pnpm 版本，lockfileVersion 不匹配会在同事机器上报错。建议补上 `"packageManager": "pnpm@<与 CI 一致的版本>"` 并在 `engines` 中加 `"pnpm": "..."`。

## 221. [maintainability] `scripts/build-electron.mjs:12`

```
await build({
  ...shared,
  entryPoints: ['electron/main.ts'],
  outfile: 'dist-electron/main.cjs',
  format: 'cjs',
})
```

**缺少错误处理**：两个 `await build()` 没有 try/catch。构建失败时依赖 Node 的“顶层 await reject → 未处理拒绝”退出机制，虽然退出码非 0（`scripts/dev.mjs:7-8` 能正确中止），但输出是 esbuild 原始 error 对象 + 堆栈，没有明确中文提示；而且一旦将来在两次 build 之后再追加步骤（如复制产物、写版本号），失败会中途静默跳过后续逻辑。

建议显式捕获并给出可读信息、固定退出码（与下面并行化建议一并改造）。

## 222. [maintainability] `scripts/build-manual.mjs:177`

```
pathToFileURL(path.join(process.cwd(), 'docs/user-manual.html')).href,
  ],
  { stdio: 'ignore' },
)
```

spawnSync 没有设置 `timeout`：headless Chrome 在 print 完成后不退出（本文件下方注释也承认存在被 watchdog 终止的情况）时会永久阻塞构建脚本，若被 CI 或 `verify` 流程调用会挂死整条流水线。同时 `stdio: 'ignore'` 丢掉了 Chrome 的 stderr，失败时完全无法定位原因（Chrome 路径不存在、user-data-dir 被占、字体缺失等）。建议加超时并保留 stderr。

## 223. [maintainability] `scripts/check-docs.mjs:10`

```
['并列项变列表', '读薄稿不再强制拆成列表'],
  ['并列项改成列表', '读薄稿不再强制拆成列表'],
  ['并列内容改成列表', '读薄稿不再强制拆成列表'],
```

硬编码的字符串枚举 + 纯 `includes` 匹配导致守卫脆弱：1)「并列项变列表 / 并列项改成列表 / 并列内容改成列表」三条本质是同一条规则，新增一个措辞变体就得改脚本，且仍会漏掉「并列改成列表」「并列项改为列表」等写法；2)「1.98 行高」对空格全/半角、是否写「倍」都敏感，文档里写成 `1.98行高` 或 `1.98 倍行高` 即漏检；3) 命中时只报文件名不报行号，定位成本高。建议改用带说明的正则规则表，并输出行号。

## 224. [maintainability] `scripts/eval-real.mjs:25`

```
const code = await new Promise((resolve) => {
```

本文件与 `scripts/test-e2e-real.mjs` 除启动 flag（`--eval-real` / `--e2e-real`）、日志前缀和超时数值外几乎逐行相同（dataDir 推导、spawn 选项、超时 kill、error/exit 收敛、`process.exit(code)`）。这类复制会让后续修复（如 Windows 路径、信号转发、退出码语义）只改一处而漏掉另一处，而两个脚本都会启动真实 Electron 并消耗真实模型额度，行为必须一致。建议抽公共函数，例如 `runElectronReal({ flags, tag, timeoutMs })` 放到 `scripts/electron-env.mjs` 或新建 `scripts/run-electron.mjs`，本文件只保留 `{ flags: ['--eval-real'], tag: 'eval-real', timeoutMs: 600_000 }`。

## 225. [maintainability] `scripts/i18n-inventory.mjs:69`

```
fs.mkdirSync('docs', { recursive: true })
fs.writeFileSync('docs/i18n-inventory.json', `${JSON.stringify(report, null, 2)}\n`, 'utf8')
```

脚本行为完全依赖进程 CWD：`ROOTS = ['src']`、`fs.mkdirSync('docs')` 与 `'docs/i18n-inventory.json'` 都是相对路径，若不在仓库根目录执行（或将来被其它脚本/子进程调用），会静默扫描错误目录并把 docs 写到别处；同时输出路径在写文件与 console.log 里重复硬编码两次，改一处漏一处。

建议基于 `import.meta.url` 解析仓库根目录，并把扫描根、输出目录、输出文件名抽成常量统一引用：
```js
import { fileURLToPath } from 'node:url'
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(REPO_ROOT, 'docs')
const OUT_FILE = path.join(OUT_DIR, 'i18n-inventory.json')
```

## 226. [maintainability] `scripts/install-docling.sh:29`

```
"$DATA_DIR/docling-venv/bin/pip" install docling
echo "完成。重启页边后，在 PDF 导入或重新解析时勾选「Docling 深度解析」。"
```

`pip install docling` 不固定版本，而 `scripts/docling-parse.py` 依赖具体内部 API（`docling.datamodel.pipeline_options.HeadingHierarchyOptions`、`PdfPipelineOptions`、`PdfFormatOption` 等）。docling 迭代较快，装到未验证的新大版本后，安装脚本会“成功”，但真正解析 PDF 时才在运行时抛 ImportError/AttributeError，用户损失了一次深度解析的时间。建议按当前验证通过的版本写上限约束，并在安装末尾用 venv 里的 python 实际 import 一次作为验收。

## 227. [maintainability] `scripts/shots/compose.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='成书')?.click();await d(1400);document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove());return {ok:true}})()
```

**硬编码与重复代码，可维护性差**：
1. `'成书'` 按可见文案匹配，一旦 i18n 切换语言或文案微调即失效（应改用 `data-testid`/`aria-label` 或从 locale 常量取文案）；`1000`/`1400` 这类延迟、`.inline-notice,.update-banner,.toast` 这类选择器都是散落魔数。
2. 与同目录 `reader.js`/`share.js`/`lab.js`/`xhs.js` 高度重复（同样的 `d()`、同样的点书卡、同样的清 toast），建议抽成 `scripts/shots/_helper.js` 暴露 `delay/waitFor/clickByText/dismissNotices`。
3. 整段压成一行、标识符为 `d/r/b/e/ms`，且没有任何注释说明脚本用途与前置条件，排障成本很高；也缺少 try/catch，中途抛错时错误信息不可读。

## 228. [maintainability] `scripts/shots/lab.js:0`

```
[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='工作台')?.click();
```

【硬编码业务文案做选择器 + 全局作用域匹配】这里用按钮可见文案 `'工作台'`/`'双人播客'`/`'运行'` 作为定位条件，且 `'工作台'` 的搜索范围是整个文档的所有 `button`（`.querySelectorAll('button')`），很容易命中弹窗/卡片里的同名按钮而点错目标；同时这些文案与 src/locales 中的 i18n 条目强耦合，一旦文案微调或切换语言，脚本就会静默失效（叠加上一条评论的可选链问题，直接变成假绿）。

建议：为这些关键交互节点补 `data-testid`（如 `data-testid="nav-workbench"`、`"lab-item-双人播客"`、`"lab-run-btn"`），脚本按 testid 精确查找；若必须按文案匹配，也应限定在导航容器内并从 locales 常量导入文案。

## 229. [maintainability] `scripts/shots/lab.js:0`

```
const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();
```

**固定 sleep 轮询（flaky）+ 重复代码**：900/900/500/3500ms 的硬编码等待既不可靠（冷启动/低性能机器或 AI 运行未完成时就抢跑截图），也拉长了执行时间；应改为“等待目标节点出现”的轮询/`MutationObserver` 辅助函数，例如 `const waitFor=(pred,timeout=8000)=>...`，并给超时一个明确错误。此外 `const d=(ms)=>new Promise(r=>setTimeout(r,ms))` 与 `.inline-notice,.update-banner,.toast` 的清理逻辑在 `scripts/shots/` 下 7 个脚本（library.js / reader.js / share.js / stats.js / xhs.js / compose.js）中逐字重复，建议抽成 `scripts/shots/_util.js` 共用。
同时整条语句压缩为一行、变量名 `d/r/b/e` 无语义、无任何注释说明“本脚本截取的是工作台→双人播客→运行的结果态”，维护成本很高，建议展开为多行并加文件头注释。

## 230. [maintainability] `scripts/shots/library.js:0`

```
document.querySelectorAll('.inline-notice,.update-banner,.toast').forEach(e=>e.remove())
```

硬编码业务选择器 + 魔法数字，且与其他截图脚本重复：
1. `'.inline-notice,.update-banner,.toast'` 这串选择器与 src/components/*（ContentView、NotesLibrary 等）中的 JSX class 强耦合，一旦组件类名调整，本文件不会报错只会静默失效。建议把它提取为具名常量（如 `DISMISS_SELECTORS`）或从共享的 `shared/` 样式类清单导出，集中维护。
2. 同样的 `const d=(ms)=>new Promise(...)` 与清理逻辑在 reader.js / compose.js / lab.js / xhs.js 中逐字重复，应抽出 `scripts/shots/_util.js` 复用，避免 5 份副本各自漂移。
3. 固定 `await d(1200)` 属于“猜时间”的 sleep，页面首屏渲染慢于 1200ms 时截图会漏掉内容；更稳妥的是等待真实条件（如 `.book-card` 出现或网络空闲）再清理。

## 231. [maintainability] `scripts/shots/reader.js:0`

```
document.querySelector('.book-card')?.click();await d(1800);
```

**硬编码固定延时 + 无状态校验**：`1800` 这个魔法数字既是业务相关的时序假设又没有任何注释说明它在等谁。它既可能不够（首屏章节渲染慢时截到半成品页），也可能浪费（每次截图白等）。由于 `.chapter-head` 只在 `src/components/Reader.tsx` 的阅读器头部渲染，可以用它作为"已进入阅读器且章节已出图"的确定性信号，把固定 sleep 降级为兜底上限；同时把选择器与超时提取为具名常量，避免散落在字符串里。

## 232. [maintainability] `scripts/shots/share.js:0`

```
[...document.querySelectorAll('.note-actions button')].find(b=>b.textContent.trim()==='分享')?.click();
```

**硬编码业务文案 + 语言耦合**：UI 侧该按钮渲染为 `t('分享')`（见 src/components/NoteCard.tsx:346、NotesLibrary.tsx:478、NotesPanel.tsx:606），切到英文 locale 后文本变成 "Share"，这里的 `==='分享'` 精确匹配就再也找不到按钮；叠加上一行的可选链，脚本会静默什么都不做却返回 ok:true。建议：为按钮加 `data-testid`（如 `note-share`）并用属性选择器定位，或至少同时匹配多语言文案（`['分享','Share']`），并把 `.book-card` / `.note-actions` / `.chapter-head` 这类选择器提取为脚本顶部常量，避免各 shots 脚本重复硬编码。

## 233. [maintainability] `scripts/shots/share.js:0`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));
```

两点可维护性问题：1）整个异步 IIFE 没有 try/catch，一旦 `textContent`/`click` 抛出异常，Promise 变成 unhandled rejection，调用方拿不到可读的失败信息，不符合“异步函数必须做错误处理”的规范；2）`const d=(ms)=>new Promise(r=>setTimeout(r,ms))` 这个等待工具与固定延时数字（1200/1000）在本文件被硬编码，且与同目录脚本重复，纯靠 sleep 等待渲染既不稳定又拖慢截图流程，建议改为轮询等待目标节点出现（带超时），并把公共逻辑与选择器常量抽到一个共享模块。

## 234. [maintainability] `scripts/shots/stats.js:0`

```
localStorage.setItem('reading-notes-reading-stats',JSON.stringify({total,days,books:{'demo-book':Math.round(total*0.62),'demo-2':Math.round(total*0.38)}}));
```

存储键与数据结构在此处被复制了一份：`'reading-notes-reading-stats'` 是 `src/lib/reading-stats.ts` 里的私有常量 `STORAGE_KEY`，且 `load()` 只接受 `total:number(>0)`、`days/books` 为 `Record<string, number>` 且值必须 `>0`。一旦 app 端改键名或扩展 schema（如加 `version`），本脚本会静默注入无效数据而不会报错。建议至少在文件头注释标注“与 src/lib/reading-stats.ts 的 STORAGE_KEY/StoredStats 保持同步”，并在写入后回读校验；`'demo-book'/'demo-2'`、`'阅读统计'` 等业务字符串同理（这些 ID 不对应真实书目，面板会直接显示原始 ID，可读性差）。

## 235. [maintainability] `scripts/shots/stats.js:0`

```
const days={};let total=0;for(let i=0;i<45;i++){if(i%7===3)continue;const v=900+((i*37)%1200);days[key(i)]=v;total+=v}
```

存储键 'reading-notes-reading-stats' 与 src/lib/reading-stats.ts 里的 STORAGE_KEY 重复硬编码，key(off) 也在重复实现该文件的 dateKey()，两处一旦漂移本脚本会静默失效；同时 45 天窗口、900/1200 秒区间、i%7===3 跳过哪天、0.62/0.38 书籍占比全是无注释魔数。尤其 `i%7===3` 是以“距今天数”取模，语义依赖脚本运行的日期，跨天执行会跳掉不同的星期几，生成的图表形态不可复现。建议把键名与常量提到脚本顶部（或复用 lib 中的 dateKey），并改为按 date.getDay() 固定跳过周末，使 seed 数据可复现。

## 236. [maintainability] `scripts/shots/xhs.js:0`

```
[...document.querySelectorAll('.chapter-head button')].find(b=>b.textContent.trim()==='小红书')?.click();
```

**依赖 i18n 文案做 DOM 定位，英文界面下必然失配。** `'小红书'` 是 `t()` 的 key，`src/lib/locales/en.json:109` 已译为 `"Xiaohongshu"`，同理翻页按钮在英文下是 `"Next"`。一旦截图环境使用英文（或文案微调，如加空格/改叫法），`textContent.trim()==='小红书'` 直接匹配失败，配合可选链就变成静默无效（参见本文件第 4 行问题）。

建议：优先匹配 `data-testid` / `aria-label` / `title` 等稳定属性；若必须按文案匹配，至少兼容多语言，并注意 `textContent` 在严格类型下可为 `null`（应写 `(b.textContent ?? '').trim()`）。

## 237. [maintainability] `scripts/shots/xhs.js:1`

```
(async()=>{const d=(ms)=>new Promise(r=>setTimeout(r,ms));document.querySelector('.book-card')?.click();await d(1000);[...document.querySelectorAll('.chapter-head button')].find(b=>b.textContent.trim()==='小红书')?.click();await d(1500);document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove());[...document.querySelectorAll('.xhs-preview-actions button')].find(b=>b.textC
```

重复代码与失效选择器：
1. `document.querySelectorAll('.inline-notice,.toast,.update-banner').forEach(e=>e.remove())` 原样写了两遍，且 `d()` 助手、`.book-card` 打开逻辑在 `scripts/shots/*.js`（reader/share/library 等 7 个脚本）里各自重复，建议抽成 `scripts/shots/_helpers.js` 统一注入。
2. `.update-banner` 在渲染层没有任何对应元素（全仓只有 `App.tsx:907` 的 `.toast-action`，CSS 里有 `.toast`，无 `.update-banner`），属于永远不会命中的死选择器，应删除或更新为实际类名。

## 238. [maintainability] `src/App.tsx:272`

```
timer = window.setTimeout(() => {
        void bridge
          .listBooks()
          .then(setBooks)
          .catch(() => undefined)
      }, 500)
```

“重新拉取书架列表”这段逻辑在本文件重复了 4 次（`handleBooksChanged`、这里的 `schedule`、`BookTrashDialog.onChanged`、`ChapterTrashDialog.onChanged`），且都用 `.catch(() => undefined)` 静默吞掉 IPC 失败——刷新失败时用户会继续看到过期的总字数/笔记数而毫无线索。建议统一复用 `handleBooksChanged`（可在其中加一次 `setToast({ kind: 'error', ... })`），其余位置只调用它。

## 239. [maintainability] `src/App.tsx:924`

```
) : mainView === 'lab' ? null : mainView === 'weekly' ? (
        <Suspense fallback={<WeeklySkeleton />}>
          <WeeklyReviewsView onBack={() => setMainView('stats')} />
```

这里的主视图渲染是一个 9 层深的三元链（manual / lab / weekly / stats / notes / map / content / compose / reader / library），下面 TaskCenter 的 `retry` 分支同样是多层嵌套三元。项目规范明确禁止嵌套三元：这种写法每次新增视图都要改动整条链，JSX 可读性与 diff 定位都很困难，也很容易漏掉 `null` 分支。

建议抽成映射或早返回的 render 函数，例如 `renderMainView()` 内部用 `switch (mainView)`，或 `const VIEW_RENDERERS: Record<MainView, () => JSX.Element | null>`，本文件只保留 `{VIEW_RENDERERS[mainView]()}`。

## 240. [maintainability] `src/main.tsx:22`

```
root.innerHTML = [
    '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px;font:15px/1.7 -apple-system,BlinkMacSystemFont,\'PingFang SC\',sans-serif;color:#2b2b2b;background:#f6f4ef">',
```

兜底页面用 `innerHTML` 手拼 HTML 字符串 + 大段内联 style，存在几个问题：1) 内联样式与转义引号（`\'PingFang SC\'`）难维护、无法复用 styles.css/主题变量，也没有响应式与暗色适配；2) 与下面的 React 渲染路径是两套机制，属于重复的“页面构建”逻辑；3) `innerHTML` 本身是安全红线，虽然当前内容全是静态字符串（无用户输入，暂无 XSS 风险），但这种写法很容易被后人改成拼接动态数据。建议把这段文案抽成一个 React 组件（如 `NoBridgeFallback`，文案走 src/locales），仍用 `createRoot(root).render(<NoBridgeFallback />)` 渲染。

## 241. [maintainability] `src/styles.css:34`

```
@import './styles/260-late-polish.css';
@import './styles/270-deep-components.css';
@import './styles/275-recent-additions.css';
```

分层约定与尾部冲突：头部注释规定“跨模块的修正放到 260-late-polish.css”，但本文件中 270-deep-components.css、275-recent-additions.css 仍在 260 之后加载。由于“加载顺序就是级联顺序”，写在 260 里的收尾覆盖（除 `!important` 外）会被 270/275 中同权重选择器静默推翻， contributors 按注释操作就会踩坑。建议：把 260 改名为 `290-final-overrides.css` 并移到所有分层之后，或在注释里明确“260 不是最后一层，跨模块修正必须放在当前最末层”，并约定后续新增层的编号规则。

## 242. [maintainability] `src/styles/010-foundation.css:24`

```
--reader-bg: #f7f5f0;
```

`--reader-bg` 的取值在 4 个主题块里都与同块 `--paper` 字面量完全相同（#f7f5f0 / #ffffff / #f6efe3 / #f6f6f4，260-late-polish.css 的 night 块亦然，#15171a == 其 --paper）。这类“同一含义写两处”的字面量副本，日后调色只需漏改一处就会出现阅读区背景与外壳背景不一致的可见 bug（消费方 `040-reader.css` / `250-visual-upgrade.css` 用的是 `var(--reader-bg, var(--paper))`，兜底也掩盖不了差异）。

由于自定义属性的 `var()` 是在元素 computed-value time 解析的，在 `:root` 上声明一次别名即可自动跟随各主题覆盖的 `--paper`，无需在每个主题里重复：

## 243. [maintainability] `src/styles/010-foundation.css:94`

```
html.theme-folio {
  /* 墨蓝主题（默认）：冷调近白，编辑感最强 */
```

主题 token 的“单一事实来源”不完整，与 TS 类型已经不一致：`shared/types.ts` 中 `theme: 'paper' | 'plain' | 'warm' | 'folio' | 'night'` 共 5 个取值，`src/hooks/useReaderStyle.ts` 直接用 `document.documentElement.className = \`theme-${appTheme}\`` 写类名。

由此带来两个隐患：
1. `theme-paper` 在本文件（及全部样式）中没有任何对应规则，靠的是 `:root` 恰好就是纸色主题这一隐式约定。一旦有人把 `:root` 改成别的默认配色、或新增一个主题值忘记补规则，切换主题会静默失效且无任何报错。
2. `night`（唯一的深色主题）的整套 token 定义在 `src/styles/260-late-polish.css`（含 `color-scheme: dark`）。本文件作为 foundation 新增 token 时（例如本次的 `--faint`/`--focus-ring`），很容易漏掉在 night 里覆盖，导致深色主题下出现浅色元素。

建议：把 night 的 token 块收拢到本文件统一管理；并显式声明 `html.theme-paper {}`（或给 `:root` 加 `html.theme-paper` 选择器），避免依赖隐式回退。另外若存储的 theme 值被外部改成未知字符串，当前会静默回退成暖白纸色而不是注释所述的“默认 folio”，也宜在此文件明确兜底。

## 244. [maintainability] `src/styles/010-foundation.css:118`

```
* {
  box-sizing: border-box;
}
```

`*` 通配符不匹配 `::before` / `::after` 伪元素。项目里大量装饰性伪元素（分隔线、高亮底色、下划线、圆点等）如果带 `padding`/`border`，会按 `content-box` 计算尺寸，与同一个组件的其它元素规则不一致，属于难以排查的像素级偏移来源。建议按主流 reset 写法显式覆盖伪元素。

## 245. [maintainability] `src/styles/020-shell.css:165`

```
.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr) 520px;
  grid-template-rows: minmax(0, 1fr);
}
```

作为“shell 基础层”，本文件里的多数声明都被后续样式层无条件覆盖，实际不生效，却仍然保留在源码中，给维护者造成错误的心智模型：
- `.topbar` 的 `background: color-mix(...)` / `backdrop-filter: blur(12px)` 被 250-visual-upgrade.css:35-37 改成 `var(--paper-2)` + `backdrop-filter: none`；
- `.primary-button` 的 `background: var(--accent)` 被 250 改为 `var(--ink)`；
- `.model-pill` 的 `max-width/background` 等被 090/180/250 多次改写（且此处 `text-overflow: ellipsis` 作用在 `display: inline-flex` 容器上并不生效，真正的截断来自 090 的 `.model-label`）；
- `.workspace` 的列定义被 090(224/520)、250(232/500)、260(232/1fr/6px/var(--side-width)) 连续覆盖，最终是 4 列含拖拽条，本文件这份 3 列定义已成过期值。
建议把尺寸抽成变量（`--sidebar-width`、`--side-width`）作为单一来源，基础层只保留结构（display/min-height/rows），把会被主题层调整的视觉值删掉，避免同一选择器在 5 个文件里重复覆写。

## 246. [maintainability] `src/styles/040-reader.css:278`

```
.chapter-html h1,
.chapter-html h2,
.chapter-html h3,
.chapter-html h4,
.chapter-html h5,
.chapter-html h6 {
```

标题、列表、`dl`、`code`、`img`、`hr`、`a`、`figure` 等排版规则几乎都只挂在 `.chapter-html` 上，而 `.chapter-plain` 只共享了基础字体/行高、`blockquote` 与 `> *:first-child`。本文件已经写了 `.chapter-plain h1 + p … h6 + p`（说明确实会出现标题），且 Reader.tsx 的 `chapter-plain` 分支渲染的是转换后的 HTML，因此 `.chapter-plain` 里的标题会以 17px 正文尺寸/`--ink-soft` 颜色渲染，列表与行内代码也完全失去样式。

同样遗漏的还有缩进场景：本文件有 `.chapter-html li > p { text-indent: 0 }`，却没有 `.chapter-plain li > p`，当用户在阅读样式里开启“段首缩进”（`--reader-indent: 2em`）时，纯文本分支的列表项内段落会被整体缩进 2em。

建议把这两套类合并成一个共同选择器组（如统一加 `.reader-content` 类，或成对写 `.chapter-html x, .chapter-plain x`），避免后续继续成对漏配。

## 247. [maintainability] `src/styles/060-library.css:55`

```
background: linear-gradient(160deg, #a9502f, #7f351c);
  color: #fdf3e9;
```

**`.book-spine` 的书脊配色写死为暖色调，且整段声明已被后加载样式覆盖成为死代码**

1) 主题适配：项目在 010-foundation.css 中定义了多套主题（如蓝色系主题 `--accent: #2b4a63`），而此处 `#a9502f / #7f351c / #fdf3e9` 与下方 `.pdf` 的 `#3e6e63 / #294c44` 均为硬编码，在蓝色系主题下书脊仍是锈红色，与整体配色脱节；同理本文件的 `border-radius: 13px`、hover 阴影 `rgba(43,39,32,.08)` 也已存在对应 token（`--radius-lg`、`--shadow-md`）。
2) 层叠失效：250-visual-upgrade.css:652 之后有 `.book-cover-frame, .book-spine { background: #3f444b }` 及 `.book-spine.pdf/.pdf-ocr/.mobi/.url/.text` 的纯色覆盖，会整体覆盖这里的渐变。也就是说后续在此调整渐变色不会产生任何效果，容易误导维护者。建议改为 `var(--accent)` / `color-mix()` 派生色，并把类型→颜色的映射集中到一处（目前 pdf 在本文件、mobi/url/text 在 160、纯色覆盖在 250）。

## 248. [maintainability] `src/styles/090-refinement.css:114`

```
.markdown {
  font-size: 13.5px;
  line-height: 1.8;
}
```

`.markdown` 是全局共享类（src/components/Markdown.tsx:116 渲染），并非笔记面板专属：CodeReviewDialog.tsx:77 等处也复用它。把 13.5px/1.8 写在“notes panel”区块里会泄漏到所有 Markdown 消费方（代码审查、分享预览、排版稿等），且 250-visual-upgrade.css:466 已重新定义 `.markdown`，本条实际失效。建议按作用域限定（如 `.notes-panel .markdown`）并合并到唯一的字号定义处。

## 249. [maintainability] `src/styles/090-refinement.css:432`

```
.notes-head h2,
.format-head h2,
.modal-head h2 {
  font-family: 'Songti SC', 'Noto Serif SC', Georgia, serif;
  font-weight: 600;
  letter-spacing: 0.02em;
}
```

这里硬编码了字体栈，问题有三点：1) 项目已有 token `--font-serif`（010-foundation.css:28 = 'Songti SC','STSong','Noto Serif CJK SC','SimSun',Georgia,serif），直接写死会绕过主题/跨平台回退，且 `'Noto Serif SC'` 与 token 中的 `'Noto Serif CJK SC'` 是两个不同的 family 名，在只装了 Noto Serif CJK 的机器上匹配不到；2) 与文件顶部“组件只引用变量”的约定（250 注释）冲突；3) `.notes-head h2`、`.modal-head h2` 已被 250-visual-upgrade.css:422/815 用 `var(--font-serif)` 重写，本条只对 `.format-head h2` 生效，行为不一致。

## 250. [maintainability] `src/styles/090-refinement.css:486`

```
/* the refinement .modal width must not collapse the wide organize dialog */
.organize-modal {
  width: 780px;
  max-width: calc(100vw - 60px);
}
```

注释所说的“保护 organize 弹窗宽度”并未实现：`.organize-modal`（本文件与 070-dialogs.css:856 数值完全重复，是冗余副本）与 `.modal` 同属 (0,1,0) 特异性，这里只是靠“写在本文件 `.modal` 之后”侥幸生效；而 270-deep-components.css:50 的 `.modal { max-width: calc(100vw - 32px) }` 加载更晚，会覆盖本条的 `max-width: calc(100vw - 60px)`。也就是说这两条宽度约束现在都由 270 决定，本文件这段属于死代码。建议删除重复定义，并在最终样式层用 `.modal.organize-modal` 这种更高特异性的选择器表达例外。

## 251. [maintainability] `src/styles/100-qa-echoes.css:20`

```
.qa-head h2,
.feynman-head h2 {
  margin: 0;
  font-family: 'Songti SC', 'Noto Serif SC', Georgia, serif;
  font-size: 16px;
  letter-spacing: 0.02em;
}
```

硬编码衬线字体栈与本文件/其他面板共 4 处重复（`.echo-head h2`、`.echo-current h3`、`.feynman-score strong`），而 010-foundation.css 已提供 token `--font-serif: 'Songti SC', 'STSong', 'Noto Serif CJK SC', 'SimSun', Georgia, serif`。这里的 `'Noto Serif SC'` 与 token 的 `'Noto Serif CJK SC'` 并非同一字体名，Linux/Windows 上会直接落到 Georgia（无 CJK 字形），标题字形与其他面板不一致；同时主题字体调整时无法统一生效。建议全部改用 `var(--font-serif)`。

## 252. [maintainability] `src/styles/110-listen.css:112`

```
.listen-speed {
  border: 1px solid var(--line-strong);
  border-radius: 7px;
  background: var(--white);
```

这里的 `.listen-speed` 是按原生 `<select>` 写的（border/background/padding/font-size），但 `ListenPanel.tsx` 第 572、602 行已把它加在自定义 `Select`（根节点带 `.ui-select`）上；`150-layout.css:585-593` 专门写了 “Legacy select wrappers now host the custom control.” 把 `padding/border/background` 重置为 0/none。也就是说这段规则现在基本是死代码，只是靠 110 → 150 的加载顺序才被抵消，一旦有人调整引入顺序或删掉那条重置，就会出现“外层边框 + trigger 边框”的双层边框；而 `border-radius`、`color`、`font-size` 并未被重置，仍会作用在 wrapper 上。建议删掉这段，把视觉样式统一收敛到 `.ui-select.listen-speed .ui-select-trigger`。

## 253. [maintainability] `src/styles/110-listen.css:269`

```
.feynman-panel {
  overflow-y: auto;
}
```

文件末尾这条 `.feynman-panel` 与 listen/朗读功能无关（费曼面板由 `FeynmanPanel.tsx` 使用），基础布局 `.qa-panel, .feynman-panel` 定义在 `100-qa-echoes.css:4`，此处以“后加载文件补一条溢出”的方式跨文件打补丁：既依赖样式表引入顺序，也让 `.qa-panel` 与 `.feynman-panel` 行为不一致——`.qa-panel` 没有同样的 `overflow-y`，内容变长时会被裁剪而不是滚动。建议把这条规则移回 `100-qa-echoes.css`，并确认 Q&A 面板是否同样需要滚动容器。

## 254. [maintainability] `src/styles/120-knowledge-map.css:104`

```
.map-svg {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
  touch-action: none;
}
```

地图已迁移到 React Flow（190-map-flow.css 负责 `.react-flow__edge/.react-flow__pane` 等），本文件这批遗留选择器在渲染层已无任何对应 DOM：`.map-svg`（组件中不存在该类，拖拽态也改由 `.react-flow__pane.dragging` 表达）、`.map-note-label`、`.map-cluster` / `.map-cluster.is-focused`（全仓无引用）。保留约 40 行死样式，除了维护噪音外还带来风险：`.map-edge { pointer-events: none }`、`.map-node circle` 等仍会命中 React Flow 的 edge 包裹层与热区圆，只靠 190 文件的高特异性规则与 !important 兜底，一旦加载顺序或特异性变化就会出现连线不可点、热区被填色等回归。建议把已失效的自定义 SVG 样式整体删除，图相关样式集中到 190-map-flow.css。

## 255. [maintainability] `src/styles/120-knowledge-map.css:151`

```
.map-node circle {
  fill: var(--white);
  stroke: var(--line-strong);
  stroke-width: 1.2;
  transition: opacity 0.15s ease, stroke-width 0.15s ease;
}
```

`.map-node circle` 选择器过宽：节点渲染时同一个 `<svg>` 里既有 `.map-node-dot` 也有用于放大点击热区的 `.map-hit`（见 KnowledgeMap.tsx 第 133-135 行），因此这里的 fill/stroke/stroke-width 会一并作用到热区圆上。这正是下面需要写 `.map-hit { … !important }` 来打补丁的根因，属于用 !important 掩盖选择器设计问题，后续任何热区/描边调整都会陷入特异性战争。建议直接把作用域收窄到点元素，让 !important 补丁可以删除。

## 256. [maintainability] `src/styles/120-knowledge-map.css:294`

```
.map-legend .legend-cross {
  width: 12px;
  height: 2px;
  border-radius: 1px;
  background: var(--accent);
}
```

`.map-legend .legend-cross` 在此被定义了两次：本次是 12×2 的“线段”样式（对应跨书连线），文件后面（concept-map 区块）又用 8×8 圆点覆盖它。由于组件里 `legend-cross` 现在表示“跨书概念”节点（KnowledgeMap.tsx 第 925 行），前面的线段写法已成死规则，且同一类名承载两种语义，很容易在下次调整图例时被误改。建议语义分离：连线图例用 `legend-cross-edge`，概念节点用 `legend-cross`，只保留一处定义。

## 257. [maintainability] `src/styles/120-knowledge-map.css:515`

```
.map-usage {
  display: inline-block;
  margin-left: 10px;
  padding-left: 10px;
  border-left: 1px solid var(--line);
}
```

`.map-usage` 在本文件中被写了三次（此处 + 文件末尾 `margin-left:4px;padding-left:0;border-left:0`）。最后一次声明把本区块的 `padding-left`/`border-left` 完全抵消，也就是说这里的分隔竖线样式实际从未生效，属于无效代码；同时三处分散使字号/颜色来源不可读。建议合并为一条规则。

## 258. [maintainability] `src/styles/120-knowledge-map.css:521`

```
.map-node .map-hit {
  fill: transparent !important;
  stroke: none !important;
}
```

同一个 `.map-node .map-hit` 规则在本文件中被重复声明两次（另一处在本区块之前），第二次靠 `!important` 覆盖第一次与 `.map-node circle` 的通配描边。重复规则 + !important 使样式来源难以判断，且 190-map-flow.css 里还有针对节点的第三套描边规则，实际生效结果依赖加载顺序。建议只保留一处，并按上一条评论把 `.map-node circle` 收窄为 `.map-node .map-node-dot` 后去掉 `!important`。

## 259. [maintainability] `src/styles/130-ai-lab.css:119`

```
.lab-source-block textarea,
.lab-source-block input,
.lab-source-block select,
.lab-inline-source select {
```

死选择器：本文件为原生 `<select>` 写的样式实际全部不生效。项目已统一改用自定义 `Select` 组件，其 DOM 是 `<div class="ui-select"><button class="ui-select-trigger">`（src/components/Select.tsx:152-156），全仓库没有任何原生 `<select>` 标签（已 grep 确认）。因此这里的 `select` 以及下方 `.lab-inline-source select`（137 行）、`.lab-pdf-form select`（609 行）、`.lab-history select`（683 行）、`.compose-options select`（899 行）都匹配不到元素；下拉框真正的 padding/border/background 来自 150-layout.css:332-348 与 623-635。这会让后续维护者误以为 Lab 的下拉样式在本文件里，改动不生效又找不到原因。建议删除这些 `select` 选择器，或改为 `.ui-select`/`.ui-select-trigger` 组合选择器并集中到一处。

## 260. [maintainability] `src/styles/130-ai-lab.css:876`

```
.compose-history {
  max-width: 220px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--white);
  color: var(--ink-soft);
  font-size: 10.5px;
}
```

`.compose-history` 加在 `Select` 组件的外层 `<div class="ui-select compose-history">` 上（src/components/BookCompose.tsx:870），而不是原生 select。给 wrapper 设 `padding/border/background` 会与 `.ui-select-trigger` 自带的边框叠成双层框；更关键的是 150-layout.css:586-592 已用更高优先级选择器 `.ui-select.compose-history { padding: 0; border: 0; background: transparent }` 把这段声明整体抵消，真正的视觉样式在 `.ui-select.compose-history .ui-select-trigger`（150-layout.css:619）。结果是这块规则现在完全是死代码，却仍然写着 border/background，非常容易误导后续改动。

## 261. [maintainability] `src/styles/175-highlights-covers.css:240`

```
.book-cover-frame.pdf,
.book-cover-frame.pdf-ocr {
  background: linear-gradient(160deg, #3e6e63, #294c44);
}
```

这里的三组渐变背景实际不会生效：`src/styles.css` 按编号顺序 @import，250-visual-upgrade.css 在本文件之后加载，并用相同特异度的选择器把它们改成了扁平色（基础帧 `#3f444b`、pdf `#3d5a53`、mobi/url `#405566`、text `#6b5c42`，见 250 文件 652-675 行）。同样，上方 `.book-cover-frame` 的 `linear-gradient(160deg, #a9502f, #7f351c)` 也被覆盖。这会造成「改这里颜色没反应」的排查成本；另外这些色值全部硬编码，缺少暗色主题/换肤时的统一入口。建议把封面配色收敛到单一文件与 CSS 变量（如 `--cover-default/--cover-pdf`），删除本文件中的重复定义。

## 262. [maintainability] `src/styles/200-manual-onboarding.css:2`

```
.manual-view {
  height: calc(100vh - 56px);
  min-height: 0;
```

`height: calc(100vh - 56px)` 把 `020-shell.css:4` 中 `.topbar` 的 56px 硬编码进来了；同级的 `.stats-view`/`.weekly-view`（`070-dialogs.css:40/184`）走的是 `flex: 1; min-height: 0` 约定。一旦 TopBar 高度调整、系统缩放导致取整多出 1px，或以后在 manual 视图下再出现额外条，`.manual-view` 会超出 `.app`，而 `body { overflow: hidden }` + 这里自身的 `overflow: hidden` 会让底部内容被裁掉且无法滚到。

## 263. [maintainability] `src/styles/230-pdf-inline.css:2`

```
.workspace.is-side-collapsed {
  grid-template-columns: 228px minmax(0, 1fr) 34px;
}
```

该规则与 `src/styles/260-late-polish.css:307` 完全重复（同名、同值）。工作区的基准栅格定义（`232px minmax(0,1fr) 6px var(--side-width,500px)`，含 `.side-resizer` 拖拽列）以及 `@media (max-width:1200px)` 的窄屏降级都在 260 文件中，这里再写一份会造成“同一状态两处维护”，且后加载的 260 会覆盖本文件，本条实际是死代码。另外折叠态没有对应的 1200px 断点：展开时侧栏 208px，折叠时仍是 228px，窄屏下不一致。建议删除本条（单一来源放在 260），并在 260 的媒体查询里补上折叠态宽度。同时本文件名为 `230-pdf-inline.css`，但侧栏折叠、`welcome-trash-link`、书架筛选、代码审查弹窗都与 PDF 无关，建议归位到 150/240/260 等对应文件。

## 264. [maintainability] `src/styles/230-pdf-inline.css:301`

```
.pdf-annotation {
  position: absolute;
  padding: 0;
  border: 1px solid rgba(180, 130, 20, 0.55);
  border-radius: 2px;
  background: rgba(255, 214, 64, 0.28);
```

标注高亮的三套颜色在此文件内出现了两次（`.pdf-annotation.is-green/.is-blue` 与 `.pdf-annotation-color.is-green/.is-blue`），并且 `240-bookshelf.css:80-88` 的 `.pdf-annotation-list-item.is-*` 又硬编码了一遍同一组色值。三处必须手工保持同步，任一调整（含夜间主题需要微调透明度时）都很容易漏改，导致色板与实际高亮不一致。建议在 010-foundation.css 定义 `--anno-yellow/--anno-yellow-soft` 等令牌（并在 `html.theme-night` 覆写透明度），本文件与 240 只引用令牌。

## 265. [maintainability] `src/styles/240-bookshelf.css:171`

```
margin: 0 0 14px;
  padding: 14px 16px;
  border: 1px solid color-mix(in srgb, var(--accent) 38%, var(--line));
```

本文件（240 层）的这些声明会被后续层完全覆盖，实际不生效：250-visual-upgrade.css 重新定义了 `.library-continue`（margin/padding/border/background）、`.library-continue-kicker`、`.library-continue-main strong`、`.library-continue-main > span:last-child`、`.notes-jump`（background）与 `.notes-jump button.is-active`。结果是“调 240 没反应”的排障陷阱。建议只保留一处定义（按 src/styles.css 的分层约定，跨层修正应集中到 260-late-polish.css），并删除本文件中重复的声明。

## 266. [maintainability] `src/styles/250-visual-upgrade.css:233`

```
.workspace {
  grid-template-columns: 232px minmax(0, 1fr) 500px;
}
```

这是一条被后续层完全覆盖的死规则：`src/styles.css` 的引入顺序是 250 → 260，而 `260-late-polish.css:304` 用相同特异性重新声明了 `.workspace { grid-template-columns: 232px minmax(0,1fr) 6px var(--side-width,500px) }`（四列，含拖拽条）。因此本行以及下面 `@media (max-width: 1200px)` 里的 `.workspace { 208px minmax(0,1fr) 460px }`（同样被 260:333 覆盖）都不会生效，改动此处只会让维护者误以为调整了布局。同一段里 `@media (max-width: 1180px)` 的 `.topbar-book/.topbar-book-button { max-width: 140px }`、`.topbar-right .model-pill { max-width: 150px }` 也被 260:185-193 覆盖为 112px/128px。

建议：删除这些与后续层冲突的声明（或按项目注释约定“跨模块修正放到 260”统一放到 260），避免三列/四列两套布局定义并存。

## 267. [maintainability] `src/styles/250-visual-upgrade.css:652`

```
.book-cover-frame,
.book-spine {
  background: #3f444b;
  box-shadow: 0 6px 16px rgba(20, 22, 25, 0.14);
}
```

文件头声明“所有尺度集中在顶部令牌，组件只引用变量”，但本层大量硬编码字面色值，绕开了主题系统：`#000`（primary hover）、`#fff`（danger 文字）、`rgba(16,18,22,0.34)` 遮罩、`#16181b/#e6e7e4` 代码块、以及此处书封色板（`#3f444b/#3d5a53/#405566/#6b5c42`）和 `#f2f0ea` 占位文字。`010-foundation.css` 存在 `html.theme-plain`、`html.theme-warm` 多套主题，而这些字面量不会随主题变化；同时本层混用 `--white`（`.note-card`/`.book-card`/`.library-continue`/表单背景）与 `--paper-2`（`.modal`/`.toast`/`.side-panel`/`.sidebar`）作为同级卡片表面，两种主题下会出现两种白，层级关系不稳定。

建议：把这些色值收敛为语义令牌（如 `--surface`、`--overlay-ink`、`--code-bg`/`--code-fg`、`--cover-*`），并在 `:root` 与各主题块中分别赋值。

## 268. [maintainability] `src/styles/260-late-polish.css:32`

```
.note-group .kind-badge,
.note-group .author-badge,
.note-group .importance-badge {
  padding: 1px 6px;
  font-size: 10px;
  letter-spacing: 0.04em;
}
```

本文件末尾“可读性下限与点击热区”小节用相同选择器把这些字号又改回了 10.5px/10px/10.5px/11px，由于层叠顺序靠后，这里的 10px、10.5px、8.5px、10px 声明全部是死代码。同一文件内两处互相覆盖会让后来者无法判断真实设计值，而且 `.note-section`、`.note-role`、`.backlinks` 仍停留在 10px，并没有真正落实“可读性下限”。建议只保留下限小节的定义，删除前文冲突字号（保留 padding/letter-spacing 等非冲突声明）。

## 269. [maintainability] `src/styles/270-deep-components.css:559`

```
.reader-skeleton {
  max-width: 720px;
  margin: 0 auto;
  padding-top: 2px;
}
```

这段 `.reader-skeleton` 基本是失效规则（dead CSS）：1）`max-width: 720px` 被 `Reader.tsx:1014` 上的内联 `style={{ maxWidth: style.maxWidth }}` 覆盖；2）`padding-top: 2px` 又被后加载的 `275-recent-additions.css:118`（同特异性、顺序更后）覆盖为 6px；3）`040-reader.css:529` 已有一份同名定义（padding-top: 40px）。同一选择器分散在三处且互相覆盖，极易让后续维护者改错地方。建议只保留一处权威定义，或在此注明仅为兜底。

## 270. [maintainability] `src/styles/270-deep-components.css:569`

```
.skeleton-quote {
  height: 72px;
  margin: 26px 0;
  border-radius: 8px;
  background: linear-gradient(90deg, var(--paper-3), var(--paper-2), var(--paper-3));
  background-size: 200% 100%;
  animation: shimmer 1.4s infinite linear;
}
```

两个问题：1）`.skeleton-line.kicker` 与 `.skeleton-quote` 在渲染层没有对应使用（阅读器骨架实际用的是 `skeleton-line skeleton-chapter-kicker`，见 `Reader.tsx:1016`），属于死选择器；2）`.skeleton-quote` 依赖 `040-reader.css:550` 定义的 `shimmer` 关键帧（跨文件隐式耦合），且本文件的 `prefers-reduced-motion` 降级块只覆盖了 `.sk-block`/`.sk-chart-bar`/`.map-skeleton-node`/`.sk-xhs-*`，如果这个选择器将来被启用，减弱动效偏好下仍会持续闪烁。建议删除死选择器；若保留，请改用本文件的 `sk-shimmer` 并加入 reduced-motion 组（顺带把分散在 4 处的 reduced-motion 块合并为一处，避免新增动画时漏登记）。

## 271. [maintainability] `tests/pdf-viewer-smoke.js:16`

```
let pdfButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '原版 PDF')
```

选择器强依赖本地化后的可见文案：`src/components/PdfOriginalView.tsx` 与 `Reader.tsx` 中这些按钮文字/aria-label 都走 `t('原版 PDF')`、`t('更多')`、`t('放大')`，而 `src/lib/locales/en.json` 已提供 “Original PDF” 等英文译文。一旦冒烟环境使用英文语言（或文案微调），脚本会以“找不到原版 PDF 按钮”这种误导性原因失败。建议给这些元素加稳定的 `data-testid`/非翻译属性作为选择依据，或至少同时匹配中英文案。另外 `document.querySelectorAll('button')` 是全文档范围查找，可能命中侧栏/其他区域的同名按钮，建议限定在阅读器容器（如 `.reader` / `.chapter-head-actions`）内。

## 272. [maintainability] `tests/pdf-viewer-smoke.js:43`

```
return { cover: true, canvas: `${canvas.width}x${canvas.height}`, page: pageInput.value, zoom: true }
```

`cover: true` 是无条件硬编码的结论字段：脚本从头到尾没有对封面做任何断言（只等了 `.book-card` 存在），而上方注释明确说明 CI 可能没有 PDF 封面、会退化成文字封面。于是 `[exec] {"cover":true,...}` 这条日志（由 `electron/main.ts` 打印）会持续输出与真实情况无关的“封面已验证”结论，属于误导性结果。建议真实取值，或去掉该字段避免误读。

## 273. [maintainability] `tests/ui-smoke.js:148`

```
const searchButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '搜索')
```

“按中文文本找按钮”的写法在文件里重复了约 20 次（`更多` 入口更是被查找了 3 次），且这里用 `document.querySelectorAll('button')` 全文档扫描：弹窗、其他视图、甚至刚打开的 `.topbar-more-menu` 里的同名按钮都会被命中，存在误点不可见元素导致后续 waitFor 超时的风险。建议抽公共 helper 并限定作用域。

## 274. [maintainability] `tests/ui-smoke.js:181`

```
await waitFor(() => document.querySelectorAll('.search-result').length === 12, '笔记筛选第一页')
```

魔法值散落在流程里：每页 12 条、`>= 3` 个书架按钮、`>= 8` 个划词按钮、`.rename-modal input length === 2`、`.import-pane input[0]/[1]` 位置式取字段、`'龙安灵心 · 女声'` 与 `'longanlingxin_v3.1'`（供应商音色名/ID）、`index === 7` 对应 `生成内容 8`、`timeout = 6000`。分页大小或供应商文案一变就会成片失败，而且位置式索引在字段顺序调整时会静默把作者写进书名。建议把这类业务常量集中到文件顶部命名常量，并优先用 `aria-label`/`data-testid` 定位字段而不是 DOM 顺序。

## 275. [maintainability] `tsconfig.json:2`

```
"compilerOptions": {
    "target": "ES2022",
```

本文件的 compilerOptions 与 `tsconfig.node.json` 几乎逐行重复（target/module/moduleResolution/strict/noUnused*/skipLibCheck/esModuleInterop/allowSyntheticDefaultImports/resolveJsonModule/isolatedModules/noEmit），而 `tsconfig.test.json` 已经采用 `extends` 复用本文件。这种“复制式”配置极易漂移：后续新增严格项（如下述 `noUncheckedIndexedAccess`）时只改一处，主进程与渲染层的校验标准就会不一致，SQLite/IPC 相关的类型漏洞可能在渲染层被拦住、在主进程被放过。建议抽出 `tsconfig.base.json`（或让 `tsconfig.node.json` `extends` 本文件），仅在各自文件中保留 `lib`/`types`/`jsx`/`include` 等真正差异项。

## 276. [maintainability] `tsconfig.json:19`

```
"include": ["src", "shared"]
```

`include` 只覆盖 `src` 与 `shared`，而仓库根目录存在 `vite.config.ts`（`pnpm build:renderer` 实际依赖它），它不属于 `scripts/`，因此三份配置（tsconfig.json / tsconfig.node.json / tsconfig.test.json）都不会对它做类型检查。结果是构建配置里的类型错误（别名、插件参数、`build` 选项写错等）只能在 `vite build` 阶段以难以定位的方式暴露，`pnpm typecheck` / `pnpm verify` 无法拦截。建议把根级 TS 配置文件纳入检查范围。

## 277. [maintainability] `vite.config.ts:7`

```
server: { port: 5173, strictPort: true },
```

开发端口 5173 在三个地方重复硬编码：本文件、`scripts/dev.mjs` 中的 `vite --port 5173 --strictPort`（CLI 参数优先级高于配置文件，会直接覆盖此处设置），以及 `index.html` 的 CSP `connect-src ... ws://localhost:5173 http://localhost:5173`。这带来两个隐患：1) 只改本文件的端口在 `pnpm dev` 下完全不生效（配置形同失效），容易误导排查；2) 若某天绕过 CLI 改了端口，HMR websocket 会被 CSP 直接拦截，表现为热更新静默失效而无明显报错。另外本地优先应用的数据（笔记/SQLite）敏感，建议显式绑定 127.0.0.1，避免 host 语义变化后开发服务器意外监听局域网。

## 278. [documentation] `docs/user-manual.html:243`

```
<p>Key 使用 macOS 系统钥匙串加密后保存在 <code>settings.json</code>，不会以明文写入数据库。设置页只显示末尾四位提示，例如 <code>••••2b4c</code>。</p>
```

Key 存储说明与实际实现不符：electron/settings.ts 使用 safeStorage 派生密钥，密文写在 settings.json；钥匙串不可用时会把明文写进同一个 settings.json，而不是回退到另一个 0600 本地文件。手册里的 0600 权限不能防止同账户进程或备份读取，且 不会明文写入数据库 的说法容易误导。应明确说明明文可能位于 settings.json，提醒用户不要复制或上传该文件，并说明修复钥匙串后需要重新填写全部 Key，包括 Readwise 和千问 TTS Key。

## 279. [documentation] `docs/user-manual.html:675`

```
<li>删除的笔记进入回收站，可以恢复或彻底删除。</li>
```

手册中多处仅说明删除笔记或生成内容后可恢复，但没有写明保留期。实现中笔记、书籍、内容库已删除项通常保留 30 天，并在应用启动时自动清理；应统一补充 30 天上限，避免用户误以为回收站可无限期恢复。

