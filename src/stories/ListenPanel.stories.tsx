import { useEffect, useState, type JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import type { ReadingApi, SaveFileResult, TtsAudio, TtsStatus } from '../../shared/types.js'
import { ListenPanel } from '../components/ListenPanel.js'
import { createApiStub } from './api-stub.js'

const script = `A：欢迎来到页边。今天我们不背结论，只把这一章里最难的一点聊清楚。
B：好。我先给判断：真正稀缺的不是意志力，而是及时发现注意力已经漂走的那个动作。
A：那它的边界在哪里？是不是所有问题都能靠环境设计解决？
B：不是。环境能减少摩擦，但不能替你决定要做什么。方向仍然要由人自己选。`

/**
 * mock 值全部显式标注类型：原来直接写在 `Object.assign(...) as ReadingApi` 对象字面量里，
 * `Object.assign` 的 source 是泛型 `U`（不做形状校验、不做多余属性检查），末尾断言又天然通过，
 * 于是 `system` 字段缺失、`TtsStatus`/`TtsAudio`/`SaveFileResult` 结构变更，TS 一律不报错，
 * 只在运行时把 Story 炸掉。写成独立的类型化常量后，漂移会当场编译红灯。
 */
const ttsStatus: TtsStatus = {
  qwen: {
    configured: true,
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    model: 'qwen-audio-3.1-tts-flash',
    voiceA: 'longanhuan_v3.1',
    voiceB: 'longanhuan_v3.1',
    voiceEn: '',
    pricePerK: 0,
    voices: [{ id: 'longanhuan_v3.1', label: '龙安欢 v3.1', language: 'zh-CN' }],
  },
  // ListenPanel 渲染阶段会无条件读 ttsStatus.system.available / .voices，
  // mock 少了这个字段，Story 与 autodocs 预览在拿到状态后必然崩。
  system: { available: false, voices: [] },
}

const ttsAudio: TtsAudio = { mime: 'audio/mpeg', base64: '' }
const saveAudioResult: SaveFileResult = { saved: false, path: null }

const overrides: Partial<ReadingApi> = {
  getTtsStatus: async () => ttsStatus,
  synthesizeTts: async () => ttsAudio,
  saveAudio: async () => saveAudioResult,
}

function ListenWithMock(): JSX.Element | null {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const previous = window.api
    // 只有 Proxy 这一层需要断言，上面的 overrides 已经过类型检查。
    window.api = Object.assign(createApiStub(), overrides) as ReadingApi
    setReady(true)
    return () => {
      window.api = previous
    }
  }, [])
  return ready ? <ListenPanel title="双人播客 · 样章" text={script} onClose={fn()} /> : null
}

const meta = {
  title: '听读 / ListenPanel',
  component: ListenWithMock,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component: '听读面板：千问 TTS、逐句播放和整章音频入口。',
      },
    },
  },
  tags: ['autodocs'],
} satisfies Meta<typeof ListenWithMock>

export default meta
type Story = StoryObj<typeof meta>

export const Qwen: Story = {
  name: '双人播客 · 千问 TTS',
}
