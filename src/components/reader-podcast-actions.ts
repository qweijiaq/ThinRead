

import { bridge } from '../lib/bridge.js'



















import { t } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'





import { confirmDialog } from './ConfirmDialog.js'
import type { ListenPodcastContext, ListenPodcastEpisode } from './ListenPanel.js'
import { saveLabArtifact } from '../lib/lab-artifacts.js'
import { bookPodcastEstimate, groupPodcastEpisodes } from '../hooks/useBookPodcast.js'


/** 创建阅读器播客操作。 */
export function createReaderPodcastActions(vm: Record<string, any>): Record<string, (...args: any[]) => any> {
  const { bookPodcast, bookTitle, chapter, chapterIdRef, onNotify, podcastBusy, setBookDialog, setBookDialogBusy, setPodcastBusy, setPodcastError, setPodcastPanel, setPodcastPreflight } = vm

  /** 加载播客选集。 */
  async function loadPodcastEpisodes(): Promise<ListenPodcastEpisode[]> {
    const artifacts = await bridge.listLabArtifacts('podcast', 60)
    return groupPodcastEpisodes(artifacts)
  }

  /** 无读薄稿时的引导复用听读空态的口径：先说清缺什么，再让用户决定是否继续。 */
  async function requestChapterPodcast(): Promise<void> {
    const snapshot = chapter
    if (!snapshot || podcastBusy) return
    setPodcastError(null)
    try {
      const settings = await bridge.getSettings()
      if (settings.demo) {
        void runChapterPodcast()
        return
      }
      const notes = await bridge.listNotes(snapshot.bookId, snapshot.id)
      const hasCondensed = notes.some((note) => note.kind === 'condensed')
      if (!hasCondensed) {
        const proceed = await confirmDialog({
          title: t('本章还没有读薄稿'),
          message: t('双人播客会更依赖原文本身，建议先「读薄」这一章再生成。仍要现在生成播客脚本？'),
          confirmLabel: t('继续生成'),
        })
        if (!proceed) return
      }
      const model = settings.labModel || settings.model
      setPodcastPreflight({
        chars: snapshot.text.length,
        model,
        provider: settings.provider,
        mode: settings.generationMode,
        pricing: settings.aiPricing?.[model] ?? null,
      })
    } catch (err) {
      setPodcastError(messageOf(err))
    }
  }

  /** 运行章节播客。 */
  async function runChapterPodcast(): Promise<void> {
    const snapshot = chapter
    if (!snapshot) return
    setPodcastBusy(true)
    setPodcastError(null)
    try {
      const report = await bridge.runLab({ tool: 'podcast', chapterId: snapshot.id, bookIds: [snapshot.bookId] })
      const meta = {
        request: { tool: 'podcast' as const, chapterId: snapshot.id, bookIds: [snapshot.bookId] },
        bookId: snapshot.bookId,
        chapterId: snapshot.id,
        label: snapshot.title,
      }
      let savedId: string | null = null
      let savedMeta: string | null = null
      try {
        const saved = await saveLabArtifact('podcast', report.title, report.markdown, meta, `chapter:${snapshot.id}`)
        savedId = saved.id
        savedMeta = saved.meta
      } catch (err) {
        setPodcastError(`${t('播客脚本已生成，但写入历史失败（切走后会丢失）：')}${messageOf(err)}`)
      }
      if (chapterIdRef.current !== snapshot.id) {
        onNotify?.({ kind: 'info', text: `${t('双人播客已生成')} · ${snapshot.title}` })
        return
      }
      const context: ListenPodcastContext = {
        chapterId: snapshot.id,
        artifactId: savedId,
        scope: `chapter:${snapshot.id}`,
        meta: savedMeta ?? JSON.stringify(meta),
        run: null,
      }
      let episodes: ListenPodcastEpisode[] = []
      try {
        episodes = await loadPodcastEpisodes()
      } catch {
        // 选集刷新失败不影响本章播放。
      }
      setPodcastPanel({
        title: `${t('双人播客')} · ${bookTitle}`,
        text: report.markdown,
        context,
        episodes: episodes.length > 1 ? episodes : undefined,
      })
    } catch (err) {
      if (chapterIdRef.current === snapshot.id) setPodcastError(messageOf(err))
      else onNotify?.({ kind: 'error', text: messageOf(err) })
    } finally {
      setPodcastBusy(false)
    }
  }

  /** 打开书籍播客对话框。 */
  async function openBookPodcastDialog(): Promise<void> {
    const snapshot = chapter
    if (!snapshot) return
    setPodcastError(null)
    try {
      const [settings, opened] = await Promise.all([bridge.getSettings(), bridge.openBook(snapshot.bookId)])
      const visible = opened.chapters.filter((item) => !item.hidden)
      if (visible.length === 0) {
        setPodcastError(t('这本书没有可生成播客的章节。'))
        return
      }
      const model = settings.labModel || settings.model
      const estimate = bookPodcastEstimate({
        chapterCount: visible.length,
        totalChars: visible.reduce((sum, item) => sum + (Number.isFinite(item.chars) ? item.chars : 0), 0),
        pricing: settings.aiPricing?.[model] ?? null,
      })
      setBookDialog({
        chapters: visible.length,
        tokens: `~${estimate.tokens.toLocaleString()} tokens`,
        cost:
          estimate.cost === null
            ? t('未填写价格，无法估算')
            : estimate.cost === 0
              ? t('本地模型，不产生 token 费用')
              : estimate.cost < 0.01
                ? '< ¥0.01'
                : `≈ ¥${estimate.cost.toFixed(2)}`,
      })
    } catch (err) {
      setPodcastError(messageOf(err))
    }
  }

  /** 启动书籍播客。 */
  async function startBookPodcast(mode: 'script' | 'script-audio'): Promise<void> {
    const snapshot = chapter
    if (!snapshot) return
    setBookDialogBusy(true)
    setBookDialog(null)
    const started = await bookPodcast.start(snapshot.bookId, mode, false)
    setBookDialogBusy(false)
    if (started) {
      onNotify?.({ kind: 'info', text: t('整本书播客已开始，进度见右下角任务中心；取消只停止后续章节。') })
    }
  }

  /** 整本队列完成后刷新选集：run 信息（导出整本 MP3 用）挂到每一集上。 */
  async function applyBookRunDone(event: { runId: string; mode: 'script' | 'script-audio' }): Promise<void> {
    try {
      const run = { runId: event.runId, mode: event.mode }
      const episodes = (await loadPodcastEpisodes()).map((item) => ({ ...item, run }))
      if (episodes.length === 0) return
      setPodcastPanel((current: any) => {
        const matched = episodes.find((item) => item.chapterId === current?.context.chapterId) ?? episodes[0]!
        return {
          title: `${t('双人播客')} · ${bookTitle}`,
          text: matched.text,
          context: {
            chapterId: matched.chapterId,
            artifactId: matched.artifactId,
            scope: `chapter:${matched.chapterId}`,
            meta: matched.meta ?? null,
            run,
          },
          episodes: episodes.length > 1 ? episodes : undefined,
        }
      })
    } catch (err) {
      onNotify?.({ kind: 'error', text: `${t('选集刷新失败：')}${messageOf(err)}` })
    }
  }

  /** 段级重做/编辑保存后刷新选集（保留 run 归属）。 */
  async function refreshPanelEpisodes(): Promise<void> {
    try {
      const episodes = await loadPodcastEpisodes()
      setPodcastPanel((current: any) => {
        if (!current) return current
        const run = current.episodes?.[0]?.run ?? null
        const mapped = run ? episodes.map((item) => ({ ...item, run })) : episodes
        return { ...current, episodes: mapped.length > 1 ? mapped : undefined }
      })
    } catch {
      // 静默：下次打开面板会重新读。
    }
  }

  return { loadPodcastEpisodes, requestChapterPodcast, runChapterPodcast, openBookPodcastDialog, startBookPodcast, applyBookRunDone, refreshPanelEpisodes }
}
