(async () => {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const waitFor = async (check, message, timeout = 15000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const value = check()
      if (value) return value
      await delay(100)
    }
    throw new Error(`等待超时：${message}`)
  }
  /**
   * 只在给定容器里按文案找按钮，中英两版都传进来（en.json: 更多→More、原版 PDF→Original PDF）。
   * 原来那个 `document.querySelectorAll('button')` 的全局查找永远不会命中：「原版 PDF」只渲染在
   * `.reader-more-menu` 里（Reader.tsx:1293 起，菜单未展开时 DOM 里根本没有这个节点），
   * 属于死分支；而且全局范围一旦撞到隐藏节点/重复副本，就会点到不可见元素，
   * 后面等 `.pdf-viewer` 超时也看不出原因。
   */
  const findButton = (scope, texts) => {
    const wanted = texts.map((text) => text.toLowerCase())
    return [...document.querySelectorAll(`${scope} button`)].find(
      (button) => wanted.indexOf((button.textContent ?? '').trim().toLowerCase()) !== -1,
    ) || null
  }
  // 用 waitFor 的返回值点击：原来丢弃返回值后又 re-query 一次，两次查询之间列表重渲染
  // 就可能点到已卸载的节点（或直接 null.click()）。
  const card = await waitFor(() => document.querySelector('.book-card'), '书架书籍')
  // PDF 封面依赖 macOS PDFKit/Swift，CI 环境可能没有；没有封面时书架会显示文字封面。
  card.click()
  await waitFor(() => document.querySelector('.reader article'), '打开 PDF 阅读器')
  // 入口在章节头部「更多」菜单里：先开菜单，再在菜单里找。
  const moreButton = await waitFor(() => findButton('.chapter-head-actions', ['更多', 'More']), '章节头部的「更多」按钮')
  moreButton.click()
  const pdfButton = await waitFor(
    () => findButton('.reader-more-menu', ['原版 PDF', 'Original PDF']),
    '更多菜单里的原版 PDF',
    5000,
  )
  pdfButton.click()
  const viewer = await waitFor(() => document.querySelector('.pdf-viewer'), '打开原版查看器')
  // 未渲染的 <canvas> 默认尺寸就是 300×150，所以 `canvas.width > 100` 永远成立（空过）。
  // 改为验证画布真的被画过：稀疏采样，统计不透明像素（默认画布是全透明的）。
  // 渲染失败是异步的：getPage / render 抛错之后才 setError、才挂载 .inline-error。
  // 原来在「画布已绘制」之后只静态查一次，真正异常基本查不到，最后会以「缩放超时」
  // 之类误导性信息失败；文案为空时还会抛一个空 message。并进等待谓词，出现就立刻带着
  // 真实文案失败。
  const renderError = () => {
    const node = viewer.querySelector('.inline-error')
    if (!node) return null
    const text = (node.textContent || '').trim()
    return text || 'PDF 渲染失败（.inline-error 没有文案）'
  }
  const painted = await waitFor(() => {
    const failure = renderError()
    if (failure) throw new Error(`PDF 渲染失败：${failure}`)
    const element = viewer.querySelector('canvas')
    if (!element) return null
    if (element.width === 300 && element.height === 150) return null
    try {
      const context = element.getContext('2d')
      if (!context) return null
      const { data } = context.getImageData(0, 0, element.width, element.height)
      let opaque = 0
      for (let index = 3; index < data.length; index += 4 * 37) {
        if (data[index] > 200) {
          opaque += 1
          if (opaque > 20) return { width: element.width, height: element.height }
        }
      }
      return null
    } catch (error) {
      return null
    }
  }, 'PDF 画布渲染', 20000)
  const canvas = viewer.querySelector('canvas')
  if (!canvas) throw new Error('PDF 查看器里没有 canvas 节点')
  const pageInput = viewer.querySelector('input[type="number"]')
  if (!pageInput || pageInput.value !== '1') throw new Error('PDF 页码没有从第一章开始')
  // 基线在「画布已真正绘制」之后才采集（painted 保证了这一点），所以 style.width 不是空串，
  // 后续的宽度变化只可能来自点击放大。谓词里重新查询节点，避免持有已被 React 卸载的旧引用。
  const beforeWidth = canvas.style.width
  if (!beforeWidth) throw new Error('PDF 画布已绘制但没有写入 style.width，无法校验缩放')
  const zoomLabel = () => (viewer.querySelector('.pdf-zoom')?.textContent ?? '').trim()
  const beforeZoom = zoomLabel()
  const zoomIn = [...viewer.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === '放大')
  if (!zoomIn) throw new Error('PDF 查看器没有放大按钮')
  zoomIn.click()
  // 同时校验倍率文案与画布宽度：只比 style.width 时，一旦取整后宽度没变就会误报超时；
  // 只比文案时又无法证明真的重绘了。
  const zoomed = await waitFor(() => {
    const failure = renderError()
    if (failure) throw new Error(`PDF 缩放后渲染失败：${failure}`)
    const node = viewer.querySelector('canvas')
    if (!node) return null
    const label = zoomLabel()
    if (label === beforeZoom) return null
    if (node.style.width === beforeWidth) return null
    return { label, width: node.style.width }
  }, `PDF 缩放生效（倍率 ${beforeZoom || '缺失'}，宽度 ${beforeWidth}）`)
  return {
    cover: true,
    canvas: `${painted.width}x${painted.height}`,
    page: pageInput.value,
    zoom: true,
    zoomFrom: beforeZoom,
    zoomTo: zoomed.label,
    widthFrom: beforeWidth,
    widthTo: zoomed.width,
  }
})()
