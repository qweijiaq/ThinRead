import { useEffect, useState, type JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import type { ReadingApi } from '../../shared/types.js'
import { KnowledgeMap } from '../components/KnowledgeMap.js'
import { createApiStub } from './api-stub.js'
import { knowledgeMapFixture, libraryBooks, libraryNotes } from './fixtures.js'

/**
 * overrides 显式标成 `Partial<ReadingApi>`：`Object.assign` 的第二个参数本身不带上下文类型，
 * 直接写在调用里再 `as ReadingApi` 断言的话，返回值结构漂移（例如把只有 `Note` 的数组塞给
 * `listLibraryNotes`）不会有任何编译错误，只会在 story 里渲染成空白。
 */
const overrides: Partial<ReadingApi> = {
  getKnowledgeMap: async () => knowledgeMapFixture,
  listLibraryNotes: async () => libraryNotes,
}

function KnowledgeMapWithMock(): JSX.Element | null {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const previous = window.api
    window.api = Object.assign(createApiStub(), overrides) as ReadingApi
    setReady(true)
    return () => {
      window.api = previous
    }
  }, [])
  return ready ? (
    <KnowledgeMap
      books={libraryBooks}
      onBack={fn()}
      onOpenNote={fn()}
      onOpenBook={fn()}
    />
  ) : null
}

const meta = {
  title: '地图 / KnowledgeMap',
  component: KnowledgeMapWithMock,
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component: 'React Flow 知识地图：节点拖拽、MiniMap、搜索定位和边选择都可以在这个隔离 story 里检查。',
      },
    },
  },
  tags: ['autodocs'],
} satisfies Meta<typeof KnowledgeMapWithMock>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  name: '知识地图 · 默认',
}
