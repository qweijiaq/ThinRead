import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { useCallback, useState } from 'react'

import type { BookSummary, ChapterContent, ChapterMeta } from '../../shared/types.js'

export type RenameTarget =
  | { kind: 'book'; bookId: string; value: string; author: string }
  | { kind: 'chapter'; chapterId: string; value: string }
  | { kind: 'part'; bookId: string; partIndex: number; value: string }

interface RenameOptions {
  bookId: string | null
  setBooks: React.Dispatch<React.SetStateAction<BookSummary[]>>
  setBook: React.Dispatch<React.SetStateAction<BookSummary | null>>
  setChapters: React.Dispatch<React.SetStateAction<ChapterMeta[]>>
  setChapter: React.Dispatch<React.SetStateAction<ChapterContent | null>>
}

export interface RenameState {
  renameTarget: RenameTarget | null
  setRenameTarget: React.Dispatch<React.SetStateAction<RenameTarget | null>>
  startRenameBook(target: BookSummary): void
  startRenameChapter(target: ChapterMeta): void
  startRenamePart(partIndex: number, title: string): void
  saveRename(value: string, secondary?: string): Promise<void>
}

/**
 * IPC 写入失败统一包装：`RenameDialog` 把 `err.message` 原样渲染到 inline-error，
 * 直接抛原始错误会把 Electron/序列化/主进程堆栈信息给用户看。
 * 原始错误仍然落到 console，便于排查。
 */
function failRename(err: unknown): never {
  console.error('[rename] 保存失败', err)
  throw new Error(t('保存失败，请稍后重试。'))
}

/** 书名/作者、章节名和分篇名的重命名。 */
export function useRename(options: RenameOptions): RenameState {
  const { bookId, setBooks, setBook, setChapters, setChapter } = options
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null)

  const startRenameBook = useCallback((target: BookSummary) => {
    setRenameTarget({ kind: 'book', bookId: target.id, value: target.title, author: target.author })
  }, [])

  const startRenameChapter = useCallback((target: ChapterMeta) => {
    setRenameTarget({ kind: 'chapter', chapterId: target.id, value: target.title })
  }, [])

  const startRenamePart = useCallback(
    (partIndex: number, title: string) => {
      if (!bookId) return
      setRenameTarget({ kind: 'part', bookId, partIndex, value: title })
    },
    [bookId],
  )

  const saveRename = useCallback(
    async (value: string, secondary?: string) => {
      // 之前是静默 return：调用方（RenameDialog）会当成保存成功并关闭对话框，编辑内容被无声丢弃。
      if (!renameTarget) throw new Error(t('没有正在编辑的名称，请重新打开对话框。'))
      const title = value.replace(/\s+/g, ' ').trim()
      // 与主进程 `cleanTitle()` 的按类型报错保持一致（书名 / 章节名 / 分篇名），
      // 否则同一个约束在渲染端和主进程会给出两套文案。
      const label =
        renameTarget.kind === 'book' ? t('书名') : renameTarget.kind === 'chapter' ? t('章节名') : t('分篇名')
      if (!title) throw new Error(`${label}${t('不能为空。')}`)
      if (renameTarget.kind === 'book') {
        const updated = await bridge
          .renameBook(renameTarget.bookId, title, secondary === undefined ? renameTarget.author : secondary.trim())
          .catch(failRename)
        setBooks((current) => current.map((item) => (item.id === updated.id ? updated : item)))
        setBook((current) => (current?.id === updated.id ? updated : current))
        return
      }
      if (renameTarget.kind === 'chapter') {
        await bridge.renameChapter(renameTarget.chapterId, title).catch(failRename)
        setChapters((current) =>
          current.map((item) => (item.id === renameTarget.chapterId ? { ...item, title } : item)),
        )
        setChapter((current) => (current && current.id === renameTarget.chapterId ? { ...current, title } : current))
        return
      }
      // 分篇标记只存在于「当前打开的书」：主进程按 book_id + part_index 精确更新，
      // 而渲染层的 `chapters` 可能已经是另一本书的数据（对话框开着的期间切了书/重载了目录）。
      // 不做作用域校验就会把这本的分篇名写进另一本书所有同 partIndex 的章节上。
      const inScope = bookId === renameTarget.bookId
      await bridge.renamePart(renameTarget.bookId, renameTarget.partIndex, title).catch(failRename)
      if (!inScope) return
      setChapters((current) =>
        current.map((item) => (item.partIndex === renameTarget.partIndex ? { ...item, partTitle: title } : item)),
      )
      setChapter((current) =>
        current && current.partIndex === renameTarget.partIndex ? { ...current, partTitle: title } : current,
      )
    },
    [bookId, renameTarget, setBook, setBooks, setChapter, setChapters],
  )

  return {
    renameTarget,
    setRenameTarget,
    startRenameBook,
    startRenameChapter,
    startRenamePart,
    saveRename,
  }
}
