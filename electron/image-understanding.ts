import { createHash } from 'node:crypto'

import * as cheerio from 'cheerio'

import type { ModelConfig } from './ai/provider.js'
import { createLanguageModel, nonThinkingProviderOptions } from './ai/provider.js'
import { tracedGenerateText } from './ai/trace.js'
import { getChapter } from './db.js'

export interface UnderstandImageResult {
  html: string
  understood: number
  skipped: number
}

/**
 * 单张图片送进模型前的硬上限（解码后字节数）。
 * 主流视觉模型的单图额度都在 5MB 上下，超限时服务商只会回一个难以归类的错误，
 * 而这张图本身已经按 token/带宽计过费了，所以必须在发请求前拦住。
 */
const MAX_IMAGE_UNDERSTANDING_BYTES = 4 * 1024 * 1024
/** 会话内定位/落库用的稳定标记属性，与 `electron/html.ts` 的白名单保持一致。 */
const UNDERSTOOD_ATTR = 'data-image-understood'
const IMAGE_KEY_ATTR = 'data-image-understanding'

/** 解析图片 data URL 的 MIME 类型与内容。 */
function dataUrlParts(value: string): { mediaType: string; base64: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(value.trim())
  if (!match) return null
  return { mediaType: match[1]!.toLowerCase(), base64: match[2]! }
}

/** base64 字符串的解码后字节数：4 个字符 3 字节，末尾 `=` 各少 1 字节。 */
function base64ByteLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
}

/** 生成图片源对应的缓存键。 */
function imageKey(src: string): string {
  return createHash('sha256').update(src).digest('hex').slice(0, 16)
}

/**
 * 按 src 定位图片。内联 `data:` 图片的 src 可能长达数 MB，
 * 原来对每张 `<img>` 都做一次全串比较（src 越长越贵），这里先按长度短路，
 * 只有等长的候选才真正比较内容。三个调用点共用同一份判断口径。
 */
function findImageBySrc(
  $: cheerio.CheerioAPI,
  root: cheerio.Cheerio<any>,
  src: string,
): cheerio.Cheerio<any> {
  return root
    .find('img')
    .filter((_, element) => {
      const candidate = $(element).attr('src') ?? ''
      return candidate.length === src.length && candidate === src
    })
    .first()
}

/**
 * 图片所在的结构锚点：优先 `<figure>`，否则图片直接所在的块级容器（`<p>`/`<div>`/`<li>`…）。
 * 原实现只认 `closest('figure')`：EPUB/网页导入里 `<img>` 直接在 `<p>`/`<div>` 里是常态，
 * 此时锚点是空集合，`prevAll(...)` 必然为空，「图片附近正文」永远是空的。
 */
function imageAnchor(image: cheerio.Cheerio<any>): cheerio.Cheerio<any> {
  for (const selector of ['figure', 'p', 'div', 'li', 'blockquote', 'td']) {
    const found = image.closest(selector)
    if (found.length > 0) return found
  }
  return image
}

/** 提取图片附近的上下文文本用于识图。 */
function nearbyText(image: cheerio.Cheerio<any>): string {
  const anchor = imageAnchor(image)
  const before = anchor.prevAll('p, blockquote, li, div, h1, h2, h3, h4, h5, h6').first().text().trim()
  // 图片直接嵌在正文段落里（没有 <figure> 包裹）时，所在段落自身的文字同样是「附近正文」。
  const ownBlock = anchor.is('figure') ? null : anchor.clone()
  ownBlock?.find('img').remove()
  const own = ownBlock?.text().trim().slice(0, 300) ?? ''
  // 图注不作为「附近正文」返回：调用处已经单独传 `caption`，
  // 两处都放会让 prompt 里同一句话出现两遍（浪费 token，也诱导模型复述图注）。
  return [before, own].filter(Boolean).join('\n').slice(0, 800)
}

/** 调用视觉模型描述图片内容。 */
async function describeImage(args: {
  config: ModelConfig
  demo: boolean
  image: string
  alt: string
  caption: string
  context: string
  chapterTitle: string
  bookTitle: string
  signal?: AbortSignal
}): Promise<string> {
  if (args.demo) {
    throw new Error('演示模式不支持图片理解，请先在设置里配置真实视觉模型。')
  }
  const parts = dataUrlParts(args.image)
  if (!parts) throw new Error('这张图片不是可发送的本地图片。')
  const bytes = base64ByteLength(parts.base64)
  if (bytes > MAX_IMAGE_UNDERSTANDING_BYTES) {
    const limitMb = Math.round(MAX_IMAGE_UNDERSTANDING_BYTES / 1024 / 1024)
    throw new Error(
      `这张图片约 ${(bytes / 1024 / 1024).toFixed(1)}MB，超过图片理解上限 ${limitMb}MB，请先压缩或裁剪后再试。`,
    )
  }
  const model = createLanguageModel(args.config)
  const prompt = [
    `书名《${args.bookTitle}》，章节「${args.chapterTitle}」。`,
    args.caption ? `图注：${args.caption}` : '',
    args.alt ? `alt：${args.alt}` : '',
    args.context ? `图片附近正文：${args.context}` : '',
    '请理解这张图片，用简体中文写 2–6 句可以直接放进正文的说明。',
    '如果是图表，先给结论，再说明坐标、趋势或关键数据；如果是流程图，说明步骤和关系；如果是照片或插图，只描述与正文有关的内容。',
    '只写你能从图片中确认的信息，不要编造，不要输出标题、Markdown 列表或“这张图显示了”这类套话。',
  ]
    .filter(Boolean)
    .join('\n\n')
  const providerOptions = nonThinkingProviderOptions(args.config)
  const response = await tracedGenerateText(
    {
      step: 'image-understanding',
      scope: args.chapterTitle,
      provider: args.config.provider,
      model: args.config.model,
      promptVersion: 'image-understanding-v1',
      timeoutMs: 120_000,
    },
    {
      model,
      system: '你是读书笔记应用的图片理解助手，负责把书里的图表和插图解释成可以直接阅读的正文。',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image', image: parts.base64, mediaType: parts.mediaType },
          ],
        },
      ],
      temperature: 0.2,
      maxOutputTokens: 800,
      ...(providerOptions ? { providerOptions } : {}),
      maxRetries: 1,
      abortSignal: args.signal,
    },
  )
  const text = response.text.replace(/^```[\s\S]*?\n|```$/g, '').trim()
  if (!text) throw new Error('模型没有返回图片说明。')
  return text.slice(0, 2_000)
}

/** 把一段图片说明插到对应图片后面；已经理解过的图片会跳过。 */
export function insertImageUnderstanding(
  source: string,
  imageSrc: string,
  text: string,
): UnderstandImageResult {
  const $ = cheerio.load(`<div id="__image_understanding_root">${source}</div>`)
  const root = $('#__image_understanding_root')
  const target = findImageBySrc($, root, imageSrc)
  if (target.length === 0) throw new Error('找不到这张图片，可能已经被重新排版。')
  if (target.attr(UNDERSTOOD_ATTR) === '1') {
    return { html: source, understood: 0, skipped: 1 }
  }
  const anchor = target.closest('figure').length > 0 ? target.closest('figure') : target
  const block = $('<aside class="image-understanding"></aside>')
  block.attr(IMAGE_KEY_ATTR, imageKey(imageSrc))
  block.append($('<div class="image-understanding-label"></div>').text('图片理解'))
  for (const paragraph of text.split(/\n{2,}/).map((item) => item.trim()).filter(Boolean)) {
    block.append($('<p></p>').text(paragraph))
  }
  target.attr(UNDERSTOOD_ATTR, '1')
  anchor.after(block)
  return { html: root.html() ?? source, understood: 1, skipped: 0 }
}

/** 理解章节里的一张图片，并把说明作为正文块插到图片后面。 */
export async function understandImageInChapter(args: {
  chapterId: string
  imageSrc: string
  config: ModelConfig
  demo: boolean
  bookTitle: string
  signal?: AbortSignal
}): Promise<UnderstandImageResult> {
  const chapter = getChapter(args.chapterId)
  const source = chapter.formattedHtml ?? chapter.html ?? ''
  if (!source.trim()) throw new Error('这一章没有可理解的图片。')
  const $ = cheerio.load(`<div id="__image_understanding_root">${source}</div>`)
  const root = $('#__image_understanding_root')
  const target = findImageBySrc($, root, args.imageSrc)
  if (target.length === 0) throw new Error('找不到这张图片，可能已经被重新排版。')
  if (target.attr(UNDERSTOOD_ATTR) === '1') {
    return { html: source, understood: 0, skipped: 1 }
  }
  const src = target.attr('src') ?? ''
  const alt = target.attr('alt') ?? ''
  const caption = target.closest('figure').find('figcaption').first().text().trim()
  const context = nearbyText(target)
  const text = await describeImage({
    config: args.config,
    demo: args.demo,
    image: src,
    alt,
    caption,
    context,
    chapterTitle: chapter.title,
    bookTitle: args.bookTitle,
    signal: args.signal,
  })
  if (args.signal?.aborted) throw new Error('已取消。')
  // describeImage 最长阻塞 120s，期间正文可能被编辑/重排：必须基于最新正文插入，
  // 否则回写的是调用模型之前的旧快照，会把这期间的编辑整段覆盖掉。
  const latest = getChapter(args.chapterId)
  const latestSource = latest.formattedHtml ?? latest.html ?? ''
  if (!latestSource.trim()) return { html: latestSource, understood: 0, skipped: 1 }
  const latestRoot = cheerio.load(`<div id="__image_understanding_latest">${latestSource}</div>`)
  const latestImage = findImageBySrc(
    latestRoot,
    latestRoot('#__image_understanding_latest'),
    args.imageSrc,
  )
  if (latestImage.length === 0) {
    // 图片在等待期间被排版/删除掉了，说明无处可插。
    return { html: latestSource, understood: 0, skipped: 1 }
  }
  if (latestImage.attr(UNDERSTOOD_ATTR) === '1') {
    return { html: latestSource, understood: 0, skipped: 1 }
  }
  return insertImageUnderstanding(latestSource, args.imageSrc, text)
}
