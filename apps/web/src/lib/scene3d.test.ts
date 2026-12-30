import { describe, expect, it } from 'vitest'
import { createExpression } from '@maplibre/maplibre-gl-style-spec'
import type { LayerItem } from '../types/map'
import {
  compassPoint,
  encodeElevation,
  extrusionOf,
  fillOutside,
  flatLayers,
  guessExtrusion,
  heightExpression,
  sunAngle,
  supportsTerrain,
  terrainLayer
} from './scene3d'
import type { FieldInfo } from './layerView'

const field = (name: string, type: FieldInfo['type'] = 'number') =>
  ({ name, alias: name, type }) as FieldInfo
const x = { enabled: true, field: 'h', unit: 'm' as const, floorHeight: 3.5, fallback: 4 }

const height = (settings: typeof x | object, properties: Record<string, unknown>) => {
  const e = createExpression(
    heightExpression({ ...x, ...settings }) as never,
    'layers[0].paint.fill-extrusion-height'
  )
  if (e.result === 'error') throw new Error(JSON.stringify(e.value))
  return e.value.evaluate({ zoom: 16 }, { type: 'Polygon', properties } as never)
}

/** Reads a pixel as MapLibre does. */
const decode = (raw: number, dem: object, lowest: number) => {
  const px = [0, 0, 0, 0]
  encodeElevation(raw, { scale: 1, offset: 0, ...dem }, lowest, px)
  return -10_000 + (px[0] * 65536 + px[1] * 256 + px[2]) * 0.1
}

describe('raised polygons', () => {
  it('takes metres or floors, and the fallback for what is empty', () => {
    expect(height({}, { h: 12 })).toBe(12)
    expect(height({}, { h: '12.5' })).toBe(12.5)
    expect(height({ unit: 'floors' }, { h: 4 })).toBe(14)
    for (const h of [null, undefined, '', 'tinggi', 0, -3]) expect(height({}, { h })).toBe(4)
    expect(height({ field: undefined }, { h: 12 })).toBe(4)
  })

  it('grows with the ground', () => {
    expect(heightExpression({ ...x, field: undefined }, 3)).toBe(12)
    expect(JSON.stringify(heightExpression({ ...x, unit: 'floors' }, 2))).toContain('7],8]')
  })

  it('starts with the field that sounds right', () => {
    expect(guessExtrusion([field('luas'), field('tinggi_m')])).toMatchObject({
      field: 'tinggi_m',
      unit: 'm'
    })
    expect(guessExtrusion([field('jumlah_lantai')])).toMatchObject({ unit: 'floors' })
    expect(guessExtrusion([field('tinggi', 'string')]).field).toBeUndefined()
  })

  it('is for polygons only', () => {
    expect(extrusionOf({ geometryType: 'MultiPolygon', extrusion: x })).toBe(x)
    expect(extrusionOf({ geometryType: 'Point', extrusion: x })).toBeNull()
  })
})

describe('terrain', () => {
  const dem = (over: Partial<LayerItem> = {}) =>
    ({
      id: 'dem',
      visible: true,
      url: '/api/assets/a/raster/cog',
      rasterInfo: { bands: 1, dataType: 'F32' },
      terrain: { enabled: true, exaggeration: 1 },
      ...over
    }) as LayerItem

  it('uses the topmost visible DEM that asks for it', () => {
    const off = dem({ id: 'off', visible: false })
    expect(terrainLayer([off, dem(), dem({ id: 'b' })])?.id).toBe('dem')
    expect(terrainLayer([dem({ rasterInfo: { bands: 3, dataType: 'U8' } })])).toBeUndefined()
    expect(supportsTerrain({ rasterInfo: { bands: 1, dataType: 'U8' } })).toBe(false)
  })

  it('counts heights from the lowest point, and puts empty pixels there', () => {
    expect(decode(712.3, {}, 700)).toBeCloseTo(12.3, 5)
    expect(decode(699.5, {}, 700)).toBeCloseTo(-0.5, 5)
    expect(decode(-9999, { noData: -9999 }, 700)).toBeCloseTo(0, 5)
    expect(decode(NaN, {}, 700)).toBeCloseTo(0, 5)
    expect(decode(0, {}, 700)).toBeCloseTo(0, 5)
    // Sea level on a coast that goes below it is ground.
    expect(decode(0, {}, -5)).toBeCloseTo(5, 5)
    expect(decode(7100, { scale: 0.1 }, 700)).toBeCloseTo(10, 5)
  })

  it('has no hole beyond the edge of the DEM', () => {
    const px = new Uint8ClampedArray(8)
    encodeElevation(712, { scale: 1, offset: 0 }, 700, px.subarray(0, 4))
    const inside = [...px.slice(0, 4)]
    fillOutside(px)
    expect([...px.slice(0, 4)]).toEqual(inside)
    expect(-10_000 + (px[4] * 65536 + px[5] * 256 + px[6]) * 0.1).toBeCloseTo(0, 5)
    expect(px[7]).toBe(255)
  })

  it('names the direction of the sun', () => {
    expect([0, 15, 45, 90, 180, 315, 330, 345].map(compassPoint)).toEqual([0, 0, 1, 2, 4, 7, 7, 0])
  })

  it('finds the direction of a point around the centre', () => {
    const points = [
      [0, -9],
      [9, -9],
      [9, 0],
      [0, 9],
      [-9, 0],
      [-1, -99]
    ]
    expect(points.map(([x, y]) => sunAngle(x, y, 5))).toEqual([0, 45, 90, 180, 270, 0])
  })

  it('leaves nothing raised for paper and the field', () => {
    const flat = flatLayers([dem(), { ...dem(), extrusion: x } as LayerItem])
    expect(terrainLayer(flat)).toBeUndefined()
    expect(flat.every((l) => !l.extrusion)).toBe(true)
  })
})
