// Points close together: drawn as clusters with their number, or as a heat map. From close by both
// give way to the points themselves. MapLibre does the work, on the features already in the map.

import type * as maplibregl from 'maplibre-gl'
import type { LayerDensity, LayerItem } from '../types/map'
import { baseColor, layerFields, legendOf, RAMPS, rampColors, type Legend } from './layerView'
import { tx } from '../i18n'

/** The points come apart, and a heat map has faded out, from this zoom on. */
export const POINTS_FROM: Record<LayerDensity['mode'], number> = { cluster: 17, heat: 16 }
export const DEFAULT_RADIUS: Record<LayerDensity['mode'], number> = { cluster: 50, heat: 30 }
export const DEFAULT_HEAT_RAMP = 'ylorrd'

/** Clusters and heat maps need the features themselves, which a layer drawn from tiles does not have. */
export function supportsDensity(
  layer: Pick<LayerItem, 'geometryType' | 'sourceType' | 'tileUrl'>
): boolean {
  return layer.geometryType.includes('Point') && !(layer.sourceType === 'vector' && layer.tileUrl)
}

export function densityOf(
  layer: Pick<LayerItem, 'geometryType' | 'sourceType' | 'tileUrl' | 'density'>
): LayerDensity | null {
  return layer.density && supportsDensity(layer) ? layer.density : null
}

/** Every point on its own, for where one has to be picked: editing, and GeoHub Field. */
export function singlePoints(layers: LayerItem[]): LayerItem[] {
  return layers.map((l) => (l.density ? { ...l, density: undefined } : l))
}

/** What a GeoJSON source needs to make the clusters. */
export function clusterOptions(d: LayerDensity | null) {
  return d?.mode === 'cluster'
    ? {
        cluster: true,
        clusterRadius: d.radius ?? DEFAULT_RADIUS.cluster,
        clusterMaxZoom: POINTS_FROM.cluster - 1
      }
    : { cluster: false }
}

/** MapLibre leaves features of several points out of its clusters: one feature for each point. */
export function splitPoints(fc: GeoJSON.FeatureCollection): GeoJSON.FeatureCollection {
  if (!fc.features.some((f) => f.geometry?.type === 'MultiPoint')) return fc
  return {
    ...fc,
    features: fc.features.flatMap((f) =>
      f.geometry?.type === 'MultiPoint'
        ? f.geometry.coordinates.map((coordinates) => ({
            ...f,
            geometry: { type: 'Point' as const, coordinates }
          }))
        : [f]
    )
  }
}

/** Colors from sparse to dense. The first one of a ramp that starts pale would not be seen. */
export function heatColors(d: LayerDensity): string[] {
  const ramp = d.ramp && RAMPS[d.ramp] ? d.ramp : DEFAULT_HEAT_RAMP
  return rampColors(ramp, 6, d.reverse).slice(1)
}

type Paint = Record<string, unknown>

/** A point spreads as a bell curve in MapLibre: this high in the middle, and gone at its radius. */
const BELL = 0.3989
/** So that a few points far apart do not look dense. */
const MOST_INTENSITY = 1

/**
 * How strongly to draw the heat map at each zoom, so that its densest spot just reaches the last
 * color. With one fixed strength many points are all one color, and few points are hardly seen.
 */
export function heatScale(
  fc: GeoJSON.FeatureCollection,
  radius: number,
  field?: string
): { most: number; intensity: number[] } {
  const weightOf = (f: GeoJSON.Feature) =>
    field ? Math.max(0, Number(f.properties?.[field] ?? 0) || 0) : 1
  const most = fc.features.reduce((a, f) => Math.max(a, weightOf(f)), 0)
  // Places on a world of 1 by 1, as Web Mercator has them.
  const places = fc.features.flatMap((f) => {
    if (f.geometry?.type !== 'Point' || !most) return []
    const [lng, lat] = f.geometry.coordinates
    const sin = Math.sin((lat * Math.PI) / 180)
    const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)
    return [{ x: lng / 360 + 0.5, y, w: weightOf(f) / most }]
  })
  const intensity: number[] = []
  for (let zoom = 0; zoom <= POINTS_FROM.heat; zoom++) {
    // Cells of one standard deviation, a third of the radius.
    const cells = (512 * 2 ** zoom) / (radius / 3)
    const sums = new Map<string, { x: number; y: number; w: number }>()
    for (const p of places) {
      const x = Math.floor(p.x * cells)
      const y = Math.floor(p.y * cells)
      const cell = sums.get(`${x} ${y}`)
      if (cell) cell.w += p.w
      else sums.set(`${x} ${y}`, { x, y, w: p.w })
    }
    let peak = 0
    const heaviest = [...sums.values()].sort((a, b) => b.w - a.w).slice(0, 200)
    for (const c of heaviest) {
      let here = 0
      for (let dx = -3; dx <= 3; dx++)
        for (let dy = -3; dy <= 3; dy++)
          here +=
            (sums.get(`${c.x + dx} ${c.y + dy}`)?.w ?? 0) *
            BELL *
            Math.exp(-(dx * dx + dy * dy) / 2)
      peak = Math.max(peak, here)
    }
    intensity.push(peak ? Math.min(MOST_INTENSITY, 1 / peak) : MOST_INTENSITY)
  }
  return { most, intensity }
}

const scales = new WeakMap<object, { key: string; scale: ReturnType<typeof heatScale> }>()

/** `fc` is the data as it is drawn, with the filter of the layer. */
export function heatPaint(layer: LayerItem, d: LayerDensity, fc: GeoJSON.FeatureCollection): Paint {
  const colors = heatColors(d)
  const radius = d.radius ?? DEFAULT_RADIUS.heat
  const key = `${radius} ${d.field ?? ''}`
  let hit = scales.get(fc)
  if (hit?.key !== key) scales.set(fc, (hit = { key, scale: heatScale(fc, radius, d.field) }))
  const { most, intensity } = hit.scale
  return {
    'heatmap-radius': radius,
    'heatmap-weight':
      d.field && most > 0
        ? ['interpolate', ['linear'], ['to-number', ['get', d.field], 0], 0, 0, most, 1]
        : 1,
    'heatmap-intensity': [
      'interpolate',
      ['linear'],
      ['zoom'],
      ...intensity.flatMap((v, zoom) => [zoom, v])
    ],
    'heatmap-color': [
      'interpolate',
      ['linear'],
      ['heatmap-density'],
      0,
      'rgba(0,0,0,0)',
      ...colors.flatMap((c, i) => [0.1 + (0.9 * i) / (colors.length - 1), c])
    ],
    'heatmap-opacity': [
      'interpolate',
      ['linear'],
      ['zoom'],
      POINTS_FROM.heat - 1,
      layer.opacity,
      POINTS_FROM.heat,
      0
    ]
  }
}

/** Black or white, whichever is easier to read on a color. */
export function textOn(color: string): string {
  const m = /^#([0-9a-f]{6})/i.exec(color)
  if (!m) return '#ffffff'
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#111827' : '#ffffff'
}

export function clusterPaint(layer: LayerItem): Paint {
  const s = layer.style
  return {
    'circle-color': baseColor(layer),
    'circle-radius': ['step', ['get', 'point_count'], 15, 10, 19, 50, 24, 250, 30],
    'circle-opacity': layer.opacity,
    'circle-stroke-width': 2,
    'circle-stroke-color': s.circleStrokeColor || '#ffffff',
    'circle-stroke-opacity': layer.opacity
  }
}

/** The cluster drawn at a point of the screen. */
export function clusterAt(
  map: maplibregl.Map,
  point: { x: number; y: number },
  layerIds: string[]
): maplibregl.MapGeoJSONFeature | undefined {
  const layers = layerIds.map((id) => `${id}-cluster`).filter((id) => map.getLayer(id))
  return layers.length ? map.queryRenderedFeatures([point.x, point.y], { layers })[0] : undefined
}

/** Zoom to where a cluster comes apart. */
export async function openCluster(
  map: maplibregl.Map,
  cluster: maplibregl.MapGeoJSONFeature
): Promise<void> {
  if (cluster.geometry.type !== 'Point') return
  const center = cluster.geometry.coordinates as [number, number]
  const source = map.getSource(cluster.source) as maplibregl.GeoJSONSource
  try {
    const zoom = await source.getClusterExpansionZoom(Number(cluster.properties.cluster_id))
    map.easeTo({ center, zoom, duration: 600 })
  } catch {
    // The data changed in between: there is no such cluster any more.
  }
}

/** The legend of a layer as the map draws it. */
export function mapLegend(layer: LayerItem): Legend {
  const d = densityOf(layer)
  if (d?.mode !== 'heat') return legendOf(layer)
  return {
    title: d.field && (layerFields(layer).find((f) => f.name === d.field)?.alias ?? d.field),
    entries: [],
    gradient: { colors: heatColors(d), min: tx('Jarang', 'Sparse'), max: tx('Padat', 'Dense') }
  }
}
