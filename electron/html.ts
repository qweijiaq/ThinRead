import * as cheerio from 'cheerio'
import sanitizeHtml from 'sanitize-html'

/**
 * MathML 常用标签：净化白名单缺 `math` 会把整块公式连标签吃掉、只剩散落文本，
 * 触发排版完整性校验的「内容丢失」误杀（EPUB/学术书的公式段几乎全是 MathML）。
 * 只放布局/内容类标签；`maction`（可执行动作）、`script` 一类不进白名单，
 * 未知/危险标签仍会被剥掉，净化后 `<math>` 内只剩 MathML 结构。
 */
const MATHML_TAGS = [
  'math', 'semantics', 'annotation-xml',
  'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext', 'mspace', 'msline',
  'mfrac', 'msqrt', 'mroot', 'msub', 'msup', 'msubsup', 'mmultiscripts',
  'munder', 'mover', 'munderover', 'mprescripts', 'none',
  'mstyle', 'mpadded', 'mphantom', 'menclose', 'merror', 'mfenced',
  'mtable', 'mtr', 'mtd', 'mlabeledtr',
]

const MATHML_ATTRS = [
  // 数学语义类属性：都是枚举/长度/布尔值，不含 URL 或事件处理器。
  'display', 'dir', 'mathvariant', 'mathsize', 'mathcolor', 'mathbackground',
  'scriptlevel', 'displaystyle', 'scriptminsize', 'scriptsizemultiplier',
  'stretchy', 'fence', 'separator', 'lspace', 'rspace', 'minsize', 'maxsize',
  'largeop', 'symmetric', 'accent', 'accentunder', 'form', 'linethickness',
  'width', 'height', 'depth', 'voffset', 'hoffset', 'position', 'translate',
  'columnalign', 'columnspacing', 'columnlines', 'rowalign', 'rowspacing',
  'rowlines', 'groupalign', 'framespacing', 'frame', 'equalrows', 'equalcolumns',
  'align', 'alignmentscope', 'side', 'notation', 'edge', 'insets', 'valign',
  'encoding', 'definitionURL', 'cd', 'name', 'format',
]

const ALLOWED_TAGS = [
  'p', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li',
  'em', 'strong', 'i', 'b', 'u', 's', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'figure', 'figcaption', 'img', 'aside', 'sup', 'sub', 'code', 'pre', 'dl', 'dt', 'dd',
  ...MATHML_TAGS,
]

/** 白名单转成 sanitize-html 需要的 Record（标签名 → 允许属性列表）。 */
const MATHML_ALLOWED_ATTRIBUTES: Record<string, string[]> = Object.fromEntries(
  MATHML_TAGS.map((tag) => [tag, [...MATHML_ATTRS, ...(tag === 'math' ? ['xmlns', 'alt', 'title'] : [])]]),
)

/**
 * `<a>` 被改写成 `<span title=href>` 后，`allowedSchemes` 就不再作用于它（span 没有 href），
 * 所以这里自己挡掉 `javascript:` / `data:` 之类的伪协议；相对路径和锚点照常保留。
 */
function safeLinkTitle(href: string | undefined): string {
  const value = (href ?? '').trim()
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)
  if (!scheme) return value
  const name = scheme[1]!.toLowerCase()
  return name === 'http' || name === 'https' || name === 'mailto' ? value : ''
}

/** 清理章节 HTML 并保留白名单结构与样式。 */
export function sanitizeChapterHtml(html: string): string {
  return normalizePreCode(sanitizeHtml(convertAlignAttributes(html), {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      img: ['src', 'alt', 'title', 'data-img-id', 'data-image-understood'],
      aside: ['data-image-understanding', 'data-code-understanding'],
      pre: ['data-code-understood'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
      ol: ['start', 'type'],
      li: ['value'],
      // transformTags 会把 <a> 改写成 <span class="epub-inline-link" title=href>；
      // 这里保留该 span 的 class/title，让「已净化过的 html 再净化一次」幂等。
      span: ['class', 'title'],
      // MathML：布局/语义属性放行，style/on*/href 等仍会被剥掉。
      ...MATHML_ALLOWED_ATTRIBUTES,
    },
    allowedClasses: {
      '*': [
        'center',
        'right',
        'text-center',
        'text-right',
        'caption',
        'image-caption',
        'image-understanding',
        'image-understanding-label',
        'code-understanding',
        'code-understanding-label',
        'epub-inline-link',
        /^language-/,
        /^lang-/,
      ],
    },
    allowedSchemes: ['data', 'http', 'https', 'mailto'],
    transformTags: {
      /** 清理章节链接属性并生成安全的外链标签。 */
      a: (_tagName, attribs) => {
        const title = safeLinkTitle(attribs.href)
        const out: Record<string, string> = { class: 'epub-inline-link' }
        if (title) out.title = title
        return { tagName: 'span', attribs: out }
      },
    },
  }))
}

/**
 * 有些 EPUB 会把代码的每个 token 包成独立的 <code>。渲染层会再包代码块，
 * 如果只替换第一个 code，整段代码会被插进入一遍，造成重复。
 * 导入和 AI 排版时先把这种 pre 压成一个 code，保留文本和语言 class。
 */
function normalizePreCode(html: string): string {
  const $ = cheerio.load(`<div id="__normalize_root">${html}</div>`)
  const root = $('#__normalize_root')
  root.find('pre').each((_, element) => {
    const pre = $(element)
    const codes = pre.find('code')
    if (codes.length === 0) return
    const mixed = codes.length > 1 || pre.contents().length > 1
    if (!mixed) return
    const languageClasses = [
      ...new Set(
        codes
          .toArray()
          .flatMap((code) => ($(code).attr('class') ?? '').split(/\s+/))
          .filter((name) => name.startsWith('language-') || name.startsWith('lang-')),
      ),
    ]
    // `<pre>` 里的换行常用 `<br>` 表示（EPUB / 网页导出），`pre.text()` 只取文本节点会把整段代码
    // 压成一行；先克隆一份把 `<br>` 换成换行符再取文本。
    const plain = pre.clone()
    plain.find('br').replaceWith('\n')
    const code = $('<code></code>').text(plain.text())
    if (languageClasses.length > 0) code.attr('class', languageClasses.join(' '))
    pre.empty().append(code)
  })
  return root.html() ?? html
}

/** 模型和旧 EPUB 常用 style/align 表示居中；清洗前转成语义 class，避免样式被丢掉。 */
function convertAlignAttributes(html: string): string {
  const $ = cheerio.load(html)
  $('[style], [align]').each((_, element) => {
    const node = $(element)
    const style = (node.attr('style') ?? '').toLowerCase()
    const alignAttr = (node.attr('align') ?? '').toLowerCase()
    const align =
      /text-align\s*:\s*(center|right)/.exec(style)?.[1] ??
      (alignAttr === 'center' || alignAttr === 'right' ? alignAttr : null)
    if (!align) return
    const classes = new Set((node.attr('class') ?? '').split(/\s+/).filter(Boolean))
    classes.add(align)
    node.attr('class', [...classes].join(' '))
  })
  return $('body').html() ?? $.html()
}

/** 将 HTML 转换为去除脚本样式的纯文本。 */
export function htmlToText(html: string): string {
  const $ = cheerio.load(html)
  $('script, style, nav, svg').remove()
  $('br').replaceWith('\n')
  $('p, div, section, article, h1, h2, h3, h4, h5, h6, li, blockquote, tr, figcaption, dt, dd, pre').each((_, element) => {
    $(element).append('\n')
  })
  return $('body')
    .text()
    // `&nbsp;` 解码出的 U+00A0 与全角空格 U+3000 先归一成普通空格：原 `.replace(/ /g, ' ')`
    // 两侧都是 ASCII 空格（空操作），而 NBSP 不属于 `[ \t]`，后面的空白清理永远命中不到它。
    .replace(/[\u00a0\u3000]/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 匹配前统一剔除的空白与标点（含全角括号、引号、书名号等）。 */
const MATCH_NOISE = /[\s　“”"'‘’「」『』（）()【】\[\]…—–\-·、，,。.；;：:！!？?《》<>]/g

/** 规范化用于匹配：小写并一次扫描剔除空白和标点，减少长段落多次正则遍历。 */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(MATCH_NOISE, '')
}

/**
 * 把每张图片的 src 换成 `data-img-id` 占位，避免把几 MB 的 data URL 发给模型。
 * 外链/相对路径图片同样登记并去掉 src —— 它们不会发给模型，但必须能被
 * `restoreDataImages` 原样回填；原来这里的 `node.remove()` 会把外链图片在 AI 排版后永久删掉。
 */
export function extractDataImages(html: string): { html: string; images: Map<string, string> } {
  const $ = cheerio.load(html)
  const images = new Map<string, string>()
  let index = 0
  $('img').each((_, element) => {
    const node = $(element)
    const src = (node.attr('src') ?? '').trim()
    if (!src) {
      node.remove()
      return
    }
    const id = String(index++)
    images.set(id, src)
    node.attr('data-img-id', id)
    node.removeAttr('src')
  })
  return { html: $('body').html() ?? $.html(), images }
}

/** 还原图片；模型新插入的图片没有 id，直接移除，避免加载外部资源。 */
export function restoreDataImages(html: string, images: Map<string, string>): string {
  const $ = cheerio.load(html)
  $('img').each((_, element) => {
    const node = $(element)
    const id = node.attr('data-img-id')
    if (id === undefined) {
      node.remove()
      return
    }
    const src = images.get(id)
    if (src) node.attr('src', src)
    else node.remove()
    node.removeAttr('data-img-id')
  })
  return $('body').html() ?? $.html()
}

const FORMAT_DECORATIVE_IMAGE =
  /logo|icon|二维码|qr\s*code|装饰|divider|spacer|bullet|tracking|pixel|watermark|水印|占位/i

const FORMAT_SYMBOL_PREFIX = /^[¡•■□◆◇●○▪▫·\-–—]+\s*/

const FORMAT_INLINE_BULLET = /(^|[\n\r\t ])[¡•■□◆◇●○▪▫][ \t]+/g

/** 去除格式列表符号。 */
function stripFormatBullets(value: string): string {
  return value.replace(FORMAT_INLINE_BULLET, '$1').replace(/[ \t]{2,}/g, ' ')
}

/** 估算图片 data URL 的字节大小。 */
function imageBytes(src: string): number {
  if (!src.startsWith('data:')) return Number.POSITIVE_INFINITY
  const comma = src.indexOf(',')
  if (comma < 0) return 0
  return Math.floor(((src.length - comma - 1) * 3) / 4)
}

/** 真正的罗马数码（含合法重复与减法写法），用来把 `iv`/`xii` 和 `mill`/`did` 这类单词区分开。 */
const ROMAN_PAGE_NUMBER = /^m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i

/** 页码量级的纯数字：`12`、`204` 是页码，`2024`、`15000` 更可能是年份/金额，不能当噪声删。 */
const MAX_PAGE_NUMBER_VALUE = 999

/** 判断格式噪声文本。 */
function isFormatNoiseText(value: string): boolean {
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) return true
  // 纯数字段落原先按 `^\d{1,4}$` 一律删除，年份（`2024`）与金额也被当成页码；
  // 现在只认页码量级（≤999），更长的数字保留。
  if (/^\d{1,4}$/.test(text) && Number(text) <= MAX_PAGE_NUMBER_VALUE) return true
  // 原先 `^[ivxlcdm]{1,5}$` 会命中 "mill"/"did"/"ill"/"clim"/"vid" 这类合法短词并直接删掉正文；
  // 现在要求整串是合法罗马数码，"iv"/"xii"/"MMXXIV" 仍按页码处理。
  if (text.length <= 8 && ROMAN_PAGE_NUMBER.test(text)) return true
  if (/^[\p{P}\p{S}\s]+$/u.test(text) && text.length <= 20) return true
  return false
}

/**
 * 清理 PDF/EPUB 导入后常见的排版噪声：装饰图、小图标、项目符号、页码和空容器。
 * 在送给 AI 排版前和 AI 返回后都跑一遍，避免模型漏删。
 */
export function cleanFormatHtml(html: string): string {
  const $ = cheerio.load(`<div id="__format_clean_root">${html}</div>`)
  const root = $('#__format_clean_root')

  root.find('img').each((_, element) => {
    const node = $(element)
    const src = (node.attr('src') ?? '').trim()
    const alt = `${node.attr('alt') ?? ''} ${node.attr('title') ?? ''}`
    const width = Number(node.attr('width') ?? 0)
    const height = Number(node.attr('height') ?? 0)
    if (!src) {
      node.remove()
      return
    }
    if (FORMAT_DECORATIVE_IMAGE.test(alt)) {
      node.remove()
      return
    }
    if (imageBytes(src) < 1200 || (width > 0 && width < 80) || (height > 0 && height < 80)) {
      node.remove()
    }
  })

  root.find('p, li, td, th, figcaption, blockquote, h1, h2, h3, h4, h5, h6').each((_, element) => {
    const node = $(element)
    node.contents().each((__, child) => {
      if (child.type !== 'text') return
      const original = $(child).text()
      const cleaned = stripFormatBullets(original)
      // 直接改文本节点的 data：`replaceWith(string)` 会按 HTML 解析，把已解码的 `&lt;img …&gt;`
      // 还原成真标签（本函数在 AI 返回路径上跑在 sanitizeChapterHtml 之后），也会拆散 <pre> 里的空白。
      if (cleaned !== original) child.data = cleaned
    })
  })

  root.find('li').each((_, element) => {
    const node = $(element)
    // 只改第一个文本子节点：`node.text(...)` 会重写整个 li，把 <em>/<strong>/<img> 和嵌套列表一起抹掉。
    const first = node.contents().first()
    const child = first[0]
    if (!child || child.type !== 'text') return
    const text = first.text()
    const cleaned = text.replace(FORMAT_SYMBOL_PREFIX, '')
    // 同上：写文本节点而不是重新解析 HTML，避免把转义文本还原成标签。
    if (cleaned !== text) child.data = cleaned
  })

  root.find('p, div, li, figcaption, h1, h2, h3, h4, h5, h6').each((_, element) => {
    const node = $(element)
    if (node.children().length > 0) return
    const text = node.text().replace(/\s+/g, ' ').trim()
    if (isFormatNoiseText(text)) node.remove()
  })

  root.find('ul, ol').each((_, element) => {
    const node = $(element)
    if (node.children('li').length === 0) node.remove()
  })
  root.find('figure').each((_, element) => {
    const node = $(element)
    const hasImage = node.find('img').length > 0
    const caption = node.find('figcaption').text().trim()
    if (!hasImage && caption.length < 2) node.remove()
  })

  return root.html() ?? html
}


/** 去掉阅读器在 DOM 上临时加的按钮和代码高亮包装，保存用户编辑后的正文。 */
export function stripEditorArtifacts(html: string): string {
  const $ = cheerio.load(`<div id="__editor_root">${html}</div>`)
  const root = $('#__editor_root')
  root.find('.reader-image-actions, .code-block-head, .code-block-actions, button').remove()
  root.find('.reader-image-wrap').each((_, element) => {
    const node = $(element)
    const img = node.find('img').first()
    if (img.length > 0) node.replaceWith(img)
    else node.remove()
  })
  root.find('.code-block').each((_, element) => {
    const node = $(element)
    const pre = node.find('pre').first()
    if (pre.length > 0) node.replaceWith(pre)
    else node.remove()
  })
  root.find('[contenteditable], [spellcheck]').each((_, element) => {
    const node = $(element)
    node.removeAttr('contenteditable')
    node.removeAttr('spellcheck')
  })
  return root.html() ?? html
}
