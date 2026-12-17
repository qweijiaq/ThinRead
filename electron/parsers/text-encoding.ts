/**
 * 文本字节解码的单一入口：本地文件导入与网页抓取共用，避免两边各写一套猜编码的逻辑。
 */

/** GB18030 / UTF-8 都解不出来时，替换字符占比超过这个值就认为编码不可识别。 */
const MAX_REPLACEMENT_RATIO = 0.02

/** 判断前缀字节。 */
function hasPrefixBytes(buffer: Uint8Array, bytes: number[]): boolean {
  return buffer.length >= bytes.length && bytes.every((byte, index) => buffer[index] === byte)
}

/**
 * 无 BOM 的 UTF-16 判断：纯英文/数字的 UTF-16 文本一半字节是 0x00，
 * 且（LE 时）集中在奇数位。NUL 密度低于 20% 一律不当 UTF-16。
 */
function guessUtf16Endianness(buffer: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4_096))
  if (sample.length < 4) return null
  let evenZeros = 0
  let oddZeros = 0
  for (let index = 0; index < sample.length; index += 1) {
    if (sample[index] !== 0) continue
    if (index % 2 === 0) evenZeros += 1
    else oddZeros += 1
  }
  if (evenZeros + oddZeros < sample.length * 0.2) return null
  return oddZeros > evenZeros ? 'utf-16le' : 'utf-16be'
}

/** 计算文本中替换字符的占比。 */
function replacementRatio(text: string): number {
  if (!text) return 0
  let count = 0
  for (const char of text) if (char === '\ufffd') count += 1
  return count / text.length
}

/**
 * 文本类文件（`.txt`/`.md`/`.html`、Kindle 的 My Clippings.txt 等）不能一律按 UTF-8 解码：
 * 中文 TXT 常见 GBK/GB18030，Windows Kindle 导出常见 UTF-16LE，两者按 UTF-8 解会得到乱码或
 * 一堆 `\u0000` 并静默入库（用户看到一本读不了的书，原编码信息也已丢失）。
 * 顺序：BOM → UTF-16 零字节启发 → 严格 UTF-8 → GB18030；仍不像文本则抛出可读错误，
 * 而不是把乱码写进 `source.txt` 与 SQLite。
 */
export function decodeText(buffer: Uint8Array): string {
  if (buffer.length === 0) return ''
  if (hasPrefixBytes(buffer, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(buffer.subarray(2))
  if (hasPrefixBytes(buffer, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(buffer.subarray(2))
  if (hasPrefixBytes(buffer, [0xef, 0xbb, 0xbf])) return new TextDecoder('utf-8').decode(buffer.subarray(3))
  const utf16 = guessUtf16Endianness(buffer)
  if (utf16) return new TextDecoder(utf16).decode(buffer)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    // 严格 UTF-8 解不出来：中文文本里最常见的是 GBK/GB18030。
  }
  const gb = new TextDecoder('gb18030').decode(buffer)
  if (replacementRatio(gb) > MAX_REPLACEMENT_RATIO) {
    throw new Error('这个文件的文字编码无法识别（已尝试 UTF-8 与 GB18030），请另存为 UTF-8 后再导入。')
  }
  return gb
}

/**
 * 按声明过的 charset 解码网页字节；charset 缺失/不支持/解出来是乱码时回退到 {@link decodeText}。
 * Node 自带 full-icu，`gbk`/`gb2312`/`big5` 都能交给 `TextDecoder`（标签按 WHATWG 归一）。
 */
export function decodeWithCharset(buffer: Uint8Array, charset: string): string {
  const label = charset.trim().toLowerCase()
  if (!label || label === 'utf-8' || label === 'utf8') return decodeText(buffer)
  try {
    const text = new TextDecoder(label, { fatal: true }).decode(buffer)
    // 声明了编码但仍然解出大量替换字符，说明声明不可信（站点常见 gbk 页面误标 utf-8 的反面）。
    if (replacementRatio(text) <= MAX_REPLACEMENT_RATIO) return text
  } catch {
    // 不认识的 charset 标签或字节与声明不符：走统一的猜测逻辑。
  }
  return decodeText(buffer)
}
