import { bridge } from '../lib/bridge.js'
import { detectCodeLanguage, shouldCollapseCode } from './code-language.js'
import { highlightCode } from './highlight.js'
import { t } from './i18n.js'

/** 「已复制」状态停留多久后复位为「复制」；与 CodeBlock.tsx 的复位时长保持一致。 */
const COPY_FEEDBACK_MS = 1_400

/**
 * 正文 HTML 由 dangerouslySetInnerHTML 渲染，无法直接换成 React 组件；
 * 这里在 DOM 层把 pre 包成带工具栏的代码块，和 Markdown 的 CodeBlock 共用样式。
 */
export function enhanceCodeBlocks(root: HTMLElement): void {
  for (const pre of root.querySelectorAll('pre')) {
    if (pre.closest('.code-block') || pre.closest('.mermaid-diagram')) continue
    const codeElements = [...pre.querySelectorAll('code')]
    const codeClass = codeElements
      .map((element) => element.className)
      .filter(Boolean)
      .join(' ')
    const className = `${pre.className} ${codeClass}`
    if (/\bmermaid\b/i.test(className)) continue
    const source = pre.textContent ?? ''
    if (!source.trim()) continue

    const language = detectCodeLanguage(source, className)
    const collapsible = shouldCollapseCode(source)
    const wrapper = document.createElement('div')
    wrapper.className = `code-block${collapsible ? ' is-collapsed' : ''}`
    if (language) wrapper.dataset.language = language

    const head = document.createElement('div')
    head.className = 'code-block-head'
    const label = document.createElement('span')
    label.className = 'code-block-lang'
    label.textContent = language ?? ''
    const actions = document.createElement('span')
    actions.className = 'code-block-actions'

    if (collapsible) {
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.className = 'code-block-action'
      toggle.dataset.codeAction = 'toggle'
      toggle.setAttribute('aria-expanded', 'false')
      toggle.textContent = t('展开')
      actions.appendChild(toggle)
    }

    const review = document.createElement('button')
    review.type = 'button'
    review.className = 'code-block-action'
    review.dataset.codeAction = 'review'
    review.textContent = t('检查')
    review.title = t('检查代码规范、错字、错误符号和缺漏字符')
    const explain = document.createElement('button')
    explain.type = 'button'
    explain.className = 'code-block-action'
    explain.dataset.codeAction = 'explain'
    explain.textContent = t('理解')
    explain.title = t('理解代码并插入正文')
    const fix = document.createElement('button')
    fix.type = 'button'
    fix.className = 'code-block-action'
    fix.dataset.codeAction = 'fix'
    fix.textContent = t('修复')
    fix.title = t('修复代码错误，混入的正文会用注释符注释掉')
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'code-block-action'
    copy.dataset.codeAction = 'copy'
    copy.textContent = t('复制')
    actions.append(review, fix, explain, copy)
    head.append(label, actions)

    const body = document.createElement('div')
    body.className = 'code-block-body'
    pre.replaceWith(wrapper)
    body.appendChild(pre)
    wrapper.append(head, body)

    // 有些 EPUB 会把每个 token 都包成 <code>，甚至夹着文本节点。
    // 先压成一个 code 元素，否则只替换第一个 code 会把整段内容再插一遍。
    let highlightTarget =
      codeElements.length === 1 && pre.childNodes.length === 1 ? codeElements[0]! : null
    if (!highlightTarget) {
      highlightTarget = document.createElement('code')
      if (codeClass) highlightTarget.className = codeClass
      highlightTarget.textContent = source
      pre.replaceChildren(highlightTarget)
    }
    if (highlightTarget.dataset.highlighted !== 'true') {
      highlightTarget.dataset.highlighted = 'true'
      const target = highlightTarget
      void highlightCode(source, language)
        .then((result) => {
          if (!target.isConnected) return
          target.innerHTML = result.html
          target.classList.add('hljs')
        })
        .catch(() => {
          // `loadHighlighter()` 的动态 import 失败（分包加载失败、离线）会 reject：
          // 复位标记，MutationObserver 再次触发时还能重试，代码块保持原始文本可见。
          target.dataset.highlighted = 'false'
        })
    }
  }
}

/** 代码块工具栏的事件委托；返回是否处理了这次点击。 */
export function handleCodeBlockClick(event: MouseEvent, root: HTMLElement): boolean {
  const target = event.target
  if (!(target instanceof HTMLElement)) return false
  const action = target.closest<HTMLElement>('[data-code-action]')
  if (!action || !root.contains(action)) return false
  const wrapper = action.closest('.code-block')
  if (!wrapper) return false
  event.preventDefault()

  if (action.dataset.codeAction === 'toggle') {
    const collapsed = wrapper.classList.toggle('is-collapsed')
    action.textContent = collapsed ? t('展开') : t('收起')
    action.setAttribute('aria-expanded', String(!collapsed))
    return true
  }

  if (action.dataset.codeAction === 'copy') {
    const code = wrapper.querySelector('pre')?.textContent ?? ''
    /** 重置状态。 */
    const reset = (): void => {
      window.setTimeout(() => {
        if (action.isConnected) action.textContent = t('复制')
      }, COPY_FEEDBACK_MS)
    }
    /** 显示界面。 */
    const show = (text: string): void => {
      action.textContent = text
      reset()
    }
    let copyText: typeof bridge.copyText | undefined
    try {
      copyText = bridge.copyText
    } catch {
      // window.api 未就绪（Storybook / 浏览器预览）：走下面的可见失败反馈。
      copyText = undefined
    }
    if (!copyText) {
      // 不再静默吞掉点击：非 Electron 环境没有复制通道时也要给用户反馈。
      show(t('复制失败'))
      return true
    }
    void copyText(code)
      .then(() => show(t('已复制')))
      .catch(() => show(t('复制失败')))
    return true
  }
  return false
}


export interface CodeAssistClick {
  action: 'review' | 'explain' | 'fix'
  code: string
  language: string
}

/**
 * `data-code-action` → 动作名的映射表。
 *
 * 原来是一串嵌套三元 + 兜底 `'review'`：新增按钮时忘了加分支就会静默走成「检查」。
 * 现在选择器、映射表都从同一份键派生，未知取值直接返回 null（不产生动作），
 * 与「不是这三个按钮就不接管点击」的语义一致。
 */
const CODE_ASSIST_ACTIONS = { review: 'review', explain: 'explain', fix: 'fix' } as const

const CODE_ASSIST_SELECTOR = `[data-code-action="${Object.keys(CODE_ASSIST_ACTIONS).join('"], [data-code-action="')}"]`

/** 将按钮数据值解析为代码辅助动作。 */
function codeAssistActionOf(value: string | undefined): CodeAssistClick['action'] | null {
  if (!value) return null
  return Object.prototype.hasOwnProperty.call(CODE_ASSIST_ACTIONS, value)
    ? CODE_ASSIST_ACTIONS[value as keyof typeof CODE_ASSIST_ACTIONS]
    : null
}

/** 代码块「检查 / 理解」按钮的事件委托；不是这三个按钮时返回 null。 */
export function handleCodeAssistClick(event: MouseEvent, root: HTMLElement): CodeAssistClick | null {
  const target = event.target
  if (!(target instanceof HTMLElement)) return null
  const button = target.closest<HTMLElement>(CODE_ASSIST_SELECTOR)
  if (!button || !root.contains(button)) return null
  const action = codeAssistActionOf(button.dataset.codeAction)
  if (!action) return null
  const wrapper = button.closest<HTMLElement>('.code-block')
  const pre = wrapper?.querySelector('pre')
  if (!wrapper || !pre) return null
  event.preventDefault()
  event.stopPropagation()
  return {
    action,
    code: pre.textContent ?? '',
    language: wrapper.dataset.language ?? '',
  }
}
