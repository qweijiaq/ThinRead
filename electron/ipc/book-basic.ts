


import {  ipcMain } from 'electron'




import { 
  getReadingPlan,
  listReadingPlans,
  saveReadingPlan,
  deleteReadingPlan,
  getBookStyle,
  getBookSummary,
  getChapter,
  getChapters,
  renameBook,
  renameChapter,
  renamePart,
  saveBookStyle,
  saveChapterFormat,
  saveChapterContent,
  // 成书质量元数据与译文台账（`electron/db-content.ts`）。
  setBookGenre } from '../db.js'


































import type { ModelConfig } from '../ai/provider.js'

import { traceAsync } from '../ai/trace.js'





import { getActiveSettings } from '../settings.js'



import { htmlToText, sanitizeChapterHtml, stripEditorArtifacts } from '../html.js'
import { understandImageInChapter } from '../image-understanding.js'
import { resolveVisionModel } from '../ai/vision-model.js'
import { isVisionError } from '../ai/note-images.js'
import { explainCode, fixCode, insertCodeUnderstanding, replaceCodeBlock, reviewCode } from '../ai/code-assist.js'


























import { 
  booksGenreArgs,
  bookIdArgs,
  chapterIdArgs,
  chapterUnderstandImageArgs,
  chapterApplyCodeFixArgs,
  chapterCodeAssistArgs,
  chapterSaveContentArgs,
  partsRenameArgs,
  readerStyleArgs,
  readingPlanSaveArgs,
  booksRenameArgs,
  renameChapterArgs } from '../../shared/ipc-schemas.js'
























import { parseIpc } from '../ipc/parse.js'
/**
 * `LabRequest.tool` 是 `LabToolId` 联合类型，但 `shared/types.ts` 没有为它维护可派生
 * `z.enum` 的常量数组；边界 schema 只约束类型与长度，未注册的 tool 由 `runLab`/`labChat`
 * 的注册表查找回「这个工作台任务暂不支持」拒掉，这里只做类型归一。
 */
/** 正文保存/还原前的上一版 HTML，用于一次「撤销」；不跨重启保存。 */
const chapterHtmlUndo = new Map<string, { html: string; chars: number }>()
/** 记录当前显示层 HTML，供保存/还原后的一次撤销使用。 */
export function rememberChapterHtml(chapterId: string): void {
  try {
    const current = getChapter(chapterId)
    const html = current.formattedHtml ?? current.html
    if (!html) return
    chapterHtmlUndo.set(chapterId, { html, chars: current.chars })
    while (chapterHtmlUndo.size > 20) {
      const oldest = chapterHtmlUndo.keys().next().value
      if (typeof oldest !== 'string') break
      chapterHtmlUndo.delete(oldest)
    }
  } catch {
    // 章节不存在时不记录，保存会正常抛错。
  }
}

/** 注册书籍基础IPC。 */
export function registerBookBasicIpc(): void {
  ipcMain.handle('books:open', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('books:open', bookIdArgs, [rawBookId])
    const book = getBookSummary(bookId)
    if (!book) throw new Error('找不到这本书')
    return { book, chapters: getChapters(bookId), style: getBookStyle(bookId) }
  })
  ipcMain.handle('reading-plan:get', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('reading-plan:get', bookIdArgs, [rawBookId])
    return getReadingPlan(bookId)
  })
  ipcMain.handle('reading-plan:list', () => listReadingPlans())
  ipcMain.handle('reading-plan:save', (_event, rawInput: unknown) => {
    const [input] = parseIpc('reading-plan:save', readingPlanSaveArgs, [rawInput])
    return saveReadingPlan(input)
  })
  ipcMain.handle('reading-plan:delete', (_event, rawBookId: unknown) => {
    const [bookId] = parseIpc('reading-plan:delete', bookIdArgs, [rawBookId])
    deleteReadingPlan(bookId)
  })
  ipcMain.handle('books:rename', (_event, rawBookId: unknown, rawTitle: unknown, rawAuthor: unknown) => {
    const [bookId, title, author] = parseIpc('books:rename', booksRenameArgs, [rawBookId, rawTitle, rawAuthor])
    return renameBook(bookId, title, author ?? undefined)
  })
  ipcMain.handle('books:genre', (_event, rawBookId: unknown, rawGenre: unknown) => {
    const [bookId, genre] = parseIpc('books:genre', booksGenreArgs, [rawBookId, rawGenre])
    return setBookGenre(bookId, genre)
  })
  ipcMain.handle('chapters:rename', (_event, rawChapterId: unknown, rawTitle: unknown) => {
    const [chapterId, title] = parseIpc('chapters:rename', renameChapterArgs, [rawChapterId, rawTitle])
    renameChapter(chapterId, title)
  })
  ipcMain.handle('parts:rename', (_event, rawBookId: unknown, rawPartIndex: unknown, rawTitle: unknown) => {
    const [bookId, partIndex, title] = parseIpc('parts:rename', partsRenameArgs, [rawBookId, rawPartIndex, rawTitle])
    renamePart(bookId, partIndex, title)
  })
  ipcMain.handle('books:save-style', (_event, rawBookId: unknown, rawStyle: unknown) => {
    const [bookId, style] = parseIpc('books:save-style', readerStyleArgs, [rawBookId, rawStyle])
    return saveBookStyle(bookId, style)
  })
  ipcMain.handle('chapters:understand-image', async (_event, rawChapterId: unknown, rawImageSrc: unknown) => {
    const [chapterId, imageSrc] = parseIpc('chapters:understand-image', chapterUnderstandImageArgs, [
      rawChapterId,
      rawImageSrc,
    ])
    const chapter = getChapter(chapterId)
    const book = getBookSummary(chapter.bookId)
    const settings = getActiveSettings('notes')
    if (settings.provider === 'demo') throw new Error('演示模式不支持图片理解，请先在设置里配置真实视觉模型。')
    /** 调用图片理解模型并返回结果。 */
    const run = async (
      config: ModelConfig,
      model: string,
      provider: ModelConfig['provider'],
      fallback: boolean,
    ) => {
      const result = await traceAsync(
        {
          step: 'image-understanding',
          scope: chapterId,
          model,
          promptVersion: 'image-understanding-v1' },
        () =>
          understandImageInChapter({
            chapterId,
            imageSrc,
            config,
            demo: false,
            bookTitle: book?.title ?? '',
            signal: AbortSignal.timeout(120_000) }),
      )
      const chars = saveChapterFormat(chapterId, result.html, chapter.removed)
      return { ...result, chars, model, provider, fallback }
    }
    try {
      // 先直接尝试当前模型：有些模型（例如 DeepSeek 的某些版本）不在常见视觉名单里，
      // 但实际能接收图片；只有明确是图片能力错误时才回退到其他服务商。
      return await run(settings, settings.model, settings.provider, false)
    } catch (error) {
      if (!isVisionError(error)) throw error
      const vision = await resolveVisionModel({ provider: settings.provider, model: settings.model })
      return await run(vision.config, vision.model, vision.provider, true)
    }
  })
  ipcMain.handle('chapters:save-content', async (_event, rawChapterId: unknown, rawHtml: unknown) => {
    const [chapterId, html] = parseIpc('chapters:save-content', chapterSaveContentArgs, [
      rawChapterId,
      rawHtml,
    ])
    const clean = sanitizeChapterHtml(stripEditorArtifacts(html))
    if (!htmlToText(clean).trim()) throw new Error('正文不能为空。')
    rememberChapterHtml(chapterId)
    const chars = saveChapterContent(chapterId, clean)
    return { html: clean, chars }
  })
  ipcMain.handle('chapters:undo-content', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('chapters:undo-content', chapterIdArgs, [rawChapterId])
    const previous = chapterHtmlUndo.get(chapterId)
    if (!previous) throw new Error('没有可撤销的正文修改。')
    chapterHtmlUndo.delete(chapterId)
    const chars = saveChapterContent(chapterId, previous.html)
    return { html: previous.html, chars }
  })
  ipcMain.handle('chapters:apply-code-fix', async (_event, rawChapterId: unknown, rawCode: unknown, rawFixed: unknown) => {
    const [chapterId, code, fixed] = parseIpc('chapters:apply-code-fix', chapterApplyCodeFixArgs, [
      rawChapterId,
      rawCode,
      rawFixed,
    ])
    const chapter = getChapter(chapterId)
    const source = chapter.formattedHtml ?? chapter.html ?? ''
    if (!source.trim()) throw new Error('这一章没有可理解的代码。')
    const replaced = replaceCodeBlock(source, code, fixed)
    if (!replaced.changed || !replaced.html) return { changed: false }
    const chars = saveChapterFormat(chapterId, replaced.html, chapter.removed)
    return { changed: true, html: replaced.html, chars }
  })
  ipcMain.handle('chapters:code-assist', async (_event, rawChapterId: unknown, rawCode: unknown, rawMode: unknown, rawLanguage: unknown) => {
    const [chapterId, code, mode, language] = parseIpc('chapters:code-assist', chapterCodeAssistArgs, [
      rawChapterId,
      rawCode,
      rawMode,
      rawLanguage,
    ])
    const chapter = getChapter(chapterId)
    const book = getBookSummary(chapter.bookId)
    const settings = getActiveSettings('notes')
    if (settings.provider === 'demo') throw new Error('演示模式不支持代码检查，请先配置真实模型。')
    const common = {
      config: settings,
      demo: false,
      code,
      language: language ?? '',
      chapterTitle: chapter.title,
      bookTitle: book?.title ?? '',
      signal: AbortSignal.timeout(120_000) }
    if (mode === 'review') {
      const text = await traceAsync(
        { step: 'code-review', scope: chapterId, model: settings.model, promptVersion: 'code-review-v1' },
        () => reviewCode(common),
      )
      return { mode, text, model: settings.model }
    }
    const source = chapter.formattedHtml ?? chapter.html ?? ''
    if (!source.trim()) throw new Error('这一章没有可理解的代码。')
    if (mode === 'fix') {
      const fixed = await traceAsync(
        { step: 'code-fix', scope: chapterId, model: settings.model, promptVersion: 'code-fix-v2' },
        () => fixCode(common),
      )
      return { mode, text: fixed, model: settings.model }
    }
    const text = await traceAsync(
      { step: 'code-explain', scope: chapterId, model: settings.model, promptVersion: 'code-explain-v1' },
      () => explainCode(common),
    )
    const inserted = insertCodeUnderstanding(source, code, text)
    const chars = inserted.html ? saveChapterFormat(chapterId, inserted.html, chapter.removed) : undefined
    return {
      mode,
      text,
      html: inserted.html,
      chars,
      understood: inserted.understood,
      skipped: inserted.skipped,
      model: settings.model }
  })

}
