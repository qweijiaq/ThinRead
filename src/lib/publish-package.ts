import { strToU8, zip } from 'fflate'

import { bookDescription, buildBookBlogHtml } from './blog-export.js'
import { apaCitation, bibtexCitation, risCitation } from './citations.js'
import { escapeHtml } from './escape-html.js'
import { t } from './i18n.js'
import type { PublishCoverStyle } from './publish-cover.js'

/** 一张要内联进分享页的插图（已在主进程压缩成 data URL）。 */
export interface PublishIllustrationInput {
  dataUrl: string
  alt?: string
  caption?: string
  chapterTitle?: string
}

export interface PublishPackageInput {
  bookTitle: string
  author: string
  title: string
  markdown: string
  description: string
  date: string
  coverDataUrl: string
  includeCover: boolean
  includeMarkdown: boolean
  coverStyle?: PublishCoverStyle
  /** 分享页插图（按用户调序后的顺序内联到正文末尾的「插图」节）。 */
  illustrations?: PublishIllustrationInput[]
  /** 内联插图总预算（解码后字节）；默认 3MB。超预算抛错阻止导出。 */
  illustrationBudgetBytes?: number
}

export interface PublishPackage {
  archive: Uint8Array
  fileName: string
  entries: string[]
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

/** 分享页内联插图的默认总预算（压缩后字节，即 base64 还原后的图片体积）。 */
export const DEFAULT_ILLUSTRATION_BUDGET_BYTES = 3 * 1024 * 1024
/** 允许内联的图片 MIME：与选图管线产出的集合一致，挡住混进发布包的任意 data URL。 */
const ILLUSTRATION_MIME = /^data:image\/(png|jpeg|jpg|webp|gif)(?:;[^,;]*)*;base64,/i

/** 解码后的字节数：base64 每 4 字符 3 字节，尾部 `=` 各减 1。非法输入返回 null。 */
function decodedByteLength(dataUrl: string): number | null {
  const match = ILLUSTRATION_MIME.exec(dataUrl)
  if (!match) return null
  const payload = dataUrl.slice(match[0].length).replace(/\s+/g, '')
  if (!payload || !BASE64_PATTERN.test(payload) || payload.length % 4 !== 0) return null
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
  return Math.floor((payload.length * 3) / 4) - padding
}

/** 将字节数格式化为 MB 文本。 */
function formatMb(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1)
}

/**
 * 插图节 HTML：追加在正文末尾（`</article>` 前）。
 *
 * 位置方案的取舍：成书正文 Markdown 由 AI 生成，不含图片占位符，逐图对齐到「正文适当位置」
 * 没有可靠的锚点可依据；而用户已在弹窗里手动勾选并调过顺序，「按调序追加一节」是既符合
 * 所见即所得（列表顺序 = 页面顺序）又可解释的实现。样式内联进片段，不动 blog-export 的模板。
 */
function illustrationsSection(
  illustrations: PublishIllustrationInput[],
  budgetBytes: number,
): string {
  const figures: string[] = []
  let total = 0
  for (const item of illustrations) {
    const size = decodedByteLength(item.dataUrl)
    if (size === null) throw new Error(t('有一张插图数据无效，请重新选择插图后再导出。'))
    total += size
    if (total > budgetBytes) {
      throw new Error(
        t('插图压缩后共约 {size} MB，超过 {budget} MB 预算，请减少图片或调高预算。')
            .replace('{size}', formatMb(total))
            .replace('{budget}', formatMb(budgetBytes)),
        )
    }
    const captionParts = [item.caption?.trim() || item.alt?.trim() || '', item.chapterTitle?.trim() ? t('出自《{chapter}》').replace('{chapter}', item.chapterTitle.trim()) : ''].filter(Boolean)
    const alt = escapeHtml(item.alt?.trim() || item.caption?.trim() || t('插图'))
    const figcaption = captionParts.length
      ? `<figcaption>${escapeHtml(captionParts.join(' · '))}</figcaption>`
      : ''
    figures.push(
      `<figure><img src="${escapeHtml(item.dataUrl.trim())}" alt="${alt}" loading="lazy" />${figcaption}</figure>`,
    )
  }
  return [
    '<style>',
    '.publish-illustrations{margin:2.6em 0 0}',
    '.publish-illustrations h2{margin-top:0}',
    '.publish-illustrations figure{margin:1.6em 0}',
    '.publish-illustrations img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:12px}',
    '.publish-illustrations figcaption{margin-top:.5em;color:var(--muted);font-family:"PingFang SC","Noto Sans CJK SC",sans-serif;font-size:13px}',
    '</style>',
    '<section class="publish-illustrations">',
    `<h2>${escapeHtml(t('插图'))}</h2>`,
    ...figures,
    '</section>',
  ].join('')
}

/**
 * 兜底摘要长度上限。
 *
 * `index.html` 的 `<meta name="description">` / OG 描述与 `metadata.json` 的 `description`
 * 描述的是同一份内容，必须逐字一致，否则下游校验或「导入发布包再发布」会对不上。
 * 以前两处各算一遍：HTML 走 `blog-export` 内部默认的 150，metadata.json 用 300，
 * 同一份包里出现两条不同长度的摘要。取 200：Open Graph 描述的推荐安全长度约 200 字符，
 * 300 会被多数抓取方静默截断。
 */
const DESCRIPTION_MAX = 200

/**
 * 把封面的 data URL 解成 PNG 字节。不能直接 `atob`：
 * 1) 非 base64 的 data URL（`data:image/svg+xml,...`、被截断的串）会让 `atob` 抛 DOMException，
 *    用户看到的是不可读的英文技术错误；
 * 2) `data:image/png;base64,`（payload 为空）会静默解出空串，写出 0 字节的 cover.png，
 *    产出封面损坏的发布包且无人察觉。
 */
function decodeCover(coverDataUrl: string): Uint8Array {
  const match = /^data:image\/([a-z0-9.+-]+);base64,(.*)$/is.exec(coverDataUrl.trim())
  const payload = (match?.[2] ?? '').replace(/\s+/g, '')
  if (!match || !BASE64_PATTERN.test(payload) || payload.length % 4 !== 0) {
    throw new Error(t('封面数据无效，请重新生成封面后再导出。'))
  }
  const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
  if (bytes.byteLength === 0) throw new Error(t('封面数据无效，请重新生成封面后再导出。'))
  return bytes
}

/**
 * `safeName` 的结果会拼成 `pkg.fileName` 并交给 `bridge.saveBinary` 真正落盘。
 * 除了路径分隔符与保留字符，还必须过滤控制字符（`\n`/`\r`/`\0`，从网页剪藏与微信读书
 * 导入的标题里可能出现），并在截断**之后**再去掉首尾空格与结尾的点：`slice(0, 70)` 可能
 * 正好落在空格上，macOS（及共享目录/SMB）会直接把这种文件名判为无效，保存对话框报错且原因难查。
 */
function safeName(value: string): string {
  const base = value
    .replace(/[\\/:*?"<>|#%{}]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70)
    .replace(/[\s.]+$/, '')
    .trim()
  return base || 'reading-notes'
}

/** 生成发布包说明文档内容。 */
function readme(input: PublishPackageInput, illustrationCount = 0): string {
  return [
    // 整句一个 key：分成 `《`/`》`/`读书笔记发布包` 三段翻译，英文拼接后是
    // `“Dune”Reading notes package`（右引号和单词之间没有空格），也无法处理语序差异。
    t('《{title}》读书笔记发布包').replace('{title}', input.bookTitle),
    '',
    t('把整个文件夹上传到任意静态托管即可（GitHub Pages、Netlify、Vercel、Cloudflare Pages 等）。'),
    t('index.html 是文章首页；cover.png 同时用作页面封面和 Open Graph 图片。'),
    illustrationCount > 0
      ? t('页面末尾的「插图」节内联了 {count} 张已压缩图片，不依赖外部资源。').replace('{count}', String(illustrationCount))
      : '',
    t('citation.bib / citation.ris / citation.txt 提供 BibTeX、RIS 和 APA 引用。'),
    input.includeMarkdown ? t('notes.md 是未套版式的 Markdown 原稿，方便再编辑。') : '',
    t('页面不依赖外部字体、脚本或图片，可以直接离线打开。'),
  ]
    .filter(Boolean)
    .join('\n')
}

/** 生成可上传的发布包；封面和 HTML 都在本地生成，不访问外部服务。Mermaid 图表会内联为 SVG。 */
export async function buildPublishPackage(input: PublishPackageInput): Promise<PublishPackage> {
  const articleTitle = input.title.trim() || input.bookTitle
  const coverSrc = input.includeCover ? 'cover.png' : undefined
  // 摘要只算一次，HTML 与 metadata.json 共用：两处各算一遍会得到不同长度的两条描述。
  const description = input.description.trim() || bookDescription(input.markdown, DESCRIPTION_MAX)
  const html = await buildBookBlogHtml({
    bookTitle: articleTitle,
    author: input.author,
    markdown: input.markdown,
    date: input.date,
    description,
    coverSrc,
  })
  // 插图节插在正文末尾（`</article>` 前）。notes.md 走原始 markdown，PDF 走各自的导出通道：
  // 插图只影响 index.html，其余产物保持原行为。
  const illustrations = (input.illustrations ?? []).filter((item) => item.dataUrl.trim())
  let pageHtml = html
  if (illustrations.length > 0) {
    const budget = input.illustrationBudgetBytes ?? DEFAULT_ILLUSTRATION_BUDGET_BYTES
    const section = illustrationsSection(illustrations, budget)
    pageHtml = html.replace('</article>', `${section}</article>`)
  }
  const files: Record<string, Uint8Array> = {
    'index.html': strToU8(pageHtml),
    'README.txt': strToU8(readme(input, illustrations.length)),
    'metadata.json': strToU8(
      JSON.stringify(
        {
          title: articleTitle,
          author: input.author,
          description,
          date: input.date,
          source: t('页边 ThinRead'),
          cover: coverSrc ?? null,
          coverStyle: input.coverStyle ?? 'paper',
          ...(illustrations.length > 0 ? { illustrations: illustrations.length } : {}),
        },
        null,
        2,
      ),
    ),
  }
  if (input.includeCover) {
    if (!input.coverDataUrl) throw new Error(t('封面还没有生成完成，请稍等。'))
    files['cover.png'] = decodeCover(input.coverDataUrl)
  }
  const citation = { title: input.bookTitle, author: input.author, date: input.date }
  files['citation.bib'] = strToU8(bibtexCitation(citation))
  files['citation.ris'] = strToU8(risCitation(citation))
  files['citation.txt'] = strToU8(`${apaCitation(citation)}\n`)
  if (input.includeMarkdown) files['notes.md'] = strToU8(input.markdown)
  // fflate 的 zipSync 会在压缩期间一直占住渲染主线程；发布包含内联插图时可能有数 MB，
  // 改用异步 zip 让压缩跑在 worker 中，导出弹窗的进度动画不会冻结。
  const archive = await new Promise<Uint8Array>((resolve, reject) => {
    zip(files, { level: 6 }, (error, data) => {
      if (error) reject(error)
      else resolve(data)
    })
  })
  return {
    archive,
    fileName: `${safeName(articleTitle)} ${t('发布包')}.zip`,
    entries: Object.keys(files),
  }
}
