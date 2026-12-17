import type { GeneratePartial, NoteDivergence, NoteReport } from '../../shared/types.js'
import { MAX_DIVERGENCES, buildCondensedDoc, buildNotes, buildSections, cardRange, validatedNotes, type AuditMissing, type Card, type GenerateArgs, type GenerateResult, type Omitted, type RelatedContext } from './notes.js'
import { countChars, extractKeywords } from './note-text.js'

const MAX_OMITTED = 30

// ─── 演示模式 ─────────────────────────────────────────────────────────────

/**
 * 示例书的手写演示结果。
 *
 * 通用演示模式只能按句子截断，看起来像“摘要”；示例书是用户看到的第一份结果，
 * 这里给出一份真正的改写稿和可核对的卡片，避免第一印象被截断稿误导。
 */
export function demoSample(args: GenerateArgs): { main: string; cards: Card[] } | null {
  const text = args.chapterText
  const first = text.includes('觉察—复位')
  const second = text.includes('把手机放到另一个房间')
  if (!first && !second) return null

  if (!second) {
    return {
      main: [
        '## 注意力不是锁死，而是复位',
        '',
        '专注不是一种持续紧绷的状态，而是一连串「发现走神—把注意力带回来」的动作。',
        '',
        '真正稀缺的不是意志力，而是觉察的速度。越早发现自己飘走，复位消耗的注意力越少；等到刷了二十分钟手机才反应过来，复位就要动用更多情绪。',
        '',
        '所以，可以训练的不是「永不走神」，而是更快地发现自己正在走神。',
      ].join('\n'),
      cards: [
        {
          point: '专注是一连串复位，而不是持续锁死。',
          role: '重新定义专注，支撑后文的觉察训练。',
          evidence: '但真实的专注更像一次次的复位。',
          evidenceVerified: true,
          section: '注意力不是锁死，而是复位',
          concepts: ['专注', '复位'],
          importance: 5,
          divergences: [],
        },
        {
          point: '意志力用于复位，而不是对抗分心。',
          role: '把意志力从「硬扛」转向「回来」。',
          evidence: '意志力不是用来对抗分心的，而是用来完成复位的。',
          evidenceVerified: true,
          section: '注意力不是锁死，而是复位',
          concepts: ['意志力', '分心'],
          importance: 4,
          divergences: [],
        },
        {
          point: '真正可训练的是觉察速度。',
          role: '给出可以练习的具体目标。',
          evidence: '真正可以训练的是觉察的速度。',
          evidenceVerified: true,
          section: '注意力不是锁死，而是复位',
          concepts: ['觉察', '训练'],
          importance: 4,
          divergences: [],
        },
      ],
    }
  }

  return {
    main: [
      '## 环境比决心可靠',
      '',
      '如果觉察本身要消耗注意力，最划算的做法就是减少需要觉察的机会。',
      '',
      '把手机放到另一个房间，比在桌边反复说「不要看」更可靠；提前打开第二天要用的资料，比早上再找更可靠。环境设计把一次决定变成默认设置，不必每天重新抵抗。',
      '',
      '但环境只能减少摩擦，不能替你决定方向。',
    ].join('\n'),
    cards: [
      {
        point: '减少需要觉察的机会，比反复下决心更划算。',
        role: '把「抵抗诱惑」换成「提前设计」。',
        evidence: '把手机放到另一个房间，比在桌边反复对自己说「不要看」更可靠；',
        evidenceVerified: true,
        section: '环境比决心可靠',
        concepts: ['环境设计', '诱惑'],
        importance: 5,
        divergences: [],
      },
      {
        point: '环境设计把意志用在一次决定上，而不是每次抵抗。',
        role: '解释环境设计为什么更省注意力。',
        evidence: '这不是否认意志的作用，而是把意志用在设计环境上，而不是用在每一次抵抗诱惑上。',
        evidenceVerified: true,
        section: '环境比决心可靠',
        concepts: ['意志', '环境设计'],
        importance: 4,
        divergences: [],
      },
      {
        point: '环境只能减少摩擦，不能替你决定方向。',
        role: '给环境设计划出边界。',
        evidence: '环境设计也有边界。',
        evidenceVerified: true,
        section: '环境比决心可靠',
        concepts: ['边界', '方向'],
        importance: 3,
        divergences: [],
      },
    ],
  }
}

/** 生成演示模式的分阶段阅读笔记。 */
export async function demoGeneration(
  args: GenerateArgs,
  onPartial: (partial: GeneratePartial) => void,
  signal: AbortSignal,
): Promise<GenerateResult> {
  const startedAt = Date.now()
  const sample = demoSample(args)
  if (sample) {
    const condensed = buildCondensedDoc(sample.main, '')
    const cards = sample.cards
    onPartial({ progress: { phase: 'condense', done: 1, total: 1, cards: 0 } })
    onPartial({ progress: { phase: 'cards', done: 1, total: 1, cards: cards.length } })
    await new Promise((resolve) => setTimeout(resolve, 80))
    if (signal.aborted) throw new Error('生成已取消')
    const notes = buildNotes(condensed, cards)
    const originalChars = countChars(args.chapterText)
    const condensedChars = countChars(sample.main)
    const report: NoteReport = {
      originalChars,
      condensedChars,
      ratio: condensedChars > 0 ? originalChars / condensedChars : 0,
      sections: 1,
      cards: cards.length,
      divergences: 0,
      fidelityMissing: 0,
      omitted: 0,
      omittedItems: [],
      durationMs: Date.now() - startedAt,
      model: 'demo',
      createdAt: new Date().toISOString(),
    }
    return { notes: validatedNotes(notes), report }
  }
  const sections = buildSections(args.chapterHtml, args.chapterText)
  const compressedBlocks: string[] = []
  const omitted: Omitted[] = []

  for (const section of sections) {
    const sentences = section.text.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean)
    const keep = Math.max(1, Math.ceil(sentences.length / 2))
    compressedBlocks.push(`## ${section.title || args.chapterTitle}\n\n${sentences.slice(0, keep).join('')}`)
    if (sentences.length > keep) {
      omitted.push({
        text: sentences.slice(keep).join('').slice(0, 80),
        reason: '演示模式：重复或次要材料',
      })
    }
  }

  const main = compressedBlocks.join('\n\n')
  const audit: AuditMissing[] = []
  const condensed = buildCondensedDoc(main, '')
  const range = cardRange(countChars(main))

  const cards: Card[] = sections.slice(0, Math.min(range.max, 4)).map((section) => {
    const first = (section.text.split(/(?<=[。！？!?])/)[0] ?? section.text).trim()
    return {
      point: first.slice(0, 100),
      role: '演示模式：支撑本章的核心判断',
      evidence: first.slice(0, 160),
      evidenceVerified: true,
      section: section.title,
      concepts: extractKeywords(args.chapterText).slice(0, 3),
      importance: 3,
      divergences: [],
    }
  })
  if (cards[0]) cards[0].divergences = demoDivergences(cards[0].point, [])
  if (cards[1]) cards[1].divergences = demoDivergences(cards[1].point, [])

  onPartial({ progress: { phase: 'condense', done: sections.length, total: sections.length, cards: 0 } })
  onPartial({ progress: { phase: 'cards', done: 1, total: 1, cards: cards.length } })
  await new Promise((resolve) => setTimeout(resolve, 80))
  if (signal.aborted) throw new Error('生成已取消')

  const notes = buildNotes(condensed, cards)
  const originalChars = countChars(args.chapterText)
  const condensedChars = countChars(main)
  const report: NoteReport = {
    originalChars,
    condensedChars,
    ratio: condensedChars > 0 ? originalChars / condensedChars : 0,
    sections: sections.length,
    cards: cards.length,
    divergences: cards.reduce((sum, card) => sum + card.divergences.length, 0),
    fidelityMissing: audit.length,
    omitted: omitted.length,
    omittedItems: omitted.slice(0, MAX_OMITTED),
    durationMs: Date.now() - startedAt,
    model: 'demo',
    createdAt: new Date().toISOString(),
  }
  return { notes: validatedNotes(notes), report }
}

/** 生成演示模式的笔记分歧建议。 */
export function demoDivergences(point: string, related: RelatedContext[]): NoteDivergence[] {
  const divergences: NoteDivergence[] = [
    {
      type: 'boundary',
      text: `演示边界：这条结论在什么条件下会失效？正式模型会结合卡片「${point.slice(0, 24)}…」给出具体条件。`,
    },
    {
      type: 'transfer',
      text: '演示触类：把它放进一次具体的阅读或工作场景，观察自己会不会做出不同选择。',
    },
  ]
  if (related[0]) {
    divergences.push({
      type: 'crossbook',
      text: `演示跨书：和《${related[0].bookTitle}》里的「${related[0].title}」构成呼应。`,
    })
  }
  return divergences.slice(0, MAX_DIVERGENCES)
}
