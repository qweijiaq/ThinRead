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

/**
 * 切句时把句子之间的分隔文本一并保留下来。
 * 之前只按 `/.!?$/` 猜着补一个空格，导致 `；`、中文句号后的空格、换行全部被吞，
 * 段落 textContent 与原文不再一致，依赖文本偏移的高亮/引用定位和复制都会出错。
 */
function splitSentences(text: string): { chunks: SentenceChunk[]; trailing: string } {
  const chunks: SentenceChunk[] = []
  const pattern = /[^。！？!?；;.\n]+[。！？!?；;.]?/g
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const raw = match[0]
    const trimmed = raw.trim()
    if (trimmed) {
      // raw 前导的空白属于「分隔文本」，跟着这一句一起记下来。
      const offset = raw.indexOf(trimmed)
      chunks.push({ text: trimmed, leading: text.slice(cursor, match.index + offset) })
    }
    cursor = match.index + raw.length
  }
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

/** 把纯文本段落拆成句子 span；返回是否实际包装了内容。 */
export function wrapSentences(root: HTMLElement): boolean {
  let wrapped = false
  for (const block of root.querySelectorAll(BLOCK_SELECTOR)) {
    if (!canWrap(block)) continue
    const fragment = buildFragment(block)
    if (!fragment) continue
    block.replaceChildren(fragment)
    wrapped = true
  }
  if (wrapped) attachKeyActivation(root)
  return wrapped
}

/** 还原成普通文本节点，避免影响后续选择、引用和复制。 */
export function unwrapSentences(root: HTMLElement): void {
  detachKeyActivation(root)
  for (const span of root.querySelectorAll('.reader-sentence')) {
    const parent = span.parentNode
    span.replaceWith(document.createTextNode(span.textContent ?? ''))
    if (parent instanceof HTMLElement) parent.normalize()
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
