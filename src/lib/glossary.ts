/**
 * 术语表：新手最容易被这三五个词卡住，界面上每个术语旁边挂一个虚线小问号。
 *
 * 只存中文原文，渲染处 `t()`（模块级调 `t()` 会把当前语言固化，切语言不重算）。
 * 每条都是**一句话**的新手语言，不写功能描述——用户看术语是想知道「这东西跟我有什么关系」。
 */

export interface GlossaryEntry {
  /** 术语标题（中文原文 key）。 */
  title: string
  /** 一句话解释（中文原文 key）。 */
  desc: string
  /** 英文标题与解释，双语随 en.json 走同一套 key。 */
  en: { title: string; desc: string }
}

/**
 * 键是术语本身（中文原文），调用处 `<GlossaryTip term="读薄" />` 直接取。
 * `Record<string, ...>` 而不是联合类型：术语会随文案微调而增删，调用方已经用字面量兜底。
 */
export const GLOSSARY: Record<string, GlossaryEntry> = {
  读薄: {
    title: '读薄',
    desc: '把一章压成一篇能直接读的稿子：删掉铺垫，留下观点和原文引用。',
    en: {
      title: 'Condense',
      desc: 'Squeeze a chapter into one readable draft: drop filler, keep the claims and quotes.',
    },
  },
  卡片: {
    title: '卡片',
    desc: '从读薄稿里挑出来的一条条知识点，可以单独改、单独分享。',
    en: {
      title: 'Cards',
      desc: 'Individual points pulled from the condensed draft — edit or share each one on its own.',
    },
  },
  成书: {
    title: '成书',
    desc: '把所有章节的读薄稿合起来，写成一篇完整的长文。',
    en: {
      title: 'Compose',
      desc: 'Stitch every chapter’s condensed draft into one finished long-form article.',
    },
  },
  发表台账: {
    title: '发表台账',
    desc: '记录这份内容发到了哪个平台、什么时候发的，统计页按平台汇总。',
    en: {
      title: 'Publication log',
      desc: 'Keeps where and when each piece went out; the stats page totals them by platform.',
    },
  },
  回声: {
    title: '回声',
    desc: '你在别的章节里说过的类似想法，读到这里时一并提出来。',
    en: {
      title: 'Echoes',
      desc: 'Similar thoughts you noted in other chapters, surfaced while you read this one.',
    },
  },
  审计: {
    title: '审计',
    desc: '生成后自动核对一遍：哪些原文没被采纳、哪些断言找不到依据。',
    en: {
      title: 'Audit',
      desc: 'A post-generation check: what was left out, and which claims lost their evidence.',
    },
  },
}

/** 取词条；未登记时返回 `null`，调用方不渲染图标（宁可不提示，也不弹一个空解释）。 */
export function glossaryEntry(term: string): GlossaryEntry | null {
  if (!term) return null
  return GLOSSARY[term] ?? null
}

/** 已登记的全部术语，测试与 Storybook 用。 */
export const GLOSSARY_TERMS: string[] = Object.keys(GLOSSARY)
