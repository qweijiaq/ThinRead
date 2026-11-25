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

  useEffect(() => {
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void bridge.getLabArtifact('lab-merge').then((artifact) => {
      if (cancelled) return
      if (artifact) {
        try {
          const parsed = JSON.parse(artifact.content) as {
            groups?: LabMergeGroup[]
            names?: unknown
            done?: number | null
          }
          if (Array.isArray(parsed.groups)) {
            setGroups(parsed.groups)
            setNames(migrateNames(parsed.names, parsed.groups))
          }
          if (parsed.done != null) setDone(parsed.done)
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

  useEffect(() => {
    if (!hydrated) return
    void bridge
      .saveLabArtifact({
        tool: 'lab-merge',
        scope: 'latest',
        title: t('概念合并'),
        content: JSON.stringify({ groups, names, done }),
      })
      .catch(() => undefined)
  }, [hydrated, groups, names, done])

  async function load(): Promise<void> {
    setLoading(true)
    setError(null)
    try {
      const result = await bridge.suggestConceptMerges()
      if (!aliveRef.current) return
      setGroups(result)
      setNames(Object.fromEntries(result.map((group) => [groupKey(group), group.canonical])))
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

  async function merge(key: string): Promise<void> {
    // 全局串行：并发合并会基于同一份 groups 快照分别删除，导致删错分组。
    if (merging !== null || loading) return
    const group = groups.find((item) => groupKey(item) === key)
    const canonical = (names[key] ?? group?.canonical ?? '').trim()
    if (!group || !canonical) return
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
      <div className="lab-run-row">
        <span className="lab-run-hint">
          {done != null ? `${t('已更新')} ${done} ${t('条笔记的标签。')}` : t('AI 只给建议，合并前可以改标准名。')}
        </span>
        <button type="button" className="ghost-button small" onClick={() => void load()} disabled={loading || merging !== null}>
          {loading ? t('分析中…') : t('重新分析')}
        </button>
        {loading ? (
          <button type="button" className="ghost-button small" onClick={() => void bridge.cancelLab()}>
            {t('取消')}
          </button>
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
                  <input
                    value={names[key] ?? group.canonical}
                    onChange={(event) => setNames((current) => ({ ...current, [key]: event.target.value }))}
                  />
                </label>
                <button
                  type="button"
                  className="primary-button small"
                  onClick={() => void merge(key)}
                  disabled={merging !== null || loading}
                >
                  {merging === key ? t('合并中…') : t('合并')}
                </button>
              </div>
            </article>
          )
        })}
      </div>
    </div>
  )
}
