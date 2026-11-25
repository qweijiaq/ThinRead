import { t } from '../lib/i18n.js'
import type { BookGenre } from '../../shared/types.js'

/**
 * 体裁 → 中文源文。**这里只存源文，不存翻译结果**：`t()` 读的是 i18n 模块里可变的 `locale`，
 * 在模块顶层求值只在首次 import 那一刻生效，运行时 `setLocale('en')` 之后本模块不会被
 * 重新 import，整张表会永远停在首次加载时的语言。翻译推迟到 `bookGenreLabel` 调用时再做。
 *
 * 用 `Record<BookGenre, string>` 而不是数组：给 `BookGenre` 加了新体裁却忘了在这里登记时
 * 直接编译报错，不会再出现「新增体裁后选项表里没有它」。
 */
const GENRE_LABELS: Record<BookGenre, string> = {
  auto: '自动判断',
  nonfiction: '非虚构',
  history: '历史',
  'historical-fiction': '历史小说',
  fiction: '小说',
  detective: '侦探 / 悬疑',
  biography: '传记 / 回忆录',
  myth: '神话 / 奇幻',
  other: '其他',
}

/**
 * 下拉选项（顺序即 `GENRE_LABELS` 的书写顺序）。`label` 是**未翻译的中文源文**：
 * 调用方渲染时自行 `t(option.label)`，这样语言切换不需要重新挂载组件。
 */
export const BOOK_GENRE_OPTIONS: ReadonlyArray<{ value: BookGenre; label: string }> = (
  Object.keys(GENRE_LABELS) as BookGenre[]
).map((value) => ({ value, label: GENRE_LABELS[value] }))

/**
 * 体裁的显示文案。
 *
 * 三种情况必须分开：`undefined`（用户确实没设置）→「自动判断」；认识的值 → 对应文案；
 * 有值但不在表内（旧版本写入库的历史取值、或新增枚举却忘了登记）→ **原样显示该取值**。
 * 原来一律回退「自动判断」，会把一本已标记体裁的书在界面上伪装成「未设置」，
 * 既看不到真实值，也掩盖了选项表与类型定义不同步的问题。
 */
export function bookGenreLabel(genre: BookGenre | undefined): string {
  if (genre === undefined) return t(GENRE_LABELS.auto)
  // 类型上 `GENRE_LABELS[genre]` 一定存在，但运行期数据不受类型约束（SQLite 里的历史取值）。
  const label: string | undefined = (GENRE_LABELS as Record<string, string | undefined>)[genre]
  return t(label ?? genre)
}
