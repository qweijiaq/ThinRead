import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * 体裁的中文名只允许有一份来源：`src/lib/genres.ts`（渲染层，走 `t()` 做 i18n）。
 *
 * 主进程的 `electron/ai/genre.ts` 曾经多写了一张 `BOOK_GENRE_LABELS`（全仓库无人引用，
 * 且不走 i18n），与渲染层是同一份业务文案的两处硬编码：新增体裁或改文案时，主进程那份
 * 会静默留在旧文案上，且没有任何编译期信号。主进程只需要「体裁 → 提示词约束」这一半。
 */

const root = process.cwd()
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8')

const mainGenre = read(path.join('electron', 'ai', 'genre.ts'))
const rendererGenres = read(path.join('src', 'lib', 'genres.ts'))

/** 只在体裁名字表里出现、不会被提示词约束文本重复书写的文案。 */
const LABEL_ONLY_TEXTS = ['自动判断', '侦探 / 悬疑', '传记 / 回忆录', '神话 / 奇幻']

test('主进程不再硬编码一份体裁中文名', () => {
  assert.ok(!mainGenre.includes('BOOK_GENRE_LABELS'), 'electron/ai/genre.ts 不应再定义体裁名表')
  for (const label of LABEL_ONLY_TEXTS) {
    assert.ok(!mainGenre.includes(label), `electron/ai/genre.ts 不应再硬编码体裁文案「${label}」`)
  }
})

test('体裁名表的唯一来源仍然包含全部体裁文案', () => {
  for (const label of LABEL_ONLY_TEXTS) {
    assert.ok(rendererGenres.includes(label), `src/lib/genres.ts 的体裁名表缺少「${label}」`)
  }
  assert.ok(rendererGenres.includes('export function bookGenreLabel'), 'src/lib/genres.ts 应继续提供 bookGenreLabel')
})
