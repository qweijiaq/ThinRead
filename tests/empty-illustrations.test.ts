import assert from 'node:assert/strict'
import test from 'node:test'

import { EMPTY_ILLUSTRATIONS, type Shape } from '../src/components/empty-illustrations.js'

const VIEWBOX = 96
const COORD_KEYS = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'width', 'height']

/** 取出形状里所有「坐标类」数值，用来断言没有画到画布外。 */
function coordinates(shape: Shape): number[] {
  const numbers: number[] = []
  for (const [key, value] of Object.entries(shape.attrs)) {
    if (typeof value !== 'number') continue
    if (COORD_KEYS.includes(key)) numbers.push(value)
  }
  if (typeof shape.attrs.d === 'string') {
    // 只接受绝对指令（M/L/C/H/V/Z），这样数字全是坐标，可以直接和 viewBox 比。
    assert.match(shape.attrs.d, /^[MLCHVZ0-9\s.,-]+$/, `path 只能使用绝对指令 M/L/C/H/V/Z：${shape.attrs.d}`)
    for (const token of shape.attrs.d.match(/-?\d+(\.\d+)?/g) ?? []) numbers.push(Number(token))
  }
  return numbers
}

test('每个插画都画在 96×96 画布内', () => {
  for (const [name, shapes] of Object.entries(EMPTY_ILLUSTRATIONS)) {
    for (const shape of shapes) {
      for (const value of coordinates(shape)) {
        assert.ok(
          value >= 0 && value <= VIEWBOX,
          `插画 ${name} 的 ${shape.tag} 坐标 ${value} 越出 0..${VIEWBOX}：${JSON.stringify(shape.attrs)}`,
        )
      }
    }
  }
})

test('每个插画至少 3 个形状，且恰好 1 个 accent 点缀', () => {
  for (const [name, shapes] of Object.entries(EMPTY_ILLUSTRATIONS)) {
    assert.ok(shapes.length >= 3, `插画 ${name} 只有 ${shapes.length} 个形状，太单薄`)
    const accents = shapes.filter((shape) => shape.accent)
    assert.equal(accents.length, 1, `插画 ${name} 的 accent 形状应为 1 个，实际 ${accents.length} 个`)
  }
})

test('七个场景齐全', () => {
  assert.deepEqual(Object.keys(EMPTY_ILLUSTRATIONS).sort(), ['lab', 'listen', 'map', 'notes', 'search', 'shelf', 'trash'])
})
