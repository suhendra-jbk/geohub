// What is under a click. MapLibre tests raised polygons as if the ground were flat, so on a terrain
// it misses the building that was clicked and may find another. There the buildings are tested here,
// where they are drawn: standing on the ground at the middle of their outline.

import * as maplibregl from 'maplibre-gl'

type Ring = GeoJSON.Position[]
/** Screen position and distance from the viewer, or null behind the viewer. */
type Project = (
  at: GeoJSON.Position,
  altitude: number
) => [x: number, y: number, far: number] | null

const RAISED = /-extrude$/

/** Even-odd rule, so holes are not hit. */
function inside(rings: number[][][], x: number, y: number): boolean {
  let hit = false
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i]
      const [bx, by] = ring[j]
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit
    }
  return hit
}

const mean = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length

/** How far the nearest wall or roof of the building under (x, y) is, or null when it is not there. */
export function buildingAt(
  project: Project,
  polygon: Ring[],
  base: number,
  top: number,
  x: number,
  y: number
): number | null {
  const low = polygon.map((r) => r.map((p) => project(p, base)))
  const high = polygon.map((r) => r.map((p) => project(p, top)))
  if ([...low, ...high].some((r) => r.some((p) => !p))) return null
  const l = low as number[][][]
  const h = high as number[][][]
  const found: number[] = []
  if (inside(h, x, y)) found.push(mean(h[0].map((p) => p[2])))
  l.forEach((ring, r) => {
    for (let i = 1; i < ring.length; i++) {
      const wall = [ring[i - 1], ring[i], h[r][i], h[r][i - 1]]
      if (inside([wall], x, y)) found.push(mean(wall.map((p) => p[2])))
    }
  })
  return found.length ? Math.min(...found) : null
}

interface CameraTransform {
  getProjectionDataForCustomLayer: (globe: boolean) => { mainMatrix: ArrayLike<number> }
}

function projector(map: maplibregl.Map): Project {
  // The matrix MapLibre hands to custom layers; outside of one there is no public way to it.
  const { transform } = (map as unknown as { _camera: { transform: CameraTransform } })._camera
  const m = transform.getProjectionDataForCustomLayer(false).mainMatrix
  const { clientWidth, clientHeight } = map.getCanvas()
  return ([lng, lat], altitude) => {
    const c = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], altitude)
    const row = (i: number) => m[i] * c.x + m[4 + i] * c.y + m[8 + i] * c.z + m[12 + i]
    const w = row(3)
    return w > 0
      ? [((row(0) / w + 1) / 2) * clientWidth, ((1 - row(1) / w) / 2) * clientHeight, w]
      : null
  }
}

/** Features under a point, topmost first; `reach` widens the search by that many pixels. */
export function featuresAt(
  map: maplibregl.Map,
  point: { x: number; y: number },
  layers: string[],
  reach = 0
): maplibregl.MapGeoJSONFeature[] {
  if (!layers.length) return []
  const { x, y } = point
  const area: [maplibregl.PointLike, maplibregl.PointLike] = [
    [x - reach, y - reach],
    [x + reach, y + reach]
  ]
  const raised = map.getTerrain() ? layers.filter((id) => RAISED.test(id)) : []
  if (!raised.length) return map.queryRenderedFeatures(area, { layers })

  const project = projector(map)
  const hits: { f: maplibregl.MapGeoJSONFeature; far: number }[] = []
  for (const f of map.queryRenderedFeatures({ layers: raised })) {
    const g = f.geometry
    const height = Number(
      (f.layer.paint as Record<string, unknown> | undefined)?.['fill-extrusion-height']
    )
    const polygons =
      g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
    for (const polygon of polygons) {
      const outline = polygon[0].slice(0, -1)
      const middle: [number, number] = [
        mean(outline.map((p) => p[0])),
        mean(outline.map((p) => p[1]))
      ]
      const ground = map.queryTerrainElevation(middle) ?? 0
      const far = buildingAt(project, polygon, ground, ground + (height || 0), x, y)
      if (far !== null) hits.push({ f, far })
    }
  }
  hits.sort((a, b) => a.far - b.far)
  const rest = layers.filter((id) => !RAISED.test(id))
  return [
    ...hits.map((h) => h.f),
    ...(rest.length ? map.queryRenderedFeatures(area, { layers: rest }) : [])
  ]
}
