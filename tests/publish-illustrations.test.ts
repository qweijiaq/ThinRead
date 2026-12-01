import assert from 'node:assert/strict'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'

import { DEFAULT_ILLUSTRATION_BUDGET_BYTES, buildPublishPackage } from '../src/lib/publish-package.js'

/**
 * 发布包 HTML 的插图内联（v0.3）。
 * 只测「HTML 输出多了什么、别的产物少了没少」；压缩管线本身在 tests/image-compress.test.ts。
 */

const COVER =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII='
const FIG = `data:image/webp;base64,${'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AAvuuQ'.repeat(8)}`
const FIG2 = `data:image/png;base64,${COVER.split(',')[1]}`

const base = {
  bookTitle: '测试书',
  author: '作者',
  title: '测试书：插图篇',
  markdown: '# 标题\n\n导语。\n\n## 第一节\n\n正文。',
  description: '这是一个摘要。',
  date: '2026-12-01',
  coverDataUrl: COVER,
  includeCover: false,
  includeMarkdown: true,
}

test('inlines selected illustrations into index.html only', async () => {
  const pkg = await buildPublishPackage({
    ...base,
    illustrations: [
      { dataUrl: FIG, alt: '流程图', caption: '图 1 流程', chapterTitle: '第三章' },
      { dataUrl: FIG2, chapterTitle: '第五章' },
    ],
  })
  const files = unzipSync(pkg.archive)
  const html = strFromU8(files['index.html']!)
  assert.match(html, /class="publish-illustrations"/)
  assert.match(html, /<h2>插图<\/h2>/)
  assert.match(html, /loading="lazy"/g)
  assert.equal((html.match(/loading="lazy"/g) ?? []).length, 2)
  assert.ok(html.includes(FIG), 'data URL 原样内联')
  assert.match(html, /<figcaption>图 1 流程 · 出自《第三章》<\/figcaption>/)
  // 无 caption/alt 时仍给章节来源，兜底 alt 不为空。
  assert.match(html, /<figcaption>出自《第五章》<\/figcaption>/)
  assert.match(html, /alt="插图"/)
  // 插图节必须在正文之内、footer 之前。
  assert.ok(html.indexOf('publish-illustrations') > html.indexOf('<article>'))
  assert.ok(html.indexOf('publish-illustrations') < html.indexOf('</article>'))
  const metadata = JSON.parse(strFromU8(files['metadata.json']!)) as Record<string, unknown>
  assert.equal(metadata.illustrations, 2)
  assert.match(strFromU8(files['README.txt']!), /「插图」节内联了 2 张/)
})

test('markdown and cover-less artifacts keep the original behavior', async () => {
  const without = await buildPublishPackage(base)
  const withImages = await buildPublishPackage({ ...base, illustrations: [{ dataUrl: FIG }] })
  const filesA = unzipSync(without.archive)
  const filesB = unzipSync(withImages.archive)
  // notes.md 保持原 markdown 原稿，不掺插图（PDF/MD 路径不受影响的包内证据）。
  assert.equal(strFromU8(filesA['notes.md']!), strFromU8(filesB['notes.md']!))
  assert.doesNotMatch(strFromU8(filesA['notes.md']!), /data:image/)
  // 未选图时包里不出现插图节，metadata 也不新增字段。
  assert.doesNotMatch(strFromU8(filesA['index.html']!), /publish-illustrations/)
  assert.equal(JSON.parse(strFromU8(filesA['metadata.json']!)).illustrations, undefined)
  assert.deepEqual(filesA['cover.png'], undefined)
})

test('rejects when illustrations exceed the budget', async () => {
  // 约 4MB 的 base64 payload（解码后 ~3MB+），压过默认 3MB 预算。
  const big = `data:image/png;base64,${'A'.repeat(4 * 1024 * 1024)}`
  await assert.rejects(
    () => buildPublishPackage({ ...base, illustrations: [{ dataUrl: big }, { dataUrl: big }] }),
    /超过 3\.0 MB 预算/,
  )
  assert.equal(DEFAULT_ILLUSTRATION_BUDGET_BYTES, 3 * 1024 * 1024)
  // 预算可调高后放行。
  const pkg = await buildPublishPackage({
    ...base,
    illustrations: [{ dataUrl: big }, { dataUrl: big }],
    illustrationBudgetBytes: 10 * 1024 * 1024,
  })
  assert.match(strFromU8(unzipSync(pkg.archive)['index.html']!), /publish-illustrations/)
})

test('rejects non-image or malformed illustration data urls', async () => {
  await assert.rejects(
    () => buildPublishPackage({ ...base, illustrations: [{ dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }] }),
    /插图数据无效/,
  )
  await assert.rejects(
    () => buildPublishPackage({ ...base, illustrations: [{ dataUrl: 'data:image/png;base64,@@@' }] }),
    /插图数据无效/,
  )
})
