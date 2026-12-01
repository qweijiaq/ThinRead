import type { JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import type { Publication, ReadingApi } from '../../shared/types.js'
import { PublicationRecordPanel } from '../components/PublishDialog.js'
import { PODCAST_PUBLISH_PLATFORMS } from '../../shared/types.js'
import { calendarStamp } from '../lib/publish-tracking.js'
import { useApiMock } from './api-stub.js'

/**
 * 发表台账记录区（导出弹窗与听读面板共用的那块「记一笔」）。
 *
 * 组件依赖 `window.api`（create/delete 走 IPC），所以和 ListenPanel.stories 一样用
 * `useApiMock` 打桩：`createPublication` 按入参回显一条可判定的记录，撤销按钮的
 * 「先摘入口再删除」交互也能在 story 里手工点出来。
 */
const echoPublication: (input: { contentId: string } & Partial<Publication>) => Promise<Publication> = async (input) => ({
  id: `pub-${input.platform ?? 'wechat'}-${input.platformCustom ?? ''}`,
  contentId: input.contentId,
  platform: input.platform ?? 'wechat',
  platformCustom: input.platformCustom ?? null,
  url: input.url ?? null,
  publishedAt: input.publishedAt ?? calendarStamp(),
  note: input.note ?? null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
})

const overrides: Partial<ReadingApi> = {
  createPublication: async (input) => echoPublication(input),
  deletePublication: async () => undefined,
}

function PanelWithMock(props: {
  contentId: string | null
  itemTitle: string
  preferredPlatforms?: Parameters<typeof PublicationRecordPanel>[0]['preferredPlatforms']
  onNotify?: (toast: Parameters<NonNullable<Parameters<typeof PublicationRecordPanel>[0]['onNotify']>>[0]) => void
}): JSX.Element | null {
  const ready = useApiMock(overrides)
  if (!ready) return null
  return <PublicationRecordPanel {...props} />
}

const meta = {
  title: '发表 / PublicationRecordPanel',
  parameters: { layout: 'centered' },
  render: () => (
    <div style={{ width: 'min(560px, 92vw)' }}>
      <PanelWithMock contentId="content-story-1" itemTitle="第三章读薄：先选择，再完成" />
    </div>
  ),
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

/** 播客系平台预选（听读面板音频导出后的形态）：chips 顺序按 PODCAST_PUBLISH_PLATFORMS 给默认值。 */
export const PodcastPreferred: Story = {
  name: '播客导出后',
  render: () => (
    <div style={{ width: 'min(560px, 92vw)' }}>
      <PanelWithMock
        contentId="content-story-2"
        itemTitle="这一章，两个人聊了十分钟"
        preferredPlatforms={PODCAST_PUBLISH_PLATFORMS}
      />
    </div>
  ),
}

/** contentId 为空（没解析到可挂靠的内容）时整块不渲染，story 用于钉死这个空态契约。 */
export const NoAnchor: Story = {
  name: '无挂靠内容',
  render: () => <PanelWithMock contentId={null} itemTitle="还没有对应到内容库" onNotify={fn()} />,
}
