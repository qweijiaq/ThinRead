/**
 * 书籍级语言检测：只有整本书确实以外文为主时才开放翻译。
 * 单章检测容易被英文引用、术语表或版权页带偏，所以按可见正文聚合判断。
 */

export interface BookLanguageInfo {
  /** 是否认为这本书需要翻译。 */
  foreign: boolean
  /** 粗判的主要语言，用于提示文案。 */
  language: string
  /** 拉丁字母占「拉丁字母 + 汉字」的比例。 */
  ratio: number
  latin: number
  cjk: number
}

const SAMPLE_PER_CHAPTER = 30_000

// 阈值集中在这里，方便解释「为什么这本书开放翻译」。
const MIN_KANA = 240
const MIN_HANGUL = 240
const MIN_CYRILLIC = 400
const MIN_OTHER_SCRIPT = 400
const MIN_LATIN = 1_200
const MIN_LATIN_WITHOUT_CJK = 500
const MAX_CJK_FOR_NO_CJK_BOOK = 200
/**
 * 日文/韩文/西里尔文/其他文字的字符数必须超过汉字数才算「整本书以外文为主」。
 * 真实日文里假名通常不少于汉字；中文书里夹的假名例句、术语达不到这个比例。
 */
const SCRIPT_DOMINANCE = 1

/** 只给「其它文字」分支用的字母判定；ASCII/CJK/假名/谚文/西里尔都在下面的范围判断里搞定。 */
const OTHER_LETTER = /\p{L}/u

/**
 * 单次遍历统计各字符集。
 *
 * 原来是 6 次全局 `match`：每次都要为正则结果分配一个最长 30_000 元素的数组
 * （一章约 15 万次临时对象），而 `getBookTranslationInfo` 会把整本书所有章节的正文
 * 一次性传进来、同步跑在主进程 IPC 链上，几百上千章的书就是明显的分配风暴与卡顿。
 * 按码点遍历 + 范围比较后只剩计数器自增与一块 `slice`。
 */
function count(text: string): {
  cjk: number
  kana: number
  hangul: number
  cyrillic: number
  latin: number
  other: number
} {
  const sample = text.slice(0, SAMPLE_PER_CHAPTER)
  let cjk = 0
  let kana = 0
  let hangul = 0
  let cyrillic = 0
  let latin = 0
  // 阿拉伯文、希伯来文、希腊文、泰文、天城文等：用「全部字母 − 已统计字母」求得，
  // 免得每加一种文字都要补一条正则。
  let letters = 0
  for (const char of sample) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x3400 && code <= 0x9fff) {
      cjk += 1
    } else if (code >= 0x3040 && code <= 0x30ff) {
      kana += 1
    } else if (code >= 0xac00 && code <= 0xd7af) {
      hangul += 1
    } else if (code >= 0x0400 && code <= 0x04ff) {
      cyrillic += 1
    } else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
      latin += 1
    } else if (!OTHER_LETTER.test(char)) {
      // 数字、标点、空白、符号：不是字母，不参与 other。
      continue
    }
    letters += 1
  }
  return { cjk, kana, hangul, cyrillic, latin, other: Math.max(0, letters - cjk - kana - hangul - cyrillic - latin) }
}

/** 检测书籍语言。 */
export function detectBookLanguage(texts: string[]): BookLanguageInfo {
  let cjk = 0
  let kana = 0
  let hangul = 0
  let cyrillic = 0
  let latin = 0
  let other = 0
  // 元素来自 SQLite 行映射（`rows.map((row) => row.text)`）：先做廉价判空，
  // 既避免给每章复制一份完整字符串，也不会因为 NULL/改名后的字段让整个 IPC 请求抛 TypeError。
  for (const text of Array.isArray(texts) ? texts : []) {
    if (typeof text !== 'string' || text.length === 0) continue
    const next = count(text)
    cjk += next.cjk
    kana += next.kana
    hangul += next.hangul
    cyrillic += next.cyrillic
    latin += next.latin
    other += next.other
  }

  const ratio = latin / Math.max(1, latin + cjk)

  if (kana >= MIN_KANA && kana > cjk * SCRIPT_DOMINANCE) {
    return { foreign: true, language: '日文', ratio, latin, cjk }
  }
  if (hangul >= MIN_HANGUL && hangul > cjk * SCRIPT_DOMINANCE) {
    return { foreign: true, language: '韩文', ratio, latin, cjk }
  }
  if (cyrillic >= MIN_CYRILLIC && cyrillic > cjk * SCRIPT_DOMINANCE) {
    return { foreign: true, language: '俄文等西里尔文字', ratio, latin, cjk }
  }
  // 中文书里出现英文人名、术语和引用是常态；只有拉丁字母明显超过汉字，
  // 或者几乎没有汉字但有一定量拉丁文本时，才认为整本书是外文书。
  if (latin >= MIN_LATIN && latin > cjk * 1.5) {
    return { foreign: true, language: '英文等拉丁字母文字', ratio, latin, cjk }
  }
  if (cjk < MAX_CJK_FOR_NO_CJK_BOOK && latin >= MIN_LATIN_WITHOUT_CJK) {
    return { foreign: true, language: '英文等拉丁字母文字', ratio, latin, cjk }
  }
  // 阿拉伯文、希伯来文、希腊文、泰文、天城文等此前会被兜底成「中文」+ `foreign: false`，
  // 于是纯外文书既没有翻译入口，提示文案还写着「中文」。
  if (other >= MIN_OTHER_SCRIPT && other > cjk * SCRIPT_DOMINANCE) {
    return { foreign: true, language: '其他外文', ratio, latin, cjk }
  }
  // 完全取不到正文（扫描版 PDF、解析失败）和「确实是中文书」不是一回事，别混成同一个结论。
  if (cjk + kana + hangul + cyrillic + latin + other === 0) {
    return { foreign: false, language: '无法识别', ratio: 0, latin, cjk }
  }
  return { foreign: false, language: '中文', ratio, latin, cjk }
}
