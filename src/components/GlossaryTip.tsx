import { Button } from './Controls.js'
import { useId, useState, type JSX } from 'react'

import { glossaryEntry } from '../lib/glossary.js'
import { t, useLocale } from '../lib/i18n.js'

interface GlossaryTipProps {
  /** 术语本身（中文原文 key），必须在 `GLOSSARY` 里登记过。 */
  term: string
}

/**
 * 标题旁的术语解释：一个虚线小问号，hover / focus 出浮层，Esc 关闭。
 *
 * 为什么不用 `useDialogFocus`：那是给模态对话框的（焦点陷阱 + 背景 inert + 焦点归还），
 * 对一个「看一眼就走」的 inline 提示太重，而且它会把整个页面标成 `aria-modal`，
 * 读屏用户会以为进了新窗口。这里用极简 state + 纯 CSS 定位：
 * - hover 由 CSS 负责（`.glossary-tip:hover`），不引 React 重渲染；
 * - 键盘：`:focus-within` 让浮层随焦点出现，`open` 只用来驱动 `aria-expanded` 与点击展开，
 *   两条路径共用同一个浮层；
 * - Esc：CSS 的 `:focus-within` 不会因为按 Esc 而失效（按钮仍持有焦点），只把 `open`
 *   置 false 等于什么都没发生。所以 Esc 置 `userClosed`，由 `.is-suppressed` 压掉浮层；
 *   失焦或再次聚焦 / 点击时复位——用户下一个动作就是「还想看」。
 * - Esc 关闭后不重新聚焦（提示不是导航，用户 Tab 走即可）。
 * 文案全部走 `t()`：title / desc 在渲染期翻译，切语言后浮层内容跟着变。
 */
export function GlossaryTip({ term }: GlossaryTipProps): JSX.Element | null {
  useLocale()
  const entry = glossaryEntry(term)
  const [open, setOpen] = useState(false)
  const [userClosed, setUserClosed] = useState(false)
  const tipId = useId()

  // 未登记的术语不渲染图标：一个点了没反应的问号比没有更让人困惑。
  if (!entry) return null

  return (
    <span className={`glossary-tip${userClosed ? ' is-suppressed' : ''}`}>
      <Button
        type="button"
        className="glossary-tip-trigger"
        aria-label={`${t(entry.title)}：${t('这是什么？')}`}
        // 把浮层接进无障碍名：读屏在问号上停下就能听到解释，不必先「展开」再找。
        aria-describedby={tipId}
        aria-expanded={open}
        aria-controls={tipId}
        onFocus={() => {
          setUserClosed(false)
          setOpen(true)
        }}
        onBlur={() => {
          setUserClosed(false)
          setOpen(false)
        }}
        // 点击不冒泡：本组件常挂在 <summary> 或整块可点的标题里，冒泡会顺手把外层
        // 折叠面板开合一次——用户点问号只想看解释。
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setUserClosed(false)
          setOpen(true)
        }}
        onKeyDown={(event) => {
          // Esc 只收起提示，不冒泡到外层的关闭逻辑（阅读器 / 弹窗都有自己的 Esc）。
          if (event.key === 'Escape') {
            event.stopPropagation()
            setUserClosed(true)
            setOpen(false)
          }
        }}
      >
        ?
      </Button>
      <span
        id={tipId}
        role="tooltip"
        className={`glossary-tip-bubble${open ? ' is-open' : ''}`}
        // 不再挂原生 title：浮层开着时鼠标移上去会再弹一条同样的 native tooltip，
        // 两层同样的字糊在一起（与主行动按钮去掉 title 同一个理由）。
      >
        <strong>{t(entry.title)}</strong>
        <span>{t(entry.desc)}</span>
      </span>
    </span>
  )
}
