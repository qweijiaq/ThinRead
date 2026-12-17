/**
 * 严格 base64 解码：`Buffer.from(str, 'base64')` 对非法字符只会截断、不会抛错，
 * 所以必须显式校验字符集，否则损坏的 base64 会被当成合法图片送去解码。
 */
export function decodeBase64(input: string): Buffer | null {
  const compact = input.replace(/\s+/g, '')
  if (!compact || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null
  if (compact.length % 4 === 1) return null
  const bytes = Buffer.from(compact, 'base64')
  return bytes.length > 0 ? bytes : null
}
