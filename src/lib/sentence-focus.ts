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
  return wrapped
}

/** 还原成普通文本节点，避免影响后续选择、引用和复制。 */
export function unwrapSentences(root: HTMLElement): void {
  for (const span of root.querySelectorAll('.reader-sentence')) {
    const parent = span.parentNode
    span.replaceWith(document.createTextNode(span.textContent ?? ''))
    if (parent instanceof HTMLElement) parent.normalize()
  }
}

export function focusSentenceAt(event: MouseEvent, root: HTMLElement): boolean {
  const target = event.target
  if (!(target instanceof HTMLElement)) return false
  const sentence = target.closest<HTMLElement>('.reader-sentence')
  if (!sentence || !root.contains(sentence)) return false
  for (const item of root.querySelectorAll('.reader-sentence.is-active')) {
    item.classList.remove('is-active')
  }
  sentence.classList.add('is-active')
  return true
}

export function clearSentenceFocus(root: HTMLElement): void {
  for (const item of root.querySelectorAll('.reader-sentence.is-active')) {
    item.classList.remove('is-active')
  }
}
