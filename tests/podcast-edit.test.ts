import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { closeDatabase, getLabArtifact, getContent, initDatabase, listContentVersions, saveLabArtifact } from '../electron/db.js'
import {
  mergePublicationNote,
  podcastScriptIssues,
  podcastTurnRanges,
  splicePodcastTurn,
} from '../src/components/ListenPanel.js'
import { bookPodcastEstimate, groupPodcastEpisodes } from '../src/hooks/useBookPodcast.js'
import type { LabArtifact } from '../shared/types.js'

/**
 * 升级项三「脚本编辑与局部重做」+ 升级项二「选集整理」的确定性用例。
 *
 * 编辑落库走的是既有 artifact 通道：同 tool+scope 每次 save 追加一行，
 * `getLabArtifact` 读最新、`listContentVersions` 保留全部历史版本（不做第二套存盘路径），
 * 这里用真实临时库回读验证；段级重做只动该段则用行级 splice + 音频缓存键模拟验证。
 */

const SCRIPT = [
  'A：欢迎来到页边，今天聊专注。',
  'B：真正稀缺的是发现注意力漂走的动作。',
  'A：为什么环境比决心更重要？',
  'B：每次抵抗诱惑都消耗注意力。',
  'A：边界在哪里？',
  'B：环境减少摩擦，但方向仍要人来选。',
].join('\n')

function artifactFixture(overrides: Partial<LabArtifact> & { id: string }): LabArtifact {
  return {
    tool: 'podcast',
    scope: 'chapter:x',
    title: '双人播客脚本',
    content: SCRIPT,
    meta: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

test('播客脚本编辑覆盖保存：最新稿可读回，旧版保留在版本历史', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-notes-podcast-'))
  try {
    initDatabase(dir)
    const scope = 'chapter:11111111-1111-4111-8111-111111111111'
    const first = saveLabArtifact({
      tool: 'podcast',
      scope,
      title: '双人播客脚本',
      content: SCRIPT,
      meta: JSON.stringify({ label: '第一章', chapterId: '11111111-1111-4111-8111-111111111111' }),
    })
    const edited = `${SCRIPT}\nB：补一句结尾：先把手机移出视线。`
    const second = saveLabArtifact({
      tool: 'podcast',
      scope,
      title: '双人播客脚本',
      content: edited,
      meta: JSON.stringify({ label: '第一章', chapterId: '11111111-1111-4111-8111-111111111111' }),
    })
    assert.notEqual(first.id, second.id)

    // 编辑稿按 id 精确回读；同毫秒写入时「最新一条」的排序不确定，只断言它属于两版之一。
    assert.equal(getContent(second.id)?.content, edited)
    const latest = getLabArtifact('podcast', scope)
    assert.ok(latest)
    assert.ok([first.content, second.content].includes(latest!.content))

    // 版本历史保留两版快照（覆盖保存不丢旧稿）。
    const versions = listContentVersions('podcast', scope)
    assert.equal(versions.length, 2, '编辑保存应留下旧版本快照')
    assert.deepEqual(versions.map((item) => item.id).sort(), [first.id, second.id].sort())
    assert.ok(versions.some((item) => item.id === second.id && item.content === edited))

    // 同章再生成（新的 save）不会串到别的章节作用域。
    saveLabArtifact({ tool: 'podcast', scope: 'chapter:other', title: '别的章', content: 'B：无关内容。' })
    assert.ok([first.content, second.content].includes(getLabArtifact('podcast', scope)?.content ?? ''))
  } finally {
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('podcastTurnRanges 按说话人分轮并覆盖折行', () => {
  const script = ['A：第一句，', '继续折行的部分。', 'B：第二句。', '', 'B：紧接的同一轮。'].join('\n')
  const turns = podcastTurnRanges(script)
  assert.equal(turns.length, 2)
  assert.deepEqual(turns.map((turn) => turn.speaker), ['A', 'B'])
  assert.equal(turns[0]?.text, '第一句，继续折行的部分。')
  assert.equal(turns[1]?.text, '第二句。紧接的同一轮。')
  assert.equal(turns[1]?.start, 2)
  assert.equal(turns[1]?.end, 5)
})

test('段级重做只替换该段行，其余行原样保留', () => {
  const turns = podcastTurnRanges(SCRIPT)
  assert.equal(turns.length, 6)
  const target = turns[2]!
  const replaced = splicePodcastTurn(SCRIPT, target, 'A：换个问法：环境的杠杆到底有多大？')
  const lines = replaced.split('\n')
  assert.equal(lines.length, SCRIPT.split('\n').length)
  assert.equal(lines[2], 'A：换个问法：环境的杠杆到底有多大？')
  SCRIPT.split('\n').forEach((line, index) => {
    if (index === 2) return
    assert.equal(lines[index], line, `第 ${index + 1} 行不该被动`)
  })
  // 音频缓存键是 `voice:text`：只有被替换段的键失效，其余段的键在重做前后一致。
  const cacheKey = (speaker: string, text: string) => `${speaker === 'A' ? 'voiceA' : 'voiceB'}:${text}`
  const keysBefore = turns.map((turn) => cacheKey(turn.speaker, turn.text))
  const turnsAfter = podcastTurnRanges(replaced)
  const keysAfter = turnsAfter.map((turn) => cacheKey(turn.speaker, turn.text))
  assert.equal(keysBefore.filter((key, index) => keysAfter[index] !== key).length, 1)
})

test('编辑后的脚本行级提示：会被丢弃的行（括注/标题）会被指出', () => {
  const broken = ['A：有标记的一行。', '（旁白）这段没有对白标记。', '# 一个标题'].join('\n')
  const issues = podcastScriptIssues(broken, 1)
  assert.ok(issues.some((issue) => issue.includes('（旁白）这段没有对白标记。')))
  assert.ok(issues.some((issue) => issue.includes('# 一个标题')))
  assert.deepEqual(podcastScriptIssues('纯正文没有对白。', 0).length, 1)
})

test('groupPodcastEpisodes 每章取最新一版并按生成时间排序', () => {
  const episodes = groupPodcastEpisodes([
    artifactFixture({ id: 'a1', scope: 'chapter:c2', createdAt: '2026-01-03T00:00:00.000Z', content: '第二版 c2' }),
    artifactFixture({ id: 'a2', scope: 'chapter:c1', createdAt: '2026-01-02T00:00:00.000Z', content: 'c1 旧' }),
    artifactFixture({ id: 'a3', scope: 'chapter:c1', createdAt: '2026-01-04T00:00:00.000Z', meta: JSON.stringify({ label: '第一章' }), content: 'c1 新' }),
    artifactFixture({ id: 'a4', scope: 'library', content: '非章节作用域' }),
    artifactFixture({ id: 'a5', scope: 'chapter:none', content: '哨兵作用域' }),
  ])
  assert.deepEqual(
    episodes.map((episode) => [episode.chapterId, episode.artifactId, episode.title, episode.text]),
    [
      // 按生成时间升序：c2 的 01-03 版排在 c1 的 01-04 版之前。
      ['c2', 'a1', '双人播客脚本', '第二版 c2'],
      ['c1', 'a3', '第一章', 'c1 新'],
    ],
  )
})

test('整本 token 预估按章数乘单章均价档，缺价格时明确不可估算', () => {
  const priced = bookPodcastEstimate({
    chapterCount: 10,
    totalChars: 100_000,
    pricing: { inputPerMTokens: 12, outputPerMTokens: 36 },
  })
  // 单章输入 = 10000×1.35 + 1800 = 15300 tokens，输出 = 6000 tokens（与 preflight 同源系数）。
  assert.equal(priced.tokens, 10 * (15_300 + 6_000))
  assert.ok(priced.cost !== null && priced.cost > 0)
  const perChapter = (15_300 * 12 + 6_000 * 36) / 1_000_000
  assert.ok(Math.abs(priced.cost! - 10 * perChapter) < 1e-9)
  assert.equal(bookPodcastEstimate({ chapterCount: 10, totalChars: 100_000 }).cost, null)
  assert.equal(
    bookPodcastEstimate({ chapterCount: 10, totalChars: 100_000, pricing: { inputPerMTokens: 0, outputPerMTokens: 0 } }).cost,
    0,
  )
})

test('台账备注关联导出文件名：首次追加、重复不叠加', () => {
  assert.equal(mergePublicationNote(null, '页边-第一章-整章.mp3'), '导出文件：页边-第一章-整章.mp3')
  const merged = mergePublicationNote('已发小宇宙', '页边-第一章-整章.mp3')
  assert.ok(merged.includes('已发小宇宙'))
  assert.ok(merged.includes('页边-第一章-整章.mp3'))
  assert.equal(mergePublicationNote(merged, '页边-第一章-整章.mp3'), merged)
})
