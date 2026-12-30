// Layers in three dimensions: polygons raised to a height, and a DEM as the ground of the map.

import type { FieldInfo } from './layerView'
import type { LayerExtrusion, LayerItem, LayerTerrain } from '../types/map'

export const FLOOR_HEIGHT = 3.5

/** The settings of a layer that is raised, or null. Only polygons have walls. */
export function extrusionOf(
  layer: Pick<LayerItem, 'geometryType' | 'extrusion'>
): LayerExtrusion | null {
  return layer.extrusion?.enabled && layer.geometryType.includes('Polygon') ? layer.extrusion : null
}

/** What the settings start with: the first number field that sounds like a height or a floor count. */
export function guessExtrusion(fields: FieldInfo[]): LayerExtrusion {
  const numbers = fields.filter((f) => f.type === 'number')
  const named = (re: RegExp) => numbers.find((f) => re.test(f.name) || re.test(f.alias))?.name
  const height = named(/tinggi|height/i)
  const floors = height ? undefined : named(/lantai|floor|storey|levels|tingkat/i)
  return {
    enabled: true,
    field: height ?? floors,
    unit: floors ? 'floors' : 'm',
    floorHeight: FLOOR_HEIGHT,
    fallback: FLOOR_HEIGHT
  }
}

/**
 * Height in metres. An empty value, text, zero or less takes the fallback. Buildings are exaggerated
 * with the ground: one that keeps its height drowns in a slope that grows.
 */
export function heightExpression(x: LayerExtrusion, exaggeration = 1): unknown {
  const fallback = x.fallback * exaggeration
  if (!x.field) return fallback
  const metres = (x.unit === 'floors' ? x.floorHeight : 1) * exaggeration
  const h = ['to-number', ['get', x.field], 0]
  return ['case', ['>', h, 0], ['*', h, metres], fallback]
}

/** Elevations need one band of numbers; a grayscale photo has 8-bit ones. */
export function supportsTerrain(layer: Pick<LayerItem, 'rasterInfo'>): boolean {
  const info = layer.rasterInfo
  return info?.bands === 1 && !!info.dataType && !/^(u8|uint8|byte)$/i.test(info.dataType)
}

/** The layer that is the ground: the topmost visible one that asks for it. A map has one ground. */
export function terrainLayer(
  layers: LayerItem[]
): (LayerItem & { terrain: LayerTerrain }) | undefined {
  return layers.find(
    (l): l is LayerItem & { terrain: LayerTerrain } =>
      l.visible && !!l.terrain?.enabled && !!l.url && supportsTerrain(l)
  )
}

/** The same layers without height, for paper and for work in the field. */
export function flatLayers(layers: LayerItem[]): LayerItem[] {
  return layers
    .filter((l) => l.itemType !== 'model')
    .map((l) => (l.extrusion || l.terrain ? { ...l, extrusion: undefined, terrain: undefined } : l))
}

/** North-west: with light from below, valleys look like ridges. */
export const DEFAULT_SUN = 315

/** The nearest of the eight compass points, as an index clockwise from north. */
export const compassPoint = (degrees: number): number => Math.round((degrees % 360) / 45) % 8

/** The direction, clockwise from north, of a point right of and below the centre; in steps. */
export const sunAngle = (x: number, y: number, step: number): number =>
  (Math.round((Math.atan2(x, -y) * 180) / Math.PI / step) * step + 360) % 360

/**
 * One pixel of a DEM as MapLibre reads elevations (Mapbox Terrain-RGB: 0.1 m steps from -10,000 m).
 * Heights count from the lowest point of the DEM, because the ground outside it is at 0: a site at
 * 700 m would otherwise stand on a cliff of 700 m.
 */
export function encodeElevation(
  raw: number,
  dem: { scale: number; offset: number; noData?: number },
  lowest: number,
  out: { [i: number]: number }
): void {
  const value = dem.offset + raw * dem.scale
  // Without a declared "no data" value, a 0 below the lowest point is filling, not ground.
  const empty =
    !Number.isFinite(value) ||
    raw === dem.noData ||
    (dem.noData === undefined && raw === 0 && value < lowest)
  const steps = Math.round(((empty ? 0 : value - lowest) + 10_000) * 10)
  out[0] = (steps >> 16) & 255
  out[1] = (steps >> 8) & 255
  out[2] = steps & 255
  out[3] = 255
}

/**
 * Puts the pixels beyond the edge of the DEM at its lowest point. The COG protocol makes them
 * transparent, and MapLibre reads a transparent pixel as 10,000 m below.
 */
export function fillOutside(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4)
    if (rgba[i + 3] === 0) encodeElevation(0, { scale: 1, offset: 0 }, 0, rgba.subarray(i, i + 4))
}
