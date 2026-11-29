# 剩余 575 条 low 的取舍结论

除已完成的 `security`(19) / `bug`(250) / `performance`(61) 外，low 还剩：

| 类别 | 条数 | 结论 |
| --- | --- | --- |
| maintainability | 358 | **不做** |
| other | 66 | 逐条看过，2 条值得做（见下），其余不做 |
| style | 65 | **不做** |
| documentation | 36 | 只做 1 条（`docs/` 口径类，需产品确认，暂不做） |
| test | 19 | **做了 8 条**（剩下的都是 stories 覆盖缺口） |

## 做了的 10 条（都是「假绿」或「用户可见」）

1. `scripts/run-tests.mjs` —— 只扫顶层 `.test.ts`，子目录/其它后缀会静默跳过 → 递归 + 多后缀 + 跳过提示
2. `tests/ai-limiter.test.ts` —— 补 NaN/Infinity/0/负数钳制、排队取消不泄漏并发位
3. `tests/ui-smoke.js` —— 书架按钮换行断言对不可见元素恒真 → 先断言有盒子
4. `electron/db-pdf.ts` —— 标注颜色只做类型断言，未知值会让标注不可见 → 白名单收口
5. `electron/opds.ts` —— DNS/TLS/超时英文串 → 中文可行动提示
6. `src/components/CitationDialog.tsx` —— 异步结果缺 `aria-live`
7. `src/components/Checkbox.tsx` —— 无可访问名 / aria-label 覆盖可见文本时给开发期告警
8. `package.json` —— `verify` 补 `build:renderer`（CSS/打包错误此前无人挡）
9. `tests/pdf-viewer-smoke.js` —— 复核确认封面类型已是实测值（无需改）
10. `tests/ui-smoke.js` —— a11y 汇总已在上轮拆出 `a11ySeriousViolations`（无需改）

## 明确不做的理由

- **maintainability 358 / style 65**：命名、抽取、注释措辞。改动面大、收益不可测，且上一轮
  类似重构（`OrganizeDialog`/`Select` 的 memo 化）反而让整理目录打不开，最后回退。
- **test 11 条（stories 覆盖缺口）**：补 story 只能提升 Storybook 里的可见性，不产生回归保护。
- **documentation 36**：多数是 `docs/user-manual.html` 的措辞与截图，属导出产物口径问题。
- **other 里剩下 64 条**：`import.ts` 丢弃 docx 原文件（要改存储布局）、`context.ts` 检索打分
  要按长度归一化（会改变检索结果，需 A/B）、`pdf-ocr` 的 depth 死数据（要重做章节层级）——
  这三条都值得单独立项，不适合塞进 CR 收尾。

## 如果要继续，建议的顺序

1. `electron/import.ts` 的「文本类导入不可复现」—— 存原始文件，涉及存储布局与迁移
2. `electron/ai/context.ts` 的检索打分归一化 —— 有明确指标（长段落是否挤掉短句），可 A/B
3. `electron/parsers/pdf-ocr.ts` 的章节层级 —— depth 已解析但被丢弃，影响目录质量

---

## 第二轮补充（2026-11-29）：又挑了 15 条，做 13 条

第一轮按类别整组跳过；第二轮改成按「是否会产生静默错误」重新筛（关键词：静默/竞态/
泄漏/未 await/不一致/渲染期/丢数据），从 556 条候选里取前 15。提交 `b0e89f5`。

| 条目 | 判定 |
| --- | --- |
| `electron/ai/jobs.ts:35` 无 chapterId 的非 compose 任务被静默丢弃 | FIXED |
| `electron/ai/lab.ts:576` `filter(Boolean)` 不收窄 → `book!` 断言 | FIXED（类型守卫） |
| `electron/ai/lab.ts:144` 手写 AbortSignal.timeout | FIXED（改用 labTimeout） |
| `electron/ai/genre.ts:3` 死代码 + 体裁文案重复硬编码 | FIXED（删除） |
| `scripts/run-tests.mjs:32` external 清单与生产构建不一致 | FIXED（合到 `scripts/externals.mjs`） |
| `src/hooks/useTasks.ts:181` render 期写 ref | FIXED（移到 effect） |
| `src/components/ConfirmDialog.tsx:86` 与 useDialogFocus 重复处理 Esc | FIXED |
| `src/components/CompareModelDialog.tsx:35` 模型列表失败静默回退 | FIXED（接 error 通道） |
| `src/components/ListenPanel.tsx:67` 朗读 5 万字静默截断 | FIXED（常量 + 提示） |
| `src/lib/mermaid-html.ts:27` 空 catch 吞掉所有异常 | FIXED（console.warn） |
| `src/styles/150-layout.css:615` `.compose-history` 220px 被同特异度规则吃掉 | FIXED（移到规则组之后，实测 220px） |
| `src/styles/070-dialogs.css:923` `'SF Mono'` 硬编码 | FIXED（`var(--font-mono)`） |
| `src/styles/100-qa-echoes.css:211` textarea `outline: none` | FIXED（移两处；常规主题焦点环是 box-shadow，这两处抹掉的是 forced-colors 兜底） |
| `src/lib/reading-stats.ts:22` 键校验与 mergeStats 不一致 | 复查：已在前一批修好，`pickDays` 已用 `DAY_KEY_PATTERN` |
| `scripts/test-ui-pdf.mjs:32` 超时与失败同码 | 复查：已有超时专属文案 + exit 124 |
| `package.json:65` 原生依赖用 caret 范围 | **不做**：`pnpm-lock.yaml` 已锁定精确版本，安装走 frozen lockfile；caret 只在有人主动 `pnpm update` 时生效，那种改动本就该逐行审 diff。锁 20+ 个依赖只会制造 lockfile churn |

剩下的 541 条（可维护性/风格/文档措辞/stories 覆盖）仍然不做，理由同上。
