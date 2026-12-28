import { describe, expect, it } from 'vitest'
import { formatValue } from './data'
import { PALETTES } from './palette'
import { movePhone, phoneOrder } from './phoneOrder'
import { checkRoom, fitSizes, imageUrl, isUploaded } from './image'
import { resizeBeside } from './resizeBeside'
import type { GridLayout } from './types'
import css from '../styles/tokens.css?raw'

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

describe('series colors', () => {
  const [light, dark] = [...css.matchAll(/--surface:\s*(#[0-9a-f]{6})/g)].map((m) => m[1])
  it.each([
    ['light', light],
    ['dark', dark]
  ] as const)('stand out from the %s surface', (theme, surface) => {
    for (const c of PALETTES[theme]) expect(contrast(c, surface), c).toBeGreaterThanOrEqual(3)
  })
})

describe('order of the phone layout', () => {
  const sm: GridLayout = [
    { i: 'b', x: 0, y: 2, w: 4, h: 5 },
    { i: 'a', x: 0, y: 0, w: 4, h: 2 },
    { i: 'c', x: 0, y: 7, w: 4, h: 1 }
  ]
  it('goes from top to bottom', () => expect(phoneOrder(sm)).toEqual(['a', 'b', 'c']))
  it('is none when widgets stand side by side', () =>
    expect(phoneOrder([...sm, { i: 'd', x: 2, y: 8, w: 2, h: 1 }])).toBeNull())
  it('moves a widget and keeps the heights', () => {
    const moved = movePhone(sm, 'b', -1)
    expect(moved.map((l) => [l.i, l.y, l.h])).toEqual([
      ['b', 0, 5],
      ['a', 5, 2],
      ['c', 7, 1]
    ])
  })
  it('does nothing past the ends', () => {
    expect(movePhone(sm, 'a', -1)).toBe(sm)
    expect(movePhone(sm, 'c', 1)).toBe(sm)
  })
})

describe('resizing a widget sideways', () => {
  const row: GridLayout = [
    { i: 'a', x: 0, y: 0, w: 4, h: 4, minW: 2 },
    { i: 'b', x: 4, y: 0, w: 4, h: 4, minW: 2 },
    { i: 'c', x: 8, y: 0, w: 4, h: 4, minW: 2 },
    { i: 'under', x: 0, y: 4, w: 12, h: 6, minW: 3 }
  ]
  const resize = (i: string, to: { x: number; w: number }, layout = row) =>
    resizeBeside(layout, { ...layout.find((l) => l.i === i)!, ...to }, 12).map((l) => [
      l.i,
      l.x,
      l.w,
      l.y
    ])
  it('makes the widget beside it narrower', () =>
    expect(resize('a', { x: 0, w: 5 })).toEqual([
      ['a', 0, 5, 0],
      ['b', 5, 3, 0],
      ['c', 8, 4, 0],
      ['under', 0, 12, 4]
    ]))
  it('goes on to the next one when that is at its smallest', () =>
    expect(resize('a', { x: 0, w: 7 }).slice(0, 3)).toEqual([
      ['a', 0, 7, 0],
      ['b', 7, 2, 0],
      ['c', 9, 3, 0]
    ]))
  it('stops when all of them are at their smallest', () =>
    expect(resize('a', { x: 0, w: 12 }).slice(0, 3)).toEqual([
      ['a', 0, 8, 0],
      ['b', 8, 2, 0],
      ['c', 10, 2, 0]
    ]))
  it('does the same to the left', () => {
    expect(resize('c', { x: 6, w: 6 }).slice(0, 3)).toEqual([
      ['a', 0, 4, 0],
      ['b', 4, 2, 0],
      ['c', 6, 6, 0]
    ])
    expect(resize('c', { x: 0, w: 12 }).slice(0, 3)).toEqual([
      ['a', 0, 2, 0],
      ['b', 2, 2, 0],
      ['c', 4, 8, 0]
    ])
  })
  it('uses free space first', () =>
    expect(
      resize('a', { x: 0, w: 6 }, [row[0], { ...row[2] }]).map(([i, x, w]) => [i, x, w])
    ).toEqual([
      ['a', 0, 6],
      ['c', 8, 4]
    ]))
  it('leaves the others alone when the widget gets smaller', () =>
    expect(resize('b', { x: 5, w: 3 }).slice(0, 3)).toEqual([
      ['a', 0, 4, 0],
      ['b', 5, 3, 0],
      ['c', 8, 4, 0]
    ]))
  it('makes every widget in a stack beside it narrower', () => {
    const stack: GridLayout = [
      { i: 'map', x: 0, y: 0, w: 8, h: 8, minW: 3 },
      { i: 'p', x: 8, y: 0, w: 4, h: 4, minW: 2 },
      { i: 'q', x: 8, y: 4, w: 4, h: 4, minW: 3 }
    ]
    expect(resize('map', { x: 0, w: 11 }, stack)).toEqual([
      ['map', 0, 9, 0],
      ['p', 9, 3, 0],
      ['q', 9, 3, 4]
    ])
  })
})

describe('images of an app', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo='
  it('shows uploaded images and web links only', () => {
    expect(imageUrl(png)).toBe(png)
    expect(imageUrl(' https://example.com/a.png ')).toBe('https://example.com/a.png')
    for (const bad of [
      '',
      undefined,
      'javascript:alert(1)',
      '//example.com/a.png',
      'data:text/html;base64,PHNjcmlwdD4=',
      'data:image/png,<b>',
      'mailto:a@example.com'
    ])
      expect(imageUrl(bad), String(bad)).toBeNull()
    expect(isUploaded(png)).toBe(true)
    expect(isUploaded('https://example.com/a.png')).toBe(false)
  })
  it('keeps the proportions when it makes an image smaller, and never makes it larger', () => {
    expect(fitSizes(4000, 2000, 1600)[0]).toEqual([1600, 800])
    expect(fitSizes(100, 50, 512)[0]).toEqual([100, 50])
    expect(fitSizes(5000, 1, 512).every(([, h]) => h === 1)).toBe(true)
  })
  it('refuses an image the app has no room for, not counting the one it replaces', () => {
    const big = 'x'.repeat(800 * 1024)
    expect(() => checkRoom({ a: big }, undefined, big)).toThrow()
    expect(() => checkRoom({ a: big }, big, big)).not.toThrow()
  })
})

describe('values of a field', () => {
  it('writes a year without a thousands separator', () => {
    expect(formatValue(2022, 'tahun')).toBe('2022')
    expect(formatValue(2022, 'installYear')).toBe('2022')
  })
  it('keeps the separator for other numbers', () => {
    expect(formatValue(2022, 'daya')).toMatch(/^2[.,]022$/)
    expect(formatValue(12500, 'tahun')).toMatch(/^12[.,]500$/)
  })
})
