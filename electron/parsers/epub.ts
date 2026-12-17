import path from 'node:path'

import * as cheerio from 'cheerio'
import { unzipSync } from 'fflate'

import type { NewChapter } from '../db.js'
import { htmlToText, sanitizeChapterHtml } from '../html.js'
import { logWarn } from '../logger.js'

export interface ParsedBook {
  title: string
  author: string
  chapters: NewChapter[]
  cover?: { data: Uint8Array; mime: string; extension: string }
}

/**
 * 最多解析多少份 spine (X)HTML 文档。原来叫 `MAX_CHAPTERS`，但限制的其实是文档数：
 * 单个文档在 `buildDrafts` 里可能再拆出几十章。
 */
const MAX_DOCUMENTS = 600
/**
 * 拆分后的章节总数上限。文档数有上限 ≠ 章节数有上限，
 * 异常/超大 EPUB 可以无界增长，最终一次性写进 SQLite（`insertBook`），内存与事务规模都不可控。
 */
const MAX_CHAPTERS = 3_000
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024
// EPUB 是压缩包：限制解压后的总体积，避免恶意/异常文件把主进程内存打满。
const MAX_EPUB_FILE_BYTES = 80 * 1024 * 1024
const MAX_EPUB_TOTAL_BYTES = 320 * 1024 * 1024

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'blockquote',
  'pre', 'figure', 'figcaption', 'hr', 'dl', 'dt', 'dd',
])

const CHAPTER_PATTERN =
  /^(第\s*[0-9一二三四五六七八九十百千零两]+\s*[章回卷部篇]|(chapter|part|book)\s+[0-9ivxlcdm]+|[上下中]篇|序言|序|前言|引言|后记|尾声|结语|附录|致谢)/i

const TITLE_CLASS_PATTERN = /(chapter-title|part-title|book-title|section-title|heading|subtitle)/i

const PART_PATTERN =
  /^([上下中]篇|第\s*[0-9一二三四五六七八九十百千零两]+\s*[部篇卷]|part\s+[0-9ivxlcdm]+)/i

const BACK_MATTER_PATTERN = /^(后记|尾声|结语|附录|索引|致谢|参考文献|出版说明|版权|封面|目\s*录)/i

const SECTION_PATTERN = /^(第\s*[0-9一二三四五六七八九十百千零两]+\s*节|\d+(?:\.\d+)+\s|\d+[.、]\s)/i

type DomNode = any

interface ManifestItem {
  href: string
  mediaType: string
}

const HTML_MEDIA_TYPES = new Set(['application/xhtml+xml', 'text/html', 'application/html+xml'])

/** 判断HTML文档。 */
function isHtmlDocument(item: ManifestItem): boolean {
  if (HTML_MEDIA_TYPES.has(item.mediaType)) return true
  // 很多自制 EPUB 省略 media-type 或写成非标准值，扩展名是可靠的第二判据。
  return /\.x?html?$/i.test(item.href)
}

/** 封面/扉页/目录/导航文档不算正文。 */
const NON_CONTENT_FILE = /^(?:cover|cover-?page|title-?page|toc|nav)\.x?html?$/i

/**
 * spine 全是指不到的 idref 时的兜底：按文件名排序（保留大体阅读顺序，`chapter2` 在
 * `chapter10` 之前），跳过 `META-INF/` 与封面，并遵守 MAX_DOCUMENTS 上限。
 * 原来的写法直接用 zip 条目顺序且没有上限，构造的 EPUB 能塞进上千个 html 条目。
 */
function fallbackHtmlTargets(files: Record<string, Uint8Array>, coverHref: string): string[] {
  return Object.keys(files)
    .filter((name) => /\.x?html?$/i.test(name))
    .filter((name) => !name.startsWith('META-INF/') && name !== coverHref)
    .filter((name) => !NON_CONTENT_FILE.test(name.slice(name.lastIndexOf('/') + 1)))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .slice(0, MAX_DOCUMENTS)
}

/**
 * 从前 4KB 里嗅探声明编码。中文 EPUB 里 GBK/GB18030 的正文并不罕见，
 * 写死 UTF-8 会把整章解成大量 U+FFFD，章节切分与正则随之全废，用户只看到乱码。
 * 用 latin1 读头（字节到字符一对一），声明里的 ASCII 编码名不会被破坏。
 */
function sniffEncoding(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
  const declared = head.match(/<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i)
  if (declared?.[1]) return declared[1]
  const meta = head.match(/<meta[^>]+\bcharset\s*=\s*["']?([\w.:-]+)/i)
  if (meta?.[1]) return meta[1]
  return 'utf-8'
}

let warnedReplacementChars = false

/** 按检测到的编码解码 EPUB 字节内容。 */
function decode(bytes: Uint8Array): string {
  const encoding = sniffEncoding(bytes)
  let text: string
  try {
    text = new TextDecoder(encoding).decode(bytes)
  } catch {
    // 不认识的编码名（Node 只内置 WHATWG 编码表里的那些）：退回 UTF-8。
    text = new TextDecoder('utf-8').decode(bytes)
  }
  if (!warnedReplacementChars && text.includes('\uFFFD')) {
    // 声明与实际编码不符时至少留一条可排查的日志，而不是让用户独自面对乱码。
    const sample = text.slice(0, 20_000)
    const replacements = (sample.match(/\uFFFD/g) ?? []).length
    if (replacements >= 20) {
      warnedReplacementChars = true
      logWarn('epub', '正文出现大量替换字符，声明编码可能与实际不符', { encoding, replacements })
    }
  }
  return text
}

/** 返回 POSIX 风格目录名，根目录返回空串。 */
function dirnameOf(file: string): string {
  const dir = path.posix.dirname(file)
  return dir === '.' ? '' : dir
}

/** 安全解码 URL 路径片段。 */
function safeDecodeComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    // EPUB 是外部输入：`images/100%.png`、`%zz` 这类畸形编码会让 decodeURIComponent 抛 URIError，
    // 退回原串交给路径归一化，别让整本导入因为一个坏 href 崩掉。
    return value
  }
}

/** 解析链接地址。 */
function resolveHref(baseFile: string, href: string): string {
  const clean = safeDecodeComponent(href.split('#')[0] ?? '')
  const joined = path.posix.normalize(path.posix.join(dirnameOf(baseFile), clean))
  return joined.replace(/^\.\//, '')
}

/** 根据扩展名返回图片 MIME 类型。 */
function mimeFor(file: string): string | null {
  return IMAGE_MIME[path.posix.extname(file).toLowerCase()] ?? null
}

/** 读取 DOM 节点的标签名。 */
function tagNameOf(node: DomNode): string {
  return String(node?.tagName ?? node?.name ?? '').toLowerCase()
}

/** 判断元素。 */
function isElement(node: DomNode): boolean {
  return node?.type === 'tag'
}

/** 判断块。 */
function isBlock(node: DomNode): boolean {
  return isElement(node) && BLOCK_TAGS.has(tagNameOf(node))
}

/** 判断节点是否包含非空白文本。 */
function hasNonWhitespaceText(node: DomNode): boolean {
  return node?.type === 'text' && String(node.data ?? '').trim().length > 0
}

/** 提取标题节点文本并压缩空白。 */
function headingText($: cheerio.CheerioAPI, node: DomNode): string {
  return $(node).text().replace(/\s+/g, ' ').trim()
}

/** 将 EPUB 章节图片内联为 data URL。 */
function inlineImagesInPlace(
  $: cheerio.CheerioAPI,
  chapterPath: string,
  files: Record<string, Uint8Array>,
  budget: { used: number },
): void {
  $('img').each((_, element) => {
    const node = $(element)
    const src = node.attr('src')
    if (!src) {
      node.remove()
      return
    }
    if (src.startsWith('data:')) return
    if (/^[a-z]+:/i.test(src)) {
      // 远程图片加载不了，留着只会显示 alt 文本（例如“未知”），直接移除。
      node.remove()
      return
    }
    const target = resolveHref(chapterPath, src)
    const bytes = files[target]
    const mime = mimeFor(target)
    if (!bytes || !mime || bytes.length > MAX_IMAGE_BYTES || budget.used + bytes.length > MAX_TOTAL_IMAGE_BYTES) {
      node.remove()
      return
    }
    budget.used += bytes.length
    node.attr('src', `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`)
  })
}

/** 判断松散节点。 */
function isLooseNode(node: DomNode): boolean {
  return hasNonWhitespaceText(node) || (isElement(node) && !isBlock(node))
}

/** 把 wrapper 里零散的文本/内联元素包成段落，保持原有顺序。 */
function rebuildChildren($: cheerio.CheerioAPI, $element: cheerio.Cheerio<DomNode>): boolean {
  const children = $element.contents().toArray()
  if (children.length === 0) return false

  const rebuilt: cheerio.Cheerio<DomNode>[] = []
  let group: DomNode[] = []
  /** 将当前节点分组收尾为段落或文本节点。 */
  const flush = (): void => {
    if (group.length === 0) return
    if (group.some(isLooseNode)) {
      const $paragraph = $('<p></p>')
      for (const node of group) $paragraph.append($(node))
      rebuilt.push($paragraph)
    }
    group = []
  }

  for (const child of children) {
    if (isBlock(child)) {
      flush()
      rebuilt.push($(child))
    } else {
      group.push(child)
    }
  }
  flush()

  if (rebuilt.length === 0) return false
  $element.empty()
  for (const $child of rebuilt) $element.append($child)
  return true
}

/** 展开 wrapper、纯内联 div 变成 p、短标题段落提升为 h2/h3。 */
function normalizeStructure($: cheerio.CheerioAPI, $root: cheerio.Cheerio<DomNode>): void {
  for (let pass = 0; pass < 6; pass++) {
    let changed = false
    const targets = $root.find('section, article, div').toArray()
    for (const element of targets) {
      const $element = $(element)
      if ($element.parent().length === 0) continue
      const tag = tagNameOf(element)
      const children = $element.contents().toArray()
      const hasBlockChild = children.some(isBlock)
      const hasLoose = children.some(isLooseNode)

      if (tag === 'section' || tag === 'article') {
        if (hasBlockChild && hasLoose) rebuildChildren($, $element)
        $element.replaceWith($element.contents())
        changed = true
        continue
      }

      if (hasBlockChild) {
        if (hasLoose) rebuildChildren($, $element)
        $element.replaceWith($element.contents())
        changed = true
      } else {
        const $paragraph = $('<p></p>')
        const className = $element.attr('class')
        if (className) $paragraph.attr('class', className)
        $paragraph.append($element.contents())
        $element.replaceWith($paragraph)
        changed = true
      }
    }
    if (!changed) break
  }

  const rootChildren = $root.contents().toArray()
  if (rootChildren.some(isBlock) && rootChildren.some(isLooseNode)) {
    rebuildChildren($, $root)
  } else if (rootChildren.length > 0 && !rootChildren.some(isBlock)) {
    rebuildChildren($, $root)
  }

  // 有些 EPUB 用没有语义的 <p> 表示标题：类名像标题，或者文本本身就是“第X章/上篇/第X节”。
  $root.find('p').each((_, element) => {
    const $element = $(element)
    if ($element.find('p, div, ul, ol, table, blockquote, h1, h2, h3, h4, h5, h6, pre, dl').length > 0) return
    const text = headingText($, element)
    if (!text || text.length > 80) return

    const className = ($element.attr('class') ?? '').toLowerCase()
    const classMatch = TITLE_CLASS_PATTERN.test(className)
    const chapterMatch = CHAPTER_PATTERN.test(text) && text.length <= 60 && !/[。！？；]$/.test(text)
    const sectionMatch = SECTION_PATTERN.test(text) && text.length <= 60 && !/[。！？；]$/.test(text)
    if (!classMatch && !chapterMatch && !sectionMatch) return

    const headingTag = chapterMatch ? 'h2' : sectionMatch ? 'h3' : 'h2'
    const $heading = $(`<${headingTag}></${headingTag}>`)
    $heading.append($element.contents())
    $element.replaceWith($heading)
  })
}

interface HeadingInfo {
  node: DomNode
  text: string
  level: number
}

/** 收集标题。 */
function collectHeadings($: cheerio.CheerioAPI, $container: cheerio.Cheerio<DomNode>): HeadingInfo[] {
  const headings: HeadingInfo[] = []
  const parent = $container.get(0)

  $container.find('h1, h2, h3, h4, h5, h6').each((_, element) => {
    if (element.parent !== parent) return
    const text = headingText($, element)
    if (text) headings.push({ node: element, text, level: Number(tagNameOf(element).slice(1)) })
  })

  return headings
}

/** 收集章节标题节点作为分章边界。 */
function boundaryNodes(headings: HeadingInfo[]): Set<DomNode> {
  const boundaries = new Set<DomNode>()
  for (const heading of headings) {
    if (CHAPTER_PATTERN.test(heading.text)) boundaries.add(heading.node)
  }
  return boundaries
}

/** 目录页不拆分：它整页保留，之后交给分类器标记为 nav 并自动隐藏。 */
function looksLikeTocDocument(
  $: cheerio.CheerioAPI,
  $container: cheerio.Cheerio<DomNode>,
  headings: HeadingInfo[],
): boolean {
  const firstHeading = headings[0]?.text ?? ''
  if (/^(目\s*录(页)?|contents|table of contents)/i.test(firstHeading)) return true

  const candidates = new Map<string, string>()
  $container.find('h1, h2, h3, h4, h5, h6, p, li, a').each((_, element) => {
    const text = headingText($, element)
    if (!text || text.length > 80) return
    if (!CHAPTER_PATTERN.test(text) && !SECTION_PATTERN.test(text)) return
    candidates.set(text, text)
  })
  if (candidates.size < 5) return false

  const totalText = $container.text().replace(/\s+/g, '')
  const average = [...candidates.keys()].reduce((sum, text) => sum + text.length, 0) / candidates.size
  return totalText.length / candidates.size < 70 && average < 55
}

interface Draft {
  title: string
  heading: DomNode | null
  nodes: DomNode[]
}

/** 构建草稿。 */
function buildDrafts(
  $: cheerio.CheerioAPI,
  $container: cheerio.Cheerio<DomNode>,
): Draft[] {
  const headings = collectHeadings($, $container)
  const boundaries = boundaryNodes(headings)
  const drafts: Draft[] = []
  let current: Draft = { title: '', heading: null, nodes: [] }

  for (const node of $container.contents().toArray()) {
    if (boundaries.has(node)) {
      if (current.nodes.length > 0 || current.heading) drafts.push(current)
      current = { title: headingText($, node), heading: node, nodes: [] }
    } else {
      current.nodes.push(node)
    }
  }
  if (current.nodes.length > 0 || current.heading) drafts.push(current)

  return drafts
}

/** 为章节草稿生成拼接后的 HTML。 */
function draftHtml($: cheerio.CheerioAPI, draft: Draft, headings: HeadingInfo[]): { title: string; html: string } {
  let title = draft.title
  let exclude = draft.heading

  if (!draft.heading && !title) {
    const inDraft = headings.filter((heading) => draft.nodes.includes(heading.node))
    const chosen = inDraft.find((heading) => CHAPTER_PATTERN.test(heading.text)) ?? inDraft[0] ?? null
    if (chosen) {
      title = chosen.text
      exclude = chosen.node
    }
  }

  const $wrapper = $('<div></div>')
  for (const node of draft.nodes) {
    if (node === exclude) continue
    $wrapper.append($(node).clone())
  }

  return { title: title.slice(0, 80), html: ($wrapper.html() ?? '').trim() }
}

/** 选择 EPUB 正文容器及其子内容。 */
function contentContainer(
  $: cheerio.CheerioAPI,
  $body: cheerio.Cheerio<DomNode>,
): cheerio.Cheerio<DomNode> {
  const children = $body.children().toArray()
  if (children.length === 1) {
    const only = children[0]!
    const tag = tagNameOf(only)
    if (tag === 'div' || tag === 'section' || tag === 'article') return $(only)
  }
  return $body
}

/**
 * 字体混淆（IDPF / Adobe）同样写在 encryption.xml 里，但书本身完全可以正常读。
 * 只认这几种算法的 `<EncryptionMethod>` 视为「无 DRM」。
 */
const FONT_OBFUSCATION_ALGORITHMS = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
  'http://www.idpf.org/2016/01/encryption',
])

/**
 * 只凭 encryption.xml 存在就判 DRM 会误伤大量无 DRM 的书（字体混淆）。
 * 只有出现字体混淆之外的加密算法（Adobe ADEPT、Apple FairPlay 等）才拒绝导入。
 */
function assertNoDrm(encryptionBytes: Uint8Array): void {
  const drmError = '这本 EPUB 带有 DRM 加密，无法解析。'
  const $enc = cheerio.load(decode(encryptionBytes), { xmlMode: true })
  // 不能按标签名选：真实文件里几乎都是带命名空间前缀的 `enc:EncryptionMethod`。
  // 统一按 `Algorithm` 属性收集，标签名怎么变都能认出来。
  const algorithms = $enc('*')
    .toArray()
    .map((element) => ($enc(element).attr('Algorithm') ?? '').trim())
    .filter(Boolean)
  // 认不出任何算法，或存在非字体混淆的算法：保守拒绝，别把加密书当明文解析。
  if (algorithms.length === 0 || algorithms.some((algorithm) => !FONT_OBFUSCATION_ALGORITHMS.has(algorithm))) {
    throw new Error(drmError)
  }
}

/** 解析EPUB。 */
export function parseEpub(buffer: Buffer, sourceName: string): ParsedBook {
  let files: Record<string, Uint8Array>
  let oversized = false
  try {
    let expandedBytes = 0
    files = unzipSync(new Uint8Array(buffer), {
      /** 解析 ZIP 条目时校验解压后的总大小限制。 */
      filter(file) {
        expandedBytes += file.originalSize
        if (expandedBytes > MAX_EPUB_TOTAL_BYTES) {
          oversized = true
          return false
        }
        // 单张超大资源先跳过；正文解析不依赖它。
        return file.originalSize <= MAX_EPUB_FILE_BYTES
      },
    })
  } catch (error) {
    throw new Error(`无法解压 EPUB：${error instanceof Error ? error.message : String(error)}`)
  }
  // 体积超限的提示必须放在 try 之外：放在里面会被上面的 catch 二次包装成
  // 「无法解压 EPUB：EPUB 解压后体积过大…」，既重复又误导（文件其实能解压，只是太大）。
  if (oversized) {
    throw new Error('EPUB 解压后体积过大，暂不支持导入。')
  }
  const encryptionBytes = files['META-INF/encryption.xml']
  if (encryptionBytes) {
    assertNoDrm(encryptionBytes)
  }
  const containerBytes = files['META-INF/container.xml']
  if (!containerBytes) throw new Error('EPUB 缺少 META-INF/container.xml')

  const $container = cheerio.load(decode(containerBytes), { xmlMode: true })
  const opfPath = $container('rootfile').attr('full-path')
  if (!opfPath) throw new Error('EPUB 的 container.xml 没有 rootfile')
  const opfBytes = files[opfPath]
  if (!opfBytes) throw new Error(`找不到 EPUB 的 OPF 文件：${opfPath}`)

  const $opf = cheerio.load(decode(opfBytes), { xmlMode: true })
  const title =
    $opf('metadata')
      .find('*')
      .filter((_, el) => {
        const name = (el as { name?: string }).name ?? ''
        return name === 'title' || name.endsWith(':title')
      })
      .first()
      .text()
      .trim() || path.basename(sourceName, path.extname(sourceName))
  const author = $opf('metadata')
    .find('*')
    .filter((_, el) => {
      const name = (el as { name?: string }).name ?? ''
      return name === 'creator' || name.endsWith(':creator')
    })
    .first()
    .text()
    .trim()

  const manifest = new Map<string, ManifestItem>()
  $opf('manifest')
    .find('item')
    .each((_, element) => {
      const item = $opf(element)
      const id = item.attr('id')
      const href = item.attr('href')
      if (id && href) {
        manifest.set(id, {
          href: resolveHref(opfPath, href),
          mediaType: (item.attr('media-type') ?? '').trim().toLowerCase(),
        })
      }
    })

  let coverHref = ''
  const coverMetaId = $opf('meta')
    .filter((_, element) => {
      const node = $opf(element)
      return (node.attr('name') ?? '').toLowerCase() === 'cover'
    })
    .first()
    .attr('content')
  if (coverMetaId) coverHref = manifest.get(coverMetaId)?.href ?? ''
  if (!coverHref) {
    $opf('manifest')
      .find('item')
      .each((_, element) => {
        const item = $opf(element)
        if (!coverHref && /(^|\s)cover-image(\s|$)/i.test(item.attr('properties') ?? '')) {
          const href = item.attr('href')
          if (href) coverHref = resolveHref(opfPath, href)
        }
      })
  }

  const spine: Array<{ idref: string; linear: boolean }> = []
  $opf('spine')
    .find('itemref')
    .each((_, element) => {
      const itemref = $opf(element)
      const idref = itemref.attr('idref')
      // `linear="no"` 是 EPUB 规范里的「非正文」标记（页封面、备注等），不能当章节。
      const linear = (itemref.attr('linear') ?? '').trim().toLowerCase() !== 'no'
      if (idref) spine.push({ idref, linear })
    })

  const htmlTargets: string[] = []
  for (const ref of spine) {
    if (!ref.linear) continue
    const item = manifest.get(ref.idref)
    // 只解析真正的 (X)HTML 文档：媒体类型缺失时按扩展名兜底，避免把图片/字体/CSS 当成正文。
    if (!item || !isHtmlDocument(item)) continue
    htmlTargets.push(item.href)
    if (htmlTargets.length >= MAX_DOCUMENTS) break
  }

  const targets = htmlTargets.length > 0 ? htmlTargets : fallbackHtmlTargets(files, coverHref)

  const imageBudget = { used: 0 }
const chapters: NewChapter[] = []
  let currentPartTitle: string | null = null
  let currentPartIndex: number | null = null
  let partCounter = 0

  let chaptersTruncated = false
  for (const target of targets) {
    if (chapters.length >= MAX_CHAPTERS) {
      chaptersTruncated = true
      break
    }
    const bytes = files[target]
    if (!bytes) continue

    const $ = cheerio.load(decode(bytes))
    $('script, style, nav, svg').remove()
    inlineImagesInPlace($, target, files, imageBudget)

    const $body = $('body').length > 0 ? $('body') : $.root()
    normalizeStructure($, $body)
    const $content = contentContainer($, $body)
    const headings = collectHeadings($, $content)
    const toc = looksLikeTocDocument($, $content, headings)
    const drafts = toc
      ? [
          {
            title:
              headings.find((heading) => /^(目\s*录(页)?|contents|table of contents)/i.test(heading.text))
                ?.text ?? '目录',
            heading:
              headings.find((heading) => /^(目\s*录(页)?|contents|table of contents)/i.test(heading.text))
                ?.node ?? null,
            nodes: $content.contents().toArray(),
          },
        ]
      : buildDrafts($, $content)

    for (const draft of drafts) {
      const { title: draftTitle, html } = draftHtml($, draft, headings)
      const fallback = `第 ${chapters.length + 1} 节`
      const title = draftTitle || fallback

      if (BACK_MATTER_PATTERN.test(title)) {
        currentPartTitle = null
        currentPartIndex = null
      }
      const isPart = PART_PATTERN.test(title)
      if (isPart) {
        partCounter += 1
        currentPartTitle = title
        currentPartIndex = partCounter
      }

      if (!html) continue
      const text = htmlToText(html)
      if (text.replace(/\s/g, '').length < 30) continue
      chapters.push({
        title,
        text,
        html: sanitizeChapterHtml(html),
        partTitle: isPart ? title : currentPartTitle,
        partIndex: currentPartIndex,
        isPart,
      })
      if (chapters.length >= MAX_CHAPTERS) {
        chaptersTruncated = true
        break
      }
    }
  }
  if (chaptersTruncated) {
    logWarn('epub', '章节数超过上限，后面的内容没有导入', { parsed: chapters.length, limit: MAX_CHAPTERS })
  }

  if (chapters.length === 0) throw new Error('这本 EPUB 里没有解析出可读的章节。')
  let cover: ParsedBook['cover']
  if (coverHref) {
    const bytes = files[coverHref]
    const extension = path.posix.extname(coverHref).toLowerCase()
    const mime = IMAGE_MIME[extension]
    if (bytes && mime && bytes.byteLength <= 8 * 1024 * 1024) {
      cover = { data: bytes, mime, extension }
    }
  }
  return { title: title || path.basename(sourceName), author, chapters, ...(cover ? { cover } : {}) }
}
