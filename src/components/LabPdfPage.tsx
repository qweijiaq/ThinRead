import { Button, Field } from './Controls.js'
import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { messageOf } from '../lib/errors.js'
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { BookSummary, LabReport } from '../../shared/types.js'
import { Markdown } from './Markdown.js'
import { Select } from './Select.js'

/**
 * 「用户取消」与「真失败」要分开：点「取消」后 `analyzePdfPage` 会以 abort/cancel 异常 reject，
 * 把它当普通错误用 `role="alert"` 展示原文，用户看到的是「失败了」而不是「已取消」。
 * 与 BookCompose / ReadingSummaryDialog 同一套判据（主进程用文案表示取消，boundary 外）。
 */
function isCancellation(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return true
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase()
  return message.includes('取消') || message.includes('cancel') || message.includes('abort')
}

/** 按页缓存的作用域；读写必须用同一个构造，否则「保存了但读不到」。 */
function pageScope(bookId: string, page: number): string {
  return `pdf:${bookId}:${page}`
}

/**
 * 页码校验的唯一出处（`analyze()` 与读缓存的 effect 共用）。
 *
 * `Number.isFinite` 挡不住小数：`Number('2.5')` 能通过，主进程 `analyzePdfPage` 却会
 * `Math.floor` 成第 3 页去渲染，而缓存 scope / 存档里的 `page` 仍是 2.5——同一份结果
 * 落在「2.5 页」这个谁都查不到的键上。这里要求正整数。
 * 上界无法在渲染层校验：`BookSummary` 不带页数，超出范围的页码由主进程的 PDF 渲染
 * （读不出文字 → 报错）兜底。
 */
function parsePageNumber(value: string): number | null {
  const page = Number(value.trim())
  return Number.isInteger(page) && page >= 1 ? page : null
}

/**
 * 页码输入 → 读按页缓存的去抖间隔。
 *
 * 原来 effect 直接依赖原始字符串 `page`，输入「120」会依次查询 `pdf:book:1`、
 * `pdf:book:12`、`pdf:book:120`：三次 IPC、三份日志，中间态若没有缓存还会把 `result`
 * 置空一次（内容闪一下再回来）。页码是逐字符输入的，等用户停手再查即可；换书是一次
 * 离散操作，仍然立刻查（下面 `bookChanged` 的分支）。
 */
const PAGE_LOOKUP_DEBOUNCE_MS = 300

interface LabPdfPageProps {
  books: BookSummary[]
}

export function LabPdfPage({ books }: LabPdfPageProps): JSX.Element {
  // `filter` 每次渲染都给新数组：它既是下面 effect 的依赖，也被 effect 闭包捕获。
  // memo 之后引用只随 `books` 变，下面用 `pdfIdsKey` 做「PDF 集合是否真的变了」的判据。
  const pdfs = useMemo(
    () => books.filter((book) => book.format === 'pdf' || book.format === 'pdf-ocr'),
    [books],
  )
  /** PDF 集合的内容键：数量相同但换了一本时也要重跑「恢复上次选择」，只比 length 会漏。 */
  const pdfIdsKey = useMemo(() => pdfs.map((book) => book.id).join('|'), [pdfs])
  const [bookId, setBookId] = useState(pdfs[0]?.id ?? '')
  const [page, setPage] = useState('1')
  const [result, setResult] = useState<LabReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 非阻断提示（归档失败、已取消）：不能当 error 展示，但也不能静默。 */
  const [notice, setNotice] = useState<string | null>(null)
  /** 当前选择的最新值：`analyze()` await 期间用户可能改了书/页，返回后要据此丢弃过期结果。 */
  const currentRef = useRef({ bookId, page })
  currentRef.current = { bookId, page }
  /**
   * 解析后的页码既是「读缓存」effect 的依赖，也是「要不要去抖」的判据：
   * 依赖原始字符串 `page` 时，输入框里每敲一个字符都会查一次（`1`→`12`→`120` 三次 IPC）。
   */
  const pageNumber = useMemo(() => parsePageNumber(page), [page])
  /** 上一次读缓存用的书：换书立刻查、改页码等去抖。 */
  const lastBookIdRef = useRef('')

  useEffect(() => {
    let cancelled = false
    void bridge.getLabArtifact('lab-pdf-page').then((artifact) => {
      if (cancelled || !artifact) {
        return
      }
      try {
        const parsed = JSON.parse(artifact.content) as { bookId?: unknown; page?: unknown }
        // 只回填「上次看的是哪本书、哪一页」，**不再**直接回填 `result`：
        // 这里（tool 的 latest 记录）与下面按 `pdf:book:page` 读缓存的 effect 曾各自无条件
        // 写 `result`，mount 时谁后完成谁赢——scope 里没有记录就会 `setResult(null)` 把刚
        // 恢复出来的结果抹掉，反之亦然。现在 result 只有一个数据源：按页缓存。
        if (typeof parsed.bookId === 'string' && pdfs.some((book) => book.id === parsed.bookId)) setBookId(parsed.bookId)
        // 旧存档里可能存着小数页码（主进程会 floor 成另一页），同样交给 `parsePageNumber` 过滤。
        const restoredPage = typeof parsed.page === 'number' ? parsePageNumber(String(parsed.page)) : null
        if (restoredPage !== null) setPage(String(restoredPage))
      } catch {
        // 忽略旧格式。
      }
    }).catch((err: unknown) => {
      if (!cancelled) setError(`${t('加载上次的 PDF 分析失败')}：${err instanceof Error ? err.message : String(err)}`)
    })
    return () => {
      cancelled = true
    }
  }, [pdfIdsKey])

  useEffect(() => {
    if (!pdfs.some((book) => book.id === bookId)) setBookId(pdfs[0]?.id ?? '')
  }, [pdfs, bookId])

  useEffect(() => {
    if (!bookId || pageNumber === null) return
    // 换书是离散的一次动作，立刻查；页码是逐字符输入的，等用户停手再查。
    const bookChanged = lastBookIdRef.current !== bookId
    lastBookIdRef.current = bookId
    let cancelled = false
    const timer = window.setTimeout(
      () => {
        const wanted = pageScope(bookId, pageNumber)
        // 换书/换页后先把上一条错误收掉：否则某次「加载这一页失败」会以 `role="alert"` 常驻，
        // 之后正常切页也一直显示这条陈旧错误（屏幕阅读器还会反复播报）。
        setError(null)
        void bridge
          .getLabArtifact('lab-pdf-page', wanted)
          .then((artifact) => {
            if (cancelled) return
            if (!artifact) {
              setResult(null)
              return
            }
            // 主进程 `getLabArtifact(tool, scope)` 在该 scope 没有记录时会**回退到该工具最新的
            // 任意 scope 记录**（旧数据兼容）。不核对归属的话，没缓存的页会显示别的书/别的页的
            // 结果。以 scope 或 payload 里的 {bookId, page} 为准，不匹配就当没有缓存。
            let belongs = artifact.scope === wanted
            try {
              const parsed = JSON.parse(artifact.content) as { bookId?: unknown; page?: unknown; result?: unknown }
              if (!belongs && parsed.bookId === bookId && parsed.page === pageNumber) belongs = true
              if (!belongs) {
                setResult(null)
                return
              }
              const restored = parsed.result as LabReport | undefined
              setResult(
                restored && typeof restored === 'object' && typeof restored.markdown === 'string'
                  ? restored
                  : { title: artifact.title, markdown: artifact.content },
              )
            } catch {
              setResult(belongs ? { title: artifact.title, markdown: artifact.content } : null)
            }
          })
          .catch((err: unknown) => {
            if (!cancelled) setError(`${t('加载这一页的分析失败')}：${err instanceof Error ? err.message : String(err)}`)
          })
      },
      bookChanged ? 0 : PAGE_LOOKUP_DEBOUNCE_MS,
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [bookId, pageNumber])

  async function analyze(): Promise<void> {
    const pageNumber = parsePageNumber(page)
    if (!bookId || pageNumber === null || busy) return
    const requestedBookId = bookId
    const requestedPage = pageNumber
    setBusy(true)
    setError(null)
    setNotice(null)
    setResult(null)
    try {
      const next = await bridge.analyzePdfPage(requestedBookId, requestedPage)
      // 识别期间「选择 PDF」「页码」两个控件仍可改（busy 只禁了按钮）。返回时若选择已经变了，
      // 就把结果写到它真正所属的按页 scope，但不覆盖当前界面的 result——否则界面顶部是
      // 新书/新页、正文却是旧那一页的内容。
      const stillCurrent =
        currentRef.current.bookId === requestedBookId && currentRef.current.page === String(requestedPage)
      if (stillCurrent) setResult(next)
      const scope = pageScope(requestedBookId, requestedPage)
      try {
        await bridge.saveLabArtifact({
          tool: 'lab-pdf-page',
          scope,
          title: next.title,
          content: JSON.stringify({ bookId: requestedBookId, page: requestedPage, result: next }),
        })
      } catch (saveErr) {
        // 归档失败原本是空 catch：结果看起来已经出来了，下次进这页却连缓存都没有，凭空消失。
        setNotice(`${t('分析结果已显示，但未能保存：')}${messageOf(saveErr)}`)
      }
      if (!stillCurrent) setNotice(t('识别完成的是原先选择的那一页；当前页未更新，请重新识别。'))
    } catch (err) {
      // 取消要走中性提示，不能把 abort 文案当错误甩给用户。
      if (isCancellation(err)) {
        setNotice(t('已取消识别。'))
        return
      }
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  if (pdfs.length === 0) {
    return <p className="lab-empty">{t('书库里还没有 PDF。导入一本扫描版或带图表的 PDF 后，可以在这里按页理解。')}</p>
  }

  return (
    <div className="lab-pdf">
      <div className="lab-pdf-form">
        <label>
          {t('选择 PDF')}
          <Select
            value={bookId}
            onChange={setBookId}
            ariaLabel={t('选择 PDF')}
            options={pdfs.map((book) => ({ value: book.id, label: book.title }))}
          />
        </label>
        <label>
          {t('页码')}
          <Field value={page} onChange={(event) => setPage(event.target.value)} inputMode="numeric" />
        </label>
        <Button type="button" className="primary-button small" onClick={() => void analyze()} disabled={busy || !bookId}>
          {busy ? t('识别中…') : result ? t('重新识别') : t('理解这一页')}
        </Button>
        {busy ? (
          <Button
            type="button"
            className="ghost-button small"
            onClick={() => {
              void bridge.cancelLab().catch((err: unknown) => setNotice(`${t('取消识别失败')}：${messageOf(err)}`))
            }}
          >
            {t('取消')}
          </Button>
        ) : null}
      </div>
      <p className="lab-run-hint">{t('用 macOS Vision 在本机渲染并识别这一页；图表会按坐标轴、关键数据和趋势解释。')}</p>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {notice ? <p className="lab-run-hint" role="status">{notice}</p> : null}
      {result ? (
        <div className="lab-result">
          <div className="lab-result-head">
            <h3>{result.title}</h3>
            <Button
              type="button"
              className="text-button"
              onClick={() => {
                void bridge.copyText(result.markdown).catch((err: unknown) => setNotice(`${t('复制失败')}：${messageOf(err)}`))
              }}
            >
              {t('复制全文')}
            </Button>
          </div>
          <div className="lab-markdown">
            <Markdown text={result.markdown} />
          </div>
        </div>
      ) : null}
    </div>
  )
}
