import type { JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import type { ReadingApi, XhsCoverageAudit } from '../../shared/types.js'
import { XhsCarouselDialog } from '../components/XhsCarouselDialog.js'
import { useApiMock } from './api-stub.js'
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
  // Docs 页会同时挂载多个 story 预览：`useApiMock` 只在「当前 window.api 仍是自己写的那份」时还原，
  // 不会把后挂载者的 stub 换成本次挂载前捕获的旧值（#249/#250）。
  const ready = useApiMock(overrides)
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
