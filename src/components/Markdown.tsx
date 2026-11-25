import { isValidElement, memo, useEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react'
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

function preprocess(text: string): string {
  return text.replace(
    /\[\[([^\]\n]+)\]\]/g,
    (_match, title: string) => `[${title}](${WIKI_LINK_PREFIX}${encodeURIComponent(title)})`,
  )
}

function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => nodeText(child)).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children)
  return ''
}

/** 从 <pre> 的子节点里识别 mermaid 代码块，返回原始语法。 */
function mermaidSource(children: ReactNode): string | null {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return null
  const className = children.props.className ?? ''
  if (!className.split(/\s+/).includes('language-mermaid')) return null
  return nodeText(children.props.children)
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
 * 异步加载 mermaid，避免把图表引擎塞进首屏包。
 * 渲染完成前（以及渲染失败时）显示原始代码块，导出的静态 HTML 也复用同一份回退标记。
 */
function MermaidDiagram({ source }: { source: string }): JSX.Element {
  const [svg, setSvg] = useState('')
  /** 清洗后拿不到可用 SVG（解析失败、根节点不是 svg）时回退到代码块，而不是留一块空白。 */
  const [unusable, setUnusable] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    setSvg('')
    // 换了源码就重新给清洗后的结果一次机会，否则上一张图清洗失败会把后面所有图都锁在代码块形态。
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
  }, [source])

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

function MarkdownImpl({ text, onWikiLink }: MarkdownProps): JSX.Element {
  // 预处理和组件表都必须稳定，否则每次父组件渲染都会重新解析整篇 Markdown。
  const processed = useMemo(() => preprocess(text), [text])
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        if (href?.startsWith(WIKI_LINK_PREFIX)) {
          const title = safeDecode(href.slice(WIKI_LINK_PREFIX.length))
          return (
            <button type="button" className="wiki-link" onClick={() => onWikiLink?.(title)}>
              {children}
            </button>
          )
        }
        if (href?.startsWith('#')) {
          return (
            <a
              href={href}
              onClick={(event) => {
                event.preventDefault()
                const id = safeDecode(href.slice(1))
                document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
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
      pre: ({ children }) => {
        const source = mermaidSource(children)
        if (source !== null) return <MermaidDiagram source={source.trimEnd()} />
        const code = isValidElement<{ className?: string; children?: ReactNode }>(children)
          ? {
              text: nodeText(children.props.children),
              className: children.props.className ?? '',
            }
          : { text: nodeText(children), className: '' }
        return <CodeBlock code={code.text} className={code.className} />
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
