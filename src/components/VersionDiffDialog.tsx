import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { useMemo, useState, type JSX } from 'react'

import type { ContentItem } from '../../shared/types.js'
import { contentToMarkdown } from '../lib/content-view.js'
import { t, useLocale } from '../lib/i18n.js'
import { diffStats, diffText } from '../lib/text-diff.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { Select } from './Select.js'

interface VersionDiffDialogProps {
  current: ContentItem
  versions: ContentItem[]
  onClose(): void
}

/** 格式化版本时间。 */
function formatVersionTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 16).replace('T', ' ')
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** 渲染版本差异对话框组件。 */
export function VersionDiffDialog({ current, versions, onClose }: VersionDiffDialogProps): JSX.Element {
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onClose, 'button')
  const others = useMemo(() => versions.filter((item) => item.id !== current.id), [versions, current.id])
  /**
   * 只记录「用户显式选了哪个版本」（`null` = 没选过）。旧写法用 `others[0]?.id` 当 state 初值，
   * 等于把 props 拷贝进 state：挂载后 `versions` 再变（父组件有 refreshTick 定时刷新，
   * 删除/新增版本都会让 `diffVersions` 更新）既不会同步、也不会提示，`find(...) ?? others[0]`
   * 还会静默把选择重置回第一条，而 `Select value={other.id}` 展示的又不是 state 本身。
   * 现在展示值永远等于 `other.id`，失效的选择（版本被删）才回落到第一条。
   */
  const [otherId, setOtherId] = useState<string | null>(null)
  const other = others.find((item) => item.id === (otherId ?? '')) ?? others[0] ?? null
  /**
   * 依赖收到「内容字段」而不是对象引用（#200）：父组件 `ContentView` 的 `selected` 是
   * `items.find(...)` 派生的，列表每次刷新都产新对象引用，即使正文一字未改也会重跑
   * `contentToMarkdown` + O(n×m) 的 LCS（`diffText` 允许到 4M 单元格），对话框打开期间
   * 会被后台刷新周期性冻结。`contentToMarkdown` 只读 `kind`/`content`（并调用 `t()`，所以
   * 语言也进依赖），先 memo 成字符串，再拿字符串当 diff 的依赖。
   */
  const locale = useLocale()
  const currentMarkdown = useMemo(
    () => contentToMarkdown(current),
    [current.kind, current.content, locale],
  )
  const otherMarkdown = useMemo(
    () => (other ? contentToMarkdown(other) : ''),
    [other?.kind, other?.content, locale],
  )
  const hasOther = other !== null
  const lines = useMemo(
    () => (hasOther ? diffText(otherMarkdown, currentMarkdown) : []),
    [hasOther, otherMarkdown, currentMarkdown],
  )
  const stats = useMemo(() => diffStats(lines), [lines])

  return (
    <div
      className="modal-backdrop"
      // 只在「左键 + 落点就是遮罩本身」时关闭（#77）：原来对右键/中键同样触发（浏览器右键也会
      // 派发 mousedown），用户想在遮罩上右键复制差异文本会被直接关掉；从正文拖选、
      // 鼠标按下落在遮罩上时同样会误关。
      onMouseDown={(event) => {
        if (event.button === 0 && event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="modal version-diff-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('版本对比')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>{t('版本对比')}</h2>
            <p className="modal-subtitle">{current.title}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        {other ? (
          <>
            <div className="version-diff-controls">
              <label>
                <span>{t('对比版本')}</span>
                <Select
                  value={other.id}
                  onChange={setOtherId}
                  ariaLabel={t('对比版本')}
                  options={others.map((item) => ({
                    value: item.id,
                    label: `${formatVersionTime(item.updatedAt)} · ${item.title}`,
                  }))}
                />
              </label>
              <span className="version-diff-stats">
                <strong className="is-add">+{stats.added}</strong>
                <strong className="is-remove">−{stats.removed}</strong>
                <span>{stats.unchanged} {t('行未变')}</span>
              </span>
            </div>
            <p className="version-diff-hint">
              {t('左侧是旧版本，右侧是当前版本；红色为删除，绿色为新增。')}
            </p>
            <div className="version-diff-body" role="region" aria-label={t('差异内容')}>
              {lines.map((line, index) => (
                <div key={index} className={`diff-line is-${line.kind}`}>
                  <span className="diff-sign">{line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}</span>
                  <span>{line.text || ' '}</span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="version-diff-empty">{t('没有其他版本可以对比。')}</p>
        )}

        <div className="modal-footer">
          <span className="modal-meta">{t('只比较文本内容，不修改任何版本。')}</span>
          <Button type="button" className="ghost-button" onClick={onClose}>
            {t('关闭')}
          </Button>
        </div>
      </div>
    </div>
  )
}
