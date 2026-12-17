import { Button, Field, TextArea } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX, type MouseEvent as ReactMouseEvent } from 'react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import type { PdfAnnotation, PdfAnnotationColor } from '../../shared/types.js'
import { t } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { reportRendererError } from '../lib/report-error.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'

interface PdfOriginalViewProps {
  bookId: string
  chapterId: string | null
  title: string
  initialPage: number
  onClose(): void
}

const MIN_ZOOM = 0.4
const MAX_ZOOM = 3

/** 限制页面。 */
function clampPage(value: number, total: number): number {
  return Math.min(Math.max(1, Math.round(value) || 1), Math.max(1, total))
}

/** 将数值限制在 0 到 1 之间。 */
function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

interface DraftRect {
  x: number
  y: number
  width: number
  height: number
}

const COLOR_ORDER: PdfAnnotationColor[] = ['yellow', 'green', 'blue']

/** 「已存为笔记。」这类成功提示的自动消失时间。 */
const NOTICE_HIDE_MS = 4000

/** 用 PDF.js 显示原始版式；文字重排和 AI 功能仍走原来的章节视图。 */
export function PdfOriginalView({ bookId, chapterId, title, initialPage, onClose }: PdfOriginalViewProps): JSX.Element {
  // 遮罩误关统一走 useOverlayClose：只认主按钮、按下与松开都在遮罩自身的点击（#7 收尾）。
  const overlayClose = useOverlayClose(onClose)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const dragRef = useRef<{ startX: number; startY: number } | null>(null)
  // 标注写入的异步回调要跟「此刻展示的是哪一页」比对，不能读闭包里的 page（#122）。
  const pageRef = useRef(Math.max(1, initialPage))
  // 列表请求的序号：只有最新一次的结果才允许写回，避免乱序覆盖（#122）。
  const annotationListSeqRef = useRef(0)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(Math.max(1, initialPage))
  // 页码输入框的原始字符串：清空/删到一半时不能立刻跳页（#123）。
  const [pageInput, setPageInput] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const [loading, setLoading] = useState(true)
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [annotating, setAnnotating] = useState(false)
  const [annotations, setAnnotations] = useState<PdfAnnotation[]>([])
  const [draft, setDraft] = useState<DraftRect | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [color, setColor] = useState<PdfAnnotationColor>('yellow')
  const [savingNote, setSavingNote] = useState(false)
  /** 「存为笔记」的在途标记：它创建的是新笔记，连点会真的建出多条重复笔记。 */
  const [savingAsNote, setSavingAsNote] = useState(false)
  const [showList, setShowList] = useState(false)
  const [allAnnotations, setAllAnnotations] = useState<PdfAnnotation[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  /**
   * Esc 的层级与阅读器一致：先取消选中的标注，再关闭查看器。
   * useDialogFocus 在捕获阶段处理 Esc 并阻止冒泡，因此必须在它的 onClose 回调里判断，
   * 不能指望下面 onKeyDown 的冒泡分支。
   */
  const dialogRef = useDialogFocus<HTMLDivElement>(true, () => {
    if (selectedId) {
      setSelectedId(null)
      return
    }
    onClose()
  }, 'button')

  useEffect(() => {
    let cancelled = false
    let opened: PDFDocumentProxy | null = null
    void (async () => {
      try {
        const [bytes, position] = await Promise.all([
          bridge.readBookFile(bookId),
          chapterId ? bridge.getReadingPosition(chapterId).catch(() => null) : Promise.resolve(null),
        ])
        const pdfjs = await import('pdfjs-dist')
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
        opened = await pdfjs.getDocument({
          data: bytes,
          useSystemFonts: true,
        }).promise
        if (cancelled) {
          void opened.destroy()
          return
        }
        docRef.current = opened
        setDoc(opened)
        setPage(clampPage(position?.page ?? initialPage, opened.numPages))
        setLoading(false)
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err))
          setLoading(false)
        }
      }
    })()
    return () => {
      cancelled = true
      docRef.current = null
      void opened?.destroy()
    }
  }, [bookId, chapterId, initialPage])

  useEffect(() => {
    pageRef.current = page
  }, [page])

  // 页码真的变了就把输入框草稿丢掉，显示回当前页（#123）。
  useEffect(() => {
    setPageInput(null)
  }, [page])

  useEffect(() => {
    if (!doc || !chapterId) return
    // 阅读页码保存失败不影响当前阅读，但不能静默丢掉（#14）。
    void bridge.saveReadingPage(chapterId, bookId, page).catch((err: unknown) => {
      reportRendererError('pdf-save-reading-page', err)
    })
  }, [bookId, chapterId, doc, page])

  useEffect(() => {
    let cancelled = false
    const seq = ++annotationListSeqRef.current
    // 手绘草稿属于某一页，翻页就丢弃；选中标注不能在这里清，否则从标注列表跨页点进来会立刻被清掉。
    setDraft(null)
    void bridge
      .listPdfAnnotations(bookId, page)
      .then((rows) => {
        // 只认最新一次请求：晚到的旧响应不能把新标注覆盖掉（#122）。
        if (cancelled || seq !== annotationListSeqRef.current) return
        setAnnotations(rows)
      })
      .catch(() => {
        if (cancelled || seq !== annotationListSeqRef.current) return
        setAnnotations([])
      })
    return () => {
      cancelled = true
    }
  }, [bookId, page])

  useEffect(() => {
    refreshAll()
  }, [bookId])

  useEffect(() => {
    const element = wrapRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0
      if (next > 0) setWidth(next)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!doc || width <= 0) return
    let cancelled = false
    let task: RenderTask | null = null
    setRendering(true)
    void (async () => {
      try {
        const pdfPage = await doc.getPage(page)
        if (cancelled) return
        const base = pdfPage.getViewport({ scale: 1 })
        const fit = Math.max(0.1, (width - 36) / base.width)
        const viewport = pdfPage.getViewport({ scale: fit * zoom })
        const canvas = canvasRef.current
        if (!canvas) return
        const ratio = Math.min(window.devicePixelRatio || 1, 2)
        canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
        canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        const context = canvas.getContext('2d')
        if (!context) return
        context.setTransform(ratio, 0, 0, ratio, 0, 0)
        task = pdfPage.render({ canvasContext: context, viewport, canvas })
        await task.promise
      } catch (err) {
        if (!cancelled && !(err instanceof Error && err.name === 'RenderingCancelledException')) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!cancelled) setRendering(false)
      }
    })()
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [doc, page, zoom, width])

  const total = doc?.numPages ?? 0
  // 选中的标注可能不在当前页（从标注列表跨页点进来、或翻页时正在写备注），回退到全书列表，
  // 否则编辑面板会被立刻收起、未保存的备注静默丢失。
  const selected =
    annotations.find((item) => item.id === selectedId) ??
    allAnnotations.find((item) => item.id === selectedId) ??
    null

  /** 将鼠标事件坐标转换为归一化页面位置。 */
  function pointOf(event: ReactMouseEvent): { x: number; y: number } | null {
    const stage = stageRef.current
    if (!stage) return null
    const rect = stage.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    }
  }

  /** 跳转到指定 PDF 页码并更新页码输入。 */
  function goToPage(next: number): void {
    setPageInput(null)
    setPage(clampPage(next, total))
  }

  /**
   * 页码输入框只在 blur / Enter 时提交：原来 `onChange` 就 `clampPage(Number(...))`，
   * 空串和「想输 12 却先删空」都会被折成第 1 页，还会顺手把错误页码写进阅读进度（#123）。
   */
  function commitPageInput(): void {
    if (pageInput === null) return
    setPageInput(null)
    const raw = pageInput.trim()
    if (!raw) return
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return
    setPage(clampPage(parsed, total))
  }

  /** 刷新全部。 */
  function refreshAll(): void {
    void bridge
      .listPdfAnnotationsForBook(bookId)
      .then(setAllAnnotations)
      .catch(() => setAllAnnotations([]))
  }

  /** 处理指针按下事件。 */
  function onPointerDown(event: ReactMouseEvent): void {
    if (!annotating || event.button !== 0) return
    const point = pointOf(event)
    if (!point) return
    dragRef.current = { startX: point.x, startY: point.y }
    setDraft({ x: point.x, y: point.y, width: 0, height: 0 })
    event.preventDefault()
  }

  /** 处理指针移动事件。 */
  function onPointerMove(event: ReactMouseEvent): void {
    const start = dragRef.current
    if (!start) return
    // 左键必须仍按着。用户在标注层内按下、把鼠标移到工具栏/窗口外再松开时本层收不到 mouseup，
    // dragRef 会一直残留：之后单纯移动鼠标就会继续画框，下一次 mouseup 还会误存一条标注（#121）。
    if (event.buttons !== 1) {
      dragRef.current = null
      setDraft(null)
      return
    }
    const point = pointOf(event)
    if (!point) return
    setDraft({
      x: Math.min(start.startX, point.x),
      y: Math.min(start.startY, point.y),
      width: Math.abs(point.x - start.startX),
      height: Math.abs(point.y - start.startY),
    })
  }

  /** 处理指针抬起事件。 */
  function onPointerUp(): void {
    const start = dragRef.current
    const rect = draft
    dragRef.current = null
    if (!start || !rect) {
      setDraft(null)
      return
    }
    if (rect.width < 0.005 || rect.height < 0.005) {
      setDraft(null)
      return
    }
    const savingPage = page
    void bridge
      .savePdfAnnotation({ bookId, page, ...rect, color })
      .then((saved) => {
        refreshAll()
        // 请求 in-flight 期间用户可能已经翻页：这条标注属于 savingPage，不能追加到新页的列表里
        // （会渲染在新页的错位位置上，随后又被新页的 list 响应整块覆盖，表现为「闪现后消失」）（#122）。
        if (pageRef.current !== savingPage) {
          setSelectedId(null)
          setNoteDraft('')
          return
        }
        setAnnotations((current) =>
          current.some((item) => item.id === saved.id) ? current : [...current, saved],
        )
        setSelectedId(saved.id)
        setNoteDraft(saved.note)
        setDraft(null)
      })
      .catch((err) => setError(messageOf(err)))
  }

  // 关掉标注模式时丢掉残留的拖拽起点与草稿框：工具栏按钮原本只 `setDraft(null)`（#121）。
  useEffect(() => {
    if (annotating) return
    dragRef.current = null
    setDraft(null)
  }, [annotating])

  // 「已存为笔记。」只描述刚刚那次点击：换一条标注、或过几秒之后它就不再适用，
  // 一直挂在编辑器里会让人以为新标注也已经存过了。错误走 `error` 通道，不受这里影响。
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), NOTICE_HIDE_MS)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    setNotice(null)
  }, [selectedId])

  /** 选择批注。 */
  function selectAnnotation(item: PdfAnnotation): void {
    setSelectedId(item.id)
    setNoteDraft(item.note)
    setColor(item.color)
  }

  /** 保存笔记。 */
  function saveNote(): void {
    if (!selected) return
    setSavingNote(true)
    void bridge
      .updatePdfAnnotation(selected.id, { note: noteDraft, color })
      .then((updated) => {
        setAnnotations((current) => current.map((item) => (item.id === updated.id ? updated : item)))
        refreshAll()
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setSavingNote(false))
  }

  /** 保存作为笔记。 */
  function saveAsNote(): void {
    // 每次调用都会 `createNote` 建一条新笔记：没有在途标记时连点两下会存出两条重复笔记。
    if (!selected || savingAsNote) return
    const text = noteDraft.trim()
    setSavingAsNote(true)
    setNotice(null)
    void bridge
      .createNote({
        bookId,
        chapterId: chapterId ?? null,
        kind: 'highlight',
        title: `${t('PDF 标注')} · ${t('第')} ${selected.page} ${t('页')}`,
        content: text || t('PDF 标注'),
        quote: text || null,
        tags: ['PDF'],
      })
      .then(() => {
        setNotice(t('已存为笔记。'))
        setError(null)
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setSavingAsNote(false))
  }

  /** 移除批注。 */
  function removeAnnotation(): void {
    if (!selected) return
    void bridge
      .deletePdfAnnotation(selected.id)
      .then(() => {
        setAnnotations((current) => current.filter((item) => item.id !== selected.id))
        refreshAll()
        setSelectedId(null)
        setNoteDraft('')
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
  }

  return (
    <div className="pdf-viewer-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="pdf-viewer"
        role="dialog"
        aria-modal="true"
        aria-label={t('PDF 原版阅读')}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          // 备注框 / 页码框里的按键是编辑行为，不能触发翻页与缩放。
          const target = event.target as HTMLElement | null
          const tag = target?.tagName
          if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return
          if (event.key === 'ArrowLeft' && page > 1) {
            event.preventDefault()
            setPage((current) => Math.max(1, current - 1))
          } else if (event.key === 'ArrowRight' && page < total) {
            event.preventDefault()
            setPage((current) => Math.min(total, current + 1))
          } else if (event.key === '+' || event.key === '=') {
            event.preventDefault()
            setZoom((current) => Math.min(MAX_ZOOM, current + 0.1))
          } else if (event.key === '-') {
            event.preventDefault()
            setZoom((current) => Math.max(MIN_ZOOM, current - 0.1))
          } else if (event.key === 'Escape') {
            if (selectedId) {
              event.preventDefault()
              setSelectedId(null)
            }
          }
        }}
      >
        <div className="pdf-toolbar">
          <div className="pdf-toolbar-title">
            <strong>{t('原版 PDF')}</strong>
            <span>{title}</span>
          </div>
          <div className="pdf-toolbar-controls">
            <Button type="button" onClick={() => goToPage(page - 1)} disabled={page <= 1}>
              {t('上一页')}
            </Button>
            <label>
              <span className="sr-only">{t('页码')}</span>
              <Field
                type="number"
                min={1}
                max={total || 1}
                value={pageInput ?? String(page)}
                onChange={(event) => setPageInput(event.target.value)}
                onBlur={commitPageInput}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitPageInput()
                  } else if (event.key === 'Escape') {
                    // 放弃这次输入，回到当前页。
                    setPageInput(null)
                  }
                }}
              />
            </label>
            <span className="pdf-page-total">/ {total || '—'}</span>
            <Button type="button" onClick={() => goToPage(page + 1)} disabled={page >= total}>
              {t('下一页')}
            </Button>
            <span className="pdf-toolbar-divider" />
            <Button type="button" onClick={() => setZoom((current) => Math.max(MIN_ZOOM, current - 0.1))} aria-label={t('缩小')}>
              −
            </Button>
            <span className="pdf-zoom">{Math.round(zoom * 100)}%</span>
            <Button type="button" onClick={() => setZoom((current) => Math.min(MAX_ZOOM, current + 0.1))} aria-label={t('放大')}>
              ＋
            </Button>
            <Button type="button" className="ghost-button small" onClick={() => setZoom(1)}>
              {t('适应宽度')}
            </Button>
            <span className="pdf-toolbar-divider" />
            <Button
              type="button"
              className={`ghost-button small${annotating ? ' is-active' : ''}`}
              aria-pressed={annotating}
              onClick={() => {
                setAnnotating((current) => !current)
                setSelectedId(null)
                setDraft(null)
              }}
            >
              {t('标注')}{annotations.length > 0 ? ` · ${annotations.length}` : ''}
            </Button>
            <Button
              type="button"
              className={`ghost-button small${showList ? ' is-active' : ''}`}
              aria-pressed={showList}
              onClick={() => {
                setShowList((current) => !current)
                refreshAll()
              }}
            >
              {t('标注列表')}{allAnnotations.length > 0 ? ` · ${allAnnotations.length}` : ''}
            </Button>
            <Button type="button" className="ghost-button small" onClick={onClose}>
              {t('关闭')}
            </Button>
          </div>
        </div>
        {showList ? (
          <aside className="pdf-annotation-list" aria-label={t('标注列表')}>
            <div className="pdf-annotation-list-head">
              <strong>{t('标注列表')}</strong>
              <Button type="button" className="icon-button" onClick={() => setShowList(false)} aria-label={t('关闭')}>
                <CloseIcon />
              </Button>
            </div>
            {allAnnotations.length === 0 ? (
              <>
                <p className="muted">{t('还没有标注。')}</p>
                <p className="field-hint">{t('点上方「标注」进入框选模式，拖出方框就能留下一条标注。')}</p>
              </>
            ) : (
              <ul>
                {allAnnotations.map((item) => (
                  <li key={item.id}>
                    <Button
                      type="button"
                      className={`pdf-annotation-list-item is-${item.color}`}
                      onClick={() => {
                        setPage(item.page)
                        setSelectedId(item.id)
                        setNoteDraft(item.note)
                        setColor(item.color)
                        setShowList(false)
                      }}
                    >
                      <span className="pdf-annotation-list-page">
                        {t('第')} {item.page} {t('页')}
                      </span>
                      <span className="pdf-annotation-list-note">{item.note || t('无备注')}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        ) : null}
        <div className="pdf-canvas-wrap" ref={wrapRef}>
          {loading ? <p className="pdf-status">{t('正在打开 PDF…')}</p> : null}
          {error ? <p className="inline-error" role="alert">{error}</p> : null}
          <div className="pdf-page-stage" ref={stageRef}>
            <canvas ref={canvasRef} className="pdf-canvas" aria-label={t('PDF 第 {page} 页').replace('{page}', String(page))} />
            <div
              className={`pdf-annotation-layer${annotating ? ' is-annotating' : ''}`}
              onMouseDown={onPointerDown}
              onMouseMove={onPointerMove}
              onMouseUp={onPointerUp}
              onMouseLeave={() => {
                if (dragRef.current) onPointerUp()
              }}
            >
              {annotations.map((item) => (
                <Button
                  key={item.id}
                  type="button"
                  className={`pdf-annotation is-${item.color}${selectedId === item.id ? ' is-selected' : ''}`}
                  style={{
                    left: `${item.x * 100}%`,
                    top: `${item.y * 100}%`,
                    width: `${item.width * 100}%`,
                    height: `${item.height * 100}%`,
                  }}
                  aria-label={item.note ? `${t('标注')}：${item.note}` : t('PDF 标注')}
                  onClick={(event) => {
                    event.stopPropagation()
                    selectAnnotation(item)
                  }}
                />
              ))}
              {draft ? (
                <div
                  className={`pdf-annotation is-${color} is-draft`}
                  style={{
                    left: `${draft.x * 100}%`,
                    top: `${draft.y * 100}%`,
                    width: `${draft.width * 100}%`,
                    height: `${draft.height * 100}%`,
                  }}
                />
              ) : null}
            </div>
          </div>
          {rendering && !loading ? <span className="pdf-rendering">{t('正在渲染…')}</span> : null}
        </div>

        {selected ? (
          <div className="pdf-annotation-editor" role="group" aria-label={t('PDF 标注')}>
            <div className="pdf-annotation-editor-head">
              <strong>
                {t('第')} {selected.page} {t('页')} · {t('标注')}
              </strong>
              <div className="pdf-annotation-colors" role="group" aria-label={t('标注颜色')}>
                {COLOR_ORDER.map((value) => (
                  <Button
                    key={value}
                    type="button"
                    className={`pdf-annotation-color is-${value}${color === value ? ' is-active' : ''}`}
                    aria-label={value === 'yellow' ? t('黄色') : value === 'green' ? t('绿色') : t('蓝色')}
                    aria-pressed={color === value}
                    onClick={() => setColor(value)}
                  />
                ))}
              </div>
            </div>
            <TextArea
              value={noteDraft}
              onChange={(event) => setNoteDraft(event.target.value)}
              placeholder={t('给这块标注写一句备注…')}
              rows={3}
            />
            {notice ? <p className="field-hint" role="status">{notice}</p> : null}
            <div className="pdf-annotation-editor-actions">
              <Button type="button" className="ghost-button small danger" onClick={removeAnnotation}>
                {t('删除标注')}
              </Button>
              <span />
              <Button type="button" className="ghost-button small" onClick={saveAsNote} disabled={savingAsNote}>
                {savingAsNote ? t('保存中…') : t('存为笔记')}
              </Button>
              <Button type="button" className="ghost-button small" onClick={() => setSelectedId(null)}>
                {t('取消')}
              </Button>
              <Button type="button" className="primary-button small" onClick={saveNote} disabled={savingNote}>
                {savingNote ? t('保存中…') : t('保存')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
