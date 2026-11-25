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

  // 通过搜索等方式切换了书，但视图仍在成书页时，直接为当前书挂载。
  useEffect(() => {
    if (mainView === 'compose' && bookId) setComposeMountedBookId(bookId)
  }, [mainView, bookId])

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
