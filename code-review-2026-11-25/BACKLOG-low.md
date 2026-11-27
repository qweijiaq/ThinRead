# low(security+bug) 剩余清单

**已清空。** 905 条 low 里按用户口径只做 `security` + `bug` 两类，共 **269 条**，全部有判定：

| 判定 | 条数 |
| --- | --- |
| FIXED | 232 |
| SKIPPED（实测驳回或确认已修） | 41 |
| NEEDS-DECISION | 6 |
| DEFERRED | 2 |

> 日志行共 281 行，因为 hooks-lib 线有两批用了重叠编号（12 行重复），去重后即 269 条。
> 未做的 low 类别：maintainability 358、other 97、style 65、performance 61、documentation 36、test 19。

逐条记录见 `fix-log-low-{electron,components,hooks-lib,misc}.md`。
