# low 修复日志：hooks-lib（配额 20 / 共 54）

范围：`shared/ipc-schemas.ts`、`src/hooks/*`、`src/lib/*`。不改 `src/components/`、`src/App.tsx`、`electron/`。

判定口径：`FIXED` = 真 bug 且有最小 diff；`SKIPPED` = 代码已落实；`LOW-VALUE` = 纯风格/无行为差异；`NEEDS-DECISION` = 需决策或需要越界改动。

| 序号 | 位置 | 判定 | 说明 |
| ---- | ---- | ---- | ---- |

| 序号 | 位置 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | — | FIXED | shared/ipc-schemas 新增 suggestedFileNameSchema：控制字符与路径分隔符换空格、折叠空白、空串拒绝，应用于 saveText/saveTextFile。 |
| 2 | — | FIXED | code-language 新增 aliasOf()，用 hasOwnProperty 守卫替代原型链命中。 |
| 3 | — | FIXED | 抽出 src/lib/escape-html.ts（补单引号转义），highlight 与 blog-export 改引用；electron 侧两份同类实现越界未动。 |
| 4 | — | FIXED | 7 处可选选项对象 .optional() → .nullish()，主进程已全部用 options?.x 取值，传 null 安全。 |
| 5 | — | FIXED | useBookTranslation 的 event.failed 改 Array.isArray 判定，跨进程缺字段不再抛 TypeError 吞掉提示。 |
| 6 | — | FIXED | useBookshelf 给 setProgress 单独 catch + 针对性 toast，不再污染「打开章节失败」。 |
| 7 | — | FIXED | refreshBook 同章分支并行刷新 listChapterMarks，按 chapterSeq 防旧章覆盖。 |
| 8 | — | FIXED | 删除当前书时补 resetChapterView/resetBookView/refreshBookmarks。 |
| 9 | — | FIXED | useCoreMode 用 DEFAULT_CORE_MODE + 白名单解析，等于默认值时 removeItem。 |
| 11 | — | FIXED | useGeneration 新增 cancelRequestedRef：先置位再发 IPC，丢弃在途 partial，取消失败时撤销标记。 |
| 12 | — | FIXED | useNavigation 用单调自增 nextNavKey 替代 Date.now()。 |
| 13 | — | FIXED | useReaderSession 新增 pendingContext，书/章一变即丢弃残留 pendingNoteId。 |
| 14 | — | SKIPPED | 主进程 createChapterMark 已对空白 quote 抛「没有选中文字」，渲染端无需重复拦截。 |
| 26 | — | FIXED | code-language 拆出 looksLikeTypeScript（只认 interface X / type X =），置于 JS 判据之前。 |

## 第 1 波小结（1–26 抽样）

13 FIXED + 1 SKIPPED。覆盖：IPC 边界文件名清洗、原型链污染守卫、可选参数 nullish 契约、
进度/取消/导航的时序守卫、`escape-html` 抽出共用。
收尾由我补跑：typecheck 绿、331 用例 330 通过 0 失败、check:boundaries 通过。

