import { Button, Field } from './Controls.js'
import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { LabMergeGroup } from '../../shared/types.js'

/**
 * 分组的稳定标识：用排序后的标签集合。数组下标会在删除分组后整体前移，不能当身份用。
 */
function groupKey(group: LabMergeGroup): string {
  return group.tags.slice().sort().join('|')
}

/**
 * 旧版本的 names 是 `Record<下标, 标准名>`；这里按持久化时的 groups 顺序迁移到稳定 id，
 * 这样老用户改过的标准名不会丢。
 */
function migrateNames(raw: unknown, groups: LabMergeGroup[]): Record<string, string> {
  const next: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return next
  const entries = raw as Record<string, unknown>
  groups.forEach((group, index) => {
    const byKey = entries[groupKey(group)]
    const byIndex = entries[String(index)]
    const value = typeof byKey === 'string' ? byKey : typeof byIndex === 'string' ? byIndex : null
    if (value != null) next[groupKey(group)] = value
  })
  return next
}

/** 安全提取非字符串字段为空字符串。 */
function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 编辑态落盘前的等待时间。短到「用户感觉不到要等」，长到把连续击键合并成一次写库
 * （原来的写法每个字符一次 `saveLabArtifact` IPC）。
 */
const SAVE_DEBOUNCE_MS = 400

/**
 * 校验 `suggestConceptMerges()` 的结果。
 *
 * `groups` 是 AI provider 的输出经 IPC 透传过来的，`LabMergeGroup[]` 只是编译期断言，
 * 运行时模型完全可能返回缺字段/类型错乱的对象：`group.tags` 不是数组会让
 * `group.tags.map(...)` 抛错整块白屏，`group.tags` 里的非字符串会原样进
 * `bridge.mergeNoteTags(group.tags, ...)` 写进 SQLite。这里逐字段兜底并去重：
 * 组内重复标签、以及 key 完全相同的分组都会被丢掉（`groupKey` 是标签集合，重复组会撞 React key）。
 */
function normalizeGroups(raw: unknown): LabMergeGroup[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const groups: LabMergeGroup[] = []
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const canonical = text(row.canonical).trim()
    const rawTags = Array.isArray(row.tags) ? row.tags : []
    const tags = [...new Set(rawTags.map((tag) => text(tag).trim()).filter(Boolean))]
    if (!canonical || tags.length < 2) continue
    const group: LabMergeGroup = {
      canonical,
      tags,
      reason: text(row.reason),
      noteCount: typeof row.noteCount === 'number' && Number.isFinite(row.noteCount) ? row.noteCount : tags.length,
    }
    const key = groupKey(group)
    if (seen.has(key)) continue
    seen.add(key)
    groups.push(group)
  }
  return groups
}

/** 渲染实验台合并概念组件。 */
export function LabMergeConcepts(): JSX.Element {
  const [groups, setGroups] = useState<LabMergeGroup[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  const [merging, setMerging] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<number | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const startedRef = useRef(false)
  const aliveRef = useRef(true)
  /** 已落盘的内容；`null` 表示还没落过（首次只是回灌存档，不写回）。 */
  const savedContentRef = useRef<string | null>(null)
  /** 防抖窗口中的待写内容，卸载时兜底 flush。 */
  const pendingContentRef = useRef<string | null>(null)

  useEffect(() => {
    return () => {
      aliveRef.current = false
      // 卸载时把还在防抖窗口里的编辑补写一次：否则「敲完标准名立刻切走」的改动永远不落盘。
      // 此时组件已卸载，失败只能吞掉——保留旧实现里「写盘失败要可见」的语义是不可能的，
      // 提示已经没人渲染；用户下次进来看到的是没改过的内容，与被吞掉的错误一致。
      const pending = pendingContentRef.current
      pendingContentRef.current = null
      if (pending === null) return
      void bridge.saveLabArtifact({ tool: 'lab-merge', scope: 'latest', title: t('概念合并'), content: pending }).catch(
        () => undefined,
      )
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void bridge.getLabArtifact('lab-merge').then((artifact) => {
      if (cancelled) return
      if (artifact) {
        try {
          const parsed = JSON.parse(artifact.content) as {
            groups?: unknown
            names?: unknown
            done?: unknown
          }
          if (Array.isArray(parsed.groups)) {
            const restored = normalizeGroups(parsed.groups)
            setGroups(restored)
            setNames(migrateNames(parsed.names, restored))
          }
          if (typeof parsed.done === 'number' && Number.isFinite(parsed.done)) setDone(parsed.done)
        } catch {
          // 忽略旧格式。
        }
      }
      setHydrated(true)
    }).catch((err: unknown) => {
      if (cancelled) return
      setError(`${t('加载已保存的概念合并失败')}：${err instanceof Error ? err.message : String(err)}`)
      setHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  /**
   * 保存。
   *
   * 依赖里带着 `names` 意味着「每敲一个字符」都会走一次 `JSON.stringify` + IPC 写库；
   * 几十个近义标签组时这会和读档/其他写入抢 SQLite，输入明显掉字。改成防抖：
   * 输入停下 SAVE_DEBOUNCE_MS 才落盘一次，内容没变（比如只是重渲染）直接跳过；
   * 卸载时由上面的 cleanup 把窗口内的最后一次编辑补写掉，不会丢。
   */
  useEffect(() => {
    if (!hydrated) return
    const content = JSON.stringify({ groups, names, done })
    if (savedContentRef.current === null) {
      // 首次只是把存档回灌进 state，不写回：否则 normalizeGroups 过滤掉的内容会被立刻覆盖成「已删」。
      savedContentRef.current = content
      return
    }
    if (savedContentRef.current === content) return
    pendingContentRef.current = content
    const timer = window.setTimeout(() => {
      savedContentRef.current = content
      pendingContentRef.current = null
      void bridge
        .saveLabArtifact({ tool: 'lab-merge', scope: 'latest', title: t('概念合并'), content })
        .catch((err: unknown) => {
          // local-first 应用里写盘失败必须可见：否则界面看起来正常，重启后编辑过的标准名全丢。
          if (!aliveRef.current) return
          setError(
            `${t('保存失败，标准名改动可能不会被保留')}：${err instanceof Error ? err.message : String(err)}`,
          )
        })
    }, SAVE_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [hydrated, groups, names, done])

  /** 加载相关数据。 */
  async function load(): Promise<void> {
    setLoading(true)
    setError(null)
    try {
      const result = normalizeGroups(await bridge.suggestConceptMerges())
      if (!aliveRef.current) return
      setGroups(result)
      /**
       * 「重新分析」不能把用户改过的标准名整批冲掉：旧写法直接
       * `Object.fromEntries(result.map(... canonical))`，等于每分析一次就把所有手工改名
       * 重置回 AI 建议。这里按稳定 `groupKey` 对齐——仍然存在的分组保留用户输入，新出现的
       * 分组才用 `canonical` 初始化（已被合并掉的分组自然被丢弃）。
       */
      setNames((current) => {
        const next: Record<string, string> = {}
        for (const group of result) {
          const key = groupKey(group)
          next[key] = current[key] ?? group.canonical
        }
        return next
      })
      // 顶部「已更新 N 条」是上一次合并的结果；列表已经换成新一轮建议，继续显示会自相矛盾。
      setDone(null)
    } catch (err) {
      if (!aliveRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (aliveRef.current) setLoading(false)
    }
  }

  // 等存档回灌完成后再首次分析：否则分析结果和存档可能互相覆盖。
  useEffect(() => {
    if (!hydrated || startedRef.current) return
    startedRef.current = true
    void load()
  }, [hydrated])

  /** 合并数据。 */
  async function merge(key: string): Promise<void> {
    // 全局串行：并发合并会基于同一份 groups 快照分别删除，导致删错分组。
    if (merging !== null || loading) return
    const group = groups.find((item) => groupKey(item) === key)
    if (!group) {
      // 同一个 key 找不到分组只可能是「重新分析」把列表换掉了。
      setError(t('这个分组已不存在，请重新分析后再合并。'))
      return
    }
    const canonical = (names[key] ?? group.canonical).trim()
    if (!canonical) {
      // 清空输入框（'' 不是 nullish，不会回退到 canonical）后点「合并」原本静默 return，
      // 按钮看起来没反应；这里给出明确的行内提示。
      setError(t('标准名不能为空，请填写要合并成的标签名。'))
      return
    }
    setMerging(key)
    setError(null)
    try {
      const changed = await bridge.mergeNoteTags(group.tags, canonical)
      if (!aliveRef.current) return
      setGroups((current) => current.filter((item) => groupKey(item) !== key))
      setNames((current) => {
        const next = { ...current }
        delete next[key]
        return next
      })
      setDone(changed)
    } catch (err) {
      if (!aliveRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (aliveRef.current) setMerging(null)
    }
  }

  return (
    <div className="lab-merge">
      <div className={`lab-run-row${loading ? ' is-busy' : ''}`}>
        <span className="lab-run-hint">
          {done != null ? `${t('已更新')} ${done} ${t('条笔记的标签。')}` : t('AI 只给建议，合并前可以改标准名。')}
        </span>
        <Button type="button" className="ghost-button small" onClick={() => void load()} disabled={loading || merging !== null}>
          {loading ? t('分析中…') : t('重新分析')}
        </Button>
        {loading ? (
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => {
              void bridge.cancelLab().catch((err: unknown) => {
                if (aliveRef.current) setError(`${t('取消分析失败')}：${err instanceof Error ? err.message : String(err)}`)
              })
            }}
          >
            {t('取消')}
          </Button>
        ) : null}
      </div>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {loading && groups.length === 0 ? <p className="lab-empty">{t('正在找近义标签…')}</p> : null}
      {!loading && groups.length === 0 ? <p className="lab-empty">{t('没有发现需要合并的标签。')}</p> : null}
      <div className="lab-merge-list">
        {groups.map((group) => {
          const key = groupKey(group)
          return (
            <article key={key} className="lab-merge-card">
              <div className="lab-merge-tags">
                {group.tags.map((tag) => (
                  <span key={tag} className="tag">
                    {tag}
                  </span>
                ))}
                <span className="lab-merge-count">{group.noteCount} {t('条笔记')}</span>
              </div>
              <p>{group.reason}</p>
              <div className="lab-merge-action">
                <label>
                  {t('合并为标准名')}
                  <Field
                    value={names[key] ?? group.canonical}
                    onChange={(event) => setNames((current) => ({ ...current, [key]: event.target.value }))}
                  />
                </label>
                <Button
                  type="button"
                  className="primary-button small"
                  onClick={() => void merge(key)}
                  disabled={merging !== null || loading}
                >
                  {merging === key ? t('合并中…') : t('合并')}
                </Button>
              </div>
            </article>
          )
        })}
      </div>
    </div>
  )
}
