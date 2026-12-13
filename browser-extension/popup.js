/*
 * 页边 ThinRead 网页收录扩展 —— popup 脚本。
 *
 * classic script、零依赖、无构建：只由 popup.html 的 `<script src="popup.js">` 加载，
 * CSP 是 `script-src 'self'`，所以这里不能有内联脚本 / 事件属性 / 远程资源。
 */

let tab = null
let selection = ''
/** init() 注入脚本取回的 document.title，作为 tab.title 的兜底。 */
let injectedTitle = ''
/** 深链已经发出、popup 尚未关闭期间的重入保护。 */
let busy = false
/**
 * 最近一次尝试发送的深链。它只给「改用新标签页打开」这个手动兜底用——
 * 「复制收录链接」永远重新拼一条，绝不复用这里的历史值（否则上一次失败的整页链接会盖掉选区）。
 */
let lastAttemptLink = ''
/** 弹窗内跳转用的隐藏 <a>，复用同一个节点避免堆积。 */
let protocolAnchor = null
let retrying = false

// 正文要塞进自定义协议 URL，而它最终受操作系统命令行长度限制
// （Windows CreateProcess 8191 字符、macOS ARG_MAX）。中文经百分号编码后每字最多 9 字节，
// 所以先按字符数兜底，再按编码后字节数裁到预算内，避免整个收录链接被系统截断。
const MAX_SELECTION_CHARS = 2000
const MAX_SELECTION_BYTES = 6000

// 用新标签页唤起时等一会儿再关 popup：系统「是否允许打开页边」的授权框由浏览器/系统托管，
// 立即关窗会把它一起关掉。不要为了「更快」把这个值调小。
const POPUP_CLOSE_DELAY_MS = 900

// 弹窗内跳转之后等这么久还没被系统接管（弹窗仍在），就把排查指引和手动兜底亮出来。
// 这里只提示、不自动重发：系统「始终允许」时桌面端其实已经收到了深链，自动重发会重复建书。
const PROTOCOL_HINT_DELAY_MS = 1200

/** 长路径中间截断：域名已经单独高亮，路径两头比尾巴更能说明「哪一页」。 */
const MAX_PATH_CHARS = 26

const MESSAGES = {
  zh: {
    appTitle: '收录到页边',
    appHint: '整页会作为一本书导入；选中段落会同时存成高亮。',
    loading: '读取中…',
    noTitle: '（无标题）',
    pageUnavailable: '无法收录当前页面',
    capturePage: '收录整页',
    captureSelection: '收录选中段落',
    copyLink: '复制收录链接',
    retryTab: '改用新标签页打开',
    selectionLabel: '已选中段落',
    selectionHint: '先在网页上划选文字，这里就会出现段落预览。',
    selectionCount: (n) => `${n} 字`,
    selectionTruncated: (n) => `超出单次上限，将只收录前 ${n} 字。`,
    truncationNote: (n) => `选区过长，只收录前 ${n} 字。`,
    notWebPage: '当前页面不是网页，无法收录。',
    noPage: '还没有读到当前页面，请稍后重试。',
    readFailed: (message) => `读取当前页面失败：${message}`,
    selectionUnreadable: '无法读取当前选区，仍可收录整页。',
    sentInPlace: '已请求打开页边；如果系统询问，请选择「允许」。',
    sentInPlaceHint: '若一直没有反应，多半是没装桌面端或协议未注册——可改用新标签页打开，或复制收录链接。',
    sentInTab: '已在新标签页发送；确认打开后可以关掉那个空白标签页。',
    fallbackCopied: '无法直接打开页边，链接已复制，可粘贴到地址栏。',
    fallbackFailed: '无法打开页边，也无法复制链接，请检查浏览器权限。',
    copiedWithSelection: '已复制含选中段落的收录链接。',
    copiedPage: '已复制整页收录链接。',
    copyFailed: '复制失败，请检查浏览器的剪贴板权限。',
    helpSummary: '没有反应？查看排查指引',
    help1: '第一次点击时系统会问是否打开页边 ThinRead，请选择「允许」。',
    help2: '如果始终没有任何提示，说明系统还没注册 thinread:// 协议：需要安装打包好的页边 ThinRead 桌面端（只跑开发版不会注册协议）。',
    help3: '暂时装不了桌面端时，点「复制收录链接」，把 thinread://capture?… 粘贴到浏览器地址栏即可。',
  },
  en: {
    appTitle: 'Save to ThinRead',
    appHint: 'The whole page becomes a book; selected text is also saved as a highlight.',
    loading: 'Loading…',
    noTitle: '(Untitled)',
    pageUnavailable: "Can't save this page",
    capturePage: 'Save whole page',
    captureSelection: 'Save selection',
    copyLink: 'Copy capture link',
    retryTab: 'Open in a new tab instead',
    selectionLabel: 'Selected text',
    selectionHint: 'Select text on the page first — a preview will show up here.',
    selectionCount: (n) => `${n} characters`,
    selectionTruncated: (n) => `Over the single-capture limit — only the first ${n} characters will be saved.`,
    truncationNote: (n) => `Selection too long — only the first ${n} characters were kept.`,
    notWebPage: "This page isn't a web page, so it can't be saved.",
    noPage: "The current page hasn't been read yet. Please try again.",
    readFailed: (message) => `Failed to read the current page: ${message}`,
    selectionUnreadable: "Couldn't read the selection, but the whole page can still be saved.",
    sentInPlace: 'Asked ThinRead to open. If the system asks, choose "Allow".',
    sentInPlaceHint:
      'If nothing happens, the desktop app is probably not installed or the protocol is not registered — open it in a new tab instead, or copy the capture link.',
    sentInTab: 'Sent in a new tab — you can close that blank tab once the app opens.',
    fallbackCopied: "Couldn't open ThinRead directly. The link was copied — paste it into the address bar.",
    fallbackFailed: "Couldn't open ThinRead or copy the link. Please check the browser permissions.",
    copiedWithSelection: 'Copied a capture link that includes the selected text.',
    copiedPage: 'Copied a whole-page capture link.',
    copyFailed: "Couldn't copy. Please check the browser's clipboard permission.",
    helpSummary: 'Nothing happened? Troubleshooting',
    help1: 'The first click makes the system ask whether to open ThinRead — choose "Allow".',
    help2: 'If no prompt ever appears, the thinread:// protocol is not registered: install the packaged ThinRead desktop app (a dev run does not register it).',
    help3: "Can't install the desktop app right now? Click \"Copy capture link\" and paste thinread://capture?… into the address bar.",
  },
}

/** 浏览器语言以 zh 开头走中文，其余一律英文（文案只有二十来条短句，不需要 chrome.i18n）。 */
const LANG = (() => {
  const raw = typeof navigator !== 'undefined' && navigator.language ? String(navigator.language) : 'zh-CN'
  return /^zh\b/i.test(raw) ? 'zh' : 'en'
})()

function t(key, arg) {
  const value = (MESSAGES[LANG] || MESSAGES.zh)[key]
  return typeof value === 'function' ? value(arg) : value
}

const titleEl = document.getElementById('page-title')
const urlEl = document.getElementById('page-url')
const hostEl = document.getElementById('page-host')
const pathEl = document.getElementById('page-path')
const statusEl = document.getElementById('status')
const selectionCard = document.getElementById('selection-card')
const selectionPreviewEl = document.getElementById('selection-preview')
const selectionCountEl = document.getElementById('selection-count')
const selectionWarningEl = document.getElementById('selection-warning')
const selectionHintEl = document.getElementById('selection-hint')
const pageButton = document.getElementById('capture-page')
const selectionButton = document.getElementById('capture-selection')
const copyButton = document.getElementById('copy-link')
const retryButton = document.getElementById('retry-tab')

/** 静态文案按当前语言重写一遍（HTML 里先写了中文，英文浏览器下由这里覆盖）。 */
function applyStaticText() {
  const pairs = [
    ['app-title', 'appTitle'],
    ['app-hint', 'appHint'],
    ['capture-page', 'capturePage'],
    ['capture-selection', 'captureSelection'],
    ['copy-link', 'copyLink'],
    ['retry-tab', 'retryTab'],
    ['selection-label', 'selectionLabel'],
    ['selection-hint', 'selectionHint'],
    ['help-summary', 'helpSummary'],
    ['help-1', 'help1'],
    ['help-2', 'help2'],
    ['help-3', 'help3'],
  ]
  for (const [id, key] of pairs) {
    const element = document.getElementById(id)
    if (element) element.textContent = t(key)
  }
  if (document.documentElement) document.documentElement.lang = LANG === 'zh' ? 'zh-CN' : 'en'
  if (!tab && titleEl) titleEl.textContent = t('loading')
}

function setStatus(text, error = false) {
  statusEl.textContent = text
  statusEl.classList.toggle('error', error)
}

function currentSelection() {
  return selection.trim()
}

function hasSelection() {
  return currentSelection().length > 0
}

/** 只开关两个「发送」入口；「复制收录链接」在发送期间保持可用，作为失败时的逃生口。 */
function setSendingEnabled(enabled) {
  pageButton.disabled = !enabled
  // 「收录选中段落」还要求确有选区。
  selectionButton.disabled = !enabled || !hasSelection()
}

/**
 * 统一开关三个收录入口。三个按钮在 HTML 里默认 `disabled`，只有 init() 拿到有效 tab
 * 之后才放开：`tab` 未赋值时点下去只会让 buildLink() 读 null.url 抛 TypeError，
 * 状态栏还停在旧文案，用户看不到任何反馈。
 */
function setActionsEnabled(enabled) {
  setSendingEnabled(enabled)
  copyButton.disabled = !enabled
}

/** 读不到活动标签页时禁用所有收录入口，避免点下去什么都不发生。 */
function disableActions(reason) {
  setActionsEnabled(false)
  if (reason) {
    setPageLabel(t('pageUnavailable'), '')
  }
}

function middleTruncate(value, max) {
  if (value.length <= max) return value
  const head = Math.ceil((max - 1) / 2)
  const tail = max - 1 - head
  return `${value.slice(0, head)}…${value.slice(value.length - tail)}`
}

/**
 * 标题与 URL 都是网页自填的不可信内容，而这里是「要收录哪个页面」唯一的确认环节。
 * 行内省略号会截断长值，所以完整值同时写进 title 属性供悬浮查看；
 * 并在 HTML 上用 dir="ltr" 固定方向，避免 RLO/LRO 控制字符反转显示顺序。
 * 域名单独高亮、路径中间截断，一眼能认出「哪个站、哪一页」。
 */
function setPageLabel(title, url) {
  titleEl.textContent = title
  titleEl.title = title
  urlEl.title = url
  let host = ''
  let path = ''
  if (url) {
    try {
      const parsed = new URL(url)
      host = parsed.host
      path = `${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}${parsed.hash}`
    } catch {
      path = url
    }
  }
  hostEl.textContent = host
  hostEl.title = host
  pathEl.textContent = middleTruncate(path, MAX_PATH_CHARS)
  pathEl.title = path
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
 * 选区预览卡片：有选区就展示前几行 + 字数，超上限时在点击之前就提示会截断；
 * 没选区时把禁用原因写在按钮下面，而不是只留一个灰按钮。
 * 选区文本来自不可信网页，这里只允许 textContent（严禁 innerHTML）。
 */
function renderSelection() {
  const text = currentSelection()
  const has = text.length > 0
  selectionCard.hidden = !has
  selectionHintEl.hidden = has
  if (!has) {
    selectionPreviewEl.textContent = ''
    selectionCountEl.textContent = ''
    selectionWarningEl.textContent = ''
    selectionWarningEl.hidden = true
    return
  }
  const clamped = clampSelection(text)
  selectionPreviewEl.textContent = clamped.value
  selectionCountEl.textContent = t('selectionCount', text.length)
  selectionWarningEl.hidden = !clamped.truncated
  selectionWarningEl.textContent = clamped.truncated ? t('selectionTruncated', clamped.value.length) : ''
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
    const clamped = clampSelection(currentSelection())
    truncated = clamped.truncated
    kept = clamped.value.length
    if (clamped.value) params.set('selection', clamped.value)
  }
  return { link: `thinread://capture?${params.toString()}`, truncated, kept }
}

function truncationNote(truncated, kept) {
  return truncated ? t('truncationNote', kept) : ''
}

/**
 * 在弹窗内部用用户手势触发 hidden <a href="thinread://…"> 跳转：
 * Chromium 会直接把协议交给系统，不新建标签页，因此不会留下空白孤儿页。
 * 同步调用 anchor.click() 才能留在点击手势里（Chrome 要求外部协议必须有用户手势）。
 */
function fireProtocolLink(link) {
  if (!protocolAnchor) {
    protocolAnchor = document.createElement('a')
    protocolAnchor.hidden = true
    protocolAnchor.target = '_self'
    protocolAnchor.rel = 'noopener'
    document.body.appendChild(protocolAnchor)
  }
  protocolAnchor.href = link
  protocolAnchor.click()
}

/** 兜底路径：新标签页唤起（会留一个空白标签页，所以状态栏明确告知）+ 剪贴板。 */
async function sendViaNewTab(link, note) {
  try {
    await chrome.tabs.create({ url: link })
    setStatus(note + t('sentInTab'))
    window.setTimeout(() => window.close(), POPUP_CLOSE_DELAY_MS)
  } catch {
    // 失败兜底复制的是「这一次尝试的 link」本身，不依赖任何全局历史链接。
    try {
      await navigator.clipboard.writeText(link)
      setStatus(note + t('fallbackCopied'), true)
    } catch {
      setStatus(note + t('fallbackFailed'), true)
    }
    // 失败后放开按钮，用户可以重试或手动复制。
    busy = false
    setActionsEnabled(Boolean(tab && tab.url))
  }
}

async function openThinRead(link, truncated, kept) {
  // 连点「收录整页」会发出多个相同的 thinread:// 深链，本地书库里就会出现重复书目
  // 和重复高亮。发出一次之后到窗口关闭（或失败复位）之间不再受理。
  if (busy) return
  busy = true
  lastAttemptLink = link
  setSendingEnabled(false)
  const note = truncationNote(truncated, kept)
  try {
    fireProtocolLink(link)
  } catch {
    // 弹窗内跳转不可用（极少数内核会直接拒绝）：退回新标签页 + 剪贴板。
    await sendViaNewTab(link, note)
    return
  }
  setStatus(note + t('sentInPlace'))
  // 这里不主动关窗：系统确认框由浏览器托管，关掉 popup 会把它一起销毁。
  window.setTimeout(() => {
    if (!busy) return
    setStatus(note + t('sentInPlace') + t('sentInPlaceHint'))
    retryButton.hidden = false
  }, PROTOCOL_HINT_DELAY_MS)
}

async function capture(includeSelection) {
  const { link, truncated, kept } = buildLink(includeSelection)
  if (!link) {
    setStatus(t('noPage'), true)
    return
  }
  await openThinRead(link, truncated, kept)
}

async function init() {
  applyStaticText()
  renderSelection()
  try {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!active || !/^https?:/i.test(active.url || '')) {
      disableActions(true)
      setStatus(t('notWebPage'), true)
      return
    }
    tab = active
    setPageLabel(active.title || t('noTitle'), active.url || '')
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
      renderSelection()
      setActionsEnabled(true)
    } catch {
      setStatus(t('selectionUnreadable'))
    }
  } catch (error) {
    disableActions(true)
    setStatus(t('readFailed', error instanceof Error ? error.message : String(error)), true)
  }
}

pageButton.addEventListener('click', () => void capture(false))
selectionButton.addEventListener('click', () => void capture(true))
copyButton.addEventListener('click', async () => {
  // 每次都重新拼链接：有选区就带上选区，没有就是整页链接，绝不复用上一次尝试留下的旧值。
  const withSelection = hasSelection()
  const { link, truncated, kept } = buildLink(withSelection)
  if (!link) {
    setStatus(t('noPage'), true)
    return
  }
  try {
    await navigator.clipboard.writeText(link)
    setStatus(truncationNote(truncated, kept) + (withSelection ? t('copiedWithSelection') : t('copiedPage')))
  } catch {
    setStatus(t('copyFailed'), true)
  }
})
retryButton.addEventListener('click', async () => {
  if (retrying || !lastAttemptLink) return
  retrying = true
  retryButton.disabled = true
  try {
    await sendViaNewTab(lastAttemptLink, '')
  } finally {
    retrying = false
    retryButton.disabled = false
    retryButton.hidden = true
  }
})

void init()
