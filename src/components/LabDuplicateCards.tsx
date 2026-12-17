import { Button } from './Controls.js'
import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { LabDuplicatePair } from '../../shared/types.js'

const TOOL = 'lab-dedupe'

/** 为重复笔记对生成稳定的列表键。 */
function pairKey(pair: LabDuplicatePair): string {
  return `${pair.keepId}:${pair.mergeId}`
}

/** 安全提取非字符串字段为空字符串。 */
function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 把 artifact 里读出来的「配对数组」校验成真正可用的 `LabDuplicatePair[]`。
 *
 * `JSON.parse(...) as LabDuplicatePair[]` 只是编译期断言：旧版本写入、被同步/手工改过的
 * content 里可能有 null、缺 `keepId`/`mergeId`、`score` 不是数字的条目。这类条目只要漏进来
 * 就会渲染成 `NaN%`，点击后把 `undefined` 传进 `bridge.mergeNotes(keepId, mergeId)`——
 * 主进程 `getNote(keepId)` 没有空值保护，会在 `keep.bookId` 处抛 TypeError。
 *
 * 这里逐字段兜底（字符串缺省 ''，score 非有限数直接丢弃），并保留原有的两条业务规则：
 * 只留同章配对（`keepChapterId === mergeChapterId`，跨章相近内容本来就明确不支持合并）、
 * 以及 keep/merge 不能是同一条笔记。
 */
function normalizePairs(raw: unknown): LabDuplicatePair[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const pairs: LabDuplicatePair[] = []
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const keepId = text(row.keepId)
    const mergeId = text(row.mergeId)
    const keepChapterId = text(row.keepChapterId) || null
    const mergeChapterId = text(row.mergeChapterId) || null
    if (!keepId || !mergeId || keepId === mergeId) continue
    if (!keepChapterId || keepChapterId !== mergeChapterId) continue
    const score = typeof row.score === 'number' && Number.isFinite(row.score) ? row.score : null
    if (score === null) continue
    const pair: LabDuplicatePair = {
      keepId,
      keepTitle: text(row.keepTitle),
      keepBookTitle: text(row.keepBookTitle),
      keepChapterId,
      keepChapterTitle: text(row.keepChapterTitle) || null,
      keepPreview: text(row.keepPreview),
      mergeId,
      mergeTitle: text(row.mergeTitle),
      mergeBookTitle: text(row.mergeBookTitle),
      mergeChapterId,
      mergeChapterTitle: text(row.mergeChapterTitle) || null,
      mergePreview: text(row.mergePreview),
      score,
    }
    const key = pairKey(pair)
    if (seen.has(key)) continue
    seen.add(key)
    pairs.push(pair)
  }
  return pairs
}

/** 渲染实验台重复项卡片组件。 */
export function LabDuplicateCards(): JSX.Element {
  const [pairs, setPairs] = useState<LabDuplicatePair[]>([])
  const [loading, setLoading] = useState(true)
  const [merging, setMerging] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<number>(0)
  const [hydrated, setHydrated] = useState(false)
  const savedSnapshotRef = useRef<string | null>(null)
  /** 恢复出来的队列长度；`load()` 只在它为 0 时自动跑。 */
  const restoredCountRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    void bridge.getLabArtifact(TOOL).then((artifact) => {
      if (cancelled) return
      if (artifact) {
        try {
          const parsed = JSON.parse(artifact.content) as { pairs?: unknown; done?: unknown }
          // 一次校验完成：结构、同章约束、keep/merge 不同图、score 可为 NaN 全在这里拦。
          const restored = normalizePairs(parsed.pairs)
          restoredCountRef.current = restored.length
          setPairs(restored)
          if (typeof parsed.done === 'number' && Number.isFinite(parsed.done)) setDone(parsed.done)
        } catch {
          // 忽略旧格式。
        }
      }
      setHydrated(true)
    }).catch((err: unknown) => {
      if (cancelled) return
      setError(`${t('加载已保存的重复卡片失败')}：${err instanceof Error ? err.message : String(err)}`)
      setHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!hydrated) return
    const snapshot = JSON.stringify({ pairs, done })
    // 首次只是把存档回灌进 state，不写回：否则解析失败/被过滤成空数组时会立刻覆盖用户队列。
    if (savedSnapshotRef.current === null) {
      savedSnapshotRef.current = snapshot
      return
    }
    if (savedSnapshotRef.current === snapshot) return
    savedSnapshotRef.current = snapshot
    void bridge
      .saveLabArtifact({
        tool: TOOL,
        scope: 'latest',
        title: t('卡片去重'),
        content: snapshot,
      })
      .catch((err: unknown) => {
        // 写盘失败要让用户知道：合并计数与剩余队列只在内存里，重启就丢。
        setError(`${t('保存失败')}：${err instanceof Error ? err.message : String(err)}`)
      })
  }, [hydrated, pairs, done])

  /**
   * 在途扫描的令牌。每次 `load()` 自增，只有「最后发起的那次」能写 state；
   * 卸载时也自增一次，等于给所有在途请求打上 cancelled 标记（切 Lab 工具页后不再往
   * 已卸载组件写 state）。
   */
  const loadTokenRef = useRef(0)
  useEffect(() => {
    return () => {
      loadTokenRef.current += 1
    }
  }, [])

  /** 加载相关数据。 */
  async function load(): Promise<void> {
    const token = ++loadTokenRef.current
    setLoading(true)
    setError(null)
    try {
      const found = await bridge.findDuplicateNotes()
      if (token !== loadTokenRef.current) return
      setPairs(found)
    } catch (err) {
      if (token !== loadTokenRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (token === loadTokenRef.current) setLoading(false)
    }
  }

  // 自动扫描只在「没恢复出任何已存队列」时才跑：恢复副作用与扫描曾无条件并发，谁后完成
  // 谁覆盖 `pairs`——扫描结果会冲掉刚恢复的队列（或反之），最终写进 artifact 的内容不确定。
  useEffect(() => {
    if (!hydrated) return
    if (restoredCountRef.current > 0) {
      // 恢复出队列就不扫了，但要结束 loading（初始值是 true），否则「重新扫描」永远停在
      // 「扫描中…」并且禁点。
      setLoading(false)
      return
    }
    void load()
  }, [hydrated])

  /** 合并数据。 */
  async function merge(target: LabDuplicatePair): Promise<void> {
    // 串行合并：并发时基于同一份快照按下标删除会删错条目。
    if (merging !== null) return
    const key = pairKey(target)
    setMerging(key)
    setError(null)
    try {
      await bridge.mergeNotes(target.keepId, target.mergeId)
      // 按身份删除，并清掉所有还引用被合并掉的 noteId 的残留配对。
      setPairs((current) =>
        current.filter((pair) => pair.mergeId !== target.mergeId && pair.keepId !== target.mergeId),
      )
      setDone((value) => value + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setMerging(null)
    }
  }

  return (
    <div className="lab-dedupe">
      <div className={`lab-run-row${loading ? ' is-busy' : ''}`}>
        <span className="lab-run-hint">
          {done > 0
            ? `${t('已合并')} ${done} ${t('组卡片。')}`
            : t('只扫描同一章里的知识点 / 论点卡片；跨章相近内容不会被合并。合并后保留左边这张。')}
        </span>
        <Button type="button" className="ghost-button small" onClick={() => void load()} disabled={loading}>
          {loading ? t('扫描中…') : t('重新扫描')}
        </Button>
        {loading ? (
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => {
              // 丢弃 promise 会把 IPC reject 变成 unhandled rejection，用户侧毫无提示。
              void bridge.cancelLab().catch((err: unknown) => {
                setError(`${t('取消扫描失败')}：${err instanceof Error ? err.message : String(err)}`)
              })
            }}
          >
            {t('取消')}
          </Button>
        ) : null}
      </div>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {loading && pairs.length === 0 ? <p className="lab-empty">{t('正在扫描相似卡片…')}</p> : null}
      {!loading && pairs.length === 0 ? <p className="lab-empty">{t('没有发现同一章内足够相似的知识点卡片。')}</p> : null}
      <div className="lab-dedupe-list">
        {pairs.map((pair) => (
          <article key={pairKey(pair)} className="lab-dedupe-card">
            <div className="lab-dedupe-score">{t('综合相似度')} {Math.round(pair.score * 100)}{t('% · 请对照正文确认')}</div>
            <div className="lab-dedupe-pair">
              <div>
                <span>{t('保留')}</span>
                <strong>{pair.keepTitle}</strong>
                <em>
                  {pair.keepBookTitle}
                  {pair.keepChapterTitle ? ` · ${pair.keepChapterTitle}` : ''}
                </em>
                <p className="lab-dedupe-preview">{pair.keepPreview}</p>
              </div>
              <span className="lab-dedupe-arrow">+</span>
              <div>
                <span>{t('并入')}</span>
                <strong>{pair.mergeTitle}</strong>
                <em>
                  {pair.mergeBookTitle}
                  {pair.mergeChapterTitle ? ` · ${pair.mergeChapterTitle}` : ''}
                </em>
                <p className="lab-dedupe-preview">{pair.mergePreview}</p>
              </div>
            </div>
            <Button
              type="button"
              className="primary-button small"
              onClick={() => void merge(pair)}
              disabled={merging !== null || loading}
            >
              {merging === pairKey(pair) ? t('合并中…') : t('合并为一条')}
            </Button>
          </article>
        ))}
      </div>
    </div>
  )
}
