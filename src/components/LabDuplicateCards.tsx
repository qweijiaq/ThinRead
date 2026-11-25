import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'
import type { LabDuplicatePair } from '../../shared/types.js'

const TOOL = 'lab-dedupe'

function pairKey(pair: LabDuplicatePair): string {
  return `${pair.keepId}:${pair.mergeId}`
}

export function LabDuplicateCards(): JSX.Element {
  const [pairs, setPairs] = useState<LabDuplicatePair[]>([])
  const [loading, setLoading] = useState(true)
  const [merging, setMerging] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<number>(0)
  const [hydrated, setHydrated] = useState(false)
  const savedSnapshotRef = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void bridge.getLabArtifact(TOOL).then((artifact) => {
      if (cancelled) return
      if (artifact) {
        try {
          const parsed = JSON.parse(artifact.content) as { pairs?: LabDuplicatePair[]; done?: number }
          if (Array.isArray(parsed.pairs)) {
            // 旧结果可能包含跨章配对；没有章节信息的旧记录也一并丢弃。
            setPairs(
              parsed.pairs.filter(
                (pair) => Boolean(pair.keepChapterId) && pair.keepChapterId === pair.mergeChapterId,
              ),
            )
          }
          if (typeof parsed.done === 'number') setDone(parsed.done)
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

  async function load(): Promise<void> {
    setLoading(true)
    setError(null)
    try {
      setPairs(await bridge.findDuplicateNotes())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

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
      <div className="lab-run-row">
        <span className="lab-run-hint">
          {done > 0
            ? `${t('已合并')} ${done} ${t('组卡片。')}`
            : t('只扫描同一章里的知识点 / 论点卡片；跨章相近内容不会被合并。合并后保留左边这张。')}
        </span>
        <button type="button" className="ghost-button small" onClick={() => void load()} disabled={loading}>
          {loading ? t('扫描中…') : t('重新扫描')}
        </button>
        {loading ? (
          <button type="button" className="ghost-button small" onClick={() => void bridge.cancelLab()}>
            {t('取消')}
          </button>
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
            <button
              type="button"
              className="primary-button small"
              onClick={() => void merge(pair)}
              disabled={merging !== null || loading}
            >
              {merging === pairKey(pair) ? t('合并中…') : t('合并为一条')}
            </button>
          </article>
        ))}
      </div>
    </div>
  )
}
