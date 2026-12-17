import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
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

/** 构建块。 */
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
  /**
   * 「没有差异」（#76）：`before === after`（模型返回未变化的文本、重复点对比）时
   * `added`/`removed` 都是 0，但「应用改写」按钮原来照样可点，调用方会照常执行一次无意义的
   * 写回（例如 `bridge.applyCodeFix`）；两边都是空串时正文区还会整片空白、没有任何提示。
   */
  const noChange = stats.added === 0 && stats.removed === 0
  const [expandedGaps, setExpandedGaps] = useState<ReadonlySet<number>>(() => new Set())
  // 差异换了（切换模型 / 重新生成），上一份的展开位置没有意义，全部收回折叠态。
  useEffect(() => {
    setExpandedGaps((current) => (current.size === 0 ? current : new Set()))
  }, [lines])
  const blocks = useMemo(() => buildBlocks(lines, expandedGaps), [lines, expandedGaps])

  /** 切换间隔。 */
  function toggleGap(start: number): void {
    setExpandedGaps((current) => {
      const next = new Set(current)
      if (next.has(start)) next.delete(start)
      else next.add(start)
      return next
    })
  }

  // 遮罩关闭只认「左键 + 落点就是遮罩本身」（#77 同类缺陷）：原来对右键/中键同样触发，
  // 用户想在遮罩上右键复制差异文本会直接关掉对话框，从正文拖选时按下落在遮罩上也会误关。
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.button === 0 && event.target === event.currentTarget) onClose()
      }}
    >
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
            {/* 传了 `onApply` 就有「应用改写」按钮，副标题不能再写「不修改任何版本」——
                那是在同一个弹窗里自相矛盾，用户会以为点下去只是关窗。 */}
            <p className="modal-subtitle">
              {onApply ? t('应用后只替换选中的片段，原版本仍保留。') : t('只比较文本内容，不修改任何版本。')}
            </p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className="version-diff-controls">
          <span className="version-diff-stats">
            <strong className="is-add">+{stats.added}</strong>
            <strong className="is-remove">−{stats.removed}</strong>
            <span>{stats.unchanged} {t('行未变')}</span>
          </span>
        </div>
        <p className="version-diff-hint">
          {/* 这里是单列 unified diff（`.diff-line` + 增删前缀），不是左右分栏：
              原文案会让用户去找不存在的「左右两栏」。未变化的行会被折叠成「展开」按钮。 */}
          {t('红色为删除、绿色为新增，两段改写按行交织显示；未变化的行可以展开查看。')}
        </p>
        <div className="version-diff-body" role="region" aria-label={t('差异内容')}>
          {blocks.length === 0 ? <p className="version-diff-empty">{t('没有可显示的差异。')}</p> : null}
          {blocks.map((block) => {
            if (block.type === 'gap') {
              return (
                <div key={block.key} className="diff-line is-collapsed">
                  <Button
                    type="button"
                    className="text-button small"
                    onClick={() => toggleGap(block.start)}
                    aria-expanded={block.expanded}
                  >
                    {block.count} {t('行未变')} · {block.expanded ? t('收起') : t('展开')}
                  </Button>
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
          <span className="modal-meta">
            {noChange ? t('内容没有变化，无需应用改写。') : t('确认后只替换选中的片段。')}
          </span>
          <div className="modal-footer-actions">
            <Button type="button" className="ghost-button" onClick={onClose}>
              {t('取消')}
            </Button>
            {onApply ? (
              <Button type="button" className="primary-button" onClick={onApply} disabled={noChange}>
                {applyLabel ?? t('应用改写')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
})
