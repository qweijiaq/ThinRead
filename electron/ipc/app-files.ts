import fs from 'node:fs/promises'
import path from 'node:path'

import { app, ClipboardItem, Notification, clipboard, nativeImage, dialog, ipcMain } from 'electron'
import type { BrowserWindow, OpenDialogOptions } from 'electron'

import {
  MAX_STAGED_AUDIO_BYTES,
  copyImageArgs,
  copyTextArgs,
  notifyArgs,
  saveAudioArgs,
  saveBinaryArgs,
  saveImageArgs,
  saveImagesArgs,
  saveTextArgs,
  saveTextFileArgs,
  stageAudioChunkArgs,
} from '../../shared/ipc-schemas.js'
import type { SaveFileResult, SaveImagesResult } from '../../shared/types.js'
import { renderHtmlToPdf } from '../pdf.js'
import { parseIpc } from './parse.js'

/**
 * 整章音频导出的暂存通道（app:stage-audio-chunk → app:save-audio）。
 *
 * 渲染层把 WAV/MP3 编码结果按 ≤2MB 的 Buffer 分片直接追加进临时目录，`combineAudioSegments`
 * 返回 `staged:<token>:<ext>` 引用；保存时这里认引用、弹既有保存对话框、从暂存目录 copyFile。
 * 整章音频不再做 base64 往返（45 分钟章节曾是 GB 级峰值内存的主因）。
 * token 锁死 UUIDv4 形态：暂存文件名由它拼出，不给路径穿越留口子。
 */
const AUDIO_STAGED_REF = /^staged:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(wav|mp3)$/

/** 返回音频暂存目录路径。 */
export function audioStageDir(): string {
  return path.join(app.getPath('temp'), 'thinread-audio-stages')
}

/** 生成音频暂存文件的完整路径。 */
function audioStagePath(token: string, ext: string): string {
  return path.join(audioStageDir(), `${token}.${ext}`)
}

/** 解析暂存音频引用。 */
function parseStagedAudioRef(value: string): { token: string; ext: 'wav' | 'mp3' } | null {
  const match = AUDIO_STAGED_REF.exec(value)
  return match ? { token: match[1]!, ext: match[2] as 'wav' | 'mp3' } : null
}


/** 注册应用文件IPC。 */
export function registerAppFilesIpc({ getWindow }: { getWindow: () => BrowserWindow | null }): void {
  ipcMain.handle('app:notify', (_event, rawTitle: unknown, rawBody: unknown) => {
    const [title, body] = parseIpc('app:notify', notifyArgs, [rawTitle, rawBody])
    if (!Notification.isSupported()) return
    new Notification({ title: title.slice(0, 80), body: body.slice(0, 240) }).show()
  })

  ipcMain.handle('app:copy-text', (_event, rawText: unknown) => {
    const [text] = parseIpc('app:copy-text', copyTextArgs, [rawText])
    clipboard.writeText(text)
  })

  ipcMain.handle(
    'app:save-text-file',
    async (_event, rawName: unknown, rawContent: unknown, rawExtension: unknown): Promise<SaveFileResult> => {
      const [defaultName, content, extension] = parseIpc('app:save-text-file', saveTextFileArgs, [
        rawName,
        rawContent,
        rawExtension,
      ])
      const win = getWindow()
      const filter =
        extension === 'bib'
          ? { name: 'BibTeX', extensions: ['bib'] }
          : extension === 'ris'
            ? { name: 'RIS', extensions: ['ris'] }
            : { name: '文本', extensions: ['txt'] }
      const suggested = path.basename(
        typeof defaultName === 'string' && defaultName.trim() ? defaultName : `citation.${extension}`,
      )
      const withExtension = suggested.toLowerCase().endsWith(`.${extension}`)
        ? suggested
        : `${suggested}.${extension}`
      const options = {
        title: '导出引用',
        defaultPath: withExtension,
        filters: [filter],
      }
      const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return { saved: false, path: null }
      const filePath = result.filePath.toLowerCase().endsWith(`.${extension}`)
        ? result.filePath
        : `${result.filePath}.${extension}`
      await fs.writeFile(filePath, content, 'utf8')
      return { saved: true, path: filePath }
    },
  )

  ipcMain.handle('app:save-markdown', async (_event, rawName: unknown, rawContent: unknown): Promise<SaveFileResult> => {
    const [defaultName, content] = parseIpc('app:save-markdown', saveTextArgs, [rawName, rawContent])
    const win = getWindow()
    const suggested = path.basename(typeof defaultName === 'string' && defaultName.trim() ? defaultName : 'reading-note.md')
    const options = {
      title: '导出读薄稿',
      defaultPath: suggested.endsWith('.md') ? suggested : `${suggested}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.md' ? result.filePath : `${result.filePath}.md`
    await fs.writeFile(filePath, content, 'utf8')
    return { saved: true, path: filePath }
  })

  ipcMain.handle('app:save-image', async (_event, rawDataUrl: unknown, rawDefaultName: unknown): Promise<SaveFileResult> => {
    const [dataUrl, defaultName] = parseIpc('app:save-image', saveImageArgs, [rawDataUrl, rawDefaultName])
    if (!dataUrl.startsWith('data:image/png;base64,')) {
      throw new Error('图片数据无效。')
    }
    const win = getWindow()
    const suggested = path.basename(defaultName?.trim() ? defaultName : 'reading-card.png')
    const options = {
      title: '保存分享卡',
      defaultPath: suggested.endsWith('.png') ? suggested : `${suggested}.png`,
      filters: [{ name: 'PNG', extensions: ['png'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.png' ? result.filePath : `${result.filePath}.png`
    await fs.writeFile(filePath, Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64'))
    return { saved: true, path: filePath }
  })
  ipcMain.handle('app:stage-audio-chunk', async (_event, token: unknown, ext: unknown, chunk: unknown): Promise<void> => {
    const [safeToken, safeExt, bytes] = parseIpc('app:stage-audio-chunk', stageAudioChunkArgs, [token, ext, chunk])
    const dir = audioStageDir()
    await fs.mkdir(dir, { recursive: true })
    const file = audioStagePath(safeToken, safeExt)
    // 总量熔断：失控的渲染层不能靠无限分片把临时盘写满。
    try {
      const stat = await fs.stat(file)
      if (stat.size + bytes.byteLength > MAX_STAGED_AUDIO_BYTES) throw new Error('音频数据无效。')
    } catch (error) {
      if (error instanceof Error && error.message === '音频数据无效。') throw error
      // ENOENT = 首片，正常继续。
    }
    await fs.appendFile(file, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  })
  ipcMain.handle('app:save-audio', async (_event, rawPayload: unknown, rawDefaultName: unknown): Promise<SaveFileResult> => {
    const [payload, defaultName] = parseIpc('app:save-audio', saveAudioArgs, [rawPayload, rawDefaultName])
    if (!payload.trim()) throw new Error('音频数据无效。')
    // 新链路是 `staged:<token>:<ext>` 引用：字节已分片暂存，这里只选路径并拷贝；
    // 旧式整段 base64 字符串仍然兼容（非分段的调用方），行为与报错文案保持不变。
    const staged = parseStagedAudioRef(payload)
    let legacyBuffer: Buffer | null = null
    if (staged) {
      let size = 0
      try {
        size = (await fs.stat(audioStagePath(staged.token, staged.ext))).size
      } catch {
        throw new Error('音频数据无效。')
      }
      if (size === 0) throw new Error('音频数据为空。')
    } else {
      legacyBuffer = Buffer.from(payload, 'base64')
      if (legacyBuffer.length === 0) throw new Error('音频数据为空。')
    }
    const win = getWindow()
    const suggested = path.basename(defaultName.trim() ? defaultName : 'reading-audio.wav')
    const wantsMp3 = suggested.toLowerCase().endsWith('.mp3')
    const extension = wantsMp3 ? 'mp3' : 'wav'
    const options = {
      title: '保存整章音频',
      defaultPath: suggested.toLowerCase().endsWith(`.${extension}`) ? suggested : `${suggested}.${extension}`,
      filters: wantsMp3 ? [{ name: 'MP3', extensions: ['mp3'] }] : [{ name: 'WAV', extensions: ['wav'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath =
      path.extname(result.filePath).toLowerCase() === `.${extension}` ? result.filePath : `${result.filePath}.${extension}`
    if (staged) {
      await fs.copyFile(audioStagePath(staged.token, staged.ext), filePath)
    } else {
      await fs.writeFile(filePath, legacyBuffer!)
    }
    return { saved: true, path: filePath }
  })

  ipcMain.handle(
    'app:save-images',
    async (_event, rawImages: unknown, rawDefaultDirName: unknown): Promise<SaveImagesResult> => {
      const [images, defaultDirName] = parseIpc('app:save-images', saveImagesArgs, [
        rawImages,
        rawDefaultDirName,
      ])
      const validated = images.map((item, index) => {
        const dataUrl = item.dataUrl
        if (!dataUrl.startsWith('data:image/png;base64,')) {
          throw new Error('图片数据无效。')
        }
        const raw = item.name?.trim() ? path.basename(item.name.trim()) : `page-${index + 1}.png`
        const safe = raw.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
        return {
          dataUrl,
          name: safe.toLowerCase().endsWith('.png') ? safe : `${safe || `page-${index + 1}`}.png`,
        }
      })
      const win = getWindow()
      const options: OpenDialogOptions = {
        title: '选择小红书图文的保存文件夹',
        properties: ['openDirectory', 'createDirectory'],
      }
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) return { saved: false, path: null, count: 0 }
      const folder = defaultDirName ?? ''
        .replace(/[\\/:*?"<>|#%{}]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40)
      // `.` 不在上面的黑名单里：目录名是 `..` 时 join 会跑到用户所选目录的父级。
      const safeFolder = /^\.+$/.test(folder) ? '' : folder
      const root = path.resolve(result.filePaths[0]!)
      const dir = path.resolve(root, safeFolder || '页边-小红书')
      if (!dir.startsWith(`${root}${path.sep}`)) throw new Error('保存目录名无效。')
      await fs.mkdir(dir, { recursive: true })
      for (const item of validated) {
        await fs.writeFile(path.join(dir, item.name), Buffer.from(item.dataUrl.slice('data:image/png;base64,'.length), 'base64'))
      }
      return { saved: true, path: dir, count: validated.length }
    },
  )

  ipcMain.handle('app:copy-image', async (_event, rawDataUrl: unknown) => {
    const [dataUrl] = parseIpc('app:copy-image', copyImageArgs, [rawDataUrl])
    let image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) {
      // nativeImage 对 SVG/部分 WebP 支持不稳定，用 canvas 先栅格化再写入剪贴板。
      try {
        const match = /^data:image\/[a-z0-9.+-]+;base64,([\s\S]+)$/i.exec(dataUrl)
        if (!match) throw new Error('unsupported image data')
        const { createCanvas, loadImage } = await import('@napi-rs/canvas')
        const source = await loadImage(Buffer.from(match[1]!, 'base64'))
        const canvas = createCanvas(source.width, source.height)
        const context = canvas.getContext('2d')
        context.drawImage(source, 0, 0)
        image = nativeImage.createFromBuffer(canvas.toBuffer('image/png'))
      } catch {
        image = nativeImage.createEmpty()
      }
    }
    if (image.isEmpty()) throw new Error('图片格式不支持复制。')
    const png = image.toPNG()
    await clipboard.write([
      new ClipboardItem({
        'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }),
      }),
    ])
  })

  ipcMain.handle('app:save-binary', async (_event, rawDefaultName: unknown, rawBase64: unknown): Promise<SaveFileResult> => {
    const [defaultName, base64] = parseIpc('app:save-binary', saveBinaryArgs, [rawDefaultName, rawBase64])
    if (!base64.trim()) throw new Error('导出内容无效。')
    const buffer = Buffer.from(base64, 'base64')
    if (buffer.length === 0) throw new Error('导出内容为空。')
    const win = getWindow()
    const suggested = path.basename(defaultName.trim() ? defaultName : 'reading-notes.zip')
    const options = {
      title: '导出发布包',
      defaultPath: suggested.toLowerCase().endsWith('.zip') ? suggested : `${suggested}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.zip' ? result.filePath : `${result.filePath}.zip`
    await fs.writeFile(filePath, buffer)
    return { saved: true, path: filePath }
  })

  ipcMain.handle('app:save-html', async (_event, rawName: unknown, rawContent: unknown): Promise<SaveFileResult> => {
    const [defaultName, content] = parseIpc('app:save-html', saveTextArgs, [rawName, rawContent])
    const win = getWindow()
    const suggested = path.basename(typeof defaultName === 'string' && defaultName.trim() ? defaultName : 'reading-note.html')
    const options = {
      title: '导出博客分享页',
      defaultPath: suggested.toLowerCase().endsWith('.html') ? suggested : `${suggested}.html`,
      filters: [{ name: 'HTML', extensions: ['html'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.html' ? result.filePath : `${result.filePath}.html`
    await fs.writeFile(filePath, content, 'utf8')
    return { saved: true, path: filePath }
  })

  ipcMain.handle('app:save-pdf', async (_event, rawName: unknown, rawHtml: unknown): Promise<SaveFileResult> => {
    const [defaultName, html] = parseIpc('app:save-pdf', saveTextArgs, [rawName, rawHtml])
    if (!html.trim()) throw new Error('导出内容无效。')
    const win = getWindow()
    const suggested = path.basename(typeof defaultName === 'string' && defaultName.trim() ? defaultName : 'reading-note.pdf')
    const options = {
      title: '导出排版 PDF',
      defaultPath: suggested.toLowerCase().endsWith('.pdf') ? suggested : `${suggested}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false, path: null }
    const filePath = path.extname(result.filePath).toLowerCase() === '.pdf' ? result.filePath : `${result.filePath}.pdf`
    await fs.writeFile(filePath, await renderHtmlToPdf(html))
    return { saved: true, path: filePath }
  })



  ipcMain.handle(
    'app:save-text-file',
    async (_event, rawName: unknown, rawContent: unknown, rawExtension: unknown): Promise<SaveFileResult> => {
      const [defaultName, content, extension] = parseIpc('app:save-text-file', saveTextFileArgs, [
        rawName,
        rawContent,
        rawExtension,
      ])
      const win = getWindow()
      const filter =
        extension === 'bib'
          ? { name: 'BibTeX', extensions: ['bib'] }
          : extension === 'ris'
            ? { name: 'RIS', extensions: ['ris'] }
            : { name: '文本', extensions: ['txt'] }
      const suggested = path.basename(
        typeof defaultName === 'string' && defaultName.trim() ? defaultName : `citation.${extension}`,
      )
      const withExtension = suggested.toLowerCase().endsWith(`.${extension}`)
        ? suggested
        : `${suggested}.${extension}`
      const options = {
        title: '导出引用',
        defaultPath: withExtension,
        filters: [filter],
      }
      const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return { saved: false, path: null }
      const filePath = result.filePath.toLowerCase().endsWith(`.${extension}`)
        ? result.filePath
        : `${result.filePath}.${extension}`
      await fs.writeFile(filePath, content, 'utf8')
      return { saved: true, path: filePath }
    },
  )
}
