/** 轻量代码语言识别：只负责显示标签，不做语法高亮。识别不出来就返回 null。 */

const ALIASES: Record<string, string> = {
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  javascript: 'JavaScript',
  jsx: 'JSX',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  py: 'Python',
  python: 'Python',
  sh: 'Shell',
  bash: 'Shell',
  shell: 'Shell',
  zsh: 'Shell',
  console: 'Shell',
  json: 'JSON',
  jsonc: 'JSON',
  html: 'HTML',
  htm: 'HTML',
  xml: 'XML',
  svg: 'SVG',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  sql: 'SQL',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  ini: 'INI',
  md: 'Markdown',
  markdown: 'Markdown',
  go: 'Go',
  rust: 'Rust',
  rs: 'Rust',
  java: 'Java',
  kt: 'Kotlin',
  kotlin: 'Kotlin',
  swift: 'Swift',
  c: 'C',
  h: 'C',
  cpp: 'C++',
  'c++': 'C++',
  cxx: 'C++',
  cs: 'C#',
  csharp: 'C#',
  rb: 'Ruby',
  ruby: 'Ruby',
  php: 'PHP',
  r: 'R',
  docker: 'Dockerfile',
  dockerfile: 'Dockerfile',
  diff: 'Diff',
  patch: 'Diff',
  graphql: 'GraphQL',
  gql: 'GraphQL',
  txt: 'Text',
  text: 'Text',
  plaintext: 'Text',
}

/** 规范化输入数据。 */
function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/^language-/, '').replace(/^lang-/, '')
}

/**
 * `ALIASES` 是对象字面量，带 `Object.prototype`：`ALIASES['constructor']` / `['toString']` /
 * `['__proto__']` 会命中原型上的函数或对象（真值），被当成「语言标签」返回并渲染到 UI 上，
 * 同时绕过后面的启发式判断。类名来自 EPUB/网页的 `class`，是用户可控输入，必须做自有属性检查。
 */
function aliasOf(key: string): string | null {
  return Object.prototype.hasOwnProperty.call(ALIASES, key) ? ALIASES[key]! : null
}

/** 从代码块 className 推断编程语言。 */
export function languageFromClassName(className?: string | null): string | null {
  if (!className) return null
  for (const token of className.split(/\s+/)) {
    const label = aliasOf(normalize(token))
    if (label) return label
  }
  return null
}

// 入参已经是 `detectCodeLanguage` trim 过的采样串，这里不再各自 `code.trim()`：
// 对几十上百 KB 的代码块重复 trim 会多建若干份等长拷贝，而结果完全一样。
function looksLikeJson(code: string): boolean {
  if (!(code.startsWith('{') || code.startsWith('['))) return false
  try {
    JSON.parse(code)
    return true
  } catch {
    return false
  }
}

/** 判断内容是否类似HTML。 */
function looksLikeHtml(code: string): boolean {
  if (/^<!doctype\s+html/i.test(code) || /^<html[\s>]/i.test(code)) return true
  const tags = code.match(/<\/?[a-z][\w:-]*(?:\s[^>]*)?>/gi) ?? []
  return tags.length >= 3 && /<\/(div|p|span|body|head|section|article|ul|table|a)>/i.test(code)
}

/** 判断内容是否类似CSS。 */
function looksLikeCss(code: string): boolean {
  if (!/[{}]/.test(code)) return false
  // 拆成独立分支：`=>` 和 `class Foo {` 两侧都是非单词字符，原先共用的 `\b(...)\b`
  // 让这两个分支永远匹配不到（`x => y`、`class Foo {\n`），带箭头函数/类的片段仍会被判成 CSS。
  if (/\b(function|const|let|var)\b/.test(code) || /=>/.test(code) || /\bclass\s+\w+\s*\{/.test(code)) {
    return false
  }
  return (
    /(^|\n)\s*[.#]?[a-z][\w-]*(?:\s+[.#]?[a-z][\w-]*)*\s*[{,]/.test(code) &&
    /[a-z-]+\s*:\s*[^;{\n]+;/.test(code)
  )
}

/** 判断内容是否类似SQL。 */
function looksLikeSql(code: string): boolean {
  // 要求成对结构，而不是出现单个关键词：否则网页正文里的
  // “Select the passage to highlight.” 会被直接标成 SQL。
  return /(?:\bselect\b[\s\S]*?\bfrom\b|\binsert\s+into\b|\bupdate\s+[\w."`]+\s+set\b|\bdelete\s+from\b|\bcreate\s+(?:table|index|view)\b|\balter\s+table\b)/i.test(
    code,
  )
}

/** 判断内容是否类似YAML。 */
function looksLikeYaml(code: string): boolean {
  const lines = code
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() && !line.trim().startsWith('#'))
  if (lines.length < 2) return false
  const keyed = lines.filter((line) => /^[\w.-]+\s*:\s*(\S.*)?$/.test(line)).length
  const listed = lines.filter((line) => /^\s*-\s+\S/.test(line)).length
  return (keyed >= 2 || (keyed >= 1 && listed >= 1)) && !/[{};]/.test(code)
}

/** 判断内容是否类似Python。 */
function looksLikePython(code: string): boolean {
  return (
    /^\s*(def|class)\s+\w+.*:/m.test(code) ||
    /^\s*from\s+[\w.]+\s+import\s+\w+/m.test(code) ||
    // `import` 必须到行尾结束（可带 as 或逗号列表）：排除 ES 模块的
    // `import React from 'react'` 和 Java 的 `import java.util.List;`。
    /^\s*import\s+[\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+)*\s*$/m.test(code) ||
    /^\s*(if|for|while|try|with)\s+.*:\s*$/m.test(code)
  )
}

/** 判断内容是否类似 JavaScript。 */
function looksLikeJavaScript(code: string): boolean {
  return (
    /^\s*(const|let|var)\s+[\w{[]/m.test(code) ||
    /^\s*(export\s+)?(async\s+)?function\s+\w+/m.test(code) ||
    /^\s*(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+\w+/m.test(code) ||
    /^\s*export\s+(const|let|var|class)\s+/m.test(code) ||
    /=>/.test(code) ||
    /^\s*(import|export)\s+.*\bfrom\b/m.test(code)
  )
}

/**
 * TypeScript 专有声明。`interface` / `type` 不属于 JavaScript，之前混在 JS 判据里，
 * 于是没有 className 的 TS 代码块标签永远是「JavaScript」。
 *
 * 只认声明式语法：`export function sum(a: number, b: number)` 这类「带类型标注的 JS 风格片段」
 * 仍由 JS 分支处理（tests/code-language.test.ts 固化了这个口径），把 `:` 标注也当 TS 特征会
 * 把大量普通 JS 片段判成 TypeScript，且需要同步改那条断言。
 */
function looksLikeTypeScript(code: string): boolean {
  return (
    /^\s*(?:export\s+)?interface\s+[A-Za-z_$][\w$]*/m.test(code) ||
    /^\s*(?:export\s+)?type\s+[A-Za-z_$][\w$]*\s*(?:<[^>]*>)?\s*=/m.test(code)
  )
}

/** 判断内容是否类似外壳。 */
function looksLikeShell(code: string): boolean {
  return (
    /^#!\/(usr\/bin\/env\s+)?(ba|z|fi)?sh/m.test(code) ||
    /^\s*(npm|pnpm|yarn|git|cd|ls|mkdir|curl|brew|docker|kubectl)\s+/m.test(code) ||
    /^\s*\$\s+\S/m.test(code)
  )
}

/** 判断内容是否类似Go。 */
function looksLikeGo(code: string): boolean {
  return /^\s*package\s+\w+/m.test(code) && /\bfunc\s+\w+/.test(code)
}

/** 判断内容是否类似Rust。 */
function looksLikeRust(code: string): boolean {
  return /^\s*fn\s+\w+/m.test(code) || /\blet\s+mut\s+/.test(code) || /^\s*use\s+[\w:]+;/m.test(code)
}

/** 判断内容是否类似JVM。 */
function looksLikeJvm(code: string): boolean {
  return (
    /^\s*(public\s+)?(class|interface|enum)\s+\w+/m.test(code) &&
    /\b(public|private|protected|static|void)\b/.test(code)
  )
}

/** 判断内容是否类似Kotlin。 */
function looksLikeKotlin(code: string): boolean {
  // 必须命中 Kotlin 专有语法，不能只靠行首 `class 名称`：JS/TS 的
  // `class ReaderState { constructor(book) {...} }` 完全满足那个条件，会被标成 Kotlin。
  return (
    /^\s*fun\s+\w+/m.test(code) ||
    /^\s*data\s+class\s+\w+/m.test(code) ||
    /^\s*(?:val|var)\s+\w+\s*:\s*[\w<>?]+/m.test(code) ||
    /^\s*when\s*\(/m.test(code)
  )
}

/** 判断内容是否类似Swift。 */
function looksLikeSwift(code: string): boolean {
  return /^\s*(func|struct|class|enum)\s+\w+/m.test(code) && /\b(let|var)\s+\w+/.test(code)
}

/** 判断内容是否类似差异。 */
function looksLikeDiff(code: string): boolean {
  return /^(diff --git|\+\+\+ |--- |@@ )/m.test(code)
}

/** 判断内容是否类似Docker。 */
function looksLikeDocker(code: string): boolean {
  return /^\s*(FROM|RUN|COPY|WORKDIR|ENV|CMD|ENTRYPOINT)\s+/m.test(code)
}

/**
 * 启发式只在**前面这一段**上跑：语言特征（`<!doctype`、`function`、`SELECT … FROM`、`a: b;`）
 * 几乎都出现在开头，而 `looksLikeHtml` 的 `match(/…/g)` 会把全文所有标签都物化成数组、
 * 其余分支也是对整段做无锚点正则扫描。导入网页/长章节产生的大代码块，每次重渲染都要扫一遍全文。
 *
 * 代价：签名只出现在 4KB 之后的代码块会识别不出语言（标签回落到空，不影响渲染与高亮降级路径），
 * 这是「标签只是显示用的」前提下可以接受的取舍。
 */
const SAMPLE_LIMIT = 4096

/**
 * 结果缓存：`CodeBlock` 在渲染函数体里同步调用本函数且没有 memo（`src/components/`，
 * 不在本次改动范围内），同一段代码每次重渲染都会重新识别。键是原始字符串，V8 会缓存字符串的
 * 哈希，所以重复命中几乎是 O(1)；条目上限 32，避免长会话里把大字符串一直拖着不放。
 */
const CACHE_LIMIT = 32
/** `class` 来自 EPUB/网页导入，是用户可控输入；按 className 分桶时桶数也要有上限。 */
const SCOPE_LIMIT = 8
const cache = new Map<string, Map<string, string | null>>()

/** 检测代码语言。 */
export function detectCodeLanguage(code: string, className?: string | null): string | null {
  const explicit = languageFromClassName(className)
  if (explicit) return explicit

  const scope = className ?? ''
  let cached = cache.get(scope)?.get(code)
  if (cached !== undefined) return cached
  cached = detect(code)
  let bucket = cache.get(scope)
  if (!bucket) {
    if (cache.size >= SCOPE_LIMIT) {
      const oldestScope = cache.keys().next().value
      if (oldestScope !== undefined) cache.delete(oldestScope)
    }
    bucket = new Map<string, string | null>()
  }
  if (bucket.size >= CACHE_LIMIT) {
    const oldest = bucket.keys().next().value
    if (oldest !== undefined) bucket.delete(oldest)
  }
  bucket.set(code, cached)
  cache.set(scope, bucket)
  return cached
}

/** 根据启发式规则检测代码块语言。 */
function detect(code: string): string | null {
  const trimmed = code.trim()
  if (trimmed.length < 12) return null
  // JSON 必须用完整文本：截断后的 JSON 必然解析失败，会把真 JSON 块判成「无法识别」。
  if (looksLikeJson(trimmed)) return 'JSON'

  const sample = trimmed.length > SAMPLE_LIMIT ? trimmed.slice(0, SAMPLE_LIMIT) : trimmed
  if (looksLikeDiff(sample)) return 'Diff'
  if (looksLikeDocker(sample)) return 'Dockerfile'
  // SVG 必须在 `looksLikeHtml` 之前单独判断：`ALIASES` 把 svg 映射成 'SVG'，而原实现把
  // `^<svg` 归到 HTML 分支里返回 'XML'，标签与别名表不一致；而且 SVG 片段通常没有
  // `</div>`/`</p>` 之类的闭合标签，`looksLikeHtml` 的前置条件基本匹配不到，这个分支几乎不可达。
  if (/^<svg[\s>]/i.test(sample)) return 'SVG'
  if (looksLikeHtml(sample)) {
    return /^<\?xml/i.test(sample) ? 'XML' : 'HTML'
  }
  if (looksLikeSql(sample)) return 'SQL'
  if (looksLikeCss(sample)) return 'CSS'
  if (looksLikeYaml(sample)) return 'YAML'
  if (looksLikePython(sample)) return 'Python'
  if (looksLikeGo(sample)) return 'Go'
  if (looksLikeRust(sample)) return 'Rust'
  if (looksLikeKotlin(sample)) return 'Kotlin'
  if (looksLikeSwift(sample)) return 'Swift'
  if (looksLikeJvm(sample)) return 'Java'
  if (looksLikeShell(sample)) return 'Shell'
  // TS 判据排在 JS 之前：`interface Foo {` 也不会命中 JVM 分支（那里要求 public/static/void 等修饰符）。
  if (looksLikeTypeScript(sample)) return 'TypeScript'
  if (looksLikeJavaScript(sample)) return 'JavaScript'
  return null
}

/** 长代码默认折叠；短代码保持展开。 */
export function shouldCollapseCode(code: string): boolean {
  const lines = code.split('\n').length
  return lines > 18 || code.length > 1_200
}
