let tab = null
let selection = ''
let currentLink = ''
/** init() 注入脚本取回的 document.title，作为 tab.title 的兜底。 */
let injectedTitle = ''
/** 深链已经发出、popup 即将关闭期间的重入保护。 */
let busy = false

// 正文要塞进自定义协议 URL，而它最终受操作系统命令行长度限制
// （Windows CreateProcess 8191 字符、macOS ARG_MAX）。中文经百分号编码后每字最多 9 字节，
// 所以先按字符数兜底，再按编码后字节数裁到预算内，避免整个收录链接被系统截断。
const MAX_SELECTION_CHARS = 2000
const MAX_SELECTION_BYTES = 6000

// 发出深链后等一会儿再关 popup：系统「是否允许打开 ThinRead」的授权框由浏览器/系统托管，
// 立即关窗会把它一起关掉。不要为了「更快」把这个值调小。
const POPUP_CLOSE_DELAY_MS = 900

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

/**
 * 统一开关三个收录入口。三个按钮在 HTML 里默认 `disabled`，只有 init() 拿到有效 tab
 * 之后才放开：`tab` 未赋值时点下去只会让 buildLink() 读 null.url 抛 TypeError，
 * 状态栏还停在旧文案，用户看不到任何反馈。
 */
function setActionsEnabled(enabled) {
  pageButton.disabled = !enabled
  copyButton.disabled = !enabled
  // 「收录选中段落」还要求确有选区。
  selectionButton.disabled = !enabled || !selection.trim()
}

/** 读不到活动标签页时禁用所有收录入口，避免点下去什么都不发生。 */
function disableActions(reason) {
  setActionsEnabled(false)
  if (reason) {
    setPageLabel('无法收录当前页面', '')
  }
}

/**
 * 标题与 URL 都是网页自填的不可信内容，而这里是「要收录哪个页面」唯一的确认环节。
 * 行内省略号会截断长值，所以完整值同时写进 title 属性供悬浮查看；
 * 并在 HTML 上用 dir="ltr" 固定方向，避免 RLO/LRO 控制字符反转显示顺序。
 */
function setPageLabel(title, url) {
  titleEl.textContent = title
  titleEl.title = title
  urlEl.textContent = url
  urlEl.title = url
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
    // tab.title 依赖 tabs 权限或 activeTab 授权；取不到时用注入脚本读回的 document.title 兜底，
    // 再退化到 URL，避免本地书库的书名变成一串网址。
    title: tab.title || injectedTitle || tab.url,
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
  // 连点「收录整页」会发出多个相同的 thinread:// 深链，本地书库里就会出现重复书目
  // 和重复高亮。发出一次之后到窗口关闭（或失败复位）之间不再受理。
  if (busy) return
  busy = true
  currentLink = link
  setActionsEnabled(false)
  const note = truncationNote(truncated, kept)
  try {
    await chrome.tabs.create({ url: link })
    setStatus(`${note}已发送到 ThinRead；如果系统询问，请允许打开。`)
    window.setTimeout(() => window.close(), POPUP_CLOSE_DELAY_MS)
  } catch {
    try {
      await navigator.clipboard.writeText(link)
      setStatus(`${note}无法直接打开 ThinRead，链接已复制，可粘贴到地址栏。`, true)
    } catch {
      setStatus(`${note}无法打开 ThinRead，也无法复制链接，请检查浏览器权限。`, true)
    }
    // 失败后放开按钮，用户可以重试或手动复制。
    busy = false
    setActionsEnabled(Boolean(tab && tab.url))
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
    setPageLabel(active.title || '(无标题)', active.url || '')
    // 先把「收录整页／复制链接」放开，注入脚本失败也不影响整页收录。
    setActionsEnabled(true)
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: active.id },
        func: () => ({
          selection: window.getSelection()?.toString() ?? '',
          title: document.title || '',
        }),
      })
      const payload = result?.result
      selection = typeof payload?.selection === 'string' ? payload.selection : ''
      injectedTitle = typeof payload?.title === 'string' ? payload.title : ''
      if (!tab.title && injectedTitle) setPageLabel(injectedTitle, tab.url || '')
      setActionsEnabled(true)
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
