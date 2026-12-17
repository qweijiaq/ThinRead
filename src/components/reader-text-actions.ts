
import { bridge } from '../lib/bridge.js'










import { 
  chapterDeepLink } from '../lib/reader-content.js'









import { t } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'











/** 创建阅读器文本操作。 */
export function createReaderTextActions(vm: Record<string, any>): Record<string, (...args: any[]) => any> {
  const { applyChapterHtml, chapter, chapterIdRef, codeAssistRef, containerRef, onNotify, setCodeReview, setFullCopied, setImageStatus, setImageStatusError, setLinkCopied, setPendingFix, setUnderstandingImages, understandingRef } = vm
  /** 对章节图片发起 AI 识图并写回解析结果。 */
  async function understandImages(single?: string): Promise<void> {
    const root = containerRef.current
    if (!root || !chapter || understandingRef.current) return
    const ownerId = chapter.id
    const all = [...root.querySelectorAll('img')]
      .filter((img) => img.dataset.imageUnderstood !== '1')
      .map((img) => img.currentSrc || img.src)
      .filter(Boolean)
    const targets = single ? [single] : [...new Set(all)]
    if (targets.length === 0) {
      const message = t('这一章没有需要理解的图片')
      setImageStatus(message)
      setImageStatusError(false)
      onNotify?.({ kind: 'info', text: message })
      return
    }
    understandingRef.current = true
    setUnderstandingImages(true)
    setImageStatusError(false)
    let understood = 0
    let usedModel = ''
    try {
      for (let index = 0; index < targets.length; index++) {
        // 用户已经切走这一章：剩下的图片不再发送，免得白花模型额度。
        if (chapterIdRef.current !== ownerId) break
        setImageStatus(
          targets.length > 1
            ? `${t('理解图片中')} ${index + 1}/${targets.length}`
            : t('理解图片中…'),
        )
        const result = await bridge.understandChapterImage(ownerId, targets[index]!)
        applyChapterHtml(ownerId, result.html)
        usedModel = result.model || usedModel
        understood += result.understood
      }
      const message = `${t('已理解')} ${understood} ${t('张图片')}${usedModel ? ` · ${usedModel}` : ''}`
      setImageStatus(message)
      if (understood > 0) onNotify?.({ kind: 'info', text: message })
      window.setTimeout(() => setImageStatus(null), 2200)
    } catch (error) {
      const message = messageOf(error)
      setImageStatus(message)
      setImageStatusError(true)
      onNotify?.({ kind: 'error', text: message })
    } finally {
      understandingRef.current = false
      setUnderstandingImages(false)
    }
  }

  /**
   * 复制整章正文（#221）。
   *
   * `bridge.copyText` 返回 Promise（主进程写剪贴板会失败：剪贴板不可用、平台限制、
   * IPC 通道异常）。原来只有 `.then()`，失败时既没有提示、还留下一条 unhandled rejection，
   * 按钮文案也仍然显示「复制全文」——用户会以为已经复制成功。
   */
  async function copyFullText(): Promise<void> {
    if (!chapter) return
    try {
      await bridge.copyText(`${chapter.title}\n\n${chapter.text}`)
      setFullCopied(true)
      window.setTimeout(() => setFullCopied(false), 1600)
    } catch (error) {
      onNotify?.({ kind: 'error', text: `${t('复制失败：')}${messageOf(error)}` })
    }
  }

  /**
   * 复制章节深链（#221 同源）。
   *
   * 原来是 `void bridge.copyText(...)` 之后**无条件** `setLinkCopied(true)`：复制根本没成功
   * （甚至没 await 完）就先把菜单项改成「已复制链接」，属于假报成功。这里改成 await + catch。
   */
  async function copyDeepLink(): Promise<void> {
    if (!chapter) return
    try {
      await bridge.copyText(chapterDeepLink(chapter.bookId, chapter.id))
      setLinkCopied(true)
      window.setTimeout(() => setLinkCopied(false), 1600)
    } catch (error) {
      onNotify?.({ kind: 'error', text: `${t('复制失败：')}${messageOf(error)}` })
    }
  }

  /** 运行代码辅助。 */
  async function runCodeAssist(input: { action: 'review' | 'explain' | 'fix'; code: string; language: string }): Promise<void> {
    if (!chapter || codeAssistRef.current) return
    const ownerId = chapter.id
    codeAssistRef.current = true
    if (input.action === 'review') {
      setCodeReview({
        open: true,
        loading: true,
        code: input.code,
        language: input.language,
        review: '',
        error: null,
        model: '',
      })
      try {
        const result = await bridge.codeAssist(ownerId, input.code, 'review', input.language)
        // 换章之后这份评审属于上一章的代码，直接收起对话框，别让它挂在新章节上。
        if (chapterIdRef.current !== ownerId) {
          setCodeReview(null)
          return
        }
        setCodeReview((current: any) =>
          current
            ? { ...current, loading: false, review: result.text, model: result.model ?? '' }
            : current,
        )
      } catch (error) {
        const message = messageOf(error)
        setCodeReview((current: any) =>
          chapterIdRef.current === ownerId && current ? { ...current, loading: false, error: message } : current,
        )
      } finally {
        codeAssistRef.current = false
      }
      return
    }

    if (input.action === 'fix') {
      try {
        const result = await bridge.codeAssist(ownerId, input.code, 'fix', input.language)
        if (chapterIdRef.current !== ownerId) {
          onNotify?.({ kind: 'info', text: t('章节已切换，这次代码修复的结果没有应用。') })
          return
        }
        if (result.text.trim() === input.code.trim()) {
          onNotify?.({ kind: 'info', text: t('代码没有需要修复的地方') })
        } else {
          setPendingFix({ code: input.code, fixed: result.text, model: result.model ?? '' })
        }
      } catch (error) {
        onNotify?.({ kind: 'error', text: messageOf(error) })
      } finally {
        codeAssistRef.current = false
      }
      return
    }

    try {
      const result = await bridge.codeAssist(ownerId, input.code, 'explain', input.language)
      if (chapterIdRef.current !== ownerId) {
        onNotify?.({ kind: 'info', text: t('章节已切换，这次代码理解的结果没有写入当前正文。') })
        return
      }
      // 讲代码期间换了章节：结果不再属于当前正文，丢掉。
      applyChapterHtml(ownerId, result.html)
      onNotify?.({
        kind: 'info',
        text: `${t('已理解代码')}${result.model ? ` · ${result.model}` : ''}`,
      })
    } catch (error) {
      onNotify?.({ kind: 'error', text: messageOf(error) })
    } finally {
      codeAssistRef.current = false
    }
  }
  return { understandImages, copyFullText, copyDeepLink, runCodeAssist }
}
