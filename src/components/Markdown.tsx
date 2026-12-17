import { Button } from './Controls.js'
import {
  isValidElement,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactElement,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { CodeBlock } from './CodeBlock.js'

interface MarkdownProps {
  text: string
  onWikiLink?(title: string): void
}

const WIKI_LINK_PREFIX = '#wiki:'

/** 笔记里可能出现 `#%zz`、`#100%` 这类非法转义；解码失败时不能用 URIError 打断整篇渲染。 */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * 标题锚点 slug。
 * `src/components/Markdown.tsx` 给 h1~h6 生成 id 用它，`ManualView` 的目录跳转也用它，
 * 两边必须是同一个函数，否则「目录能点、点了没反应」。
 * 规则：去掉行内标记符号 → 空白与标点折叠成 `-` → 去掉首尾 `-`；英文统一小写。
 */
export function headingSlug(text: string): string {
  const slug = text
    .replace(/[`*_~[\]()#!>]+/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'section'
}

/** 把一段纯文本（不含代码）里的 wiki 链接换成标准 Markdown 链接；支持 `[[标题|别名]]`。 */
function replaceWikiLinks(chunk: string): string {
  return chunk.replace(/\[\[([^\]\n]+)\]\]/g, (match, inner: string) => {
    const [rawTitle, ...aliasParts] = inner.split('|')
    const title = (rawTitle ?? '').trim()
    if (!title) return match
    const alias = aliasParts.join('|').trim()
    return `[${alias || title}](${WIKI_LINK_PREFIX}${encodeURIComponent(title)})`
  })
}

/** 行内代码（`` `...` ``）原样保留，只处理它两侧的文字。 */
function replaceOutsideInlineCode(line: string): string {
  let result = ''
  let last = 0
  for (const match of line.matchAll(/`+[^`]*`+/g)) {
    const start = match.index ?? 0
    result += replaceWikiLinks(line.slice(last, start))
    result += match[0]
    last = start + match[0].length
  }
  return result + replaceWikiLinks(line.slice(last))
}

/**
 * 预处理 `[[wiki]]` 链接。
 * 逐行处理并跳过围栏代码块（``` / ~~~）与行内代码：本应用的正文大量来自网页、微信读书、
 * Readwise、Kindle 剪藏，代码示例里出现 `[[ ]]`（Rust/PHP/模板语法）很常见；旧实现
 * 对整篇原文做正则替换，会把这些代码悄悄改写成 `[title](#wiki:...)` 链接，属于内容失真。
 */
function preprocess(text: string): string {
  let inFence = false
  let fenceMarker = ''
  return text
    .split('\n')
    .map((line) => {
      const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)
      if (fence) {
        const marker = fence[1]!
        if (!inFence) {
          inFence = true
          fenceMarker = marker
        } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) {
          inFence = false
          fenceMarker = ''
        }
        return line
      }
      return inFence ? line : replaceOutsideInlineCode(line)
    })
    .join('\n')
}

/** 递归提取 React 节点中的纯文本。 */
function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => nodeText(child)).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children)
  return ''
}

type CodeElementProps = { className?: string; children?: ReactNode }

/**
 * 取 `<pre>` 里包着的 `<code>` 元素。
 * react-markdown 在 `<pre>` 的子节点里可能给元素、也可能给数组（混进空白文本节点等）；
 * 只认「单个元素」会让 mermaid 块和语言类名一起失效（退化成没有语言的普通代码块），
 * 所以这里统一归一化成数组再找第一个元素子节点，`mermaidSource` 与 `pre` 分支共用。
 */
function preCodeElement(children: ReactNode): ReactElement<CodeElementProps> | null {
  for (const child of Array.isArray(children) ? children : [children]) {
    if (isValidElement<CodeElementProps>(child)) return child
  }
  return null
}

/** 从 `<pre>` 里识别 mermaid 代码块，返回原始语法。 */
function mermaidSource(code: ReactElement<CodeElementProps> | null): string | null {
  if (!code) return null
  const className = code.props.className ?? ''
  if (!className.split(/\s+/).includes('language-mermaid')) return null
  return nodeText(code.props.children)
}

/**
 * Mermaid 允许保留的绘图元素（小写比较）。
 * 白名单外的一律连子树一起丢掉：`script`、`iframe`、`object` 之类的活动内容因此进不来。
 */
const SVG_ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'marker',
  'symbol',
  'use',
  'switch',
  'a',
  'title',
  'desc',
  'style',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textpath',
  'clippath',
  'lineargradient',
  'radialgradient',
  'stop',
  'pattern',
  'mask',
  'image',
  'filter',
  'feblend',
  'fecolormatrix',
  'fecomponenttransfer',
  'fecomposite',
  'fedropshadow',
  'feflood',
  'fefunca',
  'fefuncb',
  'fefuncg',
  'fefuncr',
  'fegaussianblur',
  'femerge',
  'femergenode',
  'femorphology',
  'feoffset',
  'feturbulence',
  'fedisplacementmap',
  'fedistantlight',
  'fepointlight',
  'fespotlight',
  'fespecularlighting',
])

/** `foreignObject` 里只保留纯排版标签，且属性全部剥掉（htmlLabels:false 时 mermaid 不会用它）。 */
const FOREIGN_HTML_ELEMENTS = new Set([
  'p',
  'span',
  'div',
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  'code',
  'pre',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'small',
  'sub',
  'sup',
  'blockquote',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
])

/** 去掉事件处理器和伪协议；`href` 只允许同文档引用或内联图片。 */
function scrubAttributes(element: Element): void {
  for (const attribute of [...element.attributes]) {
    const name = attribute.name.toLowerCase()
    if (name.startsWith('on')) {
      element.removeAttributeNode(attribute)
      continue
    }
    const value = attribute.value.replace(/[\u0000-\u0020]+/g, '').toLowerCase()
    if (value.startsWith('javascript:') || value.startsWith('vbscript:') || value.includes('data:text/html')) {
      element.removeAttributeNode(attribute)
      continue
    }
    if ((name === 'href' || name === 'xlink:href') && !value.startsWith('#') && !value.startsWith('data:image/')) {
      element.removeAttributeNode(attribute)
    }
  }
}

/** 清理 DOM 树中不安全或不需要的节点与属性。 */
function scrubTree(node: Element, insideForeignObject: boolean): void {
  for (const child of [...node.children]) {
    const tag = child.localName.toLowerCase()
    if (insideForeignObject) {
      if (!FOREIGN_HTML_ELEMENTS.has(tag)) {
        child.remove()
        continue
      }
      for (const attribute of [...child.attributes]) child.removeAttributeNode(attribute)
      scrubTree(child, true)
      continue
    }
    if (tag === 'foreignobject') {
      scrubAttributes(child)
      scrubTree(child, true)
      continue
    }
    if (!SVG_ELEMENTS.has(tag)) {
      child.remove()
      continue
    }
    scrubAttributes(child)
    scrubTree(child, false)
  }
}

/**
 * mermaid 侧已设 `securityLevel: 'strict'` + `htmlLabels: false`，这里再做一层纵深防御：
 * 图表语法来自用户笔记和外部导入内容，只看第三方库的配置无法兜住它的 SVG XSS 绕过；
 * 而渲染层 XSS 可以直接调用 `window.bridge`（写文件、发起计费的 AI 调用）。
 * 在惰性文档里解析（不执行任何脚本），按白名单清洗后再交给 DOM，不经过 innerHTML。
 * 对外 `export` 只是为了让验证脚本/单测能驱动真实实现（曾经用 Electron 真渲染进程跑过
 * 良性 / 恶意 / `foreignObject` 三类输入的断言），组件内部没有别的调用方。
 */
export function sanitizeMermaidSvg(svg: string): Element | null {
  if (typeof DOMParser === 'undefined') return null
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
  if (parsed.querySelector('parsererror')) return null
  const root = parsed.documentElement
  if (!root || root.localName.toLowerCase() !== 'svg') return null
  scrubAttributes(root)
  scrubTree(root, false)
  return root
}

/**
 * 当前的 `<html>` class（主题就是通过它切换的，见 `public/theme-init.js` 与 `useReaderStyle`）。
 *
 * 图表的配色来自 `renderMermaidSvg` → `currentThemeVariables()` 读到的 CSS 变量，也就是说
 * 渲染结果与主题绑定；只依赖 `source` 的话，切到夜间主题后已渲染的 SVG 仍是旧配色
 * （深色页面上留一块浅色图）。这里把 class 变化也纳入依赖，主题一变就重渲染。
 */
function useThemeClass(): string {
  // 惰性初值（而不是 ''）：首次渲染就拿当前 class，订阅时的 `sync()` 因此是空操作，
  // 不会在挂载后因为「'' → 真值」多触发一次图表渲染。
  const [themeClass, setThemeClass] = useState(() =>
    typeof document === 'undefined' ? '' : document.documentElement.className,
  )
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const root = document.documentElement
    /** 同步阅读主题类名到根元素。 */
    const sync = (): void => setThemeClass(root.className)
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])
  return themeClass
}

/**
 * 异步加载 mermaid，避免把图表引擎塞进首屏包。
 * 渲染完成前（以及渲染失败时）显示原始代码块，导出的静态 HTML 也复用同一份回退标记。
 */
function MermaidDiagram({ source }: { source: string }): JSX.Element {
  const [svg, setSvg] = useState('')
  /** 清洗后拿不到可用 SVG（解析失败、根节点不是 svg）时回退到代码块，而不是留一块空白。 */
  const [unusable, setUnusable] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const themeClass = useThemeClass()

  useEffect(() => {
    let cancelled = false
    setSvg('')
    // 换了源码（或主题）就重新给清洗后的结果一次机会，否则上一张图清洗失败会把后面所有图
    // 都锁在代码块形态。
    setUnusable(false)
    void import('../lib/mermaid.js')
      .then(({ renderMermaidSvg }) => renderMermaidSvg(source))
      .then((next) => {
        if (!cancelled) setSvg(next)
      })
      .catch(() => {
        // 解析失败时保留代码块，不打断整篇笔记的阅读。
      })
    return () => {
      cancelled = true
    }
    // themeClass 参与依赖：主题色变了必须重新生成 SVG（`currentThemeVariables()` 读的是 CSS 变量）。
  }, [source, themeClass])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    container.replaceChildren()
    const sanitized = svg ? sanitizeMermaidSvg(svg) : null
    if (!sanitized) {
      setUnusable(true)
      return
    }
    setUnusable(false)
    // importNode 把清洗过的节点搬进当前文档：全程走 DOM API，不再把字符串当 HTML 解析。
    container.appendChild(document.importNode(sanitized, true))
  }, [svg])

  if (!svg || unusable) {
    return (
      <pre>
        <code className="language-mermaid">{source}</code>
      </pre>
    )
  }
  return <div className="mermaid-diagram" ref={containerRef} />
}

const REMARK_PLUGINS = [remarkGfm]

/** 渲染Markdown组件。 */
function MarkdownImpl({ text, onWikiLink }: MarkdownProps): JSX.Element {
  // 预处理和组件表都必须稳定，否则每次父组件渲染都会重新解析整篇 Markdown。
  const processed = useMemo(() => preprocess(text), [text])
  const components = useMemo<Components>(
    () => ({
      /** 渲染站内 wiki 链接或普通链接。 */
      a: ({ href, children }) => {
        if (href?.startsWith(WIKI_LINK_PREFIX)) {
          const title = safeDecode(href.slice(WIKI_LINK_PREFIX.length))
          return (
            <Button type="button" className="wiki-link" onClick={() => onWikiLink?.(title)}>
              {children}
            </Button>
          )
        }
        if (href?.startsWith('#')) {
          return (
            <a
              href={href}
              onClick={(event) => {
                event.preventDefault()
                const raw = safeDecode(href.slice(1))
                // 手写的锚点通常直接抄标题原文（`#4. 接入模型`），而 id 是 slug 化的，
                // 所以两级查找：先按原样，再按 slug。
                const target = document.getElementById(raw) ?? document.getElementById(headingSlug(raw))
                target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }}
            >
              {children}
            </a>
          )
        }
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        )
      },
      // 标题补 slug id：没有它，站内锚点（`[跳到某节](#某节标题)`）的 `getElementById`
      // 永远返回 null，而上面又 preventDefault 掉了浏览器默认跳转 —— 点击毫无反应。
      // 同一篇里标题重名时 id 也会重名（取第一个），比引一个 rehype 插件进构建链更划算。
      h1: ({ children }) => <h1 id={headingSlug(nodeText(children))}>{children}</h1>,
      h2: ({ children }) => <h2 id={headingSlug(nodeText(children))}>{children}</h2>,
      h3: ({ children }) => <h3 id={headingSlug(nodeText(children))}>{children}</h3>,
      h4: ({ children }) => <h4 id={headingSlug(nodeText(children))}>{children}</h4>,
      h5: ({ children }) => <h5 id={headingSlug(nodeText(children))}>{children}</h5>,
      h6: ({ children }) => <h6 id={headingSlug(nodeText(children))}>{children}</h6>,
      /** 渲染代码块并接入高亮与复制/辅助操作。 */
      pre: ({ children }) => {
        const codeElement = preCodeElement(children)
        const source = mermaidSource(codeElement)
        if (source !== null) return <MermaidDiagram source={source.trimEnd()} />
        return (
          <CodeBlock
            code={nodeText(codeElement ? codeElement.props.children : children)}
            className={codeElement?.props.className ?? ''}
          />
        )
      },
    }),
    [onWikiLink],
  )

  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {processed}
      </ReactMarkdown>
    </div>
  )
}

export const Markdown = memo(MarkdownImpl)
