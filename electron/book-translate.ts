import type { BookTranslationOptions } from '../shared/types.js'

import { detectSourceLanguage } from './ai/notes-prompts.js'
import { isMissingApiKey } from './ai/provider.js'
import { translateChapter } from './ai/translate.js'
import {
  getBookSummary,
  getBookTranslationInfo,
  getChapter,
  getChapters,
  listTranslatedChapterIds,
  saveChapterTranslation,
} from './db.js'
import { getActiveSettings } from './settings.js'

const TRANSLATABLE_KINDS = new Set(['content', 'front', 'unknown'])
const MAX_CONCURRENCY = 2

export interface BookTranslationChapterEvent {
  chapterId: string
  title: string
  text: string
  html: string
  translatedAt: string
}

export interface BookTranslationProgressEvent {
  chapterId: string
  title: string
  done: number
  total: number
  translated: number
  message?: string
}

export interface BookTranslationRunResult {
  translated: number
  skipped: number
  failed: Array<{ chapterId: string; title: string; message: string }>
  cancelled: boolean
}

function hasTranslation(chapter: ReturnType<typeof getChapter>): boolean {
  // 旧版纯文本译文没有结构；全书翻译时顺手升级成保留标题/表格的 HTML。
  return Boolean(chapter.translatedHtml?.trim())
}

/** 全书翻译和任务中心使用同一套章节筛选规则。 */
export function selectTranslatableChapters(bookId: string, options?: BookTranslationOptions) {
  const requested = options?.chapterIds ? new Set(options.chapterIds) : null
  // `onlyMissing`（shared/types.ts 的「只处理还没有译文的章节」）此前从未被读取：
  // 任务中心重试带着它调用时会被静默忽略，已有译文的章节被整章重翻，白烧一次 API 调用。
  const translatedIds = options?.onlyMissing ? listTranslatedChapterIds(bookId) : null
  return getChapters(bookId).filter(
    (chapter) =>
      !chapter.hidden &&
      chapter.chars > 0 &&
      TRANSLATABLE_KINDS.has(chapter.kind) &&
      (!requested || requested.has(chapter.id)) &&
      (!translatedIds || !translatedIds.has(chapter.id)),
  )
}

/**
 * 整本翻译：按可见正文逐章翻译，默认跳过已有译文。
 * 单章失败不会中断全书，失败章节会交给任务中心重试。
 */
export async function runBookTranslation(args: {
  bookId: string
  options?: BookTranslationOptions
  signal: AbortSignal
  onProgress?: (event: BookTranslationProgressEvent) => void
  onChapterTranslated?: (event: BookTranslationChapterEvent) => void
}): Promise<BookTranslationRunResult> {
  const info = getBookTranslationInfo(args.bookId)
  if (!info.foreign) throw new Error('这本书看起来主要是中文，不需要翻译。')
  const book = getBookSummary(args.bookId)
  if (!book) throw new Error('找不到这本书。')

  const options = args.options ?? {}
  const selected = selectTranslatableChapters(args.bookId, options)
  if (selected.length === 0) {
    return { translated: 0, skipped: 0, failed: [], cancelled: false }
  }

  const config = getActiveSettings('notes')
  if (isMissingApiKey(config)) {
    throw new Error('还没有配置 API Key，无法翻译原文。')
  }

  let translated = 0
  let skipped = 0
  let completed = 0
  let cursor = 0
  const failed: BookTranslationRunResult['failed'] = []

  const emit = (chapterId: string, title: string, message?: string): void => {
    args.onProgress?.({
      chapterId,
      title,
      done: completed,
      total: selected.length,
      translated,
      ...(message ? { message } : {}),
    })
  }

  // 通知是「译完之后的副作用」：ipc.ts 里它走 webContents.send，窗口销毁/序列化异常都可能抛。
  // 若让它留在翻译的 try 里，同一章会被同时计入 translated 和 failed，任务中心重试等于重复付费。
  const notifyTranslated = (event: BookTranslationChapterEvent): void => {
    try {
      args.onChapterTranslated?.(event)
    } catch (error) {
      console.warn('[translate] 译文通知失败', error instanceof Error ? error.message : error)
    }
  }

  const worker = async (): Promise<void> => {
    while (!args.signal.aborted) {
      const index = cursor++
      const meta = selected[index]
      if (!meta) return
      // worker 绝不能 reject：Promise.all 会立刻整体失败（统计丢失、另一个 worker 也停不下来）。
      try {
        let chapter: ReturnType<typeof getChapter>
        try {
          chapter = getChapter(meta.id)
        } catch (error) {
          completed++
          failed.push({
            chapterId: meta.id,
            title: meta.title,
            message: error instanceof Error ? error.message : String(error),
          })
          emit(meta.id, meta.title)
          continue
        }

        if (!options.force && hasTranslation(chapter)) {
          skipped++
          completed++
          emit(meta.id, meta.title)
          continue
        }

        // translateChapter 会为这两类**预期内**情况直接抛错（空正文 / 本来就是中文）。
        // 事先判掉并计入 skipped：混合语言书籍里的中文附录章节此前会被永久记入 failed，
        // 任务中心于是把整次任务置成 error，用户点「重试」只会再失败一次，永远不收敛。
        if (!chapter.text.trim() || !detectSourceLanguage(chapter.text).foreign) {
          skipped++
          completed++
          emit(meta.id, meta.title)
          continue
        }

        // 开始一章前先更新任务中心，长章节不会看起来卡住。
        emit(meta.id, meta.title, `正在翻译「${meta.title}」`)
        let saved: BookTranslationChapterEvent | null = null
        try {
          const result = await translateChapter({
            bookTitle: book.title,
            chapterTitle: chapter.title,
            html: chapter.formattedHtml ?? chapter.html ?? '',
            text: chapter.text,
            config,
            signal: args.signal,
          })
          // 取消时**仍然落库**：`translateChapter` 已经把整章译完、费用也付了，
          // 这里 `return` 换来的只是「用户点继续后本章从头再翻一遍」——双倍成本。
          // 落库不会让状态错乱：`translated++` 之后立刻 return，不再 emit 进度。
          const { translatedAt } = saveChapterTranslation(chapter.id, result.html, result.text)
          translated++
          saved = {
            chapterId: chapter.id,
            title: chapter.title,
            text: result.text,
            html: result.html,
            translatedAt,
          }
          if (args.signal.aborted) return
        } catch (error) {
          if (args.signal.aborted) return
          failed.push({
            chapterId: chapter.id,
            title: chapter.title,
            message: error instanceof Error ? error.message : String(error),
          })
        }
        if (saved) notifyTranslated(saved)
        completed++
        emit(meta.id, meta.title)
      } catch (error) {
        // 走到这里说明异常出在章节处理之外（多半是进度回调），只记录，避免重复计数。
        console.warn('[translate] 章节处理异常', error instanceof Error ? error.message : error)
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENCY, selected.length) }, () => worker()),
  )

  return {
    translated,
    skipped,
    failed,
    cancelled: args.signal.aborted,
  }
}
