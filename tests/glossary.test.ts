import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { GLOSSARY, GLOSSARY_TERMS, glossaryEntry } from '../src/lib/glossary.js'
import { hasTranslation, loadEnglish } from '../src/lib/i18n.js'

/**
 * 术语表完整性：界面上挂的每个问号都必须有话可说。
 * 一条术语只有标题没有解释（或反过来）时，hover 出来的浮层会是一块空框，
 * 比不显示提示更糟，所以这里对中文与英文两个方向都做断言。
 */
test('glossary：每条术语的标题、解释、英文都非空', () => {
  assert.ok(GLOSSARY_TERMS.length >= 6, '首批术语至少六条（读薄/卡片/成书/发表台账/回声/审计）')
  for (const term of GLOSSARY_TERMS) {
    const entry = GLOSSARY[term]!
    assert.ok(term.trim(), '术语键不能为空')
    assert.ok(entry.title.trim(), `术语「${term}」缺标题`)
    assert.ok(entry.desc.trim(), `术语「${term}」缺中文解释`)
    assert.ok(entry.desc.length >= 8, `术语「${term}」的解释太短，不构成一句话`)
    assert.ok(entry.en.title.trim(), `术语「${term}」缺英文标题`)
    assert.ok(entry.en.desc.trim(), `术语「${term}」缺英文解释`)
  }
})

test('glossary：术语与其英文都进了 en.json（切英文后不回落原文）', async () => {
  await loadEnglish()
  // 标题与解释在渲染处都过 t()，任一缺失都会让英文界面里露出中文原文。
  for (const term of GLOSSARY_TERMS) {
    const entry = GLOSSARY[term]!
    assert.ok(hasTranslation(entry.title), `en.json 缺标题翻译：${entry.title}`)
    assert.ok(hasTranslation(entry.desc), `en.json 缺解释翻译：${entry.desc}`)
  }
})

test('glossary：未登记术语返回 null 而不是空对象', () => {
  assert.equal(glossaryEntry('不存在'), null)
  assert.equal(glossaryEntry(''), null)
  assert.equal(glossaryEntry('读薄')?.title, '读薄')
})

test('glossary：App 里挂出的术语都在表内', () => {
  // 挂载点是三处标题旁 + 台账区：任何一个用了表外术语，界面上就只剩一个光秃秃的问号。
  const files = [
    'src/components/NotesPanel.tsx',
    'src/components/BookCompose.tsx',
    'src/components/BookComposeView.tsx',
    'src/components/ContentView.tsx',
  ]
  const used = new Set<string>()
  for (const file of files) {
    const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
    for (const match of source.matchAll(/<GlossaryTip\s+term=(?:"([^"]+)"|'([^']+)')/g)) {
      used.add(match[1] ?? match[2] ?? '')
    }
  }
  assert.ok(used.size >= 3, `预期的三处术语挂载没有全部出现：${[...used].join('、')}`)
  for (const term of used) {
    assert.ok(entryExists(term), `挂载了未登记的术语：${term}`)
  }
})

function entryExists(term: string): boolean {
  return glossaryEntry(term) !== null
}
