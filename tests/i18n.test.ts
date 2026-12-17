import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { countUnit, getLocale, hasTranslation, loadEnglish, setLocale } from '../src/lib/i18n.js'
import { messageOf } from '../src/lib/errors.js'

function walk(dir: string, files: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, files)
    else if (/\.tsx?$/.test(entry.name) && !full.endsWith(`${path.sep}lib${path.sep}i18n.ts`)) files.push(full)
  }
  return files
}

test('every literal passed to t() has an English translation', async () => {
  await loadEnglish()
  const missing = new Set<string>()
  for (const file of walk(path.join(process.cwd(), 'src'))) {
    const source = fs.readFileSync(file, 'utf8')
    for (const match of source.matchAll(/\bt\(\s*(['"])((?:\\.|(?!\1)[^\\])*?)\1/g)) {
      const key = match[2]!
      if (!key || !hasTranslation(key)) missing.add(`${key} (${path.relative(process.cwd(), file)})`)
    }
  }
  assert.deepEqual([...missing].sort(), [], `缺少英文翻译：\n${[...missing].sort().join('\n')}`)
})

test('countUnit uses singular forms in English and a single form in Chinese', async () => {
  const previous = getLocale()
  try {
    setLocale('en')
    await loadEnglish()
    assert.equal(countUnit(1, 'books', 'book'), 'book')
    assert.equal(countUnit(2, 'books', 'book'), 'books')
    setLocale('zh')
    assert.equal(countUnit(1, '本书', 'book'), '本书')
  } finally {
    setLocale(previous)
  }
})

test('messageOf translates known main-process errors in English', async () => {
  const previous = getLocale()
  try {
    setLocale('en')
    await loadEnglish()
    assert.equal(messageOf(new Error('找不到这本书。')), 'Book not found.')
    assert.equal(
      messageOf(new Error("Error invoking remote method 'notes:generate': Error: 生成已取消")),
      'Generation cancelled',
    )
    setLocale('zh')
    assert.equal(messageOf(new Error('找不到这本书。')), '找不到这本书。')
  } finally {
    setLocale(previous)
  }
})
