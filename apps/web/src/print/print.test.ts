import { describe, expect, it } from 'vitest'
import { metersPerPixel } from '../lib/scaleBar'
import { legendLines } from './draw'
import { jpegToPdf } from './pdf'
import {
  dragBetween,
  dragged,
  flowLegend,
  PX_PER_MM,
  scaleOfView,
  sheetLayout,
  zoomForScale,
  type LegendLine
} from './sheet'

describe('sheetLayout', () => {
  it('keeps every part on the paper and apart from the others', () => {
    for (const paper of ['a4', 'a3'] as const)
      for (const o of ['portrait', 'landscape'] as const)
        for (const legend of [0, 3, 200])
          for (const subtitle of [true, false]) {
            const s = sheetLayout(paper, o, { legend, subtitle })
            expect(s.w > s.h).toBe(o === 'landscape')
            const parts = [s.title, s.map, s.footer, ...(s.legend ? [s.legend] : [])]
            for (const p of parts) {
              expect(p.w).toBeGreaterThan(0)
              expect(p.x >= 10 && p.x + p.w <= s.w - 10 + 1e-9).toBe(true)
              expect(p.y >= 10 && p.y + p.h <= s.h - 10 + 1e-9).toBe(true)
            }
            parts.forEach((a, i) =>
              parts.slice(i + 1).forEach((b) => {
                const apart =
                  a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
                expect(apart).toBe(true)
              })
            )
            expect(s.map.h).toBeGreaterThan(s.h / 2)
          }
  })
})

describe('scale on paper', () => {
  it('makes 100 mm of paper 500 m of ground at 1:5000', () => {
    const lat = -6.3
    const px = 100 * PX_PER_MM
    expect(px * metersPerPixel(lat, zoomForScale(5000, lat))).toBeCloseTo(500, 6)
  })

  it('fits the whole view and rounds up', () => {
    const { map } = sheetLayout('a4', 'landscape', { legend: 5, subtitle: false })
    const view = { w: 1000, h: 700, zoom: 15, lat: -6.3 }
    const n = scaleOfView(view, map)
    const ground = metersPerPixel(view.lat, view.zoom)
    expect((map.w / 1000) * n).toBeGreaterThanOrEqual(view.w * ground)
    expect((map.h / 1000) * n).toBeGreaterThanOrEqual(view.h * ground)
    expect(Number(n.toPrecision(2))).toBe(n)
  })
})

describe('dragging the map', () => {
  const c = { lng: 107.15, lat: -6.3 }
  it('moves the centre the other way, also on a turned map', () => {
    const right = dragged(c, 100, 0, 15, 0)
    expect(right.lng).toBeLessThan(c.lng)
    expect(right.lat).toBeCloseTo(c.lat, 9)
    expect(dragged(c, 0, 100, 15, 0).lat).toBeGreaterThan(c.lat)
    // East is up: what is dragged down brings the east into view.
    const down = dragged(c, 0, 100, 15, 90)
    expect(down.lng).toBeGreaterThan(c.lng)
    expect(down.lat).toBeCloseTo(c.lat, 9)
  })
  it('covers the ground of the scale', () => {
    const to = dragged(c, 0, 100, 15, 0)
    const metres = ((to.lat - c.lat) * Math.PI * 6378137) / 180
    expect(metres / (100 * metersPerPixel(c.lat, 15))).toBeCloseTo(1, 3)
  })
  it('is measured back', () => {
    const by = dragBetween(c, dragged(c, 30, -70, 14, 25), 14, 25)
    expect(by.x).toBeCloseTo(30, 5)
    expect(by.y).toBeCloseTo(-70, 5)
  })
})

describe('flowLegend', () => {
  const lines = (n: number): LegendLine[] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'entry', text: String(i) }))
  const more = (n: number): LegendLine => ({ kind: 'more', text: `+${n}` })
  const again = (l: LegendLine): LegendLine => ({ ...l, text: `${l.text} again` })

  it('fills columns from top to bottom', () => {
    expect(flowLegend(lines(5), 3, 2, more, again).map((c) => c.length)).toEqual([3, 2])
  })
  it('counts what does not fit', () => {
    const out = flowLegend(lines(10), 3, 2, more, again).flat()
    expect(out).toHaveLength(6)
    expect(out[5].text).toBe('+5')
  })
  it('names a layer again where it goes on, and only there', () => {
    const of = (...l: [LegendLine['kind'], string][]) =>
      flowLegend(
        l.map(([kind, text]) => ({ kind, text })),
        3,
        2,
        more,
        again
      ).map((c) => c.map((x) => x.text).join())
    const lamps = [
      ['layer', 'Lamps'],
      ['entry', 'good'],
      ['entry', 'bad']
    ] as [LegendLine['kind'], string][]
    expect(of(...lamps, ['entry', 'broken'])).toEqual(['Lamps,good,bad', 'Lamps again,broken'])
    expect(of(...lamps, ['single', 'Roads'], ['entry', 'x'])).toEqual(['Lamps,good,bad', 'Roads,x'])
    expect(of(...lamps, ['entry', '1'], ['entry', '2'], ['entry', '3'])).toEqual([
      'Lamps,good,bad',
      'Lamps again,1,+2'
    ])
  })
})

describe('legendLines', () => {
  it('is as transparent as the map', () => {
    const layer = (geometryType: string, style = {}) =>
      ({
        id: 'l',
        name: 'L',
        itemType: 'vector',
        geometryType,
        visible: true,
        opacity: 0.5,
        style
      }) as never
    const [area, own, dot] = legendLines([
      layer('Polygon'),
      layer('Polygon', { fillOpacity: 0.8 }),
      layer('Point')
    ])
    expect([area, own, dot].map((l) => l.symbol?.alpha)).toEqual([0.2, 0.4, 0.45])
    expect(area).toMatchObject({ kind: 'single', symbol: { edgeAlpha: 0.5 } })
  })
})

describe('jpegToPdf', () => {
  it('points its cross-reference table at the objects', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9])
    const pdf = jpegToPdf({ jpeg, px: [10, 20], mm: [210, 297], title: 'Peta (α)' })
    const text = Array.from(pdf, (b) => String.fromCharCode(b)).join('')
    const xref = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(xref, xref + 4)).toBe('xref')
    const rows = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]))
    expect(rows).toHaveLength(6)
    rows.forEach((at, i) => expect(text.slice(at).startsWith(`${i + 1} 0 obj`)).toBe(true))
    expect(text).toContain('/MediaBox [0 0 595.28 841.89]')
    expect(text).toContain('<FEFF00500065007400610020002803B10029>')
  })
})
