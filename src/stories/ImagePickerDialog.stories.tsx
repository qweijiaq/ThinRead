import { useState, type JSX } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'

import type { CompressedIllustration, IllustrationCandidate, ReadingApi } from '../../shared/types.js'
import { ImagePickerDialog } from '../components/ImagePickerDialog.js'
import { useApiMock } from './api-stub.js'

/**
 * 分享页选图弹窗（导出前步骤）。
 *
 * 组件在勾选时调 `bridge.compressImages` 估算压缩后体积，所以 story 用 `useApiMock`
 * 打桩：压缩结果按「原始大小 × 12%」回显，预算占用与超预算红字都能手工点出来。
 * 缩略图用 1×1 PNG data URL；最后一张留空串，覆盖占位块回退。
 */

const THUMB =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII='

const uuid = (seed: string) => `${seed}11111-1111-4111-8111-111111111111`

const candidates: IllustrationCandidate[] = [
  {
    id: `${uuid('a')}:0123456789abcdef`,
    chapterId: uuid('a'),
    chapterTitle: '第三章 · 系统的视图',
    alt: '组织架构图',
    caption: '图 3-1 三层结构',
    mime: 'image/png',
    originalBytes: 1_842_000,
    thumbDataUrl: THUMB,
  },
  {
    id: `${uuid('a')}:23456789abcdef01`,
    chapterId: uuid('a'),
    chapterTitle: '第三章 · 系统的视图',
    alt: '',
    caption: '',
    mime: 'image/jpeg',
    originalBytes: 640_000,
    thumbDataUrl: THUMB,
  },
  {
    id: `${uuid('b')}:3456789abcdef012`,
    chapterId: uuid('b'),
    chapterTitle: '第五章 · 反馈回路',
    alt: '反馈示意图',
    caption: '',
    mime: 'image/png',
    originalBytes: 3_250_000,
    thumbDataUrl: THUMB,
  },
  {
    id: `${uuid('b')}:456789abcdef0123`,
    chapterId: uuid('b'),
    chapterTitle: '第五章 · 反馈回路',
    alt: '',
    caption: '手绘草图扫描件',
    mime: 'image/png',
    originalBytes: 210_000,
    thumbDataUrl: '',
  },
]

const overrides: Partial<ReadingApi> = {
  listBookIllustrations: async () => candidates,
  compressImages: async (ids) =>
    ids.map<CompressedIllustration>((id) => {
      const source = candidates.find((item) => item.id === id)
      const originalBytes = source?.originalBytes ?? 100_000
      const compressedBytes = Math.round(originalBytes * 0.12)
      return {
        id,
        dataUrl: source?.thumbDataUrl || THUMB,
        mime: 'image/webp',
        originalBytes,
        compressedBytes,
      }
    }),
}

function PickerWithMock(props: {
  budgetMB: number
  onConfirm?: (selected: IllustrationCandidate[], compressed: CompressedIllustration[]) => void
}): JSX.Element {
  const ready = useApiMock(overrides)
  const [selected, setSelected] = useState<IllustrationCandidate[]>([])
  const [compressed, setCompressed] = useState<Record<string, CompressedIllustration>>({})
  const [open, setOpen] = useState(false)
  if (!ready) return <div>loading…</div>
  return (
    <div style={{ width: 'min(760px, 94vw)' }}>
      <button type="button" className="ghost-button" onClick={() => setOpen(true)}>
        选择插图{selected.length > 0 ? `（${selected.length}）` : ''}
      </button>
      <p style={{ fontSize: 13, opacity: 0.75 }}>
        已选 {selected.length} 张 · 预算 {props.budgetMB} MB（点「确认」把选择记回父层）
      </p>
      <ImagePickerDialog
        open={open}
        candidates={candidates}
        loading={false}
        initialSelected={selected}
        budgetBytes={props.budgetMB * 1024 * 1024}
        compressedCache={compressed}
        onConfirm={(next, fresh) => {
          setSelected(next)
          setCompressed((current) => {
            const merged = { ...current }
            for (const item of fresh) merged[item.id] = item
            return merged
          })
          setOpen(false)
          props.onConfirm?.(next, fresh)
        }}
        onClose={() => setOpen(false)}
      />
    </div>
  )
}

const meta = {
  title: '发布 / ImagePickerDialog',
  parameters: { layout: 'centered' },
  render: (args: { budgetMB: number; onConfirm?: (selected: IllustrationCandidate[], compressed: CompressedIllustration[]) => void }) => (
    <PickerWithMock budgetMB={args.budgetMB} onConfirm={args.onConfirm} />
  ),
  args: {
    budgetMB: 1,
    onConfirm: fn(),
  },
  argTypes: {
    budgetMB: { control: { type: 'select' }, options: [1, 3, 5, 10] },
  },
} satisfies Meta<typeof PickerWithMock>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const LargeBudget: Story = {
  args: { budgetMB: 10 },
}
