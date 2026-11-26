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

export function languageFromClassName(className?: string | null): string | null {
  if (!className) return null
  for (const token of className.split(/\s+/)) {
    const label = aliasOf(normalize(token))
    if (label) return label
  }
  return null
}

function looksLikeJson(code: string): boolean {
  const trimmed = code.trim()
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return false
  try {
    JSON.parse(trimmed)
    return true
  } catch {
    return false
  }
}

function looksLikeHtml(code: string): boolean {
  const trimmed = code.trim()
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) return true
  const tags = trimmed.match(/<\/?[a-z][\w:-]*(?:\s[^>]*)?>/gi) ?? []
  return tags.length >= 3 && /<\/(div|p|span|body|head|section|article|ul|table|a)>/i.test(trimmed)
}

function looksLikeCss(code: string): boolean {
  const trimmed = code.trim()
  if (!/[{}]/.test(trimmed)) return false
  // 拆成独立分支：`=>` 和 `class Foo {` 两侧都是非单词字符，原先共用的 `\b(...)\b`
  // 让这两个分支永远匹配不到（`x => y`、`class Foo {\n`），带箭头函数/类的片段仍会被判成 CSS。
  if (
    /\b(function|const|let|var)\b/.test(trimmed) ||
    /=>/.test(trimmed) ||
    /\bclass\s+\w+\s*\{/.test(trimmed)
  ) {
    return false
  }
  return (
    /(^|\n)\s*[.#]?[a-z][\w-]*(?:\s+[.#]?[a-z][\w-]*)*\s*[{,]/.test(trimmed) &&
    /[a-z-]+\s*:\s*[^;{\n]+;/.test(trimmed)
  )
}

function looksLikeSql(code: string): boolean {
  // 要求成对结构，而不是出现单个关键词：否则网页正文里的
  // “Select the passage to highlight.” 会被直接标成 SQL。
  return /(?:\bselect\b[\s\S]*?\bfrom\b|\binsert\s+into\b|\bupdate\s+[\w."`]+\s+set\b|\bdelete\s+from\b|\bcreate\s+(?:table|index|view)\b|\balter\s+table\b)/i.test(
    code,
  )
}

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

function looksLikeShell(code: string): boolean {
  return (
    /^#!\/(usr\/bin\/env\s+)?(ba|z|fi)?sh/m.test(code) ||
    /^\s*(npm|pnpm|yarn|git|cd|ls|mkdir|curl|brew|docker|kubectl)\s+/m.test(code) ||
    /^\s*\$\s+\S/m.test(code)
  )
}

function looksLikeGo(code: string): boolean {
  return /^\s*package\s+\w+/m.test(code) && /\bfunc\s+\w+/.test(code)
}

function looksLikeRust(code: string): boolean {
  return /^\s*fn\s+\w+/m.test(code) || /\blet\s+mut\s+/.test(code) || /^\s*use\s+[\w:]+;/m.test(code)
}

function looksLikeJvm(code: string): boolean {
  return (
    /^\s*(public\s+)?(class|interface|enum)\s+\w+/m.test(code) &&
    /\b(public|private|protected|static|void)\b/.test(code)
  )
}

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

function looksLikeSwift(code: string): boolean {
  return /^\s*(func|struct|class|enum)\s+\w+/m.test(code) && /\b(let|var)\s+\w+/.test(code)
}

function looksLikeDiff(code: string): boolean {
  return /^(diff --git|\+\+\+ |--- |@@ )/m.test(code)
}

function looksLikeDocker(code: string): boolean {
  return /^\s*(FROM|RUN|COPY|WORKDIR|ENV|CMD|ENTRYPOINT)\s+/m.test(code)
}

export function detectCodeLanguage(code: string, className?: string | null): string | null {
  const explicit = languageFromClassName(className)
  if (explicit) return explicit
  const trimmed = code.trim()
  if (trimmed.length < 12) return null

  if (looksLikeJson(trimmed)) return 'JSON'
  if (looksLikeDiff(trimmed)) return 'Diff'
  if (looksLikeDocker(trimmed)) return 'Dockerfile'
  // SVG 必须在 `looksLikeHtml` 之前单独判断：`ALIASES` 把 svg 映射成 'SVG'，而原实现把
  // `^<svg` 归到 HTML 分支里返回 'XML'，标签与别名表不一致；而且 SVG 片段通常没有
  // `</div>`/`</p>` 之类的闭合标签，`looksLikeHtml` 的前置条件基本匹配不到，这个分支几乎不可达。
  if (/^<svg[\s>]/i.test(trimmed)) return 'SVG'
  if (looksLikeHtml(trimmed)) {
    return /^<\?xml/i.test(trimmed) ? 'XML' : 'HTML'
  }
  if (looksLikeSql(trimmed)) return 'SQL'
  if (looksLikeCss(trimmed)) return 'CSS'
  if (looksLikeYaml(trimmed)) return 'YAML'
  if (looksLikePython(trimmed)) return 'Python'
  if (looksLikeGo(trimmed)) return 'Go'
  if (looksLikeRust(trimmed)) return 'Rust'
  if (looksLikeKotlin(trimmed)) return 'Kotlin'
  if (looksLikeSwift(trimmed)) return 'Swift'
  if (looksLikeJvm(trimmed)) return 'Java'
  if (looksLikeShell(trimmed)) return 'Shell'
  // TS 判据排在 JS 之前：`interface Foo {` 也不会命中 JVM 分支（那里要求 public/static/void 等修饰符）。
  if (looksLikeTypeScript(trimmed)) return 'TypeScript'
  if (looksLikeJavaScript(trimmed)) return 'JavaScript'
  return null
}

/** 长代码默认折叠；短代码保持展开。 */
export function shouldCollapseCode(code: string): boolean {
  const lines = code.split('\n').length
  return lines > 18 || code.length > 1_200
}
