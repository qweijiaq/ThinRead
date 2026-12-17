import { Button } from './Controls.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import type { CompressedIllustration, IllustrationCandidate } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { formatBytes } from './settingsFormat.js'
import { t, useLocale } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { Checkbox } from './Checkbox.js'
import { CloseIcon } from './Icon.js'

interface ImagePickerDialogProps {
  open: boolean
  /** 候选清单（父组件经 `app:book-illustrations` 取回）。 */
  candidates: IllustrationCandidate[]
  loading: boolean
  /** 上次确认过的选择与顺序（打开时作为初始状态）。 */
  initialSelected: IllustrationCandidate[]
  /** 内联预算（字节），仅用于列表里的超预算红色提示；阻止导出在父组件完成。 */
  budgetBytes: number
  /** 父组件已缓存的「id → 压缩结果」，避免重开弹窗重复压缩。 */
  compressedCache: Record<string, CompressedIllustration>
  /** 确认：回传按当前调序排列的选中项与其压缩数据（导出直接复用，免二次压缩）。 */
  onConfirm(selected: IllustrationCandidate[], compressed: CompressedIllustration[]): void
  onClose(): void
}

/**
 * 「导出前选插图」弹窗（v0.3）。
 *
 * 每行：缩略图、所在章节、原始大小；勾选后异步调 `app:compress-images` 拿压缩后大小，
 * 底部实时显示已选累计（压缩后估算）与预算占用。上下按钮调整的是整张列表的顺序，
 * 选中项在分享页「插图」节里的出现顺序就是这个相对顺序（所见即所得）。
 * 默认全不选；无候选（书里没有内联图）时给出空态说明而不是空表。
 */
export function ImagePickerDialog({
  open,
  candidates,
  loading,
  initialSelected,
  budgetBytes,
  compressedCache,
  onConfirm,
  onClose,
}: ImagePickerDialogProps): JSX.Element | null {
  useLocale()
  const [order, setOrder] = useState<IllustrationCandidate[]>(candidates)
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialSelected.map((item) => item.id)))
  const [sizes, setSizes] = useState<Record<string, number>>({})
  const [pending, setPending] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)
  /** 压缩结果（父缓存 + 本轮新压的）：确认时随选中项一并交回。 */
  const compressedRef = useRef<Map<string, CompressedIllustration>>(new Map())

  // 每次打开重置为最新候选/上次选择；`candidates` 变化（异步加载完成）时同步刷新列表，
  // 但用户已做的调序不清空（加载完成后才有完整列表，此时 order 之前是空的）。
  const prevOpenRef = useRef(false)
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setOrder(candidates)
      setSelected(new Set(initialSelected.map((item) => item.id)))
      compressedRef.current = new Map(Object.entries(compressedCache))
      const seeded: Record<string, number> = {}
      for (const [id, item] of compressedRef.current) seeded[id] = item.compressedBytes
      setSizes(seeded)
      setPending(new Set())
      setError(null)
    }
    prevOpenRef.current = open
  }, [open, candidates, initialSelected, compressedCache])
  useEffect(() => {
    if (open && order.length === 0 && candidates.length > 0) setOrder(candidates)
  }, [open, order.length, candidates])

  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose, 'button')
  const overlayClose = useOverlayClose(onClose)
  if (!open) return null

  const selectedList = order.filter((item) => selected.has(item.id))
  const total = selectedList.reduce((sum, item) => sum + (sizes[item.id] ?? 0), 0)
  const pendingCount = selectedList.filter((item) => sizes[item.id] === undefined).length
  const overBudget = total > budgetBytes

  /** 切换状态。 */
  function toggle(item: IllustrationCandidate, checked: boolean): void {
    setError(null)
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(item.id)
      else next.delete(item.id)
      return next
    })
    if (!checked || sizes[item.id] !== undefined || pending.has(item.id)) return
    // 勾选即压缩：只为「估算压缩后大小」，产出的 data URL 缓存下来供导出复用。
    setPending((current) => new Set(current).add(item.id))
    void bridge
      .compressImages([item.id])
      .then((results) => {
        const result = results[0]
        if (!result) {
          setError(t('这张图片压缩失败，请取消勾选或重新选图。'))
          return
        }
        compressedRef.current.set(result.id, result)
        setSizes((current) => ({ ...current, [result.id]: result.compressedBytes }))
      })
      .catch((err: unknown) => setError(messageOf(err)))
      .finally(() =>
        setPending((current) => {
          const next = new Set(current)
          next.delete(item.id)
          return next
        }),
      )
  }

  /** 调整选中图片的排序位置。 */
  function move(index: number, delta: number): void {
    setOrder((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      const [item] = next.splice(index, 1)
      if (item) next.splice(target, 0, item)
      return next
    })
  }

  /** 等待压缩结果后确认选中的图片。 */
  function confirm(): void {
    const fresh = selectedList
      .map((item) => compressedRef.current.get(item.id))
      .filter((item): item is CompressedIllustration => Boolean(item))
    onConfirm(selectedList, fresh)
  }
  return (
    <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="image-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('选择插图')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="import-head">
          <div>
            <h2>{t('选择插图')}</h2>
            <p>{t('勾选要内联到分享页末尾「插图」节的图片，顺序即页面顺序。')}</p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>
        {loading ? (
          <div className="image-picker-empty" role="status">
            {t('正在扫描书中的图片…')}
          </div>
        ) : order.length === 0 ? (
          <div className="image-picker-empty">{t('这本书里没有可插入的配图（正文未包含图片）。')}</div>
        ) : (
          <ul className="image-picker-list">
            {order.map((item, index) => {
              const checked = selected.has(item.id)
              const size = sizes[item.id]
              return (
                <li key={item.id} className={`image-picker-row${checked ? ' is-selected' : ''}`}>
                  <Checkbox
                    checked={checked}
                    onChange={(next) => toggle(item, next)}
                    ariaLabel={`${t('选择插图')}：${item.chapterTitle}`}
                  />
                  <span className="image-picker-thumb">
                    {item.thumbDataUrl ? <img src={item.thumbDataUrl} alt="" loading="lazy" /> : <span className="image-picker-thumb-empty" aria-hidden="true" />}
                  </span>
                  <span className="image-picker-meta">
                    <span className="image-picker-chapter" data-tip={item.chapterTitle}>
                      {item.chapterTitle}
                    </span>
                    <span className="image-picker-caption">{item.caption || item.alt || ''}</span>
                  </span>
                  <span className="image-picker-sizes">
                    <span data-tip={t('原始大小')}>{formatBytes(item.originalBytes)}</span>
                    <span className={checked && size !== undefined && overBudget ? 'is-over' : ''} data-tip={t('压缩后估算')}>
                      {size !== undefined ? `→ ${formatBytes(size)}` : pending.has(item.id) ? t('估算中…') : '→ —'}
                    </span>
                  </span>
                  <span className="image-picker-order">
                    <Button
                      type="button"
                      className="icon-button small"
                      onClick={() => move(index, -1)}
                      disabled={index === 0}
                      aria-label={t('上移')}
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      className="icon-button small"
                      onClick={() => move(index, 1)}
                      disabled={index === order.length - 1}
                      aria-label={t('下移')}
                    >
                      ↓
                    </Button>
                  </span>
                </li>
              )
            })}
          </ul>
        )}
        {error ? (
          <div className="inline-error" role="alert">
            {error}
          </div>
        ) : null}
        <div className="image-picker-foot">
          <span className="image-picker-total" role="status" aria-live="polite">
            {t('已选 {count} 张').replace('{count}', String(selectedList.length))}
            {' · '}
            {pendingCount > 0
              ? `${formatBytes(total)} + ${t('估算中…')}`
              : formatBytes(total)}
            {' / '}
            <span className={overBudget ? 'is-over' : ''}>{formatBytes(budgetBytes)}</span>
          </span>
          {overBudget ? (
            <span className="image-picker-over" role="alert">
              {t('超出预算：导出会被阻止，请减少图片或调高预算。')}
            </span>
          ) : null}
          <span className="image-picker-actions">
            <Button type="button" className="ghost-button" onClick={onClose}>
              {t('取消')}
            </Button>
            <Button type="button" className="primary-button" onClick={confirm}>
              {t('确认')}
            </Button>
          </span>
        </div>
      </div>
    </div>
  )
}
