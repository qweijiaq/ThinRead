import { PDF_ANNOTATION_COLORS, type PdfAnnotation, type PdfAnnotationColor } from '../shared/types.js'
import { getDb } from './db.js'
import { withTransaction } from './database.js'

/** 与 shared/ipc-schemas.ts 的 `pdfAnnotationSaveArgs` 保持一致的业务上限。 */
const MAX_ANNOTATION_NOTE_LENGTH = 10_000
const MAX_ANNOTATION_PAGE = 200_000
/** 小于这个比例（约 0.2% 页宽/页高）的标注渲染出来看不见、也点不中。 */
const MIN_ANNOTATION_SIZE = 0.002

/** 显式列出字段：`SELECT *` 会让返回值与表结构脱钩，改表时这里不会报编译错。 */
const ANNOTATION_COLUMNS = 'id, book_id, page, x, y, width, height, note, color, created_at, updated_at'

interface PdfAnnotationRow {
  id: string
  book_id: string
  page: number
  x: number
  y: number
  width: number
  height: number
  note: string
  color: string
  created_at: string
  updated_at: string
}

/** 判断批注颜色。 */
function isAnnotationColor(value: unknown): value is PdfAnnotationColor {
  return typeof value === 'string' && (PDF_ANNOTATION_COLORS as readonly string[]).includes(value)
}

/** 将数据库行转换为 PDF 批注对象。 */
function mapPdfAnnotation(row: PdfAnnotationRow): PdfAnnotation {
  return {
    id: row.id,
    bookId: row.book_id,
    page: Number(row.page),
    x: Number(row.x),
    y: Number(row.y),
    width: Number(row.width),
    height: Number(row.height),
    note: row.note ?? '',
    // 颜色来自数据库，可能是旧版本或同步合并写入的自定义值：直接断言会让渲染层
    // 取不到样式变量（标注直接看不见），所以按白名单收口。
    color: isAnnotationColor(row.color) ? row.color : 'yellow',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** 将数值限制在 0 到 1 之间。 */
function clamp01(value: number): number {
  return Math.min(1, Math.max(0, Number(value) || 0))
}

/**
 * 页码归一化的唯一入口：读写两侧共用，避免一边 `Math.max(1, …)` 一边裸传。
 * `Math.max(1, Math.floor(NaN))` 仍是 NaN —— 作为查询参数它会静默匹配不到任何行（用户以为标注消失了），
 * 作为写入参数则撞上 `page INTEGER NOT NULL` 抛出 SQLite 原始英文错误。
 * 这里统一成「有限正整数，否则抛可读中文错误」。
 */
function normalizeAnnotationPage(value: unknown): number {
  const page = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(page) || page < 1) throw new Error('页码无效，无法定位 PDF 标注。')
  const rounded = Math.floor(page)
  if (rounded > MAX_ANNOTATION_PAGE) throw new Error('页码超出 PDF 标注支持的范围。')
  return rounded
}

/** 读取PDF批注。 */
function readPdfAnnotation(id: string, action: string): PdfAnnotation {
  const row = getDb().prepare(`SELECT ${ANNOTATION_COLUMNS} FROM pdf_annotations WHERE id = ?`).get(id) as unknown as
    | PdfAnnotationRow
    | undefined
  // 并发删除 / 同步合并后行被回收 / 外键级联删除都会走到这里，
  // 原写法直接 map(undefined) 抛的是 `Cannot read properties of undefined`。
  if (!row) throw new Error(`${action}失败：这条标注已不存在。`)
  return mapPdfAnnotation(row)
}

/** 列出PDF批注。 */
export function listPdfAnnotations(bookId: string, page: number): PdfAnnotation[] {
  const rows = getDb()
    .prepare(`SELECT ${ANNOTATION_COLUMNS} FROM pdf_annotations WHERE book_id = ? AND page = ? ORDER BY created_at`)
    .all(bookId, normalizeAnnotationPage(page)) as unknown as PdfAnnotationRow[]
  return rows.map(mapPdfAnnotation)
}

/** 保存PDF批注。 */
export function savePdfAnnotation(input: {
  bookId: string
  page: number
  x: number
  y: number
  width: number
  height: number
  note?: string
  color?: PdfAnnotationColor
}): PdfAnnotation {
  const page = normalizeAnnotationPage(input.page)
  // 先夹尺寸，再把左上角夹进 [0, 1-尺寸]：否则 x=1.4、width=0.5 会被夹成
  // 一个起点在页面右边缘、整块落在页面外的标注（渲染出来看不见、还删不掉）。
  const width = clamp01(input.width)
  const height = clamp01(input.height)
  if (width < MIN_ANNOTATION_SIZE || height < MIN_ANNOTATION_SIZE) throw new Error('标注区域太小。')
  const x = Math.min(clamp01(input.x), 1 - width)
  const y = Math.min(clamp01(input.y), 1 - height)
  const now = new Date().toISOString()
  const id = crypto.randomUUID()
  const conn = getDb()
  // INSERT + 回读放在同一个写事务里，与其它 db-*.ts 一致：中途被并发删除时能整体回滚，
  // 而不是留下一条写进去了却读不出来的记录。
  return withTransaction(() => {
    conn
      .prepare(
        `INSERT INTO pdf_annotations (${ANNOTATION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.bookId,
        page,
        x,
        y,
        width,
        height,
        (input.note ?? '').slice(0, MAX_ANNOTATION_NOTE_LENGTH),
        input.color ?? 'yellow',
        now,
        now,
      )
    const row = conn.prepare(`SELECT ${ANNOTATION_COLUMNS} FROM pdf_annotations WHERE id = ?`).get(id) as unknown as
      | PdfAnnotationRow
      | undefined
    if (!row) throw new Error('保存标注失败：写入后读不到这条记录。')
    return mapPdfAnnotation(row)
  })
}

/** 更新PDF批注。 */
export function updatePdfAnnotation(
  id: string,
  patch: { note?: string; color?: PdfAnnotationColor },
): PdfAnnotation {
  const current = getDb()
    .prepare(`SELECT ${ANNOTATION_COLUMNS} FROM pdf_annotations WHERE id = ?`)
    .get(id) as unknown as PdfAnnotationRow | undefined
  if (!current) throw new Error('找不到这条标注。')
  // 回填旧值也要防御：历史库/合并进来的行 note 可能是 NULL（列是 NOT NULL，
  // 但早年可行时为空的库仍会让 NULL 写回并触发 NOT NULL constraint failed），
  // patch.note 也来自 IPC，非字符串（类型断言绕过）时直接 `.slice` 会抛
  // `patch.note.slice is not a function`。
  const nextNote =
    typeof patch.note === 'string'
      ? patch.note.slice(0, MAX_ANNOTATION_NOTE_LENGTH)
      : typeof current.note === 'string'
        ? current.note
        : ''
  getDb()
    .prepare('UPDATE pdf_annotations SET note = ?, color = ?, updated_at = ? WHERE id = ?')
    .run(nextNote, patch.color ?? current.color, new Date().toISOString(), id)
  return readPdfAnnotation(id, '更新标注')
}

/** 删除PDF批注。 */
export function deletePdfAnnotation(id: string): void {
  const result = getDb().prepare('DELETE FROM pdf_annotations WHERE id = ?').run(id)
  // 静默成功会让 UI 无从提示：ID 已被删除、传错，或书被级联删除时都要说清，
  // 与 updatePdfAnnotation 的「找不到这条标注。」保持一致。
  if (Number(result.changes) === 0) throw new Error('找不到这条标注。')
}


/** 列出指定书籍的全部 PDF 批注。 */
export function listPdfAnnotationsForBook(bookId: string): PdfAnnotation[] {
  const rows = getDb()
    .prepare(`SELECT ${ANNOTATION_COLUMNS} FROM pdf_annotations WHERE book_id = ? ORDER BY page, created_at`)
    .all(bookId) as unknown as PdfAnnotationRow[]
  return rows.map(mapPdfAnnotation)
}
