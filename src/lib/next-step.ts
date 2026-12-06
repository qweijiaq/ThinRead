/**
 * 「下一步」建议的纯逻辑：把「这本书走到哪一步了」折算成最多 3 条建议动作。
 *
 * 为什么要独立成纯函数：判断分支（章节 / 读薄稿 / 卡片 / 成书 / 发表台账）会同时被
 * NotesPanel、BookCompose、Library 三个挂载点用到，写在组件里就会长出三份互相漂移的
 * 条件链——某一处新增了阶段，另外两处继续给出过时的建议。这里只做数据 → 建议，
 * 不碰 DOM、不碰 localStorage，可以直接在 node:test 里跑边界。
 *
 * 文案一律存中文原文 key，渲染处再 `t()`（模块级调 `t()` 会把当前语言固化）。
 */

/** 这本书处在哪个阶段。阶段同时决定「关闭后不再出现」的 localStorage key。 */
export type NextStepStage = 'chapters' | 'condense' | 'cards' | 'compose' | 'publish' | 'done'

/**
 * 建议动作。宿主视图用它路由到**已有**的回调（切换章节、触发生成、跳到成书页…），
 * 不新造导航：组件本身不认识路由，只认这几个语义。
 */
export type NextStepAction =
  | 'open-reader'
  | 'condense'
  | 'open-cards'
  | 'compose'
  | 'publish'
  | 'open-lab'
  | 'open-library'

export interface NextStep {
  id: string
  /** i18n key（中文原文）。 */
  label: string
  /** 一行补充说明，同样是 i18n key。 */
  hint: string
  action: NextStepAction
}

export interface NextStepInput {
  /** 这本书的可见章节数。0 表示还没有可读内容（解析中 / 全是目录页）。 */
  chapterCount: number
  /** 已有读薄稿。 */
  hasCondensed?: boolean
  /** 已有卡片（`noteCount > 0` 即可）。 */
  hasCards?: boolean
  /** 已有整本成稿。 */
  hasCompose?: boolean
  /** 已有发表台账记录。 */
  hasPublication?: boolean
  /**
   * 这本书已经读完（书架状态为「读完」）。书架入口只有这个信号——
   * 它拿不到成稿与台账，所以读完的书直接把「成书」提到最前。
   */
  finished?: boolean
}

/**
 * 阶段判定表（顺序即优先级，先命中先返回）：
 *
 * | 条件 | 阶段 | 主行动 |
 * | --- | --- | --- |
 * | `chapterCount <= 0` | `chapters` | 回书架换一本（`open-library`） |
 * | `finished && !hasCompose` | `compose` | 整本成书 |
 * | `!hasCondensed` | `condense` | 读薄这一章 |
 * | `!hasCards` | `cards` | 看卡片 |
 * | `!hasCompose` | `compose` | 整本成书 |
 * | `!hasPublication` | `publish` | 记一笔发表 |
 * | 其余 | `done` | 无建议（横条不渲染） |
 */
export function nextStepStage(input: NextStepInput): NextStepStage {
  if (!(input.chapterCount > 0)) return 'chapters'
  if (input.finished === true && input.hasCompose !== true) return 'compose'
  if (input.hasCondensed !== true) return 'condense'
  if (input.hasCards !== true) return 'cards'
  if (input.hasCompose !== true) return 'compose'
  if (input.hasPublication !== true) return 'publish'
  return 'done'
}

/** 每个阶段的建议：第一条是主行动，最多再给两条次要（横条只放得下三条）。 */
const STEPS: Record<NextStepStage, NextStep[]> = {
  chapters: [
    {
      id: 'swap-book',
      label: '换一本能读的书',
      hint: '这本还没有可读章节，回书架换一本，或重新导入一次。',
      action: 'open-library',
    },
  ],
  condense: [
    {
      id: 'condense',
      label: '读薄这一章',
      hint: 'AI 把正文压成带原文引用的稿子，再提炼成卡片；你只改要改的地方。',
      action: 'condense',
    },
    {
      id: 'read-first',
      label: '先自己读一遍',
      hint: '边读边划线，之后生成的卡片会带上你的高亮。',
      action: 'open-reader',
    },
  ],
  cards: [
    {
      id: 'open-cards',
      label: '看看提炼出的卡片',
      hint: '每张卡片都能改措辞、补证据，改完再往下走。',
      action: 'open-cards',
    },
    {
      id: 'read-first',
      label: '回到原文对照',
      hint: '拿不准的地方翻回原文，卡片里引用了原句。',
      action: 'open-reader',
    },
  ],
  compose: [
    {
      id: 'compose',
      label: '把这本书写成文章',
      hint: '把各章读薄稿合成一篇完整成稿，统一语气、补过渡。',
      action: 'compose',
    },
    {
      id: 'open-cards',
      label: '先挑几张好卡片',
      hint: '成稿会引用卡片里的观点与原文依据。',
      action: 'open-cards',
    },
    {
      id: 'read-again',
      label: '回到原文再看一眼',
      hint: '成稿会引用原文，先确认那几句确实是书里说的。',
      action: 'open-reader',
    },
  ],
  publish: [
    {
      id: 'publish',
      label: '记一笔发表',
      hint: '发到哪个平台就记哪一笔，统计页会按平台汇总。',
      action: 'publish',
    },
    {
      id: 'recompose',
      label: '再磨一版成稿',
      hint: '换一种长度或语气重写，对比之后再发。',
      action: 'compose',
    },
  ],
  done: [],
}

/** 建议列表：最多 3 条，主行动在最前；`done` 阶段返回空数组（横条不渲染）。 */
export function computeNextSteps(input: NextStepInput): NextStep[] {
  return STEPS[nextStepStage(input)].slice(0, 3)
}

/**
 * 「关闭后同书同阶段不再出现」的存储键；`bookId` 为空时返回空串（= 不落盘）。
 *
 * 带阶段而不是只带 bookId：同一本书读完一章后阶段会变（`condense` → `cards`），
 * 如果只按书关闭，用户关掉第一次提示就再也看不到后续阶段该做的事。
 * 空 bookId 也不退化成 `:none:` 这类共用键：那会让所有「拿不到 bookId」的宿主
 * 共享一条关闭记录，关掉侧栏一次就把书架上的横条一起关掉。空键交给
 * `isNextStepDismissed` / `dismissNextStep` 的早退分支，只收本次、不落盘。
 */
export function nextStepDismissKey(input: { bookId: string; stage: NextStepStage }): string {
  if (!input.bookId) return ''
  return `reading-notes:next-step-dismissed:${input.bookId}:${input.stage}`
}

/** 读取「已关闭」标记。localStorage 不可用（隐私模式 / node 环境）时按未关闭处理。 */
export function isNextStepDismissed(key: string): boolean {
  if (!key) return false
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

/** 写入「已关闭」标记。写失败只影响下次是否再出现，不影响本次已经收起。 */
export function dismissNextStep(key: string): void {
  if (!key) return
  try {
    localStorage.setItem(key, '1')
  } catch {
    // 配额写满 / storage 被禁用：本地这一次的收起由组件 state 保证。
  }
}

/** 横条可见性判定的输入：`resolved` 是「上一次从存储读到的结果」。 */
export interface NextStepVisibility {
  /** 当前应该用的键（随书或阶段变化）。 */
  currentKey: string
  /** 已落地的读取结果；`null` 表示还没读。 */
  resolved: { key: string; dismissed: boolean } | null
  /** 过滤掉宿主兑现不了的动作之后还剩几条建议。 */
  stepCount: number
}

/**
 * 横条该不该画。抽成纯函数是因为它有三个「静默出错」的坑，写在 JSX 里只能靠肉眼守：
 *
 * 1. 还没读存储（`resolved === null`）→ 不画。先画再被 effect 收起就是一次误闪。
 * 2. 已关闭 → 不画。但只看 `dismissed` 不够：切书 / 换阶段后 `currentKey` 变了、
 *    `resolved` 还是上一本书的结果，此时也会先画出来再收起（同一类误闪，只差一个渲染）。
 * 3. 建议条数为 0（`done` 阶段，或动作白名单把建议全滤掉）→ 不画空横条。
 */
export function shouldShowNextStepBar(input: NextStepVisibility): boolean {
  if (!input.resolved) return false
  if (input.resolved.key !== input.currentKey) return false
  if (input.resolved.dismissed) return false
  return input.stepCount > 0
}
