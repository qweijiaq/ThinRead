import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * B5 任务四：README 数字防漂移。
 *
 * README 的「Known limitations」等处引用了代码里的硬上限。测试直接从源码文本解析
 * 常量值（不 import electron/ai 主逻辑，零副作用），与 README 的数字逐一对照：
 * 任何一侧改动而另一侧没跟上都会红。
 *
 * 原 KNOWN_STALE 清单（排版上限 60k→160k、审计前缀 24k）已在 v0.3.0 文档波修正 README 后移除；
 * 修正后的数字全部转入下方一致性锚定，漂移即红。
 *
 * 改哪边：若你改的是代码常量 → 更新本文件 expected + 通知文档波改 README；
 * 若你改的是 README → 只有与代码一致的改法才被接受，否则这里会红。
 */

// run-tests.mjs 固定以仓库根为 cwd 起测试进程，与其他测试同一口径。
const repoRoot = process.cwd()

function readSource(rel: string): string {
  const file = path.join(repoRoot, rel)
  const text = fs.readFileSync(file, 'utf8')
  return text
}

/** 从源码文本解析 `const NAME = 数字`（下划线分隔），拿不到就报明确的定位错误。 */
function numericConstant(rel: string, name: string): number {
  const match = readSource(rel).match(new RegExp(`const ${name} = ([\\d_]+)`))
  if (!match) {
    throw new Error(
      `README 数字防漂移：在 ${rel} 里找不到常量 ${name}。若常量被改名/删除，请同步更新本测试与 README.md。`,
    )
  }
  return Number(match[1].replace(/_/g, ''))
}

const README = readSource('README.md')

function assertReadmeContains(needle: string): void {
  assert.ok(
    README.includes(needle),
    `README.md 不再包含语句「${needle}」。若是文案改写：请同步更新 tests/docs-constants.test.ts 的锚点；若是数字变更：以 electron 源码常量为准修 README。`,
  )
}

function readmeNumber(needle: string, pattern: RegExp): number {
  assertReadmeContains(needle)
  const match = README.match(pattern)
  assert.ok(match, `README 句子「${needle}」里解析不出数字，锚点或句式需要更新`)
  return Number(match![1])
}

const CODE = {
  formatMax: numericConstant('electron/ai/format.ts', 'MAX_CHAPTER_TEXT_CHARS'),
  formatSegment: numericConstant('electron/ai/format.ts', 'SEGMENT_CHARS'),
  notesMax: numericConstant('electron/ai/note-structure.ts', 'MAX_CHAPTER_CHARS'),
  auditPrefix: numericConstant('electron/ai/note-structure.ts', 'EVIDENCE_SOURCE_CHARS'),
  auditTailWindows: numericConstant('electron/ai/note-cards.ts', 'AUDIT_TAIL_MAX_WINDOWS'),
  composeBatch: numericConstant('electron/ai/book-compose-utils.ts', 'BATCH_CHARS'),
  visionBatch: numericConstant('electron/parsers/pdf-vision.ts', 'VISION_BATCH_SIZE'),
  illustrationCap: numericConstant('electron/image-compress.ts', 'MAX_ILLUSTRATIONS'),
}

// 代码侧的自检：常量本身要保持 README 讨论的量级（改名可以，量级暴跳要有意识）。
test('代码常量现状（改这些值 = 评测口径变更，需同步 README 与本测试）', () => {
  assert.equal(CODE.formatMax, 160_000)
  assert.equal(CODE.formatSegment, 14_000)
  assert.equal(CODE.notesMax, 60_000)
  assert.equal(CODE.auditPrefix, 12_000)
  assert.equal(CODE.auditTailWindows, 6)
  assert.equal(CODE.composeBatch, 12_000)
  assert.equal(CODE.visionBatch, 120)
  assert.equal(CODE.illustrationCap, 120)
})

test('README 与代码一致的数字：逐条锚定', () => {
  const segmentK = readmeNumber(
    'long chapters are processed in ~14k-character segments',
    /processed in ~(\d+)k-character segments/,
  )
  assert.equal(segmentK * 1_000, CODE.formatSegment, `README ~${segmentK}k vs SEGMENT_CHARS=${CODE.formatSegment}`)

  const groupK = readmeNumber(
    'rewritten in ~12k-character groups',
    /rewritten in ~(\d+)k-character groups/,
  )
  assert.equal(groupK * 1_000, CODE.composeBatch, `README ~${groupK}k vs BATCH_CHARS=${CODE.composeBatch}`)

  const batchPages = readmeNumber('pages run in batches of 120', /pages run in batches of (\d+)/)
  assert.equal(batchPages, CODE.visionBatch, `README batches of ${batchPages} vs VISION_BATCH_SIZE=${CODE.visionBatch}`)
})

test('README 与代码一致的数字（v0.3.0 文档波修正后转正）：逐条锚定', () => {
  const formatMaxK = readmeNumber(
    'AI formatting rejects chapters over ~160k characters',
    /rejects chapters over ~(\d+)k characters/,
  )
  assert.equal(
    formatMaxK * 1_000,
    CODE.formatMax,
    `README ~${formatMaxK}k vs MAX_CHAPTER_TEXT_CHARS=${CODE.formatMax}`,
  )

  const evidenceK = readmeNumber(
    'each pass reads a 12k-character evidence window',
    /each pass reads a (\d+)k-character evidence window/,
  )
  assert.equal(
    evidenceK * 1_000,
    CODE.auditPrefix,
    `README ${evidenceK}k evidence window vs EVIDENCE_SOURCE_CHARS=${CODE.auditPrefix}`,
  )

  const tailWindows = readmeNumber(
    'with up to 6 capped tail windows after it',
    /with up to (\d+) capped tail windows/,
  )
  assert.equal(
    tailWindows,
    CODE.auditTailWindows,
    `README ${tailWindows} tail windows vs AUDIT_TAIL_MAX_WINDOWS=${CODE.auditTailWindows}`,
  )

  const illustrationCap = readmeNumber(
    'listed up to 120 per book',
    /listed up to (\d+) per book/,
  )
  assert.equal(
    illustrationCap,
    CODE.illustrationCap,
    `README ${illustrationCap} illustrations vs MAX_ILLUSTRATIONS=${CODE.illustrationCap}`,
  )

  // 「纯文字分享页」限制已随 v0.3 插图功能删除；防止它被原样加回而代码早已支持插图。
  assert.ok(
    !README.includes('The HTML share page is text-only'),
    'README 又出现了「HTML share page is text-only」——v0.3 起分享页支持插图，该限制不再成立。',
  )
})

test('Deep 模式 24k 源前缀：数字与单位均与代码一致（文档波已把 token 改为 character）', () => {
  assert.ok(
    readSource('electron/ai/notes.ts').includes('cacheContext ? 24_000 : EVIDENCE_SOURCE_CHARS'),
    'notes.ts 的 deep 档缓存前缀表达式已变：请同步 README.md「Performance and cost」与本测试。',
  )
  const prefixK = readmeNumber(
    'Deep mode reuses a 24k-character source prefix',
    /Deep mode reuses a (\d+)k-character source prefix/,
  )
  assert.equal(prefixK * 1_000, 24_000, `README ${prefixK}k vs deep 前缀 24_000 字符`)
})
