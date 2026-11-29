# NEEDS-DECISION 收尾（2026-11-29，提交 `8a27c2c`）

评审里标 `NEEDS-DECISION` 的 58 行表格记录中，复核后先处理最值得动的 4 条：

| 条目 | 判定 |
| --- | --- |
| `.github/workflows/ci.yml:3` 无顶层 `permissions` | **已修（更早批次）**：顶层 `permissions: contents: read`，工件读写按 job 单独提权 |
| `index.html:6` 硬编码 `ws://localhost:5173` + CSP 缺指令 | **已修（更早批次）**：CSP 已有 `object-src` / `base-uri` / `form-action`；dev 的 HMR 地址改为 `%DEV_CONNECT_SRC%` 占位符，由 `vite.config.ts` 按 command 注入（serve 注入 ws/http，build 注入空串） |
| `src/App.tsx:463 / 609` 渲染期写 ref（`backgroundViewRef` / `shelfActions`） | FIXED：移到提交后的 effect（不写依赖数组＝每次提交同步一次）。安全性依据：`useBookshelf` 完全没有 effect，`actions.current` 只在 `useCallback` 内部读；`isJobVisible` 只在 IPC 事件回调里读，事件最早晚于本次提交的 effect 队列 |
| `docs/user-manual.html:523` OPDS 走 http 时 Basic Auth 明文过网 | FIXED：补警示段（base64 只是编码不是加密，公网书库必须 https，http 仅限内网/本机自建） |

## 仍然开着、需要产品口径确认的

这些不是「不会改」，而是改了会牵动用户可见行为或数据结构，需要先定方向：

- `useNoteStore`：`refreshNotes` 同时承担「导航刷新」与「写入后必刷」，职责拆分涉及多处调用方
- `src/lib/lab-scope.ts:22`：空 `chapterId` 得到 `chapter:` 这个 scope，与「没选章节」的其它语义重名
- `docs/user-manual.html` 系列：手册属导出产物，改口径需要同时决定「是否重新导出截图」
- `shared/types.ts:977` 一类：复核结论是「部分不成立」，剩下的需要产品判断要不要支持某个模型标识

## 验证

`typecheck` / 349 tests（0 fail）/ `check:docs` / `test:ui`（含 `aiJobs`、`streaming` 恢复路径）全部通过。
