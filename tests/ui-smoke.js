(async () => {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  // scripts/test-ui.mjs 用 SIGKILL 兜 120s 总超时，超时后日志只剩「超时，结束 Electron 进程」
  // 一行，看不出停在哪一步。这里自设 108s 预算（留 12s 给清理与日志落盘），
  // 超支时带着「停在第几步」报错，而不是被外部杀掉后一片空白。
  const deadline = Date.now() + 108_000
  const overBudget = () => Date.now() > deadline
  // ─── 失败现场 ───────────────────────────────────────────────
  // 100+ 个断言共享同一个 throw，失败时原来只有一句文案，不知道停在第几步、哪个视图、
  // 开着什么弹窗。这里记录步骤序号与名称，并把界面状态拼进每一条失败信息。
  let stepIndex = 0
  let stepName = '启动'
  const step = (name) => {
    stepIndex += 1
    stepName = name
    // 主进程把以 [ui-smoke] 开头的渲染进程日志转发到 stdout：超时被杀时也能看到停在哪一步。
    console.log(`[ui-smoke] 第 ${stepIndex} 步：${name}`)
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
      if (overBudget()) {
        const stalled = uiSnapshot()
        cleanupOverlays()
        throw new Error(`总预算（108s）已用完，停在「${message}」｜${stalled}`)
      }
      const value = check()
      if (value) return value
      await delay(80)
    }
    const snapshot = uiSnapshot()
    cleanupOverlays()
    throw new Error(`等待超时：${message}｜${snapshot}`)
  }
  // 需要 await 的轮询（查数据库、查 IPC 侧进度）：原来每处都手写 `for (40 次) { await ...; delay(80) }`，
  // 超时只会得到一句「没有保存」，看不出是真没落库还是轮询次数不够。
  const waitForAsync = async (check, message, timeout = 6000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (overBudget()) {
        const stalled = uiSnapshot()
        cleanupOverlays()
        throw new Error(`总预算（108s）已用完，停在「${message}」｜${stalled}`)
      }
      const value = await check()
      if (value) return value
      await delay(80)
    }
    const snapshot = uiSnapshot()
    cleanupOverlays()
    throw new Error(`等待超时：${message}｜${snapshot}`)
  }
  // 弹窗/面板打开之后的每一次查找都从 document 重新取节点：React 在异步数据回来时
  // 会整体卸载重挂（key 变化、modal 重渲染），缓存的旧引用会变成游离节点，
  // querySelectorAll 永远返回 0 —— 唯一表现是「等待超时」，看不出真实原因。
  // 找不到时给出可读的失效信息，而不是 null.querySelectorAll 的 TypeError。
  const live = (selector, label) => {
    const node = document.querySelector(selector)
    assert(node, `${label} 已不在文档里（${selector}）：弹窗可能被重渲染或提前关闭`)
    return node
  }
  // 断言「没有发生某件事」（例如重复点击不会新增记录）时不能用固定 delay 猜写入时机：
  // 在一个观察窗口内反复采样，窗口内只要采样值与期望不同就立刻失败。
  const staysAt = async (check, expected, message, stableFor = 400) => {
    const started = Date.now()
    let last = null
    while (Date.now() - started < stableFor) {
      last = await check()
      if (last !== expected) break
      await delay(80)
    }
    assert(last === expected, `${message}（观察 ${stableFor}ms，当前值 ${String(last)}，期望 ${expected}）`)
    return last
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
    const topbar = document.querySelector('.topbar')
    for (const label of labels) {
      const button = findButton(topbar, label)
      if (button) return button
    }
    const more = findButton(topbar, '更多')
    if (!more) return null
    more.click()
    return waitFor(
      () => findButton(document.querySelector('.topbar-more-menu'), labels),
      `顶栏菜单 ${labels.join('/')}`,
    )
  }
  const setInput = (field, value) => {
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }

  // ─── 业务常量 ───────────────────────────────────────────────
  // 下面这些数字与文案是「产品规则」而不是随手取的魔法值。散在断言里时看不出依据，
  // 规则变了也不知道该改哪一处；集中在这里并注明出处。
  /** `SearchDialog.tsx` 的 PAGE_SIZE：搜索结果每页条数。 */
  const PAGE_SIZE = 12
  /** 书架卡片动作按钮（改名 / 计划 / 删除…）的最低数量。 */
  const MIN_SHELF_BUTTONS = 3
  /**
   * 划词工具栏：主区最多 5 个动作 + 一个「更多」（ReaderSelectionToolbar 的 PRIMARY_LIMIT）。
   * 9 个动作平铺会盖住正文，低频项（删除 / 清除 / 朗读 / 复制）收进「更多」。
   */
  const MAX_SELECTION_BUTTONS = 6
  // 「清除」只在选区与已有标记重叠时出现，冒烟里的选区是全新文字，因此不列入必须项。
  const SELECTION_ACTIONS = ['高亮', '划线', '问 AI', 'AI 批注', '分享', '删除', '朗读', '复制', '保存摘录', '举例说明', '考考我', '发现联系']
  /** 书籍信息编辑弹窗必有的输入框数（书名 + 作者）。 */
  const MIN_RENAME_FIELDS = 2
  /** 演示库里预置的 A 音色显示名，对应 settings.qwenTtsVoiceA = 'longanlingxin_v3.1'。 */
  const VOICE_LABEL = '龙安灵心 · 女声'

  // ─── 按可见文案找控件 ───────────────────────────────────────
  // 原先 40 余处各自展开 `[...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === 'X')`：
  // 比对口径（trim、全等、多语言候选）散在每一处，改一次文案要改 40 遍，也很容易漏掉一处 trim
  // 而让某条断言在文案带空格时静默失效。收敛成下面两个入口，selector 参数保留每处原有的
  // 收窄范围（例如只在 `.chapter-head-actions` 里找「更多」），行为与改写前逐处等价。
  const findButton = (scope, texts, selector = 'button') => {
    if (!scope) return null
    const wanted = Array.isArray(texts) ? texts : [texts]
    return [...scope.querySelectorAll(selector)].find((node) => wanted.includes(node.textContent.trim())) || null
  }
  const hasButton = (scope, texts, selector = 'button') => findButton(scope, texts, selector) !== null

  // ─── 导入弹窗的字段定位 ─────────────────────────────────────
  // 原来按 `.import-pane input[0] / [1]` 的位置取书名/作者：弹窗里多一个输入框（页码、
  // OPDS 搜索…）就会静默取错字段，而报错只表现为「回写超时」。改为按 label 文案定位。
  const importField = (scope, label) => {
    const field = [...scope.querySelectorAll('.import-field')].find((node) => node.textContent.trim().startsWith(label))
    return field?.querySelector('input, textarea') ?? null
  }

  try {
    // preload 没注入时第一句 window.api.x() 只会抛「Cannot read properties of undefined」，
    // 与真实原因无关，原本还会被当成「应用没有渲染」。
    assert(window.api, 'preload 没有注入 window.api（contextIsolation 或 preload 路径异常）')
    const shell = await waitFor(() => document.querySelector('.app'), '应用外壳')
    assert(shell.isConnected, '应用外壳挂载后立刻被卸载')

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
    async function openBookActions() {
      const entry = document.querySelector('.book-card .book-options')
      entry.focus()
      entry.click()
      await waitFor(() => document.querySelector('.book-pop'), '打开书籍菜单')
    }
    await openBookActions()
    const renameBookButton = findButton(document, '改名', '.book-pop .book-action-buttons button')
    assert(renameBookButton, '书籍卡片没有改名入口')
    renameBookButton.click()
    const renameBookModal = await waitFor(() => document.querySelector('.rename-modal'), '打开书籍信息编辑')
    assert(
      renameBookModal.querySelectorAll('input').length === MIN_RENAME_FIELDS,
      '书籍信息编辑没有同时提供书名和作者',
    )
    const closeRenameBook = renameBookModal.querySelector('button[aria-label="关闭"]')
    assert(closeRenameBook, '书籍信息编辑没有关闭按钮')
    closeRenameBook.click()
    await waitFor(() => !document.querySelector('.rename-modal'), '关闭书籍信息编辑')
    await openBookActions()
    const actionButtons = [...document.querySelectorAll('.book-action-buttons button')]
    assert(actionButtons.length >= MIN_SHELF_BUTTONS, '书架卡片动作按钮不完整')
    for (const button of actionButtons) {
      // 不可见元素 `getClientRects()` 返回 0 个矩形，`<= 1` 恒真 —— 界面没渲染出来也算通过。
      // 先要求它有盒子，再断言按钮文字只占一行。
      assert(button.getClientRects().length > 0, `书架按钮不可见：${button.textContent.trim()}`)
      const range = document.createRange()
      range.selectNodeContents(button)
      assert(range.getClientRects().length <= 1, `书架按钮文字换行：${button.textContent.trim()}`)
    }

    document.querySelector('.book-layer').click()
    await waitFor(() => !document.querySelector('.book-pop'), '关闭书籍菜单')
    const density = document.querySelector('.shelf-density')
    assert(density?.getAttribute('aria-pressed') === 'false', '书架默认应为封面')
    density.click()
    await waitFor(() => document.querySelector('.book-grid.is-compact'), '切换紧凑列表')
    assert(density.getAttribute('aria-pressed') === 'true', '紧凑列表状态未同步')
    assert(document.querySelectorAll('.book-card').length === bookCards, '切换布局后书籍数量发生变化')
    density.click()
    await waitFor(() => !document.querySelector('.book-grid.is-compact'), '还原封面书架')

    const moreNav = findButton(document, '更多', '.topbar button')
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
    const moreForCore = findButton(document, '更多', '.topbar button')
    if (moreForCore) {
      moreForCore.click()
      const showAll = await waitFor(
        () => findButton(document, '显示全部功能', '.topbar-more-menu button'),
        '顶栏「更多」里的显示全部功能',
      )
      showAll.click()
      // 原来固定 delay(200) 假定顶栏已重渲染出全部入口；改为等高级入口真的出现在顶栏。
      await waitFor(
        () => hasButton(document, '知识地图', '.topbar button'),
        '切回全部功能后的知识地图入口',
      )
    }

    const books = expectArray('listBooks 接口', await window.api.listBooks())
    const book = expectField('listBooks 返回值', books, 0)
    assert(book && book.id, '示例书没有写入数据库')

    step('阅读计划')
    await openBookActions()
    const planButton = findButton(document, '计划', '.book-action-buttons button')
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
    const planDone = (
      await waitForAsync(async () => {
        const plan = expectObject('reading-plan:get 返回值', await window.api.getReadingPlan(book.id))
        const done = expectArray('reading-plan:get 返回的 done', plan.done)
        return done.length === 1 ? done : null
      }, '阅读计划勾选保存到数据库（done 长度 1）')
    ).length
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
    const searchButton = findButton(document, '搜索')
    assert(searchButton, '找不到搜索按钮')
    searchButton.focus()
    searchButton.click()

    const modal = await waitFor(() => document.querySelector('.search-modal'), '搜索弹窗')
    assert(modal.getAttribute('role') === 'dialog' && modal.getAttribute('aria-modal') === 'true', '搜索弹窗缺少对话框语义')
    const input = modal.querySelector('input')
    assert(input, '搜索弹窗没有输入框')
    await waitFor(() => document.activeElement === input, '搜索输入框自动聚焦')
    await waitFor(() => document.querySelectorAll('.search-command').length > 0, '搜索快速操作')
    await Promise.all(modal.getAnimations().map(animation => animation.finished))
    const inputTop = input.getBoundingClientRect().top
    setInput(input, '>设置')
    await waitFor(
      () => document.querySelectorAll('.search-command').length === 1 && document.querySelector('.search-command')?.textContent.includes('设置'),
      '命令面板过滤',
    )

    setInput(input, '专注')
    await waitFor(() => document.querySelectorAll('.search-result').length > 0, '搜索「专注」的结果')
    assert(Math.abs(input.getBoundingClientRect().top - inputTop) < 1, '加载结果导致搜索框移位')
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
    await waitFor(() => document.querySelectorAll('.search-result').length === PAGE_SIZE, '笔记筛选第一页')
    const nextPage = findButton(modal, '下一页', '.search-pager button')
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
    // waitFor 的返回值天然为真：改为断言具体属性，否则这条「方向键选中」是空断言。
    assert(active.getAttribute('aria-current') === 'true', '方向键选中的结果没有 aria-current')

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
    await waitFor(() => document.querySelector('[role="dialog"][aria-label="设置"]'), '设置弹窗')
    const settingsDialog = () => live('[role="dialog"][aria-label="设置"]', '设置弹窗')
    await waitFor(
      () => document.querySelector('[role="dialog"][aria-label="设置"]')?.contains(document.activeElement),
      '设置弹窗获得焦点',
    )
    const advancedToggle = findButton(settingsDialog(), '显示高级设置')
    assert(advancedToggle, '设置里没有高级设置开关')
    advancedToggle.click()
    await waitFor(
      () => document.querySelector('[role="dialog"][aria-label="设置"]')?.textContent.includes('千问 TTS'),
      '切换高级设置后的设置内容',
    )
    // 切到高级设置后弹窗可能整体重挂：断言前每次重新取节点（settingsDialog），否则缓存的
    // 旧引用会一直读旧 textContent，把真实缺陷伪装成通过。
    const settingsText = () => settingsDialog().textContent || ''
    assert(settingsText().includes('千问 TTS（阿里云百炼）'), '设置里没有千问 TTS 配置')
    assert(settingsText().includes('英文音色'), '设置里没有英文音色配置')
    assert(settingsText().includes('加入音色库'), '设置里没有音色库入口')
    assert(settingsText().includes('导出整库'), '设置里没有整库导出入口')
    assert(settingsText().includes('导入整库'), '设置里没有整库导入入口')
    assert(settingsText().includes('应用锁'), '设置里没有应用锁配置')
    assert(settingsText().includes('外文书籍读薄语言'), '设置里没有外文读薄语言选项')
    assert(settingsText().includes('Readwise API Token'), '演示模式下设置里没有 Readwise 配置')
    // 可访问名称扫描只看「当前屏幕上能看到的元素」：全量遍历会把已卸载面板、隐藏容器里的
    // 按钮一起算进来，产出与用户无关的误报。名称的来源也不止 text/aria-label/title，
    // aria-labelledby 与 value（input[type=button]）同样是合法名称。
    const accessibleName = (element) => {
      const labelledBy = element.getAttribute('aria-labelledby')
      if (labelledBy) return labelledBy.trim()
      return (
        element.textContent.trim() ||
        element.getAttribute('aria-label')?.trim() ||
        element.getAttribute('data-tip')?.trim() ||
        element.getAttribute('value')?.trim() ||
        ''
      )
    }
    const visibleInViewport = (element) => {
      if (element.offsetParent === null && getComputedStyle(element).position !== 'fixed') return false
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }
    const unnamedButtons = [...document.querySelectorAll('button')].filter(
      (button) => visibleInViewport(button) && !accessibleName(button),
    )
    const unnamedButtonList = unnamedButtons
      .slice(0, 5)
      .map((button) => button.className || button.tagName)
      .join(' / ')
    assert(unnamedButtons.length === 0, `${unnamedButtons.length} 个可见按钮没有可访问名称：${unnamedButtonList}`)
    // alt="" 是 WCAG 推荐的装饰图写法，缺的是「没有 alt 属性」而不是「alt 为空」。
    const imagesWithoutAlt = [...document.images].filter(
      (image) => visibleInViewport(image) && !image.hasAttribute('alt'),
    )
    const missingAltList = imagesWithoutAlt
      .slice(0, 5)
      .map((image) => image.currentSrc || image.src || '(无 src)')
      .join(' / ')
    assert(imagesWithoutAlt.length === 0, `${imagesWithoutAlt.length} 张可见图片缺少 alt 属性：${missingAltList}`)
    const selectTrigger = settingsDialog().querySelector('.ui-select-trigger')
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
    // Exercise long names in full navigation without changing saved data.
    const bar = document.querySelector('.reading-bar')
    const bookText = bar.querySelector('.topbar-book').firstChild
    const modelText = bar.querySelector('.model-label').firstChild
    const originalNames = [bookText.nodeValue, modelText.nodeValue]
    try {
      bookText.nodeValue = '认知觉醒：开启自我改变的原动力与成长方法'.repeat(3)
      modelText.nodeValue = 'OpenCode Go · deepseek-v4.1-flash'
      const brand = bar.querySelector('.wordmark')
      assert(brand.offsetHeight <= parseFloat(getComputedStyle(brand).lineHeight) + 1, '页边品牌折行')
      const buttons = [...bar.querySelectorAll('button')].filter(button => button.offsetWidth)
      let right = 0
      for (const button of buttons) {
        const bounds = button.getBoundingClientRect()
        assert(bounds.left >= right && bounds.right <= innerWidth, '阅读顶栏按钮重叠或越界 ' + button.textContent)
        right = bounds.right
      }
    } finally {
      bookText.nodeValue = originalNames[0]
      modelText.nodeValue = originalNames[1]
    }
    const chapterItems = [...document.querySelectorAll('.chapter-item')]
    // 原来 `if (length > 1)` 条件跳过 + delay(350)：章节少时静默跳过，慢机器上又会读到
    // 上一章的残留正文。这里断言章节数，并等左侧高亮真的换章、正文重新渲染完成。
    assert(chapterItems.length > 1, `侧栏章节不足 2 个（${chapterItems.length}），无法验证切换`)
    const activeChapterTitle = () =>
      document.querySelector('.chapter-row.active .chapter-item')?.getAttribute('data-tip') ?? ''
    const chapterBefore = activeChapterTitle()
    chapterItems[1].click()
    await waitFor(() => {
      if (document.querySelector('.reader-skeleton')) return null
      const title = activeChapterTitle()
      return title && title !== chapterBefore ? title : null
    }, `切换到第二个章节（原高亮 ${chapterBefore || '无'}）`)
    const paragraph = document.querySelector('.chapter-html p, .chapter-plain p')
    assert(paragraph, '阅读器没有正文段落')
    const textNode = [...paragraph.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length >= 6)
    assert(textNode, '正文段落没有可选文字')
    // 在测试书的当前段内构造两次相同长句，选择第二处，核对 IPC 落库和实际 CSS 高亮范围。
    const repeated = '沿着河岸慢慢走到桥头，回过头时，远处那间小屋的灯刚刚亮起，河面上已经铺满了金色的晚霞。'
    const sample = document.createTextNode(repeated + repeated)
    textNode.after(sample)
    const range = document.createRange()
    range.setStart(sample, repeated.length)
    range.setEnd(sample, repeated.length * 2)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    document.querySelector('.reader').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    const selectionToolbar = await waitFor(() => document.querySelector('.selection-toolbar'), '划词工具栏')
    // 主区收敛到 ≤5 个高频动作 + 「更多」：溢出项仍可达（展开菜单后逐个校验），
    // 但浮条本身不再一排 9 个按钮盖住正文。
    const toolbarButtons = selectionToolbar.querySelectorAll(':scope > button')
    assert(
      toolbarButtons.length <= MAX_SELECTION_BUTTONS - 1,
      `划词工具栏主区动作过多：${toolbarButtons.length} 个（上限 ${MAX_SELECTION_BUTTONS - 1}）`,
    )
    const moreSelection = findButton(selectionToolbar, '更多')
    assert(moreSelection, '划词工具栏没有「更多」入口')
    moreSelection.click()
    const selectionMenu = await waitFor(
      () => document.querySelector('.selection-more-items'),
      '展开划词工具栏的「更多」',
    )
    for (const label of SELECTION_ACTIONS) {
      const hit =
        findButton(selectionToolbar, label) || findButton(selectionMenu, label)
      assert(hit, `划词动作不可达：${label}`)
    }
    assert(
      selectionMenu.textContent.includes('卡片随读薄自动生成'),
      '划词工具条没有说明卡片由读薄生成',
    )
    moreSelection.click()
    const highlightButton = findButton(selectionToolbar, '高亮')
    assert(highlightButton, '划词工具栏没有高亮按钮')
    highlightButton.click()
    await waitFor(() => !document.querySelector('.selection-toolbar'), '划词操作完成')
    const opened = expectObject('books:open 返回值', await window.api.openBook(book.id))
    const currentChapterId = expectField('books:open 返回的 book', opened.book && opened.book, 'currentChapterId')
    assert(currentChapterId, '阅读进度没有记录当前章')
    const settingsAfterOpen = expectObject('settings:get 返回值', await window.api.getSettings())
    assert(settingsAfterOpen.notesLanguage === 'zh', '外文读薄语言默认值应为简体中文')
    const aiJobs = expectArray('listAiJobs 接口', await window.api.listAiJobs())
    const chapterAiJobs = expectObject('getChapterAiJobs 返回值', await window.api.getChapterAiJobs(currentChapterId))
    assert('notes' in chapterAiJobs && 'format' in chapterAiJobs, '章节 AI 任务状态接口字段不完整')
    const bookAiJobs = expectObject('getBookAiJobs 返回值', await window.api.getBookAiJobs(book.id))
    assert('compose' in bookAiJobs, '成书 AI 任务状态接口字段不完整')
    assert(typeof window.api.translateChapter === 'function', '章节翻译接口不可用')
    assert('translate' in chapterAiJobs, '章节翻译任务状态接口字段不完整')
    // 高亮落库是异步的：原来 delay(250) 后立刻断言，慢机器上会在写库前就读一次。
    const readerMarks = await waitForAsync(async () => {
      const marks = expectArray('listChapterMarks 接口', await window.api.listChapterMarks(currentChapterId))
      return marks.length > 0 ? marks : null
    }, '划词高亮写入数据库（listChapterMarks 非空）')

    const saved = readerMarks.find(mark => mark.quote === repeated)
    assert(saved?.startOffset >= repeated.length, '划线未保存第二处选区位置')
    await waitFor(() => {
      const ranges = CSS.highlights.get('reader-mark-highlight')
      return ranges && [...ranges].some(r => r.startContainer === sample &&
        r.startOffset === repeated.length && r.toString() === repeated)
    }, '高亮准确覆盖第二处长句')
    sample.remove()

    // 章节头的「听读」与「播客」已合并成一个「听」下拉：先展开，再选「听读」。
    // 菜单项是「主标题 + 一行说明」两段文字，这里按前缀匹配，不要求全等。
    const listenMenu = document.querySelector('.chapter-head-actions .reader-listen-menu')
    assert(listenMenu, '章节头没有「听」下拉')
    listenMenu.open = true
    const readerListenButton = await waitFor(
      () => [...listenMenu.querySelectorAll('button')].find((node) => node.textContent.trim().startsWith('听读')) ?? null,
      '「听」下拉里的听读项',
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
      () => findButton(document, VOICE_LABEL, '[role="option"]'),
      '打开 A 音色下拉',
    )
    voiceOption.click()
    const savedVoiceA = await waitForAsync(async () => {
      const settings = expectObject('getSettings 返回值', await window.api.getSettings())
      return settings.qwenTtsVoiceA === 'longanlingxin_v3.1' ? settings.qwenTtsVoiceA : null
    }, '听读面板更改音色后保存到设置（settings.qwenTtsVoiceA = longanlingxin_v3.1）')
    assert(savedVoiceA === 'longanlingxin_v3.1', '听读面板音色设置读回值异常')
    const minimizeListen = readerListenPanel.querySelector('button[aria-label="最小化"]')
    assert(minimizeListen, '听读面板没有最小化按钮')
    minimizeListen.click()
    const miniPlayer = await waitFor(() => document.querySelector('.listen-mini'), '听读迷你播放器')
    const expandListen = findButton(miniPlayer, '展开')
    assert(expandListen, '迷你播放器没有展开按钮')
    expandListen.click()
    const expandedListenPanel = await waitFor(() => document.querySelector('.listen-panel'), '展开听读')
    const closeReaderListen = expandedListenPanel.querySelector('button[aria-label="关闭"]')
    assert(closeReaderListen, '听读面板没有关闭按钮')
    closeReaderListen.click()
    await waitFor(() => !document.querySelector('.listen-panel'), '关闭章节听读')
    step('阅读小结与流式问答')
    const moreReaderButton = findButton(document, '更多', '.chapter-head-actions button')
    assert(moreReaderButton, '阅读器没有更多操作入口')
    moreReaderButton.click()
    const summaryButton = await waitFor(
      () => findButton(document, '阅读小结', '.reader-more-menu button'),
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
    assert(firstChapter, '侧栏没有章节')
    const firstChapterTitle = firstChapter.getAttribute('data-tip') ?? ''
    const firstId = opened.chapters.find(item => item.title === firstChapterTitle)?.id
    assert(firstId, '无法定位首章')
    await window.api.saveReadingPosition({ bookId: book.id, chapterId: firstId, scrollRatio: 0.62, scrollTop: 0 })
    firstChapter.click()
    await waitFor(
      () => !document.querySelector('.reader-skeleton') && activeChapterTitle() === firstChapterTitle,
      `切回第一章（${firstChapterTitle}）`,
    )
    const reader = document.querySelector('.reader')
    const article = reader.querySelector('article')
    assert(getComputedStyle(article).transform === 'none', '章节切换时正文有位移动画')
    const rangeHeight = reader.scrollHeight - reader.clientHeight
    if (rangeHeight > 10) {
      assert(Math.abs(reader.scrollTop - rangeHeight * 0.62) < 2, '阅读页未直接恢复已保存进度')
      reader.scrollTop = 0
    }
    // 进度是防抖保存的：原来 delay(350) 之后就断言笔记写库，慢机器上 openBook 可能仍返回
    // 上一章的 currentChapterId，把「笔记没写进去」变成假故障。这里等库里真的落到这一章。
    const noteChapterId = await waitForAsync(async () => {
      const snapshot = expectObject('books:open 返回值', await window.api.openBook(book.id))
      const chapters = expectArray('books:open 返回的 chapters', snapshot.chapters)
      const persisted = snapshot.book?.currentChapterId
      const matched = chapters.find((chapter) => chapter.id === persisted && chapter.title === firstChapterTitle)
      return matched ? matched.id : null
    }, `阅读进度落库到第一章（${firstChapterTitle}）`)
    const noteCard = await waitFor(() => document.querySelector('.note-card'), '章节笔记卡片')
    assert(document.querySelector('.evidence-summary'), '笔记面板没有原文依据核查入口')
    const editNoteButton = findButton(noteCard, '编辑')
    assert(editNoteButton, '笔记卡片没有编辑按钮')
    editNoteButton.click()
    const noteTextarea = await waitFor(() => document.querySelector('.note-textarea'), '笔记编辑框')
    setInput(noteTextarea, 'UI 自动化修改后的笔记内容。')
    await waitFor(
      () => document.querySelector('.note-textarea')?.value === 'UI 自动化修改后的笔记内容。',
      '笔记编辑框回写输入',
    )
    const insertMermaid = findButton(document, '插入 Mermaid', '.note-card button')
    assert(insertMermaid, '笔记编辑没有插入 Mermaid 入口')
    // 这个按钮是开关，文案随状态变化（开启后变「隐藏预览」），两种文案都要匹配。
    const previewButton = () => findButton(document, ['预览 Markdown', '隐藏预览'], '.note-card button')
    const previewVisible = () => Boolean(document.querySelector('.note-editor-preview'))
    assert(previewButton(), '笔记编辑没有 Markdown 预览入口')
    // 原来只断言按钮存在、从不点击，「预览入口」这条链路等于没验过。这里真的点一次，
    // 断言预览区可见性发生变化，再点回原状态（下面「插入 Mermaid 后预览里出现图」依赖它）。
    const previewWasVisible = previewVisible()
    previewButton().click()
    await waitFor(() => previewVisible() !== previewWasVisible, 'Markdown 预览入口切换预览区')
    previewButton().click()
    await waitFor(() => previewVisible() === previewWasVisible, 'Markdown 预览入口还原预览区')
    insertMermaid.click()
    const notePreview = await waitFor(() => document.querySelector('.note-editor-preview'), '笔记 Markdown 预览')
    assert(notePreview.querySelector('.markdown'), '笔记预览没有渲染 Markdown')
    assert(
      notePreview.querySelector('.mermaid-diagram, code.language-mermaid'),
      '笔记预览没有识别 Mermaid 代码块',
    )
    const saveNoteButton = findButton(document, ['保存', '完成'], '.note-card button')
    assert(saveNoteButton, '笔记编辑没有保存按钮')
    saveNoteButton.click()
    await waitFor(() => !document.querySelector('.note-textarea'), '笔记保存完成')
    const chapterNotes = await waitForAsync(async () => {
      const notes = expectArray('listNotes 接口', await window.api.listNotes(book.id, noteChapterId))
      return notes.some((note) => note.content.includes('UI 自动化修改后的笔记内容')) ? notes : null
    }, '笔记编辑写入数据库（listNotes 命中修改后的内容）')
    assert(chapterNotes.length > 0, '笔记编辑后该章笔记为空')

    step('笔记编辑与整理目录')
    const organizeButton = document.querySelector('.sidebar-head button')
    assert(organizeButton?.textContent.trim() === '整理', '侧栏没有整理入口')
    organizeButton.click()
    await waitFor(() => document.querySelector('.organize-modal'), '打开整理目录')
    const chapterTrashButton = findButton(live('.organize-modal', '整理目录'), '章节回收站')
    assert(chapterTrashButton, '整理目录没有章节回收站入口')
    chapterTrashButton.click()
    const chapterTrash = await waitFor(() => document.querySelector('.trash-modal'), '打开章节回收站')
    assert(chapterTrash.textContent.includes('章节'), '章节回收站内容异常')
    const closeChapterTrash = chapterTrash.querySelector('button[aria-label="关闭"]')
    assert(closeChapterTrash, '章节回收站没有关闭按钮')
    closeChapterTrash.click()
    await waitFor(() => !document.querySelector('.trash-modal'), '关闭章节回收站')
    // 重新取一次：章节回收站期间的整理目录节点可能已被重挂，缓存引用会读到游离节点。
    const closeOrganize = live('.organize-modal', '章节回收站关闭后的整理目录').querySelector(
      'button[aria-label="关闭"]',
    )
    assert(closeOrganize, '整理目录没有关闭按钮')
    assert(!closeOrganize.disabled, '整理目录的关闭按钮被禁用')
    closeOrganize.click()
    await waitFor(() => !document.querySelector('.organize-modal'), '关闭整理目录')

    step('书签')
    const bookmarkButton = findButton(document, '书签', '.chapter-head-actions button')
    assert(bookmarkButton, '章节头部没有书签入口')
    bookmarkButton.click()
    const bookmarkRows = await waitFor(
      () => (document.querySelectorAll('.sidebar-bookmark').length ? document.querySelectorAll('.sidebar-bookmark') : null),
      '创建书签后的侧栏书签',
    )
    assert(bookmarkRows.length >= 1, '书签没有出现在侧栏')
    const bookmarkLabel = bookmarkRows[0].textContent.trim()
    assert(bookmarkLabel.length > 0, '书签没有标签')
    // 先确认第一次点击已经落库，再点第二次：同一位置不应再新增一条。
    // 原来是 delay(150) 后断言 DOM 数量，既猜写入时机又只看到渲染结果。
    const bookmarkTotal = async () =>
      expectArray('listBookmarks 接口', await window.api.listBookmarks(book.id)).length
    await waitForAsync(async () => ((await bookmarkTotal()) >= 1 ? true : null), '首次书签写入数据库')
    bookmarkButton.click()
    await staysAt(bookmarkTotal, 1, '同一位置重复点击新增了书签')
    assert(document.querySelectorAll('.sidebar-bookmark').length === 1, '侧栏书签数量与数据库不一致')
    const deleteBookmarkButton = document.querySelector('.sidebar-bookmark-row .chapter-delete')
    assert(deleteBookmarkButton, '书签行没有删除按钮')
    assert(getComputedStyle(deleteBookmarkButton).opacity !== '0', '书签删除按钮不可见')
    deleteBookmarkButton.click()
    await waitFor(() => document.querySelectorAll('.sidebar-bookmark').length === 0, '删除书签')

    step('小红书图文')
    const xhsButton = findButton(document, '小红书', '.chapter-head-actions button')
    assert(xhsButton, '章节头部没有小红书入口')
    xhsButton.click()
    await waitFor(() => document.querySelector('.xhs-modal'), '打开小红书图文', 10000)
    const xhsDialog = () => live('.xhs-modal', '小红书图文')
    const xhsPreview = await waitFor(
      () => xhsDialog().querySelector('.xhs-preview-frame img'),
      '小红书图文预览',
      10000,
    )
    // 预览图现在是 blob URL（不再内联整页 1080×1440 的 dataURL），两种形态都接受，
    // 但要等它真的解码出像素，否则「有 src 但渲染失败」也会蒙混过关。
    const xhsSrc = xhsPreview.getAttribute('src') ?? ''
    assert(/^(data:image|blob:)/.test(xhsSrc), `小红书图文没有生成预览图（src=${xhsSrc.slice(0, 32)}）`)
    await waitFor(() => xhsPreview.complete && xhsPreview.naturalWidth > 0, '小红书预览解码')
    const xhsCoverage = await waitFor(() => xhsDialog().querySelector('.xhs-coverage'), '小红书知识点覆盖报告')
    assert(xhsCoverage.textContent.includes('/'), '小红书覆盖报告没有知识点数量')
    const xhsSegments = [...xhsDialog().querySelectorAll('.xhs-controls .share-segmented')]
    const xhsScope = xhsSegments.find((segment) => hasButton(segment, '整本书'))
    assert(xhsScope, '小红书没有范围切换')
    assert(xhsDialog().querySelector('button[aria-label="选择章节"]'), '小红书章节范围没有章节选择')
    assert(hasButton(xhsDialog(), '苔绿'), '小红书没有苔绿主题')
    const xhsThumbs = xhsDialog().querySelectorAll('.xhs-thumb')
    assert(xhsThumbs.length >= 2, '小红书图文没有封面和内容页')
    const closeXhs = xhsDialog().querySelector('button[aria-label="关闭"]')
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
    // 输入回写是异步的：等受控输入真的收到值再回车，否则回车时过滤词还是空的。
    await waitFor(() => document.querySelector('input.map-search')?.value === '专注', '地图搜索框回写输入')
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

    const backToLibrary = findButton(document, '书架')
    assert(backToLibrary, '地图页找不到返回书架按钮')
    backToLibrary.click()
    await waitFor(() => document.querySelector('.book-card'), '返回书架')

    step('成书与发布包')
    await openBookActions()
    const composeButton = findButton(document, '成书', '.book-pop button')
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
    const composeNav = findButton(document, '成书', '.topbar button')
    assert(composeNav, '顶栏找不到成书入口')
    composeNav.click()
    await waitFor(() => document.querySelector('.compose-shell.is-active .compose-view'), '切回成书页')
    // 原来谓词返回的是「文案命中的第一个按钮」，没排除 disabled：命中的恰好是禁用态时
    // waitFor 拿到一个真值就直接返回，随后 click() 打在禁用按钮上成了空操作，
    // 后面等「发布包」超时，看不出真实原因。
    const mergeButton = await waitFor(() => {
      const candidate = findButton(document, ['只合并已有稿', '重新合并全文', '合并整本书'])
      return candidate && !candidate.disabled ? candidate : null
    }, '成书页没有可用的合并按钮', 10000)
    mergeButton.click()
    // 成书页把「发布包 / 分享卡 / 小红书图文」收进了「分享与导出」菜单（头部不再平铺）：
    // 先直接找，找不到就展开该菜单再找。
    // 菜单项是「图标 span + 文字 span」，`textContent.trim()` 会带上前面的 ⤓，等值匹配永远落空，
    // 所以这里按「包含」找；用 waitForAsync 是因为中间有一次「展开菜单 → 再查」的二次等待。
    const containsText = (node, text) => node.textContent.replace(/\s+/g, '').includes(text)
    const findPublish = async () => {
      const direct = [...document.querySelectorAll('button')].find((node) => containsText(node, '发布包'))
      if (direct) return direct
      const opener = findButton(document, '分享与导出')
      if (!opener) return null
      if (opener.getAttribute('aria-expanded') !== 'true') opener.click()
      await delay(120)
      const menu = document.querySelector('.compose-head-actions .reader-more-menu')
      if (!menu) return null
      return [...menu.querySelectorAll('button')].find((node) => containsText(node, '发布包')) ?? null
    }
    const publishButton = await waitForAsync(findPublish, '生成发布包入口', 15000)
    assert(hasButton(document, '导出排版 PDF'), '成书页没有导出 PDF 入口')
    publishButton.click()
    const publishDialog = await waitFor(() => document.querySelector('.publish-dialog'), '发布包弹窗')
    assert(publishDialog.getAttribute('aria-modal') === 'true', '发布包弹窗缺少对话框语义')
    const closePublish = publishDialog.querySelector('button[aria-label="关闭"]')
    assert(closePublish, '发布包弹窗没有关闭按钮')
    closePublish.click()
    await waitFor(() => !document.querySelector('.publish-dialog'), '关闭发布包弹窗')
    findButton(document, '对照写作').click()
    const draft = await waitFor(() => document.querySelector('.compose-editor'), '对照写作编辑器')
    await waitFor(() => document.querySelector('.source-text')?.textContent.trim(), '读取原文')
    const insert = await waitFor(() => findButton(document, '插入文稿'), '可插入的本章笔记')
    const beforeInsert = draft.value
    draft.setSelectionRange(0, 0)
    insert.click()
    await waitFor(() => draft.value.length > beforeInsert.length && draft.value.endsWith(beforeInsert), '在光标处插入且保留原稿')
    findButton(document, '保存修改').click()
    await waitFor(() => !findButton(document, '保存修改') && !findButton(document, '保存中…'), '保存对照写作稿件')
    const composeBack = findButton(document, '书架')
    assert(composeBack, '成书页找不到返回书架按钮')
    composeBack.click()
    await waitFor(() => document.querySelector('.book-card'), '从成书页返回书架')

    step('导入')
    const importButton = findButton(document, '导入')
    assert(importButton, '找不到导入按钮')
    importButton.click()
    await waitFor(() => document.querySelector('.import-modal'), '打开导入弹窗')
    const importDialog = () => live('.import-modal', '导入弹窗')
    const highlightTab = findButton(importDialog(), '划线 / 标注', '[role="tab"]')
    assert(highlightTab, '导入弹窗没有划线入口')
    highlightTab.click()
    const wechatButton = await waitFor(
      () => findButton(importDialog(), '导入微信读书笔记'),
      '微信读书导入入口',
    )
    assert(wechatButton.isConnected, '划线入口的微信读书按钮挂载后立刻被卸载了')
    const textTab = findButton(importDialog(), '粘贴文本', '[role="tab"]')
    assert(textTab, '导入弹窗没有粘贴文本入口')
    textTab.click()
    const textField = await waitFor(() => importDialog().querySelector('.import-pane textarea'), '粘贴文本输入框')
    const titleField = importField(importDialog(), '标题')
    const authorField = importField(importDialog(), '作者')
    assert(titleField && authorField && textField, '导入弹窗字段不完整')
    setInput(titleField, 'UI 导入测试')
    setInput(authorField, '测试作者')
    setInput(
      textField,
      '第一章\n\n这是通过界面导入的正文，用来验证粘贴文本、切章和打开阅读器的完整流程。\n\n第二章\n\n这是第二章的正文，长度足够被识别成一个独立章节。',
    )
    // 受控输入的回写是异步的：原来 delay(100) 后立刻断言，慢机器上会读到自己刚 set 的值
    // 而 React 还没同步 state；改为轮询到值出现（超时信息里带着实际值）。
    await waitFor(
      () => importField(importDialog(), '标题')?.value === 'UI 导入测试',
      '导入标题回写到受控输入',
    )
    const importTextButton = findButton(importDialog(), '导入文本')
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
    findButton(document, '高级筛选', '.notes-layout button').click()
    const noteAudit = await waitFor(() => document.querySelector('.notes-audit'), '笔记审计摘要')
    assert(noteAudit.textContent.includes('笔记审计'), '笔记审计摘要缺少标题')
    const exportNotesButton = findButton(document, '导出 Markdown', '.notes-library-actions button')
    assert(exportNotesButton, '笔记库没有 Markdown 导出入口')
    const trashButton = findButton(document, '回收站')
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
    const dateTrigger = await waitFor(() => document.querySelector('.content-series-date'), '连载日期')
    dateTrigger.focus()
    dateTrigger.click()
    const focusedDate = await waitFor(() => document.activeElement?.closest('.calendar-days button'), '日历初始焦点')
    focusedDate.dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowRight', bubbles:true, cancelable:true }))
    await waitFor(() => document.activeElement?.closest('.calendar-days button') && document.activeElement !== focusedDate, '键盘切换日期')
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))
    await waitFor(() => !document.querySelector('.calendar-sheet') && document.activeElement === dateTrigger, '日历关闭并归还焦点')
    const contentPager = await waitFor(() => document.querySelector('.content-pager'), '内容库分页')
    assert(contentPager.textContent.includes('/'), '内容库分页缺少页码')
    const contentSearch = document.querySelector('.content-toolbar input')
    assert(contentSearch, '内容库没有搜索框')
    const compareVersionButton = findButton(document, '对比版本', '.content-actions button')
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
      () => findButton(document, '回收站', '[role="option"]'),
      '回收站筛选项',
    )
    trashOption.click()
    await waitFor(
      () => document.querySelector('.content-row')?.textContent.includes('回收站条目'),
      '回收站列表',
    )
    const purgeButton = findButton(document, '彻底删除', '.content-actions button')
    assert(purgeButton, '回收站没有彻底删除按钮')
    purgeButton.click()
    const confirmPurge = await waitFor(() => document.querySelector('.confirm-dialog .primary-button'), '彻底删除确认框')
    confirmPurge.click()
    await waitFor(() => document.querySelectorAll('.content-row').length === 0, '彻底删除后列表更新')

    step('工作台与播客')
    // 顶栏入口文案已统一为「AI 工作台」（旧文案「AI 工具」并入更多菜单）。
    const labButton = await topNav('AI 工作台', 'AI 工具', '工作台')
    assert(labButton, '找不到工作台按钮')
    labButton.click()
    await waitFor(() => document.querySelector('.lab-view'), '打开工作台')
    const podcastNav = await waitFor(
      () => findButton(document, '双人播客', '.lab-rail button'),
      '工作台双人播客入口',
      10000,
    )
    podcastNav.click()
    await waitFor(() => document.querySelector('.lab-tool-head h2')?.textContent.trim() === '双人播客', '切换到双人播客')
    await waitFor(() => document.querySelector('.lab-tool-pane.is-active'), '双人播客面板')
    const podcastPane = () => live('.lab-tool-pane.is-active', '双人播客面板')
    const podcastRun = () => findButton(podcastPane(), '运行')
    const runPodcast = podcastRun()
    assert(runPodcast, '双人播客没有运行按钮')
    await waitFor(() => !podcastRun()?.disabled, '双人播客准备就绪')
    podcastRun().click()
    const podcastResult = await waitFor(
      () => podcastPane().querySelector('.lab-result .lab-markdown'),
      '生成播客脚本',
      10000,
    )
    const podcastText = podcastResult.textContent ?? ''
    assert(/A\s*[：:]/.test(podcastText) && /B\s*[：:]/.test(podcastText), '播客文稿没有 A/B 对话')
    assert(!hasButton(podcastPane(), '听'), '播客文稿仍然提供播放入口')
    const podcastButtons = [...podcastPane().querySelectorAll('.lab-result-actions button')].map((button) =>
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
      a11ySeriousViolations: seriousViolations.length,
      unnamedButtons: unnamedButtons.length,
      imagesWithoutAlt: imagesWithoutAlt.length,
    }
  } catch (error) {
    // 顶层兜底：assert/waitFor 之外的异常（TypeError、DOM API 抛错、IPC 拒绝）不会自带
    // 步骤信息。这里补上最近一步与界面现场后重新抛出，让 executeJavaScript 拒绝、
    // 进程以非零码退出，而不是只留下一条无从下手的堆栈。
    const message = error instanceof Error ? error.message : String(error)
    const wrapped = new Error(`${message}｜${uiSnapshot()}`)
    wrapped.stack = error instanceof Error ? error.stack : undefined
    throw wrapped
  } finally {
    // 不论成败都收掉浮层、还原测量用的 body 样式，避免半开的弹窗状态留在 DOM 里。
    cleanupOverlays()
  }
})()
