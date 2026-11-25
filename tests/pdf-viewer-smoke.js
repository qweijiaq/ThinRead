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
  // 用 waitFor 的返回值点击：原来丢弃返回值后又 re-query 一次，两次查询之间列表重渲染
  // 就可能点到已卸载的节点（或直接 null.click()）。
  const card = await waitFor(() => document.querySelector('.book-card'), '书架书籍')
  // PDF 封面依赖 macOS PDFKit/Swift，CI 环境可能没有；没有封面时书架会显示文字封面。
  card.click()
  await waitFor(() => document.querySelector('.reader article'), '打开 PDF 阅读器')
  let pdfButton = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '原版 PDF')
  if (!pdfButton) {
    const moreButton = [...document.querySelectorAll('.chapter-head-actions button')].find(
      (button) => button.textContent.trim() === '更多',
    )
    if (moreButton) {
      moreButton.click()
      pdfButton = await waitFor(
        () => [...document.querySelectorAll('.reader-more-menu button')].find((button) => button.textContent.trim() === '原版 PDF'),
        '更多菜单里的原版 PDF',
      )
    }
  }
  if (!pdfButton) throw new Error('找不到原版 PDF 按钮')
  pdfButton.click()
  const viewer = await waitFor(() => document.querySelector('.pdf-viewer'), '打开原版查看器')
  // 未渲染的 <canvas> 默认尺寸就是 300×150，所以 `canvas.width > 100` 永远成立（空过）。
  // 改为验证画布真的被画过：稀疏采样，统计不透明像素（默认画布是全透明的）。
  const painted = await waitFor(() => {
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
  const error = viewer.querySelector('.inline-error')
  if (error) throw new Error(error.textContent)
  const pageInput = viewer.querySelector('input[type="number"]')
  if (!pageInput || pageInput.value !== '1') throw new Error('PDF 页码没有从第一章开始')
  const beforeWidth = canvas.style.width
  const zoomIn = [...viewer.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === '放大')
  if (!zoomIn) throw new Error('PDF 查看器没有放大按钮')
  zoomIn.click()
  await waitFor(() => canvas.style.width !== beforeWidth, 'PDF 缩放生效')
  return { cover: true, canvas: `${painted.width}x${painted.height}`, page: pageInput.value, zoom: true }
})()
