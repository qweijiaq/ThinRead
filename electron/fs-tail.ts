import fs from 'node:fs'

/**
 * 只读文件尾部最多 `maxBytes` 字节。
 *
 * 为了保住「尾部」这一小段却用 `readFileSync` 整个文件，会瞬时分配一份与文件等大的 Buffer：
 * 按天追加的 JSONL / trace 在重度使用日能到几十 MB，而用量汇总与诊断打包都跑在
 * Electron 主进程的同步路径上，等于用一次内存峰值换一行统计。这里改成 stat + 定位读，
 * 分配量只与 `maxBytes` 有关。
 *
 * 返回内容从任意字节位置开始，**第一行很可能是残缺的**（多字节字符也会被切开），
 * 所以：按行解析时首行会被 JSON.parse 丢弃（`readTailText` 直接把它去掉）；
 * 需要原始字节的调用方（例如打进诊断压缩包）要自己容忍首行的残缺。
 */
function readTailWindow(file: string, maxBytes: number): { buffer: Buffer; truncated: boolean } {
  const stat = fs.statSync(file)
  if (!stat.isFile()) throw new Error(`不是普通文件：${file}`)
  const size = stat.size
  const want = Math.max(0, Math.min(Math.floor(maxBytes), size))
  const start = size - want
  if (want === 0) return { buffer: Buffer.alloc(0), truncated: size > 0 }
  const buffer = Buffer.alloc(want)
  const fd = fs.openSync(file, 'r')
  try {
    let read = 0
    while (read < want) {
      const bytes = fs.readSync(fd, buffer, read, want - read, start + read)
      if (bytes <= 0) break
      read += bytes
    }
    return { buffer: read === want ? buffer : buffer.subarray(0, read), truncated: start > 0 }
  } finally {
    fs.closeSync(fd)
  }
}

/** 尾部字节。若文件比 `maxBytes` 大，首行是残缺的，由调用方决定怎么处理。 */
export function readTailBytes(file: string, maxBytes: number): Buffer {
  return readTailWindow(file, maxBytes).buffer
}

/** 尾部文本。文件被截断时丢掉残缺首行，剩下的每行都是完整写入的行。 */
export function readTailText(file: string, maxBytes: number): string {
  const { buffer, truncated } = readTailWindow(file, maxBytes)
  const text = buffer.toString('utf8')
  if (!truncated) return text
  const newline = text.indexOf('\n')
  return newline < 0 ? '' : text.slice(newline + 1)
}
