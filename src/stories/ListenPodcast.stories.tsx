import type { JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import type { LabArtifact, ReadingApi, TtsStatus } from '../../shared/types.js'
import { ListenPanel, type ListenPodcastEpisode } from '../components/ListenPanel.js'
import { useApiMock } from './api-stub.js'

/**
 * 播客升级（v0.3）的 ListenPanel 形态：双人播客视图 + 整本书选集 + 编辑脚本 / 段级重做入口。
 * 桥接层全部走 `useApiMock` 兜底：保存脚本打桩成「原样返回」，段级重做返回固定台词，
 * 让故事可交互而不打真实模型/网络请求。
 */

const episodeOne = `A：欢迎来到页边，今天聊《专注力》这本书。
B：先给判断：真正稀缺的不是意志力，而是发现注意力已经漂走的那个动作。
A：为什么环境比决心更重要？
B：每一次抵抗诱惑都要消耗注意力。把手机移出视线，等于把一次选择提前做完了。`

const episodeTwo = `A：上一期我们聊了环境设计，这一期聊边界。
B：环境能减少摩擦，但不能替你决定要做什么。方向仍然要由人自己选。
A：那读者今天能带走的一句话是什么？
B：先把环境改到不需要反复下决心，再把决心留给真正重要的选择。`

function artifactFixture(id: string, chapterId: string, title: string, content: string): LabArtifact {
  return {
    id,
    tool: 'podcast',
    scope: `chapter:${chapterId}`,
    title: '双人播客脚本',
    content,
    meta: JSON.stringify({ label: title, chapterId }),
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

const episodes: ListenPodcastEpisode[] = [
  {
    chapterId: '11111111-1111-4111-8111-111111111111',
    artifactId: 'artifact-1',
    title: '第一章 · 注意力去哪了',
    text: episodeOne,
    meta: JSON.stringify({ label: '第一章 · 注意力去哪了' }),
    run: { runId: 'run-demo', mode: 'script-audio' },
  },
  {
    chapterId: '22222222-2222-4222-8222-222222222222',
    artifactId: 'artifact-2',
    title: '第二章 · 环境的边界',
    text: episodeTwo,
    meta: JSON.stringify({ label: '第二章 · 环境的边界' }),
    run: { runId: 'run-demo', mode: 'script-audio' },
  },
]

// ListenPanel 渲染阶段会无条件读 ttsStatus.system.available / .voices，桩数据必须给全（同 ListenPanel.stories）。
const ttsStatusFixture: TtsStatus = {
  qwen: {
    configured: true,
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    model: 'qwen-audio-3.1-tts-flash',
    voiceA: 'longanhuan_v3.1',
    voiceB: 'xunanchuan_v3.1',
    voiceEn: '',
    pricePerK: 0,
    voices: [{ id: 'longanhuan_v3.1', label: '龙安欢 v3.1', language: 'zh-CN' }],
  },
  system: { available: false, voices: [] },
}

const overrides: Partial<ReadingApi> = {
  getTtsStatus: async () => ttsStatusFixture,
  synthesizeTts: async () => ({ mime: 'audio/mpeg', base64: '' }),
  saveAudio: async () => ({ saved: false, path: null }),
  saveLabArtifact: async (input) => artifactFixture('artifact-saved', 'c1', input.title, input.content),
  regeneratePodcastSegment: async (input) => `${input.speaker}：（故事桩）这一段被重新生成，用来验证行级替换与缓存失效。`,
  listLabArtifacts: async () => [],
  listContent: async () => [],
  exportBookPodcastAudio: async () => ({ saved: false, path: null }),
}

function PodcastPanel(): JSX.Element | null {
  const ready = useApiMock(overrides)
  if (!ready) return null
  return (
    <ListenPanel
      title="双人播客 · 《专注力》"
      text={episodeOne}
      scope={episodes[0]!.chapterId}
      contentId="artifact-1"
      podcast={episodes[0]!.run ? { chapterId: episodes[0]!.chapterId, artifactId: 'artifact-1', scope: `chapter:${episodes[0]!.chapterId}`, meta: episodes[0]!.meta ?? null, run: episodes[0]!.run } : null}
      episodes={episodes}
      onPodcastChanged={fn()}
      onPodcastWholeBook={fn()}
      onClose={fn()}
    />
  )
}

const meta = {
  title: '听读 / ListenPanel 播客升级',
  component: PodcastPanel,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          '播客升级（v0.3）：整本书选集、编辑脚本（覆盖保存 + 版本快照）、段级「重新生成此段」与导出后的发表台账联动。',
      },
    },
  },
  tags: ['autodocs'],
} satisfies Meta<typeof PodcastPanel>

export default meta
type Story = StoryObj<typeof meta>

export const WholeBook: Story = {
  name: '整本书播客 · 选集与重做',
}
