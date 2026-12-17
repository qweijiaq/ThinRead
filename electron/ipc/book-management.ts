
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import {  ipcMain } from 'electron'




import {  logWarn } from '../logger.js'

import { bookStorageDir } from '../safe-path.js'

import {
  applyChapterFlags,
  deleteChapters,
  listTrashedChapters,
  restoreTrashedChapter,
  purgeTrashedChapter,
  emptyChapterTrash,
  getReadingPosition,
  saveReadingPosition,
  saveReadingPage,
  getReadingStatsRecord,
  mergeReadingStatsRecord,
  recordReadingStats,
  saveWeeklyReview,
  listWeeklyReviews,
  listBookmarks,
  createBookmark,
  deleteBookmark,
  deleteBook as deleteBookRow,
  snapshotBookForTrash,
  saveBookTrash,
  listTrashedBooks,
  restoreTrashedBook,
  purgeTrashedBook,
  emptyBookTrash,
  getBookCover,
  getBookRecord,
  updateBookCover,
  getBookSummary,
  mergeBooks,
  splitBook,
  getChapter,
  getChapters,
  getChapterTexts,
  replaceBookChaptersAsync,
  // 成书质量元数据与译文台账（`electron/db-content.ts`）。
  setProgress } from '../db.js'












































































import { classifyChapters } from '../ai/classify.js'
import { listProviderModels } from '../ai/models.js'



























import { classifyImportedChapters, reparseBookFile } from '../import.js'



import { getActiveSettings, getUiPreferences, saveUiPreferences } from '../settings.js'








import { getTtsStatus, synthesizeTts } from '../tts.js'


import type { 
  LocalModelDetection,
  ReadingBookmark } from '../../shared/types.js'





























import { 
  bookmarkDraftArgs,
  bookChapterArgs,
  bookIdArgs,
  bookReparseArgs,
  chapterFlagsArgs,
  chapterIdArgs,
  chapterIdsArgs,
  idArgs,
  mergeBooksArgs,
  preferencesSaveArgs,
  readingPageSaveArgs,
  readingPositionArgs,
  readingStatsMergeArgs,
  readingStatsRecordArgs,
  splitBookArgs,
  ttsSynthesizeArgs,
  weeklySaveArgs } from '../../shared/ipc-schemas.js'




















































































import { parseIpc } from '../ipc/parse.js'
/** 注册书籍管理IPC。 */
export function registerBookManagementIpc(ctx: { dataDir: string; cancelNotesRuns: (...args: any[]) => any; cancelFormats: (...args: any[]) => any; cancelTranslations: (...args: any[]) => any; autoBackup: (label: string) => Promise<unknown> | unknown; cancelComposeRuns: (...args: any[]) => any; getActiveImport: () => AbortController | null; setActiveImport: (controller: AbortController | null) => void; trackedWrite: <T>(task: () => Promise<T>) => Promise<T> }): void {
  const { dataDir, cancelNotesRuns, cancelFormats, cancelTranslations, cancelComposeRuns, autoBackup, trackedWrite } = ctx
  ipcMain.handle('books:reparse', async (event, rawBookId: unknown, rawOptions: unknown) => {
    const [bookId, options] = parseIpc('books:reparse', bookReparseArgs, [rawBookId, rawOptions])
    cancelNotesRuns({ bookId }, event.sender)
    cancelFormats({ bookId }, event.sender)
    cancelTranslations({ bookId }, event.sender)
    cancelComposeRuns({ bookId }, event.sender)
    const record = getBookRecord(bookId)
    if (!record) throw new Error('找不到这本书')
    await autoBackup(`重新解析《${record.title}》前`)
    // `activeImport` 是单槽位：直接覆盖会让先前启动的导入失去唯一引用，
    // `books:import-cancel` 再也终止不了它，而且新解析会和旧导入并发写同一批章节。
    ctx.getActiveImport()?.abort()
    const controller = new AbortController()
    ctx.setActiveImport(controller)
    try {
      const parsed = await reparseBookFile(
        record,
        dataDir,
        {
          skipReferences: options?.skipReferences === true,
          deepPdf: options?.deepPdf === true },
        (progress) => {
          if (!event.sender.isDestroyed()) event.sender.send('docling:progress', { ...progress, bookId })
        },
        controller.signal,
      )
      const chapters = classifyImportedChapters(parsed.chapters)
      return await trackedWrite(() =>
        replaceBookChaptersAsync(bookId, { title: parsed.title, author: parsed.author, chapters }),
      )
    } finally {
      if (ctx.getActiveImport() === controller) ctx.setActiveImport(null)
    }
  })
  ipcMain.handle('books:merge', async (_event, rawIds: unknown, rawTitle: unknown, rawAuthor: unknown) => {
    const [bookIds, title, author] = parseIpc('books:merge', mergeBooksArgs, [rawIds, rawTitle, rawAuthor])
    const ids = [...new Set(bookIds)]
    const target = getBookSummary(ids[0]!)
    if (!target) throw new Error('找不到要合并的第一本书。')
    await autoBackup(`合并 ${ids.length} 本书前`)
    const targetDir = path.join(dataDir, 'books', target.id)
    await fs.mkdir(targetDir, { recursive: true })
    // 先校验所有要删除的目录，避免合并成功后才发现某个 id 非法、留下半套数据。
    const removableDirs = ids.slice(1).map((id) => bookStorageDir(dataDir, id))
    const mergedPath = path.join(targetDir, 'source-merged.txt')
    // 逐章写盘：合并上限是 100 本书，先拼成一个大字符串再 writeFile 会同时占住
    // 「整本书库的正文副本 + 一次写的编码缓冲」两份内存，上千章的书库下很容易出现卡顿。
    const handle = await fs.open(mergedPath, 'w')
    try {
      let first = true
      for (const id of ids) {
        for (const chapter of getChapterTexts(id, { includeHidden: true })) {
          await handle.write(`${first ? '' : '\n\n'}# ${chapter.title}\n\n${chapter.text}`)
          first = false
        }
      }
    } catch (error) {
      await handle.close().catch(() => undefined)
      await fs.rm(mergedPath, { force: true })
      throw error
    }
    await handle.close()
    try {
      const merged = mergeBooks(ids, title ?? '', author ?? '', mergedPath)
      await Promise.all(removableDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })))
      return merged
    } catch (error) {
      await fs.rm(mergedPath, { force: true })
      throw error
    }
  })
  ipcMain.handle('books:split', async (_event, rawBookId: unknown, rawChapterId: unknown, rawTitle: unknown) => {
    const [bookId, fromChapterId, title] = parseIpc('books:split', splitBookArgs, [
      rawBookId,
      rawChapterId,
      rawTitle,
    ])
    const book = getBookSummary(bookId)
    if (!book) throw new Error('找不到这本书。')
    const chapters = getChapters(bookId)
    const splitIndex = chapters.findIndex((chapter) => chapter.id === fromChapterId)
    if (splitIndex <= 0 || splitIndex >= chapters.length) throw new Error('拆分点两侧都必须有章节。')
    await autoBackup(`拆分《${book.title}》前`)
    const newBookId = crypto.randomUUID()
    const bookDir = path.join(dataDir, 'books', newBookId)
    await fs.mkdir(bookDir, { recursive: true })
    const movedText = chapters
      .slice(splitIndex)
      .map((chapter) => `# ${chapter.title}\n\n${getChapter(chapter.id).text}`)
      .join('\n\n')
    const storedPath = path.join(bookDir, 'source.txt')
    await fs.writeFile(storedPath, movedText, 'utf8')
    const originalDir = path.join(dataDir, 'books', bookId)
    await fs.mkdir(originalDir, { recursive: true })
    const prefixPath = path.join(originalDir, 'source-split.txt')
    const prefixText = chapters
      .slice(0, splitIndex)
      .map((chapter) => `# ${chapter.title}\n\n${getChapter(chapter.id).text}`)
      .join('\n\n')
    await fs.writeFile(prefixPath, prefixText, 'utf8')
    try {
      return splitBook(bookId, fromChapterId, title ?? '', storedPath, newBookId, prefixPath)
    } catch (error) {
      await fs.rm(bookDir, { recursive: true, force: true })
      throw error
    }
  })
  ipcMain.handle('books:delete', async (event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:delete', bookIdArgs, [rawBookId])
    cancelNotesRuns({ bookId }, event.sender)
    cancelFormats({ bookId }, event.sender)
    cancelTranslations({ bookId }, event.sender)
    // 成书任务也要停：否则这本书被删掉后 `composeBook` 仍会跑完并
    // `saveLabArtifact({ tool: 'book-compose', scope: 'book:<已删除的 bookId>' })`，
    // 留下孤儿内容行，还继续烧 token。
    cancelComposeRuns({ bookId }, event.sender)
    const record = getBookRecord(bookId)
    if (record) await autoBackup(`删除《${record.title}》前`)
    const payload = snapshotBookForTrash(bookId)
    if (!payload) throw new Error('这本书不存在。')
    const bookDir = bookStorageDir(dataDir, bookId)
    const trashDir = path.join(dataDir, 'trash', 'books', bookId)
    await fs.mkdir(path.dirname(trashDir), { recursive: true })
    await fs.rm(trashDir, { recursive: true, force: true }).catch(() => undefined)
    let moved = false
    try {
      await fs.rename(bookDir, trashDir)
      moved = true
    } catch {
      // 原始目录已经不存在时仍然保留数据库快照。
    }
    try {
      saveBookTrash(bookId, payload, path.relative(dataDir, trashDir))
      deleteBookRow(bookId)
    } catch (error) {
      if (moved) await fs.rename(trashDir, bookDir).catch(() => undefined)
      throw error
    }
  })
  ipcMain.handle('books:trash-list', () => listTrashedBooks())
  ipcMain.handle('books:trash-restore', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:trash-restore', bookIdArgs, [rawBookId])
    const book = restoreTrashedBook(bookId)
    if (!book) throw new Error('回收站里没有这本书，或原书已经存在。')
    const trashDir = path.join(dataDir, 'trash', 'books', bookId)
    const bookDir = bookStorageDir(dataDir, bookId)
    const relativeTrash = path.relative(dataDir, trashDir)
    try {
      await fs.mkdir(path.dirname(bookDir), { recursive: true })
      await fs.rename(trashDir, bookDir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EXDEV') {
        // 跨卷（数据目录在另一个挂载点）：rename 一定失败，用复制 + 删除完成移动，
        // 否则书「恢复成功」但文件永远搬不回来。
        try {
          await fs.cp(trashDir, bookDir, { recursive: true })
          await fs.rm(trashDir, { recursive: true, force: true })
        } catch (copyError) {
          await rollbackTrashRestore(bookId, relativeTrash, book, copyError)
        }
      } else if (code === 'ENOENT') {
        // 源文件可能已被清理；数据库行仍能恢复阅读和笔记，但要留痕。
        logWarn('trash', '恢复书籍时回收站目录不存在，只恢复了数据库记录', { relative: relativeTrash })
      } else {
        await rollbackTrashRestore(bookId, relativeTrash, book, error)
      }
    }
    return book
  })
  /**
   * 回收站目录搬不回去时把数据库记录放回回收站：
   * `restoreTrashedBook()` 已经把记录从回收站移回正式表，若不回滚，
   * `trash/books/<id>` 会变成没有任何记录指向的孤儿目录（`trash-purge`/`trash-empty`
   * 都依赖数据库记录，永远清不到它），而用户看到的是一本打不开的书。
   */
  const rollbackTrashRestore = async (
    bookId: string,
    relativeTrash: string,
    book: { title: string },
    cause: unknown,
  ): Promise<never> => {
    const message = cause instanceof Error ? cause.message : String(cause)
    logWarn('trash', '恢复书籍失败，已放回回收站', { relative: relativeTrash, error: message })
    try {
      const payload = snapshotBookForTrash(bookId)
      if (payload) {
        saveBookTrash(bookId, payload, relativeTrash)
        deleteBookRow(bookId)
      }
    } catch (rollbackError) {
      logWarn('trash', '回滚回收站记录失败', {
        relative: relativeTrash,
        error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError) })
    }
    throw new Error(`恢复《${book.title}》失败：无法移动书文件（${message}），这本书已保留在回收站。`)
  }
  /**
   * 按**路径片段**判断，而不是硬编码 `'trash/books/'`：写入时用的是
   * `path.relative(dataDir, trashDir)`，在 Windows 上得到 `trash\books\<id>`，
   * 原写法 `startsWith('trash/books/')` 恒为 false 并静默 return ——
   * `books:trash-purge` / `books:trash-empty` 只删数据库行，回收站里的书文件永远残留。
   */
  const removeTrashDir = async (relative: string): Promise<void> => {
    const segments = relative.split(/[\\/]+/).filter(Boolean)
    if (segments.length < 3 || segments[0] !== 'trash' || segments[1] !== 'books') {
      logWarn('trash', '跳过不是回收站书籍目录的清理请求', { relative })
      return
    }
    const target = path.resolve(dataDir, ...segments)
    const root = path.resolve(dataDir, 'trash', 'books')
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      logWarn('trash', '回收站清理路径越界，已跳过', { relative })
      return
    }
    await fs.rm(target, { recursive: true, force: true })
  }
  ipcMain.handle('books:trash-purge', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:trash-purge', bookIdArgs, [rawBookId])
    const relative = purgeTrashedBook(bookId)
    if (relative) await removeTrashDir(relative)
  })
  ipcMain.handle('books:trash-empty', async () => {
    const dirs = emptyBookTrash()
    await Promise.all(dirs.map((relative) => removeTrashDir(relative)))
  })
  ipcMain.handle('chapters:get', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:get', chapterIdArgs, [rawChapterId])
    return getChapter(chapterId)
  })
  ipcMain.handle('books:progress', (_event, rawBookId: unknown, rawChapterId: unknown) => {
    const [bookId, chapterId] = parseIpc('books:progress', bookChapterArgs, [rawBookId, rawChapterId])
    setProgress(bookId, chapterId)
  })
  ipcMain.handle('reading:position-get', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('reading:position-get', chapterIdArgs, [rawChapterId])
    return getReadingPosition(chapterId)
  })
  ipcMain.handle('reading:position-save', (_event, rawInput: unknown) => {
    // 原来只做 String()/Number() 转换：渲染层传 `{}` 会写成 `bookId: "undefined"`，
    // 传 NaN 会原样落库并让这条阅读位置永久不可恢复，且不会有任何提示。
    const [input] = parseIpc('reading:position-save', readingPositionArgs, [rawInput])
    saveReadingPosition(input)
  })
  ipcMain.handle('reading:page-save', (_event, rawChapterId: unknown, rawBookId: unknown, rawPage: unknown) => {
    const [chapterId, bookId, page] = parseIpc('reading:page-save', readingPageSaveArgs, [
      rawChapterId,
      rawBookId,
      rawPage,
    ])
    saveReadingPage(chapterId, bookId, page)
  })
  ipcMain.handle('reading:stats-get', () => getReadingStatsRecord())
  ipcMain.handle('reading:stats-merge', (_event, raw: unknown) => {
    const [stats] = parseIpc('reading:stats-merge', readingStatsMergeArgs, [raw])
    return mergeReadingStatsRecord(stats)
  })
  ipcMain.handle('reading:stats-record', (_event, rawDay: unknown, rawSeconds: unknown, rawBookId: unknown) => {
    const [day, seconds, bookId] = parseIpc('reading:stats-record', readingStatsRecordArgs, [
      rawDay,
      rawSeconds,
      rawBookId,
    ])
    recordReadingStats(day, seconds, bookId ?? null)
  })
  ipcMain.handle('settings:detect-local', async (): Promise<LocalModelDetection> => {
    const [ollama, lmstudio] = await Promise.all([
      listProviderModels({ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' }),
      listProviderModels({ provider: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1' }),
    ])
    return { ollama: ollama.models, lmstudio: lmstudio.models }
  })
  ipcMain.handle('preferences:get', () => getUiPreferences())
  ipcMain.handle('preferences:save', (_event, rawPatch: unknown) => {
    const [patch] = parseIpc('preferences:save', preferencesSaveArgs, [rawPatch])
    return saveUiPreferences(patch)
  })
  ipcMain.handle('weekly:save', (_event, rawInput: unknown) => {
    const [input] = parseIpc('weekly:save', weeklySaveArgs, [rawInput])
    return saveWeeklyReview(input)
  })
  ipcMain.handle('weekly:list', () => listWeeklyReviews())
  ipcMain.handle('bookmarks:list', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('bookmarks:list', bookIdArgs, [rawBookId])
    return listBookmarks(bookId)
  })
  ipcMain.handle('bookmarks:create', (_event, rawInput: unknown) => {
    const [input] = parseIpc('bookmarks:create', bookmarkDraftArgs, [rawInput])
    return createBookmark({
      bookId: input.bookId,
      chapterId: input.chapterId,
      scrollRatio: input.scrollRatio,
      scrollTop: input.scrollTop,
      page: input.page ?? null,
      label: input.label?.trim() || '书签',
      quote: input.quote ?? null }) satisfies ReadingBookmark
  })
  ipcMain.handle('bookmarks:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('bookmarks:delete', idArgs, [rawId])
    deleteBookmark(id)
  })
  ipcMain.handle('books:file', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:file', bookIdArgs, [rawBookId])
    const record = getBookRecord(bookId)
    if (!record || (record.format !== 'pdf' && record.format !== 'pdf-ocr')) {
      throw new Error('这本书没有可查看的原始 PDF。')
    }
    return new Uint8Array(await fs.readFile(record.filePath))
  })
  ipcMain.handle('tts:status', () => getTtsStatus())
  ipcMain.handle('tts:synthesize', async (_event, rawRequest: unknown) => {
    const [request] = parseIpc('tts:synthesize', ttsSynthesizeArgs, [rawRequest])
    return synthesizeTts(request)
  })
  ipcMain.handle('books:cover', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:cover', bookIdArgs, [rawBookId])
    const stored = getBookCover(bookId)
    if (stored) return stored
    const record = getBookRecord(bookId)
    if (!record || record.format !== 'epub') return null
    try {
      const { parseEpub } = await import('../parsers/epub.js')
      const parsed = parseEpub(await fs.readFile(record.filePath), record.filePath)
      if (!parsed.cover) return null
      const coverPath = path.join(path.dirname(record.filePath), `cover${parsed.cover.extension}`)
      await fs.writeFile(coverPath, parsed.cover.data)
      updateBookCover(bookId, coverPath)
      return getBookCover(bookId)
    } catch {
      return null
    }
  })
  ipcMain.handle('chapters:classify', async (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('chapters:classify', bookIdArgs, [rawBookId])
    const chapters = getChapters(bookId).map((chapter) => ({
      id: chapter.id,
      idx: chapter.idx,
      title: chapter.title,
      text: getChapter(chapter.id).text }))
    return classifyChapters(chapters, getActiveSettings())
  })
  ipcMain.handle('chapters:flags', (_event, rawFlags: unknown) => {
    const [flags] = parseIpc('chapters:flags', chapterFlagsArgs, [rawFlags])
    applyChapterFlags(flags)
  })
  ipcMain.handle('chapters:delete', async (event, rawChapterIds: unknown) => {
    const [chapterIds] = parseIpc('chapters:delete', chapterIdsArgs, [rawChapterIds])
    for (const chapterId of chapterIds) {
      cancelNotesRuns({ chapterId }, event.sender)
      cancelFormats({ chapterId }, event.sender)
      cancelTranslations({ chapterId }, event.sender)
    }
    await autoBackup(`删除 ${chapterIds.length} 个章节前`)
    deleteChapters(chapterIds)
  })
  ipcMain.handle('chapters:trash-list', () => listTrashedChapters())
  ipcMain.handle('chapters:trash-restore', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:trash-restore', chapterIdArgs, [rawChapterId])
    return restoreTrashedChapter(chapterId)
  })
  ipcMain.handle('chapters:trash-purge', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:trash-purge', chapterIdArgs, [rawChapterId])
    purgeTrashedChapter(chapterId)
  })
  ipcMain.handle('chapters:trash-empty', () => emptyChapterTrash())
}
