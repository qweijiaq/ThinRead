/** 逐句专注：只处理纯文本段落，避免拆坏行内链接、代码和图片。 */

const BLOCK_SELECTOR = [
  '.chapter-html p',
  '.chapter-plain p',
  '.chapter-html li',
  '.chapter-plain li',
  '.chapter-html blockquote',
  '.chapter-plain blockquote',
  '.chapter-html dd',
  '.chapter-plain dd',
].join(',')

function canWrap(block: Element): boolean {
  if (block.querySelector('.reader-sentence')) return false
  if (block.querySelector('code, pre, img, svg, table, figure, button, a, .code-block')) return false
  return Array.from(block.childNodes).every(
    (node) => node.nodeType === Node.TEXT_NODE || (node instanceof HTMLElement && node.tagName === 'BR'),
  )
}

interface SentenceChunk {
  /** 句子本身（已去掉前后空白）。 */
  text: string
  /** 这句话前面原本的空白/换行，重建时原样放回，保证 textContent 与原文一致。 */
  leading: string
}

/** 句末标点（中英文）。换行单独作为断句点处理。 */
const SENTENCE_STOPS = new Set(['。', '！', '？', '!', '?', '；', ';', '.'])

/** 常见缩写：`Mr. Smith` / `etc.` 里的点不是句末。 */
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'fig', 'al', 'eg', 'ie', 'cf', 'inc', 'ltd', 'no', 'vol',
])

/**
 * `.` 是否算句末。
 * 原来的写法只允许句末匹配一个字符（`[。！？!?；;.]?`），多余标点被永久丢弃（`Wow!!!` → `Wow!`），
 * 而 `.` 同时在排除类里，小数（`3.14`）和缩写（`Mr. Smith`）会被错切并补空格，正文被改写。
 * 现在的判据：后面必须紧跟空白/引号/结尾，且不是缩写或首字母缩写。
 */
function isSentenceDot(text: string, index: number): boolean {
  const next = text[index + 1]
  // `3.14`、`v1.2`、`U.S.`、`e.g.`、域名：点后还能接字符，一定不是句末。
  if (next !== undefined && !/[\s"'”’)）】》]/.test(next)) return false
  const word = /[A-Za-z.]+$/.exec(text.slice(0, index))?.[0] ?? ''
  if (!word) return true
  if (ABBREVIATIONS.has(word.toLowerCase())) return false
  // 单字母缩写（`J. K. Rowling`）与首字母缩写（`U.S.`）都不当句末。
  if (/^[A-Z]$/.test(word)) return false
  if (/^(?:[A-Za-z]\.)+[A-Za-z]$/.test(word)) return false
  return true
}

/**
 * 切句时把句子之间的分隔文本一并保留下来。
 * 之前只按 `/.!?$/` 猜着补一个空格，导致 `；`、中文句号后的空格、换行全部被吞，
 * 段落 textContent 与原文不再一致，依赖文本偏移的高亮/引用定位和复制都会出错。
 */
function splitSentences(text: string): { chunks: SentenceChunk[]; trailing: string } {
  const chunks: SentenceChunk[] = []
  let cursor = 0
  let start = 0

  const flush = (end: number): void => {
    const raw = text.slice(start, end)
    const trimmed = raw.trim()
    if (trimmed) {
      // raw 前导的空白属于「分隔文本」，跟着这一句一起记下来。
      const offset = raw.indexOf(trimmed)
      chunks.push({ text: trimmed, leading: text.slice(cursor, start + offset) })
      // cursor 落在**去掉首尾空白后**的句尾：句末的换行/空格属于下一句的 leading，
      // 与原文「按 match 之间的间隙补 leading」的语义一致，`<br>` 之外的换行不会丢。
      cursor = start + offset + trimmed.length
    }
    // 纯空白段不单独成句，留给下一句的 leading（或最后的 trailing），保证 textContent 不变。
    start = end
  }

  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (char === '\n') {
      flush(index + 1)
      continue
    }
    if (!SENTENCE_STOPS.has(char)) continue
    if (char === '.' && !isSentenceDot(text, index)) continue
    // 连续标点（`Wow!!!`、`太好了！！！`）整体归入这一句，不再只保留一个字符。
    let end = index + 1
    while (end < text.length && SENTENCE_STOPS.has(text[end]!)) end++
    flush(end)
    index = end - 1
  }
  flush(text.length)
  return { chunks, trailing: chunks.length > 0 ? text.slice(cursor) : '' }
}

/** 按 childNodes 重建段内容：文本节点切句成 span，`<br>` 原样保留（textContent 会丢掉换行）。 */
function buildFragment(block: Element): DocumentFragment | null {
  const fragment = document.createDocumentFragment()
  let count = 0
  let buffer = ''

  function flush(): void {
    const { chunks, trailing } = splitSentences(buffer)
    for (const chunk of chunks) {
      if (chunk.leading) fragment.appendChild(document.createTextNode(chunk.leading))
      const span = document.createElement('span')
      span.className = 'reader-sentence'
      // 逐句专注是「点一句、只留这一句」的交互，必须能用键盘到达：
      // 没有 tabindex 时 `:focus-visible` 永远匹配不到（样式里的焦点态是死规则），
      // 键盘用户完全无法进入这个模式。`TAB` 顺序就是正文顺序，正好对应「逐句」的语义。
      span.tabIndex = 0
      span.textContent = chunk.text
      fragment.appendChild(span)
      count += 1
    }
    if (trailing) fragment.appendChild(document.createTextNode(trailing))
    buffer = ''
  }

  for (const node of Array.from(block.childNodes)) {
    if (node instanceof HTMLElement && node.tagName === 'BR') {
      flush()
      // 诗歌、歌词、地址这类靠 <br> 换行的段落，换行节点必须留下，否则合并成一行且无法还原。
      fragment.appendChild(document.createElement('br'))
      continue
    }
    buffer += node.textContent ?? ''
  }
  flush()
  return count > 0 ? fragment : null
}

/**
 * 包装前的原始子节点快照。
 * 还原时直接放回去：`span.replaceWith(textNode)` 只替换 span，`buildFragment` 额外插入的
 * 分隔空白节点会一直留在段落里，反复开关「逐句专注」空白就会累积；而且对每个 span 都调
 * `parent.normalize()`，同一段落内是 O(n²) 的文本节点合并。
 */
const originalChildren = new WeakMap<Element, Node[]>()

/** 把纯文本段落拆成句子 span；返回是否实际包装了内容。 */
export function wrapSentences(root: HTMLElement): boolean {
  let wrapped = false
  for (const block of root.querySelectorAll(BLOCK_SELECTOR)) {
    if (!canWrap(block)) continue
    const fragment = buildFragment(block)
    if (!fragment) continue
    // 快照必须在 replaceChildren 之前取，否则拿到的已经是 span 结构。
    originalChildren.set(block, Array.from(block.childNodes, (node) => node.cloneNode(true)))
    block.replaceChildren(fragment)
    wrapped = true
  }
  if (wrapped) attachKeyActivation(root)
  return wrapped
}

/** 还原成普通文本节点，避免影响后续选择、引用和复制。 */
export function unwrapSentences(root: HTMLElement): void {
  detachKeyActivation(root)
  for (const block of root.querySelectorAll(BLOCK_SELECTOR)) {
    if (!block.querySelector('.reader-sentence')) continue
    const snapshot = originalChildren.get(block)
    if (snapshot) {
      // 精确还原到包装前的子节点：分隔空白一并消失，textContent 与原文逐字符一致。
      block.replaceChildren(...snapshot.map((node) => node.cloneNode(true)))
      originalChildren.delete(block)
      continue
    }
    // 没有快照（正文在开关之间被重排过）：退化成逐句还原，但同一段落只 normalize 一次。
    for (const span of Array.from(block.querySelectorAll('.reader-sentence'))) {
      span.replaceWith(document.createTextNode(span.textContent ?? ''))
    }
    block.normalize()
  }
  // 兜底：不在 BLOCK_SELECTOR 之内的残留 span（理论上不该出现）。
  for (const span of root.querySelectorAll('.reader-sentence')) {
    span.replaceWith(document.createTextNode(span.textContent ?? ''))
  }
}

function activateSentence(sentence: HTMLElement, root: HTMLElement): void {
  for (const item of root.querySelectorAll('.reader-sentence.is-active')) {
    item.classList.remove('is-active')
  }
  sentence.classList.add('is-active')
}

/**
 * 键盘激活：句子 span 现在是可聚焦的（`tabIndex = 0`），Enter / Space 要与点击等价，
 * 否则「能 Tab 到、却按不动」比不可聚焦更让人困惑。
 * 监听挂在正文根节点上而不是每个 span 上：span 会被反复重建（切章/换译文），
 * 逐句绑监听既容易泄漏也会让开销随句子数增长。
 */
const keyHandlers = new WeakMap<HTMLElement, (event: KeyboardEvent) => void>()

function attachKeyActivation(root: HTMLElement): void {
  if (keyHandlers.has(root)) return
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const sentence = target.closest<HTMLElement>('.reader-sentence')
    if (!sentence || !root.contains(sentence)) return
    // Space 会滚动页面、Enter 在部分宿主里会触发默认动作，统一拦掉再做激活。
    event.preventDefault()
    activateSentence(sentence, root)
  }
  root.addEventListener('keydown', onKeyDown)
  keyHandlers.set(root, onKeyDown)
}

function detachKeyActivation(root: HTMLElement): void {
  const handler = keyHandlers.get(root)
  if (!handler) return
  root.removeEventListener('keydown', handler)
  keyHandlers.delete(root)
}

export function focusSentenceAt(event: Event, root: HTMLElement): boolean {
  const target = event.target
  if (!(target instanceof HTMLElement)) return false
  const sentence = target.closest<HTMLElement>('.reader-sentence')
  if (!sentence || !root.contains(sentence)) return false
  activateSentence(sentence, root)
  return true
}

export function clearSentenceFocus(root: HTMLElement): void {
  for (const item of root.querySelectorAll('.reader-sentence.is-active')) {
    item.classList.remove('is-active')
  }
}
