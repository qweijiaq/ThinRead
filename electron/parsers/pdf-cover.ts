import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { findPdfScript, killScriptTree } from './pdf-ocr.js'

export interface BookCover {
  data: Uint8Array
  mime: string
  extension: string
}

const MAX_COVER_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = 60_000

/** 用 PDFKit 渲染第一页当封面；非 macOS 没有 PDFKit 时由书架显示文字封面。 */
export async function extractPdfCover(sourcePath: string): Promise<BookCover | null> {
  if (process.platform !== 'darwin') return null
  try {
    // `access` 只证明「存在且可读」，目录同样能通过；封面渲染必须拿到普通文件。
    const stat = await fs.stat(sourcePath)
    if (!stat.isFile()) return null
  } catch {
    return null
  }
  let script: string
  try {
    script = findPdfScript()
  } catch {
    return null
  }

  const target = path.join(os.tmpdir(), `reading-notes-pdf-cover-${crypto.randomUUID()}.png`)
  // 绝对路径：`-` 开头的路径会被 swift 驱动当成编译选项；进程组：超时后孤儿渲染进程
  // 会继续跑并把 finally 里删掉的临时 PNG 重新写出来。
  const resolvedSource = path.resolve(sourcePath)
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('swift', [script, 'cover', resolvedSource, target], {
        stdio: ['ignore', 'ignore', 'ignore'],
        detached: true,
      })
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        killScriptTree(child)
      }, TIMEOUT_MS)
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      // 被信号终止时 `code` 为 null：区分「超时被我们杀掉」和「脚本自己崩了」，
      // 否则错误里只有一句「退出（null）」，排障时无从下手。
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        if (code === 0) return resolve()
        if (timedOut) return reject(new Error(`PDF 封面渲染超过 ${TIMEOUT_MS / 1000} 秒，已停止。`))
        reject(new Error(`PDF 封面进程退出（${code ?? `信号 ${signal ?? '未知'}`}）`))
      })
    })
    // 先看体积再读：swift 异常产出超大 PNG（或临时路径被指向大文件）时，
    // 原来会先把它整个读进主进程内存再事后校验，上限等于形同虚设。
    const stat = await fs.stat(target)
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_COVER_BYTES) return null
    const buffer = await fs.readFile(target)
    if (buffer.length === 0 || buffer.length > MAX_COVER_BYTES) return null
    return { data: new Uint8Array(buffer), mime: 'image/png', extension: '.png' }
  } catch {
    return null
  } finally {
    await fs.rm(target, { force: true }).catch(() => undefined)
  }
}
