(async () => {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  // ─── 失败现场 ───────────────────────────────────────────────
  // 100+ 个断言共享同一个 throw，失败时原来只有一句文案，不知道停在第几步、哪个视图、
  // 开着什么弹窗。这里记录步骤序号与名称，并把界面状态拼进每一条失败信息。
  let stepIndex = 0
  let stepName = '启动'
  const step = (name) => {
    stepIndex += 1
    stepName = name
  }
  const pageErrors = []
  window.addEventListener('error', (event) => {
    pageErrors.push(String(event.message || event.error || 'unknown error'))
  })
  window.addEventListener('unhandledrejection', (event) => {
    pageErrors.push(`unhandledrejection: ${String(event.reason)}`)
  })
  const uiSnapshot = () => {
    const views = ['reader', 'library', 'notes-library', 'map-view', 'content-view', 'lab-view', 'compose-view', 'stats-view']
    const view = views.find((name) => document.querySelector(`.${name}`)) ?? '未知'
    const dialog = document.querySelector('[role="dialog"][aria-label]')
    const active = document.activeElement
    const focus = active ? active.getAttribute('aria-label') || active.id || active.className || active.tagName : '无'
    const overlays = document.querySelectorAll('.modal-backdrop, .pdf-viewer-backdrop, [role="dialog"]').length
    const demo = window.api ? '有' : '无'
    const tail = pageErrors.length ? `｜页面错误 ${pageErrors.length}：${pageErrors.slice(-2).join(' / ')}` : '｜页面错误 0'
    return `第 ${stepIndex} 步 ${stepName}｜视图 ${view}｜弹窗 ${dialog ? dialog.getAttribute('aria-label') : '无'}${overlays ? `（浮层 ${overlays}）` : ''}｜焦点 ${focus}｜window.api ${demo}${tail}`
  }
  // 失败时把浮层收掉，避免后续步骤带着半开状态跑；快照在上面就已经取过了。
  const cleanupOverlays = () => {
    try {
      for (const button of document.querySelectorAll('[role="dialog"] button[aria-label="关闭"], [role="dialog"] button[aria-label="取消"]')) {
        button.click()
      }
      window.getSelection()?.removeAllRanges()
      document.body.style.removeProperty('cursor')
      document.body.style.removeProperty('user-select')
    } catch (error) {
      /* 清理本身失败不应该盖住原始错误 */
    }
  }
  const assert = (condition, message) => {
    if (!condition) {
      const snapshot = uiSnapshot()
      cleanupOverlays()
      throw new Error(`${message}｜${snapshot}`)
    }
  }
  const waitFor = async (check, message, timeout = 6000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const value = check()
      if (value) return value
      await delay(80)
    }
    const snapshot = uiSnapshot()
    cleanupOverlays()
    throw new Error(`等待超时：${message}｜${snapshot}`)
  }
  // 统一校验 IPC 返回值：原来直接取 `.id` / `.done.length` / `.qwenTtsVoiceA`，
  // 接口返回 undefined 或字段缺失时抛的是 TypeError，把「保存失败」变成崩溃。
  const expectObject = (label, value) => {
    assert(Boolean(value) && typeof value === 'object', `${label} 没有返回对象：${String(value)}`)
    return value
  }
  const expectField = (label, value, field) => {
    expectObject(label, value)
    assert(
      value[field] !== undefined && value[field] !== null,
      `${label} 返回里缺少字段 ${field}：${JSON.stringify(value).slice(0, 300)}`,
    )
    return value[field]
  }
  const expectArray = (label, value) => {
    assert(Array.isArray(value), `${label} 没有返回数组：${JSON.stringify(value)?.slice(0, 300)}`)
    return value
  }
  const topNav = async (...labels) => {
    for (const label of labels) {
      const button = [...document.querySelectorAll('.topbar button')].find((item) => item.textContent.trim() === label)
      if (button) return button
    }
    const more = [...document.querySelectorAll('.topbar button')].find((item) => item.textContent.trim() === '更多')
    if (!more) return null
    more.click()
    return waitFor(
      () => [...document.querySelectorAll('.topbar-more-menu button')].find((item) => labels.includes(item.textContent.trim())),
      `顶栏菜单 ${labels.join('/')}`,
    )
  }
  const setInput = (field, value) => {
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }

  const shell = await waitFor(() => document.querySelector('.app'), '应用外壳')
  assert(Boolean(shell), '应用没有渲染')

  // 这个脚本会写 35 条笔记、几十条生成内容、再删数据、改设置——必须确认跑在
  // scripts/test-ui.mjs 用 mkdtempSync('reading-notes-ui-') 建的临时库上，
  // 否则会直接污染真实数据目录。
  step('环境自检')
  const appInfo = expectObject('app:info 接口', await window.api.getAppInfo())
  const dataDir = String(expectField('app:info 返回值', appInfo, 'dataDir'))
  assert(
    /reading-notes-ui-|reading-notes-e2e-|(^|[/\\])(tmp|Temp|T)([/\\]|$)/.test(dataDir),
    `ui-smoke 必须跑在临时数据目录上，当前 dataDir=${dataDir}`,
  )

  step('书架与书籍卡片')
  const bookCards = await waitFor(() => document.querySelectorAll('.book-card').length, '书架书籍')
  assert(bookCards >= 1, '示例书没有出现在书架')
  const renameBookButton = [...document.querySelectorAll('.book-card .book-action-buttons button')].find(
    (button) => button.textContent.trim() === '改名',
  )
  assert(renameBookButton, '书籍卡片没有改名入口')
  renameBookButton.click()
  const renameBookModal = await waitFor(() => document.querySelector('.rename-modal'), '打开书籍信息编辑')
  assert(renameBookModal.querySelectorAll('input').length === 2, '书籍信息编辑没有同时提供书名和作者')
  const closeRenameBook = renameBookModal.querySelector('button[aria-label="关闭"]')
  assert(closeRenameBook, '书籍信息编辑没有关闭按钮')
  closeRenameBook.click()
  await waitFor(() => !document.querySelector('.rename-modal'), '关闭书籍信息编辑')
  const actionButtons = [...document.querySelectorAll('.book-action-buttons button')]
  assert(actionButtons.length >= 3, '书架卡片动作按钮不完整')
  for (const button of actionButtons) {
    const range = document.createRange()
    range.selectNodeContents(button)
    assert(range.getClientRects().length <= 1, `书架按钮文字换行：${button.textContent.trim()}`)
  }

  const moreNav = [...document.querySelectorAll('.topbar button')].find(
    (button) => button.textContent.trim() === '更多',
  )
  assert(moreNav, '顶栏没有「更多」入口')
  moreNav.click()
  const moreMenu = await waitFor(() => document.querySelector('.topbar-more-menu'), '打开顶栏「更多」菜单')
  const moreRect = moreMenu.getBoundingClientRect()
  assert(moreRect.height > 0, '顶栏「更多」菜单没有高度')
  const menuHit = document.elementFromPoint(moreRect.left + 20, moreRect.top + 20)
  assert(menuHit?.closest('.topbar-more-menu'), '顶栏「更多」菜单被页面内容遮挡')
  moreNav.click()
  await waitFor(() => !document.querySelector('.topbar-more-menu'), '关闭顶栏「更多」菜单')

  // 精简模式会隐藏知识地图 / AI 工具等高级入口；冒烟要覆盖完整界面，先切回全部功能。
  const moreForCore = [...document.querySelectorAll('.topbar button')].find((item) => item.textContent.trim() === '更多')
  if (moreForCore) {
    moreForCore.click()
    await delay(100)
    const showAll = [...document.querySelectorAll('.topbar-more-menu button')].find(
      (item) => item.textContent.trim() === '显示全部功能',
    )
    if (showAll) {
      showAll.click()
      await delay(200)
    }
  }

  const books = expectArray('listBooks 接口', await window.api.listBooks())
  const book = expectField('listBooks 返回值', books, 0)
  assert(book && book.id, '示例书没有写入数据库')

  step('阅读计划')
  const planButton = [...document.querySelectorAll('.book-action-buttons button')].find(
    (button) => button.textContent.trim() === '计划',
  )
  assert(planButton, '书架没有阅读计划入口')
  planButton.click()
  await waitFor(() => document.querySelector('.reading-plan-modal'), '打开阅读计划')
  await waitFor(
    () => document.querySelector('.reading-plan-modal .reading-plan-day'),
    '生成阅读计划',
  )
  // 重新从 document 取节点：弹窗在数据回来后可能整体重挂，缓存的旧引用会让
  // querySelectorAll 永远返回 0，表现为「等待超时」而不是真实缺陷。
  const planCheckbox = document.querySelector('.reading-plan-modal .reading-plan-day .ui-checkbox')
  assert(planCheckbox, '阅读计划没有章节勾选')
  planCheckbox.click()
  let planDone = 0
  for (let attempt = 0; attempt < 40; attempt++) {
    const savedPlan = await window.api.getReadingPlan(book.id)
    const done = savedPlan && Array.isArray(savedPlan.done) ? savedPlan.done : null
    assert(done, `getReadingPlan 没有返回 done 数组：${JSON.stringify(savedPlan)?.slice(0, 200)}`)
    if (done.length === 1) {
      planDone = done.length
      break
    }
    await delay(80)
  }
  assert(planDone === 1, '阅读计划勾选没有保存')
  const closePlanDialog = document.querySelector('.reading-plan-modal button[aria-label="关闭"]')
  assert(closePlanDialog, '阅读计划没有关闭按钮')
  closePlanDialog.click()
  await waitFor(() => !document.querySelector('.reading-plan-modal'), '关闭阅读计划')
  const libraryPlan = await waitFor(() => document.querySelector('.library-plan'), '书架今日阅读计划')
  assert(libraryPlan.textContent.includes('今日阅读计划'), '书架没有显示今日阅读计划')

  // 造数：每条笔记与它对应的生成内容互不依赖，同一轮并行发出把 70 次串行 IPC 往返减半；
  // 轮与轮之间仍然串行，保证列表顺序与时间戳稳定（后面的分页/搜索断言依赖它）。
  step('批量造数')
  for (let index = 0; index < 35; index++) {
    await Promise.all([
      window.api.createNote({
        bookId: book.id,
        kind: 'thought',
        title: `专注训练 ${index + 1}`,
        content: `专注训练记录 ${index + 1}：把走神拉回来。`,
        tags: index % 3 === 0 ? ['专注'] : index % 3 === 1 ? ['环境'] : ['习惯'],
      }),
      window.api.saveLabArtifact({
        tool: 'book-club',
        scope: 'latest',
        title: `生成内容 ${index + 1}`,
        content: `第 ${index + 1} 条生成内容，讨论专注、环境和注意力。${index === 7 ? '独特词条' : ''}`,
        bookId: book.id,
      }),
    ])
  }

  const trashItem = expectObject(
    'saveLabArtifact 接口',
    await window.api.saveLabArtifact({
      tool: 'book-club',
      scope: 'latest',
      title: '回收站条目',
      content: '准备彻底删除的生成内容。',
      bookId: book.id,
    }),
  )
  const trashId = expectField('saveLabArtifact 返回值', trashItem, 'id')
  await window.api.deleteContent(trashId)
  await window.api.createNote({
    bookId: book.id,
    kind: 'thought',
    title: '未归类笔记',
    content: '这条笔记故意没有标签。',
    tags: [],
  })

  step('搜索与命令面板')
  const searchButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '搜索')
  assert(searchButton, '找不到搜索按钮')
  searchButton.focus()
  searchButton.click()

  const modal = await waitFor(() => document.querySelector('.search-modal'), '搜索弹窗')
  assert(modal.getAttribute('role') === 'dialog' && modal.getAttribute('aria-modal') === 'true', '搜索弹窗缺少对话框语义')
  const input = modal.querySelector('input')
  assert(input, '搜索弹窗没有输入框')
  await waitFor(() => document.activeElement === input, '搜索输入框自动聚焦')
  await waitFor(() => document.querySelectorAll('.search-command').length > 0, '搜索快速操作')
  setInput(input, '>设置')
  await waitFor(
    () => document.querySelectorAll('.search-command').length === 1 && document.querySelector('.search-command')?.textContent.includes('设置'),
    '命令面板过滤',
  )

  setInput(input, '专注')
  await waitFor(() => document.querySelectorAll('.search-result').length > 0, '搜索「专注」的结果')
  const results = [...document.querySelectorAll('.search-result')]
  assert(
    results.some((result) => result.textContent.includes('专注')),
    '搜索结果没有命中示例书',
  )
  assert(modal.querySelector('.search-filter[aria-pressed="true"]'), '筛选按钮缺少选中状态')
  const pager = await waitFor(() => modal.querySelector('.search-pager'), '搜索结果分页')
  assert(pager.textContent.includes('/'), '分页器没有页码')

  const noteFilter = [...modal.querySelectorAll('.search-filter')].find((button) =>
    button.textContent.trim().startsWith('笔记'),
  )
  assert(noteFilter, '找不到笔记筛选')
  noteFilter.click()
  await waitFor(() => document.querySelectorAll('.search-result').length === 12, '笔记筛选第一页')
  const nextPage = [...modal.querySelectorAll('.search-pager button')].find(
    (button) => button.textContent.trim() === '下一页',
  )
  assert(nextPage && !nextPage.disabled, '分页器没有下一页')
  nextPage.click()
  await waitFor(
    () => document.querySelector('.search-pager')?.textContent.includes('2 /'),
    '翻到第二页',
  )

  const chapterFilter = [...modal.querySelectorAll('.search-filter')].find((button) =>
    button.textContent.trim().startsWith('章节'),
  )
  assert(chapterFilter, '找不到章节筛选')
  chapterFilter.click()
  await waitFor(() => {
    const kinds = [...document.querySelectorAll('.search-result-kind')]
    return kinds.length > 0 && kinds.every((kind) => kind.textContent.trim() === '章节')
  }, '章节筛选生效')
  assert(chapterFilter.getAttribute('aria-pressed') === 'true', '章节筛选没有按下状态')

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  const active = await waitFor(
    () => document.querySelector('.search-result[aria-current="true"]'),
    '键盘选中结果',
  )
  assert(Boolean(active), '方向键没有选中结果')

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await waitFor(() => !document.querySelector('.search-modal'), 'Esc 关闭搜索')
  await waitFor(() => document.activeElement === searchButton, '关闭后焦点回到搜索按钮')

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
  const shortcutModal = await waitFor(() => document.querySelector('.search-modal'), '⌘K 打开搜索')
  const shortcutInput = shortcutModal.querySelector('input')
  setInput(shortcutInput, '绝不存在的词组xyz')
  await waitFor(
    () => document.querySelector('.search-empty')?.textContent.includes('没有找到'),
    '空搜索结果提示',
  )
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
  await waitFor(() => !document.querySelector('.search-modal'), '⌘K 关闭搜索')

  step('设置弹窗')
  const settingsButton = document.querySelector('button[aria-label="设置"]')
  assert(settingsButton, '找不到设置按钮')
  settingsButton.focus()
  settingsButton.click()
  const settingsModal = await waitFor(
    () => document.querySelector('[role="dialog"][aria-label="设置"]'),
    '设置弹窗',
  )
  await waitFor(() => settingsModal.contains(document.activeElement), '设置弹窗获得焦点')
  const advancedToggle = [...settingsModal.querySelectorAll('button')].find(
    (button) => button.textContent.trim() === '显示高级设置',
  )
  assert(advancedToggle, '设置里没有高级设置开关')
  advancedToggle.click()
  await delay(100)
  // 切到高级设置后弹窗可能整体重挂：断言前每次重新取节点，否则缓存的旧引用会一直
  // 读旧 textContent，把真实缺陷伪装成通过。
  const settingsText = () => {
    const current = document.querySelector('[role="dialog"][aria-label="设置"]')
    assert(current, '设置弹窗在切换高级设置后被卸载了')
    return current.textContent || ''
  }
  assert(settingsText().includes('千问 TTS（阿里云百炼）'), '设置里没有千问 TTS 配置')
  assert(settingsText().includes('英文音色'), '设置里没有英文音色配置')
  assert(settingsText().includes('加入音色库'), '设置里没有音色库入口')
  assert(settingsText().includes('导出整库'), '设置里没有整库导出入口')
  assert(settingsText().includes('导入整库'), '设置里没有整库导入入口')
  assert(settingsText().includes('应用锁'), '设置里没有应用锁配置')
  assert(settingsText().includes('外文书籍读薄语言'), '设置里没有外文读薄语言选项')
  assert(settingsText().includes('Readwise API Token'), '演示模式下设置里没有 Readwise 配置')
  const unnamedButtons = [...document.querySelectorAll('button')].filter(
    (button) => !button.textContent.trim() && !button.getAttribute('aria-label') && !button.getAttribute('title'),
  )
  assert(unnamedButtons.length === 0, `${unnamedButtons.length} 个按钮没有可访问名称`)
  const imagesWithoutAlt = [...document.images].filter((image) => !image.alt)
  assert(imagesWithoutAlt.length === 0, `${imagesWithoutAlt.length} 张图片缺少 alt`)
  const selectTrigger = settingsModal.isConnected
    ? settingsModal.querySelector('.ui-select-trigger')
    : document.querySelector('[role="dialog"][aria-label="设置"] .ui-select-trigger')
  assert(selectTrigger, '设置里没有下拉选择器')
  selectTrigger.click()
  const popover = await waitFor(() => document.querySelector('.ui-select-popover'), '下拉弹层')
  const option = popover.querySelector('.ui-select-option')
  assert(option, '下拉弹层没有选项')
  option.focus()
  option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await waitFor(() => !document.querySelector('.ui-select-popover'), 'Esc 只关闭下拉弹层')
  assert(document.querySelector('[role="dialog"][aria-label="设置"]'), '按 Esc 误关了设置弹窗')
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await waitFor(() => !document.querySelector('[role="dialog"][aria-label="设置"]'), 'Esc 关闭设置')
  await waitFor(() => document.activeElement === settingsButton, '设置关闭后焦点归还')

  step('阅读器与听读')
  const libraryCard = document.querySelector('.book-card')
  assert(libraryCard, '书架缺少书籍卡片')
  libraryCard.click()
  await waitFor(() => document.querySelector('.reader article'), '打开阅读器')
  const chapterItems = [...document.querySelectorAll('.chapter-item')]
  if (chapterItems.length > 1) {
    chapterItems[1].click()
    await delay(350)
    await waitFor(() => document.querySelector('.reader article'), '切换章节')
  }
  const paragraph = document.querySelector('.chapter-html p, .chapter-plain p')
  assert(paragraph, '阅读器没有正文段落')
  const textNode = [...paragraph.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length >= 6)
  assert(textNode, '正文段落没有可选文字')
  const range = document.createRange()
  range.setStart(textNode, 0)
  range.setEnd(textNode, Math.min(24, textNode.textContent.length))
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  document.querySelector('.reader').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  const selectionToolbar = await waitFor(() => document.querySelector('.selection-toolbar'), '划词工具栏')
  assert(selectionToolbar.querySelectorAll('button').length >= 8, '划词工具栏缺少动作')
  const highlightButton = [...selectionToolbar.querySelectorAll('button')].find((button) => button.textContent.trim() === '高亮')
  assert(highlightButton, '划词工具栏没有高亮按钮')
  highlightButton.click()
  await waitFor(() => !document.querySelector('.selection-toolbar'), '划词操作完成')
  await delay(250)
  const opened = await window.api.openBook(book.id)
  const currentChapterId = opened.book.currentChapterId
  assert(currentChapterId, '阅读进度没有记录当前章')
  const settingsAfterOpen = await window.api.getSettings()
  assert(settingsAfterOpen.notesLanguage === 'zh', '外文读薄语言默认值应为简体中文')
  const aiJobs = await window.api.listAiJobs()
  assert(Array.isArray(aiJobs), '后台 AI 任务列表接口不可用')
  const chapterAiJobs = await window.api.getChapterAiJobs(currentChapterId)
  assert(chapterAiJobs && 'notes' in chapterAiJobs && 'format' in chapterAiJobs, '章节 AI 任务状态接口不可用')
  const bookAiJobs = await window.api.getBookAiJobs(book.id)
  assert(bookAiJobs && 'compose' in bookAiJobs, '成书 AI 任务状态接口不可用')
  assert(typeof window.api.translateChapter === 'function', '章节翻译接口不可用')
  assert(chapterAiJobs && 'translate' in chapterAiJobs, '章节翻译任务状态接口不可用')
  const readerMarks = await window.api.listChapterMarks(currentChapterId)
  assert(readerMarks.length > 0, '划词高亮没有写入数据库')

  const readerListenButton = [...document.querySelectorAll('.reader button')].find(
    (button) => button.textContent.trim() === '听读',
  )
  assert(readerListenButton, '阅读器没有听读入口')
  readerListenButton.click()
  const readerListenPanel = await waitFor(() => document.querySelector('.listen-panel'), '打开章节听读')
  const ttsEngines = Boolean(readerListenPanel.querySelector('.listen-engine-bar'))
  const fullAudio = Boolean(readerListenPanel.querySelector('.listen-full-audio'))
  const sleepTimer = readerListenPanel.querySelector('[aria-label="睡眠定时"]')
  const voiceA = readerListenPanel.querySelector('[aria-label="A 音色"]')
  const voiceB = readerListenPanel.querySelector('[aria-label="B 音色"]')
  const segmentGap = readerListenPanel.querySelector('[aria-label="段落间隔"]')
  assert(ttsEngines, '听读面板没有音色引擎入口')
  assert(fullAudio, '听读面板没有整章音频入口')
  assert(sleepTimer, '听读面板没有睡眠定时入口')
  assert(voiceA && voiceB, '听读面板没有 A/B 音色选择')
  assert(segmentGap, '整章音频没有段落间隔设置')
  assert(voiceA.textContent !== voiceB.textContent, '听读面板 A/B 默认音色相同')
  voiceA.click()
  const voiceOption = await waitFor(
    () => [...document.querySelectorAll('[role="option"]')].find((option) => option.textContent.trim() === '龙安灵心 · 女声'),
    '打开 A 音色下拉',
  )
  voiceOption.click()
  let savedVoiceA = ''
  for (let attempt = 0; attempt < 40; attempt++) {
    savedVoiceA = (await window.api.getSettings()).qwenTtsVoiceA
    if (savedVoiceA === 'longanlingxin_v3.1') break
    await delay(80)
  }
  assert(savedVoiceA === 'longanlingxin_v3.1', '听读面板更改音色后没有保存到设置')
  const minimizeListen = readerListenPanel.querySelector('button[aria-label="最小化"]')
  assert(minimizeListen, '听读面板没有最小化按钮')
  minimizeListen.click()
  const miniPlayer = await waitFor(() => document.querySelector('.listen-mini'), '听读迷你播放器')
  const expandListen = [...miniPlayer.querySelectorAll('button')].find((button) => button.textContent.trim() === '展开')
  assert(expandListen, '迷你播放器没有展开按钮')
  expandListen.click()
  const expandedListenPanel = await waitFor(() => document.querySelector('.listen-panel'), '展开听读')
  const closeReaderListen = expandedListenPanel.querySelector('button[aria-label="关闭"]')
  assert(closeReaderListen, '听读面板没有关闭按钮')
  closeReaderListen.click()
  await waitFor(() => !document.querySelector('.listen-panel'), '关闭章节听读')
  step('阅读小结与流式问答')
  const moreReaderButton = [...document.querySelectorAll('.chapter-head-actions button')].find(
    (button) => button.textContent.trim() === '更多',
  )
  assert(moreReaderButton, '阅读器没有更多操作入口')
  moreReaderButton.click()
  const summaryButton = await waitFor(
    () => [...document.querySelectorAll('.reader-more-menu button')].find((button) => button.textContent.trim() === '阅读小结'),
    '阅读小结入口',
  )
  summaryButton.click()
  const summaryDialog = await waitFor(
    () => document.querySelector('[role="dialog"][aria-label="阅读小结"]'),
    '阅读小结弹窗',
  )
  await waitFor(() => summaryDialog.textContent.includes('本次读到'), '阅读小结内容')
  const closeSummary = summaryDialog.querySelector('button[aria-label="关闭"]')
  assert(closeSummary, '阅读小结没有关闭按钮')
  closeSummary.click()
  // 未保存的小结关闭前会先弹一次确认（避免整份成果连同额度一起丢弃），
  // 这里等它出现再点确认；没有确认框就直接等弹窗消失。
  const summaryConfirm = await (async () => {
    const deadline = Date.now() + 1500
    while (Date.now() < deadline) {
      const overlay = document.querySelector('.confirm-backdrop')
      if (overlay) return overlay
      if (!document.querySelector('[role="dialog"][aria-label="阅读小结"]')) return null
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return null
  })()
  if (summaryConfirm) {
    const confirmCloseButton = summaryConfirm.querySelector('.confirm-actions .primary-button')
    assert(confirmCloseButton, '关闭阅读小结的确认框没有确认按钮')
    confirmCloseButton.click()
  }
  await waitFor(() => !document.querySelector('[role="dialog"][aria-label="阅读小结"]'), '关闭阅读小结')
  const streamed = []
  const streamedAnswer = await window.api.askChapterStream(
    currentChapterId,
    '这一章主要讲了什么？',
    [],
    'answer',
    (text) => streamed.push(text),
  )
  assert(streamedAnswer.answer.length > 0, '流式问答没有返回答案')
  assert(streamed.length > 0 && streamed.at(-1) === streamedAnswer.answer, '流式问答没有推送增量')

  const firstChapter = document.querySelector('.chapter-item')
  if (firstChapter) {
    firstChapter.click()
    await delay(350)
  }
  const noteCard = await waitFor(() => document.querySelector('.note-card'), '章节笔记卡片')
  assert(document.querySelector('.evidence-summary'), '笔记面板没有原文依据核查入口')
  const editNoteButton = [...noteCard.querySelectorAll('button')].find((button) => button.textContent.trim() === '编辑')
  assert(editNoteButton, '笔记卡片没有编辑按钮')
  editNoteButton.click()
  const noteTextarea = await waitFor(() => document.querySelector('.note-textarea'), '笔记编辑框')
  setInput(noteTextarea, 'UI 自动化修改后的笔记内容。')
  await delay(80)
  const insertMermaid = [...document.querySelectorAll('.note-card button')].find(
    (button) => button.textContent.trim() === '插入 Mermaid',
  )
  assert(insertMermaid, '笔记编辑没有插入 Mermaid 入口')
  const previewNoteButton = [...document.querySelectorAll('.note-card button')].find(
    (button) => button.textContent.trim() === '预览 Markdown',
  )
  assert(previewNoteButton, '笔记编辑没有 Markdown 预览入口')
  insertMermaid.click()
  const notePreview = await waitFor(() => document.querySelector('.note-editor-preview'), '笔记 Markdown 预览')
  assert(notePreview.querySelector('.markdown'), '笔记预览没有渲染 Markdown')
  assert(
    notePreview.querySelector('.mermaid-diagram, code.language-mermaid'),
    '笔记预览没有识别 Mermaid 代码块',
  )
  const saveNoteButton = [...document.querySelectorAll('.note-card button')].find((button) =>
    ['保存', '完成'].includes(button.textContent.trim()),
  )
  assert(saveNoteButton, '笔记编辑没有保存按钮')
  saveNoteButton.click()
  await waitFor(() => !document.querySelector('.note-textarea'), '笔记保存完成')
  const noteBook = await window.api.openBook(book.id)
  const noteChapterId = noteBook.book.currentChapterId
  const chapterNotes = noteChapterId ? await window.api.listNotes(book.id, noteChapterId) : []
  assert(chapterNotes.some((note) => note.content.includes('UI 自动化修改后的笔记内容')), '笔记编辑没有写入数据库')

  step('笔记编辑与整理目录')
  const organizeButton = document.querySelector('.sidebar-head button')
  assert(organizeButton?.textContent.trim() === '整理', '侧栏没有整理入口')
  organizeButton.click()
  const organizeModal = await waitFor(() => document.querySelector('.organize-modal'), '打开整理目录')
  const chapterTrashButton = [...organizeModal.querySelectorAll('button')].find(
    (button) => button.textContent.trim() === '章节回收站',
  )
  assert(chapterTrashButton, '整理目录没有章节回收站入口')
  chapterTrashButton.click()
  const chapterTrash = await waitFor(() => document.querySelector('.trash-modal'), '打开章节回收站')
  assert(chapterTrash.textContent.includes('章节'), '章节回收站内容异常')
  const closeChapterTrash = chapterTrash.querySelector('button[aria-label="关闭"]')
  assert(closeChapterTrash, '章节回收站没有关闭按钮')
  closeChapterTrash.click()
  await waitFor(() => !document.querySelector('.trash-modal'), '关闭章节回收站')
  // 重新取一次：上面的 organizeModal 是打开章节回收站之前的引用，可能是已卸载的节点。
  const openOrganize = document.querySelector('.organize-modal')
  assert(openOrganize, '章节回收站关闭后整理目录不见了')
  const closeOrganize = openOrganize.querySelector('button[aria-label="关闭"]')
  assert(closeOrganize, '整理目录没有关闭按钮')
  assert(!closeOrganize.disabled, '整理目录的关闭按钮被禁用')
  closeOrganize.click()
  await waitFor(() => !document.querySelector('.organize-modal'), '关闭整理目录')

  step('书签')
  const bookmarkButton = [...document.querySelectorAll('.chapter-head-actions button')].find(
    (button) => button.textContent.trim() === '书签',
  )
  assert(bookmarkButton, '章节头部没有书签入口')
  bookmarkButton.click()
  const bookmarkRows = await waitFor(
    () => (document.querySelectorAll('.sidebar-bookmark').length ? document.querySelectorAll('.sidebar-bookmark') : null),
    '创建书签后的侧栏书签',
  )
  assert(bookmarkRows.length >= 1, '书签没有出现在侧栏')
  const bookmarkLabel = bookmarkRows[0].textContent.trim()
  assert(bookmarkLabel.length > 0, '书签没有标签')
  bookmarkButton.click()
  await delay(150)
  assert(document.querySelectorAll('.sidebar-bookmark').length === 1, '同一位置重复创建了书签')
  const deleteBookmarkButton = document.querySelector('.sidebar-bookmark-row .chapter-delete')
  assert(deleteBookmarkButton, '书签行没有删除按钮')
  assert(getComputedStyle(deleteBookmarkButton).opacity !== '0', '书签删除按钮不可见')
  deleteBookmarkButton.click()
  await waitFor(() => document.querySelectorAll('.sidebar-bookmark').length === 0, '删除书签')

  step('小红书图文')
  const xhsButton = [...document.querySelectorAll('.chapter-head-actions button')].find(
    (button) => button.textContent.trim() === '小红书',
  )
  assert(xhsButton, '章节头部没有小红书入口')
  xhsButton.click()
  const xhsModal = await waitFor(() => document.querySelector('.xhs-modal'), '打开小红书图文', 10000)
  const xhsPreview = await waitFor(
    () => xhsModal.querySelector('.xhs-preview-frame img'),
    '小红书图文预览',
    10000,
  )
  assert(xhsPreview, '小红书图文没有生成预览图')
  const xhsCoverage = await waitFor(() => xhsModal.querySelector('.xhs-coverage'), '小红书知识点覆盖报告')
  assert(xhsCoverage.textContent.includes('/'), '小红书覆盖报告没有知识点数量')
  const xhsSegments = [...xhsModal.querySelectorAll('.xhs-controls .share-segmented')]
  const xhsScope = xhsSegments.find((segment) =>
    [...segment.querySelectorAll('button')].some((button) => button.textContent.trim() === '整本书'),
  )
  assert(xhsScope, '小红书没有范围切换')
  assert(xhsModal.querySelector('button[aria-label="选择章节"]'), '小红书章节范围没有章节选择')
  assert(
    [...xhsModal.querySelectorAll('button')].some((button) => button.textContent.trim() === '苔绿'),
    '小红书没有苔绿主题',
  )
  const xhsThumbs = xhsModal.querySelectorAll('.xhs-thumb')
  assert(xhsThumbs.length >= 2, '小红书图文没有封面和内容页')
  const closeXhs = xhsModal.querySelector('button[aria-label="关闭"]')
  assert(closeXhs, '小红书图文没有关闭按钮')
  closeXhs.click()
  await waitFor(() => !document.querySelector('.xhs-modal'), '关闭小红书图文')

  step('知识地图')
  const mapButton = await topNav('知识地图', '地图')
  assert(mapButton, '找不到地图按钮')
  mapButton.click()
  await waitFor(() => document.querySelector('.map-view'), '打开知识地图')
  const mapNodes = await waitFor(() => document.querySelectorAll('.map-node').length, '知识地图节点', 10000)
  assert(mapNodes > 0, '带有标签的笔记没有生成地图节点')
  assert(
    [...document.querySelectorAll('.map-node')].some((node) => node.textContent.includes('未归类')),
    '没有标签的笔记没有出现在知识地图',
  )
  const mapSearch = document.querySelector('input.map-search')
  assert(mapSearch, '知识地图没有搜索框')
  setInput(mapSearch, '专注')
  await delay(60)
  mapSearch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  const mapDetail = await waitFor(() => document.querySelector('.map-detail'), '搜索定位地图节点')
  assert(mapDetail.textContent.includes('专注'), '搜索回车没有定位到匹配的书')
  const copyMermaid = document.querySelector('button[aria-label="复制 Mermaid 图"]')
  assert(copyMermaid, '知识地图没有复制 Mermaid 入口')
  copyMermaid.click()
  await waitFor(
    () => document.querySelector('.map-copy-notice')?.textContent.includes('Mermaid 已复制'),
    '复制知识地图 Mermaid',
  )
  assert(document.querySelector('button[aria-label="导出地图图片"]'), '知识地图没有导出图片入口')

  const backToLibrary = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '书架')
  assert(backToLibrary, '地图页找不到返回书架按钮')
  backToLibrary.click()
  await waitFor(() => document.querySelector('.book-card'), '返回书架')

  step('成书与发布包')
  const composeButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '成书')
  assert(composeButton, '找不到成书按钮')
  composeButton.click()
  await waitFor(() => document.querySelector('.compose-view'), '打开成书页')
  // 切到别的视图再回来，成书页应保持挂载，不能丢失生成/合并状态。
  const notesNav = await topNav('笔记库', '笔记')
  assert(notesNav, '顶栏找不到笔记入口')
  notesNav.click()
  await waitFor(
    () => document.querySelector('.compose-shell') && !document.querySelector('.compose-shell.is-active'),
    '切走成书页',
  )
  assert(document.querySelector('.compose-view'), '切走后成书页被卸载了')
  const composeNav = [...document.querySelectorAll('.topbar button')].find((button) => button.textContent.trim() === '成书')
  assert(composeNav, '顶栏找不到成书入口')
  composeNav.click()
  await waitFor(() => document.querySelector('.compose-shell.is-active .compose-view'), '切回成书页')
  const mergeButton = await waitFor(
    () =>
      [...document.querySelectorAll('button')].find(
        (button) =>
          ['只合并已有稿', '重新合并全文', '合并整本书'].includes(button.textContent.trim()) && !button.disabled,
      ),
    '成书页没有可用的合并按钮',
    10000,
  )
  mergeButton.click()
  const publishButton = await waitFor(
    () => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '发布包'),
    '生成发布包入口',
    15000,
  )
  assert(
    [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '导出排版 PDF'),
    '成书页没有导出 PDF 入口',
  )
  publishButton.click()
  const publishDialog = await waitFor(() => document.querySelector('.publish-dialog'), '发布包弹窗')
  assert(publishDialog.getAttribute('aria-modal') === 'true', '发布包弹窗缺少对话框语义')
  const closePublish = publishDialog.querySelector('button[aria-label="关闭"]')
  assert(closePublish, '发布包弹窗没有关闭按钮')
  closePublish.click()
  await waitFor(() => !document.querySelector('.publish-dialog'), '关闭发布包弹窗')
  const composeBack = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '书架')
  assert(composeBack, '成书页找不到返回书架按钮')
  composeBack.click()
  await waitFor(() => document.querySelector('.book-card'), '从成书页返回书架')

  step('导入')
  const importButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '导入')
  assert(importButton, '找不到导入按钮')
  importButton.click()
  const importModal = await waitFor(() => document.querySelector('.import-modal'), '打开导入弹窗')
  const highlightTab = [...importModal.querySelectorAll('[role="tab"]')].find(
    (button) => button.textContent.trim() === '划线 / 标注',
  )
  assert(highlightTab, '导入弹窗没有划线入口')
  highlightTab.click()
  const wechatButton = await waitFor(
    () => [...importModal.querySelectorAll('button')].find((button) => button.textContent.trim() === '导入微信读书笔记'),
    '微信读书导入入口',
  )
  assert(wechatButton, '划线入口没有微信读书导入')
  const textTab = [...importModal.querySelectorAll('[role="tab"]')].find((button) => button.textContent.trim() === '粘贴文本')
  assert(textTab, '导入弹窗没有粘贴文本入口')
  textTab.click()
  const textField = await waitFor(() => importModal.querySelector('.import-pane textarea'), '粘贴文本输入框')
  const titleField = importModal.querySelectorAll('.import-pane input')[0]
  const authorField = importModal.querySelectorAll('.import-pane input')[1]
  assert(titleField && authorField && textField, '导入弹窗字段不完整')
  setInput(titleField, 'UI 导入测试')
  setInput(authorField, '测试作者')
  setInput(
    textField,
    '第一章\n\n这是通过界面导入的正文，用来验证粘贴文本、切章和打开阅读器的完整流程。\n\n第二章\n\n这是第二章的正文，长度足够被识别成一个独立章节。',
  )
  await delay(100)
  assert(titleField.value === 'UI 导入测试', `导入标题输入没有生效：${titleField.value}`)
  const importTextButton = [...importModal.querySelectorAll('button')].find((button) => button.textContent.trim() === '导入文本')
  assert(importTextButton, '找不到导入文本按钮')
  await waitFor(() => !importTextButton.disabled, '导入文本按钮可用')
  importTextButton.click()
  await waitFor(() => !document.querySelector('.import-modal'), '导入弹窗关闭', 10000)
  const afterImport = await window.api.listBooks()
  assert(afterImport.some((item) => item.title === 'UI 导入测试'), `UI 导入没有写入书籍：${afterImport.map((item) => item.title).join(' / ')}`)
  await waitFor(() => document.body.innerText.includes('UI 导入测试'), '导入后打开新书', 8000)

  step('笔记库')
  const notesButton = await topNav('笔记库', '笔记')
  assert(notesButton, '找不到笔记库按钮')
  notesButton.click()
  await waitFor(() => document.querySelector('.notes-library'), '打开笔记库')
  const notesPager = await waitFor(() => document.querySelector('.library-pager'), '笔记库分页')
  assert(notesPager.textContent.includes('/'), '笔记库分页缺少页码')
  const noteAudit = await waitFor(() => document.querySelector('.notes-audit'), '笔记审计摘要')
  assert(noteAudit.textContent.includes('笔记审计'), '笔记审计摘要缺少标题')
  const exportNotesButton = [...document.querySelectorAll('.notes-library-actions button')].find(
    (button) => button.textContent.trim() === '导出 Markdown',
  )
  assert(exportNotesButton, '笔记库没有 Markdown 导出入口')
  const trashButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '回收站')
  assert(trashButton, '笔记库没有回收站入口')
  trashButton.click()
  const trashDialog = await waitFor(() => document.querySelector('.trash-modal'), '打开笔记回收站')
  assert(trashDialog.getAttribute('aria-modal') === 'true', '回收站缺少对话框语义')
  const closeTrash = trashDialog.querySelector('button[aria-label="关闭"]')
  assert(closeTrash, '回收站没有关闭按钮')
  closeTrash.click()
  await waitFor(() => !document.querySelector('.trash-modal'), '关闭笔记回收站')

  step('AI 内容库')
  const contentButton = await topNav('AI 内容库', '内容库')
  assert(contentButton, '找不到内容库按钮')
  contentButton.click()
  await waitFor(() => document.querySelector('.content-view'), '打开内容库')
  await waitFor(() => document.querySelectorAll('.content-row').length > 0, '内容库列表')
  const contentPager = await waitFor(() => document.querySelector('.content-pager'), '内容库分页')
  assert(contentPager.textContent.includes('/'), '内容库分页缺少页码')
  const contentSearch = document.querySelector('.content-toolbar input')
  assert(contentSearch, '内容库没有搜索框')
  const compareVersionButton = [...document.querySelectorAll('.content-actions button')].find(
    (button) => button.textContent.trim() === '对比版本',
  )
  assert(compareVersionButton, '内容库没有版本对比入口')
  setInput(contentSearch, '独特词条')
  await waitFor(
    () => document.querySelectorAll('.content-row').length === 1 && document.querySelector('.content-row')?.textContent.includes('生成内容 8'),
    '内容库索引搜索',
  )

  setInput(contentSearch, '')
  const statusTrigger = document.querySelector('button[aria-label="内容状态"]')
  assert(statusTrigger, '内容库没有状态筛选')
  statusTrigger.click()
  const trashOption = await waitFor(
    () => [...document.querySelectorAll('[role="option"]')].find((option) => option.textContent.trim() === '回收站'),
    '回收站筛选项',
  )
  trashOption.click()
  await waitFor(
    () => document.querySelector('.content-row')?.textContent.includes('回收站条目'),
    '回收站列表',
  )
  const purgeButton = [...document.querySelectorAll('.content-actions button')].find(
    (button) => button.textContent.trim() === '彻底删除',
  )
  assert(purgeButton, '回收站没有彻底删除按钮')
  purgeButton.click()
  const confirmPurge = await waitFor(() => document.querySelector('.confirm-dialog .primary-button'), '彻底删除确认框')
  confirmPurge.click()
  await waitFor(() => document.querySelectorAll('.content-row').length === 0, '彻底删除后列表更新')

  step('工作台与播客')
  const labButton = await topNav('AI 工具', '工作台')
  assert(labButton, '找不到工作台按钮')
  labButton.click()
  await waitFor(() => document.querySelector('.lab-view'), '打开工作台')
  const podcastNav = await waitFor(
    () => [...document.querySelectorAll('.lab-rail button')].find((button) => button.textContent.trim() === '双人播客'),
    '工作台双人播客入口',
    10000,
  )
  podcastNav.click()
  await waitFor(() => document.querySelector('.lab-tool-head h2')?.textContent.trim() === '双人播客', '切换到双人播客')
  const podcastPane = await waitFor(() => document.querySelector('.lab-tool-pane.is-active'), '双人播客面板')
  const runPodcast = [...podcastPane.querySelectorAll('button')].find((button) => button.textContent.trim() === '运行')
  assert(runPodcast, '双人播客没有运行按钮')
  await waitFor(() => !runPodcast.disabled, '双人播客准备就绪')
  runPodcast.click()
  const podcastResult = await waitFor(
    () => podcastPane.querySelector('.lab-result .lab-markdown'),
    '生成播客脚本',
    10000,
  )
  const podcastText = podcastResult.textContent ?? ''
  assert(/A\s*[：:]/.test(podcastText) && /B\s*[：:]/.test(podcastText), '播客文稿没有 A/B 对话')
  assert(
    ![...podcastPane.querySelectorAll('button')].some((button) => button.textContent.trim() === '听'),
    '播客文稿仍然提供播放入口',
  )
  const podcastButtons = [...podcastPane.querySelectorAll('.lab-result-actions button')].map((button) =>
    button.textContent.trim(),
  )
  assert(podcastButtons.includes('复制全文') && podcastButtons.includes('导出') && podcastButtons.includes('存为笔记'), '播客文稿缺少复制/导出/存为笔记动作')

  step('无障碍与横向溢出')
  assert(window.axe, 'axe-core 没有注入，无法执行无障碍检查')
  const a11y = await window.axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
  })
  const seriousViolations = a11y.violations.filter(
    (violation) => violation.impact === 'critical' || violation.impact === 'serious',
  )
  assert(
    seriousViolations.length === 0,
    `无障碍问题：${seriousViolations
      .map((violation) => `${violation.id}(${violation.nodes.map((node) => node.target.join(' ')).join(', ')})`)
      .join('、')}`,
  )

  const overflow = document.documentElement.scrollWidth - window.innerWidth
  assert(overflow <= 1, `页面出现横向滚动：${overflow}px`)

  return {
    books: bookCards,
    results: results.length,
    pager: true,
    filter: 'chapter',
    keyboardActive: true,
    focusRestored: true,
    shortcut: true,
    emptyState: true,
    settingsFocusTrap: true,
    selectEscape: true,
    readerMarks: readerMarks.length,
    aiJobs: aiJobs.length,
    streaming: true,
    noteEdited: true,
    mapNodes,
    publishDialog: true,
    importTitle: 'UI 导入测试',
    wechatImport: true,
    notesPager: true,
    contentPager: true,
    contentSearch: true,
    contentPurge: true,
    podcastScript: true,
    ttsEngines,
    fullAudio,
    xhsPages: xhsThumbs.length,
    xhsCoverage: true,
    bookmarks: bookmarkRows.length,
    bookshelfButtons: actionButtons.length,
    readingPlan: true,
    horizontalOverflow: overflow,
    a11yViolations: a11y.violations.length,
  }
})()
