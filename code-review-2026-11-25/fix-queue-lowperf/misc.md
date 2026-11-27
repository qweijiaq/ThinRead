# low/performance 待修：misc（15 条）

## 1. `.github/workflows/ci.yml:56`

```
ui-smoke:
    needs: check
    runs-on: macos-latest
```

`ui-smoke` 跑在 `macos-latest`（macOS runner 额度/计费通常是 Linux 的 10x，且公共仓库配额有限），但没有任何跳过条件：Draft PR、纯文档改动也会在 macOS 上完整装依赖 + 起 Electron + 截 20 张 Storybook 图。建议至少跳过 draft PR，必要时再配 `paths-ignore: ['**.md', 'docs/**']`。

## 2. `.github/workflows/ci.yml:75`

```
key: electron-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}
```

Electron 缓存 key 里带了 `hashFiles('pnpm-lock.yaml')`，锁文件任何一行变动（哪怕只是无关依赖版本 bump）都会整条缓存 miss，而这里没有 `restore-keys`，macOS runner 只能重新下载 ~100MB 的 Electron 二进制，直接挤压 `timeout-minutes: 20` 的余量，也拖慢最贵的 macOS job。

## 3. `.github/workflows/release.yml:36`

```
key: electron-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}
```

Electron 缓存键缺少 `restore-keys`，任何 lockfile 变更都会完全 miss 并重新下载 Electron 二进制；同时 `package` job 没有缓存 `~/Library/Caches/electron-builder`（dmgbuild、winCodeSign 等工具链），而该 job 并未复用 verify 的缓存，导致每次发布都要重复下载。建议加上 `restore-keys: electron-${{ runner.os }}-`，并把 electron-builder 缓存目录纳入 path（`~/.cache/electron` 在 macos runner 上基本用不到，可去掉）。

## 4. `docs/user-manual.html:474`

```
<p><img src="features/08-import.png" alt="导入书与划线"></p>
```

本手册内嵌 12 张全宽 PNG 截图（CSS 中 img 为 width:100%），均未加 loading="lazy"，也没有显式 width/height。单页长文档下首屏会一次性拉取全部截图，且图片解码时会反复触发重排（CLS）。建议给正文截图加 loading="lazy" decoding="async" 与尺寸属性，并考虑提供 WebP/压缩版本。

## 5. `package.json:41`

```
"@breezystack/lamejs": "^1.2.7",
    "@huggingface/transformers": "^4.3.2",
    "@napi-rs/canvas": "^1.0.13",
    "highlight.js": "^11.12.0",
    "pdfjs-dist": "^5.0.0"
```

依赖归类不当导致产物体积无谓膨胀：`highlight.js` 与 `@breezystack/lamejs` 只在渲染进程使用（`src/lib/highlight.ts` 的 `import('highlight.js/lib/common')`、`src/lib/audio-export.ts` 的 `Mp3Encoder`），已由 `vite build` 打进 `dist/`；而 electron-builder 的 `files` 只收 `dist/**/*`、`dist-electron/**/*`，`dependencies` 里的包又会被整体复制进 app.asar —— 结果是这两份代码被打包两遍（highlight.js 含全部语言定义，体积不小）。

对比之下 `@napi-rs/canvas` / `pdfjs-dist` / `@huggingface/transformers` 留在 `dependencies` 是正确的，因为 `scripts/build-electron.mjs:9` 把它们标记为 esbuild external，主进程运行时必须从 node_modules 解析。

建议把 `@breezystack/lamejs`、`highlight.js` 移入 `devDependencies`。

## 6. `scripts/build-electron.mjs:19`

```
await build({
  ...shared,
  entryPoints: ['electron/preload.ts'],
  outfile: 'dist-electron/preload.cjs',
  format: 'cjs',
})
```

**独立异步操作串行执行**：main 与 preload 两次构建互不依赖（输出文件不同），此处顺序 `await` 会让构建耗时接近两倍。按项目规范，独立的异步操作应使用 `Promise.all` 并行；同时并行也保证了“任一侧失败时另一侧不会被跳过”的一致性失败语义。

## 7. `scripts/pdf-render.swift:27`

```
for pageNumber in pages {
```

每页都会创建位图和大量 AppKit/CoreGraphics 临时对象，而脚本没有显式的 `autoreleasepool`。调用方可能一次传入整本书的插图页（数百页），autoreleased 对象会持续累积造成内存无上限增长，进而放大 `NSBitmapImageRep` 初始化失败的概率。建议把循环体抽成函数并用 `autoreleasepool { render(page:) }` 包裹（注意 pool 闭包内不能用 `continue`，需改为 `return`）。

## 8. `src/styles/010-foundation.css:137`

```
text-rendering: optimizeLegibility;
```

`text-rendering: optimizeLegibility` 写在 `body` 上会继承到整棵 DOM。在 Blink 里这个值会强制走较慢的排版路径（启用 kerning/ligatures 的完整 shaping），而本项目核心场景是渲染 EPUB/PDF 长章节正文（`040-reader.css`），对滚动/重排时的文本布局开销有实际影响，且现代字体默认已开启 kerning，收益基本为零。建议移除（保持默认 `auto`），如确需连字只在 Reader 正文这一个选择器上开启。

## 9. `src/styles/040-reader.css:41`

```
.reader-progress span {
  display: block;
  height: 100%;
  background: var(--reader-accent);
  transition: width 0.12s linear;
}
```

进度条用 `width` + `transition: width` 驱动，会在滚动过程中每一帧触发布局（layout）与重绘；在长章节高频 `scroll` 回调下属于可避免的主线程开销。建议改为合成层属性：固定 `width: 100%`，用 `transform: scaleX(var(--progress))` + `transform-origin: left` 并只对 `transform` 做过渡。

## 10. `src/styles/110-listen.css:217`

```
font-size: 15px;
  line-height: 1.9;
  text-align: left;
```

`190-map-flow.css:516` 之后会给 `.listen-sentence` 追加 `content-visibility: auto; contain-intrinsic-size: auto 48px`。但按这里的 `font-size: 15px` + `line-height: 1.9` + 上下 `padding: 6px` 计算，单句约 40px，而两到三句换行时为 70–100px；用 48px 作为占位高度会让 `.listen-body` 的滚动条高度/位置随句子进入视口而反复跳变，自动跟随当前句（`currentRef` scrollIntoView）时也更容易定位偏移。建议按典型句长重新估一个占位高度，或干脆不对可聚焦的朗读按钮启用 content-visibility（章节朗读列表长度有限，收益很小）。

## 11. `src/styles/270-deep-components.css:143`

```
background-size: 220% 100%;
  animation: sk-shimmer 1.5s var(--ease-out) infinite;
}
```

骨架屏的流光靠动画 `background-position` 实现，这不是可合成属性，每一帧都会触发重绘。列表类骨架（如 6 张笔记卡 × 4 个块、内容列表、书架卡片）同屏会有数十个此类元素持续动画，加载期间主线程/绘制压力偏高，低端机型上可能出现掉帧。建议改为伪元素 + `transform: translateX` 动画，或对同一容器只保留一个动画层。

## 12. `tests/ui-smoke.js:115`

```
for (let index = 0; index < 35; index++) {
```

同一个循环里 `createNote` 与 `saveLabArtifact` 互不依赖，却是串行 await，35 轮共 70 次 IPC 往返；整个冒烟脚本还受 `scripts/test-ui.mjs` 的 120 秒 SIGKILL 预算约束。建议每轮用 `await Promise.all([...])`（或按 5~10 条分批并行）造数据，可稳定省掉数百毫秒到数秒。

## 13. `tests/ui-smoke.js:610`

```
await waitFor(() => document.body.innerText.includes('UI 导入测试'), '导入后打开新书', 8000)
```

在 8 秒超时里以 80ms 间隔轮询 `document.body.innerText`，每次读取都会强制整页布局/重排（本用例此刻文档已含书架 + 大量笔记/内容行），代价很高。建议先定位到承载书名/书名的具体容器再断言，或改用 `.book-card` 文本匹配（`querySelectorAll('.book-card')` + `textContent`），避免整页 innerText 反复计算。

## 14. `tsconfig.test.json:7`

```
"include": ["tests", "src", "shared", "electron"]
```

include 与另两份配置高度重叠：src/shared 已由 tsconfig.json 检查，electron/shared 已由 tsconfig.node.json 检查，而 package.json 的 `typecheck` 会串行跑这三个 program，导致同一批源文件被解析、检查三遍（verify 耗时线性放大），并且由于上下文差异可能对同一文件报出互相矛盾的错（例如主进程源码在本配置带 DOM 可通过，在 node 配置下报 `window` 未定义）。
其实测试文件里 import 的 src/electron/shared 模块会被 TS 自动纳入 program，无需显式 include；建议 include 收敛为 `["tests"]`（配合上一条拆出 node 上下文配置），或改用 project references（`composite` + `references`）复用检查结果。另外 `"noEmit": true` 与基线及命令行 `tsc --noEmit -p` 三处重复，可删除该冗余项。

## 15. `tsconfig.test.json:7`

```
"include": ["tests", "src", "shared", "electron"]
```

`src`、`shared`、`electron` 三个目录在此处被重复纳入类型检查：它们已分别由 tsconfig.json（`src`+`shared`）与 tsconfig.node.json（`electron`+`shared`+`scripts`）覆盖，而本文件唯一消费方就是 `pnpm typecheck` 里的第三次 `tsc` 调用。加上 TypeScript 本来就会顺着 tests 里的 `import ... from '../electron/...'`、`'../src/...'` 自动把这些模块拉进 program，因此显式列出来只会让同一批源文件在一轮 typecheck 中被完整检查 2～3 遍（tests 目录有 90+ 个用例文件，CI 耗时明显放大）；此外用带 `DOM` lib 与 `vite/client` 全局声明的本配置去检查 electron 主进程代码，得到的检查结果与 tsconfig.node.json（纯 ES2022 + node types）并不等价，同一份主进程代码在两个配置下报错不一致，后期排错时容易误判。建议 include 只保留 `tests`（其余被 import 的文件自然会被检查）。

