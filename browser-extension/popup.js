let tab = null
let selection = ''
let currentLink = ''

// 正文要塞进自定义协议 URL，而它最终受操作系统命令行长度限制
// （Windows CreateProcess 8191 字符、macOS ARG_MAX）。中文经百分号编码后每字最多 9 字节，
// 所以先按字符数兜底，再按编码后字节数裁到预算内，避免整个收录链接被系统截断。
const MAX_SELECTION_CHARS = 2000
const MAX_SELECTION_BYTES = 6000

const titleEl = document.getElementById('page-title')
const urlEl = document.getElementById('page-url')
const statusEl = document.getElementById('status')
const pageButton = document.getElementById('capture-page')
const selectionButton = document.getElementById('capture-selection')
const copyButton = document.getElementById('copy-link')

function setStatus(text, error = false) {
  statusEl.textContent = text
  statusEl.classList.toggle('error', error)
}

/** 读不到活动标签页时禁用所有收录入口，避免点下去什么都不发生。 */
function disableActions(reason) {
  pageButton.disabled = true
  copyButton.disabled = true
  selectionButton.disabled = true
  if (reason) {
    titleEl.textContent = '无法收录当前页面'
    urlEl.textContent = ''
  }
}

/**
 * 把选区裁到安全长度；返回实际收录的字符数与是否发生截断，
 * 让调用方可以明确告诉用户「只收录了前 N 字」而不是静默丢内容。
 */
function clampSelection(text) {
  if (!text) return { value: '', truncated: false }
  const encodedLength = (value) => encodeURIComponent(value).length
  if (text.length <= MAX_SELECTION_CHARS && encodedLength(text) <= MAX_SELECTION_BYTES) {
    return { value: text, truncated: false }
  }
  const head = text.slice(0, MAX_SELECTION_CHARS)
  let low = 0
  let high = head.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (encodedLength(head.slice(0, mid)) <= MAX_SELECTION_BYTES) low = mid
    else high = mid - 1
  }
  return { value: head.slice(0, low), truncated: true }
}

/**
 * 生成 thinread:// 收录链接。
 * tab 只在 init() 成功后才赋值，link 为 null 表示当前不能收录（调用方必须提示用户）。
 */
function buildLink(includeSelection) {
  if (!tab || !tab.url) return { link: null, truncated: false, kept: 0 }
  const params = new URLSearchParams({
    url: tab.url,
    title: tab.title || tab.url,
  })
  let truncated = false
  let kept = 0
  if (includeSelection) {
    const clamped = clampSelection(selection.trim())
    truncated = clamped.truncated
    kept = clamped.value.length
    if (clamped.value) params.set('selection', clamped.value)
  }
  return { link: `thinread://capture?${params.toString()}`, truncated, kept }
}

function truncationNote(truncated, kept) {
  return truncated ? `选区过长，只收录前 ${kept} 字。` : ''
}

async function openThinRead(link, truncated, kept) {
  currentLink = link
  const note = truncationNote(truncated, kept)
  try {
    await chrome.tabs.create({ url: link })
    setStatus(`${note}已发送到 ThinRead；如果系统询问，请允许打开。`)
    window.setTimeout(() => window.close(), 900)
  } catch {
    try {
      await navigator.clipboard.writeText(link)
      setStatus(`${note}无法直接打开 ThinRead，链接已复制，可粘贴到地址栏。`, true)
    } catch {
      setStatus(`${note}无法打开 ThinRead，也无法复制链接，请检查浏览器权限。`, true)
    }
  }
}

async function capture(includeSelection) {
  const { link, truncated, kept } = buildLink(includeSelection)
  if (!link) {
    setStatus('还没有读到当前页面，请稍后重试。', true)
    return
  }
  await openThinRead(link, truncated, kept)
}

async function init() {
  try {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!active || !/^https?:/i.test(active.url || '')) {
      disableActions(true)
      setStatus('当前页面不是网页，无法收录。', true)
      return
    }
    tab = active
    titleEl.textContent = active.title || '(无标题)'
    urlEl.textContent = active.url
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: active.id },
        func: () => window.getSelection()?.toString() ?? '',
      })
      selection = result?.result ?? ''
      if (selection.trim()) selectionButton.disabled = false
    } catch {
      setStatus('无法读取当前选区，仍可收录整页。')
    }
  } catch (error) {
    disableActions(true)
    setStatus(`读取当前页面失败：${error instanceof Error ? error.message : String(error)}`, true)
  }
}

pageButton.addEventListener('click', () => void capture(false))
selectionButton.addEventListener('click', () => void capture(true))
copyButton.addEventListener('click', async () => {
  const { link, truncated, kept } = currentLink
    ? { link: currentLink, truncated: false, kept: 0 }
    : buildLink(false)
  if (!link) {
    setStatus('还没有读到当前页面，请稍后重试。', true)
    return
  }
  try {
    await navigator.clipboard.writeText(link)
    setStatus(`${truncationNote(truncated, kept)}收录链接已复制。`)
  } catch {
    setStatus('复制失败，请检查浏览器的剪贴板权限。', true)
  }
})

void init()
