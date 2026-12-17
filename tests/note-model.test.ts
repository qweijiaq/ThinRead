import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NOTE_COLOR_META,
  NOTE_KIND_META,
  NOTE_KIND_ORDER,
  deriveNoteTitle,
  noteKindLabel,
  normalizeNoteAuthor,
  normalizeNoteColor,
  normalizeNoteKind,
  parseNoteTags,
} from '../shared/notes.js'
import { NOTE_KINDS } from '../shared/types.js'

test('note kind metadata covers every NoteKind exactly once', () => {
  assert.deepEqual([...NOTE_KINDS].sort(), Object.keys(NOTE_KIND_META).sort())
  assert.deepEqual([...NOTE_KIND_ORDER].sort(), [...NOTE_KINDS].sort())
  assert.equal(new Set(NOTE_KIND_ORDER).size, NOTE_KINDS.length)
  for (const kind of NOTE_KINDS) {
    const meta = NOTE_KIND_META[kind]
    assert.equal(meta.kind, kind)
    assert.equal(meta.label.length > 0, true)
    assert.equal(noteKindLabel(kind), meta.label)
  }
})

test('unknown kinds, authors and colors fall back instead of leaking dirty values', () => {
  assert.equal(normalizeNoteKind('highlight'), 'highlight')
  assert.equal(normalizeNoteKind('quote'), 'point')
  assert.equal(normalizeNoteKind(null), 'point')
  assert.equal(noteKindLabel('mystery'), '知识点')
  assert.equal(normalizeNoteAuthor('user'), 'user')
  assert.equal(normalizeNoteAuthor('robot'), 'ai')
  assert.equal(normalizeNoteColor('green'), 'green')
  assert.equal(normalizeNoteColor('purple'), null)
  assert.equal(NOTE_KIND_META.highlight.defaultColor, 'yellow')
  assert.equal(NOTE_COLOR_META.yellow.hex, 'var(--note-tag-yellow)')
})

test('deriveNoteTitle applies the same title rules for AI and manual notes', () => {
  assert.equal(deriveNoteTitle('summary', '任意正文'), '本章摘要')
  assert.equal(deriveNoteTitle('question', '为什么读这本书？'), '问题 · 为什么读这本书？')
  assert.equal(deriveNoteTitle('question', '   '), '阅读问题')
  assert.equal(deriveNoteTitle('point', '# 标题\n正文'), '标题')
  assert.equal(deriveNoteTitle('thought', ''), '未命名笔记')
  assert.equal(deriveNoteTitle('point', '长'.repeat(120)).length, 60)
  assert.equal(deriveNoteTitle('thought', '长'.repeat(120)).length, 26)
})

test('parseNoteTags tolerates corrupt JSON and non-string entries', () => {
  assert.deepEqual(parseNoteTags('["a","b"]'), { tags: ['a', 'b'], corrupt: false })
  assert.deepEqual(parseNoteTags('not-json'), { tags: [], corrupt: true })
  assert.deepEqual(parseNoteTags('{"a":1}'), { tags: [], corrupt: true })
  assert.deepEqual(parseNoteTags('["a", 1, null]'), { tags: ['a'], corrupt: false })
})
