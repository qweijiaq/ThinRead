import type { HLJSApi } from 'highlight.js'

import { escapeHtml } from './escape-html.js'

export interface HighlightedCode {
  html: string
  language: string | null
}

const LANGUAGE_IDS: Record<string, string> = {
  TypeScript: 'typescript',
  TSX: 'typescript',
  JavaScript: 'javascript',
  JSX: 'javascript',
  Python: 'python',
  Shell: 'bash',
  JSON: 'json',
  HTML: 'xml',
  XML: 'xml',
  SVG: 'xml',
  CSS: 'css',
  SCSS: 'scss',
  Less: 'less',
  SQL: 'sql',
  YAML: 'yaml',
  TOML: 'ini',
  INI: 'ini',
  Markdown: 'markdown',
  Go: 'go',
  Rust: 'rust',
  Java: 'java',
  Kotlin: 'kotlin',
  Swift: 'swift',
  C: 'c',
  'C++': 'cpp',
  'C#': 'csharp',
  Ruby: 'ruby',
  // `R` 必须在这里有一条：`code-language` 的 ALIASES 会把 `r` 映射成标签 `'R'`，
  // 漏配时标签显示 R、着色却静默走 `highlightAuto`，结果可能是完全另一种语言。
  R: 'r',
  PHP: 'php',
  Dockerfile: 'dockerfile',
  Diff: 'diff',
  GraphQL: 'graphql',
  Text: 'plaintext',
}

/**
 * 自动识别的长度上限：`hljs.highlightAuto` 会对 `highlight.js/lib/common` 注册的约 37 种语言
 * 各做一遍词法扫描，全部同步跑在渲染进程主线程；一章正文里往往有十几个代码块，累计会明显卡顿。
 */
const AUTO_DETECT_MAX_LENGTH = 12_000
/**
 * 自动识别只喂开头这么多字符的样本：语言特征在开头就足够（导入语句、缩进风格、关键字），
 * 识别出语言后**着色仍用全文**，所以用户看到的语法高亮不受影响。
 */
const AUTO_DETECT_SAMPLE_LENGTH = 4_000
/**
 * 连显式语言标记也不做 tokenize 的长度上限。显式分支原来是「多大都完整跑一遍」，
 * 粘贴进一个几百 KB 的日志/压缩产物时同样会冻结界面；超过上限退回纯文本着色（只做转义）。
 */
const MAX_HIGHLIGHT_LENGTH = 200_000

/**
 * `LANGUAGE_IDS` 是普通对象字面量，带 `Object.prototype`：`LANGUAGE_IDS['constructor']` /
 * `['toString']` 会取到原型上的函数（真值），随后被当成语言名交给 `hljs.getLanguage`。
 * 标签来自 EPUB/网页的 `class`，属于用户可控输入，因此必须做自有属性检查。
 */
function languageIdOf(label: string): string | null {
  return Object.prototype.hasOwnProperty.call(LANGUAGE_IDS, label) ? LANGUAGE_IDS[label]! : null
}

let hljsPromise: Promise<HLJSApi> | null = null

/** 加载高亮器。 */
function loadHighlighter(): Promise<HLJSApi> {
  if (!hljsPromise) {
    hljsPromise = Promise.all([
      import('highlight.js/lib/common'),
      import('highlight.js/lib/languages/dockerfile'),
    ])
      .then(([common, dockerfile]) => {
        const highlighter = common.default
        highlighter.registerLanguage('dockerfile', dockerfile.default)
        return highlighter
      })
      // 失败时不能把 rejected promise 永久留在缓存里：chunk 加载失败（离线 / 分包被裁）或
      // registerLanguage 抛错后，本次会话内所有后续调用都会继续拿到同一个失败结果，
      // 高亮「一次性瘫痪」且没有重试机会。清空缓存让下一次调用重新加载。
      .catch((error: unknown) => {
        hljsPromise = null
        throw error
      })
  }
  return hljsPromise
}

/**
 * 懒加载 highlight.js；显式语言优先，识别不出来时再做一次受限的自动识别。
 * 自动识别只用于着色，不用于显示语言标签（标签仍由 code-language 决定）。
 */
export async function highlightCode(
  code: string,
  languageLabel?: string | null,
): Promise<HighlightedCode> {
  if (!code.trim()) return { html: escapeHtml(code), language: null }
  const explicit = languageLabel ? languageIdOf(languageLabel) : null
  try {
    // `await loadHighlighter()` 以前在 try 之外：动态 import 失败（chunk 加载失败、打包/离线
    // 场景）时本函数会直接 reject，而两个调用方（`components/CodeBlock.tsx`、
    // `lib/enhance-code-blocks.ts`）都是 `void highlightCode(...).then(...)` 没挂 `.catch`，
    // 结果既产生 unhandled rejection，代码块也没有回退到 `escapeHtml(code)` 的兜底渲染。
    const hljs = await loadHighlighter()
    // 超大代码块先兜底：纯文本着色只做转义，不再跑词法分析。
    if (code.length > MAX_HIGHLIGHT_LENGTH) {
      const result = hljs.highlight(code, { language: 'plaintext' })
      return { html: result.value, language: 'plaintext' }
    }
    if (explicit && hljs.getLanguage(explicit)) {
      const result = hljs.highlight(code, { language: explicit, ignoreIllegals: true })
      return { html: result.value, language: explicit }
    }
    if (code.length > AUTO_DETECT_MAX_LENGTH) {
      const result = hljs.highlight(code, { language: 'plaintext' })
      return { html: result.value, language: 'plaintext' }
    }
    // 只把开头的样本送去识别，再用识别出的语言对全文着色：`highlightAuto(全文)` 是这里
    // 最贵的一步（37 种语言各扫一遍），样本足够判断语言类型。
    const detected = hljs.highlightAuto(code.slice(0, AUTO_DETECT_SAMPLE_LENGTH)).language
    if (detected && hljs.getLanguage(detected)) {
      const result = hljs.highlight(code, { language: detected, ignoreIllegals: true })
      return { html: result.value, language: detected }
    }
    const result = hljs.highlight(code, { language: 'plaintext' })
    return { html: result.value, language: null }
  } catch {
    return { html: escapeHtml(code), language: null }
  }
}
