// 3D models (3D Tiles) as map layers. The part that draws them needs three.js, so it is fetched
// when a map first shows a model.

import type * as maplibregl from 'maplibre-gl'
import type { LayerItem } from '../types/map'
import type { ModelLayer } from './model3d'

const MODEL_PATH = /^\/api\/assets\/[0-9a-f-]{36}\/model\/tileset\.json$/

export function modelPath(assetId: string): string {
  return `/api/assets/${assetId}/model/tileset.json`
}

export function isModelLayer(layer: Pick<LayerItem, 'itemType' | 'url'>): boolean {
  return layer.itemType === 'model' && !!layer.url && MODEL_PATH.test(layer.url)
}

/** Rasters and models: no features to list, label, click or keep offline. */
export function withoutFeatures(layer: Pick<LayerItem, 'itemType'>): boolean {
  return layer.itemType === 'raster' || layer.itemType === 'model'
}

/** The styled layer of a model on the map. */
export const modelLayerId = (layerId: string) => `${layerId}-model`

interface MapModels {
  /** What the map should show, by layer id. */
  wanted: Map<string, LayerItem>
  drawn: Map<string, ModelLayer>
}
const models = new WeakMap<maplibregl.Map, MapModels>()

let engine: typeof import('./model3d') | undefined

/** Draw these models, and no others. `added` runs when some appear later than this call. */
export function syncModels(map: maplibregl.Map, layers: LayerItem[], added: () => void): void {
  let own = models.get(map)
  if (!own && !layers.length) return
  if (!own) models.set(map, (own = { wanted: new Map(), drawn: new Map() }))
  own.wanted = new Map(layers.map((l) => [l.id, l]))
  if (engine || !layers.length) return void apply(map, own)
  import('./model3d').then(
    (m) => {
      engine = m
      try {
        if (apply(map, own)) added()
      } catch {
        // The map is gone, or its style is being replaced; the next sync draws the models.
      }
    },
    (err) => console.warn('3D models cannot be shown', err)
  )
}

function apply(map: maplibregl.Map, own: MapModels): boolean {
  for (const [id, drawn] of own.drawn) {
    // A layer cannot be used again once its style is gone.
    const lost = !map.getLayer(drawn.id)
    if (!lost && own.wanted.get(id)?.url === drawn.url) continue
    if (lost) drawn.onRemove()
    else map.removeLayer(drawn.id)
    own.drawn.delete(id)
  }
  let added = false
  for (const [id, layer] of own.wanted) {
    let drawn = own.drawn.get(id)
    if (!drawn && engine) {
      drawn = new engine.ModelLayer(modelLayerId(id), layer.url!, layer.bounds)
      map.addLayer(drawn)
      own.drawn.set(id, drawn)
      added = true
    }
    drawn?.show({
      visible: layer.visible,
      opacity: layer.opacity,
      lowest: layer.model?.lowest ?? 0,
      offset: layer.model?.offset ?? 0
    })
  }
  return added
}

export function removeModel(map: maplibregl.Map, layerId: string): void {
  const own = models.get(map)
  if (!own) return
  own.wanted.delete(layerId)
  own.drawn.delete(layerId)
  if (map.getLayer(modelLayerId(layerId))) map.removeLayer(modelLayerId(layerId))
}
