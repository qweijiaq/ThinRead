import { dialog } from '../desktop-dialog.js'
import { ipcMain, shell } from 'electron'
import type { BrowserWindow, OpenDialogOptions } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

import {
  aiUsageArgs,
  bookIdArgs,
  bookIllustrationsArgs,
  bookShelfStatusArgs,
  compressImagesArgs,
  contentSeriesSetArgs,
  idArgs,
  opdsEntryArgs,
  opdsListArgs,
  pdfAnnotationSaveArgs,
  pdfAnnotationUpdateArgs,
  pdfAnnotationsArgs,
  podcastAudioExportArgs,
  podcastBookRunIdArgs,
  podcastBookStartArgs,
  podcastSegmentRegenArgs,
  publicationCreateArgs,
  publicationUpdateArgs,
  publicationsForBookArgs,
  publicationsListArgs,
  syncPushArgs,
  syncSnapshotArgs,
  syncSnapshotNameArgs,
  webdavSaveArgs,
} from '../../shared/ipc-schemas.js'
import type { PodcastBookDoneEvent, PodcastRunEpisode } from '../../shared/types.js'
import { getBookSummary, getChapters, getLabArtifact, getNoteQuality, saveLabArtifact, setBookShelfStatus } from '../db.js'
import { podcastSegments, regeneratePodcastSegment, runBookPodcastQueue, runLab, type PodcastQueueEpisodeResult } from '../ai/lab.js'
import { getActiveSettings, getQwenTtsConfig, isDemoMode } from '../settings.js'
import { getTtsStatus, synthesizeTts } from '../tts.js'
import {
  createPublication,
  deletePublication,
  listContentSeries,
  listPublications,
  listPublicationsForBook,
  setContentSeries,
  updatePublication,
} from '../db-publish.js'
import {
  deletePdfAnnotation,
  listPdfAnnotations,
  listPdfAnnotationsForBook,
  savePdfAnnotation,
  updatePdfAnnotation,
} from '../db-pdf.js'
import { readAiUsage } from '../ai/usage.js'
import { compressIllustrations, listBookIllustrations } from '../image-compress.js'
import { reloadWindowSoon } from '../window-reload.js'
import { getAiPricing, getWebDavConfigView, saveWebDavConfig } from '../settings.js'
import { chooseSyncFolder, deleteSyncSnapshot, getSyncStatus, mergeSyncSnapshot, pullSyncSnapshot, pushSyncSnapshot } from '../sync.js'
import { deleteWebDavSnapshot, inspectWebDavSnapshot, listWebDavSnapshots, mergeWebDavSnapshot, pullWebDavSnapshot, pushWebDavNotesSnapshot, pushWebDavSnapshot, testWebDavConnection } from '../webdav-sync.js'
import { importOpdsBook, listOpds } from '../opds.js'
import { parseIpc } from './parse.js'

export interface ExtrasContext {
  getWindow(): BrowserWindow | null
  dataDir: string
  cancelAllAiJobs(): void
}

/** 书架状态、用量/质量统计、文件夹同步、PDF 标注和发表台账；从 ipc.ts 拆出的独立领域。 */
export function registerExtrasIpc({ getWindow, dataDir, cancelAllAiJobs }: ExtrasContext): void {
  ipcMain.handle('books:set-shelf-status', (_event, bookId: unknown, status: unknown) => {
    const [id, next] = parseIpc('books:set-shelf-status', bookShelfStatusArgs, [bookId, status])
    return setBookShelfStatus(id, next)
  })

  ipcMain.handle('ai:usage', (_event, rawDays: unknown) => {
    const [days] = parseIpc('ai:usage', aiUsageArgs, [rawDays])
    return readAiUsage(dataDir, days, getAiPricing())
  })

  ipcMain.handle('stats:note-quality', () => getNoteQuality())

  ipcMain.handle('opds:list', (_event, url: unknown, auth?: unknown) => {
    const [target, credentials] = parseIpc('opds:list', opdsListArgs, [url, auth])
    if (!target || !target.trim()) throw new Error('请填写 OPDS 地址。')
    return listOpds(target.trim(), credentials)
  })

  ipcMain.handle('opds:import', (_event, entry: unknown, auth?: unknown) => {
    // 渲染层会加载导入的 EPUB/网页内容，一旦存在 XSS，IPC 边界不能只靠 `as` 断言。
    const [parsed, credentials] = parseIpc('opds:import', opdsEntryArgs, [entry, auth])
    return importOpdsBook(parsed, dataDir, credentials)
  })

  ipcMain.handle('sync:status', () => getSyncStatus())

  ipcMain.handle('sync:webdav-config', () => getWebDavConfigView())
  ipcMain.handle('sync:webdav-save', (_event, rawInput: unknown) => {
    const [input] = parseIpc('sync:webdav-save', webdavSaveArgs, [rawInput])
    return saveWebDavConfig(input)
  })
  ipcMain.handle('sync:webdav-test', () => testWebDavConnection())
  ipcMain.handle('sync:webdav-push', (_event, rawPassphrase: unknown) => {
    const [passphrase] = parseIpc('sync:webdav-push', syncPushArgs, [rawPassphrase])
    return pushWebDavSnapshot(dataDir, passphrase ?? '')
  })
  ipcMain.handle('sync:webdav-push-notes', (_event, rawPassphrase: unknown) => {
    const [passphrase] = parseIpc('sync:webdav-push-notes', syncPushArgs, [rawPassphrase])
    return pushWebDavNotesSnapshot(dataDir, passphrase ?? '')
  })
  ipcMain.handle('sync:webdav-list', () => listWebDavSnapshots())
  ipcMain.handle('sync:webdav-pull', async (_event, rawName: unknown, rawPassphrase: unknown) => {
    const [name, passphrase] = parseIpc('sync:webdav-pull', syncSnapshotArgs, [rawName, rawPassphrase])
    if (!name.trim()) throw new Error('同步快照名称无效。')
    // 与本地 sync:pull 对齐：整库替换前先停掉 AI/OCR/导入任务，恢复后重载渲染进程，
    // 否则在跑的任务会把结果写回刚恢复的库，界面也还在显示旧数据。
    cancelAllAiJobs()
    await pullWebDavSnapshot(dataDir, name, passphrase ?? '')
    const window = getWindow()
    reloadWindowSoon(window)
    return { ok: true }
  })
  ipcMain.handle('sync:webdav-inspect', async (_event, rawName: unknown, rawPassphrase: unknown) => {
    const [name, passphrase] = parseIpc('sync:webdav-inspect', syncSnapshotArgs, [rawName, rawPassphrase])
    if (!name.trim()) throw new Error('同步快照名称无效。')
    return inspectWebDavSnapshot(name, passphrase ?? '')
  })

  ipcMain.handle('sync:webdav-merge', async (_event, rawName: unknown, rawPassphrase: unknown) => {
    const [name, passphrase] = parseIpc('sync:webdav-merge', syncSnapshotArgs, [rawName, rawPassphrase])
    if (!name.trim()) throw new Error('同步快照名称无效。')
    return mergeWebDavSnapshot(dataDir, name, passphrase ?? '')
  })

  ipcMain.handle('sync:webdav-delete', (_event, rawName: unknown) => {
    const [name] = parseIpc('sync:webdav-delete', syncSnapshotNameArgs, [rawName])
    if (!name.trim()) throw new Error('同步快照名称无效。')
    return deleteWebDavSnapshot(name)
  })

  ipcMain.handle('sync:open-folder', async () => {
    const folder = getSyncStatus().folder
    if (!folder) throw new Error('还没有选择同步文件夹。')
    await shell.openPath(folder)
  })

  ipcMain.handle('sync:delete', (_event, rawName: unknown) => {
    const [name] = parseIpc('sync:delete', syncSnapshotNameArgs, [rawName])
    if (!name.trim()) throw new Error('同步快照名称无效。')
    deleteSyncSnapshot(name)
    return getSyncStatus()
  })

  ipcMain.handle('sync:choose-folder', async () => {
    const win = getWindow()
    const options: OpenDialogOptions = {
      title: '选择同步文件夹',
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return getSyncStatus()
    return chooseSyncFolder(result.filePaths[0]!)
  })

  ipcMain.handle('sync:push', (_event, rawPassphrase: unknown) => {
    const [passphrase] = parseIpc('sync:push', syncPushArgs, [rawPassphrase])
    return pushSyncSnapshot(dataDir, passphrase ?? '')
  })

  ipcMain.handle('sync:merge', (_event, rawName: unknown, rawPassphrase: unknown) => {
    const [name, passphrase] = parseIpc('sync:merge', syncSnapshotArgs, [rawName, rawPassphrase])
    if (!name.trim()) throw new Error('同步快照名称无效。')
    return mergeSyncSnapshot(dataDir, name, passphrase ?? '')
  })

  ipcMain.handle('sync:pull', async (_event, rawName: unknown, rawPassphrase: unknown) => {
    const [name, passphrase] = parseIpc('sync:pull', syncSnapshotArgs, [rawName, rawPassphrase])
    if (!name.trim()) throw new Error('同步快照名称无效。')
    cancelAllAiJobs()
    pullSyncSnapshot(dataDir, name, passphrase ?? '')
    const window = getWindow()
    reloadWindowSoon(window)
    return { ok: true }
  })

  ipcMain.handle('pdf:annotations-all', (_event, bookId: unknown) => {
    const [id] = parseIpc('pdf:annotations-all', bookIdArgs, [bookId])
    return listPdfAnnotationsForBook(id)
  })

  ipcMain.handle('pdf:annotations', (_event, bookId: unknown, page: unknown) => {
    const [id, pageNumber] = parseIpc('pdf:annotations', pdfAnnotationsArgs, [bookId, page])
    return listPdfAnnotations(id, pageNumber)
  })

  ipcMain.handle('pdf:annotation-save', (_event, input: unknown) => {
    const [payload] = parseIpc('pdf:annotation-save', pdfAnnotationSaveArgs, [input])
    return savePdfAnnotation(payload)
  })

  ipcMain.handle('pdf:annotation-update', (_event, id: unknown, patch: unknown) => {
    const [annotationId, payload] = parseIpc('pdf:annotation-update', pdfAnnotationUpdateArgs, [id, patch])
    return updatePdfAnnotation(annotationId, payload)
  })

  ipcMain.handle('pdf:annotation-delete', (_event, id: unknown) => {
    const [annotationId] = parseIpc('pdf:annotation-delete', idArgs, [id])
    deletePdfAnnotation(annotationId)
  })

  // —— 发表台账 ——

  ipcMain.handle('publications:list', (_event, contentId: unknown) => {
    const [id] = parseIpc('publications:list', publicationsListArgs, [contentId])
    return listPublications(id)
  })

  ipcMain.handle('publications:for-book', (_event, bookId: unknown) => {
    const [id] = parseIpc('publications:for-book', publicationsForBookArgs, [bookId])
    return listPublicationsForBook(id)
  })

  ipcMain.handle('publications:create', (_event, input: unknown) => {
    const [payload] = parseIpc('publications:create', publicationCreateArgs, [input])
    return createPublication(payload)
  })

  ipcMain.handle('publications:update', (_event, id: unknown, patch: unknown) => {
    const [publicationId, payload] = parseIpc('publications:update', publicationUpdateArgs, [id, patch])
    return updatePublication(publicationId, payload)
  })

  /** 台账记录删除即硬删（不进回收站）：UI 的确认弹窗要写明不可撤销。 */
  ipcMain.handle('publications:delete', (_event, id: unknown) => {
    const [publicationId] = parseIpc('publications:delete', idArgs, [id])
    deletePublication(publicationId)
  })

  ipcMain.handle('content:series-list', () => listContentSeries())

  ipcMain.handle('content:set-series', (_event, contentId: unknown, seriesNo: unknown, seriesDate: unknown) => {
    const [id, no, date] = parseIpc('content:set-series', contentSeriesSetArgs, [contentId, seriesNo, seriesDate])
    return setContentSeries(id, no, date)
  })

  // —— 分享页插图（v0.3）——

  ipcMain.handle('app:book-illustrations', (_event, bookId: unknown) => {
    const [id] = parseIpc('app:book-illustrations', bookIllustrationsArgs, [bookId])
    return listBookIllustrations(id)
  })

  ipcMain.handle('app:compress-images', (_event, ids: unknown, maxSide: unknown, quality: unknown) => {
    const [refs, side, q] = parseIpc('app:compress-images', compressImagesArgs, [ids, maxSide, quality])
    return compressIllustrations(refs, side ?? undefined, q ?? undefined)
  })

  // —— 播客升级（v0.3）：整本书播客化 + 段级重做 ——

  ipcMain.handle('podcast:book-start', (event, rawInput: unknown) => {
    const [input] = parseIpc('podcast:book-start', podcastBookStartArgs, [rawInput])
    return startPodcastBookRun(event.sender, input)
  })

  ipcMain.handle('podcast:book-cancel', (_event, rawRunId: unknown) => {
    const [runId] = parseIpc('podcast:book-cancel', podcastBookRunIdArgs, [rawRunId])
    const run = podcastRuns.get(runId)
    if (!run) return { ok: false }
    run.cancelled = true
    // 中止在途的那一章；队列循环在每集开始前还会查 cancelled，已完成集保留。
    run.controller.abort()
    return { ok: true }
  })

  ipcMain.handle('podcast:book-status', (_event, rawRunId: unknown) => {
    const [runId] = parseIpc('podcast:book-status', podcastBookRunIdArgs, [rawRunId])
    return podcastRunSnapshot(runId)
  })

  ipcMain.handle('podcast:audio-export', async (_event, rawInput: unknown) => {
    const [input] = parseIpc('podcast:audio-export', podcastAudioExportArgs, [rawInput])
    const run = podcastRuns.get(input.runId)
    if (!run) throw new Error('这次整本播客任务已不在内存中（应用可能重启过），请重新发起。')
    const book = getBookSummary(run.bookId)
    const targets =
      input.target === 'book'
        ? run.episodes.filter((episode) => episode.audioPath)
        : run.episodes.filter((episode) => episode.chapterId === input.target && episode.audioPath)
    if (targets.length === 0) throw new Error('还没有可导出的整集音频。')
    const defaultName =
      input.target === 'book'
        ? `页边-${book?.title ?? '播客'}-整本.mp3`
        : `页边-${targets[0]!.title}.mp3`
    const win = getWindow()
    const options = { title: '导出播客音频', defaultPath: defaultName, filters: [{ name: 'MP3', extensions: ['mp3'] }] }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const buffer = Buffer.concat(
      targets.map((episode) => fs.readFileSync(episode.audioPath as string)),
    )
    fs.writeFileSync(result.filePath, buffer)
    return { saved: true, path: result.filePath }
  })

  ipcMain.handle('podcast:segment-regen', (_event, rawInput: unknown) => {
    const [input] = parseIpc('podcast:segment-regen', podcastSegmentRegenArgs, [rawInput])
    const config = getActiveSettings('lab')
    const timeout = AbortSignal.timeout(90_000)
    return regeneratePodcastSegment({
      config,
      demo: isDemoMode(),
      chapterId: input.chapterId,
      speaker: input.speaker,
      current: input.current,
      before: input.before,
      after: input.after,
      signal: timeout,
    })
  })

  /** 整本书播客化的主进程运行态。渲染层通过 progress/done 事件接任务中心，取消走 podcast:book-cancel。 */
  function podcastRunSnapshot(runId: string): PodcastBookDoneEvent | null {
    const run = podcastRuns.get(runId)
    if (!run) return null
    return {
      runId,
      bookId: run.bookId,
      mode: run.mode,
      cancelled: run.cancelled,
      done: run.done,
      total: run.total,
      episodes: run.episodes,
      failures: run.failures,
    }
  }

  function startPodcastBookRun(
    sender: Electron.WebContents,
    input: { bookId: string; mode?: 'script' | 'script-audio'; refresh?: boolean },
  ): { runId: string; total: number } {
    const mode = input.mode === 'script-audio' ? 'script-audio' : 'script'
    if (mode === 'script-audio' && !getTtsStatus().qwen.configured) {
      throw new Error('整本合成 MP3 需要千问 TTS：请先在设置里配置千问 TTS Key（或阿里云百炼主 Key）。')
    }
    const chapters = getChapters(input.bookId).filter((chapter) => !chapter.hidden)
    if (chapters.length === 0) throw new Error('这本书没有可生成播客的章节。')
    const runId = crypto.randomUUID()
    const controller = new AbortController()
    const run: PodcastRun = {
      runId,
      bookId: input.bookId,
      mode,
      cancelled: false,
      done: 0,
      total: chapters.length,
      episodes: [],
      failures: [],
      controller,
    }
    podcastRuns.set(runId, run)
    const send = (channel: string, payload: unknown): void => {
      if (!sender.isDestroyed()) sender.send(channel, payload)
    }
    const config = getActiveSettings('lab')
    const audioDir = path.join(dataDir, 'podcast-runs', runId)
    // fire-and-forget：单集错误在队列里按失败处理并续跑，这里只兜住编排自身的意外并广播 done。
    void (async () => {
      try {
        const outcome = await runBookPodcastQueue(
          {
            isCancelled: () => run.cancelled,
            hasExisting: (chapterId) => {
              if (input.refresh) return false
              return Boolean(getLabArtifact('podcast', `chapter:${chapterId}`))
            },
            generate: async (chapterId, title) => {
              const report = await runLab({
                config,
                demo: isDemoMode(),
                request: { tool: 'podcast', chapterId, bookIds: [input.bookId] },
                signal: controller.signal,
              })
              const artifact = saveLabArtifact({
                tool: 'podcast',
                scope: `chapter:${chapterId}`,
                title: report.title,
                content: report.markdown,
                meta: JSON.stringify({
                  request: { tool: 'podcast' as const, chapterId, bookIds: [input.bookId] },
                  bookId: input.bookId,
                  chapterId,
                  label: title,
                  bookPodcastRun: runId,
                }),
                bookId: input.bookId,
                chapterId,
              })
              let audioPath: string | undefined
              if (mode === 'script-audio') {
                audioPath = await synthesizePodcastEpisode(report.markdown, audioDir, title, () => run.cancelled)
              }
              run.episodes.push({
                chapterId,
                title,
                status: 'done',
                artifactId: artifact.id,
                ...(audioPath ? { audioPath } : {}),
              })
              return { artifactId: artifact.id, ...(audioPath ? { audioPath } : {}) }
            },
            onEvent: (episodeEvent) => {
              run.done = episodeEvent.done
              // 缓存命中集在 `generate` 之外短路，这里补记（产物 id 现查，供渲染层选集定位）。
              if (episodeEvent.phase === 'cached') {
                const existing = getLabArtifact('podcast', `chapter:${episodeEvent.chapterId}`)
                run.episodes.push({
                  chapterId: episodeEvent.chapterId,
                  title: episodeEvent.title,
                  status: 'cached',
                  ...(existing ? { artifactId: existing.id } : {}),
                })
              }
              send('podcast:book:progress', {
                runId,
                bookId: input.bookId,
                phase: episodeEvent.phase,
                chapterId: episodeEvent.chapterId,
                chapterTitle: episodeEvent.title,
                done: episodeEvent.done,
                total: episodeEvent.total,
                ...(episodeEvent.phase === 'failed' ? { error: episodeEvent.error } : {}),
              })
            },
          },
          chapters.map((chapter) => ({ chapterId: chapter.id, title: chapter.title })),
        )
        run.episodes = outcome.results
          .filter((item): item is PodcastQueueEpisodeResult & { status: 'cached' | 'done' } => item.status !== 'failed')
          .map((item) => ({
            chapterId: item.chapterId,
            title: item.title,
            status: item.status,
            ...(item.artifactId ? { artifactId: item.artifactId } : {}),
            ...(item.audioPath ? { audioPath: item.audioPath } : {}),
          }))
        run.failures = outcome.failures
        send('podcast:book:done', {
          runId,
          bookId: input.bookId,
          mode,
          cancelled: outcome.cancelled,
          done: outcome.results.length,
          total: chapters.length,
          episodes: run.episodes,
          failures: run.failures,
        } satisfies PodcastBookDoneEvent)
      } catch (error) {
        send('podcast:book:done', {
          runId,
          bookId: input.bookId,
          mode,
          cancelled: run.cancelled,
          done: run.done,
          total: chapters.length,
          episodes: run.episodes,
          failures: run.failures.length
            ? run.failures
            : [{ chapterId: '', title: '', message: error instanceof Error ? error.message : String(error) }],
        } satisfies PodcastBookDoneEvent)
      }
    })()
    return { runId, total: chapters.length }
  }
}

// —— 整本书播客化的主进程运行态（模块级：IPC handler 与队列协程共享）——

interface PodcastRun {
  runId: string
  bookId: string
  mode: 'script' | 'script-audio'
  cancelled: boolean
  done: number
  total: number
  episodes: PodcastRunEpisode[]
  failures: Array<{ chapterId: string; title: string; message: string }>
  controller: AbortController
}

/** 运行记录留在内存：窗口重载后任务中心的历史行仍在 localStorage，但取消/导出要求进程活着，界面上会明确提示。 */
const podcastRuns = new Map<string, PodcastRun>()

function sanitizeFileSegment(value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'episode'
}

/**
 * 音频合成在整集粒度直接串联千问 TTS 返回的 MP3 帧（每段由同一模型、同一采样率编码，
 * MP3 帧流天然可拼接）；跳过 Web Audio 解码-重编码一程，让整本队列不依赖渲染层存活。
 * 逐句走 `synthesizeTts` 的主进程缓存，段级重做后只有新文本重新计费。
 */
async function synthesizePodcastEpisode(
  script: string,
  audioDir: string,
  title: string,
  isCancelled: () => boolean,
): Promise<string> {
  const segments = podcastSegments(script)
  if (segments.length === 0) throw new Error('这一章的播客稿解析不出可合成的对白。')
  const ttsConfig = getQwenTtsConfig()
  fs.mkdirSync(audioDir, { recursive: true })
  const parts: Buffer[] = []
  for (const segment of segments) {
    if (isCancelled()) throw new Error('已取消整本播客生成。')
    const voice = segment.speaker === 'B' ? ttsConfig.voiceB || ttsConfig.voiceA : ttsConfig.voiceA
    const audio = await synthesizeTts({ text: segment.text, voice })
    parts.push(Buffer.from(audio.base64, 'base64'))
  }
  const file = path.join(audioDir, `${String(parts.length).padStart(2, '0')}-${sanitizeFileSegment(title)}.mp3`)
  fs.writeFileSync(file, Buffer.concat(parts))
  return file
}
