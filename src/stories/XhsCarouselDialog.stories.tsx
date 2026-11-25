import { useEffect, useRef, useState, type JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import type { ReadingApi, XhsCoverageAudit } from '../../shared/types.js'
import { XhsCarouselDialog } from '../components/XhsCarouselDialog.js'
import { createApiStub } from './api-stub.js'
import { articleChapter, xhsNotes } from './fixtures.js'

/**
 * mock 值显式标类型：原来直接写在 `Object.assign(createApiStub(), {…}) as ReadingApi` 里，
 * `Object.assign` 的 source 是泛型 `U`（不做形状校验、不做多余属性检查），断言又天然通过，
 * `auditXhsCoverage` 返回值字段拼错/少字段都不报错，Story 只会静默渲染成缺字段的空内容。
 * 也没有 `await` 假失败：这里的桩不 reject，注释说明是 mock，不是「忘了错误处理」。
 */
const coverageAudit: XhsCoverageAudit = {
  missing: [
    {
      id: 'coverage:story:1',
      chapterId: 'chapter-3',
      chapterTitle: '第三章 把时间花在真正重要的事情上',
      point: '环境会改变默认选择',
      evidence: '把手机放到另一个房间',
    },
  ],
  checkedChapters: 1,
  note: 'Storybook mock：发现 1 个疑似漏点。',
}

const overrides: Partial<ReadingApi> = {
  listNotes: async (_bookId: string, chapterId?: string | null) =>
    chapterId ? xhsNotes.filter((note) => note.chapterId === chapterId) : xhsNotes,
  // 忽略入参是有意的：mock 不区分请求内容，真实签名由 `Partial<ReadingApi>` 校验。
  auditXhsCoverage: async () => coverageAudit,
}

function XhsCarouselWithMock(): JSX.Element | null {
  const [ready, setReady] = useState(false)
  /** 本次挂载写入的 stub：卸载时只有当前值仍是它才还原，见下面的注释。 */
  const installedRef = useRef<ReadingApi | null>(null)
  useEffect(() => {
    const previous = window.api
    // 只对 Proxy 那一层断言，overrides 已经被类型检查过。
    const stub = Object.assign(createApiStub(), overrides) as ReadingApi
    installedRef.current = stub
    window.api = stub
    setReady(true)
    return () => {
      // Docs 页面会同时挂载多个 story 预览。无条件 `window.api = previous` 会把别人的 stub
      // 换成本次挂载前捕获的旧值（甚至更早的 mock），别的 story 就静默拿到错误数据。
      // 只在当前值仍是自己写的那个时才还原，其余情况交给后挂载者自己收尾。
      if (window.api === installedRef.current) window.api = previous
      installedRef.current = null
    }
  }, [])
  return ready ? (
    <XhsCarouselDialog
      bookId="book-thinread-demo"
      bookTitle="页边样书"
      author="林一白"
      chapters={[articleChapter]}
      chapterId="chapter-3"
      chapterTitle="第三章 把时间花在真正重要的事情上"
      initialScope="chapter"
      onClose={fn()}
    />
  ) : null
}

const meta = {
  title: '小红书 / XhsCarouselDialog',
  component: XhsCarouselWithMock,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component: '小红书图文弹窗：封面、分页内容、覆盖检查、预览和保存状态。',
      },
    },
  },
  tags: ['autodocs'],
} satisfies Meta<typeof XhsCarouselWithMock>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  name: '小红书图文 · 章节',
}
