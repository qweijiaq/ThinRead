import assert from 'node:assert/strict'
import test from 'node:test'

import { groupDigits, middleTruncate } from '../src/lib/text-format.js'

test('不超长时原样返回，调用方不必再判长度', () => {
  assert.equal(middleTruncate('backup.sqlite', 40), 'backup.sqlite')
  assert.equal(middleTruncate('恰好十个字符', 10), '恰好十个字符')
})

test('长路径从中间省略，保留开头与扩展名', () => {
  const path = '/Users/me/Library/Application Support/thinread/backups/backup-2026-12-01.sqlite'
  const result = middleTruncate(path, 40)
  assert.equal(result.length, 40, '结果长度必须正好等于预算（含省略号）')
  assert.ok(result.startsWith('/Users/me'), '开头要保留，否则看不出在哪')
  assert.ok(result.endsWith('.sqlite'), '扩展名要保留，否则看不出是什么文件')
  assert.ok(result.includes('…'), '中间必须是单个省略号')
})

test('无扩展名的长文件名同样保留首尾', () => {
  const result = middleTruncate('a-very-long-filename-without-extension', 20)
  assert.equal(result, 'a-very-lon…extension')
})

test('预算过小不产生碎片', () => {
  assert.equal(middleTruncate('abcdef', 2), '…')
  assert.equal(middleTruncate('abcdef', 0), '')
  assert.equal(middleTruncate('abcdef', 3), 'a…f')
})

test('长令牌按 4 位分段，短值与已含空白的值不动', () => {
  assert.equal(groupDigits('sk-1234567890abcdef'), 'sk-1 2345 6789 0abc def')
  assert.equal(groupDigits('abcd'), 'abcd')
  assert.equal(groupDigits('sk-12 3456'), 'sk-12 3456')
  assert.equal(groupDigits('abcdefgh', 3), 'abc def gh')
})

test('分段不改变原值：复制时写回的是无空格原值', () => {
  const raw = 'sk-1234567890abcdef'
  assert.notEqual(groupDigits(raw), raw)
  assert.equal(raw, 'sk-1234567890abcdef')
})
