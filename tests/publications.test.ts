import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import {
  SCHEMA_VERSION,
  closeDatabase,
  deleteContent,
  getContent,
  getDb,
  getSchemaVersion,
  initDatabase,
  insertBook,
  getChapters,
  purgeContent,
  purgeDeletedContent,
  saveLabArtifact,
  setContentStatus,
} from '../electron/db.js'
import {
  createPublication,
  deletePublication,
  listContentSeries,
  listPublications,
  listPublicationsForBook,
  setContentSeries,
  updatePublication,
} from '../electron/db-publish.js'
import {
  contentSeriesSetArgs,
  publicationCreateArgs,
  publicationUpdateArgs,
} from '../shared/ipc-schemas.js'
import { PUBLISH_PLATFORMS, PUBLISH_PLATFORM_LABELS, type Publication } from '../shared/types.js'
import {
  calendarStamp,
  isSeriesOverdue,
  platformDistribution,
  platformLabelOf,
  platformShortOf,
  publicationBadgeView,
} from '../src/lib/publish-tracking.js'
import { hasTranslation, loadEnglish } from '../src/lib/i18n.js'

/**
 * 发表追踪（台账级）的回归测试。
 *
 * 三段口径各测各的：迁移（可重入）、主进程读写（校验 + 级联语义）、渲染层纯函数（逾期/分布/徽标）。
 * 数据库用例与 `book-trash.test.ts` 同一套模式：临时目录 + initDatabase，finally 里 closeDatabase + rm。
 */

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-publications-'))
}

function newContent(bookId?: string | null, chapterId?: string | null): string {
  const artifact = saveLabArtifact({
    tool: 'chapter-notes',
    scope: `chapter:${crypto.randomUUID()}`,
    title: '一份内容',
    content: '正文',
    kind: 'compose',
    bookId: bookId ?? null,
    chapterId: chapterId ?? null,
  })
  return artifact.id
}

function makePublication(contentId: string, patch: Partial<Publication> = {}): Publication {
  return createPublication({
    contentId,
    platform: patch.platform ?? 'wechat',
    platformCustom: patch.platformCustom ?? null,
    url: patch.url ?? null,
    publishedAt: patch.publishedAt ?? '2026-01-05',
    note: patch.note ?? null,
  })
}

// —— 迁移 ——

test('v12 migration creates the publications table and series columns', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    assert.equal(getSchemaVersion(), SCHEMA_VERSION)
    const tables = (
      getDb().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as unknown as Array<{ name: string }>
    ).map((row) => row.name)
    assert.ok(tables.includes('publications'))
    const columns = (
      getDb().prepare('PRAGMA table_info(lab_artifact_versions)').all() as unknown as Array<{ name: string }>
    ).map((row) => row.name)
    assert.ok(columns.includes('series_no'))
    assert.ok(columns.includes('series_date'))
    const pubColumns = (
      getDb().prepare('PRAGMA table_info(publications)').all() as unknown as Array<{ name: string }>
    ).map((row) => row.name)
    assert.deepEqual(
      pubColumns,
      ['id', 'content_id', 'platform', 'platform_custom', 'url', 'published_at', 'note', 'created_at', 'updated_at'],
    )
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('v12 migration is re-entrant on a database where its objects already exist', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    const contentId = newContent()
    const publication = makePublication(contentId)
    closeDatabase()
    // 把版本号拨回 11：重开时迁移 12 会对「已存在的表/列」再跑一遍，必须不抛、不清数据。
    const raw = new DatabaseSync(path.join(dir, 'reading-notes.db'))
    raw.exec('PRAGMA user_version = 11')
    raw.close()
    initDatabase(dir)
    assert.equal(getSchemaVersion(), SCHEMA_VERSION)
    assert.equal(listPublications(contentId).length, 1)
    assert.equal(listPublications(contentId)[0]!.id, publication.id)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// —— 级联与回收站语义 ——

test('trash keeps publication records; only permanent delete cascades them away', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    const contentId = newContent()
    makePublication(contentId)
    makePublication(contentId, { platform: 'zhihu', publishedAt: '2026-01-06' })

    // 进回收站 = status 标记，行还在 → 台账必须在。
    deleteContent(contentId)
    assert.equal(getContent(contentId)?.status, 'deleted')
    assert.equal(listPublications(contentId).length, 2)

    // 从回收站恢复，台账不受影响。
    setContentStatus(contentId, 'draft')
    assert.equal(listPublications(contentId).length, 2)

    // 彻底删除才触发 CASCADE。
    deleteContent(contentId)
    purgeContent(contentId)
    assert.equal(getContent(contentId), null)
    assert.equal(listPublications(contentId).length, 0)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('purging the whole trash cascades every publication row', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    const first = newContent()
    const second = newContent()
    makePublication(first)
    makePublication(second)
    deleteContent(first)
    deleteContent(second)
    assert.equal(purgeDeletedContent(), 2)
    assert.equal(listPublications().length, 0)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('publications for a book resolve through the chapter when the row lacks book_id', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    const book = insertBook(
      { title: '连载测试', author: '作者', format: 'text', filePath: path.join(dir, 'source.txt') },
      [{ title: '第一章', text: '正文。', html: '<p>正文。</p>' }],
    )
    const chapterId = getChapters(book.id)[0]!.id
    // 早期内容只写了 chapter_id：for-book 的 join 必须按章节所属的书把它捞回来，否则徽标凭空消失。
    const contentId = newContent(null, chapterId)
    makePublication(contentId)
    const rows = listPublicationsForBook(book.id)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.contentId, contentId)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// —— 主进程校验 ——

test('createPublication normalizes dates, trims text and rejects bad input', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    const contentId = newContent()
    // 带时间的 ISO 串按本地日历日归一；两端空白被裁掉。
    const created = createPublication({
      contentId,
      platform: 'wechat',
      url: '  https://example.com/a  ',
      publishedAt: '2026-01-05T10:00:00',
      note: ' 首发 ',
    })
    assert.equal(created.publishedAt, '2026-01-05')
    assert.equal(created.url, 'https://example.com/a')
    assert.equal(created.note, '首发')
    assert.equal(created.platformCustom, null)

    assert.throws(() => createPublication({ contentId, platform: 'not-a-platform' as never, publishedAt: '2026-01-05' }))
    assert.throws(() => createPublication({ contentId, platform: 'other', publishedAt: '2026-01-05' }), /平台名/)
    assert.throws(() => createPublication({ contentId, platform: 'wechat', publishedAt: '' }), /发表日期不能为空/)
    assert.throws(() => createPublication({ contentId, platform: 'wechat', publishedAt: '2026-13-40' }), /格式不正确/)
    assert.throws(
      () => createPublication({ contentId, platform: 'wechat', publishedAt: '2026-01-05', url: 'javascript:alert(1)' }),
      /http/,
    )
    assert.throws(
      () => createPublication({ contentId, platform: 'wechat', publishedAt: '2026-01-05', url: `https://e.com/${'x'.repeat(2100)}` }),
      /过长/,
    )
    assert.throws(() => createPublication({ contentId: 'missing-row', platform: 'wechat', publishedAt: '2026-01-05' }), /不存在/)
    assert.equal(listPublications().length, 1)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('updatePublication patches fields independently and clears stale custom names', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    const contentId = newContent()
    const record = createPublication({
      contentId,
      platform: 'other',
      platformCustom: '个人网站',
      url: 'https://me.example/post',
      publishedAt: '2026-01-05',
      note: '第一版',
    })

    // 只改备注：其余字段原样。
    const renamed = updatePublication(record.id, { note: '第二版' })
    assert.equal(renamed.note, '第二版')
    assert.equal(renamed.platform, 'other')
    assert.equal(renamed.platformCustom, '个人网站')

    // 改离「其他」：自填名被顺手清掉，不留用不上的名字。
    const moved = updatePublication(record.id, { platform: 'zhihu' })
    assert.equal(moved.platform, 'zhihu')
    assert.equal(moved.platformCustom, null)

    // url = null 表示清空；undefined 表示不改。
    const cleared = updatePublication(record.id, { url: null, note: undefined })
    assert.equal(cleared.url, null)
    assert.equal(cleared.note, '第二版')

    assert.throws(() => updatePublication(record.id, { publishedAt: '昨天' }), /发表日期/)
    assert.throws(() => updatePublication(record.id, { platform: 'other' }), /平台名/)
    assert.throws(() => updatePublication('no-such-id', { note: 'x' }), /找不到/)
    // 失败的更新没写脏数据。
    assert.equal(listPublications(contentId)[0]!.publishedAt, '2026-01-05')
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('deletePublication is a hard delete and unknown ids throw', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    const contentId = newContent()
    const record = makePublication(contentId)
    deletePublication(record.id)
    assert.equal(listPublications(contentId).length, 0)
    assert.throws(() => deletePublication(record.id), /找不到/)
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// —— 连载设定 ——

test('setContentSeries validates values and round-trips through listContentSeries', () => {
  const dir = tempDir()
  try {
    initDatabase(dir)
    const contentId = newContent()
    assert.throws(() => setContentSeries(contentId, 0, null), /整数/)
    assert.throws(() => setContentSeries(contentId, 1.5, null), /整数/)
    assert.throws(() => setContentSeries(contentId, 100_001, null), /整数/)
    assert.throws(() => setContentSeries(contentId, null, 'bad-date'), /连载目标日期/)
    assert.throws(() => setContentSeries('missing-row', 1, null), /不存在/)

    const saved = setContentSeries(contentId, 7, '2026-03-01')
    assert.deepEqual(saved, { contentId, seriesNo: 7, seriesDate: '2026-03-01' })
    assert.deepEqual(listContentSeries(), [{ contentId, seriesNo: 7, seriesDate: '2026-03-01' }])

    // 全空 = 取消连载，总表里不再出现。
    setContentSeries(contentId, null, null)
    assert.deepEqual(listContentSeries(), [])

    // 脏行（动态类型塞进文本）当「没设序号」，徽标不会渲染出 NaN。
    setContentSeries(contentId, null, '2026-03-01')
    getDb().prepare("UPDATE lab_artifact_versions SET series_no = 'abc' WHERE id = ?").run(contentId)
    assert.deepEqual(listContentSeries(), [{ contentId, seriesNo: null, seriesDate: '2026-03-01' }])
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// —— IPC zod 护栏 ——

test('ipc schemas enforce the same bounds as the main-process helpers', () => {
  const contentId = crypto.randomUUID()
  const rowId = crypto.randomUUID()
  const base = { contentId, platform: 'wechat', publishedAt: '2026-01-05' }
  assert.equal(publicationCreateArgs.safeParse([base]).success, true)
  assert.equal(publicationCreateArgs.safeParse([{ ...base, platform: 'other' }]).success, false)
  assert.equal(publicationCreateArgs.safeParse([{ ...base, platform: 'other', platformCustom: '小站' }]).success, true)
  assert.equal(publicationCreateArgs.safeParse([{ ...base, platform: 'weibo' }]).success, false)
  assert.equal(publicationCreateArgs.safeParse([{ ...base, url: 'ftp://a/b' }]).success, false)
  assert.equal(publicationCreateArgs.safeParse([{ ...base, url: `https://a/${'p'.repeat(2100)}` }]).success, false)
  assert.equal(publicationCreateArgs.safeParse([{ ...base, publishedAt: '2026-13-40' }]).success, false)
  assert.equal(publicationCreateArgs.safeParse([{ ...base, note: 'n'.repeat(501) }]).success, false)

  assert.equal(publicationUpdateArgs.safeParse([rowId, {}]).success, true)
  assert.equal(publicationUpdateArgs.safeParse([rowId, { platformCustom: 'n' }]).success, true)
  assert.equal(publicationUpdateArgs.safeParse([rowId, { platform: 'other' }]).success, false)
  assert.equal(publicationUpdateArgs.safeParse([rowId, { url: 'javascript:1' }]).success, false)
  // patch 的 undefined/null 语义：null = 清空合法，缺省 = 不改。
  const patch = publicationUpdateArgs.safeParse([rowId, { url: null }])
  assert.equal(patch.success, true)
  if (patch.success) assert.equal(patch.data[1].url, null)
  const untouched = publicationUpdateArgs.safeParse([rowId, { note: 'x' }])
  assert.equal(untouched.success, true)
  if (untouched.success) assert.equal(untouched.data[1].url, undefined)

  assert.equal(contentSeriesSetArgs.safeParse([contentId, 3, '2026-02-01']).success, true)
  assert.equal(contentSeriesSetArgs.safeParse([contentId, null, null]).success, true)
  assert.equal(contentSeriesSetArgs.safeParse([contentId, 0, null]).success, false)
  assert.equal(contentSeriesSetArgs.safeParse([contentId, 2.5, null]).success, false)
  assert.equal(contentSeriesSetArgs.safeParse([contentId, 100_001, null]).success, false)
  assert.equal(contentSeriesSetArgs.safeParse([contentId, 1, 'next tuesday']).success, false)
})

// —— 平台枚举唯一性 ——

test('the platform registry lives only in shared/types.ts', async () => {
  await loadEnglish()
  assert.deepEqual(PUBLISH_PLATFORMS, [
    'wechat',
    'zhihu',
    'xiaohongshu',
    'jike',
    'douban',
    'bilibili',
    'blog',
    'newsletter',
    'xiaoyuzhou',
    'apple-podcast',
    'ximalaya',
    'other',
  ])
  assert.deepEqual(Object.keys(PUBLISH_PLATFORM_LABELS).sort(), [...PUBLISH_PLATFORMS].sort())
  // 每个枚举值都能通过 IPC schema（z.enum 与常量表同源，不存在「schema 拒掉合法平台」的漂移）。
  for (const platform of PUBLISH_PLATFORMS) {
    const ok = publicationCreateArgs.safeParse([
      {
        contentId: crypto.randomUUID(),
        platform,
        platformCustom: platform === 'other' ? '小站' : null,
        publishedAt: '2026-01-05',
      },
    ])
    assert.equal(ok.success, true, `平台 ${platform} 应被 IPC schema 放行`)
  }
  // 全仓扫描：第二处把平台 id 抄成字面量的文件就是漂移的起点。
  const offenders: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(full)
        continue
      }
      if (!/\.tsx?$/.test(entry.name)) continue
      const source = fs.readFileSync(full, 'utf8')
      const hits = PUBLISH_PLATFORMS.filter((platform) => source.includes(`'${platform}'`)).length
      if (hits >= 2) offenders.push(`${path.relative(process.cwd(), full)} (${hits})`)
    }
  }
  for (const root of ['electron', 'src', 'shared']) walk(path.join(process.cwd(), root))
  assert.deepEqual(offenders, ['shared/types-publish.ts (12)'])
  // 平台显示名都有英文翻译（徽标 tooltip / chips 走动态 t()，静态扫描抓不到）。
  for (const label of Object.values(PUBLISH_PLATFORM_LABELS)) {
    assert.equal(hasTranslation(label), true, `en.json 缺少平台名翻译：${label}`)
  }
})

// —— 渲染层纯函数 ——

test('isSeriesOverdue fires only for past dates with zero publications', () => {
  assert.equal(isSeriesOverdue('2026-01-01', 0, '2026-02-01'), true)
  assert.equal(isSeriesOverdue('2026-02-01', 0, '2026-02-01'), false, '目标日期就是今天不算逾期')
  assert.equal(isSeriesOverdue('2026-03-01', 0, '2026-02-01'), false)
  assert.equal(isSeriesOverdue('2026-01-01', 1, '2026-02-01'), false, '有发表记录就不催更')
  assert.equal(isSeriesOverdue(null, 0, '2026-02-01'), false)
  assert.equal(isSeriesOverdue('bad', 0, '2026-02-01'), false)
  assert.equal(isSeriesOverdue('2026-02-30', 0, '2026-03-01'), false, '不存在的日历日不参与判定')
})

test('calendarStamp yields the local YYYY-MM-DD', () => {
  assert.equal(calendarStamp(new Date(2026, 0, 5)), '2026-01-05')
  assert.match(calendarStamp(), /^\d{4}-\d{2}-\d{2}$/)
})

test('publicationBadgeView caps shorts, dedupes platforms and counts repeats', () => {
  assert.equal(publicationBadgeView([]), null)
  const item = (platform: string, custom: string | null = null, id = platform): Publication => ({
    id,
    contentId: 'c1',
    platform: platform as Publication['platform'],
    platformCustom: custom,
    url: null,
    publishedAt: '2026-01-05',
    note: null,
    createdAt: '',
    updatedAt: '',
  })
  const badge = publicationBadgeView([
    item('wechat'),
    item('wechat', null, 'w2'),
    item('zhihu'),
    item('douban'),
    item('bilibili'),
  ])!
  assert.equal(badge.count, 5)
  assert.deepEqual(badge.shorts, ['微', '知', '瓣'], '同平台去重，最多 3 个缩写')
  assert.deepEqual(badge.labels, ['公众号', '知乎', '豆瓣', 'B站'])
  const other = publicationBadgeView([item('other', '豆瓣小组', 'o1')])!
  assert.deepEqual(other.shorts, ['豆'], '「其他」徽标显示自填名首字')
  assert.deepEqual(other.labels, ['豆瓣小组'])
})

test('platform labels and shorts fall back sanely for other', () => {
  assert.equal(platformLabelOf('other', ' 个人网站 '), '个人网站')
  assert.equal(platformLabelOf('other', ''), '其他')
  assert.equal(platformShortOf('other', '🦊小站'), '🦊', '代理对不能被劈成乱码半字符')
  assert.equal(platformShortOf('other', ''), '他')
  assert.equal(platformLabelOf('wechat'), '公众号')
})

test('platformDistribution splits other by custom name and sorts stably', () => {
  const item = (platform: string, custom: string | null = null, id = crypto.randomUUID()): Publication => ({
    id,
    contentId: 'c1',
    platform: platform as Publication['platform'],
    platformCustom: custom,
    url: null,
    publishedAt: '2026-01-05',
    note: null,
    createdAt: '',
    updatedAt: '',
  })
  const rows = platformDistribution([
    item('wechat'),
    item('wechat'),
    item('other', '豆瓣小组'),
    item('other', '个人网站'),
    item('other', '豆瓣小组'),
    item('zhihu'),
    item('douban'),
  ])
  assert.deepEqual(
    rows.map((row) => [row.label, row.count]),
    [
      ['公众号', 2],
      ['豆瓣小组', 2],
      ['知乎', 1],
      ['豆瓣', 1],
      ['个人网站', 1],
    ],
    '同次数按平台枚举定义顺序，「其他」按自填名分桶',
  )
  assert.deepEqual(platformDistribution([]), [])
})
