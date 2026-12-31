import { describe, expect, it } from 'vitest'
import type { LayerDensity, LayerItem } from '../types/map'
import {
  clusterOptions,
  densityOf,
  heatColors,
  heatPaint,
  heatScale,
  mapLegend,
  singlePoints,
  splitPoints,
  textOn
} from './density'

const point = (watt: number | null): GeoJSON.Feature => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [107.1, -6.3] },
  properties: { watt }
})

const layer = (density?: LayerDensity, over: Partial<LayerItem> = {}) =>
  ({
    id: 'l',
    name: 'Lamps',
    geometryType: 'Point',
    visible: true,
    opacity: 1,
    style: { circleColor: '#ec4899' },
    data: { type: 'FeatureCollection', features: [point(40), point(120), point(null)] },
    density,
    ...over
  }) as LayerItem

describe('densityOf', () => {
  it('is for points whose features are in the map', () => {
    const d: LayerDensity = { mode: 'cluster' }
    expect(densityOf(layer(d))).toBe(d)
    expect(densityOf(layer(d, { geometryType: 'MultiPoint' }))).toBe(d)
    expect(densityOf(layer(d, { geometryType: 'Polygon' }))).toBeNull()
    expect(densityOf(layer(d, { sourceType: 'vector', tileUrl: '/t/{z}/{x}/{y}' }))).toBeNull()
    expect(densityOf(layer())).toBeNull()
  })

  it('is left out where single points are picked', () => {
    const plain = layer()
    const [a, b] = singlePoints([layer({ mode: 'heat' }), plain])
    expect(densityOf(a)).toBeNull()
    expect(b).toBe(plain)
  })
})

it('groups for clusters only', () => {
  expect(clusterOptions({ mode: 'cluster', radius: 80 })).toMatchObject({
    cluster: true,
    clusterRadius: 80,
    clusterMaxZoom: 16
  })
  expect(clusterOptions({ mode: 'heat' })).toEqual({ cluster: false })
  expect(clusterOptions(null)).toEqual({ cluster: false })
})

it('splits features of several points and keeps their properties', () => {
  const several: GeoJSON.Feature = {
    type: 'Feature',
    geometry: {
      type: 'MultiPoint',
      coordinates: [
        [1, 2],
        [3, 4]
      ]
    },
    properties: { __fid: 7 }
  }
  const out = splitPoints({ type: 'FeatureCollection', features: [point(1), several] })
  expect(out.features.map((f) => f.geometry.type)).toEqual(['Point', 'Point', 'Point'])
  expect(out.features[2]).toMatchObject({
    geometry: { coordinates: [3, 4] },
    properties: { __fid: 7 }
  })
  const plain: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [point(1)] }
  expect(splitPoints(plain)).toBe(plain)
})

describe('heat map', () => {
  const fc = layer().data!

  it('weighs by the largest value of the field', () => {
    expect(heatPaint(layer(), { mode: 'heat' }, fc)['heatmap-weight']).toBe(1)
    const weight = heatPaint(layer(), { mode: 'heat', field: 'watt' }, fc)['heatmap-weight']
    expect((weight as unknown[]).slice(-2)).toEqual([120, 1])
  })

  it('is drawn weaker where many points meet, and never too strong for a few', () => {
    const spread = {
      ...fc,
      features: Array.from({ length: 400 }, (_, i) => ({
        ...point(1),
        geometry: { type: 'Point' as const, coordinates: [107 + (i % 20) / 1000, -6 - i / 20000] }
      }))
    }
    const { intensity } = heatScale(spread, 30)
    expect(intensity).toHaveLength(17)
    // From afar all 400 are on one spot: 400 bell curves on top of each other.
    expect(intensity[0]).toBeCloseTo(1 / (400 * 0.3989), 4)
    expect(intensity[16]).toBeGreaterThan(intensity[10])
    expect(Math.max(...intensity)).toBeLessThanOrEqual(1)
    expect(heatScale({ ...fc, features: [] }, 30).intensity[5]).toBe(1)
  })

  it('shows its colors in the legend, from sparse to dense', () => {
    const d: LayerDensity = { mode: 'heat', ramp: 'viridis' }
    expect(mapLegend(layer(d)).gradient?.colors).toEqual(heatColors(d))
    expect(mapLegend(layer({ mode: 'cluster' })).gradient).toBeUndefined()
  })
})

it('writes the number in a color that can be read', () => {
  expect(textOn('#fde725')).toBe('#111827')
  expect(textOn('#1e3a8a')).toBe('#ffffff')
})
