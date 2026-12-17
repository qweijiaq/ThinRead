import crypto from 'node:crypto'

import {
  PUBLISH_PLATFORMS,
  type ContentSeries,
  type Publication,
  type PublicationDraft,
  type PublicationPatch,
  type PublishPlatform,
} from '../shared/types.js'
import { getDb } from './db.js'
import { withTransaction } from './database.js'

/**
 * 发表追踪（台账级）的读写。
 *
 * 台账指向内容库里的「一份内容」，即 `lab_artifact_versions` 的行（UI 与 IPC 都叫它 content）：
 * 外键 `content_id` 带 `ON DELETE CASCADE`（见 `db.ts` 的 user_version=12 迁移），
 * 所以「彻底删除内容」和「删书间接删内容」都会把台账一起收走，不留孤儿行。
 */

/** 与 `shared/ipc-schemas.ts` 的 `publicationCreateArgs` 同一套业务上限（IPC 之外直接调用也要有护栏）。 */
const MAX_PUBLISH_URL = 2_048
const MAX_PUBLISH_PLATFORM_CUSTOM = 80
const MAX_PUBLISH_NOTE = 500
const MAX_SERIES_NO = 100_000

const PUBLICATION_COLUMNS =
  'id, content_id, platform, platform_custom, url, published_at, note, created_at, updated_at'

interface PublicationRow {
  id: string
  content_id: string
  platform: string
  platform_custom: string | null
  url: string | null
  published_at: string
  note: string | null
  created_at: string
  updated_at: string
}

interface ContentSeriesRow {
  id: string
  series_no: number | null
  series_date: string | null
}

/** 判断发布平台。 */
function isPublishPlatform(value: unknown): value is PublishPlatform {
  return typeof value === 'string' && (PUBLISH_PLATFORMS as readonly string[]).includes(value)
}

/**
 * 日期归一化成 `YYYY-MM-DD`。
 *
 * 渲染层的 `<input type="date">` 给的就是日历日；带时间的 ISO 串（旧数据、导入、同步合并）
 * 按**本地**日历日取，否则同一台机器上会出现「台账显示 3 号、逾期判定按 2 号」这种差一天的错位。
 */
function normalizePublishDate(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field}不能为空。`)
  const text = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const parsed = new Date(`${text}T00:00:00`)
    if (Number.isNaN(parsed.getTime())) throw new Error(`${field}格式不正确。`)
    return text
  }
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) throw new Error(`${field}格式不正确。`)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** 链接只放行 http/https：`javascript:`、`file:` 这类值一旦进 `title`/`href` 就是 XSS 载体。 */
function normalizePublishUrl(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error('链接格式不正确。')
  const url = value.trim()
  if (!url) return null
  if (url.length > MAX_PUBLISH_URL) throw new Error('链接过长。')
  if (!/^https?:\/\/\S+$/i.test(url)) throw new Error('只支持 http / https 链接。')
  return url
}

/** 规范化可选的文本。 */
function normalizeOptionalText(value: unknown, field: string, max: number): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error(`${field}格式不正确。`)
  const text = value.trim()
  if (!text) return null
  if (text.length > max) throw new Error(`${field}过长。`)
  return text
}

/** 「其他」平台必须带自填名，否则台账里只剩一个说不出在哪发过的「其他」。 */
function normalizePlatformPair(
  platform: unknown,
  platformCustom: unknown,
): { platform: PublishPlatform; platformCustom: string | null } {
  if (!isPublishPlatform(platform)) throw new Error('发表平台不在支持的列表里。')
  const custom = normalizeOptionalText(platformCustom, '平台名', MAX_PUBLISH_PLATFORM_CUSTOM)
  if (platform === 'other' && !custom) throw new Error('选「其他」时要填平台名。')
  return { platform, platformCustom: platform === 'other' ? custom : null }
}

/** 将数据库行转换为发表记录对象。 */
function mapPublication(row: PublicationRow): Publication {
  const custom = typeof row.platform_custom === 'string' && row.platform_custom ? row.platform_custom : null
  // 判定结果直接落进三元表达式：把 `isPublishPlatform(row.platform)` 存成变量再用，
  // 类型谓词不会顺着别名收窄（`row.platform` 是可变属性），这里就会是 `string` 赋给联合类型。
  const platform: PublishPlatform = isPublishPlatform(row.platform) ? row.platform : 'other'
  return {
    id: row.id,
    contentId: row.content_id,
    // 历史/合并进来的未知平台不抛错：按「其他」显示、原值留作自填名，用户仍能看到当初登记的是什么。
    platform,
    platformCustom: platform === 'other' ? (custom ?? String(row.platform ?? '')) : custom,
    url: typeof row.url === 'string' && row.url ? row.url : null,
    publishedAt: typeof row.published_at === 'string' ? row.published_at : '',
    note: typeof row.note === 'string' && row.note ? row.note : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** 确保指定内容条目存在。 */
function requireContent(contentId: string): void {
  const row = getDb().prepare('SELECT id FROM lab_artifact_versions WHERE id = ?').get(contentId) as
    | { id: string }
    | undefined
  if (!row) throw new Error('这份内容已经不存在，无法记录发表。')
}

/** 读取发表。 */
function readPublication(id: string, action: string): Publication {
  const row = getDb()
    .prepare(`SELECT ${PUBLICATION_COLUMNS} FROM publications WHERE id = ?`)
    .get(id) as unknown as PublicationRow | undefined
  if (!row) throw new Error(`${action}失败：这条发表记录已不存在。`)
  return mapPublication(row)
}

/**
 * 台账一次最多取多少条。
 *
 * 徽标只数得清前几条，取全表会在长期使用后把无界的行数搬过 IPC 边界；超出部分仍然算进
 * 「发表总次数」的 LIMIT 之内（`listPublications` 的 ORDER BY 让最近一条永远在前），
 * 所以 UI 的计数与列表口径始终来自同一份有界结果，不会出现「徽标说 3 条、列出来 2 条」。
 */
const MAX_LEDGER_ROWS = 500

/** 某份内容的发表记录（按发表日期倒序）；不传 contentId 时返回全库台账。 */
export function listPublications(contentId?: string | null): Publication[] {
  if (contentId) {
    const rows = getDb()
      .prepare(
        `SELECT ${PUBLICATION_COLUMNS} FROM publications
         WHERE content_id = ?
         ORDER BY published_at DESC, created_at DESC LIMIT ?`,
      )
      .all(contentId, MAX_LEDGER_ROWS) as unknown as PublicationRow[]
    return rows.map(mapPublication)
  }
  const rows = getDb()
    .prepare(
      `SELECT ${PUBLICATION_COLUMNS} FROM publications
       ORDER BY published_at DESC, created_at DESC LIMIT ?`,
    )
    .all(MAX_LEDGER_ROWS) as unknown as PublicationRow[]
  return rows.map(mapPublication)
}

/**
 * 一本书的全部发表记录：join 内容库取归属，口径与 `db-content.ts` 的 `contentSelect()`
 * 一致（`book_id` 缺失时退回章节所属的书），否则早期只写了 chapter_id 的内容会凭空消失。
 *
 * 列名带表别名前缀写全（`PUBLICATION_COLUMNS_P`）：靠运行时拼接 `p.` 前缀，漏一个就是
 * ambiguous column，而 `lab_artifact_versions` 里同名的 id / created_at / updated_at 正好最容易撞。
 */
const PUBLICATION_COLUMNS_P =
  'p.id, p.content_id, p.platform, p.platform_custom, p.url, p.published_at, p.note, p.created_at, p.updated_at'

/** 列出指定书籍的全部发表记录。 */
export function listPublicationsForBook(bookId: string): Publication[] {
  if (!bookId) return []
  const rows = getDb()
    .prepare(
      `SELECT ${PUBLICATION_COLUMNS_P}
       FROM publications p
       JOIN lab_artifact_versions a ON a.id = p.content_id
       LEFT JOIN chapters c ON c.id = a.chapter_id
       WHERE COALESCE(a.book_id, c.book_id) = ?
       ORDER BY p.published_at DESC, p.created_at DESC LIMIT ?`,
    )
    .all(bookId, MAX_LEDGER_ROWS) as unknown as PublicationRow[]
  return rows.map(mapPublication)
}

/** 创建发表。 */
export function createPublication(input: PublicationDraft): Publication {
  const contentId = typeof input.contentId === 'string' ? input.contentId : ''
  if (!contentId) throw new Error('缺少要记录发表的内容。')
  requireContent(contentId)
  const { platform, platformCustom } = normalizePlatformPair(input.platform, input.platformCustom)
  const url = normalizePublishUrl(input.url)
  const publishedAt = normalizePublishDate(input.publishedAt, '发表日期')
  const note = normalizeOptionalText(input.note, '备注', MAX_PUBLISH_NOTE)
  const now = new Date().toISOString()
  const id = crypto.randomUUID()
  const conn = getDb()
  // INSERT + 回读同一个写事务：并发把内容删掉时（外键级联会顺带走掉刚写的行）整体回滚，
  // 而不是留下一条「写成功但读不到」的记录。
  return withTransaction(() => {
    conn
      .prepare(
        `INSERT INTO publications (${PUBLICATION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, contentId, platform, platformCustom, url, publishedAt, note, now, now)
    return readPublication(id, '记录发表')
  })
}

/** 更新发表。 */
export function updatePublication(id: string, patch: PublicationPatch): Publication {
  const current = getDb()
    .prepare(`SELECT ${PUBLICATION_COLUMNS} FROM publications WHERE id = ?`)
    .get(id) as unknown as PublicationRow | undefined
  if (!current) throw new Error('找不到这条发表记录。')
  // 平台与自填名成对处理：只改名字不改平台时，非「其他」的记录不该留下一个永远用不上的自填名。
  const effectivePlatform = patch.platform !== undefined ? patch.platform : current.platform
  const platformPair = normalizePlatformPair(
    effectivePlatform,
    patch.platformCustom !== undefined ? patch.platformCustom : current.platform_custom,
  )
  const url = patch.url !== undefined ? normalizePublishUrl(patch.url) : current.url
  const publishedAt =
    patch.publishedAt !== undefined ? normalizePublishDate(patch.publishedAt, '发表日期') : current.published_at
  const note =
    patch.note !== undefined ? normalizeOptionalText(patch.note, '备注', MAX_PUBLISH_NOTE) : current.note
  getDb()
    .prepare('UPDATE publications SET platform = ?, platform_custom = ?, url = ?, published_at = ?, note = ?, updated_at = ? WHERE id = ?')
    .run(
      platformPair.platform,
      platformPair.platformCustom,
      url,
      publishedAt,
      note,
      new Date().toISOString(),
      id,
    )
  return readPublication(id, '更新发表记录')
}

/** 发表记录是事实登记，删除即硬删（不进回收站）：UI 的确认文案必须写明不可撤销。 */
export function deletePublication(id: string): void {
  const result = getDb().prepare('DELETE FROM publications WHERE id = ?').run(id)
  if (Number(result.changes) === 0) throw new Error('找不到这条发表记录。')
}

/** 连载设定总表：只返回设过序号或目标日期的内容，内容库徽标与逾期判定按 contentId 取用。 */
export function listContentSeries(): ContentSeries[] {
  const rows = getDb()
    .prepare(
      `SELECT id, series_no, series_date FROM lab_artifact_versions
       WHERE series_no IS NOT NULL OR (series_date IS NOT NULL AND series_date != '')
       ORDER BY series_no ASC, series_date ASC LIMIT ?`,
    )
    .all(MAX_LEDGER_ROWS) as unknown as ContentSeriesRow[]
  return rows.map((row) => {
    // 列是 INTEGER 但 SQLite 动态类型允许旧行存进文本/0：非正整数的脏值一律当「没设序号」，
    // 否则徽标会渲染出「连载 0」「连载 NaN」。
    const value = Number(row.series_no)
    return {
      contentId: row.id,
      seriesNo: row.series_no !== null && Number.isInteger(value) && value > 0 ? value : null,
      seriesDate: typeof row.series_date === 'string' && row.series_date ? row.series_date : null,
    }
  })
}

/** 设置（或清空）一份内容的连载序号与目标日期；两者全空等价于取消连载。 */
export function setContentSeries(
  contentId: string,
  seriesNo: number | null,
  seriesDate: string | null,
): ContentSeries {
  requireContent(contentId)
  // 序号：null = 取消连载；非 null 必须是 1..MAX_SERIES_NO 的整数。
  // 不clamp 而是抛错：静默改写用户填的序号（3.5 → 3、-7 → 1）会让台账和用户的记录本对不上。
  let nextNo: number | null = null
  if (seriesNo !== null && seriesNo !== undefined) {
    if (!Number.isInteger(seriesNo) || seriesNo < 1 || seriesNo > MAX_SERIES_NO) {
      throw new Error('连载序号要是不小于 1 的整数。')
    }
    nextNo = seriesNo
  }
  const nextDate =
    seriesDate === null || seriesDate === undefined ? null : normalizePublishDate(seriesDate, '连载目标日期')
  getDb()
    .prepare('UPDATE lab_artifact_versions SET series_no = ?, series_date = ?, updated_at = ? WHERE id = ?')
    .run(nextNo, nextDate, new Date().toISOString(), contentId)
  return { contentId, seriesNo: nextNo, seriesDate: nextDate }
}
