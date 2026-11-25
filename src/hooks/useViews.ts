import { useCallback, useEffect, useRef, useState } from 'react'

export type MainView = 'reader' | 'notes' | 'map' | 'lab' | 'compose' | 'content' | 'stats' | 'weekly' | 'manual'

interface ViewOptions {
  bookId: string | null
  /** 返回 false 表示打开失败（已由 useBookshelf 提示过）。 */
  openBook(bookId: string): Promise<boolean | void>
  clearBook(): void
  resetGeneration(): void
  resetOrganize(): void
}

export interface ViewState {
  settingsOpen: boolean
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>
  searchOpen: boolean
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
  mainView: MainView
  setMainView: React.Dispatch<React.SetStateAction<MainView>>
  labMounted: boolean
  setLabMounted: React.Dispatch<React.SetStateAction<boolean>>
  /** 成书页一旦打开就保持挂载，切视图时不会丢失进度和结果。 */
  composeMountedBookId: string | null
  contentFocusId: string | null
  setContentFocusId: React.Dispatch<React.SetStateAction<string | null>>
  leaveReader(): void
  openLab(): void
  openCompose(bookId?: string): Promise<void>
}

/** 顶栏视图切换和对话框开关：书架/阅读器/地图/工作台/成书/内容库。 */
export function useViews(options: ViewOptions): ViewState {
  const { bookId, openBook, clearBook, resetGeneration, resetOrganize } = options
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [mainView, setMainView] = useState<MainView>('reader')
  const [labMounted, setLabMounted] = useState(false)
  const [composeMountedBookId, setComposeMountedBookId] = useState<string | null>(null)
  const [contentFocusId, setContentFocusId] = useState<string | null>(null)
  // 视图切换代数：openCompose 期间用户可能已经离开阅读器或又点了另一本书，
  // 只有最后发起、且确实打开成功的那次可以改视图。
  const composeSeq = useRef(0)

  const leaveReader = useCallback(() => {
    composeSeq.current += 1
    resetGeneration()
    clearBook()
    setComposeMountedBookId(null)
    setMainView('reader')
    resetOrganize()
  }, [clearBook, resetGeneration, resetOrganize])

  const openLab = useCallback(() => {
    setLabMounted(true)
    setMainView('lab')
  }, [])

  const openCompose = useCallback(
    async (targetBookId?: string) => {
      const seq = ++composeSeq.current
      if (targetBookId && bookId !== targetBookId) {
        try {
          const opened = await openBook(targetBookId)
          // openBook 内部已经提示过错误；失败时留在原视图，不要挂载一本没打开的书。
          if (opened === false) return
        } catch {
          // 调用方以 void openCompose(...) 使用本函数，抛出去会变成未捕获的 rejection。
          return
        }
        if (seq !== composeSeq.current) return
      }
      const mounted = targetBookId ?? bookId
      if (mounted) setComposeMountedBookId(mounted)
      setMainView('compose')
    },
    [bookId, openBook],
  )

  /**
   * 成书页的挂载目标只在**进入** compose 时确定（`openCompose` 显式设置），之后即使 `bookId`
   * 变了也不再改写它。
   *
   * 原来这里是 `if (mainView === 'compose' && bookId) setComposeMountedBookId(bookId)`，
   * 只在 `mainView`/`bookId` 变化时跑：用户正在成书页看生成结果或写草稿时，任何导致
   * `bookId` 变化的动作（搜索切书、`refreshBook`、翻页重新 open）都会把挂载目标换掉，
   * `App.tsx` 的 `<BookCompose key={book.id}>` 随之重挂载，进度与未保存的编辑一起丢掉——
   * 与「成书页一旦打开就保持挂载」的契约相反。
   *
   * 只保留两件确实需要 effect 的事：
   * 1) 进入 compose 时还没有挂载目标（不是走 `openCompose` 进来的）→ 用当前书兜底；
   * 2) 书被关闭/删除且没有挂载目标 → 退回阅读器/书架，不要停在空白成书页。
   */
  useEffect(() => {
    if (mainView !== 'compose') return
    if (!bookId && !composeMountedBookId) {
      setMainView('reader')
      return
    }
    setComposeMountedBookId((current) => current ?? bookId)
  }, [mainView, bookId, composeMountedBookId])

  return {
    settingsOpen,
    setSettingsOpen,
    searchOpen,
    setSearchOpen,
    mainView,
    setMainView,
    labMounted,
    setLabMounted,
    composeMountedBookId,
    contentFocusId,
    setContentFocusId,
    leaveReader,
    openLab,
    openCompose,
  }
}
