// Small, non-interactive-by-default map preview for the asset details page:
// datasets are drawn from the policy-checked vector tiles, rasters from their COG.
// Only for assets with a `previewKind`. Loaded lazily (pulls in MapLibre).
import { useEffect, useRef } from 'react'
import { maplibregl, transformRequest } from '../../lib/maplibre'
import { BASEMAPS, DEFAULT_BASEMAP } from '../../services/basemaps'
import { tileUrl, type RasterInfo } from '../../services/api/assets'
import { modelFromAsset, rasterAssetFromAsset } from '../../services/datasets'
import { previewKind } from '../../lib/assetPreview'
import { cogSourceUrl, registerCogProtocol } from '../../lib/cog'
import { syncModels } from '../../lib/modelLayer'
import type { GeoDataset, LayerItem } from '../../types/map'
import { useTheme } from '../../theme'
import type { PortalAsset } from '../../types/portal'
import 'maplibre-gl/dist/maplibre-gl.css'

const modelPreview = (d: GeoDataset): LayerItem => ({
  id: d.id,
  name: d.title,
  itemType: 'model',
  geometryType: d.geometryType,
  visible: true,
  opacity: 1,
  style: d.defaultStyle,
  url: d.url,
  bounds: d.bounds,
  model: d.model
})

export default function AssetPreviewMap({ asset }: { asset: PortalAsset }) {
  const el = useRef<HTMLDivElement>(null)
  const { theme } = useTheme()
  const style = (
    BASEMAPS.find((b) => b.id === (theme === 'dark' ? 'ofm-dark' : 'ofm-positron')) ??
    DEFAULT_BASEMAP
  ).styleSpec
  const kind = previewKind(asset)
  const cog = kind === 'raster' ? rasterAssetFromAsset(asset)?.url : undefined
  const model = kind === 'model' ? modelFromAsset(asset) : null
  const extent =
    model?.bounds ??
    (kind === 'raster' ? (asset.config?.raster as RasterInfo | undefined)?.bounds : null) ??
    asset.extent

  useEffect(() => {
    if (!el.current) return
    const map = new maplibregl.Map({
      container: el.current,
      style,
      transformRequest,
      center: [106.82, -6.2],
      zoom: 8,
      attributionControl: { compact: true },
      cooperativeGestures: true,
      pitch: model ? 55 : 0
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: !!model }), 'top-right')
    if (extent)
      map.fitBounds([extent[0], extent[1], extent[2], extent[3]], {
        padding: 28,
        duration: 0,
        maxZoom: model ? 18 : 16
      })
    map.on('load', () => {
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
      if (model) {
        syncModels(map, [modelPreview(model)], () => {})
      } else if (cog) {
        registerCogProtocol()
        map.addSource('asset', { type: 'raster', url: cogSourceUrl(cog), tileSize: 256 })
        map.addLayer({ id: 'asset-raster', type: 'raster', source: 'asset' })
      } else if (kind === 'features') {
        map.addSource('asset', {
          type: 'vector',
          tiles: [window.location.origin + tileUrl(asset.id)],
          minzoom: 0,
          maxzoom: 16
        })
        map.addLayer({
          id: 'asset-fill',
          type: 'fill',
          source: 'asset',
          'source-layer': 'features',
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { 'fill-color': accent, 'fill-opacity': 0.22 }
        })
        map.addLayer({
          id: 'asset-line',
          type: 'line',
          source: 'asset',
          'source-layer': 'features',
          filter: ['!=', ['geometry-type'], 'Point'],
          paint: { 'line-color': accent, 'line-width': 1.4 }
        })
        map.addLayer({
          id: 'asset-pt',
          type: 'circle',
          source: 'asset',
          'source-layer': 'features',
          filter: ['==', ['geometry-type'], 'Point'],
          paint: {
            'circle-color': accent,
            'circle-radius': 4,
            'circle-stroke-color': '#fff',
            'circle-stroke-width': 1.2
          }
        })
      }
    })
    const ro = new ResizeObserver(() => map.resize())
    ro.observe(el.current)
    return () => {
      ro.disconnect()
      map.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, kind, cog, style, extent?.join(',')])

  return <div ref={el} className="ad-map" />
}
