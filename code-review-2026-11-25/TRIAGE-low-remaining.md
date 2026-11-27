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
