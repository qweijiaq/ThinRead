import { dialog } from '../desktop-dialog.js'


import {  ipcMain } from 'electron'
import type { BrowserWindow, OpenDialogOptions } from 'electron'




import { semanticRelatedNotes } from '../semantic.js'


import {
  applyContent,
  undoContentApply,
  createChapterMark,
  createNote,
  deleteChapterMark,
  deleteContent,
  purgeContent,
  purgeDeletedContent,
  trashNote,
  restoreTrashedNote,
  listTrashedNotes,
  purgeTrashedNote,
  emptyNoteTrash,
  getContent,
  listContentVersions,
  getLabArtifact,
  listLabArtifacts,
  listChapterMarks,
  listContent,
  listContentPage,
  listNotes,
  listRelatedNotes,
  saveLabArtifact,
  // 成书质量元数据与译文台账（`electron/db-content.ts`）。
  setContentFavorite,
  setContentStatus,
  updateLabArtifact,
  updateNote } from '../db.js'




































import { exportNotesMarkdown } from '../note-export.js'
import {  searchIndexIds } from '../search-index.js'







import { 
  chapterIdArgs,
  contentApplyArgs,
  contentFavoriteArgs,
  contentFilterArgs,
  contentStatusArgs,
  contentUndoArgs,
  contentVersionsArgs,
  idArgs,
  labArtifactGetArgs,
  labArtifactListArgs,
  labArtifactArgs,
  labArtifactUpdateArgs,
  libraryFilterArgs,
  markCreateArgs,
  notesListArgs,
  notesRelatedArgs,
  noteDraftArgs,
  noteIdArgs,
  notePatchArgs } from '../../shared/ipc-schemas.js'























import { parseIpc } from './parse.js'

/** 注册书库内容笔记IPC。 */
export function registerLibraryContentNotesIpc(ctx: { getWindow: () => BrowserWindow | null }): void {
  const { getWindow } = ctx
  ipcMain.handle('lab:artifact-get', (_event, rawTool: unknown, rawScope: unknown) => {
    const [tool, scope] = parseIpc('lab:artifact-get', labArtifactGetArgs, [rawTool, rawScope])
    return getLabArtifact(tool, scope ?? 'latest')
  })

  ipcMain.handle('lab:artifact-list', (_event, rawTool: unknown, rawLimit: unknown) => {
    const [tool, limit] = parseIpc('lab:artifact-list', labArtifactListArgs, [rawTool, rawLimit])
    return listLabArtifacts(tool, limit ?? 30)
  })

  ipcMain.handle('lab:artifact-save', (_event, rawInput: unknown) => {
    const [input] = parseIpc('lab:artifact-save', labArtifactArgs, [rawInput])
    return saveLabArtifact(input)
  })

  ipcMain.handle('lab:artifact-update', (_event, rawId: unknown, rawPatch: unknown) => {
    // 与 lab:artifact-save 走同一条校验路径：patch 是渲染进程构造的，长度/类型必须在这里挡住。
    const [id, patch] = parseIpc('lab:artifact-update', labArtifactUpdateArgs, [rawId, rawPatch])
    return updateLabArtifact(id, patch)
  })

  ipcMain.handle('content:list', (_event, rawFilter: unknown) => {
    const [filter] = parseIpc('content:list', contentFilterArgs, [rawFilter])
    return listContent(filter ?? {})
  })

  ipcMain.handle('content:list-page', async (_event, rawFilter: unknown) => {
    const [parsedFilter] = parseIpc('content:list-page', contentFilterArgs, [rawFilter])
    const safe = parsedFilter ?? {}
    const query = safe.query?.trim()
    if (query) {
      const ids = await searchIndexIds(query, 'content')
      if (ids !== null) return listContentPage({ ...safe, query: undefined, ids })
    }
    return listContentPage(safe)
  })

  ipcMain.handle('content:get', (_event, rawId: unknown) => {
    const [id] = parseIpc('content:get', idArgs, [rawId])
    return getContent(id)
  })

  ipcMain.handle('content:versions', (_event, rawTool: unknown, rawScope: unknown) => {
    const [tool, scope] = parseIpc('content:versions', contentVersionsArgs, [rawTool, rawScope])
    return listContentVersions(tool, scope)
  })

  ipcMain.handle('content:favorite', (_event, rawId: unknown, rawFavorite: unknown) => {
    const [id, favorite] = parseIpc('content:favorite', contentFavoriteArgs, [rawId, rawFavorite])
    return setContentFavorite(id, favorite)
  })

  ipcMain.handle('content:status', (_event, rawId: unknown, rawStatus: unknown) => {
    const [id, status] = parseIpc('content:status', contentStatusArgs, [rawId, rawStatus])
    return setContentStatus(id, status)
  })

  ipcMain.handle('content:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('content:delete', idArgs, [rawId])
    deleteContent(id)
  })

  ipcMain.handle('content:apply', (_event, rawId: unknown, rawAction: unknown) => {
    const [id, action] = parseIpc('content:apply', contentApplyArgs, [rawId, rawAction])
    return applyContent(id, action)
  })

  ipcMain.handle('content:purge', (_event, rawId: unknown) => {
    const [id] = parseIpc('content:purge', idArgs, [rawId])
    purgeContent(id)
  })

  ipcMain.handle('content:purge-all', () => purgeDeletedContent())

  ipcMain.handle('content:undo', (_event, rawToken: unknown) => {
    const [token] = parseIpc('content:undo', contentUndoArgs, [rawToken])
    return undoContentApply(token)
  })

  ipcMain.handle('marks:list', (_event, rawChapterId: unknown) => {
    const [chapterId] = parseIpc('marks:list', chapterIdArgs, [rawChapterId])
    return listChapterMarks(chapterId)
  })

  ipcMain.handle('marks:create', (_event, rawInput: unknown) => {
    const [input] = parseIpc('marks:create', markCreateArgs, [rawInput])
    return createChapterMark(input)
  })

  ipcMain.handle('marks:delete', (_event, rawId: unknown) => {
    const [id] = parseIpc('marks:delete', idArgs, [rawId])
    deleteChapterMark(id)
  })

  ipcMain.handle('notes:list', (_event, rawBookId: unknown, rawChapterId: unknown) => {
    const [bookId, chapterId] = parseIpc('notes:list', notesListArgs, [rawBookId, rawChapterId])
    return listNotes(bookId, chapterId ?? null)
  })

  ipcMain.handle('notes:export-markdown', async (_event, rawFilter: unknown) => {
    const [filter] = parseIpc('notes:export-markdown', libraryFilterArgs, [rawFilter])
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '导出笔记为 Markdown',
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) {
      return { saved: false, path: null, count: 0, canceled: true }
    }
    return exportNotesMarkdown(result.filePaths[0]!, filter ?? {})
  })

  ipcMain.handle('notes:related', async (_event, rawBookId: unknown, rawTags: unknown, rawQueryText: unknown) => {
    const [bookId, tags, queryText] = parseIpc('notes:related', notesRelatedArgs, [rawBookId, rawTags, rawQueryText])
    try {
      const query = queryText ?? ''
      // 回声只参考知识点/用户笔记；读薄稿和章节小结不是独立知识点。
      const semantic = await semanticRelatedNotes(bookId, query, 6, {
        excludeKinds: ['condensed', 'summary', 'question'],
      })
      if (semantic && semantic.length > 0) return semantic
      return listRelatedNotes(bookId, tags, 6, {
        excludeKinds: ['summary'],
      })
    } catch (error) {
      console.warn('[notes:related] 查询相关笔记失败', error instanceof Error ? error.message : error)
      return []
    }
  })

  ipcMain.handle('notes:create', (_event, rawDraft: unknown) => {
    const [draft] = parseIpc('notes:create', noteDraftArgs, [rawDraft])
    return createNote(draft)
  })

  ipcMain.handle('notes:update', (_event, rawNoteId: unknown, rawPatch: unknown) => {
    const [noteId, patch] = parseIpc('notes:update', notePatchArgs, [rawNoteId, rawPatch])
    return updateNote(noteId, patch)
  })

  ipcMain.handle('notes:delete', (_event, rawNoteId: unknown) => {
    const [noteId] = parseIpc('notes:delete', noteIdArgs, [rawNoteId])
    return trashNote(noteId)
  })

  ipcMain.handle('notes:restore', (_event, rawNoteId: unknown) => {
    const [noteId] = parseIpc('notes:restore', noteIdArgs, [rawNoteId])
    return restoreTrashedNote(noteId)
  })

  ipcMain.handle('notes:trash-list', () => listTrashedNotes())

  ipcMain.handle('notes:trash-purge', (_event, rawNoteId: unknown) => {
    const [noteId] = parseIpc('notes:trash-purge', noteIdArgs, [rawNoteId])
    purgeTrashedNote(noteId)
  })

  ipcMain.handle('notes:trash-empty', () => emptyNoteTrash())

}
