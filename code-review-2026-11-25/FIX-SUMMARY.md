# 修复结果汇总（2026-11-25）

全量 CR（2142 条意见）中筛出的 **11 critical + 196 high = 207 条**，分 4 条线修复。

| 线 | 条目 | FIXED | 其它 |
| --- | --- | --- | --- |
| electron | 74 | 74 | - |
| components | 52 | 51 | NEEDS-DECISION 42 |
| hooks-lib | 35 | 34 | NEEDS-DECISION 20 |
| misc | 46 | 42 | SKIPPED 5, NEEDS-DECISION 11, NEEDS-DECISION 12, NEEDS-DECISION 38 |

**合计 207 条：FIXED 201，其余 6 条见下。**

## 仍未修复的条目

| 线 | # | 位置 | 判定 | 原因 |
| --- | --- | --- | --- | --- |
| components | 42 | `src/components/Reader.tsx:1339` | NEEDS-DECISION | 未改代码。核实：`electron/html.ts` 的 `sanitizeChapterHtml`（tag/attr allowlist）已被 epub/mobi/text-book 解析器、`ai/format.ts` 和 `chapters:save-content`(ipc.ts:974) 调用；缺的是**网页导入**（`parsers/url.ts` 返回原始 `contentHtml` → `importUrlBook` → `persistParsedBook`，全链路无净化，`db-books` 也没有）以及历史遗留行，所以 URL 书的 `chapter.html`/`translatedHtml` 会带着 `<script>`/`on*` 直接进渲染层。渲染层没有现成净化依赖（`sanitize-html` 只在 Electron 侧，渲染进程引它会打进 renderer bundle）。**方案 A 入库层**：在 `parseUrl`/`importUrlBook` 收口处调用 `sanitizeChapterHtml`（渲染层零改动、只清一次、能覆盖译文；代价是需改 electron 线文件 + 历史数据要重解析）。**方案 B 渲染层**：在 Reader 里对 `html`/`translatedHtml` 做 DOMParser+allowlist 净化或引入 DOMPurify（每次渲染都要付一遍成本、易与主进程 allowlist 漂移；引 DOMPurify 属新增依赖）。建议 A 为主 + B 只做 script/on* 的兜底。 |
| hooks-lib | 20 | `src/lib/audio-export.ts:145` | NEEDS-DECISION | 未改代码。要真正压掉峰值（parts ~259MB + merged ~259MB + WAV 130MB + base64 173MB + MP3 chunks 叠加到 GB 级）必须改架构：边解码边写入预分配缓冲、用 Blob/ObjectURL 替代 WAV base64 副本，并调整 `combineAudioSegments` 的返回契约（wav ArrayBuffer + 两个 base64 字符串），调用方 ListenPanel / 导出链路要跟着改。属于跨文件重构，按本轮边界只记录不落地。 |
| misc | 5 | `.github/workflows/release.yml:142` | SKIPPED | 误报：actions/download-artifact@v4 在不指定 name/pattern 时本就会下载全部 artifact，与这里的 merge-multiple 用法一致，无需加 name。 |
| misc | 11 | `docs/user-manual.html:878` | NEEDS-DECISION | `docs/user-manual.html` 属导出产物，且需要同时决定「文档口径 + 导出脱敏」，跨产品决策，本轮不动。 |
| misc | 12 | `index.html:6` | NEEDS-DECISION | 根 `index.html` 的 CSP 改动会影响 dev 与生产两套加载路径，需要单独验一轮，越出本轮改动面。 |
| misc | 38 | `src/App.tsx:587` | NEEDS-DECISION | `src/App.tsx` 越出本轮改动面（仅允许 scripts/tests/browser-extension/src/styles）：解锁流程需要把 `loadAppData()` 拆成「必要项失败即报错 / 非必要 hydrate 失败可降级」。 |

## 验证

```
pnpm typecheck    → PASS
pnpm test         → 310 tests / 309 pass / 0 fail / 1 skip
pnpm build:renderer → PASS
pnpm check:boundaries → PASSED
pnpm test:ui      → [ui-smoke] PASSED（a11yViolations 0、horizontalOverflow 0、xhsPages 3、contentPurge true）
pnpm test:e2e     → [e2e-real] PASSED（真实 provider：opencode-go / deepseek-v4.1-flash，笔记 6 条 / 成文 523 字 / 播客 839 字 8+8 轮 / 排版通过）
```

新增测试：`tests/url-import-sanitize.test.ts`、`tests/shots-helpers.test.ts`，并扩展了 `tests/data-safety.test.ts`（合并书籍保划线/书签/阅读位置的回归用例，已验证：去掉修复后该用例会失败）。

---

## medium 批次（2026-11-26 凌晨）

1030 条 medium 分 12 波处理，累计落判定 **944 条**：

| 判定 | 条数 |
| --- | --- |
| FIXED | 843 |
| SKIPPED（实测驳回） | 59 |
| NEEDS-DECISION | 30 |
| DEFERRED | 8 |
| LOW-VALUE / 局部 | 4 |

剩余约 88 条见 `BACKLOG.md`。medium 记录见 `fix-log-medium-{electron,components,hooks-lib,misc}.md`。

门禁（每波都过）：`pnpm typecheck` / `pnpm test`（328 用例 / 327 通过 / 0 失败）/ `pnpm build:renderer` / `pnpm test:ui` / `pnpm test:ui:pdf`。

### 这批里值得一提的真回归（都被门禁抓到并修掉）

- 合并书籍的 `SAVEPOINT` 与 `replaceAiNotes` 的 `BEGIN` 撞车（cannot start a transaction within a transaction）→ 抽出可嵌套的 `withTransaction`。
- `flow-image` 的 pattern 平铺只画了四份 tile，整张图只剩 30.8% 墨量 → 改 3×3 九份，逐像素复测差异 0。
- 阅读小结新增二次确认后 smoke 超时；小红书预览从 dataURL 改 blob URL 后 smoke 的断言不再成立 → 都是改测试（并加严：要求图片真的解码出像素）。
- `.reader` 的 `scroll-behavior: smooth` 让阅读位置恢复读到中间值；`.topbar-more-menu` 整块是拖拽区导致菜单点不动 → CSS 实测抓出来的。
