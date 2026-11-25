import { memo, useEffect, useMemo, useState, type JSX } from 'react'

import { t, useLocale } from '../lib/i18n.js'
import { diffStats, diffText, type DiffLine } from '../lib/text-diff.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'

interface TextDiffDialogProps {
  title: string
  before: string
  after: string
  applyLabel?: string
  onApply?(): void
  onClose(): void
}

/**
 * 连续未变行达到这个长度就折成一行占位。
 *
 * 差异正文来自整篇成稿/章节（BookCompose 的 `compareDiff` 是「模型 A vs 模型 B」的长文对比），
 * 几千到几万行时会一次性创建同等数量的 DOM 节点；而读者真正要找的是增删处，
 * 中间大段「行未变」只会把差异挤到看不见的地方（#199）。
 */
const COLLAPSE_SAME_RUN = 8

type DiffBlock =
  | { type: 'line'; key: string; line: DiffLine }
  | { type: 'gap'; key: string; start: number; count: number; expanded: boolean }

function buildBlocks(lines: DiffLine[], expanded: ReadonlySet<number>): DiffBlock[] {
  const blocks: DiffBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    if (line.kind !== 'same') {
      blocks.push({ type: 'line', key: `l-${index}`, line })
      index += 1
      continue
    }
    let end = index
    while (end < lines.length && lines[end]!.kind === 'same') end += 1
    const count = end - index
    const isExpanded = expanded.has(index)
    if (count >= COLLAPSE_SAME_RUN) {
      blocks.push({ type: 'gap', key: `g-${index}`, start: index, count, expanded: isExpanded })
    }
    if (count < COLLAPSE_SAME_RUN || isExpanded) {
      for (let cursor = index; cursor < end; cursor += 1) {
        blocks.push({ type: 'line', key: `l-${cursor}`, line: lines[cursor]! })
      }
    }
    index = end
  }
  return blocks
}

/**
 * 用 `memo` 包住：宿主（Reader / BookCompose）的 state 很多，每次重渲染都会重建整份差异 DOM。
 *
 * 同时补 `useLocale()`：`t()` 自己不会触发重渲染，未订阅语言的组件被 memo 之后，
 * 切语言时文案会停在旧语言（本文件的 `t('行未变')` 等）。
 */
export const TextDiffDialog = memo(function TextDiffDialog({
  title,
  before,
  after,
  applyLabel,
  onApply,
  onClose,
}: TextDiffDialogProps): JSX.Element {
  useLocale()
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose, 'button')
  const lines = useMemo(() => diffText(before, after), [before, after])
  const stats = useMemo(() => diffStats(lines), [lines])
  const [expandedGaps, setExpandedGaps] = useState<ReadonlySet<number>>(() => new Set())
  // 差异换了（切换模型 / 重新生成），上一份的展开位置没有意义，全部收回折叠态。
  useEffect(() => {
    setExpandedGaps((current) => (current.size === 0 ? current : new Set()))
  }, [lines])
  const blocks = useMemo(() => buildBlocks(lines, expandedGaps), [lines, expandedGaps])

  function toggleGap(start: number): void {
    setExpandedGaps((current) => {
      const next = new Set(current)
      if (next.has(start)) next.delete(start)
      else next.add(start)
      return next
    })
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        className="modal version-diff-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            <p className="modal-subtitle">{t('只比较文本内容，不修改任何版本。')}</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            ×
          </button>
        </div>

        <div className="version-diff-controls">
          <span className="version-diff-stats">
            <strong className="is-add">+{stats.added}</strong>
            <strong className="is-remove">−{stats.removed}</strong>
            <span>{stats.unchanged} {t('行未变')}</span>
          </span>
        </div>
        <p className="version-diff-hint">
          {t('左侧是改写前，右侧是改写后；红色为删除，绿色为新增。')}
        </p>
        <div className="version-diff-body" role="region" aria-label={t('差异内容')}>
          {blocks.map((block) => {
            if (block.type === 'gap') {
              return (
                <div key={block.key} className="diff-line is-collapsed">
                  <button
                    type="button"
                    className="text-button small"
                    onClick={() => toggleGap(block.start)}
                    aria-expanded={block.expanded}
                  >
                    {block.count} {t('行未变')} · {block.expanded ? t('收起') : t('展开')}
                  </button>
                </div>
              )
            }
            const line = block.line
            return (
              <div key={block.key} className={`diff-line is-${line.kind}`}>
                <span className="diff-sign">{line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}</span>
                <span>{line.text || ' '}</span>
              </div>
            )
          })}
        </div>

        <div className="modal-footer">
          <span className="modal-meta">{t('确认后只替换选中的片段。')}</span>
          <div className="modal-footer-actions">
            <button type="button" className="ghost-button" onClick={onClose}>
              {t('取消')}
            </button>
            {onApply ? (
              <button type="button" className="primary-button" onClick={onApply}>
                {applyLabel ?? t('应用改写')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
})
