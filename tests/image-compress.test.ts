import assert from 'node:assert/strict'
import test from 'node:test'

import { createCanvas } from '@napi-rs/canvas'

import { compressImagesArgs, bookIllustrationsArgs } from '../shared/ipc-schemas.js'
import {
  collectIllustrationsFromChapters,
  compressImageBuffer,
  illustrationId,
  isIllustrationId,
  parseImageDataUrl,
  pngHasTransparency,
} from '../electron/image-compress.js'

/**
 * 分享页插图管线（`electron/image-compress.ts`）+ 对应 IPC schema 的回归测试。
 *
 * 图片压缩用 @napi-rs/canvas 固定种子式的纯色 fixture：同 buffer 两次压缩的
 * 尺寸/格式/字节必须完全一致（确定性），且二次压缩不再变化（幂等）。
 */

function opaquePng(width: number, height: number): Buffer {
  const canvas = createCanvas(width, height)
  const context = canvas.getContext('2d')
  context.fillStyle = '#3f7d55'
  context.fillRect(0, 0, width, height)
  context.fillStyle = '#c8552f'
  context.fillRect(width / 4, height / 4, width / 2, height / 2)
  return canvas.toBuffer('image/png')
}

function alphaPng(width: number, height: number): Buffer {
  const canvas = createCanvas(width, height)
  const context = canvas.getContext('2d')
  context.fillStyle = 'rgba(63, 125, 85, 0.5)'
  context.fillRect(0, 0, width / 2, height)
  context.fillStyle = '#c8552f'
  context.fillRect(width / 2, 0, width / 2, height)
  return canvas.toBuffer('image/png')
}

test('pngHasTransparency reads the header, not the payload', async () => {
  assert.equal(pngHasTransparency(alphaPng(8, 8)), true)
  // 画布导出的全不透明 PNG 也带 color type 6 头（通道存在 ≠ 真的有透明），
  // 所以头部检查只是快路径，像素扫描在压缩函数里做。
  assert.equal(pngHasTransparency(Buffer.from('not a png at all')), false)
})

test('opaque PNG downsamples to webp deterministically', async () => {
  const source = opaquePng(2400, 1800)
  const first = await compressImageBuffer(source, 'image/png')
  assert.equal(first.mime, 'image/webp')
  assert.equal(first.width, 1600)
  assert.equal(first.height, 1200)
  assert.equal(first.originalBytes, source.byteLength)
  assert.ok(first.compressedBytes < source.byteLength, 'webp 必须比大 PNG 小')
  const second = await compressImageBuffer(source, 'image/png')
  assert.equal(Buffer.compare(first.buffer, second.buffer), 0, '同输入两次压缩字节必须一致')
})

test('png without transparency below maxSide still converts to webp', async () => {
  const source = opaquePng(320, 240)
  const result = await compressImageBuffer(source, 'image/png')
  assert.equal(result.mime, 'image/webp')
  assert.equal(result.width, 320, '只缩不放')
  assert.equal(result.height, 240)
})

test('transparent PNG stays PNG and re-compression is idempotent', async () => {
  const source = alphaPng(2000, 1000)
  const first = await compressImageBuffer(source, 'image/png')
  assert.equal(first.mime, 'image/png')
  assert.equal(first.width, 1600)
  assert.equal(first.height, 800)
  assert.equal(pngHasTransparency(first.buffer), true)
  const second = await compressImageBuffer(first.buffer, first.mime)
  assert.equal(second.width, first.width)
  assert.equal(second.height, first.height)
  assert.equal(Buffer.compare(second.buffer, first.buffer), 0, '二次压缩必须原样返回')
})

test('gif and svg pass through untouched', async () => {
  const gif = Buffer.from('GIF89a-fake')
  const result = await compressImageBuffer(gif, 'image/gif')
  assert.equal(result.mime, 'image/gif')
  assert.equal(Buffer.compare(result.buffer, gif), 0)
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
  const svgResult = await compressImageBuffer(svg, 'image/svg+xml')
  assert.equal(svgResult.compressedBytes, svg.byteLength)
})

test('parseImageDataUrl accepts parameterized mime and rejects junk', async () => {
  const png = opaquePng(4, 4).toString('base64')
  const parsed = parseImageDataUrl(`data:image/png;charset=utf-8;base64,${png}`)
  assert.ok(parsed)
  assert.equal(parsed.mime, 'image/png')
  assert.equal(parsed.bytes.byteLength > 0, true)
  assert.equal(parseImageDataUrl('data:text/html;base64,AAA='), null)
  assert.equal(parseImageDataUrl('data:image/png;base64,!!!'), null)
  assert.equal(parseImageDataUrl('https://example.com/a.png'), null)
})

const CHAPTER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_CHAPTER = '22222222-2222-4222-8222-222222222222'
const TINY_PNG = `data:image/png;base64,${opaquePng(6, 4).toString('base64')}`

test('collectIllustrationsFromChapters scans inline images', async () => {
  const candidates = collectIllustrationsFromChapters([
    {
      id: CHAPTER_ID,
      title: '第三章',
      html: `<figure><img src="${TINY_PNG}" alt="示意图" /><figcaption>图 3-1 结构</figcaption></figure>
             <p>正文 <img src="${TINY_PNG}" /></p>
             <img src="images/outside.png" />`,
    },
    {
      id: OTHER_CHAPTER,
      title: '第四章',
      html: `<img src="${TINY_PNG}" alt="重复图" />`,
    },
  ])
  // 同一张图跨章节按内容去重，只保留首次出现；非 data: 的相对路径不进清单。
  assert.equal(candidates.length, 1)
  const item = candidates[0]!
  assert.equal(item.chapterId, CHAPTER_ID)
  assert.equal(item.chapterTitle, '第三章')
  assert.equal(item.caption, '图 3-1 结构')
  assert.equal(item.mime, 'image/png')
  assert.ok(item.originalBytes > 0)
  assert.equal(item.id, illustrationId(CHAPTER_ID, TINY_PNG))
  assert.equal(isIllustrationId(item.id), true)
  assert.equal(isIllustrationId(`${CHAPTER_ID}:nothex`), false)
  assert.equal(isIllustrationId('not-a-uuid:0123456789abcdef'), false)
})

test('compressImagesArgs validates refs and bounds', () => {
  const id = illustrationId(CHAPTER_ID, TINY_PNG)
  // 三个入参位恒传（preload 把缺省归一成 null，`.nullish()` 同时吃 null/undefined）。
  assert.equal(compressImagesArgs.safeParse([[id], null, null]).success, true)
  assert.deepEqual(compressImagesArgs.parse([[id], 1600, 80]), [[id], 1600, 80])
  assert.equal(compressImagesArgs.safeParse([[], null, null]).success, false)
  assert.equal(compressImagesArgs.safeParse([[`${CHAPTER_ID}:zzzz`], null, null]).success, false)
  assert.equal(compressImagesArgs.safeParse([[CHAPTER_ID], null, null]).success, false)
  assert.equal(compressImagesArgs.safeParse([[id], 100, null]).success, false)
  assert.equal(compressImagesArgs.safeParse([[id], 1600, 20]).success, false)
  assert.equal(compressImagesArgs.safeParse([Array(61).fill(id), null, null]).success, false)
})

test('bookIllustrationsArgs requires a book uuid', () => {
  assert.deepEqual(bookIllustrationsArgs.parse([CHAPTER_ID]), [CHAPTER_ID])
  assert.equal(bookIllustrationsArgs.safeParse(['nope']).success, false)
  assert.equal(bookIllustrationsArgs.safeParse([null]).success, false)
})
