import { bridge } from '../lib/bridge.js'
import { t } from './i18n.js'

const WRAP_CLASS = 'reader-image-wrap'
const ACTION = 'reader-image-action'
/** 状态文案（已复制/复制失败）停留多久后复位为按钮默认文案。 */
const STATUS_RESET_MS = 1_500
/** 读取远程图片的超时时间：无超时会一直转，窗口卡在「复制中」。 */
const IMAGE_FETCH_TIMEOUT_MS = 10_000
/** 单张图片体积上限：整体转 base64 再经 IPC 传给主进程，过大会明显卡顿甚至 OOM。 */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/** 每个按钮当前挂着的复位定时器，连续点击/重建按钮时用它取消上一次，避免状态被提前冲掉。 */
const statusTimers = new WeakMap<HTMLButtonElement, number>()

/** 设置按钮状态。 */
function setButtonStatus(button: HTMLButtonElement, text: string, fallback: string): void {
  const pending = statusTimers.get(button)
  if (pending !== undefined) window.clearTimeout(pending)
  button.textContent = text
  // 视觉文本变了，读屏用的 aria-label 也要同步，否则仍播报「复制图片」。
  button.setAttribute('aria-label', text)
  const timer = window.setTimeout(() => {
    statusTimers.delete(button)
    if (!button.isConnected) return
    button.textContent = fallback
    button.setAttribute('aria-label', fallback)
  }, STATUS_RESET_MS)
  statusTimers.set(button, timer)
}

/** 将图片地址转换为 data URL。 */
async function imageToDataUrl(src: string): Promise<string> {
  // 只放行 base64 的 data URL：主进程的兜底正则只接受 `;base64,`，把
  // `data:image/svg+xml;utf8,...` 原样传过去只会以不可读的「复制失败」告终。
  // 非 base64 的 data URL 落到下面的 fetch 分支，重新编码成 base64 再传。
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(src)) return src
  // `file://` 在 Chromium 里会直接拒绝（Not allowed to load local resource），
  // 图像能显示却 fetch 不到；给出可解释的错误而不是原始的英文拒绝信息。
  if (/^file:/i.test(src)) throw new Error(t('无法读取本地图片'))
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(src, { signal: controller.signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > MAX_IMAGE_BYTES) throw new Error(t('图片过大，无法复制'))
    const blob = await response.blob()
    if (blob.size > MAX_IMAGE_BYTES) throw new Error(t('图片过大，无法复制'))
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      // `reader.result` 为 null（读取被中断/BLOB 已失效）时不能静默当成空串往下传：
      // 主进程只会报「图片数据无效」，用户看不到真正的原因。
      reader.onload = () => {
        const result = reader.result
        if (typeof result !== 'string' || !result) {
          reject(new Error(t('读取图片失败')))
          return
        }
        resolve(result)
      }
      reader.onerror = () => reject(reader.error ?? new Error(t('读取图片失败')))
      reader.readAsDataURL(blob)
    })
  } finally {
    window.clearTimeout(timer)
  }
}

/**
 * 给正文图片加一个悬浮复制按钮。图片本身仍由原 HTML 渲染，
 * 这里只包一层定位容器，不改变图片地址和样式。
 */
export function enhanceImages(root: HTMLElement): number {
  let count = 0
  for (const img of root.querySelectorAll('img')) {
    if (img.closest(`.${WRAP_CLASS}`)) continue
    if (img.closest('.code-block, pre, .mermaid-diagram')) continue
    const src = img.getAttribute('src')?.trim() ?? ''
    if (!src) continue
    const width = Number(img.getAttribute('width') ?? 0)
    const height = Number(img.getAttribute('height') ?? 0)
    if ((width > 0 && width <= 2) || (height > 0 && height <= 2)) continue

    const wrapper = document.createElement('span')
    wrapper.className = WRAP_CLASS
    img.replaceWith(wrapper)
    wrapper.appendChild(img)
    const actions = document.createElement('span')
    actions.className = 'reader-image-actions'
    const copyButton = document.createElement('button')
    copyButton.type = 'button'
    copyButton.className = ACTION
    copyButton.dataset.imageAction = 'copy'
    copyButton.textContent = t('复制图片')
    copyButton.setAttribute('aria-label', t('复制图片'))
    const understandButton = document.createElement('button')
    understandButton.type = 'button'
    understandButton.className = ACTION
    understandButton.dataset.imageAction = 'understand'
    understandButton.textContent = t('理解图片')
    understandButton.setAttribute('aria-label', t('理解图片'))
    actions.append(copyButton, understandButton)
    wrapper.appendChild(actions)
    count += 1
  }
  return count
}

/** 图片复制按钮的事件委托。 */
export function handleImageCopyClick(event: MouseEvent, root: HTMLElement): boolean {
  const target = event.target
  if (!(target instanceof HTMLElement)) return false
  const button = target.closest<HTMLButtonElement>('[data-image-action="copy"]')
  if (!button || !root.contains(button)) return false
  const wrapper = button.closest(`.${WRAP_CLASS}`)
  const img = wrapper?.querySelector('img')
  if (!img) return false
  event.preventDefault()
  event.stopPropagation()
  const fallback = t('复制图片')
  const src = img.currentSrc || img.src
  void (async () => {
    try {
      const copyImage = bridge?.copyImage
      if (!copyImage) throw new Error(t('剪贴板不可用'))
      await copyImage(await imageToDataUrl(src))
      setButtonStatus(button, t('已复制图片'), fallback)
    } catch (error) {
      // 把具体原因（剪贴板不可用 / 读取图片失败 / HTTP 4xx / 图片过大）展示出来，
      // 否则精心准备的文案全成死代码，用户与排障者都判断不出卡在哪一步。原始错误仍留在控制台。
      if (typeof console !== 'undefined') console.debug('[image-copy]', error)
      const message = error instanceof Error ? error.message.trim() : ''
      setButtonStatus(button, message || t('复制失败'), fallback)
    }
  })()
  return true
}


/** 返回被点击图片的地址；不是“理解图片”按钮时返回 null。 */
export function handleImageUnderstandClick(event: MouseEvent, root: HTMLElement): string | null {
  const target = event.target
  if (!(target instanceof HTMLElement)) return null
  const button = target.closest<HTMLButtonElement>('[data-image-action="understand"]')
  if (!button || !root.contains(button)) return null
  const wrapper = button.closest(`.${WRAP_CLASS}`)
  const img = wrapper?.querySelector('img')
  if (!img) return null
  event.preventDefault()
  event.stopPropagation()
  return img.currentSrc || img.src
}
