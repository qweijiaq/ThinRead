# low/performance 待修：components（9 条）

## 1. `src/components/ContentView.tsx:446`

```
{Math.ceil(total / PAGE_SIZE) > 1 ? (
```

**Maintainability / Performance：重复计算与每渲染重算 Markdown**

1. `Math.ceil(total / PAGE_SIZE)` 在本文件出现 4 次（含 `purgeAll` 之外的分页判断），应抽成 `const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))`，避免将来改动分页规则时漏改。
2. `<Markdown text={contentToMarkdown(selected)} />` 每次父组件渲染（包括输入搜索词、点收藏、busy 变化）都会把整篇内容重新转成 Markdown 字符串，长文（整本成稿 / 对话）时开销明显。建议 `const previewText = useMemo(() => (selected ? contentToMarkdown(selected) : ''), [selected])`，配合 `Markdown` 已有的 `memo` 才能真正跳过重渲染。

## 2. `src/components/KnowledgeMap.tsx:421`

```
for (let tick = 0; tick < 220; tick++) simulation.tick()
    simulation.stop()
```

220 次 `simulation.tick()` 在渲染进程主线程同步执行，`data` 每次刷新或点击“重新布局”都会重跑，节点较多时会明显阻塞交互（白屏/掉帧）；另外这里的 `simulation.stop()` 是冗余调用——simulation 创建时已 `.stop()`，手动 tick 不会启动计时器。建议把迭代次数抽成常量并考虑降到 ~120，或将布局放到 `requestIdleCallback`/Web Worker 中。

## 3. `src/components/LabPdfPage.tsx:72`

```
}, [bookId, page])
```

该 effect 依赖原始字符串 `page`，因此页码输入框每敲一个字符都会发起一次 IPC 读取：输入 “120” 会依次查询 `pdf:book:1`、`pdf:book:12`、`pdf:book:120`，中间态还会把 `result` 置空造成内容闪烁。建议只对合法整数、并做去抖（或在 blur/提交时才加载缓存）后再查询。

## 4. `src/components/ListenPanel.tsx:415`

```
for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
        if (exportCancelRef.current) throw new Error('cancelled')
```

**导出耗时与取消响应。** 这里对每段串行等待 `bridge.synthesizeTts`，数百段时耗时线性叠加；在保持段序与取消语义的前提下可用有限并发（如 3~4 路一批，结果按 `segmentIndex` 落位）明显缩短导出时间。另外 `cancelFullAudio()` 只置标志位，取消发生在长请求 in-flight 时用户仍要等当前段返回，且取消后没有任何“已取消”反馈（catch 里被静默吞掉），建议补一条 notice 并考虑给 IPC 调用加超时。

## 5. `src/components/NotesLibrary.tsx:91`

```
}, [bookId, kind, tag, query, refreshTick])
```

与下面的笔记列表请求不同（那里有 180ms debounce），audit 聚合请求会在每次按键时立刻发起一次全量统计查询。搜索是「标题或内容」全文筛选，聚合成本不低，连续输入会放大主进程/SQLite 压力。建议抽出同一个 debounce（或 `useDeferredValue(query)`），让 audit 与列表请求共享延迟。

## 6. `src/components/OrganizeDialog.tsx:76`

```
const ordered = [...chapters].sort((a, b) => a.idx - b.idx)
```

`ordered` 在每次渲染都重新拷贝并排序整本目录（一本书可能有上千章节），且勾选任一行会触发整列表重渲染。建议用 `useMemo(() => [...chapters].sort((a,b)=>a.idx-b.idx), [chapters])`，并把单行渲染逻辑抽到组件外的 `React.memo` 行组件（注意不要在组件内部声明新组件）。另外这里的计数用的是 `chapters.length`，而列表用的是 `ordered`，建议统一用 `ordered.length` 保持一致。

## 7. `src/components/Select.tsx:51`

```
const filteredOptions =
    searchable && needle
      ? options.filter(
          (option) =>
            option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
        )
      : options
```

`filteredOptions`、`selected`、`selectedIndex` 每次渲染都重新 filter/find，且组件自身还因 `activeIndex`、`query`、`position` 的变更频繁重渲染；模型列表可能上百项，父组件（如 TopBar/Reader 设置面板）高频更新时这里会成为无谓开销。建议用 `useMemo` 缓存过滤结果，并把 `openMenu`/`choose`/`moveActive` 用 `useCallback` 包一下（选项 ref 回调目前是每次渲染新建的箭头函数，会导致所有选项的 ref 反复解绑重绑）。

## 8. `src/components/WeeklyReviewsView.tsx:26`

```
if (!cancelled) setItems(list.slice(0, 200))
```

`slice(0, 200)` 与主进程重复且魔法数字硬编码：`electron/db-reading.ts` 的 `listWeeklyReviews(limit = 200)` 已经做了 `Math.min(Math.max(limit, 1), 500)` 的 clamp 并按 `updated_at DESC` 返回，渲染端再截断一次既无实际作用（属于冗余逻辑），又把业务上限 200 硬编码进了组件。更关键的是截断是静默的——用户看不到“仅展示最近 200 条”，会以为这就是全部历史（历史周复盘不可再生，属于易被误解的数据可见性问题）。建议共用一个 `shared/` 里的常量，并在截断发生时给出提示或提供分页/加载更多。

## 9. `src/stories/XhsPagePreview.tsx:27`

```
}, [plan, pageIndex, theme])
```

`plan` 是对象引用依赖：Storybook 的 args 或父组件每次重建 `XhsCarouselPlan` 对象（字面量/工厂函数）都会改变引用，导致本 effect 在每次渲染时重跑，整页 canvas 被重复重绘。建议把依赖收窄为真正影响绘图的原始值（如 `plan.id`、`pageIndex`、`theme`），或在上游用 `useMemo` 稳定 `plan`，避免不必要的重复绘制开销。

